import React, { useEffect, useState } from 'react';
import { formatMoney } from '@print-master/shared';
import { Edit3, Eye, FileText, Plus, Printer, RotateCcw, Trash2, UserPlus, XCircle } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useCustomization } from '../lib/customization.tsx';
import { useUndoDelete } from '../lib/undoDelete.tsx';
import { DocumentInspectorModal } from '../components/DocumentInspectorModal.tsx';
import { EnterpriseTable } from '../components/EnterpriseTable.tsx';
import { PartyStatementModal } from '../components/PartyStatementModal.tsx';
import { ReportRunnerModal, type ReportRef } from '../components/ReportRunnerModal.tsx';
import { Button, Card, Input, Modal, SearchSelect, Select, StatusBadge, Tabs } from '../components/ui.tsx';

interface PurLineDraft {
  itemId: string;
  uomId: string;
  qty: string;
  unitPrice: string;
  discountValue: string;
  taxRuleId: string;
}

export function PurchasingPage({ onToast }: { onToast: (msg: string, type?: 'ok' | 'err') => void }) {
  const { openDocPrint, openReportPrint, consumePendingAction } = useCustomization();
  const { requestDelete } = useUndoDelete();
  const [activeReport, setActiveReport] = useState<ReportRef | null>(null);
  const [partyStmt, setPartyStmt] = useState<{ kind: 'customer' | 'supplier'; id: number; name?: string } | null>(null);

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

  // New Purchase Invoice (multi-line)
  const [showInv, setShowInv] = useState(false);
  const [savingPur, setSavingPur] = useState(false);
  const [purDate, setPurDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [supId, setSupId] = useState('');
  const [supInvNo, setSupInvNo] = useState('');
  const [whId, setWhId] = useState('');
  const [payMode, setPayMode] = useState<'CREDIT' | 'CASH' | 'PARTIAL'>('CREDIT');
  const [trId, setTrId] = useState('');
  const [paidAmt, setPaidAmt] = useState('0');
  const [purLines, setPurLines] = useState<PurLineDraft[]>([
    { itemId: '', uomId: '', qty: '1', unitPrice: '0', discountValue: '0', taxRuleId: '' },
  ]);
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
  const [inspectDoc, setInspectDoc] = useState<{ docType: string; docId: number; docNo: string; status?: string; partyKind?: 'customer' | 'supplier'; partyId?: number } | null>(null);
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
    lines: PurLineDraft[];
  } | null>(null);

  const [amendPurModal, setAmendPurModal] = useState<{
    originalInvoiceId: number;
    origDocNo: string;
    supplierId: string;
    supplierInvoiceNo: string;
    warehouseId: string;
    lines: PurLineDraft[];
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

  const computePurTotals = (
    lines: PurLineDraft[],
    mode: 'CREDIT' | 'CASH' | 'PARTIAL',
    paidStr: string
  ) => {
    let subtotal = 0;
    let totalDiscount = 0;
    let totalTax = 0;
    for (const l of lines) {
      const qty = Math.max(0, Number(l.qty) || 0);
      const price = Math.max(0, Number(l.unitPrice) || 0);
      const gross = qty * price;
      const disc = Math.min(gross, Math.max(0, Number(l.discountValue) || 0));
      const taxable = Math.max(0, gross - disc);
      const tr = taxes.find((t) => String(t.id) === l.taxRuleId);
      const ratePct = tr ? tr.rate_pct_scaled / 10000 : 0;
      subtotal += gross;
      totalDiscount += disc;
      totalTax += taxable * (ratePct / 100);
    }
    const grandTotal = Math.max(0, subtotal - totalDiscount + totalTax);
    const paid = mode === 'CASH' ? grandTotal : mode === 'PARTIAL' ? Math.min(grandTotal, Math.max(0, Number(paidStr) || 0)) : 0;
    const remaining = Math.max(0, grandTotal - paid);
    return {
      subtotalMinor: Math.round(subtotal * 10000),
      discountMinor: Math.round(totalDiscount * 10000),
      taxMinor: Math.round(totalTax * 10000),
      grandTotalMinor: Math.round(grandTotal * 10000),
      paidMinor: Math.round(paid * 10000),
      remainingMinor: Math.round(remaining * 10000),
    };
  };

  const newPurTotals = computePurTotals(purLines, payMode, paidAmt);
  const draftPurTotals = draftPurEdit ? computePurTotals(draftPurEdit.lines, draftPurEdit.paymentMode, draftPurEdit.paidAmount) : null;
  const amendPurTotals = amendPurModal ? computePurTotals(amendPurModal.lines, 'CREDIT', '0') : null;

  const handleDeletePurchaseInvoice = (r: Record<string, unknown>) => {
    const docNo = String(r.doc_no);
    const isPosted = r.status === 'POSTED';
    requestDelete({
      label: `فاتورة المشتريات ${docNo}`,
      note: isPosted
        ? 'سيتم عكس الفاتورة محاسبيًا ومخزنيًا وتخفيض رصيد المورد تلقائيًا بعد انتهاء مهلة التراجع (15 ثانية).'
        : 'سيتم حذف مسودة فاتورة المشتريات نهائيًا بعد انتهاء مهلة التراجع (15 ثانية).',
      requirePassword: isPosted,
      onCommit: async (pwd) => {
        if (isPosted) {
          await apiRequest('/api/documents/execute-cancellation', {
            method: 'POST',
            body: {
              docType: 'PURCHASE_INVOICE',
              docId: Number(r.id),
              reason: 'حذف فاتورة مشتريات بواسطة المستخدم',
              confirmStep1: true,
              confirmStep2: true,
              managerPassword: pwd || undefined,
              markAmended: false,
            },
          });
        } else {
          await apiRequest(`/api/purchase-invoices/${r.id}`, { method: 'DELETE' });
        }
        await loadAll();
      },
      onDone: (ok, msg) => onToast(msg, ok ? 'ok' : 'err'),
    });
  };

  const submitPurchaseInvoice = async (e: React.FormEvent, asDraft = false) => {
    e.preventDefault();
    if (savingPur) return;
    setSavingPur(true);
    try {
      const res = await apiRequest<{ docNo: string }>('/api/purchase-invoices', {
        method: 'POST',
        body: {
          supplierId: Number(supId),
          supplierInvoiceNo: supInvNo || undefined,
          invoiceDate: purDate || undefined,
          warehouseId: Number(whId),
          paymentMode: payMode,
          treasuryId: trId ? Number(trId) : null,
          paidAmount: Number(paidAmt || 0),
          ackDuplicateWarning: ackDup,
          postImmediately: !asDraft,
          lines: purLines.map((l) => ({
            itemId: Number(l.itemId),
            uomId: Number(l.uomId),
            qty: Number(l.qty),
            unitPrice: Number(l.unitPrice),
            discountValue: Number(l.discountValue || 0),
            taxRuleId: l.taxRuleId ? Number(l.taxRuleId) : null,
          })),
        },
      });
      onToast(`تم تسجيل فاتورة المشتريات ${res.docNo}`);
      setShowInv(false);
      setAckDup(false);
      setPurLines([{ itemId: '', uomId: '', qty: '1', unitPrice: '0', discountValue: '0', taxRuleId: '' }]);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'فشل تسجيل فاتورة المشتريات', 'err');
    } finally {
      setSavingPur(false);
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
              {
                key: 'doc_no',
                label: 'رقم المستند',
                render: (r) => (
                  <button
                    onClick={() =>
                      setInspectDoc({
                        docType: 'PURCHASE_INVOICE',
                        docId: Number(r.id),
                        docNo: String(r.doc_no),
                        status: String(r.status),
                        partyKind: 'supplier',
                        partyId: Number(r.supplier_id),
                      })
                    }
                    className="font-mono font-bold text-sky-600 hover:underline dark:text-sky-400"
                  >
                    {String(r.doc_no)}
                  </button>
                ),
              },
              { key: 'supplier_invoice_no', label: 'فاتورة المورد' },
              { key: 'invoice_date', label: 'التاريخ' },
              {
                key: 'supplier_name',
                label: 'المورد',
                render: (r) => (
                  <button
                    onClick={() => setPartyStmt({ kind: 'supplier', id: Number(r.supplier_id), name: String(r.supplier_name) })}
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
                      onClick={() =>
                        setInspectDoc({
                          docType: 'PURCHASE_INVOICE',
                          docId: Number(r.id),
                          docNo: String(r.doc_no),
                          status: String(r.status),
                          partyKind: 'supplier',
                          partyId: Number(r.supplier_id),
                        })
                      }
                      title="عرض الفاتورة"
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
                            const rawLines = (r.lines as Array<Record<string, unknown>>) ?? [];
                            const mapped: PurLineDraft[] =
                              rawLines.length > 0
                                ? rawLines.map((l) => ({
                                    itemId: String(l.item_id),
                                    uomId: String(l.uom_id),
                                    qty: String(Number(l.qty_scaled ?? 0) / 1_000_000),
                                    unitPrice: String(Number(l.unit_price_minor ?? 0) / 10000),
                                    discountValue: String(Number(l.discount_minor ?? 0) / 10000),
                                    taxRuleId: l.tax_rule_id ? String(l.tax_rule_id) : '',
                                  }))
                                : [{ itemId: '', uomId: '', qty: '1', unitPrice: '0', discountValue: '0', taxRuleId: '' }];
                            setAmendPurModal({
                              originalInvoiceId: Number(r.id),
                              origDocNo: String(r.doc_no),
                              supplierId: String(r.supplier_id),
                              supplierInvoiceNo: String(r.supplier_invoice_no ?? ''),
                              warehouseId: String(r.warehouse_id),
                              lines: mapped,
                              reason: '',
                              confirm1: false,
                              confirm2: false,
                              mgrPwd: '',
                            });
                          }}
                          title="تعديل الفاتورة"
                        >
                          <Edit3 className="h-3.5 w-3.5 text-indigo-600" />
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => handleDeletePurchaseInvoice(r)} title="حذف الفاتورة">
                          <Trash2 className="h-3.5 w-3.5 text-rose-600" />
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
                            const rawLines = (r.lines as Array<Record<string, unknown>>) ?? [];
                            const mapped: PurLineDraft[] =
                              rawLines.length > 0
                                ? rawLines.map((l) => ({
                                    itemId: String(l.item_id),
                                    uomId: String(l.uom_id),
                                    qty: String(Number(l.qty_scaled ?? 0) / 1_000_000),
                                    unitPrice: String(Number(l.unit_price_minor ?? 0) / 10000),
                                    discountValue: String(Number(l.discount_minor ?? 0) / 10000),
                                    taxRuleId: l.tax_rule_id ? String(l.tax_rule_id) : '',
                                  }))
                                : [{ itemId: '', uomId: '', qty: '1', unitPrice: '0', discountValue: '0', taxRuleId: '' }];
                            setDraftPurEdit({
                              id: Number(r.id),
                              docNo: String(r.doc_no),
                              supplierId: String(r.supplier_id),
                              supplierInvoiceNo: String(r.supplier_invoice_no ?? ''),
                              warehouseId: String(r.warehouse_id),
                              paymentMode: (String(r.payment_mode || 'CREDIT') as 'CREDIT' | 'CASH' | 'PARTIAL'),
                              paidAmount: String(Number(r.paid_minor ?? 0) / 10000),
                              notes: String(r.notes ?? ''),
                              lines: mapped,
                            });
                          }}
                          title="تعديل المسودة"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => handleDeletePurchaseInvoice(r)}
                          title="حذف المسودة"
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
                      onClick={() => setPartyStmt({ kind: 'supplier', id: Number(r.id), name: String(r.name) })}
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
                      onClick={() =>
                        requestDelete({
                          label: `المورد ${String(r.name)}`,
                          note: 'في حال وجود فواتير مرتبطة سيتم أرشفة المورد لحماية الحسابات، وإلا سيتم حذفه نهائيًا.',
                          onCommit: async () => {
                            const res = await apiRequest<{ mode: string }>(`/api/suppliers/${r.id}`, { method: 'DELETE' });
                            onToast(res.mode === 'DELETED' ? 'تم حذف المورد نهائيًا' : 'تمت أرشفة المورد لوجود فواتير مرتبطة');
                            await loadAll();
                          },
                          onDone: (ok, msg) => {
                            if (!ok) onToast(msg, 'err');
                          },
                        })
                      }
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

      {/* New Purchase Invoice Modal (Wide + Multi-Line + Live Totals) */}
      <Modal
        open={showInv}
        onClose={() => setShowInv(false)}
        title="تسجيل فاتورة مشتريات جديدة"
        size="xl"
        confirmOnClose={Boolean(supId) || purLines.some((l) => Boolean(l.itemId))}
      >
        <form
          onSubmit={(e) => submitPurchaseInvoice(e, false)}
          onKeyDown={(e) => {
            if (e.altKey && (e.key.toLowerCase() === 'n' || e.code === 'KeyN')) {
              e.preventDefault();
              setPurLines((p) => [...p, { itemId: '', uomId: '', qty: '1', unitPrice: '0', discountValue: '0', taxRuleId: '' }]);
            } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              void submitPurchaseInvoice(e as unknown as React.FormEvent, false);
            }
          }}
          className="space-y-4"
        >
          <div className="grid gap-3 md:grid-cols-3">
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
              <SearchSelect
                value={supId}
                onChange={(val) => setSupId(val)}
                options={suppliers.map((s) => ({
                  value: String(s.id),
                  label: String(s.name),
                  sublabel: s.phone ? `هاتف: ${String(s.phone)}` : undefined,
                }))}
                placeholder="ابحث عن المورد..."
                required
              />
            </div>
            <Input label="تاريخ الفاتورة" type="date" value={purDate} onChange={(e) => setPurDate(e.target.value)} required />
            <Input label="رقم فاتورة المورد (يمنع التكرار)" value={supInvNo} onChange={(e) => setSupInvNo(e.target.value)} />
            <Select label="المخزن المستلم" value={whId} onChange={(e) => setWhId(e.target.value)} required>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
            {showQuickSup && (
              <div className="md:col-span-3 space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 dark:border-indigo-900/50 dark:bg-indigo-950/30">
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
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold">بنود وأصناف فاتورة المشتريات</h4>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setPurLines((p) => [...p, { itemId: '', uomId: '', qty: '1', unitPrice: '0', discountValue: '0', taxRuleId: '' }])}
              >
                + إضافة سطر
              </Button>
            </div>
            {purLines.map((line, idx) => {
              const rowNet = Math.max(0, (Number(line.qty) || 0) * (Number(line.unitPrice) || 0) - (Number(line.discountValue) || 0));
              const tr = taxes.find((t) => String(t.id) === line.taxRuleId);
              const rowTax = rowNet * ((tr ? tr.rate_pct_scaled / 10000 : 0) / 100);
              const rowTotal = rowNet + rowTax;
              return (
                <div key={idx} className="rounded-lg border border-slate-200 p-2.5 dark:border-slate-700 space-y-2">
                  <div className="grid gap-2 md:grid-cols-6">
                    <SearchSelect
                      label="الصنف"
                      value={line.itemId}
                      onChange={(val) => {
                        const it = items.find((x) => String(x.id) === val);
                        setPurLines((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? {
                                  ...row,
                                  itemId: val,
                                  uomId: it ? String(it.base_uom_id) : row.uomId,
                                  taxRuleId: it?.tax_rule_id ? String(it.tax_rule_id) : '',
                                }
                              : row
                          )
                        );
                      }}
                      options={items.map((it) => ({
                        value: String(it.id),
                        label: `${it.code} - ${it.name}`,
                      }))}
                      placeholder="ابحث عن الصنف..."
                      required
                    />
                    <Select label="الوحدة" value={line.uomId} onChange={(e) => setPurLines((p) => p.map((r, i) => (i === idx ? { ...r, uomId: e.target.value } : r)))} required>
                      <option value="">الوحدة...</option>
                      {uoms.map((u) => <option key={u.id} value={u.id}>{u.name_ar}</option>)}
                    </Select>
                    <Input label="الكمية" type="number" step="0.01" value={line.qty} onChange={(e) => setPurLines((p) => p.map((r, i) => (i === idx ? { ...r, qty: e.target.value } : r)))} required />
                    <Input label="سعر الوحدة" type="number" step="0.01" value={line.unitPrice} onChange={(e) => setPurLines((p) => p.map((r, i) => (i === idx ? { ...r, unitPrice: e.target.value } : r)))} required />
                    <Input label="خصم السطر" type="number" step="0.01" value={line.discountValue} onChange={(e) => setPurLines((p) => p.map((r, i) => (i === idx ? { ...r, discountValue: e.target.value } : r)))} />
                    <Select label="الضريبة" value={line.taxRuleId} onChange={(e) => setPurLines((p) => p.map((r, i) => (i === idx ? { ...r, taxRuleId: e.target.value } : r)))}>
                      <option value="">بدون ضريبة</option>
                      {taxes.map((t) => <option key={t.id} value={t.id}>{t.name} ({(t.rate_pct_scaled / 10000).toFixed(1)}%)</option>)}
                    </Select>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300">
                    <span>إجمالي السطر #{idx + 1}: <strong className="font-mono text-indigo-700 dark:text-indigo-300">{formatMoney(Math.round(rowTotal * 10000))}</strong></span>
                    {purLines.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setPurLines((p) => p.filter((_, i) => i !== idx))}
                        className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-bold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                      >
                        <Trash2 className="h-3 w-3" /> حذف السطر
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Live Totals Summary Box */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-3.5 dark:border-slate-700 dark:bg-slate-800/70">
            <div className="grid gap-2 text-xs sm:grid-cols-3 md:grid-cols-6">
              <div className="rounded-lg bg-white p-2 dark:bg-slate-900/70">
                <div className="text-[11px] text-slate-500">الإجمالي الفرعي</div>
                <div className="mt-0.5 font-mono font-bold">{formatMoney(newPurTotals.subtotalMinor)}</div>
              </div>
              <div className="rounded-lg bg-white p-2 dark:bg-slate-900/70">
                <div className="text-[11px] text-slate-500">إجمالي الخصم</div>
                <div className="mt-0.5 font-mono font-bold text-amber-600">{formatMoney(newPurTotals.discountMinor)}</div>
              </div>
              <div className="rounded-lg bg-white p-2 dark:bg-slate-900/70">
                <div className="text-[11px] text-slate-500">الضريبة (VAT)</div>
                <div className="mt-0.5 font-mono font-bold text-sky-600">{formatMoney(newPurTotals.taxMinor)}</div>
              </div>
              <div className="rounded-lg bg-indigo-50 p-2 dark:bg-indigo-950/50">
                <div className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300">الإجمالي النهائي</div>
                <div className="mt-0.5 font-mono text-sm font-black text-indigo-700 dark:text-indigo-200">{formatMoney(newPurTotals.grandTotalMinor)}</div>
              </div>
              <div className="rounded-lg bg-emerald-50 p-2 dark:bg-emerald-950/40">
                <div className="text-[11px] text-emerald-700 dark:text-emerald-300">المدفوع</div>
                <div className="mt-0.5 font-mono font-bold text-emerald-700 dark:text-emerald-300">{formatMoney(newPurTotals.paidMinor)}</div>
              </div>
              <div className="rounded-lg bg-rose-50 p-2 dark:bg-rose-950/40">
                <div className="text-[11px] text-rose-700 dark:text-rose-300">المتبقي للمورد</div>
                <div className="mt-0.5 font-mono font-bold text-rose-700 dark:text-rose-300">{formatMoney(newPurTotals.remainingMinor)}</div>
              </div>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={ackDup} onChange={(e) => setAckDup(e.target.checked)} />
            تأكيد التجاوز في حال تنبيه تشابه التاريخ والقيمة لنفس المورد
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
            <span className="text-[11px] text-slate-400">
              اختصارات سريعة: <kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono dark:bg-slate-800">Alt+N</kbd> سطر جديد •{' '}
              <kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono dark:bg-slate-800">Ctrl+Enter</kbd> اعتماد وترحيل
            </span>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" disabled={savingPur} onClick={(e) => submitPurchaseInvoice(e as unknown as React.FormEvent, true)}>
                {savingPur ? 'جاري الحفظ...' : 'حفظ كمسودة'}
              </Button>
              <Button type="submit" disabled={savingPur}>
                {savingPur ? 'جاري الترحيل...' : 'اعتماد وترحيل الفاتورة'}
              </Button>
            </div>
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
      <Modal open={Boolean(draftPurEdit)} onClose={() => setDraftPurEdit(null)} title={`تعديل مسودة فاتورة مشتريات ${draftPurEdit?.docNo ?? ''}`} size="xl">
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
                    lines: draftPurEdit.lines.map((l) => ({
                      itemId: Number(l.itemId),
                      uomId: Number(l.uomId),
                      qty: Number(l.qty),
                      unitPrice: Number(l.unitPrice),
                      discountValue: Number(l.discountValue || 0),
                      taxRuleId: l.taxRuleId ? Number(l.taxRuleId) : null,
                    })),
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
            <div className="grid gap-3 md:grid-cols-3">
              <Select label="المورد" value={draftPurEdit.supplierId} onChange={(e) => setDraftPurEdit({ ...draftPurEdit, supplierId: e.target.value })} required>
                {suppliers.map((s) => <option key={String(s.id)} value={String(s.id)}>{String(s.name)}</option>)}
              </Select>
              <Input label="رقم فاتورة المورد" value={draftPurEdit.supplierInvoiceNo} onChange={(e) => setDraftPurEdit({ ...draftPurEdit, supplierInvoiceNo: e.target.value })} />
              <Select label="المخزن المستلم" value={draftPurEdit.warehouseId} onChange={(e) => setDraftPurEdit({ ...draftPurEdit, warehouseId: e.target.value })} required>
                {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </Select>
              <Input label="ملاحظات" value={draftPurEdit.notes} onChange={(e) => setDraftPurEdit({ ...draftPurEdit, notes: e.target.value })} />
            </div>
            <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <div className="flex items-center justify-between">
                <span className="font-bold">بنود المسودة</span>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    setDraftPurEdit({
                      ...draftPurEdit,
                      lines: [...draftPurEdit.lines, { itemId: '', uomId: '', qty: '1', unitPrice: '0', discountValue: '0', taxRuleId: '' }],
                    })
                  }
                >
                  + إضافة بند
                </Button>
              </div>
              {draftPurEdit.lines.map((ln, idx) => (
                <div key={idx} className="grid gap-2 md:grid-cols-6 items-end">
                  <Select
                    label="الصنف"
                    value={ln.itemId}
                    onChange={(e) => {
                      const it = items.find((x) => String(x.id) === e.target.value);
                      const next = [...draftPurEdit.lines];
                      next[idx] = { ...ln, itemId: e.target.value, uomId: it ? String(it.base_uom_id) : ln.uomId, taxRuleId: it?.tax_rule_id ? String(it.tax_rule_id) : '' };
                      setDraftPurEdit({ ...draftPurEdit, lines: next });
                    }}
                    required
                  >
                    <option value="">اختر...</option>
                    {items.map((it) => <option key={it.id} value={it.id}>{it.code} - {it.name}</option>)}
                  </Select>
                  <Select label="الوحدة" value={ln.uomId} onChange={(e) => { const n = [...draftPurEdit.lines]; n[idx] = { ...ln, uomId: e.target.value }; setDraftPurEdit({ ...draftPurEdit, lines: n }); }} required>
                    <option value="">وحدة...</option>
                    {uoms.map((u) => <option key={u.id} value={u.id}>{u.name_ar}</option>)}
                  </Select>
                  <Input label="الكمية" type="number" step="0.01" value={ln.qty} onChange={(e) => { const n = [...draftPurEdit.lines]; n[idx] = { ...ln, qty: e.target.value }; setDraftPurEdit({ ...draftPurEdit, lines: n }); }} required />
                  <Input label="السعر" type="number" step="0.01" value={ln.unitPrice} onChange={(e) => { const n = [...draftPurEdit.lines]; n[idx] = { ...ln, unitPrice: e.target.value }; setDraftPurEdit({ ...draftPurEdit, lines: n }); }} required />
                  <Input label="الخصم" type="number" step="0.01" value={ln.discountValue} onChange={(e) => { const n = [...draftPurEdit.lines]; n[idx] = { ...ln, discountValue: e.target.value }; setDraftPurEdit({ ...draftPurEdit, lines: n }); }} />
                  <Button type="button" size="sm" variant="danger" disabled={draftPurEdit.lines.length <= 1} onClick={() => setDraftPurEdit({ ...draftPurEdit, lines: draftPurEdit.lines.filter((_, i) => i !== idx) })}>
                    حذف
                  </Button>
                </div>
              ))}
            </div>
            {draftPurTotals && (
              <div className="grid gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-700 dark:bg-slate-800/60 sm:grid-cols-4">
                <div><span className="text-slate-500">الإجمالي الفرعي:</span> <strong className="font-mono">{formatMoney(draftPurTotals.subtotalMinor)}</strong></div>
                <div><span className="text-slate-500">الخصم:</span> <strong className="font-mono text-amber-600">{formatMoney(draftPurTotals.discountMinor)}</strong></div>
                <div><span className="text-slate-500">الضريبة:</span> <strong className="font-mono text-sky-600">{formatMoney(draftPurTotals.taxMinor)}</strong></div>
                <div><span className="font-bold text-indigo-700 dark:text-indigo-300">الإجمالي النهائي:</span> <strong className="font-mono text-indigo-700 dark:text-indigo-200">{formatMoney(draftPurTotals.grandTotalMinor)}</strong></div>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setDraftPurEdit(null)}>إلغاء</Button>
              <Button type="submit">حفظ التعديلات</Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Controlled Purchase Invoice Amendment Modal */}
      <Modal open={Boolean(amendPurModal)} onClose={() => setAmendPurModal(null)} title={`تعديل موثق لفاتورة مشتريات مرحلة ${amendPurModal?.origDocNo ?? ''}`} size="xl">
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
                    lines: amendPurModal.lines.map((l) => ({
                      itemId: Number(l.itemId),
                      uomId: Number(l.uomId),
                      qty: Number(l.qty),
                      unitPrice: Number(l.unitPrice),
                      discountValue: Number(l.discountValue || 0),
                      taxRuleId: l.taxRuleId ? Number(l.taxRuleId) : null,
                    })),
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
            </div>
            <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <div className="flex items-center justify-between">
                <span className="font-bold">بنود الفاتورة المعدلة</span>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    setAmendPurModal({
                      ...amendPurModal,
                      lines: [...amendPurModal.lines, { itemId: '', uomId: uoms[0] ? String(uoms[0].id) : '', qty: '1', unitPrice: '0', discountValue: '0', taxRuleId: '' }],
                    })
                  }
                >
                  + إضافة صنف
                </Button>
              </div>
              {amendPurModal.lines.map((ln, idx) => (
                <div key={idx} className="grid gap-2 md:grid-cols-6 items-end">
                  <Select
                    label="الصنف"
                    value={ln.itemId}
                    onChange={(e) => {
                      const it = items.find((x) => String(x.id) === e.target.value);
                      const next = [...amendPurModal.lines];
                      next[idx] = { ...ln, itemId: e.target.value, uomId: it ? String(it.base_uom_id) : ln.uomId, taxRuleId: it?.tax_rule_id ? String(it.tax_rule_id) : '' };
                      setAmendPurModal({ ...amendPurModal, lines: next });
                    }}
                    required
                  >
                    <option value="">اختر...</option>
                    {items.map((it) => <option key={it.id} value={it.id}>{it.code} - {it.name}</option>)}
                  </Select>
                  <Select label="الوحدة" value={ln.uomId} onChange={(e) => { const n = [...amendPurModal.lines]; n[idx] = { ...ln, uomId: e.target.value }; setAmendPurModal({ ...amendPurModal, lines: n }); }} required>
                    {uoms.map((u) => <option key={u.id} value={u.id}>{u.name_ar}</option>)}
                  </Select>
                  <Input label="الكمية" type="number" step="0.01" value={ln.qty} onChange={(e) => { const n = [...amendPurModal.lines]; n[idx] = { ...ln, qty: e.target.value }; setAmendPurModal({ ...amendPurModal, lines: n }); }} required />
                  <Input label="السعر" type="number" step="0.01" value={ln.unitPrice} onChange={(e) => { const n = [...amendPurModal.lines]; n[idx] = { ...ln, unitPrice: e.target.value }; setAmendPurModal({ ...amendPurModal, lines: n }); }} required />
                  <Input label="الخصم" type="number" step="0.01" value={ln.discountValue} onChange={(e) => { const n = [...amendPurModal.lines]; n[idx] = { ...ln, discountValue: e.target.value }; setAmendPurModal({ ...amendPurModal, lines: n }); }} />
                  <Button type="button" size="sm" variant="danger" disabled={amendPurModal.lines.length <= 1} onClick={() => setAmendPurModal({ ...amendPurModal, lines: amendPurModal.lines.filter((_, i) => i !== idx) })}>
                    حذف
                  </Button>
                </div>
              ))}
            </div>
            {amendPurTotals && (
              <div className="grid gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-700 dark:bg-slate-800/60 sm:grid-cols-4">
                <div><span className="text-slate-500">الإجمالي الفرعي:</span> <strong className="font-mono">{formatMoney(amendPurTotals.subtotalMinor)}</strong></div>
                <div><span className="text-slate-500">الخصم:</span> <strong className="font-mono text-amber-600">{formatMoney(amendPurTotals.discountMinor)}</strong></div>
                <div><span className="text-slate-500">الضريبة:</span> <strong className="font-mono text-sky-600">{formatMoney(amendPurTotals.taxMinor)}</strong></div>
                <div><span className="font-bold text-indigo-700 dark:text-indigo-300">الإجمالي النهائي:</span> <strong className="font-mono text-indigo-700 dark:text-indigo-200">{formatMoney(amendPurTotals.grandTotalMinor)}</strong></div>
              </div>
            )}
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

      <DocumentInspectorModal
        target={inspectDoc}
        onClose={() => setInspectDoc(null)}
        onOpenParty={(kind, id, name) => {
          setInspectDoc(null);
          setPartyStmt({ kind, id, name });
        }}
        onEdit={
          inspectDoc?.docType === 'PURCHASE_INVOICE'
            ? () => {
                const found = invoices.find((i) => Number(i.id) === inspectDoc.docId);
                setInspectDoc(null);
                if (!found) return;
                const rawLines = (found.lines as Array<Record<string, unknown>>) ?? [];
                const mapped: PurLineDraft[] =
                  rawLines.length > 0
                    ? rawLines.map((l) => ({
                        itemId: String(l.item_id),
                        uomId: String(l.uom_id),
                        qty: String(Number(l.qty_scaled ?? 0) / 1_000_000),
                        unitPrice: String(Number(l.unit_price_minor ?? 0) / 10000),
                        discountValue: String(Number(l.discount_minor ?? 0) / 10000),
                        taxRuleId: l.tax_rule_id ? String(l.tax_rule_id) : '',
                      }))
                    : [{ itemId: '', uomId: '', qty: '1', unitPrice: '0', discountValue: '0', taxRuleId: '' }];
                if (found.status === 'POSTED') {
                  setAmendPurModal({
                    originalInvoiceId: Number(found.id),
                    origDocNo: String(found.doc_no),
                    supplierId: String(found.supplier_id),
                    supplierInvoiceNo: String(found.supplier_invoice_no ?? ''),
                    warehouseId: String(found.warehouse_id),
                    lines: mapped,
                    reason: '',
                    confirm1: false,
                    confirm2: false,
                    mgrPwd: '',
                  });
                } else if (found.status === 'DRAFT') {
                  setDraftPurEdit({
                    id: Number(found.id),
                    docNo: String(found.doc_no),
                    supplierId: String(found.supplier_id),
                    supplierInvoiceNo: String(found.supplier_invoice_no ?? ''),
                    warehouseId: String(found.warehouse_id),
                    paymentMode: (String(found.payment_mode || 'CREDIT') as 'CREDIT' | 'CASH' | 'PARTIAL'),
                    paidAmount: String(Number(found.paid_minor ?? 0) / 10000),
                    notes: String(found.notes ?? ''),
                    lines: mapped,
                  });
                }
              }
            : undefined
        }
      />
      <PartyStatementModal
        target={partyStmt}
        onClose={() => setPartyStmt(null)}
        onOpenDoc={(docType, docId, docNo) => {
          setPartyStmt(null);
          setInspectDoc({ docType, docId, docNo });
        }}
      />
      <ReportRunnerModal report={activeReport} onClose={() => setActiveReport(null)} />
    </div>
  );
}
