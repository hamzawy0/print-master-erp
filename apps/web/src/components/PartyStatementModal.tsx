import React, { useEffect, useRef, useState } from 'react';
import { formatMoney, formatQty } from '@print-master/shared';
import { FileSpreadsheet, FileText, Printer, RefreshCw } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { parseCompanyBranding } from '../lib/branding.ts';
import { printIsolatedHtml } from '../lib/isolatedPrint.ts';
import { Button, DateRangePresets, Input, Modal } from './ui.tsx';

interface StatementItem {
  itemName: string;
  qtyScaled: number;
  uomName: string;
  unitPriceMinor: number;
  lineTotalMinor: number;
}

interface StatementMovement {
  typeLabel: string;
  docType: string;
  docId: number;
  docNo: string;
  date: string;
  notes: string;
  debitMinor: number;
  creditMinor: number;
  runningBalanceMinor: number;
  items: StatementItem[];
}

interface PartyStatementPayload {
  kind: 'customer' | 'supplier';
  company?: { company_name?: string; press_name?: string; logo_path?: string | null; print_settings_json?: string | null };
  party: { id: number; code: string; name: string; phone: string | null };
  openingBalanceMinor: number;
  closingBalanceMinor: number;
  movements: StatementMovement[];
}

export function PartyStatementModal({
  target,
  onClose,
  onOpenDoc,
}: {
  target: { kind: 'customer' | 'supplier'; id: number; name?: string } | null;
  onClose: () => void;
  onOpenDoc?: (docType: string, docId: number, docNo: string) => void;
}) {
  const [data, setData] = useState<PartyStatementPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [fromDate, setFromDate] = useState(`${new Date().getFullYear()}-01-01`);
  const [toDate, setToDate] = useState(new Date().toISOString().slice(0, 10));
  const printableRef = useRef<HTMLDivElement>(null);

  const load = async (f = fromDate, t = toDate) => {
    if (!target) return;
    setLoading(true);
    try {
      const res = await apiRequest<PartyStatementPayload>(
        `/api/party-statement/${target.kind}/${target.id}?fromDate=${encodeURIComponent(f)}&toDate=${encodeURIComponent(t)}`
      );
      setData(res);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!target) {
      setData(null);
      return;
    }
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.kind, target?.id]);

  if (!target) return null;

  const isCust = target.kind === 'customer';
  const heading = isCust ? 'كشف حساب العميل' : 'كشف حساب المورد';

  const exportWord = () => {
    if (!printableRef.current || !data) return;
    const html = `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><style>body{font-family:Tahoma,Arial,sans-serif;direction:rtl}table{width:100%;border-collapse:collapse}th,td{border:1px solid #cbd5e1;padding:6px;text-align:right;font-size:12px}th{background:#f1f5f9}</style></head><body>${printableRef.current.innerHTML}</body></html>`;
    const blob = new Blob(['\ufeff' + html], { type: 'application/msword;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${heading}_${data.party.name}.doc`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportExcel = () => {
    if (!data) return;
    const header = ['نوع الحركة', 'رقم المستند', 'التاريخ', 'ملاحظات / الأصناف', isCust ? 'مدين (عليه)' : 'مدين (دفعنا له)', isCust ? 'دائن (له)' : 'دائن (اشترينا منه)', 'الرصيد التراكمي'];
    const rows: string[][] = [
      ['رصيد افتتاحي / سابق', '', fromDate, '', '0.00', '0.00', (data.openingBalanceMinor / 10000).toFixed(2)],
    ];
    for (const m of data.movements) {
      rows.push([
        m.typeLabel,
        m.docNo,
        m.date,
        m.notes,
        (m.debitMinor / 10000).toFixed(2),
        (m.creditMinor / 10000).toFixed(2),
        (m.runningBalanceMinor / 10000).toFixed(2),
      ]);
      for (const it of m.items) {
        rows.push([
          '',
          '',
          '',
          `↳ ${it.itemName} (الكمية: ${formatQty(it.qtyScaled, 2)} ${it.uomName})`,
          isCust ? (it.lineTotalMinor / 10000).toFixed(2) : '0.00',
          isCust ? '0.00' : (it.lineTotalMinor / 10000).toFixed(2),
          '',
        ]);
      }
    }
    const csv = '\ufeff' + [header, ...rows].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${heading}_${data.party.name}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePrint = () => {
    if (!printableRef.current || !data) return;
    printIsolatedHtml(printableRef.current.innerHTML, `${heading} - ${data.party.name}`, 'A4');
  };

  return (
    <Modal open onClose={onClose} title={`${heading}: ${data?.party.name ?? target.name ?? ''}`} size="xl">
      <div className="space-y-4 text-xs">
        {/* Date Filter Bar */}
        <div className="no-print space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-800/60">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <DateRangePresets
              onSelect={(f, t) => {
                setFromDate(f);
                setToDate(t);
                void load(f, t);
              }}
            />
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" variant="secondary" onClick={handlePrint}>
                <Printer className="h-3.5 w-3.5" /> طباعة
              </Button>
              <Button size="sm" variant="danger" onClick={handlePrint}>
                <FileText className="h-3.5 w-3.5" /> PDF
              </Button>
              <Button size="sm" variant="primary" onClick={exportWord}>
                <FileText className="h-3.5 w-3.5" /> Word
              </Button>
              <Button size="sm" variant="emerald" onClick={exportExcel}>
                <FileSpreadsheet className="h-3.5 w-3.5" /> Excel
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Input label="من تاريخ" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
            <Input label="إلى تاريخ" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
            <Button size="sm" onClick={() => void load(fromDate, toDate)}>
              <RefreshCw className="h-3.5 w-3.5" /> تحديث الكشف
            </Button>
          </div>
        </div>

        {loading && <div className="py-10 text-center text-slate-500">جاري تجهيز كشف الحساب التفصيلي...</div>}

        {!loading && data && (() => {
          const branding = parseCompanyBranding(data.company as Record<string, unknown> | undefined);
          const logoSrc = branding.showLogoOnPrint ? (branding.logoDataUrl || data.company?.logo_path || null) : null;
          return (
          <div ref={printableRef} className="space-y-4 rounded-xl bg-white p-4 text-slate-900">
            <div className="flex items-center justify-between gap-4 border-b-2 border-slate-900 pb-2">
              <div>
                <h2 className="text-xl font-black text-slate-900">{heading}</h2>
                {data.company?.company_name && (
                  <p className="text-xs font-bold text-slate-600">{data.company.company_name}</p>
                )}
                {branding.invoiceHeaderNote && (
                  <p className="text-[11px] text-slate-500">{branding.invoiceHeaderNote}</p>
                )}
              </div>
              <div className="flex items-center gap-3">
                <span className="text-xs font-bold text-slate-500">
                  الفترة: {fromDate} إلى {toDate}
                </span>
                {logoSrc && (
                  <img
                    src={logoSrc}
                    alt="شعار الشركة"
                    className="h-14 w-14 rounded-lg border border-slate-200 bg-white object-contain p-1"
                  />
                )}
              </div>
            </div>

            {/* Dark Slate Summary Banner (matching user's reference screenshots) */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-800 px-5 py-3.5 text-white shadow">
              <div className="text-base font-extrabold">
                {isCust ? 'كشف حساب تفصيلي للعميل:' : 'كشف حساب تفصيلي للمورد:'} {data.party.name}
                <span className="mr-2 font-mono text-xs text-slate-300">({data.party.code})</span>
              </div>
              <div className="text-base font-black">
                الرصيد الفعلي:{' '}
                <span className={`font-mono ${data.closingBalanceMinor >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {formatMoney(data.closingBalanceMinor)}
                </span>
              </div>
            </div>

            {/* Detailed Table with Opening Row + Indented Sub-Item Rows */}
            <div className="overflow-x-auto rounded-lg border border-slate-300">
              <table className="w-full border-collapse text-right text-xs">
                <thead>
                  <tr className="bg-slate-100 text-slate-800">
                    <th className="border border-slate-300 px-3 py-2.5 font-extrabold">نوع الحركة</th>
                    <th className="border border-slate-300 px-3 py-2.5 font-extrabold">رقم المستند</th>
                    <th className="border border-slate-300 px-3 py-2.5 font-extrabold">التاريخ</th>
                    <th className="border border-slate-300 px-3 py-2.5 font-extrabold">ملاحظات / تفاصيل الأصناف</th>
                    <th className="border border-slate-300 px-3 py-2.5 font-extrabold">
                      {isCust ? 'مدين (عليه)' : 'مدين (دفعنا له)'}
                    </th>
                    <th className="border border-slate-300 px-3 py-2.5 font-extrabold">
                      {isCust ? 'دائن (له)' : 'دائن (اشترينا منه)'}
                    </th>
                    <th className="border border-slate-300 px-3 py-2.5 font-extrabold">
                      {isCust ? 'الرصيد التراكمي' : 'الرصيد (له)'}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {/* Opening Balance Row */}
                  <tr className="bg-slate-600 font-bold text-white">
                    <td className="border border-slate-400 px-3 py-2" colSpan={4}>
                      رصيد افتتاحي / سابق
                    </td>
                    <td className="border border-slate-400 px-3 py-2 font-mono">0.00</td>
                    <td className="border border-slate-400 px-3 py-2 font-mono">0.00</td>
                    <td className="border border-slate-400 px-3 py-2 font-mono">{formatMoney(data.openingBalanceMinor)}</td>
                  </tr>

                  {data.movements.map((m, idx) => (
                    <React.Fragment key={idx}>
                      <tr className="bg-slate-50/70 font-bold">
                        <td className="border border-slate-300 px-3 py-2">{m.typeLabel}</td>
                        <td className="border border-slate-300 px-3 py-2 font-mono">
                          {onOpenDoc ? (
                            <button
                              type="button"
                              onClick={() => onOpenDoc(m.docType, m.docId, m.docNo)}
                              className="font-bold text-sky-600 hover:underline"
                            >
                              {m.docNo}
                            </button>
                          ) : (
                            m.docNo
                          )}
                        </td>
                        <td className="border border-slate-300 px-3 py-2 font-mono">{m.date}</td>
                        <td className="border border-slate-300 px-3 py-2">{m.notes}</td>
                        <td className="border border-slate-300 px-3 py-2 font-mono text-rose-600">
                          {formatMoney(m.debitMinor)}
                        </td>
                        <td className="border border-slate-300 px-3 py-2 font-mono text-emerald-600">
                          {formatMoney(m.creditMinor)}
                        </td>
                        <td
                          className={`border border-slate-300 px-3 py-2 font-mono font-extrabold ${
                            m.runningBalanceMinor >= 0 ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {formatMoney(m.runningBalanceMinor)}
                        </td>
                      </tr>

                      {/* Indented Line Items Sub-Rows (matching Screenshots 9 & 10) */}
                      {m.items.map((it, j) => (
                        <tr key={`${idx}-it-${j}`} className="bg-white text-[11px] text-slate-600">
                          <td className="border border-slate-200 px-3 py-1.5" colSpan={3} />
                          <td className="border border-slate-200 px-3 py-1.5">
                            ↳ {it.itemName} (الكمية: {formatQty(it.qtyScaled, 2)} {it.uomName} × {formatMoney(it.unitPriceMinor)})
                          </td>
                          <td className="border border-slate-200 px-3 py-1.5 font-mono">
                            {isCust ? formatMoney(it.lineTotalMinor) : '0.00'}
                          </td>
                          <td className="border border-slate-200 px-3 py-1.5 font-mono">
                            {isCust ? '0.00' : formatMoney(it.lineTotalMinor)}
                          </td>
                          <td className="border border-slate-200 px-3 py-1.5" />
                        </tr>
                      ))}
                    </React.Fragment>
                  ))}

                  {data.movements.length === 0 && (
                    <tr>
                      <td colSpan={7} className="border border-slate-300 py-6 text-center text-slate-400">
                        لا توجد حركات مسجلة خلال الفترة المختارة
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {branding.showStampOnPrint && branding.stampDataUrl && (
              <div className="flex justify-end pt-2">
                <div className="text-center">
                  <img
                    src={branding.stampDataUrl}
                    alt="ختم وتوقيع الشركة"
                    className="mx-auto h-20 w-auto max-w-[150px] object-contain"
                  />
                  <div className="mt-1 text-[10px] font-bold text-slate-500">الختم والتوقيع المعتمد</div>
                </div>
              </div>
            )}
          </div>
          );
        })()}
      </div>
    </Modal>
  );
}
