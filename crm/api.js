// CRM JSON API (PostgreSQL). Mounted by server.js at /api/crm/*
const crypto = require("crypto");
const mail = require("./mail");
const quotes = require("./quotes");
const logistics = require("./logistics");
const importer = require("./importer");
const exporter = require("./exporter");
const orders = require("./orders/routes");
const finance = require("./finance/routes");
const finPages = require("./finance/pages");
const L = require("./finance/ledger"), FO = require("./finance/ops");
const audit = require("./audit");
const { ROLES, isMgr, pool, q, one, run, STAGES, DIVISIONS, SOURCES, stageIndex, hashPassword, verifyPassword } = require("./db");

const COOKIE = "rv_crm";
const SESSION_MS = 1000 * 60 * 60 * 12;
const sha = s => crypto.createHash("sha256").update(s).digest("hex");

const { HttpError, bad } = require("./errors");

function parseCookies(req) {
  const o = {}; (req.headers.cookie || "").split(";").forEach(p => { const i = p.indexOf("="); if (i > 0) o[p.slice(0, i).trim()] = p.slice(i + 1).trim(); }); return o;
}
async function currentUser(req) {
  const tok = parseCookies(req)[COOKIE]; if (!tok) return null;
  const row = await one("SELECT u.id,u.name,u.email,u.role,s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND u.active", [sha(tok)]);
  if (!row || row.expires_at < Date.now()) return null;
  return { id: row.id, name: row.name, email: row.email, role: row.role };
}
async function readJson(req, limit = 200000) {
  let raw = ""; for await (const c of req) { raw += c; if (raw.length > limit) throw new HttpError(413, "Too large"); }
  if (!raw) return {};
  try { const b = JSON.parse(raw); audit.body(b); return b; } catch { throw bad("Invalid JSON"); }
}

const str = (v, max = 500) => (v == null ? null : String(v).trim().slice(0, max) || null);
const num = v => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : 0; };
const dateOrNull = v => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const nowIso = () => new Date().toISOString();
const pad = n => String(n).padStart(2, "0");
const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const log = (dealId, customerId, userId, type, text, at) =>
  run("INSERT INTO activities(deal_id,customer_id,user_id,type,text,created_at) VALUES($1,$2,$3,$4,$5,$6)", [dealId, customerId, userId, type, text, at || nowIso()]);

const DEAL_SELECT = `SELECT d.*, c.name AS customer_name, c.company AS customer_company, c.email AS customer_email, c.phone AS customer_phone, c.country AS customer_country,
  u.name AS owner_name,
  (SELECT COUNT(*) FROM tasks t WHERE t.deal_id=d.id AND t.done_at IS NULL) AS open_tasks,
  (SELECT o.id FROM orders o WHERE o.deal_id=d.id AND o.status<>'cancelled' LIMIT 1) AS order_id,
  COALESCE((SELECT SUM(CASE WHEN p.kind='refund' THEN -p.amount ELSE p.amount END) FROM payments p WHERE p.deal_id=d.id),0) AS paid,
  (SELECT q.deposit_pct FROM quotes q WHERE q.deal_id=d.id AND q.status='accepted' ORDER BY q.id DESC LIMIT 1) AS deposit_pct,
  (SELECT COUNT(*) FROM quotes q WHERE q.deal_id=d.id AND q.status IN ('draft','sent','accepted')) AS live_quotes,
  (SELECT COUNT(*) FROM tasks t WHERE t.deal_id=d.id AND t.done_at IS NULL AND t.due_date < CURRENT_DATE_PLACEHOLDER) AS overdue_tasks
  FROM deals d JOIN customers c ON c.id=d.customer_id LEFT JOIN users u ON u.id=d.owner_id`;
const dealSelect = () => DEAL_SELECT.replace("CURRENT_DATE_PLACEHOLDER", `'${localDate()}'`);

// ---------- access control ----------
// admin + manager: everything. sales: only their own deals plus unassigned ones; no costs/margin, no investors/suppliers.
async function dealOwnerCheck(user, dealId) {
  if (isMgr(user)) return;
  const d = await one("SELECT owner_id FROM deals WHERE id=$1", [dealId]);
  if (!d) throw new HttpError(404, "Deal not found");
  if (d.owner_id !== null && d.owner_id !== user.id) throw new HttpError(403, "This deal is assigned to a colleague");
}
async function guardPath(user, p, m) {
  if (isMgr(user)) return;
  let mm, dealId = null;
  if ((mm = p.match(/^\/deals\/(\d+)/))) dealId = Number(mm[1]);
  else if ((mm = p.match(/^\/quotes\/(\d+)/))) dealId = (await one("SELECT deal_id FROM quotes WHERE id=$1", [Number(mm[1])]))?.deal_id;
  else if ((mm = p.match(/^\/payments\/(\d+)/))) dealId = (await one("SELECT deal_id FROM payments WHERE id=$1", [Number(mm[1])]))?.deal_id;
  else if ((mm = p.match(/^\/costs\/(\d+)/))) throw new HttpError(403, "Costs are visible to managers and admins only");
  else if ((mm = p.match(/^\/documents\/(\d+)/))) dealId = (await one("SELECT deal_id FROM documents WHERE id=$1", [Number(mm[1])]))?.deal_id;
  else if ((mm = p.match(/^\/shipment-events\/(\d+)/))) dealId = (await one("SELECT deal_id FROM shipment_events WHERE id=$1", [Number(mm[1])]))?.deal_id;
  else if ((mm = p.match(/^\/tasks\/(\d+)/))) {
    const t = await one("SELECT deal_id,assignee_id FROM tasks WHERE id=$1", [Number(mm[1])]);
    if (t && t.deal_id) dealId = t.deal_id; else if (t && t.assignee_id !== user.id) throw new HttpError(403, "This task belongs to a colleague");
  }
  if (dealId) await dealOwnerCheck(user, dealId);
}
const VISIBLE_DEAL_SQL = "(d.owner_id IS NULL OR d.owner_id=$ME)";
const customerVisibleSql = "(c.type='customer' AND (NOT EXISTS (SELECT 1 FROM deals d WHERE d.customer_id=c.id) OR EXISTS (SELECT 1 FROM deals d WHERE d.customer_id=c.id AND (d.owner_id IS NULL OR d.owner_id=$ME))))";

// ---------- customers ----------
async function upsertCustomer(c, source) {
  if (c.id) { const r = await one("SELECT id FROM customers WHERE id=$1", [c.id]); if (!r) throw bad("Customer not found"); return r.id; }
  const name = str(c.name, 120); if (!name) throw bad("Customer name is required");
  const email = str(c.email, 160), type = c.type || "customer";
  if (email) { const ex = await one("SELECT id FROM customers WHERE lower(email)=lower($1) AND type=$2", [email, type]); if (ex) return ex.id; }
  return (await one("INSERT INTO customers(name,company,email,phone,country,type,source,notes) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
    [name, str(c.company, 120), email, str(c.phone, 40), str(c.country, 80), type, str(c.source || source, 40), str(c.notes, 2000)])).id;
}

// ---------- deals ----------
async function createDeal(body, userId, source) {
  const customerId = await upsertCustomer(body.customer || { id: body.customer_id }, body.source);
  const division = DIVISIONS.includes(body.division) ? body.division : null; if (!division) throw bad("Division is required");
  const stage = STAGES.some(s => s.id === body.stage) ? body.stage : "enquiry";
  const title = str(body.title, 160) || `${body.category || division} enquiry`;
  const row = await one(`INSERT INTO deals(title,customer_id,division,category,quantity,value,stage,max_stage,owner_id,expected_close,source,details)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, [title, customerId, division, str(body.category, 80), Math.max(1, parseInt(body.quantity) || 1), num(body.value), stage, stageIndex(stage),
    body.owner_id ? Number(body.owner_id) : null, dateOrNull(body.expected_close), str(body.source || source, 40), str(body.details, 4000)]);
  await log(row.id, customerId, userId, "created", `Deal created${source ? " from " + source : ""}`);
  return row.id;
}

async function patchDeal(id, body, user) {
  const d = await one("SELECT * FROM deals WHERE id=$1", [id]); if (!d) throw new HttpError(404, "Deal not found");
  const sets = {}, t = nowIso();
  if ("title" in body) sets.title = str(body.title, 160) || d.title;
  if ("division" in body && DIVISIONS.includes(body.division)) sets.division = body.division;
  for (const k of ["category", "carrier", "shipment_ref", "ship_mode", "ship_origin", "ship_destination", "ship_vessel"]) if (k in body) sets[k] = str(body[k], 80);
  if ("etd" in body) sets.etd = dateOrNull(body.etd);
  if ("details" in body) sets.details = str(body.details, 4000);
  if ("quantity" in body) sets.quantity = Math.max(1, parseInt(body.quantity) || 1);
  if ("value" in body && !(await one("SELECT 1 AS x FROM quotes WHERE deal_id=$1 AND status IN ('draft','sent','accepted') LIMIT 1", [id]))) sets.value = num(body.value);
  if ("expected_close" in body) sets.expected_close = dateOrNull(body.expected_close);
  if ("eta" in body) sets.eta = dateOrNull(body.eta);
  if ("owner_id" in body) {
    sets.owner_id = body.owner_id ? Number(body.owner_id) : null;
    if (sets.owner_id) { const o = await one("SELECT name FROM users WHERE id=$1", [sets.owner_id]); if (!o) throw bad("Owner not found"); if (sets.owner_id !== d.owner_id) { await log(id, d.customer_id, user.id, "assigned", `Assigned to ${o.name}`); if (sets.owner_id !== user.id) notifyAssigned(sets.owner_id, `Deal assigned to you: ${d.title}`, `<p>${mail.esc(user.name)} assigned you a deal worth $${Math.round(d.value).toLocaleString()}.</p>`, "/crm/#/pipeline"); } }
  }
  if ("stage" in body && body.stage !== d.stage) {
    const si = stageIndex(body.stage); if (si < 0) throw bad("Unknown stage");
    sets.stage = body.stage; sets.stage_changed_at = t; sets.max_stage = Math.max(d.max_stage, si);
    if (d.status === "lost") { sets.status = "open"; sets.lost_reason = null; sets.closed_at = null; }
    if (si >= stageIndex("confirmed") && !d.confirmed_at) sets.confirmed_at = t;
    if (body.stage === "delivered") { sets.delivered_at = t; sets.closed_at = t; } else { sets.delivered_at = null; if (d.status !== "lost") sets.closed_at = null; }
    await log(id, d.customer_id, user.id, "stage", `Stage: ${STAGES[stageIndex(d.stage)].name} → ${STAGES[si].name}`);
  }
  if (body.status === "lost" && d.status !== "lost") {
    sets.status = "lost"; sets.lost_reason = str(body.lost_reason, 200) || "Not specified"; sets.closed_at = t;
    await log(id, d.customer_id, user.id, "lost", `Marked lost: ${sets.lost_reason}`);
  } else if (body.status === "open" && d.status === "lost") {
    sets.status = "open"; sets.lost_reason = null; sets.closed_at = null; await log(id, d.customer_id, user.id, "reopened", "Deal reopened");
  }
  for (const k of ["title", "division", "value", "owner_id", "stage", "status", "expected_close", "eta", "etd", "quantity"]) if (k in sets) audit.note(k, d[k], sets[k]);
  const keys = Object.keys(sets); if (!keys.length) return;
  await run(`UPDATE deals SET ${keys.map((k, i) => `${k}=$${i + 1}`).join(",")} WHERE id=$${keys.length + 1}`, [...keys.map(k => sets[k]), id]);
}

// ---------- stats ----------
async function stats(user) {
  const deals = isMgr(user) ? await q("SELECT * FROM deals") : await q("SELECT * FROM deals WHERE owner_id IS NULL OR owner_id=$1", [user.id]);
  const dealIds = deals.map(d => d.id);
  const cust = await q("SELECT id,name,company FROM customers");
  const cmap = Object.fromEntries(cust.map(c => [c.id, c]));
  const t = Date.now(), DAY = 864e5, ts = s => (s ? new Date(s).getTime() : null);
  const open = deals.filter(d => d.status === "open" && d.stage !== "delivered");
  const live = deals.filter(d => d.status !== "lost");
  const confirmedPlus = live.filter(d => stageIndex(d.stage) >= stageIndex("confirmed"));
  const lost = deals.filter(d => d.status === "lost");
  const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);

  const kpis = {
    openDeals: open.length,
    pipelineValue: open.reduce((a, d) => a + d.value, 0),
    weightedValue: open.reduce((a, d) => a + d.value * STAGES[stageIndex(d.stage)].prob / 100, 0),
    wonThisMonth: confirmedPlus.filter(d => ts(d.confirmed_at) >= monthStart.getTime()).reduce((a, d) => a + d.value, 0),
    winRate: confirmedPlus.length + lost.length ? Math.round(100 * confirmedPlus.length / (confirmedPlus.length + lost.length)) : 0,
    newEnquiries30: deals.filter(d => t - ts(d.created_at) < 30 * DAY).length,
    inFulfilment: live.filter(d => ["confirmed", "sourcing", "transit", "customs"].includes(d.stage)).length,
    delivered: live.filter(d => d.stage === "delivered").length,
    overdueEta: live.filter(d => d.eta && d.stage !== "delivered" && new Date(d.eta).getTime() < t).length,
    avgCycleDays: (() => { const x = live.filter(d => d.delivered_at).map(d => (ts(d.delivered_at) - ts(d.created_at)) / DAY); return x.length ? +(x.reduce((a, b) => a + b, 0) / x.length).toFixed(1) : 0; })()
  };
  const byStage = STAGES.map(s => {
    const ds = open.filter(d => d.stage === s.id).concat(s.id === "delivered" ? live.filter(d => d.stage === "delivered") : []);
    const age = ds.length ? ds.reduce((a, d) => a + (t - ts(d.stage_changed_at)) / DAY, 0) / ds.length : 0;
    return { id: s.id, name: s.name, count: ds.length, value: ds.reduce((a, d) => a + d.value, 0), avgDays: +age.toFixed(1) };
  });
  const funnel = STAGES.map((s, i) => ({ id: s.id, name: s.name, count: deals.filter(d => d.max_stage >= i).length }));
  const months = [];
  for (let i = 5; i >= 0; i--) { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - i); months.push(d.toISOString().slice(0, 7)); }
  const monthly = months.map(m => ({
    month: m,
    enquiries: deals.filter(d => (d.created_at || "").startsWith(m)).length,
    won: confirmedPlus.filter(d => (d.confirmed_at || "").startsWith(m)).reduce((a, d) => a + d.value, 0),
    delivered: live.filter(d => (d.delivered_at || "").startsWith(m)).length
  }));
  const group = (arr, key) => { const m = {}; arr.forEach(d => { const k = d[key] || "Other"; m[k] = (m[k] || 0) + 1; }); return Object.entries(m).map(([name, v]) => ({ name, v })).sort((a, b) => b.v - a.v); };
  const byDivision = DIVISIONS.map(n => ({ name: n, count: live.filter(d => d.division === n).length, value: live.filter(d => d.division === n).reduce((a, d) => a + d.value, 0) }));
  const bySource = group(deals, "source");
  const lostReasons = group(lost, "lost_reason").slice(0, 5);
  const topMap = {}; live.forEach(d => { topMap[d.customer_id] = (topMap[d.customer_id] || 0) + d.value; });
  const topCustomers = Object.entries(topMap).map(([id, v]) => ({ name: cmap[id]?.company || cmap[id]?.name, v })).sort((a, b) => b.v - a.v).slice(0, 5);
  const recent = await q(`SELECT a.type,a.text,a.created_at,a.deal_id,d.title,u.name AS user_name FROM activities a LEFT JOIN deals d ON d.id=a.deal_id LEFT JOIN users u ON u.id=a.user_id WHERE a.deal_id = ANY($1::int[]) ORDER BY a.id DESC LIMIT 8`, [dealIds]);
  const users = isMgr(user) ? await q("SELECT id,name FROM users WHERE active") : await q("SELECT id,name FROM users WHERE id=$1", [user.id]);
  const owners = users.map(u => { const mine = open.filter(d => d.owner_id === u.id); return { name: u.name, deals: mine.length, value: mine.reduce((a, d) => a + d.value, 0) }; }).filter(o => o.deals).sort((a, b) => b.value - a.value);
  const fin = await quotes.financeStats(user, deals);
  return { kpis, byStage, funnel, monthly, byDivision, bySource, lostReasons, topCustomers, recent, owners, unassigned: open.filter(d => !d.owner_id).length, cash: fin.cash, margin: fin.margin };
}

async function activityTrend(dealId) {
  const rows = await q(`SELECT to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS d, COUNT(*) AS c FROM activities
    WHERE deal_id=$1 AND created_at >= now() - interval '30 days' AND type IN ('note','call','email','meeting') GROUP BY 1`, [dealId]);
  const m = Object.fromEntries(rows.map(r => [r.d, r.c])); const out = [];
  for (let i = 29; i >= 0; i--) { const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10); out.push({ d, c: m[d] || 0 }); }
  return out;
}
function dealScore(d, trend) {
  if (d.status === "lost") return 0;
  const base = Math.round(25 + STAGES[stageIndex(d.stage)].prob * 0.7);
  const recent = trend.slice(-7).reduce((a, x) => a + x.c, 0);
  const age = (Date.now() - new Date(d.stage_changed_at).getTime()) / 864e5;
  const adj = Math.min(10, recent * 3) - Math.min(25, Math.max(0, age - 10) * 1.5);
  return Math.max(1, Math.min(100, Math.round(base + adj)));
}

// ---------- tasks, notifications, digest ----------
const TASK_SELECT = `SELECT t.*, d.title AS deal_title, d.stage AS deal_stage, c.name AS customer_name, c.company AS customer_company, u.name AS assignee_name
  FROM tasks t LEFT JOIN deals d ON d.id=t.deal_id LEFT JOIN customers c ON c.id=d.customer_id LEFT JOIN users u ON u.id=t.assignee_id`;

function notifyAssigned(userId, subject, bodyHtml, path) {
  (async () => {
    const u = await one("SELECT email,name,is_demo FROM users WHERE id=$1", [userId]);
    if (!u || u.is_demo) return;
    await mail.send({ to: u.email, subject: "[ROVARA ERP] " + subject, html: mail.layout(subject, bodyHtml, mail.BASE() + path), text: subject + "\n" + mail.BASE() + path });
  })().catch(e => console.error("notify failed:", e.message));
}

// least-loaded real user gets new website leads
async function pickOwner() {
  const r = await one(`SELECT u.id FROM users u WHERE u.is_demo=false AND u.active ORDER BY (SELECT COUNT(*) FROM deals d WHERE d.owner_id=u.id AND d.status='open' AND d.stage<>'delivered'), u.id LIMIT 1`);
  return r ? r.id : null;
}

async function runDigest({ dry = false } = {}) {
  const users = await q("SELECT id,name,email FROM users WHERE is_demo=false AND active"), td = localDate(), out = [];
  for (const u of users) {
    const rows = await q(`${TASK_SELECT} WHERE t.done_at IS NULL AND t.assignee_id=$1 AND t.due_date <= $2 ORDER BY t.due_date, t.id`, [u.id, td]);
    if (!rows.length) continue;
    const overdue = rows.filter(r => r.due_date < td), due = rows.filter(r => r.due_date === td);
    const li = r => `<li style="margin:6px 0"><b>${mail.esc(r.title)}</b>${r.deal_title ? " · " + mail.esc(r.deal_title) : ""} <span style="color:#6b7690">(${r.due_date === td ? "today" : "due " + r.due_date})</span></li>`;
    const html = mail.layout(`Good morning ${u.name.split(" ")[0]}: ${overdue.length} overdue, ${due.length} due today`,
      `${overdue.length ? `<p style="color:#b42318;font-weight:700">Overdue</p><ul>${overdue.map(li).join("")}</ul>` : ""}${due.length ? `<p style="font-weight:700">Due today</p><ul>${due.map(li).join("")}</ul>` : ""}`, mail.BASE() + "/crm/#/tasks");
    out.push({ user: u.name, overdue: overdue.length, today: due.length });
    if (!dry) await mail.send({ to: u.email, subject: `[ROVARA ERP] ${overdue.length} overdue, ${due.length} due today`, html, text: `${overdue.length} overdue, ${due.length} due today. ${mail.BASE()}/crm/#/tasks` });
  }
  return out;
}
function startScheduler() {
  if (process.env.CRM_DIGEST === "off") return;
  const hour = Number(process.env.CRM_DIGEST_HOUR || 8);
  const tick = async () => {
    try {
      const now = new Date(), td = localDate(now);
      if (now.getHours() < hour) return;
      const last = await one("SELECT value FROM settings WHERE key='digest_last'");
      if (last && last.value === td) return;
      await run("INSERT INTO settings VALUES('digest_last',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [td]);
      const sent = await runDigest(); if (sent.length) console.log("CRM: daily task digest sent to", sent.length, "user(s)");
    } catch (e) { console.error("digest failed:", e.message); }
  };
  setTimeout(tick, 15000); setInterval(tick, 10 * 60 * 1000);
}

// hooks that keep the books in step with CRM payments and costs (they throw, so the CRM action can be undone by the caller)
const finHooks = {
  paymentCreated: (id, user) => L.tx(db => FO.crmPaymentCreated(db, id, user)),
  paymentDeleted: (id, user) => L.tx(db => FO.crmPaymentDeleted(db, id, user)),
  costCreated: (id, user) => L.tx(db => FO.crmCostCreated(db, id, user)),
  costDeleted: (id, user) => L.tx(db => FO.crmCostDeleted(db, id, user))
};

// ---------- router ----------
const failHits = new Map();
const rateOk = (map, key, max, windowMs) => { const t = Date.now(), a = (map.get(key) || []).filter(x => t - x < windowMs); a.push(t); map.set(key, a); return a.length <= max; };
const forgotHits = new Map();
const MIN_PW = 10;
const pwProblem = (pw, email) => String(pw || "").length < MIN_PW ? `Use at least ${MIN_PW} characters.` : String(pw).toLowerCase() === String(email || "").toLowerCase() ? "The password can't be your email address." : null;

async function startSession(req, userId) {
  const tok = crypto.randomBytes(32).toString("hex");
  await run("DELETE FROM sessions WHERE expires_at < $1", [Date.now()]);
  await run("INSERT INTO sessions VALUES($1,$2,$3)", [sha(tok), userId, Date.now() + SESSION_MS]);
  const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  return `${COOKIE}=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${secure}`;
}
async function createResetLink(userId) {
  const tok = crypto.randomBytes(32).toString("hex");
  await run("DELETE FROM password_resets WHERE user_id=$1 OR expires_at < $2", [userId, Date.now()]);
  await run("INSERT INTO password_resets(token_hash,user_id,expires_at) VALUES($1,$2,$3)", [sha(tok), userId, Date.now() + 60 * 60 * 1000]);
  return `${mail.BASE()}/crm/#/reset/${tok}`;
}
async function emailResetLink(u, link, intro) {
  return mail.send({ to: u.email, subject: "[ROVARA ERP] Reset your password", html: mail.layout("Reset your password", `<p>Hello ${mail.esc(u.name)},</p><p>${intro} This link works once and expires in 1 hour. If you did not ask for this, you can ignore this email.</p>`, link).replace("Open in ERP", "Choose a new password"), text: `Reset your ROVARA ERP password (valid 1 hour): ${link}` });
}

async function handle(req, res, url) {
  const p = url.pathname.replace(/^\/api\/crm/, "") || "/", m = req.method;
  return audit.track(req, p, () => currentUser(req), async (st) => {
    const send = (code, obj, headers = {}) => { st.status = code; res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers }); res.end(JSON.stringify(obj)); };
    let actor = null;
    try {
      if (m !== "GET" && m !== "HEAD" && !(m === "PUT" && (/^\/deals\/\d+\/documents$/.test(p) || p === "/finance/attachments" || /^\/products\/\d+\/images$/.test(p))) && !String(req.headers["content-type"] || "").includes("application/json")) throw bad("JSON required");

      // ----- public auth endpoints -----
      if (p === "/login" && m === "POST") {
        audit.skip();
        const ip = audit.clientIp(req);
        if (!rateOk(failHits, ip, 20, 900000)) throw new HttpError(429, "Too many attempts. Try again in a few minutes.");
        const b = await readJson(req), email = String(b.email || "").trim();
        const u = await one("SELECT * FROM users WHERE lower(email)=lower($1) AND is_demo=false", [email]);
        const fail = async (why) => { await audit.write({ req, user: null, name: email.slice(0, 80), action: "auth.login_failed", entity: "user", entityId: u?.id ?? null, summary: why }); };
        if (u && u.locked_until && new Date(u.locked_until) > new Date()) { await fail("Account locked"); throw new HttpError(429, "This account is temporarily locked after too many wrong passwords. Try again in 15 minutes or use “Forgot password”."); }
        if (!u || !verifyPassword(String(b.password || ""), u.pass_hash)) {
          if (u) { const n = u.failed_attempts + 1; await run("UPDATE users SET failed_attempts=$1, locked_until=$2 WHERE id=$3", [n >= 5 ? 0 : n, n >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null, u.id]); }
          await fail(u ? "Wrong password" : "Unknown email"); throw new HttpError(401, "Wrong email or password");
        }
        if (!u.active) { await fail("Deactivated account"); throw new HttpError(403, "This account has been deactivated. Please contact an administrator."); }
        await run("UPDATE users SET failed_attempts=0, locked_until=NULL, last_login_at=now() WHERE id=$1", [u.id]);
        await audit.write({ req, user: u, action: "auth.login", entity: "user", entityId: u.id, summary: "Signed in" });
        return send(200, { ok: true }, { "Set-Cookie": await startSession(req, u.id) });
      }
      if (p === "/logout" && m === "POST") {
        audit.skip();
        const tok = parseCookies(req)[COOKIE]; const u = await currentUser(req);
        if (tok) await run("DELETE FROM sessions WHERE token_hash=$1", [sha(tok)]);
        if (u) await audit.write({ req, user: u, action: "auth.logout", entity: "user", entityId: u.id, summary: "Signed out" });
        return send(200, { ok: true }, { "Set-Cookie": `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` });
      }
      if (p === "/forgot" && m === "POST") {
        audit.skip();
        const b = await readJson(req), email = String(b.email || "").trim().toLowerCase();
        if (!rateOk(forgotHits, audit.clientIp(req), 5, 3600000) || !rateOk(forgotHits, "e:" + email, 3, 3600000)) throw new HttpError(429, "Too many requests. Please try again later.");
        const u = email ? await one("SELECT * FROM users WHERE lower(email)=$1 AND is_demo=false AND active", [email]) : null;
        if (u) { const link = await createResetLink(u.id); await emailResetLink(u, link, "We received a request to reset your password."); await audit.write({ req, user: u, action: "auth.reset_requested", entity: "user", entityId: u.id, summary: "Password reset requested" }); }
        return send(200, { ok: true, message: "If that email belongs to an account, a reset link is on its way." });
      }
      if (p === "/reset" && m === "POST") {
        audit.skip();
        const b = await readJson(req);
        if (!rateOk(forgotHits, "r:" + audit.clientIp(req), 20, 3600000)) throw new HttpError(429, "Too many attempts. Please try again later.");
        const row = await one("SELECT r.*, u.email, u.name, u.id AS uid FROM password_resets r JOIN users u ON u.id=r.user_id WHERE r.token_hash=$1 AND r.used_at IS NULL AND r.expires_at > $2 AND u.active", [sha(String(b.token || "")), Date.now()]);
        if (!row) throw bad("This reset link is invalid or has expired. Request a new one.");
        const prob = pwProblem(b.password, row.email); if (prob) throw bad(prob);
        await run("UPDATE users SET pass_hash=$1, failed_attempts=0, locked_until=NULL WHERE id=$2", [hashPassword(String(b.password)), row.uid]);
        await run("UPDATE password_resets SET used_at=now() WHERE token_hash=$1", [row.token_hash]);
        await run("DELETE FROM sessions WHERE user_id=$1", [row.uid]);
        await audit.write({ req, user: { id: row.uid, name: row.name }, action: "auth.password_reset", entity: "user", entityId: row.uid, summary: "Password reset with emailed link" });
        return send(200, { ok: true });
      }

      const user = await currentUser(req);
      if (!user) throw new HttpError(401, "Not signed in");
      actor = user;
      await guardPath(user, p, m);

      if (p === "/me") return send(200, { ...user, mgr: isMgr(user) });
      if (p === "/me/password" && m === "POST") {
        audit.skip();
        const b = await readJson(req), u = await one("SELECT * FROM users WHERE id=$1", [user.id]);
        if (!verifyPassword(String(b.current || ""), u.pass_hash)) { await audit.write({ req, user, action: "auth.password_change_failed", entity: "user", entityId: user.id, summary: "Wrong current password" }); throw bad("Your current password is not correct."); }
        const prob = pwProblem(b.next, u.email); if (prob) throw bad(prob);
        await run("UPDATE users SET pass_hash=$1 WHERE id=$2", [hashPassword(String(b.next)), user.id]);
        const tok = parseCookies(req)[COOKIE]; await run("DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2", [user.id, sha(tok)]);
        await audit.write({ req, user, action: "auth.password_change", entity: "user", entityId: user.id, summary: "Changed own password" });
        return send(200, { ok: true });
      }
      if (p === "/meta") return send(200, { stages: STAGES, divisions: DIVISIONS, sources: SOURCES, roles: ROLES, users: await q("SELECT id,name,role FROM users WHERE active ORDER BY name") });
      if (p === "/stats") return send(200, await stats(user));

      // ----- admin: users + audit -----
      if (p === "/users" && m === "GET") {
        if (user.role !== "admin") throw new HttpError(403, "Admins only");
        return send(200, await q("SELECT id,name,email,role,active,last_login_at,created_at,is_demo FROM users WHERE is_demo=false ORDER BY active DESC, name"));
      }
      if (p === "/users" && m === "POST") {
        if (user.role !== "admin") throw new HttpError(403, "Admins only");
        const b = await readJson(req);
        if (!str(b.name) || !str(b.email)) throw bad("Name and email are required"); const prob = pwProblem(b.password, b.email); if (prob) throw bad(prob);
        try { await run("INSERT INTO users(name,email,pass_hash,role) VALUES($1,$2,$3,$4)", [str(b.name, 100), str(b.email, 160), hashPassword(String(b.password)), ROLES.includes(b.role) ? b.role : "sales"]); }
        catch (e) { if (e.code === "23505") throw bad("That email is already in use"); throw e; }
        return send(201, { ok: true });
      }
      let mm;
      if ((mm = p.match(/^\/users\/(\d+)$/)) && m === "PATCH") {
        if (user.role !== "admin") throw new HttpError(403, "Admins only");
        const id = Number(mm[1]), t = await one("SELECT * FROM users WHERE id=$1 AND is_demo=false", [id]); if (!t) throw new HttpError(404, "User not found");
        const b = await readJson(req), sets = {};
        if ("name" in b && str(b.name)) sets.name = str(b.name, 100);
        if ("role" in b) { if (!ROLES.includes(b.role)) throw bad("Unknown role"); sets.role = b.role; }
        if ("active" in b) sets.active = !!b.active;
        const losingAdmin = t.role === "admin" && ((sets.role && sets.role !== "admin") || sets.active === false);
        if (id === user.id && (sets.active === false || (sets.role && sets.role !== "admin"))) throw bad("You can't remove your own admin access or deactivate yourself.");
        if (losingAdmin && (await one("SELECT COUNT(*) c FROM users WHERE role='admin' AND active AND is_demo=false AND id<>$1", [id])).c < 1) throw bad("There must be at least one active administrator.");
        for (const k of Object.keys(sets)) audit.note(k, t[k], sets[k]);
        audit.target("user", id);
        const keys = Object.keys(sets); if (keys.length) await run(`UPDATE users SET ${keys.map((k, i) => `${k}=$${i + 1}`).join(",")} WHERE id=$${keys.length + 1}`, [...keys.map(k => sets[k]), id]);
        if (sets.active === false || (sets.role && sets.role !== t.role)) await run("DELETE FROM sessions WHERE user_id=$1", [id]);
        return send(200, { ok: true });
      }
      if ((mm = p.match(/^\/users\/(\d+)\/reset-link$/)) && m === "POST") {
        if (user.role !== "admin") throw new HttpError(403, "Admins only");
        const t = await one("SELECT * FROM users WHERE id=$1 AND is_demo=false AND active", [Number(mm[1])]); if (!t) throw new HttpError(404, "User not found");
        const link = await createResetLink(t.id), emailed = await emailResetLink(t, link, `${user.name} asked us to help you choose a new password.`);
        return send(200, { link, emailed });
      }
      if (p === "/audit" && m === "GET") {
        if (user.role !== "admin") throw new HttpError(403, "Admins only");
        const data = await audit.list(url.searchParams);
        if (url.searchParams.get("format") === "csv") {
          const esc = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
          res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="audit-log.csv"', "Cache-Control": "no-store" });
          return res.end(["time,user,action,entity,entity_id,summary,ip", ...data.rows.map(r => [new Date(r.at).toISOString(), r.user_name, r.action, r.entity, r.entity_id, r.summary, r.ip].map(esc).join(","))].join("\n"));
        }
        return send(200, data);
      }

      // ----- deals -----
      if (p === "/deals" && m === "GET") {
        const sp = url.searchParams, where = [], args = [], add = v => { args.push(v); return "$" + args.length; };
        if (!isMgr(user)) where.push(`(d.owner_id IS NULL OR d.owner_id=${add(user.id)})`);
        if (sp.get("q")) { const l = add(`%${sp.get("q")}%`); where.push(`(d.title ILIKE ${l} OR c.name ILIKE ${l} OR c.company ILIKE ${l} OR d.category ILIKE ${l})`); }
        if (sp.get("division")) where.push(`d.division=${add(sp.get("division"))}`);
        if (sp.get("source")) where.push(`d.source=${add(sp.get("source"))}`);
        if (sp.get("owner") === "none") where.push("d.owner_id IS NULL"); else if (sp.get("owner")) where.push(`d.owner_id=${add(Number(sp.get("owner")) || 0)}`);
        if (sp.get("status") !== "all") where.push("d.status='open'");
        return send(200, await q(`${dealSelect()} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY d.id DESC LIMIT 1000`, args));
      }
      if (p === "/deals" && m === "POST") { const b = await readJson(req); const id = await createDeal(b, user.id, b.source ? null : "CRM"); audit.target("deal", id); return send(201, { id }); }

      if ((mm = p.match(/^\/deals\/(\d+)$/))) {
        const id = Number(mm[1]);
        if (m === "GET") {
          const d = await one(`${dealSelect()} WHERE d.id=$1`, [id]); if (!d) throw new HttpError(404, "Deal not found");
          const acts = await q("SELECT a.*,u.name AS user_name FROM activities a LEFT JOIN users u ON u.id=a.user_id WHERE a.deal_id=$1 ORDER BY a.id DESC", [id]);
          const trend = await activityTrend(id);
          const tasks = await q(TASK_SELECT + " WHERE t.deal_id=$1 ORDER BY (t.done_at IS NOT NULL), t.due_date NULLS LAST, t.id", [id]);
          return send(200, { deal: d, items: await require("./catalog").dealItems(id), activities: acts, trend, score: dealScore(d, trend), tasks, ...(await quotes.dealExtras(d, user)), ...(await logistics.dealExtras(d, user)), order: await one("SELECT id, status FROM orders WHERE deal_id=$1 AND status<>'cancelled'", [id]) });
        }
        if (m === "PATCH") { await patchDeal(id, await readJson(req), user); return send(200, { ok: true }); }
        if (m === "DELETE") { if (user.role !== "admin") throw new HttpError(403, "Admins only"); await run("DELETE FROM deals WHERE id=$1", [id]); require("fs").rmSync(require("path").join(__dirname, "..", "uploads", String(id)), { recursive: true, force: true }); return send(200, { ok: true }); }
      }
      if ((mm = p.match(/^\/deals\/(\d+)\/activities$/)) && m === "POST") {
        const id = Number(mm[1]), d = await one("SELECT customer_id FROM deals WHERE id=$1", [id]); if (!d) throw new HttpError(404, "Deal not found");
        const b = await readJson(req); const type = ["note", "call", "email", "meeting"].includes(b.type) ? b.type : "note"; const text = str(b.text, 3000);
        if (!text) throw bad("Write something first"); await log(id, d.customer_id, user.id, type, text); return send(201, { ok: true });
      }

      // ----- contacts -----
      const meSql = (sql, args) => { args.push(user.id); return sql.replace(/\$ME/g, "$" + args.length); };
      if (p === "/customers" && m === "GET") {
        const sp = url.searchParams, where = [], args = [], add = v => { args.push(v); return "$" + args.length; };
        if (!isMgr(user)) where.push(meSql(customerVisibleSql, args));
        if (sp.get("q")) { const l = add(`%${sp.get("q")}%`); where.push(`(c.name ILIKE ${l} OR c.company ILIKE ${l} OR c.email ILIKE ${l} OR c.country ILIKE ${l})`); }
        if (sp.get("type")) where.push(`c.type=${add(sp.get("type"))}`);
        return send(200, await q(`SELECT c.*, (SELECT COUNT(*) FROM deals d WHERE d.customer_id=c.id) AS deal_count,
          (SELECT COALESCE(SUM(value),0) FROM deals d WHERE d.customer_id=c.id AND d.status<>'lost') AS total_value
          FROM customers c ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY c.id DESC LIMIT 1000`, args));
      }
      if (p === "/customers" && m === "POST") { const b = await readJson(req); const id = await upsertCustomer({ ...b, id: undefined }, "CRM"); audit.target("customer", id); return send(201, { id }); }
      if ((mm = p.match(/^\/customers\/(\d+)$/))) {
        const id = Number(mm[1]);
        const c = await one("SELECT * FROM customers WHERE id=$1", [id]); if (!c) throw new HttpError(404, "Customer not found");
        if (!isMgr(user)) { const ok = await one(`SELECT 1 AS x FROM customers c WHERE c.id=$1 AND ${customerVisibleSql.replace(/\$ME/g, "$2")}`, [id, user.id]); if (!ok) throw new HttpError(403, "You don't have access to this contact"); }
        if (m === "GET") {
          const vis = isMgr(user) ? "" : " AND (d.owner_id IS NULL OR d.owner_id=$2)", args = isMgr(user) ? [id] : [id, user.id];
          const deals = await q(`SELECT d.*,u.name AS owner_name FROM deals d LEFT JOIN users u ON u.id=d.owner_id WHERE customer_id=$1${vis} ORDER BY d.id DESC`, args);
          const acts = await q(`SELECT a.*,u.name AS user_name,d.title FROM activities a LEFT JOIN users u ON u.id=a.user_id LEFT JOIN deals d ON d.id=a.deal_id WHERE a.customer_id=$1${isMgr(user) ? "" : " AND (a.deal_id IS NULL OR d.owner_id IS NULL OR d.owner_id=$2)"} ORDER BY a.id DESC LIMIT 40`, args);
          return send(200, { customer: c, deals, activities: acts });
        }
        if (m === "PATCH") {
          const b = await readJson(req), sets = {};
          for (const k of ["name", "company", "email", "phone", "country", "notes"]) if (k in b) sets[k] = str(b[k], k === "notes" ? 2000 : 160);
          if (sets.name === null) throw bad("Name is required");
          for (const k of ["name", "company", "email", "phone", "country"]) if (k in sets) audit.note(k, c[k], sets[k]);
          const keys = Object.keys(sets); if (keys.length) await run(`UPDATE customers SET ${keys.map((k, i) => `${k}=$${i + 1}`).join(",")} WHERE id=$${keys.length + 1}`, [...keys.map(k => sets[k]), id]);
          return send(200, { ok: true });
        }
      }

      // ----- tasks -----
      if (p === "/tasks/summary" && m === "GET") {
        const td = localDate(), r = await one(`SELECT
          COUNT(*) FILTER (WHERE due_date < $1 AND assignee_id=$2) AS my_overdue, COUNT(*) FILTER (WHERE due_date = $1 AND assignee_id=$2) AS my_today,
          COUNT(*) FILTER (WHERE assignee_id=$2) AS my_open, COUNT(*) FILTER (WHERE due_date < $1) AS all_overdue, COUNT(*) AS all_open
          FROM tasks WHERE done_at IS NULL`, [td, user.id]);
        return send(200, isMgr(user) ? r : { ...r, all_overdue: r.my_overdue, all_open: r.my_open });
      }
      if (p === "/tasks" && m === "GET") {
        const sp = url.searchParams, where = [], args = [], td = localDate();
        if (sp.get("scope") !== "all" || !isMgr(user)) { args.push(user.id); where.push(`t.assignee_id=$${args.length}`); }
        const stt = sp.get("state") || "open";
        where.push(stt === "done" ? "t.done_at IS NOT NULL" : "t.done_at IS NULL");
        if (stt === "overdue") where.push(`t.due_date < '${td}'`);
        if (stt === "today") where.push(`t.due_date = '${td}'`);
        if (stt === "upcoming") where.push(`(t.due_date > '${td}' OR t.due_date IS NULL)`);
        const order = stt === "done" ? "t.done_at DESC" : "t.due_date NULLS LAST, t.id";
        return send(200, await q(`${TASK_SELECT} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT 300`, args));
      }
      if (p === "/tasks" && m === "POST") {
        const b = await readJson(req), title = str(b.title, 200); if (!title) throw bad("Give the task a title");
        const dealId = b.deal_id ? Number(b.deal_id) : null; let custId = null;
        if (dealId) { await dealOwnerCheck(user, dealId); const d = await one("SELECT customer_id FROM deals WHERE id=$1", [dealId]); if (!d) throw bad("Deal not found"); custId = d.customer_id; }
        const assignee = b.assignee_id === undefined ? user.id : (b.assignee_id ? Number(b.assignee_id) : null);
        const t = await one("INSERT INTO tasks(title,deal_id,assignee_id,due_date,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id", [title, dealId, assignee, dateOrNull(b.due_date), user.id]);
        audit.target("task", t.id);
        if (dealId) await log(dealId, custId, user.id, "task", `Task added: ${title}${b.due_date ? " (due " + b.due_date + ")" : ""}`);
        if (assignee && assignee !== user.id) notifyAssigned(assignee, `New task: ${title}`, `<p>${mail.esc(user.name)} assigned you a task${b.due_date ? ", due <b>" + mail.esc(b.due_date) + "</b>" : ""}.</p>`, "/crm/#/tasks");
        return send(201, { id: t.id });
      }
      if ((mm = p.match(/^\/tasks\/(\d+)$/))) {
        const id = Number(mm[1]), t = await one("SELECT * FROM tasks WHERE id=$1", [id]); if (!t) throw new HttpError(404, "Task not found");
        if (m === "DELETE") { await run("DELETE FROM tasks WHERE id=$1", [id]); return send(200, { ok: true }); }
        if (m === "PATCH") {
          const b = await readJson(req), sets = {};
          if ("title" in b) sets.title = str(b.title, 200) || t.title;
          if ("due_date" in b) sets.due_date = dateOrNull(b.due_date);
          if ("assignee_id" in b) sets.assignee_id = b.assignee_id ? Number(b.assignee_id) : null;
          if ("done" in b) sets.done_at = b.done ? nowIso() : null;
          for (const k of ["title", "due_date", "assignee_id"]) if (k in sets) audit.note(k, t[k], sets[k]);
          if ("done" in b) audit.note("done", !!t.done_at, !!b.done);
          const keys = Object.keys(sets);
          if (keys.length) await run(`UPDATE tasks SET ${keys.map((k, i) => `${k}=$${i + 1}`).join(",")} WHERE id=$${keys.length + 1}`, [...keys.map(k => sets[k]), id]);
          if (b.done && !t.done_at && t.deal_id) { const d = await one("SELECT customer_id FROM deals WHERE id=$1", [t.deal_id]); await log(t.deal_id, d.customer_id, user.id, "task", `Completed task: ${t.title}`); }
          if (sets.assignee_id && sets.assignee_id !== t.assignee_id && sets.assignee_id !== user.id) notifyAssigned(sets.assignee_id, `Task assigned: ${t.title}`, `<p>${mail.esc(user.name)} assigned you a task.</p>`, "/crm/#/tasks");
          return send(200, { ok: true });
        }
      }

      const ctx = { fin: finHooks, req, res, url, p, m, user, send, readJson, bad, str, num, dateOrNull, HttpError, log, patchDeal, pickOwner, notifyAssigned, localDate, audit };
      if ((await quotes.route(ctx)) !== false) return;
      if ((await logistics.route(ctx)) !== false) return;
    if ((await importer.route(ctx)) !== false) return;
    if ((await exporter.route(ctx)) !== false) return;
    if ((await require("./catalog").route(ctx)) !== false) return;
    if ((await require("./payments").route(ctx)) !== false) return;
    if ((await require("./banktransfer").route(ctx)) !== false) return;
    if ((await orders.route(ctx)) !== false) return;
    if ((await finance.route(ctx)) !== false) return;
      throw new HttpError(404, "Not found");
    } catch (e) {
      if (e instanceof HttpError) {
        if (e.code === 403 && actor) await audit.write({ req, user: actor, action: "access.denied", summary: `${m} ${p}: ${e.message}` });
        return send(e.code, { error: e.message });
      }
      console.error("CRM error:", e); return send(500, { error: "Server error" });
    }
  });
}

// Website forms -> CRM
// Enquiries are processed one at a time, so a double submit can't open two deals for the same thing.
let leadQueue = Promise.resolve();
const ingestLead = (...args) => (leadQueue = leadQueue.then(() => ingestNow(...args)));

// the customer's newest deal that is still being negotiated; once an order is confirmed, or the deal is older
// than MERGE_DAYS, a new enquiry is new business
const MERGE_DAYS = 90;
async function openDealFor(customerId, division) {
  const rows = await q("SELECT * FROM deals WHERE customer_id=$1 AND status='open' AND ($2::text IS NULL OR division=$2) AND created_at >= now() - make_interval(days => $3) ORDER BY id DESC", [customerId, division, MERGE_DAYS]);
  return rows.find(d => stageIndex(d.stage) < stageIndex("confirmed")) || null;
}

// add a repeat enquiry to an existing deal; the latest quantity wins, so sending the same basket twice never doubles it
async function mergeIntoDeal(deal, items, message) {
  const have = await q("SELECT * FROM deal_items WHERE deal_id=$1 ORDER BY id", [deal.id]), changes = [];
  for (const i of items) {
    const old = have.find(h => h.product_id === i.id || h.sku === i.sku);
    if (!old) { await run("INSERT INTO deal_items(deal_id,product_id,sku,name,qty,list_price) VALUES($1,$2,$3,$4,$5,$6)", [deal.id, i.id, i.sku, i.name, i.qty, i.default_price || 0]); changes.push("Added: " + i.qty + " × " + i.name + " (" + i.sku + ")"); }
    else if (old.qty !== i.qty) { await run("UPDATE deal_items SET qty=$1, product_id=$2 WHERE id=$3", [i.qty, i.id, old.id]); changes.push("Quantity changed: " + i.name + " (" + i.sku + ") from " + old.qty + " to " + i.qty); }
    else changes.push("Asked again: " + i.qty + " × " + i.name + " (" + i.sku + ")");
  }
  const text = [changes.join("\n"), message].filter(Boolean).join("\n");
  const details = [deal.details, "--- Follow-up enquiry " + localDate() + " ---\n" + text].filter(Boolean).join("\n\n").slice(-4000);
  // keep the deal's quantity in step with its items, but don't overwrite one that was typed in by hand
  const total = have.length ? (await one("SELECT COALESCE(SUM(qty),0)::float8 AS n FROM deal_items WHERE deal_id=$1", [deal.id])).n : null;
  await run("UPDATE deals SET details=$1, quantity=COALESCE($2,quantity) WHERE id=$3", [details, total === null ? null : Math.max(1, Math.round(total)), deal.id]);
  const quotes_ = await q("SELECT id FROM quotes WHERE deal_id=$1 AND status IN ('draft','sent') ORDER BY id", [deal.id]);
  const stale = items.length && quotes_.length ? "Check " + quotes_.map(x => "QT-" + String(x.id).padStart(4, "0")).join(", ") + ": it was written before this follow-up." : "";
  return [text, stale].filter(Boolean).join("\n");
}

async function ingestNow(form, data, basket = []) {
  try {
    if (form === "Quote Request" || form === "Catalogue Enquiry" || form === "Contact Enquiry") {
      const catalogue = form === "Catalogue Enquiry", chosen = DIVISIONS.includes(data.division) ? data.division : null, fallback = chosen || "Trading";
      const cid = await upsertCustomer({ name: data.name, company: data.company, email: data.email, phone: data.phone, country: data.country, type: "customer", source: "Website" }, "Website");
      // one deal per division, so each team gets its own pipeline card; a message-only enquiry is a single deal
      const groups = new Map();
      for (const it of basket) { const dv = DIVISIONS.includes(it.division) ? it.division : fallback; if (!groups.has(dv)) groups.set(dv, []); groups.get(dv).push(it); }
      if (!groups.size) groups.set(fallback, []);
      const newOwner = await pickOwner(), made = [];
      for (const [division, items] of groups) {
        const extra = [data.message || data.details, data.budget && "Budget: " + data.budget, data.timeline && "Needed: " + data.timeline, data.country && "Deliver to: " + data.country].filter(Boolean).join("\n");
        const open = await openDealFor(cid, !items.length && !chosen ? null : division);
        if (open) {
          const text = await mergeIntoDeal(open, items, extra), owner = open.owner_id || newOwner;
          if (!open.owner_id && owner) await run("UPDATE deals SET owner_id=$1 WHERE id=$2", [owner, open.id]);
          const task = data.name + " sent another enquiry: review it";
          if (owner && !await one("SELECT 1 AS x FROM tasks WHERE deal_id=$1 AND title=$2 AND done_at IS NULL", [open.id, task])) await run("INSERT INTO tasks(title,deal_id,assignee_id,due_date,is_auto) VALUES($1,$2,$3,$4,true)", [task, open.id, owner, localDate(new Date(Date.now() + 864e5))]);
          made.push({ id: open.id, division: open.division, category: open.category, details: text, owner, merged: true });
          continue;
        }
        const category = items.length ? items[0].category || "" : data.category;
        const qty = items.length ? items.reduce((t, i) => t + i.qty, 0) : data.quantity;
        const listed = items.length ? "Items requested:\n" + items.map(i => i.qty + " × " + i.name + " (" + i.sku + ")").join("\n") : data.items && "Items requested:\n" + data.items;
        const details = [listed, extra].filter(Boolean).join("\n");
        const title = (category || division) + (items.length > 1 ? " +" + (items.length - 1) + " more" : "") + " – " + data.name;
        const id = await createDeal({ customer: { id: cid }, division, category, quantity: qty, details, source: catalogue ? "Catalogue" : "Website", owner_id: newOwner, title }, null, catalogue ? "online catalogue enquiry" : "website quote form");
        for (const i of items) await run("INSERT INTO deal_items(deal_id,product_id,sku,name,qty,list_price) VALUES($1,$2,$3,$4,$5,$6)", [id, i.id, i.sku, i.name, i.qty, i.default_price || 0]);
        made.push({ id, division, category, details, owner: newOwner, merged: false });
        if (newOwner) await run("INSERT INTO tasks(title,deal_id,assignee_id,due_date,is_auto) VALUES($1,$2,$3,$4,true)", ["Contact " + data.name + " about their " + (category || division).toLowerCase() + " enquiry", id, newOwner, localDate(new Date(Date.now() + 864e5))]);
      }
      for (const d of made) {
        const others = made.filter(x => x !== d).map(x => "RV-" + String(x.id).padStart(4, "0") + " (" + x.division + ")");
        const head = d.merged ? "Follow-up enquiry from the website, added to this deal." : (catalogue ? "Catalogue enquiry" : form === "Contact Enquiry" ? "Contact message" : "Quote request") + " submitted on the website.";
        await log(d.id, cid, null, "note", head + "\n" + (others.length ? "The same enquiry also went to " + others.join(", ") + ".\n" : "") + d.details);
      }
      // tell each owner once
      for (const owner of new Set(made.map(d => d.owner).filter(Boolean))) {
        const mine = made.filter(d => d.owner === owner), ow = await one("SELECT email FROM users WHERE id=$1", [owner]), what = mine.map(d => (d.category || d.division) + (d.merged ? " (added to RV-" + String(d.id).padStart(4, "0") + ")" : "")).join(", ");
        // the raw form already goes to TO_EMAIL; avoid a second email to the same person
        if (ow && ow.email.toLowerCase() !== String(process.env.TO_EMAIL || "").toLowerCase())
          notifyAssigned(owner, "New website enquiry: " + data.name, "<p><b>" + mail.esc(data.name) + "</b> asked about " + mail.esc(what) + ". A follow-up task is waiting for you.</p>", "/crm/#/pipeline");
      }
    } else {
      const type = form === "Supplier Registration" ? "supplier" : "investor";
      const notes = Object.entries(data).filter(([k]) => k !== "consent").map(([k, v]) => `${k}: ${v}`).join("\n");
      await upsertCustomer({ name: data.contact || data.name, company: data.company || data.organisation, email: data.email, phone: data.phone, country: data.country, type, source: "Website", notes }, "Website");
    }
  } catch (e) { console.error("CRM ingest failed:", e.message); }
}

// customer-facing quotation page + acceptance (no login; secret link)
const handlePublic = async (req, res, url) => {
  if ((await require("./payments").publicHandle(req, res, url)) !== false) return true;
  if ((await require("./banktransfer").publicHandle(req, res, url)) !== false) return true;
  const r = await quotes.publicHandle(req, res, url, currentUser, { log, patchDeal, pickOwner, notifyAssigned, localDate });
  if (r !== false) return r;
  const t = await logistics.publicHandle(req, res, url); if (t !== false) return t;
  const inv = await finPages.publicHandle(req, res, url, currentUser); if (inv !== false) return inv;
  return finPages.cnHandle(req, res, url);
};

module.exports = { handle, handlePublic, ingestLead, runDigest, startScheduler };
