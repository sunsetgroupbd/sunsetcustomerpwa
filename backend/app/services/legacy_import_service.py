from __future__ import annotations

import calendar
import csv
import io
import logging
import re
from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_DOWN
from typing import Any

import openpyxl
from openpyxl.styles import Font, PatternFill
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.security import get_password_hash
from app.core.exceptions import AppException, ManualEntryWarningsException, ValidationError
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
from app.models.payment_transaction import (
    PaymentCategory,
    PaymentTransaction,
    PaymentTransactionStatus,
)
from app.models.user import User, UserRole
from app.services.audit_service import AuditService
from app.services.identifier_service import (
    build_legacy_customer_id_number,
    clean_customer_ref,
    next_application_number,
    next_customer_id_number,
)

logger = logging.getLogger(__name__)

# Keep the template in sync with the fields captured by Phase 1, Phase 2 and the
# payment schedule. Existing files that only use the older columns still import
# without changes.
TEMPLATE_COLUMNS: list[str] = [
    "full_name",
    "mobile",
    "email",
    "customer_id_number",
    "ref_id",
    "business_code",
    "division_name",
    "package_type",
    "number_of_ownership",
    "total_price",
    "discount_amount",
    "application_date",
    "application_status",
    "phase2_status",
    "lead_source",
    "dealing_officer_name",
    "father_name",
    "mother_name",
    "spouse_name",
    "date_of_birth",
    "nationality",
    "religion",
    "nid_number",
    "passport_number",
    "tin_number",
    "present_address",
    "permanent_address",
    "phone_number",
    "cell_number",
    "company_name",
    "designation",
    "profession",
    "occupation",
    "office_address",
    "bank_name",
    "branch",
    "account_name",
    "account_number",
    "token_money",
    "booking_money",
    "booking_date",
    "booking_installment_count",
    "booking_installment_amount",
    "booking_rest_due_date",
    "installment_type",
    "number_of_installments",
    "installment_amount",
    "installment_start_date",
    "installment_rest_due_date",
    "already_paid_amount",
    "dues_amount",
    "nominee_name",
    "nominee_relationship",
    "nominee_father_or_husband_name",
    "nominee_mobile",
    "nominee_nid",
    "nominee_date_of_birth",
]

SAMPLE_DATA: dict[str, Any] = {
    "full_name": "Md. Karim Ahmed",
    "mobile": "01711223344",
    "email": "karim@example.com",
    "customer_id_number": "",
    "ref_id": "0042",
    "business_code": "SCH",
    "division_name": "SED",
    "package_type": "Bronze",
    "number_of_ownership": 1,
    "total_price": 350000,
    "discount_amount": 0,
    "application_date": "2025-11-15",
    "application_status": "approved",
    "phase2_status": "draft",
    "lead_source": "Facebook",
    "dealing_officer_name": "Md. Rakib Hasan",
    "father_name": "Md. Abdul Hakim",
    "mother_name": "Mrs. Amena Begum",
    "spouse_name": "Mrs. Nasrin Akter",
    "date_of_birth": "1985-05-20",
    "nationality": "Bangladeshi",
    "religion": "Islam",
    "nid_number": "19851234567890",
    "passport_number": "",
    "tin_number": "",
    "present_address": "House 12, Road 4, Dhanmondi, Dhaka",
    "permanent_address": "Village: Rampur, Cumilla",
    "phone_number": "02-9551234",
    "cell_number": "01711223344",
    "company_name": "ABC Trading Ltd.",
    "designation": "Managing Director",
    "profession": "Business",
    "occupation": "Managing Director",
    "office_address": "Motijheel, Dhaka",
    "bank_name": "Dutch-Bangla Bank",
    "branch": "Dhanmondi Branch",
    "account_name": "Md. Karim Ahmed",
    "account_number": "1101012345678",
    "token_money": 10000,
    "booking_money": 100000,
    "booking_date": "2025-11-20",
    "booking_installment_count": 2,
    "booking_installment_amount": 45000,
    "booking_rest_due_date": "",
    "installment_type": "monthly",
    "number_of_installments": 12,
    "installment_amount": 20000,
    "installment_start_date": "2025-12-20",
    "installment_rest_due_date": "2026-12-20",
    "already_paid_amount": 100000,
    "dues_amount": 250000,
    "nominee_name": "Mrs. Nasrin Akter",
    "nominee_relationship": "Spouse",
    "nominee_father_or_husband_name": "Md. Abdul Karim",
    "nominee_mobile": "01811223344",
    "nominee_nid": "19901234567890",
    "nominee_date_of_birth": "1990-05-15",
}

SAMPLE_ROW: list[Any] = [SAMPLE_DATA.get(column, "") for column in TEMPLATE_COLUMNS]

APPLICATION_STATUS_ALIASES = {
    "active": "approved",
    "complete": "approved",
    "completed": "approved",
    "running": "approved",
    "processing": "under_review",
    "review": "under_review",
    "pending": "under_review",
    "new": "submitted",
    "hold": "on_hold",
    "canceled": "cancelled",
    "cancel": "cancelled",
}

PHASE2_STATUSES = {"draft", "submitted", "under_review", "correction_required", "approved", "rejected"}
PHASE2_STATUS_ALIASES = {
    "complete": "approved",
    "completed": "approved",
    "pending": "submitted",
    "review": "under_review",
    "correction": "correction_required",
    "canceled": "rejected",
    "cancel": "rejected",
}


def _normalize_phone(raw: Any) -> str:
    if raw is None:
        return ""
    s = re.sub(r"[^\d]", "", str(raw).strip())
    if s.startswith("880") and len(s) >= 13:
        s = "0" + s[3:]
    elif len(s) == 10 and s.startswith("1"):
        s = "0" + s
    return s


def _parse_date(raw: Any) -> date | None:
    if raw is None or raw == "":
        return None
    if isinstance(raw, datetime):
        return raw.date()
    if isinstance(raw, date):
        return raw
    s = str(raw).strip()
    if not s:
        return None
    for fmt in ("%Y-%m-%d", "%d/%m/%Y", "%m/%d/%Y", "%d-%m-%Y", "%Y/%m/%d"):
        try:
            return datetime.strptime(s[:10], fmt).date()
        except ValueError:
            continue
    return None


def _parse_decimal(raw: Any, default: float = 0.0) -> Decimal:
    if raw is None or raw == "":
        return Decimal(str(default))
    try:
        cleaned = re.sub(r"[^\d.-]", "", str(raw))
        return Decimal(cleaned) if cleaned else Decimal(str(default))
    except Exception:
        return Decimal(str(default))


def _parse_int(raw: Any, default: int = 0) -> int:
    if raw is None or raw == "":
        return default
    try:
        return int(float(str(raw).strip()))
    except Exception:
        return default


def _clean_str(raw: Any) -> str | None:
    if raw is None:
        return None
    s = str(raw).strip()
    return s if s else None


def _add_months(value: date | None, months: int) -> date | None:
    if not value:
        return None
    month_index = value.month - 1 + months
    year = value.year + month_index // 12
    month = month_index % 12 + 1
    day = min(value.day, calendar.monthrange(year, month)[1])
    return date(year, month, day)


def _iso_date(value: date | None) -> str:
    return value.isoformat() if value else ""


def _parse_application_status(raw: Any, default: ApplicationStatus) -> ApplicationStatus:
    value = (_clean_str(raw) or "").lower().replace(" ", "_").replace("-", "_")
    value = APPLICATION_STATUS_ALIASES.get(value, value)
    for status in ApplicationStatus:
        if status.value == value:
            return status
    return default


def _parse_phase2_status(raw: Any) -> str:
    value = (_clean_str(raw) or "draft").lower().replace(" ", "_").replace("-", "_")
    value = PHASE2_STATUS_ALIASES.get(value, value)
    return value if value in PHASE2_STATUSES else "draft"


def _normalize_money(value: Decimal) -> Decimal:
    return max(Decimal("0"), Decimal(str(value))).quantize(Decimal("0.01"))


def _build_schedule_rows(
    total_due: Decimal,
    count: int,
    start_date: date | None,
    per_emi: Decimal | None = None,
    interval_months: int = 1,
    rest_due_date: date | None = None,
) -> tuple[list[dict[str, Any]], Decimal]:
    """Build the same booking/installment schedule the application form creates.

    The schedule always totals ``total_due``. When the requested per-installment
    amount does not cover the full due, the shortfall becomes a separate
    ``rest_due`` row, matching the CR payment screen.
    """
    total = _normalize_money(total_due)
    safe_count = max(1, int(count or 1))
    safe_interval = max(1, int(interval_months or 1))
    if total <= 0:
        return [], Decimal("0")

    def date_for(index: int) -> str:
        return _iso_date(_add_months(start_date, index * safe_interval))

    def row(number: int, amount: Decimal) -> dict[str, Any]:
        return {
            "installment_no": number,
            "date": date_for(number - 1),
            "amount": float(_normalize_money(amount)),
            "row_type": "installment",
        }

    rows: list[dict[str, Any]] = []
    rest_due = Decimal("0")

    if safe_count == 1:
        rows.append(row(1, total))
    elif per_emi is not None and per_emi > 0:
        requested = _normalize_money(per_emi)
        first_total = requested * (safe_count - 1)

        if first_total > total:
            # The per-installment amount is too high; split the total equally.
            base = (total / safe_count).quantize(Decimal("0.01"), rounding=ROUND_DOWN)
            last = total - base * (safe_count - 1)
            for index in range(safe_count):
                rows.append(row(index + 1, last if index == safe_count - 1 else base))
        else:
            last = total - first_total
            if last > requested:
                for index in range(safe_count):
                    rows.append(row(index + 1, requested))
                rest_due = total - requested * safe_count
            else:
                for index in range(safe_count):
                    rows.append(row(index + 1, last if index == safe_count - 1 else requested))
    else:
        base = (total / safe_count).quantize(Decimal("0.01"), rounding=ROUND_DOWN)
        last = total - base * (safe_count - 1)
        for index in range(safe_count):
            rows.append(row(index + 1, last if index == safe_count - 1 else base))

    rest_due = _normalize_money(rest_due)
    if rest_due > 0:
        rows.append(
            {
                "installment_no": len(rows) + 1,
                "date": _iso_date(rest_due_date or _add_months(start_date, safe_count * safe_interval)),
                "amount": float(rest_due),
                "row_type": "rest_due",
            }
        )

    return rows, rest_due


def _entered_schedule_rows(raw: Any, total_due: Decimal, label: str) -> list[dict[str, Any]] | None:
    """Rows the CR checked or edited on the manual form, or None to generate them.

    They must add up to the amount they cover, so the ledger and Rest Due
    balances stay correct. Rest Due rows always come last.
    """
    if not isinstance(raw, list) or not raw:
        return None
    rows: list[tuple[str, date, Decimal]] = []
    for item in raw:
        item = item if isinstance(item, dict) else {}
        when = _parse_date(item.get("date"))
        amount = _normalize_money(_parse_decimal(item.get("amount"), 0))
        if not when or amount <= 0:
            raise ValidationError(f"Every {label} row needs a date and an amount.")
        kind = "rest_due" if item.get("row_type") == "rest_due" else "installment"
        rows.append((kind, when, amount))

    entered = sum((amount for _, _, amount in rows), Decimal("0"))
    expected = _normalize_money(total_due)
    if abs(entered - expected) > Decimal("0.01"):
        raise ValidationError(
            f"{label.capitalize()} rows add up to {entered:,.2f} but should be {expected:,.2f}."
        )

    ordered = [r for r in rows if r[0] == "installment"] + [r for r in rows if r[0] == "rest_due"]
    return [
        {
            "installment_no": number,
            "date": _iso_date(when),
            "amount": float(amount),
            "row_type": kind,
        }
        for number, (kind, when, amount) in enumerate(ordered, start=1)
    ]


def _installment_interval(installment_type: str | None) -> int:
    value = (installment_type or "monthly").lower().replace("-", "_")
    if value in ("quarterly", "quarter"):
        return 3
    if value in ("half_yearly", "halfyearly", "semi_annual", "semi_annually"):
        return 6
    if value in ("yearly", "annual", "annually"):
        return 12
    return 1


def generate_sample_template(fmt: str = "xlsx") -> tuple[bytes, str, str]:
    fmt_clean = (fmt or "xlsx").strip().lower()
    if fmt_clean == "csv":
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(TEMPLATE_COLUMNS)
        writer.writerow(SAMPLE_ROW)
        return buf.getvalue().encode("utf-8-sig"), "text/csv", "sunset_applications_import_template.csv"

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Applications Import"
    ws.append(TEMPLATE_COLUMNS)
    ws.append(SAMPLE_ROW)

    header_fill = PatternFill(start_color="008751", end_color="008751", fill_type="solid")
    header_font = Font(bold=True, color="FFFFFF", size=11)
    for cell in ws[1]:
        cell.fill = header_fill
        cell.font = header_font

    for col in ws.columns:
        max_len = max(len(str(c.value or "")) for c in col)
        ws.column_dimensions[col[0].column_letter].width = min(max(max_len + 4, 14), 36)

    out = io.BytesIO()
    wb.save(out)
    return (
        out.getvalue(),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "sunset_applications_import_template.xlsx",
    )


class LegacyImportService:
    def __init__(self, db: Session):
        self.db = db

    def _next_app_number(
        self,
        business_code: str,
        package: str | None = None,
        application_date: date | None = None,
    ) -> str:
        return next_application_number(
            self.db, business_code, package, application_date
        )

    def _record_paid_balance(
        self,
        application: Application,
        booking_rows: list[dict[str, Any]],
        installment_rows: list[dict[str, Any]],
        already_paid: Decimal,
        payment_date: date,
        admin_user: User,
        now: datetime,
        token_money: Decimal = Decimal("0"),
    ) -> None:
        """Apply already-collected money to the oldest schedule rows.

        Legacy rows often contain a single total paid amount. The token is
        always the first money a customer pays, so it is taken out first as an
        unlinked ``other`` receipt (the schedule rows never include it). The
        rest goes to the oldest booking/installment rows, which keeps the CR
        ledger, booking-money lock and Rest Due balances accurate. Anything left
        after every row is also kept as an unlinked receipt so the total paid
        amount still reconciles.
        """
        remaining = _normalize_money(already_paid)
        if remaining <= 0:
            return

        token_paid = min(remaining, _normalize_money(token_money))
        if token_paid > 0:
            self.db.add(
                PaymentTransaction(
                    application_id=application.id,
                    recorded_by_id=admin_user.id,
                    verified_by_id=admin_user.id,
                    category=PaymentCategory.OTHER,
                    installment_number=None,
                    amount=token_paid,
                    payment_method="bank_transfer",
                    payment_date=payment_date,
                    verification_status=PaymentTransactionStatus.VERIFIED,
                    accounts_verified_at=now,
                    notes="Legacy paid balance: token money.",
                )
            )
            remaining -= token_paid

        for category, rows in (
            (PaymentCategory.BOOKING_MONEY, booking_rows),
            (PaymentCategory.INSTALLMENT, installment_rows),
        ):
            for schedule_row in rows:
                if remaining <= 0:
                    break
                planned = _normalize_money(Decimal(str(schedule_row.get("amount") or 0)))
                if planned <= 0:
                    continue
                allocated = min(remaining, planned)
                self.db.add(
                    PaymentTransaction(
                        application_id=application.id,
                        recorded_by_id=admin_user.id,
                        verified_by_id=admin_user.id,
                        category=category,
                        installment_number=int(schedule_row.get("installment_no") or 0) or None,
                        amount=allocated,
                        scheduled_amount=planned,
                        carried_due=Decimal("0"),
                        outstanding_after=planned - allocated,
                        payment_method="bank_transfer",
                        payment_date=payment_date,
                        verification_status=PaymentTransactionStatus.VERIFIED,
                        accounts_verified_at=now,
                        notes="Legacy paid balance",
                    )
                )
                remaining -= allocated

        if remaining > 0:
            self.db.add(
                PaymentTransaction(
                    application_id=application.id,
                    recorded_by_id=admin_user.id,
                    verified_by_id=admin_user.id,
                    category=PaymentCategory.OTHER,
                    installment_number=None,
                    amount=remaining,
                    payment_method="bank_transfer",
                    payment_date=payment_date,
                    verification_status=PaymentTransactionStatus.VERIFIED,
                    accounts_verified_at=now,
                    notes="Legacy paid balance not tied to a schedule row (token/advance).",
                )
            )

    def import_file(self, file_bytes: bytes, filename: str, admin_user: User) -> dict:
        ext = (filename or "").lower().rsplit(".", 1)[-1]
        rows: list[dict[str, Any]] = []

        if ext in ("xlsx", "xlsm"):
            wb = openpyxl.load_workbook(io.BytesIO(file_bytes), data_only=True)
            ws = wb.active
            all_rows = list(ws.iter_rows(values_only=True))
            if not all_rows:
                return {"created": 0, "skipped": 0, "total": 0, "errors": ["Excel sheet is empty."]}
            headers = [str(h or "").strip().lower() for h in all_rows[0]]
            for r in all_rows[1:]:
                if not any(cell is not None and str(cell).strip() != "" for cell in r):
                    continue
                row_dict = {headers[i]: r[i] for i in range(min(len(headers), len(r))) if headers[i]}
                rows.append(row_dict)
        elif ext == "csv":
            text_data = file_bytes.decode("utf-8-sig", errors="replace")
            reader = csv.DictReader(io.StringIO(text_data))
            for r in reader:
                cleaned = {str(k or "").strip().lower(): v for k, v in r.items() if k}
                if any(v is not None and str(v).strip() != "" for v in cleaned.values()):
                    rows.append(cleaned)
        else:
            return {"created": 0, "skipped": 0, "total": 0, "errors": ["Unsupported file type. Please upload .xlsx or .csv"]}

        created = 0
        skipped = 0
        errors: list[str] = []
        now = datetime.now(timezone.utc)

        for idx, row in enumerate(rows, start=2):
            try:
                self.import_row(row, admin_user, now)
                self.db.commit()
                created += 1
            except Exception as exc:
                self.db.rollback()
                skipped += 1
                errors.append(f"Row {idx}: {str(exc)}")

        return {
            "created": created,
            "skipped": skipped,
            "total": len(rows),
            "errors": errors[:30],
        }

    def _manual_entry_warnings(self, data: dict[str, Any]) -> list[str]:
        """Short, human-readable warnings shown before a manual entry is saved.

        These are soft warnings: the user can confirm and continue. They catch the
        common mistakes without blocking legitimate repeat applications.
        """
        warnings: list[str] = []
        mobile = _normalize_phone(data.get("mobile"))
        if not mobile:
            return warnings

        full_name = (_clean_str(data.get("full_name")) or "").strip()
        customer = self.db.query(User).filter(User.mobile == mobile).first()

        # 1. Same phone but a different applicant name.
        if customer and full_name:
            existing_name = (customer.full_name or "").strip()
            if existing_name and existing_name.casefold() != full_name.casefold():
                warnings.append(
                    f'This phone number already belongs to "{existing_name}", '
                    f'but you entered "{full_name}". Continue only if this is the same person.'
                )

        # 2. Customer ID already used by somebody else.
        customer_id_number = _clean_str(data.get("customer_id_number"))
        if customer_id_number:
            owner = (
                self.db.query(User)
                .filter(
                    User.customer_id_number == customer_id_number,
                    User.mobile != mobile,
                )
                .first()
            )
            if owner:
                owner_label = f' ({owner.full_name})' if owner.full_name else ""
                warnings.append(
                    f'Customer ID "{customer_id_number}" already belongs to another '
                    f'customer{owner_label}. It will be ignored for this entry.'
                )

        # 3. Ownership ID No. already used on another application. Older
        # entries only kept it as the last part of the customer ID.
        ref = clean_customer_ref(data.get("ref_id"))
        if ref:
            used_by = (
                self.db.query(Application.application_number)
                .filter(
                    Application.ownership_ref == ref,
                    Application.is_archived.is_(False),
                )
                .first()
            )
            if used_by:
                label = used_by[0]
            else:
                holder = (
                    self.db.query(User.customer_id_number)
                    .filter(User.customer_id_number.endswith(f"-{ref}", autoescape=True))
                    .first()
                )
                label = f"customer {holder[0]}" if holder else None
            if label:
                warnings.append(
                    f'Ownership ID "{ref}" is already used ({label}). '
                    "Continue only if this is correct."
                )

        # 4. Same customer, project, package, price and date already on file.
        business_code = (_clean_str(data.get("business_code")) or "").upper()
        business = (
            self.db.query(Business)
            .filter(func.upper(Business.code) == business_code)
            .first()
            if business_code
            else None
        )
        package = _clean_str(data.get("package_type"))
        total_price = _parse_decimal(data.get("total_price"), Decimal("0"))
        application_date = _parse_date(data.get("application_date"))

        if customer and business:
            query = (
                self.db.query(Application)
                .join(OwnershipDetail, OwnershipDetail.application_id == Application.id)
                .filter(
                    Application.customer_id == customer.id,
                    Application.business_id == business.id,
                    Application.is_archived.is_(False),
                )
            )
            if package:
                query = query.filter(func.lower(OwnershipDetail.package) == package.lower())
            if total_price:
                query = query.filter(OwnershipDetail.total_price == total_price)
            if application_date:
                query = query.filter(Application.application_date == application_date)

            existing = query.first()
            if existing:
                warnings.append(
                    f'A similar application already exists ({existing.application_number}). '
                    "Continue only if this is a different application."
                )

        return warnings

    @staticmethod
    def _missing_manual_entry_fields(data: dict[str, Any]) -> list[str]:
        """Labels of the fields a manual previous entry must fill in.

        Only the manual form enforces these. Excel/CSV import keeps accepting
        older, incomplete rows.
        """
        def filled(key: str) -> bool:
            return bool(_clean_str(data.get(key)))

        def positive(key: str) -> bool:
            return _parse_decimal(data.get(key), Decimal("0")) > 0

        required: list[tuple[bool, str]] = [
            (bool(re.search(r"[A-Za-z0-9]", str(data.get("ref_id") or ""))), "Ownership ID No."),
            (bool(_parse_date(data.get("application_date"))), "Application date"),
            (filled("full_name"), "Applicant name (English)"),
            (filled("full_name_bn"), "Applicant name (Bangla)"),
            (filled("father_name"), "Father's name"),
            (filled("mother_name"), "Mother's name"),
            (filled("present_address"), "Present address"),
            (filled("permanent_address"), "Permanent address"),
            (bool(_normalize_phone(data.get("mobile"))), "Mobile number"),
            (filled("nationality"), "Nationality"),
            (bool(_parse_date(data.get("date_of_birth"))), "Date of birth"),
            (filled("nid_number") or filled("passport_number"), "NID / Passport no."),
            (filled("religion"), "Religion"),
            (filled("nominee_name"), "Nominee name"),
            (filled("nominee_relationship"), "Nominee relationship"),
            (filled("nominee_father_or_husband_name"), "Nominee father/husband name"),
            (filled("nominee_mobile"), "Nominee mobile"),
            (filled("nominee_nid"), "Nominee NID / Passport no."),
            (bool(_parse_date(data.get("nominee_date_of_birth"))), "Nominee date of birth"),
            (filled("business_code"), "Project"),
            (filled("package_type"), "Package"),
            (_parse_int(data.get("number_of_ownership"), 0) >= 1, "Number of ownership"),
            (positive("total_price"), "Total price"),
            (positive("booking_money"), "Booking money"),
            (bool(_parse_date(data.get("booking_date"))), "Booking date"),
            (filled("installment_type"), "Installment type"),
            (filled("dealing_officer_name"), "Dealing officer (Sales)"),
            (filled("division_name"), "Division name / form type"),
            (filled("remarks"), "Remarks"),
        ]
        # Installment details matter only when there are installments; zero
        # installments is a valid one-time payment plan.
        if _parse_int(data.get("number_of_installments"), 0) > 0:
            required += [
                (positive("installment_amount") or bool(data.get("installment_schedule")), "Amount per installment"),
                (bool(_parse_date(data.get("installment_start_date"))), "First installment date"),
            ]
        if (_clean_str(data.get("division_name")) or "").lower() == "others":
            required.append((filled("division_name_custom"), "Custom division name"))
        return [label for ok, label in required if not ok]

    def create_manual_entry(self, data: dict[str, Any], user: User) -> Application:
        """Create one previous application from the manual entry form.

        Uses the same row importer as Excel/CSV so schedules, already-paid
        allocation, Phase 2 fields and audit history stay identical.
        """
        full_name = _clean_str(data.get("full_name"))
        mobile = _normalize_phone(data.get("mobile"))
        if not full_name or not mobile:
            raise ValidationError("Applicant name and mobile number are required.")
        if not _parse_date(data.get("application_date")):
            raise ValidationError(
                "Application date is required for a previous application."
            )
        if not _clean_str(data.get("package_type")):
            raise ValidationError("Package is required to generate the previous application ID.")
        missing = self._missing_manual_entry_fields(data)
        if missing:
            raise ValidationError("Required fields are missing: " + ", ".join(missing) + ".")

        warnings = self._manual_entry_warnings(data)
        if warnings and not data.get("confirm_warnings"):
            raise ManualEntryWarningsException(warnings)
        try:
            app = self.import_row(dict(data), user, source="manual")
            remarks = _clean_str(data.get("remarks"))
            if remarks:
                self.db.add(
                    ApplicationRemark(
                        application_id=app.id,
                        user_id=user.id,
                        remark=remarks,
                        visibility="internal",
                    )
                )
            AuditService(self.db).log(
                user.id,
                "legacy_entry.manual_created",
                "application",
                str(app.id),
                metadata={
                    "application_number": app.application_number,
                    "customer_name": app.applicant_info.full_name_en
                    if app.applicant_info
                    else None,
                },
            )
            self.db.commit()
        except AppException:
            self.db.rollback()
            raise
        except ValueError as exc:
            # A plain ValueError would reach the user as a server error.
            self.db.rollback()
            raise ValidationError(str(exc)) from exc
        except Exception:
            self.db.rollback()
            raise
        self.db.refresh(app)
        return app

    def import_row(
        self,
        row: dict[str, Any],
        user: User,
        now: datetime | None = None,
        source: str = "imported",
    ) -> Application:
        """Validate one row and create its application, schedules and receipts.

        Raises ``ValueError`` for an unusable row. The caller owns the
        transaction and decides whether to commit or roll back.
        """
        now = now or datetime.now(timezone.utc)
        full_name = _clean_str(row.get("full_name"))
        mobile = _normalize_phone(row.get("mobile"))
        if not full_name or not mobile:
            raise ValueError("Missing required 'full_name' or 'mobile'.")

        # 1. Find or create customer user and profile
        customer = self.db.query(User).filter(User.mobile == mobile).first()
        email_val = _clean_str(row.get("email"))
        customer_id_number = _clean_str(row.get("customer_id_number"))
        if customer_id_number:
            duplicate_id = (
                self.db.query(User.id)
                .filter(User.customer_id_number == customer_id_number)
                .first()
            )
            if duplicate_id and (not customer or duplicate_id[0] != customer.id):
                customer_id_number = None

        if not customer:
            if email_val:
                dup_email = self.db.query(User).filter(func.lower(User.email) == email_val.lower()).first()
                if dup_email:
                    email_val = None
            customer = User(
                full_name=full_name,
                mobile=mobile,
                email=email_val.lower() if email_val else None,
                customer_id_number=customer_id_number,
                password_hash=get_password_hash("Sunset@123"),
                role=UserRole.customer,
                is_active=True,
                is_verified=True,
            )
            self.db.add(customer)
            self.db.flush()
        elif customer_id_number and not customer.customer_id_number:
            customer.customer_id_number = customer_id_number

        profile = (
            self.db.query(CustomerProfile)
            .filter(CustomerProfile.user_id == customer.id)
            .first()
        )
        lead_source = _clean_str(row.get("lead_source")) or (
            "Legacy Manual Entry" if source == "manual" else "Legacy Import"
        )
        if not profile:
            profile = CustomerProfile(
                user_id=customer.id,
                customer_id_number=customer.customer_id_number,
                lead_source=lead_source,
            )
            self.db.add(profile)
            self.db.flush()
        else:
            if customer.customer_id_number and not profile.customer_id_number:
                profile.customer_id_number = customer.customer_id_number
            if not profile.lead_source:
                profile.lead_source = lead_source

        # 2. Match business
        businesses = self.db.query(Business).all()
        biz_by_code = {b.code.upper(): b for b in businesses}
        default_biz = businesses[0] if businesses else None
        b_code = (_clean_str(row.get("business_code")) or "").upper()
        if source == "manual" and b_code not in biz_by_code:
            raise ValidationError("Select a valid project to generate the previous application ID.")
        biz = biz_by_code.get(b_code) or default_biz
        if not biz:
            raise ValueError("No business division configured in database.")

        # 3. Parse status and payment terms
        app_status = _parse_application_status(
            row.get("application_status"), ApplicationStatus.APPROVED
        )
        phase2_status = _parse_phase2_status(row.get("phase2_status"))

        # Assign the permanent customer ID. Previous applications use the
        # CR-entered reference as the final segment; bulk imports fall back to
        # the auto serial when no reference is supplied.
        if not customer.customer_id_number:
            dob = _parse_date(row.get("date_of_birth"))
            ref_id = _clean_str(row.get("ref_id"))
            if source == "manual" or ref_id:
                if source == "manual" and not dob:
                    raise ValidationError("Date of birth is required to generate the customer ID.")
                try:
                    generated_customer_id = build_legacy_customer_id_number(mobile, dob, ref_id)
                except ValueError as exc:
                    if source == "manual":
                        raise ValidationError(str(exc)) from exc
                    raise
                existing_owner = (
                    self.db.query(User.id)
                    .filter(
                        User.customer_id_number == generated_customer_id,
                        User.id != customer.id,
                    )
                    .first()
                )
                if existing_owner:
                    raise ValidationError(
                        f'Customer ID "{generated_customer_id}" already belongs to another customer.'
                    )
                customer.customer_id_number = generated_customer_id
                if profile and not profile.customer_id_number:
                    profile.customer_id_number = generated_customer_id
            elif app_status == ApplicationStatus.APPROVED:
                generated_customer_id = next_customer_id_number(
                    self.db,
                    mobile,
                    dob,
                )
                customer.customer_id_number = generated_customer_id
                if profile and not profile.customer_id_number:
                    profile.customer_id_number = generated_customer_id

        total_price = _normalize_money(_parse_decimal(row.get("total_price"), 0))
        token_money = _normalize_money(_parse_decimal(row.get("token_money"), 0))
        booking_money = _normalize_money(_parse_decimal(row.get("booking_money"), 0))
        already_paid_raw = row.get("already_paid_amount")
        dues_raw = row.get("dues_amount")
        already_paid = _normalize_money(_parse_decimal(already_paid_raw, 0))
        if (already_paid_raw is None or str(already_paid_raw).strip() == "") and dues_raw not in (None, ""):
            # Allow legacy files that provide the outstanding balance
            # instead of the total already collected.
            already_paid = _normalize_money(
                max(Decimal("0"), total_price - _parse_decimal(dues_raw, 0))
            )
        dues_amount = (
            _normalize_money(_parse_decimal(dues_raw, 0))
            if dues_raw not in (None, "")
            else max(Decimal("0"), total_price - already_paid)
        )

        pay_status = PaymentStatus.PENDING
        if total_price > 0 and already_paid >= total_price:
            pay_status = PaymentStatus.PAID
        elif already_paid > 0:
            pay_status = PaymentStatus.PARTIAL

        app_date = _parse_date(row.get("application_date")) or date.today()
        app_num = self._next_app_number(biz.code, row.get("package_type"), app_date)

        # A CR who manually enters a previous application owns that record so
        # they can find it again after leaving the entry screen.
        entering_role = user.role.value if hasattr(user.role, "value") else str(user.role)
        assigned_cr_id = user.id if source == "manual" and entering_role == "cr" else None

        app = Application(
            application_number=app_num,
            customer_id=customer.id,
            business_id=biz.id,
            lead_source=lead_source,
            dealing_officer_name=_clean_str(row.get("dealing_officer_name")),
            division_name=_clean_str(row.get("division_name")),
            division_name_custom=_clean_str(row.get("division_name_custom")),
            ownership_ref=clean_customer_ref(row.get("ref_id"))[:40] or None,
            assigned_cr_id=assigned_cr_id,
            application_date=app_date,
            application_status=app_status,
            payment_status=pay_status,
            phase2_status=phase2_status,
            declaration_accepted=True,
            is_edit_unlocked=False,
            submitted_at=now,
            accounts_verified_by_id=user.id if already_paid > 0 else None,
            accounts_verified_at=now if already_paid > 0 else None,
        )
        self.db.add(app)
        self.db.flush()

        if assigned_cr_id:
            self.db.add(
                CRAssignment(
                    application_id=app.id,
                    cr_user_id=assigned_cr_id,
                    assigned_by_id=user.id,
                    is_active=True,
                )
            )
            self.db.flush()

        # 4. ApplicantInfo (Phase 1 + Phase 2 fields)
        self.db.add(
            ApplicantInfo(
                application_id=app.id,
                full_name_en=full_name,
                full_name_bn=_clean_str(row.get("full_name_bn")),
                mobile_number=mobile,
                phone_number=_clean_str(row.get("phone_number")),
                cell_number=_clean_str(row.get("cell_number")) or mobile,
                personal_email=email_val,
                father_name=_clean_str(row.get("father_name")),
                mother_name=_clean_str(row.get("mother_name")),
                spouse_name=_clean_str(row.get("spouse_name")),
                date_of_birth=_parse_date(row.get("date_of_birth")),
                nationality=_clean_str(row.get("nationality")) or "Bangladeshi",
                religion=_clean_str(row.get("religion")),
                nid_number=_clean_str(row.get("nid_number")),
                passport_number=_clean_str(row.get("passport_number")),
                tin_number=_clean_str(row.get("tin_number")),
                present_address=_clean_str(row.get("present_address")),
                permanent_address=_clean_str(row.get("permanent_address")),
                company_name=_clean_str(row.get("company_name")),
                designation=_clean_str(row.get("designation")),
                profession=_clean_str(row.get("profession")),
                occupation=_clean_str(row.get("occupation")),
                office_address=_clean_str(row.get("office_address")),
            )
        )

        # 5. OwnershipDetail
        shares = max(1, _parse_int(row.get("number_of_ownership"), 1))
        discount = _normalize_money(_parse_decimal(row.get("discount_amount"), 0))
        # Use the package price recorded at the time when given; otherwise derive it.
        recorded_price = _normalize_money(_parse_decimal(row.get("price_per_ownership"), 0))
        price_per = (
            recorded_price
            if recorded_price > 0
            else (total_price / shares) if shares > 0 else total_price
        )
        self.db.add(
            OwnershipDetail(
                application_id=app.id,
                package=_clean_str(row.get("package_type")) or "Bronze",
                number_of_ownership=shares,
                price_per_ownership=price_per,
                discount=discount,
                total_price=total_price,
            )
        )

        # 6. PaymentDetail with booking + installment schedules
        booking_count = max(1, _parse_int(row.get("booking_installment_count"), 1))
        booking_start_date = _parse_date(row.get("booking_date"))
        booking_per_emi = _parse_decimal(row.get("booking_installment_amount"), 0)
        booking_total = max(Decimal("0"), booking_money - token_money)
        booking_rows = _entered_schedule_rows(row.get("booking_schedule"), booking_total, "booking")
        if booking_rows is None:
            booking_rows, _ = _build_schedule_rows(
                booking_total,
                booking_count,
                booking_start_date,
                booking_per_emi if booking_per_emi > 0 else None,
                interval_months=1,
                rest_due_date=_parse_date(row.get("booking_rest_due_date")),
            )
        else:
            booking_count = sum(1 for r in booking_rows if r["row_type"] == "installment") or 1

        installment_type = _clean_str(row.get("installment_type")) or "monthly"
        installment_count = max(0, _parse_int(row.get("number_of_installments"), 0))
        installment_start_date = _parse_date(row.get("installment_start_date"))
        installment_per_emi = _parse_decimal(row.get("installment_amount"), 0)
        installment_total = max(
            Decimal("0"), total_price - max(token_money, booking_money)
        )
        installment_rows = (
            _entered_schedule_rows(row.get("installment_schedule"), installment_total, "installment")
            if installment_count > 0
            else None
        )
        if installment_rows is None:
            installment_rows, _ = _build_schedule_rows(
                installment_total,
                installment_count,
                installment_start_date,
                installment_per_emi if installment_per_emi > 0 else None,
                interval_months=_installment_interval(installment_type),
                rest_due_date=_parse_date(row.get("installment_rest_due_date")),
            ) if installment_count > 0 else ([], Decimal("0"))
        else:
            installment_count = sum(1 for r in installment_rows if r["row_type"] == "installment")
            installment_start_date = _parse_date(installment_rows[0]["date"])

        self.db.add(
            PaymentDetail(
                application_id=app.id,
                token_money=token_money,
                booking_money=booking_money,
                booking_money_date=booking_start_date,
                booking_installment_count=booking_count,
                booking_installment_amount=(
                    booking_rows[0]["amount"] if booking_rows else booking_per_emi
                ),
                booking_schedule=booking_rows or None,
                installment_type=installment_type,
                number_of_installments=installment_count or None,
                installment_amount=(
                    installment_rows[0]["amount"] if installment_rows else installment_per_emi
                ),
                installment_starting_date=installment_start_date,
                installment_schedule=installment_rows or None,
                dues_amount=dues_amount,
            )
        )

        # 7. BankDetail (if any provided)
        if any(_clean_str(row.get(k)) for k in ("bank_name", "branch", "account_name", "account_number")):
            self.db.add(
                BankDetail(
                    application_id=app.id,
                    bank_name=_clean_str(row.get("bank_name")),
                    branch=_clean_str(row.get("branch")),
                    account_name=_clean_str(row.get("account_name")),
                    account_number=_clean_str(row.get("account_number")),
                )
            )

        # 8. Nominee (if provided)
        nom_name = _clean_str(row.get("nominee_name"))
        if nom_name:
            self.db.add(
                Nominee(
                    application_id=app.id,
                    nominee_number=1,
                    name=nom_name,
                    relationship=_clean_str(row.get("nominee_relationship")),
                    father_or_husband_name=_clean_str(
                        row.get("nominee_father_or_husband_name")
                    ),
                    cell_number=_normalize_phone(row.get("nominee_mobile")) or None,
                    nid_or_passport=_clean_str(row.get("nominee_nid")),
                    date_of_birth=_parse_date(row.get("nominee_date_of_birth")),
                )
            )

        # 9. Apply already-collected money to the matching schedule rows
        self._record_paid_balance(
            app,
            booking_rows,
            installment_rows,
            already_paid,
            app_date,
            user,
            now,
            token_money=token_money,
        )

        # Previous applications are usually approved already: issue their share units.
        from app.services.share_unit_service import ShareUnitService

        ShareUnitService(self.db).sync_safely(app)

        action = "entered manually" if source == "manual" else "imported"
        self.db.add(
            ApplicationStatusHistory(
                application_id=app.id,
                previous_status=None,
                new_status=app_status,
                changed_by_id=user.id,
                reason=f"Legacy application {action} by {user.full_name}.",
            )
        )

        self.db.flush()
        return app
