import { calcPercentOfMinor, d, Decimal, PCT_SCALE, toScaledPct } from '@print-master/shared';
import { AppDb, execute, queryAll, queryOne, withTransaction } from '../db/connection.js';

interface TierRow {
  from_amount_minor: number;
  to_amount_minor: number | null;
  rate_pct_scaled: number;
}

export function computeTieredCommissionMinor(
  baseAmountMinor: number,
  tiers: TierRow[],
  tierMode: 'WHOLE_AMOUNT' | 'MARGINAL_SLABS',
  priorAccumulatedMinor = 0
): { commissionMinor: number; effectiveRateScaled: number } {
  if (baseAmountMinor <= 0 || tiers.length === 0) {
    return { commissionMinor: 0, effectiveRateScaled: 0 };
  }

  const sorted = [...tiers].sort((a, b) => a.from_amount_minor - b.from_amount_minor);

  if (tierMode === 'WHOLE_AMOUNT') {
    const cumulative = priorAccumulatedMinor + baseAmountMinor;
    let matchedTier = sorted[0];
    for (const t of sorted) {
      const upperOk = t.to_amount_minor === null || cumulative <= t.to_amount_minor;
      if (cumulative >= t.from_amount_minor && upperOk) {
        matchedTier = t;
        break;
      }
      if (cumulative > t.from_amount_minor) {
        matchedTier = t;
      }
    }
    const comm = calcPercentOfMinor(baseAmountMinor, matchedTier.rate_pct_scaled);
    return { commissionMinor: comm, effectiveRateScaled: matchedTier.rate_pct_scaled };
  }

  // MARGINAL_SLABS: apply each tier's rate only to the portion inside that slab
  let remaining = baseAmountMinor;
  let cursor = priorAccumulatedMinor;
  let totalComm = 0;

  for (const t of sorted) {
    if (remaining <= 0) break;
    const upper = t.to_amount_minor ?? Number.MAX_SAFE_INTEGER;
    if (cursor >= upper) continue;
    const startInSlab = Math.max(cursor, t.from_amount_minor);
    if (startInSlab < cursor) continue;
    const slabCapacity = upper - startInSlab;
    if (slabCapacity <= 0) continue;
    const portion = Math.min(remaining, slabCapacity);
    totalComm += calcPercentOfMinor(portion, t.rate_pct_scaled);
    remaining -= portion;
    cursor += portion;
  }

  const effRate =
    baseAmountMinor > 0
      ? d(totalComm)
          .div(d(baseAmountMinor))
          .mul(100)
          .mul(PCT_SCALE)
          .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
          .toNumber()
      : 0;

  return { commissionMinor: totalComm, effectiveRateScaled: effRate };
}

function selectMatchingRule(
  db: AppDb,
  salesRepId: number,
  basisTypes: string[],
  context: {
    customerId?: number;
    regionId?: number | null;
    itemIds?: number[];
    deliveryMethod?: string;
    docDate: string;
  }
) {
  const rep = queryOne<{ commission_plan_id: number | null; monthly_target_minor: number }>(
    db,
    `SELECT commission_plan_id, monthly_target_minor FROM sales_reps WHERE id = ?`,
    salesRepId
  );
  if (!rep) return null;

  const plans = queryAll<{
    id: number;
    basis: string;
    tier_mode: 'WHOLE_AMOUNT' | 'MARGINAL_SLABS';
    priority: number;
    prevent_duplicate: number;
  }>(
    db,
    `SELECT id, basis, tier_mode, priority, prevent_duplicate
     FROM commission_plans
     WHERE is_active = 1
       AND basis IN (${basisTypes.map(() => '?').join(',')})
       AND effective_from <= ?
       AND (effective_to IS NULL OR effective_to >= ?)
       ${rep.commission_plan_id ? 'AND (id = ? OR 1=1)' : ''}
     ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, priority ASC, id ASC`,
    ...basisTypes,
    context.docDate,
    context.docDate,
    ...(rep.commission_plan_id ? [rep.commission_plan_id, rep.commission_plan_id] : [0])
  );

  for (const plan of plans) {
    const rules = queryAll<{
      id: number;
      filter_customer_id: number | null;
      filter_region_id: number | null;
      filter_item_id: number | null;
      filter_delivery_method: string | null;
      min_target_attainment_pct_scaled: number;
      overdue_days_threshold: number;
      priority: number;
    }>(
      db,
      `SELECT * FROM commission_rules WHERE plan_id = ? AND is_active = 1 ORDER BY priority ASC, id ASC`,
      plan.id
    );

    for (const rule of rules) {
      if (rule.filter_customer_id && rule.filter_customer_id !== context.customerId) continue;
      if (rule.filter_region_id && rule.filter_region_id !== context.regionId) continue;
      if (rule.filter_item_id && !(context.itemIds ?? []).includes(rule.filter_item_id)) continue;
      if (rule.filter_delivery_method && rule.filter_delivery_method !== context.deliveryMethod) continue;

      if (rule.min_target_attainment_pct_scaled > 0 && rep.monthly_target_minor > 0) {
        const monthPrefix = context.docDate.slice(0, 7);
        const mtd = queryOne<{ total: number }>(
          db,
          `SELECT COALESCE(SUM(taxable_base_minor), 0) AS total
           FROM sales_invoices
           WHERE sales_rep_id = ? AND status = 'POSTED' AND invoice_date LIKE ?`,
          salesRepId,
          `${monthPrefix}%`
        );
        const attainment = d(mtd?.total ?? 0)
          .div(d(rep.monthly_target_minor))
          .mul(100);
        if (toScaledPct(attainment) < rule.min_target_attainment_pct_scaled) continue;
      }

      const tiers = queryAll<TierRow>(
        db,
        `SELECT from_amount_minor, to_amount_minor, rate_pct_scaled
         FROM commission_tiers WHERE rule_id = ? ORDER BY from_amount_minor ASC`,
        rule.id
      );
      if (tiers.length === 0) continue;

      return { plan, rule, tiers };
    }
  }

  return null;
}

export function evaluateCommissionForPostedSalesInvoice(
  db: AppDb,
  salesInvoiceId: number
): void {
  withTransaction(db, () => {
    const inv = queryOne<{
      id: number;
      sales_rep_id: number | null;
      customer_id: number;
      invoice_date: string;
      delivery_method: string;
      subtotal_minor: number;
      line_discount_minor: number;
      invoice_discount_minor: number;
      taxable_base_minor: number;
      cogs_minor: number;
    }>(db, `SELECT * FROM sales_invoices WHERE id = ?`, salesInvoiceId);

    if (!inv || !inv.sales_rep_id) return;

    // Prevent duplicate commission for same invoice
    const existing = queryOne<{ id: number }>(
      db,
      `SELECT id FROM commission_ledger
       WHERE source_doc_type = 'SALES_INVOICE' AND source_doc_id = ? AND status != 'SETTLED'`,
      salesInvoiceId
    );
    if (existing) return;

    const cust = queryOne<{ region_id: number | null }>(
      db,
      `SELECT region_id FROM customers WHERE id = ?`,
      inv.customer_id
    );
    const lines = queryAll<{ item_id: number }>(
      db,
      `SELECT item_id FROM sales_invoice_lines WHERE sales_invoice_id = ?`,
      salesInvoiceId
    );

    const matched = selectMatchingRule(
      db,
      inv.sales_rep_id,
      ['GROSS_SALES', 'NET_SALES', 'REALIZED_PROFIT', 'ACTUAL_COLLECTION'],
      {
        customerId: inv.customer_id,
        regionId: cust?.region_id ?? null,
        itemIds: lines.map((l) => l.item_id),
        deliveryMethod: inv.delivery_method,
        docDate: inv.invoice_date,
      }
    );

    if (!matched) return;

    if (matched.plan.basis === 'ACTUAL_COLLECTION') {
      // Create an ESTIMATED commission placeholder; EARNED arises on collection!
      const est = computeTieredCommissionMinor(inv.taxable_base_minor, matched.tiers, matched.plan.tier_mode);
      if (est.commissionMinor > 0) {
        execute(
          db,
          `INSERT INTO commission_ledger (
            sales_rep_id, plan_id, rule_id, source_doc_type, source_doc_id,
            base_amount_minor, rate_pct_scaled, commission_amount_minor, status, notes, created_at
          ) VALUES (?, ?, ?, 'SALES_INVOICE', ?, ?, ?, ?, 'ESTIMATED', 'عمولة تقديرية معلقة على التحصيل الفعلي', ?)`,
          inv.sales_rep_id,
          matched.plan.id,
          matched.rule.id,
          inv.id,
          inv.taxable_base_minor,
          est.effectiveRateScaled,
          est.commissionMinor,
          new Date().toISOString()
        );
      }
      return;
    }

    let baseMinor = inv.taxable_base_minor;
    if (matched.plan.basis === 'GROSS_SALES') baseMinor = inv.subtotal_minor;
    if (matched.plan.basis === 'REALIZED_PROFIT') {
      baseMinor = Math.max(0, inv.taxable_base_minor - inv.cogs_minor);
    }

    const monthPrefix = inv.invoice_date.slice(0, 7);
    const prior = queryOne<{ total: number }>(
      db,
      `SELECT COALESCE(SUM(base_amount_minor), 0) AS total
       FROM commission_ledger
       WHERE sales_rep_id = ? AND plan_id = ? AND status IN ('EARNED', 'APPROVED', 'PAYABLE', 'PAID')
         AND created_at LIKE ?`,
      inv.sales_rep_id,
      matched.plan.id,
      `${monthPrefix}%`
    );

    const calc = computeTieredCommissionMinor(
      baseMinor,
      matched.tiers,
      matched.plan.tier_mode,
      prior?.total ?? 0
    );
    if (calc.commissionMinor <= 0) return;

    execute(
      db,
      `INSERT INTO commission_ledger (
        sales_rep_id, plan_id, rule_id, source_doc_type, source_doc_id,
        base_amount_minor, rate_pct_scaled, commission_amount_minor, status, notes, created_at
      ) VALUES (?, ?, ?, 'SALES_INVOICE', ?, ?, ?, ?, 'EARNED', 'عمولة مكتسبة عن فاتورة مبيعات', ?)`,
      inv.sales_rep_id,
      matched.plan.id,
      matched.rule.id,
      inv.id,
      baseMinor,
      calc.effectiveRateScaled,
      calc.commissionMinor,
      new Date().toISOString()
    );
  });
}

export function evaluateCommissionForReceipt(db: AppDb, receiptVoucherId: number): void {
  withTransaction(db, () => {
    const rv = queryOne<{
      id: number;
      sales_rep_id: number | null;
      customer_id: number;
      sales_invoice_id: number | null;
      amount_minor: number;
      receipt_date: string;
    }>(db, `SELECT * FROM receipt_vouchers WHERE id = ?`, receiptVoucherId);
    if (!rv || !rv.sales_rep_id) return;

    const existing = queryOne<{ id: number }>(
      db,
      `SELECT id FROM commission_ledger WHERE source_doc_type = 'RECEIPT_VOUCHER' AND source_doc_id = ?`,
      receiptVoucherId
    );
    if (existing) return;

    const cust = queryOne<{ region_id: number | null }>(
      db,
      `SELECT region_id FROM customers WHERE id = ?`,
      rv.customer_id
    );

    const matched = selectMatchingRule(db, rv.sales_rep_id, ['ACTUAL_COLLECTION'], {
      customerId: rv.customer_id,
      regionId: cust?.region_id ?? null,
      docDate: rv.receipt_date,
    });
    if (!matched) return;

    const calc = computeTieredCommissionMinor(rv.amount_minor, matched.tiers, matched.plan.tier_mode);
    if (calc.commissionMinor <= 0) return;

    execute(
      db,
      `INSERT INTO commission_ledger (
        sales_rep_id, plan_id, rule_id, source_doc_type, source_doc_id,
        base_amount_minor, rate_pct_scaled, commission_amount_minor, status, notes, created_at
      ) VALUES (?, ?, ?, 'RECEIPT_VOUCHER', ?, ?, ?, ?, 'EARNED', 'عمولة مستحقة على التحصيل الفعلي', ?)`,
      rv.sales_rep_id,
      matched.plan.id,
      matched.rule.id,
      rv.id,
      rv.amount_minor,
      calc.effectiveRateScaled,
      calc.commissionMinor,
      new Date().toISOString()
    );
  });
}

export function adjustCommissionForInvoiceReversalOrReturn(
  db: AppDb,
  params: {
    salesInvoiceId: number;
    adjustmentType: 'SALES_RETURN' | 'AMENDMENT';
    sourceDocId: number;
    reversedBaseMinor: number;
    reason: string;
  }
): void {
  withTransaction(db, () => {
    const originals = queryAll<{
      id: number;
      sales_rep_id: number;
      plan_id: number;
      rule_id: number | null;
      base_amount_minor: number;
      rate_pct_scaled: number;
      commission_amount_minor: number;
      status: string;
    }>(
      db,
      `SELECT * FROM commission_ledger
       WHERE source_doc_type = 'SALES_INVOICE' AND source_doc_id = ? AND commission_amount_minor > 0`,
      params.salesInvoiceId
    );

    for (const orig of originals) {
      let adjustMinor = 0;
      if (params.reversedBaseMinor >= orig.base_amount_minor) {
        adjustMinor = -orig.commission_amount_minor;
      } else if (orig.base_amount_minor > 0) {
        adjustMinor = -d(orig.commission_amount_minor)
          .mul(d(params.reversedBaseMinor))
          .div(d(orig.base_amount_minor))
          .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
          .toNumber();
      }
      if (adjustMinor === 0) continue;

      // Preserve original row history! Mark original SETTLED only if fully cancelled, and record negative adjustment row
      if (params.reversedBaseMinor >= orig.base_amount_minor) {
        execute(db, `UPDATE commission_ledger SET status = 'SETTLED' WHERE id = ?`, orig.id);
      }

      execute(
        db,
        `INSERT INTO commission_ledger (
          sales_rep_id, plan_id, rule_id, source_doc_type, source_doc_id,
          base_amount_minor, rate_pct_scaled, commission_amount_minor, status,
          settlement_parent_id, notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SETTLED', ?, ?, ?)`,
        orig.sales_rep_id,
        orig.plan_id,
        orig.rule_id,
        params.adjustmentType,
        params.sourceDocId,
        -params.reversedBaseMinor,
        orig.rate_pct_scaled,
        adjustMinor,
        orig.id,
        params.reason,
        new Date().toISOString()
      );
    }
  });
}
