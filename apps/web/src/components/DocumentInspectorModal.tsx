import React, { useEffect, useState } from 'react';
import { formatMoney, formatQty } from '@print-master/shared';
import { AlertTriangle, BookOpen, Link2, Package, Printer } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useCustomization } from '../lib/customization.tsx';
import { Button, Modal, StatusBadge } from './ui.tsx';

interface DocDetailsResponse {
  docType: string;
  docId: number;
  cycleWarning: string;
  journalLines: Array<{
    id: number;
    entry_no: string;
    posting_date: string;
    status: string;
    account_code: string;
    account_name: string;
    debit_minor: number;
    credit_minor: number;
    line_description: string;
  }>;
  stockLines: Array<{
    id: number;
    stock_transaction_id: number;
    stock_doc_no: string;
    stock_doc_type: string;
    warehouse_name: string;
    item_code: string;
    item_name: string;
    uom_name: string;
    movement_dir: string;
    qty_uom_scaled: number;
    total_cost_minor: number;
  }>;
  linkedDocs: Array<{
    docType: string;
    docId: number;
    docNo: string;
    date: string;
    amountMinor: number;
    status: string;
  }>;
}

export function DocumentInspectorModal({
  target,
  onClose,
}: {
  target: { docType: string; docId: number; docNo: string; status?: string; extraActions?: React.ReactNode } | null;
  onClose: () => void;
}) {
  const { openDocPrint } = useCustomization();
  const [data, setData] = useState<DocDetailsResponse | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!target) {
      setData(null);
      return;
    }
    setLoading(true);
    apiRequest<DocDetailsResponse>(`/api/documents/${target.docType}/${target.docId}/details`)
      .then(setData)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [target]);

  if (!target) return null;

  return (
    <Modal open={Boolean(target)} onClose={onClose} title={`تفاصيل وحركات المستند: ${target.docNo}`} size="xl">
      {loading ? (
        <div className="py-10 text-center text-xs text-slate-500">جاري تحميل كافة الارتباطات والقيود وحركات المخزون...</div>
      ) : data ? (
        <div className="space-y-4 text-xs">
          {/* Cycle Warning Banner */}
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div>
              <div className="font-bold">تنبيه سلامة الدورة المستندية والمحاسبية</div>
              <p className="mt-0.5 leading-relaxed">{data.cycleWarning}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-bold">الحالة الحالية:</span>
              {target.status && <StatusBadge status={target.status} />}
            </div>
            <div className="flex flex-wrap gap-2">
              {target.extraActions}
              <Button size="sm" variant="emerald" onClick={() => openDocPrint(target.docType, target.docId)}>
                <Printer className="h-3.5 w-3.5" /> طباعة المستند الرسمي
              </Button>
            </div>
          </div>

          {/* Linked Downstream Documents */}
          {data.linkedDocs.length > 0 && (
            <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <h4 className="mb-2 flex items-center gap-1.5 font-bold text-indigo-600">
                <Link2 className="h-4 w-4" /> مستندات مرتبطة في الدورة المستندية ({data.linkedDocs.length})
              </h4>
              <div className="divide-y dark:divide-slate-800">
                {data.linkedDocs.map((ld, i) => (
                  <div key={i} className="flex items-center justify-between py-1.5">
                    <span>
                      <strong>{ld.docNo}</strong> ({ld.docType}) — {ld.date}
                    </span>
                    <div className="flex items-center gap-2">
                      {ld.amountMinor > 0 && <span className="font-mono font-bold">{formatMoney(ld.amountMinor)}</span>}
                      <StatusBadge status={ld.status} />
                      <Button size="sm" variant="ghost" onClick={() => openDocPrint(ld.docType, ld.docId)}>
                        <Printer className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Accounting Journal Lines */}
          <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <h4 className="mb-2 flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-200">
              <BookOpen className="h-4 w-4 text-emerald-600" /> الأثر المحاسبي (القيود اليومية المولّدة)
            </h4>
            {data.journalLines.length === 0 ? (
              <p className="text-slate-400">لا توجد قيود يومية مرتبطة بهذا المستند (قد يكون مسودة غير مرحلة)</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-[11px]">
                  <thead className="bg-slate-100 dark:bg-slate-800">
                    <tr>
                      <th className="p-2">القيد</th>
                      <th className="p-2">الحساب</th>
                      <th className="p-2">البيان</th>
                      <th className="p-2">مدين</th>
                      <th className="p-2">دائن</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.journalLines.map((jl, idx) => (
                      <tr key={idx} className="border-t dark:border-slate-800">
                        <td className="p-2 font-mono">{jl.entry_no}</td>
                        <td className="p-2 font-bold">{jl.account_code} - {jl.account_name}</td>
                        <td className="p-2">{jl.line_description}</td>
                        <td className="p-2 font-mono text-emerald-600">{jl.debit_minor > 0 ? formatMoney(jl.debit_minor) : '—'}</td>
                        <td className="p-2 font-mono text-rose-600">{jl.credit_minor > 0 ? formatMoney(jl.credit_minor) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Stock Movements */}
          {data.stockLines.length > 0 && (
            <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <h4 className="mb-2 flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-200">
                <Package className="h-4 w-4 text-sky-600" /> الأثر المخزني (حركات المخازن والتكلفة)
              </h4>
              <div className="overflow-x-auto">
                <table className="w-full text-right text-[11px]">
                  <thead className="bg-slate-100 dark:bg-slate-800">
                    <tr>
                      <th className="p-2">الإذن</th>
                      <th className="p-2">المخزن</th>
                      <th className="p-2">الصنف</th>
                      <th className="p-2">الاتجاه</th>
                      <th className="p-2">الكمية</th>
                      <th className="p-2">التكلفة</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.stockLines.map((sl, idx) => (
                      <tr key={idx} className="border-t dark:border-slate-800">
                        <td className="p-2 font-mono">{sl.stock_doc_no}</td>
                        <td className="p-2">{sl.warehouse_name}</td>
                        <td className="p-2 font-bold">{sl.item_name}</td>
                        <td className="p-2">{sl.movement_dir === 'IN' ? 'وارد +' : 'منصرف -'}</td>
                        <td className="p-2 font-mono">{formatQty(sl.qty_uom_scaled, 2)} {sl.uom_name}</td>
                        <td className="p-2 font-mono">{formatMoney(sl.total_cost_minor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </Modal>
  );
}
