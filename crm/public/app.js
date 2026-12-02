/* ROVARA CRM – single-page app (vanilla JS) */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const CATS = { Motors: ["Cars", "Trucks", "Buses", "Motorcycles", "Tricycles", "Machinery"], Homes: ["Prefabricated house", "Traditional property"], Technology: ["Phones", "Laptops", "Electronics"], Trading: ["International sourcing", "General merchandise"] };
const DIV_COLORS = { Motors: "#1d4ed8", Homes: "#12a06f", Technology: "#7c4ddb", Trading: "#d4af37" };
const NAVY = "#0B2D6B", GOLD = "#D4AF37";

const I = {
  dash: '<path d="M3 13h8V3H3zM13 21h8V11h-8zM13 3v6h8V3zM3 21h8v-6H3z"/>',
  pipe: '<rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="10" rx="1.5"/><rect x="17" y="4" width="4" height="13" rx="1.5"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
  team: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1"/>',
  out: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  warn: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  note: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M8 13h8M8 17h5"/>',
  call: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/>',
  email: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
  meeting: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  stage: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  created: '<path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>',
  lost: '<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6M9 9l6 6"/>',
  assigned: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1"/>',
  reopened: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5"/>',
  quote: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M9 14h6M9 18h4"/>',
  payment: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/>',
  cost: '<path d="M12 2v20M17 6H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
  truck: '<path d="M1 3h15v13H1zM16 8h4l3 3v5h-7zM5.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM18.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z"/>',
  shipment: '<path d="M1 3h15v13H1zM16 8h4l3 3v5h-7zM5.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM18.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z"/>',
  document: '<path d="M21.4 11.1 12.2 20.3a5.5 5.5 0 0 1-7.8-7.8l9.2-9.2a3.7 3.7 0 0 1 5.2 5.2l-9.2 9.2a1.8 1.8 0 0 1-2.6-2.6l8.5-8.5"/>',
  task: '<path d="m9 11 3 3 8-8M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9"/>',
  tasks: '<path d="m9 11 3 3 8-8M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/>',
  box: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
  card: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h4"/>',
  wallet: '<path d="M3 7a2 2 0 0 1 2-2h13a1 1 0 0 1 1 1v2"/><path d="M3 7v11a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1v-3"/><path d="M21 9H16a2 2 0 0 0 0 4h5z"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 17v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  shield: '<path d="M12 3 4 6v6c0 4.5 3.2 8 8 9 4.8-1 8-4.5 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>'
};
const ic = n => `<svg viewBox="0 0 24 24">${I[n] || I.note}</svg>`;

const ROLE_LABEL = { admin: "Administrator", manager: "Manager", accountant: "Accountant", sales: "Sales" };
const isMgr = () => S.user && ["admin", "manager", "accountant"].includes(S.user.role);
const canFinView = () => S.user && ["admin", "manager", "accountant"].includes(S.user.role);
const canFinWrite = () => S.user && ["admin", "accountant"].includes(S.user.role);
async function openInvoice(id) { await finMeta(); invoiceDrawer(id); }
const S = { user: null, meta: null, deals: [], filters: { q: "", division: "", owner: "" }, charts: [] };
const stageOf = id => S.meta.stages.find(s => s.id === id);
const stageIdx = id => S.meta.stages.findIndex(s => s.id === id);

// ---------- helpers ----------
async function api(path, { method = "GET", body } = {}) {
  const r = await fetch("/api/crm" + path, { method, headers: method === "GET" ? {} : { "Content-Type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== "/login") { S.user = null; renderLogin(); throw new Error("auth"); }
  if (!r.ok) throw new Error(j.error || "Request failed");
  return j;
}
const money = n => "$" + Math.round(n || 0).toLocaleString("en-US");
const short = n => { n = n || 0; if (n < 0) return "−" + short(-n); if (n >= 1e6) return "$" + (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M"; if (n >= 1e3) return "$" + (n / 1e3).toFixed(n >= 1e5 ? 0 : 1).replace(/\.0$/, "") + "K"; return "$" + Math.round(n); };
const toDate = s => { s = String(s); return new Date(s.length <= 10 || s.includes("T") ? s : s.replace(" ", "T") + "Z"); };
const ago = s => { const m = (Date.now() - toDate(s)) / 6e4; if (m < 1) return "just now"; if (m < 60) return Math.floor(m) + "m ago"; if (m < 1440) return Math.floor(m / 60) + "h ago"; if (m < 43200) return Math.floor(m / 1440) + "d ago"; return toDate(s).toLocaleDateString(); };
const mon = d => d ? new Date(d + "T00:00").toLocaleString("en", { month: "short" }) : "";
const fdate = d => d ? new Date(d + "T00:00").toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" }) : "—";
const initials = n => String(n || "?").split(/\s+/).slice(0, 2).map(x => x[0]).join("").toUpperCase();
const daysIn = d => (Date.now() - toDate(d.stage_changed_at)) / 864e5;
function toast(msg) { const t = document.createElement("div"); t.className = "toast"; t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), 2600); }
function killCharts() { S.charts.forEach(c => c.destroy()); S.charts = []; }

const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const dayDiff = s => Math.round((new Date(s + "T00:00") - new Date(todayStr() + "T00:00")) / 864e5);
function dueInfo(t) {
  if (t.done_at) return ["neutral", "Done " + ago(t.done_at)];
  if (!t.due_date) return ["neutral", "No date"];
  const n = dayDiff(t.due_date);
  if (n < 0) return ["bad", `Overdue ${-n}d`];
  if (n === 0) return ["warn", "Today"];
  if (n === 1) return ["info", "Tomorrow"];
  return ["neutral", new Date(t.due_date + "T00:00").toLocaleDateString("en", { weekday: "short", day: "numeric", month: "short" })];
}
function taskRow(t, showDeal = true) {
  const [cls, label] = dueInfo(t);
  return `<div class="trow ${t.done_at ? "done" : ""}" data-tid="${t.id}">
    <button class="tick" data-act="toggle" title="${t.done_at ? "Reopen" : "Mark done"}">${t.done_at ? ic("task") : ""}</button>
    <div class="tmain"><div class="ttitle">${esc(t.title)}${t.is_auto ? ' <span class="tag" style="font-size:.66rem">auto</span>' : ""}</div>
      ${showDeal && t.deal_title ? `<a href="#" class="tdeal" data-deal="${t.deal_id}">${esc(t.deal_title)}${t.customer_name ? " · " + esc(t.customer_company || t.customer_name) : ""}</a>` : ""}</div>
    <span class="chip ${cls}">${esc(label)}</span>
    ${t.assignee_name ? `<div class="avatar sm" title="${esc(t.assignee_name)}">${esc(initials(t.assignee_name))}</div>` : `<span class="tag">Unassigned</span>`}
    <button class="x" data-act="del" title="Delete task">${ic("trash")}</button></div>`;
}
// wires toggle / delete / deal links inside a container; `after` reloads the view
function bindTasks(root, after) {
  $$("[data-tid]", root).forEach(row => {
    const id = row.dataset.tid;
    $('[data-act="toggle"]', row).onclick = async () => { await api("/tasks/" + id, { method: "PATCH", body: { done: !row.classList.contains("done") } }); refreshBell(); after(); };
    $('[data-act="del"]', row).onclick = async () => { if (confirm("Delete this task?")) { await api("/tasks/" + id, { method: "DELETE" }); refreshBell(); after(); } };
  });
  $$("[data-deal]", root).forEach(a => a.onclick = e => { e.preventDefault(); openDeal(a.dataset.deal); });
}
async function refreshBell() {
  try { const s = await api("/tasks/summary"), n = s.my_overdue + s.my_today, b = $("#bell"); if (!b) return;
    b.dataset.n = n; b.classList.toggle("alert", s.my_overdue > 0); $("#bellc").textContent = n > 99 ? "99+" : n; $("#bellc").classList.toggle("hidden", !n); b.title = `${s.my_overdue} overdue, ${s.my_today} due today`; } catch {}
}

const payState = (value, paid) => value <= 0 ? null : paid >= value - 0.005 ? ["good", "Paid"] : paid > 0 ? ["warn", "Part-paid"] : ["bad", "Unpaid"];
const money2 = n => "$" + (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Warn before shipping work starts on an order with no (or not enough) money received
function guardStage(value, paid, depPct, newStage, curStage) {
  if (stageIdx(newStage) < stageIdx("sourcing") || stageIdx(curStage) >= stageIdx(newStage) || value <= 0) return true;
  const dep = depPct ? value * depPct / 100 : 0;
  if (paid <= 0) return confirm(`No payment has been recorded for this order yet.\n\nMove to "${stageOf(newStage).name}" anyway?`);
  if (dep && paid < dep - 0.005) return confirm(`The ${depPct}% deposit (${money2(dep)}) is not fully received. Paid so far: ${money2(paid)}.\n\nMove to "${stageOf(newStage).name}" anyway?`);
  return true;
}

function chip(d) {
  const i = stageIdx(d.stage);
  if (d.overdue_tasks > 0) return ["bad", "Follow-up overdue"];
  if (d.stage === "delivered") return ["good", "Delivered"];
  if (d.eta && new Date(d.eta) < Date.now()) return ["bad", "ETA overdue"];
  if (i >= 4) return ["info", "In fulfilment"];
  if (daysIn(d) > 14) return ["warn", "Stalled " + Math.floor(daysIn(d)) + "d"];
  if (stageOf(d.stage).prob >= 65) return ["good", "Likely to close"];
  return ["neutral", "Neutral"];
}

// ---------- login ----------
function renderLogin() {
  killCharts();
  $("#root").innerHTML = `<div class="login"><form class="box" id="lf">
    <img src="/assets/brand/logo-header.png" alt="ROVARA">
    <h1>Internal CRM</h1><p>Sign in to manage enquiries through to delivery.</p>
    <label class="field"><span>Email</span><input name="email" type="email" required autocomplete="username"></label>
    <label class="field"><span>Password</span><input name="password" type="password" required autocomplete="current-password"></label>
    <div class="err" id="le"></div><button class="btn primary block">Sign in</button>
    <div style="text-align:center;margin-top:14px"><a href="#" id="forgot" style="color:var(--blue);font-size:.88rem">Forgot password?</a></div></form></div>`;
  $("#lf").onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    try { await api("/login", { method: "POST", body: f }); await boot(); } catch (er) { $("#le").textContent = er.message; }
  };
  $("#forgot").onclick = e => { e.preventDefault(); renderForgot($("[name=email]").value); };
}
function authBox(inner) { killCharts(); $("#root").innerHTML = `<div class="login"><div class="box"><img src="/assets/brand/logo-header.png" alt="ROVARA">${inner}</div></div>`; }
function renderForgot(prefill = "") {
  authBox(`<h1>Reset your password</h1><p>Enter your work email and we'll send you a link.</p><form id="ff"><label class="field"><span>Email</span><input name="email" type="email" required value="${esc(prefill)}"></label>
    <div class="err" id="fe"></div><button class="btn primary block">Send reset link</button><div style="text-align:center;margin-top:14px"><a href="#" id="back" style="color:var(--blue);font-size:.88rem">Back to sign in</a></div></form>`);
  $("#back").onclick = e => { e.preventDefault(); renderLogin(); };
  $("#ff").onsubmit = async e => { e.preventDefault(); try { const r = await api("/forgot", { method: "POST", body: Object.fromEntries(new FormData(e.target)) }); $("#ff").innerHTML = `<p style="text-align:center;color:var(--text)">${esc(r.message)}</p><button type="button" class="btn primary block" id="back2">Back to sign in</button>`; $("#back2").onclick = renderLogin; } catch (er) { $("#fe").textContent = er.message; } };
}
function renderReset(token) {
  authBox(`<h1>Choose a new password</h1><p>At least 10 characters.</p><form id="rf"><label class="field"><span>New password</span><input name="password" type="password" minlength="10" required autocomplete="new-password"></label>
    <label class="field"><span>Repeat password</span><input name="again" type="password" minlength="10" required autocomplete="new-password"></label><div class="err" id="re"></div><button class="btn primary block">Save password</button></form>`);
  $("#rf").onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    if (f.password !== f.again) return $("#re").textContent = "The two passwords don't match.";
    try { await api("/reset", { method: "POST", body: { token, password: f.password } }); $("#rf").innerHTML = `<p style="text-align:center;color:var(--text)">Your password has been changed.</p><button type="button" class="btn primary block" id="go">Sign in</button>`; $("#go").onclick = () => { history.replaceState(null, "", "/crm/"); boot(); }; } catch (er) { $("#re").textContent = er.message; }
  };
}

// ---------- shell ----------
function shell() {
  const a = S.user.role === "admin";
  $("#root").innerHTML = `<div class="app">
  <nav class="side">
    <div class="brand"><img src="/assets/brand/favicon.png" alt=""></div>
    <a href="#/dashboard" data-r="dashboard" data-tip="Dashboard">${ic("dash")}</a>
    <a href="#/pipeline" data-r="pipeline" data-tip="Pipeline">${ic("pipe")}</a>
    <a href="#/tasks" data-r="tasks" data-tip="Tasks">${ic("tasks")}</a>
    <a href="#/orders" data-r="orders" data-tip="Orders">${ic("box")}</a>
    <a href="#/shipments" data-r="shipments" data-tip="Shipments">${ic("truck")}</a>
    <a href="#/customers" data-r="customers" data-tip="Contacts">${ic("users")}</a>
    ${isMgr() ? `<a href="#/import" data-r="import" data-tip="Import">${ic("upload")}</a>` : ""}
    ${canFinView() ? `<a href="#/fin" data-r="fin" data-tip="Finance">${ic("wallet")}</a>` : ""}
    ${canFinView() ? `<a href="#/online" data-r="online" data-tip="Customer payments">${ic("card")}</a>` : ""}
    ${a ? `<a href="#/team" data-r="team" data-tip="Team">${ic("team")}</a><a href="#/audit" data-r="audit" data-tip="Audit log">${ic("shield")}</a>` : ""}
    <div class="sp"></div>
    <button class="navbtn" id="logout" data-tip="Sign out">${ic("out")}</button>
  </nav>
  <div class="main">
    <header class="top">
      <div class="search">${ic("search")}<input id="gs" placeholder="Search deals, customers, categories…"></div>
      <div class="sp"></div>
      <a class="bellbtn" id="bell" href="#/tasks" title="Tasks">${ic("bell")}<span class="bellc hidden" id="bellc"></span></a>
      <button class="btn gold" id="newdeal">${ic("plus")} Add deal</button>
      <button class="usermenu" id="acct" title="My account"><div class="avatar">${esc(initials(S.user.name))}</div><div><b>${esc(S.user.name)}</b><small>${ROLE_LABEL[S.user.role] || S.user.role}</small></div></button>
    </header>
    <main class="content" id="view"></main>
  </div></div>`;
  $("#logout").onclick = async () => { await api("/logout", { method: "POST" }); S.user = null; renderLogin(); };
  $("#newdeal").onclick = () => dealModal();
  $("#acct").onclick = accountModal;
  refreshBell();
  $("#gs").onkeydown = e => { if (e.key === "Enter") { S.filters.q = e.target.value; location.hash = "#/pipeline"; route(); } };
}

function route() {
  if (!S.user) return;
  const r = (location.hash.replace("#/", "") || "dashboard").split("?")[0].split("/")[0];
  $$(".side a").forEach(a => a.classList.toggle("active", a.dataset.r === r));
  killCharts();
  ({ dashboard: viewDashboard, pipeline: viewPipeline, tasks: viewTasks, shipments: viewShipments, customers: viewCustomers, team: viewTeam, audit: viewAudit, import: viewImport, fin: viewFinance, orders: viewOrders, online: viewOnline }[r] || viewDashboard)().catch(e => { if (e.message !== "auth") $("#view").innerHTML = `<div class="page"><div class="panel">${esc(e.message)}</div></div>`; });
}

// ---------- dashboard ----------
function gradient(ctx, c1, c2, h = 300) { const g = ctx.createLinearGradient(0, 0, 0, h); g.addColorStop(0, c1); g.addColorStop(1, c2); return g; }
function setupChartDefaults() {
  if (typeof Chart === "undefined") return false;
  Chart.defaults.font.family = "Inter, system-ui, sans-serif"; Chart.defaults.font.size = 12; Chart.defaults.color = "#64708f";
  Chart.defaults.plugins.legend.display = false;
  Chart.defaults.plugins.tooltip.backgroundColor = "#081f4d"; Chart.defaults.plugins.tooltip.padding = 10; Chart.defaults.plugins.tooltip.cornerRadius = 10; Chart.defaults.plugins.tooltip.titleFont = { weight: "700" };
  Chart.defaults.plugins.tooltip.boxPadding = 4; Chart.defaults.animation.duration = 900;
  return true;
}
const mk = (id, cfg) => { const el = document.getElementById(id); if (!el) return; const c = new Chart(el, cfg); S.charts.push(c); return c; };
const GRID = { color: "rgba(100,112,143,.12)", drawBorder: false };

async function viewDashboard() {
  const st = await api("/stats"), k = st.kpis;
  const myTasks = (await api("/tasks?state=open")).filter(t => t.due_date && t.due_date <= todayStr());
  const myAll = await api("/tasks/summary");
  const hasChart = setupChartDefaults();
  const total = st.funnel[0].count || 1;
  $("#view").innerHTML = `<div class="page">
  <div class="pagehead"><div><h1>Good ${new Date().getHours() < 12 ? "morning" : new Date().getHours() < 18 ? "afternoon" : "evening"}, ${esc(S.user.name.split(" ")[0])}</h1><div class="sub">Here is how enquiries are converting into delivered orders.</div></div></div>
  <div class="kpis">
    <div class="kpi"><div class="l">Open pipeline</div><div class="n">${short(k.pipelineValue)}</div><div class="s"><b>${k.openDeals}</b> open deals · weighted ${short(k.weightedValue)}</div></div>
    <div class="kpi"><div class="l">Orders won this month</div><div class="n">${short(k.wonThisMonth)}</div><div class="s">Win rate <b class="${k.winRate >= 50 ? "up" : "down"}">${k.winRate}%</b></div></div>
    <div class="kpi"><div class="l">In fulfilment</div><div class="n">${k.inFulfilment}</div><div class="s">${k.overdueEta ? `<b class="down">${k.overdueEta} past ETA</b>` : "All on schedule"} · ${k.delivered} delivered</div></div>
    <div class="kpi"><div class="l">Enquiry → delivery</div><div class="n">${k.avgCycleDays || "–"}<span style="font-size:1rem;font-weight:600"> days</span></div><div class="s"><b>${k.newEnquiries30}</b> new enquiries in 30 days</div></div>
  </div>
  <div class="kpis" style="grid-template-columns:repeat(3,1fr)">
    <div class="kpi"><div class="l">Cash collected this month</div><div class="n">${short(st.cash.collectedThisMonth)}</div><div class="s">From ${short(st.cash.invoicedValue)} of confirmed orders</div></div>
    <div class="kpi"><div class="l">Outstanding balances</div><div class="n">${short(st.cash.outstanding)}</div><div class="s"><b>${st.cash.outstandingDeals}</b> orders owe money${st.cash.unpaidFulfilment ? ` · <b class="down">${st.cash.unpaidFulfilment} shipping with no payment</b>` : ""}</div></div>
    ${st.margin ? `<div class="kpi"><div class="l">Gross margin</div><div class="n">${st.margin.pct}%</div><div class="s">${short(st.margin.profit)} profit on ${st.margin.deals} costed orders</div></div>` : `<div class="kpi"><div class="l">Order book</div><div class="n">${short(st.cash.invoicedValue)}</div><div class="s">Confirmed orders to deliver</div></div>`}
  </div>
  <div class="panel" id="mytasks" style="margin-bottom:18px"><div style="display:flex;align-items:center;justify-content:space-between"><div><h3>Needs your attention</h3><div class="hint" style="margin-bottom:6px">${myAll.my_overdue} overdue · ${myAll.my_today} due today${myAll.all_overdue > myAll.my_overdue ? ` · team has ${myAll.all_overdue} overdue in total` : ""}</div></div><a class="btn sm" href="#/tasks">All tasks</a></div>
    ${myTasks.length ? myTasks.slice(0, 6).map(t => taskRow(t)).join("") : '<div class="empty">You are all caught up. No tasks are due today or overdue.</div>'}</div>
  ${hasChart ? "" : `<div class="panel" style="margin-bottom:16px">Charts could not load (Chart.js is fetched from the internet). Check your connection and refresh.</div>`}
  <div class="grid2">
    <div class="panel"><h3>Sales &amp; delivery performance</h3><div class="hint">Value of confirmed orders vs. enquiries received and deliveries completed, last 6 months</div><div class="chartbox"><canvas id="c_perf"></canvas></div>
      <div class="legend"><span><i style="background:${NAVY}"></i>Confirmed order value</span><span><i style="background:${GOLD}"></i>New enquiries</span><span><i style="background:#12a06f"></i>Deliveries</span></div></div>
    <div class="panel"><h3>Pipeline by division</h3><div class="hint">Share of deal value</div><div class="chartbox"><canvas id="c_div"></canvas></div>
      <div class="legend">${st.byDivision.map(d => `<span><i style="background:${DIV_COLORS[d.name]}"></i>${d.name} · ${short(d.value)}</span>`).join("")}</div></div>
  </div>
  <div class="grid2e">
    <div class="panel funnel"><h3>Conversion funnel</h3><div class="hint">Deals that reached each stage, from first enquiry to delivered goods</div>
      ${st.funnel.map((f, i) => `<div class="row"><span>${esc(f.name)}</span><div><div class="bar" style="width:${Math.max(2, f.count / total * 100)}%;opacity:${1 - i * 0.06}"></div></div><div class="n"><b>${f.count}</b> · ${Math.round(f.count / total * 100)}%</div></div>`).join("")}</div>
    <div class="panel"><h3>Value by stage</h3><div class="hint">Open pipeline value at each stage</div><div class="chartbox"><canvas id="c_stage"></canvas></div></div>
  </div>
  <div class="grid3">
    <div class="panel"><h3>Cash collected</h3><div class="hint">Payments received per month</div><div class="chartbox sm"><canvas id="c_cash"></canvas></div></div>
    ${st.margin ? `<div class="panel"><h3>Margin by division</h3><div class="hint">Gross margin % on costed orders</div><div class="chartbox sm"><canvas id="c_margin"></canvas></div></div>` : `<div class="panel"><h3>Cash vs. orders</h3><div class="hint">Collected so far</div><div class="chartbox sm"><canvas id="c_coll"></canvas></div></div>`}
    <div class="panel"><h3>Who owes us</h3><div class="hint">Largest unpaid balances on confirmed orders</div>
      ${st.cash.receivables.length ? st.cash.receivables.map(x => `<div class="rank"><a href="#" data-deal="${x.id}" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--navy);font-weight:600">${esc(x.title)}</a><b style="color:var(--red)">${short(x.balance)}</b></div>`).join("") : '<div class="empty">Nothing outstanding</div>'}</div>
  </div>
  <div class="grid3">
    <div class="panel"><h3>Lead sources</h3><div class="hint">Where enquiries come from</div><div class="chartbox sm"><canvas id="c_src"></canvas></div>
      <div class="legend" id="srcleg"></div></div>
    <div class="panel"><h3>How long deals wait</h3><div class="hint">Average days in current stage</div><div class="chartbox sm"><canvas id="c_age"></canvas></div></div>
    <div class="panel"><h3>Top customers</h3><div class="hint">By total deal value</div>
      ${st.topCustomers.length ? st.topCustomers.map(c => `<div class="rank"><span style="width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.name)}</span><div class="bar"><i style="width:${c.v / st.topCustomers[0].v * 100}%"></i></div><b>${short(c.v)}</b></div>`).join("") : '<div class="empty">No data yet</div>'}
      <h3 style="margin-top:20px">Team workload</h3><div class="hint">Open deal value per owner${st.unassigned ? ` · ${st.unassigned} unassigned` : ""}</div>
      ${st.owners.length ? st.owners.map(o => `<div class="rank"><div class="avatar sm">${esc(initials(o.name))}</div><span style="width:90px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(o.name)}</span><div class="bar"><i style="width:${o.value / st.owners[0].value * 100}%"></i></div><b>${o.deals}</b></div>`).join("") : '<div class="empty">No assigned deals</div>'}</div>
  </div>
  <div class="panel"><h3>Recent activity</h3><div class="hint">Latest updates across all deals</div>
    <ul class="feed">${st.recent.length ? st.recent.map(a => `<li><div class="dot ${esc(a.type)}">${ic(a.type)}</div><div class="tx"><a href="#" data-deal="${a.deal_id}" style="font-weight:700;color:var(--navy)">${esc(a.title || "Deal")}</a> · ${esc(a.text || "").slice(0, 110)}<small>${esc(a.user_name || "System")} · ${ago(a.created_at)}</small></div></li>`).join("") : '<li class="empty">Nothing yet</li>'}</ul></div>
  </div>`;
  $$("[data-deal]").forEach(a => a.onclick = e => { e.preventDefault(); openDeal(a.dataset.deal); });
  bindTasks($("#mytasks"), route);
  if (!hasChart) return;

  const cp = $("#c_perf").getContext("2d");
  mk("c_perf", { data: { labels: st.monthly.map(m => new Date(m.month + "-01").toLocaleString("en", { month: "short" })), datasets: [
    { type: "bar", label: "Confirmed order value", data: st.monthly.map(m => m.won), backgroundColor: gradient(cp, "#2a5bb8", NAVY, 280), borderRadius: 8, maxBarThickness: 44, yAxisID: "y", order: 3 },
    { type: "line", label: "New enquiries", data: st.monthly.map(m => m.enquiries), borderColor: GOLD, backgroundColor: GOLD, tension: .4, pointRadius: 4, pointHoverRadius: 6, borderWidth: 3, yAxisID: "y1", order: 1 },
    { type: "line", label: "Deliveries", data: st.monthly.map(m => m.delivered), borderColor: "#12a06f", backgroundColor: "#12a06f", tension: .4, pointRadius: 4, pointHoverRadius: 6, borderWidth: 3, yAxisID: "y1", order: 2 }] },
    options: { maintainAspectRatio: false, interaction: { mode: "index", intersect: false }, scales: { x: { grid: { display: false } }, y: { grid: GRID, border: { display: false }, ticks: { callback: v => short(v) } }, y1: { position: "right", grid: { display: false }, border: { display: false }, beginAtZero: true, ticks: { precision: 0 } } },
      plugins: { tooltip: { callbacks: { label: c => c.dataset.yAxisID === "y" ? ` ${c.dataset.label}: ${money(c.raw)}` : ` ${c.dataset.label}: ${c.raw}` } } } } });

  const donut = (id, labels, data, colors, center) => mk(id, { type: "doughnut", data: { labels, datasets: [{ data, backgroundColor: colors, borderWidth: 3, borderColor: "#fff", hoverOffset: 8 }] },
    options: { maintainAspectRatio: false, cutout: "72%", plugins: { tooltip: { callbacks: { label: c => ` ${c.label}: ${center ? money(c.raw) : c.raw}` } } } },
    plugins: [{ id: "ctr", afterDraw(ch) { const { ctx, chartArea: a } = ch; ctx.save(); ctx.textAlign = "center"; ctx.fillStyle = NAVY; ctx.font = "800 22px Inter"; const tot = data.reduce((x, y) => x + y, 0); ctx.fillText(center ? short(tot) : tot, (a.left + a.right) / 2, (a.top + a.bottom) / 2 + 4); ctx.font = "600 11px Inter"; ctx.fillStyle = "#64708f"; ctx.fillText(center ? "total value" : "enquiries", (a.left + a.right) / 2, (a.top + a.bottom) / 2 + 22); ctx.restore(); } }] });
  donut("c_div", st.byDivision.map(d => d.name), st.byDivision.map(d => d.value), st.byDivision.map(d => DIV_COLORS[d.name]), true);
  const srcCol = [NAVY, GOLD, "#12a06f", "#7c4ddb", "#1d4ed8", "#e07a2f", "#64708f", "#c2410c"];
  donut("c_src", st.bySource.map(s => s.name), st.bySource.map(s => s.v), srcCol, false);
  $("#srcleg").innerHTML = st.bySource.slice(0, 6).map((s, i) => `<span><i style="background:${srcCol[i]}"></i>${esc(s.name)} · ${s.v}</span>`).join("");

  const cs = $("#c_stage").getContext("2d");
  mk("c_stage", { type: "bar", data: { labels: st.byStage.map(s => s.name), datasets: [{ data: st.byStage.map(s => s.value), backgroundColor: st.byStage.map((s, i) => i < 4 ? gradient(cs, "#3c6fd1", NAVY, 280) : i < 8 ? gradient(cs, "#e8c95a", "#c39a22", 280) : "#12a06f"), borderRadius: 8, maxBarThickness: 40 }] },
    options: { indexAxis: "y", maintainAspectRatio: false, scales: { x: { grid: GRID, border: { display: false }, ticks: { callback: v => short(v) } }, y: { grid: { display: false } } },
      plugins: { tooltip: { callbacks: { label: c => ` ${money(c.raw)} · ${st.byStage[c.dataIndex].count} deals` } } } } });
  mk("c_age", { type: "bar", data: { labels: st.byStage.map(s => s.name.replace("Customs & Clearance", "Customs").replace("Quotation Sent", "Quotation").replace("Order Confirmed", "Confirmed")), datasets: [{ data: st.byStage.map(s => s.avgDays), backgroundColor: st.byStage.map(s => s.avgDays > 14 ? "#e0623a" : s.avgDays > 7 ? GOLD : NAVY), borderRadius: 6, maxBarThickness: 22 }] },
    options: { maintainAspectRatio: false, scales: { x: { grid: { display: false }, ticks: { maxRotation: 60, font: { size: 10 } } }, y: { grid: GRID, border: { display: false }, beginAtZero: true } }, plugins: { tooltip: { callbacks: { label: c => ` ${c.raw} days on average` } } } } });

  const cc = $("#c_cash").getContext("2d");
  mk("c_cash", { type: "bar", data: { labels: st.cash.monthly.map(m => new Date(m.month + "-01").toLocaleString("en", { month: "short" })), datasets: [{ data: st.cash.monthly.map(m => m.collected), backgroundColor: gradient(cc, "#e8c95a", "#c39a22", 230), borderRadius: 8, maxBarThickness: 34 }] },
    options: { maintainAspectRatio: false, scales: { x: { grid: { display: false } }, y: { grid: GRID, border: { display: false }, beginAtZero: true, ticks: { callback: v => short(v) } } }, plugins: { tooltip: { callbacks: { label: c => ` ${money(c.raw)} collected` } } } } });
  if (st.margin) mk("c_margin", { type: "bar", data: { labels: st.margin.byDivision.map(d => d.name), datasets: [{ data: st.margin.byDivision.map(d => d.pct), backgroundColor: st.margin.byDivision.map(d => DIV_COLORS[d.name]), borderRadius: 8, maxBarThickness: 40 }] },
    options: { maintainAspectRatio: false, scales: { x: { grid: { display: false } }, y: { grid: GRID, border: { display: false }, beginAtZero: true, ticks: { callback: v => v + "%" } } }, plugins: { tooltip: { callbacks: { label: c => ` ${c.raw}% margin · ${money(st.margin.byDivision[c.dataIndex].profit)} profit` } } } } });
  else mk("c_coll", { type: "doughnut", data: { labels: ["Collected", "Outstanding"], datasets: [{ data: [Math.max(0, st.cash.invoicedValue - st.cash.outstanding), st.cash.outstanding], backgroundColor: ["#12a06f", GOLD], borderWidth: 3, borderColor: "#fff" }] }, options: { maintainAspectRatio: false, cutout: "72%", plugins: { tooltip: { callbacks: { label: c => ` ${c.label}: ${money(c.raw)}` } } } } });
}

// ---------- pipeline ----------
async function viewPipeline() {
  $("#view").innerHTML = `<div class="page" style="padding-bottom:10px">
    <div class="pagehead"><h1>Pipeline</h1><span class="pill" id="pc"></span><span class="pill gold" id="pv"></span><div class="sub">Drag a card to move a customer from enquiry to delivery.</div>${isMgr() ? '<div style="flex:1"></div><button class="btn sm" id="pexp">Export CSV</button><a class="btn sm" href="#/import?type=deals">Import deals</a>' : ""}</div>
    <div class="toolbar">
      <select id="fd"><option value="">All divisions</option>${S.meta.divisions.map(d => `<option ${S.filters.division === d ? "selected" : ""}>${d}</option>`).join("")}</select>
      <select id="fs"><option value="">All sources</option>${S.meta.sources.map(s => `<option ${S.filters.source === s ? "selected" : ""}>${s}</option>`).join("")}</select>
      ${isMgr() ? `<select id="fo"><option value="">All owners</option><option value="none" ${S.filters.owner === "none" ? "selected" : ""}>Unassigned</option>${S.meta.users.map(u => `<option value="${u.id}" ${S.filters.owner == u.id ? "selected" : ""}>${esc(u.name)}</option>`).join("")}</select>` : ""}
      <div class="sp"></div><div class="tsearch">${ic("search")}<input id="fq" placeholder="Search" value="${esc(S.filters.q)}"></div></div></div>
    <div class="pipeWrap"><div class="board" id="board"></div></div>`;
  $("#fd").onchange = e => { S.filters.division = e.target.value; loadBoard(); };
  $("#fs").onchange = e => { S.filters.source = e.target.value; loadBoard(); };
  if ($("#fo")) $("#fo").onchange = e => { S.filters.owner = e.target.value; loadBoard(); };
  let t; $("#fq").oninput = e => { clearTimeout(t); t = setTimeout(() => { S.filters.q = e.target.value; loadBoard(); }, 250); };
  on("#pexp", exportDealsModal);
  await loadBoard();
}
async function loadBoard() {
  const f = S.filters, qs = new URLSearchParams({ q: f.q, division: f.division, owner: f.owner, source: f.source || "" });
  let deals = await api("/deals?" + qs);
  deals = deals.filter(d => d.stage !== "delivered" || (Date.now() - toDate(d.delivered_at || d.stage_changed_at)) < 30 * 864e5);
  S.deals = deals;
  const open = deals.filter(d => d.stage !== "delivered");
  $("#pc").textContent = open.length + " open"; $("#pv").textContent = short(open.reduce((a, d) => a + d.value, 0));
  $("#board").innerHTML = S.meta.stages.map((s, i) => {
    const ds = deals.filter(d => d.stage === s.id), tot = ds.reduce((a, d) => a + d.value, 0);
    return `<section class="col" data-stage="${s.id}"><div class="accent" style="background:${i < 4 ? NAVY : s.id === "delivered" ? "#12a06f" : GOLD}"></div>
      <div class="colhead"><h3>${esc(s.name)} <span class="pill">${ds.length}</span></h3><button class="add" data-add="${s.id}" title="Add deal">${ic("plus")}</button></div>
      <div class="colhead"><div class="tot">${money(tot)}${s.id === "delivered" ? " · last 30 days" : ""}</div></div>
      <div class="cards">${ds.map(card).join("") || '<div class="empty">No deals</div>'}</div></section>`;
  }).join("");
  $$(".kc").forEach(el => {
    el.onclick = () => openDeal(el.dataset.id);
    el.ondragstart = e => { e.dataTransfer.setData("text/plain", el.dataset.id); el.classList.add("drag"); };
    el.ondragend = () => el.classList.remove("drag");
  });
  $$(".col").forEach(col => {
    col.ondragover = e => { e.preventDefault(); col.classList.add("over"); };
    col.ondragleave = () => col.classList.remove("over");
    col.ondrop = async e => {
      e.preventDefault(); col.classList.remove("over");
      const id = e.dataTransfer.getData("text/plain"), d = S.deals.find(x => x.id == id);
      if (!d || d.stage === col.dataset.stage) return;
      if (!guardStage(d.value, d.paid, d.deposit_pct, col.dataset.stage, d.stage)) return;
      try { await api("/deals/" + id, { method: "PATCH", body: { stage: col.dataset.stage } }); toast(`Moved to ${stageOf(col.dataset.stage).name}`); loadBoard(); } catch (er) { toast(er.message); }
    };
  });
  $$("[data-add]").forEach(b => b.onclick = () => dealModal({ stage: b.dataset.add }));
}
function card(d) {
  const [cls, label] = chip(d);
  const when = d.stage === "delivered" ? "Delivered " + fdate((d.delivered_at || "").slice(0, 10)) : stageIdx(d.stage) >= 4 ? (d.eta ? "ETA " + fdate(d.eta) : "ETA not set") : (d.expected_close ? "Closes in " + mon(d.expected_close) : "No close date");
  return `<div class="kc" draggable="true" data-id="${d.id}">
    <div class="t">${esc(d.title)}</div>
    <div class="v"><span>${money(d.value)}</span><span class="cu">${esc(d.customer_company || d.customer_name)}</span></div>
    <div class="meta"><span>${esc(when)}</span><span class="tag div-${esc(d.division)}">${esc(d.division)}</span>${d.category ? `<span class="tag">${esc(d.category)}</span>` : ""}${(() => { const ps = stageIdx(d.stage) >= 4 && payState(d.value, d.paid); return ps ? `<span class="chip ${ps[0]}">${ps[1]}</span>` : ""; })()}</div>
    <div class="foot"><span class="chip ${cls}">${esc(label)}</span>${d.owner_name ? `<div class="avatar sm" title="${esc(d.owner_name)}">${esc(initials(d.owner_name))}</div>` : `<span class="tag" style="background:#fdebd2;color:#b45309">Unassigned</span>`}</div></div>`;
}

// ---------- deal drawer ----------
async function openDeal(id) {
  const r = await api("/deals/" + id); const { deal: d, activities, trend, score } = r;
  const si = stageIdx(d.stage), ov = $("#overlay");
  const col = score >= 70 ? "#12805c" : score >= 40 ? "#d98a12" : "#b42318";
  const lbl = d.status === "lost" ? "Lost" : score >= 70 ? "Likely to close" : score >= 40 ? "Needs attention" : "At risk";
  ov.innerHTML = `<div class="scrim" id="sc"></div><aside class="drawer">
    <div class="dhead"><div style="flex:1"><div class="id">RV-${String(d.id).padStart(4, "0")} · ${esc(d.division)}${d.category ? " · " + esc(d.category) : ""} · created ${ago(d.created_at)}</div><h2>${esc(d.title)}</h2></div><button class="x" id="dx">${ic("x")}</button></div>
    <div class="dbody">
      ${d.status === "lost" ? `<div class="panel" style="margin-bottom:14px;border-color:#f5c2bd;background:#fff5f4"><b style="color:var(--red)">Lost</b> — ${esc(d.lost_reason)}</div>` : ""}
      <div class="stepper">${S.meta.stages.map((s, i) => `<div class="step ${i < si ? "done" : i === si ? "cur" : ""}" data-stage="${s.id}" title="Move to ${esc(s.name)}"><i></i>${esc(s.name)}</div>`).join("")}</div>
      <div class="panel insight"><div class="ring" style="--p:${score};--c:${col}"><b>${score}</b></div>
        <div><div style="display:flex;gap:10px;align-items:center;margin-bottom:6px"><span class="chip ${score >= 70 ? "good" : score >= 40 ? "warn" : "bad"}">${lbl}</span><span style="color:var(--muted);font-size:.8rem">Deal score · ${daysIn(d) < 1 ? "moved today" : Math.floor(daysIn(d)) + " days in " + esc(stageOf(d.stage).name)}</span></div>
          <div style="height:70px"><canvas id="c_trend"></canvas></div><div style="font-size:.72rem;color:var(--muted)">Activity in the last 30 days</div></div></div>
      <div class="panel" style="margin-bottom:16px"><h3 style="margin-bottom:12px">Order details</h3><div class="kv">
        <div><label>Value (USD)</label><input type="number" min="0" step="any" id="f_value" value="${d.value}" ${d.live_quotes > 0 ? 'disabled title="Value follows the quotation"' : ""}></div>
        <div><label>Quantity</label><input type="number" min="1" id="f_quantity" value="${d.quantity}"></div>
        <div><label>Owner</label><select id="f_owner_id"><option value="">Unassigned</option>${S.meta.users.map(u => `<option value="${u.id}" ${d.owner_id === u.id ? "selected" : ""}>${esc(u.name)}</option>`).join("")}</select></div>
        <div><label>Expected close</label><input type="date" id="f_expected_close" value="${d.expected_close || ""}"></div>
        <div><label>Source</label><input value="${esc(d.source || "—")}" disabled></div>
        <div class="full"><label>Requirements</label><textarea id="f_details">${esc(d.details)}</textarea></div></div>
        <div style="margin-top:12px;display:flex;justify-content:flex-end"><button class="btn primary sm" id="save">Save changes</button></div></div>
      <div class="panel" style="margin-bottom:16px"><h3 style="margin-bottom:12px">Customer</h3><div class="cust"><div class="avatar gold">${esc(initials(d.customer_name))}</div>
        <div class="info"><b>${esc(d.customer_name)}</b>${d.customer_company ? " · " + esc(d.customer_company) : ""}<br>${d.customer_email ? `<a href="mailto:${esc(d.customer_email)}" style="color:var(--blue)">${esc(d.customer_email)}</a>` : ""}${d.customer_phone ? " · " + esc(d.customer_phone) : ""}${d.customer_country ? " · " + esc(d.customer_country) : ""}</div>
        <div style="margin-left:auto"><button class="btn sm" id="opencust">View profile</button></div></div></div>
      ${itemsPanel(r)}${quotesPanel(r)}${orderPanel(r)}${paymentsPanel(r, d)}${r.margin ? marginPanel(r) : ""}${shipmentPanel(r)}${documentsPanel(r)}
      <div class="panel" style="margin-bottom:16px" id="dtasks"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><h3>Tasks &amp; follow-ups</h3><span class="pill">${r.tasks.filter(t => !t.done_at).length} open</span></div>
        ${r.tasks.length ? r.tasks.map(t => taskRow(t, false)).join("") : '<div class="empty" style="padding:10px">No tasks yet. Add the next step below.</div>'}
        <form class="taskadd" id="tadd"><input id="tt" placeholder="Next step, e.g. Call customer about quotation" required><input type="date" id="td" value="${(() => { const x = new Date(Date.now() + 864e5); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; })()}">
          <select id="ta">${S.meta.users.map(u => `<option value="${u.id}" ${u.id === (d.owner_id || S.user.id) ? "selected" : ""}>${esc(u.name)}</option>`).join("")}</select><button class="btn primary sm">Add</button></form></div>
      <div class="panel"><h3 style="margin-bottom:10px">Log activity</h3>
        <div class="tabs" id="atabs">${["note", "call", "email", "meeting"].map((t, i) => `<button data-t="${t}" class="${i ? "" : "on"}">${t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</div>
        <textarea id="atext" placeholder="What happened? Next steps?"></textarea>
        <div style="text-align:right;margin-top:8px"><button class="btn primary sm" id="aadd">Add to timeline</button></div>
        <ul class="tl">${activities.map(a => `<li><div class="dot ${esc(a.type)}">${ic(a.type)}</div><div class="body"><small>${esc(a.user_name || "System")} · ${ago(a.created_at)}</small>${esc(a.text)}</div></li>`).join("")}</ul></div>
    </div>
    <div class="dfoot"><div>${d.status === "lost" ? `<button class="btn sm" id="reopen">Reopen deal</button>` : `<button class="btn sm danger" id="lose">Mark as lost</button>`}</div>
      <div style="display:flex;gap:8px">${si < S.meta.stages.length - 1 && d.status !== "lost" ? `<button class="btn gold sm" id="next">Advance to ${esc(S.meta.stages[si + 1].name)} →</button>` : ""}</div></div></aside>`;
  const close = () => { ov.innerHTML = ""; if (location.hash.includes("pipeline")) loadBoard(); else if (location.hash.includes("dashboard") || !location.hash) route(); };
  $("#sc").onclick = close; $("#dx").onclick = close;
  const patch = async body => { await api("/deals/" + id, { method: "PATCH", body }); };
  const ps = r.paySummary, guard = ns => guardStage(d.value, ps.paid, ps.deposit_pct, ns, d.stage) && guardDocs(r.checklist, ns, d.stage);
  $$(".step").forEach(s => s.onclick = async () => { if (s.dataset.stage !== d.stage && guard(s.dataset.stage)) { await patch({ stage: s.dataset.stage }); toast("Stage updated"); openDeal(id); } });
  if ($("#next")) $("#next").onclick = async () => { const ns = S.meta.stages[si + 1].id; if (!guard(ns)) return; await patch({ stage: ns }); toast("Moved to " + S.meta.stages[si + 1].name); openDeal(id); };
  bindFinance(r, id); bindOrderPanel(r, id);
  bindLogistics(r, id);
  $("#save").onclick = async () => {
    try { await patch({ value: $("#f_value").value, quantity: $("#f_quantity").value, owner_id: $("#f_owner_id").value || null, expected_close: $("#f_expected_close").value, details: $("#f_details").value }); toast("Saved"); openDeal(id); } catch (e) { toast(e.message); }
  };
  let at = "note"; $$("#atabs button").forEach(b => b.onclick = () => { at = b.dataset.t; $$("#atabs button").forEach(x => x.classList.toggle("on", x === b)); });
  $("#aadd").onclick = async () => { try { await api(`/deals/${id}/activities`, { method: "POST", body: { type: at, text: $("#atext").value } }); openDeal(id); } catch (e) { toast(e.message); } };
  if ($("#lose")) $("#lose").onclick = () => { const why = prompt("Why was this deal lost? (e.g. price, competitor, no response)"); if (why !== null) patch({ status: "lost", lost_reason: why }).then(() => { toast("Marked as lost"); openDeal(id); }); };
  if ($("#reopen")) $("#reopen").onclick = async () => { await patch({ status: "open" }); openDeal(id); };
  $("#opencust").onclick = () => openCustomer(d.customer_id);
  bindTasks($("#dtasks"), () => openDeal(id));
  $("#tadd").onsubmit = async e => { e.preventDefault(); try { await api("/tasks", { method: "POST", body: { title: $("#tt").value, due_date: $("#td").value, assignee_id: $("#ta").value, deal_id: id } }); refreshBell(); openDeal(id); } catch (er) { toast(er.message); } };
  if (typeof Chart !== "undefined") {
    setupChartDefaults(); const c = $("#c_trend").getContext("2d");
    new Chart($("#c_trend"), { type: "line", data: { labels: trend.map(t => t.d.slice(5)), datasets: [{ data: trend.map(t => t.c), borderColor: NAVY, backgroundColor: gradient(c, "rgba(11,45,107,.28)", "rgba(11,45,107,0)", 70), fill: true, tension: .4, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2.5 }] },
      options: { maintainAspectRatio: false, scales: { x: { display: false }, y: { display: false, beginAtZero: true } }, plugins: { tooltip: { callbacks: { title: c => c[0].label, label: c => ` ${c.raw} activities` } } } } });
  }
}

// ---------- quotations, payments, costs & margin ----------
const mclose = () => { $("#modal").innerHTML = ""; };
function mopen(html, wide) { $("#modal").innerHTML = `<div class="modal"><div class="scrim"></div><div class="m ${wide ? "wide" : ""}">${html}</div></div>`; $("#modal .scrim").onclick = mclose; }
const on = (sel, fn, root = document) => { const el = $(sel, root); if (el) el.onclick = fn; };
const QCHIP = { draft: ["neutral", "Draft"], sent: ["info", "Sent"], accepted: ["good", "Accepted"], rejected: ["bad", "Rejected"], superseded: ["neutral", "Replaced"] };

function itemsPanel(r) {
  if (!r.items || !r.items.length) return "";
  const chipFor = a => a === "In stock" ? "good" : a === "On order" ? "warn" : a === "Product removed" ? "bad" : "info", total = r.items.reduce((a, i) => a + i.qty * (i.price_now ?? i.list_price), 0);
  return `<div class="panel" style="margin-bottom:16px;overflow:auto" id="ipanel"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;flex-wrap:wrap"><h3>Items requested</h3><button class="btn sm gold" id="qfrom">Create quote from items</button></div>
    <table class="tbl" style="min-width:520px"><thead><tr><th>Product</th><th style="text-align:right">Qty</th><th style="text-align:right">Price now</th><th>Availability</th></tr></thead><tbody>
    ${r.items.map(i => `<tr><td><b>${esc(i.name)}</b><div class="sub">${esc(i.sku)}${i.slug ? ` · <a href="/product/${esc(i.slug)}" target="_blank" style="color:var(--blue)">website</a>` : ""}${i.product_id ? ` · <a href="#" data-prod="${i.product_id}" style="color:var(--blue)">open product</a>` : ""}</div></td><td style="text-align:right">${i.qty}</td><td style="text-align:right">${money2(i.price_now ?? i.list_price)}${i.price_now !== null && Math.abs(i.price_now - i.list_price) > 0.004 ? `<div class="sub">was ${money2(i.list_price)}</div>` : ""}</td><td><span class="chip ${chipFor(i.availability)}">${esc(i.availability)}</span>${i.free !== null ? `<div class="sub">${i.free} free</div>` : ""}</td></tr>`).join("")}</tbody></table>
    <div class="sub" style="text-align:right;margin-top:6px">At today's list prices: <b>${money2(total)}</b></div></div>`;
}
function quotesPanel(r) {
  return `<div class="panel" style="margin-bottom:16px" id="qpanel"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><h3>Quotations</h3><button class="btn sm primary" id="qnew">${ic("plus")} New quotation</button></div>
  ${r.quotes.length ? r.quotes.map(x => { const [c, l] = QCHIP[x.status] || QCHIP.draft, st = x.status;
    return `<div class="qrow" data-q="${x.id}" data-tok="${x.token}"><div class="qmain"><b>${x.number}</b> <span class="chip ${c}">${l}</span>${x.viewed_at && st === "sent" ? ' <span class="tag">Viewed by customer</span>' : ""}<div class="sub">${money2(x.total)}${x.valid_until ? " · valid until " + fdate(x.valid_until) : ""}${x.deposit_pct ? " · " + x.deposit_pct + "% deposit" : ""}</div></div>
      <div class="qbtns">${st === "draft" ? `<button class="btn sm" data-a="edit">Edit</button><button class="btn sm primary" data-a="send">Send</button>` : ""}
        <button class="btn sm" data-a="view">View / print</button><button class="btn sm" data-a="copy">Copy link</button>
        ${st === "sent" ? `<button class="btn sm" data-a="send">Resend</button><button class="btn sm gold" data-a="accept">Mark accepted</button><button class="btn sm danger" data-a="reject">Rejected</button>` : ""}
        ${st === "draft" ? `<button class="btn sm gold" data-a="accept" title="Customer agreed verbally or by PO">Accepted</button>` : ""}
        ${st === "accepted" && canFinWrite() && !(r.invoices || []).some(v => v.quote_id == x.id) ? '<button class="btn sm gold" data-a="inv">Create invoice</button>' : ""}<button class="btn sm" data-a="dup">${st === "draft" ? "Duplicate" : "Revise"}</button>${st === "draft" ? `<button class="btn sm danger" data-a="del">Delete</button>` : ""}</div></div>`; }).join("") : '<div class="empty" style="padding:12px">No quotation yet. Create one with line items, then send it to the customer.</div>'}</div>`;
}
function paymentsPanel(r, d) {
  const s = r.paySummary, pct = s.total > 0 ? Math.min(100, s.paid / s.total * 100) : 0, ps = payState(s.total, s.paid) || ["neutral", "No amount yet"];
  const depOk = s.deposit_pct ? s.paid >= s.deposit_due - 0.005 : null;
  return `<div class="panel" style="margin-bottom:16px" id="ppanel"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><h3>Payments</h3><button class="btn sm primary" id="pnew">${ic("plus")} Record payment</button></div>
  <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px"><span class="chip ${ps[0]}">${ps[1]}</span><span style="color:var(--muted);font-size:.85rem">${money2(s.paid)} of ${money2(s.total)}${s.balance > 0 && s.total > 0 ? ` · balance <b style="color:var(--text)">${money2(s.balance)}</b>` : ""}</span></div>
  <div class="pbar"><i style="width:${pct}%"></i>${s.deposit_pct ? `<u style="left:${s.deposit_pct}%" title="${s.deposit_pct}% deposit"></u>` : ""}</div>
  ${s.deposit_pct ? `<div style="font-size:.8rem;color:var(--muted);margin:6px 0 4px">Deposit required: ${money2(s.deposit_due)} (${s.deposit_pct}%) · ${depOk ? '<b style="color:var(--green)">received</b>' : '<b style="color:var(--amber)">not yet received</b>'}</div>` : ""}
  ${(r.invoices || []).length ? `<div style="margin-top:10px">${r.invoices.map(v => `<a href="#" class="invlink" data-inv="${v.id}"><b>INV-${String(v.id).padStart(4, "0")}</b> <span class="chip ${v.status === "paid" ? "good" : v.status === "draft" ? "neutral" : "info"}">${v.status.replace("_", " ")}</span> ${money2(v.total_c / 100)}${v.balance_c > 0 && v.status !== "draft" ? ` · balance ${money2(v.balance_c / 100)}` : ""}</a>`).join("")}</div>` : ""}
  ${r.payments.length ? `<table class="tbl" style="margin-top:8px"><tbody>${r.payments.map(p => `<tr><td>${fdate(p.paid_on)}</td><td>${esc(p.method || "")}${p.reference ? `<div class="sub">${esc(p.reference)}</div>` : ""}</td><td class="r" style="text-align:right;font-weight:700;color:${p.kind === "refund" ? "var(--red)" : "var(--green)"}">${p.kind === "refund" ? "−" : "+"}${money2(p.amount)}</td><td style="width:34px">${S.user.role === "admin" ? `<button class="x" data-pdel="${p.id}" title="Delete">${ic("trash")}</button>` : ""}</td></tr>`).join("")}</tbody></table>` : '<div class="empty" style="padding:10px">No payments recorded.</div>'}</div>`;
}
function marginPanel(r) {
  const m = r.margin, good = m.margin_pct != null && m.margin_pct >= 15;
  return `<div class="panel" style="margin-bottom:16px" id="mpanel"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><h3>Costs &amp; margin <span class="tag" style="vertical-align:middle">Admin only</span></h3><button class="btn sm primary" id="cnew">${ic("plus")} Add cost</button></div>
  <div class="mgrid"><div><label>Revenue</label><b>${money2(m.revenue)}</b></div><div><label>Costs ${m.basis === "estimate" ? '<span class="tag">estimate</span>' : ""}</label><b>${m.basis === "none" ? "—" : money2(m.cost)}</b></div>
   <div><label>Profit</label><b style="color:${m.profit >= 0 ? "var(--green)" : "var(--red)"}">${m.basis === "none" ? "—" : money2(m.profit)}</b></div><div><label>Margin</label><b style="color:${good ? "var(--green)" : "var(--amber)"}">${m.margin_pct == null ? "—" : m.margin_pct + "%"}</b></div></div>
  ${m.basis === "estimate" ? '<div class="hint" style="margin:8px 0 0">Estimated from the unit costs on the quotation. Add real costs below as invoices arrive.</div>' : ""}
  ${r.costs.length ? `<table class="tbl" style="margin-top:8px"><tbody>${r.costs.map(c => `<tr><td>${fdate(c.incurred_on)}</td><td>${esc(c.category)}${c.description ? `<div class="sub">${esc(c.description)}</div>` : ""}</td><td style="text-align:right;font-weight:700">${money2(c.amount)}</td><td style="width:34px"><button class="x" data-cdel="${c.id}" title="Delete">${ic("trash")}</button></td></tr>`).join("")}</tbody></table>` : ""}</div>`;
}

function bindFinance(r, id) {
  const reload = () => openDeal(id), d = r.deal;
  on("#qnew", () => quoteModal(id, null, r));
  on("#qfrom", async () => {
    if (r.quotes.length && !confirm("This deal already has a quotation. Create another draft from the requested items?")) return;
    try { const x = await api(`/deals/${id}/quotes/from-items`, { method: "POST", body: {} }); toast("Draft quotation created"); await openDeal(id); quoteModal(id, x.id, await api("/deals/" + id)); } catch (e) { toast(e.message); }
  });
  $$("#ipanel [data-prod]").forEach(a => a.onclick = e => { e.preventDefault(); productDrawer(a.dataset.prod); });
  $$("#qpanel .qrow").forEach(row => {
    const qid = row.dataset.q, tok = row.dataset.tok, link = `${location.origin}/q/${tok}`;
    $$("[data-a]", row).forEach(b => b.onclick = async () => {
      const a = b.dataset.a;
      try {
        if (a === "edit") return quoteModal(id, qid, r);
        if (a === "view") return window.open(link, "_blank");
        if (a === "copy") { await navigator.clipboard.writeText(link).catch(() => prompt("Copy this link:", link)); return toast("Link copied"); }
        if (a === "inv") { await finMeta(); const x = await api("/finance/invoices", { method: "POST", body: { quote_id: Number(qid) } }); toast("Draft invoice created"); return invoiceDrawer(x.id); }
        if (a === "dup") { const x = await api(`/quotes/${qid}/duplicate`, { method: "POST" }); toast("Draft copy created"); return quoteModal(id, x.id, r); }
        if (a === "del") { if (!confirm("Delete this draft quotation?")) return; await api("/quotes/" + qid, { method: "DELETE" }); return reload(); }
        if (a === "accept") { if (!confirm("Mark this quotation as accepted by the customer?\n\nThe deal moves to Order Confirmed and the value is locked to this quotation.")) return; await api(`/quotes/${qid}/status`, { method: "POST", body: { status: "accepted" } }); toast("Quotation accepted"); return reload(); }
        if (a === "reject") { if (!confirm("Mark this quotation as rejected?")) return; await api(`/quotes/${qid}/status`, { method: "POST", body: { status: "rejected" } }); return reload(); }
        if (a === "send") {
          let method = "email";
          if (!d.customer_email) { if (!confirm(`${d.customer_name} has no email address on file.\n\nMark as sent and copy the link so you can share it by WhatsApp or SMS?`)) return; method = "manual"; }
          else if (!confirm(`Email this quotation to ${d.customer_name} <${d.customer_email}>?`)) return;
          const res = await api(`/quotes/${qid}/send`, { method: "POST", body: { method } });
          if (method === "manual") await navigator.clipboard.writeText(res.link).catch(() => {});
          toast(method === "manual" ? "Marked as sent. Link copied." : "Quotation emailed"); return reload();
        }
      } catch (e) { toast(e.message); }
    });
  });
  on("#pnew", () => payModal(id, r));
  $$("[data-inv]").forEach(a => a.onclick = e => { e.preventDefault(); openInvoice(a.dataset.inv); });
  $$("[data-pdel]").forEach(b => b.onclick = async () => { if (confirm("Delete this payment record?")) { await api("/payments/" + b.dataset.pdel, { method: "DELETE" }); reload(); } });
  on("#cnew", () => costModal(id, r));
  $$("[data-cdel]").forEach(b => b.onclick = async () => { if (confirm("Delete this cost?")) { await api("/costs/" + b.dataset.cdel, { method: "DELETE" }); reload(); } });
}

function payModal(dealId, r) {
  const s = r.paySummary, suggest = s.deposit_pct && s.paid < s.deposit_due ? s.deposit_due - s.paid : s.balance;
  mopen(`<h2>Record payment</h2><form id="pf"><div class="row2"><label class="field"><span>Amount (USD) *</span><input name="amount" type="number" min="0.01" step="0.01" required value="${suggest > 0 ? suggest.toFixed(2) : ""}"></label>
    <label class="field"><span>Type</span><select name="kind"><option value="payment">Payment received</option><option value="refund">Refund to customer</option></select></label></div>
    <div class="row2"><label class="field"><span>Method</span><select name="method">${r.payMethods.map(x => `<option>${x}</option>`).join("")}</select></label><label class="field"><span>Date received</span><input name="paid_on" type="date" value="${todayStr()}"></label></div>
    <label class="field"><span>Reference (bank ref, MoMo ID, cheque no.)</span><input name="reference"></label><label class="field"><span>Note</span><input name="note"></label>
    <div class="err" id="pe"></div><div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="px">Cancel</button><button class="btn primary">Save payment</button></div></form>`);
  on("#px", mclose);
  $("#pf").onsubmit = async e => { e.preventDefault(); try { await api(`/deals/${dealId}/payments`, { method: "POST", body: Object.fromEntries(new FormData(e.target)) }); mclose(); toast("Payment recorded"); openDeal(dealId); } catch (er) { $("#pe").textContent = er.message; } };
}
function costModal(dealId, r) {
  mopen(`<h2>Add cost</h2><form id="cf"><label class="field"><span>Category</span><select name="category">${r.costCats.map(x => `<option>${x}</option>`).join("")}</select></label>
    <div class="row2"><label class="field"><span>Amount (USD) *</span><input name="amount" type="number" min="0.01" step="0.01" required></label><label class="field"><span>Date</span><input name="incurred_on" type="date" value="${todayStr()}"></label></div>
    <label class="field"><span>Description</span><input name="description" placeholder="e.g. Supplier invoice #123"></label><div class="err" id="ce"></div>
    <div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="cx">Cancel</button><button class="btn primary">Save cost</button></div></form>`);
  on("#cx", mclose);
  $("#cf").onsubmit = async e => { e.preventDefault(); try { await api(`/deals/${dealId}/costs`, { method: "POST", body: Object.fromEntries(new FormData(e.target)) }); mclose(); toast("Cost added"); openDeal(dealId); } catch (er) { $("#ce").textContent = er.message; } };
}

const DEFAULT_TERMS = "Prices are in USD and valid until the date shown. A deposit is required to confirm the order and the balance is due before delivery. Delivery times depend on supplier availability and shipping schedules.";
async function quoteModal(dealId, quoteId, r) {
  const admin = !!r.margin, dl = r.deal, q = quoteId ? await api("/quotes/" + quoteId) : null;
  const items = q ? q.items.map(i => ({ ...i })) : [{ description: `${dl.category || dl.division}${dl.customer_company ? " for " + dl.customer_company : ""}`, qty: dl.quantity || 1, unit_price: 0, unit_cost: 0 }];
  const vu = q ? q.valid_until : new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
  const row = (i, n) => `<tr data-i="${n}" data-pid="${i.product_id || ""}"><td><input class="qd" value="${esc(i.description)}" placeholder="Item description"></td><td><input class="qq" type="number" min="0.01" step="any" value="${i.qty}"></td><td><input class="qp" type="number" min="0" step="any" value="${i.unit_price}"></td>${admin ? `<td><input class="qc" type="number" min="0" step="any" value="${i.unit_cost || 0}"></td>` : ""}<td class="qa" style="text-align:right;font-weight:600;white-space:nowrap"></td><td><button type="button" class="x" data-rm>${ic("x")}</button></td></tr>`;
  mopen(`<h2>${q ? "Edit " + q.number : "New quotation"} <span style="font-weight:500;color:var(--muted);font-size:.85rem">· ${esc(dl.title)}</span></h2><form id="qf">
    <div style="overflow-x:auto"><table class="tbl qt" style="min-width:560px"><thead><tr><th>Description</th><th style="width:80px">Qty</th><th style="width:120px">Unit price</th>${admin ? '<th style="width:110px" title="Internal: not shown to the customer">Unit cost</th>' : ""}<th style="width:110px;text-align:right">Amount</th><th style="width:34px"></th></tr></thead><tbody id="qrows">${items.map(row).join("")}</tbody></table></div>
    <button type="button" class="btn sm" id="qadd" style="margin:8px 0 16px">${ic("plus")} Add line</button>
    <div class="qgrid"><div><div class="row2"><label class="field"><span>Discount ($)</span><input id="q_discount" type="number" min="0" step="any" value="${q ? q.discount : 0}"></label><label class="field"><span>Shipping / handling ($)</span><input id="q_shipping" type="number" min="0" step="any" value="${q ? q.shipping : 0}"></label></div>
      <div class="row2"><label class="field"><span>Tax (%)</span><input id="q_tax" type="number" min="0" step="any" value="${q ? q.tax_pct : 0}"></label><label class="field"><span>Deposit to confirm (%)</span><input id="q_dep" type="number" min="0" max="100" step="any" value="${q ? q.deposit_pct : 50}"></label></div>
      <label class="field"><span>Valid until</span><input id="q_valid" type="date" value="${vu || ""}"></label></div>
      <div class="qtot" id="qtot"></div></div>
    <label class="field"><span>Notes for the customer</span><textarea id="q_notes" style="min-height:60px">${esc(q ? q.notes : "")}</textarea></label>
    <label class="field"><span>Terms &amp; conditions</span><textarea id="q_terms" style="min-height:70px">${esc(q ? q.terms : DEFAULT_TERMS)}</textarea></label>
    <div class="err" id="qe"></div><div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="qx">Cancel</button><button class="btn primary">${q ? "Save changes" : "Save draft"}</button></div></form>`, true);
  const rows = () => $$("#qrows tr");
  const read = () => rows().map(tr => ({ product_id: tr.dataset.pid || null, description: $(".qd", tr).value, qty: Number($(".qq", tr).value) || 0, unit_price: Number($(".qp", tr).value) || 0, unit_cost: admin ? Number($(".qc", tr).value) || 0 : 0 }));
  const recalc = () => {
    const its = read(); let sub = 0, cost = 0;
    rows().forEach((tr, n) => { const a = its[n].qty * its[n].unit_price; sub += a; cost += its[n].qty * its[n].unit_cost; $(".qa", tr).textContent = money2(a); });
    const disc = Math.min(Number($("#q_discount").value) || 0, sub), tax = (sub - disc) * (Number($("#q_tax").value) || 0) / 100, ship = Number($("#q_shipping").value) || 0, total = sub - disc + tax + ship, dep = total * (Number($("#q_dep").value) || 0) / 100;
    $("#qtot").innerHTML = `<div><span>Subtotal</span><span>${money2(sub)}</span></div>${disc ? `<div><span>Discount</span><span>−${money2(disc)}</span></div>` : ""}${ship ? `<div><span>Shipping</span><span>${money2(ship)}</span></div>` : ""}${tax ? `<div><span>Tax</span><span>${money2(tax)}</span></div>` : ""}<div class="g"><span>Total</span><span>${money2(total)}</span></div><div class="sm"><span>Deposit due</span><span>${money2(dep)}</span></div>${admin && cost > 0 ? `<div class="sm" style="color:var(--green)"><span>Est. profit (${total > 0 ? Math.round((total - cost) / total * 100) : 0}%)</span><span>${money2(total - cost)}</span></div>` : ""}`;
  };
  const bindRows = () => { $$("#qrows input").forEach(i => i.oninput = recalc); $$("[data-rm]").forEach(b => b.onclick = () => { if (rows().length > 1) { b.closest("tr").remove(); recalc(); } }); };
  on("#qadd", () => { $("#qrows").insertAdjacentHTML("beforeend", row({ description: "", qty: 1, unit_price: 0, unit_cost: 0 }, rows().length)); bindRows(); recalc(); $$("#qrows .qd").pop().focus(); });
  ["q_discount", "q_shipping", "q_tax", "q_dep"].forEach(k => $("#" + k).oninput = recalc); bindRows(); recalc(); on("#qx", mclose);
  $("#qf").onsubmit = async e => {
    e.preventDefault();
    const body = { items: read().filter(i => i.description.trim()), discount: $("#q_discount").value, shipping: $("#q_shipping").value, tax_pct: $("#q_tax").value, deposit_pct: $("#q_dep").value, valid_until: $("#q_valid").value, notes: $("#q_notes").value, terms: $("#q_terms").value };
    try { await api(q ? "/quotes/" + quoteId : `/deals/${dealId}/quotes`, { method: q ? "PUT" : "POST", body }); mclose(); toast("Quotation saved"); openDeal(dealId); } catch (er) { $("#qe").textContent = er.message; }
  };
}

// ---------- shipment tracking & documents ----------
const SHIP_MODES = ["Sea freight", "Air freight", "Road", "Courier"];
const MILESTONES = ["supplier_ordered", "goods_ready", "shipped", "port_dest", "customs_started", "customs_cleared", "out_for_delivery", "delivered"];
const fsize = n => n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
const isImg = n => /\.(jpe?g|png|webp)$/i.test(n);
const lateDays = eta => Math.max(0, -dayDiff(eta));

function guardDocs(checklist, newStage, curStage) {
  const ni = stageIdx(newStage), ci = stageIdx(curStage);
  if (ni <= ci) return true;
  const missing = checklist.filter(c => !c.done && !c.skipped && stageIdx(c.gate) > ci && stageIdx(c.gate) <= ni);
  if (!missing.length) return true;
  return confirm(`These documents are usually needed by "${stageOf(newStage).name}" and are not uploaded yet:\n\n• ${missing.slice(0, 6).map(m => m.label).join("\n• ")}${missing.length > 6 ? "\n• …" : ""}\n\nMove forward anyway?`);
}

function shipmentPanel(r) {
  const d = r.deal, active = stageIdx(d.stage) >= stageIdx("confirmed") || r.events.length;
  if (!active) return `<div class="panel" style="margin-bottom:16px"><h3 style="margin-bottom:6px">Shipment tracking</h3><div class="empty" style="padding:10px">Tracking starts once the order is confirmed.</div></div>`;
  const have = new Set(r.events.map(e => e.type));
  const late = d.eta && d.stage !== "delivered" && dayDiff(d.eta) < 0;
  return `<div class="panel" style="margin-bottom:16px" id="spanel"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px;flex-wrap:wrap"><h3>Shipment tracking ${late ? `<span class="chip bad">ETA passed ${lateDays(d.eta)}d ago</span>` : ""}</h3>
    <div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn sm" id="tcopy">Copy tracking link</button><button class="btn sm" id="tmail">Email link</button><button class="btn sm primary" id="evnew">${ic("plus")} Add update</button></div></div>
  <div class="ms">${MILESTONES.map(k => { const e = r.eventTypes.find(x => x.key === k); return `<span class="msi ${have.has(k) ? "on" : ""}">${have.has(k) ? ic("task") : ""}${esc(e.label)}</span>`; }).join("")}</div>
  <div class="kv" style="margin-top:14px"><div><label>Mode</label><select id="s_mode"><option value="">—</option>${SHIP_MODES.map(x => `<option ${d.ship_mode === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
    <div><label>Carrier / shipping line</label><input id="s_carrier" value="${esc(d.carrier)}"></div>
    <div><label>Tracking / container / BL no.</label><input id="s_ref" value="${esc(d.shipment_ref)}"></div><div><label>Vessel / flight</label><input id="s_vessel" value="${esc(d.ship_vessel)}"></div>
    <div><label>Origin</label><input id="s_origin" value="${esc(d.ship_origin)}" placeholder="e.g. Shanghai, China"></div><div><label>Destination</label><input id="s_dest" value="${esc(d.ship_destination)}" placeholder="e.g. Tema Port, Ghana"></div>
    <div><label>Departure (ETD)</label><input type="date" id="s_etd" value="${d.etd || ""}"></div><div><label>Estimated arrival / delivery (ETA)</label><input type="date" id="s_eta" value="${d.eta || ""}"></div></div>
  <div style="text-align:right;margin-top:10px"><button class="btn sm primary" id="ssave">Save shipment details</button></div>
  ${r.events.length ? `<ul class="tl" style="margin-top:14px">${r.events.map(e => `<li><div class="dot shipment">${ic("truck")}</div><div class="body"><small>${fdate(e.occurred_on)} · ${esc(e.user_name || "System")}${e.is_public ? "" : " · internal only"}</small><b>${esc(e.label)}</b>${e.location ? " · " + esc(e.location) : ""}${e.note ? "<br>" + esc(e.note) : ""}<button class="x" data-evdel="${e.id}" title="Delete update" style="float:right;margin-top:-22px">${ic("trash")}</button></div></li>`).join("")}</ul>` : '<div class="empty" style="padding:10px">No shipping updates yet.</div>'}</div>`;
}
function documentsPanel(r) {
  const open = r.checklist.filter(c => !c.done && !c.skipped).length;
  return `<div class="panel" style="margin-bottom:16px" id="dpanel"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><h3>Documents <span class="pill ${open ? "" : "gold"}">${open ? open + " missing" : "complete"}</span></h3></div>
  <div class="chk">${r.checklist.map(c => `<div class="ci ${c.done ? "done" : c.skipped ? "skip" : ""}"><span class="cm">${c.done ? ic("task") : c.skipped ? "–" : ""}</span><div class="cl"><div>${esc(c.label)}</div><small>needed by ${esc(stageOf(c.gate).name)}</small></div>
    ${c.done ? "" : `<button class="btn sm" data-up="${esc(c.category)}">Upload</button><button class="btn sm" data-skip="${c.key}" data-on="${c.skipped ? 0 : 1}">${c.skipped ? "Required" : "Not needed"}</button>`}</div>`).join("")}</div>
  <div class="upl"><select id="dcat">${r.docCategories.map(c => `<option>${esc(c)}</option>`).join("")}</select><button class="btn sm primary" id="dbtn">${ic("plus")} Upload files</button><input type="file" id="dfile" multiple hidden accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx,.csv,.txt,.zip"></div>
  <div class="hint" style="margin:6px 0 0" id="dmsg">PDF, images, Word, Excel, CSV, text or ZIP up to 15 MB each.</div>
  ${r.documents.length ? `<div class="dlist">${r.documents.map(x => `<div class="drow">${isImg(x.name) ? `<a href="/api/crm/documents/${x.id}/file?inline=1" target="_blank"><img src="/api/crm/documents/${x.id}/file?inline=1" alt=""></a>` : `<div class="dico">${esc((x.name.split(".").pop() || "").toUpperCase().slice(0, 4))}</div>`}
    <div class="dmain"><b>${esc(x.name)}</b><div class="sub"><span class="tag">${esc(x.category)}</span> ${fsize(x.size)} · ${esc(x.user_name || "")} · ${ago(x.created_at)}</div></div>
    <a class="btn sm" href="/api/crm/documents/${x.id}/file" download>Download</a><button class="x" data-ddel="${x.id}" title="Delete">${ic("trash")}</button></div>`).join("")}</div>` : ""}</div>`;
}

function bindLogistics(r, id) {
  const reload = () => openDeal(id), d = r.deal;
  on("#tcopy", async () => { const l = `${location.origin}/track/${r.trackToken}`; await navigator.clipboard.writeText(l).catch(() => prompt("Copy this tracking link:", l)); toast("Tracking link copied"); });
  on("#tmail", async () => { if (!d.customer_email) return toast("This customer has no email address"); if (!confirm(`Email the tracking link to ${d.customer_name} <${d.customer_email}>?`)) return; try { await api(`/deals/${id}/tracking-email`, { method: "POST" }); toast("Tracking link emailed"); } catch (e) { toast(e.message); } });
  on("#evnew", () => eventModal(id, r));
  on("#ssave", async () => { try { await api("/deals/" + id, { method: "PATCH", body: { ship_mode: $("#s_mode").value, carrier: $("#s_carrier").value, shipment_ref: $("#s_ref").value, ship_vessel: $("#s_vessel").value, ship_origin: $("#s_origin").value, ship_destination: $("#s_dest").value, etd: $("#s_etd").value, eta: $("#s_eta").value } }); toast("Shipment details saved"); reload(); } catch (e) { toast(e.message); } });
  $$("[data-evdel]").forEach(b => b.onclick = async () => { if (confirm("Delete this update?")) { try { await api("/shipment-events/" + b.dataset.evdel, { method: "DELETE" }); reload(); } catch (e) { toast(e.message); } } });

  const fileIn = $("#dfile"); let cat = null;
  const upload = async files => {
    const category = cat || $("#dcat").value; cat = null; let ok = 0;
    for (const f of files) {
      $("#dmsg").textContent = `Uploading ${f.name}…`;
      const res = await fetch(`/api/crm/deals/${id}/documents?name=${encodeURIComponent(f.name)}&category=${encodeURIComponent(category)}`, { method: "PUT", headers: { "Content-Type": f.type || "application/octet-stream" }, body: f });
      if (res.ok) ok++; else { const j = await res.json().catch(() => ({})); toast(`${f.name}: ${j.error || "upload failed"}`); }
    }
    if (ok) { toast(ok + " file" + (ok > 1 ? "s" : "") + " uploaded"); reload(); } else $("#dmsg").textContent = "Nothing was uploaded.";
  };
  on("#dbtn", () => { cat = null; fileIn.click(); });
  $$("[data-up]").forEach(b => b.onclick = () => { cat = b.dataset.up; fileIn.click(); });
  fileIn.onchange = () => { if (fileIn.files.length) upload([...fileIn.files]); };
  $$("[data-skip]").forEach(b => b.onclick = async () => { await api(`/deals/${id}/checklist/${b.dataset.skip}`, { method: "POST", body: { skip: b.dataset.on === "1" } }); reload(); });
  $$("[data-ddel]").forEach(b => b.onclick = async () => { if (confirm("Delete this document?")) { try { await api("/documents/" + b.dataset.ddel, { method: "DELETE" }); reload(); } catch (e) { toast(e.message); } } });
}

function eventModal(dealId, r) {
  const d = r.deal, ps = r.paySummary;
  mopen(`<h2>Add shipping update</h2><form id="ef"><label class="field"><span>What happened? *</span><select name="type" id="etype">${r.eventTypes.map(t => `<option value="${t.key}">${esc(t.label)}</option>`).join("")}</select></label>
    <div class="row2"><label class="field"><span>Date</span><input name="occurred_on" type="date" value="${todayStr()}"></label><label class="field"><span>Location</span><input name="location" placeholder="e.g. Tema Port"></label></div>
    <label class="field hidden" id="etaf"><span>New ETA</span><input name="eta" type="date" value="${d.eta || ""}"></label>
    <label class="field"><span>Note</span><input name="note" placeholder="Optional details"></label>
    <label class="check"><input type="checkbox" name="is_public" checked> Show on the customer's tracking page</label>
    <label class="check"><input type="checkbox" name="notify" ${d.customer_email ? "" : "disabled"}> Email the customer about this update ${d.customer_email ? "" : "(no email on file)"}</label>
    <div class="err" id="ee"></div><div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="ex">Cancel</button><button class="btn primary">Save update</button></div></form>`);
  on("#ex", mclose);
  const sync = () => $("#etaf").classList.toggle("hidden", $("#etype").value !== "eta_update"); $("#etype").onchange = sync; sync();
  $("#ef").onsubmit = async e => {
    e.preventDefault(); const f = new FormData(e.target), body = Object.fromEntries(f);
    body.is_public = f.has("is_public"); body.notify = f.has("notify");
    const t = r.eventTypes.find(x => x.key === body.type);
    if (t && t.stage && stageIdx(t.stage) > stageIdx(d.stage) && !(guardStage(d.value, ps.paid, ps.deposit_pct, t.stage, d.stage) && guardDocs(r.checklist, t.stage, d.stage))) return;
    try { const res = await api(`/deals/${dealId}/shipment-events`, { method: "POST", body }); mclose(); toast(res.emailed ? "Update saved and customer emailed" : "Update saved"); openDeal(dealId); } catch (er) { $("#ee").textContent = er.message; }
  };
}

// ---------- shipments control page ----------
const SH = { filter: "all" };
async function viewShipments() {
  const rows = await api("/shipments");
  const cnt = k => rows.filter(r => r.stage === k).length, overdue = rows.filter(r => r.overdue).length, missing = rows.filter(r => r.docs_done < r.docs_needed && r.stage !== "delivered").length;
  const F = [["all", "All active", rows.filter(r => r.stage !== "delivered").length], ["sourcing", "Sourcing", cnt("sourcing") + cnt("confirmed")], ["transit", "In transit", cnt("transit")], ["customs", "In customs", cnt("customs")], ["overdue", "ETA passed", overdue], ["docs", "Missing documents", missing], ["delivered", "Delivered (14 days)", cnt("delivered")]];
  const show = rows.filter(r => SH.filter === "all" ? r.stage !== "delivered" : SH.filter === "sourcing" ? ["confirmed", "sourcing"].includes(r.stage) : SH.filter === "overdue" ? r.overdue : SH.filter === "docs" ? (r.docs_done < r.docs_needed && r.stage !== "delivered") : r.stage === SH.filter);
  $("#view").innerHTML = `<div class="page"><div class="pagehead"><h1>Shipments</h1><span class="pill">${rows.filter(r => r.stage !== "delivered").length} active</span><div class="sub">Every confirmed order on its way to the customer.</div></div>
    <div class="kpis" style="grid-template-columns:repeat(4,1fr)"><div class="kpi"><div class="l">Sourcing</div><div class="n">${cnt("confirmed") + cnt("sourcing")}</div><div class="s">Confirmed and being sourced</div></div><div class="kpi"><div class="l">On the way</div><div class="n">${cnt("transit")}</div><div class="s">In transit to destination</div></div><div class="kpi"><div class="l">In customs</div><div class="n">${cnt("customs")}</div><div class="s">Clearance and final delivery</div></div><div class="kpi"><div class="l">Need attention</div><div class="n" style="color:${overdue + missing ? "var(--red)" : "var(--green)"}">${overdue + missing}</div><div class="s">${overdue} past ETA · ${missing} missing documents</div></div></div>
    <div class="toolbar"><div class="tabs" id="shf" style="margin:0">${F.map(([k, l, n]) => `<button data-k="${k}" class="${SH.filter === k ? "on" : ""}">${l} <span class="pill" style="margin-left:4px">${n}</span></button>`).join("")}</div></div>
    <div class="tablewrap"><table class="tbl"><thead><tr><th>Order</th><th>Route</th><th>Carrier / ref</th><th>ETD</th><th>ETA</th><th>Last update</th><th>Documents</th><th>Payment</th><th>Stage</th></tr></thead><tbody>
    ${show.map(r => { const ps = payState(r.value, r.paid), docPct = r.docs_needed ? r.docs_done / r.docs_needed * 100 : 100;
      return `<tr class="click" data-id="${r.id}"><td><b>${esc(r.title)}</b><div class="sub">${esc(r.customer_company || r.customer_name)}${r.owner_name ? " · " + esc(r.owner_name) : ""}</div></td>
      <td>${r.ship_origin || r.ship_destination ? `${esc(r.ship_origin || "?")}<div class="sub">→ ${esc(r.ship_destination || "?")}${r.ship_mode ? " · " + esc(r.ship_mode) : ""}</div>` : '<span class="sub">Not set</span>'}</td>
      <td>${esc(r.carrier || "—")}<div class="sub">${esc(r.shipment_ref || "")}</div></td><td>${r.etd ? fdate(r.etd) : "—"}</td>
      <td>${r.eta ? `<b style="color:${r.overdue ? "var(--red)" : "inherit"}">${fdate(r.eta)}</b>${r.overdue ? `<div class="sub" style="color:var(--red)">${lateDays(r.eta)}d late</div>` : ""}` : '<span class="chip warn">No ETA</span>'}</td>
      <td>${r.last_label ? esc(r.last_label) + `<div class="sub">${fdate(r.last_on)}</div>` : '<span class="sub">—</span>'}</td>
      <td title="${esc(r.docs_missing.join(", ") || "All required documents uploaded")}"><div class="pbar" style="width:90px"><i style="width:${docPct}%;background:${docPct >= 100 ? "var(--green)" : "var(--gold)"}"></i></div><div class="sub">${r.docs_done}/${r.docs_needed}</div></td>
      <td>${ps ? `<span class="chip ${ps[0]}">${ps[1]}</span>` : "—"}</td><td><span class="chip ${r.stage === "delivered" ? "good" : "info"}">${esc(stageOf(r.stage).name)}</span></td></tr>`; }).join("") || '<tr><td colspan="9" class="empty">Nothing here.</td></tr>'}</tbody></table></div></div>`;
  $$("#shf button").forEach(b => b.onclick = () => { SH.filter = b.dataset.k; viewShipments(); });
  $$("tr.click").forEach(tr => tr.onclick = () => openDeal(tr.dataset.id));
}

// ---------- new deal ----------
async function dealModal(pre = {}) {
  const customers = await api("/customers?type=customer");
  const ov = $("#overlay");
  ov.innerHTML = `<div class="modal"><div class="scrim" id="sc"></div><form class="m" id="nd"><h2>Add deal</h2>
    <div class="tabs" id="cm"><button type="button" data-m="new" class="on">New customer</button><button type="button" data-m="old">Existing customer</button></div>
    <div id="newc"><div class="row2"><label class="field"><span>Name *</span><input name="c_name"></label><label class="field"><span>Company</span><input name="c_company"></label></div>
      <div class="row2"><label class="field"><span>Email</span><input name="c_email" type="email"></label><label class="field"><span>Phone / WhatsApp</span><input name="c_phone"></label></div>
      <label class="field"><span>Country / City</span><input name="c_country"></label></div>
    <div id="oldc" class="hidden"><label class="field"><span>Customer</span><select name="customer_id"><option value="">Select…</option>${customers.map(c => `<option value="${c.id}">${esc(c.name)}${c.company ? " – " + esc(c.company) : ""}</option>`).join("")}</select></label></div>
    <div class="row2"><label class="field"><span>Division *</span><select name="division" id="ndiv" required>${S.meta.divisions.map(d => `<option>${d}</option>`).join("")}</select></label>
      <label class="field"><span>Category</span><select name="category" id="ncat"></select></label></div>
    <label class="field"><span>Deal title</span><input name="title" placeholder="e.g. 5 × Isuzu trucks for Acme Ltd"></label>
    <div class="row2"><label class="field"><span>Value (USD)</span><input name="value" type="number" min="0" step="any" value="0"></label><label class="field"><span>Quantity</span><input name="quantity" type="number" min="1" value="1"></label></div>
    <div class="row2"><label class="field"><span>Stage</span><select name="stage">${S.meta.stages.map(s => `<option value="${s.id}" ${s.id === (pre.stage || "enquiry") ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
      <label class="field"><span>Expected close</span><input name="expected_close" type="date"></label></div>
    <div class="row2"><label class="field"><span>Source</span><select name="source">${S.meta.sources.map(s => `<option>${s}</option>`).join("")}</select></label>
      <label class="field"><span>Owner</span><select name="owner_id"><option value="">Unassigned</option>${S.meta.users.map(u => `<option value="${u.id}" ${u.id === S.user.id ? "selected" : ""}>${esc(u.name)}</option>`).join("")}</select></label></div>
    <label class="field"><span>Requirements</span><textarea name="details"></textarea></label>
    <div class="err" id="ne"></div><div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="nc">Cancel</button><button class="btn primary">Create deal</button></div></form></div>`;
  const cats = () => { $("#ncat").innerHTML = `<option value="">—</option>` + CATS[$("#ndiv").value].map(c => `<option>${c}</option>`).join(""); }; cats(); $("#ndiv").onchange = cats;
  let mode = "new"; $$("#cm button").forEach(b => b.onclick = () => { mode = b.dataset.m; $$("#cm button").forEach(x => x.classList.toggle("on", x === b)); $("#newc").classList.toggle("hidden", mode !== "new"); $("#oldc").classList.toggle("hidden", mode !== "old"); });
  const close = () => ov.innerHTML = ""; $("#sc").onclick = close; $("#nc").onclick = close;
  $("#nd").onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    const body = { ...f, customer: mode === "old" ? { id: Number(f.customer_id) } : { name: f.c_name, company: f.c_company, email: f.c_email, phone: f.c_phone, country: f.c_country } };
    if (mode === "old" && !f.customer_id) return $("#ne").textContent = "Choose a customer";
    try { const { id } = await api("/deals", { method: "POST", body }); close(); toast("Deal created"); if (location.hash.includes("pipeline")) loadBoard(); else route(); openDeal(id); } catch (er) { $("#ne").textContent = er.message; }
  };
}

// ---------- tasks ----------
const TS = { state: "open", scope: "mine" };
async function viewTasks() {
  const sum = await api("/tasks/summary");
  const tabs = [["open", "All open"], ["overdue", "Overdue", sum.my_overdue], ["today", "Due today", sum.my_today], ["upcoming", "Upcoming"], ["done", "Completed"]];
  $("#view").innerHTML = `<div class="page"><div class="pagehead"><h1>Tasks</h1><span class="pill" id="tc"></span><div class="sub">Follow-ups for every deal, so nothing goes quiet.</div><div style="flex:1"></div><button class="btn primary" id="nt">${ic("plus")} New task</button></div>
    <div class="toolbar"><div class="tabs" id="tt" style="margin:0">${tabs.map(([k, l, n]) => `<button data-k="${k}" class="${TS.state === k ? "on" : ""}">${l}${n ? ` <span class="pill" style="margin-left:4px;${k === "overdue" ? "background:#fde4e1;color:#b42318" : ""}">${n}</span>` : ""}</button>`).join("")}</div>
      <div class="sp"></div>${isMgr() ? `<select id="tsc"><option value="mine" ${TS.scope === "mine" ? "selected" : ""}>My tasks</option><option value="all" ${TS.scope === "all" ? "selected" : ""}>Everyone's tasks</option></select>` : ""}</div>
    <div class="panel" id="tl" style="padding:8px 18px"></div></div>`;
  $$("#tt button").forEach(b => b.onclick = () => { TS.state = b.dataset.k; viewTasks(); });
  if ($("#tsc")) $("#tsc").onchange = e => { TS.scope = e.target.value; viewTasks(); };
  $("#nt").onclick = () => taskModal();
  const rows = await api(`/tasks?state=${TS.state}&scope=${TS.scope}`);
  $("#tc").textContent = rows.length;
  $("#tl").innerHTML = rows.length ? rows.map(t => taskRow(t)).join("") : `<div class="empty">${TS.state === "done" ? "Nothing completed yet." : "Nothing here. Add a task or enjoy the quiet."}</div>`;
  bindTasks($("#tl"), viewTasks);
}
async function taskModal(pre = {}) {
  const deals = await api("/deals?status=open"), ov = $("#overlay");
  const tomorrow = new Date(Date.now() + 864e5), td = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
  ov.innerHTML = `<div class="modal"><div class="scrim" id="sc"></div><form class="m" id="tf"><h2>New task</h2>
    <label class="field"><span>What needs doing? *</span><input name="title" required placeholder="e.g. Send quotation to Acme"></label>
    <div class="row2"><label class="field"><span>Due date</span><input name="due_date" type="date" value="${td}"></label>
      <label class="field"><span>Assign to</span><select name="assignee_id">${S.meta.users.map(u => `<option value="${u.id}" ${u.id === S.user.id ? "selected" : ""}>${esc(u.name)}</option>`).join("")}</select></label></div>
    <label class="field"><span>Related deal (optional)</span><select name="deal_id"><option value="">None</option>${deals.map(d => `<option value="${d.id}" ${pre.deal_id == d.id ? "selected" : ""}>${esc(d.title)}</option>`).join("")}</select></label>
    <div class="err" id="te"></div><div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="tx">Cancel</button><button class="btn primary">Create task</button></div></form></div>`;
  const close = () => ov.innerHTML = ""; $("#sc").onclick = close; $("#tx").onclick = close;
  $("#tf").onsubmit = async e => { e.preventDefault(); try { await api("/tasks", { method: "POST", body: Object.fromEntries(new FormData(e.target)) }); close(); toast("Task added"); refreshBell(); route(); } catch (er) { $("#te").textContent = er.message; } };
}

// ---------- customers ----------
async function viewCustomers() {
  let type = "", q = "";
  $("#view").innerHTML = `<div class="page"><div class="pagehead"><h1>Contacts</h1><span class="pill" id="cc"></span><div style="flex:1"></div>${isMgr() ? '<button class="btn" id="cexp">Export CSV</button><a class="btn" href="#/import?type=contacts">Import contacts</a>' : ""}</div>
    <div class="toolbar"><select id="ct"><option value="">All contacts</option><option value="customer">Customers</option>${isMgr() ? '<option value="supplier">Suppliers</option><option value="investor">Investors</option>' : ""}</select><div class="sp"></div><div class="tsearch">${ic("search")}<input id="cq" placeholder="Search"></div></div>
    <div class="tablewrap"><table class="tbl"><thead><tr><th>Name</th><th>Type</th><th>Contact</th><th>Country</th><th>Deals</th><th>Value</th><th>Source</th><th>Added</th></tr></thead><tbody id="cb"></tbody></table></div></div>`;
  const load = async () => {
    const rows = await api("/customers?" + new URLSearchParams({ q, type })); $("#cc").textContent = rows.length;
    $("#cb").innerHTML = rows.map(c => `<tr class="click" data-id="${c.id}"><td><div style="display:flex;gap:10px;align-items:center"><div class="avatar sm">${esc(initials(c.name))}</div><div><b>${esc(c.name)}</b><div class="sub">${esc(c.company || "")}</div></div></div></td>
      <td><span class="tag ${c.type === "customer" ? "div-Motors" : c.type === "supplier" ? "div-Trading" : "div-Technology"}">${esc(c.type)}</span></td><td>${esc(c.email || "")}<div class="sub">${esc(c.phone || "")}</div></td><td>${esc(c.country || "—")}</td><td>${c.deal_count}</td><td><b>${money(c.total_value)}</b></td><td>${esc(c.source || "—")}</td><td>${ago(c.created_at)}</td></tr>`).join("") || `<tr><td colspan="8" class="empty">No contacts found</td></tr>`;
    $$("#cb tr.click").forEach(tr => tr.onclick = () => openCustomer(tr.dataset.id));
  };
  on("#cexp", () => exportCsv("contacts", { type, q }));
  $("#ct").onchange = e => { type = e.target.value; load(); }; let t; $("#cq").oninput = e => { clearTimeout(t); t = setTimeout(() => { q = e.target.value; load(); }, 250); };
  await load();
}
async function openCustomer(id) {
  const { customer: c, deals, activities } = await api("/customers/" + id), ov = $("#overlay");
  ov.innerHTML = `<div class="scrim" id="sc"></div><aside class="drawer"><div class="dhead"><div class="avatar gold" style="width:46px;height:46px">${esc(initials(c.name))}</div><div style="flex:1"><div class="id">${esc(c.type)} · added ${ago(c.created_at)} · ${esc(c.source || "")}</div><h2>${esc(c.name)}</h2></div><button class="x" id="dx">${ic("x")}</button></div>
    <div class="dbody"><div class="panel" style="margin-bottom:16px"><div class="kv">
      <div><label>Name</label><input id="c_name" value="${esc(c.name)}"></div><div><label>Company</label><input id="c_company" value="${esc(c.company)}"></div>
      <div><label>Email</label><input id="c_email" value="${esc(c.email)}"></div><div><label>Phone</label><input id="c_phone" value="${esc(c.phone)}"></div>
      <div><label>Country</label><input id="c_country" value="${esc(c.country)}"></div><div></div>
      <div class="full"><label>Notes</label><textarea id="c_notes">${esc(c.notes)}</textarea></div></div>
      <div style="margin-top:12px;text-align:right"><button class="btn primary sm" id="csave">Save</button></div></div>
      <div class="panel" style="margin-bottom:16px"><h3 style="margin-bottom:10px">Deals (${deals.length})</h3>${deals.length ? `<table class="tbl"><tbody>${deals.map(d => `<tr class="click" data-d="${d.id}"><td><b>${esc(d.title)}</b><div class="sub">${esc(d.division)}${d.category ? " · " + esc(d.category) : ""}</div></td><td>${money(d.value)}</td><td><span class="chip ${d.status === "lost" ? "bad" : d.stage === "delivered" ? "good" : "info"}">${d.status === "lost" ? "Lost" : esc(stageOf(d.stage).name)}</span></td></tr>`).join("")}</tbody></table>` : '<div class="empty">No deals yet</div>'}</div>
      <div class="panel"><h3 style="margin-bottom:6px">History</h3><ul class="feed">${activities.map(a => `<li><div class="dot ${esc(a.type)}">${ic(a.type)}</div><div class="tx">${esc((a.text || "").slice(0, 140))}<small>${a.title ? esc(a.title) + " · " : ""}${esc(a.user_name || "System")} · ${ago(a.created_at)}</small></div></li>`).join("") || '<li class="empty">No history</li>'}</ul></div></div></aside>`;
  $("#sc").onclick = $("#dx").onclick = () => ov.innerHTML = "";
  $$("[data-d]").forEach(tr => tr.onclick = () => openDeal(tr.dataset.d));
  $("#csave").onclick = async () => { try { await api("/customers/" + id, { method: "PATCH", body: { name: $("#c_name").value, company: $("#c_company").value, email: $("#c_email").value, phone: $("#c_phone").value, country: $("#c_country").value, notes: $("#c_notes").value } }); toast("Saved"); } catch (e) { toast(e.message); } };
}

// ---------- account ----------
function accountModal() {
  mopen(`<h2>My account</h2><div class="cust" style="margin-bottom:14px"><div class="avatar gold">${esc(initials(S.user.name))}</div><div class="info"><b>${esc(S.user.name)}</b><br>${esc(S.user.email)} · ${ROLE_LABEL[S.user.role]}</div></div>
    <div class="hint" style="margin-bottom:10px">${S.user.role === "sales" ? "You can see your own deals and unassigned enquiries." : S.user.role === "manager" ? "You can see every deal, costs and margins." : "You have full access, including team and audit log."}</div>
    <form id="pwf"><h3 style="margin:10px 0 8px">Change password</h3><label class="field"><span>Current password</span><input name="current" type="password" required autocomplete="current-password"></label>
      <label class="field"><span>New password (min 10 characters)</span><input name="next" type="password" minlength="10" required autocomplete="new-password"></label><div class="err" id="pwe"></div>
      <div style="display:flex;gap:10px;justify-content:space-between"><button type="button" class="btn" id="aclose">Close</button><button class="btn primary">Change password</button></div></form>`);
  on("#aclose", mclose);
  $("#pwf").onsubmit = async e => { e.preventDefault(); try { await api("/me/password", { method: "POST", body: Object.fromEntries(new FormData(e.target)) }); mclose(); toast("Password changed. Other devices were signed out."); } catch (er) { $("#pwe").textContent = er.message; } };
}

// ---------- team ----------
const fdt = s => s ? new Date(s).toLocaleString("en", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "Never";
async function viewTeam() {
  const users = await api("/users");
  $("#view").innerHTML = `<div class="page"><div class="pagehead"><h1>Team</h1><span class="pill">${users.filter(u => u.active).length} active</span><div class="sub">Who can sign in, and what they can see.</div></div>
    <div class="panel" style="margin-bottom:16px"><h3>Access levels</h3><div class="roles"><div><b>Administrator</b>Everything, including team, audit log, the books and the lock date.</div><div><b>Manager</b>Sees every deal, costs, margins and finance reports. Cannot manage the team, change the books or delete records.</div><div><b>Accountant</b>Sees every deal and runs the books: invoices, bills, payments, journals and reconciliation. Cannot manage the team.</div><div><b>Sales</b>Sees only their own deals and unassigned enquiries. No costs or margins.</div></div></div>
    <div class="tablewrap" style="margin-bottom:16px"><table class="tbl"><thead><tr><th>Member</th><th>Role</th><th>Last sign-in</th><th>Status</th><th></th></tr></thead><tbody>
    ${users.map(u => `<tr data-id="${u.id}"><td><div style="display:flex;gap:10px;align-items:center"><div class="avatar sm">${esc(initials(u.name))}</div><div><b>${esc(u.name)}</b>${u.id === S.user.id ? ' <span class="tag">you</span>' : ""}<div class="sub">${esc(u.email)}</div></div></div></td>
      <td><select data-role style="width:auto;padding:6px 28px 6px 10px" ${u.id === S.user.id ? "disabled" : ""}>${["admin", "manager", "accountant", "sales"].map(r => `<option value="${r}" ${u.role === r ? "selected" : ""}>${ROLE_LABEL[r]}</option>`).join("")}</select></td>
      <td>${fdt(u.last_login_at)}</td><td><span class="chip ${u.active ? "good" : "neutral"}">${u.active ? "Active" : "Deactivated"}</span></td>
      <td style="text-align:right;white-space:nowrap">${u.active ? `<button class="btn sm" data-reset>Reset password</button>` : ""} ${u.id === S.user.id ? "" : `<button class="btn sm ${u.active ? "danger" : ""}" data-toggle="${u.active ? 0 : 1}">${u.active ? "Deactivate" : "Reactivate"}</button>`}</td></tr>`).join("")}</tbody></table></div>
    <form class="panel" id="uf" style="max-width:560px"><h3>Add team member</h3><div class="hint">Give them a temporary password. They can change it from their account menu.</div>
      <div class="row2"><label class="field"><span>Full name</span><input name="name" required></label><label class="field"><span>Email</span><input name="email" type="email" required></label></div>
      <div class="row2"><label class="field"><span>Temporary password (min 10)</span><input name="password" type="password" minlength="10" required autocomplete="new-password"></label>
      <label class="field"><span>Role</span><select name="role"><option value="sales">Sales</option><option value="manager">Manager</option><option value="accountant">Accountant</option><option value="admin">Administrator</option></select></label></div><div class="err" id="ue"></div><button class="btn primary">Add member</button></form></div>`;
  $$("#view tr[data-id]").forEach(tr => {
    const id = tr.dataset.id;
    const rs = $("[data-role]", tr); rs.onchange = async () => { try { await api("/users/" + id, { method: "PATCH", body: { role: rs.value } }); toast("Role updated. They will need to sign in again."); } catch (e) { toast(e.message); viewTeam(); } };
    const tg = $("[data-toggle]", tr); if (tg) tg.onclick = async () => { const on = tg.dataset.toggle === "1"; if (!on && !confirm("Deactivate this person? They are signed out immediately and cannot sign in. Their history stays.")) return; try { await api("/users/" + id, { method: "PATCH", body: { active: on } }); toast(on ? "Reactivated" : "Deactivated"); S.meta = await api("/meta"); viewTeam(); } catch (e) { toast(e.message); } };
    const rb = $("[data-reset]", tr); if (rb) rb.onclick = async () => {
      if (!confirm("Send this person a password reset link?")) return;
      try { const r = await api(`/users/${id}/reset-link`, { method: "POST" });
        mopen(`<h2>Reset link created</h2><p style="color:var(--muted)">${r.emailed ? "We emailed the link to them." : "The email could not be sent."} You can also share this one-time link yourself (valid for 1 hour):</p><input id="rl" readonly value="${esc(r.link)}" onclick="this.select()"><div style="display:flex;gap:10px;justify-content:flex-end;margin-top:14px"><button class="btn" id="rc">Copy link</button><button class="btn primary" id="rx">Done</button></div>`);
        on("#rx", mclose); on("#rc", async () => { await navigator.clipboard.writeText(r.link).catch(() => {}); toast("Link copied"); }); } catch (e) { toast(e.message); }
    };
  });
  $("#uf").onsubmit = async e => { e.preventDefault(); try { await api("/users", { method: "POST", body: Object.fromEntries(new FormData(e.target)) }); toast("Member added"); S.meta = await api("/meta"); viewTeam(); } catch (er) { $("#ue").textContent = er.message; } };
}

// ---------- audit log ----------
const AU = { offset: 0, f: { q: "", user: "", action: "", from: "", to: "" } };
const AUDIT_CATS = [["", "All activity"], ["auth", "Sign-ins & passwords"], ["access", "Access denied"], ["deal", "Deals"], ["quote", "Quotations"], ["payment", "Payments"], ["cost", "Costs"], ["document", "Documents"], ["shipment", "Shipments"], ["task", "Tasks"], ["contact", "Contacts"], ["user", "Team changes"]];
const actCls = a => /denied|failed|delete/.test(a) ? "bad" : /^auth/.test(a) ? "info" : /^user/.test(a) ? "warn" : /accepted|upload|create|record|add/.test(a) ? "good" : "neutral";
async function viewAudit() {
  const f = AU.f, qs = new URLSearchParams({ ...f, limit: 50, offset: AU.offset });
  const [data, users] = [await api("/audit?" + qs), (await api("/users"))];
  $("#view").innerHTML = `<div class="page"><div class="pagehead"><h1>Audit log</h1><span class="pill">${data.total.toLocaleString()} entries</span><div class="sub">Who did what, and when. Entries can't be edited or deleted.</div><div style="flex:1"></div><a class="btn" id="acsv" href="/api/crm/audit?${new URLSearchParams({ ...f, limit: 500, format: "csv" })}">Export CSV</a></div>
    <div class="toolbar"><select id="au_a">${AUDIT_CATS.map(([k, l]) => `<option value="${k}" ${f.action === k ? "selected" : ""}>${l}</option>`).join("")}</select>
      <select id="au_u"><option value="">Everyone</option>${users.map(u => `<option value="${u.id}" ${f.user == u.id ? "selected" : ""}>${esc(u.name)}</option>`).join("")}</select>
      <input type="date" id="au_f" value="${f.from}" style="width:auto" title="From"><input type="date" id="au_t" value="${f.to}" style="width:auto" title="To"><div class="sp"></div>
      <div class="tsearch">${ic("search")}<input id="au_q" placeholder="Search" value="${esc(f.q)}"></div></div>
    <div class="tablewrap"><table class="tbl"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Details</th><th>IP</th></tr></thead><tbody>
    ${data.rows.map(r => `<tr class="click" data-d="${r.id}"><td style="white-space:nowrap">${fdt(r.at)}</td><td>${esc(r.user_name || "System / customer")}</td><td><span class="chip ${actCls(r.action)}">${esc(r.action)}</span></td><td>${esc(r.summary || "")}${r.entity ? `<div class="sub">${esc(r.entity)}${r.entity_id ? " #" + r.entity_id : ""}</div>` : ""}</td><td class="sub">${esc(r.ip || "")}</td></tr>
      <tr class="hidden" data-x="${r.id}"><td colspan="5"><pre class="jsonbox">${esc(JSON.stringify(r.details || {}, null, 2))}</pre></td></tr>`).join("") || '<tr><td colspan="5" class="empty">No entries match.</td></tr>'}</tbody></table></div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px"><span class="sub">Showing ${data.rows.length ? AU.offset + 1 : 0}–${AU.offset + data.rows.length} of ${data.total.toLocaleString()}</span><div style="display:flex;gap:8px"><button class="btn sm" id="au_prev" ${AU.offset ? "" : "disabled"}>Newer</button><button class="btn sm" id="au_next" ${AU.offset + data.rows.length < data.total ? "" : "disabled"}>Older</button></div></div></div>`;
  const reset = () => { AU.offset = 0; viewAudit(); };
  $("#au_a").onchange = e => { f.action = e.target.value; reset(); }; $("#au_u").onchange = e => { f.user = e.target.value; reset(); };
  $("#au_f").onchange = e => { f.from = e.target.value; reset(); }; $("#au_t").onchange = e => { f.to = e.target.value; reset(); };
  let t; $("#au_q").oninput = e => { clearTimeout(t); t = setTimeout(() => { f.q = e.target.value; reset(); }, 300); };
  on("#au_prev", () => { AU.offset = Math.max(0, AU.offset - 50); viewAudit(); }); on("#au_next", () => { AU.offset += 50; viewAudit(); });
  $$("tr[data-d]").forEach(tr => tr.onclick = () => $(`tr[data-x="${tr.dataset.d}"]`).classList.toggle("hidden"));
}

// ---------- export (deals & contacts to CSV) ----------
function exportCsv(kind, params) {
  const qs = new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, v]) => v !== "" && v != null)));
  const a = document.createElement("a"); a.href = `/api/crm/export/${kind}.csv?${qs}`; a.download = ""; document.body.appendChild(a); a.click(); a.remove();
  toast("Preparing your export…");
}
function exportDealsModal() {
  const f = S.filters, own = S.meta.users.find(u => u.id == f.owner);
  const bits = [f.division && "division: " + f.division, f.owner === "none" ? "owner: unassigned" : own && "owner: " + own.name, f.q && `search: "${f.q}"`].filter(Boolean);
  mopen(`<h2>Export deals to CSV</h2><p style="color:var(--muted);margin-top:0">Opens in Excel or Google Sheets. Includes customer details, stage, value, payments, shipping and ${"margin"}.</p>
    <div class="panel" style="background:var(--soft);box-shadow:none;margin-bottom:12px"><b>Current filters:</b> ${bits.length ? esc(bits.join(" · ")) : "none (all divisions and owners)"}</div>
    <label class="check"><input type="checkbox" id="ex_all" checked> Include lost deals, and delivered deals of any age</label>
    <label class="field" style="margin-top:12px"><span>Stage</span><select id="ex_stage"><option value="">All stages</option>${S.meta.stages.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join("")}</select></label>
    <div class="hint">Exports are recorded in the audit log.</div>
    <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:14px"><button class="btn" id="ex_x">Cancel</button><button class="btn primary" id="ex_go">Download CSV</button></div>`);
  on("#ex_x", mclose);
  on("#ex_go", () => { exportCsv("deals", { q: f.q, division: f.division, owner: f.owner, stage: $("#ex_stage").value, status: $("#ex_all").checked ? "all" : "open" }); mclose(); });
}

// ---------- import (contacts & deals from CSV) ----------
function parseCSV(text) {
  text = text.replace(/^﻿/, "");
  const head = text.split(/\r?\n/)[0] || "", cnt = { ",": 0, ";": 0, "\t": 0 };
  let q0 = false; for (const ch of head) { if (ch === '"') q0 = !q0; else if (!q0 && ch in cnt) cnt[ch]++; }
  const delim = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0];
  const rows = []; let row = [], cur = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false; } else cur += ch; }
    else if (ch === '"') inQ = true;
    else if (ch === delim) { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cur); cur = ""; if (row.some(c => c.trim() !== "")) rows.push(row); row = []; }
    else cur += ch;
  }
  row.push(cur); if (row.some(c => c.trim() !== "")) rows.push(row);
  return rows;
}
const csvEsc = v => { v = String(v ?? ""); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
function downloadCSV(name, rows) {
  const blob = new Blob(["﻿" + rows.map(r => r.map(csvEsc).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

const IMP_FIELDS = {
  contacts: [
    { k: "name", label: "Name", req: true, alias: ["name", "fullname", "contactname", "contact", "customername", "customer", "client"] },
    { k: "company", label: "Company", alias: ["company", "companyname", "organisation", "organization", "business"] },
    { k: "email", label: "Email", alias: ["email", "emailaddress", "mail"] },
    { k: "phone", label: "Phone / WhatsApp", alias: ["phone", "phonenumber", "mobile", "telephone", "tel", "whatsapp"] },
    { k: "country", label: "Country / City", alias: ["country", "location", "city", "countrycity"] },
    { k: "type", label: "Type (customer / supplier / investor)", alias: ["type", "contacttype", "category"] },
    { k: "source", label: "Source", alias: ["source", "leadsource"] },
    { k: "notes", label: "Notes", alias: ["notes", "note", "comments", "remarks"] }],
  deals: [
    { k: "customer_name", label: "Customer name", alias: ["customername", "customer", "client", "clientname", "contactname", "contact", "name"] },
    { k: "customer_company", label: "Customer company", alias: ["customercompany", "company", "companyname", "organisation", "organization"] },
    { k: "customer_email", label: "Customer email", alias: ["customeremail", "clientemail", "email", "emailaddress"] },
    { k: "customer_phone", label: "Customer phone", alias: ["customerphone", "phone", "mobile", "telephone", "whatsapp"] },
    { k: "customer_country", label: "Customer country", alias: ["customercountry", "country", "location"] },
    { k: "title", label: "Deal title", alias: ["title", "dealname", "deal", "opportunity", "subject"] },
    { k: "division", label: "Division *", req: true, alias: ["division", "businessunit", "unit", "department"] },
    { k: "category", label: "Category / product", alias: ["category", "product", "producttype", "item"] },
    { k: "quantity", label: "Quantity", alias: ["quantity", "qty", "units"] },
    { k: "value", label: "Value (USD)", alias: ["value", "amount", "dealvalue", "price", "total", "revenue"] },
    { k: "stage", label: "Stage", alias: ["stage", "pipelinestage", "dealstage", "status"] },
    { k: "status", label: "Status (open / lost)", alias: ["outcome", "dealstatus", "state"] },
    { k: "lost_reason", label: "Lost reason", alias: ["lostreason", "reasonlost"] },
    { k: "owner", label: "Owner (email or name)", alias: ["owner", "dealowner", "assignedto", "salesperson", "rep", "accountmanager"] },
    { k: "expected_close", label: "Expected close date", alias: ["expectedclose", "expectedclosedate", "closedate", "closingdate", "duedate"] },
    { k: "source", label: "Source", alias: ["source", "leadsource"] },
    { k: "details", label: "Requirements / details", alias: ["details", "description", "requirements", "notes", "note"] },
    { k: "created_at", label: "Created date", alias: ["createdat", "created", "createddate", "datecreated", "date"] }]
};
const IMP_TEMPLATES = {
  contacts: [["name", "company", "email", "phone", "country", "type", "source", "notes"], ["Kwame Asare", "Asare Logistics", "kwame@asarelogistics.example", "+233 24 000 0000", "Ghana", "customer", "Referral", "Wants trucks"], ["Li Wei", "Shenzhen Parts Co", "liwei@shenzhenparts.example", "+86 755 0000 0000", "China", "supplier", "Trade show", "Electronics supplier"]],
  deals: [["customer_name", "customer_company", "customer_email", "customer_phone", "customer_country", "title", "division", "category", "quantity", "value", "stage", "status", "lost_reason", "owner", "expected_close", "source", "details", "created_at"], ["Kwame Asare", "Asare Logistics", "kwame@asarelogistics.example", "+233 24 000 0000", "Ghana", "5 x Isuzu trucks", "Motors", "Trucks", "5", "125000", "Quotation Sent", "", "", "", "2026-12-15", "Referral", "Tipper trucks, 2022 or newer", "2026-11-02"], ["Ama Boateng", "", "ama@example.com", "", "Ghana", "20 x laptops", "Technology", "Laptops", "20", "18000", "Negotiation", "", "", "", "15/01/2027", "WhatsApp", "Office refresh", "03/11/2026"]]
};
const IM = { type: "contacts", step: 1, fileName: "", headers: [], data: [], map: {}, opts: { duplicates: "skip", createContacts: true }, preview: null, result: null, filter: "all" };
const normKey = h => String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");

function autoMap() {
  const used = new Set(); IM.map = {};
  const keys = IM.headers.map(normKey);
  const order = IM.type === "deals" ? [...IMP_FIELDS.deals].sort((a, b) => (a.k === "title" ? -1 : 0) - (b.k === "title" ? -1 : 0)) : IMP_FIELDS.contacts;
  for (const f of order) { let idx = -1; for (const a of f.alias) { const i = keys.findIndex((k, n) => k === a && !used.has(n)); if (i >= 0) { idx = i; break; } } IM.map[f.k] = idx; if (idx >= 0) used.add(idx); }
}
function buildRows() {
  return IM.data.map(r => { const o = {}; for (const f of IMP_FIELDS[IM.type]) { const i = IM.map[f.k]; o[f.k] = i >= 0 ? (r[i] ?? "").trim() : ""; } return o; });
}

async function viewImport() {
  if (!isMgr()) { $("#view").innerHTML = `<div class="page"><div class="panel">Importing is available to managers and administrators.</div></div>`; return; }
  const wantType = new URLSearchParams(location.hash.split("?")[1] || "").get("type");
  if (wantType && IM.step === 1 && ["contacts", "deals"].includes(wantType)) IM.type = wantType;
  ({ 1: impStep1, 2: impStep2, 3: impStep3, 4: impStep4 }[IM.step])();
}
const impReset = () => { Object.assign(IM, { step: 1, fileName: "", headers: [], data: [], map: {}, preview: null, result: null, filter: "all" }); viewImport(); };
const impSteps = () => `<div class="steps3">${["Choose file", "Match columns", "Review", "Done"].map((l, i) => `<div class="${IM.step === i + 1 ? "cur" : IM.step > i + 1 ? "done" : ""}"><b>${i + 1}</b>${l}</div>`).join("")}</div>`;

async function impStep1() {
  const hist = await api("/import/history").catch(() => []);
  $("#view").innerHTML = `<div class="page"><div class="pagehead"><h1>Import</h1><div class="sub">Bring contacts or deals in from a spreadsheet. Nothing is saved until you review it.</div></div>${impSteps()}
    <div class="grid2e"><div class="panel"><h3>1. What are you importing?</h3><div class="tabs" id="imt" style="margin:12px 0">${[["contacts", "Contacts"], ["deals", "Deals"]].map(([k, l]) => `<button data-k="${k}" class="${IM.type === k ? "on" : ""}">${l}</button>`).join("")}</div>
      <div class="hint">${IM.type === "contacts" ? "Customers, suppliers and investors. Existing contacts are recognised by email (or name + company)." : "Deals are linked to a customer by email, or by name and company. Missing customers can be created automatically."}</div>
      <label class="dropzone" id="dz"><input type="file" id="ifile" accept=".csv,.txt,text/csv" hidden>${ic("upload")}<b>Choose a CSV file</b><span>or drop it here</span></label>
      <div class="err" id="ierr"></div>
      <div style="margin-top:12px"><button class="btn sm" id="itpl">Download a ${IM.type} template</button></div>
      <div class="hint" style="margin-top:12px">In Excel or Google Sheets use <b>File → Save as / Download → CSV</b>. Up to 5,000 rows at a time.</div></div>
    <div class="panel"><h3>Tips for a clean import</h3><ul class="ticks" style="margin-top:10px">
      ${IM.type === "contacts" ? `<li>One row per contact. Name or company is required.</li><li>Type can be <b>customer</b>, <b>supplier</b> or <b>investor</b> (blank means customer).</li><li>Duplicates are skipped, or you can choose to update them.</li>` : `<li><b>Division</b> must be Motors, Homes, Technology or Trading.</li><li>Stage can be names like <i>New Enquiry, Quotation Sent, Order Confirmed, In Transit, Delivered</i>. Unknown stages become New Enquiry.</li><li>Dates: <b>2026-12-31</b> or <b>31/12/2026</b> (day first).</li><li>Owner is matched to a team member by email or name.</li><li>Value is in USD. Symbols and commas are fine.</li>`}</ul></div></div>
    <div class="panel" style="margin-top:16px"><h3>Recent imports</h3><div class="hint">You can undo an import for ${7} days, as long as nobody has worked on the imported records.</div>
      ${hist.length ? `<table class="tbl"><tbody>${hist.map(h => `<tr><td>${fdt(h.created_at)}</td><td><b>${esc(h.kind)}</b><div class="sub">${esc(h.file_name || "")}</div></td><td>${h.created_n} created · ${h.updated_n} updated · ${h.skipped_n} skipped${h.error_n ? ` · ${h.error_n} errors` : ""}</td><td>${esc(h.user_name || "")}</td><td style="text-align:right">${h.undone_at ? '<span class="chip neutral">Undone</span>' : h.can_undo ? `<button class="btn sm danger" data-undo="${h.id}">Undo</button>` : ""}</td></tr>`).join("")}</tbody></table>` : '<div class="empty" style="padding:10px">No imports yet.</div>'}</div></div>`;
  $$("#imt button").forEach(b => b.onclick = () => { IM.type = b.dataset.k; impStep1(); });
  on("#itpl", () => downloadCSV(`rovara-${IM.type}-template.csv`, IMP_TEMPLATES[IM.type]));
  const take = async file => {
    if (!file) return; $("#ierr").textContent = "";
    if (file.size > 12 * 1024 * 1024) return $("#ierr").textContent = "That file is too large (max 12 MB).";
    if (/\.xlsx?$/i.test(file.name)) return $("#ierr").textContent = "Excel files need to be saved as CSV first (File → Save as → CSV).";
    const rows = parseCSV(await file.text());
    if (rows.length < 2) return $("#ierr").textContent = "The file needs a header row and at least one data row.";
    IM.fileName = file.name; IM.headers = rows[0].map(h => h.trim()); IM.data = rows.slice(1); autoMap(); IM.step = 2; viewImport();
  };
  $("#ifile").onchange = e => take(e.target.files[0]);
  const dz = $("#dz"); dz.ondragover = e => { e.preventDefault(); dz.classList.add("over"); }; dz.ondragleave = () => dz.classList.remove("over"); dz.ondrop = e => { e.preventDefault(); dz.classList.remove("over"); take(e.dataTransfer.files[0]); };
  $$("[data-undo]").forEach(b => b.onclick = async () => {
    if (!confirm("Undo this import?\n\nRecords it created are removed, unless someone has already worked on them (those are kept).")) return;
    try { const r = await api(`/import/${b.dataset.undo}/undo`, { method: "POST" }); toast(`Removed ${r.removedDeals} deals and ${r.removedContacts} contacts${r.keptDeals + r.keptContacts ? `. Kept ${r.keptDeals + r.keptContacts} that were already in use.` : ""}`); impStep1(); } catch (e) { toast(e.message); }
  });
}

function impStep2() {
  const fields = IMP_FIELDS[IM.type], sample = i => i >= 0 ? (IM.data[0][i] || "") : "";
  $("#view").innerHTML = `<div class="page"><div class="pagehead"><h1>Import ${IM.type}</h1><span class="pill">${IM.data.length} rows</span><div class="sub">${esc(IM.fileName)}</div></div>${impSteps()}
    <div class="grid2e" style="align-items:start"><div class="panel"><h3>2. Match your columns</h3><div class="hint">We matched what we could. Check each one and change anything that's wrong.</div>
      <table class="tbl"><thead><tr><th>ROVARA field</th><th>Column in your file</th><th>Example</th></tr></thead><tbody>
      ${fields.map(f => `<tr><td><b>${esc(f.label)}</b>${f.req ? " *" : ""}</td><td><select data-f="${f.k}" style="padding:7px 10px"><option value="-1">— not in my file —</option>${IM.headers.map((h, i) => `<option value="${i}" ${IM.map[f.k] === i ? "selected" : ""}>${esc(h || "(blank " + (i + 1) + ")")}</option>`).join("")}</select></td><td class="sub" data-s="${f.k}" style="max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(sample(IM.map[f.k]))}</td></tr>`).join("")}</tbody></table></div>
    <div><div class="panel" style="margin-bottom:16px"><h3>Options</h3>
      <label class="field" style="margin-top:12px"><span>If it already exists</span><select id="o_dup">${IM.type === "contacts" ? `<option value="skip" ${IM.opts.duplicates === "skip" ? "selected" : ""}>Skip it</option><option value="update" ${IM.opts.duplicates === "update" ? "selected" : ""}>Update it with the file's values</option>` : `<option value="skip" ${IM.opts.duplicates !== "allow" ? "selected" : ""}>Skip deals with the same customer and title</option><option value="allow" ${IM.opts.duplicates === "allow" ? "selected" : ""}>Import them anyway</option>`}</select></label>
      ${IM.type === "deals" ? `<label class="check"><input type="checkbox" id="o_cc" ${IM.opts.createContacts ? "checked" : ""}> Create contacts that don't exist yet</label>` : ""}</div>
      <div class="panel"><h3>First rows of your file</h3><div style="overflow:auto;max-height:260px"><table class="tbl" style="font-size:.8rem"><thead><tr>${IM.headers.map(h => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${IM.data.slice(0, 4).map(r => `<tr>${IM.headers.map((h, i) => `<td style="white-space:nowrap;max-width:160px;overflow:hidden;text-overflow:ellipsis">${esc(r[i] || "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div></div></div></div>
    <div class="err" id="ierr" style="margin-top:12px"></div><div style="display:flex;gap:10px;justify-content:space-between;margin-top:14px"><button class="btn" id="iback">Choose a different file</button><button class="btn primary" id="inext">Review import →</button></div></div>`;
  $$("[data-f]").forEach(sel => sel.onchange = () => { IM.map[sel.dataset.f] = Number(sel.value); $(`[data-s="${sel.dataset.f}"]`).textContent = sample(Number(sel.value)); });
  on("#iback", impReset);
  on("#inext", async () => {
    IM.opts.duplicates = $("#o_dup").value; if ($("#o_cc")) IM.opts.createContacts = $("#o_cc").checked;
    const missing = IMP_FIELDS[IM.type].filter(f => f.req && IM.map[f.k] < 0); if (IM.type === "deals" && IM.map.customer_name < 0 && IM.map.customer_email < 0 && IM.map.customer_company < 0) missing.push({ label: "a customer name, company or email" });
    if (missing.length) return $("#ierr").textContent = "Please match: " + missing.map(f => f.label.replace(" *", "")).join(", ");
    const btn = $("#inext"); btn.disabled = true; btn.textContent = "Checking…";
    try { IM.preview = await api("/import/" + IM.type, { method: "POST", body: { rows: buildRows(), mode: "preview", ...IM.opts } }); IM.step = 3; IM.filter = "all"; viewImport(); } catch (e) { $("#ierr").textContent = e.message; btn.disabled = false; btn.textContent = "Review import →"; }
  });
}

function impStep3() {
  const p = IM.preview, sm = p.summary, rows = p.rows, todo = sm.create + sm.update, issues = rows.filter(r => r.action === "error" || r.messages.length);
  const show = IM.filter === "all" ? rows : IM.filter === "errors" ? rows.filter(r => r.action === "error") : IM.filter === "skip" ? rows.filter(r => r.action === "skip") : issues;
  $("#view").innerHTML = `<div class="page"><div class="pagehead"><h1>Import ${IM.type}</h1><span class="pill">${IM.data.length} rows</span><div class="sub">${esc(IM.fileName)}</div></div>${impSteps()}
    <div class="kpis" style="grid-template-columns:repeat(4,1fr)"><div class="kpi"><div class="l">Will be created</div><div class="n" style="color:var(--green)">${sm.create}</div><div class="s">${sm.newContacts ? sm.newContacts + " new contacts too" : "new " + IM.type}</div></div><div class="kpi"><div class="l">Will be updated</div><div class="n">${sm.update}</div><div class="s">existing contacts</div></div><div class="kpi"><div class="l">Skipped</div><div class="n" style="color:var(--amber)">${sm.skip}</div><div class="s">duplicates</div></div><div class="kpi"><div class="l">Has errors</div><div class="n" style="color:${sm.error ? "var(--red)" : "var(--green)"}">${sm.error}</div><div class="s">${sm.error ? "won't be imported" : "none"}</div></div></div>
    <div class="toolbar"><div class="tabs" id="ift" style="margin:0">${[["all", "All rows", rows.length], ["issues", "Needs attention", issues.length], ["errors", "Errors", sm.error], ["skip", "Skipped", sm.skip]].map(([k, l, n]) => `<button data-k="${k}" class="${IM.filter === k ? "on" : ""}">${l} <span class="pill" style="margin-left:4px">${n}</span></button>`).join("")}</div><div class="sp"></div>${issues.length ? `<button class="btn sm" id="irep">Download problem report</button>` : ""}</div>
    <div class="tablewrap" style="max-height:440px;overflow:auto"><table class="tbl"><thead><tr><th style="width:60px">Line</th><th style="width:110px">Result</th><th>Record</th><th>Notes</th></tr></thead><tbody>
    ${show.slice(0, 300).map(r => `<tr><td>${r.line}</td><td><span class="chip ${r.action === "create" ? "good" : r.action === "update" ? "info" : r.action === "skip" ? "warn" : "bad"}">${{ create: "Create", update: "Update", skip: "Skip", error: "Error" }[r.action]}</span></td><td>${esc(r.label)}</td><td class="sub" style="white-space:normal">${r.messages.map(esc).join("<br>")}</td></tr>`).join("") || '<tr><td colspan="4" class="empty">Nothing in this view.</td></tr>'}</tbody></table></div>
    ${show.length > 300 ? `<div class="hint" style="margin-top:6px">Showing the first 300 of ${show.length}.</div>` : ""}
    <div class="err" id="ierr" style="margin-top:12px"></div><div style="display:flex;gap:10px;justify-content:space-between;margin-top:14px"><button class="btn" id="iback">← Back to columns</button>
    <button class="btn primary" id="igo" ${todo ? "" : "disabled"}>Import ${todo} ${todo === 1 ? "record" : "records"}</button></div></div>`;
  $$("#ift button").forEach(b => b.onclick = () => { IM.filter = b.dataset.k; impStep3(); });
  on("#iback", () => { IM.step = 2; viewImport(); });
  on("#irep", () => downloadCSV("import-problems.csv", [["line", "result", "record", "notes"], ...issues.map(r => [r.line, r.action, r.label, r.messages.join("; ")])]));
  on("#igo", async () => {
    const btn = $("#igo"); btn.disabled = true; btn.textContent = "Importing…";
    try { IM.result = await api("/import/" + IM.type, { method: "POST", body: { rows: buildRows(), mode: "commit", fileName: IM.fileName, ...IM.opts } }); IM.step = 4; refreshBell(); viewImport(); } catch (e) { $("#ierr").textContent = e.message; btn.disabled = false; btn.textContent = "Try again"; }
  });
}

function impStep4() {
  const r = IM.result, sm = r.summary;
  $("#view").innerHTML = `<div class="page"><div class="pagehead"><h1>Import finished</h1></div>${impSteps()}
    <div class="panel" style="text-align:center;padding:34px"><div class="okbig">${ic("task")}</div><h2 style="margin:8px 0 4px;color:var(--navy)">${sm.create} ${IM.type} imported</h2>
      <p style="color:var(--muted);margin:0 0 4px">${sm.newContacts ? sm.newContacts + " new contacts created · " : ""}${sm.update} updated · ${sm.skip} skipped · ${sm.error} had errors and were left out</p>
      <p style="color:var(--muted);margin:0 0 20px;font-size:.85rem">Recorded in the audit log. You can undo this for 7 days from the Import page.</p>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap"><a class="btn primary" href="${IM.type === "deals" ? "#/pipeline" : "#/customers"}">View ${IM.type === "deals" ? "pipeline" : "contacts"}</a><button class="btn" id="iundo">Undo this import</button><button class="btn" id="iagain">Import another file</button></div></div></div>`;
  on("#iagain", impReset);
  on("#iundo", async () => { if (!confirm("Undo this import and remove the records it created?")) return; try { const u = await api(`/import/${r.importId}/undo`, { method: "POST" }); toast(`Removed ${u.removedDeals} deals and ${u.removedContacts} contacts`); impReset(); } catch (e) { toast(e.message); } });
}

// ---------- boot ----------
async function boot() {
  const rm = location.hash.match(/^#\/reset\/([a-f0-9]{64})$/); if (rm) return renderReset(rm[1]);
  try { S.user = await api("/me"); } catch { return renderLogin(); }
  S.meta = await api("/meta"); shell(); route();
}
window.addEventListener("hashchange", () => { if (/^#\/reset\//.test(location.hash)) return boot(); $("#overlay").innerHTML = ""; route(); });
boot();
