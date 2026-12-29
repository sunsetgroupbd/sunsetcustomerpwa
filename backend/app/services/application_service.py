"""
Application service – create, query, update, submit, assign, and transition applications.
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any, Optional, Tuple

from sqlalchemy import func, or_
from sqlalchemy.orm import Session, joinedload

from app.core.exceptions import (
    AuthorizationError,
    ConflictError,
    InvalidStatusTransitionError,
    NotFoundError,
    ValidationError,
)
from app.models.audit import AuditLog
from app.models.application import (
    ApplicantInfo,
    Application,
    ApplicationApproval,
    ApplicationEditRequest,
    ApplicationRemark,
    ApplicationStatus,
    ApplicationStatusHistory,
    BankDetail,
    CRAssignment,
    EditRequestStatus,
    INACTIVE_PURCHASE_STATUSES,
    Nominee,
    OwnershipDetail,
    PaymentDetail,
    PaymentStatus,
)
from app.models.business import Business
from app.models.document import Document
from app.models.user import User, UserRole
from app.schemas.application import (
    ApplicantInfoCreate,
    ApplicationCreate,
    ApplicationOnBehalfCreate,
    ApplicationUpdate,
    BankDetailCreate,
    NomineeCreate,
    OwnershipDetailCreate,
    Phase2ReviewRequest,
    Phase2Update,
    StatusUpdateRequest,
    parse_optional_date,
)
from app.services.audit_service import AuditService
from app.services.identifier_service import (
    next_application_number,
    next_customer_id_number,
    package_code,
)
from app.services.in_app_notification_service import InAppNotificationService

from app.services import edit_tracking
from app.services.share_unit_service import ShareUnitService

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Valid status-transition map
# ---------------------------------------------------------------------------
VALID_TRANSITIONS: dict[str, list[str]] = {
    "draft": ["submitted", "cancelled"],
    "submitted": ["pending_accounts_verification", "payment_correction_required", "under_review", "approved", "correction_required", "documents_required", "rejected", "cancelled"],
    "pending_accounts_verification": ["under_review", "payment_correction_required", "cancelled", "rejected"],
    "payment_correction_required": ["pending_accounts_verification", "under_review", "submitted", "cancelled"],
    "under_review": ["pending_accounts_verification", "payment_correction_required", "documents_required", "correction_required", "approved", "rejected", "cancelled"],
    "documents_required": ["under_review", "submitted", "cancelled"],
    "correction_required": ["submitted", "cancelled"],
    "approved": ["approved"],
    "rejected": ["under_review", "rejected"],
    "on_hold": [],
    "cancelled": [],
}

# Roles permitted to trigger each target transition
TRANSITION_PERMISSIONS: dict[str, list[str]] = {
    "submitted": ["customer", "cr", "admin", "subadmin"],
    "pending_accounts_verification": ["cr", "customer", "admin"],
    "payment_correction_required": ["accounts", "admin"],
    "cancelled": ["customer", "cr", "admin", "subadmin"],
    "under_review": ["cr", "accounts", "admin", "subadmin"],
    "documents_required": ["cr", "admin", "subadmin"],
    "correction_required": ["cr", "admin", "subadmin"],
    "approved": ["admin", "subadmin"],
    "rejected": ["admin", "cr", "subadmin", "accounts"],
}


def _filter_columns(model_cls: Any, data_dict: dict) -> dict:
    """Filter dictionary to only include columns that exist in the SQLAlchemy model table."""
    valid_cols = {c.name for c in model_cls.__table__.columns}
    return {k: v for k, v in data_dict.items() if k in valid_cols}


def _sanitize_applicant_info(data: Any) -> dict:
    d = data.model_dump(exclude_unset=True) if hasattr(data, "model_dump") else dict(data or {})
    if d.get("nid_or_passport") and not d.get("nid_number"):
        d["nid_number"] = d["nid_or_passport"]
    if d.get("mobile_number") and not d.get("cell_number"):
        d["cell_number"] = d["mobile_number"]
    return _filter_columns(ApplicantInfo, d)


def _sanitize_bank_detail(data: Any) -> dict:
    d = data.model_dump(exclude_unset=True) if hasattr(data, "model_dump") else dict(data or {})
    if d.get("branch_name") and not d.get("branch"):
        d["branch"] = d["branch_name"]
    return _filter_columns(BankDetail, d)


def _sanitize_ownership_detail(data: Any) -> dict:
    d = data.model_dump(exclude_unset=True) if hasattr(data, "model_dump") else dict(data or {})
    if d.get("package_type") and not d.get("package"):
        d["package"] = d["package_type"]
    if d.get("discount_amount") is not None and not d.get("discount"):
        d["discount"] = d["discount_amount"]
    return _filter_columns(OwnershipDetail, d)


def _sanitize_payment_detail(data: Any) -> dict:
    d = data.model_dump(exclude_unset=True) if hasattr(data, "model_dump") else dict(data or {})
    if d.get("booking_date") and not d.get("booking_money_date"):
        d["booking_money_date"] = d["booking_date"]
    if d.get("installment_start_date") and not d.get("installment_starting_date"):
        d["installment_starting_date"] = d["installment_start_date"]
    return _filter_columns(PaymentDetail, d)


class ApplicationService:
    def __init__(self, db: Session):
        self.db = db
        self._audit = AuditService(db)

    # -------------------------------------------------------------------------
    # Create Application
    # -------------------------------------------------------------------------
    async def create_application(
        self,
        customer_id: int,
        business_id: int,
        data: ApplicationCreate,
    ) -> Application:
        """Create a new application in DRAFT status with optional sub-models."""
        # 1. Business check
        business = self.db.query(Business).filter(Business.id == business_id).first()
        if not business:
            raise NotFoundError("Business division not found.")
        if not business.is_active:
            raise ValidationError("Selected business division is currently inactive.")

        # 2. Generate unique application number (PROJECT-MMYY-PKG-00001)
        package = None
        if data.ownership_detail:
            package = getattr(data.ownership_detail, "package_type", None) or getattr(
                data.ownership_detail, "package", None
            )
        application_date = datetime.now(timezone.utc).date()
        app_number = next_application_number(
            self.db, business.code, package, application_date
        )

        # 3. Create Application record
        application = Application(
            application_number=app_number,
            customer_id=customer_id,
            business_id=business_id,
            application_date=application_date,
            application_status=ApplicationStatus.DRAFT,
            payment_status=PaymentStatus.PENDING,
            division_name=getattr(data, "division_name", None),
            division_name_custom=getattr(data, "division_name_custom", None),
            phase2_status="draft",
            declaration_accepted=bool(getattr(data, "declaration_accepted", False)),
        )
        self.db.add(application)
        self.db.flush()

        # 4. Attach nested models if provided
        if data.applicant_info:
            info = ApplicantInfo(
                application_id=application.id,
                **_sanitize_applicant_info(data.applicant_info),
            )
            self.db.add(info)

        if data.bank_detail:
            bd = BankDetail(
                application_id=application.id,
                **_sanitize_bank_detail(data.bank_detail),
            )
            self.db.add(bd)

        if data.ownership_detail:
            od = OwnershipDetail(
                application_id=application.id,
                **_sanitize_ownership_detail(data.ownership_detail),
            )
            self.db.add(od)

        if data.payment_detail:
            pd = PaymentDetail(
                application_id=application.id,
                **_sanitize_payment_detail(data.payment_detail),
            )
            self.db.add(pd)

        if getattr(data, "nominees", None):
            for idx, nom in enumerate(data.nominees, 1):
                nom_dict = nom if isinstance(nom, dict) else (nom.model_dump() if hasattr(nom, "model_dump") else getattr(nom, "__dict__", {}))
                name_val = nom_dict.get("name") or nom_dict.get("full_name") or ""
                rel_val = nom_dict.get("relationship") or nom_dict.get("relation") or ""
                nid_val = nom_dict.get("nid_or_passport") or nom_dict.get("nid_number") or None
                cell_val = nom_dict.get("cell_number") or nom_dict.get("mobile_number") or None
                dob_val = parse_optional_date(nom_dict.get("date_of_birth"))
                if name_val or rel_val:
                    new_nom = Nominee(
                        application_id=application.id,
                        nominee_number=idx,
                        name=name_val,
                        relationship=rel_val,
                        father_or_husband_name=nom_dict.get("father_or_husband_name"),
                        nid_or_passport=nid_val,
                        cell_number=cell_val,
                        date_of_birth=dob_val,
                    )
                    self.db.add(new_nom)

        # 5. Record initial status history
        self._record_history(
            application.id,
            None,
            ApplicationStatus.DRAFT,
            customer_id,
            "Application created as draft.",
        )

        # 6. Audit log
        self._audit.log(
            user_id=customer_id,
            action="application.created",
            entity_type="application",
            entity_id=str(application.id),
            metadata={"application_number": app_number, "business_id": business_id},
        )

        self.db.commit()
        self.db.refresh(application)
        return application

    # -------------------------------------------------------------------------
    # Follow-up application for an existing customer
    # -------------------------------------------------------------------------
    async def list_customer_projects(
        self, customer_id: int, user: User
    ) -> list[dict[str, Any]]:
        """Return a customer's non-archived applications for the CR picker."""
        role_str = user.role.value if hasattr(user.role, "value") else str(user.role)
        if role_str not in ("cr", "admin"):
            raise AuthorizationError(
                "Only CR officers and administrators can view a customer's projects."
            )

        customer = (
            self.db.query(User)
            .filter(User.id == customer_id, User.role == UserRole.customer)
            .first()
        )
        if not customer:
            raise NotFoundError("Customer not found.")

        applications = (
            self.db.query(Application)
            .options(
                joinedload(Application.business),
                joinedload(Application.ownership_detail),
            )
            .filter(
                Application.customer_id == customer_id,
                Application.is_archived.is_(False),
            )
            .order_by(Application.id.desc())
            .all()
        )

        return [
            {
                "id": app.id,
                "application_number": app.application_number,
                "business_code": app.business.code if app.business else None,
                "business_name": app.business.name if app.business else None,
                "package": app.ownership_detail.package if app.ownership_detail else None,
                "status": (
                    app.application_status.value
                    if hasattr(app.application_status, "value")
                    else str(app.application_status)
                ),
                "application_date": app.application_date,
            }
            for app in applications
        ]

    async def create_followup_application(
        self,
        customer_id: int,
        business_id: int,
        package_type: str | None,
        user: User,
    ) -> Tuple[Application, bool]:
        """Create (or resume) a new project application for an existing customer.

        The customer record and customer ID are reused; only a new application
        is created. Identity, bank and nominee details are copied from the
        customer's latest application, while project/package accept new values.
        """
        role_str = user.role.value if hasattr(user.role, "value") else str(user.role)
        if role_str not in ("cr", "admin"):
            raise AuthorizationError(
                "Only CR officers and administrators can add a project for a customer."
            )

        customer = (
            self.db.query(User)
            .filter(User.id == customer_id, User.role == UserRole.customer)
            .first()
        )
        if not customer:
            raise NotFoundError("Customer not found.")

        business = self.db.query(Business).filter(Business.id == business_id).first()
        if not business:
            raise NotFoundError("Business division not found.")
        if not business.is_active:
            raise ValidationError("Selected business division is currently inactive.")

        # Resume an existing draft instead of creating a duplicate.
        existing_draft = (
            self.db.query(Application)
            .filter(
                Application.customer_id == customer_id,
                Application.business_id == business_id,
                Application.application_status == ApplicationStatus.DRAFT,
                Application.is_archived.is_(False),
            )
            .order_by(Application.id.desc())
            .first()
        )
        if existing_draft:
            if role_str == "cr" and not existing_draft.assigned_cr_id:
                existing_draft.assigned_cr_id = user.id
                self.db.add(
                    CRAssignment(
                        application_id=existing_draft.id,
                        cr_user_id=user.id,
                        assigned_by_id=user.id,
                    )
                )
                self.db.commit()
                self.db.refresh(existing_draft)
            return existing_draft, True

        # Prefill identity/bank/nominee data from the latest application.
        previous_apps = (
            self.db.query(Application)
            .options(
                joinedload(Application.applicant_info),
                joinedload(Application.bank_detail),
                joinedload(Application.nominees),
            )
            .filter(
                Application.customer_id == customer_id,
                Application.is_archived.is_(False),
            )
            .order_by(Application.id.desc())
            .all()
        )
        source = next((app for app in previous_apps if app.applicant_info), None)
        if source is None and previous_apps:
            source = previous_apps[0]

        data = ApplicationCreate(business_id=business_id)

        if source and source.applicant_info:
            info = source.applicant_info
            info_fields = [
                "full_name_en",
                "full_name_bn",
                "father_name",
                "mother_name",
                "spouse_name",
                "present_address",
                "permanent_address",
                "mobile_number",
                "phone_number",
                "date_of_birth",
                "nationality",
                "religion",
                "nid_number",
                "nid_or_passport",
                "passport_number",
                "tin_number",
                "personal_email",
                "company_name",
                "office_address",
                "designation",
                "profession",
                "occupation",
                "cell_number",
                "office_phone",
            ]
            data.applicant_info = ApplicantInfoCreate(
                **{
                    field: getattr(info, field)
                    for field in info_fields
                    if getattr(info, field, None) is not None
                }
            )

        if source and source.bank_detail:
            bank = source.bank_detail
            data.bank_detail = BankDetailCreate(
                account_name=bank.account_name,
                account_number=bank.account_number,
                bank_name=bank.bank_name,
                branch=bank.branch,
            )

        if source and source.nominees:
            data.nominees = [
                NomineeCreate(
                    nominee_number=nominee.nominee_number,
                    name=nominee.name,
                    father_or_husband_name=nominee.father_or_husband_name,
                    nid_or_passport=nominee.nid_or_passport,
                    cell_number=nominee.cell_number,
                    relationship=nominee.relationship,
                    date_of_birth=nominee.date_of_birth,
                )
                for nominee in source.nominees
            ]

        if package_type:
            data.ownership_detail = OwnershipDetailCreate(package_type=package_type)

        application = await self.create_application(
            customer_id=customer_id,
            business_id=business_id,
            data=data,
        )

        if role_str == "cr":
            application.assigned_cr_id = user.id
            self.db.add(
                CRAssignment(
                    application_id=application.id,
                    cr_user_id=user.id,
                    assigned_by_id=user.id,
                )
            )

        self._audit.log(
            user_id=user.id,
            action="application.followup_created",
            entity_type="application",
            entity_id=str(application.id),
            metadata={
                "customer_id": customer_id,
                "business_id": business_id,
                "package_type": package_type,
            },
        )
        self.db.commit()
        self.db.refresh(application)
        return application, False

    # -------------------------------------------------------------------------
    # -------------------------------------------------------------------------
    # Get Application
    # -------------------------------------------------------------------------
    async def get_application(self, application_id: int | str, user: User) -> Application:
        """Fetch application with all related models and role-based access validation.
        Accepts integer application ID or string application_number (reference number).
        """
        query = (
            self.db.query(Application)
            .options(
                joinedload(Application.applicant_info),
                joinedload(Application.nominees),
                joinedload(Application.bank_detail),
                joinedload(Application.ownership_detail),
                joinedload(Application.payment_detail),
                joinedload(Application.business),
                joinedload(Application.assigned_cr),
                joinedload(Application.approvals).joinedload(ApplicationApproval.approved_by),
            )
        )
        if isinstance(application_id, int) or (isinstance(application_id, str) and application_id.isdigit()):
            app = query.filter(Application.id == int(application_id)).first()
        else:
            app = query.filter(func.upper(Application.application_number) == str(application_id).strip().upper()).first()

        if not app:
            raise NotFoundError(f"Application {application_id} not found.")

        viewer_role = user.role.value if hasattr(user.role, "value") else str(user.role)
        if app.is_archived and viewer_role != "admin":
            raise NotFoundError(f"Application {application_id} not found.")

        self._assert_access(app, user)

        # Compute dynamic approval progress
        approvals_list = app.approvals or []
        superadmin_approved = any(a.role == "admin" for a in approvals_list)
        subadmin_approver_ids = {a.approved_by_id for a in approvals_list if a.role == "subadmin"}

        active_subadmins_count = (
            self.db.query(func.count(User.id))
            .filter(User.role == UserRole.subadmin, User.is_active == True)
            .scalar()
            or 0
        )
        required_subadmin_approvals = min(active_subadmins_count, 2)
        current_subadmin_approvals = len(subadmin_approver_ids)

        status_val = app.application_status.value if hasattr(app.application_status, "value") else str(app.application_status)
        is_fully_approved = (status_val == "approved")

        user_role_str = user.role.value if hasattr(user.role, "value") else str(user.role)
        has_user_approved = (user.id in {a.approved_by_id for a in approvals_list})
        accounts_cleared = app.accounts_verified_at is not None

        can_user_approve = False
        # Admin / Subadmin can ONLY approve if accounts have verified the payment and application is in an active review state
        if not is_fully_approved and accounts_cleared and status_val in ("under_review", "documents_required", "correction_required", "submitted"):
            if user_role_str == "admin":
                can_user_approve = True
            elif user_role_str == "subadmin" and not has_user_approved:
                can_user_approve = True

        if is_fully_approved:
            if superadmin_approved:
                status_label = "Approved (Super Admin 1-Click Master Approval)"
            else:
                status_label = f"Approved ({current_subadmin_approvals} of {required_subadmin_approvals} Subadmin Quorum)"
        elif app.application_status in INACTIVE_PURCHASE_STATUSES:
            status_label = "On hold" if app.application_status == ApplicationStatus.ON_HOLD else "Cancelled"
        elif not accounts_cleared:
            status_label = "Awaiting Accounts Department Payment Verification"
        elif required_subadmin_approvals > 0:
            status_label = f"{current_subadmin_approvals} of {required_subadmin_approvals} Subadmin Approvals Received"
        else:
            status_label = "Awaiting Super Admin Approval"

        app.approval_progress = {
            "is_fully_approved": is_fully_approved,
            "approved_by_superadmin": superadmin_approved,
            "accounts_cleared": accounts_cleared,
            "accounts_verified_at": app.accounts_verified_at,
            "accounts_verified_by_name": app.accounts_verified_by.full_name if app.accounts_verified_by else None,
            "active_subadmins_count": active_subadmins_count,
            "required_subadmin_approvals": required_subadmin_approvals,
            "current_subadmin_approvals": current_subadmin_approvals,
            "can_user_approve": can_user_approve,
            "has_user_approved": has_user_approved,
            "status_label": status_label,
        }

        return app

    # -------------------------------------------------------------------------
    # List Applications
    # -------------------------------------------------------------------------
    async def list_applications(
        self,
        user: User,
        filters: dict[str, Any],
        page: int = 1,
        per_page: int = 20,
    ) -> Tuple[list[Application], int]:
        """Return paginated applications filtered by role and optional parameters."""
        query = (
            self.db.query(Application)
            .options(
                joinedload(Application.applicant_info),
                joinedload(Application.business),
                joinedload(Application.assigned_cr),
                joinedload(Application.sales_agent),
                joinedload(Application.customer),
                joinedload(Application.ownership_detail),
            )
        )

        # Role restrictions
        user_role_str = user.role.value if hasattr(user.role, "value") else str(user.role)
        if filters.get("archived"):
            if user_role_str != "admin":
                raise AuthorizationError("Only super administrators can view archived applications.")
            query = query.filter(Application.is_archived.is_(True))
        else:
            query = query.filter(Application.is_archived.is_(False))
        if user_role_str == "customer":
            query = query.filter(Application.customer_id == user.id)
        elif user_role_str == "sales":
            # Sales executive sees applications they initiated on behalf
            query = query.filter(Application.sales_agent_id == user.id)
        elif user_role_str == "accounts":
            # Accounts department reviews applications with payment verification
            # They can view all applications submitted, pending accounts verification, or past verification
            if filters.get("pending_only"):
                query = query.filter(Application.application_status == ApplicationStatus.PENDING_ACCOUNTS_VERIFICATION)
        elif user_role_str == "cr":
            # If not assigned to specific, CR can view business applications or their assigned ones
            if filters.get("assigned_only"):
                query = query.filter(Application.assigned_cr_id == user.id)

        # Field filters
        if filters.get("business_id"):
            b_val = str(filters["business_id"]).strip()
            if b_val.isdigit():
                query = query.filter(Application.business_id == int(b_val))
            else:
                query = query.join(Application.business, isouter=True).filter(Business.code == b_val.upper())
        if filters.get("status"):
            query = query.filter(Application.application_status == filters["status"])
        if filters.get("payment_status"):
            query = query.filter(Application.payment_status == filters["payment_status"])
        if filters.get("assigned_cr_id"):
            query = query.filter(Application.assigned_cr_id == filters["assigned_cr_id"])
        if filters.get("date_from"):
            query = query.filter(Application.application_date >= filters["date_from"])
        if filters.get("date_to"):
            query = query.filter(Application.application_date <= filters["date_to"])

        if filters.get("search"):
            term = f"%{filters['search']}%"
            query = query.join(Application.applicant_info, isouter=True).join(Application.customer, isouter=True).filter(
                or_(
                    Application.application_number.ilike(term),
                    ApplicantInfo.full_name_en.ilike(term),
                    ApplicantInfo.mobile_number.ilike(term),
                    ApplicantInfo.phone_number.ilike(term),
                    ApplicantInfo.nid_number.ilike(term),
                    User.full_name.ilike(term),
                    User.mobile.ilike(term),
                    User.customer_id_number.ilike(term),
                )
            )

        total = query.count()
        offset = (page - 1) * per_page
        items = query.order_by(Application.id.desc()).offset(offset).limit(per_page).all()

        # Ensure approved applications have permanent customer_id_number assigned
        need_commit = False
        for app in items:
            status_val = app.application_status.value if hasattr(app.application_status, "value") else str(app.application_status)
            if status_val == "approved" and app.customer and not app.customer.customer_id_number:
                mobile = (
                    (app.applicant_info.mobile_number if app.applicant_info else None)
                    or app.customer.mobile
                )
                dob = app.applicant_info.date_of_birth if app.applicant_info else None
                cust_id = next_customer_id_number(self.db, mobile, dob)
                app.customer.customer_id_number = cust_id
                if app.customer.customer_profile:
                    app.customer.customer_profile.customer_id_number = cust_id
                need_commit = True
        if need_commit:
            self.db.commit()

        return items, total

    # -------------------------------------------------------------------------
    # Update Application
    # -------------------------------------------------------------------------
    async def update_application(
        self,
        application_id: int,
        data: ApplicationUpdate,
        user: User,
    ) -> Application:
        """Update draft or correction_required applications."""
        app = await self.get_application(application_id, user)
        self._require_active_purchase(app)

        role_str = user.role.value if hasattr(user.role, "value") else str(user.role)
        status_val = (
            app.application_status.value
            if hasattr(app.application_status, "value")
            else str(app.application_status)
        )
        is_draft_or_corr = status_val in ("draft", "correction_required")
        if role_str == 'cr' and status_val == 'approved' and data.payment_detail is not None:
            raise AuthorizationError('Approved payment terms are locked. Use Edit due dates or Record Payment.')
        can_edit = is_draft_or_corr or app.is_edit_unlocked or role_str == "admin"

        if not can_edit:
            raise AuthorizationError(
                f"Application is in '{status_val}' status and locked for editing. Please request edit permission from Admin."
            )
        # Important fields before the edit, for the admin edit history.
        tracked_before = edit_tracking.snapshot(self.db, app)

        # Update declaration if provided
        if data.declaration_accepted is not None:
            app.declaration_accepted = data.declaration_accepted

        # Update business division if changed
        if data.business_id is not None and data.business_id != app.business_id:
            new_biz = self.db.query(Business).filter(Business.id == data.business_id).first()
            if new_biz:
                app.business_id = new_biz.id

        # Update Division Name / Form Type (Phase 1)
        if data.division_name is not None:
            app.division_name = data.division_name or None
        if data.division_name_custom is not None:
            app.division_name_custom = data.division_name_custom or None

        # Update ApplicantInfo
        if data.applicant_info:
            info = self.db.query(ApplicantInfo).filter(ApplicantInfo.application_id == app.id).first()
            if not info:
                info = ApplicantInfo(application_id=app.id)
                self.db.add(info)
            for k, v in _sanitize_applicant_info(data.applicant_info).items():
                setattr(info, k, v)

        # Update BankDetail
        if data.bank_detail:
            bank = self.db.query(BankDetail).filter(BankDetail.application_id == app.id).first()
            if not bank:
                bank = BankDetail(application_id=app.id)
                self.db.add(bank)
            for k, v in _sanitize_bank_detail(data.bank_detail).items():
                setattr(bank, k, v)

        # Update OwnershipDetail
        if data.ownership_detail:
            own = self.db.query(OwnershipDetail).filter(OwnershipDetail.application_id == app.id).first()
            if not own:
                own = OwnershipDetail(application_id=app.id)
                self.db.add(own)
            for k, v in _sanitize_ownership_detail(data.ownership_detail).items():
                setattr(own, k, v)

        # Finalize the application number once the project and package are known.
        # Drafts created before the package step starts get the placeholder 'X'
        # and are renumbered here, before the application is submitted.
        if app.application_status == ApplicationStatus.DRAFT:
            package_for_number = None
            if data.ownership_detail:
                package_for_number = getattr(
                    data.ownership_detail, "package_type", None
                ) or getattr(data.ownership_detail, "package", None)
            if not package_for_number and app.ownership_detail:
                package_for_number = app.ownership_detail.package

            project_part = ""
            business_for_number = (
                self.db.query(Business).filter(Business.id == app.business_id).first()
                if app.business_id
                else None
            )
            if business_for_number:
                project_part = business_for_number.code.upper()
            number_parts = (app.application_number or "").split("-")
            current_project = number_parts[0] if number_parts else ""
            current_package = number_parts[2] if len(number_parts) >= 4 else ""
            expected_package = package_code(package_for_number)

            needs_new_number = bool(project_part and current_project != project_part)
            if package_for_number and current_package != expected_package:
                needs_new_number = True
            if needs_new_number:
                app.application_number = next_application_number(
                    self.db, project_part, package_for_number, app.application_date
                )

        # Update PaymentDetail
        if data.payment_detail:
            pay = self.db.query(PaymentDetail).filter(PaymentDetail.application_id == app.id).first()
            if not pay:
                pay = PaymentDetail(application_id=app.id)
                self.db.add(pay)

            new_pd = _sanitize_payment_detail(data.payment_detail)
            tracked_fields = [
                "booking_money",
                "booking_money_date",
                "booking_installment_count",
                "booking_installment_amount",
                "booking_schedule",
                "number_of_installments",
                "installment_amount",
                "installment_starting_date",
                "installment_schedule",
            ]
            changes = []
            for field in tracked_fields:
                if field in new_pd:
                    old_val = getattr(pay, field, None)
                    new_val = new_pd[field]
                    # Normalize for comparison
                    old_cmp = str(old_val) if old_val is not None else None
                    new_cmp = str(new_val) if new_val is not None else None
                    if old_cmp != new_cmp:
                        changes.append({
                            "field": field,
                            "old": old_val if isinstance(old_val, (list, dict, int, float, str, type(None))) else str(old_val),
                            "new": new_val if isinstance(new_val, (list, dict, int, float, str, type(None))) else str(new_val),
                        })

            for k, v in new_pd.items():
                setattr(pay, k, v)

            if changes:
                self.db.add(
                    AuditLog(
                        user_id=user.id,
                        action="payment_schedule_updated",
                        entity_type="application",
                        entity_id=str(app.id),
                        metadata={
                            "application_number": app.application_number,
                            "changed_by_name": user.full_name,
                            "changed_by_role": user.role.value,
                            "changes": changes,
                        },
                    )
                )

        # Update Nominees
        if data.nominees is not None:
            self.db.query(Nominee).filter(Nominee.application_id == app.id).delete()
            for idx, nom in enumerate(data.nominees, 1):
                nom_dict = nom if isinstance(nom, dict) else (nom.model_dump() if hasattr(nom, "model_dump") else getattr(nom, "__dict__", {}))
                name_val = nom_dict.get("name") or nom_dict.get("full_name") or ""
                rel_val = nom_dict.get("relationship") or nom_dict.get("relation") or ""
                nid_val = nom_dict.get("nid_or_passport") or nom_dict.get("nid_number") or None
                cell_val = nom_dict.get("cell_number") or nom_dict.get("mobile_number") or None
                dob_val = parse_optional_date(nom_dict.get("date_of_birth"))
                if name_val or rel_val:
                    new_nom = Nominee(
                        application_id=app.id,
                        nominee_number=idx,
                        name=name_val,
                        relationship=rel_val,
                        father_or_husband_name=nom_dict.get("father_or_husband_name"),
                        nid_or_passport=nid_val,
                        cell_number=cell_val,
                        date_of_birth=dob_val,
                    )
                    self.db.add(new_nom)

        app.updated_at = datetime.now(timezone.utc)

        self._audit.log(
            user_id=user.id,
            action="application.updated",
            entity_type="application",
            entity_id=str(app.id),
            metadata=edit_tracking.edit_metadata(self.db, app, tracked_before),
        )

        self.db.commit()
        self.db.refresh(app)
        return app

    # -------------------------------------------------------------------------
    # Update Payment Schedule (CR / Admin Direct Edit with Audit Trail)
    # -------------------------------------------------------------------------
    async def update_payment_schedule(
        self, application_id: int | str, data: PaymentDetailCreate, user: User
    ) -> Application:
        """Allow CR or Admin to update booking/installment dates and amounts with full audit log."""
        if user.role not in (UserRole.cr, UserRole.admin, UserRole.subadmin):
            raise AuthorizationError("Only CR Officers and Administrators can edit payment schedules.")

        app = await self.get_application(application_id, user)
        pay = self.db.query(PaymentDetail).filter(PaymentDetail.application_id == app.id).first()
        if not pay:
            pay = PaymentDetail(application_id=app.id)
            self.db.add(pay)

        new_pd = _sanitize_payment_detail(data)
        if user.role == UserRole.cr:
            if set(new_pd) - {'booking_schedule', 'installment_schedule'}:
                raise AuthorizationError('Only installment due dates can be changed here.')
            for field, rows in new_pd.items():
                original = getattr(pay, field) or []
                if rows is None or len(rows) != len(original) or any(
                    r['installment_no'] != old.get('installment_no', i + 1)
                    or r['amount'] != float(old.get('amount') or 0)
                    for i, (r, old) in enumerate(zip(rows, original))
                ):
                    raise AuthorizationError('Installment numbers and planned amounts are locked.')
        tracked_fields = [
            "booking_money",
            "booking_money_date",
            "booking_installment_count",
            "booking_installment_amount",
            "booking_schedule",
            "number_of_installments",
            "installment_amount",
            "installment_starting_date",
            "installment_schedule",
        ]
        changes = []
        for field in tracked_fields:
            if field in new_pd:
                old_val = getattr(pay, field, None)
                new_val = new_pd[field]
                old_cmp = str(old_val) if old_val is not None else None
                new_cmp = str(new_val) if new_val is not None else None
                if old_cmp != new_cmp:
                    changes.append({
                        "field": field,
                        "old": old_val if isinstance(old_val, (list, dict, int, float, str, type(None))) else str(old_val),
                        "new": new_val if isinstance(new_val, (list, dict, int, float, str, type(None))) else str(new_val),
                    })

        for k, v in new_pd.items():
            setattr(pay, k, v)

        if changes:
            self.db.add(
                AuditLog(
                    user_id=user.id,
                    action="payment_schedule_updated",
                    entity_type="application",
                    entity_id=str(app.id),
                    metadata={
                        "application_number": app.application_number,
                        "changed_by_name": user.full_name,
                        "changed_by_role": user.role.value,
                        "changes": changes,
                    },
                )
            )

        self.db.commit()
        self.db.refresh(app)
        return app

    # -------------------------------------------------------------------------
    # Submit Application
    # -------------------------------------------------------------------------
    async def submit_application(
        self, application_id: int, user: User, declaration_accepted: Optional[bool] = None
    ) -> Application:
        """Submit completed application for review with strict completeness checks."""
        app = await self.get_application(application_id, user)
        self._require_active_purchase(app)

        # Update declaration_accepted on the application if passed in submit request
        if declaration_accepted is not None:
            app.declaration_accepted = declaration_accepted
            self.db.commit()
            self.db.refresh(app)

        role_str = user.role.value if hasattr(user.role, "value") else str(user.role)
        status_val = (
            app.application_status.value
            if hasattr(app.application_status, "value")
            else str(app.application_status)
        )
        is_submittable = status_val in ("draft", "correction_required") or app.is_edit_unlocked or role_str == "admin"
        if not is_submittable:
            raise ValidationError(
                f"Cannot submit application in '{status_val}' status."
            )

        if not app.declaration_accepted:
            raise ValidationError("You must accept the terms declaration before submitting.")

        # ------------------------------------------------------------------
        # Phase 1 completeness validation
        # Required: core applicant identity, Division Name/Form Type,
        # Ownership & Price, Payment Plan, and the declaration.
        # Optional in Phase 1: NID/Passport, Designation, Bank Details,
        # Nominees, Profession/Occupation, Documents (these belong to Phase 2).
        # ------------------------------------------------------------------
        missing: list[str] = []
        if not (app.division_name and app.division_name.strip()):
            missing.append("Division Name / Form Type")
        elif (
            str(app.division_name).strip().lower() == "others"
            and not (app.division_name_custom and app.division_name_custom.strip())
        ):
            missing.append("Custom Division / Form Type")

        info = app.applicant_info
        if not info:
            missing.append("Applicant Personal Details")
        else:
            if not (info.full_name_en and info.full_name_en.strip()):
                missing.append("Full Name (English)")
            if not (info.full_name_bn and info.full_name_bn.strip()):
                missing.append("Full Name (Bangla)")
            if not (info.father_name and info.father_name.strip()):
                missing.append("Father's Name")
            if not (info.mother_name and info.mother_name.strip()):
                missing.append("Mother's Name")
            if not (info.present_address and info.present_address.strip()):
                missing.append("Present Address")
            if not (info.permanent_address and info.permanent_address.strip()):
                missing.append("Permanent Address")
            if not (info.mobile_number and info.mobile_number.strip()):
                missing.append("Mobile Number")
            if not info.date_of_birth:
                missing.append("Date of Birth")
            if not (info.nationality and info.nationality.strip()):
                missing.append("Nationality")
            if not (info.religion and info.religion.strip()):
                missing.append("Religion")
            # NID/Passport is OPTIONAL in Phase 1. If not provided here, it
            # becomes mandatory when Phase 2 is submitted.

        own = app.ownership_detail
        if not own:
            missing.append("Ownership Details")
        else:
            if not (own.package or own.number_of_ownership):
                missing.append("Ownership Package / Shares")

        if not app.payment_detail:
            missing.append("Payment Plan")

        if missing:
            raise ValidationError(
                "Cannot submit Phase 1. The following fields are required: "
                + ", ".join(missing)
            )

        old_status = app.application_status
        # Remember which edit request this resubmission closes (for the edit history).
        closing_request_id = edit_tracking.active_edit_request_id(self.db, app)
        app.application_status = ApplicationStatus.SUBMITTED
        app.is_edit_unlocked = False  # Lock application after submission
        app.submitted_at = datetime.now(timezone.utc)

        role_label = user.role.value if hasattr(user.role, "value") else str(user.role)
        if not app.assigned_cr_id and role_label == "cr":
            app.assigned_cr_id = user.id
        self._record_history(
            app.id,
            old_status,
            ApplicationStatus.SUBMITTED,
            user.id,
            f"Submitted by {role_label.upper()} ({user.full_name}). Locked for editing.",
        )

        self._audit.log(
            user_id=user.id,
            action="application.submitted",
            entity_type="application",
            entity_id=str(app.id),
            metadata={"edit_request_id": closing_request_id} if closing_request_id else None,
        )

        self.db.commit()
        self.db.refresh(app)

        # In-app notifications
        try:
            InAppNotificationService.notify(
                db=self.db,
                role="cr",
                title="New Application Submitted",
                message=f"Application #{app.application_number} has been submitted and is ready for review.",
                type="submission",
                link_url=f"/cr/applications/{app.id}",
                application_id=app.id,
            )
            InAppNotificationService.notify(
                db=self.db,
                role="admin",
                title="Application Submitted",
                message=f"Application #{app.application_number} submitted by {user.full_name} ({role_label.upper()}).",
                type="submission",
                link_url=f"/cr/applications/{app.id}",
                application_id=app.id,
            )
            InAppNotificationService.notify(
                db=self.db,
                role="subadmin",
                title="Application Submitted",
                message=f"Application #{app.application_number} submitted by {user.full_name} ({role_label.upper()}).",
                type="submission",
                link_url=f"/cr/applications/{app.id}",
                application_id=app.id,
            )
            InAppNotificationService.notify(
                db=self.db,
                user_id=app.customer_id,
                title="Application Submitted Successfully",
                message=f"Your application #{app.application_number} has been submitted for review.",
                type="submission",
                link_url="/customer/dashboard",
                application_id=app.id,
            )
            if app.sales_agent_id:
                InAppNotificationService.notify(
                    db=self.db,
                    user_id=app.sales_agent_id,
                    title="Client Application Submitted",
                    message=f"Application #{app.application_number} for your client has been submitted by {user.full_name}.",
                    type="submission",
                    link_url="/sales/dashboard",
                    application_id=app.id,
                )
        except Exception as exc:
            logger.warning("Failed to dispatch in-app notification on submit: %s", exc)

        return app

    # -------------------------------------------------------------------------
    # Phase 2 – Profession/Occupation, Nominees, Documents (Deed of Agreement)
    # -------------------------------------------------------------------------
    def _sync_nominees(self, app: Application, nominees: list[Any]) -> None:
        """Replace all nominees for an application with the supplied list."""
        self.db.query(Nominee).filter(Nominee.application_id == app.id).delete()
        for idx, nom in enumerate(nominees, 1):
            nom_dict = (
                nom
                if isinstance(nom, dict)
                else (nom.model_dump() if hasattr(nom, "model_dump") else getattr(nom, "__dict__", {}))
            )
            name_val = nom_dict.get("name") or nom_dict.get("full_name") or ""
            rel_val = nom_dict.get("relationship") or nom_dict.get("relation") or ""
            nid_val = nom_dict.get("nid_or_passport") or nom_dict.get("nid_number") or None
            cell_val = nom_dict.get("cell_number") or nom_dict.get("mobile_number") or None
            dob_val = parse_optional_date(nom_dict.get("date_of_birth"))
            if name_val or rel_val or nid_val or cell_val:
                self.db.add(
                    Nominee(
                        application_id=app.id,
                        nominee_number=idx,
                        name=name_val,
                        relationship=rel_val,
                        father_or_husband_name=nom_dict.get("father_or_husband_name"),
                        nid_or_passport=nid_val,
                        cell_number=cell_val,
                        date_of_birth=dob_val,
                    )
                )

    async def update_phase2(
        self, application_id: int, data: Phase2Update, user: User
    ) -> Application:
        """Update Phase 2 details anytime (e.g. at the Deed of Agreement).

        This intentionally bypasses the Phase 1 edit lock so the CR officer can
        complete Phase 2 even after the Phase 1 application is approved.
        """
        role_str = user.role.value if hasattr(user.role, "value") else str(user.role)
        if role_str not in ("cr", "admin", "subadmin"):
            raise AuthorizationError(
                "Only CR officers and Administrators can update Phase 2 details."
            )

        app = await self.get_application(application_id, user)
        self._require_active_purchase(app)
        if str(app.phase2_status) == "approved":
            raise ValidationError("Phase 2 is already approved and can no longer be edited.")
        tracked_before = edit_tracking.snapshot(self.db, app)

        if data.applicant_info:
            info = (
                self.db.query(ApplicantInfo)
                .filter(ApplicantInfo.application_id == app.id)
                .first()
            )
            if not info:
                info = ApplicantInfo(application_id=app.id)
                self.db.add(info)
            for k, v in _sanitize_applicant_info(data.applicant_info).items():
                setattr(info, k, v)

        if data.nominees is not None:
            self._sync_nominees(app, data.nominees)

        if data.declaration_accepted is not None:
            app.declaration_accepted = data.declaration_accepted

        # If Phase 2 was returned for correction, saving puts it back in draft.
        if str(app.phase2_status) in ("rejected", "correction_required"):
            app.phase2_status = "draft"
            app.phase2_rejection_reason = None

        app.updated_at = datetime.now(timezone.utc)
        self._audit.log(
            user_id=user.id,
            action="application.phase2_updated",
            entity_type="application",
            entity_id=str(app.id),
            metadata=edit_tracking.edit_metadata(self.db, app, tracked_before),
        )
        self.db.commit()
        self.db.refresh(app)
        return app

    async def submit_phase2(
        self, application_id: int, user: User, declaration_accepted: Optional[bool] = None
    ) -> Application:
        """Submit Phase 2 for Subadmin/Admin approval (no Accounts step)."""
        role_str = user.role.value if hasattr(user.role, "value") else str(user.role)
        if role_str not in ("cr", "admin", "subadmin"):
            raise AuthorizationError(
                "Only CR officers and Administrators can submit Phase 2."
            )

        app = await self.get_application(application_id, user)
        self._require_active_purchase(app)
        if declaration_accepted is not None:
            app.declaration_accepted = declaration_accepted

        phase_status = str(app.phase2_status)
        if phase_status in ("submitted", "under_review", "approved"):
            raise ValidationError(
                f"Phase 2 is already '{phase_status}' and cannot be submitted again."
            )

        # Conditional NID/Passport rule: if Phase 1 did not capture it, it must
        # be supplied before Phase 2 can be submitted.
        info = app.applicant_info
        has_nid = bool(info and info.nid_number and info.nid_number.strip())
        has_passport = bool(info and info.passport_number and info.passport_number.strip())
        if not (has_nid or has_passport):
            raise ValidationError(
                "NID or Passport Number is required to submit Phase 2 because it was not provided during Phase 1."
            )

        # Nominee information is mandatory for Phase 2.
        def _filled(value: object) -> bool:
            return bool(value and str(value).strip())

        has_complete_nominee = any(
            _filled(nominee.name)
            and _filled(nominee.relationship)
            and _filled(nominee.nid_or_passport)
            and _filled(nominee.cell_number)
            for nominee in (app.nominees or [])
        )
        if not has_complete_nominee:
            raise ValidationError(
                "At least one nominee with full name, relationship, NID/Passport and cell number "
                "is required to submit Phase 2."
            )

        # Customer and nominee identity documents/photographs are mandatory.
        documents = (
            self.db.query(Document)
            .filter(Document.application_id == app.id)
            .all()
        )

        def _enum_value(value: object) -> str:
            return str(value.value if hasattr(value, "value") else value).lower()

        usable_doc_types = {
            _enum_value(document.document_type)
            for document in documents
            if _enum_value(document.verification_status) != "rejected"
        }
        missing_documents: list[str] = []
        if not ({"nid_front", "passport"} & usable_doc_types):
            missing_documents.append("Customer NID/Passport")
        if not ({"applicant_photo", "photograph", "profile_photo"} & usable_doc_types):
            missing_documents.append("Customer Photograph")
        if not ({"nominee_nid", "nominee_nid_front"} & usable_doc_types):
            missing_documents.append("Nominee NID")
        if "nominee_photo" not in usable_doc_types:
            missing_documents.append("Nominee Photograph")
        if missing_documents:
            raise ValidationError(
                "Upload the required Phase 2 documents before submitting: "
                + ", ".join(missing_documents)
                + "."
            )

        app.phase2_status = "submitted"
        app.phase2_submitted_at = datetime.now(timezone.utc)
        app.phase2_rejection_reason = None
        app.updated_at = datetime.now(timezone.utc)
        self._audit.log(
            user_id=user.id,
            action="application.phase2_submitted",
            entity_type="application",
            entity_id=str(app.id),
        )
        self.db.commit()
        self.db.refresh(app)

        # Notify Subadmin/Admin reviewers + CR + customer.
        try:
            InAppNotificationService.notify(
                db=self.db,
                role="admin",
                title="Phase 2 Submitted for Approval",
                message=f"Phase 2 for application #{app.application_number} was submitted and awaits approval.",
                type="submission",
                link_url=f"/cr/applications/{app.id}",
                application_id=app.id,
            )
            InAppNotificationService.notify(
                db=self.db,
                role="subadmin",
                title="Phase 2 Submitted for Approval",
                message=f"Phase 2 for application #{app.application_number} awaits your approval.",
                type="submission",
                link_url=f"/cr/applications/{app.id}",
                application_id=app.id,
            )
            InAppNotificationService.notify(
                db=self.db,
                role="cr",
                title="Phase 2 Submitted",
                message=f"Phase 2 for application #{app.application_number} has been submitted for approval.",
                type="submission",
                link_url=f"/cr/applications/{app.id}",
                application_id=app.id,
            )
            InAppNotificationService.notify(
                db=self.db,
                user_id=app.customer_id,
                title="Application Phase 2 Submitted",
                message=f"Phase 2 of your application #{app.application_number} has been submitted for approval.",
                type="submission",
                link_url="/customer/dashboard",
                application_id=app.id,
            )
        except Exception as exc:
            logger.warning("Failed to dispatch Phase 2 submit notifications: %s", exc)

        return app

    async def review_phase2(
        self, application_id: int, data: Phase2ReviewRequest, user: User
    ) -> Application:
        """Approve/reject Phase 2. Only Subadmin/Admin may review; no Accounts step."""
        role_str = user.role.value if hasattr(user.role, "value") else str(user.role)
        if role_str not in ("admin", "subadmin"):
            raise AuthorizationError(
                "Only Administrators and Subadmins can review Phase 2."
            )

        app = await self.get_application(application_id, user)
        self._require_active_purchase(app)
        phase_status = str(app.phase2_status)
        if phase_status not in ("submitted", "under_review", "correction_required", "rejected"):
            raise ValidationError(
                f"Phase 2 cannot be reviewed from status '{phase_status}'."
            )

        action = (data.action or "").strip().lower()
        reason = (data.reason or "").strip() or None
        if action == "approve":
            new_status = "approved"
        elif action in ("reject", "rejected"):
            new_status = "rejected"
        elif action in ("correction_required", "correction", "request_correction"):
            new_status = "correction_required"
        elif action in ("under_review", "review"):
            new_status = "under_review"
        else:
            raise ValidationError(
                "Invalid Phase 2 action. Use approve, reject, correction_required, or under_review."
            )

        if new_status in ("rejected", "correction_required") and not reason:
            raise ValidationError(
                "A reason is required when rejecting Phase 2 or requesting correction."
            )

        app.phase2_status = new_status
        app.phase2_reviewed_by_id = user.id
        app.phase2_reviewed_at = datetime.now(timezone.utc)
        app.phase2_rejection_reason = reason if new_status in ("rejected", "correction_required") else None
        app.updated_at = datetime.now(timezone.utc)

        self._audit.log(
            user_id=user.id,
            action=f"application.phase2_{new_status}",
            entity_type="application",
            entity_id=str(app.id),
            metadata={"phase2_status": new_status, "reason": reason},
        )
        self.db.commit()
        self.db.refresh(app)

        try:
            if new_status == "approved":
                title = "Phase 2 Approved"
                message = f"Phase 2 of application #{app.application_number} has been approved by {user.full_name}."
            elif new_status == "rejected":
                title = "Phase 2 Rejected"
                message = f"Phase 2 of application #{app.application_number} was rejected: {reason}"
            elif new_status == "correction_required":
                title = "Phase 2 Correction Required"
                message = f"Phase 2 of application #{app.application_number} requires correction: {reason}"
            else:
                title = "Phase 2 Under Review"
                message = f"Phase 2 of application #{app.application_number} is under review."

            InAppNotificationService.notify(
                db=self.db,
                role="cr",
                title=title,
                message=message,
                type="approval",
                link_url=f"/cr/applications/{app.id}",
                application_id=app.id,
            )
            InAppNotificationService.notify(
                db=self.db,
                user_id=app.customer_id,
                title=title,
                message=message,
                type="approval",
                link_url="/customer/dashboard",
                application_id=app.id,
            )
            if app.sales_agent_id:
                InAppNotificationService.notify(
                    db=self.db,
                    user_id=app.sales_agent_id,
                    title=title,
                    message=message,
                    type="approval" if new_status == "approved" else "rejection",
                    link_url="/sales/dashboard",
                    application_id=app.id,
                )
        except Exception as exc:
            logger.warning("Failed to dispatch Phase 2 review notifications: %s", exc)

        return app

    # -------------------------------------------------------------------------
    # Application Edit Requests (Permission Request)
    # -------------------------------------------------------------------------
    async def create_edit_request(
        self,
        application_id: int,
        user: User,
        reason: str,
        requested_changes: Optional[str] = None,
    ) -> ApplicationEditRequest:
        """Submit request to unlock/edit application."""
        app = await self.get_application(application_id, user)
        role_str = user.role.value if hasattr(user.role, "value") else str(user.role)

        # Check existing pending request
        pending = (
            self.db.query(ApplicationEditRequest)
            .filter(
                ApplicationEditRequest.application_id == app.id,
                ApplicationEditRequest.status == EditRequestStatus.PENDING,
            )
            .first()
        )
        if pending:
            raise ValidationError("An edit request is already pending review by Admin for this application.")

        req = ApplicationEditRequest(
            application_id=app.id,
            requested_by_id=user.id,
            requester_role=role_str,
            reason=reason.strip(),
            status=EditRequestStatus.PENDING,
        )
        self.db.add(req)
        self.db.commit()
        self.db.refresh(req)

        # In-app notification to Admin, Subadmin and CR
        try:
            InAppNotificationService.notify(
                db=self.db,
                role="admin",
                title="Edit Permission Requested",
                message=f"{user.full_name} ({role_str.upper()}) requested permission to edit application #{app.application_number}: {reason}",
                type="edit_request",
                link_url=f"/cr/applications/{app.id}",
                application_id=app.id,
            )
            InAppNotificationService.notify(
                db=self.db,
                role="subadmin",
                title="Edit Permission Requested",
                message=f"{user.full_name} ({role_str.upper()}) requested permission to edit application #{app.application_number}: {reason}",
                type="edit_request",
                link_url=f"/cr/applications/{app.id}",
                application_id=app.id,
            )
            InAppNotificationService.notify(
                db=self.db,
                role="cr",
                title="Edit Permission Requested",
                message=f"Application #{app.application_number} edit permission requested by {user.full_name}: {reason}",
                type="edit_request",
                link_url=f"/cr/applications/{app.id}",
                application_id=app.id,
            )
        except Exception as exc:
            logger.warning("Failed to dispatch in-app notification for edit request: %s", exc)

        return req


    # -------------------------------------------------------------------------
    # Update Status (Workflow State Machine)
    # -------------------------------------------------------------------------
    async def update_status(
        self,
        application_id: int,
        data: StatusUpdateRequest,
        user: User,
    ) -> Application:
        """Validate and transition application status through strict state machine."""
        app = await self.get_application(application_id, user)
        self.db.refresh(app, attribute_names=["application_status", "assigned_cr_id"], with_for_update=True)
        current_status_val = app.application_status.value
        target_status_val = data.new_status.lower()

        if target_status_val in ("on_hold", "cancelled", "resume"):
            return self._manage_application_status(app, target_status_val, data.reason, user)

        # Validate transition is permitted
        allowed = VALID_TRANSITIONS.get(current_status_val, [])
        if target_status_val not in allowed:
            raise InvalidStatusTransitionError(
                f"Invalid transition from '{current_status_val}' to '{target_status_val}'. Allowed: {allowed}"
            )

        user_role_str = user.role.value if hasattr(user.role, "value") else str(user.role)

        # Validate user role can make this transition
        permitted_roles = TRANSITION_PERMISSIONS.get(target_status_val, [])
        if user_role_str not in permitted_roles:
            raise AuthorizationError(
                f"Role '{user_role_str}' is not authorized to transition to '{target_status_val}'."
            )

        old_status = app.application_status
        is_fully_approved_now = False
        approval_log_msg = data.reason

        if target_status_val == "approved":
            # Strict enforcement: Cannot approve application until Accounts Department has verified the money receipt
            if not app.accounts_verified_at:
                raise ValidationError(
                    "Application cannot be approved yet. Accounts Department clearance/verification of the Money Receipt is required first."
                )

            if user_role_str == "admin":
                # Super Admin 1-Click Master Approval - always approves immediately!
                is_fully_approved_now = True
                superadmin_approval = ApplicationApproval(
                    application_id=app.id,
                    approved_by_id=user.id,
                    role="admin",
                    custom_role_name="System Administrator",
                    notes=data.reason or "Super Admin 1-Click Master Approval",
                )
                self.db.add(superadmin_approval)
                self.db.flush()
            elif user_role_str == "subadmin":
                # Check if this subadmin already approved
                already_approved = (
                    self.db.query(ApplicationApproval)
                    .filter(
                        ApplicationApproval.application_id == app.id,
                        ApplicationApproval.approved_by_id == user.id,
                    )
                    .first()
                )
                if already_approved:
                    raise ConflictError("You have already recorded your approval for this application.")

                custom_role = user.custom_role_name or user.designation or "Subadmin"
                subadmin_apprv = ApplicationApproval(
                    application_id=app.id,
                    approved_by_id=user.id,
                    role="subadmin",
                    custom_role_name=custom_role,
                    notes=data.reason or "Approved by Subadmin",
                )
                self.db.add(subadmin_apprv)
                self.db.flush()

                # Calculate quorum requirement: max 2 subadmins if multiple exist
                active_subadmins_count = (
                    self.db.query(func.count(User.id))
                    .filter(User.role == UserRole.subadmin, User.is_active == True)
                    .scalar()
                    or 0
                )
                required_quorum = min(active_subadmins_count, 2) if active_subadmins_count > 0 else 1

                subadmin_approvals_count = (
                    self.db.query(func.count(func.distinct(ApplicationApproval.approved_by_id)))
                    .filter(
                        ApplicationApproval.application_id == app.id,
                        ApplicationApproval.role == "subadmin",
                    )
                    .scalar()
                    or 0
                )

                if subadmin_approvals_count >= required_quorum:
                    is_fully_approved_now = True
                    approval_log_msg = f"Full Approval Quorum Reached ({subadmin_approvals_count}/{required_quorum} Subadmin Approvals)."
                else:
                    is_fully_approved_now = False
                    approval_log_msg = f"Approval logged by {user.full_name} ({custom_role}). Quorum progress: {subadmin_approvals_count}/{required_quorum} received."
        else:
            # Other transitions (under_review, correction_required, etc.)
            new_status_enum = ApplicationStatus(target_status_val)
            app.application_status = new_status_enum

            # If accounts approves (moving to under_review from pending_accounts_verification)
            if current_status_val == "pending_accounts_verification" and target_status_val == "under_review":
                app.accounts_verified_by_id = user.id
                app.accounts_verified_at = datetime.now(timezone.utc)
                app.accounts_rejection_reason = None
            elif target_status_val == "payment_correction_required":
                app.accounts_rejection_reason = data.reason or "Payment correction required by Accounts."
                app.accounts_verified_at = None

        if target_status_val == "approved":
            if is_fully_approved_now:
                new_status_enum = ApplicationStatus.APPROVED
                app.application_status = new_status_enum
            else:
                # Quorum not reached yet: application remains active in review
                new_status_enum = ApplicationStatus.UNDER_REVIEW
                app.application_status = new_status_enum

        app.updated_at = datetime.now(timezone.utc)

        # Generate and assign Customer ID only when application is FULLY APPROVED
        customer = None
        if new_status_enum == ApplicationStatus.APPROVED:
            customer = self.db.query(User).filter(User.id == app.customer_id).first()
            if customer and not customer.customer_id_number:
                mobile = (
                    (app.applicant_info.mobile_number if app.applicant_info else None)
                    or customer.mobile
                )
                dob = app.applicant_info.date_of_birth if app.applicant_info else None
                cust_id = next_customer_id_number(self.db, mobile, dob)

                customer.customer_id_number = cust_id
                if customer.customer_profile:
                    customer.customer_profile.customer_id_number = cust_id

                self._audit.log(
                    user_id=user.id,
                    action="customer.id_assigned",
                    entity_type="user",
                    entity_id=str(customer.id),
                    metadata={"customer_id_number": cust_id, "application_id": app.id},
                )

        self._record_history(
            app.id,
            old_status,
            new_status_enum,
            user.id,
            approval_log_msg,
        )

        self._audit.log(
            user_id=user.id,
            action=f"application.status_{new_status_enum.value}",
            entity_type="application",
            entity_id=str(app.id),
            metadata={"from": current_status_val, "to": new_status_enum.value, "reason": approval_log_msg},
        )
        # Share units are issued on approval and voided on rejection.
        ShareUnitService(self.db).sync_safely(app)

        self.db.commit()
        self.db.refresh(app)

        # In-app notifications
        try:
            if new_status_enum == ApplicationStatus.APPROVED:
                cust_num_info = f" Customer ID: {customer.customer_id_number}." if (customer and getattr(customer, "customer_id_number", None)) else ""
                InAppNotificationService.notify(
                    db=self.db,
                    user_id=app.customer_id,
                    title="Application Approved!",
                    message=f"Congratulations! Your application #{app.application_number} has been approved.{cust_num_info}",
                    type="approval",
                    link_url="/customer/dashboard",
                    application_id=app.id,
                )
                if app.sales_agent_id:
                    InAppNotificationService.notify(
                        db=self.db,
                        user_id=app.sales_agent_id,
                        title="Client Application Approved",
                        message=f"Application #{app.application_number} has been approved.",
                        type="approval",
                        link_url="/sales/dashboard",
                        application_id=app.id,
                    )
                InAppNotificationService.notify(
                    db=self.db,
                    role="cr",
                    title="Application Approved",
                    message=f"Application #{app.application_number} was approved.",
                    type="approval",
                    link_url=f"/cr/applications/{app.id}",
                    application_id=app.id,
                )
                if user_role_str == "subadmin":
                    # Let Admin know the Subadmin quorum has completed the approval.
                    InAppNotificationService.notify(
                        db=self.db,
                        role="admin",
                        title="Application Fully Approved",
                        message=f"Application #{app.application_number} completed Subadmin approval quorum and is now fully approved.",
                        type="approval",
                        link_url=f"/cr/applications/{app.id}",
                        application_id=app.id,
                    )
            elif target_status_val == "approved" and not is_fully_approved_now:
                # Notify Super Admin and other Subadmins about partial approval progress
                InAppNotificationService.notify(
                    db=self.db,
                    role="admin",
                    title="Subadmin Approval Logged",
                    message=f"Application #{app.application_number} received approval from {user.full_name} ({user.custom_role_name or 'Subadmin'}). Awaiting 2nd Subadmin approval to complete.",
                    type="approval",
                    link_url=f"/cr/applications/{app.id}",
                    application_id=app.id,
                )
                InAppNotificationService.notify(
                    db=self.db,
                    role="subadmin",
                    title="Subadmin Approval Logged",
                    message=f"Application #{app.application_number} received approval from {user.full_name} ({user.custom_role_name or 'Subadmin'}). Awaiting 2nd Subadmin approval to complete.",
                    type="approval",
                    link_url=f"/cr/applications/{app.id}",
                    application_id=app.id,
                )

            elif new_status_enum == ApplicationStatus.PAYMENT_CORRECTION_REQUIRED:
                msg = f"Payment for application #{app.application_number} requires correction: {data.reason or 'Please review the money receipt and update payment details.'}"
                InAppNotificationService.notify(
                    db=self.db,
                    user_id=app.customer_id,
                    title="Payment Correction Required",
                    message=msg,
                    type="correction_required",
                    link_url="/customer/dashboard",
                    application_id=app.id,
                )
                if app.sales_agent_id:
                    InAppNotificationService.notify(
                        db=self.db,
                        user_id=app.sales_agent_id,
                        title="Payment Correction Required",
                        message=msg,
                        type="correction_required",
                        link_url="/sales/dashboard",
                        application_id=app.id,
                    )
                if app.assigned_cr_id:
                    InAppNotificationService.notify(
                        db=self.db,
                        user_id=app.assigned_cr_id,
                        title="Payment Correction Required",
                        message=msg,
                        type="correction_required",
                        link_url=f"/cr/applications/{app.id}",
                        application_id=app.id,
                    )

            elif new_status_enum == ApplicationStatus.CORRECTION_REQUIRED:
                msg = f"Application #{app.application_number} requires correction: {data.reason or 'Please review remarks and update details.'}"
                InAppNotificationService.notify(
                    db=self.db,
                    user_id=app.customer_id,
                    title="Correction Required",
                    message=msg,
                    type="correction_required",
                    link_url=f"/customer/apply?application_id={app.id}",
                    application_id=app.id,
                )
                if app.sales_agent_id:
                    InAppNotificationService.notify(
                        db=self.db,
                        user_id=app.sales_agent_id,
                        title="Application Correction Required",
                        message=msg,
                        type="correction_required",
                        link_url="/sales/dashboard",
                        application_id=app.id,
                    )
                if app.assigned_cr_id:
                    InAppNotificationService.notify(
                        db=self.db,
                        user_id=app.assigned_cr_id,
                        title="Correction Requested",
                        message=msg,
                        type="correction_required",
                        link_url=f"/cr/applications/{app.id}",
                        application_id=app.id,
                    )

            elif new_status_enum == ApplicationStatus.DOCUMENTS_REQUIRED:
                doc_msg = f"Additional documents required for application #{app.application_number}: {data.reason or 'Please review requested documents.'}"
                InAppNotificationService.notify(
                    db=self.db,
                    user_id=app.customer_id,
                    title="Documents Required",
                    message=doc_msg,
                    type="documents_required",
                    link_url=f"/customer/apply?application_id={app.id}",
                    application_id=app.id,
                )
                if app.sales_agent_id:
                    InAppNotificationService.notify(
                        db=self.db,
                        user_id=app.sales_agent_id,
                        title="Client Documents Required",
                        message=doc_msg,
                        type="documents_required",
                        link_url="/sales/dashboard",
                        application_id=app.id,
                    )
                if app.assigned_cr_id:
                    InAppNotificationService.notify(
                        db=self.db,
                        user_id=app.assigned_cr_id,
                        title="Documents Required",
                        message=doc_msg,
                        type="documents_required",
                        link_url=f"/cr/applications/{app.id}",
                        application_id=app.id,
                    )

            elif new_status_enum == ApplicationStatus.REJECTED:
                InAppNotificationService.notify(
                    db=self.db,
                    user_id=app.customer_id,
                    title="Application Rejected",
                    message=f"Application #{app.application_number} has been rejected: {data.reason or 'Contact support for details.'}",
                    type="rejection",
                    link_url="/customer/dashboard",
                    application_id=app.id,
                )
                if app.sales_agent_id:
                    InAppNotificationService.notify(
                        db=self.db,
                        user_id=app.sales_agent_id,
                        title="Client Application Rejected",
                        message=f"Application #{app.application_number} was rejected: {data.reason or ''}",
                        type="rejection",
                        link_url="/sales/dashboard",
                        application_id=app.id,
                    )
                if app.assigned_cr_id:
                    InAppNotificationService.notify(
                        db=self.db,
                        user_id=app.assigned_cr_id,
                        title="Application Rejected",
                        message=f"Application #{app.application_number} was rejected: {data.reason or ''}",
                        type="rejection",
                        link_url=f"/cr/applications/{app.id}",
                        application_id=app.id,
                    )

            elif new_status_enum == ApplicationStatus.PENDING_ACCOUNTS_VERIFICATION:
                InAppNotificationService.notify(
                    db=self.db,
                    role="accounts",
                    title="Payment Verification Required",
                    message=f"Application #{app.application_number} is awaiting Accounts verification of the money receipt.",
                    type="payment_verification",
                    link_url="/accounts/dashboard",
                    application_id=app.id,
                )

            elif new_status_enum == ApplicationStatus.UNDER_REVIEW:
                InAppNotificationService.notify(
                    db=self.db,
                    user_id=app.customer_id,
                    title="Application Under Review",
                    message=f"Your application #{app.application_number} is currently under CR review.",
                    type="status_change",
                    link_url="/customer/dashboard",
                    application_id=app.id,
                )
        except Exception as exc:
            logger.warning("Failed to dispatch in-app notification on status change: %s", exc)

        return app

    @staticmethod
    def _require_active_purchase(app: Application) -> None:
        if app.application_status in INACTIVE_PURCHASE_STATUSES:
            raise ValidationError("This application is on hold or cancelled and cannot be processed.")

    def _manage_application_status(
        self, app: Application, action: str, reason: Optional[str], user: User,
    ) -> Application:
        if user.role not in (UserRole.cr, UserRole.admin, UserRole.subadmin):
            raise AuthorizationError("Only CR and administrators can manage this application status.")
        if user.role == UserRole.cr and app.assigned_cr_id not in (None, user.id):
            raise AuthorizationError("Only the assigned CR officer can manage this application.")
        previous = app.application_status
        if previous == ApplicationStatus.CANCELLED:
            raise InvalidStatusTransitionError("Cancelled applications cannot be reopened.")
        if action == "resume":
            if previous != ApplicationStatus.ON_HOLD:
                raise InvalidStatusTransitionError("Only applications on hold can be resumed.")
            hold = (
                self.db.query(ApplicationStatusHistory)
                .filter_by(application_id=app.id, new_status=ApplicationStatus.ON_HOLD)
                .order_by(ApplicationStatusHistory.id.desc())
                .first()
            )
            if not hold or hold.previous_status in (None, ApplicationStatus.ON_HOLD, ApplicationStatus.CANCELLED):
                raise ValidationError("No previous status was found. Contact an administrator before resuming.")
            next_status = hold.previous_status
        else:
            next_status = ApplicationStatus(action)
            if next_status == previous:
                raise InvalidStatusTransitionError("This application is already on hold.")

        note = (reason or "").strip()
        if action != "resume" and not note:
            raise ValidationError("Enter the customer's reason before putting the application on hold or cancelling it.")
        note = note or "Resumed at the customer's request."

        app.application_status = next_status
        app.updated_at = datetime.now(timezone.utc)
        self._record_history(app.id, previous, next_status, user.id, note)
        self._audit.log(
            user_id=user.id, action=f"application.status_{'resumed' if action == 'resume' else next_status.value}",
            entity_type="application", entity_id=str(app.id),
            metadata={"from": previous.value, "to": next_status.value, "reason": note},
        )
        ShareUnitService(self.db).sync_safely(app)
        self.db.commit()
        self.db.refresh(app)

        # Notify the customer, sales agent and assigned CR about hold/cancel/resume.
        try:
            if next_status == ApplicationStatus.ON_HOLD:
                title = "Application On Hold"
                ntype = "status_change"
            elif next_status == ApplicationStatus.CANCELLED:
                title = "Application Cancelled"
                ntype = "rejection"
            else:
                title = "Application Resumed"
                ntype = "status_change"
            msg = f"Application #{app.application_number} status changed to {next_status.value.replace('_', ' ')}. Reason: {note}"
            InAppNotificationService.notify(
                db=self.db,
                user_id=app.customer_id,
                title=title,
                message=msg,
                type=ntype,
                link_url="/customer/dashboard",
                application_id=app.id,
            )
            if app.sales_agent_id:
                InAppNotificationService.notify(
                    db=self.db,
                    user_id=app.sales_agent_id,
                    title=title,
                    message=msg,
                    type=ntype,
                    link_url="/sales/dashboard",
                    application_id=app.id,
                )
            if app.assigned_cr_id:
                InAppNotificationService.notify(
                    db=self.db,
                    user_id=app.assigned_cr_id,
                    title=title,
                    message=msg,
                    type=ntype,
                    link_url=f"/cr/applications/{app.id}",
                    application_id=app.id,
                )
        except Exception as exc:
            logger.warning("Failed to dispatch hold/cancel/resume notifications: %s", exc)

        return app

    # -------------------------------------------------------------------------
    # Archive / Restore (soft delete, Super Admin only)
    # -------------------------------------------------------------------------
    async def archive_application(
        self, application_id: int, reason: str, user: User
    ) -> Application:
        """Hide an application from active dashboards without deleting its records."""
        user_role = user.role.value if hasattr(user.role, "value") else str(user.role)
        if user_role != "admin":
            raise AuthorizationError("Only super administrators can archive applications.")

        app = self.db.query(Application).filter(Application.id == int(application_id)).first()
        if not app:
            raise NotFoundError(f"Application {application_id} not found.")
        if app.is_archived:
            raise ValidationError("This application is already archived.")

        cleaned_reason = (reason or "").strip()
        if len(cleaned_reason) < 3:
            raise ValidationError("Enter a short reason before archiving.")

        now = datetime.now(timezone.utc)
        app.is_archived = True
        app.archived_at = now
        app.archived_by_id = user.id
        app.archived_reason = cleaned_reason
        app.updated_at = now

        self._audit.log(
            user_id=user.id,
            action="application.archived",
            entity_type="application",
            entity_id=str(app.id),
            metadata={"reason": cleaned_reason},
        )
        ShareUnitService(self.db).sync_safely(app)
        self.db.commit()
        self.db.refresh(app)
        return app

    async def restore_application(
        self, application_id: int, reason: Optional[str], user: User
    ) -> Application:
        """Return an archived application to the active dashboards."""
        user_role = user.role.value if hasattr(user.role, "value") else str(user.role)
        if user_role != "admin":
            raise AuthorizationError("Only super administrators can restore applications.")

        app = self.db.query(Application).filter(Application.id == int(application_id)).first()
        if not app:
            raise NotFoundError(f"Application {application_id} not found.")
        if not app.is_archived:
            raise ValidationError("This application is not archived.")

        previous_reason = app.archived_reason
        app.is_archived = False
        app.archived_at = None
        app.archived_by_id = None
        app.archived_reason = None
        app.updated_at = datetime.now(timezone.utc)

        self._audit.log(
            user_id=user.id,
            action="application.restored",
            entity_type="application",
            entity_id=str(app.id),
            metadata={
                "archive_reason": previous_reason,
                "restore_note": (reason or "").strip() or None,
            },
        )
        ShareUnitService(self.db).sync_safely(app)
        self.db.commit()
        self.db.refresh(app)
        return app

    # -------------------------------------------------------------------------
    # Assign CR Officer
    # -------------------------------------------------------------------------
    async def assign_cr(
        self,
        application_id: int,
        cr_user_id: int,
        assigned_by: User,
    ) -> Application:
        """Assign or reassign an application to a Customer Relations officer."""
        if assigned_by.role != "admin":
            raise AuthorizationError("Only administrators can assign applications.")

        app = await self.get_application(application_id, assigned_by)

        cr_user = self.db.query(User).filter(User.id == cr_user_id).first()
        if not cr_user:
            raise NotFoundError(f"User {cr_user_id} not found.")
        if cr_user.role != "cr":
            raise ValidationError(f"User {cr_user.full_name} is not a CR officer.")

        # Deactivate old assignments
        self.db.query(CRAssignment).filter(
            CRAssignment.application_id == application_id,
            CRAssignment.is_active == True,
        ).update({"is_active": False})

        # Add new active assignment
        assignment = CRAssignment(
            application_id=application_id,
            cr_user_id=cr_user_id,
            assigned_by_id=assigned_by.id,
            is_active=True,
        )
        self.db.add(assignment)
        app.assigned_cr_id = cr_user_id
        app.updated_at = datetime.now(timezone.utc)

        self._audit.log(
            user_id=assigned_by.id,
            action="application.assigned_cr",
            entity_type="application",
            entity_id=str(application_id),
            metadata={"cr_user_id": cr_user_id, "cr_name": cr_user.full_name},
        )

        self.db.commit()
        self.db.refresh(app)

        # In-app notification to assigned CR
        try:
            InAppNotificationService.notify(
                db=self.db,
                user_id=cr_user_id,
                title="Application Assigned to You",
                message=f"Application #{app.application_number} was assigned to you for verification by Admin.",
                type="assignment",
                link_url=f"/cr/applications/{app.id}",
                application_id=app.id,
            )
        except Exception as exc:
            logger.warning("Failed to send assignment notification: %s", exc)

        return app

    # -------------------------------------------------------------------------
    # Nominees Management
    # -------------------------------------------------------------------------
    async def add_nominee(
        self,
        application_id: int,
        data: Any,
        user: User,
    ) -> Nominee:
        """Add a nominee (maximum 2 allowed per application)."""
        app = await self.get_application(application_id, user)

        existing_count = self.db.query(Nominee).filter(Nominee.application_id == application_id).count()
        if existing_count >= 2:
            raise ValidationError("Maximum of 2 nominees permitted per application.")

        # Check nominee number uniqueness
        num = data.nominee_number
        exists = self.db.query(Nominee).filter(
            Nominee.application_id == application_id,
            Nominee.nominee_number == num,
        ).first()
        if exists:
            raise ValidationError(f"Nominee {num} already exists for this application.")

        nominee = Nominee(
            application_id=application_id,
            **data.model_dump(exclude_unset=True),
        )
        self.db.add(nominee)
        self.db.commit()
        self.db.refresh(nominee)
        return nominee

    async def update_nominee(
        self,
        application_id: int,
        nominee_id: int,
        data: Any,
        user: User,
    ) -> Nominee:
        """Update existing nominee."""
        await self.get_application(application_id, user)
        nominee = self.db.query(Nominee).filter(
            Nominee.id == nominee_id,
            Nominee.application_id == application_id,
        ).first()
        if not nominee:
            raise NotFoundError(f"Nominee {nominee_id} not found.")

        for k, v in data.model_dump(exclude_unset=True).items():
            setattr(nominee, k, v)

        nominee.updated_at = datetime.now(timezone.utc)
        self.db.commit()
        self.db.refresh(nominee)
        return nominee

    async def delete_nominee(
        self,
        application_id: int,
        nominee_id: int,
        user: User,
    ) -> None:
        """Delete a nominee."""
        await self.get_application(application_id, user)
        nominee = self.db.query(Nominee).filter(
            Nominee.id == nominee_id,
            Nominee.application_id == application_id,
        ).first()
        if not nominee:
            raise NotFoundError(f"Nominee {nominee_id} not found.")

        self.db.delete(nominee)
        self.db.commit()

    # -------------------------------------------------------------------------
    # Remarks
    # -------------------------------------------------------------------------
    async def add_remark(
        self,
        application_id: int,
        remark_text: str,
        visibility: str,
        user: User,
    ) -> ApplicationRemark:
        """Add an internal or customer-visible remark."""
        await self.get_application(application_id, user)
        remark = ApplicationRemark(
            application_id=application_id,
            user_id=user.id,
            remark=remark_text,
            visibility=visibility,
        )
        self.db.add(remark)
        self.db.commit()
        self.db.refresh(remark)
        return remark

    async def list_remarks(
        self,
        application_id: int,
        user: User,
    ) -> list[ApplicationRemark]:
        """List remarks filtered by user role visibility."""
        await self.get_application(application_id, user)
        query = self.db.query(ApplicationRemark).filter(
            ApplicationRemark.application_id == application_id
        )
        if user.role == "customer":
            query = query.filter(ApplicationRemark.visibility == "customer_visible")

        return query.order_by(ApplicationRemark.created_at.asc()).all()

    # -------------------------------------------------------------------------
    # Status History
    # -------------------------------------------------------------------------
    async def get_history(self, application_id: int, user: User) -> list[ApplicationStatusHistory]:
        """Return full audit history of status changes."""
        await self.get_application(application_id, user)
        return (
            self.db.query(ApplicationStatusHistory)
            .filter(ApplicationStatusHistory.application_id == application_id)
            .order_by(ApplicationStatusHistory.created_at.asc())
            .all()
        )

    # -------------------------------------------------------------------------
    # Internal Helpers
    # -------------------------------------------------------------------------
    def _record_history(
        self,
        application_id: int,
        previous_status: Optional[ApplicationStatus],
        new_status: ApplicationStatus,
        changed_by_id: int,
        reason: Optional[str] = None,
    ) -> None:
        history = ApplicationStatusHistory(
            application_id=application_id,
            previous_status=previous_status,
            new_status=new_status,
            changed_by_id=changed_by_id,
            reason=reason,
        )
        self.db.add(history)

    def _assert_access(self, app: Application, user: User) -> None:
        role_str = user.role.value if hasattr(user.role, "value") else str(user.role)
        if role_str in ("admin", "subadmin"):
            return
        if role_str == "customer" and app.customer_id != user.id:
            raise AuthorizationError("You do not have access to this application.")
        if role_str == "sales" and app.sales_agent_id and app.sales_agent_id != user.id:
            raise AuthorizationError("You do not have access to this application.")
        if role_str == "cr" and app.assigned_cr_id and app.assigned_cr_id != user.id:
            # Note: Unassigned applications can be viewed by CR team to claim/review
            pass
