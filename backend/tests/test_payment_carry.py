"""Exercise the CR -> Accounts -> admin audit flow on an isolated in-memory DB."""
import asyncio
import unittest

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api.v1.endpoints.admin import list_payment_audit_records
from app.core.exceptions import AuthorizationError, InvalidStatusTransitionError, ValidationError, ValidationException
from app.db.base import Base
from app.models.application import Application, ApplicationStatus, ApplicationStatusHistory, OwnershipDetail, PaymentDetail
from app.models.user import User, UserRole
from app.schemas.application import PaymentDetailCreate, StatusUpdateRequest
from app.schemas.payment_transaction import PaymentTransactionCreate, RestDueSplitRequest
from app.services.application_service import ApplicationService
from app.services.payment_transaction_service import PaymentTransactionService


class PaymentCarryTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine('sqlite://')
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = Session(engine, autoflush=False)
        self.addCleanup(self.db.close)
        self.cr = User(full_name='Test CR', role=UserRole.cr, mobile='1001')
        self.accounts = User(full_name='Test Accounts', role=UserRole.accounts, mobile='1002')
        self.db.add_all([self.cr, self.accounts]); self.db.flush()
        self.rows = [dict(installment_no=i, date=f'2026-0{i}-01', amount=60000) for i in (1, 2)]
        self.app = Application(application_number='TEST-1', customer_id=1, business_id=1,
                               assigned_cr_id=self.cr.id, application_status=ApplicationStatus.APPROVED,
                               ownership_detail=OwnershipDetail(total_price=240000),
                                payment_detail=PaymentDetail(installment_schedule=self.rows, number_of_installments=2))
        self.db.add(self.app); self.db.commit()
        self.service = PaymentTransactionService(self.db)

    def record(self, row, amount, category='installment'):
        data = PaymentTransactionCreate(category=category, installment_number=row, amount=amount)
        return asyncio.run(self.service.record_payment(self.app.id, data, self.cr))

    def test_partial_and_final_clearance(self):
        first = self.record(1, 40000)
        rejected = self.record(1, 3000)
        self.service.verify_transaction(self.app.id, rejected.id, 'reject', self.accounts)
        ledger = self.service.get_ledger(self.app.id, self.cr)
        self.assertEqual((ledger.total_paid, ledger.total_pending_verification), (0, 40000))
        final = self.record(2, 80000)  # recorded while first payment still pending
        self.service.verify_transaction(self.app.id, first.id, 'verify', self.accounts)
        ledger = self.service.get_ledger(self.app.id, self.cr)
        second = ledger.schedule_breakdown[-1]
        self.assertEqual((ledger.cleared_installments_count, second.planned_amount, second.carried_due, second.due_amount), (0, 60000, 20000, 80000))
        self.service.verify_transaction(self.app.id, final.id, 'verify', self.accounts)
        ledger = self.service.get_ledger(self.app.id, self.cr)
        self.assertEqual((ledger.cleared_installments_count, ledger.schedule_breakdown[-1].due_amount, ledger.total_paid), (2, 0, 120000))
        self.app.payment_detail.booking_schedule = self.rows
        self.db.commit()
        booking = self.record(1, 15000, 'booking_money')
        self.assertEqual(booking.installment_number, 1)
        audit = asyncio.run(list_payment_audit_records(limit=20, db=self.db))['data']
        self.assertEqual(len(audit), 4)
        indexed = {r['id']: r for r in audit}
        self.assertEqual((indexed[final.id]['carried_due'], indexed[final.id]['outstanding_after']), (20000, 0))
        self.assertIsNone(indexed[rejected.id]['outstanding_after'])
        self.assertIsNone(indexed[booking.id]['outstanding_after'])

    def test_due_date_only(self):
        svc = ApplicationService(self.db)
        self.app.payment_detail.booking_schedule = self.rows
        self.db.commit()
        rows = [dict(self.rows[0], date='2026-03-05'), self.rows[1]]
        asyncio.run(svc.update_payment_schedule(self.app.id, PaymentDetailCreate(booking_schedule=rows), self.cr))
        self.assertEqual(self.app.payment_detail.booking_schedule[0]['date'], '2026-03-05')
        rows[0] = dict(rows[0], amount=40000)
        with self.assertRaises(AuthorizationError):
            asyncio.run(svc.update_payment_schedule(self.app.id, PaymentDetailCreate(booking_schedule=rows), self.cr))

    def test_hold_and_resume_preserve_payments(self):
        service = ApplicationService(self.db)

        def change(action, reason=None):
            return asyncio.run(service.update_status(
                self.app.id, StatusUpdateRequest(new_status=action, reason=reason), self.cr,
            ))

        first = self.record(1, 5000)
        self.service.verify_transaction(self.app.id, first.id, 'verify', self.accounts)
        with self.assertRaises(ValidationError):
            change('on_hold', '   ')
        self.assertEqual(change('on_hold', 'Customer requested more time').application_status, ApplicationStatus.ON_HOLD)
        with self.assertRaises(ValidationException):
            self.record(1, 1000)
        self.assertEqual(change('resume').application_status, ApplicationStatus.APPROVED)
        self.record(1, 1000)
        self.assertEqual(change('cancelled', 'Customer withdrew').application_status, ApplicationStatus.CANCELLED)
        with self.assertRaises(InvalidStatusTransitionError):
            change('resume')
        with self.assertRaises(ValidationException):
            self.record(1, 1000)
        ledger = self.service.get_ledger(self.app.id, self.cr)
        self.assertEqual((ledger.total_paid, ledger.total_pending_verification), (5000, 1000))
        history = self.db.query(ApplicationStatusHistory).order_by(ApplicationStatusHistory.id).all()
        self.assertEqual([event.new_status for event in history], [
            ApplicationStatus.ON_HOLD, ApplicationStatus.APPROVED, ApplicationStatus.CANCELLED,
        ])

    def test_can_cancel_draft_without_payments(self):
        self.app.application_status = ApplicationStatus.DRAFT
        self.db.commit()
        service = ApplicationService(self.db)
        result = asyncio.run(service.update_status(self.app.id, StatusUpdateRequest(
            new_status='cancelled', reason='Customer withdrew before paying',
        ), self.cr))
        self.assertEqual(result.application_status, ApplicationStatus.CANCELLED)
        self.assertEqual(self.service.get_ledger(self.app.id, self.cr).transactions, [])

    def test_emi_unlocks_only_after_full_booking_clearance(self):
        self.app.payment_detail.booking_schedule = self.rows
        self.db.commit()

        with self.assertRaisesRegex(ValidationException, 'Regular EMI is locked'):
            self.record(2, 60000)

        # Other payment heads remain available, but do not clear booking money.
        down_payment = self.record(None, 120000, 'down_payment')
        self.service.verify_transaction(self.app.id, down_payment.id, 'verify', self.accounts)
        self.record(None, 120000, 'one_time_full')
        first = self.record(1, 60000, 'booking_money')
        second = self.record(2, 60000, 'booking_money')
        self.service.verify_transaction(self.app.id, first.id, 'verify', self.accounts)
        ledger = self.service.get_ledger(self.app.id, self.cr)
        self.assertFalse(ledger.booking_money_complete)
        self.assertEqual((ledger.booking_money_due, ledger.booking_money_pending), (60000, 60000))
        with self.assertRaises(ValidationException):
            self.record(2, 60000)

        self.service.verify_transaction(self.app.id, second.id, 'reject', self.accounts)
        with self.assertRaises(ValidationException):
            self.record(2, 60000)
        replacement = self.record(2, 60000, 'booking_money')
        self.service.verify_transaction(self.app.id, replacement.id, 'verify', self.accounts)
        self.assertTrue(self.service.get_ledger(self.app.id, self.cr).booking_money_complete)
        self.assertEqual(self.record(2, 60000).installment_number, 2)

    def test_unscheduled_booking_balance_accounts_for_token(self):
        self.app.payment_detail.booking_money = 20000
        self.app.payment_detail.token_money = 5000
        self.db.commit()
        self.assertEqual(self.service.get_ledger(self.app.id, self.cr).booking_money_due, 15000)
        with self.assertRaises(ValidationException):
            self.record(1, 60000)
        booking = self.record(None, 15000, 'booking_money')
        self.service.verify_transaction(self.app.id, booking.id, 'verify', self.accounts)
        self.assertEqual(self.record(1, 60000).category, 'installment')

    def test_rest_due_row_partial_payments(self):
        rest_rows = [
            *self.rows,
            dict(installment_no=3, date='2026-04-01', amount=20000, row_type='rest_due'),
        ]
        self.app.payment_detail.installment_schedule = rest_rows
        self.app.payment_detail.number_of_installments = 2
        self.db.commit()

        first = self.record(1, 60000)
        second = self.record(2, 60000)
        self.service.verify_transaction(self.app.id, first.id, 'verify', self.accounts)
        self.service.verify_transaction(self.app.id, second.id, 'verify', self.accounts)

        ledger = self.service.get_ledger(self.app.id, self.cr)
        rest_row = ledger.schedule_breakdown[-1]
        self.assertTrue(rest_row.is_rest_due)
        self.assertEqual(rest_row.row_type, 'rest_due')
        self.assertEqual((rest_row.planned_amount, rest_row.due_amount), (20000, 20000))
        # The Rest Due row must not be counted as a cleared EMI.
        self.assertEqual(ledger.cleared_installments_count, 2)

        partial1 = self.record(3, 5000)
        self.service.verify_transaction(self.app.id, partial1.id, 'verify', self.accounts)
        partial2 = self.record(3, 15000)
        self.service.verify_transaction(self.app.id, partial2.id, 'verify', self.accounts)

        ledger = self.service.get_ledger(self.app.id, self.cr)
        rest_row = ledger.schedule_breakdown[-1]
        self.assertEqual((rest_row.verified_paid, rest_row.due_amount), (20000, 0))
        self.assertEqual(ledger.cleared_installments_count, 2)

        audit = asyncio.run(list_payment_audit_records(limit=20, db=self.db))['data']
        indexed = {r['id']: r for r in audit}
        self.assertTrue(indexed[partial1.id]['is_rest_due'])
        self.assertTrue(indexed[partial2.id]['is_rest_due'])
        self.assertEqual(indexed[partial1.id]['row_type'], 'rest_due')
        self.assertFalse(indexed[first.id]['is_rest_due'])

    def test_split_rest_due_preserves_regular_schedule_and_transactions(self):
        self.app.payment_detail.installment_schedule = [
            *self.rows, dict(installment_no=3, date='2026-04-01', amount=20000, row_type='rest_due'),
        ]
        self.db.commit()
        for number, amount in ((1, 60000), (2, 60000), (3, 5000)):
            tx = self.record(number, amount)
            self.service.verify_transaction(self.app.id, tx.id, 'verify', self.accounts)

        request = RestDueSplitRequest(category='installment', installment_number=3, parts=[
            dict(due_date='2026-04-10', amount='6000.25'),
            dict(due_date='2026-05-10', amount='8999.75'),
        ])
        wrong_total = request.model_copy(update={'parts': [request.parts[0], request.parts[0]]})
        with self.assertRaisesRegex(ValidationException, 'Split amounts must add up'):
            self.service.split_rest_due(self.app, wrong_total, self.cr)
        self.service.split_rest_due(self.app, request, self.cr)

        self.assertEqual(self.app.payment_detail.installment_schedule[:2], self.rows)
        ledger = self.service.get_ledger(self.app.id, self.cr)
        self.assertEqual(ledger.total_paid, 125000)
        self.assertEqual(ledger.cleared_installments_count, 2)
        parts = ledger.schedule_breakdown[-2:]
        self.assertEqual([(r.installment_no, r.date, r.planned_amount, r.is_rest_due) for r in parts], [
            (3, '2026-04-10', 11000.25, True), (4, '2026-05-10', 8999.75, True),
        ])
        self.assertEqual(parts[0].due_amount, 6000.25)
        self.assertEqual(parts[1].due_amount, 15000)
        self.assertEqual(self.record(4, 8999.75).installment_number, 4)

    def test_split_rest_due_blocks_pending_payment(self):
        self.app.payment_detail.installment_schedule = [
            *self.rows, dict(installment_no=3, date='2026-04-01', amount=20000, row_type='rest_due'),
        ]
        self.db.commit()
        self.record(3, 5000)
        request = RestDueSplitRequest(category='installment', installment_number=3, parts=[
            dict(due_date='2026-04-10', amount='10000'), dict(due_date='2026-05-10', amount='10000'),
        ])
        with self.assertRaisesRegex(ValidationException, 'pending payment'):
            self.service.split_rest_due(self.app, request, self.cr)
