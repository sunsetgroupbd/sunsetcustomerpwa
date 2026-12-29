from __future__ import annotations

import logging
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any, List, Optional, Tuple
from fastapi import UploadFile
from sqlalchemy import desc
from sqlalchemy.orm import Session, joinedload

from app.core.exceptions import ForbiddenException, NotFoundException, ValidationException
from app.models.application import (
    Application,
    ApplicationRemark,
    ApplicationStatus,
    ApplicationStatusHistory,
    INACTIVE_PURCHASE_STATUSES,
    OwnershipDetail,
    PaymentDetail,
    PaymentStatus,
)
from app.models.document import Document, DocumentType, VerificationStatus
from app.models.payment_transaction import (
    TRANSFER_ADJUSTMENT_METHOD,
    PaymentCategory,
    PaymentTransaction,
    PaymentTransactionStatus,
)
from app.models.user import User, UserRole
from app.schemas.payment_transaction import (
    PaymentLedgerSummary,
    PaymentScheduleRowSummary,
    PaymentTransactionCreate,
    PaymentTransactionResponse,
    RestDueSplitRequest,
)
from app.services.audit_service import AuditService
from app.services.document_service import DocumentService
from app.services.in_app_notification_service import InAppNotificationService

logger = logging.getLogger(__name__)


class PaymentTransactionService:
    def __init__(self, db: Session):
        self.db = db
        self._audit = AuditService(db)
        self._doc_service = DocumentService(db)

    def split_rest_due(self, app: Application, data: RestDueSplitRequest, user: User) -> None:
        if user.role not in (UserRole.cr, UserRole.admin, UserRole.subadmin):
            raise ForbiddenException(detail="Only CR and administrators can split Rest Due.")
        self.db.refresh(app, attribute_names=["application_status", "assigned_cr_id"], with_for_update=True)
        if user.role == UserRole.cr and app.assigned_cr_id not in (None, user.id):
            raise ForbiddenException(detail="Only the assigned CR officer can split Rest Due.")
        if app.application_status in INACTIVE_PURCHASE_STATUSES or not app.payment_detail:
            raise ValidationException(detail="This application does not have an active payment schedule.")

        pay = app.payment_detail
        self.db.refresh(pay)
        field = "booking_schedule" if data.category == "booking_money" else "installment_schedule"
        original = getattr(pay, field) or []
        rows = self._normalized_schedule_rows(original)
        if not rows or rows[-1]["installment_no"] != data.installment_number or rows[-1]["row_type"] != "rest_due":
            raise ValidationException(detail="Only the last Rest Due row can be split. Refresh the schedule and try again.")

        transactions = self.db.query(PaymentTransaction).filter(
            PaymentTransaction.application_id == app.id,
            PaymentTransaction.category == PaymentCategory(data.category),
        ).all()
        target = next(
            row for row in self._build_schedule_breakdown(app, transactions)
            if row.schedule_type == data.category and row.installment_no == data.installment_number
        )
        if target.pending_amount > 0:
            raise ValidationException(detail="Wait for Accounts to review the pending payment on this Rest Due row before splitting it.")
        planned = Decimal(str(target.planned_amount))
        balance = max(Decimal(0), Decimal(str(target.due_amount)) - Decimal(str(target.carried_due)))
        if balance <= 0 or sum(part.amount for part in data.parts) != balance:
            raise ValidationException(detail=f"Split amounts must add up to the current Rest Due balance of ৳ {balance:,.2f}, excluding earlier unpaid installments.")
        dates = [part.due_date.isoformat() for part in data.parts]
        last_previous_date = max((str(row["date"])[:10] for row in rows[:-1] if row.get("date")), default="")
        if dates[0] < last_previous_date or any(a >= b for a, b in zip(dates, dates[1:])):
            raise ValidationException(detail="Use increasing due dates, starting no earlier than the preceding schedule dates.")

        # Keep the original number and any already-cleared credit on that row.
        # Only the outstanding portion is moved to the new dates.
        first_index = rows[-1]["source_index"]
        updated = list(original)
        last_used_number = max([data.installment_number, *(tx.installment_number or 0 for tx in transactions)])
        for index, part in enumerate(data.parts):
            amount = part.amount + (planned - balance if index == 0 else Decimal(0))
            row = {
                "installment_no": last_used_number + index if index else data.installment_number,
                "date": dates[index], "amount": float(amount), "row_type": "rest_due",
            }
            if index == 0:
                updated[first_index] = {**original[first_index], **row}
            else:
                updated.append(row)
        setattr(pay, field, updated)
        self._audit.log(
            user_id=user.id, action="payment_schedule.rest_due_split", entity_type="application",
            entity_id=str(app.id), metadata={"field": field, "old": original, "new": updated},
        )
        self.db.commit()

    @staticmethod
    def _customer_view(item: PaymentTransactionResponse, user: User) -> PaymentTransactionResponse:
        """Customers see the official money receipt only, never the photo the CR uploaded."""
        role = user.role.value if hasattr(user.role, "value") else str(user.role)
        if role != "customer":
            return item
        return item.model_copy(update={
            "receipt_document_id": None,
            "receipt_url": None,
            "receipt_filename": None,
            "receipts": [],
        })

    def _to_response(self, tx: PaymentTransaction) -> PaymentTransactionResponse:
        receipt_url = None
        receipt_filename = None
        if tx.receipt_document:
            receipt_url = f"/uploads/{tx.receipt_document.file_key}"
            receipt_filename = tx.receipt_document.original_filename

        receipts = list(tx.receipt_documents or [])
        if not receipts and receipt_url:
            receipts = [{
                "id": tx.receipt_document_id,
                "url": receipt_url,
                "file_name": receipt_filename or "Receipt",
            }]
        elif receipts and not receipt_url:
            receipt_url = receipts[0].get("url")
            receipt_filename = receipts[0].get("file_name")

        rec_name = tx.recorded_by.full_name if tx.recorded_by else None
        ver_name = tx.verified_by.full_name if tx.verified_by else None
        app = tx.application

        return PaymentTransactionResponse(
            id=tx.id,
            application_id=tx.application_id,
            application_number=app.application_number if app else None,
            customer_name=app.customer_name if app else None,
            customer_phone=app.customer_phone if app else None,
            project_name=app.business_name if app else None,
            schedule_due_date=self._schedule_due_date(app, tx),
            recorded_by_id=tx.recorded_by_id,
            recorded_by_name=rec_name,
            verified_by_id=tx.verified_by_id,
            verified_by_name=ver_name,
            category=tx.category.value if hasattr(tx.category, "value") else str(tx.category),
            installment_number=tx.installment_number,
            amount=float(tx.amount) if tx.amount is not None else 0.0,
            scheduled_amount=float(tx.scheduled_amount) if tx.scheduled_amount is not None else None,
            carried_due=float(tx.carried_due) if tx.carried_due is not None else None,
            outstanding_after=float(tx.outstanding_after) if tx.outstanding_after is not None else None,
            payment_method=tx.payment_method,
            bank_name=tx.bank_name,
            branch_name=tx.branch_name,
            transaction_reference=tx.transaction_reference,
            company_bank_account=tx.company_bank_account,
            payment_date=tx.payment_date,
            receipt_document_id=tx.receipt_document_id,
            receipt_url=receipt_url,
            receipt_filename=receipt_filename,
            receipts=receipts,
            verification_status=tx.verification_status.value if hasattr(tx.verification_status, "value") else str(tx.verification_status),
            accounts_verified_at=tx.accounts_verified_at,
            receipt_number=tx.receipt_number,
            rejection_reason=tx.rejection_reason,
            notes=tx.notes,
            created_at=tx.created_at,
        )

    @staticmethod
    def _payment_for(category: PaymentCategory, installment_number: Optional[int]) -> str:
        """Short name of what a payment is for: "Installment #5", "Booking EMI #2"..."""
        n = installment_number
        if category == PaymentCategory.BOOKING_MONEY:
            return f"Booking EMI #{n}" if n else "Booking money"
        if category == PaymentCategory.INSTALLMENT:
            return f"Installment #{n}" if n else "Installment"
        if category == PaymentCategory.DOWN_PAYMENT:
            return "Down payment"
        if category == PaymentCategory.ONE_TIME_FULL:
            return "Full payment"
        return "Other payment"

    def _schedule_due_date(self, app: Optional[Application], tx: PaymentTransaction) -> Optional[str]:
        """Due date of the schedule row a booking-EMI / installment payment is for."""
        if not app or tx.installment_number is None:
            return None
        if tx.category not in (PaymentCategory.BOOKING_MONEY, PaymentCategory.INSTALLMENT):
            return None
        try:
            rows = self._schedule_rows_for_category(app, tx.category)
        except Exception:
            return None
        row = next((r for r in rows if r["installment_no"] == tx.installment_number), None)
        value = row.get("date") if row else None
        return str(value)[:10] if value else None

    # ------------------------------------------------------------------
    # Schedule helpers (planned amount, carried shortfall, remaining due)
    # ------------------------------------------------------------------
    def _normalized_schedule_rows(self, rows: Optional[list]) -> List[dict]:
        """Return a clean, ordered list of schedule rows for calculations."""
        normalized: List[dict] = []
        for idx, row in enumerate(rows or []):
            if not isinstance(row, dict):
                continue
            try:
                no = int(row.get("installment_no") or idx + 1)
            except (TypeError, ValueError):
                no = idx + 1
            try:
                amount = float(row.get("amount") or 0)
            except (TypeError, ValueError):
                amount = 0.0
            normalized.append({
                "source_index": idx,
                "installment_no": no,
                "date": row.get("date"),
                "amount": amount,
                "row_type": "rest_due" if str(row.get("row_type") or "").strip().lower() == "rest_due" else "installment",
            })
        return sorted(normalized, key=lambda row: row['installment_no'])

    def _schedule_rows_for_category(
        self, app: Application, category: PaymentCategory
    ) -> List[dict]:
        pd = app.payment_detail
        if not pd:
            return []
        if category == PaymentCategory.BOOKING_MONEY:
            return self._normalized_schedule_rows(pd.booking_schedule)
        if category == PaymentCategory.INSTALLMENT:
            return self._normalized_schedule_rows(pd.installment_schedule)
        return []

    def _verified_paid_by_installment(
        self, application_id: int, category: PaymentCategory
    ) -> dict[int, Decimal]:
        txs = (
            self.db.query(PaymentTransaction)
            .filter(
                PaymentTransaction.application_id == application_id,
                PaymentTransaction.category == category,
                PaymentTransaction.verification_status == PaymentTransactionStatus.VERIFIED,
            )
            .all()
        )
        paid: dict[int, Decimal] = {}
        for t in txs:
            if t.installment_number is None:
                continue
            paid[t.installment_number] = paid.get(t.installment_number, Decimal(0)) + t.amount
        return paid

    def _schedule_payment_context(
        self,
        app: Application,
        category: PaymentCategory,
        installment_number: Optional[int],
        payable_amount: float,
    ) -> dict[str, float]:
        """Compute the planned amount, carried shortfall, and remaining due
        for a payment being recorded against a schedule row."""
        rows = self._schedule_rows_for_category(app, category)
        if not rows:
            return {}

        idx = next(
            (i for i, row in enumerate(rows) if row["installment_no"] == installment_number),
            None,
        )
        if idx is None:
            raise ValidationException(detail="Choose an existing installment from this schedule.")

        paid_map = self._verified_paid_by_installment(app.id, category)
        # Apply cleared money to the oldest unpaid row in the same schedule.
        credit = sum(Decimal(str(paid_map.get(r['installment_no'], 0))) for r in rows)
        before = sum(Decimal(str(r['amount'])) for r in rows[:idx]) - credit
        planned = rows[idx]["amount"]
        return {
            "scheduled_amount": planned,
            "carried_due": float(max(0, before)),
            "outstanding_after": float(max(0, before + Decimal(str(planned)) - Decimal(str(payable_amount)))),
        }

    def _build_schedule_breakdown(
        self, app: Application, txs: List[PaymentTransaction]
    ) -> List[PaymentScheduleRowSummary]:
        """Live planned vs paid vs carried-forward status for every row."""
        if not app.payment_detail:
            return []

        specs = [
            ("booking_money", PaymentCategory.BOOKING_MONEY, app.payment_detail.booking_schedule),
            ("installment", PaymentCategory.INSTALLMENT, app.payment_detail.installment_schedule),
        ]
        breakdown: List[PaymentScheduleRowSummary] = []

        for schedule_type, category, raw_rows in specs:
            rows = self._normalized_schedule_rows(raw_rows)
            if not rows:
                continue

            paid_map: dict[int, Decimal] = {}
            pending_map: dict[int, Decimal] = {}
            for t in txs:
                if t.category != category or t.installment_number is None:
                    continue
                amt = t.amount
                if t.verification_status == PaymentTransactionStatus.VERIFIED:
                    paid_map[t.installment_number] = paid_map.get(t.installment_number, Decimal(0)) + amt
                elif t.verification_status == PaymentTransactionStatus.PENDING_VERIFICATION:
                    pending_map[t.installment_number] = pending_map.get(t.installment_number, Decimal(0)) + amt

            carry = -sum(Decimal(str(paid_map.get(r['installment_no'], 0))) for r in rows)
            for row in rows:
                no = row["installment_no"]
                planned = row["amount"]
                verified_paid = paid_map.get(no, 0.0)
                pending = pending_map.get(no, 0.0)
                due_before = Decimal(str(planned)) + carry
                due_after = max(0, due_before)

                if due_after <= 0:
                    status = "paid"
                elif carry < 0:
                    status = "partial"
                else:
                    status = "pending"

                breakdown.append(
                    PaymentScheduleRowSummary(
                        schedule_type=schedule_type,
                        installment_no=no,
                        date=str(row["date"]) if row.get("date") else None,
                        row_type=row.get("row_type") or "installment",
                        is_rest_due=row.get("row_type") == "rest_due",
                        planned_amount=round(planned, 2),
                        verified_paid=round(verified_paid, 2),
                        pending_amount=round(pending, 2),
                        carried_due=round(max(0.0, carry), 2),
                        due_amount=round(due_after, 2),
                        status=status,
                    )
                )
                # A shortfall rolls forward; an overpayment becomes a credit
                # that reduces the next row's due.
                carry = due_before

        return breakdown

    async def record_payment(
        self,
        application_id: int,
        data: PaymentTransactionCreate,
        user: User,
        receipt_file: Optional[UploadFile] = None,
        receipt_files: Optional[list[UploadFile]] = None,
    ) -> PaymentTransactionResponse:
        """
        Record a new payment transaction (Booking money, EMI, Down payment, Full payment).
        Submitted by CR Officer, Sales, or Admin.
        """
        app = self.db.query(Application).filter(Application.id == application_id).first()
        if not app:
            raise NotFoundException(resource="Application", detail=f"Application {application_id} not found.")

        if app.application_status in INACTIVE_PURCHASE_STATUSES:
            raise ValidationException(detail="New payments cannot be recorded for an application on hold or cancelled.")

        cat_str = (data.category or "installment").strip().lower()
        try:
            category_enum = PaymentCategory(cat_str)
        except ValueError:
            raise ValidationException(detail="Choose a valid payment category.") from None

        if category_enum == PaymentCategory.INSTALLMENT:
            booking = self._booking_money_summary(app)
            if not booking["complete"]:
                raise ValidationException(
                    detail="Regular EMI is locked until Accounts verifies the full booking money payment."
                )

        schedule_categories = (PaymentCategory.BOOKING_MONEY, PaymentCategory.INSTALLMENT)
        linked_installment_no = (
            data.installment_number if category_enum in schedule_categories else None
        )
        schedule_context = self._schedule_payment_context(
            app, category_enum, linked_installment_no, float(data.amount)
        )

        # Upload receipts if provided (single or multiple)
        files_to_upload: list[UploadFile] = []
        if receipt_files:
            files_to_upload.extend([f for f in receipt_files if f and f.filename])
        if receipt_file and receipt_file.filename:
            if all(f.filename != receipt_file.filename for f in files_to_upload):
                files_to_upload.append(receipt_file)

        uploaded_docs = []
        receipt_docs_meta = []
        for f in files_to_upload:
            doc = await self._doc_service.upload_document(
                application_id=application_id,
                file=f,
                document_type=DocumentType.MONEY_RECEIPT.value,
                user=user,
                notify_accounts=False,
            )
            uploaded_docs.append(doc)
            receipt_docs_meta.append({
                "id": doc.id,
                "url": doc.download_url or f"/uploads/{getattr(doc, 'file_key', '')}",
                "file_name": doc.original_filename,
            })

        first_doc = uploaded_docs[0] if uploaded_docs else None

        tx = PaymentTransaction(
            application_id=application_id,
            recorded_by_id=user.id,
            category=category_enum,
            installment_number=linked_installment_no,
            amount=data.amount,
            scheduled_amount=schedule_context.get("scheduled_amount"),
            carried_due=schedule_context.get("carried_due"),
            outstanding_after=None,  # Populated on clearance, never on submission.
            payment_method=data.payment_method or "bank_transfer",
            bank_name=data.bank_name.strip() if data.bank_name else None,
            branch_name=data.branch_name.strip() if data.branch_name else None,
            transaction_reference=data.transaction_reference.strip() if data.transaction_reference else None,
            company_bank_account=data.company_bank_account.strip() if data.company_bank_account else None,
            payment_date=data.payment_date or date.today(),
            receipt_document_id=first_doc.id if first_doc else None,
            receipt_documents=receipt_docs_meta or None,
            verification_status=PaymentTransactionStatus.PENDING_VERIFICATION,
            notes=data.notes.strip() if data.notes else None,
        )
        self.db.add(tx)
        self.db.flush()

        # Log Remark on Application timeline
        cat_label = category_enum.value.replace("_", " ").title()
        inst_label = f" (Installment #{data.installment_number})" if data.installment_number else ""
        remark_msg = (
            f"Payment recorded by {user.full_name} ({user.role.value.upper()}): "
            f"৳ {data.amount:,.2f} for {cat_label}{inst_label} via {data.payment_method.upper()}. "
            f"Queued for Accounts clearance."
        )
        remark = ApplicationRemark(
            application_id=application_id,
            user_id=user.id,
            remark=remark_msg,
            visibility="internal",
        )
        self.db.add(remark)

        self._audit.log(
            user_id=user.id,
            action="payment.recorded",
            entity_type="payment_transaction",
            entity_id=str(tx.id),
            metadata={
                "application_id": application_id,
                "amount": float(data.amount),
                "category": category_enum.value,
                "installment_number": data.installment_number,
                "payment_method": data.payment_method,
            },
        )

        self.db.commit()
        self.db.refresh(tx)

        # Immediately route every new payment request to the Accounts desk.
        # Without this, additional payments recorded on already-active
        # applications never surface in the Accounts dashboard or bell.
        try:
            customer_name = app.customer_name or "Customer"
            slips = len(uploaded_docs)
            slip_text = "no slip attached" if slips == 0 else ("1 slip" if slips == 1 else f"{slips} slips")
            method = (data.payment_method or "bank_transfer").replace("_", " ").title()
            InAppNotificationService.notify(
                db=self.db,
                role="accounts",
                title="New payment awaiting verification",
                message=(
                    f"{customer_name} · #{app.application_number} · {self._payment_for(category_enum, data.installment_number)} · "
                    f"৳ {float(data.amount):,.2f} via {method} · {slip_text}."
                ),
                type="payment_verification",
                link_url="/accounts/dashboard",
                application_id=app.id,
            )
        except Exception as exc:
            logger.warning("Failed to notify Accounts about recorded payment: %s", exc)

        return self._to_response(tx)

    def _booking_money_summary(
        self, app: Application, txs: Optional[List[PaymentTransaction]] = None
    ) -> dict[str, float | bool]:
        """How much booking money is agreed, cleared, pending, and still due."""
        pd = app.payment_detail
        rows = self._normalized_schedule_rows(pd.booking_schedule) if pd else []

        if txs is None:
            txs = (
                self.db.query(PaymentTransaction)
                .filter(
                    PaymentTransaction.application_id == app.id,
                    PaymentTransaction.category == PaymentCategory.BOOKING_MONEY,
                )
                .all()
            )
        verified = sum(
            (Decimal(str(t.amount)) for t in txs
             if t.category == PaymentCategory.BOOKING_MONEY
             and t.verification_status == PaymentTransactionStatus.VERIFIED),
            Decimal(0),
        )
        pending = sum(
            (Decimal(str(t.amount)) for t in txs
             if t.category == PaymentCategory.BOOKING_MONEY
             and t.verification_status == PaymentTransactionStatus.PENDING_VERIFICATION),
            Decimal(0),
        )

        if rows:
            total = sum((Decimal(str(row["amount"])) for row in rows), Decimal(0))
        else:
            # Booking schedule rows normally exclude the token already collected.
            total = Decimal(str(pd.booking_money or 0)) - Decimal(str(pd.token_money or 0)) if pd else Decimal(0)

        total = max(Decimal(0), round(total, 2))
        required = total > 0
        due = max(Decimal(0), total - verified)
        return {
            "total": float(total),
            "verified": float(verified),
            "pending": float(pending),
            "due": float(due),
            "required": required,
            "complete": due == 0,
        }

    def get_ledger(self, application_id: int, user: User) -> PaymentLedgerSummary:
        """
        Return the complete payment ledger, total paid, remaining dues, and transactions list.
        """
        app = self.db.query(Application).filter(Application.id == application_id).first()
        if not app:
            raise NotFoundException(resource="Application", detail=f"Application {application_id} not found.")

        # Ownership Total Price
        total_price = 0.0
        if app.ownership_detail and app.ownership_detail.total_price:
            total_price = float(app.ownership_detail.total_price)

        total_installments = None
        if app.payment_detail and app.payment_detail.number_of_installments:
            total_installments = app.payment_detail.number_of_installments

        txs = (
            self.db.query(PaymentTransaction)
            .filter(PaymentTransaction.application_id == application_id)
            .order_by(desc(PaymentTransaction.payment_date), desc(PaymentTransaction.id))
            .all()
        )

        total_paid = 0.0
        total_pending = 0.0

        for t in txs:
            amt = float(t.amount) if t.amount else 0.0
            if t.verification_status == PaymentTransactionStatus.VERIFIED:
                total_paid += amt
            elif t.verification_status == PaymentTransactionStatus.PENDING_VERIFICATION:
                total_pending += amt

        schedule_breakdown = self._build_schedule_breakdown(app, txs)
        # Only fully cleared regular installment rows count as cleared EMIs;
        # a partial payment no longer marks an installment complete.
        cleared_installments = sum(
            1
            for row in schedule_breakdown
            if row.schedule_type == "installment"
            and not row.is_rest_due
            and row.status == "paid"
            and (row.planned_amount + row.carried_due) > 0
        )

        total_due = max(0.0, total_price - total_paid)
        pct = round((total_paid / total_price * 100), 1) if total_price > 0 else 0.0

        payment_status_str = "pending"
        if total_paid >= total_price and total_price > 0:
            payment_status_str = "paid"
        elif total_paid > 0:
            payment_status_str = "partial"

        booking = self._booking_money_summary(app, txs)

        return PaymentLedgerSummary(
            total_price=total_price,
            total_paid=total_paid,
            total_pending_verification=total_pending,
            total_due=total_due,
            paid_percentage=pct,
            payment_status=payment_status_str,
            total_installments_count=total_installments,
            cleared_installments_count=cleared_installments,
            transactions=[self._customer_view(self._to_response(t), user) for t in txs],
            schedule_breakdown=schedule_breakdown,
            booking_money_total=booking["total"],
            booking_money_verified=booking["verified"],
            booking_money_pending=booking["pending"],
            booking_money_due=booking["due"],
            booking_money_required=booking["required"],
            booking_money_complete=booking["complete"],
        )

    def verify_transaction(
        self,
        application_id: int,
        transaction_id: int,
        action: str,
        user: User,
        rejection_reason: Optional[str] = None,
        notes: Optional[str] = None,
    ) -> PaymentTransactionResponse:
        """
        Accounts officer or Admin verifies or rejects a payment transaction.
        Automatically updates Application.payment_status and PaymentDetail.dues_amount upon approval.
        """
        role_str = user.role.value if hasattr(user.role, "value") else str(user.role)
        if role_str not in ("accounts", "admin", "subadmin"):
            raise ForbiddenException(detail="Only Accounts department or Admin can verify payments.")

        app = self.db.query(Application).filter(Application.id == application_id).with_for_update().first()
        tx = (
            self.db.query(PaymentTransaction)
            .filter(
                PaymentTransaction.id == transaction_id,
                PaymentTransaction.application_id == application_id,
            )
            .first()
        )
        if not tx:
            raise NotFoundException(resource="PaymentTransaction", detail=f"Payment transaction {transaction_id} not found.")

        if tx.verification_status != PaymentTransactionStatus.PENDING_VERIFICATION:
            raise ValidationException(detail="This payment has already been reviewed.")
        action_clean = action.strip().lower()

        if action_clean == "verify":
            if tx.scheduled_amount is not None:
                snapshot = self._schedule_payment_context(app, tx.category, tx.installment_number, float(tx.amount))
                tx.carried_due = snapshot.get('carried_due')
                tx.outstanding_after = snapshot.get('outstanding_after')
            tx.verification_status = PaymentTransactionStatus.VERIFIED
            tx.accounts_verified_at = datetime.now(timezone.utc)
            tx.verified_by_id = user.id
            tx.rejection_reason = None
            if notes:
                tx.notes = f"{tx.notes or ''} [Accounts: {notes}]".strip()

            # Mark associated document as verified too
            if tx.receipt_document:
                tx.receipt_document.verification_status = VerificationStatus.VERIFIED
                tx.receipt_document.verified_by_id = user.id
                tx.receipt_document.verified_at = datetime.now(timezone.utc)

            # Recalculate totals
            total_price = float(app.ownership_detail.total_price) if (app.ownership_detail and app.ownership_detail.total_price) else 0.0
            self.db.flush()
            all_verified = (
                self.db.query(PaymentTransaction)
                .filter(
                    PaymentTransaction.application_id == application_id,
                    PaymentTransaction.verification_status == PaymentTransactionStatus.VERIFIED,
                )
                .all()
            )
            current_total_paid = sum(t.amount for t in all_verified)

            # Auto-update application payment status
            if total_price > 0 and current_total_paid >= total_price:
                app.payment_status = PaymentStatus.PAID
            elif current_total_paid > 0:
                app.payment_status = PaymentStatus.PARTIAL

            # Auto-update dues in payment detail
            if app.payment_detail:
                app.payment_detail.dues_amount = max(0, Decimal(str(total_price)) - current_total_paid)

            # Log Remark
            msg = f"Accounts verified payment of ৳ {float(tx.amount):,.2f} ({tx.category.value}). Clearance granted."
            remark = ApplicationRemark(
                application_id=application_id,
                user_id=user.id,
                remark=msg,
                visibility="internal",
            )
            self.db.add(remark)

        elif action_clean == "reject":
            tx.verification_status = PaymentTransactionStatus.REJECTED
            tx.verified_by_id = user.id
            tx.rejection_reason = rejection_reason or "Payment verification rejected by Accounts."

            if tx.receipt_document:
                tx.receipt_document.verification_status = VerificationStatus.REJECTED
                tx.receipt_document.verified_by_id = user.id
                tx.receipt_document.rejection_reason = rejection_reason

            msg = f"Accounts REJECTED payment of ৳ {float(tx.amount):,.2f}. Reason: {tx.rejection_reason}"
            remark = ApplicationRemark(
                application_id=application_id,
                user_id=user.id,
                remark=msg,
                visibility="internal",
            )
            self.db.add(remark)
        else:
            raise ValidationException(detail="Action must be 'verify' or 'reject'.")

        self._sync_application_clearance(app, tx, action_clean, user)
        self.db.commit()
        self.db.refresh(tx)

        # Notify the people who track this payment about the Accounts decision.
        try:
            amount_text = f"৳ {float(tx.amount):,.2f}"
            cat_text = tx.category.value.replace("_", " ").title() if hasattr(tx.category, "value") else str(tx.category)
            inst_text = f" #{tx.installment_number}" if tx.installment_number else ""
            if action_clean == "verify":
                title = "Payment Verified"
                ntype = "payment_verified"
                msg = f"{cat_text}{inst_text} payment of {amount_text} for application #{app.application_number} was verified by Accounts."
            else:
                title = "Payment Rejected"
                ntype = "payment_rejected"
                msg = (
                    f"{cat_text}{inst_text} payment of {amount_text} for application #{app.application_number} "
                    f"was rejected by Accounts: {tx.rejection_reason}"
                )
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
            logger.warning("Failed to dispatch payment verification notifications: %s", exc)

        return self._to_response(tx)

    def _sync_application_clearance(
        self, app: Application, tx: PaymentTransaction, action: str, user: User
    ) -> None:
        """Keep the application's Accounts clearance in step with payment review.

        Reviewing the payments is the only approval Accounts does, so a new
        application waiting for Accounts moves on once its last pending payment
        is verified, and goes back to CR when a payment is rejected.
        """
        now = datetime.now(timezone.utc)
        waiting = app.application_status == ApplicationStatus.PENDING_ACCOUNTS_VERIFICATION
        if action == "verify":
            self.db.flush()
            still_pending = (
                self.db.query(PaymentTransaction.id)
                .filter(
                    PaymentTransaction.application_id == app.id,
                    PaymentTransaction.verification_status == PaymentTransactionStatus.PENDING_VERIFICATION,
                )
                .first()
            )
            if app.accounts_verified_at is None or (waiting and not still_pending):
                app.accounts_verified_by_id = user.id
                app.accounts_verified_at = now
                app.accounts_rejection_reason = None
            if waiting and not still_pending:
                app.application_status = ApplicationStatus.UNDER_REVIEW
                self.db.add(ApplicationStatusHistory(
                    application_id=app.id,
                    previous_status=ApplicationStatus.PENDING_ACCOUNTS_VERIFICATION,
                    new_status=ApplicationStatus.UNDER_REVIEW,
                    changed_by_id=user.id,
                    reason="Payments verified by Accounts.",
                ))
        elif action == "reject" and waiting:
            app.accounts_verified_at = None
            app.accounts_rejection_reason = tx.rejection_reason
            app.application_status = ApplicationStatus.PAYMENT_CORRECTION_REQUIRED
            self.db.add(ApplicationStatusHistory(
                application_id=app.id,
                previous_status=ApplicationStatus.PENDING_ACCOUNTS_VERIFICATION,
                new_status=ApplicationStatus.PAYMENT_CORRECTION_REQUIRED,
                changed_by_id=user.id,
                reason=f"Payment rejected by Accounts: {tx.rejection_reason}",
            ))
        app.updated_at = now

    def payment_register(
        self,
        status: str = "pending_verification",
        search: Optional[str] = None,
        business_id: Optional[int] = None,
        date_from: Optional[date] = None,
        date_to: Optional[date] = None,
        limit: int = 300,
    ) -> dict[str, Any]:
        """Payments for the Accounts desk, with filters and totals.

        Approved payments are dated by when Accounts approved them (the receipt
        date); pending and rejected ones by the payment date. Days are
        Bangladesh days (UTC+6).
        """
        from datetime import timedelta

        from sqlalchemy import func, or_

        from app.models.application import ApplicantInfo
        from app.models.user import User as UserModel

        try:
            status_enum = PaymentTransactionStatus((status or "pending_verification").strip().lower())
        except ValueError:
            raise ValidationException(detail="Unknown payment status.")
        if date_from and date_to and date_from > date_to:
            raise ValidationException(detail="The start date must be on or before the end date.")

        query = (
            self.db.query(PaymentTransaction)
            .join(Application, Application.id == PaymentTransaction.application_id)
            .outerjoin(ApplicantInfo, ApplicantInfo.application_id == Application.id)
            .outerjoin(UserModel, UserModel.id == Application.customer_id)
            .filter(
                PaymentTransaction.verification_status == status_enum,
                Application.is_archived.is_(False),
                # Share transfer adjustments are not money received.
                or_(
                    PaymentTransaction.payment_method.is_(None),
                    PaymentTransaction.payment_method != TRANSFER_ADJUSTMENT_METHOD,
                ),
            )
        )
        if business_id:
            query = query.filter(Application.business_id == business_id)
        term = (search or "").strip()
        if term:
            like = f"%{term.lower()}%"
            query = query.filter(or_(
                func.lower(Application.application_number).like(like),
                func.lower(ApplicantInfo.full_name_en).like(like),
                func.lower(UserModel.full_name).like(like),
                ApplicantInfo.mobile_number.like(f"%{term}%"),
                UserModel.mobile.like(f"%{term}%"),
                func.lower(PaymentTransaction.receipt_number).like(like),
                func.lower(PaymentTransaction.transaction_reference).like(like),
            ))

        bd = timezone(timedelta(hours=6))

        def day_start(d: date) -> datetime:
            return datetime.combine(d, datetime.min.time(), bd).astimezone(timezone.utc)

        if status_enum == PaymentTransactionStatus.VERIFIED:
            if date_from:
                query = query.filter(PaymentTransaction.accounts_verified_at >= day_start(date_from))
            if date_to:
                query = query.filter(PaymentTransaction.accounts_verified_at < day_start(date_to + timedelta(days=1)))
            order = desc(PaymentTransaction.accounts_verified_at)
        else:
            if date_from:
                query = query.filter(PaymentTransaction.payment_date >= date_from)
            if date_to:
                query = query.filter(PaymentTransaction.payment_date <= date_to)
            order = desc(PaymentTransaction.created_at)

        count, amount = query.with_entities(
            func.count(PaymentTransaction.id), func.coalesce(func.sum(PaymentTransaction.amount), 0)
        ).one()
        by_method_rows = (
            query.with_entities(PaymentTransaction.payment_method, func.sum(PaymentTransaction.amount))
            .group_by(PaymentTransaction.payment_method)
            .all()
        )
        txs = (
            query.options(
                joinedload(PaymentTransaction.application).joinedload(Application.applicant_info),
                joinedload(PaymentTransaction.application).joinedload(Application.customer),
                joinedload(PaymentTransaction.application).joinedload(Application.business),
                joinedload(PaymentTransaction.application).joinedload(Application.payment_detail),
                joinedload(PaymentTransaction.recorded_by),
                joinedload(PaymentTransaction.verified_by),
                joinedload(PaymentTransaction.receipt_document),
            )
            .order_by(order, desc(PaymentTransaction.id))
            .limit(limit)
            .all()
        )
        return {
            "items": [self._to_response(t).model_dump(mode="json") for t in txs],
            "total_count": int(count or 0),
            "total_amount": float(amount or 0),
            "by_method": [
                {"method": method or "other", "amount": float(total or 0)}
                for method, total in sorted(by_method_rows, key=lambda r: -(r[1] or 0))
            ],
            "shown": len(txs),
        }

    def list_all_transactions(
        self,
        status: Optional[str] = None,
        limit: int = 100,
    ) -> List[PaymentTransactionResponse]:
        """
        List payment transactions across all applications, optionally filtered by verification status.
        Useful for Accounts Clearance Queue.
        """
        query = (
            self.db.query(PaymentTransaction)
            .options(
                joinedload(PaymentTransaction.application).joinedload(Application.applicant_info),
                joinedload(PaymentTransaction.application).joinedload(Application.customer),
                joinedload(PaymentTransaction.recorded_by),
                joinedload(PaymentTransaction.verified_by),
                joinedload(PaymentTransaction.receipt_document),
            )
            .order_by(desc(PaymentTransaction.created_at))
        )
        if status:
            stat_clean = status.strip().lower()
            query = query.filter(PaymentTransaction.verification_status == stat_clean)
        txs = query.limit(limit).all()
        return [self._to_response(t) for t in txs]
