import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatMoney, formatQty } from '@print-master/shared';
import { Download, Printer, X, ZoomIn, ZoomOut } from 'lucide-react';
import { apiRequest, downloadBinary } from '../lib/api.ts';
import { parseCompanyBranding } from '../lib/branding.ts';
import { type PaperSize, type ReportPrintPayload, useCustomization } from '../lib/customization.tsx';
import { printIsolatedHtml } from '../lib/isolatedPrint.ts';
import { Button, useModalEscape } from './ui.tsx';

interface DocLine {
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
  movement_dir?: string;
}

interface UniversalPrintData {
  docType: string;
  docTitle: string;
  docNo: string;
  docDate: string;
  dueDate?: string;
  status?: string;
  company?: Record<string, unknown>;
  partyLabel?: string;
  partyName?: string;
  partyCode?: string;
  partyPhone?: string;
  partyAddress?: string;
  partyTaxNo?: string;
  extraMeta?: Array<{ label: string; value: unknown }>;
  subtotalMinor?: number;
  discountMinor?: number;
  taxMinor?: number;
  totalMinor?: number;
  paidMinor?: number;
  remainingMinor?: number;
  amountInWords?: string;
  notes?: string;
  createdByName?: string;
  lines?: DocLine[];
  linkedReturns?: Array<{ id: number; doc_no: string; return_date: string; total_minor: number; reason?: string }>;
  signatures?: string[];
}

function SheetHeader({
  company,
  title,
  badgeText,
  dateText,
  showLogo,
  showTaxNo,
  compact,
}: {
  company: Record<string, unknown> | null | undefined;
  title: string;
  badgeText?: string;
  dateText?: string;
  showLogo: boolean;
  showTaxNo: boolean;
  compact?: boolean;
}) {
  const logoPath = String(company?.logo_path ?? '');
  const companyName = String(company?.company_name ?? 'PRINT MASTER ERP');
  const pressName = String(company?.press_name ?? 'المطبعة الحديثة المتخصصة');
  const address = String(company?.address ?? '');
  let phone = String(company?.phone ?? '');
  if (!phone && typeof company?.phones_json === 'string') {
    try {
      const arr = JSON.parse(company.phones_json) as string[];
      if (Array.isArray(arr) && arr.length > 0) phone = arr.filter(Boolean).join(' - ');
    } catch {
      // ignore
    }
  }
  const taxNo = String(company?.tax_reg_no ?? '');
  const crNo = String(company?.commercial_reg_no ?? '');

  const branding = parseCompanyBranding(company);
  const effectiveLogo = branding.showLogoOnPrint ? (branding.logoDataUrl || logoPath) : '';

  return (
    <div className={`flex ${compact ? 'flex-col text-center items-center gap-2' : 'items-start justify-between gap-4'} border-b-2 border-slate-800 pb-3`}>
      <div className={`flex ${compact ? 'flex-col items-center' : 'items-center'} gap-3`}>
        {showLogo && effectiveLogo && (
          <img
            src={effectiveLogo}
            alt="شعار الشركة"
            className={`${compact ? 'h-12 w-12' : 'h-16 w-16'} rounded-lg border border-slate-200 bg-white object-contain p-1`}
          />
        )}
        <div>
          <h1 className={`${compact ? 'text-sm' : 'text-lg'} font-extrabold text-slate-900`}>{companyName}</h1>
          <p className="text-xs font-bold text-slate-600">{pressName}</p>
          {branding.invoiceHeaderNote && (
            <p className="mt-0.5 text-[10px] font-semibold text-slate-600">{branding.invoiceHeaderNote}</p>
          )}
          {(address || phone) && (
            <p className="mt-0.5 text-[10px] text-slate-500">
              {address} {address && phone ? ' | ' : ''} {phone ? `هاتف: ${phone}` : ''}
            </p>
          )}
          {showTaxNo && (taxNo || crNo) && (
            <p className="text-[10px] text-slate-500">
              {taxNo ? `البطاقة الضريبية: ${taxNo}` : ''} {taxNo && crNo ? ' | ' : ''} {crNo ? `سجل تجاري: ${crNo}` : ''}
            </p>
          )}
        </div>
      </div>

      <div className={compact ? 'text-center' : 'text-left'}>
        <div className="inline-block rounded-lg border border-slate-800 bg-slate-900 px-3 py-1 text-xs font-extrabold text-white">
          {title}
        </div>
        {badgeText && <div className="mt-1 font-mono text-sm font-bold text-slate-900">{badgeText}</div>}
        {dateText && <div className="text-[11px] text-slate-600">{dateText}</div>}
      </div>
    </div>
  );
}

function PrintableDocumentSheet({
  data,
  paper,
  prefs,
}: {
  data: UniversalPrintData;
  paper: PaperSize;
  prefs: { showLogo: boolean; showTaxNo: boolean; showTafqeet: boolean; showSignatures: boolean; footerNote: string };
}) {
  const isThermal = paper === 'THERMAL';
  const isJe = data.docType === 'JOURNAL_ENTRY';
  const sheetClass =
    paper === 'THERMAL'
      ? 'pm-sheet-thermal mx-auto w-[78mm] bg-white p-3 text-slate-900'
      : paper === 'A5'
      ? 'pm-sheet-a5 mx-auto w-[148mm] bg-white p-5 text-slate-900'
      : 'mx-auto w-full max-w-[210mm] bg-white p-7 text-slate-900';

  const statusMap: Record<string, string> = {
    POSTED: 'مُعتمد ومُرحّل',
    DRAFT: 'مسودة',
    CANCELLED: 'ملغى محاسبيًا',
    AMENDED: 'معدّل (مستبدل بنسخة أحدث)',
    COMPLETED: 'مكتمل',
    IN_PROGRESS: 'قيد التنفيذ',
    DEPOSITED_APPROVED: 'تم التوريد للخزينة',
    DIRECT_DEPOSITED: 'إيداع مباشر',
    HELD_BY_REP: 'بعهدة المندوب',
  };

  return (
    <div dir="rtl" className={`${sheetClass} font-sans text-xs leading-relaxed`}>
      <SheetHeader
        company={data.company}
        title={data.docTitle}
        badgeText={data.docNo}
        dateText={`التاريخ: ${data.docDate}${data.dueDate ? ` | الاستحقاق: ${data.dueDate}` : ''}`}
        showLogo={prefs.showLogo}
        showTaxNo={prefs.showTaxNo}
        compact={isThermal}
      />

      {/* Party & Metadata */}
      <div className={`mt-3 grid gap-2 rounded-lg border border-slate-300 bg-slate-50/70 p-2.5 ${isThermal ? 'grid-cols-1' : 'grid-cols-2'}`}>
        <div>
          <div className="text-[10px] font-bold text-slate-500">{data.partyLabel || 'الطرف'}</div>
          <div className="text-xs font-extrabold text-slate-900">
            {data.partyName || '—'} {data.partyCode ? <span className="font-mono text-[10px] text-slate-500">({data.partyCode})</span> : null}
          </div>
          {data.partyPhone && <div className="text-[10px] text-slate-600">هاتف: {data.partyPhone}</div>}
          {data.partyAddress && <div className="text-[10px] text-slate-600">العنوان: {data.partyAddress}</div>}
          {prefs.showTaxNo && data.partyTaxNo && <div className="text-[10px] text-slate-600">الرقم الضريبي: {data.partyTaxNo}</div>}
        </div>
        <div className={isThermal ? '' : 'text-left'}>
          {data.status && (
            <div className="text-[10px]">
              <span className="text-slate-500">الحالة: </span>
              <span className="font-bold text-slate-900">{statusMap[data.status] ?? data.status}</span>
            </div>
          )}
          {(data.extraMeta ?? []).map((m, idx) => (
            <div key={idx} className="text-[10px]">
              <span className="text-slate-500">{m.label}: </span>
              <span className="font-semibold text-slate-800">{String(m.value ?? '—')}</span>
            </div>
          ))}
          {data.createdByName && (
            <div className="text-[10px]">
              <span className="text-slate-500">المُعد: </span>
              <span className="font-semibold text-slate-800">{data.createdByName}</span>
            </div>
          )}
        </div>
      </div>

      {/* Lines Table */}
      {data.lines && data.lines.length > 0 && (
        <table className="mt-3 w-full border-collapse border border-slate-300 text-right text-[11px]">
          <thead className="bg-slate-800 text-white">
            <tr>
              <th className="border border-slate-400 px-2 py-1.5 w-8">#</th>
              <th className="border border-slate-400 px-2 py-1.5">{isJe ? 'الكود' : 'الصنف / البيان'}</th>
              {isJe ? (
                <>
                  <th className="border border-slate-400 px-2 py-1.5">اسم الحساب والبيان</th>
                  <th className="border border-slate-400 px-2 py-1.5">مدين</th>
                  <th className="border border-slate-400 px-2 py-1.5">دائن</th>
                </>
              ) : (
                <>
                  {!isThermal && <th className="border border-slate-400 px-2 py-1.5">الوحدة</th>}
                  <th className="border border-slate-400 px-2 py-1.5">الكمية</th>
                  {data.lines.some((l) => l.unit_price_minor !== undefined) && (
                    <th className="border border-slate-400 px-2 py-1.5">السعر / التكلفة</th>
                  )}
                  {!isThermal && data.lines.some((l) => Number(l.discount_minor ?? 0) > 0) && (
                    <th className="border border-slate-400 px-2 py-1.5">الخصم</th>
                  )}
                  {!isThermal && data.lines.some((l) => Number(l.tax_minor ?? 0) > 0) && (
                    <th className="border border-slate-400 px-2 py-1.5">الضريبة</th>
                  )}
                  {data.lines.some((l) => l.line_total_minor !== undefined) && (
                    <th className="border border-slate-400 px-2 py-1.5">الإجمالي</th>
                  )}
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {data.lines.map((l, idx) => (
              <tr key={idx} className={idx % 2 === 1 ? 'bg-slate-50/80' : ''}>
                <td className="border border-slate-300 px-2 py-1 text-center font-mono">{idx + 1}</td>
                <td className="border border-slate-300 px-2 py-1 font-semibold">
                  {isJe ? (
                    <span className="font-mono">{l.item_code}</span>
                  ) : (
                    <>
                      {l.item_name}
                      {l.item_code && <span className="mr-1 font-mono text-[10px] text-slate-500">({l.item_code})</span>}
                    </>
                  )}
                </td>
                {isJe ? (
                  <>
                    <td className="border border-slate-300 px-2 py-1">
                      {l.item_name} {l.description ? `— ${l.description}` : ''}
                    </td>
                    <td className="border border-slate-300 px-2 py-1 font-mono font-bold">
                      {Number(l.debit_minor ?? 0) > 0 ? formatMoney(Number(l.debit_minor)) : '—'}
                    </td>
                    <td className="border border-slate-300 px-2 py-1 font-mono font-bold">
                      {Number(l.credit_minor ?? 0) > 0 ? formatMoney(Number(l.credit_minor)) : '—'}
                    </td>
                  </>
                ) : (
                  <>
                    {!isThermal && <td className="border border-slate-300 px-2 py-1">{l.uom_name || '—'}</td>}
                    <td className="border border-slate-300 px-2 py-1 font-mono font-bold">
                      {l.qty_scaled !== undefined ? formatQty(l.qty_scaled) : '—'}
                    </td>
                    {data.lines!.some((x) => x.unit_price_minor !== undefined) && (
                      <td className="border border-slate-300 px-2 py-1 font-mono">
                        {l.unit_price_minor !== undefined ? formatMoney(l.unit_price_minor) : '—'}
                      </td>
                    )}
                    {!isThermal && data.lines!.some((x) => Number(x.discount_minor ?? 0) > 0) && (
                      <td className="border border-slate-300 px-2 py-1 font-mono">
                        {formatMoney(Number(l.discount_minor ?? 0))}
                      </td>
                    )}
                    {!isThermal && data.lines!.some((x) => Number(x.tax_minor ?? 0) > 0) && (
                      <td className="border border-slate-300 px-2 py-1 font-mono">
                        {formatMoney(Number(l.tax_minor ?? 0))}
                      </td>
                    )}
                    {data.lines!.some((x) => x.line_total_minor !== undefined) && (
                      <td className="border border-slate-300 px-2 py-1 font-mono font-bold">
                        {l.line_total_minor !== undefined ? formatMoney(l.line_total_minor) : '—'}
                      </td>
                    )}
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {/* Totals & Tafqeet */}
      {(data.totalMinor !== undefined || data.notes || (data.linkedReturns && data.linkedReturns.length > 0)) && (
        <div className={`mt-3 grid gap-3 ${isThermal ? 'grid-cols-1' : 'grid-cols-12'}`}>
          <div className={isThermal ? '' : 'col-span-7 space-y-2'}>
            {prefs.showTafqeet && data.amountInWords && (
              <div className="rounded-lg border border-slate-300 bg-slate-50 p-2 text-[11px]">
                <span className="font-bold text-slate-600">المبلغ كتابةً: </span>
                <span className="font-extrabold text-slate-900">{data.amountInWords}</span>
              </div>
            )}
            {data.notes && (
              <div className="rounded-lg border border-slate-200 p-2 text-[11px]">
                <span className="font-bold text-slate-600">ملاحظات: </span>
                <span>{data.notes}</span>
              </div>
            )}
            {data.linkedReturns && data.linkedReturns.length > 0 && (
              <div className="rounded-lg border border-amber-300 bg-amber-50/70 p-2 text-[10px]">
                <div className="font-bold text-amber-900">مرتجعات مسجلة على هذه الفاتورة:</div>
                {data.linkedReturns.map((r) => (
                  <div key={r.id} className="mt-0.5 flex justify-between font-semibold">
                    <span>{r.doc_no} ({r.return_date}) {r.reason ? `— ${r.reason}` : ''}</span>
                    <span className="font-mono text-rose-700">-{formatMoney(r.total_minor)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {data.totalMinor !== undefined && (
            <div className={`${isThermal ? '' : 'col-span-5'} rounded-lg border border-slate-300 bg-slate-50/80 p-2.5 text-[11px] space-y-1`}>
              {data.subtotalMinor !== undefined && (
                <div className="flex justify-between">
                  <span className="text-slate-600">الإجمالي قبل الخصم والضريبة:</span>
                  <span className="font-mono font-bold">{formatMoney(data.subtotalMinor)}</span>
                </div>
              )}
              {Number(data.discountMinor ?? 0) > 0 && (
                <div className="flex justify-between text-amber-700">
                  <span>إجمالي الخصومات:</span>
                  <span className="font-mono font-bold">-{formatMoney(Number(data.discountMinor))}</span>
                </div>
              )}
              {Number(data.taxMinor ?? 0) > 0 && (
                <div className="flex justify-between">
                  <span className="text-slate-600">ضريبة القيمة المضافة:</span>
                  <span className="font-mono font-bold">{formatMoney(Number(data.taxMinor))}</span>
                </div>
              )}
              <div className="flex justify-between border-t border-slate-300 pt-1.5 text-xs font-extrabold text-slate-900">
                <span>الصافي الإجمالي:</span>
                <span className="font-mono">{formatMoney(data.totalMinor)}</span>
              </div>
              {data.paidMinor !== undefined && (
                <>
                  <div className="flex justify-between text-emerald-700">
                    <span>المسدد:</span>
                    <span className="font-mono font-bold">{formatMoney(data.paidMinor)}</span>
                  </div>
                  <div className="flex justify-between text-rose-700 font-bold">
                    <span>المتبقي:</span>
                    <span className="font-mono">{formatMoney(Number(data.remainingMinor ?? 0))}</span>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* Custom Invoice Terms & Company Stamp */}
      {(() => {
        const b = parseCompanyBranding(data.company);
        if (!b.invoiceTerms && !(b.showStampOnPrint && b.stampDataUrl)) return null;
        return (
          <div className="mt-4 flex flex-wrap items-end justify-between gap-4 border-t border-dashed border-slate-300 pt-3">
            <div className="flex-1 text-[10px] leading-relaxed text-slate-600 whitespace-pre-line">
              {b.invoiceTerms && (
                <>
                  <div className="font-bold text-slate-800">شروط وملاحظات الفاتورة:</div>
                  <div>{b.invoiceTerms}</div>
                </>
              )}
            </div>
            {b.showStampOnPrint && b.stampDataUrl && (
              <div className="text-center">
                <img src={b.stampDataUrl} alt="ختم وتوقيع الشركة" className="mx-auto h-16 w-auto max-w-[140px] object-contain" />
                <div className="mt-0.5 text-[9px] font-bold text-slate-500">الختم والتوقيع المعتمد</div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Signatures */}
      {prefs.showSignatures && data.signatures && data.signatures.length > 0 && (
        <div className={`mt-7 grid gap-4 border-t border-dashed border-slate-300 pt-4 text-center text-[11px] ${isThermal ? 'grid-cols-1' : 'grid-cols-3'}`}>
          {data.signatures.map((sig, i) => (
            <div key={i} className="space-y-6">
              <div className="font-bold text-slate-700">{sig}</div>
              <div className="mx-auto w-32 border-b border-slate-400" />
            </div>
          ))}
        </div>
      )}

      {/* Footer */}
      <div className="mt-4 border-t border-slate-200 pt-2 text-center text-[10px] text-slate-500">
        {String(data.company?.invoice_footer_text ?? prefs.footerNote)} — طُبع بتاريخ {new Date().toLocaleString('ar-EG')}
      </div>
    </div>
  );
}

function PrintableReportSheet({
  report,
  company,
  prefs,
}: {
  report: ReportPrintPayload;
  company: Record<string, unknown> | null;
  prefs: { showLogo: boolean; showTaxNo: boolean; footerNote: string };
}) {
  return (
    <div dir="rtl" className="mx-auto w-full bg-white p-6 font-sans text-xs text-slate-900">
      <SheetHeader
        company={company}
        title={report.title}
        badgeText={report.period ? `الفترة: ${report.period}` : undefined}
        dateText={`تاريخ الطباعة: ${new Date().toLocaleDateString('ar-EG')}`}
        showLogo={prefs.showLogo}
        showTaxNo={prefs.showTaxNo}
      />

      {report.subtitle && <p className="mt-2 text-xs font-semibold text-slate-600">{report.subtitle}</p>}

      {report.summary && report.summary.length > 0 && (
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {report.summary.map((s, idx) => (
            <div key={idx} className="rounded-lg border border-slate-300 bg-slate-50 p-2">
              <div className="text-[10px] text-slate-500">{s.label}</div>
              <div className="font-mono text-xs font-extrabold text-slate-900">{s.value}</div>
            </div>
          ))}
        </div>
      )}

      {report.columns.length > 0 && (
        <table className="mt-3 w-full border-collapse border border-slate-300 text-right text-[11px]">
          <thead className="bg-slate-800 text-white">
            <tr>
              <th className="border border-slate-400 px-2 py-1.5 w-8">#</th>
              {report.columns.map((c, idx) => (
                <th key={idx} className="border border-slate-400 px-2 py-1.5 font-bold">
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.rows.map((r, rIdx) => (
              <tr key={rIdx} className={rIdx % 2 === 1 ? 'bg-slate-50/80' : ''}>
                <td className="border border-slate-300 px-2 py-1 text-center font-mono">{rIdx + 1}</td>
                {r.map((cell, cIdx) => (
                  <td key={cIdx} className="border border-slate-300 px-2 py-1">
                    {String(cell ?? '—')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {(report.sections ?? []).map((sec, sIdx) => (
        <div key={sIdx} className="mt-4" style={{ breakInside: 'auto' }}>
          <h3 className="mb-1 rounded bg-slate-200 px-2 py-1 text-xs font-extrabold text-slate-900">{sec.title}</h3>
          <table className="w-full border-collapse border border-slate-300 text-right text-[11px]">
            <thead className="bg-slate-800 text-white">
              <tr>
                <th className="border border-slate-400 px-2 py-1 w-8">#</th>
                {sec.columns.map((c, idx) => (
                  <th key={idx} className="border border-slate-400 px-2 py-1 font-bold">
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sec.rows.length === 0 && (
                <tr>
                  <td colSpan={sec.columns.length + 1} className="border border-slate-300 px-2 py-2 text-center text-slate-500">
                    لا توجد بيانات
                  </td>
                </tr>
              )}
              {sec.rows.map((r, rIdx) => (
                <tr key={rIdx} className={rIdx % 2 === 1 ? 'bg-slate-50/80' : ''}>
                  <td className="border border-slate-300 px-2 py-1 text-center font-mono">{rIdx + 1}</td>
                  {r.map((cell, cIdx) => (
                    <td key={cIdx} className="border border-slate-300 px-2 py-1">
                      {String(cell ?? '—')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            {sec.totals && sec.rows.length > 0 && (
              <tfoot className="bg-slate-100 font-extrabold">
                <tr>
                  <td className="border border-slate-300 px-2 py-1 text-center">Σ</td>
                  {sec.totals.map((cell, cIdx) => (
                    <td key={cIdx} className="border border-slate-300 px-2 py-1">
                      {String(cell ?? '')}
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      ))}

      <div className="mt-4 flex items-center justify-between border-t border-slate-200 pt-2 text-[10px] text-slate-500">
        <span>إجمالي السجلات: {report.rows.length + (report.sections ?? []).reduce((s, x) => s + x.rows.length, 0)}</span>
        <span>{prefs.footerNote}</span>
      </div>
    </div>
  );
}

export function PrintDocumentModal({ company }: { company: Record<string, unknown> | null }) {
  const { state, printRequest, closePrint } = useCustomization();
  const [paper, setPaper] = useState<PaperSize>(state.printPrefs.defaultPaper);
  const [previewZoom, setPreviewZoom] = useState<number>(100);
  const [showLogo, setShowLogo] = useState(state.printPrefs.showLogo);
  const [showTafqeet, setShowTafqeet] = useState(state.printPrefs.showTafqeet);
  const [showSignatures, setShowSignatures] = useState(state.printPrefs.showSignatures);

  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [docData, setDocData] = useState<UniversalPrintData | null>(null);
  const sheetContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPaper(state.printPrefs.defaultPaper);
    setShowLogo(state.printPrefs.showLogo);
    setShowTafqeet(state.printPrefs.showTafqeet);
    setShowSignatures(state.printPrefs.showSignatures);
  }, [printRequest, state.printPrefs]);

  useEffect(() => {
    if (!printRequest || printRequest.kind !== 'DOC') {
      setDocData(null);
      setErr('');
      return;
    }
    setLoading(true);
    setErr('');
    apiRequest<UniversalPrintData>(`/api/print/${printRequest.docType}/${printRequest.docId}`)
      .then((d) => setDocData(d))
      .catch((e) => setErr(e instanceof Error ? e.message : 'تعذر تحميل بيانات المستند'))
      .finally(() => setLoading(false));
  }, [printRequest]);

  useModalEscape(Boolean(printRequest), closePrint);

  if (!printRequest) return null;

  const prefs = {
    showLogo,
    showTaxNo: state.printPrefs.showTaxNo,
    showTafqeet,
    showSignatures,
    footerNote: state.printPrefs.footerNote,
  };

  const printPortalTarget = document.getElementById('pm-print-root');

  const sheetNode =
    printRequest.kind === 'DOC' && docData ? (
      <PrintableDocumentSheet data={docData} paper={paper} prefs={prefs} />
    ) : printRequest.kind === 'REPORT' ? (
      <PrintableReportSheet report={printRequest.report} company={company} prefs={prefs} />
    ) : null;

  return (
    <>
      {printPortalTarget && sheetNode ? createPortal(sheetNode, printPortalTarget) : null}

      <div className="no-print fixed inset-0 z-50 flex flex-col bg-slate-950/75 backdrop-blur-sm">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-700 bg-slate-900 px-5 py-3 text-white">
          <div className="flex items-center gap-3">
            <Printer className="h-5 w-5 text-emerald-400" />
            <div>
              <div className="text-sm font-extrabold">
                {printRequest.kind === 'DOC'
                  ? `معاينة وطباعة مستند رسمي ${docData ? `(${docData.docNo})` : ''}`
                  : `معاينة وطباعة تقرير: ${printRequest.report.title}`}
              </div>
              <div className="text-[11px] text-slate-400">طباعة مستندية معزولة كاملة بدون واجهة البرنامج</div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {printRequest.kind === 'DOC' && (
              <div className="flex overflow-hidden rounded-lg border border-slate-700">
                {(['A4', 'A5', 'THERMAL'] as PaperSize[]).map((p) => (
                  <button
                    key={p}
                    onClick={() => setPaper(p)}
                    className={`px-2.5 py-1 font-bold ${paper === p ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}`}
                  >
                    {p === 'THERMAL' ? 'حراري 80mm' : p}
                  </button>
                ))}
              </div>
            )}

            <div className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1">
              <button onClick={() => setPreviewZoom((z) => Math.max(60, z - 10))} title="تصغير المعاينة">
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <span className="w-10 text-center font-mono font-bold">{previewZoom}%</span>
              <button onClick={() => setPreviewZoom((z) => Math.min(150, z + 10))} title="تكبير المعاينة">
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>

            <label className="flex items-center gap-1 cursor-pointer">
              <input type="checkbox" checked={showLogo} onChange={(e) => setShowLogo(e.target.checked)} />
              <span>الشعار</span>
            </label>
            {printRequest.kind === 'DOC' && (
              <>
                <label className="flex items-center gap-1 cursor-pointer">
                  <input type="checkbox" checked={showTafqeet} onChange={(e) => setShowTafqeet(e.target.checked)} />
                  <span>التفقيط</span>
                </label>
                <label className="flex items-center gap-1 cursor-pointer">
                  <input type="checkbox" checked={showSignatures} onChange={(e) => setShowSignatures(e.target.checked)} />
                  <span>التوقيعات</span>
                </label>
              </>
            )}

            {printRequest.kind === 'DOC' && printRequest.docType === 'SALES_INVOICE' && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => downloadBinary(`/api/sales-invoices/${printRequest.docId}/pdf`, `${docData?.docNo || printRequest.docId}.pdf`)}
              >
                <Download className="h-3.5 w-3.5" /> PDF
              </Button>
            )}

            <Button
              size="sm"
              variant="emerald"
              onClick={() => {
                const html = sheetContainerRef.current?.innerHTML;
                const docTitle =
                  printRequest.kind === 'DOC'
                    ? `${docData?.docTitle ?? 'مستند'} - ${docData?.docNo ?? ''}`
                    : printRequest.report.title;
                if (html) {
                  printIsolatedHtml(html, docTitle, printRequest.kind === 'DOC' ? paper : 'A4');
                } else {
                  window.print();
                }
              }}
              disabled={!sheetNode}
            >
              <Printer className="h-3.5 w-3.5" /> طباعة مستندية رسمية
            </Button>

            <button onClick={closePrint} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Paper Canvas Preview — clicking outside the sheet closes the print preview */}
        <div
          className="flex-1 overflow-auto p-6"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closePrint();
          }}
        >
          {loading ? (
            <div className="py-20 text-center text-sm font-bold text-white">جاري تجهيز المستند للطباعة...</div>
          ) : err ? (
            <div className="mx-auto max-w-md rounded-xl bg-rose-900/90 p-5 text-center text-sm font-bold text-white">{err}</div>
          ) : (
            <div
              ref={sheetContainerRef}
              className="mx-auto origin-top rounded-lg bg-white shadow-2xl transition-transform"
              style={{
                width: paper === 'THERMAL' && printRequest.kind === 'DOC' ? '82mm' : paper === 'A5' && printRequest.kind === 'DOC' ? '152mm' : '212mm',
                transform: `scale(${previewZoom / 100})`,
              }}
            >
              {sheetNode}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
