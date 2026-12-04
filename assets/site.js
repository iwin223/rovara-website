/* ROVARA shared header, footer and form handling.
   CONFIG: set FORM_ENDPOINT to a form service URL (Formspree, Getform, your own API) that accepts JSON POST.
   While it is empty, forms fall back to opening the visitor's email app addressed to CONTACT_EMAIL. */
const CONFIG = {
  FORM_ENDPOINT: "/api/submit",
  CONTACT_EMAIL: "info@rovaraint.com",
  PHONE: "+233 24 507 1299",
  ADDRESS: "Head Office: Accra, Ghana",
  WHATSAPP: "+233245071299"               // shows a WhatsApp button on product pages (international format, digits only matter)
};

// Enquiry basket: lives in the visitor's browser until they send the enquiry.
const RB = {
  key: "rovara_basket",
  get() { try { const a = JSON.parse(localStorage.getItem(this.key) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } },
  set(a) { try { localStorage.setItem(this.key, JSON.stringify(a)); } catch {} this.badge(); },
  add(it, n) { const a = this.get(), f = a.find(x => x.sku === it.sku); if (f) f.qty += n || 1; else a.push({ sku: it.sku, name: it.name, img: it.img || "", slug: it.slug || "", qty: n || 1 }); this.set(a); },
  setQty(sku, n) { const a = this.get(); const f = a.find(x => x.sku === sku); if (f) f.qty = Math.max(1, Math.min(100000, Math.round(n) || 1)); this.set(a); },
  remove(sku) { this.set(this.get().filter(x => x.sku !== sku)); },
  clear() { this.set([]); },
  count() { return this.get().reduce((s, x) => s + x.qty, 0); },
  badge() { document.querySelectorAll(".bk").forEach(e => { const n = this.get().length; e.textContent = n; e.style.display = n ? "inline-block" : "none"; }); }
};

// a plain item is [file, label]; a group is [label, [[file, label, short description], ...]] and becomes a dropdown.
// No "Home" link: the logo already goes home. "My Enquiry" is the button at the end.
const NAV = [
  ["Services", [["motors.html","Motors","Vehicles, EVs, trucks and imports"],["homes.html","Homes","Prefab, modular and container homes"],["trading.html","Trading","Machinery, equipment and procurement"]]],
  ["catalogue.html","Catalogue"],
  ["about.html","About Us"],
  ["Partner With Us", [["partnerships.html","Strategic Partnerships","Manufacturers, logistics, banks and more"],["supplier.html","Become a Supplier","Sell or supply goods to ROVARA"],["investor.html","Investor Relations","Investment enquiries"]]],
  ["contact.html","Contact"],
  ["track.html","Track Order"]
];

(function(){
  const page = (location.pathname.split("/").pop() || "index.html");
  const links = NAV.map(([h,t])=>{
    if (Array.isArray(t)) { // dropdown group
      const on = t.some(([x])=>x===page);
      return `<li class="has-sub${on?' on':''}"><button type="button" class="sub-toggle${on?' active':''}" aria-expanded="false" aria-haspopup="true">${h}</button><ul class="sub">${t.map(([x,y,d])=>`<li><a href="${x}" class="${x===page?'active':''}">${y}${d?`<small>${d}</small>`:""}</a></li>`).join("")}</ul></li>`;
    }
    return `<li><a href="${h}" class="${h===page?'active':''}">${t}</a></li>`;
  }).join("");
  document.getElementById("site-header").innerHTML = `
  <header class="site-header"><div class="wrap nav">
    <a class="logo" href="index.html" aria-label="ROVARA International Ltd – home"><img src="assets/brand/logo-header.png" alt="ROVARA International Ltd"></a>
    <button class="burger" aria-label="Menu" aria-expanded="false">Menu ☰</button>
    <ul class="menu">${links}<li><a class="cta ${page==='enquiry.html'?'active':''}" href="enquiry.html">My Enquiry <span class="bk" style="display:none"></span></a></li></ul>
  </div></header>`;
  RB.badge();
  const burger = document.querySelector(".burger"), menu = document.querySelector(".menu");
  burger.onclick = () => { const o = menu.classList.toggle("open"); burger.setAttribute("aria-expanded", o); };
  // dropdowns: open on click/tap (hover also works on desktop through CSS); close on outside click or Escape
  const closeSubs = except => menu.querySelectorAll(".has-sub").forEach(li => { if (li !== except) { li.classList.remove("open"); li.querySelector(".sub-toggle").setAttribute("aria-expanded", "false"); } });
  menu.querySelectorAll(".sub-toggle").forEach(b => b.onclick = e => { e.stopPropagation(); const li = b.parentElement, o = !li.classList.contains("open"); closeSubs(li); li.classList.toggle("open", o); b.setAttribute("aria-expanded", o); });
  document.addEventListener("click", e => { if (!e.target.closest(".has-sub")) closeSubs(); });
  document.addEventListener("keydown", e => { if (e.key === "Escape") closeSubs(); });

  document.getElementById("site-footer").innerHTML = `
  <footer class="site-footer"><div class="wrap">
    <div class="foot">
      <div><a class="logo plate" href="index.html" aria-label="ROVARA International Ltd – home"><img src="assets/brand/logo-header.png" alt="ROVARA International Ltd"></a>
        <p style="margin-top:14px">Bringing smiles to every home and business.</p></div>
      <div><h4>Services</h4><a href="motors.html">ROVARA Motors</a><a href="homes.html">ROVARA Homes</a><a href="trading.html">ROVARA Trading</a></div>
      <div><h4>Partner With Us</h4><a href="partnerships.html">Strategic Partnerships</a><a href="supplier.html">Become a Supplier</a><a href="investor.html">Investor Relations</a></div>
      <div><h4>Company</h4><a href="about.html">About Us</a><a href="faq.html">FAQ</a><a href="contact.html">Contact Us</a><a href="catalogue.html">Online Catalogue</a><a href="enquiry.html">My Enquiry</a><a href="track.html">Track My Order</a></div>
      <div><h4>Contact</h4><a href="mailto:${CONFIG.CONTACT_EMAIL}">${CONFIG.CONTACT_EMAIL}</a><a href="tel:${CONFIG.PHONE.replace(/\s/g,'')}">${CONFIG.PHONE}</a><span class="small" style="color:var(--muted)">${CONFIG.ADDRESS}</span></div>
    </div>
    <div class="copy">© ${new Date().getFullYear()} ROVARA International Ltd. All rights reserved.</div>
  </div></footer>`;

  // contact details written into a page come from CONFIG, so there is one place to change them
  document.querySelectorAll("[data-contact]").forEach(a => {
    const k = a.dataset.contact;
    if (k === "phone") { a.textContent = CONFIG.PHONE; a.href = "tel:" + CONFIG.PHONE.split(" ").join(""); }
    if (k === "email") { a.textContent = CONFIG.CONTACT_EMAIL; a.href = "mailto:" + CONFIG.CONTACT_EMAIL; }
    if (k === "whatsapp" && CONFIG.WHATSAPP) a.href = "https://wa.me/" + CONFIG.WHATSAPP.split("+").join("").split(" ").join("");
  });

  // forms
  document.querySelectorAll("form[data-form]").forEach(form=>{
    form.addEventListener("submit", async e=>{
      e.preventDefault();
      if (form.querySelector(".hp input")?.value) return; // honeypot
      const data = Object.fromEntries(new FormData(form).entries());
      delete data.website;
      const type = form.dataset.form;
      const box = form.querySelector(".notice");
      const btn = form.querySelector("button[type=submit]");
      const show = (msg)=>{ box.textContent = msg; box.classList.add("show"); box.scrollIntoView({block:"nearest",behavior:"smooth"}); };
      if (CONFIG.FORM_ENDPOINT) {
        btn.disabled = true;
        try {
          const r = await fetch(CONFIG.FORM_ENDPOINT,{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({form:type,...data})});
          if (!r.ok) throw new Error(r.status);
          form.reset(); show("Thank you. Your submission has been received and our team will respond shortly.");
        } catch { show("Sorry, we could not send your submission. Please try again or email " + CONFIG.CONTACT_EMAIL + "."); }
        btn.disabled = false;
      } else {
        const body = Object.entries(data).map(([k,v])=>`${k}: ${v}`).join("\n");
        location.href = `mailto:${CONFIG.CONTACT_EMAIL}?subject=${encodeURIComponent("ROVARA – "+type)}&body=${encodeURIComponent(body)}`;
        show("Your email app should open with your details ready to send. If it does not, email " + CONFIG.CONTACT_EMAIL + " directly.");
      }
    });
  });
})();

// scroll reveal
(function(){
  const els=document.querySelectorAll(".card,.stats>div,.cta-band,.split>*,.photo");
  if(!("IntersectionObserver" in window)){return}
  const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){e.target.classList.add("in");io.unobserve(e.target)}}),{threshold:.12});
  els.forEach((el,i)=>{el.classList.add("rv");el.style.transitionDelay=(i%4)*70+"ms";io.observe(el)});
})();
