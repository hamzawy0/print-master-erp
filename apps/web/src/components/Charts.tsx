import React, { useState } from 'react';
import { formatMoney } from '@print-master/shared';

export function HorizontalBars({
  items,
  color = 'bg-indigo-600',
  onItemClick,
}: {
  items: Array<{ label: string; valueMinor: number; subtitle?: string }>;
  color?: string;
  onItemClick?: (idx: number) => void;
}) {
  const maxVal = Math.max(1, ...items.map((i) => Math.abs(i.valueMinor)));
  if (items.length === 0) {
    return <p className="py-6 text-center text-xs text-slate-400">لا توجد بيانات للعرض بعد</p>;
  }
  return (
    <div className="space-y-3">
      {items.map((item, idx) => {
        const pct = Math.min(100, Math.round((Math.abs(item.valueMinor) / maxVal) * 100));
        return (
          <div
            key={idx}
            onClick={onItemClick ? () => onItemClick(idx) : undefined}
            className={onItemClick ? 'cursor-pointer rounded-lg p-1.5 -mx-1.5 transition hover:bg-slate-100/80 dark:hover:bg-slate-800/60' : undefined}
            title={onItemClick ? 'اضغط لعرض التقرير التفصيلي' : undefined}
          >
            <div className="mb-1 flex items-center justify-between text-xs">
              <span className={`font-semibold ${onItemClick ? 'text-indigo-700 hover:underline dark:text-indigo-300' : 'text-slate-700 dark:text-slate-200'}`}>
                {item.label}
              </span>
              <span className="font-bold text-slate-900 dark:text-white">{formatMoney(item.valueMinor)}</span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
              <div className={`h-full rounded-full ${color} transition-all`} style={{ width: `${pct}%` }} />
            </div>
            {item.subtitle && <p className="mt-0.5 text-[10px] text-slate-400">{item.subtitle}</p>}
          </div>
        );
      })}
    </div>
  );
}

export function InventoryDonut({
  slices,
}: {
  slices: Array<{ label: string; valueMinor: number; color: string }>;
}) {
  const total = slices.reduce((s, x) => s + Math.max(0, x.valueMinor), 0);
  if (total === 0) {
    return <p className="py-6 text-center text-xs text-slate-400">لا توجد أرصدة مخزون مسجلة بعد</p>;
  }
  let cumulative = 0;
  const radius = 52;
  const circ = 2 * Math.PI * radius;

  return (
    <div className="flex flex-wrap items-center justify-center gap-6">
      <svg width="140" height="140" viewBox="0 0 140 140" className="-rotate-90">
        {slices.map((s, idx) => {
          const val = Math.max(0, s.valueMinor);
          const frac = val / total;
          const dash = frac * circ;
          const offset = -(cumulative * circ);
          cumulative += frac;
          return (
            <circle
              key={idx}
              cx="70"
              cy="70"
              r={radius}
              fill="transparent"
              stroke={s.color}
              strokeWidth="18"
              strokeDasharray={`${dash} ${circ - dash}`}
              strokeDashoffset={offset}
            />
          );
        })}
      </svg>
      <div className="space-y-2 text-xs">
        {slices.map((s, idx) => (
          <div key={idx} className="flex items-center gap-2">
            <span className="inline-block h-3 w-3 rounded-sm" style={{ backgroundColor: s.color }} />
            <span className="text-slate-600 dark:text-slate-300">{s.label}:</span>
            <span className="font-bold text-slate-900 dark:text-white">{formatMoney(s.valueMinor)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export interface MonthlyFinancialPoint {
  ym: string;
  label: string;
  salesMinor: number;
  cogsMinor: number | null;
  expensesMinor: number | null;
  netProfitMinor: number | null;
}

export function SalesProfitExpenseChart({ series }: { series: MonthlyFinancialPoint[] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (!series || series.length === 0) {
    return (
      <div className="py-10 text-center text-xs text-slate-400">
        لا توجد حركات مبيعات أو مصروفات مسجلة خلال الفترة لعرض الرسم البياني
      </div>
    );
  }

  const maxAbs = Math.max(
    1,
    ...series.flatMap((d) => [
      Math.abs(d.salesMinor),
      Math.abs(d.expensesMinor ?? 0) + Math.abs(d.cogsMinor ?? 0),
      Math.abs(d.netProfitMinor ?? 0),
    ])
  );

  const totalSales = series.reduce((s, x) => s + x.salesMinor, 0);
  const totalCostsAndExp = series.reduce((s, x) => s + (x.cogsMinor ?? 0) + (x.expensesMinor ?? 0), 0);
  const totalProfit = series.reduce((s, x) => s + (x.netProfitMinor ?? 0), 0);

  return (
    <div className="space-y-4">
      {/* Legend + KPI Summary Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/60">
        <div className="flex flex-wrap items-center gap-4 font-bold">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-sm bg-indigo-600" /> المبيعات: {formatMoney(totalSales)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-sm bg-amber-500" /> التكاليف والمصروفات: {formatMoney(totalCostsAndExp)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-sm bg-emerald-600" /> صافي الربح: {formatMoney(totalProfit)}
          </span>
        </div>
        {totalSales > 0 && (
          <div className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
            هامش صافي الربح: {((totalProfit * 100) / totalSales).toFixed(1)}%
          </div>
        )}
      </div>

      {/* Live Hovered Month Details Bar (never clipped!) */}
      {hoverIdx !== null && series[hoverIdx] ? (
        (() => {
          const pt = series[hoverIdx];
          const costPlusExp = (pt.cogsMinor ?? 0) + (pt.expensesMinor ?? 0);
          const profit = pt.netProfitMinor ?? 0;
          return (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-300 bg-slate-900 px-4 py-2.5 text-xs text-white shadow-md dark:border-indigo-700">
              <span className="font-extrabold text-sky-300">تفاصيل شهر: {pt.label}</span>
              <div className="flex flex-wrap items-center gap-4 font-bold">
                <span>المبيعات: <strong className="font-mono text-indigo-300">{formatMoney(pt.salesMinor)}</strong></span>
                <span>التكاليف والمصروفات: <strong className="font-mono text-amber-300">{formatMoney(costPlusExp)}</strong></span>
                <span>صافي الربح: <strong className={`font-mono ${profit >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{formatMoney(profit)}</strong></span>
              </div>
            </div>
          );
        })()
      ) : (
        <div className="rounded-xl border border-dashed border-slate-200 px-3 py-2 text-center text-[11px] text-slate-500 dark:border-slate-700 dark:text-slate-400">
          مرّر الماوس على أي عمود شهري بالأسفل لعرض أرقامه التفصيلية هنا بوضوح
        </div>
      )}

      {/* Grouped Responsive SVG/Flex Bars Chart */}
      <div className="relative overflow-x-auto pb-2">
        <div className="flex min-w-[320px] items-end justify-around gap-4 rounded-xl border border-slate-100 bg-gradient-to-b from-slate-50/70 to-white px-4 pb-3 pt-6 dark:border-slate-800 dark:from-slate-900/60 dark:to-slate-900">
          {series.map((pt, idx) => {
            const costPlusExp = (pt.cogsMinor ?? 0) + (pt.expensesMinor ?? 0);
            const profit = pt.netProfitMinor ?? 0;
            const salesH = Math.max(4, Math.round((Math.abs(pt.salesMinor) / maxAbs) * 145));
            const expH = Math.max(4, Math.round((Math.abs(costPlusExp) / maxAbs) * 145));
            const profH = Math.max(4, Math.round((Math.abs(profit) / maxAbs) * 145));
            const isHovered = hoverIdx === idx;

            return (
              <div
                key={pt.ym}
                onMouseEnter={() => setHoverIdx(idx)}
                onMouseLeave={() => setHoverIdx(null)}
                className={`relative flex cursor-pointer flex-col items-center gap-2 rounded-lg px-3 py-2 transition ${
                  isHovered
                    ? 'bg-indigo-50 ring-2 ring-indigo-400/50 dark:bg-indigo-950/60'
                    : 'hover:bg-slate-100/70 dark:hover:bg-slate-800/50'
                }`}
              >
                <div className="flex h-40 items-end gap-1.5">
                  <div
                    className="w-5 rounded-t-md bg-indigo-600 shadow-sm transition-all"
                    style={{ height: `${salesH}px` }}
                    title={`المبيعات: ${formatMoney(pt.salesMinor)}`}
                  />
                  <div
                    className="w-5 rounded-t-md bg-amber-500 shadow-sm transition-all"
                    style={{ height: `${expH}px` }}
                    title={`التكلفة والمصروفات: ${formatMoney(costPlusExp)}`}
                  />
                  <div
                    className={`w-5 rounded-t-md shadow-sm transition-all ${profit >= 0 ? 'bg-emerald-600' : 'bg-rose-600'}`}
                    style={{ height: `${profH}px` }}
                    title={`صافي الربح: ${formatMoney(profit)}`}
                  />
                </div>
                <div className="text-center text-[11px] font-bold text-slate-600 dark:text-slate-300">{pt.label}</div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
