from fastapi import APIRouter
from app.api.v1.endpoints import auth, customers, businesses, applications, admin, exports, notifications, leads, legacy_entry, cr, transfers, deed_requests, share_units

api_router = APIRouter()
api_router.include_router(auth.router, prefix="/auth", tags=["Authentication"])
api_router.include_router(customers.router, prefix="/customers", tags=["Customers"])
api_router.include_router(businesses.router, prefix="/businesses", tags=["Businesses"])
api_router.include_router(applications.router, prefix="/applications", tags=["Applications"])
api_router.include_router(admin.router, prefix="/admin", tags=["Admin"])
api_router.include_router(exports.router, prefix="/exports", tags=["Exports"])
api_router.include_router(notifications.router, prefix="/notifications", tags=["Notifications"])
api_router.include_router(leads.router, prefix="/leads", tags=["External Leads"])
api_router.include_router(legacy_entry.router, prefix="/legacy-entry", tags=["Legacy Entry"])
api_router.include_router(cr.router, prefix="/cr", tags=["Customer Relations"])
api_router.include_router(transfers.router, prefix="/transfers", tags=["Share Transfers"])
api_router.include_router(deed_requests.router, prefix="/deed-requests", tags=["Deed Requests"])
api_router.include_router(share_units.router, prefix="/share-units", tags=["Share Units"])
