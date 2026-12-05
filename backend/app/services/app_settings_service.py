"""Application-wide settings controlled from the admin panel.

Only a small number of settings exist today. They are stored as strings so new
toggles can be added without another migration, and read through small helpers
that apply a default when the row has never been saved.
"""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.models.settings import AppSetting
from app.models.user import User, UserRole

LEGACY_ENTRY_CR_KEY = "legacy_entry_cr_enabled"

DEFAULT_SETTINGS: dict[str, bool] = {
    # CR officers are the data-entry team during migration, so entry starts on.
    LEGACY_ENTRY_CR_KEY: True,
}

SETTING_DESCRIPTIONS: dict[str, str] = {
    LEGACY_ENTRY_CR_KEY: "Allow CR officers to manually enter previous applications.",
}


def _to_bool(value: str | None, default: bool) -> bool:
    if value is None:
        return default
    return value.strip().lower() in ("1", "true", "yes", "on")


class AppSettingsService:
    def __init__(self, db: Session):
        self.db = db

    def get_bool(self, key: str) -> bool:
        default = DEFAULT_SETTINGS.get(key, False)
        row = self.db.get(AppSetting, key)
        return _to_bool(row.value if row else None, default)

    def set_bool(self, key: str, value: bool, user: User | None = None) -> bool:
        row = self.db.get(AppSetting, key)
        if row is None:
            row = AppSetting(
                key=key,
                description=SETTING_DESCRIPTIONS.get(key),
                updated_by_id=user.id if user else None,
            )
            self.db.add(row)
        row.value = "true" if value else "false"
        row.updated_by_id = user.id if user else None
        row.updated_at = datetime.now(timezone.utc)
        self.db.flush()
        return value

    def legacy_entry_settings(self) -> dict[str, bool]:
        return {
            "cr_enabled": self.get_bool(LEGACY_ENTRY_CR_KEY),
        }

    def can_use_legacy_entry(self, user: User) -> bool:
        """Admins always have access; CR depends on the admin toggle.

        Subadmins are reviewers and never get manual legacy-entry access.
        """
        role = user.role.value if hasattr(user.role, "value") else str(user.role)
        if role == UserRole.admin.value:
            return True
        if role == UserRole.cr.value:
            return self.get_bool(LEGACY_ENTRY_CR_KEY)
        return False
