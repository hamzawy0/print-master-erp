import React, { useEffect, useState } from 'react';
import { formatMoney, formatQty } from '@print-master/shared';
import {
  AlertTriangle,
  Banknote,
  BellRing,
  Factory,
  Package,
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
import { Button, Card, Input, StatCard } from '../components/ui.tsx';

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

export function DashboardPage({ onNavigate }: { onNavigate: (tab: string) => void }) {
  const { openDocPrint, triggerAction } = useCustomization();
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

  const load = async () => {
    setLoading(true);
    try {
      const [res, overdue] = await Promise.all([
        apiRequest<DashboardData>(`/api/dashboard?fromDate=${encodeURIComponent(fromDate)}&toDate=${encodeURIComponent(toDate)}`),
        apiRequest<OverdueAlertRow[]>('/api/collections/overdue-alerts').catch(() => []),
      ]);
      setData(res);
      setOverdueAlerts(overdue);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  if (loading && !data) {
    return <div className="p-8 text-center text-sm text-slate-500">جاري تحميل مؤشرات الأداء الحية...</div>;
  }
  if (!data) return null;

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
          <Input label="من تاريخ" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          <Input label="إلى تاريخ" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
          <Button onClick={load}>
            <RefreshCw className="h-4 w-4" />
            تحديث المؤشرات
          </Button>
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
              hint={`أوامر متأخرة: ${data.production.delayedOrders}`}
              icon={<Factory className="h-5 w-5" />}
              tone={data.production.delayedOrders > 0 ? 'rose' : 'indigo'}
            />
            <StatCard
              label="الإنتاج اليومي / الشهري"
              value={formatQty(data.production.dailyQtyScaled, 0)}
              hint={`إنتاج الشهر: ${formatQty(data.production.monthlyQtyScaled, 0)} وحدة`}
              icon={<Factory className="h-5 w-5" />}
              tone="emerald"
            />
            <StatCard
              label="المنتجات التامة المصنّعة"
              value={formatQty(data.production.completedQtyScaled, 0)}
              hint="إجمالي الوحدات السليمة"
              icon={<Package className="h-5 w-5" />}
              tone="sky"
            />
            <StatCard
              label="نسبة الهالك"
              value={`${data.production.scrapRatePct}%`}
              hint={`كمية الهالك: ${formatQty(data.production.scrapQtyScaled, 0)}`}
              icon={<AlertTriangle className="h-5 w-5" />}
              tone={data.production.scrapRatePct > 7 ? 'rose' : 'amber'}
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

      <ReportRunnerModal report={activeReport} onClose={() => setActiveReport(null)} />
    </div>
  );
}
