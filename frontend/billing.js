// ==========================================
// AI Sale OS - Advanced GST Bill & Invoice Studio (billing.js)
// ==========================================

(() => {
    let billingProducts = [];
    let billingCustomers = [];
    let savedBuyerProfiles = [];
    let lastMatchedBuyerProfile = null;
    let selectedTemplate = 'classic_indigo';
    let sellerMeta = {
        business_name: 'My Business',
        business_logo: '',
        business_address: '',
        business_phone: '',
        business_email: '',
        gst_number: '',
        invoice_prefix: 'INV',
        upi_id: '',
        bank_details: '',
        invoice_terms: '',
        currency: 'INR',
        payment_terms: ''
    };
    let currentFilter = 'all';
    let currentEditingId = null;
    let currentItems = [];
    let allInvoicesCache = [];

    const TEMPLATE_CATALOG = {
        classic_indigo: { label: 'Classic Executive', primary: '#4f46e5', dark: '#1e1b4b', tint: '#eef2ff', mode: 'standard' },
        gst_formal:     { label: 'Indian GST Tally Box', primary: '#0f172a', dark: '#0f172a', tint: '#f8fafc', mode: 'gst_box' },
        modern_stripe:  { label: 'Teal Accent Modern', primary: '#0d9488', dark: '#134e4a', tint: '#f0fdfa', mode: 'stripe' },
        luxury_gold:    { label: 'Royal Gold & Navy', primary: '#b45309', dark: '#0f172a', tint: '#fffbeb', mode: 'luxury' },
        minimal_swiss:  { label: 'Swiss Minimal Clean', primary: '#0f172a', dark: '#0f172a', tint: '#ffffff', mode: 'swiss' },
        corporate_slate:{ label: 'Enterprise Slate', primary: '#334155', dark: '#1e293b', tint: '#f1f5f9', mode: 'corporate' },
        warm_retail:    { label: 'Boutique Coral', primary: '#e11d48', dark: '#881337', tint: '#fff1f2', mode: 'retail' },
        thermal_pos:    { label: '80mm Counter Slip', primary: '#0f172a', dark: '#0f172a', tint: '#ffffff', mode: 'thermal' }
    };

    const $ = (id) => document.getElementById(id);
    const toast = (msg, type = 'success') => {
        if (typeof showToast === 'function') showToast(msg, type);
    };
    const esc = (s) => (typeof escapeHtml === 'function' ? escapeHtml(s) : String(s || ''));
    const curSymbol = (c) => ((c || 'INR').toUpperCase() === 'USD' ? '$' : '₹');

    function todayISO(offsetDays = 0) {
        return new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);
    }

    // ── Indian / Currency Number to Words ──────────────────────
    const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
        'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
        'Seventeen', 'Eighteen', 'Nineteen'];
    const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

    function twoDigits(n) {
        return n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]} ${ONES[n % 10]}`.trim();
    }
    function intToIndianWords(num) {
        if (num <= 0) return 'Zero';
        const parts = [];
        const crore = Math.floor(num / 10000000); num %= 10000000;
        const lakh = Math.floor(num / 100000); num %= 100000;
        const thousand = Math.floor(num / 1000); num %= 1000;
        const hundred = Math.floor(num / 100);
        const rest = num % 100;
        if (crore) parts.push(`${intToIndianWords(crore)} Crore`);
        if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
        if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
        if (hundred) parts.push(`${ONES[hundred]} Hundred`);
        if (rest) parts.push(twoDigits(rest));
        return parts.filter(Boolean).join(' ').trim();
    }
    function numberToWords(amount, currency = 'INR') {
        const val = Math.max(0, Math.round((Number(amount) || 0) * 100) / 100);
        const whole = Math.floor(val);
        const frac = Math.round((val - whole) * 100);
        const cur = (currency || 'INR').toUpperCase();
        const mainUnit = cur === 'INR' ? 'Rupees' : cur;
        const subUnit = cur === 'INR' ? 'Paise' : 'Cents';
        let w = `${mainUnit} ${intToIndianWords(whole)}`;
        if (frac > 0) w += ` and ${twoDigits(frac)} ${subUnit}`;
        return `${w} Only`;
    }

    function setActiveTemplate(tplKey, shouldRender = true) {
        selectedTemplate = TEMPLATE_CATALOG[tplKey] ? tplKey : 'classic_indigo';
        const picker = $('bill-template-picker');
        if (picker) {
            picker.querySelectorAll('.bill-tpl-pill').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.tpl === selectedTemplate);
            });
        }
        const lbl = $('bill-active-tpl-label');
        if (lbl) lbl.textContent = TEMPLATE_CATALOG[selectedTemplate].label;
        if (shouldRender) renderA4Preview();
    }

    // ── Load Seller Context, Live Products, CRM & Buyer History ─
    async function loadStudioCatalogs() {
        try {
            const [settRes, brainRes, prodRes, buyersRes, profRes] = await Promise.all([
                fetch('/settings'),
                fetch('/api/company-brain'),
                fetch('/api/products'),
                fetch('/api/invoices/buyer-profiles'),
                fetch('/admin/profile')
            ]);
            let accountCompany = '';
            if (profRes.ok) {
                const prof = await profRes.json();
                accountCompany = prof.company_name || '';
            }
            if (settRes.ok) {
                const s = await settRes.json();
                const usableBiz = (s.business_name && s.business_name !== 'Garment Manufacturer') ? s.business_name : '';
                sellerMeta.business_name = usableBiz || accountCompany || s.business_name || 'My Business';
                sellerMeta.business_logo = s.business_logo || '';
                sellerMeta.business_address = s.business_address || s.location || '';
                sellerMeta.business_phone = s.business_phone || '';
                sellerMeta.business_email = s.business_email || '';
                sellerMeta.gst_number = s.gst_number || sellerMeta.gst_number;
                sellerMeta.currency = s.currency || 'INR';
                sellerMeta.payment_terms = s.payment_terms || '';
            }
            if (brainRes.ok) {
                const b = await brainRes.json();
                sellerMeta.gst_number = b.gst_number || sellerMeta.gst_number;
                sellerMeta.business_address = sellerMeta.business_address || b.location || '';
                sellerMeta.invoice_prefix = b.invoice_prefix || 'INV';
                sellerMeta.upi_id = b.upi_id || '';
                sellerMeta.bank_details = b.bank_details || '';
                sellerMeta.invoice_terms = b.invoice_terms || '';
                sellerMeta.payment_terms = sellerMeta.payment_terms || b.payment_terms || '';
            }
            if (prodRes.ok) {
                const pData = await prodRes.json();
                billingProducts = pData.products || [];
                const dl = $('bill-sku-datalist');
                if (dl) {
                    dl.innerHTML = billingProducts.map(p =>
                        `<option value="${esc(p.name)}">${esc(p.sku)} — ${curSymbol(sellerMeta.currency)}${p.unit_price} (Stock: ${p.stock_qty})</option>`
                    ).join('');
                }
            }
            if (buyersRes.ok) {
                const bData = await buyersRes.json();
                savedBuyerProfiles = bData.buyers || [];
            }
        } catch (e) {
            console.warn('[Billing] Catalog preload failed:', e);
        }

        // Populate Buyer Datalist + Grouped Dropdown (Past Billed Buyers + CRM Leads)
        const buyerDl = $('bill-buyer-datalist');
        if (buyerDl) {
            buyerDl.innerHTML = savedBuyerProfiles.map(b =>
                `<option value="${esc(b.buyer_name)}">${esc(b.buyer_company || b.buyer_gstin || b.buyer_phone || 'Repeat Buyer')}</option>`
            ).join('');
        }

        const custList = typeof window.getBillingCustomerList === 'function' ? window.getBillingCustomerList() : [];
        billingCustomers = custList || [];
        const sel = $('bill-customer-select');
        if (sel) {
            const prev = sel.value;
            let optsHtml = `<option value="">-- Walk-in / New Buyer --</option>`;
            if (savedBuyerProfiles.length) {
                optsHtml += `<optgroup label="Previously Billed Buyers (Fast Auto-Fill)">` +
                    savedBuyerProfiles.map((b, idx) =>
                        `<option value="bp:${idx}">${esc(b.buyer_name)}${b.buyer_company ? ' (' + esc(b.buyer_company) + ')' : ''}${b.bill_count > 1 ? ' · ' + b.bill_count + ' bills' : ''}</option>`
                    ).join('') + `</optgroup>`;
            }
            if (billingCustomers.length) {
                optsHtml += `<optgroup label="CRM Customers / Leads">` +
                    billingCustomers.map(c =>
                        `<option value="${c.id}">${esc(c.name)}${c.buyer_company_name ? ' (' + esc(c.buyer_company_name) + ')' : ''}</option>`
                    ).join('') + `</optgroup>`;
            }
            sel.innerHTML = optsHtml;
            if (prev) sel.value = prev;
        }
    }

    function applyBuyerProfileToForm(profile, cloneItems = false) {
        if (!profile) return;
        lastMatchedBuyerProfile = profile;
        if ($('bill-buyer-name')) $('bill-buyer-name').value = profile.buyer_name || '';
        if ($('bill-buyer-company')) $('bill-buyer-company').value = profile.buyer_company || '';
        if ($('bill-buyer-gstin')) $('bill-buyer-gstin').value = profile.buyer_gstin || '';
        if ($('bill-buyer-phone')) $('bill-buyer-phone').value = profile.buyer_phone || '';
        if ($('bill-buyer-address')) $('bill-buyer-address').value = profile.buyer_address || '';
        if ($('bill-place-supply')) $('bill-place-supply').value = profile.place_of_supply || '';
        if (profile.tax_mode && $('bill-tax-mode')) $('bill-tax-mode').value = profile.tax_mode;
        if (profile.upi_id && $('bill-upi-id')) $('bill-upi-id').value = profile.upi_id;
        if (profile.payment_terms && $('bill-payment-terms')) $('bill-payment-terms').value = profile.payment_terms;
        if (profile.terms_and_conditions && $('bill-terms')) $('bill-terms').value = profile.terms_and_conditions;
        if (profile.template_style) setActiveTemplate(profile.template_style, false);

        const cloneBtn = $('bill-clone-last-items-btn');
        if (cloneBtn && profile.last_items && profile.last_items.length) {
            cloneBtn.style.display = 'inline-flex';
            cloneBtn.innerHTML = `<i class="fa-solid fa-rotate-left"></i> Load Last Items (${esc(profile.last_invoice_number || 'Prev')})`;
        } else if (cloneBtn) {
            cloneBtn.style.display = 'none';
        }

        if (cloneItems && profile.last_items && profile.last_items.length) {
            currentItems = profile.last_items.map(it => ({ ...it }));
            calculateLiveSummary();
            renderItemsRows();
        }
        renderA4Preview();
    }

    // ── Live Financial Calculation ─────────────────────────────
    function calculateLiveSummary() {
        const taxMode = ($('bill-tax-mode')?.value || 'cgst_sgst').toLowerCase();
        const discPct = Math.max(0, Math.min(100, parseFloat($('bill-disc-pct')?.value || 0) || 0));
        const shipping = Math.max(0, parseFloat($('bill-shipping')?.value || 0) || 0);
        const paid = Math.max(0, parseFloat($('bill-paid')?.value || 0) || 0);
        const roundEnabled = Boolean($('bill-round-off')?.checked);
        const currency = $('bill-currency')?.value || 'INR';
        const netFactor = Math.max(0, 1 - discPct / 100);

        let subtotal = 0;
        let rawTax = 0;

        currentItems.forEach(it => {
            const qty = Math.max(0, Number(it.qty) || 0);
            const rate = Math.max(0, Number(it.unit_price) || 0);
            const itemDisc = Math.max(0, Math.min(100, Number(it.discount_pct) || 0));
            const taxRate = taxMode === 'no_tax' ? 0 : Math.max(0, Number(it.tax_rate) || 0);
            const taxable = qty * rate * (1 - itemDisc / 100);
            const lineTax = taxable * (taxRate / 100);
            it.tax_amount = Math.round(lineTax * 100) / 100;
            it.line_total = Math.round((taxable + lineTax) * 100) / 100;
            subtotal += taxable;
            rawTax += lineTax;
        });

        subtotal = Math.round(subtotal * 100) / 100;
        const discountAmount = Math.round(subtotal * (discPct / 100) * 100) / 100;
        const taxTotal = taxMode === 'no_tax' ? 0 : Math.round(rawTax * netFactor * 100) / 100;
        let cgst = 0, sgst = 0, igst = 0;
        if (taxMode === 'igst') {
            igst = taxTotal;
        } else if (taxMode === 'cgst_sgst') {
            cgst = Math.round((taxTotal / 2) * 100) / 100;
            sgst = Math.round((taxTotal - cgst) * 100) / 100;
        }

        const preRound = subtotal - discountAmount + taxTotal + shipping;
        const grandTotal = roundEnabled ? Math.round(preRound) : Math.round(preRound * 100) / 100;
        const roundOff = roundEnabled ? Math.round((grandTotal - preRound) * 100) / 100 : 0;
        const balanceDue = Math.round(Math.max(0, grandTotal - paid) * 100) / 100;
        const status = paid > 0 ? (balanceDue === 0 ? 'Paid' : 'Partial') : 'Unpaid';

        return {
            taxMode, discPct, discountAmount, shipping, paid, roundEnabled, currency,
            subtotal, taxTotal, cgst, sgst, igst, roundOff, grandTotal, balanceDue, status,
            words: numberToWords(grandTotal, currency)
        };
    }

    // ── Render Editable Line Items Table ───────────────────────
    function renderItemsRows() {
        const tbody = $('bill-items-tbody');
        if (!tbody) return;
        const sym = curSymbol($('bill-currency')?.value || 'INR');

        tbody.innerHTML = currentItems.map((it, idx) => `
            <tr data-idx="${idx}">
                <td>
                    <input type="text" list="bill-sku-datalist" class="bi-name" value="${esc(it.name || '')}" placeholder="Type product/SKU...">
                    ${it.sku ? `<div style="font-size:0.68rem;color:var(--text-muted);margin-top:2px;">SKU: ${esc(it.sku)}</div>` : ''}
                </td>
                <td><input type="text" class="bi-hsn" value="${esc(it.hsn_sac || '')}" placeholder="6206"></td>
                <td><input type="number" step="1" min="0" class="bi-qty" value="${it.qty ?? 1}"></td>
                <td><input type="number" step="0.5" min="0" class="bi-price" value="${it.unit_price ?? 0}"></td>
                <td><input type="number" step="0.5" min="0" max="100" class="bi-disc" value="${it.discount_pct ?? 0}"></td>
                <td>
                    <select class="bi-tax">
                        ${[0, 5, 12, 18, 28].map(r => `<option value="${r}" ${Number(it.tax_rate) === r ? 'selected' : ''}>${r}%</option>`).join('')}
                    </select>
                </td>
                <td class="bi-row-total" style="text-align:right;font-weight:700;white-space:nowrap;">${sym}${Number(it.line_total || 0).toLocaleString('en-IN')}</td>
                <td style="text-align:center;">
                    <button type="button" class="btn-icon bi-del" style="color:#ef4444;padding:2px 5px;" title="Remove item"><i class="fa-solid fa-xmark"></i></button>
                </td>
            </tr>
        `).join('');

        tbody.querySelectorAll('tr').forEach(tr => {
            const idx = parseInt(tr.dataset.idx, 10);
            const item = currentItems[idx];

            tr.querySelector('.bi-name').addEventListener('input', (e) => {
                const val = e.target.value;
                item.name = val;
                const match = billingProducts.find(p =>
                    p.name.toLowerCase() === val.trim().toLowerCase() ||
                    (p.sku && p.sku.toLowerCase() === val.trim().toLowerCase())
                );
                if (match) {
                    item.product_id = match.id;
                    item.sku = match.sku;
                    item.name = match.name;
                    item.unit = match.unit || 'pcs';
                    item.unit_price = match.unit_price || 0;
                    tr.querySelector('.bi-price').value = item.unit_price;
                }
                const calc = calculateLiveSummary();
                tr.querySelector('.bi-row-total').textContent = `${curSymbol(calc.currency)}${Number(item.line_total || 0).toLocaleString('en-IN')}`;
                renderA4Preview(calc);
            });

            const bindNum = (cls, key, isSelect = false) => {
                tr.querySelector(cls).addEventListener(isSelect ? 'change' : 'input', (e) => {
                    item[key] = isSelect ? parseFloat(e.target.value) : (e.target.value === '' ? 0 : parseFloat(e.target.value));
                    const calc = calculateLiveSummary();
                    tr.querySelector('.bi-row-total').textContent = `${curSymbol(calc.currency)}${Number(item.line_total || 0).toLocaleString('en-IN')}`;
                    renderA4Preview(calc);
                });
            };
            tr.querySelector('.bi-hsn').addEventListener('input', (e) => { item.hsn_sac = e.target.value; renderA4Preview(); });
            bindNum('.bi-qty', 'qty');
            bindNum('.bi-price', 'unit_price');
            bindNum('.bi-disc', 'discount_pct');
            bindNum('.bi-tax', 'tax_rate', true);

            tr.querySelector('.bi-del').addEventListener('click', () => {
                if (currentItems.length <= 1) {
                    currentItems = [{ product_id: null, sku: '', name: '', hsn_sac: '', unit: 'pcs', qty: 1, unit_price: 0, discount_pct: 0, tax_rate: 5 }];
                } else {
                    currentItems.splice(idx, 1);
                }
                calculateLiveSummary();
                renderItemsRows();
                renderA4Preview();
            });
        });
    }

    // ── Multi-Design Bill Preview Renderer (8 Distinct Templates) ─
    function getPreviewContext(preCalc) {
        const s = preCalc || calculateLiveSummary();
        const sym = curSymbol(s.currency);
        const sName = ($('bill-seller-name')?.value || '').trim() || sellerMeta.business_name || 'My Business';
        const sGstin = ($('bill-seller-gstin')?.value || '').trim().toUpperCase() || sellerMeta.gst_number || '';
        const sPhone = ($('bill-seller-phone')?.value || '').trim() || sellerMeta.business_phone || '';
        const sAddr = ($('bill-seller-address')?.value || '').trim() || sellerMeta.business_address || '';
        const invNo = $('bill-number')?.value || 'INV-2026-0001';
        const upiId = ($('bill-upi-id')?.value || '').trim();
        const upiAmount = s.balanceDue > 0 ? s.balanceDue : s.grandTotal;
        const upiDeepLink = upiId
            ? `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(sName)}&am=${upiAmount}&cu=${s.currency}&tn=${encodeURIComponent(invNo)}`
            : '';
        const qrImgUrl = upiDeepLink
            ? `https://api.qrserver.com/v1/create-qr-code/?size=110x110&data=${encodeURIComponent(upiDeepLink)}`
            : '';

        return {
            s, sym,
            tpl: TEMPLATE_CATALOG[selectedTemplate] || TEMPLATE_CATALOG.classic_indigo,
            billType: $('bill-type')?.value || 'Tax Invoice',
            invNo,
            issueDate: $('bill-issue-date')?.value || todayISO(),
            dueDate: $('bill-due-date')?.value || '',
            seller: { name: sName, gstin: sGstin, phone: sPhone, addr: sAddr, logo: sellerMeta.business_logo, bank: sellerMeta.bank_details },
            buyer: {
                name: $('bill-buyer-name')?.value || 'Customer Name',
                company: $('bill-buyer-company')?.value || '',
                phone: $('bill-buyer-phone')?.value || '',
                gstin: ($('bill-buyer-gstin')?.value || '').toUpperCase(),
                addr: $('bill-buyer-address')?.value || '',
                pos: $('bill-place-supply')?.value || ''
            },
            upiId, upiAmount, qrImgUrl,
            payTerms: $('bill-payment-terms')?.value || '',
            notes: $('bill-notes')?.value || '',
            terms: $('bill-terms')?.value || '',
            validRows: currentItems.filter(it => (it.name || '').trim() || Number(it.unit_price) > 0)
        };
    }

    function renderSummaryBlock(ctx, boxStyle) {
        const { s, sym } = ctx;
        return `
            <div style="${boxStyle}">
                <div style="display:flex;justify-content:space-between;margin-bottom:3px;"><span>Subtotal:</span><span>${sym}${s.subtotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>
                ${s.discountAmount > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:3px;color:#059669;"><span>Discount (${s.discPct}%):</span><span>-${sym}${s.discountAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>` : ''}
                ${s.taxMode === 'cgst_sgst' && s.taxTotal > 0 ? `
                    <div style="display:flex;justify-content:space-between;margin-bottom:3px;"><span>CGST:</span><span>${sym}${s.cgst.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>
                    <div style="display:flex;justify-content:space-between;margin-bottom:3px;"><span>SGST:</span><span>${sym}${s.sgst.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>
                ` : ''}
                ${s.taxMode === 'igst' && s.igst > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:3px;"><span>IGST:</span><span>${sym}${s.igst.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>` : ''}
                ${s.shipping > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:3px;"><span>Shipping:</span><span>${sym}${s.shipping.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>` : ''}
                ${s.roundOff !== 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:3px;color:#64748b;"><span>Round Off:</span><span>${s.roundOff > 0 ? '+' : ''}${s.roundOff.toFixed(2)}</span></div>` : ''}
                <div style="display:flex;justify-content:space-between;border-top:1.5px solid ${ctx.tpl.dark};padding-top:5px;margin-top:4px;font-weight:800;font-size:13px;color:${ctx.tpl.dark};">
                    <span>Grand Total:</span><span>${sym}${s.grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                </div>
                ${s.paid > 0 ? `
                    <div style="display:flex;justify-content:space-between;margin-top:4px;color:#059669;"><span>Paid:</span><span>${sym}${s.paid.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>
                    <div style="display:flex;justify-content:space-between;font-weight:700;color:#dc2626;"><span>Balance Due:</span><span>${sym}${s.balanceDue.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>
                ` : ''}
            </div>
        `;
    }

    function renderUpiCard(ctx) {
        if (!ctx.upiId) return '';
        return `
            <div style="display:flex;gap:8px;align-items:center;border:1px solid #cbd5e1;border-radius:6px;padding:6px 8px;background:#f8fafc;margin-top:6px;">
                <img src="${ctx.qrImgUrl}" alt="UPI QR" style="width:58px;height:58px;border-radius:4px;background:#fff;" onerror="this.style.display='none'">
                <div>
                    <div style="font-size:9px;font-weight:800;color:${ctx.tpl.primary};">SCAN &amp; PAY VIA UPI</div>
                    <div style="font-size:10px;font-weight:700;color:#0f172a;">${esc(ctx.upiId)}</div>
                    <div style="font-size:9px;color:#64748b;">GPay / PhonePe (${ctx.sym}${ctx.upiAmount.toLocaleString('en-IN')})</div>
                </div>
            </div>
        `;
    }

    function renderThermalSlip(ctx) {
        const { s, sym, seller, buyer } = ctx;
        const rows = ctx.validRows.length
            ? ctx.validRows.map(it => `
                <div style="border-bottom:1px dashed #cbd5e1;padding:4px 0;">
                    <div style="font-weight:700;">${esc(it.name || 'Item')}${it.sku ? ` (${esc(it.sku)})` : ''}</div>
                    <div style="display:flex;justify-content:space-between;font-size:10.5px;">
                        <span>${Number(it.qty || 0)} ${esc(it.unit)} x ${sym}${Number(it.unit_price || 0)} ${s.taxMode !== 'no_tax' ? `(+${Number(it.tax_rate || 0)}% GST)` : ''}</span>
                        <strong>${sym}${Number(it.line_total || 0).toFixed(2)}</strong>
                    </div>
                </div>
            `).join('')
            : `<div style="padding:10px 0;text-align:center;color:#94a3b8;">Add items to preview slip...</div>`;

        return `
            <div style="max-width:340px;margin:0 auto;font-family:'Courier New',monospace;color:#0f172a;">
                <div style="text-align:center;border-bottom:1.5px dashed #0f172a;padding-bottom:8px;margin-bottom:8px;">
                    <div style="font-size:15px;font-weight:800;text-transform:uppercase;">${esc(seller.name)}</div>
                    ${seller.addr ? `<div style="font-size:10px;">${esc(seller.addr)}</div>` : ''}
                    ${seller.gstin ? `<div style="font-size:10px;">GSTIN: ${esc(seller.gstin)}</div>` : ''}
                    ${seller.phone ? `<div style="font-size:10px;">Ph: ${esc(seller.phone)}</div>` : ''}
                </div>
                <div style="text-align:center;font-weight:800;font-size:12px;margin-bottom:6px;">*** ${esc(ctx.billType.toUpperCase())} ***</div>
                <div style="font-size:10.5px;border-bottom:1px dashed #0f172a;padding-bottom:6px;margin-bottom:6px;">
                    <div><strong>Bill No:</strong> ${esc(ctx.invNo)} | <strong>Date:</strong> ${esc(ctx.issueDate)}</div>
                    <div><strong>Customer:</strong> ${esc(buyer.name)}${buyer.company ? ` (${esc(buyer.company)})` : ''}</div>
                    ${buyer.gstin ? `<div><strong>Buyer GST:</strong> ${esc(buyer.gstin)}</div>` : ''}
                </div>
                <div style="margin-bottom:8px;">${rows}</div>
                <div style="border-top:1.5px dashed #0f172a;padding-top:6px;font-size:11px;">
                    <div style="display:flex;justify-content:space-between;"><span>Subtotal:</span><span>${sym}${s.subtotal.toFixed(2)}</span></div>
                    ${s.discountAmount > 0 ? `<div style="display:flex;justify-content:space-between;"><span>Discount:</span><span>-${sym}${s.discountAmount.toFixed(2)}</span></div>` : ''}
                    ${s.taxTotal > 0 ? `<div style="display:flex;justify-content:space-between;"><span>GST Tax:</span><span>${sym}${s.taxTotal.toFixed(2)}</span></div>` : ''}
                    ${s.shipping > 0 ? `<div style="display:flex;justify-content:space-between;"><span>Shipping:</span><span>${sym}${s.shipping.toFixed(2)}</span></div>` : ''}
                    <div style="display:flex;justify-content:space-between;font-size:14px;font-weight:800;border-top:1px dashed #0f172a;margin-top:4px;padding-top:4px;">
                        <span>TOTAL:</span><span>${sym}${s.grandTotal.toFixed(2)}</span>
                    </div>
                    ${s.paid > 0 ? `<div style="display:flex;justify-content:space-between;"><span>Paid / Bal:</span><span>${sym}${s.paid.toFixed(0)} / ${sym}${s.balanceDue.toFixed(0)}</span></div>` : ''}
                </div>
                ${ctx.upiId ? `<div style="text-align:center;margin-top:10px;border-top:1px dashed #0f172a;padding-top:8px;"><img src="${ctx.qrImgUrl}" style="width:82px;height:82px;"><div style="font-size:10px;font-weight:700;">UPI: ${esc(ctx.upiId)}</div></div>` : ''}
                <div style="text-align:center;font-size:10px;margin-top:10px;">--- Thank You for Your Business! ---</div>
            </div>
        `;
    }

    function renderA4Preview(preCalc) {
        const preview = $('bill-a4-preview');
        if (!preview) return;
        const ctx = getPreviewContext(preCalc);
        const { s, sym, tpl, seller, buyer } = ctx;

        // Reset paper wrapper width cleanly (narrow for 80mm thermal slip, full A4 width otherwise)
        preview.style.maxWidth = tpl.mode === 'thermal' ? '375px' : '580px';
        preview.style.padding = tpl.mode === 'gst_box' ? '16px 18px' : '22px 24px';

        if (tpl.mode === 'thermal') {
            preview.innerHTML = renderThermalSlip(ctx);
            return;
        }

        const stampColors = {
            Paid: 'border:#10b981;color:#059669;background:rgba(16,185,129,0.08);',
            Partial: 'border:#f59e0b;color:#d97706;background:rgba(245,158,11,0.08);',
            Unpaid: 'border:#ef4444;color:#dc2626;background:rgba(239,68,68,0.08);'
        };

        const isBoxed = tpl.mode === 'gst_box';
        const isDarkHeader = tpl.mode === 'luxury' || tpl.mode === 'corporate' || tpl.mode === 'retail';
        const isSwiss = tpl.mode === 'swiss';
        const isStripe = tpl.mode === 'stripe';

        const cellBorder = isBoxed ? 'border:1px solid #0f172a;' : 'border-bottom:1px solid #e2e8f0;';
        const thBg = isSwiss ? 'background:#fff;color:#0f172a;border-top:2px solid #0f172a;border-bottom:2px solid #0f172a;'
            : (isBoxed ? 'background:#f1f5f9;color:#0f172a;border:1px solid #0f172a;'
                : `background:${tpl.dark};color:#fff;`);

        const itemsHtml = ctx.validRows.length
            ? ctx.validRows.map((it, idx) => `
                <tr style="${idx % 2 === 1 && tpl.mode === 'corporate' ? 'background:#f8fafc;' : ''}">
                    <td style="padding:6px 4px;text-align:center;${cellBorder}">${idx + 1}</td>
                    <td style="padding:6px 5px;${cellBorder}">
                        <div style="font-weight:600;color:#0f172a;">${esc(it.name || 'Item')}</div>
                        ${it.sku ? `<div style="font-size:9px;color:#64748b;">SKU: ${esc(it.sku)}</div>` : ''}
                    </td>
                    <td style="padding:6px 4px;text-align:center;${cellBorder}">${esc(it.hsn_sac || '-')}</td>
                    <td style="padding:6px 4px;text-align:right;${cellBorder}">${Number(it.qty || 0)} ${esc(it.unit || 'pcs')}</td>
                    <td style="padding:6px 4px;text-align:right;${cellBorder}">${sym}${Number(it.unit_price || 0).toLocaleString('en-IN')}</td>
                    <td style="padding:6px 4px;text-align:center;${cellBorder}">${s.taxMode === 'no_tax' ? '0%' : Number(it.tax_rate || 0) + '%'}</td>
                    <td style="padding:6px 5px;text-align:right;font-weight:700;${cellBorder}">${sym}${Number(it.line_total || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                </tr>
            `).join('')
            : `<tr><td colspan="7" style="padding:14px;text-align:center;color:#94a3b8;${cellBorder}">Add items on the left to preview bill lines...</td></tr>`;

        const headerWrapperStyle = isDarkHeader
            ? `background:${tpl.dark};color:#ffffff;margin:-22px -24px 14px -24px;padding:18px 24px;border-bottom:4px solid ${tpl.primary};`
            : (isStripe
                ? `border-left:7px solid ${tpl.primary};background:${tpl.tint};padding:12px 14px;border-radius:0 8px 8px 0;margin-bottom:14px;`
                : (isBoxed
                    ? `border:1.5px solid #0f172a;padding:10px 12px;margin-bottom:10px;background:#ffffff;`
                    : `border-bottom:2px solid ${tpl.primary};padding-bottom:12px;margin-bottom:12px;`));

        const titleColor = isDarkHeader ? (tpl.mode === 'luxury' ? '#fbbf24' : '#ffffff') : tpl.primary;
        const subTextColor = isDarkHeader ? '#cbd5e1' : '#475569';
        const brandNameColor = isDarkHeader ? '#ffffff' : tpl.dark;
        const fontFamilyHead = tpl.mode === 'luxury' ? 'Georgia, serif' : 'inherit';

        const outerWrapStart = isBoxed ? `<div style="border:2px solid #0f172a;padding:10px;">` : (isStripe ? `<div style="border-left:4px solid ${tpl.primary};padding-left:10px;">` : `<div>`);

        preview.innerHTML = `
            ${outerWrapStart}
                ${isBoxed ? `<div style="text-align:center;font-size:10px;font-weight:800;letter-spacing:0.08em;border-bottom:1px solid #0f172a;padding-bottom:4px;margin-bottom:8px;">TAX INVOICE — ORIGINAL FOR RECIPIENT</div>` : ''}
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;${headerWrapperStyle}">
                    <div style="display:flex;gap:10px;align-items:flex-start;">
                        ${seller.logo ? `<img src="${esc(seller.logo)}" style="width:42px;height:42px;object-fit:contain;border-radius:6px;background:#fff;padding:2px;">` : ''}
                        <div>
                            <div style="font-size:16px;font-weight:800;font-family:${fontFamilyHead};color:${brandNameColor};letter-spacing:-0.01em;">${esc(seller.name)}</div>
                            ${seller.addr ? `<div style="font-size:10px;color:${subTextColor};max-width:255px;">${esc(seller.addr)}</div>` : ''}
                            <div style="font-size:10px;color:${subTextColor};">
                                ${seller.gstin ? `<strong>GSTIN:</strong> ${esc(seller.gstin)} ` : ''}
                                ${seller.phone ? `| <strong>Ph:</strong> ${esc(seller.phone)}` : ''}
                            </div>
                        </div>
                    </div>
                    <div style="text-align:right;">
                        <div style="font-size:14px;font-weight:800;color:${titleColor};text-transform:uppercase;">${esc(ctx.billType)}</div>
                        <div style="font-weight:700;font-size:12px;margin-top:2px;color:${isDarkHeader ? '#f8fafc' : '#0f172a'};">#${esc(ctx.invNo)}</div>
                        <div style="font-size:10px;color:${subTextColor};">Date: ${esc(ctx.issueDate)}${ctx.dueDate ? ` | Due: ${esc(ctx.dueDate)}` : ''}</div>
                        <span style="display:inline-block;margin-top:4px;padding:2px 8px;border-radius:4px;font-size:9px;font-weight:800;border:1px solid;${isDarkHeader ? 'background:#ffffff;color:' + (s.status === 'Paid' ? '#059669' : '#dc2626') + ';border-color:#ffffff;' : (stampColors[s.status] || stampColors.Unpaid)}">${s.status.toUpperCase()}</span>
                    </div>
                </div>

                <div style="display:grid;grid-template-columns:1.25fr 0.75fr;gap:10px;background:${isSwiss ? '#ffffff' : tpl.tint};border:${isBoxed ? '1px solid #0f172a' : '1px solid #e2e8f0'};border-radius:${isBoxed ? '0' : '6px'};padding:10px;margin-bottom:12px;">
                    <div>
                        <div style="font-size:9px;font-weight:700;text-transform:uppercase;color:#64748b;">Bill To / Consignee</div>
                        <div style="font-weight:700;font-size:12px;color:#0f172a;">${esc(buyer.name)}${buyer.company ? ` — ${esc(buyer.company)}` : ''}</div>
                        ${buyer.addr ? `<div style="font-size:10px;color:#475569;">${esc(buyer.addr)}</div>` : ''}
                        <div style="font-size:10px;color:#475569;">
                            ${buyer.phone ? `Ph: ${esc(buyer.phone)} ` : ''}
                            ${buyer.gstin ? `| <strong>GSTIN:</strong> ${esc(buyer.gstin)}` : ''}
                        </div>
                    </div>
                    <div style="text-align:right;">
                        <div style="font-size:9px;font-weight:700;text-transform:uppercase;color:#64748b;">Supply &amp; Tax</div>
                        <div style="font-size:10.5px;font-weight:700;color:#0f172a;">${s.taxMode === 'igst' ? 'IGST (Inter-State)' : (s.taxMode === 'cgst_sgst' ? 'CGST + SGST' : 'No Tax')}</div>
                        ${buyer.pos ? `<div style="font-size:10px;color:#475569;">Place of Supply: ${esc(buyer.pos)}</div>` : ''}
                    </div>
                </div>

                <table style="width:100%;border-collapse:collapse;margin-bottom:12px;font-size:10.5px;">
                    <thead>
                        <tr style="${thBg}">
                            <th style="padding:6px 4px;text-align:center;width:24px;${isBoxed ? 'border:1px solid #0f172a;' : ''}">#</th>
                            <th style="padding:6px 5px;text-align:left;${isBoxed ? 'border:1px solid #0f172a;' : ''}">Item &amp; SKU</th>
                            <th style="padding:6px 4px;text-align:center;${isBoxed ? 'border:1px solid #0f172a;' : ''}">HSN</th>
                            <th style="padding:6px 4px;text-align:right;${isBoxed ? 'border:1px solid #0f172a;' : ''}">Qty</th>
                            <th style="padding:6px 4px;text-align:right;${isBoxed ? 'border:1px solid #0f172a;' : ''}">Rate</th>
                            <th style="padding:6px 4px;text-align:center;${isBoxed ? 'border:1px solid #0f172a;' : ''}">GST</th>
                            <th style="padding:6px 5px;text-align:right;${isBoxed ? 'border:1px solid #0f172a;' : ''}">Amount</th>
                        </tr>
                    </thead>
                    <tbody>${itemsHtml}</tbody>
                </table>

                <div style="display:grid;grid-template-columns:1.1fr 0.9fr;gap:12px;align-items:start;border-top:1px solid #cbd5e1;padding-top:10px;">
                    <div>
                        <div style="font-size:9px;color:#64748b;font-weight:700;text-transform:uppercase;">Amount in Words</div>
                        <div style="font-size:10.5px;font-weight:600;color:#0f172a;margin-bottom:6px;">${esc(s.words)}</div>
                        ${renderUpiCard(ctx)}
                        ${seller.bank ? `<div style="margin-top:6px;font-size:9.5px;color:#475569;"><strong>Bank:</strong> ${esc(seller.bank)}</div>` : ''}
                    </div>
                    ${renderSummaryBlock(ctx, `background:${isSwiss ? '#fff' : '#f8fafc'};border:${isBoxed ? '1.5px solid #0f172a' : '1px solid #e2e8f0'};border-radius:${isBoxed ? '0' : '6px'};padding:8px 10px;font-size:10.5px;`)}
                </div>

                <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:12px;border-top:${isBoxed ? '1px solid #0f172a' : '1px dashed #cbd5e1'};padding-top:8px;font-size:9.5px;color:#64748b;">
                    <div style="max-width:65%;">
                        ${ctx.payTerms ? `<div><strong>Payment:</strong> ${esc(ctx.payTerms)}</div>` : ''}
                        ${ctx.notes ? `<div><strong>Notes:</strong> ${esc(ctx.notes)}</div>` : ''}
                        ${ctx.terms ? `<div><strong>Terms:</strong> ${esc(ctx.terms)}</div>` : ''}
                    </div>
                    <div style="text-align:right;">
                        <div style="font-weight:700;color:#0f172a;">For ${esc(seller.name)}</div>
                        <div style="margin-top:18px;border-top:1px solid #94a3b8;padding-top:2px;">Authorized Signatory</div>
                    </div>
                </div>
            </div>
        `;
    }

    // ── Open Studio (Blank / AI / Customer / Buyer Profile / Existing Invoice) ─
    async function openStudio(opts = {}) {
        const modal = $('invoice-studio-modal');
        if (!modal) return;
        await loadStudioCatalogs();

        currentEditingId = opts.invoiceId || null;
        lastMatchedBuyerProfile = null;
        $('bill-clone-last-items-btn').style.display = 'none';
        $('bill-ai-prompt').value = '';
        $('bill-studio-status').textContent = currentEditingId ? 'Editing saved bill' : 'New draft';

        if (opts.invoice) {
            populateStudioFromData(opts.invoice);
        } else if (opts.buyerProfile) {
            populateBlankStudio();
            applyBuyerProfileToForm(opts.buyerProfile, Boolean(opts.cloneItems));
            if (opts.buyerProfile.customer_id) {
                $('bill-customer-select').value = String(opts.buyerProfile.customer_id);
                $('bill-ai-chat-btn').style.display = 'inline-flex';
            }
            $('bill-studio-status').textContent = `Pre-filled details for ${opts.buyerProfile.buyer_name}`;
        } else if (opts.customerId) {
            try {
                const res = await fetch(`/api/customers/${opts.customerId}/bill-prefill`);
                if (res.ok) {
                    const pre = await res.json();
                    populateStudioFromData({
                        ...pre,
                        bill_type: 'Tax Invoice',
                        issue_date: todayISO(0),
                        due_date: todayISO(7),
                        round_off_enabled: true,
                        discount_percent: 0,
                        shipping_charge: 0,
                        amount_paid: 0
                    });
                    if (pre.recent_chat_text && $('bill-ai-prompt')) {
                        $('bill-ai-prompt').placeholder = 'Click "Read Chat" to auto-fill items from conversation!';
                    }
                }
            } catch (e) {
                populateBlankStudio(opts.customerId);
            }
        } else {
            populateBlankStudio();
            if (opts.loadSample) loadSampleBillData();
        }

        if (opts.focusAI && $('bill-ai-prompt')) {
            setTimeout(() => $('bill-ai-prompt').focus(), 120);
        }
        modal.style.display = 'flex';
    }

    function populateBlankStudio(customerId = '') {
        $('bill-studio-title').textContent = 'Create New GST Bill';
        $('bill-seller-name').value = sellerMeta.business_name || '';
        $('bill-seller-gstin').value = sellerMeta.gst_number || '';
        $('bill-seller-phone').value = sellerMeta.business_phone || '';
        $('bill-seller-address').value = sellerMeta.business_address || '';

        $('bill-type').value = 'Tax Invoice';
        $('bill-number').value = `${sellerMeta.invoice_prefix || 'INV'}-${new Date().getFullYear()}-AUTO`;
        $('bill-issue-date').value = todayISO(0);
        $('bill-due-date').value = todayISO(7);
        $('bill-tax-mode').value = 'cgst_sgst';
        $('bill-currency').value = sellerMeta.currency || 'INR';
        $('bill-round-off').checked = true;
        $('bill-deduct-stock').checked = false;
        $('bill-customer-select').value = customerId ? String(customerId) : '';
        $('bill-buyer-name').value = '';
        $('bill-buyer-company').value = '';
        $('bill-buyer-gstin').value = '';
        $('bill-buyer-phone').value = '';
        $('bill-place-supply').value = '';
        $('bill-buyer-address').value = '';
        $('bill-disc-pct').value = 0;
        $('bill-shipping').value = 0;
        $('bill-paid').value = 0;
        $('bill-upi-id').value = sellerMeta.upi_id || '';
        $('bill-payment-terms').value = sellerMeta.payment_terms || '50% advance, 50% prior to dispatch';
        $('bill-notes').value = '';
        $('bill-terms').value = sellerMeta.invoice_terms || '';
        $('bill-ai-chat-btn').style.display = customerId ? 'inline-flex' : 'none';
        currentItems = [{ product_id: null, sku: '', name: '', hsn_sac: '', unit: 'pcs', qty: 1, unit_price: 0, discount_pct: 0, tax_rate: 5 }];
        setActiveTemplate('classic_indigo', false);
        calculateLiveSummary();
        renderItemsRows();
        renderA4Preview();
    }

    function populateStudioFromData(d) {
        $('bill-studio-title').textContent = currentEditingId ? `Edit Bill ${d.invoice_number || ''}` : 'Create New GST Bill';
        $('bill-seller-name').value = d.seller_name || (d.seller && d.seller.business_name) || sellerMeta.business_name || '';
        $('bill-seller-gstin').value = d.seller_gstin || (d.seller && d.seller.gst_number) || sellerMeta.gst_number || '';
        $('bill-seller-phone').value = d.seller_phone || (d.seller && d.seller.business_phone) || sellerMeta.business_phone || '';
        $('bill-seller-address').value = d.seller_address || (d.seller && d.seller.business_address) || sellerMeta.business_address || '';

        $('bill-type').value = d.bill_type || 'Tax Invoice';
        $('bill-number').value = d.invoice_number || `${sellerMeta.invoice_prefix || 'INV'}-${new Date().getFullYear()}-AUTO`;
        $('bill-issue-date').value = d.issue_date || todayISO(0);
        $('bill-due-date').value = d.due_date || todayISO(7);
        $('bill-tax-mode').value = d.tax_mode || 'cgst_sgst';
        $('bill-currency').value = d.currency || sellerMeta.currency || 'INR';
        $('bill-round-off').checked = d.round_off_enabled !== false;
        $('bill-deduct-stock').checked = Boolean(d.stock_deducted);
        $('bill-customer-select').value = d.customer_id ? String(d.customer_id) : '';
        $('bill-buyer-name').value = d.buyer_name || '';
        $('bill-buyer-company').value = d.buyer_company || '';
        $('bill-buyer-gstin').value = d.buyer_gstin || '';
        $('bill-buyer-phone').value = d.buyer_phone || '';
        $('bill-place-supply').value = d.place_of_supply || '';
        $('bill-buyer-address').value = d.buyer_address || '';
        $('bill-disc-pct').value = d.discount_percent || 0;
        $('bill-shipping').value = d.shipping_charge || 0;
        $('bill-paid').value = d.amount_paid || 0;
        $('bill-upi-id').value = d.upi_id || sellerMeta.upi_id || '';
        $('bill-payment-terms').value = d.payment_terms || sellerMeta.payment_terms || '';
        $('bill-notes').value = d.notes || '';
        $('bill-terms').value = d.terms_and_conditions || sellerMeta.invoice_terms || '';
        $('bill-ai-chat-btn').style.display = d.customer_id ? 'inline-flex' : 'none';

        currentItems = (d.items && d.items.length)
            ? d.items.map(it => ({ ...it }))
            : [{ product_id: null, sku: '', name: '', hsn_sac: '', unit: 'pcs', qty: 1, unit_price: 0, discount_pct: 0, tax_rate: 5 }];
        setActiveTemplate(d.template_style || 'classic_indigo', false);
        calculateLiveSummary();
        renderItemsRows();
        renderA4Preview();
    }

    function loadSampleBillData() {
        if (!$('bill-seller-name').value.trim() || $('bill-seller-name').value.trim() === 'AI Sale OS') {
            $('bill-seller-name').value = sellerMeta.business_name !== 'AI Sale OS' ? sellerMeta.business_name : 'Kesar Fashion House';
        }
        if (!$('bill-seller-gstin').value.trim()) $('bill-seller-gstin').value = '24AABCK9123H1Z5';
        if (!$('bill-seller-phone').value.trim()) $('bill-seller-phone').value = '+91 98250 11223';
        if (!$('bill-seller-address').value.trim()) $('bill-seller-address').value = 'Ring Road Textile Market, Surat, Gujarat';

        $('bill-buyer-name').value = 'Ramesh Agarwal';
        $('bill-buyer-company').value = 'Ramesh Vastra Bhandar';
        $('bill-buyer-gstin').value = '08AABCU9603R1ZM';
        $('bill-buyer-phone').value = '+91 98290 44556';
        $('bill-place-supply').value = 'Jaipur, Rajasthan';
        $('bill-buyer-address').value = 'Shop 42, Johari Bazar, Jaipur 302003';
        $('bill-disc-pct').value = 5;
        $('bill-shipping').value = 350;
        $('bill-paid').value = 25000;
        if (!$('bill-upi-id').value.trim()) $('bill-upi-id').value = 'kesarfashion@okaxis';
        $('bill-notes').value = 'Dispatched via VRL Logistics — 3 Bales';
        $('bill-terms').value = 'Goods once sold will be replaced only for manufacturing defects within 7 days.';

        currentItems = [
            { product_id: null, sku: 'KRT-101', name: 'Jaipuri Cotton Kurti Set (M-XXL)', hsn_sac: '6204', unit: 'pcs', qty: 120, unit_price: 265, discount_pct: 0, tax_rate: 5 },
            { product_id: null, sku: 'LIN-204', name: 'Pure Linen Formal Shirt', hsn_sac: '6205', unit: 'pcs', qty: 60, unit_price: 450, discount_pct: 0, tax_rate: 5 },
            { product_id: null, sku: 'DNM-309', name: 'Stretch Denim Jacket', hsn_sac: '6201', unit: 'pcs', qty: 25, unit_price: 780, discount_pct: 0, tax_rate: 12 }
        ];
        calculateLiveSummary();
        renderItemsRows();
        renderA4Preview();
        $('bill-studio-status').textContent = 'Sample wholesale GST data loaded — switch 8 designs on the right!';
        toast('Sample GST bill data loaded!');
    }

    // ── Save Seller Defaults into DB Settings ──────────────────
    async function saveSellerAsDefault() {
        const sName = ($('bill-seller-name')?.value || '').trim();
        const sGstin = ($('bill-seller-gstin')?.value || '').trim().toUpperCase();
        const sPhone = ($('bill-seller-phone')?.value || '').trim();
        const sAddr = ($('bill-seller-address')?.value || '').trim();
        if (!sName) return toast('Enter Company Name first', 'error');
        try {
            await Promise.all([
                fetch('/settings', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        business_name: sName,
                        gst_number: sGstin,
                        business_phone: sPhone,
                        business_address: sAddr
                    })
                }),
                fetch('/api/company-brain', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        gst_number: sGstin,
                        location: sAddr,
                        upi_id: ($('bill-upi-id')?.value || '').trim()
                    })
                })
            ]);
            sellerMeta.business_name = sName;
            sellerMeta.gst_number = sGstin;
            sellerMeta.business_phone = sPhone;
            sellerMeta.business_address = sAddr;
            toast(`Saved "${sName}" as default company header!`);
        } catch {
            toast('Could not save default company profile', 'error');
        }
    }

    // ── Save / Update Invoice API ──────────────────────────────
    async function saveCurrentInvoice() {
        const buyerName = ($('bill-buyer-name')?.value || '').trim();
        if (!buyerName) {
            toast('Please enter Buyer Name', 'error');
            $('bill-buyer-name')?.focus();
            return null;
        }
        const validItems = currentItems.filter(it => (it.name || '').trim());
        if (!validItems.length) {
            toast('Add at least one line item', 'error');
            return null;
        }

        const custSelVal = $('bill-customer-select')?.value || '';
        const linkedCustomerId = (custSelVal && !custSelVal.startsWith('bp:')) ? parseInt(custSelVal, 10) : null;
        const invNoRaw = ($('bill-number')?.value || '').trim();
        const payload = {
            customer_id: linkedCustomerId,
            invoice_number: invNoRaw.endsWith('-AUTO') ? '' : invNoRaw,
            bill_type: $('bill-type').value,
            issue_date: $('bill-issue-date').value,
            due_date: $('bill-due-date').value,
            template_style: selectedTemplate,
            seller_name: ($('bill-seller-name')?.value || '').trim(),
            seller_gstin: ($('bill-seller-gstin')?.value || '').trim().toUpperCase(),
            seller_phone: ($('bill-seller-phone')?.value || '').trim(),
            seller_address: ($('bill-seller-address')?.value || '').trim(),
            buyer_name: buyerName,
            buyer_company: $('bill-buyer-company').value,
            buyer_gstin: $('bill-buyer-gstin').value,
            buyer_phone: $('bill-buyer-phone').value,
            buyer_address: $('bill-buyer-address').value,
            place_of_supply: $('bill-place-supply').value,
            currency: $('bill-currency').value,
            tax_mode: $('bill-tax-mode').value,
            round_off_enabled: $('bill-round-off').checked,
            discount_percent: parseFloat($('bill-disc-pct').value || 0) || 0,
            shipping_charge: parseFloat($('bill-shipping').value || 0) || 0,
            amount_paid: parseFloat($('bill-paid').value || 0) || 0,
            upi_id: $('bill-upi-id').value,
            payment_terms: $('bill-payment-terms').value,
            notes: $('bill-notes').value,
            terms_and_conditions: $('bill-terms').value,
            deduct_stock: $('bill-deduct-stock').checked,
            items: validItems.map(it => ({
                product_id: it.product_id || null,
                sku: it.sku || '',
                name: it.name,
                hsn_sac: it.hsn_sac || '',
                unit: it.unit || 'pcs',
                qty: Number(it.qty) || 1,
                unit_price: Number(it.unit_price) || 0,
                discount_pct: Number(it.discount_pct) || 0,
                tax_rate: Number(it.tax_rate) || 0
            }))
        };

        const btn = $('bill-save-btn');
        if (btn) btn.disabled = true;
        try {
            const url = currentEditingId ? `/api/invoices/${currentEditingId}` : '/api/invoices';
            const method = currentEditingId ? 'PUT' : 'POST';
            const res = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                toast(err.detail || 'Failed to save bill', 'error');
                return null;
            }
            const saved = await res.json();
            currentEditingId = saved.id;
            $('bill-number').value = saved.invoice_number;
            $('bill-studio-status').textContent = `Saved: ${saved.invoice_number} (${saved.status})`;
            toast(`Bill ${saved.invoice_number} saved!`);
            loadInvoicesPage();
            return saved;
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // ── AI Draft Auto-Fill ─────────────────────────────────────
    async function runAIDraft(useChatOnly = false) {
        const custSelVal = $('bill-customer-select')?.value || '';
        const custId = (custSelVal && !custSelVal.startsWith('bp:')) ? parseInt(custSelVal, 10) : null;
        const promptText = useChatOnly ? '' : ($('bill-ai-prompt')?.value || '').trim();
        if (!useChatOnly && !promptText && !custId) {
            return toast('Enter WhatsApp order text or select a CRM customer', 'error');
        }
        const statusEl = $('bill-studio-status');
        if (statusEl) statusEl.textContent = 'AI extracting bill lines...';
        try {
            const res = await fetch('/api/invoices/ai-draft', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ raw_text: promptText, customer_id: custId })
            });
            if (!res.ok) return toast('AI extraction failed', 'error');
            const data = await res.json();
            const d = data.draft || {};
            if (d.bill_type) $('bill-type').value = d.bill_type;
            if (d.buyer_name) $('bill-buyer-name').value = d.buyer_name;
            if (d.buyer_company) $('bill-buyer-company').value = d.buyer_company;
            if (d.buyer_phone) $('bill-buyer-phone').value = d.buyer_phone;
            if (d.buyer_gstin) $('bill-buyer-gstin').value = d.buyer_gstin;
            if (d.buyer_address) $('bill-buyer-address').value = d.buyer_address;
            if (d.place_of_supply) $('bill-place-supply').value = d.place_of_supply;
            if (d.tax_mode) $('bill-tax-mode').value = d.tax_mode;
            if (d.discount_percent !== undefined) $('bill-disc-pct').value = d.discount_percent;
            if (d.shipping_charge !== undefined) $('bill-shipping').value = d.shipping_charge;
            if (d.notes) $('bill-notes').value = d.notes;
            if (d.items && d.items.length) {
                currentItems = d.items.map(it => ({ ...it }));
            }
            calculateLiveSummary();
            renderItemsRows();
            renderA4Preview();
            if (statusEl) statusEl.textContent = `AI filled ${currentItems.length} item(s)!`;
            toast(`AI extracted ${currentItems.length} bill item(s)!`);
        } catch (e) {
            toast('Error running AI Bill Fill', 'error');
            if (statusEl) statusEl.textContent = 'AI extraction error';
        }
    }

    // ── Invoices Register Table Page ───────────────────────────
    async function loadInvoicesPage() {
        const tbody = $('invoices-tbody');
        if (!tbody) return;
        const q = ($('inv-search-input')?.value || '').trim();
        const params = new URLSearchParams();
        if (currentFilter === 'Tax Invoice' || currentFilter === 'Proforma Invoice') {
            params.set('bill_type', currentFilter);
        } else if (currentFilter !== 'all') {
            params.set('status', currentFilter);
        }
        if (q) params.set('q', q);

        try {
            const res = await fetch(`/api/invoices?${params.toString()}`);
            if (!res.ok) return;
            const data = await res.json();
            allInvoicesCache = data.invoices || [];
            const st = data.stats || {};
            const sym = curSymbol(st.currency);

            if ($('inv-kpi-billed')) $('inv-kpi-billed').textContent = `${sym}${Number(st.total_billed || 0).toLocaleString('en-IN')}`;
            if ($('inv-kpi-collected')) $('inv-kpi-collected').textContent = `${sym}${Number(st.total_collected || 0).toLocaleString('en-IN')}`;
            if ($('inv-kpi-pending')) $('inv-kpi-pending').textContent = `${sym}${Number(st.pending_balance || 0).toLocaleString('en-IN')}`;
            if ($('inv-kpi-count')) $('inv-kpi-count').textContent = `${st.count || 0} (${st.paid_count || 0} Paid)`;

            if (!allInvoicesCache.length) {
                tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:28px;color:var(--text-muted);">No matching bills found. Click <strong>New GST Bill</strong> or <strong>AI Auto-Bill</strong> above!</td></tr>`;
                return;
            }

            tbody.innerHTML = allInvoicesCache.map(inv => {
                const pillClass = `bill-status-${(inv.status || 'unpaid').toLowerCase()}`;
                const sSym = curSymbol(inv.currency);
                const tplBadge = (TEMPLATE_CATALOG[inv.template_style] || {}).label || 'Classic';
                return `
                    <tr>
                        <td>
                            <strong>${esc(inv.invoice_number)}</strong>
                            <div style="font-size:0.68rem;color:var(--text-muted);">${esc(tplBadge)}</div>
                        </td>
                        <td>
                            <div style="font-size:0.82rem;font-weight:600;">${esc(inv.bill_type)}</div>
                            <div style="font-size:0.72rem;color:var(--text-muted);">${esc(inv.issue_date)}</div>
                        </td>
                        <td>
                            <button type="button" class="bill-buyer-quick-link inv-act-new-for-buyer" data-id="${inv.id}" title="Click to create a NEW bill pre-filled with ${esc(inv.buyer_name)}'s saved details">${esc(inv.buyer_name)}</button>
                            <div style="font-size:0.72rem;color:var(--text-muted);">
                                ${inv.buyer_company ? esc(inv.buyer_company) + ' ' : ''}
                                ${inv.buyer_gstin ? `• GST: ${esc(inv.buyer_gstin)}` : ''}
                            </div>
                        </td>
                        <td><strong>${sSym}${Number(inv.grand_total || 0).toLocaleString('en-IN')}</strong></td>
                        <td style="color:${inv.balance_due > 0 ? '#dc2626' : '#059669'};font-weight:600;">
                            ${sSym}${Number(inv.balance_due || 0).toLocaleString('en-IN')}
                        </td>
                        <td><span class="bill-status-pill ${pillClass}">${esc(inv.status)}</span></td>
                        <td>
                            <div style="display:flex;gap:5px;flex-wrap:wrap;">
                                <button type="button" class="btn-secondary btn-sm inv-act-edit" data-id="${inv.id}" title="Edit / Change Design / Print PDF"><i class="fa-solid fa-pen-to-square"></i> Edit / PDF</button>
                                ${inv.status !== 'Paid' ? `<button type="button" class="btn-secondary btn-sm inv-act-paid" data-id="${inv.id}" title="Mark Fully Paid" style="color:#059669;"><i class="fa-solid fa-check"></i> Paid</button>` : ''}
                                ${inv.customer_id ? `<button type="button" class="btn-secondary btn-sm inv-act-send" data-id="${inv.id}" title="Send to Buyer Chat"><i class="fa-solid fa-paper-plane"></i></button>` : ''}
                                <button type="button" class="btn-secondary btn-sm inv-act-del" data-id="${inv.id}" style="color:#ef4444;" title="Delete"><i class="fa-solid fa-trash"></i></button>
                            </div>
                        </td>
                    </tr>
                `;
            }).join('');

            // Click Buyer Name -> Opens NEW bill pre-filled with that person's details!
            tbody.querySelectorAll('.inv-act-new-for-buyer').forEach(b => b.addEventListener('click', async () => {
                const inv = allInvoicesCache.find(x => x.id === Number(b.dataset.id));
                if (!inv) return;
                await openStudio({
                    buyerProfile: {
                        customer_id: inv.customer_id,
                        buyer_name: inv.buyer_name,
                        buyer_company: inv.buyer_company,
                        buyer_phone: inv.buyer_phone,
                        buyer_email: inv.buyer_email,
                        buyer_gstin: inv.buyer_gstin,
                        buyer_address: inv.buyer_address,
                        place_of_supply: inv.place_of_supply,
                        tax_mode: inv.tax_mode,
                        template_style: inv.template_style,
                        upi_id: inv.upi_id,
                        payment_terms: inv.payment_terms,
                        terms_and_conditions: inv.terms_and_conditions,
                        last_invoice_number: inv.invoice_number,
                        last_items: inv.items || []
                    }
                });
                toast(`Pre-filled ${inv.buyer_name}'s details — add items for the new bill!`);
            }));

            tbody.querySelectorAll('.inv-act-edit').forEach(b => b.addEventListener('click', async () => {
                const inv = allInvoicesCache.find(x => x.id === Number(b.dataset.id));
                if (inv) await openStudio({ invoiceId: inv.id, invoice: inv });
            }));
            tbody.querySelectorAll('.inv-act-paid').forEach(b => b.addEventListener('click', async () => {
                const res = await fetch(`/api/invoices/${b.dataset.id}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ status: 'Paid', deduct_stock: true })
                });
                if (res.ok) { toast('Bill marked Paid!'); loadInvoicesPage(); }
            }));
            tbody.querySelectorAll('.inv-act-send').forEach(b => b.addEventListener('click', async () => {
                const res = await fetch(`/api/invoices/${b.dataset.id}/send-chat`, { method: 'POST' });
                if (res.ok) { toast('Bill sent to customer chat!'); if (typeof fetchCustomers === 'function') fetchCustomers(false); }
                else toast('Could not send bill to chat', 'error');
            }));
            tbody.querySelectorAll('.inv-act-del').forEach(b => b.addEventListener('click', async () => {
                if (!confirm('Delete this invoice permanently?')) return;
                const res = await fetch(`/api/invoices/${b.dataset.id}`, { method: 'DELETE' });
                if (res.ok) { toast('Invoice deleted'); loadInvoicesPage(); }
            }));
        } catch (e) {
            console.error('[Billing] Failed loading invoices:', e);
        }
    }

    function printA4Invoice() {
        const html = $('bill-a4-preview')?.innerHTML || '';
        const invNo = $('bill-number')?.value || 'Invoice';
        const isThermal = selectedTemplate === 'thermal_pos';
        const win = window.open('', '_blank', isThermal ? 'width=440,height=800' : 'width=900,height=960');
        if (!win) return window.print();
        const pageRule = isThermal ? '@page{size:80mm auto;margin:4mm;}' : '@page{size:A4;margin:10mm;}';
        win.document.write(`<!doctype html><html><head><title>${esc(invNo)}</title>
            <style>${pageRule}*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact;}body{font-family:Inter,Arial,sans-serif;color:#0f172a;margin:0;padding:${isThermal ? '6px' : '16px'};font-size:12px;line-height:1.45;}img{max-width:100%;}</style>
            </head><body>${html}</body></html>`);
        win.document.close();
        setTimeout(() => win.print(), 280);
    }

    function buildWhatsAppTextFallback() {
        const ctx = getPreviewContext();
        const { s, sym, seller, buyer } = ctx;
        const lines = [
            `*${ctx.billType.toUpperCase()} — ${ctx.invNo}*`,
            `From: ${seller.name}${seller.gstin ? ` (GST: ${seller.gstin})` : ''}`,
            `Bill To: ${buyer.name}${buyer.company ? ` (${buyer.company})` : ''}`,
            '',
            '*Items:*',
            ...ctx.validRows.map((i, idx) =>
                `${idx + 1}. ${i.name} (${i.qty} ${i.unit || 'pcs'} x ${sym}${i.unit_price}) = ${sym}${i.line_total}`
            ),
            '',
            `*Grand Total: ${sym}${s.grandTotal.toLocaleString('en-IN')}*`
        ];
        if (s.paid > 0) lines.push(`Paid: ${sym}${s.paid} | *Balance Due: ${sym}${s.balanceDue}*`);
        if (ctx.upiId && s.balanceDue > 0) lines.push(`Pay via UPI: ${ctx.upiId}`);
        return lines.join('\n');
    }

    // ── Init DOM Events ────────────────────────────────────────
    document.addEventListener('DOMContentLoaded', () => {
        $('inv-new-btn')?.addEventListener('click', () => openStudio({}));
        $('inv-ai-open-btn')?.addEventListener('click', () => openStudio({ focusAI: true }));
        $('inv-refresh-btn')?.addEventListener('click', loadInvoicesPage);
        $('inv-search-input')?.addEventListener('input', loadInvoicesPage);

        $('inv-filter-tabs')?.querySelectorAll('.inv-pill').forEach(btn => {
            btn.addEventListener('click', () => {
                $('inv-filter-tabs').querySelectorAll('.inv-pill').forEach(p => p.classList.remove('active'));
                btn.classList.add('active');
                currentFilter = btn.dataset.filter || 'all';
                loadInvoicesPage();
            });
        });

        const modal = $('invoice-studio-modal');
        $('bill-studio-close')?.addEventListener('click', () => { if (modal) modal.style.display = 'none'; });
        modal?.addEventListener('click', (e) => { if (e.target === modal) modal.style.display = 'none'; });

        $('bill-template-picker')?.querySelectorAll('.bill-tpl-pill').forEach(btn => {
            btn.addEventListener('click', () => setActiveTemplate(btn.dataset.tpl, true));
        });

        $('bill-sample-btn')?.addEventListener('click', loadSampleBillData);
        $('bill-save-seller-default-btn')?.addEventListener('click', saveSellerAsDefault);
        $('bill-clone-last-items-btn')?.addEventListener('click', () => {
            if (lastMatchedBuyerProfile) {
                applyBuyerProfileToForm(lastMatchedBuyerProfile, true);
                toast('Cloned items from previous bill!');
            }
        });

        $('bill-add-item-btn')?.addEventListener('click', () => {
            currentItems.push({ product_id: null, sku: '', name: '', hsn_sac: '', unit: 'pcs', qty: 1, unit_price: 0, discount_pct: 0, tax_rate: 5 });
            calculateLiveSummary();
            renderItemsRows();
            renderA4Preview();
        });

        $('bill-customer-select')?.addEventListener('change', async (e) => {
            const val = e.target.value;
            if (!val) {
                $('bill-ai-chat-btn').style.display = 'none';
                $('bill-clone-last-items-btn').style.display = 'none';
                return;
            }
            if (val.startsWith('bp:')) {
                const idx = parseInt(val.slice(3), 10);
                const prof = savedBuyerProfiles[idx];
                if (prof) {
                    applyBuyerProfileToForm(prof, false);
                    $('bill-ai-chat-btn').style.display = prof.customer_id ? 'inline-flex' : 'none';
                    toast(`Auto-filled saved details for ${prof.buyer_name}!`);
                }
                return;
            }
            $('bill-ai-chat-btn').style.display = 'inline-flex';
            try {
                const res = await fetch(`/api/customers/${val}/bill-prefill`);
                if (res.ok) {
                    const pre = await res.json();
                    applyBuyerProfileToForm(pre, false);
                    toast(`Auto-filled details for ${pre.buyer_name}!`);
                    return;
                }
            } catch {}
            const c = billingCustomers.find(x => String(x.id) === String(val));
            if (c) applyBuyerProfileToForm({ buyer_name: c.name, buyer_company: c.buyer_company_name, buyer_phone: c.phone, buyer_address: c.city, place_of_supply: c.city }, false);
        });

        // Typing/selecting an existing buyer's name auto-fills their GSTIN/address/phone/company!
        $('bill-buyer-name')?.addEventListener('change', (e) => {
            const typed = (e.target.value || '').trim().toLowerCase();
            if (!typed) return;
            const match = savedBuyerProfiles.find(b => (b.buyer_name || '').trim().toLowerCase() === typed);
            if (match) {
                applyBuyerProfileToForm(match, false);
                toast(`Auto-filled saved details for ${match.buyer_name}!`);
            }
        });

        [
            'bill-seller-name', 'bill-seller-gstin', 'bill-seller-phone', 'bill-seller-address',
            'bill-type', 'bill-number', 'bill-issue-date', 'bill-due-date', 'bill-tax-mode',
            'bill-currency', 'bill-round-off', 'bill-buyer-name', 'bill-buyer-company',
            'bill-buyer-gstin', 'bill-buyer-phone', 'bill-place-supply', 'bill-buyer-address',
            'bill-disc-pct', 'bill-shipping', 'bill-paid', 'bill-upi-id', 'bill-payment-terms',
            'bill-notes', 'bill-terms'
        ].forEach(id => {
            const el = $(id);
            if (!el) return;
            const evt = (el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'date') ? 'change' : 'input';
            el.addEventListener(evt, () => {
                calculateLiveSummary();
                if (id === 'bill-tax-mode' || id === 'bill-currency') renderItemsRows();
                renderA4Preview();
            });
        });

        $('bill-ai-extract-btn')?.addEventListener('click', () => runAIDraft(false));
        $('bill-ai-chat-btn')?.addEventListener('click', () => runAIDraft(true));
        $('bill-save-btn')?.addEventListener('click', saveCurrentInvoice);
        $('bill-print-btn')?.addEventListener('click', printA4Invoice);
        $('bill-copy-text-btn')?.addEventListener('click', async () => {
            const txt = buildWhatsAppTextFallback();
            try { await navigator.clipboard.writeText(txt); toast('Bill text copied for WhatsApp!'); }
            catch { toast('Copy failed — use Print / Send to Chat', 'error'); }
        });
        $('bill-send-chat-btn')?.addEventListener('click', async () => {
            const saved = await saveCurrentInvoice();
            if (!saved) return;
            if (!saved.customer_id) {
                return toast('Saved! Link a CRM Customer to send directly into Chat', 'error');
            }
            const res = await fetch(`/api/invoices/${saved.id}/send-chat`, { method: 'POST' });
            if (res.ok) {
                const data = await res.json();
                const selId = typeof window.getSelectedBillingCustomerId === 'function' ? window.getSelectedBillingCustomerId() : null;
                if (data.message && selId === saved.customer_id && typeof appendMessage === 'function') {
                    appendMessage(data.message);
                }
                if (typeof fetchCustomers === 'function') await fetchCustomers(false);
                toast(`Bill ${saved.invoice_number} sent to customer chat!`);
            } else {
                toast('Saved bill, but chat dispatch failed', 'error');
            }
        });
    });

    window.BillingStudio = {
        openNew: (opts = {}) => openStudio(opts),
        openForCustomer: (customerId) => openStudio({ customerId }),
        loadInvoicesPage
    };
})();
