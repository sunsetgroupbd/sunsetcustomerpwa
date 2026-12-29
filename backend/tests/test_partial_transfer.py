"""Partial share transfer: CR picks unit IDs; the buyer gets a new Custom application."""

import unittest
from datetime import date, datetime, timezone
from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.core.exceptions import ValidationError
from app.db.base import Base
from app.models.application import (
    ApplicantInfo,
    Application,
    ApplicationStatus,
    OwnershipDetail,
    PaymentDetail,
)
from app.models.business import Business
from app.models.ownership_transfer import OwnershipTransfer
from app.models.payment_transaction import (
    TRANSFER_ADJUSTMENT_METHOD,
    PaymentCategory,
    PaymentTransaction,
    PaymentTransactionStatus,
)
from app.models.share_unit import ShareUnit
from app.models.user import User, UserRole
from app.services.customer_receipt_service import CustomerReceiptService
from app.services.money_receipt_service import MoneyReceiptService
from app.services.ownership_transfer_service import OwnershipTransferService
from app.services.share_unit_service import ShareUnitService
from tests.test_ownership_transfer import BUYER


class PartialTransferTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = Session(engine, autoflush=False)
        self.addCleanup(self.db.close)
        self.seller = User(full_name="Rahim Uddin", role=UserRole.customer, mobile="01711000111",
                           customer_id_number="SG-0111-0101-0001")
        self.cr = User(full_name="CR One", role=UserRole.cr, mobile="5001")
        self.subadmin = User(full_name="Sub Admin", role=UserRole.subadmin, mobile="5002")
        self.combo = Business(name="Super Combo", code="SPC")
        self.skh = Business(name="Sunset Kuakata Hotel", code="SKH")
        self.db.add_all([self.seller, self.cr, self.subadmin, self.combo, self.skh,
                         Business(name="DFI", code="DFI"), Business(name="SCH", code="SCH")])
        self.db.commit()
        self.app = Application(
            application_number="SPC-0126-G-00001", customer_id=self.seller.id, business_id=self.combo.id,
            application_status=ApplicationStatus.APPROVED, application_date=date(2026, 1, 1),
        )
        self.db.add(self.app)
        self.db.flush()
        self.db.add_all([
            OwnershipDetail(application_id=self.app.id, package="Gold", number_of_ownership=1,
                            total_price=Decimal("2000000")),
            ApplicantInfo(application_id=self.app.id, full_name_en="Rahim Uddin", mobile_number="01711000111"),
            PaymentDetail(
                application_id=self.app.id, booking_money=Decimal("400000"), token_money=Decimal("50000"),
                installment_amount=Decimal("100000"), number_of_installments=3,
                booking_schedule=[{"installment_no": 1, "date": "2026-01-10", "amount": 200000},
                                  {"installment_no": 2, "date": "2026-02-10", "amount": 200000}],
                installment_schedule=[{"installment_no": i, "date": f"2026-0{i + 2}-10", "amount": 516666.67}
                                      for i in (1, 2)] + [{"installment_no": 3, "date": "2026-06-10",
                                                           "amount": 516666.66, "row_type": "rest_due"}],
            ),
        ])
        self.paid = [
            self._tx(PaymentCategory.OTHER, "50000", None),
            self._tx(PaymentCategory.BOOKING_MONEY, "200000", 1),
            self._tx(PaymentCategory.BOOKING_MONEY, "100000", 2),
        ]
        self.db.commit()
        ShareUnitService(self.db).sync(self.app)
        self.db.commit()
        self.service = OwnershipTransferService(self.db)
        self.pick = ["SKH-G-000001", "SKH-G-000002", "SKH-G-000003", "DFI-G-000001", "DFI-G-000002"]

    def _tx(self, category, amount, no, status=PaymentTransactionStatus.VERIFIED):
        tx = PaymentTransaction(
            application_id=self.app.id, category=category, amount=Decimal(amount), installment_number=no,
            payment_date=date(2026, 1, 10), verification_status=status, payment_method="cash",
            accounts_verified_at=datetime.now(timezone.utc) if status == PaymentTransactionStatus.VERIFIED else None,
        )
        self.db.add(tx)
        return tx

    def _request(self, codes):
        return self.service.create(
            {"application_id": self.app.id, "reason": "Sold part", "buyer": dict(BUYER), "unit_codes": codes},
            self.cr,
        )

    def test_preview_uses_combo_unit_values(self):
        p = self.service.preview_split({"application_id": self.app.id, "unit_codes": self.pick}, self.cr)
        self.assertEqual(p["buyer_value"], 598000.0)  # 3 x 1,26,000 + 2 x 1,10,000
        self.assertEqual(p["seller_value"], 1402000.0)
        self.assertEqual(p["projects"], {"SKH": 3, "DFI": 2})
        self.assertEqual(p["buyer_paid"], round(350000 * 0.299, 2))
        self.assertEqual(p["unit_count"], 5)
        self.assertEqual(p["total_units"], 20)

    def test_completed_split_moves_units_price_schedule_and_paid(self):
        t = self._request(self.pick)
        self.assertTrue(t["is_partial"])
        self.assertEqual(t["split"]["buyer_value"], 598000.0)
        done = self.service.review(t["id"], {"action": "approve"}, self.subadmin)
        self.assertEqual(done["status"], "completed")

        self.db.expire_all()
        transfer = self.db.get(OwnershipTransfer, t["id"])
        new = self.db.get(Application, transfer.split_application_id)
        old = self.db.get(Application, self.app.id)
        self.assertEqual(done["split_application_number"], new.application_number)
        self.assertTrue(new.application_number.startswith("SPC-"))  # two projects: stays under the combo
        self.assertIn("-C-", new.application_number)
        self.assertEqual(old.application_number, "SPC-0126-G-00001")
        self.assertEqual(old.customer_id, self.seller.id)
        self.assertNotEqual(new.customer_id, self.seller.id)
        self.assertEqual(new.ownership_detail.package, "Custom")
        self.assertEqual(new.ownership_detail.total_price, Decimal("598000"))
        self.assertEqual(old.ownership_detail.total_price, Decimal("1402000"))

        # Units moved; their origin is kept.
        moved = self.db.query(ShareUnit).filter(ShareUnit.application_id == new.id).all()
        self.assertEqual(sorted(u.unit_code for u in moved), sorted(self.pick))
        self.assertTrue(all(u.origin_application_id == self.app.id for u in moved))
        self.assertEqual(
            self.db.query(ShareUnit).filter(ShareUnit.application_id == old.id, ShareUnit.is_active.is_(True)).count(),
            15,
        )
        # Re-sync must not re-create the moved units on either side.
        ShareUnitService(self.db).sync(old)
        ShareUnitService(self.db).sync(new)
        self.db.flush()
        self.assertEqual(self.db.query(ShareUnit).filter(ShareUnit.is_active.is_(True)).count(), 20)

        # Every schedule row splits with the same date; the two halves add up exactly.
        for field in ("booking_schedule", "installment_schedule"):
            for a, b, orig in zip(getattr(new.payment_detail, field), getattr(old.payment_detail, field),
                                  [200000, 200000] if field == "booking_schedule" else [516666.67, 516666.67, 516666.66]):
                self.assertEqual(a["date"], b["date"])
                self.assertAlmostEqual(a["amount"] + b["amount"], orig, places=2)
        self.assertEqual(new.payment_detail.installment_schedule[-1]["row_type"], "rest_due")

        # Paid money split by value; old receipts stay with the seller.
        def paid(app_id):
            return sum(t.amount for t in self.db.query(PaymentTransaction).filter(
                PaymentTransaction.application_id == app_id,
                PaymentTransaction.verification_status == PaymentTransactionStatus.VERIFIED))
        self.assertEqual(paid(new.id), Decimal("104650.00"))
        self.assertEqual(paid(old.id), Decimal("245350.00"))
        adjustments = self.db.query(PaymentTransaction).filter(
            PaymentTransaction.payment_method == TRANSFER_ADJUSTMENT_METHOD).all()
        self.assertTrue(adjustments)
        self.assertTrue(all(a.receipt_number is None for a in adjustments))
        with self.assertRaises(ValidationError):
            MoneyReceiptService(self.db).get(adjustments[0].application_id, adjustments[0].id, self.cr)
        self.assertEqual(MoneyReceiptService(self.db).get(old.id, self.paid[1].id, self.cr)["customer_name"],
                         "Rahim Uddin")

        # The seller still owns the original application, so later receipts stay in their name.
        from app.services.ownership_transfer_service import last_transfer_completed_at
        self.assertIsNone(last_transfer_completed_at(self.db, old.id))

    def test_single_project_selection_uses_that_project_code(self):
        t = self._request(["SKH-G-000001", "SKH-G-000002"])
        done = self.service.review(t["id"], {"action": "approve"}, self.subadmin)
        self.assertTrue(done["split_application_number"].startswith("SKH-"))
        self.assertIn("-C-", done["split_application_number"])

    def test_validations(self):
        with self.assertRaises(ValidationError):
            self._request(["SKH-G-000099"])
        all_codes = [u.unit_code for u in self.db.query(ShareUnit).filter(ShareUnit.application_id == self.app.id)]
        with self.assertRaises(ValidationError):
            self._request(all_codes)
        self._tx(PaymentCategory.INSTALLMENT, "5000", 1, PaymentTransactionStatus.PENDING_VERIFICATION)
        self.db.commit()
        with self.assertRaises(ValidationError):
            self._request(self.pick)


if __name__ == "__main__":
    unittest.main()
