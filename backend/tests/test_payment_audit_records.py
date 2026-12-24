"""Admin payment audit list: customer details, search and status filter."""

import asyncio
import unittest

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api.v1.endpoints.admin import list_payment_audit_records
from app.db.base import Base
from app.models.business import Business
from app.models.payment_transaction import PaymentTransaction, PaymentTransactionStatus
from app.models.user import User, UserRole
from app.services.legacy_import_service import LegacyImportService
from tests.test_legacy_manual_entry import manual_payload


def audit(db, **kwargs):
    params = dict(limit=200, offset=0, search=None, status_filter=None)
    params.update(kwargs)
    return asyncio.run(list_payment_audit_records(db=db, **params))["data"]


class PaymentAuditRecordsTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = Session(engine, autoflush=False)
        self.addCleanup(self.db.close)
        self.cr = User(full_name="CR User", role=UserRole.cr, mobile="1001")
        self.db.add_all([self.cr, Business(name="Suncare", code="SCH")])
        self.db.commit()

        service = LegacyImportService(self.db)
        # Two customers, each with verified payments from "already paid".
        self.first = service.create_manual_entry(
            manual_payload(customer_id_number=None, full_name="Rahima Khatun", mobile="01711112222").model_dump(),
            self.cr,
        )
        self.second = service.create_manual_entry(
            manual_payload(customer_id_number=None, full_name="Karim Uddin", mobile="01733334444", ref_id="0002").model_dump(),
            self.cr,
        )
        # One pending payment on the second application.
        self.pending = PaymentTransaction(
            application_id=self.second.id,
            recorded_by_id=self.cr.id,
            amount=5000,
            transaction_reference="TRX-PENDING-77",
            bank_name="Dutch-Bangla Bank",
            verification_status=PaymentTransactionStatus.PENDING_VERIFICATION,
        )
        self.db.add(self.pending)
        self.db.commit()

    def test_rows_include_customer_and_payment_details(self):
        row = next(item for item in audit(self.db) if item["id"] == self.pending.id)
        self.assertEqual(row["customer_name"], "Karim Uddin")
        self.assertEqual(row["customer_phone"], "01733334444")
        self.assertEqual(row["customer_id_number"], self.second.customer.customer_id_number)
        self.assertEqual(row["business_code"], "SCH")
        self.assertEqual(row["transaction_reference"], "TRX-PENDING-77")
        self.assertEqual(row["bank_name"], "Dutch-Bangla Bank")
        self.assertEqual(row["status"], "pending_verification")

    def test_search_matches_name_phone_application_number_and_reference(self):
        for term in ("rahima", "01711112222", self.first.application_number, self.first.customer.customer_id_number):
            with self.subTest(term=term):
                rows = audit(self.db, search=term)
                self.assertTrue(rows)
                self.assertEqual({row["application_id"] for row in rows}, {self.first.id})
        rows = audit(self.db, search="trx-pending")
        self.assertEqual([row["id"] for row in rows], [self.pending.id])
        self.assertEqual(audit(self.db, search="%"), [])
        self.assertEqual(audit(self.db, search="rahima", status_filter="pending_verification"), [])

    def test_older_payments_follow_cursor_with_filters(self):
        rows = audit(self.db, search="karim", status_filter="verified")
        self.assertGreater(len(rows), 1)
        first_page = audit(self.db, search="karim", status_filter="verified", limit=1)
        self.assertEqual(first_page, rows[:1])
        self.assertEqual(
            audit(self.db, search="karim", status_filter="verified", before_id=first_page[0]["id"]),
            rows[1:],
        )

    def test_status_filter(self):
        pending = audit(self.db, status_filter="pending_verification")
        self.assertEqual([row["id"] for row in pending], [self.pending.id])
        verified = audit(self.db, status_filter="verified")
        self.assertTrue(verified)
        self.assertTrue(all(row["status"] == "verified" for row in verified))
        with self.assertRaises(HTTPException):
            audit(self.db, status_filter="nonsense")


if __name__ == "__main__":
    unittest.main()
