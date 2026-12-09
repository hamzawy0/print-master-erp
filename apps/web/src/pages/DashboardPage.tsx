import React, { useEffect, useState } from 'react';
import { formatMoney, formatQty } from '@print-master/shared';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Banknote,
  BellRing,
  Factory,
  Package,
  Plus,
  Printer,
  RefreshCw,
  SlidersHorizontal,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useCustomization } from '../lib/customization.tsx';
import {
  HorizontalBars,
  InventoryDonut,
  type MonthlyFinancialPoint,
  SalesProfitExpenseChart,
} from '../components/Charts.tsx';
import { ReportRunnerModal, type ReportRef } from '../components/ReportRunnerModal.tsx';
import { Badge, Button, Card, DateRangePresets, Input, Modal, Select, StatCard } from '../components/ui.tsx';

interface DashboardData {
  period: { fromDate: string; toDate: string };
  financial: {
    grossSalesMinor: number;
    netSalesMinor: number;
    purchasesMinor: number | null;
    expensesMinor: number | null;
    netProfitMinor: number | null;
    cashSafesMinor: number | null;
    banksMinor: number | null;
    customerReceivablesMinor: number;
    supplierPayablesMinor: number | null;
    upcomingObligationsMinor: number | null;
    netCashFlowMinor: number | null;
  };
  monthlySeries?: MonthlyFinancialPoint[];
  expenseBreakdown?: Array<{ code: string; name_ar: string; amount_minor: number }>;
  production: {
    totalOrders: number;
    delayedOrders: number;
    dailyQtyScaled: number;
    monthlyQtyScaled: number;
    completedQtyScaled: number;
    scrapQtyScaled: number;
    scrapRatePct: number;
  };
  sales: {
    collectionsMinor: number;
    topCustomers: Array<{ id: number; name: string; code: string; total_sales_minor: number }>;
    topProducts: Array<{ id: number; name: string; total_sales_minor: number }>;
    salesByRegion: Array<{ region_id?: number | null; region_name: string; total_sales_minor: number }>;
    repPerformance: Array<{ id: number; name: string; monthly_target_minor: number; sales_minor: number; collected_minor: number }>;
  };
  inventory: {
    totalValueMinor: number | null;
    rawValueMinor: number | null;
    wipValueMinor: number | null;
    samplesValueMinor: number | null;
    finishedValueMinor: number | null;
    lowStockCount: number;
  };
}

interface OverdueAlertRow {
  id: number;
  doc_no: string;
  due_date: string;
  daysOverdue: number;
  remaining_minor: number;
  customer_name: string;
  customer_phone: string | null;
  sales_rep_name: string | null;
}

interface ProfitabilityPayload {
  groupBy: 'item' | 'customer' | 'rep' | 'region';
  period: { fromDate: string; toDate: string };
  totals: {
    totalRevenueMinor: number;
    totalCogsMinor: number | null;
    totalProfitMinor: number | null;
    avgMarginPct: number | null;
  };
  rows: Array<{
    id: number | null;
    code: string;
    name: string;
    invoice_count: number;
    qty_scaled: number;
    revenue_minor: number;
    cogs_minor: number | null;
    profit_minor: number | null;
    margin_pct: number | null;
  }>;
}

interface PeriodComparisonPayload {
  periodA: { fromDate: string; toDate: string; invoiceCount: number; salesMinor: number; collectionsMinor: number; expensesMinor: number | null; netProfitMinor: number | null };
  periodB: { fromDate: string; toDate: string; invoiceCount: number; salesMinor: number; collectionsMinor: number; expensesMinor: number | null; netProfitMinor: number | null };
  delta: {
    salesMinor: number;
    salesPct: number | null;
    collectionsMinor: number;
    collectionsPct: number | null;
    expensesMinor: number | null;
    expensesPct: number | null;
    netProfitMinor: number | null;
    netProfitPct: number | null;
  };
}

const QUICK_EXPENSE_PRESETS = [
  { label: 'كهرباء ومياه', keyword: 'عمومية', defaultDesc: 'سداد فاتورة كهرباء ومياه' },
  { label: 'إيجار المقر / المطبعة', keyword: 'عمومية', defaultDesc: 'سداد إيجار المقر' },
  { label: 'صيانة ماكينات', keyword: 'صيانة', defaultDesc: 'مصروف صيانة وقطع غيار' },
  { label: 'شحن ونقل وتوصيل', keyword: 'النقل', defaultDesc: 'مصروف شحن ونقل وتوصيل' },
  { label: 'تسويق ودعاية', keyword: 'التسويق', defaultDesc: 'مصروف تسويق ودعاية' },
  { label: 'ضيافة ونثريات', keyword: 'عمومية', defaultDesc: 'مصروفات ضيافة ونثريات يومية' },
];

export function DashboardPage({
  onNavigate,
  onToast,
}: {
  onNavigate: (tab: string) => void;
  onToast?: (msg: string, type?: 'ok' | 'err') => void;
}) {
  const { openDocPrint, openReportPrint, triggerAction } = useCustomization();
  const [activeReport, setActiveReport] = useState<ReportRef | null>(null);
  const [data, setData] = useState<DashboardData | null>(null);
  const [overdueAlerts, setOverdueAlerts] = useState<OverdueAlertRow[]>([]);
  const [fromDate, setFromDate] = useState(`${new Date().getFullYear()}-01-01`);
  const [toDate, setToDate] = useState(new Date().toISOString().slice(0, 10));
  const [showFinance, setShowFinance] = useState(true);
  const [showCharts, setShowCharts] = useState(true);
  const [showProd, setShowProd] = useState(true);
  const [showSales, setShowSales] = useState(true);
  const [showInv, setShowInv] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Profitability & Period Comparison state
  const [profitGroup, setProfitGroup] = useState<'item' | 'customer' | 'rep' | 'region'>('item');
  const [profitData, setProfitData] = useState<ProfitabilityPayload | null>(null);
  const [compMode, setCompMode] = useState<'month' | 'year'>('month');
  const [compData, setCompData] = useState<PeriodComparisonPayload | null>(null);

  // Quick Expense Modal state
  const [showQuickExp, setShowQuickExp] = useState(false);
  const [treasuries, setTreasuries] = useState<Array<{ id: number; name: string; current_balance_minor?: number }>>([]);
  const [expenseAccounts, setExpenseAccounts] = useState<Array<{ id: number; code: string; name_ar: string }>>([]);
  const [expForm, setExpForm] = useState({ treasuryId: '', expenseAccountId: '', amount: '', description: '' });
  const [savingExp, setSavingExp] = useState(false);

  const loadComparison = async (mode: 'month' | 'year' = compMode) => {
    const now = new Date();
    const yr = now.getFullYear();
    const todayStr = now.toISOString().slice(0, 10);
    let qs = '';
    if (mode === 'year') {
      const aFrom = `${yr}-01-01`;
      const bFrom = `${yr - 1}-01-01`;
      const bTo = `${yr - 1}-12-31`;
      qs = `?periodAFrom=${aFrom}&periodATo=${todayStr}&periodBFrom=${bFrom}&periodBTo=${bTo}`;
    }
    const res = await apiRequest<PeriodComparisonPayload>(`/api/analytics/period-comparison${qs}`).catch(() => null);
    if (res) setCompData(res);
  };

  const loadProfitability = async (grp: 'item' | 'customer' | 'rep' | 'region' = profitGroup, f = fromDate, t = toDate) => {
    const res = await apiRequest<ProfitabilityPayload>(
      `/api/analytics/profitability?groupBy=${grp}&fromDate=${encodeURIComponent(f)}&toDate=${encodeURIComponent(t)}`
    ).catch(() => null);
    if (res) setProfitData(res);
  };

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [res, overdue, trs, accs] = await Promise.all([
        apiRequest<DashboardData>(`/api/dashboard?fromDate=${encodeURIComponent(fromDate)}&toDate=${encodeURIComponent(toDate)}`),
        apiRequest<OverdueAlertRow[]>('/api/collections/overdue-alerts').catch(() => []),
        apiRequest<typeof treasuries>('/api/treasuries').catch(() => []),
        apiRequest<Array<{ id: number; code: string; name_ar: string; account_type: string; is_postable: number }>>('/api/accounts').catch(() => []),
      ]);
      setData(res);
      setOverdueAlerts(overdue);
      setTreasuries(trs);
      const expAccs = accs.filter((a) => a.is_postable === 1 && (a.account_type === 'EXPENSE' || a.code.startsWith('6')));
      setExpenseAccounts(expAccs);
      await Promise.all([loadProfitability(profitGroup, fromDate, toDate), loadComparison(compMode)]);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'تعذر الاتصال بالسيرفر المحلي لتحميل لوحة التحكم');
    } finally {
      setLoading(false);
    }
  };

  const handleQuickExpenseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingExp(true);
    try {
      const res = await apiRequest<{ docNo?: string }>('/api/payment-vouchers', {
        method: 'POST',
        body: {
          payeeType: 'EXPENSE',
          treasuryId: Number(expForm.treasuryId),
          expenseAccountId: Number(expForm.expenseAccountId),
          amount: Number(expForm.amount),
          description: expForm.description,
        },
      });
      onToast?.(`تم تسجيل المصروف السريع (${res.docNo ?? ''}) وخصمه من الخزينة بنجاح`);
      setShowQuickExp(false);
      setExpForm({ treasuryId: '', expenseAccountId: '', amount: '', description: '' });
      await load();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'تعذر تسجيل المصروف السريع', 'err');
    } finally {
      setSavingExp(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  if (loading && !data) {
    return <div className="p-8 text-center text-sm text-slate-500">جاري تحميل مؤشرات الأداء الحية...</div>;
  }
  if (!data) {
    return (
      <div className="mx-auto max-w-lg rounded-2xl border border-rose-200 bg-rose-50/80 p-6 text-center dark:border-rose-900/60 dark:bg-rose-950/40">
        <div className="text-base font-extrabold text-rose-700 dark:text-rose-300">تعذر تحميل لوحة التحكم حاليًا</div>
        <p className="mt-2 text-xs text-rose-600 dark:text-rose-200">
          {loadError || 'تأكد من أن السيرفر المحلي يعمل، ثم اضغط إعادة المحاولة.'}
        </p>
        <div className="mt-4">
          <Button onClick={() => void load()}>
            <RefreshCw className="h-4 w-4" /> إعادة المحاولة الآن
          </Button>
        </div>
      </div>
    );
  }

  const totalOverdueMinor = overdueAlerts.reduce((s, r) => s + r.remaining_minor, 0);

  return (
    <div className="space-y-6">
      {/* Persistent Overdue Collections Alert Banner */}
      {overdueAlerts.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-900 shadow-sm dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-100">
          <div className="flex items-start gap-2.5">
            <BellRing className="mt-0.5 h-5 w-5 shrink-0 text-rose-600 animate-pulse" />
            <div>
              <div className="text-sm font-extrabold">
                تنبيه تحصيلات متأخرة: يوجد {overdueAlerts.length} فاتورة مستحقة بقيمة إجمالية {formatMoney(totalOverdueMinor)}
              </div>
              <div className="mt-0.5 text-[11px] text-rose-700 dark:text-rose-300">
                أقدمها: {overdueAlerts[0].customer_name} ({overdueAlerts[0].doc_no}) — متأخرة {overdueAlerts[0].daysOverdue} يوم بمبلغ {formatMoney(overdueAlerts[0].remaining_minor)}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => openDocPrint('SALES_INVOICE', overdueAlerts[0].id)}>
              فتح أقدم فاتورة ({overdueAlerts[0].doc_no})
            </Button>
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                onNavigate('collections');
                triggerAction('new_receipt');
              }}
            >
              تسجيل تحصيل الآن
            </Button>
            <Button size="sm" variant="secondary" onClick={() => onNavigate('governance')}>
              عرض كل التنبيهات
            </Button>
          </div>
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <DateRangePresets
              onSelect={(f, t) => {
                setFromDate(f);
                setToDate(t);
              }}
            />
            <div className="flex flex-wrap items-end gap-3">
              <Input label="من تاريخ" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
              <Input label="إلى تاريخ" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
              <Button onClick={load}>
                <RefreshCw className="h-4 w-4" />
                تحديث المؤشرات
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  const defaultAcc = expenseAccounts.find((a) => a.code === '6104') ?? expenseAccounts[0];
                  setExpForm({
                    treasuryId: '',
                    expenseAccountId: defaultAcc ? String(defaultAcc.id) : '',
                    amount: '',
                    description: '',
                  });
                  setShowQuickExp(true);
                }}
              >
                <Plus className="h-4 w-4" />
                مصروف سريع من الخزينة
              </Button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="flex items-center gap-1 font-bold text-slate-500">
            <SlidersHorizontal className="h-3.5 w-3.5" /> تخصيص اللوحة:
          </span>
          <label className="flex cursor-pointer items-center gap-1 rounded border border-slate-200 px-2 py-1 dark:border-slate-700">
            <input type="checkbox" checked={showFinance} onChange={(e) => setShowFinance(e.target.checked)} />
            المالية
          </label>
          <label className="flex cursor-pointer items-center gap-1 rounded border border-slate-200 px-2 py-1 dark:border-slate-700">
            <input type="checkbox" checked={showCharts} onChange={(e) => setShowCharts(e.target.checked)} />
            الرسوم البيانية
          </label>
          <label className="flex cursor-pointer items-center gap-1 rounded border border-slate-200 px-2 py-1 dark:border-slate-700">
            <input type="checkbox" checked={showProd} onChange={(e) => setShowProd(e.target.checked)} />
            الإنتاج
          </label>
          <label className="flex cursor-pointer items-center gap-1 rounded border border-slate-200 px-2 py-1 dark:border-slate-700">
            <input type="checkbox" checked={showSales} onChange={(e) => setShowSales(e.target.checked)} />
            المبيعات
          </label>
          <label className="flex cursor-pointer items-center gap-1 rounded border border-slate-200 px-2 py-1 dark:border-slate-700">
            <input type="checkbox" checked={showInv} onChange={(e) => setShowInv(e.target.checked)} />
            المخزون
          </label>
        </div>
      </div>

      {showFinance && (
        <section className="space-y-3">
          <h2 className="text-sm font-extrabold text-slate-800 dark:text-slate-200">المؤشرات المالية</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div
              className="cursor-pointer transition hover:scale-[1.01]"
              onClick={() => setActiveReport({ code: 'sales_detailed', title: 'تقرير المبيعات التفصيلي', params: { fromDate, toDate } })}
              title="اضغط لعرض تقرير المبيعات التفصيلي"
            >
              <StatCard
                label="صافي المبيعات"
                value={formatMoney(data.financial.netSalesMinor)}
                hint={`إجمالي المبيعات: ${formatMoney(data.financial.grossSalesMinor)} — اضغط للتفاصيل`}
                icon={<TrendingUp className="h-5 w-5" />}
                tone="indigo"
              />
            </div>
            {data.financial.netProfitMinor !== null && (
              <div
                className="cursor-pointer transition hover:scale-[1.01]"
                onClick={() => setActiveReport({ code: 'profit_and_loss_detailed', title: 'قائمة الدخل والأرباح والخسائر', params: { fromDate, toDate } })}
                title="اضغط لعرض قائمة الدخل وميزان المراجعة"
              >
                <StatCard
                  label="صافي الربح المحقق"
                  value={formatMoney(data.financial.netProfitMinor)}
                  hint={`المصروفات: ${formatMoney(data.financial.expensesMinor)} — اضغط للتفاصيل`}
                  icon={<Banknote className="h-5 w-5" />}
                  tone={data.financial.netProfitMinor >= 0 ? 'emerald' : 'rose'}
                />
              </div>
            )}
            {data.financial.cashSafesMinor !== null && (
              <div
                className="cursor-pointer transition hover:scale-[1.01]"
                onClick={() => setActiveReport({ code: 'treasuries_cashflow', title: 'تقرير الخزائن والبنوك وحركة النقدية', params: { fromDate, toDate } })}
                title="اضغط لعرض تقرير الخزائن وحركة النقدية"
              >
                <StatCard
                  label="أرصدة الخزائن والبنوك"
                  value={formatMoney((data.financial.cashSafesMinor ?? 0) + (data.financial.banksMinor ?? 0))}
                  hint={`خزائن: ${formatMoney(data.financial.cashSafesMinor)} | بنوك: ${formatMoney(data.financial.banksMinor)}`}
                  icon={<Wallet className="h-5 w-5" />}
                  tone="sky"
                />
              </div>
            )}
            <div
              className="cursor-pointer transition hover:scale-[1.01]"
              onClick={() => setActiveReport({ code: 'customers_balances_aging', title: 'أرصدة وأعمار ديون العملاء', params: { fromDate, toDate } })}
              title="اضغط لعرض أعمار الديون والفواتير المتأخرة"
            >
              <StatCard
                label="مديونية العملاء والتزامات الموردين"
                value={formatMoney(data.financial.customerReceivablesMinor)}
                hint={
                  data.financial.upcomingObligationsMinor !== null
                    ? `التزامات قادمة: ${formatMoney(data.financial.upcomingObligationsMinor)}`
                    : `التحصيلات: ${formatMoney(data.sales.collectionsMinor)}`
                }
                icon={<AlertTriangle className="h-5 w-5" />}
                tone="amber"
              />
            </div>
          </div>
        </section>
      )}

      {/* Sales, Profit & Expenses Visual Charts Section */}
      {showCharts && (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card
            className="lg:col-span-2"
            title="التحليل البياني الشهري: المبيعات والأرباح والمصروفات"
            subtitle="مرّر المؤشر فوق أي شهر لعرض التفاصيل الدقيقة — مرتبط مباشرة بالقيود اليومية"
            actions={
              <Button size="sm" variant="secondary" onClick={() => onNavigate('accounting')}>
                القوائم المالية
              </Button>
            }
          >
            <SalesProfitExpenseChart series={data.monthlySeries ?? []} />
          </Card>

          <Card title="تحليل المصروفات التشغيلية حسب البند" subtitle="إجمالي مصروفات الفترة من دفتر الأستاذ العام">
            <HorizontalBars
              color="bg-amber-500"
              items={(data.expenseBreakdown ?? []).map((e) => ({
                label: e.name_ar,
                valueMinor: e.amount_minor,
                subtitle: `حساب ${e.code}`,
              }))}
            />
          </Card>
        </div>
      )}

      {showProd && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-extrabold text-slate-800 dark:text-slate-200">مؤشرات الإنتاج والتشغيل</h2>
            <Button size="sm" variant="secondary" onClick={() => onNavigate('production')}>
              فتح إدارة الإنتاج
            </Button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="أوامر التشغيل"
              value={String(data.production.totalOrders)}
              hint={`أوامر متأخرة: ${data.production.delayedOrders} — اضغط لفتح الإنتاج`}
              icon={<Factory className="h-5 w-5" />}
              tone={data.production.delayedOrders > 0 ? 'rose' : 'indigo'}
              onClick={() => onNavigate('production')}
              title="اضغط للانتقال إلى إدارة أوامر التشغيل"
            />
            <StatCard
              label="الإنتاج اليومي / الشهري"
              value={formatQty(data.production.dailyQtyScaled, 0)}
              hint={`إنتاج الشهر: ${formatQty(data.production.monthlyQtyScaled, 0)} وحدة — اضغط للتفاصيل`}
              icon={<Factory className="h-5 w-5" />}
              tone="emerald"
              onClick={() => onNavigate('production')}
              title="اضغط لعرض أوامر الإنتاج"
            />
            <StatCard
              label="المنتجات التامة المصنّعة"
              value={formatQty(data.production.completedQtyScaled, 0)}
              hint="إجمالي الوحدات السليمة — اضغط لفتح المخازن"
              icon={<Package className="h-5 w-5" />}
              tone="sky"
              onClick={() => onNavigate('inventory')}
              title="اضغط للانتقال إلى أرصدة المخزون"
            />
            <StatCard
              label="نسبة الهالك"
              value={`${data.production.scrapRatePct}%`}
              hint={`كمية الهالك: ${formatQty(data.production.scrapQtyScaled, 0)} — اضغط لفتح الإنتاج`}
              icon={<AlertTriangle className="h-5 w-5" />}
              tone={data.production.scrapRatePct > 7 ? 'rose' : 'amber'}
              onClick={() => onNavigate('production')}
              title="اضغط لمراجعة تقارير الإنتاج والهالك"
            />
          </div>
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {showSales && (
          <Card title="أفضل العملاء والمناطق البيعية (اضغط على أي عميل أو منطقة للتفاصيل)" subtitle="مرتبط مباشرة بالفواتير المرحلة">
            <div className="grid gap-6 md:grid-cols-2">
              <div>
                <h4 className="mb-3 text-xs font-bold text-slate-500">أعلى 5 عملاء</h4>
                <HorizontalBars
                  color="bg-indigo-600"
                  items={data.sales.topCustomers.map((c) => ({
                    label: c.name,
                    valueMinor: c.total_sales_minor,
                    subtitle: `${c.code} — اضغط لكشف العميل 360°`,
                  }))}
                  onItemClick={(idx) => {
                    const c = data.sales.topCustomers[idx];
                    if (c) setActiveReport({ code: 'customer_360', title: `كشف تعاملات العميل: ${c.name}`, params: { customerId: c.id, fromDate, toDate } });
                  }}
                />
              </div>
              <div>
                <h4 className="mb-3 text-xs font-bold text-slate-500">المبيعات حسب المنطقة</h4>
                <HorizontalBars
                  color="bg-emerald-600"
                  items={data.sales.salesByRegion.map((r) => ({
                    label: r.region_name,
                    valueMinor: r.total_sales_minor,
                    subtitle: r.region_id ? 'اضغط لعرض عملاء المنطقة' : undefined,
                  }))}
                  onItemClick={(idx) => {
                    const reg = data.sales.salesByRegion[idx];
                    if (reg?.region_id) {
                      setActiveReport({ code: 'region_customers', title: `عملاء منطقة: ${reg.region_name}`, params: { regionId: reg.region_id, fromDate, toDate } });
                    } else {
                      setActiveReport({ code: 'region_customers', title: 'تقرير المناطق والعملاء', params: { fromDate, toDate } });
                    }
                  }}
                />
              </div>
            </div>
          </Card>
        )}

        {showInv && data.inventory.totalValueMinor !== null && (
          <Card
            title="توزيع قيمة المخزون (المخازن الستة)"
            subtitle={`إجمالي قيمة المخزون: ${formatMoney(data.inventory.totalValueMinor)} | نواقص: ${data.inventory.lowStockCount} صنف`}
            actions={
              <Button size="sm" variant="secondary" onClick={() => onNavigate('inventory')}>
                إدارة المخازن
              </Button>
            }
          >
            <InventoryDonut
              slices={[
                { label: 'مخزن الخامات', valueMinor: data.inventory.rawValueMinor ?? 0, color: '#4f46e5' },
                { label: 'تحت التشغيل WIP', valueMinor: data.inventory.wipValueMinor ?? 0, color: '#f59e0b' },
                { label: 'المنتج التام', valueMinor: data.inventory.finishedValueMinor ?? 0, color: '#10b981' },
                { label: 'العينات', valueMinor: data.inventory.samplesValueMinor ?? 0, color: '#06b6d4' },
              ]}
            />
          </Card>
        )}
      </div>

      {showSales && (
        <Card
          title="أداء المناديب والتحصيلات (اضغط على أي مندوب لتقريره الكامل وعهدته)"
          subtitle="المبيعات مقابل التحصيل الفعلي والعهد"
          actions={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setActiveReport({ code: 'reps_comparison', title: 'مقارنة عهد وأداء جميع المناديب', params: { fromDate, toDate } })}
            >
              تقرير مقارنة كل المناديب
            </Button>
          }
        >
          <HorizontalBars
            color="bg-sky-600"
            items={data.sales.repPerformance.map((r) => ({
              label: r.name,
              valueMinor: r.sales_minor,
              subtitle: `التحصيل: ${formatMoney(r.collected_minor)} | المستهدف: ${formatMoney(r.monthly_target_minor)} — اضغط لعرض التقرير الكامل`,
            }))}
            onItemClick={(idx) => {
              const rep = data.sales.repPerformance[idx];
              if (rep) setActiveReport({ code: 'rep_full', title: `التقرير الكامل وكشف العهدة: ${rep.name}`, params: { repId: rep.id, fromDate, toDate } });
            }}
          />
        </Card>
      )}

      {/* Period-over-Period Growth Comparison Card */}
      {showFinance && compData && (
        <Card
          title="مقارنة الأداء والمبيعات والأرباح (نمو / تراجع)"
          subtitle={`الفترة الحالية (${compData.periodA.fromDate} ← ${compData.periodA.toDate}) مقابل الفترة السابقة (${compData.periodB.fromDate} ← ${compData.periodB.toDate})`}
          actions={
            <div className="flex gap-1.5">
              <Button
                size="sm"
                variant={compMode === 'month' ? 'primary' : 'secondary'}
                onClick={() => {
                  setCompMode('month');
                  void loadComparison('month');
                }}
              >
                هذا الشهر مقابل الماضي
              </Button>
              <Button
                size="sm"
                variant={compMode === 'year' ? 'primary' : 'secondary'}
                onClick={() => {
                  setCompMode('year');
                  void loadComparison('year');
                }}
              >
                هذا العام مقابل الماضي
              </Button>
            </div>
          }
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            {[
              {
                label: 'صافي المبيعات',
                curr: compData.periodA.salesMinor,
                prev: compData.periodB.salesMinor,
                pct: compData.delta.salesPct,
                invertColor: false,
              },
              {
                label: 'التحصيلات الفعلية',
                curr: compData.periodA.collectionsMinor,
                prev: compData.periodB.collectionsMinor,
                pct: compData.delta.collectionsPct,
                invertColor: false,
              },
              {
                label: 'المصروفات التشغيلية',
                curr: compData.periodA.expensesMinor,
                prev: compData.periodB.expensesMinor,
                pct: compData.delta.expensesPct,
                invertColor: true,
              },
              {
                label: 'صافي الربح',
                curr: compData.periodA.netProfitMinor,
                prev: compData.periodB.netProfitMinor,
                pct: compData.delta.netProfitPct,
                invertColor: false,
              },
            ]
              .filter((c) => c.curr !== null)
              .map((c, idx) => {
                const isUp = (c.pct ?? 0) >= 0;
                const isGood = c.invertColor ? !isUp : isUp;
                return (
                  <div key={idx} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-800/40">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-600 dark:text-slate-300">{c.label}</span>
                      {c.pct !== null && (
                        <span
                          className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 font-mono text-[11px] font-extrabold ${
                            isGood
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                              : 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                          }`}
                        >
                          {isUp ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                          {c.pct > 0 ? `+${c.pct}%` : `${c.pct}%`}
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 font-mono text-base font-black text-slate-900 dark:text-white">
                      {formatMoney(Number(c.curr ?? 0))}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500">
                      الفترة السابقة: <strong className="font-mono">{formatMoney(Number(c.prev ?? 0))}</strong>
                    </div>
                  </div>
                );
              })}
          </div>
        </Card>
      )}

      {/* Profitability Breakdown by Item / Customer / Sales Rep / Region */}
      {showSales && profitData && (
        <Card
          title="تقرير تحليل الأرباح والهوامش"
          subtitle="اعرف بدقة أكثر الأصناف أو العملاء أو المناديب أو المناطق ربحية"
          actions={
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'item', label: 'حسب الصنف' },
                  { id: 'customer', label: 'حسب العميل' },
                  { id: 'rep', label: 'حسب المندوب' },
                  { id: 'region', label: 'حسب المنطقة' },
                ] as const
              ).map((t) => (
                <Button
                  key={t.id}
                  size="sm"
                  variant={profitGroup === t.id ? 'primary' : 'secondary'}
                  onClick={() => {
                    setProfitGroup(t.id);
                    void loadProfitability(t.id, fromDate, toDate);
                  }}
                >
                  {t.label}
                </Button>
              ))}
              <Button
                size="sm"
                variant="emerald"
                onClick={() =>
                  openReportPrint({
                    title: `تقرير تحليل الأرباح (${profitGroup === 'item' ? 'حسب الصنف' : profitGroup === 'customer' ? 'حسب العميل' : profitGroup === 'rep' ? 'حسب المندوب' : 'حسب المنطقة'})`,
                    period: `${fromDate} إلى ${toDate}`,
                    columns: [
                      { label: 'الكود' },
                      { label: 'الاسم' },
                      { label: 'عدد الفواتير' },
                      { label: 'صافي المبيعات' },
                      { label: 'التكلفة' },
                      { label: 'مجمل الربح' },
                      { label: 'هامش الربح %' },
                    ],
                    rows: profitData.rows.map((r) => [
                      r.code,
                      r.name,
                      String(r.invoice_count),
                      formatMoney(r.revenue_minor),
                      r.cogs_minor !== null ? formatMoney(r.cogs_minor) : '—',
                      r.profit_minor !== null ? formatMoney(r.profit_minor) : '—',
                      r.margin_pct !== null ? `${r.margin_pct}%` : '—',
                    ]),
                    summary: [
                      { label: 'إجمالي المبيعات', value: formatMoney(profitData.totals.totalRevenueMinor) },
                      { label: 'إجمالي مجمل الربح', value: profitData.totals.totalProfitMinor !== null ? formatMoney(profitData.totals.totalProfitMinor) : '—' },
                      { label: 'متوسط هامش الربح', value: profitData.totals.avgMarginPct !== null ? `${profitData.totals.avgMarginPct}%` : '—' },
                    ],
                  })
                }
              >
                <Printer className="h-3.5 w-3.5" /> طباعة التقرير
              </Button>
            </div>
          }
        >
          {profitData.rows.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400">لا توجد فواتير مبيعات مرحلة في هذه الفترة.</div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-100 font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                  <tr>
                    <th className="p-2.5">الكود</th>
                    <th className="p-2.5">البيان</th>
                    <th className="p-2.5">الفواتير</th>
                    <th className="p-2.5">صافي المبيعات</th>
                    {profitData.totals.totalCogsMinor !== null && <th className="p-2.5">التكلفة</th>}
                    {profitData.totals.totalProfitMinor !== null && <th className="p-2.5">مجمل الربح</th>}
                    {profitData.totals.avgMarginPct !== null && <th className="p-2.5">هامش الربح</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {profitData.rows.slice(0, 15).map((r, i) => (
                    <tr key={`${r.code}-${i}`} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="p-2.5 font-mono text-slate-500">{r.code}</td>
                      <td className="p-2.5 font-bold">{r.name}</td>
                      <td className="p-2.5 font-mono">{r.invoice_count}</td>
                      <td className="p-2.5 font-mono font-bold text-indigo-700 dark:text-indigo-300">{formatMoney(r.revenue_minor)}</td>
                      {r.cogs_minor !== null && <td className="p-2.5 font-mono text-slate-600 dark:text-slate-300">{formatMoney(r.cogs_minor)}</td>}
                      {r.profit_minor !== null && (
                        <td className={`p-2.5 font-mono font-extrabold ${r.profit_minor >= 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-600'}`}>
                          {formatMoney(r.profit_minor)}
                        </td>
                      )}
                      {r.margin_pct !== null && (
                        <td className="p-2.5">
                          <Badge tone={r.margin_pct >= 25 ? 'emerald' : r.margin_pct >= 10 ? 'amber' : 'rose'}>
                            {r.margin_pct}%
                          </Badge>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* Quick Expense Modal */}
      <Modal open={showQuickExp} onClose={() => setShowQuickExp(false)} title="تسجيل مصروف سريع من الخزينة" size="md">
        <form onSubmit={handleQuickExpenseSubmit} className="space-y-3 text-xs">
          <div>
            <span className="mb-1.5 block font-bold text-slate-600 dark:text-slate-300">اختيار سريع لبند المصروف:</span>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_EXPENSE_PRESETS.map((pr) => (
                <button
                  key={pr.label}
                  type="button"
                  onClick={() => {
                    const matched = expenseAccounts.find((a) => a.name_ar.includes(pr.keyword)) ?? expenseAccounts[0];
                    setExpForm((prev) => ({
                      ...prev,
                      expenseAccountId: matched ? String(matched.id) : prev.expenseAccountId,
                      description: pr.defaultDesc,
                    }));
                  }}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:border-indigo-400 hover:bg-indigo-50 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  {pr.label}
                </button>
              ))}
            </div>
          </div>

          <Select
            label="حساب المصروف *"
            value={expForm.expenseAccountId}
            onChange={(e) => setExpForm({ ...expForm, expenseAccountId: e.target.value })}
            required
          >
            <option value="">— اختر بند المصروف —</option>
            {expenseAccounts.map((a) => (
              <option key={a.id} value={a.id}>{a.code} — {a.name_ar}</option>
            ))}
          </Select>

          <Select
            label="هيتصرف من أي خزينة / بنك؟ *"
            value={expForm.treasuryId}
            onChange={(e) => setExpForm({ ...expForm, treasuryId: e.target.value })}
            required
          >
            <option value="">— اختر الخزينة / البنك الدافع —</option>
            {treasuries.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} {t.current_balance_minor !== undefined ? `— الرصيد: ${formatMoney(Number(t.current_balance_minor))}` : ''}
              </option>
            ))}
          </Select>

          <Input
            label="المبلغ (ج.م) *"
            type="number"
            step="0.01"
            min="0.01"
            value={expForm.amount}
            onChange={(e) => setExpForm({ ...expForm, amount: e.target.value })}
            required
          />

          <Input
            label="البيان / سبب الصرف *"
            value={expForm.description}
            onChange={(e) => setExpForm({ ...expForm, description: e.target.value })}
            placeholder="مثال: فاتورة كهرباء شهر ديسمبر"
            required
          />

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" onClick={() => setShowQuickExp(false)}>إلغاء</Button>
            <Button type="submit" variant="danger" disabled={savingExp}>
              {savingExp ? 'جاري الترحيل...' : 'تأكيد وصرف المصروف'}
            </Button>
          </div>
        </form>
      </Modal>

      <ReportRunnerModal report={activeReport} onClose={() => setActiveReport(null)} />
    </div>
  );
}
