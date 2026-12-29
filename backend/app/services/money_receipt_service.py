"""Official money receipt for one verified payment (the online receipt)."""
from __future__ import annotations

from decimal import Decimal
from typing import Any

from sqlalchemy.orm import Session, joinedload

from app.core.exceptions import AuthorizationError, NotFoundError, ValidationError
from app.models.application import Application
from app.models.payment_transaction import (
    TRANSFER_ADJUSTMENT_METHOD,
    PaymentTransaction,
    PaymentTransactionStatus,
    assign_receipt_numbers,
)
from app.models.user import User

STAFF_ROLES = {"admin", "subadmin", "cr", "accounts"}


def _role(user: User) -> str:
    return user.role.value if hasattr(user.role, "value") else str(user.role)


class MoneyReceiptService:
    def __init__(self, db: Session):
        self.db = db

    def get(self, application_id: int, transaction_id: int, user: User) -> dict[str, Any]:
        app = (
            self.db.query(Application)
            .options(
                joinedload(Application.business),
                joinedload(Application.ownership_detail),
                joinedload(Application.applicant_info),
                joinedload(Application.customer),
            )
            .filter(Application.id == application_id)
            .first()
        )
        if not app:
            raise NotFoundError("Application not found")

        role = _role(user)
        if role == "customer":
            if app.customer_id != user.id:
                raise AuthorizationError("You cannot view this receipt.")
        elif role == "sales":
            if app.sales_agent_id != user.id:
                raise AuthorizationError("You cannot view this receipt.")
        elif role not in STAFF_ROLES:
            raise AuthorizationError("You cannot view this receipt.")

        tx = (
            self.db.query(PaymentTransaction)
            .options(joinedload(PaymentTransaction.verified_by))
            .filter(PaymentTransaction.id == transaction_id, PaymentTransaction.application_id == app.id)
            .first()
        )
        if not tx:
            raise NotFoundError("Payment not found")
        if tx.verification_status != PaymentTransactionStatus.VERIFIED:
            raise ValidationError("A money receipt is issued only after Accounts verifies the payment.")
        if tx.payment_method == TRANSFER_ADJUSTMENT_METHOD:
            raise ValidationError("This entry moved paid money in a share transfer; it has no money receipt.")
        if not tx.receipt_number:  # safety net; normally assigned when verified
            assign_receipt_numbers(self.db, [tx])
            self.db.commit()

        verified = (
            self.db.query(PaymentTransaction)
            .filter(
                PaymentTransaction.application_id == app.id,
                PaymentTransaction.verification_status == PaymentTransactionStatus.VERIFIED,
            )
            .all()
        )
        # Paid up to and including this receipt, in receipt order.
        order = lambda t: (t.receipt_number or "", t.id)  # noqa: E731
        paid_to_date = sum(
            (Decimal(str(t.amount)) for t in verified if order(t) <= order(tx)), Decimal(0)
        )
        od = app.ownership_detail
        total_price = Decimal(str(od.total_price)) if od and od.total_price is not None else None
        balance = max(Decimal(0), total_price - paid_to_date) if total_price is not None else None

        # A receipt issued before a share transfer stays in the seller's name.
        from app.services.ownership_transfer_service import owner_snapshot_at

        seller = owner_snapshot_at(self.db, app.id, tx.accounts_verified_at or tx.created_at)
        customer_name = seller.get("customer_name") if seller else app.customer_name
        customer_id_number = seller.get("customer_id_number") if seller else app.customer_id_number
        customer_phone = seller.get("customer_phone") if seller else app.customer_phone

        return {
            "receipt_number": tx.receipt_number,
            "issued_at": tx.accounts_verified_at.isoformat() if tx.accounts_verified_at else None,
            "is_previous_record": (tx.notes or "").startswith("Legacy paid balance"),
            "company_name": "Sunset Group",
            "project_name": app.business_name,
            "project_code": app.business_code,
            "application_id": app.id,
            "application_number": app.application_number,
            "customer_name": customer_name,
            "customer_id_number": customer_id_number,
            "customer_phone": customer_phone,
            "package": od.package if od else None,
            "number_of_ownership": od.number_of_ownership if od else None,
            "transaction_id": tx.id,
            "category": tx.category.value if hasattr(tx.category, "value") else str(tx.category),
            "installment_number": tx.installment_number,
            "amount": float(tx.amount),
            "payment_date": tx.payment_date.isoformat() if tx.payment_date else None,
            "payment_method": tx.payment_method,
            "bank_name": tx.bank_name,
            "branch_name": tx.branch_name,
            "transaction_reference": tx.transaction_reference,
            "verified_by_name": tx.verified_by.full_name if tx.verified_by else None,
            "total_price": float(total_price) if total_price is not None else None,
            "paid_to_date": float(paid_to_date),
            "balance": float(balance) if balance is not None else None,
        }
