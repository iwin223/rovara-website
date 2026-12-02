// Order management API: /orders, /products, /purchase-orders, /deliveries
const crypto = require("crypto");
const L = require("../finance/ledger");
const O = require("./ops");
const audit = require("../audit");
const mail = require("../mail");
const { isMgr, isFin, STAGES, stageIndex, q: pq, one: pone } = require("../db");
const { toCsv } = require("../exporter");

const PATHS = /^\/(orders|products|purchase-orders|deliveries|stock)(\/|$)/;
const ORDER_SELECT = `SELECT o.*, c.name AS customer_name, c.company AS customer_company, c.email AS customer_email, d.title AS deal_title, u.name AS owner_name,
  (SELECT COUNT(*) FROM order_lines l WHERE l.order_id=o.id)::int AS line_count,
  COALESCE((SELECT SUM(l.qty) FROM order_lines l WHERE l.order_id=o.id),0)::float8 AS qty_total,
  COALESCE((SELECT SUM(dl.qty) FROM delivery_lines dl JOIN deliveries dd ON dd.id=dl.delivery_id JOIN order_lines l ON l.id=dl.order_line_id WHERE l.order_id=o.id AND dd.status='delivered'),0)::float8 AS qty_delivered,
  COALESCE((SELECT SUM(dl.qty) FROM delivery_lines dl JOIN deliveries dd ON dd.id=dl.delivery_id JOIN order_lines l ON l.id=dl.order_line_id WHERE l.order_id=o.id AND dd.status IN ('shipped','delivered')),0)::float8 AS qty_shipped,
  COALESCE((SELECT SUM(total_c) FROM fin_invoices i WHERE i.order_id=o.id AND i.status<>'void'),0)::bigint AS invoiced_c
  FROM orders o JOIN customers c ON c.id=o.customer_id LEFT JOIN deals d ON d.id=o.deal_id LEFT JOIN users u ON u.id=o.owner_id`;
const decOrder = (r, td) => ({ ...r, number: O.soNo(r.id), late: !!(r.required_date && String(r.required_date).slice(0, 10) < td && !["delivered", "completed", "cancelled"].includes(r.status)), progress: r.qty_total ? Math.min(1, r.qty_delivered / r.qty_total) : 0 });
const TARGET_STAGE = { processing: "sourcing", ready: "sourcing", partial: "transit", shipped: "transit", delivered: "delivered", completed: "delivered" };
const csvRes = (ctx, name, head, rows) => { ctx.res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}-${L.today()}.csv"`, "Cache-Control": "no-store" }); ctx.res.end(toCsv(head, rows)); };

async function route(ctx) {
  const { p, m, user, url, send, readJson, bad, HttpError } = ctx;
  if (!PATHS.test(p)) return false;
  audit.skip();
  const sp = url.searchParams, mgr = isMgr(user), td = L.today(), csv = sp.get("format") === "csv";
  const needMgr = what => { if (!mgr) throw new HttpError(403, `${what} is available to managers, accountants and administrators`); };
  const A = (action, entity, id, summary) => audit.write({ req: ctx.req, user, action: "orders." + action, entity, entityId: id, summary });
  const orderAccess = async id => { const o = await pone("SELECT id, owner_id FROM orders WHERE id=$1", [id]); if (!o) throw new HttpError(404, "Order not found"); if (!mgr && o.owner_id !== null && o.owner_id !== user.id) throw new HttpError(403, "This order belongs to a colleague"); return o; };
  const tx = fn => L.tx(fn);
  let mm;

  // ---- CRM side effects, applied after the order transaction has committed ----
  const syncDeal = async (orderId, evt) => {
    try {
      const o = await pone("SELECT o.status, o.deal_id, c.email, c.name FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.id=$1", [orderId]); if (!o || !o.deal_id) return;
      const deal = await pone("SELECT id,title,stage,status,carrier,shipment_ref FROM deals WHERE id=$1", [o.deal_id]); if (!deal || deal.status === "lost") return;
      const target = TARGET_STAGE[o.status]; if (target && stageIndex(deal.stage) < stageIndex(target)) await ctx.patchDeal(o.deal_id, { stage: target }, user);
      if (evt) {
        if (evt.carrier || evt.tracking) await pq("UPDATE deals SET carrier=COALESCE(carrier,$1), shipment_ref=COALESCE(shipment_ref,$2) WHERE id=$3", [evt.carrier || null, evt.tracking || null, deal.id]);
        await pq("INSERT INTO shipment_events(deal_id,type,location,note,occurred_on,is_public,created_by) VALUES($1,$2,$3,$4,$5,true,$6)", [deal.id, evt.type, null, evt.note || null, evt.on || td, user.id]);
        if (evt.notify && o.email) {
          let t = (await pone("SELECT track_token FROM deals WHERE id=$1", [deal.id])).track_token; if (!t) { t = crypto.randomBytes(16).toString("hex"); await pq("UPDATE deals SET track_token=$1 WHERE id=$2 AND track_token IS NULL", [t, deal.id]); t = (await pone("SELECT track_token FROM deals WHERE id=$1", [deal.id])).track_token; }
          const link = `${mail.BASE()}/track/${t}`, say = evt.type === "delivered" ? "Your order has been delivered" : "Your order has shipped";
          await mail.send({ to: o.email, reply_to: user.email, subject: `${say} – ${deal.title}`, html: mail.layout(say, `<p>Hello ${mail.esc(o.name)},</p><p>${mail.esc(evt.note || say)}.</p><p>You can follow your order any time using the link below.</p>`, link).replace("Open in CRM", "Track my order"), text: `${say}. Track your order: ${link}` });
        }
      }
    } catch (e) { console.error("order → deal sync failed:", e.message); }
  };

  // ================= products & stock =================
  if (p === "/products" && m === "GET") {
    const where = [], args = [];
    if (sp.get("active") !== "all") where.push("p.active");
    if (sp.get("q")) { args.push(`%${sp.get("q")}%`); where.push(`(p.sku ILIKE $${args.length} OR p.name ILIKE $${args.length} OR p.category ILIKE $${args.length})`); }
    if (sp.get("division")) { args.push(sp.get("division")); where.push(`p.division=$${args.length}`); }
    let rows = await pq(`${O.STOCK_SQL} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY p.name LIMIT 2000`, args);
    rows = rows.map(r => ({ ...r, available: r.on_hand - r.committed, low: r.track_stock && r.reorder_level > 0 && r.on_hand <= r.reorder_level, avg_cost: r.on_hand > 1e-9 && r.stock_value_c > 0 ? r.stock_value_c / 100 / r.on_hand : r.default_cost, ...(mgr ? {} : { default_cost: undefined, stock_value_c: undefined, avg_cost: undefined }) }));
    if (sp.get("low") === "1") rows = rows.filter(r => r.low);
    if (csv) { needMgr("Exporting stock"); return csvRes(ctx, "products-stock", ["SKU", "Name", "Division", "Category", "Unit", "Price", "Cost", "Tracked", "On hand", "Committed", "On order", "Available", "Reorder level", "Average cost", "Stock value"], rows.map(r => [r.sku, r.name, r.division, r.category, r.unit, r.default_price, r.default_cost, r.track_stock ? "yes" : "no", r.on_hand, r.committed, r.on_order, r.available, r.reorder_level, r.track_stock ? (r.avg_cost || 0).toFixed(2) : "", r.track_stock ? (r.stock_value_c / 100).toFixed(2) : ""])); }
    return send(200, rows);
  }
  if (p === "/products" && m === "POST") {
    needMgr("Managing products"); const b = await readJson(ctx.req), name = String(b.name || "").trim(), sku = String(b.sku || "").trim().toUpperCase(); if (!name) throw bad("Give the product a name"); if (!sku) throw bad("Give the product a SKU (a short code)");
    try { const r = await pone("INSERT INTO products(sku,name,division,category,unit,default_price,default_cost,track_stock,reorder_level,notes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id", [sku.slice(0, 40), name.slice(0, 160), O.DIVISIONS.includes(b.division) ? b.division : null, b.category || null, String(b.unit || "unit").slice(0, 20), O.r2(b.default_price), O.r2(b.default_cost), !!b.track_stock, Math.max(0, Number(b.reorder_level) || 0), b.notes || null]);
      if (b.track_stock && Number(b.opening_stock) > 0) await tx(db => O.adjustStock(db, r.id, Number(b.opening_stock), "Opening stock", null, user, { kind: "opening" }));
      await A("product.create", "product", r.id, `${sku} ${name}`); return send(201, { id: r.id }); } catch (e) { if (e.code === "23505") throw bad("That SKU is already used"); throw e; }
  }
  if ((mm = p.match(/^\/products\/(\d+)$/))) {
    const id = Number(mm[1]);
    if (m === "GET") {
      const r = await pone(`${O.STOCK_SQL} WHERE p.id=$1`, [id]); if (!r) throw new HttpError(404, "Product not found");
      const mv = await pq("SELECT mv.*, u.name AS user_name FROM stock_movements mv LEFT JOIN users u ON u.id=mv.created_by WHERE mv.product_id=$1 ORDER BY mv.moved_on DESC, mv.id DESC LIMIT 100", [id]);
      return send(200, mgr ? { ...r, available: r.on_hand - r.committed, avg_cost: r.on_hand > 1e-9 && r.stock_value_c > 0 ? r.stock_value_c / 100 / r.on_hand : r.default_cost, movements: mv } : { ...r, available: r.on_hand - r.committed, default_cost: undefined, stock_value_c: undefined, movements: mv.map(x => ({ ...x, unit_cost: undefined, value_c: undefined })) });
    }
    if (m === "PATCH") {
      needMgr("Managing products"); const b = await readJson(ctx.req), r = await pone("SELECT * FROM products WHERE id=$1", [id]); if (!r) throw new HttpError(404, "Product not found");
      await pq("UPDATE products SET name=$1, division=$2, category=$3, unit=$4, default_price=$5, default_cost=$6, track_stock=$7, reorder_level=$8, active=$9, notes=$10 WHERE id=$11",
        [b.name ? String(b.name).trim().slice(0, 160) : r.name, "division" in b ? (O.DIVISIONS.includes(b.division) ? b.division : null) : r.division, "category" in b ? b.category || null : r.category, b.unit ? String(b.unit).slice(0, 20) : r.unit, "default_price" in b ? O.r2(b.default_price) : r.default_price, "default_cost" in b ? O.r2(b.default_cost) : r.default_cost, "track_stock" in b ? !!b.track_stock : r.track_stock, "reorder_level" in b ? Math.max(0, Number(b.reorder_level) || 0) : r.reorder_level, "active" in b ? !!b.active : r.active, "notes" in b ? b.notes || null : r.notes, id]);
      await A("product.update", "product", id, `${r.sku} updated`); return send(200, { ok: true });
    }
  }
  if ((mm = p.match(/^\/products\/(\d+)\/adjust$/)) && m === "POST") {
    needMgr("Adjusting stock"); const id = Number(mm[1]), b = await readJson(ctx.req); await tx(db => O.adjustStock(db, id, Number(b.qty), b.note, b.date, user, { unitCost: b.unit_cost })); await A("stock.adjust", "product", id, `Stock adjusted by ${b.qty}${b.note ? ": " + b.note : ""}`); return send(201, { ok: true });
  }

  if (p === "/stock/valuation" && m === "GET") {
    needMgr("Stock valuation"); const v = await O.ST.valuation(L.dbp);
    if (csv) return csvRes(ctx, "stock-valuation", ["SKU", "Name", "Division", "On hand", "Average cost", "Stock value", "Selling price", "Margin %"], v.items.map(r => [r.sku, r.name, r.division, r.qty, r.avg_cost.toFixed(2), (r.value_c / 100).toFixed(2), r.default_price, r.margin_pct]));
    return send(200, v);
  }

  // ================= overview =================
  if (p === "/orders/stats" && m === "GET") {
    const scope = mgr ? "" : " WHERE (o.owner_id IS NULL OR o.owner_id=$1)", args = mgr ? [] : [user.id];
    const rows = (await pq(`${ORDER_SELECT}${scope}`, args)).map(r => decOrder(r, td)), active = rows.filter(r => !["cancelled"].includes(r.status)), open = rows.filter(r => !["delivered", "completed", "cancelled", "draft"].includes(r.status));
    const byStatus = {}; rows.forEach(r => { const k = byStatus[r.status] ||= { count: 0, value: 0 }; k.count++; k.value += r.total; });
    const months = []; for (let i = 5; i >= 0; i--) { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - i); months.push(d.toISOString().slice(0, 7)); }
    const monthly = months.map(mo => ({ month: mo, created: active.filter(r => String(r.created_at).startsWith(mo)).length, delivered: rows.filter(r => r.delivered_at && String(r.delivered_at).startsWith(mo)).length, value: active.filter(r => String(r.created_at).startsWith(mo)).reduce((a, r) => a + r.total, 0) }));
    const cyc = rows.filter(r => r.delivered_at && r.confirmed_at).map(r => (new Date(r.delivered_at) - new Date(r.confirmed_at)) / 864e5);
    const top = await pq(`SELECT COALESCE(pr.name, l.description) AS name, SUM(l.qty*l.unit_price)::float8 AS revenue, SUM(l.qty)::float8 AS qty FROM order_lines l JOIN orders o ON o.id=l.order_id LEFT JOIN products pr ON pr.id=l.product_id WHERE o.status<>'cancelled'${mgr ? "" : " AND (o.owner_id IS NULL OR o.owner_id=$1)"} GROUP BY 1 ORDER BY 2 DESC LIMIT 6`, args);
    const out = { counts: { open: open.length, draft: rows.filter(r => r.status === "draft").length, late: open.filter(r => r.late).length, readyToShip: rows.filter(r => r.status === "ready").length, inTransit: rows.filter(r => ["shipped", "partial"].includes(r.status)).length },
      openValue: open.reduce((a, r) => a + r.total, 0), byStatus, monthly, avgCycleDays: cyc.length ? +(cyc.reduce((a, b) => a + b, 0) / cyc.length).toFixed(1) : null, topProducts: top, lateOrders: open.filter(r => r.late).sort((a, b) => String(a.required_date) < String(b.required_date) ? -1 : 1).slice(0, 6).map(r => ({ id: r.id, number: r.number, customer: r.customer_company || r.customer_name, required_date: r.required_date, status: r.status })) };
    if (mgr) {
      const po = await pone(`SELECT COUNT(*) FILTER (WHERE status IN ('sent','confirmed','partial'))::int AS open, COUNT(*) FILTER (WHERE status IN ('sent','confirmed','partial') AND expected_date < $1)::int AS overdue, COUNT(*) FILTER (WHERE status='draft')::int AS drafts, COALESCE(SUM(total) FILTER (WHERE status IN ('sent','confirmed','partial')),0)::float8 AS open_value FROM purchase_orders`, [td]);
      const low = (await pq(`${O.STOCK_SQL} WHERE p.active AND p.track_stock AND p.reorder_level > 0`)).filter(r => r.on_hand <= r.reorder_level).slice(0, 8).map(r => ({ id: r.id, sku: r.sku, name: r.name, on_hand: r.on_hand, reorder_level: r.reorder_level }));
      out.purchasing = po; out.lowStock = low; out.needsSourcing = (await O_needs()).length;
      out.latePOs = await pq("SELECT id, supplier_name, expected_date, total FROM purchase_orders WHERE status IN ('sent','confirmed','partial') AND expected_date < $1 ORDER BY expected_date LIMIT 6", [td]);
    }
    return send(200, out);
  }
  async function O_needs() { return O.needsSourcing(L.dbp); }
  if (p === "/orders/needs-sourcing" && m === "GET") { needMgr("Sourcing"); return send(200, await O_needs()); }

  // ================= orders =================
  if (p === "/orders" && m === "GET") {
    const where = [], args = [], add = v => { args.push(v); return "$" + args.length; };
    if (!mgr) where.push(`(o.owner_id IS NULL OR o.owner_id=${add(user.id)})`);
    if (sp.get("status")) { const s = sp.get("status"); if (s === "open") where.push("o.status IN ('confirmed','processing','ready','partial','shipped')"); else if (s === "late") where.push(`o.required_date < '${td}' AND o.status NOT IN ('delivered','completed','cancelled','draft')`); else where.push(`o.status=${add(s)}`); }
    if (sp.get("owner")) where.push(`o.owner_id=${add(Number(sp.get("owner")) || 0)}`);
    if (sp.get("customer")) where.push(`o.customer_id=${add(Number(sp.get("customer")) || 0)}`);
    if (sp.get("q")) { const l = add(`%${sp.get("q")}%`); where.push(`(c.name ILIKE ${l} OR c.company ILIKE ${l} OR d.title ILIKE ${l} OR ('SO-' || lpad(o.id::text,4,'0')) ILIKE ${l})`); }
    const rows = (await pq(`${ORDER_SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY o.id DESC LIMIT 1000`, args)).map(r => decOrder(r, td));
    if (csv) return csvRes(ctx, "orders", ["Order", "Customer", "Deal", "Status", "Order date", "Required", "Items", "Delivered %", "Total", "Invoiced", "Owner"], rows.map(r => [r.number, r.customer_company || r.customer_name, r.deal_title, r.status, String(r.order_date).slice(0, 10), r.required_date ? String(r.required_date).slice(0, 10) : "", r.line_count, Math.round(r.progress * 100), r.total, r.invoiced_c / 100, r.owner_name]));
    return send(200, rows);
  }
  if (p === "/orders" && m === "POST") {
    const b = await readJson(ctx.req);
    if (b.deal_id && !mgr) { const d = await pone("SELECT owner_id FROM deals WHERE id=$1", [Number(b.deal_id)]); if (d && d.owner_id !== null && d.owner_id !== user.id) throw new HttpError(403, "This deal belongs to a colleague"); }
    const id = await tx(db => O.createOrder(db, b, user)); await A("order.create", "order", id, `${O.soNo(id)} created${b.confirm ? " and confirmed" : ""}`);
    if (b.confirm) await syncDeal(id); return send(201, { id });
  }
  if ((mm = p.match(/^\/orders\/(\d+)$/))) {
    const id = Number(mm[1]); await orderAccess(id);
    if (m === "GET") {
      const r = await pone(`${ORDER_SELECT} WHERE o.id=$1`, [id]), st = await O.lineStats(L.dbp, id);
      const lines = (await pq(`SELECT l.*, pr.sku, pr.track_stock, pr.unit, COALESCE((SELECT SUM(qty) FROM stock_movements m WHERE m.product_id=l.product_id),0)::float8 AS on_hand FROM order_lines l LEFT JOIN products pr ON pr.id=l.product_id WHERE l.order_id=$1 ORDER BY l.position`, [id])).map(l => ({ ...l, ...st[l.id], remaining: O.q3(l.qty - st[l.id].shipped), line_total: O.r2(l.qty * l.unit_price), ...(mgr ? {} : { unit_cost: undefined }) }));
      const dels = await pq("SELECT d.*, u.name AS user_name FROM deliveries d LEFT JOIN users u ON u.id=d.created_by WHERE d.order_id=$1 ORDER BY d.id", [id]);
      for (const d of dels) { d.number = O.dnNo(d.id); d.lines = await pq("SELECT dl.*, ol.description FROM delivery_lines dl JOIN order_lines ol ON ol.id=dl.order_line_id WHERE dl.delivery_id=$1", [d.id]); }
      const pos = mgr ? await pq("SELECT p.*, (SELECT COUNT(*) FROM po_lines pl WHERE pl.po_id=p.id)::int AS line_count, COALESCE((SELECT SUM(g.qty) FROM grn_lines g JOIN po_lines pl ON pl.id=g.po_line_id WHERE pl.po_id=p.id),0)::float8 AS qty_received, COALESCE((SELECT SUM(qty) FROM po_lines pl WHERE pl.po_id=p.id),0)::float8 AS qty_ordered FROM purchase_orders p WHERE p.order_id=$1 ORDER BY p.id", [id]) : [];
      const invs = await pq("SELECT i.id, i.status, i.total_c, i.issue_date FROM fin_invoices i WHERE i.order_id=$1 ORDER BY i.id", [id]);
      const events = await pq("SELECT e.*, u.name AS user_name FROM order_events e LEFT JOIN users u ON u.id=e.user_id WHERE e.order_id=$1 ORDER BY e.id DESC", [id]);
      return send(200, { ...decOrder(r, td), lines, deliveries: dels, purchase_orders: pos.map(x => ({ ...x, number: O.poNo(x.id) })), invoices: invs.map(i => ({ ...i, number: "INV-" + String(i.id).padStart(4, "0") })), events, can_invoice: isFin(user) });
    }
    if (m === "PATCH") { const b = await readJson(ctx.req); await tx(db => O.updateOrder(db, id, b, user)); await A("order.update", "order", id, `${O.soNo(id)} edited`); await syncDeal(id); return send(200, { ok: true }); }
  }
  if ((mm = p.match(/^\/orders\/(\d+)\/(confirm|cancel|complete|reopen)$/)) && m === "POST") {
    const id = Number(mm[1]), act = mm[2]; await orderAccess(id); const b = await readJson(ctx.req);
    await tx(db => act === "confirm" ? O.confirmOrder(db, id, user) : act === "cancel" ? O.cancelOrder(db, id, String(b.reason || "").slice(0, 200), user) : act === "complete" ? O.completeOrder(db, id, user) : O.reopenOrder(db, id, user));
    await A("order." + act, "order", id, `${O.soNo(id)} ${act === "confirm" ? "confirmed" : act === "cancel" ? "cancelled" : act === "complete" ? "completed" : "reopened"}`); await syncDeal(id); return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/orders\/(\d+)\/events$/)) && m === "POST") { const id = Number(mm[1]); await orderAccess(id); const b = await readJson(ctx.req), t = String(b.text || "").trim(); if (!t) throw bad("Write something first"); await tx(db => O.event(db, id, "note", t.slice(0, 1000), user.id)); return send(201, { ok: true }); }
  if ((mm = p.match(/^\/orders\/(\d+)\/invoice$/)) && m === "POST") {
    if (!isFin(user)) throw new HttpError(403, "Only administrators and accountants can create invoices"); const id = Number(mm[1]), b = await readJson(ctx.req); const inv = await tx(db => O.invoiceFromOrder(db, id, b, user));
    await A("order.invoice", "order", id, `${O.soNo(id)}: draft invoice INV-${String(inv).padStart(4, "0")} created`); return send(201, { id: inv });
  }
  if ((mm = p.match(/^\/orders\/(\d+)\/deliveries$/)) && m === "POST") {
    needMgr("Creating deliveries"); const id = Number(mm[1]), b = await readJson(ctx.req); const did = await tx(db => O.createDelivery(db, id, b, user));
    await A("delivery.create", "delivery", did, `${O.dnNo(did)} for ${O.soNo(id)}${b.ship ? " shipped" : ""}`);
    if (b.ship) await syncDeal(id, { type: "shipped", note: `${O.dnNo(did)}${b.carrier ? " with " + b.carrier : ""}`, carrier: b.carrier, tracking: b.tracking_ref, on: L.ymd(b.ship_date) || td, notify: !!b.notify }); else await syncDeal(id);
    return send(201, { id: did });
  }

  // ================= deliveries =================
  if ((mm = p.match(/^\/deliveries\/(\d+)\/(ship|deliver|cancel)$/)) && m === "POST") {
    needMgr("Updating deliveries"); const id = Number(mm[1]), act = mm[2], b = await readJson(ctx.req), d = await pone("SELECT * FROM deliveries WHERE id=$1", [id]); if (!d) throw new HttpError(404, "Delivery not found");
    await tx(db => act === "ship" ? O.shipDelivery(db, id, b, user) : act === "deliver" ? O.deliverDelivery(db, id, b, user) : O.cancelDelivery(db, id, user));
    await A("delivery." + act, "delivery", id, `${O.dnNo(id)} ${act === "ship" ? "shipped" : act === "deliver" ? "delivered" : "cancelled"}`);
    const o = await pone("SELECT status FROM orders WHERE id=$1", [d.order_id]);
    if (act === "ship") await syncDeal(d.order_id, { type: "shipped", note: `${O.dnNo(id)}${b.carrier || d.carrier ? " with " + (b.carrier || d.carrier) : ""}`, carrier: b.carrier || d.carrier, tracking: b.tracking_ref || d.tracking_ref, on: L.ymd(b.ship_date) || td, notify: !!b.notify });
    else if (act === "deliver") await syncDeal(d.order_id, { type: o.status === "delivered" ? "delivered" : "note", note: o.status === "delivered" ? `${O.dnNo(id)} delivered` : `Part of your order (${O.dnNo(id)}) was delivered`, on: L.ymd(b.delivered_on) || td, notify: !!b.notify });
    else await syncDeal(d.order_id);
    return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/deliveries\/(\d+)$/)) && m === "PATCH") {
    needMgr("Updating deliveries"); const id = Number(mm[1]), b = await readJson(ctx.req), d = await pone("SELECT * FROM deliveries WHERE id=$1", [id]); if (!d) throw new HttpError(404, "Delivery not found"); if (["cancelled"].includes(d.status)) throw bad("This delivery was cancelled");
    await pq("UPDATE deliveries SET carrier=$1, tracking_ref=$2, ship_to=$3, ship_date=COALESCE($4, ship_date) WHERE id=$5", [b.carrier ?? d.carrier, b.tracking_ref ?? d.tracking_ref, b.ship_to ?? d.ship_to, L.ymd(b.ship_date), id]); return send(200, { ok: true });
  }

  // ================= purchase orders =================
  if (p.startsWith("/purchase-orders")) needMgr("Purchasing");
  if (p === "/purchase-orders" && m === "GET") {
    const where = [], args = [];
    if (sp.get("status") === "open") where.push("p.status IN ('sent','confirmed','partial')"); else if (sp.get("status") === "overdue") where.push(`p.status IN ('sent','confirmed','partial') AND p.expected_date < '${td}'`); else if (sp.get("status")) { args.push(sp.get("status")); where.push(`p.status=$${args.length}`); }
    if (sp.get("q")) { args.push(`%${sp.get("q")}%`); where.push(`(p.supplier_name ILIKE $${args.length} OR ('PO-' || lpad(p.id::text,4,'0')) ILIKE $${args.length})`); }
    const rows = (await pq(`SELECT p.*, d.title AS deal_title, (SELECT COUNT(*) FROM po_lines pl WHERE pl.po_id=p.id)::int AS line_count, COALESCE((SELECT SUM(g.qty) FROM grn_lines g JOIN po_lines pl ON pl.id=g.po_line_id WHERE pl.po_id=p.id),0)::float8 AS qty_received, COALESCE((SELECT SUM(qty) FROM po_lines pl WHERE pl.po_id=p.id),0)::float8 AS qty_ordered,
      (SELECT COUNT(*) FROM fin_bills b WHERE b.po_id=p.id AND b.status<>'void' AND b.id NOT IN (SELECT bill_id FROM po_landed_costs WHERE bill_id IS NOT NULL AND source='manual'))::int AS bills FROM purchase_orders p LEFT JOIN deals d ON d.id=p.deal_id ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY p.id DESC LIMIT 1000`, args))
      .map(r => ({ ...r, number: O.poNo(r.id), order_number: r.order_id ? O.soNo(r.order_id) : null, overdue: ["sent", "confirmed", "partial"].includes(r.status) && r.expected_date && String(r.expected_date).slice(0, 10) < td }));
    if (csv) return csvRes(ctx, "purchase-orders", ["PO", "Supplier", "Order", "Status", "PO date", "Expected", "Lines", "Received %", "Total"], rows.map(r => [r.number, r.supplier_name, r.order_number, r.status, String(r.po_date).slice(0, 10), r.expected_date ? String(r.expected_date).slice(0, 10) : "", r.line_count, r.qty_ordered ? Math.round(r.qty_received / r.qty_ordered * 100) : 0, r.total]));
    return send(200, rows);
  }
  if (p === "/purchase-orders" && m === "POST") { const b = await readJson(ctx.req), id = await tx(db => O.createPO(db, b, user)); await A("po.create", "purchase_order", id, `${O.poNo(id)} created`); if (b.order_id) await syncDeal(Number(b.order_id)); return send(201, { id }); }
  if ((mm = p.match(/^\/purchase-orders\/(\d+)$/))) {
    const id = Number(mm[1]);
    if (m === "GET") {
      const r = await pone("SELECT p.*, d.title AS deal_title, c.email AS supplier_email FROM purchase_orders p LEFT JOIN deals d ON d.id=p.deal_id LEFT JOIN customers c ON c.id=p.supplier_id WHERE p.id=$1", [id]); if (!r) throw new HttpError(404, "Purchase order not found");
      const lines = await pq("SELECT pl.*, COALESCE((SELECT SUM(g.qty) FROM grn_lines g WHERE g.po_line_id=pl.id),0)::float8 AS received FROM po_lines pl WHERE pl.po_id=$1 ORDER BY pl.position", [id]);
      const grns = await pq("SELECT g.*, u.name AS user_name FROM goods_receipts g LEFT JOIN users u ON u.id=g.received_by WHERE g.po_id=$1 ORDER BY g.id DESC", [id]);
      for (const g of grns) { g.number = O.grnNo(g.id); g.lines = await pq("SELECT gl.qty, pl.description FROM grn_lines gl JOIN po_lines pl ON pl.id=gl.po_line_id WHERE gl.grn_id=$1", [g.id]); }
      const bills = await pq("SELECT id,status,total_c FROM fin_bills WHERE po_id=$1 ORDER BY id", [id]);
      const credits = await O.ST.creditsForPO(L.dbp, id), back = {}; credits.filter(c => !c.voided).forEach(c => c.lines.forEach(x => { back[x.po_line_id] = (back[x.po_line_id] || 0) + x.qty; }));
      const landed = await O.ST.landedForPO(L.dbp, id), lt = {}; landed.filter(c => !c.voided).forEach(c => c.allocs.forEach(a => { lt[a.po_line_id] = (lt[a.po_line_id] || 0) + Number(a.total_c); }));
      return send(200, { ...r, number: O.poNo(id), order_number: r.order_id ? O.soNo(r.order_id) : null, landed, landed_total_c: landed.filter(c => !c.voided).reduce((a, c) => a + Number(c.amount_c), 0), credits, lines: lines.map(l => ({ ...l, returned: back[l.id] || 0, remaining: O.q3(l.qty - l.received), line_total: O.r2(l.qty * l.unit_cost), landed_c: lt[l.id] || 0, true_unit_cost: O.r2(l.unit_cost + (lt[l.id] || 0) / 100 / l.qty) })), receipts: grns, bills: bills.map(b => ({ ...b, number: "BILL-" + String(b.id).padStart(4, "0") })), can_bill: isFin(user) });
    }
    if (m === "PATCH") { const b = await readJson(ctx.req); await tx(db => O.updatePO(db, id, b)); await A("po.update", "purchase_order", id, `${O.poNo(id)} edited`); return send(200, { ok: true }); }
  }
  if ((mm = p.match(/^\/purchase-orders\/(\d+)\/(send|confirm|cancel)$/)) && m === "POST") {
    const id = Number(mm[1]), act = mm[2], b = await readJson(ctx.req), to = { send: "sent", confirm: "confirmed", cancel: "cancelled" }[act];
    let emailed = false;
    if (act === "send" && b.method !== "manual") {
      const po = await pone("SELECT p.*, c.email AS supplier_email FROM purchase_orders p LEFT JOIN customers c ON c.id=p.supplier_id WHERE p.id=$1", [id]); if (!po) throw new HttpError(404, "Purchase order not found"); if (po.status !== "draft") throw new HttpError(409, `This purchase order is already ${po.status}`);
      if (!po.supplier_email) throw bad("This supplier has no email on file. Choose “Mark as sent” after you share it yourself.");
      const lines = await pq("SELECT * FROM po_lines WHERE po_id=$1 ORDER BY position", [id]);
      emailed = await mail.send({ to: po.supplier_email, reply_to: user.email, subject: `Purchase order ${O.poNo(id)} from ${process.env.COMPANY_NAME || "ROVARA International Ltd"}`,
        html: mail.layout(`Purchase order ${O.poNo(id)}`, `<p>Please supply the following${po.expected_date ? ", needed by <b>" + String(po.expected_date).slice(0, 10) + "</b>" : ""}:</p><table style="border-collapse:collapse;width:100%">${lines.map(l => `<tr><td style="padding:6px;border-bottom:1px solid #e2e8f3">${mail.esc(l.description)}</td><td style="padding:6px;border-bottom:1px solid #e2e8f3;text-align:right">${l.qty} × $${l.unit_cost.toFixed(2)}</td></tr>`).join("")}</table><p><b>Total: $${po.total.toFixed(2)}</b></p>${po.deliver_to ? `<p>Deliver to: ${mail.esc(po.deliver_to)}</p>` : ""}<p>Please confirm by replying to this email.</p>`, mail.BASE() + "/crm/#/orders/purchasing").replace("Open in CRM", "Reply to confirm"), text: `Purchase order ${O.poNo(id)}, total $${po.total.toFixed(2)}.` });
      if (!emailed) throw new HttpError(502, "The email could not be sent. Use “Mark as sent” instead.");
    }
    await tx(db => O.setPOStatus(db, id, to, user)); await A("po." + act, "purchase_order", id, `${O.poNo(id)} ${to}${emailed ? " (emailed to supplier)" : ""}`);
    const po2 = await pone("SELECT order_id FROM purchase_orders WHERE id=$1", [id]); if (po2.order_id) await syncDeal(po2.order_id); return send(200, { ok: true, emailed });
  }
  if ((mm = p.match(/^\/purchase-orders\/(\d+)\/receive$/)) && m === "POST") {
    const id = Number(mm[1]), b = await readJson(ctx.req); const r = await tx(db => O.receiveGoods(db, id, b, user)); await A("po.receive", "purchase_order", id, `${O.poNo(id)}: goods received (${O.grnNo(r.grn)})${r.complete ? ", complete" : ""}`);
    const po = await pone("SELECT order_id FROM purchase_orders WHERE id=$1", [id]); if (po.order_id) await syncDeal(po.order_id); return send(201, r);
  }
  if ((mm = p.match(/^\/purchase-orders\/(\d+)\/landed-costs\/preview$/)) && m === "POST") {
    const b = await readJson(ctx.req), amount_c = L.toC(b.amount); if (!(amount_c > 0)) throw bad("Enter the amount of the cost");
    const pl = await tx(db => O.ST.planLanded(db, Number(mm[1]), amount_c, b.method)); return send(200, { method: pl.method, items: pl.items });
  }
  if ((mm = p.match(/^\/purchase-orders\/(\d+)\/landed-costs$/)) && m === "POST") {
    if (!isFin(user)) throw new HttpError(403, "Only administrators and accountants can add costs to a purchase order"); const id = Number(mm[1]), b = await readJson(ctx.req);
    const lid = await tx(db => O.ST.createLanded(db, id, b, user)); await A("po.landed", "purchase_order", id, `${O.poNo(id)}: ${b.kind || "freight"} cost of ${Number(b.amount).toFixed(2)} added to stock cost`); return send(201, { id: lid });
  }
  if ((mm = p.match(/^\/purchase-orders\/(\d+)\/landed-costs\/(\d+)\/void$/)) && m === "POST") {
    if (!isFin(user)) throw new HttpError(403, "Only administrators and accountants can remove these costs"); await tx(db => O.ST.voidLanded(db, Number(mm[1]), Number(mm[2]), user)); await A("po.landed_void", "purchase_order", Number(mm[1]), `${O.poNo(Number(mm[1]))}: landed cost removed`); return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/purchase-orders\/(\d+)\/credits$/)) && m === "POST") {
    if (!isFin(user)) throw new HttpError(403, "Only administrators and accountants can record supplier credits"); const id = Number(mm[1]), b = await readJson(ctx.req);
    const r = await tx(db => O.ST.createPOCredit(db, id, b, user)); await A("po.credit", "purchase_order", id, `${O.poNo(id)}: supplier credit SC-${String(r.credit_id).padStart(4, "0")} (${b.mode === "rebate" ? "price credit" : "goods returned"})`); return send(201, r);
  }
  if ((mm = p.match(/^\/purchase-orders\/(\d+)\/credits\/(\d+)\/void$/)) && m === "POST") {
    if (!isFin(user)) throw new HttpError(403, "Only administrators and accountants can void supplier credits"); await tx(db => O.ST.voidPOCredit(db, Number(mm[1]), Number(mm[2]), user)); await A("po.credit_void", "purchase_order", Number(mm[1]), `${O.poNo(Number(mm[1]))}: supplier credit voided`); return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/purchase-orders\/(\d+)\/bills\/(\d+)\/void$/)) && m === "POST") {
    if (!isFin(user)) throw new HttpError(403, "Only administrators and accountants can void bills"); await tx(db => O.ST.voidPOBill(db, Number(mm[1]), Number(mm[2]), user)); await A("po.bill_void", "purchase_order", Number(mm[1]), `${O.poNo(Number(mm[1]))}: bill BILL-${String(mm[2]).padStart(4, "0")} voided`); return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/purchase-orders\/(\d+)\/bill$/)) && m === "POST") {
    if (!isFin(user)) throw new HttpError(403, "Only administrators and accountants can create bills"); const id = Number(mm[1]), b = await readJson(ctx.req); const bid = await tx(db => O.billFromPO(db, id, b, user));
    await A("po.bill", "purchase_order", id, `${O.poNo(id)}: bill BILL-${String(bid).padStart(4, "0")} created`); return send(201, { id: bid });
  }
  return false;
}

module.exports = { route };
