"""Share (ownership) transfer endpoints: CR request -> Sub-admin -> Accounts (fee only)."""
from typing import Any, Optional

from fastapi import APIRouter, Body, Depends, Query
from sqlalchemy.orm import Session

from app.core.deps import get_db, require_roles
from app.core.responses import success_response
from app.models.user import User
from app.services.ownership_transfer_service import OwnershipTransferService

router = APIRouter()

STAFF = require_roles(["cr", "admin", "subadmin", "accounts"])


@router.get("", summary="List share transfers")
def list_transfers(
    status: Optional[str] = Query(None, description="open, pending_subadmin, pending_accounts, completed, rejected, cancelled"),
    application_id: Optional[int] = Query(None),
    db: Session = Depends(get_db),
    user: User = Depends(STAFF),
):
    data = OwnershipTransferService(db).list(user, status=status, application_id=application_id)
    return success_response(data=data, message="Share transfers retrieved.")


@router.get("/check-buyer", summary="Does this mobile number already have an account?")
def check_buyer(
    mobile: str = Query(...),
    db: Session = Depends(get_db),
    user: User = Depends(STAFF),
):
    return success_response(data=OwnershipTransferService(db).check_buyer(mobile, user))


@router.post("/split-preview", summary="What a partial (unit) transfer would move")
def split_preview(
    payload: dict[str, Any] = Body(...),
    db: Session = Depends(get_db),
    user: User = Depends(require_roles(["cr", "admin", "subadmin"])),
):
    return success_response(data=OwnershipTransferService(db).preview_split(payload, user))


@router.post("", summary="Request a share transfer")
def create_transfer(
    payload: dict[str, Any] = Body(...),
    db: Session = Depends(get_db),
    user: User = Depends(require_roles(["cr", "admin", "subadmin"])),
):
    data = OwnershipTransferService(db).create(payload, user)
    return success_response(data=data, message="Transfer request sent for Sub-admin approval.")


@router.post("/{transfer_id}/review", summary="Approve or reject a share transfer")
def review_transfer(
    transfer_id: int,
    payload: dict[str, Any] = Body(...),
    db: Session = Depends(get_db),
    user: User = Depends(require_roles(["admin", "subadmin", "accounts"])),
):
    data = OwnershipTransferService(db).review(transfer_id, payload, user)
    messages = {
        "pending_accounts": "Approved. Sent to Accounts to confirm the transfer fee.",
        "completed": "Transfer completed. The share is now in the buyer's name.",
        "rejected": "Transfer rejected.",
    }
    return success_response(data=data, message=messages.get(data["status"], "Transfer updated."))


@router.post("/{transfer_id}/cancel", summary="Cancel a pending share transfer")
def cancel_transfer(
    transfer_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_roles(["cr", "admin", "subadmin"])),
):
    data = OwnershipTransferService(db).cancel(transfer_id, user)
    return success_response(data=data, message="Transfer request cancelled.")
