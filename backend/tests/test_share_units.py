"""Share unit IDs: issued on approval, voided (never reused) on cancel, per Super Combo project."""

import unittest
from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.db.base import Base
import app.models  # noqa: F401
from app.models.application import Application, ApplicationStatus, OwnershipDetail
from app.models.business import Business
from app.models.share_unit import ShareUnit
from app.models.user import User, UserRole
from app.services.share_unit_service import ShareUnitService


class ShareUnitTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = Session(engine, autoflush=False)
        self.addCleanup(self.db.close)
        self.customer = User(full_name="Karim", role=UserRole.customer, mobile="01711000009")
        self.skh = Business(name="Sunset Kuakata", code="SKH")
        self.spc = Business(name="Super Combo", code="SPC")
        self.db.add_all([self.customer, self.skh, self.spc])
        self.db.commit()
        self.service = ShareUnitService(self.db)
        self.serial = 0

    def make_app(self, business, package, ownership=1, total="1000000", status=ApplicationStatus.APPROVED):
        self.serial += 1
        app = Application(
            application_number=f"{business.code}-1226-X-{self.serial:05d}",
            customer_id=self.customer.id,
            business_id=business.id,
            application_status=status,
        )
        self.db.add(app)
        self.db.flush()
        self.db.add(OwnershipDetail(
            application_id=app.id, package=package, number_of_ownership=ownership, total_price=Decimal(total),
        ))
        self.db.commit()
        return app

    def codes(self, app, active=True):
        return [
            u.unit_code for u in self.db.query(ShareUnit)
            .filter(ShareUnit.application_id == app.id, ShareUnit.is_active.is_(active))
            .order_by(ShareUnit.unit_code)
        ]

    def test_gold_package_gets_five_units_times_ownership(self):
        app = self.make_app(self.skh, "Gold", ownership=2)
        self.service.sync(app)
        self.db.commit()
        self.assertEqual(self.codes(app), [f"SKH-G-{n:06d}" for n in range(1, 11)])

    def test_gold_super_combo_gets_five_units_in_each_project(self):
        app = self.make_app(self.spc, "Gold", total="2000000")
        data = self.service.for_application(app)
        self.assertEqual(data["total_units"], 20)
        self.assertEqual(
            [(p["project_code"], p["count"]) for p in data["projects"]],
            [("SKH", 5), ("MANGROVE", 5), ("DFI", 5), ("SCH", 5)],
        )
        skh = data["projects"][0]
        # 31.5% of 20,00,000 over 5 units.
        self.assertEqual(skh["value_per_unit"], 126000.0)
        self.assertTrue(all(u.via_combo for u in self.db.query(ShareUnit)))

    def test_serials_continue_across_applications(self):
        first = self.make_app(self.skh, "Silver")
        second = self.make_app(self.skh, "Silver")
        self.service.sync(first)
        self.service.sync(second)
        self.db.commit()
        self.assertEqual(self.codes(first), ["SKH-S-000001", "SKH-S-000002", "SKH-S-000003"])
        self.assertEqual(self.codes(second), ["SKH-S-000004", "SKH-S-000005", "SKH-S-000006"])

    def test_not_approved_yet_gets_no_units(self):
        app = self.make_app(self.skh, "Gold", status=ApplicationStatus.UNDER_REVIEW)
        self.service.sync(app)
        self.db.commit()
        self.assertEqual(self.codes(app), [])

    def test_cancel_voids_and_ids_are_never_reused(self):
        cancelled = self.make_app(self.skh, "Bronze")
        self.service.sync(cancelled)
        self.db.commit()
        self.assertEqual(self.codes(cancelled), ["SKH-B-000001"])

        cancelled.application_status = ApplicationStatus.CANCELLED
        self.service.sync(cancelled)
        self.db.commit()
        self.assertEqual(self.codes(cancelled), [])
        self.assertEqual(self.codes(cancelled, active=False), ["SKH-B-000001"])

        later = self.make_app(self.skh, "Bronze")
        self.service.sync(later)
        self.db.commit()
        self.assertEqual(self.codes(later), ["SKH-B-000002"])

        # Approved again: the same ID comes back.
        cancelled.application_status = ApplicationStatus.APPROVED
        self.service.sync(cancelled)
        self.db.commit()
        self.assertEqual(self.codes(cancelled), ["SKH-B-000001"])

    def test_on_hold_keeps_units(self):
        app = self.make_app(self.skh, "Silver")
        self.service.sync(app)
        app.application_status = ApplicationStatus.ON_HOLD
        self.service.sync(app)
        self.db.commit()
        self.assertEqual(len(self.codes(app)), 3)

    def test_fewer_ownerships_void_the_highest_units(self):
        app = self.make_app(self.skh, "Bronze", ownership=3)
        self.service.sync(app)
        app.ownership_detail.number_of_ownership = 1
        self.service.sync(app)
        self.db.commit()
        self.assertEqual(self.codes(app), ["SKH-B-000001"])

    def test_backfill_issues_missing_units_once(self):
        apps = [self.make_app(self.skh, "Gold"), self.make_app(self.spc, "Bronze")]
        self.assertEqual(self.service.backfill(), 2)
        self.db.commit()
        self.assertEqual(self.service.backfill(), 0)
        self.assertEqual(len(self.codes(apps[0])), 5)
        self.assertEqual(len(self.codes(apps[1])), 4)

    def test_previous_entry_gets_units_when_saved(self):
        import sys, pathlib as _p
        sys.path.insert(0, str(_p.Path(__file__).parent))
        from test_legacy_manual_entry import manual_payload
        from app.services.legacy_import_service import LegacyImportService

        cr = User(full_name="CR", role=UserRole.cr, mobile="1001")
        self.db.add_all([cr, Business(name="Suncare", code="SCH")])
        self.db.commit()
        app = LegacyImportService(self.db).create_manual_entry(
            manual_payload(customer_id_number=None, mobile="01755550009").model_dump(), cr
        )
        self.assertEqual(self.codes(app), ["SCH-S-000001", "SCH-S-000002", "SCH-S-000003"])


if __name__ == "__main__":
    unittest.main()
