"""
Document service – document upload, validation, storage, signed URL generation, and verification.
"""
from __future__ import annotations

import logging
import os
import uuid
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import UploadFile
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.exceptions import (
    AppException,
    AuthorizationError,
    NotFoundError,
    ValidationError,
)
from app.models.application import Application, ApplicationStatus, INACTIVE_PURCHASE_STATUSES
from app.models.audit import AuditLog
from app.models.document import Document, DocumentType, VerificationStatus
from app.models.user import User
from app.schemas.document import DocumentResponse, DocumentVerifyRequest
from app.services.audit_service import AuditService
from app.services.file_storage import FileStorageService
from app.services.in_app_notification_service import InAppNotificationService

logger = logging.getLogger(__name__)



# Uploaded money receipt photos are for staff only; customers get the official
# online money receipt for each verified payment instead.
CUSTOMER_HIDDEN_DOC_TYPES = {"money_receipt", "payment_proof"}


def _doc_type(doc: Document) -> str:
    raw = doc.document_type.value if hasattr(doc.document_type, "value") else str(doc.document_type)
    return raw.lower()

def _before_transfer(db: Session, doc: Document) -> bool:
    """True for a document uploaded before the share was transferred to its
    current owner: it belongs to the previous owner, not the buyer."""
    if not doc.application_id:
        return False
    from app.services.ownership_transfer_service import _utc_naive, last_transfer_completed_at

    transferred_at = _utc_naive(last_transfer_completed_at(db, doc.application_id))
    uploaded_at = _utc_naive(doc.created_at)
    return bool(transferred_at and uploaded_at and uploaded_at < transferred_at)


class DocumentService:
    def __init__(self, db: Session):
        self.db = db
        self._settings = get_settings()
        self._storage = FileStorageService()
        self._audit = AuditService(db)

    def _check_historical_receipt(self, app: Application, doc_type: DocumentType, user: User) -> None:
        """Historical receipts are only for previous applications entered by admin/CR."""
        role = user.role.value if hasattr(user.role, "value") else str(user.role)
        if role not in ("admin", "cr"):
            raise AuthorizationError("Only admins and CR officers can attach previous money receipts.")
        if doc_type not in (DocumentType.MONEY_RECEIPT, DocumentType.PAYMENT_PROOF):
            raise ValidationError("Only money receipts can be stored as previous (historical) receipts.")
        is_previous_entry = (
            self.db.query(AuditLog.id)
            .filter(
                AuditLog.action == "legacy_entry.manual_created",
                AuditLog.entity_type == "application",
                AuditLog.entity_id == str(app.id),
            )
            .first()
        )
        if not is_previous_entry:
            raise ValidationError(
                "Previous money receipts can only be attached to applications entered as previous applications."
            )

    async def upload_document(
        self,
        application_id: int,
        file: UploadFile,
        document_type: str,
        user: User,
        historical: bool = False,
        notify_accounts: bool = True,
    ) -> Document:
        """
        Validate file, store in S3, and record Document row in DB.

        ``historical`` stores the money receipt of a manually entered previous
        application as already verified: its payments were entered as verified,
        so Accounts is not alerted and the application status does not change.
        """
        # 1. Verify application exists and user has rights
        app = self.db.query(Application).filter(Application.id == application_id).first()
        if not app:
            raise NotFoundError(f"Application {application_id} not found")

        if user.role == "customer" and app.customer_id != user.id:
            raise AuthorizationError("You do not have permission to upload documents for this application")
        if app.application_status in INACTIVE_PURCHASE_STATUSES:
            raise ValidationError("Documents cannot be uploaded while the application is on hold or cancelled.")

        # 2. Validate and normalize document_type enum
        doc_type_str = str(document_type).lower().strip()
        alias_map = {
            "applicant_photo": "applicant_photo",
            "photograph": "photograph",
            "photo": "photograph",
            "profile_photo": "profile_photo",
            "nominee_nid": "nominee_nid",
            "nominee_nid_front": "nominee_nid",
            "nominee_nid_back": "nominee_nid_back",
            "nominee_photo": "nominee_photo",
            "nid_front": "nid_front",
            "nid_back": "nid_back",
            "passport": "passport",
            "tin_certificate": "tin_certificate",
            "money_receipt": "money_receipt",
            "payment_proof": "money_receipt",
            "receipt": "money_receipt",
            "bank_statement": "bank_statement",
            "other": "other",
        }
        normalized_doc_type = alias_map.get(doc_type_str, doc_type_str)
        try:
            doc_type_enum = DocumentType(normalized_doc_type)
        except ValueError:
            # Fallback alias matching
            if normalized_doc_type in ("applicant_photo", "photo"):
                doc_type_enum = DocumentType.PHOTOGRAPH
            elif normalized_doc_type == "nominee_nid":
                doc_type_enum = DocumentType.NID_FRONT
            else:
                valid_types = [e.value for e in DocumentType]
                raise ValidationError(f"Invalid document type '{document_type}'. Valid: {valid_types}")

        if historical:
            self._check_historical_receipt(app, doc_type_enum, user)

        # 3. Read and validate content size
        content = await file.read()
        file_size = len(content)
        max_bytes = self._settings.max_file_size_mb * 1024 * 1024
        if file_size > max_bytes:
            raise ValidationError(
                f"File size exceeds maximum allowed limit of {self._settings.max_file_size_mb} MB"
            )
        if file_size == 0:
            raise ValidationError("Cannot upload empty file")

        # 4. Validate MIME type
        content_type = file.content_type or "application/octet-stream"
        allowed_types = self._settings.allowed_doc_types + self._settings.allowed_image_types
        if content_type not in allowed_types:
            raise ValidationError(
                f"Unsupported content type '{content_type}'. Allowed: {allowed_types}"
            )

        # 5. Generate secure storage key
        ext = os.path.splitext(file.filename or "")[1].lower()
        if not ext:
            ext = ".bin"
        unique_id = uuid.uuid4().hex
        file_key = f"applications/{application_id}/{document_type}/{unique_id}{ext}"

        # 6. Upload new file to storage
        await self._storage.upload_file(file_key, content, content_type)

        # 7. Auto-delete any previously uploaded document for this slot to prevent storage leak & duplicate entries
        slot_matching = [doc_type_enum]
        if doc_type_enum in (DocumentType.APPLICANT_PHOTO, DocumentType.PHOTOGRAPH, DocumentType.PROFILE_PHOTO):
            slot_matching = [DocumentType.APPLICANT_PHOTO, DocumentType.PHOTOGRAPH, DocumentType.PROFILE_PHOTO]
        elif doc_type_enum == DocumentType.NOMINEE_PHOTO:
            slot_matching = [DocumentType.NOMINEE_PHOTO]
        elif doc_type_enum == DocumentType.NOMINEE_NID:
            slot_matching = [DocumentType.NOMINEE_NID]
        elif doc_type_enum == DocumentType.NOMINEE_NID_BACK:
            slot_matching = [DocumentType.NOMINEE_NID_BACK]
        elif doc_type_enum == DocumentType.PASSPORT:
            slot_matching = [DocumentType.PASSPORT]
        elif doc_type_enum == DocumentType.NID_FRONT:
            slot_matching = [DocumentType.NID_FRONT]
        elif doc_type_enum == DocumentType.NID_BACK:
            slot_matching = [DocumentType.NID_BACK]
        elif doc_type_enum == DocumentType.TIN_CERTIFICATE:
            slot_matching = [DocumentType.TIN_CERTIFICATE]

        existing_docs = (
            self.db.query(Document)
            .filter(
                Document.application_id == application_id,
                Document.document_type.in_(slot_matching),
            )
            .all()
            if doc_type_enum not in (DocumentType.MONEY_RECEIPT, DocumentType.PAYMENT_PROOF, DocumentType.OTHER)
            else []
        )

        for old_doc in existing_docs:
            try:
                await self._storage.delete_file(old_doc.file_key)
                logger.info(
                    "Auto-deleted previous document file %s (id=%d) for application %d",
                    old_doc.file_key,
                    old_doc.id,
                    application_id,
                )
            except Exception as exc:
                logger.warning(
                    "Could not delete old file %s from storage: %s",
                    old_doc.file_key,
                    exc,
                )
            self._audit.log(
                user_id=user.id,
                action="document.replaced_and_deleted",
                entity_type="document",
                entity_id=str(old_doc.id),
                metadata={
                    "application_id": application_id,
                    "document_type": old_doc.document_type.value,
                    "file_key": old_doc.file_key,
                },
            )
            self.db.delete(old_doc)

        # 8. Create DB record for the new document
        now = datetime.now(timezone.utc)
        doc = Document(
            application_id=application_id,
            document_type=doc_type_enum,
            file_key=file_key,
            original_filename=file.filename or "unknown",
            mime_type=content_type,
            file_size=file_size,
            uploaded_by_id=user.id,
            verification_status=VerificationStatus.VERIFIED if historical else VerificationStatus.PENDING,
            verified_by_id=user.id if historical else None,
            verified_at=now if historical else None,
        )
        self.db.add(doc)

        # If uploading a money receipt on a submitted application, transition status to pending_accounts_verification
        if not historical and doc_type_enum in (DocumentType.MONEY_RECEIPT, DocumentType.PAYMENT_PROOF):
            if app.application_status in (ApplicationStatus.SUBMITTED, ApplicationStatus.PAYMENT_CORRECTION_REQUIRED):
                app.application_status = ApplicationStatus.PENDING_ACCOUNTS_VERIFICATION
                app.accounts_rejection_reason = None
                app.updated_at = datetime.now(timezone.utc)
                self.db.add(app)
        self.db.commit()
        self.db.refresh(doc)

        # 9. Audit log
        self._audit.log(
            user_id=user.id,
            action="document.uploaded",
            entity_type="document",
            entity_id=str(doc.id),
            metadata={
                "application_id": application_id,
                "document_type": document_type,
                "filename": file.filename,
                "file_size": file_size,
                **({"historical": True} if historical else {}),
            },
        )
        self.db.commit()

        # Money receipts must reach the Accounts desk immediately, even when
        # they are uploaded from the dedicated receipt page without a new
        # payment transaction being recorded. Historical receipts need no review.
        # A payment recorded with its slips sends one notification of its own instead.
        if notify_accounts and not historical and doc_type_enum in (DocumentType.MONEY_RECEIPT, DocumentType.PAYMENT_PROOF):
            try:
                InAppNotificationService.notify(
                    db=self.db,
                    role="accounts",
                    title="New money receipt uploaded",
                    message=(
                        f"{user.full_name} uploaded a money receipt for application "
                        f"#{app.application_number}. Awaiting Accounts verification."
                    ),
                    type="payment_verification",
                    link_url="/accounts/dashboard",
                    application_id=app.id,
                )
            except Exception as exc:
                logger.warning("Failed to notify Accounts about uploaded receipt: %s", exc)

        logger.info(
            "Document id=%d uploaded for application_id=%d by user_id=%d",
            doc.id,
            application_id,
            user.id,
        )

        # Generate signed or local URL for instant client preview
        signed_url = None
        try:
            signed_url = await self._storage.generate_signed_url(doc.file_key)
        except Exception as e:
            logger.warning("Could not generate signed URL for uploaded doc %d: %s", doc.id, e)

        return DocumentResponse(
            id=doc.id,
            application_id=doc.application_id,
            document_type=doc.document_type.value,
            original_filename=doc.original_filename,
            mime_type=doc.mime_type,
            file_size=doc.file_size,
            uploaded_by_id=doc.uploaded_by_id,
            verification_status=doc.verification_status.value,
            created_at=doc.created_at,
            download_url=signed_url,
        )

    async def list_documents(
        self, application_id: int | str, user: User
    ) -> List[DocumentResponse]:
        """List all documents for an application with fresh signed URLs."""
        if isinstance(application_id, int) or (isinstance(application_id, str) and application_id.isdigit()):
            app = self.db.query(Application).filter(Application.id == int(application_id)).first()
        else:
            app = self.db.query(Application).filter(func.upper(Application.application_number) == str(application_id).strip().upper()).first()

        if not app:
            raise NotFoundError(f"Application {application_id} not found")

        role_str = user.role.value if hasattr(user.role, "value") else str(user.role)
        if role_str == "customer" and app.customer_id != user.id:
            raise AuthorizationError("You cannot view documents for this application")

        docs = self.db.query(Document).filter(Document.application_id == app.id).order_by(Document.id.asc()).all()
        if role_str == "customer":
            # Customers get the official online receipt instead of the uploaded photo.
            docs = [d for d in docs if _doc_type(d) not in CUSTOMER_HIDDEN_DOC_TYPES]
            docs = [d for d in docs if not _before_transfer(self.db, d)]
        # Deduplicate to ensure only the latest document per slot is presented
        latest_by_slot: dict[str, Document] = {}
        for d in docs:
            raw_t = d.document_type.value if hasattr(d.document_type, "value") else str(d.document_type)
            slot = raw_t.lower()
            if slot in ("photograph", "photo", "profile_photo"):
                slot = "applicant_photo"
            latest_by_slot[slot] = d

        results = []
        for doc in latest_by_slot.values():
            signed_url = None
            try:
                signed_url = await self._storage.generate_signed_url(doc.file_key)
            except Exception as e:
                logger.warning("Could not generate signed URL for doc %d: %s", doc.id, e)

            item = DocumentResponse(
                id=doc.id,
                application_id=doc.application_id,
                document_type=doc.document_type.value,
                original_filename=doc.original_filename,
                mime_type=doc.mime_type,
                file_size=doc.file_size,
                uploaded_by_id=doc.uploaded_by_id,
                verification_status=doc.verification_status.value,
                created_at=doc.created_at,
                download_url=signed_url,
            )
            results.append(item)
        return results

    async def get_document(self, document_id: int, user: User) -> DocumentResponse:
        """Get a single document with signed download URL."""
        doc = self.db.query(Document).filter(Document.id == document_id).first()
        if not doc:
            raise NotFoundError(f"Document {document_id} not found")

        if doc.application_id:
            app = self.db.query(Application).filter(Application.id == doc.application_id).first()
            if app and user.role == "customer" and app.customer_id != user.id:
                raise AuthorizationError("Access denied")
        if user.role == "customer" and (
            _doc_type(doc) in CUSTOMER_HIDDEN_DOC_TYPES or _before_transfer(self.db, doc)
        ):
            raise AuthorizationError("Access denied")

        signed_url = await self._storage.generate_signed_url(doc.file_key)
        return DocumentResponse(
            id=doc.id,
            application_id=doc.application_id,
            document_type=doc.document_type.value,
            original_filename=doc.original_filename,
            mime_type=doc.mime_type,
            file_size=doc.file_size,
            uploaded_by_id=doc.uploaded_by_id,
            verification_status=doc.verification_status.value,
            created_at=doc.created_at,
            download_url=signed_url,
        )

    async def verify_document(
        self,
        document_id: int,
        data: DocumentVerifyRequest,
        verifier: User,
    ) -> Document:
        """Verify or reject a document (CR, Admin, or Accounts for Money Receipt)."""
        doc = self.db.query(Document).filter(Document.id == document_id).first()
        if not doc:
            raise NotFoundError(f"Document {document_id} not found")

        doc_type_val = doc.document_type.value if hasattr(doc.document_type, "value") else str(doc.document_type)
        verifier_role = verifier.role.value if hasattr(verifier.role, "value") else str(verifier.role)

        if doc_type_val in ("money_receipt", "payment_proof"):
            if verifier_role not in ("admin", "accounts"):
                raise AuthorizationError("Only Accounts department or Admins can verify Money Receipts")
        else:
            if verifier_role not in ("admin", "cr"):
                raise AuthorizationError("Only CR employees or Admins can verify customer documents")

        new_status = data.status.lower()
        if new_status not in ("verified", "rejected"):
            raise ValidationError("Status must be either 'verified' or 'rejected'")

        receipt_app = None
        if doc.application_id and doc_type_val in ("money_receipt", "payment_proof"):
            receipt_app = self.db.query(Application).filter(Application.id == doc.application_id).with_for_update().first()
            if receipt_app and receipt_app.application_status in INACTIVE_PURCHASE_STATUSES:
                raise ValidationError("Application receipt review is unavailable while the application is on hold or cancelled.")

        doc.verification_status = VerificationStatus(new_status)
        doc.verified_by_id = verifier.id
        doc.verified_at = datetime.now(timezone.utc)
        if new_status == "rejected":
            doc.rejection_reason = data.rejection_reason
        else:
            doc.rejection_reason = None

        # If this is a money receipt, also reflect on application state
        if receipt_app:
            app = receipt_app
            if new_status == "verified":
                app.accounts_verified_by_id = verifier.id
                app.accounts_verified_at = datetime.now(timezone.utc)
                app.accounts_rejection_reason = None
                if app.application_status == ApplicationStatus.PENDING_ACCOUNTS_VERIFICATION:
                    app.application_status = ApplicationStatus.UNDER_REVIEW
            else:
                app.accounts_verified_at = None
                app.accounts_rejection_reason = data.rejection_reason or "Money receipt rejected by Accounts."
                app.application_status = ApplicationStatus.PAYMENT_CORRECTION_REQUIRED
            app.updated_at = datetime.now(timezone.utc)

        self.db.commit()
        self.db.refresh(doc)

        self._audit.log(
            user_id=verifier.id,
            action=f"document.{new_status}",
            entity_type="document",
            entity_id=str(doc.id),
            metadata={"status": new_status, "rejection_reason": data.rejection_reason},
        )
        self.db.commit()

        # Notify the customer and the internal team about money receipt decisions,
        # and alert the customer when a required document is rejected.
        try:
            target_app = receipt_app
            if target_app is None and doc.application_id:
                target_app = (
                    self.db.query(Application)
                    .filter(Application.id == doc.application_id)
                    .first()
                )
            if target_app:
                is_money_receipt = doc_type_val in ("money_receipt", "payment_proof")
                if is_money_receipt:
                    title = "Money Receipt Verified" if new_status == "verified" else "Money Receipt Rejected"
                    ntype = "payment_verified" if new_status == "verified" else "payment_rejected"
                    if new_status == "verified":
                        msg = f"The money receipt for application #{target_app.application_number} was verified by Accounts."
                    else:
                        msg = (
                            f"The money receipt for application #{target_app.application_number} was rejected: "
                            f"{doc.rejection_reason or 'Please upload a corrected receipt.'}"
                        )
                    InAppNotificationService.notify(
                        db=self.db,
                        user_id=target_app.customer_id,
                        title=title,
                        message=msg,
                        type=ntype,
                        link_url="/customer/dashboard",
                        application_id=target_app.id,
                    )
                    if target_app.sales_agent_id:
                        InAppNotificationService.notify(
                            db=self.db,
                            user_id=target_app.sales_agent_id,
                            title=title,
                            message=msg,
                            type=ntype,
                            link_url="/sales/dashboard",
                            application_id=target_app.id,
                        )
                    if target_app.assigned_cr_id:
                        InAppNotificationService.notify(
                            db=self.db,
                            user_id=target_app.assigned_cr_id,
                            title=title,
                            message=msg,
                            type=ntype,
                            link_url=f"/cr/applications/{target_app.id}",
                            application_id=target_app.id,
                        )
                elif new_status == "rejected":
                    InAppNotificationService.notify(
                        db=self.db,
                        user_id=target_app.customer_id,
                        title="Document Rejected",
                        message=(
                            f"A document for application #{target_app.application_number} was rejected: "
                            f"{doc.rejection_reason or 'Please upload a corrected file.'}"
                        ),
                        type="rejection",
                        link_url=f"/customer/apply?application_id={target_app.id}",
                        application_id=target_app.id,
                    )
        except Exception as exc:
            logger.warning("Failed to dispatch document verification notifications: %s", exc)

        return doc

    async def delete_document(self, document_id: int, user: User) -> None:
        """Delete a document from S3 and DB."""
        doc = self.db.query(Document).filter(Document.id == document_id).first()
        if not doc:
            raise NotFoundError(f"Document {document_id} not found")

        if doc.application_id:
            app = self.db.query(Application).filter(Application.id == doc.application_id).first()
            if app:
                if user.role == "customer" and (app.customer_id != user.id or app.application_status.value != "draft"):
                    raise AuthorizationError("Customers can only delete documents on draft applications")

        # Delete from S3
        try:
            await self._storage.delete_file(doc.file_key)
        except Exception as e:
            logger.warning("Failed to delete file from S3 %s: %s", doc.file_key, e)

        self._audit.log(
            user_id=user.id,
            action="document.deleted",
            entity_type="document",
            entity_id=str(doc.id),
            metadata={"file_key": doc.file_key, "filename": doc.original_filename},
        )

        self.db.delete(doc)
        self.db.commit()
