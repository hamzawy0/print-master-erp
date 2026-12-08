-- 005_production_samples_quality_maintenance.sql
-- PRINT MASTER ERP: Machines, Paper Cost Calculator, BOM, Production Orders & 9 Stages, Rework, Samples, Quality, Maintenance

CREATE TABLE IF NOT EXISTS machines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fixed_asset_id INTEGER,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  machine_type TEXT NOT NULL CHECK (machine_type IN ('DIGITAL_PRESS', 'OFFSET_PRESS', 'CUTTER', 'COLLATOR', 'STITCHER', 'BINDER', 'LAMINATOR', 'OTHER')),
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  cost_center_id INTEGER NOT NULL REFERENCES cost_centers(id) ON DELETE RESTRICT,
  hourly_rate_minor INTEGER NOT NULL DEFAULT 0,
  running_hours_scaled INTEGER NOT NULL DEFAULT 0,
  pm_interval_hours_scaled INTEGER NOT NULL DEFAULT 0,
  next_pm_due_date TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'MAINTENANCE', 'IDLE', 'RETIRED')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS boms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  book_edition_id INTEGER REFERENCES book_editions(id) ON DELETE RESTRICT,
  batch_qty_scaled INTEGER NOT NULL DEFAULT 1000000 CHECK (batch_qty_scaled > 0),
  standard_waste_pct_scaled INTEGER NOT NULL DEFAULT 50000,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bom_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bom_id INTEGER NOT NULL REFERENCES boms(id) ON DELETE CASCADE,
  component_type TEXT NOT NULL CHECK (component_type IN ('PAPER', 'INK', 'PLATE', 'COVER', 'BINDING', 'PACKAGING', 'LABOR', 'ELECTRICITY', 'MACHINE', 'MAINTENANCE', 'OVERHEAD')),
  item_id INTEGER REFERENCES items(id) ON DELETE RESTRICT,
  uom_id INTEGER REFERENCES units_of_measure(id) ON DELETE RESTRICT,
  qty_per_batch_scaled INTEGER NOT NULL DEFAULT 0,
  waste_pct_scaled INTEGER NOT NULL DEFAULT 0,
  standard_cost_minor INTEGER NOT NULL DEFAULT 0,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS paper_cost_calculations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  book_edition_id INTEGER REFERENCES book_editions(id) ON DELETE SET NULL,
  input_json TEXT NOT NULL,
  result_json TEXT NOT NULL,
  manual_override_sheets INTEGER,
  manual_override_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  manual_override_reason TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS production_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  sales_order_id INTEGER REFERENCES sales_orders(id) ON DELETE SET NULL,
  book_edition_id INTEGER REFERENCES book_editions(id) ON DELETE RESTRICT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  bom_id INTEGER REFERENCES boms(id) ON DELETE SET NULL,
  calculation_id INTEGER REFERENCES paper_cost_calculations(id) ON DELETE SET NULL,
  qty_ordered_scaled INTEGER NOT NULL CHECK (qty_ordered_scaled > 0),
  qty_completed_scaled INTEGER NOT NULL DEFAULT 0,
  qty_scrap_scaled INTEGER NOT NULL DEFAULT 0,
  page_count INTEGER NOT NULL DEFAULT 0,
  trim_size TEXT,
  paper_item_id INTEGER REFERENCES items(id) ON DELETE RESTRICT,
  paper_gsm_scaled INTEGER NOT NULL DEFAULT 0,
  colors_front INTEGER NOT NULL DEFAULT 1,
  colors_back INTEGER NOT NULL DEFAULT 1,
  print_sides INTEGER NOT NULL DEFAULT 2 CHECK (print_sides IN (1, 2)),
  cover_spec TEXT,
  binding_method TEXT,
  start_date TEXT NOT NULL,
  target_delivery_date TEXT NOT NULL,
  primary_machine_id INTEGER REFERENCES machines(id) ON DELETE SET NULL,
  supervisor_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  cost_center_id INTEGER NOT NULL REFERENCES cost_centers(id) ON DELETE RESTRICT,
  estimated_cost_minor INTEGER NOT NULL DEFAULT 0,
  actual_material_cost_minor INTEGER NOT NULL DEFAULT 0,
  actual_conversion_cost_minor INTEGER NOT NULL DEFAULT 0,
  actual_total_cost_minor INTEGER NOT NULL DEFAULT 0,
  wip_balance_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'IN_PROGRESS', 'PARTIAL_COMPLETE', 'COMPLETED', 'CANCELLED')),
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS production_order_stages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  production_order_id INTEGER NOT NULL REFERENCES production_orders(id) ON DELETE CASCADE,
  stage_seq INTEGER NOT NULL,
  stage_code TEXT NOT NULL,
  stage_name TEXT NOT NULL,
  machine_id INTEGER REFERENCES machines(id) ON DELETE SET NULL,
  supervisor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  qty_input_scaled INTEGER NOT NULL DEFAULT 0,
  qty_output_scaled INTEGER NOT NULL DEFAULT 0,
  qty_rejected_scaled INTEGER NOT NULL DEFAULT 0,
  qty_scrap_scaled INTEGER NOT NULL DEFAULT 0,
  started_at TEXT,
  ended_at TEXT,
  labor_cost_minor INTEGER NOT NULL DEFAULT 0,
  electricity_cost_minor INTEGER NOT NULL DEFAULT 0,
  machine_cost_minor INTEGER NOT NULL DEFAULT 0,
  overhead_cost_minor INTEGER NOT NULL DEFAULT 0,
  stage_cost_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'REWORK_RETURNED')),
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  notes TEXT,
  UNIQUE(production_order_id, stage_seq)
);

CREATE TABLE IF NOT EXISTS production_material_issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  production_order_id INTEGER NOT NULL REFERENCES production_orders(id) ON DELETE RESTRICT,
  from_warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  wip_warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  issue_date TEXT NOT NULL,
  total_cost_minor INTEGER NOT NULL DEFAULT 0,
  stock_transaction_id INTEGER REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS production_material_issue_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id INTEGER NOT NULL REFERENCES production_material_issues(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  uom_id INTEGER NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
  qty_scaled INTEGER NOT NULL CHECK (qty_scaled > 0),
  unit_cost_minor INTEGER NOT NULL DEFAULT 0,
  total_cost_minor INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS production_outputs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  production_order_id INTEGER NOT NULL REFERENCES production_orders(id) ON DELETE RESTRICT,
  output_date TEXT NOT NULL,
  good_qty_scaled INTEGER NOT NULL DEFAULT 0 CHECK (good_qty_scaled >= 0),
  scrap_qty_scaled INTEGER NOT NULL DEFAULT 0 CHECK (scrap_qty_scaled >= 0),
  to_finished_warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  to_scrap_warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE RESTRICT,
  finished_cost_minor INTEGER NOT NULL DEFAULT 0,
  scrap_recoverable_value_minor INTEGER NOT NULL DEFAULT 0,
  abnormal_scrap_loss_minor INTEGER NOT NULL DEFAULT 0,
  stock_transaction_id INTEGER REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rework_authorizations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  production_order_id INTEGER NOT NULL REFERENCES production_orders(id) ON DELETE RESTRICT,
  from_stage_seq INTEGER NOT NULL,
  to_stage_seq INTEGER NOT NULL,
  qty_returned_scaled INTEGER NOT NULL CHECK (qty_returned_scaled > 0),
  reason TEXT NOT NULL,
  authorized_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  authorized_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sample_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  book_edition_id INTEGER REFERENCES book_editions(id) ON DELETE RESTRICT,
  production_order_id INTEGER REFERENCES production_orders(id) ON DELETE SET NULL,
  qty_scaled INTEGER NOT NULL DEFAULT 1000000 CHECK (qty_scaled > 0),
  is_paid INTEGER NOT NULL DEFAULT 0 CHECK (is_paid IN (0, 1)),
  fee_minor INTEGER NOT NULL DEFAULT 0,
  material_cost_minor INTEGER NOT NULL DEFAULT 0,
  total_cost_minor INTEGER NOT NULL DEFAULT 0,
  materials_used_json TEXT NOT NULL DEFAULT '[]',
  customer_approval_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (customer_approval_status IN ('PENDING', 'APPROVED', 'REVISION_REQUESTED', 'REJECTED')),
  revision_notes TEXT,
  converted_to_finished INTEGER NOT NULL DEFAULT 0 CHECK (converted_to_finished IN (0, 1)),
  stock_transaction_id INTEGER REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'DELIVERED', 'CONVERTED_TO_FINISHED', 'CANCELLED')),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS quality_inspections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  inspection_type TEXT NOT NULL CHECK (inspection_type IN ('SAMPLE', 'PRINTING', 'BINDING', 'DIMENSIONS', 'FINAL')),
  production_order_id INTEGER REFERENCES production_orders(id) ON DELETE SET NULL,
  stage_id INTEGER REFERENCES production_order_stages(id) ON DELETE SET NULL,
  sample_request_id INTEGER REFERENCES sample_requests(id) ON DELETE SET NULL,
  qty_inspected_scaled INTEGER NOT NULL CHECK (qty_inspected_scaled > 0),
  qty_passed_scaled INTEGER NOT NULL DEFAULT 0,
  qty_rejected_scaled INTEGER NOT NULL DEFAULT 0,
  defect_details_json TEXT NOT NULL DEFAULT '[]',
  rework_reason TEXT,
  inspector_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  result TEXT NOT NULL CHECK (result IN ('PASS', 'CONDITIONAL', 'FAIL')),
  inspected_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS maintenance_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  machine_id INTEGER NOT NULL REFERENCES machines(id) ON DELETE RESTRICT,
  maint_type TEXT NOT NULL CHECK (maint_type IN ('PREVENTIVE', 'BREAKDOWN')),
  reported_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  downtime_minutes INTEGER NOT NULL DEFAULT 0,
  spare_parts_json TEXT NOT NULL DEFAULT '[]',
  spare_parts_cost_minor INTEGER NOT NULL DEFAULT 0,
  labor_cost_minor INTEGER NOT NULL DEFAULT 0,
  total_cost_minor INTEGER NOT NULL DEFAULT 0,
  technician_name TEXT,
  stock_transaction_id INTEGER REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'COMPLETED')),
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT
);
