import datetime
import json
import logging
import re
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy.orm import Session

from . import ai_provider, inventory_service, models

logger = logging.getLogger("billing_service")

_ONES = [
    "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
    "Seventeen", "Eighteen", "Nineteen",
]
_TENS = [
    "", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"
]


def _two_digit_words(n: int) -> str:
    if n < 20:
        return _ONES[n]
    return f"{_TENS[n // 10]} {_ONES[n % 10]}".strip()


def _integer_to_indian_words(num: int) -> str:
    if num <= 0:
        return "Zero"
    parts: List[str] = []
    crore = num // 10_000_000
    num %= 10_000_000
    lakh = num // 100_000
    num %= 100_000
    thousand = num // 1_000
    num %= 1_000
    hundred = num // 100
    rest = num % 100

    if crore:
        parts.append(f"{_integer_to_indian_words(crore)} Crore")
    if lakh:
        parts.append(f"{_two_digit_words(lakh)} Lakh")
    if thousand:
        parts.append(f"{_two_digit_words(thousand)} Thousand")
    if hundred:
        parts.append(f"{_ONES[hundred]} Hundred")
    if rest:
        parts.append(_two_digit_words(rest))
    return " ".join(p for p in parts if p).strip()


def number_to_words(amount: float, currency: str = "INR") -> str:
    """Convert numeric total into Indian Rupees (Crore/Lakh) or Currency words."""
    val = max(0.0, round(float(amount or 0.0), 2))
    whole = int(val)
    frac = int(round((val - whole) * 100))
    cur = (currency or "INR").upper().strip()

    main_unit = "Rupees" if cur == "INR" else cur
    sub_unit = "Paise" if cur == "INR" else "Cents"

    words = f"{main_unit} {_integer_to_indian_words(whole)}"
    if frac > 0:
        words += f" and {_two_digit_words(frac)} {sub_unit}"
    return f"{words} Only"


def _now_iso() -> str:
    return datetime.datetime.utcnow().isoformat() + "Z"


def generate_next_invoice_number(
    db: Session,
    company_id: int,
    bill_type: str = "Tax Invoice",
    prefix_override: Optional[str] = None,
) -> str:
    """Generate sequential non-colliding bill number like INV-2026-0001."""
    bt = (bill_type or "Tax Invoice").lower()
    if prefix_override and prefix_override.strip():
        base_prefix = prefix_override.strip().upper()
        if "proforma" in bt:
            prefix = "PRO"
        elif "estimate" in bt or "quote" in bt:
            prefix = "EST"
        elif "credit" in bt:
            prefix = "CN"
        else:
            prefix = base_prefix
    else:
        prefix = "PRO" if "proforma" in bt else ("EST" if "estimate" in bt else ("CN" if "credit" in bt else "INV"))

    year = datetime.datetime.utcnow().year
    pattern = f"{prefix}-{year}-"
    existing = db.query(models.Invoice.invoice_number).filter(
        models.Invoice.company_id == company_id,
        models.Invoice.invoice_number.like(f"{pattern}%"),
    ).all()

    max_seq = 0
    for (inv_no,) in existing:
        m = re.search(r"(\d+)$", inv_no or "")
        if m:
            max_seq = max(max_seq, int(m.group(1)))

    return f"{pattern}{max_seq + 1:04d}"


def compute_invoice_totals(
    raw_items: List[Dict[str, Any]],
    discount_percent: float = 0.0,
    shipping_charge: float = 0.0,
    tax_mode: str = "cgst_sgst",
    round_off_enabled: bool = True,
    amount_paid: float = 0.0,
    currency: str = "INR",
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """Compute exact per-item GST taxes, CGST/SGST vs IGST split, round-off, and balance."""
    mode = (tax_mode or "cgst_sgst").lower().strip()
    disc_pct = max(0.0, min(100.0, float(discount_percent or 0.0)))
    ship = max(0.0, float(shipping_charge or 0.0))
    paid = max(0.0, float(amount_paid or 0.0))
    net_factor = max(0.0, 1.0 - (disc_pct / 100.0))

    computed_items: List[Dict[str, Any]] = []
    subtotal_after_item_disc = 0.0
    raw_tax_sum = 0.0

    for item in raw_items:
        name = str(item.get("name") or "").strip()
        if not name:
            continue
        qty = max(0.0, float(item.get("qty") or 0.0))
        unit_price = max(0.0, float(item.get("unit_price") or 0.0))
        item_disc_pct = max(0.0, min(100.0, float(item.get("discount_pct") or 0.0)))
        tax_rate = 0.0 if mode == "no_tax" else max(0.0, min(100.0, float(item.get("tax_rate") or 0.0)))

        gross = qty * unit_price
        taxable = gross * (1.0 - item_disc_pct / 100.0)
        line_tax = taxable * (tax_rate / 100.0)
        line_total = round(taxable + line_tax, 2)

        subtotal_after_item_disc += taxable
        raw_tax_sum += line_tax

        computed_items.append({
            "product_id": item.get("product_id"),
            "sku": (str(item.get("sku") or "").strip() or None),
            "name": name,
            "hsn_sac": (str(item.get("hsn_sac") or "").strip() or None),
            "unit": (str(item.get("unit") or "pcs").strip() or "pcs"),
            "qty": round(qty, 3),
            "unit_price": round(unit_price, 2),
            "discount_pct": round(item_disc_pct, 2),
            "tax_rate": round(tax_rate, 2),
            "tax_amount": round(line_tax, 2),
            "line_total": line_total,
        })

    subtotal = round(subtotal_after_item_disc, 2)
    discount_amount = round(subtotal_after_item_disc * (disc_pct / 100.0), 2)
    tax_total = round(raw_tax_sum * net_factor, 2) if mode != "no_tax" else 0.0

    if mode == "igst":
        igst_total = tax_total
        cgst_total = 0.0
        sgst_total = 0.0
    elif mode == "cgst_sgst":
        cgst_total = round(tax_total / 2.0, 2)
        sgst_total = round(tax_total - cgst_total, 2)
        igst_total = 0.0
    else:
        cgst_total = sgst_total = igst_total = 0.0

    pre_round = subtotal - discount_amount + tax_total + ship
    if round_off_enabled:
        grand_total = round(pre_round, 0)
        round_off = round(grand_total - pre_round, 2)
    else:
        grand_total = round(pre_round, 2)
        round_off = 0.0

    balance_due = round(max(0.0, grand_total - paid), 2)
    if grand_total <= 0 or balance_due == 0.0 and paid > 0:
        auto_status = "Paid" if paid > 0 else "Unpaid"
    elif paid > 0:
        auto_status = "Partial"
    else:
        auto_status = "Unpaid"

    summary = {
        "subtotal": subtotal,
        "discount_percent": round(disc_pct, 2),
        "discount_amount": discount_amount,
        "tax_total": tax_total,
        "cgst_total": cgst_total,
        "sgst_total": sgst_total,
        "igst_total": igst_total,
        "shipping_charge": round(ship, 2),
        "round_off": round_off,
        "grand_total": float(grand_total),
        "amount_paid": round(paid, 2),
        "balance_due": balance_due,
        "auto_status": auto_status,
        "amount_in_words": number_to_words(float(grand_total), currency),
    }
    return computed_items, summary


def deduct_stock_for_invoice(db: Session, invoice: models.Invoice) -> int:
    """Idempotently deduct inventory stock for all linked line items on a bill."""
    if invoice.stock_deducted:
        return 0
    now = _now_iso()
    deducted_count = 0
    for item in invoice.items:
        prod = None
        if item.product_id:
            prod = db.query(models.Product).filter(
                models.Product.id == item.product_id,
                models.Product.company_id == invoice.company_id,
            ).first()
        if not prod and item.sku:
            prod = db.query(models.Product).filter(
                models.Product.company_id == invoice.company_id,
                models.Product.sku == item.sku,
            ).first()
        if not prod and item.name:
            prod = inventory_service.find_matching_product(db, invoice.company_id, item.name)

        if prod:
            qty_int = max(1, int(round(item.qty or 0)))
            actual_deduct = min(prod.stock_qty or 0, qty_int)
            if actual_deduct > 0:
                prod.stock_qty = (prod.stock_qty or 0) - actual_deduct
                prod.updated_at = now
                db.add(models.StockMovement(
                    company_id=invoice.company_id,
                    product_id=prod.id,
                    change_qty=-actual_deduct,
                    reason=f"Invoice {invoice.invoice_number}",
                    reference_deal_id=invoice.deal_id,
                    created_at=now,
                ))
                deducted_count += 1

    invoice.stock_deducted = True
    invoice.updated_at = now
    db.flush()
    return deducted_count


def _resolve_seller_info(
    inv: Optional[models.Invoice],
    settings: Optional[models.Settings],
    company: Optional[models.Company],
) -> Dict[str, str]:
    """Resolve seller details preferring invoice overrides, then user settings, then company name."""
    s_biz = settings.business_name if (settings and settings.business_name and settings.business_name != "Garment Manufacturer") else None
    c_name = company.name if (company and company.name) else None
    default_name = s_biz or c_name or (settings.business_name if settings else None) or "My Business"

    return {
        "business_name": (inv.seller_name if inv and inv.seller_name else None) or default_name,
        "business_logo": (settings.business_logo if settings else None) or "",
        "business_address": (inv.seller_address if inv and inv.seller_address else None) or (settings.business_address if settings else None) or (settings.location if settings else "") or "",
        "business_phone": (inv.seller_phone if inv and inv.seller_phone else None) or (settings.business_phone if settings else None) or "",
        "business_email": (settings.business_email if settings else None) or "",
        "gst_number": (inv.seller_gstin if inv and inv.seller_gstin else None) or (settings.gst_number if settings else None) or "",
        "upi_id": (settings.upi_id if settings else None) or "",
        "bank_details": (settings.bank_details if settings else None) or "",
        "invoice_terms": (settings.invoice_terms if settings else None) or "",
    }


def format_invoice_chat_summary(
    inv: models.Invoice,
    settings: Optional[models.Settings],
    company: Optional[models.Company],
) -> str:
    """Render clean WhatsApp / Email itemized bill summary with UPI payment prompt."""
    seller = _resolve_seller_info(inv, settings, company)
    seller_name = seller["business_name"]
    seller_gst = seller["gst_number"]
    cur = inv.currency or "INR"
    lines = [
        f"*{inv.bill_type.upper()} — {inv.invoice_number}*",
        f"From: {seller_name}" + (f" (GST: {seller_gst})" if seller_gst else ""),
        f"Bill To: {inv.buyer_name}" + (f" ({inv.buyer_company})" if inv.buyer_company else ""),
        f"Date: {inv.issue_date}" + (f" | Due: {inv.due_date}" if inv.due_date else ""),
        "",
        "*Items:*",
    ]
    for idx, it in enumerate(inv.items, start=1):
        lines.append(f"{idx}. {it.name} ({it.qty:g} {it.unit} x {cur} {it.unit_price:,.2f}) = {cur} {it.line_total:,.2f}")

    lines.append("")
    lines.append(f"Subtotal: {cur} {inv.subtotal:,.2f}")
    if inv.discount_amount:
        lines.append(f"Discount ({inv.discount_percent:g}%): -{cur} {inv.discount_amount:,.2f}")
    if inv.tax_mode == "cgst_sgst" and inv.tax_total > 0:
        lines.append(f"CGST + SGST: {cur} {inv.cgst_total:,.2f} + {cur} {inv.sgst_total:,.2f}")
    elif inv.tax_mode == "igst" and inv.igst_total > 0:
        lines.append(f"IGST: {cur} {inv.igst_total:,.2f}")
    if inv.shipping_charge:
        lines.append(f"Shipping: {cur} {inv.shipping_charge:,.2f}")
    lines.append(f"*Grand Total: {cur} {inv.grand_total:,.2f}*")
    if inv.amount_paid:
        lines.append(f"Paid: {cur} {inv.amount_paid:,.2f} | *Balance Due: {cur} {inv.balance_due:,.2f}*")

    upi = inv.upi_id or seller["upi_id"]
    if upi and inv.balance_due > 0:
        lines.append(f"Pay via UPI: {upi}")
    if inv.payment_terms:
        lines.append(f"Terms: {inv.payment_terms}")
    return "\n".join(lines)


def serialize_invoice(
    inv: models.Invoice,
    settings: Optional[models.Settings],
    company: Optional[models.Company],
) -> Dict[str, Any]:
    seller = _resolve_seller_info(inv, settings, company)
    return {
        "id": inv.id,
        "company_id": inv.company_id,
        "customer_id": inv.customer_id,
        "deal_id": inv.deal_id,
        "invoice_number": inv.invoice_number,
        "bill_type": inv.bill_type,
        "status": inv.status,
        "template_style": inv.template_style or "classic_indigo",
        "seller_name": seller["business_name"],
        "seller_gstin": seller["gst_number"],
        "seller_address": seller["business_address"],
        "seller_phone": seller["business_phone"],
        "issue_date": inv.issue_date,
        "due_date": inv.due_date,
        "buyer_name": inv.buyer_name,
        "buyer_company": inv.buyer_company or "",
        "buyer_phone": inv.buyer_phone or "",
        "buyer_email": inv.buyer_email or "",
        "buyer_gstin": inv.buyer_gstin or "",
        "buyer_address": inv.buyer_address or "",
        "place_of_supply": inv.place_of_supply or "",
        "currency": inv.currency or "INR",
        "tax_mode": inv.tax_mode or "cgst_sgst",
        "round_off_enabled": bool(inv.round_off_enabled),
        "subtotal": inv.subtotal,
        "discount_percent": inv.discount_percent,
        "discount_amount": inv.discount_amount,
        "tax_total": inv.tax_total,
        "cgst_total": inv.cgst_total,
        "sgst_total": inv.sgst_total,
        "igst_total": inv.igst_total,
        "shipping_charge": inv.shipping_charge,
        "round_off": inv.round_off,
        "grand_total": inv.grand_total,
        "amount_paid": inv.amount_paid,
        "balance_due": inv.balance_due,
        "amount_in_words": inv.amount_in_words or number_to_words(inv.grand_total or 0, inv.currency or "INR"),
        "upi_id": inv.upi_id or (settings.upi_id if settings else "") or "",
        "payment_terms": inv.payment_terms or "",
        "notes": inv.notes or "",
        "terms_and_conditions": inv.terms_and_conditions or "",
        "stock_deducted": bool(inv.stock_deducted),
        "created_at": inv.created_at,
        "updated_at": inv.updated_at,
        "items": [
            {
                "id": it.id,
                "product_id": it.product_id,
                "sku": it.sku or "",
                "name": it.name,
                "hsn_sac": it.hsn_sac or "",
                "unit": it.unit or "pcs",
                "qty": it.qty,
                "unit_price": it.unit_price,
                "discount_pct": it.discount_pct,
                "tax_rate": it.tax_rate,
                "tax_amount": it.tax_amount,
                "line_total": it.line_total,
            }
            for it in inv.items
        ],
        "seller": seller,
        "chat_summary": format_invoice_chat_summary(inv, settings, company),
    }


def get_buyer_profiles(db: Session, company_id: int) -> List[Dict[str, Any]]:
    """Return deduplicated saved buyer profiles from past invoices + CRM customers for instant repeat billing."""
    invoices = db.query(models.Invoice).filter(
        models.Invoice.company_id == company_id
    ).order_by(models.Invoice.id.desc()).all()

    profiles: Dict[str, Dict[str, Any]] = {}
    for inv in invoices:
        key = f"cid:{inv.customer_id}" if inv.customer_id else f"name:{(inv.buyer_name or '').strip().lower()}|{(inv.buyer_phone or '').strip()}"
        if key not in profiles:
            profiles[key] = {
                "profile_key": key,
                "customer_id": inv.customer_id,
                "buyer_name": inv.buyer_name or "",
                "buyer_company": inv.buyer_company or "",
                "buyer_phone": inv.buyer_phone or "",
                "buyer_email": inv.buyer_email or "",
                "buyer_gstin": inv.buyer_gstin or "",
                "buyer_address": inv.buyer_address or "",
                "place_of_supply": inv.place_of_supply or "",
                "tax_mode": inv.tax_mode or "cgst_sgst",
                "template_style": inv.template_style or "classic_indigo",
                "upi_id": inv.upi_id or "",
                "payment_terms": inv.payment_terms or "",
                "terms_and_conditions": inv.terms_and_conditions or "",
                "seller_name": inv.seller_name or "",
                "seller_gstin": inv.seller_gstin or "",
                "seller_address": inv.seller_address or "",
                "seller_phone": inv.seller_phone or "",
                "last_invoice_number": inv.invoice_number,
                "bill_count": 1,
                "last_items": [
                    {
                        "product_id": it.product_id,
                        "sku": it.sku or "",
                        "name": it.name,
                        "hsn_sac": it.hsn_sac or "",
                        "unit": it.unit or "pcs",
                        "qty": it.qty,
                        "unit_price": it.unit_price,
                        "discount_pct": it.discount_pct,
                        "tax_rate": it.tax_rate,
                    }
                    for it in inv.items
                ],
            }
        else:
            profiles[key]["bill_count"] += 1

    return list(profiles.values())


def ai_extract_bill_draft(
    db: Session,
    company_id: int,
    raw_text: str = "",
    customer: Optional[models.Customer] = None,
    messages_text: str = "",
) -> Dict[str, Any]:
    """Use sub-second Groq AI + live Inventory matching to turn WhatsApp order text/chat into a structured bill draft."""
    products = db.query(models.Product).filter(models.Product.company_id == company_id).all()
    catalog_hint = "\n".join(
        f"- id={p.id} | sku={p.sku} | name={p.name} | price={p.unit_price} | unit={p.unit} | stock={p.stock_qty}"
        for p in products[:40]
    ) or "(No saved inventory yet)"

    buyer_hint = ""
    if customer:
        buyer_hint = (
            f"CRM Customer: name={customer.name}, company={customer.buyer_company_name or ''}, "
            f"phone={customer.phone or ''}, city={customer.city or ''}, email={customer.email or ''}"
        )

    source_text = "\n".join(p for p in [raw_text.strip(), messages_text.strip()] if p).strip()
    if not source_text:
        return {"items": [], "buyer_name": customer.name if customer else ""}

    sys_prompt = f"""You are an ultra-fast GST Billing AI for an Indian/B2B wholesale business.
Convert the buyer order text or conversation into STRICT VALID JSON ONLY (no markdown fences).
Match products against this Live Inventory when possible so SKU and unit_price match accurately:
{catalog_hint}

{buyer_hint}

Return JSON with this exact structure:
{{
  "bill_type": "Tax Invoice",
  "buyer_name": "",
  "buyer_company": "",
  "buyer_phone": "",
  "buyer_gstin": "",
  "buyer_address": "",
  "place_of_supply": "",
  "tax_mode": "cgst_sgst",
  "discount_percent": 0,
  "shipping_charge": 0,
  "notes": "",
  "items": [
    {{
      "sku": "",
      "name": "",
      "hsn_sac": "6206",
      "unit": "pcs",
      "qty": 1,
      "unit_price": 0,
      "discount_pct": 0,
      "tax_rate": 5
    }}
  ]
}}
Rules:
- Infer GST slab sensibly (garments/textiles <=1000 default 5%, above 1000 or general electronics 12% or 18%).
- If buyer didn't specify price and the item matches Live Inventory, use the Live Inventory unit_price.
- Extract any GSTIN (15-char alphanumeric), phone, city (as place_of_supply), or overall discount %.
"""

    parsed: Dict[str, Any] = {}
    try:
        res = ai_provider.execute_with_retry_and_fallback(
            provider_name="groq",
            model_name="qwen/qwen3.8-27b",
            system_instruction=sys_prompt,
            contents=[{"role": "user", "text": source_text[:5000]}],
            temperature=0.1,
            max_tokens=900,
        )
        txt = (res.get("text") or "").strip()
        m = re.search(r"\{.*\}", txt, re.DOTALL)
        if m:
            parsed = json.loads(m.group(0))
    except Exception as e:
        logger.warning(f"[BillingAI] Groq draft extraction failed, using smart parser fallback: {e}")

    raw_items = parsed.get("items") or []
    if not raw_items:
        fallback_items = inventory_service.parse_freeform_inventory_text(source_text)
        raw_items = [
            {
                "sku": it.get("sku", ""),
                "name": it.get("name", ""),
                "hsn_sac": "",
                "unit": it.get("unit", "pcs"),
                "qty": it.get("stock_qty") or it.get("moq") or 1,
                "unit_price": it.get("unit_price") or 0,
                "discount_pct": 0,
                "tax_rate": 5,
            }
            for it in fallback_items
        ]

    # Enrich each extracted item against live inventory
    enriched_items = []
    for it in raw_items:
        name = str(it.get("name") or "").strip()
        if not name:
            continue
        sku_in = str(it.get("sku") or "").strip()
        matched = None
        if sku_in:
            matched = next((p for p in products if (p.sku or "").lower() == sku_in.lower()), None)
        if not matched:
            matched = inventory_service.find_matching_product(db, company_id, name)

        qty = float(it.get("qty") or 1)
        price = float(it.get("unit_price") or 0)
        if matched and price <= 0:
            price = float(matched.unit_price or 0)

        enriched_items.append({
            "product_id": matched.id if matched else None,
            "sku": (matched.sku if matched else sku_in),
            "name": (matched.name if matched else name),
            "hsn_sac": str(it.get("hsn_sac") or ""),
            "unit": str(it.get("unit") or (matched.unit if matched else "pcs") or "pcs"),
            "qty": max(1.0, qty),
            "unit_price": max(0.0, price),
            "discount_pct": float(it.get("discount_pct") or 0),
            "tax_rate": float(it.get("tax_rate") if it.get("tax_rate") is not None else 5),
        })

    return {
        "bill_type": parsed.get("bill_type") or "Tax Invoice",
        "buyer_name": parsed.get("buyer_name") or (customer.name if customer else ""),
        "buyer_company": parsed.get("buyer_company") or (customer.buyer_company_name if customer else "") or "",
        "buyer_phone": parsed.get("buyer_phone") or (customer.phone if customer else "") or "",
        "buyer_gstin": parsed.get("buyer_gstin") or "",
        "buyer_address": parsed.get("buyer_address") or (customer.city if customer else "") or "",
        "place_of_supply": parsed.get("place_of_supply") or (customer.city if customer else "") or "",
        "tax_mode": parsed.get("tax_mode") or "cgst_sgst",
        "discount_percent": float(parsed.get("discount_percent") or 0),
        "shipping_charge": float(parsed.get("shipping_charge") or 0),
        "notes": parsed.get("notes") or "",
        "items": enriched_items,
    }
