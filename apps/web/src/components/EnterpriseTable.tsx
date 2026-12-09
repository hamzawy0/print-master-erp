import React, { useEffect, useMemo, useState } from 'react';
import { formatMoney, formatQty } from '@print-master/shared';
import { Bookmark, Columns3, Download, FileSpreadsheet, Printer, Search } from 'lucide-react';
import { apiRequest, downloadBinary } from '../lib/api.ts';
import { useCustomization } from '../lib/customization.tsx';
import { Button } from './ui.tsx';

export interface TableColumn<T> {
  key: string;
  label: string;
  render?: (row: T) => React.ReactNode;
  exportValue?: (row: T) => string | number;
  defaultHidden?: boolean;
}

const STATUS_AR: Record<string, string> = {
  POSTED: 'مرحل',
  APPROVED: 'معتمد',
  APPROVED_MATCHED: 'مطابق ومعتمد',
  COMPLETED: 'مكتمل',
  ACTIVE: 'نشط',
  PAID: 'مدفوع',
  DRAFT: 'مسودة',
  PENDING: 'قيد الانتظار',
  IN_PROGRESS: 'قيد التنفيذ',
  HELD_BY_REP: 'بعهدة المندوب',
  DEPOSITED_APPROVED: 'مورد للخزينة',
  DIRECT_DEPOSITED: 'إيداع مباشر',
  DISCREPANCY: 'فروقات مطابقة',
  REVERSED: 'معكوس',
  CANCELLED: 'ملغى',
  AMENDED: 'معدّل',
  EARNED: 'مكتسبة',
  OPEN: 'مفتوح',
  CLOSED: 'مغلق',
  RESOLVED: 'تمت المعالجة',
};

function smartFormatValue<T extends Record<string, unknown>>(
  col: TableColumn<T>,
  row: T,
  forNumericSheet = false
): string | number {
  if (col.exportValue) return col.exportValue(row);
  const raw = row[col.key];
  if (raw === null || raw === undefined || raw === '') return forNumericSheet ? '' : '—';
  const k = col.key;
  if (
    k.endsWith('Minor') ||
    k.endsWith('_minor') ||
    k === 'd0_30' ||
    k === 'd31_60' ||
    k === 'd61_90' ||
    k === 'd90_plus'
  ) {
    const n = Number(raw);
    if (!Number.isNaN(n)) return forNumericSheet ? Number((n / 10000).toFixed(2)) : formatMoney(n);
  }
  if (k.endsWith('_pct_scaled') || k.endsWith('PctScaled')) {
    const n = Number(raw);
    if (!Number.isNaN(n)) return `${(n / 10000).toFixed(2)}%`;
  }
  if (k.endsWith('Scaled') || k.endsWith('_scaled')) {
    const n = Number(raw);
    if (!Number.isNaN(n)) return forNumericSheet ? Number((n / 1_000_000).toFixed(2)) : formatQty(n, 2);
  }
  if (typeof raw === 'string' && STATUS_AR[raw.toUpperCase()]) {
    return STATUS_AR[raw.toUpperCase()];
  }
  return typeof raw === 'number' ? raw : String(raw);
}

export function EnterpriseTable<T extends Record<string, unknown>>({
  screenCode,
  title,
  rows,
  columns,
  rowKey = (r, idx) => String(r.id ?? idx),
  emptyText = 'لا توجد بيانات مطابقة',
  emptyAction,
  extraActions,
  reportSummary,
}: {
  screenCode: string;
  title: string;
  rows: T[];
  columns: TableColumn<T>[];
  rowKey?: (row: T, index: number) => string;
  emptyText?: string;
  emptyAction?: { label: string; onClick: () => void };
  extraActions?: React.ReactNode;
  reportSummary?: Array<{ label: string; value: string }>;
}) {
  const { state, openReportPrint } = useCustomization();
  const isCompact = state.tableDensity === 'compact';

  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortAsc, setSortAsc] = useState(true);
  const [showColMenu, setShowColMenu] = useState(false);
  const [visibleCols, setVisibleCols] = useState<string[]>(() =>
    columns.filter((c) => !c.defaultHidden).map((c) => c.key)
  );
  const [savedViews, setSavedViews] = useState<Array<{ id: number; view_name: string; filters_json: string; visible_columns_json: string }>>([]);
  const [viewName, setViewName] = useState('');

  useEffect(() => {
    setVisibleCols((prev) => {
      const colKeys = columns.map((c) => c.key);
      const valid = prev.filter((k) => colKeys.includes(k));
      if (valid.length === 0) return columns.filter((c) => !c.defaultHidden).map((c) => c.key);
      const added = columns.filter((c) => !c.defaultHidden && !prev.includes(c.key)).map((c) => c.key);
      return added.length > 0 ? [...valid, ...added] : valid;
    });
  }, [columns]);

  useEffect(() => {
    apiRequest<Array<{ id: number; view_name: string; filters_json: string; visible_columns_json: string; is_default: number }>>(
      `/api/user-views?screenCode=${encodeURIComponent(screenCode)}`
    )
      .then((views) => {
        setSavedViews(views);
        const def = views.find((v) => v.is_default === 1);
        if (def) {
          const cols = JSON.parse(def.visible_columns_json) as string[];
          if (cols.length > 0) setVisibleCols(cols);
        }
      })
      .catch(() => {});
  }, [screenCode]);

  const activeColumns = useMemo(
    () => columns.filter((c) => visibleCols.includes(c.key)),
    [columns, visibleCols]
  );

  const filteredRows = useMemo(() => {
    let list = rows;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = rows.filter((r) =>
        Object.values(r).some((v) => String(v ?? '').toLowerCase().includes(q))
      );
    }
    if (sortKey) {
      list = [...list].sort((a, b) => {
        const av = a[sortKey];
        const bv = b[sortKey];
        if (typeof av === 'number' && typeof bv === 'number') {
          return sortAsc ? av - bv : bv - av;
        }
        return sortAsc
          ? String(av ?? '').localeCompare(String(bv ?? ''), 'ar')
          : String(bv ?? '').localeCompare(String(av ?? ''), 'ar');
      });
    }
    return list;
  }, [rows, search, sortKey, sortAsc]);

  const handleSavePreset = async () => {
    if (!viewName.trim()) return;
    await apiRequest('/api/user-views', {
      method: 'POST',
      body: {
        screenCode,
        viewName: viewName.trim(),
        filters: { search },
        visibleColumns: visibleCols,
        isDefault: true,
      },
    });
    setViewName('');
    const updated = await apiRequest<typeof savedViews>(`/api/user-views?screenCode=${encodeURIComponent(screenCode)}`);
    setSavedViews(updated);
  };

  const applyPreset = (v: (typeof savedViews)[number]) => {
    try {
      const cols = JSON.parse(v.visible_columns_json) as string[];
      const flt = JSON.parse(v.filters_json) as { search?: string };
      if (cols.length > 0) setVisibleCols(cols);
      if (flt.search !== undefined) setSearch(flt.search);
    } catch {
      // ignore
    }
  };

  const printableColumns = activeColumns.filter((c) => c.key !== 'actions');

  const exportCsv = () => {
    const header = printableColumns.map((c) => `"${c.label.replace(/"/g, '""')}"`).join(',');
    const body = filteredRows
      .map((r) =>
        printableColumns
          .map((c) => {
            const val = smartFormatValue(c, r, false);
            return `"${String(val ?? '').replace(/"/g, '""')}"`;
          })
          .join(',')
      )
      .join('\n');
    const bom = '\uFEFF';
    const blob = new Blob([bom + header + '\n' + body], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${screenCode}_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const exportExcel = async () => {
    await downloadBinary('/api/reports/export-excel', `${screenCode}.xlsx`, 'POST', {
      title,
      columns: printableColumns.map((c) => c.label),
      rows: filteredRows.map((r) =>
        printableColumns.map((c) => smartFormatValue(c, r, true))
      ),
    });
  };

  const printFormattedReport = () => {
    openReportPrint({
      title,
      subtitle: search.trim() ? `تصفية: "${search.trim()}"` : undefined,
      columns: printableColumns.map((c) => ({ label: c.label })),
      rows: filteredRows.map((r) =>
        printableColumns.map((c) => String(smartFormatValue(c, r, false)))
      ),
      summary: reportSummary,
    });
  };

  return (
    <div className="space-y-2.5">
      <div className="no-print flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute right-2.5 top-2.5 h-4 w-4 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="تصفية سريعة في الجدول..."
              className="w-52 rounded-lg border border-slate-300 bg-white py-1.5 pl-3 pr-8 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>

          <div className="relative">
            <Button variant="secondary" size="sm" onClick={() => setShowColMenu((v) => !v)}>
              <Columns3 className="h-3.5 w-3.5" />
              الأعمدة ({activeColumns.length})
            </Button>
            {showColMenu && (
              <div className="absolute right-0 z-30 mt-1 w-64 rounded-xl border border-slate-200 bg-white p-3 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                <p className="mb-2 text-xs font-bold text-slate-700 dark:text-slate-200">تخصيص الأعمدة الظاهرة</p>
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {columns.map((c) => (
                    <label key={c.key} className="flex cursor-pointer items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={visibleCols.includes(c.key)}
                        onChange={(e) => {
                          if (e.target.checked) setVisibleCols((p) => [...p, c.key]);
                          else if (visibleCols.length > 1) setVisibleCols((p) => p.filter((x) => x !== c.key));
                        }}
                      />
                      <span>{c.label}</span>
                    </label>
                  ))}
                </div>
                <div className="mt-3 flex gap-1 border-t border-slate-100 pt-2 dark:border-slate-800">
                  <input
                    value={viewName}
                    onChange={(e) => setViewName(e.target.value)}
                    placeholder="اسم الفلتر المفضل..."
                    className="flex-1 rounded border border-slate-300 px-2 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-800"
                  />
                  <Button size="sm" onClick={handleSavePreset}>
                    <Bookmark className="h-3 w-3" />
                  </Button>
                </div>
                {savedViews.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {savedViews.map((v) => (
                      <button
                        key={v.id}
                        onClick={() => {
                          applyPreset(v);
                          setShowColMenu(false);
                        }}
                        className="block w-full rounded bg-slate-100 px-2 py-1 text-right text-[11px] hover:bg-indigo-50 dark:bg-slate-800 dark:hover:bg-slate-700"
                      >
                        تطبيق: {v.view_name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {extraActions}
          <Button variant="secondary" size="sm" onClick={exportCsv}>
            <Download className="h-3.5 w-3.5" />
            CSV
          </Button>
          <Button variant="secondary" size="sm" onClick={exportExcel}>
            <FileSpreadsheet className="h-3.5 w-3.5" />
            Excel
          </Button>
          <Button variant="secondary" size="sm" onClick={printFormattedReport}>
            <Printer className="h-3.5 w-3.5" />
            طباعة تقرير احترافي
          </Button>
        </div>
      </div>

      <div className="w-full overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
        <table className={`w-full border-collapse text-right ${isCompact ? 'text-[11px]' : 'text-xs'}`}>
          <thead className="bg-slate-100/90 text-slate-700 dark:bg-slate-800/80 dark:text-slate-300">
            <tr>
              {activeColumns.map((col) => (
                <th
                  key={col.key}
                  onClick={() => {
                    if (sortKey === col.key) setSortAsc((s) => !s);
                    else {
                      setSortKey(col.key);
                      setSortAsc(true);
                    }
                  }}
                  className={`cursor-pointer select-none font-bold hover:text-indigo-600 ${
                    isCompact ? 'px-2 py-2' : 'px-3 py-2.5'
                  }`}
                >
                  {col.label} {sortKey === col.key ? (sortAsc ? '▲' : '▼') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 bg-white dark:divide-slate-800 dark:bg-slate-900">
            {filteredRows.length === 0 ? (
              <tr>
                <td colSpan={activeColumns.length} className="px-4 py-10 text-center">
                  <div className="text-xs font-semibold text-slate-400">{emptyText}</div>
                  {emptyAction && rows.length === 0 && (
                    <div className="mt-3">
                      <Button size="sm" onClick={emptyAction.onClick}>
                        {emptyAction.label}
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            ) : (
              filteredRows.map((row, idx) => (
                <tr key={rowKey(row, idx)} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                  {activeColumns.map((col) => {
                    const isNoWrap =
                      col.key === 'actions' ||
                      col.key === 'doc_no' ||
                      col.key === 'pv_doc_no' ||
                      col.key === 'code' ||
                      col.key === 'status' ||
                      col.key.endsWith('_date') ||
                      col.key.endsWith('Date') ||
                      col.key.endsWith('_minor') ||
                      col.key.endsWith('Minor') ||
                      col.key.endsWith('_scaled');
                    return (
                      <td
                        key={col.key}
                        className={`text-slate-700 dark:text-slate-200 ${
                          isCompact ? 'px-2 py-1.5' : 'px-3 py-2'
                        } ${isNoWrap ? 'whitespace-nowrap' : ''}`}
                      >
                        {col.render ? col.render(row) : String(row[col.key] ?? '—')}
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <div className="text-[11px] text-slate-500 dark:text-slate-400">
        إجمالي السجلات المعروضة: <span className="font-bold">{filteredRows.length}</span>
      </div>
    </div>
  );
}
