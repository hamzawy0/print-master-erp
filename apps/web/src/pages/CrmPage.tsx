import React, { useEffect, useState } from 'react';
import { formatMoney } from '@print-master/shared';
import { ArrowLeftRight, BarChart3, Edit3, FileText, MapPin, Plus, Printer, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useCustomization } from '../lib/customization.tsx';
import { useUndoDelete } from '../lib/undoDelete.tsx';
import { DocumentInspectorModal } from '../components/DocumentInspectorModal.tsx';
import { EnterpriseTable } from '../components/EnterpriseTable.tsx';
import { PartyStatementModal } from '../components/PartyStatementModal.tsx';
import { ReportRunnerModal, type ReportRef } from '../components/ReportRunnerModal.tsx';
import { Button, Card, Input, Modal, Select, StatusBadge, Tabs } from '../components/ui.tsx';

export function CrmPage({ onToast }: { onToast: (msg: string, type?: 'ok' | 'err') => void }) {
  const { openReportPrint } = useCustomization();
  const { requestDelete } = useUndoDelete();
  const [activeReport, setActiveReport] = useState<ReportRef | null>(null);
  const [partyStmt, setPartyStmt] = useState<{ kind: 'customer' | 'supplier'; id: number; name?: string } | null>(null);
  const [inspectDoc, setInspectDoc] = useState<{ docType: string; docId: number; docNo: string } | null>(null);
  const [tab, setTab] = useState<'customers' | 'reps' | 'regions' | 'agreements'>('customers');
  const [customers, setCustomers] = useState<Array<Record<string, unknown>>>([]);
  const [reps, setReps] = useState<Array<Record<string, unknown>>>([]);
  const [regions, setRegions] = useState<Array<Record<string, unknown>>>([]);
  const [agreements, setAgreements] = useState<Array<Record<string, unknown>>>([]);
  const [items, setItems] = useState<Array<{ id: number; name: string; code: string }>>([]);

  // Customer create / edit
  const [showCustModal, setShowCustModal] = useState(false);
  const [editingCustId, setEditingCustId] = useState<number | null>(null);
  const [custForm, setCustForm] = useState({
    name: '',
    schoolName: '',
    customerType: 'SCHOOL',
    regionId: '',
    salesRepId: '',
    phonePrimary: '',
    address: '',
    creditLimit: '0',
    paymentTermDays: '30',
    status: 'ACTIVE',
  });

  // Rep create / edit
  const [showRepModal, setShowRepModal] = useState(false);
  const [editingRepId, setEditingRepId] = useState<number | null>(null);
  const [repForm, setRepForm] = useState({ name: '', phone: '', regionId: '', monthlyTarget: '100000' });

  // Region create / edit
  const [showRegModal, setShowRegModal] = useState(false);
  const [editingRegId, setEditingRegId] = useState<number | null>(null);
  const [regForm, setRegForm] = useState({ code: '', name: '', description: '' });

  // Agreement modal (Create & Edit)
  const [showAgree, setShowAgree] = useState(false);
  const [editingAgreeId, setEditingAgreeId] = useState<number | null>(null);
  const [agForm, setAgForm] = useState({
    customerId: '',
    itemId: '',
    agreedPrice: '0',
    discountPct: '0',
    validFrom: new Date().toISOString().slice(0, 10),
    validTo: `${new Date().getFullYear()}-12-31`,
    annualAgreementRef: '',
  });

  // Statement & Rep Transfer
  const [stmtModal, setStmtModal] = useState<{
    customer: Record<string, unknown>;
    ledger: { openingBalanceMinor: number; closingBalanceMinor: number; rows: Array<Record<string, unknown>> };
    aging: { d0_30: number; d31_60: number; d61_90: number; d90_plus: number; overdueCount: number };
    repHistory: Array<Record<string, unknown>>;
  } | null>(null);
  const [transferModal, setTransferModal] = useState<{ customerId: number; name: string } | null>(null);
  const [toRepId, setToRepId] = useState('');
  const [transferReason, setTransferReason] = useState('');

  const loadAll = async () => {
    const [c, rp, rg, ag, it] = await Promise.all([
      apiRequest<Array<Record<string, unknown>>>('/api/customers'),
      apiRequest<Array<Record<string, unknown>>>('/api/sales-reps'),
      apiRequest<Array<Record<string, unknown>>>('/api/regions'),
      apiRequest<Array<Record<string, unknown>>>('/api/price-agreements'),
      apiRequest<typeof items>('/api/items'),
    ]);
    setCustomers(c);
    setReps(rp);
    setRegions(rg);
    setAgreements(ag);
    setItems(it);
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const saveCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingCustId) {
        await apiRequest(`/api/customers/${editingCustId}`, {
          method: 'PUT',
          body: {
            name: custForm.name,
            schoolName: custForm.schoolName || null,
            customerType: custForm.customerType,
            regionId: custForm.regionId ? Number(custForm.regionId) : null,
            phonePrimary: custForm.phonePrimary || null,
            address: custForm.address || null,
            creditLimit: Number(custForm.creditLimit || 0),
            paymentTermDays: Number(custForm.paymentTermDays || 0),
            status: custForm.status,
          },
        });
        onToast('تم تعديل بيانات العميل بنجاح');
      } else {
        const res = await apiRequest<{ code: string }>('/api/customers', {
          method: 'POST',
          body: {
            ...custForm,
            regionId: custForm.regionId ? Number(custForm.regionId) : null,
            salesRepId: custForm.salesRepId ? Number(custForm.salesRepId) : null,
            creditLimit: Number(custForm.creditLimit || 0),
            paymentTermDays: Number(custForm.paymentTermDays || 0),
          },
        });
        onToast(`تم إنشاء ملف العميل بكود فريد: ${res.code}`);
      }
      setShowCustModal(false);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'فشل حفظ العميل', 'err');
    }
  };

  const openStatement = async (id: number) => {
    const data = await apiRequest<NonNullable<typeof stmtModal>>(`/api/customers/${id}/statement`);
    setStmtModal(data);
  };

  const handleTransferRep = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferModal) return;
    try {
      await apiRequest(`/api/customers/${transferModal.customerId}/transfer-rep`, {
        method: 'POST',
        body: { toRepId: Number(toRepId), reason: transferReason },
      });
      onToast('تم نقل مسؤولية العميل مع حفظ التاريخ');
      setTransferModal(null);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'فشل نقل المندوب', 'err');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          active={tab}
          onChange={(id) => setTab(id as typeof tab)}
          tabs={[
            { id: 'customers', label: 'العملاء', count: customers.length },
            { id: 'reps', label: 'المناديب', count: reps.length },
            { id: 'regions', label: 'المناطق', count: regions.length },
            { id: 'agreements', label: 'اتفاقيات الأسعار الخاصة', count: agreements.length },
          ]}
        />
        <div className="flex gap-2">
          {tab === 'customers' && (
            <Button
              size="sm"
              onClick={() => {
                setEditingCustId(null);
                setCustForm({ name: '', schoolName: '', customerType: 'SCHOOL', regionId: '', salesRepId: '', phonePrimary: '', address: '', creditLimit: '0', paymentTermDays: '30', status: 'ACTIVE' });
                setShowCustModal(true);
              }}
            >
              <Plus className="h-4 w-4" /> عميل جديد
            </Button>
          )}
          {tab === 'reps' && (
            <Button
              size="sm"
              onClick={() => {
                setEditingRepId(null);
                setRepForm({ name: '', phone: '', regionId: '', monthlyTarget: '100000' });
                setShowRepModal(true);
              }}
            >
              <Plus className="h-4 w-4" /> مندوب جديد
            </Button>
          )}
          {tab === 'regions' && (
            <Button
              size="sm"
              onClick={() => {
                setEditingRegId(null);
                setRegForm({ code: '', name: '', description: '' });
                setShowRegModal(true);
              }}
            >
              <Plus className="h-4 w-4" /> منطقة جديدة
            </Button>
          )}
          {tab === 'agreements' && (
            <Button
              size="sm"
              onClick={() => {
                setEditingAgreeId(null);
                setAgForm({
                  customerId: '',
                  itemId: '',
                  agreedPrice: '0',
                  discountPct: '0',
                  validFrom: new Date().toISOString().slice(0, 10),
                  validTo: `${new Date().getFullYear()}-12-31`,
                  annualAgreementRef: '',
                });
                setShowAgree(true);
              }}
            >
              <Plus className="h-4 w-4" /> اتفاقية سعر
            </Button>
          )}
        </div>
      </div>

      {tab === 'customers' && (
        <Card title="إدارة العملاء (أكواد فريدة تلقائية — تعديل وحذف وكشف حساب)">
          <EnterpriseTable
            screenCode="customers"
            title="قائمة العملاء"
            rows={customers}
            columns={[
              { key: 'code', label: 'الكود' },
              { key: 'internal_serial', label: 'التسلسل الداخلي', defaultHidden: true },
              {
                key: 'name',
                label: 'اسم العميل',
                render: (r) => (
                  <button
                    onClick={() => setPartyStmt({ kind: 'customer', id: Number(r.id), name: String(r.name) })}
                    className="font-bold text-indigo-600 hover:underline dark:text-indigo-400 text-right"
                    title="اضغط لعرض كشف حساب العميل التفصيلي بالأصناف والرصيد التراكمي"
                  >
                    {String(r.name)}
                  </button>
                ),
              },
              {
                key: 'customer_type',
                label: 'التصنيف',
                render: (r) => {
                  const map: Record<string, string> = { SCHOOL: 'مدرسة', BOOKSTORE: 'مكتبة', DISTRIBUTOR: 'موزع', COMPANY: 'شركة', INDIVIDUAL: 'فرد' };
                  return map[String(r.customer_type)] ?? String(r.customer_type);
                },
              },
              {
                key: 'region_name',
                label: 'المنطقة',
                render: (r) =>
                  r.region_id ? (
                    <button
                      onClick={() =>
                        setActiveReport({
                          code: 'region_customers',
                          title: `عملاء منطقة: ${String(r.region_name)}`,
                          params: { regionId: Number(r.region_id) },
                        })
                      }
                      className="text-sky-600 hover:underline dark:text-sky-400"
                    >
                      {String(r.region_name)}
                    </button>
                  ) : (
                    '—'
                  ),
              },
              {
                key: 'sales_rep_name',
                label: 'المندوب',
                render: (r) =>
                  r.sales_rep_id ? (
                    <button
                      onClick={() =>
                        setActiveReport({
                          code: 'rep_full',
                          title: `تقرير المندوب: ${String(r.sales_rep_name)}`,
                          params: { repId: Number(r.sales_rep_id) },
                        })
                      }
                      className="text-emerald-600 hover:underline dark:text-emerald-400"
                    >
                      {String(r.sales_rep_name)}
                    </button>
                  ) : (
                    '—'
                  ),
              },
              { key: 'phone_primary', label: 'الهاتف' },
              { key: 'current_balance_minor', label: 'الرصيد الحالي', render: (r) => formatMoney(Number(r.current_balance_minor)) },
              { key: 'total_sales_minor', label: 'إجمالي المبيعات', render: (r) => formatMoney(Number(r.total_sales_minor)) },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
              {
                key: 'actions',
                label: 'إجراءات',
                render: (r) => (
                  <div className="flex flex-wrap items-center gap-1">
                    <Button
                      size="sm"
                      variant="emerald"
                      onClick={() => setPartyStmt({ kind: 'customer', id: Number(r.id), name: String(r.name) })}
                      title="كشف حساب العميل التفصيلي بالأصناف والرصيد التراكمي"
                    >
                      <FileText className="h-3.5 w-3.5" /> كشف الحساب
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => openStatement(Number(r.id))} title="أعمار الديون">
                      <BarChart3 className="h-3.5 w-3.5" /> أعمار الديون
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setEditingCustId(Number(r.id));
                        setCustForm({
                          name: String(r.name),
                          schoolName: String(r.school_name ?? ''),
                          customerType: String(r.customer_type ?? 'SCHOOL'),
                          regionId: r.region_id ? String(r.region_id) : '',
                          salesRepId: r.sales_rep_id ? String(r.sales_rep_id) : '',
                          phonePrimary: String(r.phone_primary ?? ''),
                          address: String(r.address ?? ''),
                          creditLimit: String(Number(r.credit_limit_minor ?? 0) / 10000),
                          paymentTermDays: String(r.payment_term_days ?? 30),
                          status: String(r.status ?? 'ACTIVE'),
                        });
                        setShowCustModal(true);
                      }}
                      title="تعديل"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setTransferModal({ customerId: Number(r.id), name: String(r.name) })} title="نقل لمندوب آخر">
                      <ArrowLeftRight className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() =>
                        requestDelete({
                          label: `العميل ${String(r.name)}`,
                          note: 'سيتم حذف العميل أو أرشفته تلقائيًا إذا كانت عليه حركات مسجلة.',
                          onCommit: async () => {
                            const res = await apiRequest<{ mode: string }>(`/api/customers/${r.id}`, { method: 'DELETE' });
                            onToast(res.mode === 'DELETED' ? 'تم حذف العميل نهائيًا' : 'تمت أرشفة العميل لوجود حركات مسجلة');
                            await loadAll();
                          },
                          onDone: (ok, msg) => {
                            if (!ok) onToast(msg, 'err');
                          },
                        })
                      }
                      title="حذف العميل"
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

      {tab === 'reps' && (
        <Card title="إدارة المناديب والمبيعات والعهد والعمولات">
          <EnterpriseTable
            screenCode="sales_reps"
            title="المناديب"
            rows={reps}
            columns={[
              { key: 'code', label: 'الكود' },
              {
                key: 'name',
                label: 'الاسم',
                render: (r) => (
                  <button
                    onClick={() =>
                      setActiveReport({
                        code: 'rep_full',
                        title: `التقرير الكامل وكشف العهدة: ${String(r.name)}`,
                        params: { repId: Number(r.id) },
                      })
                    }
                    className="font-bold text-indigo-600 hover:underline dark:text-indigo-400 text-right"
                  >
                    {String(r.name)}
                  </button>
                ),
              },
              { key: 'region_name', label: 'المنطقة' },
              { key: 'monthly_target_minor', label: 'المستهدف الشهري', render: (r) => formatMoney(Number(r.monthly_target_minor)) },
              { key: 'total_sales_minor', label: 'المبيعات', render: (r) => formatMoney(Number(r.total_sales_minor)) },
              { key: 'total_collected_minor', label: 'المحصل', render: (r) => formatMoney(Number(r.total_collected_minor)) },
              { key: 'handed_over_minor', label: 'المورّد للخزينة', render: (r) => <span className="font-bold text-emerald-600">{formatMoney(Number(r.handed_over_minor ?? 0))}</span> },
              { key: 'unhanded_custody_minor', label: 'عهدة غير موردة', render: (r) => <span className="font-bold text-amber-600">{formatMoney(Number(r.unhanded_custody_minor))}</span> },
              { key: 'earned_commission_minor', label: 'العمولة المكتسبة', render: (r) => formatMoney(Number(r.earned_commission_minor)) },
              { key: 'paid_commission_minor', label: 'العمولة المصروفة', render: (r) => formatMoney(Number(r.paid_commission_minor ?? 0)) },
              {
                key: 'actions',
                label: 'إدارة وتقرير',
                render: (r) => (
                  <div className="flex flex-wrap gap-1">
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() =>
                        setActiveReport({
                          code: 'rep_full',
                          title: `التقرير الكامل وكشف العهدة: ${String(r.name)}`,
                          params: { repId: Number(r.id) },
                        })
                      }
                    >
                      <BarChart3 className="h-3.5 w-3.5" /> التقرير الكامل والعهدة
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setEditingRepId(Number(r.id));
                        setRepForm({
                          name: String(r.name),
                          phone: String(r.phone ?? ''),
                          regionId: r.region_id ? String(r.region_id) : '',
                          monthlyTarget: String(Number(r.monthly_target_minor ?? 0) / 10000),
                        });
                        setShowRepModal(true);
                      }}
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() =>
                        requestDelete({
                          label: `المندوب ${String(r.name)}`,
                          note: 'سيتم حذف المندوب أو أرشفته تلقائيًا إذا ارتبط بعمليات سابقة.',
                          onCommit: async () => {
                            const res = await apiRequest<{ mode: string }>(`/api/sales-reps/${r.id}`, { method: 'DELETE' });
                            onToast(res.mode === 'DELETED' ? 'تم حذف المندوب' : 'تمت أرشفة المندوب لارتباطه بعمليات سابقة');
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

      {tab === 'regions' && (
        <Card title="المناطق الجغرافية">
          <EnterpriseTable
            screenCode="regions"
            title="المناطق"
            rows={regions}
            columns={[
              { key: 'code', label: 'كود المنطقة' },
              {
                key: 'name',
                label: 'اسم المنطقة',
                render: (r) => (
                  <button
                    onClick={() =>
                      setActiveReport({
                        code: 'region_customers',
                        title: `عملاء وتعاملات منطقة: ${String(r.name)}`,
                        params: { regionId: Number(r.id) },
                      })
                    }
                    className="font-bold text-indigo-600 hover:underline dark:text-indigo-400"
                    title="اضغط لعرض كل العملاء في هذه المنطقة"
                  >
                    {String(r.name)}
                  </button>
                ),
              },
              { key: 'description', label: 'الوصف' },
              { key: 'customers_count', label: 'عدد العملاء' },
              { key: 'is_active', label: 'الحالة', render: (r) => <StatusBadge status={r.is_active ? 'ACTIVE' : 'CANCELLED'} /> },
              {
                key: 'actions',
                label: 'إدارة وعرض العملاء',
                render: (r) => (
                  <div className="flex flex-wrap gap-1">
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() =>
                        setActiveReport({
                          code: 'region_customers',
                          title: `عملاء منطقة: ${String(r.name)}`,
                          params: { regionId: Number(r.id) },
                        })
                      }
                    >
                      <MapPin className="h-3.5 w-3.5" /> عرض عملاء المنطقة
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setEditingRegId(Number(r.id));
                        setRegForm({ code: String(r.code), name: String(r.name), description: String(r.description ?? '') });
                        setShowRegModal(true);
                      }}
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() =>
                        requestDelete({
                          label: `المنطقة ${String(r.name)}`,
                          onCommit: async () => {
                            const res = await apiRequest<{ mode: string }>(`/api/regions/${r.id}`, { method: 'DELETE' });
                            onToast(res.mode === 'DELETED' ? 'تم حذف المنطقة' : 'تمت أرشفة المنطقة');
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

      {tab === 'agreements' && (
        <Card title="اتفاقيات الأسعار الخاصة السنوية للعملاء">
          <EnterpriseTable
            screenCode="price_agreements"
            title="اتفاقيات الأسعار"
            rows={agreements}
            columns={[
              { key: 'customer_name', label: 'العميل' },
              { key: 'item_name', label: 'الصنف / الكتاب' },
              { key: 'agreed_price_minor', label: 'السعر المتفق عليه', render: (r) => formatMoney(Number(r.agreed_price_minor)) },
              { key: 'discount_pct_scaled', label: 'خصم إضافي %', render: (r) => `${(Number(r.discount_pct_scaled) / 10000).toFixed(2)}%` },
              { key: 'valid_from', label: 'من' },
              { key: 'valid_to', label: 'إلى' },
              { key: 'annual_agreement_ref', label: 'مرجع الاتفاقية' },
              {
                key: 'actions',
                label: 'إدارة',
                render: (r) => (
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setEditingAgreeId(Number(r.id));
                        setAgForm({
                          customerId: String(r.customer_id),
                          itemId: String(r.item_id),
                          agreedPrice: String(Number(r.agreed_price_minor ?? 0) / 10000),
                          discountPct: String(Number(r.discount_pct_scaled ?? 0) / 10000),
                          validFrom: String(r.valid_from ?? new Date().toISOString().slice(0, 10)),
                          validTo: String(r.valid_to ?? `${new Date().getFullYear()}-12-31`),
                          annualAgreementRef: String(r.annual_agreement_ref ?? ''),
                        });
                        setShowAgree(true);
                      }}
                    >
                      <Edit3 className="h-3.5 w-3.5" /> تعديل
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={async () => {
                        await apiRequest(`/api/price-agreements/${r.id}`, { method: 'DELETE' });
                        onToast('تم حذف اتفاقية السعر');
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

      {/* Customer Create/Edit Modal */}
      <Modal open={showCustModal} onClose={() => setShowCustModal(false)} title={editingCustId ? 'تعديل بيانات العميل' : 'إضافة عميل جديد'}>
        <form onSubmit={saveCustomer} className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <Input label="اسم العميل (يسمح بالتكرار؛ الكود فريد)" value={custForm.name} onChange={(e) => setCustForm({ ...custForm, name: e.target.value })} required />
            <Input label="اسم المدرسة / المؤسسة" value={custForm.schoolName} onChange={(e) => setCustForm({ ...custForm, schoolName: e.target.value })} />
            <Select label="تصنيف العميل" value={custForm.customerType} onChange={(e) => setCustForm({ ...custForm, customerType: e.target.value })}>
              <option value="SCHOOL">مدرسة</option>
              <option value="BOOKSTORE">مكتبة</option>
              <option value="DISTRIBUTOR">موزع</option>
              <option value="COMPANY">شركة</option>
              <option value="INDIVIDUAL">فرد</option>
            </Select>
            <Select label="المنطقة" value={custForm.regionId} onChange={(e) => setCustForm({ ...custForm, regionId: e.target.value })}>
              <option value="">اختر المنطقة...</option>
              {regions.map((r) => <option key={String(r.id)} value={String(r.id)}>{String(r.name)}</option>)}
            </Select>
            {!editingCustId && (
              <Select label="المندوب المسؤول" value={custForm.salesRepId} onChange={(e) => setCustForm({ ...custForm, salesRepId: e.target.value })}>
                <option value="">بدون مندوب...</option>
                {reps.map((r) => <option key={String(r.id)} value={String(r.id)}>{String(r.name)}</option>)}
              </Select>
            )}
            <Input label="الهاتف الأساسي" value={custForm.phonePrimary} onChange={(e) => setCustForm({ ...custForm, phonePrimary: e.target.value })} />
            <Input label="حد الائتمان (ج.م)" type="number" value={custForm.creditLimit} onChange={(e) => setCustForm({ ...custForm, creditLimit: e.target.value })} />
            <Input label="مدة السداد (أيام)" type="number" value={custForm.paymentTermDays} onChange={(e) => setCustForm({ ...custForm, paymentTermDays: e.target.value })} />
          </div>
          <Input label="العنوان التفصيلي" value={custForm.address} onChange={(e) => setCustForm({ ...custForm, address: e.target.value })} />
          <div className="flex justify-end"><Button type="submit">{editingCustId ? 'حفظ التعديلات' : 'حفظ العميل'}</Button></div>
        </form>
      </Modal>

      {/* Rep Create/Edit Modal */}
      <Modal open={showRepModal} onClose={() => setShowRepModal(false)} title={editingRepId ? 'تعديل بيانات المندوب' : 'إضافة مندوب مبيعات وتحصيل'} size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (editingRepId) {
              await apiRequest(`/api/sales-reps/${editingRepId}`, {
                method: 'PUT',
                body: {
                  name: repForm.name,
                  phone: repForm.phone || null,
                  regionId: repForm.regionId ? Number(repForm.regionId) : null,
                  monthlyTarget: Number(repForm.monthlyTarget || 0),
                  isActive: true,
                },
              });
              onToast('تم تعديل بيانات المندوب بنجاح');
            } else {
              await apiRequest('/api/sales-reps', {
                method: 'POST',
                body: {
                  name: repForm.name,
                  phone: repForm.phone,
                  regionId: repForm.regionId ? Number(repForm.regionId) : null,
                  monthlyTarget: Number(repForm.monthlyTarget || 0),
                },
              });
              onToast('تم إضافة المندوب بنجاح');
            }
            setShowRepModal(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          <Input label="اسم المندوب" value={repForm.name} onChange={(e) => setRepForm({ ...repForm, name: e.target.value })} required />
          <Input label="الهاتف" value={repForm.phone} onChange={(e) => setRepForm({ ...repForm, phone: e.target.value })} />
          <Select label="المنطقة" value={repForm.regionId} onChange={(e) => setRepForm({ ...repForm, regionId: e.target.value })}>
            <option value="">اختر المنطقة...</option>
            {regions.map((r) => <option key={String(r.id)} value={String(r.id)}>{String(r.name)}</option>)}
          </Select>
          <Input label="المستهدف الشهري (ج.م)" type="number" value={repForm.monthlyTarget} onChange={(e) => setRepForm({ ...repForm, monthlyTarget: e.target.value })} />
          <div className="flex justify-end"><Button type="submit">{editingRepId ? 'حفظ التعديلات' : 'حفظ المندوب'}</Button></div>
        </form>
      </Modal>

      {/* Region Create/Edit Modal */}
      <Modal open={showRegModal} onClose={() => setShowRegModal(false)} title={editingRegId ? 'تعديل المنطقة' : 'إضافة منطقة'} size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (editingRegId) {
              await apiRequest(`/api/regions/${editingRegId}`, { method: 'PUT', body: { name: regForm.name, description: regForm.description || null, isActive: true } });
              onToast('تم تعديل المنطقة بنجاح');
            } else {
              await apiRequest('/api/regions', { method: 'POST', body: regForm });
              onToast('تم إضافة المنطقة');
            }
            setShowRegModal(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          {!editingRegId && <Input label="كود المنطقة" value={regForm.code} onChange={(e) => setRegForm({ ...regForm, code: e.target.value })} />}
          <Input label="اسم المنطقة" value={regForm.name} onChange={(e) => setRegForm({ ...regForm, name: e.target.value })} required />
          <Input label="الوصف" value={regForm.description} onChange={(e) => setRegForm({ ...regForm, description: e.target.value })} />
          <div className="flex justify-end"><Button type="submit">{editingRegId ? 'حفظ التعديلات' : 'حفظ المنطقة'}</Button></div>
        </form>
      </Modal>

      {/* Price Agreement Modal */}
      <Modal open={showAgree} onClose={() => setShowAgree(false)} title={editingAgreeId ? 'تعديل اتفاقية السعر الخاص' : 'إضافة اتفاقية سعر خاص لعميل'}>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (editingAgreeId) {
              await apiRequest(`/api/price-agreements/${editingAgreeId}`, {
                method: 'PUT',
                body: {
                  agreedPrice: Number(agForm.agreedPrice),
                  discountPct: Number(agForm.discountPct),
                  validFrom: agForm.validFrom,
                  validTo: agForm.validTo,
                  annualAgreementRef: agForm.annualAgreementRef || null,
                },
              });
              onToast('تم تعديل اتفاقية السعر بنجاح');
            } else {
              await apiRequest('/api/price-agreements', {
                method: 'POST',
                body: {
                  ...agForm,
                  customerId: Number(agForm.customerId),
                  itemId: Number(agForm.itemId),
                  agreedPrice: Number(agForm.agreedPrice),
                  discountPct: Number(agForm.discountPct),
                },
              });
              onToast('تم حفظ اتفاقية السعر');
            }
            setShowAgree(false);
            setEditingAgreeId(null);
            await loadAll();
          }}
          className="space-y-3"
        >
          <div className="grid gap-3 md:grid-cols-2">
            <Select label="العميل" value={agForm.customerId} onChange={(e) => setAgForm({ ...agForm, customerId: e.target.value })} required disabled={Boolean(editingAgreeId)}>
              <option value="">اختر العميل...</option>
              {customers.map((c) => <option key={String(c.id)} value={String(c.id)}>{String(c.name)}</option>)}
            </Select>
            <Select label="الصنف" value={agForm.itemId} onChange={(e) => setAgForm({ ...agForm, itemId: e.target.value })} required disabled={Boolean(editingAgreeId)}>
              <option value="">اختر الصنف...</option>
              {items.map((it) => <option key={it.id} value={it.id}>{it.name}</option>)}
            </Select>
            <Input label="السعر المتفق عليه" type="number" step="0.01" value={agForm.agreedPrice} onChange={(e) => setAgForm({ ...agForm, agreedPrice: e.target.value })} required />
            <Input label="نسبة الخصم %" type="number" step="0.01" value={agForm.discountPct} onChange={(e) => setAgForm({ ...agForm, discountPct: e.target.value })} />
            <Input label="ساري من" type="date" value={agForm.validFrom} onChange={(e) => setAgForm({ ...agForm, validFrom: e.target.value })} required />
            <Input label="ساري حتى" type="date" value={agForm.validTo} onChange={(e) => setAgForm({ ...agForm, validTo: e.target.value })} required />
          </div>
          <Input label="مرجع الاتفاقية السنوية" value={agForm.annualAgreementRef} onChange={(e) => setAgForm({ ...agForm, annualAgreementRef: e.target.value })} />
          <div className="flex justify-end"><Button type="submit">{editingAgreeId ? 'حفظ التعديلات' : 'حفظ الاتفاقية'}</Button></div>
        </form>
      </Modal>

      {/* Customer Statement & Aging Modal */}
      <Modal open={Boolean(stmtModal)} onClose={() => setStmtModal(null)} title={`كشف حساب تفصيلي وأعمار ديون: ${String(stmtModal?.customer.name ?? '')}`} size="xl">
        {stmtModal && (
          <div className="space-y-4">
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="emerald"
                onClick={() =>
                  openReportPrint({
                    title: `كشف حساب العميل: ${String(stmtModal.customer.name)} (${String(stmtModal.customer.code)})`,
                    columns: [
                      { label: 'التاريخ' },
                      { label: 'رقم القيد' },
                      { label: 'البيان' },
                      { label: 'مدين' },
                      { label: 'دائن' },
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
                      { label: 'الرصيد الختامي', value: formatMoney(stmtModal.ledger.closingBalanceMinor) },
                      { label: '0-30 يوم', value: formatMoney(stmtModal.aging.d0_30) },
                      { label: '+90 يوم', value: formatMoney(stmtModal.aging.d90_plus) },
                    ],
                  })
                }
              >
                <Printer className="h-4 w-4" /> طباعة كشف الحساب الرسمي
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="rounded-lg bg-slate-100 p-3 text-xs dark:bg-slate-800">
                <span className="text-slate-500">0-30 يوم: </span>
                <strong className="block text-sm">{formatMoney(stmtModal.aging.d0_30)}</strong>
              </div>
              <div className="rounded-lg bg-amber-50 p-3 text-xs dark:bg-amber-950/40">
                <span className="text-amber-600">31-60 يوم: </span>
                <strong className="block text-sm">{formatMoney(stmtModal.aging.d31_60)}</strong>
              </div>
              <div className="rounded-lg bg-orange-50 p-3 text-xs dark:bg-orange-950/40">
                <span className="text-orange-600">61-90 يوم: </span>
                <strong className="block text-sm">{formatMoney(stmtModal.aging.d61_90)}</strong>
              </div>
              <div className="rounded-lg bg-rose-50 p-3 text-xs dark:bg-rose-950/40">
                <span className="text-rose-600">+90 يوم ({stmtModal.aging.overdueCount} متأخرة): </span>
                <strong className="block text-sm">{formatMoney(stmtModal.aging.d90_plus)}</strong>
              </div>
            </div>

            <EnterpriseTable
              screenCode="customer_statement"
              title={`كشف حساب ${String(stmtModal.customer.name)}`}
              rows={stmtModal.ledger.rows}
              columns={[
                { key: 'postingDate', label: 'التاريخ' },
                { key: 'entryNo', label: 'رقم القيد' },
                { key: 'description', label: 'البيان' },
                { key: 'debitMinor', label: 'مدين', render: (r) => formatMoney(Number(r.debitMinor)) },
                { key: 'creditMinor', label: 'دائن', render: (r) => formatMoney(Number(r.creditMinor)) },
                { key: 'runningBalanceMinor', label: 'الرصيد التراكمي', render: (r) => <strong>{formatMoney(Number(r.runningBalanceMinor))}</strong> },
              ]}
            />

            {stmtModal.repHistory.length > 0 && (
              <div className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-700">
                <p className="mb-1.5 font-bold">تاريخ انتقال مسؤولية المناديب:</p>
                {stmtModal.repHistory.map((h, i) => (
                  <p key={i} className="text-slate-600 dark:text-slate-300">
                    {String(h.effective_date)}: من {String(h.from_rep_name ?? 'غير معين')} ← إلى {String(h.to_rep_name)} ({String(h.reason ?? '')})
                  </p>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Transfer Rep Modal */}
      <Modal open={Boolean(transferModal)} onClose={() => setTransferModal(null)} title={`نقل العميل: ${transferModal?.name ?? ''}`} size="md">
        <form onSubmit={handleTransferRep} className="space-y-3">
          <Select label="المندوب الجديد" value={toRepId} onChange={(e) => setToRepId(e.target.value)} required>
            <option value="">اختر المندوب...</option>
            {reps.map((r) => <option key={String(r.id)} value={String(r.id)}>{String(r.name)}</option>)}
          </Select>
          <Input label="سبب النقل" value={transferReason} onChange={(e) => setTransferReason(e.target.value)} required />
          <div className="flex justify-end"><Button type="submit">تنفيذ النقل وحفظ التاريخ</Button></div>
        </form>
      </Modal>

      <PartyStatementModal
        target={partyStmt}
        onClose={() => setPartyStmt(null)}
        onOpenDoc={(docType, docId, docNo) => {
          setPartyStmt(null);
          setInspectDoc({ docType, docId, docNo });
        }}
      />
      <DocumentInspectorModal
        target={inspectDoc}
        onClose={() => setInspectDoc(null)}
        onOpenParty={(kind, id, name) => {
          setInspectDoc(null);
          setPartyStmt({ kind, id, name });
        }}
      />
      <ReportRunnerModal report={activeReport} onClose={() => setActiveReport(null)} />
    </div>
  );
}
