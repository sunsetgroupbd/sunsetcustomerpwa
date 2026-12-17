"""Accounts desk: payment review clears the application, and the payment register."""

import unittest
from datetime import date, datetime, timezone
from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.db.base import Base
from app.models.application import (
    ApplicantInfo,
    Application,
    ApplicationStatus,
    OwnershipDetail,
    PaymentDetail,
)
from app.models.business import Business
from app.models.payment_transaction import PaymentCategory, PaymentTransaction, PaymentTransactionStatus
from app.models.user import User, UserRole
from app.services.payment_transaction_service import PaymentTransactionService


class AccountsRegisterTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = Session(engine, autoflush=False)
        self.addCleanup(self.db.close)
        self.customer = User(full_name="Rahim Uddin", role=UserRole.customer, mobile="01711000111")
        self.accounts = User(full_name="Accounts", role=UserRole.accounts, mobile="6001")
        self.biz = Business(name="Suncare", code="SCH")
        self.db.add_all([self.customer, self.accounts, self.biz])
        self.db.commit()
        self.service = PaymentTransactionService(self.db)
        self.n = 0

    def _app(self, status=ApplicationStatus.PENDING_ACCOUNTS_VERIFICATION):
        self.n += 1
        app = Application(
            application_number=f"SCH-1226-S-{self.n:05d}", customer_id=self.customer.id,
            business_id=self.biz.id, application_status=status, application_date=date(2026, 12, 1),
        )
        self.db.add(app)
        self.db.flush()
        self.db.add_all([
            OwnershipDetail(application_id=app.id, number_of_ownership=1, total_price=Decimal("100000")),
            ApplicantInfo(application_id=app.id, full_name_en="Rahim Uddin", mobile_number="01711000111"),
            PaymentDetail(application_id=app.id, installment_schedule=[
                {"installment_no": 1, "date": "2027-01-10", "amount": 10000},
                {"installment_no": 2, "date": "2027-02-10", "amount": 10000},
            ]),
        ])
        self.db.commit()
        return app

    def _tx(self, app, amount="10000", no=1, category=PaymentCategory.INSTALLMENT, **kw):
        tx = PaymentTransaction(
            application_id=app.id, category=category, installment_number=no, amount=Decimal(amount),
            payment_date=kw.pop("payment_date", date(2026, 12, 5)), payment_method="bank_transfer",
            verification_status=kw.pop("status", PaymentTransactionStatus.PENDING_VERIFICATION), **kw,
        )
        self.db.add(tx)
        self.db.commit()
        return tx

    def test_application_moves_on_after_its_last_pending_payment(self):
        app = self._app()
        first, second = self._tx(app, no=1), self._tx(app, no=2)

        self.service.verify_transaction(app.id, first.id, "verify", self.accounts)
        self.db.refresh(app)
        self.assertEqual(app.application_status, ApplicationStatus.PENDING_ACCOUNTS_VERIFICATION)
        self.assertIsNotNone(app.accounts_verified_at)  # first clearance is recorded

        self.service.verify_transaction(app.id, second.id, "verify", self.accounts)
        self.db.refresh(app)
        self.assertEqual(app.application_status, ApplicationStatus.UNDER_REVIEW)
        self.assertEqual(app.accounts_verified_by_id, self.accounts.id)

    def test_rejection_returns_a_waiting_application_to_cr_only(self):
        waiting = self._app()
        tx = self._tx(waiting)
        self.service.verify_transaction(waiting.id, tx.id, "reject", self.accounts, rejection_reason="Slip blurry")
        self.db.refresh(waiting)
        self.assertEqual(waiting.application_status, ApplicationStatus.PAYMENT_CORRECTION_REQUIRED)
        self.assertEqual(waiting.accounts_rejection_reason, "Slip blurry")

        approved = self._app(ApplicationStatus.APPROVED)
        later = self._tx(approved, no=2)
        self.service.verify_transaction(approved.id, later.id, "reject", self.accounts, rejection_reason="Wrong amount")
        self.db.refresh(approved)
        self.assertEqual(approved.application_status, ApplicationStatus.APPROVED)  # active share unchanged

    def test_register_filters_totals_and_schedule_row(self):
        app = self._app(ApplicationStatus.APPROVED)
        pending = self._tx(app, no=2, transaction_reference="TRX-77")
        # Approved at 20:00 UTC on 9 Dec = 10 Dec in Bangladesh.
        self._tx(app, "8000", no=1, status=PaymentTransactionStatus.VERIFIED,
                 accounts_verified_at=datetime(2026, 12, 9, 20, tzinfo=timezone.utc))
        self._tx(app, "5000", category=PaymentCategory.OTHER, no=None, status=PaymentTransactionStatus.VERIFIED,
                 accounts_verified_at=datetime(2026, 12, 20, 5, tzinfo=timezone.utc))

        waiting = self.service.payment_register("pending_verification")
        self.assertEqual(waiting["total_count"], 1)
        row = waiting["items"][0]
        self.assertEqual(row["id"], pending.id)
        self.assertEqual(row["schedule_due_date"], "2027-02-10")
        self.assertEqual(row["scheduled_amount"], None)  # set only by record_payment
        self.assertEqual((row["project_name"], row["customer_phone"]), ("Suncare", "01711000111"))

        approved = self.service.payment_register("verified", date_from=date(2026, 12, 10), date_to=date(2026, 12, 10))
        self.assertEqual((approved["total_count"], approved["total_amount"]), (1, 8000.0))
        self.assertTrue(approved["items"][0]["receipt_number"].startswith("MR-2026-"))
        self.assertEqual(self.service.payment_register("verified")["total_amount"], 13000.0)
        self.assertEqual(self.service.payment_register("verified")["by_method"][0]["method"], "bank_transfer")

        self.assertEqual(self.service.payment_register("pending_verification", search="trx-77")["total_count"], 1)
        self.assertEqual(self.service.payment_register("pending_verification", search="rahim")["total_count"], 1)
        self.assertEqual(self.service.payment_register("pending_verification", search="nobody")["total_count"], 0)

    def test_one_notification_per_payment_with_slip_count(self):
        import asyncio
        import io as _io
        from unittest.mock import AsyncMock

        from fastapi import UploadFile
        from starlette.datastructures import Headers

        from app.models.notification import Notification
        from app.schemas.payment_transaction import PaymentTransactionCreate

        pdf = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"

        def slip(name):
            return UploadFile(file=_io.BytesIO(pdf), filename=name, headers=Headers({"content-type": "application/pdf"}))

        cr = User(full_name="CR", role=UserRole.cr, mobile="6002")
        self.db.add(cr)
        self.db.commit()
        app = self._app(ApplicationStatus.APPROVED)
        self.service._doc_service._storage.upload_file = AsyncMock(return_value="stored")  # no disk writes
        data = PaymentTransactionCreate(category="installment", installment_number=2, amount=10000,
                                        payment_method="bank_transfer")
        asyncio.run(self.service.record_payment(app.id, data, cr, receipt_files=[slip("a.pdf"), slip("b.pdf")]))

        alerts = self.db.query(Notification).filter(Notification.role == "accounts").all()
        self.assertEqual(len(alerts), 1)
        self.assertIn("Installment #2", alerts[0].message)
        self.assertIn("2 slips", alerts[0].message)

        # A receipt uploaded on its own (no payment entry) still alerts Accounts.
        asyncio.run(self.service._doc_service.upload_document(
            application_id=app.id, file=slip("c.pdf"), document_type="money_receipt", user=cr))
        self.assertEqual(self.db.query(Notification).filter(Notification.role == "accounts").count(), 2)


if __name__ == "__main__":
    unittest.main()
