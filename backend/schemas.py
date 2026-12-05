from pydantic import BaseModel
from typing import List, Optional

class CompanyBase(BaseModel):
    name: str
    subscription_plan: str = "Free"

class CompanyResponse(CompanyBase):
    id: int
    created_at: Optional[str] = None
    class Config:
        from_attributes = True

class MessageBase(BaseModel):
    sender: str
    text: str
    timestamp: str

class MessageCreate(BaseModel):
    customer_id: int
    sender: str
    text: str
    timestamp: str
    simulation_mode: Optional[bool] = False

class MessageResponse(MessageBase):
    id: int
    conversation_id: int
    class Config:
        from_attributes = True

class ConversationBase(BaseModel):
    id: int
    customer_id: int
    deal_id: Optional[int] = None
    channel: str = "Website"
    status: str = "New"
    assigned_agent_id: Optional[int] = None
    unread: bool
    last_message_time: Optional[str] = None
    last_message_text: Optional[str] = None
    is_ai_managed: bool
    simulation_stage: int
    class Config:
        from_attributes = True

class DealBase(BaseModel):
    interested_product: Optional[str] = None
    quantity: Optional[int] = None
    budget: Optional[float] = None
    stage: str = "New Inquiry"
    lead_score: int = 10
    ai_summary: Optional[str] = None

class DealCreate(DealBase):
    customer_id: int

class DealResponse(DealBase):
    id: int
    company_id: int
    customer_id: int
    class Config:
        from_attributes = True

class CustomerBase(BaseModel):
    name: str
    buyer_company_name: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    city: Optional[str] = None
    internal_notes: Optional[str] = None

class CustomerCreate(BaseModel):
    name: str
    buyer_company_name: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    city: Optional[str] = None
    channel: Optional[str] = "Website"
    interested_product: Optional[str] = None
    quantity: Optional[int] = None
    budget: Optional[float] = None
    internal_notes: Optional[str] = None


class CustomerUpdate(BaseModel):
    name: Optional[str] = None
    buyer_company_name: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    city: Optional[str] = None
    internal_notes: Optional[str] = None
    # Deal related fields that the frontend might send in a single update
    interested_product: Optional[str] = None
    quantity: Optional[int] = None
    budget: Optional[float] = None
    stage: Optional[str] = None
    lead_status: Optional[str] = None
    lead_score: Optional[int] = None
    ai_summary: Optional[str] = None
    is_ai_managed: Optional[bool] = None
    assigned_agent_id: Optional[int] = None

class CustomerResponse(CustomerBase):
    id: int
    company_id: int
    # Deal data (flattened for frontend compatibility)
    interested_product: Optional[str] = None
    quantity: Optional[int] = None
    budget: Optional[float] = None
    stage: Optional[str] = "New Inquiry"
    lead_status: str = "Cold"
    lead_score: int = 10
    ai_summary: Optional[str] = None
    # Conversation data (flattened)
    unread: bool = False
    last_message_time: Optional[str] = None
    last_message_text: Optional[str] = None
    is_ai_managed: bool = True
    simulation_stage: int = 0
    channel: str = "Website"
    status: str = "New"
    assigned_agent_id: Optional[int] = None
    assigned_agent_name: Optional[str] = None

    class Config:
        from_attributes = True

# ── Auth Schemas ──────────────────────────────────────────────

class LoginRequest(BaseModel):
    username: str
    password: str

# ── Admin Schemas ─────────────────────────────────────────────

class AdminBase(BaseModel):
    name: str
    email: Optional[str] = None
    phone: Optional[str] = None
    role: str

class AdminResponse(AdminBase):
    id: int
    company_id: int
    username: str
    company_name: Optional[str] = None
    business_address: Optional[str] = None
    profile_photo: Optional[str] = None
    class Config:
        from_attributes = True

class AdminUpdate(BaseModel):
    name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    password: Optional[str] = None  # New password if user wants to change
    username: Optional[str] = None
    company_name: Optional[str] = None
    business_address: Optional[str] = None
    profile_photo: Optional[str] = None

# ── Settings Schemas ──────────────────────────────────────────

class SettingsResponse(BaseModel):
    id: int
    company_id: int
    business_name: Optional[str] = None
    business_logo: Optional[str] = None
    business_description: Optional[str] = None
    business_address: Optional[str] = None
    business_phone: Optional[str] = None
    business_email: Optional[str] = None
    website_url: Optional[str] = None
    social_media_links: Optional[str] = None
    working_hours: Optional[str] = None
    timezone: Optional[str] = None
    language: Optional[str] = None
    currency: Optional[str] = None
    ai_enabled: Optional[bool] = None
    ai_auto_send: Optional[bool] = None
    ai_knowledge_base: Optional[str] = None
    greeting_message: Optional[str] = None
    ai_reply_delay: Optional[int] = None
    max_followups: Optional[int] = None
    desktop_notifications: Optional[bool] = None
    email_notifications: Optional[bool] = None
    sound_notifications: Optional[bool] = None
    unread_alerts: Optional[bool] = None
    theme: Optional[str] = None
    primary_color: Optional[str] = None
    font_size: Optional[str] = None
    gmail_address: Optional[str] = None
    whatsapp_phone_number_id: Optional[str] = None
    whatsapp_verify_token: Optional[str] = None
    owner_whatsapp_phone: Optional[str] = None
    instagram_account_id: Optional[str] = None
    instagram_verify_token: Optional[str] = None
    # Passwords/API keys are intentionally excluded from Response for security
    class Config:
        from_attributes = True

class SettingsUpdate(BaseModel):
    business_name: Optional[str] = None
    business_logo: Optional[str] = None
    business_description: Optional[str] = None
    business_address: Optional[str] = None
    business_phone: Optional[str] = None
    business_email: Optional[str] = None
    website_url: Optional[str] = None
    social_media_links: Optional[str] = None
    working_hours: Optional[str] = None
    timezone: Optional[str] = None
    language: Optional[str] = None
    currency: Optional[str] = None
    ai_enabled: Optional[bool] = None
    ai_auto_send: Optional[bool] = None
    ai_knowledge_base: Optional[str] = None
    greeting_message: Optional[str] = None
    ai_reply_delay: Optional[int] = None
    max_followups: Optional[int] = None
    desktop_notifications: Optional[bool] = None
    email_notifications: Optional[bool] = None
    sound_notifications: Optional[bool] = None
    unread_alerts: Optional[bool] = None
    theme: Optional[str] = None
    primary_color: Optional[str] = None
    font_size: Optional[str] = None
    gmail_address: Optional[str] = None
    gmail_app_password: Optional[str] = None
    whatsapp_api_key: Optional[str] = None
    whatsapp_phone_number_id: Optional[str] = None
    whatsapp_verify_token: Optional[str] = None
    owner_whatsapp_phone: Optional[str] = None
    instagram_access_token: Optional[str] = None
    instagram_account_id: Optional[str] = None
    instagram_verify_token: Optional[str] = None

# ── Team Member Schemas ───────────────────────────────────────

class TeamMemberBase(BaseModel):
    name: str
    email: str
    phone: Optional[str] = None
    role: str = "Sales Executive"
    status: str = "Active"

class TeamMemberCreate(TeamMemberBase):
    pass

class TeamMemberUpdate(BaseModel):
    name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    role: Optional[str] = None
    status: Optional[str] = None

class TeamMemberResponse(TeamMemberBase):
    id: int
    company_id: int
    created_at: Optional[str] = None
    class Config:
        from_attributes = True

class SignupRequest(BaseModel):
    username: str
    password: str
    name: str
    company_name: str
    email: Optional[str] = None

class ForgotPasswordRequest(BaseModel):
    email: str

# ── 12-Module AI Schemas ─────────────────────────────────────

class CompanyBrainUpdate(BaseModel):
    moq_info: Optional[str] = None
    pricing_tiers: Optional[str] = None
    shipping_policy: Optional[str] = None
    payment_terms: Optional[str] = None
    return_policy: Optional[str] = None
    gst_number: Optional[str] = None
    location: Optional[str] = None
    owner_sales_strategy: Optional[str] = None
    catalog_summary: Optional[str] = None
    invoice_prefix: Optional[str] = None
    upi_id: Optional[str] = None
    bank_details: Optional[str] = None
    invoice_terms: Optional[str] = None

class KnowledgeDocumentUploadRequest(BaseModel):
    filename: str
    content_text: str
    category: Optional[str] = "Catalog/Policy"

class AITelemetryLogResponse(BaseModel):
    id: int
    company_id: int
    request_type: str
    provider: str
    model: str
    latency_ms: int
    input_tokens: int
    output_tokens: int
    estimated_cost: float
    success: bool
    fallback_used: bool
    created_at: str
    class Config:
        from_attributes = True

class AIInsightsResponse(BaseModel):
    lead_score: int
    score_reasons: List[str]
    opportunity_tags: List[str]
    detected_intent: Optional[str] = None
    sentiment: Optional[str] = None
    next_best_action: Optional[str] = None

class WorkflowTaskResponse(BaseModel):
    id: int
    title: str
    action_type: str
    due_date: str
    status: str
    notes: Optional[str] = None
    created_at: str
    class Config:
        from_attributes = True


# ── Auto-Inventory & Live Stock Schemas ──────────────────────

class ProductCreate(BaseModel):
    sku: Optional[str] = None
    name: str
    category: Optional[str] = "General"
    variant: Optional[str] = None
    unit_price: Optional[float] = 0.0
    moq: Optional[int] = 1
    stock_qty: Optional[int] = 0
    low_stock_threshold: Optional[int] = 10
    unit: Optional[str] = "pcs"


class ProductUpdate(BaseModel):
    sku: Optional[str] = None
    name: Optional[str] = None
    category: Optional[str] = None
    variant: Optional[str] = None
    unit_price: Optional[float] = None
    moq: Optional[int] = None
    stock_qty: Optional[int] = None
    stock_delta: Optional[int] = None
    low_stock_threshold: Optional[int] = None
    unit: Optional[str] = None


class ProductResponse(BaseModel):
    id: int
    company_id: int
    sku: str
    name: str
    category: str
    variant: Optional[str] = None
    unit_price: float
    moq: int
    stock_qty: int
    low_stock_threshold: int
    unit: str
    created_at: str
    updated_at: str
    class Config:
        from_attributes = True


# ── Advanced Bill & GST Invoice Schemas ──────────────────────

class InvoiceItemIn(BaseModel):
    product_id: Optional[int] = None
    sku: Optional[str] = None
    name: str
    hsn_sac: Optional[str] = None
    unit: Optional[str] = "pcs"
    qty: float = 1.0
    unit_price: float = 0.0
    discount_pct: float = 0.0
    tax_rate: float = 5.0


class InvoiceCreate(BaseModel):
    customer_id: Optional[int] = None
    deal_id: Optional[int] = None
    invoice_number: Optional[str] = None
    bill_type: Optional[str] = "Tax Invoice"
    status: Optional[str] = None
    issue_date: Optional[str] = None
    due_date: Optional[str] = None
    buyer_name: str
    buyer_company: Optional[str] = None
    buyer_phone: Optional[str] = None
    buyer_email: Optional[str] = None
    buyer_gstin: Optional[str] = None
    buyer_address: Optional[str] = None
    place_of_supply: Optional[str] = None
    currency: Optional[str] = "INR"
    tax_mode: Optional[str] = "cgst_sgst"
    round_off_enabled: Optional[bool] = True
    discount_percent: Optional[float] = 0.0
    shipping_charge: Optional[float] = 0.0
    amount_paid: Optional[float] = 0.0
    upi_id: Optional[str] = None
    payment_terms: Optional[str] = None
    notes: Optional[str] = None
    terms_and_conditions: Optional[str] = None
    template_style: Optional[str] = "classic_indigo"
    seller_name: Optional[str] = None
    seller_gstin: Optional[str] = None
    seller_address: Optional[str] = None
    seller_phone: Optional[str] = None
    deduct_stock: Optional[bool] = False
    items: List[InvoiceItemIn] = []


class InvoiceUpdate(BaseModel):
    bill_type: Optional[str] = None
    status: Optional[str] = None
    issue_date: Optional[str] = None
    due_date: Optional[str] = None
    buyer_name: Optional[str] = None
    buyer_company: Optional[str] = None
    buyer_phone: Optional[str] = None
    buyer_email: Optional[str] = None
    buyer_gstin: Optional[str] = None
    buyer_address: Optional[str] = None
    place_of_supply: Optional[str] = None
    currency: Optional[str] = None
    tax_mode: Optional[str] = None
    round_off_enabled: Optional[bool] = None
    discount_percent: Optional[float] = None
    shipping_charge: Optional[float] = None
    amount_paid: Optional[float] = None
    upi_id: Optional[str] = None
    payment_terms: Optional[str] = None
    notes: Optional[str] = None
    terms_and_conditions: Optional[str] = None
    template_style: Optional[str] = None
    seller_name: Optional[str] = None
    seller_gstin: Optional[str] = None
    seller_address: Optional[str] = None
    seller_phone: Optional[str] = None
    deduct_stock: Optional[bool] = None
    items: Optional[List[InvoiceItemIn]] = None


class InvoiceAIDraftRequest(BaseModel):
    raw_text: Optional[str] = ""
    customer_id: Optional[int] = None


class ProductBulkUpsertRequest(BaseModel):
    items: List[ProductCreate]
    reason: Optional[str] = "Magic Auto-Import"


class MagicImportTextRequest(BaseModel):
    text: str

