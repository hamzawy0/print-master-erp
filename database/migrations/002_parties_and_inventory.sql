-- 002_parties_and_inventory.sql
-- PRINT MASTER ERP: Regions, Sales Reps, Customers, Suppliers, Accounts Base Link, Warehouses, Items, Books & Editions

CREATE TABLE IF NOT EXISTS cost_centers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  center_type TEXT NOT NULL CHECK (center_type IN ('DEPARTMENT', 'PROJECT', 'MACHINE', 'PRODUCTION_ORDER')),
  parent_id INTEGER REFERENCES cost_centers(id) ON DELETE RESTRICT,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  parent_id INTEGER REFERENCES accounts(id) ON DELETE RESTRICT,
  level INTEGER NOT NULL CHECK (level BETWEEN 1 AND 5),
  account_type TEXT NOT NULL CHECK (account_type IN ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'COGS', 'PRODUCTION_COST', 'EXPENSE')),
  normal_balance TEXT NOT NULL CHECK (normal_balance IN ('DEBIT', 'CREDIT')),
  is_postable INTEGER NOT NULL DEFAULT 1 CHECK (is_postable IN (0, 1)),
  is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
  system_role TEXT UNIQUE,
  allow_manual_entry INTEGER NOT NULL DEFAULT 1 CHECK (allow_manual_entry IN (0, 1)),
  branch_id INTEGER REFERENCES branches(id) ON DELETE RESTRICT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS regions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  manager_rep_id INTEGER,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sales_reps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  hire_date TEXT,
  region_id INTEGER REFERENCES regions(id) ON DELETE RESTRICT,
  monthly_target_minor INTEGER NOT NULL DEFAULT 0,
  commission_plan_id INTEGER,
  custody_account_id INTEGER REFERENCES accounts(id) ON DELETE RESTRICT,
  commission_payable_account_id INTEGER REFERENCES accounts(id) ON DELETE RESTRICT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  internal_serial TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  school_name TEXT,
  organization_name TEXT,
  customer_type TEXT NOT NULL DEFAULT 'SCHOOL' CHECK (customer_type IN ('SCHOOL', 'BOOKSTORE', 'DISTRIBUTOR', 'INDIVIDUAL', 'COMPANY')),
  region_id INTEGER REFERENCES regions(id) ON DELETE RESTRICT,
  address TEXT,
  phone_primary TEXT,
  phones_extra_json TEXT NOT NULL DEFAULT '[]',
  email TEXT,
  tax_reg_no TEXT,
  sales_rep_id INTEGER REFERENCES sales_reps(id) ON DELETE RESTRICT,
  credit_limit_minor INTEGER NOT NULL DEFAULT 0,
  payment_term_days INTEGER NOT NULL DEFAULT 0,
  payment_terms_text TEXT,
  opening_balance_minor INTEGER NOT NULL DEFAULT 0,
  opening_balance_type TEXT NOT NULL DEFAULT 'DEBIT' CHECK (opening_balance_type IN ('DEBIT', 'CREDIT')),
  relationship_start_date TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'BLOCKED')),
  notes TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);
CREATE INDEX IF NOT EXISTS idx_customers_rep ON customers(sales_rep_id);
CREATE INDEX IF NOT EXISTS idx_customers_region ON customers(region_id);

CREATE TABLE IF NOT EXISTS customer_rep_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  from_rep_id INTEGER REFERENCES sales_reps(id) ON DELETE RESTRICT,
  to_rep_id INTEGER NOT NULL REFERENCES sales_reps(id) ON DELETE RESTRICT,
  effective_date TEXT NOT NULL,
  reason TEXT,
  transferred_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  phone TEXT,
  address TEXT,
  tax_reg_no TEXT,
  email TEXT,
  payment_terms_text TEXT,
  credit_period_days INTEGER NOT NULL DEFAULT 0,
  credit_limit_minor INTEGER NOT NULL DEFAULT 0,
  opening_balance_minor INTEGER NOT NULL DEFAULT 0,
  opening_balance_type TEXT NOT NULL DEFAULT 'CREDIT' CHECK (opening_balance_type IN ('CREDIT', 'DEBIT')),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  notes TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS warehouses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  warehouse_type TEXT NOT NULL CHECK (warehouse_type IN ('RAW_MATERIALS', 'WIP', 'SAMPLES', 'FINISHED_GOODS', 'SCRAP', 'RETURNS')),
  inventory_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  allow_negative_stock INTEGER NOT NULL DEFAULT 0 CHECK (allow_negative_stock IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS units_of_measure (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS item_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  parent_id INTEGER REFERENCES item_categories(id) ON DELETE RESTRICT,
  item_nature TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tax_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  tax_type TEXT NOT NULL CHECK (tax_type IN ('VAT', 'WITHHOLDING', 'STAMP', 'EXEMPT')),
  rate_pct_scaled INTEGER NOT NULL DEFAULT 0 CHECK (rate_pct_scaled >= 0),
  is_inclusive INTEGER NOT NULL DEFAULT 0 CHECK (is_inclusive IN (0, 1)),
  is_exempt INTEGER NOT NULL DEFAULT 0 CHECK (is_exempt IN (0, 1)),
  eta_tax_type TEXT,
  eta_sub_type TEXT,
  liability_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  recoverable_account_id INTEGER REFERENCES accounts(id) ON DELETE RESTRICT,
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  barcode TEXT UNIQUE,
  name TEXT NOT NULL,
  category_id INTEGER REFERENCES item_categories(id) ON DELETE RESTRICT,
  item_type TEXT NOT NULL CHECK (item_type IN ('PAPER', 'INK', 'COVER', 'PRINT_SUPPLY', 'BINDING_SUPPLY', 'PACKAGING', 'BOOK', 'SIGNATURE', 'SEMI_FINISHED', 'SPARE_PART', 'MAINTENANCE')),
  base_uom_id INTEGER NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
  dimensions TEXT,
  weight_gsm_scaled INTEGER NOT NULL DEFAULT 0,
  sheet_width_mm INTEGER NOT NULL DEFAULT 0,
  sheet_height_mm INTEGER NOT NULL DEFAULT 0,
  preferred_supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  min_stock_scaled INTEGER NOT NULL DEFAULT 0,
  reorder_point_scaled INTEGER NOT NULL DEFAULT 0,
  last_purchase_price_minor INTEGER NOT NULL DEFAULT 0,
  default_selling_price_minor INTEGER NOT NULL DEFAULT 0,
  storage_location TEXT,
  is_taxable INTEGER NOT NULL DEFAULT 1 CHECK (is_taxable IN (0, 1)),
  tax_rule_id INTEGER REFERENCES tax_rules(id) ON DELETE SET NULL,
  eta_item_code TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS item_uom_conversions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  uom_id INTEGER NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
  factor_to_base_scaled INTEGER NOT NULL CHECK (factor_to_base_scaled > 0),
  barcode TEXT,
  UNIQUE(item_id, uom_id)
);

CREATE TABLE IF NOT EXISTS books (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  subject TEXT,
  educational_stage TEXT,
  grade TEXT,
  semester TEXT,
  description TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS book_editions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE RESTRICT,
  item_id INTEGER NOT NULL UNIQUE REFERENCES items(id) ON DELETE RESTRICT,
  edition_year INTEGER NOT NULL,
  print_run_no INTEGER NOT NULL DEFAULT 1,
  page_count INTEGER NOT NULL CHECK (page_count > 0),
  trim_size TEXT NOT NULL,
  paper_spec TEXT,
  cover_spec TEXT,
  binding_method TEXT,
  standard_cost_minor INTEGER NOT NULL DEFAULT 0,
  default_selling_price_minor INTEGER NOT NULL DEFAULT 0,
  approved_design_attachment_id INTEGER REFERENCES attachments(id) ON DELETE SET NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE(book_id, edition_year, print_run_no)
);

CREATE TABLE IF NOT EXISTS book_design_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_edition_id INTEGER NOT NULL REFERENCES book_editions(id) ON DELETE CASCADE,
  revision_no INTEGER NOT NULL,
  file_name TEXT NOT NULL,
  attachment_id INTEGER REFERENCES attachments(id) ON DELETE SET NULL,
  change_summary TEXT NOT NULL,
  approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  UNIQUE(book_edition_id, revision_no)
);

CREATE TABLE IF NOT EXISTS customer_price_agreements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  book_edition_id INTEGER REFERENCES book_editions(id) ON DELETE RESTRICT,
  agreed_price_minor INTEGER NOT NULL CHECK (agreed_price_minor >= 0),
  discount_pct_scaled INTEGER NOT NULL DEFAULT 0,
  valid_from TEXT NOT NULL,
  valid_to TEXT NOT NULL,
  annual_agreement_ref TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS warehouse_balances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  book_edition_id INTEGER REFERENCES book_editions(id) ON DELETE RESTRICT,
  qty_on_hand_scaled INTEGER NOT NULL DEFAULT 0,
  qty_reserved_scaled INTEGER NOT NULL DEFAULT 0,
  avg_cost_minor INTEGER NOT NULL DEFAULT 0,
  total_value_minor INTEGER NOT NULL DEFAULT 0,
  last_movement_at TEXT,
  UNIQUE(warehouse_id, item_id)
);

CREATE INDEX IF NOT EXISTS idx_wb_warehouse_item ON warehouse_balances(warehouse_id, item_id);
