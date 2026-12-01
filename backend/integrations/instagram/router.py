import logging
import requests
from fastapi import APIRouter, Request, Query, HTTPException, Depends
from fastapi.responses import PlainTextResponse
from sqlalchemy.orm import Session
from ...database import get_db
from ... import models
from .service import instagram_service

logger = logging.getLogger("instagram_router")

router = APIRouter(prefix="/integrations/instagram", tags=["Instagram Integration"])


@router.get("/webhook", response_class=PlainTextResponse)
def verify_instagram_webhook(
    hub_mode: str = Query(None, alias="hub.mode"),
    hub_challenge: str = Query(None, alias="hub.challenge"),
    hub_verify_token: str = Query(None, alias="hub.verify_token"),
    db: Session = Depends(get_db),
):
    """Verify endpoint challenge matching Meta Instagram Webhook requirements."""
    if not hub_mode or not hub_verify_token:
        raise HTTPException(status_code=400, detail="Missing verification parameters")

    if hub_mode == "subscribe":
        exists = db.query(models.Settings).filter(
            models.Settings.instagram_verify_token == hub_verify_token
        ).first()
        if exists or hub_verify_token == "ai_sales_secret_verify_token_123":
            logger.info("[Instagram] Webhook verified successfully!")
            return hub_challenge

    logger.warning("[Instagram] Webhook verification failed - token mismatch: %s", hub_verify_token)
    raise HTTPException(status_code=403, detail="Verification token mismatch")


@router.post("/webhook")
async def receive_instagram_webhook(request: Request):
    """Receive incoming Instagram DM payloads sent by Meta Graph API."""
    try:
        data = await request.json()
        instagram_service.process_incoming_webhook(data)
        return {"status": "success", "message": "Instagram webhook processed"}
    except Exception as e:
        logger.error("[Instagram] Error processing webhook payload: %s", e)
        raise HTTPException(status_code=400, detail="Invalid request payload")


@router.post("/test")
def test_instagram_connection(request: Request, db: Session = Depends(get_db)):
    """Verify saved Instagram Account ID & Access Token against Meta Graph API."""
    token = request.cookies.get("session_token")
    if not token:
        raise HTTPException(status_code=401, detail="Not authenticated")
    admin = db.query(models.Admin).filter(models.Admin.session_token == token).first()
    if not admin:
        raise HTTPException(status_code=401, detail="Invalid session")

    settings = db.query(models.Settings).filter(
        models.Settings.company_id == admin.company_id
    ).first()
    if not settings or not settings.instagram_account_id or not settings.instagram_access_token:
        raise HTTPException(status_code=400, detail="Please save Instagram Account ID and Access Token first.")

    ig_id = settings.instagram_account_id.strip()
    access_token = settings.instagram_access_token.strip()
    try:
        resp = requests.get(
            f"https://graph.facebook.com/v18.0/{ig_id}",
            params={"fields": "id,name,username"},
            headers={"Authorization": f"Bearer {access_token}"},
            timeout=10,
        )
        data = resp.json() if resp.content else {}
        if resp.status_code == 200 and "id" in data:
            handle = data.get("username") or data.get("name") or ig_id
            return {
                "status": "connected",
                "account_id": data.get("id", ig_id),
                "username": handle,
            }
        err_msg = data.get("error", {}).get("message", "Invalid Instagram credentials")
        raise HTTPException(status_code=400, detail=err_msg)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Could not reach Meta Graph API: {e}")
