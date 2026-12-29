"""Share transfer: CR request -> Sub-admin approval -> Accounts (only with a fee)."""

import unittest
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.core.exceptions import AuthorizationError, ConflictError, ValidationError
from app.db.base import Base
from app.models.application import (
    ApplicantInfo,
    Application,
    ApplicationStatus,
    BankDetail,
    Nominee,
    OwnershipDetail,
)
from app.models.business import Business
from app.models.document import Document
from app.models.payment_transaction import PaymentCategory, PaymentTransaction, PaymentTransactionStatus
from app.models.user import User, UserRole
from app.services.money_receipt_service import MoneyReceiptService
from app.services.ownership_transfer_service import OwnershipTransferService

BUYER = {
    "full_name_en": "Nasrin Akter",
    "father_name": "Abdul Karim",
    "mother_name": "Rokeya Begum",
    "mobile": "+8801811000222",
    "date_of_birth": "1990-05-04",
    "nationality": "Bangladeshi",
    "nid_number": "nid778899",
    "present_address": "Mirpur, Dhaka",
    "permanent_address": "Cumilla",
    "nominee_name": "Rafi",
    "nominee_relationship": "Son",
    "nominee_mobile": "01911000333",
}


class OwnershipTransferTest(unittest.TestCase):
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
        self.accounts = User(full_name="Accounts", role=UserRole.accounts, mobile="5003")
        biz = Business(name="Suncare", code="SCH")
        self.db.add_all([self.seller, self.cr, self.subadmin, self.accounts, biz])
        self.db.commit()
        self.app = Application(
            application_number="SCH-1226-S-00001", customer_id=self.seller.id, business_id=biz.id,
            application_status=ApplicationStatus.APPROVED, application_date=date(2026, 1, 1),
        )
        self.db.add(self.app)
        self.db.flush()
        self.db.add_all([
            OwnershipDetail(application_id=self.app.id, package="Silver", number_of_ownership=1, total_price=Decimal("300000")),
            ApplicantInfo(application_id=self.app.id, full_name_en="Rahim Uddin", mobile_number="01711000111",
                          nid_number="OLD123", company_name="Old Co"),
            Nominee(application_id=self.app.id, nominee_number=1, name="Old Nominee"),
            Nominee(application_id=self.app.id, nominee_number=2, name="Old Nominee 2"),
            BankDetail(application_id=self.app.id, account_number="111", bank_name="Old Bank"),
        ])
        self.db.commit()
        self.service = OwnershipTransferService(self.db)

    def _request(self, fee=0, buyer=None):
        return self.service.create(
            {"application_id": self.app.id, "reason": "Sold to sister", "transfer_fee": fee,
             "buyer": dict(buyer or BUYER)},
            self.cr,
        )

    def test_transfer_without_fee_completes_on_subadmin_approval(self):
        old_paid = PaymentTransaction(
            application_id=self.app.id, category=PaymentCategory.INSTALLMENT, amount=Decimal("100000"),
            payment_date=date(2026, 2, 1), verification_status=PaymentTransactionStatus.VERIFIED,
            accounts_verified_at=datetime.now(timezone.utc) - timedelta(days=30),
        )
        old_doc = Document(application_id=self.app.id, document_type="nid_front", file_key="k1",
                           original_filename="nid.jpg", mime_type="image/jpeg", file_size=1,
                           uploaded_by_id=self.cr.id)
        self.db.add_all([old_paid, old_doc])
        self.db.commit()

        t = self._request()
        self.assertEqual(t["status"], "pending_subadmin")
        self.assertEqual(t["buyer"]["mobile"], "01811000222")  # normalised
        self.assertEqual(t["buyer"]["nid_number"], "NID778899")
        self.assertIsNone(t["buyer_existing_account"])

        done = self.service.review(t["id"], {"action": "approve"}, self.subadmin)
        self.assertEqual(done["status"], "completed")
        self.assertEqual(done["seller"]["name"], "Rahim Uddin")
        # The whole application moved, so all three Silver units went with it.
        self.assertEqual(done["unit_codes"], ["SCH-S-000001", "SCH-S-000002", "SCH-S-000003"])

        self.db.expire_all()
        app = self.db.get(Application, self.app.id)
        buyer = self.db.query(User).filter(User.mobile == "01811000222").one()
        self.assertEqual(app.customer_id, buyer.id)
        self.assertEqual(app.application_number, "SCH-1226-S-00001")  # ID never changes
        self.assertTrue(buyer.customer_id_number.startswith("SG-0222-0405-"))
        self.assertEqual(app.applicant_info.full_name_en, "Nasrin Akter")
        self.assertIsNone(app.applicant_info.company_name)
        self.assertEqual([n.name for n in app.nominees], ["Rafi"])
        self.assertIsNone(app.bank_detail)

        # Earlier receipt stays in the seller's name; a new one is in the buyer's.
        new_paid = PaymentTransaction(
            application_id=self.app.id, category=PaymentCategory.INSTALLMENT, amount=Decimal("5000"),
            payment_date=date(2026, 12, 1), verification_status=PaymentTransactionStatus.VERIFIED,
            accounts_verified_at=datetime.now(timezone.utc) + timedelta(minutes=1),
        )
        self.db.add(new_paid)
        self.db.commit()
        receipts = MoneyReceiptService(self.db)
        self.assertEqual(receipts.get(self.app.id, old_paid.id, buyer)["customer_name"], "Rahim Uddin")
        self.assertEqual(receipts.get(self.app.id, old_paid.id, buyer)["customer_id_number"], "SG-0111-0101-0001")
        self.assertEqual(receipts.get(self.app.id, new_paid.id, buyer)["customer_name"], "Nasrin Akter")
        with self.assertRaises(AuthorizationError):  # seller no longer owns it
            receipts.get(self.app.id, new_paid.id, self.seller)

        from app.services.document_service import _before_transfer
        self.assertTrue(_before_transfer(self.db, old_doc))

    def test_transfer_with_fee_needs_accounts(self):
        t = self._request(fee="2000")
        step = self.service.review(t["id"], {"action": "approve", "notes": "ok"}, self.subadmin)
        self.assertEqual(step["status"], "pending_accounts")
        self.assertEqual(self.db.get(Application, self.app.id).customer_id, self.seller.id)

        with self.assertRaises(AuthorizationError):
            self.service.review(t["id"], {"action": "approve"}, self.subadmin)
        done = self.service.review(
            t["id"], {"action": "approve", "fee_payment_method": "Cash", "fee_reference": "TRX-1"}, self.accounts
        )
        self.assertEqual(done["status"], "completed")
        self.assertEqual((done["fee_payment_method"], done["fee_reference"]), ("Cash", "TRX-1"))
        self.assertEqual(done["accounts_reviewed_by_name"], "Accounts")

    def test_rules(self):
        with self.assertRaises(ValidationError):  # missing buyer details
            self._request(buyer={"full_name_en": "X"})
        with self.assertRaises(ValidationError):  # same number as current owner
            self._request(buyer={**BUYER, "mobile": "01711000111"})
        with self.assertRaises(ValidationError):  # staff number
            self._request(buyer={**BUYER, "mobile": "5001"})
        with self.assertRaises(AuthorizationError):  # accounts cannot request
            self.service.create({"application_id": self.app.id, "reason": "x", "buyer": BUYER}, self.accounts)

        t = self._request()
        with self.assertRaises(ConflictError):  # one open transfer at a time
            self._request()
        with self.assertRaises(AuthorizationError):  # CR cannot approve
            self.service.review(t["id"], {"action": "approve"}, self.cr)
        with self.assertRaises(ValidationError):  # rejection needs a reason
            self.service.review(t["id"], {"action": "reject"}, self.subadmin)
        rejected = self.service.review(t["id"], {"action": "reject", "notes": "Papers missing"}, self.subadmin)
        self.assertEqual(rejected["status"], "rejected")
        with self.assertRaises(ValidationError):
            self.service.review(t["id"], {"action": "approve"}, self.subadmin)

        # A Sub-admin cannot approve their own request.
        own = self.service.create(
            {"application_id": self.app.id, "reason": "x", "buyer": BUYER}, self.subadmin
        )
        with self.assertRaises(AuthorizationError):
            self.service.review(own["id"], {"action": "approve"}, self.subadmin)
        self.assertEqual(self.service.cancel(own["id"], self.subadmin)["status"], "cancelled")

        # Existing customer account is reused and shown to the reviewer.
        existing = User(full_name="Nasrin A.", role=UserRole.customer, mobile="01811000222")
        self.db.add(existing)
        self.db.commit()
        t2 = self._request()
        self.assertEqual(t2["buyer_existing_account"]["name"], "Nasrin A.")
        self.service.review(t2["id"], {"action": "approve"}, self.subadmin)
        self.assertEqual(self.db.get(Application, self.app.id).customer_id, existing.id)

        # Only active applications can be transferred.
        self.app.application_status = ApplicationStatus.CANCELLED
        self.db.commit()
        with self.assertRaises(ValidationError):
            self._request(buyer={**BUYER, "mobile": "01611000444"})


if __name__ == "__main__":
    unittest.main()
