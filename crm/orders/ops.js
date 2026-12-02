// Order management logic: customer orders, purchase orders, goods received, deliveries and stock.
// Everything here runs inside a transaction supplied by the caller (finance ledger.tx). CRM side effects (deal stage,
// customer shipment updates) are applied afterwards by routes.js so a rolled-back order never touches the deal.
const crypto = require("crypto");
const L = require("../finance/ledger");
const FO = require("../finance/ops");
const ST = require("./stock");
const { bad, HttpError } = require("../errors");

const pad = (n, w = 4) => String(n).padStart(w, "0");
const soNo = id => "SO-" + pad(id), poNo = id => "PO-" + pad(id), dnNo = id => "DN-" + pad(id), grnNo = id => "GRN-" + pad(id);
const r2 = n => Math.round((Number(n) || 0) * 100) / 100, q3 = n => Math.round((Number(n) || 0) * 1000) / 1000;
const EPS = 1e-9, today = L.today, ymd = L.ymd;
const DIVISIONS = ["Motors", "Homes", "Technology", "Trading"];

function calcOrder(lines, h) {
  const subtotal = r2(lines.reduce((a, l) => a + l.qty * l.unit_price, 0)), discount = Math.min(r2(h.discount), subtotal), tax = r2((subtotal - discount) * (Number(h.tax_pct) || 0) / 100), shipping = r2(h.shipping);
  return { subtotal, discount, tax, shipping, total: r2(subtotal - discount + shipping + tax) };
}
async function cleanLines(db, raw) {
  const out = [];
  for (const l of Array.isArray(raw) ? raw : []) {
    let desc = String(l.description || "").trim().slice(0, 300), pid = l.product_id ? Number(l.product_id) : null, price = Math.max(0, Number(l.unit_price) || 0), cost = Math.max(0, Number(l.unit_cost) || 0);
    if (pid) { const p = await db.one("SELECT * FROM products WHERE id=$1", [pid]); if (!p) throw bad("Product not found"); if (!desc) desc = p.name; if (l.unit_price === undefined || l.unit_price === "") price = p.default_price; if (l.unit_cost === undefined || l.unit_cost === "") cost = p.default_cost; }
    const qty = q3(l.qty); if (!desc || !(qty > 0)) continue;
    out.push({ id: l.id ? Number(l.id) : null, product_id: pid, description: desc, qty, unit_price: r2(price), unit_cost: r2(cost) });
  }
  if (!out.length) throw bad("Add at least one item with a quantity");
  if (out.length > 100) throw bad("Too many lines");
  return out;
}
async function event(db, orderId, type, text, userId, { isDemo = false, at = null } = {}) {
  await db.run("INSERT INTO order_events(order_id,type,text,user_id,is_demo,created_at) VALUES($1,$2,$3,$4,$5,COALESCE($6,now()))", [orderId, type, text, userId || null, isDemo, at]);
}
const onHand = async (db, pid) => (await db.one("SELECT COALESCE(SUM(qty),0)::float8 s FROM stock_movements WHERE product_id=$1", [pid])).s;

async function lineStats(db, orderId) {
  const rows = await db.q(`SELECT l.id,
    COALESCE((SELECT SUM(dl.qty) FROM delivery_lines dl JOIN deliveries d ON d.id=dl.delivery_id WHERE dl.order_line_id=l.id AND d.status IN ('shipped','delivered')),0)::float8 AS shipped,
    COALESCE((SELECT SUM(dl.qty) FROM delivery_lines dl JOIN deliveries d ON d.id=dl.delivery_id WHERE dl.order_line_id=l.id AND d.status='delivered'),0)::float8 AS delivered,
    COALESCE((SELECT SUM(dl.qty) FROM delivery_lines dl JOIN deliveries d ON d.id=dl.delivery_id WHERE dl.order_line_id=l.id AND d.status='pending'),0)::float8 AS pending,
    COALESCE((SELECT SUM(pl.qty) FROM po_lines pl JOIN purchase_orders p ON p.id=pl.po_id WHERE pl.order_line_id=l.id AND p.status<>'cancelled'),0)::float8 AS po_qty,
    COALESCE((SELECT SUM(g.qty) FROM grn_lines g JOIN po_lines pl ON pl.id=g.po_line_id JOIN purchase_orders p ON p.id=pl.po_id WHERE pl.order_line_id=l.id AND p.status<>'cancelled'),0)::float8 AS received
    FROM order_lines l WHERE l.order_id=$1`, [orderId]);
  return Object.fromEntries(rows.map(r => [r.id, r]));
}

// ---------------- orders ----------------
async function createOrder(db, b, user, { isDemo = false } = {}) {
  let deal = null, quote = null;
  if (b.deal_id) {
    deal = await db.one("SELECT * FROM deals WHERE id=$1", [Number(b.deal_id)]); if (!deal) throw bad("Deal not found");
    const ex = await db.one("SELECT id FROM orders WHERE deal_id=$1 AND status<>'cancelled'", [deal.id]); if (ex) throw bad(`This deal already has an order (${soNo(ex.id)}).`);
  }
  if (b.quote_id) quote = await db.one("SELECT * FROM quotes WHERE id=$1", [Number(b.quote_id)]);
  else if (deal && !(b.lines || []).length) quote = await db.one("SELECT * FROM quotes WHERE deal_id=$1 AND status='accepted' ORDER BY id DESC LIMIT 1", [deal.id]);
  const customerId = Number(b.customer_id) || deal?.customer_id; if (!customerId) throw bad("Choose a customer");
  if (!await db.one("SELECT 1 AS x FROM customers WHERE id=$1", [customerId])) throw bad("Customer not found");
  let lines;
  if ((b.lines || []).length) lines = await cleanLines(db, b.lines);
  else if (quote) lines = await cleanLines(db, (await db.q("SELECT product_id,description,qty,unit_price,unit_cost FROM quote_items WHERE quote_id=$1 ORDER BY position", [quote.id])));
  else throw bad("Add at least one item");
  const h = { discount: b.discount ?? quote?.discount ?? 0, shipping: b.shipping ?? quote?.shipping ?? 0, tax_pct: b.tax_pct ?? quote?.tax_pct ?? 0 }, t = calcOrder(lines, h);
  const id = (await db.one(`INSERT INTO orders(deal_id,customer_id,quote_id,status,order_date,required_date,ship_to,notes,owner_id,discount,shipping,tax_pct,subtotal,total,created_by,created_at,is_demo)
    VALUES($1,$2,$3,'draft',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,COALESCE($15,now()),$16) RETURNING id`,
    [deal?.id || null, customerId, quote?.id || null, ymd(b.order_date) || today(), ymd(b.required_date), b.ship_to || null, b.notes || null, b.owner_id ? Number(b.owner_id) : (deal?.owner_id || user?.id || null), t.discount, t.shipping, Number(h.tax_pct) || 0, t.subtotal, t.total, user?.id || null, b.created_at || null, isDemo])).id;
  let pos = 0; for (const l of lines) await db.run("INSERT INTO order_lines(order_id,position,product_id,description,qty,unit_price,unit_cost) VALUES($1,$2,$3,$4,$5,$6,$7)", [id, ++pos, l.product_id, l.description, l.qty, l.unit_price, l.unit_cost]);
  await event(db, id, "created", quote ? `Order created from ${"QT-" + pad(quote.id)}` : "Order created", user?.id, { isDemo, at: b.created_at });
  if (b.confirm) await confirmOrder(db, id, user, { isDemo, at: b.confirmed_at });
  return id;
}

async function updateOrder(db, id, b, user) {
  const o = await db.one("SELECT * FROM orders WHERE id=$1", [id]); if (!o) throw new HttpError(404, "Order not found");
  if (["cancelled", "completed"].includes(o.status)) throw new HttpError(409, `A ${o.status} order can't be edited`);
  let lines = null;
  if (Array.isArray(b.lines)) {
    lines = await cleanLines(db, b.lines); const st = await lineStats(db, id), existing = await db.q("SELECT id FROM order_lines WHERE order_id=$1", [id]), keep = new Set(lines.filter(l => l.id).map(l => l.id));
    for (const l of lines) if (l.id) { const s = st[l.id]; if (!s) throw bad("A line does not belong to this order"); if (l.qty < s.shipped + s.pending - EPS) throw bad(`"${l.description}": the quantity can't be lower than what is already shipped or in a delivery (${q3(s.shipped + s.pending)}).`); }
    for (const e of existing) if (!keep.has(e.id)) { const s = st[e.id]; if (s.shipped + s.pending > 0) throw bad("A line that is already in a delivery can't be removed. Cancel the delivery first."); }
    for (const e of existing) if (!keep.has(e.id)) await db.run("DELETE FROM order_lines WHERE id=$1", [e.id]);
    let pos = 0; for (const l of lines) { pos++; if (l.id) await db.run("UPDATE order_lines SET position=$1, product_id=$2, description=$3, qty=$4, unit_price=$5, unit_cost=$6 WHERE id=$7", [pos, l.product_id, l.description, l.qty, l.unit_price, l.unit_cost, l.id]); else await db.run("INSERT INTO order_lines(order_id,position,product_id,description,qty,unit_price,unit_cost) VALUES($1,$2,$3,$4,$5,$6,$7)", [id, pos, l.product_id, l.description, l.qty, l.unit_price, l.unit_cost]); }
  }
  const cur = lines || (await db.q("SELECT qty, unit_price FROM order_lines WHERE order_id=$1", [id])).map(l => ({ qty: l.qty, unit_price: l.unit_price }));
  const h = { discount: "discount" in b ? b.discount : o.discount, shipping: "shipping" in b ? b.shipping : o.shipping, tax_pct: "tax_pct" in b ? b.tax_pct : o.tax_pct }, t = calcOrder(cur, h);
  await db.run(`UPDATE orders SET required_date=$1, ship_to=$2, notes=$3, owner_id=$4, order_date=$5, discount=$6, shipping=$7, tax_pct=$8, subtotal=$9, total=$10 WHERE id=$11`,
    ["required_date" in b ? ymd(b.required_date) : o.required_date, "ship_to" in b ? (b.ship_to || null) : o.ship_to, "notes" in b ? (b.notes || null) : o.notes, "owner_id" in b ? (b.owner_id ? Number(b.owner_id) : null) : o.owner_id, ymd(b.order_date) || o.order_date, t.discount, t.shipping, Number(h.tax_pct) || 0, t.subtotal, t.total, id]);
  await event(db, id, "edited", "Order details edited", user?.id); await refreshOrder(db, id, user);
}

async function confirmOrder(db, id, user, { isDemo = false, at = null } = {}) {
  const o = await db.one("SELECT * FROM orders WHERE id=$1", [id]); if (!o) throw new HttpError(404, "Order not found"); if (o.status !== "draft") throw new HttpError(409, "This order is already confirmed");
  await db.run("UPDATE orders SET status='confirmed', confirmed_at=COALESCE($1,now()) WHERE id=$2", [at, id]);
  await event(db, id, "status", "Order confirmed", user?.id, { isDemo, at }); await refreshOrder(db, id, user, { isDemo, at });
}
async function cancelOrder(db, id, reason, user) {
  const o = await db.one("SELECT * FROM orders WHERE id=$1", [id]); if (!o) throw new HttpError(404, "Order not found"); if (o.status === "cancelled") throw bad("Already cancelled");
  const st = await lineStats(db, id); if (Object.values(st).some(s => s.shipped > 0)) throw bad("Goods have already been shipped on this order, so it can't be cancelled. Cancel or reverse the deliveries first.");
  await db.run("UPDATE deliveries SET status='cancelled' WHERE order_id=$1 AND status='pending'", [id]);
  await db.run("UPDATE orders SET status='cancelled', cancel_reason=$1 WHERE id=$2", [reason || null, id]);
  await event(db, id, "status", `Order cancelled${reason ? ": " + reason : ""}`, user?.id);
}
async function completeOrder(db, id, user) {
  const o = await db.one("SELECT * FROM orders WHERE id=$1", [id]); if (!o) throw new HttpError(404, "Order not found"); if (o.status !== "delivered") throw bad("Only fully delivered orders can be completed");
  await db.run("UPDATE orders SET status='completed' WHERE id=$1", [id]); await event(db, id, "status", "Order completed", user?.id);
}
async function reopenOrder(db, id, user) {
  const o = await db.one("SELECT * FROM orders WHERE id=$1", [id]); if (!o || o.status !== "completed") throw bad("Only completed orders can be reopened");
  await db.run("UPDATE orders SET status='delivered' WHERE id=$1", [id]); await event(db, id, "status", "Order reopened", user?.id);
}

// work out where the order is in its life from what has been sourced, shipped and delivered
async function refreshOrder(db, id, user, { isDemo = false, at = null } = {}) {
  const o = await db.one("SELECT * FROM orders WHERE id=$1", [id]); if (!o || ["draft", "cancelled", "completed"].includes(o.status)) return o && o.status;
  const lines = await db.q("SELECT * FROM order_lines WHERE order_id=$1", [id]), st = await lineStats(db, id);
  const full = (f, l) => st[l.id][f] >= l.qty - EPS, allDelivered = lines.length && lines.every(l => full("delivered", l)), allShipped = lines.length && lines.every(l => full("shipped", l)), anyShipped = lines.some(l => st[l.id].shipped > 0);
  let status;
  if (allDelivered) status = "delivered"; else if (allShipped) status = "shipped"; else if (anyShipped) status = "partial";
  else {
    let ready = true, openPO = false;
    for (const l of lines) { const s = st[l.id], need = l.qty - s.shipped; let have = s.received; if (have < need - EPS && l.product_id) { const p = await db.one("SELECT track_stock FROM products WHERE id=$1", [l.product_id]); if (p && p.track_stock) have += Math.max(0, await onHand(db, l.product_id)); } if (have < need - EPS) ready = false; if (s.po_qty > s.received + EPS) openPO = true; }
    status = ready ? "ready" : openPO ? "processing" : "confirmed";
  }
  if (status !== o.status) {
    await db.run("UPDATE orders SET status=$1, delivered_at=CASE WHEN $1='delivered' THEN COALESCE($3,now()) ELSE delivered_at END WHERE id=$2", [status, id, at]);
    await event(db, id, "status", `Status: ${o.status} → ${status}`, user?.id, { isDemo, at });
  }
  return status;
}

// ---------------- purchase orders ----------------
async function createPO(db, b, user, { isDemo = false } = {}) {
  let order = null; if (b.order_id) { order = await db.one("SELECT * FROM orders WHERE id=$1", [Number(b.order_id)]); if (!order) throw bad("Order not found"); }
  const lines = [];
  for (const l of Array.isArray(b.lines) ? b.lines : []) {
    const qty = q3(l.qty); let desc = String(l.description || "").trim().slice(0, 300), pid = l.product_id ? Number(l.product_id) : null, cost = Math.max(0, Number(l.unit_cost) || 0), olid = l.order_line_id ? Number(l.order_line_id) : null;
    if (pid) { const p = await db.one("SELECT * FROM products WHERE id=$1", [pid]); if (!p) throw bad("Product not found"); if (!desc) desc = p.name; if (l.unit_cost === undefined || l.unit_cost === "") cost = p.default_cost; }
    if (olid) { const ol = await db.one("SELECT * FROM order_lines WHERE id=$1", [olid]); if (!ol || !order || ol.order_id !== order.id) throw bad("A line does not belong to the chosen order"); if (!desc) desc = ol.description; if (!pid) pid = ol.product_id;
      const st = (await lineStats(db, order.id))[olid]; if (qty > ol.qty - st.po_qty + EPS) throw bad(`"${ol.description}": only ${q3(Math.max(0, ol.qty - st.po_qty))} is not yet on a purchase order.`); }
    if (!desc || !(qty > 0)) continue; lines.push({ order_line_id: olid, product_id: pid, description: desc, qty, unit_cost: r2(cost) });
  }
  if (!lines.length) throw bad("Add at least one line with a quantity");
  let supplierName = String(b.supplier_name || "").trim() || null, supplierId = b.supplier_id ? Number(b.supplier_id) : null;
  if (supplierId) { const s = await db.one("SELECT name,company FROM customers WHERE id=$1", [supplierId]); if (!s) throw bad("Supplier not found"); supplierName = supplierName || s.company || s.name; }
  if (!supplierName) throw bad("Choose or type the supplier");
  const shipping = r2(b.shipping_cost), total = r2(lines.reduce((a, l) => a + l.qty * l.unit_cost, 0) + shipping);
  const id = (await db.one(`INSERT INTO purchase_orders(supplier_id,supplier_name,order_id,deal_id,status,po_date,expected_date,deliver_to,shipping_cost,notes,total,created_by,created_at,is_demo)
    VALUES($1,$2,$3,$4,'draft',$5,$6,$7,$8,$9,$10,$11,COALESCE($12,now()),$13) RETURNING id`, [supplierId, supplierName, order?.id || null, order?.deal_id || (b.deal_id ? Number(b.deal_id) : null), ymd(b.po_date) || today(), ymd(b.expected_date), b.deliver_to || null, shipping, b.notes || null, total, user?.id || null, b.created_at || null, isDemo])).id;
  let pos = 0; for (const l of lines) await db.run("INSERT INTO po_lines(po_id,position,product_id,order_line_id,description,qty,unit_cost) VALUES($1,$2,$3,$4,$5,$6,$7)", [id, ++pos, l.product_id, l.order_line_id, l.description, l.qty, l.unit_cost]);
  if (order) { await event(db, order.id, "po", `Purchase order ${poNo(id)} raised with ${supplierName}`, user?.id, { isDemo, at: b.created_at }); await refreshOrder(db, order.id, user, { isDemo, at: b.created_at }); }
  return id;
}
async function updatePO(db, id, b) {
  const po = await db.one("SELECT * FROM purchase_orders WHERE id=$1", [id]); if (!po) throw new HttpError(404, "Purchase order not found"); if (po.status !== "draft") throw new HttpError(409, "Only draft purchase orders can be edited");
  const shipping = "shipping_cost" in b ? r2(b.shipping_cost) : po.shipping_cost; let total = null;
  if (Array.isArray(b.lines)) {
    const cur = await db.q("SELECT * FROM po_lines WHERE po_id=$1", [id]), byId = new Map(cur.map(l => [l.id, l])), keep = new Set(); let sum = 0;
    for (const l of b.lines) { const qty = q3(l.qty), cost = r2(l.unit_cost), lid = Number(l.id); if (!(qty > 0)) continue; const ex = byId.get(lid); if (!ex) continue; keep.add(lid); sum += qty * cost; await db.run("UPDATE po_lines SET qty=$1, unit_cost=$2, description=COALESCE($3,description) WHERE id=$4", [qty, cost, l.description ? String(l.description).slice(0, 300) : null, lid]); }
    if (!keep.size) throw bad("A purchase order needs at least one line"); for (const l of cur) if (!keep.has(l.id)) await db.run("DELETE FROM po_lines WHERE id=$1", [l.id]); total = r2(sum + shipping);
  } else total = r2((await db.one("SELECT COALESCE(SUM(qty*unit_cost),0)::float8 s FROM po_lines WHERE po_id=$1", [id])).s + shipping);
  await db.run("UPDATE purchase_orders SET supplier_name=COALESCE($1,supplier_name), expected_date=$2, deliver_to=$3, shipping_cost=$4, notes=$5, total=$6 WHERE id=$7",
    [b.supplier_name ? String(b.supplier_name).trim() : null, "expected_date" in b ? ymd(b.expected_date) : po.expected_date, "deliver_to" in b ? b.deliver_to || null : po.deliver_to, shipping, "notes" in b ? b.notes || null : po.notes, total, id]);
}
async function setPOStatus(db, id, to, user) {
  const po = await db.one("SELECT * FROM purchase_orders WHERE id=$1", [id]); if (!po) throw new HttpError(404, "Purchase order not found");
  const rules = { sent: ["draft"], confirmed: ["sent"], cancelled: ["draft", "sent", "confirmed"] };
  if (!rules[to].includes(po.status)) throw new HttpError(409, `A ${po.status} purchase order can't move to ${to}`);
  if (to === "cancelled" && (await db.one("SELECT COALESCE(SUM(g.qty),0)::float8 s FROM grn_lines g JOIN po_lines pl ON pl.id=g.po_line_id WHERE pl.po_id=$1", [id])).s > 0) throw bad("Goods have already been received on this purchase order.");
  await db.run("UPDATE purchase_orders SET status=$1, sent_at=CASE WHEN $1='sent' THEN now() ELSE sent_at END WHERE id=$2", [to, id]);
  if (po.order_id) { await event(db, po.order_id, "po", `${poNo(id)} ${to === "sent" ? "sent to the supplier" : to}`, user?.id); await refreshOrder(db, po.order_id, user); }
}
async function receiveGoods(db, poId, b, user, { isDemo = false } = {}) {
  const po = await db.one("SELECT * FROM purchase_orders WHERE id=$1", [poId]); if (!po) throw new HttpError(404, "Purchase order not found");
  if (!["sent", "confirmed", "partial"].includes(po.status)) throw new HttpError(409, po.status === "draft" ? "Send the purchase order to the supplier before receiving goods" : `This purchase order is ${po.status}`);
  const lines = await db.q(`SELECT pl.*, COALESCE((SELECT SUM(qty) FROM grn_lines g WHERE g.po_line_id=pl.id),0)::float8 AS received FROM po_lines pl WHERE pl.po_id=$1`, [poId]), by = new Map(lines.map(l => [l.id, l])), items = [];
  for (const r of b.lines || []) { const qty = q3(r.qty); if (!(qty > 0)) continue; const l = by.get(Number(r.po_line_id)); if (!l) throw bad("A line does not belong to this purchase order"); if (qty > l.qty - l.received + EPS) throw bad(`"${l.description}": only ${q3(l.qty - l.received)} is still expected.`); items.push({ l, qty }); }
  if (!items.length) throw bad("Enter the quantity received for at least one line");
  const d = ymd(b.received_on) || today();
  const grn = (await db.one("INSERT INTO goods_receipts(po_id,received_on,note,received_by,is_demo) VALUES($1,$2,$3,$4,$5) RETURNING id", [poId, d, b.note || null, user?.id || null, isDemo])).id;
  let goodsC = 0;
  for (const { l, qty } of items) {
    await db.run("INSERT INTO grn_lines(grn_id,po_line_id,qty) VALUES($1,$2,$3)", [grn, l.id, qty]);
    if (l.product_id) {
      const p = await db.one("SELECT track_stock FROM products WHERE id=$1", [l.product_id]);
      if (p && p.track_stock) {   // stock value = goods at PO cost + any landed cost already waiting for these units
        const goods = L.toC(qty * l.unit_cost), landed = await ST.releaseLanded(db, l.id, qty, l.received, l.qty); goodsC += goods;
        await ST.stockIn(db, { pid: l.product_id, qty, value_c: goods + landed, kind: "receipt", ref_type: "po", ref_id: poId, note: `${grnNo(grn)} from ${po.supplier_name || "supplier"}`, date: d, user, isDemo });
      }
    }
  }
  if (goodsC > 0) { const jid = await ST.journal(db, { date: d, memo: `Goods received ${grnNo(grn)} on ${poNo(poId)}${po.supplier_name ? " from " + po.supplier_name : ""}`, ref: poNo(poId), source: "goods_receipt", sourceId: grn, user, isDemo, lines: [{ account: "inventory", debit_c: goodsC }, { account: "grni", credit_c: goodsC }] }); await db.run("UPDATE goods_receipts SET journal_id=$1 WHERE id=$2", [jid, grn]); }
  const after = await db.q(`SELECT pl.qty, COALESCE((SELECT SUM(qty) FROM grn_lines g WHERE g.po_line_id=pl.id),0)::float8 AS received FROM po_lines pl WHERE pl.po_id=$1`, [poId]);
  const done = after.every(l => l.received >= l.qty - EPS); await db.run("UPDATE purchase_orders SET status=$1 WHERE id=$2", [done ? "received" : "partial", poId]);
  if (po.order_id) { await event(db, po.order_id, "po", `Goods received on ${poNo(poId)} (${grnNo(grn)})${done ? ": complete" : ": partial"}`, user?.id, { isDemo, at: d + "T12:00:00Z" }); await refreshOrder(db, po.order_id, user, { isDemo, at: d + "T12:00:00Z" }); }
  return { grn, complete: done };
}

// ---------------- deliveries ----------------
async function createDelivery(db, orderId, b, user, { isDemo = false } = {}) {
  const o = await db.one("SELECT * FROM orders WHERE id=$1", [orderId]); if (!o) throw new HttpError(404, "Order not found");
  if (!["confirmed", "processing", "ready", "partial"].includes(o.status)) throw new HttpError(409, o.status === "draft" ? "Confirm the order before delivering" : `A ${o.status} order can't get a new delivery`);
  const st = await lineStats(db, orderId), lines = await db.q("SELECT * FROM order_lines WHERE order_id=$1", [orderId]), by = new Map(lines.map(l => [l.id, l])), items = [];
  for (const r of b.lines || []) { const qty = q3(r.qty); if (!(qty > 0)) continue; const l = by.get(Number(r.order_line_id)); if (!l) throw bad("A line does not belong to this order"); const s = st[l.id]; if (qty > l.qty - s.shipped - s.pending + EPS) throw bad(`"${l.description}": only ${q3(l.qty - s.shipped - s.pending)} is left to deliver.`); items.push({ l, qty }); }
  if (!items.length) throw bad("Choose at least one item and quantity to deliver");
  const id = (await db.one("INSERT INTO deliveries(order_id,status,carrier,tracking_ref,ship_to,ship_date,created_by,created_at,is_demo) VALUES($1,'pending',$2,$3,$4,$5,$6,COALESCE($7,now()),$8) RETURNING id", [orderId, b.carrier || null, b.tracking_ref || null, b.ship_to || o.ship_to || null, ymd(b.ship_date), user?.id || null, b.created_at || null, isDemo])).id;
  for (const { l, qty } of items) await db.run("INSERT INTO delivery_lines(delivery_id,order_line_id,qty) VALUES($1,$2,$3)", [id, l.id, qty]);
  await event(db, orderId, "delivery", `Delivery ${dnNo(id)} prepared`, user?.id, { isDemo, at: b.created_at });
  if (b.ship) await shipDelivery(db, id, b, user, { isDemo });
  return id;
}
async function shipDelivery(db, id, b, user, { isDemo = false } = {}) {
  const d = await db.one("SELECT * FROM deliveries WHERE id=$1", [id]); if (!d) throw new HttpError(404, "Delivery not found"); if (d.status !== "pending") throw new HttpError(409, `This delivery is already ${d.status}`);
  const lines = await db.q("SELECT dl.qty, ol.product_id, ol.description FROM delivery_lines dl JOIN order_lines ol ON ol.id=dl.order_line_id WHERE dl.delivery_id=$1", [id]), when = ymd(b.ship_date) || d.ship_date || today();
  for (const l of lines) if (l.product_id) { const p = await db.one("SELECT track_stock,name FROM products WHERE id=$1", [l.product_id]); if (p && p.track_stock) { const have = await onHand(db, l.product_id); if (have < l.qty - EPS && !b.force) throw bad(`Not enough stock of ${p.name}: ${q3(have)} on hand, ${q3(l.qty)} needed.`); } }
  let cogsC = 0;   // cost of the stock leaving, at its average cost
  for (const l of lines) if (l.product_id) { const p = await db.one("SELECT * FROM products WHERE id=$1", [l.product_id]); if (p && p.track_stock) cogsC += (await ST.issueOut(db, p, l.qty, { kind: "delivery", ref_type: "delivery", ref_id: id, note: `${dnNo(id)} shipped`, date: when, user, isDemo })).value_c; }
  if (cogsC > 0) {
    const ord = await db.one("SELECT deal_id FROM orders WHERE id=$1", [d.order_id]);
    const jid = await ST.journal(db, { date: when, memo: `Cost of goods shipped ${dnNo(id)} (${soNo(d.order_id)})`, ref: dnNo(id), source: "delivery", sourceId: id, user, isDemo, lines: [{ account: "cogs_stock", debit_c: cogsC, deal_id: ord?.deal_id || null, memo: `${dnNo(id)} stock issued` }, { account: "inventory", credit_c: cogsC, memo: dnNo(id) }] });
    if (ord?.deal_id) {   // the CRM deal margin picks up the cost of the goods that were shipped
      const cid = (await db.one("INSERT INTO deal_costs(deal_id,category,description,amount,incurred_on,created_by,is_demo) VALUES($1,'Supplier / purchase',$2,$3,$4,$5,$6) RETURNING id", [ord.deal_id, `Cost of goods shipped ${dnNo(id)}`, L.fromC(cogsC), when, user?.id || null, isDemo])).id;
      await db.run("UPDATE fin_lines SET crm_cost_id=$1 WHERE journal_id=$2 AND debit_c>0", [cid, jid]);
    }
    await db.run("UPDATE deliveries SET cogs_journal_id=$1 WHERE id=$2", [jid, id]);
  }
  await db.run("UPDATE deliveries SET status='shipped', ship_date=$1, carrier=COALESCE($2,carrier), tracking_ref=COALESCE($3,tracking_ref), ship_to=COALESCE($4,ship_to) WHERE id=$5", [when, b.carrier || null, b.tracking_ref || null, b.ship_to || null, id]);
  await event(db, d.order_id, "delivery", `${dnNo(id)} shipped${b.carrier || d.carrier ? " with " + (b.carrier || d.carrier) : ""}${b.tracking_ref || d.tracking_ref ? " (" + (b.tracking_ref || d.tracking_ref) + ")" : ""}`, user?.id, { isDemo, at: when + "T12:00:00Z" });
  await refreshOrder(db, d.order_id, user, { isDemo, at: when + "T12:00:00Z" });
}
async function deliverDelivery(db, id, b, user, { isDemo = false } = {}) {
  let d = await db.one("SELECT * FROM deliveries WHERE id=$1", [id]); if (!d) throw new HttpError(404, "Delivery not found"); if (d.status === "delivered") throw new HttpError(409, "Already delivered"); if (d.status === "cancelled") throw new HttpError(409, "This delivery was cancelled");
  if (d.status === "pending") await shipDelivery(db, id, b, user, { isDemo });
  const on = ymd(b.delivered_on) || today();
  await db.run("UPDATE deliveries SET status='delivered', delivered_on=$1, recipient=$2, pod_note=$3 WHERE id=$4", [on, b.recipient || null, b.pod_note || null, id]);
  await event(db, d.order_id, "delivery", `${dnNo(id)} delivered${b.recipient ? " (received by " + b.recipient + ")" : ""}`, user?.id, { isDemo, at: on + "T14:00:00Z" });
  await refreshOrder(db, d.order_id, user, { isDemo, at: on + "T14:00:00Z" });
}
async function cancelDelivery(db, id, user) {
  const d = await db.one("SELECT * FROM deliveries WHERE id=$1", [id]); if (!d) throw new HttpError(404, "Delivery not found"); if (d.status === "delivered") throw new HttpError(409, "A delivered delivery can't be cancelled"); if (d.status === "cancelled") throw bad("Already cancelled");
  if (d.status === "shipped") {   // put the stock back at the cost it left at, and undo the cost of goods sold
    for (const m of await db.q("SELECT * FROM stock_movements WHERE ref_type='delivery' AND ref_id=$1 AND kind='delivery'", [id])) await ST.addMovement(db, { pid: m.product_id, qty: -m.qty, value_c: -Number(m.value_c || 0), unit_cost: m.unit_cost, kind: "return", ref_type: "delivery", ref_id: id, note: `${dnNo(id)} cancelled, stock restored`, user });
    if (d.cogs_journal_id) {
      await db.run("DELETE FROM deal_costs WHERE id IN (SELECT crm_cost_id FROM fin_lines WHERE journal_id=$1 AND crm_cost_id IS NOT NULL)", [d.cogs_journal_id]);
      await L.reverse(db, d.cogs_journal_id, { date: today(), memo: `Cancelled ${dnNo(id)}: stock returned`, userId: user?.id });
    }
  }
  await db.run("UPDATE deliveries SET status='cancelled' WHERE id=$1", [id]); await event(db, d.order_id, "delivery", `${dnNo(id)} cancelled`, user?.id); await refreshOrder(db, d.order_id, user);
}

// ---------------- stock ----------------
async function adjustStock(db, productId, qty, note, date, user, { isDemo = false, kind = "adjustment", unitCost = null } = {}) {
  const p = await db.one("SELECT * FROM products WHERE id=$1", [productId]); if (!p) throw new HttpError(404, "Product not found"); if (!p.track_stock) throw bad("Turn on stock tracking for this product first.");
  qty = q3(qty); if (!qty) throw bad("Enter a quantity (use a negative number to remove stock)"); if (qty < 0 && (await onHand(db, productId)) + qty < -EPS) throw bad("That would take stock below zero.");
  const when = ymd(date) || today(), meta = { kind, ref_type: "manual", note: note || null, date: when, user, isDemo }, other = kind === "opening" ? "opening" : "cogs_adjust";
  if (qty > 0) {   // stock found or opened: value it at the cost given, else the current average, else the standard cost
    const cost = unitCost !== null && unitCost !== "" && Number(unitCost) >= 0 ? Number(unitCost) : ST.avgCost(p, await ST.position(db, productId)), v = await ST.stockIn(db, { ...meta, pid: productId, qty, unit_cost: cost });
    if (v > 0) await ST.journal(db, { date: when, memo: `${kind === "opening" ? "Opening stock" : "Stock increase"}: ${p.name}${note ? " (" + note + ")" : ""}`, ref: p.sku, source: "stock_adjust", sourceId: productId, user, isDemo, lines: [{ account: "inventory", debit_c: v }, { account: other, credit_c: v }] });
  } else {         // stock lost or written off: at the average cost
    const out = await ST.issueOut(db, p, -qty, meta);
    if (out.value_c > 0) await ST.journal(db, { date: when, memo: `Stock write-down: ${p.name}${note ? " (" + note + ")" : ""}`, ref: p.sku, source: "stock_adjust", sourceId: productId, user, isDemo, lines: [{ account: "cogs_adjust", debit_c: out.value_c }, { account: "inventory", credit_c: out.value_c }] });
  }
}
const STOCK_SQL = `SELECT p.*,
  COALESCE((SELECT SUM(value_c) FROM stock_movements m WHERE m.product_id=p.id),0)::float8 AS stock_value_c,
  COALESCE((SELECT SUM(qty) FROM stock_movements m WHERE m.product_id=p.id),0)::float8 AS on_hand,
  COALESCE((SELECT SUM(l.qty - COALESCE((SELECT SUM(dl.qty) FROM delivery_lines dl JOIN deliveries d ON d.id=dl.delivery_id WHERE dl.order_line_id=l.id AND d.status IN ('shipped','delivered')),0))
     FROM order_lines l JOIN orders o ON o.id=l.order_id WHERE l.product_id=p.id AND o.status IN ('confirmed','processing','ready','partial')),0)::float8 AS committed,
  COALESCE((SELECT SUM(pl.qty - COALESCE((SELECT SUM(g.qty) FROM grn_lines g WHERE g.po_line_id=pl.id),0)) FROM po_lines pl JOIN purchase_orders po ON po.id=pl.po_id WHERE pl.product_id=p.id AND po.status IN ('sent','confirmed','partial')),0)::float8 AS on_order
  FROM products p`;

// ---------------- sourcing backlog ----------------
async function needsSourcing(db) {
  const rows = await db.q(`SELECT l.id AS order_line_id, l.order_id, l.product_id, l.description, l.qty, l.unit_cost, o.required_date, o.customer_id, c.company, c.name AS customer_name, o.deal_id, o.status,
    COALESCE((SELECT SUM(pl.qty) FROM po_lines pl JOIN purchase_orders p ON p.id=pl.po_id WHERE pl.order_line_id=l.id AND p.status<>'cancelled'),0)::float8 AS po_qty,
    COALESCE((SELECT SUM(dl.qty) FROM delivery_lines dl JOIN deliveries d ON d.id=dl.delivery_id WHERE dl.order_line_id=l.id AND d.status IN ('pending','shipped','delivered')),0)::float8 AS out_qty,
    pr.track_stock, COALESCE((SELECT SUM(qty) FROM stock_movements m WHERE m.product_id=l.product_id),0)::float8 AS on_hand
    FROM order_lines l JOIN orders o ON o.id=l.order_id JOIN customers c ON c.id=o.customer_id LEFT JOIN products pr ON pr.id=l.product_id
    WHERE o.status IN ('confirmed','processing','ready','partial') ORDER BY o.required_date NULLS LAST, l.order_id, l.position`);
  const out = [], avail = new Map();
  for (const r of rows) {
    let need = r.qty - r.out_qty - r.po_qty; if (need <= EPS) continue;
    if (r.track_stock && r.product_id) { const a = avail.has(r.product_id) ? avail.get(r.product_id) : r.on_hand; const use = Math.min(Math.max(a, 0), need); avail.set(r.product_id, a - use); need -= use; if (need <= EPS) continue; }
    out.push({ ...r, need: q3(need), number: soNo(r.order_id) });
  }
  return out;
}

// ---------------- finance links ----------------
async function invoiceFromOrder(db, orderId, b, user) {
  const o = await db.one("SELECT * FROM orders WHERE id=$1", [orderId]); if (!o) throw new HttpError(404, "Order not found"); if (["draft", "cancelled"].includes(o.status)) throw bad("Confirm the order before invoicing it");
  const mode = b.mode === "delivered" ? "delivered" : "full", lines = await db.q("SELECT * FROM order_lines WHERE order_id=$1 ORDER BY position", [orderId]), st = await lineStats(db, orderId);
  const prior = await db.one("SELECT COUNT(*)::int c FROM fin_invoices WHERE order_id=$1 AND status<>'void'", [orderId]); if (prior.c && !b.again) throw bad("This order already has an invoice. Create another only if you are billing in stages.");
  const items = mode === "full" ? lines.map(l => ({ description: l.description, qty: l.qty, unit_price: l.unit_price })) : lines.filter(l => st[l.id].delivered > 0).map(l => ({ description: l.description, qty: st[l.id].delivered, unit_price: l.unit_price }));
  if (!items.length) throw bad("Nothing has been delivered yet, so there is nothing to invoice for delivered goods.");
  const deal = o.deal_id ? await db.one("SELECT division FROM deals WHERE id=$1", [o.deal_id]) : null;
  const id = await FO.createInvoice(db, { customer_id: o.customer_id, deal_id: o.deal_id, items, discount: mode === "full" ? o.discount : 0, shipping: mode === "full" ? o.shipping : 0, tax_pct: o.tax_pct, division: deal?.division, notes: `Order ${soNo(orderId)}` }, user);
  await db.run("UPDATE fin_invoices SET order_id=$1 WHERE id=$2", [orderId, id]); await event(db, orderId, "invoice", `Draft invoice INV-${pad(id)} created (${mode === "full" ? "full order" : "delivered goods"})`, user?.id); return id;
}
async function billFromPO(db, poId, b, user) {
  const po = await db.one("SELECT * FROM purchase_orders WHERE id=$1", [poId]); if (!po) throw new HttpError(404, "Purchase order not found"); if (po.status === "draft" || po.status === "cancelled") throw bad("Send the purchase order before billing it");
  const prior = await db.one("SELECT COUNT(*)::int c FROM fin_bills WHERE po_id=$1 AND status<>'void' AND id NOT IN (SELECT bill_id FROM po_landed_costs WHERE bill_id IS NOT NULL AND source='manual')", [poId]); if (prior.c && !b.again) throw bad("This purchase order already has a bill.");
  // stock-tracked lines go to "goods received not invoiced" (the receipt already put them in inventory); everything else is a purchase cost.
  // b.lines can carry the unit price the supplier actually charged; the difference to the PO price is a price variance on the stock.
  const billed = new Map((Array.isArray(b.lines) ? b.lines : []).filter(x => x.unit_cost !== undefined && x.unit_cost !== "" && x.unit_cost !== null).map(x => [Number(x.po_line_id), Math.max(0, Number(x.unit_cost) || 0)]));
  const pls = await db.q("SELECT pl.id, pl.description, pl.qty, pl.unit_cost, COALESCE(p.track_stock,false) AS tracked FROM po_lines pl LEFT JOIN products p ON p.id=pl.product_id WHERE pl.po_id=$1 ORDER BY pl.position", [poId]), hasTracked = pls.some(l => l.tracked);
  const perLine = new Map(); let varNet = 0;
  const lines = pls.map(l => {
    const unit = billed.has(l.id) ? billed.get(l.id) : l.unit_cost, amount = r2(l.qty * unit);
    if (l.tracked) { const v = L.toC(amount) - L.toC(r2(l.qty * l.unit_cost)); if (v !== 0) { perLine.set(l.id, v); varNet += v; } }
    return { account: l.tracked ? "grni" : "cogs_goods", amount, description: l.description };
  });
  if (po.shipping_cost > 0) lines.push(hasTracked ? { account: "inventory", amount: po.shipping_cost, description: "Shipping" } : { account: "cogs_freight", amount: po.shipping_cost, description: "Shipping" });
  const id = await FO.createBill(db, { vendor_id: po.supplier_id, vendor_name: po.supplier_name, deal_id: po.deal_id, reference: String(b.reference || "").trim() || poNo(poId), bill_date: b.bill_date, lines }, user, { isDemo: !!b.isDemo });
  await db.run("UPDATE fin_bills SET po_id=$1 WHERE id=$2", [poId, id]);
  const when = ymd(b.bill_date) || today();
  if (hasTracked && po.shipping_cost > 0) await ST.applyLanded(db, { poId, amount_c: L.toC(po.shipping_cost), kind: "freight", description: "Supplier shipping", method: "value", vendor_id: po.supplier_id, vendor_name: po.supplier_name, billId: id, date: when, user, isDemo: !!b.isDemo, source: "po_shipping" });
  if (perLine.size) await ST.applyLanded(db, { poId, amount_c: varNet, kind: "variance", description: "Price on the supplier's bill differs from the purchase order", perLine, fund: "grni", skipExp: true, vendor_id: po.supplier_id, vendor_name: po.supplier_name, billId: id, date: when, user, isDemo: !!b.isDemo, source: "variance" });
  if (po.order_id) await event(db, po.order_id, "po", `Bill BILL-${pad(id)} created for ${poNo(poId)}`, user?.id); return id;
}

module.exports = { soNo, poNo, dnNo, grnNo, r2, q3, calcOrder, cleanLines, event, lineStats, onHand, createOrder, updateOrder, confirmOrder, cancelOrder, completeOrder, reopenOrder, refreshOrder,
  createPO, updatePO, setPOStatus, receiveGoods, createDelivery, shipDelivery, deliverDelivery, cancelDelivery, adjustStock, STOCK_SQL, needsSourcing, invoiceFromOrder, billFromPO, DIVISIONS, ST };
