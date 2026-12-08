import { verifyPassword } from '../core/security.js';
import { writeAuditLog } from '../core/audit.js';
import { AppDb, execute, queryAll, queryOne, withTransaction } from '../db/connection.js';
import { reverseJournalEntry } from './accounting.engine.js';
import { adjustCommissionForInvoiceReversalOrReturn } from './commissions.engine.js';
import { postStockMovement } from './inventory.engine.js';
import { createNotification } from './notifications.engine.js';

export type ControllableDocType = 'SALES_INVOICE' | 'PURCHASE_INVOICE' | 'RECEIPT_VOUCHER' | 'PAYMENT_VOUCHER';

export interface ReversalImpactPreview {
  docType: ControllableDocType;
  docId: number;
  docNo: string;
  currentStatus: string;
  canCancelDirectly: boolean;
  blockingDependencies: Array<{ docType: string; docId: number; docNo: string; reason: string }>;
  accountingEntriesToReverse: number[];
  stockReversalLinesCount: number;
  customerBalanceDeltaMinor: number;
  supplierBalanceDeltaMinor: number;
  commissionDeltaMinor: number;
  treasuryDeltaMinor: number;
  repCustodyDeltaMinor: number;
  requiresManagerPassword: boolean;
}

export function previewDocumentReversalImpact(
  db: AppDb,
  docType: ControllableDocType,
  docId: number
): ReversalImpactPreview {
  const settings = queryOne<{ require_manager_password_for_amend: number }>(
    db,
    `SELECT require_manager_password_for_amend FROM company_settings WHERE id = 1`
  );
  const requiresManagerPassword = settings?.require_manager_password_for_amend === 1;

  if (docType === 'SALES_INVOICE') {
    const inv = queryOne<{
      id: number;
      doc_no: string;
      status: string;
      total_minor: number;
      paid_minor: number;
      journal_entry_id: number | null;
      cogs_journal_entry_id: number | null;
      stock_transaction_id: number | null;
    }>(db, `SELECT * FROM sales_invoices WHERE id = ?`, docId);
    if (!inv) throw new Error('فاتورة المبيعات غير موجودة');

    const blocking: ReversalImpactPreview['blockingDependencies'] = [];

    // Check active receipts linked directly or via allocations
    const linkedReceipts = queryAll<{ id: number; doc_no: string }>(
      db,
      `SELECT DISTINCT rv.id, rv.doc_no
       FROM receipt_vouchers rv
       LEFT JOIN receipt_invoice_allocations ria ON ria.receipt_voucher_id = rv.id
       WHERE rv.status = 'POSTED' AND (rv.sales_invoice_id = ? OR ria.sales_invoice_id = ?)`,
      docId,
      docId
    );
    for (const r of linkedReceipts) {
      blocking.push({
        docType: 'RECEIPT_VOUCHER',
        docId: r.id,
        docNo: r.doc_no,
        reason: 'يوجد سند قبض/تحصيل مرتبط بالفاتورة ويجب عكسه أولًا قبل إلغاء الفاتورة',
      });
    }

    const linkedReturns = queryAll<{ id: number; doc_no: string }>(
      db,
      `SELECT id, doc_no FROM sales_returns WHERE sales_invoice_id = ? AND status = 'POSTED'`,
      docId
    );
    for (const sr of linkedReturns) {
      blocking.push({
        docType: 'SALES_RETURN',
        docId: sr.id,
        docNo: sr.doc_no,
        reason: 'يوجد مردود مبيعات مرتبط بالفاتورة ويجب معالجته أولًا',
      });
    }

    const linkedDeliveries = queryAll<{ id: number; doc_no: string }>(
      db,
      `SELECT id, doc_no FROM delivery_notes WHERE sales_invoice_id = ? AND status = 'POSTED'`,
      docId
    );
    for (const dn of linkedDeliveries) {
      blocking.push({
        docType: 'DELIVERY_NOTE',
        docId: dn.id,
        docNo: dn.doc_no,
        reason: 'يوجد إذن تسليم مرتبط بالفاتورة ويجب إلغاؤه/عكسه أولًا',
      });
    }

    const commSum = queryOne<{ total: number }>(
      db,
      `SELECT COALESCE(SUM(commission_amount_minor), 0) AS total
       FROM commission_ledger WHERE source_doc_type = 'SALES_INVOICE' AND source_doc_id = ?`,
      docId
    );

    const jeIds = [inv.journal_entry_id, inv.cogs_journal_entry_id].filter(
      (x): x is number => typeof x === 'number'
    );
    const stkCount = inv.stock_transaction_id
      ? queryOne<{ cnt: number }>(
          db,
          `SELECT COUNT(*) AS cnt FROM stock_ledger_entries WHERE stock_transaction_id = ?`,
          inv.stock_transaction_id
        )?.cnt ?? 0
      : 0;

    return {
      docType,
      docId: inv.id,
      docNo: inv.doc_no,
      currentStatus: inv.status,
      canCancelDirectly: inv.status === 'POSTED' && blocking.length === 0,
      blockingDependencies: blocking,
      accountingEntriesToReverse: jeIds,
      stockReversalLinesCount: stkCount,
      customerBalanceDeltaMinor: -inv.total_minor,
      supplierBalanceDeltaMinor: 0,
      commissionDeltaMinor: -(commSum?.total ?? 0),
      treasuryDeltaMinor: 0,
      repCustodyDeltaMinor: 0,
      requiresManagerPassword,
    };
  }

  if (docType === 'PURCHASE_INVOICE') {
    const pinv = queryOne<{
      id: number;
      doc_no: string;
      status: string;
      total_minor: number;
      journal_entry_id: number | null;
      stock_transaction_id: number | null;
    }>(db, `SELECT * FROM purchase_invoices WHERE id = ?`, docId);
    if (!pinv) throw new Error('فاتورة المشتريات غير موجودة');

    const blocking: ReversalImpactPreview['blockingDependencies'] = [];
    const linkedPayments = queryAll<{ id: number; doc_no: string }>(
      db,
      `SELECT id, doc_no FROM payment_vouchers WHERE purchase_invoice_id = ? AND status = 'POSTED'`,
      docId
    );
    for (const p of linkedPayments) {
      blocking.push({
        docType: 'PAYMENT_VOUCHER',
        docId: p.id,
        docNo: p.doc_no,
        reason: 'يوجد سند صرف مرتبط بفاتورة المشتريات ويجب عكسه أولًا',
      });
    }
    const linkedRet = queryAll<{ id: number; doc_no: string }>(
      db,
      `SELECT id, doc_no FROM purchase_returns WHERE purchase_invoice_id = ? AND status = 'POSTED'`,
      docId
    );
    for (const r of linkedRet) {
      blocking.push({
        docType: 'PURCHASE_RETURN',
        docId: r.id,
        docNo: r.doc_no,
        reason: 'يوجد مردود مشتريات مرتبط بالفاتورة',
      });
    }

    const stkCount = pinv.stock_transaction_id
      ? queryOne<{ cnt: number }>(
          db,
          `SELECT COUNT(*) AS cnt FROM stock_ledger_entries WHERE stock_transaction_id = ?`,
          pinv.stock_transaction_id
        )?.cnt ?? 0
      : 0;

    return {
      docType,
      docId: pinv.id,
      docNo: pinv.doc_no,
      currentStatus: pinv.status,
      canCancelDirectly: pinv.status === 'POSTED' && blocking.length === 0,
      blockingDependencies: blocking,
      accountingEntriesToReverse: pinv.journal_entry_id ? [pinv.journal_entry_id] : [],
      stockReversalLinesCount: stkCount,
      customerBalanceDeltaMinor: 0,
      supplierBalanceDeltaMinor: -pinv.total_minor,
      commissionDeltaMinor: 0,
      treasuryDeltaMinor: 0,
      repCustodyDeltaMinor: 0,
      requiresManagerPassword,
    };
  }

  if (docType === 'RECEIPT_VOUCHER') {
    const rv = queryOne<{
      id: number;
      doc_no: string;
      status: string;
      amount_minor: number;
      target_type: string;
      custody_status: string;
      journal_entry_id: number | null;
    }>(db, `SELECT * FROM receipt_vouchers WHERE id = ?`, docId);
    if (!rv) throw new Error('سند القبض غير موجود');

    const blocking: ReversalImpactPreview['blockingDependencies'] = [];
    const handover = queryOne<{ id: number; doc_no: string; status: string }>(
      db,
      `SELECT h.id, h.doc_no, h.status
       FROM rep_custody_handover_items hi
       JOIN rep_custody_handovers h ON h.id = hi.handover_id
       WHERE hi.receipt_voucher_id = ? AND h.status != 'CANCELLED'`,
      docId
    );
    if (handover) {
      blocking.push({
        docType: 'CUSTODY_HANDOVER',
        docId: handover.id,
        docNo: handover.doc_no,
        reason: 'تم إدراج سند القبض ضمن تسليم عهدة للخزينة ويجب معالجة التسليم أولًا',
      });
    }

    return {
      docType,
      docId: rv.id,
      docNo: rv.doc_no,
      currentStatus: rv.status,
      canCancelDirectly: rv.status === 'POSTED' && blocking.length === 0,
      blockingDependencies: blocking,
      accountingEntriesToReverse: rv.journal_entry_id ? [rv.journal_entry_id] : [],
      stockReversalLinesCount: 0,
      customerBalanceDeltaMinor: rv.amount_minor,
      supplierBalanceDeltaMinor: 0,
      commissionDeltaMinor: 0,
      treasuryDeltaMinor: rv.target_type === 'TREASURY_DIRECT' ? -rv.amount_minor : 0,
      repCustodyDeltaMinor: rv.target_type === 'REP_CUSTODY' ? -rv.amount_minor : 0,
      requiresManagerPassword,
    };
  }

  // PAYMENT_VOUCHER
  const pv = queryOne<{
    id: number;
    doc_no: string;
    status: string;
    amount_minor: number;
    payee_type: string;
    journal_entry_id: number | null;
  }>(db, `SELECT * FROM payment_vouchers WHERE id = ?`, docId);
  if (!pv) throw new Error('سند الصرف غير موجود');

  return {
    docType,
    docId: pv.id,
    docNo: pv.doc_no,
    currentStatus: pv.status,
    canCancelDirectly: pv.status === 'POSTED',
    blockingDependencies: [],
    accountingEntriesToReverse: pv.journal_entry_id ? [pv.journal_entry_id] : [],
    stockReversalLinesCount: 0,
    customerBalanceDeltaMinor: 0,
    supplierBalanceDeltaMinor: pv.payee_type === 'SUPPLIER' ? pv.amount_minor : 0,
    commissionDeltaMinor: 0,
    treasuryDeltaMinor: pv.amount_minor,
    repCustodyDeltaMinor: 0,
    requiresManagerPassword,
  };
}

export function executeControlledCancellation(
  db: AppDb,
  params: {
    docType: ControllableDocType;
    docId: number;
    reason: string;
    confirmStep1: boolean;
    confirmStep2: boolean;
    managerPassword?: string;
    userId: number;
    markAmended?: boolean;
  }
) {
  if (!params.reason || params.reason.trim().length < 3) {
    throw new Error('يجب إدخال سبب واضح لإلغاء أو تعديل المستند المعتمد');
  }
  if (!params.confirmStep1 || !params.confirmStep2) {
    throw new Error('يجب إتمام التأكيد الأول والتأكيد الثاني قبل تنفيذ الإلغاء أو التعديل');
  }

  const preview = previewDocumentReversalImpact(db, params.docType, params.docId);
  if (preview.currentStatus !== 'POSTED') {
    throw new Error('لا يمكن إلغاء/عكس مستند غير مرحل عبر هذه الآلية');
  }
  if (!preview.canCancelDirectly) {
    const first = preview.blockingDependencies[0];
    throw new Error(`تعذر التنفيذ لوجود مستند مرتبط (${first.docNo}): ${first.reason}`);
  }

  if (preview.requiresManagerPassword) {
    if (!params.managerPassword) {
      throw new Error('مطلوب إدخال كلمة مرور المدير لاعتماد إلغاء أو تعديل المستند');
    }
    const adminOrCurrent = queryAll<{ id: number; password_hash: string; role_code: string }>(
      db,
      `SELECT u.id, u.password_hash, r.code AS role_code
       FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.is_active = 1 AND (u.id = ? OR r.code IN ('SUPER_ADMIN', 'CFO_ACCOUNTANT'))`,
      params.userId
    );
    const verified = adminOrCurrent.some((u) => verifyPassword(params.managerPassword!, u.password_hash));
    if (!verified) {
      throw new Error('كلمة مرور المدير أو المعتمد غير صحيحة');
    }
  }

  return withTransaction(db, () => {
    const now = new Date().toISOString();
    const today = now.slice(0, 10);
    const targetStatus = params.markAmended ? 'AMENDED' : 'CANCELLED';

    if (params.docType === 'SALES_INVOICE') {
      const inv = queryOne<Record<string, unknown>>(
        db,
        `SELECT * FROM sales_invoices WHERE id = ?`,
        params.docId
      )!;
      const lines = queryAll<Record<string, unknown>>(
        db,
        `SELECT * FROM sales_invoice_lines WHERE sales_invoice_id = ?`,
        params.docId
      );

      // Save version snapshot
      const existingVersions = queryOne<{ cnt: number }>(
        db,
        `SELECT COUNT(*) AS cnt FROM document_versions WHERE entity_type = 'SALES_INVOICE' AND entity_id = ?`,
        params.docId
      );
      execute(
        db,
        `INSERT INTO document_versions (entity_type, entity_id, version_no, snapshot_json, change_reason, changed_by, created_at)
         VALUES ('SALES_INVOICE', ?, ?, ?, ?, ?, ?)`,
        params.docId,
        (existingVersions?.cnt ?? 0) + 1,
        JSON.stringify({ header: inv, lines }),
        params.reason,
        params.userId,
        now
      );

      // Reverse journal entries
      for (const jeId of preview.accountingEntriesToReverse) {
        reverseJournalEntry(db, jeId, params.userId, params.reason, today);
      }

      // Reverse stock movement if any
      if (typeof inv.stock_transaction_id === 'number') {
        const stkEntries = queryAll<{
          item_id: number;
          book_edition_id: number | null;
          uom_id: number;
          qty_uom_scaled: number;
          unit_cost_minor: number;
        }>(
          db,
          `SELECT item_id, book_edition_id, uom_id, qty_uom_scaled, unit_cost_minor
           FROM stock_ledger_entries WHERE stock_transaction_id = ? AND movement_dir = 'OUT'`,
          inv.stock_transaction_id
        );
        if (stkEntries.length > 0) {
          postStockMovement(db, {
            branchId: Number(inv.branch_id),
            docType: 'REVERSAL',
            docDate: today,
            toWarehouseId: Number(inv.warehouse_id),
            refDocType: 'SALES_INVOICE_CANCEL',
            refDocId: params.docId,
            notes: `عكس حركة مخزون فاتورة ${inv.doc_no} - ${params.reason}`,
            userId: params.userId,
            lines: stkEntries.map((e) => ({
              itemId: e.item_id,
              bookEditionId: e.book_edition_id,
              uomId: e.uom_id,
              qtyUomScaled: e.qty_uom_scaled,
              unitCostMinor: e.unit_cost_minor,
            })),
          });
        }
      }

      // Adjust commission without erasing history
      adjustCommissionForInvoiceReversalOrReturn(db, {
        salesInvoiceId: params.docId,
        adjustmentType: 'AMENDMENT',
        sourceDocId: params.docId,
        reversedBaseMinor: Number(inv.taxable_base_minor),
        reason: `تسوية عمولة بسبب ${params.markAmended ? 'تعديل' : 'إلغاء'} الفاتورة ${inv.doc_no}: ${params.reason}`,
      });

      execute(
        db,
        `UPDATE sales_invoices SET status = ?, cancelled_at = ?, updated_at = ? WHERE id = ?`,
        targetStatus,
        now,
        now,
        params.docId
      );
    } else if (params.docType === 'PURCHASE_INVOICE') {
      const pinv = queryOne<Record<string, unknown>>(
        db,
        `SELECT * FROM purchase_invoices WHERE id = ?`,
        params.docId
      )!;
      const lines = queryAll<Record<string, unknown>>(
        db,
        `SELECT * FROM purchase_invoice_lines WHERE purchase_invoice_id = ?`,
        params.docId
      );
      const existingVersions = queryOne<{ cnt: number }>(
        db,
        `SELECT COUNT(*) AS cnt FROM document_versions WHERE entity_type = 'PURCHASE_INVOICE' AND entity_id = ?`,
        params.docId
      );
      execute(
        db,
        `INSERT INTO document_versions (entity_type, entity_id, version_no, snapshot_json, change_reason, changed_by, created_at)
         VALUES ('PURCHASE_INVOICE', ?, ?, ?, ?, ?, ?)`,
        params.docId,
        (existingVersions?.cnt ?? 0) + 1,
        JSON.stringify({ header: pinv, lines }),
        params.reason,
        params.userId,
        now
      );

      for (const jeId of preview.accountingEntriesToReverse) {
        reverseJournalEntry(db, jeId, params.userId, params.reason, today);
      }

      if (typeof pinv.stock_transaction_id === 'number') {
        const stkEntries = queryAll<{
          item_id: number;
          book_edition_id: number | null;
          uom_id: number;
          qty_uom_scaled: number;
        }>(
          db,
          `SELECT item_id, book_edition_id, uom_id, qty_uom_scaled
           FROM stock_ledger_entries WHERE stock_transaction_id = ? AND movement_dir = 'IN'`,
          pinv.stock_transaction_id
        );
        if (stkEntries.length > 0) {
          postStockMovement(db, {
            branchId: Number(pinv.branch_id),
            docType: 'REVERSAL',
            docDate: today,
            fromWarehouseId: Number(pinv.warehouse_id),
            refDocType: 'PURCHASE_INVOICE_CANCEL',
            refDocId: params.docId,
            notes: `عكس استلام مشتريات ${pinv.doc_no} - ${params.reason}`,
            userId: params.userId,
            lines: stkEntries.map((e) => ({
              itemId: e.item_id,
              bookEditionId: e.book_edition_id,
              uomId: e.uom_id,
              qtyUomScaled: e.qty_uom_scaled,
            })),
          });
        }
      }

      execute(
        db,
        `UPDATE purchase_invoices SET status = ?, cancelled_at = ?, updated_at = ? WHERE id = ?`,
        targetStatus,
        now,
        now,
        params.docId
      );
    } else if (params.docType === 'RECEIPT_VOUCHER') {
      const rv = queryOne<{
        id: number;
        doc_no: string;
        amount_minor: number;
        sales_invoice_id: number | null;
        target_type: string;
        treasury_id: number | null;
        journal_entry_id: number | null;
      }>(db, `SELECT * FROM receipt_vouchers WHERE id = ?`, params.docId)!;

      for (const jeId of preview.accountingEntriesToReverse) {
        reverseJournalEntry(db, jeId, params.userId, params.reason, today);
      }

      if (rv.target_type === 'TREASURY_DIRECT' && rv.treasury_id) {
        execute(
          db,
          `UPDATE treasuries SET current_balance_minor = current_balance_minor - ? WHERE id = ?`,
          rv.amount_minor,
          rv.treasury_id
        );
      }

      // Restore invoice paid/remaining
      const allocs = queryAll<{ sales_invoice_id: number; allocated_minor: number }>(
        db,
        `SELECT sales_invoice_id, allocated_minor FROM receipt_invoice_allocations WHERE receipt_voucher_id = ?`,
        rv.id
      );
      if (allocs.length > 0) {
        for (const a of allocs) {
          execute(
            db,
            `UPDATE sales_invoices SET paid_minor = MAX(0, paid_minor - ?), remaining_minor = remaining_minor + ? WHERE id = ?`,
            a.allocated_minor,
            a.allocated_minor,
            a.sales_invoice_id
          );
        }
      } else if (rv.sales_invoice_id) {
        execute(
          db,
          `UPDATE sales_invoices SET paid_minor = MAX(0, paid_minor - ?), remaining_minor = remaining_minor + ? WHERE id = ?`,
          rv.amount_minor,
          rv.amount_minor,
          rv.sales_invoice_id
        );
      }

      execute(
        db,
        `UPDATE receipt_vouchers SET status = 'CANCELLED', cancelled_at = ? WHERE id = ?`,
        now,
        params.docId
      );
    } else if (params.docType === 'PAYMENT_VOUCHER') {
      const pv = queryOne<{
        id: number;
        doc_no: string;
        amount_minor: number;
        treasury_id: number;
        purchase_invoice_id: number | null;
      }>(db, `SELECT * FROM payment_vouchers WHERE id = ?`, params.docId)!;

      for (const jeId of preview.accountingEntriesToReverse) {
        reverseJournalEntry(db, jeId, params.userId, params.reason, today);
      }

      execute(
        db,
        `UPDATE treasuries SET current_balance_minor = current_balance_minor + ? WHERE id = ?`,
        pv.amount_minor,
        pv.treasury_id
      );
      if (pv.purchase_invoice_id) {
        execute(
          db,
          `UPDATE purchase_invoices SET paid_minor = MAX(0, paid_minor - ?), remaining_minor = remaining_minor + ? WHERE id = ?`,
          pv.amount_minor,
          pv.amount_minor,
          pv.purchase_invoice_id
        );
      }

      execute(
        db,
        `UPDATE payment_vouchers SET status = 'CANCELLED', cancelled_at = ? WHERE id = ?`,
        now,
        params.docId
      );
    }

    writeAuditLog(db, {
      userId: params.userId,
      action: params.markAmended ? 'AMEND_POSTED_DOCUMENT' : 'CANCEL_POSTED_DOCUMENT',
      entityType: params.docType,
      entityId: params.docId,
      docNo: preview.docNo,
      reason: params.reason,
      oldValues: preview,
      newValues: { status: targetStatus },
      severity: 'CRITICAL',
    });

    createNotification(db, {
      ruleCode: 'SENSITIVE_DOC_CANCELLATION',
      severity: 'CRITICAL',
      title: `${params.markAmended ? 'تعديل' : 'إلغاء'} مستند معتمد: ${preview.docNo}`,
      message: `قام المستخدم رقم ${params.userId} بـ ${params.markAmended ? 'تعديل' : 'إلغاء'} المستند ${preview.docNo}. السبب: ${params.reason}`,
      entityType: params.docType,
      entityId: params.docId,
    });

    return { ok: true, docNo: preview.docNo, status: targetStatus };
  });
}
