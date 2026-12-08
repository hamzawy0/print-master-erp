import React, { useEffect, useRef, useState } from 'react';
import { formatMoney, formatQty } from '@print-master/shared';
import { BookOpen, Edit3, FileSpreadsheet, FileText, Printer } from 'lucide-react';
import { apiRequest, downloadBinary } from '../lib/api.ts';
import { parseCompanyBranding } from '../lib/branding.ts';
import { useCustomization } from '../lib/customization.tsx';
import { printIsolatedHtml } from '../lib/isolatedPrint.ts';
import { Button, Modal } from './ui.tsx';

interface PrintPayloadLine {
  item_code?: string;
  item_name?: string;
  uom_name?: string;
  qty_scaled?: number;
  unit_price_minor?: number;
  discount_minor?: number;
  tax_minor?: number;
  line_total_minor?: number;
  debit_minor?: number;
  credit_minor?: number;
  description?: string;
}

interface PrintDocPayload {
  docType: string;
  docTitle: string;
  docNo: string;
  docDate: string;
  dueDate?: string;
  status?: string;
  company?: { company_name?: string; press_name?: string; logo_path?: string | null; print_settings_json?: string | null };
  partyLabel?: string;
  partyName?: string;
  partyCode?: string;
  extraMeta?: Array<{ label: string; value: unknown }>;
  subtotalMinor?: number;
  discountMinor?: number;
  taxMinor?: number;
  totalMinor?: number;
  paidMinor?: number;
  remainingMinor?: number;
  amountInWords?: string;
  notes?: string;
  lines?: PrintPayloadLine[];
}

interface JournalLineInfo {
  id: number;
  entry_no: string;
  posting_date: string;
  account_code: string;
  account_name: string;
  debit_minor: number;
  credit_minor: number;
  line_description: string;
}

export function DocumentInspectorModal({
  target,
  onClose,
  onEdit,
  onOpenParty,
}: {
  target: {
    docType: string;
    docId: number;
    docNo: string;
    status?: string;
    partyKind?: 'customer' | 'supplier';
    partyId?: number;
    extraActions?: React.ReactNode;
  } | null;
  onClose: () => void;
  onEdit?: () => void;
  onOpenParty?: (kind: 'customer' | 'supplier', id: number, name?: string) => void;
}) {
  const { openDocPrint } = useCustomization();
  const [doc, setDoc] = useState<PrintDocPayload | null>(null);
  const [glLines, setGlLines] = useState<JournalLineInfo[]>([]);
  const [showGl, setShowGl] = useState(false);
  const [loading, setLoading] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!target) {
      setDoc(null);
      setGlLines([]);
      setShowGl(false);
      return;
    }
    setLoading(true);
    setShowGl(false);
    Promise.all([
      apiRequest<PrintDocPayload>(`/api/print/${target.docType}/${target.docId}`).catch(() => null),
      apiRequest<{ journalLines?: JournalLineInfo[] }>(`/api/documents/${target.docType}/${target.docId}/details`).catch(() => ({ journalLines: [] })),
    ])
      .then(([p, d]) => {
        setDoc(p);
        setGlLines(d?.journalLines ?? []);
      })
      .finally(() => setLoading(false));
  }, [target]);

  if (!target) return null;

  const exportWord = () => {
    if (!sheetRef.current || !doc) return;
    const html = `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><style>body{font-family:Tahoma,Arial,sans-serif;direction:rtl}table{width:100%;border-collapse:collapse}th,td{border:1px solid #cbd5e1;padding:6px;text-align:right;font-size:12px}th{background:#0f172a;color:#fff}</style></head><body>${sheetRef.current.innerHTML}</body></html>`;
    const blob = new Blob(['\ufeff' + html], { type: 'application/msword;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${doc.docNo || target.docNo}.doc`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportExcel = () => {
    if (!doc) return;
    const lines = doc.lines ?? [];
    const header = ['الصنف', 'الوحدة', 'الكمية', 'السعر', 'الإجمالي'];
    const rows = lines.map((l) => [
      l.item_name || l.description || '—',
      l.uom_name || '—',
      l.qty_scaled !== undefined ? formatQty(Number(l.qty_scaled), 2) : '1',
      l.unit_price_minor !== undefined ? (Number(l.unit_price_minor) / 10000).toFixed(2) : '0.00',
      l.line_total_minor !== undefined ? (Number(l.line_total_minor) / 10000).toFixed(2) : '0.00',
    ]);
    rows.push(['', '', '', 'الإجمالي', ((doc.totalMinor ?? 0) / 10000).toFixed(2)]);
    if (doc.paidMinor !== undefined) rows.push(['', '', '', 'المدفوع', (Number(doc.paidMinor) / 10000).toFixed(2)]);
    if (doc.remainingMinor !== undefined) rows.push(['', '', '', 'الباقي', (Number(doc.remainingMinor) / 10000).toFixed(2)]);
    const csv = '\ufeff' + [header, ...rows].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${doc.docNo || target.docNo}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePrint = () => {
    if (sheetRef.current && doc) {
      printIsolatedHtml(sheetRef.current.innerHTML, `${doc.docTitle} - ${doc.docNo}`, 'A4');
    } else {
      openDocPrint(target.docType, target.docId);
    }
  };

  const handlePdf = () => {
    if (target.docType === 'SALES_INVOICE') {
      void downloadBinary(`/api/sales-invoices/${target.docId}/pdf`, `${doc?.docNo || target.docNo}.pdf`);
    } else {
      handlePrint();
    }
  };

  const lines = doc?.lines ?? [];
  const companyTitle = doc?.company?.company_name || 'PRINT MASTER ERP';
  const branding = parseCompanyBranding(doc?.company as Record<string, unknown> | undefined);
  const logoSrc = branding.showLogoOnPrint ? (branding.logoDataUrl || doc?.company?.logo_path || null) : null;

  return (
    <Modal open onClose={onClose} title={`${doc?.docTitle ?? 'عرض المستند'}: ${doc?.docNo ?? target.docNo}`} size="xl">
      <div className="space-y-4 text-xs">
        {loading && <div className="py-10 text-center text-slate-500">جاري تحميل بيانات المستند...</div>}

        {!loading && doc && (
          <>
            {/* Clean White Document View (matching Screenshots 6 & 7 + Company Logo, Stamp & Terms) */}
            <div ref={sheetRef} className="space-y-5 rounded-xl bg-white p-5 text-slate-900 shadow-sm border border-slate-200">
              <div className="flex items-center justify-between gap-4 border-b-2 border-slate-900 pb-3 text-right">
                <div>
                  <h2 className="text-xl font-black text-slate-900">{companyTitle}</h2>
                  {doc.company?.press_name && (
                    <p className="text-xs font-semibold text-slate-500">{doc.company.press_name}</p>
                  )}
                  {branding.invoiceHeaderNote && (
                    <p className="mt-0.5 text-[11px] font-semibold text-slate-600">{branding.invoiceHeaderNote}</p>
                  )}
                </div>
                {logoSrc && (
                  <img
                    src={logoSrc}
                    alt="شعار الشركة"
                    className="h-16 w-16 shrink-0 rounded-lg border border-slate-200 bg-white object-contain p-1"
                  />
                )}
              </div>

              {/* Blue Highlighted Meta Row: Doc No | Date | Party */}
              <div className="flex flex-wrap items-center justify-between gap-3 text-sm font-extrabold">
                <div>
                  <span className="text-slate-700">{doc.docTitle}: </span>
                  <span className="font-mono text-sky-600">{doc.docNo}</span>
                </div>
                <div>
                  <span className="text-slate-700">التاريخ: </span>
                  <span className="font-mono text-slate-900">{doc.docDate}</span>
                </div>
                {doc.partyName && (
                  <div>
                    <span className="text-slate-700">{doc.partyLabel || 'الطرف'}: </span>
                    {onOpenParty && target.partyKind && target.partyId ? (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenParty(target.partyKind!, target.partyId!, doc.partyName);
                        }}
                        className="text-sky-600 hover:underline"
                      >
                        {doc.partyName}
                      </button>
                    ) : (
                      <span className="text-sky-600">{doc.partyName}</span>
                    )}
                  </div>
                )}
              </div>

              {/* Extra Metadata Pills (Warehouse, Rep, Payment Method, etc.) */}
              {doc.extraMeta && doc.extraMeta.length > 0 && (
                <div className="flex flex-wrap gap-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
                  {doc.extraMeta.map((m, i) => (
                    <span key={i}>
                      <strong>{m.label}:</strong> {String(m.value ?? '—')}
                    </span>
                  ))}
                </div>
              )}

              {/* Dark-Navy Header Table for Line Items */}
              {lines.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-slate-300">
                  <table className="w-full border-collapse text-right text-xs">
                    <thead>
                      <tr className="bg-slate-900 text-sky-300">
                        <th className="border border-slate-700 px-3 py-2.5 font-extrabold">الصنف / البيان</th>
                        <th className="border border-slate-700 px-3 py-2.5 font-extrabold">الوحدة</th>
                        <th className="border border-slate-700 px-3 py-2.5 font-extrabold">الكمية</th>
                        <th className="border border-slate-700 px-3 py-2.5 font-extrabold">السعر</th>
                        <th className="border border-slate-700 px-3 py-2.5 font-extrabold">الإجمالي</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lines.map((l, idx) => (
                        <tr key={idx} className="odd:bg-white even:bg-slate-50">
                          <td className="border border-slate-200 px-3 py-2 font-semibold">
                            {l.item_name || l.description || '—'}
                          </td>
                          <td className="border border-slate-200 px-3 py-2">{l.uom_name || '—'}</td>
                          <td className="border border-slate-200 px-3 py-2 font-mono">
                            {l.qty_scaled !== undefined ? formatQty(Number(l.qty_scaled), 2) : '1'}
                          </td>
                          <td className="border border-slate-200 px-3 py-2 font-mono">
                            {l.unit_price_minor !== undefined ? formatMoney(Number(l.unit_price_minor)) : '—'}
                          </td>
                          <td className="border border-slate-200 px-3 py-2 font-mono font-extrabold">
                            {l.line_total_minor !== undefined
                              ? formatMoney(Number(l.line_total_minor))
                              : l.debit_minor || l.credit_minor
                              ? formatMoney(Number(l.debit_minor || l.credit_minor || 0))
                              : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Totals Summary Box (Subtotal, Discount, Tax, Total, Paid, Remaining) */}
              <div className="rounded-xl border border-slate-300 bg-slate-50/60 p-4 space-y-2 text-sm">
                {doc.subtotalMinor !== undefined && (
                  <div className="flex justify-between text-slate-700">
                    <span>الإجمالي الفرعي:</span>
                    <span className="font-mono font-bold">{formatMoney(Number(doc.subtotalMinor))}</span>
                  </div>
                )}
                {doc.discountMinor !== undefined && Number(doc.discountMinor) > 0 && (
                  <div className="flex justify-between text-amber-700">
                    <span>الخصم:</span>
                    <span className="font-mono font-bold">- {formatMoney(Number(doc.discountMinor))}</span>
                  </div>
                )}
                {doc.taxMinor !== undefined && Number(doc.taxMinor) > 0 && (
                  <div className="flex justify-between text-sky-700">
                    <span>الضريبة (VAT):</span>
                    <span className="font-mono font-bold">+ {formatMoney(Number(doc.taxMinor))}</span>
                  </div>
                )}
                {doc.totalMinor !== undefined && (
                  <div className="flex justify-between border-t border-slate-300 pt-2 text-base font-black text-slate-900">
                    <span>الإجمالي:</span>
                    <span className="font-mono">{formatMoney(Number(doc.totalMinor))}</span>
                  </div>
                )}
                {doc.paidMinor !== undefined && (
                  <div className="flex justify-between font-extrabold text-emerald-600">
                    <span>المدفوع:</span>
                    <span className="font-mono">{formatMoney(Number(doc.paidMinor))}</span>
                  </div>
                )}
                {doc.remainingMinor !== undefined && (
                  <div className="flex justify-between font-extrabold text-rose-600">
                    <span>الباقي:</span>
                    <span className="font-mono">{formatMoney(Number(doc.remainingMinor))}</span>
                  </div>
                )}
                {doc.amountInWords && (
                  <div className="border-t border-slate-200 pt-2 text-xs font-bold text-slate-600">
                    فقط وقدره: {doc.amountInWords}
                  </div>
                )}
              </div>

              {doc.notes && (
                <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                  <strong>ملاحظات:</strong> {doc.notes}
                </div>
              )}

              {(branding.invoiceTerms || (branding.showStampOnPrint && branding.stampDataUrl)) && (
                <div className="flex flex-wrap items-end justify-between gap-4 border-t border-dashed border-slate-300 pt-3">
                  <div className="flex-1 text-[11px] leading-relaxed text-slate-600 whitespace-pre-line">
                    {branding.invoiceTerms && (
                      <>
                        <div className="font-bold text-slate-800">شروط وملاحظات الفاتورة:</div>
                        <div>{branding.invoiceTerms}</div>
                      </>
                    )}
                  </div>
                  {branding.showStampOnPrint && branding.stampDataUrl && (
                    <div className="text-center">
                      <img
                        src={branding.stampDataUrl}
                        alt="ختم وتوقيع الشركة"
                        className="mx-auto h-20 w-auto max-w-[150px] object-contain"
                      />
                      <div className="mt-1 text-[10px] font-bold text-slate-500">الختم والتوقيع المعتمد</div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Bottom Action Bar (matching Screenshots 6 & 7) */}
            <div className="no-print flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={handlePrint}>
                  <Printer className="h-3.5 w-3.5" /> طباعة
                </Button>
                <Button size="sm" variant="danger" onClick={handlePdf}>
                  <FileText className="h-3.5 w-3.5" /> PDF
                </Button>
                <Button size="sm" variant="primary" onClick={exportWord}>
                  <FileText className="h-3.5 w-3.5" /> Word
                </Button>
                <Button size="sm" variant="emerald" onClick={exportExcel}>
                  <FileSpreadsheet className="h-3.5 w-3.5" /> Excel
                </Button>
                {glLines.length > 0 && (
                  <Button size="sm" variant="ghost" onClick={() => setShowGl((v) => !v)}>
                    <BookOpen className="h-3.5 w-3.5" /> {showGl ? 'إخفاء القيد المحاسبي' : 'عرض القيد المحاسبي'}
                  </Button>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                {target.extraActions}
                {onEdit && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onEdit();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-extrabold text-slate-950 shadow hover:bg-amber-400"
                  >
                    <Edit3 className="h-3.5 w-3.5" /> تعديل المستند
                  </button>
                )}
              </div>
            </div>

            {/* Optional Collapsible Journal Entry View for Accountants */}
            {showGl && glLines.length > 0 && (
              <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                <div className="mb-2 font-bold text-slate-600 dark:text-slate-300">القيد المحاسبي المرتبط</div>
                <table className="w-full text-right text-xs">
                  <thead className="bg-slate-100 dark:bg-slate-800">
                    <tr>
                      <th className="p-2">القيد</th>
                      <th className="p-2">التاريخ</th>
                      <th className="p-2">الحساب</th>
                      <th className="p-2">مدين</th>
                      <th className="p-2">دائن</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y dark:divide-slate-800">
                    {glLines.map((jl) => (
                      <tr key={jl.id}>
                        <td className="p-2 font-mono">{jl.entry_no}</td>
                        <td className="p-2">{jl.posting_date}</td>
                        <td className="p-2">{jl.account_code} - {jl.account_name}</td>
                        <td className="p-2 font-mono text-emerald-600">{jl.debit_minor > 0 ? formatMoney(jl.debit_minor) : '—'}</td>
                        <td className="p-2 font-mono text-rose-600">{jl.credit_minor > 0 ? formatMoney(jl.credit_minor) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
