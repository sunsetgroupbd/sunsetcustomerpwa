"""phase2_application_fields

Adds Division Name / Form Type and the independent Phase 2 lifecycle fields
to applications, plus Profession / Occupation to applicant info.

Revision ID: 0002_phase2_application_fields
Revises: 0001_initial_tables
Create Date: 2026-12-03 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = "0002_phase2_application_fields"
down_revision: Union[str, None] = "0001_initial_tables"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("applications", sa.Column("division_name", sa.String(length=100), nullable=True))
    op.add_column("applications", sa.Column("division_name_custom", sa.String(length=150), nullable=True))
    op.add_column(
        "applications",
        sa.Column("phase2_status", sa.String(length=30), nullable=False, server_default="draft"),
    )
    op.add_column("applications", sa.Column("phase2_submitted_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("applications", sa.Column("phase2_reviewed_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("applications", sa.Column("phase2_reviewed_by_id", sa.Integer(), nullable=True))
    op.add_column("applications", sa.Column("phase2_rejection_reason", sa.Text(), nullable=True))

    op.create_foreign_key(
        "fk_applications_phase2_reviewed_by_id_users",
        "applications",
        "users",
        ["phase2_reviewed_by_id"],
        ["id"],
    )
    op.create_index("ix_applications_division_name", "applications", ["division_name"], unique=False)
    op.create_index("ix_applications_phase2_status", "applications", ["phase2_status"], unique=False)

    op.add_column("applicant_infos", sa.Column("profession", sa.String(length=255), nullable=True))
    op.add_column("applicant_infos", sa.Column("occupation", sa.String(length=255), nullable=True))


def downgrade() -> None:
    op.drop_column("applicant_infos", "occupation")
    op.drop_column("applicant_infos", "profession")

    op.drop_index("ix_applications_phase2_status", table_name="applications")
    op.drop_index("ix_applications_division_name", table_name="applications")
    op.drop_constraint(
        "fk_applications_phase2_reviewed_by_id_users",
        "applications",
        type_="foreignkey",
    )
    op.drop_column("applications", "phase2_rejection_reason")
    op.drop_column("applications", "phase2_reviewed_by_id")
    op.drop_column("applications", "phase2_reviewed_at")
    op.drop_column("applications", "phase2_submitted_at")
    op.drop_column("applications", "phase2_status")
    op.drop_column("applications", "division_name_custom")
    op.drop_column("applications", "division_name")
