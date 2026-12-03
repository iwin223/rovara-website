// Sets an admin's password to CRM_ADMIN_PASSWORD from .env and unlocks the account.
// Editing .env alone does nothing: it is only read when the very first admin is created.
// Run:  node --env-file=.env crm/reset-admin.js
const { q, one, run, pool, hashPassword } = require("./db");
const MIN = 10;

(async () => {
  const email = String(process.env.CRM_ADMIN_EMAIL || "").trim(), pw = String(process.env.CRM_ADMIN_PASSWORD || "");
  if (!email || !pw) throw new Error("Set CRM_ADMIN_EMAIL and CRM_ADMIN_PASSWORD in .env first.");
  if (pw.length < MIN) throw new Error(`The password in .env is too short. Use at least ${MIN} characters.`);
  if (pw.toLowerCase() === email.toLowerCase()) throw new Error("The password can't be your email address.");
  const u = await one("SELECT id, email, role, active FROM users WHERE lower(email)=lower($1)", [email]);
  if (!u || u.role !== "admin") {
    const admins = await q("SELECT email FROM users WHERE role='admin' AND NOT is_demo ORDER BY id");
    throw new Error(`No admin account uses ${email}. Admin accounts here: ${admins.map(a => a.email).join(", ") || "none"}. Put one of these in CRM_ADMIN_EMAIL and run again.`);
  }
  await run("UPDATE users SET pass_hash=$1, failed_attempts=0, locked_until=NULL, active=true WHERE id=$2", [hashPassword(pw), u.id]);
  await run("DELETE FROM sessions WHERE user_id=$1", [u.id]);
  console.log(`Password updated for ${u.email}. Sign in with the password in your .env file.`);
})().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(() => pool.end());
