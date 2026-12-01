from fastapi import APIRouter, Request, Query, HTTPException, Depends
from fastapi.responses import PlainTextResponse
from sqlalchemy.orm import Session
from ...database import get_db
from ... import models
from .service import whatsapp_service
import logging
import requests

logger = logging.getLogger("whatsapp_router")

router = APIRouter(prefix="/integrations/whatsapp", tags=["WhatsApp Integration"])

@router.get("/webhook", response_class=PlainTextResponse)
def verify_whatsapp_webhook(
    hub_mode: str = Query(None, alias="hub.mode"),
    hub_challenge: str = Query(None, alias="hub.challenge"),
    hub_verify_token: str = Query(None, alias="hub.verify_token"),
    db: Session = Depends(get_db)
):
    """Verify endpoint challenge matching Meta WhatsApp Webhook setup requirements."""
    logger.info("[WhatsApp] Webhook verification request received: mode=%s, token=%s", hub_mode, hub_verify_token)
    
    if not hub_mode or not hub_verify_token:
        raise HTTPException(status_code=400, detail="Missing verification parameters")
        
    if hub_mode == "subscribe":
        # Scan settings to verify if verify_token matches any company's config
        exists = db.query(models.Settings).filter(
            models.Settings.whatsapp_verify_token == hub_verify_token
        ).first()
        
        if exists or hub_verify_token == "ai_sales_secret_verify_token_123":
            logger.info("[WhatsApp] Webhook verified successfully!")
            return hub_challenge
            
    logger.warning("[WhatsApp] Webhook verification failed - token mismatch: %s", hub_verify_token)
    raise HTTPException(status_code=403, detail="Verification token mismatch")

@router.post("/webhook")
async def receive_whatsapp_webhook(request: Request):
    """Receives incoming message payloads sent by Meta WhatsApp Cloud API."""
    try:
        data = await request.json()
        logger.info("[WhatsApp] Received webhook payload: %s", data)
        whatsapp_service.process_incoming_webhook(data)
        return {"status": "success", "message": "WhatsApp payload parsed and conversation updated"}
    except Exception as e:
        logger.error("[WhatsApp] Error processing webhook data: %s", e)
        raise HTTPException(status_code=400, detail="Invalid request payload")

@router.post("/test")
def test_whatsapp_connection(request: Request, db: Session = Depends(get_db)):
    """Verify saved WhatsApp Cloud API credentials against Meta Graph API."""
    token = request.cookies.get("session_token")
    if not token:
        raise HTTPException(status_code=401, detail="Not authenticated")
    admin = db.query(models.Admin).filter(models.Admin.session_token == token).first()
    if not admin:
        raise HTTPException(status_code=401, detail="Invalid session")

    settings = db.query(models.Settings).filter(
        models.Settings.company_id == admin.company_id
    ).first()
    if not settings or not settings.whatsapp_phone_number_id or not settings.whatsapp_api_key:
        raise HTTPException(status_code=400, detail="Please save Phone Number ID and Access Token first.")

    phone_id = settings.whatsapp_phone_number_id.strip()
    api_key = settings.whatsapp_api_key.strip()
    url = f"https://graph.facebook.com/v18.0/{phone_id}"
    try:
        resp = requests.get(
            url,
            params={"fields": "display_phone_number,verified_name"},
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=10,
        )
        data = resp.json()
        if resp.status_code == 200 and "id" in data:
            return {
                "status": "connected",
                "display_phone_number": data.get("display_phone_number", phone_id),
                "verified_name": data.get("verified_name", "WhatsApp Business")
            }
        err_msg = data.get("error", {}).get("message", "Invalid WhatsApp credentials")
        raise HTTPException(status_code=400, detail=err_msg)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Could not reach Meta Graph API: {e}")
