from __future__ import annotations

from datetime import datetime
from typing import Any, List, Optional
from pydantic import BaseModel, Field, model_validator


# ---------------------------------------------------------------------------
# Schemas for External Lead Webhook (matching user payload)
# ---------------------------------------------------------------------------

class ExternalLeadOwner(BaseModel):
    id: Optional[Any] = None
    name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    employee_id: Optional[str] = None
    designation: Optional[str] = None


class ExternalLeadOnboardedBy(BaseModel):
    id: Optional[Any] = None
    name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    employee_id: Optional[str] = None


class ExternalLeadCallHistoryItem(BaseModel):
    to_status: Optional[str] = None
    called_at: Optional[str] = None
    caller_name: Optional[str] = None
    notes: Optional[str] = None


class ExternalLeadData(BaseModel):
    id: Optional[Any] = None
    name: str = Field(..., description="Customer / Lead full name")
    phone: str = Field(..., description="Bangladeshi mobile number e.g. 01720420331")
    email: Optional[str] = None
    status: Optional[str] = None
    source: Optional[str] = None
    lead_date: Optional[str] = None
    last_called_at: Optional[str] = None
    total_calls_count: Optional[int] = 0
    notes: Optional[str] = None
    owner: Optional[ExternalLeadOwner] = None
    onboarded_by: Optional[ExternalLeadOnboardedBy] = None
    onboarded_at: Optional[str] = None
    call_history: Optional[List[ExternalLeadCallHistoryItem]] = None


class ExternalDeedRequestInfo(BaseModel):
    requested_at: Optional[str] = None
    requested_by: Optional[ExternalLeadOwner] = None
    note: Optional[str] = None


DEED_REQUESTED_EVENT = "lead.deed_requested"


class ExternalLeadWebhookPayload(BaseModel):
    event: Optional[str] = "lead.onboarded"
    timestamp: Optional[str] = None
    lead: ExternalLeadData
    # Only sent with event "lead.deed_requested".
    deed_request: Optional[ExternalDeedRequestInfo] = None

    @model_validator(mode="before")
    @classmethod
    def wrap_flat_lead(cls, data: Any) -> Any:
        if isinstance(data, dict):
            if "lead" not in data and ("phone" in data or "name" in data):
                return {
                    "event": data.get("event", "lead.onboarded"),
                    "timestamp": data.get("timestamp"),
                    "lead": data,
                }
        return data


class ExternalLeadWebhookResponse(BaseModel):
    success: bool
    message: str
    incoming_lead_id: Optional[int] = None
    deed_request_id: Optional[int] = None
    is_duplicate: bool = False


# ---------------------------------------------------------------------------
# Schemas for CR Dashboard Lead Management & Activation
# ---------------------------------------------------------------------------

class IncomingLeadListItem(BaseModel):
    id: int
    external_lead_id: Optional[str] = None
    event_type: Optional[str] = None
    name: str
    phone: str
    email: Optional[str] = None
    status_raw: Optional[str] = None
    source: Optional[str] = None
    lead_date: Optional[str] = None
    last_called_at: Optional[str] = None
    total_calls_count: int = 0
    notes: Optional[str] = None
    owner_info: Optional[dict] = None
    onboarded_by_info: Optional[dict] = None
    external_onboarded_at: Optional[str] = None
    call_history: Optional[list] = None
    activation_status: str
    activated_by_id: Optional[int] = None
    activated_by_name: Optional[str] = None
    activated_at: Optional[datetime] = None
    customer_user_id: Optional[int] = None
    customer_id_number: Optional[str] = None
    application_id: Optional[int] = None
    application_status: Optional[str] = None
    created_at: datetime
    updated_at: datetime

    class Config:
        from_attributes = True


class IncomingLeadListResponse(BaseModel):
    items: List[IncomingLeadListItem]
    total: int


class ActivateLeadRequest(BaseModel):
    lead_id: int
    business_id: Optional[int] = None
    temp_password: Optional[str] = "Sunset@123"
    send_sms: Optional[bool] = True
    custom_notes: Optional[str] = None


class ActivateLeadResponse(BaseModel):
    success: bool
    message: str
    lead_id: int
    customer_id: int
    customer_name: str
    phone_number: str
    temp_password: str
    application_id: int
    reference_number: str
    sms_sent: bool = False


class BulkDeleteLeadsRequest(BaseModel):
    lead_ids: List[int]


class ActivateAndSubmitLeadRequest(BaseModel):
    lead_id: int
    business_id: int
    temp_password: Optional[str] = "Sunset@123"
    division_name: Optional[str] = None
    division_name_custom: Optional[str] = None
    applicant_info: dict[str, Any] = {}
    ownership_detail: dict[str, Any] = {}
    payment_detail: dict[str, Any] = {}
    bank_detail: Optional[dict[str, Any]] = None
    nominees: List[dict[str, Any]] = []
    declaration_accepted: bool = True

