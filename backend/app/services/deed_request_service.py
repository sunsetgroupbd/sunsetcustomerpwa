"""Deed requests from the sales dashboard ("lead.deed_requested" webhook).

The sales dashboard sends one when an executive presses Deed Request on an
onboarded customer whose booking is complete. CR officers see who asked, for
which customer, and mark it in progress / completed.

A repeat of the same ``lead.id`` is the same request: it is updated, never
duplicated. It reopens only if the CR had cancelled it.
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import desc, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.core.exceptions import ForbiddenException, NotFoundException, ValidationError
from app.models.application import Application
from app.models.deed_request import DeedRequest, DeedRequestStatus
from app.models.incoming_lead import IncomingLead
from app.models.user import User, UserRole
from app.schemas.incoming_lead import ExternalLeadWebhookPayload, ExternalLeadWebhookResponse
from app.services.audit_service import AuditService
from app.services.in_app_notification_service import InAppNotificationService

logger = logging.getLogger(__name__)

LINK = "/cr/deed-requests"
REVIEWERS = (UserRole.admin, UserRole.subadmin)


def _normalize_phone(phone: str) -> str:
    from app.services.incoming_lead_service import normalize_bd_phone

    return normalize_bd_phone(phone or "")


def _person(info: Any) -> dict | None:
    if not info:
        return None
    data = info.model_dump() if hasattr(info, "model_dump") else dict(info)
    return {k: v for k, v in data.items() if v not in (None, "")} or None


class DeedRequestService:
    def __init__(self, db: Session):
        self.db = db

    # ------------------------------------------------------------------
    # Webhook
    # ------------------------------------------------------------------
    def receive(self, payload: ExternalLeadWebhookPayload) -> ExternalLeadWebhookResponse:
        lead = payload.lead
        info = payload.deed_request
        external_id = str(lead.id) if lead.id not in (None, "") else None
        phone = _normalize_phone(lead.phone)
        if not external_id and not phone:
            raise ValidationError("lead.id or lead.phone is required.")

        existing = self._find_existing(external_id, phone)
        if existing:
            return self._repeat(existing, payload)

        incoming = self._match_incoming_lead(external_id, phone)
        customer = self._match_customer(incoming, phone)
        application = self._match_application(incoming, customer)

        request = DeedRequest(
            external_lead_id=external_id,
            incoming_lead_id=incoming.id if incoming else None,
            customer_user_id=customer.id if customer else None,
            application_id=application.id if application else None,
            customer_name=(lead.name or (customer.full_name if customer else "") or "Customer").strip()[:200],
            customer_phone=phone or (customer.mobile if customer else ""),
            requested_by_info=_person(info.requested_by if info else None) or _person(lead.onboarded_by),
            requested_at=(info.requested_at if info else None) or payload.timestamp,
            note=(info.note or None) if info else None,
            raw_payload=payload.model_dump(),
            status=DeedRequestStatus.pending,
        )
        self.db.add(request)
        try:
            self.db.commit()
        except IntegrityError:
            # The same lead arrived twice at the same moment: keep the first one.
            self.db.rollback()
            existing = self._find_existing(external_id, phone)
            if not existing:
                raise
            return self._repeat(existing, payload)
        self.db.refresh(request)

        self._notify_new(request, application)
        logger.info("Deed request #%s received for lead %s", request.id, external_id or phone)
        return ExternalLeadWebhookResponse(
            success=True,
            message="Deed request received.",
            incoming_lead_id=request.incoming_lead_id,
            deed_request_id=request.id,
        )

    def _find_existing(self, external_id: str | None, phone: str) -> DeedRequest | None:
        query = self.db.query(DeedRequest)
        if external_id:
            return query.filter(DeedRequest.external_lead_id == external_id).first()
        return (
            query.filter(DeedRequest.external_lead_id.is_(None), DeedRequest.customer_phone == phone)
            .order_by(desc(DeedRequest.id))
            .first()
        )

    def _repeat(self, request: DeedRequest, payload: ExternalLeadWebhookPayload) -> ExternalLeadWebhookResponse:
        info = payload.deed_request
        if info:
            request.requested_by_info = _person(info.requested_by) or request.requested_by_info
            request.requested_at = info.requested_at or request.requested_at
            if info.note:
                request.note = info.note
        request.received_count = (request.received_count or 1) + 1
        request.raw_payload = payload.model_dump()
        reopened = request.status == DeedRequestStatus.cancelled
        if reopened:
            request.status = DeedRequestStatus.pending
            request.handled_by_id = None
            request.handled_at = None
        self.db.commit()
        if reopened:
            self._notify_new(request, request.application, again=True)
        return ExternalLeadWebhookResponse(
            success=True,
            message="Deed request already received.",
            incoming_lead_id=request.incoming_lead_id,
            deed_request_id=request.id,
            is_duplicate=True,
        )

    def _match_incoming_lead(self, external_id: str | None, phone: str) -> IncomingLead | None:
        query = self.db.query(IncomingLead)
        if external_id:
            match = (
                query.filter(IncomingLead.external_lead_id == external_id)
                .order_by(desc(IncomingLead.created_at))
                .first()
            )
            if match:
                return match
        if phone:
            return query.filter(IncomingLead.phone == phone).order_by(desc(IncomingLead.created_at)).first()
        return None

    def _match_customer(self, incoming: IncomingLead | None, phone: str) -> User | None:
        if incoming and incoming.customer_user_id:
            customer = self.db.get(User, incoming.customer_user_id)
            if customer:
                return customer
        if phone:
            return self.db.query(User).filter(User.mobile == phone, User.role == UserRole.customer).first()
        return None

    def _match_application(self, incoming: IncomingLead | None, customer: User | None) -> Application | None:
        if incoming and incoming.application_id:
            app = self.db.get(Application, incoming.application_id)
            if app:
                return app
        if not customer:
            return None
        # Link only when it is unambiguous; with several, the CR picks from the customer.
        apps = (
            self.db.query(Application)
            .filter(Application.customer_id == customer.id, Application.is_archived.is_(False))
            .limit(2)
            .all()
        )
        return apps[0] if len(apps) == 1 else None

    def _notify_new(self, request: DeedRequest, application: Application | None, again: bool = False) -> None:
        by = (request.requested_by_info or {}).get("name") or "Sales"
        title = "Deed requested again" if again else "New deed request"
        message = f"{by} requested a deed for {request.customer_name} ({request.customer_phone})"
        if application:
            message += f" · #{application.application_number}"
        if request.note:
            message += f" · {request.note[:120]}"
        try:
            # The CR who handles the application hears first; otherwise the whole CR desk.
            if application and application.assigned_cr_id:
                InAppNotificationService.notify(
                    db=self.db, title=title, message=message, type="deed",
                    user_id=application.assigned_cr_id, link_url=LINK, application_id=application.id,
                )
            else:
                InAppNotificationService.notify(
                    db=self.db, title=title, message=message, type="deed",
                    role="cr", link_url=LINK, application_id=application.id if application else None,
                )
        except Exception as exc:  # A notification must never fail the webhook.
            logger.warning("Could not notify CR about deed request #%s: %s", request.id, exc)

    # ------------------------------------------------------------------
    # CR desk
    # ------------------------------------------------------------------
    def list(self, status: Optional[str] = None, search: Optional[str] = None) -> dict[str, Any]:
        query = self.db.query(DeedRequest).options(
            joinedload(DeedRequest.handled_by),
            joinedload(DeedRequest.customer_user),
            joinedload(DeedRequest.application).joinedload(Application.business),
        )
        if status == "open":
            query = query.filter(DeedRequest.status.in_([DeedRequestStatus.pending, DeedRequestStatus.in_progress]))
        elif status:
            try:
                query = query.filter(DeedRequest.status == DeedRequestStatus(status))
            except ValueError as exc:
                raise ValidationError("Unknown status.") from exc
        if search and search.strip():
            term = f"%{search.strip()}%"
            query = query.outerjoin(Application, DeedRequest.application_id == Application.id).filter(
                or_(
                    DeedRequest.customer_name.ilike(term),
                    DeedRequest.customer_phone.ilike(term),
                    DeedRequest.note.ilike(term),
                    Application.application_number.ilike(term),
                )
            )
        items = query.order_by(desc(DeedRequest.created_at), desc(DeedRequest.id)).limit(500).all()
        counts = dict(
            self.db.query(DeedRequest.status, func.count(DeedRequest.id)).group_by(DeedRequest.status).all()
        )
        return {
            "items": [self._to_dict(r) for r in items],
            "counts": {s.value: int(counts.get(s, 0)) for s in DeedRequestStatus},
        }

    def update_status(self, request_id: int, status: str, note: Optional[str], user: User) -> dict[str, Any]:
        request = self.db.get(DeedRequest, request_id)
        if not request:
            raise NotFoundException(detail="Deed request not found.")
        try:
            new_status = DeedRequestStatus(status)
        except ValueError as exc:
            raise ValidationError("Unknown status.") from exc
        note = (note or "").strip() or None
        closed = (DeedRequestStatus.completed, DeedRequestStatus.cancelled)
        if request.status in closed and new_status not in closed and user.role not in REVIEWERS:
            raise ForbiddenException(detail="Only an admin or sub-admin can reopen a closed deed request.")
        if new_status == DeedRequestStatus.cancelled and not note:
            raise ValidationError("Write why the deed request is cancelled.")

        previous = request.status
        request.status = new_status
        request.handled_by_id = user.id
        request.handled_at = datetime.now(timezone.utc)
        if note:
            request.cr_note = note
        AuditService(self.db).log(
            user.id,
            "deed_request.status_changed",
            "deed_request",
            str(request.id),
            metadata={"from": previous.value, "to": new_status.value, "note": note},
        )
        self.db.commit()
        self.db.refresh(request)
        return self._to_dict(request)

    def delete(self, request_id: int, user: User) -> None:
        """Super Admin only. A later webhook for the same lead creates a fresh request."""
        if user.role != UserRole.admin:
            raise ForbiddenException(detail="Only a Super Admin can delete deed requests.")
        request = self.db.get(DeedRequest, request_id)
        if not request:
            raise NotFoundException(detail="Deed request not found.")
        AuditService(self.db).log(
            user.id,
            "deed_request.deleted",
            "deed_request",
            str(request.id),
            metadata={
                "status": request.status.value,
                "customer_name": request.customer_name,
                "customer_phone": request.customer_phone,
                "external_lead_id": request.external_lead_id,
                "application_id": request.application_id,
            },
        )
        self.db.delete(request)
        self.db.commit()

    @staticmethod
    def _to_dict(r: DeedRequest) -> dict[str, Any]:
        app = r.application
        by = r.requested_by_info or {}
        return {
            "id": r.id,
            "status": r.status.value,
            "customer_name": r.customer_name,
            "customer_phone": r.customer_phone,
            "customer_id_number": r.customer_user.customer_id_number if r.customer_user else None,
            "application_id": r.application_id,
            "application_number": app.application_number if app else None,
            "project_name": app.business.name if app and app.business else None,
            "requested_by": {
                "name": by.get("name"),
                "phone": by.get("phone"),
                "email": by.get("email"),
            },
            "requested_at": r.requested_at,
            "note": r.note,
            "received_count": r.received_count,
            "cr_note": r.cr_note,
            "handled_by_name": r.handled_by.full_name if r.handled_by else None,
            "handled_at": r.handled_at.isoformat() if r.handled_at else None,
            "created_at": r.created_at.isoformat() if r.created_at else None,
        }
