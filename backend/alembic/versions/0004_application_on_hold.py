"""Add the application hold status."""

from alembic import op

revision = "0004_application_on_hold"
down_revision = "0003_payment_schedule_tracking"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        # Some installations use varchar columns from the initial migration.
        op.execute("""
            DO $$ BEGIN
                IF to_regtype('applicationstatus') IS NOT NULL THEN
                    ALTER TYPE applicationstatus ADD VALUE IF NOT EXISTS 'ON_HOLD';
                END IF;
            END $$;
        """)


def downgrade() -> None:
    # PostgreSQL cannot remove an enum value while preserving hold history.
    pass
