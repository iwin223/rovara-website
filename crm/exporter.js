// CSV export of deals and contacts (managers and admins). Columns use the same headings the importer
// recognises, so an export can be re-imported. Every export is written to the audit log.
const { q, STAGES, isMgr } = require("./db");
const audit = require("./audit");

const MAX_ROWS = 20000;
const r2 = n => (Math.round((Number(n) || 0) * 100) / 100).toFixed(2);
const day = v => (v ? String(v).slice(0, 10) : "");

// Spreadsheet formula injection guard: cells that start with = + - @ are prefixed so Excel treats them as text.
// Plain numbers and phone-style "+233 24 000 0000" are left as they are.
function safe(v) {
  if (v == null) return "";
  const t = String(v);
  if (/^[=+\-@\t\r]/.test(t) && !/^[+-]?\d+([.,]\d+)?$/.test(t) && !/^\+[\d\s().-]{5,}$/.test(t)) return "'" + t;
  return t;
}
const cell = v => { const t = safe(v); return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
const toCsv = (head, rows) => "﻿" + [head, ...rows].map(r => r.map(cell).join(",")).join("\r\n") + "\r\n";

async function route(ctx) {
  const { p, m, user, url, res, HttpError } = ctx;
  const mm = p.match(/^\/export\/(deals|contacts)\.csv$/);
  if (!mm || m !== "GET") return false;
  audit.skip();
  if (!isMgr(user)) throw new HttpError(403, "Exporting is available to managers and administrators");
  const kind = mm[1], sp = url.searchParams, where = [], args = [], add = v => { args.push(v); return "$" + args.length; };
  let head, rows;

  if (kind === "contacts") {
    if (sp.get("q")) { const l = add(`%${sp.get("q")}%`); where.push(`(c.name ILIKE ${l} OR c.company ILIKE ${l} OR c.email ILIKE ${l} OR c.country ILIKE ${l})`); }
    if (sp.get("type")) where.push(`c.type=${add(sp.get("type"))}`);
    const data = await q(`SELECT c.*, (SELECT COUNT(*) FROM deals d WHERE d.customer_id=c.id) AS deal_count,
      (SELECT COALESCE(SUM(value),0) FROM deals d WHERE d.customer_id=c.id AND d.status<>'lost') AS total_value
      FROM customers c ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY c.id LIMIT ${MAX_ROWS}`, args);
    head = ["ID", "Name", "Company", "Email", "Phone", "Country", "Type", "Source", "Notes", "Deals", "Total Value (USD)", "Added"];
    rows = data.map(c => [c.id, c.name, c.company, c.email, c.phone, c.country, c.type, c.source, c.notes, c.deal_count, r2(c.total_value), day(c.created_at)]);
  } else {
    if (sp.get("q")) { const l = add(`%${sp.get("q")}%`); where.push(`(d.title ILIKE ${l} OR c.name ILIKE ${l} OR c.company ILIKE ${l} OR d.category ILIKE ${l})`); }
    if (sp.get("division")) where.push(`d.division=${add(sp.get("division"))}`);
    if (sp.get("stage")) where.push(`d.stage=${add(sp.get("stage"))}`);
    if (sp.get("owner") === "none") where.push("d.owner_id IS NULL"); else if (sp.get("owner")) where.push(`d.owner_id=${add(Number(sp.get("owner")) || 0)}`);
    if (sp.get("status") !== "all") where.push("d.status='open'");
    const data = await q(`SELECT d.*, c.name AS cname, c.company AS ccompany, c.email AS cemail, c.phone AS cphone, c.country AS ccountry, u.name AS owner_name,
      COALESCE((SELECT SUM(CASE WHEN p.kind='refund' THEN -p.amount ELSE p.amount END) FROM payments p WHERE p.deal_id=d.id),0) AS paid,
      (SELECT 'QT-'||lpad(x.id::text,4,'0')||' ('||x.status||')' FROM quotes x WHERE x.deal_id=d.id ORDER BY x.id DESC LIMIT 1) AS latest_quote,
      (SELECT COUNT(*) FROM tasks t WHERE t.deal_id=d.id AND t.done_at IS NULL) AS open_tasks,
      (SELECT COALESCE(SUM(amount),0) FROM deal_costs k WHERE k.deal_id=d.id) AS cost_actual,
      (SELECT COALESCE(SUM(qi.qty*qi.unit_cost),0) FROM quote_items qi WHERE qi.quote_id=(SELECT z.id FROM quotes z WHERE z.deal_id=d.id ORDER BY (z.status='accepted') DESC, z.id DESC LIMIT 1)) AS cost_est
      FROM deals d JOIN customers c ON c.id=d.customer_id LEFT JOIN users u ON u.id=d.owner_id
      ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY d.id LIMIT ${MAX_ROWS}`, args);
    head = ["Deal ID", "Title", "Customer", "Company", "Email", "Phone", "Country", "Division", "Category", "Quantity", "Value", "Stage", "Deal Status", "Lost Reason", "Owner", "Expected Close", "Source",
      "Created", "Confirmed", "Delivered", "Paid", "Balance", "Payment Status", "Latest Quotation", "Carrier", "Tracking Ref", "Origin", "Destination", "ETD", "ETA", "Open Tasks", "Details", "Cost", "Profit", "Margin %"];
    rows = data.map(d => {
      const bal = Math.max(0, d.value - d.paid), ps = d.value <= 0 ? "" : d.paid >= d.value - 0.005 ? "Paid" : d.paid > 0 ? "Part-paid" : "Unpaid";
      const cost = d.cost_actual > 0 ? d.cost_actual : d.cost_est, has = cost > 0;
      return ["RV-" + String(d.id).padStart(4, "0"), d.title, d.cname, d.ccompany, d.cemail, d.cphone, d.ccountry, d.division, d.category, d.quantity, r2(d.value), STAGES.find(s => s.id === d.stage)?.name || d.stage,
        d.status === "lost" ? "Lost" : "Open", d.lost_reason, d.owner_name, day(d.expected_close), d.source, day(d.created_at), day(d.confirmed_at), day(d.delivered_at), r2(d.paid), r2(bal), ps, d.latest_quote,
        d.carrier, d.shipment_ref, d.ship_origin, d.ship_destination, day(d.etd), day(d.eta), d.open_tasks, d.details,
        has ? r2(cost) : "", has ? r2(d.value - cost) : "", has && d.value > 0 ? r2((d.value - cost) / d.value * 100) : ""];
    });
  }

  const filters = [...sp.entries()].filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(", ");
  await audit.write({ req: ctx.req, user, action: `export.${kind}`, entity: kind === "deals" ? "deal" : "customer", summary: `Exported ${rows.length} ${kind}${filters ? " (" + filters + ")" : ""}`, details: { rows: rows.length, filters } });
  const name = `rovara-${kind}-${new Date().toISOString().slice(0, 10)}.csv`;
  res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(toCsv(head, rows));
}

module.exports = { route, safe, toCsv };
