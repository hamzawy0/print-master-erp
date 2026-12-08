import type { FastifyInstance } from 'fastify';
import { daysBetween, todayInTimezone } from '@print-master/shared';
import { canViewCost, canViewProfit, requireAuth } from '../../core/security.js';
import { queryAll, queryOne } from '../../db/connection.js';
import {
  getIncomeStatement,
  getPartySubledgerStatement,
  getTrialBalance,
} from '../../engines/accounting.engine.js';

interface ReportColumnLink {
  kind: 'doc' | 'customer' | 'supplier' | 'rep' | 'region' | 'item' | 'warehouse' | 'treasury' | 'account';
  idKey: string;
  docType?: string;
  docTypeKey?: string;
}

interface ReportColumn {
  key: string;
  label: string;
  type?: 'text' | 'money' | 'qty' | 'date' | 'int' | 'pct' | 'status';
  link?: ReportColumnLink;
}

interface ReportSection {
  key: string;
  title: string;
  note?: string;
  columns: ReportColumn[];
  rows: Array<Record<string, unknown>>;
  totals?: Record<string, number>;
}

interface ReportCard {
  label: string;
  value: number | string;
  type?: 'money' | 'qty' | 'int' | 'pct' | 'text';
  tone?: 'good' | 'bad' | 'warn' | 'info';
}

interface ReportCatalogItem {
  code: string;
  group: string;
  title: string;
  description: string;
  filters: string[];
}

const REPORT_CATALOG: ReportCatalogItem[] = [
  {
    code: 'executive_master',
    group: 'التقارير الشاملة والمجمعة',
    title: 'التقرير الشامل المجمع للمطبعة (360°)',
    description: 'ملخص تنفيذي شامل يجمع المبيعات، الأرباح، المصروفات، الخزائن، المخازن، العملاء، الموردين، وعهد المناديب في تقرير واحد مترابط.',
    filters: ['dateRange'],
  },
  {
    code: 'daily_journal_movements',
    group: 'التقارير الشاملة والمجمعة',
    title: 'دفتر الحركات اليومية الشامل بالتاريخ',
    description: 'كل حركات البيع والشراء والمرتجعات والقبض والصرف وتسليمات العهد والمخازن والإنتاج مرتبة بالتاريخ مع فتح أي مستند بضغطة.',
    filters: ['dateRange'],
  },
  {
    code: 'profit_and_loss_detailed',
    group: 'التقارير الشاملة والمجمعة',
    title: 'تقرير الأرباح والخسائر وقائمة الدخل وميزان المراجعة',
    description: 'تحليل الإيرادات وتكلفة المبيعات ومجمل وصافي الربح وميزان المراجعة وأوامر التشغيل.',
    filters: ['dateRange'],
  },
  {
    code: 'expenses_detailed',
    group: 'التقارير الشاملة والمجمعة',
    title: 'كشف المصروفات التفصيلي (تشغيل + صيانة + مرتبات)',
    description: 'تقرير شامل يجمع كل المصروفات التشغيلية والصيانات ومرتبات العاملين وعمولات المناديب بفلتر تاريخ وطباعة فورية.',
    filters: ['dateRange'],
  },
  {
    code: 'rep_full',
    group: 'تقارير المناديب والعهد والعمولات',
    title: 'التقرير الكامل للمندوب (استلم من مين وإمتى وورّد إمتى)',
    description: 'كشف مفصل لكل مندوب: عملاؤه، فواتيره، كل تحصيل استلمه من أي عميل ومتى، وهل ما زال بعهدته أم ورّده ومتى ولأي خزينة، وسجل عمولاته.',
    filters: ['repId', 'dateRange'],
  },
  {
    code: 'reps_comparison',
    group: 'تقارير المناديب والعهد والعمولات',
    title: 'تقرير عهد وأداء وعمولات جميع المناديب',
    description: 'مقارنة شاملة لجميع المناديب: المبيعات، المحصل، المورد للخزينة، المتبقي بالعهدة، الفروقات، والعمولات.',
    filters: ['dateRange'],
  },
  {
    code: 'region_customers',
    group: 'تقارير المناطق والعملاء والمبيعات',
    title: 'تقرير المناطق الجغرافية وعملاء كل منطقة',
    description: 'اضغط على أي منطقة لعرض كل العملاء فيها ومبيعاتهم وتحصيلاتهم ومديونياتهم، ومنها لكشف العميل وفواتيره.',
    filters: ['regionId', 'dateRange'],
  },
  {
    code: 'customer_360',
    group: 'تقارير المناطق والعملاء والمبيعات',
    title: 'كشف حساب وتعاملات العميل الشامل (360°)',
    description: 'الرصيد التراكمي، أعمار الديون، فواتير المبيعات، سندات القبض، المرتجعات، واتفاقيات الأسعار مع فتح أي فاتورة بضغطة.',
    filters: ['customerId', 'dateRange'],
  },
  {
    code: 'customers_balances_aging',
    group: 'تقارير المناطق والعملاء والمبيعات',
    title: 'تقرير أرصدة وأعمار ديون العملاء والمتأخرات',
    description: 'كشف مجمع لأرصدة جميع العملاء وتوزيع الديون (0-30، 31-60، 61-90، +90 يوم) والفواتير المتأخرة.',
    filters: ['dateRange'],
  },
  {
    code: 'sales_detailed',
    group: 'تقارير المناطق والعملاء والمبيعات',
    title: 'تقرير المبيعات التفصيلي وربحية الفواتير والأصناف',
    description: 'سجل فواتير المبيعات وتكلفة وربح كل فاتورة ومبيعات الأصناف والمرتجعات.',
    filters: ['dateRange'],
  },
  {
    code: 'supplier_360',
    group: 'تقارير الموردين والمشتريات',
    title: 'كشف حساب وتعاملات المورد الشامل (360°)',
    description: 'الرصيد التراكمي للمورد، فواتيره المستقلة، مردودات المشتريات، وسندات الصرف المسددة له.',
    filters: ['supplierId', 'dateRange'],
  },
  {
    code: 'suppliers_balances',
    group: 'تقارير الموردين والمشتريات',
    title: 'تقرير أرصدة ومستحقات الموردين الشامل',
    description: 'إجمالي مشتريات وسدادات وأرصدة جميع الموردين وأعمار الاستحقاق.',
    filters: ['dateRange'],
  },
  {
    code: 'purchases_detailed',
    group: 'تقارير الموردين والمشتريات',
    title: 'تقرير المشتريات وتوريدات الخامات والمردودات',
    description: 'سجل فواتير المشتريات والأصناف المشتراة ومردودات المشتريات.',
    filters: ['dateRange'],
  },
  {
    code: 'inventory_valuation',
    group: 'تقارير المخازن والأصناف والإنتاج',
    title: 'تقرير أرصدة وتقييم المخازن والأصناف والنواقص',
    description: 'تقييم كل مخزن، أرصدة الأصناف، تنبيهات حد الطلب، والأصناف الراكدة.',
    filters: ['dateRange'],
  },
  {
    code: 'warehouse_stock',
    group: 'تقارير المخازن والأصناف والإنتاج',
    title: 'كشف أرصدة وحركات مخزن محدد',
    description: 'الأصناف الموجودة بالمخزن المختار وسجل أذون الصرف والاستلام والتحويل.',
    filters: ['warehouseId', 'dateRange'],
  },
  {
    code: 'item_card',
    group: 'تقارير المخازن والأصناف والإنتاج',
    title: 'كارت تتبع الصنف وحركاته ومقارنة أسعار الموردين',
    description: 'مقارنة أسعار شراء الصنف بين الموردين، أسعار البيع، وحركة الوارد والمنصرف بالرصيد التراكمي.',
    filters: ['itemId', 'dateRange'],
  },
  {
    code: 'production_orders_cost',
    group: 'تقارير المخازن والأصناف والإنتاج',
    title: 'تقرير أوامر التشغيل وتكاليف الإنتاج والهالك',
    description: 'متابعة الكميات المنتجة والهالك والتكلفة التقديرية مقابل الفعلية والانحرافات.',
    filters: ['dateRange'],
  },
  {
    code: 'treasuries_cashflow',
    group: 'تقارير الخزائن والبنوك والمصروفات',
    title: 'تقرير الخزائن والبنوك وحركة النقدية الشامل',
    description: 'أرصدة الخزائن والبنوك وكل المقبوضات والمدفوعات والتحويلات.',
    filters: ['dateRange'],
  },
  {
    code: 'treasury_statement',
    group: 'تقارير الخزائن والبنوك والمصروفات',
    title: 'كشف تحركات خزينة / بنك بالرصيد التراكمي',
    description: 'كشف تفصيلي برصيد أول المدة والوارد والصادر والرصيد التراكمي بعد كل حركة.',
    filters: ['treasuryId', 'dateRange'],
  },
  {
    code: 'expenses_analysis',
    group: 'تقارير الخزائن والبنوك والمصروفات',
    title: 'تقرير المصروفات التشغيلية والإدارية التفصيلي',
    description: 'تحليل المصروفات حسب البند المحاسبي ومركز التكلفة وسندات الصرف.',
    filters: ['dateRange'],
  },
  {
    code: 'account_ledger',
    group: 'التقارير الشاملة والمجمعة',
    title: 'كشف حساب أستاذ عام (حساب أب أو فرعي)',
    description: 'حركة أي حساب في شجرة الحسابات (شاملاً الحسابات الفرعية للحساب الأب) بالرصيد التراكمي.',
    filters: ['accountId', 'dateRange'],
  },
];

function sumBy(rows: Array<Record<string, unknown>>, keys: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of keys) {
    out[k] = rows.reduce((s, r) => s + (Number(r[k]) || 0), 0);
  }
  return out;
}

export async function reportCenterRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/report-center/catalog', { preHandler: requireAuth }, async () => {
    return REPORT_CATALOG;
  });

  app.get('/api/report-center/lookups', { preHandler: requireAuth }, async (req) => {
    const u = req.authUser!;
    const repFilter = u.roleCode === 'SALES_REP' && u.salesRepId ? `AND sales_rep_id = ${u.salesRepId}` : '';
    return {
      customers: queryAll(req.db, `SELECT id, code, name FROM customers WHERE is_active = 1 ${repFilter} ORDER BY name ASC`),
      suppliers: queryAll(req.db, `SELECT id, code, name FROM suppliers WHERE is_active = 1 ORDER BY name ASC`),
      reps: queryAll(
        req.db,
        `SELECT id, code, name FROM sales_reps WHERE is_active = 1 ${u.roleCode === 'SALES_REP' && u.salesRepId ? `AND id = ${u.salesRepId}` : ''} ORDER BY name ASC`
      ),
      regions: queryAll(req.db, `SELECT id, code, name FROM regions WHERE is_active = 1 ORDER BY name ASC`),
      items: queryAll(req.db, `SELECT id, code, name FROM items WHERE is_active = 1 ORDER BY name ASC`),
      warehouses: queryAll(req.db, `SELECT id, code, name FROM warehouses WHERE is_active = 1 ORDER BY id ASC`),
      treasuries: queryAll(req.db, `SELECT id, code, name FROM treasuries WHERE is_active = 1 ORDER BY id ASC`),
      accounts: queryAll(req.db, `SELECT id, code, name_ar AS name, is_postable FROM accounts WHERE is_active = 1 ORDER BY code ASC`),
    };
  });

  app.get('/api/report-center/run/:code', { preHandler: requireAuth }, async (req, reply) => {
    const { code } = req.params as { code: string };
    const q = req.query as Record<string, string | undefined>;
    const today = todayInTimezone('Africa/Cairo');
    const fromDate = q.fromDate || `${today.slice(0, 4)}-01-01`;
    const toDate = q.toDate || today;
    const period = `${fromDate} إلى ${toDate}`;
    const u = req.authUser!;
    const allowCost = canViewCost(u);
    const allowProfit = canViewProfit(u);
    const generatedAt = new Date().toISOString();

    // 1. EXECUTIVE MASTER 360 REPORT
    if (code === 'executive_master') {
      const inc = getIncomeStatement(req.db, { fromDate, toDate });
      const salesGross = queryOne<{ s: number }>(
        req.db,
        `SELECT COALESCE(SUM(total_minor), 0) AS s FROM sales_invoices WHERE status = 'POSTED' AND invoice_date BETWEEN ? AND ?`,
        fromDate,
        toDate
      )?.s ?? 0;
      const salesRet = queryOne<{ s: number }>(
        req.db,
        `SELECT COALESCE(SUM(total_minor), 0) AS s FROM sales_returns WHERE status = 'POSTED' AND return_date BETWEEN ? AND ?`,
        fromDate,
        toDate
      )?.s ?? 0;
      const purchTotal = queryOne<{ s: number }>(
        req.db,
        `SELECT COALESCE(SUM(total_minor), 0) AS s FROM purchase_invoices WHERE status = 'POSTED' AND invoice_date BETWEEN ? AND ?`,
        fromDate,
        toDate
      )?.s ?? 0;

      const treasuries = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT t.id, t.code, t.name, t.treasury_type, a.code AS account_code, t.opening_balance_minor, t.current_balance_minor
         FROM treasuries t JOIN accounts a ON a.id = t.account_id WHERE t.is_active = 1 ORDER BY t.id ASC`
      );
      const warehouses = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT w.id, w.code, w.name, w.warehouse_type,
                COUNT(DISTINCT wb.item_id) AS items_count,
                COALESCE(SUM(wb.qty_on_hand_scaled), 0) AS total_qty_scaled,
                COALESCE(SUM(wb.total_value_minor), 0) AS total_value_minor
         FROM warehouses w LEFT JOIN warehouse_balances wb ON wb.warehouse_id = w.id
         WHERE w.is_active = 1 GROUP BY w.id ORDER BY w.id ASC`
      );
      const customers = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT c.id, c.code, c.name, reg.id AS region_id, COALESCE(reg.name, '—') AS region_name,
                COALESCE(sr.name, '—') AS rep_name, sr.id AS rep_id,
                COALESCE((SELECT SUM(si.total_minor) FROM sales_invoices si WHERE si.customer_id = c.id AND si.status = 'POSTED' AND si.invoice_date BETWEEN ? AND ?), 0) AS sales_minor,
                COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.customer_id = c.id AND rv.status = 'POSTED' AND rv.receipt_date BETWEEN ? AND ?), 0) AS collected_minor,
                COALESCE((SELECT SUM(jl.debit_minor - jl.credit_minor) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE jl.party_type = 'CUSTOMER' AND jl.party_id = c.id AND je.status IN ('POSTED', 'REVERSED')), 0) AS balance_minor
         FROM customers c
         LEFT JOIN regions reg ON reg.id = c.region_id
         LEFT JOIN sales_reps sr ON sr.id = c.sales_rep_id
         WHERE c.is_active = 1 ORDER BY balance_minor DESC, sales_minor DESC`,
        fromDate, toDate, fromDate, toDate
      );
      const suppliers = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT s.id, s.code, s.name, s.phone,
                COALESCE((SELECT SUM(pi.total_minor) FROM purchase_invoices pi WHERE pi.supplier_id = s.id AND pi.status = 'POSTED' AND pi.invoice_date BETWEEN ? AND ?), 0) AS purchases_minor,
                COALESCE((SELECT SUM(pv.amount_minor) FROM payment_vouchers pv WHERE pv.payee_type = 'SUPPLIER' AND pv.payee_id = s.id AND pv.status = 'POSTED' AND pv.payment_date BETWEEN ? AND ?), 0) AS paid_minor,
                COALESCE((SELECT SUM(jl.credit_minor - jl.debit_minor) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE jl.party_type = 'SUPPLIER' AND jl.party_id = s.id AND je.status IN ('POSTED', 'REVERSED')), 0) AS balance_minor
         FROM suppliers s WHERE s.is_active = 1 ORDER BY balance_minor DESC`,
        fromDate, toDate, fromDate, toDate
      );
      const reps = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT sr.id, sr.code, sr.name, COALESCE(reg.name, '—') AS region_name, reg.id AS region_id,
                COALESCE((SELECT SUM(si.total_minor) FROM sales_invoices si WHERE si.sales_rep_id = sr.id AND si.status = 'POSTED' AND si.invoice_date BETWEEN ? AND ?), 0) AS sales_minor,
                COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.sales_rep_id = sr.id AND rv.status = 'POSTED' AND rv.receipt_date BETWEEN ? AND ?), 0) AS collected_minor,
                COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.sales_rep_id = sr.id AND rv.status = 'POSTED' AND rv.custody_status IN ('DEPOSITED_APPROVED', 'DIRECT_DEPOSITED')), 0) AS handed_minor,
                COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.sales_rep_id = sr.id AND rv.status = 'POSTED' AND rv.custody_status IN ('HELD_BY_REP', 'HANDED_OVER_PENDING')), 0) AS custody_minor,
                COALESCE((SELECT SUM(cl.commission_amount_minor) FROM commission_ledger cl WHERE cl.sales_rep_id = sr.id AND cl.status IN ('EARNED', 'APPROVED', 'PAYABLE', 'PAID', 'SETTLED')), 0) AS commission_minor
         FROM sales_reps sr LEFT JOIN regions reg ON reg.id = sr.region_id WHERE sr.is_active = 1`,
        fromDate, toDate, fromDate, toDate
      );
      const expenses = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT a.id AS account_id, a.code, a.name_ar, COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS amount_minor
         FROM accounts a
         JOIN journal_lines jl ON jl.account_id = a.id
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         WHERE a.account_type = 'EXPENSE' AND je.status IN ('POSTED', 'REVERSED') AND je.posting_date BETWEEN ? AND ?
         GROUP BY a.id HAVING amount_minor > 0 ORDER BY amount_minor DESC`,
        fromDate, toDate
      );

      const cashTotal = treasuries.reduce((s, r) => s + Number(r.current_balance_minor || 0), 0);
      const invTotal = warehouses.reduce((s, r) => s + Number(r.total_value_minor || 0), 0);
      const custArTotal = customers.reduce((s, r) => s + Number(r.balance_minor || 0), 0);
      const supApTotal = suppliers.reduce((s, r) => s + Number(r.balance_minor || 0), 0);
      const repCustodyTotal = reps.reduce((s, r) => s + Number(r.custody_minor || 0), 0);

      const cards: ReportCard[] = [
        { label: 'إجمالي المبيعات', value: salesGross, type: 'money', tone: 'info' },
        { label: 'مرتجعات المبيعات', value: salesRet, type: 'money', tone: 'warn' },
        { label: 'إجمالي المشتريات', value: purchTotal, type: 'money', tone: 'info' },
        { label: 'أرصدة الخزائن والبنوك', value: cashTotal, type: 'money', tone: 'good' },
        { label: 'مديونية العملاء القائمة', value: custArTotal, type: 'money', tone: 'warn' },
        { label: 'مستحقات الموردين', value: supApTotal, type: 'money', tone: 'bad' },
        { label: 'عهد المناديب غير الموردة', value: repCustodyTotal, type: 'money', tone: repCustodyTotal > 0 ? 'warn' : 'good' },
      ];
      if (allowCost) cards.push({ label: 'تقييم المخازن الحالي', value: invTotal, type: 'money', tone: 'info' });
      if (allowProfit) {
        cards.push({ label: 'إجمالي المصروفات', value: inc.totalExpensesMinor, type: 'money', tone: 'bad' });
        cards.push({ label: 'صافي الربح المحاسبي', value: inc.netProfitMinor, type: 'money', tone: inc.netProfitMinor >= 0 ? 'good' : 'bad' });
      }

      const sections: ReportSection[] = [
        {
          key: 'exec_treasuries',
          title: 'ملخص الخزائن والحسابات البنكية (اضغط لفتح كشف الحركة التراكمي)',
          columns: [
            { key: 'code', label: 'الكود' },
            { key: 'name', label: 'الخزينة / البنك', link: { kind: 'treasury', idKey: 'id' } },
            { key: 'treasury_type', label: 'النوع' },
            { key: 'account_code', label: 'حساب الأستاذ' },
            { key: 'current_balance_minor', label: 'الرصيد الفعلي الحالي', type: 'money' },
          ],
          rows: treasuries,
          totals: sumBy(treasuries, ['current_balance_minor']),
        },
        {
          key: 'exec_reps',
          title: 'ملخص المناديب والتحصيلات والعهد والعمولات (اضغط على المندوب للتقرير الكامل)',
          columns: [
            { key: 'code', label: 'الكود' },
            { key: 'name', label: 'المندوب', link: { kind: 'rep', idKey: 'id' } },
            { key: 'region_name', label: 'المنطقة', link: { kind: 'region', idKey: 'region_id' } },
            { key: 'sales_minor', label: 'المبيعات', type: 'money' },
            { key: 'collected_minor', label: 'إجمالي المحصل', type: 'money' },
            { key: 'handed_minor', label: 'المورد للخزينة', type: 'money' },
            { key: 'custody_minor', label: 'متبقي بعهدة المندوب', type: 'money' },
            { key: 'commission_minor', label: 'العمولات المكتسبة', type: 'money' },
          ],
          rows: reps,
          totals: sumBy(reps, ['sales_minor', 'collected_minor', 'handed_minor', 'custody_minor', 'commission_minor']),
        },
        {
          key: 'exec_customers',
          title: 'ملخص العملاء وأرصدتهم (اضغط على العميل لكشف تعاملاته وفواتيره)',
          columns: [
            { key: 'code', label: 'الكود' },
            { key: 'name', label: 'العميل', link: { kind: 'customer', idKey: 'id' } },
            { key: 'region_name', label: 'المنطقة', link: { kind: 'region', idKey: 'region_id' } },
            { key: 'rep_name', label: 'المندوب', link: { kind: 'rep', idKey: 'rep_id' } },
            { key: 'sales_minor', label: 'مبيعات الفترة', type: 'money' },
            { key: 'collected_minor', label: 'تحصيلات الفترة', type: 'money' },
            { key: 'balance_minor', label: 'الرصيد الحالي', type: 'money' },
          ],
          rows: customers,
          totals: sumBy(customers, ['sales_minor', 'collected_minor', 'balance_minor']),
        },
        {
          key: 'exec_suppliers',
          title: 'ملخص الموردين ومستحقاتهم (اضغط على المورد لكشف فواتيره وسداداته)',
          columns: [
            { key: 'code', label: 'الكود' },
            { key: 'name', label: 'المورد', link: { kind: 'supplier', idKey: 'id' } },
            { key: 'phone', label: 'الهاتف' },
            { key: 'purchases_minor', label: 'مشتريات الفترة', type: 'money' },
            { key: 'paid_minor', label: 'المسدد للفترة', type: 'money' },
            { key: 'balance_minor', label: 'الرصيد المستحق للمورد', type: 'money' },
          ],
          rows: suppliers,
          totals: sumBy(suppliers, ['purchases_minor', 'paid_minor', 'balance_minor']),
        },
        {
          key: 'exec_warehouses',
          title: 'ملخص المخازن وتقييم البضاعة (اضغط على المخزن لكشف أرصدته وحركاته)',
          columns: [
            { key: 'code', label: 'الكود' },
            { key: 'name', label: 'المخزن', link: { kind: 'warehouse', idKey: 'id' } },
            { key: 'warehouse_type', label: 'التصنيف' },
            { key: 'items_count', label: 'عدد الأصناف', type: 'int' },
            ...(allowCost ? [{ key: 'total_value_minor', label: 'قيمة المخزون', type: 'money' as const }] : []),
          ],
          rows: warehouses,
          totals: allowCost ? sumBy(warehouses, ['total_value_minor']) : undefined,
        },
        {
          key: 'exec_expenses',
          title: 'ملخص المصروفات التشغيلية والإدارية (اضغط على الحساب لكشف القيود)',
          columns: [
            { key: 'code', label: 'رقم الحساب' },
            { key: 'name_ar', label: 'بند المصروف', link: { kind: 'account', idKey: 'account_id' } },
            { key: 'amount_minor', label: 'الإجمالي', type: 'money' },
          ],
          rows: expenses,
          totals: sumBy(expenses, ['amount_minor']),
        },
      ];

      return { code, title: 'التقرير الشامل المجمع للمطبعة (360°)', period, cards, sections, generatedAt };
    }

    // 2. DAILY MOVEMENTS LOG
    if (code === 'daily_journal_movements') {
      const rows = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT * FROM (
           SELECT 'SALES_INVOICE' AS doc_type, si.id AS doc_id, si.doc_no, si.invoice_date AS doc_date, 'فاتورة مبيعات' AS type_ar, c.name AS party_name, si.total_minor AS amount_minor, si.status
           FROM sales_invoices si JOIN customers c ON c.id = si.customer_id WHERE si.invoice_date BETWEEN ? AND ?
           UNION ALL
           SELECT 'SALES_RETURN', sr.id, sr.doc_no, sr.return_date, 'مرتجع مبيعات', c.name, sr.total_minor, sr.status
           FROM sales_returns sr JOIN customers c ON c.id = sr.customer_id WHERE sr.return_date BETWEEN ? AND ?
           UNION ALL
           SELECT 'PURCHASE_INVOICE', pi.id, pi.doc_no, pi.invoice_date, 'فاتورة مشتريات', s.name, pi.total_minor, pi.status
           FROM purchase_invoices pi JOIN suppliers s ON s.id = pi.supplier_id WHERE pi.invoice_date BETWEEN ? AND ?
           UNION ALL
           SELECT 'PURCHASE_RETURN', pr.id, pr.doc_no, pr.return_date, 'مردود مشتريات', s.name, pr.total_minor, pr.status
           FROM purchase_returns pr JOIN suppliers s ON s.id = pr.supplier_id WHERE pr.return_date BETWEEN ? AND ?
           UNION ALL
           SELECT 'RECEIPT_VOUCHER', rv.id, rv.doc_no, rv.receipt_date, 'سند قبض وتحصيل', c.name, rv.amount_minor, rv.status
           FROM receipt_vouchers rv JOIN customers c ON c.id = rv.customer_id WHERE rv.receipt_date BETWEEN ? AND ?
           UNION ALL
           SELECT 'CUSTODY_HANDOVER', h.id, h.doc_no, h.handover_date, 'توريد عهدة مندوب للخزينة', rep.name, h.amount_verified_minor, h.status
           FROM rep_custody_handovers h JOIN sales_reps rep ON rep.id = h.sales_rep_id WHERE h.handover_date BETWEEN ? AND ?
           UNION ALL
           SELECT 'PAYMENT_VOUCHER', pv.id, pv.doc_no, pv.payment_date, 'سند صرف نقدية', COALESCE(pv.description, pv.payee_type), pv.amount_minor, pv.status
           FROM payment_vouchers pv WHERE pv.payment_date BETWEEN ? AND ?
           UNION ALL
           SELECT 'STOCK_TRANSACTION', st.id, st.doc_no, st.doc_date, 'إذن مخزني (' || st.doc_type || ')', COALESCE(tw.name, fw.name, '—'),
                  COALESCE((SELECT SUM(sle.total_cost_minor) FROM stock_ledger_entries sle WHERE sle.stock_transaction_id = st.id), 0), 'POSTED'
           FROM stock_transactions st LEFT JOIN warehouses fw ON fw.id = st.from_warehouse_id LEFT JOIN warehouses tw ON tw.id = st.to_warehouse_id
           WHERE st.doc_date BETWEEN ? AND ?
           UNION ALL
           SELECT 'PRODUCTION_ORDER', po.id, po.doc_no, po.start_date, 'أمر تشغيل طباعة', i.name, po.actual_total_cost_minor, po.status
           FROM production_orders po JOIN items i ON i.id = po.item_id WHERE po.start_date BETWEEN ? AND ?
         ) ORDER BY doc_date DESC, doc_id DESC`,
        fromDate, toDate, fromDate, toDate, fromDate, toDate, fromDate, toDate,
        fromDate, toDate, fromDate, toDate, fromDate, toDate, fromDate, toDate, fromDate, toDate
      );

      return {
        code,
        title: 'دفتر الحركات اليومية الشامل بالتاريخ',
        subtitle: 'اضغط على رقم أي مستند لفتحه وعرضه وطباعته رسميًا',
        period,
        cards: [{ label: 'إجمالي الحركات المسجلة بالفترة', value: rows.length, type: 'int', tone: 'info' }],
        sections: [
          {
            key: 'daily_all',
            title: 'سجل كافة المستندات والحركات',
            columns: [
              { key: 'doc_date', label: 'التاريخ', type: 'date' },
              { key: 'doc_no', label: 'رقم المستند', link: { kind: 'doc', idKey: 'doc_id', docTypeKey: 'doc_type' } },
              { key: 'type_ar', label: 'نوع الحركة' },
              { key: 'party_name', label: 'الطرف / البيان' },
              { key: 'amount_minor', label: 'القيمة', type: 'money' },
              { key: 'status', label: 'الحالة', type: 'status' },
            ],
            rows,
            totals: sumBy(rows, ['amount_minor']),
          },
        ],
        generatedAt,
      };
    }

    // 3. FULL SALES REP REPORT (استلم من مين وإمتى وورّد الفلوس إمتى ولأي خزينة + العهدة + العمولات)
    if (code === 'rep_full') {
      const requestedId = q.repId ? Number(q.repId) : null;
      const effectiveId = u.roleCode === 'SALES_REP' && u.salesRepId ? u.salesRepId : requestedId;
      const rep = effectiveId
        ? queryOne<Record<string, unknown>>(req.db, `SELECT sr.*, reg.name AS region_name FROM sales_reps sr LEFT JOIN regions reg ON reg.id = sr.region_id WHERE sr.id = ?`, effectiveId)
        : queryOne<Record<string, unknown>>(req.db, `SELECT sr.*, reg.name AS region_name FROM sales_reps sr LEFT JOIN regions reg ON reg.id = sr.region_id WHERE sr.is_active = 1 ORDER BY sr.id ASC LIMIT 1`);
      if (!rep) return reply.code(404).send({ error: 'لا يوجد مندوب مطابق للعرض' });
      const repId = Number(rep.id);

      const collections = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT rv.id, rv.doc_no, rv.receipt_date, rv.amount_minor, rv.payment_method, rv.custody_status,
                rv.sales_invoice_id, COALESCE(si.doc_no, 'على الحساب') AS invoice_doc_no,
                c.id AS customer_id, c.code AS customer_code, c.name AS customer_name,
                h.id AS handover_id, COALESCE(h.doc_no, CASE WHEN rv.custody_status = 'DIRECT_DEPOSITED' THEN 'إيداع مباشر' ELSE 'لم يُورّد بعد' END) AS handover_doc_no,
                COALESCE(h.handover_date, CASE WHEN rv.custody_status = 'DIRECT_DEPOSITED' THEN rv.receipt_date ELSE 'في عهدة المندوب' END) AS handover_date_display,
                COALESCE(ht.id, dt.id) AS treasury_id,
                COALESCE(ht.name, dt.name, 'بعهدة المندوب (لم تدخل الخزينة)') AS receiving_treasury_name
         FROM receipt_vouchers rv
         JOIN customers c ON c.id = rv.customer_id
         LEFT JOIN sales_invoices si ON si.id = rv.sales_invoice_id
         LEFT JOIN rep_custody_handover_items hi ON hi.receipt_voucher_id = rv.id
         LEFT JOIN rep_custody_handovers h ON h.id = hi.handover_id
         LEFT JOIN treasuries ht ON ht.id = h.treasury_id
         LEFT JOIN treasuries dt ON dt.id = rv.treasury_id
         WHERE rv.sales_rep_id = ? AND rv.status = 'POSTED' AND rv.receipt_date BETWEEN ? AND ?
         ORDER BY rv.receipt_date DESC, rv.id DESC`,
        repId, fromDate, toDate
      );

      const handovers = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT h.id, h.doc_no, h.handover_date, h.treasury_id, t.name AS treasury_name,
                h.amount_claimed_minor, h.amount_verified_minor, h.variance_minor, h.status, COALESCE(h.notes, '—') AS notes
         FROM rep_custody_handovers h
         JOIN treasuries t ON t.id = h.treasury_id
         WHERE h.sales_rep_id = ? AND h.handover_date BETWEEN ? AND ?
         ORDER BY h.handover_date DESC, h.id DESC`,
        repId, fromDate, toDate
      );

      const invoices = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT si.id, si.doc_no, si.invoice_date, si.due_date, si.customer_id, c.name AS customer_name,
                si.total_minor, si.paid_minor, si.remaining_minor, si.status
         FROM sales_invoices si JOIN customers c ON c.id = si.customer_id
         WHERE si.sales_rep_id = ? AND si.invoice_date BETWEEN ? AND ?
         ORDER BY si.invoice_date DESC, si.id DESC`,
        repId, fromDate, toDate
      );

      const repCustomers = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT c.id, c.code, c.name, COALESCE(c.school_name, '—') AS school_name, COALESCE(c.phone_primary, '—') AS phone,
                COALESCE(reg.name, '—') AS region_name, reg.id AS region_id,
                COALESCE((SELECT SUM(si.total_minor) FROM sales_invoices si WHERE si.customer_id = c.id AND si.status = 'POSTED'), 0) AS total_sales_minor,
                COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.customer_id = c.id AND rv.status = 'POSTED'), 0) AS total_collected_minor,
                COALESCE((SELECT SUM(jl.debit_minor - jl.credit_minor) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE jl.party_type = 'CUSTOMER' AND jl.party_id = c.id AND je.status IN ('POSTED', 'REVERSED')), 0) AS balance_minor
         FROM customers c LEFT JOIN regions reg ON reg.id = c.region_id
         WHERE c.sales_rep_id = ? AND c.is_active = 1 ORDER BY balance_minor DESC`,
        repId
      );

      const commissions = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT cl.id, cp.name AS plan_name, cl.source_doc_type, cl.source_doc_id,
                COALESCE(si.doc_no, sr.doc_no, '#' || cl.source_doc_id) AS source_doc_no,
                cl.base_amount_minor, (cl.rate_pct_scaled / 10000.0) AS rate_pct,
                cl.commission_amount_minor, cl.status, substr(cl.created_at, 1, 10) AS created_date
         FROM commission_ledger cl
         JOIN commission_plans cp ON cp.id = cl.plan_id
         LEFT JOIN sales_invoices si ON cl.source_doc_type = 'SALES_INVOICE' AND si.id = cl.source_doc_id
         LEFT JOIN sales_returns sr ON cl.source_doc_type = 'SALES_RETURN' AND sr.id = cl.source_doc_id
         WHERE cl.sales_rep_id = ?
         ORDER BY cl.id DESC`,
        repId
      );

      const salesSum = invoices.filter((i) => i.status === 'POSTED').reduce((s, r) => s + Number(r.total_minor || 0), 0);
      const collectedSum = collections.reduce((s, r) => s + Number(r.amount_minor || 0), 0);
      const handedSum = collections
        .filter((r) => r.custody_status === 'DEPOSITED_APPROVED' || r.custody_status === 'DIRECT_DEPOSITED')
        .reduce((s, r) => s + Number(r.amount_minor || 0), 0);
      const heldNowMinor = queryOne<{ s: number }>(
        req.db,
        `SELECT COALESCE(SUM(amount_minor), 0) AS s FROM receipt_vouchers WHERE sales_rep_id = ? AND status = 'POSTED' AND custody_status IN ('HELD_BY_REP', 'HANDED_OVER_PENDING')`,
        repId
      )?.s ?? 0;
      const commEarned = commissions.reduce((s, r) => s + Number(r.commission_amount_minor || 0), 0);
      const commPaid = commissions.filter((r) => r.status === 'PAID').reduce((s, r) => s + Number(r.commission_amount_minor || 0), 0);
      const targetMinor = Number(rep.monthly_target_minor || 0);
      const targetPct = targetMinor > 0 ? (salesSum / targetMinor) * 100 : 0;

      return {
        code,
        title: `التقرير الشامل وكشف العهدة للمندوب: ${String(rep.name)} (${String(rep.code)})`,
        subtitle: `المنطقة: ${String(rep.region_name ?? 'غير محدد')} — الهاتف: ${String(rep.phone ?? '—')}`,
        period,
        cards: [
          { label: 'المستهدف الشهري', value: targetMinor, type: 'money', tone: 'info' },
          { label: 'مبيعات المندوب المعتمدة', value: salesSum, type: 'money', tone: 'info' },
          { label: 'تحقيق المستهدف', value: targetPct, type: 'pct', tone: targetPct >= 80 ? 'good' : 'warn' },
          { label: 'إجمالي ما استلمه من العملاء', value: collectedSum, type: 'money', tone: 'good' },
          { label: 'ما ورّده للخزينة فعليًا', value: handedSum, type: 'money', tone: 'good' },
          { label: 'المتبقي بعهدة المندوب الآن', value: heldNowMinor, type: 'money', tone: heldNowMinor > 0 ? 'warn' : 'good' },
          { label: 'صافي العمولات المكتسبة', value: commEarned, type: 'money', tone: 'info' },
          { label: 'العمولات المصروفة له', value: commPaid, type: 'money', tone: 'good' },
        ],
        sections: [
          {
            key: 'rep_collections_detail',
            title: 'سجل التحصيلات التفصيلي: استلم من مين وإمتى، وورّد الفلوس إمتى ولأي خزينة',
            note: 'اضغط على رقم سند القبض أو الفاتورة أو سند التوريد لعرض المستند وطباعته، أو على العميل لكشف حسابه',
            columns: [
              { key: 'doc_no', label: 'سند القبض', link: { kind: 'doc', idKey: 'id', docType: 'RECEIPT_VOUCHER' } },
              { key: 'receipt_date', label: 'تاريخ الاستلام', type: 'date' },
              { key: 'customer_name', label: 'استلم من العميل', link: { kind: 'customer', idKey: 'customer_id' } },
              { key: 'invoice_doc_no', label: 'عن فاتورة', link: { kind: 'doc', idKey: 'sales_invoice_id', docType: 'SALES_INVOICE' } },
              { key: 'amount_minor', label: 'المبلغ المستلم', type: 'money' },
              { key: 'payment_method', label: 'الوسيلة' },
              { key: 'custody_status', label: 'حالة العهدة', type: 'status' },
              { key: 'handover_doc_no', label: 'سند التوريد للخزينة', link: { kind: 'doc', idKey: 'handover_id', docType: 'CUSTODY_HANDOVER' } },
              { key: 'handover_date_display', label: 'تاريخ التوريد للخزينة' },
              { key: 'receiving_treasury_name', label: 'الخزينة المستلمة', link: { kind: 'treasury', idKey: 'treasury_id' } },
            ],
            rows: collections,
            totals: sumBy(collections, ['amount_minor']),
          },
          {
            key: 'rep_handovers_detail',
            title: 'سندات تسليم وتوريد عهدة المندوب للخزينة والفروقات',
            columns: [
              { key: 'doc_no', label: 'سند التوريد', link: { kind: 'doc', idKey: 'id', docType: 'CUSTODY_HANDOVER' } },
              { key: 'handover_date', label: 'تاريخ التوريد', type: 'date' },
              { key: 'treasury_name', label: 'الخزينة المستلمة', link: { kind: 'treasury', idKey: 'treasury_id' } },
              { key: 'amount_claimed_minor', label: 'إجمالي سندات القبض', type: 'money' },
              { key: 'amount_verified_minor', label: 'المورّد فعليًا للخزينة', type: 'money' },
              { key: 'variance_minor', label: 'فرق الجرد', type: 'money' },
              { key: 'status', label: 'الحالة', type: 'status' },
              { key: 'notes', label: 'ملاحظات' },
            ],
            rows: handovers,
            totals: sumBy(handovers, ['amount_claimed_minor', 'amount_verified_minor', 'variance_minor']),
          },
          {
            key: 'rep_invoices_detail',
            title: 'فواتير مبيعات المندوب خلال الفترة',
            columns: [
              { key: 'doc_no', label: 'رقم الفاتورة', link: { kind: 'doc', idKey: 'id', docType: 'SALES_INVOICE' } },
              { key: 'invoice_date', label: 'التاريخ', type: 'date' },
              { key: 'due_date', label: 'الاستحقاق', type: 'date' },
              { key: 'customer_name', label: 'العميل', link: { kind: 'customer', idKey: 'customer_id' } },
              { key: 'total_minor', label: 'الإجمالي', type: 'money' },
              { key: 'paid_minor', label: 'المحصل', type: 'money' },
              { key: 'remaining_minor', label: 'المتبقي', type: 'money' },
              { key: 'status', label: 'الحالة', type: 'status' },
            ],
            rows: invoices,
            totals: sumBy(invoices, ['total_minor', 'paid_minor', 'remaining_minor']),
          },
          {
            key: 'rep_customers_detail',
            title: 'عملاء المندوب وأرصدتهم الحالية',
            columns: [
              { key: 'code', label: 'كود العميل' },
              { key: 'name', label: 'اسم العميل', link: { kind: 'customer', idKey: 'id' } },
              { key: 'school_name', label: 'المدرسة / المكتبة' },
              { key: 'region_name', label: 'المنطقة', link: { kind: 'region', idKey: 'region_id' } },
              { key: 'phone', label: 'الهاتف' },
              { key: 'total_sales_minor', label: 'إجمالي المبيعات', type: 'money' },
              { key: 'total_collected_minor', label: 'إجمالي المسدد', type: 'money' },
              { key: 'balance_minor', label: 'الرصيد الحالي', type: 'money' },
            ],
            rows: repCustomers,
            totals: sumBy(repCustomers, ['total_sales_minor', 'total_collected_minor', 'balance_minor']),
          },
          {
            key: 'rep_commissions_detail',
            title: 'سجل عمولات المندوب والتسويات',
            columns: [
              { key: 'created_date', label: 'التاريخ', type: 'date' },
              { key: 'plan_name', label: 'خطة العمولة' },
              { key: 'source_doc_no', label: 'المستند المصدر', link: { kind: 'doc', idKey: 'source_doc_id', docTypeKey: 'source_doc_type' } },
              { key: 'base_amount_minor', label: 'وعاء العمولة', type: 'money' },
              { key: 'rate_pct', label: 'النسبة %', type: 'pct' },
              { key: 'commission_amount_minor', label: 'قيمة العمولة', type: 'money' },
              { key: 'status', label: 'الحالة', type: 'status' },
            ],
            rows: commissions,
            totals: sumBy(commissions, ['base_amount_minor', 'commission_amount_minor']),
          },
        ],
        generatedAt,
      };
    }

    // 4. ALL REPS COMPARISON & CUSTODY REPORT
    if (code === 'reps_comparison') {
      const rows = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT sr.id, sr.code, sr.name, COALESCE(sr.phone, '—') AS phone,
                reg.id AS region_id, COALESCE(reg.name, '—') AS region_name,
                (SELECT COUNT(*) FROM customers c WHERE c.sales_rep_id = sr.id AND c.is_active = 1) AS customers_count,
                sr.monthly_target_minor,
                COALESCE((SELECT SUM(si.total_minor) FROM sales_invoices si WHERE si.sales_rep_id = sr.id AND si.status = 'POSTED' AND si.invoice_date BETWEEN ? AND ?), 0) AS sales_minor,
                COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.sales_rep_id = sr.id AND rv.status = 'POSTED' AND rv.receipt_date BETWEEN ? AND ?), 0) AS collected_minor,
                COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.sales_rep_id = sr.id AND rv.status = 'POSTED' AND rv.custody_status IN ('DEPOSITED_APPROVED', 'DIRECT_DEPOSITED')), 0) AS deposited_minor,
                COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.sales_rep_id = sr.id AND rv.status = 'POSTED' AND rv.custody_status IN ('HELD_BY_REP', 'HANDED_OVER_PENDING')), 0) AS unhanded_minor,
                COALESCE((SELECT SUM(h.variance_minor) FROM rep_custody_handovers h WHERE h.sales_rep_id = sr.id), 0) AS variance_minor,
                COALESCE((SELECT SUM(cl.commission_amount_minor) FROM commission_ledger cl WHERE cl.sales_rep_id = sr.id AND cl.status IN ('EARNED', 'APPROVED', 'PAYABLE', 'PAID', 'SETTLED')), 0) AS commission_earned_minor,
                COALESCE((SELECT SUM(cl.commission_amount_minor) FROM commission_ledger cl WHERE cl.sales_rep_id = sr.id AND cl.status = 'PAID'), 0) AS commission_paid_minor
         FROM sales_reps sr LEFT JOIN regions reg ON reg.id = sr.region_id
         WHERE sr.is_active = 1 ORDER BY sales_minor DESC`,
        fromDate, toDate, fromDate, toDate
      );
      const tots = sumBy(rows, ['sales_minor', 'collected_minor', 'deposited_minor', 'unhanded_minor', 'variance_minor', 'commission_earned_minor', 'commission_paid_minor']);
      return {
        code,
        title: 'تقرير أداء وعهد وعمولات جميع المناديب الشامل',
        subtitle: 'اضغط على اسم أي مندوب لفتح تقريره الكامل (من استلم منهم ومتى ورّد للخزينة)',
        period,
        cards: [
          { label: 'إجمالي مبيعات المناديب', value: tots.sales_minor, type: 'money', tone: 'info' },
          { label: 'إجمالي تحصيلات المناديب', value: tots.collected_minor, type: 'money', tone: 'good' },
          { label: 'المورّد والمعتمد بالخزائن', value: tots.deposited_minor, type: 'money', tone: 'good' },
          { label: 'إجمالي العهد غير الموردة الآن', value: tots.unhanded_minor, type: 'money', tone: tots.unhanded_minor > 0 ? 'warn' : 'good' },
        ],
        sections: [
          {
            key: 'reps_all',
            title: 'جدول المناديب والعهد والعمولات',
            columns: [
              { key: 'code', label: 'الكود' },
              { key: 'name', label: 'اسم المندوب', link: { kind: 'rep', idKey: 'id' } },
              { key: 'region_name', label: 'المنطقة', link: { kind: 'region', idKey: 'region_id' } },
              { key: 'customers_count', label: 'العملاء', type: 'int' },
              { key: 'monthly_target_minor', label: 'المستهدف الشهري', type: 'money' },
              { key: 'sales_minor', label: 'المبيعات', type: 'money' },
              { key: 'collected_minor', label: 'إجمالي المحصل', type: 'money' },
              { key: 'deposited_minor', label: 'المورّد للخزينة', type: 'money' },
              { key: 'unhanded_minor', label: 'متبقي بعهدة المندوب', type: 'money' },
              { key: 'variance_minor', label: 'فروقات الجرد', type: 'money' },
              { key: 'commission_earned_minor', label: 'العمولة المكتسبة', type: 'money' },
              { key: 'commission_paid_minor', label: 'العمولة المصروفة', type: 'money' },
            ],
            rows,
            totals: tots,
          },
        ],
        generatedAt,
      };
    }

    // 5. REGIONS & REGION CUSTOMERS DRILL-DOWN
    if (code === 'region_customers') {
      const regionId = q.regionId ? Number(q.regionId) : null;
      const selectedReg = regionId ? queryOne<{ id: number; name: string; code: string }>(req.db, `SELECT id, name, code FROM regions WHERE id = ?`, regionId) : null;

      const regionsSummary = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT reg.id, reg.code, reg.name, COALESCE(reg.description, '—') AS description,
                COUNT(DISTINCT c.id) AS customers_count,
                COALESCE((SELECT SUM(si.total_minor) FROM sales_invoices si JOIN customers cx ON cx.id = si.customer_id WHERE cx.region_id = reg.id AND si.status = 'POSTED'), 0) AS sales_minor,
                COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv JOIN customers cx ON cx.id = rv.customer_id WHERE cx.region_id = reg.id AND rv.status = 'POSTED'), 0) AS collected_minor,
                COALESCE((
                  SELECT SUM(jl.debit_minor - jl.credit_minor)
                  FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id
                  JOIN customers cx ON jl.party_type = 'CUSTOMER' AND cx.id = jl.party_id
                  WHERE cx.region_id = reg.id AND je.status IN ('POSTED', 'REVERSED')
                ), 0) AS balance_minor
         FROM regions reg
         LEFT JOIN customers c ON c.region_id = reg.id AND c.is_active = 1
         WHERE reg.is_active = 1
         GROUP BY reg.id ORDER BY sales_minor DESC`
      );

      const custRows = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT c.id, c.code, c.name, COALESCE(c.school_name, c.organization_name, '—') AS school_name,
                c.customer_type, COALESCE(c.phone_primary, '—') AS phone,
                reg.id AS region_id, COALESCE(reg.name, 'غير محدد') AS region_name,
                sr.id AS rep_id, COALESCE(sr.name, 'مباشر') AS rep_name,
                (SELECT COUNT(*) FROM sales_invoices si WHERE si.customer_id = c.id AND si.status = 'POSTED') AS invoices_count,
                COALESCE((SELECT SUM(si.total_minor) FROM sales_invoices si WHERE si.customer_id = c.id AND si.status = 'POSTED'), 0) AS sales_minor,
                COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.customer_id = c.id AND rv.status = 'POSTED'), 0) AS collected_minor,
                COALESCE((SELECT SUM(sr2.total_minor) FROM sales_returns sr2 WHERE sr2.customer_id = c.id AND sr2.status = 'POSTED'), 0) AS returns_minor,
                COALESCE((SELECT SUM(jl.debit_minor - jl.credit_minor) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE jl.party_type = 'CUSTOMER' AND jl.party_id = c.id AND je.status IN ('POSTED', 'REVERSED')), 0) AS balance_minor
         FROM customers c
         LEFT JOIN regions reg ON reg.id = c.region_id
         LEFT JOIN sales_reps sr ON sr.id = c.sales_rep_id
         WHERE c.is_active = 1 ${regionId ? 'AND c.region_id = ?' : ''}
         ORDER BY balance_minor DESC, sales_minor DESC`,
        ...(regionId ? [regionId] : [])
      );

      const custTotals = sumBy(custRows, ['sales_minor', 'collected_minor', 'returns_minor', 'balance_minor']);
      return {
        code,
        title: selectedReg ? `عملاء وتعاملات منطقة: ${selectedReg.name} (${selectedReg.code})` : 'تقرير المناطق الجغرافية وعملاء كل منطقة',
        subtitle: 'اضغط على أي منطقة لتصفية عملائها، واضغط على اسم أي عميل لفتح كشف تعاملاته وفواتيره الكاملة',
        period,
        cards: [
          { label: 'عدد العملاء المعروضين', value: custRows.length, type: 'int', tone: 'info' },
          { label: 'إجمالي المبيعات', value: custTotals.sales_minor, type: 'money', tone: 'info' },
          { label: 'إجمالي التحصيلات', value: custTotals.collected_minor, type: 'money', tone: 'good' },
          { label: 'المديونية القائمة', value: custTotals.balance_minor, type: 'money', tone: custTotals.balance_minor > 0 ? 'warn' : 'good' },
        ],
        sections: [
          ...(selectedReg
            ? []
            : [
                {
                  key: 'regions_summary',
                  title: 'ملخص جميع المناطق الجغرافية (اضغط على اسم المنطقة لعرض عملائها فقط)',
                  columns: [
                    { key: 'code', label: 'كود المنطقة' },
                    { key: 'name', label: 'المنطقة', link: { kind: 'region' as const, idKey: 'id' } },
                    { key: 'description', label: 'الوصف' },
                    { key: 'customers_count', label: 'عدد العملاء', type: 'int' as const },
                    { key: 'sales_minor', label: 'المبيعات', type: 'money' as const },
                    { key: 'collected_minor', label: 'التحصيلات', type: 'money' as const },
                    { key: 'balance_minor', label: 'المديونية القائمة', type: 'money' as const },
                  ],
                  rows: regionsSummary,
                  totals: sumBy(regionsSummary, ['sales_minor', 'collected_minor', 'balance_minor']),
                },
              ]),
          {
            key: 'region_customers_table',
            title: selectedReg ? `قائمة عملاء منطقة ${selectedReg.name}` : 'جميع العملاء موزعين حسب المنطقة',
            columns: [
              { key: 'code', label: 'كود العميل' },
              { key: 'name', label: 'اسم العميل (اضغط للكشف التفصيلي)', link: { kind: 'customer', idKey: 'id' } },
              { key: 'school_name', label: 'المدرسة / المكتبة' },
              { key: 'region_name', label: 'المنطقة', link: { kind: 'region', idKey: 'region_id' } },
              { key: 'rep_name', label: 'المندوب المسؤول', link: { kind: 'rep', idKey: 'rep_id' } },
              { key: 'phone', label: 'الهاتف' },
              { key: 'invoices_count', label: 'الفواتير', type: 'int' },
              { key: 'sales_minor', label: 'المبيعات', type: 'money' },
              { key: 'collected_minor', label: 'المسدد', type: 'money' },
              { key: 'returns_minor', label: 'المرتجعات', type: 'money' },
              { key: 'balance_minor', label: 'الرصيد الحالي', type: 'money' },
            ],
            rows: custRows,
            totals: custTotals,
          },
        ],
        generatedAt,
      };
    }

    // 6. CUSTOMER 360 STATEMENT & CLICKABLE INVOICES
    if (code === 'customer_360') {
      const requestedId = q.customerId ? Number(q.customerId) : null;
      const cust = requestedId
        ? queryOne<Record<string, unknown>>(req.db, `SELECT c.*, reg.name AS region_name, sr.name AS rep_name FROM customers c LEFT JOIN regions reg ON reg.id = c.region_id LEFT JOIN sales_reps sr ON sr.id = c.sales_rep_id WHERE c.id = ?`, requestedId)
        : queryOne<Record<string, unknown>>(req.db, `SELECT c.*, reg.name AS region_name, sr.name AS rep_name FROM customers c LEFT JOIN regions reg ON reg.id = c.region_id LEFT JOIN sales_reps sr ON sr.id = c.sales_rep_id WHERE c.is_active = 1 ORDER BY c.id ASC LIMIT 1`);
      if (!cust) return reply.code(404).send({ error: 'العميل غير موجود' });
      const cid = Number(cust.id);

      const ledger = getPartySubledgerStatement(req.db, 'CUSTOMER', cid, fromDate, toDate);
      const invoices = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT si.id, si.doc_no, si.invoice_date, si.due_date, si.payment_mode,
                COALESCE(sr.name, 'مباشر') AS rep_name, sr.id AS rep_id,
                si.subtotal_minor, (si.line_discount_minor + si.invoice_discount_minor) AS discount_minor,
                si.tax_minor, si.total_minor, si.paid_minor, si.remaining_minor, si.status
         FROM sales_invoices si LEFT JOIN sales_reps sr ON sr.id = si.sales_rep_id
         WHERE si.customer_id = ? ORDER BY si.invoice_date DESC, si.id DESC`,
        cid
      );
      const receipts = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT rv.id, rv.doc_no, rv.receipt_date, rv.amount_minor, rv.payment_method, rv.custody_status,
                rv.sales_invoice_id, COALESCE(si.doc_no, 'على الحساب') AS invoice_doc_no,
                sr.id AS rep_id, COALESCE(sr.name, 'مباشر') AS rep_name,
                COALESCE(ht.name, dt.name, 'بعهدة المندوب') AS treasury_name
         FROM receipt_vouchers rv
         LEFT JOIN sales_invoices si ON si.id = rv.sales_invoice_id
         LEFT JOIN sales_reps sr ON sr.id = rv.sales_rep_id
         LEFT JOIN rep_custody_handover_items hi ON hi.receipt_voucher_id = rv.id
         LEFT JOIN rep_custody_handovers h ON h.id = hi.handover_id
         LEFT JOIN treasuries ht ON ht.id = h.treasury_id
         LEFT JOIN treasuries dt ON dt.id = rv.treasury_id
         WHERE rv.customer_id = ? ORDER BY rv.receipt_date DESC, rv.id DESC`,
        cid
      );
      const returns = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT sr.id, sr.doc_no, sr.return_date, sr.sales_invoice_id, si.doc_no AS invoice_doc_no, sr.total_minor, sr.reason, sr.status
         FROM sales_returns sr JOIN sales_invoices si ON si.id = sr.sales_invoice_id
         WHERE sr.customer_id = ? ORDER BY sr.return_date DESC`,
        cid
      );
      const agreements = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT cpa.id, i.id AS item_id, i.code AS item_code, i.name AS item_name, cpa.agreed_price_minor,
                (cpa.discount_pct_scaled / 10000.0) AS discount_pct, cpa.valid_from, cpa.valid_to, COALESCE(cpa.annual_agreement_ref, '—') AS ref
         FROM customer_price_agreements cpa JOIN items i ON i.id = cpa.item_id
         WHERE cpa.customer_id = ? AND cpa.is_active = 1`,
        cid
      );

      let overdueMinor = 0;
      let overdueCount = 0;
      for (const inv of invoices) {
        if (inv.status === 'POSTED' && Number(inv.remaining_minor) > 0 && String(inv.due_date) < today) {
          overdueMinor += Number(inv.remaining_minor);
          overdueCount++;
        }
      }

      return {
        code,
        title: `كشف حساب وتعاملات العميل: ${String(cust.name)} (${String(cust.code)})`,
        subtitle: `المنطقة: ${String(cust.region_name ?? '—')} | المندوب: ${String(cust.rep_name ?? '—')} | الهاتف: ${String(cust.phone_primary ?? '—')}`,
        period,
        cards: [
          { label: 'رصيد أول المدة', value: ledger.openingBalanceMinor, type: 'money', tone: 'info' },
          { label: 'إجمالي الحركات المدينة (مبيعات)', value: ledger.totalDebitMinor, type: 'money', tone: 'info' },
          { label: 'إجمالي الحركات الدائنة (سداد ومرتجع)', value: ledger.totalCreditMinor, type: 'money', tone: 'good' },
          { label: 'الرصيد التراكمي الحالي', value: ledger.closingBalanceMinor, type: 'money', tone: ledger.closingBalanceMinor > 0 ? 'warn' : 'good' },
          { label: 'حد الائتمان المسموح', value: Number(cust.credit_limit_minor || 0), type: 'money', tone: 'info' },
          { label: `مديونية متأخرة (${overdueCount} فاتورة)`, value: overdueMinor, type: 'money', tone: overdueMinor > 0 ? 'bad' : 'good' },
        ],
        sections: [
          {
            key: 'cust_invoices',
            title: 'فواتير مبيعات العميل (اضغط على رقم أي فاتورة لفتحها وعرض بنودها وطباعتها)',
            columns: [
              { key: 'doc_no', label: 'رقم الفاتورة', link: { kind: 'doc', idKey: 'id', docType: 'SALES_INVOICE' } },
              { key: 'invoice_date', label: 'تاريخ الفاتورة', type: 'date' },
              { key: 'due_date', label: 'الاستحقاق', type: 'date' },
              { key: 'rep_name', label: 'المندوب', link: { kind: 'rep', idKey: 'rep_id' } },
              { key: 'subtotal_minor', label: 'الفرعي', type: 'money' },
              { key: 'discount_minor', label: 'الخصم', type: 'money' },
              { key: 'tax_minor', label: 'الضريبة', type: 'money' },
              { key: 'total_minor', label: 'الإجمالي', type: 'money' },
              { key: 'paid_minor', label: 'المدفوع', type: 'money' },
              { key: 'remaining_minor', label: 'المتبقي', type: 'money' },
              { key: 'status', label: 'الحالة', type: 'status' },
            ],
            rows: invoices,
            totals: sumBy(invoices, ['total_minor', 'paid_minor', 'remaining_minor']),
          },
          {
            key: 'cust_ledger',
            title: 'كشف الحساب المحاسبي بالرصيد التراكمي',
            columns: [
              { key: 'postingDate', label: 'التاريخ', type: 'date' },
              { key: 'entryNo', label: 'رقم القيد', link: { kind: 'doc', idKey: 'journalEntryId', docType: 'JOURNAL_ENTRY' } },
              { key: 'description', label: 'البيان', link: { kind: 'doc', idKey: 'sourceDocId', docTypeKey: 'sourceDocType' } },
              { key: 'debitMinor', label: 'مدين (+)', type: 'money' },
              { key: 'creditMinor', label: 'دائن (-)', type: 'money' },
              { key: 'runningBalanceMinor', label: 'الرصيد التراكمي', type: 'money' },
            ],
            rows: ledger.rows as unknown as Array<Record<string, unknown>>,
            totals: { debitMinor: ledger.totalDebitMinor, creditMinor: ledger.totalCreditMinor },
          },
          {
            key: 'cust_receipts',
            title: 'سندات القبض والتحصيلات المستلمة من العميل',
            columns: [
              { key: 'doc_no', label: 'رقم السند', link: { kind: 'doc', idKey: 'id', docType: 'RECEIPT_VOUCHER' } },
              { key: 'receipt_date', label: 'التاريخ', type: 'date' },
              { key: 'invoice_doc_no', label: 'الفاتورة', link: { kind: 'doc', idKey: 'sales_invoice_id', docType: 'SALES_INVOICE' } },
              { key: 'rep_name', label: 'المندوب المحصّل', link: { kind: 'rep', idKey: 'rep_id' } },
              { key: 'amount_minor', label: 'المبلغ', type: 'money' },
              { key: 'payment_method', label: 'الوسيلة' },
              { key: 'custody_status', label: 'حالة التوريد', type: 'status' },
              { key: 'treasury_name', label: 'الخزينة' },
            ],
            rows: receipts,
            totals: sumBy(receipts, ['amount_minor']),
          },
          {
            key: 'cust_returns',
            title: 'مرتجعات المبيعات الخاصة بالعميل',
            columns: [
              { key: 'doc_no', label: 'رقم المرتجع', link: { kind: 'doc', idKey: 'id', docType: 'SALES_RETURN' } },
              { key: 'return_date', label: 'التاريخ', type: 'date' },
              { key: 'invoice_doc_no', label: 'الفاتورة الأصلية', link: { kind: 'doc', idKey: 'sales_invoice_id', docType: 'SALES_INVOICE' } },
              { key: 'total_minor', label: 'قيمة المرتجع', type: 'money' },
              { key: 'reason', label: 'السبب' },
              { key: 'status', label: 'الحالة', type: 'status' },
            ],
            rows: returns,
            totals: sumBy(returns, ['total_minor']),
          },
          ...(agreements.length > 0
            ? [
                {
                  key: 'cust_agreements',
                  title: 'اتفاقيات الأسعار الخاصة للعميل',
                  columns: [
                    { key: 'item_code', label: 'كود الصنف' },
                    { key: 'item_name', label: 'الصنف', link: { kind: 'item' as const, idKey: 'item_id' } },
                    { key: 'agreed_price_minor', label: 'السعر المتفق عليه', type: 'money' as const },
                    { key: 'discount_pct', label: 'خصم %', type: 'pct' as const },
                    { key: 'valid_from', label: 'من', type: 'date' as const },
                    { key: 'valid_to', label: 'إلى', type: 'date' as const },
                    { key: 'ref', label: 'المرجع' },
                  ],
                  rows: agreements,
                },
              ]
            : []),
        ],
        generatedAt,
      };
    }

    // 7. CUSTOMERS BALANCES & AGING
    if (code === 'customers_balances_aging') {
      const custs = queryAll<{ id: number; code: string; name: string; region_id: number | null; region_name: string | null; rep_id: number | null; rep_name: string | null }>(
        req.db,
        `SELECT c.id, c.code, c.name, reg.id AS region_id, reg.name AS region_name, sr.id AS rep_id, sr.name AS rep_name
         FROM customers c LEFT JOIN regions reg ON reg.id = c.region_id LEFT JOIN sales_reps sr ON sr.id = c.sales_rep_id
         WHERE c.is_active = 1 ORDER BY c.name ASC`
      );
      const agingRows: Array<Record<string, unknown>> = [];
      for (const c of custs) {
        const openInvs = queryAll<{ due_date: string; remaining_minor: number }>(
          req.db,
          `SELECT due_date, remaining_minor FROM sales_invoices WHERE customer_id = ? AND status = 'POSTED' AND remaining_minor > 0`,
          c.id
        );
        let d0_30 = 0, d31_60 = 0, d61_90 = 0, d90_plus = 0;
        for (const inv of openInvs) {
          const age = Math.max(0, daysBetween(inv.due_date, today));
          if (age <= 30) d0_30 += inv.remaining_minor;
          else if (age <= 60) d31_60 += inv.remaining_minor;
          else if (age <= 90) d61_90 += inv.remaining_minor;
          else d90_plus += inv.remaining_minor;
        }
        const totalBal = queryOne<{ b: number }>(
          req.db,
          `SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS b FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE jl.party_type = 'CUSTOMER' AND jl.party_id = ? AND je.status IN ('POSTED', 'REVERSED')`,
          c.id
        )?.b ?? 0;
        agingRows.push({
          id: c.id,
          code: c.code,
          name: c.name,
          region_id: c.region_id,
          region_name: c.region_name ?? '—',
          rep_id: c.rep_id,
          rep_name: c.rep_name ?? '—',
          d0_30,
          d31_60,
          d61_90,
          d90_plus,
          balance_minor: totalBal,
        });
      }

      const overdueInvs = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT si.id, si.doc_no, si.invoice_date, si.due_date, si.customer_id, c.name AS customer_name,
                sr.id AS rep_id, COALESCE(sr.name, '—') AS rep_name,
                si.total_minor, si.paid_minor, si.remaining_minor
         FROM sales_invoices si JOIN customers c ON c.id = si.customer_id LEFT JOIN sales_reps sr ON sr.id = si.sales_rep_id
         WHERE si.status = 'POSTED' AND si.remaining_minor > 0 AND si.due_date < ?
         ORDER BY si.due_date ASC`,
        today
      ).map((r) => ({ ...r, days_overdue: Math.max(1, daysBetween(String(r.due_date), today)) }));

      const tots = sumBy(agingRows, ['d0_30', 'd31_60', 'd61_90', 'd90_plus', 'balance_minor']);
      return {
        code,
        title: 'تقرير أرصدة وأعمار ديون العملاء والفواتير المتأخرة',
        period,
        cards: [
          { label: 'إجمالي مديونية العملاء', value: tots.balance_minor, type: 'money', tone: 'warn' },
          { label: '0 - 30 يوم', value: tots.d0_30, type: 'money', tone: 'info' },
          { label: '31 - 90 يوم', value: tots.d31_60 + tots.d61_90, type: 'money', tone: 'warn' },
          { label: '+90 يوم', value: tots.d90_plus, type: 'money', tone: tots.d90_plus > 0 ? 'bad' : 'good' },
        ],
        sections: [
          {
            key: 'aging_table',
            title: 'جدول أعمار الديون والأرصدة لكل عميل',
            columns: [
              { key: 'code', label: 'الكود' },
              { key: 'name', label: 'العميل', link: { kind: 'customer', idKey: 'id' } },
              { key: 'region_name', label: 'المنطقة', link: { kind: 'region', idKey: 'region_id' } },
              { key: 'rep_name', label: 'المندوب', link: { kind: 'rep', idKey: 'rep_id' } },
              { key: 'd0_30', label: '0-30 يوم', type: 'money' },
              { key: 'd31_60', label: '31-60 يوم', type: 'money' },
              { key: 'd61_90', label: '61-90 يوم', type: 'money' },
              { key: 'd90_plus', label: '+90 يوم', type: 'money' },
              { key: 'balance_minor', label: 'الرصيد الكلي', type: 'money' },
            ],
            rows: agingRows,
            totals: tots,
          },
          {
            key: 'overdue_invs',
            title: 'الفواتير المتأخرة عن ميعاد الاستحقاق (اضغط على الفاتورة لفتحها)',
            columns: [
              { key: 'doc_no', label: 'رقم الفاتورة', link: { kind: 'doc', idKey: 'id', docType: 'SALES_INVOICE' } },
              { key: 'customer_name', label: 'العميل', link: { kind: 'customer', idKey: 'customer_id' } },
              { key: 'rep_name', label: 'المندوب', link: { kind: 'rep', idKey: 'rep_id' } },
              { key: 'invoice_date', label: 'تاريخ الفاتورة', type: 'date' },
              { key: 'due_date', label: 'تاريخ الاستحقاق', type: 'date' },
              { key: 'days_overdue', label: 'أيام التأخير', type: 'int' },
              { key: 'total_minor', label: 'إجمالي الفاتورة', type: 'money' },
              { key: 'remaining_minor', label: 'المتبقي المستحق', type: 'money' },
            ],
            rows: overdueInvs,
            totals: sumBy(overdueInvs, ['total_minor', 'remaining_minor']),
          },
        ],
        generatedAt,
      };
    }

    // 8. SUPPLIER 360
    if (code === 'supplier_360') {
      const requestedId = q.supplierId ? Number(q.supplierId) : null;
      const sup = requestedId
        ? queryOne<Record<string, unknown>>(req.db, `SELECT * FROM suppliers WHERE id = ?`, requestedId)
        : queryOne<Record<string, unknown>>(req.db, `SELECT * FROM suppliers WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
      if (!sup) return reply.code(404).send({ error: 'المورد غير موجود' });
      const sid = Number(sup.id);

      const ledger = getPartySubledgerStatement(req.db, 'SUPPLIER', sid, fromDate, toDate);
      const invoices = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT pi.id, pi.doc_no, COALESCE(pi.supplier_invoice_no, '—') AS supplier_invoice_no,
                pi.invoice_date, pi.due_date, w.id AS warehouse_id, w.name AS warehouse_name,
                pi.total_minor, pi.paid_minor, pi.remaining_minor, pi.status
         FROM purchase_invoices pi JOIN warehouses w ON w.id = pi.warehouse_id
         WHERE pi.supplier_id = ? ORDER BY pi.invoice_date DESC, pi.id DESC`,
        sid
      );
      const payments = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT pv.id, pv.doc_no, pv.payment_date, t.id AS treasury_id, t.name AS treasury_name, pv.amount_minor, pv.payment_method, pv.description
         FROM payment_vouchers pv JOIN treasuries t ON t.id = pv.treasury_id
         WHERE pv.payee_type = 'SUPPLIER' AND pv.payee_id = ? ORDER BY pv.payment_date DESC`,
        sid
      );
      const returns = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT pr.id, pr.doc_no, pr.return_date, pr.total_minor, pr.reason, pr.status
         FROM purchase_returns pr WHERE pr.supplier_id = ? ORDER BY pr.return_date DESC`,
        sid
      );

      return {
        code,
        title: `كشف حساب وتعاملات المورد: ${String(sup.name)} (${String(sup.code)})`,
        subtitle: `الهاتف: ${String(sup.phone ?? '—')} | العنوان: ${String(sup.address ?? '—')}`,
        period,
        cards: [
          { label: 'رصيد أول المدة', value: ledger.openingBalanceMinor, type: 'money', tone: 'info' },
          { label: 'إجمالي المشتريات (دائن)', value: ledger.totalCreditMinor, type: 'money', tone: 'info' },
          { label: 'إجمالي المسدد والمرتجع (مدين)', value: ledger.totalDebitMinor, type: 'money', tone: 'good' },
          { label: 'الرصيد التراكمي المستحق للمورد', value: ledger.closingBalanceMinor, type: 'money', tone: ledger.closingBalanceMinor > 0 ? 'warn' : 'good' },
        ],
        sections: [
          {
            key: 'sup_invoices',
            title: 'فواتير المشتريات من المورد (اضغط على رقم الفاتورة لعرضها وطباعتها)',
            columns: [
              { key: 'doc_no', label: 'رقم المستند', link: { kind: 'doc', idKey: 'id', docType: 'PURCHASE_INVOICE' } },
              { key: 'supplier_invoice_no', label: 'فاتورة المورد' },
              { key: 'invoice_date', label: 'التاريخ', type: 'date' },
              { key: 'due_date', label: 'الاستحقاق', type: 'date' },
              { key: 'warehouse_name', label: 'المخزن المستلم', link: { kind: 'warehouse', idKey: 'warehouse_id' } },
              { key: 'total_minor', label: 'الإجمالي', type: 'money' },
              { key: 'paid_minor', label: 'المسدد', type: 'money' },
              { key: 'remaining_minor', label: 'المتبقي', type: 'money' },
              { key: 'status', label: 'الحالة', type: 'status' },
            ],
            rows: invoices,
            totals: sumBy(invoices, ['total_minor', 'paid_minor', 'remaining_minor']),
          },
          {
            key: 'sup_ledger',
            title: 'كشف الحساب التراكمي للمورد',
            columns: [
              { key: 'postingDate', label: 'التاريخ', type: 'date' },
              { key: 'entryNo', label: 'رقم القيد', link: { kind: 'doc', idKey: 'journalEntryId', docType: 'JOURNAL_ENTRY' } },
              { key: 'description', label: 'البيان', link: { kind: 'doc', idKey: 'sourceDocId', docTypeKey: 'sourceDocType' } },
              { key: 'debitMinor', label: 'مدين (سداد/مرتجع)', type: 'money' },
              { key: 'creditMinor', label: 'دائن (مشتريات)', type: 'money' },
              { key: 'runningBalanceMinor', label: 'الرصيد التراكمي', type: 'money' },
            ],
            rows: ledger.rows as unknown as Array<Record<string, unknown>>,
            totals: { debitMinor: ledger.totalDebitMinor, creditMinor: ledger.totalCreditMinor },
          },
          {
            key: 'sup_payments',
            title: 'سندات الصرف المسددة للمورد',
            columns: [
              { key: 'doc_no', label: 'رقم السند', link: { kind: 'doc', idKey: 'id', docType: 'PAYMENT_VOUCHER' } },
              { key: 'payment_date', label: 'التاريخ', type: 'date' },
              { key: 'treasury_name', label: 'الخزينة / البنك', link: { kind: 'treasury', idKey: 'treasury_id' } },
              { key: 'amount_minor', label: 'المبلغ', type: 'money' },
              { key: 'payment_method', label: 'الوسيلة' },
              { key: 'description', label: 'البيان' },
            ],
            rows: payments,
            totals: sumBy(payments, ['amount_minor']),
          },
          {
            key: 'sup_returns',
            title: 'مردودات المشتريات للمورد',
            columns: [
              { key: 'doc_no', label: 'رقم المردود', link: { kind: 'doc', idKey: 'id', docType: 'PURCHASE_RETURN' } },
              { key: 'return_date', label: 'التاريخ', type: 'date' },
              { key: 'total_minor', label: 'القيمة', type: 'money' },
              { key: 'reason', label: 'السبب' },
              { key: 'status', label: 'الحالة', type: 'status' },
            ],
            rows: returns,
            totals: sumBy(returns, ['total_minor']),
          },
        ],
        generatedAt,
      };
    }

    // 9. SUPPLIERS BALANCES
    if (code === 'suppliers_balances') {
      const rows = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT s.id, s.code, s.name, COALESCE(s.phone, '—') AS phone, s.credit_period_days,
                (SELECT COUNT(*) FROM purchase_invoices pi WHERE pi.supplier_id = s.id AND pi.status = 'POSTED') AS invoices_count,
                COALESCE((SELECT SUM(pi.total_minor) FROM purchase_invoices pi WHERE pi.supplier_id = s.id AND pi.status = 'POSTED'), 0) AS purchases_minor,
                COALESCE((SELECT SUM(pr.total_minor) FROM purchase_returns pr WHERE pr.supplier_id = s.id AND pr.status = 'POSTED'), 0) AS returns_minor,
                COALESCE((SELECT SUM(pv.amount_minor) FROM payment_vouchers pv WHERE pv.payee_type = 'SUPPLIER' AND pv.payee_id = s.id AND pv.status = 'POSTED'), 0) AS paid_minor,
                COALESCE((SELECT SUM(jl.credit_minor - jl.debit_minor) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE jl.party_type = 'SUPPLIER' AND jl.party_id = s.id AND je.status IN ('POSTED', 'REVERSED')), 0) AS balance_minor
         FROM suppliers s WHERE s.is_active = 1 ORDER BY balance_minor DESC`
      );
      const tots = sumBy(rows, ['purchases_minor', 'returns_minor', 'paid_minor', 'balance_minor']);
      return {
        code,
        title: 'تقرير أرصدة ومستحقات الموردين الشامل',
        period,
        cards: [
          { label: 'إجمالي المشتريات', value: tots.purchases_minor, type: 'money', tone: 'info' },
          { label: 'إجمالي المسدد للموردين', value: tots.paid_minor, type: 'money', tone: 'good' },
          { label: 'إجمالي المرتجعات', value: tots.returns_minor, type: 'money', tone: 'info' },
          { label: 'صافي المستحق للموردين', value: tots.balance_minor, type: 'money', tone: tots.balance_minor > 0 ? 'bad' : 'good' },
        ],
        sections: [
          {
            key: 'suppliers_all',
            title: 'قائمة الموردين وأرصدتهم (اضغط على المورد لكشف فواتيره التفصيلي)',
            columns: [
              { key: 'code', label: 'الكود' },
              { key: 'name', label: 'اسم المورد', link: { kind: 'supplier', idKey: 'id' } },
              { key: 'phone', label: 'الهاتف' },
              { key: 'credit_period_days', label: 'مهلة السداد (يوم)', type: 'int' },
              { key: 'invoices_count', label: 'الفواتير', type: 'int' },
              { key: 'purchases_minor', label: 'المشتريات', type: 'money' },
              { key: 'returns_minor', label: 'المردودات', type: 'money' },
              { key: 'paid_minor', label: 'المسدد', type: 'money' },
              { key: 'balance_minor', label: 'الرصيد المستحق', type: 'money' },
            ],
            rows,
            totals: tots,
          },
        ],
        generatedAt,
      };
    }

    // 10. SALES DETAILED & PROFITABILITY
    if (code === 'sales_detailed') {
      const invs = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT si.id, si.doc_no, si.invoice_date, si.due_date, si.customer_id, c.name AS customer_name,
                sr.id AS rep_id, COALESCE(sr.name, 'مباشر') AS rep_name,
                si.taxable_base_minor, si.tax_minor, si.total_minor, si.cogs_minor,
                (si.taxable_base_minor - si.cogs_minor) AS gross_profit_minor,
                si.paid_minor, si.remaining_minor, si.status
         FROM sales_invoices si
         JOIN customers c ON c.id = si.customer_id
         LEFT JOIN sales_reps sr ON sr.id = si.sales_rep_id
         WHERE si.invoice_date BETWEEN ? AND ?
         ORDER BY si.invoice_date DESC, si.id DESC`,
        fromDate, toDate
      );
      const itemSales = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT i.id, i.code, i.name, SUM(sil.qty_base_scaled) AS qty_scaled,
                SUM(sil.line_total_minor) AS sales_minor, SUM(sil.line_cogs_minor) AS cogs_minor,
                SUM(sil.line_total_minor - sil.tax_minor - sil.line_cogs_minor) AS profit_minor
         FROM sales_invoice_lines sil
         JOIN sales_invoices si ON si.id = sil.sales_invoice_id
         JOIN items i ON i.id = sil.item_id
         WHERE si.status = 'POSTED' AND si.invoice_date BETWEEN ? AND ?
         GROUP BY i.id ORDER BY sales_minor DESC`,
        fromDate, toDate
      );
      const rets = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT sr.id, sr.doc_no, sr.return_date, sr.customer_id, c.name AS customer_name,
                sr.sales_invoice_id, si.doc_no AS invoice_doc_no, sr.total_minor, sr.reason
         FROM sales_returns sr JOIN customers c ON c.id = sr.customer_id JOIN sales_invoices si ON si.id = sr.sales_invoice_id
         WHERE sr.return_date BETWEEN ? AND ? ORDER BY sr.return_date DESC`,
        fromDate, toDate
      );

      const postedInvs = invs.filter((i) => i.status === 'POSTED');
      const tots = sumBy(postedInvs, ['total_minor', 'cogs_minor', 'gross_profit_minor', 'paid_minor', 'remaining_minor']);
      return {
        code,
        title: 'تقرير المبيعات التفصيلي وربحية الفواتير والأصناف',
        period,
        cards: [
          { label: 'إجمالي فواتير المبيعات المرحلة', value: tots.total_minor, type: 'money', tone: 'info' },
          { label: 'المحصل على الفواتير', value: tots.paid_minor, type: 'money', tone: 'good' },
          { label: 'المتبقي آجل', value: tots.remaining_minor, type: 'money', tone: 'warn' },
          ...(allowProfit ? [{ label: 'مجمل ربح الفواتير', value: tots.gross_profit_minor, type: 'money' as const, tone: 'good' as const }] : []),
        ],
        sections: [
          {
            key: 'sales_invs',
            title: 'سجل فواتير المبيعات التفصيلي',
            columns: [
              { key: 'doc_no', label: 'رقم الفاتورة', link: { kind: 'doc', idKey: 'id', docType: 'SALES_INVOICE' } },
              { key: 'invoice_date', label: 'التاريخ', type: 'date' },
              { key: 'customer_name', label: 'العميل', link: { kind: 'customer', idKey: 'customer_id' } },
              { key: 'rep_name', label: 'المندوب', link: { kind: 'rep', idKey: 'rep_id' } },
              { key: 'total_minor', label: 'الإجمالي', type: 'money' },
              ...(allowCost ? [{ key: 'cogs_minor', label: 'التكلفة', type: 'money' as const }] : []),
              ...(allowProfit ? [{ key: 'gross_profit_minor', label: 'مجمل الربح', type: 'money' as const }] : []),
              { key: 'paid_minor', label: 'المدفوع', type: 'money' },
              { key: 'remaining_minor', label: 'المتبقي', type: 'money' },
              { key: 'status', label: 'الحالة', type: 'status' },
            ],
            rows: invs,
            totals: tots,
          },
          {
            key: 'sales_by_item',
            title: 'مبيعات وربحية الأصناف والكتب',
            columns: [
              { key: 'code', label: 'كود الصنف' },
              { key: 'name', label: 'الصنف / الكتاب', link: { kind: 'item', idKey: 'id' } },
              { key: 'qty_scaled', label: 'الكمية المباعة', type: 'qty' },
              { key: 'sales_minor', label: 'قيمة المبيعات', type: 'money' },
              ...(allowCost ? [{ key: 'cogs_minor', label: 'التكلفة', type: 'money' as const }] : []),
              ...(allowProfit ? [{ key: 'profit_minor', label: 'الربح', type: 'money' as const }] : []),
            ],
            rows: itemSales,
            totals: sumBy(itemSales, ['sales_minor', 'cogs_minor', 'profit_minor']),
          },
          {
            key: 'sales_rets',
            title: 'سجل مرتجعات المبيعات',
            columns: [
              { key: 'doc_no', label: 'رقم المرتجع', link: { kind: 'doc', idKey: 'id', docType: 'SALES_RETURN' } },
              { key: 'return_date', label: 'التاريخ', type: 'date' },
              { key: 'customer_name', label: 'العميل', link: { kind: 'customer', idKey: 'customer_id' } },
              { key: 'invoice_doc_no', label: 'الفاتورة الأصلية', link: { kind: 'doc', idKey: 'sales_invoice_id', docType: 'SALES_INVOICE' } },
              { key: 'total_minor', label: 'قيمة المرتجع', type: 'money' },
              { key: 'reason', label: 'السبب' },
            ],
            rows: rets,
            totals: sumBy(rets, ['total_minor']),
          },
        ],
        generatedAt,
      };
    }

    // 11. PURCHASES DETAILED
    if (code === 'purchases_detailed') {
      const invs = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT pi.id, pi.doc_no, COALESCE(pi.supplier_invoice_no, '—') AS supplier_invoice_no,
                pi.invoice_date, pi.due_date, pi.supplier_id, s.name AS supplier_name,
                pi.warehouse_id, w.name AS warehouse_name,
                pi.taxable_base_minor, pi.tax_minor, pi.total_minor, pi.paid_minor, pi.remaining_minor, pi.status
         FROM purchase_invoices pi JOIN suppliers s ON s.id = pi.supplier_id JOIN warehouses w ON w.id = pi.warehouse_id
         WHERE pi.invoice_date BETWEEN ? AND ? ORDER BY pi.invoice_date DESC, pi.id DESC`,
        fromDate, toDate
      );
      const itemsBought = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT i.id, i.code, i.name, SUM(pil.qty_base_scaled) AS qty_scaled, SUM(pil.line_total_minor) AS total_minor,
                COUNT(DISTINCT pi.supplier_id) AS suppliers_count
         FROM purchase_invoice_lines pil JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id JOIN items i ON i.id = pil.item_id
         WHERE pi.status = 'POSTED' AND pi.invoice_date BETWEEN ? AND ?
         GROUP BY i.id ORDER BY total_minor DESC`,
        fromDate, toDate
      );
      const rets = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT pr.id, pr.doc_no, pr.return_date, pr.supplier_id, s.name AS supplier_name, pr.total_minor, pr.reason
         FROM purchase_returns pr JOIN suppliers s ON s.id = pr.supplier_id
         WHERE pr.return_date BETWEEN ? AND ? ORDER BY pr.return_date DESC`,
        fromDate, toDate
      );
      const tots = sumBy(invs.filter((x) => x.status === 'POSTED'), ['total_minor', 'paid_minor', 'remaining_minor']);
      return {
        code,
        title: 'تقرير المشتريات وتوريدات الخامات والمردودات',
        period,
        cards: [
          { label: 'إجمالي المشتريات المرحلة', value: tots.total_minor, type: 'money', tone: 'info' },
          { label: 'المسدد على الفواتير', value: tots.paid_minor, type: 'money', tone: 'good' },
          { label: 'المتبقي للموردين', value: tots.remaining_minor, type: 'money', tone: 'bad' },
        ],
        sections: [
          {
            key: 'purch_invs',
            title: 'سجل فواتير المشتريات',
            columns: [
              { key: 'doc_no', label: 'رقم المستند', link: { kind: 'doc', idKey: 'id', docType: 'PURCHASE_INVOICE' } },
              { key: 'supplier_invoice_no', label: 'فاتورة المورد' },
              { key: 'invoice_date', label: 'التاريخ', type: 'date' },
              { key: 'supplier_name', label: 'المورد', link: { kind: 'supplier', idKey: 'supplier_id' } },
              { key: 'warehouse_name', label: 'المخزن', link: { kind: 'warehouse', idKey: 'warehouse_id' } },
              { key: 'total_minor', label: 'الإجمالي', type: 'money' },
              { key: 'paid_minor', label: 'المسدد', type: 'money' },
              { key: 'remaining_minor', label: 'المتبقي', type: 'money' },
              { key: 'status', label: 'الحالة', type: 'status' },
            ],
            rows: invs,
            totals: tots,
          },
          {
            key: 'purch_items',
            title: 'تجميع الخامات والأصناف المشتراة (اضغط على الصنف لمقارنة أسعار الموردين)',
            columns: [
              { key: 'code', label: 'كود الصنف' },
              { key: 'name', label: 'الصنف', link: { kind: 'item', idKey: 'id' } },
              { key: 'qty_scaled', label: 'الكمية بالوحدة الأساسية', type: 'qty' },
              { key: 'suppliers_count', label: 'عدد الموردين', type: 'int' },
              { key: 'total_minor', label: 'إجمالي القيمة', type: 'money' },
            ],
            rows: itemsBought,
            totals: sumBy(itemsBought, ['total_minor']),
          },
          {
            key: 'purch_rets',
            title: 'مردودات المشتريات',
            columns: [
              { key: 'doc_no', label: 'رقم المردود', link: { kind: 'doc', idKey: 'id', docType: 'PURCHASE_RETURN' } },
              { key: 'return_date', label: 'التاريخ', type: 'date' },
              { key: 'supplier_name', label: 'المورد', link: { kind: 'supplier', idKey: 'supplier_id' } },
              { key: 'total_minor', label: 'القيمة', type: 'money' },
              { key: 'reason', label: 'السبب' },
            ],
            rows: rets,
            totals: sumBy(rets, ['total_minor']),
          },
        ],
        generatedAt,
      };
    }

    // 12. INVENTORY VALUATION & ALERTS
    if (code === 'inventory_valuation') {
      const whSummary = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT w.id, w.code, w.name, w.warehouse_type,
                COUNT(DISTINCT wb.item_id) AS items_count,
                COALESCE(SUM(wb.qty_on_hand_scaled), 0) AS qty_scaled,
                COALESCE(SUM(wb.total_value_minor), 0) AS total_value_minor
         FROM warehouses w LEFT JOIN warehouse_balances wb ON wb.warehouse_id = w.id
         WHERE w.is_active = 1 GROUP BY w.id ORDER BY w.id ASC`
      );
      const balances = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT wb.id, w.id AS warehouse_id, w.name AS warehouse_name,
                i.id AS item_id, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name,
                wb.qty_on_hand_scaled, wb.qty_reserved_scaled,
                (wb.qty_on_hand_scaled - wb.qty_reserved_scaled) AS available_scaled,
                wb.avg_cost_minor, wb.total_value_minor
         FROM warehouse_balances wb
         JOIN warehouses w ON w.id = wb.warehouse_id
         JOIN items i ON i.id = wb.item_id
         JOIN units_of_measure u ON u.id = i.base_uom_id
         ORDER BY w.id ASC, i.name ASC`
      );
      const lowStock = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT i.id AS item_id, i.code, i.name, u.name_ar AS uom_name,
                COALESCE(SUM(wb.qty_on_hand_scaled), 0) AS qty_on_hand_scaled,
                i.min_stock_scaled, i.reorder_point_scaled
         FROM items i JOIN units_of_measure u ON u.id = i.base_uom_id LEFT JOIN warehouse_balances wb ON wb.item_id = i.id
         WHERE i.is_active = 1 AND (i.min_stock_scaled > 0 OR i.reorder_point_scaled > 0)
         GROUP BY i.id HAVING qty_on_hand_scaled <= MAX(i.min_stock_scaled, i.reorder_point_scaled)`
      );
      const totalVal = whSummary.reduce((s, r) => s + Number(r.total_value_minor || 0), 0);
      return {
        code,
        title: 'تقرير أرصدة وتقييم المخازن والأصناف والنواقص',
        period,
        cards: [
          { label: 'عدد المخازن النشطة', value: whSummary.length, type: 'int', tone: 'info' },
          ...(allowCost ? [{ label: 'إجمالي قيمة المخزون الفعلي', value: totalVal, type: 'money' as const, tone: 'good' as const }] : []),
          { label: 'أصناف وصلت لحد الطلب', value: lowStock.length, type: 'int', tone: lowStock.length > 0 ? 'bad' : 'good' },
        ],
        sections: [
          {
            key: 'wh_summary',
            title: 'ملخص المخازن (اضغط على المخزن لعرض حركاته)',
            columns: [
              { key: 'code', label: 'الكود' },
              { key: 'name', label: 'المخزن', link: { kind: 'warehouse', idKey: 'id' } },
              { key: 'warehouse_type', label: 'النوع' },
              { key: 'items_count', label: 'عدد الأصناف', type: 'int' },
              ...(allowCost ? [{ key: 'total_value_minor', label: 'القيمة الإجمالية', type: 'money' as const }] : []),
            ],
            rows: whSummary,
            totals: allowCost ? sumBy(whSummary, ['total_value_minor']) : undefined,
          },
          {
            key: 'wh_balances',
            title: 'تفاصيل أرصدة الأصناف بكل مخزن (اضغط على الصنف لكارت الصنف ومقارنة الأسعار)',
            columns: [
              { key: 'warehouse_name', label: 'المخزن', link: { kind: 'warehouse', idKey: 'warehouse_id' } },
              { key: 'item_code', label: 'كود الصنف' },
              { key: 'item_name', label: 'الصنف', link: { kind: 'item', idKey: 'item_id' } },
              { key: 'uom_name', label: 'الوحدة' },
              { key: 'qty_on_hand_scaled', label: 'الرصيد الفعلي', type: 'qty' },
              { key: 'qty_reserved_scaled', label: 'المحجوز', type: 'qty' },
              { key: 'available_scaled', label: 'المتاح', type: 'qty' },
              ...(allowCost
                ? [
                    { key: 'avg_cost_minor', label: 'متوسط التكلفة', type: 'money' as const },
                    { key: 'total_value_minor', label: 'إجمالي القيمة', type: 'money' as const },
                  ]
                : []),
            ],
            rows: balances,
            totals: allowCost ? sumBy(balances, ['total_value_minor']) : undefined,
          },
          {
            key: 'low_stock',
            title: 'تنبيهات النواقص وحد إعادة الطلب',
            columns: [
              { key: 'code', label: 'الكود' },
              { key: 'name', label: 'الصنف', link: { kind: 'item', idKey: 'item_id' } },
              { key: 'uom_name', label: 'الوحدة' },
              { key: 'qty_on_hand_scaled', label: 'الرصيد الحالي', type: 'qty' },
              { key: 'min_stock_scaled', label: 'الحد الأدنى', type: 'qty' },
              { key: 'reorder_point_scaled', label: 'نقطة إعادة الطلب', type: 'qty' },
            ],
            rows: lowStock,
          },
        ],
        generatedAt,
      };
    }

    // 13. SINGLE WAREHOUSE STOCK & MOVEMENTS
    if (code === 'warehouse_stock') {
      const requestedId = q.warehouseId ? Number(q.warehouseId) : null;
      const wh = requestedId
        ? queryOne<Record<string, unknown>>(req.db, `SELECT * FROM warehouses WHERE id = ?`, requestedId)
        : queryOne<Record<string, unknown>>(req.db, `SELECT * FROM warehouses WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
      if (!wh) return reply.code(404).send({ error: 'المخزن غير موجود' });
      const wid = Number(wh.id);

      const balances = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT i.id AS item_id, i.code, i.name, u.name_ar AS uom_name,
                wb.qty_on_hand_scaled, wb.avg_cost_minor, wb.total_value_minor
         FROM warehouse_balances wb JOIN items i ON i.id = wb.item_id JOIN units_of_measure u ON u.id = i.base_uom_id
         WHERE wb.warehouse_id = ? ORDER BY i.name ASC`,
        wid
      );
      const movs = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT st.id AS stock_tx_id, st.doc_no, st.doc_date, st.doc_type,
                i.id AS item_id, i.name AS item_name, u.name_ar AS uom_name,
                sle.movement_dir, sle.qty_uom_scaled, sle.total_cost_minor, COALESCE(st.notes, '—') AS notes
         FROM stock_ledger_entries sle
         JOIN stock_transactions st ON st.id = sle.stock_transaction_id
         JOIN items i ON i.id = sle.item_id
         JOIN units_of_measure u ON u.id = sle.uom_id
         WHERE sle.warehouse_id = ? AND st.doc_date BETWEEN ? AND ?
         ORDER BY st.doc_date DESC, sle.id DESC`,
        wid, fromDate, toDate
      );
      const totalVal = balances.reduce((s, r) => s + Number(r.total_value_minor || 0), 0);
      return {
        code,
        title: `كشف أرصدة وحركات المخزن: ${String(wh.name)} (${String(wh.code)})`,
        period,
        cards: [
          { label: 'عدد الأصناف بالمخزن', value: balances.length, type: 'int', tone: 'info' },
          ...(allowCost ? [{ label: 'إجمالي قيمة البضاعة بالمخزن', value: totalVal, type: 'money' as const, tone: 'good' as const }] : []),
          { label: 'حركات الفترة', value: movs.length, type: 'int', tone: 'info' },
        ],
        sections: [
          {
            key: 'wh_items',
            title: 'الأرصدة الحالية بالمخزن',
            columns: [
              { key: 'code', label: 'الكود' },
              { key: 'name', label: 'الصنف', link: { kind: 'item', idKey: 'item_id' } },
              { key: 'uom_name', label: 'الوحدة' },
              { key: 'qty_on_hand_scaled', label: 'الكمية المتاحة', type: 'qty' },
              ...(allowCost
                ? [
                    { key: 'avg_cost_minor', label: 'متوسط التكلفة', type: 'money' as const },
                    { key: 'total_value_minor', label: 'القيمة', type: 'money' as const },
                  ]
                : []),
            ],
            rows: balances,
            totals: allowCost ? sumBy(balances, ['total_value_minor']) : undefined,
          },
          {
            key: 'wh_movs',
            title: 'حركات الوارد والمنصرف بالمخزن (اضغط على الإذن لطباعته)',
            columns: [
              { key: 'doc_date', label: 'التاريخ', type: 'date' },
              { key: 'doc_no', label: 'رقم الإذن', link: { kind: 'doc', idKey: 'stock_tx_id', docType: 'STOCK_TRANSACTION' } },
              { key: 'doc_type', label: 'نوع الإذن' },
              { key: 'item_name', label: 'الصنف', link: { kind: 'item', idKey: 'item_id' } },
              { key: 'movement_dir', label: 'الاتجاه' },
              { key: 'qty_uom_scaled', label: 'الكمية', type: 'qty' },
              { key: 'uom_name', label: 'الوحدة' },
              ...(allowCost ? [{ key: 'total_cost_minor', label: 'التكلفة', type: 'money' as const }] : []),
              { key: 'notes', label: 'ملاحظات' },
            ],
            rows: movs,
          },
        ],
        generatedAt,
      };
    }

    // 14. ITEM TRACKING CARD & SUPPLIER PRICE COMPARISON
    if (code === 'item_card') {
      const requestedId = q.itemId ? Number(q.itemId) : null;
      const item = requestedId
        ? queryOne<Record<string, unknown>>(req.db, `SELECT i.*, u.name_ar AS uom_name FROM items i JOIN units_of_measure u ON u.id = i.base_uom_id WHERE i.id = ?`, requestedId)
        : queryOne<Record<string, unknown>>(req.db, `SELECT i.*, u.name_ar AS uom_name FROM items i JOIN units_of_measure u ON u.id = i.base_uom_id WHERE i.is_active = 1 ORDER BY i.id ASC LIMIT 1`);
      if (!item) return reply.code(404).send({ error: 'الصنف غير موجود' });
      const iid = Number(item.id);

      const supCompare = allowCost
        ? queryAll<Record<string, unknown>>(
            req.db,
            `SELECT s.id AS supplier_id, s.code AS supplier_code, s.name AS supplier_name,
                    COUNT(DISTINCT pi.id) AS invoices_count,
                    MIN(pil.unit_price_minor) AS min_price_minor,
                    MAX(pil.unit_price_minor) AS max_price_minor,
                    AVG(pil.unit_price_minor) AS avg_price_minor,
                    MAX(pi.invoice_date) AS last_purchase_date
             FROM purchase_invoice_lines pil
             JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
             JOIN suppliers s ON s.id = pi.supplier_id
             WHERE pil.item_id = ? AND pi.status = 'POSTED'
             GROUP BY s.id ORDER BY min_price_minor ASC`,
            iid
          )
        : [];

      const rawMovs = queryAll<{
        stock_tx_id: number;
        doc_no: string;
        doc_date: string;
        doc_type: string;
        warehouse_id: number;
        warehouse_name: string;
        uom_name: string;
        movement_dir: string;
        qty_uom_scaled: number;
        qty_base_scaled: number;
        unit_cost_minor: number;
        total_cost_minor: number;
      }>(
        req.db,
        `SELECT st.id AS stock_tx_id, st.doc_no, st.doc_date, st.doc_type,
                w.id AS warehouse_id, w.name AS warehouse_name, u.name_ar AS uom_name,
                sle.movement_dir, sle.qty_uom_scaled, sle.qty_base_scaled, sle.unit_cost_minor, sle.total_cost_minor
         FROM stock_ledger_entries sle
         JOIN stock_transactions st ON st.id = sle.stock_transaction_id
         JOIN warehouses w ON w.id = sle.warehouse_id
         JOIN units_of_measure u ON u.id = sle.uom_id
         WHERE sle.item_id = ?
         ORDER BY st.doc_date ASC, sle.id ASC`,
        iid
      );
      let runningQty = 0;
      const movRows: Array<Record<string, unknown>> = [];
      for (const m of rawMovs) {
        runningQty += m.movement_dir === 'IN' ? m.qty_base_scaled : -m.qty_base_scaled;
        if (m.doc_date >= fromDate && m.doc_date <= toDate) {
          movRows.push({ ...m, running_qty_scaled: runningQty });
        }
      }

      return {
        code,
        title: `كارت تتبع الصنف ومقارنة الأسعار: ${String(item.name)} (${String(item.code)})`,
        subtitle: `الوحدة الأساسية: ${String(item.uom_name)}`,
        period,
        cards: [
          { label: 'الرصيد الكلي الحالي', value: runningQty, type: 'qty', tone: 'info' },
          { label: 'سعر البيع الافتراضي', value: Number(item.default_selling_price_minor || 0), type: 'money', tone: 'good' },
          ...(allowCost ? [{ label: 'آخر تكلفة شراء للوحدة الأساسية', value: Number(item.last_purchase_price_minor || 0), type: 'money' as const, tone: 'info' as const }] : []),
          { label: 'عدد الموردين المورّدين للصنف', value: supCompare.length, type: 'int', tone: 'info' },
        ],
        sections: [
          ...(allowCost
            ? [
                {
                  key: 'item_sup_compare',
                  title: 'مقارنة أسعار شراء الصنف بين الموردين (الأقل سعرًا أولًا)',
                  columns: [
                    { key: 'supplier_code', label: 'كود المورد' },
                    { key: 'supplier_name', label: 'المورد', link: { kind: 'supplier' as const, idKey: 'supplier_id' } },
                    { key: 'invoices_count', label: 'عدد الفواتير', type: 'int' as const },
                    { key: 'min_price_minor', label: 'أقل سعر توريد', type: 'money' as const },
                    { key: 'avg_price_minor', label: 'متوسط السعر', type: 'money' as const },
                    { key: 'max_price_minor', label: 'أعلى سعر توريد', type: 'money' as const },
                    { key: 'last_purchase_date', label: 'آخر توريد', type: 'date' as const },
                  ],
                  rows: supCompare,
                },
              ]
            : []),
          {
            key: 'item_movements',
            title: 'سجل حركات الصنف بالرصيد الكمي التراكمي',
            columns: [
              { key: 'doc_date', label: 'التاريخ', type: 'date' },
              { key: 'doc_no', label: 'رقم الإذن', link: { kind: 'doc', idKey: 'stock_tx_id', docType: 'STOCK_TRANSACTION' } },
              { key: 'doc_type', label: 'النوع' },
              { key: 'warehouse_name', label: 'المخزن', link: { kind: 'warehouse', idKey: 'warehouse_id' } },
              { key: 'movement_dir', label: 'الاتجاه' },
              { key: 'qty_uom_scaled', label: 'كمية الحركة', type: 'qty' },
              { key: 'uom_name', label: 'وحدة الحركة' },
              { key: 'running_qty_scaled', label: 'الرصيد التراكمي (أساسي)', type: 'qty' },
              ...(allowCost ? [{ key: 'total_cost_minor', label: 'قيمة الحركة', type: 'money' as const }] : []),
            ],
            rows: movRows,
          },
        ],
        generatedAt,
      };
    }

    // 15. PRODUCTION ORDERS & COST VARIANCE
    if (code === 'production_orders_cost') {
      const rows = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT po.id, po.doc_no, po.start_date, po.target_delivery_date,
                po.item_id, i.name AS item_name,
                po.qty_ordered_scaled, po.qty_completed_scaled, po.qty_scrap_scaled,
                po.estimated_cost_minor, po.actual_total_cost_minor,
                (po.actual_total_cost_minor - po.estimated_cost_minor) AS variance_minor,
                po.status
         FROM production_orders po JOIN items i ON i.id = po.item_id
         WHERE po.start_date BETWEEN ? AND ? ORDER BY po.id DESC`,
        fromDate, toDate
      );
      const tots = sumBy(rows, ['estimated_cost_minor', 'actual_total_cost_minor', 'variance_minor']);
      return {
        code,
        title: 'تقرير أوامر التشغيل وتكاليف الإنتاج والهالك والانحرافات',
        period,
        cards: [
          { label: 'عدد أوامر التشغيل', value: rows.length, type: 'int', tone: 'info' },
          { label: 'إجمالي التكلفة التقديرية', value: tots.estimated_cost_minor, type: 'money', tone: 'info' },
          { label: 'إجمالي التكلفة الفعلية', value: tots.actual_total_cost_minor, type: 'money', tone: 'warn' },
          { label: 'صافي الانحراف', value: tots.variance_minor, type: 'money', tone: tots.variance_minor > 0 ? 'bad' : 'good' },
        ],
        sections: [
          {
            key: 'prod_orders',
            title: 'سجل أوامر التشغيل (اضغط على رقم الأمر لطباعته)',
            columns: [
              { key: 'doc_no', label: 'أمر التشغيل', link: { kind: 'doc', idKey: 'id', docType: 'PRODUCTION_ORDER' } },
              { key: 'start_date', label: 'تاريخ البدء', type: 'date' },
              { key: 'target_delivery_date', label: 'موعد التسليم', type: 'date' },
              { key: 'item_name', label: 'الكتاب / المنتج', link: { kind: 'item', idKey: 'item_id' } },
              { key: 'qty_ordered_scaled', label: 'المطلوب', type: 'qty' },
              { key: 'qty_completed_scaled', label: 'المنتج السليم', type: 'qty' },
              { key: 'qty_scrap_scaled', label: 'الهالك', type: 'qty' },
              { key: 'estimated_cost_minor', label: 'التقديرية', type: 'money' },
              { key: 'actual_total_cost_minor', label: 'الفعلية', type: 'money' },
              { key: 'variance_minor', label: 'الانحراف', type: 'money' },
              { key: 'status', label: 'الحالة', type: 'status' },
            ],
            rows,
            totals: tots,
          },
        ],
        generatedAt,
      };
    }

    // 16. TREASURIES & CASHFLOW
    if (code === 'treasuries_cashflow') {
      const trs = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT t.id, t.code, t.name, t.treasury_type, t.opening_balance_minor, t.current_balance_minor
         FROM treasuries t WHERE t.is_active = 1 ORDER BY t.id ASC`
      );
      const inflows = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT 'RECEIPT_VOUCHER' AS doc_type, rv.id AS doc_id, rv.doc_no, rv.receipt_date AS tx_date,
                'تحصيل مباشر من عميل' AS source_label, c.name AS party_name, t.id AS treasury_id, t.name AS treasury_name, rv.amount_minor
         FROM receipt_vouchers rv JOIN customers c ON c.id = rv.customer_id JOIN treasuries t ON t.id = rv.treasury_id
         WHERE rv.status = 'POSTED' AND rv.custody_status = 'DIRECT_DEPOSITED' AND rv.receipt_date BETWEEN ? AND ?
         UNION ALL
         SELECT 'CUSTODY_HANDOVER', h.id, h.doc_no, h.handover_date,
                'توريد عهدة مندوب', sr.name, t.id, t.name, h.amount_verified_minor
         FROM rep_custody_handovers h JOIN sales_reps sr ON sr.id = h.sales_rep_id JOIN treasuries t ON t.id = h.treasury_id
         WHERE h.handover_date BETWEEN ? AND ?
         ORDER BY tx_date DESC`,
        fromDate, toDate, fromDate, toDate
      );
      const outflows = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT pv.id, pv.doc_no, pv.payment_date, pv.payee_type, COALESCE(s.name, a.name_ar, pv.description) AS payee_name,
                t.id AS treasury_id, t.name AS treasury_name, pv.amount_minor, pv.payment_method, pv.description
         FROM payment_vouchers pv
         JOIN treasuries t ON t.id = pv.treasury_id
         LEFT JOIN suppliers s ON pv.payee_type = 'SUPPLIER' AND s.id = pv.payee_id
         LEFT JOIN accounts a ON a.id = pv.expense_account_id
         WHERE pv.status = 'POSTED' AND pv.payment_date BETWEEN ? AND ?
         ORDER BY pv.payment_date DESC, pv.id DESC`,
        fromDate, toDate
      );
      const inSum = inflows.reduce((s, r) => s + Number(r.amount_minor || 0), 0);
      const outSum = outflows.reduce((s, r) => s + Number(r.amount_minor || 0), 0);
      const curSum = trs.reduce((s, r) => s + Number(r.current_balance_minor || 0), 0);
      return {
        code,
        title: 'تقرير الخزائن والبنوك وحركة التدفقات النقدية الشامل',
        period,
        cards: [
          { label: 'إجمالي أرصدة الخزائن والبنوك الآن', value: curSum, type: 'money', tone: 'good' },
          { label: 'إجمالي المقبوضات للفترة', value: inSum, type: 'money', tone: 'good' },
          { label: 'إجمالي المدفوعات للفترة', value: outSum, type: 'money', tone: 'bad' },
          { label: 'صافي التدفق النقدي للفترة', value: inSum - outSum, type: 'money', tone: inSum >= outSum ? 'good' : 'warn' },
        ],
        sections: [
          {
            key: 'tr_list',
            title: 'الخزائن والبنوك (اضغط على أي خزينة لعرض كشف حركتها بالرصيد التراكمي)',
            columns: [
              { key: 'code', label: 'الكود' },
              { key: 'name', label: 'الخزينة / البنك', link: { kind: 'treasury', idKey: 'id' } },
              { key: 'treasury_type', label: 'النوع' },
              { key: 'opening_balance_minor', label: 'الرصيد الافتتاحي', type: 'money' },
              { key: 'current_balance_minor', label: 'الرصيد الفعلي الحالي', type: 'money' },
            ],
            rows: trs,
            totals: sumBy(trs, ['opening_balance_minor', 'current_balance_minor']),
          },
          {
            key: 'tr_inflows',
            title: 'سجل المقبوضات والتوريدات للخزائن',
            columns: [
              { key: 'tx_date', label: 'التاريخ', type: 'date' },
              { key: 'doc_no', label: 'رقم السند', link: { kind: 'doc', idKey: 'doc_id', docTypeKey: 'doc_type' } },
              { key: 'source_label', label: 'نوع التوريد' },
              { key: 'party_name', label: 'الطرف' },
              { key: 'treasury_name', label: 'الخزينة', link: { kind: 'treasury', idKey: 'treasury_id' } },
              { key: 'amount_minor', label: 'المبلغ الوارد', type: 'money' },
            ],
            rows: inflows,
            totals: { amount_minor: inSum },
          },
          {
            key: 'tr_outflows',
            title: 'سجل المدفوعات وسندات الصرف من الخزائن',
            columns: [
              { key: 'payment_date', label: 'التاريخ', type: 'date' },
              { key: 'doc_no', label: 'رقم سند الصرف', link: { kind: 'doc', idKey: 'id', docType: 'PAYMENT_VOUCHER' } },
              { key: 'payee_type', label: 'التصنيف' },
              { key: 'payee_name', label: 'المستفيد / البند' },
              { key: 'treasury_name', label: 'الخزينة الدافعة', link: { kind: 'treasury', idKey: 'treasury_id' } },
              { key: 'amount_minor', label: 'المبلغ المنصرف', type: 'money' },
              { key: 'description', label: 'البيان' },
            ],
            rows: outflows,
            totals: { amount_minor: outSum },
          },
        ],
        generatedAt,
      };
    }

    // 17. SINGLE TREASURY RUNNING STATEMENT
    if (code === 'treasury_statement') {
      const requestedId = q.treasuryId ? Number(q.treasuryId) : null;
      const tr = requestedId
        ? queryOne<{ id: number; code: string; name: string; account_id: number }>(req.db, `SELECT id, code, name, account_id FROM treasuries WHERE id = ?`, requestedId)
        : queryOne<{ id: number; code: string; name: string; account_id: number }>(req.db, `SELECT id, code, name, account_id FROM treasuries WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
      if (!tr) return reply.code(404).send({ error: 'الخزينة غير موجودة' });

      const lines = queryAll<{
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
         FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id
         WHERE jl.account_id = ? AND je.status IN ('POSTED', 'REVERSED')
         ORDER BY je.posting_date ASC, je.id ASC, jl.id ASC`,
        tr.account_id
      );
      let opening = 0;
      let running = 0;
      const rows: Array<Record<string, unknown>> = [];
      for (const l of lines) {
        const delta = l.debit_minor - l.credit_minor;
        if (l.posting_date < fromDate) {
          opening += delta;
          running += delta;
          continue;
        }
        if (l.posting_date > toDate) continue;
        running += delta;
        rows.push({ ...l, running_balance_minor: running });
      }
      const tots = sumBy(rows, ['debit_minor', 'credit_minor']);
      return {
        code,
        title: `كشف تحركات الخزينة / البنك بالرصيد التراكمي: ${tr.name} (${tr.code})`,
        period,
        cards: [
          { label: 'رصيد أول المدة', value: opening, type: 'money', tone: 'info' },
          { label: 'إجمالي الوارد (+)', value: tots.debit_minor, type: 'money', tone: 'good' },
          { label: 'إجمالي المنصرف (-)', value: tots.credit_minor, type: 'money', tone: 'bad' },
          { label: 'الرصيد التراكمي الختامي', value: running, type: 'money', tone: 'good' },
        ],
        sections: [
          {
            key: 'tr_stmt_rows',
            title: 'الحركات مرتبة زمنيًا مع الرصيد التراكمي بعد كل حركة',
            columns: [
              { key: 'posting_date', label: 'التاريخ', type: 'date' },
              { key: 'entry_no', label: 'رقم القيد', link: { kind: 'doc', idKey: 'je_id', docType: 'JOURNAL_ENTRY' } },
              { key: 'description', label: 'البيان / المستند', link: { kind: 'doc', idKey: 'source_doc_id', docTypeKey: 'source_doc_type' } },
              { key: 'debit_minor', label: 'وارد (+)', type: 'money' },
              { key: 'credit_minor', label: 'منصرف (-)', type: 'money' },
              { key: 'running_balance_minor', label: 'الرصيد التراكمي', type: 'money' },
            ],
            rows,
            totals: tots,
          },
        ],
        generatedAt,
      };
    }

    // 18. EXPENSES ANALYSIS
    if (code === 'expenses_analysis') {
      const byAcc = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT a.id AS account_id, a.code, a.name_ar, COUNT(jl.id) AS tx_count,
                COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS amount_minor
         FROM accounts a
         JOIN journal_lines jl ON jl.account_id = a.id
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         WHERE a.account_type = 'EXPENSE' AND je.status IN ('POSTED', 'REVERSED') AND je.posting_date BETWEEN ? AND ?
         GROUP BY a.id HAVING amount_minor != 0 ORDER BY amount_minor DESC`,
        fromDate, toDate
      );
      const details = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT je.id AS je_id, je.posting_date, je.entry_no, a.id AS account_id, a.code AS account_code, a.name_ar AS account_name,
                COALESCE(cc.name, 'عام') AS cost_center_name, COALESCE(jl.description, je.description) AS description,
                (jl.debit_minor - jl.credit_minor) AS amount_minor
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN accounts a ON a.id = jl.account_id
         LEFT JOIN cost_centers cc ON cc.id = jl.cost_center_id
         WHERE a.account_type = 'EXPENSE' AND je.status IN ('POSTED', 'REVERSED') AND je.posting_date BETWEEN ? AND ?
         ORDER BY je.posting_date DESC, jl.id DESC`,
        fromDate, toDate
      );
      const tot = sumBy(byAcc, ['amount_minor']);
      return {
        code,
        title: 'تقرير المصروفات التشغيلية والإدارية والتمويلية التفصيلي',
        period,
        cards: [
          { label: 'إجمالي المصروفات خلال الفترة', value: tot.amount_minor, type: 'money', tone: 'bad' },
          { label: 'عدد بنود المصروفات النشطة', value: byAcc.length, type: 'int', tone: 'info' },
          { label: 'عدد قيود المصروفات', value: details.length, type: 'int', tone: 'info' },
        ],
        sections: [
          {
            key: 'exp_by_acc',
            title: 'المصروفات مجمعة حسب البند المحاسبي',
            columns: [
              { key: 'code', label: 'رقم الحساب' },
              { key: 'name_ar', label: 'بند المصروف', link: { kind: 'account', idKey: 'account_id' } },
              { key: 'tx_count', label: 'عدد الحركات', type: 'int' },
              { key: 'amount_minor', label: 'الإجمالي', type: 'money' },
            ],
            rows: byAcc,
            totals: tot,
          },
          {
            key: 'exp_lines',
            title: 'تفاصيل حركات وقيود المصروفات',
            columns: [
              { key: 'posting_date', label: 'التاريخ', type: 'date' },
              { key: 'entry_no', label: 'رقم القيد', link: { kind: 'doc', idKey: 'je_id', docType: 'JOURNAL_ENTRY' } },
              { key: 'account_name', label: 'حساب المصروف', link: { kind: 'account', idKey: 'account_id' } },
              { key: 'cost_center_name', label: 'مركز التكلفة' },
              { key: 'description', label: 'البيان' },
              { key: 'amount_minor', label: 'المبلغ', type: 'money' },
            ],
            rows: details,
            totals: sumBy(details, ['amount_minor']),
          },
        ],
        generatedAt,
      };
    }

    // 19. PROFIT & LOSS + TRIAL BALANCE
    if (code === 'profit_and_loss_detailed') {
      const inc = getIncomeStatement(req.db, { fromDate, toDate });
      const tb = getTrialBalance(req.db, { fromDate, toDate });
      const marginPct = inc.netRevenueMinor > 0 ? (inc.netProfitMinor / inc.netRevenueMinor) * 100 : 0;

      const plAccs = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT a.id AS account_id, a.code, a.name_ar, a.account_type,
                CASE WHEN a.normal_balance = 'CREDIT' THEN COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0)
                     ELSE COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) END AS net_minor
         FROM accounts a
         JOIN journal_lines jl ON jl.account_id = a.id
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         WHERE a.account_type IN ('REVENUE', 'COGS', 'PRODUCTION_COST', 'EXPENSE')
           AND je.status IN ('POSTED', 'REVERSED') AND je.posting_date BETWEEN ? AND ?
         GROUP BY a.id HAVING net_minor != 0 ORDER BY a.code ASC`,
        fromDate, toDate
      );

      return {
        code,
        title: 'تقرير الأرباح والخسائر وقائمة الدخل وميزان المراجعة',
        period,
        cards: [
          { label: 'صافي الإيرادات والمبيعات', value: inc.netRevenueMinor, type: 'money', tone: 'info' },
          { label: 'تكلفة المبيعات والإنتاج', value: inc.totalCogsMinor, type: 'money', tone: 'warn' },
          { label: 'مجمل الربح', value: inc.grossProfitMinor, type: 'money', tone: inc.grossProfitMinor >= 0 ? 'good' : 'bad' },
          { label: 'المصروفات التشغيلية', value: inc.totalExpensesMinor, type: 'money', tone: 'bad' },
          { label: 'صافي الربح النهائي', value: inc.netProfitMinor, type: 'money', tone: inc.netProfitMinor >= 0 ? 'good' : 'bad' },
          { label: 'هامش صافي الربح', value: marginPct, type: 'pct', tone: marginPct >= 0 ? 'good' : 'bad' },
          { label: 'حالة توازن ميزان المراجعة', value: tb.isBalanced ? 'متوازن 100%' : 'غير متوازن', type: 'text', tone: tb.isBalanced ? 'good' : 'bad' },
        ],
        sections: [
          {
            key: 'pl_accounts',
            title: 'تفاصيل حسابات قائمة الدخل (الإيرادات والتكاليف والمصروفات)',
            columns: [
              { key: 'code', label: 'رقم الحساب' },
              { key: 'name_ar', label: 'اسم الحساب', link: { kind: 'account', idKey: 'account_id' } },
              { key: 'account_type', label: 'التصنيف' },
              { key: 'net_minor', label: 'الصافي خلال الفترة', type: 'money' },
            ],
            rows: plAccs,
          },
          {
            key: 'tb_rows',
            title: 'ميزان المراجعة بالأرصدة والمجاميع',
            columns: [
              { key: 'code', label: 'الكود' },
              { key: 'nameAr', label: 'اسم الحساب', link: { kind: 'account', idKey: 'accountId' } },
              { key: 'accountType', label: 'النوع' },
              { key: 'debitTotalMinor', label: 'إجمالي المدين', type: 'money' },
              { key: 'creditTotalMinor', label: 'إجمالي الدائن', type: 'money' },
              { key: 'netDebitMinor', label: 'صافي رصيد مدين', type: 'money' },
              { key: 'netCreditMinor', label: 'صافي رصيد دائن', type: 'money' },
            ],
            rows: tb.rows as unknown as Array<Record<string, unknown>>,
            totals: {
              debitTotalMinor: tb.totalDebitMinor,
              creditTotalMinor: tb.totalCreditMinor,
              netDebitMinor: tb.totalNetDebitMinor,
              netCreditMinor: tb.totalNetCreditMinor,
            },
          },
        ],
        generatedAt,
      };
    }

    // 20. ACCOUNT LEDGER (PARENT OR CHILD SUBTREE)
    if (code === 'account_ledger') {
      const requestedId = q.accountId ? Number(q.accountId) : null;
      const acc = requestedId
        ? queryOne<{ id: number; code: string; name_ar: string; normal_balance: 'DEBIT' | 'CREDIT'; is_postable: number }>(
            req.db,
            `SELECT id, code, name_ar, normal_balance, is_postable FROM accounts WHERE id = ?`,
            requestedId
          )
        : queryOne<{ id: number; code: string; name_ar: string; normal_balance: 'DEBIT' | 'CREDIT'; is_postable: number }>(
            req.db,
            `SELECT id, code, name_ar, normal_balance, is_postable FROM accounts WHERE code = '110101' LIMIT 1`
          );
      if (!acc) return reply.code(404).send({ error: 'الحساب غير موجود' });

      const allAccs = queryAll<{ id: number; parent_id: number | null }>(req.db, `SELECT id, parent_id FROM accounts WHERE is_active = 1`);
      const ids = new Set<number>([acc.id]);
      let added = true;
      while (added) {
        added = false;
        for (const a of allAccs) {
          if (a.parent_id && ids.has(a.parent_id) && !ids.has(a.id)) {
            ids.add(a.id);
            added = true;
          }
        }
      }

      const lines = queryAll<{
        je_id: number;
        entry_no: string;
        posting_date: string;
        account_code: string;
        account_name: string;
        source_doc_type: string | null;
        source_doc_id: number | null;
        description: string;
        debit_minor: number;
        credit_minor: number;
      }>(
        req.db,
        `SELECT je.id AS je_id, je.entry_no, je.posting_date, a.code AS account_code, a.name_ar AS account_name,
                je.source_doc_type, je.source_doc_id, COALESCE(jl.description, je.description) AS description,
                jl.debit_minor, jl.credit_minor
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE jl.account_id IN (${Array.from(ids).join(',')}) AND je.status IN ('POSTED', 'REVERSED')
         ORDER BY je.posting_date ASC, je.id ASC, jl.id ASC`
      );
      let opening = 0;
      let running = 0;
      const rows: Array<Record<string, unknown>> = [];
      for (const l of lines) {
        const delta = acc.normal_balance === 'DEBIT' ? l.debit_minor - l.credit_minor : l.credit_minor - l.debit_minor;
        if (l.posting_date < fromDate) {
          opening += delta;
          running += delta;
          continue;
        }
        if (l.posting_date > toDate) continue;
        running += delta;
        rows.push({ ...l, running_balance_minor: running });
      }
      const tots = sumBy(rows, ['debit_minor', 'credit_minor']);
      return {
        code,
        title: `كشف حساب أستاذ: ${acc.code} — ${acc.name_ar}`,
        subtitle: ids.size > 1 ? `حساب أب تجميعي يشمل ${ids.size} حسابات فرعية تابعة` : 'حساب فرعي ترحيلي',
        period,
        cards: [
          { label: 'رصيد أول المدة', value: opening, type: 'money', tone: 'info' },
          { label: 'إجمالي المدين', value: tots.debit_minor, type: 'money', tone: 'info' },
          { label: 'إجمالي الدائن', value: tots.credit_minor, type: 'money', tone: 'info' },
          { label: 'الرصيد التراكمي الختامي', value: running, type: 'money', tone: 'good' },
        ],
        sections: [
          {
            key: 'acc_rows',
            title: 'قيود وحركات الحساب بالرصيد التراكمي',
            columns: [
              { key: 'posting_date', label: 'التاريخ', type: 'date' },
              { key: 'entry_no', label: 'رقم القيد', link: { kind: 'doc', idKey: 'je_id', docType: 'JOURNAL_ENTRY' } },
              { key: 'account_code', label: 'كود الحساب' },
              { key: 'account_name', label: 'الحساب' },
              { key: 'description', label: 'البيان', link: { kind: 'doc', idKey: 'source_doc_id', docTypeKey: 'source_doc_type' } },
              { key: 'debit_minor', label: 'مدين', type: 'money' },
              { key: 'credit_minor', label: 'دائن', type: 'money' },
              { key: 'running_balance_minor', label: 'الرصيد التراكمي', type: 'money' },
            ],
            rows,
            totals: tots,
          },
        ],
        generatedAt,
      };
    }

    if (code === 'expenses_detailed') {
      const detailRows = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT je.id AS je_id,
                je.entry_no,
                je.posting_date,
                a.id AS account_id,
                a.code AS account_code,
                a.name_ar AS account_name,
                CASE
                  WHEN a.code = '6108' THEN 'مرتبات وأجور'
                  WHEN a.code = '5205' THEN 'صيانة ماكينات'
                  WHEN a.code = '6101' THEN 'عمولات مناديب'
                  WHEN a.code = '6102' THEN 'نقل وشحن'
                  ELSE 'مصروف تشغيلي / إداري'
                END AS expense_category,
                COALESCE(pv.id, 0) AS pv_id,
                COALESCE(pv.doc_no, '—') AS pv_doc_no,
                COALESCE(t.name, 'قيد محاسبي') AS treasury_name,
                COALESCE(jl.description, je.description, '—') AS description,
                (jl.debit_minor - jl.credit_minor) AS amount_minor
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN accounts a ON a.id = jl.account_id
         LEFT JOIN payment_vouchers pv ON pv.journal_entry_id = je.id
         LEFT JOIN treasuries t ON t.id = pv.treasury_id
         WHERE (a.account_type = 'EXPENSE' OR a.code = '5205')
           AND je.status = 'POSTED'
           AND je.posting_date BETWEEN ? AND ?
           AND (jl.debit_minor - jl.credit_minor) != 0
         ORDER BY je.posting_date DESC, je.id DESC`,
        fromDate,
        toDate
      );

      const byAccount = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT a.id AS account_id,
                a.code AS account_code,
                a.name_ar AS account_name,
                COUNT(*) AS entries_count,
                COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS amount_minor
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE (a.account_type = 'EXPENSE' OR a.code = '5205')
           AND je.status = 'POSTED'
           AND je.posting_date BETWEEN ? AND ?
         GROUP BY a.id, a.code, a.name_ar
         HAVING SUM(jl.debit_minor - jl.credit_minor) != 0
         ORDER BY amount_minor DESC`,
        fromDate,
        toDate
      );

      const totalMinor = detailRows.reduce((s, r) => s + Number(r.amount_minor || 0), 0);
      const salariesMinor = detailRows
        .filter((r) => String(r.account_code) === '6108')
        .reduce((s, r) => s + Number(r.amount_minor || 0), 0);
      const maintMinor = detailRows
        .filter((r) => String(r.account_code) === '5205')
        .reduce((s, r) => s + Number(r.amount_minor || 0), 0);
      const commMinor = detailRows
        .filter((r) => String(r.account_code) === '6101')
        .reduce((s, r) => s + Number(r.amount_minor || 0), 0);
      const operatingOtherMinor = totalMinor - salariesMinor - maintMinor - commMinor;

      return {
        code,
        title: 'كشف المصروفات التفصيلي (تشغيل + صيانة + مرتبات)',
        subtitle: 'يجمع جميع المصروفات التشغيلية والإدارية والصيانات والمرتبات وعمولات المناديب المرتبطة بالخزائن والقيود اليومية',
        period,
        cards: [
          { label: 'إجمالي المصروفات الكلي', value: totalMinor, type: 'money', tone: 'bad' },
          { label: 'مصروفات تشغيلية وإدارية', value: operatingOtherMinor, type: 'money', tone: 'warn' },
          { label: 'مرتبات وأجور العاملين (6108)', value: salariesMinor, type: 'money', tone: 'info' },
          { label: 'صيانة ماكينات (5205)', value: maintMinor, type: 'money', tone: 'warn' },
          { label: 'عمولات المناديب (6101)', value: commMinor, type: 'money', tone: 'info' },
        ],
        sections: [
          {
            key: 'expenses_by_account',
            title: 'ملخص المصروفات حسب البند / الحساب (اضغط على البند لكشف حسابه الكامل)',
            columns: [
              { key: 'account_code', label: 'كود الحساب' },
              { key: 'account_name', label: 'بند المصروف', link: { kind: 'account', idKey: 'account_id' } },
              { key: 'entries_count', label: 'عدد الحركات', type: 'int' },
              { key: 'amount_minor', label: 'إجمالي المصروف', type: 'money' },
            ],
            rows: byAccount,
            totals: { amount_minor: totalMinor },
          },
          {
            key: 'expenses_detail_rows',
            title: 'السجل التفصيلي لكل مصروف بالتاريخ',
            columns: [
              { key: 'posting_date', label: 'التاريخ', type: 'date' },
              { key: 'expense_category', label: 'التصنيف' },
              { key: 'account_name', label: 'البند / الحساب', link: { kind: 'account', idKey: 'account_id' } },
              { key: 'pv_doc_no', label: 'سند الصرف', link: { kind: 'doc', idKey: 'pv_id', docType: 'PAYMENT_VOUCHER' } },
              { key: 'treasury_name', label: 'الخزينة / البنك' },
              { key: 'description', label: 'البيان' },
              { key: 'amount_minor', label: 'المبلغ', type: 'money' },
            ],
            rows: detailRows,
            totals: { amount_minor: totalMinor },
          },
        ],
        generatedAt,
      };
    }

    return reply.code(404).send({ error: `التقرير المطلوب (${code}) غير مسجل` });
  });
}
