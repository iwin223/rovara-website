/* ROVARA Finance – part 4: reconciliation with bank statement import, and settings extras. */

// ---------------- reconciliation (with statement import) ----------------
const RC = { account: "" };
async function finRecon() {
  await finMeta(); const banks = FIN.meta.accounts.filter(a => a.active && ["cash", "bank"].includes(a.subtype)); if (!RC.account) RC.account = banks[0] && banks[0].id;
  const r = RC.account ? await api("/finance/recon?account=" + RC.account) : null, w = finCanWrite();
  let matched = new Set(), unmatched = [], st = null;
  if (r && STMT.rows && String(STMT.acct) === String(RC.account)) {
    const m = await api("/finance/recon/match", { method: "POST", body: { account_id: RC.account, rows: STMT.rows } }); m.matches.forEach(x => { if (x.line_id) matched.add(x.line_id); });
    unmatched = STMT.rows.map((row, i) => ({ row, i })).filter(x => !m.matches[x.i].line_id);
    const last = STMT.rows.reduce((a, x, i) => (!a || x.date >= a.date ? { ...x, i } : a), null); st = { date: last.date, balance: last.balance, count: STMT.rows.length, matched: m.matched };
  }
  finShell("Reconcile", `<div class="toolbar"><select id="rc_a">${banks.map(a => `<option value="${a.id}" ${RC.account == a.id ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select><div class="sp"></div>${r && r.last ? `<span class="sub">Last reconciled to ${fdate(r.last.statement_date)} by ${esc(r.last.user_name || "")}</span>` : '<span class="sub">Never reconciled</span>'}${w && r ? '<button class="btn" id="rc_imp">Import bank statement</button>' : ""}</div>
    ${st ? `<div class="panel" style="margin-bottom:14px;border-color:#bcd0f5;background:#f4f8ff"><b>${esc(STMT.fileName)}</b>: ${st.count} lines, <b>${st.matched} matched</b> and ticked for you${unmatched.length ? `, <b style="color:var(--amber)">${unmatched.length} not in your books yet</b>` : ""}. <a href="#" id="rc_clear" style="color:var(--blue)">Clear statement</a></div>` : ""}
    ${r ? `<div class="grid2e" style="align-items:start"><div><div class="panel"><h3>Tick what appears on your statement</h3><div class="hint">${r.lines.length} items not yet reconciled</div><div style="max-height:460px;overflow:auto"><table class="tbl"><tbody>${r.lines.map(l => `<tr><td style="width:30px"><input type="checkbox" class="rc_l" data-n="${l.debit_c - l.credit_c}" value="${l.id}" ${matched.has(l.id) ? "checked" : ""} ${w ? "" : "disabled"}></td><td>${fdate(l.jdate)}</td><td>${esc(l.memo || l.jmemo || "")}<div class="sub">${l.number} · ${esc(SRC[l.source] || l.source)}</div></td><td style="text-align:right;font-weight:600;color:${l.debit_c ? "var(--green)" : "var(--red)"}">${l.debit_c ? "+" + fc(l.debit_c) : "−" + fc(l.credit_c)}</td></tr>`).join("") || '<tr><td class="empty">Everything is reconciled.</td></tr>'}</tbody></table></div></div>
      ${unmatched.length ? `<div class="panel" style="margin-top:14px"><h3>On the statement but not in your books</h3><div class="hint">Record them, and they will match automatically.</div><table class="tbl"><tbody>${unmatched.map(({ row, i }) => `<tr><td>${fdate(row.date)}</td><td>${esc(row.description || "")}</td><td style="text-align:right;font-weight:600;color:${row.amount > 0 ? "var(--green)" : "var(--red)"}">${row.amount > 0 ? "+" : "−"}${money2(Math.abs(row.amount))}</td><td style="text-align:right">${w ? `<button class="btn sm" data-rec="${i}">${row.amount > 0 ? "Record receipt" : "Record spending"}</button>` : ""}</td></tr>`).join("")}</tbody></table></div>` : ""}</div>
      <div class="panel"><h3>Statement</h3><div class="hint">Books currently show ${fc(r.bookBalance)}; ${fc(r.clearedBalance)} is already reconciled.</div><label class="field"><span>Statement date</span><input id="rc_d" type="date" value="${st ? st.date : todayStr()}"></label><label class="field"><span>Closing balance on the statement ($)</span><input id="rc_b" type="number" step="0.01" value="${st && st.balance != null ? st.balance : ""}"></label>
        <div class="rcbox"><div><span>Reconciled so far</span><b>${fc(r.clearedBalance)}</b></div><div><span>Ticked items</span><b id="rc_t">$0.00</b></div><div><span>New reconciled total</span><b id="rc_n">${fc(r.clearedBalance)}</b></div><div><span>Difference to statement</span><b id="rc_diff">—</b></div></div>
        <div class="err" id="rc_e"></div>${w ? '<button class="btn primary block" id="rc_go">Finish reconciliation</button>' : ""}</div></div>` : '<div class="empty">No cash or bank accounts.</div>'}`);
  $("#rc_a").onchange = e => { RC.account = e.target.value; finRecon(); }; if (!r) return;
  const calc = () => { const sel = $$(".rc_l:checked").reduce((a, c) => a + Number(c.dataset.n), 0), nt = r.clearedBalance + sel, target = Math.round((Number($("#rc_b").value) || 0) * 100); $("#rc_t").textContent = fc(sel); $("#rc_n").textContent = fc(nt); const d = target - nt; $("#rc_diff").textContent = $("#rc_b").value === "" ? "—" : fc(d); $("#rc_diff").style.color = $("#rc_b").value === "" ? "" : d === 0 ? "var(--green)" : "var(--red)"; };
  $$(".rc_l").forEach(c => c.onchange = calc); $("#rc_b").oninput = calc; calc();
  on("#rc_imp", () => stmtImportModal(RC.account, () => { STMT.acct = RC.account; finRecon(); }));
  on("#rc_clear", () => { STMT.rows = null; STMT.matches = null; finRecon(); });
  $$("[data-rec]").forEach(b => b.onclick = () => { const row = STMT.rows[Number(b.dataset.rec)];
    if (row.amount > 0) receiptModal({ amount: row.amount, after: finRecon }); else spendModal({ amount: Math.abs(row.amount).toFixed(2), date: row.date, payee: row.description, bank: RC.account }); });
  on("#rc_go", async () => { try { await api("/finance/recon", { method: "POST", body: { account_id: RC.account, statement_date: $("#rc_d").value, statement_balance: $("#rc_b").value, line_ids: $$(".rc_l:checked").map(c => Number(c.value)) } }); toast("Reconciled"); STMT.rows = null; finRecon(); } catch (e) { $("#rc_e").textContent = e.message; } });
}

// ---------------- settings extras (reminders preview/run, budget editor) ----------------
const _finSettingsBase = finSettings;
finSettings = async function () {
  await _finSettingsBase();
  on("#s_bud", () => budgetEditor(new Date().getFullYear()));
  on("#s_rprev", async () => {
    const r = await api("/finance/reminders/preview");
    mopen(`<h2>Reminders due today</h2>${r.length ? `<table class="tbl"><tbody>${r.map(x => `<tr><td><b>${x.number}</b><div class="sub">${esc(x.customer)}</div></td><td>${esc(x.step)}<div class="sub">${esc(x.email || "no email on file")}</div></td><td style="text-align:right;font-weight:700">${fc(x.balance_c)}</td></tr>`).join("")}</tbody></table>` : '<div class="empty">No customer is due a reminder right now.</div>'}<div style="text-align:right;margin-top:12px"><button class="btn primary" id="rp_ok">Close</button></div>`);
    on("#rp_ok", mclose);
  });
  on("#s_rrun", async () => {
    const r = await api("/finance/reminders/preview"), n = r.filter(x => x.email).length;
    if (!n) return toast("Nobody is due a reminder right now");
    if (!confirm(`Email ${n} customer${n > 1 ? "s" : ""} a payment reminder now?`)) return;
    try { const out = await api("/finance/reminders/run", { method: "POST" }), sent = out.filter(x => x.sent).length; toast(`Sent ${sent} reminder${sent === 1 ? "" : "s"}`); } catch (e) { toast(e.message); }
  });
};
