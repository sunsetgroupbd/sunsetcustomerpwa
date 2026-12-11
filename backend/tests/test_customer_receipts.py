"""Customer portal receipts: only official receipts of approved payments; uploaded photos stay internal."""

import asyncio
import unittest
from datetime import date, datetime, timezone
from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.core.exceptions import AuthorizationError
from app.db.base import Base
from app.models.application import Application, ApplicationStatus
from app.models.business import Business
from app.models.document import Document, DocumentType, VerificationStatus
from app.models.payment_transaction import PaymentCategory, PaymentTransaction, PaymentTransactionStatus
from app.models.user import User, UserRole
from app.services.customer_receipt_service import CustomerReceiptService
from app.services.document_service import DocumentService
from app.services.payment_transaction_service import PaymentTransactionService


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

    def _doc(self, app, key, doc_type=DocumentType.MONEY_RECEIPT):
        doc = Document(
            application_id=app.id, document_type=doc_type, file_key=key,
            original_filename=f"{key}.jpg", mime_type="image/jpeg", file_size=10,
            uploaded_by_id=self.cr.id, verification_status=VerificationStatus.PENDING,
        )
        self.db.add(doc)
        self.db.commit()
        return doc

    def _tx(self, app, status, doc=None, amount="50000"):
        tx = PaymentTransaction(
            application_id=app.id, recorded_by_id=self.cr.id, category=PaymentCategory.INSTALLMENT,
            installment_number=3, amount=Decimal(amount), payment_date=date(2026, 11, 5),
            receipt_document_id=doc.id if doc else None,
            receipt_documents=[{"id": doc.id, "url": "/u", "file_name": doc.original_filename}] if doc else None,
            verification_status=status,
            accounts_verified_at=datetime(2026, 11, 6, tzinfo=timezone.utc)
            if status == PaymentTransactionStatus.VERIFIED else None,
        )
        self.db.add(tx)
        self.db.commit()
        return tx

    def test_only_official_receipts_of_approved_own_payments(self):
        self._tx(self.app, PaymentTransactionStatus.VERIFIED, self._doc(self.app, "paid"))
        self._tx(self.app, PaymentTransactionStatus.VERIFIED)  # e.g. previous entry, no photo
        self._tx(self.app, PaymentTransactionStatus.PENDING_VERIFICATION, self._doc(self.app, "waiting"))
        self._tx(self.app, PaymentTransactionStatus.REJECTED)
        self._tx(self.other_app, PaymentTransactionStatus.VERIFIED)

        result = asyncio.run(CustomerReceiptService(self.db).list_for_customer(self.customer.id))
        self.assertEqual(len(result["receipts"]), 2)
        self.assertEqual(result["pending_count"], 1)
        for r in result["receipts"]:
            self.assertRegex(r["receipt_number"], r"^MR-2026-\d{5}$")
            self.assertNotIn("files", r)  # no uploaded photos for customers
        self.assertEqual(result["receipts"][0]["project_name"], "Suncare")

    def test_ledger_and_documents_hide_uploaded_receipts_from_customers(self):
        receipt = self._doc(self.app, "slip")
        nid = self._doc(self.app, "nid", DocumentType.NID_FRONT)
        self._tx(self.app, PaymentTransactionStatus.VERIFIED, receipt)

        ledger = PaymentTransactionService(self.db).get_ledger(self.app.id, self.customer)
        tx = ledger.transactions[0]
        self.assertEqual((tx.receipts, tx.receipt_url, tx.receipt_document_id), ([], None, None))
        self.assertTrue(tx.receipt_number)
        staff_tx = PaymentTransactionService(self.db).get_ledger(self.app.id, self.cr).transactions[0]
        self.assertEqual(len(staff_tx.receipts), 1)  # staff still see the uploaded copy

        docs = DocumentService(self.db)
        docs._storage.generate_signed_url = lambda key: asyncio.sleep(0, f"/api/v1/uploads/{key}")
        customer_docs = asyncio.run(docs.list_documents(self.app.id, self.customer))
        self.assertEqual([d.id for d in customer_docs], [nid.id])
        staff_docs = asyncio.run(docs.list_documents(self.app.id, self.cr))
        self.assertEqual(sorted(d.id for d in staff_docs), sorted([receipt.id, nid.id]))
        with self.assertRaises(AuthorizationError):
            asyncio.run(docs.get_document(receipt.id, self.customer))

    def test_customer_without_applications_gets_empty_list(self):
        loner = User(full_name="New", role=UserRole.customer, mobile="2009")
        self.db.add(loner)
        self.db.commit()
        result = asyncio.run(CustomerReceiptService(self.db).list_for_customer(loner.id))
        self.assertEqual(result, {"receipts": [], "pending_count": 0})


if __name__ == "__main__":
    unittest.main()
