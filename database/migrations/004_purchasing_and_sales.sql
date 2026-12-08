-- 004_purchasing_and_sales.sql
-- PRINT MASTER ERP: Full Purchasing Cycle, Sales Cycle, Delivery Notes, Returns, Debit/Credit Notes, Discount Policies

CREATE TABLE IF NOT EXISTS discount_policies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('LINE', 'INVOICE')),
  discount_type TEXT NOT NULL CHECK (discount_type IN ('PERCENT', 'FIXED', 'TRADE', 'ADDITIONAL')),
  customer_type TEXT,
  customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  max_pct_scaled INTEGER NOT NULL DEFAULT 0,
  requires_approval_above_pct_scaled INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

-- PURCHASING CYCLE
CREATE TABLE IF NOT EXISTS purchase_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  request_date TEXT NOT NULL,
  needed_by_date TEXT,
  department TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'CONVERTED', 'CANCELLED')),
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS purchase_request_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_request_id INTEGER NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  uom_id INTEGER NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
  qty_scaled INTEGER NOT NULL CHECK (qty_scaled > 0),
  notes TEXT
);

CREATE TABLE IF NOT EXISTS rfqs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  rfq_date TEXT NOT NULL,
  purchase_request_id INTEGER REFERENCES purchase_requests(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'EVALUATED', 'AWARDED', 'CANCELLED')),
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rfq_quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rfq_id INTEGER NOT NULL REFERENCES rfqs(id) ON DELETE CASCADE,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  quote_date TEXT NOT NULL,
  valid_until TEXT,
  total_minor INTEGER NOT NULL DEFAULT 0,
  delivery_days INTEGER NOT NULL DEFAULT 0,
  is_selected INTEGER NOT NULL DEFAULT 0 CHECK (is_selected IN (0, 1)),
  notes TEXT
);

CREATE TABLE IF NOT EXISTS rfq_quote_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rfq_quote_id INTEGER NOT NULL REFERENCES rfq_quotes(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  uom_id INTEGER NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
  qty_scaled INTEGER NOT NULL CHECK (qty_scaled > 0),
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  line_total_minor INTEGER NOT NULL CHECK (line_total_minor >= 0)
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  rfq_id INTEGER REFERENCES rfqs(id) ON DELETE SET NULL,
  order_date TEXT NOT NULL,
  expected_date TEXT,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  subtotal_minor INTEGER NOT NULL DEFAULT 0,
  discount_minor INTEGER NOT NULL DEFAULT 0,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  total_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'PARTIAL_RECEIVED', 'RECEIVED', 'CANCELLED')),
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_order_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  uom_id INTEGER NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
  qty_scaled INTEGER NOT NULL CHECK (qty_scaled > 0),
  received_qty_scaled INTEGER NOT NULL DEFAULT 0,
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  discount_minor INTEGER NOT NULL DEFAULT 0,
  tax_rule_id INTEGER REFERENCES tax_rules(id) ON DELETE SET NULL,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  line_total_minor INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS purchase_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  purchase_order_id INTEGER REFERENCES purchase_orders(id) ON DELETE SET NULL,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  receipt_date TEXT NOT NULL,
  stock_transaction_id INTEGER REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS purchase_receipt_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_receipt_id INTEGER NOT NULL REFERENCES purchase_receipts(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  uom_id INTEGER NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
  qty_scaled INTEGER NOT NULL CHECK (qty_scaled > 0),
  unit_cost_minor INTEGER NOT NULL CHECK (unit_cost_minor >= 0)
);

CREATE TABLE IF NOT EXISTS purchase_invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  supplier_invoice_no TEXT,
  purchase_order_id INTEGER REFERENCES purchase_orders(id) ON DELETE SET NULL,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  invoice_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  payment_mode TEXT NOT NULL DEFAULT 'CREDIT' CHECK (payment_mode IN ('CASH', 'CREDIT', 'PARTIAL')),
  treasury_id INTEGER,
  subtotal_minor INTEGER NOT NULL DEFAULT 0,
  discount_minor INTEGER NOT NULL DEFAULT 0,
  taxable_base_minor INTEGER NOT NULL DEFAULT 0,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  total_minor INTEGER NOT NULL DEFAULT 0,
  paid_minor INTEGER NOT NULL DEFAULT 0,
  remaining_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'POSTED', 'CANCELLED', 'AMENDED')),
  version_no INTEGER NOT NULL DEFAULT 1,
  parent_invoice_id INTEGER REFERENCES purchase_invoices(id) ON DELETE RESTRICT,
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  stock_transaction_id INTEGER REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  duplicate_warning_acked INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT,
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TEXT,
  posted_at TEXT,
  cancelled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_supplier_invoice_active
  ON purchase_invoices(supplier_id, supplier_invoice_no)
  WHERE supplier_invoice_no IS NOT NULL AND supplier_invoice_no != '' AND status NOT IN ('CANCELLED', 'AMENDED');

CREATE TABLE IF NOT EXISTS purchase_invoice_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_invoice_id INTEGER NOT NULL REFERENCES purchase_invoices(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  uom_id INTEGER NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
  qty_scaled INTEGER NOT NULL CHECK (qty_scaled > 0),
  qty_base_scaled INTEGER NOT NULL CHECK (qty_base_scaled > 0),
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  discount_minor INTEGER NOT NULL DEFAULT 0,
  tax_rule_id INTEGER REFERENCES tax_rules(id) ON DELETE SET NULL,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  line_total_minor INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS purchase_returns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  purchase_invoice_id INTEGER REFERENCES purchase_invoices(id) ON DELETE RESTRICT,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  return_date TEXT NOT NULL,
  subtotal_minor INTEGER NOT NULL DEFAULT 0,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  total_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  stock_transaction_id INTEGER REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  reason TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS purchase_return_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_return_id INTEGER NOT NULL REFERENCES purchase_returns(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  uom_id INTEGER NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
  qty_scaled INTEGER NOT NULL CHECK (qty_scaled > 0),
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  tax_rule_id INTEGER REFERENCES tax_rules(id) ON DELETE SET NULL,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  line_total_minor INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS debit_credit_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  party_type TEXT NOT NULL CHECK (party_type IN ('CUSTOMER', 'SUPPLIER')),
  party_id INTEGER NOT NULL,
  note_type TEXT NOT NULL CHECK (note_type IN ('DEBIT_NOTE', 'CREDIT_NOTE')),
  ref_invoice_id INTEGER,
  note_date TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  tax_minor INTEGER NOT NULL DEFAULT 0,
  total_minor INTEGER NOT NULL CHECK (total_minor > 0),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TEXT,
  created_at TEXT NOT NULL
);

-- SALES CYCLE
CREATE TABLE IF NOT EXISTS sales_quotations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  sales_rep_id INTEGER REFERENCES sales_reps(id) ON DELETE SET NULL,
  quote_date TEXT NOT NULL,
  valid_until TEXT NOT NULL,
  subtotal_minor INTEGER NOT NULL DEFAULT 0,
  discount_minor INTEGER NOT NULL DEFAULT 0,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  total_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SENT', 'ACCEPTED', 'CONVERTED', 'EXPIRED', 'CANCELLED')),
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sales_quotation_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sales_quotation_id INTEGER NOT NULL REFERENCES sales_quotations(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  book_edition_id INTEGER REFERENCES book_editions(id) ON DELETE RESTRICT,
  uom_id INTEGER NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
  qty_scaled INTEGER NOT NULL CHECK (qty_scaled > 0),
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  discount_minor INTEGER NOT NULL DEFAULT 0,
  tax_rule_id INTEGER REFERENCES tax_rules(id) ON DELETE SET NULL,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  line_total_minor INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sales_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  sales_rep_id INTEGER REFERENCES sales_reps(id) ON DELETE SET NULL,
  sales_quotation_id INTEGER REFERENCES sales_quotations(id) ON DELETE SET NULL,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  order_date TEXT NOT NULL,
  expected_delivery_date TEXT,
  subtotal_minor INTEGER NOT NULL DEFAULT 0,
  discount_minor INTEGER NOT NULL DEFAULT 0,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  total_minor INTEGER NOT NULL DEFAULT 0,
  reserve_stock INTEGER NOT NULL DEFAULT 1 CHECK (reserve_stock IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'PARTIAL_DELIVERED', 'DELIVERED', 'INVOICED', 'CANCELLED')),
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sales_order_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sales_order_id INTEGER NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  book_edition_id INTEGER REFERENCES book_editions(id) ON DELETE RESTRICT,
  uom_id INTEGER NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
  qty_scaled INTEGER NOT NULL CHECK (qty_scaled > 0),
  delivered_qty_scaled INTEGER NOT NULL DEFAULT 0,
  invoiced_qty_scaled INTEGER NOT NULL DEFAULT 0,
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  discount_minor INTEGER NOT NULL DEFAULT 0,
  tax_rule_id INTEGER REFERENCES tax_rules(id) ON DELETE SET NULL,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  line_total_minor INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sales_invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  sales_rep_id INTEGER REFERENCES sales_reps(id) ON DELETE SET NULL,
  sales_order_id INTEGER REFERENCES sales_orders(id) ON DELETE SET NULL,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  invoice_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  payment_mode TEXT NOT NULL DEFAULT 'CREDIT' CHECK (payment_mode IN ('CASH', 'CREDIT', 'PARTIAL')),
  delivery_method TEXT NOT NULL DEFAULT 'COMPANY_TRUCK' CHECK (delivery_method IN ('REP', 'COMPANY_TRUCK', 'SHIPPING_CO', 'PICKUP')),
  delivery_mode TEXT NOT NULL DEFAULT 'IMMEDIATE' CHECK (delivery_mode IN ('IMMEDIATE', 'DEFERRED_DELIVERY_NOTES')),
  shipping_cost_minor INTEGER NOT NULL DEFAULT 0,
  delivery_cost_minor INTEGER NOT NULL DEFAULT 0,
  subtotal_minor INTEGER NOT NULL DEFAULT 0,
  line_discount_minor INTEGER NOT NULL DEFAULT 0,
  invoice_discount_type TEXT DEFAULT 'FIXED',
  invoice_discount_value_scaled INTEGER NOT NULL DEFAULT 0,
  invoice_discount_minor INTEGER NOT NULL DEFAULT 0,
  discount_approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  taxable_base_minor INTEGER NOT NULL DEFAULT 0,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  total_minor INTEGER NOT NULL DEFAULT 0,
  paid_minor INTEGER NOT NULL DEFAULT 0,
  remaining_minor INTEGER NOT NULL DEFAULT 0,
  cogs_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'POSTED', 'CANCELLED', 'AMENDED')),
  version_no INTEGER NOT NULL DEFAULT 1,
  parent_invoice_id INTEGER REFERENCES sales_invoices(id) ON DELETE RESTRICT,
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  cogs_journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  stock_transaction_id INTEGER REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  eta_uuid TEXT,
  eta_status TEXT DEFAULT 'NOT_SUBMITTED',
  eta_payload_json TEXT,
  idempotency_key TEXT,
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TEXT,
  posted_at TEXT,
  cancelled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_si_customer ON sales_invoices(customer_id, invoice_date);
CREATE INDEX IF NOT EXISTS idx_si_rep ON sales_invoices(sales_rep_id, invoice_date);

CREATE TABLE IF NOT EXISTS sales_invoice_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sales_invoice_id INTEGER NOT NULL REFERENCES sales_invoices(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  book_edition_id INTEGER REFERENCES book_editions(id) ON DELETE RESTRICT,
  uom_id INTEGER NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
  qty_scaled INTEGER NOT NULL CHECK (qty_scaled > 0),
  qty_base_scaled INTEGER NOT NULL CHECK (qty_base_scaled > 0),
  delivered_qty_scaled INTEGER NOT NULL DEFAULT 0,
  returned_qty_scaled INTEGER NOT NULL DEFAULT 0,
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  discount_type TEXT DEFAULT 'FIXED' CHECK (discount_type IN ('PERCENT', 'FIXED', 'TRADE', 'ADDITIONAL')),
  discount_value_scaled INTEGER NOT NULL DEFAULT 0,
  discount_minor INTEGER NOT NULL DEFAULT 0,
  tax_rule_id INTEGER REFERENCES tax_rules(id) ON DELETE SET NULL,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  line_total_minor INTEGER NOT NULL DEFAULT 0,
  unit_cost_minor INTEGER NOT NULL DEFAULT 0,
  line_cogs_minor INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS delivery_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  sales_invoice_id INTEGER REFERENCES sales_invoices(id) ON DELETE RESTRICT,
  sales_order_id INTEGER REFERENCES sales_orders(id) ON DELETE RESTRICT,
  delivery_date TEXT NOT NULL,
  delivery_method TEXT NOT NULL CHECK (delivery_method IN ('REP', 'COMPANY_TRUCK', 'SHIPPING_CO', 'PICKUP')),
  carrier_name TEXT,
  sales_rep_id INTEGER REFERENCES sales_reps(id) ON DELETE SET NULL,
  shipping_cost_minor INTEGER NOT NULL DEFAULT 0,
  delivery_cost_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
  stock_transaction_id INTEGER REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  cogs_journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS delivery_note_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  delivery_note_id INTEGER NOT NULL REFERENCES delivery_notes(id) ON DELETE CASCADE,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  sales_invoice_line_id INTEGER REFERENCES sales_invoice_lines(id) ON DELETE RESTRICT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  book_edition_id INTEGER REFERENCES book_editions(id) ON DELETE RESTRICT,
  uom_id INTEGER NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
  qty_ordered_scaled INTEGER NOT NULL DEFAULT 0,
  qty_delivered_scaled INTEGER NOT NULL CHECK (qty_delivered_scaled > 0),
  unit_cost_minor INTEGER NOT NULL DEFAULT 0,
  line_cogs_minor INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sales_returns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  sales_invoice_id INTEGER NOT NULL REFERENCES sales_invoices(id) ON DELETE RESTRICT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  sales_rep_id INTEGER REFERENCES sales_reps(id) ON DELETE SET NULL,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  return_date TEXT NOT NULL,
  subtotal_minor INTEGER NOT NULL DEFAULT 0,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  total_minor INTEGER NOT NULL DEFAULT 0,
  cogs_reversed_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  stock_transaction_id INTEGER REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  reason TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sales_return_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sales_return_id INTEGER NOT NULL REFERENCES sales_returns(id) ON DELETE CASCADE,
  sales_invoice_line_id INTEGER REFERENCES sales_invoice_lines(id) ON DELETE RESTRICT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  book_edition_id INTEGER REFERENCES book_editions(id) ON DELETE RESTRICT,
  uom_id INTEGER NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
  qty_scaled INTEGER NOT NULL CHECK (qty_scaled > 0),
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  tax_rule_id INTEGER REFERENCES tax_rules(id) ON DELETE SET NULL,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  line_total_minor INTEGER NOT NULL DEFAULT 0,
  unit_cost_minor INTEGER NOT NULL DEFAULT 0,
  line_cogs_minor INTEGER NOT NULL DEFAULT 0
);
