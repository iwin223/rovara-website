// Credit notes to customers and credits from suppliers: /api/crm/finance/credit-notes*, /finance/supplier-credits*
const L = require("./ledger");
const O = require("./ops");
const extras = require("./extras");
const audit = require("../audit");
const mail = require("../mail");
const { isFin, q: pq, one: pone } = require("../db");
const { toCsv } = require("../exporter");

const money = c => (Number(c || 0) / 100).toFixed(2);

const CN_SELECT = `SELECT n.*, c.name AS customer_name, c.company AS customer_company, c.email AS customer_email,
  COALESCE((SELECT SUM(amount_c) FROM fin_credit_allocations a WHERE a.credit_note_id=n.id),0)::bigint AS applied_c,
  COALESCE((SELECT SUM(amount_c) FROM fin_credit_refunds f WHERE f.credit_note_id=n.id AND f.voided_journal_id IS NULL),0)::bigint AS refunded_c
  FROM fin_credit_notes n JOIN customers c ON c.id=n.customer_id`;
const SC_SELECT = `SELECT s.*, d.title AS deal_title,
  COALESCE((SELECT SUM(amount_c) FROM fin_supplier_credit_allocations a WHERE a.credit_id=s.id),0)::bigint AS applied_c,
  COALESCE((SELECT SUM(amount_c) FROM fin_supplier_refunds f WHERE f.credit_id=s.id AND f.voided_journal_id IS NULL),0)::bigint AS refunded_c
  FROM fin_supplier_credits s LEFT JOIN deals d ON d.id=s.deal_id`;
const decCn = r => ({ ...r, number: O.cnNo(r.id), invoice_number: r.invoice_id ? O.invNo(r.invoice_id) : null, balance_c: r.status === "issued" ? r.total_c - r.applied_c - r.refunded_c : 0 });
const decSc = r => ({ ...r, number: O.scNo(r.id), bill_number: r.bill_id ? O.billNo(r.bill_id) : null, balance_c: r.status === "issued" ? r.total_c - r.applied_c - r.refunded_c : 0 });

async function route(ctx) {
  const { p, m, user, url, send, readJson, bad, HttpError } = ctx, sp = url.searchParams;
  if (!/^\/finance\/(credit-notes|credit-allocations|credit-refunds|supplier-credits|supplier-credit-allocations|supplier-refunds)/.test(p)) return false;
  const write = () => { if (!isFin(user)) throw new HttpError(403, "Only administrators and accountants can change the books"); };
  const A = (action, entity, id, summary) => audit.write({ req: ctx.req, user, action: "finance." + action, entity, entityId: id, summary });
  const csv = sp.get("format") === "csv";
  let mm;

  // ================= customer credit notes =================
  if (p === "/finance/credit-notes" && m === "GET") {
    const where = [], args = [];
    if (sp.get("status")) { args.push(sp.get("status")); where.push(`n.status=$${args.length}`); }
    if (sp.get("customer")) { args.push(Number(sp.get("customer")) || 0); where.push(`n.customer_id=$${args.length}`); }
    if (sp.get("invoice")) { args.push(Number(sp.get("invoice")) || 0); where.push(`n.invoice_id=$${args.length}`); }
    if (sp.get("q")) { args.push(`%${sp.get("q")}%`); where.push(`(c.name ILIKE $${args.length} OR c.company ILIKE $${args.length} OR n.reason ILIKE $${args.length} OR ('CN-' || lpad(n.id::text,4,'0')) ILIKE $${args.length})`); }
    const rows = (await pq(`${CN_SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY n.id DESC LIMIT 1000`, args)).map(decCn);
    if (csv) { ctx.res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="credit-notes-${L.today()}.csv"` }); return ctx.res.end(toCsv(["Credit note", "Customer", "Invoice", "Date", "Status", "Reason", "Total", "Applied", "Refunded", "Balance"], rows.map(r => [r.number, r.customer_company || r.customer_name, r.invoice_number, String(r.issue_date).slice(0, 10), r.status, r.reason, money(r.total_c), money(r.applied_c), money(r.refunded_c), money(r.balance_c)]))); }
    return send(200, rows);
  }
  if ((mm = p.match(/^\/finance\/credit-notes\/(\d+)$/)) && m === "GET") {
    const id = Number(mm[1]), r = await pone(`${CN_SELECT} WHERE n.id=$1`, [id]); if (!r) throw new HttpError(404, "Credit note not found");
    const items = await pq("SELECT * FROM fin_credit_note_items WHERE credit_note_id=$1 ORDER BY position", [id]);
    const allocs = await pq("SELECT a.*, i.issue_date AS inv_date FROM fin_credit_allocations a JOIN fin_invoices i ON i.id=a.invoice_id WHERE a.credit_note_id=$1 ORDER BY a.id", [id]);
    const refunds = await pq("SELECT f.*, ba.name AS bank_name FROM fin_credit_refunds f LEFT JOIN fin_accounts ba ON ba.id=f.bank_account_id WHERE f.credit_note_id=$1 ORDER BY f.id", [id]);
    const inv = r.invoice_id ? await pone("SELECT id,total_c,issue_date FROM fin_invoices WHERE id=$1", [r.invoice_id]) : null;
    return send(200, { ...decCn(r), items, allocations: allocs.map(a => ({ ...a, invoice_number: O.invNo(a.invoice_id) })), refunds, invoice: inv, link: `${mail.BASE()}/cn/${r.token}` });
  }
  if (p === "/finance/credit-notes" && m === "POST") {
    write(); const b = await readJson(ctx.req), id = await L.tx(db => O.createCreditNote(db, b, user));
    await A("credit_note.create", "credit_note", id, `${O.cnNo(id)} created`);
    if (b.issue) {
      const row = await pone("SELECT total_c FROM fin_credit_notes WHERE id=$1", [id]), ap = await extras.gate(ctx, "credit_note", row.total_c, { id }, `Credit note ${O.cnNo(id)}`);
      if (ap) return send(202, { pending: true, approval_id: ap, id });
      try { await L.tx(db => O.issueCreditNote(db, id, user)); } catch (e) { await pq("DELETE FROM fin_credit_notes WHERE id=$1 AND status='draft'", [id]); throw e; }   // don't leave a stray draft behind
      await A("credit_note.issue", "credit_note", id, `${O.cnNo(id)} issued and posted`);
    }
    return send(201, { id });
  }
  if ((mm = p.match(/^\/finance\/credit-notes\/(\d+)$/)) && m === "PUT") { write(); const id = Number(mm[1]), b = await readJson(ctx.req); await L.tx(db => O.updateCreditNote(db, id, b)); await A("credit_note.edit", "credit_note", id, `${O.cnNo(id)} edited`); return send(200, { ok: true }); }
  if ((mm = p.match(/^\/finance\/credit-notes\/(\d+)\/issue$/)) && m === "POST") {
    write(); const id = Number(mm[1]), row = await pone("SELECT total_c FROM fin_credit_notes WHERE id=$1", [id]); if (!row) throw new HttpError(404, "Credit note not found");
    const ap = await extras.gate(ctx, "credit_note", row.total_c, { id }, `Credit note ${O.cnNo(id)}`); if (ap) return send(202, { pending: true, approval_id: ap });
    await L.tx(db => O.issueCreditNote(db, id, user)); await A("credit_note.issue", "credit_note", id, `${O.cnNo(id)} issued and posted`); return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/finance\/credit-notes\/(\d+)\/void$/)) && m === "POST") { write(); const id = Number(mm[1]); await L.tx(db => O.voidCreditNote(db, id, user)); await A("credit_note.void", "credit_note", id, `${O.cnNo(id)} voided`); return send(200, { ok: true }); }
  if ((mm = p.match(/^\/finance\/credit-notes\/(\d+)\/apply$/)) && m === "POST") {
    write(); const id = Number(mm[1]), b = await readJson(ctx.req); const aid = await L.tx(db => O.applyCredit(db, id, Number(b.invoice_id), L.toC(b.amount), user));
    await A("credit_note.apply", "credit_note", id, `${O.cnNo(id)} applied to ${O.invNo(Number(b.invoice_id))}: $${Number(b.amount).toFixed(2)}`); return send(201, { id: aid });
  }
  if ((mm = p.match(/^\/finance\/credit-allocations\/(\d+)\/remove$/)) && m === "POST") { write(); const id = Number(mm[1]); await L.tx(db => O.removeCreditAllocation(db, id)); await A("credit_note.unapply", "allocation", id, `Removed credit allocation #${id}`); return send(200, { ok: true }); }
  if ((mm = p.match(/^\/finance\/credit-notes\/(\d+)\/refund$/)) && m === "POST") {
    write(); const id = Number(mm[1]), b = await readJson(ctx.req), ap = await extras.gate(ctx, "credit_refund", L.toC(b.amount), { ...b, credit_note_id: id }, `Refund of ${O.cnNo(id)} to customer`); if (ap) return send(202, { pending: true, approval_id: ap });
    const rid = await L.tx(db => O.refundCreditNote(db, id, b, user)); await A("credit_note.refund", "credit_note", id, `${O.cnNo(id)} refunded $${Number(b.amount).toFixed(2)}`); return send(201, { id: rid });
  }
  if ((mm = p.match(/^\/finance\/credit-refunds\/(\d+)\/void$/)) && m === "POST") { write(); const id = Number(mm[1]); await L.tx(db => O.voidCreditRefund(db, id, user)); await A("credit_note.refund_void", "credit_refund", id, `Credit refund #${id} voided`); return send(200, { ok: true }); }
  if ((mm = p.match(/^\/finance\/credit-notes\/(\d+)\/send$/)) && m === "POST") {
    write(); const id = Number(mm[1]), r = await pone(`${CN_SELECT} WHERE n.id=$1`, [id]); if (!r) throw new HttpError(404, "Credit note not found"); if (r.status !== "issued") throw bad("Issue the credit note before sending it");
    const b = await readJson(ctx.req), link = `${mail.BASE()}/cn/${r.token}`;
    if (b.method !== "manual") {
      if (!r.customer_email) throw bad("This customer has no email address. Add one, or choose “Mark as sent” and share the link yourself.");
      const ok = await mail.send({ to: r.customer_email, reply_to: user.email, subject: `Credit note ${O.cnNo(id)} from ${process.env.COMPANY_NAME || "ROVARA International Ltd"}`,
        html: mail.layout(`Credit note ${O.cnNo(id)}`, `<p>Hello ${mail.esc(r.customer_name)},</p><p>We have issued a credit note for <b>$${money(r.total_c)}</b>${r.invoice_id ? " against invoice <b>" + O.invNo(r.invoice_id) + "</b>" : ""}${r.reason ? " (" + mail.esc(r.reason) + ")" : ""}. You can view and print it using the link below.</p>`, link).replace("Open in ERP", "View credit note"), text: `Credit note ${O.cnNo(id)} ($${money(r.total_c)}): ${link}` });
      if (!ok) throw new HttpError(502, "Email could not be sent. Use “Mark as sent” and share the link instead.");
    }
    await pq("UPDATE fin_credit_notes SET sent_at=now() WHERE id=$1", [id]); await A("credit_note.send", "credit_note", id, `${O.cnNo(id)} ${b.method === "manual" ? "marked as sent" : "emailed to " + r.customer_email}`); return send(200, { ok: true, link });
  }

  // ================= supplier credits =================
  if (p === "/finance/supplier-credits" && m === "GET") {
    const where = [], args = [];
    if (sp.get("status")) { args.push(sp.get("status")); where.push(`s.status=$${args.length}`); }
    if (sp.get("q")) { args.push(`%${sp.get("q")}%`); where.push(`(s.vendor_name ILIKE $${args.length} OR s.reference ILIKE $${args.length} OR s.reason ILIKE $${args.length})`); }
    const rows = (await pq(`${SC_SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY s.id DESC LIMIT 1000`, args)).map(decSc);
    if (csv) { ctx.res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="supplier-credits-${L.today()}.csv"` }); return ctx.res.end(toCsv(["Credit", "Supplier", "Bill", "Date", "Status", "Reason", "Total", "Applied", "Refunded", "Balance"], rows.map(r => [r.number, r.vendor_name, r.bill_number, String(r.credit_date).slice(0, 10), r.status, r.reason, money(r.total_c), money(r.applied_c), money(r.refunded_c), money(r.balance_c)]))); }
    return send(200, rows);
  }
  if ((mm = p.match(/^\/finance\/supplier-credits\/(\d+)$/)) && m === "GET") {
    const id = Number(mm[1]), r = await pone(`${SC_SELECT} WHERE s.id=$1`, [id]); if (!r) throw new HttpError(404, "Supplier credit not found");
    const lines = await pq("SELECT l.*, a.code, a.name AS account_name FROM fin_supplier_credit_lines l JOIN fin_accounts a ON a.id=l.account_id WHERE l.credit_id=$1 ORDER BY l.id", [id]);
    const allocs = await pq("SELECT * FROM fin_supplier_credit_allocations WHERE credit_id=$1 ORDER BY id", [id]);
    const refunds = await pq("SELECT f.*, ba.name AS bank_name FROM fin_supplier_refunds f LEFT JOIN fin_accounts ba ON ba.id=f.bank_account_id WHERE f.credit_id=$1 ORDER BY f.id", [id]);
    return send(200, { ...decSc(r), lines, allocations: allocs.map(a => ({ ...a, bill_number: O.billNo(a.bill_id) })), refunds });
  }
  if (p === "/finance/supplier-credits" && m === "POST") {
    write(); const b = await readJson(ctx.req), amt = (b.lines || []).reduce((a, l) => a + L.toC(l.amount), 0) + L.toC(b.tax);
    const ap = await extras.gate(ctx, "supplier_credit", amt, b, `Supplier credit${b.vendor_name ? " from " + b.vendor_name : ""}`); if (ap) return send(202, { pending: true, approval_id: ap });
    const id = await L.tx(db => O.createSupplierCredit(db, b, user)); await A("supplier_credit.create", "supplier_credit", id, `${O.scNo(id)} recorded`); return send(201, { id });
  }
  if ((mm = p.match(/^\/finance\/supplier-credits\/(\d+)\/apply$/)) && m === "POST") {
    write(); const id = Number(mm[1]), b = await readJson(ctx.req); const aid = await L.tx(db => O.applySupplierCredit(db, id, Number(b.bill_id), L.toC(b.amount), user));
    await A("supplier_credit.apply", "supplier_credit", id, `${O.scNo(id)} applied to ${O.billNo(Number(b.bill_id))}: $${Number(b.amount).toFixed(2)}`); return send(201, { id: aid });
  }
  if ((mm = p.match(/^\/finance\/supplier-credit-allocations\/(\d+)\/remove$/)) && m === "POST") { write(); const id = Number(mm[1]); await L.tx(db => O.removeSupplierAllocation(db, id)); await A("supplier_credit.unapply", "allocation", id, `Removed supplier credit allocation #${id}`); return send(200, { ok: true }); }
  if ((mm = p.match(/^\/finance\/supplier-credits\/(\d+)\/refund$/)) && m === "POST") {
    write(); const id = Number(mm[1]), b = await readJson(ctx.req), rid = await L.tx(db => O.supplierCreditRefund(db, id, b, user)); await A("supplier_credit.refund", "supplier_credit", id, `${O.scNo(id)}: refund received $${Number(b.amount).toFixed(2)}`); return send(201, { id: rid });
  }
  if ((mm = p.match(/^\/finance\/supplier-refunds\/(\d+)\/void$/)) && m === "POST") { write(); const id = Number(mm[1]); await L.tx(db => O.voidSupplierRefund(db, id, user)); await A("supplier_credit.refund_void", "supplier_refund", id, `Supplier refund #${id} voided`); return send(200, { ok: true }); }
  if ((mm = p.match(/^\/finance\/supplier-credits\/(\d+)\/void$/)) && m === "POST") { write(); const id = Number(mm[1]); await L.tx(db => O.voidSupplierCredit(db, id, user)); await A("supplier_credit.void", "supplier_credit", id, `${O.scNo(id)} voided`); return send(200, { ok: true }); }
  return false;
}

module.exports = { route };
