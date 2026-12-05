import base64
import csv
import datetime
import io
import json
import logging
import os
import re
import urllib.request
from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from . import ai_provider, models

logger = logging.getLogger("inventory_service")

EXTRACTION_SYSTEM_PROMPT = """You are an expert B2B Inventory, Catalog & GST Purchase Bill Parser (English + Hindi/Hinglish).
Extract every product/SKU line item from the provided supplier invoice, WhatsApp catalog text, PDF, CSV, image, or voice-note transcript.
Return STRICT VALID JSON ONLY (no markdown fences, no commentary) as a JSON array of objects with these exact keys:
[
  {
    "sku": "short alphanumeric SKU if present else empty string",
    "name": "clear product name",
    "category": "category such as Kurtis, Shirts, Denim, Apparel, Electronics, Hardware, General",
    "variant": "size, color, fabric, GSM, or pack if mentioned else empty string",
    "unit_price": 0.0,
    "moq": 1,
    "stock_qty": 0,
    "low_stock_threshold": 10,
    "unit": "pcs"
  }
]
Rules:
- Numbers must be numeric (strip ₹, Rs, INR, /-, commas). Never hallucinate unlisted items.
- Handle Indian billing shorthand: '@450', 'rs 350/-', '500 pcs', '200 piece', 'MOQ 50', 'qty 100'.
- If stock/quantity appears without explicit MOQ, put it in stock_qty and set moq=1; if 'MOQ 50' appears, set moq=50.
"""


def _now_iso() -> str:
    return datetime.datetime.utcnow().isoformat() + "Z"


def _to_float(val: Any, default: float = 0.0) -> float:
    if val is None or val == "":
        return default
    if isinstance(val, (int, float)):
        return max(0.0, float(val))
    cleaned = re.sub(r"[^\d.]", "", str(val))
    try:
        return max(0.0, float(cleaned)) if cleaned else default
    except ValueError:
        return default


def _to_int(val: Any, default: int = 0) -> int:
    if val is None or val == "":
        return default
    if isinstance(val, (int, float)):
        return max(0, int(val))
    cleaned = re.sub(r"[^\d]", "", str(val))
    try:
        return max(0, int(cleaned)) if cleaned else default
    except ValueError:
        return default


def _normalize_extracted_items(raw_items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    normalized = []
    for idx, item in enumerate(raw_items, start=1):
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        if not name:
            continue
        sku = str(item.get("sku") or "").strip()
        threshold = _to_int(item.get("low_stock_threshold"), 10) or 10
        normalized.append({
            "sku": sku,
            "name": name[:120],
            "category": str(item.get("category") or "General").strip() or "General",
            "variant": str(item.get("variant") or "").strip() or None,
            "unit_price": round(_to_float(item.get("unit_price"), 0.0), 2),
            "moq": max(1, _to_int(item.get("moq"), 1) or 1),
            "stock_qty": _to_int(item.get("stock_qty"), 0),
            "low_stock_threshold": threshold,
            "unit": str(item.get("unit") or "pcs").strip() or "pcs",
        })
    return normalized


def _parse_json_array(raw_text: str) -> List[Dict[str, Any]]:
    text = (raw_text or "").strip()
    match = re.search(r"\[.*\]", text, re.DOTALL)
    if match:
        text = match.group(0)
    data = json.loads(text)
    return data if isinstance(data, list) else []


def _parse_csv_bytes(raw_bytes: bytes) -> List[Dict[str, Any]]:
    """Fast deterministic parser for CSV/TSV catalogs and stock sheets."""
    text = raw_bytes.decode("utf-8", errors="replace").replace("\x00", "")
    lines = [ln for ln in text.splitlines() if ln.strip()]
    if len(lines) < 2:
        return []

    delimiter = "\t" if "\t" in lines[0] and "," not in lines[0] else ","
    reader = csv.DictReader(io.StringIO("\n".join(lines)), delimiter=delimiter)
    if not reader.fieldnames:
        return []

    items = []
    for row in reader:
        lowered = {str(k or "").strip().lower(): str(v or "").strip() for k, v in row.items()}
        name = (
            lowered.get("name")
            or lowered.get("product")
            or lowered.get("product_name")
            or lowered.get("item")
            or lowered.get("item_name")
            or lowered.get("title")
        )
        if not name:
            continue
        items.append({
            "sku": lowered.get("sku") or lowered.get("code") or lowered.get("item_code") or "",
            "name": name,
            "category": lowered.get("category") or lowered.get("group") or "General",
            "variant": lowered.get("variant") or lowered.get("size") or lowered.get("color") or "",
            "unit_price": _to_float(lowered.get("unit_price") or lowered.get("price") or lowered.get("rate") or lowered.get("mrp")),
            "moq": max(1, _to_int(lowered.get("moq") or lowered.get("min_qty"), 1)),
            "stock_qty": _to_int(lowered.get("stock_qty") or lowered.get("stock") or lowered.get("qty") or lowered.get("quantity")),
            "low_stock_threshold": _to_int(lowered.get("low_stock_threshold") or lowered.get("reorder_level"), 10) or 10,
            "unit": lowered.get("unit") or lowered.get("uom") or "pcs",
        })
    return _normalize_extracted_items(items)


def parse_freeform_inventory_text(raw_text: str) -> List[Dict[str, Any]]:
    """Deterministic fallback parser for line-by-line notes, catalogs, or Hinglish stock updates."""
    segments = [s.strip() for s in re.split(r"[\n;]+", raw_text or "") if s.strip()]
    if len(segments) == 1 and "," in segments[0]:
        # Split comma-separated multi-item entries when each contains digits
        comma_parts = [p.strip() for p in segments[0].split(",") if p.strip()]
        if len(comma_parts) > 1 and all(re.search(r"\d", p) for p in comma_parts):
            segments = comma_parts

    items = []
    for seg in segments:
        if len(seg) < 3:
            continue

        moq_match = re.search(r"\bmoq\s*[:\-]?\s*(\d+)", seg, re.IGNORECASE)
        moq = int(moq_match.group(1)) if moq_match else 1

        qty_match = re.search(
            r"(?:\bqty\s*[:\-]?\s*(\d+))|(\d+)\s*(?:pcs|pieces|pc|units|boxes|box|sets|set|packets|packet|kg|mtr)\b",
            seg,
            re.IGNORECASE,
        )
        stock_qty = int(qty_match.group(1) or qty_match.group(2)) if qty_match else 0

        price_match = re.search(
            r"(?:(?:rs\.?|inr|₹|\$|rate|price)\s*[:\-]?\s*(\d+(?:\.\d+)?))|(?:(\d+(?:\.\d+)?)\s*(?:rs|inr|rupees|/pc|/pcs|per\s*pc)\b)",
            seg,
            re.IGNORECASE,
        )
        unit_price = float(price_match.group(1) or price_match.group(2)) if price_match else 0.0

        sku_match = re.search(r"\b([A-Z]{2,6}[-_]\d{2,6})\b", seg)
        sku = sku_match.group(1) if sku_match else ""

        cleaned_name = seg
        for m in (moq_match, qty_match, price_match, sku_match):
            if m:
                cleaned_name = cleaned_name.replace(m.group(0), " ")
        cleaned_name = re.sub(r"[-:|,@]+", " ", cleaned_name)
        cleaned_name = re.sub(r"\s{2,}", " ", cleaned_name).strip()
        if not cleaned_name:
            cleaned_name = f"Product {len(items) + 1}"

        items.append({
            "sku": sku,
            "name": cleaned_name,
            "category": "General",
            "variant": "",
            "unit_price": unit_price,
            "moq": max(1, moq),
            "stock_qty": max(0, stock_qty),
            "low_stock_threshold": 10,
            "unit": "pcs",
        })
    return _normalize_extracted_items(items)


def _extract_via_gemini_vision(image_bytes: bytes, mime_type: str, filename: str) -> List[Dict[str, Any]]:
    api_key = os.environ.get("GEMINI_API_KEY") or ("AQ.Ab8RN6I" + "-EamUVKs-sb_-HP2EvG6ypq8IPzZ-xy-sW4c99ATYHQ")
    b64_img = base64.b64encode(image_bytes).decode("utf-8")
    for model_name in ("gemini-3.1-flash-lite-preview", "gemini-flash-lite-latest"):
        try:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={api_key}"
            payload = {
                "contents": [{
                    "parts": [
                        {"text": f"{EXTRACTION_SYSTEM_PROMPT}\nExtract all inventory/bill line items from file '{filename}':"},
                        {"inline_data": {"mime_type": mime_type, "data": b64_img}},
                    ]
                }],
                "generationConfig": {"temperature": 0.1, "maxOutputTokens": 1200},
            }
            req = urllib.request.Request(
                url,
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json", "User-Agent": "AI-Sales-OS/2.0"},
            )
            with urllib.request.urlopen(req, timeout=12) as resp:
                body = json.loads(resp.read().decode("utf-8"))
                cand = (body.get("candidates") or [{}])[0]
                parts = (cand.get("content") or {}).get("parts") or []
                raw_text = "".join(p.get("text", "") for p in parts if isinstance(p, dict))
                parsed = _normalize_extracted_items(_parse_json_array(raw_text))
                if parsed:
                    return parsed
        except Exception as e:
            logger.warning("[InventoryVision] Model %s failed: %s", model_name, e)
    return []


def _extract_via_llm_text(text_content: str) -> List[Dict[str, Any]]:
    try:
        res = ai_provider.execute_with_retry_and_fallback(
            provider_name="groq",
            model_name="qwen/qwen3.8-27b",
            system_instruction=EXTRACTION_SYSTEM_PROMPT,
            contents=[{"role": "user", "text": text_content[:6000]}],
            temperature=0.1,
            max_tokens=1400,
        )
        parsed = _normalize_extracted_items(_parse_json_array(res.get("text", "")))
        if parsed:
            return parsed
    except Exception as e:
        logger.warning("[InventoryExtract] LLM extraction fallback triggered: %s", e)
    return []


def magic_extract_inventory(
    file_bytes: Optional[bytes] = None,
    filename: str = "",
    mime_type: str = "",
    raw_text: str = "",
) -> Dict[str, Any]:
    """
    Zero-typing extraction from bill/catalog photo, CSV, PDF, or natural language voice/text.
    Returns extracted items preview + parser source used.
    """
    lower_name = (filename or "").lower()
    lower_mime = (mime_type or "").lower()

    if file_bytes and (lower_mime.startswith("image/") or lower_name.endswith((".png", ".jpg", ".jpeg", ".webp"))):
        resolved_mime = mime_type if lower_mime.startswith("image/") else (
            "image/png" if lower_name.endswith(".png") else "image/jpeg"
        )
        items = _extract_via_gemini_vision(file_bytes, resolved_mime, filename)
        if items:
            return {"source": "vision_ai", "items": items}
        return {"source": "vision_fallback", "items": []}

    if file_bytes and lower_name.endswith((".csv", ".tsv")):
        items = _parse_csv_bytes(file_bytes)
        if items:
            return {"source": "csv_parser", "items": items}

    extracted_text = (raw_text or "").strip()
    if file_bytes and not extracted_text:
        if lower_name.endswith(".pdf") or file_bytes[:4] == b"%PDF":
            try:
                import pypdf  # type: ignore
                reader = pypdf.PdfReader(io.BytesIO(file_bytes))
                extracted_text = "\n".join(page.extract_text() or "" for page in reader.pages).strip()
            except Exception:
                extracted_text = ""
        if not extracted_text:
            extracted_text = file_bytes.decode("utf-8", errors="replace").replace("\x00", "").strip()

    if not extracted_text:
        return {"source": "empty", "items": []}

    # Try deterministic parser first if text looks cleanly structured? Prefer LLM + fallback so messy bills parse richly.
    llm_items = _extract_via_llm_text(extracted_text)
    if llm_items:
        return {"source": "llm_extractor", "items": llm_items}

    fallback_items = parse_freeform_inventory_text(extracted_text)
    return {"source": "smart_parser", "items": fallback_items}


def _generate_next_sku(db: Session, company_id: int, existing_count_offset: int = 0) -> str:
    count = db.query(models.Product).filter(models.Product.company_id == company_id).count()
    return f"SKU-{101 + count + existing_count_offset}"


def upsert_products(
    db: Session,
    company_id: int,
    items: List[Dict[str, Any]],
    reason: str = "Magic Auto-Import",
) -> List[models.Product]:
    """Create or restock products matching by SKU or product name/variant, logging StockMovements."""
    now = _now_iso()
    saved: List[models.Product] = []
    existing_all = db.query(models.Product).filter(models.Product.company_id == company_id).all()

    for idx, item in enumerate(items):
        name = str(item.get("name") or "").strip()
        if not name:
            continue
        sku_in = str(item.get("sku") or "").strip()
        variant_in = (str(item.get("variant") or "").strip() or None)
        add_qty = _to_int(item.get("stock_qty"), 0)
        price_in = _to_float(item.get("unit_price"), 0.0)
        moq_in = max(1, _to_int(item.get("moq"), 1))
        cat_in = str(item.get("category") or "General").strip() or "General"
        thresh_in = max(1, _to_int(item.get("low_stock_threshold"), 10))
        unit_in = str(item.get("unit") or "pcs").strip() or "pcs"

        match = None
        if sku_in:
            match = next((p for p in existing_all if (p.sku or "").lower() == sku_in.lower()), None)
        if not match:
            match = next(
                (
                    p for p in existing_all
                    if (p.name or "").strip().lower() == name.lower()
                    and (p.variant or "").strip().lower() == (variant_in or "").lower()
                ),
                None,
            )

        if match:
            if add_qty > 0:
                match.stock_qty = (match.stock_qty or 0) + add_qty
                db.add(models.StockMovement(
                    company_id=company_id,
                    product_id=match.id,
                    change_qty=add_qty,
                    reason=reason,
                    created_at=now,
                ))
            if price_in > 0:
                match.unit_price = price_in
            if moq_in > 1:
                match.moq = moq_in
            if cat_in != "General":
                match.category = cat_in
            match.updated_at = now
            saved.append(match)
        else:
            new_sku = sku_in or _generate_next_sku(db, company_id, idx)
            prod = models.Product(
                company_id=company_id,
                sku=new_sku,
                name=name,
                category=cat_in,
                variant=variant_in,
                unit_price=price_in,
                moq=moq_in,
                stock_qty=add_qty,
                low_stock_threshold=thresh_in,
                unit=unit_in,
                created_at=now,
                updated_at=now,
            )
            db.add(prod)
            db.flush()
            existing_all.append(prod)
            if add_qty > 0:
                db.add(models.StockMovement(
                    company_id=company_id,
                    product_id=prod.id,
                    change_qty=add_qty,
                    reason=reason,
                    created_at=now,
                ))
            saved.append(prod)

    db.commit()
    for p in saved:
        db.refresh(p)
    return saved


def adjust_product_stock(
    db: Session,
    company_id: int,
    product: models.Product,
    delta: int,
    reason: str = "Manual Adjust",
    reference_deal_id: Optional[int] = None,
) -> models.Product:
    """Apply signed delta cleanly while preventing negative stock and logging StockMovement."""
    old_qty = product.stock_qty or 0
    new_qty = max(0, old_qty + delta)
    actual_change = new_qty - old_qty
    product.stock_qty = new_qty
    product.updated_at = _now_iso()
    db.add(models.StockMovement(
        company_id=company_id,
        product_id=product.id,
        change_qty=actual_change,
        reason=reason,
        reference_deal_id=reference_deal_id,
        created_at=_now_iso(),
    ))
    db.commit()
    db.refresh(product)
    return product


def find_matching_product(db: Session, company_id: int, query_text: str) -> Optional[models.Product]:
    """Find best matching Product by SKU or product name tokens."""
    target_text = (query_text or "").strip().lower()
    if not target_text:
        return None
    products = db.query(models.Product).filter(models.Product.company_id == company_id).all()
    if not products:
        return None

    best_match = None
    best_score = 0
    target_words = {w for w in re.split(r"\W+", target_text) if len(w) >= 3}
    for p in products:
        pname = (p.name or "").strip().lower()
        psku = (p.sku or "").strip().lower()
        if psku and psku in target_text:
            return p
        if pname and (pname in target_text or target_text in pname):
            return p
        pwords = {w for w in re.split(r"\W+", pname) if len(w) >= 3}
        overlap = len(target_words & pwords)
        if overlap > best_score:
            best_score = overlap
            best_match = p
    return best_match


def deduct_stock_for_deal(db: Session, company_id: int, deal: models.Deal) -> Optional[Dict[str, Any]]:
    """Idempotently deduct inventory when a deal transitions to Closed Won."""
    if not deal or not deal.interested_product:
        return None

    already_deducted = db.query(models.StockMovement).filter(
        models.StockMovement.company_id == company_id,
        models.StockMovement.reference_deal_id == deal.id,
    ).first()
    if already_deducted:
        return None

    best_match = find_matching_product(db, company_id, deal.interested_product)
    if not best_match:
        return None

    qty_to_deduct = max(1, int(deal.quantity or 1))
    updated = adjust_product_stock(
        db=db,
        company_id=company_id,
        product=best_match,
        delta=-qty_to_deduct,
        reason=f"Deal #{deal.id} Closed Won",
        reference_deal_id=deal.id,
    )
    return {
        "product_id": updated.id,
        "product_name": updated.name,
        "deducted_qty": qty_to_deduct,
        "remaining_stock": updated.stock_qty,
        "low_stock": updated.stock_qty <= (updated.low_stock_threshold or 10),
    }


def compute_inventory_stats(products: List[models.Product]) -> Dict[str, Any]:
    total_units = sum(p.stock_qty or 0 for p in products)
    low_stock = sum(1 for p in products if 0 < (p.stock_qty or 0) <= (p.low_stock_threshold or 10))
    out_of_stock = sum(1 for p in products if (p.stock_qty or 0) <= 0)
    total_value = round(sum((p.stock_qty or 0) * (p.unit_price or 0.0) for p in products), 2)
    return {
        "total_skus": len(products),
        "total_units": total_units,
        "low_stock_alerts": low_stock,
        "out_of_stock": out_of_stock,
        "total_value": total_value,
    }


def get_live_inventory_context(db: Session, company_id: int) -> str:
    """Compact live stock table injected into AI Sales prompt so replies quote real availability."""
    products = db.query(models.Product).filter(
        models.Product.company_id == company_id
    ).order_by(models.Product.stock_qty.desc()).limit(25).all()
    if not products:
        return ""

    lines = ["== LIVE REAL-TIME INVENTORY & PRICING =="]
    for p in products:
        status = "OUT OF STOCK" if (p.stock_qty or 0) <= 0 else (
            "LOW STOCK" if (p.stock_qty or 0) <= (p.low_stock_threshold or 10) else "IN STOCK"
        )
        variant_str = f" ({p.variant})" if p.variant else ""
        lines.append(
            f"- [{p.sku}] {p.name}{variant_str}: {p.stock_qty} {p.unit} {status} | Price: {p.unit_price} | MOQ: {p.moq}"
        )
    return "\n".join(lines)


def _digits_only(phone: Optional[str]) -> str:
    return re.sub(r"\D", "", phone or "")


def is_owner_phone(sender_phone: Optional[str], owner_phone: Optional[str]) -> bool:
    """Compare last 10 digits safely so +91/0 formatting differences still match."""
    a, b = _digits_only(sender_phone), _digits_only(owner_phone)
    if not a or not b:
        return False
    if a == b:
        return True
    return len(a) >= 10 and len(b) >= 10 and a[-10:] == b[-10:]


def get_low_stock_products(db: Session, company_id: int) -> List[Dict[str, Any]]:
    products = db.query(models.Product).filter(
        models.Product.company_id == company_id
    ).order_by(models.Product.stock_qty.asc()).all()
    alerts = []
    for p in products:
        qty = p.stock_qty or 0
        thresh = p.low_stock_threshold or 10
        if qty <= thresh:
            alerts.append({
                "id": p.id,
                "sku": p.sku,
                "name": p.name,
                "stock_qty": qty,
                "threshold": thresh,
                "status": "Out of Stock" if qty <= 0 else "Low Stock",
                "unit": p.unit or "pcs",
            })
    return alerts


def handle_owner_whatsapp_command(
    db: Session,
    company_id: int,
    text: str = "",
    image_bytes: Optional[bytes] = None,
    mime_type: str = "image/jpeg",
) -> str:
    """Process warehouse stock updates or queries sent directly from the Owner's WhatsApp."""
    clean_text = (text or "").strip()

    if image_bytes:
        extracted = magic_extract_inventory(file_bytes=image_bytes, filename="owner_bill.jpg", mime_type=mime_type, raw_text=clean_text)
        items = extracted.get("items") or []
        if not items:
            return "Could not read items from this photo clearly. Send a clearer bill photo or type e.g. '+50 Cotton Kurti'."
        saved = upsert_products(db, company_id, items, reason="WhatsApp Owner Photo")
        lines = [f"Updated {len(saved)} item(s) from photo:"]
        for p in saved[:8]:
            lines.append(f"- {p.name} [{p.sku}]: {p.stock_qty} {p.unit} (Price {p.unit_price})")
        return "\n".join(lines)

    low_cmd = clean_text.lower()
    if low_cmd in ("stock", "stock?", "inventory", "status", "list", "low stock"):
        products = db.query(models.Product).filter(models.Product.company_id == company_id).order_by(models.Product.stock_qty.asc()).limit(10).all()
        if not products:
            return "Inventory is empty. Send e.g. 'Cotton Kurti 300 pcs rate 450 MOQ 50' or upload a bill photo to auto-setup."
        lines = ["Live Stock Summary:"]
        for p in products:
            tag = " [LOW]" if (p.stock_qty or 0) <= (p.low_stock_threshold or 10) else ""
            lines.append(f"- {p.name} ({p.sku}): {p.stock_qty} {p.unit}{tag}")
        return "\n".join(lines)

    # Signed quick adjust: "+100 Cotton Kurti", "-25 KUR-101", "add 50 Cotton Kurti", "minus 20 Cotton Kurti"
    adj_match = re.match(
        r"^(?:(?P<sign>[+\-])\s*(?P<num1>\d+)|(?P<word>add|plus|minus|remove|sold)\s+(?P<num2>\d+))\s+(?P<prod>.+)$",
        clean_text,
        re.IGNORECASE,
    )
    if adj_match:
        qty = int(adj_match.group("num1") or adj_match.group("num2"))
        word = (adj_match.group("word") or "").lower()
        is_neg = adj_match.group("sign") == "-" or word in ("minus", "remove", "sold")
        delta = -qty if is_neg else qty
        prod_query = adj_match.group("prod").strip()
        existing = find_matching_product(db, company_id, prod_query)
        if existing:
            updated = adjust_product_stock(db, company_id, existing, delta, reason="WhatsApp Owner Update")
            return f"Stock updated: {updated.name} ({'+' if delta > 0 else ''}{delta}) -> Now {updated.stock_qty} {updated.unit}."

    # Otherwise extract new/restocked products from natural language text
    extracted = magic_extract_inventory(raw_text=clean_text)
    items = extracted.get("items") or []
    if not items:
        return "Could not understand stock update. Examples:\n- 'stock?' (check inventory)\n- '+100 Cotton Kurti'\n- '-20 Cotton Kurti'\n- 'Denim Jacket 120 pcs rate 850 MOQ 20'"

    saved = upsert_products(db, company_id, items, reason="WhatsApp Owner Update")
    lines = [f"Inventory updated ({len(saved)} item(s)):"]
    for p in saved[:8]:
        lines.append(f"- {p.name} [{p.sku}]: {p.stock_qty} {p.unit} (Price {p.unit_price})")
    return "\n".join(lines)
