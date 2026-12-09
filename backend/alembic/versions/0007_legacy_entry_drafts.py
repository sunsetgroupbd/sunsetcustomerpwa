"""Add dealing officer to applications and the legacy entry draft store.

Revision ID: 0007_legacy_entry_drafts
Revises: 0006_application_archive
Create Date: 2026-12-09 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0007_legacy_entry_drafts"
down_revision: Union[str, None] = "0006_application_archive"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    if "applications" in inspector.get_table_names():
        existing = {c["name"] for c in inspector.get_columns("applications")}
        if "dealing_officer_name" not in existing:
            op.add_column(
                "applications",
                sa.Column("dealing_officer_name", sa.String(length=255), nullable=True),
            )
        indexes = {idx["name"] for idx in inspector.get_indexes("applications")}
        if "ix_applications_dealing_officer_name" not in indexes:
            op.create_index(
                "ix_applications_dealing_officer_name",
                "applications",
                ["dealing_officer_name"],
            )

    if "legacy_entry_drafts" not in inspector.get_table_names():
        op.create_table(
            "legacy_entry_drafts",
            sa.Column("id", sa.Integer(), nullable=False),
            sa.Column("owner_id", sa.Integer(), nullable=False),
            sa.Column("data", sa.JSON(), nullable=False),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                server_default=sa.func.now(),
                nullable=False,
            ),
            sa.Column(
                "updated_at",
                sa.DateTime(timezone=True),
                server_default=sa.func.now(),
                nullable=True,
            ),
            sa.ForeignKeyConstraint(["owner_id"], ["users.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index(
            "ix_legacy_entry_drafts_owner_id",
            "legacy_entry_drafts",
            ["owner_id"],
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "legacy_entry_drafts" in inspector.get_table_names():
        op.drop_index("ix_legacy_entry_drafts_owner_id", table_name="legacy_entry_drafts")
        op.drop_table("legacy_entry_drafts")

    if "applications" in inspector.get_table_names():
        indexes = {idx["name"] for idx in inspector.get_indexes("applications")}
        if "ix_applications_dealing_officer_name" in indexes:
            op.drop_index("ix_applications_dealing_officer_name", table_name="applications")
        columns = {c["name"] for c in inspector.get_columns("applications")}
        if "dealing_officer_name" in columns:
            op.drop_column("applications", "dealing_officer_name")
