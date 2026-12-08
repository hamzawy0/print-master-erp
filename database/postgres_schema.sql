-- PRINT MASTER ERP — PostgreSQL 16+ Production Schema
-- Equivalent relational schema to database/migrations/001..006 for large multi-branch LAN servers

-- 1. Core & Security
CREATE TABLE company_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  company_name TEXT NOT NULL,
  press_name TEXT NOT NULL,
  logo_path TEXT,
  address TEXT,
  phones_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  email TEXT,
  website TEXT,
  tax_reg_no TEXT,
  commercial_reg_no TEXT,
  default_currency TEXT NOT NULL DEFAULT 'EGP',
  timezone TEXT NOT NULL DEFAULT 'Africa/Cairo',
  date_format TEXT NOT NULL DEFAULT 'YYYY-MM-DD',
  show_hijri BOOLEAN NOT NULL DEFAULT FALSE,
  thousands_sep TEXT NOT NULL DEFAULT ',',
  decimal_sep TEXT NOT NULL DEFAULT '.',
  currency_decimals INTEGER NOT NULL DEFAULT 2,
  qty_decimals INTEGER NOT NULL DEFAULT 2,
  weight_decimals INTEGER NOT NULL DEFAULT 3,
  rate_decimals INTEGER NOT NULL DEFAULT 2,
  inventory_valuation_method TEXT NOT NULL DEFAULT 'WEIGHTED_AVG' CHECK (inventory_valuation_method IN ('WEIGHTED_AVG', 'FIFO')),
  allow_negative_stock BOOLEAN NOT NULL DEFAULT FALSE,
  require_manager_password_for_amend BOOLEAN NOT NULL DEFAULT TRUE,
  max_failed_login_attempts INTEGER NOT NULL DEFAULT 5,
  lockout_minutes INTEGER NOT NULL DEFAULT 15,
  invoice_settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  numbering_settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  warehouse_settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  production_settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  print_settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  whatsapp_settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  backup_settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  eta_settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE branches (
  id BIGSERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  address TEXT,
  phone TEXT,
  is_main BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE fiscal_years (
  id BIGSERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  closed_by BIGINT,
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE fiscal_periods (
  id BIGSERIAL PRIMARY KEY,
  fiscal_year_id BIGINT NOT NULL REFERENCES fiscal_years(id) ON DELETE RESTRICT,
  period_no INTEGER NOT NULL,
  name TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  UNIQUE(fiscal_year_id, period_no)
);

CREATE TABLE document_sequences (
  id BIGSERIAL PRIMARY KEY,
  branch_id BIGINT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  fiscal_year_id BIGINT NOT NULL REFERENCES fiscal_years(id) ON DELETE RESTRICT,
  doc_type TEXT NOT NULL,
  prefix TEXT NOT NULL,
  next_no BIGINT NOT NULL DEFAULT 1 CHECK (next_no >= 1),
  padding INTEGER NOT NULL DEFAULT 5 CHECK (padding >= 3),
  UNIQUE(branch_id, fiscal_year_id, doc_type)
);

CREATE TABLE roles (
  id BIGSERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE permissions (
  id BIGSERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  module TEXT NOT NULL,
  action TEXT NOT NULL,
  description TEXT
);

CREATE TABLE role_permissions (
  role_id BIGINT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id BIGINT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE users (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role_id BIGINT NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  branch_id BIGINT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  sales_rep_id BIGINT,
  max_discount_pct_scaled BIGINT NOT NULL DEFAULT 0,
  allowed_devices_limit INTEGER NOT NULL DEFAULT 3 CHECK (allowed_devices_limit >= 1),
  failed_login_count INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  last_login_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE audit_logs (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  session_id BIGINT,
  branch_id BIGINT REFERENCES branches(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  doc_no TEXT,
  reason TEXT,
  old_values_json JSONB,
  new_values_json JSONB,
  ip_address TEXT,
  severity TEXT NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO', 'WARNING', 'SENSITIVE', 'CRITICAL')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Note: All monetary amounts use BIGINT scaled by 10^4 (0.0001 EGP exact precision)
--    All quantities & paper weights use BIGINT scaled by 10^6
--    Full DDL definitions for all 50+ operational tables mirror database/migrations/001..006.sql
--    with BIGINT/NUMERIC(19,4), TIMESTAMPTZ, and JSONB types.
