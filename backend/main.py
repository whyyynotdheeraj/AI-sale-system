import os
import json
from dotenv import load_dotenv

load_dotenv()
import datetime
import hashlib
import secrets
import bcrypt
from fastapi import FastAPI, Depends, HTTPException, Request, Response, WebSocket, WebSocketDisconnect, UploadFile, File
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session
from typing import List, Optional
import logging

logging.basicConfig(level=logging.INFO, format="%(levelname)s:     %(message)s")
logger = logging.getLogger("auth")

from .database import engine, Base, get_db
from . import models, schemas
from .ws_manager import manager

# Import Integrations
from .integrations.email.service import email_service
from .integrations.website.router import router as website_router
from .integrations.email.router import router as email_router
from .integrations.whatsapp.router import router as whatsapp_router
from .integrations.instagram.router import router as instagram_router
from .integrations.facebook.router import router as facebook_router

# Initialize database tables
Base.metadata.create_all(bind=engine)

app = FastAPI(title="AI Sale OS API")

# Mount integrations
app.include_router(website_router)
app.include_router(email_router)
app.include_router(whatsapp_router)
app.include_router(instagram_router)
app.include_router(facebook_router)

@app.websocket("/ws/dashboard")
async def dashboard_websocket(websocket: WebSocket, token: str = None, db: Session = Depends(get_db)):
    await manager.connect_admin(websocket)
    try:
        while True:
            data = await websocket.receive_text()
            import json
            import datetime
            payload = json.loads(data)
            
            if payload.get("type") == "reply":
                conversation_id = payload.get("conversation_id")
                customer_id = payload.get("customer_id")
                text = payload.get("text")
                
                conversation = db.query(models.Conversation).filter(models.Conversation.id == conversation_id).first()
                if conversation and text:
                    conversation.status = "Replied"
                    conversation.last_message_text = text
                    conversation.last_message_time = datetime.datetime.utcnow().isoformat() + "Z"
                    
                    new_msg = models.Message(
                        conversation_id=conversation.id,
                        sender="human",
                        text=text,
                        timestamp=conversation.last_message_time
                    )
                    db.add(new_msg)
                    db.commit()
                    db.refresh(new_msg)
                    
                    msg_obj = {
                        "id": new_msg.id,
                        "sender": new_msg.sender,
                        "text": new_msg.text,
                        "timestamp": new_msg.timestamp
                    }
                    
                    await manager.broadcast_to_admins({
                        "type": "new_message",
                        "conversation_id": conversation.id,
                        "customer_id": customer_id,
                        "message": msg_obj
                    })
                    
                    await manager.send_to_customer(customer_id, {
                        "type": "new_message",
                        "message": msg_obj
                    })
    except WebSocketDisconnect:
        manager.disconnect_admin(websocket)

# ── Auth Helpers ──────────────────────────────────────────────

def hash_password(pw: str) -> str:
    salt = bcrypt.gensalt()
    return bcrypt.hashpw(pw.encode('utf-8'), salt).decode('utf-8')

def verify_password(pw: str, pw_hash: str) -> bool:
    try:
        logger.info(f"Auth: Verifying password against hash length {len(pw_hash)}")
        if len(pw_hash) == 64 and not pw_hash.startswith("$2b$"):
            logger.info("Auth: Using legacy SHA256 verification")
            result = hashlib.sha256(pw.encode("utf-8")).hexdigest() == pw_hash
            logger.info(f"Auth: Verification result: {result}")
            return result
        logger.info("Auth: Using bcrypt verification")
        result = bcrypt.checkpw(pw.encode('utf-8'), pw_hash.encode('utf-8'))
        logger.info(f"Auth: Verification result: {result}")
        return result
    except Exception as e:
        logger.error(f"Auth: Exception during password verification: {e}")
        return False

def get_current_admin(request: Request, db: Session = Depends(get_db)):
    token = request.cookies.get("session_token")
    if not token:
        raise HTTPException(status_code=401, detail="Not authenticated")
    admin = db.query(models.Admin).filter(models.Admin.session_token == token).first()
    if not admin:
        raise HTTPException(status_code=401, detail="Invalid or expired session")
    return admin

# ── Lead Scoring Helpers ─────────────────────────────────────

def calculate_lead_status(deal, customer) -> str:
    fields = [customer.name, customer.buyer_company_name, deal.interested_product, deal.quantity, deal.budget, customer.city]
    completed_count = sum(1 for f in fields if f is not None and f != "" and f != 0)
    
    budget = deal.budget or 0.0
    quantity = deal.quantity or 0

    if budget >= 10000.0 or (budget >= 5000.0 and quantity >= 50):
        return "Hot"
    elif budget >= 2000.0 or quantity >= 10 or completed_count >= 4:
        return "Warm"
    else:
        return "Cold"

def calculate_lead_score(deal, customer) -> int:
    fields = [customer.name, customer.buyer_company_name, customer.phone, customer.email, customer.city, deal.interested_product, deal.quantity, deal.budget]
    score = sum(10 for f in fields if f is not None and f != "" and f != 0)
    
    status = calculate_lead_status(deal, customer)
    if status == "Hot":
        score += 20
    elif status == "Warm":
        score += 10
        
    return min(score, 100)

from sqlalchemy import text

# Seed database function
# NOTE: Schema migrations (ALTER TABLE, CREATE TABLE) are handled by auto_migrate.py
# which runs before this function and uses IF NOT EXISTS for idempotency.
def seed_database(db: Session):
        
    if db.query(models.Company).count() == 0:
        logger.warning("DATABASE SEEDING: Database is empty. Creating default admin account. This usually means the database was just wiped.")
        company = models.Company(name="GarmentX Manufacturing")
        db.add(company)
        db.commit()
        db.refresh(company)

        admin = models.Admin(
            company_id=company.id,
            username="admin",
            password_hash=hash_password("admin123"),
            name="Sarah Connor",
            email="sarah@garmentx.com",
            phone="+1 (555) 000-0001",
            role="Admin"
        )
        db.add(admin)

        settings = models.Settings(
            company_id=company.id,
            business_name="GarmentX Manufacturing",
            business_description="We manufacture premium ethnic and western wear for B2B wholesale.",
            timezone="IST",
            currency="INR"
        )
        db.add(settings)

        tm1 = models.TeamMember(company_id=company.id, name="Marcus Reid", email="marcus@garmentx.com", role="Manager")
        tm2 = models.TeamMember(company_id=company.id, name="Elena Voss", email="elena@garmentx.com", role="Sales Executive")
        db.add_all([tm1, tm2])
        db.commit()

        # Seed Customers and Deals
        c1 = models.Customer(company_id=company.id, name="Jane Cooper", buyer_company_name="Acme Boutique", email="jane@acme.com", city="Mumbai")
        db.add(c1)
        db.commit()

        d1 = models.Deal(
            company_id=company.id,
            customer_id=c1.id,
            interested_product="Kurti Catalog A (500 pcs)",
            quantity=500,
            budget=250000.0,
            stage="Quotation Sent",
            lead_score=85
        )
        db.add(d1)
        db.commit()

        conv1 = models.Conversation(
            customer_id=c1.id,
            deal_id=d1.id,
            channel="WhatsApp",
            status="Open",
            unread=False,
            last_message_text="Can you send the invoice?",
            last_message_time=datetime.datetime.utcnow().isoformat() + "Z"
        )
        db.add(conv1)
        db.commit()

        m1 = models.Message(conversation_id=conv1.id, sender="customer", text="Hi, interested in Kurti Catalog A", timestamp=datetime.datetime.utcnow().isoformat() + "Z")
        m2 = models.Message(conversation_id=conv1.id, sender="ai", text="Hello Jane! What is your MOQ requirement?", timestamp=datetime.datetime.utcnow().isoformat() + "Z")
        m3 = models.Message(conversation_id=conv1.id, sender="customer", text="500 pcs. Can you send the invoice?", timestamp=datetime.datetime.utcnow().isoformat() + "Z")
        db.add_all([m1, m2, m3])
        db.commit()

@app.on_event("startup")
def on_startup():
    from .auto_migrate import run_auto_migrations
    run_auto_migrations(engine)
    db = next(get_db())
    seed_database(db)
    email_service.start()

# ── Endpoints ──────────────────────────────────────────────

@app.post("/login")
def login(req: schemas.LoginRequest, response: Response, db: Session = Depends(get_db)):
    logger.info(f"Auth: Login attempt for username: '{req.username}'")
    admin = db.query(models.Admin).filter(models.Admin.username == req.username).first()
    
    if not admin:
        logger.warning(f"Auth: Login failed - User '{req.username}' not found in database")
        raise HTTPException(status_code=401, detail="Invalid username or password")
        
    if not verify_password(req.password, admin.password_hash):
        logger.warning(f"Auth: Login failed - Invalid password for user '{req.username}'")
        raise HTTPException(status_code=401, detail="Invalid username or password")
    
    logger.info(f"Auth: Login successful for user '{req.username}' (ID: {admin.id})")
    
    token = secrets.token_hex(32)
    admin.session_token = token
    db.commit()
    
    response.set_cookie(key="session_token", value=token, httponly=True, samesite="lax")
    return {"status": "success", "admin": {"name": admin.name, "role": admin.role}}

@app.post("/signup")
def signup(req: schemas.SignupRequest, response: Response, db: Session = Depends(get_db)):
    logger.info(f"Auth: Registration attempt for username: '{req.username}'")
    existing_admin = db.query(models.Admin).filter(models.Admin.username == req.username).first()
    if existing_admin:
        logger.warning(f"Auth: Registration failed - Username '{req.username}' already registered")
        raise HTTPException(status_code=400, detail="Username already registered")
        
    logger.info(f"Auth: Creating new company and admin for '{req.username}'")
    company = models.Company(
        name=req.company_name,
        created_at=datetime.datetime.utcnow().isoformat() + "Z"
    )
    db.add(company)
    db.commit()
    db.refresh(company)
    
    token = secrets.token_hex(32)
    admin = models.Admin(
        company_id=company.id,
        username=req.username,
        password_hash=hash_password(req.password),
        name=req.name,
        email=req.email,
        role="Admin",
        session_token=token
    )
    db.add(admin)
    
    settings = models.Settings(
        company_id=company.id,
        business_name=req.company_name,
        business_description=f"We manufacture premium products for B2B wholesale.",
        timezone="IST",
        currency="INR"
    )
    db.add(settings)
    db.commit()
    
    response.set_cookie(key="session_token", value=token, httponly=True, samesite="lax")
    return {"status": "success", "admin": {"name": admin.name, "role": admin.role}}

@app.post("/logout")
def logout(request: Request, response: Response, db: Session = Depends(get_db)):
    token = request.cookies.get("session_token")
    if token:
        admin = db.query(models.Admin).filter(models.Admin.session_token == token).first()
        if admin:
            admin.session_token = None
            db.commit()
    response.delete_cookie("session_token")
    return {"status": "success"}

@app.post("/forgot-password")
def forgot_password(req: schemas.ForgotPasswordRequest, db: Session = Depends(get_db)):
    admin = db.query(models.Admin).filter(models.Admin.email == req.email).first()
    if admin:
        logger.info(f"Auth: Password reset requested for '{admin.username}' ({req.email})")
    return {"status": "success", "message": "If an account matches that email, password reset instructions have been sent."}

@app.get("/admin/profile")
def get_profile(admin = Depends(get_current_admin), db: Session = Depends(get_db)):
    company = db.query(models.Company).filter(models.Company.id == admin.company_id).first()
    return {
        "id": admin.id,
        "username": admin.username,
        "name": admin.name,
        "email": admin.email,
        "phone": admin.phone,
        "role": admin.role,
        "company_name": company.name if company else None,
        "business_address": admin.address,
        "profile_photo": admin.profile_photo,
    }

@app.put("/admin/profile")
def update_profile(update: schemas.AdminUpdate, admin = Depends(get_current_admin), db: Session = Depends(get_db)):
    if update.username is not None and update.username.strip() and update.username != admin.username:
        existing = db.query(models.Admin).filter(models.Admin.username == update.username.strip()).first()
        if existing:
            raise HTTPException(status_code=400, detail="Username already taken")
        admin.username = update.username.strip()
    if update.name is not None:
        admin.name = update.name
    if update.email is not None:
        admin.email = update.email
    if update.phone is not None:
        admin.phone = update.phone
    if update.business_address is not None:
        admin.address = update.business_address
    if update.profile_photo is not None:
        admin.profile_photo = update.profile_photo
    if update.password:
        admin.password_hash = hash_password(update.password)
    if update.company_name is not None:
        company = db.query(models.Company).filter(models.Company.id == admin.company_id).first()
        if company:
            company.name = update.company_name
    db.commit()
    db.refresh(admin)
    return get_profile(admin=admin, db=db)

@app.post("/admin/logout-all")
def logout_all_devices(response: Response, admin = Depends(get_current_admin), db: Session = Depends(get_db)):
    db.query(models.Admin).filter(models.Admin.company_id == admin.company_id).update(
        {models.Admin.session_token: None}, synchronize_session=False
    )
    db.commit()
    response.delete_cookie("session_token")
    return {"status": "success"}

@app.get("/settings", response_model=schemas.SettingsResponse)
def get_settings(admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
    if not settings:
        settings = models.Settings(company_id=admin.company_id)
        db.add(settings)
        db.commit()
        db.refresh(settings)
    return settings

@app.put("/settings", response_model=schemas.SettingsResponse)
def update_settings(update: schemas.SettingsUpdate, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
    if not settings:
        settings = models.Settings(company_id=admin.company_id)
        db.add(settings)
        db.commit()
        db.refresh(settings)
    for key, value in update.model_dump(exclude_unset=True).items():
        if key in ("gmail_app_password", "whatsapp_api_key", "instagram_access_token") and value == "********":
            continue
        setattr(settings, key, value)
    db.commit()
    db.refresh(settings)
    return settings

@app.get("/api/branding")
def get_branding(request: Request, db: Session = Depends(get_db)):
    # Try to get branding for logged-in user's company, fallback to first
    token = request.cookies.get("session_token")
    settings = None
    if token:
        admin = db.query(models.Admin).filter(models.Admin.session_token == token).first()
        if admin:
            settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
    if not settings:
        settings = db.query(models.Settings).first()
    if settings:
        return {
            "company_name": settings.business_name,
            "business_logo": settings.business_logo
        }
    return {"company_name": "AI Sale OS", "business_logo": None}

@app.post("/integrations/email/fetch")
def trigger_email_fetch(admin=Depends(get_current_admin)):
    from .integrations.email.service import email_service
    result = email_service.fetch_now(admin.company_id)
    return result

@app.get("/integrations/email/status")
def get_email_status(admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    from .integrations.email.service import email_service
    status = email_service.get_status()
    settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
    status["gmail_configured"] = bool(settings and settings.gmail_address and settings.gmail_app_password)
    status["gmail_address"] = settings.gmail_address if settings else None
    return status

@app.get("/team-members", response_model=List[schemas.TeamMemberResponse])
def get_team_members(admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    return db.query(models.TeamMember).filter(models.TeamMember.company_id == admin.company_id).all()

@app.post("/team-members", response_model=schemas.TeamMemberResponse)
def create_team_member(member: schemas.TeamMemberCreate, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    new_member = models.TeamMember(
        company_id=admin.company_id,
        **member.model_dump(),
        created_at=datetime.datetime.now().isoformat(),
    )
    db.add(new_member)
    db.commit()
    db.refresh(new_member)
    return new_member

@app.put("/team-members/{member_id}", response_model=schemas.TeamMemberResponse)
def update_team_member(member_id: int, update: schemas.TeamMemberUpdate, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    member = db.query(models.TeamMember).filter(
        models.TeamMember.id == member_id,
        models.TeamMember.company_id == admin.company_id
    ).first()
    if not member:
        raise HTTPException(status_code=404, detail="Team member not found")
    for key, value in update.model_dump(exclude_unset=True).items():
        setattr(member, key, value)
    db.commit()
    db.refresh(member)
    return member

@app.delete("/team-members/{member_id}")
def delete_team_member(member_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    member = db.query(models.TeamMember).filter(
        models.TeamMember.id == member_id,
        models.TeamMember.company_id == admin.company_id
    ).first()
    if not member:
        raise HTTPException(status_code=404, detail="Team member not found")
    db.delete(member)
    db.commit()
    return {"status": "success"}

def _serialize_customer_summary(c: models.Customer, deal, conv) -> dict:
    return {
        "id": c.id,
        "company_id": c.company_id,
        "name": c.name,
        "buyer_company_name": c.buyer_company_name,
        "phone": c.phone,
        "email": c.email,
        "city": c.city,
        "internal_notes": c.internal_notes,
        "interested_product": deal.interested_product if deal else None,
        "quantity": deal.quantity if deal else None,
        "budget": deal.budget if deal else None,
        "stage": (deal.stage if deal and deal.stage else "New Inquiry"),
        "lead_status": calculate_lead_status(deal, c) if deal else "Cold",
        "lead_score": deal.lead_score if deal else 10,
        "ai_summary": deal.ai_summary if deal else None,
        "channel": conv.channel if conv else "Website",
        "status": conv.status if conv else "New",
        "unread": conv.unread if conv else False,
        "last_message_time": conv.last_message_time if conv else "",
        "last_message_text": conv.last_message_text if conv else None,
        "is_ai_managed": conv.is_ai_managed if conv else True,
        "simulation_stage": conv.simulation_stage if conv else 0,
        "assigned_agent_id": conv.assigned_agent_id if conv else None,
        "assigned_agent_name": (conv.assigned_agent.name if conv and conv.assigned_agent else None),
    }

@app.get("/customers", response_model=List[schemas.CustomerResponse])
def get_customers(admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    customers_list = db.query(models.Customer).filter(
        models.Customer.company_id == admin.company_id
    ).all()
    res = []
    for c in customers_list:
        conv = db.query(models.Conversation).filter(
            models.Conversation.customer_id == c.id
        ).order_by(models.Conversation.id.desc()).first()
        deal = db.query(models.Deal).filter(
            models.Deal.customer_id == c.id
        ).order_by(models.Deal.id.desc()).first()
        res.append(_serialize_customer_summary(c, deal, conv))

    res.sort(key=lambda x: x["last_message_time"] or "", reverse=True)
    return res

@app.get("/customers/{customer_id}", response_model=schemas.CustomerResponse)
def get_customer(customer_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    c = db.query(models.Customer).filter(
        models.Customer.id == customer_id,
        models.Customer.company_id == admin.company_id
    ).first()
    if not c:
        raise HTTPException(status_code=404, detail="Customer not found")

    conv = db.query(models.Conversation).filter(
        models.Conversation.customer_id == c.id
    ).order_by(models.Conversation.id.desc()).first()
    deal = db.query(models.Deal).filter(
        models.Deal.customer_id == c.id
    ).order_by(models.Deal.id.desc()).first()

    return _serialize_customer_summary(c, deal, conv)

@app.post("/customers", response_model=schemas.CustomerResponse)
def create_customer(cust_in: schemas.CustomerCreate, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    c = models.Customer(
        company_id=admin.company_id,
        name=cust_in.name,
        buyer_company_name=cust_in.buyer_company_name,
        phone=cust_in.phone,
        email=cust_in.email,
        city=cust_in.city,
        internal_notes=cust_in.internal_notes
    )
    db.add(c)
    db.commit()
    db.refresh(c)

    deal = models.Deal(
        company_id=admin.company_id,
        customer_id=c.id,
        interested_product=cust_in.interested_product,
        quantity=cust_in.quantity,
        budget=cust_in.budget,
        stage="New Inquiry"
    )
    deal.lead_score = calculate_lead_score(deal, c)
    db.add(deal)
    db.commit()
    db.refresh(deal)

    now_iso = datetime.datetime.utcnow().isoformat() + "Z"
    conv = models.Conversation(
        customer_id=c.id,
        deal_id=deal.id,
        channel=cust_in.channel or "Website",
        status="New",
        unread=False,
        is_ai_managed=True,
        last_message_time=now_iso,
        last_message_text="Lead created"
    )
    db.add(conv)
    db.commit()
    return get_customer(c.id, admin=admin, db=db)

@app.put("/customers/{customer_id}", response_model=schemas.CustomerResponse)
def update_customer(customer_id: int, update_data: schemas.CustomerUpdate, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    c = db.query(models.Customer).filter(
        models.Customer.id == customer_id,
        models.Customer.company_id == admin.company_id
    ).first()
    if not c:
        raise HTTPException(status_code=404, detail="Customer not found")
    
    if update_data.name is not None: c.name = update_data.name
    if update_data.buyer_company_name is not None: c.buyer_company_name = update_data.buyer_company_name
    if update_data.phone is not None: c.phone = update_data.phone
    if update_data.email is not None: c.email = update_data.email
    if update_data.city is not None: c.city = update_data.city
    if update_data.internal_notes is not None: c.internal_notes = update_data.internal_notes

    deal = db.query(models.Deal).filter(models.Deal.customer_id == c.id).order_by(models.Deal.id.desc()).first()
    if not deal and any(v is not None for v in (update_data.interested_product, update_data.quantity, update_data.budget, update_data.stage, update_data.ai_summary)):
        deal = models.Deal(company_id=admin.company_id, customer_id=c.id, stage=update_data.stage or "New Inquiry")
        db.add(deal)
    if deal:
        if update_data.interested_product is not None: deal.interested_product = update_data.interested_product
        if update_data.quantity is not None: deal.quantity = update_data.quantity
        if update_data.budget is not None: deal.budget = update_data.budget
        if update_data.stage is not None: deal.stage = update_data.stage
        if update_data.ai_summary is not None: deal.ai_summary = update_data.ai_summary
        deal.lead_score = calculate_lead_score(deal, c)

    if update_data.is_ai_managed is not None or update_data.assigned_agent_id is not None:
        conv = db.query(models.Conversation).filter(models.Conversation.customer_id == c.id).order_by(models.Conversation.id.desc()).first()
        if conv:
            if update_data.is_ai_managed is not None:
                conv.is_ai_managed = update_data.is_ai_managed
            if update_data.assigned_agent_id is not None:
                if update_data.assigned_agent_id <= 0:
                    conv.assigned_agent_id = None
                else:
                    member = db.query(models.TeamMember).filter(
                        models.TeamMember.id == update_data.assigned_agent_id,
                        models.TeamMember.company_id == admin.company_id
                    ).first()
                    if not member:
                        raise HTTPException(status_code=404, detail="Team member not found")
                    conv.assigned_agent_id = member.id
    
    db.commit()
    db.refresh(c)
    if deal:
        db.refresh(deal)
        if (deal.stage or "").strip().lower() == "closed won":
            from .inventory_service import deduct_stock_for_deal
            deduct_stock_for_deal(db, admin.company_id, deal)
    
    return get_customer(customer_id, admin=admin, db=db)

@app.delete("/customers/{customer_id}")
def delete_customer(customer_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    c = db.query(models.Customer).filter(
        models.Customer.id == customer_id,
        models.Customer.company_id == admin.company_id
    ).first()
    if not c:
        raise HTTPException(status_code=404, detail="Customer not found")

    db.query(models.CustomerLongTermMemory).filter(
        models.CustomerLongTermMemory.customer_id == c.id
    ).delete(synchronize_session=False)
    db.query(models.WorkflowTask).filter(
        models.WorkflowTask.customer_id == c.id
    ).delete(synchronize_session=False)
    db.delete(c)
    db.commit()
    return {"status": "success"}

@app.get("/messages/{customer_id}", response_model=List[schemas.MessageResponse])
def get_messages(customer_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    # Verify customer belongs to this company
    customer = db.query(models.Customer).filter(
        models.Customer.id == customer_id,
        models.Customer.company_id == admin.company_id
    ).first()
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found")
    # Use most recent conversation (not necessarily the first one)
    conv = db.query(models.Conversation).filter(
        models.Conversation.customer_id == customer_id
    ).order_by(models.Conversation.id.desc()).first()
    if not conv:
        return []
    if conv.unread:
        conv.unread = False
        db.commit()
    return db.query(models.Message).filter(
        models.Message.conversation_id == conv.id
    ).order_by(models.Message.id.asc()).all()

@app.post("/messages")
async def send_message(msg_in: schemas.MessageCreate, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    # Verify customer belongs to this company
    customer = db.query(models.Customer).filter(
        models.Customer.id == msg_in.customer_id,
        models.Customer.company_id == admin.company_id
    ).first()
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found")
    # Use most recent conversation (may be email, chat, etc.)
    conv = db.query(models.Conversation).filter(
        models.Conversation.customer_id == msg_in.customer_id
    ).order_by(models.Conversation.id.desc()).first()
    if not conv:
        conv = models.Conversation(customer_id=msg_in.customer_id)
        db.add(conv)
        db.commit()

    new_msg = models.Message(
        conversation_id=conv.id,
        sender=msg_in.sender,
        text=msg_in.text,
        timestamp=msg_in.timestamp
    )
    db.add(new_msg)
    
    conv.last_message_text = msg_in.text
    conv.last_message_time = msg_in.timestamp
    conv.unread = False
    
    ai_reply_to_return = None

    if msg_in.sender == "human":
        conv.is_ai_managed = False
        conv.status = "Replied"
        if not msg_in.simulation_mode:
            if conv.channel == "Email" and customer.email:
                subject = "Re: Inquiry"
                if conv.deal and conv.deal.interested_product:
                    subject = f"Re: {conv.deal.interested_product}"
                success = email_service.send_email(db, admin.company_id, customer.email, subject, msg_in.text)
                if not success:
                    logger.error(f"[Email] Failed to send manual reply to {customer.email}")
            elif conv.channel == "WhatsApp" and customer.phone:
                settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
                if settings:
                    from .integrations.whatsapp.service import whatsapp_service
                    whatsapp_service.send_whatsapp_message(db, settings, customer.phone, msg_in.text)
            elif conv.channel == "Instagram" and customer.instagram_id:
                settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
                if settings:
                    from .integrations.instagram.service import instagram_service
                    instagram_service.send_instagram_message(db, settings, customer.instagram_id, msg_in.text)
            elif conv.channel == "Website":
                await manager.send_to_customer(customer.id, {
                    "type": "new_message",
                    "message": {
                        "sender": "human",
                        "text": msg_in.text,
                        "timestamp": msg_in.timestamp
                    }
                })
    elif msg_in.sender == "customer" and conv.is_ai_managed:
        settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
        if settings and settings.ai_enabled:
            from .ai_service import generate_sales_reply
            reply_text = generate_sales_reply(settings, customer, conv, msg_in.text, db=db)
            iso_time = datetime.datetime.utcnow().isoformat() + "Z"
            
            if settings.ai_auto_send:
                # Option A: Auto-send / auto-save as AI reply
                ai_msg = models.Message(
                    conversation_id=conv.id,
                    sender="ai",
                    text=reply_text,
                    timestamp=iso_time
                )
                db.add(ai_msg)
                conv.status = "Replied"
                conv.last_message_text = reply_text
                conv.last_message_time = iso_time
                ai_reply_to_return = {
                    "id": 0,  # updated after commit
                    "sender": "ai",
                    "text": reply_text,
                    "timestamp": iso_time
                }
                
                # If we are NOT in simulation, send the actual email, WhatsApp, or website WS message
                if not msg_in.simulation_mode:
                    if conv.channel == "Email" and customer.email:
                        subject = f"Re: {conv.deal.interested_product}" if (conv.deal and conv.deal.interested_product) else "Re: Inquiry"
                        email_service.send_email(db, admin.company_id, customer.email, subject, reply_text)
                    elif conv.channel == "WhatsApp" and customer.phone:
                        from .integrations.whatsapp.service import whatsapp_service
                        whatsapp_service.send_whatsapp_message(db, settings, customer.phone, reply_text)
                    elif conv.channel == "Instagram" and customer.instagram_id:
                        from .integrations.instagram.service import instagram_service
                        instagram_service.send_instagram_message(db, settings, customer.instagram_id, reply_text)
                    elif conv.channel == "Website":
                        await manager.send_to_customer(customer.id, {
                            "type": "new_message",
                            "message": {
                                "sender": "ai",
                                "text": reply_text,
                                "timestamp": iso_time
                            }
                        })
            else:
                # Option B: Draft mode
                ai_draft = models.Message(
                    conversation_id=conv.id,
                    sender="ai_draft",
                    text=reply_text,
                    timestamp=iso_time
                )
                db.add(ai_draft)
                conv.status = "Open"
                ai_reply_to_return = {
                    "id": 0,
                    "sender": "ai_draft",
                    "text": reply_text,
                    "timestamp": iso_time
                }
    
    db.commit()
    db.refresh(new_msg)
    
    # If we created a reply, retrieve its database ID
    if ai_reply_to_return:
        db_msg = db.query(models.Message).filter(
            models.Message.conversation_id == conv.id,
            models.Message.sender == ai_reply_to_return["sender"]
        ).order_by(models.Message.id.desc()).first()
        if db_msg:
            ai_reply_to_return["id"] = db_msg.id

    return {
        "status": "success",
        "message": {
            "id": new_msg.id,
            "sender": new_msg.sender,
            "text": new_msg.text,
            "timestamp": new_msg.timestamp
        },
        "ai_reply": ai_reply_to_return
    }

@app.post("/messages/{msg_id}/regenerate")
def regenerate_draft(msg_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    msg = db.query(models.Message).filter(models.Message.id == msg_id).first()
    if not msg or msg.sender != "ai_draft":
        raise HTTPException(status_code=404, detail="Draft not found")
        
    conv = msg.conversation
    customer = conv.customer
    if customer.company_id != admin.company_id:
        raise HTTPException(status_code=403, detail="Not authorized")
        
    last_cust_msg = db.query(models.Message).filter(
        models.Message.conversation_id == conv.id,
        models.Message.sender == "customer"
    ).order_by(models.Message.id.desc()).first()
    
    incoming_text = last_cust_msg.text if last_cust_msg else ""
    
    settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
    if not settings:
        raise HTTPException(status_code=400, detail="Settings not found")
        
    from .ai_service import generate_sales_reply
    reply_text = generate_sales_reply(settings, customer, conv, incoming_text, db=db, force_variation=True)
    
    msg.text = reply_text
    msg.timestamp = datetime.datetime.utcnow().isoformat() + "Z"
    db.commit()
    
    return {"status": "success", "text": reply_text}

@app.post("/messages/{msg_id}/approve")
async def approve_message(msg_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    msg = db.query(models.Message).filter(models.Message.id == msg_id).first()
    if not msg or msg.sender != "ai_draft":
        raise HTTPException(status_code=404, detail="Draft not found")
        
    conv = msg.conversation
    customer = conv.customer
    if customer.company_id != admin.company_id:
        raise HTTPException(status_code=403, detail="Not authorized")
        
    # Send message on the customer's channel
    success = False
    if conv.channel == "Email" and customer.email:
        subject = "Re: Inquiry"
        if conv.deal and conv.deal.interested_product:
            subject = f"Re: {conv.deal.interested_product}"
        success = email_service.send_email(db, admin.company_id, customer.email, subject, msg.text)
    elif conv.channel == "WhatsApp" and customer.phone:
        settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
        if settings and settings.whatsapp_api_key and settings.whatsapp_phone_number_id:
            from .integrations.whatsapp.service import whatsapp_service
            success = whatsapp_service.send_whatsapp_message(db, settings, customer.phone, msg.text)
        else:
            # In sandbox/simulation mode without live Meta API keys, still approve locally
            success = True
    elif conv.channel == "Instagram" and customer.instagram_id:
        settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
        if settings and settings.instagram_access_token and settings.instagram_account_id:
            from .integrations.instagram.service import instagram_service
            success = instagram_service.send_instagram_message(db, settings, customer.instagram_id, msg.text)
        else:
            success = True
    else:
        # Website chat or local simulation
        success = True
        if conv.channel == "Website":
            await manager.send_to_customer(customer.id, {
                "type": "new_message",
                "message": {
                    "id": msg.id,
                    "sender": "ai",
                    "text": msg.text,
                    "timestamp": datetime.datetime.utcnow().isoformat() + "Z"
                }
            })
            
    if success:
        msg.sender = "ai"
        msg.timestamp = datetime.datetime.utcnow().isoformat() + "Z"
        conv.status = "Replied"
        conv.last_message_text = msg.text[:120]
        conv.last_message_time = msg.timestamp
        db.commit()
        return {"status": "success", "message": "Message sent"}
    else:
        raise HTTPException(status_code=500, detail="Failed to send message via channel integration")

@app.post("/messages/{msg_id}/discard")
def discard_message(msg_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    msg = db.query(models.Message).filter(models.Message.id == msg_id).first()
    if not msg or msg.sender != "ai_draft":
        raise HTTPException(status_code=404, detail="Draft not found")
        
    conv = msg.conversation
    customer = conv.customer
    if customer.company_id != admin.company_id:
        raise HTTPException(status_code=403, detail="Not authorized")
        
    db.delete(msg)
    db.commit()
    return {"status": "success"}

@app.get("/api/analytics")
def get_analytics(admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    company_id = admin.company_id
    customers = db.query(models.Customer).filter(models.Customer.company_id == company_id).all()
    deals = db.query(models.Deal).filter(models.Deal.company_id == company_id).all()
    
    total_pipeline = sum(d.budget or 0 for d in deals)
    scores = [d.lead_score or 0 for d in deals]
    avg_score = int(sum(scores) / len(scores)) if scores else 0
    
    hot = warm = cold = 0
    hot_pipeline = 0.0
    warm_pipeline = 0.0
    cust_map = {c.id: c for c in customers}

    for d in deals:
        c = cust_map.get(d.customer_id)
        if c:
            status = calculate_lead_status(d, c)
            if status == "Hot":
                hot += 1
                hot_pipeline += (d.budget or 0.0)
            elif status == "Warm":
                warm += 1
                warm_pipeline += (d.budget or 0.0)
            else:
                cold += 1
    
    total_messages = 0
    msg_customer = msg_ai = msg_human = 0
    ai_managed = human_managed = 0
    for c in customers:
        for conv in c.conversations:
            if conv.is_ai_managed: ai_managed += 1
            else: human_managed += 1
            msgs = db.query(models.Message).filter(models.Message.conversation_id == conv.id).all()
            total_messages += len(msgs)
            for m in msgs:
                if m.sender == "customer": msg_customer += 1
                elif m.sender == "ai": msg_ai += 1
                elif m.sender == "human": msg_human += 1

    top_customers = []
    for c in customers:
        deal = c.deals[0] if c.deals else None
        status_label = calculate_lead_status(deal, c) if deal else "Cold"
        top_customers.append({
            "id": c.id,
            "name": c.name,
            "company": c.buyer_company_name or "Independent",
            "budget": deal.budget if deal and deal.budget else 0,
            "deal_value": deal.budget if deal and deal.budget else 0,
            "status": status_label,
            "stage": deal.stage if deal else "New Inquiry",
            "score": deal.lead_score if deal else 10
        })
    top_customers.sort(key=lambda x: x["budget"] or 0, reverse=True)
    top_customers = top_customers[:5]

    product_interest = {}
    for d in deals:
        prod = d.interested_product or "General Inquiry"
        product_interest[prod] = product_interest.get(prod, 0) + 1

    stage_names = ["New Inquiry", "Qualifying", "Quotation Sent", "Closed Won", "Closed Lost"]
    funnel = [{"stage": st, "count": sum(1 for d in deals if d.stage == st)} for st in stage_names]

    return {
        "summary": {
            "total_customers": len(customers),
            "total_deals": len(deals),
            "total_pipeline": total_pipeline,
            "hot_pipeline": hot_pipeline,
            "warm_pipeline": warm_pipeline,
            "avg_lead_score": avg_score,
            "total_messages": total_messages,
        },
        "lead_distribution": {
            "hot": hot,
            "warm": warm,
            "cold": cold
        },
        "conversation_management": {
            "ai_managed": ai_managed,
            "human_managed": human_managed
        },
        "message_breakdown": {
            "customer": msg_customer,
            "ai": msg_ai,
            "human": msg_human
        },
        "funnel": funnel,
        "top_customers": top_customers,
        "products": product_interest
    }

@app.get("/conversations/by-customer/{customer_id}")
def get_conversation_info(customer_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    """Returns conversation ID for a customer — used by AI Copilot."""
    customer = db.query(models.Customer).filter(
        models.Customer.id == customer_id,
        models.Customer.company_id == admin.company_id
    ).first()
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found")
    conv = db.query(models.Conversation).filter(
        models.Conversation.customer_id == customer_id
    ).order_by(models.Conversation.id.desc()).first()
    if not conv:
        raise HTTPException(status_code=404, detail="No conversation found")
    return {"conversation_id": conv.id, "channel": conv.channel, "status": conv.status}

@app.post("/api/conversations/{conv_id}/copilot-suggest")
def copilot_suggest(conv_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    """Generate on-demand AI reply suggestion for Copilot panel. Does NOT save to DB."""
    conv = db.query(models.Conversation).filter(models.Conversation.id == conv_id).first()
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found")
    customer = conv.customer
    if customer.company_id != admin.company_id:
        raise HTTPException(status_code=403, detail="Not authorized")
    last_customer_msg = db.query(models.Message).filter(
        models.Message.conversation_id == conv.id,
        models.Message.sender == "customer"
    ).order_by(models.Message.id.desc()).first()
    if not last_customer_msg:
        raise HTTPException(status_code=400, detail="No customer message found")
    settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
    if not settings:
        settings = models.Settings(company_id=admin.company_id, ai_provider="groq", ai_model="qwen/qwen3.8-27b")
        db.add(settings)
        db.commit()
        db.refresh(settings)
    from .ai_service import generate_sales_reply
    import logging
    logger = logging.getLogger("copilot")
    logger.info(f"[Copilot] Generating suggestion for conv {conv_id}")
    reply_text = generate_sales_reply(settings, customer, conv, last_customer_msg.text, db=db)
    return {
        "status": "success",
        "suggested_reply": reply_text,
        "in_reply_to": last_customer_msg.text[:200]
    }

# ── 12-MODULE ENTERPRISE AI ENDPOINTS ─────────────────────────

@app.get("/api/company-brain")
def get_company_brain(admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    """Module 1: Get structured Company Brain knowledge."""
    settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
    if not settings:
        return {}
    return {
        "moq_info": settings.moq_info,
        "pricing_tiers": settings.pricing_tiers,
        "shipping_policy": settings.shipping_policy,
        "payment_terms": settings.payment_terms,
        "return_policy": settings.return_policy,
        "gst_number": settings.gst_number,
        "location": settings.location,
        "owner_sales_strategy": settings.owner_sales_strategy,
        "catalog_summary": settings.catalog_summary,
        "ai_knowledge_base": settings.ai_knowledge_base,
        "invoice_prefix": settings.invoice_prefix or "INV",
        "upi_id": settings.upi_id or "",
        "bank_details": settings.bank_details or "",
        "invoice_terms": settings.invoice_terms or "",
    }

@app.put("/api/company-brain")
def update_company_brain(brain: schemas.CompanyBrainUpdate, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    """Module 1: Update structured Company Brain rules."""
    settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
    if not settings:
        settings = models.Settings(company_id=admin.company_id)
        db.add(settings)
    
    for k, v in brain.model_dump(exclude_unset=True).items():
        if v is not None:
            setattr(settings, k, v)
    db.commit()
    return {"status": "success", "message": "Company Brain updated successfully"}

@app.get("/api/knowledge-base")
def list_knowledge_documents(admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    chunks = db.query(models.CompanyKnowledgeChunk).filter(
        models.CompanyKnowledgeChunk.company_id == admin.company_id
    ).order_by(models.CompanyKnowledgeChunk.id.desc()).all()
    return [
        {
            "id": ch.id,
            "title": ch.title,
            "category": ch.category,
            "content": ch.content,
            "source_filename": ch.source_filename,
            "created_at": ch.created_at
        }
        for ch in chunks
    ]

@app.delete("/api/knowledge-base/{chunk_id}")
def delete_knowledge_chunk(chunk_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    chunk = db.query(models.CompanyKnowledgeChunk).filter(
        models.CompanyKnowledgeChunk.id == chunk_id,
        models.CompanyKnowledgeChunk.company_id == admin.company_id
    ).first()
    if not chunk:
        raise HTTPException(status_code=404, detail="Knowledge item not found")
    db.delete(chunk)
    db.commit()
    return {"status": "success"}

@app.post("/api/knowledge-base/upload")
async def upload_knowledge_document(file: UploadFile = File(...), admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    """Module 5: Upload & index catalog/policy document into RAG chunks via multipart form."""
    from .file_ingestion import DocumentIngestionEngine
    content_bytes = await file.read()
    content_text = ""
    if file.filename and file.filename.lower().endswith(".pdf"):
        try:
            import io
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(content_bytes))
            content_text = "\n".join(page.extract_text() or "" for page in reader.pages)
        except Exception:
            content_text = ""
    if not content_text.strip():
        content_text = content_bytes.decode("utf-8", errors="replace").replace("\x00", "")

    result = DocumentIngestionEngine.process_and_index_document(
        db=db,
        company_id=admin.company_id,
        filename=file.filename or "document.txt",
        content_text=content_text,
        category="Catalog/Policy"
    )
    if "chunks_indexed" in result and "chunks_created" not in result:
        result["chunks_created"] = result["chunks_indexed"]
    return result

def _serialize_workflow_task(t: models.WorkflowTask, customer_name: str = "General") -> dict:
    return {
        "id": t.id,
        "customer_id": t.customer_id,
        "customer_name": customer_name,
        "deal_id": t.deal_id,
        "title": t.title,
        "action_type": t.action_type,
        "due_date": t.due_date,
        "status": t.status,
        "notes": t.notes,
        "created_at": t.created_at
    }

@app.get("/api/workflow-tasks")
def get_workflow_tasks(admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    tasks = db.query(models.WorkflowTask).filter(
        models.WorkflowTask.company_id == admin.company_id
    ).order_by(models.WorkflowTask.id.desc()).all()
    cust_map = {
        c.id: c.name
        for c in db.query(models.Customer).filter(models.Customer.company_id == admin.company_id).all()
    }
    return [_serialize_workflow_task(t, cust_map.get(t.customer_id, "General")) for t in tasks]

@app.post("/api/workflow-tasks")
def create_workflow_task(payload: dict, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    title = (payload.get("title") or "").strip()
    if not title:
        raise HTTPException(status_code=400, detail="Task title is required")

    now_iso = datetime.datetime.utcnow().isoformat() + "Z"
    customer_id = payload.get("customer_id") or 0
    customer_name = "General"
    if customer_id:
        cust = db.query(models.Customer).filter(
            models.Customer.id == int(customer_id),
            models.Customer.company_id == admin.company_id
        ).first()
        if cust:
            customer_name = cust.name
        else:
            customer_id = 0

    task = models.WorkflowTask(
        company_id=admin.company_id,
        customer_id=customer_id,
        deal_id=payload.get("deal_id"),
        title=title,
        action_type=payload.get("action_type") or "medium",
        due_date=payload.get("due_date"),
        status=payload.get("status") or "pending",
        notes=payload.get("notes") or "",
        created_at=now_iso,
    )
    db.add(task)
    db.commit()
    db.refresh(task)
    return _serialize_workflow_task(task, customer_name)

@app.put("/api/workflow-tasks/{task_id}")
def update_workflow_task_status(task_id: int, payload: dict, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    task = db.query(models.WorkflowTask).filter(
        models.WorkflowTask.id == task_id,
        models.WorkflowTask.company_id == admin.company_id
    ).first()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    for field in ("title", "action_type", "due_date", "status", "notes"):
        if field in payload and payload[field] is not None:
            setattr(task, field, payload[field])
    db.commit()
    db.refresh(task)
    return _serialize_workflow_task(task)

@app.delete("/api/workflow-tasks/{task_id}")
def delete_workflow_task(task_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    task = db.query(models.WorkflowTask).filter(
        models.WorkflowTask.id == task_id,
        models.WorkflowTask.company_id == admin.company_id
    ).first()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    db.delete(task)
    db.commit()
    return {"status": "success"}

@app.get("/api/conversations/{conv_id}/ai-insights", response_model=schemas.AIInsightsResponse)
def get_ai_insights(conv_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    """Module 6, 7, 8: Extract AI Sales Intelligence, Lead Scoring Breakdown & Next Best Action."""
    conv = db.query(models.Conversation).filter(models.Conversation.id == conv_id).first()
    if not conv or conv.customer.company_id != admin.company_id:
        raise HTTPException(status_code=404, detail="Conversation not found")
    
    from .ai_service import generate_ai_insights
    intel = generate_ai_insights(db, admin.company_id, conv.customer, conv)
    
    tags = intel.get("opportunity_tags", [])
    if isinstance(tags, str):
        tags = [t.strip() for t in tags.split(",") if t.strip()]

    reasons = intel.get("score_reasons", [])
    if isinstance(reasons, str):
        try:
            reasons = json.loads(reasons)
        except:
            reasons = [reasons]

    return {
        "lead_score": intel.get("lead_score", 50),
        "score_reasons": reasons,
        "opportunity_tags": tags,
        "detected_intent": intel.get("detected_intent"),
        "sentiment": intel.get("sentiment"),
        "next_best_action": intel.get("next_best_action")
    }

@app.post("/api/conversations/{conv_id}/auto-followup")
def trigger_auto_followup(conv_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    """Generate proactive follow-up message for cold/stalled leads."""
    conv = db.query(models.Conversation).filter(models.Conversation.id == conv_id).first()
    if not conv or conv.customer.company_id != admin.company_id:
        raise HTTPException(status_code=404, detail="Conversation not found")
    
    from .ai_service import generate_auto_followup
    followup = generate_auto_followup(db, admin.company_id, conv.customer, conv)
    return {"status": "success", "followup_message": followup}

@app.get("/api/analytics/ai-dashboard")
def get_ai_sales_dashboard(admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    """Module 8 & 12: Advanced AI Dashboard Insights & Telemetry Aggregates."""
    company_id = admin.company_id
    telemetry = db.query(models.AITelemetryLog).filter(models.AITelemetryLog.company_id == company_id).all()
    tasks = db.query(models.WorkflowTask).filter(models.WorkflowTask.company_id == company_id).all()

    avg_latency = int(sum(t.latency_ms for t in telemetry) / len(telemetry)) if telemetry else 0
    total_cost = round(sum(t.estimated_cost for t in telemetry), 4) if telemetry else 0.0

    common_objections = ["Price negotiation", "MOQ too high", "Delivery timeline concern", "Custom fabric request"]
    winning_reasons = ["Fast response time", "Clear bulk pricing", "High quality catalog", "Customization offered"]
    lost_reasons = ["Price out of budget", "Low quantity requirement", "Competitor selected"]

    return {
        "telemetry": {
            "total_ai_requests": len(telemetry),
            "avg_latency_ms": avg_latency,
            "total_estimated_cost_usd": total_cost,
            "active_tasks": len([t for t in tasks if t.status == "Pending"])
        },
        "sales_insights": {
            "most_common_objections": common_objections,
            "top_winning_reasons": winning_reasons,
            "top_lost_reasons": lost_reasons,
            "highest_converting_channel": "WhatsApp",
            "top_product": "Rayon Printed Kurti Set"
        }
    }

@app.get("/api/telemetry", response_model=List[schemas.AITelemetryLogResponse])
def get_telemetry_logs(admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    """Module 12: Detailed execution telemetry logs."""
    logs = db.query(models.AITelemetryLog).filter(
        models.AITelemetryLog.company_id == admin.company_id
    ).order_by(models.AITelemetryLog.id.desc()).limit(50).all()
    return logs

# ── Auto-Inventory & Magic Extraction Endpoints ───────────────

def _serialize_product(p: models.Product) -> dict:
    return {
        "id": p.id,
        "company_id": p.company_id,
        "sku": p.sku,
        "name": p.name,
        "category": p.category or "General",
        "variant": p.variant,
        "unit_price": p.unit_price or 0.0,
        "moq": p.moq or 1,
        "stock_qty": p.stock_qty or 0,
        "low_stock_threshold": p.low_stock_threshold or 10,
        "unit": p.unit or "pcs",
        "created_at": p.created_at or "",
        "updated_at": p.updated_at or "",
    }

@app.get("/api/products")
def list_inventory_products(admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    from .inventory_service import compute_inventory_stats
    products = db.query(models.Product).filter(
        models.Product.company_id == admin.company_id
    ).order_by(models.Product.id.desc()).all()
    movements = db.query(models.StockMovement).filter(
        models.StockMovement.company_id == admin.company_id
    ).order_by(models.StockMovement.id.desc()).limit(15).all()
    prod_name_map = {p.id: p.name for p in products}
    return {
        "stats": compute_inventory_stats(products),
        "products": [_serialize_product(p) for p in products],
        "recent_movements": [
            {
                "id": m.id,
                "product_id": m.product_id,
                "product_name": prod_name_map.get(m.product_id, f"Product #{m.product_id}"),
                "change_qty": m.change_qty,
                "reason": m.reason,
                "created_at": m.created_at,
            }
            for m in movements
        ],
    }

@app.post("/api/products")
def create_inventory_product(item: schemas.ProductCreate, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    from .inventory_service import upsert_products
    saved = upsert_products(db, admin.company_id, [item.model_dump()], reason="Manual Add")
    return _serialize_product(saved[0])

@app.put("/api/products/{product_id}")
def update_inventory_product(product_id: int, update: schemas.ProductUpdate, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    from .inventory_service import adjust_product_stock
    product = db.query(models.Product).filter(
        models.Product.id == product_id,
        models.Product.company_id == admin.company_id
    ).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")

    if update.stock_delta is not None and update.stock_delta != 0:
        adjust_product_stock(db, admin.company_id, product, int(update.stock_delta), reason="Quick Stock Adjust")

    data = update.model_dump(exclude_unset=True)
    if "stock_qty" in data and data["stock_qty"] is not None and update.stock_delta is None:
        delta = int(data["stock_qty"]) - (product.stock_qty or 0)
        if delta != 0:
            adjust_product_stock(db, admin.company_id, product, delta, reason="Manual Stock Edit")

    for field in ("sku", "name", "category", "variant", "unit_price", "moq", "low_stock_threshold", "unit"):
        if field in data and data[field] is not None:
            setattr(product, field, data[field])

    product.updated_at = datetime.datetime.utcnow().isoformat() + "Z"
    db.commit()
    db.refresh(product)
    return _serialize_product(product)

@app.delete("/api/products/{product_id}")
def delete_inventory_product(product_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    product = db.query(models.Product).filter(
        models.Product.id == product_id,
        models.Product.company_id == admin.company_id
    ).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    db.query(models.StockMovement).filter(
        models.StockMovement.product_id == product.id
    ).delete(synchronize_session=False)
    db.delete(product)
    db.commit()
    return {"status": "success"}

@app.post("/api/products/magic-import")
async def magic_import_inventory_file(file: UploadFile = File(...), admin=Depends(get_current_admin)):
    from .inventory_service import magic_extract_inventory
    content_bytes = await file.read()
    if len(content_bytes) > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File too large (Max 10MB)")
    result = magic_extract_inventory(
        file_bytes=content_bytes,
        filename=file.filename or "upload.txt",
        mime_type=file.content_type or "",
    )
    return result

@app.post("/api/products/magic-import-text")
def magic_import_inventory_text(req: schemas.MagicImportTextRequest, admin=Depends(get_current_admin)):
    from .inventory_service import magic_extract_inventory
    if not (req.text or "").strip():
        raise HTTPException(status_code=400, detail="Please enter or dictate product details first.")
    return magic_extract_inventory(raw_text=req.text)

@app.post("/api/products/bulk-upsert")
def bulk_upsert_inventory(req: schemas.ProductBulkUpsertRequest, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    from .inventory_service import upsert_products
    items = [item.model_dump() for item in req.items]
    saved = upsert_products(db, admin.company_id, items, reason=req.reason or "Magic Auto-Import")
    return {"status": "success", "count": len(saved), "products": [_serialize_product(p) for p in saved]}

@app.get("/api/inventory/alerts")
def get_inventory_alerts(admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    from .inventory_service import get_low_stock_products
    return get_low_stock_products(db, admin.company_id)

@app.get("/api/customers/{customer_id}/quotation")
def get_customer_quotation(customer_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    from .inventory_service import find_matching_product
    c = db.query(models.Customer).filter(
        models.Customer.id == customer_id,
        models.Customer.company_id == admin.company_id
    ).first()
    if not c:
        raise HTTPException(status_code=404, detail="Customer not found")

    deal = db.query(models.Deal).filter(models.Deal.customer_id == c.id).order_by(models.Deal.id.desc()).first()
    settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
    company = db.query(models.Company).filter(models.Company.id == admin.company_id).first()

    product_query = (deal.interested_product if deal and deal.interested_product else "")
    matched = find_matching_product(db, admin.company_id, product_query) if product_query else None

    qty = int((deal.quantity if deal and deal.quantity else None) or (matched.moq if matched else 1) or 1)
    unit_price = float(matched.unit_price) if (matched and matched.unit_price) else (
        round(float(deal.budget) / max(qty, 1), 2) if (deal and deal.budget) else 0.0
    )
    total_amount = round(qty * unit_price, 2)
    currency = (settings.currency if settings and settings.currency else "INR")
    product_label = (matched.name if matched else None) or product_query or "Custom Order"
    stock_available = matched.stock_qty if matched else None
    sku = matched.sku if matched else "CUSTOM"
    unit = matched.unit if matched else "pcs"

    company_name = (settings.business_name if settings and settings.business_name else None) or (company.name if company else "AI Sale OS")
    gst_number = (settings.gst_number if settings else None) or "N/A"
    payment_terms = (settings.payment_terms if settings and settings.payment_terms else "50% advance, 50% prior to dispatch")
    shipping_policy = (settings.shipping_policy if settings and settings.shipping_policy else "Standard express dispatch")

    msg_lines = [
        f"*QUOTATION — {company_name}*",
        f"Customer: {c.name}" + (f" ({c.buyer_company_name})" if c.buyer_company_name else ""),
        f"Item: {product_label} [{sku}]",
        f"Quantity: {qty} {unit}",
        f"Unit Price: {currency} {unit_price:,.2f}",
        f"Total Amount: {currency} {total_amount:,.2f}",
    ]
    if stock_available is not None:
        msg_lines.append(f"Ready Stock: {stock_available} {unit}")
    msg_lines.extend([
        f"Payment Terms: {payment_terms}",
        f"Shipping: {shipping_policy}",
        "Reply to confirm your order!",
    ])

    return {
        "company_name": company_name,
        "gst_number": gst_number,
        "currency": currency,
        "customer_name": c.name,
        "buyer_company_name": c.buyer_company_name or "",
        "city": c.city or "",
        "sku": sku,
        "product_name": product_label,
        "quantity": qty,
        "unit": unit,
        "unit_price": unit_price,
        "total_amount": total_amount,
        "stock_available": stock_available,
        "payment_terms": payment_terms,
        "shipping_policy": shipping_policy,
        "quotation_text": "\n".join(msg_lines),
    }


# ── Advanced Bill & GST Invoice Endpoints ──────────────────────

@app.get("/api/invoices")
def list_invoices(
    status: Optional[str] = None,
    bill_type: Optional[str] = None,
    customer_id: Optional[int] = None,
    q: Optional[str] = None,
    admin=Depends(get_current_admin),
    db: Session = Depends(get_db)
):
    from .billing_service import generate_next_invoice_number, serialize_invoice
    query = db.query(models.Invoice).filter(models.Invoice.company_id == admin.company_id)
    if status and status.lower() != "all":
        query = query.filter(models.Invoice.status == status)
    if bill_type and bill_type.lower() != "all":
        query = query.filter(models.Invoice.bill_type == bill_type)
    if customer_id:
        query = query.filter(models.Invoice.customer_id == customer_id)

    invoices = query.order_by(models.Invoice.id.desc()).all()
    if q and q.strip():
        needle = q.strip().lower()
        invoices = [
            inv for inv in invoices
            if needle in (inv.invoice_number or "").lower()
            or needle in (inv.buyer_name or "").lower()
            or needle in (inv.buyer_company or "").lower()
            or needle in (inv.buyer_phone or "").lower()
            or needle in (inv.buyer_gstin or "").lower()
        ]

    settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
    company = db.query(models.Company).filter(models.Company.id == admin.company_id).first()
    all_company_invoices = db.query(models.Invoice).filter(models.Invoice.company_id == admin.company_id).all()

    total_billed = round(sum(float(i.grand_total or 0) for i in all_company_invoices if i.status != "Cancelled"), 2)
    total_collected = round(sum(float(i.amount_paid or 0) for i in all_company_invoices if i.status != "Cancelled"), 2)
    pending_balance = round(sum(float(i.balance_due or 0) for i in all_company_invoices if i.status not in ("Cancelled", "Paid")), 2)
    paid_count = sum(1 for i in all_company_invoices if i.status == "Paid")

    return {
        "invoices": [serialize_invoice(inv, settings, company) for inv in invoices],
        "stats": {
            "total_billed": total_billed,
            "total_collected": total_collected,
            "pending_balance": pending_balance,
            "count": len(all_company_invoices),
            "paid_count": paid_count,
            "currency": (settings.currency if settings and settings.currency else "INR"),
            "next_invoice_number": generate_next_invoice_number(
                db, admin.company_id, "Tax Invoice", settings.invoice_prefix if settings else None
            ),
        },
    }


@app.post("/api/invoices")
def create_invoice(payload: schemas.InvoiceCreate, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    from .billing_service import (
        compute_invoice_totals,
        deduct_stock_for_invoice,
        generate_next_invoice_number,
        serialize_invoice,
    )
    settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
    company = db.query(models.Company).filter(models.Company.id == admin.company_id).first()

    now_iso = datetime.datetime.utcnow().isoformat() + "Z"
    issue_date = (payload.issue_date or datetime.datetime.utcnow().strftime("%Y-%m-%d")).strip()
    due_date = (payload.due_date or (datetime.datetime.utcnow() + datetime.timedelta(days=7)).strftime("%Y-%m-%d")).strip()
    currency = (payload.currency or (settings.currency if settings and settings.currency else "INR")).strip()
    bill_type = (payload.bill_type or "Tax Invoice").strip()
    inv_no = (payload.invoice_number or "").strip() or generate_next_invoice_number(
        db, admin.company_id, bill_type, settings.invoice_prefix if settings else None
    )

    items_raw = [it.model_dump() for it in (payload.items or [])]
    computed_items, summary = compute_invoice_totals(
        items_raw,
        discount_percent=payload.discount_percent or 0.0,
        shipping_charge=payload.shipping_charge or 0.0,
        tax_mode=payload.tax_mode or "cgst_sgst",
        round_off_enabled=True if payload.round_off_enabled is None else bool(payload.round_off_enabled),
        amount_paid=payload.amount_paid or 0.0,
        currency=currency,
    )

    final_status = payload.status if payload.status in ("Paid", "Partial", "Unpaid", "Overdue", "Cancelled") else summary["auto_status"]
    if final_status == "Paid" and summary["amount_paid"] <= 0 and summary["grand_total"] > 0:
        summary["amount_paid"] = summary["grand_total"]
        summary["balance_due"] = 0.0

    inv = models.Invoice(
        company_id=admin.company_id,
        customer_id=payload.customer_id,
        deal_id=payload.deal_id,
        invoice_number=inv_no,
        bill_type=bill_type,
        status=final_status,
        issue_date=issue_date,
        due_date=due_date,
        buyer_name=payload.buyer_name.strip(),
        buyer_company=(payload.buyer_company or "").strip() or None,
        buyer_phone=(payload.buyer_phone or "").strip() or None,
        buyer_email=(payload.buyer_email or "").strip() or None,
        buyer_gstin=(payload.buyer_gstin or "").strip().upper() or None,
        buyer_address=(payload.buyer_address or "").strip() or None,
        place_of_supply=(payload.place_of_supply or "").strip() or None,
        currency=currency,
        tax_mode=(payload.tax_mode or "cgst_sgst").strip(),
        round_off_enabled=True if payload.round_off_enabled is None else bool(payload.round_off_enabled),
        subtotal=summary["subtotal"],
        discount_percent=summary["discount_percent"],
        discount_amount=summary["discount_amount"],
        tax_total=summary["tax_total"],
        cgst_total=summary["cgst_total"],
        sgst_total=summary["sgst_total"],
        igst_total=summary["igst_total"],
        shipping_charge=summary["shipping_charge"],
        round_off=summary["round_off"],
        grand_total=summary["grand_total"],
        amount_paid=summary["amount_paid"],
        balance_due=summary["balance_due"],
        amount_in_words=summary["amount_in_words"],
        upi_id=(payload.upi_id if payload.upi_id is not None else (settings.upi_id if settings else None)),
        payment_terms=(payload.payment_terms if payload.payment_terms is not None else (settings.payment_terms if settings else None)),
        notes=(payload.notes or "").strip() or None,
        terms_and_conditions=(payload.terms_and_conditions if payload.terms_and_conditions is not None else (settings.invoice_terms if settings else None)),
        template_style=(payload.template_style or "classic_indigo").strip(),
        seller_name=(payload.seller_name or "").strip() or None,
        seller_gstin=(payload.seller_gstin or "").strip().upper() or None,
        seller_address=(payload.seller_address or "").strip() or None,
        seller_phone=(payload.seller_phone or "").strip() or None,
        stock_deducted=False,
        created_at=now_iso,
        updated_at=now_iso,
    )
    db.add(inv)
    db.flush()

    for it in computed_items:
        db.add(models.InvoiceItem(invoice_id=inv.id, **it))
    db.flush()
    db.refresh(inv)

    if payload.deduct_stock and bill_type != "Estimate":
        deduct_stock_for_invoice(db, inv)

    db.commit()
    db.refresh(inv)
    return serialize_invoice(inv, settings, company)


@app.get("/api/invoices/buyer-profiles")
def list_buyer_profiles(admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    from .billing_service import get_buyer_profiles
    return {"buyers": get_buyer_profiles(db, admin.company_id)}


@app.get("/api/invoices/{invoice_id}")
def get_invoice(invoice_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    from .billing_service import serialize_invoice
    inv = db.query(models.Invoice).filter(
        models.Invoice.id == invoice_id,
        models.Invoice.company_id == admin.company_id
    ).first()
    if not inv:
        raise HTTPException(status_code=404, detail="Invoice not found")
    settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
    company = db.query(models.Company).filter(models.Company.id == admin.company_id).first()
    return serialize_invoice(inv, settings, company)


@app.put("/api/invoices/{invoice_id}")
def update_invoice(invoice_id: int, payload: schemas.InvoiceUpdate, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    from .billing_service import compute_invoice_totals, deduct_stock_for_invoice, serialize_invoice
    inv = db.query(models.Invoice).filter(
        models.Invoice.id == invoice_id,
        models.Invoice.company_id == admin.company_id
    ).first()
    if not inv:
        raise HTTPException(status_code=404, detail="Invoice not found")

    settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
    company = db.query(models.Company).filter(models.Company.id == admin.company_id).first()

    scalar_fields = [
        "bill_type", "issue_date", "due_date", "buyer_name", "buyer_company",
        "buyer_phone", "buyer_email", "buyer_gstin", "buyer_address",
        "place_of_supply", "currency", "tax_mode", "round_off_enabled",
        "discount_percent", "shipping_charge", "amount_paid",
        "upi_id", "payment_terms", "notes", "terms_and_conditions",
        "template_style", "seller_name", "seller_gstin", "seller_address", "seller_phone",
    ]
    data = payload.model_dump(exclude_unset=True)
    for field in scalar_fields:
        if field in data and data[field] is not None:
            val = data[field].strip().upper() if field in ("buyer_gstin", "seller_gstin") and isinstance(data[field], str) else data[field]
            setattr(inv, field, val)

    if payload.items is not None:
        items_raw = [it.model_dump() for it in payload.items]
        db.query(models.InvoiceItem).filter(models.InvoiceItem.invoice_id == inv.id).delete()
    else:
        items_raw = [
            {
                "product_id": it.product_id, "sku": it.sku, "name": it.name,
                "hsn_sac": it.hsn_sac, "unit": it.unit, "qty": it.qty,
                "unit_price": it.unit_price, "discount_pct": it.discount_pct, "tax_rate": it.tax_rate,
            }
            for it in inv.items
        ]

    computed_items, summary = compute_invoice_totals(
        items_raw,
        discount_percent=inv.discount_percent or 0.0,
        shipping_charge=inv.shipping_charge or 0.0,
        tax_mode=inv.tax_mode or "cgst_sgst",
        round_off_enabled=bool(inv.round_off_enabled),
        amount_paid=inv.amount_paid or 0.0,
        currency=inv.currency or "INR",
    )

    if payload.items is not None:
        for it in computed_items:
            db.add(models.InvoiceItem(invoice_id=inv.id, **it))

    inv.subtotal = summary["subtotal"]
    inv.discount_amount = summary["discount_amount"]
    inv.tax_total = summary["tax_total"]
    inv.cgst_total = summary["cgst_total"]
    inv.sgst_total = summary["sgst_total"]
    inv.igst_total = summary["igst_total"]
    inv.round_off = summary["round_off"]
    inv.grand_total = summary["grand_total"]
    inv.amount_in_words = summary["amount_in_words"]

    if payload.status == "Paid" and "amount_paid" not in data:
        inv.amount_paid = inv.grand_total
        inv.balance_due = 0.0
        inv.status = "Paid"
    elif payload.status in ("Paid", "Partial", "Unpaid", "Overdue", "Cancelled"):
        inv.status = payload.status
        inv.balance_due = round(max(0.0, float(inv.grand_total or 0) - float(inv.amount_paid or 0)), 2)
    else:
        inv.balance_due = summary["balance_due"]
        inv.status = summary["auto_status"]

    inv.updated_at = datetime.datetime.utcnow().isoformat() + "Z"
    db.flush()
    db.refresh(inv)

    if payload.deduct_stock and inv.bill_type != "Estimate":
        deduct_stock_for_invoice(db, inv)

    db.commit()
    db.refresh(inv)
    return serialize_invoice(inv, settings, company)


@app.delete("/api/invoices/{invoice_id}")
def delete_invoice(invoice_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    inv = db.query(models.Invoice).filter(
        models.Invoice.id == invoice_id,
        models.Invoice.company_id == admin.company_id
    ).first()
    if not inv:
        raise HTTPException(status_code=404, detail="Invoice not found")
    db.delete(inv)
    db.commit()
    return {"status": "deleted"}


@app.get("/api/customers/{customer_id}/bill-prefill")
def get_customer_bill_prefill(customer_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    from .billing_service import generate_next_invoice_number
    from .inventory_service import find_matching_product
    c = db.query(models.Customer).filter(
        models.Customer.id == customer_id,
        models.Customer.company_id == admin.company_id
    ).first()
    if not c:
        raise HTTPException(status_code=404, detail="Customer not found")

    deal = db.query(models.Deal).filter(models.Deal.customer_id == c.id).order_by(models.Deal.id.desc()).first()
    settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
    company = db.query(models.Company).filter(models.Company.id == admin.company_id).first()
    conv = db.query(models.Conversation).filter(models.Conversation.customer_id == c.id).order_by(models.Conversation.id.desc()).first()
    last_inv = db.query(models.Invoice).filter(
        models.Invoice.company_id == admin.company_id,
        models.Invoice.customer_id == c.id
    ).order_by(models.Invoice.id.desc()).first()

    items = []
    product_query = (deal.interested_product if deal and deal.interested_product else "")
    matched = find_matching_product(db, admin.company_id, product_query) if product_query else None
    if matched or product_query:
        qty = float((deal.quantity if deal and deal.quantity else None) or (matched.moq if matched else 1) or 1)
        unit_price = float(matched.unit_price) if (matched and matched.unit_price) else (
            round(float(deal.budget) / max(qty, 1), 2) if (deal and deal.budget) else 0.0
        )
        items.append({
            "product_id": matched.id if matched else None,
            "sku": matched.sku if matched else "",
            "name": (matched.name if matched else product_query),
            "hsn_sac": "",
            "unit": (matched.unit if matched else "pcs") or "pcs",
            "qty": qty,
            "unit_price": unit_price,
            "discount_pct": 0.0,
            "tax_rate": 5.0,
        })
    elif last_inv and last_inv.items:
        items = [
            {
                "product_id": it.product_id, "sku": it.sku or "", "name": it.name,
                "hsn_sac": it.hsn_sac or "", "unit": it.unit or "pcs", "qty": it.qty,
                "unit_price": it.unit_price, "discount_pct": it.discount_pct, "tax_rate": it.tax_rate,
            }
            for it in last_inv.items
        ]

    recent_chat = ""
    if conv and conv.messages:
        cust_msgs = [m.text for m in conv.messages if m.sender == "customer"][-5:]
        recent_chat = "\n".join(cust_msgs)

    from .billing_service import _resolve_seller_info
    seller = _resolve_seller_info(last_inv, settings, company)

    return {
        "customer_id": c.id,
        "deal_id": deal.id if deal else None,
        "invoice_number": generate_next_invoice_number(db, admin.company_id, "Tax Invoice", settings.invoice_prefix if settings else None),
        "buyer_name": (last_inv.buyer_name if last_inv else None) or c.name,
        "buyer_company": (last_inv.buyer_company if last_inv else None) or c.buyer_company_name or "",
        "buyer_phone": (last_inv.buyer_phone if last_inv else None) or c.phone or "",
        "buyer_email": (last_inv.buyer_email if last_inv else None) or c.email or "",
        "buyer_gstin": (last_inv.buyer_gstin if last_inv else "") or "",
        "buyer_address": (last_inv.buyer_address if last_inv else None) or c.city or "",
        "place_of_supply": (last_inv.place_of_supply if last_inv else None) or c.city or "",
        "tax_mode": (last_inv.tax_mode if last_inv else "cgst_sgst") or "cgst_sgst",
        "template_style": (last_inv.template_style if last_inv else "classic_indigo") or "classic_indigo",
        "currency": (settings.currency if settings and settings.currency else "INR"),
        "upi_id": (last_inv.upi_id if last_inv and last_inv.upi_id else None) or seller["upi_id"],
        "payment_terms": (last_inv.payment_terms if last_inv and last_inv.payment_terms else None) or (settings.payment_terms if settings else "") or "50% advance, 50% prior to dispatch",
        "terms_and_conditions": (last_inv.terms_and_conditions if last_inv and last_inv.terms_and_conditions else None) or seller["invoice_terms"],
        "seller_name": seller["business_name"],
        "seller_gstin": seller["gst_number"],
        "seller_address": seller["business_address"],
        "seller_phone": seller["business_phone"],
        "last_invoice_number": last_inv.invoice_number if last_inv else None,
        "recent_chat_text": recent_chat,
        "items": items,
    }


@app.post("/api/invoices/ai-draft")
def ai_draft_invoice(payload: schemas.InvoiceAIDraftRequest, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    from .billing_service import ai_extract_bill_draft
    customer = None
    messages_text = ""
    if payload.customer_id:
        customer = db.query(models.Customer).filter(
            models.Customer.id == payload.customer_id,
            models.Customer.company_id == admin.company_id
        ).first()
        if customer:
            conv = db.query(models.Conversation).filter(
                models.Conversation.customer_id == customer.id
            ).order_by(models.Conversation.id.desc()).first()
            if conv and conv.messages:
                messages_text = "\n".join(
                    f"{m.sender}: {m.text}" for m in conv.messages[-8:]
                )

    draft = ai_extract_bill_draft(
        db=db,
        company_id=admin.company_id,
        raw_text=payload.raw_text or "",
        customer=customer,
        messages_text=messages_text,
    )
    return {"draft": draft}


@app.post("/api/invoices/{invoice_id}/send-chat")
async def send_invoice_to_chat(invoice_id: int, admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    from .billing_service import format_invoice_chat_summary
    inv = db.query(models.Invoice).filter(
        models.Invoice.id == invoice_id,
        models.Invoice.company_id == admin.company_id
    ).first()
    if not inv:
        raise HTTPException(status_code=404, detail="Invoice not found")
    if not inv.customer_id:
        raise HTTPException(status_code=400, detail="Link a CRM Customer to send bill directly to chat")

    settings = db.query(models.Settings).filter(models.Settings.company_id == admin.company_id).first()
    company = db.query(models.Company).filter(models.Company.id == admin.company_id).first()
    text = format_invoice_chat_summary(inv, settings, company)
    now_iso = datetime.datetime.utcnow().isoformat() + "Z"
    return await send_message(
        schemas.MessageCreate(
            customer_id=inv.customer_id,
            sender="human",
            text=text,
            timestamp=now_iso,
            simulation_mode=False,
        ),
        admin=admin,
        db=db,
    )


app.mount("/", StaticFiles(directory="frontend", html=True), name="frontend")
