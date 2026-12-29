# Import all models here so Alembic can discover them for autogenerate support.
# Order matters: base models before models with FKs pointing to them.

from app.models.user import User, RefreshToken, OTPVerification, LoginAttempt  # noqa: F401
from app.models.business import Business  # noqa: F401
from app.models.document import Document, DocumentType, VerificationStatus  # noqa: F401
from app.models.customer import CustomerProfile  # noqa: F401
from app.models.application import (  # noqa: F401
    Application,
    ApplicationStatus,
    PaymentStatus,
    ApplicantInfo,
    Nominee,
    BankDetail,
    OwnershipDetail,
    PaymentDetail,
    ApplicationRemark,
    ApplicationStatusHistory,
    CRAssignment,
)
from app.models.pricing import PricingConfiguration  # noqa: F401
from app.models.terms import TermsAndConditions  # noqa: F401
from app.models.audit import AuditLog  # noqa: F401
from app.models.notification import Notification  # noqa: F401
from app.models.incoming_lead import IncomingLead, LeadActivationStatus  # noqa: F401
from app.models.settings import AppSetting  # noqa: F401
from app.models.legacy_draft import LegacyEntryDraft  # noqa: F401
from app.models.payment_transaction import (  # noqa: F401
    PaymentTransaction,
    PaymentCategory,
    PaymentTransactionStatus,
)
from app.models.ownership_transfer import OwnershipTransfer, TransferStatus  # noqa: F401
from app.models.deed_request import DeedRequest, DeedRequestStatus  # noqa: F401
from app.models.share_unit import ShareUnit  # noqa: F401

__all__ = [
    "User",
    "RefreshToken",
    "OTPVerification",
    "LoginAttempt",
    "Business",
    "Document",
    "DocumentType",
    "VerificationStatus",
    "CustomerProfile",
    "Application",
    "ApplicationStatus",
    "PaymentStatus",
    "ApplicantInfo",
    "Nominee",
    "BankDetail",
    "OwnershipDetail",
    "PaymentDetail",
    "PaymentTransaction",
    "PaymentCategory",
    "PaymentTransactionStatus",
    "ApplicationRemark",
    "ApplicationStatusHistory",
    "CRAssignment",
    "PricingConfiguration",
    "TermsAndConditions",
    "AuditLog",
    "Notification",
    "IncomingLead",
    "LeadActivationStatus",
    "AppSetting",
    "LegacyEntryDraft",
    "OwnershipTransfer",
    "TransferStatus",
]
