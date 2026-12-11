"""Share (ownership) transfer workflow.

CR requests a transfer of a whole application to a buyer. A Sub-admin (or
Admin) approves it. When a transfer fee is charged, Accounts must then confirm
the fee was received. On final approval the application moves to the buyer's
customer account; the seller's details are kept as a snapshot so history and
earlier money receipts stay in the seller's name.

Application numbers never change (see the ID policy); only the owner does.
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
)
from app.models.customer import CustomerProfile
from app.models.ownership_transfer import OPEN_TRANSFER_STATUSES, OwnershipTransfer, TransferStatus
from app.models.payment_transaction import PaymentTransaction, PaymentTransactionStatus
from app.models.user import User, UserRole
from app.services.audit_service import AuditService
from app.services.identifier_service import next_customer_id_number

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

        transfer = OwnershipTransfer(
            application_id=app.id,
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
            metadata={"transfer_id": transfer.id, "buyer_name": buyer["full_name_en"], "fee": str(fee)},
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
            self._apply(transfer, app, user, now)
            audit.log(user.id, "ownership_transfer.completed", "application", str(app.id),
                      metadata={"transfer_id": transfer.id, "stage": stage,
                                "from_customer_id": transfer.from_customer_id,
                                "to_customer_id": transfer.to_customer_id})
            self.db.commit()
            for target in {transfer.requested_by_id, transfer.to_customer_id} - {None}:
                is_buyer = target == transfer.to_customer_id
                self._notify(
                    title="Share transfer completed" if not is_buyer else "A share is now in your name",
                    message=f"Application #{app.application_number} now belongs to {transfer.buyer['full_name_en']}.",
                    type="approval",
                    user_id=target,
                    link_url=f"/customer/applications/{app.id}" if is_buyer else f"/cr/applications/{app.id}",
                    application_id=app.id,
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
        transfer.seller_snapshot = self._seller_snapshot(app)
        transfer.from_customer_id = app.customer_id
        seller_name = app.customer_name

        account = self._buyer_account(buyer)
        transfer.to_customer_id = account.id
        app.customer_id = account.id

        info = app.applicant_info
        if not info:
            info = ApplicantInfo(application_id=app.id)
            self.db.add(info)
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

        for nominee in list(app.nominees or []):
            self.db.delete(nominee)
        self.db.flush()
        self.db.add(Nominee(
            application_id=app.id,
            nominee_number=1,
            name=buyer["nominee_name"],
            relationship=buyer.get("nominee_relationship"),
            father_or_husband_name=buyer.get("nominee_father_or_husband_name"),
            nid_or_passport=buyer.get("nominee_nid"),
            cell_number=buyer.get("nominee_mobile"),
            date_of_birth=_parse_date(buyer.get("nominee_date_of_birth")),
        ))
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
        )
        .scalar()
    )
