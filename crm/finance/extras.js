// Finance extras: overdue reminders, recurring entries, attachments, approvals, budgets, cash forecast, bank statement matching.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const L = require("./ledger");
const O = require("./ops");
const mail = require("../mail");
const audit = require("../audit");
const { q: pq, one: pone, run: prun, isFin } = require("../db");
const { toC, fromC, ymd, today } = L;

const UPLOAD_DIR = path.join(__dirname, "..", "..", "uploads", "fin");
const MAX_BYTES = 15 * 1024 * 1024;
const TYPES = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", csv: "text/csv", txt: "text/plain", zip: "application/zip" };
const INLINE_OK = new Set(["pdf", "jpg", "jpeg", "png", "webp"]);
const ENTITIES = { bill: "fin_bills", invoice: "fin_invoices", journal: "fin_journals", receipt: "fin_receipts" };
const usd = c => "$" + (Number(c || 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pad2 = n => String(n).padStart(2, "0");
const dayDiff = (a, b) => Math.round((new Date(a + "T00:00:00Z") - new Date(b + "T00:00:00Z")) / 864e5);

// ============ overdue reminders ============
const stepList = s => {
  const out = [], b = Number(s.reminder_before) || 0; if (b > 0) out.push({ key: "b" + b, offset: -b, label: `${b} day${b > 1 ? "s" : ""} before it is due` });
  String(s.reminder_days || "").split(",").map(x => parseInt(x)).filter(x => x > 0 && x < 400).sort((a, b) => a - b).forEach(d => out.push({ key: "a" + d, offset: d, label: `${d} day${d > 1 ? "s" : ""} overdue` }));
  return out;
};
async function reminderCandidates(td) {
  const s = await L.getSettings(), steps = stepList(s);
  const rows = await pq(`SELECT i.id,i.due_date,i.total_c,i.token,i.customer_id,c.name AS cname,c.email,c.company, i.total_c - COALESCE((SELECT applied FROM fin_inv_applied v WHERE v.invoice_id=i.id),0)::bigint AS balance_c
    FROM fin_invoices i JOIN customers c ON c.id=i.customer_id WHERE i.status IN ('issued','part_paid') AND NOT i.no_reminders AND NOT i.is_demo AND i.due_date IS NOT NULL`);
  const sent = await pq("SELECT invoice_id, step FROM fin_reminders WHERE NOT manual AND ok");
  const done = new Set(sent.map(r => r.invoice_id + ":" + r.step)), out = [];
  for (const r of rows) {
    if (r.balance_c <= 0) continue;
    const dueSteps = steps.filter(st => dayDiff(td, String(r.due_date).slice(0, 10)) >= st.offset && !done.has(r.id + ":" + st.key));
    if (!dueSteps.length) continue;
    const latest = dueSteps[dueSteps.length - 1];
    out.push({ ...r, step: latest, skipped: dueSteps.slice(0, -1).map(x => x.key) });
  }
  return out;
}
async function sendReminder(inv, stepKey, label, { manual = false, userId = null } = {}) {
  const s = await L.getSettings(), link = `${mail.BASE()}/inv/${inv.token}`, overdue = dayDiff(today(), String(inv.due_date).slice(0, 10));
  const subject = overdue > 0 ? `Reminder: invoice ${O.invNo(inv.id)} is ${overdue} day${overdue > 1 ? "s" : ""} overdue` : `Reminder: invoice ${O.invNo(inv.id)} is due ${overdue === 0 ? "today" : "soon"}`;
  const html = mail.layout(subject, `<p>Hello ${mail.esc(inv.cname)},</p><p>This is a friendly reminder that invoice <b>${O.invNo(inv.id)}</b> has an outstanding balance of <b>${usd(inv.balance_c)}</b>, ${overdue > 0 ? "which was due on" : "due on"} <b>${mail.esc(String(inv.due_date).slice(0, 10))}</b>.</p>${s.bank_details ? `<p><b>How to pay</b><br>${mail.esc(s.bank_details).replace(/\n/g, "<br>")}</p>` : ""}<p>If you have already paid, please ignore this message and accept our thanks.</p>`, link).replace("View online", "View invoice");
  const ok = await mail.send({ to: inv.email, subject, html, text: `${subject}. Balance ${usd(inv.balance_c)}. ${link}` });
  await prun("INSERT INTO fin_reminders(invoice_id,step,sent_to,ok,manual,sent_by) VALUES($1,$2,$3,$4,$5,$6)", [inv.id, stepKey, inv.email, ok, manual, userId]);
  return ok;
}
async function runReminders({ preview = false } = {}) {
  const list = await reminderCandidates(today()), out = [];
  for (const c of list) {
    const row = { invoice_id: c.id, number: O.invNo(c.id), customer: c.company || c.cname, email: c.email, balance_c: c.balance_c, due_date: c.due_date, step: c.step.label, sent: false, note: c.email ? "" : "no email on file" };
    if (!preview && c.email) {
      for (const k of c.skipped) await prun("INSERT INTO fin_reminders(invoice_id,step,sent_to,ok,manual) VALUES($1,$2,NULL,true,false) ON CONFLICT DO NOTHING", [c.id, k]);
      row.sent = await sendReminder(c, c.step.key, c.step.label);
      await audit.write({ req: null, user: null, name: "Reminder schedule", action: "finance.reminder.sent", entity: "invoice", entityId: c.id, summary: `${row.number}: ${c.step.label} reminder to ${c.email}${row.sent ? "" : " (failed)"}` });
    }
    out.push(row);
  }
  return out;
}

// ============ recurring entries ============
function addMonths(dateStr, n, anchor) {
  const [y, m, d] = dateStr.split("-").map(Number), t = new Date(Date.UTC(y, m - 1 + n, 1)), last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(Math.min(anchor || d, last))}`;
}
function nextDate(dateStr, freq, anchor) {
  if (freq === "weekly") return O.addDays(dateStr, 7); if (freq === "quarterly") return addMonths(dateStr, 3, anchor); if (freq === "yearly") return addMonths(dateStr, 12, anchor); return addMonths(dateStr, 1, anchor);
}
const executeOccurrence = (db, r, date) => r.kind === "bill"
  ? O.createBill(db, { ...r.template, bill_date: date, due_date: O.addDays(date, Number(r.template.due_days) || 14), reference: r.template.reference || r.name }, null, { isDemo: r.is_demo })
  : O.spend(db, { ...r.template, date, memo: r.template.memo || r.name }, null, { isDemo: r.is_demo });
async function runRecurring({ id = null } = {}) {
  const td = today(), rows = await pq(`SELECT * FROM fin_recurring WHERE active AND next_date <= $1 ${id ? "AND id=$2" : ""} ORDER BY id`, id ? [td, id] : [td]), out = [];
  for (const r of rows) {
    let next = String(r.next_date).slice(0, 10), posted = 0, err = null, guard = 0;
    while (next <= td && guard++ < 24) {
      if (r.end_date && next > String(r.end_date).slice(0, 10)) break;
      try { await L.tx(db => executeOccurrence(db, r, next)); posted++; await audit.write({ req: null, user: null, name: "Recurring schedule", action: "finance.recurring.run", entity: "recurring", entityId: r.id, summary: `${r.name} posted for ${next}` }); }
      catch (e) { err = e.message; break; }
      next = nextDate(next, r.frequency, r.anchor_day);
    }
    const ended = r.end_date && next > String(r.end_date).slice(0, 10);
    await prun("UPDATE fin_recurring SET next_date=$1, last_run=CASE WHEN $2>0 THEN CURRENT_DATE ELSE last_run END, runs=runs+$2, last_error=$3, active=$4 WHERE id=$5", [next, posted, err, !ended, r.id]);
    out.push({ id: r.id, name: r.name, posted, error: err });
  }
  return out;
}

// ============ approvals ============
const EXEC = {
  bill: (db, p, u) => O.createBill(db, p, u),
  bill_payment: (db, p, u) => O.payBill(db, Number(p.bill_id), p, u),
  spend: (db, p, u) => O.spend(db, p, u),
  transfer: (db, p, u) => O.transfer(db, p, u),
  credit_note: (db, p, u) => O.issueCreditNote(db, Number(p.id), u),
  supplier_credit: (db, p, u) => O.createSupplierCredit(db, p, u),
  credit_refund: (db, p, u) => O.refundCreditNote(db, Number(p.credit_note_id), p, u),
  journal: (db, p, u) => L.post(db, { date: p.date, memo: p.memo, ref: p.ref, source: "manual", userId: u.id, lines: (p.lines || []).map(l => ({ account: Number(l.account_id), debit: l.debit, credit: l.credit, memo: l.memo, deal_id: l.deal_id || null })) })
};
async function gate(ctx, kind, amount_c, payload, summary) {
  const s = await L.getSettings(), threshold = Math.round((Number(s.approval_threshold) || 0) * 100);
  if (!threshold || amount_c < threshold || ctx.user.role === "admin") return null;
  const r = await pone("INSERT INTO fin_approvals(kind,payload,summary,amount_c,requested_by) VALUES($1,$2,$3,$4,$5) RETURNING id", [kind, JSON.stringify(payload), summary, amount_c, ctx.user.id]);
  await audit.write({ req: ctx.req, user: ctx.user, action: "finance.approval.requested", entity: "approval", entityId: r.id, summary: `${summary} (${usd(amount_c)}) needs approval` });
  (async () => { for (const a of await pq("SELECT email,name FROM users WHERE role='admin' AND active AND is_demo=false")) await mail.send({ to: a.email, subject: "[ROVARA ERP] Approval needed: " + summary, html: mail.layout("Approval needed", `<p>${mail.esc(ctx.user.name)} asked to post <b>${mail.esc(summary)}</b> for <b>${usd(amount_c)}</b>. It is waiting for your decision.</p>`, mail.BASE() + "/crm/#/fin/approvals"), text: `${summary} ${usd(amount_c)} needs approval: ${mail.BASE()}/crm/#/fin/approvals` }); })().catch(() => {});
  return r.id;
}
async function decide(ctx, id, approve, note) {
  const a = await pone("SELECT * FROM fin_approvals WHERE id=$1", [id]); if (!a) throw new ctx.HttpError(404, "Request not found"); if (a.status !== "pending") throw ctx.bad("This request was already decided");
  const req = await pone("SELECT id,name,email,role FROM users WHERE id=$1", [a.requested_by]);
  let resultId = null;
  if (approve) resultId = await L.tx(db => EXEC[a.kind](db, a.payload, req || ctx.user));
  await prun("UPDATE fin_approvals SET status=$1, decided_by=$2, decided_at=now(), note=$3, result_id=$4 WHERE id=$5", [approve ? "approved" : "rejected", ctx.user.id, note || null, resultId, id]);
  await audit.write({ req: ctx.req, user: ctx.user, action: "finance.approval." + (approve ? "approved" : "rejected"), entity: "approval", entityId: id, summary: `${a.summary} ${approve ? "approved" : "rejected"}${note ? ": " + note : ""}` });
  if (req && req.email) mail.send({ to: req.email, subject: `[ROVARA ERP] Your request was ${approve ? "approved" : "rejected"}`, html: mail.layout(`Request ${approve ? "approved" : "rejected"}`, `<p><b>${mail.esc(a.summary)}</b> (${usd(a.amount_c)}) was ${approve ? "approved and posted" : "rejected"} by ${mail.esc(ctx.user.name)}.${note ? "<br>Note: " + mail.esc(note) : ""}</p>`, mail.BASE() + "/crm/#/fin/approvals"), text: `${a.summary} ${approve ? "approved" : "rejected"}` }).catch(() => {});
  return resultId;
}

// ============ forecast ============
async function forecast(weeks = 13) {
  const td = today(), db = L.dbp, bal = await L.balances(db, { asOf: td });
  const opening = bal.filter(r => ["cash", "bank"].includes(r.subtype) && r.active).reduce((a, r) => a + L.natural(r), 0);
  const ws = Array.from({ length: weeks }, (_, i) => ({ start: O.addDays(td, i * 7), inflow: 0, outflow: 0, items: [] }));
  const put = (date, c, dir, label, kind, overdueShift) => { let d = dayDiff(date, td); if (d < 0) d = overdueShift; const w = Math.floor(d / 7); if (w >= weeks || c <= 0) return; ws[w][dir] += c; ws[w].items.push({ label, amount: c, dir, kind, date }); };
  for (const i of await pq(`SELECT i.id,i.due_date,i.issue_date, c.name, c.company, i.total_c - COALESCE((SELECT applied FROM fin_inv_applied v WHERE v.invoice_id=i.id),0)::bigint AS bal FROM fin_invoices i JOIN customers c ON c.id=i.customer_id WHERE i.status IN ('issued','part_paid')`))
    put(String(i.due_date || i.issue_date).slice(0, 10), i.bal, "inflow", `${O.invNo(i.id)} · ${i.company || i.name}`, "invoice", 7);          // overdue money is assumed to arrive within a week or two
  for (const b of await pq(`SELECT b.id,b.due_date,b.bill_date,b.vendor_name, b.total_c - COALESCE((SELECT settled FROM fin_bill_settled v WHERE v.bill_id=b.id),0)::bigint AS bal FROM fin_bills b WHERE b.status IN ('open','part_paid')`))
    put(String(b.due_date || b.bill_date).slice(0, 10), b.bal, "outflow", `${O.billNo(b.id)} · ${b.vendor_name || "supplier"}`, "bill", 0);
  const horizon = O.addDays(td, weeks * 7 - 1);
  for (const r of await pq("SELECT * FROM fin_recurring WHERE active")) {
    let d = String(r.next_date).slice(0, 10), g = 0; const amt = r.kind === "bill" ? (r.template.lines || []).reduce((a, l) => a + toC(l.amount), 0) + toC(r.template.tax) : toC(r.template.amount) + toC(r.template.tax);
    while (d <= horizon && g++ < 60) { if (!r.end_date || d <= String(r.end_date).slice(0, 10)) put(d < td ? td : d, amt, "outflow", r.name, "recurring", 0); d = nextDate(d, r.frequency, r.anchor_day); }
  }
  let close = opening, low = { week: 0, balance: opening };
  ws.forEach((w, i) => { w.net = w.inflow - w.outflow; close += w.net; w.closing = close; if (close < low.balance) low = { week: i, balance: close }; });
  return { today: td, opening, weeks: ws, lowest: low, negative: ws.some(w => w.closing < 0) };
}

// ============ bank statement matching ============
async function matchStatement(accountId, rows) {
  const acc = await L.acct(L.dbp, Number(accountId)); if (!["cash", "bank"].includes(acc.subtype)) throw new Error("Choose a cash or bank account");
  const lines = await pq(`SELECT l.id, l.debit_c-l.credit_c AS net, j.jdate, COALESCE(l.memo,'') || ' ' || COALESCE(j.memo,'') || ' ' || COALESCE(j.ref,'') AS text FROM fin_lines l JOIN fin_journals j ON j.id=l.journal_id WHERE l.account_id=$1 AND l.recon_id IS NULL`, [acc.id]);
  const used = new Set(), out = [];
  const order = rows.map((r, i) => ({ ...r, i })).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  for (const r of order) {
    const c = toC(r.amount), d = ymd(r.date); let best = null;
    const words = String(r.description || "").toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4);
    for (const l of lines) {
      if (used.has(l.id) || l.net !== c) continue; const gap = d ? Math.abs(dayDiff(String(l.jdate).slice(0, 10), d)) : 0; if (gap > 10) continue;
      const hit = words.filter(w => l.text.toLowerCase().includes(w)).length, score = gap - hit * 3;
      if (!best || score < best.score) best = { id: l.id, score, gap };
    }
    if (best) used.add(best.id);
    out[r.i] = { index: r.i, line_id: best ? best.id : null, days_apart: best ? best.gap : null };
  }
  const unmatchedLedger = lines.filter(l => !used.has(l.id)).length;
  return { matches: out, matched: out.filter(m => m.line_id).length, unmatchedLedger };
}

// ============ routes ============
async function readBody(req, limit) { const chunks = []; let n = 0; for await (const c of req) { n += c.length; if (n > limit) { const e = new Error("File is too large (max 15 MB)"); e.code = 413; throw e; } chunks.push(c); } return Buffer.concat(chunks); }
const cleanName = s => String(s || "file").replace(/[\\/\0-\x1f"<>|?*:]/g, "_").trim().slice(-120) || "file";

async function route(ctx) {
  const { p, m, user, url, send, readJson, bad, HttpError } = ctx, sp = url.searchParams;
  const write = () => { if (!isFin(user)) throw new HttpError(403, "Only administrators and accountants can change the books"); };
  const A = (action, entity, id, summary) => audit.write({ req: ctx.req, user, action: "finance." + action, entity, entityId: id, summary });
  let mm;

  // ----- reminders -----
  if (p === "/finance/reminders/preview" && m === "GET") return send(200, await runReminders({ preview: true }));
  if (p === "/finance/reminders/run" && m === "POST") { if (user.role !== "admin") throw new HttpError(403, "Administrators only"); const r = await runReminders(); await A("reminder.run", "settings", null, `Sent ${r.filter(x => x.sent).length} reminder emails`); return send(200, r); }
  if ((mm = p.match(/^\/finance\/invoices\/(\d+)\/reminder$/)) && m === "POST") {
    write(); const id = Number(mm[1]), inv = await pone(`SELECT i.*, c.name AS cname, c.email, i.total_c - COALESCE((SELECT applied FROM fin_inv_applied v WHERE v.invoice_id=i.id),0)::bigint AS balance_c FROM fin_invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=$1`, [id]);
    if (!inv) throw new HttpError(404, "Invoice not found"); if (!["issued", "part_paid"].includes(inv.status) || inv.balance_c <= 0) throw bad("This invoice has nothing outstanding"); if (!inv.email) throw bad("This customer has no email address");
    const ok = await sendReminder(inv, "manual", "manual", { manual: true, userId: user.id }); if (!ok) throw new HttpError(502, "The email could not be sent");
    await A("reminder.manual", "invoice", id, `${O.invNo(id)}: reminder sent to ${inv.email}`); return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/finance\/invoices\/(\d+)\/reminders$/)) && m === "GET") return send(200, await pq("SELECT r.*, u.name AS user_name FROM fin_reminders r LEFT JOIN users u ON u.id=r.sent_by WHERE r.invoice_id=$1 AND (r.sent_to IS NOT NULL) ORDER BY r.id DESC", [Number(mm[1])]));
  if ((mm = p.match(/^\/finance\/invoices\/(\d+)\/reminders-toggle$/)) && m === "POST") {
    write(); const b = await readJson(ctx.req); await prun("UPDATE fin_invoices SET no_reminders=$1 WHERE id=$2", [!!b.off, Number(mm[1])]); await A("reminder.toggle", "invoice", Number(mm[1]), `${O.invNo(Number(mm[1]))}: reminders ${b.off ? "stopped" : "resumed"}`); return send(200, { ok: true });
  }

  // ----- recurring -----
  if (p === "/finance/recurring" && m === "GET") return send(200, await pq("SELECT r.*, u.name AS user_name FROM fin_recurring r LEFT JOIN users u ON u.id=r.created_by ORDER BY r.active DESC, r.next_date, r.id"));
  if (p === "/finance/recurring" && m === "POST") {
    write(); const b = await readJson(ctx.req), name = String(b.name || "").trim(); if (!name) throw bad("Give it a name");
    if (!["spend", "bill"].includes(b.kind)) throw bad("Choose spending or a supplier bill"); if (!["weekly", "monthly", "quarterly", "yearly"].includes(b.frequency)) throw bad("Choose how often it repeats");
    const start = ymd(b.start_date); if (!start) throw bad("Choose the first date"); const t = b.template || {};
    if (b.kind === "spend") { if (!(Number(t.amount) > 0) || !t.account_id) throw bad("Choose an account and amount"); } else if (!(t.lines || []).some(l => Number(l.amount) > 0)) throw bad("Add at least one line with an amount");
    const r = await pone("INSERT INTO fin_recurring(name,kind,template,frequency,anchor_day,next_date,end_date,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", [name.slice(0, 80), b.kind, JSON.stringify(t), b.frequency, Number(start.slice(8)), start, ymd(b.end_date), user.id]);
    await A("recurring.create", "recurring", r.id, `${name} (${b.frequency})`); return send(201, { id: r.id });
  }
  if ((mm = p.match(/^\/finance\/recurring\/(\d+)$/)) && (m === "PATCH" || m === "DELETE")) {
    write(); const id = Number(mm[1]), r = await pone("SELECT * FROM fin_recurring WHERE id=$1", [id]); if (!r) throw new HttpError(404, "Not found");
    if (m === "DELETE") { await prun("DELETE FROM fin_recurring WHERE id=$1", [id]); await A("recurring.delete", "recurring", id, `Deleted ${r.name}`); return send(200, { ok: true }); }
    const b = await readJson(ctx.req); await prun("UPDATE fin_recurring SET active=COALESCE($1,active), next_date=COALESCE($2,next_date), end_date=$3, last_error=NULL WHERE id=$4", [typeof b.active === "boolean" ? b.active : null, ymd(b.next_date), "end_date" in b ? ymd(b.end_date) : r.end_date, id]);
    await A("recurring.update", "recurring", id, `${r.name} ${typeof b.active === "boolean" ? (b.active ? "resumed" : "paused") : "updated"}`); return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/finance\/recurring\/(\d+)\/run$/)) && m === "POST") { write(); return send(200, await runRecurring({ id: Number(mm[1]) })); }

  // ----- approvals -----
  if (p === "/finance/approvals" && m === "GET") {
    const where = sp.get("status") ? "WHERE a.status=$1" : "", rows = await pq(`SELECT a.*, u.name AS requester, d.name AS decider FROM fin_approvals a LEFT JOIN users u ON u.id=a.requested_by LEFT JOIN users d ON d.id=a.decided_by ${where} ORDER BY (a.status='pending') DESC, a.id DESC LIMIT 200`, sp.get("status") ? [sp.get("status")] : []);
    return send(200, rows);
  }
  if ((mm = p.match(/^\/finance\/approvals\/(\d+)\/(approve|reject)$/)) && m === "POST") {
    if (user.role !== "admin") throw new HttpError(403, "Only administrators can approve or reject"); const b = await readJson(ctx.req);
    const id = await decide(ctx, Number(mm[1]), mm[2] === "approve", String(b.note || "").slice(0, 300)); return send(200, { ok: true, result_id: id });
  }

  // ----- attachments -----
  if (p === "/finance/attachments" && m === "GET") { const ent = sp.get("entity"); if (!ENTITIES[ent]) throw bad("Unknown entity"); return send(200, await pq("SELECT a.id,a.name,a.size,a.mime,a.created_at,u.name AS user_name FROM fin_attachments a LEFT JOIN users u ON u.id=a.uploaded_by WHERE a.entity=$1 AND a.entity_id=$2 ORDER BY a.id DESC", [ent, Number(sp.get("id")) || 0])); }
  if (p === "/finance/attachments" && m === "PUT") {
    write(); const ent = sp.get("entity"), eid = Number(sp.get("id")); if (!ENTITIES[ent]) throw bad("Unknown entity"); if (!await pone(`SELECT 1 AS x FROM ${ENTITIES[ent]} WHERE id=$1`, [eid])) throw new HttpError(404, "Record not found");
    const name = cleanName(sp.get("name")), ext = (name.split(".").pop() || "").toLowerCase(); if (!TYPES[ext]) throw bad("That file type is not allowed. Use PDF, image, Word, Excel, CSV, text or ZIP.");
    let buf; try { buf = await readBody(ctx.req, MAX_BYTES); } catch (e) { if (e.code === 413) throw new HttpError(413, e.message); throw e; } if (!buf.length) throw bad("The file is empty");
    const stored = crypto.randomBytes(16).toString("hex") + "." + ext, dir = path.join(UPLOAD_DIR, ent, String(eid)); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, stored), buf);
    const r = await pone("INSERT INTO fin_attachments(entity,entity_id,name,stored_name,mime,size,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id", [ent, eid, name, stored, TYPES[ext], buf.length, user.id]);
    await A("attachment.upload", ent, eid, `Attached ${name}`); return send(201, { id: r.id });
  }
  if ((mm = p.match(/^\/finance\/attachments\/(\d+)\/file$/)) && (m === "GET" || m === "HEAD")) {
    const a = await pone("SELECT * FROM fin_attachments WHERE id=$1", [Number(mm[1])]); if (!a) throw new HttpError(404, "Not found");
    const file = path.join(UPLOAD_DIR, a.entity, String(a.entity_id), a.stored_name), ext = a.stored_name.split(".").pop(); if (!file.startsWith(UPLOAD_DIR) || !fs.existsSync(file)) throw new HttpError(404, "File is missing on the server");
    const inline = sp.get("inline") === "1" && INLINE_OK.has(ext); if (!inline) await audit.write({ req: ctx.req, user, action: "finance.attachment.download", entity: a.entity, entityId: a.entity_id, summary: a.name });
    ctx.res.writeHead(200, { "Content-Type": a.mime, "Content-Length": a.size, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=300", "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(a.name)}`, "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox" });
    return fs.createReadStream(file).pipe(ctx.res);
  }
  if ((mm = p.match(/^\/finance\/attachments\/(\d+)$/)) && m === "DELETE") {
    write(); const a = await pone("SELECT * FROM fin_attachments WHERE id=$1", [Number(mm[1])]); if (!a) throw new HttpError(404, "Not found");
    try { fs.unlinkSync(path.join(UPLOAD_DIR, a.entity, String(a.entity_id), a.stored_name)); } catch {} await prun("DELETE FROM fin_attachments WHERE id=$1", [a.id]); await A("attachment.delete", a.entity, a.entity_id, `Removed ${a.name}`); return send(200, { ok: true });
  }

  // ----- budgets -----
  if (p === "/finance/budget" && m === "GET") {
    const year = Number(sp.get("year")) || new Date().getFullYear(), accts = await pq("SELECT id,code,name,type FROM fin_accounts WHERE active AND type IN ('revenue','expense') ORDER BY code");
    const rows = await pq("SELECT account_id, EXTRACT(MONTH FROM month)::int AS mo, amount_c FROM fin_budgets WHERE month >= $1 AND month <= $2", [`${year}-01-01`, `${year}-12-01`]), map = {};
    rows.forEach(r => { (map[r.account_id] ||= Array(12).fill(0))[r.mo - 1] = r.amount_c; });
    return send(200, { year, accounts: accts.map(a => ({ ...a, months: map[a.id] || Array(12).fill(0) })) });
  }
  if (p === "/finance/budget" && m === "PUT") {
    write(); const b = await readJson(ctx.req), year = Number(b.year); if (!(year > 2000 && year < 2100)) throw bad("Choose a valid year");
    await L.tx(async db => { for (const r of b.rows || []) { const a = Number(r.account_id); await db.run("DELETE FROM fin_budgets WHERE account_id=$1 AND month >= $2 AND month <= $3", [a, `${year}-01-01`, `${year}-12-01`]);
      for (let i = 0; i < 12; i++) { const c = toC((r.months || [])[i]); if (c) await db.run("INSERT INTO fin_budgets(account_id,month,amount_c) VALUES($1,$2,$3)", [a, `${year}-${pad2(i + 1)}-01`, c]); } } });
    await A("budget.save", "settings", null, `Budget for ${year} saved`); return send(200, { ok: true });
  }
  if (p === "/finance/reports/budget" && m === "GET") {
    const from = ymd(sp.get("from")) || today().slice(0, 4) + "-01-01", to = ymd(sp.get("to")) || today();
    const bud = await pq("SELECT account_id, SUM(amount_c)::bigint AS b FROM fin_budgets WHERE month >= date_trunc('month', $1::date) AND month <= $2::date GROUP BY account_id", [from, to]), bm = Object.fromEntries(bud.map(r => [r.account_id, r.b]));
    const bal = await L.balances(L.dbp, { asOf: to, from }), rows = bal.filter(r => ["revenue", "expense"].includes(r.type)).map(r => { const actual = L.natural(r), budget = bm[r.id] || 0, fav = r.type === "revenue" ? actual - budget : budget - actual; return { id: r.id, code: r.code, name: r.name, type: r.type, subtype: r.subtype, budget, actual, variance: fav, pct: budget ? fav / budget * 100 : null }; }).filter(r => r.budget || r.actual);
    const sum = t => rows.filter(r => r.type === t).reduce((a, r) => ({ budget: a.budget + r.budget, actual: a.actual + r.actual }), { budget: 0, actual: 0 }), rev = sum("revenue"), exp = sum("expense");
    return send(200, { from, to, rows, revenue: rev, expense: exp, netBudget: rev.budget - exp.budget, netActual: rev.actual - exp.actual, hasBudget: rows.some(r => r.budget) });
  }
  if (p === "/finance/forecast" && m === "GET") return send(200, await forecast(Math.min(26, Number(sp.get("weeks")) || 13)));

  // ----- bank statement matching -----
  if (p === "/finance/recon/match" && m === "POST") {
    write(); const b = await readJson(ctx.req); if (!Array.isArray(b.rows) || !b.rows.length) throw bad("The statement has no rows"); if (b.rows.length > 3000) throw bad("Please import at most 3,000 statement lines at a time");
    try { return send(200, await matchStatement(b.account_id, b.rows)); } catch (e) { if (!e.code) throw bad(e.message); throw e; }
  }
  return false;
}

// ============ background jobs ============
function startScheduler() {
  const tick = async () => {
    try {
      const r = await runRecurring(); const n = r.reduce((a, x) => a + x.posted, 0); if (n) console.log("Finance: posted", n, "recurring entries");
      const s = await L.getSettings(), now = new Date(), td = today();
      if (s.reminders_on === "1" && now.getHours() >= 9) {
        const last = await pone("SELECT value FROM settings WHERE key='fin_reminders_last'");
        if (!last || last.value !== td) { await prun("INSERT INTO settings(key,value) VALUES('fin_reminders_last',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [td]); const rr = await runReminders(); if (rr.some(x => x.sent)) console.log("Finance: sent", rr.filter(x => x.sent).length, "overdue reminders"); }
      }
    } catch (e) { console.error("finance scheduler:", e.message); }
  };
  setTimeout(tick, 20000); setInterval(tick, 30 * 60 * 1000);
}

module.exports = { route, gate, startScheduler, runRecurring, runReminders, forecast, matchStatement, nextDate, stepList };
