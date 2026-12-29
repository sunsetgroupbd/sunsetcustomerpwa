"""Share unit IDs for staff. Customers never see unit IDs, only counts."""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.deps import get_db, require_roles
from app.core.exceptions import NotFoundException
from app.core.responses import success_response
from app.models.application import Application
from app.models.user import User
from app.services.share_unit_service import ShareUnitService

router = APIRouter()


@router.get("/applications/{application_id}", summary="Share units held by an application")
def application_units(
    application_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_roles(["cr", "admin", "subadmin"])),
):
    app = db.get(Application, application_id)
    if not app:
        raise NotFoundException(detail="Application not found.")
    return success_response(data=ShareUnitService(db).for_application(app))
