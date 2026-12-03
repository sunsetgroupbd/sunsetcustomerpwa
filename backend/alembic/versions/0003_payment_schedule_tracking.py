"""payment_schedule_tracking

Adds schedule snapshot fields to payment transactions so each payment records
the planned installment amount, the shortfall carried forward from earlier
rows, and the outstanding balance remaining after the payment.

Revision ID: 0003_payment_schedule_tracking
Revises: 0002_phase2_application_fields
Create Date: 2026-12-03 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = "0003_payment_schedule_tracking"
down_revision: Union[str, None] = "0002_phase2_application_fields"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Startup auto-migration may already have installed some or all columns.
    existing = {c['name'] for c in sa.inspect(op.get_bind()).get_columns('payment_transactions')}
    for name in ('scheduled_amount', 'carried_due', 'outstanding_after'):
        if name not in existing:
            op.add_column('payment_transactions', sa.Column(name, sa.Numeric(12, 2), nullable=True))


def downgrade() -> None:
    op.drop_column("payment_transactions", "outstanding_after")
    op.drop_column("payment_transactions", "carried_due")
    op.drop_column("payment_transactions", "scheduled_amount")
