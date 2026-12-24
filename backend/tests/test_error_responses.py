"""Database errors and server crashes reach the browser as short, readable messages."""

import unittest

from fastapi import APIRouter
from fastapi.testclient import TestClient
from sqlalchemy import Column, Integer, String, create_engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, declarative_base

from app.core.db_errors import describe_db_error
from main import create_app

_Base = declarative_base()


class _Person(_Base):
    __tablename__ = "people"
    id = Column(Integer, primary_key=True)
    mobile = Column(String, unique=True)


def _sqlite_duplicate_mobile() -> IntegrityError:
    engine = create_engine("sqlite://")
    _Base.metadata.create_all(engine)
    with Session(engine) as db:
        db.add_all([_Person(mobile="017"), _Person(mobile="017")])
        try:
            db.commit()
        except IntegrityError as exc:
            return exc
    raise AssertionError("expected a duplicate error")


class DbErrorMessageTest(unittest.TestCase):
    def test_sqlite_duplicate_names_the_field(self):
        status, code, message = describe_db_error(_sqlite_duplicate_mobile())
        self.assertEqual((status, code), (409, "DUPLICATE_ENTRY"))
        self.assertEqual(message, "This phone number already belongs to another customer.")

    def test_postgres_duplicate_names_the_field(self):
        orig = Exception(
            'duplicate key value violates unique constraint "ix_users_customer_id_number"\n'
            "DETAIL:  Key (customer_id_number)=(SG-0872-1508-0042) already exists."
        )
        exc = IntegrityError("INSERT ...", {}, orig)
        self.assertEqual(describe_db_error(exc)[2], "This customer ID is already in use.")

    def test_unknown_duplicate_gets_a_general_message(self):
        exc = IntegrityError("INSERT ...", {}, Exception("UNIQUE constraint failed: things.other"))
        self.assertEqual(
            describe_db_error(exc)[2],
            "This record already exists. Please check for duplicate values.",
        )


class ErrorResponseTest(unittest.TestCase):
    def setUp(self):
        app = create_app()
        router = APIRouter()

        @router.post("/__test/duplicate")
        def duplicate():
            raise _sqlite_duplicate_mobile()

        @router.post("/__test/crash")
        def crash():
            raise RuntimeError("boom")

        app.include_router(router)
        self.client = TestClient(app, raise_server_exceptions=False)
        self.origin = {"Origin": "http://localhost:3000"}

    def test_duplicate_returns_short_message_with_cors(self):
        res = self.client.post("/__test/duplicate", headers=self.origin)
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.json()["message"], "This phone number already belongs to another customer.")
        self.assertEqual(res.headers.get("access-control-allow-origin"), "http://localhost:3000")

    def test_crash_keeps_cors_headers_so_the_browser_can_read_it(self):
        res = self.client.post("/__test/crash", headers=self.origin)
        self.assertEqual(res.status_code, 500)
        self.assertEqual(res.json()["message"], "Something went wrong on the server. Please try again.")
        self.assertEqual(res.headers.get("access-control-allow-origin"), "http://localhost:3000")

    def test_crash_does_not_allow_an_unknown_origin(self):
        res = self.client.post("/__test/crash", headers={"Origin": "https://evil.example"})
        self.assertIsNone(res.headers.get("access-control-allow-origin"))


if __name__ == "__main__":
    unittest.main()
