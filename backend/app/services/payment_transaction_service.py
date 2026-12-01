from __future__ import annotations

import logging
from datetime import date, datetime, timezone
from typing import Any, List, Optional, Tuple
from fastapi import UploadFile
from sqlalchemy import desc
from sqlalchemy.orm import Session

from app.core.exceptions import ForbiddenException, NotFoundException, ValidationException
from app.models.application import (
    Application,
    ApplicationRemark,
    ApplicationStatus,
    OwnershipDetail,
    PaymentDetail,
    PaymentStatus,
)
from app.models.document import Document, DocumentType, VerificationStatus
from app.models.payment_transaction import (
    PaymentCategory,
    PaymentTransaction,
    PaymentTransactionStatus,
)
from app.models.user import User, UserRole
from app.schemas.payment_transaction import (
    PaymentLedgerSummary,
    PaymentTransactionCreate,
    PaymentTransactionResponse,
)
from app.services.audit_service import AuditService
from app.services.document_service import DocumentService

logger = logging.getLogger(__name__)


class PaymentTransactionService:
    def __init__(self, db: Session):
        self.db = db
        self._audit = AuditService(db)
        self._doc_service = DocumentService(db)

    def _to_response(self, tx: PaymentTransaction) -> PaymentTransactionResponse:
        receipt_url = None
        receipt_filename = None
        if tx.receipt_document:
            receipt_url = f"/uploads/{tx.receipt_document.file_key}"
            receipt_filename = tx.receipt_document.original_filename

        receipts = list(tx.receipt_documents or [])
        if not receipts and receipt_url:
            receipts = [{
                "id": tx.receipt_document_id,
                "url": receipt_url,
                "file_name": receipt_filename or "Receipt",
            }]
        elif receipts and not receipt_url:
            receipt_url = receipts[0].get("url")
            receipt_filename = receipts[0].get("file_name")

        rec_name = tx.recorded_by.full_name if tx.recorded_by else None
        ver_name = tx.verified_by.full_name if tx.verified_by else None

        return PaymentTransactionResponse(
            id=tx.id,
            application_id=tx.application_id,
            recorded_by_id=tx.recorded_by_id,
            recorded_by_name=rec_name,
            verified_by_id=tx.verified_by_id,
            verified_by_name=ver_name,
            category=tx.category.value if hasattr(tx.category, "value") else str(tx.category),
            installment_number=tx.installment_number,
            amount=float(tx.amount) if tx.amount is not None else 0.0,
            payment_method=tx.payment_method,
            bank_name=tx.bank_name,
            branch_name=tx.branch_name,
            transaction_reference=tx.transaction_reference,
            company_bank_account=tx.company_bank_account,
            payment_date=tx.payment_date,
            receipt_document_id=tx.receipt_document_id,
            receipt_url=receipt_url,
            receipt_filename=receipt_filename,
            receipts=receipts,
            verification_status=tx.verification_status.value if hasattr(tx.verification_status, "value") else str(tx.verification_status),
            accounts_verified_at=tx.accounts_verified_at,
            rejection_reason=tx.rejection_reason,
            notes=tx.notes,
            created_at=tx.created_at,
        )

    async def record_payment(
        self,
        application_id: int,
        data: PaymentTransactionCreate,
        user: User,
        receipt_file: Optional[UploadFile] = None,
        receipt_files: Optional[list[UploadFile]] = None,
    ) -> PaymentTransactionResponse:
        """
        Record a new payment transaction (Booking money, EMI, Down payment, Full payment).
        Submitted by CR Officer, Sales, or Admin.
        """
        app = self.db.query(Application).filter(Application.id == application_id).first()
        if not app:
            raise NotFoundException(resource="Application", detail=f"Application {application_id} not found.")

        # Upload receipts if provided (single or multiple)
        files_to_upload: list[UploadFile] = []
        if receipt_files:
            files_to_upload.extend([f for f in receipt_files if f and f.filename])
        if receipt_file and receipt_file.filename:
            if all(f.filename != receipt_file.filename for f in files_to_upload):
                files_to_upload.append(receipt_file)

        uploaded_docs = []
        receipt_docs_meta = []
        for f in files_to_upload:
            doc = await self._doc_service.upload_document(
                application_id=application_id,
                file=f,
                document_type=DocumentType.MONEY_RECEIPT.value,
                user=user,
            )
            uploaded_docs.append(doc)
            receipt_docs_meta.append({
                "id": doc.id,
                "url": doc.download_url or f"/uploads/{getattr(doc, 'file_key', '')}",
                "file_name": doc.original_filename,
            })

        first_doc = uploaded_docs[0] if uploaded_docs else None

        # Parse category safely
        cat_str = (data.category or "installment").strip().lower()
        category_enum = PaymentCategory.INSTALLMENT
        for c in PaymentCategory:
            if c.value == cat_str:
                category_enum = c
                break

        tx = PaymentTransaction(
            application_id=application_id,
            recorded_by_id=user.id,
            category=category_enum,
            installment_number=data.installment_number if category_enum == PaymentCategory.INSTALLMENT else None,
            amount=data.amount,
            payment_method=data.payment_method or "bank_transfer",
            bank_name=data.bank_name.strip() if data.bank_name else None,
            branch_name=data.branch_name.strip() if data.branch_name else None,
            transaction_reference=data.transaction_reference.strip() if data.transaction_reference else None,
            company_bank_account=data.company_bank_account.strip() if data.company_bank_account else None,
            payment_date=data.payment_date or date.today(),
            receipt_document_id=first_doc.id if first_doc else None,
            receipt_documents=receipt_docs_meta or None,
            verification_status=PaymentTransactionStatus.PENDING_VERIFICATION,
            notes=data.notes.strip() if data.notes else None,
        )
        self.db.add(tx)
        self.db.flush()

        # Log Remark on Application timeline
        cat_label = category_enum.value.replace("_", " ").title()
        inst_label = f" (Installment #{data.installment_number})" if data.installment_number else ""
        remark_msg = (
            f"Payment recorded by {user.full_name} ({user.role.value.upper()}): "
            f"৳ {data.amount:,.2f} for {cat_label}{inst_label} via {data.payment_method.upper()}. "
            f"Queued for Accounts clearance."
        )
        remark = ApplicationRemark(
            application_id=application_id,
            user_id=user.id,
            remark=remark_msg,
            visibility="internal",
        )
        self.db.add(remark)

        self._audit.log(
            user_id=user.id,
            action="payment.recorded",
            entity_type="payment_transaction",
            entity_id=str(tx.id),
            metadata={
                "application_id": application_id,
                "amount": float(data.amount),
                "category": category_enum.value,
                "installment_number": data.installment_number,
                "payment_method": data.payment_method,
            },
        )

        self.db.commit()
        self.db.refresh(tx)
        return self._to_response(tx)

    def get_ledger(self, application_id: int, user: User) -> PaymentLedgerSummary:
        """
        Return the complete payment ledger, total paid, remaining dues, and transactions list.
        """
        app = self.db.query(Application).filter(Application.id == application_id).first()
        if not app:
            raise NotFoundException(resource="Application", detail=f"Application {application_id} not found.")

        # Ownership Total Price
        total_price = 0.0
        if app.ownership_detail and app.ownership_detail.total_price:
            total_price = float(app.ownership_detail.total_price)

        total_installments = None
        if app.payment_detail and app.payment_detail.number_of_installments:
            total_installments = app.payment_detail.number_of_installments

        txs = (
            self.db.query(PaymentTransaction)
            .filter(PaymentTransaction.application_id == application_id)
            .order_by(desc(PaymentTransaction.payment_date), desc(PaymentTransaction.id))
            .all()
        )

        total_paid = 0.0
        total_pending = 0.0
        cleared_installments = 0

        for t in txs:
            amt = float(t.amount) if t.amount else 0.0
            if t.verification_status == PaymentTransactionStatus.VERIFIED:
                total_paid += amt
                if t.category == PaymentCategory.INSTALLMENT:
                    cleared_installments += 1
            elif t.verification_status == PaymentTransactionStatus.PENDING_VERIFICATION:
                total_pending += amt

        total_due = max(0.0, total_price - total_paid)
        pct = round((total_paid / total_price * 100), 1) if total_price > 0 else 0.0

        payment_status_str = "pending"
        if total_paid >= total_price and total_price > 0:
            payment_status_str = "paid"
        elif total_paid > 0:
            payment_status_str = "partial"

        return PaymentLedgerSummary(
            total_price=total_price,
            total_paid=total_paid,
            total_pending_verification=total_pending,
            total_due=total_due,
            paid_percentage=pct,
            payment_status=payment_status_str,
            total_installments_count=total_installments,
            cleared_installments_count=cleared_installments,
            transactions=[self._to_response(t) for t in txs],
        )

    def verify_transaction(
        self,
        application_id: int,
        transaction_id: int,
        action: str,
        user: User,
        rejection_reason: Optional[str] = None,
        notes: Optional[str] = None,
    ) -> PaymentTransactionResponse:
        """
        Accounts officer or Admin verifies or rejects a payment transaction.
        Automatically updates Application.payment_status and PaymentDetail.dues_amount upon approval.
        """
        role_str = user.role.value if hasattr(user.role, "value") else str(user.role)
        if role_str not in ("accounts", "admin", "subadmin"):
            raise ForbiddenException(detail="Only Accounts department or Admin can verify payments.")

        tx = (
            self.db.query(PaymentTransaction)
            .filter(
                PaymentTransaction.id == transaction_id,
                PaymentTransaction.application_id == application_id,
            )
            .first()
        )
        if not tx:
            raise NotFoundException(resource="PaymentTransaction", detail=f"Payment transaction {transaction_id} not found.")

        app = self.db.query(Application).filter(Application.id == application_id).first()
        action_clean = action.strip().lower()

        if action_clean == "verify":
            tx.verification_status = PaymentTransactionStatus.VERIFIED
            tx.accounts_verified_at = datetime.now(timezone.utc)
            tx.verified_by_id = user.id
            tx.rejection_reason = None
            if notes:
                tx.notes = f"{tx.notes or ''} [Accounts: {notes}]".strip()

            # Mark associated document as verified too
            if tx.receipt_document:
                tx.receipt_document.verification_status = VerificationStatus.VERIFIED
                tx.receipt_document.verified_by_id = user.id
                tx.receipt_document.verified_at = datetime.now(timezone.utc)

            # Recalculate totals
            total_price = float(app.ownership_detail.total_price) if (app.ownership_detail and app.ownership_detail.total_price) else 0.0
            all_verified = (
                self.db.query(PaymentTransaction)
                .filter(
                    PaymentTransaction.application_id == application_id,
                    PaymentTransaction.verification_status == PaymentTransactionStatus.VERIFIED,
                )
                .all()
            )
            current_total_paid = sum(float(t.amount) for t in all_verified) + float(tx.amount)

            # Auto-update application payment status
            if total_price > 0 and current_total_paid >= total_price:
                app.payment_status = PaymentStatus.PAID
            elif current_total_paid > 0:
                app.payment_status = PaymentStatus.PARTIAL

            # Auto-update dues in payment detail
            if app.payment_detail:
                app.payment_detail.dues_amount = max(0.0, total_price - current_total_paid)

            # Log Remark
            msg = f"Accounts verified payment of ৳ {float(tx.amount):,.2f} ({tx.category.value}). Clearance granted."
            remark = ApplicationRemark(
                application_id=application_id,
                user_id=user.id,
                remark=msg,
                visibility="internal",
            )
            self.db.add(remark)

        elif action_clean == "reject":
            tx.verification_status = PaymentTransactionStatus.REJECTED
            tx.verified_by_id = user.id
            tx.rejection_reason = rejection_reason or "Payment verification rejected by Accounts."

            if tx.receipt_document:
                tx.receipt_document.verification_status = VerificationStatus.REJECTED
                tx.receipt_document.verified_by_id = user.id
                tx.receipt_document.rejection_reason = rejection_reason

            msg = f"Accounts REJECTED payment of ৳ {float(tx.amount):,.2f}. Reason: {tx.rejection_reason}"
            remark = ApplicationRemark(
                application_id=application_id,
                user_id=user.id,
                remark=msg,
                visibility="internal",
            )
            self.db.add(remark)
        else:
            raise ValidationException(detail="Action must be 'verify' or 'reject'.")

        self.db.commit()
        self.db.refresh(tx)
        return self._to_response(tx)

    def list_all_transactions(
        self,
        status: Optional[str] = None,
        limit: int = 100,
    ) -> List[PaymentTransactionResponse]:
        """
        List payment transactions across all applications, optionally filtered by verification status.
        Useful for Accounts Clearance Queue.
        """
        query = (
            self.db.query(PaymentTransaction)
            .order_by(desc(PaymentTransaction.created_at))
        )
        if status:
            stat_clean = status.strip().lower()
            query = query.filter(PaymentTransaction.verification_status == stat_clean)
        txs = query.limit(limit).all()
        return [self._to_response(t) for t in txs]
