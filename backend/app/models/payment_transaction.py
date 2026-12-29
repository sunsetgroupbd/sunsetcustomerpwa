from __future__ import annotations

import enum
from datetime import date, datetime, timedelta, timezone
from typing import TYPE_CHECKING, Any, Optional

from sqlalchemy import (
    Date,
    DateTime,
    Enum as SAEnum,
    ForeignKey,
    Integer,
    JSON,
    Numeric,
    String,
    Text,
    event,
    func,
    text,
)
from sqlalchemy.orm import Mapped, Session, mapped_column, relationship

from app.db.base import Base

if TYPE_CHECKING:
    from app.models.application import Application
    from app.models.document import Document
    from app.models.user import User


class PaymentCategory(str, enum.Enum):
    BOOKING_MONEY = "booking_money"
    DOWN_PAYMENT = "down_payment"
    INSTALLMENT = "installment"
    ONE_TIME_FULL = "one_time_full"
    OTHER = "other"


# Payment method of the entries that move paid money between applications in a
# partial share transfer. They are not money received: no receipt number, no
# money receipt, not on the Accounts register.
TRANSFER_ADJUSTMENT_METHOD = "share_transfer"


class PaymentTransactionStatus(str, enum.Enum):
    PENDING_VERIFICATION = "pending_verification"
    VERIFIED = "verified"
    REJECTED = "rejected"


class PaymentTransaction(Base):
    __tablename__ = "payment_transactions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    application_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("applications.id", ondelete="CASCADE"), nullable=False, index=True
    )
    recorded_by_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    verified_by_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )

    category: Mapped[PaymentCategory] = mapped_column(
        SAEnum(PaymentCategory, name="paymentcategory", native_enum=False),
        nullable=False,
        default=PaymentCategory.INSTALLMENT,
    )
    installment_number: Mapped[int | None] = mapped_column(Integer, nullable=True)
    amount: Mapped[Numeric] = mapped_column(Numeric(12, 2), nullable=False)  # type: ignore[type-arg]

    # Schedule snapshot captured when the payment is recorded. The planned
    # amount of the agreed row stays fixed; carried_due is the shortfall rolled
    # forward from earlier rows, and outstanding_after is what remains on this
    # row after this payment.
    scheduled_amount: Mapped[Numeric | None] = mapped_column(Numeric(12, 2), nullable=True)  # type: ignore[type-arg]
    carried_due: Mapped[Numeric | None] = mapped_column(Numeric(12, 2), nullable=True)  # type: ignore[type-arg]
    outstanding_after: Mapped[Numeric | None] = mapped_column(Numeric(12, 2), nullable=True)  # type: ignore[type-arg]
    payment_method: Mapped[str] = mapped_column(String(50), nullable=False, default="bank_transfer")
    
    # Banking / Reference Details
    bank_name: Mapped[str | None] = mapped_column(String(150), nullable=True)
    branch_name: Mapped[str | None] = mapped_column(String(150), nullable=True)
    transaction_reference: Mapped[str | None] = mapped_column(String(100), nullable=True, index=True)
    company_bank_account: Mapped[str | None] = mapped_column(String(150), nullable=True)
    payment_date: Mapped[date] = mapped_column(Date, nullable=False, default=date.today)

    # Document (Money Receipt / Bank Deposit Slip)
    receipt_document_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("documents.id", ondelete="SET NULL"), nullable=True
    )
    receipt_documents: Mapped[list[dict[str, Any]] | None] = mapped_column(JSON, nullable=True)

    # Accounts Verification
    verification_status: Mapped[PaymentTransactionStatus] = mapped_column(
        SAEnum(PaymentTransactionStatus, name="paymenttransactionstatus", native_enum=False),
        nullable=False,
        default=PaymentTransactionStatus.PENDING_VERIFICATION,
        index=True,
    )
    accounts_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Official money receipt number, given automatically once the payment is verified
    # (MR-<year>-<serial>, serial restarting each year). Never changes afterwards.
    receipt_number: Mapped[str | None] = mapped_column(String(30), nullable=True, unique=True, index=True)
    rejection_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), onupdate=func.now(), nullable=True
    )

    # Relationships
    application: Mapped[Application] = relationship("Application", back_populates="payment_transactions")
    recorded_by: Mapped[Optional[User]] = relationship("User", foreign_keys=[recorded_by_id])
    verified_by: Mapped[Optional[User]] = relationship("User", foreign_keys=[verified_by_id])
    receipt_document: Mapped[Optional[Document]] = relationship("Document", foreign_keys=[receipt_document_id])


# ---------------------------------------------------------------------------
# Official money receipt numbers
# ---------------------------------------------------------------------------

_BD_TZ = timezone(timedelta(hours=6))
RECEIPT_PREFIX = "MR"


def receipt_year(tx: PaymentTransaction) -> int:
    """Year of the receipt: when Accounts verified it, in Bangladesh time."""
    when = tx.accounts_verified_at or datetime.now(timezone.utc)
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    return when.astimezone(_BD_TZ).year


def _last_serial(session: Session, prefix: str) -> int:
    with session.no_autoflush:
        numbers = (
            session.query(PaymentTransaction.receipt_number)
            .filter(PaymentTransaction.receipt_number.like(f"{prefix}%"))
            .all()
        )
    best = 0
    for (number,) in numbers:
        try:
            best = max(best, int(str(number).rsplit("-", 1)[-1]))
        except ValueError:
            continue
    return best


def assign_receipt_numbers(session: Session, transactions: list[PaymentTransaction]) -> None:
    """Give each verified payment without a number the next MR-<year>-<serial>."""
    pending = [
        t for t in transactions
        if not t.receipt_number
        and t.verification_status == PaymentTransactionStatus.VERIFIED
        and t.payment_method != TRANSFER_ADJUSTMENT_METHOD
    ]
    if not pending:
        return
    bind = session.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        # One numbering at a time across the server, so two verifications never share a number.
        session.execute(text("SELECT pg_advisory_xact_lock(724001)"))
    next_serial: dict[str, int] = {}
    pending.sort(key=lambda t: (t.accounts_verified_at or datetime.max.replace(tzinfo=timezone.utc), t.id or 0))
    for tx in pending:
        prefix = f"{RECEIPT_PREFIX}-{receipt_year(tx)}-"
        if prefix not in next_serial:
            next_serial[prefix] = _last_serial(session, prefix)
        next_serial[prefix] += 1
        tx.receipt_number = f"{prefix}{next_serial[prefix]:05d}"


@event.listens_for(Session, "before_flush")
def _number_verified_payments(session: Session, flush_context, instances) -> None:
    candidates = [
        obj for obj in list(session.new) + list(session.dirty)
        if isinstance(obj, PaymentTransaction)
    ]
    if candidates:
        assign_receipt_numbers(session, candidates)
