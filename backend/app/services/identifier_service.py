"""Shared generators for application and customer identifiers.

Application ID: ``PROJECT-MMYY-PKG-00001``
    e.g. ``SCH-0826-S-00001`` = Suncare, August 2026, Silver, first Silver
    application for that project/month.

Customer ID: ``SG-LAST4PHONE-DDMM-0001``
    e.g. ``SG-0872-1508-0001`` = mobile ending 0872, born on the 15th of
    August. The prefix is always ``SG`` because one customer may hold several
    projects.

Previous-application customer ID: ``SG-LAST4PHONE-DDMM-REF``
    e.g. ``SG-0872-1508-0042`` where ``0042`` is the CR-entered Ownership ID No.
    (stored as ``ref_id`` in the API and import files).

Both serials are computed per prefix and then checked for uniqueness, so the
same prefix always produces the next free number.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any

from sqlalchemy.orm import Session

from app.models.application import Application
from app.models.user import User

UNKNOWN_PACKAGE_CODE = "X"
DEFAULT_PROJECT_CODE = "SG"
CUSTOMER_ID_PREFIX = "SG"

PACKAGE_CODES: dict[str, str] = {
    "bronze": "B",
    "silver": "S",
    "gold": "G",
    "platinum": "P",
    "diamond": "D",
}


def _project_code(business_code: str | None) -> str:
    cleaned = "".join(ch for ch in str(business_code or "") if ch.isalnum())
    return cleaned.upper() or DEFAULT_PROJECT_CODE


def package_code(package: str | None) -> str:
    """Return the single-letter package code used in application numbers."""
    if not package:
        return UNKNOWN_PACKAGE_CODE
    cleaned = str(package).strip().lower()
    if cleaned in PACKAGE_CODES:
        return PACKAGE_CODES[cleaned]
    letters = "".join(ch for ch in cleaned if ch.isalpha())
    return letters[0].upper() if letters else UNKNOWN_PACKAGE_CODE


def _digits(value: Any) -> str:
    return "".join(ch for ch in str(value or "") if ch.isdigit())


def _as_date(value: date | datetime | None) -> date:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    return date.today()


def _month_year(application_date: date | datetime | None) -> str:
    day = _as_date(application_date)
    return f"{day.month:02d}{day.year % 100:02d}"


def _birth_day_month(value: date | datetime | None) -> str:
    if not value:
        return "0000"
    day = _as_date(value)
    return f"{day.day:02d}{day.month:02d}"


def build_application_number(
    business_code: str | None,
    package: str | None,
    application_date: date | datetime | None,
    serial: int,
) -> str:
    prefix = (
        f"{_project_code(business_code)}-"
        f"{_month_year(application_date)}-"
        f"{package_code(package)}-"
    )
    return f"{prefix}{max(serial, 0):05d}"


def next_application_number(
    db: Session,
    business_code: str | None,
    package: str | None,
    application_date: date | datetime | None = None,
) -> str:
    """Return the next free application number for the project/month/package."""
    prefix = (
        f"{_project_code(business_code)}-"
        f"{_month_year(application_date)}-"
        f"{package_code(package)}-"
    )
    existing = (
        db.query(Application.application_number)
        .filter(Application.application_number.like(f"{prefix}%"))
        .all()
    )
    max_seq = 0
    for (number,) in existing:
        try:
            seq = int(str(number).rsplit("-", 1)[-1])
        except (TypeError, ValueError):
            continue
        if seq > max_seq:
            max_seq = seq

    seq = max_seq + 1
    candidate = f"{prefix}{seq:05d}"
    while db.query(Application.id).filter(Application.application_number == candidate).first():
        seq += 1
        candidate = f"{prefix}{seq:05d}"
    return candidate


def _customer_id_prefix(mobile: Any, date_of_birth: date | datetime | None) -> str:
    """Customer IDs are person-level, so they never carry a project code."""
    return (
        f"{CUSTOMER_ID_PREFIX}-"
        f"{_digits(mobile)[-4:] or '0000'}-"
        f"{_birth_day_month(date_of_birth)}-"
    )


def build_customer_id_number(
    mobile: Any,
    date_of_birth: date | datetime | None,
    serial: int,
) -> str:
    prefix = _customer_id_prefix(mobile, date_of_birth)
    return f"{prefix}{max(serial, 0):04d}"


def next_customer_id_number(
    db: Session,
    mobile: Any,
    date_of_birth: date | datetime | None = None,
) -> str:
    """Return the next free auto customer ID for the phone/birthday prefix."""
    prefix = _customer_id_prefix(mobile, date_of_birth)
    existing = (
        db.query(User.customer_id_number)
        .filter(User.customer_id_number.like(f"{prefix}%"))
        .all()
    )
    max_seq = 0
    for (number,) in existing:
        try:
            seq = int(str(number).removeprefix(prefix))
        except (TypeError, ValueError):
            continue
        if seq > max_seq:
            max_seq = seq

    seq = max_seq + 1
    candidate = f"{prefix}{seq:04d}"
    while db.query(User.id).filter(User.customer_id_number == candidate).first():
        seq += 1
        candidate = f"{prefix}{seq:04d}"
    return candidate


def clean_customer_ref(ref_id: Any) -> str:
    """Normalise the reference used as the last segment of a previous customer ID."""
    return "".join(
        ch for ch in str(ref_id or "").strip().upper()
        if ch.isascii() and (ch.isalnum() or ch in "-_")
    )


def build_legacy_customer_id_number(
    mobile: Any,
    date_of_birth: date | datetime | None,
    ref_id: Any,
) -> str:
    """Build a previous-application customer ID: ``SG-PHONE4-DDMM-REF``."""
    ref = clean_customer_ref(ref_id)
    if not any(ch.isalnum() for ch in ref):
        raise ValueError("Ownership ID No. is required to create the customer ID.")
    prefix = _customer_id_prefix(mobile, date_of_birth)
    if len(prefix) + len(ref) > 50:
        raise ValueError("Ownership ID No. must be 37 characters or fewer.")
    return f"{prefix}{ref}"
