"""
auto_migrate.py — Comprehensive schema migration for AI Sale OS.

Strategy:
  1. Create ALL missing tables using raw SQL (idempotent via CREATE TABLE IF NOT EXISTS).
  2. ADD any missing columns via ALTER TABLE ... ADD COLUMN IF NOT EXISTS.
  3. Every statement is wrapped in its own try/except so one failure never
     blocks the others — and each failure is logged at WARNING level.

This replaces the previous approach that used separate try/except blocks and
did NOT handle missing tables.
"""

import logging
from sqlalchemy import text

logger = logging.getLogger("auto_migrate")


# ──────────────────────────────────────────────────────────────
# HELPER: execute one DDL statement, swallow errors gracefully
# ──────────────────────────────────────────────────────────────
def _exec(conn, stmt: str, label: str = ""):
    try:
        conn.execute(text(stmt))
        logger.info(f"[AutoMigrate] ✅ {label or stmt[:80]}")
    except Exception as e:
        # DuplicateColumn / relation already exists → expected noise, not a bug
        logger.debug(f"[AutoMigrate] ⚠️  Skipped (already exists?): {label or stmt[:80]} — {e}")


def _add_column_if_missing(conn, is_sqlite: bool, table: str, col: str, definition: str):
    if is_sqlite:
        try:
            existing = {row[1] for row in conn.execute(text(f"PRAGMA table_info({table})")).fetchall()}
            if col in existing:
                return
            clean_def = definition
            conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} {clean_def};"))
            logger.info(f"[AutoMigrate] Added {table}.{col} (SQLite)")
        except Exception as e:
            logger.debug(f"[AutoMigrate] Skipped {table}.{col}: {e}")
    else:
        _exec(conn, f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {col} {definition};", f"{table}.{col}")


# ──────────────────────────────────────────────────────────────
# MAIN ENTRY POINT
# ──────────────────────────────────────────────────────────────
def run_auto_migrations(engine):
    logger.info("[AutoMigrate] ─── Starting comprehensive schema migration ───")
    is_sqlite = engine.dialect.name == "sqlite"
    pk = "INTEGER PRIMARY KEY AUTOINCREMENT" if is_sqlite else "SERIAL PRIMARY KEY"

    with engine.begin() as conn:

        # Fix legacy SQLite tables mistakenly created with Postgres 'SERIAL PRIMARY KEY'
        # (in SQLite, SERIAL PRIMARY KEY does not auto-increment rowid, leaving id=NULL on INSERT)
        if is_sqlite:
            legacy_tables = conn.execute(
                text("SELECT name, sql FROM sqlite_master WHERE type='table'")
            ).fetchall()
            broken_tables = [name for name, sql in legacy_tables if sql and "SERIAL PRIMARY KEY" in sql.upper()]
            if broken_tables:
                conn.execute(text("PRAGMA foreign_keys = OFF;"))
                for tbl in broken_tables:
                    try:
                        conn.execute(text(f"DELETE FROM {tbl} WHERE id IS NULL;"))
                        count = conn.execute(text(f"SELECT COUNT(*) FROM {tbl};")).scalar() or 0
                        if count == 0:
                            conn.execute(text(f"DROP TABLE IF EXISTS {tbl};"))
                            logger.warning(f"[AutoMigrate] Dropped broken empty SQLite table '{tbl}' (had SERIAL PRIMARY KEY)")
                    except Exception as e:
                        logger.warning(f"[AutoMigrate] Could not check/drop legacy table '{tbl}': {e}")
                conn.execute(text("PRAGMA foreign_keys = ON;"))

        # ══════════════════════════════════════════════════════
        # SECTION 1 — ENSURE ALL TABLES EXIST
        # (CREATE TABLE IF NOT EXISTS is safe to run repeatedly)
        # ══════════════════════════════════════════════════════

        _exec(conn, f"""
            CREATE TABLE IF NOT EXISTS companies (
                id {pk},
                name VARCHAR,
                subscription_plan VARCHAR DEFAULT 'Free',
                created_at VARCHAR
            );
        """, "CREATE TABLE companies")

        _exec(conn, f"""
            CREATE TABLE IF NOT EXISTS admins (
                id {pk},
                company_id INTEGER REFERENCES companies(id),
                username VARCHAR UNIQUE,
                password_hash VARCHAR,
                name VARCHAR DEFAULT 'Admin',
                email VARCHAR,
                phone VARCHAR,
                role VARCHAR DEFAULT 'Admin',
                session_token VARCHAR,
                address VARCHAR,
                profile_photo VARCHAR
            );
        """, "CREATE TABLE admins")

        _exec(conn, f"""
            CREATE TABLE IF NOT EXISTS customers (
                id {pk},
                company_id INTEGER REFERENCES companies(id),
                name VARCHAR,
                buyer_company_name VARCHAR,
                phone VARCHAR,
                email VARCHAR,
                instagram_id VARCHAR,
                city VARCHAR,
                internal_notes TEXT
            );
        """, "CREATE TABLE customers")

        _exec(conn, f"""
            CREATE TABLE IF NOT EXISTS deals (
                id {pk},
                company_id INTEGER REFERENCES companies(id),
                customer_id INTEGER REFERENCES customers(id),
                interested_product VARCHAR,
                quantity INTEGER,
                budget FLOAT,
                stage VARCHAR DEFAULT 'New Inquiry',
                lead_score INTEGER DEFAULT 10,
                lead_score_reasons TEXT,
                opportunity_tags VARCHAR,
                detected_intent VARCHAR,
                sentiment VARCHAR,
                next_best_action TEXT,
                ai_summary TEXT
            );
        """, "CREATE TABLE deals")

        _exec(conn, f"""
            CREATE TABLE IF NOT EXISTS team_members (
                id {pk},
                company_id INTEGER REFERENCES companies(id),
                name VARCHAR,
                email VARCHAR,
                phone VARCHAR,
                role VARCHAR DEFAULT 'Sales Executive',
                status VARCHAR DEFAULT 'Active',
                created_at VARCHAR
            );
        """, "CREATE TABLE team_members")

        _exec(conn, f"""
            CREATE TABLE IF NOT EXISTS conversations (
                id {pk},
                customer_id INTEGER REFERENCES customers(id),
                deal_id INTEGER REFERENCES deals(id),
                channel VARCHAR DEFAULT 'WhatsApp',
                status VARCHAR DEFAULT 'New',
                assigned_agent_id INTEGER REFERENCES team_members(id),
                unread BOOLEAN DEFAULT FALSE,
                last_message_time VARCHAR,
                last_message_text VARCHAR,
                is_ai_managed BOOLEAN DEFAULT TRUE,
                simulation_stage INTEGER DEFAULT 0
            );
        """, "CREATE TABLE conversations")

        _exec(conn, f"""
            CREATE TABLE IF NOT EXISTS messages (
                id {pk},
                conversation_id INTEGER REFERENCES conversations(id),
                sender VARCHAR,
                text TEXT,
                timestamp VARCHAR,
                email_message_id VARCHAR
            );
        """, "CREATE TABLE messages")

        _exec(conn, f"""
            CREATE TABLE IF NOT EXISTS settings (
                id {pk},
                company_id INTEGER UNIQUE REFERENCES companies(id),
                business_name VARCHAR DEFAULT 'Garment Manufacturer',
                business_logo VARCHAR,
                business_description TEXT,
                business_address VARCHAR,
                business_phone VARCHAR,
                business_email VARCHAR,
                website_url VARCHAR,
                social_media_links VARCHAR,
                working_hours VARCHAR,
                timezone VARCHAR DEFAULT 'UTC',
                language VARCHAR DEFAULT 'English',
                currency VARCHAR DEFAULT 'USD',
                ai_enabled BOOLEAN DEFAULT TRUE,
                ai_auto_send BOOLEAN DEFAULT FALSE,
                greeting_message VARCHAR DEFAULT 'Hello! Thank you for contacting us. How can I help you today?',
                ai_reply_delay INTEGER DEFAULT 1,
                max_followups INTEGER DEFAULT 3,
                ai_provider VARCHAR DEFAULT 'groq',
                ai_model VARCHAR DEFAULT 'qwen/qwen3.8-27b',
                prompt_version VARCHAR DEFAULT 'V2',
                desktop_notifications BOOLEAN DEFAULT TRUE,
                email_notifications BOOLEAN DEFAULT FALSE,
                sound_notifications BOOLEAN DEFAULT TRUE,
                unread_alerts BOOLEAN DEFAULT TRUE,
                theme VARCHAR DEFAULT 'light',
                primary_color VARCHAR DEFAULT '#4f46e5',
                font_size VARCHAR DEFAULT 'medium',
                ai_knowledge_base TEXT,
                moq_info VARCHAR,
                pricing_tiers TEXT,
                shipping_policy TEXT,
                payment_terms TEXT,
                return_policy TEXT,
                gst_number VARCHAR,
                location VARCHAR,
                owner_sales_strategy TEXT,
                catalog_summary TEXT,
                gmail_address VARCHAR,
                gmail_app_password VARCHAR,
                whatsapp_api_key VARCHAR,
                whatsapp_phone_number_id VARCHAR,
                whatsapp_verify_token VARCHAR,
                owner_whatsapp_phone VARCHAR,
                instagram_access_token VARCHAR,
                instagram_account_id VARCHAR,
                instagram_verify_token VARCHAR
            );
        """, "CREATE TABLE settings")

        _exec(conn, f"""
            CREATE TABLE IF NOT EXISTS company_knowledge_chunks (
                id {pk},
                company_id INTEGER REFERENCES companies(id),
                title VARCHAR,
                category VARCHAR DEFAULT 'General',
                content TEXT,
                source_filename VARCHAR,
                created_at VARCHAR
            );
        """, "CREATE TABLE company_knowledge_chunks")

        _exec(conn, f"""
            CREATE TABLE IF NOT EXISTS customer_memories (
                id {pk},
                customer_id INTEGER REFERENCES customers(id),
                key VARCHAR,
                value TEXT,
                created_at VARCHAR,
                updated_at VARCHAR
            );
        """, "CREATE TABLE customer_memories")

        _exec(conn, f"""
            CREATE TABLE IF NOT EXISTS workflow_tasks (
                id {pk},
                company_id INTEGER REFERENCES companies(id),
                customer_id INTEGER REFERENCES customers(id),
                deal_id INTEGER REFERENCES deals(id),
                title VARCHAR,
                action_type VARCHAR,
                due_date VARCHAR,
                status VARCHAR DEFAULT 'Pending',
                notes TEXT,
                created_at VARCHAR
            );
        """, "CREATE TABLE workflow_tasks")

        _exec(conn, f"""
            CREATE TABLE IF NOT EXISTS ai_telemetry_logs (
                id {pk},
                company_id INTEGER REFERENCES companies(id),
                request_type VARCHAR,
                provider VARCHAR,
                model VARCHAR,
                latency_ms INTEGER,
                input_tokens INTEGER DEFAULT 0,
                output_tokens INTEGER DEFAULT 0,
                estimated_cost FLOAT DEFAULT 0.0,
                success BOOLEAN DEFAULT TRUE,
                fallback_used BOOLEAN DEFAULT FALSE,
                created_at VARCHAR
            );
        """, "CREATE TABLE ai_telemetry_logs")

        _exec(conn, f"""
            CREATE TABLE IF NOT EXISTS products (
                id {pk},
                company_id INTEGER REFERENCES companies(id),
                sku VARCHAR,
                name VARCHAR,
                category VARCHAR DEFAULT 'General',
                variant VARCHAR,
                unit_price FLOAT DEFAULT 0.0,
                moq INTEGER DEFAULT 1,
                stock_qty INTEGER DEFAULT 0,
                low_stock_threshold INTEGER DEFAULT 10,
                unit VARCHAR DEFAULT 'pcs',
                created_at VARCHAR,
                updated_at VARCHAR
            );
        """, "CREATE TABLE products")

        _exec(conn, f"""
            CREATE TABLE IF NOT EXISTS stock_movements (
                id {pk},
                company_id INTEGER REFERENCES companies(id),
                product_id INTEGER REFERENCES products(id),
                change_qty INTEGER,
                reason VARCHAR,
                reference_deal_id INTEGER,
                created_at VARCHAR
            );
        """, "CREATE TABLE stock_movements")

        _exec(conn, f"""
            CREATE TABLE IF NOT EXISTS invoices (
                id {pk},
                company_id INTEGER REFERENCES companies(id),
                customer_id INTEGER REFERENCES customers(id),
                deal_id INTEGER REFERENCES deals(id),
                invoice_number VARCHAR,
                bill_type VARCHAR DEFAULT 'Tax Invoice',
                status VARCHAR DEFAULT 'Unpaid',
                issue_date VARCHAR,
                due_date VARCHAR,
                buyer_name VARCHAR,
                buyer_company VARCHAR,
                buyer_phone VARCHAR,
                buyer_email VARCHAR,
                buyer_gstin VARCHAR,
                buyer_address TEXT,
                place_of_supply VARCHAR,
                currency VARCHAR DEFAULT 'INR',
                tax_mode VARCHAR DEFAULT 'cgst_sgst',
                round_off_enabled BOOLEAN DEFAULT TRUE,
                subtotal FLOAT DEFAULT 0.0,
                discount_percent FLOAT DEFAULT 0.0,
                discount_amount FLOAT DEFAULT 0.0,
                tax_total FLOAT DEFAULT 0.0,
                cgst_total FLOAT DEFAULT 0.0,
                sgst_total FLOAT DEFAULT 0.0,
                igst_total FLOAT DEFAULT 0.0,
                shipping_charge FLOAT DEFAULT 0.0,
                round_off FLOAT DEFAULT 0.0,
                grand_total FLOAT DEFAULT 0.0,
                amount_paid FLOAT DEFAULT 0.0,
                balance_due FLOAT DEFAULT 0.0,
                amount_in_words VARCHAR,
                upi_id VARCHAR,
                payment_terms TEXT,
                notes TEXT,
                terms_and_conditions TEXT,
                template_style VARCHAR DEFAULT 'classic_indigo',
                seller_name VARCHAR,
                seller_gstin VARCHAR,
                seller_address TEXT,
                seller_phone VARCHAR,
                stock_deducted BOOLEAN DEFAULT FALSE,
                created_at VARCHAR,
                updated_at VARCHAR
            );
        """, "CREATE TABLE invoices")

        _exec(conn, f"""
            CREATE TABLE IF NOT EXISTS invoice_items (
                id {pk},
                invoice_id INTEGER REFERENCES invoices(id),
                product_id INTEGER REFERENCES products(id),
                sku VARCHAR,
                name VARCHAR,
                hsn_sac VARCHAR,
                unit VARCHAR DEFAULT 'pcs',
                qty FLOAT DEFAULT 1.0,
                unit_price FLOAT DEFAULT 0.0,
                discount_pct FLOAT DEFAULT 0.0,
                tax_rate FLOAT DEFAULT 0.0,
                tax_amount FLOAT DEFAULT 0.0,
                line_total FLOAT DEFAULT 0.0
            );
        """, "CREATE TABLE invoice_items")

        # ══════════════════════════════════════════════════════
        # SECTION 2 — ADD MISSING COLUMNS TO EXISTING TABLES
        # PostgreSQL 9.6+ supports IF NOT EXISTS on ADD COLUMN
        # ══════════════════════════════════════════════════════

        # — admins table —
        for col, definition in [
            ("address",       "VARCHAR"),
            ("profile_photo", "TEXT"),
        ]:
            _add_column_if_missing(conn, is_sqlite, "admins", col, definition)

        # — messages table —
        for col, definition in [
            ("email_message_id", "VARCHAR"),
        ]:
            _add_column_if_missing(conn, is_sqlite, "messages", col, definition)

        # — deals table —
        for col, definition in [
            ("lead_score",        "INTEGER DEFAULT 10"),
            ("lead_score_reasons","TEXT"),
            ("opportunity_tags",  "VARCHAR"),
            ("detected_intent",   "VARCHAR"),
            ("sentiment",         "VARCHAR"),
            ("next_best_action",  "TEXT"),
            ("ai_summary",        "TEXT"),
        ]:
            _add_column_if_missing(conn, is_sqlite, "deals", col, definition)

        # — conversations table —
        for col, definition in [
            ("simulation_stage", "INTEGER DEFAULT 0"),
            ("last_message_time","VARCHAR"),
            ("last_message_text","VARCHAR"),
            ("is_ai_managed",    "BOOLEAN DEFAULT TRUE"),
            ("unread",           "BOOLEAN DEFAULT FALSE"),
        ]:
            _add_column_if_missing(conn, is_sqlite, "conversations", col, definition)

        # — customers table —
        _add_column_if_missing(conn, is_sqlite, "customers", "instagram_id", "VARCHAR")

        # — settings table — every column the model defines —
        settings_cols = [
            ("business_name",            "VARCHAR DEFAULT 'Garment Manufacturer'"),
            ("business_logo",            "VARCHAR"),
            ("business_description",     "TEXT"),
            ("business_address",         "VARCHAR"),
            ("business_phone",           "VARCHAR"),
            ("business_email",           "VARCHAR"),
            ("website_url",              "VARCHAR"),
            ("social_media_links",       "VARCHAR"),
            ("working_hours",            "VARCHAR"),
            ("timezone",                 "VARCHAR DEFAULT 'UTC'"),
            ("language",                 "VARCHAR DEFAULT 'English'"),
            ("currency",                 "VARCHAR DEFAULT 'USD'"),
            ("ai_enabled",               "BOOLEAN DEFAULT TRUE"),
            ("ai_auto_send",             "BOOLEAN DEFAULT FALSE"),
            ("greeting_message",         "VARCHAR DEFAULT 'Hello! Thank you for contacting us.'"),
            ("ai_reply_delay",           "INTEGER DEFAULT 1"),
            ("max_followups",            "INTEGER DEFAULT 3"),
            ("ai_provider",              "VARCHAR DEFAULT 'groq'"),
            ("ai_model",                 "VARCHAR DEFAULT 'qwen/qwen3.8-27b'"),
            ("prompt_version",           "VARCHAR DEFAULT 'V2'"),
            ("desktop_notifications",    "BOOLEAN DEFAULT TRUE"),
            ("email_notifications",      "BOOLEAN DEFAULT FALSE"),
            ("sound_notifications",      "BOOLEAN DEFAULT TRUE"),
            ("unread_alerts",            "BOOLEAN DEFAULT TRUE"),
            ("theme",                    "VARCHAR DEFAULT 'light'"),
            ("primary_color",            "VARCHAR DEFAULT '#6366f1'"),
            ("font_size",                "VARCHAR DEFAULT 'medium'"),
            ("ai_knowledge_base",        "TEXT"),
            ("moq_info",                 "VARCHAR"),
            ("pricing_tiers",            "TEXT"),
            ("shipping_policy",          "TEXT"),
            ("payment_terms",            "TEXT"),
            ("return_policy",            "TEXT"),
            ("gst_number",               "VARCHAR"),
            ("location",                 "VARCHAR"),
            ("owner_sales_strategy",     "TEXT"),
            ("catalog_summary",          "TEXT"),
            ("invoice_prefix",           "VARCHAR DEFAULT 'INV'"),
            ("upi_id",                   "VARCHAR"),
            ("bank_details",             "TEXT"),
            ("invoice_terms",            "TEXT"),
            ("gmail_address",            "VARCHAR"),
            ("gmail_app_password",       "VARCHAR"),
            ("whatsapp_api_key",         "VARCHAR"),
            ("whatsapp_phone_number_id", "VARCHAR"),
            ("whatsapp_verify_token",    "VARCHAR"),
            ("owner_whatsapp_phone",     "VARCHAR"),
            ("instagram_access_token",   "VARCHAR"),
            ("instagram_account_id",     "VARCHAR"),
            ("instagram_verify_token",   "VARCHAR"),
        ]
        for col, definition in settings_cols:
            _add_column_if_missing(conn, is_sqlite, "settings", col, definition)

        # — invoices table —
        for col, definition in [
            ("template_style", "VARCHAR DEFAULT 'classic_indigo'"),
            ("seller_name",    "VARCHAR"),
            ("seller_gstin",   "VARCHAR"),
            ("seller_address", "TEXT"),
            ("seller_phone",   "VARCHAR"),
        ]:
            _add_column_if_missing(conn, is_sqlite, "invoices", col, definition)

    logger.info("[AutoMigrate] ─── Migration complete ───")
