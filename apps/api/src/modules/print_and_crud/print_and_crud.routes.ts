import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  addDays,
  amountToArabicWords,
  calcLineAmountMinor,
  calcPercentOfMinor,
  d,
  Decimal,
  QTY_SCALE,
  toMinor,
  toScaledPct,
  toScaledQty,
  todayInTimezone,
} from '@print-master/shared';
import { writeAuditLog } from '../../core/audit.js';
import { canViewCost, requireAuth, requirePermission } from '../../core/security.js';
import { allocateDocNo } from '../../core/sequences.js';
import { execute, queryAll, queryOne, withTransaction } from '../../db/connection.js';
import { toBaseQtyScaled } from '../../engines/inventory.engine.js';
import { executeControlledCancellation } from '../../engines/reversal.engine.js';
import { createJournalEntry, getSystemAccountId } from '../../engines/accounting.engine.js';
import { postStockMovement } from '../../engines/inventory.engine.js';
import { evaluateCommissionForPostedSalesInvoice } from '../../engines/commissions.engine.js';

function safeDeleteOrArchive(
  db: Parameters<typeof queryOne>[0],
  table: string,
  id: number,
  userId: number,
  entityType: string
): { mode: 'DELETED' | 'ARCHIVED' } {
  try {
    execute(db, `DELETE FROM ${table} WHERE id = ?`, id);
    writeAuditLog(db, { userId, action: `DELETE_${entityType}`, entityType, entityId: id, severity: 'WARNING' });
    return { mode: 'DELETED' };
  } catch {
    // Foreign key exists (historical transactions reference this record) -> safely archive!
    execute(db, `UPDATE ${table} SET is_active = 0 WHERE id = ?`, id);
    writeAuditLog(db, { userId, action: `ARCHIVE_${entityType}`, entityType, entityId: id, reason: 'Referenced by posted history', severity: 'WARNING' });
    return { mode: 'ARCHIVED' };
  }
}

export async function printAndCrudRoutes(app: FastifyInstance): Promise<void> {
  // ---------------- MASTER DATA SAFE DELETE & EXTRA PUT ----------------
  app.delete('/api/customers/:id', { preHandler: requirePermission('customers.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    return safeDeleteOrArchive(req.db, 'customers', id, req.authUser!.id, 'CUSTOMER');
  });

  app.delete('/api/suppliers/:id', { preHandler: requirePermission('suppliers.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    return safeDeleteOrArchive(req.db, 'suppliers', id, req.authUser!.id, 'SUPPLIER');
  });

  app.delete('/api/sales-reps/:id', { preHandler: requirePermission('sales_reps.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    return safeDeleteOrArchive(req.db, 'sales_reps', id, req.authUser!.id, 'SALES_REP');
  });

  app.delete('/api/regions/:id', { preHandler: requirePermission('regions.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    return safeDeleteOrArchive(req.db, 'regions', id, req.authUser!.id, 'REGION');
  });

  app.delete('/api/price-agreements/:id', { preHandler: requirePermission('customers.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    execute(req.db, `DELETE FROM customer_price_agreements WHERE id = ?`, id);
    return { mode: 'DELETED' };
  });

  app.delete('/api/items/:id', { preHandler: requirePermission('warehouses.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    return safeDeleteOrArchive(req.db, 'items', id, req.authUser!.id, 'ITEM');
  });

  app.put('/api/books/:id', { preHandler: requirePermission('books.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const body = z.object({
      title: z.string().min(2),
      subject: z.string().nullable().optional(),
      educationalStage: z.string().nullable().optional(),
      grade: z.string().nullable().optional(),
      semester: z.string().nullable().optional(),
    }).parse(req.body);
    execute(
      req.db,
      `UPDATE books SET title = ?, subject = ?, educational_stage = ?, grade = ?, semester = ? WHERE id = ?`,
      body.title, body.subject ?? null, body.educationalStage ?? null, body.grade ?? null, body.semester ?? null, id
    );
    return { ok: true };
  });

  app.delete('/api/books/:id', { preHandler: requirePermission('books.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    return safeDeleteOrArchive(req.db, 'books', id, req.authUser!.id, 'BOOK');
  });

  app.put('/api/warehouses/:id', { preHandler: requirePermission('warehouses.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const body = z.object({ name: z.string().min(2), allowNegativeStock: z.boolean().optional() }).parse(req.body);
    execute(
      req.db,
      `UPDATE warehouses SET name = ?, allow_negative_stock = COALESCE(?, allow_negative_stock) WHERE id = ?`,
      body.name, body.allowNegativeStock === undefined ? null : body.allowNegativeStock ? 1 : 0, id
    );
    return { ok: true };
  });

  app.delete('/api/warehouses/:id', { preHandler: requirePermission('warehouses.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    return safeDeleteOrArchive(req.db, 'warehouses', id, req.authUser!.id, 'WAREHOUSE');
  });

  app.put('/api/treasuries/:id', { preHandler: requirePermission('treasuries.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const body = z.object({
      name: z.string().min(2),
      bankName: z.string().nullable().optional(),
      accountNumber: z.string().nullable().optional(),
      iban: z.string().nullable().optional(),
    }).parse(req.body);
    execute(
      req.db,
      `UPDATE treasuries SET name = ?, bank_name = ?, account_number = ?, iban = ? WHERE id = ?`,
      body.name, body.bankName ?? null, body.accountNumber ?? null, body.iban ?? null, id
    );
    return { ok: true };
  });

  app.delete('/api/treasuries/:id', { preHandler: requirePermission('treasuries.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    return safeDeleteOrArchive(req.db, 'treasuries', id, req.authUser!.id, 'TREASURY');
  });

  app.put('/api/accounts/:id', { preHandler: requirePermission('accounting.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const body = z.object({ nameAr: z.string().min(2), nameEn: z.string().optional(), allowManualEntry: z.boolean().optional() }).parse(req.body);
    execute(
      req.db,
      `UPDATE accounts SET name_ar = ?, name_en = COALESCE(?, name_en), allow_manual_entry = COALESCE(?, allow_manual_entry) WHERE id = ?`,
      body.nameAr, body.nameEn ?? null, body.allowManualEntry === undefined ? null : body.allowManualEntry ? 1 : 0, id
    );
    return { ok: true };
  });

  app.delete('/api/accounts/:id', { preHandler: requirePermission('accounting.edit') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const acc = queryOne<{ is_system: number }>(req.db, `SELECT is_system FROM accounts WHERE id = ?`, id);
    if (acc?.is_system === 1) return reply.code(400).send({ error: 'لا يمكن حذف حسابات النظام الأساسية' });
    return safeDeleteOrArchive(req.db, 'accounts', id, req.authUser!.id, 'ACCOUNT');
  });

  app.put('/api/machines/:id', { preHandler: requirePermission('production.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const body = z.object({ name: z.string().min(2), hourlyRate: z.union([z.number(), z.string()]), nextPmDueDate: z.string().nullable().optional(), status: z.string().optional() }).parse(req.body);
    execute(
      req.db,
      `UPDATE machines SET name = ?, hourly_rate_minor = ?, next_pm_due_date = ?, status = COALESCE(?, status) WHERE id = ?`,
      body.name, toMinor(body.hourlyRate), body.nextPmDueDate ?? null, body.status ?? null, id
    );
    return { ok: true };
  });

  app.delete('/api/machines/:id', { preHandler: requirePermission('production.edit') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    try {
      execute(req.db, `DELETE FROM machines WHERE id = ?`, id);
      return { mode: 'DELETED' };
    } catch {
      execute(req.db, `UPDATE machines SET status = 'RETIRED' WHERE id = ?`, id);
      return { mode: 'ARCHIVED' };
    }
    void reply;
  });

  app.delete('/api/tax-rules/:id', { preHandler: requirePermission('taxes.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    return safeDeleteOrArchive(req.db, 'tax_rules', id, req.authUser!.id, 'TAX_RULE');
  });

  app.delete('/api/commission-plans/:id', { preHandler: requirePermission('commissions.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    return safeDeleteOrArchive(req.db, 'commission_plans', id, req.authUser!.id, 'COMMISSION_PLAN');
  });

  app.delete('/api/users/:id', { preHandler: requirePermission('system.manage_users') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (id === req.authUser!.id) return reply.code(400).send({ error: 'لا يمكنك حذف حسابك الحالي' });
    return safeDeleteOrArchive(req.db, 'users', id, req.authUser!.id, 'USER');
  });

  app.delete('/api/journal-entries/:id', { preHandler: requirePermission('accounting.delete_draft') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const je = queryOne<{ status: string }>(req.db, `SELECT status FROM journal_entries WHERE id = ?`, id);
    if (!je) return reply.code(404).send({ error: 'القيد غير موجود' });
    if (je.status !== 'DRAFT') return reply.code(403).send({ error: 'لا يُسمح بحذف القيد المرحل؛ استخدم العكس المحاسبي' });
    execute(req.db, `DELETE FROM journal_entries WHERE id = ?`, id);
    return { mode: 'DELETED' };
  });

  app.put('/api/production-orders/:id', { preHandler: requirePermission('production.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const body = z.object({
      qtyOrdered: z.union([z.number(), z.string()]),
      targetDeliveryDate: z.string(),
      estimatedCost: z.union([z.number(), z.string()]),
      notes: z.string().nullable().optional(),
    }).parse(req.body);
    execute(
      req.db,
      `UPDATE production_orders SET qty_ordered_scaled = ?, target_delivery_date = ?, estimated_cost_minor = ?, notes = ? WHERE id = ?`,
      toScaledQty(body.qtyOrdered), body.targetDeliveryDate, toMinor(body.estimatedCost), body.notes ?? null, id
    );
    return { ok: true };
  });

  app.delete('/api/production-orders/:id', { preHandler: requirePermission('production.delete_draft') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const hasIssues = queryOne<{ cnt: number }>(req.db, `SELECT COUNT(*) AS cnt FROM production_material_issues WHERE production_order_id = ?`, id);
    const hasOutputs = queryOne<{ cnt: number }>(req.db, `SELECT COUNT(*) AS cnt FROM production_outputs WHERE production_order_id = ?`, id);
    if ((hasIssues?.cnt ?? 0) > 0 || (hasOutputs?.cnt ?? 0) > 0) {
      execute(req.db, `UPDATE production_orders SET status = 'CANCELLED' WHERE id = ?`, id);
      return { mode: 'ARCHIVED' };
    }
    execute(req.db, `DELETE FROM production_orders WHERE id = ?`, id);
    return { mode: 'DELETED' };
    void reply;
  });

  // ---------------- DRAFT EDITING & CONTROLLED POSTED AMENDMENT ----------------
  app.put('/api/sales-invoices/:id', { preHandler: requirePermission('sales.edit') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const existing = queryOne<{
      id: number;
      status: string;
      customer_id: number;
      sales_rep_id: number | null;
      warehouse_id: number;
      payment_mode: string;
      invoice_date: string;
      due_date: string;
      invoice_discount_type: string;
      invoice_discount_minor: number;
      shipping_cost_minor: number;
      notes: string | null;
    }>(req.db, `SELECT * FROM sales_invoices WHERE id = ?`, id);
    if (!existing) return reply.code(404).send({ error: 'الفاتورة غير موجودة' });
    if (existing.status !== 'DRAFT') {
      return reply.code(400).send({ error: 'لتعديل فاتورة مرحلة استخدم آلية التعديل الموثق (عكس وإعادة إصدار)' });
    }
    const body = z.object({
      customerId: z.number().int().positive().optional(),
      salesRepId: z.number().int().positive().nullable().optional(),
      warehouseId: z.number().int().positive().optional(),
      invoiceDate: z.string().optional(),
      dueDate: z.string().optional(),
      paymentMode: z.enum(['CREDIT', 'CASH', 'PARTIAL']).optional(),
      paidAmount: z.union([z.number(), z.string()]).optional(),
      invoiceDiscountType: z.enum(['PERCENT', 'FIXED', 'TRADE', 'ADDITIONAL']).optional(),
      invoiceDiscountValue: z.union([z.number(), z.string()]).optional(),
      shippingCost: z.union([z.number(), z.string()]).optional(),
      notes: z.string().nullable().optional(),
      lines: z.array(z.object({
        itemId: z.number().int().positive(),
        uomId: z.number().int().positive(),
        qty: z.union([z.number(), z.string()]),
        unitPrice: z.union([z.number(), z.string()]),
        discountValue: z.union([z.number(), z.string()]).default(0),
        taxRuleId: z.number().int().positive().nullable().optional(),
      })).optional(),
    }).parse(req.body);

    withTransaction(req.db, () => {
      const now = new Date().toISOString();
      if (!body.lines || body.lines.length === 0) {
        execute(
          req.db,
          `UPDATE sales_invoices
           SET customer_id = COALESCE(?, customer_id),
               warehouse_id = COALESCE(?, warehouse_id),
               notes = COALESCE(?, notes),
               due_date = COALESCE(?, due_date),
               updated_at = ?
           WHERE id = ?`,
          body.customerId ?? null,
          body.warehouseId ?? null,
          body.notes ?? null,
          body.dueDate ?? null,
          now,
          id
        );
        return;
      }

      let subtotal = 0;
      let lineDiscSum = 0;
      let taxTotal = 0;
      const computed = body.lines.map((l) => {
        const qtyScaled = toScaledQty(l.qty);
        const qtyBaseScaled = toBaseQtyScaled(req.db, l.itemId, l.uomId, qtyScaled);
        const priceMinor = toMinor(l.unitPrice);
        const gross = calcLineAmountMinor(qtyScaled, priceMinor);
        const disc = toMinor(l.discountValue);
        const net = Math.max(0, gross - disc);
        let tax = 0;
        if (l.taxRuleId) {
          const tr = queryOne<{ rate_pct_scaled: number; is_exempt: number }>(req.db, `SELECT rate_pct_scaled, is_exempt FROM tax_rules WHERE id = ?`, l.taxRuleId);
          if (tr && tr.is_exempt !== 1) tax = calcPercentOfMinor(net, tr.rate_pct_scaled);
        }
        subtotal += gross;
        lineDiscSum += disc;
        taxTotal += tax;
        return { ...l, qtyScaled, qtyBaseScaled, priceMinor, disc, tax, lineTotal: net + tax };
      });

      const discType = body.invoiceDiscountType ?? (existing.invoice_discount_type as 'FIXED' | 'PERCENT');
      const discVal = body.invoiceDiscountValue !== undefined ? body.invoiceDiscountValue : existing.invoice_discount_minor / 10000;
      const invDiscMinor =
        discType === 'PERCENT'
          ? calcPercentOfMinor(Math.max(0, subtotal - lineDiscSum), toScaledPct(discVal))
          : toMinor(discVal);
      const shippingMinor = body.shippingCost !== undefined ? toMinor(body.shippingCost) : existing.shipping_cost_minor;
      const taxableBase = Math.max(0, subtotal - lineDiscSum - invDiscMinor);
      const totalMinor = taxableBase + taxTotal + shippingMinor;
      const payMode = body.paymentMode ?? existing.payment_mode;
      let paidMinor = 0;
      if (payMode === 'CASH') paidMinor = totalMinor;
      else if (payMode === 'PARTIAL') paidMinor = Math.min(totalMinor, toMinor(body.paidAmount ?? 0));
      const remainingMinor = Math.max(0, totalMinor - paidMinor);

      execute(
        req.db,
        `UPDATE sales_invoices
         SET customer_id = ?, sales_rep_id = ?, warehouse_id = ?, invoice_date = ?, due_date = ?,
             payment_mode = ?, shipping_cost_minor = ?, subtotal_minor = ?, line_discount_minor = ?,
             invoice_discount_type = ?, invoice_discount_value_scaled = ?, invoice_discount_minor = ?,
             taxable_base_minor = ?, tax_minor = ?, total_minor = ?, paid_minor = ?, remaining_minor = ?,
             notes = ?, updated_at = ?
         WHERE id = ?`,
        body.customerId ?? existing.customer_id,
        body.salesRepId !== undefined ? body.salesRepId : existing.sales_rep_id,
        body.warehouseId ?? existing.warehouse_id,
        body.invoiceDate ?? existing.invoice_date,
        body.dueDate ?? existing.due_date,
        payMode,
        shippingMinor,
        subtotal,
        lineDiscSum,
        discType,
        discType === 'PERCENT' ? toScaledPct(discVal) : toMinor(discVal),
        invDiscMinor,
        taxableBase,
        taxTotal,
        totalMinor,
        paidMinor,
        remainingMinor,
        body.notes !== undefined ? body.notes : existing.notes,
        now,
        id
      );

      execute(req.db, `DELETE FROM sales_invoice_lines WHERE sales_invoice_id = ?`, id);
      for (const cl of computed) {
        execute(
          req.db,
          `INSERT INTO sales_invoice_lines (
            sales_invoice_id, item_id, uom_id, qty_scaled, qty_base_scaled,
            unit_price_minor, discount_type, discount_value_scaled, discount_minor,
            tax_rule_id, tax_minor, line_total_minor
          ) VALUES (?, ?, ?, ?, ?, ?, 'FIXED', ?, ?, ?, ?, ?)`,
          id, cl.itemId, cl.uomId, cl.qtyScaled, cl.qtyBaseScaled,
          cl.priceMinor, cl.disc, cl.disc, cl.taxRuleId ?? null, cl.tax, cl.lineTotal
        );
      }
    });
    return { ok: true };
  });

  app.put('/api/purchase-invoices/:id', { preHandler: requirePermission('purchases.create') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const existing = queryOne<{
      id: number;
      status: string;
      supplier_id: number;
      supplier_invoice_no: string | null;
      warehouse_id: number;
      invoice_date: string;
      due_date: string;
      payment_mode: string;
      treasury_id: number | null;
      notes: string | null;
    }>(req.db, `SELECT * FROM purchase_invoices WHERE id = ?`, id);
    if (!existing) return reply.code(404).send({ error: 'فاتورة المشتريات غير موجودة' });
    if (existing.status !== 'DRAFT') {
      return reply.code(400).send({ error: 'لتعديل فاتورة مشتريات مرحلة استخدم التعديل الموثق (عكس وإعادة إصدار)' });
    }
    const body = z.object({
      supplierId: z.number().int().positive().optional(),
      supplierInvoiceNo: z.string().nullable().optional(),
      warehouseId: z.number().int().positive().optional(),
      invoiceDate: z.string().optional(),
      dueDate: z.string().optional(),
      paymentMode: z.enum(['CREDIT', 'CASH', 'PARTIAL']).optional(),
      treasuryId: z.number().int().positive().nullable().optional(),
      paidAmount: z.union([z.number(), z.string()]).optional(),
      notes: z.string().nullable().optional(),
      lines: z.array(z.object({
        itemId: z.number().int().positive(),
        uomId: z.number().int().positive(),
        qty: z.union([z.number(), z.string()]),
        unitPrice: z.union([z.number(), z.string()]),
        discount: z.union([z.number(), z.string()]).default(0),
        taxRuleId: z.number().int().positive().nullable().optional(),
      })).optional(),
    }).parse(req.body);

    withTransaction(req.db, () => {
      const now = new Date().toISOString();
      if (!body.lines || body.lines.length === 0) {
        execute(
          req.db,
          `UPDATE purchase_invoices
           SET supplier_id = COALESCE(?, supplier_id),
               supplier_invoice_no = COALESCE(?, supplier_invoice_no),
               warehouse_id = COALESCE(?, warehouse_id),
               notes = COALESCE(?, notes),
               updated_at = ?
           WHERE id = ?`,
          body.supplierId ?? null,
          body.supplierInvoiceNo ?? null,
          body.warehouseId ?? null,
          body.notes ?? null,
          now,
          id
        );
        return;
      }

      let subtotal = 0;
      let discTotal = 0;
      let taxTotal = 0;
      const computed = body.lines.map((l) => {
        const qtyScaled = toScaledQty(l.qty);
        const qtyBaseScaled = toBaseQtyScaled(req.db, l.itemId, l.uomId, qtyScaled);
        const priceMinor = toMinor(l.unitPrice);
        const gross = calcLineAmountMinor(qtyScaled, priceMinor);
        const disc = toMinor(l.discount);
        const net = Math.max(0, gross - disc);
        let tax = 0;
        if (l.taxRuleId) {
          const tr = queryOne<{ rate_pct_scaled: number; is_exempt: number }>(req.db, `SELECT rate_pct_scaled, is_exempt FROM tax_rules WHERE id = ?`, l.taxRuleId);
          if (tr && tr.is_exempt !== 1) tax = calcPercentOfMinor(net, tr.rate_pct_scaled);
        }
        subtotal += gross;
        discTotal += disc;
        taxTotal += tax;
        return { ...l, qtyScaled, qtyBaseScaled, priceMinor, disc, tax, lineTotal: net + tax };
      });

      const taxableBase = Math.max(0, subtotal - discTotal);
      const totalMinor = taxableBase + taxTotal;
      const payMode = body.paymentMode ?? existing.payment_mode;
      let paidMinor = 0;
      if (payMode === 'CASH') paidMinor = totalMinor;
      else if (payMode === 'PARTIAL') paidMinor = Math.min(totalMinor, toMinor(body.paidAmount ?? 0));
      const remainingMinor = Math.max(0, totalMinor - paidMinor);

      execute(
        req.db,
        `UPDATE purchase_invoices
         SET supplier_id = ?, supplier_invoice_no = ?, warehouse_id = ?, invoice_date = ?, due_date = ?,
             payment_mode = ?, treasury_id = ?, subtotal_minor = ?, discount_minor = ?,
             taxable_base_minor = ?, tax_minor = ?, total_minor = ?, paid_minor = ?, remaining_minor = ?,
             notes = ?, updated_at = ?
         WHERE id = ?`,
        body.supplierId ?? existing.supplier_id,
        body.supplierInvoiceNo !== undefined ? (body.supplierInvoiceNo?.trim() || null) : existing.supplier_invoice_no,
        body.warehouseId ?? existing.warehouse_id,
        body.invoiceDate ?? existing.invoice_date,
        body.dueDate ?? existing.due_date,
        payMode,
        body.treasuryId !== undefined ? body.treasuryId : existing.treasury_id,
        subtotal,
        discTotal,
        taxableBase,
        taxTotal,
        totalMinor,
        paidMinor,
        remainingMinor,
        body.notes !== undefined ? body.notes : existing.notes,
        now,
        id
      );

      execute(req.db, `DELETE FROM purchase_invoice_lines WHERE purchase_invoice_id = ?`, id);
      for (const cl of computed) {
        execute(
          req.db,
          `INSERT INTO purchase_invoice_lines (
            purchase_invoice_id, item_id, uom_id, qty_scaled, qty_base_scaled,
            unit_price_minor, discount_minor, tax_rule_id, tax_minor, line_total_minor
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, cl.itemId, cl.uomId, cl.qtyScaled, cl.qtyBaseScaled,
          cl.priceMinor, cl.disc, cl.taxRuleId ?? null, cl.tax, cl.lineTotal
        );
      }
    });
    return { ok: true };
  });

  app.post('/api/documents/amend-purchase-invoice', { preHandler: requirePermission('documents.amend_posted') }, async (req, reply) => {
    const body = z.object({
      originalInvoiceId: z.number().int().positive(),
      reason: z.string().min(3),
      confirmStep1: z.boolean(),
      confirmStep2: z.boolean(),
      managerPassword: z.string().optional(),
      supplierId: z.number().int().positive(),
      supplierInvoiceNo: z.string().nullable().optional(),
      warehouseId: z.number().int().positive(),
      invoiceDate: z.string().optional(),
      notes: z.string().optional(),
      lines: z.array(z.object({
        itemId: z.number().int().positive(),
        uomId: z.number().int().positive(),
        qty: z.union([z.number(), z.string()]),
        unitPrice: z.union([z.number(), z.string()]),
        discount: z.union([z.number(), z.string()]).default(0),
        taxRuleId: z.number().int().positive().nullable().optional(),
      })).min(1),
    }).parse(req.body);

    try {
      const result = withTransaction(req.db, () => {
        const orig = queryOne<{ version_no: number; branch_id: number }>(
          req.db,
          `SELECT version_no, branch_id FROM purchase_invoices WHERE id = ?`,
          body.originalInvoiceId
        );
        if (!orig) throw new Error('فاتورة المشتريات الأصلية غير موجودة');

        executeControlledCancellation(req.db, {
          docType: 'PURCHASE_INVOICE',
          docId: body.originalInvoiceId,
          reason: body.reason,
          confirmStep1: body.confirmStep1,
          confirmStep2: body.confirmStep2,
          managerPassword: body.managerPassword,
          userId: req.authUser!.id,
          markAmended: true,
        });

        const invDate = body.invoiceDate ?? todayInTimezone();
        const dueDate = addDays(invDate, 30);
        const { docNo } = allocateDocNo(req.db, orig.branch_id, 'PURCHASE_INVOICE', invDate);
        const now = new Date().toISOString();

        let subtotal = 0;
        let discTotal = 0;
        let taxTotal = 0;
        const computed = body.lines.map((l) => {
          const qtyScaled = toScaledQty(l.qty);
          const qtyBaseScaled = toBaseQtyScaled(req.db, l.itemId, l.uomId, qtyScaled);
          const priceMinor = toMinor(l.unitPrice);
          const gross = calcLineAmountMinor(qtyScaled, priceMinor);
          const disc = toMinor(l.discount);
          const net = Math.max(0, gross - disc);
          let tax = 0;
          if (l.taxRuleId) {
            const tr = queryOne<{ rate_pct_scaled: number; is_exempt: number }>(req.db, `SELECT rate_pct_scaled, is_exempt FROM tax_rules WHERE id = ?`, l.taxRuleId);
            if (tr && tr.is_exempt !== 1) tax = calcPercentOfMinor(net, tr.rate_pct_scaled);
          }
          subtotal += gross;
          discTotal += disc;
          taxTotal += tax;
          return { ...l, qtyScaled, qtyBaseScaled, priceMinor, disc, net, tax, lineTotal: net + tax };
        });

        const taxableBase = Math.max(0, subtotal - discTotal);
        const totalMinor = taxableBase + taxTotal;

        const invRes = execute(
          req.db,
          `INSERT INTO purchase_invoices (
            doc_no, branch_id, supplier_id, supplier_invoice_no, warehouse_id, invoice_date, due_date,
            payment_mode, subtotal_minor, discount_minor, taxable_base_minor, tax_minor, total_minor,
            paid_minor, remaining_minor, status, version_no, parent_invoice_id, notes,
            created_by, approved_by, approved_at, posted_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'CREDIT', ?, ?, ?, ?, ?, 0, ?, 'POSTED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          docNo, orig.branch_id, body.supplierId, body.supplierInvoiceNo?.trim() || null, body.warehouseId,
          invDate, dueDate, subtotal, discTotal, taxableBase, taxTotal, totalMinor, totalMinor,
          orig.version_no + 1, body.originalInvoiceId, body.notes ?? `نسخة معدّلة: ${body.reason}`,
          req.authUser!.id, req.authUser!.id, now, now, now, now
        );
        const newId = invRes.lastInsertRowid;

        for (const cl of computed) {
          execute(
            req.db,
            `INSERT INTO purchase_invoice_lines (
              purchase_invoice_id, item_id, uom_id, qty_scaled, qty_base_scaled,
              unit_price_minor, discount_minor, tax_rule_id, tax_minor, line_total_minor
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            newId, cl.itemId, cl.uomId, cl.qtyScaled, cl.qtyBaseScaled,
            cl.priceMinor, cl.disc, cl.taxRuleId ?? null, cl.tax, cl.lineTotal
          );
        }

        const stockMov = postStockMovement(req.db, {
          branchId: orig.branch_id,
          docType: 'RECEIPT',
          docDate: invDate,
          toWarehouseId: body.warehouseId,
          refDocType: 'PURCHASE_INVOICE',
          refDocId: newId,
          notes: `استلام مشتريات معدلة ${docNo}`,
          userId: req.authUser!.id,
          lines: computed.map((c) => {
            const baseUnitCost = d(c.net)
              .div(d(c.qtyBaseScaled).div(QTY_SCALE))
              .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
              .toNumber();
            execute(req.db, `UPDATE items SET last_purchase_price_minor = ? WHERE id = ?`, baseUnitCost, c.itemId);
            return {
              itemId: c.itemId,
              uomId: c.uomId,
              qtyUomScaled: c.qtyScaled,
              unitCostMinor: baseUnitCost,
            };
          }),
        });

        const whRow = queryOne<{ inventory_account_id: number }>(req.db, `SELECT inventory_account_id FROM warehouses WHERE id = ?`, body.warehouseId)!;
        const apAcc = getSystemAccountId(req.db, 'AP_CONTROL');
        const vatInAcc = getSystemAccountId(req.db, 'VAT_INPUT');
        const roundAcc = getSystemAccountId(req.db, 'ROUNDING_VARIANCE');

        const jeLines: Array<{ accountId: number; partyType?: 'SUPPLIER'; partyId?: number; debitMinor?: number; creditMinor?: number; description?: string }> = [
          { accountId: whRow.inventory_account_id, debitMinor: stockMov.totalValueMinor, description: `مشتريات معدلة ${docNo}` },
          { accountId: apAcc, partyType: 'SUPPLIER', partyId: body.supplierId, creditMinor: totalMinor, description: `استحقاق مورد معدل ${docNo}` },
        ];
        if (taxTotal > 0) jeLines.push({ accountId: vatInAcc, debitMinor: taxTotal });
        const diff = taxableBase - stockMov.totalValueMinor;
        if (diff > 0) jeLines.push({ accountId: roundAcc, debitMinor: diff });
        else if (diff < 0) jeLines.push({ accountId: roundAcc, creditMinor: -diff });

        const je = createJournalEntry(req.db, {
          branchId: orig.branch_id,
          entryDate: invDate,
          entryType: 'AUTO',
          sourceDocType: 'PURCHASE_INVOICE',
          sourceDocId: newId,
          description: `فاتورة مشتريات معدّلة ${docNo}`,
          createdBy: req.authUser!.id,
          lines: jeLines,
        });

        execute(req.db, `UPDATE purchase_invoices SET journal_entry_id = ?, stock_transaction_id = ? WHERE id = ?`, je.id, stockMov.stockTransactionId, newId);
        return { newInvoiceId: newId, newDocNo: docNo, totalMinor };
      });
      return result;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'تعذر تعديل فاتورة المشتريات' });
    }
  });

  app.post('/api/documents/amend-sales-invoice', { preHandler: requirePermission('documents.amend_posted') }, async (req, reply) => {
    const schema = z.object({
      originalInvoiceId: z.number().int().positive(),
      reason: z.string().min(3),
      confirmStep1: z.boolean(),
      confirmStep2: z.boolean(),
      managerPassword: z.string().optional(),
      customerId: z.number().int().positive(),
      salesRepId: z.number().int().positive().nullable().optional(),
      warehouseId: z.number().int().positive(),
      invoiceDate: z.string().optional(),
      invoiceDiscountType: z.enum(['PERCENT', 'FIXED', 'TRADE', 'ADDITIONAL']).default('FIXED'),
      invoiceDiscountValue: z.union([z.number(), z.string()]).default(0),
      notes: z.string().optional(),
      lines: z.array(z.object({
        itemId: z.number().int().positive(),
        uomId: z.number().int().positive(),
        qty: z.union([z.number(), z.string()]),
        unitPrice: z.union([z.number(), z.string()]),
        discountValue: z.union([z.number(), z.string()]).default(0),
        taxRuleId: z.number().int().positive().nullable().optional(),
      })).min(1),
    });
    const body = schema.parse(req.body);
    try {
      const result = withTransaction(req.db, () => {
        const orig = queryOne<{ version_no: number; branch_id: number; payment_mode: string; delivery_method: string; delivery_mode: string }>(
          req.db,
          `SELECT version_no, branch_id, payment_mode, delivery_method, delivery_mode FROM sales_invoices WHERE id = ?`,
          body.originalInvoiceId
        );
        if (!orig) throw new Error('الفاتورة الأصلية غير موجودة');

        executeControlledCancellation(req.db, {
          docType: 'SALES_INVOICE',
          docId: body.originalInvoiceId,
          reason: body.reason,
          confirmStep1: body.confirmStep1,
          confirmStep2: body.confirmStep2,
          managerPassword: body.managerPassword,
          userId: req.authUser!.id,
          markAmended: true,
        });

        // Create & post new amended invoice version atomically
        const invDate = body.invoiceDate ?? todayInTimezone();
        const dueDate = addDays(invDate, 30);
        const { docNo } = allocateDocNo(req.db, orig.branch_id, 'SALES_INVOICE', invDate);
        const now = new Date().toISOString();

        let subtotal = 0;
        let lineDiscSum = 0;
        let taxTotal = 0;
        const computed = body.lines.map((l) => {
          const qtyScaled = toScaledQty(l.qty);
          const qtyBaseScaled = toBaseQtyScaled(req.db, l.itemId, l.uomId, qtyScaled);
          const priceMinor = toMinor(l.unitPrice);
          const gross = calcLineAmountMinor(qtyScaled, priceMinor);
          const disc = toMinor(l.discountValue);
          const net = Math.max(0, gross - disc);
          let tax = 0;
          if (l.taxRuleId) {
            const tr = queryOne<{ rate_pct_scaled: number; is_exempt: number }>(req.db, `SELECT rate_pct_scaled, is_exempt FROM tax_rules WHERE id = ?`, l.taxRuleId);
            if (tr && tr.is_exempt !== 1) tax = calcPercentOfMinor(net, tr.rate_pct_scaled);
          }
          subtotal += gross;
          lineDiscSum += disc;
          taxTotal += tax;
          return { ...l, qtyScaled, qtyBaseScaled, priceMinor, disc, net, tax, lineTotal: net + tax };
        });

        const invDiscMinor =
          body.invoiceDiscountType === 'PERCENT'
            ? calcPercentOfMinor(Math.max(0, subtotal - lineDiscSum), toScaledPct(body.invoiceDiscountValue))
            : toMinor(body.invoiceDiscountValue);
        const taxableBase = Math.max(0, subtotal - lineDiscSum - invDiscMinor);
        const totalMinor = taxableBase + taxTotal;

        const invRes = execute(
          req.db,
          `INSERT INTO sales_invoices (
            doc_no, branch_id, customer_id, sales_rep_id, warehouse_id, invoice_date, due_date,
            payment_mode, delivery_method, delivery_mode, subtotal_minor, line_discount_minor,
            invoice_discount_type, invoice_discount_value_scaled, invoice_discount_minor,
            taxable_base_minor, tax_minor, total_minor, paid_minor, remaining_minor,
            status, version_no, parent_invoice_id, notes, created_by, approved_by, approved_at, posted_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'CREDIT', ?, 'IMMEDIATE', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'POSTED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          docNo, orig.branch_id, body.customerId, body.salesRepId ?? null, body.warehouseId, invDate, dueDate,
          orig.delivery_method, subtotal, lineDiscSum, body.invoiceDiscountType, toMinor(body.invoiceDiscountValue), invDiscMinor,
          taxableBase, taxTotal, totalMinor, totalMinor, orig.version_no + 1, body.originalInvoiceId,
          body.notes ?? `نسخة معدّلة: ${body.reason}`, req.authUser!.id, req.authUser!.id, now, now, now, now
        );
        const newId = invRes.lastInsertRowid;

        for (const cl of computed) {
          execute(
            req.db,
            `INSERT INTO sales_invoice_lines (
              sales_invoice_id, item_id, uom_id, qty_scaled, qty_base_scaled, delivered_qty_scaled,
              unit_price_minor, discount_type, discount_value_scaled, discount_minor, tax_rule_id, tax_minor, line_total_minor
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'FIXED', ?, ?, ?, ?, ?)`,
            newId, cl.itemId, cl.uomId, cl.qtyScaled, cl.qtyBaseScaled, cl.qtyScaled,
            cl.priceMinor, cl.disc, cl.disc, cl.taxRuleId ?? null, cl.tax, cl.lineTotal
          );
        }

        const mov = postStockMovement(req.db, {
          branchId: orig.branch_id,
          docType: 'ISSUE',
          docDate: invDate,
          fromWarehouseId: body.warehouseId,
          refDocType: 'SALES_INVOICE',
          refDocId: newId,
          notes: `صرف نسخة معدلة ${docNo}`,
          userId: req.authUser!.id,
          lines: computed.map((c) => ({ itemId: c.itemId, uomId: c.uomId, qtyUomScaled: c.qtyScaled })),
        });

        const arAcc = getSystemAccountId(req.db, 'AR_CONTROL');
        const revAcc = getSystemAccountId(req.db, 'SALES_REV');
        const vatAcc = getSystemAccountId(req.db, 'VAT_OUTPUT');
        const discAcc = getSystemAccountId(req.db, 'SALES_DISCOUNT');
        const cogsAcc = getSystemAccountId(req.db, 'COGS');
        const whRow = queryOne<{ inventory_account_id: number }>(req.db, `SELECT inventory_account_id FROM warehouses WHERE id = ?`, body.warehouseId)!;

        const jeLines: Array<{ accountId: number; partyType?: 'CUSTOMER'; partyId?: number; debitMinor?: number; creditMinor?: number; description?: string }> = [
          { accountId: arAcc, partyType: 'CUSTOMER', partyId: body.customerId, debitMinor: totalMinor, description: `فاتورة معدلة ${docNo}` },
          { accountId: revAcc, creditMinor: subtotal, description: `إيراد فاتورة معدلة ${docNo}` },
        ];
        if (lineDiscSum + invDiscMinor > 0) jeLines.push({ accountId: discAcc, debitMinor: lineDiscSum + invDiscMinor });
        if (taxTotal > 0) jeLines.push({ accountId: vatAcc, creditMinor: taxTotal });

        const je = createJournalEntry(req.db, {
          branchId: orig.branch_id,
          entryDate: invDate,
          entryType: 'AUTO',
          sourceDocType: 'SALES_INVOICE',
          sourceDocId: newId,
          description: `فاتورة مبيعات معدّلة ${docNo}`,
          createdBy: req.authUser!.id,
          lines: jeLines,
        });

        let cogsJeId: number | null = null;
        if (mov.totalValueMinor > 0) {
          cogsJeId = createJournalEntry(req.db, {
            branchId: orig.branch_id,
            entryDate: invDate,
            entryType: 'AUTO',
            sourceDocType: 'SALES_INVOICE_COGS',
            sourceDocId: newId,
            description: `تكلفة مبيعات فاتورة معدلة ${docNo}`,
            createdBy: req.authUser!.id,
            lines: [
              { accountId: cogsAcc, debitMinor: mov.totalValueMinor },
              { accountId: whRow.inventory_account_id, creditMinor: mov.totalValueMinor },
            ],
          }).id;
        }

        execute(
          req.db,
          `UPDATE sales_invoices SET journal_entry_id = ?, cogs_journal_entry_id = ?, stock_transaction_id = ?, cogs_minor = ? WHERE id = ?`,
          je.id, cogsJeId, mov.stockTransactionId, mov.totalValueMinor, newId
        );

        evaluateCommissionForPostedSalesInvoice(req.db, newId);
        return { newInvoiceId: newId, newDocNo: docNo, totalMinor };
      });
      return result;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'تعذر تعديل الفاتورة' });
    }
  });

  // ---------------- STOCK TRANSACTIONS LIST ----------------
  app.get('/api/stock-transactions', { preHandler: requireAuth }, async (req) => {
    return queryAll(
      req.db,
      `SELECT st.*, fw.name AS from_warehouse_name, tw.name AS to_warehouse_name, u.full_name AS created_by_name,
              (SELECT COUNT(*) FROM stock_ledger_entries sle WHERE sle.stock_transaction_id = st.id) AS lines_count,
              (SELECT COALESCE(SUM(sle.total_cost_minor), 0) FROM stock_ledger_entries sle WHERE sle.stock_transaction_id = st.id AND sle.movement_dir = 'IN') AS total_in_value_minor
       FROM stock_transactions st
       LEFT JOIN warehouses fw ON fw.id = st.from_warehouse_id
       LEFT JOIN warehouses tw ON tw.id = st.to_warehouse_id
       JOIN users u ON u.id = st.created_by
       ORDER BY st.id DESC LIMIT 300`
    );
  });

  // ---------------- UNIVERSAL PRINT DOCUMENT PAYLOAD ----------------
  app.get('/api/print/:docType/:id', { preHandler: requireAuth }, async (req, reply) => {
    const { docType, id } = req.params as { docType: string; id: string };
    const docId = Number(id);
    const company = queryOne<Record<string, unknown>>(req.db, `SELECT * FROM company_settings WHERE id = 1`);

    if (docType === 'SALES_INVOICE') {
      const inv = queryOne<Record<string, unknown>>(
        req.db,
        `SELECT si.*, c.name AS customer_name, c.code AS customer_code, c.phone_primary AS customer_phone,
                c.address AS customer_address, c.tax_reg_no AS customer_tax_no, sr.name AS sales_rep_name,
                w.name AS warehouse_name, u.full_name AS created_by_name
         FROM sales_invoices si
         JOIN customers c ON c.id = si.customer_id
         LEFT JOIN sales_reps sr ON sr.id = si.sales_rep_id
         JOIN warehouses w ON w.id = si.warehouse_id
         JOIN users u ON u.id = si.created_by
         WHERE si.id = ?`,
        docId
      );
      if (!inv) return reply.code(404).send({ error: 'المستند غير موجود' });
      const lines = queryAll(
        req.db,
        `SELECT sil.*, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name
         FROM sales_invoice_lines sil JOIN items i ON i.id = sil.item_id JOIN units_of_measure u ON u.id = sil.uom_id
         WHERE sil.sales_invoice_id = ?`,
        docId
      );
      const linkedReturns = queryAll(
        req.db,
        `SELECT id, doc_no, return_date, total_minor, reason FROM sales_returns WHERE sales_invoice_id = ? AND status = 'POSTED'`,
        docId
      );
      return {
        docType,
        docTitle: 'فاتورة مبيعات ضريبية',
        docNo: inv.doc_no,
        docDate: inv.invoice_date,
        dueDate: inv.due_date,
        status: inv.status,
        company,
        partyLabel: 'العميل',
        partyName: inv.customer_name,
        partyCode: inv.customer_code,
        partyPhone: inv.customer_phone,
        partyAddress: inv.customer_address,
        partyTaxNo: inv.customer_tax_no,
        extraMeta: [
          { label: 'المخزن', value: inv.warehouse_name },
          { label: 'المندوب', value: inv.sales_rep_name || 'مباشر' },
          { label: 'السداد', value: inv.payment_mode },
        ],
        subtotalMinor: inv.subtotal_minor,
        discountMinor: Number(inv.line_discount_minor) + Number(inv.invoice_discount_minor),
        taxMinor: inv.tax_minor,
        totalMinor: inv.total_minor,
        paidMinor: inv.paid_minor,
        remainingMinor: inv.remaining_minor,
        amountInWords: amountToArabicWords(Number(inv.total_minor)),
        notes: inv.notes,
        createdByName: inv.created_by_name,
        lines,
        linkedReturns,
        signatures: ['توقيع المستلم / العميل', 'أمين المخزن', 'الاعتماد المالي والمبيعات'],
      };
    }

    if (docType === 'PURCHASE_INVOICE') {
      const pinv = queryOne<Record<string, unknown>>(
        req.db,
        `SELECT pi.*, s.name AS supplier_name, s.code AS supplier_code, s.phone AS supplier_phone,
                s.address AS supplier_address, w.name AS warehouse_name, u.full_name AS created_by_name
         FROM purchase_invoices pi
         JOIN suppliers s ON s.id = pi.supplier_id
         JOIN warehouses w ON w.id = pi.warehouse_id
         JOIN users u ON u.id = pi.created_by
         WHERE pi.id = ?`,
        docId
      );
      if (!pinv) return reply.code(404).send({ error: 'المستند غير موجود' });
      const lines = queryAll(
        req.db,
        `SELECT pil.*, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name
         FROM purchase_invoice_lines pil JOIN items i ON i.id = pil.item_id JOIN units_of_measure u ON u.id = pil.uom_id
         WHERE pil.purchase_invoice_id = ?`,
        docId
      );
      return {
        docType,
        docTitle: 'فاتورة مشتريات واستلام خامات',
        docNo: pinv.doc_no,
        docDate: pinv.invoice_date,
        dueDate: pinv.due_date,
        status: pinv.status,
        company,
        partyLabel: 'المورد',
        partyName: pinv.supplier_name,
        partyCode: pinv.supplier_code,
        partyPhone: pinv.supplier_phone,
        partyAddress: pinv.supplier_address,
        extraMeta: [
          { label: 'فاتورة المورد', value: pinv.supplier_invoice_no || '—' },
          { label: 'المخزن المستلم', value: pinv.warehouse_name },
        ],
        subtotalMinor: pinv.subtotal_minor,
        discountMinor: pinv.discount_minor,
        taxMinor: pinv.tax_minor,
        totalMinor: pinv.total_minor,
        paidMinor: pinv.paid_minor,
        remainingMinor: pinv.remaining_minor,
        amountInWords: amountToArabicWords(Number(pinv.total_minor)),
        notes: pinv.notes,
        createdByName: pinv.created_by_name,
        lines,
        signatures: ['مندوب المورد', 'أمين المخزن المستلم', 'المراجعة المالية'],
      };
    }

    if (docType === 'SALES_RETURN' || docType === 'PURCHASE_RETURN') {
      const isSales = docType === 'SALES_RETURN';
      const ret = queryOne<Record<string, unknown>>(
        req.db,
        isSales
          ? `SELECT sr.*, c.name AS party_name, c.code AS party_code, w.name AS warehouse_name, u.full_name AS created_by_name
             FROM sales_returns sr JOIN customers c ON c.id = sr.customer_id JOIN warehouses w ON w.id = sr.warehouse_id JOIN users u ON u.id = sr.created_by WHERE sr.id = ?`
          : `SELECT pr.*, s.name AS party_name, s.code AS party_code, w.name AS warehouse_name, u.full_name AS created_by_name
             FROM purchase_returns pr JOIN suppliers s ON s.id = pr.supplier_id JOIN warehouses w ON w.id = pr.warehouse_id JOIN users u ON u.id = pr.created_by WHERE pr.id = ?`,
        docId
      );
      if (!ret) return reply.code(404).send({ error: 'المرتجع غير موجود' });
      const lines = queryAll(
        req.db,
        isSales
          ? `SELECT l.*, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name FROM sales_return_lines l JOIN items i ON i.id = l.item_id JOIN units_of_measure u ON u.id = l.uom_id WHERE l.sales_return_id = ?`
          : `SELECT l.*, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name FROM purchase_return_lines l JOIN items i ON i.id = l.item_id JOIN units_of_measure u ON u.id = l.uom_id WHERE l.purchase_return_id = ?`,
        docId
      );
      return {
        docType,
        docTitle: isSales ? 'إشعار ومستند مرتجع مبيعات' : 'إشعار ومستند مرتجع مشتريات',
        docNo: ret.doc_no,
        docDate: ret.return_date,
        status: ret.status,
        company,
        partyLabel: isSales ? 'العميل' : 'المورد',
        partyName: ret.party_name,
        partyCode: ret.party_code,
        extraMeta: [
          { label: 'المخزن', value: ret.warehouse_name },
          { label: 'السبب', value: ret.reason || '—' },
        ],
        subtotalMinor: ret.subtotal_minor,
        discountMinor: 0,
        taxMinor: ret.tax_minor,
        totalMinor: ret.total_minor,
        amountInWords: amountToArabicWords(Number(ret.total_minor)),
        notes: ret.reason,
        createdByName: ret.created_by_name,
        lines,
        signatures: ['المستلم / المسلم', 'أمين المخزن', 'الاعتماد المالي'],
      };
    }

    if (docType === 'STOCK_TRANSACTION') {
      const st = queryOne<Record<string, unknown>>(
        req.db,
        `SELECT st.*, fw.name AS from_warehouse_name, tw.name AS to_warehouse_name, u.full_name AS created_by_name
         FROM stock_transactions st
         LEFT JOIN warehouses fw ON fw.id = st.from_warehouse_id
         LEFT JOIN warehouses tw ON tw.id = st.to_warehouse_id
         JOIN users u ON u.id = st.created_by
         WHERE st.id = ?`,
        docId
      );
      if (!st) return reply.code(404).send({ error: 'الإذن المخزني غير موجود' });
      const lines = queryAll(
        req.db,
        `SELECT sle.*, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name,
                sle.qty_uom_scaled AS qty_scaled, sle.unit_cost_minor AS unit_price_minor, sle.total_cost_minor AS line_total_minor
         FROM stock_ledger_entries sle JOIN items i ON i.id = sle.item_id JOIN units_of_measure u ON u.id = sle.uom_id
         WHERE sle.stock_transaction_id = ?`,
        docId
      );
      const titleMap: Record<string, string> = {
        RECEIPT: 'إذن إضافة واستلام مخزني',
        ISSUE: 'إذن صرف مخزني',
        TRANSFER: 'إذن تحويل بين المخازن',
        STOCKTAKE_ADJUST: 'إذن تسوية جرد مخزني',
        SCRAP: 'إذن إهلاك وهالك مخزني',
        PRODUCTION_OUT: 'إذن صرف خامات للتشغيل',
        PRODUCTION_IN: 'إذن استلام منتج تام من الإنتاج',
      };
      const sumVal = lines.reduce((s: number, l: Record<string, unknown>) => s + Number(l.line_total_minor ?? 0), 0);
      return {
        docType,
        docTitle: titleMap[String(st.doc_type)] ?? 'إذن حركة مخزنية',
        docNo: st.doc_no,
        docDate: st.doc_date,
        status: st.status,
        company,
        partyLabel: 'مسار الحركة',
        partyName: `${st.from_warehouse_name ? `من: ${st.from_warehouse_name}` : ''} ${st.to_warehouse_name ? `← إلى: ${st.to_warehouse_name}` : ''}`,
        extraMeta: [
          { label: 'نوع الإذن', value: st.doc_type },
          { label: 'المصدر', value: st.ref_doc_type || 'يدوي' },
        ],
        totalMinor: sumVal,
        notes: st.notes,
        createdByName: st.created_by_name,
        lines,
        signatures: ['أمين المخزن المسلّم', 'المستلم / مشرف الإنتاج', 'مراجعة المخازن'],
      };
    }

    if (docType === 'DELIVERY_NOTE') {
      const dn = queryOne<Record<string, unknown>>(
        req.db,
        `SELECT dn.*, c.name AS customer_name, c.code AS customer_code, c.address AS customer_address,
                c.phone_primary AS customer_phone, u.full_name AS created_by_name
         FROM delivery_notes dn JOIN customers c ON c.id = dn.customer_id JOIN users u ON u.id = dn.created_by
         WHERE dn.id = ?`,
        docId
      );
      if (!dn) return reply.code(404).send({ error: 'إذن التسليم غير موجود' });
      const lines = queryAll(
        req.db,
        `SELECT dnl.*, dnl.qty_delivered_scaled AS qty_scaled, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name, w.name AS warehouse_name
         FROM delivery_note_lines dnl JOIN items i ON i.id = dnl.item_id JOIN units_of_measure u ON u.id = dnl.uom_id JOIN warehouses w ON w.id = dnl.warehouse_id
         WHERE dnl.delivery_note_id = ?`,
        docId
      );
      return {
        docType,
        docTitle: 'إذن تسليم بضاعة للعميل',
        docNo: dn.doc_no,
        docDate: dn.delivery_date,
        status: dn.status,
        company,
        partyLabel: 'العميل المستلم',
        partyName: dn.customer_name,
        partyCode: dn.customer_code,
        partyPhone: dn.customer_phone,
        partyAddress: dn.customer_address,
        extraMeta: [
          { label: 'وسيلة التسليم', value: dn.delivery_method },
          { label: 'السائق / الناقل', value: dn.carrier_name || '—' },
        ],
        notes: dn.notes,
        createdByName: dn.created_by_name,
        lines,
        signatures: ['أمين المخزن', 'السائق / المندوب', 'توقيع العميل بالاستلام'],
      };
    }

    if (docType === 'RECEIPT_VOUCHER') {
      const rv = queryOne<Record<string, unknown>>(
        req.db,
        `SELECT rv.*, c.name AS customer_name, c.code AS customer_code, sr.name AS sales_rep_name,
                t.name AS treasury_name, u.full_name AS created_by_name
         FROM receipt_vouchers rv
         JOIN customers c ON c.id = rv.customer_id
         LEFT JOIN sales_reps sr ON sr.id = rv.sales_rep_id
         LEFT JOIN treasuries t ON t.id = rv.treasury_id
         JOIN users u ON u.id = rv.created_by
         WHERE rv.id = ?`,
        docId
      );
      if (!rv) return reply.code(404).send({ error: 'سند القبض غير موجود' });
      return {
        docType,
        docTitle: 'سند قبض وتحصيل مالي',
        docNo: rv.doc_no,
        docDate: rv.receipt_date,
        status: rv.status,
        company,
        partyLabel: 'استلمنا من السيد/ة',
        partyName: rv.customer_name,
        partyCode: rv.customer_code,
        extraMeta: [
          { label: 'وسيلة الدفع', value: rv.payment_method },
          { label: 'المندوب المحصل', value: rv.sales_rep_name || 'تحصيل مباشر' },
          { label: 'الوجهة', value: rv.treasury_name || 'عهدة المندوب' },
        ],
        totalMinor: rv.amount_minor,
        amountInWords: amountToArabicWords(Number(rv.amount_minor)),
        notes: rv.description,
        createdByName: rv.created_by_name,
        lines: [],
        signatures: ['توقيع الدافع', 'المندوب / أمين الخزينة', 'المدير المالي'],
      };
    }

    if (docType === 'PAYMENT_VOUCHER') {
      const pv = queryOne<Record<string, unknown>>(
        req.db,
        `SELECT pv.*, t.name AS treasury_name, s.name AS supplier_name, a.name_ar AS account_name, u.full_name AS created_by_name
         FROM payment_vouchers pv
         JOIN treasuries t ON t.id = pv.treasury_id
         LEFT JOIN suppliers s ON pv.payee_type = 'SUPPLIER' AND s.id = pv.payee_id
         LEFT JOIN accounts a ON a.id = pv.expense_account_id
         JOIN users u ON u.id = pv.created_by
         WHERE pv.id = ?`,
        docId
      );
      if (!pv) return reply.code(404).send({ error: 'سند الصرف غير موجود' });
      return {
        docType,
        docTitle: 'سند صرف نقدي / بنكي',
        docNo: pv.doc_no,
        docDate: pv.payment_date,
        status: pv.status,
        company,
        partyLabel: 'يصرف إلى',
        partyName: pv.supplier_name || pv.account_name || pv.payee_type,
        extraMeta: [
          { label: 'الخزينة / البنك الدافع', value: pv.treasury_name },
          { label: 'الوسيلة', value: pv.payment_method },
        ],
        totalMinor: pv.amount_minor,
        amountInWords: amountToArabicWords(Number(pv.amount_minor)),
        notes: pv.description,
        createdByName: pv.created_by_name,
        lines: [],
        signatures: ['توقيع المستلم', 'أمين الخزينة', 'اعتماد المدير المالي'],
      };
    }

    if (docType === 'CUSTODY_HANDOVER') {
      const h = queryOne<Record<string, unknown>>(
        req.db,
        `SELECT h.*, sr.name AS rep_name, t.name AS treasury_name, u.full_name AS created_by_name
         FROM rep_custody_handovers h JOIN sales_reps sr ON sr.id = h.sales_rep_id JOIN treasuries t ON t.id = h.treasury_id JOIN users u ON u.id = h.created_by
         WHERE h.id = ?`,
        docId
      );
      if (!h) return reply.code(404).send({ error: 'سند تسليم العهدة غير موجود' });
      const items = queryAll(
        req.db,
        `SELECT hi.*, rv.doc_no AS item_code, c.name AS item_name, rv.receipt_date AS uom_name, hi.amount_minor AS line_total_minor
         FROM rep_custody_handover_items hi JOIN receipt_vouchers rv ON rv.id = hi.receipt_voucher_id JOIN customers c ON c.id = rv.customer_id
         WHERE hi.handover_id = ?`,
        docId
      );
      return {
        docType,
        docTitle: 'سند تسليم عهدة مندوب للخزينة',
        docNo: h.doc_no,
        docDate: h.handover_date,
        status: h.status,
        company,
        partyLabel: 'المندوب المورّد',
        partyName: h.rep_name,
        extraMeta: [{ label: 'الخزينة المستلمة', value: h.treasury_name }],
        totalMinor: h.amount_verified_minor,
        amountInWords: amountToArabicWords(Number(h.amount_verified_minor)),
        notes: h.notes,
        createdByName: h.created_by_name,
        lines: items,
        signatures: ['المندوب المسلّم', 'أمين الخزينة المستلم', 'المراجعة'],
      };
    }

    if (docType === 'PRODUCTION_ORDER') {
      const po = queryOne<Record<string, unknown>>(
        req.db,
        `SELECT po.*, i.code AS item_code, i.name AS item_name, c.name AS customer_name, u.full_name AS created_by_name
         FROM production_orders po JOIN items i ON i.id = po.item_id LEFT JOIN customers c ON c.id = po.customer_id JOIN users u ON u.id = po.created_by
         WHERE po.id = ?`,
        docId
      );
      if (!po) return reply.code(404).send({ error: 'أمر التشغيل غير موجود' });
      const stages = queryAll(
        req.db,
        `SELECT stage_seq AS item_code, stage_name AS item_name, status AS uom_name, qty_output_scaled AS qty_scaled, stage_cost_minor AS line_total_minor
         FROM production_order_stages WHERE production_order_id = ? ORDER BY stage_seq ASC`,
        docId
      );
      return {
        docType,
        docTitle: 'أمر تشغيل وتصنيع مطبعي',
        docNo: po.doc_no,
        docDate: po.start_date,
        dueDate: po.target_delivery_date,
        status: po.status,
        company,
        partyLabel: 'المنتج / الكتاب',
        partyName: `${po.item_name} (${po.customer_name || 'إنتاج للمخزن'})`,
        extraMeta: [
          { label: 'عدد الصفحات', value: po.page_count },
          { label: 'المقاس', value: po.trim_size || '—' },
          { label: 'الكمية المطلوبة', value: Number(po.qty_ordered_scaled) / 1_000_000 },
        ],
        totalMinor: po.actual_total_cost_minor,
        notes: po.notes,
        createdByName: po.created_by_name,
        lines: stages,
        signatures: ['مدير الإنتاج', 'مشرف التشغيل', 'فحص الجودة'],
      };
    }

    if (docType === 'JOURNAL_ENTRY') {
      const je = queryOne<Record<string, unknown>>(
        req.db,
        `SELECT je.*, u.full_name AS created_by_name FROM journal_entries je JOIN users u ON u.id = je.created_by WHERE je.id = ?`,
        docId
      );
      if (!je) return reply.code(404).send({ error: 'القيد غير موجود' });
      const lines = queryAll(
        req.db,
        `SELECT jl.*, a.code AS item_code, a.name_ar AS item_name, jl.debit_minor, jl.credit_minor
         FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id WHERE jl.journal_entry_id = ? ORDER BY jl.line_no ASC`,
        docId
      );
      return {
        docType,
        docTitle: 'مستند قيد يومية محاسبي',
        docNo: je.entry_no,
        docDate: je.posting_date,
        status: je.status,
        company,
        partyLabel: 'البيان',
        partyName: je.description,
        totalMinor: je.total_debit_minor,
        amountInWords: amountToArabicWords(Number(je.total_debit_minor)),
        createdByName: je.created_by_name,
        lines,
        signatures: ['المحاسب المعد', 'المراجع', 'المدير المالي'],
      };
    }

    // Fallback: resolve any auxiliary sourceDocType (e.g. TREASURY_CASH_IN, TREASURY_TRANSFER, TREASURY_COUNT, SALES_INVOICE_COGS) via its posted Journal Entry
    const fallbackJe = queryOne<Record<string, unknown>>(
      req.db,
      `SELECT je.*, u.full_name AS created_by_name
       FROM journal_entries je
       JOIN users u ON u.id = je.created_by
       WHERE (je.source_doc_type = ? AND je.source_doc_id = ?)
          OR (je.source_doc_type = ? AND je.id = ?)
       ORDER BY je.id DESC LIMIT 1`,
      docType,
      docId,
      docType,
      docId
    );
    if (fallbackJe) {
      const lines = queryAll(
        req.db,
        `SELECT jl.*, a.code AS item_code, a.name_ar AS item_name, jl.debit_minor, jl.credit_minor
         FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id WHERE jl.journal_entry_id = ? ORDER BY jl.line_no ASC`,
        Number(fallbackJe.id)
      );
      const docTitleMap: Record<string, string> = {
        TREASURY_CASH_IN: 'سند استلام وإيداع نقدية بالخزينة',
        TREASURY_TRANSFER: 'مستند تحويل نقدية بين الخزائن والبنوك',
        TREASURY_COUNT: 'محضر وسند جرد خزينة',
        SALES_INVOICE_COGS: 'قيد تكلفة البضاعة المباعة',
        COMMISSION_PAYOUT: 'سند صرف عمولات مناديب',
      };
      return {
        docType: 'JOURNAL_ENTRY',
        docTitle: docTitleMap[docType] ?? `مستند قيد محاسبي (${docType})`,
        docNo: fallbackJe.entry_no,
        docDate: fallbackJe.posting_date,
        status: fallbackJe.status,
        company,
        partyLabel: 'البيان',
        partyName: fallbackJe.description,
        totalMinor: fallbackJe.total_debit_minor,
        amountInWords: amountToArabicWords(Number(fallbackJe.total_debit_minor)),
        createdByName: fallbackJe.created_by_name,
        lines,
        signatures: ['المحاسب / أمين الخزينة', 'المراجع', 'المدير المالي'],
      };
    }

    return reply.code(400).send({ error: `نوع المستند ${docType} غير مدعوم للطباعة` });
  });

  // ---------------- TREASURY RUNNING STATEMENT ----------------
  app.get('/api/treasuries/:id/statement', { preHandler: requireAuth }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const q = req.query as { fromDate?: string; toDate?: string };
    const tr = queryOne<{
      id: number;
      code: string;
      name: string;
      treasury_type: string;
      account_id: number;
      current_balance_minor: number;
      opening_balance_minor: number;
    }>(req.db, `SELECT * FROM treasuries WHERE id = ?`, id);
    if (!tr) return reply.code(404).send({ error: 'الخزينة أو الحساب البنكي غير موجود' });

    const lines = queryAll<{
      journalEntryId: number;
      entryNo: string;
      postingDate: string;
      entryType: string;
      sourceDocType: string | null;
      sourceDocId: number | null;
      description: string;
      debitMinor: number;
      creditMinor: number;
    }>(
      req.db,
      `SELECT je.id AS journalEntryId, je.entry_no AS entryNo, je.posting_date AS postingDate,
              je.entry_type AS entryType, je.source_doc_type AS sourceDocType, je.source_doc_id AS sourceDocId,
              COALESCE(jl.description, je.description) AS description,
              jl.debit_minor AS debitMinor, jl.credit_minor AS creditMinor
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       WHERE jl.account_id = ? AND je.status IN ('POSTED', 'REVERSED')
       ORDER BY je.posting_date ASC, je.id ASC, jl.id ASC`,
      tr.account_id
    );

    let openingBalanceMinor = 0;
    let running = 0;
    const rows: Array<(typeof lines)[number] & { runningBalanceMinor: number }> = [];
    for (const r of lines) {
      const delta = r.debitMinor - r.creditMinor;
      if (q.fromDate && r.postingDate < q.fromDate) {
        openingBalanceMinor += delta;
        running += delta;
        continue;
      }
      if (q.toDate && r.postingDate > q.toDate) continue;
      running += delta;
      rows.push({ ...r, runningBalanceMinor: running });
    }

    return {
      treasury: tr,
      openingBalanceMinor,
      closingBalanceMinor: running,
      totalInMinor: rows.reduce((s, r) => s + r.debitMinor, 0),
      totalOutMinor: rows.reduce((s, r) => s + r.creditMinor, 0),
      rows,
    };
  });

  // ---------------- ITEM TRACKING CARD & PRICE COMPARISON ----------------
  app.get('/api/items/:id/tracking-card', { preHandler: requireAuth }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const q = req.query as { fromDate?: string; toDate?: string };
    const hideCost = !canViewCost(req.authUser!);

    const item = queryOne<Record<string, unknown>>(
      req.db,
      `SELECT i.*, u.name_ar AS base_uom_name, u.code AS base_uom_code, c.name AS category_name
       FROM items i JOIN units_of_measure u ON u.id = i.base_uom_id LEFT JOIN item_categories c ON c.id = i.category_id
       WHERE i.id = ?`,
      id
    );
    if (!item) return reply.code(404).send({ error: 'الصنف غير موجود' });

    const warehouseBalances = queryAll(
      req.db,
      `SELECT wb.*, w.name AS warehouse_name, w.code AS warehouse_code, w.warehouse_type
       FROM warehouse_balances wb JOIN warehouses w ON w.id = wb.warehouse_id
       WHERE wb.item_id = ? ORDER BY w.id ASC`,
      id
    );

    // Purchase price comparison history across suppliers
    const purchaseHistory = hideCost
      ? []
      : queryAll<{
          invoiceId: number;
          docNo: string;
          supplierInvoiceNo: string | null;
          invoiceDate: string;
          supplierId: number;
          supplierName: string;
          uomName: string;
          qtyScaled: number;
          unitPriceMinor: number;
          lineTotalMinor: number;
        }>(
          req.db,
          `SELECT pi.id AS invoiceId, pi.doc_no AS docNo, pi.supplier_invoice_no AS supplierInvoiceNo,
                  pi.invoice_date AS invoiceDate, s.id AS supplierId, s.name AS supplierName,
                  u.name_ar AS uomName, pil.qty_scaled AS qtyScaled,
                  pil.unit_price_minor AS unitPriceMinor, pil.line_total_minor AS lineTotalMinor
           FROM purchase_invoice_lines pil
           JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
           JOIN suppliers s ON s.id = pi.supplier_id
           JOIN units_of_measure u ON u.id = pil.uom_id
           WHERE pil.item_id = ? AND pi.status = 'POSTED'
           ORDER BY pi.invoice_date DESC, pi.id DESC`,
          id
        );

    const supMap = new Map<
      number,
      { supplierId: number; supplierName: string; minPriceMinor: number; maxPriceMinor: number; lastPriceMinor: number; lastDate: string; invoiceCount: number; totalQtyScaled: number }
    >();
    for (const p of purchaseHistory) {
      const existing = supMap.get(p.supplierId);
      if (!existing) {
        supMap.set(p.supplierId, {
          supplierId: p.supplierId,
          supplierName: p.supplierName,
          minPriceMinor: p.unitPriceMinor,
          maxPriceMinor: p.unitPriceMinor,
          lastPriceMinor: p.unitPriceMinor,
          lastDate: p.invoiceDate,
          invoiceCount: 1,
          totalQtyScaled: p.qtyScaled,
        });
      } else {
        existing.minPriceMinor = Math.min(existing.minPriceMinor, p.unitPriceMinor);
        existing.maxPriceMinor = Math.max(existing.maxPriceMinor, p.unitPriceMinor);
        existing.invoiceCount++;
        existing.totalQtyScaled += p.qtyScaled;
      }
    }

    const salesHistory = queryAll<{
      invoiceId: number;
      docNo: string;
      invoiceDate: string;
      customerId: number;
      customerName: string;
      uomName: string;
      qtyScaled: number;
      unitPriceMinor: number;
      lineTotalMinor: number;
    }>(
      req.db,
      `SELECT si.id AS invoiceId, si.doc_no AS docNo, si.invoice_date AS invoiceDate,
              c.id AS customerId, c.name AS customerName, u.name_ar AS uomName,
              sil.qty_scaled AS qtyScaled, sil.unit_price_minor AS unitPriceMinor, sil.line_total_minor AS lineTotalMinor
       FROM sales_invoice_lines sil
       JOIN sales_invoices si ON si.id = sil.sales_invoice_id
       JOIN customers c ON c.id = si.customer_id
       JOIN units_of_measure u ON u.id = sil.uom_id
       WHERE sil.item_id = ? AND si.status = 'POSTED'
       ORDER BY si.invoice_date DESC, si.id DESC`,
      id
    );

    const priceAgreements = queryAll(
      req.db,
      `SELECT cpa.*, c.name AS customer_name, c.code AS customer_code
       FROM customer_price_agreements cpa JOIN customers c ON c.id = cpa.customer_id
       WHERE cpa.item_id = ? AND cpa.is_active = 1`,
      id
    );

    // Chronological movements across all warehouses with running quantity balance
    const rawMovs = queryAll<{
      id: number;
      stockTransactionId: number;
      docNo: string;
      docDate: string;
      docType: string;
      refDocType: string | null;
      refDocId: number | null;
      warehouseName: string;
      uomName: string;
      movementDir: 'IN' | 'OUT';
      qtyUomScaled: number;
      qtyBaseScaled: number;
      unitCostMinor: number;
      totalCostMinor: number;
      notes: string | null;
    }>(
      req.db,
      `SELECT sle.id, st.id AS stockTransactionId, st.doc_no AS docNo, st.doc_date AS docDate,
              st.doc_type AS docType, st.ref_doc_type AS refDocType, st.ref_doc_id AS refDocId,
              w.name AS warehouseName, u.name_ar AS uomName, sle.movement_dir AS movementDir,
              sle.qty_uom_scaled AS qtyUomScaled, sle.qty_base_scaled AS qtyBaseScaled,
              sle.unit_cost_minor AS unitCostMinor, sle.total_cost_minor AS totalCostMinor, st.notes
       FROM stock_ledger_entries sle
       JOIN stock_transactions st ON st.id = sle.stock_transaction_id
       JOIN warehouses w ON w.id = sle.warehouse_id
       JOIN units_of_measure u ON u.id = sle.uom_id
       WHERE sle.item_id = ?
       ORDER BY st.doc_date ASC, sle.id ASC`,
      id
    );

    let runningQtyScaled = 0;
    const movements: Array<Record<string, unknown>> = [];
    for (const m of rawMovs) {
      const delta = m.movementDir === 'IN' ? m.qtyBaseScaled : -m.qtyBaseScaled;
      runningQtyScaled += delta;
      if (q.fromDate && m.docDate < q.fromDate) continue;
      if (q.toDate && m.docDate > q.toDate) continue;
      movements.push({
        ...m,
        unitCostMinor: hideCost ? null : m.unitCostMinor,
        totalCostMinor: hideCost ? null : m.totalCostMinor,
        runningQtyScaled,
      });
    }

    const pPrices = purchaseHistory.map((p) => p.unitPriceMinor).filter((x) => x > 0);
    const sPrices = salesHistory.map((s) => s.unitPriceMinor).filter((x) => x > 0);

    return {
      item,
      warehouseBalances,
      priceSummary: {
        defaultSellingPriceMinor: Number(item.default_selling_price_minor ?? 0),
        lastPurchasePriceMinor: hideCost ? null : Number(item.last_purchase_price_minor ?? 0),
        minPurchasePriceMinor: !hideCost && pPrices.length ? Math.min(...pPrices) : null,
        maxPurchasePriceMinor: !hideCost && pPrices.length ? Math.max(...pPrices) : null,
        minSalePriceMinor: sPrices.length ? Math.min(...sPrices) : null,
        maxSalePriceMinor: sPrices.length ? Math.max(...sPrices) : null,
      },
      supplierPriceComparison: [...supMap.values()],
      purchaseHistory,
      salesHistory,
      priceAgreements,
      movements: movements.reverse(),
    };
  });

  // ---------------- DOCUMENT CYCLE INSPECTOR DETAILS ----------------
  app.get('/api/documents/:docType/:id/details', { preHandler: requireAuth }, async (req, reply) => {
    const { docType, id } = req.params as { docType: string; id: string };
    const docId = Number(id);

    const jeRows = queryAll(
      req.db,
      `SELECT je.*, jl.account_id, a.code AS account_code, a.name_ar AS account_name,
              jl.debit_minor, jl.credit_minor, jl.description AS line_description
       FROM journal_entries je
       JOIN journal_lines jl ON jl.journal_entry_id = je.id
       JOIN accounts a ON a.id = jl.account_id
       WHERE (je.source_doc_type = ? OR je.source_doc_type = ?) AND je.source_doc_id = ?
       ORDER BY je.id ASC, jl.line_no ASC`,
      docType,
      docType === 'SALES_INVOICE' ? 'SALES_INVOICE_COGS' : docType,
      docId
    );

    const stockRows = queryAll(
      req.db,
      `SELECT sle.*, st.doc_no AS stock_doc_no, st.doc_type AS stock_doc_type,
              w.name AS warehouse_name, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name
       FROM stock_ledger_entries sle
       JOIN stock_transactions st ON st.id = sle.stock_transaction_id
       JOIN warehouses w ON w.id = sle.warehouse_id
       JOIN items i ON i.id = sle.item_id
       JOIN units_of_measure u ON u.id = sle.uom_id
       WHERE (st.ref_doc_type = ? AND st.ref_doc_id = ?) OR (? = 'STOCK_TRANSACTION' AND st.id = ?)
       ORDER BY sle.id ASC`,
      docType,
      docId,
      docType,
      docId
    );

    let linkedDocs: Array<{ docType: string; docId: number; docNo: string; date: string; amountMinor: number; status: string }> = [];
    if (docType === 'SALES_INVOICE') {
      const rets = queryAll<{ id: number; doc_no: string; return_date: string; total_minor: number; status: string }>(
        req.db,
        `SELECT id, doc_no, return_date, total_minor, status FROM sales_returns WHERE sales_invoice_id = ?`,
        docId
      );
      const rvs = queryAll<{ id: number; doc_no: string; receipt_date: string; amount_minor: number; status: string }>(
        req.db,
        `SELECT DISTINCT rv.id, rv.doc_no, rv.receipt_date, rv.amount_minor, rv.status
         FROM receipt_vouchers rv LEFT JOIN receipt_invoice_allocations ria ON ria.receipt_voucher_id = rv.id
         WHERE rv.sales_invoice_id = ? OR ria.sales_invoice_id = ?`,
        docId,
        docId
      );
      const dns = queryAll<{ id: number; doc_no: string; delivery_date: string; status: string }>(
        req.db,
        `SELECT id, doc_no, delivery_date, status FROM delivery_notes WHERE sales_invoice_id = ?`,
        docId
      );
      linkedDocs = [
        ...rets.map((r) => ({ docType: 'SALES_RETURN', docId: r.id, docNo: r.doc_no, date: r.return_date, amountMinor: r.total_minor, status: r.status })),
        ...rvs.map((r) => ({ docType: 'RECEIPT_VOUCHER', docId: r.id, docNo: r.doc_no, date: r.receipt_date, amountMinor: r.amount_minor, status: r.status })),
        ...dns.map((d) => ({ docType: 'DELIVERY_NOTE', docId: d.id, docNo: d.doc_no, date: d.delivery_date, amountMinor: 0, status: d.status })),
      ];
    } else if (docType === 'PURCHASE_INVOICE') {
      const prets = queryAll<{ id: number; doc_no: string; return_date: string; total_minor: number; status: string }>(
        req.db,
        `SELECT id, doc_no, return_date, total_minor, status FROM purchase_returns WHERE purchase_invoice_id = ?`,
        docId
      );
      linkedDocs = prets.map((r) => ({ docType: 'PURCHASE_RETURN', docId: r.id, docNo: r.doc_no, date: r.return_date, amountMinor: r.total_minor, status: r.status }));
    }

    if (!docId) return reply.code(400).send({ error: 'معرف المستند غير صحيح' });

    return {
      docType,
      docId,
      journalLines: jeRows,
      stockLines: stockRows,
      linkedDocs,
      cycleWarning:
        linkedDocs.length > 0
          ? 'تنبيه حماية الدورة المستنديه: هذا المستند مرتبط بمستندات تابعة (تحصيلات/مرتجعات/تسليم). لا يمكن إلغاؤه مباشرة قبل معالجة أو عكس المستندات التابعة.'
          : 'أي تعديل أو إلغاء لمستند مرحل سينشئ قيدًا عكسيًا وحركة مخزنية عكسية تلقائية مع حفظ الأثر في سجل التدقيق دون مسح التاريخ.',
    };
  });

  // ---------------- DETAILED PARTY STATEMENT WITH LINE ITEMS (CUSTOMER / SUPPLIER) ----------------
  app.get('/api/party-statement/:kind/:id', { preHandler: requireAuth }, async (req, reply) => {
    const { kind, id } = req.params as { kind: string; id: string };
    const q = req.query as { fromDate?: string; toDate?: string };
    const partyId = Number(id);
    const isCustomer = kind.toLowerCase() === 'customer';
    const isSupplier = kind.toLowerCase() === 'supplier';
    if (!isCustomer && !isSupplier) return reply.code(400).send({ error: 'نوع الطرف غير مدعوم' });

    const party = isCustomer
      ? queryOne<{ id: number; code: string; name: string; phone: string | null }>(
          req.db,
          `SELECT id, code, name, phone_primary AS phone FROM customers WHERE id = ?`,
          partyId
        )
      : queryOne<{ id: number; code: string; name: string; phone: string | null }>(
          req.db,
          `SELECT id, code, name, phone FROM suppliers WHERE id = ?`,
          partyId
        );
    if (!party) return reply.code(404).send({ error: isCustomer ? 'العميل غير موجود' : 'المورد غير موجود' });

    const company = queryOne<Record<string, unknown>>(req.db, `SELECT company_name, press_name, address, phones_json FROM company_settings WHERE id = 1`);

    const rawLines = queryAll<{
      je_id: number;
      entry_no: string;
      posting_date: string;
      source_doc_type: string | null;
      source_doc_id: number | null;
      description: string;
      debit_minor: number;
      credit_minor: number;
    }>(
      req.db,
      `SELECT je.id AS je_id, je.entry_no, je.posting_date, je.source_doc_type, je.source_doc_id,
              COALESCE(jl.description, je.description) AS description, jl.debit_minor, jl.credit_minor
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       WHERE jl.party_type = ? AND jl.party_id = ? AND je.status IN ('POSTED', 'REVERSED')
       ORDER BY je.posting_date ASC, je.id ASC, jl.id ASC`,
      isCustomer ? 'CUSTOMER' : 'SUPPLIER',
      partyId
    );

    const typeLabelMap: Record<string, string> = {
      SALES_INVOICE: 'مبيعات',
      SALES_RETURN: 'مرتجع مبيعات',
      RECEIPT_VOUCHER: 'سداد نقدي / قبض',
      PURCHASE_INVOICE: 'مشتريات',
      PURCHASE_RETURN: 'مرتجع مشتريات',
      PAYMENT_VOUCHER: 'سداد نقدي / صرف',
      OPENING_BALANCE: 'رصيد افتتاحي',
    };

    let openingBalanceMinor = 0;
    let runningBalanceMinor = 0;
    const movements: Array<Record<string, unknown>> = [];

    for (const row of rawLines) {
      // Customer normal balance = Debit (debit - credit). Supplier normal balance = Credit (credit - debit).
      const delta = isCustomer ? row.debit_minor - row.credit_minor : row.credit_minor - row.debit_minor;
      if (q.fromDate && row.posting_date < q.fromDate) {
        openingBalanceMinor += delta;
        runningBalanceMinor += delta;
        continue;
      }
      if (q.toDate && row.posting_date > q.toDate) continue;
      runningBalanceMinor += delta;

      let docNo = row.entry_no;
      let items: Array<{ itemName: string; qtyScaled: number; uomName: string; unitPriceMinor: number; lineTotalMinor: number }> = [];

      if (row.source_doc_type === 'SALES_INVOICE' && row.source_doc_id) {
        const d = queryOne<{ doc_no: string }>(req.db, `SELECT doc_no FROM sales_invoices WHERE id = ?`, row.source_doc_id);
        if (d) docNo = d.doc_no;
        items = queryAll(
          req.db,
          `SELECT i.name AS itemName, sil.qty_scaled AS qtyScaled, u.name_ar AS uomName,
                  sil.unit_price_minor AS unitPriceMinor, sil.line_total_minor AS lineTotalMinor
           FROM sales_invoice_lines sil JOIN items i ON i.id = sil.item_id JOIN units_of_measure u ON u.id = sil.uom_id
           WHERE sil.sales_invoice_id = ?`,
          row.source_doc_id
        );
      } else if (row.source_doc_type === 'SALES_RETURN' && row.source_doc_id) {
        const d = queryOne<{ doc_no: string }>(req.db, `SELECT doc_no FROM sales_returns WHERE id = ?`, row.source_doc_id);
        if (d) docNo = d.doc_no;
        items = queryAll(
          req.db,
          `SELECT i.name AS itemName, srl.qty_scaled AS qtyScaled, u.name_ar AS uomName,
                  srl.unit_price_minor AS unitPriceMinor, srl.line_total_minor AS lineTotalMinor
           FROM sales_return_lines srl JOIN items i ON i.id = srl.item_id JOIN units_of_measure u ON u.id = srl.uom_id
           WHERE srl.sales_return_id = ?`,
          row.source_doc_id
        );
      } else if (row.source_doc_type === 'PURCHASE_INVOICE' && row.source_doc_id) {
        const d = queryOne<{ doc_no: string }>(req.db, `SELECT doc_no FROM purchase_invoices WHERE id = ?`, row.source_doc_id);
        if (d) docNo = d.doc_no;
        items = queryAll(
          req.db,
          `SELECT i.name AS itemName, pil.qty_scaled AS qtyScaled, u.name_ar AS uomName,
                  pil.unit_price_minor AS unitPriceMinor, pil.line_total_minor AS lineTotalMinor
           FROM purchase_invoice_lines pil JOIN items i ON i.id = pil.item_id JOIN units_of_measure u ON u.id = pil.uom_id
           WHERE pil.purchase_invoice_id = ?`,
          row.source_doc_id
        );
      } else if (row.source_doc_type === 'PURCHASE_RETURN' && row.source_doc_id) {
        const d = queryOne<{ doc_no: string }>(req.db, `SELECT doc_no FROM purchase_returns WHERE id = ?`, row.source_doc_id);
        if (d) docNo = d.doc_no;
        items = queryAll(
          req.db,
          `SELECT i.name AS itemName, prl.qty_scaled AS qtyScaled, u.name_ar AS uomName,
                  prl.unit_price_minor AS unitPriceMinor, prl.line_total_minor AS lineTotalMinor
           FROM purchase_return_lines prl JOIN items i ON i.id = prl.item_id JOIN units_of_measure u ON u.id = prl.uom_id
           WHERE prl.purchase_return_id = ?`,
          row.source_doc_id
        );
      } else if (row.source_doc_type === 'RECEIPT_VOUCHER' && row.source_doc_id) {
        const d = queryOne<{ doc_no: string }>(req.db, `SELECT doc_no FROM receipt_vouchers WHERE id = ?`, row.source_doc_id);
        if (d) docNo = d.doc_no;
      } else if (row.source_doc_type === 'PAYMENT_VOUCHER' && row.source_doc_id) {
        const d = queryOne<{ doc_no: string }>(req.db, `SELECT doc_no FROM payment_vouchers WHERE id = ?`, row.source_doc_id);
        if (d) docNo = d.doc_no;
      }

      movements.push({
        typeLabel: typeLabelMap[row.source_doc_type ?? ''] ?? 'قيد محاسبي',
        docType: row.source_doc_type || 'JOURNAL_ENTRY',
        docId: row.source_doc_id || row.je_id,
        docNo,
        date: row.posting_date,
        notes: row.description,
        debitMinor: row.debit_minor,
        creditMinor: row.credit_minor,
        runningBalanceMinor,
        items,
      });
    }

    return {
      kind: isCustomer ? 'customer' : 'supplier',
      company,
      party,
      openingBalanceMinor,
      closingBalanceMinor: runningBalanceMinor,
      movements,
    };
  });
}
