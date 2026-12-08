import React, { useEffect, useState } from 'react';
import { ArrowRight, Loader2, RefreshCw } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useCustomization } from '../lib/customization.tsx';
import { ENTITY_REPORT, type ReportParams, type ReportResult } from '../lib/reportTypes.ts';
import { ReportView, type ReportLinkClick } from './ReportView.tsx';
import { Button, Input, Modal } from './ui.tsx';

export interface ReportRef {
  code: string;
  params?: ReportParams;
  title?: string;
}

function buildQuery(params: ReportParams): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `?${s}` : '';
}

/**
 * Loads one report by code and renders it. Entity links push another report onto an internal
 * stack (with a back button); document links open the official printable document.
 * Use <ReportViewer/> inline (Reports Center) or <ReportRunnerModal/> from any page.
 */
export function ReportViewer({
  initial,
  showDateFilter = true,
  onTitle,
}: {
  initial: ReportRef;
  showDateFilter?: boolean;
  onTitle?: (title: string) => void;
}) {
  const { openDocPrint } = useCustomization();
  const [stack, setStack] = useState<ReportRef[]>([initial]);
  const [result, setResult] = useState<ReportResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const current = stack[stack.length - 1];
  const [fromDate, setFromDate] = useState(current.params?.fromDate ?? '');
  const [toDate, setToDate] = useState(current.params?.toDate ?? '');

  // restart the stack when the caller opens a different report
  useEffect(() => {
    setStack([initial]);
    setFromDate(initial.params?.fromDate ?? '');
    setToDate(initial.params?.toDate ?? '');
  }, [initial.code, JSON.stringify(initial.params ?? {})]);

  const load = async (ref: ReportRef, from: string, to: string) => {
    setLoading(true);
    setError('');
    try {
      const params: ReportParams = { ...(ref.params ?? {}) };
      if (from) params.fromDate = from;
      else delete params.fromDate;
      if (to) params.toDate = to;
      else delete params.toDate;
      const res = await apiRequest<ReportResult>(`/api/report-center/run/${ref.code}${buildQuery(params)}`);
      setResult(res);
      onTitle?.(res.title);
    } catch (e) {
      setResult(null);
      setError(e instanceof Error ? e.message : 'تعذر تحميل التقرير');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(current, fromDate, toDate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current.code, JSON.stringify(current.params ?? {})]);

  const handleLink = (click: ReportLinkClick) => {
    if (click.kind === 'doc') {
      if (click.docType) openDocPrint(click.docType, click.id);
      return;
    }
    const target = ENTITY_REPORT[click.kind];
    setStack((s) => [
      ...s,
      {
        code: target.code,
        title: target.title,
        params: { [target.param]: click.id, fromDate: fromDate || undefined, toDate: toDate || undefined } as ReportParams,
      },
    ]);
  };

  return (
    <div className="space-y-3">
      <div className="no-print flex flex-wrap items-end justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {stack.length > 1 && (
            <Button size="sm" variant="secondary" onClick={() => setStack((s) => s.slice(0, -1))}>
              <ArrowRight className="h-3.5 w-3.5" /> رجوع
            </Button>
          )}
          {stack.length > 1 && (
            <span className="text-[11px] text-slate-500">
              {stack.map((s) => s.title ?? s.code).join('  ›  ')}
            </span>
          )}
        </div>
        {showDateFilter && (
          <div className="flex flex-wrap items-end gap-2">
            <Input label="من تاريخ" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
            <Input label="إلى تاريخ" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
            <Button size="sm" onClick={() => void load(current, fromDate, toDate)}>
              <RefreshCw className="h-3.5 w-3.5" /> تحديث
            </Button>
          </div>
        )}
      </div>

      {loading && (
        <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> جاري إعداد التقرير...
        </div>
      )}
      {error && !loading && (
        <div className="rounded-xl border border-rose-300 bg-rose-50 p-4 text-xs text-rose-800">{error}</div>
      )}
      {result && !loading && <ReportView result={result} onLink={handleLink} />}

    </div>
  );
}

/** Modal wrapper: `<ReportRunnerModal report={{code:'rep_full', params:{repId: 3}}} onClose={...} />` */
export function ReportRunnerModal({ report, onClose }: { report: ReportRef | null; onClose: () => void }) {
  const [title, setTitle] = useState('');
  if (!report) return null;
  return (
    <Modal open onClose={onClose} title={title || report.title || 'تقرير'} size="xl">
      <ReportViewer initial={report} showDateFilter onTitle={setTitle} />
    </Modal>
  );
}
