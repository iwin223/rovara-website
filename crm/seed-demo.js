// Fills the CRM with clearly-labelled DEMO data so the dashboard has something to show.
//   npm run seed                            add demo data
//   node --env-file=.env crm/seed-demo.js --reset   remove ALL demo data (real data is untouched)
const { pool, q, one, run, init, STAGES } = require("./db");
const L = require("./finance/ledger"), FO = require("./finance/ops");

(async () => {
  await init();
  if (process.argv.includes("--reset")) {
    // finance demo rows first (invoices/receipts/bills reference journals)
    await run("UPDATE fin_bills SET po_id=NULL WHERE po_id IN (SELECT id FROM purchase_orders WHERE is_demo)"); await run("UPDATE fin_invoices SET order_id=NULL WHERE order_id IN (SELECT id FROM orders WHERE is_demo)");
    await run("DELETE FROM purchase_orders WHERE is_demo"); await run("DELETE FROM orders WHERE is_demo"); for (const x of await q("SELECT id FROM products WHERE is_demo")) require("fs").rmSync(require("path").join(require("./catalog").UP, String(x.id)), { recursive: true, force: true }); await run("DELETE FROM products WHERE is_demo");
    await run("DELETE FROM fin_credit_refunds WHERE is_demo"); await run("DELETE FROM fin_credit_allocations WHERE credit_note_id IN (SELECT id FROM fin_credit_notes WHERE is_demo)"); await run("DELETE FROM fin_credit_notes WHERE is_demo");
    await run("DELETE FROM fin_supplier_refunds WHERE is_demo"); await run("DELETE FROM fin_supplier_credit_allocations WHERE credit_id IN (SELECT id FROM fin_supplier_credits WHERE is_demo)"); await run("DELETE FROM fin_supplier_credits WHERE is_demo");
    await run("DELETE FROM fin_allocations WHERE receipt_id IN (SELECT id FROM fin_receipts WHERE is_demo) OR invoice_id IN (SELECT id FROM fin_invoices WHERE is_demo)");
    await run("DELETE FROM fin_receipts WHERE is_demo"); await run("DELETE FROM fin_invoices WHERE is_demo");
    await run("DELETE FROM fin_bill_payments WHERE is_demo"); await run("DELETE FROM fin_bills WHERE is_demo");
    await run("UPDATE fin_lines SET recon_id=NULL WHERE journal_id IN (SELECT id FROM fin_journals WHERE is_demo)");
    await run("DELETE FROM fin_journals WHERE is_demo AND reversed_of IS NOT NULL"); await run("DELETE FROM fin_journals WHERE is_demo");
    await run("DELETE FROM activities WHERE deal_id IN (SELECT id FROM deals WHERE is_demo) OR customer_id IN (SELECT id FROM customers WHERE is_demo)");
    await run("DELETE FROM deals WHERE is_demo"); await run("DELETE FROM customers WHERE is_demo"); await run("DELETE FROM users WHERE is_demo");
    console.log("Demo data removed."); return pool.end();
  }
  if ((await one("SELECT COUNT(*) c FROM deals WHERE is_demo")).c) { console.log("Demo data already present. Run with --reset first to rebuild."); return pool.end(); }

  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pick = a => a[Math.floor(rnd() * a.length)];
  const iso = ms => new Date(ms).toISOString();
  const DAY = 864e5, T = Date.now();

  const users = [];
  for (const [i, n] of ["Ama Mensah", "Kofi Boateng", "Zainab Yusuf"].entries())
    users.push((await one("INSERT INTO users(name,email,pass_hash,role,is_demo) VALUES($1,$2,'!','sales',true) RETURNING id", [n, `demo${i}@demo.invalid`])).id);
  const admin = (await one("SELECT id FROM users WHERE NOT is_demo ORDER BY id LIMIT 1"))?.id;
  const owners = admin ? [...users, admin] : users;

  const names = ["Harper Realty", "Scotfind Ltd", "Acme Logistics", "Dontechi Group", "Groovestreet Co", "Zoomit Stores", "Bioplex Pharma", "Mario Constructions", "Blackzim Traders", "Konmatrix Ltd", "Sunrise Schools", "Atlas Transport", "Kente Hotels", "Volta Farms", "Savanna Telecom", "Lagoon Builders", "Goldcoast Motors", "Meridian Foods", "Pinnacle Mining", "Oasis Clinics", "Harmattan Retail", "Palmgrove Estates", "Riverbend Church", "Nova Offices"];
  const people = ["Kwame A.", "Efua D.", "Yaw O.", "Abena K.", "Samuel T.", "Naa L.", "Ibrahim S.", "Esi N.", "Daniel M.", "Grace P.", "Joseph B.", "Linda F."];
  const countries = ["Ghana", "Nigeria", "Kenya", "Côte d'Ivoire", "Togo", "Senegal", "Tanzania"];
  const sources = ["Website", "Website", "Referral", "WhatsApp", "Phone", "Email", "Social media", "Trade show"];
  const CATS = { Motors: [["Cars", 18000, 90000], ["Trucks", 40000, 180000], ["Buses", 60000, 220000], ["Motorcycles", 1500, 9000], ["Tricycles", 2500, 12000], ["Machinery", 35000, 260000]], Homes: [["Prefabricated house", 12000, 90000], ["Traditional property", 60000, 340000]], Technology: [["Phones", 3000, 30000], ["Laptops", 4000, 45000], ["Electronics", 2500, 28000]], Trading: [["International sourcing", 8000, 120000], ["General merchandise", 5000, 70000]] };
  const divW = ["Motors", "Motors", "Motors", "Homes", "Technology", "Technology", "Trading", "Trading"];
  const lostWhy = ["Price too high", "Chose a competitor", "No response", "Budget cut", "Timeline too long"];

  const custIds = [];
  for (const [i, n] of names.entries())
    custIds.push((await one("INSERT INTO customers(name,company,email,phone,country,type,source,is_demo,created_at) VALUES($1,$2,$3,$4,$5,'customer',$6,true,$7) RETURNING id",
      [people[i % people.length], n, `contact${i}@demo.invalid`, "+000 000 000 0" + String(10 + i), pick(countries), pick(sources), iso(T - rnd() * 170 * DAY)])).id);

  const addAct = (deal, cust, user, type, text, at) => run("INSERT INTO activities(deal_id,customer_id,user_id,type,text,created_at) VALUES($1,$2,$3,$4,$5,$6)", [deal, cust, user, type, text, iso(at)]);

  for (let n = 0; n < 62; n++) {
    const division = pick(divW), [category, lo, hi] = pick(CATS[division]);
    const cust = pick(custIds), owner = rnd() < .1 ? null : pick(owners);
    const age = Math.floor(rnd() * 165), created = T - age * DAY;
    const maxIdx = Math.min(8, Math.floor((age / 165) * 9 + rnd() * 3.5));
    const idx = rnd() < .12 ? Math.min(maxIdx, 3) : maxIdx;
    const lost = idx <= 3 && age > 20 && rnd() < .22;
    const value = Math.round((lo + rnd() * (hi - lo)) / 50) * 50, qty = Math.max(1, Math.round(rnd() * 6));
    const stage = STAGES[idx].id;
    const stageAt = created + Math.min(age - 1, idx * (2 + rnd() * 5)) * DAY;
    const confirmed = idx >= 4 ? created + (8 + rnd() * 18) * DAY : null;
    const delivered = idx === 8 ? Math.min(T - DAY, Math.max(confirmed + 12 * DAY, stageAt)) : null;
    const eta = idx >= 5 && idx < 8 ? new Date(T + (rnd() * 40 - 8) * DAY).toISOString().slice(0, 10) : null;
    const exp = new Date(T + (rnd() * 70 - 5) * DAY).toISOString().slice(0, 10);
    const id = (await one(`INSERT INTO deals(title,customer_id,division,category,quantity,value,stage,max_stage,status,lost_reason,owner_id,expected_close,source,details,shipment_ref,carrier,eta,is_demo,stage_changed_at,confirmed_at,delivered_at,closed_at,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,true,$18,$19,$20,$21,$22) RETURNING id`, [
      `${qty} × ${category.toLowerCase()} – ${names[custIds.indexOf(cust)]}`, cust, division, category, qty, value, stage, lost ? Math.min(idx, 3) : idx, lost ? "lost" : "open", lost ? pick(lostWhy) : null, owner,
      exp, pick(sources), `Demo enquiry for ${qty} × ${category}.`, idx >= 6 ? "SH-" + (10000 + n * 37) : null, idx >= 6 ? pick(["Maersk", "MSC", "CMA CGM", "DHL Freight"]) : null, eta,
      iso(lost ? created + 6 * DAY : stageAt), confirmed && iso(confirmed), delivered && iso(delivered), (lost || delivered) ? iso(delivered || stageAt) : null, iso(created)])).id;
    await addAct(id, cust, null, "created", "Deal created from " + pick(sources).toLowerCase(), created);
    for (let s = 1; s <= idx; s++) await addAct(id, cust, owner, "stage", `Stage: ${STAGES[s - 1].name} → ${STAGES[s].name}`, created + (s * (age / (idx + 1))) * DAY * .9);
    const k = Math.floor(rnd() * 4);
    for (let j = 0; j < k; j++) await addAct(id, cust, owner, pick(["note", "call", "email", "meeting"]), pick(["Customer asked for updated pricing.", "Discussed specifications and delivery timeline.", "Sent quotation by email.", "Followed up by phone, awaiting decision.", "Site visit arranged.", "Confirmed payment terms."]), T - rnd() * Math.min(age, 28) * DAY);
    if (lost) await addAct(id, cust, owner, "lost", "Marked lost: " + pick(lostWhy), created + 9 * DAY);
    if (idx >= 2 && !lost) {
      const ratio = 0.68 + rnd() * 0.17, unit = Math.round(value / qty * 100) / 100, total = Math.round(unit * qty * 100) / 100;
      const accepted = idx >= 4, sentAt = created + Math.min(age - 1, 4) * DAY;
      const qid = (await one(`INSERT INTO quotes(deal_id,status,token,valid_until,deposit_pct,terms,subtotal,total,created_by,created_at,sent_at,accepted_at,is_demo)
        VALUES($1,$2,$3,$4,50,'Prices are valid for the period shown. Delivery times depend on supplier availability and shipping schedules.',$5,$5,$6,$7,$8,$9,true) RETURNING id`,
        [id, accepted ? "accepted" : "sent", require("crypto").randomBytes(24).toString("hex"), new Date(T + 14 * DAY).toISOString().slice(0, 10), total, owner, iso(created + DAY), iso(sentAt), accepted ? iso(confirmed) : null])).id;
      await run("INSERT INTO quote_items(quote_id,position,description,qty,unit_price,unit_cost) VALUES($1,1,$2,$3,$4,$5)", [qid, `${category} – ${names[custIds.indexOf(cust)]} order`, qty, unit, Math.round(unit * ratio * 100) / 100]);
      await run("UPDATE deals SET value=$1 WHERE id=$2", [total, id]);
      if (accepted) {
        const payDay = ms => new Date(ms).toISOString().slice(0, 10), methods = ["Bank transfer", "Bank transfer", "Mobile money", "Cheque", "Card"];
        if (rnd() < .9) await run("INSERT INTO payments(deal_id,amount,method,reference,paid_on,is_demo) VALUES($1,$2,$3,$4,$5,true)", [id, Math.round(total * .5 * 100) / 100, pick(methods), "DEP-" + (1000 + n), payDay(confirmed + DAY)]);
        if (idx >= 6 && rnd() < .65) await run("INSERT INTO payments(deal_id,amount,method,reference,paid_on,is_demo) VALUES($1,$2,$3,$4,$5,true)", [id, Math.round(total * .5 * 100) / 100, pick(methods), "BAL-" + (2000 + n), payDay(Math.min(T, confirmed + 12 * DAY))]);
        if (idx >= 5) {
          await run("INSERT INTO deal_costs(deal_id,category,description,amount,incurred_on,is_demo) VALUES($1,'Supplier / purchase','Supplier invoice',$2,$3,true)", [id, Math.round(total * ratio * 100) / 100, payDay(confirmed + 2 * DAY)]);
          await run("INSERT INTO deal_costs(deal_id,category,description,amount,incurred_on,is_demo) VALUES($1,'Freight & shipping','Freight',$2,$3,true)", [id, Math.round(total * (0.03 + rnd() * .04) * 100) / 100, payDay(confirmed + 5 * DAY)]);
          if (idx >= 7) await run("INSERT INTO deal_costs(deal_id,category,description,amount,incurred_on,is_demo) VALUES($1,'Customs & duty','Duty and clearing',$2,$3,true)", [id, Math.round(total * (0.02 + rnd() * .04) * 100) / 100, payDay(confirmed + 9 * DAY)]);
        }
      }
    }
    if (!lost && idx >= 5) {
      const mode = pick(["Sea freight", "Sea freight", "Air freight", "Road"]), origins = ["Shanghai, China", "Dubai, UAE", "Hamburg, Germany", "Yokohama, Japan", "Guangzhou, China", "Istanbul, Türkiye"], dests = ["Tema Port, Ghana", "Lagos (Apapa), Nigeria", "Mombasa, Kenya", "Abidjan, Côte d'Ivoire"];
      const dayOf = k => new Date(confirmed + k * DAY).toISOString().slice(0, 10);
      await run("UPDATE deals SET ship_mode=$1, ship_origin=$2, ship_destination=$3, ship_vessel=$4, etd=$5 WHERE id=$6", [mode, pick(origins), pick(dests), mode === "Sea freight" ? pick(["MSC Aurora", "Maersk Elba", "CMA CGM Tage", "ONE Harmony"]) : null, dayOf(7), id]);
      const evs = [["supplier_ordered", 2, null]]; if (idx >= 5) evs.push(["goods_ready", 6, "Supplier warehouse"]);
      if (idx >= 6) evs.push(["shipped", 8, "Origin port"]); if (idx >= 7) evs.push(["port_dest", 26, "Destination port"], ["customs_started", 27, null]);
      if (idx >= 8) evs.push(["customs_cleared", 30, null], ["out_for_delivery", 31, null], ["delivered", 32, null]);
      for (const [type, off, loc] of evs) if (confirmed + off * DAY <= T) await run("INSERT INTO shipment_events(deal_id,type,location,occurred_on,is_demo) VALUES($1,$2,$3,$4,true)", [id, type, loc, dayOf(off)]);
    }
    if (!lost && idx < 8 && rnd() < .7) {
      const titles = idx < 4 ? ["Send updated quotation", "Call to discuss specifications", "Follow up on pending decision", "Share product photos"] : ["Confirm deposit received", "Chase supplier for shipping date", "Prepare customs documents", "Update customer on delivery ETA"];
      const dd = new Date(T + Math.floor(rnd() * 17 - 6) * DAY), ds = `${dd.getFullYear()}-${String(dd.getMonth() + 1).padStart(2, "0")}-${String(dd.getDate()).padStart(2, "0")}`;
      await run("INSERT INTO tasks(title,deal_id,assignee_id,due_date,is_demo) VALUES($1,$2,$3,$4,true)", [pick(titles), id, owner, ds]);
    }
  }
  // ---- finance: capital, invoices/receipts/bills from the CRM money above, supplier payments and monthly running costs
  await L.ensureChart();
  const iso10 = ms => new Date(ms).toISOString().slice(0, 10);
  await L.tx(async db => {
    await L.post(db, { date: iso10(T - 215 * DAY), memo: "Owner's capital introduced", source: "opening", isDemo: true, lines: [{ account: "bank", debit: 300000 }, { account: "momo", debit: 15000 }, { account: "cash", debit: 5000 }, { account: "capital", credit: 320000 }] });
    await FO.backfill(db, null, {});
    for (const b of await db.q("SELECT * FROM fin_bills WHERE is_demo AND status='open' ORDER BY bill_date")) {
      const payDate = new Date(new Date(b.bill_date).getTime() + 12 * DAY); if (payDate.getTime() > T - 2 * DAY || rnd() < .15) continue;
      await FO.payBill(db, b.id, { amount_c: b.total_c, date: iso10(payDate.getTime()), method: "Bank transfer", reference: "PAY-" + (3000 + b.id) }, null, { isDemo: true });
    }
    // credit notes: price adjustments on some open invoices, two paid invoices credited and half refunded; two supplier credits
    const openInv = await db.q("SELECT * FROM fin_invoices WHERE is_demo AND status IN ('issued','part_paid') ORDER BY id");
    for (const [i, inv] of openInv.entries()) {
      if (i % 6 !== 2) continue; const d = new Date(new Date(inv.issue_date).getTime() + 9 * DAY); if (d.getTime() > T - DAY) continue;
      const unit = Math.round(inv.subtotal_c / 100 * (0.04 + rnd() * 0.04)); if (unit <= 0) continue;
      const id = await FO.createCreditNote(db, { invoice_id: inv.id, reason: pick(["Price adjustment", "Damaged or faulty goods", "Goodwill discount"]), issue_date: iso10(d.getTime()), items: [{ description: "Credit to customer", qty: 1, unit_price: unit }] }, null, { isDemo: true });
      await FO.issueCreditNote(db, id, null, { date: iso10(d.getTime()), isDemo: true });
    }
    for (const inv of (await db.q("SELECT * FROM fin_invoices WHERE is_demo AND status='paid' ORDER BY id")).slice(0, 2)) {
      const d = new Date(new Date(inv.issue_date).getTime() + 25 * DAY); if (d.getTime() > T - DAY) continue; const unit = Math.round(inv.subtotal_c / 100 * 0.05);
      const id = await FO.createCreditNote(db, { invoice_id: inv.id, reason: "Returned goods", issue_date: iso10(d.getTime()), items: [{ description: "Goods returned", qty: 1, unit_price: unit }] }, null, { isDemo: true });
      await FO.issueCreditNote(db, id, null, { date: iso10(d.getTime()), isDemo: true });
      await FO.refundCreditNote(db, id, { amount_c: Math.floor((await FO.cnBalance(db, id)).balance / 2), date: iso10(d.getTime() + 2 * DAY), method: "Bank transfer", reference: "RF-" + id }, null, { isDemo: true });
    }
    const dBills = await db.q("SELECT * FROM fin_bills WHERE is_demo ORDER BY id");
    const bOpen = dBills.find(b => b.status === "open" && new Date(b.bill_date).getTime() < T - 12 * DAY), bPaid = dBills.find(b => b.status === "paid");
    for (const [b, doRefund] of [[bOpen, false], [bPaid, true]]) {
      if (!b) continue; const d = new Date(new Date(b.bill_date).getTime() + 8 * DAY); if (d.getTime() > T - DAY) continue;
      const line = await db.one("SELECT account_id FROM fin_bill_lines WHERE bill_id=$1 ORDER BY id LIMIT 1", [b.id]);
      const sid = await FO.createSupplierCredit(db, { bill_id: b.id, reason: doRefund ? "Rebate for volume" : "Damaged goods", date: iso10(d.getTime()), lines: [{ account_id: line.account_id, amount_c: Math.round(b.total_c * 0.05), description: doRefund ? "Volume rebate" : "Damaged items" }] }, null, { isDemo: true });
      if (doRefund) await FO.supplierCreditRefund(db, sid, { amount_c: Math.floor((await FO.scBalance(db, sid)).balance / 2), date: iso10(d.getTime() + 5 * DAY), method: "Bank transfer", reference: "SRF-" + sid }, null, { isDemo: true });
    }
    // sweep mobile money into the main bank account twice a month
    for (let m = 7; m >= 0; m--) for (const dayNo of [5, 20]) {
      const d = new Date(); d.setDate(dayNo); d.setMonth(d.getMonth() - m); if (d.getTime() > T) continue; const dt = iso10(d.getTime());
      const mo = await db.one("SELECT COALESCE(SUM(l.debit_c-l.credit_c),0)::bigint b FROM fin_lines l JOIN fin_journals j ON j.id=l.journal_id JOIN fin_accounts a ON a.id=l.account_id WHERE a.system_key='momo' AND j.jdate<=$1", [dt]);
      if (mo.b > 2500000) await FO.transfer(db, { from_id: (await L.acct(db, "momo")).id, to_id: (await L.acct(db, "bank")).id, amount_c: mo.b - 1500000, date: dt, memo: "Cash out mobile money" }, null, { isDemo: true });
    }
    for (let m = 7; m >= 0; m--) {
      const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - m);
      const day = k => { const x = new Date(d.getFullYear(), d.getMonth(), k); return x.getTime() > T ? null : iso10(x.getTime()); };
      const costs = [["exp_salaries", 17000 + Math.round(rnd() * 2500), 28, "Staff salaries"], ["exp_rent", 4500, 1, "Office and yard rent"], ["exp_utilities", 900 + Math.round(rnd() * 500), 12, "Power and internet"], ["exp_marketing", 1800 + Math.round(rnd() * 3500), 15, "Online ads and trade listings"],
        ["exp_office", 500 + Math.round(rnd() * 600), 9, "Stationery and supplies"], ["exp_vehicle", 1300 + Math.round(rnd() * 900), 20, "Fuel and servicing"], ["exp_bank", 90 + Math.round(rnd() * 90), 27, "Bank charges"]];
      if (rnd() < .4) costs.push(["exp_professional", 700 + Math.round(rnd() * 900), 18, "Accounting and legal"]);
      for (const [acc, amt, dd, memo] of costs) { const dt = day(dd); if (dt) await FO.spend(db, { account: acc, amount: amt, date: dt, method: "Bank transfer", payee: memo, memo }, null, { isDemo: true }); }
    }
  });
  // ---- order management: products and stock, orders from confirmed deals, purchase orders, deliveries
  {
    const prods = [["LAP-HP15", "HP ProBook 15 laptop", "Technology", "Laptops", 640, 520, true, 12, 18], ["LAP-DL14", "Dell Latitude 14 laptop", "Technology", "Laptops", 710, 590, true, 10, 4], ["PRN-LJ4", "HP LaserJet Pro printer", "Technology", "Printers", 320, 255, true, 5, 9],
      ["TYT-HIL", "Toyota Hilux 2.8 D-4D", "Motors", "Pickups", 31500, 27800, false, 0, 0], ["TYT-COR", "Toyota Corolla 2019", "Motors", "Sedans", 13800, 11900, false, 0, 0], ["CEM-42", "Cement 42.5R (50kg bag)", "Trading", "Building materials", 11, 8.6, true, 800, 2400],
      ["RBR-12", "Reinforcement bar 12mm", "Trading", "Building materials", 9.4, 7.5, true, 600, 1500], ["TIL-60", "Porcelain tiles 60x60 (box)", "Homes", "Finishes", 24, 17.5, true, 200, 350], ["SOL-5K", "5kW solar kit", "Homes", "Energy", 3900, 3150, true, 3, 2], ["GEN-20", "20kVA diesel generator", "Trading", "Power", 7800, 6500, false, 0, 0]];
    const pid = {};
    for (const [sku, name, division, category, price, cost, track, reorder, open] of prods) {
      pid[sku] = (await one("INSERT INTO products(sku,name,division,category,default_price,default_cost,track_stock,reorder_level,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8,true) RETURNING id", [sku, name, division, category, price, cost, track, reorder])).id;
      if (track && open) await run("INSERT INTO stock_movements(product_id,qty,kind,note,moved_on,is_demo) VALUES($1,$2,'opening','Opening stock',$3,true)", [pid[sku], open, iso10(T - 90 * DAY)]);
    }
    // ---- website catalogue: publish the demo products with photos
    {
      const fs = require("fs"), path = require("path"), crypto = require("crypto"), CT = require("./catalog"), NL = String.fromCharCode(10), nl = t => t && t.split("|").join(NL);
      const CAT = { "LAP-HP15": ["laptops.jpg", "Business laptop for office and school use.", "Intel Core i5, 16 GB RAM, 512 GB SSD, 15.6 inch display.||Comes with charger and 12 months warranty.", "Processor: Intel Core i5|Memory: 16 GB|Storage: 512 GB SSD|Screen: 15.6 inch|Warranty: 12 months", "show"],
        "LAP-DL14": ["laptops.jpg", "Slim, durable 14 inch laptop for professionals.", "A reliable daily-driver with a long battery life.", "Processor: Intel Core i7|Memory: 16 GB|Storage: 512 GB SSD|Screen: 14 inch", "show"],
        "PRN-LJ4": ["electronics.jpg", "Fast mono laser printer for busy offices.", null, "Type: Mono laser|Speed: 38 pages per minute|Connectivity: USB, Ethernet, Wi-Fi", "show"],
        "TYT-HIL": ["trucks.jpg", "Toyota Hilux double cab, diesel, manual.", "Tough, dependable pickup. Inspected before shipping. We arrange export documents and delivery to your port.||Choose colour and year on request.", "Make: Toyota|Model: Hilux 2.8 D-4D|Transmission: Manual|Fuel: Diesel|Drive: 4x4|Condition: Used, inspected", "request"],
        "TYT-COR": ["cars.jpg", "Toyota Corolla 2019, clean and fuel efficient.", "Popular family sedan with low running costs.", "Year: 2019|Transmission: Automatic|Fuel: Petrol|Mileage: 48,000 km|Condition: Used, inspected", "show"],
        "CEM-42": ["warehouse.jpg", "Cement 42.5R in 50 kg bags, bulk supply.", "Supplied by the bag or by the truck load with delivery.", "Grade: 42.5R|Bag size: 50 kg|Minimum order: 100 bags", "show"],
        "RBR-12": ["shipping.jpg", "High-tensile 12 mm reinforcement bar.", null, "Diameter: 12 mm|Length: 12 m|Standard: BS 4449", "show"],
        "TIL-60": ["homes_hero.jpg", "Polished porcelain floor tiles, 60 x 60 cm.", "Sold by the box. Coverage is 1.44 m2 per box.", "Size: 60 x 60 cm|Finish: Polished|Box coverage: 1.44 m2", "show"],
        "SOL-5K": ["prefab.jpg", "Complete 5 kW solar kit with battery and inverter.", "Panels, inverter, battery and installation guidance. Installation can be arranged.", "Output: 5 kW|Battery: Lithium|Warranty: 5 years", "request"],
        "GEN-20": ["machinery.jpg", "20 kVA diesel generator, silent canopy.", "Industrial standby power. Import and delivery handled by us.", "Rating: 20 kVA|Fuel: Diesel|Canopy: Silent", "request"] };
      for (const [sku, [img, sum, desc, specs, mode]] of Object.entries(CAT)) {
        const id = pid[sku]; if (!id) continue; const row = await one("SELECT name FROM products WHERE id=$1", [id]);
        const slug = await CT.uniqueSlug(row.name, id);
        await run("UPDATE products SET published=true, featured=$2, slug=$3, summary=$4, description=$5, specs=$6, price_mode=$7 WHERE id=$1", [id, ["TYT-HIL", "LAP-HP15", "SOL-5K"].includes(sku), slug, sum, nl(desc), nl(specs), mode]);
        const name = crypto.randomBytes(16).toString("hex") + ".jpg", dir = path.join(CT.UP, String(id));
        fs.mkdirSync(dir, { recursive: true }); fs.copyFileSync(path.join(__dirname, "..", "assets", "img", img), path.join(dir, name)); await run("INSERT INTO product_images(product_id,stored_name,position) VALUES($1,$2,0)", [id, name]);
      }
    }
    const cands = await q("SELECT d.*, qt.id qid FROM deals d JOIN quotes qt ON qt.deal_id=d.id AND qt.status='accepted' WHERE d.is_demo AND d.status<>'lost' ORDER BY d.confirmed_at DESC NULLS LAST LIMIT 16");
    const byDiv = { Technology: ["LAP-HP15", "LAP-DL14", "PRN-LJ4"], Motors: ["TYT-HIL", "TYT-COR"], Trading: ["CEM-42", "RBR-12", "GEN-20"], Homes: ["TIL-60", "SOL-5K"] };
    const sup = ["Gulf Tech Distribution", "Asia Motors Export Ltd", "Meridian Building Supplies", "SunBridge Energy"];
    let k = 0;
    for (const d of cands) {
      k++; const items = await q("SELECT * FROM quote_items WHERE quote_id=$1 ORDER BY position", [d.qid]); if (!items.length) continue;
      const delivered = d.stage === "delivered", transit = ["transit", "customs"].includes(d.stage), sourcing = d.stage === "sourcing";
      const status = delivered ? "completed" : transit ? "shipped" : sourcing ? "processing" : "confirmed";
      const od = (d.confirmed_at ? new Date(d.confirmed_at) : new Date(T - 5 * DAY)).toISOString().slice(0, 10);
      const sub = items.reduce((s, i) => s + i.qty * i.unit_price, 0);
      const o = await one("INSERT INTO orders(deal_id,customer_id,quote_id,status,order_date,required_date,owner_id,subtotal,total,confirmed_at,delivered_at,created_by,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$7,true) RETURNING id",
        [d.id, d.customer_id, d.qid, status, od, iso10(new Date(od).getTime() + 30 * DAY), d.owner_id, sub, d.confirmed_at, delivered ? d.delivered_at : null]);
      const lids = [];
      for (const [i, it] of items.entries()) {
        const sku = pick(byDiv[d.division] || byDiv.Trading); const track = prods.find(p => p[0] === sku)[6];
        lids.push((await one("INSERT INTO order_lines(order_id,position,product_id,description,qty,unit_price,unit_cost) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id", [o.id, i + 1, pid[sku], it.description, it.qty, it.unit_price, it.unit_cost])).id);
      }
      await run("INSERT INTO order_events(order_id,type,text,is_demo) VALUES($1,'created','Order created from quotation',true)", [o.id]);
      if (status !== "confirmed") {
        const po = await one("INSERT INTO purchase_orders(supplier_name,order_id,deal_id,status,po_date,expected_date,total,sent_at,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8,true) RETURNING id",
          [pick(sup), o.id, d.id, status === "processing" ? "sent" : "received", od, iso10(new Date(od).getTime() + 14 * DAY), items.reduce((s, i) => s + i.qty * i.unit_cost, 0), new Date(od).toISOString()]);
        const pls = [];
        for (const [i, it] of items.entries()) pls.push((await one("INSERT INTO po_lines(po_id,position,order_line_id,description,qty,unit_cost) VALUES($1,$2,$3,$4,$5,$6) RETURNING id", [po.id, i + 1, lids[i], it.description, it.qty, it.unit_cost])).id);
        if (status !== "processing") {
          const g = await one("INSERT INTO goods_receipts(po_id,received_on,note,is_demo) VALUES($1,$2,'Received complete',true) RETURNING id", [po.id, iso10(new Date(od).getTime() + 12 * DAY)]);
          for (const [i, it] of items.entries()) await run("INSERT INTO grn_lines(grn_id,po_line_id,qty) VALUES($1,$2,$3)", [g.id, pls[i], it.qty]);
          const dl = await one("INSERT INTO deliveries(order_id,status,carrier,tracking_ref,ship_date,delivered_on,recipient,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,true) RETURNING id",
            [o.id, delivered ? "delivered" : "shipped", pick(["DHL", "Maersk", "Local haulage"]), "TRK" + (70000 + o.id), iso10(new Date(od).getTime() + 15 * DAY), delivered ? iso10(new Date(od).getTime() + 26 * DAY) : null, delivered ? "Customer representative" : null]);
          for (const [i, it] of items.entries()) await run("INSERT INTO delivery_lines(delivery_id,order_line_id,qty) VALUES($1,$2,$3)", [dl.id, lids[i], it.qty]);
        }
      }
    }
    // stock valuation: value the opening stock, then a replenishment order with freight and customs added to the cost, received and billed
    const O = require("./orders/ops"), ST = O.ST;
    await L.tx(async db => {
      await ST.backfillValuation(db);
      const d0 = iso10(T - 21 * DAY), dR = iso10(T - 9 * DAY);
      const po = await O.createPO(db, { supplier_name: "Gulf Tech Distribution", po_date: d0, expected_date: iso10(T - 8 * DAY), lines: [{ product_id: pid["LAP-HP15"], description: "HP ProBook 15 laptop", qty: 40, unit_cost: 520 }, { product_id: pid["PRN-LJ4"], description: "HP LaserJet Pro printer", qty: 12, unit_cost: 255 }] }, null, { isDemo: true });
      await O.setPOStatus(db, po, "sent", null);
      await ST.createLanded(db, po, { kind: "freight", amount: 1850, method: "value", vendor_name: "Maersk Line", date: iso10(T - 15 * DAY) }, null, { isDemo: true });
      await ST.createLanded(db, po, { kind: "customs", amount: 1320, method: "value", vendor_name: "Customs & Clearing Agents", date: iso10(T - 10 * DAY) }, null, { isDemo: true });
      const pls = await db.q("SELECT id, qty FROM po_lines WHERE po_id=$1", [po]);
      await O.receiveGoods(db, po, { received_on: dR, note: "Received complete", lines: pls.map(l => ({ po_line_id: l.id, qty: l.qty })) }, null, { isDemo: true });
      await O.billFromPO(db, po, { bill_date: dR, isDemo: true }, null);
      // a second restock: the supplier's invoice is dearer than the order for the tiles, some boxes come back chipped, and a volume rebate follows
      const po2 = await O.createPO(db, { supplier_name: "Meridian Building Supplies", po_date: iso10(T - 14 * DAY), expected_date: iso10(T - 6 * DAY), lines: [{ product_id: pid["TIL-60"], description: "Porcelain tiles 60x60 (box)", qty: 300, unit_cost: 17.5 }, { product_id: pid["CEM-42"], description: "Cement 42.5R (50kg bag)", qty: 1000, unit_cost: 8.6 }] }, null, { isDemo: true });
      await O.setPOStatus(db, po2, "sent", null);
      const pl2 = await db.q("SELECT id, qty FROM po_lines WHERE po_id=$1 ORDER BY position", [po2]);
      await O.receiveGoods(db, po2, { received_on: iso10(T - 6 * DAY), note: "Received complete", lines: pl2.map(l => ({ po_line_id: l.id, qty: l.qty })) }, null, { isDemo: true });
      await O.billFromPO(db, po2, { bill_date: iso10(T - 5 * DAY), isDemo: true, reference: "MBS-20418", lines: [{ po_line_id: pl2[0].id, unit_cost: 18.25 }, { po_line_id: pl2[1].id, unit_cost: 8.6 }] }, null);
      await ST.createPOCredit(db, po2, { mode: "return", date: iso10(T - 3 * DAY), reason: "Chipped boxes", lines: [{ po_line_id: pl2[0].id, qty: 12, unit_credit: 18.25 }] }, null, { isDemo: true });
      await ST.createPOCredit(db, po2, { mode: "rebate", date: iso10(T - 2 * DAY), amount: 250, reason: "Volume rebate", method: "value" }, null, { isDemo: true });
    });
    console.log("Order demo data: " + (await one("SELECT COUNT(*) c FROM orders WHERE is_demo")).c + " orders, " + (await one("SELECT COUNT(*) c FROM products WHERE is_demo")).c + " products.");
  }
  const bankNow = await one("SELECT COALESCE(SUM(l.debit_c-l.credit_c),0)::bigint b FROM fin_lines l JOIN fin_accounts a ON a.id=l.account_id WHERE a.subtype IN ('cash','bank')");
  console.log("Finance demo data posted. Cash and bank now: $" + (bankNow.b / 100).toLocaleString());
  console.log("Demo data added: " + (await one("SELECT COUNT(*) c FROM deals WHERE is_demo")).c + " deals. Remove with: node --env-file=.env crm/seed-demo.js --reset");
  await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
