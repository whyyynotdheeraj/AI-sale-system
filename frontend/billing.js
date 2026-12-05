// ==========================================
// AI Sale OS - Advanced GST Bill & Invoice Studio (billing.js)
// ==========================================

(() => {
    let billingProducts = [];
    let billingCustomers = [];
    let sellerMeta = {
        business_name: 'AI Sale OS',
        business_logo: '',
        business_address: '',
        business_phone: '',
        business_email: '',
        gst_number: '',
        invoice_prefix: 'INV',
        upi_id: '',
        bank_details: '',
        invoice_terms: ''
    };
    let currentFilter = 'all';
    let currentEditingId = null;
    let currentItems = [];
    let allInvoicesCache = [];

    const $ = (id) => document.getElementById(id);
    const toast = (msg, type = 'success') => {
        if (typeof showToast === 'function') showToast(msg, type);
    };
    const esc = (s) => (typeof escapeHtml === 'function' ? escapeHtml(s) : String(s || ''));
    const curSymbol = (c) => ((c || 'INR').toUpperCase() === 'USD' ? '$' : '₹');

    function todayISO(offsetDays = 0) {
        const d = new Date(Date.now() + offsetDays * 86400000);
        return d.toISOString().slice(0, 10);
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

    // ── Load Seller Context, Live Products & Customers ─────────
    async function loadStudioCatalogs() {
        try {
            const [settRes, brainRes, prodRes] = await Promise.all([
                fetch('/api/settings'),
                fetch('/api/company-brain'),
                fetch('/api/products')
            ]);
            if (settRes.ok) {
                const s = await settRes.json();
                sellerMeta.business_name = s.business_name || sellerMeta.business_name;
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
        } catch (e) {
            console.warn('[Billing] Catalog preload failed:', e);
        }

        // Sync CRM customers dropdown
        const custList = typeof window.getBillingCustomerList === 'function' ? window.getBillingCustomerList() : [];
        billingCustomers = custList || [];
        const sel = $('bill-customer-select');
        if (sel) {
            const prev = sel.value;
            sel.innerHTML = `<option value="">-- Walk-in / Manual Buyer --</option>` +
                billingCustomers.map(c => `<option value="${c.id}">${esc(c.name)}${c.buyer_company_name ? ' (' + esc(c.buyer_company_name) + ')' : ''}</option>`).join('');
            if (prev) sel.value = prev;
        }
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
                <td class="bi-row-total" style="text-align:right;font-weight:700;white-space:nowrap;">${sym}${Number(it.line_total || 0).toLocaleString()}</td>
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
                tr.querySelector('.bi-row-total').textContent = `${curSymbol(calc.currency)}${Number(item.line_total || 0).toLocaleString()}`;
                renderA4Preview(calc);
            });

            const bindNum = (cls, key, isSelect = false) => {
                tr.querySelector(cls).addEventListener(isSelect ? 'change' : 'input', (e) => {
                    item[key] = isSelect ? parseFloat(e.target.value) : (e.target.value === '' ? 0 : parseFloat(e.target.value));
                    const calc = calculateLiveSummary();
                    tr.querySelector('.bi-row-total').textContent = `${curSymbol(calc.currency)}${Number(item.line_total || 0).toLocaleString()}`;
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

    // ── Live A4 Print-Ready Preview Renderer ───────────────────
    function renderA4Preview(preCalc) {
        const preview = $('bill-a4-preview');
        if (!preview) return;
        const s = preCalc || calculateLiveSummary();
        const sym = curSymbol(s.currency);
        const billType = $('bill-type')?.value || 'Tax Invoice';
        const invNo = $('bill-number')?.value || 'INV-2026-0001';
        const issueDate = $('bill-issue-date')?.value || todayISO();
        const dueDate = $('bill-due-date')?.value || '';
        const buyerName = $('bill-buyer-name')?.value || 'Customer Name';
        const buyerCompany = $('bill-buyer-company')?.value || '';
        const buyerPhone = $('bill-buyer-phone')?.value || '';
        const buyerGstin = ($('bill-buyer-gstin')?.value || '').toUpperCase();
        const buyerAddr = $('bill-buyer-address')?.value || '';
        const pos = $('bill-place-supply')?.value || '';
        const upiId = ($('bill-upi-id')?.value || '').trim();
        const payTerms = $('bill-payment-terms')?.value || '';
        const notes = $('bill-notes')?.value || '';
        const terms = $('bill-terms')?.value || '';

        const stampColors = {
            Paid: 'border:#10b981;color:#059669;background:rgba(16,185,129,0.08);',
            Partial: 'border:#f59e0b;color:#d97706;background:rgba(245,158,11,0.08);',
            Unpaid: 'border:#ef4444;color:#dc2626;background:rgba(239,68,68,0.08);'
        };

        const upiAmount = s.balanceDue > 0 ? s.balanceDue : s.grandTotal;
        const upiDeepLink = upiId
            ? `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(sellerMeta.business_name)}&am=${upiAmount}&cu=${s.currency}&tn=${encodeURIComponent(invNo)}`
            : '';
        const qrImgUrl = upiDeepLink
            ? `https://api.qrserver.com/v1/create-qr-code/?size=110x110&data=${encodeURIComponent(upiDeepLink)}`
            : '';

        const validRows = currentItems.filter(it => (it.name || '').trim() || Number(it.unit_price) > 0);
        const itemsHtml = validRows.length
            ? validRows.map((it, idx) => `
                <tr style="border-bottom:1px solid #e2e8f0;">
                    <td style="padding:6px 4px;text-align:center;color:#64748b;">${idx + 1}</td>
                    <td style="padding:6px 5px;">
                        <div style="font-weight:600;color:#0f172a;">${esc(it.name || 'Item')}</div>
                        ${it.sku ? `<div style="font-size:9.5px;color:#64748b;">SKU: ${esc(it.sku)}</div>` : ''}
                    </td>
                    <td style="padding:6px 4px;text-align:center;color:#475569;">${esc(it.hsn_sac || '-')}</td>
                    <td style="padding:6px 4px;text-align:right;">${Number(it.qty || 0)} ${esc(it.unit || 'pcs')}</td>
                    <td style="padding:6px 4px;text-align:right;">${sym}${Number(it.unit_price || 0).toLocaleString()}</td>
                    <td style="padding:6px 4px;text-align:center;">${s.taxMode === 'no_tax' ? '0%' : Number(it.tax_rate || 0) + '%'}</td>
                    <td style="padding:6px 5px;text-align:right;font-weight:700;">${sym}${Number(it.line_total || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                </tr>
            `).join('')
            : `<tr><td colspan="7" style="padding:14px;text-align:center;color:#94a3b8;">Add items on the left to preview bill lines...</td></tr>`;

        preview.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #4f46e5;padding-bottom:12px;margin-bottom:12px;gap:10px;">
                <div style="display:flex;gap:10px;align-items:flex-start;">
                    ${sellerMeta.business_logo ? `<img src="${esc(sellerMeta.business_logo)}" style="width:42px;height:42px;object-fit:contain;border-radius:6px;border:1px solid #e2e8f0;">` : ''}
                    <div>
                        <div style="font-size:15px;font-weight:800;color:#1e1b4b;letter-spacing:-0.01em;">${esc(sellerMeta.business_name)}</div>
                        ${sellerMeta.business_address ? `<div style="font-size:10px;color:#475569;max-width:250px;">${esc(sellerMeta.business_address)}</div>` : ''}
                        <div style="font-size:10px;color:#475569;">
                            ${sellerMeta.gst_number ? `<strong>GSTIN:</strong> ${esc(sellerMeta.gst_number)} ` : ''}
                            ${sellerMeta.business_phone ? `| <strong>Ph:</strong> ${esc(sellerMeta.business_phone)}` : ''}
                        </div>
                    </div>
                </div>
                <div style="text-align:right;">
                    <div style="font-size:14px;font-weight:800;color:#4f46e5;text-transform:uppercase;">${esc(billType)}</div>
                    <div style="font-weight:700;font-size:12px;margin-top:2px;">#${esc(invNo)}</div>
                    <div style="font-size:10px;color:#64748b;">Date: ${esc(issueDate)}${dueDate ? ` | Due: ${esc(dueDate)}` : ''}</div>
                    <span style="display:inline-block;margin-top:4px;padding:2px 8px;border-radius:4px;font-size:9.5px;font-weight:800;border:1px solid;${stampColors[s.status] || stampColors.Unpaid}">${s.status.toUpperCase()}</span>
                </div>
            </div>

            <div style="display:grid;grid-template-columns:1.2fr 0.8fr;gap:10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:10px;margin-bottom:12px;">
                <div>
                    <div style="font-size:9.5px;font-weight:700;text-transform:uppercase;color:#64748b;">Bill To</div>
                    <div style="font-weight:700;font-size:12px;color:#0f172a;">${esc(buyerName)}${buyerCompany ? ` — ${esc(buyerCompany)}` : ''}</div>
                    ${buyerAddr ? `<div style="font-size:10px;color:#475569;">${esc(buyerAddr)}</div>` : ''}
                    <div style="font-size:10px;color:#475569;">
                        ${buyerPhone ? `Ph: ${esc(buyerPhone)} ` : ''}
                        ${buyerGstin ? `| <strong>GSTIN:</strong> ${esc(buyerGstin)}` : ''}
                    </div>
                </div>
                <div style="text-align:right;">
                    <div style="font-size:9.5px;font-weight:700;text-transform:uppercase;color:#64748b;">Supply &amp; Tax Mode</div>
                    <div style="font-size:10.5px;font-weight:600;color:#0f172a;">${s.taxMode === 'igst' ? 'IGST (Inter-State)' : (s.taxMode === 'cgst_sgst' ? 'CGST + SGST' : 'No Tax')}</div>
                    ${pos ? `<div style="font-size:10px;color:#475569;">Place of Supply: ${esc(pos)}</div>` : ''}
                </div>
            </div>

            <table style="width:100%;border-collapse:collapse;margin-bottom:12px;font-size:10.5px;">
                <thead>
                    <tr style="background:#1e1b4b;color:#fff;">
                        <th style="padding:6px 4px;text-align:center;width:24px;">#</th>
                        <th style="padding:6px 5px;text-align:left;">Item &amp; SKU</th>
                        <th style="padding:6px 4px;text-align:center;">HSN</th>
                        <th style="padding:6px 4px;text-align:right;">Qty</th>
                        <th style="padding:6px 4px;text-align:right;">Rate</th>
                        <th style="padding:6px 4px;text-align:center;">GST</th>
                        <th style="padding:6px 5px;text-align:right;">Amount</th>
                    </tr>
                </thead>
                <tbody>${itemsHtml}</tbody>
            </table>

            <div style="display:grid;grid-template-columns:1.1fr 0.9fr;gap:12px;align-items:start;border-top:1px solid #cbd5e1;padding-top:10px;">
                <div>
                    <div style="font-size:9.5px;color:#64748b;font-weight:700;text-transform:uppercase;">Amount in Words</div>
                    <div style="font-size:10.5px;font-weight:600;color:#0f172a;margin-bottom:8px;">${esc(s.words)}</div>
                    ${upiId ? `
                        <div style="display:flex;gap:8px;align-items:center;border:1px solid #e2e8f0;border-radius:6px;padding:6px 8px;background:#f8fafc;">
                            <img src="${qrImgUrl}" alt="UPI QR" style="width:64px;height:64px;border-radius:4px;background:#fff;" onerror="this.style.display='none'">
                            <div>
                                <div style="font-size:9.5px;font-weight:800;color:#4f46e5;">SCAN &amp; PAY VIA UPI</div>
                                <div style="font-size:10px;font-weight:700;color:#0f172a;">${esc(upiId)}</div>
                                <div style="font-size:9.5px;color:#64748b;">GPay / PhonePe / Paytm (${sym}${upiAmount.toLocaleString()})</div>
                            </div>
                        </div>
                    ` : ''}
                    ${sellerMeta.bank_details ? `<div style="margin-top:6px;font-size:9.5px;color:#475569;"><strong>Bank:</strong> ${esc(sellerMeta.bank_details)}</div>` : ''}
                </div>

                <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:8px 10px;font-size:10.5px;">
                    <div style="display:flex;justify-content:space-between;margin-bottom:3px;"><span>Subtotal:</span><span>${sym}${s.subtotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>
                    ${s.discountAmount > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:3px;color:#059669;"><span>Discount (${s.discPct}%):</span><span>-${sym}${s.discountAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>` : ''}
                    ${s.taxMode === 'cgst_sgst' && s.taxTotal > 0 ? `
                        <div style="display:flex;justify-content:space-between;margin-bottom:3px;"><span>CGST:</span><span>${sym}${s.cgst.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>
                        <div style="display:flex;justify-content:space-between;margin-bottom:3px;"><span>SGST:</span><span>${sym}${s.sgst.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>
                    ` : ''}
                    ${s.taxMode === 'igst' && s.igst > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:3px;"><span>IGST:</span><span>${sym}${s.igst.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>` : ''}
                    ${s.shipping > 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:3px;"><span>Shipping:</span><span>${sym}${s.shipping.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>` : ''}
                    ${s.roundOff !== 0 ? `<div style="display:flex;justify-content:space-between;margin-bottom:3px;color:#64748b;"><span>Round Off:</span><span>${s.roundOff > 0 ? '+' : ''}${s.roundOff.toFixed(2)}</span></div>` : ''}
                    <div style="display:flex;justify-content:space-between;border-top:1.5px solid #0f172a;padding-top:5px;margin-top:4px;font-weight:800;font-size:13px;color:#1e1b4b;">
                        <span>Grand Total:</span><span>${sym}${s.grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                    </div>
                    ${s.paid > 0 ? `
                        <div style="display:flex;justify-content:space-between;margin-top:4px;color:#059669;"><span>Amount Paid:</span><span>${sym}${s.paid.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>
                        <div style="display:flex;justify-content:space-between;font-weight:700;color:#dc2626;"><span>Balance Due:</span><span>${sym}${s.balanceDue.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span></div>
                    ` : ''}
                </div>
            </div>

            <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:14px;border-top:1px dashed #cbd5e1;padding-top:8px;font-size:9.5px;color:#64748b;">
                <div style="max-width:65%;">
                    ${payTerms ? `<div><strong>Payment Terms:</strong> ${esc(payTerms)}</div>` : ''}
                    ${notes ? `<div><strong>Notes:</strong> ${esc(notes)}</div>` : ''}
                    ${terms ? `<div><strong>Terms:</strong> ${esc(terms)}</div>` : ''}
                </div>
                <div style="text-align:right;">
                    <div style="font-weight:700;color:#0f172a;">For ${esc(sellerMeta.business_name)}</div>
                    <div style="margin-top:18px;border-top:1px solid #94a3b8;padding-top:2px;">Authorized Signatory</div>
                </div>
            </div>
        `;
    }

    // ── Open Studio (Blank / AI / Customer / Existing Invoice) ─
    async function openStudio(opts = {}) {
        const modal = $('invoice-studio-modal');
        if (!modal) return;
        await loadStudioCatalogs();

        currentEditingId = opts.invoiceId || null;
        $('bill-ai-prompt').value = '';
        $('bill-studio-status').textContent = currentEditingId ? 'Editing saved bill' : 'New draft';

        if (opts.invoice) {
            populateStudioFromData(opts.invoice);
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
                        tax_mode: 'cgst_sgst',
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
        }

        if (opts.focusAI && $('bill-ai-prompt')) {
            setTimeout(() => $('bill-ai-prompt').focus(), 120);
        }
        modal.style.display = 'flex';
    }

    function populateBlankStudio(customerId = '') {
        $('bill-studio-title').textContent = 'Create New GST Bill';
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
        calculateLiveSummary();
        renderItemsRows();
        renderA4Preview();
    }

    function populateStudioFromData(d) {
        $('bill-studio-title').textContent = currentEditingId ? `Edit Bill ${d.invoice_number || ''}` : 'Create New GST Bill';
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
        calculateLiveSummary();
        renderItemsRows();
        renderA4Preview();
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

        const custVal = $('bill-customer-select')?.value;
        const invNoRaw = ($('bill-number')?.value || '').trim();
        const payload = {
            customer_id: custVal ? parseInt(custVal, 10) : null,
            invoice_number: invNoRaw.endsWith('-AUTO') ? '' : invNoRaw,
            bill_type: $('bill-type').value,
            issue_date: $('bill-issue-date').value,
            due_date: $('bill-due-date').value,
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
        const custVal = $('bill-customer-select')?.value;
        const promptText = useChatOnly ? '' : ($('bill-ai-prompt')?.value || '').trim();
        if (!useChatOnly && !promptText && !custVal) {
            return toast('Enter WhatsApp order text or select a CRM customer', 'error');
        }
        const statusEl = $('bill-studio-status');
        if (statusEl) statusEl.textContent = 'AI extracting bill lines...';
        try {
            const res = await fetch('/api/invoices/ai-draft', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    raw_text: promptText,
                    customer_id: custVal ? parseInt(custVal, 10) : null
                })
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
        const q = encodeURIComponent(($('inv-search-input')?.value || '').trim());
        const params = new URLSearchParams();
        if (currentFilter === 'Tax Invoice' || currentFilter === 'Proforma Invoice') {
            params.set('bill_type', currentFilter);
        } else if (currentFilter !== 'all') {
            params.set('status', currentFilter);
        }
        if (q) params.set('q', decodeURIComponent(q));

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
                return `
                    <tr>
                        <td><strong>${esc(inv.invoice_number)}</strong></td>
                        <td>
                            <div style="font-size:0.82rem;font-weight:600;">${esc(inv.bill_type)}</div>
                            <div style="font-size:0.72rem;color:var(--text-muted);">${esc(inv.issue_date)}</div>
                        </td>
                        <td>
                            <div style="font-weight:600;">${esc(inv.buyer_name)}</div>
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
                                <button type="button" class="btn-secondary btn-sm inv-act-edit" data-id="${inv.id}" title="Open & Print PDF"><i class="fa-solid fa-pen-to-square"></i> Edit / PDF</button>
                                ${inv.status !== 'Paid' ? `<button type="button" class="btn-secondary btn-sm inv-act-paid" data-id="${inv.id}" title="Mark Fully Paid" style="color:#059669;"><i class="fa-solid fa-check"></i> Paid</button>` : ''}
                                ${inv.customer_id ? `<button type="button" class="btn-secondary btn-sm inv-act-send" data-id="${inv.id}" title="Send to Buyer Chat"><i class="fa-solid fa-paper-plane"></i></button>` : ''}
                                <button type="button" class="btn-secondary btn-sm inv-act-del" data-id="${inv.id}" style="color:#ef4444;" title="Delete"><i class="fa-solid fa-trash"></i></button>
                            </div>
                        </td>
                    </tr>
                `;
            }).join('');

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
        const win = window.open('', '_blank', 'width=860,height=920');
        if (!win) return window.print();
        win.document.write(`<!doctype html><html><head><title>${esc(invNo)}</title>
            <style>@page{size:A4;margin:12mm;}body{font-family:Inter,Arial,sans-serif;color:#0f172a;margin:0;padding:12px;font-size:12px;line-height:1.45;}img{max-width:100%;}</style>
            </head><body>${html}</body></html>`);
        win.document.close();
        setTimeout(() => win.print(), 250);
    }

    function buildWhatsAppTextFallback() {
        const s = calculateLiveSummary();
        const sym = curSymbol(s.currency);
        const lines = [
            `*${($('bill-type')?.value || 'TAX INVOICE').toUpperCase()} — ${$('bill-number')?.value || ''}*`,
            `From: ${sellerMeta.business_name}${sellerMeta.gst_number ? ` (GST: ${sellerMeta.gst_number})` : ''}`,
            `Bill To: ${$('bill-buyer-name')?.value || ''}${$('bill-buyer-company')?.value ? ` (${$('bill-buyer-company').value})` : ''}`,
            '',
            '*Items:*',
            ...currentItems.filter(i => (i.name || '').trim()).map((i, idx) =>
                `${idx + 1}. ${i.name} (${i.qty} ${i.unit || 'pcs'} x ${sym}${i.unit_price}) = ${sym}${i.line_total}`
            ),
            '',
            `*Grand Total: ${sym}${s.grandTotal.toLocaleString('en-IN')}*`
        ];
        if (s.paid > 0) lines.push(`Paid: ${sym}${s.paid} | *Balance Due: ${sym}${s.balanceDue}*`);
        const upi = ($('bill-upi-id')?.value || '').trim();
        if (upi && s.balanceDue > 0) lines.push(`Pay via UPI: ${upi}`);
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

        $('bill-add-item-btn')?.addEventListener('click', () => {
            currentItems.push({ product_id: null, sku: '', name: '', hsn_sac: '', unit: 'pcs', qty: 1, unit_price: 0, discount_pct: 0, tax_rate: 5 });
            calculateLiveSummary();
            renderItemsRows();
            renderA4Preview();
        });

        $('bill-customer-select')?.addEventListener('change', async (e) => {
            const cid = e.target.value;
            $('bill-ai-chat-btn').style.display = cid ? 'inline-flex' : 'none';
            if (!cid) return;
            const c = billingCustomers.find(x => String(x.id) === String(cid));
            if (c) {
                $('bill-buyer-name').value = c.name || '';
                $('bill-buyer-company').value = c.buyer_company_name || '';
                $('bill-buyer-phone').value = c.phone || '';
                $('bill-buyer-address').value = c.city || '';
                $('bill-place-supply').value = c.city || '';
            }
            renderA4Preview();
        });

        [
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
        openNew: () => openStudio({}),
        openForCustomer: (customerId) => openStudio({ customerId }),
        loadInvoicesPage
    };
})();
