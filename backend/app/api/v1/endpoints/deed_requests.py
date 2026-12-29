"""CR desk for deed requests sent by the sales dashboard."""

from typing import Any, Optional

from fastapi import APIRouter, Body, Depends, Query
from sqlalchemy.orm import Session

from app.core.deps import get_db, require_roles
from app.core.responses import success_response
from app.models.user import User
from app.services.deed_request_service import DeedRequestService

router = APIRouter()

DESK = require_roles(["cr", "admin", "subadmin"])


@router.get("", summary="List deed requests")
def list_deed_requests(
    status: Optional[str] = Query(None, description="open, pending, in_progress, completed, cancelled"),
    search: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    user: User = Depends(DESK),
):
    data = DeedRequestService(db).list(status=status, search=search)
    return success_response(data=data, message="Deed requests retrieved.")


@router.delete("/{request_id}", summary="Delete a deed request (Super Admin only)")
def delete_deed_request(
    request_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_roles(["admin"])),
):
    DeedRequestService(db).delete(request_id, user)
    return success_response(data={"id": request_id}, message="Deed request deleted.")


@router.post("/{request_id}/status", summary="Mark a deed request in progress, completed or cancelled")
def update_deed_request_status(
    request_id: int,
    payload: dict[str, Any] = Body(...),
    db: Session = Depends(get_db),
    user: User = Depends(DESK),
):
    data = DeedRequestService(db).update_status(
        request_id, str(payload.get("status") or ""), payload.get("note"), user
    )
    return success_response(data=data, message="Deed request updated.")
