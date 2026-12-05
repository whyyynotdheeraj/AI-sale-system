// ==========================================
// AI Sale OS - Frontend Logic (script.js)
// ==========================================

// Global App State
let customers = [];
let selectedCustomerId = null;
let currentFilter = 'all';
let currentChannelFilter = 'all';
let searchQuery = '';
const customerSuggestions = {}; // Map customerId -> suggested reply text

// DOM Elements
const conversationsContainer = document.getElementById('conversations-container');
const chatMessagesContainer = document.getElementById('chat-messages-container');
const chatInput = document.getElementById('chat-input');
const chatForm = document.getElementById('chat-form');
const typingIndicator = document.getElementById('typing-indicator');
const sidebarUnreadCount = document.getElementById('sidebar-unread-count');

// Detail Panel Elements
const detailsAvatarLetter = document.getElementById('details-avatar-letter');
const detailsName = document.getElementById('details-name');
const detailsCompany = document.getElementById('details-company');
const detailsStatus = document.getElementById('details-status');
const detailsScore = document.getElementById('details-score');
const detailsPhone = document.getElementById('details-phone');
const detailsEmail = document.getElementById('details-email');
const detailsCity = document.getElementById('details-city');
const detailsPlatform = document.getElementById('details-platform');
const detailsProduct = document.getElementById('details-product');
const detailsQuantity = document.getElementById('details-quantity');
const detailsBudget = document.getElementById('details-budget');
const detailsSummary = document.getElementById('details-summary');
const detailsNotes = document.getElementById('details-notes');

// Controls
const simulationModeCheckbox = document.getElementById('simulation-mode-checkbox');
const modeDescText = document.getElementById('mode-desc-text');
const aiStatusLabel = document.getElementById('ai-status-label');
const aiStatusIndicator = document.querySelector('.ai-status .status-indicator');
const pageTitle = document.getElementById('page-title');

// Search & Filters
const convSearch = document.getElementById('conv-search');
const globalSearch = document.getElementById('global-search');
const filterButtons = document.querySelectorAll('.filter-btn');

// Security & Formatting Helpers
function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatTimestamp(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return String(ts);
    const now = new Date();
    const isSameDay = d.toDateString() === now.toDateString();
    if (isSameDay) {
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' +
        d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function hexToRgbTuple(hex) {
    const clean = (hex || '').replace('#', '');
    if (clean.length !== 6) return '79, 70, 229';
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `${r}, ${g}, ${b}`;
}

function darkenHex(hex, amount = 18) {
    const clean = (hex || '').replace('#', '');
    if (clean.length !== 6) return '#4338ca';
    const r = Math.max(0, parseInt(clean.slice(0, 2), 16) - amount);
    const g = Math.max(0, parseInt(clean.slice(2, 4), 16) - amount);
    const b = Math.max(0, parseInt(clean.slice(4, 6), 16) - amount);
    return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}

function applyPrimaryColor(color) {
    if (!color) return;
    const rgb = hexToRgbTuple(color);
    document.documentElement.style.setProperty('--color-primary', color);
    document.documentElement.style.setProperty('--color-primary-hover', darkenHex(color, 16));
    document.documentElement.style.setProperty('--color-primary-light', `rgba(${rgb}, 0.14)`);
    document.documentElement.style.setProperty('--color-primary-rgb', rgb);
    localStorage.setItem('ai-sales-os-primary-color', color);
}

// Startup & Initialization (Single Authenticated Boot)
let appInitialized = false;
window.addEventListener('DOMContentLoaded', async () => {
    // Clear browser autofill artifacts in search bars
    function clearSearchBars() {
        if (globalSearch) globalSearch.value = '';
        if (convSearch) convSearch.value = '';
        searchQuery = '';
    }
    clearSearchBars();
    setTimeout(clearSearchBars, 150);
    setTimeout(() => {
        clearSearchBars();
        if (customers.length > 0) renderConversationsList();
    }, 600);

    const isAuthenticated = await checkAuth();
    if (!isAuthenticated) return;

    if (!appInitialized) {
        appInitialized = true;
        setupEventListeners();
        initApp();
    }
});

let pollIntervalId = null;
function initApp() {
    loadAssignedRepOptions();
    fetchCustomers(true); // Load customers and auto-select the first one
    connectAdminWebSocket();
    if (!pollIntervalId) {
        pollIntervalId = setInterval(() => fetchCustomers(false), 15000);
    }
}

async function loadAssignedRepOptions() {
    const select = document.getElementById('details-assigned-rep');
    if (!select) return;
    try {
        const res = await fetch('/team-members');
        if (!res.ok) return;
        const members = await res.json();
        const activeMembers = members.filter(m => (m.status || 'Active') === 'Active');
        select.innerHTML = '<option value="">Unassigned</option>' + activeMembers.map(m =>
            `<option value="${m.id}">${escapeHtml(m.name)} (${escapeHtml(m.role)})</option>`
        ).join('');
        if (selectedCustomerId) {
            const cust = customers.find(c => c.id === selectedCustomerId);
            if (cust) select.value = cust.assigned_agent_id ? String(cust.assigned_agent_id) : '';
        }
    } catch (e) {
        console.error('Error loading team rep options:', e);
    }
}

let adminWs = null;
let wsReconnectTimer = null;
function connectAdminWebSocket() {
    if (adminWs && (adminWs.readyState === WebSocket.OPEN || adminWs.readyState === WebSocket.CONNECTING)) {
        return;
    }
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    adminWs = new WebSocket(`${protocol}//${window.location.host}/ws/dashboard`);

    adminWs.onmessage = (event) => {
        try {
            const data = JSON.parse(event.data);
            if (data.type === 'new_message') {
                if (selectedCustomerId == data.customer_id && data.message) {
                    appendMessage(data.message);
                }
                fetchCustomers(false);
            }
        } catch (e) {
            console.error('WS message parse error:', e);
        }
    };

    adminWs.onclose = () => {
        if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
        wsReconnectTimer = setTimeout(connectAdminWebSocket, 4000);
    };
}

function setupEventListeners() {
    // Chat Form Submit (Send Message)
    chatForm.addEventListener('submit', handleSendMessage);

    // Simulation Mode Checkbox Toggle
    simulationModeCheckbox.addEventListener('change', handleModeToggle);

    // Search Box (Inbox Left Panel)
    convSearch.addEventListener('input', (e) => {
        searchQuery = e.target.value.toLowerCase();
        renderConversationsList();
    });

    // Global Search (Top Navbar)
    globalSearch.addEventListener('input', (e) => {
        searchQuery = e.target.value.toLowerCase();
        convSearch.value = e.target.value; // Sync with left panel search
        renderConversationsList();
    });

    // Filter Buttons
    filterButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            filterButtons.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            currentFilter = btn.dataset.filter;
            renderConversationsList();
        });
    });

    // Channel Filters (Sidebar)
    const channelItems = document.querySelectorAll('.channel-item');
    channelItems.forEach(item => {
        item.addEventListener('click', (e) => {
            e.preventDefault();
            channelItems.forEach(i => i.classList.remove('active-channel'));
            item.classList.add('active-channel');
            currentChannelFilter = item.dataset.channel;
            
            // Auto close mobile sidebar
            document.querySelector('.sidebar').classList.remove('active');
            
            if (typeof window.switchView === 'function') window.switchView('inbox');
            renderConversationsList();
        });
    });

    // Internal Notes Auto-save on blur
    detailsNotes.addEventListener('blur', saveInternalNotes);

    // Delete Customer Profile Button
    document.getElementById('action-delete-customer').addEventListener('click', handleDeleteCustomer);

    // Inbox Refresh Button
    const inboxRefreshBtn = document.getElementById('inbox-refresh-btn');
    if (inboxRefreshBtn) {
        inboxRefreshBtn.addEventListener('click', async function() {
            const btn = this;
            btn.disabled = true;
            const icon = btn.querySelector('i');
            icon.classList.add('fa-spin');
            try {
                const res = await fetch('/integrations/email/fetch', { method: 'POST' });
                if (res.ok) {
                    const data = await res.json();
                    if (data.status === 'ok') {
                        showToast(`Synced! Found ${data.new_emails} new emails.`, 'success');
                    } else if (data.status === 'no_credentials') {
                        showToast('Email not configured in settings.', 'error');
                    } else {
                        showToast('Sync error: ' + data.error, 'error');
                    }
                    await fetchCustomers(false);
                }
            } catch (e) {
                console.error(e);
                showToast('Failed to fetch emails', 'error');
            } finally {
                btn.disabled = false;
                icon.classList.remove('fa-spin');
            }
        });
    }

    // AI Copilot Suggestion Handlers
    const copilotSuggestBtn = document.getElementById('copilot-suggest-btn');
    if (copilotSuggestBtn) {
        copilotSuggestBtn.addEventListener('click', fetchCopilotSuggestion);
    }

    const copilotApplyBtn = document.getElementById('copilot-apply-btn');
    if (copilotApplyBtn) {
        copilotApplyBtn.addEventListener('click', () => {
            const suggestion = document.getElementById('copilot-suggestion-text').innerText;
            if (suggestion && chatInput) {
                chatInput.value = suggestion;
                chatInput.focus();
                if (selectedCustomerId) {
                    delete customerSuggestions[selectedCustomerId];
                }
                document.getElementById('copilot-suggestion-card').style.display = 'none';
                showToast("AI suggestion inserted into chat!");
            }
        });
    }

    const copilotCopyBtn = document.getElementById('copilot-copy-btn');
    if (copilotCopyBtn) {
        copilotCopyBtn.addEventListener('click', () => {
            const suggestion = document.getElementById('copilot-suggestion-text').innerText;
            if (suggestion) {
                navigator.clipboard.writeText(suggestion);
                showToast("Copied to clipboard!");
            }
        });
    }

    const copilotRegenBtn = document.getElementById('copilot-regen-btn');
    if (copilotRegenBtn) {
        copilotRegenBtn.addEventListener('click', fetchCopilotSuggestion);
    }

    const copilotCloseBtn = document.getElementById('copilot-close-btn');
    if (copilotCloseBtn) {
        copilotCloseBtn.addEventListener('click', () => {
            if (selectedCustomerId) {
                delete customerSuggestions[selectedCustomerId];
            }
            document.getElementById('copilot-suggestion-card').style.display = 'none';
        });
    }

    const copilotFollowupBtn = document.getElementById('copilot-followup-btn');
    if (copilotFollowupBtn) {
        copilotFollowupBtn.addEventListener('click', fetchCopilotFollowup);
    }

    const refreshInsightsBtn = document.getElementById('refresh-insights-btn');
    if (refreshInsightsBtn) {
        refreshInsightsBtn.addEventListener('click', () => {
            if (selectedCustomerId) {
                fetchLeadIntelligence(selectedCustomerId);
                showToast("Lead Intelligence refreshed!");
            }
        });
    }

    // Company Brain & RAG Document Upload Buttons
    const saveBrainBtn = document.getElementById('save-settings-brain');
    if (saveBrainBtn) {
        saveBrainBtn.addEventListener('click', saveCompanyBrain);
    }

    const ragFileInput = document.getElementById('rag-file-input');
    const uploadRagBtn = document.getElementById('upload-rag-btn');
    const ragFileName = document.getElementById('rag-file-name');

    if (ragFileInput) {
        ragFileInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files[0]) {
                const file = e.target.files[0];
                ragFileName.innerText = `Selected: ${file.name} (${(file.size/1024).toFixed(1)} KB)`;
                uploadRagBtn.style.display = 'inline-block';
            }
        });
    }

    if (uploadRagBtn) {
        uploadRagBtn.addEventListener('click', async () => {
            const file = ragFileInput.files[0];
            if (!file) return;

            uploadRagBtn.disabled = true;
            uploadRagBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Processing & Indexing...';

            const formData = new FormData();
            formData.append('file', file);

            try {
                const res = await fetch('/api/knowledge-base/upload', {
                    method: 'POST',
                    body: formData
                });
                if (res.ok) {
                    const data = await res.json();
                    showToast(`Document indexed successfully! ${data.chunks_created || data.chunks_indexed || 0} chunks added to RAG database.`, 'success');
                    ragFileName.innerText = '';
                    uploadRagBtn.style.display = 'none';
                    ragFileInput.value = '';
                } else {
                    showToast("Failed to index document", "error");
                }
            } catch (err) {
                console.error(err);
                showToast("Error uploading document", "error");
            } finally {
                uploadRagBtn.disabled = false;
                uploadRagBtn.innerHTML = '<i class="fa-solid fa-gears"></i> Process & Index Document';
            }
        });
    }

    // Quick Action buttons
    document.getElementById('action-catalogue')?.addEventListener('click', () => {
        if (!selectedCustomerId) return showToast("Please select a conversation first", "error");
        if (chatInput) {
            chatInput.value = "Here is our latest product catalog with wholesale pricing tiers and MOQ details. Let me know which styles you'd like swatches for!";
            chatInput.focus();
        }
        showToast("Catalogue message drafted in chat box");
    });
    const quotationModal = document.getElementById('quotation-modal');
    const quotationCloseBtn = document.getElementById('quotation-modal-close');
    if (quotationCloseBtn) quotationCloseBtn.addEventListener('click', () => { if (quotationModal) quotationModal.style.display = 'none'; });
    if (quotationModal) quotationModal.addEventListener('click', (e) => { if (e.target === quotationModal) quotationModal.style.display = 'none'; });

    document.getElementById('action-quotation')?.addEventListener('click', async () => {
        if (!selectedCustomerId) return showToast("Please select a conversation first", "error");
        try {
            const res = await fetch(`/api/customers/${selectedCustomerId}/quotation`);
            if (!res.ok) return showToast("Could not generate quotation", "error");
            const q = await res.json();
            const card = document.getElementById('quotation-preview-card');
            if (card) {
                const stockText = q.stock_available !== null && q.stock_available !== undefined
                    ? `${q.stock_available} ${escapeHtml(q.unit)} in stock`
                    : 'Custom / Made to order';
                card.innerHTML = `
                    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:10px;border-bottom:1px solid var(--border-color);padding-bottom:8px;">
                        <div>
                            <div style="font-weight:700;font-size:1rem;color:var(--text-main);">${escapeHtml(q.company_name)}</div>
                            <div style="font-size:0.75rem;color:var(--text-muted);">GST: ${escapeHtml(q.gst_number)}</div>
                        </div>
                        <span class="tag-badge">PROFORMA QUOTE</span>
                    </div>
                    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                        <div><strong>Buyer:</strong> ${escapeHtml(q.customer_name)}</div>
                        <div><strong>Product:</strong> ${escapeHtml(q.product_name)} (${escapeHtml(q.sku)})</div>
                        <div><strong>Quantity:</strong> ${escapeHtml(String(q.quantity))} ${escapeHtml(q.unit)}</div>
                        <div><strong>Unit Price:</strong> ${escapeHtml(q.currency)} ${Number(q.unit_price || 0).toLocaleString()}</div>
                        <div><strong>Total:</strong> <strong style="color:var(--color-primary);">${escapeHtml(q.currency)} ${Number(q.total_amount || 0).toLocaleString()}</strong></div>
                        <div><strong>Stock:</strong> ${stockText}</div>
                    </div>
                    <div style="margin-top:8px;font-size:0.78rem;color:var(--text-muted);">
                        <div><strong>Payment:</strong> ${escapeHtml(q.payment_terms)}</div>
                        <div><strong>Shipping:</strong> ${escapeHtml(q.shipping_policy)}</div>
                    </div>
                `;
            }
            const msgBox = document.getElementById('quotation-message-text');
            if (msgBox) msgBox.value = q.quotation_text || '';
            if (quotationModal) quotationModal.style.display = 'flex';
        } catch (err) {
            showToast("Error generating quotation slip", "error");
        }
    });

    document.getElementById('quotation-send-chat-btn')?.addEventListener('click', async function() {
        if (!selectedCustomerId) return;
        const text = (document.getElementById('quotation-message-text')?.value || '').trim();
        if (!text) return showToast("Quotation message is empty", "error");
        this.disabled = true;
        try {
            const res = await fetch('/messages', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    customer_id: selectedCustomerId,
                    sender: 'human',
                    text,
                    timestamp: new Date().toISOString(),
                    simulation_mode: simulationModeCheckbox.checked
                })
            });
            if (res.ok) {
                const data = await res.json();
                if (data.message) appendMessage(data.message);
                await fetchCustomers(false);
                if (quotationModal) quotationModal.style.display = 'none';
                showToast("Quotation sent to chat!", "success");
            } else {
                showToast("Failed to send quotation", "error");
            }
        } finally {
            this.disabled = false;
        }
    });

    document.getElementById('quotation-print-btn')?.addEventListener('click', () => {
        const cardHtml = document.getElementById('quotation-preview-card')?.innerHTML || '';
        const win = window.open('', '_blank', 'width=680,height=600');
        if (!win) return window.print();
        win.document.write(`<!doctype html><html><head><title>Proforma Quotation</title><style>body{font-family:Inter,Arial,sans-serif;padding:28px;color:#0f172a;}</style></head><body>${cardHtml}</body></html>`);
        win.document.close();
        win.print();
    });

    // Attachment & Voice Input buttons
    const attachBtn = document.getElementById('chat-attach-btn');
    const attachInput = document.getElementById('chat-attachment-input');
    if (attachBtn && attachInput) {
        attachBtn.addEventListener('click', () => attachInput.click());
        attachInput.addEventListener('change', (e) => {
            const file = e.target.files?.[0];
            if (file && chatInput) {
                chatInput.value = `${chatInput.value ? chatInput.value + ' ' : ''}[Attached: ${file.name}]`;
                chatInput.focus();
                showToast(`Attached ${file.name}`);
            }
            attachInput.value = '';
        });
    }

    const voiceBtn = document.getElementById('chat-voice-btn');
    if (voiceBtn) {
        voiceBtn.addEventListener('click', () => {
            const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
            if (!SpeechRecognition) {
                showToast("Voice input is not supported in this browser", "error");
                return;
            }
            const recognition = new SpeechRecognition();
            recognition.lang = 'en-IN';
            voiceBtn.style.color = 'var(--color-danger)';
            recognition.onresult = (event) => {
                const transcript = event.results[0][0].transcript;
                if (chatInput) {
                    chatInput.value = (chatInput.value ? chatInput.value + ' ' : '') + transcript;
                    chatInput.focus();
                }
            };
            recognition.onerror = () => showToast("Could not capture voice input", "error");
            recognition.onend = () => { voiceBtn.style.color = ''; };
            recognition.start();
        });
    }

    // Notification Bell Dropdown
    const notifBell = document.getElementById('notif-bell-btn');
    const notifDropdown = document.getElementById('notif-dropdown');
    if (notifBell && notifDropdown) {
        notifBell.addEventListener('click', (e) => {
            e.stopPropagation();
            notifDropdown.classList.toggle('open');
        });
        document.addEventListener('click', (e) => {
            if (!notifDropdown.contains(e.target) && e.target !== notifBell) {
                notifDropdown.classList.remove('open');
            }
        });
    }
    document.getElementById('notif-view-unread')?.addEventListener('click', () => {
        if (notifDropdown) notifDropdown.classList.remove('open');
        filterButtons.forEach(b => b.classList.toggle('active', b.dataset.filter === 'unread'));
        currentFilter = 'unread';
        if (typeof window.switchView === 'function') window.switchView('inbox');
        renderConversationsList();
    });
    
    // Follow-up Feature
    const followupModal = document.getElementById('followup-modal');
    const followupCloseBtn = document.getElementById('followup-modal-close');
    const sendFollowupBtn = document.getElementById('send-followup-btn');
    const followupMessageText = document.getElementById('followup-message-text');

    // Follow-up Feature: Unify into inline copilot card instead of dual windows
    const actionFollowupBtn = document.getElementById('action-followup');
    if (actionFollowupBtn) {
        actionFollowupBtn.addEventListener('click', () => {
            fetchCopilotFollowup();
        });
    }

    followupCloseBtn.addEventListener('click', () => {
        followupModal.style.display = 'none';
    });

    sendFollowupBtn.addEventListener('click', async () => {
        const text = followupMessageText.value.trim();
        if (!text || !selectedCustomerId) return;
        
        sendFollowupBtn.disabled = true;
        sendFollowupBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Sending...';

        const isoTime = new Date().toISOString();

        try {
            const response = await fetch('/messages', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({
                    customer_id: selectedCustomerId,
                    sender: 'human',
                    text: text,
                    timestamp: isoTime,
                    simulation_mode: false
                })
            });
            
            if (!response.ok) throw new Error("Failed to send follow-up message");
            
            // Re-fetch to update view instantly
            await fetchMessages(selectedCustomerId);
            await fetchCustomers(false);
            
            followupModal.style.display = 'none';
            showToast("Follow-up message sent successfully!");
        } catch (error) {
            console.error(error);
            showToast("Error sending follow-up message", "error");
        } finally {
            sendFollowupBtn.disabled = false;
            sendFollowupBtn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> Send Message';
        }
    });
    document.getElementById('action-assign').addEventListener('click', () => {
        if (!selectedCustomerId) return showToast("Please select a conversation first", "error");
        handleModeToggle({ target: { checked: false } });
        simulationModeCheckbox.checked = false;
        const repSelect = document.getElementById('details-assigned-rep');
        if (repSelect) repSelect.focus();
        showToast("Conversation switched to Human Executive handling — select a rep in Customer Details");
    });

    // Right Panel: Assigned Rep Selector
    document.getElementById('details-assigned-rep')?.addEventListener('change', async (e) => {
        if (!selectedCustomerId) return;
        const val = e.target.value ? parseInt(e.target.value, 10) : 0;
        try {
            const payload = { assigned_agent_id: val };
            if (val > 0) payload.is_ai_managed = false;
            const res = await fetch(`/customers/${selectedCustomerId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            if (res.ok) {
                const updated = await res.json();
                const idx = customers.findIndex(c => c.id === updated.id);
                if (idx >= 0) customers[idx] = updated;
                simulationModeCheckbox.checked = updated.is_ai_managed;
                renderConversationsList();
                showToast(updated.assigned_agent_name ? `Assigned to ${updated.assigned_agent_name}` : 'Rep unassigned', 'success');
            } else {
                showToast('Failed to assign representative', 'error');
            }
        } catch (err) {
            showToast('Error assigning representative', 'error');
        }
    });

    // Right Panel: Inline Deal Edit Form
    const toggleEditDealBtn = document.getElementById('toggle-edit-deal-btn');
    const dealViewRows = document.getElementById('deal-view-rows');
    const dealEditForm = document.getElementById('deal-edit-form');
    const cancelDealEditBtn = document.getElementById('cancel-deal-edit-btn');
    const saveDealEditBtn = document.getElementById('save-deal-edit-btn');

    function setDealEditMode(editing) {
        if (dealViewRows) dealViewRows.style.display = editing ? 'none' : 'block';
        if (dealEditForm) dealEditForm.style.display = editing ? 'flex' : 'none';
    }

    if (toggleEditDealBtn) toggleEditDealBtn.addEventListener('click', () => {
        if (!selectedCustomerId) return showToast("Please select a conversation first", "error");
        const isHidden = !dealEditForm || dealEditForm.style.display === 'none';
        setDealEditMode(isHidden);
    });
    if (cancelDealEditBtn) cancelDealEditBtn.addEventListener('click', () => setDealEditMode(false));

    if (saveDealEditBtn) saveDealEditBtn.addEventListener('click', async () => {
        if (!selectedCustomerId) return;
        const qtyRaw = document.getElementById('edit-deal-quantity')?.value;
        const budgetRaw = document.getElementById('edit-deal-budget')?.value;
        const payload = {
            phone: document.getElementById('edit-deal-phone')?.value.trim() || null,
            city: document.getElementById('edit-deal-city')?.value.trim() || null,
            interested_product: document.getElementById('edit-deal-product')?.value.trim() || null,
            quantity: qtyRaw !== '' ? parseInt(qtyRaw, 10) : null,
            budget: budgetRaw !== '' ? parseFloat(budgetRaw) : null,
            stage: document.getElementById('edit-deal-stage')?.value || 'New Inquiry'
        };
        saveDealEditBtn.disabled = true;
        saveDealEditBtn.textContent = 'Saving...';
        try {
            const res = await fetch(`/customers/${selectedCustomerId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            if (res.ok) {
                const updated = await res.json();
                const idx = customers.findIndex(c => c.id === updated.id);
                if (idx >= 0) customers[idx] = updated;
                updateRightPanel(updated);
                renderConversationsList();
                setDealEditMode(false);
                showToast('Deal details saved!', 'success');
            } else {
                showToast('Failed to save deal details', 'error');
            }
        } catch (err) {
            showToast('Error saving deal details', 'error');
        } finally {
            saveDealEditBtn.disabled = false;
            saveDealEditBtn.textContent = 'Save';
        }
    });
}

// ==========================================
// API CALLS
// ==========================================

// Fetch all customers from FastAPI
async function fetchCustomers(autoSelectFirst = false) {
    try {
        const response = await fetch('/customers');
        if (!response.ok) throw new Error("Failed to fetch customers");
        customers = await response.json();
        
        updateSidebarUnreadCount();
        renderConversationsList();

        if (autoSelectFirst && customers.length > 0) {
            selectCustomer(customers[0].id);
        } else if (selectedCustomerId) {
            // Refresh details of the currently selected customer
            const activeCust = customers.find(c => c.id === selectedCustomerId);
            if (activeCust) {
                updateRightPanel(activeCust);
            } else {
                // The active customer was probably deleted. Select the first remaining one
                if (customers.length > 0) {
                    selectCustomer(customers[0].id);
                } else {
                    clearChatUI();
                }
            }
        } else if (customers.length === 0) {
            clearChatUI();
        }
    } catch (error) {
        console.error(error);
        showToast("Error loading conversations", "error");
    }
}

// Fetch messages for a customer
async function fetchMessages(customerId) {
    try {
        const response = await fetch(`/messages/${customerId}`);
        if (!response.ok) throw new Error("Failed to fetch messages");
        const messages = await response.json();
        renderMessages(messages);
    } catch (error) {
        console.error(error);
        showToast("Error loading messages", "error");
    }
}

// Select and load a customer
function selectCustomer(customerId) {
    selectedCustomerId = customerId;
    
    // Find active customer object
    const customer = customers.find(c => c.id === customerId);
    if (!customer) return;

    // Highlight card
    const cards = document.querySelectorAll('.conv-card');
    cards.forEach(card => {
        card.classList.remove('active');
        if (parseInt(card.dataset.id) === customerId) {
            card.classList.add('active');
            
            // Clear unread badge locally
            if (card.classList.contains('unread')) {
                card.classList.remove('unread');
                customer.unread = false;
                updateSidebarUnreadCount();
            }
        }
    });

    // Update Headers
    document.getElementById('chat-customer-title').innerText = customer.name;
    document.getElementById('chat-customer-subtitle').innerText = customer.buyer_company_name || customer.company || "Independent Buyer";

    // Set simulator mode checkbox based on whether it is managed by AI or human
    simulationModeCheckbox.checked = customer.is_ai_managed;
    setModeUI(customer.is_ai_managed);

    // Populate Sidebar Details Panel
    updateRightPanel(customer);

    // Isolate AI suggestion strictly per customer
    const copilotCard = document.getElementById('copilot-suggestion-card');
    const copilotText = document.getElementById('copilot-suggestion-text');
    if (copilotCard && copilotText) {
        if (customerSuggestions[customerId]) {
            copilotText.innerText = customerSuggestions[customerId];
            copilotCard.style.display = 'block';
        } else {
            copilotCard.style.display = 'none';
            copilotText.innerText = '';
        }
    }

    // Fetch and display messages
    fetchMessages(customerId);
}

// Post a new message
async function handleSendMessage(e) {
    e.preventDefault();
    const text = chatInput.value.trim();
    if (!text || !selectedCustomerId) return;

    chatInput.value = '';

    // Determine sender based on switch mode
    const isSimMode = simulationModeCheckbox.checked;
    const sender = isSimMode ? 'customer' : 'human';

    const isoTime = new Date().toISOString();

    // Append message locally first for instant feedback
    const localEl = appendMessage({
        sender: sender,
        text: text,
        timestamp: isoTime
    });
    
    // Find conversation ID
    const cust = customers.find(c => c.id === selectedCustomerId);
    if (!cust) return;

    if (isSimMode && cust.is_ai_managed) {
        showTypingIndicator(true);
    }
    
    try {
        const response = await fetch('/messages', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                customer_id: selectedCustomerId,
                sender: sender,
                text: text,
                timestamp: isoTime,
                simulation_mode: isSimMode
            })
        });
        
        if (!response.ok) throw new Error("Failed to send message");
        const result = await response.json();

        if (localEl && result.message && result.message.id) {
            localEl.dataset.msgId = String(result.message.id);
        }

        // Refresh customers list to capture updated status details
        await fetchCustomers(false);

        // If AI replied
        if (isSimMode && result.ai_reply) {
            setTimeout(() => {
                showTypingIndicator(false);
                appendMessage(result.ai_reply);
                scrollChatToBottom();
                showToast(`AI reply received`);
                fetchCustomers(false);
            }, 600);
        } else {
            showTypingIndicator(false);
        }

    } catch (error) {
        console.error(error);
        showTypingIndicator(false);
        showToast("Error sending message", "error");
    }
}

// Save notes to backend
async function saveInternalNotes() {
    if (!selectedCustomerId) return;
    const notesText = detailsNotes.value;
    
    try {
        const response = await fetch(`/customers/${selectedCustomerId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ internal_notes: notesText })
        });
        
        if (!response.ok) throw new Error("Failed to save notes");
        showToast("Notes saved successfully");
        
        // Refresh local cache
        const customer = customers.find(c => c.id === selectedCustomerId);
        if (customer) customer.internal_notes = notesText;

    } catch (error) {
        console.error(error);
        showToast("Failed to save notes", "error");
    }
}

// Delete a customer profile
async function handleDeleteCustomer() {
    if (!selectedCustomerId) return;
    
    const customer = customers.find(c => c.id === selectedCustomerId);
    const customerName = customer ? customer.name : "this customer";
    
    if (!confirm(`Are you sure you want to permanently delete the profile for ${customerName}? All matching messages and conversation history will be lost.`)) {
        return;
    }

    try {
        const response = await fetch(`/customers/${selectedCustomerId}`, {
            method: 'DELETE'
        });

        if (!response.ok) throw new Error("Failed to delete customer");
        
        showToast("Customer profile deleted successfully");
        selectedCustomerId = null;
        
        // Fetch remaining list
        fetchCustomers(true);

    } catch (error) {
        console.error(error);
        showToast("Failed to delete customer", "error");
    }
}

// ==========================================
// RENDER METHODS
// ==========================================

// Populate conversations panel
function renderConversationsList() {
    conversationsContainer.innerHTML = '';

    // Apply Filter and Search
    const filtered = customers.filter(cust => {
        const companyName = cust.buyer_company_name || cust.company || '';
        const matchesSearch = cust.name.toLowerCase().includes(searchQuery) ||
                             companyName.toLowerCase().includes(searchQuery) ||
                             (cust.last_message_text && cust.last_message_text.toLowerCase().includes(searchQuery));
        
        if (!matchesSearch) return false;

        // Channel Filter
        if (currentChannelFilter !== 'all' && cust.channel !== currentChannelFilter) {
            return false;
        }

        // Filters: All, Unread, Hot, Warm, Cold, AI, Human
        if (currentFilter === 'unread') return cust.unread;
        if (currentFilter === 'hot') return cust.lead_status.toLowerCase() === 'hot';
        if (currentFilter === 'warm') return cust.lead_status.toLowerCase() === 'warm';
        if (currentFilter === 'cold') return cust.lead_status.toLowerCase() === 'cold';
        if (currentFilter === 'ai') return cust.is_ai_managed;
        if (currentFilter === 'human') return !cust.is_ai_managed;

        return true;
    });

    if (filtered.length === 0) {
        conversationsContainer.innerHTML = `
            <div class="empty-state">
                <i class="fa-solid fa-folder-open" style="font-size: 1.5rem;"></i>
                <span>No conversations found</span>
            </div>
        `;
        return;
    }

    filtered.forEach(cust => {
        let platformIcon = '<i class="fa-solid fa-comments text-website"></i>';
        if (cust.channel === 'WhatsApp') {
            platformIcon = '<i class="fa-brands fa-whatsapp text-whatsapp"></i>';
        } else if (cust.channel === 'Instagram') {
            platformIcon = '<i class="fa-brands fa-instagram text-instagram"></i>';
        } else if (cust.channel === 'Email') {
            platformIcon = '<i class="fa-solid fa-envelope text-email"></i>';
        }

        const statusClass = (cust.lead_status || 'cold').toLowerCase(); // maps to hot, warm, cold, new, etc.
        const companyDisplay = cust.buyer_company_name || cust.company || 'New Lead';

        const card = document.createElement('div');
        card.className = `conv-card ${cust.unread ? 'unread' : ''} ${selectedCustomerId === cust.id ? 'active' : ''}`;
        card.dataset.id = cust.id;
        card.innerHTML = `
            <div class="conv-avatar-container">
                <div class="conv-avatar">${escapeHtml(cust.name.charAt(0).toUpperCase())}</div>
                <div class="platform-badge">${platformIcon}</div>
            </div>
            <div class="conv-content">
                <div class="conv-header">
                    <span class="conv-name">${escapeHtml(cust.name)}</span>
                    <span class="conv-time">${escapeHtml(formatTimestamp(cust.last_message_time))}</span>
                </div>
                <div class="conv-company">${escapeHtml(companyDisplay)}</div>
                <div class="conv-msg-preview">${escapeHtml(cust.last_message_text || 'No messages yet')}</div>
                <div class="conv-footer">
                    <span class="conv-status-badge ${statusClass}">${escapeHtml(cust.lead_status || 'Cold')}</span>
                    ${cust.unread ? '<div class="conv-unread-dot"></div>' : ''}
                </div>
            </div>
        `;

        card.addEventListener('click', () => selectCustomer(cust.id));
        conversationsContainer.appendChild(card);
    });
}

// Populate messages inside chat logs
function renderMessages(messagesList) {
    chatMessagesContainer.innerHTML = '';
    
    if (messagesList.length === 0) {
        chatMessagesContainer.innerHTML = `
            <div class="empty-state">
                <span>Start conversation by typing below.</span>
            </div>
        `;
        return;
    }

    messagesList.forEach(msg => {
        appendMessage(msg);
    });

    scrollChatToBottom();
}

// Helper function to convert markdown/text formatting into rich HTML elements
function formatMessageText(text) {
    if (!text) return "";
    
    // Escape HTML to prevent injection
    let formatted = text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");

    // Parse bold texts (**bold**)
    formatted = formatted.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');

    // Parse lists (lines beginning with -, *, or •)
    const lines = formatted.split("\n");
    let inList = false;
    let listHTML = "";
    const parsedLines = [];

    for (let i = 0; i < lines.length; i++) {
        let line = lines[i].trim();
        
        // Product card format parser: e.g. [Product Name: Details, Price: Rs. X]
        const productMatch = line.match(/^\[Product:\s*([^,\]]+)(?:,\s*Price:\s*([^,\]]+))?(?:,\s*MOQ:\s*([^,\]]+))?(?:,\s*Desc:\s*([^\]]+))?\]$/i);
        if (productMatch) {
            if (inList) {
                parsedLines.push("</ul>");
                inList = false;
            }
            const name = productMatch[1];
            const price = productMatch[2] || "Contact Sales";
            const moq = productMatch[3] || "N/A";
            const desc = productMatch[4] || "";
            
            parsedLines.push(`
                <div class="rich-product-card">
                    <div class="rich-product-header">
                        <span><i class="fa-solid fa-shirt" style="margin-right: 6px; color: var(--color-primary);"></i>${name}</span>
                        <span>${price}</span>
                    </div>
                    ${desc ? `<div class="rich-product-desc">${desc}</div>` : ''}
                    <div class="rich-product-meta"><i class="fa-solid fa-boxes-stacked" style="margin-right: 4px;"></i>MOQ: ${moq}</div>
                </div>
            `);
            continue;
        }

        if (line.startsWith("- ") || line.startsWith("* ") || line.startsWith("• ")) {
            if (!inList) {
                parsedLines.push("<ul style='margin-left: 20px; margin-bottom: 10px;'>");
                inList = true;
            }
            const content = line.substring(2);
            parsedLines.push(`<li>${content}</li>`);
        } else {
            if (inList) {
                parsedLines.push("</ul>");
                inList = false;
            }
            
            if (line === "") {
                parsedLines.push("<br/>");
            } else {
                parsedLines.push(`<p>${line}</p>`);
            }
        }
    }
    
    if (inList) {
        parsedLines.push("</ul>");
    }

    return parsedLines.join("");
}

// Append a message bubble to Chat View
function appendMessage(msg) {
    if (!msg) return null;

    // Deduplicate if message with same DB id already rendered
    if (msg.id) {
        const existing = chatMessagesContainer.querySelector(`.msg-wrapper[data-msg-id="${msg.id}"]`);
        if (existing) return existing;
    }

    // Remove empty-state placeholder if present
    const emptyState = chatMessagesContainer.querySelector('.empty-state');
    if (emptyState) emptyState.remove();

    const wrapper = document.createElement('div');
    if (msg.id) wrapper.dataset.msgId = String(msg.id);
    const isLeft = msg.sender === 'customer';
    const isDraft = msg.sender === 'ai_draft';
    wrapper.className = `msg-wrapper ${isLeft ? 'left' : 'right'} ${msg.sender === 'ai' || isDraft ? 'ai-msg' : 'human-msg'}`;

    // Avatars based on sender
    let avatarHTML = '';
    if (isLeft) {
        avatarHTML = `<div class="msg-avatar"><i class="fa-solid fa-user"></i></div>`;
    } else if (msg.sender === 'ai' || isDraft) {
        avatarHTML = `<div class="msg-avatar"><i class="fa-solid fa-wand-magic-sparkles"></i></div>`;
    } else {
        avatarHTML = `<div class="msg-avatar"><i class="fa-solid fa-user-tie"></i></div>`;
    }

    let tag = '';
    if (msg.sender === 'ai') tag = '<span class="sender-tag ai-tag"><i class="fa-solid fa-wand-magic-sparkles"></i> AI</span>';
    else if (isDraft) tag = '<span class="sender-tag ai-tag"><i class="fa-solid fa-pen"></i> Draft</span>';
    else if (msg.sender === 'human') tag = '<span class="sender-tag human-tag">Agent</span>';
    else tag = '<span class="sender-tag customer-tag">Customer</span>';

    let draftActions = '';
    if (isDraft) {
        draftActions = `
        <div class="draft-actions">
            <button onclick="approveDraft(${msg.id})" class="draft-action-btn send" title="Send"><i class="fa-solid fa-check"></i></button>
            <button onclick="regenerateDraft(${msg.id}, this)" class="draft-action-btn regen" title="Regenerate"><i class="fa-solid fa-arrows-rotate"></i></button>
            <button onclick="discardDraft(${msg.id})" class="draft-action-btn discard" title="Discard"><i class="fa-solid fa-xmark"></i></button>
        </div>`;
    }

    wrapper.innerHTML = `
        ${avatarHTML}
        <div class="msg-body-container">
            <div class="msg-bubble" ${isDraft ? 'style="border: 1.5px solid var(--color-primary);"' : ''}>
                ${formatMessageText(msg.text)}
                ${draftActions}
            </div>
            <div class="msg-info">
                ${isLeft ? tag : ''}
                <span class="msg-time">${escapeHtml(formatTimestamp(msg.timestamp))}</span>
                ${!isLeft ? tag : ''}
            </div>
        </div>
    `;

    chatMessagesContainer.appendChild(wrapper);
    scrollChatToBottom();
    return wrapper;
}

async function approveDraft(msgId) {
    try {
        const res = await fetch(`/messages/${msgId}/approve`, {
            method: 'POST'
        });
        if (res.ok) {
            await fetchMessages(selectedCustomerId);
            await fetchCustomers(false);
            showToast("AI draft approved & sent!", "success");
        } else {
            showToast("Failed to send draft", "error");
        }
    } catch (e) {
        console.error(e);
        showToast("Error approving draft", "error");
    }
}

async function regenerateDraft(msgId, btnEl) {
    if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerHTML = '<i class="fa-solid fa-arrows-rotate fa-spin"></i>';
    }
    try {
        const res = await fetch(`/messages/${msgId}/regenerate`, {
            method: 'POST'
        });
        if (res.ok) {
            await fetchMessages(selectedCustomerId);
            showToast("Draft regenerated successfully!", "success");
        } else {
            showToast("Failed to regenerate draft", "error");
        }
    } catch (e) {
        console.error(e);
        showToast("Error regenerating draft", "error");
    } finally {
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.innerHTML = '<i class="fa-solid fa-arrows-rotate"></i>';
        }
    }
}

async function discardDraft(msgId) {
    try {
        const res = await fetch(`/messages/${msgId}/discard`, {
            method: 'POST'
        });
        if (res.ok) {
            await fetchMessages(selectedCustomerId);
            showToast("Draft discarded");
        } else {
            showToast("Failed to discard draft", "error");
        }
    } catch (e) {
        console.error(e);
        showToast("Error discarding draft", "error");
    }
}

// Update Details panel
function updateRightPanel(customer) {
    detailsAvatarLetter.innerText = customer.name.charAt(0).toUpperCase();
    detailsName.innerText = customer.name;
    detailsCompany.innerText = customer.buyer_company_name || customer.company || "Independent Buyer";
    detailsNotes.value = customer.internal_notes || '';

    const statusClass = (customer.lead_status || 'cold').toLowerCase();
    
    detailsStatus.innerText = customer.lead_status || 'Cold';
    detailsStatus.className = `badge-status ${statusClass}`;
    detailsScore.innerText = `Score: ${customer.lead_score ?? 10}`;

    detailsPhone.innerText = customer.phone || 'Not provided';
    detailsEmail.innerText = customer.email || '-';
    detailsCity.innerText = customer.city || '-';
    detailsPlatform.innerText = customer.channel || 'Website';

    const repSelect = document.getElementById('details-assigned-rep');
    if (repSelect) repSelect.value = customer.assigned_agent_id ? String(customer.assigned_agent_id) : '';
    
    detailsProduct.innerText = customer.interested_product || 'Not provided';
    detailsQuantity.innerText = customer.quantity || 'Not provided';
    detailsBudget.innerText = customer.budget ? `$${Number(customer.budget).toLocaleString(undefined, {minimumFractionDigits: 2})}` : 'Not provided';
    const stageEl = document.getElementById('details-stage');
    if (stageEl) stageEl.innerText = customer.stage || 'New Inquiry';

    // Prefill inline Deal Edit form & ensure view mode by default
    const dealView = document.getElementById('deal-view-rows');
    const dealForm = document.getElementById('deal-edit-form');
    if (dealView) dealView.style.display = 'block';
    if (dealForm) dealForm.style.display = 'none';
    const setEdit = (id, v) => { const el = document.getElementById(id); if (el) el.value = v ?? ''; };
    setEdit('edit-deal-phone', customer.phone || '');
    setEdit('edit-deal-city', customer.city || '');
    setEdit('edit-deal-product', customer.interested_product || '');
    setEdit('edit-deal-quantity', customer.quantity || '');
    setEdit('edit-deal-budget', customer.budget || '');
    setEdit('edit-deal-stage', customer.stage || 'New Inquiry');
    
    if (customer.ai_summary) {
        detailsSummary.innerHTML = `<i class="fa-solid fa-wand-magic-sparkles text-spark"></i> ${escapeHtml(customer.ai_summary)}`;
    } else {
        detailsSummary.innerText = "Awaiting customer profile details to generate AI summary.";
    }

    // Fetch AI Lead Intelligence
    fetchLeadIntelligence(customer.id);
}

// Fetch AI Lead Intelligence Insights
async function fetchLeadIntelligence(customerId) {
    const intentEl = document.getElementById('details-intent');
    const sentEl = document.getElementById('details-sentiment');
    const tagsEl = document.getElementById('details-opp-tags');
    const nextActionEl = document.getElementById('details-next-action');
    const reasonsEl = document.getElementById('details-score-reasons');

    if (!intentEl) return;

    try {
        // 1. Get conversation ID
        const convRes = await fetch(`/conversations/by-customer/${customerId}`);
        if (!convRes.ok) return;
        const convData = await convRes.json();
        const convId = convData.conversation_id;

        // 2. Get AI Insights
        const insightsRes = await fetch(`/api/conversations/${convId}/ai-insights`);
        if (!insightsRes.ok) return;
        const insights = await insightsRes.json();

        // Update UI
        if (intentEl) intentEl.innerText = insights.detected_intent || 'General Inquiry';
        if (sentEl) sentEl.innerText = insights.sentiment || 'Neutral';
        if (nextActionEl) nextActionEl.innerText = insights.next_best_action || 'Qualify lead requirements.';

        if (tagsEl && insights.opportunity_tags) {
            tagsEl.innerHTML = insights.opportunity_tags.map(t => `<span class="tag-badge">${escapeHtml(t)}</span>`).join('');
        }

        if (reasonsEl && insights.score_reasons) {
            reasonsEl.innerHTML = insights.score_reasons.map(r => `<li>${escapeHtml(r)}</li>`).join('');
        }

    } catch (e) {
        console.error("Error fetching AI Insights:", e);
    }
}

// Fetch Copilot Suggestion
async function fetchCopilotSuggestion() {
    if (!selectedCustomerId) {
        showToast("Please select a conversation first", "error");
        return;
    }

    const card = document.getElementById('copilot-suggestion-card');
    const textEl = document.getElementById('copilot-suggestion-text');
    const suggestBtn = document.getElementById('copilot-suggest-btn');

    if (suggestBtn) {
        suggestBtn.disabled = true;
        suggestBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Generating...';
    }

    try {
        const convRes = await fetch(`/conversations/by-customer/${selectedCustomerId}`);
        if (!convRes.ok) throw new Error("No conversation found");
        const convData = await convRes.json();

        const res = await fetch(`/api/conversations/${convData.conversation_id}/copilot-suggest`, { method: 'POST' });
        if (!res.ok) throw new Error("Failed to generate AI suggestion");
        const data = await res.json();

        textEl.innerText = data.suggested_reply;
        if (selectedCustomerId) {
            customerSuggestions[selectedCustomerId] = data.suggested_reply;
        }
        card.style.display = 'block';
        showToast("AI suggestion ready!");

    } catch (e) {
        console.error(e);
        showToast("Error generating AI suggestion", "error");
    } finally {
        if (suggestBtn) {
            suggestBtn.disabled = false;
            suggestBtn.innerHTML = '<i class="fa-solid fa-sparkles"></i> Suggest Reply';
        }
    }
}

// Fetch Copilot Followup directly into the in-line card without popping up extra windows
async function fetchCopilotFollowup() {
    if (!selectedCustomerId) {
        showToast("Please select a conversation first", "error");
        return;
    }

    const card = document.getElementById('copilot-suggestion-card');
    const textEl = document.getElementById('copilot-suggestion-text');
    const followupBtn = document.getElementById('copilot-followup-btn');

    if (followupBtn) {
        followupBtn.disabled = true;
        followupBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Writing...';
    }

    try {
        const convRes = await fetch(`/conversations/by-customer/${selectedCustomerId}`);
        if (!convRes.ok) throw new Error("No conversation found");
        const convData = await convRes.json();

        const res = await fetch(`/api/conversations/${convData.conversation_id}/auto-followup`, { method: 'POST' });
        if (!res.ok) throw new Error("Failed to generate follow-up");
        const data = await res.json();

        const followupText = data.followup_message || data.message || "Hi, just following up to check if you have any questions or need custom quotations!";
        textEl.innerText = followupText;
        if (selectedCustomerId) {
            customerSuggestions[selectedCustomerId] = followupText;
        }
        card.style.display = 'block';
        showToast("Follow-up suggestion ready!");

    } catch (e) {
        console.error(e);
        showToast("Error generating follow-up", "error");
    } finally {
        if (followupBtn) {
            followupBtn.disabled = false;
            followupBtn.innerHTML = '<i class="fa-solid fa-calendar-plus"></i> Auto Follow-up';
        }
    }
}

// Company Brain & RAG Document Handlers
async function fetchCompanyBrain() {
    try {
        const res = await fetch('/api/company-brain');
        if (res.ok) {
            const data = await res.json();
            if (document.getElementById('setting-brain-moq')) document.getElementById('setting-brain-moq').value = data.moq_info || '';
            if (document.getElementById('setting-brain-pricing')) document.getElementById('setting-brain-pricing').value = data.pricing_tiers || '';
            if (document.getElementById('setting-brain-shipping')) document.getElementById('setting-brain-shipping').value = data.shipping_policy || '';
            if (document.getElementById('setting-brain-payment')) document.getElementById('setting-brain-payment').value = data.payment_terms || '';
            if (document.getElementById('setting-brain-return')) document.getElementById('setting-brain-return').value = data.return_policy || '';
            if (document.getElementById('setting-brain-gst')) document.getElementById('setting-brain-gst').value = data.gst_number || '';
            if (document.getElementById('setting-brain-location')) document.getElementById('setting-brain-location').value = data.location || '';
            if (document.getElementById('setting-brain-strategy')) document.getElementById('setting-brain-strategy').value = data.owner_sales_strategy || '';
            if (document.getElementById('setting-brain-inv-prefix')) document.getElementById('setting-brain-inv-prefix').value = data.invoice_prefix || 'INV';
            if (document.getElementById('setting-brain-upi')) document.getElementById('setting-brain-upi').value = data.upi_id || '';
            if (document.getElementById('setting-brain-bank')) document.getElementById('setting-brain-bank').value = data.bank_details || '';
            if (document.getElementById('setting-brain-inv-terms')) document.getElementById('setting-brain-inv-terms').value = data.invoice_terms || '';
        }
    } catch (e) {
        console.error("Error fetching company brain:", e);
    }
}

async function saveCompanyBrain() {
    const payload = {
        moq_info: document.getElementById('setting-brain-moq').value,
        pricing_tiers: document.getElementById('setting-brain-pricing').value,
        shipping_policy: document.getElementById('setting-brain-shipping').value,
        payment_terms: document.getElementById('setting-brain-payment').value,
        return_policy: document.getElementById('setting-brain-return').value,
        gst_number: document.getElementById('setting-brain-gst').value,
        location: document.getElementById('setting-brain-location').value,
        owner_sales_strategy: document.getElementById('setting-brain-strategy').value,
        invoice_prefix: document.getElementById('setting-brain-inv-prefix')?.value || 'INV',
        upi_id: document.getElementById('setting-brain-upi')?.value || '',
        bank_details: document.getElementById('setting-brain-bank')?.value || '',
        invoice_terms: document.getElementById('setting-brain-inv-terms')?.value || ''
    };

    try {
        const res = await fetch('/api/company-brain', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (res.ok) {
            showToast("Company Brain Rules saved successfully!");
        } else {
            showToast("Failed to save Company Brain Rules", "error");
        }
    } catch (e) {
        console.error(e);
        showToast("Error saving Company Brain", "error");
    }
}
function clearChatUI() {
    document.getElementById('chat-customer-title').innerText = 'Select a conversation';
    document.getElementById('chat-customer-subtitle').innerText = 'Choose a lead from the inbox to reply';
    chatMessagesContainer.innerHTML = `
        <div class="empty-state">
            <i class="fa-solid fa-comments" style="font-size: 2.5rem; opacity: 0.3;"></i>
            <span>No conversation selected</span>
        </div>
    `;
    
    detailsAvatarLetter.innerText = '-';
    detailsName.innerText = 'No Lead Selected';
    detailsCompany.innerText = 'Please select a conversation';
    detailsStatus.innerText = 'Offline';
    detailsStatus.className = 'badge-status';
    detailsScore.innerText = 'Score: 0';
    
    detailsPhone.innerText = '-';
    detailsEmail.innerText = '-';
    detailsCity.innerText = '-';
    detailsPlatform.innerText = '-';
    detailsProduct.innerText = '-';
    detailsQuantity.innerText = '-';
    detailsBudget.innerText = '-';
    detailsSummary.innerText = 'Select a lead to see AI summary.';
    detailsNotes.value = '';

    const intentEl = document.getElementById('details-intent');
    const sentEl = document.getElementById('details-sentiment');
    const tagsEl = document.getElementById('details-opp-tags');
    const nextActionEl = document.getElementById('details-next-action');
    const reasonsEl = document.getElementById('details-score-reasons');
    if (intentEl) intentEl.innerText = '-';
    if (sentEl) sentEl.innerText = '-';
    if (tagsEl) tagsEl.innerHTML = '';
    if (nextActionEl) nextActionEl.innerText = 'Select a lead to view recommendations.';
    if (reasonsEl) reasonsEl.innerHTML = '';
    const copilotCard = document.getElementById('copilot-suggestion-card');
    if (copilotCard) copilotCard.style.display = 'none';
}

// ==========================================
// HELPERS & INTERACTIVE EFFECTS
// ==========================================

function handleModeToggle(e) {
    const isSimMode = e.target.checked;
    setModeUI(isSimMode);
    
    // Save AI/Human status toggle state in backend database
    if (selectedCustomerId) {
        fetch(`/customers/${selectedCustomerId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ is_ai_managed: isSimMode })
        })
        .then(res => {
            if (res.ok) {
                // Refresh local model
                const customer = customers.find(c => c.id === selectedCustomerId);
                if (customer) customer.is_ai_managed = isSimMode;
                renderConversationsList();
            }
        });
    }
}

function setModeUI(isSimMode) {
    if (isSimMode) {
        modeDescText.innerText = "Test AI";
        modeDescText.style.color = 'var(--color-primary)';
        aiStatusLabel.innerText = "AI Agent: Active";
        aiStatusIndicator.className = "status-indicator active";
        chatInput.placeholder = "Type a message to simulate customer...";
    } else {
        modeDescText.innerText = "Manual";
        modeDescText.style.color = 'var(--text-muted)';
        aiStatusLabel.innerText = "AI Agent: Paused";
        aiStatusIndicator.className = "status-indicator paused";
        chatInput.placeholder = "Type a message as Sarah Connor (Sales Lead)...";
    }
}

let lowStockAlertsCache = [];
async function fetchInventoryAlerts() {
    try {
        const res = await fetch('/api/inventory/alerts');
        if (res.ok) {
            lowStockAlertsCache = await res.json();
            renderNotifDropdown();
        }
    } catch (e) {
        console.error('Inventory alerts fetch error:', e);
    }
}

function renderNotifDropdown() {
    const unreadCustomers = customers.filter(c => c.unread);
    const totalAlerts = unreadCustomers.length + lowStockAlertsCache.length;
    const notifDot = document.getElementById('notif-dot');
    if (notifDot) notifDot.style.display = totalAlerts > 0 ? 'block' : 'none';

    const notifList = document.getElementById('notif-dropdown-list');
    if (!notifList) return;
    if (totalAlerts === 0) {
        notifList.innerHTML = '<div class="notif-dropdown-item" style="color: var(--text-muted);">All caught up! No alerts.</div>';
        return;
    }

    const msgItems = unreadCustomers.slice(0, 5).map(c => `
        <div class="notif-dropdown-item" data-notif-cid="${c.id}">
            <div style="font-weight: 600;">${escapeHtml(c.name)} <span style="font-size:0.72rem;color:var(--color-primary);">(${escapeHtml(c.channel)})</span></div>
            <div style="font-size:0.76rem;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(c.last_message_text || 'New message')}</div>
        </div>
    `).join('');

    const stockItems = lowStockAlertsCache.slice(0, 4).map(a => `
        <div class="notif-dropdown-item" data-notif-stock="1">
            <div style="font-weight: 600; color: #f59e0b;"><i class="fa-solid fa-triangle-exclamation"></i> ${escapeHtml(a.status)}: ${escapeHtml(a.name)}</div>
            <div style="font-size:0.76rem;color:var(--text-muted);">Only ${a.stock_qty} ${escapeHtml(a.unit)} left (SKU: ${escapeHtml(a.sku)})</div>
        </div>
    `).join('');

    notifList.innerHTML = msgItems + stockItems;
    notifList.querySelectorAll('[data-notif-cid]').forEach(el => {
        el.addEventListener('click', () => {
            const cid = parseInt(el.dataset.notifCid, 10);
            document.getElementById('notif-dropdown')?.classList.remove('open');
            if (typeof window.switchView === 'function') window.switchView('inbox');
            selectCustomer(cid);
        });
    });
    notifList.querySelectorAll('[data-notif-stock]').forEach(el => {
        el.addEventListener('click', () => {
            document.getElementById('notif-dropdown')?.classList.remove('open');
            if (typeof window.switchView === 'function') window.switchView('products');
        });
    });
}

function updateSidebarUnreadCount() {
    const unreadCustomers = customers.filter(c => c.unread);
    const unreadTotal = unreadCustomers.length;
    sidebarUnreadCount.innerText = unreadTotal;
    sidebarUnreadCount.style.display = unreadTotal > 0 ? 'inline-block' : 'none';

    const emailUnread = customers.filter(c => c.channel === 'Email' && c.unread).length;
    const sidebarEmailCount = document.getElementById('sidebar-email-count');
    if (sidebarEmailCount) {
        sidebarEmailCount.innerText = emailUnread;
        sidebarEmailCount.style.display = emailUnread > 0 ? 'inline-block' : 'none';
    }

    renderNotifDropdown();
    fetchInventoryAlerts();
}

function showTypingIndicator(show) {
    typingIndicator.style.display = show ? 'flex' : 'none';
    if (show) scrollChatToBottom();
}

function scrollChatToBottom() {
    chatMessagesContainer.scrollTop = chatMessagesContainer.scrollHeight;
}

// Toast Popup
function showToast(message, type = 'success') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    
    let icon = '<i class="fa-solid fa-check-circle text-success"></i>';
    if (type === 'error') {
        icon = '<i class="fa-solid fa-exclamation-circle text-danger"></i>';
    } else if (type === 'info') {
        icon = '<i class="fa-solid fa-circle-info" style="color: var(--color-accent);"></i>';
    }
    
    toast.innerHTML = `
        ${icon}
        <span>${escapeHtml(message)}</span>
    `;
    
    container.appendChild(toast);
    
    setTimeout(() => {
        toast.classList.add('fade-out');
        toast.addEventListener('animationend', () => toast.remove());
    }, 3000);
}

/* ==========================================
   V3: ADMIN & SETTINGS LOGIC
   ========================================== */

let currentAdmin = null;
let currentSettings = null;

function makeAvatarFallbackUrl(name) {
    const letter = escapeHtml((name || 'A').trim().charAt(0).toUpperCase() || 'A');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#4f46e5"/><stop offset="100%" stop-color="#06b6d4"/></linearGradient></defs><rect width="80" height="80" rx="40" fill="url(#g)"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#ffffff" font-family="Inter,Arial,sans-serif" font-size="34" font-weight="700">${letter}</text></svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

// Auth check on load
async function checkAuth() {
    try {
        const res = await fetch('/admin/profile');
        if (!res.ok) {
            window.location.href = '/login.html';
            return false;
        }
        currentAdmin = await res.json();
        
        // Update Navbar Profile
        const usernameEl = document.getElementById('navbar-username');
        const roleEl = document.getElementById('navbar-role');
        const navbarAvatar = document.getElementById('navbar-avatar');
        const initialEl = document.getElementById('profile-modal-avatar-initial');
        const modalImg = document.getElementById('profile-modal-avatar-img');
        const fallbackAvatar = makeAvatarFallbackUrl(currentAdmin.name);

        if (usernameEl) usernameEl.textContent = currentAdmin.name || 'Admin';
        if (roleEl) roleEl.textContent = currentAdmin.role || 'Admin';
        if (navbarAvatar) {
            navbarAvatar.onerror = () => { navbarAvatar.src = fallbackAvatar; };
            navbarAvatar.src = currentAdmin.profile_photo || fallbackAvatar;
        }

        if (currentAdmin.profile_photo) {
            if (initialEl) initialEl.style.display = 'none';
            if (modalImg) {
                modalImg.src = currentAdmin.profile_photo;
                modalImg.style.display = 'block';
            }
        } else {
            if (initialEl) {
                initialEl.style.display = 'block';
                initialEl.textContent = (currentAdmin.name || 'A').charAt(0).toUpperCase();
            }
            if (modalImg) modalImg.style.display = 'none';
        }
        
        fetchGlobalBranding();
        loadStartupAppearance();
        
        return true;
    } catch(e) {
        window.location.href = '/login.html';
        return false;
    }
}

async function loadStartupAppearance() {
    try {
        const res = await fetch('/settings');
        if (!res.ok) return;
        const s = await res.json();
        currentSettings = s;
        if (s.primary_color) applyPrimaryColor(s.primary_color);
        if (s.font_size) {
            document.documentElement.setAttribute('data-font-size', s.font_size);
            localStorage.setItem('ai-sales-os-font-size', s.font_size);
        }
        if (typeof s.ai_enabled === 'boolean') {
            if (aiStatusLabel) aiStatusLabel.textContent = s.ai_enabled ? 'AI Agent: Active' : 'AI Agent: Paused';
            if (aiStatusIndicator) aiStatusIndicator.classList.toggle('active', s.ai_enabled);
        }
    } catch (e) {
        console.error('Startup appearance error:', e);
    }
}

// Fetch Global Branding
async function fetchGlobalBranding() {
    try {
        const res = await fetch('/api/branding');
        if (res.ok) {
            const data = await res.json();
            updateGlobalBranding(data.company_name, data.business_logo);
        }
    } catch (e) {
        console.error("Could not load global branding", e);
    }
}

function updateGlobalBranding(name, logo) {
    const logoTexts = document.querySelectorAll('.logo-text');
    logoTexts.forEach(el => el.textContent = "AI Sale OS");

    const companySubtitle = document.getElementById('sidebar-company-subtitle');
    if (companySubtitle) {
        companySubtitle.textContent = name || "Smart CRM";
    }
    
    const logoIcons = document.querySelectorAll('.logo-icon');
    if (logo) {
        logoIcons.forEach(el => {
            el.innerHTML = `<img src="${logo}" style="width: 24px; height: 24px; object-fit: contain;">`;
        });
    }
}

// Setup Settings and Modals UI Events
document.addEventListener('DOMContentLoaded', () => {
    // Top-level elements
    const inboxMenuBtn = document.getElementById('menu-inbox');
    const customersMenuBtn = document.getElementById('menu-customers');
    const followupsMenuBtn = document.getElementById('menu-followups');
    const productsMenuBtn = document.getElementById('menu-products');
    const invoicesMenuBtn = document.getElementById('menu-invoices');
    const settingsMenuBtn = document.getElementById('menu-settings');
    const logoutMenuBtn = document.getElementById('menu-logout');
    
    const settingsBackBtn = document.getElementById('settings-back-btn');
    const customersBackBtn = document.getElementById('customers-back-btn');
    const productsBackBtn = document.getElementById('products-back-btn');
    const invoicesBackBtn = document.getElementById('invoices-back-btn');
    const productsGotoBrainBtn = document.getElementById('products-goto-brain-btn');
    const productsRefreshBtn = document.getElementById('products-refresh-btn');
    const directorySearchInput = document.getElementById('directory-search');

    window.getBillingCustomerList = () => customers;
    window.getSelectedBillingCustomerId = () => selectedCustomerId;

    // Global Navigation (View Router)
    window.switchView = function(viewName) {
        const grid = document.querySelector('.dashboard-grid');
        const settings = document.getElementById('settings-page');
        const analytics = document.getElementById('analytics-page');
        const workflows = document.getElementById('workflows-page');
        const customersPage = document.getElementById('customers-page');
        const productsPage = document.getElementById('products-page');
        const invoicesPage = document.getElementById('invoices-page');
        const title = document.getElementById('page-title');

        // Hide all views
        if (grid) grid.style.display = 'none';
        if (settings) settings.style.display = 'none';
        if (analytics) analytics.style.display = 'none';
        if (workflows) workflows.style.display = 'none';
        if (customersPage) customersPage.style.display = 'none';
        if (productsPage) productsPage.style.display = 'none';
        if (invoicesPage) invoicesPage.style.display = 'none';

        // Remove active state from main menu items
        ['menu-inbox', 'menu-customers', 'menu-analytics', 'menu-followups', 'menu-products', 'menu-invoices', 'menu-workflows', 'menu-settings'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.classList.remove('active');
        });

        // Auto-close mobile sidebar
        document.querySelector('.sidebar')?.classList.remove('active');

        if (viewName === 'settings') {
            if (settings) settings.style.display = 'flex';
            if (title) title.textContent = 'Settings';
            document.getElementById('menu-settings')?.classList.add('active');
            loadSettings();
        } else if (viewName === 'customers') {
            if (customersPage) customersPage.style.display = 'flex';
            if (title) title.textContent = 'Customers';
            document.getElementById('menu-customers')?.classList.add('active');
            renderCustomersDirectory();
        } else if (viewName === 'products') {
            if (productsPage) productsPage.style.display = 'flex';
            if (title) title.textContent = 'Products & Catalog';
            document.getElementById('menu-products')?.classList.add('active');
            loadProductsKnowledge();
        } else if (viewName === 'invoices') {
            if (invoicesPage) invoicesPage.style.display = 'flex';
            if (title) title.textContent = 'Bills & Invoices';
            document.getElementById('menu-invoices')?.classList.add('active');
            if (window.BillingStudio) window.BillingStudio.loadInvoicesPage();
        } else if (viewName === 'analytics') {
            if (analytics) analytics.style.display = 'flex';
            if (title) title.textContent = 'Analytics';
            document.getElementById('menu-analytics')?.classList.add('active');
        } else if (viewName === 'followups') {
            if (workflows) workflows.style.display = 'flex';
            if (title) title.textContent = 'Follow Ups';
            document.getElementById('menu-followups')?.classList.add('active');
            if (typeof window.refreshWorkflowTasks === 'function') window.refreshWorkflowTasks('pending');
        } else if (viewName === 'workflows') {
            if (workflows) workflows.style.display = 'flex';
            if (title) title.textContent = 'Workflows';
            document.getElementById('menu-workflows')?.classList.add('active');
            if (typeof window.refreshWorkflowTasks === 'function') window.refreshWorkflowTasks();
        } else {
            if (grid) grid.style.display = 'flex';
            if (title) title.textContent = 'Inbox';
            document.getElementById('menu-inbox')?.classList.add('active');
        }
    };

    if (settingsMenuBtn) settingsMenuBtn.addEventListener('click', (e) => { e.preventDefault(); window.switchView('settings'); });
    if (inboxMenuBtn) inboxMenuBtn.addEventListener('click', (e) => { e.preventDefault(); window.switchView('inbox'); });
    if (customersMenuBtn) customersMenuBtn.addEventListener('click', (e) => { e.preventDefault(); window.switchView('customers'); });
    if (followupsMenuBtn) followupsMenuBtn.addEventListener('click', (e) => { e.preventDefault(); window.switchView('followups'); });
    if (productsMenuBtn) productsMenuBtn.addEventListener('click', (e) => { e.preventDefault(); window.switchView('products'); });
    if (invoicesMenuBtn) invoicesMenuBtn.addEventListener('click', (e) => { e.preventDefault(); window.switchView('invoices'); });

    if (settingsBackBtn) settingsBackBtn.addEventListener('click', (e) => { e.preventDefault(); window.switchView('inbox'); });
    if (customersBackBtn) customersBackBtn.addEventListener('click', (e) => { e.preventDefault(); window.switchView('inbox'); });
    if (productsBackBtn) productsBackBtn.addEventListener('click', (e) => { e.preventDefault(); window.switchView('inbox'); });
    if (invoicesBackBtn) invoicesBackBtn.addEventListener('click', (e) => { e.preventDefault(); window.switchView('inbox'); });
    document.getElementById('action-create-bill')?.addEventListener('click', () => {
        if (!selectedCustomerId) return showToast("Please select a conversation first", "error");
        window.BillingStudio?.openForCustomer(selectedCustomerId);
    });
    document.getElementById('quotation-upgrade-bill-btn')?.addEventListener('click', () => {
        const qModal = document.getElementById('quotation-modal');
        if (qModal) qModal.style.display = 'none';
        if (selectedCustomerId) window.BillingStudio?.openForCustomer(selectedCustomerId);
    });
    if (productsGotoBrainBtn) productsGotoBrainBtn.addEventListener('click', (e) => {
        e.preventDefault();
        window.switchView('settings');
        document.querySelector('.settings-tab[data-target="settings-ai"]')?.click();
    });
    if (productsRefreshBtn) productsRefreshBtn.addEventListener('click', loadProductsKnowledge);
    if (directorySearchInput) directorySearchInput.addEventListener('input', renderCustomersDirectory);

    // Customers Directory Rendering & New Lead Modal
    function renderCustomersDirectory() {
        const tbody = document.getElementById('customers-directory-tbody');
        if (!tbody) return;
        const q = (document.getElementById('directory-search')?.value || '').trim().toLowerCase();
        const filtered = customers.filter(c => {
            if (!q) return true;
            return (c.name || '').toLowerCase().includes(q) ||
                (c.buyer_company_name || c.company || '').toLowerCase().includes(q) ||
                (c.email || '').toLowerCase().includes(q) ||
                (c.interested_product || '').toLowerCase().includes(q) ||
                (c.channel || '').toLowerCase().includes(q);
        });

        if (filtered.length === 0) {
            tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding: 28px; color: var(--text-muted);">No matching customers found.</td></tr>';
            return;
        }

        tbody.innerHTML = filtered.map(c => {
            const status = (c.lead_status || 'Cold');
            const statusLower = status.toLowerCase();
            const budgetStr = c.budget ? `$${Number(c.budget).toLocaleString()}` : '-';
            const productStr = [c.interested_product, c.quantity ? `(${c.quantity})` : ''].filter(Boolean).join(' ') || '-';
            return `
                <tr>
                    <td>
                        <div style="font-weight: 600; color: var(--text-main);">${escapeHtml(c.name)}</div>
                        <div style="font-size: 0.75rem; color: var(--text-muted);">${escapeHtml(c.email || c.phone || '-')}</div>
                    </td>
                    <td>${escapeHtml(c.buyer_company_name || c.company || 'Independent')}</td>
                    <td><span class="channel-tag channel-${escapeHtml((c.channel || 'website').toLowerCase())}">${escapeHtml(c.channel || 'Website')}</span></td>
                    <td>${escapeHtml(productStr)}</td>
                    <td style="font-weight: 600;">${escapeHtml(budgetStr)}</td>
                    <td style="font-weight: 700; color: var(--color-primary);">${escapeHtml(String(c.lead_score ?? 10))}/100</td>
                    <td><span class="badge-status ${escapeHtml(statusLower)}">${escapeHtml(status)}</span></td>
                    <td>
                        <div class="team-actions">
                            <button class="btn-icon dir-open-chat" data-id="${c.id}" title="Open Conversation"><i class="fa-solid fa-comments"></i></button>
                            <button class="btn-icon delete dir-delete-lead" data-id="${c.id}" title="Delete Lead"><i class="fa-solid fa-trash"></i></button>
                        </div>
                    </td>
                </tr>
            `;
        }).join('');

        tbody.querySelectorAll('.dir-open-chat').forEach(btn => {
            btn.addEventListener('click', () => {
                const cid = parseInt(btn.dataset.id, 10);
                window.switchView('inbox');
                selectCustomer(cid);
            });
        });

        tbody.querySelectorAll('.dir-delete-lead').forEach(btn => {
            btn.addEventListener('click', async () => {
                const cid = parseInt(btn.dataset.id, 10);
                if (!confirm('Delete this lead and its conversations?')) return;
                try {
                    const res = await fetch(`/customers/${cid}`, { method: 'DELETE' });
                    if (res.ok) {
                        if (selectedCustomerId === cid) {
                            selectedCustomerId = null;
                            clearChatUI();
                        }
                        await fetchCustomers(false);
                        renderCustomersDirectory();
                        showToast('Lead deleted', 'success');
                    } else {
                        showToast('Failed to delete lead', 'error');
                    }
                } catch (e) {
                    showToast('Error deleting lead', 'error');
                }
            });
        });
    }

    const newLeadModal = document.getElementById('new-lead-modal');
    const addLeadBtn = document.getElementById('add-lead-btn');
    const newLeadCloseBtn = document.getElementById('new-lead-modal-close');
    const saveNewLeadBtn = document.getElementById('save-new-lead-btn');

    if (addLeadBtn) addLeadBtn.addEventListener('click', () => {
        ['new-lead-name', 'new-lead-company', 'new-lead-email', 'new-lead-phone', 'new-lead-city', 'new-lead-product', 'new-lead-qty', 'new-lead-budget'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.value = '';
        });
        if (newLeadModal) newLeadModal.style.display = 'flex';
    });
    if (newLeadCloseBtn) newLeadCloseBtn.addEventListener('click', () => { if (newLeadModal) newLeadModal.style.display = 'none'; });
    if (newLeadModal) newLeadModal.addEventListener('click', (e) => { if (e.target === newLeadModal) newLeadModal.style.display = 'none'; });

    if (saveNewLeadBtn) saveNewLeadBtn.addEventListener('click', async () => {
        const name = document.getElementById('new-lead-name')?.value.trim();
        if (!name) {
            showToast('Customer name is required', 'error');
            return;
        }
        const qtyRaw = document.getElementById('new-lead-qty')?.value;
        const budgetRaw = document.getElementById('new-lead-budget')?.value;
        const payload = {
            name,
            buyer_company_name: document.getElementById('new-lead-company')?.value.trim() || null,
            email: document.getElementById('new-lead-email')?.value.trim() || null,
            phone: document.getElementById('new-lead-phone')?.value.trim() || null,
            city: document.getElementById('new-lead-city')?.value.trim() || null,
            channel: document.getElementById('new-lead-channel')?.value || 'WhatsApp',
            interested_product: document.getElementById('new-lead-product')?.value.trim() || null,
            quantity: qtyRaw ? parseInt(qtyRaw, 10) : null,
            budget: budgetRaw ? parseFloat(budgetRaw) : null
        };

        saveNewLeadBtn.disabled = true;
        saveNewLeadBtn.textContent = 'Creating...';
        try {
            const res = await fetch('/customers', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            if (res.ok) {
                const created = await res.json();
                if (newLeadModal) newLeadModal.style.display = 'none';
                await fetchCustomers(false);
                renderCustomersDirectory();
                showToast(`Lead "${created.name}" created!`, 'success');
            } else {
                const err = await res.json().catch(() => ({}));
                showToast(err.detail || 'Failed to create lead', 'error');
            }
        } catch (e) {
            showToast('Error creating lead', 'error');
        } finally {
            saveNewLeadBtn.disabled = false;
            saveNewLeadBtn.textContent = 'Create Lead';
        }
    });

    // Products, Live Inventory & Magic Auto-Import
    let inventoryProductsCache = [];
    let magicPreviewItems = [];

    function renderInventoryTable() {
        const tbody = document.getElementById('inventory-tbody');
        if (!tbody) return;
        const q = (document.getElementById('inventory-search')?.value || '').trim().toLowerCase();
        const filtered = inventoryProductsCache.filter(p => {
            if (!q) return true;
            return (p.name || '').toLowerCase().includes(q) ||
                (p.sku || '').toLowerCase().includes(q) ||
                (p.category || '').toLowerCase().includes(q) ||
                (p.variant || '').toLowerCase().includes(q);
        });

        if (filtered.length === 0) {
            tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding: 26px; color: var(--text-muted);">No products yet. Upload a bill photo/CSV or type stock above to auto-setup in seconds.</td></tr>';
            return;
        }

        tbody.innerHTML = filtered.map(p => {
            const qty = p.stock_qty ?? 0;
            const thresh = p.low_stock_threshold ?? 10;
            let statusBadge = '<span class="badge-status" style="background: rgba(16,185,129,0.12); color: #10b981;">In Stock</span>';
            if (qty <= 0) {
                statusBadge = '<span class="badge-status" style="background: rgba(239,68,68,0.12); color: #ef4444;">Out of Stock</span>';
            } else if (qty <= thresh) {
                statusBadge = '<span class="badge-status" style="background: rgba(245,158,11,0.14); color: #f59e0b;">Low Stock</span>';
            }
            return `
                <tr>
                    <td><span class="tag-badge" style="font-family: monospace;">${escapeHtml(p.sku)}</span></td>
                    <td>
                        <div style="font-weight: 600; color: var(--text-main);">${escapeHtml(p.name)}</div>
                        <div style="font-size: 0.74rem; color: var(--text-muted);">${escapeHtml([p.category, p.variant].filter(Boolean).join(' • '))}</div>
                    </td>
                    <td style="font-weight: 600;">${Number(p.unit_price || 0).toLocaleString()}</td>
                    <td>${escapeHtml(String(p.moq || 1))} ${escapeHtml(p.unit || 'pcs')}</td>
                    <td>
                        <div style="display: flex; align-items: center; gap: 6px;">
                            <button type="button" class="btn-icon-xs inv-adj-btn" data-id="${p.id}" data-delta="-10" title="Subtract 10">-10</button>
                            <strong style="min-width: 46px; text-align: center; color: var(--text-main);">${qty}</strong>
                            <button type="button" class="btn-icon-xs inv-adj-btn" data-id="${p.id}" data-delta="10" title="Add 10">+10</button>
                        </div>
                    </td>
                    <td>${statusBadge}</td>
                    <td>
                        <button type="button" class="btn-icon delete inv-del-btn" data-id="${p.id}" title="Delete Product"><i class="fa-solid fa-trash"></i></button>
                    </td>
                </tr>
            `;
        }).join('');

        tbody.querySelectorAll('.inv-adj-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = btn.dataset.id;
                const delta = parseInt(btn.dataset.delta, 10);
                const res = await fetch(`/api/products/${id}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ stock_delta: delta })
                });
                if (res.ok) {
                    loadProductsKnowledge();
                    showToast(`Stock adjusted (${delta > 0 ? '+' + delta : delta})`, 'success');
                }
            });
        });

        tbody.querySelectorAll('.inv-del-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                if (!confirm('Remove this product from inventory?')) return;
                const res = await fetch(`/api/products/${btn.dataset.id}`, { method: 'DELETE' });
                if (res.ok) {
                    showToast('Product removed', 'success');
                    loadProductsKnowledge();
                }
            });
        });
    }

    function renderMagicPreviewTable() {
        const wrap = document.getElementById('magic-preview-wrap');
        const tbody = document.getElementById('magic-preview-tbody');
        if (!wrap || !tbody) return;
        if (!magicPreviewItems || magicPreviewItems.length === 0) {
            wrap.style.display = 'none';
            tbody.innerHTML = '';
            return;
        }
        wrap.style.display = 'block';
        tbody.innerHTML = magicPreviewItems.map((item, idx) => `
            <tr data-idx="${idx}">
                <td><input type="text" class="form-input magic-field" data-idx="${idx}" data-key="sku" value="${escapeHtml(item.sku || '')}" placeholder="Auto" style="padding: 4px 8px; font-size: 0.78rem; width: 84px;"></td>
                <td><input type="text" class="form-input magic-field" data-idx="${idx}" data-key="name" value="${escapeHtml(item.name || '')}" style="padding: 4px 8px; font-size: 0.78rem; min-width: 150px;"></td>
                <td><input type="text" class="form-input magic-field" data-idx="${idx}" data-key="category" value="${escapeHtml(item.category || 'General')}" style="padding: 4px 8px; font-size: 0.78rem; width: 95px;"></td>
                <td><input type="text" class="form-input magic-field" data-idx="${idx}" data-key="variant" value="${escapeHtml(item.variant || '')}" style="padding: 4px 8px; font-size: 0.78rem; width: 95px;"></td>
                <td><input type="number" class="form-input magic-field" data-idx="${idx}" data-key="stock_qty" value="${Number(item.stock_qty || 0)}" style="padding: 4px 8px; font-size: 0.78rem; width: 76px;"></td>
                <td><input type="number" class="form-input magic-field" data-idx="${idx}" data-key="unit_price" value="${Number(item.unit_price || 0)}" style="padding: 4px 8px; font-size: 0.78rem; width: 84px;"></td>
                <td><input type="number" class="form-input magic-field" data-idx="${idx}" data-key="moq" value="${Number(item.moq || 1)}" style="padding: 4px 8px; font-size: 0.78rem; width: 68px;"></td>
                <td><button type="button" class="btn-icon-xs magic-remove-row" data-idx="${idx}" title="Remove Row"><i class="fa-solid fa-xmark"></i></button></td>
            </tr>
        `).join('');

        tbody.querySelectorAll('.magic-field').forEach(inp => {
            inp.addEventListener('input', () => {
                const i = parseInt(inp.dataset.idx, 10);
                const k = inp.dataset.key;
                if (!magicPreviewItems[i]) return;
                magicPreviewItems[i][k] = ['stock_qty', 'moq'].includes(k)
                    ? (parseInt(inp.value, 10) || 0)
                    : (k === 'unit_price' ? (parseFloat(inp.value) || 0) : inp.value);
            });
        });

        tbody.querySelectorAll('.magic-remove-row').forEach(btn => {
            btn.addEventListener('click', () => {
                magicPreviewItems.splice(parseInt(btn.dataset.idx, 10), 1);
                renderMagicPreviewTable();
            });
        });
    }

    document.getElementById('inventory-search')?.addEventListener('input', renderInventoryTable);

    document.getElementById('add-manual-product-btn')?.addEventListener('click', () => {
        const f = document.getElementById('manual-product-form');
        if (f) f.style.display = f.style.display === 'none' ? 'block' : 'none';
    });
    document.getElementById('cancel-manual-product-btn')?.addEventListener('click', () => {
        const f = document.getElementById('manual-product-form');
        if (f) f.style.display = 'none';
    });
    document.getElementById('save-manual-product-btn')?.addEventListener('click', async function() {
        const name = document.getElementById('man-prod-name')?.value.trim();
        if (!name) return showToast('Product name is required', 'error');
        this.disabled = true;
        try {
            const payload = {
                sku: document.getElementById('man-prod-sku')?.value.trim() || null,
                name,
                category: document.getElementById('man-prod-cat')?.value.trim() || 'General',
                variant: document.getElementById('man-prod-var')?.value.trim() || null,
                stock_qty: parseInt(document.getElementById('man-prod-qty')?.value, 10) || 0,
                unit_price: parseFloat(document.getElementById('man-prod-price')?.value) || 0,
                moq: parseInt(document.getElementById('man-prod-moq')?.value, 10) || 1
            };
            const res = await fetch('/api/products', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            if (res.ok) {
                ['man-prod-sku', 'man-prod-name', 'man-prod-cat', 'man-prod-var', 'man-prod-qty', 'man-prod-price', 'man-prod-moq'].forEach(id => {
                    const el = document.getElementById(id); if (el) el.value = '';
                });
                document.getElementById('manual-product-form').style.display = 'none';
                showToast('Product saved to inventory!', 'success');
                loadProductsKnowledge();
            } else {
                showToast('Failed to save product', 'error');
            }
        } finally {
            this.disabled = false;
        }
    });

    // Magic Auto-Import: Upload Photo / PDF / CSV
    document.getElementById('magic-upload-trigger-btn')?.addEventListener('click', () => {
        document.getElementById('magic-inv-file-input')?.click();
    });
    document.getElementById('magic-inv-file-input')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const statusEl = document.getElementById('magic-inv-status');
        if (statusEl) statusEl.textContent = `Analyzing "${file.name}" with AI...`;
        const formData = new FormData();
        formData.append('file', file);
        try {
            const res = await fetch('/api/products/magic-import', { method: 'POST', body: formData });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.items && data.items.length > 0) {
                magicPreviewItems = data.items;
                renderMagicPreviewTable();
                if (statusEl) statusEl.textContent = `Extracted ${data.items.length} item(s) from "${file.name}" — review & click Confirm!`;
                showToast(`Extracted ${data.items.length} products automatically!`, 'success');
            } else {
                if (statusEl) statusEl.textContent = `No structured items found in "${file.name}". Try typing/pasting lines below.`;
                showToast('Could not extract items from file', 'error');
            }
        } catch (err) {
            if (statusEl) statusEl.textContent = 'Error analyzing file';
            showToast('Error analyzing uploaded file', 'error');
        } finally {
            e.target.value = '';
        }
    });

    // Magic Auto-Import: Voice Dictation
    document.getElementById('magic-inv-voice-btn')?.addEventListener('click', () => {
        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRecognition) return showToast('Voice input is not supported in this browser.', 'error');
        const recognition = new SpeechRecognition();
        recognition.lang = 'en-IN';
        const statusEl = document.getElementById('magic-inv-status');
        if (statusEl) statusEl.textContent = 'Listening... speak product name, qty, price, MOQ';
        recognition.onresult = (evt) => {
            const spoken = evt.results?.[0]?.[0]?.transcript || '';
            const box = document.getElementById('magic-inv-text');
            if (box && spoken) box.value = (box.value ? box.value + '; ' : '') + spoken;
            if (statusEl) statusEl.textContent = 'Voice captured! Click Auto-Extract.';
        };
        recognition.onerror = () => { if (statusEl) statusEl.textContent = ''; };
        recognition.start();
    });

    // Magic Auto-Import: Extract from Text
    document.getElementById('magic-extract-btn')?.addEventListener('click', async function() {
        const text = (document.getElementById('magic-inv-text')?.value || '').trim();
        if (!text) return showToast('Enter or dictate product text first', 'error');
        const statusEl = document.getElementById('magic-inv-status');
        this.disabled = true;
        if (statusEl) statusEl.textContent = 'Extracting inventory items...';
        try {
            const res = await fetch('/api/products/magic-import-text', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text })
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.items && data.items.length > 0) {
                magicPreviewItems = data.items;
                renderMagicPreviewTable();
                if (statusEl) statusEl.textContent = `Extracted ${data.items.length} item(s) — review & click Confirm!`;
                showToast(`Extracted ${data.items.length} products!`, 'success');
            } else {
                if (statusEl) statusEl.textContent = 'Could not detect product items. Include product name, qty, or price.';
                showToast('No items detected', 'error');
            }
        } finally {
            this.disabled = false;
        }
    });

    document.getElementById('magic-discard-btn')?.addEventListener('click', () => {
        magicPreviewItems = [];
        renderMagicPreviewTable();
        const statusEl = document.getElementById('magic-inv-status');
        if (statusEl) statusEl.textContent = '';
    });

    document.getElementById('magic-confirm-save-btn')?.addEventListener('click', async function() {
        if (!magicPreviewItems || magicPreviewItems.length === 0) return;
        this.disabled = true;
        try {
            const res = await fetch('/api/products/bulk-upsert', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ items: magicPreviewItems, reason: 'Magic Auto-Import' })
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                showToast(`Added/updated ${data.count || magicPreviewItems.length} products in Live Stock!`, 'success');
                magicPreviewItems = [];
                renderMagicPreviewTable();
                const box = document.getElementById('magic-inv-text');
                if (box) box.value = '';
                const statusEl = document.getElementById('magic-inv-status');
                if (statusEl) statusEl.textContent = '';
                loadProductsKnowledge();
            } else {
                showToast('Failed to save extracted items', 'error');
            }
        } finally {
            this.disabled = false;
        }
    });

    async function loadProductsKnowledge() {
        const summaryEl = document.getElementById('products-brain-summary');
        const gridEl = document.getElementById('products-knowledge-grid');
        if (!summaryEl || !gridEl) return;

        try {
            const [invRes, brainRes, kbRes] = await Promise.all([
                fetch('/api/products'),
                fetch('/api/company-brain'),
                fetch('/api/knowledge-base')
            ]);

            if (invRes.ok) {
                const invData = await invRes.json();
                inventoryProductsCache = invData.products || [];
                const st = invData.stats || {};
                const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
                setTxt('inv-stat-skus', st.total_skus ?? 0);
                setTxt('inv-stat-units', (st.total_units ?? 0).toLocaleString());
                setTxt('inv-stat-low', st.low_stock_alerts ?? 0);
                setTxt('inv-stat-value', Number(st.total_value ?? 0).toLocaleString());
                lowStockAlertsCache = inventoryProductsCache
                    .filter(p => (p.stock_qty ?? 0) <= (p.low_stock_threshold ?? 10))
                    .map(p => ({
                        id: p.id, sku: p.sku, name: p.name, stock_qty: p.stock_qty ?? 0,
                        status: (p.stock_qty ?? 0) <= 0 ? 'Out of Stock' : 'Low Stock', unit: p.unit || 'pcs'
                    }));
                renderNotifDropdown();
                renderInventoryTable();
            }

            if (brainRes.ok) {
                const b = await brainRes.json();
                summaryEl.innerHTML = `
                    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px;">
                        <div class="knowledge-chunk-card">
                            <div class="chunk-meta"><span>Minimum Order (MOQ)</span><i class="fa-solid fa-boxes-stacked" style="color:var(--color-primary);"></i></div>
                            <div class="chunk-body">${escapeHtml(b.moq_info || 'Not configured yet. Click Edit Commercial Rules.')}</div>
                        </div>
                        <div class="knowledge-chunk-card">
                            <div class="chunk-meta"><span>Pricing Tiers</span><i class="fa-solid fa-tags" style="color:var(--accent-emerald);"></i></div>
                            <div class="chunk-body">${escapeHtml(b.pricing_tiers || 'Not configured yet.')}</div>
                        </div>
                        <div class="knowledge-chunk-card">
                            <div class="chunk-meta"><span>Shipping &amp; Delivery</span><i class="fa-solid fa-truck-fast" style="color:var(--color-accent);"></i></div>
                            <div class="chunk-body">${escapeHtml(b.shipping_policy || 'Not configured yet.')}</div>
                        </div>
                        <div class="knowledge-chunk-card">
                            <div class="chunk-meta"><span>Payment Terms</span><i class="fa-solid fa-credit-card" style="color:var(--accent-amber);"></i></div>
                            <div class="chunk-body">${escapeHtml(b.payment_terms || 'Not configured yet.')}</div>
                        </div>
                    </div>
                `;
            }

            if (kbRes.ok) {
                const chunks = await kbRes.json();
                if (!chunks || chunks.length === 0) {
                    gridEl.innerHTML = '<div style="color: var(--text-muted); font-size: 0.85rem;">No catalog documents indexed yet. Upload PDF/CSV/TXT catalogs in Settings → AI Settings.</div>';
                } else {
                    gridEl.innerHTML = chunks.map(ch => `
                        <div class="knowledge-chunk-card">
                            <div class="chunk-meta">
                                <span><i class="fa-solid fa-file-lines" style="color:var(--color-primary); margin-right: 4px;"></i>${escapeHtml(ch.source_file || 'Catalog')} (${escapeHtml(ch.category || 'catalog')})</span>
                                <button type="button" class="btn-icon-xs kb-delete-btn" data-id="${ch.id}" title="Remove Chunk"><i class="fa-solid fa-trash"></i></button>
                            </div>
                            <div class="chunk-body">${escapeHtml(ch.content || '')}</div>
                        </div>
                    `).join('');

                    gridEl.querySelectorAll('.kb-delete-btn').forEach(btn => {
                        btn.addEventListener('click', async () => {
                            const id = btn.dataset.id;
                            const delRes = await fetch(`/api/knowledge-base/${id}`, { method: 'DELETE' });
                            if (delRes.ok) {
                                showToast('Knowledge chunk removed', 'success');
                                loadProductsKnowledge();
                            }
                        });
                    });
                }
            }
        } catch (e) {
            console.error('Error loading products knowledge:', e);
        }
    }
    
    if (logoutMenuBtn) logoutMenuBtn.addEventListener('click', async () => {
        try {
            await fetch('/logout', { method: 'POST' });
            window.location.href = '/login.html';
        } catch(e) { console.error('Logout error', e); }
    });

    // Profile Modal
    const profileBtn = document.getElementById('user-profile-btn');
    const profileModal = document.getElementById('profile-modal');
    const profileCloseBtn = document.getElementById('profile-modal-close');
    
    if (profileBtn) profileBtn.addEventListener('click', () => {
        if (currentAdmin) {
            document.getElementById('profile-name').value = currentAdmin.name || '';
            document.getElementById('profile-email').value = currentAdmin.email || '';
            document.getElementById('profile-phone').value = currentAdmin.phone || '';
            document.getElementById('profile-company').value = currentAdmin.company_name || '';
            document.getElementById('profile-address').value = currentAdmin.business_address || '';
            document.getElementById('profile-password').value = '';
        }
        profileModal.style.display = 'flex';
    });
    
    if (profileCloseBtn) profileCloseBtn.addEventListener('click', () => profileModal.style.display = 'none');
    if (profileModal) profileModal.addEventListener('click', (e) => { if (e.target === profileModal) profileModal.style.display = 'none'; });
    
    // Handle profile photo upload preview
    let uploadedProfilePhotoBase64 = null;
    const uploadPhotoInput = document.getElementById('upload-profile-photo');
    if (uploadPhotoInput) {
        uploadPhotoInput.addEventListener('change', function(e) {
            const file = e.target.files[0];
            if (file) {
                const reader = new FileReader();
                reader.onload = function(event) {
                    uploadedProfilePhotoBase64 = event.target.result;
                    document.getElementById('profile-modal-avatar-initial').style.display = 'none';
                    const img = document.getElementById('profile-modal-avatar-img');
                    img.src = uploadedProfilePhotoBase64;
                    img.style.display = 'block';
                };
                reader.readAsDataURL(file);
            }
        });
    }

    // Save Profile
    const saveProfileBtn = document.getElementById('save-profile-btn');
    if (saveProfileBtn) saveProfileBtn.addEventListener('click', async () => {
        const updateData = {
            name: document.getElementById('profile-name').value,
            email: document.getElementById('profile-email').value,
            phone: document.getElementById('profile-phone').value,
            company_name: document.getElementById('profile-company').value,
            business_address: document.getElementById('profile-address').value
        };
        
        const pwd = document.getElementById('profile-password').value;
        if (pwd) {
            updateData.password = pwd;
        }
        
        if (uploadedProfilePhotoBase64) {
            updateData.profile_photo = uploadedProfilePhotoBase64;
        }
        
        saveProfileBtn.disabled = true;
        saveProfileBtn.textContent = 'Saving...';
        
        try {
            const res = await fetch('/admin/profile', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(updateData)
            });
            if (res.ok) {
                currentAdmin = await res.json();
                document.getElementById('navbar-username').textContent = currentAdmin.name;
                const fallbackAvatar = makeAvatarFallbackUrl(currentAdmin.name);
                document.getElementById('navbar-avatar').src = currentAdmin.profile_photo || fallbackAvatar;
                if (currentAdmin.profile_photo) {
                    document.getElementById('profile-modal-avatar-initial').style.display = 'none';
                    const modalImg = document.getElementById('profile-modal-avatar-img');
                    if (modalImg) {
                        modalImg.src = currentAdmin.profile_photo;
                        modalImg.style.display = 'block';
                    }
                } else {
                    document.getElementById('profile-modal-avatar-initial').style.display = 'block';
                    document.getElementById('profile-modal-avatar-initial').textContent = (currentAdmin.name || 'A').charAt(0).toUpperCase();
                }
                
                profileModal.style.display = 'none';
                showToast('Profile updated successfully', 'success');
            } else {
                const err = await res.json().catch(() => ({}));
                showToast(err.detail || 'Failed to update profile', 'error');
            }
        } catch(e) {
            showToast('Error updating profile', 'error');
        } finally {
            saveProfileBtn.disabled = false;
            saveProfileBtn.textContent = 'Save Profile';
        }
    });

    // Settings Tabs logic
    const tabs = document.querySelectorAll('.settings-tab');
    const contents = document.querySelectorAll('.settings-content');
    
    tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            tabs.forEach(t => t.classList.remove('active'));
            contents.forEach(c => c.classList.remove('active'));
            
            tab.classList.add('active');
            const target = tab.getAttribute('data-target');
            document.getElementById(target)?.classList.add('active');
            
            if (target === 'settings-team') {
                loadTeamMembers();
            }
        });
    });

    // Fetch and Populate Settings
    async function loadSettings() {
        try {
            const res = await fetch('/settings');
            if (res.ok) {
                currentSettings = await res.json();
                
                const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v ?? ''; };
                const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = !!v; };

                // General
                setVal('setting-company', currentSettings.company_name || currentAdmin?.company_name || '');
                setVal('setting-business', currentSettings.business_name || '');
                setVal('setting-business-description', currentSettings.business_description || '');
                setVal('setting-business-address', currentSettings.business_address || '');
                setVal('setting-business-phone', currentSettings.business_phone || '');
                setVal('setting-business-email', currentSettings.business_email || '');
                setVal('setting-website-url', currentSettings.website_url || '');
                setVal('setting-social-media', currentSettings.social_media_links || '');
                setVal('setting-working-hours', currentSettings.working_hours || '');

                if (currentSettings.business_logo) {
                    const img = document.getElementById('business-logo-img');
                    const icon = document.getElementById('business-logo-icon');
                    if (img) {
                        img.src = currentSettings.business_logo;
                        img.style.display = 'block';
                        if (icon) icon.style.display = 'none';
                    }
                }
                
                setVal('setting-timezone', currentSettings.timezone || 'UTC');
                setVal('setting-language', currentSettings.language || 'English');
                setVal('setting-currency', currentSettings.currency || 'USD');
                
                // AI
                setChk('setting-ai-enabled', currentSettings.ai_enabled);
                setChk('setting-ai-auto-send', currentSettings.ai_auto_send);
                setVal('setting-ai-greeting', currentSettings.greeting_message || '');
                setVal('setting-ai-delay', currentSettings.ai_reply_delay || 1);
                setVal('setting-ai-max-followups', currentSettings.max_followups || 3);
                setVal('setting-ai-knowledge-base', currentSettings.ai_knowledge_base || '');
                
                // Notifications
                setChk('setting-notify-desktop', currentSettings.desktop_notifications);
                setChk('setting-notify-email', currentSettings.email_notifications);
                setChk('setting-notify-sound', currentSettings.sound_notifications);
                setChk('setting-notify-alerts', currentSettings.unread_alerts);

                // Appearance sync
                const primaryColor = currentSettings.primary_color || localStorage.getItem('ai-sales-os-primary-color') || '#4f46e5';
                applyPrimaryColor(primaryColor);
                const customPicker = document.getElementById('custom-color-picker');
                if (customPicker) customPicker.value = primaryColor;
                document.querySelectorAll('.color-swatch').forEach(s => {
                    s.classList.toggle('active', (s.getAttribute('data-color') || '').toLowerCase() === primaryColor.toLowerCase());
                });

                const fs = currentSettings.font_size || localStorage.getItem('ai-sales-os-font-size') || 'medium';
                document.documentElement.setAttribute('data-font-size', fs);
                localStorage.setItem('ai-sales-os-font-size', fs);
                document.querySelectorAll('input[name="font_size"]').forEach(r => {
                    r.checked = (r.value === fs);
                });

                // Integrations
                setVal('setting-gmail-address', currentSettings.gmail_address || '');
                setVal('setting-gmail-app-password', currentSettings.gmail_address ? '********' : '');
                setVal('setting-whatsapp-phone-id', currentSettings.whatsapp_phone_number_id || '');
                setVal('setting-whatsapp-api-key', currentSettings.whatsapp_phone_number_id ? '********' : '');
                setVal('setting-whatsapp-verify-token', currentSettings.whatsapp_verify_token || '');
                setVal('setting-owner-whatsapp-phone', currentSettings.owner_whatsapp_phone || '');
                setVal('setting-instagram-account-id', currentSettings.instagram_account_id || '');
                setVal('setting-instagram-access-token', currentSettings.instagram_account_id ? '********' : '');
                setVal('setting-instagram-verify-token', currentSettings.instagram_verify_token || '');
                // Load Company Brain Rules
                fetchCompanyBrain();
            }
        } catch(e) { console.error('Error loading settings', e); }
    }
    
    // Save Generic Settings Wrapper
    async function saveSettings(updateData, btnEl) {
        btnEl.disabled = true;
        const originalText = btnEl.textContent;
        btnEl.textContent = 'Saving...';
        
        try {
            const res = await fetch('/settings', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(updateData)
            });
            if (res.ok) {
                currentSettings = await res.json();
                showToast('Settings saved successfully', 'success');
            } else {
                showToast('Failed to save settings', 'error');
            }
        } catch(e) {
            showToast('Error saving settings', 'error');
        } finally {
            btnEl.disabled = false;
            btnEl.textContent = originalText;
        }
    }

    // Business Logo Upload Handler
    let uploadedBusinessLogoBase64 = null;
    const uploadLogoInput = document.getElementById('upload-business-logo');
    if (uploadLogoInput) {
        uploadLogoInput.addEventListener('change', function(e) {
            const file = e.target.files[0];
            if (file) {
                const reader = new FileReader();
                reader.onload = function(event) {
                    uploadedBusinessLogoBase64 = event.target.result;
                    const icon = document.getElementById('business-logo-icon');
                    if (icon) icon.style.display = 'none';
                    const img = document.getElementById('business-logo-img');
                    if (img) {
                        img.src = uploadedBusinessLogoBase64;
                        img.style.display = 'block';
                    }
                };
                reader.readAsDataURL(file);
            }
        });
    }

    // Save General Settings
    document.getElementById('save-settings-general')?.addEventListener('click', function() {
        const updateData = {
            company_name: document.getElementById('setting-company').value,
            business_name: document.getElementById('setting-business').value,
            business_description: document.getElementById('setting-business-description').value,
            business_address: document.getElementById('setting-business-address').value,
            business_phone: document.getElementById('setting-business-phone').value,
            business_email: document.getElementById('setting-business-email').value,
            website_url: document.getElementById('setting-website-url').value,
            social_media_links: document.getElementById('setting-social-media').value,
            working_hours: document.getElementById('setting-working-hours').value,
            timezone: document.getElementById('setting-timezone').value,
            language: document.getElementById('setting-language').value,
            currency: document.getElementById('setting-currency').value
        };
        
        if (uploadedBusinessLogoBase64) {
            updateData.business_logo = uploadedBusinessLogoBase64;
        }

        const btn = this;
        saveSettings(updateData, btn).then(() => {
            if (currentSettings) {
                updateGlobalBranding(currentSettings.company_name, currentSettings.business_logo);
            }
        });
    });

    // Save AI Settings
    document.getElementById('save-settings-ai')?.addEventListener('click', function() {
        const aiEnabled = document.getElementById('setting-ai-enabled').checked;
        saveSettings({
            ai_enabled: aiEnabled,
            ai_auto_send: document.getElementById('setting-ai-auto-send').checked,
            greeting_message: document.getElementById('setting-ai-greeting').value,
            ai_reply_delay: parseInt(document.getElementById('setting-ai-delay').value) || 1,
            max_followups: parseInt(document.getElementById('setting-ai-max-followups').value) || 3
        }, this).then(() => {
            if (aiStatusLabel) aiStatusLabel.textContent = aiEnabled ? 'AI Agent: Active' : 'AI Agent: Paused';
            if (aiStatusIndicator) aiStatusIndicator.classList.toggle('active', aiEnabled);
        });
    });

    // Save Knowledge Base (guarded if textarea present)
    document.getElementById('save-settings-knowledge-base')?.addEventListener('click', function() {
        const kbInput = document.getElementById('setting-ai-knowledge-base');
        if (!kbInput) return;
        saveSettings({ ai_knowledge_base: kbInput.value }, this);
    });

    // Save Notifications
    document.getElementById('save-settings-notifications')?.addEventListener('click', function() {
        saveSettings({
            desktop_notifications: document.getElementById('setting-notify-desktop').checked,
            email_notifications: document.getElementById('setting-notify-email').checked,
            sound_notifications: document.getElementById('setting-notify-sound').checked,
            unread_alerts: document.getElementById('setting-notify-alerts').checked
        }, this);
    });

    // Security Settings
    document.getElementById('save-settings-security')?.addEventListener('click', async function() {
        const username = document.getElementById('setting-security-username').value;
        const password = document.getElementById('setting-security-password').value;
        const confirmPw = document.getElementById('setting-security-password-confirm').value;
        
        if (password && password !== confirmPw) {
            showToast('Passwords do not match', 'error');
            return;
        }
        
        const updateData = {};
        if (username) updateData.username = username;
        if (password) updateData.password = password;
        
        if (Object.keys(updateData).length === 0) return;
        
        this.disabled = true;
        this.textContent = 'Updating...';
        
        try {
            const res = await fetch('/admin/profile', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(updateData)
            });
            if (res.ok) {
                showToast('Credentials updated successfully', 'success');
                document.getElementById('setting-security-username').value = '';
                document.getElementById('setting-security-password').value = '';
                document.getElementById('setting-security-password-confirm').value = '';
                currentAdmin = await res.json();
            } else {
                const err = await res.json().catch(() => ({}));
                showToast(err.detail || 'Failed to update credentials', 'error');
            }
        } catch(e) {
            showToast('Error updating credentials', 'error');
        } finally {
            this.disabled = false;
            this.textContent = 'Update Credentials';
        }
    });

    // Logout All Devices
    document.getElementById('logout-all-devices')?.addEventListener('click', async () => {
        if (!confirm('Log out from all active devices/sessions?')) return;
        try {
            const res = await fetch('/admin/logout-all', { method: 'POST' });
            if (res.ok) {
                showToast('All sessions invalidated. Redirecting...', 'success');
                setTimeout(() => { window.location.href = '/login.html'; }, 800);
            } else {
                showToast('Failed to log out all sessions', 'error');
            }
        } catch (e) {
            showToast('Error logging out all devices', 'error');
        }
    });

    // Appearance / Color Picker Logic
    const colorSwatches = document.querySelectorAll('.color-swatch');
    const customColorPicker = document.getElementById('custom-color-picker');
    
    colorSwatches.forEach(swatch => {
        swatch.addEventListener('click', () => {
            colorSwatches.forEach(s => s.classList.remove('active'));
            swatch.classList.add('active');
            const color = swatch.getAttribute('data-color');
            applyPrimaryColor(color);
            if (customColorPicker) customColorPicker.value = color;
        });
    });
    
    if (customColorPicker) customColorPicker.addEventListener('input', (e) => {
        colorSwatches.forEach(s => s.classList.remove('active'));
        applyPrimaryColor(e.target.value);
    });

    // Font Size Radio Logic
    const savedFontSize = localStorage.getItem('ai-sales-os-font-size') || 'medium';
    document.documentElement.setAttribute('data-font-size', savedFontSize);
    document.querySelectorAll('input[name="font_size"]').forEach(radio => {
        radio.checked = (radio.value === savedFontSize);
        radio.addEventListener('change', (e) => {
            const fs = e.target.value;
            document.documentElement.setAttribute('data-font-size', fs);
            localStorage.setItem('ai-sales-os-font-size', fs);
        });
    });

    // ── Theme / Dark Mode Toggle ──────────────────────────────
    const themeCards = document.querySelectorAll('.theme-card');
    
    function applyTheme(theme) {
        if (theme === 'system') {
            const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
            document.documentElement.setAttribute('data-theme', prefersDark ? 'dark' : 'light');
        } else {
            document.documentElement.setAttribute('data-theme', theme);
        }
        
        themeCards.forEach(card => {
            card.classList.toggle('active', card.getAttribute('data-theme') === theme);
        });
        
        localStorage.setItem('ai-sales-os-theme', theme);
    }
    
    const savedTheme = localStorage.getItem('ai-sales-os-theme') || 'light';
    applyTheme(savedTheme);
    
    themeCards.forEach(card => {
        card.addEventListener('click', () => {
            const theme = card.getAttribute('data-theme');
            applyTheme(theme);
            showToast(`Theme changed to ${theme.charAt(0).toUpperCase() + theme.slice(1)}`);
        });
    });
    
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        if (localStorage.getItem('ai-sales-os-theme') === 'system') {
            applyTheme('system');
        }
    });

    document.getElementById('save-settings-appearance')?.addEventListener('click', function() {
        const color = (document.documentElement.style.getPropertyValue('--color-primary') || '#4f46e5').trim();
        const theme = localStorage.getItem('ai-sales-os-theme') || 'light';
        const fontSize = localStorage.getItem('ai-sales-os-font-size') || 'medium';
        saveSettings({ primary_color: color, theme, font_size: fontSize }, this);
    });

    // Integrations - Email
    document.getElementById('save-settings-integrations-email')?.addEventListener('click', function() {
        const gmail = document.getElementById('setting-gmail-address').value.trim();
        const appPw = document.getElementById('setting-gmail-app-password').value.trim();
        if (!gmail || !appPw) {
            showToast('Please fill in both Gmail address and App Password.', 'error');
            return;
        }
        const payload = { gmail_address: gmail };
        if (appPw !== '********') {
            payload.gmail_app_password = appPw;
        }
        saveSettings(payload, this);
    });

    // Integrations - Shared Copy & Connection Test Helpers
    function setupWebhookHelper(inputId, btnId, path) {
        const inputEl = document.getElementById(inputId);
        if (inputEl) inputEl.value = `${window.location.origin}${path}`;
        document.getElementById(btnId)?.addEventListener('click', async () => {
            const url = inputEl?.value || '';
            if (!url) return;
            try {
                await navigator.clipboard.writeText(url);
                showToast('Webhook URL copied to clipboard!', 'success');
            } catch (e) {
                inputEl?.select();
                showToast('Select and copy the Webhook URL', 'info');
            }
        });
    }

    function setupConnectionTest(btnId, statusId, endpoint, formatSuccess, label) {
        document.getElementById(btnId)?.addEventListener('click', async function() {
            const statusEl = document.getElementById(statusId);
            this.disabled = true;
            const origHtml = this.innerHTML;
            this.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Testing...';
            if (statusEl) { statusEl.textContent = ''; statusEl.style.color = 'var(--text-muted)'; }
            try {
                const res = await fetch(endpoint, { method: 'POST' });
                const data = await res.json().catch(() => ({}));
                if (res.ok && data.status === 'connected') {
                    const msg = formatSuccess(data);
                    if (statusEl) { statusEl.textContent = msg; statusEl.style.color = '#10b981'; }
                    showToast(msg, 'success');
                } else {
                    const errMsg = data.detail || `${label} connection test failed`;
                    if (statusEl) { statusEl.textContent = errMsg; statusEl.style.color = '#ef4444'; }
                    showToast(errMsg, 'error');
                }
            } catch (e) {
                if (statusEl) { statusEl.textContent = 'Network error'; statusEl.style.color = '#ef4444'; }
                showToast(`Error testing ${label} connection`, 'error');
            } finally {
                this.disabled = false;
                this.innerHTML = origHtml;
            }
        });
    }

    // Integrations - WhatsApp
    setupWebhookHelper('wa-webhook-url-input', 'copy-wa-webhook-btn', '/integrations/whatsapp/webhook');
    setupConnectionTest(
        'test-wa-connection-btn',
        'wa-connection-status',
        '/integrations/whatsapp/test',
        (d) => `Connected: ${d.verified_name} (${d.display_phone_number})`,
        'WhatsApp'
    );

    document.getElementById('save-settings-integrations-wa')?.addEventListener('click', function() {
        const phoneId = document.getElementById('setting-whatsapp-phone-id').value.trim();
        const apiKey = document.getElementById('setting-whatsapp-api-key').value.trim();
        const verifyToken = document.getElementById('setting-whatsapp-verify-token').value.trim();
        const ownerPhone = document.getElementById('setting-owner-whatsapp-phone')?.value.trim() || '';
        if (!phoneId || !apiKey) {
            showToast('Please fill in Phone Number ID and API Key.', 'error');
            return;
        }
        const payload = {
            whatsapp_phone_number_id: phoneId,
            whatsapp_verify_token: verifyToken,
            owner_whatsapp_phone: ownerPhone
        };
        if (apiKey !== '********') {
            payload.whatsapp_api_key = apiKey;
        }
        saveSettings(payload, this);
    });

    // Integrations - Instagram
    setupWebhookHelper('ig-webhook-url-input', 'copy-ig-webhook-btn', '/integrations/instagram/webhook');
    setupConnectionTest(
        'test-ig-connection-btn',
        'ig-connection-status',
        '/integrations/instagram/test',
        (d) => `Connected: @${d.username} (${d.account_id})`,
        'Instagram'
    );

    document.getElementById('save-settings-integrations-ig')?.addEventListener('click', function() {
        const accountId = document.getElementById('setting-instagram-account-id').value.trim();
        const accessToken = document.getElementById('setting-instagram-access-token').value.trim();
        const verifyToken = document.getElementById('setting-instagram-verify-token').value.trim();
        if (!accountId || !accessToken) {
            showToast('Please fill in Instagram Account ID and Access Token.', 'error');
            return;
        }
        const payload = { instagram_account_id: accountId, instagram_verify_token: verifyToken };
        if (accessToken !== '********') {
            payload.instagram_access_token = accessToken;
        }
        saveSettings(payload, this);
    });

    // Team Members
    const teamModal = document.getElementById('team-modal');
    const teamCloseBtn = document.getElementById('team-modal-close');
    const btnAddTeamMember = document.getElementById('btn-add-team-member');
    const saveTeamBtn = document.getElementById('save-team-btn');
    
    if (teamCloseBtn) teamCloseBtn.addEventListener('click', () => teamModal.style.display = 'none');
    if (teamModal) teamModal.addEventListener('click', (e) => { if (e.target === teamModal) teamModal.style.display = 'none'; });
    const followupModalEl = document.getElementById('followup-modal');
    if (followupModalEl) followupModalEl.addEventListener('click', (e) => { if (e.target === followupModalEl) followupModalEl.style.display = 'none'; });
    
    if (btnAddTeamMember) btnAddTeamMember.addEventListener('click', () => {
        document.getElementById('team-member-id').value = '';
        document.getElementById('team-name').value = '';
        document.getElementById('team-email').value = '';
        document.getElementById('team-phone').value = '';
        document.getElementById('team-role').value = 'Sales Executive';
        document.getElementById('team-status').value = 'Active';
        document.getElementById('team-modal-title').textContent = 'Add Team Member';
        teamModal.style.display = 'flex';
    });

    async function loadTeamMembers() {
        try {
            const res = await fetch('/team-members');
            if (res.ok) {
                const members = await res.json();
                renderTeamMembers(members);
                loadAssignedRepOptions();
            }
        } catch(e) { console.error('Error loading team', e); }
    }

    function renderTeamMembers(members) {
        const tbody = document.getElementById('team-members-tbody');
        tbody.innerHTML = '';
        
        if (members.length === 0) {
            tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; padding: 20px; color: var(--text-muted);">No team members found.</td></tr>';
            return;
        }
        
        members.forEach(m => {
            const tr = document.createElement('tr');
            
            let badgeClass = 'role-sales';
            if (m.role === 'Admin') badgeClass = 'role-admin';
            if (m.role === 'Manager') badgeClass = 'role-manager';
            
            let statusClass = m.status === 'Active' ? 'status-active' : 'status-inactive';
            
            tr.innerHTML = `
                <td><div style="font-weight: 500; color: var(--text-main);">${escapeHtml(m.name)}</div></td>
                <td>${escapeHtml(m.email)}</td>
                <td><span class="team-role-badge ${badgeClass}">${escapeHtml(m.role)}</span></td>
                <td><span class="status-dot ${statusClass}"></span>${escapeHtml(m.status)}</td>
                <td>
                    <div class="team-actions">
                        <button class="btn-icon edit-member" data-id="${m.id}" title="Edit"><i class="fa-solid fa-pen"></i></button>
                        <button class="btn-icon delete delete-member" data-id="${m.id}" title="Delete"><i class="fa-solid fa-trash"></i></button>
                    </div>
                </td>
            `;
            tbody.appendChild(tr);
        });
        
        document.querySelectorAll('.edit-member').forEach(btn => {
            btn.addEventListener('click', () => editTeamMember(btn.getAttribute('data-id'), members));
        });
        
        document.querySelectorAll('.delete-member').forEach(btn => {
            btn.addEventListener('click', () => deleteTeamMember(btn.getAttribute('data-id')));
        });
    }

    function editTeamMember(id, members) {
        const m = members.find(member => member.id == id);
        if (m) {
            document.getElementById('team-member-id').value = m.id;
            document.getElementById('team-name').value = m.name;
            document.getElementById('team-email').value = m.email;
            document.getElementById('team-phone').value = m.phone || '';
            document.getElementById('team-role').value = m.role;
            document.getElementById('team-status').value = m.status;
            document.getElementById('team-modal-title').textContent = 'Edit Team Member';
            teamModal.style.display = 'flex';
        }
    }
    
    async function deleteTeamMember(id) {
        if (!confirm('Are you sure you want to delete this team member?')) return;
        
        try {
            const res = await fetch(`/team-members/${id}`, { method: 'DELETE' });
            if (res.ok) {
                showToast('Team member deleted', 'success');
                loadTeamMembers();
            }
        } catch(e) {
            showToast('Error deleting member', 'error');
        }
    }

    if (saveTeamBtn) saveTeamBtn.addEventListener('click', async () => {
        const id = document.getElementById('team-member-id').value;
        const data = {
            name: document.getElementById('team-name').value,
            email: document.getElementById('team-email').value,
            phone: document.getElementById('team-phone').value,
            role: document.getElementById('team-role').value,
            status: document.getElementById('team-status').value
        };
        
        saveTeamBtn.disabled = true;
        saveTeamBtn.textContent = 'Saving...';
        
        try {
            let res;
            if (id) {
                // Update
                res = await fetch(`/team-members/${id}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(data)
                });
            } else {
                // Create
                res = await fetch('/team-members', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(data)
                });
            }
            
            if (res.ok) {
                showToast(`Team member ${id ? 'updated' : 'added'} successfully`, 'success');
                teamModal.style.display = 'none';
                loadTeamMembers();
            } else {
                showToast('Failed to save team member', 'error');
            }
        } catch(e) {
            showToast('Error saving member', 'error');
        } finally {
            saveTeamBtn.disabled = false;
            saveTeamBtn.textContent = 'Save Member';
        }
    });

});

// ==========================================
// ANALYTICS PAGE LOGIC
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
    const analyticsMenuBtn = document.getElementById('menu-analytics');
    const analyticsPage = document.getElementById('analytics-page');
    const analyticsBackBtn = document.getElementById('analytics-back-btn');
    const analyticsRefreshBtn = document.getElementById('analytics-refresh-btn');
    const dashboardGrid = document.querySelector('.dashboard-grid');
    const settingsPage = document.getElementById('settings-page');
    const pageTitle = document.getElementById('page-title');

    if (analyticsMenuBtn) analyticsMenuBtn.addEventListener('click', (e) => { 
        e.preventDefault(); 
        if(typeof window.switchView === 'function') window.switchView('analytics'); 
        loadAnalytics(); 
    });
    if (analyticsBackBtn) analyticsBackBtn.addEventListener('click', (e) => { 
        e.preventDefault(); 
        if(typeof window.switchView === 'function') window.switchView('inbox'); 
    });
    if (analyticsRefreshBtn) analyticsRefreshBtn.addEventListener('click', loadAnalytics);

    async function loadAnalytics() {
        try {
            const res = await fetch('/api/analytics');
            if (!res.ok) return;
            const data = await res.json();
            renderAnalytics(data);
        } catch(e) { console.error('Analytics load error:', e); }
    }

    function renderAnalytics(data) {
        const s = data.summary;
        document.getElementById('kpi-total-customers').textContent = s.total_customers;
        document.getElementById('kpi-total-pipeline').textContent = '$' + s.total_pipeline.toLocaleString();
        document.getElementById('kpi-total-messages').textContent = s.total_messages;
        document.getElementById('kpi-avg-score').textContent = s.avg_lead_score;
        renderDonut('chart-lead-distribution', [
            { label: 'Hot Leads', value: data.lead_distribution.hot, color: '#ef4444' },
            { label: 'Warm Leads', value: data.lead_distribution.warm, color: '#f59e0b' },
            { label: 'Cold Leads', value: data.lead_distribution.cold, color: '#6366f1' }
        ]);
        renderDonut('chart-ai-vs-human', [
            { label: 'AI Managed', value: data.conversation_management.ai_managed, color: '#10b981' },
            { label: 'Human Managed', value: data.conversation_management.human_managed, color: '#3b82f6' }
        ]);
        renderDonut('chart-message-breakdown', [
            { label: 'Customer', value: data.message_breakdown.customer, color: '#6366f1' },
            { label: 'AI Replies', value: data.message_breakdown.ai, color: '#10b981' },
            { label: 'Human Replies', value: data.message_breakdown.human, color: '#f59e0b' }
        ]);
        renderFunnel('chart-funnel', data.funnel);
        renderPipeline('pipeline-cards', s);
        renderTopCustomers('chart-top-customers', data.top_customers);
        renderProducts('chart-products', data.products);
    }

    function renderDonut(containerId, items) {
        const container = document.getElementById(containerId);
        const total = items.reduce((a, b) => a + b.value, 0);
        if (total === 0) { container.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:200px;color:var(--text-muted);">No data</div>'; return; }
        const radius = 52;
        const circumference = 2 * Math.PI * radius;
        let offset = 0;
        let circles = '';
        items.forEach(item => {
            const pct = item.value / total;
            const dashLength = pct * circumference;
            circles += `<circle cx="70" cy="70" r="${radius}" fill="none" stroke="${item.color}" stroke-width="16" stroke-dasharray="${dashLength} ${circumference - dashLength}" stroke-dashoffset="${-offset}" style="transition: all 0.8s ease;"/>`;
            offset += dashLength;
        });
        const legendItems = items.map(item => {
            const pct = total > 0 ? Math.round(item.value / total * 100) : 0;
            return `<div class="legend-item"><span class="legend-dot" style="background:${item.color};"></span><span>${item.label}</span><span class="legend-value">${item.value} (${pct}%)</span></div>`;
        }).join('');
        container.innerHTML = `<div class="donut-chart"><svg class="donut-svg" viewBox="0 0 140 140"><circle cx="70" cy="70" r="${radius}" fill="none" stroke="var(--border-color)" stroke-width="16"/>${circles}<text x="70" y="66" text-anchor="middle" font-size="22" font-weight="800" fill="var(--text-main)">${total}</text><text x="70" y="82" text-anchor="middle" font-size="10" fill="var(--text-muted)">Total</text></svg><div class="donut-legend">${legendItems}</div></div>`;
    }

    function renderFunnel(containerId, funnelData) {
        const container = document.getElementById(containerId);
        if (!funnelData || funnelData.length === 0) {
            container.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:200px;color:var(--text-muted);">No data</div>';
            return;
        }
        const maxVal = Math.max(...funnelData.map(f => f.count), 1);
        const colors = ['#4f46e5', '#6366f1', '#0ea5e9', '#06b6d4', '#14b8a6', '#10b981', '#34d399', '#6ee7b7'];
        const bars = funnelData.map((item, i) => {
            const pct = (item.count / maxVal) * 100;
            return `<div class="funnel-row"><span class="funnel-label">${escapeHtml(item.stage)}</span><div class="funnel-bar-container"><div class="funnel-bar" style="width: ${Math.max(pct, 3)}%; background: ${colors[i % colors.length]};"><span class="funnel-count">${item.count}</span></div></div></div>`;
        }).join('');
        container.innerHTML = `<div class="funnel-bars">${bars}</div>`;
    }

    function renderPipeline(containerId, summary) {
        document.getElementById(containerId).innerHTML = `
            <div class="pipeline-card" style="background: rgba(239,68,68,0.08); color: #ef4444;"><span class="pipeline-label">🔥 Hot Pipeline</span><span class="pipeline-value">$${summary.hot_pipeline.toLocaleString()}</span></div>
            <div class="pipeline-card" style="background: rgba(245,158,11,0.08); color: #f59e0b;"><span class="pipeline-label">🌤 Warm Pipeline</span><span class="pipeline-value">$${summary.warm_pipeline.toLocaleString()}</span></div>
            <div class="pipeline-card" style="background: rgba(99,102,241,0.08); color: #6366f1;"><span class="pipeline-label">💰 Total Pipeline</span><span class="pipeline-value">$${summary.total_pipeline.toLocaleString()}</span></div>`;
    }

    function renderTopCustomers(containerId, customers) {
        const container = document.getElementById(containerId);
        if (!customers || customers.length === 0) { container.innerHTML = '<div style="padding:20px;text-align:center;color:var(--text-muted);">No data</div>'; return; }
        const rows = customers.map(c => {
            const statusColor = c.status === 'Hot' ? '#ef4444' : c.status === 'Warm' ? '#f59e0b' : '#6366f1';
            const statusBg = c.status === 'Hot' ? 'rgba(239,68,68,0.1)' : c.status === 'Warm' ? 'rgba(245,158,11,0.1)' : 'rgba(99,102,241,0.1)';
            return `<tr><td style="font-weight:600;">${escapeHtml(c.name)}</td><td>${escapeHtml(c.company)}</td><td style="font-weight:700;">$${Number(c.budget || 0).toLocaleString()}</td><td><span style="padding:4px 10px;border-radius:20px;font-size:11px;font-weight:600;background:${statusBg};color:${statusColor};">${escapeHtml(c.status)}</span></td><td style="font-weight:600;">${escapeHtml(String(c.score ?? 0))}/100</td></tr>`;
        }).join('');
        container.innerHTML = `<table class="top-customers-table"><thead><tr><th>Name</th><th>Company</th><th>Budget</th><th>Status</th><th>Score</th></tr></thead><tbody>${rows}</tbody></table>`;
    }

    function renderProducts(containerId, products) {
        const container = document.getElementById(containerId);
        const entries = Object.entries(products);
        if (entries.length === 0) { container.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:200px;color:var(--text-muted);">No data</div>'; return; }
        const maxVal = Math.max(...entries.map(e => e[1]), 1);
        const colors = ['#4f46e5', '#06b6d4', '#10b981', '#f59e0b', '#ef4444', '#6366f1', '#0ea5e9'];
        const bars = entries.map((entry, i) => `<div class="product-bar-row"><div class="product-bar-label"><span>${escapeHtml(entry[0])}</span><span style="font-weight:700;">${entry[1]}</span></div><div class="product-bar-track"><div class="product-bar-fill" style="width: ${(entry[1]/maxVal)*100}%; background: ${colors[i%colors.length]};"></div></div></div>`).join('');
        container.innerHTML = `<div class="product-bars">${bars}</div>`;
    }
});

// ==========================================
// AI COPILOT LOGIC
// ==========================================
window.openCopilotPanel = function() {
    if (typeof fetchCopilotSuggestion === 'function') {
        fetchCopilotSuggestion();
    }
};

// ==========================================
// TASK MANAGER PAGE LOGIC
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
    const workflowMenuBtn = document.getElementById('menu-workflows');
    const workflowsBackBtn = document.getElementById('workflows-back-btn');
    const addTaskBtn = document.getElementById('add-task-btn');
    const taskModal = document.getElementById('task-modal');
    const taskModalClose = document.getElementById('task-modal-close');
    const taskSaveBtn = document.getElementById('task-save-btn');
    const taskListContainer = document.getElementById('task-list-container');

    const STORAGE_KEY = 'ai-sale-os-tasks';
    let editingTaskId = null;
    let currentTaskFilter = 'all';
    let backendTasksCache = [];

    function loadLocalTasks() {
        try {
            return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
        } catch (e) {
            return [];
        }
    }
    function saveLocalTasks(tasks) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
    }

    function normalizeTaskStatus(rawStatus) {
        const s = (rawStatus || 'pending').toLowerCase();
        if (s === 'completed' || s === 'done') return 'done';
        if (s === 'in-progress' || s === 'in_progress') return 'in-progress';
        return 'pending';
    }

    function normalizeTaskPriority(rawType) {
        const v = (rawType || '').toLowerCase();
        if (PRIORITY_CONFIG[v]) return v;
        if (v.includes('followup') || v.includes('task')) return 'high';
        return 'medium';
    }

    async function fetchWorkflowTasks() {
        try {
            const res = await fetch('/api/workflow-tasks');
            if (res.ok) {
                const raw = await res.json();
                backendTasksCache = raw.map(t => {
                    const isAiGenerated = (t.notes || '').includes('Auto-generated') || (t.notes || '').includes('Autonomous AI') || !!t.customer_id;
                    return {
                        id: `db-task-${t.id}`,
                        backendId: t.id,
                        customerId: t.customer_id || 0,
                        isBackend: true,
                        title: t.title || 'Follow-up Task',
                        description: [t.customer_name && t.customer_name !== 'General' ? `Lead: ${t.customer_name}` : '', t.notes || ''].filter(Boolean).join(' • '),
                        rawNotes: t.notes || '',
                        status: normalizeTaskStatus(t.status),
                        priority: normalizeTaskPriority(t.action_type),
                        due: t.due_date || null,
                        tags: [isAiGenerated ? 'AI Workflow' : 'Task'],
                        reminder: false,
                        createdAt: t.created_at
                    };
                });
            }
        } catch (e) {
            console.error('Error loading workflow tasks:', e);
        }
    }

    function getAllTasks() {
        return [...backendTasksCache, ...loadLocalTasks()];
    }

    window.refreshWorkflowTasks = async function(filterOverride) {
        if (filterOverride) {
            currentTaskFilter = filterOverride;
            document.querySelectorAll('[data-task-filter]').forEach(b => {
                b.classList.toggle('active', b.dataset.taskFilter === currentTaskFilter);
            });
        }
        await fetchWorkflowTasks();
        renderTasks();
    };

    const PRIORITY_CONFIG = {
        low: { color: '#64748b', bg: 'rgba(100,116,139,0.12)', icon: 'fa-minus', label: 'Low' },
        medium: { color: '#f59e0b', bg: 'rgba(245,158,11,0.12)', icon: 'fa-equals', label: 'Medium' },
        high: { color: '#ef4444', bg: 'rgba(239,68,68,0.12)', icon: 'fa-arrow-up', label: 'High' },
        urgent: { color: '#dc2626', bg: 'rgba(220,38,38,0.16)', icon: 'fa-fire', label: 'Urgent' }
    };

    const TAG_COLORS = ['#4f46e5','#06b6d4','#10b981','#f59e0b','#ef4444','#6366f1','#0ea5e9','#14b8a6'];

    function getTagColor(tag) {
        let hash = 0;
        for (let i = 0; i < tag.length; i++) hash = tag.charCodeAt(i) + ((hash << 5) - hash);
        return TAG_COLORS[Math.abs(hash) % TAG_COLORS.length];
    }

    function updateStats() {
        const tasks = getAllTasks();
        const el = (id, v) => { const e = document.getElementById(id); if(e) e.textContent = v; };
        el('task-stat-total', tasks.length);
        el('task-stat-pending', tasks.filter(t => t.status === 'pending').length);
        el('task-stat-progress', tasks.filter(t => t.status === 'in-progress').length);
        el('task-stat-done', tasks.filter(t => t.status === 'done').length);
    }

    function renderTasks() {
        const tasks = getAllTasks();
        updateStats();
        if (!taskListContainer) return;

        let filtered = [...tasks];
        if (currentTaskFilter === 'urgent') {
            filtered = tasks.filter(t => t.priority === 'urgent' || t.priority === 'high');
        } else if (currentTaskFilter !== 'all') {
            filtered = tasks.filter(t => t.status === currentTaskFilter);
        }
        filtered.sort((a, b) => {
            const po = { urgent: 0, high: 1, medium: 2, low: 3 };
            if ((po[a.priority] ?? 2) !== (po[b.priority] ?? 2)) return (po[a.priority] ?? 2) - (po[b.priority] ?? 2);
            if (a.due && b.due) return new Date(a.due) - new Date(b.due);
            return (a.due ? -1 : 1);
        });

        if (filtered.length === 0) {
            taskListContainer.innerHTML = `<div style="text-align:center;padding:48px;color:var(--text-muted);">
                <i class="fa-solid fa-clipboard-list" style="font-size:2.5rem;margin-bottom:12px;opacity:0.3;display:block;"></i>
                <div style="font-size:0.95rem;font-weight:600;">${currentTaskFilter === 'all' ? 'No tasks yet' : 'No ' + escapeHtml(currentTaskFilter) + ' tasks'}</div>
                <div style="font-size:0.82rem;margin-top:4px;">Click "Add Task" to create a new task</div>
            </div>`;
            return;
        }

        taskListContainer.innerHTML = filtered.map(task => {
            const p = PRIORITY_CONFIG[task.priority] || PRIORITY_CONFIG.medium;
            const isChecked = task.status === 'done';
            const dueStr = task.due ? formatTimestamp(task.due) : '';
            const isOverdue = task.due && new Date(task.due) < new Date() && task.status !== 'done';
            const tagsHtml = (task.tags || []).map(t => `<span style="padding:2px 8px;background:${getTagColor(t)}22;color:${getTagColor(t)};font-size:0.7rem;font-weight:600;border-radius:6px;">${escapeHtml(t)}</span>`).join('');

            return `<div class="task-card" data-task-id="${escapeHtml(task.id)}" style="background:var(--panel-bg, var(--bg-card));border-radius:12px;padding:14px 18px;border:1px solid ${isOverdue ? '#ef4444' : 'var(--border-color)'};display:flex;align-items:flex-start;gap:12px;transition:all 0.2s;${isChecked ? 'opacity:0.6;' : ''}">
                <input type="checkbox" class="task-check" data-id="${escapeHtml(task.id)}" data-backend="${task.isBackend ? '1' : '0'}" data-backend-id="${task.backendId || ''}" ${isChecked ? 'checked' : ''} style="width:18px;height:18px;margin-top:2px;cursor:pointer;accent-color:var(--color-primary);flex-shrink:0;">
                <div style="flex:1;min-width:0;">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <span style="font-weight:600;font-size:0.92rem;color:var(--text-main);${isChecked ? 'text-decoration:line-through;' : ''}">${escapeHtml(task.title)}</span>
                        <span style="padding:2px 8px;background:${p.bg};color:${p.color};font-size:0.7rem;font-weight:700;border-radius:6px;"><i class="fa-solid ${p.icon}"></i> ${p.label}</span>
                    </div>
                    ${task.description ? `<div style="font-size:0.82rem;color:var(--text-muted);margin-top:4px;line-height:1.4;">${escapeHtml(task.description)}</div>` : ''}
                    <div style="display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap;">
                        ${dueStr ? `<span style="font-size:0.75rem;color:${isOverdue ? '#ef4444' : 'var(--text-muted)'};font-weight:500;"><i class="fa-solid fa-clock"></i> ${escapeHtml(dueStr)}${isOverdue ? ' (Overdue!)' : ''}</span>` : ''}
                        ${task.reminder ? '<span style="font-size:0.72rem;color:var(--color-primary);"><i class="fa-solid fa-bell"></i> Reminder</span>' : ''}
                        ${tagsHtml}
                    </div>
                </div>
                <div style="display:flex;gap:6px;flex-shrink:0;">
                    ${task.customerId ? `<button class="task-open-lead-btn" data-customer-id="${task.customerId}" title="Open Lead Chat" style="background:none;border:1px solid var(--border-color);border-radius:8px;width:30px;height:30px;cursor:pointer;color:var(--color-primary);font-size:0.75rem;"><i class="fa-solid fa-comments"></i></button>` : ''}
                    ${task.status !== 'done' ? `<button class="task-status-btn" data-id="${escapeHtml(task.id)}" data-backend="${task.isBackend ? '1' : '0'}" data-backend-id="${task.backendId || ''}" title="Change Status" style="background:none;border:1px solid var(--border-color);border-radius:8px;width:30px;height:30px;cursor:pointer;color:var(--text-muted);font-size:0.75rem;"><i class="fa-solid fa-arrows-spin"></i></button>` : ''}
                    <button class="task-edit-btn" data-id="${escapeHtml(task.id)}" title="Edit" style="background:none;border:1px solid var(--border-color);border-radius:8px;width:30px;height:30px;cursor:pointer;color:var(--text-muted);font-size:0.75rem;"><i class="fa-solid fa-pen"></i></button>
                    <button class="task-delete-btn" data-id="${escapeHtml(task.id)}" data-backend="${task.isBackend ? '1' : '0'}" data-backend-id="${task.backendId || ''}" title="Delete" style="background:none;border:1px solid var(--border-color);border-radius:8px;width:30px;height:30px;cursor:pointer;color:#ef4444;font-size:0.75rem;"><i class="fa-solid fa-trash"></i></button>
                </div>
            </div>`;
        }).join('');

        // Wire events
        taskListContainer.querySelectorAll('.task-check').forEach(cb => {
            cb.addEventListener('change', async (e) => {
                const isBackend = e.target.dataset.backend === '1';
                if (isBackend) {
                    const backendId = e.target.dataset.backendId;
                    const newStatus = e.target.checked ? 'completed' : 'pending';
                    const res = await fetch(`/api/workflow-tasks/${backendId}`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ status: newStatus })
                    });
                    if (res.ok) {
                        await fetchWorkflowTasks();
                        renderTasks();
                        showToast(`Task marked ${newStatus}`, 'success');
                    }
                    return;
                }
                const tasks = loadLocalTasks();
                const t = tasks.find(x => x.id === e.target.dataset.id);
                if (t) { t.status = e.target.checked ? 'done' : 'pending'; saveLocalTasks(tasks); renderTasks(); }
            });
        });
        taskListContainer.querySelectorAll('.task-open-lead-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const cid = parseInt(btn.dataset.customerId, 10);
                if (typeof window.switchView === 'function') window.switchView('inbox');
                selectCustomer(cid);
            });
        });
        taskListContainer.querySelectorAll('.task-status-btn').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                const btnEl = e.currentTarget;
                const isBackend = btnEl.dataset.backend === '1';
                if (isBackend) {
                    const task = backendTasksCache.find(x => x.id === btnEl.dataset.id);
                    const cycle = ['pending', 'in-progress', 'done'];
                    const nextStatus = task ? cycle[(cycle.indexOf(task.status) + 1) % cycle.length] : 'in-progress';
                    const res = await fetch(`/api/workflow-tasks/${btnEl.dataset.backendId}`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ status: nextStatus === 'done' ? 'completed' : nextStatus })
                    });
                    if (res.ok) {
                        await fetchWorkflowTasks();
                        renderTasks();
                        showToast('Status: ' + nextStatus, 'success');
                    }
                    return;
                }
                const id = btnEl.dataset.id;
                const tasks = loadLocalTasks();
                const t = tasks.find(x => x.id === id);
                if (t) {
                    const cycle = ['pending', 'in-progress', 'done'];
                    t.status = cycle[(cycle.indexOf(t.status) + 1) % cycle.length];
                    saveLocalTasks(tasks); renderTasks();
                    showToast('Status: ' + t.status, 'success');
                }
            });
        });
        taskListContainer.querySelectorAll('.task-edit-btn').forEach(btn => {
            btn.addEventListener('click', (e) => { openEditTask(e.currentTarget.dataset.id); });
        });
        taskListContainer.querySelectorAll('.task-delete-btn').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                const btnEl = e.currentTarget;
                if (btnEl.dataset.backend === '1') {
                    const res = await fetch(`/api/workflow-tasks/${btnEl.dataset.backendId}`, { method: 'DELETE' });
                    if (res.ok) {
                        await fetchWorkflowTasks();
                        renderTasks();
                        showToast('Task deleted', 'success');
                    }
                    return;
                }
                const id = btnEl.dataset.id;
                let tasks = loadLocalTasks();
                tasks = tasks.filter(x => x.id !== id);
                saveLocalTasks(tasks); renderTasks();
                showToast('Task deleted', 'success');
            });
        });
    }

    function openModal() {
        if (taskModal) { taskModal.style.display = 'flex'; }
        editingTaskId = null;
        document.getElementById('task-modal-title').textContent = 'Add New Task';
        document.getElementById('task-title-input').value = '';
        document.getElementById('task-desc-input').value = '';
        document.getElementById('task-due-input').value = '';
        document.getElementById('task-priority-input').value = 'medium';
        document.getElementById('task-tags-input').value = '';
        document.getElementById('task-reminder-check').checked = false;
    }
    function closeModal() { if (taskModal) taskModal.style.display = 'none'; }

    function openEditTask(id) {
        const t = getAllTasks().find(x => x.id === id);
        if (!t) return;
        editingTaskId = id;
        if (taskModal) taskModal.style.display = 'flex';
        document.getElementById('task-modal-title').textContent = 'Edit Task';
        document.getElementById('task-title-input').value = t.title || '';
        document.getElementById('task-desc-input').value = t.isBackend ? (t.rawNotes || '') : (t.description || '');
        document.getElementById('task-due-input').value = t.due || '';
        document.getElementById('task-priority-input').value = t.priority || 'medium';
        document.getElementById('task-tags-input').value = (t.tags || []).join(', ');
        document.getElementById('task-reminder-check').checked = !!t.reminder;
    }

    async function saveTask() {
        const title = document.getElementById('task-title-input').value.trim();
        if (!title) { showToast('Title is required', 'error'); return; }

        const description = document.getElementById('task-desc-input').value.trim();
        const due = document.getElementById('task-due-input').value || null;
        const priority = document.getElementById('task-priority-input').value;
        const tagsRaw = document.getElementById('task-tags-input').value;
        const tags = tagsRaw ? tagsRaw.split(',').map(t => t.trim()).filter(Boolean) : [];
        const reminder = document.getElementById('task-reminder-check').checked;

        if (editingTaskId) {
            const existing = getAllTasks().find(x => x.id === editingTaskId);
            if (existing && existing.isBackend) {
                const res = await fetch(`/api/workflow-tasks/${existing.backendId}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ title, notes: description, due_date: due, action_type: priority })
                });
                if (res.ok) {
                    closeModal();
                    await fetchWorkflowTasks();
                    renderTasks();
                    showToast('Task updated!', 'success');
                }
                return;
            }
            const tasks = loadLocalTasks();
            const t = tasks.find(x => x.id === editingTaskId);
            if (t) {
                t.title = title;
                t.description = description;
                t.due = due;
                t.priority = priority;
                t.tags = tags;
                t.reminder = reminder;
                saveLocalTasks(tasks);
            }
            closeModal();
            renderTasks();
            showToast('Task updated!', 'success');
        } else {
            try {
                const res = await fetch('/api/workflow-tasks', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ title, notes: description, due_date: due, action_type: priority, status: 'pending' })
                });
                if (res.ok) {
                    closeModal();
                    await fetchWorkflowTasks();
                    renderTasks();
                    showToast('Task added!', 'success');
                    if (reminder && due) scheduleReminder(title, due);
                    return;
                }
            } catch (e) {
                console.error('Task DB save failed, falling back locally:', e);
            }
            const tasks = loadLocalTasks();
            tasks.push({
                id: 'task-' + Date.now() + '-' + Math.random().toString(36).substr(2, 5),
                title,
                description,
                status: 'pending',
                priority,
                due,
                tags,
                reminder,
                createdAt: new Date().toISOString()
            });
            saveLocalTasks(tasks);
            closeModal();
            renderTasks();
            showToast('Task added!', 'success');
        }

        if (reminder && due) { scheduleReminder(title, due); }
    }

    function scheduleReminder(title, dueDate) {
        const ms = new Date(dueDate).getTime() - Date.now();
        if (ms <= 0) return;
        if ('Notification' in window && Notification.permission !== 'granted') {
            Notification.requestPermission();
        }
        setTimeout(() => {
            if ('Notification' in window && Notification.permission === 'granted') {
                new Notification('AI Sale OS - Task Reminder', { body: title, icon: '/frontend/favicon.ico' });
            }
            showToast('Reminder: ' + title, 'info');
        }, Math.min(ms, 2147483647));
    }

    function restoreReminders() {
        const tasks = loadLocalTasks();
        tasks.forEach(t => {
            if (t.reminder && t.due && t.status !== 'done') { scheduleReminder(t.title, t.due); }
        });
    }

    if (addTaskBtn) addTaskBtn.addEventListener('click', openModal);
    if (taskModalClose) taskModalClose.addEventListener('click', closeModal);
    if (taskModal) taskModal.addEventListener('click', (e) => { if (e.target === taskModal) closeModal(); });
    if (taskSaveBtn) taskSaveBtn.addEventListener('click', saveTask);

    document.querySelectorAll('[data-task-filter]').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('[data-task-filter]').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            currentTaskFilter = btn.dataset.taskFilter;
            renderTasks();
        });
    });

    if (workflowMenuBtn) workflowMenuBtn.addEventListener('click', (e) => {
        e.preventDefault();
        if (typeof window.switchView === 'function') window.switchView('workflows');
    });
    if (workflowsBackBtn) workflowsBackBtn.addEventListener('click', (e) => {
        e.preventDefault();
        if (typeof window.switchView === 'function') window.switchView('inbox');
    });

    restoreReminders();
});

// ==========================================
// AI TELEMETRY SECTION (IN ANALYTICS PAGE)
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
    async function loadAITelemetry() {
        try {
            const res = await fetch('/api/analytics/ai-dashboard');
            if (!res.ok) return;
            const data = await res.json();
            const t = data.telemetry;
            const s = data.sales_insights;
            const telTotalCalls = document.getElementById('tel-total-calls');
            const telAvgLatency = document.getElementById('tel-avg-latency');
            const telCost = document.getElementById('tel-cost');
            const telTasks = document.getElementById('tel-tasks');
            const telObjections = document.getElementById('tel-objections');
            const telWins = document.getElementById('tel-wins');

            if (telTotalCalls) telTotalCalls.textContent = t.total_ai_requests || 0;
            if (telAvgLatency) telAvgLatency.textContent = (t.avg_latency_ms || 0) + 'ms';
            if (telCost) telCost.textContent = '$' + (t.total_estimated_cost_usd || 0).toFixed(4);
            if (telTasks) telTasks.textContent = t.active_tasks || 0;
            if (telObjections && s.most_common_objections) {
                telObjections.innerHTML = s.most_common_objections.map(o => `<li>${escapeHtml(o)}</li>`).join('');
            }
            if (telWins && s.top_winning_reasons) {
                telWins.innerHTML = s.top_winning_reasons.map(w => `<li>${escapeHtml(w)}</li>`).join('');
            }
        } catch(e) { console.error('AI telemetry error:', e); }
    }

    const analyticsMenuBtn = document.getElementById('menu-analytics');
    if (analyticsMenuBtn) {
        analyticsMenuBtn.addEventListener('click', () => {
            setTimeout(loadAITelemetry, 300);
        });
    }

    const analyticsRefreshBtn = document.getElementById('analytics-refresh-btn');
    if (analyticsRefreshBtn) {
        analyticsRefreshBtn.addEventListener('click', loadAITelemetry);
    }
});

// ==========================================
// 3D INTERACTIVE CARD PARALLAX TILT ENGINE
// ==========================================
(function init3DCardTilt() {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        return;
    }

    const TILT_SELECTORS = '.conv-card, .analytics-kpi-card, .analytics-chart-card, .theme-card';
    let currentCard = null;
    let rafId = null;
    let targetRotateX = 0;
    let targetRotateY = 0;
    let mousePercentX = 50;
    let mousePercentY = 50;

    function updateTilt() {
        if (!currentCard) return;
        currentCard.style.transform = `perspective(900px) rotateX(${targetRotateX.toFixed(2)}deg) rotateY(${targetRotateY.toFixed(2)}deg) translateZ(8px)`;
        currentCard.style.setProperty('--mouse-x', `${mousePercentX.toFixed(1)}%`);
        currentCard.style.setProperty('--mouse-y', `${mousePercentY.toFixed(1)}%`);
        rafId = null;
    }

    document.addEventListener('mousemove', (e) => {
        const card = e.target.closest(TILT_SELECTORS);
        if (!card) {
            if (currentCard) {
                currentCard.style.transform = '';
                currentCard = null;
            }
            return;
        }

        if (currentCard && currentCard !== card) {
            currentCard.style.transform = '';
        }
        currentCard = card;

        const rect = card.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const centerX = rect.width / 2;
        const centerY = rect.height / 2;

        targetRotateX = ((y - centerY) / centerY) * -6; // max 6 deg
        targetRotateY = ((x - centerX) / centerX) * 6;
        mousePercentX = Math.max(0, Math.min(100, (x / rect.width) * 100));
        mousePercentY = Math.max(0, Math.min(100, (y / rect.height) * 100));

        if (!rafId) {
            rafId = requestAnimationFrame(updateTilt);
        }
    }, { passive: true });

    document.addEventListener('mouseout', (e) => {
        if (currentCard && (!e.relatedTarget || !currentCard.contains(e.relatedTarget))) {
            currentCard.style.transform = '';
            currentCard = null;
            if (rafId) {
                cancelAnimationFrame(rafId);
                rafId = null;
            }
        }
    }, { passive: true });
})();

// ==========================================
// 3D INTERACTIVE PARTICLE CONSTELLATION MESH
// ==========================================
(function init3DParticleMesh() {
    const canvas = document.getElementById('bg-3d-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = (canvas.width = window.innerWidth);
    let height = (canvas.height = window.innerHeight);

    window.addEventListener('resize', () => {
        width = canvas.width = window.innerWidth;
        height = canvas.height = window.innerHeight;
    });

    const NUM_PARTICLES = 45;
    const particles = [];
    const FOV = 400;

    let mouseX = width / 2;
    let mouseY = height / 2;
    let targetRotY = 0;
    let targetRotX = 0;
    let rotY = 0;
    let rotX = 0;

    window.addEventListener('mousemove', (e) => {
        mouseX = e.clientX;
        mouseY = e.clientY;
        targetRotY = ((mouseX - width / 2) / width) * 0.4;
        targetRotX = ((mouseY - height / 2) / height) * -0.4;
    }, { passive: true });

    for (let i = 0; i < NUM_PARTICLES; i++) {
        particles.push({
            x: (Math.random() - 0.5) * width * 1.4,
            y: (Math.random() - 0.5) * height * 1.4,
            z: Math.random() * 600 - 300,
            vx: (Math.random() - 0.5) * 0.4,
            vy: (Math.random() - 0.5) * 0.4,
            vz: (Math.random() - 0.5) * 0.4,
            baseRadius: Math.random() * 2 + 1.2
        });
    }

    function render() {
        ctx.clearRect(0, 0, width, height);

        rotY += (targetRotY - rotY) * 0.05;
        rotX += (targetRotX - rotX) * 0.05;

        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
        const cosY = Math.cos(rotY), sinY = Math.sin(rotY);
        const cosX = Math.cos(rotX), sinX = Math.sin(rotX);

        const projected = [];

        for (let i = 0; i < particles.length; i++) {
            const p = particles[i];
            p.x += p.vx;
            p.y += p.vy;
            p.z += p.vz;

            const halfW = width * 0.7;
            const halfH = height * 0.7;
            if (p.x < -halfW) p.x = halfW;
            if (p.x > halfW) p.x = -halfW;
            if (p.y < -halfH) p.y = halfH;
            if (p.y > halfH) p.y = -halfH;
            if (p.z < -300) p.z = 300;
            if (p.z > 300) p.z = -300;

            // 3D perspective rotation
            const x1 = p.x * cosY + p.z * sinY;
            const z1 = -p.x * sinY + p.z * cosY;
            const y1 = p.y * cosX - z1 * sinX;
            const z2 = p.y * sinX + z1 * cosX;

            const scale = FOV / (FOV + z2 + 400);
            if (scale > 0) {
                const sx = x1 * scale + width / 2;
                const sy = y1 * scale + height / 2;
                const radius = p.baseRadius * scale;
                const alpha = Math.max(0.1, Math.min(0.85, (z2 + 300) / 600));

                projected.push({ sx, sy, radius, alpha, scale });

                ctx.beginPath();
                ctx.arc(sx, sy, Math.max(0.8, radius), 0, Math.PI * 2);
                ctx.fillStyle = isDark
                    ? `rgba(34, 211, 238, ${alpha * 0.65})`
                    : `rgba(79, 70, 229, ${alpha * 0.5})`;
                ctx.fill();
            }
        }

        // Draw connecting filaments in 3D
        for (let i = 0; i < projected.length; i++) {
            for (let j = i + 1; j < projected.length; j++) {
                const p1 = projected[i];
                const p2 = projected[j];
                const dx = p1.sx - p2.sx;
                const dy = p1.sy - p2.sy;
                const dist = Math.sqrt(dx * dx + dy * dy);
                if (dist < 130) {
                    const lineAlpha = (1 - dist / 130) * Math.min(p1.alpha, p2.alpha) * 0.32;
                    ctx.beginPath();
                    ctx.moveTo(p1.sx, p1.sy);
                    ctx.lineTo(p2.sx, p2.sy);
                    ctx.strokeStyle = isDark
                        ? `rgba(99, 102, 241, ${lineAlpha})`
                        : `rgba(6, 182, 212, ${lineAlpha})`;
                    ctx.lineWidth = Math.min(p1.scale, p2.scale) * 1.1;
                    ctx.stroke();
                }
            }
        }

        requestAnimationFrame(render);
    }

    render();
})();


