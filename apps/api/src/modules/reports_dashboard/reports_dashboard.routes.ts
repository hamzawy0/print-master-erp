import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { daysBetween, todayInTimezone } from '@print-master/shared';
import { canViewCost, canViewProfit, requireAuth } from '../../core/security.js';
import { queryAll, queryOne } from '../../db/connection.js';
import {
  getBalanceSheet,
  getCashFlowStatement,
  getIncomeStatement,
  getTrialBalance,
} from '../../engines/accounting.engine.js';

export async function reportsDashboardRoutes(app: FastifyInstance): Promise<void> {
  // ---------------- EXECUTIVE DASHBOARD ----------------
  app.get('/api/dashboard', { preHandler: requireAuth }, async (req) => {
    const q = req.query as { fromDate?: string; toDate?: string; branchId?: string };
    const today = todayInTimezone();
    const monthStart = `${today.slice(0, 7)}-01`;
    const fromDate = q.fromDate || `${today.slice(0, 4)}-01-01`;
    const toDate = q.toDate || today;
    const u = req.authUser!;
    const isRepOnly = u.roleCode === 'SALES_REP' && u.salesRepId;

    const pnl = getIncomeStatement(req.db, { fromDate, toDate });
    const cashFlow = getCashFlowStatement(req.db, { fromDate, toDate });

    const grossSalesRow = queryOne<{ gross: number; net: number }>(
      req.db,
      `SELECT COALESCE(SUM(subtotal_minor), 0) AS gross, COALESCE(SUM(taxable_base_minor), 0) AS net
       FROM sales_invoices WHERE status = 'POSTED' AND invoice_date BETWEEN ? AND ? ${isRepOnly ? `AND sales_rep_id = ${u.salesRepId}` : ''}`,
      fromDate, toDate
    );
    const purchasesRow = queryOne<{ total: number }>(
      req.db,
      `SELECT COALESCE(SUM(total_minor), 0) AS total
       FROM purchase_invoices WHERE status = 'POSTED' AND invoice_date BETWEEN ? AND ?`,
      fromDate, toDate
    );
    const treasuryBalances = queryAll<{ treasury_type: string; total: number }>(
      req.db,
      `SELECT treasury_type, COALESCE(SUM(current_balance_minor), 0) AS total FROM treasuries WHERE is_active = 1 GROUP BY treasury_type`
    );
    const cashSafesMinor = treasuryBalances.find((t) => t.treasury_type === 'CASH_SAFE')?.total ?? 0;
    const banksMinor = treasuryBalances
      .filter((t) => t.treasury_type !== 'CASH_SAFE')
      .reduce((s, t) => s + t.total, 0);

    const receivablesRow = queryOne<{ total: number }>(
      req.db,
      `SELECT COALESCE(SUM(remaining_minor), 0) AS total FROM sales_invoices WHERE status = 'POSTED' ${isRepOnly ? `AND sales_rep_id = ${u.salesRepId}` : ''}`
    );
    const payablesRow = queryOne<{ total: number }>(
      req.db,
      `SELECT COALESCE(SUM(remaining_minor), 0) AS total FROM purchase_invoices WHERE status = 'POSTED'`
    );
    const upcomingInstallments = queryOne<{ total: number }>(
      req.db,
      `SELECT COALESCE(SUM(total_installment_minor), 0) AS total FROM asset_installments WHERE status != 'PAID'`
    );

    const prodStats = queryOne<{
      totalOrders: number;
      delayedOrders: number;
      completedQtyScaled: number;
      scrapQtyScaled: number;
    }>(
      req.db,
      `SELECT COUNT(*) AS totalOrders,
              SUM(CASE WHEN status IN ('APPROVED', 'IN_PROGRESS', 'PARTIAL_COMPLETE') AND target_delivery_date < ? THEN 1 ELSE 0 END) AS delayedOrders,
              COALESCE(SUM(qty_completed_scaled), 0) AS completedQtyScaled,
              COALESCE(SUM(qty_scrap_scaled), 0) AS scrapQtyScaled
       FROM production_orders WHERE status != 'CANCELLED'`,
      today
    );

    const dailyProd = queryOne<{ qty: number }>(
      req.db,
      `SELECT COALESCE(SUM(good_qty_scaled), 0) AS qty FROM production_outputs WHERE output_date = ?`,
      today
    );
    const monthlyProd = queryOne<{ qty: number }>(
      req.db,
      `SELECT COALESCE(SUM(good_qty_scaled), 0) AS qty FROM production_outputs WHERE output_date >= ?`,
      monthStart
    );

    const invByType = queryAll<{ warehouse_type: string; total_value_minor: number }>(
      req.db,
      `SELECT w.warehouse_type, COALESCE(SUM(wb.total_value_minor), 0) AS total_value_minor
       FROM warehouses w LEFT JOIN warehouse_balances wb ON wb.warehouse_id = w.id
       GROUP BY w.warehouse_type`
    );
    const invMap = new Map(invByType.map((x) => [x.warehouse_type, x.total_value_minor]));
    const lowStockCount = queryOne<{ cnt: number }>(
      req.db,
      `SELECT COUNT(*) AS cnt FROM (
         SELECT i.id, COALESCE(SUM(wb.qty_on_hand_scaled), 0) AS qty, i.min_stock_scaled, i.reorder_point_scaled
         FROM items i LEFT JOIN warehouse_balances wb ON wb.item_id = i.id
         WHERE i.is_active = 1 AND (i.min_stock_scaled > 0 OR i.reorder_point_scaled > 0)
         GROUP BY i.id HAVING qty <= MAX(i.min_stock_scaled, i.reorder_point_scaled)
       )`
    );

    const topCustomers = queryAll(
      req.db,
      `SELECT c.id, c.code, c.name, SUM(si.total_minor) AS total_sales_minor
       FROM sales_invoices si JOIN customers c ON c.id = si.customer_id
       WHERE si.status = 'POSTED' ${isRepOnly ? `AND si.sales_rep_id = ${u.salesRepId}` : ''}
       GROUP BY c.id ORDER BY total_sales_minor DESC LIMIT 5`
    );

    const topProducts = queryAll(
      req.db,
      `SELECT i.id, i.code, i.name, SUM(sil.qty_scaled) AS total_qty_scaled, SUM(sil.line_total_minor) AS total_sales_minor
       FROM sales_invoice_lines sil
       JOIN sales_invoices si ON si.id = sil.sales_invoice_id
       JOIN items i ON i.id = sil.item_id
       WHERE si.status = 'POSTED'
       GROUP BY i.id ORDER BY total_sales_minor DESC LIMIT 5`
    );

    const salesByRegion = queryAll(
      req.db,
      `SELECT reg.id AS region_id, COALESCE(reg.name, 'غير محدد') AS region_name, SUM(si.total_minor) AS total_sales_minor
       FROM sales_invoices si
       JOIN customers c ON c.id = si.customer_id
       LEFT JOIN regions reg ON reg.id = c.region_id
       WHERE si.status = 'POSTED'
       GROUP BY reg.id ORDER BY total_sales_minor DESC`
    );

    const repPerformance = queryAll(
      req.db,
      `SELECT sr.id, sr.name, sr.monthly_target_minor,
              COALESCE((SELECT SUM(si.total_minor) FROM sales_invoices si WHERE si.sales_rep_id = sr.id AND si.status = 'POSTED'), 0) AS sales_minor,
              COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.sales_rep_id = sr.id AND rv.status = 'POSTED'), 0) AS collected_minor
       FROM sales_reps sr ORDER BY sales_minor DESC`
    );

    const collectionsTotal = queryOne<{ total: number }>(
      req.db,
      `SELECT COALESCE(SUM(amount_minor), 0) AS total FROM receipt_vouchers WHERE status = 'POSTED' AND receipt_date BETWEEN ? AND ? ${isRepOnly ? `AND sales_rep_id = ${u.salesRepId}` : ''}`,
      fromDate, toDate
    );

    const showCost = canViewCost(u);
    const showProfit = canViewProfit(u);

    // Monthly Sales, Costs/Expenses, & Net Profit series for Dashboard Graphics
    const monthlyRaw = queryAll<{
      ym: string;
      sales_minor: number;
      cogs_minor: number;
      expenses_minor: number;
    }>(
      req.db,
      `SELECT substr(je.posting_date, 1, 7) AS ym,
              COALESCE(SUM(CASE WHEN a.account_type = 'REVENUE' THEN jl.credit_minor - jl.debit_minor ELSE 0 END), 0) AS sales_minor,
              COALESCE(SUM(CASE WHEN a.account_type IN ('COGS', 'PRODUCTION_COST') THEN jl.debit_minor - jl.credit_minor ELSE 0 END), 0) AS cogs_minor,
              COALESCE(SUM(CASE WHEN a.account_type = 'EXPENSE' THEN jl.debit_minor - jl.credit_minor ELSE 0 END), 0) AS expenses_minor
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE je.status IN ('POSTED', 'REVERSED') AND je.posting_date BETWEEN ? AND ?
       GROUP BY substr(je.posting_date, 1, 7)
       ORDER BY ym ASC`,
      fromDate,
      toDate
    );

    const monthNames = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
    const monthlySeries = monthlyRaw.map((m) => {
      const monthIdx = Math.max(0, Math.min(11, Number(m.ym.slice(5, 7)) - 1));
      const profitMinor = m.sales_minor - m.cogs_minor - m.expenses_minor;
      return {
        ym: m.ym,
        label: `${monthNames[monthIdx]} ${m.ym.slice(0, 4)}`,
        salesMinor: m.sales_minor,
        cogsMinor: showCost ? m.cogs_minor : null,
        expensesMinor: showProfit ? m.expenses_minor : null,
        netProfitMinor: showProfit ? profitMinor : null,
      };
    });

    const expenseBreakdown = showProfit
      ? queryAll<{ code: string; name_ar: string; amount_minor: number }>(
          req.db,
          `SELECT a.code, a.name_ar, COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS amount_minor
           FROM journal_lines jl
           JOIN journal_entries je ON je.id = jl.journal_entry_id
           JOIN accounts a ON a.id = jl.account_id
           WHERE je.status IN ('POSTED', 'REVERSED')
             AND a.account_type = 'EXPENSE'
             AND je.posting_date BETWEEN ? AND ?
           GROUP BY a.id
           HAVING amount_minor != 0
           ORDER BY amount_minor DESC`,
          fromDate,
          toDate
        )
      : [];

    return {
      period: { fromDate, toDate },
      financial: {
        grossSalesMinor: grossSalesRow?.gross ?? 0,
        netSalesMinor: grossSalesRow?.net ?? 0,
        purchasesMinor: showCost ? purchasesRow?.total ?? 0 : null,
        expensesMinor: showProfit ? pnl.totalExpensesMinor : null,
        netProfitMinor: showProfit ? pnl.netProfitMinor : null,
        cashSafesMinor: isRepOnly ? null : cashSafesMinor,
        banksMinor: isRepOnly ? null : banksMinor,
        customerReceivablesMinor: receivablesRow?.total ?? 0,
        supplierPayablesMinor: isRepOnly ? null : payablesRow?.total ?? 0,
        upcomingObligationsMinor: isRepOnly ? null : (payablesRow?.total ?? 0) + (upcomingInstallments?.total ?? 0),
        netCashFlowMinor: isRepOnly ? null : cashFlow.netCashChangeMinor,
      },
      monthlySeries,
      expenseBreakdown,
      production: {
        totalOrders: prodStats?.totalOrders ?? 0,
        delayedOrders: prodStats?.delayedOrders ?? 0,
        dailyQtyScaled: dailyProd?.qty ?? 0,
        monthlyQtyScaled: monthlyProd?.qty ?? 0,
        completedQtyScaled: prodStats?.completedQtyScaled ?? 0,
        scrapQtyScaled: prodStats?.scrapQtyScaled ?? 0,
        scrapRatePct:
          (prodStats?.completedQtyScaled ?? 0) + (prodStats?.scrapQtyScaled ?? 0) > 0
            ? Number(
                (
                  ((prodStats?.scrapQtyScaled ?? 0) * 100) /
                  ((prodStats?.completedQtyScaled ?? 0) + (prodStats?.scrapQtyScaled ?? 0))
                ).toFixed(2)
              )
            : 0,
      },
      sales: {
        collectionsMinor: collectionsTotal?.total ?? 0,
        topCustomers,
        topProducts,
        salesByRegion,
        repPerformance: isRepOnly ? repPerformance.filter((r: Record<string, unknown>) => r.id === u.salesRepId) : repPerformance,
      },
      inventory: {
        totalValueMinor: showCost ? Array.from(invMap.values()).reduce((s, v) => s + v, 0) : null,
        rawValueMinor: showCost ? invMap.get('RAW_MATERIALS') ?? 0 : null,
        wipValueMinor: showCost ? invMap.get('WIP') ?? 0 : null,
        samplesValueMinor: showCost ? invMap.get('SAMPLES') ?? 0 : null,
        finishedValueMinor: showCost ? invMap.get('FINISHED_GOODS') ?? 0 : null,
        lowStockCount: lowStockCount?.cnt ?? 0,
      },
    };
  });

  // ---------------- GLOBAL UNIFIED SEARCH ----------------
  app.get('/api/search', { preHandler: requireAuth }, async (req) => {
    const q = req.query as {
      q?: string;
      type?: string;
      status?: string;
      fromDate?: string;
      toDate?: string;
    };
    const term = (q.q ?? '').trim();
    if (!term && !q.type && !q.status) return { results: [] };
    const like = `%${term}%`;
    const u = req.authUser!;
    const results: Array<{
      entityType: string;
      entityLabel: string;
      id: number;
      codeOrDocNo: string;
      title: string;
      subtitle: string;
      date?: string;
      amountMinor?: number;
      status?: string;
      route: string;
    }> = [];

    const want = (t: string) => !q.type || q.type === 'ALL' || q.type === t;

    if (want('CUSTOMER')) {
      const repFilter = u.roleCode === 'SALES_REP' && u.salesRepId ? `AND sales_rep_id = ${u.salesRepId}` : '';
      const rows = queryAll<{ id: number; code: string; name: string; phone_primary: string | null; status: string }>(
        req.db,
        `SELECT id, code, name, phone_primary, status FROM customers
         WHERE (name LIKE ? OR code LIKE ? OR internal_serial LIKE ? OR phone_primary LIKE ? OR school_name LIKE ?) ${repFilter}
         LIMIT 20`,
        like, like, like, like, like
      );
      for (const r of rows) {
        results.push({
          entityType: 'CUSTOMER',
          entityLabel: 'عميل',
          id: r.id,
          codeOrDocNo: r.code,
          title: r.name,
          subtitle: r.phone_primary ?? '',
          status: r.status,
          route: 'customers',
        });
      }
    }

    if (want('SUPPLIER')) {
      const rows = queryAll<{ id: number; code: string; name: string; phone: string | null; status: string }>(
        req.db,
        `SELECT id, code, name, phone, status FROM suppliers WHERE name LIKE ? OR code LIKE ? OR phone LIKE ? LIMIT 20`,
        like, like, like
      );
      for (const r of rows) {
        results.push({
          entityType: 'SUPPLIER',
          entityLabel: 'مورد',
          id: r.id,
          codeOrDocNo: r.code,
          title: r.name,
          subtitle: r.phone ?? '',
          status: r.status,
          route: 'suppliers',
        });
      }
    }

    if (want('ITEM')) {
      const rows = queryAll<{ id: number; code: string; name: string; item_type: string }>(
        req.db,
        `SELECT id, code, name, item_type FROM items WHERE name LIKE ? OR code LIKE ? OR barcode LIKE ? LIMIT 20`,
        like, like, like
      );
      for (const r of rows) {
        results.push({
          entityType: 'ITEM',
          entityLabel: 'صنف',
          id: r.id,
          codeOrDocNo: r.code,
          title: r.name,
          subtitle: r.item_type,
          route: 'inventory',
        });
      }
    }

    if (want('SALES_INVOICE')) {
      const repFilter = u.roleCode === 'SALES_REP' && u.salesRepId ? `AND si.sales_rep_id = ${u.salesRepId}` : '';
      const rows = queryAll<{ id: number; doc_no: string; customer_name: string; invoice_date: string; total_minor: number; status: string }>(
        req.db,
        `SELECT si.id, si.doc_no, c.name AS customer_name, si.invoice_date, si.total_minor, si.status
         FROM sales_invoices si JOIN customers c ON c.id = si.customer_id
         WHERE (si.doc_no LIKE ? OR c.name LIKE ?) ${repFilter} LIMIT 20`,
        like, like
      );
      for (const r of rows) {
        if (q.status && r.status !== q.status) continue;
        if (q.fromDate && r.invoice_date < q.fromDate) continue;
        if (q.toDate && r.invoice_date > q.toDate) continue;
        results.push({
          entityType: 'SALES_INVOICE',
          entityLabel: 'فاتورة مبيعات',
          id: r.id,
          codeOrDocNo: r.doc_no,
          title: r.customer_name,
          subtitle: `فاتورة مبيعات`,
          date: r.invoice_date,
          amountMinor: r.total_minor,
          status: r.status,
          route: 'sales',
        });
      }
    }

    if (want('PURCHASE_INVOICE')) {
      const rows = queryAll<{ id: number; doc_no: string; supplier_name: string; invoice_date: string; total_minor: number; status: string }>(
        req.db,
        `SELECT pi.id, pi.doc_no, s.name AS supplier_name, pi.invoice_date, pi.total_minor, pi.status
         FROM purchase_invoices pi JOIN suppliers s ON s.id = pi.supplier_id
         WHERE pi.doc_no LIKE ? OR pi.supplier_invoice_no LIKE ? OR s.name LIKE ? LIMIT 20`,
        like, like, like
      );
      for (const r of rows) {
        results.push({
          entityType: 'PURCHASE_INVOICE',
          entityLabel: 'فاتورة مشتريات',
          id: r.id,
          codeOrDocNo: r.doc_no,
          title: r.supplier_name,
          subtitle: 'فاتورة مشتريات',
          date: r.invoice_date,
          amountMinor: r.total_minor,
          status: r.status,
          route: 'purchases',
        });
      }
    }

    if (want('PRODUCTION_ORDER')) {
      const rows = queryAll<{ id: number; doc_no: string; item_name: string; start_date: string; status: string }>(
        req.db,
        `SELECT po.id, po.doc_no, i.name AS item_name, po.start_date, po.status
         FROM production_orders po JOIN items i ON i.id = po.item_id
         WHERE po.doc_no LIKE ? OR i.name LIKE ? LIMIT 20`,
        like, like
      );
      for (const r of rows) {
        results.push({
          entityType: 'PRODUCTION_ORDER',
          entityLabel: 'أمر تشغيل',
          id: r.id,
          codeOrDocNo: r.doc_no,
          title: r.item_name,
          subtitle: 'أمر تشغيل إنتاجي',
          date: r.start_date,
          status: r.status,
          route: 'production',
        });
      }
    }

    if (want('RECEIPT_VOUCHER')) {
      const rows = queryAll<{ id: number; doc_no: string; customer_name: string; receipt_date: string; amount_minor: number; status: string }>(
        req.db,
        `SELECT rv.id, rv.doc_no, c.name AS customer_name, rv.receipt_date, rv.amount_minor, rv.status
         FROM receipt_vouchers rv JOIN customers c ON c.id = rv.customer_id
         WHERE rv.doc_no LIKE ? OR c.name LIKE ? LIMIT 20`,
        like, like
      );
      for (const r of rows) {
        results.push({
          entityType: 'RECEIPT_VOUCHER',
          entityLabel: 'سند قبض',
          id: r.id,
          codeOrDocNo: r.doc_no,
          title: r.customer_name,
          subtitle: 'تحصيل عميل',
          date: r.receipt_date,
          amountMinor: r.amount_minor,
          status: r.status,
          route: 'collections',
        });
      }
    }

    if (want('JOURNAL_ENTRY')) {
      const rows = queryAll<{ id: number; entry_no: string; description: string; posting_date: string; total_debit_minor: number; status: string }>(
        req.db,
        `SELECT id, entry_no, description, posting_date, total_debit_minor, status
         FROM journal_entries WHERE entry_no LIKE ? OR description LIKE ? LIMIT 20`,
        like, like
      );
      for (const r of rows) {
        results.push({
          entityType: 'JOURNAL_ENTRY',
          entityLabel: 'قيد محاسبي',
          id: r.id,
          codeOrDocNo: r.entry_no,
          title: r.description,
          subtitle: 'قيد يومية',
          date: r.posting_date,
          amountMinor: r.total_debit_minor,
          status: r.status,
          route: 'accounting',
        });
      }
    }

    if (want('STOCK_TRANSACTION')) {
      const rows = queryAll<{ id: number; doc_no: string; doc_type: string; doc_date: string; notes: string | null; status: string }>(
        req.db,
        `SELECT id, doc_no, doc_type, doc_date, notes, status FROM stock_transactions WHERE doc_no LIKE ? OR notes LIKE ? LIMIT 20`,
        like, like
      );
      for (const r of rows) {
        results.push({
          entityType: 'STOCK_TRANSACTION',
          entityLabel: 'حركة مخزن',
          id: r.id,
          codeOrDocNo: r.doc_no,
          title: r.notes || r.doc_type,
          subtitle: r.doc_type,
          date: r.doc_date,
          status: r.status,
          route: 'inventory',
        });
      }
    }

    return { results };
  });

  // ---------------- COMPREHENSIVE REPORTS ----------------
  app.get('/api/reports/overview', { preHandler: requireAuth }, async (req) => {
    const q = req.query as { fromDate?: string; toDate?: string };
    const today = todayInTimezone();
    const fromDate = q.fromDate || `${today.slice(0, 4)}-01-01`;
    const toDate = q.toDate || today;

    // 1. Customer Aging Summary
    const openSales = queryAll<{ customer_id: number; customer_code: string; customer_name: string; due_date: string; remaining_minor: number }>(
      req.db,
      `SELECT si.customer_id, c.code AS customer_code, c.name AS customer_name, si.due_date, si.remaining_minor
       FROM sales_invoices si JOIN customers c ON c.id = si.customer_id
       WHERE si.status = 'POSTED' AND si.remaining_minor > 0`
    );
    const custAgingMap = new Map<number, { code: string; name: string; d0_30: number; d31_60: number; d61_90: number; d90_plus: number; total: number }>();
    for (const r of openSales) {
      const item = custAgingMap.get(r.customer_id) ?? { code: r.customer_code, name: r.customer_name, d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, total: 0 };
      const age = Math.max(0, daysBetween(r.due_date, today));
      if (age <= 30) item.d0_30 += r.remaining_minor;
      else if (age <= 60) item.d31_60 += r.remaining_minor;
      else if (age <= 90) item.d61_90 += r.remaining_minor;
      else item.d90_plus += r.remaining_minor;
      item.total += r.remaining_minor;
      custAgingMap.set(r.customer_id, item);
    }

    // 2. Production Variance & Scrap Report
    const productionReport = queryAll(
      req.db,
      `SELECT po.doc_no, i.name AS item_name, po.qty_ordered_scaled, po.qty_completed_scaled, po.qty_scrap_scaled,
              po.estimated_cost_minor, po.actual_material_cost_minor, po.actual_conversion_cost_minor,
              po.actual_total_cost_minor, (po.actual_total_cost_minor - po.estimated_cost_minor) AS variance_minor,
              po.status
       FROM production_orders po JOIN items i ON i.id = po.item_id
       WHERE po.start_date BETWEEN ? AND ?
       ORDER BY po.id DESC`,
      fromDate, toDate
    );

    // 3. Tax Report (VAT Output vs VAT Input)
    const vatSales = queryOne<{ taxable: number; tax: number }>(
      req.db,
      `SELECT COALESCE(SUM(taxable_base_minor), 0) AS taxable, COALESCE(SUM(tax_minor), 0) AS tax
       FROM sales_invoices WHERE status = 'POSTED' AND invoice_date BETWEEN ? AND ?`,
      fromDate, toDate
    );
    const vatPurchases = queryOne<{ taxable: number; tax: number }>(
      req.db,
      `SELECT COALESCE(SUM(taxable_base_minor), 0) AS taxable, COALESCE(SUM(tax_minor), 0) AS tax
       FROM purchase_invoices WHERE status = 'POSTED' AND invoice_date BETWEEN ? AND ?`,
      fromDate, toDate
    );

    // 4. Slow / Stagnant Inventory
    const stagnantItems = queryAll(
      req.db,
      `SELECT i.code, i.name, w.name AS warehouse_name, wb.qty_on_hand_scaled, wb.total_value_minor, wb.last_movement_at
       FROM warehouse_balances wb
       JOIN items i ON i.id = wb.item_id
       JOIN warehouses w ON w.id = wb.warehouse_id
       WHERE wb.qty_on_hand_scaled > 0
       ORDER BY wb.last_movement_at ASC LIMIT 50`
    );

    return {
      period: { fromDate, toDate },
      customerAging: Array.from(custAgingMap.values()),
      productionReport,
      taxSummary: {
        salesTaxableMinor: vatSales?.taxable ?? 0,
        vatOutputMinor: vatSales?.tax ?? 0,
        purchaseTaxableMinor: vatPurchases?.taxable ?? 0,
        vatInputMinor: vatPurchases?.tax ?? 0,
        netVatPayableMinor: (vatSales?.tax ?? 0) - (vatPurchases?.tax ?? 0),
      },
      stagnantItems,
      trialBalance: getTrialBalance(req.db, { fromDate, toDate }),
      incomeStatement: getIncomeStatement(req.db, { fromDate, toDate }),
      balanceSheet: getBalanceSheet(req.db, { toDate }),
    };
  });

  // Real XLSX Excel Export
  app.post('/api/reports/export-excel', { preHandler: requireAuth }, async (req, reply) => {
    const schema = z.object({
      title: z.string().min(1),
      columns: z.array(z.string()),
      rows: z.array(z.array(z.union([z.string(), z.number()]))),
    });
    const body = schema.parse(req.body);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Report', { views: [{ rightToLeft: true }] });
    ws.addRow([body.title]);
    ws.addRow(body.columns);
    for (const r of body.rows) {
      ws.addRow(r);
    }
    const buf = await wb.xlsx.writeBuffer();
    reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="print_master_report.xlsx"`)
      .send(Buffer.from(buf));
  });

  // ---------------- CHRONOLOGICAL MOVEMENTS LOG BY DATE ----------------
  app.get('/api/reports/movements-log', { preHandler: requireAuth }, async (req) => {
    const q = req.query as { fromDate?: string; toDate?: string; module?: string; search?: string };
    const today = todayInTimezone();
    const fromDate = q.fromDate || `${today.slice(0, 4)}-01-01`;
    const toDate = q.toDate || today;
    const hideCost = !canViewCost(req.authUser!);

    const baseSql = `
      SELECT * FROM (
        SELECT si.id AS doc_id, 'SALES_INVOICE' AS doc_type, 'SALES' AS module, 'فاتورة مبيعات' AS title,
               si.doc_no AS doc_no, si.invoice_date AS doc_date, c.name AS party_name,
               si.total_minor AS amount_minor, si.status AS status, si.notes AS notes,
               COALESCE(u.full_name, '—') AS created_by_name, si.created_at AS created_at
        FROM sales_invoices si JOIN customers c ON c.id = si.customer_id LEFT JOIN users u ON u.id = si.created_by
        UNION ALL
        SELECT sr.id AS doc_id, 'SALES_RETURN' AS doc_type, 'SALES' AS module, 'مرتجع مبيعات' AS title,
               sr.doc_no AS doc_no, sr.return_date AS doc_date, c.name AS party_name,
               sr.total_minor AS amount_minor, sr.status AS status, sr.reason AS notes,
               COALESCE(u.full_name, '—') AS created_by_name, sr.created_at AS created_at
        FROM sales_returns sr JOIN customers c ON c.id = sr.customer_id LEFT JOIN users u ON u.id = sr.created_by
        UNION ALL
        SELECT dn.id AS doc_id, 'DELIVERY_NOTE' AS doc_type, 'SALES' AS module, 'إذن تسليم عميل' AS title,
               dn.doc_no AS doc_no, dn.delivery_date AS doc_date, c.name AS party_name,
               0 AS amount_minor, dn.status AS status, dn.notes AS notes,
               COALESCE(u.full_name, '—') AS created_by_name, dn.created_at AS created_at
        FROM delivery_notes dn JOIN customers c ON c.id = dn.customer_id LEFT JOIN users u ON u.id = dn.created_by
        UNION ALL
        SELECT pi.id AS doc_id, 'PURCHASE_INVOICE' AS doc_type, 'PURCHASING' AS module, 'فاتورة مشتريات' AS title,
               pi.doc_no AS doc_no, pi.invoice_date AS doc_date, s.name AS party_name,
               pi.total_minor AS amount_minor, pi.status AS status, pi.notes AS notes,
               COALESCE(u.full_name, '—') AS created_by_name, pi.created_at AS created_at
        FROM purchase_invoices pi JOIN suppliers s ON s.id = pi.supplier_id LEFT JOIN users u ON u.id = pi.created_by
        UNION ALL
        SELECT pr.id AS doc_id, 'PURCHASE_RETURN' AS doc_type, 'PURCHASING' AS module, 'مرتجع مشتريات' AS title,
               pr.doc_no AS doc_no, pr.return_date AS doc_date, s.name AS party_name,
               pr.total_minor AS amount_minor, pr.status AS status, pr.reason AS notes,
               COALESCE(u.full_name, '—') AS created_by_name, pr.created_at AS created_at
        FROM purchase_returns pr JOIN suppliers s ON s.id = pr.supplier_id LEFT JOIN users u ON u.id = pr.created_by
        UNION ALL
        SELECT st.id AS doc_id, 'STOCK_TRANSACTION' AS doc_type, 'INVENTORY' AS module,
               CASE st.doc_type
                 WHEN 'RECEIPT' THEN 'إذن إضافة مخزني'
                 WHEN 'ISSUE' THEN 'إذن صرف مخزني'
                 WHEN 'TRANSFER' THEN 'إذن تحويل مخزني'
                 WHEN 'STOCKTAKE_ADJUST' THEN 'إذن تسوية جرد'
                 WHEN 'SCRAP' THEN 'إذن إهلاك'
                 WHEN 'PRODUCTION_OUT' THEN 'إذن صرف خامات إنتاج'
                 WHEN 'PRODUCTION_IN' THEN 'إذن استلام منتج تام'
                 ELSE 'حركة مخزنية'
               END AS title,
               st.doc_no AS doc_no, st.doc_date AS doc_date,
               TRIM(COALESCE(fw.name, '') || CASE WHEN tw.name IS NOT NULL THEN ' ← ' || tw.name ELSE '' END) AS party_name,
               COALESCE((SELECT SUM(sle.total_cost_minor) FROM stock_ledger_entries sle WHERE sle.stock_transaction_id = st.id), 0) AS amount_minor,
               st.status AS status, st.notes AS notes,
               COALESCE(u.full_name, '—') AS created_by_name, st.created_at AS created_at
        FROM stock_transactions st
        LEFT JOIN warehouses fw ON fw.id = st.from_warehouse_id
        LEFT JOIN warehouses tw ON tw.id = st.to_warehouse_id
        LEFT JOIN users u ON u.id = st.created_by
        UNION ALL
        SELECT po.id AS doc_id, 'PRODUCTION_ORDER' AS doc_type, 'PRODUCTION' AS module, 'أمر تشغيل مطبعي' AS title,
               po.doc_no AS doc_no, po.start_date AS doc_date, i.name AS party_name,
               po.actual_total_cost_minor AS amount_minor, po.status AS status, po.notes AS notes,
               COALESCE(u.full_name, '—') AS created_by_name, po.created_at AS created_at
        FROM production_orders po JOIN items i ON i.id = po.item_id LEFT JOIN users u ON u.id = po.created_by
        UNION ALL
        SELECT rv.id AS doc_id, 'RECEIPT_VOUCHER' AS doc_type, 'TREASURY' AS module, 'سند قبض وتحصيل' AS title,
               rv.doc_no AS doc_no, rv.receipt_date AS doc_date, c.name AS party_name,
               rv.amount_minor AS amount_minor, rv.status AS status, rv.description AS notes,
               COALESCE(u.full_name, '—') AS created_by_name, rv.created_at AS created_at
        FROM receipt_vouchers rv JOIN customers c ON c.id = rv.customer_id LEFT JOIN users u ON u.id = rv.created_by
        UNION ALL
        SELECT pv.id AS doc_id, 'PAYMENT_VOUCHER' AS doc_type, 'TREASURY' AS module, 'سند صرف مالي' AS title,
               pv.doc_no AS doc_no, pv.payment_date AS doc_date, COALESCE(s.name, a.name_ar, pv.payee_type) AS party_name,
               pv.amount_minor AS amount_minor, pv.status AS status, pv.description AS notes,
               COALESCE(u.full_name, '—') AS created_by_name, pv.created_at AS created_at
        FROM payment_vouchers pv
        LEFT JOIN suppliers s ON pv.payee_type = 'SUPPLIER' AND s.id = pv.payee_id
        LEFT JOIN accounts a ON a.id = pv.expense_account_id
        LEFT JOIN users u ON u.id = pv.created_by
        UNION ALL
        SELECT h.id AS doc_id, 'CUSTODY_HANDOVER' AS doc_type, 'TREASURY' AS module, 'تسليم عهدة مندوب' AS title,
               h.doc_no AS doc_no, h.handover_date AS doc_date, sr.name AS party_name,
               h.amount_verified_minor AS amount_minor, h.status AS status, h.notes AS notes,
               COALESCE(u.full_name, '—') AS created_by_name, h.created_at AS created_at
        FROM rep_custody_handovers h JOIN sales_reps sr ON sr.id = h.sales_rep_id LEFT JOIN users u ON u.id = h.created_by
        UNION ALL
        SELECT je.id AS doc_id, 'JOURNAL_ENTRY' AS doc_type, 'ACCOUNTING' AS module, 'قيد يومية' AS title,
               je.entry_no AS doc_no, je.posting_date AS doc_date, je.description AS party_name,
               je.total_debit_minor AS amount_minor, je.status AS status, je.source_doc_type AS notes,
               COALESCE(u.full_name, '—') AS created_by_name, je.created_at AS created_at
        FROM journal_entries je LEFT JOIN users u ON u.id = je.created_by
      ) m
    `;

    const conds = ['m.doc_date BETWEEN ? AND ?'];
    const params: Array<string | number> = [fromDate, toDate];
    if (q.module && q.module !== 'ALL') {
      conds.push('m.module = ?');
      params.push(q.module);
    }
    if (q.search && q.search.trim()) {
      const like = `%${q.search.trim()}%`;
      conds.push('(m.doc_no LIKE ? OR m.title LIKE ? OR m.party_name LIKE ? OR COALESCE(m.notes, \'\') LIKE ?)');
      params.push(like, like, like, like);
    }

    const rows = queryAll<Record<string, unknown>>(
      req.db,
      `${baseSql} WHERE ${conds.join(' AND ')} ORDER BY m.doc_date DESC, m.created_at DESC LIMIT 600`,
      ...params
    );

    if (hideCost) {
      return rows.map((r) =>
        r.doc_type === 'STOCK_TRANSACTION' || r.doc_type === 'PRODUCTION_ORDER' ? { ...r, amount_minor: null } : r
      );
    }
    return rows;
  });

  // ---------------- COMPREHENSIVE DETAILED REPORTS SUITE ----------------
  app.get('/api/reports/detailed-suite', { preHandler: requireAuth }, async (req) => {
    const q = req.query as { fromDate?: string; toDate?: string };
    const today = todayInTimezone();
    const fromDate = q.fromDate || `${today.slice(0, 4)}-01-01`;
    const toDate = q.toDate || today;
    const hideCost = !canViewCost(req.authUser!);

    const salesRegister = queryAll(
      req.db,
      `SELECT si.id, si.doc_no, si.invoice_date, c.name AS customer_name, sr.name AS sales_rep_name, w.name AS warehouse_name,
              si.subtotal_minor, (si.line_discount_minor + si.invoice_discount_minor) AS discount_minor,
              si.tax_minor, si.total_minor, si.paid_minor, si.remaining_minor, si.status,
              (SELECT COALESCE(SUM(r.total_minor), 0) FROM sales_returns r WHERE r.sales_invoice_id = si.id AND r.status = 'POSTED') AS returned_minor
       FROM sales_invoices si
       JOIN customers c ON c.id = si.customer_id
       LEFT JOIN sales_reps sr ON sr.id = si.sales_rep_id
       JOIN warehouses w ON w.id = si.warehouse_id
       WHERE si.invoice_date BETWEEN ? AND ?
       ORDER BY si.invoice_date DESC, si.id DESC`,
      fromDate, toDate
    );

    const salesReturnsRegister = queryAll(
      req.db,
      `SELECT sr.id, sr.doc_no, sr.return_date, c.name AS customer_name, si.doc_no AS invoice_doc_no,
              w.name AS warehouse_name, sr.subtotal_minor, sr.tax_minor, sr.total_minor, sr.reason, sr.status
       FROM sales_returns sr
       JOIN customers c ON c.id = sr.customer_id
       LEFT JOIN sales_invoices si ON si.id = sr.sales_invoice_id
       JOIN warehouses w ON w.id = sr.warehouse_id
       WHERE sr.return_date BETWEEN ? AND ?
       ORDER BY sr.return_date DESC, sr.id DESC`,
      fromDate, toDate
    );

    const purchasesRegister = queryAll(
      req.db,
      `SELECT pi.id, pi.doc_no, pi.invoice_date, s.name AS supplier_name, w.name AS warehouse_name,
              pi.subtotal_minor, pi.discount_minor, pi.tax_minor, pi.total_minor, pi.paid_minor, pi.remaining_minor, pi.status,
              (SELECT COALESCE(SUM(pr.total_minor), 0) FROM purchase_returns pr WHERE pr.purchase_invoice_id = pi.id AND pr.status = 'POSTED') AS returned_minor
       FROM purchase_invoices pi
       JOIN suppliers s ON s.id = pi.supplier_id
       JOIN warehouses w ON w.id = pi.warehouse_id
       WHERE pi.invoice_date BETWEEN ? AND ?
       ORDER BY pi.invoice_date DESC, pi.id DESC`,
      fromDate, toDate
    );

    const stockLedgerRows = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT sle.id, st.id AS stock_transaction_id, st.doc_no, st.doc_date, st.doc_type,
              w.name AS warehouse_name, i.code AS item_code, i.name AS item_name,
              u.name_ar AS uom_name, sle.movement_dir, sle.qty_uom_scaled,
              ${hideCost ? 'NULL AS unit_cost_minor, NULL AS total_cost_minor,' : 'sle.unit_cost_minor, sle.total_cost_minor,'}
              st.notes
       FROM stock_ledger_entries sle
       JOIN stock_transactions st ON st.id = sle.stock_transaction_id
       JOIN warehouses w ON w.id = sle.warehouse_id
       JOIN items i ON i.id = sle.item_id
       JOIN units_of_measure u ON u.id = sle.uom_id
       WHERE st.doc_date BETWEEN ? AND ?
       ORDER BY st.doc_date DESC, sle.id DESC
       LIMIT 500`,
      fromDate, toDate
    );

    const treasuryMovements = queryAll(
      req.db,
      `SELECT * FROM (
         SELECT rv.id AS doc_id, 'RECEIPT_VOUCHER' AS doc_type, 'قبض من عميل' AS flow_type,
                rv.doc_no, rv.receipt_date AS tx_date, c.name AS party_name,
                COALESCE(t.name, 'عهدة مندوب') AS treasury_name, rv.amount_minor, 0 AS out_minor, rv.payment_method, rv.description
         FROM receipt_vouchers rv
         JOIN customers c ON c.id = rv.customer_id
         LEFT JOIN treasuries t ON t.id = rv.treasury_id
         WHERE rv.status = 'POSTED' AND rv.receipt_date BETWEEN ? AND ?
         UNION ALL
         SELECT pv.id AS doc_id, 'PAYMENT_VOUCHER' AS doc_type, 'صرف مالي' AS flow_type,
                pv.doc_no, pv.payment_date AS tx_date, COALESCE(s.name, a.name_ar, pv.payee_type) AS party_name,
                t.name AS treasury_name, 0 AS amount_minor, pv.amount_minor AS out_minor, pv.payment_method, pv.description
         FROM payment_vouchers pv
         JOIN treasuries t ON t.id = pv.treasury_id
         LEFT JOIN suppliers s ON pv.payee_type = 'SUPPLIER' AND s.id = pv.payee_id
         LEFT JOIN accounts a ON a.id = pv.expense_account_id
         WHERE pv.status = 'POSTED' AND pv.payment_date BETWEEN ? AND ?
       ) tm ORDER BY tx_date DESC, doc_id DESC`,
      fromDate, toDate, fromDate, toDate
    );

    const repPerformance = queryAll(
      req.db,
      `SELECT sr.id, sr.code, sr.name, r.name AS region_name, sr.monthly_target_minor,
              COALESCE((SELECT SUM(si.total_minor) FROM sales_invoices si WHERE si.sales_rep_id = sr.id AND si.status = 'POSTED' AND si.invoice_date BETWEEN ? AND ?), 0) AS total_sales_minor,
              COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.sales_rep_id = sr.id AND rv.status = 'POSTED' AND rv.receipt_date BETWEEN ? AND ?), 0) AS total_collected_minor,
              COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.sales_rep_id = sr.id AND rv.status = 'POSTED' AND rv.custody_status IN ('HELD_BY_REP', 'HANDED_OVER_PENDING')), 0) AS custody_held_minor,
              COALESCE((SELECT SUM(cl.commission_amount_minor) FROM commission_ledger cl WHERE cl.sales_rep_id = sr.id AND cl.status IN ('EARNED','APPROVED','PAYABLE','PAID','SETTLED')), 0) AS commission_earned_minor
       FROM sales_reps sr
       LEFT JOIN regions r ON r.id = sr.region_id
       WHERE sr.is_active = 1
       ORDER BY total_sales_minor DESC`,
      fromDate, toDate, fromDate, toDate
    );

    return {
      period: { fromDate, toDate },
      salesRegister,
      salesReturnsRegister,
      purchasesRegister,
      stockLedgerRows,
      treasuryMovements,
      repPerformance,
    };
  });

  // ---------------- PROFITABILITY ANALYTICS (BY ITEM / CUSTOMER / REP / REGION) ----------------
  app.get('/api/analytics/profitability', { preHandler: requireAuth }, async (req) => {
    const q = req.query as { groupBy?: string; fromDate?: string; toDate?: string };
    const today = todayInTimezone();
    const fromDate = q.fromDate || `${today.slice(0, 4)}-01-01`;
    const toDate = q.toDate || today;
    const groupBy = (q.groupBy || 'item') as 'item' | 'customer' | 'rep' | 'region';
    const allowProfit = canViewProfit(req.authUser!);

    let rows: Array<{
      id: number | null;
      code: string;
      name: string;
      invoice_count: number;
      qty_scaled: number;
      revenue_minor: number;
      cogs_minor: number;
    }> = [];

    if (groupBy === 'item') {
      rows = queryAll(
        req.db,
        `SELECT i.id, i.code, i.name,
                COUNT(DISTINCT si.id) AS invoice_count,
                COALESCE(SUM(sil.qty_scaled), 0) AS qty_scaled,
                COALESCE(SUM(sil.line_total_minor - sil.tax_minor), 0) AS revenue_minor,
                COALESCE(SUM(sil.line_cogs_minor), 0) AS cogs_minor
         FROM sales_invoice_lines sil
         JOIN sales_invoices si ON si.id = sil.sales_invoice_id
         JOIN items i ON i.id = sil.item_id
         WHERE si.status = 'POSTED' AND si.invoice_date BETWEEN ? AND ?
         GROUP BY i.id, i.code, i.name
         ORDER BY (COALESCE(SUM(sil.line_total_minor - sil.tax_minor), 0) - COALESCE(SUM(sil.line_cogs_minor), 0)) DESC`,
        fromDate, toDate
      );
    } else if (groupBy === 'customer') {
      rows = queryAll(
        req.db,
        `SELECT c.id, c.code, c.name,
                COUNT(DISTINCT si.id) AS invoice_count,
                COALESCE(SUM(sil.qty_scaled), 0) AS qty_scaled,
                COALESCE(SUM(sil.line_total_minor - sil.tax_minor), 0) AS revenue_minor,
                COALESCE(SUM(sil.line_cogs_minor), 0) AS cogs_minor
         FROM sales_invoice_lines sil
         JOIN sales_invoices si ON si.id = sil.sales_invoice_id
         JOIN customers c ON c.id = si.customer_id
         WHERE si.status = 'POSTED' AND si.invoice_date BETWEEN ? AND ?
         GROUP BY c.id, c.code, c.name
         ORDER BY (COALESCE(SUM(sil.line_total_minor - sil.tax_minor), 0) - COALESCE(SUM(sil.line_cogs_minor), 0)) DESC`,
        fromDate, toDate
      );
    } else if (groupBy === 'rep') {
      rows = queryAll(
        req.db,
        `SELECT COALESCE(sr.id, 0) AS id,
                COALESCE(sr.code, 'DIRECT') AS code,
                COALESCE(sr.name, 'مبيعات مباشرة بدون مندوب') AS name,
                COUNT(DISTINCT si.id) AS invoice_count,
                COALESCE(SUM(sil.qty_scaled), 0) AS qty_scaled,
                COALESCE(SUM(sil.line_total_minor - sil.tax_minor), 0) AS revenue_minor,
                COALESCE(SUM(sil.line_cogs_minor), 0) AS cogs_minor
         FROM sales_invoice_lines sil
         JOIN sales_invoices si ON si.id = sil.sales_invoice_id
         LEFT JOIN sales_reps sr ON sr.id = si.sales_rep_id
         WHERE si.status = 'POSTED' AND si.invoice_date BETWEEN ? AND ?
         GROUP BY COALESCE(sr.id, 0), COALESCE(sr.code, 'DIRECT'), COALESCE(sr.name, 'مبيعات مباشرة بدون مندوب')
         ORDER BY (COALESCE(SUM(sil.line_total_minor - sil.tax_minor), 0) - COALESCE(SUM(sil.line_cogs_minor), 0)) DESC`,
        fromDate, toDate
      );
    } else {
      rows = queryAll(
        req.db,
        `SELECT COALESCE(r.id, 0) AS id,
                COALESCE(r.code, 'GEN') AS code,
                COALESCE(r.name, 'غير محدد المنطقة') AS name,
                COUNT(DISTINCT si.id) AS invoice_count,
                COALESCE(SUM(sil.qty_scaled), 0) AS qty_scaled,
                COALESCE(SUM(sil.line_total_minor - sil.tax_minor), 0) AS revenue_minor,
                COALESCE(SUM(sil.line_cogs_minor), 0) AS cogs_minor
         FROM sales_invoice_lines sil
         JOIN sales_invoices si ON si.id = sil.sales_invoice_id
         JOIN customers c ON c.id = si.customer_id
         LEFT JOIN regions r ON r.id = c.region_id
         WHERE si.status = 'POSTED' AND si.invoice_date BETWEEN ? AND ?
         GROUP BY COALESCE(r.id, 0), COALESCE(r.code, 'GEN'), COALESCE(r.name, 'غير محدد المنطقة')
         ORDER BY (COALESCE(SUM(sil.line_total_minor - sil.tax_minor), 0) - COALESCE(SUM(sil.line_cogs_minor), 0)) DESC`,
        fromDate, toDate
      );
    }

    const enriched = rows.map((r) => {
      const rev = Number(r.revenue_minor);
      const cogs = allowProfit ? Number(r.cogs_minor) : 0;
      const profit = allowProfit ? rev - cogs : 0;
      const marginPct = allowProfit && rev > 0 ? Math.round((profit / rev) * 1000) / 10 : 0;
      return {
        ...r,
        revenue_minor: rev,
        cogs_minor: allowProfit ? cogs : null,
        profit_minor: allowProfit ? profit : null,
        margin_pct: allowProfit ? marginPct : null,
      };
    });

    const totalRevenueMinor = enriched.reduce((s, x) => s + x.revenue_minor, 0);
    const totalCogsMinor = allowProfit ? enriched.reduce((s, x) => s + (x.cogs_minor ?? 0), 0) : null;
    const totalProfitMinor = allowProfit ? totalRevenueMinor - (totalCogsMinor ?? 0) : null;
    const avgMarginPct = allowProfit && totalRevenueMinor > 0 ? Math.round(((totalProfitMinor ?? 0) / totalRevenueMinor) * 1000) / 10 : null;

    return {
      groupBy,
      period: { fromDate, toDate },
      totals: { totalRevenueMinor, totalCogsMinor, totalProfitMinor, avgMarginPct },
      rows: enriched,
    };
  });

  // ---------------- PERIOD-OVER-PERIOD COMPARISON (MONTH vs MONTH / YEAR vs YEAR) ----------------
  app.get('/api/analytics/period-comparison', { preHandler: requireAuth }, async (req) => {
    const q = req.query as {
      periodAFrom?: string;
      periodATo?: string;
      periodBFrom?: string;
      periodBTo?: string;
    };
    const today = todayInTimezone();
    const yr = Number(today.slice(0, 4));
    const mo = Number(today.slice(5, 7));

    // Default: current month (A) vs previous month (B)
    const defaultAFrom = `${yr}-${String(mo).padStart(2, '0')}-01`;
    const defaultATo = today;
    const prevDate = new Date(yr, mo - 2, 1);
    const prevEnd = new Date(yr, mo - 1, 0);
    const defaultBFrom = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}-01`;
    const defaultBTo = `${prevEnd.getFullYear()}-${String(prevEnd.getMonth() + 1).padStart(2, '0')}-${String(prevEnd.getDate()).padStart(2, '0')}`;

    const aFrom = q.periodAFrom || defaultAFrom;
    const aTo = q.periodATo || defaultATo;
    const bFrom = q.periodBFrom || defaultBFrom;
    const bTo = q.periodBTo || defaultBTo;
    const allowProfit = canViewProfit(req.authUser!);

    const calcPeriod = (f: string, t: string) => {
      const pnl = getIncomeStatement(req.db, { fromDate: f, toDate: t });
      const invs = queryOne<{ cnt: number; sales: number }>(
        req.db,
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(taxable_base_minor), 0) AS sales
         FROM sales_invoices WHERE status = 'POSTED' AND invoice_date BETWEEN ? AND ?`,
        f, t
      );
      const colls = queryOne<{ total: number }>(
        req.db,
        `SELECT COALESCE(SUM(amount_minor), 0) AS total
         FROM receipt_vouchers WHERE status = 'POSTED' AND receipt_date BETWEEN ? AND ?`,
        f, t
      );
      return {
        fromDate: f,
        toDate: t,
        invoiceCount: Number(invs?.cnt ?? 0),
        salesMinor: Number(invs?.sales ?? 0),
        collectionsMinor: Number(colls?.total ?? 0),
        expensesMinor: allowProfit ? pnl.totalExpensesMinor : null,
        netProfitMinor: allowProfit ? pnl.netProfitMinor : null,
      };
    };

    const periodA = calcPeriod(aFrom, aTo);
    const periodB = calcPeriod(bFrom, bTo);

    const growthPct = (curr: number | null, prev: number | null): number | null => {
      if (curr === null || prev === null) return null;
      if (prev === 0) return curr === 0 ? 0 : 100;
      return Math.round(((curr - prev) / Math.abs(prev)) * 1000) / 10;
    };

    return {
      periodA,
      periodB,
      delta: {
        salesMinor: periodA.salesMinor - periodB.salesMinor,
        salesPct: growthPct(periodA.salesMinor, periodB.salesMinor),
        collectionsMinor: periodA.collectionsMinor - periodB.collectionsMinor,
        collectionsPct: growthPct(periodA.collectionsMinor, periodB.collectionsMinor),
        expensesMinor:
          periodA.expensesMinor !== null && periodB.expensesMinor !== null
            ? periodA.expensesMinor - periodB.expensesMinor
            : null,
        expensesPct: growthPct(periodA.expensesMinor, periodB.expensesMinor),
        netProfitMinor:
          periodA.netProfitMinor !== null && periodB.netProfitMinor !== null
            ? periodA.netProfitMinor - periodB.netProfitMinor
            : null,
        netProfitPct: growthPct(periodA.netProfitMinor, periodB.netProfitMinor),
      },
    };
  });
}
