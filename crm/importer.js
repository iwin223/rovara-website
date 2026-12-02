// Bulk import of contacts and deals from CSV rows (the browser parses the file and maps the columns).
// Every import is previewed first, committed in one transaction, recorded in the audit log, and can be undone.
const { pool, q, one, STAGES, DIVISIONS, stageIndex, isMgr } = require("./db");
const audit = require("./audit");

const MAX_ROWS = 5000;
const UNDO_DAYS = 7;
const TYPES = ["customer", "supplier", "investor"];
const emailRe = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const s = (v, max = 500) => { const t = v == null ? "" : String(v).trim(); return t ? t.slice(0, max) : null; };
const low = v => (v || "").toLowerCase().trim();

function parseMoney(v) { if (v == null || String(v).trim() === "") return 0; let t = String(v).replace(/[^\d.,-]/g, ""); if (/,\d{1,2}$/.test(t) && !/\./.test(t)) t = t.replace(",", "."); else t = t.replace(/,/g, ""); const n = Number(t); return Number.isFinite(n) && n >= 0 ? n : NaN; }
function parseDate(v) {
  const t = s(v, 40); if (!t) return null;
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return chk(+m[1], +m[2], +m[3]);
  m = t.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/); if (m) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return chk(y, +m[2], +m[1]); }   // day/month/year
  return undefined;
}
function chk(y, mo, d) { const dt = new Date(Date.UTC(y, mo - 1, d)); return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d && y > 1990 && y < 2100 ? `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}` : undefined; }

const STAGE_ALIASES = { new: "enquiry", lead: "enquiry", newlead: "enquiry", newenquiry: "enquiry", enquiry: "enquiry", inquiry: "enquiry", qualified: "qualified", qualification: "qualified", quote: "quotation", quoted: "quotation", quotation: "quotation", quotationsent: "quotation", proposal: "quotation", proposalsent: "quotation", negotiation: "negotiation", negotiating: "negotiation", confirmed: "confirmed", orderconfirmed: "confirmed", won: "confirmed", closedwon: "confirmed", sourcing: "sourcing", procurement: "sourcing", transit: "transit", intransit: "transit", shipped: "transit", shipping: "transit", customs: "customs", customsclearance: "customs", clearance: "customs", customsampclearance: "customs", delivered: "delivered", completed: "delivered", complete: "delivered", done: "delivered" };
function mapStage(v) {
  const k = low(v).replace(/[^a-z]/g, ""); if (!k) return { id: "enquiry" };
  if (/^(lost|closedlost|declined|dead)$/.test(k)) return { id: "enquiry", lost: true };
  if (STAGE_ALIASES[k]) return { id: STAGE_ALIASES[k] };
  const byName = STAGES.find(x => x.name.toLowerCase().replace(/[^a-z]/g, "") === k || x.id === k); return byName ? { id: byName.id } : { id: "enquiry", unknown: true };
}
function mapDivision(v) { const k = low(v).replace(/[^a-z]/g, ""); if (!k) return null; return DIVISIONS.find(d => d.toLowerCase() === k) || (k.startsWith("moto") && "Motors") || (k.startsWith("home") && "Homes") || (k.startsWith("tech") && "Technology") || (k.startsWith("trad") && "Trading") || null; }

// ---- database access that works for both preview (pool) and commit (transaction client)
function dbFor(client) {
  const run = client ? (sql, a = []) => client.query(sql, a) : (sql, a = []) => pool.query(sql, a);
  return { run, q: async (sql, a) => (await run(sql, a)).rows, one: async (sql, a) => (await run(sql, a)).rows[0] };
}

async function findContact(db, email, name, company, type) {
  if (email) return db.one("SELECT id FROM customers WHERE lower(email)=$1 AND type=$2 LIMIT 1", [email, type]);
  return db.one("SELECT id FROM customers WHERE lower(name)=$1 AND lower(COALESCE(company,''))=$2 AND type=$3 LIMIT 1", [low(name), low(company), type]);
}

async function importContacts(rows, opts, db, importId) {
  const out = [], seen = new Map(); let c = 0, u = 0, sk = 0, er = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], msgs = [], line = i + 2;
    const company = s(r.company, 120), name = s(r.name, 120) || company, email = s(r.email, 160) ? s(r.email, 160).toLowerCase() : null;
    const type = low(r.type) ? (TYPES.find(t => t === low(r.type) || t + "s" === low(r.type)) || null) : "customer";
    let action = "create";
    if (!name) { action = "error"; msgs.push("Name (or company) is required"); }
    else if (email && !emailRe.test(email)) { action = "error"; msgs.push(`"${email}" is not a valid email`); }
    else if (!type) { action = "error"; msgs.push(`Unknown type "${r.type}" (use customer, supplier or investor)`); }
    if (action !== "error") {
      const key = (email || low(name) + "|" + low(company)) + "|" + type;
      if (seen.has(key)) { action = "skip"; msgs.push(`Duplicate of line ${seen.get(key)} in this file`); }
      else {
        seen.set(key, line);
        const ex = await findContact(db, email, name, company, type);
        if (ex) { if (opts.duplicates === "update") { action = "update"; msgs.push("Already exists, will be updated"); r._id = ex.id; } else { action = "skip"; msgs.push("Already exists"); } }
      }
    }
    if (action === "create") c++; else if (action === "update") u++; else if (action === "skip") sk++; else er++;
    if (importId && (action === "create" || action === "update")) {
      if (action === "create") await db.run("INSERT INTO customers(name,company,email,phone,country,type,source,notes,import_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)", [name, company, email, s(r.phone, 40), s(r.country, 80), type, s(r.source, 40) || "Import", s(r.notes, 2000), importId]);
      else await db.run("UPDATE customers SET company=COALESCE($1,company), phone=COALESCE($2,phone), country=COALESCE($3,country), notes=COALESCE($4,notes), email=COALESCE($5,email) WHERE id=$6", [company, s(r.phone, 40), s(r.country, 80), s(r.notes, 2000), email, r._id]);
    }
    out.push({ line, action, label: [name, company, email].filter(Boolean).join(" · ") || "(empty row)", messages: msgs });
  }
  return { rows: out, summary: { create: c, update: u, skip: sk, error: er } };
}

async function importDeals(rows, opts, db, importId, users) {
  const out = [], seenDeal = new Map(), custCache = new Map(); let c = 0, u = 0, sk = 0, er = 0, newContacts = 0;
  const userBy = v => { const k = low(v); if (!k) return null; return users.find(x => low(x.email) === k) || users.find(x => low(x.name) === k) || users.find(x => low(x.name).split(" ")[0] === k && users.filter(y => low(y.name).split(" ")[0] === k).length === 1) || null; };
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], msgs = [], line = i + 2; let action = "create";
    const cname = s(r.customer_name, 120), ccompany = s(r.customer_company, 120), cemail = s(r.customer_email, 160) ? s(r.customer_email, 160).toLowerCase() : null;
    const division = mapDivision(r.division), category = s(r.category, 80), qty = Math.max(1, Math.round(Number(String(r.quantity || "1").replace(/[^\d.]/g, "")) || 1));
    const value = parseMoney(r.value), st = mapStage(r.stage), statusTxt = low(r.status), isLost = st.lost || /^(lost|closedlost|declined)$/.test(statusTxt.replace(/[^a-z]/g, ""));
    const owner = userBy(r.owner), expected = parseDate(r.expected_close), created = parseDate(r.created_at);
    const custLabel = ccompany || cname || cemail || "";
    const title = s(r.title, 160) || `${category || division || "Deal"} – ${custLabel}`.trim();

    if (!division) { action = "error"; msgs.push(r.division ? `Unknown division "${r.division}" (use Motors, Homes, Technology or Trading)` : "Division is required"); }
    if (!cname && !cemail && !ccompany) { action = "error"; msgs.push("Customer name, company or email is required"); }
    if (cemail && !emailRe.test(cemail)) { action = "error"; msgs.push(`"${cemail}" is not a valid email`); }
    if (Number.isNaN(value)) { action = "error"; msgs.push(`Value "${r.value}" is not a number`); }
    if (st.unknown) msgs.push(`Unknown stage "${r.stage}", set to New Enquiry`);
    if (s(r.owner) && !owner) msgs.push(`Owner "${r.owner}" not found, left unassigned`);
    if (expected === undefined) msgs.push(`Could not read expected close date "${r.expected_close}" (use YYYY-MM-DD or DD/MM/YYYY)`);
    if (created === undefined) msgs.push(`Could not read created date "${r.created_at}", using today`);

    let customerId = null, newCust = false;
    if (action !== "error") {
      const ckey = cemail || low(cname) + "|" + low(ccompany);
      if (custCache.has(ckey)) { customerId = custCache.get(ckey); }
      else {
        const found = await findContact(db, cemail, cname || ccompany, ccompany, "customer");
        if (found) customerId = found.id;
        else if (opts.createContacts === false) { action = "error"; msgs.push("Customer not found and creating new contacts is switched off"); }
        else newCust = true;
      }
      if (action !== "error") {
        const dkey = (customerId ? "c" + customerId : "n" + (cemail || low(cname) + "|" + low(ccompany))) + "|" + low(title);
        if (seenDeal.has(dkey)) { action = "skip"; msgs.push(`Duplicate of line ${seenDeal.get(dkey)} in this file`); }
        else {
          seenDeal.set(dkey, line);
          if (customerId && opts.duplicates !== "allow" && await db.one("SELECT 1 AS x FROM deals WHERE customer_id=$1 AND lower(title)=$2 LIMIT 1", [customerId, low(title)])) { action = "skip"; msgs.push("A deal with this title already exists for this customer"); }
        }
      }
    }
    if (action === "create") { c++; if (newCust) { newContacts++; msgs.unshift("Creates a new contact"); } } else if (action === "skip") sk++; else er++;

    if (importId && action === "create") {
      if (newCust) {
        const ckey = cemail || low(cname) + "|" + low(ccompany);
        customerId = (await db.one("INSERT INTO customers(name,company,email,phone,country,type,source,import_id) VALUES($1,$2,$3,$4,$5,'customer',$6,$7) RETURNING id", [cname || ccompany, ccompany, cemail, s(r.customer_phone, 40), s(r.customer_country, 80), s(r.source, 40) || "Import", importId])).id;
        custCache.set(ckey, customerId);
      }
      const createdAt = created ? created + "T09:00:00Z" : new Date().toISOString(), si = stageIndex(st.id);
      const confirmedAt = si >= stageIndex("confirmed") && !isLost ? createdAt : null, deliveredAt = st.id === "delivered" && !isLost ? createdAt : null;
      const d = await db.one(`INSERT INTO deals(title,customer_id,division,category,quantity,value,stage,max_stage,status,lost_reason,owner_id,expected_close,source,details,stage_changed_at,confirmed_at,delivered_at,closed_at,created_at,import_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
        [title, customerId, division, category, qty, value, st.id, si, isLost ? "lost" : "open", isLost ? (s(r.lost_reason, 200) || "Imported as lost") : null, owner?.id || null, expected || null, s(r.source, 40) || "Import", s(r.details, 4000),
          createdAt, confirmedAt, deliveredAt, (isLost || deliveredAt) ? createdAt : null, createdAt, importId]);
      await db.run("INSERT INTO activities(deal_id,customer_id,user_id,type,text,created_at) VALUES($1,$2,NULL,'created','Imported from CSV',$3)", [d.id, customerId, createdAt]);
    }
    out.push({ line, action, label: `${title}${value ? " · $" + Math.round(value).toLocaleString() : ""}`, messages: msgs });
  }
  return { rows: out, summary: { create: c, update: u, skip: sk, error: er, newContacts } };
}

async function route(ctx) {
  const { p, m, user, send, readJson, bad, HttpError } = ctx;
  if (!p.startsWith("/import")) return false;
  audit.skip();                                  // imports are logged explicitly (and previews are not)
  if (!isMgr(user)) throw new HttpError(403, "Importing is available to managers and administrators");
  let mm;

  if (p === "/import/history" && m === "GET") {
    return send(200, (await q(`SELECT i.*, u.name AS user_name FROM imports i LEFT JOIN users u ON u.id=i.user_id ORDER BY i.id DESC LIMIT 15`)).map(r => ({ ...r, can_undo: !r.undone_at && (Date.now() - new Date(r.created_at)) < UNDO_DAYS * 864e5 && (r.created_n > 0) })));
  }
  if ((mm = p.match(/^\/import\/(contacts|deals)$/)) && m === "POST") {
    const kind = mm[1], b = await readJson(ctx.req, 8 * 1024 * 1024), rows = Array.isArray(b.rows) ? b.rows : null;
    if (!rows || !rows.length) throw bad("The file has no data rows");
    if (rows.length > MAX_ROWS) throw bad(`Please import at most ${MAX_ROWS} rows at a time (this file has ${rows.length}).`);
    const opts = { duplicates: ["update", "allow", "skip"].includes(b.duplicates) ? b.duplicates : "skip", createContacts: b.createContacts !== false };
    const users = await q("SELECT id,name,email FROM users WHERE active AND is_demo=false");

    if (b.mode !== "commit") {
      const res = kind === "contacts" ? await importContacts(rows, opts, dbFor(null), null) : await importDeals(rows, opts, dbFor(null), null, users);
      return send(200, res);
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const db = dbFor(client);
      const imp = await db.one("INSERT INTO imports(kind,file_name,user_id) VALUES($1,$2,$3) RETURNING id", [kind, s(b.fileName, 160), user.id]);
      const res = kind === "contacts" ? await importContacts(rows, opts, db, imp.id) : await importDeals(rows, opts, db, imp.id, users);
      const sm = res.summary;
      await db.run("UPDATE imports SET created_n=$1, updated_n=$2, skipped_n=$3, error_n=$4 WHERE id=$5", [sm.create, sm.update, sm.skip, sm.error, imp.id]);
      await client.query("COMMIT");
      await audit.write({ req: ctx.req, user, action: `import.${kind}`, entity: "import", entityId: imp.id, summary: `${b.fileName || "CSV"}: ${sm.create} created, ${sm.update} updated, ${sm.skip} skipped, ${sm.error} with errors`, details: { duplicates: opts.duplicates, rows: rows.length } });
      return send(200, { ...res, importId: imp.id });
    } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; } finally { client.release(); }
  }
  if ((mm = p.match(/^\/import\/(\d+)\/undo$/)) && m === "POST") {
    const id = Number(mm[1]), imp = await one("SELECT * FROM imports WHERE id=$1", [id]); if (!imp) throw new HttpError(404, "Import not found");
    if (imp.undone_at) throw bad("This import was already undone");
    if ((Date.now() - new Date(imp.created_at)) > UNDO_DAYS * 864e5) throw bad(`Imports can only be undone within ${UNDO_DAYS} days`);
    const client = await pool.connect(); let removedDeals = 0, keptDeals = 0, removedContacts = 0, keptContacts = 0;
    try {
      await client.query("BEGIN"); const db = dbFor(client);
      // deals: only remove ones nobody has worked on (no payments, quotes, documents, shipping updates, tasks done, or notes by staff)
      const deals = await db.q("SELECT id FROM deals WHERE import_id=$1", [id]);
      for (const d of deals) {
        const used = await db.one(`SELECT (SELECT COUNT(*) FROM payments WHERE deal_id=$1)+(SELECT COUNT(*) FROM quotes WHERE deal_id=$1)+(SELECT COUNT(*) FROM documents WHERE deal_id=$1)+(SELECT COUNT(*) FROM shipment_events WHERE deal_id=$1)+(SELECT COUNT(*) FROM activities WHERE deal_id=$1 AND user_id IS NOT NULL) AS n`, [d.id]);
        if (used.n > 0) { keptDeals++; await db.run("UPDATE deals SET import_id=NULL WHERE id=$1", [d.id]); } else { await db.run("DELETE FROM deals WHERE id=$1", [d.id]); removedDeals++; }
      }
      const custs = await db.q("SELECT id FROM customers WHERE import_id=$1", [id]);
      for (const c of custs) {
        const n = (await db.one("SELECT COUNT(*) AS n FROM deals WHERE customer_id=$1", [c.id])).n;
        if (n > 0) { keptContacts++; await db.run("UPDATE customers SET import_id=NULL WHERE id=$1", [c.id]); } else { await db.run("DELETE FROM customers WHERE id=$1", [c.id]); removedContacts++; }
      }
      await db.run("UPDATE imports SET undone_at=now() WHERE id=$1", [id]);
      await client.query("COMMIT");
    } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; } finally { client.release(); }
    await audit.write({ req: ctx.req, user, action: "import.undo", entity: "import", entityId: id, summary: `Undid import #${id}: removed ${removedDeals} deals and ${removedContacts} contacts; kept ${keptDeals} deals and ${keptContacts} contacts that had been worked on` });
    return send(200, { removedDeals, keptDeals, removedContacts, keptContacts });
  }
  return false;
}

module.exports = { route };
