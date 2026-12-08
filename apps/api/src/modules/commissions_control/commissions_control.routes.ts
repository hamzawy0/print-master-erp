import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { daysBetween, toMinor, toScaledPct, todayInTimezone } from '@print-master/shared';
import { writeAuditLog } from '../../core/audit.js';
import { requireAuth, requirePermission, verifyPassword } from '../../core/security.js';
import { allocateDocNo } from '../../core/sequences.js';
import { bootstrapDatabase } from '../../db/bootstrap.js';
import { type AppDb, execute, queryAll, queryOne, withTransaction } from '../../db/connection.js';

/**
 * Temporarily suspends append-only delete triggers solely inside password-verified admin
 * maintenance routines (`clear-demo-transactions` and `factory-reset`), guaranteeing
 * restoration in `finally`.
 */
function withoutImmutabilityDeleteTriggers(db: AppDb, includeAudit: boolean, fn: () => void): void {
  db.raw.exec('PRAGMA foreign_keys = OFF;');
  db.raw.exec('DROP TRIGGER IF EXISTS trg_jl_no_delete_posted;');
  db.raw.exec('DROP TRIGGER IF EXISTS trg_je_no_delete_posted;');
  if (includeAudit) {
    db.raw.exec('DROP TRIGGER IF EXISTS trg_audit_no_delete;');
  }
  try {
    fn();
  } finally {
    db.raw.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_je_no_delete_posted
      BEFORE DELETE ON journal_entries
      WHEN OLD.status != 'DRAFT'
      BEGIN
        SELECT RAISE(ABORT, 'Posted or reversed journal entries cannot be deleted');
      END;
      CREATE TRIGGER IF NOT EXISTS trg_jl_no_delete_posted
      BEFORE DELETE ON journal_lines
      WHEN (SELECT status FROM journal_entries WHERE id = OLD.journal_entry_id) != 'DRAFT'
      BEGIN
        SELECT RAISE(ABORT, 'Cannot delete lines of a posted journal entry');
      END;
      CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete
      BEFORE DELETE ON audit_logs
      BEGIN
        SELECT RAISE(ABORT, 'Audit logs cannot be deleted');
      END;
    `);
    db.raw.exec('PRAGMA foreign_keys = ON;');
  }
}
import { createJournalEntry, getSystemAccountId } from '../../engines/accounting.engine.js';
import {
  createEncryptedBackup,
  restoreDatabaseFromBackup,
  testRestoreBackupFile,
} from '../../engines/backup.engine.js';
import { scanAndGenerateOperationalAlerts } from '../../engines/notifications.engine.js';
import {
  buildWhatsappInvoiceMessage,
  dispatchWhatsappDocument,
} from '../../engines/pdf_and_whatsapp.engine.js';
import {
  ControllableDocType,
  executeControlledCancellation,
  previewDocumentReversalImpact,
} from '../../engines/reversal.engine.js';

export async function commissionsControlRoutes(
  app: FastifyInstance,
  options: { storageDir: string; backupDir: string }
): Promise<void> {
  const BACKUP_PASSPHRASE = process.env.PRINT_MASTER_BACKUP_KEY || 'PRINT-MASTER-ERP-LOCAL-BACKUP-KEY-2026';

  // ---------------- COMMISSIONS ----------------
  app.get('/api/commission-plans', { preHandler: requireAuth }, async (req) => {
    const plans = queryAll<Record<string, unknown>>(req.db, `SELECT * FROM commission_plans WHERE is_active = 1 ORDER BY priority ASC, id ASC`);
    return plans.map((p) => ({
      ...p,
      rules: queryAll<Record<string, unknown>>(
        req.db,
        `SELECT * FROM commission_rules WHERE plan_id = ? ORDER BY priority ASC`,
        Number(p.id)
      ).map((r) => ({
        ...r,
        tiers: queryAll(req.db, `SELECT * FROM commission_tiers WHERE rule_id = ? ORDER BY from_amount_minor ASC`, Number(r.id)),
      })),
    }));
  });

  app.post('/api/commission-plans', { preHandler: requirePermission('commissions.create') }, async (req, reply) => {
    const schema = z.object({
      name: z.string().min(2),
      basis: z.enum(['GROSS_SALES', 'NET_SALES', 'ACTUAL_COLLECTION', 'REALIZED_PROFIT']),
      tierMode: z.enum(['WHOLE_AMOUNT', 'MARGINAL_SLABS']).default('WHOLE_AMOUNT'),
      priority: z.number().int().default(100),
      effectiveFrom: z.string().optional(),
      rules: z.array(z.object({
        ruleName: z.string().min(1),
        filterCustomerId: z.number().int().positive().nullable().optional(),
        filterRegionId: z.number().int().positive().nullable().optional(),
        filterItemId: z.number().int().positive().nullable().optional(),
        filterDeliveryMethod: z.string().nullable().optional(),
        minTargetAttainmentPct: z.union([z.number(), z.string()]).default(0),
        tiers: z.array(z.object({
          fromAmount: z.union([z.number(), z.string()]).default(0),
          toAmount: z.union([z.number(), z.string()]).nullable().optional(),
          ratePct: z.union([z.number(), z.string()]),
        })).min(1),
      })).min(1),
    });
    const body = schema.parse(req.body);
    const out = withTransaction(req.db, () => {
      const code = `CPLAN-${Date.now().toString().slice(-5)}`;
      const pRes = execute(
        req.db,
        `INSERT INTO commission_plans (code, name, basis, tier_mode, priority, prevent_duplicate, effective_from, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, 1, ?)`,
        code, body.name, body.basis, body.tierMode, body.priority,
        body.effectiveFrom ?? `${todayInTimezone().slice(0, 4)}-01-01`, new Date().toISOString()
      );
      for (const r of body.rules) {
        const rRes = execute(
          req.db,
          `INSERT INTO commission_rules (
            plan_id, rule_name, filter_customer_id, filter_region_id, filter_item_id,
            filter_delivery_method, min_target_attainment_pct_scaled, priority, is_active
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 100, 1)`,
          pRes.lastInsertRowid, r.ruleName, r.filterCustomerId ?? null, r.filterRegionId ?? null,
          r.filterItemId ?? null, r.filterDeliveryMethod ?? null, toScaledPct(r.minTargetAttainmentPct)
        );
        for (const t of r.tiers) {
          execute(
            req.db,
            `INSERT INTO commission_tiers (rule_id, from_amount_minor, to_amount_minor, rate_pct_scaled)
             VALUES (?, ?, ?, ?)`,
            rRes.lastInsertRowid,
            toMinor(t.fromAmount),
            t.toAmount !== null && t.toAmount !== undefined ? toMinor(t.toAmount) : null,
            toScaledPct(t.ratePct)
          );
        }
      }
      return { id: pRes.lastInsertRowid, code };
    });
    return reply.code(201).send(out);
  });

  app.get('/api/commissions', { preHandler: requireAuth }, async (req) => {
    const u = req.authUser!;
    const q = req.query as { salesRepId?: string; status?: string };
    const conds = ['1=1'];
    const params: Array<string | number> = [];
    if (u.roleCode === 'SALES_REP' && u.salesRepId) {
      conds.push(`cl.sales_rep_id = ?`);
      params.push(u.salesRepId);
    } else if (q.salesRepId) {
      conds.push(`cl.sales_rep_id = ?`);
      params.push(Number(q.salesRepId));
    }
    if (q.status) {
      conds.push(`cl.status = ?`);
      params.push(q.status);
    }
    return queryAll(
      req.db,
      `SELECT cl.*, sr.name AS sales_rep_name, sr.code AS sales_rep_code, cp.name AS plan_name, cp.basis,
              COALESCE((
                SELECT SUM(cl2.commission_amount_minor) FROM commission_ledger cl2
                WHERE cl2.sales_rep_id = cl.sales_rep_id AND cl2.commission_amount_minor < 0
                  AND cl2.status IN ('EARNED', 'APPROVED', 'PAYABLE')
              ), 0) AS rep_advance_minor,
              COALESCE((
                SELECT SUM(cl3.commission_amount_minor) FROM commission_ledger cl3
                WHERE cl3.sales_rep_id = cl.sales_rep_id
                  AND cl3.status IN ('EARNED', 'APPROVED', 'PAYABLE')
              ), 0) AS rep_net_unpaid_minor
       FROM commission_ledger cl
       JOIN sales_reps sr ON sr.id = cl.sales_rep_id
       JOIN commission_plans cp ON cp.id = cl.plan_id
       WHERE ${conds.join(' AND ')}
       ORDER BY cl.id DESC`,
      ...params
    );
  });

  app.post('/api/commissions/approve-and-pay', { preHandler: requirePermission('commissions.post') }, async (req, reply) => {
    const schema = z.object({
      salesRepId: z.number().int().positive(),
      commissionIds: z.array(z.number().int().positive()).default([]),
      treasuryId: z.number().int().positive(),
      amount: z.union([z.number(), z.string()]).optional(),
      notes: z.string().optional(),
      payDate: z.string().optional(),
    });
    const body = schema.parse(req.body);
    try {
      const out = withTransaction(req.db, () => {
        const pDate = body.payDate ?? todayInTimezone();
        const now = new Date().toISOString();
        const selectedRows =
          body.commissionIds.length > 0
            ? queryAll<{
                id: number;
                plan_id: number;
                rule_id: number | null;
                commission_amount_minor: number;
                status: string;
                notes: string | null;
              }>(
                req.db,
                `SELECT id, plan_id, rule_id, commission_amount_minor, status, notes FROM commission_ledger
                 WHERE sales_rep_id = ? AND id IN (${body.commissionIds.map(() => '?').join(',')})
                 ORDER BY id ASC`,
                body.salesRepId,
                ...body.commissionIds
              ).filter((r) => r.status !== 'PAID' && r.status !== 'SETTLED')
            : [];

        const selectedIdSet = new Set(selectedRows.map((r) => r.id));
        const openNegativeRows = queryAll<{
          id: number;
          plan_id: number;
          rule_id: number | null;
          commission_amount_minor: number;
          status: string;
          notes: string | null;
        }>(
          req.db,
          `SELECT id, plan_id, rule_id, commission_amount_minor, status, notes FROM commission_ledger
           WHERE sales_rep_id = ? AND commission_amount_minor < 0 AND status IN ('EARNED', 'APPROVED', 'PAYABLE')
           ORDER BY id ASC`,
          body.salesRepId
        ).filter((r) => !selectedIdSet.has(r.id));

        const allRows = [...openNegativeRows, ...selectedRows];
        const hasCustomAmount = body.amount !== undefined && body.amount !== null && String(body.amount).trim() !== '';
        if (allRows.length === 0 && !hasCustomAmount) throw new Error('لا توجد عمولات مستحقة للصرف');

        const netPayableMinor = allRows.reduce((s, r) => s + Number(r.commission_amount_minor), 0);
        const payMinor = hasCustomAmount ? toMinor(body.amount!) : netPayableMinor;
        if (payMinor <= 0) throw new Error('يجب أن يكون المبلغ المصروف أكبر من صفر');

        const tr = queryOne<{ id: number; account_id: number }>(req.db, `SELECT id, account_id FROM treasuries WHERE id = ?`, body.treasuryId);
        if (!tr) throw new Error('الخزينة المختارة غير موجودة');

        const commExpAcc = getSystemAccountId(req.db, 'COMMISSION_EXPENSE');
        const descNote = body.notes?.trim()
          ? `صرف عمولات مندوب #${body.salesRepId} — ${body.notes.trim()}`
          : allRows.length === 0
          ? `سلفة / دفعة مقدمة على عمولات مندوب #${body.salesRepId}`
          : `صرف عمولات مندوب #${body.salesRepId}`;

        const je = createJournalEntry(req.db, {
          branchId: req.authUser!.branchId,
          entryDate: pDate,
          entryType: 'AUTO',
          sourceDocType: 'COMMISSION_PAYOUT',
          description: descNote,
          createdBy: req.authUser!.id,
          lines: [
            { accountId: commExpAcc, partyType: 'SALES_REP', partyId: body.salesRepId, debitMinor: payMinor, description: 'مصروف عمولة مندوب' },
            { accountId: tr.account_id, creditMinor: payMinor, description: 'صرف عمولة من الخزينة' },
          ],
        });

        const { docNo: pvNo } = allocateDocNo(req.db, req.authUser!.branchId, 'PAYMENT_VOUCHER', pDate);
        const pvRes = execute(
          req.db,
          `INSERT INTO payment_vouchers (
            doc_no, branch_id, payment_date, payee_type, payee_id, treasury_id,
            amount_minor, payment_method, journal_entry_id, description, status, created_by, approved_by, posted_at, created_at
          ) VALUES (?, ?, ?, 'REP_COMMISSION', ?, ?, ?, 'CASH', ?, ?, 'POSTED', ?, ?, ?, ?)`,
          pvNo, req.authUser!.branchId, pDate, body.salesRepId, tr.id, payMinor, je.id,
          descNote, req.authUser!.id, req.authUser!.id, now, now
        );
        const pvId = Number(pvRes.lastInsertRowid);
        execute(req.db, `UPDATE treasuries SET current_balance_minor = current_balance_minor - ? WHERE id = ?`, payMinor, tr.id);

        const fallbackPlan = queryOne<{ id: number }>(req.db, `SELECT id FROM commission_plans WHERE is_active = 1 ORDER BY priority ASC, id ASC LIMIT 1`);
        const baseRow = selectedRows[0] ?? openNegativeRows[0] ?? {
          id: null as number | null,
          plan_id: fallbackPlan?.id ?? 1,
          rule_id: null as number | null,
        };
        const diffMinor = netPayableMinor - payMinor; // >0 means partial (remaining due), <0 means overpayment (advance)

        if (diffMinor === 0) {
          for (const r of allRows) {
            execute(
              req.db,
              `UPDATE commission_ledger SET status = 'PAID', journal_entry_id = ?, payment_voucher_id = ? WHERE id = ?`,
              je.id, pvId, r.id
            );
          }
        } else if (diffMinor > 0) {
          // Partial payout: mark negative rows PAID, and split positive rows so newly PAID sum === payMinor and remaining stays EARNED
          for (const nr of allRows.filter((r) => r.commission_amount_minor < 0)) {
            execute(
              req.db,
              `UPDATE commission_ledger SET status = 'PAID', journal_entry_id = ?, payment_voucher_id = ? WHERE id = ?`,
              je.id, pvId, nr.id
            );
          }
          let remLeft = diffMinor;
          const posRows = allRows.filter((r) => r.commission_amount_minor > 0);
          for (let i = posRows.length - 1; i >= 0; i--) {
            const r = posRows[i];
            if (remLeft <= 0) {
              execute(
                req.db,
                `UPDATE commission_ledger SET status = 'PAID', journal_entry_id = ?, payment_voucher_id = ? WHERE id = ?`,
                je.id, pvId, r.id
              );
            } else if (remLeft >= r.commission_amount_minor) {
              // Keep this entire row EARNED
              remLeft -= r.commission_amount_minor;
            } else {
              // Split this row: (r.amount - remLeft) becomes PAID, remLeft inserted as new EARNED remainder
              const paidPart = r.commission_amount_minor - remLeft;
              execute(
                req.db,
                `UPDATE commission_ledger SET commission_amount_minor = ?, status = 'PAID', journal_entry_id = ?, payment_voucher_id = ?, notes = ? WHERE id = ?`,
                paidPart,
                je.id,
                pvId,
                `${r.notes ?? 'عمولة'} (صرف جزئي بسند ${pvNo})`,
                r.id
              );
              execute(
                req.db,
                `INSERT INTO commission_ledger (
                  sales_rep_id, plan_id, rule_id, source_doc_type, source_doc_id,
                  base_amount_minor, rate_pct_scaled, commission_amount_minor, status,
                  settlement_parent_id, notes, created_at
                ) VALUES (?, ?, ?, 'AMENDMENT', ?, 0, 0, ?, 'EARNED', ?, ?, ?)`,
                body.salesRepId,
                r.plan_id,
                r.rule_id,
                pvId,
                remLeft,
                r.id,
                `متبقي عمولة غير مصروفة بعد صرف جزئي بسند ${pvNo}`,
                now
              );
              remLeft = 0;
            }
          }
        } else {
          // Overpayment / Advance (payMinor > netPayableMinor):
          // Mark all existing rows PAID, add +excess PAID row (so paid total matches treasury),
          // and add -excess EARNED row so it automatically deducts from future commissions!
          const excessMinor = -diffMinor;
          for (const r of allRows) {
            execute(
              req.db,
              `UPDATE commission_ledger SET status = 'PAID', journal_entry_id = ?, payment_voucher_id = ? WHERE id = ?`,
              je.id, pvId, r.id
            );
          }
          execute(
            req.db,
            `INSERT INTO commission_ledger (
              sales_rep_id, plan_id, rule_id, source_doc_type, source_doc_id,
              base_amount_minor, rate_pct_scaled, commission_amount_minor, status,
              settlement_parent_id, journal_entry_id, payment_voucher_id, notes, created_at
            ) VALUES (?, ?, ?, 'AMENDMENT', ?, 0, 0, ?, 'PAID', ?, ?, ?, ?, ?)`,
            body.salesRepId,
            baseRow.plan_id,
            baseRow.rule_id,
            pvId,
            excessMinor,
            baseRow.id,
            je.id,
            pvId,
            `دفعة مقدمة على حساب العمولات القادمة بسند ${pvNo}`,
            now
          );
          execute(
            req.db,
            `INSERT INTO commission_ledger (
              sales_rep_id, plan_id, rule_id, source_doc_type, source_doc_id,
              base_amount_minor, rate_pct_scaled, commission_amount_minor, status,
              settlement_parent_id, notes, created_at
            ) VALUES (?, ?, ?, 'AMENDMENT', ?, 0, 0, ?, 'EARNED', ?, ?, ?)`,
            body.salesRepId,
            baseRow.plan_id,
            baseRow.rule_id,
            pvId,
            -excessMinor,
            baseRow.id,
            `رصيد بالسالب (زيادة صرف عمولة) يُخصم تلقائيًا من العمولات القادمة — سند ${pvNo}`,
            now
          );
        }

        return {
          paidMinor: payMinor,
          netPayableMinor,
          remainingMinor: diffMinor,
          paymentVoucherNo: pvNo,
          journalEntryId: je.id,
        };
      });
      return reply.send(out);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'تعذر صرف العمولة' });
    }
  });

  // ---------------- CONTROLLED REVERSAL & AMENDMENT (9-STEP PROTOCOL) ----------------
  app.post('/api/documents/preview-reversal', { preHandler: requirePermission('documents.cancel_posted') }, async (req, reply) => {
    const schema = z.object({
      docType: z.enum(['SALES_INVOICE', 'PURCHASE_INVOICE', 'RECEIPT_VOUCHER', 'PAYMENT_VOUCHER']),
      docId: z.number().int().positive(),
    });
    const body = schema.parse(req.body);
    try {
      return previewDocumentReversalImpact(req.db, body.docType as ControllableDocType, body.docId);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'تعذر معاينة الأثر' });
    }
  });

  app.post('/api/documents/execute-cancellation', { preHandler: requirePermission('documents.cancel_posted') }, async (req, reply) => {
    const schema = z.object({
      docType: z.enum(['SALES_INVOICE', 'PURCHASE_INVOICE', 'RECEIPT_VOUCHER', 'PAYMENT_VOUCHER']),
      docId: z.number().int().positive(),
      reason: z.string().min(3),
      confirmStep1: z.boolean(),
      confirmStep2: z.boolean(),
      managerPassword: z.string().optional(),
      markAmended: z.boolean().default(false),
    });
    const body = schema.parse(req.body);
    try {
      return executeControlledCancellation(req.db, { ...body, userId: req.authUser!.id });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'تعذر تنفيذ الإلغاء' });
    }
  });

  // ---------------- WHATSAPP INTEGRATION ----------------
  app.get('/api/whatsapp/logs', { preHandler: requireAuth }, async (req) => {
    return queryAll(
      req.db,
      `SELECT wl.*, c.name AS customer_name, u.full_name AS sent_by_name
       FROM whatsapp_logs wl
       LEFT JOIN customers c ON c.id = wl.customer_id
       JOIN users u ON u.id = wl.sent_by
       ORDER BY wl.id DESC LIMIT 200`
    );
  });

  app.post('/api/whatsapp/prepare-invoice/:id', { preHandler: requireAuth }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    return buildWhatsappInvoiceMessage(req.db, id);
  });

  app.post('/api/whatsapp/send', { preHandler: requirePermission('whatsapp.create') }, async (req) => {
    const schema = z.object({
      entityType: z.enum(['SALES_INVOICE', 'RECEIPT_VOUCHER', 'QUOTATION', 'CUSTOMER_STATEMENT']),
      entityId: z.number().int().positive(),
      customerId: z.number().int().positive(),
      phone: z.string().min(5),
      docNo: z.string().min(1),
      messageBody: z.string().min(2),
      channel: z.enum(['CLOUD_API', 'CLICK_TO_CHAT']),
    });
    const body = schema.parse(req.body);
    return dispatchWhatsappDocument(req.db, {
      ...body,
      userId: req.authUser!.id,
      storageDir: options.storageDir,
    });
  });

  app.post('/api/whatsapp/webhook', async (req) => {
    const schema = z.object({
      providerMessageId: z.string().min(1),
      status: z.enum(['SENT', 'DELIVERED', 'READ', 'FAILED']),
    });
    const body = schema.parse(req.body);
    const now = new Date().toISOString();
    execute(
      req.db,
      `UPDATE whatsapp_logs SET status = ?,
       delivered_at = CASE WHEN ? IN ('DELIVERED', 'READ') THEN COALESCE(delivered_at, ?) ELSE delivered_at END,
       read_at = CASE WHEN ? = 'READ' THEN COALESCE(read_at, ?) ELSE read_at END
       WHERE provider_message_id = ?`,
      body.status, body.status, now, body.status, now, body.providerMessageId
    );
    return { ok: true };
  });

  // ---------------- NOTIFICATIONS & CONTROL CENTER ----------------
  app.get('/api/notifications', { preHandler: requireAuth }, async (req) => {
    scanAndGenerateOperationalAlerts(req.db);
    const q = req.query as { status?: string; severity?: string };
    const conds = ['1=1'];
    const params: Array<string> = [];
    if (q.status) {
      conds.push(`resolution_status = ?`);
      params.push(q.status);
    }
    if (q.severity) {
      conds.push(`severity = ?`);
      params.push(q.severity);
    }
    return queryAll(
      req.db,
      `SELECT n.*,
              COALESCE(si.doc_no, pi.doc_no, rv.doc_no, po.doc_no) AS doc_no,
              CASE
                WHEN n.entity_type = 'SALES_INVOICE' THEN 'customer'
                WHEN n.entity_type = 'PURCHASE_INVOICE' THEN 'supplier'
                WHEN n.entity_type = 'RECEIPT_VOUCHER' THEN 'customer'
                ELSE NULL
              END AS party_type,
              COALESCE(si.customer_id, pi.supplier_id, rv.customer_id) AS party_id,
              COALESCE(sc.name, ps.name, rc.name) AS party_name,
              sr.name AS rep_name,
              sr.id AS rep_id
       FROM notifications n
       LEFT JOIN sales_invoices si ON n.entity_type = 'SALES_INVOICE' AND si.id = n.entity_id
       LEFT JOIN customers sc ON sc.id = si.customer_id
       LEFT JOIN purchase_invoices pi ON n.entity_type = 'PURCHASE_INVOICE' AND pi.id = n.entity_id
       LEFT JOIN suppliers ps ON ps.id = pi.supplier_id
       LEFT JOIN receipt_vouchers rv ON n.entity_type = 'RECEIPT_VOUCHER' AND rv.id = n.entity_id
       LEFT JOIN customers rc ON rc.id = rv.customer_id
       LEFT JOIN sales_reps sr ON sr.id = rv.sales_rep_id
       LEFT JOIN production_orders po ON n.entity_type = 'PRODUCTION_ORDER' AND po.id = n.entity_id
       WHERE ${conds.join(' AND ')}
       ORDER BY n.id DESC LIMIT 200`,
      ...params
    );
  });

  app.get('/api/collections/overdue-alerts', { preHandler: requireAuth }, async (req) => {
    const today = todayInTimezone('Africa/Cairo');
    const u = req.authUser!;
    const repCond = u.roleCode === 'SALES_REP' && u.salesRepId ? `AND si.sales_rep_id = ${u.salesRepId}` : '';
    const rows = queryAll<{
      id: number;
      doc_no: string;
      invoice_date: string;
      due_date: string;
      total_minor: number;
      paid_minor: number;
      remaining_minor: number;
      customer_id: number;
      customer_name: string;
      customer_code: string;
      customer_phone: string | null;
      sales_rep_name: string | null;
    }>(
      req.db,
      `SELECT si.id, si.doc_no, si.invoice_date, si.due_date, si.total_minor, si.paid_minor, si.remaining_minor,
              c.id AS customer_id, c.name AS customer_name, c.code AS customer_code, c.phone_primary AS customer_phone,
              sr.name AS sales_rep_name
       FROM sales_invoices si
       JOIN customers c ON c.id = si.customer_id
       LEFT JOIN sales_reps sr ON sr.id = si.sales_rep_id
       WHERE si.status = 'POSTED' AND si.remaining_minor > 0 AND si.due_date < ? ${repCond}
       ORDER BY si.due_date ASC`,
      today
    );
    return rows.map((r) => ({
      ...r,
      daysOverdue: Math.max(1, daysBetween(r.due_date, today)),
    }));
  });

  app.post('/api/notifications/scan', { preHandler: requireAuth }, async (req) => {
    const count = scanAndGenerateOperationalAlerts(req.db);
    return { scanned: true, alertsProcessed: count };
  });

  app.post('/api/notifications/:id/read', { preHandler: requireAuth }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    execute(req.db, `UPDATE notifications SET is_read = 1, read_at = ? WHERE id = ?`, new Date().toISOString(), id);
    return { ok: true };
  });

  app.post('/api/notifications/:id/resolve', { preHandler: requireAuth }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    execute(
      req.db,
      `UPDATE notifications SET resolution_status = 'RESOLVED', is_read = 1, resolved_by = ?, resolved_at = ? WHERE id = ?`,
      req.authUser!.id, new Date().toISOString(), id
    );
    return { ok: true };
  });

  app.get('/api/control-center/summary', { preHandler: requirePermission('system.view_control_center') }, async (req) => {
    const amendedInvoices = queryAll(req.db, `SELECT id, doc_no, invoice_date, total_minor, status, cancelled_at FROM sales_invoices WHERE status IN ('AMENDED', 'CANCELLED') ORDER BY id DESC LIMIT 50`);
    const cancelledReceipts = queryAll(req.db, `SELECT id, doc_no, receipt_date, amount_minor, cancelled_at FROM receipt_vouchers WHERE status = 'CANCELLED' ORDER BY id DESC LIMIT 50`);
    const adjustedCommissions = queryAll(req.db, `SELECT cl.*, sr.name AS rep_name FROM commission_ledger cl JOIN sales_reps sr ON sr.id = cl.sales_rep_id WHERE cl.status = 'SETTLED' OR cl.commission_amount_minor < 0 ORDER BY cl.id DESC LIMIT 50`);
    const treasuryVariances = queryAll(req.db, `SELECT * FROM treasury_counts WHERE variance_minor != 0 ORDER BY id DESC LIMIT 50`);
    const custodyDiscrepancies = queryAll(req.db, `SELECT * FROM rep_custody_handovers WHERE variance_minor != 0 ORDER BY id DESC LIMIT 50`);
    const sensitiveAudits = queryAll(
      req.db,
      `SELECT al.*, u.username, u.full_name FROM audit_logs al
       LEFT JOIN users u ON u.id = al.user_id
       WHERE al.severity IN ('WARNING', 'SENSITIVE', 'CRITICAL')
          OR al.action IN ('AMEND_POSTED_DOCUMENT', 'CANCEL_POSTED_DOCUMENT', 'DUPLICATE_SUPPLIER_INVOICE_BLOCKED', 'ACCOUNT_LOCKED_ON_FAILED_LOGIN')
       ORDER BY al.id DESC LIMIT 150`
    );

    return {
      amendedInvoices,
      cancelledReceipts,
      adjustedCommissions,
      treasuryVariances,
      custodyDiscrepancies,
      sensitiveAudits,
    };
  });

  app.get('/api/audit-logs', { preHandler: requirePermission('system.view_control_center') }, async (req) => {
    return queryAll(
      req.db,
      `SELECT al.*, u.username, u.full_name
       FROM audit_logs al LEFT JOIN users u ON u.id = al.user_id
       ORDER BY al.id DESC LIMIT 300`
    );
  });

  // ---------------- ENCRYPTED BACKUPS & RESTORE ----------------
  app.get('/api/backups', { preHandler: requirePermission('system.manage_backups') }, async (req) => {
    return queryAll(req.db, `SELECT * FROM backup_logs ORDER BY id DESC`);
  });

  app.post('/api/backups/create', { preHandler: requirePermission('system.manage_backups') }, async (req) => {
    const body = (req.body as { backupType?: 'AUTO' | 'MANUAL' } | undefined) ?? {};
    return createEncryptedBackup(req.db, {
      backupDir: options.backupDir,
      backupType: body.backupType ?? 'MANUAL',
      passphrase: BACKUP_PASSPHRASE,
      userId: req.authUser!.id,
    });
  });

  app.post('/api/backups/:id/verify', { preHandler: requirePermission('system.manage_backups') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const log = queryOne<{ file_path: string }>(req.db, `SELECT file_path FROM backup_logs WHERE id = ?`, id);
    if (!log) return reply.code(404).send({ error: 'سجل النسخة غير موجود' });
    const res = testRestoreBackupFile(log.file_path, BACKUP_PASSPHRASE);
    if (res.ok) {
      execute(req.db, `UPDATE backup_logs SET status = 'RESTORE_VERIFIED', restore_tested_at = ? WHERE id = ?`, new Date().toISOString(), id);
    }
    return res;
  });

  app.post('/api/backups/:id/restore', { preHandler: requirePermission('system.manage_backups') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const log = queryOne<{ file_path: string }>(req.db, `SELECT file_path FROM backup_logs WHERE id = ?`, id);
    if (!log) return reply.code(404).send({ error: 'سجل النسخة غير موجود' });
    return restoreDatabaseFromBackup(req.db, log.file_path, BACKUP_PASSPHRASE);
  });

  app.get('/api/backups/:id/download', { preHandler: requirePermission('system.manage_backups') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const log = queryOne<{ file_path: string }>(req.db, `SELECT file_path FROM backup_logs WHERE id = ?`, id);
    if (!log || !fs.existsSync(log.file_path)) {
      return reply.code(404).send({ error: 'ملف النسخة الاحتياطية غير موجود على القرص' });
    }
    const buf = fs.readFileSync(log.file_path);
    return reply
      .header('Content-Type', 'application/octet-stream')
      .header('Content-Disposition', `attachment; filename="${path.basename(log.file_path)}"`)
      .send(buf);
  });

  app.post('/api/backups/upload-and-restore', { preHandler: requirePermission('system.manage_backups') }, async (req, reply) => {
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'لم يتم إرفاق ملف النسخة الاحتياطية (.pmerp.bak)' });
    fs.mkdirSync(options.backupDir, { recursive: true });
    const safeName = `uploaded_restore_${Date.now()}.pmerp.bak`;
    const tmpPath = path.join(options.backupDir, safeName);
    const buf = await file.toBuffer();
    fs.writeFileSync(tmpPath, buf);
    try {
      const check = testRestoreBackupFile(tmpPath, BACKUP_PASSPHRASE);
      if (!check.ok) {
        fs.unlinkSync(tmpPath);
        return reply.code(400).send({ error: check.error || 'ملف النسخة الاحتياطية غير صالح' });
      }
      const result = restoreDatabaseFromBackup(req.db, tmpPath, BACKUP_PASSPHRASE);
      return { ...result, uploadedFile: safeName };
    } catch (err) {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'فشل استعادة النسخة المرفوعة' });
    }
  });

  // ---------------- CLEAR DEMO NUMBERS & FACTORY RESET ----------------
  app.post('/api/system/clear-demo-transactions', { preHandler: requirePermission('system.manage_backups') }, async (req, reply) => {
    const body = z.object({
      password: z.string().min(1),
      keepMasters: z.boolean().default(true),
    }).parse(req.body);

    const user = queryOne<{ password_hash: string }>(req.db, `SELECT password_hash FROM users WHERE id = ?`, req.authUser!.id);
    if (!user || !verifyPassword(body.password, user.password_hash)) {
      return reply.code(403).send({ error: 'كلمة مرور المدير غير صحيحة' });
    }

    // Safety encrypted backup first
    const safetyBackup = createEncryptedBackup(req.db, {
      backupDir: options.backupDir,
      backupType: 'PRE_MIGRATION',
      passphrase: BACKUP_PASSPHRASE,
      userId: req.authUser!.id,
    });

    const txTables = [
      'journal_lines',
      'journal_entries',
      'opening_balance_batches',
      'stock_ledger_entries',
      'fifo_layers',
      'stock_reservations',
      'stock_transactions',
      'warehouse_balances',
      'delivery_note_lines',
      'delivery_notes',
      'sales_return_lines',
      'sales_returns',
      'sales_invoice_lines',
      'sales_invoices',
      'sales_order_lines',
      'sales_orders',
      'sales_quotation_lines',
      'sales_quotations',
      'purchase_return_lines',
      'purchase_returns',
      'purchase_receipt_lines',
      'purchase_receipts',
      'purchase_invoice_lines',
      'purchase_invoices',
      'purchase_order_lines',
      'purchase_orders',
      'purchase_request_lines',
      'purchase_requests',
      'rfq_quote_lines',
      'rfq_quotes',
      'rfqs',
      'debit_credit_notes',
      'receipt_invoice_allocations',
      'rep_custody_handover_items',
      'rep_custody_handovers',
      'receipt_vouchers',
      'payment_vouchers',
      'treasury_transfers',
      'treasury_counts',
      'bank_reconciliations',
      'cheques',
      'production_outputs',
      'production_material_issue_lines',
      'production_material_issues',
      'rework_authorizations',
      'production_order_stages',
      'production_orders',
      'paper_cost_calculations',
      'sample_requests',
      'quality_inspections',
      'maintenance_logs',
      'commission_ledger',
      'asset_installments',
      'asset_financings',
      'depreciation_runs',
      'fixed_assets',
      'profit_distribution_lines',
      'profit_distributions',
      'partner_transactions',
      'whatsapp_logs',
      'notifications',
      'document_versions',
      'idempotency_keys',
    ];
    const masterTables = [
      'customer_price_agreements',
      'customer_rep_history',
      'book_design_revisions',
      'book_editions',
      'books',
      'item_uom_conversions',
      'items',
      'customers',
      'suppliers',
      'sales_reps',
      'regions',
      'commission_tiers',
      'commission_rules',
      'commission_plans',
      'partner_ownership_history',
      'partners',
      'boms',
      'bom_lines',
      'machines',
    ];

    withoutImmutabilityDeleteTriggers(req.db, false, () => {
      withTransaction(req.db, () => {
        for (const t of txTables) {
          execute(req.db, `DELETE FROM ${t}`);
        }
        if (!body.keepMasters) {
          for (const t of masterTables) {
            execute(req.db, `DELETE FROM ${t}`);
          }
        }
        execute(req.db, `UPDATE treasuries SET opening_balance_minor = 0, current_balance_minor = 0`);
        execute(req.db, `UPDATE document_sequences SET next_no = 1`);
        writeAuditLog(req.db, {
          userId: req.authUser!.id,
          action: 'CLEAR_DEMO_TRANSACTIONS',
          entityType: 'SYSTEM',
          newValues: { keepMasters: body.keepMasters, safetyBackupId: safetyBackup.backupLogId },
          severity: 'CRITICAL',
        });
      });
    });

    return {
      ok: true,
      safetyBackupId: safetyBackup.backupLogId,
      message: body.keepMasters
        ? 'تم مسح جميع الأرقام والحركات والأرصدة التجريبية وتصفير الخزائن والمخزون مع الإبقاء على الدليل الأساسي'
        : 'تم مسح الحركات والأرصدة التجريبية وقوائم العملاء والموردين والأصناف التجريبية بالكامل',
    };
  });

  app.post('/api/system/factory-reset', { preHandler: requirePermission('system.manage_backups') }, async (req, reply) => {
    const body = z.object({
      password: z.string().min(1),
      confirmPhrase: z.string(),
      keepCompanyProfile: z.boolean().default(false),
    }).parse(req.body);

    if (body.confirmPhrase.trim().toUpperCase() !== 'RESET') {
      return reply.code(400).send({ error: 'اكتب كلمة RESET لتأكيد إعادة تعيين البرنامج بالكامل' });
    }

    const user = queryOne<{ password_hash: string }>(req.db, `SELECT password_hash FROM users WHERE id = ?`, req.authUser!.id);
    if (!user || !verifyPassword(body.password, user.password_hash)) {
      return reply.code(403).send({ error: 'كلمة مرور المدير غير صحيحة' });
    }

    const safetyBackup = createEncryptedBackup(req.db, {
      backupDir: options.backupDir,
      backupType: 'PRE_MIGRATION',
      passphrase: BACKUP_PASSPHRASE,
      userId: req.authUser!.id,
    });
    const savedCompany = body.keepCompanyProfile
      ? queryOne<{
          company_name: string;
          press_name: string;
          logo_path: string | null;
          address: string | null;
          phones_json: string;
          email: string | null;
          tax_reg_no: string | null;
          commercial_reg_no: string | null;
        }>(req.db, `SELECT company_name, press_name, logo_path, address, phones_json, email, tax_reg_no, commercial_reg_no FROM company_settings WHERE id = 1`)
      : null;
    const activeSessions = queryAll<{
      token_hash: string;
      device_id: string;
      device_name: string | null;
      ip_address: string | null;
      user_agent: string | null;
      last_activity_at: string;
      expires_at: string;
      created_at: string;
    }>(req.db, `SELECT token_hash, device_id, device_name, ip_address, user_agent, last_activity_at, expires_at, created_at FROM user_sessions WHERE user_id = ? AND is_active = 1`, req.authUser!.id);

    const allTables = queryAll<{ name: string }>(
      req.db,
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' AND name != 'backup_logs'`
    ).map((r) => r.name);

    withoutImmutabilityDeleteTriggers(req.db, true, () => {
      withTransaction(req.db, () => {
        for (const t of allTables) {
          execute(req.db, `DELETE FROM ${t}`);
        }
      });
      bootstrapDatabase(req.db);
      withTransaction(req.db, () => {
        if (savedCompany) {
          execute(
            req.db,
            `UPDATE company_settings SET company_name = ?, press_name = ?, logo_path = ?, address = ?, phones_json = ?, email = ?, tax_reg_no = ?, commercial_reg_no = ? WHERE id = 1`,
            savedCompany.company_name ?? 'PRINT MASTER ERP',
            savedCompany.press_name ?? 'المطبعة الحديثة المتخصصة',
            savedCompany.logo_path ?? null,
            savedCompany.address ?? null,
            savedCompany.phones_json ?? '["01000000000"]',
            savedCompany.email ?? null,
            savedCompany.tax_reg_no ?? null,
            savedCompany.commercial_reg_no ?? null
          );
        }
        // Keep current admin logged in cleanly across reset
        const adminRow = queryOne<{ id: number }>(req.db, `SELECT id FROM users WHERE username = 'admin'`);
        if (adminRow) {
          for (const s of activeSessions) {
            execute(
              req.db,
              `INSERT INTO user_sessions (user_id, token_hash, device_id, device_name, ip_address, user_agent, is_active, last_activity_at, expires_at, created_at)
               VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
              adminRow.id, s.token_hash, s.device_id, s.device_name, s.ip_address, s.user_agent, s.last_activity_at, s.expires_at, s.created_at
            );
          }
        }
        writeAuditLog(req.db, {
          userId: adminRow?.id ?? null,
          action: 'FACTORY_RESET',
          entityType: 'SYSTEM',
          newValues: { keepCompanyProfile: body.keepCompanyProfile, safetyBackupId: safetyBackup.backupLogId },
          severity: 'CRITICAL',
        });
      });
    });

    return {
      ok: true,
      safetyBackupId: safetyBackup.backupLogId,
      message: 'تمت إعادة تعيين البرنامج إلى حالة المصنع النظيفة (جميع الأرصدة صفر) مع حفظ نسخة احتياطية مشفرة احتياطية',
    };
  });
}
