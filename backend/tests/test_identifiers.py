"""Application and customer identifier patterns."""

import asyncio
import unittest
from datetime import date

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.db.base import Base
from app.models.application import Application, ApplicationStatus
from app.models.business import Business
from app.models.user import User, UserRole
from app.schemas.application import (
    ApplicationCreate,
    ApplicationUpdate,
    OwnershipDetailCreate,
)
from app.services.application_service import ApplicationService
from app.services.identifier_service import (
    build_application_number,
    build_customer_id_number,
    build_legacy_customer_id_number,
    next_application_number,
    next_customer_id_number,
    package_code,
)


class IdentifierPatternTest(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.db = Session(engine, autoflush=False)
        self.addCleanup(self.db.close)

        self.business = Business(name="Sun Care", code="SCH")
        self.customer = User(full_name="Customer", role=UserRole.customer, mobile="01798760872")
        self.db.add_all([self.business, self.customer])
        self.db.commit()

    def test_package_first_letter(self):
        self.assertEqual(package_code("Bronze"), "B")
        self.assertEqual(package_code("Silver"), "S")
        self.assertEqual(package_code("Gold"), "G")
        self.assertEqual(package_code("Platinum"), "P")
        self.assertEqual(package_code(None), "X")
        self.assertEqual(package_code("Custom Plan"), "C")

    def test_application_number_format(self):
        first = next_application_number(self.db, "SCH", "Silver", date(2026, 8, 15))
        self.assertEqual(first, "SCH-0826-S-00001")

        self.db.add(
            Application(
                application_number=first,
                customer_id=self.customer.id,
                business_id=self.business.id,
                application_status=ApplicationStatus.DRAFT,
                declaration_accepted=False,
            )
        )
        self.db.commit()

        second = next_application_number(self.db, "SCH", "Silver", date(2026, 8, 20))
        self.assertEqual(second, "SCH-0826-S-00002")

        gold = next_application_number(self.db, "SCH", "Gold", date(2026, 8, 20))
        self.assertEqual(gold, "SCH-0826-G-00001")

        next_month = next_application_number(self.db, "SCH", "Silver", date(2026, 9, 1))
        self.assertEqual(next_month, "SCH-0926-S-00001")

        unknown_package = next_application_number(self.db, "SCH", None, date(2026, 8, 20))
        self.assertEqual(unknown_package, "SCH-0826-X-00001")

    def test_build_application_number_is_pure(self):
        self.assertEqual(
            build_application_number("DFI", "Gold", date(2026, 1, 5), 7),
            "DFI-0126-G-00007",
        )

    def test_customer_number_format_and_sequence(self):
        first = next_customer_id_number(
            self.db, "01798760872", date(1990, 8, 15)
        )
        self.assertEqual(first, "SG-0872-1508-0001")

        self.customer.customer_id_number = first
        self.db.commit()

        second = next_customer_id_number(
            self.db, "01798760872", date(1990, 8, 15)
        )
        self.assertEqual(second, "SG-0872-1508-0002")

        no_dob = next_customer_id_number(self.db, "01798760872", None)
        self.assertEqual(no_dob, "SG-0872-0000-0001")

        no_phone = next_customer_id_number(self.db, None, date(1990, 8, 15))
        self.assertEqual(no_phone, "SG-0000-1508-0001")

    def test_build_customer_number_is_pure(self):
        self.assertEqual(
            build_customer_id_number("01712345678", date(1995, 12, 3), 4),
            "SG-5678-0312-0004",
        )

    def test_previous_customer_number_uses_reference_id(self):
        self.assertEqual(
            build_legacy_customer_id_number("01798760872", date(1990, 8, 15), "0042"),
            "SG-0872-1508-0042",
        )
        self.assertEqual(
            build_legacy_customer_id_number("01798760872", None, " ref 9 "),
            "SG-0872-0000-REF9",
        )

    def test_draft_renumbered_when_package_becomes_known(self):
        admin = User(full_name="Admin", role=UserRole.admin, mobile="01700000001")
        self.db.add(admin)
        self.db.commit()

        service = ApplicationService(self.db)
        draft = asyncio.run(
            service.create_application(
                self.customer.id,
                self.business.id,
                ApplicationCreate(business_id=self.business.id),
            )
        )
        month = f"{draft.application_date.month:02d}{draft.application_date.year % 100:02d}"
        self.assertEqual(draft.application_number, f"SCH-{month}-X-00001")

        updated = asyncio.run(
            service.update_application(
                draft.id,
                ApplicationUpdate(
                    ownership_detail=OwnershipDetailCreate(package_type="Silver")
                ),
                admin,
            )
        )
        self.assertEqual(updated.application_number, f"SCH-{month}-S-00001")

        second = asyncio.run(
            service.create_application(
                self.customer.id,
                self.business.id,
                ApplicationCreate(
                    business_id=self.business.id,
                    ownership_detail=OwnershipDetailCreate(package_type="Silver"),
                ),
            )
        )
        self.assertEqual(second.application_number, f"SCH-{month}-S-00002")


if __name__ == "__main__":
    unittest.main()
