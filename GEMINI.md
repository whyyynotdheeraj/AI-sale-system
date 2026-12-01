# AI Sale OS — Workspace Guide (Token-Saver Context)

> **Rule for all future sessions / accounts:** Do **NOT** re-scan the entire repository or read whole files (`main.py` is ~1,270 lines, `script.js` is ~3,140 lines, `style.css` is ~2,700 lines).
> 1. Read `TASKS.md` (small ~120-line task tracker) to see exact `[ ]` pending chunks.
> 2. Use `Select-String` / `rg -n` to locate target functions, then `read_file` ONLY the relevant ~60–150 lines.
> 3. Work on **1 small chunk per prompt**, verify with targeted checks, then mark `[x]` in `TASKS.md`.

## Stack & Deployment
- **Backend:** FastAPI + SQLAlchemy (`backend/main.py`, `models.py`, `schemas.py`, `auto_migrate.py`, `database.py`)
- **AI Engine:** `backend/ai_provider.py`, `ai_service.py`, `ai_brain.py`, `ai_memory.py`, `ai_tools.py`, `ai_telemetry.py`, `sales_intelligence.py`, `file_ingestion.py`
- **Channels:** `backend/integrations/{website,email,whatsapp,instagram,facebook}/`
- **Frontend:** Vanilla HTML/CSS/JS (`frontend/dashboard.html`, `script.js`, `style.css`, `index.html`, `login.html`, `signup.html`, `forgot-password.html`)
- **Database:** Local SQLite (`ai_sales_os.db`), Production Neon PostgreSQL via `DATABASE_URL`
- **Live Hosting:** Render (`https://ai-sale-system.onrender.com`, auto-deploys from GitHub `whyyynotdheeraj/AI-sale-system` `main` branch via `render.yaml`)

## Quick Verification Commands
- Python syntax: `python -m py_compile backend/main.py backend/models.py backend/schemas.py backend/auto_migrate.py`
- JS syntax: `node --check frontend/script.js`
- Local server: `python -m uvicorn backend.main:app --port 8000`
- Remember: bump `?v=...` cache-busters in `frontend/dashboard.html` when changing `style.css` or `script.js`.
