# Sunset Group Customer Portal — Project Context

Read this first before changing the project. Keep it short and true: update it
after any change that alters a rule, flow, role, ID format or deploy step.

_Last updated: 29 Dec 2026_

---

## 1. What it is

A customer portal (PWA) for **Sunset Group (Bangladesh)**. The company sells
ownership shares in hotel and resort projects. The portal handles the whole
life of a share:

1. A lead comes in from the sales app.
2. CR fills the application.
3. Accounts verifies payments.
4. The application is approved and units are issued.
5. EMI and installment payments are tracked.
6. Money receipts are issued.
7. Later: share transfer and deed requests.

The customer logs in to see their applications, dues and receipts.

Users write in English or Banglish. Keep UI text in plain, short English.

## 2. Stack and hosting

| Part | Tech | Where |
|---|---|---|
| Frontend | Next.js 16, React 19, TypeScript, Tailwind 4 (precompiled) | Vercel, auto-deploys from `main` |
| Backend | FastAPI, SQLAlchemy 2, Pydantic | VPS, Docker Compose |
| Database | PostgreSQL in production, SQLite in tests and local dev (`backend/sunset.db`) | VPS |
| Files | S3-compatible storage with a local `uploads/` fallback | |

### Deploy

- **Frontend:** push to `main`; Vercel builds it.
- **Backend:**
  ```
  cd ~/sunsetcustomerpwa && git pull origin main && cd backend && docker compose up -d --build backend
  ```
  The restart also runs the startup schema updates (see section 9).
- Full setup (Nginx, SSL, env): see [DEPLOYMENT.md](DEPLOYMENT.md).

## 3. Folder map

```
backend/
  main.py                  app, CORS, error handlers, startup ALTERs + backfills
  app/api/v1/router.py     route prefixes
  app/api/v1/endpoints/    auth, customers, businesses, applications, admin, exports,
                           notifications, leads, legacy_entry, cr, transfers,
                           deed_requests, share_units
  app/models/              SQLAlchemy models (import new ones in models/__init__.py)
  app/services/            all business logic (one service per area)
  app/core/                config, deps (require_roles), exceptions, db_errors
  tests/                   pytest (SQLite in memory)
frontend/
  app/<role>/...           pages per role: admin, cr, accounts, customer, sales
  components/              UI by area (application-form, transfers, share-units,
                           legacy-entry, deed-requests, accounts, admin, ui, layout)
  lib/api.ts               every API call; lib/types.ts all shared types
  scripts/build-css.js     builds Tailwind; global CSS lives inside it
```

## 4. Roles

| Role | Does |
|---|---|
| `admin` (shown as **Super Admin**) | Everything. Only role that can delete leads and deed requests. |
| `subadmin` | Approves share transfers, reopens closed items, reassigns CR. |
| `cr` | Customer Relations: leads, applications, payments, previous entries, transfers, deed requests. Any CR can open and update any application (no lock, by decision). |
| `accounts` | Verifies payments and transfer fees. Read-only on transfer details. |
| `sales` | Sees the applications they brought in. |
| `customer` | Own applications, dues and receipts. Never sees unit IDs. |

Endpoints guard with `require_roles([...])`. Services re-check where it matters.

## 5. IDs — never rewrite an existing ID

- **Application:** `PROJECT-MMYY-PKG-00001`, e.g. `SCH-0826-S-00001`. Built by
  `identifier_service.next_application_number`. Package letters:
  - B = Bronze, S = Silver, G = Gold, P = Platinum, D = Diamond
  - C = Custom: a partial-transfer buyer
- **Customer:** `SG-LAST4PHONE-DDMM-0001` (DDMM = date of birth).
- **Previous-application customer:** `SG-LAST4PHONE-DDMM-REF`. REF is the
  CR-entered Ownership ID No. (`ref_id`, saved as `applications.ownership_ref`).
  A repeated Ownership ID is a **warning only**.
- **Money receipt:** `MR-<year>-<serial>`. A before-flush listener assigns it
  to verified payments.
- **Share unit:** `PROJECT-PKG-000001`, e.g. `SKH-G-000451`. Permanent; it
  moves with ownership.
- An application number never changes, even after a whole transfer.

## 6. Projects and Super Combo

- Each project is a `Business` row with a `code` (SKH, DFI, SCH, …).
- **Super Combo** (`SPC`) is one package spread over 4 projects:

  | Project | Share of the price |
  |---|---|
  | SKH | 31.5% |
  | MANGROVE | 13.5% |
  | DFI | 27.5% |
  | SCH | 27.5% |

  MANGROVE has no Business row of its own.
- **Units per package** (every project): Bronze 1, Silver 3, Gold 5,
  Platinum 10, multiplied by `number_of_ownership`. A combo Gold therefore
  holds 5 units in each of the 4 projects (20 in total).
- The dashboard share inventory counts the standard packages only. "Custom"
  applications are ignored, so the sold counts don't change after a partial
  transfer.

## 7. Main flows

### Leads

The sales app sends leads to `POST /leads/webhook`. The `X-API-Key` must match
`external_lead_api_key`.

- **Activating a lead:**
  - creates the customer account and the application;
  - sets `assigned_cr_id` to the CR who activated it.
- **Before activation:** the lead form draft is kept in the browser
  (localStorage). Each draft is tied to the CR, lead and project, and is
  removed on activation or after 30 days. Documents are not kept.

### Applications

- Status: `draft → submitted → pending_accounts_verification → under_review → approved`.
- Side statuses: `documents_required`, `correction_required`,
  `payment_correction_required`, `rejected`, `on_hold`, `cancelled`.
- **Phase 1** is the purchase form. **Phase 2** (`phase2_status`) is the
  documents completed after approval.
- **Locks:**
  - approved payment terms are locked for CR;
  - on-hold and cancelled applications take no new payments.

### Payments and ledger

- Payments are recorded with a category:
  - `booking_money`
  - `installment`
  - `other` (token / advance)
- Each payment is pending until Accounts verifies it. Accounts gets one
  notification per payment, with the slip count.
- Schedules are stored as JSON rows on `PaymentDetail.booking_schedule` and
  `installment_schedule`:
  - each row is `{installment_no, date, amount, row_type}`;
  - `row_type` is `installment` or `rest_due`, and Rest Due rows come last.
- **Ledger:** `total_due = total_price − verified paid`. Verified paid money
  is pooled per category and fills the rows oldest first. A shortfall carries
  forward; an overpayment is credited to the next row.

### Previous applications (code name "legacy")

The UI says **"Previous"**. The code, URLs and API still say `legacy`. Keep it
that way.

- Two ways in:
  - Excel/CSV bulk import from the admin dashboard;
  - the manual form at `/admin/legacy-entry` and `/cr/legacy-entry`.
- Admin can switch CR access on or off.
- The EMI and installment rows can be edited. Their sum must equal the due
  amount.
- **Paid balance:** saved as VERIFIED payments. The token money is taken
  first (as `other`); the rest fills the rows oldest first.
- The ID rules in section 5 apply.

### Share units

`share_unit_service.ShareUnitService.sync(app)` keeps an application's units
matched to its status and package:

- **approved:** issues, reactivates or voids units (the highest serials are
  voided first);
- **cancelled, rejected or archived:** voids them.

A unit's `value` is its share of the price. For a combo, that share comes from
the project %. Startup backfills any approved application that has no units.

### Share transfer

The flow is CR request → Sub-admin approval → Accounts (only if there is a
transfer fee).

- **Whole transfer:**
  - the application, all its units and its money move to the buyer;
  - the seller is saved as a snapshot, so earlier receipts and documents stay
    in the seller's name.
- **Partial transfer:** CR picks unit IDs.
  - At least 1 unit must stay with the seller; picking every unit means a
    whole transfer.
  - Pending payments block it.
  - On completion:
    1. The buyer gets a new **Custom** application. Its number uses the
       project code if all units come from one project, otherwise the
       seller's project (e.g. SPC).
    2. Ratio `r` = value of the selected units ÷ the seller's total price.
    3. Price, every remaining schedule row (same dates) and the verified paid
       money are all split by `r`. The parts add up exactly.
    4. The paid money moves as `payment_method = "share_transfer"`
       adjustment entries: −part for the seller, +part for the buyer. These
       entries are **not money received**:
       - no MR number;
       - not in the Payment Register;
       - no receipt.
    5. Old receipts stay with the seller.
  - A partial transfer does not change who owns the seller's application.
    `owner_snapshot_at` and `last_transfer_completed_at` ignore it.
  - The live preview comes from `POST /transfers/split-preview`.
- **Visibility:** unit IDs are shown to staff only (CR, Sub-admin, Admin; read
  only for Accounts in transfer details). Customers see counts.

### Deed requests

- The sales app sends event `lead.deed_requested` to the same leads webhook.
- One request per sales lead id. A repeat updates the same request; a
  cancelled one reopens.
- The request is matched to the customer and application, and the assigned CR
  is notified.
- Status: `pending → in_progress → completed / cancelled`.
  - A cancellation needs a reason.
  - Only admin or sub-admin can reopen a closed request.
  - Only **Super Admin** can delete one. The delete is audit-logged; a later
    webhook creates a fresh request.
- Sending the status back to the sales app is **not built** (needs their URL
  and format).

## 8. Backend conventions

- **Errors:** raise from `app.core.exceptions`:
  - `ValidationError` / `InvalidInputException` (400)
  - `AuthorizationError` / `ForbiddenException` (403)
  - `NotFoundError` (404)
  - `ConflictError` (409)

  The response shape is `{success, error_code, message, details}`.
- **Database errors:** unique and data errors become short messages through
  `core/db_errors.describe_db_error`.
- **Unexpected 500s:** they return "Something went wrong on the server…".
  CORS headers are added by hand, because that handler runs outside the CORS
  middleware.
- **Responses:** `success_response(data=..., message=...)`.
- **Audit and notifications:**
  - `AuditService(db).log(user_id, action, entity_type, entity_id, metadata)`
    for any sensitive change;
  - `InAppNotificationService.notify(...)` for alerts.
- **Sessions** use `autoflush=False`. Call `flush()` before you need new ids.
- **Money** is `Decimal`, quantized to 0.01. Never use floats in the logic.

## 9. Database changes (no Alembic in use)

- **New table:** add the model and import it in `app/models/__init__.py`.
  `Base.metadata.create_all` creates it on startup.
- **New column on an existing table:** add an `ALTER TABLE … ADD COLUMN`
  step in `main.py`'s startup, following the existing pattern (it checks if
  the column exists first).
- **Startup backfills:** if a backfill is needed (e.g. share units), it also
  runs from `main.py` at startup.

## 10. Frontend conventions

- **Tailwind is precompiled.** After adding classes, run
  `node scripts/build-css.js`; it also runs on dev and build. Global CSS
  lives inside `scripts/build-css.js`.
- **Line endings:** files use **CRLF**. Scripted edits must keep it.
- **API calls:** all go through `lib/api.ts`. A network failure shows "Could
  not reach the server…" instead of "Failed to fetch".
- **Number inputs:** they ignore the mouse wheel and arrow keys, so amounts
  are only typed.
- **Lint rule `set-state-in-effect`:** set state inside the promise callback,
  with a `stale` flag cleanup.
- **UI parts in `components/ui`:**
  - `Input` (`label`, `error`, `helperText`, `sanitize`; `type="date"` uses
    `DateInput`)
  - `Button` (variants primary, secondary, outline, ghost, danger; sizes
    sm, md, lg)
  - `Modal`, `Card`, `Textarea`, `Alert`, `Badge`

## 11. Tests and checks

- **Backend** (from `backend/`):
  `./venv/Scripts/python.exe -m pytest tests -q -p no:warnings`
  - The known baseline is **9 failed + 21 errors**. These are old login-fixture
    problems in test_auth, test_applications, test_admin, test_documents and
    test_exports. Anything beyond that is a new break.
  - The local `.env` sets an `external_lead_api_key`, so webhook tests must
    send it.
- **Frontend** (from `frontend/`): `npx tsc --noEmit -p .` and `npx eslint <files>`.
  Some big files already have lint errors. Compare counts before and after;
  don't expect zero.

## 12. Working rules

- Never rewrite existing IDs (application, customer, receipt, unit).
- **Commit messages:** short, one line, conventional style
  (`feat(area): …`, `fix(area): …`). No `Co-Authored-By` line.
- The user commits and deploys themselves.
- Explain first, then build, when the user asks "tell me first".

## 13. Decided — not to build (unless asked again)

- A per-project share-count limit in the admin panel.
- A lead or application lock per CR (any CR must be able to continue the work).
- A Custom package or a starting unit number in the previous-application form.
