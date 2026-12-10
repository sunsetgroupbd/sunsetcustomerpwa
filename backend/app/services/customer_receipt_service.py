"""Approved money receipts for the customer portal.

Receipts reach the database two ways:
  * attached to a payment record (PaymentTransaction.receipt_document_id /
    receipt_documents), approved when Accounts verifies the payment;
  * uploaded on their own as a money_receipt document (initial booking receipt,
    previous-entry receipts), approved when the document itself is verified.

The customer sees only approved receipts, with a fresh link for each file.
"""
from __future__ import annotations

from datetime import date, datetime
from typing import Any

from sqlalchemy.orm import Session, joinedload

from app.models.application import Application
from app.models.document import Document, DocumentType, VerificationStatus
from app.models.payment_transaction import PaymentTransaction, PaymentTransactionStatus
from app.services.file_storage import FileStorageService

RECEIPT_TYPES = (DocumentType.MONEY_RECEIPT, DocumentType.PAYMENT_PROOF)


def _enum_value(value: Any) -> str:
    return value.value if hasattr(value, "value") else str(value)


def _iso(value: date | datetime | None) -> str | None:
    return value.isoformat() if value else None


class CustomerReceiptService:
    def __init__(self, db: Session):
        self.db = db
        self._storage = FileStorageService()

    async def _file_entry(self, doc: Document | None, fallback: dict[str, Any] | None = None) -> dict[str, Any] | None:
        if doc is not None:
            try:
                url = await self._storage.generate_signed_url(doc.file_key)
            except Exception:
                url = f"/api/v1/uploads/{doc.file_key}"
            return {
                "document_id": doc.id,
                "file_name": doc.original_filename,
                "mime_type": doc.mime_type,
                "url": url,
            }
        if fallback and fallback.get("url"):
            return {
                "document_id": fallback.get("id"),
                "file_name": fallback.get("file_name") or "Receipt",
                "mime_type": None,
                "url": fallback.get("url"),
            }
        return None

    async def list_for_customer(self, customer_id: int) -> dict[str, Any]:
        apps = (
            self.db.query(Application)
            .options(joinedload(Application.business))
            .filter(Application.customer_id == customer_id)
            .all()
        )
        if not apps:
            return {"receipts": [], "pending_count": 0}

        app_by_id = {a.id: a for a in apps}
        app_ids = list(app_by_id)

        docs = (
            self.db.query(Document)
            .filter(Document.application_id.in_(app_ids), Document.document_type.in_(RECEIPT_TYPES))
            .all()
        )
        doc_by_id = {d.id: d for d in docs}

        txs = (
            self.db.query(PaymentTransaction)
            .filter(PaymentTransaction.application_id.in_(app_ids))
            .all()
        )

        def app_info(app_id: int) -> dict[str, Any]:
            app = app_by_id.get(app_id)
            return {
                "application_id": app_id,
                "application_number": app.application_number if app else None,
                "project_name": app.business_name if app else None,
            }

        receipts: list[dict[str, Any]] = []
        pending_count = 0
        linked_doc_ids: set[int] = set()

        for tx in txs:
            meta = list(tx.receipt_documents or [])
            ids = [m.get("id") for m in meta if m.get("id")]
            if tx.receipt_document_id and tx.receipt_document_id not in ids:
                ids.insert(0, tx.receipt_document_id)
            linked_doc_ids.update(i for i in ids if isinstance(i, int))
            if not ids and not meta:
                continue  # payment recorded without a receipt file

            status = _enum_value(tx.verification_status)
            if status == PaymentTransactionStatus.PENDING_VERIFICATION.value:
                pending_count += 1
            if status != PaymentTransactionStatus.VERIFIED.value:
                continue

            files = []
            meta_by_id = {m.get("id"): m for m in meta}
            for doc_id in ids:
                entry = await self._file_entry(doc_by_id.get(doc_id), meta_by_id.get(doc_id))
                if entry:
                    files.append(entry)
            if not ids:
                for m in meta:
                    entry = await self._file_entry(None, m)
                    if entry:
                        files.append(entry)
            if not files:
                continue

            receipts.append({
                "key": f"payment-{tx.id}",
                **app_info(tx.application_id),
                "source": "payment",
                "category": _enum_value(tx.category),
                "installment_number": tx.installment_number,
                "amount": float(tx.amount) if tx.amount is not None else None,
                "payment_date": _iso(tx.payment_date),
                "payment_method": tx.payment_method,
                "transaction_reference": tx.transaction_reference,
                "verified_at": _iso(tx.accounts_verified_at),
                "files": files,
            })

        for doc in docs:
            if doc.id in linked_doc_ids:
                continue
            status = _enum_value(doc.verification_status)
            if status == VerificationStatus.PENDING.value:
                pending_count += 1
            if status != VerificationStatus.VERIFIED.value:
                continue
            entry = await self._file_entry(doc)
            receipts.append({
                "key": f"document-{doc.id}",
                **app_info(doc.application_id),
                "source": "document",
                "category": "money_receipt",
                "installment_number": None,
                "amount": None,
                "payment_date": _iso(doc.created_at),
                "payment_method": None,
                "transaction_reference": None,
                "verified_at": _iso(doc.verified_at),
                "files": [entry] if entry else [],
            })

        receipts.sort(key=lambda r: (r["payment_date"] or "", r["key"]), reverse=True)
        return {"receipts": receipts, "pending_count": pending_count}
