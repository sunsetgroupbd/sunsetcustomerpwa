from __future__ import annotations

import re
from contextlib import asynccontextmanager
from typing import AsyncGenerator

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import ValidationError
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address
from sqlalchemy.exc import DataError, IntegrityError

from app.core.config import get_settings
from app.core.db_errors import describe_db_error
from app.core.exceptions import AppException
from app.core.logging_config import configure_root_logging, get_logger
from app.core.middleware import RequestIDMiddleware, SecurityHeadersMiddleware
from app.core.responses import error_response

settings = get_settings()
logger = get_logger(__name__)

CORS_ORIGIN_REGEX = r"^https:\/\/.*\.vercel\.app$"

# ---------------------------------------------------------------------------
# SlowAPI rate limiter
# ---------------------------------------------------------------------------
limiter = Limiter(key_func=get_remote_address, default_limits=[f"{settings.rate_limit_per_minute}/minute"])


# ---------------------------------------------------------------------------
# Lifespan
# ---------------------------------------------------------------------------

@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    # --- Startup ---
    configure_root_logging(settings.log_level)
    logger.info(
        "Starting %s v%s [%s]",
        settings.app_name,
        settings.app_version,
        settings.environment,
    )
    yield
    # --- Shutdown ---
    logger.info("Shutting down %s", settings.app_name)


# ---------------------------------------------------------------------------
# Application factory
# ---------------------------------------------------------------------------

def create_app() -> FastAPI:
    app = FastAPI(
        title=settings.app_name,
        version=settings.app_version,
        description=(
            "Backend API for the Sunset Group Customer Application Platform. "
            "Manages customer onboarding, application processing, document "
            "verification, and reporting for all Sunset Group businesses."
        ),
        openapi_url="/api/v1/openapi.json",
        docs_url="/api/v1/docs",
        redoc_url="/api/v1/redoc",
        lifespan=lifespan,
        debug=settings.debug,
        contact={
            "name": "Sunset Group IT",
            "email": "it@sunsetgroup.com",
        },
        license_info={
            "name": "Proprietary",
        },
    )

    # -----------------------------------------------------------------------
    # Rate limiter state
    # -----------------------------------------------------------------------
    app.state.limiter = limiter

    # -----------------------------------------------------------------------
    # Middleware  (applied in reverse order — last added = outermost)
    # -----------------------------------------------------------------------
    app.add_middleware(RequestIDMiddleware)
    app.add_middleware(SecurityHeadersMiddleware, debug=settings.debug, frame_origins=settings.cors_origins)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_origin_regex=CORS_ORIGIN_REGEX,
        allow_credentials=settings.cors_allow_credentials,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["X-Request-ID"],
    )

    # -----------------------------------------------------------------------
    # Exception handlers
    # -----------------------------------------------------------------------
    app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

    @app.exception_handler(AppException)
    async def app_exception_handler(request: Request, exc: AppException):
        return JSONResponse(
            status_code=exc.status_code,
            content=error_response(
                error_code=exc.error_code,
                message=exc.detail,
            ),
        )

    @app.exception_handler(RequestValidationError)
    async def request_validation_handler(request: Request, exc: RequestValidationError):
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            content=error_response(
                error_code="VALIDATION_ERROR",
                message="Request validation failed",
                details=exc.errors(),
            ),
        )

    @app.exception_handler(ValidationError)
    async def pydantic_validation_handler(request: Request, exc: ValidationError):
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            content=error_response(
                error_code="VALIDATION_ERROR",
                message="Data validation error",
                details=exc.errors(),
            ),
        )

    @app.exception_handler(IntegrityError)
    @app.exception_handler(DataError)
    async def database_error_handler(request: Request, exc: Exception):
        status_code, error_code, message = describe_db_error(exc)
        logger.warning(
            "Database error on %s %s: %s", request.method, request.url.path, getattr(exc, "orig", exc)
        )
        return JSONResponse(
            status_code=status_code,
            content=error_response(error_code=error_code, message=message),
        )

    cors_origin_pattern = re.compile(CORS_ORIGIN_REGEX)

    @app.exception_handler(Exception)
    async def generic_exception_handler(request: Request, exc: Exception):
        logger.exception("Unhandled exception on %s %s", request.method, request.url.path)
        # This handler runs outside CORSMiddleware. Without these headers the
        # browser hides the response and the user only sees "Failed to fetch".
        headers: dict[str, str] = {}
        origin = request.headers.get("origin")
        if origin and (origin in settings.cors_origins or cors_origin_pattern.match(origin)):
            headers["Access-Control-Allow-Origin"] = origin
            headers["Vary"] = "Origin"
            if settings.cors_allow_credentials:
                headers["Access-Control-Allow-Credentials"] = "true"
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content=error_response(
                error_code="INTERNAL_ERROR",
                message="Something went wrong on the server. Please try again.",
            ),
            headers=headers,
        )

    # -----------------------------------------------------------------------
    # Root redirects
    # -----------------------------------------------------------------------
    @app.get("/", include_in_schema=False)
    async def root_redirect():
        return RedirectResponse(url="/api/v1/docs")

    @app.get("/docs", include_in_schema=False)
    async def docs_redirect():
        return RedirectResponse(url="/api/v1/docs")

    # -----------------------------------------------------------------------
    # Health check
    # -----------------------------------------------------------------------
    @app.get(
        "/health",
        tags=["Health"],
        summary="Health check",
        response_description="Service liveness indicator",
    )
    async def health_check():
        return {
            "status": "healthy",
            "app": settings.app_name,
            "version": settings.app_version,
            "environment": settings.environment,
        }

    # -----------------------------------------------------------------------
    # API routers & Static Uploads
    # -----------------------------------------------------------------------
    _register_routers(app)

    # Ensure database tables exist
    try:
        from app.db.base import Base
        from app.db.session import engine
        from app import models as _app_models  # noqa: F401
        from sqlalchemy import inspect, text
        Base.metadata.create_all(bind=engine)
        with engine.connect() as conn:
            insp = inspect(conn)
            if "users" in insp.get_table_names():
                cols = [c["name"] for c in insp.get_columns("users")]
                if "avatar_url" not in cols:
                    conn.execute(text("ALTER TABLE users ADD COLUMN avatar_url VARCHAR(500)"))
                    conn.commit()
                if "custom_role_name" not in cols:
                    conn.execute(text("ALTER TABLE users ADD COLUMN custom_role_name VARCHAR(100)"))
                    conn.commit()
                if "password_changed_at" not in cols:
                    conn.execute(text("ALTER TABLE users ADD COLUMN password_changed_at TIMESTAMP WITH TIME ZONE"))
                    conn.commit()
            if "applications" in insp.get_table_names():
                app_cols = [c["name"] for c in insp.get_columns("applications")]
                if "accounts_verified_by_id" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN accounts_verified_by_id INTEGER REFERENCES users(id)"))
                    conn.commit()
                if "accounts_verified_at" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN accounts_verified_at TIMESTAMP WITH TIME ZONE"))
                    conn.commit()
                if "accounts_rejection_reason" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN accounts_rejection_reason TEXT"))
                    conn.commit()
                if "sales_agent_id" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN sales_agent_id INTEGER REFERENCES users(id)"))
                    conn.commit()
                if "lead_source" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN lead_source VARCHAR(100)"))
                    conn.commit()
                if "dealing_officer_name" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN dealing_officer_name VARCHAR(255)"))
                    conn.commit()
                if "is_edit_unlocked" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN is_edit_unlocked BOOLEAN DEFAULT FALSE"))
                    conn.commit()
                if "division_name" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN division_name VARCHAR(100)"))
                    conn.commit()
                if "division_name_custom" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN division_name_custom VARCHAR(150)"))
                    conn.commit()
                if "phase2_status" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN phase2_status VARCHAR(30) DEFAULT 'draft'"))
                    conn.commit()
                if "phase2_submitted_at" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN phase2_submitted_at TIMESTAMP WITH TIME ZONE"))
                    conn.commit()
                if "phase2_reviewed_at" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN phase2_reviewed_at TIMESTAMP WITH TIME ZONE"))
                    conn.commit()
                if "phase2_reviewed_by_id" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN phase2_reviewed_by_id INTEGER REFERENCES users(id)"))
                    conn.commit()
                if "phase2_rejection_reason" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN phase2_rejection_reason TEXT"))
                    conn.commit()
                if "is_archived" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN is_archived BOOLEAN NOT NULL DEFAULT FALSE"))
                    conn.commit()
                if "archived_at" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN archived_at TIMESTAMP WITH TIME ZONE"))
                    conn.commit()
                if "archived_by_id" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN archived_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL"))
                    conn.commit()
                if "archived_reason" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN archived_reason TEXT"))
                    conn.commit()
                if "ownership_ref" not in app_cols:
                    conn.execute(text("ALTER TABLE applications ADD COLUMN ownership_ref VARCHAR(40)"))
                    conn.execute(text(
                        "CREATE INDEX IF NOT EXISTS ix_applications_ownership_ref "
                        "ON applications (ownership_ref)"
                    ))
                    conn.commit()
            if "applicant_infos" in insp.get_table_names():
                ai_cols = [c["name"] for c in insp.get_columns("applicant_infos")]
                if "profession" not in ai_cols:
                    conn.execute(text("ALTER TABLE applicant_infos ADD COLUMN profession VARCHAR(255)"))
                    conn.commit()
                if "occupation" not in ai_cols:
                    conn.execute(text("ALTER TABLE applicant_infos ADD COLUMN occupation VARCHAR(255)"))
                    conn.commit()
            if "payment_details" in insp.get_table_names():
                pd_cols = [c["name"] for c in insp.get_columns("payment_details")]
                if "booking_schedule" not in pd_cols:
                    conn.execute(text("ALTER TABLE payment_details ADD COLUMN booking_schedule JSON"))
                    conn.commit()
                if "installment_schedule" not in pd_cols:
                    conn.execute(text("ALTER TABLE payment_details ADD COLUMN installment_schedule JSON"))
                    conn.commit()
            if "ownership_transfers" in insp.get_table_names():
                ot_cols = [c["name"] for c in insp.get_columns("ownership_transfers")]
                if "unit_codes" not in ot_cols:
                    conn.execute(text("ALTER TABLE ownership_transfers ADD COLUMN unit_codes JSON"))
                    conn.commit()
                if "split_application_id" not in ot_cols:
                    conn.execute(text("ALTER TABLE ownership_transfers ADD COLUMN split_application_id INTEGER REFERENCES applications(id) ON DELETE SET NULL"))
                    conn.commit()
            if "share_units" in insp.get_table_names():
                su_cols = [c["name"] for c in insp.get_columns("share_units")]
                if "value" not in su_cols:
                    conn.execute(text("ALTER TABLE share_units ADD COLUMN value NUMERIC(14, 2)"))
                    conn.commit()
            if "payment_transactions" in insp.get_table_names():
                pt_cols = [c["name"] for c in insp.get_columns("payment_transactions")]
                if "receipt_documents" not in pt_cols:
                    conn.execute(text("ALTER TABLE payment_transactions ADD COLUMN receipt_documents JSON"))
                    conn.commit()
                if "scheduled_amount" not in pt_cols:
                    conn.execute(text("ALTER TABLE payment_transactions ADD COLUMN scheduled_amount NUMERIC(12, 2)"))
                    conn.commit()
                if "carried_due" not in pt_cols:
                    conn.execute(text("ALTER TABLE payment_transactions ADD COLUMN carried_due NUMERIC(12, 2)"))
                    conn.commit()
                if "outstanding_after" not in pt_cols:
                    conn.execute(text("ALTER TABLE payment_transactions ADD COLUMN outstanding_after NUMERIC(12, 2)"))
                    conn.commit()
                if "receipt_number" not in pt_cols:
                    conn.execute(text("ALTER TABLE payment_transactions ADD COLUMN receipt_number VARCHAR(30)"))
                    conn.commit()
                conn.execute(text(
                    "CREATE UNIQUE INDEX IF NOT EXISTS ix_payment_transactions_receipt_number "
                    "ON payment_transactions (receipt_number)"
                ))
                conn.commit()
            if engine.dialect.name == "postgresql":
                try:
                    conn.execute(text("ALTER TYPE userrole ADD VALUE IF NOT EXISTS 'subadmin'"))
                    conn.execute(text("ALTER TYPE userrole ADD VALUE IF NOT EXISTS 'accounts'"))
                    conn.execute(text("ALTER TYPE applicationstatus ADD VALUE IF NOT EXISTS 'pending_accounts_verification'"))
                    conn.execute(text("ALTER TYPE applicationstatus ADD VALUE IF NOT EXISTS 'payment_correction_required'"))
                    conn.execute(text("ALTER TYPE documenttype ADD VALUE IF NOT EXISTS 'money_receipt'"))
                    conn.execute(text("ALTER TYPE documenttype ADD VALUE IF NOT EXISTS 'payment_proof'"))
                    conn.commit()
                except Exception:
                    pass
    except Exception as exc:
        logger.warning("Could not auto-create tables on startup: %s", exc)

    # Issue share unit IDs to approved applications that do not have them yet
    # (and void the units of cancelled / archived ones). Later runs find little to do.
    try:
        from app.db.session import SessionLocal
        from app.services.share_unit_service import ShareUnitService

        with SessionLocal() as session:
            changed = ShareUnitService(session).backfill()
            session.commit()
            if changed:
                logger.info("Share units synced for %s applications", changed)
    except Exception as exc:
        logger.warning("Could not backfill share units: %s", exc)

    # Give official receipt numbers to verified payments that do not have one yet
    # (payments verified before receipt numbers existed). Runs once; later it finds nothing.
    try:
        from app.db.session import SessionLocal
        from app.models.payment_transaction import (
            PaymentTransaction,
            PaymentTransactionStatus,
            assign_receipt_numbers,
        )

        with SessionLocal() as session:
            missing = (
                session.query(PaymentTransaction)
                .filter(
                    PaymentTransaction.verification_status == PaymentTransactionStatus.VERIFIED,
                    PaymentTransaction.receipt_number.is_(None),
                )
                .all()
            )
            if missing:
                assign_receipt_numbers(session, missing)
                session.commit()
                logger.info("Assigned receipt numbers to %d verified payments.", len(missing))
    except Exception as exc:
        logger.warning("Could not assign missing receipt numbers: %s", exc)

    from pathlib import Path
    from fastapi.staticfiles import StaticFiles

    uploads_dir = Path(__file__).resolve().parent / "uploads"
    uploads_dir.mkdir(parents=True, exist_ok=True)
    app.mount("/api/v1/uploads", StaticFiles(directory=str(uploads_dir)), name="uploads")

    return app


def _register_routers(app: FastAPI) -> None:
    """Import and include the root v1 API router."""
    from app.api.v1.router import api_router

    app.include_router(api_router, prefix="/api/v1")


# ---------------------------------------------------------------------------
# ASGI entry-point
# ---------------------------------------------------------------------------
app = create_app()
