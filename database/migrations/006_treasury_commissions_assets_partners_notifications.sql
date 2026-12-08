-- 006_treasury_commissions_assets_partners_notifications.sql
-- PRINT MASTER ERP: Treasuries, Cheques, Collections & Rep Custody, Commissions, Assets/Installments, Partners, WhatsApp & Notifications

CREATE TABLE IF NOT EXISTS treasuries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  treasury_type TEXT NOT NULL CHECK (treasury_type IN ('CASH_SAFE', 'BANK_ACCOUNT', 'E_WALLET')),
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  bank_name TEXT,
  account_number TEXT,
  iban TEXT,
  opening_balance_minor INTEGER NOT NULL DEFAULT 0,
  current_balance_minor INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cheques (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cheque_no TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('INCOMING', 'OUTGOING')),
  bank_name TEXT NOT NULL,
  issue_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  party_type TEXT NOT NULL CHECK (party_type IN ('CUSTOMER', 'SUPPLIER', 'OTHER')),
  party_id INTEGER,
  treasury_id INTEGER REFERENCES treasuries(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED', 'UNDER_COLLECTION', 'COLLECTED', 'BOUNCED', 'ENDORSED', 'PAID', 'CANCELLED')),
  status_history_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS receipt_vouchers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  receipt_date TEXT NOT NULL,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  sales_rep_id INTEGER REFERENCES sales_reps(id) ON DELETE RESTRICT,
  sales_invoice_id INTEGER REFERENCES sales_invoices(id) ON DELETE RESTRICT,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('CASH', 'BANK_TRANSFER', 'CHEQUE', 'ELECTRONIC')),
  allocation_type TEXT NOT NULL DEFAULT 'PARTIAL' CHECK (allocation_type IN ('FULL', 'PARTIAL', 'ON_ACCOUNT')),
  target_type TEXT NOT NULL CHECK (target_type IN ('REP_CUSTODY', 'TREASURY_DIRECT')),
  treasury_id INTEGER REFERENCES treasuries(id) ON DELETE RESTRICT,
  custody_status TEXT NOT NULL CHECK (custody_status IN ('HELD_BY_REP', 'HANDED_OVER_PENDING', 'DEPOSITED_APPROVED', 'DIRECT_DEPOSITED')),
  cheque_id INTEGER REFERENCES cheques(id) ON DELETE RESTRICT,
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'POSTED', 'CANCELLED')),
  idempotency_key TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TEXT,
  cancelled_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rv_rep_custody ON receipt_vouchers(sales_rep_id, custody_status);

CREATE TABLE IF NOT EXISTS receipt_invoice_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_voucher_id INTEGER NOT NULL REFERENCES receipt_vouchers(id) ON DELETE CASCADE,
  sales_invoice_id INTEGER NOT NULL REFERENCES sales_invoices(id) ON DELETE RESTRICT,
  allocated_minor INTEGER NOT NULL CHECK (allocated_minor > 0)
);

CREATE TABLE IF NOT EXISTS rep_custody_handovers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  handover_date TEXT NOT NULL,
  sales_rep_id INTEGER NOT NULL REFERENCES sales_reps(id) ON DELETE RESTRICT,
  treasury_id INTEGER NOT NULL REFERENCES treasuries(id) ON DELETE RESTRICT,
  amount_claimed_minor INTEGER NOT NULL CHECK (amount_claimed_minor >= 0),
  amount_verified_minor INTEGER NOT NULL CHECK (amount_verified_minor >= 0),
  variance_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED_MATCHED', 'DISCREPANCY', 'CANCELLED')),
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  received_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TEXT,
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rep_custody_handover_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  handover_id INTEGER NOT NULL REFERENCES rep_custody_handovers(id) ON DELETE CASCADE,
  receipt_voucher_id INTEGER NOT NULL UNIQUE REFERENCES receipt_vouchers(id) ON DELETE RESTRICT,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0)
);

CREATE TABLE IF NOT EXISTS payment_vouchers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  payment_date TEXT NOT NULL,
  payee_type TEXT NOT NULL CHECK (payee_type IN ('SUPPLIER', 'EXPENSE', 'REP_COMMISSION', 'PARTNER', 'OTHER')),
  payee_id INTEGER,
  purchase_invoice_id INTEGER REFERENCES purchase_invoices(id) ON DELETE RESTRICT,
  treasury_id INTEGER NOT NULL REFERENCES treasuries(id) ON DELETE RESTRICT,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('CASH', 'BANK_TRANSFER', 'CHEQUE', 'ELECTRONIC')),
  cheque_id INTEGER REFERENCES cheques(id) ON DELETE RESTRICT,
  cost_center_id INTEGER REFERENCES cost_centers(id) ON DELETE RESTRICT,
  expense_account_id INTEGER REFERENCES accounts(id) ON DELETE RESTRICT,
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'POSTED', 'CANCELLED')),
  idempotency_key TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TEXT,
  cancelled_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS treasury_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  from_treasury_id INTEGER NOT NULL REFERENCES treasuries(id) ON DELETE RESTRICT,
  to_treasury_id INTEGER NOT NULL REFERENCES treasuries(id) ON DELETE RESTRICT,
  transfer_date TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  fee_minor INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS treasury_counts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  treasury_id INTEGER NOT NULL REFERENCES treasuries(id) ON DELETE RESTRICT,
  count_date TEXT NOT NULL,
  expected_balance_minor INTEGER NOT NULL,
  counted_balance_minor INTEGER NOT NULL,
  variance_minor INTEGER NOT NULL,
  denominations_json TEXT NOT NULL DEFAULT '{}',
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('DRAFT', 'POSTED')),
  notes TEXT,
  counted_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bank_reconciliations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  treasury_id INTEGER NOT NULL REFERENCES treasuries(id) ON DELETE RESTRICT,
  statement_date TEXT NOT NULL,
  book_balance_minor INTEGER NOT NULL,
  bank_statement_balance_minor INTEGER NOT NULL,
  difference_minor INTEGER NOT NULL,
  matched_items_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'RECONCILED')),
  reconciled_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

-- COMMISSION ENGINE
CREATE TABLE IF NOT EXISTS commission_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  basis TEXT NOT NULL CHECK (basis IN ('GROSS_SALES', 'NET_SALES', 'ACTUAL_COLLECTION', 'REALIZED_PROFIT')),
  tier_mode TEXT NOT NULL DEFAULT 'WHOLE_AMOUNT' CHECK (tier_mode IN ('WHOLE_AMOUNT', 'MARGINAL_SLABS')),
  priority INTEGER NOT NULL DEFAULT 100,
  prevent_duplicate INTEGER NOT NULL DEFAULT 1 CHECK (prevent_duplicate IN (0, 1)),
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS commission_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id INTEGER NOT NULL REFERENCES commission_plans(id) ON DELETE CASCADE,
  rule_name TEXT NOT NULL,
  filter_customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  filter_region_id INTEGER REFERENCES regions(id) ON DELETE CASCADE,
  filter_item_id INTEGER REFERENCES items(id) ON DELETE CASCADE,
  filter_delivery_method TEXT,
  min_target_attainment_pct_scaled INTEGER NOT NULL DEFAULT 0,
  overdue_days_threshold INTEGER NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 100,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS commission_tiers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id INTEGER NOT NULL REFERENCES commission_rules(id) ON DELETE CASCADE,
  from_amount_minor INTEGER NOT NULL DEFAULT 0,
  to_amount_minor INTEGER,
  rate_pct_scaled INTEGER NOT NULL CHECK (rate_pct_scaled >= 0)
);

CREATE TABLE IF NOT EXISTS commission_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sales_rep_id INTEGER NOT NULL REFERENCES sales_reps(id) ON DELETE RESTRICT,
  plan_id INTEGER NOT NULL REFERENCES commission_plans(id) ON DELETE RESTRICT,
  rule_id INTEGER REFERENCES commission_rules(id) ON DELETE RESTRICT,
  source_doc_type TEXT NOT NULL CHECK (source_doc_type IN ('SALES_INVOICE', 'RECEIPT_VOUCHER', 'SALES_RETURN', 'AMENDMENT')),
  source_doc_id INTEGER NOT NULL,
  base_amount_minor INTEGER NOT NULL,
  rate_pct_scaled INTEGER NOT NULL,
  commission_amount_minor INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'ESTIMATED' CHECK (status IN ('ESTIMATED', 'EARNED', 'PENDING', 'APPROVED', 'PAYABLE', 'PAID', 'SETTLED')),
  settlement_parent_id INTEGER REFERENCES commission_ledger(id) ON DELETE RESTRICT,
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  payment_voucher_id INTEGER REFERENCES payment_vouchers(id) ON DELETE RESTRICT,
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comm_source ON commission_ledger(source_doc_type, source_doc_id);

-- FIXED ASSETS, DIGITAL PRESS & INSTALLMENTS
CREATE TABLE IF NOT EXISTS fixed_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  asset_category TEXT NOT NULL CHECK (asset_category IN ('DIGITAL_PRESS', 'OFFSET_PRESS', 'BINDERY', 'VEHICLE', 'IT', 'OTHER')),
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  cost_center_id INTEGER NOT NULL REFERENCES cost_centers(id) ON DELETE RESTRICT,
  purchase_date TEXT NOT NULL,
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  bank_treasury_id INTEGER REFERENCES treasuries(id) ON DELETE SET NULL,
  original_cost_minor INTEGER NOT NULL CHECK (original_cost_minor > 0),
  salvage_value_minor INTEGER NOT NULL DEFAULT 0,
  useful_life_months INTEGER NOT NULL CHECK (useful_life_months > 0),
  depreciation_method TEXT NOT NULL DEFAULT 'STRAIGHT_LINE' CHECK (depreciation_method IN ('STRAIGHT_LINE', 'DECLINING_BALANCE')),
  accumulated_depreciation_minor INTEGER NOT NULL DEFAULT 0,
  net_book_value_minor INTEGER NOT NULL DEFAULT 0,
  allocation_target TEXT NOT NULL DEFAULT 'PRODUCTION_OVERHEAD' CHECK (allocation_target IN ('PRODUCTION_OVERHEAD', 'OPERATING_EXPENSE')),
  asset_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  accum_depr_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  depr_expense_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  purchase_journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISPOSED', 'FULLY_DEPRECIATED')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_financings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL UNIQUE REFERENCES fixed_assets(id) ON DELETE CASCADE,
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  bank_treasury_id INTEGER REFERENCES treasuries(id) ON DELETE SET NULL,
  down_payment_minor INTEGER NOT NULL DEFAULT 0,
  financed_principal_minor INTEGER NOT NULL CHECK (financed_principal_minor >= 0),
  total_interest_minor INTEGER NOT NULL DEFAULT 0,
  bank_fees_minor INTEGER NOT NULL DEFAULT 0,
  installment_count INTEGER NOT NULL CHECK (installment_count >= 1),
  remaining_principal_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SETTLED'))
);

CREATE TABLE IF NOT EXISTS asset_installments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  financing_id INTEGER NOT NULL REFERENCES asset_financings(id) ON DELETE CASCADE,
  installment_no INTEGER NOT NULL,
  due_date TEXT NOT NULL,
  principal_minor INTEGER NOT NULL CHECK (principal_minor >= 0),
  interest_minor INTEGER NOT NULL DEFAULT 0 CHECK (interest_minor >= 0),
  bank_fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (bank_fee_minor >= 0),
  total_installment_minor INTEGER NOT NULL CHECK (total_installment_minor > 0),
  remaining_principal_after_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DUE_SOON', 'OVERDUE', 'PAID')),
  paid_date TEXT,
  payment_voucher_id INTEGER REFERENCES payment_vouchers(id) ON DELETE RESTRICT,
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  UNIQUE(financing_id, installment_no)
);

CREATE TABLE IF NOT EXISTS depreciation_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL REFERENCES fixed_assets(id) ON DELETE RESTRICT,
  fiscal_period_id INTEGER NOT NULL REFERENCES fiscal_periods(id) ON DELETE RESTRICT,
  run_date TEXT NOT NULL,
  depr_amount_minor INTEGER NOT NULL CHECK (depr_amount_minor > 0),
  journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  UNIQUE(asset_id, fiscal_period_id)
);

-- PARTNERS & PROFIT DISTRIBUTION
CREATE TABLE IF NOT EXISTS partners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  capital_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  drawings_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  current_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  profit_payable_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS partner_ownership_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  partner_id INTEGER NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  ownership_pct_scaled INTEGER NOT NULL CHECK (ownership_pct_scaled > 0 AND ownership_pct_scaled <= 1000000),
  effective_date TEXT NOT NULL,
  notes TEXT,
  approved_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS partner_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  partner_id INTEGER NOT NULL REFERENCES partners(id) ON DELETE RESTRICT,
  tx_type TEXT NOT NULL CHECK (tx_type IN ('CAPITAL_CONTRIBUTION', 'CAPITAL_REDUCTION', 'DRAWING', 'CURRENT_DEPOSIT', 'CURRENT_WITHDRAWAL', 'PROFIT_PAYOUT')),
  tx_date TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  treasury_id INTEGER NOT NULL REFERENCES treasuries(id) ON DELETE RESTRICT,
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profit_distributions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  fiscal_year_id INTEGER NOT NULL REFERENCES fiscal_years(id) ON DELETE RESTRICT,
  distribution_date TEXT NOT NULL,
  total_revenue_minor INTEGER NOT NULL DEFAULT 0,
  total_cogs_minor INTEGER NOT NULL DEFAULT 0,
  total_expenses_minor INTEGER NOT NULL DEFAULT 0,
  total_depreciation_minor INTEGER NOT NULL DEFAULT 0,
  net_closed_profit_minor INTEGER NOT NULL,
  distributed_amount_minor INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'POSTED')),
  closing_journal_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  distribution_journal_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profit_distribution_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profit_distribution_id INTEGER NOT NULL REFERENCES profit_distributions(id) ON DELETE CASCADE,
  partner_id INTEGER NOT NULL REFERENCES partners(id) ON DELETE RESTRICT,
  ownership_pct_scaled INTEGER NOT NULL,
  entitled_amount_minor INTEGER NOT NULL,
  paid_amount_minor INTEGER NOT NULL DEFAULT 0
);

-- WHATSAPP & NOTIFICATIONS
CREATE TABLE IF NOT EXISTS whatsapp_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  doc_no TEXT,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  recipient_phone TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('CLOUD_API', 'CLICK_TO_CHAT')),
  message_body TEXT NOT NULL,
  pdf_attachment_id INTEGER REFERENCES attachments(id) ON DELETE SET NULL,
  provider_message_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'OPENED_CLICK_TO_CHAT')),
  error_message TEXT,
  sent_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  sent_at TEXT NOT NULL,
  delivered_at TEXT,
  read_at TEXT
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_code TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('INFO', 'WARNING', 'HIGH', 'CRITICAL')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  entity_type TEXT,
  entity_id INTEGER,
  assigned_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  assigned_role_id INTEGER REFERENCES roles(id) ON DELETE CASCADE,
  due_at TEXT,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  read_at TEXT,
  resolution_status TEXT NOT NULL DEFAULT 'OPEN' CHECK (resolution_status IN ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED')),
  resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notif_status ON notifications(resolution_status, severity, created_at);
