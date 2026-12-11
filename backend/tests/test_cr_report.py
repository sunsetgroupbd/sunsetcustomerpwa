"""CR performance report: counts per CR, date ranges in Bangladesh time, new vs previous entries."""

import unittest
from datetime import date, datetime, timezone
from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.db.base import Base
from app.models.application import Application, ApplicationStatus, OwnershipDetail
from app.models.audit import AuditLog
from app.models.business import Business
from app.models.payment_transaction import PaymentCategory, PaymentTransaction, PaymentTransactionStatus
from app.models.user import User, UserRole
from app.services.cr_report_service import CrReportService


class CrReportTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = Session(engine, autoflush=False)
        self.addCleanup(self.db.close)

        self.rina = User(full_name="Rina", role=UserRole.cr, mobile="3001", employee_id="EMP-1")
        self.karim = User(full_name="Karim", role=UserRole.cr, mobile="3002", employee_id="EMP-2")
        self.idle = User(full_name="Idle CR", role=UserRole.cr, mobile="3003")
        self.customer = User(full_name="Customer", role=UserRole.customer, mobile="3004")
        self.biz = Business(name="Suncare", code="SCH")
        self.other_biz = Business(name="Sunvalley", code="SVL")
        self.db.add_all([self.rina, self.karim, self.idle, self.customer, self.biz, self.other_biz])
        self.db.commit()
        self.n = 0

    def _app(self, cr, created_utc, status=ApplicationStatus.SUBMITTED, price="300000",
             app_date=date(2026, 1, 1), biz=None, previous=False):
        self.n += 1
        app = Application(
            application_number=f"SCH-0126-S-{self.n:05d}", customer_id=self.customer.id,
            business_id=(biz or self.biz).id, assigned_cr_id=cr.id if cr else None,
            application_status=status, application_date=app_date, created_at=created_utc,
        )
        self.db.add(app)
        self.db.flush()
        self.db.add(OwnershipDetail(application_id=app.id, number_of_ownership=1, total_price=Decimal(price)))
        if previous:
            self.db.add(AuditLog(user_id=cr.id if cr else None, action="legacy_entry.manual_created",
                                 entity_type="application", entity_id=str(app.id)))
        self.db.commit()
        return app

    def _row(self, report, cr):
        return next(r for r in report["rows"] if r["cr_id"] == (cr.id if cr else 0))

    def test_counts_per_cr_in_range(self):
        dec = lambda d, h=6: datetime(2026, 12, d, h, tzinfo=timezone.utc)
        self._app(self.rina, dec(1), status=ApplicationStatus.APPROVED)
        self._app(self.rina, dec(2), previous=True, price="200000")
        self._app(self.rina, dec(3), status=ApplicationStatus.CANCELLED)
        self._app(self.rina, dec(4), status=ApplicationStatus.DRAFT)
        self._app(self.karim, dec(5))
        self._app(self.karim, datetime(2026, 11, 20, tzinfo=timezone.utc))  # outside the range
        self._app(None, dec(6), previous=True)  # entered by an admin

        report = CrReportService(self.db).summary(date(2026, 12, 1), date(2026, 12, 31))
        rina = self._row(report, self.rina)
        self.assertEqual(
            (rina["total"], rina["new_entries"], rina["previous_entries"], rina["approved"],
             rina["in_progress"], rina["closed"], rina["drafts"]),
            (3, 2, 1, 1, 1, 1, 1),
        )
        self.assertEqual(rina["sale_value"], 500000.0)  # the cancelled one does not count
        self.assertEqual(self._row(report, self.karim)["total"], 1)
        self.assertEqual(self._row(report, self.idle)["total"], 0)  # active CRs always listed
        self.assertEqual(self._row(report, None)["total"], 1)
        self.assertEqual(report["rows"][0]["cr_id"], self.rina.id)  # busiest first
        self.assertEqual(report["totals"]["total"], 5)
        self.assertEqual(report["totals"]["active_crs"], 2)

        apps = CrReportService(self.db).applications(self.rina.id, date(2026, 12, 1), date(2026, 12, 31))
        self.assertEqual(len(apps), 4)
        self.assertEqual(sorted(a["entry_type"] for a in apps), ["new", "new", "new", "previous"])

    def test_today_follows_bangladesh_time(self):
        # 20:00 UTC on 10 Dec is 02:00 on 11 Dec in Bangladesh.
        self._app(self.rina, datetime(2026, 12, 10, 20, tzinfo=timezone.utc))
        service = CrReportService(self.db)
        self.assertEqual(self._row(service.summary(date(2026, 12, 11), date(2026, 12, 11)), self.rina)["total"], 1)
        self.assertEqual(self._row(service.summary(date(2026, 12, 10), date(2026, 12, 10)), self.rina)["total"], 0)

    def test_application_date_basis_and_project_filter(self):
        now = datetime(2026, 12, 10, 6, tzinfo=timezone.utc)
        self._app(self.rina, now, app_date=date(2021, 5, 1))
        self._app(self.rina, now, app_date=date(2021, 5, 2), biz=self.other_biz)
        service = CrReportService(self.db)
        by_form_date = service.summary(date(2021, 1, 1), date(2021, 12, 31), date_basis="application")
        self.assertEqual(self._row(by_form_date, self.rina)["total"], 2)
        one_project = service.summary(date(2021, 1, 1), date(2021, 12, 31), "application", self.biz.id)
        self.assertEqual(self._row(one_project, self.rina)["total"], 1)

    def test_collected_counts_verified_payments_in_range(self):
        app = self._app(self.rina, datetime(2026, 12, 1, tzinfo=timezone.utc))
        for amount, day, status in (
            ("50000", 5, PaymentTransactionStatus.VERIFIED),
            ("20000", 6, PaymentTransactionStatus.PENDING_VERIFICATION),
            ("10000", 1, PaymentTransactionStatus.VERIFIED),
        ):
            self.db.add(PaymentTransaction(
                application_id=app.id, category=PaymentCategory.INSTALLMENT, amount=Decimal(amount),
                payment_date=date(2026, 12 if day != 1 else 11, day), verification_status=status,
            ))
        self.db.commit()
        report = CrReportService(self.db).summary(date(2026, 12, 1), date(2026, 12, 31))
        self.assertEqual(self._row(report, self.rina)["collected"], 50000.0)


    def test_self_stats_are_scoped_to_one_cr(self):
        now = datetime(2026, 12, 10, tzinfo=timezone.utc)
        self._app(self.rina, now, status=ApplicationStatus.APPROVED)
        self._app(self.rina, now, status=ApplicationStatus.UNDER_REVIEW)
        self._app(self.rina, now, status=ApplicationStatus.SUBMITTED)
        self._app(self.rina, now, status=ApplicationStatus.CANCELLED)
        self._app(self.rina, now, status=ApplicationStatus.DRAFT)
        self._app(self.karim, now, status=ApplicationStatus.APPROVED)

        self.assertEqual(
            CrReportService(self.db).stats_for(self.rina.id),
            {"total": 4, "approved": 1, "in_review": 2},
        )

    def test_fields_filled_average_and_missing_list(self):
        from app.models.application import ApplicantInfo, Nominee
        from app.services.form_completeness import FORM_FIELD_TOTAL

        when = datetime(2026, 12, 2, 6, tzinfo=timezone.utc)
        rich = self._app(self.rina, when)  # ownership gives: number, total price, + application date = 3
        self.db.add_all([
            ApplicantInfo(application_id=rich.id, full_name_en="A", father_name="B", nationality="Bangladeshi",
                          nid_number="", passport_number="P1"),
            Nominee(application_id=rich.id, nominee_number=2, name="Second"),
            Nominee(application_id=rich.id, nominee_number=1, name="First", relationship="Son"),
        ])
        self.db.commit()
        self._app(self.rina, when)  # 3 fields
        self._app(self.rina, when, status=ApplicationStatus.DRAFT)  # drafts are not averaged

        report = CrReportService(self.db).summary(date(2026, 12, 1), date(2026, 12, 31))
        self.assertEqual(report["field_total"], FORM_FIELD_TOTAL)
        # rich: 3 + name + father + NID/passport + nominee name + relation = 8; plain: 3 -> avg 5.5
        self.assertEqual(self._row(report, self.rina)["avg_fields_filled"], 5.5)
        self.assertIsNone(self._row(report, self.idle)["avg_fields_filled"])
        self.assertEqual(report["totals"]["avg_fields_filled"], 5.5)

        apps = {a["id"]: a for a in CrReportService(self.db).applications(self.rina.id, None, None)}
        self.assertEqual(apps[rich.id]["fields_filled"], 8)
        missing = apps[rich.id]["missing_fields"]
        self.assertIn("TIN", missing)
        self.assertIn("Discount", missing)  # 0 does not count
        self.assertNotIn("NID / Passport", missing)
        self.assertNotIn("Nominee relation", missing)  # first nominee is the one counted


if __name__ == "__main__":
    unittest.main()
