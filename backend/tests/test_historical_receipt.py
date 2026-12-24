"""Previous-application extras: historical money receipts and the recorded package price."""

import asyncio
import io
import unittest
from decimal import Decimal
from unittest.mock import AsyncMock

from fastapi import UploadFile
from starlette.datastructures import Headers
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.core.exceptions import AuthorizationError, ValidationError
from app.db.base import Base
from app.models.application import Application, ApplicationStatus
from app.models.business import Business
from app.models.document import Document, VerificationStatus
from app.models.notification import Notification
from app.models.user import User, UserRole
from app.services.document_service import DocumentService
from app.services.legacy_import_service import LegacyImportService
from tests.test_legacy_manual_entry import manual_payload

# Smallest valid PDF header is enough for type checks.
PDF_BYTES = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"


def receipt_file() -> UploadFile:
    return UploadFile(
        file=io.BytesIO(PDF_BYTES),
        filename="old-receipt.pdf",
        headers=Headers({"content-type": "application/pdf"}),
    )


class HistoricalReceiptTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = Session(engine, autoflush=False)
        self.addCleanup(self.db.close)
        self.cr = User(full_name="CR User", role=UserRole.cr, mobile="1001")
        self.accounts = User(full_name="Accounts", role=UserRole.accounts, mobile="1002")
        self.db.add_all([self.cr, self.accounts, Business(name="Suncare", code="SCH")])
        self.db.commit()

    def _service(self) -> DocumentService:
        service = DocumentService(self.db)
        service._storage.upload_file = AsyncMock(return_value="stored")  # no disk / S3 writes
        return service

    def _upload(self, app_id: int, user: User, doc_type="money_receipt", historical=True):
        return asyncio.run(
            self._service().upload_document(
                application_id=app_id, file=receipt_file(), document_type=doc_type, user=user, historical=historical
            )
        )

    def test_historical_receipt_is_verified_without_accounts_alert_or_status_change(self):
        app = LegacyImportService(self.db).create_manual_entry(
            manual_payload(customer_id_number=None, application_status="submitted").model_dump(), self.cr
        )
        self._upload(app.id, self.cr)

        doc = self.db.query(Document).filter(Document.application_id == app.id).one()
        self.assertEqual(doc.verification_status, VerificationStatus.VERIFIED)
        self.assertEqual(doc.verified_by_id, self.cr.id)
        self.db.refresh(app)
        self.assertEqual(app.application_status, ApplicationStatus.SUBMITTED)
        self.assertEqual(self.db.query(Notification).filter(Notification.role == "accounts").count(), 0)

    def test_historical_flag_is_refused_outside_previous_entries(self):
        app = LegacyImportService(self.db).create_manual_entry(
            manual_payload(customer_id_number=None).model_dump(), self.cr
        )
        with self.assertRaises(AuthorizationError):
            self._upload(app.id, self.accounts)
        with self.assertRaises(ValidationError):
            self._upload(app.id, self.cr, doc_type="nid_front")

        # An application that was not created through the previous-entry form.
        normal = Application(
            application_number="SCH-1226-S-00009",
            customer_id=app.customer_id,
            business_id=app.business_id,
            application_status=ApplicationStatus.SUBMITTED,
        )
        self.db.add(normal)
        self.db.commit()
        with self.assertRaises(ValidationError):
            self._upload(normal.id, self.cr)
        self.assertEqual(self.db.query(Document).count(), 0)

    def test_recorded_package_price_is_used_instead_of_derived_price(self):
        app = LegacyImportService(self.db).create_manual_entry(
            manual_payload(
                customer_id_number=None,
                number_of_ownership=2,
                price_per_ownership=Decimal("180000"),
                discount_amount=Decimal("10000"),
                total_price=Decimal("350000"),
            ).model_dump(),
            self.cr,
        )
        self.assertEqual(app.ownership_detail.price_per_ownership, Decimal("180000"))

        derived = LegacyImportService(self.db).create_manual_entry(
            manual_payload(
                customer_id_number=None, mobile="01799998888", ref_id="0002", number_of_ownership=2, total_price=Decimal("350000")
            ).model_dump(),
            self.cr,
        )
        self.assertEqual(derived.ownership_detail.price_per_ownership, Decimal("175000"))


if __name__ == "__main__":
    unittest.main()
