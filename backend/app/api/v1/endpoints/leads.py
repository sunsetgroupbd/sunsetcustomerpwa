from __future__ import annotations

import logging
from typing import Optional

from fastapi import APIRouter, Depends, Header, Query, status
from sqlalchemy.orm import Session

from app.core.deps import get_current_active_user, get_db
from app.core.config import get_settings
from app.core.exceptions import ForbiddenException, UnauthorizedException
from app.models.user import User, UserRole
from app.schemas.incoming_lead import (
    ActivateAndSubmitLeadRequest,
    ActivateLeadRequest,
    ActivateLeadResponse,
    BulkDeleteLeadsRequest,
    DEED_REQUESTED_EVENT,
    ExternalLeadWebhookPayload,
    ExternalLeadWebhookResponse,
    IncomingLeadListItem,
    IncomingLeadListResponse,
)
from app.services.deed_request_service import DeedRequestService
from app.services.incoming_lead_service import IncomingLeadService

logger = logging.getLogger(__name__)

router = APIRouter()


# ---------------------------------------------------------------------------
# 1. External Webhook Receiver Endpoint (Secret API Key / Bearer Token Protected)
# ---------------------------------------------------------------------------
@router.post(
    "/webhook",
    response_model=ExternalLeadWebhookResponse,
    status_code=status.HTTP_200_OK,
    summary="Receive onboarded leads and deed requests from the sales dashboard",
    description=(
        "Accepts POST payload from external web app when a sales person onboards a lead. "
        "Authenticates via Authorization: Bearer <key> or X-API-Key: <key>."
    ),
)
async def receive_external_lead_webhook(
    payload: ExternalLeadWebhookPayload,
    authorization: Optional[str] = Header(None, alias="Authorization"),
    x_api_key: Optional[str] = Header(None, alias="X-API-Key"),
    db: Session = Depends(get_db),
):
    settings = get_settings()
    configured_key = settings.external_lead_api_key

    # Validate secret if configured
    if configured_key:
        token = None
        if x_api_key:
            token = x_api_key.strip()
        elif authorization:
            parts = authorization.strip().split()
            if len(parts) == 2 and parts[0].lower() == "bearer":
                token = parts[1]
            else:
                token = authorization.strip()

        if not token or token != configured_key:
            logger.warning("Unauthorized external lead webhook attempt with invalid key/token.")
            raise UnauthorizedException(detail="Invalid or missing API Secret Key / Bearer Token.")

    # One URL for every sales-dashboard event; a deed request must never be
    # taken for a new onboarded lead.
    if (payload.event or "").strip().lower() == DEED_REQUESTED_EVENT:
        return DeedRequestService(db).receive(payload)

    service = IncomingLeadService(db)
    return await service.process_incoming_webhook(payload)


# ---------------------------------------------------------------------------
# 2. List Incoming Leads (Accessible by CR, Admin, Subadmin, and Sales)
# ---------------------------------------------------------------------------
@router.get(
    "/",
    response_model=IncomingLeadListResponse,
    summary="List incoming external leads for CR dashboard or Sales Executive",
)
def list_incoming_leads(
    status: Optional[str] = Query(None, description="pending, activated, or rejected"),
    search: Optional[str] = Query(None, description="Search by name, phone, or external ID"),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=200),
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    if current_user.role not in (UserRole.cr, UserRole.admin, UserRole.subadmin, UserRole.sales):
        raise ForbiddenException(detail="You do not have access to incoming leads.")

    offset = (page - 1) * limit
    service = IncomingLeadService(db)

    # For sales person, filter specifically by their identity (employee_id, email, phone)
    sales_filter = current_user if current_user.role == UserRole.sales else None

    items, total = service.list_incoming_leads(
        status=status,
        search=search,
        limit=limit,
        offset=offset,
        sales_user=sales_filter,
    )
    return IncomingLeadListResponse(items=items, total=total)


# ---------------------------------------------------------------------------
# 3. CR Action: Activate Lead & Create Customer Credential / Application
# ---------------------------------------------------------------------------
@router.post(
    "/activate",
    response_model=ActivateLeadResponse,
    status_code=status.HTTP_200_OK,
    summary="Activate incoming lead into an official customer account & application",
)
async def activate_incoming_lead(
    req: ActivateLeadRequest,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    if current_user.role not in (UserRole.cr, UserRole.admin, UserRole.subadmin):
        raise ForbiddenException(detail="Only CR officers and Administrators can activate leads.")

    service = IncomingLeadService(db)
    return await service.activate_lead(req, current_user)


@router.post(
    "/activate-and-submit",
    response_model=ActivateLeadResponse,
    status_code=status.HTTP_200_OK,
    summary="Activate lead, create customer account/credentials, and submit full application",
)
async def activate_and_submit_incoming_lead(
    req: ActivateAndSubmitLeadRequest,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    if current_user.role not in (UserRole.cr, UserRole.admin, UserRole.subadmin):
        raise ForbiddenException(detail="Only CR officers and Administrators can activate leads.")

    service = IncomingLeadService(db)
    return await service.activate_and_submit_lead(req, current_user)


@router.get(
    "/{lead_id}",
    response_model=IncomingLeadListItem,
    status_code=status.HTTP_200_OK,
    summary="Get a single incoming lead by ID",
)
def get_incoming_lead(
    lead_id: int,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    if current_user.role not in (UserRole.cr, UserRole.admin, UserRole.subadmin, UserRole.sales):
        raise ForbiddenException(detail="You do not have access to incoming leads.")
    service = IncomingLeadService(db)
    return service.get_incoming_lead(lead_id)


# ---------------------------------------------------------------------------
# 4. Bulk Delete Incoming Leads (Placed before single delete to avoid clash)
# ---------------------------------------------------------------------------
@router.post(
    "/bulk-delete",
    status_code=status.HTTP_200_OK,
    summary="Bulk delete incoming leads",
)
def bulk_delete_incoming_leads(
    req: BulkDeleteLeadsRequest,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    if current_user.role != UserRole.admin:
        raise ForbiddenException(detail="Only Super Administrators can delete leads.")
    service = IncomingLeadService(db)
    return service.bulk_delete_incoming_leads(req.lead_ids, current_user)


# ---------------------------------------------------------------------------
# 5. Delete Single Incoming Lead
# ---------------------------------------------------------------------------
@router.delete(
    "/{lead_id}",
    status_code=status.HTTP_200_OK,
    summary="Delete a single incoming lead",
)
def delete_incoming_lead(
    lead_id: int,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    if current_user.role != UserRole.admin:
        raise ForbiddenException(detail="Only Super Administrators can delete leads.")
    service = IncomingLeadService(db)
    return service.delete_incoming_lead(lead_id, current_user)

