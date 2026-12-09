"""Manual entry for previous (legacy) applications.

The bulk Excel/CSV import stays in the admin router. This router exists so CR
officers can enter single exceptions from their own dashboard, with access
controlled by an administrator through persisted settings.
"""

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.core.deps import get_db, require_roles
from app.core.exceptions import ForbiddenException, NotFoundException
from app.core.responses import success_response
from app.models.application import Application
from app.models.legacy_draft import LegacyEntryDraft
from app.models.user import User, UserRole
from app.schemas.legacy_entry import (
    LegacyEntryDraftPayload,
    LegacyEntryDraftResponse,
    LegacyEntrySettingsUpdate,
    LegacyManualEntryRequest,
)
from app.services.app_settings_service import LEGACY_ENTRY_CR_KEY, AppSettingsService
from app.services.audit_service import AuditService
from app.services.legacy_import_service import LegacyImportService

router = APIRouter()


def _role_value(user: User) -> str:
    return user.role.value if hasattr(user.role, "value") else str(user.role)


def _require_draft_access(draft_id: int, db: Session, user: User) -> LegacyEntryDraft:
    """Return a draft only if the user owns it, or is a full admin."""
    draft = db.query(LegacyEntryDraft).filter(LegacyEntryDraft.id == draft_id).first()
    if not draft:
        raise NotFoundException(detail="Draft not found.")
    if _role_value(user) != "admin" and draft.owner_id != user.id:
        raise ForbiddenException(detail="You can only manage your own drafts.")
    return draft


def _draft_response(draft: LegacyEntryDraft) -> dict:
    return LegacyEntryDraftResponse.model_validate(draft).model_dump(mode="json")


@router.get(
    "/settings",
    status_code=status.HTTP_200_OK,
    summary="Read manual legacy-entry access for the signed-in user",
)
async def get_legacy_entry_access(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(["admin", "cr"])),
):
    settings_service = AppSettingsService(db)
    settings = settings_service.legacy_entry_settings()
    return success_response(
        data={
            **settings,
            "role": current_user.role.value if hasattr(current_user.role, "value") else str(current_user.role),
            "can_access": settings_service.can_use_legacy_entry(current_user),
        },
        message="Legacy entry access retrieved.",
    )


@router.post(
    "",
    status_code=status.HTTP_201_CREATED,
    summary="Manually enter one previous application",
)
async def create_manual_legacy_entry(
    payload: LegacyManualEntryRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(["admin", "cr"])),
):
    settings_service = AppSettingsService(db)
    if not settings_service.can_use_legacy_entry(current_user):
        raise ForbiddenException(
            detail=(
                "Manual entry for previous applications is disabled. "
                "Ask an administrator to enable it from the admin panel."
            )
        )

    service = LegacyImportService(db)
    app = service.create_manual_entry(payload.model_dump(), current_user)
    return success_response(
        data={
            "application_id": app.id,
            "application_number": app.application_number,
            "status": app.application_status.value,
            "customer_name": app.applicant_info.full_name_en if app.applicant_info else None,
        },
        message=f"Previous application {app.application_number} created.",
    )


@router.get(
    "/dealing-officers",
    status_code=status.HTTP_200_OK,
    summary="Suggest dealing officer (sales) names",
)
async def list_dealing_officers(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(["admin", "cr"])),
):
    """Return sales staff names plus names already used on applications.

    Free-text entry is allowed so legacy records can name former employees,
    but the datalist is seeded with current sales users and prior values.
    """
    # Current sales officers are suggested as "Name (EMPLOYEE-ID)" so the ID is
    # saved with the name; officers without an employee ID stay as a plain name.
    sales_labels: set[str] = set()
    labelled_plain_names: set[str] = set()
    for full_name, employee_id in db.query(User.full_name, User.employee_id).filter(
        User.role == UserRole.sales, User.is_active.is_(True)
    ).all():
        name = (full_name or "").strip()
        if not name:
            continue
        emp_id = (employee_id or "").strip()
        if emp_id:
            sales_labels.add(f"{name} ({emp_id})")
            labelled_plain_names.add(name.casefold())
        else:
            sales_labels.add(name)
    existing_names = {
        row[0].strip()
        for row in db.query(Application.dealing_officer_name)
        .filter(Application.dealing_officer_name.isnot(None))
        .distinct()
        .all()
        if row[0] and row[0].strip()
    }
    # Drop an old plain-name entry when the same officer is now offered with an ID.
    existing_names = {name for name in existing_names if name.casefold() not in labelled_plain_names}
    names = sorted(sales_labels | existing_names, key=str.lower)
    return success_response(data=names, message="Dealing officer suggestions retrieved.")


@router.get(
    "/drafts",
    status_code=status.HTTP_200_OK,
    summary="List saved manual-entry drafts",
)
async def list_legacy_entry_drafts(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(["admin", "cr"])),
):
    query = db.query(LegacyEntryDraft)
    if _role_value(current_user) != "admin":
        query = query.filter(LegacyEntryDraft.owner_id == current_user.id)
    drafts = (
        query.order_by(LegacyEntryDraft.updated_at.desc(), LegacyEntryDraft.id.desc()).all()
    )
    return success_response(
        data=[_draft_response(draft) for draft in drafts],
        message="Drafts retrieved.",
    )


@router.post(
    "/drafts",
    status_code=status.HTTP_201_CREATED,
    summary="Save a manual previous-application draft",
)
async def create_legacy_entry_draft(
    payload: LegacyEntryDraftPayload,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(["admin", "cr"])),
):
    if not AppSettingsService(db).can_use_legacy_entry(current_user):
        raise ForbiddenException(
            detail=(
                "Manual entry for previous applications is disabled. "
                "Ask an administrator to enable it from the admin panel."
            )
        )
    draft = LegacyEntryDraft(owner_id=current_user.id, data=payload.data)
    db.add(draft)
    db.commit()
    db.refresh(draft)
    return success_response(data=_draft_response(draft), message="Draft saved.")


@router.get(
    "/drafts/{draft_id}",
    status_code=status.HTTP_200_OK,
    summary="Read one saved manual-entry draft",
)
async def get_legacy_entry_draft(
    draft_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(["admin", "cr"])),
):
    draft = _require_draft_access(draft_id, db, current_user)
    return success_response(data=_draft_response(draft), message="Draft retrieved.")


@router.put(
    "/drafts/{draft_id}",
    status_code=status.HTTP_200_OK,
    summary="Update a saved manual-entry draft",
)
@router.patch(
    "/drafts/{draft_id}",
    status_code=status.HTTP_200_OK,
    summary="Update a saved manual-entry draft - PATCH",
)
async def update_legacy_entry_draft(
    draft_id: int,
    payload: LegacyEntryDraftPayload,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(["admin", "cr"])),
):
    if not AppSettingsService(db).can_use_legacy_entry(current_user):
        raise ForbiddenException(
            detail=(
                "Manual entry for previous applications is disabled. "
                "Ask an administrator to enable it from the admin panel."
            )
        )
    draft = _require_draft_access(draft_id, db, current_user)
    draft.data = payload.data
    db.commit()
    db.refresh(draft)
    return success_response(data=_draft_response(draft), message="Draft updated.")


@router.delete(
    "/drafts/{draft_id}",
    status_code=status.HTTP_200_OK,
    summary="Delete a saved manual-entry draft",
)
async def delete_legacy_entry_draft(
    draft_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(["admin", "cr"])),
):
    draft = _require_draft_access(draft_id, db, current_user)
    db.delete(draft)
    db.commit()
    return success_response(data={"id": draft_id}, message="Draft deleted.")


@router.get(
    "/admin/settings",
    status_code=status.HTTP_200_OK,
    summary="Read manual legacy-entry toggles (full admin only)",
)
async def get_admin_legacy_entry_settings(
    db: Session = Depends(get_db),
    admin_user: User = Depends(require_roles(["admin"])),
):
    return success_response(
        data=AppSettingsService(db).legacy_entry_settings(),
        message="Legacy entry settings retrieved.",
    )


@router.patch(
    "/admin/settings",
    status_code=status.HTTP_200_OK,
    summary="Update manual legacy-entry toggles (full admin only)",
)
async def update_admin_legacy_entry_settings(
    payload: LegacyEntrySettingsUpdate,
    db: Session = Depends(get_db),
    admin_user: User = Depends(require_roles(["admin"])),
):
    service = AppSettingsService(db)
    changes: dict[str, bool] = {}
    if payload.cr_enabled is not None:
        changes[LEGACY_ENTRY_CR_KEY] = service.set_bool(
            LEGACY_ENTRY_CR_KEY, payload.cr_enabled, admin_user
        )

    if changes:
        AuditService(db).log(
            admin_user.id,
            "admin.legacy_entry_settings_updated",
            "app_setting",
            ",".join(changes.keys()),
            metadata=changes,
        )
    db.commit()
    return success_response(
        data=service.legacy_entry_settings(),
        message="Legacy entry access updated.",
    )
