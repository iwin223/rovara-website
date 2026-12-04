// Finance API: /api/crm/finance/*   (admins and accountants can post; managers can read reports)
const L = require("./ledger");
const O = require("./ops");
const extras = require("./extras");
const credit = require("./credit");
const audit = require("../audit");
const mail = require("../mail");
const { isFin, canViewFin, q: pq, one: pone } = require("../db");
const { toCsv } = require("../exporter");

const money = c => (Number(c || 0) / 100).toFixed(2);
const A = (ctx, action, entity, id, summary, details) => audit.write({ req: ctx.req, user: ctx.user, action: "finance." + action, entity, entityId: id, summary, details });

const INV_SELECT = `SELECT i.*, c.name AS customer_name, c.company AS customer_company, c.email AS customer_email, d.title AS deal_title,
  COALESCE(a.paid,0)::bigint AS paid_c FROM fin_invoices i JOIN customers c ON c.id=i.customer_id LEFT JOIN deals d ON d.id=i.deal_id
  LEFT JOIN (SELECT invoice_id, applied AS paid FROM fin_inv_applied) a ON a.invoice_id=i.id`;
const BILL_SELECT = `SELECT b.*, COALESCE(p.paid,0)::bigint AS paid_c, d.title AS deal_title FROM fin_bills b LEFT JOIN deals d ON d.id=b.deal_id
  LEFT JOIN (SELECT bill_id, settled AS paid FROM fin_bill_settled) p ON p.bill_id=b.id`;
const decorateInv = (r, td) => ({ ...r, number: O.invNo(r.id), balance_c: r.status === "void" || r.status === "draft" ? 0 : r.total_c - r.paid_c, overdue: ["issued", "part_paid"].includes(r.status) && r.due_date && r.due_date < td });
const decorateBill = (r, td) => ({ ...r, number: O.billNo(r.id), balance_c: r.status === "void" ? 0 : r.total_c - r.paid_c, overdue: ["open", "part_paid"].includes(r.status) && r.due_date && r.due_date < td });

const bucketOf = (due, td) => { const days = Math.floor((new Date(td) - new Date(due)) / 864e5); return days <= 0 ? "current" : days <= 30 ? "d30" : days <= 60 ? "d60" : days <= 90 ? "d90" : "d90p"; };
async function aging(type, td) {
  const rows = type === "ar"
    ? (await pq(`${INV_SELECT} WHERE i.status IN ('issued','part_paid')`)).map(r => decorateInv(r, td)).filter(r => r.balance_c > 0).map(r => ({ id: r.id, number: r.number, who: r.customer_company || r.customer_name, whoId: r.customer_id, due: r.due_date || r.issue_date, amount: r.balance_c }))
    : (await pq(`${BILL_SELECT} WHERE b.status IN ('open','part_paid')`)).map(r => decorateBill(r, td)).filter(r => r.balance_c > 0).map(r => ({ id: r.id, number: r.number, who: r.vendor_name || "Unspecified supplier", whoId: r.vendor_id, due: r.due_date || r.bill_date, amount: r.balance_c }));
  if (type === "ar") for (const c of await pq(`SELECT n.id, n.customer_id, cu.name, cu.company, n.total_c - COALESCE((SELECT SUM(amount_c) FROM fin_credit_allocations a WHERE a.credit_note_id=n.id),0) - COALESCE((SELECT SUM(amount_c) FROM fin_credit_refunds f WHERE f.credit_note_id=n.id AND f.voided_journal_id IS NULL),0) AS bal FROM fin_credit_notes n JOIN customers cu ON cu.id=n.customer_id WHERE n.status='issued'`)) { if (Number(c.bal) > 0) rows.push({ id: c.id, number: O.cnNo(c.id) + " (credit)", who: c.company || c.name, whoId: c.customer_id, due: td, amount: -Number(c.bal), isCredit: true }); }
  if (type === "ap") for (const c of await pq(`SELECT s.id, s.vendor_id, s.vendor_name, s.total_c - COALESCE((SELECT SUM(amount_c) FROM fin_supplier_credit_allocations a WHERE a.credit_id=s.id),0) - COALESCE((SELECT SUM(amount_c) FROM fin_supplier_refunds f WHERE f.credit_id=s.id AND f.voided_journal_id IS NULL),0) AS bal FROM fin_supplier_credits s WHERE s.status='issued'`)) { if (Number(c.bal) > 0) rows.push({ id: c.id, number: O.scNo(c.id) + " (credit)", who: c.vendor_name || "Unspecified supplier", whoId: c.vendor_id, due: td, amount: -Number(c.bal), isCredit: true }); }
  const by = new Map(), tot = { current: 0, d30: 0, d60: 0, d90: 0, d90p: 0, total: 0 };
  for (const r of rows) { r.bucket = bucketOf(r.due, td); const g = by.get(r.who) || { who: r.who, current: 0, d30: 0, d60: 0, d90: 0, d90p: 0, total: 0, items: [] }; g[r.bucket] += r.amount; g.total += r.amount; g.items.push(r); by.set(r.who, g); tot[r.bucket] += r.amount; tot.total += r.amount; }
  return { asOf: td, groups: [...by.values()].sort((a, b) => b.total - a.total), totals: tot };
}

async function overview() {
  const td = L.today(), db = L.dbp, month = td.slice(0, 7), mStart = month + "-01";
  const pm = new Date(td + "T00:00:00Z"); pm.setUTCDate(1); pm.setUTCMonth(pm.getUTCMonth() - 1); const prevStart = pm.toISOString().slice(0, 10), prevEnd = new Date(Date.UTC(pm.getUTCFullYear(), pm.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  const bal = await L.balances(db, { asOf: td });
  const cash = bal.filter(r => ["cash", "bank"].includes(r.subtype) && r.active).map(r => ({ id: r.id, code: r.code, name: r.name, balance: L.natural(r) }));
  const byKey = k => { const r = bal.find(x => x.system_key === k); return r ? L.natural(r) : 0; };
  const ar = await aging("ar", td), ap = await aging("ap", td);
  const thisPl = await L.profitLoss(db, mStart, td), prevPl = await L.profitLoss(db, prevStart, prevEnd);
  const monthly = await L.monthly(db, 6);
  const topExp = [...thisPl.cogs, ...thisPl.opex].sort((a, b) => b.amount - a.amount).slice(0, 6);
  const tb = await L.trialBalance(db, td);
  const openInvSum = ar.totals.total, openBillSum = ap.totals.total;
  const unapplied = (await pone(`SELECT COALESCE(SUM(r.amount_c * CASE WHEN r.kind='refund' THEN -1 ELSE 1 END),0)::bigint - COALESCE((SELECT SUM(a.amount_c) FROM fin_allocations a JOIN fin_receipts rr ON rr.id=a.receipt_id WHERE rr.voided_journal_id IS NULL),0)::bigint AS s FROM fin_receipts r WHERE r.voided_journal_id IS NULL`)).s;
  const counts = await pone(`SELECT (SELECT COUNT(*) FROM fin_invoices WHERE status='draft') drafts, (SELECT COUNT(*) FROM fin_invoices WHERE status IN ('issued','part_paid') AND due_date < $1) overdue_inv,
    (SELECT COUNT(*) FROM fin_bills WHERE status IN ('open','part_paid') AND due_date <= $2) bills_due, (SELECT COUNT(*) FROM fin_lines l JOIN fin_accounts a ON a.id=l.account_id WHERE a.subtype IN ('cash','bank') AND l.recon_id IS NULL) unreconciled,
    (SELECT COUNT(*) FROM payments p WHERE NOT EXISTS (SELECT 1 FROM fin_receipts r WHERE r.crm_payment_id=p.id)) crm_payments_missing, (SELECT COUNT(*) FROM deal_costs c WHERE NOT EXISTS (SELECT 1 FROM fin_lines l WHERE l.crm_cost_id=c.id)) crm_costs_missing, (SELECT COUNT(*) FROM fin_approvals WHERE status='pending') pending_approvals, (SELECT COUNT(*) FROM fin_recurring WHERE active AND last_error IS NOT NULL) recurring_errors`, [td, O.addDays(td, 7)]);
  const settings = await L.getSettings(db);
  const cashTotal = cash.reduce((a, r) => a + r.balance, 0);
  return { today: td, cash, cashTotal, ar: ar.totals, ap: ap.totals, arAccount: byKey("ar"), apAccount: byKey("ap"), deposits: byKey("deposits"), thisMonth: thisPl, lastMonth: prevPl, monthly, topExpenses: topExp, counts, lockDate: settings.lock_date || null,
    health: { balanced: tb.totalDebit === tb.totalCredit, arMatches: byKey("ar") === openInvSum, apMatches: byKey("ap") === openBillSum, depositsMatch: byKey("deposits") === unapplied, arDiff: byKey("ar") - openInvSum, apDiff: byKey("ap") - openBillSum, depositsDiff: byKey("deposits") - unapplied } };
}

async function dealProfit(from, to) {
  return pq(`SELECT d.id, d.title, d.division, d.stage, c.name AS customer, c.company,
      COALESCE(SUM(CASE WHEN a.type='revenue' THEN l.credit_c - l.debit_c END),0)::bigint AS revenue,
      COALESCE(SUM(CASE WHEN a.type='expense' THEN l.debit_c - l.credit_c END),0)::bigint AS costs
    FROM fin_lines l JOIN fin_journals j ON j.id=l.journal_id JOIN fin_accounts a ON a.id=l.account_id JOIN deals d ON d.id=l.deal_id JOIN customers c ON c.id=d.customer_id
    WHERE j.jdate>=$1 AND j.jdate<=$2 AND a.type IN ('revenue','expense') GROUP BY d.id, c.name, c.company HAVING SUM(CASE WHEN a.type='revenue' THEN l.credit_c - l.debit_c END) IS NOT NULL OR SUM(CASE WHEN a.type='expense' THEN l.debit_c - l.credit_c END) IS NOT NULL
    ORDER BY 6 DESC`, [from, to]);
}

function sendCsv(ctx, name, head, rows) {
  ctx.res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}-${L.today()}.csv"`, "Cache-Control": "no-store" });
  ctx.res.end(toCsv(head, rows));
}

async function route(ctx) {
  const { p, m, user, url, send, readJson, bad, HttpError } = ctx;
  if (!p.startsWith("/finance")) return false;
  audit.skip();
  if (!canViewFin(user)) throw new HttpError(403, "Finance is available to administrators, accountants and managers");
  const write = () => { if (!isFin(user)) throw new HttpError(403, "Only administrators and accountants can change the books"); };
  const sp = url.searchParams, td = L.today();
  const range = () => { const from = L.ymd(sp.get("from")) || td.slice(0, 4) + "-01-01", to = L.ymd(sp.get("to")) || td; return { from, to }; };
  const csv = sp.get("format") === "csv";
  let mm;

  // ----- reference data -----
  if (p === "/finance/meta" && m === "GET") {
    const accounts = await pq("SELECT * FROM fin_accounts ORDER BY code");
    const contacts = await pq("SELECT id,name,company,type,email FROM customers WHERE type IN ('customer','supplier') ORDER BY COALESCE(company,name) LIMIT 3000");
    const settings = await L.getSettings(); settings.pay_map = JSON.parse(settings.pay_map);
    return send(200, { accounts, contacts, settings, canWrite: isFin(user), costCategories: Object.keys(L.COST_CAT_TO_KEY), today: td });
  }
  if (p === "/finance/overview" && m === "GET") return send(200, await overview());

  // ----- chart of accounts -----
  if (p === "/finance/accounts" && m === "GET") {
    const bal = await L.balances(L.dbp, { asOf: td });
    return send(200, bal.map(r => ({ id: r.id, code: r.code, name: r.name, type: r.type, subtype: r.subtype, system_key: r.system_key, active: r.active, balance: L.natural(r), debit: r.d, credit: r.c })));
  }
  if (p === "/finance/accounts" && m === "POST") {
    write(); const b = await readJson(ctx.req), code = String(b.code || "").trim(), name = String(b.name || "").trim();
    if (!/^\d{3,6}$/.test(code)) throw bad("Account codes are 3 to 6 digits"); if (!name) throw bad("Give the account a name");
    if (!["asset", "liability", "equity", "revenue", "expense"].includes(b.type)) throw bad("Choose an account type");
    try { const r = await pone("INSERT INTO fin_accounts(code,name,type,subtype,description) VALUES($1,$2,$3,$4,$5) RETURNING id", [code, name.slice(0, 80), b.type, b.type === "expense" ? (b.subtype === "cogs" ? "cogs" : "opex") : (b.type === "asset" && ["cash", "bank"].includes(b.subtype) ? b.subtype : b.subtype || null), b.description || null]);
      await A(ctx, "account.create", "account", r.id, `${code} ${name}`); return send(201, { id: r.id }); } catch (e) { if (e.code === "23505") throw bad("That account code is already used"); throw e; }
  }
  if ((mm = p.match(/^\/finance\/accounts\/(\d+)$/)) && m === "PATCH") {
    write(); const id = Number(mm[1]), b = await readJson(ctx.req), a = await pone("SELECT * FROM fin_accounts WHERE id=$1", [id]); if (!a) throw new HttpError(404, "Account not found");
    const name = b.name ? String(b.name).trim().slice(0, 80) : a.name, active = "active" in b ? !!b.active : a.active;
    if (!active) { const bl = await L.balances(L.dbp, { asOf: td }); const r = bl.find(x => x.id === id); if (r && r.d !== r.c) throw bad("This account still has a balance. Move it before deactivating."); if (a.system_key) throw bad("Core accounts can't be deactivated"); }
    await pq("UPDATE fin_accounts SET name=$1, active=$2, description=$3 WHERE id=$4", [name, active, b.description ?? a.description, id]);
    await A(ctx, "account.update", "account", id, `${a.code} ${name}${active ? "" : " (deactivated)"}`); return send(200, { ok: true });
  }

  // ----- journals -----
  if (p === "/finance/journals" && m === "GET") {
    const { from, to } = range(), where = ["j.jdate>=$1", "j.jdate<=$2"], args = [from, to];
    if (sp.get("source")) { args.push(sp.get("source")); where.push(`j.source=$${args.length}`); }
    if (sp.get("q")) { args.push(`%${sp.get("q")}%`); where.push(`(j.memo ILIKE $${args.length} OR j.ref ILIKE $${args.length})`); }
    if (sp.get("deal")) { args.push(Number(sp.get("deal")) || 0); where.push(`EXISTS (SELECT 1 FROM fin_lines x WHERE x.journal_id=j.id AND x.deal_id=$${args.length})`); }
    const limit = csv ? 20000 : Math.min(200, Number(sp.get("limit")) || 60), offset = Math.max(0, Number(sp.get("offset")) || 0);
    const rows = await pq(`SELECT j.*, u.name AS user_name, (SELECT SUM(debit_c) FROM fin_lines WHERE journal_id=j.id)::bigint AS total_c,
      EXISTS (SELECT 1 FROM fin_journals r WHERE r.reversed_of=j.id) AS is_reversed FROM fin_journals j LEFT JOIN users u ON u.id=j.created_by WHERE ${where.join(" AND ")} ORDER BY j.jdate DESC, j.id DESC LIMIT ${limit} OFFSET ${offset}`, args);
    const total = (await pone(`SELECT COUNT(*) c FROM fin_journals j WHERE ${where.join(" AND ")}`, args)).c;
    if (csv) return sendCsv(ctx, "journal-entries", ["Entry", "Date", "Source", "Reference", "Memo", "Total"], rows.map(r => [O.jvNo(r.id), r.jdate, r.source, r.ref, r.memo, money(r.total_c)]));
    return send(200, { rows: rows.map(r => ({ ...r, number: O.jvNo(r.id) })), total });
  }
  if ((mm = p.match(/^\/finance\/journals\/(\d+)$/)) && m === "GET") {
    const j = await pone("SELECT j.*, u.name AS user_name FROM fin_journals j LEFT JOIN users u ON u.id=j.created_by WHERE j.id=$1", [Number(mm[1])]); if (!j) throw new HttpError(404, "Entry not found");
    const lines = await pq("SELECT l.*, a.code, a.name AS account_name FROM fin_lines l JOIN fin_accounts a ON a.id=l.account_id WHERE l.journal_id=$1 ORDER BY l.id", [j.id]);
    const rev = await pone("SELECT id FROM fin_journals WHERE reversed_of=$1", [j.id]);
    return send(200, { ...j, number: O.jvNo(j.id), lines, reversed_by: rev?.id || null });
  }
  if (p === "/finance/journals" && m === "POST") {
    write(); const b = await readJson(ctx.req);
    const ap = await extras.gate(ctx, "journal", (b.lines || []).reduce((a, l) => a + L.toC(l.debit), 0), b, `Journal entry: ${b.memo || ""}`); if (ap) return send(202, { pending: true, approval_id: ap });
    const id = await L.tx(db => L.post(db, { date: b.date, memo: b.memo, ref: b.ref, source: "manual", userId: user.id, lines: (b.lines || []).map(l => ({ account: Number(l.account_id), debit: l.debit, credit: l.credit, memo: l.memo, deal_id: l.deal_id || null })) }));
    await A(ctx, "journal.post", "journal", id, `${O.jvNo(id)}: ${b.memo || ""}`); return send(201, { id });
  }
  if ((mm = p.match(/^\/finance\/journals\/(\d+)\/reverse$/)) && m === "POST") {
    write(); const id = Number(mm[1]), b = await readJson(ctx.req), j = await pone("SELECT * FROM fin_journals WHERE id=$1", [id]); if (!j) throw new HttpError(404, "Entry not found");
    if (!["manual", "expense", "opening", "transfer"].includes(j.source)) throw new HttpError(409, `This entry came from an ${j.source.replace("_", " ")}. Void that document instead so everything stays in step.`);
    const rid = await L.tx(db => j.source === "expense" ? O.voidJournalWithCosts(db, id, user, `Reversal of ${O.jvNo(id)}`) : L.reverse(db, id, { date: b.date, userId: user.id }));
    await A(ctx, "journal.reverse", "journal", id, `Reversed ${O.jvNo(id)} with ${O.jvNo(rid)}`); return send(201, { id: rid });
  }
  if (p === "/finance/opening" && m === "POST") {
    write(); const b = await readJson(ctx.req), lines = [];
    for (const r of b.rows || []) { const a = await pone("SELECT * FROM fin_accounts WHERE id=$1", [Number(r.account_id)]); const c = L.toC(r.amount); if (!a || !c) continue; const debitNatural = ["asset", "expense"].includes(a.type); lines.push({ account: a.id, [(c > 0) === debitNatural ? "debit_c" : "credit_c"]: Math.abs(c), memo: "Opening balance" }); }
    if (!lines.length) throw bad("Enter at least one opening balance");
    const d = lines.reduce((s, l) => s + (l.debit_c || 0), 0) - lines.reduce((s, l) => s + (l.credit_c || 0), 0);
    if (d > 0) lines.push({ account: "opening", credit_c: d, memo: "Balancing figure" }); else if (d < 0) lines.push({ account: "opening", debit_c: -d, memo: "Balancing figure" });
    const id = await L.tx(db => L.post(db, { date: b.date, memo: "Opening balances", source: "opening", userId: user.id, lines }));
    await A(ctx, "opening.post", "journal", id, `Opening balances as at ${b.date}`); return send(201, { id });
  }

  // ----- invoices -----
  if (p === "/finance/invoices" && m === "GET") {
    const where = [], args = [];
    if (sp.get("status") === "overdue") where.push(`i.status IN ('issued','part_paid') AND i.due_date < '${td}'`); else if (sp.get("status") === "open") where.push("i.status IN ('issued','part_paid')"); else if (sp.get("status")) { args.push(sp.get("status")); where.push(`i.status=$${args.length}`); }
    if (sp.get("customer")) { args.push(Number(sp.get("customer")) || 0); where.push(`i.customer_id=$${args.length}`); }
    if (sp.get("deal")) { args.push(Number(sp.get("deal")) || 0); where.push(`i.deal_id=$${args.length}`); }
    if (sp.get("q")) { args.push(`%${sp.get("q")}%`); where.push(`(c.name ILIKE $${args.length} OR c.company ILIKE $${args.length} OR d.title ILIKE $${args.length} OR ('INV-' || lpad(i.id::text,4,'0')) ILIKE $${args.length})`); }
    const rows = (await pq(`${INV_SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY i.id DESC LIMIT 1000`, args)).map(r => decorateInv(r, td));
    if (csv) return sendCsv(ctx, "invoices", ["Invoice", "Customer", "Deal", "Issued", "Due", "Status", "Total", "Paid", "Balance"], rows.map(r => [r.number, r.customer_company || r.customer_name, r.deal_title, r.issue_date, r.due_date, r.overdue ? "overdue" : r.status, money(r.total_c), money(r.paid_c), money(r.balance_c)]));
    return send(200, rows);
  }
  if (p === "/finance/uninvoiced" && m === "GET") {
    return send(200, await pq(`SELECT q.id AS quote_id, 'QT-' || lpad(q.id::text,4,'0') AS quote_no, q.total, q.accepted_at, d.id AS deal_id, d.title, d.customer_id, c.name AS customer_name, c.company AS customer_company
      FROM quotes q JOIN deals d ON d.id=q.deal_id JOIN customers c ON c.id=d.customer_id WHERE q.status='accepted' AND NOT EXISTS (SELECT 1 FROM fin_invoices i WHERE i.quote_id=q.id AND i.status<>'void') ORDER BY q.accepted_at DESC LIMIT 200`));
  }
  if ((mm = p.match(/^\/finance\/invoices\/(\d+)$/)) && m === "GET") {
    const id = Number(mm[1]), r = await pone(`${INV_SELECT} WHERE i.id=$1`, [id]); if (!r) throw new HttpError(404, "Invoice not found");
    const items = await pq("SELECT * FROM fin_invoice_items WHERE invoice_id=$1 ORDER BY position", [id]);
    const allocs = await pq("SELECT a.*, rc.rdate, rc.method, rc.reference FROM fin_allocations a JOIN fin_receipts rc ON rc.id=a.receipt_id WHERE a.invoice_id=$1 ORDER BY a.id", [id]);
    const cna = await pq("SELECT a.*, n.issue_date FROM fin_credit_allocations a JOIN fin_credit_notes n ON n.id=a.credit_note_id WHERE a.invoice_id=$1 ORDER BY a.id", [id]);
    return send(200, { ...decorateInv(r, td), items, allocations: allocs.map(a => ({ ...a, receipt_no: O.rcNo(a.receipt_id) })), credit_allocations: cna.map(a => ({ ...a, number: O.cnNo(a.credit_note_id) })), link: `${mail.BASE()}/inv/${r.token}` });
  }
  if (p === "/finance/invoices" && m === "POST") {
    write(); const b = await readJson(ctx.req);
    const id = await L.tx(async db => { const i = await O.createInvoice(db, b, user); if (b.issue) await O.issueInvoice(db, i, user); return i; });
    await A(ctx, "invoice.create", "invoice", id, `${O.invNo(id)} created${b.issue ? " and issued" : ""}`); return send(201, { id });
  }
  if ((mm = p.match(/^\/finance\/invoices\/(\d+)$/)) && m === "PUT") {
    write(); const id = Number(mm[1]), b = await readJson(ctx.req); await L.tx(db => O.updateInvoice(db, id, b)); await A(ctx, "invoice.edit", "invoice", id, `${O.invNo(id)} edited`); return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/finance\/invoices\/(\d+)\/issue$/)) && m === "POST") {
    write(); const id = Number(mm[1]); await L.tx(db => O.issueInvoice(db, id, user)); await A(ctx, "invoice.issue", "invoice", id, `${O.invNo(id)} issued and posted`); return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/finance\/invoices\/(\d+)\/void$/)) && m === "POST") {
    write(); const id = Number(mm[1]); await L.tx(db => O.voidInvoice(db, id, user)); await A(ctx, "invoice.void", "invoice", id, `${O.invNo(id)} voided`); return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/finance\/invoices\/(\d+)\/send$/)) && m === "POST") {
    write(); const id = Number(mm[1]), r = await pone(`${INV_SELECT} WHERE i.id=$1`, [id]); if (!r) throw new HttpError(404, "Invoice not found"); if (r.status === "draft" || r.status === "void") throw bad("Issue the invoice before sending it");
    const link = `${mail.BASE()}/inv/${r.token}`, b = await readJson(ctx.req);
    if (b.method !== "manual") {
      if (!r.customer_email) throw bad("This customer has no email address. Add one, or choose “Mark as sent” and share the link yourself.");
      const ok = await mail.send({ to: r.customer_email, reply_to: user.email, subject: `Invoice ${O.invNo(id)} from ${process.env.COMPANY_NAME || "ROVARA International Ltd"}`,
        html: mail.layout(`Invoice ${O.invNo(id)}`, `<p>Hello ${mail.esc(r.customer_name)},</p><p>Your invoice for <b>$${money(r.total_c)}</b> is ready${r.due_date ? ", due <b>" + r.due_date + "</b>" : ""}. You can view and print it using the link below.</p>`, link).replace("View online", "View invoice"), text: `Invoice ${O.invNo(id)} ($${money(r.total_c)}): ${link}` });
      if (!ok) throw new HttpError(502, "Email could not be sent. Use “Mark as sent” and share the link instead.");
    }
    await pq("UPDATE fin_invoices SET sent_at=now() WHERE id=$1", [id]); await A(ctx, "invoice.send", "invoice", id, `${O.invNo(id)} ${b.method === "manual" ? "marked as sent" : "emailed to " + r.customer_email}`); return send(200, { ok: true, link });
  }

  // ----- receipts & allocations -----
  if (p === "/finance/receipts" && m === "GET") {
    const where = ["1=1"], args = [];
    if (sp.get("customer")) { args.push(Number(sp.get("customer")) || 0); where.push(`r.customer_id=$${args.length}`); }
    if (sp.get("unapplied") === "1") where.push("r.voided_journal_id IS NULL AND r.kind='payment' AND r.amount_c > COALESCE((SELECT SUM(amount_c) FROM fin_allocations a WHERE a.receipt_id=r.id),0)");
    const rows = await pq(`SELECT r.*, c.name AS customer_name, c.company AS customer_company, d.title AS deal_title, ba.name AS bank_name,
      COALESCE((SELECT SUM(amount_c) FROM fin_allocations a WHERE a.receipt_id=r.id),0)::bigint AS applied_c FROM fin_receipts r LEFT JOIN customers c ON c.id=r.customer_id LEFT JOIN deals d ON d.id=r.deal_id LEFT JOIN fin_accounts ba ON ba.id=r.bank_account_id
      WHERE ${where.join(" AND ")} ORDER BY r.rdate DESC, r.id DESC LIMIT 500`, args);
    const out = rows.map(r => ({ ...r, number: O.rcNo(r.id), unapplied_c: r.kind === "payment" && !r.voided_journal_id ? r.amount_c - r.applied_c : 0 }));
    if (csv) return sendCsv(ctx, "receipts", ["Receipt", "Date", "Customer", "Deal", "Type", "Method", "Reference", "Amount", "Applied", "Status"], out.map(r => [r.number, r.rdate, r.customer_company || r.customer_name, r.deal_title, r.kind, r.method, r.reference, money(r.amount_c), money(r.applied_c), r.voided_journal_id ? "void" : "ok"]));
    return send(200, out);
  }
  if (p === "/finance/receipts" && m === "POST") {
    write(); const b = await readJson(ctx.req);
    const id = await L.tx(db => O.recordReceipt(db, b, user)); await A(ctx, "receipt.record", "receipt", id, `${O.rcNo(id)}: ${b.kind === "refund" ? "refund" : "payment"} of $${Number(b.amount).toFixed(2)}`); return send(201, { id });
  }
  if ((mm = p.match(/^\/finance\/receipts\/(\d+)\/allocate$/)) && m === "POST") {
    write(); const id = Number(mm[1]), b = await readJson(ctx.req); const aid = await L.tx(db => O.allocate(db, id, Number(b.invoice_id), L.toC(b.amount), user));
    await A(ctx, "receipt.allocate", "receipt", id, `${O.rcNo(id)} applied to ${O.invNo(Number(b.invoice_id))}: $${Number(b.amount).toFixed(2)}`); return send(201, { id: aid });
  }
  if ((mm = p.match(/^\/finance\/allocations\/(\d+)\/remove$/)) && m === "POST") {
    write(); const id = Number(mm[1]); await L.tx(db => O.unallocate(db, id, user)); await A(ctx, "receipt.unapply", "allocation", id, `Removed payment allocation #${id}`); return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/finance\/receipts\/(\d+)\/void$/)) && m === "POST") {
    write(); const id = Number(mm[1]); await L.tx(db => O.voidReceipt(db, id, user)); await A(ctx, "receipt.void", "receipt", id, `${O.rcNo(id)} voided`); return send(200, { ok: true });
  }

  // ----- bills & spending -----
  if (p === "/finance/bills" && m === "GET") {
    const where = [], args = [];
    if (sp.get("status") === "overdue") where.push(`b.status IN ('open','part_paid') AND b.due_date < '${td}'`); else if (sp.get("status") === "unpaid") where.push("b.status IN ('open','part_paid')"); else if (sp.get("status")) { args.push(sp.get("status")); where.push(`b.status=$${args.length}`); }
    if (sp.get("q")) { args.push(`%${sp.get("q")}%`); where.push(`(b.vendor_name ILIKE $${args.length} OR b.reference ILIKE $${args.length} OR d.title ILIKE $${args.length})`); }
    const rows = (await pq(`${BILL_SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY b.id DESC LIMIT 1000`, args)).map(r => decorateBill(r, td));
    if (csv) return sendCsv(ctx, "bills", ["Bill", "Supplier", "Deal", "Reference", "Date", "Due", "Status", "Total", "Paid", "Balance"], rows.map(r => [r.number, r.vendor_name, r.deal_title, r.reference, r.bill_date, r.due_date, r.overdue ? "overdue" : r.status, money(r.total_c), money(r.paid_c), money(r.balance_c)]));
    return send(200, rows);
  }
  if ((mm = p.match(/^\/finance\/bills\/(\d+)$/)) && m === "GET") {
    const id = Number(mm[1]), r = await pone(`${BILL_SELECT} WHERE b.id=$1`, [id]); if (!r) throw new HttpError(404, "Bill not found");
    const lines = await pq("SELECT bl.*, a.code, a.name AS account_name FROM fin_bill_lines bl JOIN fin_accounts a ON a.id=bl.account_id WHERE bl.bill_id=$1 ORDER BY bl.id", [id]);
    const pays = await pq("SELECT p.*, a.name AS bank_name FROM fin_bill_payments p LEFT JOIN fin_accounts a ON a.id=p.bank_account_id WHERE p.bill_id=$1 ORDER BY p.id", [id]);
    const scs = await pq("SELECT a.* FROM fin_supplier_credit_allocations a WHERE a.bill_id=$1 ORDER BY a.id", [id]);
    return send(200, { ...decorateBill(r, td), lines, payments: pays, credits: scs.map(c => ({ ...c, number: O.scNo(c.credit_id) })) });
  }
  if (p === "/finance/bills" && m === "POST") {
    write(); const b = await readJson(ctx.req); const amt = (b.lines || []).reduce((a, l) => a + L.toC(l.amount), 0) + L.toC(b.tax);
    const ap = await extras.gate(ctx, "bill", amt, b, `Supplier bill${b.vendor_name ? " from " + b.vendor_name : ""}`); if (ap) return send(202, { pending: true, approval_id: ap });
    const id = await L.tx(db => O.createBill(db, b, user));
    await A(ctx, "bill.create", "bill", id, `${O.billNo(id)} from ${b.vendor_name || "supplier"}`); return send(201, { id });
  }
  if ((mm = p.match(/^\/finance\/bills\/(\d+)$/)) && m === "PATCH") {
    write(); const id = Number(mm[1]), b = await readJson(ctx.req);
    await pq("UPDATE fin_bills SET vendor_name=COALESCE($1,vendor_name), vendor_id=COALESCE($2,vendor_id), reference=COALESCE($3,reference), due_date=COALESCE($4,due_date), notes=COALESCE($5,notes) WHERE id=$6", [b.vendor_name || null, b.vendor_id ? Number(b.vendor_id) : null, b.reference || null, L.ymd(b.due_date), b.notes || null, id]);
    await A(ctx, "bill.edit", "bill", id, `${O.billNo(id)} details edited`); return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/finance\/bills\/(\d+)\/pay$/)) && m === "POST") {
    write(); const id = Number(mm[1]), b = await readJson(ctx.req);
    const ap = await extras.gate(ctx, "bill_payment", L.toC(b.amount), { ...b, bill_id: id }, `Payment of ${O.billNo(id)}`); if (ap) return send(202, { pending: true, approval_id: ap });
    const pid = await L.tx(db => O.payBill(db, id, b, user));
    await A(ctx, "bill.pay", "bill", id, `${O.billNo(id)} paid $${Number(b.amount).toFixed(2)}`); return send(201, { id: pid });
  }
  if ((mm = p.match(/^\/finance\/bill-payments\/(\d+)\/void$/)) && m === "POST") {
    write(); const id = Number(mm[1]); await L.tx(db => O.voidBillPayment(db, id, user)); await A(ctx, "bill.payment_void", "bill_payment", id, `Bill payment #${id} voided`); return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/finance\/bills\/(\d+)\/void$/)) && m === "POST") {
    write(); const id = Number(mm[1]); await L.tx(db => O.voidBill(db, id, user)); await A(ctx, "bill.void", "bill", id, `${O.billNo(id)} voided`); return send(200, { ok: true });
  }
  if (p === "/finance/transfer" && m === "POST") {
    write(); const b = await readJson(ctx.req);
    const ap = await extras.gate(ctx, "transfer", L.toC(b.amount), b, "Transfer between accounts"); if (ap) return send(202, { pending: true, approval_id: ap });
    const id = await L.tx(db => O.transfer(db, b, user));
    await A(ctx, "transfer", "journal", id, `${O.jvNo(id)}: moved $${Number(b.amount).toFixed(2)} between accounts`); return send(201, { id });
  }
  if (p === "/finance/spend" && m === "POST") {
    write(); const b = await readJson(ctx.req);
    const ap = await extras.gate(ctx, "spend", L.toC(b.amount), b, `Spending${b.payee ? " – " + b.payee : ""}`); if (ap) return send(202, { pending: true, approval_id: ap });
    const id = await L.tx(db => O.spend(db, b, user));
    await A(ctx, "spend.record", "journal", id, `${O.jvNo(id)}: spent $${Number(b.amount).toFixed(2)}${b.payee ? " on " + b.payee : ""}`); return send(201, { id });
  }

  // ----- reports -----
  if (p === "/finance/aging" && m === "GET") {
    const type = sp.get("type") === "ap" ? "ap" : "ar", data = await aging(type, td);
    if (csv) return sendCsv(ctx, "aged-" + (type === "ar" ? "receivables" : "payables"), [type === "ar" ? "Customer" : "Supplier", "Document", "Due", "Bucket", "Amount"], data.groups.flatMap(g => g.items.map(i => [g.who, i.number, i.due, i.bucket, money(i.amount)])));
    return send(200, data);
  }
  if (p === "/finance/reports/trial-balance" && m === "GET") {
    const asOf = L.ymd(sp.get("asOf")) || td, r = await L.trialBalance(L.dbp, asOf);
    if (csv) return sendCsv(ctx, "trial-balance", ["Code", "Account", "Type", "Debit", "Credit"], [...r.rows.filter(x => x.debit || x.credit).map(x => [x.code, x.name, x.type, money(x.debit), money(x.credit)]), ["", "TOTAL", "", money(r.totalDebit), money(r.totalCredit)]]);
    return send(200, r);
  }
  if (p === "/finance/reports/pl" && m === "GET") {
    const { from, to } = range(), r = await L.profitLoss(L.dbp, from, to);
    if (sp.get("compare") === "1") { const days = Math.round((new Date(to) - new Date(from)) / 864e5) + 1, pe = O.addDays(from, -1), pf = O.addDays(pe, -(days - 1)); r.previous = await L.profitLoss(L.dbp, pf, pe); }
    if (csv) { const rows = []; const sec = (t, a) => { rows.push([t, "", ""]); a.forEach(x => rows.push([x.code, x.name, money(x.amount)])); };
      sec("Revenue", r.revenue); rows.push(["", "Total revenue", money(r.totalRevenue)]); sec("Direct costs", r.cogs); rows.push(["", "Total direct costs", money(r.totalCogs)]); rows.push(["", "GROSS PROFIT", money(r.grossProfit)]);
      sec("Operating expenses", r.opex); rows.push(["", "Total operating expenses", money(r.totalOpex)]); rows.push(["", "NET PROFIT", money(r.netProfit)]); return sendCsv(ctx, `profit-and-loss-${from}-to-${to}`, ["Code", "Line", "Amount"], rows); }
    return send(200, r);
  }
  if (p === "/finance/reports/balance-sheet" && m === "GET") {
    const asOf = L.ymd(sp.get("asOf")) || td, r = await L.balanceSheet(L.dbp, asOf);
    if (csv) { const rows = []; const sec = (t, a) => { rows.push([t, "", ""]); a.forEach(x => rows.push([x.code, x.name, money(x.amount)])); };
      sec("Assets", r.assets); rows.push(["", "TOTAL ASSETS", money(r.totalAssets)]); sec("Liabilities", r.liabilities); rows.push(["", "TOTAL LIABILITIES", money(r.totalLiabilities)]); sec("Equity", r.equity); rows.push(["", "Profit to date", money(r.earnings)]); rows.push(["", "TOTAL EQUITY", money(r.totalEquity)]); return sendCsv(ctx, "balance-sheet-" + asOf, ["Code", "Line", "Amount"], rows); }
    return send(200, r);
  }
  if (p === "/finance/reports/cash-flow" && m === "GET") { const { from, to } = range(); return send(200, await L.cashFlow(L.dbp, from, to)); }
  if (p === "/finance/reports/ledger" && m === "GET") {
    const { from, to } = range(); if (!sp.get("account")) throw bad("Choose an account"); const r = await L.generalLedger(L.dbp, Number(sp.get("account")), from, to);
    if (csv) return sendCsv(ctx, `ledger-${r.account.code}`, ["Date", "Entry", "Source", "Description", "Debit", "Credit", "Balance"], [["", "", "", "Opening balance", "", "", money(r.opening)], ...r.lines.map(l => [l.jdate, O.jvNo(l.journal_id), l.source, l.line_memo || l.memo, money(l.debit_c), money(l.credit_c), money(l.balance)])]);
    return send(200, { ...r, lines: r.lines.map(l => ({ ...l, number: O.jvNo(l.journal_id) })) });
  }
  if (p === "/finance/reports/tax" && m === "GET") {
    const { from, to } = range(), r = await pone(`SELECT COALESCE(SUM(CASE WHEN a.system_key='sales_tax' THEN l.credit_c - l.debit_c END),0)::bigint AS output_tax, COALESCE(SUM(CASE WHEN a.system_key='input_tax' THEN l.debit_c - l.credit_c END),0)::bigint AS input_tax
      FROM fin_lines l JOIN fin_journals j ON j.id=l.journal_id JOIN fin_accounts a ON a.id=l.account_id WHERE j.jdate>=$1 AND j.jdate<=$2 AND a.system_key IN ('sales_tax','input_tax')`, [from, to]);
    const sales = await pone("SELECT COALESCE(SUM(subtotal_c-discount_c),0)::bigint AS taxable FROM fin_invoices WHERE status<>'void' AND status<>'draft' AND issue_date>=$1 AND issue_date<=$2", [from, to]);
    return send(200, { from, to, outputTax: r.output_tax, inputTax: r.input_tax, netPayable: r.output_tax - r.input_tax, taxableSales: sales.taxable });
  }
  if (p === "/finance/reports/deal-profit" && m === "GET") {
    const { from, to } = range(), rows = (await dealProfit(from, to)).map(r => ({ ...r, profit: r.revenue - r.costs, margin_pct: r.revenue ? (r.revenue - r.costs) / r.revenue * 100 : null }));
    if (csv) return sendCsv(ctx, "profit-by-deal", ["Deal", "Customer", "Division", "Revenue", "Costs", "Profit", "Margin %"], rows.map(r => [r.title, r.company || r.customer, r.division, money(r.revenue), money(r.costs), money(r.profit), r.margin_pct == null ? "" : r.margin_pct.toFixed(1)]));
    return send(200, { from, to, rows });
  }
  if ((mm = p.match(/^\/finance\/statement\/(\d+)$/)) && m === "GET") {
    const id = Number(mm[1]), c = await pone("SELECT id,name,company,email FROM customers WHERE id=$1", [id]); if (!c) throw new HttpError(404, "Customer not found");
    const invs = (await pq(`${INV_SELECT} WHERE i.customer_id=$1 AND i.status IN ('issued','part_paid','paid') ORDER BY i.issue_date, i.id`, [id])).map(r => decorateInv(r, td));
    const recs = await pq("SELECT * FROM fin_receipts WHERE customer_id=$1 AND voided_journal_id IS NULL ORDER BY rdate, id", [id]);
    const cns = await pq("SELECT * FROM fin_credit_notes WHERE customer_id=$1 AND status='issued' ORDER BY issue_date, id", [id]), cnr = await pq("SELECT f.*, n.id AS nid FROM fin_credit_refunds f JOIN fin_credit_notes n ON n.id=f.credit_note_id WHERE n.customer_id=$1 AND f.voided_journal_id IS NULL ORDER BY f.rdate, f.id", [id]);
    const events = [...invs.map(i => ({ date: i.issue_date, what: `Invoice ${i.number}`, debit: i.total_c, credit: 0 })), ...cns.map(n => ({ date: n.issue_date, what: `Credit note ${O.cnNo(n.id)}${n.reason ? " · " + n.reason : ""}`, debit: 0, credit: n.total_c })), ...cnr.map(f => ({ date: f.rdate, what: `Refund of ${O.cnNo(f.nid)}`, debit: f.amount_c, credit: 0 })), ...recs.map(r => ({ date: r.rdate, what: `${r.kind === "refund" ? "Refund" : "Payment"} ${O.rcNo(r.id)}${r.reference ? " · " + r.reference : ""}`, debit: r.kind === "refund" ? r.amount_c : 0, credit: r.kind === "refund" ? 0 : r.amount_c }))].sort((a, b) => a.date < b.date ? -1 : 1);
    let run = 0; events.forEach(e => { run += e.debit - e.credit; e.balance = run; });
    return send(200, { customer: c, events, balance: run, credit: await O.customerCredit(L.dbp, id) });
  }

  // ----- bank reconciliation -----
  if (p === "/finance/recon" && m === "GET") {
    const acc = await L.acct(L.dbp, Number(sp.get("account") || 0)); if (!["cash", "bank"].includes(acc.subtype)) throw bad("Choose a cash or bank account");
    const upTo = L.ymd(sp.get("upTo")) || td;
    const cleared = await pone("SELECT COALESCE(SUM(l.debit_c-l.credit_c),0)::bigint b FROM fin_lines l WHERE l.account_id=$1 AND l.recon_id IS NOT NULL", [acc.id]);
    const lines = await pq(`SELECT l.id,l.debit_c,l.credit_c,l.memo,j.jdate,j.id AS journal_id,j.memo AS jmemo,j.ref,j.source FROM fin_lines l JOIN fin_journals j ON j.id=l.journal_id WHERE l.account_id=$1 AND l.recon_id IS NULL AND j.jdate<=$2 ORDER BY j.jdate, l.id`, [acc.id, upTo]);
    const last = await pone("SELECT r.*, u.name AS user_name FROM fin_recons r LEFT JOIN users u ON u.id=r.completed_by WHERE r.account_id=$1 ORDER BY r.id DESC LIMIT 1", [acc.id]);
    const book = await pone("SELECT COALESCE(SUM(debit_c-credit_c),0)::bigint b FROM fin_lines WHERE account_id=$1", [acc.id]);
    return send(200, { account: acc, clearedBalance: cleared.b, bookBalance: book.b, lines: lines.map(l => ({ ...l, number: O.jvNo(l.journal_id) })), last });
  }
  if (p === "/finance/recon" && m === "POST") {
    write(); const b = await readJson(ctx.req), acc = await L.acct(L.dbp, Number(b.account_id)), ids = (b.line_ids || []).map(Number), sd = L.ymd(b.statement_date), target = L.toC(b.statement_balance);
    if (!sd) throw bad("Enter the statement date");
    const out = await L.tx(async db => {
      const cleared = (await db.one("SELECT COALESCE(SUM(debit_c-credit_c),0)::bigint b FROM fin_lines WHERE account_id=$1 AND recon_id IS NOT NULL", [acc.id])).b;
      const sel = ids.length ? await db.q("SELECT id, debit_c-credit_c AS net FROM fin_lines WHERE id = ANY($1::int[]) AND account_id=$2 AND recon_id IS NULL", [ids, acc.id]) : [];
      if (sel.length !== ids.length) throw bad("Some selected lines are no longer available. Reload and try again.");
      const total = cleared + sel.reduce((a, l) => a + l.net, 0);
      if (total !== target) throw bad(`Not balanced yet. The ticked items bring your books to ${money(total)} but the statement says ${money(target)} (difference ${money(target - total)}).`);
      const rc = await db.one("INSERT INTO fin_recons(account_id,statement_date,statement_balance_c,completed_by) VALUES($1,$2,$3,$4) RETURNING id", [acc.id, sd, target, user.id]);
      if (ids.length) await db.run("UPDATE fin_lines SET recon_id=$1 WHERE id = ANY($2::int[])", [rc.id, ids]); return rc.id;
    });
    await A(ctx, "recon.complete", "account", acc.id, `Reconciled ${acc.name} to ${sd} (${ids.length} items)`); return send(201, { id: out });
  }

  // ----- settings, backfill -----
  if (p === "/finance/settings" && m === "PUT") {
    write(); const b = await readJson(ctx.req);
    if ("lock_date" in b) { if (user.role !== "admin") throw new HttpError(403, "Only administrators can change the lock date"); const d = b.lock_date ? L.ymd(b.lock_date) : ""; if (b.lock_date && !d) throw bad("Enter a valid lock date"); await L.setSetting("lock_date", d || ""); await A(ctx, "settings.lock", "settings", null, d ? `Books locked up to ${d}` : "Lock date cleared"); }
    if ("approval_threshold" in b && user.role !== "admin") throw new HttpError(403, "Only administrators can change the approval limit");
    for (const k of ["tax_pct_default", "terms_days", "bank_details", "invoice_terms", "reminders_on", "reminder_days", "reminder_before", "approval_threshold"]) if (k in b) await L.setSetting(k, String(b[k] ?? "").slice(0, 2000));
    if (b.pay_map && typeof b.pay_map === "object") await L.setSetting("pay_map", JSON.stringify(b.pay_map));
    await A(ctx, "settings.update", "settings", null, "Finance settings updated"); return send(200, { ok: true });
  }
  if (p === "/finance/backfill" && m === "POST") {
    if (user.role !== "admin") throw new HttpError(403, "Administrators only"); const b = await readJson(ctx.req);
    const out = await L.tx(db => O.backfill(db, user, { invoices: b.invoices !== false, payments: b.payments !== false, costs: b.costs !== false, preview: !!b.preview }));
    if (!b.preview) await A(ctx, "backfill", "settings", null, `Brought CRM money into the books: ${out.invoices} invoices, ${out.payments} payments, ${out.costs} costs`); return send(200, out);
  }
  if ((await credit.route(ctx)) !== false) return;
  const ex = await extras.route(ctx); if (ex !== false) return;
  throw new HttpError(404, "Not found");
}

module.exports = { route, overview };
