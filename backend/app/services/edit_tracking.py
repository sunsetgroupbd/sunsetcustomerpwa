"""Compact field-level change tracking for application edits.

Only a fixed list of important fields is compared, values are shortened, and
the result is stored inside the audit entry that an edit already writes, so
tracking adds no extra rows. Payment terms are not tracked here: they already
have their own ``payment_schedule_updated`` audit entry.

Stored shape (in ``AuditLog.metadata``)::

    {"changes": [[label, old, new], ...], "edit_request_id": 12}
"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy.orm import Session

from app.models.application import (
    ApplicantInfo,
    Application,
    ApplicationEditRequest,
    BankDetail,
    EditRequestStatus,
    Nominee,
    OwnershipDetail,
)
from app.models.business import Business

MAX_VALUE_LENGTH = 80
MAX_CHANGES = 40

APPLICANT_FIELDS: dict[str, str] = {
    "full_name_en": "Applicant name (English)",
    "full_name_bn": "Applicant name (Bangla)",
    "father_name": "Father's name",
    "mother_name": "Mother's name",
    "spouse_name": "Spouse name",
    "mobile_number": "Mobile",
    "personal_email": "Email",
    "date_of_birth": "Date of birth",
    "nid_number": "NID / Passport no.",
    "passport_number": "Passport no.",
    "nationality": "Nationality",
    "religion": "Religion",
    "present_address": "Present address",
    "permanent_address": "Permanent address",
    "profession": "Profession",
    "occupation": "Occupation",
}
OWNERSHIP_FIELDS: dict[str, str] = {
    "package": "Package",
    "number_of_ownership": "Number of ownership",
    "price_per_ownership": "Price per ownership",
    "discount": "Discount",
    "total_price": "Total price",
}
BANK_FIELDS: dict[str, str] = {
    "bank_name": "Bank name",
    "account_number": "Bank account no.",
}
NOMINEE_FIELDS: dict[str, str] = {
    "name": "name",
    "relationship": "relationship",
    "nid_or_passport": "NID / Passport no.",
    "cell_number": "mobile",
    "date_of_birth": "date of birth",
}


def _text(value: Any) -> str:
    """Comparable, short text for one stored value ('' when empty)."""
    if value is None:
        return ""
    if hasattr(value, "value"):  # enums
        value = value.value
    if isinstance(value, Decimal):
        value = format(value.normalize(), "f")
    elif isinstance(value, float):
        value = format(Decimal(str(value)).normalize(), "f")
    elif isinstance(value, (date, datetime)):
        value = value.isoformat()[:10]
    text = " ".join(str(value).split())
    if len(text) > MAX_VALUE_LENGTH:
        text = text[: MAX_VALUE_LENGTH - 1] + "…"
    return text


def snapshot(db: Session, app: Application) -> dict[str, str]:
    """Flat ``{label: value}`` view of the tracked fields of one application.

    Call ``db.flush()`` first when taking the "after" snapshot so rows added in
    the same request are visible.
    """
    values: dict[str, str] = {}

    business = db.get(Business, app.business_id) if app.business_id else None
    values["Project"] = _text(business.code if business else None)
    values["Division / form type"] = _text(app.division_name)
    values["Custom division"] = _text(app.division_name_custom)
    values["Dealing officer (Sales)"] = _text(getattr(app, "dealing_officer_name", None))

    sections: list[tuple[Any, dict[str, str]]] = [
        (db.query(ApplicantInfo).filter(ApplicantInfo.application_id == app.id).first(), APPLICANT_FIELDS),
        (db.query(OwnershipDetail).filter(OwnershipDetail.application_id == app.id).first(), OWNERSHIP_FIELDS),
        (db.query(BankDetail).filter(BankDetail.application_id == app.id).first(), BANK_FIELDS),
    ]
    for row, fields in sections:
        for attr, label in fields.items():
            values[label] = _text(getattr(row, attr, None) if row is not None else None)

    nominees = (
        db.query(Nominee)
        .filter(Nominee.application_id == app.id)
        .order_by(Nominee.nominee_number)
        .all()
    )
    for nominee in nominees:
        for attr, label in NOMINEE_FIELDS.items():
            values[f"Nominee {nominee.nominee_number} {label}"] = _text(getattr(nominee, attr, None))
    return values


def diff(before: dict[str, str], after: dict[str, str]) -> list[list[str]]:
    """``[[label, old, new], ...]`` for the tracked fields that changed."""
    changes: list[list[str]] = []
    for label in list(dict.fromkeys([*before, *after])):
        old, new = before.get(label, ""), after.get(label, "")
        if old != new:
            changes.append([label, old, new])
        if len(changes) >= MAX_CHANGES:
            break
    return changes


def active_edit_request_id(db: Session, app: Application) -> int | None:
    """The approved edit request that currently unlocks this application, if any."""
    if not app.is_edit_unlocked:
        return None
    request = (
        db.query(ApplicationEditRequest.id)
        .filter(
            ApplicationEditRequest.application_id == app.id,
            ApplicationEditRequest.status == EditRequestStatus.APPROVED,
        )
        .order_by(ApplicationEditRequest.reviewed_at.desc(), ApplicationEditRequest.id.desc())
        .first()
    )
    return request[0] if request else None


def edit_metadata(db: Session, app: Application, before: dict[str, str]) -> dict[str, Any]:
    """Audit metadata for an edit: changed fields plus the unlocking request."""
    db.flush()
    metadata: dict[str, Any] = {}
    changes = diff(before, snapshot(db, app))
    if changes:
        metadata["changes"] = changes
    request_id = active_edit_request_id(db, app)
    if request_id:
        metadata["edit_request_id"] = request_id
    return metadata
