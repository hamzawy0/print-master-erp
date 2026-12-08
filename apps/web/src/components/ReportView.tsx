import React, { useMemo, useState } from 'react';
import { formatMoney, formatQty } from '@print-master/shared';
import { Download, ExternalLink, FileSpreadsheet, Printer, Search } from 'lucide-react';
import { downloadBinary } from '../lib/api.ts';
import { useCustomization } from '../lib/customization.tsx';
import type { ReportCard, ReportColumn, ReportColumnLink, ReportResult, ReportSection } from '../lib/reportTypes.ts';
import { Button, StatusBadge } from './ui.tsx';

export interface ReportLinkClick {
  kind: ReportColumnLink['kind'];
  id: number;
  docType?: string;
}

export function formatReportCell(col: ReportColumn, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  switch (col.type) {
    case 'money':
      return formatMoney(Number(value));
    case 'qty':
      return formatQty(Number(value), 2);
    case 'int':
      return Number(value).toLocaleString('en-US');
    case 'pct':
      return `${Number(value).toFixed(2)}%`;
    default:
      return String(value);
  }
}

function formatCard(card: ReportCard): string {
  if (typeof card.value === 'string') return card.value;
  switch (card.type) {
    case 'money':
      return formatMoney(card.value);
    case 'qty':
      return formatQty(card.value, 2);
    case 'pct':
      return `${card.value.toFixed(2)}%`;
    case 'int':
      return card.value.toLocaleString('en-US');
    default:
      return String(card.value);
  }
}

const CARD_TONE: Record<string, string> = {
  good: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200',
  bad: 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200',
  warn: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200',
  info: 'border-indigo-200 bg-indigo-50 text-indigo-800 dark:border-indigo-900 dark:bg-indigo-950/40 dark:text-indigo-200',
  none: 'border-slate-200 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100',
};

function SectionTable({
  section,
  onLink,
  reportTitle,
}: {
  section: ReportSection;
  onLink: (click: ReportLinkClick) => void;
  reportTitle: string;
}) {
  const { openReportPrint } = useCustomization();
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<{ key: string; asc: boolean } | null>(null);

  const rows = useMemo(() => {
    let list = section.rows;
    if (q.trim()) {
      const needle = q.trim().toLowerCase();
      list = list.filter((r) => Object.values(r).some((v) => String(v ?? '').toLowerCase().includes(needle)));
    }
    if (sort) {
      list = [...list].sort((a, b) => {
        const av = a[sort.key];
        const bv = b[sort.key];
        if (typeof av === 'number' && typeof bv === 'number') return sort.asc ? av - bv : bv - av;
        return sort.asc
          ? String(av ?? '').localeCompare(String(bv ?? ''), 'ar')
          : String(bv ?? '').localeCompare(String(av ?? ''), 'ar');
      });
    }
    return list;
  }, [section.rows, q, sort]);

  const totalsRow = useMemo(() => {
    if (!section.totals) return null;
    // recompute totals over the filtered rows when the user searched, otherwise trust the server
    if (!q.trim()) return section.totals;
    const out: Record<string, number> = {};
    for (const key of Object.keys(section.totals)) {
      out[key] = rows.reduce((s, r) => s + (Number(r[key]) || 0), 0);
    }
    return out;
  }, [section.totals, rows, q]);

  const printSection = () =>
    openReportPrint({
      title: `${reportTitle} — ${section.title}`,
      columns: section.columns.map((c) => ({ label: c.label })),
      rows: rows.map((r) => section.columns.map((c) => formatReportCell(c, r[c.key]))),
      summary: totalsRow
        ? section.columns
            .filter((c) => totalsRow[c.key] !== undefined)
            .map((c) => ({ label: `إجمالي ${c.label}`, value: formatReportCell(c, totalsRow[c.key]) }))
        : undefined,
    });

  const exportCsv = () => {
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const header = section.columns.map((c) => esc(c.label)).join(',');
    const body = rows
      .map((r) => section.columns.map((c) => esc(formatReportCell(c, r[c.key]))).join(','))
      .join('\n');
    const blob = new Blob(['\uFEFF' + header + '\n' + body], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${section.key}_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const exportExcel = () =>
    downloadBinary('/api/reports/export-excel', `${section.key}.xlsx`, 'POST', {
      title: `${reportTitle} — ${section.title}`,
      columns: section.columns.map((c) => c.label),
      rows: rows.map((r) =>
        section.columns.map((c) => {
          const v = r[c.key];
          if (c.type === 'money' && v !== null && v !== undefined) return Number(v) / 10000;
          if (c.type === 'qty' && v !== null && v !== undefined) return Number(v) / 1_000_000;
          return typeof v === 'number' ? v : String(v ?? '');
        })
      ),
    });

  const renderCell = (col: ReportColumn, row: Record<string, unknown>) => {
    const raw = row[col.key];
    if (col.type === 'status') return <StatusBadge status={raw as string} />;
    const text = formatReportCell(col, raw);
    if (col.link && raw !== null && raw !== undefined && raw !== '') {
      const id = Number(row[col.link.idKey]);
      const docType = col.link.docType ?? (col.link.docTypeKey ? String(row[col.link.docTypeKey] ?? '') : undefined);
      if (id && (col.link.kind !== 'doc' || docType)) {
        return (
          <button
            type="button"
            onClick={() => onLink({ kind: col.link!.kind, id, docType })}
            className="inline-flex items-center gap-1 font-bold text-indigo-600 underline decoration-dotted underline-offset-2 hover:text-indigo-800 dark:text-indigo-300"
            title="اضغط لفتح التفاصيل"
          >
            {text}
            <ExternalLink className="h-3 w-3 opacity-60" />
          </button>
        );
      }
    }
    if (col.type === 'money' || col.type === 'qty' || col.type === 'int' || col.type === 'pct') {
      return <span className="font-mono">{text}</span>;
    }
    return <span>{text}</span>;
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5 dark:border-slate-800">
        <div>
          <h4 className="text-sm font-extrabold text-slate-900 dark:text-white">{section.title}</h4>
          {section.note && <p className="text-[11px] text-slate-500">{section.note}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative">
            <Search className="pointer-events-none absolute right-2 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="بحث في الجدول..."
              className="w-40 rounded-lg border border-slate-300 bg-white py-1.5 pl-2 pr-7 text-[11px] text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>
          <Button size="sm" variant="secondary" onClick={exportCsv}>
            <Download className="h-3.5 w-3.5" /> CSV
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void exportExcel()}>
            <FileSpreadsheet className="h-3.5 w-3.5" /> Excel
          </Button>
          <Button size="sm" variant="emerald" onClick={printSection}>
            <Printer className="h-3.5 w-3.5" /> طباعة
          </Button>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-right text-xs">
          <thead className="bg-slate-100/90 text-slate-700 dark:bg-slate-800/80 dark:text-slate-300">
            <tr>
              <th className="w-8 px-2 py-2 text-center font-bold">#</th>
              {section.columns.map((c) => (
                <th
                  key={c.key}
                  onClick={() => setSort((s) => (s?.key === c.key ? { key: c.key, asc: !s.asc } : { key: c.key, asc: true }))}
                  className="cursor-pointer select-none whitespace-nowrap px-3 py-2 font-bold hover:text-indigo-600"
                >
                  {c.label} {sort?.key === c.key ? (sort.asc ? '▲' : '▼') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={section.columns.length + 1} className="px-4 py-8 text-center text-slate-400">
                  لا توجد بيانات في هذه الفترة / بهذه الفلاتر
                </td>
              </tr>
            ) : (
              rows.map((row, idx) => (
                <tr key={idx} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                  <td className="px-2 py-1.5 text-center font-mono text-slate-400">{idx + 1}</td>
                  {section.columns.map((c) => (
                    <td key={c.key} className="whitespace-nowrap px-3 py-1.5 text-slate-700 dark:text-slate-200">
                      {renderCell(c, row)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
          {totalsRow && rows.length > 0 && (
            <tfoot className="bg-slate-50 font-extrabold dark:bg-slate-800/60">
              <tr>
                <td className="px-2 py-2 text-center">Σ</td>
                {section.columns.map((c, i) => (
                  <td key={c.key} className="whitespace-nowrap px-3 py-2">
                    {totalsRow[c.key] !== undefined ? (
                      <span className="font-mono text-indigo-700 dark:text-indigo-300">{formatReportCell(c, totalsRow[c.key])}</span>
                    ) : i === 0 ? (
                      'الإجمالي'
                    ) : (
                      ''
                    )}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      <div className="no-print px-4 py-1.5 text-[11px] text-slate-500">عدد السجلات: {rows.length}</div>
    </div>
  );
}

/** Pure renderer of a ReportResult: KPI cards + every section as an interactive table. */
export function ReportView({ result, onLink }: { result: ReportResult; onLink: (click: ReportLinkClick) => void }) {
  const { openReportPrint } = useCustomization();

  const printAll = () =>
    openReportPrint({
      title: result.title,
      subtitle: result.subtitle,
      period: result.period,
      columns: [],
      rows: [],
      summary: (result.cards ?? []).map((c) => ({ label: c.label, value: formatCard(c) })),
      sections: result.sections.map((s) => ({
        title: s.title,
        columns: s.columns.map((c) => ({ label: c.label })),
        rows: s.rows.map((r) => s.columns.map((c) => formatReportCell(c, r[c.key]))),
        totals: s.totals
          ? s.columns.map((c) => (s.totals![c.key] !== undefined ? formatReportCell(c, s.totals![c.key]) : ''))
          : undefined,
      })),
    });

  return (
    <div className="space-y-3">
      <div className="no-print flex flex-wrap items-center justify-between gap-2">
        <div>
          {result.subtitle && <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">{result.subtitle}</p>}
          {result.period && <p className="text-[11px] text-slate-500">الفترة: {result.period}</p>}
        </div>
        <Button size="sm" variant="emerald" onClick={printAll}>
          <Printer className="h-3.5 w-3.5" /> طباعة التقرير كاملًا (كل الأقسام)
        </Button>
      </div>

      {result.cards && result.cards.length > 0 && (
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {result.cards.map((c, i) => (
            <div key={i} className={`rounded-xl border p-3 ${CARD_TONE[c.tone ?? 'none']}`}>
              <div className="text-[11px] font-medium opacity-80">{c.label}</div>
              <div className="mt-1 font-mono text-base font-extrabold">{formatCard(c)}</div>
            </div>
          ))}
        </div>
      )}

      {result.sections.map((s) => (
        <SectionTable key={s.key} section={s} onLink={onLink} reportTitle={result.title} />
      ))}
    </div>
  );
}
