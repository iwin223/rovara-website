/* ROVARA catalogue page + enquiry basket page. Uses RB (basket) from site.js. */
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const avCls = a => a === "In stock" ? "in" : a === "On order" ? "on" : "mto";

(function catalogue() {
  const grid = document.getElementById("grid"); if (!grid) return;
  const $ = id => document.getElementById(id), PAGE = 24, DIVS = ["Motors", "Homes", "Technology", "Trading"];
  const sp = new URLSearchParams(location.search);
  const S = { division: DIVS.includes(sp.get("division")) ? sp.get("division") : "", category: sp.get("category") || "", q: "", sort: "", offset: 0, facets: null };

  const card = p => `<div class="pcard"><a href="product/${esc(p.slug)}" class="pimg">${p.images[0] ? `<img src="${esc(p.images[0])}" alt="${esc(p.name)}" loading="lazy">` : "<span>Photo coming soon</span>"}</a>
    <div class="pbody"><div class="pcat">${esc(p.category || p.division || "")}</div><h3><a href="product/${esc(p.slug)}">${esc(p.name)}</a></h3>${p.summary ? `<p class="psum">${esc(p.summary)}</p>` : ""}
    <div class="pmeta"><b>${esc(p.price_label)}</b><span class="pav a-${avCls(p.availability)}">${esc(p.availability)}</span></div>
    <button class="btn sm" data-add="${esc(p.sku)}" data-name="${esc(p.name)}" data-img="${esc(p.images[0] || "")}" data-slug="${esc(p.slug)}">Add to enquiry</button></div></div>`;

  function drawTabs() {
    const counts = {}; (S.facets || []).forEach(f => counts[f.division] = (counts[f.division] || 0) + f.n);
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    $("c-div").innerHTML = [["", "All", total], ...DIVS.filter(d => counts[d]).map(d => [d, d, counts[d]])].map(([k, l, n]) => `<button data-d="${k}" class="${S.division === k ? "on" : ""}">${l} <span>${n}</span></button>`).join("");
    $("c-div").querySelectorAll("button").forEach(b => b.onclick = () => { S.division = b.dataset.d; S.category = ""; load(true); });
    const cats = [...new Set((S.facets || []).filter(f => !S.division || f.division === S.division).map(f => f.category).filter(Boolean))].sort();
    $("c-cat").innerHTML = '<option value="">All categories</option>' + cats.map(c => `<option ${c === S.category ? "selected" : ""}>${esc(c)}</option>`).join("");
  }
  async function load(reset) {
    if (reset) S.offset = 0;
    const p = new URLSearchParams({ limit: PAGE, offset: S.offset }); if (S.division) p.set("division", S.division); if (S.category) p.set("category", S.category); if (S.q) p.set("q", S.q); if (S.sort) p.set("sort", S.sort);
    let r; try { r = await (await fetch("/api/public/catalog?" + p)).json(); } catch { $("c-count").textContent = "The catalogue could not be loaded. Please try again."; return; }
    S.facets = r.facets; if (reset) grid.innerHTML = "";
    grid.insertAdjacentHTML("beforeend", r.items.map(card).join("")); S.offset += r.items.length;
    $("c-count").textContent = r.total ? `${r.total} item${r.total === 1 ? "" : "s"}` : ""; $("c-empty").hidden = r.total > 0; $("c-more").hidden = S.offset >= r.total; drawTabs();
    const url = new URL(location.href); S.division ? url.searchParams.set("division", S.division) : url.searchParams.delete("division"); S.category ? url.searchParams.set("category", S.category) : url.searchParams.delete("category"); history.replaceState(null, "", url);
  }
  grid.addEventListener("click", e => { const b = e.target.closest("[data-add]"); if (!b) return; RB.add({ sku: b.dataset.add, name: b.dataset.name, img: b.dataset.img, slug: b.dataset.slug }, 1); b.textContent = "Added ✓"; b.classList.add("done"); setTimeout(() => { b.textContent = "Add more"; b.classList.remove("done"); }, 1400); });
  let t; $("c-q").oninput = e => { clearTimeout(t); t = setTimeout(() => { S.q = e.target.value.trim(); load(true); }, 300); };
  $("c-cat").onchange = e => { S.category = e.target.value; load(true); };
  $("c-sort").onchange = e => { S.sort = e.target.value; load(true); };
  $("c-more").onclick = () => load(false);
  load(true);
})();

(function enquiry() {
  const list = document.getElementById("enq-list"), form = document.getElementById("enq-form"); if (!list || !form) return;
  const box = form.querySelector(".notice");
  function draw() {
    const items = RB.get();
    list.innerHTML = items.length ? `<div class="blist">${items.map(i => `<div class="brow"><div class="bimg">${i.img ? `<img src="${esc(i.img)}" alt="">` : ""}</div><div class="bname">${i.slug ? `<a href="product/${esc(i.slug)}">${esc(i.name)}</a>` : esc(i.name)}<div class="small">${esc(i.sku)}</div></div><label class="bq">Qty <input type="number" min="1" value="${i.qty}" data-q="${esc(i.sku)}"></label><button class="bx" data-x="${esc(i.sku)}" aria-label="Remove ${esc(i.name)}">×</button></div>`).join("")}</div>`
      : `<div class="cempty"><h3>Your enquiry list is empty</h3><p>You can <a href="catalogue.html"><b>browse the catalogue</b></a> to add items, or just write what you need below.</p></div>`;
    document.getElementById("div-wrap").style.display = items.length ? "none" : "";
    document.getElementById("msg-label").textContent = items.length ? "Anything to add? (optional)" : "What do you need? *";
    document.getElementById("message").required = !items.length;
    list.querySelectorAll("[data-q]").forEach(i => i.onchange = () => { RB.setQty(i.dataset.q, Number(i.value)); draw(); });
    list.querySelectorAll("[data-x]").forEach(b => b.onclick = () => { RB.remove(b.dataset.x); draw(); });
  }
  draw();
  form.addEventListener("submit", async e => {
    e.preventDefault(); if (form.querySelector(".hp input").value) return;
    const data = Object.fromEntries(new FormData(form).entries()); delete data.website; const btn = form.querySelector("button[type=submit]");
    const show = m => { box.textContent = m; box.classList.add("show"); box.scrollIntoView({ block: "nearest", behavior: "smooth" }); };
    btn.disabled = true;
    try {
      const r = await fetch("/api/submit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ form: "Catalogue Enquiry", ...data, basket: JSON.stringify(RB.get().map(x => ({ sku: x.sku, qty: x.qty }))) }) });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || r.status); }
      RB.clear(); form.hidden = true; list.hidden = true; document.getElementById("enq-done").hidden = false; window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (er) { show("Sorry, we could not send your enquiry (" + er.message + "). Please try again or email " + CONFIG.CONTACT_EMAIL + "."); }
    btn.disabled = false;
  });
})();
