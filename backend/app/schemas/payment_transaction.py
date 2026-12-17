from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import List, Literal, Optional
from pydantic import BaseModel, Field


class PaymentTransactionCreate(BaseModel):
    category: str = Field(default="installment", description="booking_money | down_payment | installment | one_time_full | other")
    installment_number: Optional[int] = Field(default=None, description="Installment # (e.g. 1, 2, 3...)")
    amount: float = Field(..., gt=0, description="Amount in BDT")
    payment_method: str = Field(default="bank_transfer", description="bank_transfer | cheque | bkash | nagad | cash | pay_order")
    bank_name: Optional[str] = None
    branch_name: Optional[str] = None
    transaction_reference: Optional[str] = None
    company_bank_account: Optional[str] = None
    payment_date: date = Field(default_factory=date.today)
    notes: Optional[str] = None


class PaymentTransactionVerifyRequest(BaseModel):
    action: str = Field(..., description="'verify' or 'reject'")
    rejection_reason: Optional[str] = None
    notes: Optional[str] = None


class RestDuePart(BaseModel):
    due_date: date
    amount: Decimal = Field(gt=0, max_digits=12, decimal_places=2)


class RestDueSplitRequest(BaseModel):
    category: Literal['booking_money', 'installment']
    installment_number: int = Field(gt=0)
    parts: list[RestDuePart] = Field(min_length=2, max_length=24)


class PaymentScheduleRowSummary(BaseModel):
    schedule_type: str
    installment_no: int
    date: Optional[str] = None
    row_type: Optional[str] = None
    is_rest_due: bool = False
    planned_amount: float
    verified_paid: float = 0
    pending_amount: float = 0
    carried_due: float = 0
    due_amount: float = 0
    status: str = "pending"


class PaymentTransactionResponse(BaseModel):
    id: int
    application_id: int
    application_number: Optional[str] = None
    customer_name: Optional[str] = None
    customer_phone: Optional[str] = None
    project_name: Optional[str] = None
    # Due date of the booking-EMI / installment row this payment is for.
    schedule_due_date: Optional[str] = None
    recorded_by_id: Optional[int] = None
    recorded_by_name: Optional[str] = None
    verified_by_id: Optional[int] = None
    verified_by_name: Optional[str] = None
    category: str
    installment_number: Optional[int] = None
    amount: float
    scheduled_amount: Optional[float] = None
    carried_due: Optional[float] = None
    outstanding_after: Optional[float] = None
    payment_method: str
    bank_name: Optional[str] = None
    branch_name: Optional[str] = None
    transaction_reference: Optional[str] = None
    company_bank_account: Optional[str] = None
    payment_date: date
    receipt_document_id: Optional[int] = None
    receipt_url: Optional[str] = None
    receipt_filename: Optional[str] = None
    receipts: List[dict] = Field(default_factory=list)
    verification_status: str
    accounts_verified_at: Optional[datetime] = None
    receipt_number: Optional[str] = None
    rejection_reason: Optional[str] = None
    notes: Optional[str] = None
    created_at: datetime

    class Config:
        from_attributes = True


class PaymentLedgerSummary(BaseModel):
    total_price: float
    total_paid: float
    total_pending_verification: float
    total_due: float
    paid_percentage: float
    payment_status: str
    total_installments_count: Optional[int] = None
    cleared_installments_count: int = 0
    transactions: List[PaymentTransactionResponse] = []
    schedule_breakdown: List[PaymentScheduleRowSummary] = []
    booking_money_total: float = 0
    booking_money_verified: float = 0
    booking_money_pending: float = 0
    booking_money_due: float = 0
    booking_money_required: bool = False
    booking_money_complete: bool = True
