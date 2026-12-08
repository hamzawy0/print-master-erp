import React, { useState } from 'react';
import { formatMoney } from '@print-master/shared';
import { Download, Printer } from 'lucide-react';
import { downloadBinary } from '../lib/api.ts';
import { Button, Modal } from './ui.tsx';

export interface PrintableInvoice {
  id: number;
  doc_no: string;
  invoice_date: string;
  due_date: string;
  customer_name: string;
  customer_code?: string;
  customer_phone?: string;
  payment_mode: string;
  subtotal_minor: number;
  line_discount_minor: number;
  invoice_discount_minor: number;
  tax_minor: number;
  total_minor: number;
  paid_minor: number;
  remaining_minor: number;
  notes?: string;
  lines?: Array<{
    item_code: string;
    item_name: string;
    uom_name: string;
    qty_scaled: number;
    unit_price_minor: number;
    discount_minor: number;
    tax_minor: number;
    line_total_minor: number;
  }>;
}

export function PrintInvoiceModal({
  open,
  onClose,
  invoice,
  company,
}: {
  open: boolean;
  onClose: () => void;
  invoice: PrintableInvoice | null;
  company: {
    company_name?: string;
    press_name?: string;
    logo_path?: string | null;
    address?: string | null;
    phones_json?: string;
    email?: string | null;
    tax_reg_no?: string | null;
  } | null;
}) {
  const [template, setTemplate] = useState<'A4' | 'A5' | 'THERMAL'>('A4');
  if (!open || !invoice) return null;

  const widthClass =
    template === 'THERMAL' ? 'max-w-[320px] text-[11px]' : template === 'A5' ? 'max-w-xl text-xs' : 'max-w-4xl text-sm';

  return (
    <Modal open={open} onClose={onClose} title={`طباعة ومستند: ${invoice.doc_no}`} size="xl">
      <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
        <div className="flex gap-1.5">
          <Button size="sm" variant={template === 'A4' ? 'primary' : 'secondary'} onClick={() => setTemplate('A4')}>
            قالب A4 رسمي
          </Button>
          <Button size="sm" variant={template === 'A5' ? 'primary' : 'secondary'} onClick={() => setTemplate('A5')}>
            قالب A5 نصفي
          </Button>
          <Button size="sm" variant={template === 'THERMAL' ? 'primary' : 'secondary'} onClick={() => setTemplate('THERMAL')}>
            طباعة حرارية 80mm
          </Button>
        </div>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => downloadBinary(`/api/sales-invoices/${invoice.id}/pdf`, `${invoice.doc_no}.pdf`)}
          >
            <Download className="h-4 w-4" />
            تنزيل PDF
          </Button>
          <Button size="sm" onClick={() => window.print()}>
            <Printer className="h-4 w-4" />
            طباعة مباشرة
          </Button>
        </div>
      </div>

      <div className={`mx-auto rounded-lg border border-slate-300 bg-white p-6 text-slate-900 shadow-sm ${widthClass}`}>
        <div className="flex items-start justify-between border-b-2 border-slate-800 pb-4">
          <div className="flex items-center gap-3">
            {company?.logo_path && (
              <img src={company.logo_path} alt="Logo" className="h-14 w-14 rounded object-contain" />
            )}
            <div>
              <h2 className="text-lg font-extrabold">{company?.company_name ?? 'PRINT MASTER ERP'}</h2>
              <p className="text-xs text-slate-600">{company?.press_name}</p>
              <p className="text-[11px] text-slate-500">{company?.address}</p>
              {company?.tax_reg_no && (
                <p className="text-[11px] font-bold text-slate-700">الرقم الضريبي: {company.tax_reg_no}</p>
              )}
            </div>
          </div>
          <div className="text-left">
            <span className="inline-block rounded bg-slate-900 px-3 py-1 text-xs font-bold text-white">
              فاتورة مبيعات ضريبية
            </span>
            <p className="mt-1.5 font-mono text-sm font-extrabold">{invoice.doc_no}</p>
            <p className="text-[11px] text-slate-600">التاريخ: {invoice.invoice_date}</p>
            <p className="text-[11px] text-slate-600">الاستحقاق: {invoice.due_date}</p>
          </div>
        </div>

        <div className="my-4 grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 text-xs">
          <div>
            <span className="text-slate-500">العميل: </span>
            <span className="font-bold">{invoice.customer_name}</span>
          </div>
          <div>
            <span className="text-slate-500">الكود / الهاتف: </span>
            <span className="font-semibold">
              {invoice.customer_code} {invoice.customer_phone ? `— ${invoice.customer_phone}` : ''}
            </span>
          </div>
        </div>

        <table className="w-full border-collapse border border-slate-300 text-xs">
          <thead className="bg-slate-100">
            <tr>
              <th className="border border-slate-300 px-2 py-1.5 text-right">الصنف</th>
              <th className="border border-slate-300 px-2 py-1.5 text-center">الكمية</th>
              <th className="border border-slate-300 px-2 py-1.5 text-center">السعر</th>
              <th className="border border-slate-300 px-2 py-1.5 text-center">الخصم</th>
              <th className="border border-slate-300 px-2 py-1.5 text-center">الضريبة</th>
              <th className="border border-slate-300 px-2 py-1.5 text-left">الإجمالي</th>
            </tr>
          </thead>
          <tbody>
            {(invoice.lines ?? []).map((l, idx) => (
              <tr key={idx}>
                <td className="border border-slate-300 px-2 py-1.5">
                  <div className="font-semibold">{l.item_name}</div>
                  <div className="text-[10px] text-slate-500">{l.item_code}</div>
                </td>
                <td className="border border-slate-300 px-2 py-1.5 text-center">
                  {(l.qty_scaled / 1_000_000).toFixed(2)} {l.uom_name}
                </td>
                <td className="border border-slate-300 px-2 py-1.5 text-center">{formatMoney(l.unit_price_minor)}</td>
                <td className="border border-slate-300 px-2 py-1.5 text-center">{formatMoney(l.discount_minor)}</td>
                <td className="border border-slate-300 px-2 py-1.5 text-center">{formatMoney(l.tax_minor)}</td>
                <td className="border border-slate-300 px-2 py-1.5 text-left font-bold">
                  {formatMoney(l.line_total_minor)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="mt-4 flex justify-end">
          <div className="w-64 space-y-1.5 rounded-lg border border-slate-200 p-3 text-xs">
            <div className="flex justify-between">
              <span>الإجمالي الفرعي:</span>
              <span>{formatMoney(invoice.subtotal_minor)}</span>
            </div>
            <div className="flex justify-between">
              <span>إجمالي الخصومات:</span>
              <span>{formatMoney(invoice.line_discount_minor + invoice.invoice_discount_minor)}</span>
            </div>
            <div className="flex justify-between">
              <span>الضريبة:</span>
              <span>{formatMoney(invoice.tax_minor)}</span>
            </div>
            <div className="flex justify-between border-t border-slate-300 pt-1.5 text-sm font-extrabold">
              <span>الصافي المستحق:</span>
              <span>{formatMoney(invoice.total_minor)}</span>
            </div>
            <div className="flex justify-between text-emerald-700">
              <span>المدفوع:</span>
              <span>{formatMoney(invoice.paid_minor)}</span>
            </div>
            <div className="flex justify-between font-bold text-rose-700">
              <span>المتبقي:</span>
              <span>{formatMoney(invoice.remaining_minor)}</span>
            </div>
          </div>
        </div>

        {template !== 'THERMAL' && (
          <div className="mt-8 grid grid-cols-3 gap-4 border-t border-slate-200 pt-4 text-center text-xs text-slate-600">
            <div>توقيع المستلم / العميل</div>
            <div>أمين المخزن</div>
            <div>الاعتماد المالي / المبيعات</div>
          </div>
        )}
      </div>
    </Modal>
  );
}
