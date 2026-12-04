// Documents (file uploads + required-document checklist) and shipment tracking
// (milestone events, a control-tower list, and a public customer tracking page).
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { q, one, run, STAGES, stageIndex, isMgr } = require("./db");
const audit = require("./audit");
const mail = require("./mail");

const UPLOAD_DIR = path.join(__dirname, "..", "uploads");
const MAX_BYTES = 15 * 1024 * 1024;
const TYPES = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", csv: "text/csv", txt: "text/plain", zip: "application/zip" };
const INLINE_OK = new Set(["pdf", "jpg", "jpeg", "png", "webp"]);

const CHECKLIST = [
  { key: "po", label: "Signed quotation / purchase order", category: "Quotation / PO", gate: "confirmed" },
  { key: "payproof", label: "Deposit payment proof", category: "Payment proof", gate: "sourcing" },
  { key: "invoice", label: "Supplier / commercial invoice", category: "Commercial invoice", gate: "transit" },
  { key: "packing", label: "Packing list", category: "Packing list", gate: "transit" },
  { key: "bl", label: "Bill of lading / airway bill", category: "Bill of lading / AWB", gate: "transit" },
  { key: "insurance", label: "Cargo insurance certificate", category: "Insurance", gate: "transit" },
  { key: "inspection", label: "Inspection report / photos", category: "Inspection / photos", gate: "transit" },
  { key: "customs", label: "Customs declaration", category: "Customs declaration", gate: "customs" },
  { key: "duty", label: "Duty / tax receipt", category: "Duty receipt", gate: "delivered" },
  { key: "pod", label: "Proof of delivery (signed)", category: "Proof of delivery", gate: "delivered" }
];
const DOC_CATEGORIES = [...new Set(CHECKLIST.map(c => c.category)), "Contract", "ID / KYC", "Other"];

const EVENT_TYPES = [
  { key: "supplier_ordered", label: "Order placed with supplier", public: "We have placed your order with the supplier" },
  { key: "goods_ready", label: "Goods ready / inspected", public: "Your goods are ready and inspected" },
  { key: "shipped", label: "Shipped from origin", stage: "transit", public: "Your order has shipped" },
  { key: "port_transit", label: "Arrived at transit port", public: "Your shipment reached a transit port" },
  { key: "port_dest", label: "Arrived at destination port", stage: "transit", public: "Your shipment arrived at the destination port" },
  { key: "customs_started", label: "Customs clearance started", stage: "customs", public: "Customs clearance has started" },
  { key: "customs_cleared", label: "Customs cleared", stage: "customs", public: "Your shipment has cleared customs" },
  { key: "out_for_delivery", label: "Out for delivery", stage: "customs", public: "Your order is out for delivery" },
  { key: "delivered", label: "Delivered", stage: "delivered", public: "Your order has been delivered" },
  { key: "delay", label: "Delay", public: "There is a delay with your shipment" },
  { key: "eta_update", label: "ETA updated", public: "Your delivery date was updated" },
  { key: "note", label: "Update", public: "Update on your order" }
];
const evt = k => EVENT_TYPES.find(e => e.key === k);
const FRIENDLY = { enquiry: "Enquiry received", qualified: "Enquiry reviewed", quotation: "Quotation sent", negotiation: "Finalising your order", confirmed: "Order confirmed", sourcing: "Sourcing your goods", transit: "On the way", customs: "Customs & clearance", delivered: "Delivered" };
const TRACK_STEPS = [["confirmed", "Order confirmed"], ["sourcing", "Sourcing"], ["transit", "In transit"], ["customs", "Customs & clearance"], ["delivered", "Delivered"]];

function checklistFor(dealId, docs, skips) {
  const cats = new Set(docs.map(d => d.category)), sk = new Set(skips);
  return CHECKLIST.map(c => ({ ...c, done: cats.has(c.category), skipped: sk.has(c.key) && !cats.has(c.category) }));
}
async function ensureToken(dealId) {
  const d = await one("SELECT track_token FROM deals WHERE id=$1", [dealId]);
  if (d.track_token) return d.track_token;
  const t = crypto.randomBytes(16).toString("hex");
  await run("UPDATE deals SET track_token=$1 WHERE id=$2 AND track_token IS NULL", [t, dealId]);
  return (await one("SELECT track_token FROM deals WHERE id=$1", [dealId])).track_token;
}

async function dealExtras(deal, user) {
  const documents = await q("SELECT d.id,d.category,d.name,d.mime,d.size,d.created_at,u.name AS user_name FROM documents d LEFT JOIN users u ON u.id=d.uploaded_by WHERE d.deal_id=$1 ORDER BY d.id DESC", [deal.id]);
  const skips = (await q("SELECT item_key FROM checklist_skips WHERE deal_id=$1", [deal.id])).map(r => r.item_key);
  const events = await q("SELECT e.*,u.name AS user_name FROM shipment_events e LEFT JOIN users u ON u.id=e.created_by WHERE e.deal_id=$1 ORDER BY e.occurred_on DESC, e.id DESC", [deal.id]);
  events.forEach(e => e.label = evt(e.type)?.label || e.type);
  return { documents, checklist: checklistFor(deal.id, documents, skips), events, eventTypes: EVENT_TYPES.map(({ key, label, stage }) => ({ key, label, stage })), docCategories: DOC_CATEGORIES, trackToken: stage(deal) ? await ensureToken(deal.id) : deal.track_token };
}
const stage = d => stageIndex(d.stage) >= stageIndex("confirmed"); // only orders get a tracking link

async function readBody(req, limit) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) { const e = new Error("File is too large (max 15 MB)"); e.code = 413; throw e; } chunks.push(c); }
  return Buffer.concat(chunks);
}
const cleanName = s => String(s || "file").replace(/[\\/\0-\x1f"<>|?*:]/g, "_").trim().slice(-120) || "file";

async function route(ctx) {
  const { p, m, url, user, send, readJson, bad, str, dateOrNull, HttpError } = ctx;
  const admin = isMgr(user);
  let mm;

  // ----- documents -----
  if ((mm = p.match(/^\/deals\/(\d+)\/documents$/)) && m === "PUT") {
    const dealId = Number(mm[1]), d = await one("SELECT customer_id FROM deals WHERE id=$1", [dealId]); if (!d) throw new HttpError(404, "Deal not found");
    const name = cleanName(url.searchParams.get("name")), ext = (name.split(".").pop() || "").toLowerCase();
    if (!TYPES[ext]) throw bad("That file type is not allowed. Use PDF, image, Word, Excel, CSV, text or ZIP.");
    const category = DOC_CATEGORIES.includes(url.searchParams.get("category")) ? url.searchParams.get("category") : "Other";
    let buf; try { buf = await readBody(ctx.req, MAX_BYTES); } catch (e) { if (e.code === 413) throw new HttpError(413, e.message); throw e; }
    if (!buf.length) throw bad("The file is empty");
    const stored = crypto.randomBytes(16).toString("hex") + "." + ext;
    fs.mkdirSync(path.join(UPLOAD_DIR, String(dealId)), { recursive: true });
    fs.writeFileSync(path.join(UPLOAD_DIR, String(dealId), stored), buf);
    const doc = await one("INSERT INTO documents(deal_id,category,name,stored_name,mime,size,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id", [dealId, category, name, stored, TYPES[ext], buf.length, user.id]);
    await ctx.log(dealId, d.customer_id, user.id, "document", `Uploaded ${category}: ${name}`);
    return send(201, { id: doc.id });
  }
  if ((mm = p.match(/^\/documents\/(\d+)\/file$/)) && (m === "GET" || m === "HEAD")) {
    const doc = await one("SELECT * FROM documents WHERE id=$1", [Number(mm[1])]); if (!doc) throw new HttpError(404, "Document not found");
    const file = path.join(UPLOAD_DIR, String(doc.deal_id), doc.stored_name), ext = doc.stored_name.split(".").pop();
    if (!file.startsWith(UPLOAD_DIR) || !fs.existsSync(file)) throw new HttpError(404, "File is missing on the server");
    const inline = url.searchParams.get("inline") === "1" && INLINE_OK.has(ext);
    if (!inline) await audit.write({ req: ctx.req, user, action: "document.download", entity: "document", entityId: doc.id, summary: `${doc.category}: ${doc.name}` });
    ctx.res.writeHead(200, { "Content-Type": doc.mime, "Content-Length": doc.size, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=300",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(doc.name)}`, "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox" });
    return fs.createReadStream(file).pipe(ctx.res);
  }
  if ((mm = p.match(/^\/documents\/(\d+)$/)) && m === "DELETE") {
    const doc = await one("SELECT * FROM documents WHERE id=$1", [Number(mm[1])]); if (!doc) throw new HttpError(404, "Document not found");
    if (!admin && doc.uploaded_by !== user.id) throw new HttpError(403, "Only the uploader or an admin can delete this document");
    try { fs.unlinkSync(path.join(UPLOAD_DIR, String(doc.deal_id), doc.stored_name)); } catch {}
    const d = await one("SELECT customer_id FROM deals WHERE id=$1", [doc.deal_id]);
    await run("DELETE FROM documents WHERE id=$1", [doc.id]); await ctx.log(doc.deal_id, d.customer_id, user.id, "document", `Deleted ${doc.category}: ${doc.name}`);
    return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/deals\/(\d+)\/checklist\/([a-z]+)$/)) && m === "POST") {
    const dealId = Number(mm[1]), key = mm[2]; if (!CHECKLIST.some(c => c.key === key)) throw bad("Unknown checklist item");
    const b = await readJson(ctx.req);
    if (b.skip) await run("INSERT INTO checklist_skips VALUES($1,$2) ON CONFLICT DO NOTHING", [dealId, key]); else await run("DELETE FROM checklist_skips WHERE deal_id=$1 AND item_key=$2", [dealId, key]);
    return send(200, { ok: true });
  }

  // ----- shipment events -----
  if ((mm = p.match(/^\/deals\/(\d+)\/shipment-events$/)) && m === "POST") {
    const dealId = Number(mm[1]), d = await one("SELECT d.*, c.name AS cname, c.email AS cemail FROM deals d JOIN customers c ON c.id=d.customer_id WHERE d.id=$1", [dealId]); if (!d) throw new HttpError(404, "Deal not found");
    const b = await readJson(ctx.req), et = evt(b.type); if (!et) throw bad("Choose an update type");
    const on = dateOrNull(b.occurred_on) || ctx.localDate();
    await run("INSERT INTO shipment_events(deal_id,type,location,note,occurred_on,is_public,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)", [dealId, et.key, str(b.location, 120), str(b.note, 500), on, b.is_public !== false, user.id]);
    await ctx.log(dealId, d.customer_id, user.id, "shipment", `${et.label}${b.location ? " · " + b.location : ""}${b.note ? ": " + b.note : ""}`);
    if (et.key === "eta_update" && dateOrNull(b.eta)) await ctx.patchDeal(dealId, { eta: b.eta }, user);
    if (et.stage && stageIndex(d.stage) < stageIndex(et.stage)) await ctx.patchDeal(dealId, { stage: et.stage }, user);
    if (et.key === "delivered") {
      const paid = (await one("SELECT COALESCE(SUM(CASE WHEN kind='refund' THEN -amount ELSE amount END),0) AS p FROM payments WHERE deal_id=$1", [dealId])).p, bal = d.value - paid;
      if (bal > 0.5 && (d.owner_id || user.id)) await run("INSERT INTO tasks(title,deal_id,assignee_id,due_date,is_auto) VALUES($1,$2,$3,$4,true)", [`Delivered: collect outstanding balance of $${Math.round(bal).toLocaleString()}`, dealId, d.owner_id || user.id, ctx.localDate(new Date(Date.now() + 864e5))]);
    }
    let emailed = false;
    if (b.notify && d.cemail) {
      const tok = await ensureToken(dealId), link = `${mail.BASE()}/track/${tok}`;
      emailed = await mail.send({ to: d.cemail, reply_to: user.email, subject: `${et.public} – ${d.title}`,
        html: mail.layout(et.public, `<p>Hello ${mail.esc(d.cname)},</p><p><b>${mail.esc(et.label)}</b>${b.location ? " · " + mail.esc(b.location) : ""}${b.note ? "<br>" + mail.esc(b.note) : ""}</p><p>You can follow your order any time using the link below.</p>`, link).replace("View online", "Track my order"),
        text: `${et.public}. Track your order: ${link}` });
    }
    return send(201, { ok: true, emailed });
  }
  if ((mm = p.match(/^\/shipment-events\/(\d+)$/)) && m === "DELETE") {
    const e = await one("SELECT * FROM shipment_events WHERE id=$1", [Number(mm[1])]); if (!e) throw new HttpError(404, "Not found");
    if (!admin && e.created_by !== user.id) throw new HttpError(403, "Only the creator or an admin can delete this update");
    await run("DELETE FROM shipment_events WHERE id=$1", [e.id]); return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/deals\/(\d+)\/tracking-email$/)) && m === "POST") {
    const d = await one("SELECT d.id,d.title,d.stage,c.name,c.email FROM deals d JOIN customers c ON c.id=d.customer_id WHERE d.id=$1", [Number(mm[1])]); if (!d) throw new HttpError(404, "Deal not found");
    if (!d.email) throw bad("This customer has no email address");
    const link = `${mail.BASE()}/track/${await ensureToken(d.id)}`;
    const ok = await mail.send({ to: d.email, reply_to: user.email, subject: `Track your order – ${d.title}`, html: mail.layout("Track your order", `<p>Hello ${mail.esc(d.name)},</p><p>You can follow every step of your order, from sourcing to delivery, using the link below.</p>`, link).replace("View online", "Track my order"), text: `Track your order: ${link}` });
    if (!ok) throw new HttpError(502, "Email could not be sent"); return send(200, { ok: true });
  }

  // ----- shipments control tower -----
  if (p === "/shipments" && m === "GET") {
    const td = ctx.localDate();
    const rows = await q(`SELECT d.id,d.title,d.stage,d.division,d.category,d.value,d.eta,d.etd,d.carrier,d.shipment_ref,d.ship_mode,d.ship_origin,d.ship_destination,d.stage_changed_at,
      c.name AS customer_name, c.company AS customer_company, u.name AS owner_name,
      COALESCE((SELECT SUM(CASE WHEN p.kind='refund' THEN -p.amount ELSE p.amount END) FROM payments p WHERE p.deal_id=d.id),0) AS paid,
      (SELECT array_agg(DISTINCT x.category) FROM documents x WHERE x.deal_id=d.id) AS doc_cats,
      (SELECT array_agg(s.item_key) FROM checklist_skips s WHERE s.deal_id=d.id) AS skips,
      (SELECT e.type FROM shipment_events e WHERE e.deal_id=d.id ORDER BY e.occurred_on DESC, e.id DESC LIMIT 1) AS last_type,
      (SELECT e.occurred_on FROM shipment_events e WHERE e.deal_id=d.id ORDER BY e.occurred_on DESC, e.id DESC LIMIT 1) AS last_on
      FROM deals d JOIN customers c ON c.id=d.customer_id LEFT JOIN users u ON u.id=d.owner_id
      WHERE d.status<>'lost' AND ($1::boolean OR d.owner_id IS NULL OR d.owner_id=$2) AND (d.stage IN ('confirmed','sourcing','transit','customs') OR (d.stage='delivered' AND d.delivered_at > now() - interval '14 days'))
      ORDER BY (d.eta IS NULL), d.eta, d.id`, [isMgr(user), user.id]);
    rows.forEach(r => {
      const cur = stageIndex(r.stage), cats = new Set(r.doc_cats || []), sk = new Set(r.skips || []);
      const need = CHECKLIST.filter(c => stageIndex(c.gate) <= Math.min(cur + 1, 8) && !sk.has(c.key));
      r.docs_needed = need.length; r.docs_done = need.filter(c => cats.has(c.category)).length; r.docs_missing = need.filter(c => !cats.has(c.category)).map(c => c.label);
      r.last_label = r.last_type ? evt(r.last_type)?.label : null; r.overdue = !!(r.eta && r.eta < td && r.stage !== "delivered");
      delete r.doc_cats; delete r.skips;
    });
    return send(200, rows);
  }
  return false;
}

// ---------- public tracking page ----------
function trackHtml(deal, events, pay = "") {
  const e = mail.esc, co = process.env.COMPANY_NAME || "ROVARA International Ltd", cur = stageIndex(deal.stage), delivered = deal.stage === "delivered";
  const fmt = d => d ? new Date(d + (String(d).length <= 10 ? "T00:00" : "")).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";
  const stepIdx = Math.max(0, TRACK_STEPS.findIndex(s => s[0] === deal.stage)), active = cur < stageIndex("confirmed") ? -1 : stepIdx;
  const overdue = deal.eta && !delivered && new Date(deal.eta + "T23:59:59") < new Date();
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>Track your order – ${e(co)}</title><link rel="icon" href="/assets/brand/favicon.png">
<style>*{box-sizing:border-box}body{margin:0;background:#eef2f9;font:15px/1.5 Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0e1b3d}
.w{max-width:720px;margin:22px auto 40px;padding:0 14px}.card{background:#fff;border-radius:18px;box-shadow:0 20px 60px -30px rgba(11,45,107,.5);overflow:hidden;border-bottom:6px solid #D4AF37}
.head{background:#0B2D6B;color:#fff;padding:22px 26px;display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}.head img{height:64px;background:#fff;border-radius:10px;padding:4px 10px}.head h1{margin:0;font-size:1.25rem}.head small{opacity:.75;display:block}
.body{padding:24px 26px}.status{font-size:1.5rem;font-weight:800;color:#0B2D6B;margin:0}.sub{color:#64708f;margin:2px 0 18px}
.steps{display:flex;gap:6px;margin:18px 0 22px}.st{flex:1;text-align:center;font-size:.7rem;font-weight:700;color:#8b97b3}.st i{display:block;height:7px;border-radius:5px;background:#dde4f2;margin-bottom:7px}.st.done i{background:#0B2D6B}.st.cur i{background:linear-gradient(90deg,#D4AF37,#e8c95a)}.st.cur,.st.done{color:#0B2D6B}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:22px}.grid div{background:#f5f7fc;border-radius:12px;padding:11px 14px}.grid label{display:block;font-size:.66rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#64708f}.grid b{font-size:.98rem}
h3{margin:0 0 10px;font-size:1rem}ul{list-style:none;margin:0;padding:0;position:relative}ul::before{content:"";position:absolute;left:6px;top:8px;bottom:8px;width:2px;background:#e1e7f3}
li{position:relative;padding:0 0 16px 26px}li::before{content:"";position:absolute;left:0;top:5px;width:14px;height:14px;border-radius:50%;background:#0B2D6B;border:3px solid #fff;box-shadow:0 0 0 2px #0B2D6B}li small{color:#64708f;display:block}
.late{color:#b42318}.foot{text-align:center;color:#64708f;font-size:.8rem;padding:0 20px 22px}@media(max-width:520px){.grid{grid-template-columns:1fr}.head,.body{padding:18px}}</style></head><body><div class="w"><div class="card">
<div class="head"><img src="/assets/brand/logo-header.png" alt="${e(co)}"><div style="text-align:right"><h1>Track your order</h1><small>RV-${String(deal.id).padStart(4, "0")} · ${e(deal.title)}</small></div></div><div class="body">
<p class="status">${e(FRIENDLY[deal.stage] || "In progress")}</p><p class="sub">${delivered ? "Your order has been delivered. Thank you!" : deal.eta ? `Estimated delivery: <b class="${overdue ? "late" : ""}">${fmt(deal.eta)}</b>${overdue ? " (revised date to follow)" : ""}` : "We will share an estimated delivery date as soon as it is confirmed."}</p>
<div class="steps">${TRACK_STEPS.map((s, i) => `<div class="st ${i < active || delivered ? "done" : i === active ? "cur" : ""}"><i></i>${s[1]}</div>`).join("")}</div>
<div class="grid">${deal.ship_origin || deal.ship_destination ? `<div><label>Route</label><b>${e(deal.ship_origin || "—")} → ${e(deal.ship_destination || "—")}</b></div>` : ""}${deal.carrier ? `<div><label>Carrier</label><b>${e(deal.carrier)}</b></div>` : ""}${deal.shipment_ref ? `<div><label>Tracking / container ref</label><b>${e(deal.shipment_ref)}</b></div>` : ""}${deal.ship_mode ? `<div><label>Mode</label><b>${e(deal.ship_mode)}</b></div>` : ""}${deal.etd ? `<div><label>Departure</label><b>${fmt(deal.etd)}</b></div>` : ""}</div>
<h3>Updates</h3>${events.length ? `<ul>${events.map(x => `<li><b>${e(evt(x.type)?.label || "Update")}</b>${x.location ? " · " + e(x.location) : ""}<small>${fmt(x.occurred_on)}${x.note ? " · " + e(x.note) : ""}</small></li>`).join("")}</ul>` : '<p class="sub">No shipping updates yet. Check back soon.</p>'}
${pay}</div><div class="foot">${e(co)} · Questions? Reply to the email we sent you.</div></div></div></body></html>`;
}

// ---------- "track my order" lookup: order reference + the email or phone we hold for the customer ----------
const lookHits = new Map(); // key -> timestamps
const tooMany = (key, max, ms) => { const now = Date.now(), a = (lookHits.get(key) || []).filter(t => now - t < ms); a.push(now); lookHits.set(key, a); if (lookHits.size > 5000) for (const [k, v] of lookHits) if (!v.some(t => now - t < ms)) lookHits.delete(k); return a.length > max; };
const digits = s => String(s || "").replace(/\D/g, "");
async function trackLookup(req, res) {
  const json = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); };
  let raw = ""; for await (const c of req) { raw += c; if (raw.length > 2000) return json(413, { error: "Too large" }); }
  let b; try { b = JSON.parse(raw); } catch { return json(400, { error: "Bad request" }); }
  const ref = String(b.ref || "").trim().toUpperCase().replace(/\s+/g, ""), contact = String(b.contact || "").trim().toLowerCase().slice(0, 160), m = ref.match(/^(RV|SO)-?0*(\d{1,9})$/);
  if (!m || !contact) return json(400, { error: "Enter your order reference (like RV-0012) and the email or phone number you gave us." });
  if (tooMany("ip:" + req.socket.remoteAddress, 12, 600000) || tooMany("ref:" + m[1] + m[2], 8, 3600000)) return json(429, { error: "Too many attempts. Please try again later or contact us." });
  const miss = async () => { await new Promise(r => setTimeout(r, 400)); return json(404, { error: "We could not find an order matching those details. Check the reference and the email or phone you gave us, or contact us." }); };
  let dealId = Number(m[2]);
  if (m[1] === "SO") { const o = await one("SELECT deal_id FROM orders WHERE id=$1 AND status<>'cancelled'", [dealId]); if (!o || !o.deal_id) return miss(); dealId = o.deal_id; }
  const d = await one("SELECT d.id, d.stage, c.email, c.phone FROM deals d JOIN customers c ON c.id=d.customer_id WHERE d.id=$1", [dealId]);
  if (!d || !stage(d)) return miss();
  const okMail = contact.includes("@") && d.email && d.email.trim().toLowerCase() === contact, pd = digits(contact), okPhone = !contact.includes("@") && pd.length >= 7 && digits(d.phone).length >= 7 && digits(d.phone).slice(-7) === pd.slice(-7);
  if (!okMail && !okPhone) return miss();
  return json(200, { url: "/track/" + await ensureToken(d.id) });
}

async function publicHandle(req, res, url) {
  if (req.method === "POST" && url.pathname === "/api/public/track-lookup") { await trackLookup(req, res); return true; }
  const mm = url.pathname.match(/^\/track\/([a-f0-9]{32})$/);
  if (!mm || req.method !== "GET") return false;
  const send = (code, body) => { res.writeHead(code, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" }); res.end(body); };
  try {
    const deal = await one("SELECT id,title,stage,eta,etd,carrier,shipment_ref,ship_mode,ship_origin,ship_destination FROM deals WHERE track_token=$1", [mm[1]]);
    if (!deal) return send(404, "<h1 style='font-family:sans-serif'>Tracking link not found</h1>");
    const events = await q("SELECT type,location,note,occurred_on FROM shipment_events WHERE deal_id=$1 AND is_public ORDER BY occurred_on DESC, id DESC", [deal.id]);
    send(200, trackHtml(deal, events, await require("./payments").payBox("track", mm[1])));
  } catch (e) { console.error("track page error:", e); send(500, "Server error"); }
}

module.exports = { route, dealExtras, publicHandle, CHECKLIST, EVENT_TYPES };
