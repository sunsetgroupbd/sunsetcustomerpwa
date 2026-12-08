"""Follow-up ("add another project") applications for existing customers."""
import asyncio
import unittest

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.core.exceptions import AuthorizationError, NotFoundError
from app.db.base import Base
from app.models.application import (
    ApplicantInfo,
    Application,
    ApplicationStatus,
    BankDetail,
    CRAssignment,
    Nominee,
)
from app.models.business import Business
from app.models.user import User, UserRole
from app.services.application_service import ApplicationService


class FollowupApplicationTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine('sqlite://')
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = Session(engine, autoflush=False)
        self.addCleanup(self.db.close)

        self.admin = User(full_name='Super Admin', role=UserRole.admin, mobile='3001')
        self.cr = User(full_name='Test CR', role=UserRole.cr, mobile='3002')
        self.customer = User(
            full_name='Existing Customer',
            role=UserRole.customer,
            mobile='01710003003',
            customer_id_number='DECK-3003-1508-0001',
        )
        self.other_customer = User(
            full_name='Other Customer',
            role=UserRole.customer,
            mobile='01710003004',
            customer_id_number='DECK-3004-2201-0001',
        )
        self.db.add_all([self.admin, self.cr, self.customer, self.other_customer])

        self.deck = Business(name="The Deck", code='DECK', is_active=True)
        self.sun_care = Business(name='Sun Care', code='SCH', is_active=True)
        self.db.add_all([self.deck, self.sun_care])
        self.db.commit()

        self.first_app = Application(
            application_number='DECK-0826-S-00001',
            customer_id=self.customer.id,
            business_id=self.deck.id,
            application_status=ApplicationStatus.APPROVED,
        )
        self.db.add(self.first_app)
        self.db.flush()
        self.db.add(
            ApplicantInfo(
                application_id=self.first_app.id,
                full_name_en='Existing Customer',
                mobile_number='01710003003',
                nid_number='1234567890',
            )
        )
        self.db.add(
            BankDetail(
                application_id=self.first_app.id,
                account_name='Existing Customer',
                account_number='1234567890',
                bank_name='Test Bank',
                branch='Main',
            )
        )
        self.db.add(
            Nominee(
                application_id=self.first_app.id,
                nominee_number=1,
                name='Nominee One',
                relationship='Spouse',
            )
        )
        self.db.commit()

        self.service = ApplicationService(self.db)

    def test_followup_reuses_customer_id_and_assigns_cr(self):
        app, resumed = asyncio.run(
            self.service.create_followup_application(
                self.customer.id, self.sun_care.id, 'Gold', self.cr
            )
        )

        self.assertFalse(resumed)
        self.assertEqual(app.customer_id, self.customer.id)
        self.assertEqual(self.customer.customer_id_number, 'DECK-3003-1508-0001')
        self.assertEqual(app.application_status, ApplicationStatus.DRAFT)
        self.assertEqual(app.assigned_cr_id, self.cr.id)
        self.assertNotEqual(app.application_number, self.first_app.application_number)
        self.assertTrue(app.application_number.startswith('SCH-'))
        self.assertIn('-G-', app.application_number)

        assignment = (
            self.db.query(CRAssignment)
            .filter(CRAssignment.application_id == app.id)
            .first()
        )
        self.assertIsNotNone(assignment)
        self.assertEqual(assignment.cr_user_id, self.cr.id)

    def test_followup_copies_identity_bank_and_nominee(self):
        app, _ = asyncio.run(
            self.service.create_followup_application(
                self.customer.id, self.sun_care.id, 'Silver', self.cr
            )
        )
        self.db.refresh(app)

        self.assertIsNotNone(app.applicant_info)
        self.assertEqual(app.applicant_info.full_name_en, 'Existing Customer')
        self.assertEqual(app.applicant_info.mobile_number, '01710003003')

        self.assertIsNotNone(app.bank_detail)
        self.assertEqual(app.bank_detail.bank_name, 'Test Bank')

        self.assertEqual(len(app.nominees), 1)
        self.assertEqual(app.nominees[0].name, 'Nominee One')
        self.assertEqual(app.ownership_detail.package, 'Silver')

    def test_existing_draft_is_resumed_not_duplicated(self):
        first, resumed_first = asyncio.run(
            self.service.create_followup_application(
                self.customer.id, self.sun_care.id, 'Gold', self.cr
            )
        )
        self.assertFalse(resumed_first)

        second, resumed_second = asyncio.run(
            self.service.create_followup_application(
                self.customer.id, self.sun_care.id, 'Gold', self.cr
            )
        )
        self.assertTrue(resumed_second)
        self.assertEqual(first.id, second.id)

        count = (
            self.db.query(Application)
            .filter(
                Application.customer_id == self.customer.id,
                Application.business_id == self.sun_care.id,
            )
            .count()
        )
        self.assertEqual(count, 1)

    def test_list_customer_projects_scopes_to_customer_and_skips_archived(self):
        active_app = Application(
            application_number='DECK-0826-B-00001',
            customer_id=self.customer.id,
            business_id=self.deck.id,
            application_status=ApplicationStatus.UNDER_REVIEW,
        )
        archived_app = Application(
            application_number='DECK-0826-P-00001',
            customer_id=self.customer.id,
            business_id=self.deck.id,
            application_status=ApplicationStatus.DRAFT,
            is_archived=True,
        )
        other_app = Application(
            application_number='SCH-0826-S-00001',
            customer_id=self.other_customer.id,
            business_id=self.sun_care.id,
            application_status=ApplicationStatus.DRAFT,
        )
        self.db.add_all([active_app, archived_app, other_app])
        self.db.commit()

        projects = asyncio.run(
            self.service.list_customer_projects(self.customer.id, self.cr)
        )
        project_ids = {row['id'] for row in projects}

        self.assertIn(self.first_app.id, project_ids)
        self.assertIn(active_app.id, project_ids)
        self.assertNotIn(archived_app.id, project_ids)
        self.assertNotIn(other_app.id, project_ids)

    def test_customer_role_cannot_create_or_list_projects(self):
        with self.assertRaises(AuthorizationError):
            asyncio.run(
                self.service.create_followup_application(
                    self.customer.id, self.sun_care.id, 'Gold', self.customer
                )
            )
        with self.assertRaises(AuthorizationError):
            asyncio.run(
                self.service.list_customer_projects(self.customer.id, self.customer)
            )

    def test_unknown_customer_or_business_is_rejected(self):
        with self.assertRaises(NotFoundError):
            asyncio.run(
                self.service.create_followup_application(
                    99999, self.sun_care.id, 'Gold', self.cr
                )
            )
        with self.assertRaises(NotFoundError):
            asyncio.run(
                self.service.create_followup_application(
                    self.customer.id, 99999, 'Gold', self.cr
                )
            )


if __name__ == '__main__':
    unittest.main()
