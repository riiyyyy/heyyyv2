/**
 * Fakhri & Ciciiii's Memory Chamber - SPA Controller
 * Handles routing, stats, uploads, Scrapbook, Growth Notebook, A vs B Arena, Timeline, and the Recap slideshow.
 */

// Global State
const state = {
    auth: {
        username: null,
        csrfToken: null
    },
    selectedYear: null, // Active Memory Chamber Year (e.g. 2025)
    currentTab: "dashboard", // Current tab inside the Chamber
    yearsLoadSeq: 0,
    guardianHostNote: null,
    usherTimer: null,
    ticketTeasers: {},
    slideGuardianCache: {},
    slideExplainSeq: 0,
    pageGuardianCache: {},
    pageExplainSeq: 0,
    pageExplainTimer: null,
    pageExplainController: null,
    inflightGuardian: {},
    endpointCache: {},
    inflightRequests: {},
    wrappedGuardianTimer: null,
    stats: { message_count: 0, sender_count: 0 },
    imports: [],
    years: [],
    // Recap Stories Slideshow
    recap: {
        activeYear: null,
        currentSlide: 0,
        totalSlides: 7,
        data: null,
        interval: null,
        progressRaf: null,
        typeCompleted: true,
        letterTypingMs: 0,
        isPaused: false,
        autoScroll: true,
        programmaticScroll: false,
        scrollPauseTimer: null,
        canvas: null,
        ctx: null,
        particles: [],
        animFrame: null,
        typeInterval: null,
        resizeBound: false
    },
    // Scrapbook (Google Drive 2-level browser)
    scrapbook: {
        queue: [],
        memories: [],
        currentFilter: "all",
        summaryTimer: null,
        driveManifest: null,
        activeChapterId: null,
        lightboxItems: [],
        lightboxIndex: 0,
        lightboxBound: false
    }
};

const MONTH_NAMES = {
    "01": "Jan", "02": "Feb", "03": "Mar", "04": "Apr",
    "05": "May", "06": "Jun", "07": "Jul", "08": "Aug",
    "09": "Sep", "10": "Oct", "11": "Nov", "12": "Dec"
};

function startChamberAudioIfNeeded(durationMs = 1500) {
    if (!window.chamberAudio) return;
    if (window.chamberAudio.currentKey !== "chamber") {
        window.chamberAudio.play("chamber", { crossfade: true, durationMs });
    }
}

// ==========================================================================
// 0. Security Helpers (CSRF Fetch Wrapper, Auth Session, Escaping)
// ==========================================================================

const _nativeFetch = window.fetch.bind(window);
window.fetch = async function (input, init = {}) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    const method = (init.method || "GET").toUpperCase();
    const isApi = url.startsWith("/api/");

    if (isApi && method !== "GET" && method !== "HEAD" && state.auth.csrfToken) {
        const headers = new Headers(init.headers || {});
        if (!headers.has("X-CSRF-Token")) {
            headers.set("X-CSRF-Token", state.auth.csrfToken);
        }
        init = { ...init, headers };
    }

    const response = await _nativeFetch(input, init);
    if (response.status === 401 && url !== "/api/auth/login") {
        window.location.replace("/login");
    } else if (response.status === 403 && url.startsWith("/api/")) {
        loadAuthSession();
    } else if (response.status === 429 && typeof showStatus === "function") {
        showStatus("Too many requests — please wait a moment and try again.", true);
    }
    return response;
};

function escapeHtml(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

async function loadAuthSession() {
    try {
        const res = await _nativeFetch("/api/auth/me");
        if (res.status === 401) {
            window.location.replace("/login");
            return false;
        }
        if (res.ok) {
            const data = await res.json();
            state.auth.username = data.username || null;
            state.auth.csrfToken = data.csrf_token || null;
            return true;
        }
    } catch (e) {
        console.error("Session verification error:", e);
    }
    return false;
}

async function logout() {
    if (typeof showStatus === "function") {
        showStatus("Signing out...", false);
    }
    try {
        await Promise.race([
            fetch("/api/auth/logout", { method: "POST", keepalive: true }),
            new Promise((resolve) => setTimeout(resolve, 1000))
        ]);
    } catch (e) {
        // Ignore network errors during logout redirect
    }
    window.location.replace("/login");
}

// ==========================================================================
// 1. SPA Initializer & Routing + Page Guardian Guidance
// ==========================================================================

document.addEventListener("DOMContentLoaded", () => {
    initApp();
});

async function initApp() {
    const justUnlocked = sessionStorage.getItem("chamber_just_unlocked") === "1";
    const audioHandoff = window.chamberAudio ? window.chamberAudio.consumeChamberHandoff() : false;

    if (justUnlocked) {
        sessionStorage.removeItem("chamber_just_unlocked");
        const shell = document.querySelector(".app-shell");
        if (shell) shell.classList.add("cinema-fade-enter");
    }

    const authed = await loadAuthSession();
    if (!authed) return;

    const audioBtn = document.querySelector("#btn-audio-toggle");
    if (window.chamberAudio && audioBtn) {
        window.chamberAudio.bindToggleButton(audioBtn);
    }

    if (audioHandoff || justUnlocked) {
        startChamberAudioIfNeeded(1800);
    }

    // Set up SPA tabs click (inside Chamber)
    document.querySelectorAll(".nav-tab").forEach(tab => {
        tab.addEventListener("click", (e) => {
            e.preventDefault();
            const tabId = tab.getAttribute("data-tab");
            switchTab(tabId);
        });
    });

    // Exit Chamber & Sign Out buttons
    document.querySelector("#btn-exit-chamber").onclick = () => exitChamber(true);
    const logoutHeader = document.querySelector("#btn-logout-header");
    if (logoutHeader) logoutHeader.onclick = logout;
    const logoutPortal = document.querySelector("#btn-logout-portal");
    if (logoutPortal) logoutPortal.onclick = logout;

    // Handle back/forward navigation using hashchange
    window.addEventListener("hashchange", handleHashChange);

    // Initial Routing check
    handleHashChange();

    // Initialize Dashboard logic
    initDashboard();

    // Initialize Portal Guardian Usher
    initPortalUsher();

    // Initialize Scrapbook logic
    initScrapbook();

    // Initialize Arena logic
    initArena();
}

function buildPageSummary(tabId, extra = {}) {
    const year = state.selectedYear || "all years";
    switch (tabId) {
        case "dashboard":
            return {
                page: "Stats Recap",
                year,
                total_messages: extra.total_messages ?? null,
                top_sender: extra.top_sender ?? null,
                busiest_month: extra.busiest_month ?? null
            };
        case "scrapbook":
            return {
                page: "Scrapbook",
                year,
                memory_count: extra.memory_count ?? state.scrapbook.memories.length,
                active_filter: state.scrapbook.currentFilter
            };
        case "growth":
            return {
                page: "Growth Notebook",
                year
            };
        case "arena":
            return {
                page: "Our Texting Dynamics",
                year
            };
        case "timeline":
            return {
                page: "Love Timeline",
                year,
                milestone_count: extra.milestone_count ?? null
            };
        case "import":
            return {
                page: "Import & Throwbacks",
                total_messages: state.stats.message_count,
                imports_count: state.imports.length
            };
        default:
            return { page: tabId, year };
    }
}

function captureVisibleViewSnapshot(tabId, extra = {}) {
    const tabEl = document.querySelector(`#tab-${tabId}`);
    if (!tabEl) return {};
    const headings = Array.from(tabEl.querySelectorAll("h2, h3"))
        .map(el => (el.textContent || "").replace(/\s+/g, " ").trim())
        .filter(Boolean)
        .slice(0, 4);
    let firstSnippet = "";
    if (tabId === "timeline") {
        firstSnippet = (tabEl.querySelector(".timeline-card h3")?.textContent || "").trim();
    } else if (tabId === "growth") {
        firstSnippet = (tabEl.querySelector("#diary-entries h3")?.textContent || "").trim();
    } else if (tabId === "scrapbook") {
        firstSnippet = (tabEl.querySelector(".drive-moment-title, .polaroid-title")?.textContent || "").trim();
    }
    return {
        view: tabId,
        rendered_headings: headings,
        first_entry: firstSnippet.slice(0, 90),
        item_count: extra.milestone_count ?? extra.memory_count ?? extra.entry_count ?? null
    };
}

function hashSnapshotKey(obj) {
    const raw = JSON.stringify(obj || {});
    let h = 5381;
    for (let i = 0; i < raw.length; i++) {
        h = ((h << 5) + h) ^ raw.charCodeAt(i);
    }
    return (h >>> 0).toString(36);
}

async function fetchGuardianExplanation({ year, targetType, targetKey, summary, cacheKey, timeoutMs = 7000, signal = null }) {
    if (state.inflightGuardian[cacheKey]) {
        return state.inflightGuardian[cacheKey];
    }

    const reqPromise = (async () => {
        const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
        const timerId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
        const onExternalAbort = () => { if (controller) controller.abort(); };
        if (signal) {
            if (signal.aborted) {
                onExternalAbort();
            } else {
                signal.addEventListener("abort", onExternalAbort, { once: true });
            }
        }

        try {
            const res = await fetch("/api/guardian/explain", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                signal: controller ? controller.signal : undefined,
                body: JSON.stringify({
                    year: year || "",
                    target_type: targetType,
                    target_key: String(targetKey),
                    summary
                })
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const payload = await res.json();
            return String(payload.explanation || payload.note || payload.reply || payload.text || "")
                .replace(/<think>[\s\S]*?<\/think>/gi, "")
                .replace(/^["“']+|["”']+$/g, "")
                .replace(/\s{2,}/g, " ")
                .trim();
        } finally {
            if (timerId) clearTimeout(timerId);
            if (signal) signal.removeEventListener("abort", onExternalAbort);
            delete state.inflightGuardian[cacheKey];
        }
    })();

    state.inflightGuardian[cacheKey] = reqPromise;
    return reqPromise;
}

function getInstantSlideLine(index, yr) {
    if (index === 0) {
        return `Here's ${yr}, Ciciiii—let's see what you and Fakhri actually got up to.`;
    }
    const lastIdx = (state.recap.totalSlides || 7) - 1;
    if (index === lastIdx) {
        return `That wraps the recap. Head into the chamber whenever you want to look closer.`;
    }
    return null;
}

async function explainSlideWithGuardian(index, data) {
    const box = document.querySelector("#wrapped-guardian-note");
    const textEl = document.querySelector("#wrapped-guardian-text");
    if (!box || !textEl || !data) return;

    const seq = ++state.slideExplainSeq;
    const yr = data.year || state.recap.activeYear || "this year";
    const cacheKey = `${yr}:slide:${index}`;

    box.hidden = false;

    const instantLine = getInstantSlideLine(index, yr);
    if (instantLine) {
        renderFormattedGuardianText(textEl, instantLine, false);
        return;
    }

    if (state.slideGuardianCache[cacheKey]) {
        renderFormattedGuardianText(textEl, state.slideGuardianCache[cacheKey], false);
        return;
    }

    renderFormattedGuardianText(textEl, "Loading...", true);

    try {
        const rawReply = await fetchGuardianExplanation({
            year: yr,
            targetType: "slide",
            targetKey: String(index),
            summary: buildSlideSummary(index, data),
            cacheKey,
            timeoutMs: 7000
        });
        if (seq !== state.slideExplainSeq) return;

        const finalText = rawReply || `A closer look at slide ${index + 1} from ${yr}.`;

        state.slideGuardianCache[cacheKey] = finalText;
        renderFormattedGuardianText(textEl, finalText, false);
    } catch (err) {
        console.warn("Guardian slide explain fallback:", err);
        if (seq === state.slideExplainSeq) {
            renderFormattedGuardianText(textEl, `A closer look at this moment from ${yr}.`, false);
        }
    }
}

async function explainPageWithGuardian(tabId, extra = {}) {
    const container = document.querySelector("#guardian-host-note");
    const textEl = document.querySelector("#guardian-host-text");
    if (!container || !textEl) return;

    // Cancel any previous pending or in-flight page explanation
    if (state.pageExplainTimer) {
        clearTimeout(state.pageExplainTimer);
        state.pageExplainTimer = null;
    }
    if (state.pageExplainController) {
        state.pageExplainController.abort();
        state.pageExplainController = null;
    }

    const seq = ++state.pageExplainSeq;
    const yr = state.selectedYear || "portal";
    const summaryPayload = {
        ...buildPageSummary(tabId, extra),
        ...captureVisibleViewSnapshot(tabId, extra)
    };
    const cacheKey = `${yr}:page:${tabId}:${hashSnapshotKey(summaryPayload)}`;

    container.hidden = false;

    if (state.pageGuardianCache[cacheKey]) {
        typewriteUsherText(state.pageGuardianCache[cacheKey]);
        return;
    }

    typewriteUsherText("Syncing with this page...");

    const dispatch = async () => {
        if (seq !== state.pageExplainSeq) return;
        const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
        state.pageExplainController = controller;
        try {
            const rawReply = await fetchGuardianExplanation({
                year: state.selectedYear || "",
                targetType: "page",
                targetKey: tabId,
                summary: summaryPayload,
                cacheKey,
                signal: controller ? controller.signal : null
            });
            if (seq !== state.pageExplainSeq) return;

            const finalText = rawReply || `Welcome to ${tabId}—take your time exploring.`;
            state.pageGuardianCache[cacheKey] = finalText;
            typewriteUsherText(finalText);
        } catch (err) {
            if (err && err.name === "AbortError") return;
            if (seq === state.pageExplainSeq) {
                typewriteUsherText(`Here's your ${tabId} view—click around whenever you're ready.`);
            }
        } finally {
            if (state.pageExplainController === controller) {
                state.pageExplainController = null;
            }
        }
    };

    // Debounce rapid navigation and wait for window load on first boot
    const schedule = () => {
        state.pageExplainTimer = setTimeout(() => {
            state.pageExplainTimer = null;
            dispatch();
        }, 250);
    };
    if (document.readyState !== "complete") {
        window.addEventListener("load", () => {
            if (seq === state.pageExplainSeq) schedule();
        }, { once: true });
    } else {
        schedule();
    }
}

async function handleHashChange() {
    const hash = window.location.hash.replace("#", "") || "portal";

    if (hash === "portal") {
        exitChamber(false);
    } else if (hash === "import") {
        state.selectedYear = null;
        document.querySelector("#app-nav-header").style.display = "none";
        document.querySelectorAll(".spa-tab-content").forEach(c => c.classList.remove("active"));
        document.querySelector("#tab-import").classList.add("active");

        // Load admin & flashback panels first, then sync Chamber Guide
        Promise.allSettled([loadStats(), loadNostalgia()]).then(() => {
            if ((window.location.hash.replace("#", "") || "portal") === "import") {
                explainPageWithGuardian("import");
            }
        });
    } else {
        const validTabs = ["dashboard", "scrapbook", "growth", "arena", "timeline"];
        if (validTabs.includes(hash)) {
            if (!state.selectedYear) {
                let restoredYear = null;
                try {
                    restoredYear = sessionStorage.getItem("selected_chamber_year");
                } catch (_) { }
                if (!restoredYear) {
                    try {
                        const res = await fetch("/api/recap/years");
                        if (res.ok) {
                            const data = await res.json();
                            const yrs = Array.from(new Set((data.years || []).map(String)));
                            state.years = yrs;
                            restoredYear = yrs[0] || null;
                        }
                    } catch (_) { }
                }
                if (restoredYear) {
                    state.selectedYear = String(restoredYear);
                    try { sessionStorage.setItem("selected_chamber_year", state.selectedYear); } catch (_) { }
                    const header = document.querySelector("#app-nav-header");
                    const titleEl = document.querySelector("#active-chamber-title");
                    if (titleEl) titleEl.textContent = `${state.selectedYear} JOURNAL`;
                    if (header) header.style.display = "flex";
                    const portalTab = document.querySelector("#tab-portal");
                    if (portalTab) portalTab.classList.remove("active");
                    switchTab(hash, false);
                } else {
                    exitChamber(true);
                }
            } else {
                switchTab(hash, false);
            }
        } else {
            exitChamber(true);
        }
    }
}

function switchTab(tabId, updateHash = true) {
    state.currentTab = tabId;

    // Toggle nav active classes
    document.querySelectorAll(".nav-tab").forEach(tab => {
        if (tab.getAttribute("data-tab") === tabId) {
            tab.classList.add("active");
        } else {
            tab.classList.remove("active");
        }
    });

    // Toggle content views
    document.querySelectorAll(".spa-tab-content").forEach(content => {
        if (content.id === `tab-${tabId}`) {
            content.classList.add("active");
        } else {
            content.classList.remove("active");
        }
    });

    // Update browser address bar hash
    if (updateHash) {
        window.location.hash = tabId;
    }

    // Trigger tab-specific page loads
    triggerTabLoad(tabId);
}

function triggerTabLoad(tabId) {
    hideStatus();
    if (tabId !== "scrapbook") {
        stopScrapbookSummary();
    }
    switch (tabId) {
        case "portal":
            state.pageExplainSeq++;
            if (state.pageExplainTimer) {
                clearTimeout(state.pageExplainTimer);
                state.pageExplainTimer = null;
            }
            if (state.pageExplainController) {
                state.pageExplainController.abort();
                state.pageExplainController = null;
            }
            loadAvailableYears();
            loadGuardianHostNote();
            break;
        case "dashboard":
            loadChamberStats();
            break;
        case "scrapbook":
            loadMemories();
            break;
        case "growth":
            loadGrowthNotebook();
            break;
        case "arena":
            loadArenaData();
            break;
        case "timeline":
            loadTimeline();
            break;
    }
}

// Memory Chamber Access Flow
function enterChamber(year) {
    state.selectedYear = String(year);
    try { sessionStorage.setItem("selected_chamber_year", state.selectedYear); } catch (_) { }
    state.scrapbook.currentFilter = "all";
    startChamberAudioIfNeeded(1400);

    // Display navigation header
    const header = document.querySelector("#app-nav-header");
    document.querySelector("#active-chamber-title").textContent = `${year} JOURNAL`;
    header.style.display = "flex";

    // Hide portal tab
    document.querySelector("#tab-portal").classList.remove("active");

    // Load first tab inside the chamber
    switchTab("dashboard", true);
}

function exitChamber(updateHash = true) {
    stopScrapbookSummary();
    if (typeof closeDriveLightbox === "function") {
        closeDriveLightbox();
    }
    state.scrapbook.currentFilter = "all";
    state.selectedYear = null;
    try { sessionStorage.removeItem("selected_chamber_year"); } catch (_) { }

    // Hide navigation header
    document.querySelector("#app-nav-header").style.display = "none";

    // Hide all chamber tabs
    document.querySelectorAll(".spa-tab-content").forEach(c => c.classList.remove("active"));

    // Show main landing portal tab
    document.querySelector("#tab-portal").classList.add("active");

    if (updateHash && window.location.hash !== "#portal") {
        window.location.hash = "portal";
        return;
    }

    triggerTabLoad("portal");
    if (updateHash && typeof showStatus === "function") {
        showStatus("Stepped back to the shelf.", false);
        setTimeout(() => hideStatus(), 1000);
    }
}

// ==========================================================================
// Status Bar / Banner Helpers
// ==========================================================================

function showStatus(message, isError = false) {
    const statusBar = document.querySelector("#status-bar");
    statusBar.textContent = message;
    statusBar.classList.toggle("error", isError);
    statusBar.hidden = false;
    if (isError) {
        statusBar.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
}

function hideStatus() {
    const statusBar = document.querySelector("#status-bar");
    statusBar.hidden = true;
    statusBar.classList.remove("error");
}

function numberFormat(val) {
    return new Intl.NumberFormat().format(val || 0);
}

// ==========================================================================
// 2. DASHBOARD PORTAL CONTROLLER (Stats, Nostalgia & Tickets list)
// ==========================================================================

function initDashboard() {
    const importForm = document.querySelector("#import-form");
    const chatFileInput = document.querySelector("#chat-file");
    const fileNameDisplay = document.querySelector("#file-name");

    importForm.addEventListener("submit", importChat);
    chatFileInput.addEventListener("change", () => {
        const file = chatFileInput.files[0];
        fileNameDisplay.textContent = file ? file.name : "Choose WhatsApp .txt file";
    });
}

async function loadStats() {
    try {
        const response = await fetch("/api/stats");
        if (!response.ok) throw new Error("Could not load database statistics.");
        const data = await response.json();

        state.stats = data.stats || { message_count: 0, sender_count: 0 };
        state.imports = data.imports || [];

        // Render stats
        document.querySelector("#message-count").textContent = numberFormat(state.stats.message_count);
        document.querySelector("#sender-count").textContent = numberFormat(state.stats.sender_count);
        document.querySelector("#import-count").textContent = numberFormat(state.imports.length);

        renderImportsHistory();
    } catch (err) {
        showStatus(err.message, true);
    }
}

function renderImportsHistory() {
    const importsList = document.querySelector("#imports-list");
    importsList.replaceChildren();

    if (!state.imports.length) {
        const empty = document.createElement("p");
        empty.className = "empty-state";
        empty.textContent = "No imports yet.";
        importsList.appendChild(empty);
        return;
    }

    state.imports.forEach(item => {
        const row = document.createElement("article");
        row.className = "import-row";

        const details = document.createElement("div");
        details.className = "import-details";
        const title = document.createElement("strong");
        title.textContent = item.filename;
        const meta = document.createElement("small");
        meta.textContent = `${numberFormat(item.message_count)} messages • ${new Date(item.imported_at).toLocaleDateString()}`;
        details.append(title, meta);

        const delBtn = document.createElement("button");
        delBtn.className = "btn-delete";
        delBtn.textContent = "×";
        delBtn.title = "Remove this import";
        delBtn.onclick = () => deleteImport(item.id, item.filename);

        row.append(details, delBtn);
        importsList.appendChild(row);
    });
}

async function deleteImport(id, name) {
    if (!confirm(`Are you sure you want to delete the import "${name}" and all of its messages? This action cannot be undone.`)) {
        return;
    }

    showStatus(`Deleting import "${name}"...`);
    try {
        const response = await fetch(`/api/import/delete?id=${id}`, { method: "POST" });
        if (!response.ok) throw new Error("Could not delete the import.");

        showStatus(`Deleted import "${name}".`);
        loadStats();
    } catch (err) {
        showStatus(err.message, true);
    }
}

async function importChat(event) {
    event.preventDefault();
    const chatFileInput = document.querySelector("#chat-file");
    const file = chatFileInput.files[0];
    if (!file) {
        showStatus("Please choose a WhatsApp .txt export first.", true);
        return;
    }
    if (!file.name.toLowerCase().endsWith(".txt")) {
        showStatus("Only .txt WhatsApp export files are allowed.", true);
        return;
    }
    if (file.size > 25 * 1024 * 1024) {
        showStatus("Chat export file exceeds the 25 MB upload limit.", true);
        return;
    }

    const formData = new FormData();
    formData.append("chat_file", file);

    showStatus("Importing chat memory into database. Please wait...");
    try {
        const response = await fetch("/api/import", {
            method: "POST",
            body: formData
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not parse or import this file.");

        chatFileInput.value = "";
        document.querySelector("#file-name").textContent = "Choose WhatsApp .txt file";

        showStatus(`Imported ${data.message_count} messages from "${data.filename}" successfully!`);
        loadStats();
        loadAvailableYears();
    } catch (err) {
        showStatus(err.message, true);
    }
}

async function loadNostalgia() {
    const container = document.querySelector("#nostalgia-content");
    container.replaceChildren();

    try {
        const response = await fetch("/api/on-this-day");
        if (!response.ok) return;
        const data = await response.json();

        const formatDateShort = (ts) => {
            if (!ts) return "";
            if (ts.includes("T")) return ts.split("T")[1]?.substring(0, 5) || ts;
            const parts = ts.split(" ");
            return parts.length > 1 ? parts[1].substring(0, 5) : ts;
        };

        if (data.type === "on_this_day") {
            document.querySelector("#nostalgia-title").textContent = `On This Day ⏳`;

            const yearsKeys = Object.keys(data.memories).sort();
            if (yearsKeys.length === 0) {
                container.innerHTML = `<p class="empty-state">No specific memories today. Keep chatting to create history!</p>`;
                return;
            }

            yearsKeys.forEach(yr => {
                const yearHeader = document.createElement("h4");
                yearHeader.style.margin = "12px 0 6px 0";
                yearHeader.style.color = "var(--accent-gold)";
                yearHeader.style.fontSize = "0.95rem";
                yearHeader.textContent = `In ${yr}`;
                container.appendChild(yearHeader);

                const msgs = data.memories[yr];
                msgs.forEach(m => {
                    const bubble = document.createElement("div");
                    bubble.className = `nostalgia-bubble ${m.sender === msgs[0].sender ? "partner" : "self"}`;

                    const text = document.createElement("p");
                    text.textContent = m.text;

                    const meta = document.createElement("div");
                    meta.className = "bubble-meta";
                    meta.innerHTML = `<strong>${escapeHtml(m.sender)}</strong> <span>${escapeHtml(formatDateShort(m.sent_at))}</span>`;

                    bubble.append(text, meta);
                    container.appendChild(bubble);
                });
            });
        } else {
            document.querySelector("#nostalgia-title").textContent = `Memory Lane (Flashback) 🎲`;
            document.querySelector("#nostalgia-subtitle").textContent = "Here is a random throwback snippet from our chat log.";

            const msgs = data.messages || [];
            if (msgs.length === 0) {
                container.innerHTML = `<p class="empty-state">Import chat files to reveal memory snippets.</p>`;
                return;
            }

            msgs.forEach(m => {
                const bubble = document.createElement("div");
                bubble.className = `nostalgia-bubble ${m.sender === msgs[0].sender ? "partner" : "self"}`;

                const text = document.createElement("p");
                text.textContent = m.text;

                const meta = document.createElement("div");
                meta.className = "bubble-meta";
                meta.innerHTML = `<strong>${escapeHtml(m.sender)}</strong> <span>${escapeHtml(formatDateShort(m.sent_at))}</span>`;

                bubble.append(text, meta);
                container.appendChild(bubble);
            });
        }
    } catch (err) {
        container.innerHTML = `<p class="empty-state">Could not load throwback snippets.</p>`;
    }
}

function renderFormattedGuardianText(targetEl, rawText, withCursor = false) {
    if (!targetEl) return;
    targetEl.replaceChildren();

    const segments = String(rawText || "").split(/(\*[^*]+\*)/g);
    for (const seg of segments) {
        if (!seg) continue;
        if (seg.startsWith("*") && seg.endsWith("*") && seg.length > 2) {
            const em = document.createElement("em");
            em.textContent = seg.slice(1, -1);
            targetEl.appendChild(em);
        } else {
            targetEl.appendChild(document.createTextNode(seg));
        }
    }

    if (withCursor) {
        const cursor = document.createElement("span");
        cursor.className = "usher-cursor";
        targetEl.appendChild(cursor);
    }
}

function typewriteUsherText(rawText) {
    const container = document.querySelector("#guardian-host-note");
    const textEl = document.querySelector("#guardian-host-text");
    if (!container || !textEl) return;

    clearTimeout(state.usherTimer);
    container.hidden = false;
    textEl.replaceChildren();

    const segments = String(rawText || "").split(/(\*[^*]+\*)/g);
    const tokens = [];
    for (const seg of segments) {
        if (!seg) continue;
        const isEm = seg.startsWith("*") && seg.endsWith("*") && seg.length > 2;
        const cleanSeg = isEm ? seg.slice(1, -1) : seg;
        for (const w of cleanSeg.split(/(\s+)/)) {
            if (!w) continue;
            tokens.push({ text: w, isEm, isSpace: /^\s+$/.test(w) });
        }
    }

    const cursor = document.createElement("span");
    cursor.className = "usher-cursor";
    textEl.appendChild(cursor);

    let idx = 0;
    const step = () => {
        if (idx >= tokens.length) {
            cursor.remove();
            return;
        }
        const tok = tokens[idx++];
        if (tok.isSpace) {
            textEl.insertBefore(document.createTextNode(tok.text), cursor);
            step();
            return;
        }
        const span = document.createElement("span");
        span.className = tok.isEm ? "usher-word action-em" : "usher-word";
        span.textContent = tok.text;
        textEl.insertBefore(span, cursor);
        state.usherTimer = setTimeout(step, 34);
    };
    step();
}

function initPortalUsher() {
    const hostCard = document.querySelector("#guardian-host-note");
    const toggleBtn = document.querySelector("#btn-guardian-toggle");

    function setGuardianCollapsed(collapsed) {
        if (!hostCard || !toggleBtn) return;
        hostCard.classList.toggle("collapsed", collapsed);
        toggleBtn.textContent = collapsed ? "+" : "–";
        toggleBtn.setAttribute("aria-label", collapsed ? "Expand Ciki" : "Minimize Ciki");
        toggleBtn.title = collapsed ? "Expand" : "Minimize";
    }

    if (toggleBtn && hostCard) {
        toggleBtn.onclick = () => {
            setGuardianCollapsed(!hostCard.classList.contains("collapsed"));
        };
    }
}

async function loadGuardianHostNote() {
    const container = document.querySelector("#guardian-host-note");
    const textEl = document.querySelector("#guardian-host-text");
    if (!container || !textEl) return;

    if (state.guardianHostNote) {
        if (!textEl.textContent.trim()) {
            typewriteUsherText(state.guardianHostNote);
        } else {
            container.hidden = false;
        }
        return;
    }

    try {
        const res = await fetch("/api/guardian/host-note");
        if (!res.ok) return;
        const data = await res.json();
        if (data && data.note) {
            state.guardianHostNote = data.note;
            typewriteUsherText(data.note);
        }
    } catch (err) {
        // Non-critical greeting; portal remains fully usable
    }
}

function cleanTeaserText(raw) {
    let text = String(raw || "")
        .replace(/<think>[\s\S]*?<\/think>/gi, "")
        .trim();

    if (!text) return "";

    const lines = text
        .split(/\r?\n+/)
        .map(line => line.trim())
        .filter(Boolean);

    if (lines.length > 1 && /^(the user wants|wait,|looking carefully|let me craft|so i should|the system\/user prompt|word count)/i.test(lines[0])) {
        text = lines[lines.length - 1];
    } else if (/^(the user wants|wait,|looking carefully|let me craft|so i should)/i.test(text)) {
        const tailMatch = text.match(/(?:let me craft something like:|so i should:|final line:|teaser:)\s*(.+)$/i);
        text = tailMatch ? tailMatch[1].trim() : "";
    }

    text = text
        .replace(/^.*?word\s*count(?:\s+of\s+teaser)?\s*:\s*/i, "")
        .replace(/\s*\(\d+\)/g, "")
        .replace(/^["“']+|["”']+$/g, "")
        .replace(/^\*+|\*+$/g, "")
        .replace(/\s{2,}/g, " ")
        .trim();

    if (!text) return "";

    return text.length > 160 ? text.slice(0, 157).trimEnd() + "..." : text;
}

async function fetchTicketTeaser(year) {
    if (state.ticketTeasers[year]) return state.ticketTeasers[year];
    try {
        const res = await fetch(`/api/guardian/teaser?year=${encodeURIComponent(year)}`);
        if (!res.ok) return null;
        const data = await res.json();
        const cleaned = cleanTeaserText(data && data.teaser);
        if (cleaned) {
            state.ticketTeasers[year] = cleaned;
            return cleaned;
        }
    } catch (err) {
        return null;
    }
    return null;
}

function showTicketTeaser(year) {
    const el = document.querySelector("#ticket-hover-teaser");
    if (!el) return;
    const cached = state.ticketTeasers[year];
    if (cached) {
        el.textContent = cached;
        el.classList.add("visible");
        return;
    }
    el.textContent = `✨ Peeking inside your ${year} ticket...`;
    el.classList.add("visible");
    fetchTicketTeaser(year).then((teaser) => {
        if (teaser && el.classList.contains("visible")) {
            el.textContent = teaser;
        } else if (!teaser && el.classList.contains("visible")) {
            el.textContent = `✨ Late-night talks, favorite words, and memories waiting inside ${year}.`;
        }
    });
}

function hideTicketTeaser() {
    const el = document.querySelector("#ticket-hover-teaser");
    if (el) el.classList.remove("visible");
}

async function loadAvailableYears() {
    const grid = document.querySelector("#recap-tickets-grid");
    if (!grid) return;
    const seq = ++state.yearsLoadSeq;

    try {
        const response = await fetch("/api/recap/years");
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (seq !== state.yearsLoadSeq) return;

        grid.replaceChildren();
        state.years = Array.from(new Set((data.years || []).map(String)));
        if (state.years.length === 0) {
            grid.innerHTML = `<p class="empty-state">Import WhatsApp export text files to unlock year recap tickets!</p>`;
            return;
        }

        state.years.forEach(yr => {
            const ticket = document.createElement("div");
            ticket.className = "recap-ticket";
            ticket.setAttribute("role", "button");
            ticket.setAttribute("tabindex", "0");
            ticket.setAttribute("aria-label", `Open ${yr} Our Story recap`);
            ticket.innerHTML = `
                <div class="washi-tape gold-tape ticket-tape" aria-hidden="true"></div>
                <div class="ticket-stub">
                    <span class="stub-year">${escapeHtml(yr)}</span>
                    <span class="stub-code">RECAP</span>
                </div>
                <div class="ticket-notch-left" aria-hidden="true"></div>
                <div class="ticket-notch-right" aria-hidden="true"></div>
                <div class="ticket-body">
                    <div class="ticket-top">
                        <span class="ticket-tag">Admit One</span>
                        <span class="ticket-number">No. ${escapeHtml(yr)}0${Math.floor(1000 + Math.random() * 9000)}</span>
                    </div>
                    <div class="ticket-mid">
                        <h3 class="ticket-title">Our Story</h3>
                    </div>
                    <div class="ticket-bottom">
                        <span class="ticket-venue">OUR ARCHIVE</span>
                        <span class="ticket-action">Open Recap stories <span class="ticket-arrow">&rarr;</span></span>
                    </div>
                </div>
            `;
            ticket.addEventListener("click", () => openWrappedStories(yr));
            ticket.addEventListener("mouseenter", () => showTicketTeaser(yr));
            ticket.addEventListener("mouseleave", hideTicketTeaser);
            ticket.addEventListener("focus", () => showTicketTeaser(yr));
            ticket.addEventListener("blur", hideTicketTeaser);
            ticket.addEventListener("keydown", (e) => {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    openWrappedStories(yr);
                }
            });
            grid.appendChild(ticket);
            fetchTicketTeaser(yr);
        });
    } catch (err) {
        grid.innerHTML = `<p class="empty-state">Could not check available year recaps.</p>`;
    }
}

// ==========================================================================
// 3. FULLSCREEN WRAPPED RECAP THEATRE ENGINE + GUARDIAN SLIDE EXPLAINER
// ==========================================================================

function buildSlideSummary(index, data) {
    if (!data) return {};
    switch (index) {
        case 0:
            return {
                slide: "Cover",
                year: data.year,
                title: "Our Journey of Chat"
            };
        case 1:
            return {
                slide: "Total Messages & Monthly Chart",
                year: data.year,
                total_messages: data.total_messages,
                monthly: data.monthly || {}
            };
        case 2: {
            let peakHour = "00";
            let peakVal = -1;
            for (const [h, count] of Object.entries(data.hourly || {})) {
                if (count > peakVal) {
                    peakVal = count;
                    peakHour = h;
                }
            }
            return {
                slide: "Peak Texting Hour",
                year: data.year,
                peak_hour: `${String(peakHour).padStart(2, "0")}:00`,
                peak_messages: Math.max(0, peakVal)
            };
        }
        case 3:
            return {
                slide: "Our Vocabulary Cloud",
                year: data.year,
                top_words: (data.top_words || []).slice(0, 10)
            };
        case 4:
            return {
                slide: "Senders Comparison",
                year: data.year,
                top_senders: data.top_senders || []
            };
        case 5:
            return {
                slide: "Year in Review Letter",
                year: data.year,
                letter_excerpt: String(data.ai_recap || "").slice(0, 600)
            };
        case 6:
            return {
                slide: "Open Our Journal",
                year: data.year
            };
        default:
            return {
                slide: `Slide ${index + 1}`,
                year: data.year
            };
    }
}

async function openWrappedStories(year) {
    startChamberAudioIfNeeded(1500);
    state.recap.activeYear = year;
    state.recap.currentSlide = 0;

    const loadingLines = [
        `🎟️ Punching your ${year} ticket and dimming the cinema lights...`,
        `✨ Gathering late-night chats, favorite words, and ${year} highlights...`,
        `💖 Warming up the story projector for you two...`
    ];
    let lineIdx = 0;
    showStatus(loadingLines[0]);

    const loadingTimer = setInterval(() => {
        lineIdx = (lineIdx + 1) % loadingLines.length;
        showStatus(loadingLines[lineIdx]);
    }, 1300);

    try {
        const response = await fetch(`/api/recap?year=${year}`);
        clearInterval(loadingTimer);
        if (!response.ok) throw new Error("Could not construct recap summaries.");
        state.recap.data = await response.json();

        hideStatus();

        // Show modal and start slideshow
        const modal = document.querySelector("#wrapped-modal");
        modal.style.display = "flex";
        document.body.style.overflow = "hidden"; // disable body scrolling

        initStoryCanvas();
        renderProgressSlots();
        loadSlideContent(0);
        startStoriesTimer();
        if (state.recap.totalSlides > 1 && state.recap.data) {
            const yr = state.recap.data.year || year;
            const nextKey = `${yr}:slide:1`;
            if (!state.slideGuardianCache[nextKey]) {
                fetchGuardianExplanation({
                    year: yr,
                    targetType: "slide",
                    targetKey: "1",
                    summary: buildSlideSummary(1, state.recap.data),
                    cacheKey: nextKey,
                    timeoutMs: 8000
                }).then((reply) => {
                    if (reply) state.slideGuardianCache[nextKey] = reply;
                }).catch(() => { });
            }
        }

        // Bind navigation zones and arrows
        document.querySelector("#zone-prev").onclick = prevSlide;
        document.querySelector("#zone-next").onclick = nextSlide;
        document.querySelector("#btn-prev-slide").onclick = prevSlide;
        document.querySelector("#btn-next-slide").onclick = nextSlide;
        document.querySelector("#btn-close-wrapped").onclick = closeWrappedStories;
        document.querySelector("#btn-cancel-stories").onclick = closeWrappedStories;

        // Enter Chamber Menu button link inside Wrapped Slide 7
        document.querySelector("#btn-enter-chamber-hub").onclick = () => {
            closeWrappedStories();
            enterChamber(year);
        };

        // Pause auto-advance while hovering, touching, or scrolling the AI Love Letter parchment
        const parchment = document.querySelector(".ai-parchment-scroll");
        const scrollBtn = document.querySelector("#btn-scroll-letter");
        if (parchment) {
            parchment.onmouseenter = () => { state.recap.isPaused = true; };
            parchment.onmouseleave = () => { state.recap.isPaused = false; };
            parchment.ontouchstart = () => { state.recap.isPaused = true; };
            parchment.ontouchend = () => { state.recap.isPaused = false; };
            parchment.onscroll = () => {
                updateLetterScrollButton(parchment);
                if (state.recap.programmaticScroll) {
                    state.recap.programmaticScroll = false;
                    return;
                }
                const nearBottom = parchment.scrollTop + parchment.clientHeight >= parchment.scrollHeight - 16;
                state.recap.autoScroll = nearBottom;
                state.recap.isPaused = true;
                clearTimeout(state.recap.scrollPauseTimer);
                state.recap.scrollPauseTimer = setTimeout(() => {
                    if (!parchment.matches(":hover")) state.recap.isPaused = false;
                }, 2500);
            };
        }

        if (scrollBtn && parchment) {
            scrollBtn.onclick = (e) => {
                e.stopPropagation();
                const nearBottom = parchment.scrollTop + parchment.clientHeight >= parchment.scrollHeight - 16;
                state.recap.isPaused = true;
                clearTimeout(state.recap.scrollPauseTimer);
                state.recap.scrollPauseTimer = setTimeout(() => {
                    if (!parchment.matches(":hover")) state.recap.isPaused = false;
                }, 2500);

                if (nearBottom) {
                    state.recap.autoScroll = false;
                    parchment.scrollTo({ top: 0, behavior: "smooth" });
                } else {
                    parchment.scrollBy({ top: 180, behavior: "smooth" });
                }
            };
        }

        document.onkeydown = handleWrappedKeydown;
    } catch (err) {
        clearInterval(loadingTimer);
        showStatus(err.message, true);
    }
}

function closeWrappedStories() {
    clearInterval(state.recap.interval);
    cancelAnimationFrame(state.recap.progressRaf);
    clearInterval(state.recap.typeInterval);
    clearTimeout(state.recap.scrollPauseTimer);
    clearTimeout(state.wrappedGuardianTimer);
    cancelAnimationFrame(state.recap.animFrame);

    document.querySelector("#wrapped-modal").style.display = "none";
    document.body.style.overflow = ""; // enable scrolling

    document.onkeydown = null;
    state.recap.activeYear = null;
    state.recap.isPaused = false;
    state.recap.autoScroll = true;
    state.recap.typeCompleted = true;
}

function handleWrappedKeydown(e) {
    if (!state.recap.activeYear) return;
    if (e.key === "Escape") {
        closeWrappedStories();
        return;
    }
    if (e.key === "ArrowLeft") {
        prevSlide();
        return;
    }
    if (e.key === "ArrowRight") {
        nextSlide();
        return;
    }
    if (state.recap.currentSlide === 5) {
        const parchment = document.querySelector(".ai-parchment-scroll");
        if (!parchment) return;
        if (e.key === "ArrowDown" || e.key === "PageDown") {
            e.preventDefault();
            state.recap.autoScroll = false;
            parchment.scrollBy({ top: e.key === "PageDown" ? 240 : 80, behavior: "smooth" });
        } else if (e.key === "ArrowUp" || e.key === "PageUp") {
            e.preventDefault();
            state.recap.autoScroll = false;
            parchment.scrollBy({ top: e.key === "PageUp" ? -240 : -80, behavior: "smooth" });
        }
    }
}

function updateLetterScrollButton(parchment) {
    const btn = document.querySelector("#btn-scroll-letter");
    if (!btn || !parchment) return;
    const hasOverflow = parchment.scrollHeight > parchment.clientHeight + 8;
    btn.hidden = !hasOverflow;
    if (!hasOverflow) return;
    const nearBottom = parchment.scrollTop + parchment.clientHeight >= parchment.scrollHeight - 16;
    btn.textContent = nearBottom ? "↑ Top" : "↓ Scroll";
}

function initStoryCanvas() {
    const canvas = document.querySelector("#wrapped-bg-canvas");
    state.recap.canvas = canvas;
    state.recap.ctx = canvas.getContext("2d");

    const resize = () => {
        if (!state.recap.canvas) return;
        state.recap.canvas.width = window.innerWidth;
        state.recap.canvas.height = window.innerHeight;
    };
    if (!state.recap.resizeBound) {
        window.addEventListener("resize", resize);
        state.recap.resizeBound = true;
    }
    resize();

    // Populate particles
    state.recap.particles = [];
    for (let i = 0; i < 35; i++) {
        state.recap.particles.push({
            x: Math.random() * canvas.width,
            y: Math.random() * canvas.height,
            size: Math.random() * 4 + 2,
            speedY: Math.random() * -0.5 - 0.2,
            color: Math.random() > 0.5 ? "rgba(217, 30, 91, 0.25)" : "rgba(144, 12, 63, 0.25)",
            blur: Math.random() * 5
        });
    }

    animateCanvas();
}

function animateCanvas() {
    const { canvas, ctx, particles } = state.recap;
    if (!canvas) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Draw background cherry gradient
    const grad = ctx.createRadialGradient(canvas.width / 2, canvas.height / 2, 50, canvas.width / 2, canvas.height / 2, canvas.width);
    grad.addColorStop(0, "#220710");
    grad.addColorStop(1, "#0a0104");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Draw particles
    particles.forEach(p => {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.shadowBlur = p.blur;
        ctx.shadowColor = p.color;
        ctx.fillStyle = p.color;
        ctx.fill();

        p.y += p.speedY;
        if (p.y < -10) {
            p.y = canvas.height + 10;
            p.x = Math.random() * canvas.width;
        }
    });

    state.recap.animFrame = requestAnimationFrame(animateCanvas);
}

function renderProgressSlots() {
    const barsContainer = document.querySelector("#wrapped-progress-bars");
    barsContainer.replaceChildren();

    for (let i = 0; i < state.recap.totalSlides; i++) {
        const slot = document.createElement("div");
        slot.className = "progress-bar-slot";
        slot.id = `slot-${i}`;
        slot.setAttribute("role", "button");
        slot.setAttribute("aria-label", `Go to story slide ${i + 1}`);
        slot.addEventListener("click", (e) => {
            e.stopPropagation();
            state.recap.currentSlide = i;
            loadSlideContent(i);
            startStoriesTimer();
        });

        const fill = document.createElement("div");
        fill.className = "progress-bar-fill";
        slot.appendChild(fill);

        barsContainer.appendChild(slot);
    }
}

function getSlideDuration(slideIndex) {
    if (slideIndex === 0) return 7500;
    // Give the AI Love Letter full typing time + 30s reading window so it never cuts off early
    if (slideIndex === 5) return Math.max(35000, state.recap.letterTypingMs + 30000);
    if (slideIndex === state.recap.totalSlides - 1) return 15000;
    return 10000;
}

function startStoriesTimer() {
    clearInterval(state.recap.interval);
    cancelAnimationFrame(state.recap.progressRaf);

    const current = state.recap.currentSlide;
    const duration = getSlideDuration(current);
    let elapsed = 0;
    let lastTime = performance.now();

    for (let i = 0; i < state.recap.totalSlides; i++) {
        const slot = document.querySelector(`#slot-${i}`);
        const fill = slot ? slot.querySelector(".progress-bar-fill") : null;
        if (!slot || !fill) continue;

        slot.classList.remove("viewed", "active");
        if (i < current) {
            slot.classList.add("viewed");
            fill.style.transform = "scaleX(1)";
        } else if (i === current) {
            slot.classList.add("active");
            fill.style.transform = "scaleX(0)";
        } else {
            fill.style.transform = "scaleX(0)";
        }
    }

    const activeFill = document.querySelector(`#slot-${current} .progress-bar-fill`);
    const tick = (now) => {
        if (!state.recap.activeYear || state.recap.currentSlide !== current) return;
        const delta = Math.min(100, Math.max(0, now - lastTime));
        lastTime = now;

        if (!state.recap.isPaused) {
            elapsed += delta;
        }

        let progress = Math.min(1, elapsed / duration);
        // Never advance off the AI Love Letter slide before typing completes
        if (current === 5 && !state.recap.typeCompleted && progress >= 0.96) {
            progress = 0.96;
        }

        if (activeFill) {
            activeFill.style.transform = `scaleX(${progress.toFixed(4)})`;
        }

        if (progress < 1 || (current === 5 && !state.recap.typeCompleted)) {
            state.recap.progressRaf = requestAnimationFrame(tick);
        } else if (current < state.recap.totalSlides - 1) {
            nextSlide();
        }
    };

    state.recap.progressRaf = requestAnimationFrame(tick);
}

function nextSlide() {
    if (state.recap.currentSlide < state.recap.totalSlides - 1) {
        state.recap.currentSlide++;
        loadSlideContent(state.recap.currentSlide);
        startStoriesTimer();
    }
}

function prevSlide() {
    if (state.recap.currentSlide > 0) {
        state.recap.currentSlide--;
        loadSlideContent(state.recap.currentSlide);
        startStoriesTimer();
    }
}

function loadSlideContent(index) {
    clearInterval(state.recap.typeInterval);
    clearTimeout(state.recap.scrollPauseTimer);
    state.recap.isPaused = false;
    state.recap.typeCompleted = index !== 5;

    document.querySelectorAll(".story-slide").forEach(slide => {
        if (parseInt(slide.getAttribute("data-slide-index")) === index) {
            slide.classList.add("active");
        } else {
            slide.classList.remove("active");
        }
    });

    const data = state.recap.data;
    if (!data) return;

    explainSlideWithGuardian(index, data);

    switch (index) {
        case 0: // Cover
            document.querySelector("#slide-year-val").textContent = data.year;
            break;
        case 1: // Stats
            document.querySelector("#wrapped-total-msg").textContent = numberFormat(data.total_messages);
            document.querySelectorAll(".year-placeholder").forEach(el => el.textContent = data.year);
            renderWrappedMonthlyChart(data.monthly);
            break;
        case 2: // Peak hour clock
            renderWrappedClock(data.hourly);
            break;
        case 3: // Word cloud
            renderWrappedWordsCloud(data.top_words);
            break;
        case 4: // Personas
            renderWrappedPersonas(data);
            break;
        case 5: // AI letter scroll
            typewriteScrollText(data.ai_recap);
            break;
    }
}

function renderWrappedMonthlyChart(monthly = {}) {
    const container = document.querySelector("#wrapped-monthly-bars");
    container.replaceChildren();

    const maxVal = Math.max(...Object.values(monthly), 1);

    Object.keys(monthly).sort().forEach(m => {
        const count = monthly[m];
        const pct = (count / maxVal) * 100;

        const col = document.createElement("div");
        col.className = "wrapped-month-col";

        const bar = document.createElement("div");
        bar.className = "wrapped-month-bar";
        bar.style.height = "0%";
        col.append(bar);

        const label = document.createElement("span");
        label.className = "wrapped-month-label";
        label.textContent = MONTH_NAMES[m] || m;
        col.append(label);

        container.appendChild(col);
        setTimeout(() => {
            bar.style.height = `${Math.max(pct, 4)}%`;
        }, 100);
    });
}

function renderWrappedClock(hourly = {}) {
    let peakHour = "00";
    let peakVal = -1;

    for (const [h, count] of Object.entries(hourly)) {
        if (count > peakVal) {
            peakVal = count;
            peakHour = h;
        }
    }

    const hourInt = parseInt(peakHour, 10);
    const textTime = `${peakHour.padStart(2, '0')}:00`;
    document.querySelector("#wrapped-peak-hour-text").textContent = textTime;

    const hrRotation = hourInt * 30;
    document.querySelector("#clock-hand-hour").style.transform = `rotate(${hrRotation}deg)`;
    document.querySelector("#clock-hand-min").style.transform = `rotate(0deg)`;
}

function renderWrappedWordsCloud(words = []) {
    const cloud = document.querySelector("#wrapped-words-cloud");
    cloud.replaceChildren();

    if (words.length === 0) {
        cloud.innerHTML = `<p class="empty-state" style="padding-top: 100px;">No typical words found.</p>`;
        return;
    }

    const parentW = cloud.clientWidth || 360;
    const parentH = cloud.clientHeight || 240;

    const cols = 3;
    const rows = 5;
    const colW = parentW / cols;
    const rowH = parentH / rows;

    words.slice(0, cols * rows).forEach((w, idx) => {
        const span = document.createElement("span");
        span.className = "cloud-word";
        span.textContent = w.word;

        const size = Math.max(12, 24 - idx * 1.1);
        span.style.fontSize = `${size}px`;
        span.style.lineHeight = "1.15";
        span.style.whiteSpace = "nowrap";

        const colors = ["#ff85a1", "#ffccd5", "#ffbe0b", "#ffb703", "#ffffff", "#f3cbd2"];
        span.style.color = colors[idx % colors.length];

        const colIdx = idx % cols;
        const rowIdx = Math.floor(idx / cols);

        const x = colIdx * colW + colW / 2;
        const y = rowIdx * rowH + rowH / 2;

        span.style.left = `${x}px`;
        span.style.top = `${y}px`;
        span.style.transform = "translate(-50%, -50%)";

        cloud.appendChild(span);
    });
}

function renderWrappedPersonas(data) {
    const countA = data.top_senders[0]?.msg_count || 0;
    const nameA = data.top_senders[0]?.sender || "Fakhri";
    const countB = data.top_senders[1]?.msg_count || 0;
    const nameB = data.top_senders[1]?.sender || "Ciciiii";

    const avatarA = (nameA.toLowerCase().startsWith("f")) ? "🧔" : "👩";
    const avatarB = (nameB.toLowerCase().startsWith("f")) ? "🧔" : "👩";

    document.querySelector("#wrapped-sender-name-a").textContent = nameA;
    document.querySelector("#wrapped-sender-count-a").textContent = numberFormat(countA);
    document.querySelector(".wrapper-card-a .card-avatar").textContent = avatarA;

    document.querySelector("#wrapped-sender-name-b").textContent = nameB;
    document.querySelector("#wrapped-sender-count-b").textContent = numberFormat(countB);
    document.querySelector(".wrapper-card-b .card-avatar").textContent = avatarB;
}

function typewriteScrollText(rawMarkdown = "") {
    const parchment = document.querySelector(".ai-parchment-scroll");
    const textDiv = document.querySelector("#wrapped-ai-recap-text");
    textDiv.replaceChildren();

    const formattedHtml = parseGrowthMarkdown(rawMarkdown);
    const tempDiv = document.createElement("div");
    tempDiv.innerHTML = formattedHtml;
    const fullText = tempDiv.innerHTML;
    const visibleLength = (tempDiv.textContent || "").length;

    let charIndex = 0;
    const charsPerTick = 3;
    const tickMs = 15;
    const openTags = [];
    const voidTags = new Set(["br", "hr", "img", "input", "meta", "link"]);

    clearInterval(state.recap.typeInterval);
    state.recap.typeCompleted = false;
    state.recap.autoScroll = true;
    state.recap.letterTypingMs = Math.ceil((visibleLength / charsPerTick) * tickMs);
    if (parchment) {
        state.recap.programmaticScroll = true;
        parchment.scrollTop = 0;
        updateLetterScrollButton(parchment);
    }

    if (!fullText.length) {
        state.recap.typeCompleted = true;
        return;
    }

    state.recap.typeInterval = setInterval(() => {
        if (charIndex < fullText.length) {
            let advanced = 0;
            while (charIndex < fullText.length && advanced < charsPerTick) {
                if (fullText[charIndex] === '<') {
                    const closeIndex = fullText.indexOf('>', charIndex);
                    if (closeIndex === -1) {
                        charIndex = fullText.length;
                        break;
                    }
                    const tagStr = fullText.slice(charIndex + 1, closeIndex).trim();
                    if (tagStr.startsWith('/')) {
                        openTags.pop();
                    } else if (!tagStr.endsWith('/')) {
                        const tagName = tagStr.split(/\s+/)[0].toLowerCase();
                        if (tagName && !voidTags.has(tagName)) {
                            openTags.push(tagName);
                        }
                    }
                    charIndex = closeIndex + 1;
                } else if (fullText[charIndex] === '&') {
                    const semiIndex = fullText.indexOf(';', charIndex);
                    charIndex = (semiIndex !== -1 && semiIndex - charIndex < 12) ? semiIndex + 1 : charIndex + 1;
                    advanced++;
                } else {
                    charIndex++;
                    advanced++;
                }
            }
            const closingSuffix = openTags.slice().reverse().map(t => `</${t}>`).join("");
            textDiv.innerHTML = fullText.substring(0, charIndex) + closingSuffix;
            if (parchment) {
                if (state.recap.autoScroll) {
                    state.recap.programmaticScroll = true;
                    parchment.scrollTop = parchment.scrollHeight;
                }
                updateLetterScrollButton(parchment);
            }
        } else {
            clearInterval(state.recap.typeInterval);
            state.recap.typeCompleted = true;
            if (parchment) updateLetterScrollButton(parchment);
        }
    }, tickMs);
}

// ==========================================================================
// 4. CHAMBER STATS PANEL (View detailed Year Stats inside Chamber)
// ==========================================================================

async function loadChamberStats() {
    const year = state.selectedYear;
    document.querySelector("#recap-tab-title").textContent = `${year} Stats Recap`;

    showStatus(`Loading statistical dashboard for ${year}...`);
    try {
        const data = await fetchJsonCached(`/api/recap?year=${encodeURIComponent(year)}`);

        renderChamberDashboard(data);
        hideStatus();
    } catch (err) {
        showStatus(err.message, true);
    }
}

function renderChamberDashboard(data) {
    // 1. Top Cards
    document.querySelector("#recap-msg-count").textContent = numberFormat(data.total_messages);

    const best = data.top_senders[0];
    document.querySelector("#recap-top-sender").textContent = best ? `${best.sender} (${numberFormat(best.msg_count)})` : "-";

    let maxMonthVal = -1;
    let busiestMonthName = "-";
    for (const [mKey, val] of Object.entries(data.monthly || {})) {
        if (val > maxMonthVal) {
            maxMonthVal = val;
            busiestMonthName = MONTH_NAMES[mKey] || mKey;
        }
    }
    document.querySelector("#recap-active-month").textContent = maxMonthVal > 0 ? `${busiestMonthName} (${numberFormat(maxMonthVal)})` : "-";

    // 2. Monthly Chart
    const mChart = document.querySelector("#recap-monthly-chart");
    if (mChart) {
        mChart.replaceChildren();
        const monthly = data.monthly || {};
        const maxMonthMsg = Math.max(...Object.values(monthly), 1);

        Object.keys(monthly).sort().forEach(m => {
            const count = monthly[m];
            const pct = (count / maxMonthMsg) * 100;

            const wrapper = document.createElement("div");
            wrapper.className = "chart-bar-wrapper";

            const bar = document.createElement("div");
            bar.className = "chart-bar";
            bar.style.height = `${Math.max(pct, 4)}%`;

            const tooltip = document.createElement("span");
            tooltip.className = "chart-tooltip";
            tooltip.textContent = `${numberFormat(count)} messages`;
            bar.appendChild(tooltip);

            const label = document.createElement("span");
            label.className = "bar-label";
            label.textContent = MONTH_NAMES[m] || m;

            wrapper.append(bar, label);
            mChart.appendChild(wrapper);
        });
    }

    // 3. Hourly Chart
    const hChart = document.querySelector("#recap-hourly-chart");
    if (hChart) {
        hChart.replaceChildren();
        const hourly = data.hourly || {};
        const maxHourMsg = Math.max(...Object.values(hourly), 1);

        Object.keys(hourly).sort().forEach(h => {
            const count = hourly[h];
            const pct = (count / maxHourMsg) * 100;

            const wrapper = document.createElement("div");
            wrapper.className = "hourly-bar-wrapper";

            const bar = document.createElement("div");
            bar.className = "hourly-bar";
            bar.style.height = `${Math.max(pct, 4)}%`;

            const tooltip = document.createElement("span");
            tooltip.className = "chart-tooltip";
            tooltip.textContent = `${h}:00 - ${numberFormat(count)} messages`;
            bar.appendChild(tooltip);

            const label = document.createElement("span");
            label.className = "bar-label";
            if (parseInt(h, 10) % 4 === 0) {
                label.textContent = `${h}h`;
            }

            wrapper.append(bar, label);
            hChart.appendChild(wrapper);
        });
    }

    // 4. Top Words List (trimmed duplicate word cloud)
    const wordsList = document.querySelector("#recap-words-list");
    if (wordsList) {
        wordsList.replaceChildren();
        (data.top_words || []).slice(0, 10).forEach((w, idx) => {
            const item = document.createElement("div");
            item.className = "ranking-item";
            item.innerHTML = `
                <div class="rank-left">
                    <span class="rank-number">#${idx + 1}</span>
                    <span class="rank-name">${escapeHtml(w.word)}</span>
                </div>
                <span class="rank-count">${numberFormat(w.count)} times</span>
            `;
            wordsList.appendChild(item);
        });
    }

    // 5. AI text summary
    document.querySelector("#recap-ai-text").innerHTML = parseGrowthMarkdown(data.ai_recap);

    if (state.currentTab === "dashboard") {
        explainPageWithGuardian("dashboard", {
            total_messages: data.total_messages,
            top_sender: best ? best.sender : null,
            busiest_month: maxMonthVal > 0 ? busiestMonthName : null
        });
    }
}

// ==========================================================================
// 5. MODULE: SCRAPBOOK (Google Drive 2-level Folder Browser + Lightbox)
// ==========================================================================

function initScrapbook() {
    const refreshBtn = document.querySelector("#btn-drive-refresh");
    if (refreshBtn) {
        refreshBtn.addEventListener("click", () => loadMemories(true));
    }
    initDriveLightbox();
}

function initDriveLightbox() {
    if (state.scrapbook.lightboxBound) return;
    const modal = document.querySelector("#drive-lightbox");
    if (!modal) return;
    state.scrapbook.lightboxBound = true;

    const closeBtn = document.querySelector("#drive-lightbox-close");
    const backdrop = document.querySelector("#drive-lightbox-backdrop");
    const prevBtn = document.querySelector("#drive-lightbox-prev");
    const nextBtn = document.querySelector("#drive-lightbox-next");

    if (closeBtn) closeBtn.addEventListener("click", closeDriveLightbox);
    if (backdrop) backdrop.addEventListener("click", closeDriveLightbox);
    if (prevBtn) prevBtn.addEventListener("click", () => stepDriveLightbox(-1));
    if (nextBtn) nextBtn.addEventListener("click", () => stepDriveLightbox(1));

    document.addEventListener("keydown", (e) => {
        if (modal.hidden) return;
        if (e.key === "Escape") {
            closeDriveLightbox();
        } else if (e.key === "ArrowLeft") {
            stepDriveLightbox(-1);
        } else if (e.key === "ArrowRight") {
            stepDriveLightbox(1);
        }
    });
}

function openDriveLightbox(items, startIndex = 0) {
    const modal = document.querySelector("#drive-lightbox");
    if (!modal || !Array.isArray(items) || items.length === 0) return;

    state.scrapbook.lightboxItems = items;
    state.scrapbook.lightboxIndex = Math.max(0, Math.min(startIndex, items.length - 1));
    modal.hidden = false;
    document.body.style.overflow = "hidden";
    renderDriveLightbox();
}

function stepDriveLightbox(delta) {
    const items = state.scrapbook.lightboxItems;
    if (!items || items.length <= 1) return;
    state.scrapbook.lightboxIndex = (state.scrapbook.lightboxIndex + delta + items.length) % items.length;
    renderDriveLightbox();
}

function closeDriveLightbox() {
    const modal = document.querySelector("#drive-lightbox");
    const mediaWrap = document.querySelector("#drive-lightbox-media");
    if (modal) modal.hidden = true;
    if (mediaWrap) mediaWrap.replaceChildren();
    document.body.style.overflow = "";
    state.scrapbook.lightboxItems = [];
}

function renderDriveLightbox() {
    const items = state.scrapbook.lightboxItems;
    const idx = state.scrapbook.lightboxIndex;
    const item = items[idx];
    if (!item) return;

    const mediaWrap = document.querySelector("#drive-lightbox-media");
    const titleEl = document.querySelector("#drive-lightbox-title");
    const dateEl = document.querySelector("#drive-lightbox-date");
    const counterEl = document.querySelector("#drive-lightbox-counter");
    const prevBtn = document.querySelector("#drive-lightbox-prev");
    const nextBtn = document.querySelector("#drive-lightbox-next");

    if (mediaWrap) {
        mediaWrap.replaceChildren();
        const url = `/api/drive-media/${encodeURIComponent(item.id)}`;
        if (item.is_video) {
            const video = document.createElement("video");
            video.src = url;
            video.controls = true;
            video.autoplay = true;
            video.playsInline = true;
            video.preload = "metadata";
            video.addEventListener("error", () => {
                mediaWrap.innerHTML = `<div class="empty-heart" style="padding: 48px 64px; font-size: 1.1rem; opacity: 0.78;">Video unavailable</div>`;
            }, { once: true });
            mediaWrap.appendChild(video);
        } else {
            const img = document.createElement("img");
            img.src = url;
            img.alt = item.momentTitle || item.name || "Memory photo";
            img.decoding = "async";
            img.addEventListener("error", () => {
                mediaWrap.innerHTML = `<div class="empty-heart" style="padding: 48px 64px; font-size: 1.1rem; opacity: 0.78;">Image unavailable</div>`;
            }, { once: true });
            mediaWrap.appendChild(img);
        }
    }

    if (titleEl) titleEl.textContent = item.momentTitle || item.name || "";
    if (dateEl) dateEl.textContent = item.dateLabel || "";
    if (counterEl) counterEl.textContent = `${idx + 1} / ${items.length}`;
    if (prevBtn) prevBtn.hidden = items.length <= 1;
    if (nextBtn) nextBtn.hidden = items.length <= 1;
}

function stopScrapbookSummary() {
    if (!state.scrapbook) return;
    if (state.scrapbook.summaryTimer) {
        clearInterval(state.scrapbook.summaryTimer);
        state.scrapbook.summaryTimer = null;
    }
}

function updateDriveSyncBadge(manifest) {
    const badge = document.querySelector("#drive-sync-badge");
    const text = document.querySelector("#drive-sync-text");
    if (!badge || !text) return;

    if (!manifest || !manifest.configured) {
        badge.classList.add("warn");
        text.textContent = "Drive not connected yet";
        return;
    }
    if (manifest.error) {
        badge.classList.add("warn");
        text.textContent = manifest.total_items
            ? `Synced from our Drive · ${numberFormat(manifest.total_items)} items (refresh failed)`
            : "Drive sync unavailable";
        return;
    }
    badge.classList.remove("warn");
    const countLabel = manifest.total_items
        ? ` · ${numberFormat(manifest.total_items)} ${manifest.total_items === 1 ? "item" : "items"}`
        : "";
    text.textContent = manifest.refreshing
        ? `Syncing from our Drive...${countLabel}`
        : `Synced from our Drive${countLabel}`;
}

function formatDriveCount(count, videoCount = 0) {
    if (videoCount > 0 && count > videoCount) {
        const photos = count - videoCount;
        return `${photos} ${photos === 1 ? "photo" : "photos"}, ${videoCount} ${videoCount === 1 ? "video" : "videos"}`;
    }
    if (videoCount > 0 && count === videoCount) {
        return `${videoCount} ${videoCount === 1 ? "video" : "videos"}`;
    }
    return `${count} ${count === 1 ? "photo" : "photos"}`;
}

function renderDriveChapters(manifest) {
    const pillsEl = document.querySelector("#drive-chapters-pills");
    const momentsEl = document.querySelector("#drive-moments-container");
    const emptyEl = document.querySelector("#empty-memories-state");
    const emptyTitle = document.querySelector("#empty-memories-title");
    const emptyDesc = document.querySelector("#empty-memories-desc");
    if (!pillsEl || !momentsEl || !emptyEl) return;

    pillsEl.replaceChildren();
    momentsEl.replaceChildren();

    if (!manifest || !manifest.configured) {
        momentsEl.hidden = true;
        emptyEl.hidden = false;
        if (emptyTitle) emptyTitle.textContent = "Connect Google Drive to view our scrapbook";
        if (emptyDesc) {
            emptyDesc.textContent = "Set GOOGLE_DRIVE_FOLDER_ID and GOOGLE_SERVICE_ACCOUNT_JSON in .env, then refresh this page.";
        }
        return;
    }

    const allChapters = Array.isArray(manifest.chapters) ? manifest.chapters : [];
    // Show chapters matching the active year plus non-month special chapters (like Graduation)
    let chapters = allChapters;
    if (state.selectedYear) {
        const yrInt = parseInt(state.selectedYear, 10);
        const filtered = allChapters.filter(ch => !ch.is_month || ch.year === null || ch.year === yrInt);
        if (filtered.length > 0) chapters = filtered;
    }

    if (chapters.length === 0) {
        momentsEl.hidden = true;
        emptyEl.hidden = false;
        if (emptyTitle) emptyTitle.textContent = manifest.error ? "Could not load Drive folders" : "No folders found yet";
        if (emptyDesc) {
            emptyDesc.textContent = manifest.error
                ? manifest.error
                : "Add month or chapter folders inside your shared Google Drive Photos folder and click Refresh.";
        }
        return;
    }

    emptyEl.hidden = true;
    momentsEl.hidden = false;

    const validIds = new Set(chapters.map(c => c.id));
    if (!state.scrapbook.activeChapterId || !validIds.has(state.scrapbook.activeChapterId)) {
        state.scrapbook.activeChapterId = chapters[0].id;
    }

    chapters.forEach(ch => {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "drive-chapter-pill"
            + (ch.is_month ? "" : " special")
            + (ch.id === state.scrapbook.activeChapterId ? " active" : "");
        pill.setAttribute("data-chapter-id", ch.id);
        pill.innerHTML = `<span>${escapeHtml(ch.label)}</span>`
            + (ch.count ? `<span class="drive-chapter-pill-count">${numberFormat(ch.count)}</span>` : "");
        pill.addEventListener("click", () => {
            state.scrapbook.activeChapterId = ch.id;
            pillsEl.querySelectorAll(".drive-chapter-pill").forEach(btn => {
                btn.classList.toggle("active", btn.getAttribute("data-chapter-id") === ch.id);
            });
            renderDriveMoments(ch);
            if (state.currentTab === "scrapbook") {
                explainPageWithGuardian("scrapbook", {
                    memory_count: ch.count || 0
                });
            }
        });
        pillsEl.appendChild(pill);
    });

    const activeChapter = chapters.find(c => c.id === state.scrapbook.activeChapterId) || chapters[0];
    renderDriveMoments(activeChapter);
}

function renderDriveMoments(chapter) {
    const container = document.querySelector("#drive-moments-container");
    const emptyEl = document.querySelector("#empty-memories-state");
    const emptyTitle = document.querySelector("#empty-memories-title");
    const emptyDesc = document.querySelector("#empty-memories-desc");
    if (!container) return;

    container.replaceChildren();
    const moments = (chapter && Array.isArray(chapter.moments)) ? chapter.moments : [];
    if (moments.length === 0) {
        container.hidden = true;
        if (emptyEl) {
            emptyEl.hidden = false;
            if (emptyTitle) emptyTitle.textContent = `No moments inside ${chapter?.label || "this chapter"} yet`;
            if (emptyDesc) emptyDesc.textContent = "Add a folder inside this chapter in Google Drive and click Refresh.";
        }
        return;
    }

    if (emptyEl) emptyEl.hidden = true;
    container.hidden = false;

    const chapterLightboxItems = [];
    moments.forEach(mo => {
        (mo.items || []).forEach(it => {
            chapterLightboxItems.push({
                ...it,
                momentTitle: mo.title,
                dateLabel: mo.date_label || ""
            });
        });
    });

    let runningIndex = 0;
    moments.forEach(mo => {
        const items = Array.isArray(mo.items) ? mo.items : [];
        const videoCount = items.filter(i => i.is_video).length;

        const section = document.createElement("section");
        section.className = "drive-moment-section";
        section.setAttribute("data-moment-id", mo.id);

        const header = document.createElement("header");
        header.className = "drive-moment-header";
        header.innerHTML = `
            <div class="drive-moment-title-group">
                <h2 class="drive-moment-title">${escapeHtml(mo.title)}</h2>
                ${mo.date_label ? `<span class="drive-moment-date">${escapeHtml(mo.date_label)}</span>` : ""}
            </div>
            <span class="drive-moment-count">${escapeHtml(formatDriveCount(items.length, videoCount))}</span>
        `;
        section.appendChild(header);

        const grid = document.createElement("div");
        grid.className = "drive-polaroid-grid";

        items.forEach((item, idx) => {
            const lightboxIdx = runningIndex++;
            const card = document.createElement("button");
            card.type = "button";
            card.className = "drive-polaroid-card";
            const rot = (idx % 2 === 0 ? 1 : -1) * (0.6 + (idx % 3) * 0.65);
            card.style.setProperty("--rotation", `${rot.toFixed(2)}deg`);
            card.setAttribute("aria-label", `View ${mo.title} (${idx + 1})`);

            const frame = document.createElement("div");
            frame.className = "polaroid-frame";

            if (item.is_video) {
                frame.innerHTML = `
                    <div class="drive-video-placeholder">
                        <span class="drive-video-play-icon" aria-hidden="true">&#9654;</span>
                        <span class="drive-video-label">Video</span>
                    </div>
                `;
            } else {
                const img = document.createElement("img");
                img.src = `/api/drive-media/${encodeURIComponent(item.id)}?size=thumb`;
                img.alt = mo.title || item.name || "Scrapbook photo";
                img.loading = "lazy";
                img.decoding = "async";
                img.addEventListener("error", () => {
                    if (!frame.dataset.fallbackApplied) {
                        frame.dataset.fallbackApplied = "1";
                        frame.innerHTML = `<div class="empty-heart" style="padding: 40px 0; font-size: 1rem; opacity: 0.72;" title="Media file unavailable">Media unavailable</div>`;
                    }
                }, { once: true });
                frame.appendChild(img);
            }

            const label = document.createElement("div");
            label.className = "polaroid-label";
            label.innerHTML = `<div class="polaroid-title">${escapeHtml(mo.title)}</div>`;

            card.append(frame, label);
            card.addEventListener("click", () => openDriveLightbox(chapterLightboxItems, lightboxIdx));
            grid.appendChild(card);
        });

        section.appendChild(grid);
        container.appendChild(section);
    });
}

function buildDriveSummaryData(manifest) {
    const allChapters = (manifest && Array.isArray(manifest.chapters)) ? manifest.chapters : [];
    let chapters = allChapters;
    if (state.selectedYear) {
        const yrInt = parseInt(state.selectedYear, 10);
        const filtered = allChapters.filter(ch => !ch.is_month || ch.year === null || ch.year === yrInt);
        if (filtered.length > 0) chapters = filtered;
    }

    const momentsList = [];
    let totalPhotos = 0;
    let totalVideos = 0;

    chapters.forEach(ch => {
        (ch.moments || []).forEach(mo => {
            const items = Array.isArray(mo.items) ? mo.items : [];
            const photoItem = items.find(i => !i.is_video) || null;
            const videos = items.filter(i => i.is_video).length;
            const photos = items.length - videos;
            totalPhotos += photos;
            totalVideos += videos;

            momentsList.push({
                chapterId: ch.id,
                chapterLabel: ch.label,
                momentId: mo.id,
                title: mo.title || "Moment",
                dateIso: mo.date_iso || "",
                dateLabel: mo.date_label || ch.label || "",
                count: items.length,
                photos,
                videos,
                thumbId: photoItem ? photoItem.id : null,
                isVideoOnly: !photoItem && videos > 0
            });
        });
    });

    const dated = momentsList
        .filter(m => m.dateIso)
        .sort((a, b) => a.dateIso.localeCompare(b.dateIso));

    return {
        chaptersCount: chapters.length,
        momentsCount: momentsList.length,
        totalPhotos,
        totalVideos,
        totalItems: totalPhotos + totalVideos,
        firstDate: dated.length ? dated[0].dateLabel : "",
        lastDate: dated.length ? dated[dated.length - 1].dateLabel : "",
        moments: momentsList
    };
}

function jumpToDriveMoment(chapterId, momentId) {
    const manifest = state.scrapbook.driveManifest;
    if (!manifest || !chapterId) return;
    state.scrapbook.activeChapterId = chapterId;
    const pillsEl = document.querySelector("#drive-chapters-pills");
    if (pillsEl) {
        pillsEl.querySelectorAll(".drive-chapter-pill").forEach(btn => {
            btn.classList.toggle("active", btn.getAttribute("data-chapter-id") === chapterId);
        });
    }
    const allChapters = Array.isArray(manifest.chapters) ? manifest.chapters : [];
    const targetChapter = allChapters.find(c => c.id === chapterId);
    if (targetChapter) {
        renderDriveMoments(targetChapter);
        if (momentId) {
            requestAnimationFrame(() => {
                const sec = document.querySelector(`.drive-moment-section[data-moment-id="${CSS.escape(momentId)}"]`);
                if (sec) {
                    sec.scrollIntoView({ behavior: "smooth", block: "start" });
                    sec.classList.add("moment-highlight-pulse");
                    setTimeout(() => sec.classList.remove("moment-highlight-pulse"), 1400);
                }
            });
        }
    }
}

function startScrapbookTimelineSummary(manifest) {
    stopScrapbookSummary();
    const box = document.querySelector("#scrapbook-timeline-summary");
    if (!box) return;

    const summary = buildDriveSummaryData(manifest);
    if (!manifest || !manifest.configured || summary.momentsCount === 0) {
        box.hidden = true;
        box.replaceChildren();
        return;
    }

    const prefersReducedMotion = Boolean(
        window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
    const yearLabel = state.selectedYear || "All Chapters";
    const spanText = summary.firstDate && summary.lastDate
        ? (summary.firstDate === summary.lastDate
            ? summary.firstDate
            : `${summary.firstDate} \u2192 ${summary.lastDate}`)
        : `${summary.chaptersCount} ${summary.chaptersCount === 1 ? "chapter" : "chapters"}`;

    const countParts = [];
    if (summary.totalPhotos > 0) {
        countParts.push(`${numberFormat(summary.totalPhotos)} ${summary.totalPhotos === 1 ? "photo" : "photos"}`);
    }
    if (summary.totalVideos > 0) {
        countParts.push(`${numberFormat(summary.totalVideos)} ${summary.totalVideos === 1 ? "video" : "videos"}`);
    }
    const mediaLabel = countParts.length ? countParts.join(" · ") : "0 items";

    const stripHtml = summary.moments.map((m, idx) => {
        const thumbHtml = m.thumbId
            ? `<img src="/api/drive-media/${encodeURIComponent(m.thumbId)}?size=thumb" alt="${escapeHtml(m.title)}" loading="lazy" decoding="async">`
            : `<span class="summary-strip-fallback">${m.isVideoOnly ? "&#9654;" : "&#128247;"}</span>`;
        return `
            <button type="button" class="summary-moment-chip ${idx === 0 ? "active" : ""}" data-step="${idx}" aria-label="Preview ${escapeHtml(m.title)}">
                <div class="summary-moment-thumb">${thumbHtml}</div>
                <div class="summary-moment-copy">
                    <span class="summary-moment-date">${escapeHtml(m.dateLabel || m.chapterLabel)}</span>
                    <strong>${escapeHtml(m.title)}</strong>
                    <small>${escapeHtml(formatDriveCount(m.count, m.videos))}</small>
                </div>
            </button>
        `;
    }).join("");

    box.hidden = false;
    box.innerHTML = `
        <div class="washi-tape gold-tape summary-frame-tape" aria-hidden="true"></div>
        <div class="summary-frame-head">
            <div class="summary-frame-heading">
                <span class="widget-badge">Summary Frame · ${escapeHtml(yearLabel)}</span>
                <h3>${numberFormat(summary.totalItems)} Captured ${summary.totalItems === 1 ? "Moment" : "Moments"} Across ${summary.momentsCount} ${summary.momentsCount === 1 ? "Outing" : "Outings"}</h3>
                <p class="panel-description">${escapeHtml(spanText)} · ${escapeHtml(mediaLabel)} · ${summary.chaptersCount} ${summary.chaptersCount === 1 ? "chapter" : "chapters"}</p>
            </div>
            <div class="summary-actions">
                <div class="summary-step-controls">
                    <button type="button" id="btn-summary-prev" class="summary-ctrl-btn" aria-label="Previous moment">&lsaquo; Prev</button>
                    <button type="button" id="btn-summary-pause" class="summary-ctrl-btn">${prefersReducedMotion ? "Play" : "Pause"}</button>
                    <button type="button" id="btn-summary-next" class="summary-ctrl-btn" aria-label="Next moment">Next &rsaquo;</button>
                </div>
            </div>
        </div>
        <div class="summary-progress-track">
            <div id="summary-progress-fill" class="summary-progress-fill"></div>
        </div>
        <div id="summary-featured-spotlight" class="summary-featured-spotlight"></div>
        <div class="summary-moments-strip" id="summary-moments-strip" aria-label="All captured moments">
            ${stripHtml}
        </div>
    `;

    // Attach one-shot error fallbacks on strip thumbnails
    box.querySelectorAll(".summary-moment-thumb img").forEach(img => {
        img.addEventListener("error", () => {
            const wrap = img.closest(".summary-moment-thumb");
            if (wrap && !wrap.dataset.fallbackApplied) {
                wrap.dataset.fallbackApplied = "1";
                wrap.innerHTML = `<span class="summary-strip-fallback" title="Thumbnail unavailable">&#128247;</span>`;
            }
        }, { once: true });
    });

    const steps = summary.moments.length;
    const stepMs = 4500;
    let currentStep = 0;
    let isPaused = prefersReducedMotion;

    const renderSpotlight = () => {
        const spotEl = box.querySelector("#summary-featured-spotlight");
        if (!spotEl) return;
        const m = summary.moments[currentStep];
        if (!m) {
            spotEl.hidden = true;
            return;
        }
        const mediaHtml = m.thumbId
            ? `<img src="/api/drive-media/${encodeURIComponent(m.thumbId)}?size=thumb" alt="${escapeHtml(m.title)}" loading="lazy" decoding="async">`
            : `<span class="spotlight-heart">${m.isVideoOnly ? "&#9654;" : "&#128247;"}</span>`;
        spotEl.hidden = false;
        spotEl.innerHTML = `
            <div class="spotlight-polaroid">
                <div class="spotlight-media">${mediaHtml}</div>
                <div class="spotlight-polaroid-cap">${escapeHtml(m.dateLabel || m.chapterLabel)}</div>
            </div>
            <div class="spotlight-copy">
                <span class="spotlight-eyebrow">Featured Moment · ${escapeHtml(m.chapterLabel)}</span>
                <h4>${escapeHtml(m.title)}</h4>
                <p class="spotlight-date">${escapeHtml(m.dateLabel || m.chapterLabel)} · ${escapeHtml(formatDriveCount(m.count, m.videos))}</p>
                <div class="spotlight-cta-row">
                    <button type="button" class="btn-secondary summary-jump-btn" id="btn-summary-jump">Jump to moment &rarr;</button>
                    <span class="summary-step-indicator">${currentStep + 1} / ${steps}</span>
                </div>
            </div>
        `;
        const spotImg = spotEl.querySelector(".spotlight-media img");
        if (spotImg) {
            spotImg.addEventListener("error", () => {
                const wrap = spotEl.querySelector(".spotlight-media");
                if (wrap && !wrap.dataset.fallbackApplied) {
                    wrap.dataset.fallbackApplied = "1";
                    wrap.innerHTML = `<span class="spotlight-heart" title="Media unavailable">&#128247;</span>`;
                }
            }, { once: true });
        }
        const jumpBtn = spotEl.querySelector("#btn-summary-jump");
        if (jumpBtn) {
            jumpBtn.addEventListener("click", () => jumpToDriveMoment(m.chapterId, m.momentId));
        }
    };

    const updateStep = (scrollChip = false) => {
        const pct = Math.min(100, Math.round(((currentStep + 1) / steps) * 100));
        const fill = box.querySelector("#summary-progress-fill");
        if (fill) fill.style.width = `${pct}%`;

        box.querySelectorAll(".summary-moment-chip").forEach((el, idx) => {
            const active = idx === currentStep;
            el.classList.toggle("active", active);
            el.classList.toggle("visited", idx < currentStep);
            if (active && scrollChip) {
                el.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
            }
        });
        renderSpotlight();
    };

    const pauseBtn = box.querySelector("#btn-summary-pause");
    const prevBtn = box.querySelector("#btn-summary-prev");
    const nextBtn = box.querySelector("#btn-summary-next");

    const scheduleAutoAdvance = () => {
        stopScrapbookSummary();
        if (isPaused || steps <= 1) return;
        state.scrapbook.summaryTimer = setInterval(() => {
            currentStep = (currentStep + 1) % steps;
            updateStep(false);
        }, stepMs);
    };

    if (pauseBtn) {
        pauseBtn.addEventListener("click", () => {
            isPaused = !isPaused;
            pauseBtn.textContent = isPaused ? "Resume" : "Pause";
            if (isPaused) {
                stopScrapbookSummary();
            } else {
                scheduleAutoAdvance();
            }
        });
    }

    if (prevBtn) {
        prevBtn.addEventListener("click", () => {
            currentStep = (currentStep - 1 + steps) % steps;
            updateStep(true);
            scheduleAutoAdvance();
        });
    }

    if (nextBtn) {
        nextBtn.addEventListener("click", () => {
            currentStep = (currentStep + 1) % steps;
            updateStep(true);
            scheduleAutoAdvance();
        });
    }

    box.querySelectorAll(".summary-moment-chip").forEach(el => {
        el.addEventListener("click", () => {
            const idx = parseInt(el.getAttribute("data-step"), 10);
            if (!isNaN(idx) && idx >= 0 && idx < steps) {
                currentStep = idx;
                updateStep(false);
                scheduleAutoAdvance();
            }
        });
    });

    updateStep(false);
    if (!isPaused) {
        scheduleAutoAdvance();
    }
}

async function loadMemories(forceRefresh = false) {
    const loading = document.querySelector("#loading-memories");
    const summaryEl = document.querySelector("#scrapbook-timeline-summary");
    const momentsEl = document.querySelector("#drive-moments-container");
    const emptyEl = document.querySelector("#empty-memories-state");
    const refreshBtn = document.querySelector("#btn-drive-refresh");

    stopScrapbookSummary();
    if (loading) loading.style.display = "flex";
    if (summaryEl) summaryEl.hidden = true;
    if (momentsEl) momentsEl.hidden = true;
    if (emptyEl) emptyEl.hidden = true;
    if (refreshBtn) {
        refreshBtn.disabled = true;
        refreshBtn.classList.add("spinning");
    }

    try {
        const res = forceRefresh
            ? await fetch("/api/drive/refresh", { method: "POST" })
            : await fetch("/api/drive/manifest");
        if (!res.ok) throw new Error("Could not load Drive scrapbook.");
        const manifest = await res.json();
        state.scrapbook.driveManifest = manifest;

        if (loading) loading.style.display = "none";
        updateDriveSyncBadge(manifest);
        startScrapbookTimelineSummary(manifest);
        renderDriveChapters(manifest);

        if (state.currentTab === "scrapbook" && typeof explainPageWithGuardian === "function") {
            explainPageWithGuardian("scrapbook", {
                memory_count: manifest.total_items || 0
            });
        }
    } catch (err) {
        if (loading) loading.style.display = "none";
        if (emptyEl) {
            emptyEl.hidden = false;
            const t = document.querySelector("#empty-memories-title");
            const d = document.querySelector("#empty-memories-desc");
            if (t) t.textContent = "Could not load scrapbook";
            if (d) d.textContent = err.message || "Please try refreshing in a moment.";
        }
        if (typeof showStatus === "function") {
            showStatus(err.message, true);
        }
    } finally {
        if (refreshBtn) {
            refreshBtn.disabled = false;
            refreshBtn.classList.remove("spinning");
        }
    }
}

// ==========================================================================
// 6. MODULE: GROWTH NOTEBOOK ( summarized markdown parser)
// ==========================================================================

async function fetchJsonCached(url) {
    if (Object.prototype.hasOwnProperty.call(state.endpointCache, url)) {
        return state.endpointCache[url];
    }
    if (state.inflightRequests[url]) {
        return state.inflightRequests[url];
    }
    const req = (async () => {
        try {
            const response = await fetch(url);
            if (!response.ok) throw new Error(`Request failed (${response.status})`);
            const data = await response.json();
            state.endpointCache[url] = data;
            return data;
        } finally {
            delete state.inflightRequests[url];
        }
    })();
    state.inflightRequests[url] = req;
    return req;
}

async function loadGrowthNotebook() {
    const loading = document.querySelector("#growth-loading");
    const content = document.querySelector("#growth-content");
    const entries = document.querySelector("#diary-entries");

    loading.style.display = "flex";
    content.hidden = true;

    try {
        const yearQuery = state.selectedYear ? `?year=${encodeURIComponent(state.selectedYear)}` : "";
        const growthUrl = `/api/growth${yearQuery}`;
        const data = await fetchJsonCached(growthUrl);

        entries.replaceChildren();

        const md = data.ai_growth || "";
        const isWarming = data.meta && data.meta.status === "warming";
        if (isWarming) {
            // Do not keep a partial/warming response pinned in client cache
            delete state.endpointCache[growthUrl];
        }
        if (!md.trim()) {
            entries.textContent = isWarming
                ? "Your Growth Notebook notes are still warming up. Please check back in a moment."
                : "Your notebook is currently empty. Start importing your chat memory to discover relationship lessons.";
        } else {
            entries.innerHTML = parseGrowthMarkdown(md);
            const closing = String(data.closing_note || "").trim();
            if (closing) {
                const noteWrap = document.createElement("div");
                noteWrap.className = "growth-closing-note";
                const heading = document.createElement("h3");
                heading.textContent = `Looking Back on ${state.selectedYear || "Our Year"}`;
                const bodyText = closing.replace(/^looking back on [^\n]+\n+/i, "").trim();
                const p = document.createElement("p");
                p.textContent = bodyText;
                noteWrap.append(heading, p);
                entries.appendChild(noteWrap);
            }
        }

        loading.style.display = "none";
        content.hidden = false;
        if (state.currentTab === "growth") {
            const entryCount = entries.querySelectorAll("h3").length;
            explainPageWithGuardian("growth", { entry_count: entryCount });
        }
    } catch (err) {
        showStatus(err.message, true);
        loading.style.display = "none";
    }
}

function parseGrowthMarkdown(markdownText) {
    if (!markdownText) return "";

    const lines = markdownText.split("\n");
    let html = "";
    let inList = false;

    for (let line of lines) {
        const trimmed = line.trim();
        if (!trimmed) {
            if (inList) {
                html += "</ul>";
                inList = false;
            }
            continue;
        }

        if (trimmed.startsWith("###")) {
            if (inList) {
                html += "</ul>";
                inList = false;
            }
            const headingText = trimmed.replace(/^###\s+/, "");
            html += `<h3>${escapeHtml(headingText)}</h3>`;
            continue;
        }

        if (trimmed.startsWith("##")) {
            if (inList) {
                html += "</ul>";
                inList = false;
            }
            const headingText = trimmed.replace(/^##\s+/, "");
            html += `<h3>${escapeHtml(headingText)}</h3>`;
            continue;
        }

        if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
            const content = trimmed.substring(2).trim();
            const lowerContent = content.toLowerCase();

            if (lowerContent.startsWith("**topic**") || lowerContent.startsWith("**topic:**")) {
                if (inList) {
                    html += "</ul>";
                    inList = false;
                }
                const topicText = content.replace(/^\*\*topic\*\*:\s*/i, "");
                html += `<p style="margin-bottom: 8px;"><strong>Topic:</strong> ${parseInlineMarkdown(topicText)}</p>`;
            }
            else if (lowerContent.includes("fakhri didn't like") || lowerContent.includes("fakhri did not like")) {
                if (inList) {
                    html += "</ul>";
                    inList = false;
                }
                const boldMatch = content.match(/^\*\*(.*?)\*\*:\s*(.*)/);
                if (boldMatch) {
                    html += `<p style="margin-bottom: 8px;"><strong>${escapeHtml(boldMatch[1])}:</strong> <span class="highlight-fakhri">${parseInlineMarkdown(boldMatch[2])}</span></p>`;
                } else {
                    html += `<p style="margin-bottom: 8px;"><span class="highlight-fakhri">${parseInlineMarkdown(content)}</span></p>`;
                }
            }
            else if (lowerContent.includes("ciciiii didn't like") || lowerContent.includes("ciciiii did not like")) {
                if (inList) {
                    html += "</ul>";
                    inList = false;
                }
                const boldMatch = content.match(/^\*\*(.*?)\*\*:\s*(.*)/);
                if (boldMatch) {
                    html += `<p style="margin-bottom: 8px;"><strong>${escapeHtml(boldMatch[1])}:</strong> <span class="highlight-ciciiii">${parseInlineMarkdown(boldMatch[2])}</span></p>`;
                } else {
                    html += `<p style="margin-bottom: 8px;"><span class="highlight-ciciiii">${parseInlineMarkdown(content)}</span></p>`;
                }
            }
            else if (lowerContent.includes("lesson") || lowerContent.includes("reminder") || lowerContent.includes("reminders")) {
                if (inList) {
                    html += "</ul>";
                    inList = false;
                }
                const boldMatch = content.match(/^\*\*(.*?)\*\*:\s*(.*)/);
                if (boldMatch) {
                    html += `<div class="lesson-block"><strong>${escapeHtml(boldMatch[1])}:</strong> ${parseInlineMarkdown(boldMatch[2])}</div>`;
                } else {
                    html += `<div class="lesson-block">${parseInlineMarkdown(content)}</div>`;
                }
            }
            else {
                if (!inList) {
                    html += "<ul style='margin-bottom: 14px; padding-left: 20px;'>";
                    inList = true;
                }
                html += `<li>${parseInlineMarkdown(content)}</li>`;
            }
        } else {
            if (inList) {
                html += "</ul>";
                inList = false;
            }
            const plainLower = trimmed.toLowerCase();
            if (/^the\s+moment\s*:/i.test(trimmed)) {
                const body = trimmed.replace(/^the\s+moment\s*:\s*/i, "");
                html += `<p class="growth-moment-line"><strong>The moment:</strong> ${parseInlineMarkdown(body)}</p>`;
            } else if (/^from\s+our\s+chat\s*:/i.test(trimmed)) {
                const body = trimmed.replace(/^from\s+our\s+chat\s*:\s*/i, "");
                html += `<p class="growth-chat-quote"><strong>From our chat:</strong> <span class="quote-italic">${parseInlineMarkdown(body)}</span></p>`;
            } else if (/^how\s+we\s+found\s+our\s+way\s+back\s*:/i.test(trimmed)) {
                const body = trimmed.replace(/^how\s+we\s+found\s+our\s+way\s+back\s*:\s*/i, "");
                html += `<p class="growth-repair-line"><strong>How we found our way back:</strong> ${parseInlineMarkdown(body)}</p>`;
            } else if (/^note\s+to\s+keep\s*:/i.test(trimmed)) {
                const body = trimmed.replace(/^note\s+to\s+keep\s*:\s*/i, "");
                html += `<div class="lesson-block growth-note-block"><strong>Note to keep:</strong> ${parseInlineMarkdown(body)}</div>`;
            } else if (/^context\s*\/?\s*receipt\s*:/i.test(trimmed)) {
                const body = trimmed.replace(/^context\s*\/?\s*receipt\s*:\s*/i, "");
                html += `<p class="receipt-block"><strong>Context / Receipt:</strong> ${parseInlineMarkdown(body)}</p>`;
            } else if (/^what fakhri didn't like\s*:/i.test(trimmed) || /^what fakhri did not like\s*:/i.test(trimmed)) {
                const body = trimmed.replace(/^what fakhri (?:didn't|did not) like\s*:\s*/i, "");
                html += `<p style="margin-bottom: 8px;"><strong>What Fakhri didn't like:</strong> <span class="highlight-fakhri">${parseInlineMarkdown(body)}</span></p>`;
            } else if (/^what ciciiii didn't like\s*:/i.test(trimmed) || /^what ciciiii did not like\s*:/i.test(trimmed)) {
                const body = trimmed.replace(/^what ciciiii (?:didn't|did not) like\s*:\s*/i, "");
                html += `<p style="margin-bottom: 8px;"><strong>What Ciciiii didn't like:</strong> <span class="highlight-ciciiii">${parseInlineMarkdown(body)}</span></p>`;
            } else if (/^our lesson\s*(?:&|and)\s*reminder\s*:/i.test(trimmed) || /^lesson\s*:/i.test(plainLower)) {
                const body = trimmed.replace(/^(?:our lesson\s*(?:&|and)\s*reminder|lesson)\s*:\s*/i, "");
                html += `<div class="lesson-block"><strong>Our Lesson &amp; Reminder:</strong> ${parseInlineMarkdown(body)}</div>`;
            } else {
                html += `<p style="margin-bottom: 14px;">${parseInlineMarkdown(trimmed)}</p>`;
            }
        }
    }

    if (inList) html += "</ul>";
    return html;
}

function parseInlineMarkdown(text) {
    return escapeHtml(text).replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
}

// ==========================================================================
// 7. MODULE: OUR TEXTING DYNAMICS (Personality & chat habit summaries)
// ==========================================================================

function initArena() {
    // No-op: Custom Word & Phrase Battle removed; dynamics load on tab open
}

async function loadArenaData() {
    const triviaBox = document.querySelector("#ai-trivia-text");
    try {
        const data = await fetchJsonCached("/api/trivia");

        triviaBox.innerHTML = parseGrowthMarkdown(data.ai_trivia || "No personality details summarized yet.");
    } catch (err) {
        triviaBox.textContent = "AI Analysis is currently offline.";
    }

    try {
        const yearQuery = state.selectedYear ? `?year=${encodeURIComponent(state.selectedYear)}` : "";
        const data = await fetchJsonCached(`/api/vs/personality${yearQuery}`);

        renderPredefinedTraits(data);
    } catch (err) {
        console.error("Could not construct personality metrics grids.");
    }

    if (state.currentTab === "arena") {
        explainPageWithGuardian("arena");
    }
}

function renderPredefinedTraits(data) {
    const renderBarGroup = (elemId, traitA, valA, labelA, traitB, valB, labelB, desc) => {
        const container = document.querySelector(`#${elemId}`);
        if (!container) return;

        const total = valA + valB || 1;
        const pctA = Math.round((valA / total) * 100);
        const pctB = Math.round((valB / total) * 100);

        const row = document.createElement("div");
        row.className = "trait-row";
        row.innerHTML = `
            <div class="trait-label-row">
                <span>${escapeHtml(labelA)} (${valA})</span>
                <span>${escapeHtml(labelB)} (${valB})</span>
            </div>
            <div class="trait-track">
                <div class="trait-fill-a" style="width: ${pctA}%"></div>
                <div class="trait-fill-b" style="width: ${pctB}%"></div>
            </div>
            <p class="trait-summary-desc">${escapeHtml(desc)}</p>
        `;
        container.appendChild(row);
    };

    const volume = data.volume || {};
    const habitsList = document.querySelector("#habits-list");
    habitsList.replaceChildren();

    renderBarGroup("habits-list",
        "A", volume.sender_a?.msg_count || 0, `${volume.sender_a?.sender || 'Fakhri'} texts`,
        "B", volume.sender_b?.msg_count || 0, `${volume.sender_b?.sender || 'Ciciiii'} texts`,
        "Comparing the total number of chats sent by each person over the entire memory."
    );
    renderBarGroup("habits-list",
        "A", Math.round(volume.sender_a?.avg_words || 0), `${volume.sender_a?.sender || 'Fakhri'} avg length`,
        "B", Math.round(volume.sender_b?.avg_words || 0), `${volume.sender_b?.sender || 'Ciciiii'} avg length`,
        "Average word count sent per individual message bubble."
    );

    const schedule = data.schedule || {};
    const schedList = document.querySelector("#schedule-list");
    schedList.replaceChildren();

    renderBarGroup("schedule-list",
        "A", schedule.sender_a?.night_count || 0, `${schedule.sender_a?.sender || 'Fakhri'} night chats`,
        "B", schedule.sender_b?.night_count || 0, `${schedule.sender_b?.sender || 'Ciciiii'} night chats`,
        "Messages sent during late hours (10:00 PM - 5:00 AM)."
    );
    renderBarGroup("schedule-list",
        "A", schedule.sender_a?.day_count || 0, `${schedule.sender_a?.sender || 'Fakhri'} day chats`,
        "B", schedule.sender_b?.day_count || 0, `${schedule.sender_b?.sender || 'Ciciiii'} day chats`,
        "Messages sent during active day hours (5:00 AM - 10:00 PM)."
    );

    const vibe = data.vibe || {};
    const vibeList = document.querySelector("#vibe-list");
    vibeList.replaceChildren();

    renderBarGroup("vibe-list",
        "A", vibe.sender_a?.love_words || 0, `${vibe.sender_a?.sender || 'Fakhri'} says love`,
        "B", vibe.sender_b?.love_words || 0, `${vibe.sender_b?.sender || 'Ciciiii'} says love`,
        "Frequency of using sweet, caring, or loving vocabulary keywords."
    );
    renderBarGroup("vibe-list",
        "A", vibe.sender_a?.question_count || 0, `${vibe.sender_a?.sender || 'Fakhri'} asks questions`,
        "B", vibe.sender_b?.question_count || 0, `${vibe.sender_b?.sender || 'Ciciiii'} asks questions`,
        "Frequency of sending question marks (representing curiosity or checking-in)."
    );
}

// ==========================================================================
// 8. MODULE: LOVE STORY TIMELINE (milestones maps)
// ==========================================================================

async function loadTimeline() {
    const loading = document.querySelector("#timeline-loading");
    const container = document.querySelector("#timeline-container");
    const list = document.querySelector("#timeline-items");

    const timelineLine = container.querySelector(".timeline-line");
    const subtitleEl = document.querySelector("#timeline-subtitle");
    if (subtitleEl) {
        subtitleEl.textContent = state.selectedYear
            ? `Real messages we kept from ${state.selectedYear} — our sweet chapters, cozy anchors, and milestones.`
            : "Real messages we kept — our sweet chapters, cozy anchors, and milestones.";
    }

    loading.style.display = "flex";
    container.hidden = true;

    try {
        const yearQuery = state.selectedYear ? `?year=${encodeURIComponent(state.selectedYear)}` : "";
        const data = await fetchJsonCached(`/api/timeline${yearQuery}`);

        list.replaceChildren();

        let filteredItems = Array.isArray(data) ? data : [];
        // Exclude only items explicitly tagged with a different 4-digit year
        if (state.selectedYear) {
            const hasExplicitOtherYear = (d) => /\b20\d{2}\b/.test(d) && !d.includes(state.selectedYear);
            filteredItems = filteredItems.filter(item => item.date && !hasExplicitOtherYear(String(item.date)));
        }

        if (timelineLine) {
            timelineLine.hidden = filteredItems.length === 0;
        }

        if (filteredItems.length === 0) {
            list.innerHTML = `<p class="empty-state">No milestones logged for this period.</p>`;
        } else {
            filteredItems.forEach((item, idx) => {
                const node = document.createElement("div");
                node.className = `timeline-item ${idx % 2 === 0 ? "left" : "right"}`;

                const card = document.createElement("div");
                card.className = "timeline-card";

                card.innerHTML = `
                    <div class="timeline-date">${escapeHtml(item.date)}</div>
                    <h3>${escapeHtml(item.title)}</h3>
                    ${item.snippet ? `<blockquote class="timeline-snippet">“${escapeHtml(item.snippet)}”</blockquote>` : ""}
                    <div class="timeline-meta">— ${escapeHtml(item.sender || "Both")}</div>
                    <p class="timeline-reflection">${escapeHtml(item.reflection)}</p>
                `;

                node.appendChild(card);
                list.appendChild(node);
            });
        }

        loading.style.display = "none";
        container.hidden = false;

        if (state.currentTab === "timeline") {
            explainPageWithGuardian("timeline", {
                milestone_count: filteredItems.length
            });
        }
    } catch (err) {
        showStatus(err.message, true);
        loading.style.display = "none";
    }
}