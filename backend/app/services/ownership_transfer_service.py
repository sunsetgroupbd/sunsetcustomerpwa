"""Share (ownership) transfer workflow.

CR requests a transfer of a whole application to a buyer. A Sub-admin (or
Admin) approves it. When a transfer fee is charged, Accounts must then confirm
the fee was received. On final approval the application moves to the buyer's
customer account; the seller's details are kept as a snapshot so history and
earlier money receipts stay in the seller's name.

Application numbers never change (see the ID policy); only the owner does.

Partial transfer: CR picks unit IDs. On completion the buyer gets a new
"Custom" application holding those units. Price, booking/installment rows and
the paid money are split by value (selected units' value / application price);
the seller keeps the rest under the same application number. Paid money moves
as "share_transfer" adjustment entries, which are not money received.
"""
from __future__ import annotations

import logging
import re
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Any

from sqlalchemy import func
from sqlalchemy.orm import Session, joinedload

from app.core.exceptions import AuthorizationError, ConflictError, NotFoundError, ValidationError
from app.core.security import get_password_hash
from app.models.application import (
    INACTIVE_PURCHASE_STATUSES,
    ApplicantInfo,
    Application,
    ApplicationRemark,
    ApplicationStatus,
    Nominee,
    OwnershipDetail,
    PaymentDetail,
    PaymentStatus,
)
from app.models.business import Business
from app.models.customer import CustomerProfile
from app.models.ownership_transfer import OPEN_TRANSFER_STATUSES, OwnershipTransfer, TransferStatus
from app.models.payment_transaction import (
    TRANSFER_ADJUSTMENT_METHOD,
    PaymentCategory,
    PaymentTransaction,
    PaymentTransactionStatus,
)
from app.models.share_unit import ShareUnit
from app.models.user import User, UserRole
from app.services.audit_service import AuditService
from app.services.identifier_service import next_application_number, next_customer_id_number

logger = logging.getLogger(__name__)

REQUEST_ROLES = {"cr", "admin", "subadmin"}
SUBADMIN_ROLES = {"admin", "subadmin"}
ACCOUNTS_ROLES = {"accounts", "admin"}
VIEW_ROLES = {"cr", "admin", "subadmin", "accounts"}
NEW_CUSTOMER_PASSWORD = "Sunset@123"  # same default as other staff-created customer accounts
NOT_TRANSFERABLE = (ApplicationStatus.DRAFT, ApplicationStatus.REJECTED, *INACTIVE_PURCHASE_STATUSES)

# Buyer text fields: key -> (label, required)
BUYER_TEXT_FIELDS: dict[str, tuple[str, bool]] = {
    "full_name_en": ("Buyer name (English)", True),
    "full_name_bn": ("Buyer name (Bangla)", False),
    "father_name": ("Father's name", True),
    "mother_name": ("Mother's name", True),
    "spouse_name": ("Spouse name", False),
    "mobile": ("Mobile number", True),
    "email": ("Email", False),
    "nationality": ("Nationality", True),
    "religion": ("Religion", False),
    "nid_number": ("NID number", False),
    "passport_number": ("Passport number", False),
    "tin_number": ("TIN number", False),
    "profession": ("Profession", False),
    "present_address": ("Present address", True),
    "permanent_address": ("Permanent address", True),
    "nominee_name": ("Nominee name", True),
    "nominee_relationship": ("Nominee relationship", True),
    "nominee_mobile": ("Nominee mobile", True),
    "nominee_father_or_husband_name": ("Nominee father/husband name", False),
    "nominee_nid": ("Nominee NID / Passport no.", False),
}
BUYER_DATE_FIELDS: dict[str, tuple[str, bool]] = {
    "date_of_birth": ("Date of birth", True),
    "nominee_date_of_birth": ("Nominee date of birth", False),
}

# ApplicantInfo personal fields copied into the seller snapshot.
_APPLICANT_SNAPSHOT_FIELDS = (
    "full_name_en", "full_name_bn", "father_name", "mother_name", "spouse_name",
    "present_address", "permanent_address", "mobile_number", "phone_number", "cell_number",
    "date_of_birth", "nationality", "religion", "nid_number", "passport_number", "tin_number",
    "personal_email", "company_name", "office_address", "designation", "profession", "occupation",
)


def _role(user: User) -> str:
    return user.role.value if hasattr(user.role, "value") else str(user.role)


def normalize_phone(raw: Any) -> str:
    digits = re.sub(r"[^\d]", "", str(raw or ""))
    if digits.startswith("880") and len(digits) >= 13:
        digits = "0" + digits[3:]
    elif len(digits) == 10 and digits.startswith("1"):
        digits = "0" + digits
    return digits


def _parse_date(raw: Any) -> date | None:
    if raw in (None, ""):
        return None
    if isinstance(raw, date):
        return raw
    try:
        return date.fromisoformat(str(raw)[:10])
    except ValueError:
        return None


def _utc_naive(value: datetime | None) -> datetime | None:
    """Comparable timestamp: SQLite returns naive UTC, PostgreSQL aware."""
    if value is None:
        return None
    if value.tzinfo is not None:
        value = value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def _iso(value: Any) -> str | None:
    return value.isoformat() if value is not None else None


CENT = Decimal("0.01")
_SCALED_MONEY_FIELDS = ("token_money", "booking_money", "booking_installment_amount", "installment_amount", "dues_amount")
_COPIED_PLAN_FIELDS = (
    "booking_money_date", "booking_installment_count", "installment_type",
    "number_of_installments", "installment_starting_date",
)


def _money(value: Any) -> Decimal:
    try:
        return Decimal(str(value or 0))
    except (InvalidOperation, ValueError):
        return Decimal("0")


def _split_rows(rows: Any, ratio: Decimal) -> tuple[list[dict[str, Any]] | None, list[dict[str, Any]] | None]:
    """(buyer rows, seller rows): each row split by ratio; the two parts add up exactly."""
    if not isinstance(rows, list) or not rows:
        return None, None
    buyer, seller = [], []
    for row in rows:
        if not isinstance(row, dict):
            continue
        amount = _money(row.get("amount"))
        part = (amount * ratio).quantize(CENT)
        buyer.append({**row, "amount": float(part)})
        seller.append({**row, "amount": float(amount - part)})
    return buyer, seller


def _payment_status(total: Decimal, paid: Decimal) -> PaymentStatus:
    if total > 0 and paid >= total:
        return PaymentStatus.PAID
    return PaymentStatus.PARTIAL if paid > 0 else PaymentStatus.PENDING


def clean_buyer(raw: dict[str, Any]) -> dict[str, Any]:
    """Validate and normalise buyer details. Raises ValidationError listing what is missing."""
    if not isinstance(raw, dict):
        raise ValidationError("Buyer details are required.")
    buyer: dict[str, Any] = {}
    missing: list[str] = []
    for key, (label, required) in BUYER_TEXT_FIELDS.items():
        value = str(raw.get(key) or "").strip()
        if key in ("mobile", "nominee_mobile"):
            value = normalize_phone(value) if value else ""
        if key in ("nid_number", "passport_number"):
            value = value.upper()
        buyer[key] = value or None
        if required and not value:
            missing.append(label)
    for key, (label, required) in BUYER_DATE_FIELDS.items():
        parsed = _parse_date(raw.get(key))
        buyer[key] = parsed.isoformat() if parsed else None
        if required and not parsed:
            missing.append(label)
    if not buyer["nid_number"] and not buyer["passport_number"]:
        missing.append("NID or passport number")
    if missing:
        raise ValidationError("Fill in the buyer details: " + ", ".join(missing) + ".")
    if buyer["mobile"] and len(buyer["mobile"]) < 6:
        raise ValidationError("Enter a valid buyer mobile number.")
    return buyer


class OwnershipTransferService:
    def __init__(self, db: Session):
        self.db = db

    # ------------------------------------------------------------------ helpers
    def _get_application(self, application_id: int) -> Application:
        app = (
            self.db.query(Application)
            .options(
                joinedload(Application.applicant_info),
                joinedload(Application.nominees),
                joinedload(Application.bank_detail),
                joinedload(Application.ownership_detail),
                joinedload(Application.business),
                joinedload(Application.customer),
            )
            .filter(Application.id == application_id)
            .first()
        )
        if not app or app.is_archived:
            raise NotFoundError("Application not found.")
        return app

    @staticmethod
    def _assert_transferable(app: Application) -> None:
        if app.application_status in NOT_TRANSFERABLE:
            raise ValidationError(
                "Only an active application can be transferred (not draft, rejected, on hold or cancelled)."
            )

    def _get(self, transfer_id: int, lock: bool = False) -> OwnershipTransfer:
        query = self.db.query(OwnershipTransfer).filter(OwnershipTransfer.id == transfer_id)
        if lock:
            query = query.with_for_update()
        transfer = query.first()
        if not transfer:
            raise NotFoundError("Transfer request not found.")
        return transfer

    def _account_for_mobile(self, mobile: str) -> User | None:
        return self.db.query(User).filter(User.mobile == mobile).first()

    def _check_buyer_account(self, app: Application, buyer: dict[str, Any]) -> None:
        owner_mobile = normalize_phone(app.customer.mobile if app.customer else "")
        if buyer["mobile"] == owner_mobile:
            raise ValidationError("The buyer's mobile number is the same as the current owner's.")
        account = self._account_for_mobile(buyer["mobile"])
        if account and _role(account) != "customer":
            raise ValidationError("This mobile number belongs to a staff account. Use the buyer's own number.")

    def _paid_amount(self, application_id: int) -> Decimal:
        total = (
            self.db.query(func.coalesce(func.sum(PaymentTransaction.amount), 0))
            .filter(
                PaymentTransaction.application_id == application_id,
                PaymentTransaction.verification_status == PaymentTransactionStatus.VERIFIED,
            )
            .scalar()
        )
        return Decimal(str(total or 0))

    def _notify(self, **kwargs: Any) -> None:
        try:
            from app.services.in_app_notification_service import InAppNotificationService

            InAppNotificationService.notify(db=self.db, **kwargs)
        except Exception as exc:  # notifications must never break the workflow
            logger.warning("Transfer notification failed: %s", exc)

    # --------------------------------------------------------------- serialise
    def to_dict(self, t: OwnershipTransfer) -> dict[str, Any]:
        app = t.application
        od = app.ownership_detail if app else None
        if t.seller_snapshot:
            seller = {
                "name": t.seller_snapshot.get("customer_name"),
                "mobile": t.seller_snapshot.get("customer_phone"),
                "customer_id_number": t.seller_snapshot.get("customer_id_number"),
            }
        else:
            seller = {
                "name": app.customer_name if app else None,
                "mobile": app.customer_phone if app else None,
                "customer_id_number": app.customer_id_number if app else None,
            }
        buyer_account = None
        if t.status in OPEN_TRANSFER_STATUSES and (t.buyer or {}).get("mobile"):
            account = self._account_for_mobile(t.buyer["mobile"])
            if account:
                buyer_account = {
                    "name": account.full_name,
                    "customer_id_number": account.customer_id_number,
                }
        total_price = Decimal(str(od.total_price)) if od and od.total_price is not None else None
        paid = self._paid_amount(t.application_id)
        return {
            "id": t.id,
            "application_id": t.application_id,
            "application_number": app.application_number if app else None,
            "project_name": app.business_name if app else None,
            "package": od.package if od else None,
            "number_of_ownership": od.number_of_ownership if od else None,
            "total_price": float(total_price) if total_price is not None else None,
            "paid_amount": float(paid),
            "due_amount": float(max(Decimal(0), total_price - paid)) if total_price is not None else None,
            "status": t.status,
            "reason": t.reason,
            "transfer_date": _iso(t.transfer_date),
            "transfer_fee": float(t.transfer_fee or 0),
            "buyer": t.buyer,
            "buyer_existing_account": buyer_account,
            "seller": seller,
            # Units that moved with a completed transfer (staff only).
            "unit_codes": (t.seller_snapshot or {}).get("unit_codes") or [],
            "is_partial": bool(t.unit_codes),
            "selected_units": list(t.unit_codes or []),
            "split": self._split_for_display(t),
            "split_application_id": t.split_application_id,
            "split_application_number": t.split_application.application_number if t.split_application else None,
            "requested_by_name": t.requested_by.full_name if t.requested_by else None,
            "requested_by_id": t.requested_by_id,
            "created_at": _iso(t.created_at),
            "subadmin_reviewed_by_name": t.subadmin_reviewed_by.full_name if t.subadmin_reviewed_by else None,
            "subadmin_reviewed_at": _iso(t.subadmin_reviewed_at),
            "subadmin_notes": t.subadmin_notes,
            "accounts_reviewed_by_name": t.accounts_reviewed_by.full_name if t.accounts_reviewed_by else None,
            "accounts_reviewed_at": _iso(t.accounts_reviewed_at),
            "accounts_notes": t.accounts_notes,
            "fee_payment_method": t.fee_payment_method,
            "fee_reference": t.fee_reference,
            "completed_at": _iso(t.completed_at),
        }

    # ------------------------------------------------------------------- reads
    def list(self, user: User, status: str | None = None, application_id: int | None = None) -> list[dict[str, Any]]:
        if _role(user) not in VIEW_ROLES:
            raise AuthorizationError("You cannot view share transfers.")
        query = self.db.query(OwnershipTransfer).options(
            joinedload(OwnershipTransfer.application).joinedload(Application.ownership_detail),
            joinedload(OwnershipTransfer.application).joinedload(Application.business),
            joinedload(OwnershipTransfer.application).joinedload(Application.applicant_info),
            joinedload(OwnershipTransfer.requested_by),
            joinedload(OwnershipTransfer.subadmin_reviewed_by),
            joinedload(OwnershipTransfer.accounts_reviewed_by),
        )
        if status == "open":
            query = query.filter(OwnershipTransfer.status.in_(OPEN_TRANSFER_STATUSES))
        elif status:
            query = query.filter(OwnershipTransfer.status == status)
        if application_id:
            query = query.filter(OwnershipTransfer.application_id == application_id)
        return [self.to_dict(t) for t in query.order_by(OwnershipTransfer.id.desc()).all()]

    def check_buyer(self, mobile: str, user: User) -> dict[str, Any]:
        if _role(user) not in VIEW_ROLES:
            raise AuthorizationError("You cannot view share transfers.")
        account = self._account_for_mobile(normalize_phone(mobile))
        if not account:
            return {"exists": False}
        return {
            "exists": True,
            "is_customer": _role(account) == "customer",
            "name": account.full_name,
            "customer_id_number": account.customer_id_number,
        }

    # ----------------------------------------------------------------- actions
    def create(self, payload: dict[str, Any], user: User) -> dict[str, Any]:
        if _role(user) not in REQUEST_ROLES:
            raise AuthorizationError("Only CR, Sub-admin or Admin can request a share transfer.")
        try:
            application_id = int(payload.get("application_id"))
        except (TypeError, ValueError):
            raise ValidationError("Application is required.")
        app = self._get_application(application_id)
        self._assert_transferable(app)

        open_exists = (
            self.db.query(OwnershipTransfer.id)
            .filter(
                OwnershipTransfer.application_id == app.id,
                OwnershipTransfer.status.in_(OPEN_TRANSFER_STATUSES),
            )
            .first()
        )
        if open_exists:
            raise ConflictError("This application already has a transfer waiting for approval.")

        reason = str(payload.get("reason") or "").strip()
        if not reason:
            raise ValidationError("Write the reason or note for this transfer.")
        try:
            fee = Decimal(str(payload.get("transfer_fee") or 0))
        except (InvalidOperation, ValueError):
            raise ValidationError("Transfer fee must be a number.")
        if fee < 0:
            raise ValidationError("Transfer fee cannot be negative.")

        buyer = clean_buyer(payload.get("buyer") or {})
        self._check_buyer_account(app, buyer)

        codes = self._clean_codes(payload.get("unit_codes"))
        if codes:
            self._split_numbers(app, codes)  # validates the selection

        transfer = OwnershipTransfer(
            application_id=app.id,
            unit_codes=codes or None,
            status=TransferStatus.PENDING_SUBADMIN.value,
            reason=reason,
            transfer_date=_parse_date(payload.get("transfer_date")),
            transfer_fee=fee.quantize(Decimal("0.01")),
            buyer=buyer,
            requested_by_id=user.id,
        )
        self.db.add(transfer)
        self.db.flush()
        AuditService(self.db).log(
            user.id,
            "ownership_transfer.requested",
            "application",
            str(app.id),
            metadata={"transfer_id": transfer.id, "buyer_name": buyer["full_name_en"], "fee": str(fee),
                      "unit_codes": codes or None},
        )
        self.db.commit()
        self.db.refresh(transfer)

        for role in ("subadmin", "admin"):
            self._notify(
                title="Share transfer needs approval",
                message=f"Application #{app.application_number}: transfer to {buyer['full_name_en']} is waiting for approval.",
                type="approval",
                role=role,
                link_url="/admin/transfers",
                application_id=app.id,
            )
        return self.to_dict(transfer)

    def cancel(self, transfer_id: int, user: User) -> dict[str, Any]:
        transfer = self._get(transfer_id, lock=True)
        role = _role(user)
        if role not in SUBADMIN_ROLES and transfer.requested_by_id != user.id:
            raise AuthorizationError("Only the requester or a Sub-admin can cancel this transfer.")
        if transfer.status not in OPEN_TRANSFER_STATUSES:
            raise ValidationError("Only a transfer waiting for approval can be cancelled.")
        transfer.status = TransferStatus.CANCELLED.value
        AuditService(self.db).log(
            user.id, "ownership_transfer.cancelled", "application", str(transfer.application_id),
            metadata={"transfer_id": transfer.id},
        )
        self.db.commit()
        self.db.refresh(transfer)
        return self.to_dict(transfer)

    def review(self, transfer_id: int, payload: dict[str, Any], user: User) -> dict[str, Any]:
        transfer = self._get(transfer_id, lock=True)
        role = _role(user)
        action = str(payload.get("action") or "").strip().lower()
        notes = str(payload.get("notes") or "").strip() or None
        if action not in ("approve", "reject"):
            raise ValidationError("Choose approve or reject.")
        if action == "reject" and not notes:
            raise ValidationError("Write the reason for rejecting.")
        now = datetime.now(timezone.utc)
        app = self._get_application(transfer.application_id)

        if transfer.status == TransferStatus.PENDING_SUBADMIN.value:
            if role not in SUBADMIN_ROLES:
                raise AuthorizationError("This transfer is waiting for Sub-admin approval.")
            if role == "subadmin" and transfer.requested_by_id == user.id:
                raise AuthorizationError("You cannot approve a transfer you requested.")
            transfer.subadmin_reviewed_by_id = user.id
            transfer.subadmin_reviewed_at = now
            transfer.subadmin_notes = notes
            stage = "subadmin"
        elif transfer.status == TransferStatus.PENDING_ACCOUNTS.value:
            if role not in ACCOUNTS_ROLES:
                raise AuthorizationError("This transfer is waiting for Accounts to confirm the fee.")
            transfer.accounts_reviewed_by_id = user.id
            transfer.accounts_reviewed_at = now
            transfer.accounts_notes = notes
            transfer.fee_payment_method = str(payload.get("fee_payment_method") or "").strip() or None
            transfer.fee_reference = str(payload.get("fee_reference") or "").strip()[:150] or None
            stage = "accounts"
        else:
            raise ValidationError("This transfer is already closed.")

        audit = AuditService(self.db)
        if action == "reject":
            transfer.status = TransferStatus.REJECTED.value
            audit.log(user.id, "ownership_transfer.rejected", "application", str(app.id),
                      metadata={"transfer_id": transfer.id, "stage": stage, "notes": notes})
            self.db.commit()
            if transfer.requested_by_id:
                self._notify(
                    title="Share transfer rejected",
                    message=f"Application #{app.application_number}: transfer was rejected. {notes}",
                    type="rejection",
                    user_id=transfer.requested_by_id,
                    link_url=f"/cr/applications/{app.id}",
                    application_id=app.id,
                )
        elif stage == "subadmin" and Decimal(str(transfer.transfer_fee or 0)) > 0:
            transfer.status = TransferStatus.PENDING_ACCOUNTS.value
            audit.log(user.id, "ownership_transfer.subadmin_approved", "application", str(app.id),
                      metadata={"transfer_id": transfer.id, "notes": notes})
            self.db.commit()
            self._notify(
                title="Transfer fee to confirm",
                message=(
                    f"Application #{app.application_number}: confirm the transfer fee "
                    f"৳{Decimal(str(transfer.transfer_fee)):,.0f} was received."
                ),
                type="approval",
                role="accounts",
                link_url="/accounts/transfers",
                application_id=app.id,
            )
        else:
            self._assert_transferable(app)
            self._check_buyer_account(app, transfer.buyer)
            if transfer.unit_codes:
                self._apply_split(transfer, app, user, now)
            else:
                self._apply(transfer, app, user, now)
            audit.log(user.id, "ownership_transfer.completed", "application", str(app.id),
                      metadata={"transfer_id": transfer.id, "stage": stage,
                                "from_customer_id": transfer.from_customer_id,
                                "to_customer_id": transfer.to_customer_id})
            self.db.commit()
            buyer_app_id = transfer.split_application_id or app.id
            if transfer.split_application_id:
                new_number = transfer.split_application.application_number if transfer.split_application else ""
                done_text = (
                    f"{len(transfer.unit_codes or [])} units of #{app.application_number} moved to "
                    f"{transfer.buyer['full_name_en']} under new application #{new_number}."
                )
            else:
                done_text = f"Application #{app.application_number} now belongs to {transfer.buyer['full_name_en']}."
            for target in {transfer.requested_by_id, transfer.to_customer_id} - {None}:
                is_buyer = target == transfer.to_customer_id
                self._notify(
                    title="Share transfer completed" if not is_buyer else "A share is now in your name",
                    message=done_text,
                    type="approval",
                    user_id=target,
                    link_url=f"/customer/applications/{buyer_app_id}" if is_buyer else f"/cr/applications/{app.id}",
                    application_id=buyer_app_id if is_buyer else app.id,
                )

        self.db.refresh(transfer)
        return self.to_dict(transfer)

    # ------------------------------------------------------------------- apply
    def _buyer_account(self, buyer: dict[str, Any]) -> User:
        dob = _parse_date(buyer.get("date_of_birth"))
        account = self._account_for_mobile(buyer["mobile"])
        if not account:
            email = (buyer.get("email") or "").lower() or None
            if email and self.db.query(User.id).filter(func.lower(User.email) == email).first():
                email = None
            account = User(
                full_name=buyer["full_name_en"],
                mobile=buyer["mobile"],
                email=email,
                password_hash=get_password_hash(NEW_CUSTOMER_PASSWORD),
                role=UserRole.customer,
                is_active=True,
                is_verified=True,
            )
            self.db.add(account)
            self.db.flush()
        if not account.customer_id_number:
            account.customer_id_number = next_customer_id_number(self.db, account.mobile, dob)
        profile = self.db.query(CustomerProfile).filter(CustomerProfile.user_id == account.id).first()
        if not profile:
            self.db.add(CustomerProfile(
                user_id=account.id,
                customer_id_number=account.customer_id_number,
                date_of_birth=dob,
                lead_source="Ownership Transfer",
            ))
        elif not profile.customer_id_number:
            profile.customer_id_number = account.customer_id_number
        return account

    def _seller_snapshot(self, app: Application) -> dict[str, Any]:
        info = app.applicant_info
        applicant = {
            field: (_iso(getattr(info, field)) if field == "date_of_birth" else getattr(info, field))
            for field in _APPLICANT_SNAPSHOT_FIELDS
        } if info else {}
        bank = app.bank_detail
        return {
            "customer_user_id": app.customer_id,
            "customer_name": app.customer_name,
            "customer_phone": app.customer_phone,
            "customer_id_number": app.customer_id_number,
            "applicant": applicant,
            "nominees": [
                {
                    "nominee_number": n.nominee_number,
                    "name": n.name,
                    "relationship": n.relationship,
                    "father_or_husband_name": n.father_or_husband_name,
                    "nid_or_passport": n.nid_or_passport,
                    "cell_number": n.cell_number,
                    "date_of_birth": _iso(n.date_of_birth),
                }
                for n in sorted(app.nominees or [], key=lambda n: n.nominee_number)
            ],
            "bank": {
                "account_name": bank.account_name,
                "account_number": bank.account_number,
                "bank_name": bank.bank_name,
                "branch": bank.branch,
            } if bank else None,
        }

    def _apply(self, transfer: OwnershipTransfer, app: Application, user: User, now: datetime) -> None:
        buyer = transfer.buyer
        from app.services.share_unit_service import ShareUnitService

        units = ShareUnitService(self.db)
        units.sync_safely(app)
        # The whole application moves, so all its units go to the buyer.
        transfer.seller_snapshot = {**self._seller_snapshot(app), "unit_codes": units.active_codes(app.id)}
        transfer.from_customer_id = app.customer_id
        seller_name = app.customer_name

        account = self._buyer_account(buyer)
        transfer.to_customer_id = account.id
        app.customer_id = account.id

        info = app.applicant_info
        if not info:
            info = ApplicantInfo(application_id=app.id)
            self.db.add(info)
        self._fill_applicant(info, buyer)

        for nominee in list(app.nominees or []):
            self.db.delete(nominee)
        self.db.flush()
        self.db.add(self._buyer_nominee(app.id, buyer))
        if app.bank_detail:
            self.db.delete(app.bank_detail)

        transfer.status = TransferStatus.COMPLETED.value
        transfer.completed_at = now
        self.db.add(ApplicationRemark(
            application_id=app.id,
            user_id=user.id,
            remark=(
                f"Share transferred from {seller_name or 'previous owner'} to {buyer['full_name_en']} "
                f"(transfer #{transfer.id})."
            ),
            visibility="internal",
        ))

    @staticmethod
    def _fill_applicant(info: ApplicantInfo, buyer: dict[str, Any]) -> None:
        info.full_name_en = buyer["full_name_en"]
        info.full_name_bn = buyer.get("full_name_bn")
        info.father_name = buyer.get("father_name")
        info.mother_name = buyer.get("mother_name")
        info.spouse_name = buyer.get("spouse_name")
        info.present_address = buyer.get("present_address")
        info.permanent_address = buyer.get("permanent_address")
        info.mobile_number = buyer["mobile"]
        info.date_of_birth = _parse_date(buyer.get("date_of_birth"))
        info.nationality = buyer.get("nationality")
        info.religion = buyer.get("religion")
        info.nid_number = buyer.get("nid_number")
        info.passport_number = buyer.get("passport_number")
        info.tin_number = buyer.get("tin_number")
        info.personal_email = buyer.get("email")
        info.profession = buyer.get("profession")
        # The seller's other personal details do not carry over to the buyer.
        for field in ("phone_number", "cell_number", "company_name", "office_address", "designation", "occupation"):
            setattr(info, field, None)
        info.photograph_file_id = None

    @staticmethod
    def _buyer_nominee(application_id: int, buyer: dict[str, Any]) -> Nominee:
        return Nominee(
            application_id=application_id,
            nominee_number=1,
            name=buyer["nominee_name"],
            relationship=buyer.get("nominee_relationship"),
            father_or_husband_name=buyer.get("nominee_father_or_husband_name"),
            nid_or_passport=buyer.get("nominee_nid"),
            cell_number=buyer.get("nominee_mobile"),
            date_of_birth=_parse_date(buyer.get("nominee_date_of_birth")),
        )

    # ------------------------------------------------------------- partial
    @staticmethod
    def _clean_codes(raw: Any) -> list[str]:
        if not raw:
            return []
        if not isinstance(raw, list):
            raise ValidationError("Select the units to transfer.")
        return sorted({str(code).strip().upper() for code in raw if str(code or "").strip()})

    def _has_pending_payment(self, application_id: int) -> bool:
        return (
            self.db.query(PaymentTransaction.id)
            .filter(
                PaymentTransaction.application_id == application_id,
                PaymentTransaction.verification_status == PaymentTransactionStatus.PENDING_VERIFICATION,
            )
            .first()
            is not None
        )

    def _paid_groups(self, application_id: int) -> dict[tuple[PaymentCategory, bool], Decimal]:
        """Verified money by (category, linked to a schedule row)."""
        groups: dict[tuple[PaymentCategory, bool], Decimal] = {}
        for tx in (
            self.db.query(PaymentTransaction)
            .filter(
                PaymentTransaction.application_id == application_id,
                PaymentTransaction.verification_status == PaymentTransactionStatus.VERIFIED,
            )
        ):
            key = (tx.category, tx.installment_number is not None)
            groups[key] = groups.get(key, Decimal("0")) + _money(tx.amount)
        return groups

    def _split_numbers(self, app: Application, codes: list[str]) -> dict[str, Any]:
        """Validate a unit selection and work out what moves. Raises ValidationError."""
        from app.services.share_unit_service import ShareUnitService

        units_service = ShareUnitService(self.db)
        units_service.sync_safely(app)
        if not codes:
            raise ValidationError("Select the units to transfer.")
        active = (
            self.db.query(ShareUnit)
            .filter(ShareUnit.application_id == app.id, ShareUnit.is_active.is_(True))
            .all()
        )
        by_code = {u.unit_code: u for u in active}
        unknown = [c for c in codes if c not in by_code]
        if unknown:
            raise ValidationError("These units are not on this application: " + ", ".join(unknown[:5]) + ".")
        if len(codes) >= len(active):
            raise ValidationError("All units are selected. To move every unit, use a whole transfer instead.")
        if self._has_pending_payment(app.id):
            raise ValidationError("A payment is waiting for Accounts. Verify or reject it before a partial transfer.")

        total = _money(app.ownership_detail.total_price if app.ownership_detail else 0)
        selected = [by_code[c] for c in codes]
        value = sum((_money(u.value) for u in selected), Decimal("0"))
        if total > 0 and value > 0:
            ratio = min(Decimal("1"), value / total)
        else:  # no price on file: split by unit count
            ratio = Decimal(len(selected)) / Decimal(len(active))
            value = (total * ratio).quantize(CENT)

        groups = self._paid_groups(app.id)
        moved = {key: (amount * ratio).quantize(CENT) for key, amount in groups.items()}
        paid = sum(groups.values(), Decimal("0"))
        buyer_paid = sum(moved.values(), Decimal("0"))
        projects: dict[str, int] = {}
        for unit in selected:
            projects[unit.project_code] = projects.get(unit.project_code, 0) + 1
        return {
            "codes": codes,
            "units": selected,
            "unit_count": len(selected),
            "total_units": len(active),
            "projects": projects,
            "ratio": ratio,
            "total": total,
            "buyer_value": value,
            "seller_value": total - value,
            "paid": paid,
            "buyer_paid": buyer_paid,
            "moved": moved,
        }

    @staticmethod
    def _split_summary(numbers: dict[str, Any]) -> dict[str, Any]:
        buyer_value, seller_value = numbers["buyer_value"], numbers["seller_value"]
        buyer_paid = numbers["buyer_paid"]
        seller_paid = numbers["paid"] - buyer_paid
        return {
            "unit_count": numbers["unit_count"],
            "total_units": numbers["total_units"],
            "projects": numbers["projects"],
            "ratio": float(round(numbers["ratio"], 6)),
            "buyer_value": float(buyer_value),
            "buyer_paid": float(buyer_paid),
            "buyer_due": float(max(Decimal(0), buyer_value - buyer_paid)),
            "seller_value": float(seller_value),
            "seller_paid": float(seller_paid),
            "seller_due": float(max(Decimal(0), seller_value - seller_paid)),
        }

    def preview_split(self, payload: dict[str, Any], user: User) -> dict[str, Any]:
        if _role(user) not in VIEW_ROLES:
            raise AuthorizationError("You cannot view share transfers.")
        try:
            application_id = int(payload.get("application_id"))
        except (TypeError, ValueError):
            raise ValidationError("Application is required.")
        app = self._get_application(application_id)
        summary = self._split_summary(self._split_numbers(app, self._clean_codes(payload.get("unit_codes"))))
        self.db.commit()  # keeps units the sync may have issued
        return summary

    def _split_for_display(self, t: OwnershipTransfer) -> dict[str, Any] | None:
        if not t.unit_codes:
            return None
        if t.status == TransferStatus.COMPLETED.value:
            return (t.seller_snapshot or {}).get("split")
        if t.status not in OPEN_TRANSFER_STATUSES or not t.application:
            return None
        try:
            return self._split_summary(self._split_numbers(t.application, list(t.unit_codes)))
        except ValidationError as exc:
            return {"problem": str(exc.detail)}

    def _apply_split(self, transfer: OwnershipTransfer, app: Application, user: User, now: datetime) -> None:
        numbers = self._split_numbers(app, list(transfer.unit_codes or []))
        ratio: Decimal = numbers["ratio"]
        buyer = transfer.buyer
        today = now.date()
        account = self._buyer_account(buyer)

        # Business of the new application: the units' project when they all come
        # from one project that exists as a business, else the original one.
        business = app.business
        projects = list(numbers["projects"])
        if len(projects) == 1:
            single = self.db.query(Business).filter(func.upper(Business.code) == projects[0]).first()
            if single:
                business = single
        number = next_application_number(self.db, business.code, "Custom", today)

        new = Application(
            application_number=number,
            customer_id=account.id,
            business_id=business.id,
            application_date=today,
            application_status=app.application_status,
            payment_status=_payment_status(numbers["buyer_value"], numbers["buyer_paid"]),
            assigned_cr_id=app.assigned_cr_id,
            sales_agent_id=app.sales_agent_id,
            lead_source="Share Transfer",
            dealing_officer_name=app.dealing_officer_name,
            division_name=app.division_name,
            division_name_custom=app.division_name_custom,
            phase2_status=app.phase2_status,
            declaration_accepted=True,
            submitted_at=now,
            accounts_verified_by_id=app.accounts_verified_by_id,
            accounts_verified_at=app.accounts_verified_at,
        )
        self.db.add(new)
        self.db.flush()

        info = ApplicantInfo(application_id=new.id)
        self._fill_applicant(info, buyer)
        self.db.add(info)
        self.db.add(self._buyer_nominee(new.id, buyer))

        detail = app.ownership_detail
        self.db.add(OwnershipDetail(
            application_id=new.id,
            package="Custom",
            number_of_ownership=None,
            discount=Decimal("0"),
            total_price=numbers["buyer_value"],
        ))
        if detail:
            detail.total_price = numbers["seller_value"]

        # Booking / installment plan: every row and amount split by value.
        plan = self.db.query(PaymentDetail).filter(PaymentDetail.application_id == app.id).first()
        if plan:
            buyer_plan = PaymentDetail(application_id=new.id)
            for field in _COPIED_PLAN_FIELDS:
                setattr(buyer_plan, field, getattr(plan, field))
            for field in _SCALED_MONEY_FIELDS:
                amount = getattr(plan, field)
                if amount is None:
                    continue
                part = (_money(amount) * ratio).quantize(CENT)
                setattr(buyer_plan, field, part)
                setattr(plan, field, _money(amount) - part)
            for field in ("booking_schedule", "installment_schedule"):
                buyer_rows, seller_rows = _split_rows(getattr(plan, field), ratio)
                setattr(buyer_plan, field, buyer_rows)
                if seller_rows is not None:
                    setattr(plan, field, seller_rows)
            self.db.add(buyer_plan)

        # Paid money: out of the seller's application, into the buyer's.
        first_row = {}
        if plan:
            for category, rows in (
                (PaymentCategory.BOOKING_MONEY, plan.booking_schedule),
                (PaymentCategory.INSTALLMENT, plan.installment_schedule),
            ):
                numbers_in_rows = [int(r.get("installment_no") or i + 1) for i, r in enumerate(rows or []) if isinstance(r, dict)]
                if numbers_in_rows:
                    first_row[category] = min(numbers_in_rows)
        for (category, linked), amount in numbers["moved"].items():
            if amount == 0:
                continue
            installment_no = first_row.get(category) if linked else None
            for target, signed, note in (
                (app.id, -amount, f"Paid share moved to #{number} (transfer #{transfer.id})."),
                (new.id, amount, f"Paid share moved from #{app.application_number} (transfer #{transfer.id})."),
            ):
                self.db.add(PaymentTransaction(
                    application_id=target,
                    recorded_by_id=user.id,
                    verified_by_id=user.id,
                    category=category,
                    installment_number=installment_no,
                    amount=signed,
                    payment_method=TRANSFER_ADJUSTMENT_METHOD,
                    payment_date=today,
                    verification_status=PaymentTransactionStatus.VERIFIED,
                    accounts_verified_at=now,
                    notes=note,
                ))
        app.payment_status = _payment_status(numbers["seller_value"], numbers["paid"] - numbers["buyer_paid"])

        for unit in numbers["units"]:
            unit.application_id = new.id

        projects_text = ", ".join(f"{code} ×{count}" for code, count in sorted(numbers["projects"].items()))
        summary = self._split_summary(numbers)
        transfer.seller_snapshot = {
            **self._seller_snapshot(app),
            "unit_codes": numbers["codes"],
            "split": {**summary, "new_application_number": number},
        }
        transfer.from_customer_id = app.customer_id
        transfer.to_customer_id = account.id
        transfer.split_application_id = new.id
        transfer.status = TransferStatus.COMPLETED.value
        transfer.completed_at = now
        seller_name = app.customer_name or "the owner"
        self.db.add_all([
            ApplicationRemark(
                application_id=app.id,
                user_id=user.id,
                remark=(
                    f"{numbers['unit_count']} units ({projects_text}) transferred to {buyer['full_name_en']} "
                    f"under #{number} (transfer #{transfer.id}). Value ৳{numbers['buyer_value']:,.2f}, "
                    f"paid share ৳{numbers['buyer_paid']:,.2f} moved."
                ),
                visibility="internal",
            ),
            ApplicationRemark(
                application_id=new.id,
                user_id=user.id,
                remark=(
                    f"Custom (split from #{app.application_number}): {projects_text}. "
                    f"Bought from {seller_name} (transfer #{transfer.id})."
                ),
                visibility="internal",
            ),
        ])
        self.db.flush()


def owner_snapshot_at(db: Session, application_id: int, when: datetime | None) -> dict[str, Any] | None:
    """Seller details for something that happened before a completed transfer.

    Returns the snapshot of the owner at ``when``, or None when the current
    owner already owned the application then.
    """
    moment = _utc_naive(when)
    if moment is None:
        return None
    transfers = (
        db.query(OwnershipTransfer)
        .filter(
            OwnershipTransfer.application_id == application_id,
            OwnershipTransfer.status == TransferStatus.COMPLETED.value,
            OwnershipTransfer.completed_at.isnot(None),
            # A partial transfer leaves the seller as owner of this application.
            OwnershipTransfer.split_application_id.is_(None),
        )
        .order_by(OwnershipTransfer.completed_at)
        .all()
    )
    for t in transfers:
        if moment < _utc_naive(t.completed_at):
            return t.seller_snapshot
    return None


def last_transfer_completed_at(db: Session, application_id: int) -> datetime | None:
    return (
        db.query(func.max(OwnershipTransfer.completed_at))
        .filter(
            OwnershipTransfer.application_id == application_id,
            OwnershipTransfer.status == TransferStatus.COMPLETED.value,
            OwnershipTransfer.split_application_id.is_(None),
        )
        .scalar()
    )
