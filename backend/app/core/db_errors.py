"""Short, readable messages for database errors.

A unique-constraint or bad-value error from the database would otherwise reach
the user as a bare server error. Postgres names the column as
``Key (mobile)=(...)``; SQLite as ``UNIQUE constraint failed: users.mobile``.
"""

from __future__ import annotations

import re

from sqlalchemy.exc import DataError, IntegrityError

_DUPLICATE_MESSAGES: dict[str, str] = {
    "mobile": "This phone number already belongs to another customer.",
    "customer_id_number": "This customer ID is already in use.",
    "email": "This email is already used by another account.",
    "username": "This username is already taken.",
    "application_number": "This application ID already exists. Please try again.",
    "receipt_number": "This receipt number already exists. Please try again.",
    "file_key": "This file was already uploaded. Please try again.",
    "code": "This code is already in use.",
}

_PG_KEY = re.compile(r"Key \(([^)]+)\)=")
_SQLITE_KEY = re.compile(r"UNIQUE constraint failed: ([\w.]+)")


def _duplicate_column(text: str) -> str | None:
    match = _PG_KEY.search(text) or _SQLITE_KEY.search(text)
    if not match:
        return None
    # Composite keys name several columns; the last one is the telling one.
    return match.group(1).split(",")[-1].split(".")[-1].strip()


def describe_db_error(exc: Exception) -> tuple[int, str, str]:
    """Return (status code, error code, short message) for a database error."""
    text = str(getattr(exc, "orig", None) or exc)
    if isinstance(exc, IntegrityError):
        lowered = text.lower()
        if "unique" in lowered or "duplicate key" in lowered:
            column = _duplicate_column(text)
            message = _DUPLICATE_MESSAGES.get(
                column or "", "This record already exists. Please check for duplicate values."
            )
            return 409, "DUPLICATE_ENTRY", message
        if "not null" in lowered or "null value" in lowered:
            return 400, "MISSING_VALUE", "A required value is missing. Please check the form."
        return 400, "INVALID_REFERENCE", "Some linked data is missing or invalid. Please check the form."
    if isinstance(exc, DataError):
        return 400, "INVALID_VALUE", "A value is too long or not valid. Please check the form."
    return 500, "INTERNAL_ERROR", "Could not save. Please try again."
