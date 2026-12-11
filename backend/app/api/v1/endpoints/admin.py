"""
Admin endpoints – dashboard analytics, user management, and audit log inspection.
"""

import logging
from datetime import date
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File, Form, status
from fastapi.responses import Response
from sqlalchemy import or_
from sqlalchemy.orm import Session, joinedload

from app.core.config import get_settings
from app.core.deps import get_db, require_roles
from app.core.responses import paginated_response, success_response
from app.core.security import get_password_hash
from app.models.audit import AuditLog
from app.models.user import User
from app.models.application import (
    Application,
    ApplicationEditRequest,
    EditRequestStatus,
    ApplicationStatus,
    ApplicantInfo,
)
from app.schemas.admin import BulkDeleteUsersRequest, UserCreate, UserUpdate
from app.schemas.application import EditRequestReview
from app.services.audit_service import AuditService
from app.services.cr_report_service import CrReportService
from app.services.dashboard_service import DashboardService
from app.services.sales_team_service import import_sales_team_csv

logger = logging.getLogger(__name__)

router = APIRouter(dependencies=[Depends(require_roles(["admin", "subadmin"]))])


# ---------------------------------------------------------------------------
# Dashboard Analytics
# ---------------------------------------------------------------------------

@router.get(
    "/dashboard",
    status_code=status.HTTP_200_OK,
    summary="Get aggregated dashboard metrics",
)
@router.get(
    "/stats",
    status_code=status.HTTP_200_OK,
    summary="Get aggregated dashboard metrics (alias)",
)
async def get_dashboard_stats(
    db: Session = Depends(get_db),
):
    """Return aggregated live business metrics from PostgreSQL."""
    try:
        service = DashboardService(db)
        stats = service.get_stats()
        return success_response(data=stats, message="Dashboard metrics retrieved.")
    except Exception as exc:
        logger.error("Failed to retrieve dashboard stats: %s", exc, exc_info=True)
        raise


@router.get(
    "/dashboard/cr-performance",
    status_code=status.HTTP_200_OK,
    summary="Get CR team performance metrics",
)
async def get_cr_performance(
    db: Session = Depends(get_db),
):
    """Return application throughput and status counts per CR team member."""
    try:
        service = DashboardService(db)
        data = service.get_cr_performance()
        return success_response(data=data, message="CR performance metrics retrieved.")
    except Exception as exc:
        logger.error("Failed to retrieve CR performance: %s", exc, exc_info=True)
        raise


@router.get(
    "/cr-report",
    status_code=status.HTTP_200_OK,
    summary="CR performance for a date range (counts, sale value, verified collection)",
)
async def get_cr_report(
    date_from: Optional[date] = Query(None, description="First day, Bangladesh date (YYYY-MM-DD)"),
    date_to: Optional[date] = Query(None, description="Last day, inclusive (YYYY-MM-DD)"),
    date_basis: str = Query("entry", description="entry = when entered in the system; application = date on the form"),
    business_id: Optional[int] = Query(None, description="Only this project"),
    db: Session = Depends(get_db),
):
    data = CrReportService(db).summary(date_from, date_to, date_basis, business_id)
    return success_response(data=data, message="CR report retrieved.")


@router.get(
    "/cr-report/{cr_id}/applications",
    status_code=status.HTTP_200_OK,
    summary="Applications of one CR in a date range (cr_id 0 = admin / not assigned)",
)
async def get_cr_report_applications(
    cr_id: int,
    date_from: Optional[date] = Query(None),
    date_to: Optional[date] = Query(None),
    date_basis: str = Query("entry"),
    business_id: Optional[int] = Query(None),
    db: Session = Depends(get_db),
):
    data = CrReportService(db).applications(cr_id, date_from, date_to, date_basis, business_id)
    return success_response(data=data, message="CR applications retrieved.")


@router.get(
    "/dashboard/documents",
    status_code=status.HTTP_200_OK,
    summary="Get document verification breakdown",
)
async def get_document_stats(
    db: Session = Depends(get_db),
):
    """Return count of verified, pending, and rejected documents."""
    try:
        service = DashboardService(db)
        data = service.get_document_verification_stats()
        return success_response(data=data, message="Document verification metrics retrieved.")
    except Exception as exc:
        logger.error("Failed to retrieve document metrics: %s", exc, exc_info=True)
        raise


# ---------------------------------------------------------------------------
# User Management
# ---------------------------------------------------------------------------

@router.get(
    "/users",
    status_code=status.HTTP_200_OK,
    summary="List all users",
)
async def list_users(
    page: int = Query(1, ge=1),
    per_page: int = Query(500, ge=1, le=5000),
    role: Optional[str] = Query(None, description="Filter by role (admin, cr, customer)"),
    search: Optional[str] = Query(None, description="Search by name, mobile, email"),
    db: Session = Depends(get_db),
):
    """Return paginated list of all system users with filtering."""
    try:
        query = db.query(User)
        if role:
            query = query.filter(User.role == role.lower())
        if search:
            s = f"%{search}%"
            query = query.filter(
                or_(User.full_name.ilike(s), User.mobile.ilike(s), User.email.ilike(s))
            )

        total = query.count()
        users = (
            query.order_by(User.id.asc())
            .offset((page - 1) * per_page)
            .limit(per_page)
            .all()
        )
        user_list = [
            {
                "id": str(u.id),
                "full_name": u.full_name,
                "mobile": u.mobile,
                "phone_number": u.mobile,
                "email": u.email,
                "username": u.username,
                "employee_id": u.employee_id,
                "customer_id_number": u.customer_id_number,
                "designation": u.designation,
                "custom_role_name": u.custom_role_name,
                "role": u.role.value if hasattr(u.role, "value") else str(u.role),
                "is_active": u.is_active,
                "is_verified": u.is_verified,
                "created_at": u.created_at.isoformat() if u.created_at else None,
            }
            for u in users
        ]
        return paginated_response(
            items=user_list,
            total=total,
            page=page,
            per_page=per_page,
            message="Users retrieved successfully.",
        )
    except Exception as exc:
        logger.error("Failed to list users: %s", exc, exc_info=True)
        raise


@router.post(
    "/users",
    status_code=status.HTTP_201_CREATED,
    summary="Create a user (Admin, CR, or Customer)",
)
async def create_user(
    payload: UserCreate,
    db: Session = Depends(get_db),
    admin_user: User = Depends(require_roles(["admin", "subadmin"])),
):
    """Create a new user account with specified role and active status."""
    from app.core.exceptions import ConflictError, ForbiddenException

    current_role = admin_user.role.value if hasattr(admin_user.role, "value") else str(admin_user.role)
    if current_role == "subadmin" and payload.role.lower() in ["admin", "subadmin"]:
        raise ForbiddenException("Subadmins cannot create administrator or subadmin accounts.")

    # Check mobile uniqueness
    if db.query(User).filter(User.mobile == payload.mobile).first():
        raise ConflictError(f"Mobile number {payload.mobile} is already registered.")

    # Check email uniqueness if provided
    if payload.email and db.query(User).filter(User.email == payload.email).first():
        raise ConflictError(f"Email {payload.email} is already registered.")

    user = User(
        full_name=payload.full_name,
        mobile=payload.mobile,
        email=payload.email,
        username=payload.username,
        employee_id=payload.employee_id,
        designation=payload.designation,
        custom_role_name=payload.custom_role_name,
        password_hash=get_password_hash(payload.password),
        role=payload.role.lower(),
        is_active=True,
        is_verified=True,
    )
    db.add(user)
    db.flush()

    if user.role == "customer":
        from app.models.customer import CustomerProfile
        profile = CustomerProfile(user_id=user.id)
        db.add(profile)

    db.commit()
    db.refresh(user)

    audit = AuditService(db)
    audit.log(
        user_id=admin_user.id,
        action="admin.user_created",
        entity_type="user",
        entity_id=str(user.id),
        metadata={"created_role": user.role, "mobile": user.mobile},
    )
    db.commit()

    return success_response(
        data=user,
        message="User created successfully.",
        status_code=status.HTTP_201_CREATED,
    )


@router.get(
    "/users/{user_id}",
    status_code=status.HTTP_200_OK,
    summary="Get user by ID",
)
async def get_user(
    user_id: int,
    db: Session = Depends(get_db),
):
    """Get single user profile."""
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")
    return success_response(data=user, message="User retrieved successfully.")


@router.patch(
    "/users/{user_id}",
    status_code=status.HTTP_200_OK,
    summary="Update user",
)
async def update_user(
    user_id: int,
    payload: UserUpdate,
    db: Session = Depends(get_db),
    admin_user: User = Depends(require_roles(["admin", "subadmin"])),
):
    """Update user properties (role, active state, name, email)."""
    from app.core.exceptions import ForbiddenException

    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")

    current_role = admin_user.role.value if hasattr(admin_user.role, "value") else str(admin_user.role)
    target_role = user.role.value if hasattr(user.role, "value") else str(user.role)
    if current_role == "subadmin":
        if target_role in ["admin", "subadmin"]:
            raise ForbiddenException("Subadmins cannot modify administrator accounts.")
        if payload.role and payload.role.lower() in ["admin", "subadmin"]:
            raise ForbiddenException("Subadmins cannot assign administrator roles.")

    for k, v in payload.model_dump(exclude_unset=True).items():
        if k == "password":
            if v and str(v).strip():
                from app.core.security import get_password_hash
                from datetime import datetime, timezone
                user.password_hash = get_password_hash(str(v).strip())
                user.password_changed_at = datetime.now(timezone.utc)
        elif k == "email":
            clean_email = v.strip().lower() if isinstance(v, str) and v.strip() else None
            if clean_email:
                dup = db.query(User).filter(User.email == clean_email, User.id != user.id).first()
                if dup:
                    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Email is already in use by another account.")
            user.email = clean_email
        elif k == "mobile":
            clean_mobile = v.strip() if isinstance(v, str) and v.strip() else None
            if clean_mobile:
                dup = db.query(User).filter(User.mobile == clean_mobile, User.id != user.id).first()
                if dup:
                    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Mobile number is already in use by another account.")
                user.mobile = clean_mobile
        else:
            setattr(user, k, v)

    db.commit()
    db.refresh(user)

    audit = AuditService(db)
    audit.log(
        user_id=admin_user.id,
        action="admin.user_updated",
        entity_type="user",
        entity_id=str(user.id),
    )
    db.commit()

    return success_response(data=user, message="User updated successfully.")


def _execute_user_purge(db: Session, user: User, admin_user: User) -> dict:
    user_id = user.id
    deleted_mobile = user.mobile
    deleted_role = user.role.value if hasattr(user.role, "value") else str(user.role)
    deleted_name = user.full_name

    from app.models.application import (
        Application,
        ApplicantInfo,
        BankDetail,
        OwnershipDetail,
        PaymentDetail,
        Nominee,
        ApplicationRemark,
        ApplicationStatusHistory,
        CRAssignment,
        ApplicationEditRequest,
    )
    from app.models.document import Document
    from app.models.notification import Notification
    from app.models.customer import CustomerProfile
    from app.models.user import RefreshToken, OTPVerification

    # 1. If CR officer, unassign from applications
    db.query(Application).filter(Application.assigned_cr_id == user_id).update(
        {Application.assigned_cr_id: None}, synchronize_session=False
    )
    db.query(CRAssignment).filter(CRAssignment.cr_user_id == user_id).delete(synchronize_session=False)

    # 2. Clean up edit requests, remarks, status histories, and documents authored or created by this user
    db.query(ApplicationEditRequest).filter(ApplicationEditRequest.requested_by_id == user_id).delete(synchronize_session=False)
    db.query(ApplicationRemark).filter(ApplicationRemark.user_id == user_id).delete(synchronize_session=False)
    db.query(ApplicationStatusHistory).filter(ApplicationStatusHistory.changed_by_id == user_id).delete(synchronize_session=False)
    db.query(Document).filter(Document.uploaded_by_id == user_id).delete(synchronize_session=False)

    # 3. If customer, clean up their applications and all child records
    apps = db.query(Application).filter(Application.customer_id == user_id).all()
    for app in apps:
        app_id = app.id
        db.query(ApplicationEditRequest).filter(ApplicationEditRequest.application_id == app_id).delete(synchronize_session=False)
        db.query(ApplicantInfo).filter(ApplicantInfo.application_id == app_id).delete(synchronize_session=False)
        db.query(BankDetail).filter(BankDetail.application_id == app_id).delete(synchronize_session=False)
        db.query(OwnershipDetail).filter(OwnershipDetail.application_id == app_id).delete(synchronize_session=False)
        db.query(PaymentDetail).filter(PaymentDetail.application_id == app_id).delete(synchronize_session=False)
        db.query(Nominee).filter(Nominee.application_id == app_id).delete(synchronize_session=False)
        db.query(ApplicationRemark).filter(ApplicationRemark.application_id == app_id).delete(synchronize_session=False)
        db.query(ApplicationStatusHistory).filter(ApplicationStatusHistory.application_id == app_id).delete(synchronize_session=False)
        db.query(CRAssignment).filter(CRAssignment.application_id == app_id).delete(synchronize_session=False)
        db.query(Document).filter(Document.application_id == app_id).delete(synchronize_session=False)
        db.query(Notification).filter(Notification.application_id == app_id).delete(synchronize_session=False)
        db.delete(app)

    # 4. Clean up user-related records
    db.query(Notification).filter(Notification.user_id == user_id).delete(synchronize_session=False)
    db.query(CustomerProfile).filter(CustomerProfile.user_id == user_id).delete(synchronize_session=False)
    db.query(RefreshToken).filter(RefreshToken.user_id == user_id).delete(synchronize_session=False)
    db.query(OTPVerification).filter(OTPVerification.user_id == user_id).delete(synchronize_session=False)

    db.delete(user)
    return {"id": user_id, "name": deleted_name, "mobile": deleted_mobile, "role": deleted_role}


@router.post(
    "/users/bulk-delete",
    status_code=status.HTTP_200_OK,
    summary="Bulk delete users (Admin only)",
)
async def bulk_delete_users(
    payload: BulkDeleteUsersRequest,
    db: Session = Depends(get_db),
    admin_user: User = Depends(require_roles(["admin"])),
):
    """Bulk delete selected user accounts and cleanly cascade any related records."""
    current_role = admin_user.role.value if hasattr(admin_user.role, "value") else str(admin_user.role)
    if current_role != "admin":
        from app.core.exceptions import ForbiddenException
        raise ForbiddenException("Only full administrators can delete user accounts.")

    # Never delete current admin account
    target_ids = [uid for uid in payload.user_ids if uid != admin_user.id]
    if not target_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No valid user accounts selected for deletion.",
        )

    users = db.query(User).filter(User.id.in_(target_ids)).all()
    if not users:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="None of the selected users were found.",
        )

    deleted_list = []
    for user in users:
        info = _execute_user_purge(db, user, admin_user)
        deleted_list.append(info)

    db.commit()

    audit = AuditService(db)
    audit.log(
        user_id=admin_user.id,
        action="admin.users_bulk_deleted",
        entity_type="user",
        entity_id="bulk",
        metadata={"deleted_count": len(deleted_list), "deleted_users": [u["id"] for u in deleted_list]},
    )
    db.commit()

    return success_response(
        data={"deleted_count": len(deleted_list), "deleted_users": deleted_list},
        message=f"Successfully deleted {len(deleted_list)} user accounts.",
    )


@router.delete(
    "/users/{user_id}",
    status_code=status.HTTP_200_OK,
    summary="Delete user (Admin only)",
)
async def delete_user(
    user_id: int,
    db: Session = Depends(get_db),
    admin_user: User = Depends(require_roles(["admin"])),
):
    """Delete a user account and cleanly cascade any related records."""
    current_role = admin_user.role.value if hasattr(admin_user.role, "value") else str(admin_user.role)
    if current_role != "admin":
        from app.core.exceptions import ForbiddenException
        raise ForbiddenException("Only full administrators can delete user accounts.")

    if admin_user.id == user_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You cannot delete your own admin account.",
        )

    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")

    info = _execute_user_purge(db, user, admin_user)
    db.commit()

    audit = AuditService(db)
    audit.log(
        user_id=admin_user.id,
        action="admin.user_deleted",
        entity_type="user",
        entity_id=str(user_id),
        metadata={"mobile": info["mobile"], "name": info["name"], "role": info["role"]},
    )
    db.commit()

    return success_response(message=f"Account for {info['name']} ({info['mobile']}) was deleted successfully.")


# ---------------------------------------------------------------------------
# Lead Integration Configuration
# ---------------------------------------------------------------------------

@router.get(
    "/lead-integration-config",
    status_code=status.HTTP_200_OK,
    summary="Get external lead integration configuration (full admin only)",
)
async def get_lead_integration_config(
    response: Response,
    admin_user: User = Depends(require_roles(["admin"])),
):
    """Return the webhook API key. Restricted to full administrators."""
    response.headers["Cache-Control"] = "no-store"
    settings = get_settings()
    return success_response(
        data={"api_key": settings.external_lead_api_key},
        message="Lead integration configuration retrieved.",
    )


# ---------------------------------------------------------------------------
# Audit Logs
# ---------------------------------------------------------------------------

@router.get(
    "/audit-logs",
    status_code=status.HTTP_200_OK,
    summary="List audit logs",
)
async def list_audit_logs(
    page: int = Query(1, ge=1),
    per_page: int = Query(50, ge=1, le=200),
    action: Optional[str] = Query(None),
    entity_type: Optional[str] = Query(None),
    user_id: Optional[int] = Query(None),
    db: Session = Depends(get_db),
):
    """Return paginated immutable system audit trail."""
    query = db.query(AuditLog)
    if action:
        query = query.filter(AuditLog.action.ilike(f"%{action}%"))
    if entity_type:
        query = query.filter(AuditLog.entity_type == entity_type)
    if user_id:
        query = query.filter(AuditLog.user_id == user_id)

    total = query.count()
    logs = (
        query.order_by(AuditLog.id.desc())
        .offset((page - 1) * per_page)
        .limit(per_page)
        .all()
    )

    return paginated_response(
        items=logs,
        total=total,
        page=page,
        per_page=per_page,
        message="Audit logs retrieved.",
    )


# ---------------------------------------------------------------------------
# Sales Team CSV Import
# ---------------------------------------------------------------------------

@router.post(
    "/users/import-sales-csv",
    status_code=status.HTTP_200_OK,
    summary="Bulk import sales team members from CSV",
)
async def import_sales_csv(
    file: Optional[UploadFile] = File(None),
    csv_text: Optional[str] = Form(None),
    db: Session = Depends(get_db),
    admin_user: User = Depends(require_roles(["admin", "subadmin"])),
):
    """
    Import sales team accounts from CSV file or raw CSV text.
    Columns expected: S.L, Name, Employee ID, Username, Email, Phone Number, Designation
    """
    try:
        content = ""
        if file:
            raw_bytes = await file.read()
            content = raw_bytes.decode("utf-8-sig", errors="replace")
        elif csv_text:
            content = csv_text
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Please upload a CSV file or provide CSV text.",
            )

        res = import_sales_team_csv(db, content)

        audit = AuditService(db)
        audit.log(
            user_id=admin_user.id,
            action="admin.sales_team_imported",
            entity_type="sales_team",
            entity_id=str(admin_user.id),
            metadata={
                "created": res["created"],
                "updated": res["updated"],
                "total": res["total_rows"],
                "errors_count": len(res["errors"]),
            },
        )
        db.commit()

        return success_response(
            data=res,
            message=f"Successfully imported Sales Team: {res['created']} created, {res['updated']} updated.",
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Failed to import sales team CSV: %s", exc, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to process CSV: {str(exc)}",
        )


# ---------------------------------------------------------------------------
# Application Edit Requests (CR & Customer Edit Permission Flow)
# ---------------------------------------------------------------------------

@router.get(
    "/edit-requests",
    status_code=status.HTTP_200_OK,
    summary="List all application edit requests",
)
async def list_edit_requests(
    status_filter: Optional[str] = Query(None, alias="status"),
    db: Session = Depends(get_db),
):
    """Return all edit requests submitted by CR or Customers."""
    query = db.query(ApplicationEditRequest)
    if status_filter:
        query = query.filter(ApplicationEditRequest.status == status_filter)

    requests = query.order_by(ApplicationEditRequest.id.desc()).all()
    out = []
    for req in requests:
        app = db.query(Application).filter(Application.id == req.application_id).first()
        applicant = None
        if app:
            applicant = db.query(ApplicantInfo).filter(ApplicantInfo.application_id == app.id).first()
        requester = db.query(User).filter(User.id == req.requested_by_id).first()
        reviewer = (
            db.query(User).filter(User.id == req.reviewed_by_id).first()
            if req.reviewed_by_id
            else None
        )

        out.append({
            "id": req.id,
            "application_id": req.application_id,
            "application_number": app.application_number if app else "-",
            "applicant_name": applicant.full_name_en if applicant else (app.customer.full_name if app and app.customer else "-"),
            "applicant_phone": applicant.mobile_number if applicant else (app.customer.mobile if app and app.customer else "-"),
            "application_status": app.application_status.value if app else "-",
            "requested_by_id": req.requested_by_id,
            "requester_name": requester.full_name if requester else "Unknown",
            "requester_role": req.requester_role,
            "reason": req.reason,
            "status": req.status.value if hasattr(req.status, "value") else str(req.status),
            "reviewed_by_name": reviewer.full_name if reviewer else None,
            "admin_notes": req.admin_notes,
            "created_at": req.created_at.isoformat() if req.created_at else None,
            "reviewed_at": req.reviewed_at.isoformat() if req.reviewed_at else None,
        })

    return success_response(data=out, message="Edit requests retrieved successfully.")


# Labels for the scalar fields of the existing payment_schedule_updated log.
_PAYMENT_CHANGE_LABELS = {
    "booking_money": "Booking money",
    "booking_money_date": "Booking date",
    "booking_installment_count": "Booking installments",
    "booking_installment_amount": "Booking amount per EMI",
    "booking_schedule": "Booking schedule",
    "number_of_installments": "Number of installments",
    "installment_amount": "Amount per installment",
    "installment_starting_date": "First installment date",
    "installment_schedule": "Installment schedule",
}
_HISTORY_ACTIONS = (
    "application.updated",
    "application.phase2_updated",
    "payment_schedule_updated",
    "application.submitted",
)


def _payment_changes(raw: list) -> list[list[str]]:
    """Compact [label, old, new] rows from a payment_schedule_updated entry."""
    from app.services.edit_tracking import _text

    rows: list[list[str]] = []
    for item in raw or []:
        if not isinstance(item, dict):
            continue
        field = str(item.get("field") or "")
        label = _PAYMENT_CHANGE_LABELS.get(field, field.replace("_", " ").capitalize())
        old, new = item.get("old"), item.get("new")
        if isinstance(old, (list, dict)) or isinstance(new, (list, dict)):
            rows.append([label, "", "updated"])  # full schedules are not repeated here
        else:
            rows.append([label, _text(old), _text(new)])
    return rows


@router.get(
    "/edit-requests/{request_id}/history",
    status_code=status.HTTP_200_OK,
    summary="Timeline of one edit request: request, review, edits and resubmission",
)
async def edit_request_history(
    request_id: int,
    db: Session = Depends(get_db),
):
    req = db.query(ApplicationEditRequest).filter(ApplicationEditRequest.id == request_id).first()
    if not req:
        raise HTTPException(status_code=404, detail="Edit request not found.")

    events: list[dict] = [{
        "type": "requested",
        "at": req.created_at.isoformat() if req.created_at else None,
        "user_id": req.requested_by_id,
        "note": req.reason,
        "changes": [],
    }]
    req_status = req.status.value if hasattr(req.status, "value") else str(req.status)
    if req_status in ("approved", "rejected") and req.reviewed_at:
        events.append({
            "type": req_status,
            "at": req.reviewed_at.isoformat(),
            "user_id": req.reviewed_by_id,
            "note": req.admin_notes,
            "changes": [],
        })

    if req_status == "approved" and req.reviewed_at:
        app_logs = db.query(AuditLog).filter(
            AuditLog.entity_type == "application",
            AuditLog.entity_id == str(req.application_id),
        )
        # Audit ids give a reliable order (timestamps can be rounded). The edit
        # window opens at this request's approval entry and closes at the next
        # approval for the application, or at the resubmission (included).
        approvals = [
            (log.id, (log.meta_data or {}).get("request_id"))
            for log in app_logs.filter(AuditLog.action == "application.edit_approved")
            .order_by(AuditLog.id)
            .all()
        ]
        start_id = next((log_id for log_id, rid in approvals if rid == req.id), None)
        logs = []
        if start_id is not None:
            end_id = next((log_id for log_id, _ in approvals if log_id > start_id), None)
            window = app_logs.filter(AuditLog.action.in_(_HISTORY_ACTIONS), AuditLog.id > start_id)
            if end_id is not None:
                window = window.filter(AuditLog.id < end_id)
            logs = window.order_by(AuditLog.id).all()
        for log in logs:
            meta = log.meta_data or {}
            tagged = meta.get("edit_request_id")
            if tagged and tagged != req.id:
                continue
            if log.action == "application.submitted":
                events.append({
                    "type": "resubmitted",
                    "at": log.created_at.isoformat() if log.created_at else None,
                    "user_id": log.user_id,
                    "note": None,
                    "changes": [],
                })
                break
            changes = (
                _payment_changes(meta.get("changes"))
                if log.action == "payment_schedule_updated"
                else [row for row in (meta.get("changes") or []) if isinstance(row, list) and len(row) == 3]
            )
            events.append({
                "type": "phase2_edited" if log.action == "application.phase2_updated" else "edited",
                "at": log.created_at.isoformat() if log.created_at else None,
                "user_id": log.user_id,
                "note": None,
                "changes": changes,
            })

    user_ids = {event["user_id"] for event in events if event["user_id"]}
    users = (
        {u.id: u for u in db.query(User).filter(User.id.in_(user_ids)).all()}
        if user_ids
        else {}
    )
    for event in events:
        person = users.get(event.pop("user_id"))
        event["by_name"] = person.full_name if person else None
        event["by_role"] = (
            person.role.value if person and hasattr(person.role, "value") else None
        )
    return success_response(data=events, message="Edit request history retrieved.")


@router.post(
    "/edit-requests/{request_id}/review",
    status_code=status.HTTP_200_OK,
    summary="Approve or reject application edit request",
)
async def review_edit_request(
    request_id: int,
    payload: EditRequestReview,
    db: Session = Depends(get_db),
    admin_user: User = Depends(require_roles(["admin", "subadmin"])),
):
    """
    Admin approves or rejects an edit request.
    If approved:
    - Application is_edit_unlocked is set to True.
    - Application status is set to CORRECTION_REQUIRED (or unlocked for editing).
    - Status history is recorded.
    """
    from datetime import datetime, timezone
    from app.models.application import ApplicationStatusHistory, INACTIVE_PURCHASE_STATUSES

    req = db.query(ApplicationEditRequest).filter(ApplicationEditRequest.id == request_id).first()
    if not req:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Edit request not found.")

    app = db.query(Application).filter(Application.id == req.application_id).with_for_update().first()
    if not app:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Application not found.")

    action = payload.action.lower().strip()
    now = datetime.now(timezone.utc)

    if action == "approve":
        if app.application_status in INACTIVE_PURCHASE_STATUSES:
            raise HTTPException(status_code=409, detail="An on-hold or cancelled application cannot be unlocked for editing.")
        req.status = EditRequestStatus.APPROVED
        req.reviewed_by_id = admin_user.id
        req.admin_notes = payload.admin_notes
        req.reviewed_at = now

        # Unlock application for editing
        app.is_edit_unlocked = True
        old_status = app.application_status
        app.application_status = ApplicationStatus.CORRECTION_REQUIRED

        # Record history
        hist = ApplicationStatusHistory(
            application_id=app.id,
            previous_status=old_status,
            new_status=ApplicationStatus.CORRECTION_REQUIRED,
            changed_by_id=admin_user.id,
            reason=f"Edit permission granted by Admin. Reason: {req.reason}",
        )
        db.add(hist)

        audit = AuditService(db)
        audit.log(
            user_id=admin_user.id,
            action="application.edit_approved",
            entity_type="application",
            entity_id=str(app.id),
            metadata={"request_id": req.id, "requested_by": req.requested_by_id, "notes": payload.admin_notes},
        )
        db.commit()

        # In-app notification to requester & customer
        try:
            from app.services.in_app_notification_service import InAppNotificationService
            InAppNotificationService.notify(
                db=db,
                user_id=req.requested_by_id,
                title="Edit Request Approved",
                message=f"Admin approved your edit request for application #{app.application_number}. Application is now unlocked for updates.",
                type="approval",
                link_url=f"/customer/apply?application_id={app.id}",
                application_id=app.id,
            )
            if req.requested_by_id != app.customer_id:
                InAppNotificationService.notify(
                    db=db,
                    user_id=app.customer_id,
                    title="Application Unlocked for Editing",
                    message=f"Application #{app.application_number} has been unlocked for corrections by Admin.",
                    type="approval",
                    link_url=f"/customer/apply?application_id={app.id}",
                    application_id=app.id,
                )
        except Exception as exc:
            logger.warning("Failed to dispatch in-app notification on edit approval: %s", exc)

        return success_response(
            data={"status": "approved", "application_id": app.id},
            message="Edit request approved. Application is now unlocked for updates.",
        )

    elif action == "reject":
        req.status = EditRequestStatus.REJECTED
        req.reviewed_by_id = admin_user.id
        req.admin_notes = payload.admin_notes
        req.reviewed_at = now

        audit = AuditService(db)
        audit.log(
            user_id=admin_user.id,
            action="application.edit_rejected",
            entity_type="application",
            entity_id=str(app.id),
            metadata={"request_id": req.id, "notes": payload.admin_notes},
        )
        db.commit()

        # In-app notification to requester
        try:
            from app.services.in_app_notification_service import InAppNotificationService
            InAppNotificationService.notify(
                db=db,
                user_id=req.requested_by_id,
                title="Edit Request Rejected",
                message=f"Admin rejected your edit request for application #{app.application_number}. {payload.admin_notes or ''}".strip(),
                type="rejection",
                link_url=f"/customer/dashboard",
                application_id=app.id,
            )
        except Exception as exc:
            logger.warning("Failed to dispatch in-app notification on edit rejection: %s", exc)

        return success_response(
            data={"status": "rejected", "application_id": app.id},
            message="Edit request has been rejected.",
        )
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Action must be either 'approve' or 'reject'.",
        )


# ---------------------------------------------------------------------------
# Payment Schedule & Amount Change Audit Logs
# ---------------------------------------------------------------------------

@router.get(
    "/payment-audit-logs",
    status_code=status.HTTP_200_OK,
    summary="List payment plan date and amount change audit logs",
)
async def list_payment_audit_logs(
    limit: int = Query(100, ge=1, le=500),
    db: Session = Depends(get_db),
):
    """Return all recorded changes to payment plan dates, installments, and amounts."""
    from app.models.payment_transaction import PaymentTransaction, PaymentTransactionStatus

    logs = (
        db.query(AuditLog)
        .filter(AuditLog.action == "payment_schedule_updated")
        .order_by(AuditLog.created_at.desc())
        .limit(limit)
        .all()
    )
    out = []
    for log in logs:
        user = db.query(User).filter(User.id == log.user_id).first() if log.user_id else None
        meta = log.meta_data or {}
        app_id = int(log.entity_id) if log.entity_id and log.entity_id.isdigit() else None

        actual_paid = 0.0
        actual_payments = []
        if app_id:
            txs = (
                db.query(PaymentTransaction)
                .filter(
                    PaymentTransaction.application_id == app_id,
                    PaymentTransaction.verification_status != PaymentTransactionStatus.REJECTED,
                )
                .order_by(PaymentTransaction.payment_date.asc())
                .all()
            )
            for tx in txs:
                amt = float(tx.amount) if tx.amount is not None else 0.0
                if tx.verification_status == PaymentTransactionStatus.VERIFIED:
                    actual_paid += amt
                actual_payments.append({
                    "date": tx.payment_date.isoformat() if tx.payment_date else None,
                    "amount": amt,
                    "category": tx.category.value if hasattr(tx.category, "value") else str(tx.category),
                    "status": tx.verification_status.value if hasattr(tx.verification_status, "value") else str(tx.verification_status),
                })

        out.append({
            "id": log.id,
            "application_id": app_id,
            "application_number": meta.get("application_number", f"APP-{log.entity_id}"),
            "changed_by_id": log.user_id,
            "changed_by_name": meta.get("changed_by_name") or (user.full_name if user else "System"),
            "changed_by_role": meta.get("changed_by_role") or (user.role.value if user else "-"),
            "changes": meta.get("changes", []),
            "actual_paid_amount": actual_paid,
            "actual_payments": actual_payments,
            "created_at": log.created_at.isoformat() if log.created_at else None,
        })
    return success_response(data=out)


@router.get(
    "/payment-audit-records",
    status_code=status.HTTP_200_OK,
    summary="List every recorded payment with planned / paid / carried / due amounts",
)
async def list_payment_audit_records(
    limit: Annotated[int, Query(ge=1, le=1000)] = 200,
    db: Session = Depends(get_db),
    offset: int = 0,
    search: Annotated[str | None, Query(max_length=100)] = None,
    status_filter: Annotated[str | None, Query(alias="status")] = None,
    before_id: Annotated[int | None, Query(gt=0)] = None,
):
    """Return one audit row per recorded payment, including the agreed planned
    amount, the amount actually paid, the shortfall carried in from earlier
    installments, and the outstanding balance after the payment.

    ``search`` matches application number, customer name / mobile / customer ID
    and transaction reference; ``status`` filters by verification status.
    ``before_id`` loads older records without shifting when new payments arrive.
    """
    from app.models.payment_transaction import PaymentTransaction, PaymentTransactionStatus

    query = db.query(PaymentTransaction)
    if before_id is not None:
        query = query.filter(PaymentTransaction.id < before_id)
    if status_filter:
        try:
            query = query.filter(
                PaymentTransaction.verification_status == PaymentTransactionStatus(status_filter)
            )
        except ValueError:
            raise HTTPException(status_code=422, detail=f"Unknown payment status '{status_filter}'.")
    term = (search or "").strip()
    if term:
        query = (
            query.join(Application, Application.id == PaymentTransaction.application_id)
            .join(User, User.id == Application.customer_id)
            .outerjoin(ApplicantInfo, ApplicantInfo.application_id == Application.id)
            .filter(
                or_(
                    Application.application_number.icontains(term, autoescape=True),
                    ApplicantInfo.full_name_en.icontains(term, autoescape=True),
                    ApplicantInfo.mobile_number.icontains(term, autoescape=True),
                    User.full_name.icontains(term, autoescape=True),
                    User.mobile.icontains(term, autoescape=True),
                    User.customer_id_number.icontains(term, autoescape=True),
                    PaymentTransaction.transaction_reference.icontains(term, autoescape=True),
                )
            )
        )
    txs = (
        query.order_by(PaymentTransaction.id.desc())
        .offset(max(0, offset))
        .limit(limit)
        .all()
    )

    app_ids = {tx.application_id for tx in txs}
    apps = (
        {
            app.id: app
            for app in db.query(Application).options(
                joinedload(Application.customer),
                joinedload(Application.applicant_info),
                joinedload(Application.business),
                joinedload(Application.payment_detail),
            ).filter(Application.id.in_(app_ids)).all()
        }
        if app_ids
        else {}
    )

    user_ids = set()
    for tx in txs:
        if tx.recorded_by_id:
            user_ids.add(tx.recorded_by_id)
        if tx.verified_by_id:
            user_ids.add(tx.verified_by_id)
    users = (
        {u.id: u for u in db.query(User).filter(User.id.in_(user_ids)).all()}
        if user_ids
        else {}
    )

    # Map each application's schedule row -> row type so Rest Due payments can
    # be flagged separately from normal installments in the audit view.
    schedule_row_types: dict[int, dict[tuple[str, int], str]] = {}
    installment_counts: dict[int, int | None] = {}
    for app in apps.values():
        pd = app.payment_detail
        row_types: dict[tuple[str, int], str] = {}
        if pd:
            installment_counts[app.id] = pd.number_of_installments
            for schedule_type_key, rows in (
                ("booking_money", pd.booking_schedule),
                ("installment", pd.installment_schedule),
            ):
                for row in rows or []:
                    if not isinstance(row, dict):
                        continue
                    try:
                        no = int(row.get("installment_no"))
                    except (TypeError, ValueError):
                        continue
                    row_types[(schedule_type_key, no)] = (
                        "rest_due"
                        if str(row.get("row_type") or "").strip().lower() == "rest_due"
                        else "installment"
                    )
        schedule_row_types[app.id] = row_types

    def _tx_row_type(tx, schedule_type: str | None) -> str | None:
        if not schedule_type or tx.installment_number is None:
            return None
        found = schedule_row_types.get(tx.application_id, {}).get(
            (schedule_type, tx.installment_number)
        )
        if found:
            return found
        # Legacy schedules without row_type: anything past the planned count is
        # the Rest Due row.
        count = installment_counts.get(tx.application_id)
        if (
            schedule_type == "installment"
            and count is not None
            and tx.installment_number == count + 1
        ):
            return "rest_due"
        return "installment"

    out = []
    for tx in txs:
        app = apps.get(tx.application_id)
        cat = tx.category.value if hasattr(tx.category, "value") else str(tx.category)
        schedule_type = (
            "booking_money"
            if cat == "booking_money"
            else "installment"
            if cat == "installment"
            else None
        )
        row_type = _tx_row_type(tx, schedule_type)
        recorded_by = users.get(tx.recorded_by_id) if tx.recorded_by_id else None
        verified_by = users.get(tx.verified_by_id) if tx.verified_by_id else None
        out.append({
            "id": tx.id,
            "application_id": tx.application_id,
            "application_number": app.application_number if app else f"APP-{tx.application_id}",
            "category": cat,
            "schedule_type": schedule_type,
            "row_type": row_type,
            "is_rest_due": row_type == "rest_due",
            "installment_number": tx.installment_number,
            "scheduled_amount": float(tx.scheduled_amount) if tx.scheduled_amount is not None else None,
            "paid_amount": float(tx.amount) if tx.amount is not None else 0.0,
            "carried_due": float(tx.carried_due) if tx.carried_due is not None else None,
            "outstanding_after": float(tx.outstanding_after) if tx.outstanding_after is not None else None,
            "payment_date": tx.payment_date.isoformat() if tx.payment_date else None,
            "payment_method": tx.payment_method,
            "status": tx.verification_status.value if hasattr(tx.verification_status, "value") else str(tx.verification_status),
            "recorded_by_name": recorded_by.full_name if recorded_by else None,
            "verified_by_name": verified_by.full_name if verified_by else None,
            "created_at": tx.created_at.isoformat() if tx.created_at else None,
            # Customer and payment details for the audit view.
            "customer_name": app.customer_name if app else None,
            "customer_phone": app.customer_phone if app else None,
            "customer_id_number": app.customer_id_number if app else None,
            "business_code": app.business_code if app else None,
            "business_name": app.business_name if app else None,
            "transaction_reference": tx.transaction_reference,
            "bank_name": tx.bank_name,
            "branch_name": tx.branch_name,
            "company_bank_account": tx.company_bank_account,
            "notes": tx.notes,
            "rejection_reason": tx.rejection_reason,
            "reviewed_at": tx.accounts_verified_at.isoformat() if tx.accounts_verified_at else None,
            "receipt_count": len(tx.receipt_documents or []) or (1 if tx.receipt_document_id else 0),
        })
    return success_response(data=out)


# ---------------------------------------------------------------------------
# Legacy Application Bulk Import (Excel .xlsx / CSV) & Sample Template
# ---------------------------------------------------------------------------

@router.get(
    "/applications/import-template",
    status_code=status.HTTP_200_OK,
    summary="Download sample Excel (.xlsx) or CSV template for importing legacy applications",
)
async def download_applications_import_template(
    format: str = Query("xlsx", description="xlsx or csv"),
    admin_user: User = Depends(require_roles(["admin", "subadmin"])),
):
    from app.services.legacy_import_service import generate_sample_template

    content, media_type, filename = generate_sample_template(format)
    return Response(
        content=content,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post(
    "/applications/import",
    status_code=status.HTTP_200_OK,
    summary="Bulk import legacy application records from Excel (.xlsx) or CSV",
)
async def import_legacy_applications(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    admin_user: User = Depends(require_roles(["admin", "subadmin"])),
):
    from app.services.legacy_import_service import LegacyImportService

    content = await file.read()
    service = LegacyImportService(db)
    res = service.import_file(content, file.filename or "import.xlsx", admin_user)
    return success_response(
        data=res,
        message=f"Import completed: {res['created']} created, {res['skipped']} skipped.",
    )
