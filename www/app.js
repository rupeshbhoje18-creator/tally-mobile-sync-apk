/* TallyMobileSync Offline-First Mobile App (PWA + Capacitor APK) */
(() => {
  "use strict";

  const DB_NAME = "TallyMobileSyncDB";
  const DB_VER = 1;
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
    session: null,      // { serverUrl, user, pin, sha256, deviceId }
    snapshot: null,     // decompressed JSON payload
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
    throw new Error("Browser does not support DecompressionStream('gzip'). Update Chrome/Android WebView.");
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
      $("serverUrlInput").value = (location.protocol.startsWith("http") ? "/api" : "");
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

  // ---------------- TAB 3: OVERDUE AGEING (8-BUCKET FORMAT) ----------------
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

  // ---------------- TAB 4: CLOSING STOCK (ZERO-QTY INCLUDED, ROLE-LOCKED) ----------------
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

  // ---------------- PARTY MODAL (LEDGER / BILLS / LAST BILL / PDF / WHATSAPP) ----------------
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

  // ---------------- A5 TALLY-STYLE PDF GENERATOR & WHATSAPP SHARE ----------------
  function triggerA5Print(html) {
    $("printArea").innerHTML = html;
    window.print();
  }

  function printPartyLedgerA5() {
    const co = activeCompany();
    const p = state.selectedParty;
    if (!co || !p) return;
    let running = 0, totDr = 0, totCr = 0;
    const rows = p.ledger_entries.map(e => {
      totDr += Number(e.dr || 0);
      totCr += Number(e.cr || 0);
      running += (Number(e.dr || 0) - Number(e.cr || 0));
      return `<tr>
        <td>${esc(e.date)}</td>
        <td>${esc(e.vch_type)}</td>
        <td>${esc(e.vch_no)}</td>
        <td>${esc(e.particulars)}</td>
        <td class="num">${fmtNum(e.dr)}</td>
        <td class="num">${fmtNum(e.cr)}</td>
        <td class="num">${fmtNum(Math.abs(running))} ${running >= 0 ? "Dr" : "Cr"}</td>
      </tr>`;
    }).join("");

    triggerA5Print(`
      <div class="pdf-header">
        <h2>${esc(co.company)}</h2>
        <p><strong>Ledger Account: ${esc(p.name)}</strong> (${esc(p.parent_group)})</p>
        <p>Period: ${esc(co.fy_start)} to ${esc(co.as_on)}${p.mobile ? " | Mob: " + esc(p.mobile) : ""}</p>
      </div>
      <table class="pdf-tbl">
        <thead><tr><th>Date</th><th>Type</th><th>Vch No</th><th>Particulars</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="pdf-footer">
        <span>Period Dr: ${fmtINR(totDr)} | Cr: ${fmtINR(totCr)}</span>
        <span>Closing Balance: ${fmtINR(p.closing_balance)} ${p.dr_cr}</span>
      </div>
    `);
  }

  function printLastBillA5() {
    const co = activeCompany();
    const p = state.selectedParty;
    if (!co || !p || !p.last_bill) {
      alert("Is party ka last bill available nahi hai.");
      return;
    }
    const lb = p.last_bill;
    const rows = lb.items.map((it, idx) => `<tr>
      <td>${idx + 1}</td>
      <td>${esc(it.name)}</td>
      <td class="num">${it.qty} ${esc(it.unit)}</td>
      <td class="num">${fmtNum(it.rate)}</td>
      <td class="num">${fmtNum(it.amount)}</td>
    </tr>`).join("");

    triggerA5Print(`
      <div class="pdf-header">
        <h2>${esc(co.company)}</h2>
        <p><strong>Last Sale Bill Summary</strong></p>
        <p>Party: ${esc(p.name)} | Bill No: ${esc(lb.vch_no)} | Date: ${esc(lb.date)}</p>
      </div>
      <table class="pdf-tbl">
        <thead><tr><th>#</th><th>Stock Item</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="pdf-footer">
        <span>Items: ${lb.items.length}</span>
        <span>Bill Subtotal: ${fmtINR(lb.total)}</span>
      </div>
    `);
  }

  function printOverdueA5() {
    const co = activeCompany();
    if (!co) return;
    const rows = filterOverdueParties();
    const tot = { pending: 0, lt_10: 0, d10_30: 0, d30_45: 0, d45_60: 0, d60_75: 0, d75_90: 0, d90_120: 0, gt_120: 0 };
    rows.forEach(p => { tot.pending += p.pending; BUCKET_META.forEach(([k]) => tot[k] += (p.ageing[k] || 0)); });

    const trs = rows.map(p => `<tr>
      <td>${esc(p.name)}</td>
      <td class="num"><strong>${fmtNum(p.pending)}</strong></td>
      ${BUCKET_META.map(([k]) => `<td class="num">${fmtNum(p.ageing[k])}</td>`).join("")}
    </tr>`).join("");

    triggerA5Print(`
      <div class="pdf-header">
        <h2>${esc(co.company)}</h2>
        <p><strong>Party-Wise Overdue Ageing Report</strong>${co.parent_group_filter ? " (Group: " + esc(co.parent_group_filter) + ")" : ""}</p>
        <p>As on: ${esc(co.as_on)} | Tally Closing Balance Reconciled</p>
      </div>
      <table class="pdf-tbl">
        <thead>
          <tr><th>Party's Name</th><th class="num">Pending</th><th class="num">&lt;10d</th><th class="num">10-30d</th><th class="num">30-45d</th><th class="num">45-60d</th><th class="num">60-75d</th><th class="num">75-90d</th><th class="num">90-120d</th><th class="num">&gt;120d</th></tr>
        </thead>
        <tbody>
          <tr style="font-weight:700; background:#f5f5f5;">
            <td>Grand Total (${rows.length})</td>
            <td class="num">${fmtNum(tot.pending)}</td>
            ${BUCKET_META.map(([k]) => `<td class="num">${fmtNum(tot[k])}</td>`).join("")}
          </tr>
          ${trs}
        </tbody>
      </table>
    `);
  }

  function printStockA5() {
    const co = activeCompany();
    if (!co) return;
    const trs = co.stock.map((s, idx) => `<tr>
      <td>${idx + 1}</td>
      <td>${esc(s.item)}</td>
      <td>${esc(s.group)}</td>
      <td class="num"><strong>${s.qty} ${esc(s.unit)}</strong></td>
    </tr>`).join("");

    triggerA5Print(`
      <div class="pdf-header">
        <h2>${esc(co.company)}</h2>
        <p><strong>Closing Stock Sheet (Qty Only - Zero Qty Included)</strong></p>
        <p>As on: ${esc(co.as_on)} | Total Items: ${co.stock.length}</p>
      </div>
      <table class="pdf-tbl">
        <thead><tr><th>#</th><th>Item Name</th><th>Group</th><th class="num">Closing Qty</th></tr></thead>
        <tbody>${trs}</tbody>
      </table>
    `);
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

  // ---------------- TAB 5: FIELD ORDERS (OFFLINE QUEUE + SYNC) ----------------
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
        // Offline - stays queued safely in IndexedDB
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
      const serverUrl = ($("serverUrlInput").value || "").trim() || "/api";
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

    $("pmPdfLedgerBtn").addEventListener("click", printPartyLedgerA5);
    $("pmPdfLastBillBtn").addEventListener("click", printLastBillA5);
    $("pmWaReminderBtn").addEventListener("click", shareWhatsAppReminder);
    $("printOverdueBtn").addEventListener("click", printOverdueA5);
    $("printStockBtn").addEventListener("click", printStockA5);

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
      // Silent background refresh when online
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
