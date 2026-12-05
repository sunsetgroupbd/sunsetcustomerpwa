from __future__ import annotations

import logging
import re
from datetime import date, datetime, timezone
from typing import List, Optional, Tuple

from sqlalchemy import desc, or_, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.exceptions import (
    BadRequestException,
    ConflictException,
    NotFoundException,
    UnauthorizedException,
)
from app.core.security import get_password_hash
from app.models.application import (
    ApplicantInfo,
    Application,
    ApplicationRemark,
    ApplicationStatus,
    ApplicationStatusHistory,
    BankDetail,
    CRAssignment,
    Nominee,
    OwnershipDetail,
    PaymentDetail,
    PaymentStatus,
)
from app.models.business import Business
from app.models.customer import CustomerProfile
from app.models.incoming_lead import IncomingLead, LeadActivationStatus
from app.models.user import User, UserRole
from app.schemas.incoming_lead import (
    ActivateAndSubmitLeadRequest,
    ActivateLeadRequest,
    ActivateLeadResponse,
    ExternalLeadWebhookPayload,
    ExternalLeadWebhookResponse,
    IncomingLeadListItem,
)
from app.services.notification_service import NotificationService
from app.services.in_app_notification_service import InAppNotificationService

logger = logging.getLogger(__name__)


def normalize_bd_phone(phone: str) -> str:
    cleaned = re.sub(r"[^\d+]", "", phone.strip())
    if cleaned.startswith("+880"):
        cleaned = "0" + cleaned[4:]
    elif cleaned.startswith("880"):
        cleaned = "0" + cleaned[3:]
    return cleaned


class IncomingLeadService:
    def __init__(self, db: Session):
        self.db = db
        self.settings = get_settings()
        self.notify = NotificationService()

    # -----------------------------------------------------------------------
    # 1. Ingest External Webhook Payload
    # -----------------------------------------------------------------------
    async def process_incoming_webhook(
        self, payload: ExternalLeadWebhookPayload
    ) -> ExternalLeadWebhookResponse:
        lead_data = payload.lead
        normalized_phone = normalize_bd_phone(lead_data.phone)

        if not normalized_phone:
            raise BadRequestException("A valid customer phone number is required.")

        # Check if this exact external lead ID or phone has been ingested recently
        existing = (
            self.db.query(IncomingLead)
            .filter(
                or_(
                    (IncomingLead.external_lead_id == str(lead_data.id))
                    if lead_data.id
                    else False,
                    IncomingLead.phone == normalized_phone,
                )
            )
            .order_by(desc(IncomingLead.created_at))
            .first()
        )

        is_duplicate = False
        if existing and existing.activation_status == LeadActivationStatus.pending:
            is_duplicate = True
            # Update notes, last called info and call history
            existing.notes = lead_data.notes or existing.notes
            existing.last_called_at = lead_data.last_called_at or existing.last_called_at
            existing.total_calls_count = lead_data.total_calls_count or existing.total_calls_count
            if lead_data.call_history:
                existing.call_history = [item.model_dump() for item in lead_data.call_history]
            if lead_data.owner:
                existing.owner_info = lead_data.owner.model_dump()
            if lead_data.onboarded_by:
                existing.onboarded_by_info = lead_data.onboarded_by.model_dump()
            existing.raw_payload = payload.model_dump()
            self.db.commit()
            self.db.refresh(existing)
            logger.info("Updated existing pending lead ID=%s (Phone=%s)", existing.id, normalized_phone)
            return ExternalLeadWebhookResponse(
                success=True,
                message="Lead record updated successfully.",
                incoming_lead_id=existing.id,
                is_duplicate=True,
            )

        # Create new incoming lead entry
        incoming = IncomingLead(
            external_lead_id=str(lead_data.id) if lead_data.id else None,
            event_type=payload.event or "lead.onboarded",
            name=lead_data.name.strip(),
            phone=normalized_phone,
            email=lead_data.email.strip() if lead_data.email else None,
            status_raw=lead_data.status,
            source=lead_data.source or "external_webhook",
            lead_date=lead_data.lead_date,
            last_called_at=lead_data.last_called_at,
            total_calls_count=lead_data.total_calls_count or 0,
            notes=lead_data.notes,
            owner_info=lead_data.owner.model_dump() if lead_data.owner else None,
            onboarded_by_info=lead_data.onboarded_by.model_dump() if lead_data.onboarded_by else None,
            external_onboarded_at=lead_data.onboarded_at,
            call_history=[item.model_dump() for item in lead_data.call_history] if lead_data.call_history else None,
            raw_payload=payload.model_dump(),
            activation_status=LeadActivationStatus.pending,
        )
        self.db.add(incoming)
        self.db.commit()
        self.db.refresh(incoming)

        # Alert the CR desk that a new lead is queued for activation.
        try:
            InAppNotificationService.notify(
                db=self.db,
                role="cr",
                title="New Lead Received",
                message=(
                    f"{incoming.name} ({incoming.phone}) was received"
                    + (f" from {incoming.source}" if incoming.source else "")
                    + " and is queued for activation."
                ),
                type="lead",
                link_url="/cr/leads",
                application_id=None,
            )
        except Exception as exc:
            logger.warning("Failed to notify CR about new lead: %s", exc)

        logger.info(
            "New incoming lead registered: ID=%s Name='%s' Phone=%s",
            incoming.id,
            incoming.name,
            incoming.phone,
        )

        return ExternalLeadWebhookResponse(
            success=True,
            message="Lead successfully received and queued for CR activation.",
            incoming_lead_id=incoming.id,
            is_duplicate=False,
        )

    # -----------------------------------------------------------------------
    # 2. List Incoming Leads for CR Dashboard
    # -----------------------------------------------------------------------
    def list_incoming_leads(
        self,
        status: Optional[str] = None,
        search: Optional[str] = None,
        limit: int = 100,
        offset: int = 0,
        sales_user: Optional[User] = None,
    ) -> Tuple[List[IncomingLeadListItem], int]:
        query = self.db.query(IncomingLead)

        # If a sales user is querying, match their leads by employee_id, email, phone, or id
        if sales_user:
            conds = []
            if sales_user.employee_id:
                emp_str = str(sales_user.employee_id).strip()
                conds.append(IncomingLead.owner_info["employee_id"].as_string() == emp_str)
                conds.append(IncomingLead.onboarded_by_info["employee_id"].as_string() == emp_str)
            if sales_user.email:
                em = sales_user.email.strip().lower()
                conds.append(IncomingLead.owner_info["email"].as_string().ilike(em))
                conds.append(IncomingLead.onboarded_by_info["email"].as_string().ilike(em))
            if sales_user.phone_number:
                ph = normalize_bd_phone(sales_user.phone_number)
                conds.append(IncomingLead.owner_info["phone"].as_string().like(f"%{ph}%"))
            # External ID match if stored as string or int
            conds.append(IncomingLead.owner_info["id"].as_string() == str(sales_user.id))

            if conds:
                query = query.filter(or_(*conds))

        if status:
            query = query.filter(IncomingLead.activation_status == status)

        if search:
            s = f"%{search.strip()}%"
            query = query.filter(
                or_(
                    IncomingLead.name.ilike(s),
                    IncomingLead.phone.ilike(s),
                    IncomingLead.email.ilike(s),
                    IncomingLead.external_lead_id.ilike(s),
                )
            )

        total = query.count()
        leads = query.order_by(desc(IncomingLead.created_at)).offset(offset).limit(limit).all()
        application_ids = [lead.application_id for lead in leads if lead.application_id]
        statuses = dict(
            self.db.query(Application.id, Application.application_status)
            .filter(Application.id.in_(application_ids)).all()
        ) if application_ids else {}

        items = []
        for l in leads:
            activated_name = l.activated_by.full_name if l.activated_by else None
            cust_number = (
                l.customer_user.customer_id_number
                if l.customer_user and hasattr(l.customer_user, "customer_id_number")
                else None
            )
            items.append(
                IncomingLeadListItem(
                    id=l.id,
                    external_lead_id=l.external_lead_id,
                    event_type=l.event_type,
                    name=l.name,
                    phone=l.phone,
                    email=l.email,
                    status_raw=l.status_raw,
                    source=l.source,
                    lead_date=l.lead_date,
                    last_called_at=l.last_called_at,
                    total_calls_count=l.total_calls_count,
                    notes=l.notes,
                    owner_info=l.owner_info,
                    onboarded_by_info=l.onboarded_by_info,
                    external_onboarded_at=l.external_onboarded_at,
                    call_history=l.call_history,
                    activation_status=l.activation_status.value if hasattr(l.activation_status, "value") else str(l.activation_status),
                    activated_by_id=l.activated_by_id,
                    activated_by_name=activated_name,
                    activated_at=l.activated_at,
                    customer_user_id=l.customer_user_id,
                    customer_id_number=cust_number,
                    application_id=l.application_id,
                    application_status=statuses[l.application_id].value if l.application_id in statuses else None,
                    created_at=l.created_at,
                    updated_at=l.updated_at,
                )
            )
        return items, total

    # -----------------------------------------------------------------------
    # 3. Activate Lead -> Create Customer Account + Draft/Under Review Application
    # -----------------------------------------------------------------------
    async def activate_lead(
        self, req: ActivateLeadRequest, current_user: User
    ) -> ActivateLeadResponse:
        lead = self.db.query(IncomingLead).filter(IncomingLead.id == req.lead_id).first()
        if not lead:
            raise NotFoundException(detail="Incoming lead not found.")

        if lead.activation_status == LeadActivationStatus.activated:
            raise ConflictException(detail="This lead has already been activated into a Customer Account.")

        phone = lead.phone
        full_name = lead.name
        temp_pass = req.temp_password or "Sunset@123"

        # 1. Resolve or Create User
        user = self.db.query(User).filter(User.phone_number == phone).first()
        if not user:
            user = User(
                phone_number=phone,
                email=lead.email,
                full_name=full_name,
                password_hash=get_password_hash(temp_pass),
                role=UserRole.customer,
                is_active=True,
                is_verified=True,
            )
            self.db.add(user)
            self.db.flush()

            # Create CustomerProfile
            profile = CustomerProfile(user_id=user.id)
            self.db.add(profile)
            self.db.flush()
        else:
            # If user already exists, update verified & active status
            user.is_active = True
            user.is_verified = True
            if not user.password_hash:
                user.password_hash = get_password_hash(temp_pass)

        # 2. Resolve Business (Default to the first active business if not provided)
        biz = None
        if req.business_id:
            biz = self.db.query(Business).filter(Business.id == req.business_id).first()
        if not biz:
            biz = self.db.query(Business).filter(Business.is_active == True).first()
        if not biz:
            # Create a fallback default business if DB is empty
            biz = Business(code="SSG", name="Sunset Group", is_active=True)
            self.db.add(biz)
            self.db.flush()

        # Generate a unique reference number (count alone can collide after deletions)
        count = self.db.query(Application).count() + 1
        month_prefix = f"{biz.code}-{datetime.now().strftime('%Y%m')}-"
        ref_num = f"{month_prefix}{count:04d}"
        while self.db.query(Application).filter(Application.application_number == ref_num).first():
            count += 1
            ref_num = f"{month_prefix}{count:04d}"

        # 3. Create Application (in UNDER_REVIEW state ready for review & sign-off)
        sales_rep_name = None
        sales_rep_email = None
        if lead.owner_info:
            sales_rep_name = lead.owner_info.get("name")
            sales_rep_email = lead.owner_info.get("email")

        sales_agent_id = None
        sales_rep_phone = lead.owner_info.get("phone") if lead.owner_info else None
        sales_rep_emp_id = lead.owner_info.get("employee_id") if lead.owner_info else None

        # Look up sales agent by email, phone, or employee_id
        if sales_rep_email or sales_rep_phone or sales_rep_emp_id:
            sales_user = (
                self.db.query(User)
                .filter(
                    or_(
                        (User.email == sales_rep_email) if sales_rep_email else False,
                        (User.phone_number == sales_rep_phone) if sales_rep_phone else False,
                        (User.employee_id == str(sales_rep_emp_id)) if sales_rep_emp_id else False,
                    )
                )
                .first()
            )
            if sales_user:
                sales_agent_id = sales_user.id

        actual_source = lead.source or "cold_lead"

        app = Application(
            customer_id=user.id,
            business_id=biz.id,
            assigned_cr_id=current_user.id if current_user.role == UserRole.cr else None,
            sales_agent_id=sales_agent_id,
            lead_source=actual_source,
            application_status=ApplicationStatus.UNDER_REVIEW,
            payment_status=PaymentStatus.PENDING,
            declaration_accepted=True,
            application_number=ref_num,
            submitted_at=datetime.now(timezone.utc),
            application_date=date.today(),
        )
        self.db.add(app)
        self.db.flush()

        # Add Applicant Info
        app_info = ApplicantInfo(
            application_id=app.id,
            full_name_en=full_name,
            mobile_number=phone,
            personal_email=lead.email,
            present_address="To be updated by customer or CR",
            permanent_address="To be updated by customer or CR",
            father_name="-",
            mother_name="-",
            date_of_birth=date(1990, 1, 1),
            nationality="Bangladeshi",
            nid_number="-",
        )
        self.db.add(app_info)

        # Assign CR officer audit
        if current_user.role == UserRole.cr:
            assignment = CRAssignment(
                application_id=app.id,
                cr_user_id=current_user.id,
                assigned_by_id=current_user.id,
            )
            self.db.add(assignment)

        # Add Status History
        history = ApplicationStatusHistory(
            application_id=app.id,
            previous_status=ApplicationStatus.DRAFT,
            new_status=ApplicationStatus.UNDER_REVIEW,
            changed_by_id=current_user.id,
            reason=f"Application initiated via External Lead Activation by {current_user.full_name}.",
        )
        self.db.add(history)

        # Add initial remark containing external call history & notes if any
        notes_summary = f"Initiated from External Lead #{lead.external_lead_id or lead.id}."
        if lead.notes:
            notes_summary += f"\nExternal Notes: {lead.notes}"
        if lead.owner_info:
            notes_summary += f"\nLead Owner: {lead.owner_info.get('name')} ({lead.owner_info.get('phone', '')})"
        if req.custom_notes:
            notes_summary += f"\nCR Activation Remarks: {req.custom_notes}"

        remark = ApplicationRemark(
            application_id=app.id,
            user_id=current_user.id,
            remark=notes_summary,
            visibility="internal",
        )
        self.db.add(remark)

        # 4. Update IncomingLead entity
        lead.activation_status = LeadActivationStatus.activated
        lead.activated_by_id = current_user.id
        lead.activated_at = datetime.now(timezone.utc)
        lead.customer_user_id = user.id
        lead.application_id = app.id
        lead.activation_notes = req.custom_notes

        self.db.commit()
        self.db.refresh(lead)

        # 5. Send Credential SMS if requested
        sms_sent = False
        if req.send_sms:
            sms_text = (
                f"Welcome to Sunset Group Customer Portal! Your account has been provisioned.\n"
                f"Login: {phone}\n"
                f"Password: {temp_pass}\n"
                f"Track Application: {ref_num}"
            )
            sms_sent = await self.notify.send_custom_sms(phone, sms_text)

        logger.info(
            "Lead ID=%s activated successfully by User=%s. App ID=%s Customer ID=%s",
            lead.id,
            current_user.id,
            app.id,
            user.id,
        )

        return ActivateLeadResponse(
            success=True,
            message="Customer account and application successfully created.",
            lead_id=lead.id,
            customer_id=user.id,
            customer_name=user.full_name,
            phone_number=phone,
            temp_password=temp_pass,
            application_id=app.id,
            reference_number=ref_num,
            sms_sent=sms_sent,
        )

    # -----------------------------------------------------------------------
    # 4. Delete & Bulk Delete Incoming Leads (Admin Only)
    # -----------------------------------------------------------------------
    def delete_incoming_lead(self, lead_id: int, current_user: User) -> dict:
        if current_user.role != UserRole.admin:
            raise ForbiddenException("Only Super Administrators can delete incoming leads.")

        lead = self.db.query(IncomingLead).filter(IncomingLead.id == lead_id).first()
        if not lead:
            raise NotFoundException(f"Lead #{lead_id} not found.")

        self.db.delete(lead)
        self.db.commit()
        logger.info("Incoming lead #%s deleted by Super Admin #%s (%s)", lead_id, current_user.id, current_user.email)
        return {"success": True, "message": f"Lead #{lead_id} deleted successfully."}

    def bulk_delete_incoming_leads(self, lead_ids: List[int], current_user: User) -> dict:
        if current_user.role != UserRole.admin:
            raise ForbiddenException("Only Super Administrators can delete incoming leads.")

        if not lead_ids:
            return {"success": True, "deleted_count": 0, "message": "No leads selected."}

        leads = self.db.query(IncomingLead).filter(IncomingLead.id.in_(lead_ids)).all()
        count = len(leads)
        for lead in leads:
            self.db.delete(lead)
        self.db.commit()
        logger.info("Bulk deleted %s incoming leads by Admin #%s (%s)", count, current_user.id, current_user.email)
        return {"success": True, "deleted_count": count, "message": f"{count} lead(s) deleted successfully."}

    # -----------------------------------------------------------------------
    # 5. Get Single Incoming Lead
    # -----------------------------------------------------------------------
    def get_incoming_lead(self, lead_id: int) -> IncomingLeadListItem:
        l = self.db.query(IncomingLead).filter(IncomingLead.id == lead_id).first()
        if not l:
            raise NotFoundException(detail="Incoming lead not found.")
        act_name = l.activated_by.full_name if l.activated_by else None
        cust_id_num = l.customer_user.customer_id_number if l.customer_user else None
        return IncomingLeadListItem(
            id=l.id,
            external_lead_id=l.external_lead_id,
            event_type=l.event_type,
            name=l.name,
            phone=l.phone,
            email=l.email,
            status_raw=l.status_raw,
            source=l.source,
            lead_date=l.lead_date,
            last_called_at=l.last_called_at,
            total_calls_count=l.total_calls_count,
            notes=l.notes,
            owner_info=l.owner_info,
            onboarded_by_info=l.onboarded_by_info,
            external_onboarded_at=l.external_onboarded_at,
            call_history=l.call_history,
            activation_status=l.activation_status.value if hasattr(l.activation_status, "value") else str(l.activation_status),
            activated_by_id=l.activated_by_id,
            activated_by_name=act_name,
            activated_at=l.activated_at,
            customer_user_id=l.customer_user_id,
            customer_id_number=cust_id_num,
            application_id=l.application_id,
            created_at=l.created_at,
            updated_at=l.updated_at,
        )

    # -----------------------------------------------------------------------
    # 6. Activate Lead & Submit Full Application Atomically
    # -----------------------------------------------------------------------
    async def activate_and_submit_lead(
        self, req: ActivateAndSubmitLeadRequest, current_user: User
    ) -> ActivateLeadResponse:
        from datetime import date as dt_date
        from app.services.application_service import (
            _sanitize_applicant_info,
            _sanitize_bank_detail,
            _sanitize_ownership_detail,
            _sanitize_payment_detail,
        )
        from app.schemas.application import parse_optional_date

        lead = self.db.query(IncomingLead).filter(IncomingLead.id == req.lead_id).first()
        if not lead:
            raise NotFoundException(detail="Incoming lead not found.")
        if lead.activation_status == LeadActivationStatus.activated:
            raise ConflictException(detail="This lead has already been activated into a Customer Account.")

        app_info_raw = req.applicant_info or {}
        phone = normalize_bd_phone(str(app_info_raw.get("mobile_number") or lead.phone or "")) or lead.phone
        full_name = str(app_info_raw.get("full_name_en") or lead.name or "").strip() or lead.name
        email_val = str(app_info_raw.get("personal_email") or lead.email or "").strip() or None
        temp_pass = (req.temp_password or "Sunset@123").strip() or "Sunset@123"

        # 1. Resolve or Create Customer User
        user = self.db.query(User).filter(User.phone_number == phone).first()
        if not user:
            if email_val:
                dup_email = self.db.query(User).filter(User.email == email_val.lower()).first()
                if dup_email:
                    email_val = None
            user = User(
                phone_number=phone,
                email=email_val.lower() if email_val else None,
                full_name=full_name,
                password_hash=get_password_hash(temp_pass),
                role=UserRole.customer,
                is_active=True,
                is_verified=True,
            )
            self.db.add(user)
            self.db.flush()

            self.db.add(CustomerProfile(user_id=user.id, lead_source=lead.source or "External CRM"))
            self.db.flush()
        else:
            user.is_active = True
            user.is_verified = True
            if not user.password_hash:
                user.password_hash = get_password_hash(temp_pass)

        # 2. Resolve Business
        biz = self.db.query(Business).filter(Business.id == req.business_id).first()
        if not biz:
            biz = self.db.query(Business).filter(Business.is_active == True).first()
        if not biz:
            raise NotFoundException(detail="Business project not found.")

        count = self.db.query(Application).count() + 1
        month_prefix = f"{biz.code}-{datetime.now().strftime('%Y%m')}-"
        ref_num = f"{month_prefix}{count:04d}"
        while self.db.query(Application).filter(Application.application_number == ref_num).first():
            count += 1
            ref_num = f"{month_prefix}{count:04d}"

        # Resolve Sales Agent from lead owner
        sales_agent_id = None
        if lead.owner_info:
            s_email = lead.owner_info.get("email")
            s_phone = lead.owner_info.get("phone")
            s_emp = lead.owner_info.get("employee_id")
            if s_email or s_phone or s_emp:
                sales_user = (
                    self.db.query(User)
                    .filter(
                        or_(
                            (User.email == s_email) if s_email else False,
                            (User.phone_number == s_phone) if s_phone else False,
                            (User.employee_id == str(s_emp)) if s_emp else False,
                        )
                    )
                    .first()
                )
                if sales_user:
                    sales_agent_id = sales_user.id

        app = Application(
            customer_id=user.id,
            business_id=biz.id,
            assigned_cr_id=current_user.id if current_user.role == UserRole.cr else None,
            sales_agent_id=sales_agent_id,
            lead_source=lead.source or "External CRM",
            division_name=req.division_name,
            division_name_custom=req.division_name_custom,
            phase2_status="draft",
            application_status=ApplicationStatus.SUBMITTED,
            payment_status=PaymentStatus.PENDING,
            declaration_accepted=bool(req.declaration_accepted),
            application_number=ref_num,
            submitted_at=datetime.now(timezone.utc),
            application_date=dt_date.today(),
        )
        self.db.add(app)
        self.db.flush()

        # 3. Save ApplicantInfo, OwnershipDetail, PaymentDetail, BankDetail, Nominees
        sanitized_app_info = _sanitize_applicant_info(app_info_raw)
        if "date_of_birth" in sanitized_app_info:
            sanitized_app_info["date_of_birth"] = parse_optional_date(sanitized_app_info["date_of_birth"])
        self.db.add(ApplicantInfo(application_id=app.id, **sanitized_app_info))

        if req.ownership_detail:
            self.db.add(OwnershipDetail(application_id=app.id, **_sanitize_ownership_detail(req.ownership_detail)))

        if req.payment_detail:
            sanitized_pd = _sanitize_payment_detail(req.payment_detail)
            for dt_col in ("booking_money_date", "installment_starting_date"):
                if dt_col in sanitized_pd:
                    sanitized_pd[dt_col] = parse_optional_date(sanitized_pd[dt_col])
            self.db.add(PaymentDetail(application_id=app.id, **sanitized_pd))

        if req.bank_detail:
            self.db.add(BankDetail(application_id=app.id, **_sanitize_bank_detail(req.bank_detail)))

        for idx, nom in enumerate(req.nominees or [], 1):
            name_val = nom.get("name") or nom.get("full_name") or ""
            if not name_val:
                continue
            self.db.add(
                Nominee(
                    application_id=app.id,
                    nominee_number=idx,
                    name=name_val,
                    relationship=nom.get("relationship") or nom.get("relation") or "",
                    nid_or_passport=nom.get("nid_or_passport") or nom.get("nid_number") or None,
                    cell_number=nom.get("cell_number") or nom.get("mobile_number") or None,
                    date_of_birth=parse_optional_date(nom.get("date_of_birth")),
                )
            )

        if current_user.role == UserRole.cr:
            self.db.add(
                CRAssignment(
                    application_id=app.id,
                    cr_user_id=current_user.id,
                    assigned_by_id=current_user.id,
                )
            )

        self.db.add(
            ApplicationStatusHistory(
                application_id=app.id,
                previous_status=None,
                new_status=ApplicationStatus.SUBMITTED,
                changed_by_id=current_user.id,
                reason=f"Lead activated & application submitted by {current_user.full_name}.",
            )
        )

        # 4. Mark Lead as Activated
        lead.activation_status = LeadActivationStatus.activated
        lead.activated_by_id = current_user.id
        lead.activated_at = datetime.now(timezone.utc)
        lead.customer_user_id = user.id
        lead.application_id = app.id

        self.db.commit()
        self.db.refresh(lead)

        return ActivateLeadResponse(
            success=True,
            message="Customer account, credentials, and application created successfully.",
            lead_id=lead.id,
            customer_id=user.id,
            customer_name=user.full_name,
            phone_number=phone,
            temp_password=temp_pass,
            application_id=app.id,
            reference_number=ref_num,
            sms_sent=False,
        )

