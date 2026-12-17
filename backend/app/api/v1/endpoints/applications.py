"""
Application routes for the Sunset Group Customer Application Platform.

Covers the full application lifecycle:
  - Application CRUD and submission
  - CR assignment and status transitions
  - Nested nominees, documents, and remarks sub-resources
"""

import logging
from datetime import date, datetime
from typing import Optional

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    UploadFile,
    status,
)
from sqlalchemy import func
from sqlalchemy.orm import Session, joinedload

from app.core.deps import get_current_active_user, get_db, require_roles
from app.core.responses import paginated_response, success_response
from app.models.application import Application
from app.models.user import User
from app.schemas.application import (
    ApplicationCreate,
    ApplicationArchiveRequest,
    ApplicationDetail,
    ApplicationRestoreRequest,
    ApplicationSubmitRequest,
    ApplicationUpdate,
    AssignCRRequest,
    EditRequestCreate,
    NewProjectApplicationCreate,
    NomineeCreate,
    NomineeUpdate,
    PaymentDetailCreate,
    Phase2ReviewRequest,
    Phase2Update,
    RemarkCreate,
    StatusUpdateRequest,
    ApplicationTrackStatus,
)
from app.schemas.document import DocumentVerifyRequest
from app.schemas.payment_transaction import (
    PaymentTransactionCreate,
    PaymentTransactionVerifyRequest,
    RestDueSplitRequest,
)
from app.services.application_service import ApplicationService
from app.services.money_receipt_service import MoneyReceiptService
from app.services.payment_transaction_service import PaymentTransactionService
from app.services.document_service import DocumentService

logger = logging.getLogger(__name__)

router = APIRouter()


# ---------------------------------------------------------------------------
# Public tracking route
# ---------------------------------------------------------------------------

@router.get(
    "/track/{reference_number}",
    status_code=status.HTTP_200_OK,
    summary="Track application status publicly by reference number",
)
async def track_application(
    reference_number: str,
    db: Session = Depends(get_db),
):
    """Allow anyone (even before logging in) to track application milestone progress by Reference No."""
    ref_clean = reference_number.strip().upper()
    app = (
        db.query(Application)
        .options(
            joinedload(Application.applicant_info),
            joinedload(Application.business),
            joinedload(Application.status_history),
            joinedload(Application.customer),
        )
        .filter(func.upper(Application.application_number) == ref_clean)
        .first()
    )
    if not app:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Application reference '{reference_number}' was not found. Please verify the reference number.",
        )

    # Mask customer phone (e.g. 017****1234)
    cust_phone = app.customer.mobile if app.customer else None
    masked_phone = None
    if cust_phone and len(cust_phone) >= 7:
        masked_phone = cust_phone[:3] + "****" + cust_phone[-4:]
    elif cust_phone:
        masked_phone = cust_phone[:2] + "***"

    history_list = []
    if app.status_history:
        for h in sorted(app.status_history, key=lambda x: x.created_at or datetime.min):
            history_list.append(
                {
                    "id": h.id,
                    "previous_status": h.previous_status.value if h.previous_status else None,
                    "new_status": h.new_status.value if h.new_status else str(h.new_status),
                    "changed_by_id": h.changed_by_id,
                    "reason": h.reason,
                    "created_at": h.created_at,
                }
            )

    track_data = ApplicationTrackStatus(
        id=app.id,
        application_number=app.application_number,
        business_id=app.business_id,
        business_name=app.business.name if app.business else "Sunset Group",
        business_code=app.business.code if app.business else "SG",
        status=app.application_status.value if hasattr(app.application_status, "value") else str(app.application_status),
        submission_date=app.application_date,
        applicant_name=app.applicant_info.full_name_en if app.applicant_info else None,
        customer_phone_masked=masked_phone,
        created_at=app.created_at,
        updated_at=app.updated_at,
        status_history=history_list,
    )
    return success_response(data=track_data, message="Application status retrieved successfully.")


# ---------------------------------------------------------------------------
# Core application routes
# ---------------------------------------------------------------------------

@router.post(
    "/",
    status_code=status.HTTP_201_CREATED,
    summary="Create a new application (customer or CR)",
)
@router.post(
    "/draft",
    status_code=status.HTTP_201_CREATED,
    summary="Create a draft application",
)
async def create_application(
    payload: ApplicationCreate,
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["customer", "cr", "admin"])),
):
    """
    Create a draft application for a business division.
    Customers create for themselves; CR/admin may specify or own it.
    """
    try:
        service = ApplicationService(db)
        customer_id = current_user.id
        result = await service.create_application(
            customer_id=customer_id,
            business_id=payload.business_id,
            data=payload,
        )
        app = await service.get_application(result.id, current_user)
        return success_response(
            data=ApplicationDetail.model_validate(app),
            message="Application created successfully.",
            status_code=status.HTTP_201_CREATED,
        )
    except Exception as exc:
        logger.error("Failed to create application: %s", exc, exc_info=True)
        raise


@router.get(
    "/",
    status_code=status.HTTP_200_OK,
    summary="List applications (filtered by role)",
)
async def list_applications(
    page: int = Query(1, ge=1),
    per_page: int = Query(20, ge=1, le=100),
    search: Optional[str] = Query(None),
    status_filter: Optional[str] = Query(None, alias="status"),
    business_id: Optional[str] = Query(None),
    payment_status: Optional[str] = Query(None),
    assigned_cr_id: Optional[int] = Query(None),
    assigned_only: bool = Query(False, description="Limit results to applications assigned to the current CR"),
    archived: bool = Query(False, description="Show archived applications (super admin only)"),
    db: Session = Depends(get_db),
    current_user=Depends(get_current_active_user),
):
    """
    Return a paginated list of applications.
    - Customers see only their own applications.
    - CR sees assigned applications.
    - Admin sees all applications.
    """
    try:
        service = ApplicationService(db)
        filters = {
            "search": search,
            "status": status_filter,
            "business_id": business_id,
            "payment_status": payment_status,
            "assigned_cr_id": assigned_cr_id,
            "assigned_only": assigned_only,
            "archived": archived,
        }
        result, total = await service.list_applications(
            user=current_user,
            filters=filters,
            page=page,
            per_page=per_page,
        )
        items_data = [ApplicationDetail.model_validate(app) for app in result]
        return paginated_response(
            items=items_data,
            total=total,
            page=page,
            per_page=per_page,
            message="Applications retrieved successfully.",
        )
    except Exception as exc:
        logger.error("Failed to list applications: %s", exc, exc_info=True)
        raise


@router.get(
    "/{application_id}",
    status_code=status.HTTP_200_OK,
    summary="Get application detail",
)
async def get_application(
    application_id: str,
    db: Session = Depends(get_db),
    current_user=Depends(get_current_active_user),
):
    """Retrieve full detail of a single application, including sub-models.
    Accepts integer application ID or reference number (e.g. SKH-2026-00001).
    """
    try:
        service = ApplicationService(db)
        target_id: int | str = int(application_id) if application_id.isdigit() else application_id
        app = await service.get_application(target_id, current_user)
        return success_response(data=ApplicationDetail.model_validate(app), message="Application retrieved successfully.")
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to retrieve application %s: %s", application_id, exc, exc_info=True)
        raise


@router.get(
    "/customer/{customer_id}/projects",
    status_code=status.HTTP_200_OK,
    summary="List a customer's existing projects (CR/admin)",
)
async def list_customer_projects(
    customer_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(["cr", "admin"])),
):
    """Return non-archived applications so CR can pick a new project safely."""
    try:
        service = ApplicationService(db)
        projects = await service.list_customer_projects(customer_id, current_user)
        return success_response(
            data=projects,
            message="Customer projects retrieved successfully.",
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(
            "Failed to list projects for customer %s: %s", customer_id, exc, exc_info=True
        )
        raise


@router.post(
    "/customer/{customer_id}/new-project",
    status_code=status.HTTP_201_CREATED,
    summary="Create a new project application for an existing customer (CR/admin)",
)
async def create_customer_new_project(
    customer_id: int,
    payload: NewProjectApplicationCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(["cr", "admin"])),
):
    """Create a draft for a new project while reusing the same customer record.

    The new application follows the normal lifecycle: submission, Accounts
    payment verification, then Subadmin/Admin approval.
    """
    try:
        service = ApplicationService(db)
        application, resumed = await service.create_followup_application(
            customer_id=customer_id,
            business_id=payload.business_id,
            package_type=payload.package_type,
            user=current_user,
        )
        app = await service.get_application(application.id, current_user)
        return success_response(
            data={
                "application": ApplicationDetail.model_validate(app),
                "resumed": resumed,
            },
            message=(
                "Existing draft resumed."
                if resumed
                else "New project application created."
            ),
            status_code=status.HTTP_201_CREATED,
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(
            "Failed to create follow-up application for customer %s: %s",
            customer_id,
            exc,
            exc_info=True,
        )
        raise


@router.patch(
    "/{application_id}",
    status_code=status.HTTP_200_OK,
    summary="Update application (draft or correction_required)",
)
@router.put(
    "/{application_id}",
    status_code=status.HTTP_200_OK,
    summary="Update application (draft or correction_required) - PUT",
)
@router.patch(
    "/draft/{application_id}",
    status_code=status.HTTP_200_OK,
    summary="Update application draft - PATCH",
)
@router.put(
    "/draft/{application_id}",
    status_code=status.HTTP_200_OK,
    summary="Update application draft - PUT",
)
async def update_application(
    application_id: int,
    payload: ApplicationUpdate,
    db: Session = Depends(get_db),
    current_user=Depends(get_current_active_user),
):
    """Update application fields."""
    try:
        service = ApplicationService(db)
        await service.update_application(application_id, payload, current_user)
        app = await service.get_application(application_id, current_user)
        return success_response(data=ApplicationDetail.model_validate(app), message="Application updated successfully.")
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to update application %s: %s", application_id, exc, exc_info=True)
        raise


@router.post(
    "/{application_id}/submit",
    status_code=status.HTTP_200_OK,
    summary="Submit application for review",
)
async def submit_application(
    application_id: int,
    body: Optional[ApplicationSubmitRequest] = None,
    db: Session = Depends(get_db),
    current_user=Depends(get_current_active_user),
):
    """Transition an application from DRAFT to SUBMITTED."""
    try:
        service = ApplicationService(db)
        declaration = body.declaration_accepted if body is not None else True
        result = await service.submit_application(
            application_id, current_user, declaration_accepted=declaration
        )
        return success_response(data=result, message="Application submitted successfully.")
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to submit application %s: %s", application_id, exc, exc_info=True)
        raise


# ---------------------------------------------------------------------------
# Phase 2 routes – Profession/Occupation, Nominees, Documents
# (completed by the CR officer at the Deed of Agreement; no Accounts step)
# ---------------------------------------------------------------------------

@router.patch(
    "/{application_id}/phase2",
    status_code=status.HTTP_200_OK,
    summary="Save Phase 2 details (CR / admin / subadmin)",
)
@router.put(
    "/{application_id}/phase2",
    status_code=status.HTTP_200_OK,
    summary="Save Phase 2 details via PUT",
)
async def update_phase2(
    application_id: int,
    payload: Phase2Update,
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["cr", "admin", "subadmin"])),
):
    """Update Phase 2 data (profession/occupation, nominees) at any time."""
    try:
        service = ApplicationService(db)
        await service.update_phase2(application_id, payload, current_user)
        app = await service.get_application(application_id, current_user)
        return success_response(
            data=ApplicationDetail.model_validate(app),
            message="Phase 2 details saved successfully.",
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to update Phase 2 for application %s: %s", application_id, exc, exc_info=True)
        raise


@router.post(
    "/{application_id}/phase2/submit",
    status_code=status.HTTP_200_OK,
    summary="Submit Phase 2 for Subadmin/Admin approval",
)
async def submit_phase2(
    application_id: int,
    body: Optional[ApplicationSubmitRequest] = None,
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["cr", "admin", "subadmin"])),
):
    """Submit Phase 2. Requires NID/Passport if it was not captured in Phase 1."""
    try:
        service = ApplicationService(db)
        declaration = body.declaration_accepted if body is not None else True
        await service.submit_phase2(
            application_id, current_user, declaration_accepted=declaration
        )
        app = await service.get_application(application_id, current_user)
        return success_response(
            data=ApplicationDetail.model_validate(app),
            message="Phase 2 submitted for approval.",
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to submit Phase 2 for application %s: %s", application_id, exc, exc_info=True)
        raise


@router.post(
    "/{application_id}/phase2/review",
    status_code=status.HTTP_200_OK,
    summary="Approve/reject Phase 2 (Subadmin/Admin)",
)
async def review_phase2(
    application_id: int,
    payload: Phase2ReviewRequest,
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["admin", "subadmin"])),
):
    """Review Phase 2. Actions: approve, reject, correction_required, under_review."""
    try:
        service = ApplicationService(db)
        await service.review_phase2(application_id, payload, current_user)
        app = await service.get_application(application_id, current_user)
        return success_response(
            data=ApplicationDetail.model_validate(app),
            message="Phase 2 review recorded successfully.",
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to review Phase 2 for application %s: %s", application_id, exc, exc_info=True)
        raise


@router.post(
    "/{application_id}/edit-requests",
    status_code=status.HTTP_201_CREATED,
    summary="Submit edit permission request for a submitted application (CR or Customer)",
)
async def request_edit_permission(
    application_id: int,
    payload: EditRequestCreate,
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["cr", "customer", "admin"])),
):
    """CR or Customer requests edit permission for a locked/submitted application."""
    try:
        service = ApplicationService(db)
        req = await service.create_edit_request(
            application_id=application_id,
            user=current_user,
            reason=payload.reason,
            requested_changes=payload.requested_changes,
        )
        return success_response(
            data={
                "id": req.id,
                "application_id": req.application_id,
                "reason": req.reason,
                "status": req.status.value if hasattr(req.status, "value") else str(req.status),
                "created_at": req.created_at.isoformat() if req.created_at else None,
            },
            message="Edit permission request submitted to Admin for approval.",
            status_code=status.HTTP_201_CREATED,
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to submit edit request: %s", exc, exc_info=True)
        raise


@router.get(
    "/{application_id}/edit-requests",
    status_code=status.HTTP_200_OK,
    summary="Get edit requests for an application",
)
async def get_application_edit_requests(
    application_id: str,
    db: Session = Depends(get_db),
    current_user=Depends(get_current_active_user),
):
    """Retrieve status of edit requests for an application."""
    from app.models.application import ApplicationEditRequest

    try:
        service = ApplicationService(db)
        target_id: int | str = int(application_id) if application_id.isdigit() else application_id
        app = await service.get_application(target_id, current_user)
        reqs = (
            db.query(ApplicationEditRequest)
            .filter(ApplicationEditRequest.application_id == app.id)
            .order_by(ApplicationEditRequest.id.desc())
            .all()
        )
        return success_response(
            data=[
                {
                    "id": r.id,
                    "application_id": r.application_id,
                    "reason": r.reason,
                    "status": r.status.value if hasattr(r.status, "value") else str(r.status),
                    "requester_role": r.requester_role,
                    "admin_notes": r.admin_notes,
                    "created_at": r.created_at.isoformat() if r.created_at else None,
                    "reviewed_at": r.reviewed_at.isoformat() if r.reviewed_at else None,
                }
                for r in reqs
            ],
            message="Edit requests retrieved successfully.",
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to retrieve edit requests: %s", exc, exc_info=True)
        raise



@router.post(
    "/{application_id}/assign",
    status_code=status.HTTP_200_OK,
    summary="Assign CR to application (admin only)",
)
async def assign_cr(
    application_id: int,
    payload: AssignCRRequest,
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["admin"])),
):
    """Assign a Customer Relations officer to the application. Admin role required."""
    try:
        service = ApplicationService(db)
        result = await service.assign_cr(
            application_id=application_id,
            cr_user_id=payload.cr_user_id,
            assigned_by=current_user,
        )
        return success_response(data=result, message="CR assigned successfully.")
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to assign CR to application %s: %s", application_id, exc, exc_info=True)
        raise


@router.post(
    "/{application_id}/status",
    status_code=status.HTTP_200_OK,
    summary="Update application status (CR / admin / accounts / subadmin)",
)
@router.patch(
    "/{application_id}/status",
    status_code=status.HTTP_200_OK,
    summary="Update application status via PATCH",
)
@router.put(
    "/{application_id}/status",
    status_code=status.HTTP_200_OK,
    summary="Update application status via PUT",
)
async def update_status(
    application_id: int,
    payload: StatusUpdateRequest,
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["cr", "admin", "subadmin", "accounts"])),
):
    """Transition the application's status per valid state machine transitions."""
    try:
        service = ApplicationService(db)
        result = await service.update_status(application_id, payload, current_user)
        return success_response(data=result, message="Application status updated successfully.")
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to update status for application %s: %s", application_id, exc, exc_info=True)
        raise


@router.post(
    "/{application_id}/archive",
    status_code=status.HTTP_200_OK,
    summary="Archive an application (Super Admin only)",
)
async def archive_application(
    application_id: int,
    payload: ApplicationArchiveRequest,
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["admin"])),
):
    """Soft-delete an application so it disappears from active dashboards but stays restorable."""
    try:
        service = ApplicationService(db)
        result = await service.archive_application(application_id, payload.reason, current_user)
        return success_response(
            data=ApplicationDetail.model_validate(result),
            message="Application archived. It can be restored at any time.",
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to archive application %s: %s", application_id, exc, exc_info=True)
        raise


@router.post(
    "/{application_id}/restore",
    status_code=status.HTTP_200_OK,
    summary="Restore an archived application (Super Admin only)",
)
async def restore_application(
    application_id: int,
    payload: ApplicationRestoreRequest,
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["admin"])),
):
    """Return an archived application to the active dashboards."""
    try:
        service = ApplicationService(db)
        result = await service.restore_application(application_id, payload.reason, current_user)
        return success_response(
            data=ApplicationDetail.model_validate(result),
            message="Application restored to active dashboards.",
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to restore application %s: %s", application_id, exc, exc_info=True)
        raise


@router.get(
    "/{application_id}/history",
    status_code=status.HTTP_200_OK,
    summary="Get application status history",
)
async def get_application_history(
    application_id: int,
    db: Session = Depends(get_db),
    current_user=Depends(get_current_active_user),
):
    """Return the full status-change history for an application."""
    try:
        service = ApplicationService(db)
        result = await service.get_history(application_id, current_user)
        return success_response(data=result, message="Status history retrieved successfully.")
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to retrieve history for application %s: %s", application_id, exc, exc_info=True)
        raise


# ---------------------------------------------------------------------------
# Nominees sub-resource
# ---------------------------------------------------------------------------

@router.post(
    "/{application_id}/nominees",
    status_code=status.HTTP_201_CREATED,
    summary="Add nominee to application",
)
async def add_nominee(
    application_id: int,
    payload: NomineeCreate,
    db: Session = Depends(get_db),
    current_user=Depends(get_current_active_user),
):
    """Add a nominee (maximum 2 allowed) to an application."""
    try:
        service = ApplicationService(db)
        result = await service.add_nominee(application_id, payload, current_user)
        return success_response(
            data=result,
            message="Nominee added successfully.",
            status_code=status.HTTP_201_CREATED,
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to add nominee to application %s: %s", application_id, exc, exc_info=True)
        raise


@router.patch(
    "/{application_id}/nominees/{nominee_id}",
    status_code=status.HTTP_200_OK,
    summary="Update nominee",
)
async def update_nominee(
    application_id: int,
    nominee_id: int,
    payload: NomineeUpdate,
    db: Session = Depends(get_db),
    current_user=Depends(get_current_active_user),
):
    """Update nominee details."""
    try:
        service = ApplicationService(db)
        result = await service.update_nominee(application_id, nominee_id, payload, current_user)
        return success_response(data=result, message="Nominee updated successfully.")
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to update nominee %s on application %s: %s", nominee_id, application_id, exc, exc_info=True)
        raise


@router.delete(
    "/{application_id}/nominees/{nominee_id}",
    status_code=status.HTTP_200_OK,
    summary="Remove nominee",
)
async def delete_nominee(
    application_id: int,
    nominee_id: int,
    db: Session = Depends(get_db),
    current_user=Depends(get_current_active_user),
):
    """Remove a nominee from an application."""
    try:
        service = ApplicationService(db)
        await service.delete_nominee(application_id, nominee_id, current_user)
        return success_response(message="Nominee deleted successfully.")
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to delete nominee %s from application %s: %s", nominee_id, application_id, exc, exc_info=True)
        raise


# ---------------------------------------------------------------------------
# Documents sub-resource
# ---------------------------------------------------------------------------

@router.post(
    "/{application_id}/documents",
    status_code=status.HTTP_201_CREATED,
    summary="Upload a document for an application",
)
async def upload_document(
    application_id: int,
    document_type: str = Form(..., description="Document type (applicant_photo, nid_front, etc.)"),
    file: UploadFile = File(..., description="File to upload"),
    historical: bool = Form(
        False,
        description="Money receipt of a manually entered previous application: stored as already verified, no Accounts review.",
    ),
    db: Session = Depends(get_db),
    current_user=Depends(get_current_active_user),
):
    """Upload a document to S3 storage and associate it with the application."""
    try:
        doc_service = DocumentService(db)
        result = await doc_service.upload_document(
            application_id=application_id,
            file=file,
            document_type=document_type,
            user=current_user,
            historical=historical,
        )
        return success_response(
            data=result,
            message="Document uploaded successfully.",
            status_code=status.HTTP_201_CREATED,
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to upload document for application %s: %s", application_id, exc, exc_info=True)
        raise


@router.get(
    "/{application_id}/documents",
    status_code=status.HTTP_200_OK,
    summary="List all documents for an application",
)
async def list_documents(
    application_id: str,
    db: Session = Depends(get_db),
    current_user=Depends(get_current_active_user),
):
    """List all documents for an application with fresh secure signed URLs."""
    try:
        doc_service = DocumentService(db)
        result = await doc_service.list_documents(application_id, current_user)
        return success_response(data=result, message="Documents retrieved successfully.")
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to list documents for application %s: %s", application_id, exc, exc_info=True)
        raise


@router.delete(
    "/{application_id}/documents/{document_id}",
    status_code=status.HTTP_200_OK,
    summary="Delete a document",
)
async def delete_document(
    application_id: int,
    document_id: int,
    db: Session = Depends(get_db),
    current_user=Depends(get_current_active_user),
):
    """Delete a document from S3 storage and database."""
    try:
        doc_service = DocumentService(db)
        await doc_service.delete_document(document_id, current_user)
        return success_response(message="Document deleted successfully.")
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to delete document %s: %s", document_id, exc, exc_info=True)
        raise


@router.post(
    "/{application_id}/documents/{document_id}/verify",
    status_code=status.HTTP_200_OK,
    summary="Verify or reject a document (CR / admin / accounts)",
)
@router.patch(
    "/{application_id}/documents/{document_id}/verify",
    status_code=status.HTTP_200_OK,
    summary="Verify document via PATCH",
)
@router.put(
    "/{application_id}/documents/{document_id}/verify",
    status_code=status.HTTP_200_OK,
    summary="Verify document via PUT",
)
async def verify_document(
    application_id: int,
    document_id: int,
    payload: DocumentVerifyRequest,
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["cr", "admin", "accounts"])),
):
    """Mark a document as verified or rejected."""
    try:
        doc_service = DocumentService(db)
        result = await doc_service.verify_document(document_id, payload, current_user)
        return success_response(data=result, message="Document verification updated.")
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to verify document %s: %s", document_id, exc, exc_info=True)
        raise


# ---------------------------------------------------------------------------
# Remarks sub-resource
# ---------------------------------------------------------------------------

@router.post(
    "/{application_id}/remarks",
    status_code=status.HTTP_201_CREATED,
    summary="Add a remark to an application",
)
async def add_remark(
    application_id: int,
    payload: RemarkCreate,
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["cr", "admin", "customer"])),
):
    """Add a remark (internal or customer-visible) to the application."""
    try:
        # Customers can only add customer_visible remarks
        visibility = payload.visibility
        if current_user.role == "customer":
            visibility = "customer_visible"

        service = ApplicationService(db)
        result = await service.add_remark(
            application_id=application_id,
            remark_text=payload.remark,
            visibility=visibility,
            user=current_user,
        )
        return success_response(
            data=result,
            message="Remark added successfully.",
            status_code=status.HTTP_201_CREATED,
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to add remark to application %s: %s", application_id, exc, exc_info=True)
        raise


@router.get(
    "/{application_id}/remarks",
    status_code=status.HTTP_200_OK,
    summary="Get remarks for an application",
)
async def get_remarks(
    application_id: int,
    db: Session = Depends(get_db),
    current_user=Depends(get_current_active_user),
):
    """
    Retrieve remarks. Customers see customer_visible remarks;
    CR and Admin see all remarks.
    """
    try:
        service = ApplicationService(db)
        result = await service.list_remarks(application_id, current_user)
        return success_response(data=result, message="Remarks retrieved successfully.")
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to retrieve remarks for application %s: %s", application_id, exc, exc_info=True)
        raise


# ---------------------------------------------------------------------------
# Payment Transactions & Ledger Routes
# ---------------------------------------------------------------------------

@router.get(
    "/payments/queue",
    status_code=status.HTTP_200_OK,
    summary="Get all payment transactions queue (Accounts / Admin)",
)
async def get_payment_queue(
    status_filter: Optional[str] = Query(None, alias="status"),
    limit: int = Query(100, ge=1, le=500),
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["accounts", "admin", "subadmin"])),
):
    """
    Retrieve all payment transactions across applications for Accounts clearance.
    """
    try:
        service = PaymentTransactionService(db)
        txs = service.list_all_transactions(status=status_filter, limit=limit)
        return success_response(data=txs, message="Payment queue retrieved successfully.")
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to retrieve payment queue: %s", exc, exc_info=True)
        raise


@router.get(
    "/payments/register",
    status_code=status.HTTP_200_OK,
    summary="Payments for the Accounts desk with filters and totals",
)
async def get_payment_register(
    status_filter: str = Query("pending_verification", alias="status"),
    search: Optional[str] = Query(None),
    business_id: Optional[int] = Query(None),
    date_from: Optional[date] = Query(None),
    date_to: Optional[date] = Query(None),
    limit: int = Query(300, ge=1, le=2000),
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["accounts", "admin", "subadmin"])),
):
    data = PaymentTransactionService(db).payment_register(
        status=status_filter,
        search=search,
        business_id=business_id,
        date_from=date_from,
        date_to=date_to,
        limit=limit,
    )
    return success_response(data=data, message="Payments retrieved.")


@router.get(
    "/{application_id}/payments",
    status_code=status.HTTP_200_OK,
    summary="Get payment ledger summary and history for an application",
)
async def get_payment_ledger(
    application_id: int,
    db: Session = Depends(get_db),
    current_user=Depends(get_current_active_user),
):
    """
    Get full payment ledger, total paid, remaining dues, and all recorded transactions.
    """
    try:
        service = PaymentTransactionService(db)
        ledger = service.get_ledger(application_id, current_user)
        return success_response(data=ledger, message="Payment ledger retrieved successfully.")
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to get payment ledger for application %s: %s", application_id, exc, exc_info=True)
        raise


@router.post(
    "/{application_id}/payments",
    status_code=status.HTTP_201_CREATED,
    summary="Record a payment / installment transaction (CR / Sales / Admin)",
)
async def record_payment(
    application_id: int,
    category: str = Form("installment"),
    installment_number: Optional[int] = Form(None),
    amount: float = Form(...),
    payment_method: str = Form("bank_transfer"),
    bank_name: Optional[str] = Form(None),
    branch_name: Optional[str] = Form(None),
    transaction_reference: Optional[str] = Form(None),
    company_bank_account: Optional[str] = Form(None),
    payment_date: Optional[str] = Form(None),
    notes: Optional[str] = Form(None),
    receipt_file: Optional[UploadFile] = File(None),
    receipt_files: Optional[list[UploadFile]] = File(None),
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["cr", "sales", "admin", "subadmin"])),
):
    """
    Record payment or installment entry, with optional receipt attachment.
    """
    try:
        from datetime import date as dt_date
        p_date = dt_date.today()
        if payment_date and payment_date.strip():
            try:
                p_date = datetime.strptime(payment_date.strip()[:10], "%Y-%m-%d").date()
            except Exception:
                p_date = dt_date.today()

        data = PaymentTransactionCreate(
            category=category,
            installment_number=installment_number,
            amount=amount,
            payment_method=payment_method,
            bank_name=bank_name,
            branch_name=branch_name,
            transaction_reference=transaction_reference,
            company_bank_account=company_bank_account,
            payment_date=p_date,
            notes=notes,
        )

        service = PaymentTransactionService(db)
        tx = await service.record_payment(
            application_id=application_id,
            data=data,
            user=current_user,
            receipt_file=receipt_file,
            receipt_files=receipt_files,
        )
        return success_response(
            data=tx,
            message="Payment recorded successfully and queued for Accounts verification.",
            status_code=status.HTTP_201_CREATED,
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to record payment for application %s: %s", application_id, exc, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to record payment: {str(exc)}",
        )


@router.post(
    "/{application_id}/payments/{transaction_id}/verify",
    status_code=status.HTTP_200_OK,
    summary="Verify or reject a payment transaction (Accounts / Admin)",
)
async def verify_payment(
    application_id: int,
    transaction_id: int,
    payload: PaymentTransactionVerifyRequest,
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["accounts", "admin", "subadmin"])),
):
    """
    Accounts department verifies or rejects an individual payment transaction.
    """
    try:
        service = PaymentTransactionService(db)
        tx = service.verify_transaction(
            application_id=application_id,
            transaction_id=transaction_id,
            action=payload.action,
            user=current_user,
            rejection_reason=payload.rejection_reason,
            notes=payload.notes,
        )
        action_msg = "approved and cleared" if payload.action.lower() == "verify" else "rejected"
        return success_response(
            data=tx,
            message=f"Payment transaction {transaction_id} {action_msg}.",
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to verify payment transaction %s for application %s: %s", transaction_id, application_id, exc, exc_info=True)
        raise


@router.get(
    "/{application_id}/payments/{transaction_id}/receipt",
    status_code=status.HTTP_200_OK,
    summary="Official money receipt for a verified payment",
)
async def get_money_receipt(
    application_id: int,
    transaction_id: int,
    db: Session = Depends(get_db),
    current_user=Depends(get_current_active_user),
):
    """Receipt data for one verified payment. Customers see only their own."""
    data = MoneyReceiptService(db).get(application_id, transaction_id, current_user)
    return success_response(data=data, message="Money receipt retrieved.")


@router.post("/{application_id}/payment-schedule/split-rest-due", summary="Split outstanding Rest Due into dated payments")
async def split_rest_due(
    application_id: int,
    payload: RestDueSplitRequest,
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["cr", "admin", "subadmin"])),
):
    app = await ApplicationService(db).get_application(application_id, current_user)
    PaymentTransactionService(db).split_rest_due(app, payload, current_user)
    return success_response(message="Rest Due payment dates saved.")


@router.patch(
    "/{application_id}/payment-schedule",
    status_code=status.HTTP_200_OK,
    summary="Update payment schedule dates and amounts (CR / Admin)",
)
async def update_payment_schedule(
    application_id: int,
    payload: PaymentDetailCreate,
    db: Session = Depends(get_db),
    current_user=Depends(require_roles(["cr", "admin", "subadmin"])),
):
    """
    Allow CR Officers and Administrators to update booking EMI / installment dates & amounts
    directly from the review panel, logging all before/after changes for Admin audit.
    """
    try:
        service = ApplicationService(db)
        app = await service.update_payment_schedule(application_id, payload, current_user)
        return success_response(
            data=ApplicationDetail.model_validate(app).model_dump(mode="json"),
            message="Payment schedule updated and logged for Admin audit.",
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to update payment schedule for application %s: %s", application_id, exc, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to update payment schedule: {str(exc)}",
        )
