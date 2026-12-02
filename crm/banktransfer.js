// Bank transfer with proof of payment. A customer uploads their slip from a quotation, invoice or tracking page;
// nothing reaches the books until a finance user has checked the bank account and confirmed the amount received.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { q, one, run, isFin, canViewFin } = require("./db");
const L = require("./finance/ledger"), FO = require("./finance/ops");
const audit = require("./audit"), mail = require("./mail");
const P = require("./payments");

const DIR = path.join(__dirname, "..", "uploads", "proofs");
const MAX_FILE = 8 * 1024 * 1024, MAX_WAITING = 3;
const MIME = { pdf: "application/pdf", jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
const CURRENCIES = ["USD", "GHS", "NGN", "KES", "ZAR"];
const esc = mail.esc;
const usd = n => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = n => Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sniff = b => b.length > 12 && (b.slice(0, 5).toString() === "%PDF-" ? "pdf" : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? "jpg" : b.slice(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? "png" : b.slice(0, 4).toString() === "RIFF" && b.slice(8, 12).toString() === "WEBP" ? "webp" : null);

async function bankSettings() {
  const details = String((await L.getSettings()).bank_details || "").trim(), off = (await one("SELECT value FROM settings WHERE key='pay.bank'"))?.value === "off";
  return { details, enabled: !off, ready: !off && !!details };
}

// the block on the customer page: our bank details, what they have already sent, and the upload form
async function box(kind, token) {
  try {
    const p = await P.payable(kind, token); if (!p) return "";
    const sent = await q("SELECT amount_claimed, currency, paid_on, status, reject_reason FROM bank_transfers WHERE return_path=$1 ORDER BY id DESC LIMIT 5", [p.path]);
    const b = await bankSettings();
    const waiting = sent.filter(s => s.status === "submitted").length;
    if ((!b.ready || !p.options.length) && !waiting) return "";
    const history = sent.map(s => {
      const what = `${s.currency} ${num(s.amount_claimed)}, sent ${new Date(String(s.paid_on).slice(0, 10) + "T00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
      return s.status === "submitted" ? `<div style="background:#fff0cf;color:#8a5a00;border-radius:8px;padding:8px 12px;margin:6px 0"><b>Proof received</b> (${what}). We are checking it with our bank. Please don't pay the same amount again.</div>`
        : s.status === "confirmed" ? `<div style="background:#dcf5e6;color:#14663c;border-radius:8px;padding:8px 12px;margin:6px 0"><b>Transfer confirmed</b> (${what}).</div>`
          : `<div style="background:#fde4e1;color:#8f1d12;border-radius:8px;padding:8px 12px;margin:6px 0"><b>Proof not accepted</b> (${what}): ${esc(s.reject_reason || "please contact us")}</div>`;
    }).join("");
    const f = "width:100%;box-sizing:border-box;padding:10px;border:1px solid #cfd8ea;border-radius:8px;font:inherit;background:#fff;color:#0e1b3d", lab = "display:block;font-size:.8rem;font-weight:700;margin:10px 0 4px";
    const form = b.ready && p.options.length && waiting < MAX_WAITING ? `<details style="margin-top:10px"><summary style="cursor:pointer;font-weight:800;color:#0B2D6B">I have paid by bank transfer: upload proof</summary>
<form id="btf" style="margin-top:6px;text-align:left">
<label style="${lab}">This payment is for</label><select name="purpose" style="${f}">${p.options.map(o => `<option value="${o.purpose}" data-a="${o.amount}">${esc(o.text.replace(/^Pay /, "").replace(/^./, c => c.toUpperCase()))} (${usd(o.amount)})</option>`).join("")}</select>
<div style="display:flex;gap:10px;flex-wrap:wrap"><div style="flex:1;min-width:140px"><label style="${lab}">Amount you sent</label><input name="amount" type="number" min="0.01" step="0.01" required value="${p.options[0].amount}" style="${f}"></div><div style="width:110px"><label style="${lab}">Currency</label><select name="currency" style="${f}">${CURRENCIES.map(c => `<option>${c}</option>`).join("")}</select></div><div style="flex:1;min-width:150px"><label style="${lab}">Date sent</label><input name="paid_on" type="date" required value="${L.today()}" max="${L.today()}" style="${f}"></div></div>
<label style="${lab}">Name on the sending account</label><input name="sender" required maxlength="120" style="${f}">
<label style="${lab}">Bank transaction reference (if you have it)</label><input name="bank_ref" maxlength="80" style="${f}">
<label style="${lab}">Proof of payment: PDF or photo, up to 8 MB</label><input name="file" type="file" required accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/*" style="${f}">
<div style="margin-top:12px"><button type="submit" style="border:0;border-radius:10px;padding:12px 22px;font-weight:800;cursor:pointer;background:#0B2D6B;color:#fff">Send proof</button></div><div id="bte" role="status" style="color:#b42318;margin-top:8px"></div></form></details>
<script>(function(){var f=document.getElementById("btf");f.purpose.onchange=function(){f.amount.value=f.purpose.selectedOptions[0].getAttribute("data-a");f.currency.value="USD"};
f.onsubmit=function(ev){ev.preventDefault();var e=document.getElementById("bte"),btn=f.querySelector("button"),file=f.file.files[0];e.textContent="";if(!file){return}if(file.size>${MAX_FILE}){e.textContent="That file is larger than 8 MB.";return}btn.disabled=true;btn.textContent="Sending…";
var rd=new FileReader();rd.onload=function(){fetch("/api/public/bank-proof",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({kind:"${kind}",token:"${esc(token)}",purpose:f.purpose.value,amount:f.amount.value,currency:f.currency.value,paid_on:f.paid_on.value,sender:f.sender.value,bank_ref:f.bank_ref.value,file:String(rd.result).split(",")[1]||""})}).then(function(r){return r.json().then(function(j){if(r.ok){location.reload()}else{e.textContent=j.error||"Could not send.";btn.disabled=false;btn.textContent="Send proof"}})}).catch(function(){e.textContent="Could not reach the server.";btn.disabled=false;btn.textContent="Send proof"})};rd.readAsDataURL(file)}})()</script>` : "";
    return `<div class="cta paybox" style="text-align:center;margin-top:18px;padding:18px;background:#f5f8ff;border:1px solid #cfd8ea;border-radius:12px"><style>@media print{.paybox{display:none}}</style>
${b.ready && p.options.length && kind !== "inv" ? `<p style="margin:0 0 6px"><b>Pay by bank transfer</b></p><div style="white-space:pre-wrap;background:#fff;border:1px solid #e2e8f3;border-radius:10px;padding:12px 14px;text-align:left;font-size:.92rem">${esc(b.details)}</div><p style="margin:8px 0 0;font-size:.9rem">Use <b>${esc(p.label)}</b> as the payment reference.</p>` : ""}${history}${form}</div>`;
  } catch (e) { console.error("bank box failed:", e.message); return ""; }
}

// ---------- public upload ----------
const hits = new Map();
const limited = ip => { const t = Date.now(), a = (hits.get(ip) || []).filter(x => t - x < 600000); a.push(t); hits.set(ip, a); return a.length > 10; };

async function submit(b) {
  const p = await P.payable(String(b.kind), String(b.token || "")); if (!p || !(await bankSettings()).ready) return [404, { error: "This page can no longer take a payment." }];
  const opt = p.options.find(o => o.purpose === b.purpose); if (!opt) return [409, { error: "There is nothing left to pay for this option. Refresh the page." }];
  const amount = Math.round(Number(b.amount) * 100) / 100; if (!(amount > 0 && amount < 1e10)) return [400, { error: "Enter the amount you sent." }];
  if (!CURRENCIES.includes(b.currency)) return [400, { error: "Choose the currency you sent." }];
  const paidOn = String(b.paid_on || ""), t = Date.parse(paidOn + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || !t || new Date(t).toISOString().slice(0, 10) !== paidOn || paidOn > L.today() || t < Date.now() - 366 * 864e5) return [400, { error: "Enter the date you sent the money." }];
  const sender = String(b.sender || "").trim().slice(0, 120); if (!sender) return [400, { error: "Enter the name on the sending account." }];
  const buf = Buffer.from(String(b.file || ""), "base64"); if (!buf.length) return [400, { error: "Attach your proof of payment." }];
  if (buf.length > MAX_FILE) return [413, { error: "That file is larger than 8 MB." }];
  const ext = sniff(buf); if (!ext) return [400, { error: "Upload a PDF or a JPG, PNG or WebP picture." }];
  const hash = crypto.createHash("sha256").update(buf).digest("hex");
  if (await one("SELECT 1 AS x FROM bank_transfers WHERE return_path=$1 AND file_hash=$2 AND status<>'rejected'", [p.path, hash])) return [409, { error: "You have already sent us this file." }];
  if ((await one("SELECT COUNT(*)::int AS n FROM bank_transfers WHERE return_path=$1 AND status='submitted'", [p.path])).n >= MAX_WAITING) return [409, { error: "We are still checking your earlier uploads. Please wait, or contact us." }];
  const stored = crypto.randomBytes(16).toString("hex") + "." + ext; fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(path.join(DIR, stored), buf);
  try {
    await run("INSERT INTO bank_transfers(customer_id,deal_id,quote_id,invoice_id,purpose,amount_due,amount_claimed,currency,paid_on,sender,bank_ref,return_path,stored_name,file_hash,file_size) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)",
      [p.customer_id, p.deal_id, p.quote_id, p.invoice_id, opt.purpose, opt.amount, amount, b.currency, paidOn, sender, String(b.bank_ref || "").trim().slice(0, 80) || null, p.path, stored, hash, buf.length]);
  } catch (e) { try { fs.unlinkSync(path.join(DIR, stored)); } catch {} throw e; }
  const cust = await one("SELECT name,email FROM customers WHERE id=$1", [p.customer_id]), said = `${b.currency} ${num(amount)}`;
  if (p.deal_id) await run("INSERT INTO activities(deal_id,customer_id,type,text) VALUES($1,$2,'payment',$3)", [p.deal_id, p.customer_id, `Customer uploaded proof of a bank transfer of ${said}. Waiting for finance to confirm.`]);
  await P.tellStaff({ deal_id: p.deal_id }, `Bank transfer to check: ${said} from ${cust?.name || "customer"}`, `<p><b>${esc(cust?.name)}</b> says they sent <b>${esc(said)}</b> for ${esc(p.label)}. Check the bank account, then confirm or reject it in the CRM.</p>`);
  return [201, { ok: true }];
}

async function publicHandle(req, res, url) {
  if (url.pathname !== "/api/public/bank-proof" || req.method !== "POST") return false;
  const json = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); return true; };
  if (limited(req.socket.remoteAddress)) return json(429, { error: "Too many uploads. Please try again later." });
  const chunks = []; let n = 0; const max = Math.ceil(MAX_FILE * 4 / 3) + 4000;
  for await (const c of req) { n += c.length; if (n <= max) chunks.push(c); } // drain, so the browser gets the answer
  if (n > max) return json(413, { error: "That file is larger than 8 MB." });
  let b; try { b = JSON.parse(Buffer.concat(chunks)); } catch { return json(400, { error: "Bad request" }); }
  try { return json(...await submit(b || {})); } catch (e) { console.error("bank proof:", e); return json(500, { error: "Server error" }); }
}

// ---------- finance review ----------
async function confirm(id, b, user, bad) {
  const amount = Math.round(Number(b.amount_usd) * 100) / 100; if (!(amount > 0)) throw bad("Enter the amount received, in US dollars");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || "") ? b.date : L.today(); if (date > L.today()) throw bad("The received date can't be in the future");
  await L.tx(async db => {
    const t = await db.one("SELECT * FROM bank_transfers WHERE id=$1 FOR UPDATE", [id]); if (!t) throw bad("Transfer not found");
    if (t.status !== "submitted") throw bad(`This transfer was already ${t.status}`);
    const acc = await db.one("SELECT * FROM fin_accounts WHERE id=$1", [Number(b.account_id) || 0]); if (!acc || !["cash", "bank"].includes(acc.subtype)) throw bad("Choose the account the money arrived in");
    const r = { customer_id: t.customer_id, deal_id: t.deal_id, amount, date, method: "Bank transfer", bank_account_id: acc.id, reference: t.bank_ref || "BT-" + String(t.id).padStart(4, "0"), memo: `Bank transfer from ${t.sender}${t.currency === "USD" ? "" : `, sent ${t.currency} ${num(t.amount_claimed)}`} (proof BT-${String(t.id).padStart(4, "0")})` };
    if (t.invoice_id) {
      const inv = await db.one("SELECT i.status, i.total_c - COALESCE((SELECT applied FROM fin_inv_applied v WHERE v.invoice_id=i.id),0)::bigint AS bal FROM fin_invoices i WHERE i.id=$1", [t.invoice_id]);
      const amt = inv && ["issued", "part_paid"].includes(inv.status) ? Math.min(L.toC(amount), Number(inv.bal)) : 0;
      if (amt > 0) r.allocations = [{ invoice_id: t.invoice_id, amount_c: amt }]; else r.autoApply = false;
    }
    const rid = await FO.recordReceipt(db, r, user);
    await db.run("UPDATE bank_transfers SET status='confirmed', receipt_id=$1, amount_usd=$2, reviewed_by=$3, reviewed_at=now() WHERE id=$4", [rid, amount, user.id, id]);
  });
  const t = await one("SELECT t.*, c.name, c.email FROM bank_transfers t JOIN customers c ON c.id=t.customer_id WHERE t.id=$1", [id]);
  if (t.email) await mail.send({ to: t.email, subject: "Payment confirmed – ROVARA", html: mail.layout("Thank you, your transfer has arrived", `<p>Hello ${esc(t.name)},</p><p>We confirmed <b>${usd(amount)}</b> from your bank transfer.</p>`, mail.BASE() + t.return_path), text: `We confirmed ${usd(amount)} from your bank transfer. ${mail.BASE() + t.return_path}` });
  return t;
}
async function reject(id, reason, user, bad) {
  const why = String(reason || "").trim().slice(0, 300); if (!why) throw bad("Give a reason. The customer will see it.");
  const t = await one("UPDATE bank_transfers SET status='rejected', reject_reason=$1, reviewed_by=$2, reviewed_at=now() WHERE id=$3 AND status='submitted' RETURNING *", [why, user.id, id]); if (!t) throw bad("This transfer was already reviewed");
  const c = await one("SELECT name,email FROM customers WHERE id=$1", [t.customer_id]);
  if (t.deal_id) await run("INSERT INTO activities(deal_id,customer_id,user_id,type,text) VALUES($1,$2,$3,'payment',$4)", [t.deal_id, t.customer_id, user.id, `Bank transfer proof of ${t.currency} ${num(t.amount_claimed)} rejected: ${why}`]);
  if (c?.email) await mail.send({ to: c.email, subject: "We could not confirm your payment – ROVARA", html: mail.layout("We could not confirm your transfer", `<p>Hello ${esc(c.name)},</p><p>We could not confirm your transfer of <b>${esc(t.currency)} ${num(t.amount_claimed)}</b>.</p><p>Reason: ${esc(why)}</p>`, mail.BASE() + t.return_path), text: `We could not confirm your transfer: ${why}. ${mail.BASE() + t.return_path}` });
  return t;
}

async function route(ctx) {
  const { p, m, user, send, readJson, bad, HttpError, req, res, url } = ctx; let mm;
  if (!/^\/bank-transfers(\/|$)/.test(p)) return false;
  audit.skip();
  if (!canViewFin(user)) throw new HttpError(403, "Bank transfers are available to finance roles, managers and administrators");
  if (p === "/bank-transfers" && m === "GET") {
    const rows = await q(`SELECT t.id,t.deal_id,t.invoice_id,t.purpose,t.amount_due,t.amount_claimed,t.currency,t.paid_on,t.sender,t.bank_ref,t.status,t.reject_reason,t.amount_usd,t.created_at,t.reviewed_at,c.name AS customer_name,u.name AS reviewer,
        EXISTS(SELECT 1 FROM bank_transfers x WHERE x.id<>t.id AND x.status<>'rejected' AND (x.file_hash=t.file_hash OR (t.bank_ref IS NOT NULL AND lower(x.bank_ref)=lower(t.bank_ref)))) AS duplicate
      FROM bank_transfers t LEFT JOIN customers c ON c.id=t.customer_id LEFT JOIN users u ON u.id=t.reviewed_by ORDER BY (t.status='submitted') DESC, t.id DESC LIMIT 300`);
    const accounts = await q("SELECT id,name,system_key FROM fin_accounts WHERE subtype IN ('cash','bank') AND system_key IS DISTINCT FROM 'card' ORDER BY code");
    const rate = (await one("SELECT value FROM settings WHERE key='pay.rate'"))?.value, currency = (await one("SELECT value FROM settings WHERE key='pay.currency'"))?.value;
    return send(200, { rows, accounts, can_edit: isFin(user), bank: await bankSettings(), rate: Number(rate) || 0, rate_currency: currency || "GHS" });
  }
  if (p === "/bank-transfers/settings" && m === "PUT") {
    if (!isFin(user)) throw new HttpError(403, "Only finance roles and administrators can change this");
    const b = await readJson(req); await run("INSERT INTO settings VALUES('pay.bank',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [b.enabled === false ? "off" : "on"]);
    if ("details" in b) await L.setSetting("bank_details", String(b.details || "").trim().slice(0, 1000));
    await audit.write({ req, user, action: "payment.bank_settings", summary: `Bank transfer ${b.enabled === false ? "off" : "on"}${"details" in b ? ", bank details updated" : ""}` });
    return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/bank-transfers\/(\d+)\/file$/)) && (m === "GET" || m === "HEAD")) {
    const t = await one("SELECT stored_name FROM bank_transfers WHERE id=$1", [Number(mm[1])]); if (!t) throw new HttpError(404, "Not found");
    const file = path.join(DIR, t.stored_name), ext = t.stored_name.split(".").pop(); if (!file.startsWith(DIR) || !fs.existsSync(file)) throw new HttpError(404, "File is missing on the server");
    res.writeHead(200, { "Content-Type": MIME[ext], "Content-Length": fs.statSync(file).size, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store", "Content-Disposition": `${url.searchParams.get("download") ? "attachment" : "inline"}; filename="proof-BT-${mm[1]}.${ext}"`, ...(ext === "pdf" ? {} : { "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox" }) });
    fs.createReadStream(file).pipe(res); return true;
  }
  if ((mm = p.match(/^\/bank-transfers\/(\d+)\/(confirm|reject)$/)) && m === "POST") {
    if (!isFin(user)) throw new HttpError(403, "Only finance roles and administrators can confirm or reject payments");
    const id = Number(mm[1]), b = await readJson(req);
    if (mm[2] === "confirm") { const t = await confirm(id, b, user, bad); await audit.write({ req, user, action: "payment.bank_confirm", entity: "deal", entityId: t.deal_id, summary: `Confirmed bank transfer BT-${id}: ${usd(t.amount_usd)}` }); }
    else { const t = await reject(id, b.reason, user, bad); await audit.write({ req, user, action: "payment.bank_reject", entity: "deal", entityId: t.deal_id, summary: `Rejected bank transfer BT-${id}: ${t.reject_reason}` }); }
    return send(200, { ok: true });
  }
  return false;
}

module.exports = { box, publicHandle, route, bankSettings };
