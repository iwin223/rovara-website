// Customer-facing invoice page: /inv/<secret token>  (read-only, printable)
const { q, one, run } = require("../db");
const L = require("./ledger");
const O = require("./ops");
const mail = require("../mail");

const e = mail.esc, usd = c => "$" + (Number(c || 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dfmt = d => d ? new Date(String(d).slice(0, 10) + "T00:00").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : "";

async function publicHandle(req, res, url, getUser) {
  const mm = url.pathname.match(/^\/inv\/([a-f0-9]{48})$/);
  if (!mm || req.method !== "GET") return false;
  const html = (code, body) => { res.writeHead(code, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" }); res.end(body); };
  try {
    const inv = await one("SELECT * FROM fin_invoices WHERE token=$1 AND status<>'draft'", [mm[1]]);
    if (!inv) return html(404, "<h1 style='font-family:sans-serif'>Invoice not found</h1>");
    const cust = await one("SELECT * FROM customers WHERE id=$1", [inv.customer_id]), items = await q("SELECT * FROM fin_invoice_items WHERE invoice_id=$1 ORDER BY position", [inv.id]);
    const paid = (await one("SELECT COALESCE((SELECT applied FROM fin_inv_applied WHERE invoice_id=$1),0)::bigint s", [inv.id])).s, bal = inv.status === "void" ? 0 : inv.total_c - paid;
    const staff = await getUser(req); if (!staff && !inv.viewed_at) await run("UPDATE fin_invoices SET viewed_at=now() WHERE id=$1", [inv.id]);
    const settings = await L.getSettings(), co = process.env.COMPANY_NAME || "ROVARA International Ltd", overdue = bal > 0 && inv.due_date && String(inv.due_date) < L.today();
    const stamp = inv.status === "void" ? ["#64708f", "VOID"] : bal <= 0 ? ["#12805c", "PAID"] : overdue ? ["#b42318", "OVERDUE"] : paid > 0 ? ["#b45309", "PART PAID"] : null;
    return html(200, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Invoice ${O.invNo(inv.id)} – ${e(co)}</title><link rel="icon" href="/assets/brand/favicon.png">
<style>*{box-sizing:border-box}body{margin:0;background:#eef2f9;font:15px/1.5 Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0e1b3d}.bar{max-width:860px;margin:18px auto 0;padding:0 16px;display:flex;justify-content:flex-end}
.btn{border:1px solid #cfd8ea;background:#fff;border-radius:10px;padding:11px 20px;font-weight:700;cursor:pointer;color:#0B2D6B}.sheet{max-width:860px;margin:14px auto 40px;background:#fff;border-radius:16px;box-shadow:0 20px 60px -30px rgba(11,45,107,.5);overflow:hidden;border-bottom:6px solid #D4AF37;position:relative}
.head{display:flex;justify-content:space-between;gap:20px;padding:28px 34px;background:#0B2D6B;color:#fff;align-items:center;flex-wrap:wrap}.head img{height:74px;background:#fff;border-radius:10px;padding:4px 10px}.head h1{margin:0;font-size:1.5rem;letter-spacing:.06em;text-align:right}.head small{display:block;opacity:.75;text-align:right}
.body{padding:28px 34px}.meta{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-bottom:22px}.meta h4{margin:0 0 4px;font-size:.7rem;letter-spacing:.1em;text-transform:uppercase;color:#64708f}
table{width:100%;border-collapse:collapse}th{background:#f3f6fc;text-align:left;font-size:.72rem;text-transform:uppercase;letter-spacing:.08em;color:#64708f;padding:10px}td{padding:12px 10px;border-bottom:1px solid #e6ebf5;vertical-align:top}.r{text-align:right}
.tot{margin:18px 0 0 auto;width:min(340px,100%)}.tot div{display:flex;justify-content:space-between;padding:5px 0}.tot .g{border-top:2px solid #0B2D6B;margin-top:6px;padding-top:10px;font-size:1.15rem;font-weight:800;color:#0B2D6B}
.box{background:#f8fafe;border:1px solid #e2e8f3;border-radius:12px;padding:14px 16px;margin-top:20px;white-space:pre-wrap;font-size:.9rem}.stamp{position:absolute;top:150px;right:40px;border:4px solid;border-radius:10px;padding:2px 16px;font-weight:900;font-size:1.6rem;letter-spacing:.12em;transform:rotate(-8deg);opacity:.85}
.foot{padding:16px 34px 26px;color:#64708f;font-size:.8rem;text-align:center}@media(max-width:600px){.meta{grid-template-columns:1fr}.head,.body{padding:20px}.head h1,.head small{text-align:left}}@media print{body{background:#fff}.bar{display:none}.sheet{box-shadow:none;margin:0;border-radius:0}.head{-webkit-print-color-adjust:exact;print-color-adjust:exact}}</style></head><body>
<div class="bar"><button class="btn" onclick="window.print()">Print / Save as PDF</button></div><div class="sheet">
<div class="head"><img src="/assets/brand/logo-header.png" alt="${e(co)}"><div><h1>INVOICE</h1><small>${O.invNo(inv.id)} · issued ${dfmt(inv.issue_date)}</small></div></div>
${stamp ? `<div class="stamp" style="color:${stamp[0]};border-color:${stamp[0]}">${stamp[1]}</div>` : ""}
<div class="body"><div class="meta"><div><h4>Billed to</h4><b>${e(cust.name)}</b>${cust.company ? "<br>" + e(cust.company) : ""}${cust.email ? "<br>" + e(cust.email) : ""}${cust.phone ? "<br>" + e(cust.phone) : ""}${cust.country ? "<br>" + e(cust.country) : ""}</div>
<div><h4>From</h4><b>${e(co)}</b>${process.env.COMPANY_ADDRESS ? "<br>" + e(process.env.COMPANY_ADDRESS) : ""}${process.env.COMPANY_PHONE ? "<br>" + e(process.env.COMPANY_PHONE) : ""}<br>${e(process.env.COMPANY_EMAIL || process.env.TO_EMAIL || "")}<br><br><h4>Due date</h4><b${overdue ? ' style="color:#b42318"' : ""}>${dfmt(inv.due_date)}</b></div></div>
<table><thead><tr><th>#</th><th>Description</th><th class="r">Qty</th><th class="r">Unit price</th><th class="r">Amount</th></tr></thead><tbody>${items.map((i, n) => `<tr><td>${n + 1}</td><td>${e(i.description)}</td><td class="r">${i.qty}</td><td class="r">${usd(i.unit_price_c)}</td><td class="r">${usd(Math.round(i.qty * i.unit_price_c))}</td></tr>`).join("")}</tbody></table>
<div class="tot"><div><span>Subtotal</span><span>${usd(inv.subtotal_c)}</span></div>${inv.discount_c ? `<div><span>Discount</span><span>−${usd(inv.discount_c)}</span></div>` : ""}${inv.shipping_c ? `<div><span>Shipping / handling</span><span>${usd(inv.shipping_c)}</span></div>` : ""}${inv.tax_c ? `<div><span>Tax (${inv.tax_pct}%)</span><span>${usd(inv.tax_c)}</span></div>` : ""}<div class="g"><span>Total (USD)</span><span>${usd(inv.total_c)}</span></div>${paid ? `<div style="color:#12805c"><span>Paid to date</span><span>−${usd(paid)}</span></div>` : ""}<div style="font-weight:800"><span>Balance due</span><span>${usd(bal)}</span></div></div>
${settings.bank_details ? `<div class="box"><b>How to pay</b>\n${e(settings.bank_details)}</div>` : ""}${inv.notes ? `<div class="box"><b>Notes</b>\n${e(inv.notes)}</div>` : ""}${inv.terms ? `<div class="box"><b>Terms</b>\n${e(inv.terms)}</div>` : ""}${await require("../payments").payBox("inv", mm[1])}</div>
<div class="foot">${e(co)} · Connecting Markets, Creating Value.</div></div></body></html>`);
  } catch (err) { console.error("invoice page error:", err); return html(500, "Server error"); }
}
async function cnHandle(req, res, url) {
  const mm = url.pathname.match(/^\/cn\/([a-f0-9]{48})$/);
  if (!mm || req.method !== "GET") return false;
  const html = (code, body) => { res.writeHead(code, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" }); res.end(body); };
  try {
    const n = await one("SELECT * FROM fin_credit_notes WHERE token=$1 AND status<>'draft'", [mm[1]]);
    if (!n) return html(404, "<h1 style='font-family:sans-serif'>Credit note not found</h1>");
    const cust = await one("SELECT * FROM customers WHERE id=$1", [n.customer_id]), items = await q("SELECT * FROM fin_credit_note_items WHERE credit_note_id=$1 ORDER BY position", [n.id]), co = process.env.COMPANY_NAME || "ROVARA International Ltd";
    const bal = await O.cnBalance({ one, q, run: (s, a) => run(s, a) }, n.id);
    return html(200, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Credit note ${O.cnNo(n.id)} – ${e(co)}</title><link rel="icon" href="/assets/brand/favicon.png">
<style>*{box-sizing:border-box}body{margin:0;background:#eef2f9;font:15px/1.5 Inter,system-ui,sans-serif;color:#0e1b3d}.bar{max-width:860px;margin:18px auto 0;padding:0 16px;display:flex;justify-content:flex-end}.btn{border:1px solid #cfd8ea;background:#fff;border-radius:10px;padding:11px 20px;font-weight:700;cursor:pointer;color:#0B2D6B}
.sheet{max-width:860px;margin:14px auto 40px;background:#fff;border-radius:16px;box-shadow:0 20px 60px -30px rgba(11,45,107,.5);overflow:hidden;border-bottom:6px solid #D4AF37;position:relative}.head{display:flex;justify-content:space-between;gap:20px;padding:28px 34px;background:#0B2D6B;color:#fff;align-items:center;flex-wrap:wrap}.head img{height:74px;background:#fff;border-radius:10px;padding:4px 10px}.head h1{margin:0;font-size:1.5rem;letter-spacing:.06em;text-align:right}.head small{display:block;opacity:.75;text-align:right}
.body{padding:28px 34px}.meta{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-bottom:22px}.meta h4{margin:0 0 4px;font-size:.7rem;letter-spacing:.1em;text-transform:uppercase;color:#64708f}table{width:100%;border-collapse:collapse}th{background:#f3f6fc;text-align:left;font-size:.72rem;text-transform:uppercase;letter-spacing:.08em;color:#64708f;padding:10px}td{padding:12px 10px;border-bottom:1px solid #e6ebf5;vertical-align:top}.r{text-align:right}
.tot{margin:18px 0 0 auto;width:min(340px,100%)}.tot div{display:flex;justify-content:space-between;padding:5px 0}.tot .g{border-top:2px solid #0B2D6B;margin-top:6px;padding-top:10px;font-size:1.15rem;font-weight:800;color:#0B2D6B}.box{background:#f8fafe;border:1px solid #e2e8f3;border-radius:12px;padding:14px 16px;margin-top:20px;white-space:pre-wrap;font-size:.9rem}
.stamp{position:absolute;top:150px;right:40px;border:4px solid;border-radius:10px;padding:2px 16px;font-weight:900;font-size:1.4rem;letter-spacing:.12em;transform:rotate(-8deg);opacity:.85;color:#64708f;border-color:#64708f}.foot{padding:16px 34px 26px;color:#64708f;font-size:.8rem;text-align:center}
@media(max-width:600px){.meta{grid-template-columns:1fr}.head,.body{padding:20px}.head h1,.head small{text-align:left}}@media print{body{background:#fff}.bar{display:none}.sheet{box-shadow:none;margin:0;border-radius:0}.head{-webkit-print-color-adjust:exact;print-color-adjust:exact}}</style></head><body>
<div class="bar"><button class="btn" onclick="window.print()">Print / Save as PDF</button></div><div class="sheet"><div class="head"><img src="/assets/brand/logo-header.png" alt="${e(co)}"><div><h1>CREDIT NOTE</h1><small>${O.cnNo(n.id)} · ${dfmt(n.issue_date)}</small></div></div>${n.status === "void" ? '<div class="stamp">VOID</div>' : ""}
<div class="body"><div class="meta"><div><h4>Credited to</h4><b>${e(cust.name)}</b>${cust.company ? "<br>" + e(cust.company) : ""}${cust.email ? "<br>" + e(cust.email) : ""}</div><div><h4>From</h4><b>${e(co)}</b><br>${e(process.env.COMPANY_EMAIL || process.env.TO_EMAIL || "")}${n.invoice_id ? `<br><br><h4>Against invoice</h4><b>${O.invNo(n.invoice_id)}</b>` : ""}</div></div>
${n.reason ? `<p><b>Reason:</b> ${e(n.reason)}</p>` : ""}<table><thead><tr><th>#</th><th>Description</th><th class="r">Qty</th><th class="r">Unit price</th><th class="r">Amount</th></tr></thead><tbody>${items.map((i, k) => `<tr><td>${k + 1}</td><td>${e(i.description)}</td><td class="r">${i.qty}</td><td class="r">${usd(i.unit_price_c)}</td><td class="r">${usd(Math.round(i.qty * i.unit_price_c))}</td></tr>`).join("")}</tbody></table>
<div class="tot"><div><span>Subtotal</span><span>${usd(n.subtotal_c)}</span></div>${n.shipping_c ? `<div><span>Shipping / handling</span><span>${usd(n.shipping_c)}</span></div>` : ""}${n.tax_c ? `<div><span>Tax (${n.tax_pct}%)</span><span>${usd(n.tax_c)}</span></div>` : ""}<div class="g"><span>Total credited (USD)</span><span>${usd(n.total_c)}</span></div>${n.status === "issued" && bal.balance > 0 ? `<div style="color:#12805c"><span>Credit still available</span><span>${usd(bal.balance)}</span></div>` : ""}</div>
${n.notes ? `<div class="box"><b>Notes</b>\n${e(n.notes)}</div>` : ""}</div><div class="foot">${e(co)} · Connecting Markets, Creating Value.</div></div></body></html>`);
  } catch (err) { console.error("credit note page error:", err); return html(500, "Server error"); }
}
module.exports = { publicHandle, cnHandle };
