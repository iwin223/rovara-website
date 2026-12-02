// Append-only audit trail. Every successful change made through the CRM API is recorded automatically
// (who, what, when, from where) plus explicit entries for sign-ins, password events and document downloads.
const { AsyncLocalStorage } = require("async_hooks");
const { q, one, run } = require("./db");

const als = new AsyncLocalStorage();
const SECRET_KEYS = new Set(["password", "current", "new", "token", "pass_hash"]);

const clientIp = req => {
  const xf = process.env.TRUST_PROXY === "1" && req.headers["x-forwarded-for"];
  return (xf ? String(xf).split(",")[0].trim() : req.socket.remoteAddress || "").replace(/^::ffff:/, "");
};
function clean(obj, depth = 0) {
  if (obj == null || depth > 3) return obj == null ? obj : "…";
  if (Array.isArray(obj)) return obj.slice(0, 20).map(v => clean(v, depth + 1));
  if (typeof obj === "object") { const o = {}; for (const [k, v] of Object.entries(obj)) o[k] = SECRET_KEYS.has(k) ? "[hidden]" : clean(v, depth + 1); return o; }
  if (typeof obj === "string") return obj.length > 200 ? obj.slice(0, 200) + "…" : obj;
  return obj;
}

async function write({ req, user, action, entity = null, entityId = null, summary = "", details = null, name = null }) {
  try {
    await run("INSERT INTO audit_log(user_id,user_name,action,entity,entity_id,summary,details,ip) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [user?.id ?? null, name || user?.name || null, action, entity, entityId, String(summary).slice(0, 400), details ? JSON.stringify(clean(details)) : null, req ? clientIp(req) : null]);
  } catch (e) { console.error("audit write failed:", e.message); }
}

// per-request scratchpad so handlers can add before/after values without plumbing
const note = (field, from, to) => { const s = als.getStore(); if (s && String(from ?? "") !== String(to ?? "")) s.diff[field] = [from ?? null, to ?? null]; };
const target = (entity, id) => { const s = als.getStore(); if (s) { s.entity = entity; s.entityId = id; } };
const body = b => { const s = als.getStore(); if (s) s.body = b; };
const skip = () => { const s = als.getStore(); if (s) s.skip = true; };

// method + path -> human action name
const RULES = [
  ["POST", /^\/deals$/, "deal.create", "deal"], ["PATCH", /^\/deals\/(\d+)$/, "deal.update", "deal"], ["DELETE", /^\/deals\/(\d+)$/, "deal.delete", "deal"],
  ["POST", /^\/deals\/(\d+)\/activities$/, "activity.add", "deal"],
  ["POST", /^\/deals\/(\d+)\/quotes$/, "quote.create", "deal"], ["PUT", /^\/quotes\/(\d+)$/, "quote.edit", "quote"], ["DELETE", /^\/quotes\/(\d+)$/, "quote.delete", "quote"],
  ["POST", /^\/quotes\/(\d+)\/duplicate$/, "quote.duplicate", "quote"], ["POST", /^\/quotes\/(\d+)\/send$/, "quote.send", "quote"], ["POST", /^\/quotes\/(\d+)\/status$/, "quote.status", "quote"],
  ["POST", /^\/deals\/(\d+)\/payments$/, "payment.record", "deal"], ["DELETE", /^\/payments\/(\d+)$/, "payment.delete", "payment"],
  ["POST", /^\/deals\/(\d+)\/costs$/, "cost.add", "deal"], ["DELETE", /^\/costs\/(\d+)$/, "cost.delete", "cost"],
  ["PUT", /^\/deals\/(\d+)\/documents$/, "document.upload", "deal"], ["DELETE", /^\/documents\/(\d+)$/, "document.delete", "document"],
  ["POST", /^\/deals\/(\d+)\/checklist\/\w+$/, "checklist.change", "deal"],
  ["POST", /^\/deals\/(\d+)\/shipment-events$/, "shipment.update", "deal"], ["DELETE", /^\/shipment-events\/(\d+)$/, "shipment.delete", "shipment_event"], ["POST", /^\/deals\/(\d+)\/tracking-email$/, "tracking.email", "deal"],
  ["POST", /^\/tasks$/, "task.create", "task"], ["PATCH", /^\/tasks\/(\d+)$/, "task.update", "task"], ["DELETE", /^\/tasks\/(\d+)$/, "task.delete", "task"],
  ["POST", /^\/customers$/, "contact.create", "customer"], ["PATCH", /^\/customers\/(\d+)$/, "contact.update", "customer"],
  ["POST", /^\/users$/, "user.create", "user"], ["PATCH", /^\/users\/(\d+)$/, "user.update", "user"], ["POST", /^\/users\/(\d+)\/reset-link$/, "user.reset_link", "user"]
];
function describe(method, p) {
  for (const [m, re, action, entity] of RULES) { if (m !== method) continue; const mm = p.match(re); if (mm) return { action, entity, id: mm[1] ? Number(mm[1]) : null }; }
  return null;
}

// run a request inside an audit context; record it once it finished successfully
async function track(req, p, getUser, handler) {
  const s = { diff: {}, entity: null, entityId: null, skip: false, status: 200, body: null };
  return als.run(s, async () => {
    try { return await handler(s); }
    finally {
      try {
        if (!s.skip && req.method !== "GET" && req.method !== "HEAD" && s.status < 400) {
          const d = describe(req.method, p), user = await getUser();
          if (d && user) {
            const diff = Object.entries(s.diff).map(([k, [a, b]]) => `${k}: ${a ?? "–"} → ${b ?? "–"}`).join(", ");
            await write({ req, user, action: d.action, entity: s.entity || d.entity, entityId: s.entityId ?? d.id, summary: diff || d.action.replace(".", " "), details: { diff: s.diff, body: s.body } });
          }
        }
      } catch (e) { console.error("audit track failed:", e.message); }
    }
  });
}

async function list(sp) {
  const where = [], args = [], add = v => { args.push(v); return "$" + args.length; };
  if (sp.get("user")) where.push(`user_id=${add(Number(sp.get("user")) || 0)}`);
  if (sp.get("entity")) where.push(`entity=${add(sp.get("entity"))}`);
  if (sp.get("action")) where.push(`action ILIKE ${add(sp.get("action") + "%")}`);
  if (sp.get("q")) { const l = add(`%${sp.get("q")}%`); where.push(`(summary ILIKE ${l} OR user_name ILIKE ${l} OR action ILIKE ${l} OR ip ILIKE ${l})`); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(sp.get("from") || "")) where.push(`at >= ${add(sp.get("from"))}::date`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(sp.get("to") || "")) where.push(`at < (${add(sp.get("to"))}::date + 1)`);
  const w = where.length ? "WHERE " + where.join(" AND ") : "";
  const limit = Math.min(500, Number(sp.get("limit")) || 100), offset = Math.max(0, Number(sp.get("offset")) || 0);
  const rows = await q(`SELECT * FROM audit_log ${w} ORDER BY id DESC LIMIT ${limit} OFFSET ${offset}`, args);
  const total = (await one(`SELECT COUNT(*) c FROM audit_log ${w}`, args)).c;
  return { rows, total };
}

module.exports = { write, track, note, target, skip, body, list, clientIp };
