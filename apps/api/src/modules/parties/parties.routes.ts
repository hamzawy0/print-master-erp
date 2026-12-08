import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { daysBetween, toMinor, toScaledPct, todayInTimezone } from '@print-master/shared';
import { writeAuditLog } from '../../core/audit.js';
import { requireAuth, requirePermission } from '../../core/security.js';
import { allocateDocNo } from '../../core/sequences.js';
import { execute, queryAll, queryOne, withTransaction } from '../../db/connection.js';
import { getPartySubledgerStatement, getSystemAccountId } from '../../engines/accounting.engine.js';

export async function partiesRoutes(app: FastifyInstance): Promise<void> {
  // ---------------- REGIONS ----------------
  app.get('/api/regions', { preHandler: requireAuth }, async (req) => {
    return queryAll(
      req.db,
      `SELECT r.*, sr.name AS manager_rep_name,
              (SELECT COUNT(*) FROM customers c WHERE c.region_id = r.id AND c.is_active = 1) AS customers_count
       FROM regions r
       LEFT JOIN sales_reps sr ON sr.id = r.manager_rep_id
       WHERE r.is_active = 1
       ORDER BY r.id ASC`
    );
  });

  app.post('/api/regions', { preHandler: requirePermission('regions.create') }, async (req, reply) => {
    const schema = z.object({
      code: z.string().min(1).optional(),
      name: z.string().min(2),
      description: z.string().optional(),
      managerRepId: z.number().int().positive().nullable().optional(),
    });
    const body = schema.parse(req.body);
    const code = body.code?.trim() || `REG-${Date.now().toString().slice(-5)}`;
    const res = execute(
      req.db,
      `INSERT INTO regions (code, name, description, manager_rep_id, is_active, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`,
      code,
      body.name,
      body.description ?? null,
      body.managerRepId ?? null,
      new Date().toISOString()
    );
    return reply.code(201).send({ id: res.lastInsertRowid, code });
  });

  app.put('/api/regions/:id', { preHandler: requirePermission('regions.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const schema = z.object({
      name: z.string().min(2),
      description: z.string().nullable().optional(),
      managerRepId: z.number().int().positive().nullable().optional(),
      isActive: z.boolean().default(true),
    });
    const body = schema.parse(req.body);
    execute(
      req.db,
      `UPDATE regions SET name = ?, description = ?, manager_rep_id = ?, is_active = ? WHERE id = ?`,
      body.name,
      body.description ?? null,
      body.managerRepId ?? null,
      body.isActive ? 1 : 0,
      id
    );
    return { ok: true };
  });

  // ---------------- SALES REPS ----------------
  app.get('/api/sales-reps', { preHandler: requireAuth }, async (req) => {
    const u = req.authUser!;
    const filterSql = u.roleCode === 'SALES_REP' && u.salesRepId ? `WHERE sr.is_active = 1 AND sr.id = ${u.salesRepId}` : 'WHERE sr.is_active = 1';
    return queryAll(
      req.db,
      `SELECT sr.*, reg.name AS region_name, cp.name AS commission_plan_name,
              COALESCE((SELECT SUM(si.total_minor) FROM sales_invoices si WHERE si.sales_rep_id = sr.id AND si.status = 'POSTED'), 0) AS total_sales_minor,
              COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.sales_rep_id = sr.id AND rv.status = 'POSTED'), 0) AS total_collected_minor,
              COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.sales_rep_id = sr.id AND rv.status = 'POSTED' AND rv.custody_status IN ('DEPOSITED_APPROVED', 'DIRECT_DEPOSITED')), 0) AS handed_over_minor,
              COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.sales_rep_id = sr.id AND rv.status = 'POSTED' AND rv.custody_status IN ('HELD_BY_REP', 'HANDED_OVER_PENDING')), 0) AS unhanded_custody_minor,
              COALESCE((SELECT SUM(cl.commission_amount_minor) FROM commission_ledger cl WHERE cl.sales_rep_id = sr.id AND cl.status IN ('EARNED', 'APPROVED', 'PAYABLE', 'PAID', 'SETTLED')), 0) AS earned_commission_minor,
              COALESCE((SELECT SUM(cl.commission_amount_minor) FROM commission_ledger cl WHERE cl.sales_rep_id = sr.id AND cl.status = 'PAID'), 0) AS paid_commission_minor
       FROM sales_reps sr
       LEFT JOIN regions reg ON reg.id = sr.region_id
       LEFT JOIN commission_plans cp ON cp.id = sr.commission_plan_id
       ${filterSql}
       ORDER BY sr.id ASC`
    );
  });

  app.post('/api/sales-reps', { preHandler: requirePermission('sales_reps.create') }, async (req, reply) => {
    const schema = z.object({
      name: z.string().min(2),
      phone: z.string().optional(),
      email: z.string().optional(),
      hireDate: z.string().optional(),
      regionId: z.number().int().positive().nullable().optional(),
      monthlyTarget: z.union([z.number(), z.string()]).default(0),
      commissionPlanId: z.number().int().positive().nullable().optional(),
    });
    const body = schema.parse(req.body);
    const { docNo: code } = allocateDocNo(req.db, req.authUser!.branchId, 'REP_CODE');
    const custodyAccId = getSystemAccountId(req.db, 'REP_CUSTODY');
    const commPayableAccId = getSystemAccountId(req.db, 'COMMISSION_PAYABLE');

    const res = execute(
      req.db,
      `INSERT INTO sales_reps (
        code, name, phone, email, hire_date, region_id, monthly_target_minor,
        commission_plan_id, custody_account_id, commission_payable_account_id, is_active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      code,
      body.name,
      body.phone ?? null,
      body.email ?? null,
      body.hireDate ?? todayInTimezone(),
      body.regionId ?? null,
      toMinor(body.monthlyTarget),
      body.commissionPlanId ?? null,
      custodyAccId,
      commPayableAccId,
      new Date().toISOString()
    );
    return reply.code(201).send({ id: res.lastInsertRowid, code });
  });

  app.put('/api/sales-reps/:id', { preHandler: requirePermission('sales_reps.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const schema = z.object({
      name: z.string().min(2),
      phone: z.string().nullable().optional(),
      email: z.string().nullable().optional(),
      regionId: z.number().int().positive().nullable().optional(),
      monthlyTarget: z.union([z.number(), z.string()]).default(0),
      commissionPlanId: z.number().int().positive().nullable().optional(),
      isActive: z.boolean().default(true),
    });
    const body = schema.parse(req.body);
    execute(
      req.db,
      `UPDATE sales_reps SET name = ?, phone = ?, email = ?, region_id = ?,
       monthly_target_minor = ?, commission_plan_id = ?, is_active = ? WHERE id = ?`,
      body.name,
      body.phone ?? null,
      body.email ?? null,
      body.regionId ?? null,
      toMinor(body.monthlyTarget),
      body.commissionPlanId ?? null,
      body.isActive ? 1 : 0,
      id
    );
    return { ok: true };
  });

  app.get('/api/sales-reps/:id/statement', { preHandler: requireAuth }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const u = req.authUser!;
    if (u.roleCode === 'SALES_REP' && u.salesRepId && u.salesRepId !== id) {
      return reply.code(403).send({ error: 'لا يمكنك عرض كشف حساب مندوب آخر' });
    }
    const rep = queryOne(req.db, `SELECT * FROM sales_reps WHERE id = ?`, id);
    if (!rep) return reply.code(404).send({ error: 'المندوب غير موجود' });

    const ledger = getPartySubledgerStatement(req.db, 'SALES_REP', id);
    const receipts = queryAll(
      req.db,
      `SELECT rv.*, c.name AS customer_name, c.code AS customer_code,
              si.doc_no AS invoice_doc_no,
              h.id AS handover_id, h.doc_no AS handover_doc_no, h.handover_date,
              COALESCE(ht.name, dt.name) AS receiving_treasury_name
       FROM receipt_vouchers rv
       JOIN customers c ON c.id = rv.customer_id
       LEFT JOIN sales_invoices si ON si.id = rv.sales_invoice_id
       LEFT JOIN rep_custody_handover_items hi ON hi.receipt_voucher_id = rv.id
       LEFT JOIN rep_custody_handovers h ON h.id = hi.handover_id
       LEFT JOIN treasuries ht ON ht.id = h.treasury_id
       LEFT JOIN treasuries dt ON dt.id = rv.treasury_id
       WHERE rv.sales_rep_id = ? AND rv.status = 'POSTED'
       ORDER BY rv.receipt_date DESC, rv.id DESC`,
      id
    );
    const handovers = queryAll(
      req.db,
      `SELECT h.*, t.name AS treasury_name FROM rep_custody_handovers h
       JOIN treasuries t ON t.id = h.treasury_id
       WHERE h.sales_rep_id = ? ORDER BY h.handover_date DESC`,
      id
    );
    const salesInvoices = queryAll(
      req.db,
      `SELECT si.id, si.doc_no, si.invoice_date, si.due_date, si.total_minor, si.paid_minor, si.remaining_minor, si.status,
              c.id AS customer_id, c.name AS customer_name, c.code AS customer_code
       FROM sales_invoices si
       JOIN customers c ON c.id = si.customer_id
       WHERE si.sales_rep_id = ?
       ORDER BY si.invoice_date DESC, si.id DESC`,
      id
    );
    const customers = queryAll(
      req.db,
      `SELECT c.id, c.code, c.name, c.phone_primary, reg.name AS region_name,
              COALESCE((SELECT SUM(jl.debit_minor - jl.credit_minor) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE jl.party_type = 'CUSTOMER' AND jl.party_id = c.id AND je.status IN ('POSTED', 'REVERSED')), 0) AS current_balance_minor
       FROM customers c
       LEFT JOIN regions reg ON reg.id = c.region_id
       WHERE c.sales_rep_id = ? AND c.is_active = 1
       ORDER BY c.id DESC`,
      id
    );
    const commissions = queryAll(
      req.db,
      `SELECT cl.*, cp.name AS plan_name FROM commission_ledger cl
       JOIN commission_plans cp ON cp.id = cl.plan_id
       WHERE cl.sales_rep_id = ? ORDER BY cl.created_at DESC`,
      id
    );

    return { rep, ledger, receipts, handovers, salesInvoices, customers, commissions };
  });

  // ---------------- CUSTOMERS ----------------
  app.get('/api/customers', { preHandler: requireAuth }, async (req) => {
    const u = req.authUser!;
    const q = (req.query as { search?: string; regionId?: string; customerType?: string; status?: string });
    const conds = ['c.is_active = 1'];
    const params: Array<string | number> = [];

    // Strict Sales Rep Isolation
    if (u.roleCode === 'SALES_REP' && u.salesRepId) {
      conds.push(`c.sales_rep_id = ?`);
      params.push(u.salesRepId);
    } else if (u.scopes.regions.length > 0 && u.roleCode !== 'SUPER_ADMIN') {
      conds.push(`c.region_id IN (${u.scopes.regions.join(',')})`);
    }

    if (q.search) {
      conds.push(`(c.name LIKE ? OR c.code LIKE ? OR c.internal_serial LIKE ? OR c.school_name LIKE ? OR c.phone_primary LIKE ?)`);
      const like = `%${q.search.trim()}%`;
      params.push(like, like, like, like, like);
    }
    if (q.regionId) {
      conds.push(`c.region_id = ?`);
      params.push(Number(q.regionId));
    }
    if (q.customerType) {
      conds.push(`c.customer_type = ?`);
      params.push(q.customerType);
    }
    if (q.status) {
      conds.push(`c.status = ?`);
      params.push(q.status);
    }

    return queryAll(
      req.db,
      `SELECT c.*, reg.name AS region_name, sr.name AS sales_rep_name,
              COALESCE((
                SELECT SUM(jl.debit_minor - jl.credit_minor)
                FROM journal_lines jl
                JOIN journal_entries je ON je.id = jl.journal_entry_id
                WHERE jl.party_type = 'CUSTOMER' AND jl.party_id = c.id AND je.status IN ('POSTED', 'REVERSED')
              ), 0) AS current_balance_minor,
              COALESCE((SELECT SUM(si.total_minor) FROM sales_invoices si WHERE si.customer_id = c.id AND si.status = 'POSTED'), 0) AS total_sales_minor,
              COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.customer_id = c.id AND rv.status = 'POSTED'), 0) AS total_collections_minor
       FROM customers c
       LEFT JOIN regions reg ON reg.id = c.region_id
       LEFT JOIN sales_reps sr ON sr.id = c.sales_rep_id
       WHERE ${conds.join(' AND ')}
       ORDER BY c.id DESC`,
      ...params
    );
  });

  app.post('/api/customers', { preHandler: requirePermission('customers.create') }, async (req, reply) => {
    const schema = z.object({
      name: z.string().min(2),
      schoolName: z.string().optional(),
      organizationName: z.string().optional(),
      customerType: z.enum(['SCHOOL', 'BOOKSTORE', 'DISTRIBUTOR', 'INDIVIDUAL', 'COMPANY']).default('SCHOOL'),
      regionId: z.number().int().positive().nullable().optional(),
      address: z.string().optional(),
      phonePrimary: z.string().optional(),
      phonesExtra: z.array(z.string()).default([]),
      email: z.string().optional(),
      taxRegNo: z.string().optional(),
      salesRepId: z.number().int().positive().nullable().optional(),
      creditLimit: z.union([z.number(), z.string()]).default(0),
      paymentTermDays: z.number().int().min(0).default(0),
      paymentTermsText: z.string().optional(),
      relationshipStartDate: z.string().optional(),
      notes: z.string().optional(),
    });
    const body = schema.parse(req.body);
    const u = req.authUser!;
    const assignedRepId = u.roleCode === 'SALES_REP' && u.salesRepId ? u.salesRepId : body.salesRepId ?? null;

    const id = withTransaction(req.db, () => {
      const { docNo: code } = allocateDocNo(req.db, u.branchId, 'CUSTOMER_CODE');
      const serial = `INT-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
      const now = new Date().toISOString();
      const res = execute(
        req.db,
        `INSERT INTO customers (
          code, internal_serial, name, school_name, organization_name, customer_type,
          region_id, address, phone_primary, phones_extra_json, email, tax_reg_no,
          sales_rep_id, credit_limit_minor, payment_term_days, payment_terms_text,
          relationship_start_date, status, notes, is_active, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, 1, ?, ?, ?)`,
        code,
        serial,
        body.name.trim(),
        body.schoolName ?? null,
        body.organizationName ?? null,
        body.customerType,
        body.regionId ?? null,
        body.address ?? null,
        body.phonePrimary ?? null,
        JSON.stringify(body.phonesExtra),
        body.email ?? null,
        body.taxRegNo ?? null,
        assignedRepId,
        toMinor(body.creditLimit),
        body.paymentTermDays,
        body.paymentTermsText ?? null,
        body.relationshipStartDate ?? todayInTimezone(),
        body.notes ?? null,
        u.id,
        now,
        now
      );
      if (assignedRepId) {
        execute(
          req.db,
          `INSERT INTO customer_rep_history (customer_id, from_rep_id, to_rep_id, effective_date, reason, transferred_by, created_at)
           VALUES (?, NULL, ?, ?, 'تعيين المندوب الأول عند إنشاء العميل', ?, ?)`,
          res.lastInsertRowid,
          assignedRepId,
          todayInTimezone(),
          u.id,
          now
        );
      }
      writeAuditLog(req.db, {
        userId: u.id,
        action: 'CREATE_CUSTOMER',
        entityType: 'CUSTOMER',
        entityId: res.lastInsertRowid,
        docNo: code,
        newValues: { name: body.name, code },
      });
      return { id: res.lastInsertRowid, code, internalSerial: serial };
    });

    return reply.code(201).send(id);
  });

  app.put('/api/customers/:id', { preHandler: requirePermission('customers.edit') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const existing = queryOne<{ id: number; sales_rep_id: number | null }>(req.db, `SELECT id, sales_rep_id FROM customers WHERE id = ?`, id);
    if (!existing) return reply.code(404).send({ error: 'العميل غير موجود' });
    if (req.authUser!.roleCode === 'SALES_REP' && existing.sales_rep_id !== req.authUser!.salesRepId) {
      return reply.code(403).send({ error: 'غير مصرح بتعديل عميل لا يتبعك' });
    }

    const schema = z.object({
      name: z.string().min(2),
      schoolName: z.string().nullable().optional(),
      organizationName: z.string().nullable().optional(),
      customerType: z.enum(['SCHOOL', 'BOOKSTORE', 'DISTRIBUTOR', 'INDIVIDUAL', 'COMPANY']),
      regionId: z.number().int().positive().nullable().optional(),
      address: z.string().nullable().optional(),
      phonePrimary: z.string().nullable().optional(),
      phonesExtra: z.array(z.string()).default([]),
      email: z.string().nullable().optional(),
      taxRegNo: z.string().nullable().optional(),
      creditLimit: z.union([z.number(), z.string()]).default(0),
      paymentTermDays: z.number().int().min(0).default(0),
      paymentTermsText: z.string().nullable().optional(),
      status: z.enum(['ACTIVE', 'SUSPENDED', 'BLOCKED']).default('ACTIVE'),
      notes: z.string().nullable().optional(),
    });
    const body = schema.parse(req.body);
    execute(
      req.db,
      `UPDATE customers SET name = ?, school_name = ?, organization_name = ?, customer_type = ?,
       region_id = ?, address = ?, phone_primary = ?, phones_extra_json = ?, email = ?,
       tax_reg_no = ?, credit_limit_minor = ?, payment_term_days = ?, payment_terms_text = ?,
       status = ?, notes = ?, updated_at = ? WHERE id = ?`,
      body.name.trim(),
      body.schoolName ?? null,
      body.organizationName ?? null,
      body.customerType,
      body.regionId ?? null,
      body.address ?? null,
      body.phonePrimary ?? null,
      JSON.stringify(body.phonesExtra),
      body.email ?? null,
      body.taxRegNo ?? null,
      toMinor(body.creditLimit),
      body.paymentTermDays,
      body.paymentTermsText ?? null,
      body.status,
      body.notes ?? null,
      new Date().toISOString(),
      id
    );
    return { ok: true };
  });

  app.post('/api/customers/:id/transfer-rep', { preHandler: requirePermission('customers.edit') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const schema = z.object({
      toRepId: z.number().int().positive(),
      effectiveDate: z.string().optional(),
      reason: z.string().min(2),
    });
    const body = schema.parse(req.body);
    const cust = queryOne<{ id: number; sales_rep_id: number | null; code: string }>(
      req.db,
      `SELECT id, sales_rep_id, code FROM customers WHERE id = ?`,
      id
    );
    if (!cust) return reply.code(404).send({ error: 'العميل غير موجود' });

    withTransaction(req.db, () => {
      execute(
        req.db,
        `INSERT INTO customer_rep_history (customer_id, from_rep_id, to_rep_id, effective_date, reason, transferred_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        id,
        cust.sales_rep_id,
        body.toRepId,
        body.effectiveDate ?? todayInTimezone(),
        body.reason,
        req.authUser!.id,
        new Date().toISOString()
      );
      execute(
        req.db,
        `UPDATE customers SET sales_rep_id = ?, updated_at = ? WHERE id = ?`,
        body.toRepId,
        new Date().toISOString(),
        id
      );
      writeAuditLog(req.db, {
        userId: req.authUser!.id,
        action: 'TRANSFER_CUSTOMER_REP',
        entityType: 'CUSTOMER',
        entityId: id,
        docNo: cust.code,
        reason: body.reason,
        oldValues: { salesRepId: cust.sales_rep_id },
        newValues: { salesRepId: body.toRepId },
      });
    });
    return { ok: true };
  });

  app.get('/api/customers/:id/statement', { preHandler: requireAuth }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const q = req.query as { fromDate?: string; toDate?: string };
    const cust = queryOne<{ id: number; sales_rep_id: number | null }>(req.db, `SELECT * FROM customers WHERE id = ?`, id);
    if (!cust) return reply.code(404).send({ error: 'العميل غير موجود' });
    if (req.authUser!.roleCode === 'SALES_REP' && cust.sales_rep_id !== req.authUser!.salesRepId) {
      return reply.code(403).send({ error: 'غير مصرح بالوصول لكشف حساب هذا العميل' });
    }

    const ledger = getPartySubledgerStatement(req.db, 'CUSTOMER', id, q.fromDate, q.toDate);
    const invoices = queryAll<{
      id: number;
      doc_no: string;
      invoice_date: string;
      due_date: string;
      total_minor: number;
      paid_minor: number;
      remaining_minor: number;
      status: string;
    }>(
      req.db,
      `SELECT id, doc_no, invoice_date, due_date, total_minor, paid_minor, remaining_minor, status
       FROM sales_invoices WHERE customer_id = ? AND status = 'POSTED' ORDER BY invoice_date DESC`,
      id
    );
    const collections = queryAll(
      req.db,
      `SELECT id, doc_no, receipt_date, amount_minor, payment_method, custody_status
       FROM receipt_vouchers WHERE customer_id = ? AND status = 'POSTED' ORDER BY receipt_date DESC`,
      id
    );
    const returns = queryAll(
      req.db,
      `SELECT id, doc_no, return_date, total_minor, reason FROM sales_returns WHERE customer_id = ? AND status = 'POSTED' ORDER BY return_date DESC`,
      id
    );

    const today = todayInTimezone();
    const aging = { d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, overdueCount: 0 };
    for (const inv of invoices) {
      if (inv.remaining_minor <= 0) continue;
      const age = Math.max(0, daysBetween(inv.due_date, today));
      if (inv.due_date < today) aging.overdueCount++;
      if (age <= 30) aging.d0_30 += inv.remaining_minor;
      else if (age <= 60) aging.d31_60 += inv.remaining_minor;
      else if (age <= 90) aging.d61_90 += inv.remaining_minor;
      else aging.d90_plus += inv.remaining_minor;
    }

    const repHistory = queryAll(
      req.db,
      `SELECT h.*, fr.name AS from_rep_name, tr.name AS to_rep_name
       FROM customer_rep_history h
       LEFT JOIN sales_reps fr ON fr.id = h.from_rep_id
       JOIN sales_reps tr ON tr.id = h.to_rep_id
       WHERE h.customer_id = ? ORDER BY h.id DESC`,
      id
    );

    return {
      customer: cust,
      ledger,
      invoices,
      collections,
      returns,
      aging,
      repHistory,
      lastTransactionDate: ledger.rows.length > 0 ? ledger.rows[ledger.rows.length - 1].postingDate : null,
    };
  });

  // Customer Price Agreements
  app.get('/api/price-agreements', { preHandler: requireAuth }, async (req) => {
    const cid = (req.query as { customerId?: string }).customerId;
    return queryAll(
      req.db,
      `SELECT cpa.*, c.name AS customer_name, i.name AS item_name, i.code AS item_code
       FROM customer_price_agreements cpa
       JOIN customers c ON c.id = cpa.customer_id
       JOIN items i ON i.id = cpa.item_id
       ${cid ? 'WHERE cpa.customer_id = ?' : ''}
       ORDER BY cpa.id DESC`,
      ...(cid ? [Number(cid)] : [])
    );
  });

  app.post('/api/price-agreements', { preHandler: requirePermission('customers.edit') }, async (req, reply) => {
    const schema = z.object({
      customerId: z.number().int().positive(),
      itemId: z.number().int().positive(),
      bookEditionId: z.number().int().positive().nullable().optional(),
      agreedPrice: z.union([z.number(), z.string()]),
      discountPct: z.union([z.number(), z.string()]).default(0),
      validFrom: z.string(),
      validTo: z.string(),
      annualAgreementRef: z.string().optional(),
    });
    const body = schema.parse(req.body);
    const res = execute(
      req.db,
      `INSERT INTO customer_price_agreements (
        customer_id, item_id, book_edition_id, agreed_price_minor, discount_pct_scaled,
        valid_from, valid_to, annual_agreement_ref, is_active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      body.customerId,
      body.itemId,
      body.bookEditionId ?? null,
      toMinor(body.agreedPrice),
      toScaledPct(body.discountPct),
      body.validFrom,
      body.validTo,
      body.annualAgreementRef ?? null,
      new Date().toISOString()
    );
    return reply.code(201).send({ id: res.lastInsertRowid });
  });

  app.put('/api/price-agreements/:id', { preHandler: requirePermission('customers.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const body = z.object({
      customerId: z.number().int().positive(),
      itemId: z.number().int().positive(),
      agreedPrice: z.union([z.number(), z.string()]),
      discountPct: z.union([z.number(), z.string()]).default(0),
      validFrom: z.string(),
      validTo: z.string(),
      annualAgreementRef: z.string().nullable().optional(),
    }).parse(req.body);
    execute(
      req.db,
      `UPDATE customer_price_agreements
       SET customer_id = ?, item_id = ?, agreed_price_minor = ?, discount_pct_scaled = ?,
           valid_from = ?, valid_to = ?, annual_agreement_ref = ?
       WHERE id = ?`,
      body.customerId,
      body.itemId,
      toMinor(body.agreedPrice),
      toScaledPct(body.discountPct),
      body.validFrom,
      body.validTo,
      body.annualAgreementRef ?? null,
      id
    );
    return { ok: true };
  });

  // ---------------- SUPPLIERS ----------------
  app.get('/api/suppliers', { preHandler: requireAuth }, async (req) => {
    const search = (req.query as { search?: string }).search;
    const cond = search ? `WHERE s.is_active = 1 AND (s.name LIKE ? OR s.code LIKE ? OR s.phone LIKE ?)` : 'WHERE s.is_active = 1';
    const params = search ? [`%${search}%`, `%${search}%`, `%${search}%`] : [];
    return queryAll(
      req.db,
      `SELECT s.*,
              COALESCE((
                SELECT SUM(jl.credit_minor - jl.debit_minor)
                FROM journal_lines jl
                JOIN journal_entries je ON je.id = jl.journal_entry_id
                WHERE jl.party_type = 'SUPPLIER' AND jl.party_id = s.id AND je.status IN ('POSTED', 'REVERSED')
              ), 0) AS current_balance_minor,
              COALESCE((SELECT SUM(pi.total_minor) FROM purchase_invoices pi WHERE pi.supplier_id = s.id AND pi.status = 'POSTED'), 0) AS total_purchases_minor
       FROM suppliers s ${cond} ORDER BY s.id DESC`,
      ...params
    );
  });

  app.post('/api/suppliers', { preHandler: requirePermission('suppliers.create') }, async (req, reply) => {
    const schema = z.object({
      name: z.string().min(2),
      phone: z.string().optional(),
      address: z.string().optional(),
      taxRegNo: z.string().optional(),
      email: z.string().optional(),
      paymentTermsText: z.string().optional(),
      creditPeriodDays: z.number().int().min(0).default(0),
      creditLimit: z.union([z.number(), z.string()]).default(0),
      notes: z.string().optional(),
    });
    const body = schema.parse(req.body);
    const { docNo: code } = allocateDocNo(req.db, req.authUser!.branchId, 'SUPPLIER_CODE');
    const now = new Date().toISOString();
    const res = execute(
      req.db,
      `INSERT INTO suppliers (
        code, name, phone, address, tax_reg_no, email, payment_terms_text,
        credit_period_days, credit_limit_minor, status, notes, is_active, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, 1, ?, ?, ?)`,
      code,
      body.name.trim(),
      body.phone ?? null,
      body.address ?? null,
      body.taxRegNo ?? null,
      body.email ?? null,
      body.paymentTermsText ?? null,
      body.creditPeriodDays,
      toMinor(body.creditLimit),
      body.notes ?? null,
      req.authUser!.id,
      now,
      now
    );
    return reply.code(201).send({ id: res.lastInsertRowid, code });
  });

  app.put('/api/suppliers/:id', { preHandler: requirePermission('suppliers.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const schema = z.object({
      name: z.string().min(2),
      phone: z.string().nullable().optional(),
      address: z.string().nullable().optional(),
      taxRegNo: z.string().nullable().optional(),
      email: z.string().nullable().optional(),
      paymentTermsText: z.string().nullable().optional(),
      creditPeriodDays: z.number().int().min(0).default(0),
      creditLimit: z.union([z.number(), z.string()]).default(0),
      status: z.enum(['ACTIVE', 'SUSPENDED']).default('ACTIVE'),
      notes: z.string().nullable().optional(),
    });
    const body = schema.parse(req.body);
    execute(
      req.db,
      `UPDATE suppliers SET name = ?, phone = ?, address = ?, tax_reg_no = ?, email = ?,
       payment_terms_text = ?, credit_period_days = ?, credit_limit_minor = ?, status = ?, notes = ?, updated_at = ?
       WHERE id = ?`,
      body.name.trim(),
      body.phone ?? null,
      body.address ?? null,
      body.taxRegNo ?? null,
      body.email ?? null,
      body.paymentTermsText ?? null,
      body.creditPeriodDays,
      toMinor(body.creditLimit),
      body.status,
      body.notes ?? null,
      new Date().toISOString(),
      id
    );
    return { ok: true };
  });

  app.get('/api/suppliers/:id/statement', { preHandler: requireAuth }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const q = req.query as { fromDate?: string; toDate?: string };
    const supplier = queryOne(req.db, `SELECT * FROM suppliers WHERE id = ?`, id);
    if (!supplier) return reply.code(404).send({ error: 'المورد غير موجود' });

    const ledger = getPartySubledgerStatement(req.db, 'SUPPLIER', id, q.fromDate, q.toDate);
    const invoices = queryAll<{
      id: number;
      doc_no: string;
      supplier_invoice_no: string | null;
      invoice_date: string;
      due_date: string;
      warehouse_name: string;
      total_minor: number;
      paid_minor: number;
      remaining_minor: number;
      status: string;
    }>(
      req.db,
      `SELECT pi.id, pi.doc_no, pi.supplier_invoice_no, pi.invoice_date, pi.due_date, w.name AS warehouse_name,
              pi.total_minor, pi.paid_minor, pi.remaining_minor, pi.status
       FROM purchase_invoices pi
       JOIN warehouses w ON w.id = pi.warehouse_id
       WHERE pi.supplier_id = ?
       ORDER BY pi.invoice_date DESC, pi.id DESC`,
      id
    );
    const returns = queryAll(
      req.db,
      `SELECT pr.*, w.name AS warehouse_name FROM purchase_returns pr JOIN warehouses w ON w.id = pr.warehouse_id WHERE pr.supplier_id = ? ORDER BY pr.id DESC`,
      id
    );
    const payments = queryAll(
      req.db,
      `SELECT pv.*, t.name AS treasury_name FROM payment_vouchers pv JOIN treasuries t ON t.id = pv.treasury_id
       WHERE pv.payee_type = 'SUPPLIER' AND pv.payee_id = ? ORDER BY pv.id DESC`,
      id
    );
    const today = todayInTimezone();
    const aging = { d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
    for (const inv of invoices) {
      if (inv.status !== 'POSTED' || inv.remaining_minor <= 0) continue;
      const age = Math.max(0, daysBetween(inv.due_date, today));
      if (age <= 30) aging.d0_30 += inv.remaining_minor;
      else if (age <= 60) aging.d31_60 += inv.remaining_minor;
      else if (age <= 90) aging.d61_90 += inv.remaining_minor;
      else aging.d90_plus += inv.remaining_minor;
    }

    return { supplier, ledger, invoices, returns, payments, aging };
  });
}
