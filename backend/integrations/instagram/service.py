import asyncio
import datetime
import logging
import requests
from sqlalchemy.orm import Session
from ... import models
from ...database import SessionLocal
from ...ai_service import generate_sales_reply
from ...ws_manager import manager

logger = logging.getLogger("instagram_service")


class InstagramService:
    """Handles Meta Instagram Messaging DM webhook ingestion and Graph API replies."""

    def send_instagram_message(
        self,
        db: Session,
        settings: models.Settings,
        recipient_igsid: str,
        text: str,
    ) -> bool:
        """Send an Instagram DM reply via Meta Graph API."""
        if not settings.instagram_account_id or not settings.instagram_access_token:
            logger.error(
                "[Instagram] Missing configuration (Account ID or Access Token) for company %d",
                settings.company_id,
            )
            return False

        ig_id = settings.instagram_account_id.strip()
        token = settings.instagram_access_token.strip()
        recipient_id = (recipient_igsid or "").strip()
        if not recipient_id:
            return False

        url = f"https://graph.facebook.com/v18.0/{ig_id}/messages"
        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        }
        payload = {
            "messaging_type": "RESPONSE",
            "recipient": {"id": recipient_id},
            "message": {"text": text},
        }

        try:
            logger.info("[Instagram] Sending DM to %s via IG Account %s", recipient_id, ig_id)
            resp = requests.post(url, json=payload, headers=headers, timeout=10)
            res_data = resp.json() if resp.content else {}
            if resp.status_code == 200 or "message_id" in res_data:
                logger.info("[Instagram] DM sent cleanly to %s", recipient_id)
                return True
            logger.error("[Instagram] Error response from Meta: %s", res_data)
            return False
        except Exception as e:
            logger.error("[Instagram] Failed to send API request: %s", e)
            return False

    def _resolve_sender_name(self, sender_id: str, access_token: str) -> str:
        """Best-effort lookup of Instagram user name/username."""
        try:
            resp = requests.get(
                f"https://graph.facebook.com/v18.0/{sender_id}",
                params={"fields": "name,username"},
                headers={"Authorization": f"Bearer {access_token}"},
                timeout=3,
            )
            if resp.status_code == 200:
                info = resp.json()
                return info.get("name") or info.get("username") or f"IG User {sender_id[-4:]}"
        except Exception:
            pass
        return f"IG User {sender_id[-4:]}"

    def _emit_ws(self, payload: dict):
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            loop = None
        if loop and loop.is_running():
            loop.create_task(manager.broadcast_to_admins(payload))

    def process_incoming_webhook(self, data: dict):
        """Parse Meta Instagram Messaging webhook payloads and route into CRM conversations."""
        if data.get("object") != "instagram":
            return

        for entry in data.get("entry", []):
            entry_account_id = str(entry.get("id") or "").strip()
            for event in entry.get("messaging", []):
                msg_obj = event.get("message") or {}
                if msg_obj.get("is_echo"):
                    continue

                sender_id = str((event.get("sender") or {}).get("id") or "").strip()
                recipient_id = str((event.get("recipient") or {}).get("id") or "").strip()
                body = (msg_obj.get("text") or "").strip()
                if not sender_id or not body:
                    continue

                lookup_ids = [i for i in (entry_account_id, recipient_id) if i]
                if not lookup_ids:
                    continue

                db = SessionLocal()
                try:
                    settings = db.query(models.Settings).filter(
                        models.Settings.instagram_account_id.in_(lookup_ids)
                    ).first()
                    if not settings:
                        logger.warning("[Instagram Webhook] Unknown account IDs: %s", lookup_ids)
                        continue

                    company_id = settings.company_id
                    customer = db.query(models.Customer).filter(
                        models.Customer.instagram_id == sender_id,
                        models.Customer.company_id == company_id,
                    ).first()

                    if not customer:
                        display_name = self._resolve_sender_name(sender_id, settings.instagram_access_token or "")
                        customer = models.Customer(
                            company_id=company_id,
                            name=display_name,
                            instagram_id=sender_id,
                        )
                        db.add(customer)
                        db.commit()
                        db.refresh(customer)

                    conversation = db.query(models.Conversation).filter(
                        models.Conversation.customer_id == customer.id,
                        models.Conversation.channel == "Instagram",
                    ).first()

                    if not conversation:
                        deal = models.Deal(
                            company_id=company_id,
                            customer_id=customer.id,
                            stage="New Inquiry",
                        )
                        db.add(deal)
                        db.commit()
                        db.refresh(deal)

                        conversation = models.Conversation(
                            customer_id=customer.id,
                            deal_id=deal.id,
                            channel="Instagram",
                            status="Open",
                            is_ai_managed=True,
                            unread=True,
                        )
                        db.add(conversation)
                        db.commit()
                        db.refresh(conversation)

                    iso_time = datetime.datetime.utcnow().isoformat() + "Z"
                    new_msg = models.Message(
                        conversation_id=conversation.id,
                        sender="customer",
                        text=body,
                        timestamp=iso_time,
                    )
                    db.add(new_msg)
                    conversation.unread = True
                    conversation.last_message_text = body[:120] + ("..." if len(body) > 120 else "")
                    conversation.last_message_time = iso_time
                    conversation.status = "Open"
                    db.commit()
                    db.refresh(new_msg)

                    self._emit_ws({
                        "type": "new_message",
                        "conversation_id": conversation.id,
                        "customer_id": customer.id,
                        "message": {
                            "id": new_msg.id,
                            "sender": new_msg.sender,
                            "text": new_msg.text,
                            "timestamp": new_msg.timestamp,
                        },
                    })

                    if conversation.is_ai_managed and settings.ai_enabled:
                        reply_text = generate_sales_reply(settings, customer, conversation, body, db=db)
                        should_save = True
                        if settings.ai_auto_send:
                            should_save = self.send_instagram_message(db, settings, sender_id, reply_text)

                        if should_save:
                            ai_msg = models.Message(
                                conversation_id=conversation.id,
                                sender="ai" if settings.ai_auto_send else "ai_draft",
                                text=reply_text,
                                timestamp=datetime.datetime.utcnow().isoformat() + "Z",
                            )
                            db.add(ai_msg)
                            if settings.ai_auto_send:
                                conversation.status = "Replied"
                                conversation.last_message_text = reply_text[:120]
                            else:
                                conversation.status = "Open"
                            conversation.last_message_time = ai_msg.timestamp
                            db.commit()
                            db.refresh(ai_msg)

                            self._emit_ws({
                                "type": "new_message",
                                "conversation_id": conversation.id,
                                "customer_id": customer.id,
                                "message": {
                                    "id": ai_msg.id,
                                    "sender": ai_msg.sender,
                                    "text": ai_msg.text,
                                    "timestamp": ai_msg.timestamp,
                                },
                            })
                except Exception as e:
                    logger.error("[Instagram Webhook] Error processing payload: %s", e)
                    db.rollback()
                finally:
                    db.close()


instagram_service = InstagramService()
