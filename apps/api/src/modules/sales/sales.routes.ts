import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  addDays,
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
import { executeIdempotent } from '../../core/idempotency.js';
import {
  hasPermission,
  requireAuth,
  requirePermission,
  stripSensitiveCostFields,
} from '../../core/security.js';
import { allocateDocNo } from '../../core/sequences.js';
import { execute, queryAll, queryOne, withTransaction } from '../../db/connection.js';
import { createJournalEntry, getSystemAccountId } from '../../engines/accounting.engine.js';
import {
  adjustCommissionForInvoiceReversalOrReturn,
  evaluateCommissionForPostedSalesInvoice,
} from '../../engines/commissions.engine.js';
import { postStockMovement, releaseStockReservations, reserveStock, toBaseQtyScaled } from '../../engines/inventory.engine.js';
import { createNotification } from '../../engines/notifications.engine.js';
import { generateInvoicePdfBuffer } from '../../engines/pdf_and_whatsapp.engine.js';

export async function salesRoutes(app: FastifyInstance): Promise<void> {
  // ---------------- TAX RULES & DISCOUNT POLICIES ----------------
  app.get('/api/tax-rules', { preHandler: requireAuth }, async (req) => {
    return queryAll(req.db, `SELECT * FROM tax_rules WHERE is_active = 1 ORDER BY id ASC`);
  });

  app.post('/api/tax-rules', { preHandler: requirePermission('taxes.create') }, async (req, reply) => {
    const schema = z.object({
      code: z.string().min(2),
      name: z.string().min(2),
      taxType: z.enum(['VAT', 'WITHHOLDING', 'STAMP', 'EXEMPT']),
      ratePct: z.union([z.number(), z.string()]).default(0),
      isInclusive: z.boolean().default(false),
      isExempt: z.boolean().default(false),
      etaTaxType: z.string().optional(),
      etaSubType: z.string().optional(),
      effectiveFrom: z.string().optional(),
    });
    const body = schema.parse(req.body);
    const vatOut = getSystemAccountId(req.db, 'VAT_OUTPUT');
    const vatIn = getSystemAccountId(req.db, 'VAT_INPUT');
    const res = execute(
      req.db,
      `INSERT INTO tax_rules (
        code, name, tax_type, rate_pct_scaled, is_inclusive, is_exempt,
        eta_tax_type, eta_sub_type, liability_account_id, recoverable_account_id, effective_from, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      body.code.toUpperCase(),
      body.name,
      body.taxType,
      toScaledPct(body.ratePct),
      body.isInclusive ? 1 : 0,
      body.isExempt ? 1 : 0,
      body.etaTaxType ?? 'T1',
      body.etaSubType ?? 'V009',
      vatOut,
      vatIn,
      body.effectiveFrom ?? todayInTimezone()
    );
    return reply.code(201).send({ id: res.lastInsertRowid });
  });

  app.put('/api/tax-rules/:id', { preHandler: requirePermission('taxes.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const schema = z.object({
      name: z.string().min(2),
      ratePct: z.union([z.number(), z.string()]),
      isExempt: z.boolean(),
      isActive: z.boolean().default(true),
    });
    const body = schema.parse(req.body);
    execute(
      req.db,
      `UPDATE tax_rules SET name = ?, rate_pct_scaled = ?, is_exempt = ?, is_active = ? WHERE id = ?`,
      body.name,
      toScaledPct(body.ratePct),
      body.isExempt ? 1 : 0,
      body.isActive ? 1 : 0,
      id
    );
    return { ok: true };
  });

  app.get('/api/discount-policies', { preHandler: requireAuth }, async (req) => {
    return queryAll(req.db, `SELECT * FROM discount_policies ORDER BY id DESC`);
  });

  // Live Item Hints for Invoice Entry: available stock in selected warehouse + last selling price to customer
  app.get('/api/sales-invoices/item-hints', { preHandler: requireAuth }, async (req) => {
    const q = req.query as { itemId?: string; warehouseId?: string; customerId?: string };
    const itemId = Number(q.itemId || 0);
    if (!itemId) return { availableQtyScaled: 0, totalOnHandScaled: 0, lastCustomerPriceMinor: null, lastCustomerInvoiceDate: null };

    const warehouseId = Number(q.warehouseId || 0);
    const customerId = Number(q.customerId || 0);

    const whBal = warehouseId
      ? queryOne<{ qty_on_hand_scaled: number; qty_reserved_scaled: number }>(
          req.db,
          `SELECT qty_on_hand_scaled, qty_reserved_scaled FROM warehouse_balances WHERE warehouse_id = ? AND item_id = ?`,
          warehouseId,
          itemId
        )
      : null;

    const totalBal = queryOne<{ total: number }>(
      req.db,
      `SELECT COALESCE(SUM(qty_on_hand_scaled - qty_reserved_scaled), 0) AS total FROM warehouse_balances WHERE item_id = ?`,
      itemId
    );

    const lastSale = customerId
      ? queryOne<{ unit_price_minor: number; invoice_date: string; doc_no: string }>(
          req.db,
          `SELECT sil.unit_price_minor, si.invoice_date, si.doc_no
           FROM sales_invoice_lines sil
           JOIN sales_invoices si ON si.id = sil.sales_invoice_id
           WHERE si.customer_id = ? AND sil.item_id = ? AND si.status = 'POSTED'
           ORDER BY si.invoice_date DESC, si.id DESC
           LIMIT 1`,
          customerId,
          itemId
        )
      : null;

    const item = queryOne<{ default_selling_price_minor: number }>(
      req.db,
      `SELECT default_selling_price_minor FROM items WHERE id = ?`,
      itemId
    );

    return {
      availableQtyScaled: whBal ? Number(whBal.qty_on_hand_scaled) - Number(whBal.qty_reserved_scaled) : 0,
      totalOnHandScaled: Number(totalBal?.total ?? 0),
      lastCustomerPriceMinor: lastSale ? Number(lastSale.unit_price_minor) : null,
      lastCustomerInvoiceDate: lastSale?.invoice_date ?? null,
      lastCustomerDocNo: lastSale?.doc_no ?? null,
      defaultSellingPriceMinor: Number(item?.default_selling_price_minor ?? 0),
    };
  });

  app.post('/api/discount-policies', { preHandler: requirePermission('taxes.create') }, async (req, reply) => {
    const schema = z.object({
      name: z.string().min(2),
      scope: z.enum(['LINE', 'INVOICE']).default('INVOICE'),
      discountType: z.enum(['PERCENT', 'FIXED', 'TRADE', 'ADDITIONAL']).default('PERCENT'),
      customerType: z.string().nullable().optional(),
      customerId: z.number().int().positive().nullable().optional(),
      maxPct: z.union([z.number(), z.string()]),
      requiresApprovalAbovePct: z.union([z.number(), z.string()]),
    });
    const body = schema.parse(req.body);
    const res = execute(
      req.db,
      `INSERT INTO discount_policies (
        name, scope, discount_type, customer_type, customer_id, max_pct_scaled,
        requires_approval_above_pct_scaled, is_active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      body.name,
      body.scope,
      body.discountType,
      body.customerType ?? null,
      body.customerId ?? null,
      toScaledPct(body.maxPct),
      toScaledPct(body.requiresApprovalAbovePct),
      new Date().toISOString()
    );
    return reply.code(201).send({ id: res.lastInsertRowid });
  });

  // ---------------- SALES QUOTATIONS & ORDERS ----------------
  app.get('/api/sales-quotations', { preHandler: requireAuth }, async (req) => {
    const u = req.authUser!;
    const repCond = u.roleCode === 'SALES_REP' && u.salesRepId ? `WHERE sq.sales_rep_id = ${u.salesRepId}` : '';
    const rows = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT sq.*, c.name AS customer_name, sr.name AS sales_rep_name
       FROM sales_quotations sq
       JOIN customers c ON c.id = sq.customer_id
       LEFT JOIN sales_reps sr ON sr.id = sq.sales_rep_id
       ${repCond} ORDER BY sq.id DESC`
    );
    return rows.map((r) => ({
      ...r,
      lines: queryAll(
        req.db,
        `SELECT sql.*, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name
         FROM sales_quotation_lines sql
         JOIN items i ON i.id = sql.item_id
         JOIN units_of_measure u ON u.id = sql.uom_id
         WHERE sql.sales_quotation_id = ?`,
        Number(r.id)
      ),
    }));
  });

  app.post('/api/sales-quotations', { preHandler: requirePermission('sales.create') }, async (req, reply) => {
    const schema = z.object({
      customerId: z.number().int().positive(),
      salesRepId: z.number().int().positive().nullable().optional(),
      quoteDate: z.string().optional(),
      validUntil: z.string().optional(),
      notes: z.string().optional(),
      lines: z.array(z.object({
        itemId: z.number().int().positive(),
        bookEditionId: z.number().int().positive().nullable().optional(),
        uomId: z.number().int().positive(),
        qty: z.union([z.number(), z.string()]),
        unitPrice: z.union([z.number(), z.string()]),
        discount: z.union([z.number(), z.string()]).default(0),
        taxRuleId: z.number().int().positive().nullable().optional(),
      })).min(1),
    });
    const body = schema.parse(req.body);
    const out = withTransaction(req.db, () => {
      const qDate = body.quoteDate ?? todayInTimezone();
      const validUntil = body.validUntil ?? addDays(qDate, 15);
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'SALES_QUOTATION', qDate);
      let subtotal = 0;
      let discTotal = 0;
      let taxTotal = 0;
      const computed = body.lines.map((l) => {
        const qtyScaled = toScaledQty(l.qty);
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
        return { ...l, qtyScaled, priceMinor, disc, tax, lineTotal: net + tax };
      });
      const res = execute(
        req.db,
        `INSERT INTO sales_quotations (
          doc_no, branch_id, customer_id, sales_rep_id, quote_date, valid_until,
          subtotal_minor, discount_minor, tax_minor, total_minor, status, notes, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SENT', ?, ?, ?)`,
        docNo, req.authUser!.branchId, body.customerId, body.salesRepId ?? req.authUser!.salesRepId ?? null,
        qDate, validUntil, subtotal, discTotal, taxTotal, subtotal - discTotal + taxTotal,
        body.notes ?? null, req.authUser!.id, new Date().toISOString()
      );
      for (const cl of computed) {
        execute(
          req.db,
          `INSERT INTO sales_quotation_lines (
            sales_quotation_id, item_id, book_edition_id, uom_id, qty_scaled, unit_price_minor,
            discount_minor, tax_rule_id, tax_minor, line_total_minor
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          res.lastInsertRowid, cl.itemId, cl.bookEditionId ?? null, cl.uomId, cl.qtyScaled, cl.priceMinor,
          cl.disc, cl.taxRuleId ?? null, cl.tax, cl.lineTotal
        );
      }
      return { id: res.lastInsertRowid, docNo };
    });
    return reply.code(201).send(out);
  });

  app.get('/api/sales-orders', { preHandler: requireAuth }, async (req) => {
    const u = req.authUser!;
    const repCond = u.roleCode === 'SALES_REP' && u.salesRepId ? `WHERE so.sales_rep_id = ${u.salesRepId}` : '';
    const rows = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT so.*, c.name AS customer_name, w.name AS warehouse_name
       FROM sales_orders so
       JOIN customers c ON c.id = so.customer_id
       JOIN warehouses w ON w.id = so.warehouse_id
       ${repCond} ORDER BY so.id DESC`
    );
    return rows.map((r) => ({
      ...r,
      lines: queryAll(
        req.db,
        `SELECT sol.*, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name
         FROM sales_order_lines sol
         JOIN items i ON i.id = sol.item_id
         JOIN units_of_measure u ON u.id = sol.uom_id
         WHERE sol.sales_order_id = ?`,
        Number(r.id)
      ),
    }));
  });

  app.post('/api/sales-orders', { preHandler: requirePermission('sales.create') }, async (req, reply) => {
    const schema = z.object({
      customerId: z.number().int().positive(),
      salesRepId: z.number().int().positive().nullable().optional(),
      warehouseId: z.number().int().positive(),
      orderDate: z.string().optional(),
      expectedDeliveryDate: z.string().optional(),
      reserveStock: z.boolean().default(true),
      notes: z.string().optional(),
      lines: z.array(z.object({
        itemId: z.number().int().positive(),
        bookEditionId: z.number().int().positive().nullable().optional(),
        uomId: z.number().int().positive(),
        qty: z.union([z.number(), z.string()]),
        unitPrice: z.union([z.number(), z.string()]),
        discount: z.union([z.number(), z.string()]).default(0),
        taxRuleId: z.number().int().positive().nullable().optional(),
      })).min(1),
    });
    const body = schema.parse(req.body);
    const out = withTransaction(req.db, () => {
      const oDate = body.orderDate ?? todayInTimezone();
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'SALES_ORDER', oDate);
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

      const res = execute(
        req.db,
        `INSERT INTO sales_orders (
          doc_no, branch_id, customer_id, sales_rep_id, warehouse_id, order_date, expected_delivery_date,
          subtotal_minor, discount_minor, tax_minor, total_minor, reserve_stock, status, notes, created_by, approved_by, approved_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'APPROVED', ?, ?, ?, ?, ?)`,
        docNo, req.authUser!.branchId, body.customerId, body.salesRepId ?? req.authUser!.salesRepId ?? null,
        body.warehouseId, oDate, body.expectedDeliveryDate ?? null, subtotal, discTotal, taxTotal,
        subtotal - discTotal + taxTotal, body.reserveStock ? 1 : 0, body.notes ?? null,
        req.authUser!.id, req.authUser!.id, new Date().toISOString(), new Date().toISOString()
      );
      for (const cl of computed) {
        execute(
          req.db,
          `INSERT INTO sales_order_lines (
            sales_order_id, item_id, book_edition_id, uom_id, qty_scaled, unit_price_minor,
            discount_minor, tax_rule_id, tax_minor, line_total_minor
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          res.lastInsertRowid, cl.itemId, cl.bookEditionId ?? null, cl.uomId, cl.qtyScaled, cl.priceMinor,
          cl.disc, cl.taxRuleId ?? null, cl.tax, cl.lineTotal
        );
        if (body.reserveStock) {
          reserveStock(req.db, {
            warehouseId: body.warehouseId,
            itemId: cl.itemId,
            bookEditionId: cl.bookEditionId ?? null,
            sourceDocType: 'SALES_ORDER',
            sourceDocId: res.lastInsertRowid,
            qtyBaseScaled: cl.qtyBaseScaled,
            userId: req.authUser!.id,
          });
        }
      }
      return { id: res.lastInsertRowid, docNo };
    });
    return reply.code(201).send(out);
  });

  // ---------------- SALES INVOICES ----------------
  app.get('/api/sales-invoices', { preHandler: requireAuth }, async (req) => {
    const u = req.authUser!;
    const q = req.query as { search?: string; customerId?: string; status?: string };
    const conds = ['1=1'];
    const params: Array<string | number> = [];

    if (u.roleCode === 'SALES_REP' && u.salesRepId) {
      conds.push(`si.sales_rep_id = ?`);
      params.push(u.salesRepId);
    }
    if (q.search) {
      conds.push(`(si.doc_no LIKE ? OR c.name LIKE ? OR c.code LIKE ?)`);
      const like = `%${q.search.trim()}%`;
      params.push(like, like, like);
    }
    if (q.customerId) {
      conds.push(`si.customer_id = ?`);
      params.push(Number(q.customerId));
    }
    if (q.status) {
      conds.push(`si.status = ?`);
      params.push(q.status);
    }

    const rows = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT si.*, c.name AS customer_name, c.code AS customer_code, c.phone_primary AS customer_phone,
              sr.name AS sales_rep_name, w.name AS warehouse_name
       FROM sales_invoices si
       JOIN customers c ON c.id = si.customer_id
       LEFT JOIN sales_reps sr ON sr.id = si.sales_rep_id
       JOIN warehouses w ON w.id = si.warehouse_id
       WHERE ${conds.join(' AND ')}
       ORDER BY si.id DESC`,
      ...params
    );

    return rows.map((r) => {
      const stripped = stripSensitiveCostFields(u, r);
      const lines = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT sil.*, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name,
                be.edition_year, be.print_run_no
         FROM sales_invoice_lines sil
         JOIN items i ON i.id = sil.item_id
         JOIN units_of_measure u ON u.id = sil.uom_id
         LEFT JOIN book_editions be ON be.id = sil.book_edition_id
         WHERE sil.sales_invoice_id = ?`,
        Number(r.id)
      ).map((l) => stripSensitiveCostFields(u, l));
      const linkedReturns = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT id, doc_no, return_date, total_minor, reason FROM sales_returns WHERE sales_invoice_id = ? AND status = 'POSTED'`,
        Number(r.id)
      );
      return { ...stripped, lines, linkedReturns };
    });
  });

  app.get('/api/sales-invoices/:id/pdf', { preHandler: requireAuth }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const pdf = await generateInvoicePdfBuffer(req.db, id);
    reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `inline; filename="${pdf.fileName}"`)
      .send(pdf.buffer);
  });

  app.post('/api/sales-invoices', { preHandler: requirePermission('sales.create') }, async (req, reply) => {
    const schema = z.object({
      customerId: z.number().int().positive(),
      salesRepId: z.number().int().positive().nullable().optional(),
      salesOrderId: z.number().int().positive().nullable().optional(),
      warehouseId: z.number().int().positive(),
      invoiceDate: z.string().optional(),
      dueDate: z.string().optional(),
      paymentMode: z.enum(['CASH', 'CREDIT', 'PARTIAL']).default('CREDIT'),
      deliveryMethod: z.enum(['REP', 'COMPANY_TRUCK', 'SHIPPING_CO', 'PICKUP']).default('COMPANY_TRUCK'),
      deliveryMode: z.enum(['IMMEDIATE', 'DEFERRED_DELIVERY_NOTES']).default('IMMEDIATE'),
      shippingCost: z.union([z.number(), z.string()]).default(0),
      deliveryCost: z.union([z.number(), z.string()]).default(0),
      invoiceDiscountType: z.enum(['PERCENT', 'FIXED', 'TRADE', 'ADDITIONAL']).default('FIXED'),
      invoiceDiscountValue: z.union([z.number(), z.string()]).default(0),
      treasuryId: z.number().int().positive().nullable().optional(),
      paidAmount: z.union([z.number(), z.string()]).default(0),
      postImmediately: z.boolean().default(true),
      notes: z.string().optional(),
      lines: z.array(z.object({
        itemId: z.number().int().positive(),
        bookEditionId: z.number().int().positive().nullable().optional(),
        uomId: z.number().int().positive(),
        qty: z.union([z.number(), z.string()]),
        unitPrice: z.union([z.number(), z.string()]),
        discountType: z.enum(['PERCENT', 'FIXED', 'TRADE', 'ADDITIONAL']).default('FIXED'),
        discountValue: z.union([z.number(), z.string()]).default(0),
        taxRuleId: z.number().int().positive().nullable().optional(),
      })).min(1),
    });
    const body = schema.parse(req.body);
    const u = req.authUser!;

    const cust = queryOne<{
      id: number;
      sales_rep_id: number | null;
      payment_term_days: number;
      credit_limit_minor: number;
      status: string;
    }>(req.db, `SELECT * FROM customers WHERE id = ?`, body.customerId);
    if (!cust) return reply.code(404).send({ error: 'العميل غير موجود' });
    if (cust.status === 'BLOCKED') return reply.code(403).send({ error: 'هذا العميل محظور من التعامل' });
    if (u.roleCode === 'SALES_REP' && cust.sales_rep_id !== u.salesRepId) {
      return reply.code(403).send({ error: 'لا يمكنك إصدار فاتورة لعميل لا يتبعك' });
    }

    const res = executeIdempotent(req.db, req, reply, () => {
      return withTransaction(req.db, () => {
        const invDate = body.invoiceDate ?? todayInTimezone();
        const dueDate = body.dueDate ?? addDays(invDate, cust.payment_term_days || 0);

        let subtotal = 0;
        let lineDiscountSum = 0;
        const computedPreTax = body.lines.map((l) => {
          const qtyScaled = toScaledQty(l.qty);
          const qtyBaseScaled = toBaseQtyScaled(req.db, l.itemId, l.uomId, qtyScaled);
          const priceMinor = toMinor(l.unitPrice);
          const gross = calcLineAmountMinor(qtyScaled, priceMinor);
          const discMinor =
            l.discountType === 'PERCENT'
              ? calcPercentOfMinor(gross, toScaledPct(l.discountValue))
              : toMinor(l.discountValue);
          const afterLineDisc = Math.max(0, gross - discMinor);
          subtotal += gross;
          lineDiscountSum += discMinor;

          // Resolve edition automatically if item is tied to a book_edition
          let editionId = l.bookEditionId ?? null;
          if (!editionId) {
            const ed = queryOne<{ id: number }>(req.db, `SELECT id FROM book_editions WHERE item_id = ?`, l.itemId);
            editionId = ed?.id ?? null;
          }

          return {
            ...l,
            bookEditionId: editionId,
            qtyScaled,
            qtyBaseScaled,
            priceMinor,
            discMinor,
            afterLineDisc,
          };
        });

        const netAfterLineDisc = Math.max(0, subtotal - lineDiscountSum);
        const invoiceDiscMinor =
          body.invoiceDiscountType === 'PERCENT'
            ? calcPercentOfMinor(netAfterLineDisc, toScaledPct(body.invoiceDiscountValue))
            : toMinor(body.invoiceDiscountValue);

        const totalDisc = lineDiscountSum + invoiceDiscMinor;
        const effectiveDiscPctScaled =
          subtotal > 0
            ? d(totalDisc).div(d(subtotal)).mul(100).mul(10_000).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber()
            : 0;

        // Enforce User / Policy Discount Limit
        if (
          u.maxDiscountPctScaled > 0 &&
          effectiveDiscPctScaled > u.maxDiscountPctScaled &&
          !hasPermission(u, 'system.override_discount_limit')
        ) {
          createNotification(req.db, {
            ruleCode: 'EXCESSIVE_DISCOUNT',
            severity: 'HIGH',
            title: `تجاوز حد الخصم المسموح بواسطة ${u.username}`,
            message: `حاول المستخدم ${u.fullName} منح خصم بنسبة ${(effectiveDiscPctScaled / 10000).toFixed(2)}% يتجاوز حده (${(u.maxDiscountPctScaled / 10000).toFixed(2)}%).`,
          });
          throw new Error(
            `نسبة الخصم الإجمالية (${(effectiveDiscPctScaled / 10000).toFixed(2)}%) تتجاوز الحد المسموح لك (${(u.maxDiscountPctScaled / 10000).toFixed(2)}%) وتحتاج لاعتماد إداري`
          );
        }

        // Pro-rate invoice discount across lines before calculating dynamic tax
        let taxTotal = 0;
        const computedFinal = computedPreTax.map((cl, idx) => {
          const shareInvDisc =
            netAfterLineDisc > 0
              ? idx === computedPreTax.length - 1
                ? invoiceDiscMinor -
                  computedPreTax
                    .slice(0, -1)
                    .reduce((a, p) => a + Math.round((invoiceDiscMinor * p.afterLineDisc) / netAfterLineDisc), 0)
                : Math.round((invoiceDiscMinor * cl.afterLineDisc) / netAfterLineDisc)
              : 0;
          const taxableLine = Math.max(0, cl.afterLineDisc - shareInvDisc);

          // Determine tax rule (from line or item default)
          let taxRuleId = cl.taxRuleId ?? null;
          if (!taxRuleId) {
            const it = queryOne<{ tax_rule_id: number | null; is_taxable: number }>(
              req.db,
              `SELECT tax_rule_id, is_taxable FROM items WHERE id = ?`,
              cl.itemId
            );
            if (it?.is_taxable === 1) taxRuleId = it.tax_rule_id;
          }

          let taxMinor = 0;
          if (taxRuleId) {
            const tr = queryOne<{ rate_pct_scaled: number; is_exempt: number; is_inclusive: number }>(
              req.db,
              `SELECT rate_pct_scaled, is_exempt, is_inclusive FROM tax_rules WHERE id = ? AND is_active = 1`,
              taxRuleId
            );
            if (tr && tr.is_exempt !== 1 && tr.rate_pct_scaled > 0) {
              taxMinor = calcPercentOfMinor(taxableLine, tr.rate_pct_scaled);
            }
          }
          taxTotal += taxMinor;
          return {
            ...cl,
            taxRuleId,
            taxMinor,
            lineTotalMinor: taxableLine + taxMinor,
          };
        });

        const taxableBaseMinor = Math.max(0, subtotal - totalDisc);
        const shippingMinor = toMinor(body.shippingCost);
        const deliveryMinor = toMinor(body.deliveryCost);
        const totalMinor = taxableBaseMinor + taxTotal + shippingMinor;

        let paidMinor = 0;
        if (body.paymentMode === 'CASH') paidMinor = totalMinor;
        if (body.paymentMode === 'PARTIAL') paidMinor = Math.min(totalMinor, toMinor(body.paidAmount));
        const remainingMinor = Math.max(0, totalMinor - paidMinor);

        const { docNo } = allocateDocNo(req.db, u.branchId, 'SALES_INVOICE', invDate);
        const now = new Date().toISOString();
        const effectiveRepId = body.salesRepId ?? cust.sales_rep_id ?? u.salesRepId ?? null;

        const invRes = execute(
          req.db,
          `INSERT INTO sales_invoices (
            doc_no, branch_id, customer_id, sales_rep_id, sales_order_id, warehouse_id,
            invoice_date, due_date, payment_mode, delivery_method, delivery_mode,
            shipping_cost_minor, delivery_cost_minor, subtotal_minor, line_discount_minor,
            invoice_discount_type, invoice_discount_value_scaled, invoice_discount_minor,
            taxable_base_minor, tax_minor, total_minor, paid_minor, remaining_minor, status,
            notes, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?)`,
          docNo, u.branchId, body.customerId, effectiveRepId, body.salesOrderId ?? null, body.warehouseId,
          invDate, dueDate, body.paymentMode, body.deliveryMethod, body.deliveryMode,
          shippingMinor, deliveryMinor, subtotal, lineDiscountSum, body.invoiceDiscountType,
          body.invoiceDiscountType === 'PERCENT' ? toScaledPct(body.invoiceDiscountValue) : toMinor(body.invoiceDiscountValue),
          invoiceDiscMinor, taxableBaseMinor, taxTotal, totalMinor, paidMinor, remainingMinor,
          body.notes ?? null, u.id, now, now
        );

        const invId = invRes.lastInsertRowid;
        for (const cl of computedFinal) {
          execute(
            req.db,
            `INSERT INTO sales_invoice_lines (
              sales_invoice_id, item_id, book_edition_id, uom_id, qty_scaled, qty_base_scaled,
              unit_price_minor, discount_type, discount_value_scaled, discount_minor,
              tax_rule_id, tax_minor, line_total_minor
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            invId, cl.itemId, cl.bookEditionId, cl.uomId, cl.qtyScaled, cl.qtyBaseScaled,
            cl.priceMinor, cl.discountType,
            cl.discountType === 'PERCENT' ? toScaledPct(cl.discountValue) : toMinor(cl.discountValue),
            cl.discMinor, cl.taxRuleId, cl.taxMinor, cl.lineTotalMinor
          );
        }

        if (body.postImmediately) {
          postSalesInvoiceInternal(req.db, invId, u.id, body.treasuryId ?? null);
        }

        const created = queryOne<Record<string, unknown>>(req.db, `SELECT * FROM sales_invoices WHERE id = ?`, invId)!;
        return { status: 201, body: stripSensitiveCostFields(u, created) };
      });
    });

    if (res) return reply.send(res);
  });

  app.post('/api/sales-invoices/:id/post', { preHandler: requirePermission('sales.post') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const treasuryId = (req.body as { treasuryId?: number } | undefined)?.treasuryId ?? null;
    try {
      withTransaction(req.db, () => postSalesInvoiceInternal(req.db, id, req.authUser!.id, treasuryId));
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'تعذر ترحيل الفاتورة' });
    }
  });

  app.delete('/api/sales-invoices/:id', { preHandler: requirePermission('sales.delete_draft') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const row = queryOne<{ status: string }>(req.db, `SELECT status FROM sales_invoices WHERE id = ?`, id);
    if (!row) return reply.code(404).send({ error: 'الفاتورة غير موجودة' });
    if (row.status !== 'DRAFT') {
      return reply.code(403).send({ error: 'لا يُسمح بحذف الفواتير المعتمدة أو المرحلة نهائيًا' });
    }
    execute(req.db, `DELETE FROM sales_invoices WHERE id = ?`, id);
    return { ok: true };
  });

  // ---------------- DELIVERY NOTES (PARTIAL / BATCH / MULTI-WAREHOUSE) ----------------
  app.get('/api/delivery-notes', { preHandler: requireAuth }, async (req) => {
    const rows = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT dn.*, c.name AS customer_name, si.doc_no AS invoice_doc_no
       FROM delivery_notes dn
       JOIN customers c ON c.id = dn.customer_id
       LEFT JOIN sales_invoices si ON si.id = dn.sales_invoice_id
       ORDER BY dn.id DESC`
    );
    return rows.map((r) => ({
      ...r,
      lines: queryAll(
        req.db,
        `SELECT dnl.*, w.name AS warehouse_name, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name
         FROM delivery_note_lines dnl
         JOIN warehouses w ON w.id = dnl.warehouse_id
         JOIN items i ON i.id = dnl.item_id
         JOIN units_of_measure u ON u.id = dnl.uom_id
         WHERE dnl.delivery_note_id = ?`,
        Number(r.id)
      ),
    }));
  });

  app.post('/api/delivery-notes', { preHandler: requirePermission('sales.post') }, async (req, reply) => {
    const schema = z.object({
      customerId: z.number().int().positive(),
      salesInvoiceId: z.number().int().positive().nullable().optional(),
      salesOrderId: z.number().int().positive().nullable().optional(),
      deliveryDate: z.string().optional(),
      deliveryMethod: z.enum(['REP', 'COMPANY_TRUCK', 'SHIPPING_CO', 'PICKUP']).default('COMPANY_TRUCK'),
      carrierName: z.string().optional(),
      salesRepId: z.number().int().positive().nullable().optional(),
      shippingCost: z.union([z.number(), z.string()]).default(0),
      deliveryCost: z.union([z.number(), z.string()]).default(0),
      treasuryId: z.number().int().positive().nullable().optional(),
      notes: z.string().optional(),
      lines: z.array(z.object({
        warehouseId: z.number().int().positive(),
        salesInvoiceLineId: z.number().int().positive().nullable().optional(),
        itemId: z.number().int().positive(),
        uomId: z.number().int().positive(),
        qtyDelivered: z.union([z.number(), z.string()]),
      })).min(1),
    });
    const body = schema.parse(req.body);

    const out = withTransaction(req.db, () => {
      const dDate = body.deliveryDate ?? todayInTimezone();
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'DELIVERY_NOTE', dDate);
      const now = new Date().toISOString();
      const shippingMinor = toMinor(body.shippingCost);
      const deliveryCostMinor = toMinor(body.deliveryCost);

      const dnRes = execute(
        req.db,
        `INSERT INTO delivery_notes (
          doc_no, branch_id, customer_id, sales_invoice_id, sales_order_id, delivery_date,
          delivery_method, carrier_name, sales_rep_id, shipping_cost_minor, delivery_cost_minor,
          status, notes, created_by, posted_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?, ?, ?)`,
        docNo, req.authUser!.branchId, body.customerId, body.salesInvoiceId ?? null, body.salesOrderId ?? null,
        dDate, body.deliveryMethod, body.carrierName ?? null, body.salesRepId ?? null,
        shippingMinor, deliveryCostMinor, body.notes ?? null, req.authUser!.id, now, now
      );
      const dnId = dnRes.lastInsertRowid;

      // Group lines by warehouse so multi-warehouse delivery works cleanly
      const byWh = new Map<number, typeof body.lines>();
      for (const l of body.lines) {
        const list = byWh.get(l.warehouseId) ?? [];
        list.push(l);
        byWh.set(l.warehouseId, list);
      }

      let totalCogs = 0;
      const cogsAcc = getSystemAccountId(req.db, 'COGS');
      const jeLines: Array<{ accountId: number; debitMinor?: number; creditMinor?: number; description?: string }> = [];
      let lastStkId: number | null = null;

      for (const [whId, whLines] of byWh.entries()) {
        const mov = postStockMovement(req.db, {
          branchId: req.authUser!.branchId,
          docType: 'ISSUE',
          docDate: dDate,
          fromWarehouseId: whId,
          refDocType: 'DELIVERY_NOTE',
          refDocId: dnId,
          notes: `إذن تسليم ${docNo}`,
          userId: req.authUser!.id,
          lines: whLines.map((wl) => ({
            itemId: wl.itemId,
            uomId: wl.uomId,
            qtyUomScaled: toScaledQty(wl.qtyDelivered),
          })),
        });
        lastStkId = mov.stockTransactionId;
        totalCogs += mov.totalValueMinor;

        const whRow = queryOne<{ inventory_account_id: number }>(req.db, `SELECT inventory_account_id FROM warehouses WHERE id = ?`, whId)!;
        if (mov.totalValueMinor > 0) {
          jeLines.push({
            accountId: whRow.inventory_account_id,
            creditMinor: mov.totalValueMinor,
            description: `صرف مخزني إذن تسليم ${docNo}`,
          });
        }

        whLines.forEach((wl, idx) => {
          const qtyScaled = toScaledQty(wl.qtyDelivered);
          const costInfo = mov.lineCosts[idx];
          let orderedQty = qtyScaled;
          if (wl.salesInvoiceLineId) {
            const sil = queryOne<{ qty_scaled: number; delivered_qty_scaled: number }>(
              req.db,
              `SELECT qty_scaled, delivered_qty_scaled FROM sales_invoice_lines WHERE id = ?`,
              wl.salesInvoiceLineId
            );
            if (sil) {
              orderedQty = sil.qty_scaled;
              if (sil.delivered_qty_scaled + qtyScaled > sil.qty_scaled) {
                throw new Error('الكمية المسلمة تتجاوز الكمية المتبقية في بند الفاتورة');
              }
              execute(
                req.db,
                `UPDATE sales_invoice_lines SET delivered_qty_scaled = delivered_qty_scaled + ?, unit_cost_minor = ?, line_cogs_minor = line_cogs_minor + ? WHERE id = ?`,
                qtyScaled,
                costInfo?.unitCostMinor ?? 0,
                costInfo?.totalCostMinor ?? 0,
                wl.salesInvoiceLineId
              );
            }
          }

          execute(
            req.db,
            `INSERT INTO delivery_note_lines (
              delivery_note_id, warehouse_id, sales_invoice_line_id, item_id, uom_id,
              qty_ordered_scaled, qty_delivered_scaled, unit_cost_minor, line_cogs_minor
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            dnId, whId, wl.salesInvoiceLineId ?? null, wl.itemId, wl.uomId,
            orderedQty, qtyScaled, costInfo?.unitCostMinor ?? 0, costInfo?.totalCostMinor ?? 0
          );
        });
      }

      if (totalCogs > 0) {
        jeLines.unshift({
          accountId: cogsAcc,
          debitMinor: totalCogs,
          description: `تكلفة مبيعات إذن تسليم ${docNo}`,
        });
      }

      // Record delivery/transport expense if > 0 (from chosen treasury if provided, else accrued)
      if (deliveryCostMinor > 0) {
        jeLines.push({
          accountId: getSystemAccountId(req.db, 'DELIVERY_EXPENSE'),
          debitMinor: deliveryCostMinor,
          description: `مصروف نقل وتوصيل ${docNo}`,
        });
        if (body.treasuryId) {
          const tr = queryOne<{ id: number; account_id: number; name: string }>(
            req.db,
            `SELECT id, account_id, name FROM treasuries WHERE id = ?`,
            body.treasuryId
          );
          if (!tr) throw new Error('الخزينة المحددة لصرف مصروف التوصيل غير موجودة');
          jeLines.push({
            accountId: tr.account_id,
            creditMinor: deliveryCostMinor,
            description: `صرف مصروف توصيل ${docNo} من ${tr.name}`,
          });
          execute(
            req.db,
            `UPDATE treasuries SET current_balance_minor = current_balance_minor - ? WHERE id = ?`,
            deliveryCostMinor,
            tr.id
          );
        } else {
          jeLines.push({
            accountId: getSystemAccountId(req.db, 'ACCRUED_EXPENSES'),
            creditMinor: deliveryCostMinor,
            description: `مصروف توصيل مستحق ${docNo}`,
          });
        }
      }

      let cogsJeId: number | null = null;
      if (jeLines.length >= 2) {
        const je = createJournalEntry(req.db, {
          branchId: req.authUser!.branchId,
          entryDate: dDate,
          entryType: 'AUTO',
          sourceDocType: 'DELIVERY_NOTE',
          sourceDocId: dnId,
          description: `قيد تسليم وتكلفة بضاعة ${docNo}`,
          createdBy: req.authUser!.id,
          lines: jeLines,
        });
        cogsJeId = je.id;
      }

      execute(
        req.db,
        `UPDATE delivery_notes SET stock_transaction_id = ?, cogs_journal_entry_id = ? WHERE id = ?`,
        lastStkId,
        cogsJeId,
        dnId
      );

      if (body.salesInvoiceId) {
        execute(
          req.db,
          `UPDATE sales_invoices SET cogs_minor = cogs_minor + ? WHERE id = ?`,
          totalCogs,
          body.salesInvoiceId
        );
      }

      return { id: dnId, docNo, totalCogsMinor: totalCogs };
    });

    return reply.code(201).send(out);
  });

  // ---------------- SALES RETURNS ----------------
  app.get('/api/sales-returns', { preHandler: requireAuth }, async (req) => {
    return queryAll(
      req.db,
      `SELECT sr.*, c.name AS customer_name, si.doc_no AS invoice_doc_no, w.name AS warehouse_name
       FROM sales_returns sr
       JOIN customers c ON c.id = sr.customer_id
       JOIN sales_invoices si ON si.id = sr.sales_invoice_id
       JOIN warehouses w ON w.id = sr.warehouse_id
       ORDER BY sr.id DESC`
    );
  });

  app.post('/api/sales-returns', { preHandler: requirePermission('sales.post') }, async (req, reply) => {
    const schema = z.object({
      salesInvoiceId: z.number().int().positive(),
      warehouseId: z.number().int().positive(),
      returnDate: z.string().optional(),
      reason: z.string().min(2),
      lines: z.array(z.object({
        salesInvoiceLineId: z.number().int().positive().nullable().optional(),
        itemId: z.number().int().positive(),
        uomId: z.number().int().positive(),
        qty: z.union([z.number(), z.string()]),
        unitPrice: z.union([z.number(), z.string()]),
        taxRuleId: z.number().int().positive().nullable().optional(),
      })).min(1),
    });
    const body = schema.parse(req.body);

    const origInv = queryOne<{
      id: number;
      doc_no: string;
      customer_id: number;
      sales_rep_id: number | null;
      status: string;
    }>(req.db, `SELECT id, doc_no, customer_id, sales_rep_id, status FROM sales_invoices WHERE id = ?`, body.salesInvoiceId);
    if (!origInv || origInv.status !== 'POSTED') {
      return reply.code(400).send({ error: 'لا يمكن عمل مرتجع إلا على فاتورة مبيعات مرحلة' });
    }

    const out = withTransaction(req.db, () => {
      const rDate = body.returnDate ?? todayInTimezone();
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'SALES_RETURN', rDate);
      const now = new Date().toISOString();

      let subtotal = 0;
      let taxTotal = 0;
      let totalCogsRev = 0;

      const computed = body.lines.map((l) => {
        const qtyScaled = toScaledQty(l.qty);
        const priceMinor = toMinor(l.unitPrice);
        const net = calcLineAmountMinor(qtyScaled, priceMinor);
        let tax = 0;
        if (l.taxRuleId) {
          const tr = queryOne<{ rate_pct_scaled: number; is_exempt: number }>(req.db, `SELECT rate_pct_scaled, is_exempt FROM tax_rules WHERE id = ?`, l.taxRuleId);
          if (tr && tr.is_exempt !== 1) tax = calcPercentOfMinor(net, tr.rate_pct_scaled);
        }
        let unitCost = 0;
        if (l.salesInvoiceLineId) {
          const sil = queryOne<{ unit_cost_minor: number; qty_scaled: number; returned_qty_scaled: number }>(
            req.db,
            `SELECT unit_cost_minor, qty_scaled, returned_qty_scaled FROM sales_invoice_lines WHERE id = ?`,
            l.salesInvoiceLineId
          );
          if (sil) {
            if (sil.returned_qty_scaled + qtyScaled > sil.qty_scaled) {
              throw new Error('الكمية المرتجعة تتجاوز الكمية المباعة في الفاتورة');
            }
            unitCost = sil.unit_cost_minor;
            execute(
              req.db,
              `UPDATE sales_invoice_lines SET returned_qty_scaled = returned_qty_scaled + ? WHERE id = ?`,
              qtyScaled,
              l.salesInvoiceLineId
            );
          }
        }
        if (unitCost === 0) {
          const bal = queryOne<{ avg_cost_minor: number }>(
            req.db,
            `SELECT avg_cost_minor FROM warehouse_balances WHERE item_id = ? AND avg_cost_minor > 0 LIMIT 1`,
            l.itemId
          );
          unitCost = bal?.avg_cost_minor ?? 0;
        }
        const qtyBase = toBaseQtyScaled(req.db, l.itemId, l.uomId, qtyScaled);
        const lineCogs = d(qtyBase).div(QTY_SCALE).mul(d(unitCost)).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();

        subtotal += net;
        taxTotal += tax;
        totalCogsRev += lineCogs;
        return { ...l, qtyScaled, priceMinor, tax, lineTotal: net + tax, unitCost, lineCogs };
      });

      const totalMinor = subtotal + taxTotal;
      const srRes = execute(
        req.db,
        `INSERT INTO sales_returns (
          doc_no, branch_id, sales_invoice_id, customer_id, sales_rep_id, warehouse_id,
          return_date, subtotal_minor, tax_minor, total_minor, cogs_reversed_minor,
          status, reason, created_by, posted_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?, ?, ?)`,
        docNo, req.authUser!.branchId, origInv.id, origInv.customer_id, origInv.sales_rep_id, body.warehouseId,
        rDate, subtotal, taxTotal, totalMinor, totalCogsRev, body.reason, req.authUser!.id, now, now
      );
      const srId = srRes.lastInsertRowid;

      for (const cl of computed) {
        execute(
          req.db,
          `INSERT INTO sales_return_lines (
            sales_return_id, sales_invoice_line_id, item_id, uom_id, qty_scaled, unit_price_minor,
            tax_rule_id, tax_minor, line_total_minor, unit_cost_minor, line_cogs_minor
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          srId, cl.salesInvoiceLineId ?? null, cl.itemId, cl.uomId, cl.qtyScaled, cl.priceMinor,
          cl.taxRuleId ?? null, cl.tax, cl.lineTotal, cl.unitCost, cl.lineCogs
        );
      }

      const mov = postStockMovement(req.db, {
        branchId: req.authUser!.branchId,
        docType: 'RETURN_IN',
        docDate: rDate,
        toWarehouseId: body.warehouseId,
        refDocType: 'SALES_RETURN',
        refDocId: srId,
        notes: `مرتجع مبيعات ${docNo} للفاتورة ${origInv.doc_no}`,
        userId: req.authUser!.id,
        lines: computed.map((c) => ({
          itemId: c.itemId,
          uomId: c.uomId,
          qtyUomScaled: c.qtyScaled,
          unitCostMinor: c.unitCost,
        })),
      });

      const arAcc = getSystemAccountId(req.db, 'AR_CONTROL');
      const salesRetAcc = getSystemAccountId(req.db, 'SALES_RETURN');
      const vatOut = getSystemAccountId(req.db, 'VAT_OUTPUT');
      const cogsAcc = getSystemAccountId(req.db, 'COGS');
      const whRow = queryOne<{ inventory_account_id: number }>(req.db, `SELECT inventory_account_id FROM warehouses WHERE id = ?`, body.warehouseId)!;

      const jeLines: Array<{
        accountId: number;
        partyType?: 'CUSTOMER';
        partyId?: number;
        debitMinor?: number;
        creditMinor?: number;
        description?: string;
      }> = [
        { accountId: salesRetAcc, debitMinor: subtotal, description: `مردود مبيعات ${docNo}` },
        { accountId: arAcc, partyType: 'CUSTOMER', partyId: origInv.customer_id, creditMinor: totalMinor, description: `تخفيض ذمة العميل ${docNo}` },
      ];
      if (taxTotal > 0) {
        jeLines.push({ accountId: vatOut, debitMinor: taxTotal, description: `عكس ضريبة مخرجات ${docNo}` });
      }
      if (mov.totalValueMinor > 0) {
        jeLines.push({ accountId: whRow.inventory_account_id, debitMinor: mov.totalValueMinor, description: `إعادة مخزون مرتجع ${docNo}` });
        jeLines.push({ accountId: cogsAcc, creditMinor: mov.totalValueMinor, description: `عكس تكلفة بضاعة مرتجعة ${docNo}` });
      }

      const je = createJournalEntry(req.db, {
        branchId: req.authUser!.branchId,
        entryDate: rDate,
        entryType: 'AUTO',
        sourceDocType: 'SALES_RETURN',
        sourceDocId: srId,
        description: `مرتجع مبيعات ${docNo} على الفاتورة ${origInv.doc_no}`,
        createdBy: req.authUser!.id,
        lines: jeLines,
      });

      execute(req.db, `UPDATE sales_returns SET journal_entry_id = ?, stock_transaction_id = ? WHERE id = ?`, je.id, mov.stockTransactionId, srId);
      execute(req.db, `UPDATE sales_invoices SET remaining_minor = MAX(0, remaining_minor - ?) WHERE id = ?`, totalMinor, origInv.id);

      // Recalculate rep commission cleanly preserving history
      adjustCommissionForInvoiceReversalOrReturn(req.db, {
        salesInvoiceId: origInv.id,
        adjustmentType: 'SALES_RETURN',
        sourceDocId: srId,
        reversedBaseMinor: subtotal,
        reason: `تسوية عمولة لمرتجع مبيعات ${docNo} على الفاتورة ${origInv.doc_no}`,
      });

      return { id: srId, docNo, totalMinor, cogsReversedMinor: mov.totalValueMinor, journalEntryId: je.id };
    });

    return reply.code(201).send(out);
  });
}

function postSalesInvoiceInternal(
  db: Parameters<typeof createJournalEntry>[0],
  invoiceId: number,
  userId: number,
  overrideTreasuryId: number | null
): void {
  const inv = queryOne<{
    id: number;
    doc_no: string;
    branch_id: number;
    customer_id: number;
    sales_rep_id: number | null;
    sales_order_id: number | null;
    warehouse_id: number;
    invoice_date: string;
    due_date: string;
    payment_mode: string;
    delivery_mode: string;
    shipping_cost_minor: number;
    delivery_cost_minor: number;
    subtotal_minor: number;
    line_discount_minor: number;
    invoice_discount_minor: number;
    taxable_base_minor: number;
    tax_minor: number;
    total_minor: number;
    paid_minor: number;
    status: string;
  }>(db, `SELECT * FROM sales_invoices WHERE id = ?`, invoiceId);

  if (!inv) throw new Error('فاتورة المبيعات غير موجودة');
  if (inv.status !== 'DRAFT' && inv.status !== 'APPROVED') {
    throw new Error('لا يمكن ترحيل فاتورة تم ترحيلها أو إلغاؤها مسبقًا');
  }

  const lines = queryAll<{
    id: number;
    item_id: number;
    book_edition_id: number | null;
    uom_id: number;
    qty_scaled: number;
    qty_base_scaled: number;
  }>(db, `SELECT * FROM sales_invoice_lines WHERE sales_invoice_id = ?`, invoiceId);
  if (lines.length === 0) throw new Error('لا يمكن اعتماد فاتورة بدون أصناف');

  // If linked to a Sales Order, release active reservations before issuing stock
  if (inv.sales_order_id) {
    releaseStockReservations(db, 'SALES_ORDER', inv.sales_order_id, 'CONSUMED');
  }

  const arAcc = getSystemAccountId(db, 'AR_CONTROL');
  const salesRevAcc = getSystemAccountId(db, 'SALES_REV');
  const vatOutAcc = getSystemAccountId(db, 'VAT_OUTPUT');
  const salesDiscAcc = getSystemAccountId(db, 'SALES_DISCOUNT');
  const cogsAcc = getSystemAccountId(db, 'COGS');

  // Revenue & AR Journal Entry
  const totalDiscount = inv.line_discount_minor + inv.invoice_discount_minor;
  const revJeLines: Array<{
    accountId: number;
    partyType?: 'CUSTOMER';
    partyId?: number;
    debitMinor?: number;
    creditMinor?: number;
    dueDate?: string;
    description?: string;
  }> = [
    {
      accountId: arAcc,
      partyType: 'CUSTOMER',
      partyId: inv.customer_id,
      debitMinor: inv.total_minor,
      dueDate: inv.due_date,
      description: `مديونية فاتورة مبيعات ${inv.doc_no}`,
    },
    {
      accountId: salesRevAcc,
      creditMinor: inv.subtotal_minor + inv.shipping_cost_minor,
      description: `إيراد مبيعات فاتورة ${inv.doc_no}`,
    },
  ];
  if (totalDiscount > 0) {
    revJeLines.push({
      accountId: salesDiscAcc,
      debitMinor: totalDiscount,
      description: `خصم مسموح به فاتورة ${inv.doc_no}`,
    });
  }
  if (inv.tax_minor > 0) {
    revJeLines.push({
      accountId: vatOutAcc,
      creditMinor: inv.tax_minor,
      description: `ضريبة قيمة مضافة مخرجات ${inv.doc_no}`,
    });
  }

  const revJe = createJournalEntry(db, {
    branchId: inv.branch_id,
    entryDate: inv.invoice_date,
    entryType: 'AUTO',
    sourceDocType: 'SALES_INVOICE',
    sourceDocId: inv.id,
    description: `فاتورة مبيعات ${inv.doc_no}`,
    createdBy: userId,
    lines: revJeLines,
  });

  let stockTxId: number | null = null;
  let cogsJeId: number | null = null;
  let totalCogsMinor = 0;

  if (inv.delivery_mode === 'IMMEDIATE') {
    const mov = postStockMovement(db, {
      branchId: inv.branch_id,
      docType: 'ISSUE',
      docDate: inv.invoice_date,
      fromWarehouseId: inv.warehouse_id,
      refDocType: 'SALES_INVOICE',
      refDocId: inv.id,
      notes: `صرف مبيعات فوري فاتورة ${inv.doc_no}`,
      userId,
      lines: lines.map((l) => ({
        itemId: l.item_id,
        bookEditionId: l.book_edition_id,
        uomId: l.uom_id,
        qtyUomScaled: l.qty_scaled,
      })),
    });
    stockTxId = mov.stockTransactionId;
    totalCogsMinor = mov.totalValueMinor;

    lines.forEach((l, idx) => {
      const c = mov.lineCosts[idx];
      execute(
        db,
        `UPDATE sales_invoice_lines SET delivered_qty_scaled = ?, unit_cost_minor = ?, line_cogs_minor = ? WHERE id = ?`,
        l.qty_scaled,
        c?.unitCostMinor ?? 0,
        c?.totalCostMinor ?? 0,
        l.id
      );
    });

    if (totalCogsMinor > 0) {
      const whRow = queryOne<{ inventory_account_id: number }>(
        db,
        `SELECT inventory_account_id FROM warehouses WHERE id = ?`,
        inv.warehouse_id
      )!;
      const cogsJe = createJournalEntry(db, {
        branchId: inv.branch_id,
        entryDate: inv.invoice_date,
        entryType: 'AUTO',
        sourceDocType: 'SALES_INVOICE_COGS',
        sourceDocId: inv.id,
        description: `إثبات تكلفة بضاعة مباعة فاتورة ${inv.doc_no}`,
        createdBy: userId,
        lines: [
          { accountId: cogsAcc, debitMinor: totalCogsMinor, description: `تكلفة مبيعات ${inv.doc_no}` },
          { accountId: whRow.inventory_account_id, creditMinor: totalCogsMinor, description: `منصرف مخزني ${inv.doc_no}` },
        ],
      });
      cogsJeId = cogsJe.id;
    }
  }

  const now = new Date().toISOString();
  execute(
    db,
    `UPDATE sales_invoices
     SET status = 'POSTED', journal_entry_id = ?, cogs_journal_entry_id = ?, stock_transaction_id = ?,
         cogs_minor = ?, approved_by = ?, approved_at = ?, posted_at = ?, updated_at = ?
     WHERE id = ?`,
    revJe.id,
    cogsJeId,
    stockTxId,
    totalCogsMinor,
    userId,
    now,
    now,
    now,
    inv.id
  );

  // If CASH or PARTIAL paid immediately at counter/treasury, create direct receipt voucher
  if (inv.paid_minor > 0) {
    const treasury = overrideTreasuryId
      ? queryOne<{ id: number; account_id: number }>(db, `SELECT id, account_id FROM treasuries WHERE id = ?`, overrideTreasuryId)
      : queryOne<{ id: number; account_id: number }>(db, `SELECT id, account_id FROM treasuries WHERE treasury_type = 'CASH_SAFE' ORDER BY id ASC LIMIT 1`);
    if (!treasury) throw new Error('لا توجد خزينة لاستلام السداد النقدي المباشر');

    const { docNo: rvNo } = allocateDocNo(db, inv.branch_id, 'RECEIPT_VOUCHER', inv.invoice_date);
    const rvJe = createJournalEntry(db, {
      branchId: inv.branch_id,
      entryDate: inv.invoice_date,
      entryType: 'AUTO',
      sourceDocType: 'RECEIPT_VOUCHER',
      description: `تحصيل مباشر على فاتورة ${inv.doc_no} بسند ${rvNo}`,
      createdBy: userId,
      lines: [
        { accountId: treasury.account_id, debitMinor: inv.paid_minor, description: `توريد خزينة ${rvNo}` },
        { accountId: arAcc, partyType: 'CUSTOMER', partyId: inv.customer_id, creditMinor: inv.paid_minor, description: `سداد العميل ${inv.doc_no}` },
      ],
    });
    execute(
      db,
      `INSERT INTO receipt_vouchers (
        doc_no, branch_id, receipt_date, customer_id, sales_rep_id, sales_invoice_id,
        amount_minor, payment_method, allocation_type, target_type, treasury_id, custody_status,
        journal_entry_id, description, status, created_by, approved_by, posted_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'CASH', ?, 'TREASURY_DIRECT', ?, 'DIRECT_DEPOSITED', ?, ?, 'POSTED', ?, ?, ?, ?)`,
      rvNo, inv.branch_id, inv.invoice_date, inv.customer_id, inv.sales_rep_id, inv.id,
      inv.paid_minor, inv.paid_minor >= inv.total_minor ? 'FULL' : 'PARTIAL', treasury.id,
      rvJe.id, `تحصيل مباشر فاتورة ${inv.doc_no}`, userId, userId, now, now
    );
    execute(db, `UPDATE treasuries SET current_balance_minor = current_balance_minor + ? WHERE id = ?`, inv.paid_minor, treasury.id);
  }

  // Evaluate sales rep commission automatically
  evaluateCommissionForPostedSalesInvoice(db, inv.id);
}
