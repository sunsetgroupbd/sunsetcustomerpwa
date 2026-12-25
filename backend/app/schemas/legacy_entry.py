"""Schemas for manually entering a single previous (legacy) application."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field


class LegacyScheduleRow(BaseModel):
    """One booking EMI / installment row as the CR checked or edited it."""

    date: date
    amount: Decimal = Field(gt=0, max_digits=12, decimal_places=2)
    row_type: Literal["installment", "rest_due"] = "installment"


class LegacyManualEntryRequest(BaseModel):
    """One legacy application entered by an admin, CR officer or subadmin.

    The service maps these values onto the same row shape used by the Excel/CSV
    import, so schedules, payments and Phase 2 fields behave identically.
    """

    # Customer / application
    full_name: str = Field(min_length=1, max_length=255)
    full_name_bn: Optional[str] = Field(default=None, max_length=255)
    mobile: str = Field(min_length=6, max_length=20)
    email: Optional[str] = None
    customer_id_number: Optional[str] = None
    ref_id: Optional[str] = Field(default=None, max_length=37)
    business_code: Optional[str] = None
    division_name: Optional[str] = None
    # Free-text division when ``division_name`` is "Others".
    division_name_custom: Optional[str] = Field(default=None, max_length=150)
    package_type: Optional[str] = None
    number_of_ownership: int = Field(default=1, ge=1)
    total_price: Decimal = Field(gt=0, max_digits=12, decimal_places=2)
    # Package price at the time of the original application (prices changed over the years).
    price_per_ownership: Optional[Decimal] = Field(default=None, ge=0, max_digits=12, decimal_places=2)
    discount_amount: Decimal = Field(default=Decimal("0"), ge=0, max_digits=12, decimal_places=2)
    application_date: Optional[date] = None
    application_status: Optional[str] = None
    phase2_status: Optional[str] = None
    lead_source: Optional[str] = None
    dealing_officer_name: Optional[str] = Field(default=None, max_length=255)
    # Saved as an internal remark on the created application.
    remarks: Optional[str] = Field(default=None, max_length=5000)

    # Applicant details (Phase 1 + Phase 2)
    father_name: Optional[str] = None
    mother_name: Optional[str] = None
    spouse_name: Optional[str] = None
    date_of_birth: Optional[date] = None
    nationality: Optional[str] = None
    religion: Optional[str] = None
    nid_number: Optional[str] = None
    passport_number: Optional[str] = None
    tin_number: Optional[str] = None
    present_address: Optional[str] = None
    permanent_address: Optional[str] = None
    phone_number: Optional[str] = None
    cell_number: Optional[str] = None
    company_name: Optional[str] = None
    designation: Optional[str] = None
    profession: Optional[str] = None
    occupation: Optional[str] = None
    office_address: Optional[str] = None

    # Bank details
    bank_name: Optional[str] = None
    branch: Optional[str] = None
    account_name: Optional[str] = None
    account_number: Optional[str] = None

    # Booking schedule
    token_money: Decimal = Field(default=Decimal("0"), ge=0, max_digits=12, decimal_places=2)
    booking_money: Decimal = Field(default=Decimal("0"), ge=0, max_digits=12, decimal_places=2)
    booking_date: Optional[date] = None
    booking_installment_count: int = Field(default=1, ge=1)
    booking_installment_amount: Optional[Decimal] = Field(default=None, ge=0)
    booking_rest_due_date: Optional[date] = None

    # Installment schedule
    installment_type: Optional[str] = None
    number_of_installments: int = Field(default=0, ge=0)
    installment_amount: Optional[Decimal] = Field(default=None, ge=0)
    installment_start_date: Optional[date] = None
    installment_rest_due_date: Optional[date] = None

    # Rows shown on the form. When sent they are saved as they are (amounts and
    # dates may differ per row); when left out the rows are generated.
    booking_schedule: Optional[list[LegacyScheduleRow]] = Field(default=None, max_length=240)
    installment_schedule: Optional[list[LegacyScheduleRow]] = Field(default=None, max_length=240)

    # Money already collected
    already_paid_amount: Optional[Decimal] = Field(default=None, ge=0)
    dues_amount: Optional[Decimal] = Field(default=None, ge=0)

    # Nominee
    nominee_name: Optional[str] = None
    nominee_relationship: Optional[str] = None
    nominee_father_or_husband_name: Optional[str] = None
    nominee_mobile: Optional[str] = None
    nominee_nid: Optional[str] = None
    nominee_date_of_birth: Optional[date] = None

    # Set by the UI after the user reviews manually-entered warnings.
    confirm_warnings: bool = False


class LegacyEntrySettingsUpdate(BaseModel):
    cr_enabled: Optional[bool] = None


class LegacyEntryDraftPayload(BaseModel):
    """In-progress manual entry. Only the text field values are stored.

    Files cannot be kept in JSON, so attachments are chosen when the CR
    finally saves the real application.
    """

    data: dict[str, Any] = Field(default_factory=dict)

    model_config = ConfigDict(extra="ignore")


class LegacyEntryDraftResponse(BaseModel):
    id: int
    owner_id: int
    owner_name: Optional[str] = None
    data: dict[str, Any]
    created_at: datetime
    updated_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)
