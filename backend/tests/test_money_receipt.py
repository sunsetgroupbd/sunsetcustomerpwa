"""Official money receipts: automatic MR-<year>-<serial> numbers and the receipt data."""

import unittest
from datetime import date, datetime, timezone
from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.core.exceptions import AuthorizationError, ValidationError
from app.db.base import Base
from app.models.application import Application, ApplicationStatus, OwnershipDetail
from app.models.business import Business
from app.models.payment_transaction import (
    PaymentCategory,
    PaymentTransaction,
    PaymentTransactionStatus,
    assign_receipt_numbers,
)
from app.models.user import User, UserRole
from app.services.money_receipt_service import MoneyReceiptService


class MoneyReceiptTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = Session(engine, autoflush=False)
        self.addCleanup(self.db.close)
        self.customer = User(full_name="Customer", role=UserRole.customer, mobile="4001")
        self.stranger = User(full_name="Other", role=UserRole.customer, mobile="4002")
        self.accounts = User(full_name="Accounts Officer", role=UserRole.accounts, mobile="4003")
        biz = Business(name="Suncare", code="SCH")
        self.db.add_all([self.customer, self.stranger, self.accounts, biz])
        self.db.commit()
        self.app = Application(
            application_number="SCH-1226-S-00001", customer_id=self.customer.id, business_id=biz.id,
            application_status=ApplicationStatus.APPROVED, application_date=date(2026, 1, 1),
        )
        self.db.add(self.app)
        self.db.flush()
        self.db.add(OwnershipDetail(application_id=self.app.id, number_of_ownership=1, total_price=Decimal("300000")))
        self.db.commit()

    def _tx(self, amount, verified_at=None, status=PaymentTransactionStatus.PENDING_VERIFICATION, notes=None):
        tx = PaymentTransaction(
            application_id=self.app.id, category=PaymentCategory.INSTALLMENT, installment_number=1,
            amount=Decimal(amount), payment_date=date(2026, 12, 1), verification_status=status,
            accounts_verified_at=verified_at, verified_by_id=self.accounts.id if verified_at else None, notes=notes,
        )
        self.db.add(tx)
        self.db.commit()
        return tx

    def _verify(self, tx, when):
        tx.verification_status = PaymentTransactionStatus.VERIFIED
        tx.accounts_verified_at = when
        tx.verified_by_id = self.accounts.id
        self.db.commit()

    def test_numbers_are_given_on_verification_in_order_and_restart_each_year(self):
        pending = self._tx("10000")
        self.assertIsNone(pending.receipt_number)  # no number before Accounts verifies

        self._verify(pending, datetime(2026, 12, 1, 5, tzinfo=timezone.utc))
        second = self._tx("20000")
        self._verify(second, datetime(2026, 12, 2, 5, tzinfo=timezone.utc))
        # 20:00 UTC on 31 Dec is already 1 Jan in Bangladesh -> next year's series.
        new_year = self._tx("5000")
        self._verify(new_year, datetime(2026, 12, 31, 20, tzinfo=timezone.utc))

        self.assertEqual(pending.receipt_number, "MR-2026-00001")
        self.assertEqual(second.receipt_number, "MR-2026-00002")
        self.assertEqual(new_year.receipt_number, "MR-2027-00001")

        # A number never changes once given.
        pending.notes = "edited later"
        self.db.commit()
        self.assertEqual(pending.receipt_number, "MR-2026-00001")

    def test_payments_saved_as_verified_get_numbers_and_backfill_fills_gaps(self):
        legacy = self._tx("50000", datetime(2026, 3, 1, tzinfo=timezone.utc),
                          PaymentTransactionStatus.VERIFIED, notes="Legacy paid balance")
        self.assertEqual(legacy.receipt_number, "MR-2026-00001")

        # Simulate a payment verified before receipt numbers existed: a direct database
        # update skips the automatic numbering.
        old = self._tx("7000")
        self.db.query(PaymentTransaction).filter(PaymentTransaction.id == old.id).update({
            "verification_status": PaymentTransactionStatus.VERIFIED,
            "accounts_verified_at": datetime(2026, 2, 1, tzinfo=timezone.utc),
        })
        self.db.commit()
        self.db.refresh(old)
        self.assertIsNone(old.receipt_number)
        assign_receipt_numbers(self.db, [old])
        self.db.commit()
        self.assertEqual(old.receipt_number, "MR-2026-00002")

    def test_receipt_data_and_access(self):
        first = self._tx("100000", datetime(2026, 12, 1, tzinfo=timezone.utc), PaymentTransactionStatus.VERIFIED)
        second = self._tx("50000", datetime(2026, 12, 5, tzinfo=timezone.utc), PaymentTransactionStatus.VERIFIED,
                          notes="Legacy paid balance")
        waiting = self._tx("1000")
        service = MoneyReceiptService(self.db)

        r1 = service.get(self.app.id, first.id, self.customer)
        self.assertEqual(r1["receipt_number"], "MR-2026-00001")
        self.assertEqual((r1["paid_to_date"], r1["balance"]), (100000.0, 200000.0))
        self.assertFalse(r1["is_previous_record"])
        r2 = service.get(self.app.id, second.id, self.accounts)
        self.assertEqual((r2["paid_to_date"], r2["balance"]), (150000.0, 150000.0))
        self.assertTrue(r2["is_previous_record"])
        self.assertEqual(r2["verified_by_name"], "Accounts Officer")

        with self.assertRaises(AuthorizationError):
            service.get(self.app.id, first.id, self.stranger)
        with self.assertRaises(ValidationError):
            service.get(self.app.id, waiting.id, self.customer)


if __name__ == "__main__":
    unittest.main()
