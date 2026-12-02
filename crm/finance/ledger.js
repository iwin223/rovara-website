// Double-entry ledger engine: chart of accounts, balanced posting, reversals, period lock and the core reports.
// All money is stored as integer cents (no floating point rounding in the books).
const { pool } = require("../db");
const { HttpError, bad } = require("../errors");

const toC = x => Math.round((Number(x) || 0) * 100);
const fromC = c => (Number(c) || 0) / 100;
const ymd = v => { const t = String(v || "").slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null; };
const today = () => { const d = new Date(), p = n => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

// ---- db helper: works on the pool or on a transaction client
const wrap = c => { const run = (sql, a = []) => c.query(sql, a); return { run, q: async (sql, a) => (await run(sql, a)).rows, one: async (sql, a) => (await run(sql, a)).rows[0] }; };
const dbp = wrap(pool);
async function tx(fn) {
  const client = await pool.connect();
  try { await client.query("BEGIN"); const out = await fn(wrap(client)); await client.query("COMMIT"); return out; }
  catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
  finally { client.release(); }
}

// ---- chart of accounts
const CHART = [
  ["1000", "Cash on hand", "asset", "cash", "cash"], ["1010", "Bank – main account", "asset", "bank", "bank"], ["1020", "Mobile money wallet", "asset", "bank", "momo"], ["1030", "Card payments clearing", "asset", "bank", "card"],
  ["1100", "Accounts receivable", "asset", "receivable", "ar"], ["1200", "Goods in transit / inventory", "asset", "inventory", "inventory"], ["1300", "Supplier advances", "asset", "prepaid", "supplier_adv"],
  ["1400", "Input tax recoverable", "asset", "tax", "input_tax"], ["1500", "Equipment & vehicles", "asset", "fixed", "fixed"],
  ["2000", "Accounts payable", "liability", "payable", "ap"], ["2100", "Customer deposits", "liability", "deposits", "deposits"], ["2200", "Sales tax payable", "liability", "tax", "sales_tax"],
  ["2150", "Goods received not invoiced", "liability", "accrued", "grni"], ["2300", "Accrued expenses", "liability", "accrued", "accrued"], ["2400", "Loans payable", "liability", "loan", "loan"],
  ["3000", "Owner's capital", "equity", "capital", "capital"], ["3100", "Owner's drawings", "equity", "drawings", "drawings"], ["3900", "Opening balance equity", "equity", "opening", "opening"],
  ["4100", "Sales – Motors", "revenue", "sales", "rev_Motors"], ["4200", "Sales – Homes", "revenue", "sales", "rev_Homes"], ["4300", "Sales – Technology", "revenue", "sales", "rev_Technology"], ["4400", "Sales – Trading", "revenue", "sales", "rev_Trading"],
  ["4500", "Shipping & handling income", "revenue", "other_income", "rev_shipping"], ["4900", "Other income", "revenue", "other_income", "rev_other"],
  ["5100", "Purchases – goods", "expense", "cogs", "cogs_goods"], ["5110", "Cost of goods sold – stock", "expense", "cogs", "cogs_stock"], ["5120", "Purchase price variance", "expense", "cogs", "cogs_ppv"], ["5800", "Inventory adjustments & shrinkage", "expense", "cogs", "cogs_adjust"], ["5200", "Freight & shipping", "expense", "cogs", "cogs_freight"], ["5300", "Customs & duty", "expense", "cogs", "cogs_customs"],
  ["5400", "Cargo insurance", "expense", "cogs", "cogs_insurance"], ["5500", "Inspection costs", "expense", "cogs", "cogs_inspection"], ["5600", "Local transport & clearing", "expense", "cogs", "cogs_transport"], ["5900", "Other direct costs", "expense", "cogs", "cogs_other"],
  ["6100", "Salaries & wages", "expense", "opex", "exp_salaries"], ["6200", "Rent", "expense", "opex", "exp_rent"], ["6300", "Utilities & internet", "expense", "opex", "exp_utilities"], ["6400", "Marketing & advertising", "expense", "opex", "exp_marketing"],
  ["6500", "Office & admin", "expense", "opex", "exp_office"], ["6600", "Vehicle & transport", "expense", "opex", "exp_vehicle"], ["6700", "Professional fees", "expense", "opex", "exp_professional"],
  ["6800", "Bank charges", "expense", "opex", "exp_bank"], ["6900", "Other operating expenses", "expense", "opex", "exp_other"]
];
// CRM cost category -> COGS account key, and the reverse
const COST_CAT_TO_KEY = { "Supplier / purchase": "cogs_goods", "Freight & shipping": "cogs_freight", "Customs & duty": "cogs_customs", "Insurance": "cogs_insurance", "Inspection": "cogs_inspection", "Local transport": "cogs_transport", "Other": "cogs_other" };
const KEY_TO_COST_CAT = Object.fromEntries(Object.entries(COST_CAT_TO_KEY).map(([k, v]) => [v, k]));

async function ensureChart() {
  for (const [code, name, type, subtype, key] of CHART)
    await dbp.run("INSERT INTO fin_accounts(code,name,type,subtype,system_key) VALUES($1,$2,$3,$4,$5) ON CONFLICT (code) DO NOTHING", [code, name, type, subtype, key]);
}

const DEFAULTS = { lock_date: "", tax_pct_default: "0", terms_days: "14", pay_map: JSON.stringify({ Cash: "cash", "Bank transfer": "bank", "Mobile money": "momo", Card: "bank", Cheque: "bank", Other: "bank" }),
  reminders_on: "0", reminder_days: "1,7,14,30", reminder_before: "0", approval_threshold: "0", bank_details: "", invoice_terms: "Payment is due by the date shown. Please quote the invoice number with your payment." };
async function getSettings(db = dbp) {
  const rows = await db.q("SELECT key,value FROM settings WHERE key LIKE 'fin.%'"); const o = { ...DEFAULTS };
  rows.forEach(r => { o[r.key.slice(4)] = r.value; }); return o;
}
async function setSetting(key, value, db = dbp) { await db.run("INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", ["fin." + key, String(value ?? "")]); }

async function acct(db, ref) {
  let r;
  if (typeof ref === "number") r = await db.one("SELECT * FROM fin_accounts WHERE id=$1", [ref]);
  else r = await db.one("SELECT * FROM fin_accounts WHERE system_key=$1 OR code=$1", [String(ref)]);
  if (!r) throw bad(`Account "${ref}" not found`);
  return r;
}
async function payAccountFor(db, method) {
  const map = JSON.parse((await getSettings(db)).pay_map || "{}"); return acct(db, map[method] || (method === "Paystack" ? "card" : "bank"));
}

// ---- posting
// lines: [{ account: id|key|code, debit?: dollars, credit?: dollars, debit_c?, credit_c?, memo, contact_id, deal_id }]
async function post(db, { date, memo, ref = null, source = "manual", sourceId = null, userId = null, lines, isDemo = false, allowLocked = false, reversedOf = null }) {
  date = ymd(date); if (!date) throw bad("A valid date is required");
  const lock = ymd((await getSettings(db)).lock_date);
  if (lock && date <= lock && !allowLocked) throw bad(`The books are locked up to ${lock}. Pick a later date or ask an administrator to move the lock date.`);
  const norm = [];
  for (const l of lines || []) {
    const d = l.debit_c ?? toC(l.debit), c = l.credit_c ?? toC(l.credit);
    if (!d && !c) continue;
    if (d < 0 || c < 0) throw bad("Amounts cannot be negative");
    if (d && c) throw bad("A line cannot have both a debit and a credit");
    const a = await acct(db, l.account); if (!a.active) throw bad(`Account ${a.code} ${a.name} is inactive`);
    norm.push({ account_id: a.id, d, c, memo: l.memo || null, contact_id: l.contact_id || null, deal_id: l.deal_id || null });
  }
  if (norm.length < 2) throw bad("A journal needs at least two lines");
  const td = norm.reduce((a, l) => a + l.d, 0), tc = norm.reduce((a, l) => a + l.c, 0);
  if (td !== tc) throw bad(`The journal is out of balance: debits ${fromC(td).toFixed(2)} vs credits ${fromC(tc).toFixed(2)}`);
  const j = await db.one("INSERT INTO fin_journals(jdate,memo,ref,source,source_id,reversed_of,created_by,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", [date, memo || null, ref, source, sourceId, reversedOf, userId, isDemo]);
  for (const l of norm) await db.run("INSERT INTO fin_lines(journal_id,account_id,debit_c,credit_c,memo,contact_id,deal_id) VALUES($1,$2,$3,$4,$5,$6,$7)", [j.id, l.account_id, l.d, l.c, l.memo, l.contact_id, l.deal_id]);
  return j.id;
}
// mirror image of a journal (used for voids and corrections)
async function reverse(db, journalId, { date, memo, userId, source, sourceId, allowLocked = false } = {}) {
  const j = await db.one("SELECT * FROM fin_journals WHERE id=$1", [journalId]); if (!j) throw bad("Journal not found");
  if (await db.one("SELECT 1 AS x FROM fin_journals WHERE reversed_of=$1", [journalId])) throw bad("This entry was already reversed");
  if (j.reversed_of) throw bad("A reversal entry cannot be reversed again");
  const lines = await db.q("SELECT * FROM fin_lines WHERE journal_id=$1", [journalId]);
  return post(db, { date: date || today(), memo: memo || `Reversal of JV-${String(journalId).padStart(4, "0")}`, ref: j.ref, source: source || j.source, sourceId: sourceId ?? j.source_id, userId, reversedOf: journalId, isDemo: j.is_demo, allowLocked,
    lines: lines.map(l => ({ account: l.account_id, debit_c: l.credit_c, credit_c: l.debit_c, memo: l.memo, contact_id: l.contact_id, deal_id: l.deal_id })) });
}

// ---- reports
const SIGN = { asset: 1, expense: 1, liability: -1, equity: -1, revenue: -1 };   // natural-balance sign (debit - credit) * sign
async function balances(db, { asOf, from = null }) {
  return db.q(`SELECT a.id,a.code,a.name,a.type,a.subtype,a.system_key,a.active, COALESCE(t.d,0)::bigint AS d, COALESCE(t.c,0)::bigint AS c FROM fin_accounts a
    LEFT JOIN (SELECT l.account_id, SUM(l.debit_c) d, SUM(l.credit_c) c FROM fin_lines l JOIN fin_journals j ON j.id=l.journal_id WHERE j.jdate<=$1 AND ($2::date IS NULL OR j.jdate>=$2) GROUP BY l.account_id) t ON t.account_id=a.id
    ORDER BY a.code`, [asOf, from]);
}
const natural = r => (r.d - r.c) * SIGN[r.type];

async function trialBalance(db, asOf) {
  const rows = (await balances(db, { asOf })).map(r => ({ ...r, debit: Math.max(0, r.d - r.c), credit: Math.max(0, r.c - r.d) })).filter(r => r.d || r.c || r.active);
  return { asOf, rows, totalDebit: rows.reduce((a, r) => a + r.debit, 0), totalCredit: rows.reduce((a, r) => a + r.credit, 0) };
}

async function profitLoss(db, from, to) {
  const rows = await balances(db, { asOf: to, from });
  const pick = f => rows.filter(f).map(r => ({ id: r.id, code: r.code, name: r.name, subtype: r.subtype, amount: natural(r) })).filter(r => r.amount !== 0);
  const revenue = pick(r => r.type === "revenue"), cogs = pick(r => r.type === "expense" && r.subtype === "cogs"), opex = pick(r => r.type === "expense" && r.subtype !== "cogs");
  const sum = a => a.reduce((x, r) => x + r.amount, 0), rev = sum(revenue), cg = sum(cogs), ox = sum(opex);
  return { from, to, revenue, cogs, opex, totalRevenue: rev, totalCogs: cg, grossProfit: rev - cg, grossMarginPct: rev ? (rev - cg) / rev * 100 : 0, totalOpex: ox, netProfit: rev - cg - ox, netMarginPct: rev ? (rev - cg - ox) / rev * 100 : 0 };
}

async function balanceSheet(db, asOf) {
  const rows = await balances(db, { asOf });
  const sec = t => rows.filter(r => r.type === t).map(r => ({ id: r.id, code: r.code, name: r.name, subtype: r.subtype, amount: natural(r) })).filter(r => r.amount !== 0);
  const assets = sec("asset"), liabilities = sec("liability"), equity = sec("equity");
  const earnings = rows.filter(r => r.type === "revenue").reduce((a, r) => a + natural(r), 0) - rows.filter(r => r.type === "expense").reduce((a, r) => a + natural(r), 0);
  const sum = a => a.reduce((x, r) => x + r.amount, 0);
  const tA = sum(assets), tL = sum(liabilities), tE = sum(equity) + earnings;
  return { asOf, assets, liabilities, equity, earnings, totalAssets: tA, totalLiabilities: tL, totalEquity: tE, balanced: tA === tL + tE };
}

async function generalLedger(db, accountId, from, to) {
  const a = await acct(db, Number(accountId));
  const open = await db.one(`SELECT COALESCE(SUM(l.debit_c),0)::bigint d, COALESCE(SUM(l.credit_c),0)::bigint c FROM fin_lines l JOIN fin_journals j ON j.id=l.journal_id WHERE l.account_id=$1 AND j.jdate<$2`, [a.id, from]);
  const lines = await db.q(`SELECT l.id,l.debit_c,l.credit_c,l.memo AS line_memo,l.deal_id,l.recon_id,j.id AS journal_id,j.jdate,j.memo,j.ref,j.source,j.source_id FROM fin_lines l JOIN fin_journals j ON j.id=l.journal_id
    WHERE l.account_id=$1 AND j.jdate>=$2 AND j.jdate<=$3 ORDER BY j.jdate, j.id, l.id`, [a.id, from, to]);
  const sg = SIGN[a.type]; let run = (open.d - open.c) * sg;
  const out = lines.map(l => { run += (l.debit_c - l.credit_c) * sg; return { ...l, balance: run }; });
  return { account: a, from, to, opening: (open.d - open.c) * sg, lines: out, closing: run };
}

const CASH_SUBTYPES = ["cash", "bank"];
async function cashFlow(db, from, to) {
  const open = await db.one(`SELECT COALESCE(SUM(l.debit_c-l.credit_c),0)::bigint b FROM fin_lines l JOIN fin_journals j ON j.id=l.journal_id JOIN fin_accounts a ON a.id=l.account_id WHERE a.subtype = ANY($1) AND j.jdate<$2`, [CASH_SUBTYPES, from]);
  const mv = await db.q(`SELECT j.source, SUM(l.debit_c-l.credit_c)::bigint AS net, SUM(l.debit_c)::bigint AS inflow, SUM(l.credit_c)::bigint AS outflow FROM fin_lines l JOIN fin_journals j ON j.id=l.journal_id JOIN fin_accounts a ON a.id=l.account_id
    WHERE a.subtype = ANY($1) AND j.jdate>=$2 AND j.jdate<=$3 GROUP BY j.source ORDER BY 2 DESC`, [CASH_SUBTYPES, from, to]);
  const inflow = mv.reduce((a, r) => a + r.inflow, 0), outflow = mv.reduce((a, r) => a + r.outflow, 0);
  return { from, to, opening: open.b, inflow, outflow, net: inflow - outflow, closing: open.b + inflow - outflow, bySource: mv };
}

async function monthly(db, n = 6) {
  const months = []; for (let i = n - 1; i >= 0; i--) { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - i); months.push(d.toISOString().slice(0, 7)); }
  const out = [];
  for (const m of months) {
    const from = m + "-01", end = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10);
    const pl = await profitLoss(db, from, end), cf = await cashFlow(db, from, end);
    out.push({ month: m, revenue: pl.totalRevenue, cogs: pl.totalCogs, opex: pl.totalOpex, net: pl.netProfit, cashIn: cf.inflow, cashOut: cf.outflow, cashClose: cf.closing });
  }
  return out;
}

module.exports = { toC, fromC, ymd, today, dbp, wrap, tx, CHART, COST_CAT_TO_KEY, KEY_TO_COST_CAT, ensureChart, getSettings, setSetting, acct, payAccountFor, post, reverse, balances, natural, SIGN,
  trialBalance, profitLoss, balanceSheet, generalLedger, cashFlow, monthly, HttpError, bad };
