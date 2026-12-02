// ROVARA site server: serves the static site and emails form submissions through Resend.
// Zero dependencies. Run:  node --env-file=.env server.js
const http = require("http"), fs = require("fs"), path = require("path");

const PORT = process.env.PORT || 8050;
const TO = process.env.TO_EMAIL;
const FROM = process.env.FROM_EMAIL || "ROVARA Website <onboarding@resend.dev>";
const KEY = process.env.RESEND_API_KEY;
const ROOT = __dirname;
const crmDb = require("./crm/db"), crm = require("./crm/api"), catalog = require("./crm/catalog");
const CRM_PUBLIC = path.join(ROOT, "crm", "public");
const LOG = path.join(ROOT, "submissions.jsonl");

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const validEmail = s => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(s || "");

// simple per-IP rate limit: 8 submissions / 10 minutes
const hits = new Map();
function limited(ip) {
  const now = Date.now(), arr = (hits.get(ip) || []).filter(t => now - t < 600000);
  arr.push(now); hits.set(ip, arr); return arr.length > 8;
}

async function sendMail(form, data) {
  const rows = Object.entries(data).map(([k, v]) =>
    `<tr><td style="padding:6px 12px;color:#666;vertical-align:top"><b>${esc(k)}</b></td><td style="padding:6px 12px">${esc(v).replace(/\n/g, "<br>")}</td></tr>`).join("");
  const text = Object.entries(data).map(([k, v]) => `${k}: ${v}`).join("\n");
  const subjectName = data.name || data.company || data.contact || data.organisation || "website visitor";
  const body = {
    from: FROM, to: [TO],
    subject: `[ROVARA] ${form} – ${String(subjectName).slice(0, 60).replace(/[\r\n]/g, " ")}`,
    html: `<h2 style="font-family:sans-serif">${esc(form)}</h2><table style="font-family:sans-serif;font-size:14px;border-collapse:collapse">${rows}</table>`,
    text
  };
  if (validEmail(data.email)) body.reply_to = data.email;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${await r.text()}`);
}

async function handleSubmit(req, res) {
  const json = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
  const ip = req.socket.remoteAddress;
  if (limited(ip)) return json(429, { error: "Too many submissions. Please try again later." });
  let raw = "";
  for await (const c of req) { raw += c; if (raw.length > 50000) return json(413, { error: "Too large" }); }
  let p; try { p = JSON.parse(raw); } catch { return json(400, { error: "Bad request" }); }
  const { form, ...fields } = p;
  if (fields.website) return json(200, { ok: true }); // honeypot: pretend success
  const allowed = ["Supplier Registration", "Investor Enquiry", "Catalogue Enquiry"];
  if (!allowed.includes(form)) return json(400, { error: "Unknown form" });
  const data = {};
  for (const [k, v] of Object.entries(fields)) if (typeof v === "string" && v.trim()) data[k.slice(0, 40)] = v.slice(0, 5000);
  let basket = [];
  if (form === "Catalogue Enquiry") { // turn the basket into readable lines using real, published products only
    const items = basket = await catalog.resolveBasket(data.basket); delete data.basket;
    if (items.length) {
      data.items = items.map(i => `${i.qty} × ${i.name} (${i.sku})`).join("\n");
      data.category = items[0].category || ""; data.quantity = String(items.reduce((a, i) => a + i.qty, 0));
      const count = {}; items.forEach(i => { if (i.division) count[i.division] = (count[i.division] || 0) + 1; });
      data.division = Object.keys(count).sort((a, b) => count[b] - count[a])[0] || data.division || "";
    }
    if (!data.items && !data.message) return json(400, { error: "Add some items from the catalogue or write a message" });
  }
  if (!data.email || !validEmail(data.email)) return json(400, { error: "A valid email is required" });

  // always keep a local copy so nothing is lost if email fails
  fs.appendFile(LOG, JSON.stringify({ at: new Date().toISOString(), form, ...data }) + "\n", () => {});
  await crm.ingestLead(form, data, basket); // also create the lead in the internal CRM
  try {
    await sendMail(form, data);
    json(200, { ok: true });
  } catch (e) {
    console.error("Email failed:", e.message);
    json(502, { error: "Could not send email" });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (req.method === "POST" && url.pathname === "/api/submit") return handleSubmit(req, res);
  if (url.pathname.startsWith("/api/crm/")) return crm.handle(req, res, url);
  if ((await catalog.site(req, res, url)) === true) return;
  if (url.pathname.startsWith("/q/") || url.pathname.startsWith("/track/") || url.pathname.startsWith("/inv/") || url.pathname.startsWith("/cn/") || url.pathname.startsWith("/pay/") || url.pathname.startsWith("/api/public/")) {
    if ((await crm.handlePublic(req, res, url)) !== false) return;
    res.writeHead(404); return res.end("Not found");
  }
  if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }
  if (url.pathname === "/crm" || url.pathname.startsWith("/crm/")) {
    let rel = decodeURIComponent(url.pathname.slice(4)) || "/"; if (rel === "/") rel = "/index.html";
    const f = path.join(CRM_PUBLIC, rel);
    if (!f.startsWith(CRM_PUBLIC)) { res.writeHead(404); return res.end("Not found"); }
    return fs.readFile(f, (err, buf) => {
      if (err) { res.writeHead(404); return res.end("Not found"); }
      res.writeHead(200, { "Content-Type": TYPES[path.extname(f)] || "application/octet-stream", "Cache-Control": "no-cache", "X-Robots-Tag": "noindex" });
      res.end(buf);
    });
  }
  let p = decodeURIComponent(url.pathname); if (p === "/") p = "/index.html";
  const file = path.join(ROOT, p);
  const allowedDirs = ["assets"], first = p.split("/")[1];
  const isPage = /^\/[a-z]+\.html$/.test(p);
  if (!file.startsWith(ROOT) || !(isPage || allowedDirs.includes(first))) { res.writeHead(404); return res.end("Not found"); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(buf);
  });
});
crmDb.init().then(() => require("./crm/finance/ledger").ensureChart()).then(() => require("./crm/finance/ledger").tx(db => require("./crm/orders/stock").backfillValuation(db))).then(() => crmDb.ensureAdmin()).then(() => {
  crm.startScheduler(); catalog.startAlerts(); require("./crm/payments").startSweeper();
  require("./crm/finance/extras").startScheduler();
  server.listen(PORT, () => {
    console.log(`ROVARA running on http://localhost:${PORT}`);
    if (!KEY || !TO) console.warn("WARNING: RESEND_API_KEY or TO_EMAIL missing in .env. Forms will fail to email (submissions still logged).");
  });
}).catch(e => { console.error("Database startup failed:", e.message); process.exit(1); });
