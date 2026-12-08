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
  toScaledQty,
  todayInTimezone,
} from '@print-master/shared';
import { writeAuditLog } from '../../core/audit.js';
import { executeIdempotent } from '../../core/idempotency.js';
import { requireAuth, requirePermission } from '../../core/security.js';
import { allocateDocNo } from '../../core/sequences.js';
import { execute, queryAll, queryOne, withTransaction } from '../../db/connection.js';
import { createJournalEntry, getSystemAccountId } from '../../engines/accounting.engine.js';
import { postStockMovement, toBaseQtyScaled } from '../../engines/inventory.engine.js';
import { createNotification } from '../../engines/notifications.engine.js';

export async function purchasingRoutes(app: FastifyInstance): Promise<void> {
  // ---------------- PURCHASE REQUESTS ----------------
  app.get('/api/purchase-requests', { preHandler: requireAuth }, async (req) => {
    const rows = queryAll<Record<string, unknown>>(req.db, `SELECT * FROM purchase_requests ORDER BY id DESC`);
    return rows.map((r) => ({
      ...r,
      lines: queryAll(
        req.db,
        `SELECT prl.*, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name
         FROM purchase_request_lines prl
         JOIN items i ON i.id = prl.item_id JOIN units_of_measure u ON u.id = prl.uom_id
         WHERE prl.purchase_request_id = ?`,
        Number(r.id)
      ),
    }));
  });

  app.post('/api/purchase-requests', { preHandler: requirePermission('purchases.create') }, async (req, reply) => {
    const schema = z.object({
      requestDate: z.string().optional(),
      neededByDate: z.string().optional(),
      department: z.string().optional(),
      notes: z.string().optional(),
      lines: z.array(z.object({ itemId: z.number().int().positive(), uomId: z.number().int().positive(), qty: z.union([z.number(), z.string()]), notes: z.string().optional() })).min(1),
    });
    const body = schema.parse(req.body);
    const out = withTransaction(req.db, () => {
      const date = body.requestDate ?? todayInTimezone();
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'PURCHASE_REQUEST', date);
      const res = execute(
        req.db,
        `INSERT INTO purchase_requests (doc_no, branch_id, request_date, needed_by_date, department, status, notes, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?)`,
        docNo, req.authUser!.branchId, date, body.neededByDate ?? null, body.department ?? null, body.notes ?? null, req.authUser!.id, new Date().toISOString()
      );
      for (const l of body.lines) {
        execute(
          req.db,
          `INSERT INTO purchase_request_lines (purchase_request_id, item_id, uom_id, qty_scaled, notes) VALUES (?, ?, ?, ?, ?)`,
          res.lastInsertRowid, l.itemId, l.uomId, toScaledQty(l.qty), l.notes ?? null
        );
      }
      return { id: res.lastInsertRowid, docNo };
    });
    return reply.code(201).send(out);
  });

  app.post('/api/purchase-requests/:id/approve', { preHandler: requirePermission('purchases.approve') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    execute(
      req.db,
      `UPDATE purchase_requests SET status = 'APPROVED', approved_by = ?, approved_at = ? WHERE id = ? AND status = 'DRAFT'`,
      req.authUser!.id,
      new Date().toISOString(),
      id
    );
    return { ok: true };
  });

  // ---------------- RFQs & SUPPLIER COMPARISON ----------------
  app.get('/api/rfqs', { preHandler: requireAuth }, async (req) => {
    const rfqs = queryAll<Record<string, unknown>>(req.db, `SELECT * FROM rfqs ORDER BY id DESC`);
    return rfqs.map((rfq) => ({
      ...rfq,
      quotes: queryAll(
        req.db,
        `SELECT q.*, s.name AS supplier_name FROM rfq_quotes q JOIN suppliers s ON s.id = q.supplier_id WHERE q.rfq_id = ? ORDER BY q.total_minor ASC`,
        Number(rfq.id)
      ).map((q: Record<string, unknown>) => ({
        ...q,
        lines: queryAll(req.db, `SELECT ql.*, i.name AS item_name FROM rfq_quote_lines ql JOIN items i ON i.id = ql.item_id WHERE ql.rfq_quote_id = ?`, Number(q.id)),
      })),
    }));
  });

  app.post('/api/rfqs', { preHandler: requirePermission('purchases.create') }, async (req, reply) => {
    const schema = z.object({
      rfqDate: z.string().optional(),
      purchaseRequestId: z.number().int().positive().nullable().optional(),
      notes: z.string().optional(),
    });
    const body = schema.parse(req.body);
    const dte = body.rfqDate ?? todayInTimezone();
    const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'RFQ', dte);
    const res = execute(
      req.db,
      `INSERT INTO rfqs (doc_no, branch_id, rfq_date, purchase_request_id, status, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, 'OPEN', ?, ?, ?)`,
      docNo, req.authUser!.branchId, dte, body.purchaseRequestId ?? null, body.notes ?? null, req.authUser!.id, new Date().toISOString()
    );
    return reply.code(201).send({ id: res.lastInsertRowid, docNo });
  });

  app.post('/api/rfqs/:id/quotes', { preHandler: requirePermission('purchases.create') }, async (req, reply) => {
    const rfqId = Number((req.params as { id: string }).id);
    const schema = z.object({
      supplierId: z.number().int().positive(),
      quoteDate: z.string().optional(),
      deliveryDays: z.number().int().min(0).default(3),
      notes: z.string().optional(),
      lines: z.array(z.object({ itemId: z.number().int().positive(), uomId: z.number().int().positive(), qty: z.union([z.number(), z.string()]), unitPrice: z.union([z.number(), z.string()]) })).min(1),
    });
    const body = schema.parse(req.body);
    const quoteId = withTransaction(req.db, () => {
      let total = 0;
      const computed = body.lines.map((l) => {
        const qtyScaled = toScaledQty(l.qty);
        const priceMinor = toMinor(l.unitPrice);
        const lineTotal = calcLineAmountMinor(qtyScaled, priceMinor);
        total += lineTotal;
        return { ...l, qtyScaled, priceMinor, lineTotal };
      });
      const qRes = execute(
        req.db,
        `INSERT INTO rfq_quotes (rfq_id, supplier_id, quote_date, total_minor, delivery_days, is_selected, notes)
         VALUES (?, ?, ?, ?, ?, 0, ?)`,
        rfqId, body.supplierId, body.quoteDate ?? todayInTimezone(), total, body.deliveryDays, body.notes ?? null
      );
      for (const cl of computed) {
        execute(
          req.db,
          `INSERT INTO rfq_quote_lines (rfq_quote_id, item_id, uom_id, qty_scaled, unit_price_minor, line_total_minor)
           VALUES (?, ?, ?, ?, ?, ?)`,
          qRes.lastInsertRowid, cl.itemId, cl.uomId, cl.qtyScaled, cl.priceMinor, cl.lineTotal
        );
      }
      execute(req.db, `UPDATE rfqs SET status = 'EVALUATED' WHERE id = ?`, rfqId);
      return qRes.lastInsertRowid;
    });
    return reply.code(201).send({ id: quoteId });
  });

  app.post('/api/rfqs/:id/award/:quoteId', { preHandler: requirePermission('purchases.approve') }, async (req) => {
    const rfqId = Number((req.params as { id: string; quoteId: string }).id);
    const quoteId = Number((req.params as { id: string; quoteId: string }).quoteId);
    withTransaction(req.db, () => {
      execute(req.db, `UPDATE rfq_quotes SET is_selected = 0 WHERE rfq_id = ?`, rfqId);
      execute(req.db, `UPDATE rfq_quotes SET is_selected = 1 WHERE id = ? AND rfq_id = ?`, quoteId, rfqId);
      execute(req.db, `UPDATE rfqs SET status = 'AWARDED' WHERE id = ?`, rfqId);
    });
    return { ok: true };
  });

  // ---------------- PURCHASE ORDERS ----------------
  app.get('/api/purchase-orders', { preHandler: requireAuth }, async (req) => {
    const pos = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT po.*, s.name AS supplier_name, w.name AS warehouse_name
       FROM purchase_orders po
       JOIN suppliers s ON s.id = po.supplier_id
       JOIN warehouses w ON w.id = po.warehouse_id
       ORDER BY po.id DESC`
    );
    return pos.map((p) => ({
      ...p,
      lines: queryAll(
        req.db,
        `SELECT pol.*, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name
         FROM purchase_order_lines pol JOIN items i ON i.id = pol.item_id JOIN units_of_measure u ON u.id = pol.uom_id
         WHERE pol.purchase_order_id = ?`,
        Number(p.id)
      ),
    }));
  });

  app.post('/api/purchase-orders', { preHandler: requirePermission('purchases.create') }, async (req, reply) => {
    const schema = z.object({
      supplierId: z.number().int().positive(),
      warehouseId: z.number().int().positive(),
      orderDate: z.string().optional(),
      expectedDate: z.string().optional(),
      rfqId: z.number().int().positive().nullable().optional(),
      notes: z.string().optional(),
      lines: z.array(z.object({
        itemId: z.number().int().positive(),
        uomId: z.number().int().positive(),
        qty: z.union([z.number(), z.string()]),
        unitPrice: z.union([z.number(), z.string()]),
        discount: z.union([z.number(), z.string()]).default(0),
        taxRuleId: z.number().int().positive().nullable().optional(),
      })).min(1),
    });
    const body = schema.parse(req.body);
    const out = withTransaction(req.db, () => {
      const dte = body.orderDate ?? todayInTimezone();
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'PURCHASE_ORDER', dte);
      let subtotal = 0;
      let totalDisc = 0;
      let totalTax = 0;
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
        totalDisc += disc;
        totalTax += tax;
        return { ...l, qtyScaled, priceMinor, disc, tax, lineTotal: net + tax };
      });
      const res = execute(
        req.db,
        `INSERT INTO purchase_orders (
          doc_no, branch_id, supplier_id, rfq_id, order_date, expected_date, warehouse_id,
          subtotal_minor, discount_minor, tax_minor, total_minor, status, notes, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'APPROVED', ?, ?, ?)`,
        docNo, req.authUser!.branchId, body.supplierId, body.rfqId ?? null, dte, body.expectedDate ?? null,
        body.warehouseId, subtotal, totalDisc, totalTax, subtotal - totalDisc + totalTax,
        body.notes ?? null, req.authUser!.id, new Date().toISOString()
      );
      for (const cl of computed) {
        execute(
          req.db,
          `INSERT INTO purchase_order_lines (purchase_order_id, item_id, uom_id, qty_scaled, unit_price_minor, discount_minor, tax_rule_id, tax_minor, line_total_minor)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          res.lastInsertRowid, cl.itemId, cl.uomId, cl.qtyScaled, cl.priceMinor, cl.disc, cl.taxRuleId ?? null, cl.tax, cl.lineTotal
        );
      }
      return { id: res.lastInsertRowid, docNo };
    });
    return reply.code(201).send(out);
  });

  // ---------------- PURCHASE INVOICES ----------------
  app.get('/api/purchase-invoices', { preHandler: requireAuth }, async (req) => {
    const q = req.query as { search?: string; supplierId?: string; status?: string };
    const conds = ['1=1'];
    const params: Array<string | number> = [];
    if (q.search) {
      conds.push(`(pi.doc_no LIKE ? OR pi.supplier_invoice_no LIKE ? OR s.name LIKE ?)`);
      const like = `%${q.search.trim()}%`;
      params.push(like, like, like);
    }
    if (q.supplierId) {
      conds.push(`pi.supplier_id = ?`);
      params.push(Number(q.supplierId));
    }
    if (q.status) {
      conds.push(`pi.status = ?`);
      params.push(q.status);
    }
    const rows = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT pi.*, s.name AS supplier_name, s.code AS supplier_code, w.name AS warehouse_name
       FROM purchase_invoices pi
       JOIN suppliers s ON s.id = pi.supplier_id
       JOIN warehouses w ON w.id = pi.warehouse_id
       WHERE ${conds.join(' AND ')}
       ORDER BY pi.id DESC`,
      ...params
    );
    return rows.map((r) => ({
      ...r,
      lines: queryAll(
        req.db,
        `SELECT pil.*, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name
         FROM purchase_invoice_lines pil
         JOIN items i ON i.id = pil.item_id
         JOIN units_of_measure u ON u.id = pil.uom_id
         WHERE pil.purchase_invoice_id = ?`,
        Number(r.id)
      ),
    }));
  });

  app.post('/api/purchase-invoices', { preHandler: requirePermission('purchases.create') }, async (req, reply) => {
    const schema = z.object({
      supplierId: z.number().int().positive(),
      supplierInvoiceNo: z.string().optional(),
      purchaseOrderId: z.number().int().positive().nullable().optional(),
      warehouseId: z.number().int().positive(),
      invoiceDate: z.string().optional(),
      dueDate: z.string().optional(),
      paymentMode: z.enum(['CASH', 'CREDIT', 'PARTIAL']).default('CREDIT'),
      treasuryId: z.number().int().positive().nullable().optional(),
      paidAmount: z.union([z.number(), z.string()]).default(0),
      discount: z.union([z.number(), z.string()]).default(0),
      ackDuplicateWarning: z.boolean().default(false),
      postImmediately: z.boolean().default(true),
      notes: z.string().optional(),
      lines: z.array(z.object({
        itemId: z.number().int().positive(),
        uomId: z.number().int().positive(),
        qty: z.union([z.number(), z.string()]),
        unitPrice: z.union([z.number(), z.string()]),
        discount: z.union([z.number(), z.string()]).default(0),
        taxRuleId: z.number().int().positive().nullable().optional(),
      })).min(1),
    });
    const body = schema.parse(req.body);
    const invDate = body.invoiceDate ?? todayInTimezone();

    const sup = queryOne<{ id: number; credit_period_days: number }>(
      req.db,
      `SELECT id, credit_period_days FROM suppliers WHERE id = ?`,
      body.supplierId
    );
    if (!sup) return reply.code(404).send({ error: 'المورد غير موجود' });

    const res = executeIdempotent<Record<string, unknown>>(req.db, req, reply, () => {
      // 1. Strict check: duplicate supplier invoice number (checked inside idempotency so exact retries replay cleanly)
      if (body.supplierInvoiceNo && body.supplierInvoiceNo.trim()) {
        const dupNo = queryOne<{ id: number; doc_no: string }>(
          req.db,
          `SELECT id, doc_no FROM purchase_invoices
           WHERE supplier_id = ? AND supplier_invoice_no = ? AND status NOT IN ('CANCELLED', 'AMENDED')`,
          body.supplierId,
          body.supplierInvoiceNo.trim()
        );
        if (dupNo) {
          writeAuditLog(req.db, {
            userId: req.authUser!.id,
            action: 'DUPLICATE_SUPPLIER_INVOICE_BLOCKED',
            entityType: 'PURCHASE_INVOICE',
            docNo: dupNo.doc_no,
            reason: `Duplicate supplier invoice no: ${body.supplierInvoiceNo}`,
            severity: 'WARNING',
          });
          return {
            status: 409,
            body: {
              error: `رقم فاتورة المورد (${body.supplierInvoiceNo}) مسجل مسبقًا لنفس المورد في المستند ${dupNo.doc_no}`,
            },
          };
        }
      }

      return withTransaction(req.db, () => {
        let subtotal = 0;
        let lineDiscounts = 0;
        let taxTotal = 0;
        const computedLines = body.lines.map((l) => {
          const qtyScaled = toScaledQty(l.qty);
          const qtyBaseScaled = toBaseQtyScaled(req.db, l.itemId, l.uomId, qtyScaled);
          const priceMinor = toMinor(l.unitPrice);
          const gross = calcLineAmountMinor(qtyScaled, priceMinor);
          const disc = toMinor(l.discount);
          const net = Math.max(0, gross - disc);
          let tax = 0;
          if (l.taxRuleId) {
            const tr = queryOne<{ rate_pct_scaled: number; is_exempt: number }>(
              req.db,
              `SELECT rate_pct_scaled, is_exempt FROM tax_rules WHERE id = ?`,
              l.taxRuleId
            );
            if (tr && tr.is_exempt !== 1) tax = calcPercentOfMinor(net, tr.rate_pct_scaled);
          }
          subtotal += gross;
          lineDiscounts += disc;
          taxTotal += tax;
          return { ...l, qtyScaled, qtyBaseScaled, priceMinor, disc, net, tax, lineTotal: net + tax };
        });

        const invoiceDisc = toMinor(body.discount);
        const totalDiscount = lineDiscounts + invoiceDisc;
        const taxableBase = Math.max(0, subtotal - totalDiscount);
        const totalMinor = taxableBase + taxTotal;

        // 2. Soft/Hard warning for same (supplier + date + total)
        if (!body.ackDuplicateWarning) {
          const dupCombo = queryOne<{ id: number; doc_no: string }>(
            req.db,
            `SELECT id, doc_no FROM purchase_invoices
             WHERE supplier_id = ? AND invoice_date = ? AND total_minor = ? AND status NOT IN ('CANCELLED', 'AMENDED')`,
            body.supplierId,
            invDate,
            totalMinor
          );
          if (dupCombo) {
            return {
              status: 409,
              body: {
                warningCode: 'POTENTIAL_DUPLICATE_PURCHASE',
                error: `تحذير: توجد فاتورة مشتريات مطابقة لنفس المورد ونفس التاريخ ونفس القيمة (${dupCombo.doc_no}). أرسل تأكيد التحذير إذا كانت فاتورة جديدة فعلًا.`,
                existingDocNo: dupCombo.doc_no,
              },
            };
          }
        }

        let paidMinor = 0;
        if (body.paymentMode === 'CASH') paidMinor = totalMinor;
        if (body.paymentMode === 'PARTIAL') paidMinor = Math.min(totalMinor, toMinor(body.paidAmount));
        const remainingMinor = Math.max(0, totalMinor - paidMinor);

        const dueDate = body.dueDate ?? addDays(invDate, sup.credit_period_days || 0);
        const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'PURCHASE_INVOICE', invDate);
        const now = new Date().toISOString();

        const invRes = execute(
          req.db,
          `INSERT INTO purchase_invoices (
            doc_no, branch_id, supplier_id, supplier_invoice_no, purchase_order_id, warehouse_id,
            invoice_date, due_date, payment_mode, treasury_id, subtotal_minor, discount_minor,
            taxable_base_minor, tax_minor, total_minor, paid_minor, remaining_minor, status,
            duplicate_warning_acked, notes, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?)`,
          docNo,
          req.authUser!.branchId,
          body.supplierId,
          body.supplierInvoiceNo?.trim() || null,
          body.purchaseOrderId ?? null,
          body.warehouseId,
          invDate,
          dueDate,
          body.paymentMode,
          body.treasuryId ?? null,
          subtotal,
          totalDiscount,
          taxableBase,
          taxTotal,
          totalMinor,
          paidMinor,
          remainingMinor,
          body.ackDuplicateWarning ? 1 : 0,
          body.notes ?? null,
          req.authUser!.id,
          now,
          now
        );

        const invId = invRes.lastInsertRowid;
        for (const cl of computedLines) {
          execute(
            req.db,
            `INSERT INTO purchase_invoice_lines (
              purchase_invoice_id, item_id, uom_id, qty_scaled, qty_base_scaled,
              unit_price_minor, discount_minor, tax_rule_id, tax_minor, line_total_minor
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            invId, cl.itemId, cl.uomId, cl.qtyScaled, cl.qtyBaseScaled, cl.priceMinor, cl.disc, cl.taxRuleId ?? null, cl.tax, cl.lineTotal
          );
        }

        if (body.postImmediately) {
          postPurchaseInvoiceInternal(req.db, invId, req.authUser!.id, body.treasuryId ?? null);
        }

        return { status: 201, body: { id: invId, docNo, totalMinor, paidMinor, remainingMinor } };
      });
    });

    if (res) return reply.send(res);
  });

  app.post('/api/purchase-invoices/:id/post', { preHandler: requirePermission('purchases.post') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const treasuryId = (req.body as { treasuryId?: number } | undefined)?.treasuryId ?? null;
    try {
      withTransaction(req.db, () => postPurchaseInvoiceInternal(req.db, id, req.authUser!.id, treasuryId));
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'تعذر ترحيل الفاتورة' });
    }
  });

  app.delete('/api/purchase-invoices/:id', { preHandler: requirePermission('purchases.delete_draft') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const row = queryOne<{ status: string }>(req.db, `SELECT status FROM purchase_invoices WHERE id = ?`, id);
    if (!row) return reply.code(404).send({ error: 'الفاتورة غير موجودة' });
    if (row.status !== 'DRAFT') {
      return reply.code(403).send({ error: 'لا يُسمح بحذف الفواتير المعتمدة أو المرحلة؛ استخدم شاشة الإلغاء والتسوية الموثقة' });
    }
    execute(req.db, `DELETE FROM purchase_invoices WHERE id = ?`, id);
    return { ok: true };
  });

  // ---------------- PURCHASE RETURNS ----------------
  app.get('/api/purchase-returns', { preHandler: requireAuth }, async (req) => {
    return queryAll(
      req.db,
      `SELECT pr.*, s.name AS supplier_name, w.name AS warehouse_name
       FROM purchase_returns pr
       JOIN suppliers s ON s.id = pr.supplier_id
       JOIN warehouses w ON w.id = pr.warehouse_id
       ORDER BY pr.id DESC`
    );
  });

  app.post('/api/purchase-returns', { preHandler: requirePermission('purchases.post') }, async (req, reply) => {
    const schema = z.object({
      purchaseInvoiceId: z.number().int().positive().nullable().optional(),
      supplierId: z.number().int().positive(),
      warehouseId: z.number().int().positive(),
      returnDate: z.string().optional(),
      reason: z.string().min(2),
      lines: z.array(z.object({
        itemId: z.number().int().positive(),
        uomId: z.number().int().positive(),
        qty: z.union([z.number(), z.string()]),
        unitPrice: z.union([z.number(), z.string()]),
        taxRuleId: z.number().int().positive().nullable().optional(),
      })).min(1),
    });
    const body = schema.parse(req.body);

    const out = withTransaction(req.db, () => {
      const rDate = body.returnDate ?? todayInTimezone();
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'PURCHASE_RETURN', rDate);
      const now = new Date().toISOString();

      let subtotal = 0;
      let taxTotal = 0;
      const computed = body.lines.map((l) => {
        const qtyScaled = toScaledQty(l.qty);
        const priceMinor = toMinor(l.unitPrice);
        const net = calcLineAmountMinor(qtyScaled, priceMinor);
        let tax = 0;
        if (l.taxRuleId) {
          const tr = queryOne<{ rate_pct_scaled: number; is_exempt: number }>(req.db, `SELECT rate_pct_scaled, is_exempt FROM tax_rules WHERE id = ?`, l.taxRuleId);
          if (tr && tr.is_exempt !== 1) tax = calcPercentOfMinor(net, tr.rate_pct_scaled);
        }
        subtotal += net;
        taxTotal += tax;
        return { ...l, qtyScaled, priceMinor, tax, lineTotal: net + tax };
      });
      const totalMinor = subtotal + taxTotal;

      const prRes = execute(
        req.db,
        `INSERT INTO purchase_returns (
          doc_no, branch_id, purchase_invoice_id, supplier_id, warehouse_id, return_date,
          subtotal_minor, tax_minor, total_minor, status, reason, created_by, posted_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?, ?, ?)`,
        docNo, req.authUser!.branchId, body.purchaseInvoiceId ?? null, body.supplierId, body.warehouseId, rDate,
        subtotal, taxTotal, totalMinor, body.reason, req.authUser!.id, now, now
      );
      const prId = prRes.lastInsertRowid;

      for (const cl of computed) {
        execute(
          req.db,
          `INSERT INTO purchase_return_lines (purchase_return_id, item_id, uom_id, qty_scaled, unit_price_minor, tax_rule_id, tax_minor, line_total_minor)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          prId, cl.itemId, cl.uomId, cl.qtyScaled, cl.priceMinor, cl.taxRuleId ?? null, cl.tax, cl.lineTotal
        );
      }

      const mov = postStockMovement(req.db, {
        branchId: req.authUser!.branchId,
        docType: 'RETURN_OUT',
        docDate: rDate,
        fromWarehouseId: body.warehouseId,
        refDocType: 'PURCHASE_RETURN',
        refDocId: prId,
        notes: `مردود مشتريات ${docNo} - ${body.reason}`,
        userId: req.authUser!.id,
        lines: computed.map((c) => ({ itemId: c.itemId, uomId: c.uomId, qtyUomScaled: c.qtyScaled })),
      });

      const apAcc = getSystemAccountId(req.db, 'AP_CONTROL');
      const whRow = queryOne<{ inventory_account_id: number }>(req.db, `SELECT inventory_account_id FROM warehouses WHERE id = ?`, body.warehouseId)!;
      const vatInAcc = getSystemAccountId(req.db, 'VAT_INPUT');
      const varAcc = getSystemAccountId(req.db, 'INVENTORY_VARIANCE');

      const jeLines = [
        {
          accountId: apAcc,
          partyType: 'SUPPLIER' as const,
          partyId: body.supplierId,
          debitMinor: totalMinor,
          description: `تخفيض حساب المورد بمردود مشتريات ${docNo}`,
        },
        {
          accountId: whRow.inventory_account_id,
          creditMinor: mov.totalValueMinor,
          description: `صرف مخزني لمردود مشتريات ${docNo}`,
        },
      ];
      if (taxTotal > 0) {
        jeLines.push({ accountId: vatInAcc, creditMinor: taxTotal, description: `عكس ضريبة مدخلات ${docNo}` });
      }
      const priceDiff = subtotal - mov.totalValueMinor;
      if (priceDiff > 0) {
        jeLines.push({ accountId: varAcc, creditMinor: priceDiff, description: `فارق سعر مردود مشتريات ${docNo}` });
      } else if (priceDiff < 0) {
        jeLines.push({ accountId: varAcc, debitMinor: -priceDiff, description: `فارق تكلفة مردود مشتريات ${docNo}` } as typeof jeLines[number]);
      }

      const je = createJournalEntry(req.db, {
        branchId: req.authUser!.branchId,
        entryDate: rDate,
        entryType: 'AUTO',
        sourceDocType: 'PURCHASE_RETURN',
        sourceDocId: prId,
        description: `مردود مشتريات ${docNo}`,
        createdBy: req.authUser!.id,
        lines: jeLines,
      });

      execute(req.db, `UPDATE purchase_returns SET journal_entry_id = ?, stock_transaction_id = ? WHERE id = ?`, je.id, mov.stockTransactionId, prId);
      if (body.purchaseInvoiceId) {
        execute(
          req.db,
          `UPDATE purchase_invoices SET remaining_minor = MAX(0, remaining_minor - ?) WHERE id = ?`,
          totalMinor,
          body.purchaseInvoiceId
        );
      }

      return { id: prId, docNo, totalMinor, journalEntryId: je.id };
    });

    return reply.code(201).send(out);
  });

  // ---------------- DEBIT / CREDIT NOTES ----------------
  app.get('/api/debit-credit-notes', { preHandler: requireAuth }, async (req) => {
    return queryAll(req.db, `SELECT * FROM debit_credit_notes ORDER BY id DESC`);
  });

  app.post('/api/debit-credit-notes', { preHandler: requirePermission('accounting.post') }, async (req, reply) => {
    const schema = z.object({
      partyType: z.enum(['CUSTOMER', 'SUPPLIER']),
      partyId: z.number().int().positive(),
      noteType: z.enum(['DEBIT_NOTE', 'CREDIT_NOTE']),
      refInvoiceId: z.number().int().positive().nullable().optional(),
      noteDate: z.string().optional(),
      amount: z.union([z.number(), z.string()]),
      tax: z.union([z.number(), z.string()]).default(0),
      reason: z.string().min(2),
    });
    const body = schema.parse(req.body);
    const out = withTransaction(req.db, () => {
      const nDate = body.noteDate ?? todayInTimezone();
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'DEBIT_CREDIT_NOTE', nDate);
      const amtMinor = toMinor(body.amount);
      const taxMinor = toMinor(body.tax);
      const totalMinor = amtMinor + taxMinor;

      const arAcc = getSystemAccountId(req.db, 'AR_CONTROL');
      const apAcc = getSystemAccountId(req.db, 'AP_CONTROL');
      const salesRetAcc = getSystemAccountId(req.db, 'SALES_RETURN');
      const varAcc = getSystemAccountId(req.db, 'INVENTORY_VARIANCE');
      const vatOut = getSystemAccountId(req.db, 'VAT_OUTPUT');
      const vatIn = getSystemAccountId(req.db, 'VAT_INPUT');

      const lines = [];
      if (body.partyType === 'CUSTOMER') {
        if (body.noteType === 'CREDIT_NOTE') {
          lines.push({ accountId: salesRetAcc, debitMinor: amtMinor, description: body.reason });
          if (taxMinor > 0) lines.push({ accountId: vatOut, debitMinor: taxMinor, description: body.reason });
          lines.push({ accountId: arAcc, partyType: 'CUSTOMER' as const, partyId: body.partyId, creditMinor: totalMinor, description: body.reason });
        } else {
          lines.push({ accountId: arAcc, partyType: 'CUSTOMER' as const, partyId: body.partyId, debitMinor: totalMinor, description: body.reason });
          lines.push({ accountId: getSystemAccountId(req.db, 'SALES_REV'), creditMinor: amtMinor, description: body.reason });
          if (taxMinor > 0) lines.push({ accountId: vatOut, creditMinor: taxMinor, description: body.reason });
        }
      } else {
        if (body.noteType === 'DEBIT_NOTE') {
          lines.push({ accountId: apAcc, partyType: 'SUPPLIER' as const, partyId: body.partyId, debitMinor: totalMinor, description: body.reason });
          lines.push({ accountId: varAcc, creditMinor: amtMinor, description: body.reason });
          if (taxMinor > 0) lines.push({ accountId: vatIn, creditMinor: taxMinor, description: body.reason });
        } else {
          lines.push({ accountId: varAcc, debitMinor: amtMinor, description: body.reason });
          if (taxMinor > 0) lines.push({ accountId: vatIn, debitMinor: taxMinor, description: body.reason });
          lines.push({ accountId: apAcc, partyType: 'SUPPLIER' as const, partyId: body.partyId, creditMinor: totalMinor, description: body.reason });
        }
      }

      const res = execute(
        req.db,
        `INSERT INTO debit_credit_notes (
          doc_no, branch_id, party_type, party_id, note_type, ref_invoice_id,
          note_date, amount_minor, tax_minor, total_minor, reason, status, created_by, posted_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?, ?)`,
        docNo, req.authUser!.branchId, body.partyType, body.partyId, body.noteType, body.refInvoiceId ?? null,
        nDate, amtMinor, taxMinor, totalMinor, body.reason, req.authUser!.id, new Date().toISOString(), new Date().toISOString()
      );
      const je = createJournalEntry(req.db, {
        branchId: req.authUser!.branchId,
        entryDate: nDate,
        entryType: 'AUTO',
        sourceDocType: 'DEBIT_CREDIT_NOTE',
        sourceDocId: res.lastInsertRowid,
        description: `إشعار ${body.noteType} رقم ${docNo}`,
        createdBy: req.authUser!.id,
        lines,
      });
      execute(req.db, `UPDATE debit_credit_notes SET journal_entry_id = ? WHERE id = ?`, je.id, res.lastInsertRowid);
      return { id: res.lastInsertRowid, docNo, journalEntryId: je.id };
    });
    return reply.code(201).send(out);
  });
}

function postPurchaseInvoiceInternal(
  db: Parameters<typeof createJournalEntry>[0],
  invoiceId: number,
  userId: number,
  overrideTreasuryId: number | null
): void {
  const inv = queryOne<{
    id: number;
    doc_no: string;
    branch_id: number;
    supplier_id: number;
    warehouse_id: number;
    invoice_date: string;
    due_date: string;
    payment_mode: string;
    treasury_id: number | null;
    taxable_base_minor: number;
    tax_minor: number;
    total_minor: number;
    paid_minor: number;
    status: string;
  }>(db, `SELECT * FROM purchase_invoices WHERE id = ?`, invoiceId);

  if (!inv) throw new Error('فاتورة المشتريات غير موجودة');
  if (inv.status !== 'DRAFT' && inv.status !== 'APPROVED') {
    throw new Error('لا يمكن ترحيل فاتورة تم ترحيلها أو إلغاؤها مسبقًا');
  }

  const lines = queryAll<{
    item_id: number;
    uom_id: number;
    qty_scaled: number;
    qty_base_scaled: number;
    unit_price_minor: number;
    discount_minor: number;
    line_total_minor: number;
    tax_minor: number;
  }>(db, `SELECT * FROM purchase_invoice_lines WHERE purchase_invoice_id = ?`, invoiceId);

  if (lines.length === 0) throw new Error('لا يمكن اعتماد وترحيل فاتورة فارغة بدون أصناف');

  // Pro-rate invoice-level discount onto item cost accurately
  const sumLinesNet = lines.reduce((s, l) => s + (l.line_total_minor - l.tax_minor), 0);
  const invLevelDiscount = Math.max(0, sumLinesNet - inv.taxable_base_minor);

  const stockMov = postStockMovement(db, {
    branchId: inv.branch_id,
    docType: 'RECEIPT',
    docDate: inv.invoice_date,
    toWarehouseId: inv.warehouse_id,
    refDocType: 'PURCHASE_INVOICE',
    refDocId: inv.id,
    notes: `استلام مشتريات فاتورة ${inv.doc_no}`,
    userId,
    lines: lines.map((l, idx) => {
      const lineNet = l.line_total_minor - l.tax_minor;
      const share =
        sumLinesNet > 0
          ? idx === lines.length - 1
            ? invLevelDiscount -
              lines
                .slice(0, -1)
                .reduce(
                  (a, prev) =>
                    a +
                    Math.round((invLevelDiscount * (prev.line_total_minor - prev.tax_minor)) / sumLinesNet),
                  0
                )
            : Math.round((invLevelDiscount * lineNet) / sumLinesNet)
          : 0;
      const effectiveCostTotal = Math.max(0, lineNet - share);
      const effectiveUnitBaseCost = d(effectiveCostTotal)
        .div(d(l.qty_base_scaled).div(QTY_SCALE))
        .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
        .toNumber();
      execute(db, `UPDATE items SET last_purchase_price_minor = ? WHERE id = ?`, effectiveUnitBaseCost, l.item_id);
      return {
        itemId: l.item_id,
        uomId: l.uom_id,
        qtyUomScaled: l.qty_scaled,
        unitCostMinor: effectiveUnitBaseCost,
      };
    }),
  });

  const whRow = queryOne<{ inventory_account_id: number }>(
    db,
    `SELECT inventory_account_id FROM warehouses WHERE id = ?`,
    inv.warehouse_id
  )!;
  const apAcc = getSystemAccountId(db, 'AP_CONTROL');
  const vatInAcc = getSystemAccountId(db, 'VAT_INPUT');
  const roundAcc = getSystemAccountId(db, 'ROUNDING_VARIANCE');

  const jeLines = [
    {
      accountId: whRow.inventory_account_id,
      debitMinor: stockMov.totalValueMinor,
      description: `مشتريات مخزنية فاتورة ${inv.doc_no}`,
    },
    {
      accountId: apAcc,
      partyType: 'SUPPLIER' as const,
      partyId: inv.supplier_id,
      creditMinor: inv.total_minor,
      dueDate: inv.due_date,
      description: `استحقاق مورد فاتورة ${inv.doc_no}`,
    },
  ];
  if (inv.tax_minor > 0) {
    jeLines.push({
      accountId: vatInAcc,
      debitMinor: inv.tax_minor,
      description: `ضريبة مدخلات فاتورة ${inv.doc_no}`,
    });
  }
  const diff = inv.taxable_base_minor - stockMov.totalValueMinor;
  if (diff > 0) {
    jeLines.push({ accountId: roundAcc, debitMinor: diff, description: `فرق تقريب مشتريات ${inv.doc_no}` });
  } else if (diff < 0) {
    jeLines.push({ accountId: roundAcc, creditMinor: -diff, description: `فرق تقريب مشتريات ${inv.doc_no}` } as typeof jeLines[number]);
  }

  const je = createJournalEntry(db, {
    branchId: inv.branch_id,
    entryDate: inv.invoice_date,
    entryType: 'AUTO',
    sourceDocType: 'PURCHASE_INVOICE',
    sourceDocId: inv.id,
    description: `فاتورة مشتريات ${inv.doc_no}`,
    createdBy: userId,
    lines: jeLines,
  });

  const now = new Date().toISOString();
  execute(
    db,
    `UPDATE purchase_invoices
     SET status = 'POSTED', journal_entry_id = ?, stock_transaction_id = ?,
         approved_by = ?, approved_at = ?, posted_at = ?, updated_at = ?
     WHERE id = ?`,
    je.id,
    stockMov.stockTransactionId,
    userId,
    now,
    now,
    now,
    inv.id
  );

  // Automatic payment voucher if CASH or PARTIAL paid immediately
  const trId = overrideTreasuryId ?? inv.treasury_id;
  if (inv.paid_minor > 0) {
    const treasury = trId
      ? queryOne<{ id: number; account_id: number }>(db, `SELECT id, account_id FROM treasuries WHERE id = ?`, trId)
      : queryOne<{ id: number; account_id: number }>(db, `SELECT id, account_id FROM treasuries WHERE treasury_type = 'CASH_SAFE' ORDER BY id ASC LIMIT 1`);
    if (!treasury) throw new Error('لا توجد خزينة لإتمام السداد النقدي/الجزئي للمشتريات');

    const { docNo: pvNo } = allocateDocNo(db, inv.branch_id, 'PAYMENT_VOUCHER', inv.invoice_date);
    const pvJe = createJournalEntry(db, {
      branchId: inv.branch_id,
      entryDate: inv.invoice_date,
      entryType: 'AUTO',
      sourceDocType: 'PAYMENT_VOUCHER',
      description: `سداد فاتورة مشتريات ${inv.doc_no} بسند ${pvNo}`,
      createdBy: userId,
      lines: [
        {
          accountId: apAcc,
          partyType: 'SUPPLIER',
          partyId: inv.supplier_id,
          debitMinor: inv.paid_minor,
          description: `سداد للمورد عن ${inv.doc_no}`,
        },
        {
          accountId: treasury.account_id,
          creditMinor: inv.paid_minor,
          description: `صرف نقدي عن ${inv.doc_no}`,
        },
      ],
    });
    execute(
      db,
      `INSERT INTO payment_vouchers (
        doc_no, branch_id, payment_date, payee_type, payee_id, purchase_invoice_id,
        treasury_id, amount_minor, payment_method, journal_entry_id, description,
        status, created_by, approved_by, posted_at, created_at
      ) VALUES (?, ?, ?, 'SUPPLIER', ?, ?, ?, ?, 'CASH', ?, ?, 'POSTED', ?, ?, ?, ?)`,
      pvNo, inv.branch_id, inv.invoice_date, inv.supplier_id, inv.id, treasury.id,
      inv.paid_minor, pvJe.id, `سداد فاتورة مشتريات ${inv.doc_no}`, userId, userId, now, now
    );
    execute(db, `UPDATE treasuries SET current_balance_minor = current_balance_minor - ? WHERE id = ?`, inv.paid_minor, treasury.id);
  }

  // Notification if due soon
  createNotification(db, {
    ruleCode: 'PURCHASE_POSTED',
    severity: 'INFO',
    title: `اعتماد فاتورة مشتريات ${inv.doc_no}`,
    message: `تم ترحيل فاتورة المشتريات ${inv.doc_no} وإضافة الأصناف للمخزن.`,
    entityType: 'PURCHASE_INVOICE',
    entityId: inv.id,
  });
}
