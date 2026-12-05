"""Soft-delete / archive behaviour for applications."""
import asyncio
import unittest

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.core.exceptions import AuthorizationError, NotFoundError, ValidationError
from app.db.base import Base
from app.models.application import Application, ApplicationStatus
from app.models.audit import AuditLog
from app.models.user import User, UserRole
from app.services.application_service import ApplicationService


class ApplicationArchiveTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine('sqlite://')
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = Session(engine, autoflush=False)
        self.addCleanup(self.db.close)

        self.admin = User(full_name='Super Admin', role=UserRole.admin, mobile='2001')
        self.customer = User(full_name='Test Customer', role=UserRole.customer, mobile='2002')
        self.cr = User(full_name='Test CR', role=UserRole.cr, mobile='2003')
        self.db.add_all([self.admin, self.customer, self.cr])
        self.db.flush()

        self.app = Application(
            application_number='TEST-ARCHIVE-1',
            customer_id=self.customer.id,
            business_id=1,
            application_status=ApplicationStatus.DRAFT,
        )
        self.db.add(self.app)
        self.db.commit()
        self.service = ApplicationService(self.db)

    def test_archive_hides_from_active_lists_and_restore_returns_it(self):
        archived = asyncio.run(
            self.service.archive_application(self.app.id, 'Duplicate test record', self.admin)
        )
        self.assertTrue(archived.is_archived)
        self.assertIsNotNone(archived.archived_at)
        self.assertEqual(archived.archived_reason, 'Duplicate test record')
        self.assertEqual(archived.archived_by_id, self.admin.id)

        active, active_total = asyncio.run(
            self.service.list_applications(self.admin, {}, page=1, per_page=20)
        )
        archived_items, archived_total = asyncio.run(
            self.service.list_applications(self.admin, {'archived': True}, page=1, per_page=20)
        )
        self.assertEqual((active_total, len(active)), (0, 0))
        self.assertEqual((archived_total, len(archived_items)), (1, 1))

        restored = asyncio.run(
            self.service.restore_application(self.app.id, 'Record was needed again', self.admin)
        )
        self.assertFalse(restored.is_archived)
        self.assertIsNone(restored.archived_at)
        self.assertIsNone(restored.archived_reason)

        active, active_total = asyncio.run(
            self.service.list_applications(self.admin, {}, page=1, per_page=20)
        )
        self.assertEqual((active_total, len(active)), (1, 1))

        actions = [row.action for row in self.db.query(AuditLog).all()]
        self.assertIn('application.archived', actions)
        self.assertIn('application.restored', actions)

    def test_non_admin_cannot_archive_or_restore(self):
        with self.assertRaises(AuthorizationError):
            asyncio.run(self.service.archive_application(self.app.id, 'Attempt', self.cr))

        asyncio.run(self.service.archive_application(self.app.id, 'Duplicate entry', self.admin))
        with self.assertRaises(AuthorizationError):
            asyncio.run(self.service.restore_application(self.app.id, None, self.cr))

    def test_archived_application_is_hidden_from_customer(self):
        asyncio.run(self.service.archive_application(self.app.id, 'Withdrawn by customer', self.admin))
        with self.assertRaises(NotFoundError):
            asyncio.run(self.service.get_application(self.app.id, self.customer))

        with self.assertRaises(AuthorizationError):
            asyncio.run(
                self.service.list_applications(self.customer, {'archived': True}, page=1, per_page=20)
            )

    def test_reason_is_required_and_archive_is_idempotent(self):
        with self.assertRaises(ValidationError):
            asyncio.run(self.service.archive_application(self.app.id, '  ', self.admin))

        asyncio.run(self.service.archive_application(self.app.id, 'Duplicate entry', self.admin))
        with self.assertRaises(ValidationError):
            asyncio.run(self.service.archive_application(self.app.id, 'Archive again', self.admin))


if __name__ == '__main__':
    unittest.main()
