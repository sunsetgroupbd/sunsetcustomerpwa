"""Deed requests from the sales dashboard: webhook, de-duplication and the CR desk."""

import unittest

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.deps import get_db
from app.core.exceptions import ForbiddenException, ValidationError
from app.db.base import Base
import app.models  # noqa: F401
from app.models.application import Application, ApplicationStatus
from app.models.business import Business
from app.models.deed_request import DeedRequest, DeedRequestStatus
from app.models.incoming_lead import IncomingLead, LeadActivationStatus
from app.models.notification import Notification
from app.models.user import User, UserRole
from app.schemas.incoming_lead import ExternalLeadWebhookPayload
from app.services.deed_request_service import DeedRequestService


def deed_payload(**lead_overrides) -> dict:
    lead = {
        "id": 123,
        "name": "Karim Ali",
        "phone": "+8801711000009",
        "status": "hp",
        "owner": {"id": 7, "name": "Sales Rafi", "email": "rafi@example.com", "phone": "01800000007"},
        "onboarded_by": {"id": 7, "name": "Sales Rafi", "email": "rafi@example.com"},
    }
    lead.update(lead_overrides)
    return {
        "event": "lead.deed_requested",
        "timestamp": "2026-12-27T10:15:00+00:00",
        "lead": lead,
        "deed_request": {
            "requested_at": "2026-12-27T10:15:00+00:00",
            "requested_by": {"id": 7, "name": "Sales Rafi", "email": "rafi@example.com", "phone": "01800000007"},
            "note": "Plot B-12, booking money paid",
        },
    }


class DeedRequestTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.SessionLocal = sessionmaker(bind=engine, autoflush=False)
        self.db: Session = self.SessionLocal()
        self.addCleanup(self.db.close)

        self.cr = User(full_name="CR One", role=UserRole.cr, mobile="1001")
        self.other_cr = User(full_name="CR Two", role=UserRole.cr, mobile="1002")
        self.subadmin = User(full_name="Sub Admin", role=UserRole.subadmin, mobile="1003")
        self.customer = User(
            full_name="Karim Ali", role=UserRole.customer, mobile="01711000009",
            customer_id_number="SG-0009-0101-0001",
        )
        self.business = Business(name="Suncare", code="SCH")
        self.db.add_all([self.cr, self.other_cr, self.subadmin, self.customer, self.business])
        self.db.flush()
        self.app = Application(
            application_number="SCH-1226-S-00001", customer_id=self.customer.id,
            business_id=self.business.id, assigned_cr_id=self.cr.id,
            application_status=ApplicationStatus.APPROVED,
        )
        self.db.add(self.app)
        self.db.flush()
        self.db.add(IncomingLead(
            external_lead_id="123", name="Karim Ali", phone="01711000009",
            activation_status=LeadActivationStatus.activated,
            customer_user_id=self.customer.id, application_id=self.app.id,
        ))
        self.db.commit()

    def receive(self, **lead_overrides):
        payload = ExternalLeadWebhookPayload(**deed_payload(**lead_overrides))
        return DeedRequestService(self.db).receive(payload)

    def test_request_is_matched_to_the_onboarded_customer_and_notifies_their_cr(self):
        result = self.receive()
        self.assertTrue(result.success)
        self.assertFalse(result.is_duplicate)

        request = self.db.get(DeedRequest, result.deed_request_id)
        self.assertEqual(request.customer_phone, "01711000009")
        self.assertEqual(request.customer_user_id, self.customer.id)
        self.assertEqual(request.application_id, self.app.id)
        self.assertEqual(request.status, DeedRequestStatus.pending)

        item = DeedRequestService(self.db).list()["items"][0]
        self.assertEqual(item["requested_by"]["name"], "Sales Rafi")
        self.assertEqual(item["note"], "Plot B-12, booking money paid")
        self.assertEqual(item["application_number"], "SCH-1226-S-00001")
        self.assertEqual(item["customer_id_number"], "SG-0009-0101-0001")

        notes = self.db.query(Notification).all()
        self.assertEqual(len(notes), 1)
        self.assertEqual(notes[0].user_id, self.cr.id)
        self.assertIn("Sales Rafi requested a deed for Karim Ali", notes[0].message)

    def test_same_lead_again_is_the_same_request(self):
        first = self.receive()
        again = self.receive()
        self.assertTrue(again.is_duplicate)
        self.assertEqual(first.deed_request_id, again.deed_request_id)
        self.assertEqual(self.db.query(DeedRequest).count(), 1)
        self.assertEqual(self.db.get(DeedRequest, first.deed_request_id).received_count, 2)
        # No second alert for a request the CR already has.
        self.assertEqual(self.db.query(Notification).count(), 1)
        # Never treated as a new onboarded lead.
        self.assertEqual(self.db.query(IncomingLead).count(), 1)

    def test_unknown_customer_still_reaches_the_cr_desk(self):
        result = self.receive(id=999, phone="01900000000", name="New Person")
        request = self.db.get(DeedRequest, result.deed_request_id)
        self.assertIsNone(request.application_id)
        self.assertIsNone(request.customer_user_id)
        note = self.db.query(Notification).one()
        self.assertIsNone(note.user_id)
        self.assertEqual(note.role, "cr")

    def test_status_flow_and_rules(self):
        request_id = self.receive().deed_request_id
        service = DeedRequestService(self.db)

        self.assertEqual(service.update_status(request_id, "in_progress", None, self.cr)["status"], "in_progress")
        with self.assertRaises(ValidationError):
            service.update_status(request_id, "cancelled", "", self.cr)
        done = service.update_status(request_id, "completed", "Deed signed", self.cr)
        self.assertEqual(done["status"], "completed")
        self.assertEqual(done["handled_by_name"], "CR One")
        self.assertEqual(done["cr_note"], "Deed signed")

        # Reopening a closed request is for admin / sub-admin only.
        with self.assertRaises(ForbiddenException):
            service.update_status(request_id, "pending", None, self.other_cr)
        self.assertEqual(service.update_status(request_id, "pending", None, self.subadmin)["status"], "pending")

        counts = service.list()["counts"]
        self.assertEqual(counts["pending"], 1)
        self.assertEqual(counts["completed"], 0)

    def test_cancelled_request_reopens_when_sales_sends_it_again(self):
        request_id = self.receive().deed_request_id
        DeedRequestService(self.db).update_status(request_id, "cancelled", "Wrong customer", self.cr)
        again = self.receive()
        self.assertEqual(again.deed_request_id, request_id)
        self.assertEqual(self.db.get(DeedRequest, request_id).status, DeedRequestStatus.pending)
        self.assertEqual(self.db.query(Notification).count(), 2)

    def test_only_super_admin_can_delete(self):
        request_id = self.receive().deed_request_id
        service = DeedRequestService(self.db)
        for staff in (self.cr, self.subadmin):
            with self.assertRaises(ForbiddenException):
                service.delete(request_id, staff)
        admin = User(full_name="Super Admin", role=UserRole.admin, mobile="1009")
        self.db.add(admin)
        self.db.commit()
        service.delete(request_id, admin)
        self.assertIsNone(self.db.get(DeedRequest, request_id))
        # Sales sending it again makes a fresh request.
        self.assertNotEqual(self.receive().deed_request_id, None)
        self.assertEqual(self.db.query(DeedRequest).count(), 1)

    def test_webhook_url_routes_the_deed_event(self):
        from main import create_app

        api = create_app()

        def override():
            db = self.SessionLocal()
            try:
                yield db
            finally:
                db.close()

        api.dependency_overrides[get_db] = override
        client = TestClient(api)
        from app.core.config import get_settings

        key = get_settings().external_lead_api_key or ""
        res = client.post(
            "/api/v1/leads/webhook",
            json=deed_payload(),
            headers={"Authorization": f"Bearer {key}", "X-API-Key": key},
        )
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.json()["deed_request_id"])
        self.db.expire_all()
        self.assertEqual(self.db.query(DeedRequest).count(), 1)
        self.assertEqual(self.db.query(IncomingLead).count(), 1)


if __name__ == "__main__":
    unittest.main()
