import React, { useEffect, useState } from 'react';
import { formatMoney } from '@print-master/shared';
import { Edit3, Eye, FileText, Plus, Printer, RotateCcw, Trash2, UserPlus, XCircle } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useCustomization } from '../lib/customization.tsx';
import { DocumentInspectorModal } from '../components/DocumentInspectorModal.tsx';
import { EnterpriseTable } from '../components/EnterpriseTable.tsx';
import { ReportRunnerModal, type ReportRef } from '../components/ReportRunnerModal.tsx';
import { Button, Card, Input, Modal, Select, StatusBadge, Tabs } from '../components/ui.tsx';

export function PurchasingPage({ onToast }: { onToast: (msg: string, type?: 'ok' | 'err') => void }) {
  const { openDocPrint, openReportPrint, consumePendingAction } = useCustomization();
  const [activeReport, setActiveReport] = useState<ReportRef | null>(null);

  const [tab, setTab] = useState<'invoices' | 'orders' | 'rfqs' | 'returns' | 'suppliers'>('invoices');
  const [invoices, setInvoices] = useState<Array<Record<string, unknown>>>([]);
  const [orders, setOrders] = useState<Array<Record<string, unknown>>>([]);
  const [rfqs, setRfqs] = useState<Array<Record<string, unknown>>>([]);
  const [returns, setReturns] = useState<Array<Record<string, unknown>>>([]);
  const [suppliers, setSuppliers] = useState<Array<Record<string, unknown>>>([]);

  const [items, setItems] = useState<Array<{ id: number; code: string; name: string; base_uom_id: number; tax_rule_id: number | null }>>([]);
  const [warehouses, setWarehouses] = useState<Array<{ id: number; name: string; warehouse_type: string }>>([]);
  const [uoms, setUoms] = useState<Array<{ id: number; name_ar: string }>>([]);
  const [taxes, setTaxes] = useState<Array<{ id: number; name: string; rate_pct_scaled: number }>>([]);
  const [treasuries, setTreasuries] = useState<Array<{ id: number; name: string }>>([]);

  // New Purchase Invoice
  const [showInv, setShowInv] = useState(false);
  const [supId, setSupId] = useState('');
  const [supInvNo, setSupInvNo] = useState('');
  const [whId, setWhId] = useState('');
  const [payMode, setPayMode] = useState<'CREDIT' | 'CASH' | 'PARTIAL'>('CREDIT');
  const [trId, setTrId] = useState('');
  const [paidAmt, setPaidAmt] = useState('0');
  const [lineItem, setLineItem] = useState('');
  const [lineUom, setLineUom] = useState('');
  const [lineQty, setLineQty] = useState('1');
  const [linePrice, setLinePrice] = useState('0');
  const [lineTax, setLineTax] = useState('');
  const [ackDup, setAckDup] = useState(false);

  // Create / Edit Supplier
  const [showSup, setShowSup] = useState(false);
  const [editingSupId, setEditingSupId] = useState<number | null>(null);
  const [supForm, setSupForm] = useState({ name: '', phone: '', address: '', taxRegNo: '', creditPeriodDays: '30', creditLimit: '0' });

  // Quick Supplier inline in Purchase Invoice + Supplier Statement + Inspector + Cancel
  const [showQuickSup, setShowQuickSup] = useState(false);
  const [quickSup, setQuickSup] = useState({ name: '', phone: '', creditPeriodDays: '30' });
  const [stmtModal, setStmtModal] = useState<{
    supplier: Record<string, unknown>;
    ledger: {
      openingBalanceMinor: number;
      closingBalanceMinor: number;
      totalDebitMinor: number;
      totalCreditMinor: number;
      rows: Array<Record<string, unknown>>;
    };
    invoices: Array<Record<string, unknown>>;
    returns: Array<Record<string, unknown>>;
    payments: Array<Record<string, unknown>>;
    aging: { d0_30: number; d31_60: number; d61_90: number; d90_plus: number };
  } | null>(null);
  const [stmtTab, setStmtTab] = useState<'ledger' | 'invoices' | 'returns'>('ledger');
  const [stmtFrom, setStmtFrom] = useState(`${new Date().getFullYear()}-01-01`);
  const [stmtTo, setStmtTo] = useState(new Date().toISOString().slice(0, 10));
  const [inspectDoc, setInspectDoc] = useState<{ docType: string; docId: number; docNo: string; status?: string } | null>(null);
  const [cancelPurModal, setCancelPurModal] = useState<{
    docId: number;
    docNo: string;
    preview: Record<string, unknown>;
    reason: string;
    confirm1: boolean;
    confirm2: boolean;
    mgrPwd: string;
  } | null>(null);

  // Draft Purchase Invoice Full Edit + Controlled Amendment on Posted Purchase Invoice
  const [draftPurEdit, setDraftPurEdit] = useState<{
    id: number;
    docNo: string;
    supplierId: string;
    supplierInvoiceNo: string;
    warehouseId: string;
    paymentMode: 'CREDIT' | 'CASH' | 'PARTIAL';
    paidAmount: string;
    notes: string;
    itemId: string;
    uomId: string;
    qty: string;
    unitPrice: string;
    taxRuleId: string;
  } | null>(null);

  const [amendPurModal, setAmendPurModal] = useState<{
    originalInvoiceId: number;
    origDocNo: string;
    supplierId: string;
    supplierInvoiceNo: string;
    warehouseId: string;
    itemId: string;
    uomId: string;
    qty: string;
    unitPrice: string;
    taxRuleId: string;
    reason: string;
    confirm1: boolean;
    confirm2: boolean;
    mgrPwd: string;
  } | null>(null);

  // Purchase Return (linked optionally to a Purchase Invoice)
  const [showRet, setShowRet] = useState(false);
  const [retForm, setRetForm] = useState({
    purchaseInvoiceId: '',
    supplierId: '',
    warehouseId: '',
    itemId: '',
    uomId: '',
    qty: '1',
    unitPrice: '0',
    reason: '',
  });

  const loadAll = async () => {
    const [invs, ords, rq, rets, sups, itms, whs, um, tx, trs] = await Promise.all([
      apiRequest<Array<Record<string, unknown>>>('/api/purchase-invoices'),
      apiRequest<Array<Record<string, unknown>>>('/api/purchase-orders'),
      apiRequest<Array<Record<string, unknown>>>('/api/rfqs'),
      apiRequest<Array<Record<string, unknown>>>('/api/purchase-returns'),
      apiRequest<Array<Record<string, unknown>>>('/api/suppliers'),
      apiRequest<typeof items>('/api/items'),
      apiRequest<typeof warehouses>('/api/warehouses'),
      apiRequest<typeof uoms>('/api/uoms'),
      apiRequest<typeof taxes>('/api/tax-rules'),
      apiRequest<typeof treasuries>('/api/treasuries'),
    ]);
    setInvoices(invs);
    setOrders(ords);
    setRfqs(rq);
    setReturns(rets);
    setSuppliers(sups);
    setItems(itms);
    setWarehouses(whs);
    setUoms(um);
    setTaxes(tx);
    setTreasuries(trs);
    const raw = whs.find((w) => w.warehouse_type === 'RAW_MATERIALS') ?? whs[0];
    if (raw && !whId) setWhId(String(raw.id));
    if (raw && !retForm.warehouseId) setRetForm((p) => ({ ...p, warehouseId: String(raw.id) }));
    if (trs[0] && !trId) setTrId(String(trs[0].id));
  };

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    if (consumePendingAction('new_purchase')) setShowInv(true);
  });

  const openSupplierStatement = async (id: number, from = stmtFrom, to = stmtTo) => {
    const st = await apiRequest<NonNullable<typeof stmtModal>>(
      `/api/suppliers/${id}/statement?fromDate=${encodeURIComponent(from)}&toDate=${encodeURIComponent(to)}`
    );
    setStmtTab('ledger');
    setStmtModal(st);
  };

  const handleQuickAddSupplier = async () => {
    if (!quickSup.name.trim()) {
      onToast('أدخل اسم المورد أولًا', 'err');
      return;
    }
    try {
      const created = await apiRequest<{ id: number; code: string }>('/api/suppliers', {
        method: 'POST',
        body: {
          name: quickSup.name.trim(),
          phone: quickSup.phone.trim() || undefined,
          creditPeriodDays: Number(quickSup.creditPeriodDays || 30),
        },
      });
      await loadAll();
      setSupId(String(created.id));
      setShowQuickSup(false);
      setQuickSup({ name: '', phone: '', creditPeriodDays: '30' });
      onToast(`تم إضافة المورد (${created.code}) وتحديده تلقائيًا بالفاتورة`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر إضافة المورد', 'err');
    }
  };

  const handleOpenCancelPurchase = async (inv: Record<string, unknown>) => {
    try {
      const preview = await apiRequest<Record<string, unknown>>('/api/documents/preview-reversal', {
        method: 'POST',
        body: { docType: 'PURCHASE_INVOICE', docId: Number(inv.id) },
      });
      setCancelPurModal({
        docId: Number(inv.id),
        docNo: String(inv.doc_no),
        preview,
        reason: '',
        confirm1: false,
        confirm2: false,
        mgrPwd: '',
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر معاينة إلغاء الفاتورة', 'err');
    }
  };

  const openReturnForPurchaseInvoice = (inv: Record<string, unknown>) => {
    const lines = (inv.lines as Array<Record<string, unknown>>) ?? [];
    const first = lines[0];
    setRetForm({
      purchaseInvoiceId: String(inv.id),
      supplierId: String(inv.supplier_id),
      warehouseId: String(inv.warehouse_id),
      itemId: first ? String(first.item_id) : '',
      uomId: first ? String(first.uom_id) : '',
      qty: first ? String(Number(first.qty_scaled ?? 0) / 1_000_000) : '1',
      unitPrice: first ? String(Number(first.unit_price_minor ?? 0) / 10000) : '0',
      reason: `مرتجع على فاتورة ${String(inv.doc_no)}`,
    });
    setShowRet(true);
  };

  const submitPurchaseInvoice = async (e: React.FormEvent, asDraft = false) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{ docNo: string }>('/api/purchase-invoices', {
        method: 'POST',
        body: {
          supplierId: Number(supId),
          supplierInvoiceNo: supInvNo || undefined,
          warehouseId: Number(whId),
          paymentMode: payMode,
          treasuryId: trId ? Number(trId) : null,
          paidAmount: Number(paidAmt || 0),
          ackDuplicateWarning: ackDup,
          postImmediately: !asDraft,
          lines: [
            {
              itemId: Number(lineItem),
              uomId: Number(lineUom),
              qty: Number(lineQty),
              unitPrice: Number(linePrice),
              taxRuleId: lineTax ? Number(lineTax) : null,
            },
          ],
        },
      });
      onToast(`تم تسجيل فاتورة المشتريات ${res.docNo}`);
      setShowInv(false);
      setAckDup(false);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'فشل تسجيل فاتورة المشتريات', 'err');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          active={tab}
          onChange={(id) => setTab(id as typeof tab)}
          tabs={[
            { id: 'invoices', label: 'فواتير المشتريات', count: invoices.length },
            { id: 'orders', label: 'أوامر الشراء', count: orders.length },
            { id: 'rfqs', label: 'طلبات عروض الأسعار', count: rfqs.length },
            { id: 'returns', label: 'مردودات المشتريات', count: returns.length },
            { id: 'suppliers', label: 'الموردون', count: suppliers.length },
          ]}
        />
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setEditingSupId(null);
              setSupForm({ name: '', phone: '', address: '', taxRegNo: '', creditPeriodDays: '30', creditLimit: '0' });
              setShowSup(true);
            }}
          >
            <Plus className="h-4 w-4" /> مورد جديد
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setShowRet(true)}><RotateCcw className="h-4 w-4" /> مردود مشتريات</Button>
          <Button size="sm" onClick={() => setShowInv(true)}><Plus className="h-4 w-4" /> فاتورة مشتريات</Button>
        </div>
      </div>

      {tab === 'invoices' && (
        <Card title="فواتير المشتريات (طباعة + مرتجع مباشر + حماية تكرار فاتورة المورد)">
          <EnterpriseTable
            screenCode="purchase_invoices"
            title="فواتير المشتريات"
            rows={invoices}
            columns={[
              { key: 'doc_no', label: 'رقم المستند' },
              { key: 'supplier_invoice_no', label: 'فاتورة المورد' },
              { key: 'invoice_date', label: 'التاريخ' },
              {
                key: 'supplier_name',
                label: 'المورد',
                render: (r) => (
                  <button
                    onClick={() =>
                      setActiveReport({
                        code: 'supplier_360',
                        title: `كشف حساب وفواتير المورد: ${String(r.supplier_name)}`,
                        params: { supplierId: Number(r.supplier_id) },
                      })
                    }
                    className="font-bold text-indigo-600 hover:underline dark:text-indigo-400 text-right"
                  >
                    {String(r.supplier_name)}
                  </button>
                ),
              },
              { key: 'warehouse_name', label: 'المخزن المستلم' },
              { key: 'total_minor', label: 'الإجمالي', render: (r) => formatMoney(Number(r.total_minor)) },
              { key: 'paid_minor', label: 'المدفوع', render: (r) => formatMoney(Number(r.paid_minor)) },
              { key: 'remaining_minor', label: 'المتبقي', render: (r) => formatMoney(Number(r.remaining_minor)) },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
              {
                key: 'actions',
                label: 'إجراءات',
                render: (r) => (
                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setInspectDoc({ docType: 'PURCHASE_INVOICE', docId: Number(r.id), docNo: String(r.doc_no), status: String(r.status) })}
                      title="تفاصيل الدورة المستندية والقيود والمخزون"
                    >
                      <Eye className="h-3.5 w-3.5 text-sky-600" />
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => openDocPrint('PURCHASE_INVOICE', Number(r.id))} title="طباعة الفاتورة">
                      <Printer className="h-3.5 w-3.5" /> طباعة
                    </Button>
                    {r.status === 'POSTED' && (
                      <>
                        <Button size="sm" variant="secondary" onClick={() => openReturnForPurchaseInvoice(r)} title="مرتجع على الفاتورة">
                          <RotateCcw className="h-3.5 w-3.5 text-amber-600" /> مرتجع
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            const lines = (r.lines as Array<Record<string, unknown>>) ?? [];
                            const f = lines[0];
                            setAmendPurModal({
                              originalInvoiceId: Number(r.id),
                              origDocNo: String(r.doc_no),
                              supplierId: String(r.supplier_id),
                              supplierInvoiceNo: String(r.supplier_invoice_no ?? ''),
                              warehouseId: String(r.warehouse_id),
                              itemId: f ? String(f.item_id) : '',
                              uomId: f ? String(f.uom_id) : '',
                              qty: f ? String(Number(f.qty_scaled ?? 0) / 1_000_000) : '1',
                              unitPrice: f ? String(Number(f.unit_price_minor ?? 0) / 10000) : '0',
                              taxRuleId: f?.tax_rule_id ? String(f.tax_rule_id) : '',
                              reason: '',
                              confirm1: false,
                              confirm2: false,
                              mgrPwd: '',
                            });
                          }}
                          title="تعديل موثق (عكس وإعادة إصدار)"
                        >
                          <Edit3 className="h-3.5 w-3.5 text-indigo-600" />
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => void handleOpenCancelPurchase(r)} title="إلغاء محاسبي وعكس القيود">
                          <XCircle className="h-3.5 w-3.5 text-rose-600" />
                        </Button>
                      </>
                    )}
                    {r.status === 'DRAFT' && (
                      <>
                        <Button
                          size="sm"
                          variant="emerald"
                          onClick={async () => {
                            await apiRequest(`/api/purchase-invoices/${r.id}/post`, { method: 'POST', body: {} });
                            onToast('تم اعتماد وترحيل فاتورة المشتريات');
                            await loadAll();
                          }}
                        >
                          ترحيل
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            const lines = (r.lines as Array<Record<string, unknown>>) ?? [];
                            const f = lines[0];
                            setDraftPurEdit({
                              id: Number(r.id),
                              docNo: String(r.doc_no),
                              supplierId: String(r.supplier_id),
                              supplierInvoiceNo: String(r.supplier_invoice_no ?? ''),
                              warehouseId: String(r.warehouse_id),
                              paymentMode: (String(r.payment_mode || 'CREDIT') as 'CREDIT' | 'CASH' | 'PARTIAL'),
                              paidAmount: String(Number(r.paid_minor ?? 0) / 10000),
                              notes: String(r.notes ?? ''),
                              itemId: f ? String(f.item_id) : '',
                              uomId: f ? String(f.uom_id) : '',
                              qty: f ? String(Number(f.qty_scaled ?? 0) / 1_000_000) : '1',
                              unitPrice: f ? String(Number(f.unit_price_minor ?? 0) / 10000) : '0',
                              taxRuleId: f?.tax_rule_id ? String(f.tax_rule_id) : '',
                            });
                          }}
                          title="تعديل المسودة"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={async () => {
                            if (!window.confirm('تحذير: سيتم حذف مسودة فاتورة المشتريات نهائيًا. هل تريد المتابعة؟')) return;
                            await apiRequest(`/api/purchase-invoices/${r.id}`, { method: 'DELETE' });
                            onToast('تم حذف المسودة');
                            await loadAll();
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </>
                    )}
                  </div>
                ),
              },
            ]}
          />
        </Card>
      )}

      {tab === 'orders' && (
        <Card title="أوامر الشراء">
          <EnterpriseTable
            screenCode="purchase_orders"
            title="أوامر الشراء"
            rows={orders}
            columns={[
              { key: 'doc_no', label: 'رقم الأمر' },
              { key: 'order_date', label: 'التاريخ' },
              { key: 'supplier_name', label: 'المورد' },
              { key: 'total_minor', label: 'الإجمالي', render: (r) => formatMoney(Number(r.total_minor)) },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
            ]}
          />
        </Card>
      )}

      {tab === 'rfqs' && (
        <Card title="طلبات عروض الأسعار ومقارنة الموردين">
          <EnterpriseTable
            screenCode="rfqs"
            title="عروض أسعار الموردين"
            rows={rfqs}
            columns={[
              { key: 'doc_no', label: 'رقم الطلب' },
              { key: 'rfq_date', label: 'التاريخ' },
              { key: 'notes', label: 'ملاحظات' },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
            ]}
          />
        </Card>
      )}

      {tab === 'returns' && (
        <Card title="مردودات المشتريات">
          <EnterpriseTable
            screenCode="purchase_returns"
            title="مردودات المشتريات"
            rows={returns}
            columns={[
              { key: 'doc_no', label: 'رقم المرتجع' },
              { key: 'return_date', label: 'التاريخ' },
              { key: 'supplier_name', label: 'المورد' },
              { key: 'total_minor', label: 'الإجمالي', render: (r) => formatMoney(Number(r.total_minor)) },
              { key: 'reason', label: 'السبب' },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
              {
                key: 'actions',
                label: 'طباعة',
                render: (r) => (
                  <Button size="sm" variant="secondary" onClick={() => openDocPrint('PURCHASE_RETURN', Number(r.id))}>
                    <Printer className="h-3.5 w-3.5" /> طباعة إشعار المرتجع
                  </Button>
                ),
              },
            ]}
          />
        </Card>
      )}

      {tab === 'suppliers' && (
        <Card title="دليل الموردين وكشوف الحساب (تعديل وحذف وأرشفة)">
          <EnterpriseTable
            screenCode="suppliers"
            title="الموردون"
            rows={suppliers}
            columns={[
              { key: 'code', label: 'الكود' },
              { key: 'name', label: 'اسم المورد' },
              { key: 'phone', label: 'الهاتف' },
              { key: 'credit_period_days', label: 'فترة الائتمان' },
              { key: 'current_balance_minor', label: 'الرصيد المستحق للمورد', render: (r) => formatMoney(Number(r.current_balance_minor)) },
              { key: 'total_purchases_minor', label: 'إجمالي المشتريات', render: (r) => formatMoney(Number(r.total_purchases_minor)) },
              {
                key: 'actions',
                label: 'إجراءات',
                render: (r) => (
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      variant="emerald"
                      onClick={() => void openSupplierStatement(Number(r.id))}
                    >
                      <FileText className="h-3.5 w-3.5" /> كشف الحساب والفواتير
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setEditingSupId(Number(r.id));
                        setSupForm({
                          name: String(r.name),
                          phone: String(r.phone ?? ''),
                          address: String(r.address ?? ''),
                          taxRegNo: String(r.tax_reg_no ?? ''),
                          creditPeriodDays: String(r.credit_period_days ?? 30),
                          creditLimit: String(Number(r.credit_limit_minor ?? 0) / 10000),
                        });
                        setShowSup(true);
                      }}
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={async () => {
                        if (!window.confirm(`حذف/أرشفة المورد ${String(r.name)}؟`)) return;
                        const res = await apiRequest<{ mode: string }>(`/api/suppliers/${r.id}`, { method: 'DELETE' });
                        onToast(res.mode === 'DELETED' ? 'تم حذف المورد نهائيًا' : 'تمت أرشفة المورد لوجود فواتير مرتبطة');
                        await loadAll();
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ),
              },
            ]}
          />
        </Card>
      )}

      {/* New Purchase Invoice Modal */}
      <Modal open={showInv} onClose={() => setShowInv(false)} title="تسجيل فاتورة مشتريات">
        <form onSubmit={(e) => submitPurchaseInvoice(e, false)} className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">المورد *</span>
                <button
                  type="button"
                  onClick={() => setShowQuickSup((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:text-indigo-300"
                >
                  <UserPlus className="h-3 w-3" /> {showQuickSup ? 'إغلاق السريع' : '+ مورد سريع'}
                </button>
              </div>
              <Select value={supId} onChange={(e) => setSupId(e.target.value)} required>
                <option value="">اختر المورد...</option>
                {suppliers.map((s) => <option key={String(s.id)} value={String(s.id)}>{String(s.name)}</option>)}
              </Select>
            </div>
            <Input label="رقم فاتورة المورد (يمنع التكرار)" value={supInvNo} onChange={(e) => setSupInvNo(e.target.value)} />
            {showQuickSup && (
              <div className="md:col-span-2 space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 dark:border-indigo-900/50 dark:bg-indigo-950/30">
                <div className="text-xs font-bold text-indigo-800 dark:text-indigo-200">إضافة مورد سريع واختياره مباشرة بالفاتورة</div>
                <div className="grid gap-2 md:grid-cols-3">
                  <Input label="اسم المورد *" value={quickSup.name} onChange={(e) => setQuickSup({ ...quickSup, name: e.target.value })} placeholder="مثال: شركة النيل للورق" />
                  <Input label="الهاتف" value={quickSup.phone} onChange={(e) => setQuickSup({ ...quickSup, phone: e.target.value })} />
                  <div className="flex items-end gap-2">
                    <Input label="مهلة السداد (أيام)" type="number" value={quickSup.creditPeriodDays} onChange={(e) => setQuickSup({ ...quickSup, creditPeriodDays: e.target.value })} />
                    <Button type="button" size="sm" variant="emerald" onClick={() => void handleQuickAddSupplier()}>حفظ</Button>
                  </div>
                </div>
              </div>
            )}
            <Select label="المخزن المستلم" value={whId} onChange={(e) => setWhId(e.target.value)} required>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
            <Select label="طريقة السداد" value={payMode} onChange={(e) => setPayMode(e.target.value as typeof payMode)}>
              <option value="CREDIT">آجل</option>
              <option value="CASH">نقدي فوري</option>
              <option value="PARTIAL">دفع جزئي</option>
            </Select>
            {(payMode === 'CASH' || payMode === 'PARTIAL') && (
              <>
                <Select label="الخزينة / البنك الدافع" value={trId} onChange={(e) => setTrId(e.target.value)}>
                  {treasuries.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </Select>
                {payMode === 'PARTIAL' && (
                  <Input label="المبلغ المدفوع" type="number" step="0.01" value={paidAmt} onChange={(e) => setPaidAmt(e.target.value)} />
                )}
              </>
            )}
            <Select
              label="الصنف"
              value={lineItem}
              onChange={(e) => {
                setLineItem(e.target.value);
                const it = items.find((x) => String(x.id) === e.target.value);
                if (it) {
                  setLineUom(String(it.base_uom_id));
                  if (it.tax_rule_id) setLineTax(String(it.tax_rule_id));
                }
              }}
              required
            >
              <option value="">اختر الصنف...</option>
              {items.map((it) => <option key={it.id} value={it.id}>{it.code} - {it.name}</option>)}
            </Select>
            <Select label="الوحدة" value={lineUom} onChange={(e) => setLineUom(e.target.value)} required>
              <option value="">اختر الوحدة...</option>
              {uoms.map((u) => <option key={u.id} value={u.id}>{u.name_ar}</option>)}
            </Select>
            <Input label="الكمية" type="number" step="0.01" value={lineQty} onChange={(e) => setLineQty(e.target.value)} required />
            <Input label="سعر الوحدة" type="number" step="0.01" value={linePrice} onChange={(e) => setLinePrice(e.target.value)} required />
            <Select label="الضريبة" value={lineTax} onChange={(e) => setLineTax(e.target.value)}>
              <option value="">بدون ضريبة</option>
              {taxes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={ackDup} onChange={(e) => setAckDup(e.target.checked)} />
            تأكيد التجاوز في حال تنبيه تشابه التاريخ والقيمة لنفس المورد
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={(e) => submitPurchaseInvoice(e as unknown as React.FormEvent, true)}>حفظ كمسودة</Button>
            <Button type="submit">اعتماد وترحيل الفاتورة</Button>
          </div>
        </form>
      </Modal>

      {/* Supplier Create / Edit Modal */}
      <Modal open={showSup} onClose={() => setShowSup(false)} title={editingSupId ? 'تعديل بيانات المورد' : 'إضافة مورد جديد'} size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (editingSupId) {
              await apiRequest(`/api/suppliers/${editingSupId}`, {
                method: 'PUT',
                body: { ...supForm, creditPeriodDays: Number(supForm.creditPeriodDays), creditLimit: Number(supForm.creditLimit), status: 'ACTIVE' },
              });
              onToast('تم تعديل بيانات المورد بنجاح');
            } else {
              await apiRequest('/api/suppliers', {
                method: 'POST',
                body: { ...supForm, creditPeriodDays: Number(supForm.creditPeriodDays), creditLimit: Number(supForm.creditLimit) },
              });
              onToast('تم إضافة المورد بنجاح');
            }
            setShowSup(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          <Input label="اسم المورد" value={supForm.name} onChange={(e) => setSupForm({ ...supForm, name: e.target.value })} required />
          <Input label="الهاتف" value={supForm.phone} onChange={(e) => setSupForm({ ...supForm, phone: e.target.value })} />
          <Input label="العنوان" value={supForm.address} onChange={(e) => setSupForm({ ...supForm, address: e.target.value })} />
          <Input label="الرقم الضريبي" value={supForm.taxRegNo} onChange={(e) => setSupForm({ ...supForm, taxRegNo: e.target.value })} />
          <Input label="فترة السداد (أيام)" type="number" value={supForm.creditPeriodDays} onChange={(e) => setSupForm({ ...supForm, creditPeriodDays: e.target.value })} />
          <div className="flex justify-end"><Button type="submit">{editingSupId ? 'حفظ التعديلات' : 'حفظ المورد'}</Button></div>
        </form>
      </Modal>

      {/* Purchase Return Modal */}
      <Modal open={showRet} onClose={() => setShowRet(false)} title="تسجيل مردود مشتريات" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await apiRequest('/api/purchase-returns', {
                method: 'POST',
                body: {
                  purchaseInvoiceId: retForm.purchaseInvoiceId ? Number(retForm.purchaseInvoiceId) : null,
                  supplierId: Number(retForm.supplierId),
                  warehouseId: Number(retForm.warehouseId),
                  reason: retForm.reason,
                  lines: [{ itemId: Number(retForm.itemId), uomId: Number(retForm.uomId), qty: Number(retForm.qty), unitPrice: Number(retForm.unitPrice) }],
                },
              });
              onToast('تم ترحيل مردود المشتريات وتخفيض رصيد الفاتورة/المورد');
              setShowRet(false);
              await loadAll();
            } catch (err) {
              onToast(err instanceof Error ? err.message : 'فشل المرتجع', 'err');
            }
          }}
          className="space-y-3"
        >
          <Select label="المورد" value={retForm.supplierId} onChange={(e) => setRetForm({ ...retForm, supplierId: e.target.value })} required>
            <option value="">اختر المورد...</option>
            {suppliers.map((s) => <option key={String(s.id)} value={String(s.id)}>{String(s.name)}</option>)}
          </Select>
          <Select label="المخزن" value={retForm.warehouseId} onChange={(e) => setRetForm({ ...retForm, warehouseId: e.target.value })} required>
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
          <Select
            label="الصنف"
            value={retForm.itemId}
            onChange={(e) => {
              const it = items.find((x) => String(x.id) === e.target.value);
              setRetForm({ ...retForm, itemId: e.target.value, uomId: it ? String(it.base_uom_id) : '' });
            }}
            required
          >
            <option value="">اختر الصنف...</option>
            {items.map((it) => <option key={it.id} value={it.id}>{it.name}</option>)}
          </Select>
          <Input label="الكمية" type="number" step="0.01" value={retForm.qty} onChange={(e) => setRetForm({ ...retForm, qty: e.target.value })} required />
          <Input label="سعر المرتجع" type="number" step="0.01" value={retForm.unitPrice} onChange={(e) => setRetForm({ ...retForm, unitPrice: e.target.value })} required />
          <Input label="سبب الإرجاع" value={retForm.reason} onChange={(e) => setRetForm({ ...retForm, reason: e.target.value })} required />
          <div className="flex justify-end"><Button type="submit">اعتماد مردود المشتريات</Button></div>
        </form>
      </Modal>

      <Modal open={Boolean(stmtModal)} onClose={() => setStmtModal(null)} title={`كشف حساب مورد تفصيلي: ${String(stmtModal?.supplier.name ?? '')}`} size="xl">
        {stmtModal && (
          <div className="space-y-4 text-xs">
            <div className="grid gap-3 md:grid-cols-4">
              <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
                <div className="text-slate-500">رصيد أول المدة</div>
                <div className="mt-1 font-mono font-bold">{formatMoney(Number(stmtModal.ledger.openingBalanceMinor ?? 0))}</div>
              </div>
              <div className="rounded-xl bg-indigo-50 p-3 dark:bg-indigo-950/40">
                <div className="text-indigo-600">الرصيد التراكمي المستحق للمورد</div>
                <div className="mt-1 font-mono text-sm font-black text-indigo-700 dark:text-indigo-300">{formatMoney(stmtModal.ledger.closingBalanceMinor)}</div>
              </div>
              <div className="rounded-xl bg-emerald-50 p-3 dark:bg-emerald-950/30">
                <div className="text-emerald-700">عدد الفواتير</div>
                <div className="mt-1 font-mono text-sm font-black">{stmtModal.invoices.length}</div>
              </div>
              <div className="rounded-xl bg-amber-50 p-3 dark:bg-amber-950/30">
                <div className="text-amber-700">متأخرات +31 يوم</div>
                <div className="mt-1 font-mono font-bold">{formatMoney((stmtModal.aging?.d31_60 ?? 0) + (stmtModal.aging?.d61_90 ?? 0) + (stmtModal.aging?.d90_plus ?? 0))}</div>
              </div>
            </div>

            <div className="flex flex-wrap items-end justify-between gap-2">
              <div className="flex flex-wrap items-end gap-2">
                <Input label="من تاريخ" type="date" value={stmtFrom} onChange={(e) => setStmtFrom(e.target.value)} />
                <Input label="إلى تاريخ" type="date" value={stmtTo} onChange={(e) => setStmtTo(e.target.value)} />
                <Button size="sm" onClick={() => void openSupplierStatement(Number(stmtModal.supplier.id), stmtFrom, stmtTo)}>تحديث</Button>
              </div>
              <Button
                size="sm"
                variant="emerald"
                onClick={() =>
                  openReportPrint({
                    title: `كشف حساب مورد: ${String(stmtModal.supplier.name)}`,
                    subtitle: `الكود: ${String(stmtModal.supplier.code ?? '')} — الهاتف: ${String(stmtModal.supplier.phone ?? '—')}`,
                    period: `${stmtFrom} إلى ${stmtTo}`,
                    columns: [
                      { label: 'التاريخ' },
                      { label: 'القيد' },
                      { label: 'البيان' },
                      { label: 'مدين (سداد/مرتجع)' },
                      { label: 'دائن (مشتريات)' },
                      { label: 'الرصيد التراكمي' },
                    ],
                    rows: stmtModal.ledger.rows.map((r) => [
                      String(r.postingDate),
                      String(r.entryNo),
                      String(r.description),
                      formatMoney(Number(r.debitMinor)),
                      formatMoney(Number(r.creditMinor)),
                      formatMoney(Number(r.runningBalanceMinor)),
                    ]),
                    summary: [
                      { label: 'رصيد أول المدة', value: formatMoney(Number(stmtModal.ledger.openingBalanceMinor ?? 0)) },
                      { label: 'الرصيد التراكمي النهائي', value: formatMoney(stmtModal.ledger.closingBalanceMinor) },
                    ],
                  })
                }
              >
                <Printer className="h-4 w-4" /> طباعة كشف الحساب الرسمي
              </Button>
            </div>

            <Tabs
              active={stmtTab}
              onChange={(id) => setStmtTab(id as typeof stmtTab)}
              tabs={[
                { id: 'ledger', label: 'كشف الحركة والرصيد التراكمي', count: stmtModal.ledger.rows.length },
                { id: 'invoices', label: 'فواتير المورد المستقلة', count: stmtModal.invoices.length },
                { id: 'returns', label: 'المرتجعات وسندات الصرف', count: stmtModal.returns.length + stmtModal.payments.length },
              ]}
            />

            {stmtTab === 'ledger' && (
              <EnterpriseTable
                screenCode="supplier_statement"
                title={`كشف حساب ${String(stmtModal.supplier.name)}`}
                rows={stmtModal.ledger.rows}
                columns={[
                  { key: 'postingDate', label: 'التاريخ' },
                  { key: 'entryNo', label: 'القيد' },
                  { key: 'description', label: 'البيان' },
                  { key: 'debitMinor', label: 'مدين (سداد/مرتجع)', render: (r) => formatMoney(Number(r.debitMinor)) },
                  { key: 'creditMinor', label: 'دائن (مشتريات)', render: (r) => formatMoney(Number(r.creditMinor)) },
                  { key: 'runningBalanceMinor', label: 'الرصيد التراكمي', render: (r) => <strong className="font-mono text-indigo-700 dark:text-indigo-300">{formatMoney(Number(r.runningBalanceMinor))}</strong> },
                ]}
              />
            )}

            {stmtTab === 'invoices' && (
              <div className="max-h-80 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-right">
                  <thead className="sticky top-0 bg-slate-100 text-[11px] font-bold dark:bg-slate-800">
                    <tr>
                      <th className="p-2">المستند</th>
                      <th className="p-2">فاتورة المورد</th>
                      <th className="p-2">التاريخ</th>
                      <th className="p-2">المخزن</th>
                      <th className="p-2">الإجمالي</th>
                      <th className="p-2">المدفوع</th>
                      <th className="p-2">المتبقي</th>
                      <th className="p-2">الحالة</th>
                      <th className="p-2">طباعة / إجراء</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {stmtModal.invoices.map((inv) => (
                      <tr key={String(inv.id)}>
                        <td className="p-2 font-mono font-bold">{String(inv.doc_no)}</td>
                        <td className="p-2 font-mono">{String(inv.supplier_invoice_no ?? '—')}</td>
                        <td className="p-2">{String(inv.invoice_date)}</td>
                        <td className="p-2">{String(inv.warehouse_name)}</td>
                        <td className="p-2 font-mono">{formatMoney(Number(inv.total_minor))}</td>
                        <td className="p-2 font-mono text-emerald-600">{formatMoney(Number(inv.paid_minor))}</td>
                        <td className="p-2 font-mono font-bold text-rose-600">{formatMoney(Number(inv.remaining_minor))}</td>
                        <td className="p-2"><StatusBadge status={String(inv.status)} /></td>
                        <td className="p-2 flex gap-1">
                          <Button size="sm" variant="secondary" onClick={() => openDocPrint('PURCHASE_INVOICE', Number(inv.id))}>
                            <Printer className="h-3 w-3" />
                          </Button>
                          {inv.status === 'POSTED' && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                setStmtModal(null);
                                const full = invoices.find((x) => Number(x.id) === Number(inv.id));
                                openReturnForPurchaseInvoice(full ?? { ...inv, supplier_id: stmtModal.supplier.id });
                              }}
                              title="مرتجع مباشر"
                            >
                              <RotateCcw className="h-3 w-3 text-amber-600" />
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {stmtTab === 'returns' && (
              <div className="grid gap-3 md:grid-cols-2">
                <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200 p-2 dark:border-slate-800">
                  <div className="mb-2 font-bold">مردودات المشتريات ({stmtModal.returns.length})</div>
                  {stmtModal.returns.map((rt) => (
                    <div key={String(rt.id)} className="flex items-center justify-between border-b py-1.5 dark:border-slate-800">
                      <span><strong className="font-mono">{String(rt.doc_no)}</strong> ({String(rt.return_date)}) — {String(rt.reason ?? '')}</span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-amber-600">{formatMoney(Number(rt.total_minor))}</span>
                        <Button size="sm" variant="secondary" onClick={() => openDocPrint('PURCHASE_RETURN', Number(rt.id))}>
                          <Printer className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                  ))}
                  {stmtModal.returns.length === 0 && <div className="text-slate-400">لا توجد مردودات</div>}
                </div>
                <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200 p-2 dark:border-slate-800">
                  <div className="mb-2 font-bold">سندات الصرف للمورد ({stmtModal.payments.length})</div>
                  {stmtModal.payments.map((pv) => (
                    <div key={String(pv.id)} className="flex items-center justify-between border-b py-1.5 dark:border-slate-800">
                      <span><strong className="font-mono">{String(pv.doc_no)}</strong> ({String(pv.payment_date)}) — {String(pv.treasury_name)}</span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-emerald-600">{formatMoney(Number(pv.amount_minor))}</span>
                        <Button size="sm" variant="secondary" onClick={() => openDocPrint('PAYMENT_VOUCHER', Number(pv.id))}>
                          <Printer className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                  ))}
                  {stmtModal.payments.length === 0 && <div className="text-slate-400">لا توجد سندات صرف</div>}
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Controlled Purchase Invoice Cancellation Modal */}
      <Modal
        open={Boolean(cancelPurModal)}
        onClose={() => setCancelPurModal(null)}
        title={`إلغاء فاتورة المشتريات رقم ${cancelPurModal?.docNo ?? ''}`}
        size="md"
      >
        {cancelPurModal && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await apiRequest('/api/documents/execute-cancellation', {
                  method: 'POST',
                  body: {
                    docType: 'PURCHASE_INVOICE',
                    docId: cancelPurModal.docId,
                    reason: cancelPurModal.reason,
                    confirmStep1: cancelPurModal.confirm1,
                    confirmStep2: cancelPurModal.confirm2,
                    managerPassword: cancelPurModal.mgrPwd,
                  },
                });
                onToast(`تم عكس وإلغاء فاتورة المشتريات ${cancelPurModal.docNo} بقيود عكسية رسمية`);
                setCancelPurModal(null);
                await loadAll();
              } catch (err) {
                onToast(err instanceof Error ? err.message : 'تعذر إلغاء الفاتورة', 'err');
              }
            }}
            className="space-y-3 text-xs"
          >
            {!(cancelPurModal.preview as { canCancelDirectly?: boolean }).canCancelDirectly ? (
              <div className="rounded-lg bg-rose-50 p-3 text-rose-700 dark:bg-rose-950/50 dark:text-rose-200">
                <div className="font-bold">تحذير: لا يمكن إلغاء هذه الفاتورة مباشرة لحماية الدورة المستندية!</div>
                <p className="mt-1">المستندات المرتبطة التي يجب إلغاؤها أولًا:</p>
                {(((cancelPurModal.preview as { blockingDependencies?: Array<{ docNo: string; reason: string }> }).blockingDependencies) ?? []).map((b, i) => (
                  <div key={i}>• {b.docNo}: {b.reason}</div>
                ))}
              </div>
            ) : (
              <>
                <div className="rounded-lg bg-amber-50 p-3 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                  تنبيه الدورة المستندية: سيتم إنشاء قيد عكسي باليوميات، وإخراج كميات الفاتورة من المخزن، وتخفيض رصيد المورد تلقائيًا دون حذف المستند من سجل المراجعة.
                </div>
                <Input label="سبب الإلغاء *" value={cancelPurModal.reason} onChange={(e) => setCancelPurModal({ ...cancelPurModal, reason: e.target.value })} required />
                <label className="flex items-center gap-2 font-semibold">
                  <input type="checkbox" checked={cancelPurModal.confirm1} onChange={(e) => setCancelPurModal({ ...cancelPurModal, confirm1: e.target.checked })} />
                  أوافق على إنشاء قيد عكسي وعكس الأرصدة والمخزون المرتبطين
                </label>
                <label className="flex items-center gap-2 font-semibold">
                  <input type="checkbox" checked={cancelPurModal.confirm2} onChange={(e) => setCancelPurModal({ ...cancelPurModal, confirm2: e.target.checked })} />
                  أقر بمسؤوليتي عن إلغاء مستند مشتريات معتمد
                </label>
                <Input label="كلمة مرور المدير للتأكيد" type="password" value={cancelPurModal.mgrPwd} onChange={(e) => setCancelPurModal({ ...cancelPurModal, mgrPwd: e.target.value })} required />
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="secondary" onClick={() => setCancelPurModal(null)}>تراجع</Button>
                  <Button type="submit" variant="danger" disabled={!cancelPurModal.confirm1 || !cancelPurModal.confirm2}>تأكيد الإلغاء المحاسبي</Button>
                </div>
              </>
            )}
          </form>
        )}
      </Modal>

      {/* Draft Purchase Invoice Edit Modal */}
      <Modal open={Boolean(draftPurEdit)} onClose={() => setDraftPurEdit(null)} title={`تعديل مسودة فاتورة مشتريات ${draftPurEdit?.docNo ?? ''}`} size="lg">
        {draftPurEdit && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await apiRequest(`/api/purchase-invoices/${draftPurEdit.id}`, {
                  method: 'PUT',
                  body: {
                    supplierId: Number(draftPurEdit.supplierId),
                    supplierInvoiceNo: draftPurEdit.supplierInvoiceNo || null,
                    warehouseId: Number(draftPurEdit.warehouseId),
                    paymentMode: draftPurEdit.paymentMode,
                    paidAmount: Number(draftPurEdit.paidAmount || 0),
                    notes: draftPurEdit.notes || null,
                    lines: [
                      {
                        itemId: Number(draftPurEdit.itemId),
                        uomId: Number(draftPurEdit.uomId),
                        qty: Number(draftPurEdit.qty),
                        unitPrice: Number(draftPurEdit.unitPrice),
                        taxRuleId: draftPurEdit.taxRuleId ? Number(draftPurEdit.taxRuleId) : null,
                      },
                    ],
                  },
                });
                onToast('تم تعديل مسودة فاتورة المشتريات بنجاح');
                setDraftPurEdit(null);
                await loadAll();
              } catch (err) {
                onToast(err instanceof Error ? err.message : 'تعذر تعديل المسودة', 'err');
              }
            }}
            className="space-y-3 text-xs"
          >
            <div className="grid gap-3 md:grid-cols-2">
              <Select label="المورد" value={draftPurEdit.supplierId} onChange={(e) => setDraftPurEdit({ ...draftPurEdit, supplierId: e.target.value })} required>
                {suppliers.map((s) => <option key={String(s.id)} value={String(s.id)}>{String(s.name)}</option>)}
              </Select>
              <Input label="رقم فاتورة المورد" value={draftPurEdit.supplierInvoiceNo} onChange={(e) => setDraftPurEdit({ ...draftPurEdit, supplierInvoiceNo: e.target.value })} />
              <Select label="المخزن المستلم" value={draftPurEdit.warehouseId} onChange={(e) => setDraftPurEdit({ ...draftPurEdit, warehouseId: e.target.value })} required>
                {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </Select>
              <Select label="الصنف" value={draftPurEdit.itemId} onChange={(e) => setDraftPurEdit({ ...draftPurEdit, itemId: e.target.value })} required>
                {items.map((it) => <option key={it.id} value={it.id}>{it.code} - {it.name}</option>)}
              </Select>
              <Select label="الوحدة" value={draftPurEdit.uomId} onChange={(e) => setDraftPurEdit({ ...draftPurEdit, uomId: e.target.value })} required>
                {uoms.map((u) => <option key={u.id} value={u.id}>{u.name_ar}</option>)}
              </Select>
              <Input label="الكمية" type="number" step="0.01" value={draftPurEdit.qty} onChange={(e) => setDraftPurEdit({ ...draftPurEdit, qty: e.target.value })} required />
              <Input label="سعر الوحدة" type="number" step="0.01" value={draftPurEdit.unitPrice} onChange={(e) => setDraftPurEdit({ ...draftPurEdit, unitPrice: e.target.value })} required />
              <Input label="ملاحظات" value={draftPurEdit.notes} onChange={(e) => setDraftPurEdit({ ...draftPurEdit, notes: e.target.value })} />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setDraftPurEdit(null)}>إلغاء</Button>
              <Button type="submit">حفظ التعديلات</Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Controlled Purchase Invoice Amendment Modal */}
      <Modal open={Boolean(amendPurModal)} onClose={() => setAmendPurModal(null)} title={`تعديل موثق لفاتورة مشتريات مرحلة ${amendPurModal?.origDocNo ?? ''}`} size="lg">
        {amendPurModal && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const res = await apiRequest<{ newDocNo: string }>('/api/documents/amend-purchase-invoice', {
                  method: 'POST',
                  body: {
                    originalInvoiceId: amendPurModal.originalInvoiceId,
                    reason: amendPurModal.reason,
                    confirmStep1: amendPurModal.confirm1,
                    confirmStep2: amendPurModal.confirm2,
                    managerPassword: amendPurModal.mgrPwd || undefined,
                    supplierId: Number(amendPurModal.supplierId),
                    supplierInvoiceNo: amendPurModal.supplierInvoiceNo || undefined,
                    warehouseId: Number(amendPurModal.warehouseId),
                    lines: [
                      {
                        itemId: Number(amendPurModal.itemId),
                        uomId: Number(amendPurModal.uomId),
                        qty: Number(amendPurModal.qty),
                        unitPrice: Number(amendPurModal.unitPrice),
                        taxRuleId: amendPurModal.taxRuleId ? Number(amendPurModal.taxRuleId) : null,
                      },
                    ],
                  },
                });
                onToast(`تم التعديل الموثق وإصدار النسخة الجديدة ${res.newDocNo} وعكس القديمة`);
                setAmendPurModal(null);
                await loadAll();
              } catch (err) {
                onToast(err instanceof Error ? err.message : 'تعذر تعديل الفاتورة', 'err');
              }
            }}
            className="space-y-3 text-xs"
          >
            <div className="rounded-lg bg-amber-50 p-3 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
              تنبيه حماية الدورة المستندية: سيتم عكس الفاتورة القديمة محاسبيًا ومخزنيًا وإصدار نسخة معدلة جديدة برقم تسلسلي جديد دون حذف التاريخ.
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <Select label="المورد" value={amendPurModal.supplierId} onChange={(e) => setAmendPurModal({ ...amendPurModal, supplierId: e.target.value })} required>
                {suppliers.map((s) => <option key={String(s.id)} value={String(s.id)}>{String(s.name)}</option>)}
              </Select>
              <Select label="المخزن" value={amendPurModal.warehouseId} onChange={(e) => setAmendPurModal({ ...amendPurModal, warehouseId: e.target.value })} required>
                {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </Select>
              <Select label="الصنف" value={amendPurModal.itemId} onChange={(e) => setAmendPurModal({ ...amendPurModal, itemId: e.target.value })} required>
                {items.map((it) => <option key={it.id} value={it.id}>{it.code} - {it.name}</option>)}
              </Select>
              <Select label="الوحدة" value={amendPurModal.uomId} onChange={(e) => setAmendPurModal({ ...amendPurModal, uomId: e.target.value })} required>
                {uoms.map((u) => <option key={u.id} value={u.id}>{u.name_ar}</option>)}
              </Select>
              <Input label="الكمية الجديدة" type="number" step="0.01" value={amendPurModal.qty} onChange={(e) => setAmendPurModal({ ...amendPurModal, qty: e.target.value })} required />
              <Input label="سعر الوحدة الجديد" type="number" step="0.01" value={amendPurModal.unitPrice} onChange={(e) => setAmendPurModal({ ...amendPurModal, unitPrice: e.target.value })} required />
            </div>
            <Input label="سبب التعديل *" value={amendPurModal.reason} onChange={(e) => setAmendPurModal({ ...amendPurModal, reason: e.target.value })} required />
            <label className="flex items-center gap-2"><input type="checkbox" checked={amendPurModal.confirm1} onChange={(e) => setAmendPurModal({ ...amendPurModal, confirm1: e.target.checked })} /> التأكيد الأول: أوافق على عكس القيد وحركة المخزن للفاتورة الأصلية</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={amendPurModal.confirm2} onChange={(e) => setAmendPurModal({ ...amendPurModal, confirm2: e.target.checked })} /> التأكيد الثاني: أوافق على اعتماد النسخة المعدلة الجديدة</label>
            <Input label="كلمة مرور المدير (إن طُلبت)" type="password" value={amendPurModal.mgrPwd} onChange={(e) => setAmendPurModal({ ...amendPurModal, mgrPwd: e.target.value })} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setAmendPurModal(null)}>إلغاء</Button>
              <Button type="submit" disabled={!amendPurModal.confirm1 || !amendPurModal.confirm2}>تنفيذ التعديل الموثق</Button>
            </div>
          </form>
        )}
      </Modal>

      <DocumentInspectorModal target={inspectDoc} onClose={() => setInspectDoc(null)} />
      <ReportRunnerModal report={activeReport} onClose={() => setActiveReport(null)} />
    </div>
  );
}
