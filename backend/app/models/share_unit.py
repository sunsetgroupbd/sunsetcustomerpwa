"""Share units: one permanent ID per unit sold, per project.

A Gold package is 5 units; a Gold Super Combo is 5 units in each of its four
projects. Units stay with the application that holds them, so a whole
application transfer moves them with it. Units are never deleted: when an
application is cancelled they are voided, so an ID is never given out twice.
Staff only; customers see unit counts, not IDs.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, Numeric, String, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class ShareUnit(Base):
    __tablename__ = "share_units"
    __table_args__ = (
        UniqueConstraint("project_code", "package_code", "serial", name="uq_share_units_serial"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    # e.g. SKH-G-000451: project, package letter, serial within that project and package.
    unit_code: Mapped[str] = mapped_column(String(30), unique=True, nullable=False, index=True)
    project_code: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    package_code: Mapped[str] = mapped_column(String(2), nullable=False)
    serial: Mapped[int] = mapped_column(Integer, nullable=False)
    package: Mapped[str | None] = mapped_column(String(50), nullable=True)

    # The application that holds the unit now, and the one it was first sold with.
    application_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("applications.id", ondelete="CASCADE"), nullable=False, index=True
    )
    origin_application_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("applications.id", ondelete="SET NULL"), nullable=True
    )
    # Sold as part of a Super Combo rather than directly.
    via_combo: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, index=True)
    # Value of this unit at the agreed price (Super Combo: the project's share).
    # Kept on the unit because, once units are split off, it can no longer be
    # worked out from the application's package.
    value: Mapped[object | None] = mapped_column(Numeric(14, 2), nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    voided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
