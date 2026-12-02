// Business operations that move money through the books: invoices, customer receipts and allocations,
// supplier bills and payments, direct spending, and the hooks that keep the CRM (payments, deal costs) and the ledger in step.
// Every function runs inside a transaction supplied by the caller (see ledger.tx) so a failure leaves nothing half-posted.
const crypto = require("crypto");
const L = require("./ledger");
const { toC, fromC, ymd, today, post, reverse, acct, bad, HttpError } = L;

const pad = (n, w = 4) => String(n).padStart(w, "0");
const invNo = id => "INV-" + pad(id), billNo = id => "BILL-" + pad(id), jvNo = id => "JV-" + pad(id), rcNo = id => "RC-" + pad(id);
const addDays = (d, n) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const COGS_KEYS = new Set(Object.keys(L.KEY_TO_COST_CAT));

// ---------------- invoices ----------------
function calcInvoice(items, h) {
  const lines = items.map(i => ({ description: String(i.description || "").trim().slice(0, 300), qty: Number(i.qty) > 0 ? Number(i.qty) : 1, unit_price_c: i.unit_price_c ?? toC(i.unit_price) })).filter(i => i.description);
  if (!lines.length) throw bad("Add at least one line item with a description");
  const subtotal = lines.reduce((a, i) => a + Math.round(i.qty * i.unit_price_c), 0);
  const discount = Math.min(h.discount_c ?? toC(h.discount), subtotal), shipping = Math.max(0, h.shipping_c ?? toC(h.shipping)), pct = Math.max(0, Number(h.tax_pct) || 0);
  const tax = Math.round((subtotal - discount) * pct / 100);
  return { lines, subtotal, discount, shipping, pct, tax, total: subtotal - discount + shipping + tax };
}

async function writeInvoiceItems(db, id, lines) {
  await db.run("DELETE FROM fin_invoice_items WHERE invoice_id=$1", [id]);
  let p = 0; for (const l of lines) await db.run("INSERT INTO fin_invoice_items(invoice_id,position,description,qty,unit_price_c) VALUES($1,$2,$3,$4,$5)", [id, ++p, l.description, l.qty, l.unit_price_c]);
}

async function createInvoice(db, b, user, { isDemo = false } = {}) {
  let deal = null, quote = null, items = b.items, h = b;
  if (b.quote_id) {
    quote = await db.one("SELECT * FROM quotes WHERE id=$1", [Number(b.quote_id)]); if (!quote) throw bad("Quotation not found");
    deal = await db.one("SELECT * FROM deals WHERE id=$1", [quote.deal_id]);
    if (!items) items = (await db.q("SELECT description,qty,unit_price FROM quote_items WHERE quote_id=$1 ORDER BY position", [quote.id]));
    h = { discount: quote.discount, shipping: quote.shipping, tax_pct: quote.tax_pct, ...b };
  } else if (b.deal_id) deal = await db.one("SELECT * FROM deals WHERE id=$1", [Number(b.deal_id)]);
  const customerId = Number(b.customer_id) || deal?.customer_id; if (!customerId) throw bad("Choose a customer");
  if (!await db.one("SELECT 1 AS x FROM customers WHERE id=$1", [customerId])) throw bad("Customer not found");
  const t = calcInvoice(items || [], h), settings = await L.getSettings(db);
  const issue = ymd(b.issue_date) || today(), due = ymd(b.due_date) || addDays(issue, Number(settings.terms_days) || 14);
  const division = ["Motors", "Homes", "Technology", "Trading"].includes(b.division) ? b.division : (deal?.division || "Trading");
  const inv = await db.one(`INSERT INTO fin_invoices(deal_id,customer_id,quote_id,issue_date,due_date,division,subtotal_c,discount_c,shipping_c,tax_pct,tax_c,total_c,notes,terms,token,created_by,is_demo)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
    [deal?.id || null, customerId, quote?.id || null, issue, due, division, t.subtotal, t.discount, t.shipping, t.pct, t.tax, t.total, b.notes || null, b.terms ?? settings.invoice_terms, crypto.randomBytes(24).toString("hex"), user?.id || null, isDemo]);
  await writeInvoiceItems(db, inv.id, t.lines);
  return inv.id;
}

async function updateInvoice(db, id, b) {
  const inv = await db.one("SELECT * FROM fin_invoices WHERE id=$1", [id]); if (!inv) throw new HttpError(404, "Invoice not found");
  if (inv.status !== "draft") throw new HttpError(409, "Only draft invoices can be edited. Void it and create a new one to correct an issued invoice.");
  const t = calcInvoice(b.items || [], b), issue = ymd(b.issue_date) || inv.issue_date, due = ymd(b.due_date) || inv.due_date;
  const division = ["Motors", "Homes", "Technology", "Trading"].includes(b.division) ? b.division : inv.division;
  await db.run(`UPDATE fin_invoices SET issue_date=$1,due_date=$2,division=$3,subtotal_c=$4,discount_c=$5,shipping_c=$6,tax_pct=$7,tax_c=$8,total_c=$9,notes=$10,terms=$11 WHERE id=$12`,
    [issue, due, division, t.subtotal, t.discount, t.shipping, t.pct, t.tax, t.total, b.notes || null, b.terms ?? inv.terms, id]);
  await writeInvoiceItems(db, id, t.lines);
}

async function invoiceBalance(db, id) {
  const r = await db.one("SELECT i.total_c, COALESCE((SELECT applied FROM fin_inv_applied v WHERE v.invoice_id=i.id),0)::bigint AS paid FROM fin_invoices i WHERE i.id=$1", [id]);
  return { total: r.total_c, paid: r.paid, balance: r.total_c - r.paid };
}
async function refreshInvoiceStatus(db, id) {
  const inv = await db.one("SELECT status FROM fin_invoices WHERE id=$1", [id]); if (!inv || inv.status === "draft" || inv.status === "void") return;
  const b = await invoiceBalance(db, id); const st = b.paid >= b.total && b.total > 0 ? "paid" : b.paid > 0 ? "part_paid" : "issued";
  await db.run("UPDATE fin_invoices SET status=$1 WHERE id=$2", [st, id]);
}

async function issueInvoice(db, id, user, { date, isDemo = false } = {}) {
  const inv = await db.one("SELECT * FROM fin_invoices WHERE id=$1", [id]); if (!inv) throw new HttpError(404, "Invoice not found");
  if (inv.status !== "draft") throw new HttpError(409, "This invoice has already been issued");
  if (inv.total_c <= 0) throw bad("An invoice needs a total greater than zero");
  const issue = ymd(date) || inv.issue_date, net = inv.subtotal_c - inv.discount_c;
  const lines = [{ account: "ar", debit_c: inv.total_c, memo: invNo(id), contact_id: inv.customer_id, deal_id: inv.deal_id }, { account: "rev_" + inv.division, credit_c: net, memo: invNo(id), deal_id: inv.deal_id }];
  if (inv.shipping_c) lines.push({ account: "rev_shipping", credit_c: inv.shipping_c, memo: "Shipping & handling", deal_id: inv.deal_id });
  if (inv.tax_c) lines.push({ account: "sales_tax", credit_c: inv.tax_c, memo: `Tax ${inv.tax_pct}%` });
  const jid = await post(db, { date: issue, memo: `Invoice ${invNo(id)}`, ref: invNo(id), source: "invoice", sourceId: id, userId: user?.id, lines, isDemo, allowLocked: false });
  await db.run("UPDATE fin_invoices SET status='issued', journal_id=$1, issue_date=$2 WHERE id=$3", [jid, issue, id]);
  if (inv.deal_id) await applyDealCredit(db, inv.deal_id, id, user);   // use any deposits already received for this deal
  return jid;
}

async function voidInvoice(db, id, user, { date } = {}) {
  const inv = await db.one("SELECT * FROM fin_invoices WHERE id=$1", [id]); if (!inv) throw new HttpError(404, "Invoice not found");
  if (inv.status === "void") throw bad("Already void");
  if (inv.status === "draft") { await db.run("UPDATE fin_invoices SET status='void' WHERE id=$1", [id]); return; }
  for (const a of await db.q("SELECT * FROM fin_allocations WHERE invoice_id=$1", [id])) await unallocate(db, a.id, user, { date });
  const rj = await reverse(db, inv.journal_id, { date: date || today(), memo: `Void ${invNo(id)}`, userId: user?.id });
  await db.run("UPDATE fin_invoices SET status='void', voided_journal_id=$1 WHERE id=$2", [rj, id]);
}

// ---------------- receipts & allocations ----------------
async function receiptUnapplied(db, receiptId) {
  const r = await db.one("SELECT amount_c FROM fin_receipts WHERE id=$1", [receiptId]);
  const a = await db.one("SELECT COALESCE(SUM(amount_c),0)::bigint s FROM fin_allocations WHERE receipt_id=$1", [receiptId]);
  return r.amount_c - a.s;
}
async function customerCredit(db, customerId) {
  const r = await db.one(`SELECT
    COALESCE((SELECT SUM(CASE WHEN kind='refund' THEN -amount_c ELSE amount_c END) FROM fin_receipts WHERE customer_id=$1 AND voided_journal_id IS NULL),0)::bigint AS net,
    COALESCE((SELECT SUM(a.amount_c) FROM fin_allocations a JOIN fin_receipts r ON r.id=a.receipt_id WHERE r.customer_id=$1 AND r.voided_journal_id IS NULL),0)::bigint AS applied`, [customerId]);
  return r.net - r.applied;
}

async function recordReceipt(db, b, user, { skipCrm = false, isDemo = false } = {}) {
  const amount = b.amount_c ?? toC(b.amount); if (!(amount > 0)) throw bad("Enter an amount greater than zero");
  let deal = null; if (b.deal_id) deal = await db.one("SELECT * FROM deals WHERE id=$1", [Number(b.deal_id)]);
  const customerId = Number(b.customer_id) || deal?.customer_id; if (!customerId) throw bad("Choose a customer for this receipt");
  const kind = b.kind === "refund" ? "refund" : "payment", date = ymd(b.date) || today(), method = b.method || "Bank transfer";
  const bank = b.bank_account_id ? await acct(db, Number(b.bank_account_id)) : await L.payAccountFor(db, method);
  if (!["cash", "bank"].includes(bank.subtype)) throw bad("Choose a cash or bank account to receive the money");
  if (kind === "refund" && amount > await customerCredit(db, customerId)) throw bad("This refund is more than the customer's unapplied credit. Void the invoice payment it relates to first.");
  const rid = (await db.one(`INSERT INTO fin_receipts(customer_id,deal_id,kind,amount_c,method,reference,rdate,memo,bank_account_id,crm_payment_id,created_by,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [customerId, deal?.id || null, kind, amount, method, b.reference || null, date, b.memo || null, bank.id, b.crm_payment_id || null, user?.id || null, isDemo])).id;
  const lines = kind === "payment"
    ? [{ account: bank.id, debit_c: amount, memo: rcNo(rid), contact_id: customerId, deal_id: deal?.id }, { account: "deposits", credit_c: amount, memo: rcNo(rid), contact_id: customerId, deal_id: deal?.id }]
    : [{ account: "deposits", debit_c: amount, memo: "Refund " + rcNo(rid), contact_id: customerId, deal_id: deal?.id }, { account: bank.id, credit_c: amount, memo: "Refund " + rcNo(rid), contact_id: customerId, deal_id: deal?.id }];
  const jid = await post(db, { date, memo: `${kind === "refund" ? "Refund to" : "Receipt from"} customer ${rcNo(rid)}${b.reference ? " · " + b.reference : ""}`, ref: b.reference || rcNo(rid), source: kind === "refund" ? "refund" : "receipt", sourceId: rid, userId: user?.id, lines, isDemo });
  await db.run("UPDATE fin_receipts SET journal_id=$1 WHERE id=$2", [jid, rid]);
  if (deal && !skipCrm && !b.crm_payment_id) {
    const pid = (await db.one("INSERT INTO payments(deal_id,kind,amount,method,reference,paid_on,note,created_by,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id", [deal.id, kind, fromC(amount), method, b.reference || null, date, b.memo || null, user?.id || null, isDemo])).id;
    await db.run("UPDATE fin_receipts SET crm_payment_id=$1 WHERE id=$2", [pid, rid]);
    await db.run("INSERT INTO activities(deal_id,customer_id,user_id,type,text) VALUES($1,$2,$3,'payment',$4)", [deal.id, customerId, user?.id || null, `${kind === "refund" ? "Refund" : "Payment"} of $${fromC(amount).toFixed(2)} via ${method} (recorded in Finance)`]);
  }
  if (kind === "payment") {
    if (Array.isArray(b.allocations) && b.allocations.length) { for (const a of b.allocations) if (toC(a.amount) > 0 || a.amount_c > 0) await allocate(db, rid, Number(a.invoice_id), a.amount_c ?? toC(a.amount), user, { isDemo }); }
    else if (deal && b.autoApply !== false) await applyReceiptToDeal(db, rid, deal.id, user, { isDemo });
  }
  return rid;
}

async function allocate(db, receiptId, invoiceId, amount, user, { date, isDemo = false } = {}) {
  const r = await db.one("SELECT * FROM fin_receipts WHERE id=$1", [receiptId]), inv = await db.one("SELECT * FROM fin_invoices WHERE id=$1", [invoiceId]);
  if (!r || r.voided_journal_id || r.kind !== "payment") throw bad("That receipt cannot be applied");
  if (!inv || !["issued", "part_paid"].includes(inv.status)) throw bad(`${inv ? invNo(inv.id) : "Invoice"} is not open for payment`);
  if (r.customer_id !== inv.customer_id) throw bad("The receipt and the invoice belong to different customers");
  const free = await receiptUnapplied(db, receiptId), bal = (await invoiceBalance(db, invoiceId)).balance;
  if (amount > free) throw bad(`Only ${fromC(free).toFixed(2)} of this receipt is still unapplied`);
  if (amount > bal) throw bad(`${invNo(invoiceId)} only has ${fromC(bal).toFixed(2)} outstanding`);
  const d = date || (r.rdate > inv.issue_date ? r.rdate : inv.issue_date);
  const jid = await post(db, { date: d, memo: `Apply ${rcNo(receiptId)} to ${invNo(invoiceId)}`, ref: invNo(invoiceId), source: "allocation", sourceId: receiptId, userId: user?.id, isDemo,
    lines: [{ account: "deposits", debit_c: amount, contact_id: r.customer_id, deal_id: inv.deal_id }, { account: "ar", credit_c: amount, contact_id: r.customer_id, deal_id: inv.deal_id }] });
  const aid = (await db.one("INSERT INTO fin_allocations(receipt_id,invoice_id,amount_c,journal_id) VALUES($1,$2,$3,$4) RETURNING id", [receiptId, invoiceId, amount, jid])).id;
  await refreshInvoiceStatus(db, invoiceId);
  return aid;
}
async function unallocate(db, allocId, user, { date } = {}) {
  const a = await db.one("SELECT * FROM fin_allocations WHERE id=$1", [allocId]); if (!a) throw new HttpError(404, "Allocation not found");
  await reverse(db, a.journal_id, { date: date || today(), memo: `Unapply ${rcNo(a.receipt_id)} from ${invNo(a.invoice_id)}`, userId: user?.id });
  await db.run("DELETE FROM fin_allocations WHERE id=$1", [allocId]); await refreshInvoiceStatus(db, a.invoice_id);
}
// apply what a customer has paid on a deal to that deal's open invoices (oldest first)
async function applyReceiptToDeal(db, receiptId, dealId, user, { isDemo = false } = {}) {
  let free = await receiptUnapplied(db, receiptId); if (free <= 0) return;
  for (const inv of await db.q("SELECT id FROM fin_invoices WHERE deal_id=$1 AND status IN ('issued','part_paid') ORDER BY issue_date, id", [dealId])) {
    const bal = (await invoiceBalance(db, inv.id)).balance, amt = Math.min(free, bal); if (amt <= 0) continue;
    await allocate(db, receiptId, inv.id, amt, user, { isDemo }); free -= amt; if (free <= 0) break;
  }
}
async function applyDealCredit(db, dealId, invoiceId, user) {
  for (const r of await db.q("SELECT id FROM fin_receipts WHERE deal_id=$1 AND kind='payment' AND voided_journal_id IS NULL ORDER BY rdate, id", [dealId])) {
    const free = await receiptUnapplied(db, r.id), bal = (await invoiceBalance(db, invoiceId)).balance, amt = Math.min(free, bal);
    if (amt > 0) await allocate(db, r.id, invoiceId, amt, user);
    if (bal - amt <= 0) break;
  }
}
async function voidReceipt(db, id, user, { skipCrm = false } = {}) {
  const r = await db.one("SELECT * FROM fin_receipts WHERE id=$1", [id]); if (!r) throw new HttpError(404, "Receipt not found");
  if (r.voided_journal_id) throw bad("Already void");
  for (const a of await db.q("SELECT id FROM fin_allocations WHERE receipt_id=$1", [id])) await unallocate(db, a.id, user);
  const rj = await reverse(db, r.journal_id, { date: today(), memo: `Void ${rcNo(id)}`, userId: user?.id });
  await db.run("UPDATE fin_receipts SET voided_journal_id=$1 WHERE id=$2", [rj, id]);
  if (r.crm_payment_id && !skipCrm) await db.run("DELETE FROM payments WHERE id=$1", [r.crm_payment_id]);
}

// ---------------- supplier bills, payments, direct spending ----------------
async function costLine(db, acc, amount, dealId, memo, userId, date) {
  // a direct cost tagged to a deal also lands in the CRM deal costs (so margin stays right)
  if (!dealId || !COGS_KEYS.has(acc.system_key)) return null;
  const r = await db.one("INSERT INTO deal_costs(deal_id,category,description,amount,incurred_on,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id", [dealId, L.KEY_TO_COST_CAT[acc.system_key], memo || null, fromC(amount), date, userId || null]);
  return r.id;
}

async function createBill(db, b, user, { isDemo = false, crmCostId = null, skipCrmCost = false } = {}) {
  const date = ymd(b.bill_date) || today(), items = [];
  for (const l of b.lines || []) {
    const amount = l.amount_c ?? toC(l.amount); if (!(amount > 0)) continue;
    const a = await acct(db, l.account_id ? Number(l.account_id) : l.account); if (a.type !== "expense" && a.type !== "asset" && a.system_key !== "grni") throw bad(`${a.code} ${a.name} can't be used on a bill. Choose an expense or asset account.`);
    items.push({ a, amount, description: l.description || null });
  }
  if (!items.length) throw bad("Add at least one line with an amount");
  const tax = b.tax_c ?? toC(b.tax), total = items.reduce((s, i) => s + i.amount, 0) + tax;
  let vendorName = String(b.vendor_name || "").trim() || null;
  if (b.vendor_id) { const v = await db.one("SELECT name,company FROM customers WHERE id=$1", [Number(b.vendor_id)]); if (!v) throw bad("Supplier not found"); vendorName = vendorName || v.company || v.name; }
  const dealId = b.deal_id ? Number(b.deal_id) : null;
  if (dealId && !await db.one("SELECT 1 AS x FROM deals WHERE id=$1", [dealId])) throw bad("Deal not found");
  const due = ymd(b.due_date) || addDays(date, Number((await L.getSettings(db)).terms_days) || 14);
  const bill = await db.one(`INSERT INTO fin_bills(vendor_id,vendor_name,deal_id,reference,bill_date,due_date,tax_c,total_c,notes,crm_cost_id,created_by,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [b.vendor_id || null, vendorName, dealId, b.reference || null, date, due, tax, total, b.notes || null, crmCostId, user?.id || null, isDemo]);
  const lines = [];
  for (const it of items) {
    let cid = null; if (crmCostId && COGS_KEYS.has(it.a.system_key)) cid = crmCostId; else if (!skipCrmCost) cid = await costLine(db, it.a, it.amount, dealId, it.description || b.reference || vendorName, user?.id, date);
    await db.run("INSERT INTO fin_bill_lines(bill_id,account_id,description,amount_c) VALUES($1,$2,$3,$4)", [bill.id, it.a.id, it.description, it.amount]);
    lines.push({ account: it.a.id, debit_c: it.amount, memo: it.description || billNo(bill.id), deal_id: dealId, crm_cost_id: cid });
  }
  if (tax) lines.push({ account: "input_tax", debit_c: tax, memo: "Input tax" });
  lines.push({ account: "ap", credit_c: total, memo: `${billNo(bill.id)}${vendorName ? " · " + vendorName : ""}`, contact_id: b.vendor_id || null, deal_id: dealId });
  const jid = await post(db, { date, memo: `Bill ${billNo(bill.id)}${vendorName ? " from " + vendorName : ""}`, ref: b.reference || billNo(bill.id), source: "bill", sourceId: bill.id, userId: user?.id, lines, isDemo });
  // carry the CRM cost link onto the posted lines
  const posted = await db.q("SELECT id,account_id FROM fin_lines WHERE journal_id=$1 ORDER BY id", [jid]);
  for (let i = 0; i < lines.length; i++) if (lines[i].crm_cost_id) await db.run("UPDATE fin_lines SET crm_cost_id=$1 WHERE id=$2", [lines[i].crm_cost_id, posted[i].id]);
  await db.run("UPDATE fin_bills SET journal_id=$1 WHERE id=$2", [jid, bill.id]);
  return bill.id;
}
async function billPaid(db, id) { return (await db.one("SELECT COALESCE(SUM(amount_c),0)::bigint s FROM fin_bill_payments WHERE bill_id=$1 AND voided_journal_id IS NULL", [id])).s; }
async function billSettled(db, id) { return (await db.one("SELECT COALESCE((SELECT settled FROM fin_bill_settled WHERE bill_id=$1),0)::bigint s", [id])).s; }
async function refreshBillStatus(db, id) {
  const b = await db.one("SELECT status,total_c FROM fin_bills WHERE id=$1", [id]); if (!b || b.status === "void") return;
  const p = await billSettled(db, id); await db.run("UPDATE fin_bills SET status=$1 WHERE id=$2", [p >= b.total_c ? "paid" : p > 0 ? "part_paid" : "open", id]);
}
async function payBill(db, id, b, user, { isDemo = false } = {}) {
  const bill = await db.one("SELECT * FROM fin_bills WHERE id=$1", [id]); if (!bill) throw new HttpError(404, "Bill not found");
  if (bill.status === "void") throw bad("This bill is void");
  const amount = b.amount_c ?? toC(b.amount); if (!(amount > 0)) throw bad("Enter an amount greater than zero");
  const bal = bill.total_c - await billSettled(db, id); if (amount > bal) throw bad(`Only ${fromC(bal).toFixed(2)} is still owed on ${billNo(id)}`);
  const method = b.method || "Bank transfer", bank = b.bank_account_id ? await acct(db, Number(b.bank_account_id)) : await L.payAccountFor(db, method);
  if (!["cash", "bank"].includes(bank.subtype)) throw bad("Choose a cash or bank account to pay from");
  const date = ymd(b.date) || today();
  const pid = (await db.one("INSERT INTO fin_bill_payments(bill_id,pdate,amount_c,method,reference,bank_account_id,created_by,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", [id, date, amount, method, b.reference || null, bank.id, user?.id || null, isDemo])).id;
  const jid = await post(db, { date, memo: `Payment of ${billNo(id)}${bill.vendor_name ? " to " + bill.vendor_name : ""}`, ref: b.reference || billNo(id), source: "bill_payment", sourceId: pid, userId: user?.id, isDemo,
    lines: [{ account: "ap", debit_c: amount, contact_id: bill.vendor_id, deal_id: bill.deal_id }, { account: bank.id, credit_c: amount, memo: billNo(id) }] });
  await db.run("UPDATE fin_bill_payments SET journal_id=$1 WHERE id=$2", [jid, pid]); await refreshBillStatus(db, id); return pid;
}
async function voidBillPayment(db, pid, user) {
  const p = await db.one("SELECT * FROM fin_bill_payments WHERE id=$1", [pid]); if (!p) throw new HttpError(404, "Payment not found"); if (p.voided_journal_id) throw bad("Already void");
  const rj = await reverse(db, p.journal_id, { date: today(), memo: `Void bill payment #${pid}`, userId: user?.id });
  await db.run("UPDATE fin_bill_payments SET voided_journal_id=$1 WHERE id=$2", [rj, pid]); await refreshBillStatus(db, p.bill_id);
}
async function voidBill(db, id, user, { viaPO = false } = {}) {
  const bill = await db.one("SELECT * FROM fin_bills WHERE id=$1", [id]); if (!bill) throw new HttpError(404, "Bill not found"); if (bill.status === "void") throw bad("Already void");
  if (!viaPO && await db.one("SELECT 1 AS x FROM po_landed_costs WHERE bill_id=$1 AND NOT voided LIMIT 1", [id])) throw bad("This bill carries costs that were shared over purchase order stock. Void it from the purchase order so the stock value is corrected too.");
  if (await billPaid(db, id) > 0) throw bad("This bill has payments. Void the payments first.");
  if (await db.one("SELECT 1 AS x FROM fin_supplier_credit_allocations WHERE bill_id=$1 LIMIT 1", [id])) throw bad("A supplier credit has been applied to this bill. Remove it first.");
  await db.run("DELETE FROM deal_costs WHERE id IN (SELECT crm_cost_id FROM fin_lines WHERE journal_id=$1 AND crm_cost_id IS NOT NULL)", [bill.journal_id]);
  const rj = await reverse(db, bill.journal_id, { date: today(), memo: `Void ${billNo(id)}`, userId: user?.id });
  await db.run("UPDATE fin_bills SET status='void', voided_journal_id=$1 WHERE id=$2", [rj, id]);
}

// pay-as-you-go spending (no bill): Dr expense, Cr cash/bank
async function spend(db, b, user, { isDemo = false } = {}) {
  const amount = b.amount_c ?? toC(b.amount); if (!(amount > 0)) throw bad("Enter an amount greater than zero");
  const a = await acct(db, b.account_id ? Number(b.account_id) : b.account); if (a.type !== "expense" && a.type !== "asset") throw bad("Choose an expense account");
  const method = b.method || "Cash", bank = b.bank_account_id ? await acct(db, Number(b.bank_account_id)) : await L.payAccountFor(db, method);
  if (!["cash", "bank"].includes(bank.subtype)) throw bad("Choose a cash or bank account to pay from");
  const date = ymd(b.date) || today(), tax = b.tax_c ?? toC(b.tax), dealId = b.deal_id ? Number(b.deal_id) : null;
  const cid = await costLine(db, a, amount, dealId, b.memo || b.payee, user?.id, date);
  const jid = await post(db, { date, memo: `${a.name}${b.payee ? " · " + b.payee : ""}${b.memo ? " · " + b.memo : ""}`, ref: b.reference || null, source: "expense", userId: user?.id, isDemo,
    lines: [{ account: a.id, debit_c: amount, memo: b.memo || b.payee, deal_id: dealId }, ...(tax ? [{ account: "input_tax", debit_c: tax }] : []), { account: bank.id, credit_c: amount + tax, memo: b.payee }] });
  if (cid) { const l = await db.one("SELECT id FROM fin_lines WHERE journal_id=$1 AND account_id=$2 ORDER BY id LIMIT 1", [jid, a.id]); await db.run("UPDATE fin_lines SET crm_cost_id=$1 WHERE id=$2", [cid, l.id]); }
  return jid;
}
// move money between cash/bank/mobile-money accounts
async function transfer(db, b, user, { isDemo = false } = {}) {
  const amount = b.amount_c ?? toC(b.amount); if (!(amount > 0)) throw bad("Enter an amount greater than zero");
  const from = await acct(db, Number(b.from_id)), to = await acct(db, Number(b.to_id));
  if (from.id === to.id) throw bad("Choose two different accounts");
  for (const a of [from, to]) if (!["cash", "bank"].includes(a.subtype)) throw bad("Transfers are between cash, bank and mobile money accounts");
  return post(db, { date: b.date, memo: `Transfer from ${from.name} to ${to.name}${b.memo ? " · " + b.memo : ""}`, ref: b.reference || null, source: "transfer", userId: user?.id, isDemo,
    lines: [{ account: to.id, debit_c: amount, memo: "Transfer in" }, { account: from.id, credit_c: amount, memo: "Transfer out" }] });
}
async function voidJournalWithCosts(db, jid, user, memo) {
  await db.run("DELETE FROM deal_costs WHERE id IN (SELECT crm_cost_id FROM fin_lines WHERE journal_id=$1 AND crm_cost_id IS NOT NULL)", [jid]);
  return reverse(db, jid, { date: today(), memo, userId: user?.id });
}

// ---------------- credit notes (to customers) ----------------
const cnNo = id => "CN-" + pad(id), scNo = id => "SC-" + pad(id);

function calcCredit(items, h) {
  const lines = (items || []).map(i => ({ description: String(i.description || "").trim().slice(0, 300), qty: Number(i.qty) > 0 ? Number(i.qty) : 1, unit_price_c: i.unit_price_c ?? toC(i.unit_price) })).filter(i => i.description);
  if (!lines.length) throw bad("Add at least one line to credit");
  const subtotal = lines.reduce((a, i) => a + Math.round(i.qty * i.unit_price_c), 0), shipping = Math.max(0, h.shipping_c ?? toC(h.shipping)), pct = Math.max(0, Number(h.tax_pct) || 0), tax = Math.round(subtotal * pct / 100);
  return { lines, subtotal, shipping, pct, tax, total: subtotal + shipping + tax };
}
async function cnBalance(db, id) {
  const r = await db.one(`SELECT c.total_c, COALESCE((SELECT SUM(amount_c) FROM fin_credit_allocations a WHERE a.credit_note_id=c.id),0)::bigint AS applied,
    COALESCE((SELECT SUM(amount_c) FROM fin_credit_refunds f WHERE f.credit_note_id=c.id AND f.voided_journal_id IS NULL),0)::bigint AS refunded FROM fin_credit_notes c WHERE c.id=$1`, [id]);
  return { total: r.total_c, applied: r.applied, refunded: r.refunded, balance: r.total_c - r.applied - r.refunded };
}
async function writeCnItems(db, id, lines) { await db.run("DELETE FROM fin_credit_note_items WHERE credit_note_id=$1", [id]); let p = 0; for (const l of lines) await db.run("INSERT INTO fin_credit_note_items(credit_note_id,position,description,qty,unit_price_c) VALUES($1,$2,$3,$4,$5)", [id, ++p, l.description, l.qty, l.unit_price_c]); }

async function createCreditNote(db, b, user, { isDemo = false } = {}) {
  let inv = null;
  if (b.invoice_id) { inv = await db.one("SELECT * FROM fin_invoices WHERE id=$1", [Number(b.invoice_id)]); if (!inv) throw bad("Invoice not found"); if (["draft", "void"].includes(inv.status)) throw bad("Credit notes apply to issued invoices"); }
  const customerId = inv ? inv.customer_id : Number(b.customer_id); if (!customerId) throw bad("Choose a customer");
  if (!await db.one("SELECT 1 AS x FROM customers WHERE id=$1", [customerId])) throw bad("Customer not found");
  const t = calcCredit(b.items, { shipping: b.shipping, shipping_c: b.shipping_c, tax_pct: b.tax_pct ?? inv?.tax_pct ?? 0 });
  const division = ["Motors", "Homes", "Technology", "Trading"].includes(b.division) ? b.division : (inv?.division || "Trading");
  const id = (await db.one(`INSERT INTO fin_credit_notes(invoice_id,customer_id,deal_id,division,issue_date,reason,subtotal_c,shipping_c,tax_pct,tax_c,total_c,notes,token,created_by,is_demo)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`, [inv?.id || null, customerId, inv?.deal_id || (b.deal_id ? Number(b.deal_id) : null), division, ymd(b.issue_date) || today(), b.reason || null, t.subtotal, t.shipping, t.pct, t.tax, t.total, b.notes || null, crypto.randomBytes(24).toString("hex"), user?.id || null, isDemo])).id;
  await writeCnItems(db, id, t.lines); return id;
}
async function updateCreditNote(db, id, b) {
  const cn = await db.one("SELECT * FROM fin_credit_notes WHERE id=$1", [id]); if (!cn) throw new HttpError(404, "Credit note not found");
  if (cn.status !== "draft") throw new HttpError(409, "Only draft credit notes can be edited. Void it and create a new one.");
  const t = calcCredit(b.items, { shipping: b.shipping, tax_pct: b.tax_pct ?? cn.tax_pct });
  await db.run("UPDATE fin_credit_notes SET issue_date=$1, reason=$2, subtotal_c=$3, shipping_c=$4, tax_pct=$5, tax_c=$6, total_c=$7, notes=$8 WHERE id=$9", [ymd(b.issue_date) || cn.issue_date, b.reason ?? cn.reason, t.subtotal, t.shipping, t.pct, t.tax, t.total, b.notes ?? cn.notes, id]);
  await writeCnItems(db, id, t.lines);
}
async function issueCreditNote(db, id, user, { date, isDemo = false } = {}) {
  const cn = await db.one("SELECT * FROM fin_credit_notes WHERE id=$1", [id]); if (!cn) throw new HttpError(404, "Credit note not found");
  if (cn.status !== "draft") throw new HttpError(409, "This credit note has already been issued"); if (cn.total_c <= 0) throw bad("A credit note needs a total greater than zero");
  if (cn.invoice_id) {
    const inv = await db.one("SELECT total_c FROM fin_invoices WHERE id=$1", [cn.invoice_id]), done = (await db.one("SELECT COALESCE(SUM(total_c),0)::bigint s FROM fin_credit_notes WHERE invoice_id=$1 AND status='issued'", [cn.invoice_id])).s;
    if (cn.total_c + done > inv.total_c) throw bad(`Credit notes for ${invNo(cn.invoice_id)} would total more than the invoice (${fromC(done).toFixed(2)} already credited of ${fromC(inv.total_c).toFixed(2)}).`);
  }
  const d = ymd(date) || cn.issue_date, lines = [{ account: "rev_" + cn.division, debit_c: cn.subtotal_c, memo: cnNo(id), deal_id: cn.deal_id }];
  if (cn.shipping_c) lines.push({ account: "rev_shipping", debit_c: cn.shipping_c, memo: "Shipping & handling credited", deal_id: cn.deal_id });
  if (cn.tax_c) lines.push({ account: "sales_tax", debit_c: cn.tax_c, memo: `Tax ${cn.tax_pct}% credited` });
  lines.push({ account: "ar", credit_c: cn.total_c, memo: cnNo(id), contact_id: cn.customer_id, deal_id: cn.deal_id });
  const jid = await post(db, { date: d, memo: `Credit note ${cnNo(id)}${cn.invoice_id ? " against " + invNo(cn.invoice_id) : ""}`, ref: cnNo(id), source: "credit_note", sourceId: id, userId: user?.id, lines, isDemo });
  await db.run("UPDATE fin_credit_notes SET status='issued', journal_id=$1, issue_date=$2 WHERE id=$3", [jid, d, id]);
  if (cn.invoice_id) { const inv = await db.one("SELECT status FROM fin_invoices WHERE id=$1", [cn.invoice_id]); if (["issued", "part_paid"].includes(inv.status)) { const amt = Math.min(cn.total_c, (await invoiceBalance(db, cn.invoice_id)).balance); if (amt > 0) await applyCredit(db, id, cn.invoice_id, amt, user); } }
  return jid;
}
async function applyCredit(db, cnId, invoiceId, amount, user) {
  const cn = await db.one("SELECT * FROM fin_credit_notes WHERE id=$1", [cnId]), inv = await db.one("SELECT * FROM fin_invoices WHERE id=$1", [invoiceId]);
  if (!cn || cn.status !== "issued") throw bad("Issue the credit note before applying it"); if (!inv || !["issued", "part_paid"].includes(inv.status)) throw bad(`${inv ? invNo(inv.id) : "Invoice"} is not open for payment`);
  if (cn.customer_id !== inv.customer_id) throw bad("The credit note and the invoice belong to different customers");
  const bal = (await cnBalance(db, cnId)).balance, ib = (await invoiceBalance(db, invoiceId)).balance;
  if (!(amount > 0)) throw bad("Enter an amount greater than zero"); if (amount > bal) throw bad(`Only ${fromC(bal).toFixed(2)} of ${cnNo(cnId)} is still available`); if (amount > ib) throw bad(`${invNo(invoiceId)} only has ${fromC(ib).toFixed(2)} outstanding`);
  const id = (await db.one("INSERT INTO fin_credit_allocations(credit_note_id,invoice_id,amount_c) VALUES($1,$2,$3) RETURNING id", [cnId, invoiceId, amount])).id;
  await refreshInvoiceStatus(db, invoiceId); return id;
}
async function removeCreditAllocation(db, id) {
  const a = await db.one("SELECT * FROM fin_credit_allocations WHERE id=$1", [id]); if (!a) throw new HttpError(404, "Not found");
  await db.run("DELETE FROM fin_credit_allocations WHERE id=$1", [id]); await refreshInvoiceStatus(db, a.invoice_id);
}
async function refundCreditNote(db, cnId, b, user, { isDemo = false } = {}) {
  const cn = await db.one("SELECT * FROM fin_credit_notes WHERE id=$1", [cnId]); if (!cn || cn.status !== "issued") throw bad("Only issued credit notes can be refunded");
  const amount = b.amount_c ?? toC(b.amount), bal = (await cnBalance(db, cnId)).balance; if (!(amount > 0)) throw bad("Enter an amount greater than zero"); if (amount > bal) throw bad(`Only ${fromC(bal).toFixed(2)} is left to refund on ${cnNo(cnId)}`);
  const method = b.method || "Bank transfer", bank = b.bank_account_id ? await acct(db, Number(b.bank_account_id)) : await L.payAccountFor(db, method); if (!["cash", "bank"].includes(bank.subtype)) throw bad("Choose a cash or bank account to pay from");
  const d = ymd(b.date) || today();
  const rid = (await db.one("INSERT INTO fin_credit_refunds(credit_note_id,amount_c,method,reference,rdate,bank_account_id,created_by,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", [cnId, amount, method, b.reference || null, d, bank.id, user?.id || null, isDemo])).id;
  const jid = await post(db, { date: d, memo: `Refund of ${cnNo(cnId)} to customer`, ref: b.reference || cnNo(cnId), source: "cn_refund", sourceId: rid, userId: user?.id, isDemo,
    lines: [{ account: "ar", debit_c: amount, memo: cnNo(cnId), contact_id: cn.customer_id, deal_id: cn.deal_id }, { account: bank.id, credit_c: amount, memo: "Customer refund" }] });
  await db.run("UPDATE fin_credit_refunds SET journal_id=$1 WHERE id=$2", [jid, rid]); return rid;
}
async function voidCreditRefund(db, id, user) {
  const r = await db.one("SELECT * FROM fin_credit_refunds WHERE id=$1", [id]); if (!r) throw new HttpError(404, "Refund not found"); if (r.voided_journal_id) throw bad("Already void");
  const rj = await reverse(db, r.journal_id, { date: today(), memo: `Void refund #${id}`, userId: user?.id }); await db.run("UPDATE fin_credit_refunds SET voided_journal_id=$1 WHERE id=$2", [rj, id]);
}
async function voidCreditNote(db, id, user) {
  const cn = await db.one("SELECT * FROM fin_credit_notes WHERE id=$1", [id]); if (!cn) throw new HttpError(404, "Credit note not found"); if (cn.status === "void") throw bad("Already void");
  if (cn.status === "draft") { await db.run("UPDATE fin_credit_notes SET status='void' WHERE id=$1", [id]); return; }
  if (await db.one("SELECT 1 AS x FROM fin_credit_refunds WHERE credit_note_id=$1 AND voided_journal_id IS NULL LIMIT 1", [id])) throw bad("This credit note has been refunded. Void the refund first.");
  for (const a of await db.q("SELECT id FROM fin_credit_allocations WHERE credit_note_id=$1", [id])) await removeCreditAllocation(db, a.id);
  const rj = await reverse(db, cn.journal_id, { date: today(), memo: `Void ${cnNo(id)}`, userId: user?.id }); await db.run("UPDATE fin_credit_notes SET status='void', voided_journal_id=$1 WHERE id=$2", [rj, id]);
}

// ---------------- supplier credits (money a supplier owes us back) ----------------
async function scBalance(db, id) {
  const r = await db.one(`SELECT c.total_c, COALESCE((SELECT SUM(amount_c) FROM fin_supplier_credit_allocations a WHERE a.credit_id=c.id),0)::bigint AS applied,
    COALESCE((SELECT SUM(amount_c) FROM fin_supplier_refunds f WHERE f.credit_id=c.id AND f.voided_journal_id IS NULL),0)::bigint AS refunded FROM fin_supplier_credits c WHERE c.id=$1`, [id]);
  return { total: r.total_c, applied: r.applied, refunded: r.refunded, balance: r.total_c - r.applied - r.refunded };
}
async function createSupplierCredit(db, b, user, { isDemo = false } = {}) {
  const items = [];
  for (const l of b.lines || []) { const amount = l.amount_c ?? toC(l.amount); if (!(amount > 0)) continue; const a = await acct(db, l.account_id ? Number(l.account_id) : l.account); if (a.type !== "expense" && a.type !== "asset") throw bad(`${a.code} ${a.name} can't be credited here. Choose an expense or asset account.`); items.push({ a, amount, description: l.description || null }); }
  if (!items.length) throw bad("Add at least one line with an amount");
  let bill = null; if (b.bill_id) { bill = await db.one("SELECT * FROM fin_bills WHERE id=$1", [Number(b.bill_id)]); if (!bill || bill.status === "void") throw bad("Choose a bill that is not void"); }
  const tax = b.tax_c ?? toC(b.tax), total = items.reduce((s, i) => s + i.amount, 0) + tax, d = ymd(b.date) || today();
  let vendorName = String(b.vendor_name || "").trim() || bill?.vendor_name || null, vendorId = b.vendor_id ? Number(b.vendor_id) : bill?.vendor_id || null;
  if (vendorId && !vendorName) { const v = await db.one("SELECT name,company FROM customers WHERE id=$1", [vendorId]); vendorName = v ? (v.company || v.name) : null; }
  const dealId = b.deal_id ? Number(b.deal_id) : bill?.deal_id || null;
  const id = (await db.one(`INSERT INTO fin_supplier_credits(bill_id,vendor_id,vendor_name,deal_id,reference,credit_date,tax_c,total_c,reason,created_by,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [bill?.id || null, vendorId, vendorName, dealId, b.reference || null, d, tax, total, b.reason || null, user?.id || null, isDemo])).id;
  const lines = [{ account: "ap", debit_c: total, memo: `${scNo(id)}${vendorName ? " · " + vendorName : ""}`, contact_id: vendorId, deal_id: dealId }], costIds = [];
  for (const it of items) {
    await db.run("INSERT INTO fin_supplier_credit_lines(credit_id,account_id,description,amount_c) VALUES($1,$2,$3,$4)", [id, it.a.id, it.description, it.amount]);
    let cid = null; if (dealId && COGS_KEYS.has(it.a.system_key)) cid = (await db.one("INSERT INTO deal_costs(deal_id,category,description,amount,incurred_on,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id", [dealId, L.KEY_TO_COST_CAT[it.a.system_key], `Supplier credit ${scNo(id)}`, -fromC(it.amount), d, user?.id || null])).id;
    lines.push({ account: it.a.id, credit_c: it.amount, memo: it.description || scNo(id), deal_id: dealId }); costIds.push(cid);
  }
  if (tax) { lines.push({ account: "input_tax", credit_c: tax, memo: "Input tax credited" }); costIds.push(null); }
  const jid = await post(db, { date: d, memo: `Supplier credit ${scNo(id)}${vendorName ? " from " + vendorName : ""}`, ref: b.reference || scNo(id), source: "supplier_credit", sourceId: id, userId: user?.id, lines, isDemo });
  const posted = await db.q("SELECT id FROM fin_lines WHERE journal_id=$1 ORDER BY id", [jid]);
  for (let i = 0; i < costIds.length; i++) if (costIds[i]) await db.run("UPDATE fin_lines SET crm_cost_id=$1 WHERE id=$2", [costIds[i], posted[i + 1].id]);
  await db.run("UPDATE fin_supplier_credits SET journal_id=$1 WHERE id=$2", [jid, id]);
  if (bill && ["open", "part_paid"].includes(bill.status)) { const amt = Math.min(total, bill.total_c - await billSettled(db, bill.id)); if (amt > 0) await applySupplierCredit(db, id, bill.id, amt, user); }
  return id;
}
async function applySupplierCredit(db, creditId, billId, amount, user) {
  const sc = await db.one("SELECT * FROM fin_supplier_credits WHERE id=$1", [creditId]), bill = await db.one("SELECT * FROM fin_bills WHERE id=$1", [billId]);
  if (!sc || sc.status !== "issued") throw bad("That supplier credit is not available"); if (!bill || !["open", "part_paid"].includes(bill.status)) throw bad(`${bill ? billNo(bill.id) : "Bill"} is not open for payment`);
  const bal = (await scBalance(db, creditId)).balance, bb = bill.total_c - await billSettled(db, billId);
  if (!(amount > 0)) throw bad("Enter an amount greater than zero"); if (amount > bal) throw bad(`Only ${fromC(bal).toFixed(2)} of ${scNo(creditId)} is still available`); if (amount > bb) throw bad(`${billNo(billId)} only has ${fromC(bb).toFixed(2)} outstanding`);
  const id = (await db.one("INSERT INTO fin_supplier_credit_allocations(credit_id,bill_id,amount_c) VALUES($1,$2,$3) RETURNING id", [creditId, billId, amount])).id;
  await refreshBillStatus(db, billId); return id;
}
async function removeSupplierAllocation(db, id) {
  const a = await db.one("SELECT * FROM fin_supplier_credit_allocations WHERE id=$1", [id]); if (!a) throw new HttpError(404, "Not found");
  await db.run("DELETE FROM fin_supplier_credit_allocations WHERE id=$1", [id]); await refreshBillStatus(db, a.bill_id);
}
async function supplierCreditRefund(db, creditId, b, user, { isDemo = false } = {}) {
  const sc = await db.one("SELECT * FROM fin_supplier_credits WHERE id=$1", [creditId]); if (!sc || sc.status !== "issued") throw bad("That supplier credit is not available");
  const amount = b.amount_c ?? toC(b.amount), bal = (await scBalance(db, creditId)).balance; if (!(amount > 0)) throw bad("Enter an amount greater than zero"); if (amount > bal) throw bad(`Only ${fromC(bal).toFixed(2)} of ${scNo(creditId)} is left`);
  const method = b.method || "Bank transfer", bank = b.bank_account_id ? await acct(db, Number(b.bank_account_id)) : await L.payAccountFor(db, method); if (!["cash", "bank"].includes(bank.subtype)) throw bad("Choose the cash or bank account the money arrived in");
  const d = ymd(b.date) || today();
  const rid = (await db.one("INSERT INTO fin_supplier_refunds(credit_id,amount_c,method,reference,rdate,bank_account_id,created_by,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", [creditId, amount, method, b.reference || null, d, bank.id, user?.id || null, isDemo])).id;
  const jid = await post(db, { date: d, memo: `Refund received for ${scNo(creditId)}${sc.vendor_name ? " from " + sc.vendor_name : ""}`, ref: b.reference || scNo(creditId), source: "sc_refund", sourceId: rid, userId: user?.id, isDemo,
    lines: [{ account: bank.id, debit_c: amount, memo: "Supplier refund" }, { account: "ap", credit_c: amount, memo: scNo(creditId), contact_id: sc.vendor_id, deal_id: sc.deal_id }] });
  await db.run("UPDATE fin_supplier_refunds SET journal_id=$1 WHERE id=$2", [jid, rid]); return rid;
}
async function voidSupplierRefund(db, id, user) {
  const r = await db.one("SELECT * FROM fin_supplier_refunds WHERE id=$1", [id]); if (!r) throw new HttpError(404, "Refund not found"); if (r.voided_journal_id) throw bad("Already void");
  const rj = await reverse(db, r.journal_id, { date: today(), memo: `Void supplier refund #${id}`, userId: user?.id }); await db.run("UPDATE fin_supplier_refunds SET voided_journal_id=$1 WHERE id=$2", [rj, id]);
}
async function voidSupplierCredit(db, id, user, { viaPO = false } = {}) {
  const sc = await db.one("SELECT * FROM fin_supplier_credits WHERE id=$1", [id]); if (!sc) throw new HttpError(404, "Supplier credit not found"); if (sc.status === "void") throw bad("Already void");
  if (!viaPO && await db.one("SELECT 1 AS x FROM po_credits WHERE credit_id=$1 AND NOT voided LIMIT 1", [id])) throw bad("This credit came from a purchase order (goods returned or a price credit). Void it from the purchase order so stock is corrected too.");
  if (await db.one("SELECT 1 AS x FROM fin_supplier_refunds WHERE credit_id=$1 AND voided_journal_id IS NULL LIMIT 1", [id])) throw bad("A refund was received for this credit. Void the refund first.");
  for (const a of await db.q("SELECT id FROM fin_supplier_credit_allocations WHERE credit_id=$1", [id])) await removeSupplierAllocation(db, a.id);
  await db.run("DELETE FROM deal_costs WHERE id IN (SELECT crm_cost_id FROM fin_lines WHERE journal_id=$1 AND crm_cost_id IS NOT NULL)", [sc.journal_id]);
  const rj = await reverse(db, sc.journal_id, { date: today(), memo: `Void ${scNo(id)}`, userId: user?.id }); await db.run("UPDATE fin_supplier_credits SET status='void', voided_journal_id=$1 WHERE id=$2", [rj, id]);
}

// ---------------- CRM hooks ----------------
async function crmPaymentCreated(db, paymentId, user) {
  const p = await db.one("SELECT p.*, d.customer_id FROM payments p JOIN deals d ON d.id=p.deal_id WHERE p.id=$1", [paymentId]); if (!p) return;
  await recordReceipt(db, { customer_id: p.customer_id, deal_id: p.deal_id, kind: p.kind, amount: p.amount, method: p.method, reference: p.reference, date: p.paid_on, memo: p.note, crm_payment_id: p.id }, user, { skipCrm: true, isDemo: p.is_demo });
}
async function crmPaymentDeleted(db, paymentId, user) {
  const r = await db.one("SELECT id FROM fin_receipts WHERE crm_payment_id=$1 AND voided_journal_id IS NULL", [paymentId]); if (r) await voidReceipt(db, r.id, user, { skipCrm: true });
}
async function crmCostCreated(db, costId, user) {
  const c = await db.one("SELECT * FROM deal_costs WHERE id=$1", [costId]); if (!c) return;
  const key = L.COST_CAT_TO_KEY[c.category] || "cogs_other";
  await createBill(db, { vendor_name: null, deal_id: c.deal_id, reference: "CRM cost", bill_date: c.incurred_on, lines: [{ account: key, amount: c.amount, description: c.description || c.category }], notes: "Created from a cost entered in the CRM deal. Add the supplier here." }, user, { crmCostId: costId, isDemo: c.is_demo });
}
async function crmCostDeleted(db, costId, user) {
  const l = await db.one("SELECT b.id FROM fin_bills b WHERE b.crm_cost_id=$1 AND b.status<>'void'", [costId]);
  if (l) { if (await billPaid(db, l.id) > 0) throw bad("This cost has already been paid in Finance. Void the supplier payment there first."); await db.run("UPDATE fin_bills SET crm_cost_id=NULL WHERE id=$1", [l.id]); await voidBill(db, l.id, user); return; }
  const line = await db.one("SELECT journal_id FROM fin_lines WHERE crm_cost_id=$1 LIMIT 1", [costId]);
  if (line) throw bad("This cost is part of an accounting entry. Reverse that entry in Finance instead.");
}

// ---------------- backfill: bring existing CRM money into the books ----------------
async function backfill(db, user, { invoices = true, payments = true, costs = true, preview = false } = {}) {
  const out = { invoices: 0, payments: 0, costs: 0, skipped: [] };
  if (invoices) for (const q of await db.q(`SELECT q.* FROM quotes q JOIN deals d ON d.id=q.deal_id WHERE q.status='accepted' AND NOT EXISTS (SELECT 1 FROM fin_invoices i WHERE i.quote_id=q.id AND i.status<>'void') ORDER BY q.id`)) {
    out.invoices++; if (preview) continue;
    const date = ymd(q.accepted_at || q.created_at) || today();
    const id = await createInvoice(db, { quote_id: q.id, issue_date: date }, user, { isDemo: q.is_demo }); await issueInvoice(db, id, user, { date, isDemo: q.is_demo });
  }
  if (payments) for (const p of await db.q("SELECT p.id FROM payments p WHERE NOT EXISTS (SELECT 1 FROM fin_receipts r WHERE r.crm_payment_id=p.id) ORDER BY p.paid_on, p.id")) { out.payments++; if (!preview) await crmPaymentCreated(db, p.id, user); }
  if (costs) for (const c of await db.q("SELECT c.id FROM deal_costs c WHERE NOT EXISTS (SELECT 1 FROM fin_lines l WHERE l.crm_cost_id=c.id) ORDER BY c.incurred_on, c.id")) { out.costs++; if (!preview) await crmCostCreated(db, c.id, user); }
  return out;
}

module.exports = { cnNo, scNo, calcCredit, cnBalance, createCreditNote, updateCreditNote, issueCreditNote, applyCredit, removeCreditAllocation, refundCreditNote, voidCreditRefund, voidCreditNote, scBalance, createSupplierCredit, applySupplierCredit, removeSupplierAllocation, supplierCreditRefund, voidSupplierRefund, voidSupplierCredit, billSettled, invNo, billNo, jvNo, rcNo, addDays, calcInvoice, createInvoice, updateInvoice, invoiceBalance, refreshInvoiceStatus, issueInvoice, voidInvoice, receiptUnapplied, customerCredit,
  recordReceipt, customerCredit, allocate, unallocate, voidReceipt, transfer, createBill, billPaid, payBill, voidBillPayment, voidBill, spend, voidJournalWithCosts, crmPaymentCreated, crmPaymentDeleted, crmCostCreated, crmCostDeleted, backfill };
