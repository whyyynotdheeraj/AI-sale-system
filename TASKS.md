# AI Sale OS — Small Task Chunks Roadmap

Work on **one small chunk at a time** (say `"C1 start karo"` or `"Do chunk C2"`). Keep each chunk focused on 1–2 files to minimize token usage.

---

### Group 5: Killer AI Auto-Inventory Engine (`I1`–`I5`)
- [x] **I1 — Live `Product` & `StockMovement` Database + Products Inventory Table UI:**
  - *Files:* `backend/models.py`, `backend/auto_migrate.py`, `backend/schemas.py`, `backend/inventory_service.py`, `backend/main.py`, `frontend/dashboard.html`, `frontend/script.js`
  - *Done:* Created `products` and `stock_movements` tables, `/api/products` CRUD + quick stock adjust (`+10`/`-10`), KPI strip (`Total SKUs`, `Ready Units`, `Low Stock Alerts`, `Inventory Value`), and Live Stock Register UI.

- [x] **I2 — Magic Zero-Typing Auto-Import (Photo / PDF / CSV / Voice Text):**
  - *Files:* `backend/inventory_service.py`, `backend/main.py`, `frontend/dashboard.html`, `frontend/script.js`
  - *Done:* Implemented `POST /api/products/magic-import` (Gemini Vision + PDF + deterministic CSV parser), `POST /api/products/magic-import-text` (LLM + smart Hinglish/freeform fallback parser), `POST /api/products/bulk-upsert`, voice input trigger, and editable extraction preview table before 1-click stock import.

- [x] **I3 — Stock-Aware AI Replies + Idempotent Auto-Deduction on `Closed Won`:**
  - *Files:* `backend/inventory_service.py`, `backend/ai_service.py`, `backend/main.py`
  - *Done:* Injected `get_live_inventory_context()` into AI sales replies and hooked `deduct_stock_for_deal()` cleanly into `PUT /customers/{id}` when a deal moves to `Closed Won` (idempotent via `StockMovement.reference_deal_id`).

- [x] **I4 — WhatsApp Owner Mode (Update Warehouse Stock via Owner WhatsApp Message/Photo):**
  - *Files:* `backend/integrations/whatsapp/service.py`, `backend/inventory_service.py`, `backend/models.py`, `backend/schemas.py`, `backend/auto_migrate.py`, `frontend/dashboard.html`, `frontend/script.js`
  - *Done:* Recognized registered `owner_whatsapp_phone` on incoming WhatsApp messages/photos (`+N`/`-N`, `"stock?"`, natural text, and bill photos via Graph API media download + Vision), updating Live Inventory cleanly without creating buyer leads.

- [x] **I5 — 1-Click Quotation / Order Slip & Automated Low-Stock Alert:**
  - *Files:* `backend/main.py`, `backend/inventory_service.py`, `frontend/dashboard.html`, `frontend/script.js`
  - *Done:* Added `GET /api/customers/{id}/quotation`, Proforma Quotation Modal (`#quotation-modal`) with Send-to-Chat & Print/PDF export via `#action-quotation`, and `GET /api/inventory/alerts` surfacing low-stock alerts inside the Notification Bell dropdown.

## Completed Foundation
- [x] **C0:** Unified Royal Indigo + Cyan-Teal Light/Dark UI theme, SQLite `INTEGER PRIMARY KEY AUTOINCREMENT` fix, core CRUD/Settings/Analytics API alignment, responsive `1280x800` Inbox & Analytics layout fixes, and live Render deployment (`0c875de`).
- [x] **AI Engine Upgrade (Sub-Second Groq Routing, Async Intelligence & Smart Caching):**
  - *Files:* `backend/ai_provider.py`, `backend/ai_service.py`, `backend/sales_intelligence.py`, `backend/inventory_service.py`, `backend/models.py`, `backend/auto_migrate.py`, `backend/main.py`
  - *Done:* Replaced dead/slow models (`mixtral-8x7b-32768`, `gemini-1.5-flash`, `gemini-2.0-flash`, `gemini-2.5-flash`, `gemini-flash-latest`) with verified live models (`qwen/qwen3.8-27b` + `openai/gpt-oss-20b`/`120b` on Groq, `gemini-3.1-flash-lite-preview` + `gemini-flash-lite-latest` on Gemini Vision/Fallback), added provider & model cooldown caches, removed `time.sleep` delays and broken SDK retries, moved post-reply `SalesIntelligenceEngine` into a background thread with its own DB session, cached Inbox `generate_ai_insights`, upgraded V2/V3 prompts for strict Hinglish/English mirroring and 3-beat wholesale conversion, and updated Inventory Vision + LLM extraction defaults.
- [x] **Advanced GST Bill & Invoice Generator Studio:**
  - *Files:* `backend/billing_service.py`, `backend/models.py`, `backend/auto_migrate.py`, `backend/schemas.py`, `backend/main.py`, `frontend/billing.js`, `frontend/dashboard.html`, `frontend/style.css`, `frontend/script.js`
  - *Done:* Built full `invoices` & `invoice_items` DB persistence, Seller UPI/Bank/Invoice Prefix + editable per-bill Seller Company Header (`Set Default Company`), **8 interactive Print/PDF Invoice Design Templates** (`Classic`, `Indian GST Box`, `Teal Stripe`, `Royal Gold`, `Swiss Clean`, `Corporate Slate`, `Coral Retail`, `80mm Thermal Slip`), CGST+SGST/IGST/No-Tax & Indian Rupees Words, sequential numbering, optional idempotent live inventory deduction, sub-second AI Magic Bill Fill + 1-click Sample Data, Repeat-Buyer Auto-Fill (`/api/invoices/buyer-profiles` + clickable buyer names in Bills Register & Clone Last Items), and Inbox `Create GST Bill` + `Send to Chat` dispatch.

---

## Pending Small Chunks (Incomplete Features & Polish)

### Group 1: CRM & Tasks Core Fixes
- [x] **C1 — Sync Backend & UI Workflow Tasks (DB Persistence):**
  - *Problem:* `GET /api/workflow-tasks` returned `title`, `action_type`, `status: "Pending"`, while `frontend/script.js` read `t.description || t.task_type` and checked lowercase `'completed'`. Manual tasks were only stored in `localStorage`.
  - *Files:* `backend/main.py`, `frontend/script.js`
  - *Done:* Added `POST /api/workflow-tasks`, full `PUT /api/workflow-tasks/{id}`, and `DELETE /api/workflow-tasks/{id}`, fixed field/status normalization in `frontend/script.js`, and persisted manual + AI tasks to DB.

- [x] **C2 — Edit Customer / Deal Details & Assign Rep in Inbox Right Panel:**
  - *Problem:* Right panel fields (`Interested Product`, `Quantity`, `Budget`, `Stage`, `Assigned Agent`) were read-only labels without UI save controls.
  - *Files:* `backend/schemas.py`, `backend/main.py`, `frontend/dashboard.html`, `frontend/script.js`
  - *Done:* Added `stage`, `assigned_agent_id`, and `assigned_agent_name` to `CustomerUpdate`/`CustomerResponse`, unified `_serialize_customer_summary`, and added inline Edit Deal form + Assigned Rep dropdown in Inbox Right Panel.

- [ ] **C3 — Dynamic AI Analytics Insights (Remove Hardcoded Lists):**
  - *Problem:* `GET /api/analytics/ai-dashboard` in `backend/main.py` returns hardcoded strings for `most_common_objections`, `top_winning_reasons`, `highest_converting_channel`, and `top_product`.
  - *Files:* `backend/main.py`
  - *Done:* Compute `highest_converting_channel` and `top_product` from real DB `Conversation`/`Deal` rows, and aggregate real tags/objections from `Deal` insights (with safe fallback when empty).

---

### Group 2: Knowledge Base, Attachments & Auth Polish
- [ ] **C4 — Enable True PDF Parsing in Production (`pypdf`):**
  - *Problem:* `requirements.txt` does not include `pypdf`, so PDF catalog uploads on Render fall back to raw UTF-8 decode.
  - *Files:* `requirements.txt`
  - *Done:* Add `pypdf>=4.0.0` to `requirements.txt` and verify `/api/knowledge-base/upload` extracts PDF text cleanly.

- [ ] **C5 — Real File Attachments in Inbox Chat:**
  - *Problem:* Clicking `#chat-attach-btn` in `frontend/script.js` only inserts `[Attachment: filename]` text into the input box.
  - *Files:* `backend/main.py`, `frontend/script.js`
  - *Done:* Add `/api/uploads` (or base64/static upload endpoint) and render clickable file/image previews inside chat bubbles.

- [ ] **C6 — Real Password Reset Flow (`/forgot-password` + `reset-password.html`):**
  - *Problem:* `POST /forgot-password` only logs the request; no reset token or SMTP reset email is sent.
  - *Files:* `backend/models.py`, `backend/main.py`, `frontend/forgot-password.html`
  - *Done:* Generate timed reset token, send email via configured Gmail SMTP (`Settings`), and allow setting a new password via reset link/code.

---

### Group 3: Public Website Chat & Channel Integrations
- [ ] **C7 — Live Embeddable Website Chat Widget on `index.html`:**
  - *Problem:* `backend/integrations/website/router.py` has `/start_chat` and `/ws/{customer_id}`, but `index.html` has no live chat widget, `website/router.py` hardcodes `Company.first()`, and incoming customer WS messages do not trigger AI auto-reply.
  - *Files:* `backend/integrations/website/router.py`, `frontend/index.html`
  - *Done:* Support `company_id` in `/start_chat`, trigger `ai_service` reply on customer WS message, and add a floating live chat widget on `index.html`.

- [ ] **C8 — Email Polling Backoff on Invalid Credentials:**
  - *Problem:* `backend/integrations/email/service.py` retries invalid Gmail credentials every 15s forever, filling Render logs with `[AUTHENTICATIONFAILED]`.
  - *Files:* `backend/integrations/email/service.py`
  - *Done:* Pause/exponentially back off per-company IMAP polling after consecutive auth failures and store `last_error` status for UI display.

- [x] **C9 — WhatsApp Webhook UI Helper & Real Send Verification:**
  - *Problem:* Settings → Integrations asks for WhatsApp Phone ID / Token / Verify Token without showing the exact Render webhook callback URL to paste in Meta Developer Portal.
  - *Files:* `frontend/dashboard.html`, `frontend/script.js`, `backend/integrations/whatsapp/router.py`, `backend/integrations/whatsapp/service.py`
  - *Done:* Added copyable Webhook URL (`${origin}/integrations/whatsapp/webhook`), `POST /integrations/whatsapp/test` connection verifier against Meta Graph API, and fixed `ai_auto_send=False` draft guard in `whatsapp/service.py`.

- [x] **C10 — Instagram DM Integration:**
  - *Problem:* `backend/integrations/instagram/router.py` was a 4-line placeholder and Instagram sidebar item said `"Soon"`.
  - *Files:* `backend/integrations/instagram/router.py`, `backend/integrations/instagram/service.py`, `backend/models.py`, `backend/schemas.py`, `backend/auto_migrate.py`, `backend/main.py`, `frontend/dashboard.html`, `frontend/script.js`
  - *Done:* Implemented Meta Instagram Graph API webhook verification, incoming DM ingestion + AI draft/auto-send handling, outbound reply routing (`POST /messages` & `/approve`), `POST /integrations/instagram/test`, Settings UI, and activated Instagram channel filter in Inbox sidebar.

- [ ] **C11 — Facebook Messenger Integration (Webhook + Send):**
  - *Problem:* `backend/integrations/facebook/router.py` is a 4-line placeholder.
  - *Files:* `backend/integrations/facebook/router.py`, `backend/main.py`
  - *Done:* Implement Messenger webhook verification, incoming message sync, and outbound reply support.

---

### Group 4: Security & Enterprise Extras
- [ ] **C12 — Two-Factor Authentication (TOTP 2FA):**
  - *Problem:* Settings → Security shows a disabled `"Enable 2FA — Coming soon"` switch.
  - *Files:* `backend/models.py`, `backend/main.py`, `frontend/dashboard.html`, `frontend/script.js`
  - *Done:* Add TOTP secret setup (QR code) + OTP verification on `/login`.
