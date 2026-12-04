"""Regression tests for activating an incoming lead and submitting its application."""
from app.core.security import create_access_token, get_password_hash
from app.models.application import ApplicationStatusHistory, CRAssignment
from app.models.business import Business
from app.models.incoming_lead import IncomingLead, LeadActivationStatus
from app.models.user import User, UserRole


def _auth_headers(user: User) -> dict[str, str]:
    token = create_access_token(data={"sub": str(user.id), "role": user.role.value})
    return {"Authorization": f"Bearer {token}"}


def test_activate_and_submit_creates_application(client, db):
    biz = Business(name="Test Division", code="TST", is_active=True)
    lead = IncomingLead(
        name="Incoming Lead",
        phone="01755555555",
        email="lead@example.com",
        source="External CRM",
        activation_status=LeadActivationStatus.pending,
        total_calls_count=0,
    )
    cr_user = User(
        full_name="CR Officer",
        mobile="01922223333",
        email="cr.officer@example.com",
        password_hash=get_password_hash("CrUser@1234"),
        role=UserRole.cr,
        is_active=True,
        is_verified=True,
    )
    db.add_all([biz, lead, cr_user])
    db.commit()
    db.refresh(biz)
    db.refresh(lead)
    db.refresh(cr_user)

    payload = {
        "lead_id": lead.id,
        "business_id": biz.id,
        "temp_password": "Sunset@123",
        "declaration_accepted": True,
        "applicant_info": {
            "full_name_en": "Incoming Lead",
            "mobile_number": "01755555555",
            "date_of_birth": "1990-01-01",
        },
        "nominees": [
            {
                "name": "Nominee One",
                "relationship": "Spouse",
                "cell_number": "01755555556",
                "date_of_birth": "1992-02-02",
            }
        ],
        "ownership_detail": {
            "package_type": "Standard",
            "number_of_ownership": 1,
            "price_per_ownership": 1000000,
            "discount_amount": 0,
            "total_price": 1000000,
        },
        "bank_detail": {"account_name": "Lead Person", "bank_name": "Test Bank"},
        "payment_detail": {
            "booking_money": 100000,
            "booking_date": "2026-01-01",
            "booking_installment_count": 2,
            "booking_installment_amount": 50000,
            "booking_schedule": [
                {"installment_no": 1, "date": "2026-01-01", "amount": 50000},
                {"installment_no": 2, "date": "2026-03-01", "amount": 50000},
            ],
            "number_of_installments": 2,
            "installment_amount": 250000,
            "installment_schedule": [
                {"installment_no": 1, "date": "2026-04-01", "amount": 250000},
                {"installment_no": 2, "date": "2026-06-01", "amount": 250000},
            ],
            "dues_amount": 1000000,
        },
    }

    resp = client.post(
        "/api/v1/leads/activate-and-submit",
        json=payload,
        headers=_auth_headers(cr_user),
    )

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["application_id"]
    assert body["reference_number"]
    assert body["phone_number"] == "01755555555"

    db.expire_all()
    history = (
        db.query(ApplicationStatusHistory)
        .filter(ApplicationStatusHistory.application_id == body["application_id"])
        .all()
    )
    assert len(history) == 1
    assert history[0].previous_status is None
    assert history[0].new_status.value == "submitted"

    assignment = (
        db.query(CRAssignment)
        .filter(CRAssignment.application_id == body["application_id"])
        .one()
    )
    assert assignment.cr_user_id == cr_user.id
    assert assignment.assigned_by_id == cr_user.id
