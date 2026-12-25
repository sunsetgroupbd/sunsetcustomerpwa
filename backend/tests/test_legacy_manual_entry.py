"""Manual entry of previous applications and its admin access toggles."""

import asyncio
import unittest
from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api.v1.endpoints.legacy_entry import (
    create_legacy_entry_draft,
    create_manual_legacy_entry,
    delete_legacy_entry_draft,
    get_legacy_entry_draft,
    list_legacy_entry_drafts,
    update_legacy_entry_draft,
)
from app.core.exceptions import ForbiddenException, ManualEntryWarningsException, ValidationError
from app.db.base import Base
from app.models.application import Application, ApplicationStatus, ApplicationStatusHistory, CRAssignment, Nominee
from app.models.audit import AuditLog
from app.models.business import Business
from app.models.legacy_draft import LegacyEntryDraft
from app.models.payment_transaction import PaymentCategory, PaymentTransactionStatus
from app.models.user import User, UserRole
from app.schemas.legacy_entry import LegacyEntryDraftPayload, LegacyManualEntryRequest
from app.services.app_settings_service import (
    LEGACY_ENTRY_CR_KEY,
    AppSettingsService,
)
from app.services.legacy_import_service import LegacyImportService
from app.services.application_service import ApplicationService


def manual_payload(**overrides) -> LegacyManualEntryRequest:
    values = dict(
        full_name="Manual Customer",
        mobile="01755556666",
        email="manual@example.com",
        customer_id_number="SG-CUST-2020-0099",
        ref_id="0001",
        business_code="SCH",
        package_type="Silver",
        number_of_ownership=1,
        total_price=Decimal("350000"),
        application_date="2025-10-01",
        date_of_birth="1990-08-15",
        application_status="active",
        phase2_status="complete",
        lead_source="Field visit",
        nid_number="19901234567890",
        profession="Business",
        token_money=Decimal("10000"),
        booking_money=Decimal("100000"),
        booking_date="2025-10-05",
        booking_installment_count=2,
        booking_installment_amount=Decimal("45000"),
        installment_type="monthly",
        number_of_installments=3,
        installment_amount=Decimal("50000"),
        installment_start_date="2025-11-05",
        installment_rest_due_date="2026-03-05",
        already_paid_amount=Decimal("160000"),
        nominee_name="Manual Nominee",
        nominee_relationship="Spouse",
        nominee_mobile="01855556666",
        nominee_father_or_husband_name="Manual Customer",
        nominee_nid="19921234567890",
        nominee_date_of_birth="1992-03-10",
        full_name_bn="ম্যানুয়াল গ্রাহক",
        father_name="Manual Father",
        mother_name="Manual Mother",
        present_address="House 1, Road 2, Dhaka",
        permanent_address="Village Road, Barishal",
        nationality="Bangladeshi",
        religion="Islam",
        dealing_officer_name="Sales Officer",
        division_name="SED",
        remarks="Entered from the paper file.",
    )
    values.update(overrides)
    return LegacyManualEntryRequest(**values)


class LegacyManualEntryTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = Session(engine, autoflush=False)
        self.addCleanup(self.db.close)
        self.admin = User(full_name="Admin User", role=UserRole.admin, mobile="1000")
        self.cr = User(full_name="CR User", role=UserRole.cr, mobile="1001")
        self.subadmin = User(full_name="Sub Admin", role=UserRole.subadmin, mobile="1002")
        self.business = Business(name="Sunset Customers", code="SCH")
        self.db.add_all([self.admin, self.cr, self.subadmin, self.business])
        self.db.commit()

    def test_default_access_matrix_and_persistence(self):
        service = AppSettingsService(self.db)
        self.assertTrue(service.can_use_legacy_entry(self.admin))
        self.assertTrue(service.can_use_legacy_entry(self.cr))
        # Subadmins are reviewers and never get manual entry.
        self.assertFalse(service.can_use_legacy_entry(self.subadmin))

        service.set_bool(LEGACY_ENTRY_CR_KEY, False, self.admin)
        self.db.commit()

        reloaded = AppSettingsService(self.db)
        self.assertFalse(reloaded.can_use_legacy_entry(self.cr))
        self.assertFalse(reloaded.can_use_legacy_entry(self.subadmin))
        # Admins are never locked out.
        self.assertTrue(reloaded.can_use_legacy_entry(self.admin))

    def test_manual_entry_builds_schedules_payments_and_audit(self):
        app = LegacyImportService(self.db).create_manual_entry(
            manual_payload().model_dump(), self.cr
        )

        self.assertEqual(app.application_status, ApplicationStatus.APPROVED)
        self.assertEqual(app.phase2_status, "approved")
        self.assertEqual(app.customer_id_number, "SG-CUST-2020-0099")

        booking_rows = app.payment_detail.booking_schedule
        self.assertEqual([row["amount"] for row in booking_rows], [45000, 45000])

        installment_rows = app.payment_detail.installment_schedule
        self.assertEqual([row["amount"] for row in installment_rows], [50000, 50000, 50000, 100000])
        self.assertEqual(installment_rows[-1]["row_type"], "rest_due")
        self.assertEqual(installment_rows[-1]["date"], "2026-03-05")

        nominee = self.db.query(Nominee).one()
        self.assertEqual(nominee.name, "Manual Nominee")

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
        self.assertEqual(
            [Decimal(str(tx.amount)) for tx in transactions], [10000, 45000, 45000, 50000, 10000]
        )

        history = self.db.query(ApplicationStatusHistory).one()
        self.assertIn("entered manually", history.reason or "")
        audit = self.db.query(AuditLog).one()
        self.assertEqual(audit.action, "legacy_entry.manual_created")
        self.assertEqual(audit.entity_id, str(app.id))

    def test_manual_entry_by_cr_assigns_record_to_that_cr(self):
        app = LegacyImportService(self.db).create_manual_entry(
            manual_payload().model_dump(), self.cr
        )
        self.assertEqual(app.assigned_cr_id, self.cr.id)
        assignment = self.db.query(CRAssignment).filter(CRAssignment.application_id == app.id).one()
        self.assertEqual(assignment.cr_user_id, self.cr.id)
        self.assertTrue(assignment.is_active)

    def test_manual_entry_by_admin_is_not_auto_assigned(self):
        app = LegacyImportService(self.db).create_manual_entry(
            manual_payload().model_dump(), self.admin
        )
        self.assertIsNone(app.assigned_cr_id)
        self.assertEqual(self.db.query(CRAssignment).count(), 0)

    def test_manual_entry_uses_project_month_package_application_number(self):
        app = LegacyImportService(self.db).create_manual_entry(
            manual_payload(
                customer_id_number=None,
                business_code="SCH",
                package_type="Silver",
                application_date="2025-10-01",
                date_of_birth="1990-08-15",
            ).model_dump(),
            self.cr,
        )
        self.assertEqual(app.application_number, "SCH-1025-S-00001")
        self.assertEqual(app.customer.customer_id_number, "SG-6666-1508-0001")

    def test_previous_customer_id_uses_the_ref_id_as_last_segment(self):
        app = LegacyImportService(self.db).create_manual_entry(
            manual_payload(
                customer_id_number=None,
                ref_id="REF-77",
                date_of_birth="1990-08-15",
            ).model_dump(),
            self.cr,
        )
        self.assertEqual(app.customer.customer_id_number, "SG-6666-1508-REF-77")

    def test_manual_entry_rejects_each_missing_required_field(self):
        service = LegacyImportService(self.db)
        cases = {
            "full_name_bn": None,
            "father_name": "  ",
            "mother_name": None,
            "present_address": None,
            "permanent_address": None,
            "nationality": None,
            "religion": None,
            "nominee_name": None,
            "nominee_relationship": None,
            "nominee_father_or_husband_name": None,
            "nominee_mobile": None,
            "nominee_nid": None,
            "nominee_date_of_birth": None,
            "booking_money": Decimal("0"),
            "booking_date": None,
            "installment_type": None,
            "installment_amount": None,
            "installment_start_date": None,
            "dealing_officer_name": None,
            "division_name": None,
            "remarks": None,
            "ref_id": None,
            "date_of_birth": None,
        }
        for field, value in cases.items():
            with self.subTest(field=field):
                with self.assertRaises(ValidationError):
                    service.create_manual_entry(manual_payload(**{field: value}).model_dump(), self.cr)
        with self.assertRaises(ValidationError):
            service.create_manual_entry(
                manual_payload(nid_number=None, passport_number=None).model_dump(), self.cr
            )
        with self.assertRaises(ValidationError):
            service.create_manual_entry(
                manual_payload(division_name="Others", division_name_custom=None).model_dump(), self.cr
            )
        self.assertEqual(self.db.query(Application).count(), 0)

    def test_manual_entry_accepts_passport_instead_of_nid_and_one_time_plan(self):
        app = LegacyImportService(self.db).create_manual_entry(
            manual_payload(
                nid_number=None,
                passport_number="A01234567",
                number_of_installments=0,
                installment_amount=None,
                installment_start_date=None,
                installment_rest_due_date=None,
                already_paid_amount=None,
            ).model_dump(),
            self.cr,
        )
        self.assertEqual(app.applicant_info.passport_number, "A01234567")

    def test_manual_entry_saves_bangla_name_custom_division_and_remark(self):
        app = LegacyImportService(self.db).create_manual_entry(
            manual_payload(division_name="Others", division_name_custom="Overseas Desk").model_dump(),
            self.cr,
        )
        self.assertEqual(app.applicant_info.full_name_bn, "ম্যানুয়াল গ্রাহক")
        self.assertEqual(app.division_name, "Others")
        self.assertEqual(app.division_name_custom, "Overseas Desk")
        self.assertEqual([r.remark for r in app.remarks], ["Entered from the paper file."])
        self.assertEqual(app.remarks[0].visibility, "internal")
        self.assertEqual(app.remarks[0].user_id, self.cr.id)

    def test_previous_entry_requires_ref_id_and_application_date(self):
        service = LegacyImportService(self.db)
        with self.assertRaises(ValidationError):
            service.create_manual_entry(
                manual_payload(
                    customer_id_number=None,
                    ref_id=None,
                    date_of_birth="1990-08-15",
                ).model_dump(),
                self.cr,
            )
        with self.assertRaises(ValidationError):
            service.create_manual_entry(
                manual_payload(
                    customer_id_number=None,
                    ref_id="0001",
                    application_date=None,
                ).model_dump(),
                self.cr,
            )
        self.assertEqual(self.db.query(Application).count(), 0)

    def test_existing_customer_keeps_id_when_entering_another_project(self):
        service = LegacyImportService(self.db)
        original = service.create_manual_entry(manual_payload().model_dump(), self.cr)
        self.db.add(Business(name="The Deck", code="DECK"))
        self.db.commit()

        followup = service.create_manual_entry(
            manual_payload(customer_id_number=None, ref_id="NEW-0042", business_code="DECK").model_dump(),
            self.cr,
        )

        self.assertEqual(followup.customer_id, original.customer_id)
        self.assertEqual(followup.customer_id_number, "SG-CUST-2020-0099")
        self.assertEqual(followup.application_number, "DECK-1025-S-00001")

    def test_previous_customer_id_collision_does_not_generate_a_serial(self):
        service = LegacyImportService(self.db)
        service.create_manual_entry(manual_payload(customer_id_number=None).model_dump(), self.cr)

        with self.assertRaises(ValidationError):
            service.create_manual_entry(
                manual_payload(customer_id_number=None, mobile="01999996666", confirm_warnings=True).model_dump(),
                self.cr,
            )

        self.assertEqual(self.db.query(Application).count(), 1)

    def test_cr_assigned_only_list_shows_only_their_entries(self):
        other_cr = User(full_name="Other CR", role=UserRole.cr, mobile="1003")
        self.db.add(other_cr)
        self.db.commit()

        mine = LegacyImportService(self.db).create_manual_entry(
            manual_payload(customer_id_number=None, mobile="01755550001").model_dump(), self.cr
        )
        theirs = LegacyImportService(self.db).create_manual_entry(
            manual_payload(customer_id_number=None, mobile="01755550002", ref_id="0002").model_dump(), other_cr
        )

        items, total = asyncio.run(
            ApplicationService(self.db).list_applications(
                self.cr, {"assigned_only": True}, page=1, per_page=20
            )
        )
        self.assertEqual(total, 1)
        self.assertEqual([app.id for app in items], [mine.id])

        all_items, all_total = asyncio.run(
            ApplicationService(self.db).list_applications(
                self.cr, {}, page=1, per_page=20
            )
        )
        self.assertIn(theirs.id, [app.id for app in all_items])
        self.assertEqual(all_total, 2)

    def test_manual_entry_warns_when_phone_has_a_different_name(self):
        existing = User(
            full_name="Existing Person",
            role=UserRole.customer,
            mobile="01755556666",
        )
        self.db.add(existing)
        self.db.commit()

        with self.assertRaises(ManualEntryWarningsException) as ctx:
            LegacyImportService(self.db).create_manual_entry(
                manual_payload(full_name="Different Person").model_dump(), self.cr
            )

        warnings = ctx.exception.detail["warnings"]
        self.assertTrue(any("already belongs to" in w for w in warnings))
        self.assertEqual(self.db.query(Application).count(), 0)

    def test_manual_entry_warns_when_customer_id_belongs_to_another_customer(self):
        other = User(
            full_name="Other Owner",
            role=UserRole.customer,
            mobile="01999999999",
            customer_id_number="SG-CUST-2020-0099",
        )
        self.db.add(other)
        self.db.commit()

        with self.assertRaises(ManualEntryWarningsException) as ctx:
            LegacyImportService(self.db).create_manual_entry(
                manual_payload().model_dump(), self.cr
            )

        warnings = ctx.exception.detail["warnings"]
        self.assertTrue(any("already belongs to another customer" in w for w in warnings))
        self.assertEqual(self.db.query(Application).count(), 0)

    def test_manual_entry_warns_on_similar_application_and_allows_confirmation(self):
        service = LegacyImportService(self.db)
        first = service.create_manual_entry(
            manual_payload(customer_id_number=None).model_dump(), self.cr
        )

        with self.assertRaises(ManualEntryWarningsException) as ctx:
            service.create_manual_entry(
                manual_payload(customer_id_number=None).model_dump(), self.cr
            )
        warnings = ctx.exception.detail["warnings"]
        self.assertTrue(any("similar application already exists" in w for w in warnings))

        second = service.create_manual_entry(
            manual_payload(
                customer_id_number=None, confirm_warnings=True
            ).model_dump(),
            self.cr,
        )
        self.assertNotEqual(first.id, second.id)
        self.assertEqual(self.db.query(Application).count(), 2)

    def test_manual_entry_warns_when_ownership_id_is_already_used(self):
        service = LegacyImportService(self.db)
        first = service.create_manual_entry(
            manual_payload(customer_id_number=None, ref_id="own-42").model_dump(), self.cr
        )
        self.assertEqual(first.ownership_ref, "OWN-42")

        other_person = dict(
            customer_id_number=None,
            ref_id=" Own-42 ",
            mobile="01799990000",
            email="other@example.com",
            full_name="Other Person",
        )
        with self.assertRaises(ManualEntryWarningsException) as ctx:
            service.create_manual_entry(manual_payload(**other_person).model_dump(), self.cr)
        warnings = ctx.exception.detail["warnings"]
        self.assertIn(
            f'Ownership ID "OWN-42" is already used ({first.application_number}). '
            "Continue only if this is correct.",
            warnings,
        )

        # Only a warning: the CR can still save it.
        second = service.create_manual_entry(
            manual_payload(confirm_warnings=True, **other_person).model_dump(), self.cr
        )
        self.assertEqual(second.ownership_ref, "OWN-42")

    def test_ownership_id_warning_finds_entries_saved_before_the_column(self):
        service = LegacyImportService(self.db)
        first = service.create_manual_entry(
            manual_payload(customer_id_number=None, ref_id="0777").model_dump(), self.cr
        )
        first.ownership_ref = None  # as for entries saved before this field existed
        self.db.commit()

        with self.assertRaises(ManualEntryWarningsException) as ctx:
            service.create_manual_entry(
                manual_payload(
                    customer_id_number=None, ref_id="0777", mobile="01799990001",
                    email="x2@example.com", full_name="Someone Else",
                ).model_dump(),
                self.cr,
            )
        self.assertTrue(
            any(w.startswith('Ownership ID "0777" is already used (customer SG-')
                for w in ctx.exception.detail["warnings"])
        )

    def test_entered_rows_are_saved_with_their_own_amounts_and_dates(self):
        app = LegacyImportService(self.db).create_manual_entry(
            manual_payload(
                customer_id_number=None,
                already_paid_amount=Decimal("110000"),
                booking_schedule=[
                    {"date": "2025-10-05", "amount": "40000"},
                    {"date": "2025-12-20", "amount": "50000"},
                ],
                installment_schedule=[
                    {"date": "2026-04-01", "amount": "100000", "row_type": "rest_due"},
                    {"date": "2026-01-10", "amount": "70000"},
                    {"date": "2026-02-10", "amount": "80000"},
                ],
            ).model_dump(),
            self.cr,
        )
        detail = app.payment_detail
        self.assertEqual(
            [(r["date"], r["amount"]) for r in detail.booking_schedule],
            [("2025-10-05", 40000), ("2025-12-20", 50000)],
        )
        # Rest Due always comes last and rows are numbered in order.
        self.assertEqual(
            [(r["installment_no"], r["amount"], r["row_type"]) for r in detail.installment_schedule],
            [(1, 70000, "installment"), (2, 80000, "installment"), (3, 100000, "rest_due")],
        )
        self.assertEqual(detail.number_of_installments, 2)
        self.assertEqual(detail.installment_starting_date.isoformat(), "2026-01-10")

        # Token first, then the oldest rows: 10,000 + 40,000 + 50,000 + 10,000.
        transactions = sorted(app.payment_transactions, key=lambda tx: tx.id)
        self.assertEqual(
            [(tx.category, tx.installment_number, Decimal(str(tx.amount))) for tx in transactions],
            [
                (PaymentCategory.OTHER, None, 10000),
                (PaymentCategory.BOOKING_MONEY, 1, 40000),
                (PaymentCategory.BOOKING_MONEY, 2, 50000),
                (PaymentCategory.INSTALLMENT, 1, 10000),
            ],
        )

    def test_entered_rows_must_add_up(self):
        with self.assertRaises(ValidationError) as ctx:
            LegacyImportService(self.db).create_manual_entry(
                manual_payload(
                    customer_id_number=None,
                    booking_schedule=[
                        {"date": "2025-10-05", "amount": "40000"},
                        {"date": "2025-11-05", "amount": "40000"},
                    ],
                ).model_dump(),
                self.cr,
            )
        self.assertEqual(
            ctx.exception.detail, "Booking rows add up to 80,000.00 but should be 90,000.00."
        )
        self.assertEqual(self.db.query(Application).count(), 0)

    def test_manual_entry_rejects_missing_mobile(self):
        with self.assertRaises(ValidationError):
            LegacyImportService(self.db).create_manual_entry(
                {"full_name": "No Mobile", "mobile": "", "total_price": 1000},
                self.cr,
            )

    def test_manual_entry_stores_dealing_officer_name(self):
        app = LegacyImportService(self.db).create_manual_entry(
            manual_payload(dealing_officer_name="Md. Rakib Hasan").model_dump(),
            self.cr,
        )
        self.assertEqual(app.dealing_officer_name, "Md. Rakib Hasan")

    def test_drafts_can_be_saved_resumed_updated_and_deleted(self):
        created = asyncio.run(
            create_legacy_entry_draft(
                LegacyEntryDraftPayload(
                    data={
                        "full_name": "Draft Customer",
                        "mobile": "01700000000",
                        "dealing_officer_name": "Sales One",
                    }
                ),
                self.db,
                self.cr,
            )
        )
        draft_id = created["data"]["id"]
        self.assertEqual(created["data"]["data"]["full_name"], "Draft Customer")
        self.assertEqual(created["data"]["owner_id"], self.cr.id)

        listed = asyncio.run(list_legacy_entry_drafts(self.db, self.cr))
        self.assertEqual([item["id"] for item in listed["data"]], [draft_id])

        updated = asyncio.run(
            update_legacy_entry_draft(
                draft_id,
                LegacyEntryDraftPayload(
                    data={"full_name": "Draft Customer Updated", "mobile": "01700000000"}
                ),
                self.db,
                self.cr,
            )
        )
        self.assertEqual(updated["data"]["data"]["full_name"], "Draft Customer Updated")

        fetched = asyncio.run(get_legacy_entry_draft(draft_id, self.db, self.cr))
        self.assertEqual(fetched["data"]["data"]["full_name"], "Draft Customer Updated")

        deleted = asyncio.run(delete_legacy_entry_draft(draft_id, self.db, self.cr))
        self.assertEqual(deleted["data"]["id"], draft_id)
        self.assertEqual(self.db.query(LegacyEntryDraft).count(), 0)

    def test_drafts_are_scoped_to_their_owner(self):
        other_cr = User(full_name="Other CR", role=UserRole.cr, mobile="1003")
        self.db.add(other_cr)
        self.db.commit()

        created = asyncio.run(
            create_legacy_entry_draft(
                LegacyEntryDraftPayload(data={"full_name": "Mine", "mobile": "01700000001"}),
                self.db,
                self.cr,
            )
        )
        draft_id = created["data"]["id"]

        other_list = asyncio.run(list_legacy_entry_drafts(self.db, other_cr))
        self.assertEqual(other_list["data"], [])
        with self.assertRaises(ForbiddenException):
            asyncio.run(get_legacy_entry_draft(draft_id, self.db, other_cr))
        with self.assertRaises(ForbiddenException):
            asyncio.run(delete_legacy_entry_draft(draft_id, self.db, other_cr))

        # Full admins can see and manage every draft.
        admin_list = asyncio.run(list_legacy_entry_drafts(self.db, self.admin))
        self.assertEqual([item["id"] for item in admin_list["data"]], [draft_id])

    def test_creating_a_draft_is_blocked_when_entry_is_disabled(self):
        AppSettingsService(self.db).set_bool(LEGACY_ENTRY_CR_KEY, False, self.admin)
        self.db.commit()

        with self.assertRaises(ForbiddenException):
            asyncio.run(
                create_legacy_entry_draft(
                    LegacyEntryDraftPayload(data={"full_name": "Blocked", "mobile": "01700000002"}),
                    self.db,
                    self.cr,
                )
            )
        self.assertEqual(self.db.query(LegacyEntryDraft).count(), 0)

    def test_dealing_officer_suggestions_include_sales_and_existing_names(self):
        from app.api.v1.endpoints.legacy_entry import list_dealing_officers

        sales_user = User(full_name="Sales Officer", role=UserRole.sales, mobile="1004")
        self.db.add(sales_user)
        self.db.commit()
        LegacyImportService(self.db).create_manual_entry(
            manual_payload(customer_id_number=None, dealing_officer_name="Legacy Officer").model_dump(),
            self.cr,
        )

        response = asyncio.run(list_dealing_officers(self.db, self.cr))
        self.assertIn("Sales Officer", response["data"])
        self.assertIn("Legacy Officer", response["data"])

    def test_dealing_officer_suggestions_show_employee_id_in_brackets(self):
        from app.api.v1.endpoints.legacy_entry import list_dealing_officers

        self.db.add_all([
            User(full_name="Md. Rakib Hasan", role=UserRole.sales, mobile="1005", employee_id="EMP-0012"),
            User(full_name="Former Seller", role=UserRole.sales, mobile="1006", employee_id="EMP-9", is_active=False),
        ])
        self.db.commit()
        # An older entry typed the same officer's plain name.
        LegacyImportService(self.db).create_manual_entry(
            manual_payload(customer_id_number=None, dealing_officer_name="Md. Rakib Hasan").model_dump(),
            self.cr,
        )

        names = asyncio.run(list_dealing_officers(self.db, self.cr))["data"]
        self.assertIn("Md. Rakib Hasan (EMP-0012)", names)
        self.assertNotIn("Md. Rakib Hasan", names)
        self.assertNotIn("Former Seller (EMP-9)", names)

    def test_endpoint_blocks_cr_when_admin_disables_entry(self):
        AppSettingsService(self.db).set_bool(LEGACY_ENTRY_CR_KEY, False, self.admin)
        self.db.commit()

        with self.assertRaises(ForbiddenException):
            asyncio.run(
                create_manual_legacy_entry(manual_payload(), self.db, self.cr)
            )
        self.assertEqual(self.db.query(Application).count(), 0)

    def test_endpoint_blocks_subadmin_even_if_old_setting_exists(self):
        # A stale former subadmin toggle must not grant access.
        AppSettingsService(self.db).set_bool("legacy_entry_subadmin_enabled", True, self.admin)
        self.db.commit()

        with self.assertRaises(ForbiddenException):
            asyncio.run(
                create_manual_legacy_entry(manual_payload(), self.db, self.subadmin)
            )
        self.assertEqual(self.db.query(Application).count(), 0)

    def test_endpoint_allows_admin_even_when_toggles_off(self):
        service = AppSettingsService(self.db)
        service.set_bool(LEGACY_ENTRY_CR_KEY, False, self.admin)
        self.db.commit()

        response = asyncio.run(
            create_manual_legacy_entry(manual_payload(), self.db, self.admin)
        )
        self.assertEqual(response["data"]["status"], "approved")
        self.assertEqual(self.db.query(Application).count(), 1)


if __name__ == "__main__":
    unittest.main()
