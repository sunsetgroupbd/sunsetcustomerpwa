"""Legacy application spreadsheet import: schedules, payments and Phase 2 fields."""

import csv
import io
import unittest
from decimal import Decimal

import openpyxl
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.db.base import Base
from app.models.application import Application, ApplicationStatus, Nominee
from app.models.business import Business
from app.models.payment_transaction import PaymentCategory, PaymentTransactionStatus
from app.models.user import User, UserRole
from app.services.legacy_import_service import (
    SAMPLE_DATA,
    SAMPLE_ROW,
    TEMPLATE_COLUMNS,
    LegacyImportService,
    generate_sample_template,
)
from app.services.payment_transaction_service import PaymentTransactionService


class LegacyImportTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = Session(engine, autoflush=False)
        self.addCleanup(self.db.close)
        self.admin = User(full_name="Legacy Admin", role=UserRole.admin, mobile="1000")
        self.business = Business(name="Sunset Customers", code="SCH")
        self.db.add_all([self.admin, self.business])
        self.db.commit()
        self.service = LegacyImportService(self.db)

    def _csv(self, **overrides) -> bytes:
        values = {column: "" for column in TEMPLATE_COLUMNS}
        values.update(SAMPLE_DATA)
        values.update(
            {
                "full_name": "Legacy Customer",
                "mobile": "01711111111",
                "email": "legacy@example.com",
                "customer_id_number": "SG-CUST-2020-0042",
                "business_code": "SCH",
                "total_price": 350000,
                "token_money": 10000,
                "booking_money": 100000,
                "booking_date": "2025-11-20",
                "booking_installment_count": 2,
                "booking_installment_amount": "",
                "installment_type": "monthly",
                "number_of_installments": 3,
                "installment_amount": 50000,
                "installment_start_date": "2026-01-15",
                "installment_rest_due_date": "2026-05-15",
                "already_paid_amount": 160000,
                "dues_amount": 190000,
                "application_status": "approved",
                "phase2_status": "draft",
            }
        )
        values.update(overrides)
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(TEMPLATE_COLUMNS)
        writer.writerow([values[column] for column in TEMPLATE_COLUMNS])
        return buf.getvalue().encode("utf-8-sig")

    def test_import_builds_schedules_and_applies_paid_balance(self):
        result = self.service.import_file(self._csv(), "legacy.csv", self.admin)

        self.assertEqual((result["created"], result["skipped"]), (1, 0))
        app = self.db.query(Application).one()
        self.assertEqual(app.application_status, ApplicationStatus.APPROVED)
        self.assertEqual(app.phase2_status, "draft")
        self.assertEqual(app.customer_id_number, "SG-CUST-2020-0042")
        self.assertIsNotNone(app.accounts_verified_at)
        self.assertEqual(app.dealing_officer_name, SAMPLE_DATA["dealing_officer_name"])

        booking_rows = app.payment_detail.booking_schedule
        self.assertEqual([row["amount"] for row in booking_rows], [45000, 45000])
        self.assertTrue(all(row["row_type"] == "installment" for row in booking_rows))

        installment_rows = app.payment_detail.installment_schedule
        self.assertEqual([row["amount"] for row in installment_rows], [50000, 50000, 50000, 100000])
        self.assertEqual(installment_rows[-1]["row_type"], "rest_due")
        self.assertEqual(installment_rows[-1]["date"], "2026-05-15")

        self.assertEqual(app.applicant_info.profession, "Business")
        self.assertEqual(app.applicant_info.cell_number, "01711223344")
        nominee = self.db.query(Nominee).one()
        self.assertEqual(nominee.father_or_husband_name, "Md. Abdul Karim")
        self.assertEqual(nominee.date_of_birth.isoformat(), "1990-05-15")

        transactions = sorted(app.payment_transactions, key=lambda tx: tx.id)
        self.assertEqual(len(transactions), 5)
        self.assertTrue(
            all(tx.verification_status == PaymentTransactionStatus.VERIFIED for tx in transactions)
        )
        self.assertEqual(
            [tx.category for tx in transactions],
            [
                PaymentCategory.OTHER,
                PaymentCategory.BOOKING_MONEY,
                PaymentCategory.BOOKING_MONEY,
                PaymentCategory.INSTALLMENT,
                PaymentCategory.INSTALLMENT,
            ],
        )
        self.assertEqual([tx.installment_number for tx in transactions], [None, 1, 2, 1, 2])
        self.assertEqual(
            [Decimal(str(tx.amount)) for tx in transactions], [10000, 45000, 45000, 50000, 10000]
        )
        self.assertEqual(transactions[-1].outstanding_after, 40000)

        ledger = PaymentTransactionService(self.db).get_ledger(app.id, self.admin)
        self.assertEqual(ledger.total_paid, 160000)
        self.assertEqual(ledger.booking_money_total, 90000)
        self.assertTrue(ledger.booking_money_complete)
        self.assertEqual(ledger.schedule_breakdown[1].status, "paid")
        self.assertEqual(ledger.schedule_breakdown[2].status, "paid")
        self.assertEqual(ledger.schedule_breakdown[3].due_amount, 40000)
        self.assertEqual(ledger.schedule_breakdown[-1].due_amount, 190000)

    def test_old_status_values_and_template_stay_compatible(self):
        result = self.service.import_file(
            self._csv(application_status="canceled", phase2_status="complete"),
            "legacy.csv",
            self.admin,
        )
        self.assertEqual(result["created"], 1)
        app = self.db.query(Application).one()
        self.assertEqual(app.application_status, ApplicationStatus.CANCELLED)
        self.assertEqual(app.phase2_status, "approved")

        csv_content, _, _ = generate_sample_template("csv")
        rows = list(csv.reader(io.StringIO(csv_content.decode("utf-8-sig"))))
        self.assertEqual(rows[0], TEMPLATE_COLUMNS)
        self.assertEqual(rows[1], [str(value) if value is not None else "" for value in SAMPLE_ROW])

        xlsx_content, _, _ = generate_sample_template("xlsx")
        workbook = openpyxl.load_workbook(io.BytesIO(xlsx_content), read_only=True)
        headers = [cell.value for cell in next(workbook.active.iter_rows())]
        self.assertEqual(headers, TEMPLATE_COLUMNS)
        self.assertIn("phase2_status", headers)
        self.assertIn("booking_rest_due_date", headers)
        self.assertIn("installment_rest_due_date", headers)
        self.assertIn("nominee_date_of_birth", headers)


if __name__ == "__main__":
    unittest.main()
