// Outbound email (Google Workspace / Gmail SMTP). send() never throws: failures are logged.
const nodemailer = require("nodemailer");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const BASE = () => (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 8050}`).replace(/\/$/, "");

// Staff emails link into the system (/crm/) and are labelled "ERP". Emails to customers and suppliers carry only the company name.
function layout(title, bodyHtml, cta) {
  const staff = String(cta || "").includes("/crm/");
  return `<div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:auto;color:#0e1b3d">
  <div style="background:#0B2D6B;color:#fff;padding:16px 22px;border-radius:12px 12px 0 0;border-bottom:4px solid #D4AF37"><b style="letter-spacing:.2em">ROVARA</b>${staff ? ' <span style="opacity:.7">ERP</span>' : ""}</div>
  <div style="border:1px solid #e2e8f3;border-top:0;padding:22px;border-radius:0 0 12px 12px"><h2 style="margin:0 0 12px;font-size:18px;color:#0B2D6B">${esc(title)}</h2>${bodyHtml}
  ${cta ? `<p style="margin-top:20px"><a href="${esc(cta)}" style="background:#0B2D6B;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">${staff ? "Open in ERP" : "View online"}</a></p>` : ""}</div></div>`;
}

// SMTP login of the mailbox that sends (Google Workspace: an app password, not the normal password)
const smtpOn = () => !!(process.env.SMTP_USER && process.env.SMTP_PASS);
let tp = null;
function transport() {
  if (!tp) {
    const port = Number(process.env.SMTP_PORT) || 465;
    tp = nodemailer.createTransport({ host: process.env.SMTP_HOST || "smtp.gmail.com", port, secure: port === 465, pool: true, maxConnections: 2,
      auth: { user: process.env.SMTP_USER, pass: String(process.env.SMTP_PASS).split(" ").join("") }, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 25000 });
  }
  return tp;
}
// the sender must be the mailbox itself (or an alias set up under "Send mail as" in Gmail)
const FROM = () => process.env.FROM_EMAIL || `ROVARA <${process.env.SMTP_USER}>`;

// throws when the message could not be sent (used where the caller must know)
async function sendStrict({ to, subject, html, text, reply_to }) {
  if (!smtpOn()) throw new Error("Email is not set up: add SMTP_USER and SMTP_PASS");
  await transport().sendMail({ from: FROM(), to, subject, html, text, ...(reply_to ? { replyTo: reply_to } : {}) });
}
// never throws: returns true when sent
async function send(msg) {
  if (!smtpOn() || !msg.to) return false;
  try { await sendStrict(msg); return true; } catch (e) { console.error("CRM mail error:", e.message); return false; }
}

module.exports = { send, sendStrict, smtpOn, layout, esc, BASE };
