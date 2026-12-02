// Online deposit and balance payments through Paystack's hosted checkout.
// The books are in USD. The customer may be charged in another currency at the rate set in the CRM.
// Money is only recorded after Paystack's verify endpoint confirms the amount and currency; recording is atomic and idempotent.
const crypto = require("crypto");
const { q, one, run, isFin, canViewFin } = require("./db");
const L = require("./finance/ledger"), FO = require("./finance/ops");
const audit = require("./audit"), mail = require("./mail");

const CURRENCIES = ["GHS", "USD", "NGN", "KES", "ZAR"];
const secret = () => process.env.PAYSTACK_SECRET_KEY || "";
const testMode = () => secret().startsWith("sk_test_");
// a live key is refused until the owner switches it on deliberately
const keyOk = () => testMode() || (secret().startsWith("sk_live_") && process.env.PAYSTACK_ALLOW_LIVE === "yes");
// the API address can only be redirected (for local testing) while using a test key
const apiBase = () => (testMode() && process.env.PAYSTACK_BASE) || "https://api.paystack.co";
const usd = n => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cash = (minor, cur) => cur + " " + (minor / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const esc = mail.esc;
// a Paystack amount in the charge currency's minor units, in USD cents at the rate this payment was charged at
const feeUsdC = (minor, row) => !(minor > 0) ? 0 : Math.round(minor / Number(row.rate || 1));

async function config() {
  const rows = await q("SELECT key,value FROM settings WHERE key LIKE 'pay.%'"), s = Object.fromEntries(rows.map(r => [r.key.slice(4), r.value]));
  const currency = CURRENCIES.includes(s.currency) ? s.currency : "GHS", rate = currency === "USD" ? 1 : Number(s.rate) || 0, enabled = s.enabled !== "off";
  const problem = !secret() ? "Add PAYSTACK_SECRET_KEY to the .env file and restart the server." : !keyOk() ? "The key is not a test key. Live keys stay switched off until PAYSTACK_ALLOW_LIVE=yes is set." : !(rate > 0) ? "Set the exchange rate." : !enabled ? "Online payments are switched off." : "";
  return { currency, rate, enabled, max_usd: Number(s.max_usd) || 0, problem, ready: !problem, test: testMode(), has_key: !!secret(), rate_set_at: s.rate_at || null };
}

async function paystack(path, body) {
  const r = await fetch(apiBase() + path, { method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + secret(), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.status !== true) throw new Error("Paystack " + r.status + ": " + (j.message || "request failed"));
  return j.data;
}

// ---------- what can be paid from a given customer page ----------
// kind: "q" accepted quotation, "track" order tracking page, "inv" invoice. Amounts are always worked out here.
async function payable(kind, token) {
  if (kind === "inv") {
    const inv = await one("SELECT * FROM fin_invoices WHERE token=$1 AND status IN ('issued','part_paid')", [token]); if (!inv) return null;
    const applied = (await one("SELECT COALESCE((SELECT applied FROM fin_inv_applied WHERE invoice_id=$1),0)::bigint AS s", [inv.id])).s;
    // money already paid on this deal but not yet applied to an invoice must not be charged twice
    const onAccount = inv.deal_id ? (await one(`SELECT COALESCE(SUM(CASE WHEN r.kind='payment' THEN r.amount_c - COALESCE((SELECT SUM(amount_c) FROM fin_allocations a WHERE a.receipt_id=r.id),0) ELSE -r.amount_c END),0)::bigint AS s
      FROM fin_receipts r WHERE r.deal_id=$1 AND r.customer_id=$2 AND r.voided_journal_id IS NULL`, [inv.deal_id, inv.customer_id])).s : 0;
    const due = r2(Math.max(0, Number(inv.total_c) - Number(applied) - Math.max(0, Number(onAccount))) / 100);
    return { customer_id: inv.customer_id, deal_id: inv.deal_id, invoice_id: inv.id, quote_id: inv.quote_id, label: FO.invNo(inv.id), path: "/inv/" + token, options: due > 0 ? [{ purpose: "balance", amount: due, text: "Pay balance" }] : [] };
  }
  let deal, quote = null;
  if (kind === "q") {
    quote = await one("SELECT * FROM quotes WHERE token=$1 AND status='accepted'", [token]); if (!quote) return null;
    deal = await one("SELECT * FROM deals WHERE id=$1", [quote.deal_id]);
  } else if (kind === "track") {
    deal = await one("SELECT * FROM deals WHERE track_token=$1", [token]); if (!deal) return null;
    quote = await one("SELECT * FROM quotes WHERE deal_id=$1 AND status='accepted' ORDER BY id DESC LIMIT 1", [deal.id]);
  } else return null;
  if (!deal || deal.status === "lost") return null;
  const paid = (await one("SELECT COALESCE(SUM(CASE WHEN kind='refund' THEN -amount ELSE amount END),0)::float8 AS s FROM payments WHERE deal_id=$1", [deal.id])).s;
  const total = r2(deal.value), balance = r2(Math.max(0, total - paid)), deposit = quote ? r2(Math.max(0, Math.min(balance, total * quote.deposit_pct / 100 - paid))) : 0, options = [];
  if (deposit > 0 && deposit < balance) options.push({ purpose: "deposit", amount: deposit, text: "Pay deposit" });
  if (balance > 0) options.push({ purpose: "balance", amount: balance, text: options.length ? "Pay in full" : paid > 0 ? "Pay balance" : "Pay now" });
  return { customer_id: deal.customer_id, deal_id: deal.id, invoice_id: null, quote_id: quote?.id || null, label: "RV-" + String(deal.id).padStart(4, "0"), path: (kind === "q" ? "/q/" : "/track/") + token, paid: r2(paid), total, options };
}

// the "pay online" block shown on the customer pages; empty when there is nothing to pay or payments are off
async function payBox(kind, token) {
  return (await onlineBox(kind, token)) + (await require("./banktransfer").box(kind, token));
}
async function onlineBox(kind, token) {
  try {
    const c = await config(); if (!c.ready) return "";
    const p = await payable(kind, token); if (!p || !p.options.length) return "";
    const cust = await one("SELECT email FROM customers WHERE id=$1", [p.customer_id]); if (!cust?.email) return "";
    const rows = p.options.map(o => {
      const charge = c.currency === "USD" ? "" : `<div style="font-size:.8rem;color:#64708f;margin-top:4px">charged as ${cash(Math.round(o.amount * c.rate * 100), c.currency)}</div>`;
      if (c.max_usd && o.amount > c.max_usd) return `<div style="display:inline-block;margin:6px 10px;vertical-align:top;max-width:340px;font-size:.9rem"><b>${esc(o.text)}: ${usd(o.amount)}</b><br>This amount is above our online limit of ${usd(c.max_usd)}. Please pay by bank transfer, quoting ${esc(p.label)}.</div>`;
      return `<div style="display:inline-block;margin:6px 10px;vertical-align:top"><button data-pay="${o.purpose}" style="border:0;border-radius:10px;padding:13px 24px;font-weight:800;cursor:pointer;font-size:.98rem;background:linear-gradient(135deg,#e8c95a,#c39a22);color:#1c1503">${esc(o.text)} ${usd(o.amount)}</button>${charge}</div>`;
    }).join("");
    return `<div class="cta paybox" style="text-align:center;margin-top:22px;padding:18px;background:#fdf8e6;border:1px solid #ecd98c;border-radius:12px">
<style>@media print{.paybox{display:none}}</style><p style="margin:0 0 8px"><b>Pay securely online</b> by card or mobile money, through Paystack.</p>${rows}
${c.currency === "USD" ? "" : `<div style="font-size:.78rem;color:#64708f">Rate: 1 USD = ${c.rate} ${c.currency}</div>`}${c.test ? '<div style="font-size:.8rem;color:#b45309;font-weight:700;margin-top:6px">Test mode: no real money moves.</div>' : ""}<div class="payerr" role="status" style="color:#b42318;font-size:.9rem;margin-top:8px"></div>
<script>document.querySelectorAll("[data-pay]").forEach(function(b){b.onclick=function(){var e=document.querySelector(".payerr");e.textContent="";b.disabled=true;fetch("/api/public/pay/start",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({kind:"${kind}",token:"${esc(token)}",purpose:b.getAttribute("data-pay")})}).then(function(r){return r.json().then(function(j){if(r.ok&&j.url){location.href=j.url}else{e.textContent=j.error||"Could not start the payment.";b.disabled=false}})}).catch(function(){e.textContent="Could not reach the server.";b.disabled=false})}})</script></div>`;
  } catch (e) { console.error("pay box failed:", e.message); return ""; }
}

async function start({ kind, token, purpose }) {
  const c = await config(); if (!c.ready) return [503, { error: "Online payment is not available right now. Please contact us." }];
  const p = await payable(String(kind), String(token || "")); if (!p) return [404, { error: "This page can no longer take a payment." }];
  const o = p.options.find(x => x.purpose === purpose); if (!o) return [409, { error: "There is nothing left to pay for this option. Refresh the page." }];
  if (c.max_usd && o.amount > c.max_usd) return [409, { error: "This amount is above the online limit. Please pay by bank transfer." }];
  const cust = await one("SELECT email,name FROM customers WHERE id=$1", [p.customer_id]); if (!cust?.email) return [409, { error: "We have no email address for you. Please contact us." }];
  const minor = Math.round(o.amount * c.rate * 100);
  // reopen the same checkout rather than creating a second one the customer could also pay
  const open = await one("SELECT * FROM online_payments WHERE status='pending' AND customer_id=$1 AND return_path=$2 AND purpose=$3 AND charge_minor=$4 AND currency=$5 AND checkout_url IS NOT NULL AND created_at > now() - interval '30 minutes' ORDER BY id DESC LIMIT 1", [p.customer_id, p.path, purpose, minor, c.currency]);
  if (open) return [200, { url: open.checkout_url }];
  const reference = "RVR-" + Date.now().toString(36) + "-" + crypto.randomBytes(6).toString("hex");
  await run("INSERT INTO online_payments(reference,customer_id,deal_id,quote_id,invoice_id,purpose,amount_usd,currency,rate,charge_minor,email,return_path,test_mode) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
    [reference, p.customer_id, p.deal_id, p.quote_id, p.invoice_id, purpose, o.amount, c.currency, c.rate, minor, cust.email, p.path, c.test]);
  try {
    const d = await paystack("/transaction/initialize", { email: cust.email, amount: minor, currency: c.currency, reference, callback_url: mail.BASE() + "/pay/return", metadata: { order: p.label, purpose, amount_usd: o.amount } });
    await run("UPDATE online_payments SET checkout_url=$1 WHERE reference=$2", [d.authorization_url, reference]);
    return [200, { url: d.authorization_url }];
  } catch (e) {
    console.error("paystack initialize failed:", e.message);
    await run("UPDATE online_payments SET status='failed', note=$1 WHERE reference=$2", [e.message.slice(0, 300), reference]);
    return [502, { error: "The payment service did not respond. Please try again, or contact us." }];
  }
}

async function tellStaff(row, subject, body) {
  const d = row.deal_id ? await one("SELECT owner_id FROM deals WHERE id=$1", [row.deal_id]) : null;
  const users = await q("SELECT email FROM users WHERE active AND NOT is_demo AND (id=$1 OR role='accountant')", [d?.owner_id || 0]);
  const to = new Set(users.map(u => u.email)); if (!to.size && process.env.TO_EMAIL) to.add(process.env.TO_EMAIL);
  for (const email of to) await mail.send({ to: email, subject: "[ROVARA CRM] " + subject, html: mail.layout(subject, body, mail.BASE() + "/crm/#/online"), text: subject });
}

// ask Paystack what happened to a payment and record it once if the money arrived
async function settle(reference) {
  const row = await one("SELECT * FROM online_payments WHERE reference=$1", [reference]); if (!row) return null;
  if (row.status === "paid" || row.status === "review") return row;
  if (!keyOk() || row.test_mode !== testMode()) return row; // a test payment is never confirmed with a live key, or the reverse
  let d; try { d = await paystack("/transaction/verify/" + encodeURIComponent(reference)); } catch (e) { console.error("paystack verify failed:", e.message); return row; }
  if (d.status !== "success") {
    if (d.status === "failed" || d.status === "reversed") await run("UPDATE online_payments SET status='failed', note=$1 WHERE id=$2 AND status='pending'", [String(d.gateway_response || d.status).slice(0, 300), row.id]);
    return one("SELECT * FROM online_payments WHERE id=$1", [row.id]);
  }
  if (d.reference !== reference || Number(d.amount) !== Number(row.charge_minor) || d.currency !== row.currency) {
    const note = `Paystack reports ${d.currency} ${Number(d.amount) / 100}, expected ${row.currency} ${Number(row.charge_minor) / 100}. Not recorded.`;
    await run("UPDATE online_payments SET status='review', note=$1 WHERE id=$2 AND status<>'paid'", [note, row.id]);
    await tellStaff(row, "Online payment needs checking", `<p>${esc(note)}</p><p>Reference ${esc(reference)}</p>`);
    return one("SELECT * FROM online_payments WHERE id=$1", [row.id]);
  }
  let fresh = false;
  try {
    await L.tx(async db => {
      const cur = await db.one("SELECT * FROM online_payments WHERE id=$1 FOR UPDATE", [row.id]); if (cur.status === "paid") return;
      const b = { customer_id: cur.customer_id, deal_id: cur.deal_id, amount: cur.amount_usd, method: "Paystack", reference, memo: `Online ${cur.purpose} payment${cur.currency === "USD" ? "" : `, charged ${cash(Number(cur.charge_minor), cur.currency)} at ${cur.rate}`}` };
      if (cur.invoice_id) {
        const inv = await db.one("SELECT i.status, i.total_c - COALESCE((SELECT applied FROM fin_inv_applied v WHERE v.invoice_id=i.id),0)::bigint AS bal FROM fin_invoices i WHERE i.id=$1", [cur.invoice_id]);
        const amt = inv && ["issued", "part_paid"].includes(inv.status) ? Math.min(L.toC(cur.amount_usd), Number(inv.bal)) : 0;
        if (amt > 0) b.allocations = [{ invoice_id: cur.invoice_id, amount_c: amt }]; else b.autoApply = false;
      }
      const rid = await FO.recordReceipt(db, b, null);
      // Paystack keeps its fee out of what it pays to the bank: move it from the clearing account to bank charges now
      const fee = Number(d.fees) || 0, feeC = feeUsdC(fee, cur);
      let fj = null;
      if (feeC > 0) fj = await L.post(db, { date: L.today(), memo: `Paystack fee on ${reference}`, ref: reference, source: "paystack_fee", sourceId: rid, lines: [{ account: "exp_bank", debit_c: feeC, memo: "Paystack fee" }, { account: "card", credit_c: feeC, memo: "Paystack fee" }] });
      await db.run("UPDATE online_payments SET status='paid', receipt_id=$1, channel=$2, fee_minor=$3, fee_journal_id=$4, paid_at=now(), note=NULL WHERE id=$5", [rid, d.channel || null, fee, fj, cur.id]);
      fresh = true;
    });
  } catch (e) {
    console.error("recording online payment failed:", reference, e.message); // stays pending, so the sweeper tries again
    await run("UPDATE online_payments SET note=$1 WHERE id=$2 AND status<>'paid'", [("Paid at Paystack but not yet recorded: " + e.message).slice(0, 300), row.id]);
  }
  const done = await one("SELECT * FROM online_payments WHERE id=$1", [row.id]);
  if (fresh) {
    const cust = await one("SELECT name FROM customers WHERE id=$1", [done.customer_id]), amount = usd(done.amount_usd) + (done.currency === "USD" ? "" : ` (${cash(Number(done.charge_minor), done.currency)})`);
    await audit.write({ req: null, user: null, name: (cust?.name || "Customer") + " (online)", action: "payment.online", entity: "deal", entityId: done.deal_id, summary: `Paystack ${done.purpose} ${amount}, ref ${reference}${done.test_mode ? " (test)" : ""}` });
    await tellStaff(done, `Payment received: ${amount} from ${cust?.name || "customer"}`, `<p><b>${esc(cust?.name)}</b> paid <b>${esc(amount)}</b> online.${done.test_mode ? " This was a test payment." : ""}</p><p>Reference ${esc(reference)}</p>`);
    await mail.send({ to: done.email, subject: "Payment received – ROVARA", html: mail.layout("Thank you, we received your payment", `<p>Amount: <b>${esc(amount)}</b><br>Reference: ${esc(reference)}</p>${done.test_mode ? "<p>This was a test payment. No money moved.</p>" : ""}`, mail.BASE() + done.return_path), text: `We received your payment of ${amount}. Reference ${reference}. ${mail.BASE() + done.return_path}` });
  }
  return done;
}

// ---------- refunds made at Paystack ----------
// Paystack's own list of refunds for a payment is the single source of truth (the webhook only tells us to look).
// A processed refund is booked once: if the customer's money was already applied to an invoice, that application is undone first.
async function bookRefund(paymentId, paystackId) {
  let result = null;
  try {
    await L.tx(async db => {
      const rf = await db.one("SELECT * FROM online_refunds WHERE payment_id=$1 AND paystack_id=$2 FOR UPDATE", [paymentId, paystackId]);
      if (!rf || rf.pstatus !== "processed" || rf.receipt_id) return;
      const pay = await db.one("SELECT * FROM online_payments WHERE id=$1", [paymentId]);
      if (rf.currency !== pay.currency) throw new Error(`The refund is in ${rf.currency} but the payment was in ${pay.currency}`);
      const totalC = L.toC(pay.amount_usd), prior = await db.one("SELECT COALESCE(SUM(amount_minor),0)::bigint AS m, COALESCE(SUM(usd_c),0)::bigint AS c FROM online_refunds WHERE payment_id=$1 AND receipt_id IS NOT NULL", [paymentId]), before = Number(prior.m);
      if (before + Number(rf.amount_minor) > Number(pay.charge_minor)) throw new Error("Refunds on this payment add up to more than was charged");
      // the share of the USD amount that this refund represents (the last refund takes the remainder so nothing is left over)
      const usdC = before + Number(rf.amount_minor) === Number(pay.charge_minor) ? totalC - Number(prior.c) : Math.round(Number(rf.amount_minor) / Number(pay.charge_minor) * totalC);
      if (!(usdC > 0)) throw new Error("Nothing left to refund on this payment");
      let credit = await FO.customerCredit(db, pay.customer_id);
      if (credit < usdC && pay.receipt_id) { // free the money by un-applying the invoices this payment was applied to, newest first
        for (const a of await db.q("SELECT id FROM fin_allocations WHERE receipt_id=$1 ORDER BY id DESC", [pay.receipt_id])) {
          await FO.unallocate(db, a.id, null); credit = await FO.customerCredit(db, pay.customer_id); if (credit >= usdC) break;
        }
      }
      if (credit < usdC) throw new Error("The customer no longer has this much credit on account (was the payment voided in Finance?)");
      const rid = await FO.recordReceipt(db, { customer_id: pay.customer_id, deal_id: pay.deal_id, kind: "refund", amount_c: Number(usdC), method: "Paystack", reference: "RF-" + paystackId, memo: `Paystack refund on ${pay.reference}` }, null);
      await db.run("UPDATE online_refunds SET receipt_id=$1, usd_c=$2, note=NULL, recorded_at=now() WHERE id=$3", [rid, Number(usdC), rf.id]);
      result = { usdC: Number(usdC), pay };
    });
  } catch (e) {
    console.error("recording refund failed:", paymentId, paystackId, e.message);
    const msg = e.message.slice(0, 280); // a note that is already this message (maybe marked [told]) stays as it is
    await run("UPDATE online_refunds SET note = CASE WHEN note LIKE $1 || '%' THEN note ELSE $1 END WHERE payment_id=$2 AND paystack_id=$3 AND receipt_id IS NULL", [msg, paymentId, paystackId]);
    return { failed: e.message };
  }
  return result;
}

async function checkRefunds(reference) {
  const row = await one("SELECT * FROM online_payments WHERE reference=$1 AND status='paid'", [reference]); if (!row || !keyOk() || row.test_mode !== testMode()) return 0;
  let list; try { list = await paystack("/refund?reference=" + encodeURIComponent(reference)); } catch (e) { console.error("paystack refund list failed:", e.message); return 0; }
  await run("UPDATE online_payments SET refunds_checked_at=now() WHERE id=$1", [row.id]);
  for (const r of Array.isArray(list) ? list : []) {
    if (r.id == null || !(Number(r.amount) > 0)) continue;
    await run("INSERT INTO online_refunds(payment_id,paystack_id,amount_minor,currency,pstatus) VALUES($1,$2,$3,$4,$5) ON CONFLICT(payment_id,paystack_id) DO UPDATE SET pstatus=EXCLUDED.pstatus", [row.id, String(r.id), Math.round(Number(r.amount)), String(r.currency || row.currency), String(r.status || "pending").toLowerCase()]);
  }
  // also retries refunds that were seen earlier but could not be booked
  let n = 0;
  for (const rf of await q("SELECT paystack_id, amount_minor, currency FROM online_refunds WHERE payment_id=$1 AND pstatus='processed' AND receipt_id IS NULL ORDER BY id", [row.id])) {
    const res = await bookRefund(row.id, rf.paystack_id), amt = cash(Number(rf.amount_minor), rf.currency), cust = await one("SELECT name FROM customers WHERE id=$1", [row.customer_id]);
    if (res?.usdC) {
      n++;
      await audit.write({ req: null, user: null, name: "Paystack", action: "payment.refund", entity: "deal", entityId: row.deal_id, summary: `Paystack refunded ${amt} (${usd(res.usdC / 100)}), ref ${reference}` });
      await tellStaff(row, `Refund recorded: ${usd(res.usdC / 100)} to ${cust?.name || "customer"}`, `<p>A refund of <b>${esc(amt)}</b> was made at Paystack for <b>${esc(cust?.name)}</b> and has been recorded in Finance (${usd(res.usdC / 100)}). Any invoice this payment had been applied to is open again.</p><p>Reference ${esc(reference)}</p>`);
    } else if (res?.failed) {
      const flagged = await one("SELECT 1 AS x FROM online_refunds WHERE payment_id=$1 AND paystack_id=$2 AND receipt_id IS NULL AND note IS NOT NULL AND note NOT LIKE '%[told]'", [row.id, rf.paystack_id]);
      if (flagged) {
        await run("UPDATE online_refunds SET note = note || ' [told]' WHERE payment_id=$1 AND paystack_id=$2", [row.id, rf.paystack_id]);
        await tellStaff(row, "Refund needs recording by hand", `<p>Paystack refunded <b>${esc(amt)}</b> on payment ${esc(reference)} (${esc(cust?.name)}), but it could not be recorded automatically: ${esc(res.failed)}</p><p>Record the refund in Finance, then it will not be asked again.</p>`);
      }
    }
  }
  return n;
}

async function sweepRefunds() {
  if (!keyOk()) return 0;
  const rows = await q(`SELECT reference FROM online_payments p WHERE status='paid' AND test_mode=$1 AND paid_at > now() - interval '60 days'
    AND (refunds_checked_at IS NULL OR refunds_checked_at < now() - CASE WHEN paid_at > now() - interval '7 days' THEN interval '1 hour' ELSE interval '12 hours' END
      OR EXISTS (SELECT 1 FROM online_refunds f WHERE f.payment_id=p.id AND f.pstatus='processed' AND f.receipt_id IS NULL AND COALESCE(f.note,'') NOT LIKE '%[told]'))
    ORDER BY id LIMIT 40`, [testMode()]);
  for (const r of rows) await checkRefunds(r.reference);
  return rows.length;
}

// a customer disputing a card payment: never booked automatically, only flagged so someone looks at it
async function noteDispute(ev) {
  const d = ev.data || {}, ref = d.transaction?.reference || d.transaction_reference; if (!ref) return;
  const row = await one("SELECT * FROM online_payments WHERE reference=$1", [String(ref)]); if (!row) return;
  const text = `${ev.event === "charge.dispute.resolve" ? "Dispute resolved" : "Dispute raised"}${d.status ? " (" + String(d.status).slice(0, 40) + ")" : ""}${d.resolution ? ", outcome: " + String(d.resolution).slice(0, 40) : ""}`;
  if (row.dispute === text) return;
  await run("UPDATE online_payments SET dispute=$1 WHERE id=$2", [text, row.id]);
  await tellStaff(row, "Customer dispute on an online payment", `<p>${esc(text)}</p><p>Payment ${esc(ref)} (${usd(row.amount_usd)}). Respond in the Paystack dashboard. Nothing has been changed in Finance; if the money is taken back, it will arrive as a refund or a lower payout and needs recording by hand.</p>`);
}

// catches payments whose customer closed the browser and whose webhook never arrived
async function sweep() {
  if (!keyOk()) return 0;
  // declined ones are checked too: the customer can retry on the same checkout and succeed
  const rows = await q("SELECT reference FROM online_payments WHERE status IN ('pending','failed') AND test_mode=$1 AND checkout_url IS NOT NULL AND created_at < now() - interval '2 minutes' AND created_at > now() - interval '3 days' ORDER BY id LIMIT 50", [testMode()]);
  for (const r of rows) await settle(r.reference);
  return rows.length;
}
function startSweeper() {
  const t = () => sweep().catch(e => console.error("payment sweep:", e.message)), r = () => sweepRefunds().catch(e => console.error("refund sweep:", e.message));
  setTimeout(t, 25000); setInterval(t, 5 * 60 * 1000); setTimeout(r, 60000); setInterval(r, 30 * 60 * 1000);
}

// ---------- public ----------
const hits = new Map();
const limited = ip => { const t = Date.now(), a = (hits.get(ip) || []).filter(x => t - x < 600000); a.push(t); hits.set(ip, a); return a.length > 20; };
async function rawBody(req, max) { const c = []; let n = 0; for await (const x of req) { n += x.length; if (n > max) return null; c.push(x); } return Buffer.concat(c); }

function resultPage(row) {
  const ok = row?.status === "paid", bad = row?.status === "failed", title = !row ? "Payment not found" : ok ? "Payment received" : bad ? "Payment not completed" : row.status === "review" ? "We are checking your payment" : "Payment not confirmed yet";
  const text = !row ? "We could not match this payment. If money left your account, please contact us." : ok ? `Thank you. We recorded ${usd(row.amount_usd)}. A receipt is on its way to ${esc(row.email)}.` : bad ? "No payment was recorded. You can try again from your page." : "If you completed the payment, it will update shortly. Please don't pay a second time. Contact us if it does not appear.";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${title} – ROVARA</title><link rel="icon" href="/assets/brand/favicon.png">
<style>body{margin:0;background:#eef2f9;font:16px/1.6 Inter,system-ui,Segoe UI,Roboto,sans-serif;color:#0e1b3d;display:grid;place-items:center;min-height:100vh}.c{background:#fff;border-radius:18px;padding:34px;max-width:480px;margin:16px;text-align:center;box-shadow:0 20px 60px -30px rgba(11,45,107,.5);border-bottom:6px solid #D4AF37}img{height:64px}h1{font-size:1.4rem;color:${ok ? "#12805c" : bad ? "#b42318" : "#0B2D6B"}}a{display:inline-block;margin-top:10px;background:#0B2D6B;color:#fff;border-radius:10px;padding:11px 22px;text-decoration:none;font-weight:700}small{display:block;color:#64708f;margin-top:14px}</style></head><body><div class="c"><img src="/assets/brand/logo-header.png" alt="ROVARA"><h1>${title}</h1><p>${text}</p><a href="${row ? esc(row.return_path) : "/"}">${row ? "Back to your page" : "Go to the website"}</a>${row ? `<small>Reference ${esc(row.reference)}${row.test_mode ? " · test mode" : ""}</small>` : ""}</div></body></html>`;
}

async function publicHandle(req, res, url) {
  const p = url.pathname, json = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); return true; };
  if (p === "/api/public/pay/start" && req.method === "POST") {
    if (limited(req.socket.remoteAddress)) return json(429, { error: "Too many attempts. Please try again later." });
    const raw = await rawBody(req, 2000); let b; try { b = JSON.parse(raw); } catch { return json(400, { error: "Bad request" }); }
    try { return json(...await start(b || {})); } catch (e) { console.error("pay start:", e); return json(500, { error: "Server error" }); }
  }
  if (p === "/api/public/paystack/webhook" && req.method === "POST") {
    const raw = await rawBody(req, 200000), sig = Buffer.from(String(req.headers["x-paystack-signature"] || ""), "utf8");
    if (!raw || !keyOk()) return json(401, { error: "Not accepted" });
    const want = Buffer.from(crypto.createHmac("sha512", secret()).update(raw).digest("hex"), "utf8");
    if (sig.length !== want.length || !crypto.timingSafeEqual(sig, want)) return json(401, { error: "Bad signature" });
    try {
      const ev = JSON.parse(raw);
      if (ev.event === "charge.success" && ev.data?.reference) { const row = await settle(String(ev.data.reference)); if (row && row.status === "pending") return json(500, { error: "Try again" }); }
      else if (/^refund\./.test(String(ev.event)) && (ev.data?.transaction_reference || ev.data?.transaction?.reference)) await checkRefunds(String(ev.data.transaction_reference || ev.data.transaction.reference));
      else if (/^charge\.dispute\./.test(String(ev.event))) await noteDispute(ev);
      return json(200, { ok: true });
    } catch (e) { console.error("webhook:", e); return json(500, { error: "Server error" }); }
  }
  if (p === "/pay/return" && req.method === "GET") {
    const ref = String(url.searchParams.get("reference") || url.searchParams.get("trxref") || "").slice(0, 80);
    let row = null; try { if (!limited("ret:" + req.socket.remoteAddress)) row = await settle(ref); else row = await one("SELECT * FROM online_payments WHERE reference=$1", [ref]); } catch (e) { console.error("pay return:", e); }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" }); res.end(resultPage(row)); return true;
  }
  return false;
}

// ---------- CRM ----------
async function route(ctx) {
  const { p, m, user, send, readJson, bad, HttpError, req } = ctx; let mm;
  if (!/^\/online-payments(\/|$)/.test(p)) return false;
  audit.skip();
  if (!canViewFin(user)) throw new HttpError(403, "Online payments are available to finance roles, managers and administrators");
  if (p === "/online-payments" && m === "GET") {
    const rows = await q(`SELECT o.id,o.reference,o.deal_id,o.invoice_id,o.purpose,o.amount_usd,o.currency,o.rate,o.charge_minor::float8 AS charge_minor,o.fee_minor::float8 AS fee_minor,o.status,o.channel,o.note,o.test_mode,o.created_at,o.paid_at,o.dispute,o.fee_journal_id,c.name AS customer_name
      FROM online_payments o LEFT JOIN customers c ON c.id=o.customer_id ORDER BY o.id DESC LIMIT 300`);
    const refunds = await q("SELECT id,payment_id,amount_minor::float8 AS amount_minor,currency,pstatus,receipt_id,usd_c::float8 AS usd_c,note FROM online_refunds WHERE payment_id = ANY($1) ORDER BY id", [rows.map(r => r.id)]);
    for (const r of rows) { r.fee_usd = r.fee_minor > 0 ? feeUsdC(r.fee_minor, { rate: r.rate }) / 100 : 0; r.refunds = refunds.filter(f => f.payment_id === r.id); }
    return send(200, { config: await config(), webhook_url: mail.BASE() + "/api/public/paystack/webhook", can_edit: isFin(user), rows });
  }
  if (p === "/online-payments/settings" && m === "PUT") {
    if (!isFin(user)) throw new HttpError(403, "Only finance roles and administrators can change payment settings");
    const b = await readJson(req), set = (k, v) => run("INSERT INTO settings VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", ["pay." + k, String(v)]);
    const currency = CURRENCIES.includes(b.currency) ? b.currency : null; if (!currency) throw bad("Choose a currency");
    const rate = currency === "USD" ? 1 : Number(b.rate); if (!(rate > 0 && rate < 100000)) throw bad("Enter the exchange rate: how much of the charge currency equals 1 USD");
    const max = Number(b.max_usd) || 0; if (max < 0) throw bad("The online limit can't be negative");
    await set("currency", currency); await set("rate", rate); await set("rate_at", new Date().toISOString()); await set("max_usd", max); await set("enabled", b.enabled === false ? "off" : "on");
    await audit.write({ req, user, action: "payment.settings", summary: `Online payments ${b.enabled === false ? "off" : "on"}: ${currency}, rate ${rate}, limit ${max || "none"}` });
    return send(200, { ok: true });
  }
  if ((mm = p.match(/^\/online-payments\/(\d+)\/check$/)) && m === "POST") {
    const r = await one("SELECT reference FROM online_payments WHERE id=$1", [Number(mm[1])]); if (!r) throw new HttpError(404, "Payment not found");
    const row = await settle(r.reference), refunds = row.status === "paid" ? await checkRefunds(r.reference) : 0; return send(200, { status: row.status, note: row.note, refunds });
  }
  return false;
}

module.exports = { publicHandle, route, payBox, payable, tellStaff, settle, sweep, sweepRefunds, checkRefunds, startSweeper, config };
