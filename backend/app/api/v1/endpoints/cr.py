"""CR self-service routes.

Everything here is scoped to the signed-in CR; it exposes no other user's data.
"""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.deps import get_db, require_roles
from app.core.responses import success_response
from app.models.user import User
from app.services.cr_report_service import CrReportService

router = APIRouter()


@router.get(
    "/my-stats",
    summary="Application counts for the signed-in CR",
)
async def get_my_stats(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(["cr"])),
):
    """Return the current CR's own workload: total, approved, and in review."""
    data = CrReportService(db).stats_for(current_user.id)
    return success_response(data=data, message="CR stats retrieved.")
