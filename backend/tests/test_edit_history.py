"""Admin edit history: compact field changes linked to the edit request."""

import asyncio
import unittest

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api.v1.endpoints.admin import edit_request_history, review_edit_request
from app.db.base import Base
from app.models.audit import AuditLog
from app.models.business import Business
from app.models.user import User, UserRole
from app.schemas.application import ApplicationUpdate, EditRequestReview
from app.services import edit_tracking
from app.services.application_service import ApplicationService
from app.services.legacy_import_service import LegacyImportService
from tests.test_legacy_manual_entry import manual_payload


class EditHistoryTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = Session(engine, autoflush=False)
        self.addCleanup(self.db.close)
        self.admin = User(full_name="Admin User", role=UserRole.admin, mobile="1000")
        self.cr = User(full_name="CR Rakib", role=UserRole.cr, mobile="1001")
        self.db.add_all([self.admin, self.cr, Business(name="Suncare", code="SCH")])
        self.db.commit()
        # A previous application entered by the CR, so the CR owns it.
        self.app = LegacyImportService(self.db).create_manual_entry(
            manual_payload(customer_id_number=None).model_dump(), self.cr
        )
        self.service = ApplicationService(self.db)

    def _approved_request(self):
        req = asyncio.run(self.service.create_edit_request(self.app.id, self.cr, "NID was wrong"))
        asyncio.run(
            review_edit_request(req.id, EditRequestReview(action="approve", admin_notes="Fix it"), self.db, self.admin)
        )
        return req

    def test_edit_records_only_changed_important_fields_with_request_link(self):
        req = self._approved_request()
        asyncio.run(
            self.service.update_application(
                self.app.id,
                ApplicationUpdate(
                    applicant_info={"nid_number": "19990000000001", "present_address": "Mirpur 11, Dhaka"},
                    declaration_accepted=True,  # not tracked
                ),
                self.cr,
            )
        )
        log = (
            self.db.query(AuditLog)
            .filter(AuditLog.action == "application.updated")
            .order_by(AuditLog.id.desc())
            .first()
        )
        self.assertEqual(log.meta_data["edit_request_id"], req.id)
        self.assertEqual(
            log.meta_data["changes"],
            [
                ["NID / Passport no.", "19901234567890", "19990000000001"],
                ["Present address", "House 1, Road 2, Dhaka", "Mirpur 11, Dhaka"],
            ],
        )

    def test_history_timeline_lists_request_review_and_edits(self):
        req = self._approved_request()
        asyncio.run(
            self.service.update_application(
                self.app.id, ApplicationUpdate(applicant_info={"father_name": "Corrected Father"}), self.cr
            )
        )
        events = asyncio.run(edit_request_history(req.id, self.db))["data"]
        self.assertEqual([event["type"] for event in events], ["requested", "approved", "edited"])
        self.assertEqual(events[0]["by_name"], "CR Rakib")
        self.assertEqual(events[0]["note"], "NID was wrong")
        self.assertEqual(events[1]["by_name"], "Admin User")
        self.assertEqual(events[2]["changes"], [["Father's name", "Manual Father", "Corrected Father"]])

    def test_unchanged_save_stores_no_changes(self):
        self._approved_request()
        asyncio.run(self.service.update_application(self.app.id, ApplicationUpdate(declaration_accepted=True), self.cr))
        log = (
            self.db.query(AuditLog)
            .filter(AuditLog.action == "application.updated")
            .order_by(AuditLog.id.desc())
            .first()
        )
        self.assertNotIn("changes", log.meta_data)

    def test_long_values_are_shortened(self):
        before = {"Present address": "short"}
        after = {"Present address": edit_tracking._text("x" * 500)}
        [[label, old, new]] = edit_tracking.diff(before, after)
        self.assertEqual(label, "Present address")
        self.assertEqual(len(new), edit_tracking.MAX_VALUE_LENGTH)


if __name__ == "__main__":
    unittest.main()
