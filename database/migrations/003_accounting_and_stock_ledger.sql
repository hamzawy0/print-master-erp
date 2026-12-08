-- 003_accounting_and_stock_ledger.sql
-- PRINT MASTER ERP: Double-Entry General Ledger, Opening Balances, Stock Ledger, FIFO Layers & Reservations

CREATE TABLE IF NOT EXISTS journal_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  fiscal_period_id INTEGER NOT NULL REFERENCES fiscal_periods(id) ON DELETE RESTRICT,
  entry_date TEXT NOT NULL,
  posting_date TEXT NOT NULL,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('OPENING', 'MANUAL', 'AUTO', 'REVERSAL', 'ADJUSTMENT', 'CLOSING')),
  source_doc_type TEXT,
  source_doc_id INTEGER,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED', 'REVERSED')),
  reversed_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  total_debit_minor INTEGER NOT NULL DEFAULT 0 CHECK (total_debit_minor >= 0),
  total_credit_minor INTEGER NOT NULL DEFAULT 0 CHECK (total_credit_minor >= 0),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TEXT,
  posted_at TEXT,
  created_at TEXT NOT NULL,
  CHECK (total_debit_minor = total_credit_minor)
);

CREATE INDEX IF NOT EXISTS idx_je_date ON journal_entries(posting_date);
CREATE INDEX IF NOT EXISTS idx_je_source ON journal_entries(source_doc_type, source_doc_id);

CREATE TABLE IF NOT EXISTS journal_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  cost_center_id INTEGER REFERENCES cost_centers(id) ON DELETE RESTRICT,
  party_type TEXT CHECK (party_type IN ('CUSTOMER', 'SUPPLIER', 'SALES_REP', 'PARTNER')),
  party_id INTEGER,
  debit_minor INTEGER NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor INTEGER NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  description TEXT,
  due_date TEXT,
  CHECK ((debit_minor > 0 AND credit_minor = 0) OR (credit_minor > 0 AND debit_minor = 0))
);

CREATE INDEX IF NOT EXISTS idx_jl_account ON journal_lines(account_id);
CREATE INDEX IF NOT EXISTS idx_jl_party ON journal_lines(party_type, party_id);
CREATE INDEX IF NOT EXISTS idx_jl_cost_center ON journal_lines(cost_center_id);

-- Enforce immutability of posted journal entries and lines
CREATE TRIGGER IF NOT EXISTS trg_je_no_delete_posted
BEFORE DELETE ON journal_entries
WHEN OLD.status != 'DRAFT'
BEGIN
  SELECT RAISE(ABORT, 'Posted or reversed journal entries cannot be deleted');
END;

CREATE TRIGGER IF NOT EXISTS trg_je_no_mutate_posted
BEFORE UPDATE ON journal_entries
WHEN OLD.status != 'DRAFT'
  AND (
    NEW.entry_no != OLD.entry_no OR
    NEW.entry_date != OLD.entry_date OR
    NEW.posting_date != OLD.posting_date OR
    NEW.entry_type != OLD.entry_type OR
    NEW.total_debit_minor != OLD.total_debit_minor OR
    NEW.total_credit_minor != OLD.total_credit_minor OR
    NEW.description != OLD.description
  )
BEGIN
  SELECT RAISE(ABORT, 'Posted journal entries cannot be modified; create a reversal entry instead');
END;

CREATE TRIGGER IF NOT EXISTS trg_jl_no_update_posted
BEFORE UPDATE ON journal_lines
WHEN (SELECT status FROM journal_entries WHERE id = OLD.journal_entry_id) != 'DRAFT'
BEGIN
  SELECT RAISE(ABORT, 'Cannot modify lines of a posted journal entry');
END;

CREATE TRIGGER IF NOT EXISTS trg_jl_no_delete_posted
BEFORE DELETE ON journal_lines
WHEN (SELECT status FROM journal_entries WHERE id = OLD.journal_entry_id) != 'DRAFT'
BEGIN
  SELECT RAISE(ABORT, 'Cannot delete lines of a posted journal entry');
END;

CREATE TABLE IF NOT EXISTS opening_balance_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  fiscal_year_id INTEGER NOT NULL REFERENCES fiscal_years(id) ON DELETE RESTRICT,
  opening_date TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED')),
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  total_debit_minor INTEGER NOT NULL DEFAULT 0,
  total_credit_minor INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  posted_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stock_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  doc_type TEXT NOT NULL CHECK (doc_type IN ('RECEIPT', 'ISSUE', 'TRANSFER', 'STOCKTAKE_ADJUST', 'SCRAP', 'PRODUCTION_IN', 'PRODUCTION_OUT', 'OPENING', 'RETURN_IN', 'RETURN_OUT', 'REVERSAL')),
  doc_date TEXT NOT NULL,
  from_warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE RESTRICT,
  to_warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE RESTRICT,
  ref_doc_type TEXT,
  ref_doc_id INTEGER,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'POSTED', 'CANCELLED')),
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TEXT,
  posted_at TEXT,
  cancelled_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stock_ledger_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stock_transaction_id INTEGER NOT NULL REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  book_edition_id INTEGER REFERENCES book_editions(id) ON DELETE RESTRICT,
  movement_dir TEXT NOT NULL CHECK (movement_dir IN ('IN', 'OUT')),
  qty_base_scaled INTEGER NOT NULL CHECK (qty_base_scaled > 0),
  uom_id INTEGER NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
  qty_uom_scaled INTEGER NOT NULL CHECK (qty_uom_scaled > 0),
  unit_cost_minor INTEGER NOT NULL DEFAULT 0,
  total_cost_minor INTEGER NOT NULL DEFAULT 0,
  balance_after_scaled INTEGER NOT NULL,
  avg_cost_after_minor INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sle_wh_item ON stock_ledger_entries(warehouse_id, item_id, created_at);

CREATE TABLE IF NOT EXISTS fifo_layers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  book_edition_id INTEGER REFERENCES book_editions(id) ON DELETE RESTRICT,
  source_tx_id INTEGER NOT NULL REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  received_at TEXT NOT NULL,
  qty_initial_scaled INTEGER NOT NULL CHECK (qty_initial_scaled > 0),
  qty_remaining_scaled INTEGER NOT NULL CHECK (qty_remaining_scaled >= 0),
  unit_cost_minor INTEGER NOT NULL CHECK (unit_cost_minor >= 0)
);

CREATE INDEX IF NOT EXISTS idx_fifo_open ON fifo_layers(warehouse_id, item_id, qty_remaining_scaled, received_at);

CREATE TABLE IF NOT EXISTS stock_reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  book_edition_id INTEGER REFERENCES book_editions(id) ON DELETE RESTRICT,
  source_doc_type TEXT NOT NULL CHECK (source_doc_type IN ('SALES_ORDER', 'PRODUCTION_ORDER')),
  source_doc_id INTEGER NOT NULL,
  qty_reserved_scaled INTEGER NOT NULL CHECK (qty_reserved_scaled > 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RELEASED', 'CONSUMED')),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);
