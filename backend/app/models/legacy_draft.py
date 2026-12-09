from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, ForeignKey, Integer, JSON, func
from sqlalchemy.orm import Mapped, mapped_column, relationship as sa_relationship

from app.db.base import Base


class LegacyEntryDraft(Base):
    """A partially completed manual previous-application entry.

    Drafts are deliberately stored as JSON instead of half-created
    ``Application`` rows: no schedules, payments or application IDs are
    generated until the CR finally saves the real record. This makes repeated
    edits safe and keeps the application numbering sequence clean.
    """

    __tablename__ = "legacy_entry_drafts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    owner_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    data: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=True
    )

    owner: Mapped["User"] = sa_relationship("User")  # noqa: F821

    @property
    def owner_name(self) -> str | None:
        return self.owner.full_name if self.owner else None
