// Online catalogue: public product list/detail (no login), product photos, CRM-side publishing controls.
// Products come from the same table as order management; only items marked "published" are ever shown, and never their cost.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { q, one, run } = require("./db");
const O = require("./orders/ops");
const audit = require("./audit");

const UP = path.join(__dirname, "..", "uploads", "catalog");
const IMG = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const MAX_IMG = 8 * 1024 * 1024, MAX_PER_PRODUCT = 8;
const DIVS = ["Motors", "Homes", "Technology", "Trading"];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const slugify = s => String(s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 70) || "item";
const money = n => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
const base = req => (process.env.PUBLIC_URL || `http://${req.headers.host || "localhost"}`).replace(/\/$/, "");

const PUB_SQL = `SELECT x.* FROM (${O.STOCK_SQL} WHERE p.published AND p.active) x`;
function availability(r) {
  if (!r.track_stock) return "Made to order";
  if (r.on_hand - r.committed > 1e-9) return "In stock";
  if (r.on_order > 1e-9) return "On order";
  return "Made to order";
}
const parseSpecs = t => String(t || "").split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => { const i = l.indexOf(":"); return i > 0 ? { k: l.slice(0, i).trim(), v: l.slice(i + 1).trim() } : { k: "", v: l }; }).slice(0, 40);
const imgUrl = (pid, name) => `/media/catalog/${pid}/${name}`;

async function imagesFor(ids) {
  const map = {}; if (!ids.length) return map;
  for (const r of await q("SELECT product_id, stored_name FROM product_images WHERE product_id = ANY($1) ORDER BY position, id", [ids])) (map[r.product_id] ||= []).push(imgUrl(r.product_id, r.stored_name));
  return map;
}
const shape = (r, imgs, full) => ({
  slug: r.slug, sku: r.sku, name: r.name, division: r.division, category: r.category, unit: r.unit, summary: r.summary, featured: r.featured,
  price: r.price_mode === "show" && r.default_price > 0 ? r.default_price : null, price_label: r.price_mode === "show" && r.default_price > 0 ? money(r.default_price) : "Price on request",
  availability: availability(r), can_alert: !!r.track_stock && availability(r) !== "In stock", images: imgs || [],
  ...(full ? { description: r.description, specs: parseSpecs(r.specs) } : {})
});

async function list(sp) {
  const where = [], args = [];
  const division = sp.get("division"), category = sp.get("category"), term = (sp.get("q") || "").trim().slice(0, 80).replace(/[%_]/g, "");
  if (DIVS.includes(division)) { args.push(division); where.push(`x.division=$${args.length}`); }
  if (category) { args.push(category); where.push(`x.category=$${args.length}`); }
  if (term) { args.push(`%${term}%`); const n = args.length; where.push(`(x.name ILIKE $${n} OR x.category ILIKE $${n} OR x.summary ILIKE $${n} OR x.sku ILIKE $${n})`); }
  const w = where.length ? " WHERE " + where.join(" AND ") : "";
  const order = { price_asc: "x.default_price ASC, x.name", price_desc: "x.default_price DESC, x.name", name: "x.name", new: "x.id DESC" }[sp.get("sort")] || "x.featured DESC, x.id DESC";
  const limit = Math.min(60, Number(sp.get("limit")) || 24), offset = Math.max(0, Number(sp.get("offset")) || 0);
  const rows = await q(`${PUB_SQL}${w} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`, args);
  const total = (await one(`SELECT COUNT(*)::int AS n FROM (${PUB_SQL}) x${w}`, args)).n;
  const imgs = await imagesFor(rows.map(r => r.id));
  const facets = await q(`SELECT x.division, x.category, COUNT(*)::int AS n FROM (${PUB_SQL}) x GROUP BY 1,2 ORDER BY 1,2`);
  return { total, items: rows.map(r => shape(r, (imgs[r.id] || []).slice(0, 2))), facets };
}

async function detail(slug) {
  const r = await one(`${PUB_SQL} WHERE x.slug=$1`, [slug]); if (!r) return null;
  const imgs = await imagesFor([r.id]);
  const related = (await q(`${PUB_SQL} WHERE x.id<>$1 AND (x.division=$2) ORDER BY (x.category IS NOT DISTINCT FROM $3) DESC, x.featured DESC, x.id DESC LIMIT 4`, [r.id, r.division, r.category]));
  const ri = await imagesFor(related.map(x => x.id));
  return { ...shape(r, imgs[r.id] || [], true), related: related.map(x => shape(x, (ri[x.id] || []).slice(0, 1))) };
}

// the enquiry basket arrives as JSON [{sku, qty}]; only real published products are kept
async function resolveBasket(raw) {
  let a; try { a = JSON.parse(raw); } catch { return []; } if (!Array.isArray(a)) return [];
  const out = [], seen = new Set();
  for (const x of a.slice(0, 30)) {
    const sku = String(x && x.sku || "").slice(0, 40); if (!sku || seen.has(sku)) continue; seen.add(sku);
    const r = await one("SELECT id,sku,name,division,category,unit,default_price FROM products WHERE sku=$1 AND published AND active", [sku]);
    if (r) out.push({ ...r, qty: Math.max(1, Math.min(100000, Math.round(Number(x.qty)) || 1)) });
  }
  return out;
}

// the items a customer asked about, with today's price and availability (no cost)
async function dealItems(dealId) {
  const rows = await q(`SELECT i.id, i.product_id, i.sku, i.name, i.qty, i.list_price, s.default_price AS price_now, s.slug, s.published, s.active, s.track_stock, s.on_hand, s.committed, s.on_order, s.unit
    FROM deal_items i LEFT JOIN (${O.STOCK_SQL}) s ON s.id=i.product_id WHERE i.deal_id=$1 ORDER BY i.id`, [dealId]);
  return rows.map(r => ({ id: r.id, product_id: r.product_id, sku: r.sku, name: r.name, qty: r.qty, unit: r.unit, list_price: r.list_price, price_now: r.price_now,
    availability: r.product_id ? availability(r) : "Product removed", free: r.track_stock ? r.on_hand - r.committed : null, slug: r.published && r.active ? r.slug : null }));
}

// ---------- product page rendered on the server so search engines can read it ----------
function productPage(req, p) {
  const url = `${base(req)}/product/${p.slug}`, img = p.images[0] ? base(req) + p.images[0] : "";
  const desc = (p.summary || `${p.name} from ROVARA ${p.division || ""}`).slice(0, 200);
  const ld = { "@context": "https://schema.org", "@type": "Product", name: p.name, sku: p.sku, description: desc, category: p.category || undefined, image: p.images.map(i => base(req) + i), brand: { "@type": "Brand", name: "ROVARA" },
    ...(p.price ? { offers: { "@type": "Offer", priceCurrency: "USD", price: p.price, url, availability: p.availability === "In stock" ? "https://schema.org/InStock" : "https://schema.org/PreOrder" } } : {}) };
  const specs = p.specs.length ? `<table class="specs">${p.specs.map(s => `<tr><th>${esc(s.k)}</th><td>${esc(s.v)}</td></tr>`).join("")}</table>` : "";
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base href="/">
<title>${esc(p.name)} – ROVARA</title><meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(url)}"><meta property="og:title" content="${esc(p.name)}"><meta property="og:description" content="${esc(desc)}">${img ? `<meta property="og:image" content="${esc(img)}">` : ""}<meta property="og:type" content="product">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Playfair+Display:wght@500;600;700&display=swap" rel="stylesheet">
<link rel="icon" type="image/png" href="assets/brand/favicon.png"><meta name="theme-color" content="#0B2D6B"><link rel="stylesheet" href="assets/style.css">
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>
</head><body>
<div id="site-header"></div>
<main><section class="block"><div class="wrap">
<nav class="crumbs"><a href="catalogue.html">Catalogue</a>${p.division ? ` › <a href="catalogue.html?division=${encodeURIComponent(p.division)}">${esc(p.division)}</a>` : ""}${p.category ? ` › <a href="catalogue.html?division=${encodeURIComponent(p.division || "")}&amp;category=${encodeURIComponent(p.category)}">${esc(p.category)}</a>` : ""}</nav>
<div class="pd">
  <div class="pd-gal">${p.images.length ? `<img id="pd-main" class="pd-main" src="${esc(p.images[0])}" alt="${esc(p.name)}">${p.images.length > 1 ? `<div class="pd-thumbs">${p.images.map((u, i) => `<img src="${esc(u)}" alt="${esc(p.name)} photo ${i + 1}" class="${i ? "" : "on"}" loading="lazy">`).join("")}</div>` : ""}` : `<div class="pd-main pd-none">Photo coming soon</div>`}</div>
  <div class="pd-info">
    <div class="eyebrow">${esc(p.division || "ROVARA")}${p.category ? " · " + esc(p.category) : ""}</div>
    <h1>${esc(p.name)}</h1>
    <div class="pd-price">${esc(p.price_label)}${p.price ? `<small> / ${esc(p.unit)}</small>` : ""}</div>
    <div class="pd-avail a-${p.availability === "In stock" ? "in" : p.availability === "On order" ? "on" : "mto"}">${esc(p.availability)}</div>
    ${p.summary ? `<p class="pd-sum">${esc(p.summary)}</p>` : ""}
    <div class="pd-buy"><label class="pd-qty">Quantity <input id="pd-qty" type="number" min="1" value="1"></label><button class="btn primary" id="pd-add" data-sku="${esc(p.sku)}" data-name="${esc(p.name)}" data-img="${esc(p.images[0] || "")}" data-slug="${esc(p.slug)}">Add to enquiry</button><a class="btn" id="pd-wa" hidden target="_blank" rel="noopener">WhatsApp us</a></div>
    <div class="small" id="pd-msg" role="status"></div>
    ${p.can_alert ? `<form class="pd-alert" id="pd-alert"><b>Not in stock right now?</b><div class="small">Leave your email and we will send one message when it is available again.</div><div class="pd-arow"><input type="email" id="pd-ae" placeholder="Your email" required aria-label="Your email"><button class="btn" type="submit">Notify me</button></div><div class="small" id="pd-am" role="status"></div></form>` : ""}
    <p class="small">No payment is taken online. Send us your enquiry and our team will confirm availability, price and delivery.</p>
  </div>
</div>
${p.description ? `<div class="pd-desc"><h2>About this item</h2>${p.description.split(/\n{2,}/).map(t => `<p>${esc(t).replace(/\n/g, "<br>")}</p>`).join("")}</div>` : ""}
${specs ? `<div class="pd-desc"><h2>Specifications</h2>${specs}</div>` : ""}
${p.related.length ? `<h2 style="margin-top:46px">You may also like</h2><div class="pgrid">${p.related.map(r => card(r)).join("")}</div>` : ""}
</div></section></main>
<div id="site-footer"></div>
<script src="assets/site.js"></script>
<script>
(function(){
  const add=document.getElementById("pd-add"), msg=document.getElementById("pd-msg"), main=document.getElementById("pd-main");
  add.onclick=function(){ const n=Math.max(1,parseInt(document.getElementById("pd-qty").value)||1); RB.add({sku:add.dataset.sku,name:add.dataset.name,img:add.dataset.img,slug:add.dataset.slug},n); msg.innerHTML='Added. <a href="enquiry.html"><b>View your enquiry</b></a> or keep browsing.'; };
  document.querySelectorAll(".pd-thumbs img").forEach(function(t){ t.onclick=function(){ main.src=t.src; document.querySelectorAll(".pd-thumbs img").forEach(function(x){x.classList.toggle("on",x===t)}); }; });
  const af=document.getElementById("pd-alert"); if(af) af.onsubmit=function(e){ e.preventDefault(); const m=document.getElementById("pd-am"); fetch("/api/public/stock-alert",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({sku:add.dataset.sku,email:document.getElementById("pd-ae").value})}).then(function(r){return r.json().then(function(j){m.textContent=r.ok?"Thank you. We will email you when it is back.":(j.error||"Could not save, please try again.");if(r.ok)af.reset();});}).catch(function(){m.textContent="Could not save, please try again.";}); };
  if (CONFIG.WHATSAPP) { const w=document.getElementById("pd-wa"); w.hidden=false; w.href="https://wa.me/"+CONFIG.WHATSAPP.replace(/\\D/g,"")+"?text="+encodeURIComponent("Hello ROVARA, I am interested in "+add.dataset.name+" ("+add.dataset.sku+"). Link: "+location.href); }
})();
</script>
</body></html>`;
}
function card(p) {
  return `<a class="pcard" href="product/${esc(p.slug)}"><div class="pimg">${p.images[0] ? `<img src="${esc(p.images[0])}" alt="${esc(p.name)}" loading="lazy">` : '<span>Photo coming soon</span>'}</div><div class="pbody"><div class="pcat">${esc(p.category || p.division || "")}</div><h3>${esc(p.name)}</h3><div class="pmeta"><b>${esc(p.price_label)}</b><span class="pav a-${p.availability === "In stock" ? "in" : p.availability === "On order" ? "on" : "mto"}">${esc(p.availability)}</span></div></div></a>`;
}

// ---------- public side (no login) ----------
async function site(req, res, url) {
  const p = url.pathname, json = (code, obj, cache) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": cache || "no-store" }); res.end(JSON.stringify(obj)); return true; };
  if (req.method === "POST" && p === "/api/public/stock-alert") { await stockAlert(req, json); return true; }
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  let mm;
  if (p === "/technology.html") { res.writeHead(301, { Location: "/trading.html" }); res.end(); return true; }
  if (p === "/quote.html") { res.writeHead(301, { Location: "/catalogue.html" + (DIVS.includes(url.searchParams.get("division")) ? "?division=" + url.searchParams.get("division") : "") }); res.end(); return true; }
  if (p === "/api/public/catalog") return json(200, await list(url.searchParams), "public, max-age=30");
  if ((mm = p.match(/^\/api\/public\/catalog\/([a-z0-9-]+)$/))) { const d = await detail(mm[1]); return d ? json(200, d, "public, max-age=30") : json(404, { error: "Not found" }); }
  if ((mm = p.match(/^\/product\/([a-z0-9-]+)$/))) {
    const d = await detail(mm[1]);
    if (!d) { res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" }); res.end('<!doctype html><meta charset="utf-8"><title>Not found</title><body style="font-family:sans-serif;padding:40px"><h1>That item is no longer listed</h1><p><a href="/catalogue.html">Browse the catalogue</a></p>'); return true; }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" }); res.end(productPage(req, d)); return true;
  }
  if ((mm = p.match(/^\/media\/catalog\/(\d+)\/([a-f0-9]{32}\.(?:jpg|png|webp))$/))) {
    const f = path.join(UP, mm[1], mm[2]); if (!f.startsWith(UP) || !fs.existsSync(f)) { res.writeHead(404); res.end("Not found"); return true; }
    res.writeHead(200, { "Content-Type": IMG[mm[2].split(".").pop()], "Cache-Control": "public, max-age=604800, immutable", "X-Content-Type-Options": "nosniff" }); fs.createReadStream(f).pipe(res); return true;
  }
  if (p === "/robots.txt") { res.writeHead(200, { "Content-Type": "text/plain" }); res.end(`User-agent: *\nDisallow: /crm/\nDisallow: /api/\nDisallow: /q/\nDisallow: /inv/\nDisallow: /cn/\nDisallow: /track/\nDisallow: /track.html\nDisallow: /pay/
Sitemap: ${base(req)}/sitemap.xml\n`); return true; }
  if (p === "/sitemap.xml") {
    const b = base(req), pages = ["", "motors.html", "homes.html", "trading.html", "catalogue.html", "about.html", "partnerships.html", "supplier.html", "investor.html", "faq.html", "contact.html"];
    const prods = await q("SELECT slug FROM products WHERE published AND active AND slug IS NOT NULL ORDER BY id");
    res.writeHead(200, { "Content-Type": "application/xml" });
    res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${pages.map(x => `<url><loc>${esc(b + "/" + x)}</loc></url>`).join("")}${prods.map(x => `<url><loc>${esc(b + "/product/" + x.slug)}</loc></url>`).join("")}</urlset>`); return true;
  }
  return false;
}

// ---------- back-in-stock alerts ----------
const alertHits = new Map();
async function stockAlert(req, json) {
  const ip = req.socket.remoteAddress, now = Date.now(), arr = (alertHits.get(ip) || []).filter(t => now - t < 600000); arr.push(now); alertHits.set(ip, arr);
  if (arr.length > 10) return json(429, { error: "Too many requests. Please try again later." });
  let raw = ""; for await (const c of req) { raw += c; if (raw.length > 2000) return json(413, { error: "Too large" }); }
  let b; try { b = JSON.parse(raw); } catch { return json(400, { error: "Bad request" }); }
  const email = String(b.email || "").trim().toLowerCase().slice(0, 160); if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email)) return json(400, { error: "Please enter a valid email address" });
  const r = await one(`${PUB_SQL} WHERE x.sku=$1`, [String(b.sku || "")]); if (!r || !shape(r, []).can_alert) return json(400, { error: "This item is available now" });
  await run("INSERT INTO stock_alerts(product_id,email) VALUES($1,$2) ON CONFLICT DO NOTHING", [r.id, email]); return json(200, { ok: true });
}
// emails everyone waiting on an item that now has free stock; each person gets one message
async function runAlerts() {
  const mail = require("./mail"), rows = await q("SELECT a.id,a.email,a.product_id FROM stock_alerts a WHERE a.notified_at IS NULL ORDER BY a.id LIMIT 200"); let sent = 0;
  for (const a of rows) {
    const r = await one(`${PUB_SQL} WHERE x.id=$1`, [a.product_id]);
    if (!r) { await run("UPDATE stock_alerts SET notified_at=now() WHERE id=$1", [a.id]); continue; } // unpublished or inactive: drop quietly
    if (availability(r) !== "In stock") continue;
    const link = mail.BASE() + "/product/" + r.slug;
    const ok = await mail.send({ to: a.email, subject: r.name + " is back in stock", html: mail.layout(r.name + " is back in stock", `<p>Good news: <b>${mail.esc(r.name)}</b> is available again.</p><p>Stock can go quickly, so send your enquiry soon.</p>`, link), text: r.name + " is back in stock: " + link });
    if (ok) { await run("UPDATE stock_alerts SET notified_at=now() WHERE id=$1", [a.id]); sent++; }
  }
  return sent;
}
function startAlerts() { const t = () => runAlerts().catch(e => console.error("stock alerts:", e.message)); setTimeout(t, 20000); setInterval(t, 10 * 60 * 1000); }

// ---------- CRM side (managers) ----------
async function uniqueSlug(name, id) {
  const b = slugify(name); let s = b, n = 1;
  while (await one("SELECT 1 AS x FROM products WHERE slug=$1 AND id<>$2", [s, id])) s = `${b}-${++n}`;
  return s;
}
async function readBody(req, limit) { const chunks = []; let n = 0; for await (const c of req) { n += c.length; if (n > limit) { const e = new Error("Photo is too large (max 8 MB)"); e.code = 413; throw e; } chunks.push(c); } return Buffer.concat(chunks); }
const sniff = b => b.length > 12 && (b[0] === 0xff && b[1] === 0xd8 ? "jpg" : b.slice(1, 4).toString() === "PNG" ? "png" : b.slice(0, 4).toString() === "RIFF" && b.slice(8, 12).toString() === "WEBP" ? "webp" : null);

async function route(ctx) {
  const { p, m, user, send, readJson, bad, HttpError, req } = ctx; let mm;
  if (!/^\/(products\/\d+\/(catalog|images)|product-images\/\d+(\/cover)?)$/.test(p)) return false;
  audit.skip();
  if (!require("./db").isMgr(user)) throw new HttpError(403, "Managing the online catalogue is available to managers, accountants and administrators");
  const A = (action, id, summary) => audit.write({ req, user, action: "catalog." + action, entity: "product", entityId: id, summary });
  const urls = async id => (await q("SELECT id, stored_name, position FROM product_images WHERE product_id=$1 ORDER BY position, id", [id])).map(r => ({ id: r.id, url: imgUrl(id, r.stored_name) }));
  if ((mm = p.match(/^\/products\/(\d+)\/catalog$/))) {
    const id = Number(mm[1]), r = await one("SELECT id,sku,name,published,featured,slug,summary,description,specs,price_mode FROM products WHERE id=$1", [id]); if (!r) throw new HttpError(404, "Product not found");
    if (m === "GET") return send(200, { ...r, images: await urls(id), waiting: (await one("SELECT COUNT(*)::int AS n FROM stock_alerts WHERE product_id=$1 AND notified_at IS NULL", [id])).n });
    if (m === "PATCH") {
      const b = await readJson(req), pub = "published" in b ? !!b.published : r.published;
      const summary = "summary" in b ? String(b.summary || "").trim().slice(0, 300) || null : r.summary, desc = "description" in b ? String(b.description || "").trim().slice(0, 8000) || null : r.description;
      const specs = "specs" in b ? String(b.specs || "").trim().slice(0, 4000) || null : r.specs, mode = "price_mode" in b ? (b.price_mode === "show" ? "show" : "request") : r.price_mode;
      if (pub && !(await one("SELECT 1 AS x FROM product_images WHERE product_id=$1", [id])) && b.confirm_no_photo !== true) throw bad("Add at least one photo before publishing, so the listing looks right.");
      const slug = r.slug || await uniqueSlug(r.name, id);
      await run("UPDATE products SET published=$1, featured=$2, slug=$3, summary=$4, description=$5, specs=$6, price_mode=$7 WHERE id=$8", [pub, "featured" in b ? !!b.featured : r.featured, slug, summary, desc, specs, mode, id]);
      await A(pub !== r.published ? (pub ? "publish" : "unpublish") : "update", id, `${r.sku} ${pub !== r.published ? (pub ? "published to the website" : "removed from the website") : "listing updated"}`);
      return send(200, { ok: true, slug });
    }
  }
  if ((mm = p.match(/^\/products\/(\d+)\/images$/)) && m === "PUT") {
    const id = Number(mm[1]); if (!await one("SELECT 1 AS x FROM products WHERE id=$1", [id])) throw new HttpError(404, "Product not found");
    if ((await one("SELECT COUNT(*)::int AS n FROM product_images WHERE product_id=$1", [id])).n >= MAX_PER_PRODUCT) throw bad(`A product can have up to ${MAX_PER_PRODUCT} photos`);
    let buf; try { buf = await readBody(req, MAX_IMG); } catch (e) { if (e.code === 413) throw new HttpError(413, e.message); throw e; }
    const ext = sniff(buf); if (!ext) throw bad("Only JPG, PNG or WebP photos are allowed");
    const stored = crypto.randomBytes(16).toString("hex") + "." + ext, dir = path.join(UP, String(id)); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, stored), buf);
    const pos = (await one("SELECT COALESCE(MAX(position),-1)+1 AS n FROM product_images WHERE product_id=$1", [id])).n;
    const r = await one("INSERT INTO product_images(product_id,stored_name,position) VALUES($1,$2,$3) RETURNING id", [id, stored, pos]);
    await A("photo", id, "Photo added"); return send(201, { id: r.id, url: imgUrl(id, stored) });
  }
  if ((mm = p.match(/^\/product-images\/(\d+)$/)) && m === "DELETE") {
    const r = await one("SELECT * FROM product_images WHERE id=$1", [Number(mm[1])]); if (!r) throw new HttpError(404, "Not found");
    try { fs.unlinkSync(path.join(UP, String(r.product_id), r.stored_name)); } catch {} await run("DELETE FROM product_images WHERE id=$1", [r.id]);
    const pr = await one("SELECT published FROM products WHERE id=$1", [r.product_id]);
    if (pr && pr.published && !(await one("SELECT 1 AS x FROM product_images WHERE product_id=$1", [r.product_id]))) { /* still listed; shows "Photo coming soon" */ }
    await A("photo", r.product_id, "Photo removed"); return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/product-images\/(\d+)\/cover$/)) && m === "POST") {
    const r = await one("SELECT * FROM product_images WHERE id=$1", [Number(mm[1])]); if (!r) throw new HttpError(404, "Not found");
    await run("UPDATE product_images SET position=(SELECT COALESCE(MIN(position),0)-1 FROM product_images WHERE product_id=$1) WHERE id=$2", [r.product_id, r.id]); return send(200, { ok: true });
  }
  return false;
}

module.exports = { site, route, dealItems, runAlerts, startAlerts, resolveBasket, uniqueSlug, UP, DIVS };
