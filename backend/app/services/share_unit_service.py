"""Keeps each application's share units in line with what it sold.

Units per package (all projects): Bronze 1, Silver 3, Gold 5, Platinum 10,
times the number of ownerships. A Super Combo (SPC) gives that many units in
each of SKH, MANGROVE, DFI and SCH.

``sync`` is idempotent and safe to call any time:
  * approved (not archived): units are created / reactivated / voided to match;
  * cancelled, rejected or archived: all units are voided;
  * any other status (on hold, back in review): units are left as they are.
Voided units keep their ID, so an ID is never reused.
"""

from __future__ import annotations

import logging
from collections import defaultdict
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any

from sqlalchemy import and_, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.models.application import Application, ApplicationStatus, OwnershipDetail
from app.models.business import Business
from app.models.share_unit import ShareUnit
from app.services.identifier_service import package_code

logger = logging.getLogger(__name__)

UNITS_PER_PACKAGE = {"B": 1, "S": 3, "G": 5, "P": 10}
COMBO_CODE = "SPC"
# Project and its share of the Super Combo price (percent).
COMBO_PROJECTS: list[tuple[str, Decimal]] = [
    ("SKH", Decimal("31.5")),
    ("MANGROVE", Decimal("13.5")),
    ("DFI", Decimal("27.5")),
    ("SCH", Decimal("27.5")),
]
PROJECT_NAMES = {"MANGROVE": "Mangrove Eco Hotel & Resort"}
VOID_STATUSES = {ApplicationStatus.CANCELLED, ApplicationStatus.REJECTED}


def _detail(db: Session, app: Application) -> OwnershipDetail | None:
    # Freshly created applications may not have the relationship loaded yet.
    return app.ownership_detail or db.query(OwnershipDetail).filter_by(application_id=app.id).first()


def _business_code(db: Session, app: Application) -> str:
    business = app.business or (db.get(Business, app.business_id) if app.business_id else None)
    return ((business.code if business else "") or "").upper().strip()


def expected_units(db: Session, app: Application) -> dict[tuple[str, str], int]:
    """(project code, package letter) -> units this application should hold."""
    detail = _detail(db, app)
    if not detail or not detail.package:
        return {}
    letter = package_code(detail.package)
    count = UNITS_PER_PACKAGE.get(letter, 1) * max(1, int(detail.number_of_ownership or 1))
    code = _business_code(db, app)
    if not code:
        return {}
    if code == COMBO_CODE:
        return {(project, letter): count for project, _ in COMBO_PROJECTS}
    return {(code, letter): count}


class ShareUnitService:
    def __init__(self, db: Session):
        self.db = db

    def is_split(self, application_id: int) -> bool:
        """True once units moved in or out by a partial transfer.

        Such an application's units are its own list, no longer worked out
        from the package: they are only voided (cancel) and restored.
        """
        return (
            self.db.query(ShareUnit.id)
            .filter(
                or_(
                    and_(ShareUnit.application_id == application_id,
                         ShareUnit.origin_application_id != application_id),
                    and_(ShareUnit.origin_application_id == application_id,
                         ShareUnit.application_id != application_id),
                )
            )
            .first()
            is not None
        )

    def sync(self, app: Application) -> None:
        """Bring the application's units in line with its package. Does not commit."""
        voiding = app.is_archived or app.application_status in VOID_STATUSES
        if not voiding and app.application_status != ApplicationStatus.APPROVED:
            return

        held: dict[tuple[str, str], list[ShareUnit]] = defaultdict(list)
        for unit in self.db.query(ShareUnit).filter(ShareUnit.application_id == app.id).all():
            held[(unit.project_code, unit.package_code)].append(unit)
        now = datetime.now(timezone.utc)

        if self.is_split(app.id):
            for units in held.values():
                for unit in units:
                    if voiding and unit.is_active:
                        unit.is_active, unit.voided_at = False, now
                    elif not voiding and not unit.is_active:
                        unit.is_active, unit.voided_at = True, None
            self.db.flush()
            return

        wanted = {} if voiding else expected_units(self.db, app)
        combo = _business_code(self.db, app) == COMBO_CODE
        for key in set(held) | set(wanted):
            units = held.get(key, [])
            active = sorted((u for u in units if u.is_active), key=lambda u: u.serial)
            voided = sorted((u for u in units if not u.is_active), key=lambda u: u.serial)
            need = wanted.get(key, 0)

            if len(active) > need:
                for unit in active[need:]:
                    unit.is_active = False
                    unit.voided_at = now
                continue
            missing = need - len(active)
            for unit in voided[:missing]:
                unit.is_active = True
                unit.voided_at = None
            missing -= min(missing, len(voided))
            if missing:
                self._create(app, key, missing, combo)
        self.db.flush()
        if not voiding:
            self._set_values(app)

    def _set_values(self, app: Application) -> None:
        """Spread the agreed price over the units; per project for a Super Combo.

        The last unit takes the rounding remainder, so the values add up exactly.
        """
        detail = _detail(self.db, app)
        total = Decimal(str(detail.total_price or 0)) if detail else Decimal("0")
        combo = _business_code(self.db, app) == COMBO_CODE
        shares = dict(COMBO_PROJECTS)
        grouped: dict[str, list[ShareUnit]] = defaultdict(list)
        for unit in (
            self.db.query(ShareUnit)
            .filter(ShareUnit.application_id == app.id, ShareUnit.is_active.is_(True))
            .order_by(ShareUnit.serial)
        ):
            grouped[unit.project_code].append(unit)
        for project, units in grouped.items():
            portion = (total * shares.get(project, Decimal("0")) / 100) if combo else total
            portion = portion.quantize(Decimal("0.01"))
            base = (portion / len(units)).quantize(Decimal("0.01"))
            for unit in units[:-1]:
                unit.value = base
            units[-1].value = portion - base * (len(units) - 1)
        self.db.flush()

    def values(self, application_id: int, codes: list[str]) -> dict[str, Decimal]:
        rows = (
            self.db.query(ShareUnit.unit_code, ShareUnit.value)
            .filter(
                ShareUnit.application_id == application_id,
                ShareUnit.is_active.is_(True),
                ShareUnit.unit_code.in_(codes),
            )
            .all()
        )
        return {code: Decimal(str(value or 0)) for code, value in rows}

    def _create(self, app: Application, key: tuple[str, str], count: int, combo: bool) -> None:
        project, letter = key
        start = (
            self.db.query(func.max(ShareUnit.serial))
            .filter(ShareUnit.project_code == project, ShareUnit.package_code == letter)
            .scalar()
            or 0
        )
        detail = _detail(self.db, app)
        package = detail.package if detail else None
        for serial in range(start + 1, start + count + 1):
            self.db.add(
                ShareUnit(
                    unit_code=f"{project}-{letter}-{serial:06d}",
                    project_code=project,
                    package_code=letter,
                    serial=serial,
                    package=(package or "")[:50] or None,
                    application_id=app.id,
                    origin_application_id=app.id,
                    via_combo=combo,
                    is_active=True,
                )
            )

    def sync_safely(self, app: Application) -> None:
        """Sync without ever failing the caller's main action (approval, import...)."""
        try:
            with self.db.begin_nested():
                self.sync(app)
        except IntegrityError:
            # Two approvals took the same serial at once; the next sync fills the gap.
            logger.warning("Share unit serial clash for application %s; will retry on next sync", app.id)
        except Exception:
            logger.exception("Could not sync share units for application %s", app.id)

    def backfill(self) -> int:
        """Sync every application whose units may be out of line. Returns how many changed."""
        apps = (
            self.db.query(Application)
            .options(joinedload(Application.ownership_detail), joinedload(Application.business))
            .filter(
                (Application.application_status == ApplicationStatus.APPROVED)
                | Application.id.in_(self.db.query(ShareUnit.application_id).filter(ShareUnit.is_active.is_(True)))
            )
            .all()
        )
        active_counts = dict(
            self.db.query(ShareUnit.application_id, func.count(ShareUnit.id))
            .filter(ShareUnit.is_active.is_(True))
            .group_by(ShareUnit.application_id)
            .all()
        )
        missing_value = {
            app_id
            for (app_id,) in self.db.query(ShareUnit.application_id)
            .filter(ShareUnit.is_active.is_(True), ShareUnit.value.is_(None))
            .distinct()
        }
        changed = 0
        for app in apps:
            if app.is_archived or app.application_status in VOID_STATUSES:
                expected = 0
            elif app.application_status == ApplicationStatus.APPROVED:
                expected = sum(expected_units(self.db, app).values())
            else:
                continue
            if active_counts.get(app.id, 0) != expected or app.id in missing_value:
                self.sync(app)
                changed += 1
        return changed

    # ------------------------------------------------------------------
    # Staff view
    # ------------------------------------------------------------------
    def for_application(self, app: Application) -> dict[str, Any]:
        self.sync_safely(app)
        self.db.commit()
        units = (
            self.db.query(ShareUnit)
            .filter(ShareUnit.application_id == app.id, ShareUnit.is_active.is_(True))
            .order_by(ShareUnit.project_code, ShareUnit.serial)
            .all()
        )
        combo = _business_code(self.db, app) == COMBO_CODE

        grouped: dict[str, list[ShareUnit]] = defaultdict(list)
        for unit in units:
            grouped[unit.project_code].append(unit)

        projects = []
        for project, items in grouped.items():
            values = [Decimal(str(u.value)) for u in items if u.value is not None]
            value_total = sum(values, Decimal("0")) if values else None
            per_unit = (value_total / len(items)).quantize(Decimal("0.01")) if value_total else None
            projects.append(
                {
                    "project_code": project,
                    "project_name": PROJECT_NAMES.get(project),
                    "package": items[0].package,
                    "count": len(items),
                    "value_per_unit": float(per_unit) if per_unit is not None else None,
                    "value_total": float(value_total) if value_total is not None else None,
                    "unit_codes": [u.unit_code for u in items],
                    "transferred_in": sum(1 for u in items if u.origin_application_id != app.id),
                }
            )
        order = {code: i for i, (code, _) in enumerate(COMBO_PROJECTS)}
        projects.sort(key=lambda p: (order.get(p["project_code"], 99), p["project_code"]))
        return {
            "application_id": app.id,
            "status": app.application_status.value,
            "total_units": len(units),
            "is_combo": combo,
            "is_split": self.is_split(app.id),
            "projects": projects,
        }

    def active_codes(self, application_id: int) -> list[str]:
        return [
            code
            for (code,) in self.db.query(ShareUnit.unit_code)
            .filter(ShareUnit.application_id == application_id, ShareUnit.is_active.is_(True))
            .order_by(ShareUnit.unit_code)
            .all()
        ]
