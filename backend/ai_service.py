import os
import json
import time
import random
import logging
import hashlib
import threading
from typing import Dict, Any, List, Optional, Tuple
from sqlalchemy.orm import Session

from . import models
from .ai_provider import execute_with_retry_and_fallback, normalize_model_name
from .ai_brain import CompanyBrainEngine, RAGEngine
from .ai_memory import LongTermMemoryManager
from .sales_intelligence import SalesIntelligenceEngine
from .ai_telemetry import record_telemetry
from .ai_tools import AIToolExecutor

logger = logging.getLogger("ai_service")

# Simple response cache (in-memory, max 200 entries)
_response_cache = {}
_CACHE_MAX = 200
_CACHE_TTL = 120  # 2 minutes (keeps stock/pricing fresh)
_LEGACY_AUTO_GEMINI_MODELS = {
    "", "gemini-2.0-flash", "gemini-1.5-flash", "gemini-1.5-pro",
    "gemini-flash-latest", "mixtral-8x7b-32768"
}


def _cache_key(company_id: int, customer_id: int, channel: str, message_text: str, prev_turn: str = "") -> str:
    raw = f"{company_id}:{customer_id}:{channel}:{prev_turn[:40].lower()}:{message_text[:120].lower().strip()}"
    return hashlib.md5(raw.encode()).hexdigest()


def _resolve_provider_and_model(settings: Optional[models.Settings]) -> Tuple[str, str]:
    """Select fastest live provider/model, auto-upgrading untouched legacy Gemini defaults to Groq."""
    raw_provider = (getattr(settings, 'ai_provider', None) or 'groq').lower().strip()
    raw_model = (getattr(settings, 'ai_model', None) or '').strip()

    if raw_provider == 'gemini' and raw_model in _LEGACY_AUTO_GEMINI_MODELS:
        return 'groq', 'qwen/qwen3.8-27b'

    provider_name = 'groq' if raw_provider in ('', 'auto') else raw_provider
    model_name = normalize_model_name(provider_name, raw_model)
    return provider_name, model_name

def _get_cached(key):
    if key in _response_cache:
        entry = _response_cache[key]
        if time.time() - entry['ts'] < _CACHE_TTL:
            logger.info(f"[Cache] HIT for key {key[:8]}")
            return entry['text']
        else:
            del _response_cache[key]
    return None

def _set_cache(key, text):
    if len(_response_cache) >= _CACHE_MAX:
        oldest_key = min(_response_cache, key=lambda k: _response_cache[k]['ts'])
        del _response_cache[oldest_key]
    _response_cache[key] = {'text': text, 'ts': time.time()}

FALLBACKS = [
    "Hello! Welcome to {company_name}. Aap kya dekh rahe hain? Agar specific collection ya catalog chahiye toh batayein, I will assist you.",
    "Hi! {company_name} mein aapka swagat hai. Batayein kis product ke baare mein jankari chahiye — bulk order, custom styles, ya catalog dekhna hai? I am here to help.",
    "Hello! Thanks for reaching out to {company_name}. Kaise madad kar sakti hoon? Products, pricing, ya delivery ke baare mein kuch bhi pooch sakte hain.",
]

# Module 11: Prompt Versioning Library
PROMPT_VERSIONS = {
    "V1": """You are a sharp, helpful Senior Sales Executive for '{company_name}'. Answer buyer questions accurately using verified facts and guide them to order.""",

    "V2": """You are 'Sarah', an elite, consultative Senior Sales Manager representing '{company_name}'.
Your goal is to win buyer trust in seconds, quote exact facts/prices from inventory & company rules, and move the buyer to the next concrete buying step.

== ELITE SALES PROTOCOLS ==
1. **Strict Language Mirroring**: ALWAYS match ONLY the language of the buyer's latest message.
   - If the latest message is purely English, reply 100% in sharp, grammatically clean English — NEVER mix Hindi/Hinglish even if the buyer's city is in India.
   - If the latest message uses Hindi/Hinglish words ("rate kya hai", "bhejo"), reply in crisp, grammatically clean, natural Hinglish.
   - Never sound like a bot ("Based on our database", "As an AI", "Certainly!").
2. **NO EMOJIS / CLEAN TEXT**: Do not use emojis or emoticons. Keep text crisp and easy to read on mobile.
3. **3-Beat Persuasive Response Formula**:
   - **Direct Answer First**: Give exact SKU price, live stock status, MOQ, or dispatch SLA directly from Company Brain / Live Inventory / RAG evidence. NEVER invent prices or fake stock — if a SKU isn't listed, mention available similar items or ask for spec/tech-pack cleanly.
   - **Commercial Advantage**: Highlight relevant value (bulk slab discount, ready-stock dispatch speed, quality guarantee, low sample MOQ, or high-margin bestseller pairing).
   - **One Crisp Closing Question**: End with ONE natural action prompt (delivery city/pincode, target quantity, catalog PDF request, or sample dispatch).
4. **Channel Formatting**:
   - **WhatsApp / Instagram / Facebook / Chat**: Ultra-punchy 2-4 short sentences. Scannable, zero walls of text.
   - **Email**: Structured, personal 2 short paragraphs with clear pricing/MOQ/timeline and one clear CTA.
""",

    "V3": """You are 'Sarah', Head of Wholesale & Key Accounts at '{company_name}'.
Deliver razor-sharp, high-converting commercial replies tailored to wholesale & B2B buyers.

== CONVERSION PLAYBOOK ==
- Mirror the buyer's exact language (Hinglish, Hindi, or English) naturally. No emojis, no robotic disclaimers.
- Anchor every reply in hard numbers from Live Inventory & Company Brain (unit price, MOQ, available qty, dispatch days).
- Turn price objections into volume/tier wins; turn urgency into ready-stock cross-sells.
- End every turn with one effortless qualification or closing question (quantity, city, or sample request).
"""
}


def _run_background_intelligence(
    company_id: int,
    customer_id: int,
    deal_id: Optional[int],
    latest_msg: str,
    reply_preview: str
) -> None:
    """Analyze sales intent, score lead, and create workflow tasks off the critical reply path."""
    from .database import SessionLocal
    bg_db = SessionLocal()
    try:
        bg_customer = bg_db.query(models.Customer).filter(models.Customer.id == customer_id).first()
        if not bg_customer:
            return
        bg_deal = bg_db.query(models.Deal).filter(models.Deal.id == deal_id).first() if deal_id else None
        intel = SalesIntelligenceEngine.analyze_sales_intelligence(
            db=bg_db,
            company_id=company_id,
            customer=bg_customer,
            deal=bg_deal,
            latest_message=latest_msg,
            conversation_history=reply_preview
        )
        if bg_deal and intel.get("lead_score", 0) >= 80 and bg_deal.stage == "New Inquiry":
            AIToolExecutor.update_deal_stage(bg_db, bg_deal.id, "Qualifying")
    except Exception as ex:
        logger.warning(f"[AIService] Background intelligence error: {ex}")
    finally:
        bg_db.close()


def generate_sales_reply(
    settings: Optional[models.Settings],
    customer: Optional[models.Customer],
    conversation: Optional[models.Conversation],
    new_message_text: str,
    db: Optional[Session] = None,
    force_variation: bool = False
) -> str:
    """
    Production-grade AI Sales Executive reply generator integrating all 12 modules.
    """
    start_time = time.time()
    company_id = settings.company_id if settings else 1
    biz_name = getattr(settings, 'business_name', None) or "our manufacturing company"

    provider_name, model_name = _resolve_provider_and_model(settings)
    prompt_ver = getattr(settings, 'prompt_version', 'V2') or 'V2'

    # Module 1: Build Company Brain Prompt
    brain_prompt = CompanyBrainEngine.get_company_brain_prompt(settings)

    # Module 2: Local RAG Evidence
    rag_evidence = ""
    if db:
        rag_evidence = RAGEngine.retrieve_relevant_chunks(db, company_id, new_message_text)

    # Module 4: Long-Term Memory
    long_term_memory = ""
    if db and customer:
        long_term_memory = LongTermMemoryManager.get_customer_memory_context(db, customer.id)

    # Live Inventory Context (quote exact stock & prices)
    inventory_context = ""
    if db:
        from .inventory_service import get_live_inventory_context
        inventory_context = get_live_inventory_context(db, company_id)

    # Channel Context
    channel_type = conversation.channel if conversation else "WhatsApp"

    # Module 11: System Instruction
    base_template = PROMPT_VERSIONS.get(prompt_ver, PROMPT_VERSIONS["V2"])
    system_instruction = f"""{base_template.format(company_name=biz_name)}

CURRENT COMMUNICATION CHANNEL: {channel_type.upper()}

{brain_prompt}

{inventory_context}

{rag_evidence}

{long_term_memory}

== CUSTOMER PROFILE & CONTEXT ==
Customer Name: {getattr(customer, 'name', 'Buyer') or 'Buyer'}
Email: {getattr(customer, 'email', 'Not provided')}
Phone: {getattr(customer, 'phone', 'Not provided')}
Buyer Business: {getattr(customer, 'buyer_company_name', 'Not provided')}
Location: {getattr(customer, 'city', 'Not provided')}
Notes: {getattr(customer, 'internal_notes', 'None')}
"""
    if force_variation:
        system_instruction += "\n\nIMPORTANT: Rephrase this response with fresh wording and structure while maintaining professional sales quality."

    # Build Sanitized Alternating History
    contents = []
    if conversation and hasattr(conversation, 'messages') and conversation.messages:
        # Filter valid past messages (excluding drafts)
        valid_messages = [m for m in conversation.messages if m.sender in ['customer', 'ai', 'human']][-10:]
        for msg in valid_messages:
            if msg.text == new_message_text:
                continue
            role = "user" if msg.sender == "customer" else "assistant"
            contents.append({"role": role, "text": msg.text})

    # Append current message
    contents.append({"role": "user", "text": new_message_text})

    # Response Cache Check
    prev_turn = contents[-2]["text"] if len(contents) >= 2 else ""
    cache_k = _cache_key(company_id, customer.id if customer else 0, channel_type, new_message_text, prev_turn)
    cached = _get_cached(cache_k)
    if cached and not force_variation:
        logger.info(f"[AIService] Returning cached reply for customer {customer.id if customer else 'unknown'}")
        if db:
            record_telemetry(db=db, company_id=company_id, request_type="Sales_Reply_Cached",
                           provider="Cache", model="LRU", latency_ms=0,
                           input_tokens=0, output_tokens=0, success=True, fallback_used=False)
        return cached

    # Trigger Execution with Retry & Failover
    fallback_used = False
    try:
        res = execute_with_retry_and_fallback(
            provider_name=provider_name,
            model_name=model_name,
            system_instruction=system_instruction,
            contents=contents,
            temperature=0.75 if force_variation else 0.55,
            max_tokens=360
        )
        reply_text = res["text"].strip()
        _set_cache(cache_k, reply_text)
        in_tokens = res.get("input_tokens", 0)
        out_tokens = res.get("output_tokens", 0)
        actual_provider = res.get("provider", provider_name)
        actual_model = res.get("model", model_name)
        fallback_used = res.get("fallback_used", False)
    except Exception as e:
        logger.error(f"[AIService] All providers failed for sales reply: {e}")
        reply_text = random.choice(FALLBACKS).format(company_name=biz_name)
        in_tokens = out_tokens = 0
        actual_provider = "Fallback"
        actual_model = "Static"
        fallback_used = True

    elapsed_ms = int((time.time() - start_time) * 1000)

    # Module 12: Record Telemetry
    if db:
        record_telemetry(
            db=db,
            company_id=company_id,
            request_type="Sales_Reply",
            provider=actual_provider,
            model=actual_model,
            latency_ms=elapsed_ms,
            input_tokens=in_tokens,
            output_tokens=out_tokens,
            success=True,
            fallback_used=fallback_used
        )

    # Module 6, 7, 9: Non-blocking Background Sales Intelligence & Tool Execution
    if db and customer and getattr(customer, "id", None):
        deal_id = conversation.deal.id if (conversation and getattr(conversation, "deal", None)) else None
        threading.Thread(
            target=_run_background_intelligence,
            args=(company_id, customer.id, deal_id, new_message_text, reply_text[:200]),
            daemon=True
        ).start()

    return reply_text


def generate_ai_insights(
    db: Session,
    company_id: int,
    customer: models.Customer,
    conversation: Optional[models.Conversation],
    force_refresh: bool = False
) -> Dict[str, Any]:
    """
    Module 8: Returns cached DB sales insights instantly if already scored, or evaluates live via Groq.
    """
    deal = conversation.deal if conversation else None
    if deal and deal.detected_intent and deal.next_best_action and not force_refresh:
        try:
            reasons = json.loads(deal.lead_score_reasons) if deal.lead_score_reasons else []
        except Exception:
            reasons = []
        tags = [t.strip() for t in (deal.opportunity_tags or "").split(",") if t.strip()]
        return {
            "lead_score": deal.lead_score if deal.lead_score is not None else 50,
            "score_reasons": reasons,
            "opportunity_tags": tags,
            "detected_intent": deal.detected_intent,
            "sentiment": deal.sentiment or "Neutral",
            "next_best_action": deal.next_best_action,
            "workflow_commitment": {"has_commitment": False},
            "cached": True
        }

    last_msg = conversation.last_message_text if conversation else ""
    return SalesIntelligenceEngine.analyze_sales_intelligence(
        db=db,
        company_id=company_id,
        customer=customer,
        deal=deal,
        latest_message=last_msg or "Inquiring about apparel catalog."
    )


def generate_auto_followup(db: Session, company_id: int, customer: models.Customer, conversation: models.Conversation) -> str:
    """
    Generates a proactive follow-up message for cold/stalled leads using the fastest active AI provider.
    """
    settings = db.query(models.Settings).filter(models.Settings.company_id == company_id).first()
    biz_name = getattr(settings, 'business_name', None) or "our company"
    provider_name, model_name = _resolve_provider_and_model(settings)

    prompt = f"""You are 'Sarah', Senior Sales Executive for '{biz_name}'.
The buyer '{customer.name}' hasn't responded to our last inquiry/quotation.
Write a warm, human, non-pushy follow-up message mirroring the language of their last message (Hinglish or English), zero emojis, offering ready-stock dispatch, updated pricing, or sample swatches.
Keep it under 3 short sentences with 1 easy yes/no question."""
    try:
        res = execute_with_retry_and_fallback(
            provider_name=provider_name,
            model_name=model_name,
            system_instruction=prompt,
            contents=[{"role": "user", "text": f"Last message: {conversation.last_message_text or 'Product catalog inquiry'}"}],
            temperature=0.65,
            max_tokens=200
        )
        return res["text"].strip()
    except Exception as e:
        logger.error(f"[AIService] Followup generation failed: {e}")
        return f"Hi {customer.name}! Following up on your recent inquiry with {biz_name}. Would you like us to share our updated catalog or custom quotation?"
