import { AppDb, execute, queryAll, queryOne } from '../db/connection.js';
import { addDays, todayInTimezone } from '@print-master/shared';

export interface NotificationInput {
  ruleCode: string;
  severity: 'INFO' | 'WARNING' | 'HIGH' | 'CRITICAL';
  title: string;
  message: string;
  entityType?: string | null;
  entityId?: number | null;
  assignedUserId?: number | null;
  assignedRoleId?: number | null;
  dueAt?: string | null;
}

export function createNotification(db: AppDb, input: NotificationInput): number {
  // Deduplicate open notifications for the same rule and entity
  if (input.entityType && input.entityId) {
    const existing = queryOne<{ id: number }>(
      db,
      `SELECT id FROM notifications
       WHERE rule_code = ? AND entity_type = ? AND entity_id = ? AND resolution_status IN ('OPEN', 'IN_PROGRESS')`,
      input.ruleCode,
      input.entityType,
      input.entityId
    );
    if (existing) {
      return existing.id;
    }
  }
  const res = execute(
    db,
    `INSERT INTO notifications (
      rule_code, severity, title, message, entity_type, entity_id,
      assigned_user_id, assigned_role_id, due_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.ruleCode,
    input.severity,
    input.title,
    input.message,
    input.entityType ?? null,
    input.entityId ?? null,
    input.assignedUserId ?? null,
    input.assignedRoleId ?? null,
    input.dueAt ?? null,
    new Date().toISOString()
  );
  return res.lastInsertRowid;
}

export function scanAndGenerateOperationalAlerts(db: AppDb): number {
  const today = todayInTimezone('Africa/Cairo');
  const soonDate = addDays(today, 7);
  let created = 0;

  // 1. Low stock & Paper depletion alerts
  const lowItems = queryAll<{
    item_id: number;
    code: string;
    name: string;
    item_type: string;
    qty_on_hand_scaled: number;
    min_stock_scaled: number;
    reorder_point_scaled: number;
  }>(
    db,
    `SELECT i.id AS item_id, i.code, i.name, i.item_type,
            COALESCE(SUM(wb.qty_on_hand_scaled), 0) AS qty_on_hand_scaled,
            i.min_stock_scaled, i.reorder_point_scaled
     FROM items i
     LEFT JOIN warehouse_balances wb ON wb.item_id = i.id
     WHERE i.is_active = 1 AND (i.min_stock_scaled > 0 OR i.reorder_point_scaled > 0)
     GROUP BY i.id
     HAVING qty_on_hand_scaled <= MAX(i.min_stock_scaled, i.reorder_point_scaled)`
  );
  for (const it of lowItems) {
    const isPaper = it.item_type === 'PAPER';
    const isEmpty = it.qty_on_hand_scaled <= 0;
    createNotification(db, {
      ruleCode: isEmpty ? 'STOCK_OUT' : isPaper ? 'PAPER_LOW' : 'LOW_STOCK',
      severity: isEmpty ? 'CRITICAL' : 'HIGH',
      title: isEmpty ? `نفاد مخزون: ${it.name}` : isPaper ? `قرب نفاد الورق: ${it.name}` : `انخفاض مخزون: ${it.name}`,
      message: `الرصيد الحالي للصنف ${it.code} وصل إلى الحد الحرج أو نفد.`,
      entityType: 'ITEM',
      entityId: it.item_id,
    });
    created++;
  }

  // 2. Overdue customer invoices
  const overdueInvoices = queryAll<{ id: number; doc_no: string; customer_id: number; due_date: string }>(
    db,
    `SELECT id, doc_no, customer_id, due_date FROM sales_invoices
     WHERE status = 'POSTED' AND remaining_minor > 0 AND due_date < ?`,
    today
  );
  for (const inv of overdueInvoices) {
    createNotification(db, {
      ruleCode: 'OVERDUE_COLLECTION',
      severity: 'HIGH',
      title: `تأخر تحصيل فاتورة ${inv.doc_no}`,
      message: `تجاوزت الفاتورة ${inv.doc_no} تاريخ الاستحقاق (${inv.due_date}) ولا يزال عليها رصيد مستحق.`,
      entityType: 'SALES_INVOICE',
      entityId: inv.id,
      dueAt: inv.due_date,
    });
    created++;
  }

  // 3. Supplier invoices nearing maturity
  const upcomingSup = queryAll<{ id: number; doc_no: string; due_date: string }>(
    db,
    `SELECT id, doc_no, due_date FROM purchase_invoices
     WHERE status = 'POSTED' AND remaining_minor > 0 AND due_date <= ?`,
    soonDate
  );
  for (const pinv of upcomingSup) {
    createNotification(db, {
      ruleCode: 'SUPPLIER_MATURITY',
      severity: pinv.due_date < today ? 'CRITICAL' : 'WARNING',
      title: `استحقاق مورد قريب: ${pinv.doc_no}`,
      message: `فاتورة المشتريات ${pinv.doc_no} تستحق بتاريخ ${pinv.due_date}.`,
      entityType: 'PURCHASE_INVOICE',
      entityId: pinv.id,
      dueAt: pinv.due_date,
    });
    created++;
  }

  // 4. Machine / Bank installments due soon or overdue
  const dueInst = queryAll<{ id: number; installment_no: number; due_date: string; financing_id: number }>(
    db,
    `SELECT id, installment_no, due_date, financing_id FROM asset_installments
     WHERE status != 'PAID' AND due_date <= ?`,
    soonDate
  );
  for (const inst of dueInst) {
    createNotification(db, {
      ruleCode: 'BANK_INSTALLMENT_DUE',
      severity: inst.due_date < today ? 'CRITICAL' : 'HIGH',
      title: `استحقاق قسط أصل/ماكينة #${inst.installment_no}`,
      message: `القسط رقم ${inst.installment_no} مستحق السداد بتاريخ ${inst.due_date}.`,
      entityType: 'ASSET_INSTALLMENT',
      entityId: inst.id,
      dueAt: inst.due_date,
    });
    created++;
  }

  // 5. Rep unhanded custody held > 3 days
  const delayedCustody = queryAll<{ id: number; doc_no: string; receipt_date: string; sales_rep_id: number }>(
    db,
    `SELECT id, doc_no, receipt_date, sales_rep_id FROM receipt_vouchers
     WHERE status = 'POSTED' AND custody_status = 'HELD_BY_REP' AND receipt_date <= ?`,
    addDays(today, -3)
  );
  for (const rv of delayedCustody) {
    createNotification(db, {
      ruleCode: 'REP_CUSTODY_DELAY',
      severity: 'HIGH',
      title: `تأخر توريد عهدة مندوب (${rv.doc_no})`,
      message: `سند القبض ${rv.doc_no} محصل بتاريخ ${rv.receipt_date} ولم يتم توريده للخزينة حتى الآن.`,
      entityType: 'RECEIPT_VOUCHER',
      entityId: rv.id,
    });
    created++;
  }

  // 6. Delayed production orders
  const delayedProd = queryAll<{ id: number; doc_no: string; target_delivery_date: string }>(
    db,
    `SELECT id, doc_no, target_delivery_date FROM production_orders
     WHERE status IN ('APPROVED', 'IN_PROGRESS', 'PARTIAL_COMPLETE') AND target_delivery_date < ?`,
    today
  );
  for (const po of delayedProd) {
    createNotification(db, {
      ruleCode: 'PRODUCTION_DELAY',
      severity: 'HIGH',
      title: `تأخر أمر تشغيل ${po.doc_no}`,
      message: `تجاوز أمر التشغيل ${po.doc_no} موعد التسليم المستهدف (${po.target_delivery_date}).`,
      entityType: 'PRODUCTION_ORDER',
      entityId: po.id,
      dueAt: po.target_delivery_date,
    });
    created++;
  }

  // 7. Preventive Maintenance due
  const dueMaint = queryAll<{ id: number; code: string; name: string; next_pm_due_date: string }>(
    db,
    `SELECT id, code, name, next_pm_due_date FROM machines
     WHERE status != 'RETIRED' AND next_pm_due_date IS NOT NULL AND next_pm_due_date <= ?`,
    soonDate
  );
  for (const m of dueMaint) {
    createNotification(db, {
      ruleCode: 'PREVENTIVE_MAINTENANCE_DUE',
      severity: 'WARNING',
      title: `صيانة وقائية مستحقة: ${m.name}`,
      message: `الماكينة ${m.code} (${m.name}) تستحق صيانة دورية بتاريخ ${m.next_pm_due_date}.`,
      entityType: 'MACHINE',
      entityId: m.id,
      dueAt: m.next_pm_due_date,
    });
    created++;
  }

  return created;
}
