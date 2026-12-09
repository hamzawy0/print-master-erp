import React, { useEffect, useState } from 'react';
import { formatMoney, formatQty } from '@print-master/shared';
import { Edit3, Eye, FileText, MessageCircle, Plus, Printer, RotateCcw, Send, Trash2, Truck, UserPlus, XCircle } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useCustomization } from '../lib/customization.tsx';
import { useUndoDelete } from '../lib/undoDelete.tsx';
import { DocumentInspectorModal } from '../components/DocumentInspectorModal.tsx';
import { EnterpriseTable } from '../components/EnterpriseTable.tsx';
import { PartyStatementModal } from '../components/PartyStatementModal.tsx';
import { ReportRunnerModal, type ReportRef } from '../components/ReportRunnerModal.tsx';
import { Badge, Button, Card, Input, Modal, SearchSelect, Select, StatusBadge, Tabs } from '../components/ui.tsx';

interface InvoiceLineDraft {
  itemId: string;
  uomId: string;
  qty: string;
  unitPrice: string;
  discountValue: string;
  taxRuleId: string;
}

interface ReturnLineChoice {
  selected: boolean;
  salesInvoiceLineId?: number;
  itemId: number;
  itemName: string;
  uomId: number;
  uomName: string;
  origQty: number;
  qty: string;
  unitPrice: string;
  taxRuleId?: number | null;
}

export function SalesPage({
  onToast,
}: {
  company?: Record<string, unknown> | null;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}) {
  const { openDocPrint, openReportPrint, consumePendingAction } = useCustomization();
  const { requestDelete } = useUndoDelete();
  const [activeReport, setActiveReport] = useState<ReportRef | null>(null);
  const [partyStmt, setPartyStmt] = useState<{ kind: 'customer' | 'supplier'; id: number; name?: string } | null>(null);

  const [tab, setTab] = useState<'invoices' | 'deliveries' | 'returns' | 'orders' | 'quotations' | 'customers'>('invoices');
  const [invoices, setInvoices] = useState<Array<Record<string, unknown>>>([]);
  const [deliveries, setDeliveries] = useState<Array<Record<string, unknown>>>([]);
  const [returns, setReturns] = useState<Array<Record<string, unknown>>>([]);
  const [orders, setOrders] = useState<Array<Record<string, unknown>>>([]);
  const [quotations, setQuotations] = useState<Array<Record<string, unknown>>>([]);

  const [customers, setCustomers] = useState<
    Array<{
      id: number;
      name: string;
      code: string;
      internal_serial?: string;
      school_name?: string;
      organization_name?: string;
      customer_type?: string;
      region_id?: number | null;
      region_name?: string;
      address?: string;
      phone_primary?: string;
      email?: string;
      tax_reg_no?: string;
      sales_rep_id: number | null;
      sales_rep_name?: string;
      credit_limit_minor?: number;
      payment_term_days?: number;
      current_balance_minor?: number;
      total_sales_minor?: number;
      total_collections_minor?: number;
      status?: string;
      notes?: string;
    }>
  >([]);
  const [regions, setRegions] = useState<Array<{ id: number; name: string }>>([]);
  const [items, setItems] = useState<Array<{ id: number; code: string; name: string; base_uom_id: number; default_selling_price_minor: number; tax_rule_id: number | null }>>([]);
  const [warehouses, setWarehouses] = useState<Array<{ id: number; name: string; warehouse_type: string }>>([]);
  const [uoms, setUoms] = useState<Array<{ id: number; name_ar: string }>>([]);
  const [taxes, setTaxes] = useState<Array<{ id: number; name: string; rate_pct_scaled: number }>>([]);
  const [reps, setReps] = useState<Array<{ id: number; name: string }>>([]);
  const [treasuries, setTreasuries] = useState<Array<{ id: number; name: string }>>([]);

  // Quick add customer inline inside invoice + Full Customer CRUD Modal + Customer Statement Modal + Document Inspector
  const [showQuickCust, setShowQuickCust] = useState(false);
  const [quickCust, setQuickCust] = useState({ name: '', schoolName: '', phonePrimary: '', customerType: 'SCHOOL', paymentTermDays: '30' });
  const [showCustModal, setShowCustModal] = useState(false);
  const [editingCustId, setEditingCustId] = useState<number | null>(null);
  const [custForm, setCustForm] = useState({
    name: '',
    schoolName: '',
    organizationName: '',
    customerType: 'SCHOOL',
    regionId: '',
    address: '',
    phonePrimary: '',
    email: '',
    taxRegNo: '',
    salesRepId: '',
    creditLimit: '0',
    paymentTermDays: '30',
    status: 'ACTIVE',
    notes: '',
  });
  const [custStmtModal, setCustStmtModal] = useState<{
    customer: Record<string, unknown>;
    ledger: {
      openingBalanceMinor: number;
      closingBalanceMinor: number;
      totalDebitMinor: number;
      totalCreditMinor: number;
      rows: Array<{ entryNo: string; postingDate: string; sourceDocType?: string | null; sourceDocId?: number | null; description: string; debitMinor: number; creditMinor: number; runningBalanceMinor: number }>;
    };
    invoices: Array<Record<string, unknown>>;
    collections: Array<Record<string, unknown>>;
    returns: Array<Record<string, unknown>>;
    aging: { d0_30: number; d31_60: number; d61_90: number; d90_plus: number; overdueCount: number };
    repHistory: Array<Record<string, unknown>>;
  } | null>(null);
  const [custStmtTab, setCustStmtTab] = useState<'ledger' | 'invoices' | 'returns'>('ledger');
  const [custStmtFrom, setCustStmtFrom] = useState(`${new Date().getFullYear()}-01-01`);
  const [custStmtTo, setCustStmtTo] = useState(new Date().toISOString().slice(0, 10));
  const [inspectDoc, setInspectDoc] = useState<{ docType: string; docId: number; docNo: string; status?: string; partyKind?: 'customer' | 'supplier'; partyId?: number } | null>(null);

  // New Invoice Modal
  const [showNewInv, setShowNewInv] = useState(false);
  const [savingInv, setSavingInv] = useState(false);
  const [invDate, setInvDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [customerId, setCustomerId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [salesRepId, setSalesRepId] = useState('');
  const [itemHints, setItemHints] = useState<
    Record<
      string,
      {
        availableQtyScaled: number;
        totalOnHandScaled: number;
        lastCustomerPriceMinor: number | null;
        lastCustomerInvoiceDate: string | null;
      }
    >
  >({});

  const fetchItemHint = async (itemIdStr: string, whIdStr = warehouseId, custIdStr = customerId) => {
    if (!itemIdStr) return;
    const key = `${itemIdStr}:${whIdStr}:${custIdStr}`;
    try {
      const res = await apiRequest<{
        availableQtyScaled: number;
        totalOnHandScaled: number;
        lastCustomerPriceMinor: number | null;
        lastCustomerInvoiceDate: string | null;
      }>(
        `/api/sales-invoices/item-hints?itemId=${encodeURIComponent(itemIdStr)}&warehouseId=${encodeURIComponent(whIdStr)}&customerId=${encodeURIComponent(custIdStr)}`
      );
      setItemHints((prev) => ({ ...prev, [key]: res }));
    } catch {
      // ignore offline
    }
  };
  const [paymentMode, setPaymentMode] = useState<'CREDIT' | 'CASH' | 'PARTIAL'>('CREDIT');
  const [deliveryMethod, setDeliveryMethod] = useState<'COMPANY_TRUCK' | 'REP' | 'SHIPPING_CO' | 'PICKUP'>('COMPANY_TRUCK');
  const [deliveryMode, setDeliveryMode] = useState<'IMMEDIATE' | 'DEFERRED_DELIVERY_NOTES'>('IMMEDIATE');
  const [treasuryId, setTreasuryId] = useState('');
  const [paidAmount, setPaidAmount] = useState('0');
  const [invDiscType, setInvDiscType] = useState<'FIXED' | 'PERCENT'>('FIXED');
  const [invDiscVal, setInvDiscVal] = useState('0');
  const [shippingCost, setShippingCost] = useState('0');
  const [invLines, setInvLines] = useState<InvoiceLineDraft[]>([
    { itemId: '', uomId: '', qty: '1', unitPrice: '0', discountValue: '0', taxRuleId: '' },
  ]);

  // Controlled Amend Posted Invoice Modal
  const [amendModal, setAmendModal] = useState<{
    originalInvoiceId: number;
    origDocNo: string;
    customerId: string;
    salesRepId: string;
    warehouseId: string;
    invoiceDiscountType: 'FIXED' | 'PERCENT';
    invoiceDiscountValue: string;
    lines: InvoiceLineDraft[];
    reason: string;
    confirmStep1: boolean;
    confirmStep2: boolean;
    managerPassword: string;
    notes: string;
  } | null>(null);

  // Quick Cancel / Reversal Modal
  const [cancelModal, setCancelModal] = useState<{
    docId: number;
    docNo: string;
    preview: Record<string, unknown>;
    reason: string;
    confirm1: boolean;
    confirm2: boolean;
    mgrPwd: string;
  } | null>(null);

  // Full Draft Invoice Edit Modal
  const [draftEdit, setDraftEdit] = useState<{
    id: number;
    docNo: string;
    customerId: string;
    salesRepId: string;
    warehouseId: string;
    paymentMode: 'CREDIT' | 'CASH' | 'PARTIAL';
    paidAmount: string;
    invoiceDiscountValue: string;
    notes: string;
    lines: InvoiceLineDraft[];
  } | null>(null);

  // WhatsApp Modal
  const [waModal, setWaModal] = useState<{
    entityId: number;
    customerId: number;
    customerName: string;
    docNo: string;
    phone: string;
    messageBody: string;
    clickToChatUrl: string;
  } | null>(null);

  // Partial Delivery Modal
  const [showDelivery, setShowDelivery] = useState(false);
  const [dnInvId, setDnInvId] = useState('');
  const [dnCustId, setDnCustId] = useState('');
  const [dnWhId, setDnWhId] = useState('');
  const [dnItemId, setDnItemId] = useState('');
  const [dnUomId, setDnUomId] = useState('');
  const [dnQty, setDnQty] = useState('1');
  const [dnCost, setDnCost] = useState('0');
  const [dnTreasuryId, setDnTreasuryId] = useState('');

  // Pre-filled Multi-Line Sales Return Modal
  const [showReturn, setShowReturn] = useState(false);
  const [retInvId, setRetInvId] = useState('');
  const [retWhId, setRetWhId] = useState('');
  const [retReason, setRetReason] = useState('');
  const [retLines, setRetLines] = useState<ReturnLineChoice[]>([]);

  const loadAll = async () => {
    const [invs, dns, rets, ords, qts, custs, regs, itms, whs, um, tx, rp, trs] = await Promise.all([
      apiRequest<Array<Record<string, unknown>>>('/api/sales-invoices'),
      apiRequest<Array<Record<string, unknown>>>('/api/delivery-notes'),
      apiRequest<Array<Record<string, unknown>>>('/api/sales-returns'),
      apiRequest<Array<Record<string, unknown>>>('/api/sales-orders'),
      apiRequest<Array<Record<string, unknown>>>('/api/sales-quotations'),
      apiRequest<typeof customers>('/api/customers'),
      apiRequest<typeof regions>('/api/regions'),
      apiRequest<typeof items>('/api/items'),
      apiRequest<typeof warehouses>('/api/warehouses'),
      apiRequest<typeof uoms>('/api/uoms'),
      apiRequest<typeof taxes>('/api/tax-rules'),
      apiRequest<typeof reps>('/api/sales-reps'),
      apiRequest<typeof treasuries>('/api/treasuries'),
    ]);
    setInvoices(invs);
    setDeliveries(dns);
    setReturns(rets);
    setOrders(ords);
    setQuotations(qts);
    setCustomers(custs);
    setRegions(regs);
    setItems(itms);
    setWarehouses(whs);
    setUoms(um);
    setTaxes(tx);
    setReps(rp);
    setTreasuries(trs);

    const finWh = whs.find((w) => w.warehouse_type === 'FINISHED_GOODS') ?? whs[0];
    if (finWh && !warehouseId) setWarehouseId(String(finWh.id));
    if (finWh && !dnWhId) setDnWhId(String(finWh.id));
    if (finWh && !retWhId) setRetWhId(String(finWh.id));
    if (trs[0] && !treasuryId) setTreasuryId(String(trs[0].id));
  };

  const openCustomerStatement = async (id: number, from = custStmtFrom, to = custStmtTo) => {
    const res = await apiRequest<NonNullable<typeof custStmtModal>>(
      `/api/customers/${id}/statement?fromDate=${encodeURIComponent(from)}&toDate=${encodeURIComponent(to)}`
    );
    setCustStmtModal(res);
  };

  const openNewCustomerModal = () => {
    setEditingCustId(null);
    setCustForm({
      name: '',
      schoolName: '',
      organizationName: '',
      customerType: 'SCHOOL',
      regionId: regions[0] ? String(regions[0].id) : '',
      address: '',
      phonePrimary: '',
      email: '',
      taxRegNo: '',
      salesRepId: reps[0] ? String(reps[0].id) : '',
      creditLimit: '0',
      paymentTermDays: '30',
      status: 'ACTIVE',
      notes: '',
    });
    setShowCustModal(true);
  };

  const openEditCustomerModal = (c: (typeof customers)[number]) => {
    setEditingCustId(c.id);
    setCustForm({
      name: c.name ?? '',
      schoolName: c.school_name ?? '',
      organizationName: c.organization_name ?? '',
      customerType: c.customer_type ?? 'SCHOOL',
      regionId: c.region_id ? String(c.region_id) : '',
      address: c.address ?? '',
      phonePrimary: c.phone_primary ?? '',
      email: c.email ?? '',
      taxRegNo: c.tax_reg_no ?? '',
      salesRepId: c.sales_rep_id ? String(c.sales_rep_id) : '',
      creditLimit: String(Number(c.credit_limit_minor ?? 0) / 10000),
      paymentTermDays: String(c.payment_term_days ?? 30),
      status: c.status ?? 'ACTIVE',
      notes: c.notes ?? '',
    });
    setShowCustModal(true);
  };

  const handleSaveCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingCustId) {
        await apiRequest(`/api/customers/${editingCustId}`, {
          method: 'PUT',
          body: {
            name: custForm.name,
            schoolName: custForm.schoolName || null,
            organizationName: custForm.organizationName || null,
            customerType: custForm.customerType,
            regionId: custForm.regionId ? Number(custForm.regionId) : null,
            address: custForm.address || null,
            phonePrimary: custForm.phonePrimary || null,
            email: custForm.email || null,
            taxRegNo: custForm.taxRegNo || null,
            creditLimit: Number(custForm.creditLimit || 0),
            paymentTermDays: Number(custForm.paymentTermDays || 0),
            status: custForm.status,
            notes: custForm.notes || null,
          },
        });
        onToast('تم تعديل بيانات العميل بنجاح');
      } else {
        const res = await apiRequest<{ id: number; code: string }>('/api/customers', {
          method: 'POST',
          body: {
            name: custForm.name,
            schoolName: custForm.schoolName || undefined,
            organizationName: custForm.organizationName || undefined,
            customerType: custForm.customerType,
            regionId: custForm.regionId ? Number(custForm.regionId) : null,
            address: custForm.address || undefined,
            phonePrimary: custForm.phonePrimary || undefined,
            email: custForm.email || undefined,
            taxRegNo: custForm.taxRegNo || undefined,
            salesRepId: custForm.salesRepId ? Number(custForm.salesRepId) : null,
            creditLimit: Number(custForm.creditLimit || 0),
            paymentTermDays: Number(custForm.paymentTermDays || 0),
            notes: custForm.notes || undefined,
          },
        });
        onToast(`تم إضافة العميل بنجاح (${res.code})`);
      }
      setShowCustModal(false);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر حفظ بيانات العميل', 'err');
    }
  };

  const handleQuickAddCustomer = async () => {
    if (!quickCust.name.trim()) {
      onToast('أدخل اسم العميل أولًا', 'err');
      return;
    }
    try {
      const created = await apiRequest<{ id: number; code: string }>('/api/customers', {
        method: 'POST',
        body: {
          name: quickCust.name.trim(),
          schoolName: quickCust.schoolName.trim() || undefined,
          phonePrimary: quickCust.phonePrimary.trim() || undefined,
          customerType: quickCust.customerType,
          paymentTermDays: Number(quickCust.paymentTermDays || 30),
          salesRepId: salesRepId ? Number(salesRepId) : null,
        },
      });
      await loadAll();
      setCustomerId(String(created.id));
      setShowQuickCust(false);
      setQuickCust({ name: '', schoolName: '', phonePrimary: '', customerType: 'SCHOOL', paymentTermDays: '30' });
      onToast(`تم إنشاء العميل (${created.code}) وتحديده تلقائيًا بالفاتورة`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر إضافة العميل السريع', 'err');
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    if (consumePendingAction('new_sales_invoice')) setShowNewInv(true);
    if (consumePendingAction('new_sales_return')) {
      setTab('returns');
      setShowReturn(true);
    }
  });

  const openReturnForInvoice = (inv: Record<string, unknown>) => {
    const lines = (inv.lines as Array<Record<string, unknown>>) ?? [];
    setRetInvId(String(inv.id));
    setRetWhId(String(inv.warehouse_id));
    setRetReason('');
    setRetLines(
      lines.map((l) => {
        const origQty = Number(l.qty_scaled ?? 0) / 1_000_000;
        return {
          selected: true,
          salesInvoiceLineId: Number(l.id),
          itemId: Number(l.item_id),
          itemName: `${String(l.item_code ?? '')} - ${String(l.item_name ?? '')}`,
          uomId: Number(l.uom_id),
          uomName: String(l.uom_name ?? ''),
          origQty,
          qty: String(origQty),
          unitPrice: String(Number(l.unit_price_minor ?? 0) / 10000),
          taxRuleId: l.tax_rule_id ? Number(l.tax_rule_id) : null,
        };
      })
    );
    setShowReturn(true);
  };

  const openAmendForInvoice = (inv: Record<string, unknown>) => {
    const lines = (inv.lines as Array<Record<string, unknown>>) ?? [];
    setAmendModal({
      originalInvoiceId: Number(inv.id),
      origDocNo: String(inv.doc_no),
      customerId: String(inv.customer_id),
      salesRepId: inv.sales_rep_id ? String(inv.sales_rep_id) : '',
      warehouseId: String(inv.warehouse_id),
      invoiceDiscountType: inv.invoice_discount_type === 'PERCENT' ? 'PERCENT' : 'FIXED',
      invoiceDiscountValue: String(Number(inv.invoice_discount_minor ?? 0) / 10000),
      lines: lines.map((l) => ({
        itemId: String(l.item_id),
        uomId: String(l.uom_id),
        qty: String(Number(l.qty_scaled ?? 0) / 1_000_000),
        unitPrice: String(Number(l.unit_price_minor ?? 0) / 10000),
        discountValue: String(Number(l.discount_minor ?? 0) / 10000),
        taxRuleId: l.tax_rule_id ? String(l.tax_rule_id) : '',
      })),
      reason: '',
      confirmStep1: false,
      confirmStep2: false,
      managerPassword: '',
      notes: String(inv.notes ?? ''),
    });
  };

  const handleOpenCancel = async (inv: Record<string, unknown>) => {
    try {
      const preview = await apiRequest<Record<string, unknown>>('/api/documents/preview-reversal', {
        method: 'POST',
        body: { docType: 'SALES_INVOICE', docId: Number(inv.id) },
      });
      setCancelModal({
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

  const handleCreateInvoice = async (e: React.FormEvent, asDraft = false) => {
    e.preventDefault();
    if (savingInv) return;
    setSavingInv(true);
    try {
      const res = await apiRequest<{ queuedOffline?: boolean; message?: string; doc_no?: string; id?: number }>('/api/sales-invoices', {
        method: 'POST',
        queueIfOffline: true,
        offlineLabel: 'فاتورة مبيعات جديدة',
        body: {
          customerId: Number(customerId),
          salesRepId: salesRepId ? Number(salesRepId) : null,
          warehouseId: Number(warehouseId),
          invoiceDate: invDate || undefined,
          paymentMode,
          deliveryMethod,
          deliveryMode,
          treasuryId: treasuryId ? Number(treasuryId) : null,
          paidAmount: Number(paidAmount || 0),
          invoiceDiscountType: invDiscType,
          invoiceDiscountValue: Number(invDiscVal || 0),
          shippingCost: Number(shippingCost || 0),
          postImmediately: !asDraft,
          lines: invLines.map((l) => ({
            itemId: Number(l.itemId),
            uomId: Number(l.uomId),
            qty: Number(l.qty),
            unitPrice: Number(l.unitPrice),
            discountType: 'FIXED',
            discountValue: Number(l.discountValue || 0),
            taxRuleId: l.taxRuleId ? Number(l.taxRuleId) : null,
          })),
        },
      });
      onToast(res.queuedOffline ? res.message! : `تم حفظ الفاتورة بنجاح (${res.doc_no ?? ''})`);
      setShowNewInv(false);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'فشل إصدار الفاتورة', 'err');
    } finally {
      setSavingInv(false);
    }
  };

  const openWhatsapp = async (invId: number) => {
    try {
      const prep = await apiRequest<{
        customerId: number;
        customerName: string;
        docNo: string;
        phone: string;
        messageBody: string;
        clickToChatUrl: string;
      }>(`/api/whatsapp/prepare-invoice/${invId}`, { method: 'POST', body: {} });
      setWaModal({ entityId: invId, ...prep });
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر تجهيز رسالة واتساب', 'err');
    }
  };

  const handleSendWhatsapp = async (channel: 'CLOUD_API' | 'CLICK_TO_CHAT') => {
    if (!waModal) return;
    try {
      const res = await apiRequest<{ status: string; errorMessage?: string }>('/api/whatsapp/send', {
        method: 'POST',
        body: {
          entityType: 'SALES_INVOICE',
          entityId: waModal.entityId,
          customerId: waModal.customerId,
          phone: waModal.phone,
          docNo: waModal.docNo,
          messageBody: waModal.messageBody,
          channel,
        },
      });
      if (channel === 'CLICK_TO_CHAT') {
        window.open(waModal.clickToChatUrl, '_blank', 'noopener,noreferrer');
        onToast('تم فتح رابط واتساب (تم تسجيل الحالة: فتح واتساب فقط)');
      } else {
        onToast(
          res.status === 'SENT'
            ? 'تم إرسال الفاتورة ومرفق PDF عبر WhatsApp Business API بنجاح'
            : `تعذر الإرسال عبر API: ${res.errorMessage ?? ''}`,
          res.status === 'SENT' ? 'ok' : 'err'
        );
      }
      setWaModal(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'فشل الإرسال', 'err');
    }
  };

  const handleCreateDelivery = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/delivery-notes', {
        method: 'POST',
        body: {
          customerId: Number(dnCustId),
          salesInvoiceId: dnInvId ? Number(dnInvId) : null,
          deliveryMethod: 'COMPANY_TRUCK',
          deliveryCost: Number(dnCost || 0),
          treasuryId: Number(dnCost || 0) > 0 && dnTreasuryId ? Number(dnTreasuryId) : null,
          lines: [
            {
              warehouseId: Number(dnWhId),
              itemId: Number(dnItemId),
              uomId: Number(dnUomId),
              qtyDelivered: Number(dnQty),
            },
          ],
        },
      });
      onToast('تم تسجيل إذن التسليم وتحديث المخزون وتكلفة المبيعات');
      setShowDelivery(false);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر تسجيل إذن التسليم', 'err');
    }
  };

  const handleCreateReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    const chosen = retLines.filter((l) => l.selected && Number(l.qty) > 0);
    if (chosen.length === 0) {
      onToast('اختر بندًا واحدًا على الأقل لإرجاعه', 'err');
      return;
    }
    try {
      const res = await apiRequest<{ id?: number; docNo?: string }>('/api/sales-returns', {
        method: 'POST',
        body: {
          salesInvoiceId: Number(retInvId),
          warehouseId: Number(retWhId),
          reason: retReason,
          lines: chosen.map((c) => ({
            salesInvoiceLineId: c.salesInvoiceLineId ?? null,
            itemId: c.itemId,
            uomId: c.uomId,
            qty: Number(c.qty),
            unitPrice: Number(c.unitPrice),
            taxRuleId: c.taxRuleId ?? null,
          })),
        },
      });
      onToast(`تم تسجيل مرتجع المبيعات ${res.docNo ?? ''} وعكس الضريبة والمخزون والعمولة`);
      setShowReturn(false);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر تسجيل المرتجع', 'err');
    }
  };

  const computeTotals = (
    lines: InvoiceLineDraft[],
    discType: 'FIXED' | 'PERCENT',
    discValStr: string,
    shippingStr: string,
    mode: 'CREDIT' | 'CASH' | 'PARTIAL',
    paidStr: string
  ) => {
    let subtotal = 0;
    let lineDiscount = 0;
    let totalTax = 0;
    for (const l of lines) {
      const qty = Math.max(0, Number(l.qty) || 0);
      const price = Math.max(0, Number(l.unitPrice) || 0);
      const gross = qty * price;
      const lDisc = Math.min(gross, Math.max(0, Number(l.discountValue) || 0));
      const taxable = Math.max(0, gross - lDisc);
      const tr = taxes.find((t) => String(t.id) === l.taxRuleId);
      const ratePct = tr ? tr.rate_pct_scaled / 10000 : 0;
      const taxAmt = taxable * (ratePct / 100);
      subtotal += gross;
      lineDiscount += lDisc;
      totalTax += taxAmt;
    }
    const netAfterLineDisc = Math.max(0, subtotal - lineDiscount);
    const rawInvDisc = Math.max(0, Number(discValStr) || 0);
    const invDiscount = discType === 'PERCENT' ? netAfterLineDisc * (Math.min(100, rawInvDisc) / 100) : Math.min(netAfterLineDisc, rawInvDisc);
    const totalDiscount = lineDiscount + invDiscount;
    const shipping = Math.max(0, Number(shippingStr) || 0);
    const grandTotal = Math.max(0, subtotal - totalDiscount + totalTax + shipping);
    const paid = mode === 'CASH' ? grandTotal : mode === 'PARTIAL' ? Math.min(grandTotal, Math.max(0, Number(paidStr) || 0)) : 0;
    const remaining = Math.max(0, grandTotal - paid);
    return {
      subtotalMinor: Math.round(subtotal * 10000),
      discountMinor: Math.round(totalDiscount * 10000),
      taxMinor: Math.round(totalTax * 10000),
      shippingMinor: Math.round(shipping * 10000),
      grandTotalMinor: Math.round(grandTotal * 10000),
      paidMinor: Math.round(paid * 10000),
      remainingMinor: Math.round(remaining * 10000),
    };
  };

  const newInvTotals = computeTotals(invLines, invDiscType, invDiscVal, shippingCost, paymentMode, paidAmount);
  const draftTotals = draftEdit ? computeTotals(draftEdit.lines, 'FIXED', draftEdit.invoiceDiscountValue, '0', draftEdit.paymentMode, draftEdit.paidAmount) : null;
  const amendTotals = amendModal ? computeTotals(amendModal.lines, amendModal.invoiceDiscountType, amendModal.invoiceDiscountValue, '0', 'CREDIT', '0') : null;

  const handleDeleteInvoice = (r: Record<string, unknown>) => {
    const docNo = String(r.doc_no);
    const isPosted = r.status === 'POSTED';
    requestDelete({
      label: `فاتورة المبيعات ${docNo}`,
      note: isPosted
        ? 'سيتم عكس الفاتورة محاسبيًا ومخزنيًا وتخفيض رصيد العميل تلقائيًا بعد انتهاء مهلة التراجع (15 ثانية).'
        : 'سيتم حذف مسودة الفاتورة نهائيًا بعد انتهاء مهلة التراجع (15 ثانية).',
      requirePassword: isPosted,
      onCommit: async (pwd) => {
        if (isPosted) {
          await apiRequest('/api/documents/execute-cancellation', {
            method: 'POST',
            body: {
              docType: 'SALES_INVOICE',
              docId: Number(r.id),
              reason: 'حذف الفاتورة بواسطة المستخدم',
              confirmStep1: true,
              confirmStep2: true,
              managerPassword: pwd || undefined,
              markAmended: false,
            },
          });
        } else {
          await apiRequest(`/api/sales-invoices/${r.id}`, { method: 'DELETE' });
        }
        await loadAll();
      },
      onDone: (ok, msg) => onToast(msg, ok ? 'ok' : 'err'),
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          active={tab}
          onChange={(id) => setTab(id as typeof tab)}
          tabs={[
            { id: 'invoices', label: 'فواتير المبيعات', count: invoices.length },
            { id: 'customers', label: 'العملاء وأرصدتهم', count: customers.length },
            { id: 'deliveries', label: 'أذون التسليم والتوريد', count: deliveries.length },
            { id: 'returns', label: 'مرتجعات المبيعات', count: returns.length },
            { id: 'orders', label: 'أوامر البيع المحجوزة', count: orders.length },
            { id: 'quotations', label: 'عروض الأسعار', count: quotations.length },
          ]}
        />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={openNewCustomerModal}>
            <UserPlus className="h-4 w-4" />
            عميل جديد
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setShowDelivery(true)}>
            <Truck className="h-4 w-4" />
            إذن تسليم جديد
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              const firstPosted = invoices.find((i) => i.status === 'POSTED');
              if (firstPosted) openReturnForInvoice(firstPosted);
              else setShowReturn(true);
            }}
          >
            <RotateCcw className="h-4 w-4" />
            مرتجع مبيعات
          </Button>
          <Button size="sm" onClick={() => setShowNewInv(true)}>
            <Plus className="h-4 w-4" />
            فاتورة مبيعات جديدة
          </Button>
        </div>
      </div>

      {tab === 'invoices' && (
        <Card title="سجل فواتير المبيعات (طباعة مستندية احترافية + مرتجع مباشر + تعديل وإلغاء موثق)">
          <EnterpriseTable
            screenCode="sales_invoices"
            title="فواتير المبيعات"
            rows={invoices}
            columns={[
              {
                key: 'doc_no',
                label: 'رقم الفاتورة',
                render: (r) => (
                  <button
                    onClick={() =>
                      setInspectDoc({
                        docType: 'SALES_INVOICE',
                        docId: Number(r.id),
                        docNo: String(r.doc_no),
                        status: String(r.status),
                        partyKind: 'customer',
                        partyId: Number(r.customer_id),
                      })
                    }
                    className="font-mono font-bold text-sky-600 hover:underline dark:text-sky-400"
                  >
                    {String(r.doc_no)}
                  </button>
                ),
              },
              { key: 'invoice_date', label: 'التاريخ' },
              {
                key: 'customer_name',
                label: 'العميل',
                render: (r) => (
                  <button
                    onClick={() => setPartyStmt({ kind: 'customer', id: Number(r.customer_id), name: String(r.customer_name) })}
                    className="font-bold text-indigo-600 hover:underline dark:text-indigo-400 text-right"
                  >
                    {String(r.customer_name)}
                  </button>
                ),
              },
              { key: 'sales_rep_name', label: 'المندوب' },
              { key: 'total_minor', label: 'الإجمالي', render: (r) => formatMoney(Number(r.total_minor)), exportValue: (r) => Number(r.total_minor) / 10000 },
              { key: 'paid_minor', label: 'المدفوع', render: (r) => formatMoney(Number(r.paid_minor)) },
              { key: 'remaining_minor', label: 'المتبقي', render: (r) => formatMoney(Number(r.remaining_minor)) },
              {
                key: 'linkedReturns',
                label: 'المرتجعات',
                render: (r) => {
                  const rets = (r.linkedReturns as Array<{ id: number; doc_no: string; total_minor: number }>) ?? [];
                  return rets.length > 0 ? (
                    <Badge tone="amber">{rets.length} مرتجع ({formatMoney(rets.reduce((s, x) => s + Number(x.total_minor), 0))})</Badge>
                  ) : (
                    '—'
                  );
                },
              },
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
                          docType: 'SALES_INVOICE',
                          docId: Number(r.id),
                          docNo: String(r.doc_no),
                          status: String(r.status),
                          partyKind: 'customer',
                          partyId: Number(r.customer_id),
                        })
                      }
                      title="عرض الفاتورة"
                    >
                      <Eye className="h-3.5 w-3.5 text-sky-600" />
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => openDocPrint('SALES_INVOICE', Number(r.id))} title="معاينة وطباعة مستند رسمي">
                      <Printer className="h-3.5 w-3.5" /> طباعة
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => openWhatsapp(Number(r.id))} title="إرسال واتساب">
                      <MessageCircle className="h-3.5 w-3.5 text-emerald-600" />
                    </Button>
                    {r.status === 'POSTED' && (
                      <>
                        <Button size="sm" variant="secondary" onClick={() => openReturnForInvoice(r)} title="عمل مرتجع مباشر على الفاتورة">
                          <RotateCcw className="h-3.5 w-3.5 text-amber-600" /> مرتجع
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => openAmendForInvoice(r)} title="تعديل الفاتورة">
                          <Edit3 className="h-3.5 w-3.5 text-indigo-600" />
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => handleDeleteInvoice(r)} title="حذف الفاتورة">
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
                            await apiRequest(`/api/sales-invoices/${r.id}/post`, { method: 'POST', body: {} });
                            onToast('تم اعتماد وترحيل الفاتورة');
                            await loadAll();
                          }}
                        >
                          ترحيل
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            const lines = ((r.lines as Array<Record<string, unknown>>) ?? []).map((l) => ({
                              itemId: String(l.item_id),
                              uomId: String(l.uom_id),
                              qty: String(Number(l.qty_scaled ?? 0) / 1_000_000),
                              unitPrice: String(Number(l.unit_price_minor ?? 0) / 10000),
                              discountValue: String(Number(l.discount_minor ?? 0) / 10000),
                              taxRuleId: l.tax_rule_id ? String(l.tax_rule_id) : '',
                            }));
                            setDraftEdit({
                              id: Number(r.id),
                              docNo: String(r.doc_no),
                              customerId: String(r.customer_id),
                              salesRepId: r.sales_rep_id ? String(r.sales_rep_id) : '',
                              warehouseId: String(r.warehouse_id),
                              paymentMode: (String(r.payment_mode || 'CREDIT') as 'CREDIT' | 'CASH' | 'PARTIAL'),
                              paidAmount: String(Number(r.paid_minor ?? 0) / 10000),
                              invoiceDiscountValue: String(Number(r.invoice_discount_minor ?? 0) / 10000),
                              notes: String(r.notes ?? ''),
                              lines: lines.length > 0 ? lines : [{ itemId: '', uomId: '', qty: '1', unitPrice: '0', discountValue: '0', taxRuleId: '' }],
                            });
                          }}
                          title="تعديل المسودة بالكامل (الأصناف والكميات والعميل)"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => handleDeleteInvoice(r)}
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

      {tab === 'customers' && (
        <Card
          title="دليل العملاء والمدارس والمكتبات — الأرصدة وكشوف الحساب"
          actions={
            <Button size="sm" onClick={openNewCustomerModal}>
              <UserPlus className="h-4 w-4" /> إضافة عميل جديد
            </Button>
          }
        >
          <EnterpriseTable
            screenCode="sales_customers"
            title="دليل العملاء"
            rows={customers as Array<Record<string, unknown>>}
            columns={[
              { key: 'code', label: 'الكود', render: (r) => <span className="font-mono font-bold">{String(r.code)}</span> },
              { key: 'name', label: 'اسم العميل' },
              { key: 'school_name', label: 'المدرسة / المكتبة', render: (r) => String(r.school_name ?? r.organization_name ?? '—') },
              { key: 'phone_primary', label: 'الهاتف' },
              { key: 'region_name', label: 'المنطقة', render: (r) => String(r.region_name ?? '—') },
              { key: 'sales_rep_name', label: 'المندوب', render: (r) => String(r.sales_rep_name ?? '—') },
              { key: 'total_sales_minor', label: 'إجمالي المبيعات', render: (r) => formatMoney(Number(r.total_sales_minor ?? 0)) },
              { key: 'total_collections_minor', label: 'التحصيلات', render: (r) => formatMoney(Number(r.total_collections_minor ?? 0)) },
              {
                key: 'current_balance_minor',
                label: 'الرصيد الحالي',
                render: (r) => <strong className="font-mono text-indigo-700 dark:text-indigo-300">{formatMoney(Number(r.current_balance_minor ?? 0))}</strong>,
              },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status ?? 'ACTIVE')} /> },
              {
                key: 'actions',
                label: 'كشف الحساب والإدارة',
                render: (r) => (
                  <div className="flex flex-wrap gap-1">
                    <Button size="sm" variant="emerald" onClick={() => setPartyStmt({ kind: 'customer', id: Number(r.id), name: String(r.name) })}>
                      <FileText className="h-3.5 w-3.5" /> كشف حساب
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => openEditCustomerModal(r as unknown as (typeof customers)[number])} title="تعديل بيانات العميل">
                      <Edit3 className="h-3.5 w-3.5 text-indigo-600" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      title="حذف العميل"
                      onClick={() =>
                        requestDelete({
                          label: `العميل ${String(r.name)}`,
                          note: 'في حال وجود حركات مرتبطة بالعميل سيتم أرشفته لحماية الحسابات، وإلا سيتم حذفه نهائيًا.',
                          onCommit: async () => {
                            const res = await apiRequest<{ mode: string }>(`/api/customers/${r.id}`, { method: 'DELETE' });
                            onToast(res.mode === 'ARCHIVED' ? 'تم أرشفة العميل لارتباطه بحركات مالية سابقة' : 'تم حذف العميل نهائيًا');
                            await loadAll();
                          },
                          onDone: (ok, msg) => {
                            if (!ok) onToast(msg, 'err');
                          },
                        })
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5 text-rose-600" />
                    </Button>
                  </div>
                ),
              },
            ]}
          />
        </Card>
      )}

      {tab === 'deliveries' && (
        <Card title="أذون التسليم الجزئي والمتعدد">
          <EnterpriseTable
            screenCode="delivery_notes"
            title="أذون التسليم"
            rows={deliveries}
            columns={[
              { key: 'doc_no', label: 'رقم الإذن' },
              { key: 'delivery_date', label: 'التاريخ' },
              { key: 'customer_name', label: 'العميل' },
              { key: 'invoice_doc_no', label: 'الفاتورة المرتبطة' },
              { key: 'delivery_method', label: 'وسيلة التسليم' },
              { key: 'delivery_cost_minor', label: 'مصروف التوصيل', render: (r) => formatMoney(Number(r.delivery_cost_minor)) },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
              {
                key: 'actions',
                label: 'طباعة الإذن',
                render: (r) => (
                  <Button size="sm" variant="secondary" onClick={() => openDocPrint('DELIVERY_NOTE', Number(r.id))}>
                    <Printer className="h-3.5 w-3.5" /> طباعة إذن التسليم
                  </Button>
                ),
              },
            ]}
          />
        </Card>
      )}

      {tab === 'returns' && (
        <Card title="مرتجعات المبيعات المرتبطة بالفواتير">
          <EnterpriseTable
            screenCode="sales_returns"
            title="مرتجعات المبيعات"
            rows={returns}
            columns={[
              { key: 'doc_no', label: 'رقم المرتجع' },
              { key: 'return_date', label: 'التاريخ' },
              { key: 'customer_name', label: 'العميل' },
              { key: 'invoice_doc_no', label: 'الفاتورة الأصلية' },
              { key: 'total_minor', label: 'قيمة المرتجع', render: (r) => formatMoney(Number(r.total_minor)) },
              { key: 'reason', label: 'السبب' },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
              {
                key: 'actions',
                label: 'طباعة',
                render: (r) => (
                  <Button size="sm" variant="secondary" onClick={() => openDocPrint('SALES_RETURN', Number(r.id))}>
                    <Printer className="h-3.5 w-3.5" /> طباعة الإشعار
                  </Button>
                ),
              },
            ]}
          />
        </Card>
      )}

      {tab === 'orders' && (
        <Card title="أوامر البيع وحجز المخزون">
          <EnterpriseTable
            screenCode="sales_orders"
            title="أوامر البيع"
            rows={orders}
            columns={[
              { key: 'doc_no', label: 'رقم الأمر' },
              { key: 'order_date', label: 'التاريخ' },
              { key: 'customer_name', label: 'العميل' },
              { key: 'warehouse_name', label: 'المخزن' },
              { key: 'total_minor', label: 'الإجمالي', render: (r) => formatMoney(Number(r.total_minor)) },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
            ]}
          />
        </Card>
      )}

      {tab === 'quotations' && (
        <Card title="عروض الأسعار">
          <EnterpriseTable
            screenCode="sales_quotations"
            title="عروض الأسعار"
            rows={quotations}
            columns={[
              { key: 'doc_no', label: 'رقم العرض' },
              { key: 'quote_date', label: 'التاريخ' },
              { key: 'valid_until', label: 'صالح حتى' },
              { key: 'customer_name', label: 'العميل' },
              { key: 'total_minor', label: 'الإجمالي', render: (r) => formatMoney(Number(r.total_minor)) },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
            ]}
          />
        </Card>
      )}

      {/* New Sales Invoice Modal */}
      <Modal
        open={showNewInv}
        onClose={() => setShowNewInv(false)}
        title="إنشاء فاتورة مبيعات جديدة"
        size="xl"
        confirmOnClose={Boolean(customerId) || invLines.some((l) => Boolean(l.itemId))}
      >
        <form
          onSubmit={(e) => handleCreateInvoice(e, false)}
          onKeyDown={(e) => {
            if (e.altKey && (e.key.toLowerCase() === 'n' || e.code === 'KeyN')) {
              e.preventDefault();
              setInvLines((p) => [...p, { itemId: '', uomId: '', qty: '1', unitPrice: '0', discountValue: '0', taxRuleId: '' }]);
            } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleCreateInvoice(e as unknown as React.FormEvent, false);
            }
          }}
          className="space-y-4"
        >
          <div className="grid gap-3 md:grid-cols-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">العميل *</span>
                <button
                  type="button"
                  onClick={() => setShowQuickCust((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:text-indigo-300"
                >
                  <UserPlus className="h-3 w-3" /> {showQuickCust ? 'إغلاق السريع' : '+ عميل سريع'}
                </button>
              </div>
              <SearchSelect
                value={customerId}
                onChange={(val) => {
                  setCustomerId(val);
                  const c = customers.find((x) => String(x.id) === val);
                  if (c?.sales_rep_id) setSalesRepId(String(c.sales_rep_id));
                  for (const ln of invLines) {
                    if (ln.itemId) void fetchItemHint(ln.itemId, warehouseId, val);
                  }
                }}
                options={customers.map((c) => ({
                  value: String(c.id),
                  label: `${c.code} - ${c.name}`,
                  sublabel: c.phone_primary ? `هاتف: ${c.phone_primary}` : undefined,
                }))}
                placeholder="ابحث عن العميل بالاسم أو الكود..."
                required
              />
            </div>
            <Input label="تاريخ الفاتورة" type="date" value={invDate} onChange={(e) => setInvDate(e.target.value)} required />
            <Select label="المندوب المسؤول" value={salesRepId} onChange={(e) => setSalesRepId(e.target.value)}>
              <option value="">بدون مندوب / مباشر</option>
              {reps.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
            <Select
              label="المخزن المصدر"
              value={warehouseId}
              onChange={(e) => {
                setWarehouseId(e.target.value);
                for (const ln of invLines) {
                  if (ln.itemId) void fetchItemHint(ln.itemId, e.target.value, customerId);
                }
              }}
              required
            >
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
            <Select label="طريقة السداد" value={paymentMode} onChange={(e) => setPaymentMode(e.target.value as typeof paymentMode)}>
              <option value="CREDIT">آجل</option>
              <option value="CASH">نقدي فوري بالخزينة</option>
              <option value="PARTIAL">دفع جزئي</option>
            </Select>
            <Select label="طريقة التوريد" value={deliveryMode} onChange={(e) => setDeliveryMode(e.target.value as typeof deliveryMode)}>
              <option value="IMMEDIATE">تسليم فوري مع الفاتورة</option>
              <option value="DEFERRED_DELIVERY_NOTES">تسليم على دفعات بأذون تسليم</option>
            </Select>
            <Select label="وسيلة النقل" value={deliveryMethod} onChange={(e) => setDeliveryMethod(e.target.value as typeof deliveryMethod)}>
              <option value="COMPANY_TRUCK">سيارات الشركة</option>
              <option value="REP">بواسطة المندوب</option>
              <option value="SHIPPING_CO">شركة شحن</option>
              <option value="PICKUP">استلام من المطبعة</option>
            </Select>
          </div>

          {showQuickCust && (
            <div className="space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 dark:border-indigo-900/50 dark:bg-indigo-950/30">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-indigo-800 dark:text-indigo-200">إضافة عميل جديد سريع وربطه بهذه الفاتورة مباشرة</span>
                <button type="button" onClick={() => setShowQuickCust(false)} className="text-xs text-slate-500 hover:text-slate-700">إغلاق</button>
              </div>
              <div className="grid gap-2 md:grid-cols-4">
                <Input label="اسم العميل *" value={quickCust.name} onChange={(e) => setQuickCust({ ...quickCust, name: e.target.value })} placeholder="مثال: مكتبة النور الحديثة" />
                <Input label="المدرسة / المكتبة" value={quickCust.schoolName} onChange={(e) => setQuickCust({ ...quickCust, schoolName: e.target.value })} />
                <Input label="الهاتف" value={quickCust.phonePrimary} onChange={(e) => setQuickCust({ ...quickCust, phonePrimary: e.target.value })} />
                <div className="flex items-end gap-2">
                  <Select label="النوع" value={quickCust.customerType} onChange={(e) => setQuickCust({ ...quickCust, customerType: e.target.value })}>
                    <option value="SCHOOL">مدرسة</option>
                    <option value="BOOKSTORE">مكتبة</option>
                    <option value="DISTRIBUTOR">موزع</option>
                    <option value="COMPANY">شركة</option>
                  </Select>
                  <Button type="button" size="sm" variant="emerald" onClick={() => void handleQuickAddCustomer()}>حفظ واختيار</Button>
                </div>
              </div>
            </div>
          )}

          {(paymentMode === 'CASH' || paymentMode === 'PARTIAL') && (
            <div className="grid gap-3 rounded-lg bg-slate-50 p-3 dark:bg-slate-800/50 md:grid-cols-2">
              <Select label="الخزينة / البنك المستلم" value={treasuryId} onChange={(e) => setTreasuryId(e.target.value)}>
                {treasuries.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </Select>
              {paymentMode === 'PARTIAL' && (
                <Input label="المبلغ المدفوع الآن" type="number" step="0.01" value={paidAmount} onChange={(e) => setPaidAmount(e.target.value)} />
              )}
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold">بنود الأصناف</h4>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setInvLines((p) => [...p, { itemId: '', uomId: '', qty: '1', unitPrice: '0', discountValue: '0', taxRuleId: '' }])}
              >
                + إضافة سطر
              </Button>
            </div>
            {invLines.map((line, idx) => {
              const rowNet = Math.max(0, (Number(line.qty) || 0) * (Number(line.unitPrice) || 0) - (Number(line.discountValue) || 0));
              const tr = taxes.find((t) => String(t.id) === line.taxRuleId);
              const rowTax = rowNet * ((tr ? tr.rate_pct_scaled / 10000 : 0) / 100);
              const rowTotal = rowNet + rowTax;
              const hint = line.itemId ? itemHints[`${line.itemId}:${warehouseId}:${customerId}`] : undefined;
              return (
                <div key={idx} className="rounded-lg border border-slate-200 p-2.5 dark:border-slate-700 space-y-2">
                  <div className="grid gap-2 md:grid-cols-6">
                    <SearchSelect
                      label="الصنف"
                      value={line.itemId}
                      onChange={(val) => {
                        const it = items.find((x) => String(x.id) === val);
                        setInvLines((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? {
                                  ...row,
                                  itemId: val,
                                  uomId: it ? String(it.base_uom_id) : row.uomId,
                                  unitPrice: it ? String(it.default_selling_price_minor / 10000) : row.unitPrice,
                                  taxRuleId: it?.tax_rule_id ? String(it.tax_rule_id) : '',
                                }
                              : row
                          )
                        );
                        void fetchItemHint(val, warehouseId, customerId);
                      }}
                      options={items.map((it) => ({
                        value: String(it.id),
                        label: `${it.code} - ${it.name}`,
                        sublabel: `السعر الافتراضي: ${formatMoney(it.default_selling_price_minor)}`,
                      }))}
                      placeholder="ابحث عن الصنف..."
                      required
                    />
                    <Select
                      label="الوحدة"
                      value={line.uomId}
                      onChange={(e) => setInvLines((p) => p.map((r, i) => (i === idx ? { ...r, uomId: e.target.value } : r)))}
                      required
                    >
                      <option value="">الوحدة...</option>
                      {uoms.map((u) => <option key={u.id} value={u.id}>{u.name_ar}</option>)}
                    </Select>
                    <Input label="الكمية" type="number" step="0.01" value={line.qty} onChange={(e) => setInvLines((p) => p.map((r, i) => (i === idx ? { ...r, qty: e.target.value } : r)))} required />
                    <Input label="السعر" type="number" step="0.01" value={line.unitPrice} onChange={(e) => setInvLines((p) => p.map((r, i) => (i === idx ? { ...r, unitPrice: e.target.value } : r)))} required />
                    <Input label="خصم السطر" type="number" step="0.01" value={line.discountValue} onChange={(e) => setInvLines((p) => p.map((r, i) => (i === idx ? { ...r, discountValue: e.target.value } : r)))} />
                    <Select label="الضريبة" value={line.taxRuleId} onChange={(e) => setInvLines((p) => p.map((r, i) => (i === idx ? { ...r, taxRuleId: e.target.value } : r)))}>
                      <option value="">بدون / معفى</option>
                      {taxes.map((t) => <option key={t.id} value={t.id}>{t.name} ({(t.rate_pct_scaled / 10000).toFixed(1)}%)</option>)}
                    </Select>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                    <div className="flex flex-wrap items-center gap-2">
                      <span>إجمالي السطر #{idx + 1}: <strong className="font-mono text-indigo-700 dark:text-indigo-300">{formatMoney(Math.round(rowTotal * 10000))}</strong></span>
                      {hint && (
                        <>
                          <span
                            className={`rounded-md px-2 py-0.5 font-bold ${
                              hint.availableQtyScaled > 0
                                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                                : 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                            }`}
                          >
                            المتاح بالمخزن: {formatQty(hint.availableQtyScaled)}
                          </span>
                          {hint.lastCustomerPriceMinor !== null && (
                            <button
                              type="button"
                              onClick={() =>
                                setInvLines((p) =>
                                  p.map((r, i) => (i === idx ? { ...r, unitPrice: String(hint.lastCustomerPriceMinor! / 10000) } : r))
                                )
                              }
                              className="rounded-md bg-sky-50 px-2 py-0.5 font-bold text-sky-700 hover:bg-sky-100 dark:bg-sky-950/50 dark:text-sky-300"
                              title={`اضغط لتطبيق آخر سعر بيع لهذا العميل بتاريخ ${hint.lastCustomerInvoiceDate ?? ''}`}
                            >
                              آخر سعر للعميل: {formatMoney(hint.lastCustomerPriceMinor)} (تطبيق)
                            </button>
                          )}
                        </>
                      )}
                    </div>
                    {invLines.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setInvLines((p) => p.filter((_, i) => i !== idx))}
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

          <div className="grid gap-3 md:grid-cols-3">
            <Select label="نوع خصم الفاتورة" value={invDiscType} onChange={(e) => setInvDiscType(e.target.value as typeof invDiscType)}>
              <option value="FIXED">مبلغ ثابت (ج.م)</option>
              <option value="PERCENT">نسبة مئوية (%)</option>
            </Select>
            <Input label="قيمة خصم الفاتورة" type="number" step="0.01" value={invDiscVal} onChange={(e) => setInvDiscVal(e.target.value)} />
            <Input label="مصروفات الشحن والنقل" type="number" step="0.01" value={shippingCost} onChange={(e) => setShippingCost(e.target.value)} />
          </div>

          {/* Live Totals Summary Box */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-3.5 dark:border-slate-700 dark:bg-slate-800/70">
            <div className="grid gap-2 text-xs sm:grid-cols-3 md:grid-cols-6">
              <div className="rounded-lg bg-white p-2 dark:bg-slate-900/70">
                <div className="text-[11px] text-slate-500">الإجمالي الفرعي</div>
                <div className="mt-0.5 font-mono font-bold">{formatMoney(newInvTotals.subtotalMinor)}</div>
              </div>
              <div className="rounded-lg bg-white p-2 dark:bg-slate-900/70">
                <div className="text-[11px] text-slate-500">إجمالي الخصم</div>
                <div className="mt-0.5 font-mono font-bold text-amber-600">{formatMoney(newInvTotals.discountMinor)}</div>
              </div>
              <div className="rounded-lg bg-white p-2 dark:bg-slate-900/70">
                <div className="text-[11px] text-slate-500">الضريبة (VAT)</div>
                <div className="mt-0.5 font-mono font-bold text-sky-600">{formatMoney(newInvTotals.taxMinor)}</div>
              </div>
              <div className="rounded-lg bg-indigo-50 p-2 dark:bg-indigo-950/50">
                <div className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300">الإجمالي النهائي</div>
                <div className="mt-0.5 font-mono text-sm font-black text-indigo-700 dark:text-indigo-200">{formatMoney(newInvTotals.grandTotalMinor)}</div>
              </div>
              <div className="rounded-lg bg-emerald-50 p-2 dark:bg-emerald-950/40">
                <div className="text-[11px] text-emerald-700 dark:text-emerald-300">المدفوع</div>
                <div className="mt-0.5 font-mono font-bold text-emerald-700 dark:text-emerald-300">{formatMoney(newInvTotals.paidMinor)}</div>
              </div>
              <div className="rounded-lg bg-rose-50 p-2 dark:bg-rose-950/40">
                <div className="text-[11px] text-rose-700 dark:text-rose-300">المتبقي</div>
                <div className="mt-0.5 font-mono font-bold text-rose-700 dark:text-rose-300">{formatMoney(newInvTotals.remainingMinor)}</div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
            <span className="text-[11px] text-slate-400">
              اختصارات سريعة: <kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono dark:bg-slate-800">Alt+N</kbd> سطر جديد •{' '}
              <kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono dark:bg-slate-800">Ctrl+Enter</kbd> اعتماد وترحيل
            </span>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" disabled={savingInv} onClick={(e) => handleCreateInvoice(e as unknown as React.FormEvent, true)}>
                {savingInv ? 'جاري الحفظ...' : 'حفظ كمسودة'}
              </Button>
              <Button type="submit" disabled={savingInv}>
                {savingInv ? 'جاري الترحيل...' : 'اعتماد وترحيل الفاتورة'}
              </Button>
            </div>
          </div>
        </form>
      </Modal>

      {/* Pre-filled Multi-line In-Invoice Sales Return Modal */}
      <Modal open={showReturn} onClose={() => setShowReturn(false)} title="مرتجع مبيعات مباشر على الفاتورة" size="xl">
        <form onSubmit={handleCreateReturn} className="space-y-4">
          <div className="grid gap-3 md:grid-cols-3">
            <Select
              label="الفاتورة الأصلية"
              value={retInvId}
              onChange={(e) => {
                const found = invoices.find((i) => String(i.id) === e.target.value);
                if (found) openReturnForInvoice(found);
                else setRetInvId(e.target.value);
              }}
              required
            >
              <option value="">اختر الفاتورة...</option>
              {invoices.filter((i) => i.status === 'POSTED').map((i) => (
                <option key={String(i.id)} value={String(i.id)}>{String(i.doc_no)} - {String(i.customer_name)}</option>
              ))}
            </Select>
            <Select label="مخزن الاستلام" value={retWhId} onChange={(e) => setRetWhId(e.target.value)} required>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
            <Input label="سبب المرتجع" value={retReason} onChange={(e) => setRetReason(e.target.value)} placeholder="مثال: كمية زائدة / تلف" required />
          </div>

          {retLines.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-100 dark:bg-slate-800">
                  <tr>
                    <th className="p-2">إرجاع</th>
                    <th className="p-2">الصنف</th>
                    <th className="p-2">الكمية الأصلية</th>
                    <th className="p-2">الكمية المرتجعة</th>
                    <th className="p-2">السعر</th>
                  </tr>
                </thead>
                <tbody>
                  {retLines.map((rl, idx) => (
                    <tr key={idx} className="border-t dark:border-slate-800">
                      <td className="p-2">
                        <input
                          type="checkbox"
                          checked={rl.selected}
                          onChange={(e) => setRetLines((p) => p.map((x, i) => (i === idx ? { ...x, selected: e.target.checked } : x)))}
                        />
                      </td>
                      <td className="p-2 font-bold">{rl.itemName} ({rl.uomName})</td>
                      <td className="p-2 font-mono">{rl.origQty}</td>
                      <td className="p-2">
                        <input
                          type="number"
                          step="0.01"
                          max={rl.origQty}
                          min={0}
                          value={rl.qty}
                          onChange={(e) => setRetLines((p) => p.map((x, i) => (i === idx ? { ...x, qty: e.target.value } : x)))}
                          className="w-24 rounded border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-800"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          step="0.01"
                          value={rl.unitPrice}
                          onChange={(e) => setRetLines((p) => p.map((x, i) => (i === idx ? { ...x, unitPrice: e.target.value } : x)))}
                          className="w-24 rounded border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-800"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex justify-end"><Button type="submit">اعتماد مرتجع المبيعات وعكس الأثر</Button></div>
        </form>
      </Modal>

      {/* Controlled Amendment Modal */}
      <Modal open={Boolean(amendModal)} onClose={() => setAmendModal(null)} title={`تعديل موثق للفاتورة المرحلة ${amendModal?.origDocNo ?? ''}`} size="xl">
        {amendModal && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const res = await apiRequest<{ newDocNo: string; newInvoiceId: number }>('/api/documents/amend-sales-invoice', {
                  method: 'POST',
                  body: {
                    originalInvoiceId: amendModal.originalInvoiceId,
                    reason: amendModal.reason,
                    confirmStep1: amendModal.confirmStep1,
                    confirmStep2: amendModal.confirmStep2,
                    managerPassword: amendModal.managerPassword || undefined,
                    customerId: Number(amendModal.customerId),
                    salesRepId: amendModal.salesRepId ? Number(amendModal.salesRepId) : null,
                    warehouseId: Number(amendModal.warehouseId),
                    invoiceDiscountType: amendModal.invoiceDiscountType,
                    invoiceDiscountValue: Number(amendModal.invoiceDiscountValue || 0),
                    notes: amendModal.notes,
                    lines: amendModal.lines.map((l) => ({
                      itemId: Number(l.itemId),
                      uomId: Number(l.uomId),
                      qty: Number(l.qty),
                      unitPrice: Number(l.unitPrice),
                      discountValue: Number(l.discountValue || 0),
                      taxRuleId: l.taxRuleId ? Number(l.taxRuleId) : null,
                    })),
                  },
                });
                onToast(`تم عكس الفاتورة الأصلية وإصدار النسخة المعدلة ${res.newDocNo} بنجاح`);
                setAmendModal(null);
                await loadAll();
              } catch (err) {
                onToast(err instanceof Error ? err.message : 'تعذر تنفيذ التعديل الموثق', 'err');
              }
            }}
            className="space-y-4 text-xs"
          >
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
              تُغلق هذه العملية الفاتورة السابقة محاسبيًا ومخزنيًا بحالة "معدّلة" وتصدر نسخة جديدة مرتبطة بها مع حفظ السجل التاريخي بالكامل.
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold">بنود الفاتورة المعدلة</span>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    setAmendModal({
                      ...amendModal,
                      lines: [...amendModal.lines, { itemId: '', uomId: uoms[0] ? String(uoms[0].id) : '', qty: '1', unitPrice: '0', discountValue: '0', taxRuleId: '' }],
                    })
                  }
                >
                  + إضافة صنف
                </Button>
              </div>
              {amendModal.lines.map((ln, idx) => (
                <div key={idx} className="grid gap-2 rounded-lg border p-2 dark:border-slate-700 md:grid-cols-5 items-end">
                  <Select
                    label="الصنف"
                    value={ln.itemId}
                    onChange={(e) => {
                      const it = items.find((x) => String(x.id) === e.target.value);
                      setAmendModal({
                        ...amendModal,
                        lines: amendModal.lines.map((r, i) =>
                          i === idx
                            ? {
                                ...r,
                                itemId: e.target.value,
                                uomId: it ? String(it.base_uom_id) : r.uomId,
                                unitPrice: it ? String(it.default_selling_price_minor / 10000) : r.unitPrice,
                              }
                            : r
                        ),
                      });
                    }}
                  >
                    <option value="">اختر الصنف...</option>
                    {items.map((it) => <option key={it.id} value={it.id}>{it.name}</option>)}
                  </Select>
                  <Input label="الكمية" type="number" step="0.01" value={ln.qty} onChange={(e) => setAmendModal({ ...amendModal, lines: amendModal.lines.map((r, i) => (i === idx ? { ...r, qty: e.target.value } : r)) })} />
                  <Input label="السعر" type="number" step="0.01" value={ln.unitPrice} onChange={(e) => setAmendModal({ ...amendModal, lines: amendModal.lines.map((r, i) => (i === idx ? { ...r, unitPrice: e.target.value } : r)) })} />
                  <Input label="الخصم" type="number" step="0.01" value={ln.discountValue} onChange={(e) => setAmendModal({ ...amendModal, lines: amendModal.lines.map((r, i) => (i === idx ? { ...r, discountValue: e.target.value } : r)) })} />
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    disabled={amendModal.lines.length <= 1}
                    onClick={() => setAmendModal({ ...amendModal, lines: amendModal.lines.filter((_, i) => i !== idx) })}
                  >
                    حذف
                  </Button>
                </div>
              ))}
            </div>
            {amendTotals && (
              <div className="grid gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-700 dark:bg-slate-800/60 sm:grid-cols-4">
                <div><span className="text-slate-500">الإجمالي الفرعي:</span> <strong className="font-mono">{formatMoney(amendTotals.subtotalMinor)}</strong></div>
                <div><span className="text-slate-500">الخصم:</span> <strong className="font-mono text-amber-600">{formatMoney(amendTotals.discountMinor)}</strong></div>
                <div><span className="text-slate-500">الضريبة:</span> <strong className="font-mono text-sky-600">{formatMoney(amendTotals.taxMinor)}</strong></div>
                <div><span className="font-bold text-indigo-700 dark:text-indigo-300">الإجمالي النهائي:</span> <strong className="font-mono text-indigo-700 dark:text-indigo-200">{formatMoney(amendTotals.grandTotalMinor)}</strong></div>
              </div>
            )}
            <div className="grid gap-3 md:grid-cols-2">
              <Input label="سبب التعديل الموثق" value={amendModal.reason} onChange={(e) => setAmendModal({ ...amendModal, reason: e.target.value })} required />
              <Input label="ملاحظات النسخة الجديدة" value={amendModal.notes} onChange={(e) => setAmendModal({ ...amendModal, notes: e.target.value })} />
            </div>
            <label className="flex items-center gap-2 font-bold">
              <input type="checkbox" checked={amendModal.confirmStep1} onChange={(e) => setAmendModal({ ...amendModal, confirmStep1: e.target.checked })} />
              التأكيد الأول: مراجعة عكس الفاتورة الأصلية وإصدار النسخة المعدلة
            </label>
            <label className="flex items-center gap-2 font-bold">
              <input type="checkbox" checked={amendModal.confirmStep2} onChange={(e) => setAmendModal({ ...amendModal, confirmStep2: e.target.checked })} />
              التأكيد الثاني: أوافق على إعادة الترحيل المحاسبي والمخزني
            </label>
            <Input label="كلمة مرور المدير (إذا كانت مطلوبة)" type="password" value={amendModal.managerPassword} onChange={(e) => setAmendModal({ ...amendModal, managerPassword: e.target.value })} />
            <div className="flex justify-end"><Button type="submit">تنفيذ التعديل الموثق الآن</Button></div>
          </form>
        )}
      </Modal>

      {/* Direct Cancel Invoice Modal */}
      <Modal open={Boolean(cancelModal)} onClose={() => setCancelModal(null)} title={`إلغاء الفاتورة ${cancelModal?.docNo ?? ''}`} size="md">
        {cancelModal && (
          <div className="space-y-3 text-xs">
            <Badge tone={cancelModal.preview.canCancelDirectly ? 'emerald' : 'rose'}>
              {cancelModal.preview.canCancelDirectly ? 'قابلة للإلغاء والعكس المحاسبي' : 'يوجد مستندات مرتبطة تمنع الإلغاء المباشر'}
            </Badge>
            {Boolean(cancelModal.preview.canCancelDirectly) && (
              <>
                <Input label="سبب الإلغاء" value={cancelModal.reason} onChange={(e) => setCancelModal({ ...cancelModal, reason: e.target.value })} required />
                <label className="flex items-center gap-2"><input type="checkbox" checked={cancelModal.confirm1} onChange={(e) => setCancelModal({ ...cancelModal, confirm1: e.target.checked })} /> التأكيد الأول</label>
                <label className="flex items-center gap-2"><input type="checkbox" checked={cancelModal.confirm2} onChange={(e) => setCancelModal({ ...cancelModal, confirm2: e.target.checked })} /> التأكيد الثاني</label>
                {Boolean(cancelModal.preview.requiresManagerPassword) && (
                  <Input label="كلمة مرور المدير" type="password" value={cancelModal.mgrPwd} onChange={(e) => setCancelModal({ ...cancelModal, mgrPwd: e.target.value })} />
                )}
                <div className="flex justify-end">
                  <Button
                    variant="danger"
                    onClick={async () => {
                      try {
                        await apiRequest('/api/documents/execute-cancellation', {
                          method: 'POST',
                          body: {
                            docType: 'SALES_INVOICE',
                            docId: cancelModal.docId,
                            reason: cancelModal.reason,
                            confirmStep1: cancelModal.confirm1,
                            confirmStep2: cancelModal.confirm2,
                            managerPassword: cancelModal.mgrPwd || undefined,
                            markAmended: false,
                          },
                        });
                        onToast('تم إلغاء الفاتورة وعكس القيود والمخزون');
                        setCancelModal(null);
                        await loadAll();
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : 'فشل الإلغاء', 'err');
                      }
                    }}
                  >
                    تنفيذ الإلغاء
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
      </Modal>

      {/* Full Draft Invoice Edit Modal */}
      <Modal open={Boolean(draftEdit)} onClose={() => setDraftEdit(null)} title={`تعديل مسودة الفاتورة ${draftEdit?.docNo ?? ''}`} size="xl">
        {draftEdit && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await apiRequest(`/api/sales-invoices/${draftEdit.id}`, {
                  method: 'PUT',
                  body: {
                    customerId: Number(draftEdit.customerId),
                    salesRepId: draftEdit.salesRepId ? Number(draftEdit.salesRepId) : null,
                    warehouseId: Number(draftEdit.warehouseId),
                    paymentMode: draftEdit.paymentMode,
                    paidAmount: Number(draftEdit.paidAmount || 0),
                    invoiceDiscountType: 'FIXED',
                    invoiceDiscountValue: Number(draftEdit.invoiceDiscountValue || 0),
                    notes: draftEdit.notes || null,
                    lines: draftEdit.lines.map((l) => ({
                      itemId: Number(l.itemId),
                      uomId: Number(l.uomId),
                      qty: Number(l.qty),
                      unitPrice: Number(l.unitPrice),
                      discountValue: Number(l.discountValue || 0),
                      taxRuleId: l.taxRuleId ? Number(l.taxRuleId) : null,
                    })),
                  },
                });
                onToast('تم تحديث مسودة الفاتورة وأصنافها بنجاح');
                setDraftEdit(null);
                await loadAll();
              } catch (err) {
                onToast(err instanceof Error ? err.message : 'تعذر تعديل المسودة', 'err');
              }
            }}
            className="space-y-4 text-xs"
          >
            <div className="grid gap-3 md:grid-cols-3">
              <Select label="العميل" value={draftEdit.customerId} onChange={(e) => setDraftEdit({ ...draftEdit, customerId: e.target.value })} required>
                {customers.map((c) => <option key={c.id} value={c.id}>{c.code} - {c.name}</option>)}
              </Select>
              <Select label="المندوب" value={draftEdit.salesRepId} onChange={(e) => setDraftEdit({ ...draftEdit, salesRepId: e.target.value })}>
                <option value="">مباشر بدون مندوب</option>
                {reps.map((rp) => <option key={rp.id} value={rp.id}>{rp.name}</option>)}
              </Select>
              <Select label="المخزن" value={draftEdit.warehouseId} onChange={(e) => setDraftEdit({ ...draftEdit, warehouseId: e.target.value })} required>
                {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </Select>
              <Select label="طريقة السداد" value={draftEdit.paymentMode} onChange={(e) => setDraftEdit({ ...draftEdit, paymentMode: e.target.value as 'CREDIT' | 'CASH' | 'PARTIAL' })}>
                <option value="CREDIT">آجل</option>
                <option value="CASH">نقدي</option>
                <option value="PARTIAL">جزئي</option>
              </Select>
              <Input label="خصم إجمالي على الفاتورة" type="number" step="0.01" value={draftEdit.invoiceDiscountValue} onChange={(e) => setDraftEdit({ ...draftEdit, invoiceDiscountValue: e.target.value })} />
              <Input label="ملاحظات الفاتورة" value={draftEdit.notes} onChange={(e) => setDraftEdit({ ...draftEdit, notes: e.target.value })} />
            </div>

            <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <div className="flex items-center justify-between">
                <span className="font-bold">بنود وأصناف المسودة</span>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    setDraftEdit({
                      ...draftEdit,
                      lines: [...draftEdit.lines, { itemId: '', uomId: '', qty: '1', unitPrice: '0', discountValue: '0', taxRuleId: '' }],
                    })
                  }
                >
                  + إضافة بند
                </Button>
              </div>
              {draftEdit.lines.map((ln, idx) => (
                <div key={idx} className="grid gap-2 md:grid-cols-6 items-end">
                  <Select
                    label="الصنف"
                    value={ln.itemId}
                    onChange={(e) => {
                      const it = items.find((x) => String(x.id) === e.target.value);
                      const next = [...draftEdit.lines];
                      next[idx] = {
                        ...ln,
                        itemId: e.target.value,
                        uomId: it ? String(it.base_uom_id) : ln.uomId,
                        unitPrice: it ? String(it.default_selling_price_minor / 10000) : ln.unitPrice,
                        taxRuleId: it?.tax_rule_id ? String(it.tax_rule_id) : '',
                      };
                      setDraftEdit({ ...draftEdit, lines: next });
                    }}
                    required
                  >
                    <option value="">اختر...</option>
                    {items.map((it) => <option key={it.id} value={it.id}>{it.code} - {it.name}</option>)}
                  </Select>
                  <Select label="الوحدة" value={ln.uomId} onChange={(e) => { const n = [...draftEdit.lines]; n[idx] = { ...ln, uomId: e.target.value }; setDraftEdit({ ...draftEdit, lines: n }); }} required>
                    <option value="">وحدة...</option>
                    {uoms.map((u) => <option key={u.id} value={u.id}>{u.name_ar}</option>)}
                  </Select>
                  <Input label="الكمية" type="number" step="0.01" value={ln.qty} onChange={(e) => { const n = [...draftEdit.lines]; n[idx] = { ...ln, qty: e.target.value }; setDraftEdit({ ...draftEdit, lines: n }); }} required />
                  <Input label="السعر" type="number" step="0.01" value={ln.unitPrice} onChange={(e) => { const n = [...draftEdit.lines]; n[idx] = { ...ln, unitPrice: e.target.value }; setDraftEdit({ ...draftEdit, lines: n }); }} required />
                  <Input label="خصم البند" type="number" step="0.01" value={ln.discountValue} onChange={(e) => { const n = [...draftEdit.lines]; n[idx] = { ...ln, discountValue: e.target.value }; setDraftEdit({ ...draftEdit, lines: n }); }} />
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    disabled={draftEdit.lines.length <= 1}
                    onClick={() => setDraftEdit({ ...draftEdit, lines: draftEdit.lines.filter((_, j) => j !== idx) })}
                  >
                    حذف
                  </Button>
                </div>
              ))}
            </div>
            {draftTotals && (
              <div className="grid gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-700 dark:bg-slate-800/60 sm:grid-cols-4">
                <div><span className="text-slate-500">الإجمالي الفرعي:</span> <strong className="font-mono">{formatMoney(draftTotals.subtotalMinor)}</strong></div>
                <div><span className="text-slate-500">الخصم:</span> <strong className="font-mono text-amber-600">{formatMoney(draftTotals.discountMinor)}</strong></div>
                <div><span className="text-slate-500">الضريبة:</span> <strong className="font-mono text-sky-600">{formatMoney(draftTotals.taxMinor)}</strong></div>
                <div><span className="font-bold text-indigo-700 dark:text-indigo-300">الإجمالي النهائي:</span> <strong className="font-mono text-indigo-700 dark:text-indigo-200">{formatMoney(draftTotals.grandTotalMinor)}</strong></div>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setDraftEdit(null)}>إلغاء</Button>
              <Button type="submit">حفظ تعديلات المسودة</Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Partial Delivery Note Modal */}
      <Modal open={showDelivery} onClose={() => setShowDelivery(false)} title="إصدار إذن تسليم جديد" size="lg">
        <form onSubmit={handleCreateDelivery} className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <Select label="العميل" value={dnCustId} onChange={(e) => setDnCustId(e.target.value)} required>
              <option value="">اختر العميل...</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
            <Select label="ربط بفاتورة (اختياري)" value={dnInvId} onChange={(e) => setDnInvId(e.target.value)}>
              <option value="">بدون ربط مباشر</option>
              {invoices.map((i) => <option key={String(i.id)} value={String(i.id)}>{String(i.doc_no)} - {String(i.customer_name)}</option>)}
            </Select>
            <Select label="المخزن المسلّم منه" value={dnWhId} onChange={(e) => setDnWhId(e.target.value)} required>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
            <Select label="الصنف" value={dnItemId} onChange={(e) => {
              setDnItemId(e.target.value);
              const it = items.find((x) => String(x.id) === e.target.value);
              if (it) setDnUomId(String(it.base_uom_id));
            }} required>
              <option value="">اختر الصنف...</option>
              {items.map((it) => <option key={it.id} value={it.id}>{it.name}</option>)}
            </Select>
            <Input label="الكمية المسلمة" type="number" step="0.01" value={dnQty} onChange={(e) => setDnQty(e.target.value)} required />
            <Input label="تكلفة التوصيل" type="number" step="0.01" value={dnCost} onChange={(e) => setDnCost(e.target.value)} />
            {Number(dnCost || 0) > 0 && (
              <Select
                label="هيتصرف مصروف التوصيل من أي خزينة / بنك؟ *"
                value={dnTreasuryId}
                onChange={(e) => setDnTreasuryId(e.target.value)}
                required
              >
                <option value="">— اختر الخزينة / البنك الدافع —</option>
                {treasuries.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </Select>
            )}
          </div>
          <div className="flex justify-end"><Button type="submit">ترحيل إذن التسليم</Button></div>
        </form>
      </Modal>

      {/* WhatsApp Send Modal */}
      <Modal open={Boolean(waModal)} onClose={() => setWaModal(null)} title={`إرسال الفاتورة ${waModal?.docNo ?? ''} عبر واتساب`} size="md">
        {waModal && (
          <div className="space-y-3">
            <Input label="رقم واتساب العميل (بالصيغة الدولية)" value={waModal.phone} onChange={(e) => setWaModal({ ...waModal, phone: e.target.value })} />
            <label className="block text-xs font-semibold">
              <span className="mb-1 block">نص الرسالة التلقائية</span>
              <textarea
                rows={7}
                value={waModal.messageBody}
                onChange={(e) => setWaModal({ ...waModal, messageBody: e.target.value })}
                className="w-full rounded-lg border border-slate-300 p-2.5 text-xs dark:border-slate-700 dark:bg-slate-800"
              />
            </label>
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => handleSendWhatsapp('CLICK_TO_CHAT')}>
                <MessageCircle className="h-4 w-4 text-emerald-600" />
                فتح عبر Click to Chat
              </Button>
              <Button variant="emerald" onClick={() => handleSendWhatsapp('CLOUD_API')}>
                <Send className="h-4 w-4" />
                إرسال آلي مع PDF (Cloud API)
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Customer Create / Edit Modal */}
      <Modal open={showCustModal} onClose={() => setShowCustModal(false)} title={editingCustId ? 'تعديل بيانات العميل' : 'إضافة عميل جديد'} size="lg">
        <form onSubmit={handleSaveCustomer} className="space-y-3">
          <div className="grid gap-3 md:grid-cols-3">
            <Input label="اسم العميل *" value={custForm.name} onChange={(e) => setCustForm({ ...custForm, name: e.target.value })} required />
            <Input label="اسم المدرسة / المكتبة" value={custForm.schoolName} onChange={(e) => setCustForm({ ...custForm, schoolName: e.target.value })} />
            <Input label="المؤسسة / الكيان" value={custForm.organizationName} onChange={(e) => setCustForm({ ...custForm, organizationName: e.target.value })} />
            <Select label="نوع العميل" value={custForm.customerType} onChange={(e) => setCustForm({ ...custForm, customerType: e.target.value })}>
              <option value="SCHOOL">مدرسة</option>
              <option value="BOOKSTORE">مكتبة</option>
              <option value="DISTRIBUTOR">موزع</option>
              <option value="COMPANY">شركة / مؤسسة</option>
              <option value="INDIVIDUAL">عميل فردي</option>
            </Select>
            <Select label="المنطقة" value={custForm.regionId} onChange={(e) => setCustForm({ ...custForm, regionId: e.target.value })}>
              <option value="">بدون تحديد</option>
              {regions.map((rg) => <option key={rg.id} value={rg.id}>{rg.name}</option>)}
            </Select>
            {!editingCustId && (
              <Select label="المندوب المسؤول" value={custForm.salesRepId} onChange={(e) => setCustForm({ ...custForm, salesRepId: e.target.value })}>
                <option value="">مباشر / بدون مندوب</option>
                {reps.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </Select>
            )}
            <Input label="الهاتف الأساسي" value={custForm.phonePrimary} onChange={(e) => setCustForm({ ...custForm, phonePrimary: e.target.value })} />
            <Input label="العنوان" value={custForm.address} onChange={(e) => setCustForm({ ...custForm, address: e.target.value })} />
            <Input label="الرقم الضريبي" value={custForm.taxRegNo} onChange={(e) => setCustForm({ ...custForm, taxRegNo: e.target.value })} />
            <Input label="حد الائتمان (ج.م)" type="number" step="0.01" value={custForm.creditLimit} onChange={(e) => setCustForm({ ...custForm, creditLimit: e.target.value })} />
            <Input label="مدة السداد (أيام)" type="number" value={custForm.paymentTermDays} onChange={(e) => setCustForm({ ...custForm, paymentTermDays: e.target.value })} />
            {editingCustId && (
              <Select label="حالة العميل" value={custForm.status} onChange={(e) => setCustForm({ ...custForm, status: e.target.value })}>
                <option value="ACTIVE">نشط</option>
                <option value="SUSPENDED">موقوف مؤقتًا</option>
                <option value="BLOCKED">محظور ائتمانيًا</option>
              </Select>
            )}
          </div>
          <Input label="ملاحظات" value={custForm.notes} onChange={(e) => setCustForm({ ...custForm, notes: e.target.value })} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setShowCustModal(false)}>إلغاء</Button>
            <Button type="submit">{editingCustId ? 'حفظ التعديلات' : 'حفظ العميل'}</Button>
          </div>
        </form>
      </Modal>

      {/* Customer Running Balance & Statement Modal */}
      <Modal
        open={Boolean(custStmtModal)}
        onClose={() => setCustStmtModal(null)}
        title={`كشف حساب العميل التفصيلي: ${String(custStmtModal?.customer?.name ?? '')}`}
        size="xl"
      >
        {custStmtModal && (
          <div className="space-y-4 text-xs">
            <div className="grid gap-3 md:grid-cols-5">
              <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
                <div className="text-slate-500">رصيد أول المدة</div>
                <div className="mt-1 font-mono font-bold">{formatMoney(custStmtModal.ledger.openingBalanceMinor)}</div>
              </div>
              <div className="rounded-xl bg-indigo-50 p-3 dark:bg-indigo-950/40">
                <div className="text-indigo-600">الرصيد الحالي التراكمي</div>
                <div className="mt-1 font-mono text-sm font-black text-indigo-700 dark:text-indigo-300">{formatMoney(custStmtModal.ledger.closingBalanceMinor)}</div>
              </div>
              <div className="rounded-xl bg-emerald-50 p-3 dark:bg-emerald-950/30">
                <div className="text-emerald-700">تحصيلات 0-30 يوم</div>
                <div className="mt-1 font-mono font-bold">{formatMoney(custStmtModal.aging.d0_30)}</div>
              </div>
              <div className="rounded-xl bg-amber-50 p-3 dark:bg-amber-950/30">
                <div className="text-amber-700">متأخرات +31 يوم</div>
                <div className="mt-1 font-mono font-bold">{formatMoney(custStmtModal.aging.d31_60 + custStmtModal.aging.d61_90 + custStmtModal.aging.d90_plus)}</div>
              </div>
              <div className="rounded-xl bg-rose-50 p-3 dark:bg-rose-950/30">
                <div className="text-rose-700">فواتير متأخرة</div>
                <div className="mt-1 font-mono text-sm font-black">{custStmtModal.aging.overdueCount}</div>
              </div>
            </div>

            <div className="flex flex-wrap items-end justify-between gap-2">
              <div className="flex flex-wrap items-end gap-2">
                <Input label="من تاريخ" type="date" value={custStmtFrom} onChange={(e) => setCustStmtFrom(e.target.value)} />
                <Input label="إلى تاريخ" type="date" value={custStmtTo} onChange={(e) => setCustStmtTo(e.target.value)} />
                <Button size="sm" onClick={() => void openCustomerStatement(Number(custStmtModal.customer.id), custStmtFrom, custStmtTo)}>تحديث الفترة</Button>
              </div>
              <Button
                size="sm"
                variant="emerald"
                onClick={() =>
                  openReportPrint({
                    title: `كشف حساب العميل: ${String(custStmtModal.customer.name ?? '')}`,
                    subtitle: `الكود: ${String(custStmtModal.customer.code ?? '')} — الهاتف: ${String(custStmtModal.customer.phone_primary ?? '—')}`,
                    period: `${custStmtFrom} إلى ${custStmtTo}`,
                    columns: [{ label: 'التاريخ' }, { label: 'القيد' }, { label: 'البيان' }, { label: 'مدين (+)' }, { label: 'دائن (-)' }, { label: 'الرصيد التراكمي' }],
                    rows: custStmtModal.ledger.rows.map((r) => [
                      r.postingDate,
                      r.entryNo,
                      r.description,
                      formatMoney(r.debitMinor),
                      formatMoney(r.creditMinor),
                      formatMoney(r.runningBalanceMinor),
                    ]),
                    summary: [
                      { label: 'رصيد أول المدة', value: formatMoney(custStmtModal.ledger.openingBalanceMinor) },
                      { label: 'الرصيد النهائي', value: formatMoney(custStmtModal.ledger.closingBalanceMinor) },
                    ],
                  })
                }
              >
                <Printer className="h-3.5 w-3.5" /> طباعة كشف الحساب الرسمي
              </Button>
            </div>

            <Tabs
              active={custStmtTab}
              onChange={(id) => setCustStmtTab(id as typeof custStmtTab)}
              tabs={[
                { id: 'ledger', label: 'كشف الحركة التراكمي', count: custStmtModal.ledger.rows.length },
                { id: 'invoices', label: 'فواتير العميل والتحصيلات', count: custStmtModal.invoices.length },
                { id: 'returns', label: 'المرتجعات ونقل المناديب', count: custStmtModal.returns.length },
              ]}
            />

            {custStmtTab === 'ledger' && (
              <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-right">
                  <thead className="sticky top-0 bg-slate-100 text-[11px] font-bold dark:bg-slate-800">
                    <tr>
                      <th className="p-2">التاريخ</th>
                      <th className="p-2">القيد</th>
                      <th className="p-2">البيان</th>
                      <th className="p-2">مدين</th>
                      <th className="p-2">دائن</th>
                      <th className="p-2">الرصيد التراكمي</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {custStmtModal.ledger.rows.map((rw, idx) => (
                      <tr key={`${rw.entryNo}-${idx}`}>
                        <td className="p-2">{rw.postingDate}</td>
                        <td className="p-2 font-mono">{rw.entryNo}</td>
                        <td className="p-2">{rw.description}</td>
                        <td className="p-2 font-mono text-indigo-600">{formatMoney(rw.debitMinor)}</td>
                        <td className="p-2 font-mono text-emerald-600">{formatMoney(rw.creditMinor)}</td>
                        <td className="p-2 font-mono font-bold">{formatMoney(rw.runningBalanceMinor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {custStmtTab === 'invoices' && (
              <div className="grid gap-3 md:grid-cols-2">
                <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200 p-2 dark:border-slate-800">
                  <div className="mb-2 font-bold">فواتير المبيعات ({custStmtModal.invoices.length})</div>
                  <table className="w-full text-right">
                    <thead className="bg-slate-50 dark:bg-slate-800">
                      <tr><th className="p-1.5">رقم الفاتورة</th><th className="p-1.5">التاريخ</th><th className="p-1.5">الإجمالي</th><th className="p-1.5">المتبقي</th><th className="p-1.5">طباعة</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {custStmtModal.invoices.map((inv) => (
                        <tr key={String(inv.id)}>
                          <td className="p-1.5 font-mono font-bold">{String(inv.doc_no)}</td>
                          <td className="p-1.5">{String(inv.invoice_date)}</td>
                          <td className="p-1.5 font-mono">{formatMoney(Number(inv.total_minor))}</td>
                          <td className="p-1.5 font-mono font-bold text-rose-600">{formatMoney(Number(inv.remaining_minor))}</td>
                          <td className="p-1.5">
                            <Button size="sm" variant="secondary" onClick={() => openDocPrint('SALES_INVOICE', Number(inv.id))}>
                              <Printer className="h-3 w-3" />
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200 p-2 dark:border-slate-800">
                  <div className="mb-2 font-bold">التحصيلات وسندات القبض ({custStmtModal.collections.length})</div>
                  <table className="w-full text-right">
                    <thead className="bg-slate-50 dark:bg-slate-800">
                      <tr><th className="p-1.5">السند</th><th className="p-1.5">التاريخ</th><th className="p-1.5">المبلغ</th><th className="p-1.5">العهدة</th><th className="p-1.5">طباعة</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {custStmtModal.collections.map((rv) => (
                        <tr key={String(rv.id)}>
                          <td className="p-1.5 font-mono font-bold">{String(rv.doc_no)}</td>
                          <td className="p-1.5">{String(rv.receipt_date)}</td>
                          <td className="p-1.5 font-mono text-emerald-600">{formatMoney(Number(rv.amount_minor))}</td>
                          <td className="p-1.5"><StatusBadge status={String(rv.custody_status)} /></td>
                          <td className="p-1.5">
                            <Button size="sm" variant="secondary" onClick={() => openDocPrint('RECEIPT_VOUCHER', Number(rv.id))}>
                              <Printer className="h-3 w-3" />
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {custStmtTab === 'returns' && (
              <div className="space-y-3">
                <div className="max-h-40 overflow-y-auto rounded-xl border border-slate-200 p-2 dark:border-slate-800">
                  <div className="mb-1 font-bold">المرتجعات</div>
                  {custStmtModal.returns.map((rt) => (
                    <div key={String(rt.id)} className="flex justify-between border-b py-1 dark:border-slate-800">
                      <span><strong className="font-mono">{String(rt.doc_no)}</strong> ({String(rt.return_date)}) — {String(rt.reason ?? '')}</span>
                      <span className="font-mono font-bold text-amber-600">{formatMoney(Number(rt.total_minor))}</span>
                    </div>
                  ))}
                  {custStmtModal.returns.length === 0 && <div className="text-slate-400">لا توجد مرتجعات</div>}
                </div>
                <div className="max-h-36 overflow-y-auto rounded-xl border border-slate-200 p-2 dark:border-slate-800">
                  <div className="mb-1 font-bold">سجل المناديب المسؤولين</div>
                  {custStmtModal.repHistory.map((h) => (
                    <div key={String(h.id)} className="flex justify-between border-b py-1 dark:border-slate-800">
                      <span>{String(h.effective_date)}: {String(h.from_rep_name ?? 'جديد')} ← <strong>{String(h.to_rep_name)}</strong></span>
                      <span className="text-slate-500">{String(h.reason ?? '')}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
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
          inspectDoc?.docType === 'SALES_INVOICE'
            ? () => {
                const found = invoices.find((i) => Number(i.id) === inspectDoc.docId);
                setInspectDoc(null);
                if (!found) return;
                if (found.status === 'POSTED') openAmendForInvoice(found);
                else if (found.status === 'DRAFT') {
                  const lines = ((found.lines as Array<Record<string, unknown>>) ?? []).map((l) => ({
                    itemId: String(l.item_id),
                    uomId: String(l.uom_id),
                    qty: String(Number(l.qty_scaled ?? 0) / 1_000_000),
                    unitPrice: String(Number(l.unit_price_minor ?? 0) / 10000),
                    discountValue: String(Number(l.discount_minor ?? 0) / 10000),
                    taxRuleId: l.tax_rule_id ? String(l.tax_rule_id) : '',
                  }));
                  setDraftEdit({
                    id: Number(found.id),
                    docNo: String(found.doc_no),
                    customerId: String(found.customer_id),
                    salesRepId: found.sales_rep_id ? String(found.sales_rep_id) : '',
                    warehouseId: String(found.warehouse_id),
                    paymentMode: (String(found.payment_mode || 'CREDIT') as 'CREDIT' | 'CASH' | 'PARTIAL'),
                    paidAmount: String(Number(found.paid_minor ?? 0) / 10000),
                    invoiceDiscountValue: String(Number(found.invoice_discount_minor ?? 0) / 10000),
                    notes: String(found.notes ?? ''),
                    lines: lines.length > 0 ? lines : [{ itemId: '', uomId: '', qty: '1', unitPrice: '0', discountValue: '0', taxRuleId: '' }],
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
