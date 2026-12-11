"""How many application-form fields are filled in (all fields, not only the required ones).

Rules, so CRs are compared fairly:
  * NID and passport count as one field (a person usually has only one).
  * Values the system fills by itself are not counted: nationality (defaults to
    "Bangladeshi"), amount in words, schedules and dues.
  * Only the first nominee counts; extra nominees are optional.
  * An amount counts only when it is more than 0.
"""
from __future__ import annotations

from decimal import Decimal
from typing import Any, Callable

from app.models.application import Application


def _has(value: Any) -> bool:
    if value is None:
        return False
    if isinstance(value, str):
        return bool(value.strip())
    return True


def _amount(value: Any) -> bool:
    try:
        return value is not None and Decimal(str(value)) > 0
    except Exception:
        return False


def _first_nominee(app: Application):
    nominees = sorted(app.nominees or [], key=lambda n: n.nominee_number or 0)
    return nominees[0] if nominees else None


def _info(attr: str) -> Callable[[Application], bool]:
    return lambda app: bool(app.applicant_info) and _has(getattr(app.applicant_info, attr))


def _nominee(attr: str) -> Callable[[Application], bool]:
    return lambda app: (n := _first_nominee(app)) is not None and _has(getattr(n, attr))


def _bank(attr: str) -> Callable[[Application], bool]:
    return lambda app: bool(app.bank_detail) and _has(getattr(app.bank_detail, attr))


def _own(attr: str, money: bool = False) -> Callable[[Application], bool]:
    check = _amount if money else _has
    return lambda app: bool(app.ownership_detail) and check(getattr(app.ownership_detail, attr))


def _pay(attr: str, money: bool = False) -> Callable[[Application], bool]:
    check = _amount if money else _has
    return lambda app: bool(app.payment_detail) and check(getattr(app.payment_detail, attr))


def _app(attr: str) -> Callable[[Application], bool]:
    return lambda app: _has(getattr(app, attr))


FORM_FIELDS: list[tuple[str, Callable[[Application], bool]]] = [
    # Applicant
    ("Name (English)", _info("full_name_en")),
    ("Name (Bangla)", _info("full_name_bn")),
    ("Father's name", _info("father_name")),
    ("Mother's name", _info("mother_name")),
    ("Spouse name", _info("spouse_name")),
    ("Mobile", _info("mobile_number")),
    ("Phone", _info("phone_number")),
    ("Cell", _info("cell_number")),
    ("Email", _info("personal_email")),
    ("Date of birth", _info("date_of_birth")),
    ("Religion", _info("religion")),
    ("NID / Passport", lambda app: bool(app.applicant_info) and (
        _has(app.applicant_info.nid_number) or _has(app.applicant_info.passport_number))),
    ("TIN", _info("tin_number")),
    ("Profession", _info("profession")),
    ("Occupation", _info("occupation")),
    ("Company", _info("company_name")),
    ("Designation", _info("designation")),
    ("Office address", _info("office_address")),
    ("Present address", _info("present_address")),
    ("Permanent address", _info("permanent_address")),
    # Nominee (first)
    ("Nominee name", _nominee("name")),
    ("Nominee relation", _nominee("relationship")),
    ("Nominee father/husband", _nominee("father_or_husband_name")),
    ("Nominee mobile", _nominee("cell_number")),
    ("Nominee NID", _nominee("nid_or_passport")),
    ("Nominee date of birth", _nominee("date_of_birth")),
    # Bank
    ("Account name", _bank("account_name")),
    ("Account number", _bank("account_number")),
    ("Bank name", _bank("bank_name")),
    ("Branch", _bank("branch")),
    # Ownership
    ("Package", _own("package")),
    ("Number of ownership", _own("number_of_ownership", money=True)),
    ("Price per ownership", _own("price_per_ownership", money=True)),
    ("Discount", _own("discount", money=True)),
    ("Total price", _own("total_price", money=True)),
    # Payment terms
    ("Token money", _pay("token_money", money=True)),
    ("Booking money", _pay("booking_money", money=True)),
    ("Booking date", _pay("booking_money_date")),
    ("Booking EMI count", _pay("booking_installment_count", money=True)),
    ("Booking EMI amount", _pay("booking_installment_amount", money=True)),
    ("Installment type", _pay("installment_type")),
    ("Number of installments", _pay("number_of_installments")),
    ("Installment amount", _pay("installment_amount", money=True)),
    ("First installment date", _pay("installment_starting_date")),
    # Other
    ("Application date", _app("application_date")),
    ("Lead source", _app("lead_source")),
    ("Dealing officer", _app("dealing_officer_name")),
    ("Division", _app("division_name")),
]

FORM_FIELD_TOTAL = len(FORM_FIELDS)


def form_completeness(app: Application) -> tuple[int, list[str]]:
    """(number of filled fields, labels of the empty ones)."""
    missing = [label for label, filled in FORM_FIELDS if not filled(app)]
    return FORM_FIELD_TOTAL - len(missing), missing
