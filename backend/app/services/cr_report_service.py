"""CR performance report: who entered how many applications, and when.

A CR "owns" an application through Application.assigned_cr_id (set when the CR
activates a lead or enters a previous application). Dates are Bangladesh days
(UTC+6, no daylight saving), so "today" matches the office calendar.

date_basis:
  * "entry"       -> when the application was entered in the system (created_at)
  * "application" -> the date written on the application form (application_date)
"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from typing import Any

from sqlalchemy import func
from sqlalchemy.orm import Session, joinedload

from app.core.exceptions import ValidationError
from app.models.application import Application, ApplicationStatus, OwnershipDetail
from app.models.audit import AuditLog
from app.models.payment_transaction import PaymentTransaction, PaymentTransactionStatus
from app.models.user import User, UserRole
from app.services.form_completeness import FORM_FIELD_TOTAL, form_completeness

BD_TZ = timezone(timedelta(hours=6))

IN_PROGRESS = {
    ApplicationStatus.SUBMITTED,
    ApplicationStatus.PENDING_ACCOUNTS_VERIFICATION,
    ApplicationStatus.PAYMENT_CORRECTION_REQUIRED,
    ApplicationStatus.UNDER_REVIEW,
    ApplicationStatus.DOCUMENTS_REQUIRED,
    ApplicationStatus.CORRECTION_REQUIRED,
    ApplicationStatus.ON_HOLD,
}
CLOSED = {ApplicationStatus.REJECTED, ApplicationStatus.CANCELLED}

# Everything the form-completeness count reads, loaded up front.
_FORM_LOADS = (
    joinedload(Application.applicant_info),
    joinedload(Application.nominees),
    joinedload(Application.bank_detail),
    joinedload(Application.ownership_detail),
    joinedload(Application.payment_detail),
)

UNASSIGNED_KEY = 0  # applications entered by admins / not linked to a CR


def _bd_day_start_utc(day: date) -> datetime:
    """Midnight of a Bangladesh calendar day, as a UTC time."""
    return datetime.combine(day, time.min, BD_TZ).astimezone(timezone.utc)


def _status(app: Application) -> ApplicationStatus:
    value = app.application_status
    return value if isinstance(value, ApplicationStatus) else ApplicationStatus(str(value))


class CrReportService:
    def __init__(self, db: Session):
        self.db = db

    # ------------------------------------------------------------------ filters
    def _query(
        self,
        date_from: date | None,
        date_to: date | None,
        date_basis: str,
        business_id: int | None,
        cr_id: int | None = None,
    ):
        if date_basis not in ("entry", "application"):
            raise ValidationError("date_basis must be 'entry' or 'application'.")
        if date_from and date_to and date_from > date_to:
            raise ValidationError("The start date must be on or before the end date.")

        q = self.db.query(Application).filter(Application.is_archived.is_(False))
        if date_basis == "entry":
            if date_from:
                q = q.filter(Application.created_at >= _bd_day_start_utc(date_from))
            if date_to:
                q = q.filter(Application.created_at < _bd_day_start_utc(date_to + timedelta(days=1)))
        else:
            if date_from:
                q = q.filter(Application.application_date >= date_from)
            if date_to:
                q = q.filter(Application.application_date <= date_to)
        if business_id:
            q = q.filter(Application.business_id == business_id)
        if cr_id is not None:
            q = q.filter(
                Application.assigned_cr_id.is_(None) if cr_id == UNASSIGNED_KEY else Application.assigned_cr_id == cr_id
            )
        return q

    def _previous_entry_ids(self, app_ids: list[int]) -> set[int]:
        if not app_ids:
            return set()
        rows = (
            self.db.query(AuditLog.entity_id)
            .filter(
                AuditLog.action == "legacy_entry.manual_created",
                AuditLog.entity_id.in_([str(i) for i in app_ids]),
            )
            .all()
        )
        return {int(r[0]) for r in rows if str(r[0]).isdigit()}

    # ------------------------------------------------------------------ report
    def summary(
        self,
        date_from: date | None,
        date_to: date | None,
        date_basis: str = "entry",
        business_id: int | None = None,
    ) -> dict[str, Any]:
        apps = (
            self._query(date_from, date_to, date_basis, business_id)
            .options(*_FORM_LOADS)
            .all()
        )
        previous_ids = self._previous_entry_ids([a.id for a in apps])

        crs = self.db.query(User).filter(User.role == UserRole.cr).all()
        rows: dict[int, dict[str, Any]] = {}

        def row_for(key: int) -> dict[str, Any]:
            if key not in rows:
                user = next((u for u in crs if u.id == key), None)
                rows[key] = {
                    "cr_id": key,
                    "cr_name": user.full_name if user else ("Admin / not assigned" if key == UNASSIGNED_KEY else f"User #{key}"),
                    "employee_id": user.employee_id if user else None,
                    "is_active": bool(user.is_active) if user else True,
                    "total": 0,
                    "new_entries": 0,
                    "previous_entries": 0,
                    "approved": 0,
                    "in_progress": 0,
                    "closed": 0,
                    "drafts": 0,
                    "sale_value": 0.0,
                    "collected": 0.0,
                    "last_entry_at": None,
                    "fields_filled_sum": 0,
                }
            return rows[key]

        # Every active CR appears, even with zero work in the period.
        for cr in crs:
            if cr.is_active:
                row_for(cr.id)

        for app in apps:
            row = row_for(app.assigned_cr_id or UNASSIGNED_KEY)
            status = _status(app)
            if status == ApplicationStatus.DRAFT:
                row["drafts"] += 1
                continue
            row["total"] += 1
            row["fields_filled_sum"] += form_completeness(app)[0]
            if app.id in previous_ids:
                row["previous_entries"] += 1
            else:
                row["new_entries"] += 1
            if status == ApplicationStatus.APPROVED:
                row["approved"] += 1
            elif status in CLOSED:
                row["closed"] += 1
            elif status in IN_PROGRESS:
                row["in_progress"] += 1
            if status not in CLOSED and app.ownership_detail and app.ownership_detail.total_price is not None:
                row["sale_value"] += float(app.ownership_detail.total_price)
            created = app.created_at.isoformat() if app.created_at else None
            if created and (row["last_entry_at"] is None or created > row["last_entry_at"]):
                row["last_entry_at"] = created

        # Money verified by Accounts within the period, credited to the application's CR.
        pay_q = (
            self.db.query(Application.assigned_cr_id, func.coalesce(func.sum(PaymentTransaction.amount), 0))
            .join(Application, Application.id == PaymentTransaction.application_id)
            .filter(
                PaymentTransaction.verification_status == PaymentTransactionStatus.VERIFIED,
                Application.is_archived.is_(False),
            )
        )
        if date_from:
            pay_q = pay_q.filter(PaymentTransaction.payment_date >= date_from)
        if date_to:
            pay_q = pay_q.filter(PaymentTransaction.payment_date <= date_to)
        if business_id:
            pay_q = pay_q.filter(Application.business_id == business_id)
        for cr_key, amount in pay_q.group_by(Application.assigned_cr_id).all():
            key = cr_key or UNASSIGNED_KEY
            if key in rows or amount:
                row_for(key)["collected"] += float(amount or Decimal(0))

        result = sorted(rows.values(), key=lambda r: (-r["total"], -r["collected"], r["cr_name"].lower()))
        # Hide the "not assigned" row when it has nothing to show.
        result = [
            r for r in result
            if r["cr_id"] != UNASSIGNED_KEY or r["total"] or r["drafts"] or r["collected"]
        ]
        for r in result:
            r["sale_value"] = round(r["sale_value"], 2)
            r["collected"] = round(r["collected"], 2)
            filled_sum = r.pop("fields_filled_sum")
            r["avg_fields_filled"] = round(filled_sum / r["total"], 1) if r["total"] else None

        keys = ("total", "new_entries", "previous_entries", "approved", "in_progress", "closed", "drafts")
        totals = {k: sum(r[k] for r in result) for k in keys}
        totals["sale_value"] = round(sum(r["sale_value"] for r in result), 2)
        totals["collected"] = round(sum(r["collected"] for r in result), 2)
        filled_apps = sum(r["total"] for r in result if r["avg_fields_filled"] is not None)
        totals["avg_fields_filled"] = (
            round(sum(r["avg_fields_filled"] * r["total"] for r in result if r["avg_fields_filled"] is not None) / filled_apps, 1)
            if filled_apps else None
        )
        totals["active_crs"] = sum(1 for r in result if r["cr_id"] != UNASSIGNED_KEY and r["total"] > 0)

        return {
            "date_from": date_from.isoformat() if date_from else None,
            "date_to": date_to.isoformat() if date_to else None,
            "date_basis": date_basis,
            "field_total": FORM_FIELD_TOTAL,
            "totals": totals,
            "rows": result,
        }

    def stats_for(self, cr_id: int) -> dict[str, int]:
        """Counts for one CR's own applications (drafts excluded)."""
        apps = self._query(None, None, "entry", None, cr_id=cr_id).all()
        total = approved = in_review = 0
        for app in apps:
            status = _status(app)
            if status == ApplicationStatus.DRAFT:
                continue
            total += 1
            if status == ApplicationStatus.APPROVED:
                approved += 1
            elif status in IN_PROGRESS:
                in_review += 1
        return {"total": total, "approved": approved, "in_review": in_review}

    def applications(
        self,
        cr_id: int,
        date_from: date | None,
        date_to: date | None,
        date_basis: str = "entry",
        business_id: int | None = None,
        limit: int = 500,
    ) -> list[dict[str, Any]]:
        apps = (
            self._query(date_from, date_to, date_basis, business_id, cr_id=cr_id)
            .options(*_FORM_LOADS, joinedload(Application.business))
            .order_by(Application.created_at.desc())
            .limit(limit)
            .all()
        )
        previous_ids = self._previous_entry_ids([a.id for a in apps])
        out = []
        for app in apps:
            od: OwnershipDetail | None = app.ownership_detail
            filled, missing = form_completeness(app)
            out.append({
                "id": app.id,
                "application_number": app.application_number,
                "customer_name": app.customer_name,
                "project_name": app.business_name,
                "status": _status(app).value,
                "entry_type": "previous" if app.id in previous_ids else "new",
                "entered_at": app.created_at.isoformat() if app.created_at else None,
                "application_date": app.application_date.isoformat() if app.application_date else None,
                "package": od.package if od else None,
                "total_price": float(od.total_price) if od and od.total_price is not None else None,
                "fields_filled": filled,
                "fields_total": FORM_FIELD_TOTAL,
                "missing_fields": missing,
            })
        return out
