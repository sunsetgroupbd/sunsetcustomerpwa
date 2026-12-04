from __future__ import annotations

import csv
import io
import logging
import re
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any

import openpyxl
from openpyxl.styles import Font, PatternFill
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.security import get_password_hash
from app.models.application import (
    ApplicantInfo,
    Application,
    ApplicationStatus,
    ApplicationStatusHistory,
    BankDetail,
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

logger = logging.getLogger(__name__)

TEMPLATE_COLUMNS: list[str] = [
    "full_name",
    "mobile",
    "email",
    "business_code",
    "package_type",
    "number_of_ownership",
    "total_price",
    "discount_amount",
    "application_date",
    "application_status",
    "lead_source",
    "father_name",
    "mother_name",
    "spouse_name",
    "date_of_birth",
    "nid_number",
    "passport_number",
    "tin_number",
    "present_address",
    "permanent_address",
    "company_name",
    "designation",
    "office_address",
    "bank_name",
    "branch",
    "account_name",
    "account_number",
    "token_money",
    "booking_money",
    "booking_date",
    "booking_installment_count",
    "installment_type",
    "number_of_installments",
    "installment_amount",
    "installment_start_date",
    "already_paid_amount",
    "dues_amount",
    "nominee_name",
    "nominee_relationship",
    "nominee_mobile",
    "nominee_nid",
]

SAMPLE_ROW: list[Any] = [
    "Md. Karim Ahmed",
    "01711223344",
    "karim@example.com",
    "SCH",
    "Bronze",
    1,
    350000,
    0,
    "2025-11-15",
    "approved",
    "Facebook",
    "Md. Abdul Hakim",
    "Mrs. Amena Begum",
    "Mrs. Nasrin Akter",
    "1985-05-20",
    "19851234567890",
    "",
    "",
    "House 12, Road 4, Dhanmondi, Dhaka",
    "Village: Rampur, Cumilla",
    "ABC Trading Ltd.",
    "Managing Director",
    "Motijheel, Dhaka",
    "Dutch-Bangla Bank",
    "Dhanmondi Branch",
    "Md. Karim Ahmed",
    "1101012345678",
    10000,
    100000,
    "2025-11-20",
    1,
    "monthly",
    12,
    20833,
    "2025-12-20",
    100000,
    250000,
    "Mrs. Nasrin Akter",
    "Spouse",
    "01811223344",
    "19901234567890",
]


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

    def _next_app_number(self, business_id: int, code: str) -> str:
        year = datetime.now(timezone.utc).year
        prefix = f"{code}-{year}-"
        existing = (
            self.db.query(Application.application_number)
            .filter(Application.application_number.like(f"{prefix}%"))
            .all()
        )
        max_seq = 0
        for (num,) in existing:
            try:
                seq_part = int(num.split("-")[-1])
                if seq_part > max_seq:
                    max_seq = seq_part
            except Exception:
                continue
        return f"{prefix}{max_seq + 1:05d}"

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

        businesses = self.db.query(Business).all()
        biz_by_code = {b.code.upper(): b for b in businesses}
        default_biz = businesses[0] if businesses else None

        created = 0
        skipped = 0
        errors: list[str] = []

        for idx, row in enumerate(rows, start=2):
            try:
                full_name = _clean_str(row.get("full_name"))
                mobile = _normalize_phone(row.get("mobile"))
                if not full_name or not mobile:
                    skipped += 1
                    errors.append(f"Row {idx}: Missing required 'full_name' or 'mobile'.")
                    continue

                # 1. Find or create customer user
                customer = self.db.query(User).filter(User.mobile == mobile).first()
                email_val = _clean_str(row.get("email"))
                if not customer:
                    if email_val:
                        dup_email = self.db.query(User).filter(func.lower(User.email) == email_val.lower()).first()
                        if dup_email:
                            email_val = None
                    customer = User(
                        full_name=full_name,
                        mobile=mobile,
                        email=email_val.lower() if email_val else None,
                        password_hash=get_password_hash("Sunset@123"),
                        role=UserRole.customer,
                        is_active=True,
                        is_verified=True,
                    )
                    self.db.add(customer)
                    self.db.flush()
                    self.db.add(
                        CustomerProfile(
                            user_id=customer.id,
                            lead_source=_clean_str(row.get("lead_source")) or "Legacy Import",
                        )
                    )
                    self.db.flush()

                # 2. Match business
                b_code = (_clean_str(row.get("business_code")) or "").upper()
                biz = biz_by_code.get(b_code) or default_biz
                if not biz:
                    skipped += 1
                    errors.append(f"Row {idx}: No business division configured in database.")
                    continue

                # 3. Parse status
                raw_status = (_clean_str(row.get("application_status")) or "approved").lower()
                app_status = ApplicationStatus.APPROVED
                for st in ApplicationStatus:
                    if st.value == raw_status:
                        app_status = st
                        break

                total_price = _parse_decimal(row.get("total_price"), 0)
                already_paid = _parse_decimal(row.get("already_paid_amount"), 0)
                dues_val = row.get("dues_amount")
                dues_amount = _parse_decimal(dues_val) if dues_val not in (None, "") else max(Decimal("0"), total_price - already_paid)

                pay_status = PaymentStatus.PENDING
                if total_price > 0 and already_paid >= total_price:
                    pay_status = PaymentStatus.PAID
                elif already_paid > 0:
                    pay_status = PaymentStatus.PARTIAL

                app_date = _parse_date(row.get("application_date")) or date.today()
                app_num = self._next_app_number(biz.id, biz.code)

                app = Application(
                    application_number=app_num,
                    customer_id=customer.id,
                    business_id=biz.id,
                    lead_source=_clean_str(row.get("lead_source")) or "Legacy Import",
                    application_date=app_date,
                    application_status=app_status,
                    payment_status=pay_status,
                    declaration_accepted=True,
                    is_edit_unlocked=False,
                    submitted_at=datetime.now(timezone.utc),
                )
                self.db.add(app)
                self.db.flush()

                # 4. ApplicantInfo
                self.db.add(
                    ApplicantInfo(
                        application_id=app.id,
                        full_name_en=full_name,
                        mobile_number=mobile,
                        personal_email=email_val,
                        father_name=_clean_str(row.get("father_name")),
                        mother_name=_clean_str(row.get("mother_name")),
                        spouse_name=_clean_str(row.get("spouse_name")),
                        date_of_birth=_parse_date(row.get("date_of_birth")),
                        nid_number=_clean_str(row.get("nid_number")),
                        passport_number=_clean_str(row.get("passport_number")),
                        tin_number=_clean_str(row.get("tin_number")),
                        present_address=_clean_str(row.get("present_address")),
                        permanent_address=_clean_str(row.get("permanent_address")),
                        company_name=_clean_str(row.get("company_name")),
                        designation=_clean_str(row.get("designation")),
                        office_address=_clean_str(row.get("office_address")),
                    )
                )

                # 5. OwnershipDetail
                shares = max(1, _parse_int(row.get("number_of_ownership"), 1))
                discount = _parse_decimal(row.get("discount_amount"), 0)
                price_per = (total_price / shares) if shares > 0 else total_price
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

                # 6. PaymentDetail
                self.db.add(
                    PaymentDetail(
                        application_id=app.id,
                        token_money=_parse_decimal(row.get("token_money"), 0),
                        booking_money=_parse_decimal(row.get("booking_money"), 0),
                        booking_money_date=_parse_date(row.get("booking_date")),
                        booking_installment_count=max(1, _parse_int(row.get("booking_installment_count"), 1)),
                        installment_type=_clean_str(row.get("installment_type")) or "monthly",
                        number_of_installments=_parse_int(row.get("number_of_installments"), 0),
                        installment_amount=_parse_decimal(row.get("installment_amount"), 0),
                        installment_starting_date=_parse_date(row.get("installment_start_date")),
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
                            cell_number=_normalize_phone(row.get("nominee_mobile")) or None,
                            nid_or_passport=_clean_str(row.get("nominee_nid")),
                        )
                    )

                # 9. Initial verified payment transaction if already_paid_amount > 0
                if already_paid > 0:
                    self.db.add(
                        PaymentTransaction(
                            application_id=app.id,
                            recorded_by_id=admin_user.id,
                            verified_by_id=admin_user.id,
                            category=PaymentCategory.BOOKING_MONEY,
                            amount=already_paid,
                            payment_method="bank_transfer",
                            payment_date=app_date,
                            verification_status=PaymentTransactionStatus.VERIFIED,
                            accounts_verified_at=datetime.now(timezone.utc),
                            notes="Imported legacy paid balance",
                        )
                    )

                self.db.add(
                    ApplicationStatusHistory(
                        application_id=app.id,
                        previous_status=None,
                        new_status=app_status,
                        changed_by_id=admin_user.id,
                        reason=f"Legacy application imported by {admin_user.full_name}.",
                    )
                )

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
