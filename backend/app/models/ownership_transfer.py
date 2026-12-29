"""Share (ownership) transfer: one application moves from its owner to a buyer.

Flow: CR requests -> Sub-admin approves -> Accounts confirms the fee (only when
a transfer fee is charged) -> the transfer is applied to the application.
"""
import enum
from datetime import date, datetime
from typing import Any

from sqlalchemy import JSON, Date, DateTime, ForeignKey, Integer, Numeric, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


class TransferStatus(str, enum.Enum):
    PENDING_SUBADMIN = "pending_subadmin"
    PENDING_ACCOUNTS = "pending_accounts"
    COMPLETED = "completed"
    REJECTED = "rejected"
    CANCELLED = "cancelled"


OPEN_TRANSFER_STATUSES = (TransferStatus.PENDING_SUBADMIN.value, TransferStatus.PENDING_ACCOUNTS.value)


class OwnershipTransfer(Base):
    __tablename__ = "ownership_transfers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    application_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("applications.id", ondelete="CASCADE"), nullable=False, index=True
    )
    status: Mapped[str] = mapped_column(
        String(30), nullable=False, default=TransferStatus.PENDING_SUBADMIN.value, index=True
    )
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    transfer_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    transfer_fee: Mapped[Any] = mapped_column(Numeric(12, 2), nullable=False, default=0)

    # Buyer details as entered by CR (applicant fields + nominee).
    buyer: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    # Partial transfer: the unit IDs that move to the buyer's new application.
    # Empty means the whole application moves.
    unit_codes: Mapped[list[str] | None] = mapped_column(JSON, nullable=True)
    split_application_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("applications.id", ondelete="SET NULL"), nullable=True
    )
    # Owner details at the moment the transfer was applied (for history and old receipts).
    seller_snapshot: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)

    from_customer_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    to_customer_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )

    requested_by_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    subadmin_reviewed_by_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    subadmin_reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    subadmin_notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    accounts_reviewed_by_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    accounts_reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    accounts_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    fee_payment_method: Mapped[str | None] = mapped_column(String(50), nullable=True)
    fee_reference: Mapped[str | None] = mapped_column(String(150), nullable=True)

    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), onupdate=func.now(), nullable=True
    )

    application: Mapped["Application"] = relationship("Application", foreign_keys=[application_id])  # noqa: F821
    split_application: Mapped["Application | None"] = relationship(  # noqa: F821
        "Application", foreign_keys=[split_application_id]
    )
    requested_by: Mapped["User | None"] = relationship("User", foreign_keys=[requested_by_id])  # noqa: F821
    subadmin_reviewed_by: Mapped["User | None"] = relationship(  # noqa: F821
        "User", foreign_keys=[subadmin_reviewed_by_id]
    )
    accounts_reviewed_by: Mapped["User | None"] = relationship(  # noqa: F821
        "User", foreign_keys=[accounts_reviewed_by_id]
    )
