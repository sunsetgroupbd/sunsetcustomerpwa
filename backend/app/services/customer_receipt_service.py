"""Money receipts for the customer portal.

Customers see one official online money receipt per payment that Accounts has
verified. The receipt photos CR staff upload are for internal checking only and
are never sent to customers (a phone photo of a paper slip can be unclear).
"""
from __future__ import annotations

from datetime import date, datetime
from typing import Any

from sqlalchemy.orm import Session, joinedload

from app.models.application import Application
from app.models.payment_transaction import TRANSFER_ADJUSTMENT_METHOD, PaymentTransaction, PaymentTransactionStatus


def _enum_value(value: Any) -> str:
    return value.value if hasattr(value, "value") else str(value)


def _iso(value: date | datetime | None) -> str | None:
    return value.isoformat() if value else None


class CustomerReceiptService:
    def __init__(self, db: Session):
        self.db = db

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

        txs = (
            self.db.query(PaymentTransaction)
            .filter(PaymentTransaction.application_id.in_(list(app_by_id)))
            .all()
        )

        receipts: list[dict[str, Any]] = []
        pending_count = 0
        for tx in txs:
            status = _enum_value(tx.verification_status)
            if status == PaymentTransactionStatus.PENDING_VERIFICATION.value:
                pending_count += 1
                continue
            if status != PaymentTransactionStatus.VERIFIED.value:
                continue
            if tx.payment_method == TRANSFER_ADJUSTMENT_METHOD:
                continue  # moved by a share transfer, not money received
            app = app_by_id.get(tx.application_id)
            receipts.append({
                "key": f"payment-{tx.id}",
                "transaction_id": tx.id,
                "receipt_number": tx.receipt_number,
                "application_id": tx.application_id,
                "application_number": app.application_number if app else None,
                "project_name": app.business_name if app else None,
                "category": _enum_value(tx.category),
                "installment_number": tx.installment_number,
                "amount": float(tx.amount) if tx.amount is not None else None,
                "payment_date": _iso(tx.payment_date),
                "payment_method": tx.payment_method,
                "verified_at": _iso(tx.accounts_verified_at),
            })

        receipts.sort(key=lambda r: (r["payment_date"] or "", r["receipt_number"] or ""), reverse=True)
        return {"receipts": receipts, "pending_count": pending_count}
