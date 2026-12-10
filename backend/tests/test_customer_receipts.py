"""Customer portal receipts: only Accounts-approved receipts, only the customer's own."""

import asyncio
import unittest
from datetime import date
from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.db.base import Base
from app.models.application import Application, ApplicationStatus
from app.models.business import Business
from app.models.document import Document, DocumentType, VerificationStatus
from app.models.payment_transaction import PaymentCategory, PaymentTransaction, PaymentTransactionStatus
from app.models.user import User, UserRole
from app.services.customer_receipt_service import CustomerReceiptService


class CustomerReceiptsTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = Session(engine, autoflush=False)
        self.addCleanup(self.db.close)

        self.customer = User(full_name="Customer", role=UserRole.customer, mobile="2001")
        self.other = User(full_name="Other", role=UserRole.customer, mobile="2002")
        self.cr = User(full_name="CR", role=UserRole.cr, mobile="2003")
        biz = Business(name="Suncare", code="SCH")
        self.db.add_all([self.customer, self.other, self.cr, biz])
        self.db.commit()

        self.app = self._application("SCH-1226-S-00001", self.customer, biz)
        self.other_app = self._application("SCH-1226-S-00002", self.other, biz)

    def _application(self, number, owner, biz):
        app = Application(
            application_number=number, customer_id=owner.id, business_id=biz.id,
            application_status=ApplicationStatus.SUBMITTED,
        )
        self.db.add(app)
        self.db.commit()
        return app

    def _doc(self, app, key, status):
        doc = Document(
            application_id=app.id, document_type=DocumentType.MONEY_RECEIPT, file_key=key,
            original_filename=f"{key}.jpg", mime_type="image/jpeg", file_size=10,
            uploaded_by_id=self.cr.id, verification_status=status,
        )
        self.db.add(doc)
        self.db.commit()
        return doc

    def _tx(self, app, doc, status, amount="50000"):
        tx = PaymentTransaction(
            application_id=app.id, recorded_by_id=self.cr.id, category=PaymentCategory.INSTALLMENT,
            installment_number=3, amount=Decimal(amount), payment_date=date(2026, 11, 5),
            receipt_document_id=doc.id,
            receipt_documents=[{"id": doc.id, "url": "/old-link", "file_name": doc.original_filename}],
            verification_status=status,
        )
        self.db.add(tx)
        self.db.commit()
        return tx

    def _list(self, user):
        return asyncio.run(CustomerReceiptService(self.db).list_for_customer(user.id))

    def test_only_approved_receipts_of_own_applications_are_listed(self):
        # Approved payment with receipt; its document itself stays pending (only the
        # transaction is verified) and must not be counted twice.
        paid_doc = self._doc(self.app, "paid", VerificationStatus.PENDING)
        self._tx(self.app, paid_doc, PaymentTransactionStatus.VERIFIED)
        # Payment still waiting for Accounts.
        waiting_doc = self._doc(self.app, "waiting", VerificationStatus.PENDING)
        self._tx(self.app, waiting_doc, PaymentTransactionStatus.PENDING_VERIFICATION)
        # Standalone receipts: one approved (e.g. previous entry), one rejected.
        self._doc(self.app, "historical", VerificationStatus.VERIFIED)
        self._doc(self.app, "rejected", VerificationStatus.REJECTED)
        # Someone else's approved receipt.
        self._doc(self.other_app, "foreign", VerificationStatus.VERIFIED)

        result = self._list(self.customer)
        names = sorted(f["file_name"] for r in result["receipts"] for f in r["files"])
        self.assertEqual(names, ["historical.jpg", "paid.jpg"])
        self.assertEqual(result["pending_count"], 1)

        payment = next(r for r in result["receipts"] if r["source"] == "payment")
        self.assertEqual(payment["amount"], 50000.0)
        self.assertEqual(payment["installment_number"], 3)
        self.assertEqual(payment["project_name"], "Suncare")
        # A fresh link is generated from the stored file, not the old saved one.
        self.assertIn("paid", payment["files"][0]["url"])

    def test_customer_without_applications_gets_empty_list(self):
        loner = User(full_name="New", role=UserRole.customer, mobile="2009")
        self.db.add(loner)
        self.db.commit()
        self.assertEqual(self._list(loner), {"receipts": [], "pending_count": 0})


if __name__ == "__main__":
    unittest.main()
