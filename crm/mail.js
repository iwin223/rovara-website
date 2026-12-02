// Outbound email for the CRM (Resend). Never throws: failures are logged.
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const BASE = () => (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 8050}`).replace(/\/$/, "");

function layout(title, bodyHtml, cta) {
  return `<div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:auto;color:#0e1b3d">
  <div style="background:#0B2D6B;color:#fff;padding:16px 22px;border-radius:12px 12px 0 0;border-bottom:4px solid #D4AF37"><b style="letter-spacing:.2em">ROVARA</b> <span style="opacity:.7">CRM</span></div>
  <div style="border:1px solid #e2e8f3;border-top:0;padding:22px;border-radius:0 0 12px 12px"><h2 style="margin:0 0 12px;font-size:18px;color:#0B2D6B">${esc(title)}</h2>${bodyHtml}
  ${cta ? `<p style="margin-top:20px"><a href="${esc(cta)}" style="background:#0B2D6B;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Open in CRM</a></p>` : ""}</div></div>`;
}

async function send({ to, subject, html, text, reply_to }) {
  if (!process.env.RESEND_API_KEY || !to) return false;
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.FROM_EMAIL || "ROVARA CRM <onboarding@resend.dev>", to: [to], subject, html, text, ...(reply_to ? { reply_to } : {}) })
    });
    if (!r.ok) { console.error("CRM mail failed:", r.status, (await r.text()).slice(0, 200)); return false; }
    return true;
  } catch (e) { console.error("CRM mail error:", e.message); return false; }
}

module.exports = { send, layout, esc, BASE };
