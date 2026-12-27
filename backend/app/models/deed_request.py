"""Deed requests sent by the sales dashboard for an onboarded customer."""

from __future__ import annotations

import enum
from datetime import datetime

from sqlalchemy import DateTime, Enum, ForeignKey, Integer, JSON, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


class DeedRequestStatus(str, enum.Enum):
    pending = "pending"
    in_progress = "in_progress"
    completed = "completed"
    cancelled = "cancelled"


class DeedRequest(Base):
    """One request per external lead: a repeat of the same lead.id is the same request."""

    __tablename__ = "deed_requests"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    external_lead_id: Mapped[str | None] = mapped_column(String(100), nullable=True, unique=True, index=True)
    incoming_lead_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("incoming_leads.id", ondelete="SET NULL"), nullable=True, index=True
    )
    customer_user_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    application_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("applications.id", ondelete="SET NULL"), nullable=True, index=True
    )

    customer_name: Mapped[str] = mapped_column(String(200), nullable=False)
    customer_phone: Mapped[str] = mapped_column(String(20), nullable=False, index=True)

    # Who asked for it on the sales dashboard, and why.
    requested_by_info: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    requested_at: Mapped[str | None] = mapped_column(String(100), nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    received_count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    raw_payload: Mapped[dict | None] = mapped_column(JSON, nullable=True)

    status: Mapped[DeedRequestStatus] = mapped_column(
        Enum(DeedRequestStatus, name="deedrequeststatus", native_enum=False),
        nullable=False,
        default=DeedRequestStatus.pending,
        index=True,
    )
    handled_by_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    handled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cr_note: Mapped[str | None] = mapped_column(Text, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    handled_by: Mapped["User | None"] = relationship("User", foreign_keys=[handled_by_id])  # noqa: F821
    customer_user: Mapped["User | None"] = relationship("User", foreign_keys=[customer_user_id])  # noqa: F821
    application: Mapped["Application | None"] = relationship("Application", foreign_keys=[application_id])  # noqa: F821
