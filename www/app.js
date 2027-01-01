/* TallyMobileSync Offline-First Mobile App v1.1 (PWA + Capacitor APK + Offline jsPDF WhatsApp Share) */
(() => {
  "use strict";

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

  let state = {
    session: null,
    snapshot: null,
    companyIdx: 0,
    activeTab: "dashboard",
    overdueMinDays: 0,
    stockFilter: "all",
    stockGroup: "ALL",
    selectedParty: null,
    pmSubTab: "ledger",
    orderCart: [],
    savedOrders: []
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

  // ---------------- Formatters ----------------
  function fmtINR(n) {
    const num = Number(n || 0);
    return "₹" + num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtRsPdf(n) {
    const num = Number(n || 0);
    return "Rs. " + num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtNum(n) {
    const num = Number(n || 0);
    if (!num) return "";
    return num.toLocaleString("en-IN", { maximumFractionDigits: 2 });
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

  function getDeviceId() {
    let id = localStorage.getItem("tms_device_id");
    if (!id) {
      id = "DEV-" + Math.random().toString(36).slice(2, 10).toUpperCase();
      localStorage.setItem("tms_device_id", id);
    }
    return id;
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
    throw new Error("Browser does not support DecompressionStream('gzip'). Update Android WebView.");
  }

  // ---------------- Sync Engine ----------------
  async function performSync(serverUrl, user, pin, silent = false) {
    const base = serverUrl.replace(/\/+$/, "");
    const sep = base.includes("?") ? "&" : "?";
    const clientSha = (state.session && state.session.user === user) ? (state.session.sha256 || "") : "";
    const url = `${base}${sep}action=sync&user=${encodeURIComponent(user)}&pin=${encodeURIComponent(pin)}&sha256=${encodeURIComponent(clientSha)}&device=${encodeURIComponent(getDeviceId())}`;

    const resp = await fetch(url, { method: "GET" });
    const data = await resp.json();

    if (!data.ok) {
      if (data.error === "ACCOUNT_DISABLED") {
        await dbClearAll();
        state.session = null;
        state.snapshot = null;
        showLogin("Aapka account Admin dwara disable kar diya gaya hai. Local data clear kar diya gaya hai.");
        throw new Error("ACCOUNT_DISABLED");
      }
      throw new Error(data.error || "Sync failed");
    }

    if (data.status === "up_to_date" && state.snapshot) {
      updateStatusPill(true, "Up to date");
      return state.snapshot;
    }

    const snap = await decodeSnapshotPayload(data.payload_base64);
    state.session = {
      serverUrl: base,
      user,
      pin,
      sha256: data.sha256 || "",
      deviceId: getDeviceId()
    };
    state.snapshot = snap;
    state.companyIdx = 0;

    await dbSet("session", state.session);
    await dbSet("snapshot", snap);
    updateStatusPill(true, "Synced");
    if (!silent) {
      syncPendingOrders().catch(() => {});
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

  // ---------------- Views ----------------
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

  function showApp() {
    $("loginView").classList.add("hidden");
    $("appView").classList.remove("hidden");

    const u = state.snapshot.user;
    $("topUserName").textContent = u.name || u.id;
    const gen = (state.snapshot.generated_at || "").replace("T", " ");
    const beatTxt = u.parent_group ? `Beat: ${u.parent_group}` : (u.role === "owner" ? "Owner Admin" : "All Parties");
    $("topUserMeta").textContent = `${beatTxt} • Sync: ${gen}`;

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
    renderOrderFormSelects();
    renderSavedOrders();
  }

  // ---------------- TAB 1: DASHBOARD ----------------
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

    $("dashOutstanding").textContent = fmtINR(co.summary.total_outstanding);
    $("dashPartyCount").textContent = `${co.summary.overdue_party_count} overdue / ${co.summary.party_count} parties`;
    $("dashStockCount").textContent = String(co.summary.stock_item_count);
    $("dashZeroStock").textContent = `${co.summary.zero_stock_count} items with 0 qty`;
    $("dashAsOn").textContent = `As on ${co.as_on}`;

    const bGrid = $("dashBuckets");
    bGrid.innerHTML = BUCKET_META.map(([key, lbl, hot]) => {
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

  // ---------------- TAB 2: PARTIES & LEDGER ----------------
  function renderParties() {
    const co = activeCompany();
    if (!co) return;
    const q = ($("partySearch").value || "").trim().toLowerCase();
    const list = co.parties.filter(p =>
      !q ||
      p.name.toLowerCase().includes(q) ||
      (p.address || "").toLowerCase().includes(q) ||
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
          return `<div class="list-item">
            <div>
              <div class="li-title">${esc(s.item)}</div>
              <div class="li-meta">${esc(s.group)}</div>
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

  // ---------------- PARTY MODAL ----------------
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

    if (state.pmSubTab === "ledger") {
      let running = 0;
      const rows = p.ledger_entries.map(e => {
        running += (Number(e.dr || 0) - Number(e.cr || 0));
        return `<tr>
          <td>${esc(e.date)}</td>
          <td>${esc(e.vch_type)} ${esc(e.vch_no)}</td>
          <td class="num">${fmtNum(e.dr)}</td>
          <td class="num">${fmtNum(e.cr)}</td>
          <td class="num">${fmtNum(Math.abs(running))} ${running >= 0 ? "Dr" : "Cr"}</td>
        </tr>`;
      }).join("");
      $("pmBody").innerHTML = `<div class="table-scroll"><table class="data-tbl">
        <thead><tr><th>Date</th><th>Voucher</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5">No entries in current FY</td></tr>'}</tbody>
      </table></div>`;
    } else if (state.pmSubTab === "bills") {
      const rows = p.pending_bills.map(b => `<tr>
        <td>${esc(b.date)}</td>
        <td>${esc(b.ref)}</td>
        <td class="num">${b.days} d</td>
        <td class="num" style="font-weight:700; color:#dc2626;">${fmtINR(b.amount)}</td>
      </tr>`).join("");
      $("pmBody").innerHTML = `<div class="table-scroll"><table class="data-tbl">
        <thead><tr><th>Bill Date</th><th>Ref No</th><th class="num">Age</th><th class="num">Pending</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="4">No pending bills</td></tr>'}</tbody>
      </table></div>`;
    } else {
      const lb = p.last_bill;
      if (!lb) {
        $("pmBody").innerHTML = `<div class="card li-meta">Last sale bill data available nahi hai.</div>`;
        return;
      }
      const rows = lb.items.map(it => `<tr>
        <td>${esc(it.name)}</td>
        <td class="num">${it.qty} ${esc(it.unit)}</td>
        <td class="num">${fmtINR(it.rate)}</td>
        <td class="num">${fmtINR(it.amount)}</td>
      </tr>`).join("");
      $("pmBody").innerHTML = `<div class="card" style="padding:10px;">
        <div style="font-weight:800; font-size:13px; margin-bottom:6px;">Bill No: ${esc(lb.vch_no)} | Date: ${esc(lb.date)} | Total: ${fmtINR(lb.total)}</div>
        <div class="table-scroll"><table class="data-tbl">
          <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      </div>`;
    }
  }

  // ---------------- OFFLINE jsPDF + 1-TAP ANDROID WHATSAPP SHARE ENGINE ----------------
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

    // 1. Inside Android Capacitor APK -> Save PDF to App Cache & Launch Native Share Sheet (WhatsApp!)
    if (isNative && fsPlugin && sharePlugin) {
      const dataUri = doc.output("datauristring");
      const base64Data = dataUri.split(",")[1];
      const writeRes = await fsPlugin.writeFile({
        path: filename,
        data: base64Data,
        directory: "CACHE"
      });
      const fileUri = writeRes.uri;
      await sharePlugin.share({
        title: title,
        text: caption,
        files: [fileUri],
        dialogTitle: "Share PDF via WhatsApp / Save"
      });
      return;
    }

    // 2. Inside Mobile Chrome PWA -> Web Share API with PDF file
    const pdfBlob = doc.output("blob");
    if (typeof navigator !== "undefined" && navigator.share && navigator.canShare) {
      try {
        const pdfFile = new File([pdfBlob], filename, { type: "application/pdf" });
        if (navigator.canShare({ files: [pdfFile] })) {
          await navigator.share({
            title: title,
            text: caption,
            files: [pdfFile]
          });
          return;
        }
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }

    // 3. Desktop Browser Fallback -> Instant PDF file download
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

  // 1. Party Ledger A5 Portrait PDF
  async function generateAndShareLedgerPdf() {
    const co = activeCompany();
    const p = state.selectedParty;
    if (!co || !p) return;
    const JsPDF = getJsPDF();
    if (!JsPDF) {
      window.print();
      return;
    }

    const doc = new JsPDF({ orientation: "portrait", unit: "mm", format: "a5" });
    const pageW = doc.internal.pageSize.getWidth();

    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text(co.company.toUpperCase(), pageW / 2, 10, { align: "center" });

    doc.setFontSize(9.5);
    doc.text(`Ledger Account: ${p.name}`, pageW / 2, 15, { align: "center" });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    const sub = `Period: ${co.fy_start} to ${co.as_on} | Group: ${p.parent_group}${p.mobile ? " | Mob: " + p.mobile : ""}`;
    doc.text(sub, pageW / 2, 19.5, { align: "center" });

    let running = 0, totDr = 0, totCr = 0;
    const body = p.ledger_entries.map(e => {
      const dr = Number(e.dr || 0);
      const cr = Number(e.cr || 0);
      totDr += dr;
      totCr += cr;
      running += (dr - cr);
      return [
        e.date || "",
        `${e.vch_type || ""}${e.vch_no ? " " + e.vch_no : ""}`,
        (e.particulars || "").slice(0, 26),
        dr ? fmtNum(dr) : "",
        cr ? fmtNum(cr) : "",
        `${fmtNum(Math.abs(running))} ${running >= 0 ? "Dr" : "Cr"}`
      ];
    });

    body.push([
      { content: "Period Total", colSpan: 3, styles: { fontStyle: "bold", halign: "right", fillColor: [240, 244, 250] } },
      { content: fmtNum(totDr), styles: { fontStyle: "bold", halign: "right", fillColor: [240, 244, 250] } },
      { content: fmtNum(totCr), styles: { fontStyle: "bold", halign: "right", fillColor: [240, 244, 250] } },
      { content: `${fmtNum(p.closing_balance)} ${p.dr_cr}`, styles: { fontStyle: "bold", halign: "right", fillColor: [254, 242, 242], textColor: [185, 28, 28] } }
    ]);

    doc.autoTable({
      startY: 22.5,
      margin: { left: 6, right: 6, bottom: 10 },
      head: [["Date", "Vch / No", "Particulars", "Debit", "Credit", "Balance"]],
      body: body,
      theme: "grid",
      styles: { fontSize: 6.8, cellPadding: 1.4, lineColor: [180, 180, 180], lineWidth: 0.15 },
      headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: "bold", fontSize: 7 },
      columnStyles: {
        0: { cellWidth: 16 },
        1: { cellWidth: 23 },
        2: { cellWidth: 35 },
        3: { halign: "right", cellWidth: 19 },
        4: { halign: "right", cellWidth: 19 },
        5: { halign: "right", cellWidth: 24 }
      }
    });

    const finalY = Math.min((doc.lastAutoTable ? doc.lastAutoTable.finalY : 180) + 6, 198);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.text(`Closing Balance as on ${co.as_on}: ${fmtRsPdf(p.closing_balance)} ${p.dr_cr}`, pageW - 6, finalY, { align: "right" });

    const fname = `Ledger_${safeFilename(p.name)}_${co.as_on}.pdf`;
    const caption = `Ledger Statement: ${p.name} (${co.company}) | Closing Balance: ${fmtRsPdf(p.closing_balance)} ${p.dr_cr}`;
    await shareOrDownloadPdf(doc, fname, `Ledger - ${p.name}`, caption);
  }

  // 2. Last Sale Bill A5 Portrait PDF
  async function generateAndShareLastBillPdf() {
    const co = activeCompany();
    const p = state.selectedParty;
    if (!co || !p || !p.last_bill) {
      alert("Is party ka last sale bill available nahi hai.");
      return;
    }
    const JsPDF = getJsPDF();
    if (!JsPDF) {
      window.print();
      return;
    }

    const lb = p.last_bill;
    const doc = new JsPDF({ orientation: "portrait", unit: "mm", format: "a5" });
    const pageW = doc.internal.pageSize.getWidth();

    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text(co.company.toUpperCase(), pageW / 2, 10, { align: "center" });

    doc.setFontSize(9.5);
    doc.text("LAST SALE BILL SUMMARY", pageW / 2, 15, { align: "center" });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.text(`Party: ${p.name}`, 7, 21);
    doc.text(`Bill No: ${lb.vch_no}   |   Date: ${lb.date}`, 7, 25.5);

    const body = lb.items.map((it, idx) => [
      String(idx + 1),
      it.name,
      `${it.qty} ${it.unit}`,
      fmtNum(it.rate),
      fmtNum(it.amount)
    ]);

    body.push([
      { content: `Total (${lb.items.length} items)`, colSpan: 4, styles: { fontStyle: "bold", halign: "right", fillColor: [240, 244, 250] } },
      { content: fmtRsPdf(lb.total), styles: { fontStyle: "bold", halign: "right", fillColor: [240, 244, 250] } }
    ]);

    doc.autoTable({
      startY: 29,
      margin: { left: 6, right: 6, bottom: 10 },
      head: [["#", "Stock Item", "Qty", "Rate", "Amount"]],
      body: body,
      theme: "grid",
      styles: { fontSize: 7.5, cellPadding: 1.8 },
      headStyles: { fillColor: [29, 78, 216], textColor: 255, fontStyle: "bold" },
      columnStyles: {
        0: { cellWidth: 9, halign: "center" },
        1: { cellWidth: 66 },
        2: { cellWidth: 20, halign: "right" },
        3: { cellWidth: 19, halign: "right" },
        4: { cellWidth: 22, halign: "right" }
      }
    });

    const fname = `LastBill_${safeFilename(p.name)}_${safeFilename(lb.vch_no)}.pdf`;
    const caption = `Last Bill ${lb.vch_no} (${lb.date}) - ${p.name} | Total: ${fmtRsPdf(lb.total)}`;
    await shareOrDownloadPdf(doc, fname, `Last Bill - ${p.name}`, caption);
  }

  // 3. 8-Bucket Overdue Ageing A5 Landscape PDF (Exact Reconciled Format)
  async function generateAndShareOverduePdf() {
    const co = activeCompany();
    if (!co) return;
    const rows = filterOverdueParties();
    if (!rows.length) {
      alert("Is filter me koi overdue party nahi hai.");
      return;
    }
    const JsPDF = getJsPDF();
    if (!JsPDF) {
      window.print();
      return;
    }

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
    rows.forEach(p => {
      tot.pending += p.pending;
      BUCKET_META.forEach(([k]) => tot[k] += (p.ageing[k] || 0));
    });

    const body = [
      [
        { content: `Grand Total (${rows.length})`, styles: { fontStyle: "bold", fillColor: [239, 246, 255] } },
        { content: fmtNum(tot.pending), styles: { fontStyle: "bold", halign: "right", fillColor: [239, 246, 255] } },
        ...BUCKET_META.map(([k]) => ({
          content: fmtNum(tot[k]),
          styles: { fontStyle: "bold", halign: "right", fillColor: [239, 246, 255] }
        }))
      ],
      ...rows.map(p => [
        p.name.slice(0, 34),
        fmtNum(p.pending),
        ...BUCKET_META.map(([k]) => fmtNum(p.ageing[k]))
      ])
    ];

    doc.autoTable({
      startY: 17,
      margin: { left: 5, right: 5, bottom: 8 },
      head: [["Party's Name", "Pending", "<10d", "10-30d", "30-45d", "45-60d", "60-75d", "75-90d", "90-120d", ">120d"]],
      body: body,
      theme: "grid",
      styles: { fontSize: 6.5, cellPadding: 1.2 },
      headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: "bold", fontSize: 6.6 },
      columnStyles: {
        0: { cellWidth: 46 },
        1: { halign: "right", fontStyle: "bold" },
        2: { halign: "right" },
        3: { halign: "right" },
        4: { halign: "right" },
        5: { halign: "right" },
        6: { halign: "right" },
        7: { halign: "right" },
        8: { halign: "right" },
        9: { halign: "right" }
      }
    });

    const fname = `Overdue_${safeFilename(co.company)}_${safeFilename(co.parent_group_filter || "All")}_${co.as_on}.pdf`;
    const caption = `Overdue Ageing (${co.company}${grpTxt}) as on ${co.as_on} | Total: ${fmtRsPdf(tot.pending)} (${rows.length} parties)`;
    await shareOrDownloadPdf(doc, fname, `Overdue Ageing - ${co.company}`, caption);
  }

  // 4. Closing Stock Sheet A5 Portrait PDF (Qty Only, Zero-Qty Included, Role-Locked)
  async function generateAndShareStockPdf() {
    const co = activeCompany();
    if (!co) return;
    const JsPDF = getJsPDF();
    if (!JsPDF) {
      window.print();
      return;
    }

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
    doc.text(`Closing Stock Sheet (Qty Only - Zero Qty Included)`, pageW / 2, 15, { align: "center" });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.text(`As on: ${co.as_on} | Items: ${items.length} | Group: ${state.stockGroup}`, pageW / 2, 19.5, { align: "center" });

    const body = items.map((s, idx) => [
      String(idx + 1),
      s.item,
      s.group,
      `${s.qty} ${s.unit}`
    ]);

    doc.autoTable({
      startY: 22.5,
      margin: { left: 6, right: 6, bottom: 8 },
      head: [["#", "Stock Item Name", "Group", "Closing Qty"]],
      body: body,
      theme: "grid",
      styles: { fontSize: 7, cellPadding: 1.4 },
      headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: "bold" },
      columnStyles: {
        0: { cellWidth: 10, halign: "center" },
        1: { cellWidth: 74 },
        2: { cellWidth: 30 },
        3: { cellWidth: 22, halign: "right", fontStyle: "bold" }
      }
    });

    const fname = `Closing_Stock_${safeFilename(co.company)}_${co.as_on}.pdf`;
    const caption = `Closing Stock Qty Sheet (${co.company}) as on ${co.as_on} | Total Items: ${items.length}`;
    await shareOrDownloadPdf(doc, fname, `Closing Stock - ${co.company}`, caption);
  }

  function shareWhatsAppReminder() {
    const co = activeCompany();
    const p = state.selectedParty;
    if (!co || !p) return;
    const billLines = p.pending_bills.slice(0, 6).map(b => `- ${b.date} | ${b.ref} (${b.days}d): ${fmtINR(b.amount)}`).join("\n");
    const msg = `Namaste ${p.name},\n\n${co.company} me as on ${co.as_on} aapka total outstanding balance *${fmtINR(p.closing_balance)} ${p.dr_cr}* hai.\n${billLines ? "\nPending Bills:\n" + billLines + "\n" : ""}\nKripya payment jald clear karein. Dhanyawad!`;
    const phone = (p.mobile || "").replace(/\D/g, "");
    const prefix = phone.length === 10 ? "91" + phone : phone;
    const waBase = "https:" + "//wa.me/";
    window.open(`${waBase}${prefix}?text=${encodeURIComponent(msg)}`, "_blank");
  }

  // ---------------- TAB 5: FIELD ORDERS ----------------
  function renderOrderFormSelects() {
    const co = activeCompany();
    if (!co) return;
    $("orderPartySelect").innerHTML = co.parties.map(p => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join("");
    $("orderItemSelect").innerHTML = co.stock.map(s =>
      `<option value="${esc(s.item)}" data-unit="${esc(s.unit)}">${esc(s.item)} [Stock: ${s.qty} ${esc(s.unit)}]</option>`
    ).join("");
    renderOrderCart();
  }

  function renderOrderCart() {
    $("orderCartList").innerHTML = state.orderCart.length
      ? state.orderCart.map((it, idx) => `<div class="list-item" style="padding:8px 10px;">
          <div><div class="li-title" style="font-size:13px;">${esc(it.item)}</div><div class="li-meta">Qty: ${it.qty} ${esc(it.unit)}</div></div>
          <button class="btn btn-sm btn-danger" data-rm="${idx}" type="button">Remove</button>
        </div>`).join("")
      : `<div class="li-meta">Order list khaali hai. Upar se items add karein.</div>`;
    $("orderCartList").querySelectorAll("button[data-rm]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.orderCart.splice(Number(btn.dataset.rm), 1);
        renderOrderCart();
      });
    });
  }

  async function saveFieldOrder() {
    const co = activeCompany();
    if (!co || !state.orderCart.length) {
      alert("Kam se kam 1 item add karein.");
      return;
    }
    const order = {
      order_id: "ORD-" + Date.now().toString().slice(-6),
      created_at: new Date().toISOString(),
      company: co.company,
      party: $("orderPartySelect").value,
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
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "submit_order",
            user: state.session.user,
            pin: state.session.pin,
            device: state.session.deviceId,
            order: ord
          })
        });
        const res = await resp.json();
        if (res.ok) {
          ord.synced = true;
          changed = true;
        }
      } catch (e) {
        // Offline - safely stays queued
      }
    }
    if (changed) {
      await dbSet("orders", state.savedOrders);
      renderSavedOrders();
    }
  }

  function renderSavedOrders() {
    $("savedOrdersList").innerHTML = state.savedOrders.length
      ? state.savedOrders.map(o => `<div class="list-item" style="flex-direction:column; align-items:stretch;">
          <div style="display:flex; justify-content:space-between;">
            <strong>${esc(o.order_id)} • ${esc(o.party)}</strong>
            <span class="badge ${o.synced ? "ok" : "zero"}">${o.synced ? "Synced" : "Pending Offline"}</span>
          </div>
          <div class="li-meta">${esc(o.company)} • ${o.items.length} items (Qty: ${o.total_qty})</div>
          <div class="li-meta">${o.items.map(i => `${esc(i.item)} x ${i.qty}`).join(", ")}</div>
        </div>`).join("")
      : `<div class="li-meta">Abhi koi order save nahi hua hai.</div>`;
  }

  // ---------------- Event Wiring & Boot ----------------
  function bindEvents() {
    $("loginBtn").addEventListener("click", async () => {
      const serverUrl = ($("serverUrlInput").value || "").trim() || DEFAULT_CLOUD_URL;
      const user = ($("userIdInput").value || "").trim();
      const pin = ($("pinInput").value || "").trim();
      if (!user || !pin) {
        showLogin("User ID aur PIN dono zaroori hain.");
        return;
      }
      $("loginBtn").disabled = true;
      $("loginBtn").textContent = "Syncing from Tally...";
      try {
        await performSync(serverUrl, user, pin);
        showApp();
      } catch (e) {
        showLogin(e.message || "Sync failed. Server URL aur PIN check karein.");
      } finally {
        $("loginBtn").disabled = false;
        $("loginBtn").textContent = "Sync & Login";
      }
    });

    $("syncNowBtn").addEventListener("click", async () => {
      if (!state.session) return;
      $("syncNowBtn").textContent = "...";
      try {
        await performSync(state.session.serverUrl, state.session.user, state.session.pin);
        showApp();
      } catch (e) {
        updateStatusPill(false, "Offline Mode");
        alert("Offline: " + (e.message || "Using saved data"));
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
      });
    });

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

    $("pmPdfLedgerBtn").addEventListener("click", () => withBtnLoading("pmPdfLedgerBtn", generateAndShareLedgerPdf));
    $("pmPdfLastBillBtn").addEventListener("click", () => withBtnLoading("pmPdfLastBillBtn", generateAndShareLastBillPdf));
    $("pmWaReminderBtn").addEventListener("click", shareWhatsAppReminder);
    $("printOverdueBtn").addEventListener("click", () => withBtnLoading("printOverdueBtn", generateAndShareOverduePdf));
    $("printStockBtn").addEventListener("click", () => withBtnLoading("printStockBtn", generateAndShareStockPdf));

    $("addOrderItemBtn").addEventListener("click", () => {
      const sel = $("orderItemSelect");
      const opt = sel.options[sel.selectedIndex];
      const qty = Math.max(1, Number($("orderItemQty").value || 1));
      if (!opt) return;
      state.orderCart.push({ item: opt.value, unit: opt.dataset.unit || "Nos", qty });
      $("orderItemQty").value = "1";
      renderOrderCart();
    });
    $("saveOrderBtn").addEventListener("click", saveFieldOrder);
    $("syncOrdersBtn").addEventListener("click", syncPendingOrders);

    window.addEventListener("online", () => {
      updateStatusPill(true, "Online");
      syncPendingOrders().catch(() => {});
    });
    window.addEventListener("offline", () => updateStatusPill(false, "Offline"));
  }

  async function boot() {
    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
    bindEvents();

    const [savedSession, savedSnap, savedOrders] = await Promise.all([
      dbGet("session"),
      dbGet("snapshot"),
      dbGet("orders")
    ]);
    state.savedOrders = Array.isArray(savedOrders) ? savedOrders : [];

    if (savedSession && savedSnap) {
      state.session = savedSession;
      state.snapshot = savedSnap;
      showApp();
      updateStatusPill(navigator.onLine, navigator.onLine ? "Synced" : "Offline");
      if (navigator.onLine) {
        performSync(savedSession.serverUrl, savedSession.user, savedSession.pin, true)
          .then(() => showApp())
          .catch(() => updateStatusPill(false, "Offline Cache"));
      }
    } else {
      showLogin();
    }
  }

  boot();
})();
