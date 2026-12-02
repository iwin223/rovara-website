// Stock valuation (weighted average cost, kept per product) and landed cost allocation.
// Everything runs inside a transaction supplied by the caller. Money is integer cents (like the ledger).
//
// Accounting model:
//  - goods received (tracked products):   Dr Inventory / Cr Goods received not invoiced (GRNI)
//  - supplier bill from a PO:             Dr GRNI (tracked lines) or Purchases (untracked lines) / Cr Accounts payable
//  - goods shipped to a customer:         Dr Cost of goods sold – stock / Cr Inventory   (at the current average cost)
//  - landed cost bill (freight, duty…):   Dr Inventory / Cr Accounts payable, then the share that belongs to units already
//                                          sold or not stock-tracked is moved out of Inventory into expense.
//                                          The share for units not yet received stays in Inventory ("deferred") and joins the
//                                          stock value when those units arrive.
const L = require("../finance/ledger");
const FO = require("../finance/ops");
const { bad, HttpError } = require("../errors");
const { toC, fromC } = L;

const EPS = 1e-9, q3 = n => Math.round((Number(n) || 0) * 1000) / 1000;
const pad = (n, w = 4) => String(n).padStart(w, "0");
const poNo = id => "PO-" + pad(id);
const KIND_KEY = { freight: "cogs_freight", customs: "cogs_customs", insurance: "cogs_insurance", inspection: "cogs_inspection", transport: "cogs_transport", other: "cogs_other" };
const KIND_LABEL = { freight: "Freight & shipping", customs: "Customs & duty", insurance: "Cargo insurance", inspection: "Inspection", transport: "Local transport & clearing", other: "Other landed cost", variance: "Price difference on bill", rebate: "Supplier price credit" };
const METHODS = { value: "By value", qty: "By quantity", equal: "Equally per line" };

async function position(db, pid) {
  const r = await db.one("SELECT COALESCE(SUM(qty),0)::float8 q, COALESCE(SUM(value_c),0)::float8 v FROM stock_movements WHERE product_id=$1", [pid]);
  return { qty: r.q, value_c: Math.round(r.v) };
}
const avgCost = (p, pos) => pos.qty > EPS && pos.value_c > 0 ? fromC(pos.value_c) / pos.qty : Number(p.default_cost) || 0;

async function addMovement(db, m) {
  return (await db.one(`INSERT INTO stock_movements(product_id,qty,kind,ref_type,ref_id,note,moved_on,created_by,is_demo,unit_cost,value_c) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [m.pid, m.qty, m.kind, m.ref_type || null, m.ref_id || null, m.note || null, m.date || L.today(), m.user?.id || null, !!m.isDemo, m.unit_cost ?? null, m.value_c])).id;
}
// stock coming in at a known unit cost
async function stockIn(db, m) {
  const value_c = m.value_c ?? toC(m.qty * m.unit_cost);
  await addMovement(db, { ...m, value_c, unit_cost: m.qty ? fromC(value_c) / m.qty : m.unit_cost });
  return value_c;
}
// stock going out at the current average cost; returns what it cost
async function issueOut(db, p, qty, m) {
  const pos = await position(db, p.id), have = Math.max(0, pos.qty), val = Math.max(0, pos.value_c);
  let value;
  if (qty <= have + EPS) value = qty >= have - EPS ? val : Math.round(val * qty / have);
  else value = val + toC((qty - have) * (Number(p.default_cost) || 0));   // sold more than we had on the books: price the shortfall at standard cost
  const unit = qty ? fromC(value) / qty : 0;
  await addMovement(db, { ...m, pid: p.id, qty: -qty, value_c: -value, unit_cost: unit });
  return { value_c: value, unit_cost: unit };
}
const journal = (db, o) => L.post(db, { date: o.date, memo: o.memo, ref: o.ref || null, source: o.source, sourceId: o.sourceId, userId: o.user?.id || null, isDemo: !!o.isDemo, lines: o.lines });

// Give existing stock (from before valuation existed) a value at standard cost and put it on the balance sheet once.
async function backfillValuation(db) {
  const prods = await db.q("SELECT DISTINCT p.* FROM products p JOIN stock_movements m ON m.product_id=p.id WHERE m.value_c IS NULL ORDER BY p.id");
  if (!prods.length) return 0;
  let total = 0, allDemo = true;
  for (const p of prods) {
    const rows = await db.q("SELECT * FROM stock_movements WHERE product_id=$1 ORDER BY moved_on, id", [p.id]); let qty = 0, val = 0;
    for (const r of rows) {
      let v, u;
      if (r.value_c !== null && r.value_c !== undefined) { v = Number(r.value_c); u = r.unit_cost; }
      else if (r.qty > 0) { u = Number(p.default_cost) || 0; v = toC(r.qty * u); }
      else { const a = qty > EPS && val > 0 ? val / qty : toC(Number(p.default_cost) || 0); v = -Math.round(a * -r.qty); if (-r.qty >= qty - EPS && qty > 0) v = -val; u = -r.qty ? fromC(-v) / -r.qty : 0; }
      if (r.value_c === null || r.value_c === undefined) await db.run("UPDATE stock_movements SET unit_cost=$1, value_c=$2 WHERE id=$3", [u, v, r.id]);
      qty += r.qty; val += v;
    }
    if (val > 0) { total += val; if (!p.is_demo) allDemo = false; }
  }
  if (total > 0) await L.post(db, { date: L.today(), memo: "Opening inventory valuation (existing stock at standard cost)", source: "stock_opening", isDemo: allDemo, lines: [{ account: "inventory", debit_c: total }, { account: "opening", credit_c: total }] });
  return total;
}

// ---------------- cost adjustments on a purchase order ----------------
// Landed costs, price differences on a supplier bill and supplier price credits all work the same way: a signed amount is
// shared over PO lines; for stock-tracked lines the share for units on hand changes the stock value, the share for units
// already sold goes to cost of sales, and the share for units not yet received waits (deferred) until they arrive.
function splitCents(total, weights) {
  if (total < 0) return splitCents(-total, weights).map(x => -x);
  const sum = weights.reduce((a, b) => a + b, 0), w = sum > 0 ? weights : weights.map(() => 1), s = sum > 0 ? sum : weights.length;
  const raw = w.map(x => total * x / s), out = raw.map(Math.floor); let left = total - out.reduce((a, b) => a + b, 0);
  raw.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0) { out[i]++; left--; } });
  return out;
}
async function poLines(db, poId) {
  return db.q(`SELECT pl.*, COALESCE((SELECT SUM(g.qty) FROM grn_lines g WHERE g.po_line_id=pl.id),0)::float8 AS received, COALESCE(p.track_stock,false) AS tracked
    FROM po_lines pl LEFT JOIN products p ON p.id=pl.product_id WHERE pl.po_id=$1 ORDER BY pl.position`, [poId]);
}
// what happens to a (signed) amount that belongs to one PO line
async function disposeShare(db, poId, l, a) {
  const it = { po_line_id: l.id, product_id: l.product_id, description: l.description, tracked: l.tracked, qty: l.qty, received: l.received, total_c: a, exp_c: 0, cogs_c: 0, cap_c: 0, defer_c: 0 };
  if (!l.tracked) { it.exp_c = a; return it; }
  const recv = l.received >= l.qty - EPS ? a : Math.round(a * l.received / l.qty); it.defer_c = a - recv;
  if (recv !== 0) {   // units of this product sold since this line first arrived: that share of the amount has already gone to the customer
    const pos = await position(db, l.product_id), first = await db.one("SELECT MIN(id) AS id FROM stock_movements WHERE product_id=$1 AND kind='receipt' AND ref_type='po' AND ref_id=$2", [l.product_id, poId]);
    const iss = first?.id ? Math.max(0, -(await db.one("SELECT COALESCE(SUM(qty),0)::float8 s FROM stock_movements WHERE product_id=$1 AND id>$2 AND kind IN ('delivery','return','adjustment')", [l.product_id, first.id])).s) : 0;
    const have = Math.max(0, pos.qty), frac = have + iss > EPS ? have / (have + iss) : 1; it.cap_c = Math.round(recv * frac); it.cogs_c = recv - it.cap_c;
  }
  return it;
}
// share an amount over the lines (by method), or use explicit per-line amounts
async function planLanded(db, poId, amount_c, method, perLine = null) {
  const po = await db.one("SELECT * FROM purchase_orders WHERE id=$1", [poId]); if (!po) throw new HttpError(404, "Purchase order not found");
  const lines = await poLines(db, poId); if (!lines.length) throw bad("This purchase order has no lines");
  const m = METHODS[method] ? method : "value", shares = perLine ? lines.map(l => perLine.get(l.id) || 0) : splitCents(amount_c, lines.map(l => m === "qty" ? l.qty : m === "equal" ? 1 : l.qty * l.unit_cost)), items = [];
  for (const [i, l] of lines.entries()) items.push(await disposeShare(db, poId, l, shares[i]));
  return { po, items, method: m };
}
const signed = (account, amt, memo, deal) => amt > 0 ? { account, debit_c: amt, memo, deal_id: deal || null } : { account, credit_c: -amt, memo, deal_id: deal || null };

// o: { poId, kind, amount_c (signed total), method, perLine?, fund?: "grni", skipExp?, billId, vendor_id, vendor_name, date, description, source, user, isDemo }
async function applyLanded(db, o) {
  const { po, items, method } = await planLanded(db, o.poId, o.amount_c, o.method, o.perLine), key = KIND_KEY[o.kind] || "cogs_other", date = o.date || L.today(), label = KIND_LABEL[o.kind] || o.kind;
  const lc = (await db.one(`INSERT INTO po_landed_costs(po_id,kind,description,amount_c,method,vendor_id,vendor_name,bill_id,cost_date,source,created_by,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [o.poId, o.kind, o.description || null, o.amount_c, method, o.vendor_id || null, o.vendor_name || null, o.billId || null, date, o.source || "manual", o.user?.id || null, !!o.isDemo])).id;
  const use = items.filter(it => !(o.skipExp && !it.tracked)), net = use.filter(it => it.tracked).reduce((a, it) => a + it.total_c, 0);
  if (o.fund === "grni" && net !== 0) {   // the supplier bill debited GRNI; move the difference to Inventory
    const fj = await journal(db, { date, memo: `${label} on ${poNo(o.poId)}`, ref: poNo(o.poId), source: "po_adjust", sourceId: lc, user: o.user, isDemo: o.isDemo, lines: [signed("inventory", net, label), signed("grni", -net, label)] });
    await db.run("UPDATE po_landed_costs SET fund_journal_id=$1 WHERE id=$2", [fj, lc]);
  }
  const jl = [], expLines = [];
  for (const it of use) {
    await db.run("INSERT INTO po_landed_alloc(landed_id,po_line_id,product_id,total_c,exp_c,cogs_c,cap_c,defer_c) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", [lc, it.po_line_id, it.product_id, it.total_c, it.exp_c, it.cogs_c, it.cap_c, it.defer_c]);
    if (it.exp_c !== 0) { jl.push(signed(key, it.exp_c, `${label} · ${it.description}`.slice(0, 200), po.deal_id)); expLines.push({ idx: jl.length - 1, it }); }
    if (it.cogs_c !== 0) jl.push(signed("cogs_stock", it.cogs_c, `${label} on goods already sold · ${it.description}`.slice(0, 200)));
    if (it.cap_c !== 0) await addMovement(db, { pid: it.product_id, qty: 0, kind: "landed", ref_type: "po", ref_id: o.poId, note: `${label} ${it.cap_c > 0 ? "added to" : "taken off"} cost (${poNo(o.poId)})`, date, user: o.user, isDemo: o.isDemo, value_c: it.cap_c, unit_cost: null });
  }
  const out = jl.reduce((a, l) => a + (l.debit_c || 0) - (l.credit_c || 0), 0);
  if (jl.length) {
    jl.push(signed("inventory", -out, `${label} · ${poNo(o.poId)}`));
    const jid = await journal(db, { date, memo: `${label} on ${poNo(o.poId)}: share to cost of sales`, ref: poNo(o.poId), source: "landed_cost", sourceId: lc, user: o.user, isDemo: o.isDemo, lines: jl });
    const posted = await db.q("SELECT id FROM fin_lines WHERE journal_id=$1 ORDER BY id", [jid]);
    for (const { idx, it } of expLines) if (po.deal_id) {   // keep the CRM deal margin in step
      const cid = (await db.one("INSERT INTO deal_costs(deal_id,category,description,amount,incurred_on,created_by,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id", [po.deal_id, L.KEY_TO_COST_CAT[key], `${label} · ${poNo(o.poId)}`, fromC(it.exp_c), date, o.user?.id || null, !!o.isDemo])).id;
      await db.run("UPDATE fin_lines SET crm_cost_id=$1 WHERE id=$2", [cid, posted[idx].id]);
    }
    await db.run("UPDATE po_landed_costs SET journal_id=$1 WHERE id=$2", [jid, lc]);
  }
  return lc;
}
// undo an adjustment's postings and stock value changes (not its bill / credit, which the caller handles)
async function reverseAdjust(db, lc, user) {
  const allocs = await db.q("SELECT * FROM po_landed_alloc WHERE landed_id=$1", [lc.id]), label = KIND_LABEL[lc.kind] || lc.kind;
  if (allocs.some(a => a.released_c !== 0)) throw bad("Goods were received after this was recorded, so it is already part of the stock value. Record a credit from the supplier instead.");
  if (lc.journal_id) {
    await db.run("DELETE FROM deal_costs WHERE id IN (SELECT crm_cost_id FROM fin_lines WHERE journal_id=$1 AND crm_cost_id IS NOT NULL)", [lc.journal_id]);
    await L.reverse(db, lc.journal_id, { date: L.today(), memo: `Removed ${label} on ${poNo(lc.po_id)}`, userId: user?.id });
  }
  if (lc.fund_journal_id) await L.reverse(db, lc.fund_journal_id, { date: L.today(), memo: `Removed ${label} on ${poNo(lc.po_id)}`, userId: user?.id });
  for (const a of allocs) if (a.cap_c !== 0) await addMovement(db, { pid: a.product_id, qty: 0, kind: "landed", ref_type: "po", ref_id: lc.po_id, note: `${label} removed (${poNo(lc.po_id)})`, user, value_c: -a.cap_c });
  await db.run("UPDATE po_landed_costs SET voided=true WHERE id=$1", [lc.id]);
}
const releasedAny = async (db, lcId) => !!(await db.one("SELECT 1 AS x FROM po_landed_alloc WHERE landed_id=$1 AND released_c<>0 LIMIT 1", [lcId]));

async function createLanded(db, poId, b, user, { isDemo = false } = {}) {
  const po = await db.one("SELECT * FROM purchase_orders WHERE id=$1", [poId]); if (!po) throw new HttpError(404, "Purchase order not found");
  if (["draft", "cancelled"].includes(po.status)) throw bad("Send the purchase order before adding costs to it");
  const kind = KIND_KEY[b.kind] ? b.kind : "freight", amount_c = b.amount_c ?? toC(b.amount); if (!(amount_c > 0)) throw bad("Enter the amount of the cost");
  let vendorName = String(b.vendor_name || "").trim() || null; const vendorId = b.vendor_id ? Number(b.vendor_id) : null;
  if (vendorId) { const v = await db.one("SELECT name,company FROM customers WHERE id=$1", [vendorId]); if (!v) throw bad("Supplier not found"); vendorName = vendorName || v.company || v.name; }
  if (!vendorId && !vendorName) { vendorName = po.supplier_name; }
  const date = L.ymd(b.date) || L.today(), desc = String(b.description || "").trim().slice(0, 200) || KIND_LABEL[kind];
  const billId = await FO.createBill(db, { vendor_id: vendorId || po.supplier_id || null, vendor_name: vendorName, reference: `${poNo(poId)} ${KIND_LABEL[kind]}`, bill_date: date, lines: [{ account: "inventory", amount_c, description: `${desc} (${poNo(poId)})` }] }, user, { isDemo, skipCrmCost: true });
  await db.run("UPDATE fin_bills SET po_id=$1 WHERE id=$2", [poId, billId]);
  return applyLanded(db, { poId, amount_c, kind, description: desc, method: b.method, vendor_id: vendorId, vendor_name: vendorName, billId, date, user, isDemo });
}
async function voidLanded(db, poId, lcId, user) {
  const lc = await db.one("SELECT * FROM po_landed_costs WHERE id=$1 AND po_id=$2", [lcId, poId]); if (!lc) throw new HttpError(404, "Cost not found"); if (lc.voided) throw bad("Already removed");
  if (lc.source !== "manual") throw bad("This was created with the purchase order bill. Void the bill from the purchase order instead.");
  if (await releasedAny(db, lcId)) throw bad("Goods were received after this cost was added, so it is already part of the stock value. Record a credit from the supplier instead.");
  if (lc.bill_id) await FO.voidBill(db, lc.bill_id, user, { viaPO: true });   // refuses if the bill has payments
  await reverseAdjust(db, lc, user);
}
// void a supplier bill that came from a purchase order, undoing the price difference / shipping shares that rode on it
async function voidPOBill(db, poId, billId, user) {
  const bill = await db.one("SELECT * FROM fin_bills WHERE id=$1 AND po_id=$2", [billId, poId]); if (!bill) throw new HttpError(404, "Bill not found");
  const rows = await db.q("SELECT * FROM po_landed_costs WHERE bill_id=$1 AND NOT voided", [billId]);
  for (const lc of rows) if (await releasedAny(db, lc.id)) throw bad("Goods arrived after this bill was entered, so its price difference is already in the stock value. Record a supplier credit instead.");
  await FO.voidBill(db, billId, user, { viaPO: true });
  for (const lc of rows) await reverseAdjust(db, lc, user);
}
// when goods arrive, the deferred amount for those units joins their value (it may be negative for a price credit)
async function releaseLanded(db, poLineId, qty, receivedBefore, lineQty) {
  const allocs = await db.q("SELECT a.* FROM po_landed_alloc a JOIN po_landed_costs c ON c.id=a.landed_id WHERE a.po_line_id=$1 AND NOT c.voided AND a.defer_c<>a.released_c ORDER BY a.id", [poLineId]);
  let total = 0; const unitsLeft = lineQty - receivedBefore;
  for (const a of allocs) {
    const remaining = a.defer_c - a.released_c, rel = qty >= unitsLeft - EPS ? remaining : Math.round(remaining * qty / unitsLeft);
    if (rel !== 0) { await db.run("UPDATE po_landed_alloc SET released_c=released_c+$1 WHERE id=$2", [rel, a.id]); total += rel; }
  }
  return total;
}
async function landedForPO(db, poId) {
  const rows = await db.q(`SELECT c.*, b.status AS bill_status FROM po_landed_costs c LEFT JOIN fin_bills b ON b.id=c.bill_id WHERE c.po_id=$1 ORDER BY c.id`, [poId]);
  for (const r of rows) { r.method_label = METHODS[r.method]; r.kind_label = KIND_LABEL[r.kind] || r.kind; r.allocs = await db.q("SELECT a.*, pl.description FROM po_landed_alloc a JOIN po_lines pl ON pl.id=a.po_line_id WHERE a.landed_id=$1 ORDER BY a.id", [r.id]); }
  return rows;
}

// ---------------- supplier credits for stock ----------------
// mode "return": goods sent back (stock leaves at its average cost; any difference to the credit goes to purchase price variance)
// mode "rebate": a price credit with no goods moving (shared over the PO lines like a negative landed cost)
async function createPOCredit(db, poId, b, user, { isDemo = false } = {}) {
  const po = await db.one("SELECT * FROM purchase_orders WHERE id=$1", [poId]); if (!po) throw new HttpError(404, "Purchase order not found");
  if (["draft", "cancelled"].includes(po.status)) throw bad("Send the purchase order before recording a supplier credit for it");
  const mode = b.mode === "rebate" ? "rebate" : "return", date = L.ymd(b.date) || L.today();
  const bill = b.bill_id ? await db.one("SELECT * FROM fin_bills WHERE id=$1 AND po_id=$2 AND status<>'void'", [Number(b.bill_id), poId])
    : await db.one("SELECT * FROM fin_bills WHERE po_id=$1 AND status<>'void' AND id NOT IN (SELECT bill_id FROM po_landed_costs WHERE bill_id IS NOT NULL AND source='manual') ORDER BY id DESC LIMIT 1", [poId]);
  const pc = (await db.one("INSERT INTO po_credits(po_id,mode,reason,created_by,is_demo) VALUES($1,$2,$3,$4,$5) RETURNING id", [poId, mode, b.reason || null, user?.id || null, isDemo])).id;
  const lines = [], detail = []; let diffC = 0, rebate = null;
  if (mode === "return") {
    const byId = new Map((await poLines(db, poId)).map(l => [l.id, l]));
    for (const r of b.lines || []) {
      const qty = q3(r.qty); if (!(qty > 0)) continue; const l = byId.get(Number(r.po_line_id)); if (!l) throw bad("A line does not belong to this purchase order");
      const back = (await db.one("SELECT COALESCE(SUM(cl.qty),0)::float8 s FROM po_credit_lines cl JOIN po_credits c ON c.id=cl.po_credit_id WHERE cl.po_line_id=$1 AND NOT c.voided AND c.id<>$2", [l.id, pc])).s;
      if (qty > l.received - back + EPS) throw bad(`"${l.description}": only ${q3(l.received - back)} can still be returned.`);
      const unit = r.unit_credit === undefined || r.unit_credit === "" || r.unit_credit === null ? l.unit_cost : Number(r.unit_credit), credit_c = toC(qty * unit); if (!(credit_c > 0)) throw bad(`"${l.description}": enter the credit per unit`);
      if (l.tracked) {
        const pos = await position(db, l.product_id); if (pos.qty < qty - EPS) throw bad(`Only ${q3(pos.qty)} of "${l.description}" is in stock, so that many can be sent back.`);
        const p = await db.one("SELECT * FROM products WHERE id=$1", [l.product_id]);
        const out = await issueOut(db, p, qty, { kind: "supplier_return", ref_type: "po_credit", ref_id: pc, note: `Returned to ${po.supplier_name || "supplier"} (${poNo(poId)})`, date, user, isDemo });
        lines.push({ account: "inventory", amount_c: credit_c, description: `Returned: ${l.description}` }); diffC += credit_c - out.value_c; detail.push({ l, qty, credit_c, value_out: out.value_c });
      } else { lines.push({ account: "cogs_goods", amount_c: credit_c, description: `Returned: ${l.description}` }); detail.push({ l, qty, credit_c, value_out: 0 }); }
    }
    if (!detail.length) throw bad("Enter the quantity to send back for at least one item");
  } else {
    const amount_c = b.amount_c ?? toC(b.amount); if (!(amount_c > 0)) throw bad("Enter the amount of the credit");
    const plan = await planLanded(db, poId, amount_c, b.method), T = plan.items.filter(i => i.tracked).reduce((a, i) => a + i.total_c, 0), U = amount_c - T;
    if (T > 0) lines.push({ account: "inventory", amount_c: T, description: "Supplier price credit" }); if (U > 0) lines.push({ account: "cogs_goods", amount_c: U, description: "Supplier price credit" });
    rebate = { perLine: new Map(plan.items.filter(i => i.tracked).map(i => [i.po_line_id, -i.total_c])), T, method: plan.method };
  }
  const sc = await FO.createSupplierCredit(db, { bill_id: bill?.id || null, vendor_id: po.supplier_id, vendor_name: po.supplier_name, deal_id: po.deal_id, reference: b.reference || poNo(poId), date, reason: b.reason || (mode === "return" ? "Goods returned to supplier" : "Supplier price credit"), lines }, user, { isDemo });
  await db.run("UPDATE po_credits SET credit_id=$1 WHERE id=$2", [sc, pc]);
  if (mode === "return") {
    for (const d of detail) await db.run("INSERT INTO po_credit_lines(po_credit_id,po_line_id,product_id,qty,credit_c,value_out_c) VALUES($1,$2,$3,$4,$5,$6)", [pc, d.l.id, d.l.product_id, d.qty, d.credit_c, d.value_out]);
    if (diffC !== 0) {   // credit was more (or less) than the stock was carried at
      const jid = await journal(db, { date, memo: `Purchase price variance on goods returned (${poNo(poId)})`, ref: poNo(poId), source: "po_return", sourceId: pc, user, isDemo, lines: [signed("inventory", diffC, "Return difference"), signed("cogs_ppv", -diffC, "Return difference")] });
      await db.run("UPDATE po_credits SET adj_journal_id=$1 WHERE id=$2", [jid, pc]);
    }
  } else if (rebate.T > 0) {
    const lid = await applyLanded(db, { poId, kind: "rebate", description: "Supplier price credit", amount_c: -rebate.T, perLine: rebate.perLine, skipExp: true, vendor_id: po.supplier_id, vendor_name: po.supplier_name, date, source: "rebate", user, isDemo });
    await db.run("UPDATE po_credits SET landed_id=$1 WHERE id=$2", [lid, pc]);
  }
  return { id: pc, credit_id: sc };
}
async function voidPOCredit(db, poId, pcId, user) {
  const pc = await db.one("SELECT * FROM po_credits WHERE id=$1 AND po_id=$2", [pcId, poId]); if (!pc) throw new HttpError(404, "Credit not found"); if (pc.voided) throw bad("Already voided");
  const lc = pc.landed_id ? await db.one("SELECT * FROM po_landed_costs WHERE id=$1", [pc.landed_id]) : null;
  if (lc && await releasedAny(db, lc.id)) throw bad("Goods were received after this credit was recorded, so it is already part of the stock value.");
  await db.run("UPDATE po_credits SET voided=true WHERE id=$1", [pcId]);
  await FO.voidSupplierCredit(db, pc.credit_id, user, { viaPO: true });   // refuses if a refund was received
  for (const m of await db.q("SELECT * FROM stock_movements WHERE ref_type='po_credit' AND ref_id=$1 AND kind='supplier_return'", [pcId]))
    await addMovement(db, { pid: m.product_id, qty: -m.qty, value_c: -Number(m.value_c || 0), unit_cost: m.unit_cost, kind: "return", ref_type: "po_credit", ref_id: pcId, note: `Supplier credit voided (${poNo(poId)})`, user });
  if (pc.adj_journal_id) await L.reverse(db, pc.adj_journal_id, { date: L.today(), memo: `Voided supplier credit on ${poNo(poId)}`, userId: user?.id });
  if (lc) await reverseAdjust(db, lc, user);
}
async function creditsForPO(db, poId) {
  const rows = await db.q(`SELECT c.*, s.total_c, s.status AS credit_status, s.credit_date, s.reference FROM po_credits c LEFT JOIN fin_supplier_credits s ON s.id=c.credit_id WHERE c.po_id=$1 ORDER BY c.id`, [poId]);
  for (const r of rows) { r.number = r.credit_id ? "SC-" + pad(r.credit_id) : null; r.lines = await db.q("SELECT cl.*, pl.description FROM po_credit_lines cl JOIN po_lines pl ON pl.id=cl.po_line_id WHERE cl.po_credit_id=$1", [r.id]); }
  return rows;
}

// ---------------- valuation report ----------------
async function valuation(db) {
  const rows = await db.q(`SELECT p.id, p.sku, p.name, p.division, p.category, p.unit, p.default_cost, p.default_price, p.active,
    COALESCE(SUM(m.qty),0)::float8 AS qty, COALESCE(SUM(m.value_c),0)::float8 AS value_c FROM products p LEFT JOIN stock_movements m ON m.product_id=p.id
    WHERE p.track_stock GROUP BY p.id ORDER BY p.name`);
  const items = rows.map(r => ({ ...r, value_c: Math.round(r.value_c), avg_cost: r.qty > EPS && r.value_c > 0 ? r.value_c / 100 / r.qty : r.default_cost, retail_c: Math.round(Math.max(0, r.qty) * r.default_price * 100) }))
    .filter(r => r.active || Math.abs(r.qty) > EPS).map(r => ({ ...r, margin_pct: r.default_price > 0 ? Math.round((1 - r.avg_cost / r.default_price) * 1000) / 10 : null }));
  const sub = items.reduce((a, r) => a + r.value_c, 0), retail = items.reduce((a, r) => a + r.retail_c, 0);
  const gl = async key => { const r = await db.one("SELECT COALESCE(SUM(l.debit_c-l.credit_c),0)::bigint b FROM fin_lines l JOIN fin_accounts a ON a.id=l.account_id WHERE a.system_key=$1", [key]); return Number(r.b); };
  const deferred = Number((await db.one("SELECT COALESCE(SUM(a.defer_c-a.released_c),0)::bigint s FROM po_landed_alloc a JOIN po_landed_costs c ON c.id=a.landed_id WHERE NOT c.voided")).s);
  const glInv = await gl("inventory"), grni = -(await gl("grni"));
  return { items, totals: { value_c: sub, retail_c: retail, units: items.reduce((a, r) => a + Math.max(0, r.qty), 0) }, reconcile: { stock_value_c: sub, deferred_landed_c: deferred, subledger_c: sub + deferred, gl_inventory_c: glInv, diff_c: glInv - (sub + deferred), grni_c: grni } };
}

module.exports = { KIND_KEY, KIND_LABEL, METHODS, position, avgCost, addMovement, stockIn, issueOut, journal, backfillValuation, planLanded, applyLanded, createLanded, voidLanded, voidPOBill, releaseLanded, landedForPO, createPOCredit, voidPOCredit, creditsForPO, valuation, q3 };
