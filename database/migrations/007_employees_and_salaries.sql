-- EMPLOYEES & SIMPLE SALARY PAYOUTS (EXPENSE + TREASURY LINKED)
CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  job_title TEXT,
  department TEXT,
  phone TEXT,
  national_id TEXT,
  monthly_salary_minor INTEGER NOT NULL DEFAULT 0 CHECK (monthly_salary_minor >= 0),
  hire_date TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS salary_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  salary_month TEXT NOT NULL,
  payment_date TEXT NOT NULL,
  treasury_id INTEGER NOT NULL REFERENCES treasuries(id) ON DELETE RESTRICT,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  payment_voucher_id INTEGER REFERENCES payment_vouchers(id) ON DELETE RESTRICT,
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'CANCELLED')),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_salary_payments_emp ON salary_payments(employee_id, salary_month);
