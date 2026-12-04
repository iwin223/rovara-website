// CRM database (PostgreSQL via node-postgres) and shared constants.
const { Pool, types } = require("pg");
const crypto = require("crypto");

// return plain strings/numbers so the front end gets simple values
types.setTypeParser(20, v => Number(v));                     // bigint (COUNT)
types.setTypeParser(1082, v => v);                           // DATE -> 'YYYY-MM-DD'
types.setTypeParser(1114, v => new Date(v + "Z").toISOString());
types.setTypeParser(1184, v => new Date(v).toISOString());   // TIMESTAMPTZ -> ISO string

if (!process.env.DATABASE_URL) { console.error("DATABASE_URL is not set in .env"); process.exit(1); }
// sslmode is handled here: left in the connection string, node-postgres lets it override the ssl option and then
// rejects hosted databases that use their own certificate authority (such as Aiven).
const dbUrl = new URL(process.env.DATABASE_URL), sslMode = dbUrl.searchParams.get("sslmode"); dbUrl.searchParams.delete("sslmode");
const pool = new Pool({ connectionString: dbUrl.toString(), max: 10, ssl: sslMode && sslMode !== "disable" ? { rejectUnauthorized: false } : undefined });
pool.on("error", e => console.error("PG pool error:", e.message));

const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
const one = async (sql, params = []) => (await pool.query(sql, params)).rows[0];
const run = (sql, params = []) => pool.query(sql, params);

async function init() {
  await run(`
CREATE TABLE IF NOT EXISTS users(
  id SERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, pass_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'sales', is_demo BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower ON users(lower(email));
CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY, user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS customers(
  id SERIAL PRIMARY KEY, name TEXT NOT NULL, company TEXT, email TEXT, phone TEXT, country TEXT,
  type TEXT NOT NULL DEFAULT 'customer', source TEXT, notes TEXT, is_demo BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS customers_email_lower ON customers(lower(email));
CREATE TABLE IF NOT EXISTS deals(
  id SERIAL PRIMARY KEY, title TEXT NOT NULL, customer_id INT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  division TEXT NOT NULL, category TEXT, quantity INT NOT NULL DEFAULT 1, value DOUBLE PRECISION NOT NULL DEFAULT 0,
  stage TEXT NOT NULL DEFAULT 'enquiry', max_stage INT NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'open', lost_reason TEXT,
  owner_id INT REFERENCES users(id) ON DELETE SET NULL, expected_close DATE, source TEXT, details TEXT,
  shipment_ref TEXT, carrier TEXT, eta DATE, is_demo BOOLEAN NOT NULL DEFAULT false,
  stage_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(), confirmed_at TIMESTAMPTZ, delivered_at TIMESTAMPTZ, closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS deals_stage ON deals(stage,status);
CREATE INDEX IF NOT EXISTS deals_customer ON deals(customer_id);
CREATE TABLE IF NOT EXISTS activities(
  id SERIAL PRIMARY KEY, deal_id INT REFERENCES deals(id) ON DELETE CASCADE,
  customer_id INT REFERENCES customers(id) ON DELETE CASCADE, user_id INT REFERENCES users(id) ON DELETE SET NULL,
  type TEXT NOT NULL, text TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS activities_deal ON activities(deal_id);
CREATE INDEX IF NOT EXISTS activities_customer ON activities(customer_id);
CREATE TABLE IF NOT EXISTS tasks(
  id SERIAL PRIMARY KEY, title TEXT NOT NULL, deal_id INT REFERENCES deals(id) ON DELETE CASCADE,
  assignee_id INT REFERENCES users(id) ON DELETE SET NULL, due_date DATE, done_at TIMESTAMPTZ,
  created_by INT REFERENCES users(id) ON DELETE SET NULL, is_auto BOOLEAN NOT NULL DEFAULT false,
  is_demo BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS tasks_assignee ON tasks(assignee_id, done_at);
CREATE INDEX IF NOT EXISTS tasks_deal ON tasks(deal_id);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS quotes(
  id SERIAL PRIMARY KEY, deal_id INT NOT NULL REFERENCES deals(id) ON DELETE CASCADE, status TEXT NOT NULL DEFAULT 'draft',
  token TEXT NOT NULL UNIQUE, valid_until DATE, discount DOUBLE PRECISION NOT NULL DEFAULT 0, shipping DOUBLE PRECISION NOT NULL DEFAULT 0,
  tax_pct DOUBLE PRECISION NOT NULL DEFAULT 0, deposit_pct DOUBLE PRECISION NOT NULL DEFAULT 50, notes TEXT, terms TEXT,
  subtotal DOUBLE PRECISION NOT NULL DEFAULT 0, total DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ, accepted_at TIMESTAMPTZ, rejected_at TIMESTAMPTZ, viewed_at TIMESTAMPTZ, is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS quotes_deal ON quotes(deal_id);
CREATE TABLE IF NOT EXISTS quote_items(
  id SERIAL PRIMARY KEY, quote_id INT NOT NULL REFERENCES quotes(id) ON DELETE CASCADE, position INT NOT NULL DEFAULT 0,
  description TEXT NOT NULL, qty DOUBLE PRECISION NOT NULL DEFAULT 1, unit_price DOUBLE PRECISION NOT NULL DEFAULT 0, unit_cost DOUBLE PRECISION NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS quote_items_quote ON quote_items(quote_id);
CREATE TABLE IF NOT EXISTS payments(
  id SERIAL PRIMARY KEY, deal_id INT NOT NULL REFERENCES deals(id) ON DELETE CASCADE, kind TEXT NOT NULL DEFAULT 'payment',
  amount DOUBLE PRECISION NOT NULL, method TEXT, reference TEXT, paid_on DATE NOT NULL DEFAULT CURRENT_DATE, note TEXT,
  created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS payments_deal ON payments(deal_id);
CREATE TABLE IF NOT EXISTS deal_costs(
  id SERIAL PRIMARY KEY, deal_id INT NOT NULL REFERENCES deals(id) ON DELETE CASCADE, category TEXT NOT NULL, description TEXT,
  amount DOUBLE PRECISION NOT NULL, incurred_on DATE NOT NULL DEFAULT CURRENT_DATE,
  created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS deal_costs_deal ON deal_costs(deal_id);
ALTER TABLE users ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_attempts INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS password_resets(
  token_hash TEXT PRIMARY KEY, user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at BIGINT NOT NULL, used_at TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS audit_log(
  id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now(), user_id INT, user_name TEXT, action TEXT NOT NULL,
  entity TEXT, entity_id INT, summary TEXT, details JSONB, ip TEXT);
CREATE INDEX IF NOT EXISTS audit_at ON audit_log(at DESC);
CREATE INDEX IF NOT EXISTS audit_user ON audit_log(user_id, at DESC);
CREATE INDEX IF NOT EXISTS audit_entity ON audit_log(entity, entity_id);
CREATE TABLE IF NOT EXISTS imports(
  id SERIAL PRIMARY KEY, kind TEXT NOT NULL, file_name TEXT, user_id INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), created_n INT NOT NULL DEFAULT 0, updated_n INT NOT NULL DEFAULT 0,
  skipped_n INT NOT NULL DEFAULT 0, error_n INT NOT NULL DEFAULT 0, undone_at TIMESTAMPTZ);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS import_id INT;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS import_id INT;
CREATE INDEX IF NOT EXISTS customers_import ON customers(import_id) WHERE import_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS deals_import ON deals(import_id) WHERE import_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS fin_accounts(
  id SERIAL PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('asset','liability','equity','revenue','expense')),
  subtype TEXT, system_key TEXT UNIQUE, description TEXT, active BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS fin_journals(
  id SERIAL PRIMARY KEY, jdate DATE NOT NULL, memo TEXT, ref TEXT, source TEXT NOT NULL DEFAULT 'manual', source_id INT,
  reversed_of INT REFERENCES fin_journals(id), created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS fin_journals_date ON fin_journals(jdate);
CREATE INDEX IF NOT EXISTS fin_journals_source ON fin_journals(source, source_id);
CREATE TABLE IF NOT EXISTS fin_lines(
  id SERIAL PRIMARY KEY, journal_id INT NOT NULL REFERENCES fin_journals(id) ON DELETE CASCADE, account_id INT NOT NULL REFERENCES fin_accounts(id),
  debit_c BIGINT NOT NULL DEFAULT 0 CHECK (debit_c >= 0), credit_c BIGINT NOT NULL DEFAULT 0 CHECK (credit_c >= 0), memo TEXT,
  contact_id INT, deal_id INT, recon_id INT, CHECK (NOT (debit_c > 0 AND credit_c > 0)));
ALTER TABLE fin_lines ADD COLUMN IF NOT EXISTS crm_cost_id INT;
CREATE INDEX IF NOT EXISTS fin_lines_account ON fin_lines(account_id);
CREATE INDEX IF NOT EXISTS fin_lines_journal ON fin_lines(journal_id);
CREATE INDEX IF NOT EXISTS fin_lines_deal ON fin_lines(deal_id) WHERE deal_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS fin_invoices(
  id SERIAL PRIMARY KEY, deal_id INT REFERENCES deals(id) ON DELETE SET NULL, customer_id INT NOT NULL REFERENCES customers(id), quote_id INT,
  status TEXT NOT NULL DEFAULT 'draft', issue_date DATE NOT NULL DEFAULT CURRENT_DATE, due_date DATE, division TEXT,
  subtotal_c BIGINT NOT NULL DEFAULT 0, discount_c BIGINT NOT NULL DEFAULT 0, shipping_c BIGINT NOT NULL DEFAULT 0, tax_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
  tax_c BIGINT NOT NULL DEFAULT 0, total_c BIGINT NOT NULL DEFAULT 0, notes TEXT, terms TEXT, token TEXT NOT NULL UNIQUE,
  journal_id INT REFERENCES fin_journals(id), voided_journal_id INT REFERENCES fin_journals(id), sent_at TIMESTAMPTZ, viewed_at TIMESTAMPTZ,
  created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS fin_invoices_deal ON fin_invoices(deal_id);
CREATE INDEX IF NOT EXISTS fin_invoices_customer ON fin_invoices(customer_id);
CREATE TABLE IF NOT EXISTS fin_invoice_items(
  id SERIAL PRIMARY KEY, invoice_id INT NOT NULL REFERENCES fin_invoices(id) ON DELETE CASCADE, position INT NOT NULL DEFAULT 0,
  description TEXT NOT NULL, qty DOUBLE PRECISION NOT NULL DEFAULT 1, unit_price_c BIGINT NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS fin_receipts(
  id SERIAL PRIMARY KEY, customer_id INT REFERENCES customers(id), deal_id INT REFERENCES deals(id) ON DELETE SET NULL, kind TEXT NOT NULL DEFAULT 'payment',
  amount_c BIGINT NOT NULL CHECK (amount_c > 0), method TEXT, reference TEXT, rdate DATE NOT NULL DEFAULT CURRENT_DATE, memo TEXT,
  bank_account_id INT REFERENCES fin_accounts(id), journal_id INT REFERENCES fin_journals(id), voided_journal_id INT REFERENCES fin_journals(id),
  crm_payment_id INT, created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS fin_receipts_customer ON fin_receipts(customer_id);
CREATE INDEX IF NOT EXISTS fin_receipts_crm ON fin_receipts(crm_payment_id) WHERE crm_payment_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS fin_allocations(
  id SERIAL PRIMARY KEY, receipt_id INT NOT NULL REFERENCES fin_receipts(id) ON DELETE CASCADE, invoice_id INT NOT NULL REFERENCES fin_invoices(id) ON DELETE CASCADE,
  amount_c BIGINT NOT NULL CHECK (amount_c > 0), journal_id INT REFERENCES fin_journals(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS fin_alloc_invoice ON fin_allocations(invoice_id);
CREATE INDEX IF NOT EXISTS fin_alloc_receipt ON fin_allocations(receipt_id);
CREATE TABLE IF NOT EXISTS fin_bills(
  id SERIAL PRIMARY KEY, vendor_id INT REFERENCES customers(id), vendor_name TEXT, deal_id INT REFERENCES deals(id) ON DELETE SET NULL, reference TEXT,
  bill_date DATE NOT NULL DEFAULT CURRENT_DATE, due_date DATE, status TEXT NOT NULL DEFAULT 'open', tax_c BIGINT NOT NULL DEFAULT 0, total_c BIGINT NOT NULL DEFAULT 0, notes TEXT,
  journal_id INT REFERENCES fin_journals(id), voided_journal_id INT REFERENCES fin_journals(id), crm_cost_id INT,
  created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS fin_bills_deal ON fin_bills(deal_id);
CREATE INDEX IF NOT EXISTS fin_bills_cost ON fin_bills(crm_cost_id) WHERE crm_cost_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS fin_bill_lines(
  id SERIAL PRIMARY KEY, bill_id INT NOT NULL REFERENCES fin_bills(id) ON DELETE CASCADE, account_id INT NOT NULL REFERENCES fin_accounts(id), description TEXT, amount_c BIGINT NOT NULL CHECK (amount_c > 0));
CREATE TABLE IF NOT EXISTS fin_bill_payments(
  id SERIAL PRIMARY KEY, bill_id INT NOT NULL REFERENCES fin_bills(id) ON DELETE CASCADE, pdate DATE NOT NULL DEFAULT CURRENT_DATE, amount_c BIGINT NOT NULL CHECK (amount_c > 0),
  method TEXT, reference TEXT, bank_account_id INT REFERENCES fin_accounts(id), journal_id INT REFERENCES fin_journals(id), voided_journal_id INT REFERENCES fin_journals(id),
  created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS fin_bill_pay_bill ON fin_bill_payments(bill_id);
CREATE TABLE IF NOT EXISTS fin_recons(
  id SERIAL PRIMARY KEY, account_id INT NOT NULL REFERENCES fin_accounts(id), statement_date DATE NOT NULL, statement_balance_c BIGINT NOT NULL,
  completed_by INT REFERENCES users(id) ON DELETE SET NULL, completed_at TIMESTAMPTZ NOT NULL DEFAULT now());
ALTER TABLE fin_invoices ADD COLUMN IF NOT EXISTS no_reminders BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS fin_reminders(
  id SERIAL PRIMARY KEY, invoice_id INT NOT NULL REFERENCES fin_invoices(id) ON DELETE CASCADE, step TEXT NOT NULL, sent_to TEXT, ok BOOLEAN NOT NULL DEFAULT true,
  manual BOOLEAN NOT NULL DEFAULT false, sent_by INT REFERENCES users(id) ON DELETE SET NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS fin_reminders_once ON fin_reminders(invoice_id, step) WHERE NOT manual AND ok;
CREATE TABLE IF NOT EXISTS fin_recurring(
  id SERIAL PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, template JSONB NOT NULL, frequency TEXT NOT NULL, anchor_day INT, next_date DATE NOT NULL, end_date DATE,
  active BOOLEAN NOT NULL DEFAULT true, last_run DATE, last_error TEXT, runs INT NOT NULL DEFAULT 0, created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE TABLE IF NOT EXISTS fin_attachments(
  id SERIAL PRIMARY KEY, entity TEXT NOT NULL, entity_id INT NOT NULL, name TEXT NOT NULL, stored_name TEXT NOT NULL, mime TEXT NOT NULL, size INT NOT NULL,
  uploaded_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS fin_attach_entity ON fin_attachments(entity, entity_id);
CREATE TABLE IF NOT EXISTS fin_approvals(
  id SERIAL PRIMARY KEY, kind TEXT NOT NULL, payload JSONB NOT NULL, summary TEXT, amount_c BIGINT NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending',
  requested_by INT REFERENCES users(id) ON DELETE SET NULL, requested_at TIMESTAMPTZ NOT NULL DEFAULT now(), decided_by INT REFERENCES users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ, note TEXT, result_id INT);
CREATE INDEX IF NOT EXISTS fin_approvals_status ON fin_approvals(status);
CREATE TABLE IF NOT EXISTS fin_budgets(
  account_id INT NOT NULL REFERENCES fin_accounts(id), month DATE NOT NULL, amount_c BIGINT NOT NULL DEFAULT 0, PRIMARY KEY(account_id, month));
CREATE TABLE IF NOT EXISTS fin_credit_notes(
  id SERIAL PRIMARY KEY, invoice_id INT REFERENCES fin_invoices(id) ON DELETE SET NULL, customer_id INT NOT NULL REFERENCES customers(id), deal_id INT REFERENCES deals(id) ON DELETE SET NULL,
  division TEXT, status TEXT NOT NULL DEFAULT 'draft', issue_date DATE NOT NULL DEFAULT CURRENT_DATE, reason TEXT, subtotal_c BIGINT NOT NULL DEFAULT 0, shipping_c BIGINT NOT NULL DEFAULT 0,
  tax_pct DOUBLE PRECISION NOT NULL DEFAULT 0, tax_c BIGINT NOT NULL DEFAULT 0, total_c BIGINT NOT NULL DEFAULT 0, notes TEXT, token TEXT NOT NULL UNIQUE,
  journal_id INT REFERENCES fin_journals(id), voided_journal_id INT REFERENCES fin_journals(id), sent_at TIMESTAMPTZ, created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS fin_cn_invoice ON fin_credit_notes(invoice_id);
CREATE INDEX IF NOT EXISTS fin_cn_customer ON fin_credit_notes(customer_id);
CREATE TABLE IF NOT EXISTS fin_credit_note_items(
  id SERIAL PRIMARY KEY, credit_note_id INT NOT NULL REFERENCES fin_credit_notes(id) ON DELETE CASCADE, position INT NOT NULL DEFAULT 0, description TEXT NOT NULL,
  qty DOUBLE PRECISION NOT NULL DEFAULT 1, unit_price_c BIGINT NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS fin_credit_allocations(
  id SERIAL PRIMARY KEY, credit_note_id INT NOT NULL REFERENCES fin_credit_notes(id) ON DELETE CASCADE, invoice_id INT NOT NULL REFERENCES fin_invoices(id) ON DELETE CASCADE,
  amount_c BIGINT NOT NULL CHECK (amount_c > 0), created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS fin_cna_invoice ON fin_credit_allocations(invoice_id);
CREATE INDEX IF NOT EXISTS fin_cna_note ON fin_credit_allocations(credit_note_id);
CREATE TABLE IF NOT EXISTS fin_credit_refunds(
  id SERIAL PRIMARY KEY, credit_note_id INT NOT NULL REFERENCES fin_credit_notes(id) ON DELETE CASCADE, amount_c BIGINT NOT NULL CHECK (amount_c > 0), method TEXT, reference TEXT,
  rdate DATE NOT NULL DEFAULT CURRENT_DATE, bank_account_id INT REFERENCES fin_accounts(id), journal_id INT REFERENCES fin_journals(id), voided_journal_id INT REFERENCES fin_journals(id),
  created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE TABLE IF NOT EXISTS fin_supplier_credits(
  id SERIAL PRIMARY KEY, bill_id INT REFERENCES fin_bills(id) ON DELETE SET NULL, vendor_id INT REFERENCES customers(id), vendor_name TEXT, deal_id INT REFERENCES deals(id) ON DELETE SET NULL,
  reference TEXT, credit_date DATE NOT NULL DEFAULT CURRENT_DATE, status TEXT NOT NULL DEFAULT 'issued', tax_c BIGINT NOT NULL DEFAULT 0, total_c BIGINT NOT NULL DEFAULT 0, reason TEXT,
  journal_id INT REFERENCES fin_journals(id), voided_journal_id INT REFERENCES fin_journals(id), created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE TABLE IF NOT EXISTS fin_supplier_credit_lines(
  id SERIAL PRIMARY KEY, credit_id INT NOT NULL REFERENCES fin_supplier_credits(id) ON DELETE CASCADE, account_id INT NOT NULL REFERENCES fin_accounts(id), description TEXT, amount_c BIGINT NOT NULL CHECK (amount_c > 0));
CREATE TABLE IF NOT EXISTS fin_supplier_credit_allocations(
  id SERIAL PRIMARY KEY, credit_id INT NOT NULL REFERENCES fin_supplier_credits(id) ON DELETE CASCADE, bill_id INT NOT NULL REFERENCES fin_bills(id) ON DELETE CASCADE,
  amount_c BIGINT NOT NULL CHECK (amount_c > 0), created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS fin_sca_bill ON fin_supplier_credit_allocations(bill_id);
CREATE TABLE IF NOT EXISTS fin_supplier_refunds(
  id SERIAL PRIMARY KEY, credit_id INT NOT NULL REFERENCES fin_supplier_credits(id) ON DELETE CASCADE, amount_c BIGINT NOT NULL CHECK (amount_c > 0), method TEXT, reference TEXT,
  rdate DATE NOT NULL DEFAULT CURRENT_DATE, bank_account_id INT REFERENCES fin_accounts(id), journal_id INT REFERENCES fin_journals(id), voided_journal_id INT REFERENCES fin_journals(id),
  created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE OR REPLACE VIEW fin_inv_applied AS
  SELECT invoice_id, SUM(amount_c)::bigint AS applied FROM (SELECT invoice_id, amount_c FROM fin_allocations UNION ALL SELECT invoice_id, amount_c FROM fin_credit_allocations) x GROUP BY invoice_id;
CREATE OR REPLACE VIEW fin_bill_settled AS
  SELECT bill_id, SUM(amount_c)::bigint AS settled FROM (SELECT bill_id, amount_c FROM fin_bill_payments WHERE voided_journal_id IS NULL UNION ALL SELECT bill_id, amount_c FROM fin_supplier_credit_allocations) x GROUP BY bill_id;
CREATE TABLE IF NOT EXISTS products(
  id SERIAL PRIMARY KEY, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, division TEXT, category TEXT, unit TEXT NOT NULL DEFAULT 'unit',
  default_price DOUBLE PRECISION NOT NULL DEFAULT 0, default_cost DOUBLE PRECISION NOT NULL DEFAULT 0, track_stock BOOLEAN NOT NULL DEFAULT false,
  reorder_level DOUBLE PRECISION NOT NULL DEFAULT 0, active BOOLEAN NOT NULL DEFAULT true, notes TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
ALTER TABLE products ADD COLUMN IF NOT EXISTS published BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS featured BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS slug TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS summary TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS specs TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS price_mode TEXT NOT NULL DEFAULT 'request';
CREATE UNIQUE INDEX IF NOT EXISTS products_slug ON products(slug) WHERE slug IS NOT NULL;
CREATE TABLE IF NOT EXISTS product_images(
  id SERIAL PRIMARY KEY, product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE, stored_name TEXT NOT NULL, position INT NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS product_images_p ON product_images(product_id, position);
CREATE TABLE IF NOT EXISTS deal_items(
  id SERIAL PRIMARY KEY, deal_id INT NOT NULL REFERENCES deals(id) ON DELETE CASCADE, product_id INT REFERENCES products(id) ON DELETE SET NULL, sku TEXT NOT NULL, name TEXT NOT NULL, qty DOUBLE PRECISION NOT NULL, list_price DOUBLE PRECISION NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS deal_items_deal ON deal_items(deal_id);
ALTER TABLE quote_items ADD COLUMN IF NOT EXISTS product_id INT REFERENCES products(id) ON DELETE SET NULL;
CREATE TABLE IF NOT EXISTS online_payments(
  id SERIAL PRIMARY KEY, reference TEXT NOT NULL UNIQUE, customer_id INT NOT NULL, deal_id INT REFERENCES deals(id) ON DELETE SET NULL, quote_id INT, invoice_id INT, purpose TEXT NOT NULL,
  amount_usd DOUBLE PRECISION NOT NULL, currency TEXT NOT NULL, rate DOUBLE PRECISION NOT NULL, charge_minor BIGINT NOT NULL, fee_minor BIGINT, status TEXT NOT NULL DEFAULT 'pending', channel TEXT,
  receipt_id INT, email TEXT, return_path TEXT NOT NULL, checkout_url TEXT, note TEXT, test_mode BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), paid_at TIMESTAMPTZ);
CREATE INDEX IF NOT EXISTS online_payments_status ON online_payments(status, created_at);
ALTER TABLE online_payments ADD COLUMN IF NOT EXISTS fee_journal_id INT;
ALTER TABLE online_payments ADD COLUMN IF NOT EXISTS dispute TEXT;
ALTER TABLE online_payments ADD COLUMN IF NOT EXISTS refunds_checked_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS online_refunds(
  id SERIAL PRIMARY KEY, payment_id INT NOT NULL REFERENCES online_payments(id) ON DELETE CASCADE, paystack_id TEXT NOT NULL, amount_minor BIGINT NOT NULL, currency TEXT NOT NULL, pstatus TEXT NOT NULL,
  receipt_id INT, usd_c BIGINT, note TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), recorded_at TIMESTAMPTZ, UNIQUE(payment_id, paystack_id));
CREATE TABLE IF NOT EXISTS bank_transfers(
  id SERIAL PRIMARY KEY, customer_id INT NOT NULL, deal_id INT REFERENCES deals(id) ON DELETE SET NULL, quote_id INT, invoice_id INT, purpose TEXT NOT NULL, amount_due DOUBLE PRECISION NOT NULL,
  amount_claimed DOUBLE PRECISION NOT NULL, currency TEXT NOT NULL, paid_on DATE NOT NULL, sender TEXT NOT NULL, bank_ref TEXT, return_path TEXT NOT NULL, stored_name TEXT NOT NULL, file_hash TEXT NOT NULL, file_size INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'submitted', amount_usd DOUBLE PRECISION, receipt_id INT, reject_reason TEXT, reviewed_by INT REFERENCES users(id) ON DELETE SET NULL, reviewed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS bank_transfers_path ON bank_transfers(return_path);
CREATE TABLE IF NOT EXISTS stock_alerts(
  id SERIAL PRIMARY KEY, product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE, email TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), notified_at TIMESTAMPTZ);
CREATE UNIQUE INDEX IF NOT EXISTS stock_alerts_open ON stock_alerts(product_id, lower(email)) WHERE notified_at IS NULL;
CREATE TABLE IF NOT EXISTS stock_movements(
  id SERIAL PRIMARY KEY, product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE, qty DOUBLE PRECISION NOT NULL, kind TEXT NOT NULL, ref_type TEXT, ref_id INT, note TEXT,
  moved_on DATE NOT NULL DEFAULT CURRENT_DATE, created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS stock_mv_product ON stock_movements(product_id);
CREATE TABLE IF NOT EXISTS orders(
  id SERIAL PRIMARY KEY, deal_id INT REFERENCES deals(id) ON DELETE SET NULL, customer_id INT NOT NULL REFERENCES customers(id), quote_id INT, status TEXT NOT NULL DEFAULT 'draft',
  order_date DATE NOT NULL DEFAULT CURRENT_DATE, required_date DATE, ship_to TEXT, notes TEXT, owner_id INT REFERENCES users(id) ON DELETE SET NULL,
  discount DOUBLE PRECISION NOT NULL DEFAULT 0, shipping DOUBLE PRECISION NOT NULL DEFAULT 0, tax_pct DOUBLE PRECISION NOT NULL DEFAULT 0, subtotal DOUBLE PRECISION NOT NULL DEFAULT 0, total DOUBLE PRECISION NOT NULL DEFAULT 0,
  cancel_reason TEXT, confirmed_at TIMESTAMPTZ, delivered_at TIMESTAMPTZ, created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE UNIQUE INDEX IF NOT EXISTS orders_one_per_deal ON orders(deal_id) WHERE deal_id IS NOT NULL AND status <> 'cancelled';
CREATE INDEX IF NOT EXISTS orders_status ON orders(status);
CREATE TABLE IF NOT EXISTS order_lines(
  id SERIAL PRIMARY KEY, order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE, position INT NOT NULL DEFAULT 0, product_id INT REFERENCES products(id) ON DELETE SET NULL,
  description TEXT NOT NULL, qty DOUBLE PRECISION NOT NULL, unit_price DOUBLE PRECISION NOT NULL DEFAULT 0, unit_cost DOUBLE PRECISION NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS order_lines_order ON order_lines(order_id);
CREATE TABLE IF NOT EXISTS purchase_orders(
  id SERIAL PRIMARY KEY, supplier_id INT REFERENCES customers(id) ON DELETE SET NULL, supplier_name TEXT, order_id INT REFERENCES orders(id) ON DELETE SET NULL, deal_id INT REFERENCES deals(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'draft', po_date DATE NOT NULL DEFAULT CURRENT_DATE, expected_date DATE, deliver_to TEXT, shipping_cost DOUBLE PRECISION NOT NULL DEFAULT 0, notes TEXT,
  total DOUBLE PRECISION NOT NULL DEFAULT 0, sent_at TIMESTAMPTZ, created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS po_status ON purchase_orders(status);
CREATE TABLE IF NOT EXISTS po_lines(
  id SERIAL PRIMARY KEY, po_id INT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE, position INT NOT NULL DEFAULT 0, product_id INT REFERENCES products(id) ON DELETE SET NULL,
  order_line_id INT REFERENCES order_lines(id) ON DELETE SET NULL, description TEXT NOT NULL, qty DOUBLE PRECISION NOT NULL, unit_cost DOUBLE PRECISION NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS po_lines_po ON po_lines(po_id);
CREATE INDEX IF NOT EXISTS po_lines_order_line ON po_lines(order_line_id);
CREATE TABLE IF NOT EXISTS goods_receipts(
  id SERIAL PRIMARY KEY, po_id INT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE, received_on DATE NOT NULL DEFAULT CURRENT_DATE, note TEXT,
  received_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE TABLE IF NOT EXISTS grn_lines(
  id SERIAL PRIMARY KEY, grn_id INT NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE, po_line_id INT NOT NULL REFERENCES po_lines(id) ON DELETE CASCADE, qty DOUBLE PRECISION NOT NULL);
CREATE INDEX IF NOT EXISTS grn_lines_po_line ON grn_lines(po_line_id);
CREATE TABLE IF NOT EXISTS deliveries(
  id SERIAL PRIMARY KEY, order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE, status TEXT NOT NULL DEFAULT 'pending', carrier TEXT, tracking_ref TEXT, ship_to TEXT,
  ship_date DATE, delivered_on DATE, recipient TEXT, pod_note TEXT, created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS deliveries_order ON deliveries(order_id);
CREATE TABLE IF NOT EXISTS delivery_lines(
  id SERIAL PRIMARY KEY, delivery_id INT NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE, order_line_id INT NOT NULL REFERENCES order_lines(id) ON DELETE CASCADE, qty DOUBLE PRECISION NOT NULL);
CREATE INDEX IF NOT EXISTS delivery_lines_line ON delivery_lines(order_line_id);
CREATE TABLE IF NOT EXISTS order_events(
  id SERIAL PRIMARY KEY, order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE, type TEXT NOT NULL, text TEXT, user_id INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS order_events_order ON order_events(order_id);
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit_cost DOUBLE PRECISION;
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS value_c BIGINT;
ALTER TABLE goods_receipts ADD COLUMN IF NOT EXISTS journal_id INT;
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS cogs_journal_id INT;
CREATE TABLE IF NOT EXISTS po_landed_costs(
  id SERIAL PRIMARY KEY, po_id INT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE, kind TEXT NOT NULL, description TEXT, amount_c BIGINT NOT NULL, method TEXT NOT NULL DEFAULT 'value',
  vendor_id INT REFERENCES customers(id) ON DELETE SET NULL, vendor_name TEXT, bill_id INT, journal_id INT, cost_date DATE NOT NULL DEFAULT CURRENT_DATE, source TEXT NOT NULL DEFAULT 'manual',
  voided BOOLEAN NOT NULL DEFAULT false, created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS po_landed_po ON po_landed_costs(po_id);
CREATE TABLE IF NOT EXISTS po_landed_alloc(
  id SERIAL PRIMARY KEY, landed_id INT NOT NULL REFERENCES po_landed_costs(id) ON DELETE CASCADE, po_line_id INT NOT NULL REFERENCES po_lines(id) ON DELETE CASCADE, product_id INT,
  total_c BIGINT NOT NULL, exp_c BIGINT NOT NULL DEFAULT 0, cogs_c BIGINT NOT NULL DEFAULT 0, cap_c BIGINT NOT NULL DEFAULT 0, defer_c BIGINT NOT NULL DEFAULT 0, released_c BIGINT NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS po_landed_alloc_line ON po_landed_alloc(po_line_id);
ALTER TABLE po_landed_costs ADD COLUMN IF NOT EXISTS fund_journal_id INT;
CREATE TABLE IF NOT EXISTS po_credits(
  id SERIAL PRIMARY KEY, po_id INT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE, credit_id INT, mode TEXT NOT NULL DEFAULT 'return', adj_journal_id INT, landed_id INT, reason TEXT,
  voided BOOLEAN NOT NULL DEFAULT false, created_by INT REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS po_credits_po ON po_credits(po_id);
CREATE TABLE IF NOT EXISTS po_credit_lines(
  id SERIAL PRIMARY KEY, po_credit_id INT NOT NULL REFERENCES po_credits(id) ON DELETE CASCADE, po_line_id INT NOT NULL REFERENCES po_lines(id) ON DELETE CASCADE, product_id INT,
  qty DOUBLE PRECISION NOT NULL, credit_c BIGINT NOT NULL, value_out_c BIGINT NOT NULL DEFAULT 0);
ALTER TABLE fin_bills ADD COLUMN IF NOT EXISTS po_id INT;
ALTER TABLE fin_invoices ADD COLUMN IF NOT EXISTS order_id INT;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS ship_mode TEXT;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS ship_origin TEXT;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS ship_destination TEXT;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS ship_vessel TEXT;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS etd DATE;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS track_token TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS deals_track_token ON deals(track_token) WHERE track_token IS NOT NULL;
CREATE TABLE IF NOT EXISTS documents(
  id SERIAL PRIMARY KEY, deal_id INT NOT NULL REFERENCES deals(id) ON DELETE CASCADE, category TEXT NOT NULL, name TEXT NOT NULL,
  stored_name TEXT NOT NULL, mime TEXT NOT NULL, size INT NOT NULL, uploaded_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS documents_deal ON documents(deal_id);
CREATE TABLE IF NOT EXISTS checklist_skips(deal_id INT NOT NULL REFERENCES deals(id) ON DELETE CASCADE, item_key TEXT NOT NULL, PRIMARY KEY(deal_id, item_key));
CREATE TABLE IF NOT EXISTS shipment_events(
  id SERIAL PRIMARY KEY, deal_id INT NOT NULL REFERENCES deals(id) ON DELETE CASCADE, type TEXT NOT NULL, location TEXT, note TEXT,
  occurred_on DATE NOT NULL DEFAULT CURRENT_DATE, is_public BOOLEAN NOT NULL DEFAULT true, created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), is_demo BOOLEAN NOT NULL DEFAULT false);
CREATE INDEX IF NOT EXISTS shipment_events_deal ON shipment_events(deal_id);
`);
}

const STAGES = [
  { id: "enquiry", name: "New Enquiry", prob: 10 },
  { id: "qualified", name: "Qualified", prob: 25 },
  { id: "quotation", name: "Quotation Sent", prob: 45 },
  { id: "negotiation", name: "Negotiation", prob: 65 },
  { id: "confirmed", name: "Order Confirmed", prob: 90 },
  { id: "sourcing", name: "Sourcing", prob: 95 },
  { id: "transit", name: "In Transit", prob: 98 },
  { id: "customs", name: "Customs & Clearance", prob: 99 },
  { id: "delivered", name: "Delivered", prob: 100 }
];
const DIVISIONS = ["Motors", "Homes", "Technology", "Trading"];
const SOURCES = ["Website", "Catalogue", "Referral", "WhatsApp", "Phone", "Email", "Walk-in", "Social media", "Trade show"];
const stageIndex = id => STAGES.findIndex(s => s.id === id);
const ROLES = ["admin", "manager", "accountant", "sales"];
const isMgr = u => !!u && (u.role === "admin" || u.role === "manager" || u.role === "accountant");   // sees all deals, costs and margin
const isFin = u => !!u && (u.role === "admin" || u.role === "accountant");                          // can post to the books
const canViewFin = u => !!u && (u.role === "admin" || u.role === "accountant" || u.role === "manager"); // can read finance reports

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString("hex");
  return salt + ":" + crypto.scryptSync(pw, salt, 64).toString("hex");
}
function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored).split(":");
  if (!salt || !hash) return false;
  const a = Buffer.from(hash, "hex"), b = crypto.scryptSync(pw, salt, 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function ensureAdmin() {
  if ((await one("SELECT COUNT(*) c FROM users WHERE is_demo=false")).c > 0) return;
  const email = process.env.CRM_ADMIN_EMAIL, pw = process.env.CRM_ADMIN_PASSWORD;
  if (!email || !pw) { console.warn("CRM: no users yet. Set CRM_ADMIN_EMAIL and CRM_ADMIN_PASSWORD in .env and restart to create the first admin."); return; }
  await run("INSERT INTO users(name,email,pass_hash,role) VALUES($1,$2,$3,'admin')", [process.env.CRM_ADMIN_NAME || "Admin", email, hashPassword(pw)]);
  console.log("CRM: first admin account created.");
}

module.exports = { ROLES, isMgr, isFin, canViewFin, pool, q, one, run, init, STAGES, DIVISIONS, SOURCES, stageIndex, hashPassword, verifyPassword, ensureAdmin };
