/* ROVARA Finance – part 1: shell, overview, invoices, money in.
   Loaded before app.js; only function/const declarations here (they use app.js helpers at call time). */
const FIN = { meta: null, sub: "overview", inv: { filter: "all", q: "" }, rc: { filter: "all" }, bl: { filter: "all", q: "" } };
const fc = c => { const n = Number(c || 0) / 100; return (n < 0 ? "−" : "") + "$" + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
const fcs = c => short(Number(c || 0) / 100);
const fdolr = v => Math.round((Number(v) || 0) * 100) / 100;
const finDays = d => Math.round((new Date(todayStr() + "T00:00") - new Date(String(d).slice(0, 10) + "T00:00")) / 864e5);
const INV_CHIP = { draft: ["neutral", "Draft"], issued: ["info", "Issued"], part_paid: ["warn", "Part paid"], paid: ["good", "Paid"], void: ["neutral", "Void"], overdue: ["bad", "Overdue"] };
const BILL_CHIP = { open: ["info", "Unpaid"], part_paid: ["warn", "Part paid"], paid: ["good", "Paid"], void: ["neutral", "Void"], overdue: ["bad", "Overdue"] };
const FIN_TABS = [["overview", "Overview"], ["invoices", "Invoices"], ["receipts", "Money in"], ["bills", "Bills & spending"], ["credits", "Credit notes"], ["recurring", "Recurring"], ["approvals", "Approvals"], ["journal", "Journal"], ["accounts", "Accounts"], ["reports", "Reports"], ["recon", "Reconcile"], ["settings", "Settings"]];

async function finMeta(force) { if (!FIN.meta || force) FIN.meta = await api("/finance/meta"); return FIN.meta; }
const finAcctOpts = (types, sel, extra = "") => FIN.meta.accounts.filter(a => a.active && (!types || types.includes(a.type))).map(a => `<option value="${a.id}" ${a.id == sel ? "selected" : ""}>${a.code} · ${esc(a.name)}</option>`).join("") + extra;
const finBankOpts = sel => FIN.meta.accounts.filter(a => a.active && ["cash", "bank"].includes(a.subtype)).map(a => `<option value="${a.id}" ${a.id == sel ? "selected" : ""}>${esc(a.name)}</option>`).join("");
const finContactOpts = (type, sel) => FIN.meta.contacts.filter(c => c.type === type).map(c => `<option value="${c.id}" ${c.id == sel ? "selected" : ""}>${esc(c.company || c.name)}${c.company ? " – " + esc(c.name) : ""}</option>`).join("");
const finCanWrite = () => FIN.meta && FIN.meta.canWrite;

function finShell(title, body, actions = "") {
  $("#view").innerHTML = `<div class="page"><div class="pagehead"><h1>${title}</h1><div style="flex:1"></div>${actions}</div>
    <div class="fin-tabs">${FIN_TABS.map(([k, l]) => `<a href="#/fin${k === "overview" ? "" : "/" + k}" class="${FIN.sub === k ? "on" : ""}">${l}${k === "approvals" && FIN.pending ? ` <span class="pill" style="background:#fdebd2;color:#b45309">${FIN.pending}</span>` : ""}</a>`).join("")}</div>${body}</div>`;
}

async function viewFinance() {
  await finMeta(); try { FIN.pending = (await api("/finance/approvals?status=pending")).length; } catch { FIN.pending = 0; }
  const sub = (location.hash.replace("#/", "").split("?")[0].split("/")[1]) || "overview";
  FIN.sub = FIN_TABS.some(t => t[0] === sub) ? sub : "overview";
  ({ overview: finOverview, invoices: finInvoices, receipts: finReceipts, bills: finBills, credits: finCredits, recurring: finRecurring, approvals: finApprovals, journal: finJournal, accounts: finAccounts, reports: finReports, recon: finRecon, settings: finSettings }[FIN.sub])();
}

// ---------------- overview ----------------
async function finOverview() {
  const o = await api("/finance/overview"), fcast = await api("/finance/forecast?weeks=8"), h = o.health, ok = h.balanced && h.arMatches && h.apMatches && h.depositsMatch, c = o.counts;
  const delta = (a, b) => b ? Math.round((a - b) / Math.abs(b) * 100) : null, nd = delta(o.thisMonth.netProfit, o.lastMonth.netProfit);
  const missing = c.crm_payments_missing + c.crm_costs_missing;
  const alerts = [];
  if (c.overdue_inv) alerts.push(["bad", `${c.overdue_inv} overdue invoice${c.overdue_inv > 1 ? "s" : ""}`, "#/fin/invoices?f=overdue"]);
  if (c.bills_due) alerts.push(["warn", `${c.bills_due} bill${c.bills_due > 1 ? "s" : ""} due within 7 days`, "#/fin/bills"]);
  if (c.drafts) alerts.push(["info", `${c.drafts} draft invoice${c.drafts > 1 ? "s" : ""} not issued`, "#/fin/invoices"]);
  if (c.pending_approvals) alerts.push(["warn", `${c.pending_approvals} request${c.pending_approvals > 1 ? "s" : ""} waiting for approval`, "#/fin/approvals"]);
  if (c.recurring_errors) alerts.push(["bad", `${c.recurring_errors} recurring entr${c.recurring_errors > 1 ? "ies" : "y"} could not post`, "#/fin/recurring"]);
  if (c.unreconciled) alerts.push(["neutral", `${c.unreconciled} bank/cash lines not reconciled`, "#/fin/recon"]);
  if (o.deposits > 0) alerts.push(["info", `${fc(o.deposits)} in customer deposits not yet applied to invoices`, "#/fin/receipts"]);
  finShell("Finance", `
    <div class="kpis" style="grid-template-columns:repeat(4,1fr)">
      <div class="kpi"><div class="l">Cash &amp; bank</div><div class="n">${fcs(o.cashTotal)}</div><div class="s">${o.cash.map(a => `${esc(a.name.split(" ")[0])} ${fcs(a.balance)}`).join(" · ")}</div></div>
      <div class="kpi"><div class="l">Owed to us</div><div class="n">${fcs(o.ar.total)}</div><div class="s">${o.ar.total ? `<b class="${o.ar.d30 + o.ar.d60 + o.ar.d90 + o.ar.d90p ? "down" : "up"}">${fcs(o.ar.d30 + o.ar.d60 + o.ar.d90 + o.ar.d90p)} overdue</b>` : "No open invoices"}</div></div>
      <div class="kpi"><div class="l">We owe</div><div class="n">${fcs(o.ap.total)}</div><div class="s">${o.ap.total ? `${fcs(o.ap.d30 + o.ap.d60 + o.ap.d90 + o.ap.d90p)} overdue` : "No unpaid bills"}</div></div>
      <div class="kpi"><div class="l">Profit this month</div><div class="n" style="color:${o.thisMonth.netProfit >= 0 ? "var(--navy)" : "var(--red)"}">${fcs(o.thisMonth.netProfit)}</div><div class="s">${fcs(o.thisMonth.totalRevenue)} revenue${nd != null ? ` · <b class="${nd >= 0 ? "up" : "down"}">${nd >= 0 ? "▲" : "▼"} ${Math.abs(nd)}%</b> vs last month` : ""}</div></div></div>
    <div class="grid2"><div class="panel"><h3>Revenue, costs and profit</h3><div class="hint">Last 6 months</div><div class="chartbox"><canvas id="f_perf"></canvas></div>
      <div class="legend"><span><i style="background:${NAVY}"></i>Revenue</span><span><i style="background:#e0623a"></i>Costs &amp; expenses</span><span><i style="background:${GOLD}"></i>Net profit</span></div></div>
      <div class="panel"><h3>Where the money goes</h3><div class="hint">This month's costs and expenses</div>${o.topExpenses.length ? `<div class="chartbox"><canvas id="f_exp"></canvas></div>` : '<div class="empty">No costs recorded this month</div>'}</div></div>
    <div class="grid3">
      <div class="panel"><h3>Cash balance</h3><div class="hint">Month-end, last 6 months</div><div class="chartbox sm"><canvas id="f_cash"></canvas></div></div>
      <div class="panel"><h3>Who owes us, by age</h3><div class="hint">Open invoices</div><div class="chartbox sm"><canvas id="f_ar"></canvas></div></div>
      <div class="panel"><h3>What needs attention</h3><div class="hint">Tap to open</div>${alerts.length ? alerts.map(([cls, t, href]) => `<a class="alertrow" href="${href}"><span class="chip ${cls}">!</span>${esc(t)}</a>`).join("") : '<div class="empty" style="padding:14px">Nothing urgent. Nice.</div>'}
        ${o.lockDate ? `<div class="hint" style="margin-top:10px">Books locked up to ${fdate(o.lockDate)}</div>` : ""}</div></div>
    <div class="panel" style="margin-bottom:16px"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px"><div><h3>Cash forecast, next 8 weeks</h3><div class="hint" style="margin-bottom:6px">From open invoices, unpaid bills and recurring entries${fcast.negative ? ` · <b style="color:var(--red)">cash is forecast to run out</b>` : ` · lowest point ${fcs(fcast.lowest.balance)}`}</div></div><a class="btn sm" href="#/fin/reports?r=forecast">Full forecast</a></div><div class="chartbox sm"><canvas id="f_fc"></canvas></div></div>
    <div class="grid2e">
      <div class="panel"><h3>Books health</h3><div class="hint">Automatic cross-checks between the ledger and the invoices, bills and deposits behind it</div>
        ${[["Debits equal credits", h.balanced, ""], ["Receivables match open invoices", h.arMatches, h.arDiff], ["Payables match unpaid bills", h.apMatches, h.apDiff], ["Customer deposits match unapplied receipts", h.depositsMatch, h.depositsDiff]].map(([t, good, diff]) => `<div class="hrow"><span class="chip ${good ? "good" : "bad"}">${good ? "OK" : "Check"}</span>${t}${!good && diff ? ` <b style="color:var(--red)">(off by ${fc(diff)})</b>` : ""}</div>`).join("")}</div>
      <div class="panel"><h3>CRM → books</h3><div class="hint">Payments and costs entered in the CRM post to the ledger automatically.</div>
        ${missing ? `<div class="hrow"><span class="chip warn">${missing}</span>CRM records are not in the books yet (${c.crm_payments_missing} payments, ${c.crm_costs_missing} costs)</div>${S.user.role === "admin" ? '<button class="btn primary sm" id="f_bf" style="margin-top:10px">Bring them into the books</button>' : '<div class="hint" style="margin-top:8px">An administrator can import them.</div>'}` : '<div class="hrow"><span class="chip good">OK</span>Everything in the CRM is in the books</div>'}
        <div class="hrow" style="margin-top:6px"><span class="chip neutral">↗</span><a href="#/fin/invoices?new=1" style="color:var(--blue)">Invoice an accepted quotation</a></div></div></div>`,
    finCanWrite() ? `<button class="btn" id="f_move">Move money</button><button class="btn" id="f_spend">Spend money</button><button class="btn primary" id="f_newinv">${ic("plus")} New invoice</button>` : "");
  on("#f_newinv", () => invoiceModal()); on("#f_spend", () => spendModal()); on("#f_move", () => transferModal());
  on("#f_bf", async () => {
    const pv = await api("/finance/backfill", { method: "POST", body: { preview: true } });
    if (!confirm(`This posts ${pv.invoices} invoices, ${pv.payments} payments and ${pv.costs} costs from the CRM into the ledger using their original dates.\n\nContinue?`)) return;
    try { const r = await api("/finance/backfill", { method: "POST", body: {} }); toast(`Posted ${r.invoices} invoices, ${r.payments} payments, ${r.costs} costs`); finOverview(); } catch (e) { toast(e.message); }
  });
  if (typeof Chart === "undefined") return;
  setupChartDefaults();
  const lab = o.monthly.map(m => new Date(m.month + "-01").toLocaleString("en", { month: "short" })), ctx = $("#f_perf").getContext("2d");
  mk("f_perf", { data: { labels: lab, datasets: [
    { type: "bar", label: "Revenue", data: o.monthly.map(m => m.revenue / 100), backgroundColor: gradient(ctx, "#2a5bb8", NAVY, 280), borderRadius: 8, maxBarThickness: 30 },
    { type: "bar", label: "Costs & expenses", data: o.monthly.map(m => (m.cogs + m.opex) / 100), backgroundColor: "#e0623a", borderRadius: 8, maxBarThickness: 30 },
    { type: "line", label: "Net profit", data: o.monthly.map(m => m.net / 100), borderColor: GOLD, backgroundColor: GOLD, tension: .4, borderWidth: 3, pointRadius: 4 }] },
    options: { maintainAspectRatio: false, interaction: { mode: "index", intersect: false }, scales: { x: { grid: { display: false } }, y: { grid: GRID, border: { display: false }, ticks: { callback: v => short(v) } } }, plugins: { tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ${money(c.raw)}` } } } } });
  if (o.topExpenses.length) { const cols = ["#0B2D6B", "#D4AF37", "#12a06f", "#7c4ddb", "#e0623a", "#64708f"];
    mk("f_exp", { type: "doughnut", data: { labels: o.topExpenses.map(x => x.name), datasets: [{ data: o.topExpenses.map(x => x.amount / 100), backgroundColor: cols, borderWidth: 3, borderColor: "#fff" }] }, options: { maintainAspectRatio: false, cutout: "66%", plugins: { legend: { display: true, position: "right", labels: { boxWidth: 10, font: { size: 11 } } }, tooltip: { callbacks: { label: c => ` ${c.label}: ${money(c.raw)}` } } } } }); }
  forecastChart("f_fc", fcast);
  const c3 = $("#f_cash").getContext("2d");
  mk("f_cash", { type: "line", data: { labels: lab, datasets: [{ data: o.monthly.map(m => m.cashClose / 100), borderColor: NAVY, backgroundColor: gradient(c3, "rgba(11,45,107,.25)", "rgba(11,45,107,0)", 230), fill: true, tension: .4, borderWidth: 3, pointRadius: 4 }] }, options: { maintainAspectRatio: false, scales: { x: { grid: { display: false } }, y: { grid: GRID, border: { display: false }, ticks: { callback: v => short(v) } } }, plugins: { tooltip: { callbacks: { label: c => ` ${money(c.raw)}` } } } } });
  mk("f_ar", { type: "bar", data: { labels: ["Not due", "1–30", "31–60", "61–90", "90+"], datasets: [{ data: [o.ar.current, o.ar.d30, o.ar.d60, o.ar.d90, o.ar.d90p].map(v => v / 100), backgroundColor: [NAVY, GOLD, "#e0903a", "#e0623a", "#b42318"], borderRadius: 8, maxBarThickness: 34 }] }, options: { maintainAspectRatio: false, scales: { x: { grid: { display: false } }, y: { grid: GRID, border: { display: false }, beginAtZero: true, ticks: { callback: v => short(v) } } }, plugins: { tooltip: { callbacks: { label: c => ` ${money(c.raw)}` } } } } });
}

// ---------------- invoices ----------------
async function finInvoices() {
  const qp = new URLSearchParams(location.hash.split("?")[1] || ""); if (qp.get("f")) FIN.inv.filter = qp.get("f");
  const st = FIN.inv.filter, rows = await api(`/finance/invoices?${new URLSearchParams({ status: st === "all" ? "" : st, q: FIN.inv.q })}`);
  const all = await api("/finance/invoices"), cnt = k => all.filter(r => k === "all" ? true : k === "open" ? ["issued", "part_paid"].includes(r.status) : k === "overdue" ? r.overdue : r.status === k).length;
  const tot = rows.filter(r => !["void", "draft"].includes(r.status));
  finShell("Invoices", `<div class="toolbar"><div class="tabs" id="f_if" style="margin:0">${[["all", "All"], ["draft", "Draft"], ["open", "Open"], ["overdue", "Overdue"], ["paid", "Paid"], ["void", "Void"]].map(([k, l]) => `<button data-k="${k}" class="${st === k ? "on" : ""}">${l} <span class="pill" style="margin-left:4px">${cnt(k)}</span></button>`).join("")}</div><div class="sp"></div><div class="tsearch">${ic("search")}<input id="f_iq" placeholder="Search" value="${esc(FIN.inv.q)}"></div></div>
    <div class="tablewrap"><table class="tbl"><thead><tr><th>Invoice</th><th>Customer</th><th>Issued</th><th>Due</th><th style="text-align:right">Total</th><th style="text-align:right">Balance</th><th>Status</th></tr></thead><tbody>
    ${rows.map(r => { const [cls, l] = INV_CHIP[r.overdue ? "overdue" : r.status]; return `<tr class="click" data-id="${r.id}"><td><b>${r.number}</b><div class="sub">${esc(r.deal_title || "")}</div></td><td>${esc(r.customer_company || r.customer_name)}</td><td>${fdate(r.issue_date)}</td><td style="${r.overdue ? "color:var(--red);font-weight:700" : ""}">${fdate(r.due_date)}${r.overdue ? `<div class="sub" style="color:var(--red)">${finDays(r.due_date)}d late</div>` : ""}</td><td style="text-align:right;font-weight:700">${fc(r.total_c)}</td><td style="text-align:right">${r.balance_c ? fc(r.balance_c) : "—"}</td><td><span class="chip ${cls}">${l}</span></td></tr>`; }).join("") || '<tr><td colspan="7" class="empty">No invoices here yet.</td></tr>'}</tbody></table></div>
    <div class="hint" style="margin-top:8px">${tot.length} invoices · ${fc(tot.reduce((a, r) => a + r.total_c, 0))} invoiced · ${fc(tot.reduce((a, r) => a + r.balance_c, 0))} still to collect</div>`,
    `<a class="btn" href="/api/crm/finance/invoices?format=csv">Export CSV</a>${finCanWrite() ? `<button class="btn primary" id="f_newinv">${ic("plus")} New invoice</button>` : ""}`);
  $$("#f_if button").forEach(b => b.onclick = () => { FIN.inv.filter = b.dataset.k; finInvoices(); });
  let t; $("#f_iq").oninput = e => { clearTimeout(t); t = setTimeout(() => { FIN.inv.q = e.target.value; finInvoices(); }, 300); };
  $$("tr.click").forEach(tr => tr.onclick = () => invoiceDrawer(tr.dataset.id)); on("#f_newinv", () => invoiceModal());
  if (qp.get("new") === "1") { history.replaceState(null, "", "#/fin/invoices"); invoiceModal(); }
}

async function invoiceDrawer(id) {
  const i = await api("/finance/invoices/" + id), ov = $("#overlay"), [cls, lab] = INV_CHIP[i.overdue ? "overdue" : i.status], w = finCanWrite();
  ov.innerHTML = `<div class="scrim" id="sc"></div><aside class="drawer"><div class="dhead"><div style="flex:1"><div class="id">${esc(i.customer_company || i.customer_name)}${i.deal_title ? " · " + esc(i.deal_title) : ""}</div><h2>${i.number} <span class="chip ${cls}" style="vertical-align:middle">${lab}</span></h2></div><button class="x" id="dx">${ic("x")}</button></div>
    <div class="dbody"><div class="kv" style="margin-bottom:14px"><div><label>Issued</label><b>${fdate(i.issue_date)}</b></div><div><label>Due</label><b style="${i.overdue ? "color:var(--red)" : ""}">${fdate(i.due_date)}</b></div><div><label>Total</label><b>${fc(i.total_c)}</b></div><div><label>Balance</label><b style="color:${i.balance_c ? "var(--red)" : "var(--green)"}">${fc(i.balance_c)}</b></div></div>
      <div class="panel" style="margin-bottom:14px"><h3 style="margin-bottom:8px">Lines</h3><table class="tbl"><tbody>${i.items.map(x => `<tr><td>${esc(x.description)}</td><td style="text-align:right">${x.qty} × ${fc(x.unit_price_c)}</td><td style="text-align:right;font-weight:600">${fc(Math.round(x.qty * x.unit_price_c))}</td></tr>`).join("")}</tbody></table>
        <div class="invtot"><div><span>Subtotal</span><span>${fc(i.subtotal_c)}</span></div>${i.discount_c ? `<div><span>Discount</span><span>−${fc(i.discount_c)}</span></div>` : ""}${i.shipping_c ? `<div><span>Shipping</span><span>${fc(i.shipping_c)}</span></div>` : ""}${i.tax_c ? `<div><span>Tax ${i.tax_pct}%</span><span>${fc(i.tax_c)}</span></div>` : ""}<div class="g"><span>Total</span><span>${fc(i.total_c)}</span></div></div></div>
      <div class="panel" style="margin-bottom:14px"><h3 style="margin-bottom:8px">Payments applied</h3>${(i.credit_allocations || []).map(c => `<div class="hrow"><span class="chip info">credit note</span><a href="#" data-cn="${c.credit_note_id}" style="color:var(--blue)">${c.number}</a> <b style="color:var(--green)">${fc(c.amount_c)}</b><span style="flex:1"></span>${w ? `<button class="btn sm" data-ucn="${c.id}">Remove</button>` : ""}</div>`).join("")}${i.allocations.length ? `<table class="tbl"><tbody>${i.allocations.map(a => `<tr><td>${fdate(a.rdate)}</td><td>${a.receipt_no}<div class="sub">${esc(a.method || "")}${a.reference ? " · " + esc(a.reference) : ""}</div></td><td style="text-align:right;font-weight:700;color:var(--green)">${fc(a.amount_c)}</td><td style="width:60px">${w ? `<button class="btn sm" data-unapply="${a.id}">Remove</button>` : ""}</td></tr>`).join("")}</tbody></table>` : '<div class="empty" style="padding:10px">No payments yet.</div>'}</div>
      <div id="i_rem"></div><div id="i_att"></div>
      ${i.link && i.status !== "draft" ? `<div class="hint" style="margin-top:10px">Customer link: <a href="${esc(i.link)}" target="_blank" style="color:var(--blue)">${esc(i.link.replace(/^https?:\/\//, "").slice(0, 46))}…</a>${i.viewed_at ? " · viewed by the customer" : ""}</div>` : ""}</div>
    <div class="dfoot"><div style="display:flex;gap:8px;flex-wrap:wrap">${w && ["issued", "part_paid", "paid"].includes(i.status) ? `<button class="btn sm" id="i_cn">Issue credit note</button>` : ""}${w && i.status !== "void" ? `<button class="btn sm danger" id="i_void">${i.status === "draft" ? "Delete draft" : "Void"}</button>` : ""}${i.status !== "draft" ? `<button class="btn sm" id="i_view">View / print</button><button class="btn sm" id="i_copy">Copy link</button>` : ""}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">${w && i.status === "draft" ? `<button class="btn sm" id="i_edit">Edit</button><button class="btn sm gold" id="i_issue">Issue invoice</button>` : ""}${w && ["issued", "part_paid"].includes(i.status) ? `<button class="btn sm" id="i_send">Send</button><button class="btn sm gold" id="i_pay">Record payment</button>` : ""}</div></div></aside>`;
  const close = () => { ov.innerHTML = ""; }, reload = () => { invoiceDrawer(id); if (FIN.sub === "invoices") finInvoices(); };
  $("#sc").onclick = $("#dx").onclick = close;
  const go = async (fn, msg) => { try { await fn(); if (msg) toast(msg); reload(); } catch (e) { toast(e.message); } };
  on("#i_view", () => window.open(i.link, "_blank")); on("#i_copy", async () => { await navigator.clipboard.writeText(i.link).catch(() => prompt("Copy this link:", i.link)); toast("Link copied"); });
  on("#i_issue", () => { if (confirm(`Issue ${i.number} for ${fc(i.total_c)}? This posts to the books and can't be edited afterwards (only voided).`)) go(() => api(`/finance/invoices/${id}/issue`, { method: "POST" }), "Invoice issued"); });
  on("#i_edit", () => invoiceModal(id)); on("#i_cn", () => creditNoteModal({ invoice_id: id, after: reload }));
  $$("[data-cn]").forEach(a => a.onclick = e => { e.preventDefault(); creditNoteDrawer(a.dataset.cn); });
  $$("[data-ucn]").forEach(b => b.onclick = () => { if (confirm("Take this credit note back off the invoice?")) go(() => api(`/finance/credit-allocations/${b.dataset.ucn}/remove`, { method: "POST" }), "Removed"); }); on("#i_void", () => { if (confirm(i.status === "draft" ? "Delete this draft?" : `Void ${i.number}? Payments applied to it are released back as customer credit, and the entry is reversed in the books.`)) go(() => api(`/finance/invoices/${id}/void`, { method: "POST" }), "Done"); });
  on("#i_pay", () => receiptModal({ customer_id: i.customer_id, deal_id: i.deal_id, amount: i.balance_c / 100, invoice_id: id, after: reload }));
  on("#i_send", async () => { let method = "email"; if (!i.customer_email) { if (!confirm("This customer has no email on file. Mark as sent and copy the link to share it yourself?")) return; method = "manual"; } else if (!confirm(`Email ${i.number} to ${i.customer_name} <${i.customer_email}>?`)) return;
    try { const r = await api(`/finance/invoices/${id}/send`, { method: "POST", body: { method } }); if (method === "manual") await navigator.clipboard.writeText(r.link).catch(() => {}); toast(method === "manual" ? "Marked as sent. Link copied." : "Invoice emailed"); } catch (e) { toast(e.message); } });
  attachPanel("invoice", id, "#i_att");
  if (["issued", "part_paid"].includes(i.status)) (async () => { const hist = await api(`/finance/invoices/${id}/reminders`).catch(() => []);
    $("#i_rem").innerHTML = `<div class="panel" style="margin-top:14px"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><h3>Payment reminders</h3>${w ? `<div style="display:flex;gap:6px"><button class="btn sm" id="i_rsend">Send reminder now</button><button class="btn sm" id="i_rtog">${i.no_reminders ? "Resume automatic reminders" : "Stop automatic reminders"}</button></div>` : ""}</div>
      ${i.no_reminders ? '<div class="chip neutral" style="margin:6px 0">Automatic reminders are stopped for this invoice</div>' : ""}${hist.length ? hist.map(h => `<div class="hrow"><span class="chip ${h.ok ? "good" : "bad"}">${h.ok ? "sent" : "failed"}</span>${esc(h.sent_to)} · ${ago(h.sent_at)}${h.manual ? " · by " + esc(h.user_name || "staff") : ""}</div>`).join("") : '<div class="hint">No reminders sent yet.</div>'}</div>`;
    on("#i_rsend", async () => { if (!i.customer_email) return toast("This customer has no email address"); if (!confirm(`Email a payment reminder to ${i.customer_name} <${i.customer_email}>?`)) return; try { await api(`/finance/invoices/${id}/reminder`, { method: "POST" }); toast("Reminder sent"); reload(); } catch (e) { toast(e.message); } });
    on("#i_rtog", async () => { await api(`/finance/invoices/${id}/reminders-toggle`, { method: "POST", body: { off: !i.no_reminders } }); reload(); }); })();
  $$("[data-unapply]").forEach(b => b.onclick = () => { if (confirm("Remove this payment from the invoice? It goes back to the customer's credit.")) go(() => api(`/finance/allocations/${b.dataset.unapply}/remove`, { method: "POST" }), "Removed"); });
}

async function invoiceModal(editId) {
  await finMeta(); const unin = editId ? [] : await api("/finance/uninvoiced"), ex = editId ? await api("/finance/invoices/" + editId) : null;
  const deals = await api("/deals?status=all");
  const items = ex ? ex.items.map(x => ({ description: x.description, qty: x.qty, price: x.unit_price_c / 100 })) : [{ description: "", qty: 1, price: 0 }];
  const td = todayStr(), due = new Date(Date.now() + 864e5 * (Number(FIN.meta.settings.terms_days) || 14)), dstr = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, "0")}-${String(due.getDate()).padStart(2, "0")}`;
  const row = (i, n) => `<tr><td><input class="id_d" value="${esc(i.description)}" placeholder="Description"></td><td><input class="id_q" type="number" min="0.01" step="any" value="${i.qty}"></td><td><input class="id_p" type="number" min="0" step="any" value="${i.price}"></td><td class="id_a" style="text-align:right;font-weight:600;white-space:nowrap"></td><td><button type="button" class="x" data-rm>${ic("x")}</button></td></tr>`;
  mopen(`<h2>${ex ? "Edit " + ex.number : "New invoice"}</h2><form id="invf">
    ${!ex && unin.length ? `<label class="field"><span>Start from an accepted quotation</span><select id="i_q"><option value="">— or enter manually —</option>${unin.map(u => `<option value="${u.quote_id}">${u.quote_no} · ${esc(u.customer_company || u.customer_name)} · ${esc(u.title)} · ${money2(u.total)}</option>`).join("")}</select></label>` : ""}
    <div id="i_manual"><div class="row2"><label class="field"><span>Customer *</span><select id="i_c" ${ex ? "disabled" : ""}><option value="">Select…</option>${finContactOpts("customer", ex && ex.customer_id)}</select></label>
      <label class="field"><span>Deal (optional)</span><select id="i_d"><option value="">None</option>${deals.map(d => `<option value="${d.id}" data-c="${d.customer_id}" data-div="${d.division}" ${ex && ex.deal_id === d.id ? "selected" : ""}>${esc(d.title)}</option>`).join("")}</select></label></div>
    <div class="row2"><label class="field"><span>Issue date</span><input id="i_is" type="date" value="${ex ? String(ex.issue_date).slice(0, 10) : td}"></label><label class="field"><span>Due date</span><input id="i_du" type="date" value="${ex && ex.due_date ? String(ex.due_date).slice(0, 10) : dstr}"></label></div>
    <label class="field"><span>Division (which sales account)</span><select id="i_dv">${["Motors", "Homes", "Technology", "Trading"].map(d => `<option ${ex && ex.division === d ? "selected" : ""}>${d}</option>`).join("")}</select></label>
    <div style="overflow-x:auto"><table class="tbl qt" style="min-width:520px"><thead><tr><th>Description</th><th style="width:80px">Qty</th><th style="width:120px">Unit price</th><th style="width:110px;text-align:right">Amount</th><th style="width:34px"></th></tr></thead><tbody id="i_rows">${items.map(row).join("")}</tbody></table></div>
    <button type="button" class="btn sm" id="i_add" style="margin:8px 0 14px">${ic("plus")} Add line</button>
    <div class="qgrid"><div><div class="row2"><label class="field"><span>Discount ($)</span><input id="i_disc" type="number" min="0" step="any" value="${ex ? ex.discount_c / 100 : 0}"></label><label class="field"><span>Shipping ($)</span><input id="i_ship" type="number" min="0" step="any" value="${ex ? ex.shipping_c / 100 : 0}"></label></div>
      <label class="field"><span>Tax (%)</span><input id="i_tax" type="number" min="0" step="any" value="${ex ? ex.tax_pct : FIN.meta.settings.tax_pct_default}"></label></div><div class="qtot" id="i_tot"></div></div>
    <label class="field"><span>Notes</span><input id="i_notes" value="${esc(ex ? ex.notes : "")}"></label></div>
    <div class="err" id="i_err"></div><div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="i_x">Cancel</button><button class="btn" id="i_save" type="submit">Save draft</button>${ex ? "" : '<button class="btn primary" id="i_saveissue" type="button">Save &amp; issue</button>'}</div></form>`, true);
  const rows = () => $$("#i_rows tr"), read = () => rows().map(tr => ({ description: $(".id_d", tr).value, qty: Number($(".id_q", tr).value) || 0, unit_price: Number($(".id_p", tr).value) || 0 }));
  const recalc = () => { const its = read(); let sub = 0; rows().forEach((tr, n) => { const a = its[n].qty * its[n].unit_price; sub += a; $(".id_a", tr).textContent = money2(a); }); const disc = Math.min(Number($("#i_disc").value) || 0, sub), tax = (sub - disc) * (Number($("#i_tax").value) || 0) / 100, ship = Number($("#i_ship").value) || 0;
    $("#i_tot").innerHTML = `<div><span>Subtotal</span><span>${money2(sub)}</span></div>${disc ? `<div><span>Discount</span><span>−${money2(disc)}</span></div>` : ""}${ship ? `<div><span>Shipping</span><span>${money2(ship)}</span></div>` : ""}${tax ? `<div><span>Tax</span><span>${money2(tax)}</span></div>` : ""}<div class="g"><span>Total</span><span>${money2(sub - disc + tax + ship)}</span></div>`; };
  const bind = () => { $$("#i_rows input").forEach(i => i.oninput = recalc); $$("[data-rm]").forEach(b => b.onclick = () => { if (rows().length > 1) { b.closest("tr").remove(); recalc(); } }); };
  on("#i_add", () => { $("#i_rows").insertAdjacentHTML("beforeend", row({ description: "", qty: 1, price: 0 })); bind(); recalc(); }); ["i_disc", "i_ship", "i_tax"].forEach(k => $("#" + k).oninput = recalc); bind(); recalc(); on("#i_x", mclose);
  $("#i_d").onchange = () => { const o = $("#i_d").selectedOptions[0]; if (o && o.dataset.c) { $("#i_c").value = o.dataset.c; $("#i_dv").value = o.dataset.div; } };
  if ($("#i_q")) $("#i_q").onchange = () => $("#i_manual").classList.toggle("hidden", !!$("#i_q").value);
  const submit = async issue => {
    const body = { issue, issue_date: $("#i_is").value, due_date: $("#i_du").value, notes: $("#i_notes").value };
    if ($("#i_q") && $("#i_q").value) body.quote_id = Number($("#i_q").value);
    else { Object.assign(body, { customer_id: $("#i_c").value, deal_id: $("#i_d").value || null, division: $("#i_dv").value, items: read().filter(i => i.description.trim()), discount: $("#i_disc").value, shipping: $("#i_ship").value, tax_pct: $("#i_tax").value }); if (!body.customer_id && !ex) return $("#i_err").textContent = "Choose a customer"; }
    try { const r = ex ? await api("/finance/invoices/" + editId, { method: "PUT", body }) : await api("/finance/invoices", { method: "POST", body }); mclose(); toast(issue ? "Invoice issued" : "Draft saved"); if (FIN.sub === "invoices") finInvoices(); else if (FIN.sub === "overview") finOverview(); invoiceDrawer(ex ? editId : r.id); } catch (e) { $("#i_err").textContent = e.message; }
  };
  $("#invf").onsubmit = e => { e.preventDefault(); submit(false); }; on("#i_saveissue", () => submit(true));
}

// ---------------- money in (receipts) ----------------
async function finReceipts() {
  const f = FIN.rc.filter, rows = await api("/finance/receipts" + (f === "unapplied" ? "?unapplied=1" : "")), unap = rows.reduce((a, r) => a + (r.unapplied_c || 0), 0);
  finShell("Money in", `<div class="toolbar"><div class="tabs" id="f_rf" style="margin:0">${[["all", "All receipts"], ["unapplied", "Credit not yet applied"]].map(([k, l]) => `<button data-k="${k}" class="${f === k ? "on" : ""}">${l}</button>`).join("")}</div><div class="sp"></div><span class="sub">Unapplied credit: <b>${fc(unap)}</b></span></div>
    <div class="tablewrap"><table class="tbl"><thead><tr><th>Receipt</th><th>Date</th><th>Customer</th><th>Method</th><th style="text-align:right">Amount</th><th style="text-align:right">Unapplied</th><th></th></tr></thead><tbody>
    ${rows.map(r => `<tr><td><b>${r.number}</b>${r.kind === "refund" ? ' <span class="chip bad">refund</span>' : ""}${r.voided_journal_id ? ' <span class="chip neutral">void</span>' : ""}<div class="sub">${esc(r.deal_title || "")}</div></td><td>${fdate(r.rdate)}</td><td>${esc(r.customer_company || r.customer_name || "")}</td><td>${esc(r.method || "")}<div class="sub">${esc(r.reference || "")}</div></td>
      <td style="text-align:right;font-weight:700;color:${r.kind === "refund" ? "var(--red)" : "var(--green)"}">${r.kind === "refund" ? "−" : ""}${fc(r.amount_c)}</td><td style="text-align:right">${r.unapplied_c ? fc(r.unapplied_c) : "—"}</td>
      <td style="text-align:right;white-space:nowrap">${finCanWrite() && !r.voided_journal_id ? `${r.unapplied_c ? `<button class="btn sm" data-apply="${r.id}" data-c="${r.customer_id}" data-u="${r.unapplied_c}">Apply to invoice</button> ` : ""}<button class="btn sm danger" data-void="${r.id}">Void</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="7" class="empty">No receipts yet.</td></tr>'}</tbody></table></div>`,
    `<a class="btn" href="/api/crm/finance/receipts?format=csv">Export CSV</a>${finCanWrite() ? `<button class="btn primary" id="f_newrc">${ic("plus")} Record receipt</button>` : ""}`);
  $$("#f_rf button").forEach(b => b.onclick = () => { FIN.rc.filter = b.dataset.k; finReceipts(); }); on("#f_newrc", () => receiptModal({ after: finReceipts }));
  $$("[data-void]").forEach(b => b.onclick = async () => { if (confirm("Void this receipt? Any invoice payments from it are removed, the entry is reversed, and a linked CRM payment is deleted.")) { try { await api(`/finance/receipts/${b.dataset.void}/void`, { method: "POST" }); toast("Receipt voided"); finReceipts(); } catch (e) { toast(e.message); } } });
  $$("[data-apply]").forEach(b => b.onclick = async () => {
    const invs = (await api(`/finance/invoices?customer=${b.dataset.c}&status=open`)); if (!invs.length) return toast("This customer has no open invoices");
    mopen(`<h2>Apply credit to an invoice</h2><form id="apf"><label class="field"><span>Invoice</span><select id="ap_i">${invs.map(i => `<option value="${i.id}" data-b="${i.balance_c}">${i.number} · balance ${fc(i.balance_c)}</option>`).join("")}</select></label>
      <label class="field"><span>Amount ($)</span><input id="ap_a" type="number" step="0.01" min="0.01" required></label><div class="err" id="ap_e"></div><div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="ap_x">Cancel</button><button class="btn primary">Apply</button></div></form>`);
    const sync = () => { $("#ap_a").value = (Math.min(Number(b.dataset.u), Number($("#ap_i").selectedOptions[0].dataset.b)) / 100).toFixed(2); }; $("#ap_i").onchange = sync; sync(); on("#ap_x", mclose);
    $("#apf").onsubmit = async e => { e.preventDefault(); try { await api(`/finance/receipts/${b.dataset.apply}/allocate`, { method: "POST", body: { invoice_id: $("#ap_i").value, amount: $("#ap_a").value } }); mclose(); toast("Applied"); finReceipts(); } catch (er) { $("#ap_e").textContent = er.message; } };
  });
}

async function receiptModal(pre = {}) {
  await finMeta(); const deals = await api("/deals?status=all");
  mopen(`<h2>Record ${pre.kind === "refund" ? "refund" : "payment received"}</h2><form id="rcf"><div class="row2"><label class="field"><span>Customer *</span><select id="r_c" required><option value="">Select…</option>${finContactOpts("customer", pre.customer_id)}</select></label>
    <label class="field"><span>Deal (optional)</span><select id="r_d"><option value="">None</option>${deals.map(d => `<option value="${d.id}" data-c="${d.customer_id}" ${pre.deal_id == d.id ? "selected" : ""}>${esc(d.title)}</option>`).join("")}</select></label></div>
    <div class="row2"><label class="field"><span>Amount ($) *</span><input id="r_a" type="number" step="0.01" min="0.01" required value="${pre.amount ? Number(pre.amount).toFixed(2) : ""}"></label><label class="field"><span>Type</span><select id="r_k"><option value="payment">Payment received</option><option value="refund" ${pre.kind === "refund" ? "selected" : ""}>Refund to customer</option></select></label></div>
    <div class="row2"><label class="field"><span>Method</span><select id="r_m">${["Bank transfer", "Mobile money", "Cash", "Card", "Cheque", "Other"].map(x => `<option>${x}</option>`).join("")}</select></label><label class="field"><span>Paid into</span><select id="r_b"><option value="">Automatic (by method)</option>${finBankOpts()}</select></label></div>
    <div class="row2"><label class="field"><span>Date received</span><input id="r_dt" type="date" value="${todayStr()}"></label><label class="field"><span>Reference</span><input id="r_ref" placeholder="Bank ref, MoMo ID…"></label></div>
    <div class="hint">The money is held as customer credit and applied to open invoices${pre.invoice_id ? "" : " for the same deal automatically"}. Payments linked to a deal also appear on the deal in the CRM.</div>
    <div class="err" id="r_e"></div><div style="display:flex;gap:10px;justify-content:flex-end;margin-top:10px"><button type="button" class="btn" id="r_x">Cancel</button><button class="btn primary">Save receipt</button></div></form>`);
  on("#r_x", mclose); $("#r_d").onchange = () => { const o = $("#r_d").selectedOptions[0]; if (o && o.dataset.c) $("#r_c").value = o.dataset.c; };
  $("#rcf").onsubmit = async e => { e.preventDefault();
    const body = { customer_id: $("#r_c").value, deal_id: $("#r_d").value || null, amount: $("#r_a").value, kind: $("#r_k").value, method: $("#r_m").value, bank_account_id: $("#r_b").value || null, date: $("#r_dt").value, reference: $("#r_ref").value };
    if (pre.invoice_id && body.kind === "payment") body.allocations = [{ invoice_id: pre.invoice_id, amount: body.amount }];
    try { await api("/finance/receipts", { method: "POST", body }); mclose(); toast("Receipt recorded"); if (pre.after) pre.after(); } catch (er) { $("#r_e").textContent = er.message; } };
}
