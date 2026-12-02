/* ROVARA Finance – part 3: attachments, recurring entries, approvals, budgets, cash forecast, bank statement import. */

// ---------------- attachments (bills, invoices, journal entries) ----------------
async function attachPanel(entity, id, sel) {
  const box = $(sel); if (!box) return; const list = await api(`/finance/attachments?entity=${entity}&id=${id}`), w = finCanWrite();
  box.innerHTML = `<div class="panel" style="margin-top:14px"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px"><h3>Attachments</h3>${w ? `<button class="btn sm" data-up>${ic("plus")} Attach file</button><input type="file" multiple hidden data-file accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx,.csv,.txt,.zip">` : ""}</div>
    ${list.length ? list.map(a => `<div class="drow"><div class="dico">${esc((a.name.split(".").pop() || "").toUpperCase().slice(0, 4))}</div><div class="dmain"><b>${esc(a.name)}</b><div class="sub">${fsize(a.size)} · ${esc(a.user_name || "")} · ${ago(a.created_at)}</div></div><a class="btn sm" href="/api/crm/finance/attachments/${a.id}/file" download>Download</a>${w ? `<button class="x" data-del="${a.id}" title="Remove">${ic("trash")}</button>` : ""}</div>`).join("") : '<div class="empty" style="padding:8px">Nothing attached. Keep supplier invoices and receipts here.</div>'}</div>`;
  const fileIn = $("[data-file]", box); on("[data-up]", () => fileIn.click(), box);
  if (fileIn) fileIn.onchange = async () => { await uploadAttachments(entity, id, [...fileIn.files]); attachPanel(entity, id, sel); };
  $$("[data-del]", box).forEach(b => b.onclick = async () => { if (confirm("Remove this attachment?")) { await api("/finance/attachments/" + b.dataset.del, { method: "DELETE" }); attachPanel(entity, id, sel); } });
}
async function uploadAttachments(entity, id, files) {
  let ok = 0;
  for (const f of files) {
    const r = await fetch(`/api/crm/finance/attachments?entity=${entity}&id=${id}&name=${encodeURIComponent(f.name)}`, { method: "PUT", headers: { "Content-Type": f.type || "application/octet-stream" }, body: f });
    if (r.ok) ok++; else { const j = await r.json().catch(() => ({})); toast(`${f.name}: ${j.error || "upload failed"}`); }
  }
  if (ok) toast(ok + " file" + (ok > 1 ? "s" : "") + " attached");
}

// ---------------- recurring ----------------
const FREQ = { weekly: "Every week", monthly: "Every month", quarterly: "Every 3 months", yearly: "Every year" };
async function finRecurring() {
  const rows = await api("/finance/recurring"), w = finCanWrite();
  finShell("Recurring", `<div class="hint" style="margin-bottom:12px">Things that repeat, like rent or subscriptions. They post automatically on their date (checked every 30 minutes). If the books are locked for that date, the entry waits and shows a warning.</div>
    <div class="tablewrap"><table class="tbl"><thead><tr><th>Name</th><th>Type</th><th style="text-align:right">Amount</th><th>Repeats</th><th>Next date</th><th>Status</th><th></th></tr></thead><tbody>
    ${rows.map(r => { const t = r.template, amt = r.kind === "bill" ? (t.lines || []).reduce((a, l) => a + Number(l.amount || 0), 0) + Number(t.tax || 0) : Number(t.amount || 0) + Number(t.tax || 0);
      return `<tr><td><b>${esc(r.name)}</b><div class="sub">${r.runs} posted${r.last_run ? " · last " + fdate(r.last_run) : ""}${r.end_date ? " · ends " + fdate(r.end_date) : ""}</div>${r.last_error ? `<div class="sub" style="color:var(--red)">${esc(r.last_error)}</div>` : ""}</td><td><span class="tag">${r.kind === "bill" ? "Supplier bill" : "Spending"}</span></td><td style="text-align:right;font-weight:700">${money2(amt)}</td><td>${FREQ[r.frequency]}</td><td>${fdate(r.next_date)}</td>
      <td><span class="chip ${r.active ? (r.last_error ? "bad" : "good") : "neutral"}">${r.active ? (r.last_error ? "Needs attention" : "Active") : "Paused"}</span></td><td style="text-align:right;white-space:nowrap">${w ? `${r.active && r.next_date.slice(0, 10) <= todayStr() ? `<button class="btn sm" data-run="${r.id}">Post now</button> ` : ""}<button class="btn sm" data-tog="${r.id}" data-on="${r.active ? 0 : 1}">${r.active ? "Pause" : "Resume"}</button> <button class="btn sm danger" data-del="${r.id}">Delete</button>` : ""}</td></tr>`; }).join("") || '<tr><td colspan="7" class="empty">Nothing set up yet. Add rent, salaries, subscriptions or loan repayments.</td></tr>'}</tbody></table></div>`,
    w ? `<button class="btn primary" id="rc_new">${ic("plus")} New recurring entry</button>` : "");
  on("#rc_new", recurringModal);
  $$("[data-tog]").forEach(b => b.onclick = async () => { await api("/finance/recurring/" + b.dataset.tog, { method: "PATCH", body: { active: b.dataset.on === "1" } }); finRecurring(); });
  $$("[data-del]").forEach(b => b.onclick = async () => { if (confirm("Delete this recurring entry? Entries already posted stay in the books.")) { await api("/finance/recurring/" + b.dataset.del, { method: "DELETE" }); finRecurring(); } });
  $$("[data-run]").forEach(b => b.onclick = async () => { try { const r = await api(`/finance/recurring/${b.dataset.run}/run`, { method: "POST" }); toast(r[0] && r[0].error ? r[0].error : `Posted ${r[0] ? r[0].posted : 0} entr${r[0] && r[0].posted === 1 ? "y" : "ies"}`); finRecurring(); } catch (e) { toast(e.message); } });
}
async function recurringModal() {
  await finMeta();
  mopen(`<h2>New recurring entry</h2><form id="rf2"><div class="row2"><label class="field"><span>Name *</span><input id="rr_n" required placeholder="e.g. Office rent"></label><label class="field"><span>Type</span><select id="rr_k"><option value="spend">Spending (paid straight away)</option><option value="bill">Supplier bill (pay later)</option></select></label></div>
    <div class="row2"><label class="field"><span>Account *</span><select id="rr_a">${finAcctOpts(["expense"], FIN.meta.accounts.find(a => a.system_key === "exp_rent").id)}</select></label><label class="field"><span>Amount ($) *</span><input id="rr_m" type="number" step="0.01" min="0.01" required></label></div>
    <div class="row2"><label class="field"><span>Repeats</span><select id="rr_f">${Object.entries(FREQ).map(([k, l]) => `<option value="${k}" ${k === "monthly" ? "selected" : ""}>${l}</option>`).join("")}</select></label><label class="field"><span>First date *</span><input id="rr_s" type="date" value="${todayStr()}" required></label></div>
    <div class="row2"><label class="field"><span>Ends on (optional)</span><input id="rr_e" type="date"></label><label class="field" id="rr_pw"><span>Paid with</span><select id="rr_pm">${["Bank transfer", "Cash", "Mobile money", "Card", "Cheque"].map(x => `<option>${x}</option>`).join("")}</select></label></div>
    <label class="field"><span>Paid to / supplier</span><input id="rr_p" placeholder="Who gets the money?"></label><div class="hint">If the first date is in the past, the missed entries are posted straight away, one per period.</div>
    <div class="err" id="rr_err"></div><div style="display:flex;gap:10px;justify-content:flex-end;margin-top:10px"><button type="button" class="btn" id="rr_x">Cancel</button><button class="btn primary">Create</button></div></form>`);
  on("#rr_x", mclose); $("#rr_k").onchange = () => $("#rr_pw").classList.toggle("hidden", $("#rr_k").value === "bill");
  $("#rf2").onsubmit = async e => { e.preventDefault(); const kind = $("#rr_k").value, amt = $("#rr_m").value;
    const template = kind === "spend" ? { account_id: $("#rr_a").value, amount: amt, method: $("#rr_pm").value, payee: $("#rr_p").value } : { vendor_name: $("#rr_p").value, lines: [{ account_id: $("#rr_a").value, amount: amt, description: $("#rr_n").value }], due_days: 14 };
    try { await api("/finance/recurring", { method: "POST", body: { name: $("#rr_n").value, kind, frequency: $("#rr_f").value, start_date: $("#rr_s").value, end_date: $("#rr_e").value, template } }); mclose(); toast("Recurring entry created"); const r = await api("/finance/recurring"); if (FIN.sub === "recurring") finRecurring(); } catch (er) { $("#rr_err").textContent = er.message; } };
}

// ---------------- approvals ----------------
const APPR_KIND = { credit_note: "Credit note", supplier_credit: "Supplier credit", credit_refund: "Credit refund", bill: "Supplier bill", bill_payment: "Bill payment", spend: "Spending", transfer: "Transfer", journal: "Journal entry" };
async function finApprovals() {
  const rows = await api("/finance/approvals"), isAdmin = S.user.role === "admin", pend = rows.filter(r => r.status === "pending"); FIN.pending = pend.length;
  const s = FIN.meta.settings, thr = Number(s.approval_threshold) || 0;
  finShell("Approvals", `<div class="hint" style="margin-bottom:12px">${thr ? `Accountants need an administrator's approval for anything of <b>$${thr.toLocaleString()}</b> or more. Administrators post directly.` : "Approvals are switched off. Turn them on in Settings by setting an approval limit."}</div>
    <div class="tablewrap"><table class="tbl"><thead><tr><th>Request</th><th>Type</th><th style="text-align:right">Amount</th><th>Requested by</th><th>Status</th><th></th></tr></thead><tbody>
    ${rows.map(r => `<tr><td><b>${esc(r.summary)}</b><div class="sub">${ago(r.requested_at)}${r.note ? " · " + esc(r.note) : ""}</div></td><td><span class="tag">${APPR_KIND[r.kind] || r.kind}</span></td><td style="text-align:right;font-weight:700">${fc(r.amount_c)}</td><td>${esc(r.requester || "")}</td>
      <td><span class="chip ${r.status === "pending" ? "warn" : r.status === "approved" ? "good" : "bad"}">${r.status}</span>${r.decider ? `<div class="sub">by ${esc(r.decider)}</div>` : ""}</td><td style="text-align:right;white-space:nowrap">${isAdmin && r.status === "pending" ? `<button class="btn sm gold" data-ap="${r.id}">Approve</button> <button class="btn sm danger" data-rj="${r.id}">Reject</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="6" class="empty">No requests yet.</td></tr>'}</tbody></table></div>`);
  $$("[data-ap]").forEach(b => b.onclick = async () => { if (!confirm("Approve and post this now?")) return; try { await api(`/finance/approvals/${b.dataset.ap}/approve`, { method: "POST", body: {} }); toast("Approved and posted"); finApprovals(); } catch (e) { toast(e.message); } });
  $$("[data-rj]").forEach(b => b.onclick = async () => { const note = prompt("Reason for rejecting (shown to the requester):", ""); if (note === null) return; try { await api(`/finance/approvals/${b.dataset.rj}/reject`, { method: "POST", body: { note } }); toast("Rejected"); finApprovals(); } catch (e) { toast(e.message); } });
}

// ---------------- cash forecast ----------------
async function renderForecast(body) {
  const f = await api("/finance/forecast?weeks=13"), tot = f.weeks.reduce((a, w) => ({ i: a.i + w.inflow, o: a.o + w.outflow }), { i: 0, o: 0 });
  body.innerHTML = `<h3 style="margin-bottom:2px">Cash forecast, next 13 weeks</h3><div class="hint">Open invoices arrive on their due date (overdue ones within a week), unpaid bills leave on their due date, and recurring entries repeat. Nothing else is guessed.</div>
    <div class="kpis" style="grid-template-columns:repeat(4,1fr);margin:12px 0"><div class="kpi"><div class="l">Cash now</div><div class="n">${fcs(f.opening)}</div></div><div class="kpi"><div class="l">Expected in</div><div class="n" style="color:var(--green)">${fcs(tot.i)}</div></div><div class="kpi"><div class="l">Expected out</div><div class="n" style="color:var(--red)">${fcs(tot.o)}</div></div><div class="kpi"><div class="l">Lowest point</div><div class="n" style="color:${f.lowest.balance < 0 ? "var(--red)" : "var(--navy)"}">${fcs(f.lowest.balance)}</div><div class="s">week of ${fdate(f.weeks[f.lowest.week].start)}</div></div></div>
    ${f.negative ? '<div class="chip bad" style="margin-bottom:10px">Cash is forecast to run out. Chase invoices or delay payments.</div>' : ""}<div class="chartbox"><canvas id="fc_chart"></canvas></div>
    <table class="tbl rpt" style="margin-top:14px"><thead><tr><th>Week starting</th><th style="text-align:right">In</th><th style="text-align:right">Out</th><th style="text-align:right">Closing cash</th><th>Biggest items</th></tr></thead><tbody>${f.weeks.map(w => `<tr><td>${fdate(w.start)}</td><td style="text-align:right;color:var(--green)">${w.inflow ? fc(w.inflow) : "—"}</td><td style="text-align:right;color:var(--red)">${w.outflow ? fc(w.outflow) : "—"}</td><td style="text-align:right;font-weight:700;color:${w.closing < 0 ? "var(--red)" : "inherit"}">${fc(w.closing)}</td><td class="sub">${w.items.sort((a, b) => b.amount - a.amount).slice(0, 2).map(i => esc(i.label)).join(", ")}</td></tr>`).join("")}</tbody></table>`;
  if (typeof Chart !== "undefined") { setupChartDefaults(); forecastChart("fc_chart", f); }
}
function forecastChart(id, f) {
  const ctx = $("#" + id).getContext("2d"), lab = f.weeks.map(w => new Date(w.start + "T00:00").toLocaleDateString("en", { day: "numeric", month: "short" }));
  mk(id, { data: { labels: lab, datasets: [{ type: "bar", label: "In", data: f.weeks.map(w => w.inflow / 100), backgroundColor: "#12a06f", borderRadius: 6, maxBarThickness: 22 }, { type: "bar", label: "Out", data: f.weeks.map(w => -w.outflow / 100), backgroundColor: "#e0623a", borderRadius: 6, maxBarThickness: 22 },
    { type: "line", label: "Closing cash", data: f.weeks.map(w => w.closing / 100), borderColor: NAVY, backgroundColor: gradient(ctx, "rgba(11,45,107,.22)", "rgba(11,45,107,0)", 260), fill: true, tension: .35, borderWidth: 3, pointRadius: 3 }] },
    options: { maintainAspectRatio: false, interaction: { mode: "index", intersect: false }, scales: { x: { grid: { display: false } }, y: { grid: GRID, border: { display: false }, ticks: { callback: v => short(v) } } }, plugins: { tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ${money(Math.abs(c.raw))}` } } } } });
}

// ---------------- budgets ----------------
async function renderBudget(body) {
  const r = await api(`/finance/reports/budget?from=${RP.from}&to=${RP.to}`);
  const row = x => `<tr><td><span class="sub">${x.code}</span> ${esc(x.name)}</td><td style="text-align:right">${fc(x.budget)}</td><td style="text-align:right">${fc(x.actual)}</td><td style="text-align:right;font-weight:600;color:${x.variance >= 0 ? "var(--green)" : "var(--red)"}">${x.variance >= 0 ? "+" : "−"}${fc(Math.abs(x.variance)).replace("$", "$")}</td><td style="text-align:right;color:var(--muted)">${x.pct == null ? "—" : x.pct.toFixed(0) + "%"}</td></tr>`;
  const sec = (t, type) => `<tr class="grp"><td colspan="5">${t}</td></tr>${r.rows.filter(x => x.type === type).map(row).join("") || '<tr><td colspan="5" class="sub">None</td></tr>'}`;
  body.innerHTML = `<h3 style="margin-bottom:2px">Budget vs actual</h3><div class="hint">${fdate(r.from)} to ${fdate(r.to)}. Green means better than budget (more revenue, or less spent).</div>
    ${r.hasBudget ? "" : `<div class="chip warn" style="margin-bottom:10px">No budget set for this period yet.</div>`}${finCanWrite() ? '<button class="btn sm" id="bud_edit" style="margin-bottom:10px">Edit budget</button>' : ""}
    <table class="tbl rpt"><thead><tr><th>Account</th><th style="text-align:right">Budget</th><th style="text-align:right">Actual</th><th style="text-align:right">Variance</th><th style="text-align:right">%</th></tr></thead><tbody>${sec("Revenue", "revenue")}<tr class="tot"><td>Total revenue</td><td style="text-align:right">${fc(r.revenue.budget)}</td><td style="text-align:right">${fc(r.revenue.actual)}</td><td></td><td></td></tr>${sec("Expenses", "expense")}<tr class="tot"><td>Total expenses</td><td style="text-align:right">${fc(r.expense.budget)}</td><td style="text-align:right">${fc(r.expense.actual)}</td><td></td><td></td></tr>
    <tr class="big"><td>Net profit</td><td style="text-align:right">${fc(r.netBudget)}</td><td style="text-align:right">${fc(r.netActual)}</td><td style="text-align:right;color:${r.netActual - r.netBudget >= 0 ? "var(--green)" : "var(--red)"}">${fc(r.netActual - r.netBudget)}</td><td></td></tr></tbody></table>`;
  on("#bud_edit", () => budgetEditor(Number(RP.to.slice(0, 4))), body);
}
async function budgetEditor(year) {
  const d = await api("/finance/budget?year=" + year), M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  mopen(`<h2>Budget for ${year} <span style="font-weight:500;color:var(--muted);font-size:.85rem"><a href="#" id="bd_prev">‹ ${year - 1}</a> · <a href="#" id="bd_next">${year + 1} ›</a></span></h2><p style="color:var(--muted);margin-top:0">Monthly amounts in dollars. Use "Fill year" to copy the first month across. Leave blank for no budget.</p>
    <div style="overflow:auto;max-height:60vh"><table class="tbl qt" style="min-width:980px"><thead><tr><th style="min-width:190px">Account</th>${M.map(m => `<th>${m}</th>`).join("")}<th></th></tr></thead><tbody>
    ${d.accounts.map(a => `<tr data-a="${a.id}"><td><span class="sub">${a.code}</span> ${esc(a.name)}</td>${a.months.map((c, i) => `<td><input type="number" step="1" min="0" data-m="${i}" value="${c ? c / 100 : ""}" style="width:78px"></td>`).join("")}<td><button type="button" class="btn sm" data-fill>Fill year</button></td></tr>`).join("")}</tbody></table></div>
    <div class="err" id="bd_e"></div><div style="display:flex;gap:10px;justify-content:flex-end;margin-top:12px"><button type="button" class="btn" id="bd_x">Cancel</button><button class="btn primary" id="bd_s">Save budget</button></div>`, true);
  $$("[data-fill]").forEach(b => b.onclick = () => { const tr = b.closest("tr"), v = $("[data-m='0']", tr).value; $$("[data-m]", tr).forEach(i => i.value = v); });
  on("#bd_x", mclose); $("#bd_prev").onclick = e => { e.preventDefault(); budgetEditor(year - 1); }; $("#bd_next").onclick = e => { e.preventDefault(); budgetEditor(year + 1); };
  on("#bd_s", async () => { const rows = $$("tr[data-a]").map(tr => ({ account_id: Number(tr.dataset.a), months: $$("[data-m]", tr).map(i => Number(i.value) || 0) })); try { await api("/finance/budget", { method: "PUT", body: { year, rows } }); mclose(); toast("Budget saved"); if (FIN.sub === "reports" && RP.r === "budget") finReports(); } catch (e) { $("#bd_e").textContent = e.message; } });
}

// ---------------- bank statement import ----------------
const STMT = { rows: null, matches: null, fileName: "" };
const numLoose = v => { let t = String(v ?? "").trim(); if (!t) return 0; const neg = /^\(.*\)$/.test(t) || /^-/.test(t) || /\bDR\b/i.test(t); t = t.replace(/[^\d.,]/g, ""); if (/,\d{1,2}$/.test(t) && !/\./.test(t)) t = t.replace(",", "."); else t = t.replace(/,/g, ""); const n = Number(t) || 0; return neg ? -n : n; };
const dateLoose = v => { const t = String(v || "").trim(); let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return `${m[1]}-${String(m[2]).padStart(2, "0")}-${String(m[3]).padStart(2, "0")}`; m = t.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/); if (m) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return `${y}-${String(m[2]).padStart(2, "0")}-${String(m[1]).padStart(2, "0")}`; } return ""; };

function stmtImportModal(accountId, done) {
  mopen(`<h2>Import bank statement</h2><p style="color:var(--muted);margin-top:0">Upload the CSV your bank gives you. We match each line to what is already in your books so you only tick and confirm.</p>
    <label class="dropzone" id="st_dz"><input type="file" id="st_f" accept=".csv,.txt,text/csv" hidden>${ic("upload")}<b>Choose a CSV file</b><span>or drop it here</span></label><div class="err" id="st_e"></div><div id="st_map"></div><div style="display:flex;gap:10px;justify-content:flex-end;margin-top:10px"><button type="button" class="btn" id="st_x">Cancel</button></div>`, true);
  on("#st_x", mclose); let headers = [], data = [];
  const take = async file => {
    if (!file) return; $("#st_e").textContent = ""; if (/\.xlsx?$/i.test(file.name)) return $("#st_e").textContent = "Save the statement as CSV first (File → Save as → CSV).";
    const rows = parseCSV(await file.text()); if (rows.length < 2) return $("#st_e").textContent = "The file needs a header row and at least one line.";
    headers = rows[0].map(h => h.trim()); data = rows.slice(1); STMT.fileName = file.name;
    const find = re => headers.findIndex(h => re.test(h)), opt = (sel, sk) => `<option value="-1">— none —</option>${headers.map((h, i) => `<option value="${i}" ${i === sel ? "selected" : ""}>${esc(h)}</option>`).join("")}`;
    const di = find(/date/i), dsc = find(/desc|narrat|detail|particular|memo|reference/i), am = find(/^amount$|^value$/i), db = find(/debit|withdraw|paid out|money out/i), cr = find(/credit|deposit|paid in|money in/i), bl = find(/balance/i);
    $("#st_map").innerHTML = `<div class="kv" style="margin:14px 0"><div><label>Date column</label><select id="m_d">${opt(di)}</select></div><div><label>Description column</label><select id="m_s">${opt(dsc)}</select></div>
      <div><label>Amount column (money in is positive)</label><select id="m_a">${opt(am)}</select></div><div><label>…or separate Debit (out) column</label><select id="m_db">${opt(db)}</select></div><div><label>…and Credit (in) column</label><select id="m_cr">${opt(cr)}</select></div><div><label>Balance column (optional)</label><select id="m_b">${opt(bl)}</select></div></div>
      <div class="hint">Dates can be 2026-11-20 or 20/11/2026 (day first). ${data.length} lines found.</div><div class="err" id="st_e2"></div><div style="text-align:right"><button class="btn primary" id="st_go">Match to my books</button></div>`;
    on("#st_go", async () => {
      const v = id => Number($("#" + id).value), D = v("m_d"), S = v("m_s"), A = v("m_a"), DB = v("m_db"), CR = v("m_cr"), B = v("m_b");
      if (D < 0 || (A < 0 && DB < 0 && CR < 0)) return $("#st_e2").textContent = "Pick the date column and either an amount column or debit/credit columns.";
      const rows2 = data.map(r => ({ date: dateLoose(r[D]), description: S >= 0 ? r[S] : "", amount: A >= 0 ? numLoose(r[A]) : numLoose(r[CR]) - Math.abs(numLoose(r[DB])), balance: B >= 0 ? numLoose(r[B]) : null })).filter(r => r.date && r.amount);
      if (!rows2.length) return $("#st_e2").textContent = "No usable lines found. Check the date and amount columns.";
      try { const m = await api("/finance/recon/match", { method: "POST", body: { account_id: accountId, rows: rows2 } }); STMT.rows = rows2; STMT.matches = m.matches; mclose(); toast(`${m.matched} of ${rows2.length} lines matched`); done(); } catch (e) { $("#st_e2").textContent = e.message; }
    });
  };
  $("#st_f").onchange = e => take(e.target.files[0]); const dz = $("#st_dz"); dz.ondragover = e => { e.preventDefault(); dz.classList.add("over"); }; dz.ondragleave = () => dz.classList.remove("over"); dz.ondrop = e => { e.preventDefault(); dz.classList.remove("over"); take(e.dataTransfer.files[0]); };
}
