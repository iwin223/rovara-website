// Quotations, payments and costs/margin. Called from api.js (authenticated routes)
// and exposes a small public surface for customers (view + accept a quotation by secret link).
const crypto = require("crypto");
const { q, one, run, STAGES, stageIndex, isMgr, canViewFin } = require("./db");
const mail = require("./mail");
const audit = require("./audit");

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const usd = n => "$" + r2(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qNumber = id => "QT-" + String(id).padStart(4, "0");
const PAY_METHODS = ["Bank transfer", "Mobile money", "Cash", "Card", "Cheque", "Other"];
const COST_CATS = ["Supplier / purchase", "Freight & shipping", "Customs & duty", "Insurance", "Inspection", "Local transport", "Other"];

function calc(items, h) {
  const subtotal = r2(items.reduce((a, i) => a + i.qty * i.unit_price, 0));
  const discount = Math.min(r2(h.discount), subtotal), taxable = subtotal - discount;
  const tax = r2(taxable * (Number(h.tax_pct) || 0) / 100), total = r2(taxable + (Number(h.shipping) || 0) + tax);
  return { subtotal, discount, tax, total };
}

async function syncDealValue(dealId) {
  const acc = await one("SELECT total FROM quotes WHERE deal_id=$1 AND status='accepted' ORDER BY id DESC LIMIT 1", [dealId]);
  const cur = acc || await one("SELECT total FROM quotes WHERE deal_id=$1 AND status IN ('draft','sent') ORDER BY id DESC LIMIT 1", [dealId]);
  if (cur) await run("UPDATE deals SET value=$1 WHERE id=$2", [cur.total, dealId]);
}

async function writeItems(quoteId, items, admin) {
  const old = await q("SELECT unit_cost FROM quote_items WHERE quote_id=$1 ORDER BY position", [quoteId]);
  await run("DELETE FROM quote_items WHERE quote_id=$1", [quoteId]);
  let pos = 0;
  for (const it of items) {
    pos++;
    const cost = admin ? Math.max(0, Number(it.unit_cost) || 0) : (old[pos - 1]?.unit_cost || 0);
    await run("INSERT INTO quote_items(quote_id,position,description,qty,unit_price,unit_cost,product_id) VALUES($1,$2,$3,$4,$5,$6,(SELECT id FROM products WHERE id=$7))", [quoteId, pos, it.description, it.qty, it.unit_price, cost, it.product_id]);
  }
}

function cleanItems(raw, bad) {
  const items = (Array.isArray(raw) ? raw : []).map(i => ({
    description: String(i.description || "").trim().slice(0, 300), qty: Number(i.qty) > 0 ? Number(i.qty) : 1,
    unit_price: Math.max(0, Number(i.unit_price) || 0), unit_cost: i.unit_cost, product_id: Number.isInteger(Number(i.product_id)) && Number(i.product_id) > 0 ? Number(i.product_id) : null
  })).filter(i => i.description);
  if (!items.length) throw bad("Add at least one line item with a description");
  if (items.length > 60) throw bad("Too many line items");
  return items;
}

function stripCost(items, admin) { return admin ? items : items.map(({ unit_cost, ...r }) => r); }

async function loadQuote(id, admin) {
  const qt = await one("SELECT * FROM quotes WHERE id=$1", [id]); if (!qt) return null;
  const items = await q("SELECT * FROM quote_items WHERE quote_id=$1 ORDER BY position", [id]);
  return { ...qt, number: qNumber(qt.id), items: stripCost(items, admin) };
}

// Accept a quotation (internally or from the customer's link): locks the value, moves the deal to Order Confirmed, adds a deposit task.
async function acceptQuote(ctx, quoteId, actor) {
  const qt = await one("SELECT * FROM quotes WHERE id=$1", [quoteId]);
  const deal = await one("SELECT d.*, c.name AS cname FROM deals d JOIN customers c ON c.id=d.customer_id WHERE d.id=$1", [qt.deal_id]);
  await run("UPDATE quotes SET status='accepted', accepted_at=now(), rejected_at=NULL WHERE id=$1", [quoteId]);
  await run("UPDATE quotes SET status='superseded' WHERE deal_id=$1 AND id<>$2 AND status IN ('draft','sent')", [qt.deal_id, quoteId]);
  await syncDealValue(qt.deal_id);
  await ctx.log(qt.deal_id, deal.customer_id, actor.id, "quote", `${qNumber(quoteId)} accepted by ${actor.name} (${usd(qt.total)})`);
  if (!actor.id) await audit.write({ req: null, user: null, name: actor.name, action: "quote.accepted_by_customer", entity: "quote", entityId: quoteId, summary: `${qNumber(quoteId)} accepted online (${usd(qt.total)})` });
  if (stageIndex(deal.stage) < stageIndex("confirmed")) await ctx.patchDeal(qt.deal_id, { stage: "confirmed" }, actor);
  const owner = deal.owner_id || await ctx.pickOwner();
  if (owner) {
    const dep = r2(qt.total * qt.deposit_pct / 100), due = ctx.localDate(new Date(Date.now() + 864e5));
    await run("INSERT INTO tasks(title,deal_id,assignee_id,due_date,is_auto) VALUES($1,$2,$3,$4,true)", [`Collect ${qt.deposit_pct}% deposit (${usd(dep)}) from ${deal.cname}`, qt.deal_id, owner, due]);
    ctx.notifyAssigned(owner, `Quotation ${qNumber(quoteId)} accepted: ${deal.title}`, `<p><b>${mail.esc(actor.name)}</b> accepted the quotation for <b>${usd(qt.total)}</b>. Deposit due: <b>${usd(dep)}</b>.</p>`, "/crm/#/pipeline");
  }
}

function paymentSummary(deal, payments, quotes) {
  const paid = r2(payments.reduce((a, p) => a + (p.kind === "refund" ? -p.amount : p.amount), 0));
  const acc = quotes.find(x => x.status === "accepted");
  const total = r2(deal.value), dpct = acc ? acc.deposit_pct : 0;
  const status = total <= 0 ? "none" : paid >= total - 0.005 ? (paid > total + 0.005 ? "overpaid" : "paid") : paid > 0 ? "part" : "unpaid";
  return { paid, total, balance: r2(Math.max(0, total - paid)), deposit_pct: dpct, deposit_due: r2(total * dpct / 100), status };
}

function marginSummary(deal, costs, items) {
  const actual = r2(costs.reduce((a, c) => a + c.amount, 0));
  const est = r2(items.reduce((a, i) => a + i.qty * (i.unit_cost || 0), 0));
  const cost = actual > 0 ? actual : est, revenue = r2(deal.value);
  return { revenue, cost, basis: actual > 0 ? "actual" : est > 0 ? "estimate" : "none", profit: r2(revenue - cost), margin_pct: revenue > 0 && cost > 0 ? r2((revenue - cost) / revenue * 100) : null, actual, estimate: est };
}

// extra data attached to GET /deals/:id
async function dealExtras(deal, user) {
  const admin = isMgr(user);
  const quotes = await q("SELECT id,status,total,subtotal,valid_until,deposit_pct,token,created_at,sent_at,accepted_at,viewed_at FROM quotes WHERE deal_id=$1 ORDER BY id DESC", [deal.id]);
  quotes.forEach(x => x.number = qNumber(x.id));
  const payments = await q("SELECT p.*, u.name AS user_name FROM payments p LEFT JOIN users u ON u.id=p.created_by WHERE p.deal_id=$1 ORDER BY p.paid_on DESC, p.id DESC", [deal.id]);
  const out = { quotes, payments, paySummary: paymentSummary(deal, payments, quotes), payMethods: PAY_METHODS, costCats: COST_CATS };
  if (canViewFin(user)) out.invoices = await q("SELECT i.id,i.status,i.total_c,i.quote_id, i.total_c - COALESCE((SELECT applied FROM fin_inv_applied v WHERE v.invoice_id=i.id),0)::bigint AS balance_c FROM fin_invoices i WHERE i.deal_id=$1 AND i.status<>'void' ORDER BY i.id DESC", [deal.id]);
  if (admin) {
    out.costs = await q("SELECT * FROM deal_costs WHERE deal_id=$1 ORDER BY incurred_on DESC, id DESC", [deal.id]);
    const accId = (quotes.find(x => x.status === "accepted") || quotes[0])?.id;
    const items = accId ? await q("SELECT qty,unit_cost FROM quote_items WHERE quote_id=$1", [accId]) : [];
    out.margin = marginSummary(deal, out.costs, items);
  }
  return out;
}

// ---------- authenticated routes ----------
async function route(ctx) {
  const { p, m, user, send, readJson, bad, str, num, dateOrNull, HttpError } = ctx;
  const admin = isMgr(user);   // managers + admins: unit costs, costs and margin
  let mm;

  if ((mm = p.match(/^\/deals\/(\d+)\/quotes$/)) && m === "POST") {
    const dealId = Number(mm[1]), d = await one("SELECT * FROM deals WHERE id=$1", [dealId]); if (!d) throw new HttpError(404, "Deal not found");
    const b = await readJson(ctx.req), items = cleanItems(b.items, bad), t = calc(items, b);
    const qt = await one(`INSERT INTO quotes(deal_id,token,valid_until,discount,shipping,tax_pct,deposit_pct,notes,terms,subtotal,total,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, [dealId, crypto.randomBytes(24).toString("hex"), dateOrNull(b.valid_until), t.discount, num(b.shipping), num(b.tax_pct), Math.min(100, num(b.deposit_pct)), str(b.notes, 2000), str(b.terms, 3000), t.subtotal, t.total, user.id]);
    await writeItems(qt.id, items, admin); await syncDealValue(dealId);
    await ctx.log(dealId, d.customer_id, user.id, "quote", `${qNumber(qt.id)} created (${usd(t.total)})`);
    return send(201, { id: qt.id });
  }
  // draft a quotation straight from the items the customer asked about, at today's selling prices
  if ((mm = p.match(/^\/deals\/(\d+)\/quotes\/from-items$/)) && m === "POST") {
    const dealId = Number(mm[1]), d = await one("SELECT * FROM deals WHERE id=$1", [dealId]); if (!d) throw new HttpError(404, "Deal not found");
    const rows = await q(`SELECT i.qty, i.sku, i.name, i.list_price, p.id AS product_id, p.default_price, p.default_cost,
      COALESCE((SELECT SUM(value_c)/100.0/NULLIF(SUM(qty),0) FROM stock_movements s WHERE s.product_id=p.id),0)::float8 AS avg_cost
      FROM deal_items i LEFT JOIN products p ON p.id=i.product_id WHERE i.deal_id=$1 ORDER BY i.id`, [dealId]);
    if (!rows.length) throw bad("This deal has no catalogue items");
    const items = rows.map(r => ({ description: `${r.name} (${r.sku})`, qty: r.qty, unit_price: r.product_id ? r.default_price : r.list_price, cost: r.avg_cost > 0 ? Math.round(r.avg_cost * 100) / 100 : (r.default_cost || 0), product_id: r.product_id }));
    const t = calc(items, {}), valid = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
    const qt = await one(`INSERT INTO quotes(deal_id,token,valid_until,discount,shipping,tax_pct,deposit_pct,subtotal,total,created_by)
      VALUES($1,$2,$3,0,0,0,50,$4,$5,$6) RETURNING id`, [dealId, crypto.randomBytes(24).toString("hex"), valid, t.subtotal, t.total, user.id]);
    let pos = 0; // cost is filled in on the server, so it is right even when a salesperson creates the draft
    for (const it of items) await run("INSERT INTO quote_items(quote_id,position,description,qty,unit_price,unit_cost,product_id) VALUES($1,$2,$3,$4,$5,$6,$7)", [qt.id, ++pos, it.description, it.qty, it.unit_price, it.cost, it.product_id]);
    await syncDealValue(dealId); await ctx.log(dealId, d.customer_id, user.id, "quote", `${qNumber(qt.id)} drafted from the catalogue items (${usd(t.total)})`);
    return send(201, { id: qt.id });
  }
  if ((mm = p.match(/^\/quotes\/(\d+)$/))) {
    const id = Number(mm[1]), qt = await loadQuote(id, admin); if (!qt) throw new HttpError(404, "Quotation not found");
    if (m === "GET") return send(200, qt);
    if (m === "PUT") {
      if (qt.status !== "draft") throw new HttpError(409, "Only drafts can be edited. Duplicate it to make a revision.");
      const b = await readJson(ctx.req), items = cleanItems(b.items, bad), t = calc(items, b);
      await run(`UPDATE quotes SET valid_until=$1,discount=$2,shipping=$3,tax_pct=$4,deposit_pct=$5,notes=$6,terms=$7,subtotal=$8,total=$9 WHERE id=$10`,
        [dateOrNull(b.valid_until), t.discount, num(b.shipping), num(b.tax_pct), Math.min(100, num(b.deposit_pct)), str(b.notes, 2000), str(b.terms, 3000), t.subtotal, t.total, id]);
      await writeItems(id, items, admin); await syncDealValue(qt.deal_id);
      return send(200, { ok: true });
    }
    if (m === "DELETE") {
      if (qt.status !== "draft") throw new HttpError(409, "Only drafts can be deleted");
      await run("DELETE FROM quotes WHERE id=$1", [id]); await syncDealValue(qt.deal_id); return send(200, { ok: true });
    }
  }
  if ((mm = p.match(/^\/quotes\/(\d+)\/duplicate$/)) && m === "POST") {
    const id = Number(mm[1]), src = await one("SELECT * FROM quotes WHERE id=$1", [id]); if (!src) throw new HttpError(404, "Quotation not found");
    const nq = await one(`INSERT INTO quotes(deal_id,token,valid_until,discount,shipping,tax_pct,deposit_pct,notes,terms,subtotal,total,created_by)
      VALUES($1,$2,NULL,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, [src.deal_id, crypto.randomBytes(24).toString("hex"), src.discount, src.shipping, src.tax_pct, src.deposit_pct, src.notes, src.terms, src.subtotal, src.total, user.id]);
    await run("INSERT INTO quote_items(quote_id,position,description,qty,unit_price,unit_cost,product_id) SELECT $1,position,description,qty,unit_price,unit_cost,product_id FROM quote_items WHERE quote_id=$2", [nq.id, id]);
    await syncDealValue(src.deal_id); return send(201, { id: nq.id });
  }
  if ((mm = p.match(/^\/quotes\/(\d+)\/send$/)) && m === "POST") {
    const id = Number(mm[1]), qt = await one("SELECT * FROM quotes WHERE id=$1", [id]); if (!qt) throw new HttpError(404, "Quotation not found");
    if (qt.status === "accepted") throw new HttpError(409, "Already accepted");
    const b = await readJson(ctx.req);
    const d = await one("SELECT d.id,d.title,d.customer_id,c.name,c.email FROM deals d JOIN customers c ON c.id=d.customer_id WHERE d.id=$1", [qt.deal_id]);
    const link = `${mail.BASE()}/q/${qt.token}`;
    if (b.method !== "manual") {
      if (!d.email) throw bad("This customer has no email address. Add one, or choose “Mark as sent” and share the link yourself.");
      const ok = await mail.send({ to: d.email, reply_to: user.email, subject: `Quotation ${qNumber(id)} from ${process.env.COMPANY_NAME || "ROVARA International Ltd"}`,
        html: mail.layout(`Your quotation ${qNumber(id)}`, `<p>Hello ${mail.esc(d.name)},</p><p>Thank you for your enquiry. Your quotation for <b>${usd(qt.total)}</b> is ready${qt.valid_until ? ", valid until <b>" + qt.valid_until + "</b>" : ""}. You can view it, print it and accept it online.</p><p>Questions? Just reply to this email.</p>`, link).replace("Open in CRM", "View quotation"),
        text: `Hello ${d.name}, your quotation ${qNumber(id)} (${usd(qt.total)}) is ready: ${link}` });
      if (!ok) throw new HttpError(502, "Email could not be sent. Check the email settings, or use “Mark as sent” and share the link.");
    }
    await run("UPDATE quotes SET status='sent', sent_at=now() WHERE id=$1", [id]); await syncDealValue(qt.deal_id);
    await ctx.log(qt.deal_id, d.customer_id, user.id, "quote", b.method === "manual" ? `${qNumber(id)} marked as sent` : `${qNumber(id)} emailed to ${d.email}`);
    const dd = await one("SELECT stage FROM deals WHERE id=$1", [qt.deal_id]);
    if (stageIndex(dd.stage) < stageIndex("quotation")) await ctx.patchDeal(qt.deal_id, { stage: "quotation" }, user);
    return send(200, { ok: true, link });
  }
  if ((mm = p.match(/^\/quotes\/(\d+)\/status$/)) && m === "POST") {
    const id = Number(mm[1]), qt = await one("SELECT * FROM quotes WHERE id=$1", [id]); if (!qt) throw new HttpError(404, "Quotation not found");
    const b = await readJson(ctx.req);
    if (b.status === "accepted") { await acceptQuote(ctx, id, user); return send(200, { ok: true }); }
    if (b.status === "rejected") {
      await run("UPDATE quotes SET status='rejected', rejected_at=now() WHERE id=$1", [id]); await syncDealValue(qt.deal_id);
      const d = await one("SELECT customer_id FROM deals WHERE id=$1", [qt.deal_id]); await ctx.log(qt.deal_id, d.customer_id, user.id, "quote", `${qNumber(id)} rejected`); return send(200, { ok: true });
    }
    throw bad("Unknown status");
  }

  // payments
  if ((mm = p.match(/^\/deals\/(\d+)\/payments$/)) && m === "POST") {
    const dealId = Number(mm[1]), d = await one("SELECT * FROM deals WHERE id=$1", [dealId]); if (!d) throw new HttpError(404, "Deal not found");
    const b = await readJson(ctx.req), amount = r2(b.amount); if (!(amount > 0)) throw bad("Enter an amount greater than zero");
    const kind = b.kind === "refund" ? "refund" : "payment", method = PAY_METHODS.includes(b.method) ? b.method : "Other";
    const pay = await one("INSERT INTO payments(deal_id,kind,amount,method,reference,paid_on,note,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", [dealId, kind, amount, method, str(b.reference, 120), dateOrNull(b.paid_on) || ctx.localDate(), str(b.note, 500), user.id]);
    try { await ctx.fin.paymentCreated(pay.id, user); } catch (e) { await run("DELETE FROM payments WHERE id=$1", [pay.id]); throw e; }
    await ctx.log(dealId, d.customer_id, user.id, "payment", `${kind === "refund" ? "Refund" : "Payment"} of ${usd(amount)} via ${method}${b.reference ? " (ref " + b.reference + ")" : ""}`);
    return send(201, { ok: true });
  }
  if ((mm = p.match(/^\/payments\/(\d+)$/)) && m === "DELETE") {
    if (user.role !== "admin") throw new HttpError(403, "Only administrators can delete payment records");
    const pay = await one("SELECT * FROM payments WHERE id=$1", [Number(mm[1])]); if (!pay) throw new HttpError(404, "Not found");
    const d = await one("SELECT customer_id FROM deals WHERE id=$1", [pay.deal_id]);
    await ctx.fin.paymentDeleted(pay.id, user);
    await run("DELETE FROM payments WHERE id=$1", [pay.id]); await ctx.log(pay.deal_id, d.customer_id, user.id, "payment", `Payment record of ${usd(pay.amount)} deleted`); return send(200, { ok: true });
  }

  // costs (admin only)
  if ((mm = p.match(/^\/deals\/(\d+)\/costs$/)) && m === "POST") {
    if (!admin) throw new HttpError(403, "Costs are visible to managers and admins only");
    const dealId = Number(mm[1]), d = await one("SELECT customer_id FROM deals WHERE id=$1", [dealId]); if (!d) throw new HttpError(404, "Deal not found");
    const b = await readJson(ctx.req), amount = r2(b.amount); if (!(amount > 0)) throw bad("Enter a cost greater than zero");
    const cat = COST_CATS.includes(b.category) ? b.category : "Other";
    const cost = await one("INSERT INTO deal_costs(deal_id,category,description,amount,incurred_on,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id", [dealId, cat, str(b.description, 200), amount, dateOrNull(b.incurred_on) || ctx.localDate(), user.id]);
    try { await ctx.fin.costCreated(cost.id, user); } catch (e) { await run("DELETE FROM deal_costs WHERE id=$1", [cost.id]); throw e; }
    await ctx.log(dealId, d.customer_id, user.id, "cost", `Cost recorded: ${cat} ${usd(amount)}`); return send(201, { ok: true });
  }
  if ((mm = p.match(/^\/costs\/(\d+)$/)) && m === "DELETE") {
    if (!admin) throw new HttpError(403, "Costs are visible to managers and admins only"); await ctx.fin.costDeleted(Number(mm[1]), user); await run("DELETE FROM deal_costs WHERE id=$1", [Number(mm[1])]); return send(200, { ok: true });
  }
  return false;
}

// ---------- finance stats for the dashboard ----------
async function financeStats(user, deals) {
  const admin = isMgr(user), ids = new Set(deals.map(d => d.id));
  const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
  const pays = (await q("SELECT deal_id,kind,amount,paid_on FROM payments")).filter(p => ids.has(p.deal_id));
  const signed = p => (p.kind === "refund" ? -p.amount : p.amount);
  const paidBy = {}; pays.forEach(p => paidBy[p.deal_id] = (paidBy[p.deal_id] || 0) + signed(p));
  const fulfil = deals.filter(d => d.status !== "lost" && stageIndex(d.stage) >= stageIndex("confirmed"));
  const rec = fulfil.map(d => ({ id: d.id, title: d.title, stage: d.stage, balance: r2(Math.max(0, d.value - (paidBy[d.id] || 0))), value: d.value })).filter(x => x.balance > 0.5).sort((a, b) => b.balance - a.balance);
  const months = []; for (let i = 5; i >= 0; i--) { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - i); months.push(d.toISOString().slice(0, 7)); }
  const cash = {
    collectedThisMonth: r2(pays.filter(p => String(p.paid_on).slice(0, 7) === monthStart.toISOString().slice(0, 7)).reduce((a, p) => a + signed(p), 0)),
    outstanding: r2(rec.reduce((a, x) => a + x.balance, 0)), outstandingDeals: rec.length,
    invoicedValue: r2(fulfil.reduce((a, d) => a + d.value, 0)),
    monthly: months.map(mo => ({ month: mo, collected: r2(pays.filter(p => String(p.paid_on).slice(0, 7) === mo).reduce((a, p) => a + signed(p), 0)) })),
    receivables: rec.slice(0, 5),
    unpaidFulfilment: fulfil.filter(d => !(paidBy[d.id] > 0) && stageIndex(d.stage) >= stageIndex("sourcing")).length
  };
  let margin = null;
  if (admin) {
    const costs = await q("SELECT deal_id, SUM(amount) AS c FROM deal_costs GROUP BY deal_id");
    const cm = Object.fromEntries(costs.map(c => [c.deal_id, c.c]));
    const costed = fulfil.filter(d => cm[d.id] > 0);
    const rev = costed.reduce((a, d) => a + d.value, 0), cst = costed.reduce((a, d) => a + cm[d.id], 0);
    margin = { revenue: r2(rev), cost: r2(cst), profit: r2(rev - cst), pct: rev > 0 ? r2((rev - cst) / rev * 100) : 0, deals: costed.length,
      byDivision: ["Motors", "Homes", "Technology", "Trading"].map(n => { const ds = costed.filter(d => d.division === n), rv = ds.reduce((a, d) => a + d.value, 0), cs = ds.reduce((a, d) => a + cm[d.id], 0); return { name: n, revenue: r2(rv), profit: r2(rv - cs), pct: rv > 0 ? r2((rv - cs) / rv * 100) : 0 }; }) };
  }
  return { cash, margin };
}

// ---------- public customer-facing quotation ----------
const hits = new Map();
const limited = ip => { const t = Date.now(), a = (hits.get(ip) || []).filter(x => t - x < 600000); a.push(t); hits.set(ip, a); return a.length > 30; };

function pageHtml(qt, deal, cust, items, opts = {}) {
  const e = mail.esc, t = calc(items, qt), co = process.env.COMPANY_NAME || "ROVARA International Ltd";
  const expired = qt.valid_until && new Date(qt.valid_until + "T23:59:59") < new Date() && qt.status !== "accepted";
  const dep = r2(qt.total * qt.deposit_pct / 100);
  const badge = { accepted: ["#12805c", "Accepted"], rejected: ["#b42318", "Declined"], superseded: ["#64708f", "Replaced by a newer quotation"] }[qt.status];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>Quotation ${qNumber(qt.id)} – ${e(co)}</title><link rel="icon" href="/assets/brand/favicon.png">
<style>
*{box-sizing:border-box}body{margin:0;background:#eef2f9;font:15px/1.5 Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0e1b3d}
.bar{max-width:860px;margin:18px auto 0;padding:0 16px;display:flex;gap:10px;justify-content:flex-end}
.btn{border:0;border-radius:10px;padding:11px 20px;font-weight:700;cursor:pointer;font-size:.95rem}.btn.p{background:#0B2D6B;color:#fff}.btn.g{background:linear-gradient(135deg,#e8c95a,#c39a22);color:#1c1503}.btn.o{background:#fff;border:1px solid #cfd8ea;color:#0B2D6B}
.sheet{max-width:860px;margin:14px auto 40px;background:#fff;border-radius:16px;box-shadow:0 20px 60px -30px rgba(11,45,107,.5);overflow:hidden;border-bottom:6px solid #D4AF37}
.head{display:flex;justify-content:space-between;gap:20px;padding:28px 34px;background:#0B2D6B;color:#fff;align-items:center;flex-wrap:wrap}
.head img{height:74px;background:#fff;border-radius:10px;padding:4px 10px}.head h1{margin:0;font-size:1.5rem;letter-spacing:.04em;text-align:right}.head small{display:block;opacity:.75;text-align:right}
.body{padding:28px 34px}.meta{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-bottom:22px}.meta h4{margin:0 0 4px;font-size:.7rem;letter-spacing:.1em;text-transform:uppercase;color:#64708f}
.pill{display:inline-block;padding:3px 12px;border-radius:99px;color:#fff;font-weight:700;font-size:.8rem}
table{width:100%;border-collapse:collapse}th{background:#f3f6fc;text-align:left;font-size:.72rem;text-transform:uppercase;letter-spacing:.08em;color:#64708f;padding:10px}td{padding:12px 10px;border-bottom:1px solid #e6ebf5;vertical-align:top}.r{text-align:right}
.tot{margin:18px 0 0 auto;width:min(340px,100%)}.tot div{display:flex;justify-content:space-between;padding:5px 0}.tot .g{border-top:2px solid #0B2D6B;margin-top:6px;padding-top:10px;font-size:1.2rem;font-weight:800;color:#0B2D6B}
.box{background:#f8fafe;border:1px solid #e2e8f3;border-radius:12px;padding:14px 16px;margin-top:20px;white-space:pre-wrap;font-size:.9rem}
.cta{text-align:center;margin-top:26px;padding:20px;background:#fdf8e6;border:1px solid #ecd98c;border-radius:12px}
.foot{padding:16px 34px 26px;color:#64708f;font-size:.8rem;text-align:center}
@media(max-width:600px){.meta{grid-template-columns:1fr}.head,.body{padding:20px}.head h1,.head small{text-align:left}}
@media print{body{background:#fff}.bar,.cta{display:none}.sheet{box-shadow:none;margin:0;border-radius:0}.head{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
</style></head><body>
<div class="bar"><button class="btn o" onclick="window.print()">Print / Save as PDF</button></div>
<div class="sheet"><div class="head"><img src="/assets/brand/logo-header.png" alt="${e(co)}"><div><h1>QUOTATION</h1><small>${qNumber(qt.id)} · ${new Date(qt.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}</small></div></div>
<div class="body">
<div class="meta"><div><h4>Prepared for</h4><b>${e(cust.name)}</b>${cust.company ? "<br>" + e(cust.company) : ""}${cust.email ? "<br>" + e(cust.email) : ""}${cust.phone ? "<br>" + e(cust.phone) : ""}${cust.country ? "<br>" + e(cust.country) : ""}</div>
<div><h4>From</h4><b>${e(co)}</b>${process.env.COMPANY_ADDRESS ? "<br>" + e(process.env.COMPANY_ADDRESS) : ""}${process.env.COMPANY_PHONE ? "<br>" + e(process.env.COMPANY_PHONE) : ""}<br>${e(process.env.COMPANY_EMAIL || process.env.TO_EMAIL || "")}
<br><br><h4>Reference</h4>${e(deal.title)}${qt.valid_until ? `<br><b${expired ? ' style="color:#b42318"' : ""}>Valid until ${new Date(qt.valid_until + "T00:00").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}${expired ? " (expired)" : ""}</b>` : ""}</div></div>
${badge ? `<p><span class="pill" style="background:${badge[0]}">${badge[1]}</span></p>` : ""}
<table><thead><tr><th>#</th><th>Description</th><th class="r">Qty</th><th class="r">Unit price</th><th class="r">Amount</th></tr></thead><tbody>
${items.map((i, n) => `<tr><td>${n + 1}</td><td>${e(i.description)}</td><td class="r">${i.qty}</td><td class="r">${usd(i.unit_price)}</td><td class="r">${usd(i.qty * i.unit_price)}</td></tr>`).join("")}</tbody></table>
<div class="tot"><div><span>Subtotal</span><span>${usd(t.subtotal)}</span></div>${t.discount ? `<div><span>Discount</span><span>−${usd(t.discount)}</span></div>` : ""}${qt.shipping ? `<div><span>Shipping / handling</span><span>${usd(qt.shipping)}</span></div>` : ""}${t.tax ? `<div><span>Tax (${qt.tax_pct}%)</span><span>${usd(t.tax)}</span></div>` : ""}<div class="g"><span>Total (USD)</span><span>${usd(t.total)}</span></div>
${qt.deposit_pct > 0 ? `<div style="color:#64708f;font-size:.85rem"><span>Deposit to confirm order (${qt.deposit_pct}%)</span><span>${usd(dep)}</span></div>` : ""}</div>
${qt.notes ? `<div class="box"><b>Notes</b>\n${e(qt.notes)}</div>` : ""}${qt.terms ? `<div class="box"><b>Terms &amp; conditions</b>\n${e(qt.terms)}</div>` : ""}
${opts.canAccept && !expired && ["sent", "draft"].includes(qt.status) ? `<div class="cta"><p style="margin:0 0 12px"><b>Happy with this quotation?</b> Accept it online and our team will contact you to arrange the deposit.</p><button class="btn g" id="acc">Accept quotation</button><div id="msg" style="margin-top:10px;font-weight:600"></div></div>
<script>document.getElementById("acc").onclick=async function(){if(!confirm("Accept quotation ${qNumber(qt.id)} for ${usd(t.total)}?"))return;this.disabled=true;var r=await fetch("/api/public/quotes/${e(qt.token)}/accept",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});var j=await r.json();document.getElementById("msg").textContent=r.ok?"Thank you. Your acceptance has been recorded and we will be in touch shortly.":(j.error||"Something went wrong");if(r.ok)setTimeout(function(){location.reload()},1800);else this.disabled=false}</script>` : ""}
${opts.pay || ""}
</div><div class="foot">${e(co)} · Connecting Markets, Creating Value.</div></div></body></html>`;
}

async function publicHandle(req, res, url, getUser, ctx) {
  const html = (code, body) => { res.writeHead(code, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" }); res.end(body); };
  const json = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); };
  let mm;
  try {
    if ((mm = url.pathname.match(/^\/q\/([a-f0-9]{48})$/)) && req.method === "GET") {
      const qt = await one("SELECT * FROM quotes WHERE token=$1", [mm[1]]);
      if (!qt) return html(404, "<h1 style='font-family:sans-serif'>Quotation not found</h1>");
      const deal = await one("SELECT * FROM deals WHERE id=$1", [qt.deal_id]), cust = await one("SELECT * FROM customers WHERE id=$1", [deal.customer_id]);
      const items = await q("SELECT description,qty,unit_price FROM quote_items WHERE quote_id=$1 ORDER BY position", [qt.id]);
      const staff = await getUser(req);
      if (!staff && !qt.viewed_at) { await run("UPDATE quotes SET viewed_at=now() WHERE id=$1", [qt.id]); await ctx.log(qt.deal_id, deal.customer_id, null, "quote", `Customer viewed ${qNumber(qt.id)}`); }
      return html(200, pageHtml(qt, deal, cust, items, { canAccept: !staff, pay: await require("./payments").payBox("q", qt.token) }));
    }
    if ((mm = url.pathname.match(/^\/api\/public\/quotes\/([a-f0-9]{48})\/accept$/)) && req.method === "POST") {
      if (limited(req.socket.remoteAddress)) return json(429, { error: "Too many requests" });
      const qt = await one("SELECT * FROM quotes WHERE token=$1", [mm[1]]);
      if (!qt) return json(404, { error: "Quotation not found" });
      if (!["sent", "draft"].includes(qt.status)) return json(409, { error: qt.status === "accepted" ? "This quotation was already accepted." : "This quotation is no longer open." });
      if (qt.valid_until && new Date(qt.valid_until + "T23:59:59") < new Date()) return json(409, { error: "This quotation has expired. Please contact us for a new one." });
      const cust = await one("SELECT c.name FROM deals d JOIN customers c ON c.id=d.customer_id WHERE d.id=$1", [qt.deal_id]);
      await acceptQuote(ctx, qt.id, { id: null, name: cust.name + " (customer, online)" });
      return json(200, { ok: true });
    }
  } catch (e) { console.error("public quote error:", e); return json(500, { error: "Server error" }); }
  return false;
}

module.exports = { route, dealExtras, financeStats, publicHandle, syncDealValue, qNumber, calc, r2, PAY_METHODS, COST_CATS };
