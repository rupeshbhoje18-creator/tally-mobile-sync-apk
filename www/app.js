/* TallyMobileSync v2.0 - Offline-First Mobile App
 * Features:
 *  - Device Binding + 6-Digit Owner OTP Security
 *  - Exact Tally Tax Invoice / Credit Note PDF (with Company Logo & GST Breakup)
 *  - Exact Tally Ledger Account Statement PDF (matching Tally format)
 *  - Clickable Bills & Credit Notes in Ledger -> 1-Tap WhatsApp PDF Share
 *  - Searchable Retailer & Item Picker in Orders & Receipts
 *  - Receipt Entry (Cash / Online - HDFC BANK / UPI / Cheque) + Cash Deposit Parchi Photo Upload
 *  - Real-Time Secondary & Collection Target Achievement (Target, Achieved, Remaining, Ach %)
 *  - Owner Admin Panel (Set Salesman Targets, View/Approve Device OTPs, View Cash Parchis)
 */
(() => {
  "use strict";

  const APP_VERSION = "2.2.0";
  const APP_VERSION_CODE = 22;
  const DB_NAME = "TallyMobileSyncDB";
  const DB_VER = 1;
  const DEFAULT_CLOUD_URL = [
    "https:/",
    "script.google.com",
    "macros",
    "s",
    "AKfycbwTmMd3m9668LxscHgAkG7zdUpj5DfiXkhgVsW228KZJoLLxrAl6syoHS-Ra-w8TtUj",
    "exec"
  ].join("/");

  const BUCKET_META = [
    ["lt_10", "< 10d", false],
    ["d10_30", "10-30d", false],
    ["d30_45", "30-45d", false],
    ["d45_60", "45-60d", false],
    ["d60_75", "60-75d", true],
    ["d75_90", "75-90d", true],
    ["d90_120", "90-120d", true],
    ["gt_120", "> 120d", true]
  ];

  const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  let state = {
    session: null,
    snapshot: null,
    companyIdx: 0,
    activeTab: "dashboard",
    overdueMinDays: 0,
    stockFilter: "all",
    stockGroup: "ALL",
    selectedParty: null,
    selectedVoucher: null,
    pmSubTab: "ledger",
    orderParty: "",
    orderSelectedItem: null, // { item, unit, qty }
    orderCart: [],
    savedOrders: [],
    recParty: "",
    recSlipBase64: "",
    savedReceipts: [],
    adminData: null
  };

  const $ = (id) => document.getElementById(id);

  // ---------------- IndexedDB Helpers ----------------
  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function dbGet(key) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("kv", "readonly");
      const req = tx.objectStore("kv").get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function dbSet(key, val) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function dbClearAll() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // ---------------- Formatters & Indian Number-to-Words ----------------
  function fmtINR(n) {
    const num = Number(n || 0);
    return "₹" + num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtRsPdf(n) {
    const num = Number(n || 0);
    return "Rs. " + num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtAmt2(n) {
    const num = Number(n || 0);
    return num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtNum(n) {
    const num = Number(n || 0);
    if (!num) return "";
    return num.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  }

  function fmtTallyDate(iso) {
    const s = String(iso || "").trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return s;
    const d = parseInt(m[3], 10);
    const mon = MONTHS_SHORT[parseInt(m[2], 10) - 1] || m[2];
    const yy = m[1].slice(-2);
    return `${d}-${mon}-${yy}`;
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function safeFilename(s) {
    return String(s || "Report").replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) || "Report";
  }

  function inrToWords(amount) {
    const num = Math.abs(Number(amount || 0));
    const whole = Math.floor(num);
    const paise = Math.round((num - whole) * 100);
    const ones = [
      "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
      "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"
    ];
    const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

    function twoDigits(n) {
      if (n < 20) return ones[n];
      return tens[Math.floor(n / 10)] + (n % 10 ? " " + ones[n % 10] : "");
    }
    function threeDigits(n) {
      if (n < 100) return twoDigits(n);
      return ones[Math.floor(n / 100)] + " Hundred" + (n % 100 ? " " + twoDigits(n % 100) : "");
    }
    function convertInt(n) {
      if (n === 0) return "Zero";
      let out = [];
      const cr = Math.floor(n / 10000000);
      n %= 10000000;
      const lk = Math.floor(n / 100000);
      n %= 100000;
      const th = Math.floor(n / 1000);
      n %= 1000;
      if (cr) out.push(convertInt(cr) + " Crore");
      if (lk) out.push(twoDigits(lk) + " Lakh");
      if (th) out.push(twoDigits(th) + " Thousand");
      if (n) out.push(threeDigits(n));
      return out.join(" ");
    }

    let str = "INR " + convertInt(whole);
    if (paise > 0) {
      str += " and " + twoDigits(paise) + " paise";
    }
    return str + " Only";
  }

  function getDeviceId() {
    let id = localStorage.getItem("tms_device_id");
    if (!id) {
      id = "DEV-" + Math.random().toString(36).slice(2, 10).toUpperCase();
      localStorage.setItem("tms_device_id", id);
    }
    return id;
  }

  function getDeviceInfo() {
    const ua = navigator.userAgent || "";
    const m = ua.match(/Android\s+[\d.]+;\s*([^)]+)/i);
    if (m && m[1]) return m[1].trim().slice(0, 48);
    return (navigator.platform || "Mobile").slice(0, 48);
  }

  // ---------------- Gzip Base64 Decompression ----------------
  async function decodeSnapshotPayload(b64) {
    const binStr = atob(b64);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
    if (typeof DecompressionStream !== "undefined") {
      const ds = new DecompressionStream("gzip");
      const stream = new Blob([bytes]).stream().pipeThrough(ds);
      const text = await new Response(stream).text();
      return JSON.parse(text);
    }
    throw new Error("Browser does not support gzip decompression. Update Android WebView.");
  }

  // ---------------- Live Target Merging ----------------
  function applyLiveTargetOverride(snap, liveTarget) {
    if (!snap || !liveTarget) return;
    const ts = snap.target_stats || { month: liveTarget.month || "" };
    const secT = Number(liveTarget.secondary_target || 0);
    const colT = Number(liveTarget.collection_target || 0);
    const secA = Number(ts.secondary_achieved || 0);
    const colA = Number(ts.collection_achieved || 0);
    snap.target_stats = {
      month: liveTarget.month || ts.month || "",
      secondary_target: secT,
      secondary_achieved: secA,
      secondary_remaining: secT > 0 ? Math.max(0, Number((secT - secA).toFixed(2))) : 0,
      secondary_ach_pct: secT > 0 ? Number(((secA / secT) * 100).toFixed(1)) : 0,
      collection_target: colT,
      collection_achieved: colA,
      collection_remaining: colT > 0 ? Math.max(0, Number((colT - colA).toFixed(2))) : 0,
      collection_ach_pct: colT > 0 ? Number(((colA / colT) * 100).toFixed(1)) : 0
    };
  }

  // ---------------- Sync Engine (with Device OTP & Kill Switch) ----------------
  async function performSync(serverUrl, user, pin, silent = false) {
    const base = serverUrl.replace(/\/+$/, "");
    const sep = base.includes("?") ? "&" : "?";
    const clientSha = (state.session && state.session.user === user) ? (state.session.sha256 || "") : "";
    const devId = getDeviceId();
    const devInfo = getDeviceInfo();
    const url = `${base}${sep}action=sync&user=${encodeURIComponent(user)}&pin=${encodeURIComponent(pin)}&sha256=${encodeURIComponent(clientSha)}&device=${encodeURIComponent(devId)}&device_info=${encodeURIComponent(devInfo)}`;

    const resp = await fetch(url, { method: "GET" });
    const data = await resp.json();

    if (!data.ok) {
      if (data.error === "ACCOUNT_DISABLED" || data.error === "DEVICE_BLOCKED") {
        await dbClearAll();
        state.session = null;
        state.snapshot = null;
        const msg = data.error === "DEVICE_BLOCKED"
          ? "Ye device Admin dwara BLOCK kar diya gaya hai. Local data clear kar diya gaya hai."
          : "Aapka account Admin dwara disable kar diya gaya hai. Local data clear kar diya gaya hai.";
        showLogin(msg);
        throw new Error(data.error);
      }
      if (data.error === "DEVICE_OTP_REQUIRED") {
        showOtpPanel(data.message || "Naya device detect hua! Owner se 6-digit OTP lein.");
        throw new Error("DEVICE_OTP_REQUIRED");
      }
      throw new Error(data.error || "Sync failed");
    }

    hideOtpPanel();

    if (data.status === "up_to_date" && state.snapshot) {
      if (data.live_target) {
        applyLiveTargetOverride(state.snapshot, data.live_target);
        await dbSet("snapshot", state.snapshot);
      }
      updateStatusPill(true, "Up to date");
      return state.snapshot;
    }

    const snap = await decodeSnapshotPayload(data.payload_base64);
    if (data.live_target) applyLiveTargetOverride(snap, data.live_target);

    state.session = {
      serverUrl: base,
      user,
      pin,
      sha256: data.sha256 || "",
      deviceId: devId
    };
    state.snapshot = snap;
    state.companyIdx = 0;

    await dbSet("session", state.session);
    await dbSet("snapshot", snap);
    updateStatusPill(true, "Synced");
    if (!silent) {
      syncPendingOrders().catch(() => {});
      syncPendingReceipts().catch(() => {});
    }
    return snap;
  }

  function updateStatusPill(online, label) {
    const pill = $("statusPill");
    if (!pill) return;
    pill.textContent = label || (online ? "Online" : "Offline");
    pill.classList.toggle("offline", !online);
  }

  function activeCompany() {
    if (!state.snapshot || !state.snapshot.companies || !state.snapshot.companies.length) return null;
    return state.snapshot.companies[state.companyIdx] || state.snapshot.companies[0];
  }

  // ---------------- Login & OTP UI ----------------
  function showLogin(errMsg = "") {
    $("loginView").classList.remove("hidden");
    $("appView").classList.add("hidden");
    const errEl = $("loginError");
    if (errMsg) {
      errEl.textContent = errMsg;
      errEl.classList.remove("hidden");
    } else {
      errEl.classList.add("hidden");
    }
    if (!$("serverUrlInput").value) {
      $("serverUrlInput").value = DEFAULT_CLOUD_URL;
    }
  }

  function showOtpPanel(infoMsg) {
    $("loginError").classList.add("hidden");
    $("loginInfo").textContent = infoMsg;
    $("loginInfo").classList.remove("hidden");
    $("otpDeviceIdText").textContent = getDeviceId();
    $("otpPanel").classList.remove("hidden");
  }

  function hideOtpPanel() {
    $("loginInfo").classList.add("hidden");
    $("otpPanel").classList.add("hidden");
    $("otpInput").value = "";
  }

  function showApp() {
    $("loginView").classList.add("hidden");
    $("appView").classList.remove("hidden");

    const u = state.snapshot.user;
    $("topUserName").textContent = u.name || u.id;
    const gen = (state.snapshot.generated_at || "").replace("T", " ");
    const beatTxt = u.parent_group ? `Beat: ${u.parent_group}` : (u.role === "owner" ? "Owner Admin" : "All Parties");
    $("topUserMeta").textContent = `${beatTxt} • Sync: ${gen}`;

    // Show Owner Admin Tab only for Owners
    $("navAdminBtn").classList.toggle("hidden", u.role !== "owner");

    const sel = $("companySelector");
    sel.innerHTML = "";
    (state.snapshot.companies || []).forEach((c, idx) => {
      const opt = document.createElement("option");
      opt.value = idx;
      opt.textContent = c.company;
      sel.appendChild(opt);
    });
    sel.value = String(state.companyIdx);

    renderAllTabs();
  }

  function renderAllTabs() {
    renderDashboard();
    renderParties();
    renderOverdue();
    renderStockGroups();
    renderStock();
    resetEntryPickers();
    renderOrderCart();
    renderSavedOrders();
    renderSavedReceipts();
  }

  // ---------------- TAB 1: HOME / TARGETS DASHBOARD ----------------
  function renderDashboard() {
    const co = activeCompany();
    if (!co) return;

    const ownerCard = $("ownerMetricsCard");
    if (state.snapshot.user.role === "owner" && co.owner_metrics) {
      ownerCard.classList.remove("hidden");
      $("ownCashBank").textContent = fmtINR(co.owner_metrics.cash_bank_balance);
      $("ownSalesYest").textContent = fmtINR(co.owner_metrics.sales_yesterday);
      $("ownSalesMtd").textContent = fmtINR(co.owner_metrics.sales_mtd);
      $("ownRecMtd").textContent = fmtINR(co.owner_metrics.receipts_mtd);
    } else {
      ownerCard.classList.add("hidden");
    }

    // Real-Time Target & Achievement Block
    const ts = state.snapshot.target_stats || {};
    $("targetMonthBadge").textContent = ts.month || (co.as_on ? co.as_on.slice(0, 7) : "MTD");
    const secT = Number(ts.secondary_target || 0);
    const secA = Number(ts.secondary_achieved != null ? ts.secondary_achieved : (co.summary.mtd_secondary || 0));
    const secRem = secT > 0 ? Math.max(0, secT - secA) : 0;
    const secPct = secT > 0 ? Math.min(100, (secA / secT) * 100) : 0;
    const secPctDisp = secT > 0 ? ((secA / secT) * 100).toFixed(1) + "%" : "No Target";

    const colT = Number(ts.collection_target || 0);
    const colA = Number(ts.collection_achieved != null ? ts.collection_achieved : (co.summary.mtd_collection || 0));
    const colRem = colT > 0 ? Math.max(0, colT - colA) : 0;
    const colPct = colT > 0 ? Math.min(100, (colA / colT) * 100) : 0;
    const colPctDisp = colT > 0 ? ((colA / colT) * 100).toFixed(1) + "%" : "No Target";

    $("targetBlocks").innerHTML = `
      <div class="target-block">
        <div class="target-top">
          <span>📈 Secondary Sales Target</span>
          <span class="badge ${secT > 0 && (secA / secT) >= 0.8 ? "ok" : ""}">Ach: ${secPctDisp}</span>
        </div>
        <div class="target-bar-bg"><div class="target-bar-fill" style="width:${secPct.toFixed(1)}%"></div></div>
        <div class="target-nums">
          <div>Target<strong>${fmtINR(secT)}</strong></div>
          <div>Achieved<strong style="color:#1d4ed8;">${fmtINR(secA)}</strong></div>
          <div>Remaining<strong style="color:#dc2626;">${fmtINR(secRem)}</strong></div>
        </div>
      </div>
      <div class="target-block">
        <div class="target-top">
          <span>💰 Collection Target</span>
          <span class="badge ${colT > 0 && (colA / colT) >= 0.8 ? "ok" : ""}">Ach: ${colPctDisp}</span>
        </div>
        <div class="target-bar-bg"><div class="target-bar-fill green" style="width:${colPct.toFixed(1)}%"></div></div>
        <div class="target-nums">
          <div>Target<strong>${fmtINR(colT)}</strong></div>
          <div>Collected<strong style="color:#059669;">${fmtINR(colA)}</strong></div>
          <div>Remaining<strong style="color:#dc2626;">${fmtINR(colRem)}</strong></div>
        </div>
      </div>
    `;

    $("dashOutstanding").textContent = fmtINR(co.summary.total_outstanding);
    $("dashPartyCount").textContent = `${co.summary.overdue_party_count} overdue / ${co.summary.party_count} parties`;
    $("dashStockCount").textContent = String(co.summary.stock_item_count);
    $("dashZeroStock").textContent = `${co.summary.zero_stock_count} items with 0 qty`;
    $("dashAsOn").textContent = `As on ${co.as_on}`;

    $("dashBuckets").innerHTML = BUCKET_META.map(([key, lbl, hot]) => {
      const val = (co.summary.ageing_buckets || {})[key] || 0;
      return `<div class="bucket-tile ${hot && val > 0 ? "hot" : ""}">
        <div class="b-lbl">${lbl}</div>
        <div class="b-val">${val > 0 ? "₹" + Math.round(val).toLocaleString("en-IN") : "-"}</div>
      </div>`;
    }).join("");

    const top = [...co.parties].filter(p => p.pending > 0).sort((a, b) => b.pending - a.pending).slice(0, 6);
    $("dashTopOverdue").innerHTML = top.length
      ? top.map(p => `<div class="list-item" data-party="${esc(p.name)}">
          <div>
            <div class="li-title">${esc(p.name)}</div>
            <div class="li-meta">${esc(p.parent_group)} • ${p.pending_bills.length} bills</div>
          </div>
          <div class="li-right">
            <div class="amt dr">${fmtINR(p.pending)}</div>
            ${p.ageing.gt_120 > 0 ? `<span class="badge zero">&gt;120d: ₹${Math.round(p.ageing.gt_120).toLocaleString("en-IN")}</span>` : ""}
          </div>
        </div>`).join("")
      : `<div class="li-meta">Koi overdue pending nahi hai.</div>`;

    $("dashTopOverdue").querySelectorAll(".list-item").forEach(el => {
      el.addEventListener("click", () => openPartyModal(el.dataset.party));
    });
  }

  // ---------------- TAB 2: LEDGER & PARTIES ----------------
  function renderParties() {
    const co = activeCompany();
    if (!co) return;
    const q = ($("partySearch").value || "").trim().toLowerCase();
    const list = co.parties.filter(p =>
      !q ||
      p.name.toLowerCase().includes(q) ||
      (p.address || "").toLowerCase().includes(q) ||
      (p.mobile || "").toLowerCase().includes(q) ||
      (p.parent_group || "").toLowerCase().includes(q)
    );

    $("partyList").innerHTML = list.length
      ? list.map(p => `<div class="list-item" data-party="${esc(p.name)}">
          <div>
            <div class="li-title">${esc(p.name)}</div>
            <div class="li-meta">${esc(p.parent_group)}${p.address ? " • " + esc(p.address) : ""}${p.mobile ? " • " + esc(p.mobile) : ""}</div>
          </div>
          <div class="li-right">
            <div class="amt ${p.dr_cr === "Dr" ? "dr" : "cr"}">${fmtINR(p.closing_balance)} ${p.dr_cr}</div>
            <div class="li-meta">${p.ledger_entries.length} entries</div>
          </div>
        </div>`).join("")
      : `<div class="card li-meta">No matching party found.</div>`;

    $("partyList").querySelectorAll(".list-item").forEach(el => {
      el.addEventListener("click", () => openPartyModal(el.dataset.party));
    });
  }

  // ---------------- TAB 3: OVERDUE AGEING ----------------
  function filterOverdueParties() {
    const co = activeCompany();
    if (!co) return [];
    const q = ($("overdueSearch").value || "").trim().toLowerCase();
    const minD = state.overdueMinDays;

    return co.parties.filter(p => {
      if (p.pending <= 0) return false;
      if (q && !p.name.toLowerCase().includes(q)) return false;
      if (minD === 30) return (p.ageing.d30_45 + p.ageing.d45_60 + p.ageing.d60_75 + p.ageing.d75_90 + p.ageing.d90_120 + p.ageing.gt_120) > 0;
      if (minD === 60) return (p.ageing.d60_75 + p.ageing.d75_90 + p.ageing.d90_120 + p.ageing.gt_120) > 0;
      if (minD === 90) return (p.ageing.d90_120 + p.ageing.gt_120) > 0;
      if (minD === 120) return p.ageing.gt_120 > 0;
      return true;
    });
  }

  function renderOverdue() {
    const rows = filterOverdueParties();
    const totals = { pending: 0, lt_10: 0, d10_30: 0, d30_45: 0, d45_60: 0, d60_75: 0, d75_90: 0, d90_120: 0, gt_120: 0 };
    rows.forEach(p => {
      totals.pending += p.pending;
      BUCKET_META.forEach(([k]) => totals[k] += (p.ageing[k] || 0));
    });

    const totalHtml = `<tr class="total-row">
      <td>Grand Total (${rows.length})</td>
      <td class="num">${fmtNum(totals.pending)}</td>
      ${BUCKET_META.map(([k]) => `<td class="num">${fmtNum(totals[k])}</td>`).join("")}
    </tr>`;

    const bodyHtml = rows.map(p => `<tr data-party="${esc(p.name)}" style="cursor:pointer;">
      <td class="party-col">${esc(p.name)}</td>
      <td class="num" style="font-weight:800; color:#dc2626;">${fmtNum(p.pending)}</td>
      ${BUCKET_META.map(([k]) => `<td class="num">${fmtNum(p.ageing[k])}</td>`).join("")}
    </tr>`).join("");

    $("overdueTableBody").innerHTML = totalHtml + bodyHtml;
    $("overdueTableBody").querySelectorAll("tr[data-party]").forEach(tr => {
      tr.addEventListener("click", () => openPartyModal(tr.dataset.party));
    });
  }

  // ---------------- TAB 4: CLOSING STOCK ----------------
  function renderStockGroups() {
    const co = activeCompany();
    if (!co) return;
    const groups = ["ALL", ...Array.from(new Set(co.stock.map(s => s.group))).sort()];
    $("stockGroupChips").innerHTML = groups.map(g =>
      `<button class="chip ${state.stockGroup === g ? "active" : ""}" data-grp="${esc(g)}">${esc(g)}</button>`
    ).join("");
    $("stockGroupChips").querySelectorAll(".chip").forEach(btn => {
      btn.addEventListener("click", () => {
        state.stockGroup = btn.dataset.grp;
        renderStockGroups();
        renderStock();
      });
    });
  }

  function renderStock() {
    const co = activeCompany();
    if (!co) return;
    const q = ($("stockSearch").value || "").trim().toLowerCase();
    const allowVals = Boolean(state.snapshot.user.allow_stock_values);
    const allowRates = Boolean(state.snapshot.user.allow_rates);

    const items = co.stock.filter(s => {
      if (state.stockGroup !== "ALL" && s.group !== state.stockGroup) return false;
      if (state.stockFilter === "instock" && s.qty <= 0) return false;
      if (state.stockFilter === "zero" && s.qty > 0) return false;
      if (q && !s.item.toLowerCase().includes(q) && !s.group.toLowerCase().includes(q)) return false;
      return true;
    });

    $("stockList").innerHTML = items.length
      ? items.map(s => {
          const isZero = Number(s.qty) <= 0;
          let ownerLine = "";
          if (allowVals || allowRates) {
            const parts = [];
            if (allowVals && s.avg_rate) parts.push(`Avg: ${fmtINR(s.avg_rate)}`);
            if (allowRates && s.last_purchase_rate) parts.push(`Last Pur: ${fmtINR(s.last_purchase_rate)}`);
            if (allowRates && s.last_sale_rate) parts.push(`Last Sale: ${fmtINR(s.last_sale_rate)}`);
            if (parts.length) ownerLine = `<div class="li-meta" style="color:#1d4ed8; font-weight:600;">${parts.join(" • ")}</div>`;
          }
          return `<div class="list-item" style="cursor:default;">
            <div>
              <div class="li-title">${esc(s.item)}</div>
              <div class="li-meta">${esc(s.group)}${s.hsn ? " • HSN: " + esc(s.hsn) : ""}</div>
              ${ownerLine}
            </div>
            <div class="li-right">
              <span class="badge ${isZero ? "zero" : "ok"}" style="font-size:13px; padding:4px 10px;">
                ${s.qty} ${esc(s.unit)}
              </span>
            </div>
          </div>`;
        }).join("")
      : `<div class="card li-meta">No stock items match your filter.</div>`;
  }

  // ---------------- PARTY MODAL (CLICKABLE BILLS & CREDIT NOTES!) ----------------
  function openPartyModal(partyName) {
    const co = activeCompany();
    if (!co) return;
    const p = co.parties.find(x => x.name === partyName);
    if (!p) return;

    state.selectedParty = p;
    state.pmSubTab = "ledger";
    $("pmName").textContent = p.name;
    $("pmMeta").textContent = `${co.company} • ${p.parent_group}${p.mobile ? " • " + p.mobile : ""}`;
    $("pmClosing").textContent = `${fmtINR(p.closing_balance)} ${p.dr_cr}`;
    $("pmBillCount").textContent = String(p.pending_bills.length);

    $("pmSubTabs").querySelectorAll(".chip").forEach(c => {
      c.classList.toggle("active", c.dataset.sub === "ledger");
    });
    renderPartyModalBody();
    $("partyModal").classList.remove("hidden");
  }

  function renderPartyModalBody() {
    const p = state.selectedParty;
    if (!p) return;
    const vMap = p.vouchers || {};

    if (state.pmSubTab === "ledger") {
      let running = 0;
      const rows = p.ledger_entries.map(e => {
        running += (Number(e.dr || 0) - Number(e.cr || 0));
        const hasVch = Boolean(e.vkey && vMap[e.vkey]);
        const partLabel = `${e.prefix ? e.prefix + " " : ""}${e.particulars || ""}`;
        return `<tr class="${hasVch ? "vch-clickable" : ""}" ${hasVch ? `data-vkey="${esc(e.vkey)}"` : ""}>
          <td>${esc(fmtTallyDate(e.date))}</td>
          <td><strong>${esc(partLabel)}</strong>${hasVch ? ` <span class="badge">📄 PDF</span>` : ""}</td>
          <td>${esc(e.vch_type)}</td>
          <td>${esc(e.vch_no)}</td>
          <td class="num">${e.dr ? fmtAmt2(e.dr) : ""}</td>
          <td class="num">${e.cr ? fmtAmt2(e.cr) : ""}</td>
          <td class="num">${fmtAmt2(Math.abs(running))} ${running >= 0 ? "Dr" : "Cr"}</td>
        </tr>`;
      }).join("");

      $("pmBody").innerHTML = `
        <p class="li-meta" style="margin-bottom:6px;">💡 Kisi bhi <strong>Sales Bill</strong> ya <strong>Credit Note</strong> par tap karke uska GST Invoice PDF WhatsApp par bhejein.</p>
        <div class="table-scroll"><table class="data-tbl">
          <thead><tr><th>Date</th><th>Particulars</th><th>Vch Type</th><th>Vch No.</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="7">No entries in current FY</td></tr>'}</tbody>
        </table></div>`;

      $("pmBody").querySelectorAll("tr[data-vkey]").forEach(tr => {
        tr.addEventListener("click", () => {
          const v = vMap[tr.dataset.vkey];
          if (v) openVoucherModal(v);
        });
      });
    } else if (state.pmSubTab === "bills") {
      const rows = p.pending_bills.map(b => `<tr>
        <td>${esc(fmtTallyDate(b.date))}</td>
        <td>${esc(b.ref)}</td>
        <td class="num">${b.days} d</td>
        <td class="num" style="font-weight:700; color:#dc2626;">${fmtINR(b.amount)}</td>
      </tr>`).join("");
      $("pmBody").innerHTML = `<div class="table-scroll"><table class="data-tbl">
        <thead><tr><th>Bill Date</th><th>Ref No</th><th class="num">Age</th><th class="num">Pending</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="4">No pending bills</td></tr>'}</tbody>
      </table></div>`;
    } else {
      const vList = Object.values(vMap).sort((a, b) => (b.date + b.vch_no).localeCompare(a.date + a.vch_no));
      $("pmBody").innerHTML = vList.length
        ? vList.map(v => `<div class="list-item" data-vkey="${esc(v.vkey)}">
            <div>
              <div class="li-title">${esc(v.doc_title || v.vch_type)} #${esc(v.vch_no)}</div>
              <div class="li-meta">${esc(fmtTallyDate(v.date))} • ${v.items.length} items • Tax: ${fmtINR((v.cgst || 0) + (v.sgst || 0) + (v.igst || 0))}</div>
            </div>
            <div class="li-right">
              <div class="amt ${v.dr_cr === "Cr" ? "cr" : "dr"}">${fmtINR(v.total)}</div>
              <span class="badge ok">📄 Share PDF</span>
            </div>
          </div>`).join("")
        : `<div class="card li-meta">Is party ka koi Sales Bill ya Credit Note is FY me nahi hai.</div>`;

      $("pmBody").querySelectorAll(".list-item[data-vkey]").forEach(el => {
        el.addEventListener("click", () => {
          const v = vMap[el.dataset.vkey];
          if (v) openVoucherModal(v);
        });
      });
    }
  }

  // ---------------- VOUCHER (TAX INVOICE / CREDIT NOTE) PREVIEW MODAL ----------------
  function openVoucherModal(v) {
    state.selectedVoucher = v;
    $("vmTitle").textContent = `${v.doc_title || "Tax Invoice"} — ${v.vch_no}`;
    $("vmMeta").textContent = `${v.party} • Date: ${fmtTallyDate(v.date)} • Total: ${fmtINR(v.total)}`;
    $("vmSharePdfBtn").textContent = `📤 Share ${v.doc_title || "Tax Invoice"} PDF (WhatsApp)`;

    const itemRows = (v.items || []).map((it, idx) => `<tr>
      <td>${idx + 1}</td>
      <td><strong>${esc(it.name)}</strong><br/><span class="li-meta">HSN: ${esc(it.hsn || "-")}</span></td>
      <td class="num">${it.qty} ${esc(it.unit)}</td>
      <td class="num">${fmtAmt2(it.rate_incl || it.rate)}</td>
      <td class="num">${fmtAmt2(it.rate)}</td>
      <td class="num">${it.disc ? it.disc + "%" : ""}</td>
      <td class="num"><strong>${fmtAmt2(it.amount)}</strong></td>
    </tr>`).join("");

    const taxLines = [];
    if (v.cgst > 0) taxLines.push(`CGST: ${fmtINR(v.cgst)}`);
    if (v.sgst > 0) taxLines.push(`SGST: ${fmtINR(v.sgst)}`);
    if (v.igst > 0) taxLines.push(`IGST: ${fmtINR(v.igst)}`);
    if (Math.abs(v.round_off || 0) > 0.001) taxLines.push(`Round Off: ${v.round_off >= 0 ? "+" : ""}${fmtAmt2(v.round_off)}`);

    $("vmBody").innerHTML = `
      <div class="table-scroll"><table class="data-tbl">
        <thead><tr><th>#</th><th>Description of Goods</th><th class="num">Qty</th><th class="num">Incl.Rate</th><th class="num">Rate</th><th class="num">Disc</th><th class="num">Amount</th></tr></thead>
        <tbody>${itemRows}</tbody>
      </table></div>
      <div class="card" style="margin-top:10px; padding:11px;">
        <div class="li-meta">Taxable Value: <strong>${fmtINR(v.taxable_total)}</strong></div>
        <div class="li-meta">${taxLines.join(" • ") || "GST: Rs. 0.00"}</div>
        <div style="font-size:15px; font-weight:800; color:#0f172a; margin-top:4px;">Grand Total: ${fmtINR(v.total)} (${esc(v.dr_cr || "Dr")})</div>
        <div class="li-meta" style="margin-top:3px;">${esc(inrToWords(v.total))}</div>
      </div>
    `;
    $("vchModal").classList.remove("hidden");
  }

  // ---------------- OFFLINE jsPDF + 1-TAP ANDROID WHATSAPP SHARE ----------------
  function getJsPDF() {
    if (window.jspdf && window.jspdf.jsPDF) return window.jspdf.jsPDF;
    if (window.jsPDF) return window.jsPDF;
    return null;
  }

  async function shareOrDownloadPdf(doc, filename, title, caption) {
    const cap = window.Capacitor;
    const isNative = Boolean(cap && typeof cap.isNativePlatform === "function" && cap.isNativePlatform());
    const fsPlugin = cap && cap.Plugins && cap.Plugins.Filesystem;
    const sharePlugin = cap && cap.Plugins && cap.Plugins.Share;

    if (isNative && fsPlugin && sharePlugin) {
      const dataUri = doc.output("datauristring");
      const base64Data = dataUri.split(",")[1];
      const writeRes = await fsPlugin.writeFile({
        path: filename,
        data: base64Data,
        directory: "CACHE"
      });
      await sharePlugin.share({
        title: title,
        text: caption,
        files: [writeRes.uri],
        dialogTitle: "Share PDF via WhatsApp / Save"
      });
      return;
    }

    const pdfBlob = doc.output("blob");
    if (typeof navigator !== "undefined" && navigator.share && navigator.canShare) {
      try {
        const pdfFile = new File([pdfBlob], filename, { type: "application/pdf" });
        if (navigator.canShare({ files: [pdfFile] })) {
          await navigator.share({ title, text: caption, files: [pdfFile] });
          return;
        }
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    doc.save(filename);
  }

  async function withBtnLoading(btnId, fn) {
    const btn = $(btnId);
    const orig = btn ? btn.textContent : "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "⏳ PDF...";
    }
    try {
      await fn();
    } catch (err) {
      alert("PDF Share error: " + (err && err.message ? err.message : String(err)));
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = orig;
      }
    }
  }

  // ---------------- 1. EXACT TALLY TAX INVOICE / CREDIT NOTE PDF (image_ffb6bb.png + Company Logo + GST) ----------------
  async function generateAndShareVoucherPdf(v) {
    const co = activeCompany();
    const p = state.selectedParty;
    if (!co || !v) {
      alert("Invoice data available nahi hai.");
      return;
    }
    const JsPDF = getJsPDF();
    if (!JsPDF) return;

    const coInfo = co.company_info || {};
    const doc = new JsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const M = 10;
    const W = 210 - 2 * M; // 190mm
    const midX = M + 95;

    doc.setDrawColor(0, 0, 0);
    doc.setTextColor(0, 0, 0);
    doc.setLineWidth(0.25);

    // Title
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text(v.doc_title || "Tax Invoice", 105, 11, { align: "center" });

    // Top Header Box (y: 14 to 74 -> height 60mm)
    const topY = 14;
    const sellerH = 30;
    const buyerH = 30;
    const hdrH = sellerH + buyerH;

    doc.rect(M, topY, W, hdrH);
    doc.line(midX, topY, midX, topY + hdrH);
    doc.line(M, topY + sellerH, midX, topY + sellerH);

    // Right side grid (Invoice No | Dated, Mode, Buyer's Order | Dated, Terms)
    const rCol2 = midX + 48;
    doc.line(midX, topY + 11, M + W, topY + 11);
    doc.line(midX, topY + 21, M + W, topY + 21);
    doc.line(midX, topY + 31, M + W, topY + 31);
    doc.line(rCol2, topY, rCol2, topY + 31);

    // Seller Info + Company Logo (Top Left)
    let textStartX = M + 2;
    if (coInfo.logo && coInfo.logo.startsWith("data:image/")) {
      try {
        const imgFmt = coInfo.logo.includes("image/png") ? "PNG" : "JPEG";
        doc.addImage(coInfo.logo, imgFmt, M + 2, topY + 2, 22, 11);
        textStartX = M + 26;
      } catch (e) {}
    }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text(co.company, textStartX, topY + 5.5);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    let sy = topY + 9.5;
    (coInfo.address_lines || []).slice(0, 3).forEach(line => {
      doc.text(String(line).slice(0, 44), textStartX, sy);
      sy += 3.6;
    });
    if (coInfo.gstin) {
      doc.text(`GSTIN/UIN: ${coInfo.gstin}`, M + 2, Math.max(sy, topY + 22));
      sy = Math.max(sy, topY + 22) + 3.6;
    }
    doc.text(`State Name : ${coInfo.state || "Madhya Pradesh"}, Code : ${coInfo.state_code || "23"}`, M + 2, topY + sellerH - 2);

    // Buyer (Bill to) (Bottom Left)
    const by0 = topY + sellerH;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.text("Buyer (Bill to)", M + 2, by0 + 4);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text(String(v.party || (p ? p.name : "")).slice(0, 44), M + 2, by0 + 8.5);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    let by = by0 + 12.5;
    const bLines = (v.buyer_address && v.buyer_address.length) ? v.buyer_address : (p && p.address ? [p.address] : []);
    bLines.slice(0, 2).forEach(line => {
      doc.text(String(line).slice(0, 48), M + 2, by);
      by += 3.6;
    });
    if (p && p.mobile) {
      doc.text(String(p.mobile), M + 2, by);
      by += 3.6;
    }
    if (v.buyer_gstin) {
      doc.text(`GSTIN/UIN : ${v.buyer_gstin}`, M + 2, by);
      by += 3.6;
    }
    doc.text(`State Name : ${v.buyer_state || "Madhya Pradesh"}, Code : ${v.buyer_state_code || "23"}`, M + 2, by0 + buyerH - 2);

    // Right Header Fields
    doc.setFontSize(7.2);
    doc.setFont("helvetica", "normal");
    doc.text("Invoice No.", midX + 2, topY + 3.8);
    doc.text("Dated", rCol2 + 2, topY + 3.8);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.text(String(v.vch_no || ""), midX + 2, topY + 9);
    doc.text(fmtTallyDate(v.date), rCol2 + 2, topY + 9);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.2);
    doc.text("Mode/Terms of Payment", rCol2 + 2, topY + 14.8);
    doc.text("Buyer's Order No.", midX + 2, topY + 24.8);
    doc.text("Dated", rCol2 + 2, topY + 24.8);
    doc.text("Terms of Delivery", midX + 2, topY + 34.8);

    // Main Items + GST + Round Off + Bill Details Table
    const tblBody = (v.items || []).map((it, idx) => [
      String(idx + 1),
      it.name,
      it.hsn || "",
      `${it.qty} ${it.unit}`,
      fmtAmt2(it.rate_incl || it.rate),
      fmtAmt2(it.rate),
      it.unit || "NOS",
      it.disc ? `${it.disc}%` : "",
      fmtAmt2(it.amount)
    ]);

    // Spacer + CGST / SGST / IGST / Round Off rows (matching image_ffb6bb.png)
    if (v.cgst > 0) {
      tblBody.push(["", { content: "CGST", styles: { halign: "right", fontStyle: "bolditalic" } }, "", "", "", "", "", "", { content: fmtAmt2(v.cgst), styles: { fontStyle: "bold" } }]);
    }
    if (v.sgst > 0) {
      tblBody.push(["", { content: "SGST", styles: { halign: "right", fontStyle: "bolditalic" } }, "", "", "", "", "", "", { content: fmtAmt2(v.sgst), styles: { fontStyle: "bold" } }]);
    }
    if (v.igst > 0) {
      tblBody.push(["", { content: "IGST", styles: { halign: "right", fontStyle: "bolditalic" } }, "", "", "", "", "", "", { content: fmtAmt2(v.igst), styles: { fontStyle: "bold" } }]);
    }
    if (Math.abs(v.round_off || 0) > 0.001) {
      const roVal = Number(v.round_off);
      const roTxt = roVal < 0 ? `(-)${fmtAmt2(Math.abs(roVal))}` : fmtAmt2(roVal);
      tblBody.push([
        "",
        { content: `${roVal < 0 ? "Less:  " : "Add:  "}Round Off`, styles: { halign: "right", fontStyle: "bolditalic" } },
        "", "", "", "", "", "",
        { content: roTxt, styles: { fontStyle: "bold" } }
      ]);
    }
    // Bill Details row
    tblBody.push([
      "",
      { content: `Bill Details:\nNew Ref  ${v.vch_no}    ${fmtAmt2(v.total)} ${v.dr_cr || "Dr"}`, styles: { fontSize: 7.2, fontStyle: "normal" } },
      "", "", "", "", "", "", ""
    ]);

    // Total Row
    tblBody.push([
      "",
      { content: "Total", styles: { halign: "right", fontStyle: "bold" } },
      "",
      { content: v.qty_summary || "", styles: { halign: "right", fontStyle: "bold" } },
      "", "", "", "",
      { content: fmtRsPdf(v.total), styles: { halign: "right", fontStyle: "bold", fontSize: 8.5 } }
    ]);

    doc.autoTable({
      startY: topY + hdrH,
      margin: { left: M, right: M },
      head: [["Sl\nNo.", "Description of Goods", "HSN/SAC", "Quantity", "Rate\n(Incl. of Tax)", "Rate", "per", "Disc. %", "Amount"]],
      body: tblBody,
      theme: "grid",
      styles: {
        fontSize: 7.6,
        cellPadding: 1.8,
        textColor: [0, 0, 0],
        lineColor: [0, 0, 0],
        lineWidth: 0.2
      },
      headStyles: {
        fillColor: [255, 255, 255],
        textColor: [0, 0, 0],
        fontStyle: "normal",
        halign: "center",
        fontSize: 7.3
      },
      columnStyles: {
        0: { cellWidth: 9, halign: "center" },
        1: { cellWidth: 66, fontStyle: "bold" },
        2: { cellWidth: 19, halign: "center" },
        3: { cellWidth: 19, halign: "right", fontStyle: "bold" },
        4: { cellWidth: 18, halign: "right" },
        5: { cellWidth: 16, halign: "right" },
        6: { cellWidth: 11, halign: "center" },
        7: { cellWidth: 11, halign: "right" },
        8: { cellWidth: 21, halign: "right", fontStyle: "bold" }
      }
    });

    let curY = doc.lastAutoTable.finalY;

    // Amount Chargeable (in words) box
    doc.rect(M, curY, W, 11);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.text("Amount Chargeable (in words)", M + 2, curY + 4);
    doc.setFont("helvetica", "italic");
    doc.text("E. & O.E", M + W - 2, curY + 4, { align: "right" });
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.text(inrToWords(v.total), M + 2, curY + 9);
    curY += 11;

    // GST Tax Summary Table (exact image_ffb6bb.png bottom slab breakup)
    const slabs = (v.tax_slabs && v.tax_slabs.length) ? v.tax_slabs : [{
      taxable: v.taxable_total || 0,
      cgst_r: v.cgst > 0 ? 9 : 0,
      cgst: v.cgst || 0,
      sgst_r: v.sgst > 0 ? 9 : 0,
      sgst: v.sgst || 0,
      igst_r: v.igst > 0 ? 18 : 0,
      igst: v.igst || 0
    }];
    const totalTaxAmt = Number(((v.cgst || 0) + (v.sgst || 0) + (v.igst || 0)).toFixed(2));
    const isIgst = (v.igst || 0) > 0 && (v.cgst || 0) === 0;

    if (isIgst) {
      const taxBody = slabs.map(s => [
        fmtAmt2(s.taxable),
        `${s.igst_r || s.rate || 0}%`,
        fmtAmt2(s.igst),
        fmtAmt2(s.igst)
      ]);
      taxBody.push([
        { content: `Total:   ${fmtAmt2(v.taxable_total)}`, styles: { fontStyle: "bold" } },
        "",
        { content: fmtAmt2(v.igst), styles: { fontStyle: "bold" } },
        { content: fmtAmt2(totalTaxAmt), styles: { fontStyle: "bold" } }
      ]);
      doc.autoTable({
        startY: curY,
        margin: { left: M, right: M },
        head: [["Taxable Value", "IGST Rate", "IGST Amount", "Total Tax Amount"]],
        body: taxBody,
        theme: "grid",
        styles: { fontSize: 7.4, cellPadding: 1.5, textColor: [0, 0, 0], lineColor: [0, 0, 0], lineWidth: 0.2, halign: "right" },
        headStyles: { fillColor: [255, 255, 255], textColor: [0, 0, 0], halign: "center" }
      });
    } else {
      const taxBody = slabs.map(s => [
        "",
        fmtAmt2(s.taxable),
        `${s.cgst_r || 0}%`,
        fmtAmt2(s.cgst),
        `${s.sgst_r || 0}%`,
        fmtAmt2(s.sgst),
        fmtAmt2((s.cgst || 0) + (s.sgst || 0))
      ]);
      taxBody.push([
        { content: "Total:", styles: { fontStyle: "bold", halign: "right" } },
        { content: fmtAmt2(v.taxable_total), styles: { fontStyle: "bold" } },
        "",
        { content: fmtAmt2(v.cgst), styles: { fontStyle: "bold" } },
        "",
        { content: fmtAmt2(v.sgst), styles: { fontStyle: "bold" } },
        { content: fmtAmt2(totalTaxAmt), styles: { fontStyle: "bold" } }
      ]);
      doc.autoTable({
        startY: curY,
        margin: { left: M, right: M },
        head: [
          [
            { content: "", rowSpan: 2 },
            { content: "Taxable\nValue", rowSpan: 2 },
            { content: "CGST", colSpan: 2 },
            { content: "SGST/UTGST", colSpan: 2 },
            { content: "Total\nTax Amount", rowSpan: 2 }
          ],
          ["Rate", "Amount", "Rate", "Amount"]
        ],
        body: taxBody,
        theme: "grid",
        styles: { fontSize: 7.4, cellPadding: 1.4, textColor: [0, 0, 0], lineColor: [0, 0, 0], lineWidth: 0.2, halign: "right" },
        headStyles: { fillColor: [255, 255, 255], textColor: [0, 0, 0], halign: "center", fontSize: 7.2 },
        columnStyles: { 0: { cellWidth: 58 }, 1: { cellWidth: 26 }, 2: { cellWidth: 16 }, 3: { cellWidth: 24 }, 4: { cellWidth: 16 }, 5: { cellWidth: 24 }, 6: { cellWidth: 26 } }
      });
    }

    curY = doc.lastAutoTable.finalY;

    // Tax Amount (in words) + Declaration + Authorised Signatory Box
    const footH = 26;
    if (curY + footH + 8 > 290) {
      doc.addPage();
      curY = 12;
    }
    doc.rect(M, curY, W, footH);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.text("Tax Amount (in words) : ", M + 2, curY + 5);
    doc.setFont("helvetica", "bold");
    doc.text(inrToWords(totalTaxAmt), M + 36, curY + 5);

    doc.line(M, curY + 8, M + W, curY + 8);
    doc.line(midX, curY + 8, midX, curY + footH);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.2);
    doc.text("Declaration", M + 2, curY + 12);
    doc.text("We declare that this invoice shows the actual price of the", M + 2, curY + 16);
    doc.text("goods described and that all particulars are true and", M + 2, curY + 19.8);
    doc.text("correct.", M + 2, curY + 23.6);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.text(`for ${co.company}`, M + W - 2, curY + 12.5, { align: "right" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.text("Authorised Signatory", M + W - 2, curY + 24, { align: "right" });

    doc.setFontSize(7.5);
    doc.text("This is a Computer Generated Invoice", 105, curY + footH + 5, { align: "center" });

    const fname = `${safeFilename(v.doc_title || "Invoice")}_${safeFilename(v.vch_no)}_${safeFilename(v.party)}.pdf`;
    const caption = `${v.doc_title || "Tax Invoice"} ${v.vch_no} (${fmtTallyDate(v.date)}) — ${v.party} | Total: ${fmtRsPdf(v.total)}`;
    await shareOrDownloadPdf(doc, fname, `${v.doc_title} ${v.vch_no}`, caption);
  }

  // ---------------- 2. EXACT TALLY LEDGER STATEMENT PDF (image_ffaae5.png) ----------------
  async function generateAndShareLedgerPdf() {
    const co = activeCompany();
    const p = state.selectedParty;
    if (!co || !p) return;
    const JsPDF = getJsPDF();
    if (!JsPDF) return;

    const coInfo = co.company_info || {};
    const doc = new JsPDF({ orientation: "portrait", unit: "mm", format: "a5" });
    const pageW = doc.internal.pageSize.getWidth(); // 148mm
    const M = 6;

    doc.setTextColor(0, 0, 0);
    doc.setDrawColor(0, 0, 0);

    // Header matching image_ffaae5.png
    let y = 9;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text(co.company, pageW / 2, y, { align: "center" });
    y += 4;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    (coInfo.address_lines || []).slice(0, 3).forEach((ln, idx, arr) => {
      doc.text(String(ln), pageW / 2, y, { align: "center" });
      if (idx === arr.length - 1 && /^\d{6}$/.test(String(ln).trim())) {
        doc.setLineWidth(0.2);
        doc.line(pageW / 2 - 6, y + 0.8, pageW / 2 + 6, y + 0.8);
      }
      y += 3.5;
    });

    y += 1.5;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.text(p.name, pageW / 2, y, { align: "center" });
    y += 3.8;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.text("Ledger Account", pageW / 2, y, { align: "center" });
    y += 3.6;
    if (p.mobile) {
      doc.text(String(p.mobile), pageW / 2, y, { align: "center" });
      y += 3.6;
    }
    doc.setFontSize(7.5);
    doc.text(`${fmtTallyDate(co.fy_start)} to ${fmtTallyDate(co.as_on)}`, pageW / 2, y, { align: "center" });
    doc.text("Page 1", pageW - M, y + 3.2, { align: "right" });
    y += 4.5;

    let running = 0, totDr = 0, totCr = 0;
    let lastDateStr = "";
    const body = p.ledger_entries.map(e => {
      const dr = Number(e.dr || 0);
      const cr = Number(e.cr || 0);
      totDr += dr;
      totCr += cr;
      running += (dr - cr);
      const dtDisp = fmtTallyDate(e.date);
      const showDate = dtDisp === lastDateStr ? "" : dtDisp;
      lastDateStr = dtDisp;
      const partTxt = `${e.prefix ? e.prefix + "  " : ""}${e.particulars || ""}`;
      return [
        showDate,
        { content: partTxt, styles: { fontStyle: "bold" } },
        e.vch_type || "",
        e.vch_no || "",
        dr ? fmtAmt2(dr) : "",
        cr ? fmtAmt2(cr) : "",
        `${fmtAmt2(Math.abs(running))} ${running >= 0 ? "Dr" : "Cr"}`
      ];
    });

    // Tally Closing Balance Balancing Rows (exact image_ffaae5.png bottom)
    const diff = Number((totDr - totCr).toFixed(2));
    const maxTot = Math.max(totDr, totCr);
    body.push([
      "", "", "", "",
      { content: fmtAmt2(totDr), styles: { halign: "right" } },
      { content: fmtAmt2(totCr), styles: { halign: "right" } },
      ""
    ]);
    body.push([
      "",
      { content: diff >= 0 ? "By    Closing Balance" : "To    Closing Balance", styles: { fontStyle: "bold" } },
      "", "",
      diff < 0 ? { content: fmtAmt2(Math.abs(diff)), styles: { halign: "right" } } : "",
      diff >= 0 ? { content: fmtAmt2(diff), styles: { halign: "right" } } : "",
      ""
    ]);
    body.push([
      "", "", "", "",
      { content: fmtAmt2(maxTot), styles: { fontStyle: "bold", halign: "right" } },
      { content: fmtAmt2(maxTot), styles: { fontStyle: "bold", halign: "right" } },
      ""
    ]);

    doc.autoTable({
      startY: y,
      margin: { left: M, right: M, bottom: 8 },
      head: [["Date", "Particulars", "Vch Type", "Vch No.", "Debit", "Credit", "Balance"]],
      body: body,
      theme: "grid",
      styles: {
        fontSize: 6.4,
        cellPadding: 1.15,
        textColor: [0, 0, 0],
        lineColor: [0, 0, 0],
        lineWidth: 0.18
      },
      headStyles: {
        fillColor: [255, 255, 255],
        textColor: [0, 0, 0],
        fontStyle: "bold",
        fontSize: 6.7
      },
      columnStyles: {
        0: { cellWidth: 15 },
        1: { cellWidth: 32 },
        2: { cellWidth: 17 },
        3: { cellWidth: 20, halign: "right" },
        4: { cellWidth: 16, halign: "right" },
        5: { cellWidth: 16, halign: "right" },
        6: { cellWidth: 20, halign: "right" }
      }
    });

    const fname = `Ledger_${safeFilename(p.name)}_${co.as_on}.pdf`;
    const caption = `Ledger Account: ${p.name} (${co.company}) | Closing Balance: ${fmtRsPdf(p.closing_balance)} ${p.dr_cr}`;
    await shareOrDownloadPdf(doc, fname, `Ledger - ${p.name}`, caption);
  }

  // ---------------- 3. OVERDUE & STOCK PDFs ----------------
  async function generateAndShareOverduePdf() {
    const co = activeCompany();
    if (!co) return;
    const rows = filterOverdueParties();
    if (!rows.length) { alert("Is filter me koi overdue party nahi hai."); return; }
    const JsPDF = getJsPDF();
    if (!JsPDF) return;

    const doc = new JsPDF({ orientation: "landscape", unit: "mm", format: "a5" });
    const pageW = doc.internal.pageSize.getWidth();
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text(co.company.toUpperCase(), pageW / 2, 9, { align: "center" });
    doc.setFontSize(8.5);
    const grpTxt = co.parent_group_filter ? ` (Group: ${co.parent_group_filter})` : "";
    const minTxt = state.overdueMinDays ? ` | Filter: ${state.overdueMinDays}+ Days` : "";
    doc.text(`Overdue Ageing Report${grpTxt}${minTxt} | As on: ${co.as_on}`, pageW / 2, 14, { align: "center" });

    const tot = { pending: 0, lt_10: 0, d10_30: 0, d30_45: 0, d45_60: 0, d60_75: 0, d75_90: 0, d90_120: 0, gt_120: 0 };
    rows.forEach(p => { tot.pending += p.pending; BUCKET_META.forEach(([k]) => tot[k] += (p.ageing[k] || 0)); });

    const body = [
      [
        { content: `Grand Total (${rows.length})`, styles: { fontStyle: "bold", fillColor: [239, 246, 255] } },
        { content: fmtNum(tot.pending), styles: { fontStyle: "bold", halign: "right", fillColor: [239, 246, 255] } },
        ...BUCKET_META.map(([k]) => ({ content: fmtNum(tot[k]), styles: { fontStyle: "bold", halign: "right", fillColor: [239, 246, 255] } }))
      ],
      ...rows.map(p => [p.name.slice(0, 34), fmtNum(p.pending), ...BUCKET_META.map(([k]) => fmtNum(p.ageing[k]))])
    ];

    doc.autoTable({
      startY: 17,
      margin: { left: 5, right: 5, bottom: 8 },
      head: [["Party's Name", "Pending", "<10d", "10-30d", "30-45d", "45-60d", "60-75d", "75-90d", "90-120d", ">120d"]],
      body,
      theme: "grid",
      styles: { fontSize: 6.5, cellPadding: 1.2 },
      headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: "bold", fontSize: 6.6 },
      columnStyles: { 0: { cellWidth: 46 }, 1: { halign: "right", fontStyle: "bold" }, 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right" }, 5: { halign: "right" }, 6: { halign: "right" }, 7: { halign: "right" }, 8: { halign: "right" }, 9: { halign: "right" } }
    });

    const fname = `Overdue_${safeFilename(co.company)}_${safeFilename(co.parent_group_filter || "All")}_${co.as_on}.pdf`;
    await shareOrDownloadPdf(doc, fname, `Overdue Ageing - ${co.company}`, `Overdue (${co.company}${grpTxt}) Total: ${fmtRsPdf(tot.pending)}`);
  }

  async function generateAndShareStockPdf() {
    const co = activeCompany();
    if (!co) return;
    const JsPDF = getJsPDF();
    if (!JsPDF) return;
    const q = ($("stockSearch").value || "").trim().toLowerCase();
    const items = co.stock.filter(s => {
      if (state.stockGroup !== "ALL" && s.group !== state.stockGroup) return false;
      if (state.stockFilter === "instock" && s.qty <= 0) return false;
      if (state.stockFilter === "zero" && s.qty > 0) return false;
      if (q && !s.item.toLowerCase().includes(q) && !s.group.toLowerCase().includes(q)) return false;
      return true;
    });

    const doc = new JsPDF({ orientation: "portrait", unit: "mm", format: "a5" });
    const pageW = doc.internal.pageSize.getWidth();
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text(co.company.toUpperCase(), pageW / 2, 10, { align: "center" });
    doc.setFontSize(8.5);
    doc.text("Closing Stock Sheet (Qty Only - Zero Qty Included)", pageW / 2, 15, { align: "center" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.text(`As on: ${co.as_on} | Items: ${items.length} | Group: ${state.stockGroup}`, pageW / 2, 19.5, { align: "center" });

    doc.autoTable({
      startY: 22.5,
      margin: { left: 6, right: 6, bottom: 8 },
      head: [["#", "Stock Item Name", "Group", "Closing Qty"]],
      body: items.map((s, idx) => [String(idx + 1), s.item, s.group, `${s.qty} ${s.unit}`]),
      theme: "grid",
      styles: { fontSize: 7, cellPadding: 1.4 },
      headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: "bold" },
      columnStyles: { 0: { cellWidth: 10, halign: "center" }, 1: { cellWidth: 74 }, 2: { cellWidth: 30 }, 3: { cellWidth: 22, halign: "right", fontStyle: "bold" } }
    });

    const fname = `Closing_Stock_${safeFilename(co.company)}_${co.as_on}.pdf`;
    await shareOrDownloadPdf(doc, fname, `Closing Stock - ${co.company}`, `Closing Stock (${co.company}) — ${items.length} items`);
  }

  function shareWhatsAppReminder() {
    const co = activeCompany();
    const p = state.selectedParty;
    if (!co || !p) return;
    const billLines = p.pending_bills.slice(0, 6).map(b => `- ${fmtTallyDate(b.date)} | ${b.ref} (${b.days}d): ${fmtINR(b.amount)}`).join("\n");
    const msg = `Namaste ${p.name},\n\n${co.company} me as on ${fmtTallyDate(co.as_on)} aapka total outstanding balance *${fmtINR(p.closing_balance)} ${p.dr_cr}* hai.\n${billLines ? "\nPending Bills:\n" + billLines + "\n" : ""}\nKripya payment jald clear karein. Dhanyawad!`;
    const phone = (p.mobile || "").replace(/\D/g, "");
    const prefix = phone.length === 10 ? "91" + phone : phone;
    const waBase = "https:" + "//wa.me/";
    window.open(`${waBase}${prefix}?text=${encodeURIComponent(msg)}`, "_blank");
  }

  // ---------------- SEARCHABLE RETAILER & ITEM PICKERS (TAB 5: ORDERS & RECEIPTS) ----------------
  function wireSearchCombo(inputId, dropdownId, getOptionsFn, onPickFn) {
    const inp = $(inputId);
    const dd = $(dropdownId);

    function renderDrop(q) {
      const term = String(q || "").trim().toLowerCase();
      const opts = getOptionsFn().filter(o =>
        !term || o.label.toLowerCase().includes(term) || (o.sub || "").toLowerCase().includes(term)
      ).slice(0, 35);

      if (!opts.length) {
        dd.innerHTML = `<div class="combo-opt"><small>No match found</small></div>`;
      } else {
        dd.innerHTML = opts.map((o, i) => `<div class="combo-opt" data-idx="${i}">
          <strong>${esc(o.label)}</strong>
          ${o.sub ? `<small>${esc(o.sub)}</small>` : ""}
        </div>`).join("");
        dd.querySelectorAll(".combo-opt[data-idx]").forEach(el => {
          el.addEventListener("mousedown", (ev) => {
            ev.preventDefault();
            const picked = opts[Number(el.dataset.idx)];
            if (picked) {
              inp.value = picked.label;
              dd.classList.add("hidden");
              onPickFn(picked);
            }
          });
        });
      }
      dd.classList.remove("hidden");
    }

    inp.addEventListener("focus", () => renderDrop(inp.value));
    inp.addEventListener("input", () => renderDrop(inp.value));
    inp.addEventListener("blur", () => setTimeout(() => dd.classList.add("hidden"), 180));
  }

  function resetEntryPickers() {
    state.orderParty = "";
    state.orderSelectedItem = null;
    state.recParty = "";
    if ($("orderPartySearch")) $("orderPartySearch").value = "";
    if ($("orderItemSearch")) $("orderItemSearch").value = "";
    if ($("orderItemSelected")) $("orderItemSelected").value = "";
    if ($("recPartySearch")) $("recPartySearch").value = "";
  }

  // ---------------- ORDERS ----------------
  function renderOrderCart() {
    $("orderCartList").innerHTML = state.orderCart.length
      ? state.orderCart.map((it, idx) => `<div class="list-item" style="padding:8px 10px; cursor:default;">
          <div><div class="li-title" style="font-size:13px;">${esc(it.item)}</div><div class="li-meta">Qty: ${it.qty} ${esc(it.unit)}</div></div>
          <button class="btn btn-sm btn-danger" data-rm="${idx}" type="button">Remove</button>
        </div>`).join("")
      : `<div class="li-meta">Order list khaali hai. Upar search karke items add karein.</div>`;
    $("orderCartList").querySelectorAll("button[data-rm]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.orderCart.splice(Number(btn.dataset.rm), 1);
        renderOrderCart();
      });
    });
  }

  async function saveFieldOrder() {
    const co = activeCompany();
    const partyName = state.orderParty || ($("orderPartySearch").value || "").trim();
    if (!co || !partyName) { alert("Pehle Retailer search karke select karein."); return; }
    if (!state.orderCart.length) { alert("Kam se kam 1 item add karein."); return; }

    const order = {
      order_id: "ORD-" + Date.now().toString().slice(-6),
      created_at: new Date().toISOString(),
      company: co.company,
      party: partyName,
      items: [...state.orderCart],
      total_qty: state.orderCart.reduce((acc, x) => acc + Number(x.qty || 0), 0),
      remarks: ($("orderRemarks").value || "").trim(),
      synced: false
    };
    state.savedOrders.unshift(order);
    state.orderCart = [];
    $("orderRemarks").value = "";
    await dbSet("orders", state.savedOrders);
    renderOrderCart();
    renderSavedOrders();
    await syncPendingOrders();
  }

  async function syncPendingOrders() {
    if (!state.session) return;
    let changed = false;
    for (const ord of state.savedOrders) {
      if (ord.synced) continue;
      try {
        const resp = await fetch(state.session.serverUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({
            action: "submit_order",
            user: state.session.user,
            pin: state.session.pin,
            device: state.session.deviceId,
            order: ord
          })
        });
        const res = await resp.json();
        if (res.ok) { ord.synced = true; changed = true; }
      } catch (e) {}
    }
    if (changed) {
      await dbSet("orders", state.savedOrders);
      renderSavedOrders();
    }
  }

  function renderSavedOrders() {
    $("savedOrdersList").innerHTML = state.savedOrders.length
      ? state.savedOrders.map(o => `<div class="list-item" style="flex-direction:column; align-items:stretch; cursor:default;">
          <div style="display:flex; justify-content:space-between;">
            <strong>${esc(o.order_id)} • ${esc(o.party)}</strong>
            <span class="badge ${o.synced ? "ok" : "zero"}">${o.synced ? "Synced" : "Pending Offline"}</span>
          </div>
          <div class="li-meta">${esc(o.company)} • ${o.items.length} items (Qty: ${o.total_qty})</div>
          <div class="li-meta">${o.items.map(i => `${esc(i.item)} x ${i.qty}`).join(", ")}</div>
        </div>`).join("")
      : `<div class="li-meta">Abhi koi order save nahi hua hai.</div>`;
  }

  // ---------------- RECEIPT ENTRY + CASH DEPOSIT PARCHI PHOTO UPLOAD ----------------
  function compressImageToJpegBase64(file, maxW = 1000, quality = 0.72) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const scale = img.width > maxW ? (maxW / img.width) : 1;
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL("image/jpeg", quality));
        };
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async function saveReceiptEntry() {
    const co = activeCompany();
    const partyName = state.recParty || ($("recPartySearch").value || "").trim();
    const amount = Number($("recAmountInput").value || 0);
    if (!co || !partyName) { alert("Pehle Retailer search karke select karein."); return; }
    if (amount <= 0) { alert("Sahi Amount (₹) dalein."); return; }

    const rec = {
      receipt_id: "RCT-" + Date.now().toString().slice(-6),
      created_at: new Date().toISOString(),
      company: co.company,
      party: partyName,
      mode: $("recModeSelect").value,
      amount: amount,
      ref_no: ($("recRefInput").value || "").trim(),
      remarks: ($("recRemarksInput").value || "").trim(),
      slip_base64: state.recSlipBase64 || "",
      slip_url: "",
      synced: false
    };
    state.savedReceipts.unshift(rec);
    state.recSlipBase64 = "";
    $("recAmountInput").value = "";
    $("recRefInput").value = "";
    $("recRemarksInput").value = "";
    $("recSlipFile").value = "";
    $("recSlipPreview").classList.add("hidden");

    await dbSet("receipts", state.savedReceipts);
    renderSavedReceipts();
    await syncPendingReceipts();
  }

  async function syncPendingReceipts() {
    if (!state.session) return;
    let changed = false;
    for (const r of state.savedReceipts) {
      if (r.synced) continue;
      try {
        const resp = await fetch(state.session.serverUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({
            action: "submit_receipt",
            user: state.session.user,
            pin: state.session.pin,
            device: state.session.deviceId,
            receipt: r
          })
        });
        const res = await resp.json();
        if (res.ok) {
          r.synced = true;
          r.slip_url = res.slip_url || "";
          r.slip_base64 = ""; // Free local storage once uploaded to Google Drive
          changed = true;
        }
      } catch (e) {}
    }
    if (changed) {
      await dbSet("receipts", state.savedReceipts);
      renderSavedReceipts();
    }
  }

  function renderSavedReceipts() {
    $("savedReceiptsList").innerHTML = state.savedReceipts.length
      ? state.savedReceipts.map(r => `<div class="list-item" style="flex-direction:column; align-items:stretch; cursor:default;">
          <div style="display:flex; justify-content:space-between;">
            <strong>${esc(r.receipt_id)} • ${esc(r.party)}</strong>
            <span class="badge ${r.synced ? "ok" : "zero"}">${r.synced ? "Synced" : "Pending Offline"}</span>
          </div>
          <div class="li-meta">${esc(r.company)} • <strong>${esc(r.mode)}</strong> • <strong style="color:#059669;">${fmtINR(r.amount)}</strong></div>
          <div class="li-meta">${r.ref_no ? "Ref: " + esc(r.ref_no) + " • " : ""}${esc(r.remarks || "")}${r.slip_url ? ` • <a href="${esc(r.slip_url)}" target="_blank">🖼 Parchi Uploaded</a>` : (r.slip_base64 ? " • 🖼 Parchi Queued" : "")}</div>
        </div>`).join("")
      : `<div class="li-meta">Abhi koi receipt entry save nahi hui hai.</div>`;
  }

  // ---------------- TAB 6: OWNER ADMIN PANEL (TARGETS + DEVICE OTP + PARCHIS) ----------------
  async function loadAdminOverview() {
    if (!state.session || !state.snapshot || state.snapshot.user.role !== "owner") return;
    $("admDevicesList").innerHTML = `<div class="li-meta">Loading live cloud admin data...</div>`;
    try {
      const base = state.session.serverUrl;
      const sep = base.includes("?") ? "&" : "?";
      const url = `${base}${sep}action=admin_overview&user=${encodeURIComponent(state.session.user)}&pin=${encodeURIComponent(state.session.pin)}`;
      const resp = await fetch(url);
      const data = await resp.json();
      if (!data.ok) throw new Error(data.error || "Failed loading admin data");
      state.adminData = data;
      renderAdminPanel();
    } catch (err) {
      $("admDevicesList").innerHTML = `<div class="error-box">Admin load error (check internet): ${esc(err.message)}</div>`;
    }
  }

  function renderAdminPanel() {
    const ad = state.adminData;
    if (!ad) return;

    // 1. Salesmen Target Dropdown + Current Targets List
    const sel = $("admSalesmanSelect");
    const prevVal = sel.value;
    sel.innerHTML = (ad.salesmen || []).map(s =>
      `<option value="${esc(s.id)}" data-name="${esc(s.name)}">${esc(s.name)} (${esc(s.company)}${s.parent_group ? " / " + esc(s.parent_group) : ""})</option>`
    ).join("");
    if (prevVal) sel.value = prevVal;

    const syncTargetInputs = () => {
      const sid = sel.value;
      const t = (ad.targets || {})[sid] || {};
      $("admSecTarget").value = t.secondary_target || "";
      $("admColTarget").value = t.collection_target || "";
    };
    sel.onchange = syncTargetInputs;
    syncTargetInputs();

    const tList = Object.values(ad.targets || {});
    $("admTargetsList").innerHTML = tList.length
      ? tList.map(t => `<div class="list-item" style="cursor:default; padding:8px 10px;">
          <div>
            <div class="li-title" style="font-size:13px;">${esc(t.salesman_name || t.salesman_id)}</div>
            <div class="li-meta">Month: ${esc(t.month)}</div>
          </div>
          <div class="li-right">
            <div class="li-meta">Sec: <strong>${fmtINR(t.secondary_target)}</strong></div>
            <div class="li-meta">Col: <strong style="color:#059669;">${fmtINR(t.collection_target)}</strong></div>
          </div>
        </div>`).join("")
      : `<div class="li-meta">Is mahine ka koi target set nahi hai. Upar se set karein.</div>`;

    // 2. Registered & Pending OTP Devices
    const devs = ad.devices || [];
    $("admDevicesList").innerHTML = devs.length
      ? devs.map(d => {
          const isPend = d.status === "PENDING_OTP";
          const isBlk = d.status === "BLOCKED";
          return `<div class="list-item" style="flex-direction:column; align-items:stretch; cursor:default;">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <strong>${esc(d.user_name || d.user_id)} (${esc(d.user_id)})</strong>
              <span class="badge ${isPend ? "warn" : (isBlk ? "zero" : "ok")}">${esc(d.status)}</span>
            </div>
            <div class="li-meta">Device: <strong>${esc(d.device_id)}</strong> • ${esc(d.device_info || "")}</div>
            ${isPend && d.otp ? `<div style="margin:6px 0; padding:6px 10px; background:#eff6ff; border-radius:8px; font-size:13px;">Registration OTP: <strong style="font-size:16px; letter-spacing:2px; color:#1d4ed8;">${esc(d.otp)}</strong></div>` : ""}
            <div style="display:flex; gap:6px; margin-top:6px;">
              ${d.status !== "APPROVED" ? `<button class="btn btn-sm btn-wa" data-devact="APPROVED" data-u="${esc(d.user_id)}" data-d="${esc(d.device_id)}">✓ Approve</button>` : ""}
              ${d.status !== "BLOCKED" ? `<button class="btn btn-sm btn-danger" data-devact="BLOCKED" data-u="${esc(d.user_id)}" data-d="${esc(d.device_id)}">✕ Block</button>` : ""}
              <button class="btn btn-sm btn-outline" data-devact="DELETE" data-u="${esc(d.user_id)}" data-d="${esc(d.device_id)}">Reset</button>
            </div>
          </div>`;
        }).join("")
      : `<div class="li-meta">Abhi koi device registered nahi hai.</div>`;

    $("admDevicesList").querySelectorAll("button[data-devact]").forEach(btn => {
      btn.addEventListener("click", async () => {
        await manageDeviceDecision(btn.dataset.u, btn.dataset.d, btn.dataset.devact);
      });
    });

    // 2b. Published App Update Info
    const au = ad.app_update || {};
    if ($("admUpdVer")) {
      if (!$("admUpdVer").value && au.version) $("admUpdVer").value = au.version;
      if (!$("admUpdCode").value && au.version_code) $("admUpdCode").value = au.version_code;
      if (!$("admUpdUrl").value && (au.raw_url || au.apk_url)) $("admUpdUrl").value = au.raw_url || au.apk_url;
      if (!$("admUpdNotes").value && au.notes) $("admUpdNotes").value = au.notes;
      $("admUpdCurrent").innerHTML = au.apk_url
        ? `Current App: <strong>v${APP_VERSION} (${APP_VERSION_CODE})</strong> • Published on Drive: <strong>v${esc(au.version)} (${au.version_code})</strong>`
        : `Current Installed App: <strong>v${APP_VERSION} (Code ${APP_VERSION_CODE})</strong> • Koi Drive update abhi publish nahi hai.`;
    }

    // 3. Recent Receipts & Cash Parchis
    const recs = ad.recent_receipts || [];
    $("admReceiptsList").innerHTML = recs.length
      ? recs.map(r => `<div class="list-item" style="flex-direction:column; align-items:stretch; cursor:default;">
          <div style="display:flex; justify-content:space-between;">
            <strong>${esc(r.party)}</strong>
            <strong style="color:#059669;">${fmtINR(r.amount)}</strong>
          </div>
          <div class="li-meta">${esc(r.salesman_name)} • ${esc(r.company)} • <strong>${esc(r.mode)}</strong></div>
          <div class="li-meta">${esc(r.ref_no || "")} ${esc(r.remarks || "")} ${r.slip_url && r.slip_url.startsWith("http") ? `• <a href="${esc(r.slip_url)}" target="_blank" style="color:#1d4ed8; font-weight:700;">🖼 View Parchi Photo</a>` : ""}</div>
        </div>`).join("")
      : `<div class="li-meta">Abhi koi field receipt nahi aayi hai.</div>`;
  }

  async function saveSalesmanTarget() {
    const sel = $("admSalesmanSelect");
    const opt = sel.options[sel.selectedIndex];
    if (!opt || !state.session) return;
    const btn = $("saveTargetBtn");
    btn.disabled = true;
    btn.textContent = "Saving...";
    try {
      const resp = await fetch(state.session.serverUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "set_target",
          user: state.session.user,
          pin: state.session.pin,
          device: state.session.deviceId,
          salesman_id: opt.value,
          salesman_name: opt.dataset.name || opt.value,
          secondary_target: Number($("admSecTarget").value || 0),
          collection_target: Number($("admColTarget").value || 0)
        })
      });
      const res = await resp.json();
      if (!res.ok) throw new Error(res.error || "Save failed");
      alert("Target saved! Salesman ke app me agle sync par real-time dikhne lagega.");
      await loadAdminOverview();
    } catch (e) {
      alert("Error: " + e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "Save Target to Cloud";
    }
  }

  async function manageDeviceDecision(targetUser, targetDevice, decision) {
    if (!state.session) return;
    try {
      const resp = await fetch(state.session.serverUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "manage_device",
          user: state.session.user,
          pin: state.session.pin,
          device: state.session.deviceId,
          target_user: targetUser,
          target_device: targetDevice,
          decision: decision
        })
      });
      const res = await resp.json();
      if (!res.ok) throw new Error(res.error || "Failed");
      await loadAdminOverview();
    } catch (e) {
      alert("Device update error: " + e.message);
    }
  }

  async function checkAppUpdate(serverUrl) {
    try {
      const base = (serverUrl || (state.session && state.session.serverUrl) || DEFAULT_CLOUD_URL).trim();
      const sep = base.includes("?") ? "&" : "?";
      const resp = await fetch(`${base}${sep}action=get_app_update`);
      const data = await resp.json();
      const u = data && data.ok ? data.update : null;
      const banner = $("updateBanner");
      if (!banner) return;
      if (u && u.apk_url && Number(u.version_code || 0) > APP_VERSION_CODE) {
        state.latestUpdate = u;
        $("updBannerVer").textContent = "v" + (u.version || u.version_code);
        $("updBannerNotes").textContent = u.notes || "Tap Update to download & install from Google Drive";
        banner.classList.remove("hidden");
        banner.style.display = "flex";
      } else {
        state.latestUpdate = null;
        banner.classList.add("hidden");
        banner.style.display = "none";
      }
    } catch (e) {
      // Ignore silently when offline
    }
  }

  function triggerApkDownload() {
    const u = state.latestUpdate;
    if (!u || !u.apk_url) return;
    const url = u.apk_url;
    try {
      const w = window.open(url, "_blank", "noopener");
      if (!w) window.location.href = url;
    } catch (e) {
      window.location.href = url;
    }
  }

  async function saveAppUpdate() {
    if (!state.session) return;
    const version = ($("admUpdVer").value || "").trim();
    const versionCode = Number($("admUpdCode").value || 0);
    const apkUrl = ($("admUpdUrl").value || "").trim();
    const notes = ($("admUpdNotes").value || "").trim();
    if (!version || versionCode <= 0 || !apkUrl) {
      alert("New Version, Version Code (e.g. 23), aur Google Drive APK Share Link teeno daalein.");
      return;
    }
    const btn = $("saveAppUpdateBtn");
    btn.disabled = true;
    btn.textContent = "Publishing...";
    try {
      const resp = await fetch(state.session.serverUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "set_app_update",
          user: state.session.user,
          pin: state.session.pin,
          device: state.session.deviceId,
          version: version,
          version_code: versionCode,
          apk_url: apkUrl,
          notes: notes
        })
      });
      const res = await resp.json();
      if (!res.ok) throw new Error(res.error || "Publish failed");
      alert("Update v" + version + " publish ho gaya! Ab sabhi salesmen ke app me 1-tap Update banner dikhne lagega.");
      await loadAdminOverview();
      checkAppUpdate(state.session.serverUrl);
    } catch (e) {
      alert("Error: " + e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "Publish Update to All Phones";
    }
  }

  // ---------------- Event Wiring & Boot ----------------
  function bindEvents() {
    $("loginBtn").addEventListener("click", async () => {
      const serverUrl = ($("serverUrlInput").value || "").trim() || DEFAULT_CLOUD_URL;
      const user = ($("userIdInput").value || "").trim();
      const pin = ($("pinInput").value || "").trim();
      if (!user || !pin) { showLogin("User ID aur PIN dono zaroori hain."); return; }
      $("loginBtn").disabled = true;
      $("loginBtn").textContent = "Syncing from Tally...";
      try {
        await performSync(serverUrl, user, pin);
        showApp();
        checkAppUpdate(serverUrl);
      } catch (e) {
        if (e.message !== "DEVICE_OTP_REQUIRED") {
          showLogin(e.message || "Sync failed. Server URL aur PIN check karein.");
        }
      } finally {
        $("loginBtn").disabled = false;
        $("loginBtn").textContent = "Sync & Login";
      }
    });

    $("verifyOtpBtn").addEventListener("click", async () => {
      const serverUrl = ($("serverUrlInput").value || "").trim() || DEFAULT_CLOUD_URL;
      const user = ($("userIdInput").value || "").trim();
      const pin = ($("pinInput").value || "").trim();
      const otp = ($("otpInput").value || "").trim();
      if (otp.length < 4) { alert("6-Digit OTP dalein."); return; }
      $("verifyOtpBtn").disabled = true;
      try {
        const base = serverUrl.replace(/\/+$/, "");
        const sep = base.includes("?") ? "&" : "?";
        const r = await fetch(`${base}${sep}action=verify_device_otp&user=${encodeURIComponent(user)}&pin=${encodeURIComponent(pin)}&device=${encodeURIComponent(getDeviceId())}&otp=${encodeURIComponent(otp)}`);
        const d = await r.json();
        if (!d.ok) throw new Error(d.error || "Invalid OTP");
        await performSync(serverUrl, user, pin);
        showApp();
      } catch (e) {
        showLogin(e.message || "OTP verification failed");
      } finally {
        $("verifyOtpBtn").disabled = false;
      }
    });

    $("recheckApproveBtn").addEventListener("click", () => $("loginBtn").click());

    $("syncNowBtn").addEventListener("click", async () => {
      if (!state.session) return;
      $("syncNowBtn").textContent = "...";
      try {
        await performSync(state.session.serverUrl, state.session.user, state.session.pin);
        showApp();
      } catch (e) {
        updateStatusPill(false, "Offline Mode");
        if (e.message !== "ACCOUNT_DISABLED" && e.message !== "DEVICE_BLOCKED") {
          alert("Offline: " + (e.message || "Using saved data"));
        }
      } finally {
        $("syncNowBtn").textContent = "↻ Sync";
      }
    });

    $("logoutBtn").addEventListener("click", async () => {
      if (!confirm("Logout karke local data clear karein?")) return;
      await dbClearAll();
      state.session = null;
      state.snapshot = null;
      showLogin();
    });

    $("companySelector").addEventListener("change", (e) => {
      state.companyIdx = Number(e.target.value || 0);
      state.stockGroup = "ALL";
      renderAllTabs();
    });

    document.querySelectorAll(".nav-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab;
        state.activeTab = tab;
        document.querySelectorAll(".nav-btn").forEach(b => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".tab-panel").forEach(p => p.classList.toggle("hidden", p.id !== `tab-${tab}`));
        if (tab === "admin") loadAdminOverview();
      });
    });

    // Entry Sub-Tabs (Order vs Receipt)
    $("entrySubTabs").querySelectorAll(".chip").forEach(ch => {
      ch.addEventListener("click", () => {
        const mode = ch.dataset.entry;
        $("entrySubTabs").querySelectorAll(".chip").forEach(c => c.classList.toggle("active", c === ch));
        $("entry-order-panel").classList.toggle("hidden", mode !== "order");
        $("entry-receipt-panel").classList.toggle("hidden", mode !== "receipt");
      });
    });

    // Searchable Retailer & Item Combos
    wireSearchCombo(
      "orderPartySearch",
      "orderPartyDropdown",
      () => (activeCompany()?.parties || []).map(p => ({ label: p.name, sub: `${p.parent_group} • Bal: ${fmtINR(p.closing_balance)} ${p.dr_cr}` })),
      (picked) => { state.orderParty = picked.label; }
    );
    wireSearchCombo(
      "orderItemSearch",
      "orderItemDropdown",
      () => (activeCompany()?.stock || []).map(s => ({ label: s.item, sub: `Stock: ${s.qty} ${s.unit} • ${s.group}`, unit: s.unit, stockQty: s.qty })),
      (picked) => {
        state.orderSelectedItem = { item: picked.label, unit: picked.unit || "NOS" };
        $("orderItemSelected").value = `${picked.label} [Stock: ${picked.stockQty} ${picked.unit}]`;
      }
    );
    wireSearchCombo(
      "recPartySearch",
      "recPartyDropdown",
      () => (activeCompany()?.parties || []).map(p => ({ label: p.name, sub: `${p.parent_group} • OS: ${fmtINR(p.closing_balance)} ${p.dr_cr}` })),
      (picked) => { state.recParty = picked.label; }
    );

    $("partySearch").addEventListener("input", renderParties);
    $("overdueSearch").addEventListener("input", renderOverdue);
    $("stockSearch").addEventListener("input", renderStock);

    $("overdueChips").querySelectorAll(".chip").forEach(ch => {
      ch.addEventListener("click", () => {
        state.overdueMinDays = Number(ch.dataset.min || 0);
        $("overdueChips").querySelectorAll(".chip").forEach(c => c.classList.toggle("active", c === ch));
        renderOverdue();
      });
    });

    $("stockFilterChips").querySelectorAll(".chip").forEach(ch => {
      ch.addEventListener("click", () => {
        state.stockFilter = ch.dataset.filter;
        $("stockFilterChips").querySelectorAll(".chip").forEach(c => c.classList.toggle("active", c === ch));
        renderStock();
      });
    });

    $("pmCloseBtn").addEventListener("click", () => $("partyModal").classList.add("hidden"));
    $("pmSubTabs").querySelectorAll(".chip").forEach(ch => {
      ch.addEventListener("click", () => {
        state.pmSubTab = ch.dataset.sub;
        $("pmSubTabs").querySelectorAll(".chip").forEach(c => c.classList.toggle("active", c === ch));
        renderPartyModalBody();
      });
    });

    $("vmCloseBtn").addEventListener("click", () => $("vchModal").classList.add("hidden"));
    $("vmSharePdfBtn").addEventListener("click", () => withBtnLoading("vmSharePdfBtn", () => generateAndShareVoucherPdf(state.selectedVoucher)));

    $("pmPdfLedgerBtn").addEventListener("click", () => withBtnLoading("pmPdfLedgerBtn", generateAndShareLedgerPdf));
    $("pmPdfLastBillBtn").addEventListener("click", () => withBtnLoading("pmPdfLastBillBtn", () => {
      const lb = state.selectedParty && state.selectedParty.last_bill;
      if (!lb) { alert("Is party ka last bill available nahi hai."); return; }
      return generateAndShareVoucherPdf(lb);
    }));
    $("pmWaReminderBtn").addEventListener("click", shareWhatsAppReminder);
    $("printOverdueBtn").addEventListener("click", () => withBtnLoading("printOverdueBtn", generateAndShareOverduePdf));
    $("printStockBtn").addEventListener("click", () => withBtnLoading("printStockBtn", generateAndShareStockPdf));

    // Order buttons
    $("addOrderItemBtn").addEventListener("click", () => {
      if (!state.orderSelectedItem) { alert("Pehle Stock Item search karke select karein."); return; }
      const qty = Math.max(1, Number($("orderItemQty").value || 1));
      state.orderCart.push({ item: state.orderSelectedItem.item, unit: state.orderSelectedItem.unit, qty });
      $("orderItemQty").value = "1";
      $("orderItemSearch").value = "";
      $("orderItemSelected").value = "";
      state.orderSelectedItem = null;
      renderOrderCart();
    });
    $("saveOrderBtn").addEventListener("click", saveFieldOrder);
    $("syncOrdersBtn").addEventListener("click", syncPendingOrders);

    // Receipt + Parchi Photo buttons
    $("recSlipFile").addEventListener("change", async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) { state.recSlipBase64 = ""; $("recSlipPreview").classList.add("hidden"); return; }
      try {
        const compressed = await compressImageToJpegBase64(file);
        state.recSlipBase64 = compressed;
        $("recSlipPreview").src = compressed;
        $("recSlipPreview").classList.remove("hidden");
      } catch (e) {
        alert("Photo read error: " + e.message);
      }
    });
    $("saveReceiptBtn").addEventListener("click", saveReceiptEntry);
    $("syncReceiptsBtn").addEventListener("click", syncPendingReceipts);

    // Admin buttons
    $("refreshAdminBtn").addEventListener("click", loadAdminOverview);
    $("saveTargetBtn").addEventListener("click", saveSalesmanTarget);
    if ($("saveAppUpdateBtn")) $("saveAppUpdateBtn").addEventListener("click", saveAppUpdate);
    if ($("updDownloadBtn")) $("updDownloadBtn").addEventListener("click", triggerApkDownload);

    window.addEventListener("online", () => {
      updateStatusPill(true, "Online");
      syncPendingOrders().catch(() => {});
      syncPendingReceipts().catch(() => {});
    });
    window.addEventListener("offline", () => updateStatusPill(false, "Offline"));
  }

  async function boot() {
    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
    bindEvents();

    const [savedSession, savedSnap, savedOrders, savedReceipts] = await Promise.all([
      dbGet("session"),
      dbGet("snapshot"),
      dbGet("orders"),
      dbGet("receipts")
    ]);
    state.savedOrders = Array.isArray(savedOrders) ? savedOrders : [];
    state.savedReceipts = Array.isArray(savedReceipts) ? savedReceipts : [];

    if (savedSession && savedSnap) {
      state.session = savedSession;
      state.snapshot = savedSnap;
      showApp();
      updateStatusPill(navigator.onLine, navigator.onLine ? "Synced" : "Offline");
      if (navigator.onLine) {
        checkAppUpdate(savedSession.serverUrl);
        performSync(savedSession.serverUrl, savedSession.user, savedSession.pin, true)
          .then(() => { showApp(); checkAppUpdate(savedSession.serverUrl); })
          .catch(() => updateStatusPill(false, "Offline Cache"));
      }
    } else {
      showLogin();
    }
  }

  boot();
})();
