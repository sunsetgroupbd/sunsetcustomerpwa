"""Add soft-delete / archive fields to applications.

Revision ID: 0006_application_archive
Revises: 0005_app_settings
Create Date: 2026-12-05 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0006_application_archive"
down_revision: Union[str, None] = "0005_app_settings"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    existing = {c["name"] for c in sa.inspect(bind).get_columns("applications")}

    if "is_archived" not in existing:
        op.add_column(
            "applications",
            sa.Column("is_archived", sa.Boolean(), nullable=False, server_default=sa.false()),
        )
    if "archived_at" not in existing:
        op.add_column("applications", sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True))
    if "archived_by_id" not in existing:
        op.add_column("applications", sa.Column("archived_by_id", sa.Integer(), nullable=True))
        op.create_foreign_key(
            "fk_applications_archived_by_id_users",
            "applications",
            "users",
            ["archived_by_id"],
            ["id"],
            ondelete="SET NULL",
        )
    if "archived_reason" not in existing:
        op.add_column("applications", sa.Column("archived_reason", sa.Text(), nullable=True))

    indexes = {idx["name"] for idx in sa.inspect(bind).get_indexes("applications")}
    if "ix_applications_is_archived" not in indexes:
        op.create_index("ix_applications_is_archived", "applications", ["is_archived"])


def downgrade() -> None:
    op.drop_index("ix_applications_is_archived", table_name="applications")
    op.drop_constraint("fk_applications_archived_by_id_users", "applications", type_="foreignkey")
    op.drop_column("applications", "archived_reason")
    op.drop_column("applications", "archived_by_id")
    op.drop_column("applications", "archived_at")
    op.drop_column("applications", "is_archived")
