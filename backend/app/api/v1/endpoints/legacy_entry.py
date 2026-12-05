"""Manual entry for previous (legacy) applications.

The bulk Excel/CSV import stays in the admin router. This router exists so CR
officers can enter single exceptions from their own dashboard, with access
controlled by an administrator through persisted settings.
"""

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.core.deps import get_db, require_roles
from app.core.exceptions import ForbiddenException
from app.core.responses import success_response
from app.models.user import User
from app.schemas.legacy_entry import LegacyEntrySettingsUpdate, LegacyManualEntryRequest
from app.services.app_settings_service import LEGACY_ENTRY_CR_KEY, AppSettingsService
from app.services.audit_service import AuditService
from app.services.legacy_import_service import LegacyImportService

router = APIRouter()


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
