import React, { useEffect, useState } from 'react';
import { formatMoney } from '@print-master/shared';
import { BellRing, Check, Plus, Trash2, XCircle } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { EnterpriseTable } from '../components/EnterpriseTable.tsx';
import { Badge, Button, Card, Input, Modal, Select, StatusBadge, Tabs } from '../components/ui.tsx';

export function GovernancePage({ onToast }: { onToast: (msg: string, type?: 'ok' | 'err') => void }) {
  const [tab, setTab] = useState<'commissions' | 'taxes' | 'reversal' | 'notifications' | 'control' | 'whatsapp'>('commissions');
  const [commissions, setCommissions] = useState<Array<Record<string, unknown>>>([]);
  const [plans, setPlans] = useState<Array<Record<string, unknown>>>([]);
  const [taxes, setTaxes] = useState<Array<Record<string, unknown>>>([]);
  const [notifications, setNotifications] = useState<Array<Record<string, unknown>>>([]);
  const [waLogs, setWaLogs] = useState<Array<Record<string, unknown>>>([]);
  const [controlSummary, setControlSummary] = useState<{
    amendedInvoices: Array<Record<string, unknown>>;
    cancelledReceipts: Array<Record<string, unknown>>;
    adjustedCommissions: Array<Record<string, unknown>>;
    treasuryVariances: Array<Record<string, unknown>>;
    sensitiveAudits: Array<Record<string, unknown>>;
  } | null>(null);

  const [salesInvoices, setSalesInvoices] = useState<Array<{ id: number; doc_no: string; status: string }>>([]);
  const [purchaseInvoices, setPurchaseInvoices] = useState<Array<{ id: number; doc_no: string; status: string }>>([]);
  const [receipts, setReceipts] = useState<Array<{ id: number; doc_no: string; status: string }>>([]);
  const [treasuries, setTreasuries] = useState<Array<{ id: number; name: string; current_balance_minor?: number }>>([]);
  const [payCommModal, setPayCommModal] = useState<{ id: number; salesRepId: number; repName: string; amountMinor: number } | null>(null);
  const [payCommTreasuryId, setPayCommTreasuryId] = useState('');

  // 9-Step Reversal Wizard state
  const [revDocType, setRevDocType] = useState<'SALES_INVOICE' | 'PURCHASE_INVOICE' | 'RECEIPT_VOUCHER' | 'PAYMENT_VOUCHER'>('SALES_INVOICE');
  const [revDocId, setRevDocId] = useState('');
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);
  const [revReason, setRevReason] = useState('');
  const [confirm1, setConfirm1] = useState(false);
  const [confirm2, setConfirm2] = useState(false);
  const [mgrPwd, setMgrPwd] = useState('');

  // New Tax Rule / Commission Plan Modals
  const [showTax, setShowTax] = useState(false);
  const [taxForm, setTaxForm] = useState({ code: '', name: '', taxType: 'VAT', ratePct: '14', isExempt: false });
  const [showPlan, setShowPlan] = useState(false);
  const [planForm, setPlanForm] = useState({ name: '', basis: 'NET_SALES', tierMode: 'WHOLE_AMOUNT', rate1: '2', rate2: '2.5', rate3: '3' });

  const loadAll = async () => {
    const [cm, pl, tx, nf, wa, si, pi, rv, trs] = await Promise.all([
      apiRequest<Array<Record<string, unknown>>>('/api/commissions'),
      apiRequest<Array<Record<string, unknown>>>('/api/commission-plans'),
      apiRequest<Array<Record<string, unknown>>>('/api/tax-rules'),
      apiRequest<Array<Record<string, unknown>>>('/api/notifications'),
      apiRequest<Array<Record<string, unknown>>>('/api/whatsapp/logs'),
      apiRequest<typeof salesInvoices>('/api/sales-invoices'),
      apiRequest<typeof purchaseInvoices>('/api/purchase-invoices'),
      apiRequest<typeof receipts>('/api/receipt-vouchers'),
      apiRequest<typeof treasuries>('/api/treasuries'),
    ]);
    setCommissions(cm);
    setPlans(pl);
    setTaxes(tx);
    setNotifications(nf);
    setWaLogs(wa);
    setSalesInvoices(si.filter((x) => x.status === 'POSTED'));
    setPurchaseInvoices(pi.filter((x) => x.status === 'POSTED'));
    setReceipts(rv.filter((x) => x.status === 'POSTED'));
    setTreasuries(trs);

    try {
      const ctrl = await apiRequest<NonNullable<typeof controlSummary>>('/api/control-center/summary');
      setControlSummary(ctrl);
    } catch {
      // non-admin user
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const docChoices =
    revDocType === 'SALES_INVOICE' ? salesInvoices : revDocType === 'PURCHASE_INVOICE' ? purchaseInvoices : receipts;

  return (
    <div className="space-y-4">
      <Tabs
        active={tab}
        onChange={(id) => setTab(id as typeof tab)}
        tabs={[
          { id: 'commissions', label: 'العمولات والشرائح', count: commissions.length },
          { id: 'taxes', label: 'الضرائب والخصومات', count: taxes.length },
          { id: 'reversal', label: 'إلغاء وتعديل المستندات المعتمدة' },
          { id: 'notifications', label: 'مركز الإشعارات', count: notifications.filter((n) => n.resolution_status === 'OPEN').length },
          { id: 'whatsapp', label: 'سجل رسائل واتساب', count: waLogs.length },
          { id: 'control', label: 'مركز الرقابة العليا (Audit)' },
        ]}
      />

      {tab === 'commissions' && (
        <div className="space-y-4">
          <Card
            title="خطط وشرائح عمولات المناديب"
            actions={<Button size="sm" onClick={() => setShowPlan(true)}><Plus className="h-4 w-4" /> خطة عمولات شرائحية</Button>}
          >
            <div className="grid gap-3 md:grid-cols-2">
              {plans.map((p) => (
                <div key={String(p.id)} className="flex items-center justify-between rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800">
                  <div>
                    <div className="font-bold">{String(p.name)} ({String(p.code)})</div>
                    <div className="text-slate-500">الأساس: {String(p.basis)} | النمط: {String(p.tier_mode)}</div>
                  </div>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={async () => {
                      if (!window.confirm(`حذف/أرشفة خطة ${String(p.name)}؟`)) return;
                      const res = await apiRequest<{ mode: string }>(`/api/commission-plans/${p.id}`, { method: 'DELETE' });
                      onToast(res.mode === 'DELETED' ? 'تم حذف الخطة' : 'تمت أرشفة الخطة لارتباطها بسجل عمولات');
                      await loadAll();
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          </Card>

          <Card title="سجل عمولات المناديب التفصيلي (يحفظ التاريخ والتسويات دون حذف)">
            <EnterpriseTable
              screenCode="commissions"
              title="عمولات المناديب"
              rows={commissions}
              columns={[
                { key: 'sales_rep_name', label: 'المندوب' },
                { key: 'plan_name', label: 'الخطة' },
                { key: 'source_doc_type', label: 'المصدر' },
                { key: 'source_doc_id', label: 'رقم المستند' },
                { key: 'base_amount_minor', label: 'الوعاء', render: (r) => formatMoney(Number(r.base_amount_minor)) },
                { key: 'rate_pct_scaled', label: 'النسبة %', render: (r) => `${(Number(r.rate_pct_scaled) / 10000).toFixed(2)}%` },
                { key: 'commission_amount_minor', label: 'العمولة', render: (r) => <strong>{formatMoney(Number(r.commission_amount_minor))}</strong> },
                { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
                {
                  key: 'actions',
                  label: 'صرف',
                  render: (r) =>
                    (r.status === 'EARNED' || r.status === 'APPROVED') && Number(r.commission_amount_minor) > 0 && treasuries[0] ? (
                      <Button
                        size="sm"
                        variant="emerald"
                        onClick={() => {
                          setPayCommTreasuryId('');
                          setPayCommModal({
                            id: Number(r.id),
                            salesRepId: Number(r.sales_rep_id),
                            repName: String(r.sales_rep_name ?? ''),
                            amountMinor: Number(r.commission_amount_minor),
                          });
                        }}
                      >
                        اعتماد وصرف
                      </Button>
                    ) : null,
                },
              ]}
            />
          </Card>
        </div>
      )}

      {tab === 'taxes' && (
        <Card
          title="قواعد الضرائب الديناميكية (جاهزة للتعديل دون تثبيت برمجي + توافق ETA)"
          actions={<Button size="sm" onClick={() => setShowTax(true)}><Plus className="h-4 w-4" /> قاعدة ضريبية</Button>}
        >
          <EnterpriseTable
            screenCode="tax_rules"
            title="الضرائب"
            rows={taxes}
            columns={[
              { key: 'code', label: 'الكود' },
              { key: 'name', label: 'اسم الضريبة' },
              { key: 'tax_type', label: 'النوع' },
              { key: 'rate_pct_scaled', label: 'النسبة %', render: (r) => `${(Number(r.rate_pct_scaled) / 10000).toFixed(2)}%` },
              { key: 'eta_tax_type', label: 'كود ETA' },
              { key: 'eta_sub_type', label: 'النوع الفرعي ETA' },
              { key: 'is_exempt', label: 'الإعفاء', render: (r) => r.is_exempt ? 'معفى' : 'خاضع' },
              {
                key: 'actions',
                label: 'حذف',
                render: (r) => (
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={async () => {
                      if (!window.confirm(`حذف/أرشفة القاعدة الضريبية ${String(r.name)}؟`)) return;
                      const res = await apiRequest<{ mode: string }>(`/api/tax-rules/${r.id}`, { method: 'DELETE' });
                      onToast(res.mode === 'DELETED' ? 'تم حذف القاعدة الضريبية' : 'تمت أرشفة القاعدة الضريبية');
                      await loadAll();
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                ),
              },
            ]}
          />
        </Card>
      )}

      {tab === 'reversal' && (
        <Card
          title="بروتوكول إلغاء وتعديل المستندات المعتمدة (9 خطوات موثقة + فحص الارتباطات)"
          subtitle="المستندات المعتمدة لا تُحذف أبدًا؛ يتم عرض الأثر والتحقق من التحصيلات والمرتجعات وعكس القيود والمخزون والعمولات داخل معاملة واحدة"
        >
          <div className="space-y-4">
            <div className="grid gap-3 md:grid-cols-3">
              <Select label="نوع المستند" value={revDocType} onChange={(e) => { setRevDocType(e.target.value as typeof revDocType); setRevDocId(''); setPreview(null); }}>
                <option value="SALES_INVOICE">فاتورة مبيعات</option>
                <option value="PURCHASE_INVOICE">فاتورة مشتريات</option>
                <option value="RECEIPT_VOUCHER">سند قبض</option>
              </Select>
              <Select label="اختر المستند المرحل" value={revDocId} onChange={(e) => { setRevDocId(e.target.value); setPreview(null); }}>
                <option value="">اختر المستند...</option>
                {docChoices.map((d) => <option key={d.id} value={d.id}>{d.doc_no}</option>)}
              </Select>
              <div className="flex items-end">
                <Button
                  disabled={!revDocId}
                  onClick={async () => {
                    const p = await apiRequest<Record<string, unknown>>('/api/documents/preview-reversal', {
                      method: 'POST',
                      body: { docType: revDocType, docId: Number(revDocId) },
                    });
                    setPreview(p);
                  }}
                >
                  2. معاينة الأثر والارتباطات
                </Button>
              </div>
            </div>

            {preview && (
              <div className="space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs dark:border-slate-700 dark:bg-slate-800/50">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold">معاينة أثر المستند: {String(preview.docNo)}</span>
                  <Badge tone={preview.canCancelDirectly ? 'emerald' : 'rose'}>
                    {preview.canCancelDirectly ? 'قابل للإلغاء والعكس' : 'ممنوع بسبب ارتباطات تابعة'}
                  </Badge>
                </div>

                {Array.isArray(preview.blockingDependencies) && preview.blockingDependencies.length > 0 && (
                  <div className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-rose-800 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-200">
                    <p className="font-bold">مستندات مرتبطة تمنع الإلغاء المباشر:</p>
                    {(preview.blockingDependencies as Array<{ docNo: string; reason: string }>).map((b, idx) => (
                      <p key={idx}>• {b.docNo}: {b.reason}</p>
                    ))}
                  </div>
                )}

                <div className="grid gap-2 sm:grid-cols-3">
                  <div>قيود محاسبية ستُعكس: <strong>{(preview.accountingEntriesToReverse as number[]).length}</strong></div>
                  <div>أثر رصيد العميل: <strong>{formatMoney(Number(preview.customerBalanceDeltaMinor))}</strong></div>
                  <div>أثر العمولة: <strong>{formatMoney(Number(preview.commissionDeltaMinor))}</strong></div>
                </div>

                {Boolean(preview.canCancelDirectly) && (
                  <div className="space-y-3 border-t border-slate-200 pt-3 dark:border-slate-700">
                    <Input label="4. سبب الإلغاء / التعديل الموثق" value={revReason} onChange={(e) => setRevReason(e.target.value)} required />
                    <label className="flex items-center gap-2 font-semibold">
                      <input type="checkbox" checked={confirm1} onChange={(e) => setConfirm1(e.target.checked)} />
                      5. التأكيد الأول: أقر بمراجعة بيانات المستند وأثره المالي والمخزني
                    </label>
                    <label className="flex items-center gap-2 font-semibold">
                      <input type="checkbox" checked={confirm2} onChange={(e) => setConfirm2(e.target.checked)} />
                      6. التأكيد الثاني: أوافق على إنشاء قيود عكسية وتسوية العمولات دون حذف السجل التاريخي
                    </label>
                    {Boolean(preview.requiresManagerPassword) && (
                      <Input label="7. كلمة مرور المدير للاعتماد" type="password" value={mgrPwd} onChange={(e) => setMgrPwd(e.target.value)} />
                    )}
                    <div className="flex gap-2">
                      <Button
                        variant="danger"
                        onClick={async () => {
                          try {
                            await apiRequest('/api/documents/execute-cancellation', {
                              method: 'POST',
                              body: {
                                docType: revDocType,
                                docId: Number(revDocId),
                                reason: revReason,
                                confirmStep1: confirm1,
                                confirmStep2: confirm2,
                                managerPassword: mgrPwd,
                                markAmended: false,
                              },
                            });
                            onToast('تم عكس المستند محاسبيًا ومخزنيًا وتحديث العمولات وسجل التدقيق');
                            setPreview(null);
                            setRevReason('');
                            setConfirm1(false);
                            setConfirm2(false);
                            setMgrPwd('');
                            await loadAll();
                          } catch (err) {
                            onToast(err instanceof Error ? err.message : 'تعذر تنفيذ الإلغاء', 'err');
                          }
                        }}
                      >
                        <XCircle className="h-4 w-4" /> تنفيذ الإلغاء والعكس الكامل
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </Card>
      )}

      {tab === 'notifications' && (
        <Card
          title="مركز الإشعارات والتنبيهات التشغيلية الموحد"
          actions={
            <Button
              size="sm"
              onClick={async () => {
                const res = await apiRequest<{ alertsProcessed: number }>('/api/notifications/scan', { method: 'POST', body: {} });
                onToast(`تم فحص النظام ومعالجة ${res.alertsProcessed} تنبيه`);
                await loadAll();
              }}
            >
              <BellRing className="h-4 w-4" /> فحص التنبيهات الآن
            </Button>
          }
        >
          <EnterpriseTable
            screenCode="notifications"
            title="الإشعارات"
            rows={notifications}
            columns={[
              { key: 'severity', label: 'الخطورة', render: (r) => <Badge tone={r.severity === 'CRITICAL' ? 'rose' : r.severity === 'HIGH' ? 'amber' : 'sky'}>{String(r.severity)}</Badge> },
              { key: 'title', label: 'التنبيه' },
              { key: 'message', label: 'التفاصيل' },
              { key: 'due_at', label: 'موعد المعالجة' },
              { key: 'resolution_status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.resolution_status)} /> },
              {
                key: 'actions',
                label: 'إجراء',
                render: (r) =>
                  r.resolution_status !== 'RESOLVED' ? (
                    <Button
                      size="sm"
                      variant="emerald"
                      onClick={async () => {
                        await apiRequest(`/api/notifications/${r.id}/resolve`, { method: 'POST', body: {} });
                        await loadAll();
                      }}
                    >
                      <Check className="h-3.5 w-3.5" /> تمت المعالجة
                    </Button>
                  ) : null,
              },
            ]}
          />
        </Card>
      )}

      {tab === 'whatsapp' && (
        <Card title="سجل إرسال الفواتير والمستندات عبر واتساب">
          <EnterpriseTable
            screenCode="whatsapp_logs"
            title="سجل واتساب"
            rows={waLogs}
            columns={[
              { key: 'sent_at', label: 'وقت الإرسال' },
              { key: 'doc_no', label: 'المستند' },
              { key: 'customer_name', label: 'العميل' },
              { key: 'recipient_phone', label: 'رقم الهاتف' },
              { key: 'channel', label: 'القناة' },
              { key: 'status', label: 'الحالة الفعلية', render: (r) => <StatusBadge status={String(r.status)} /> },
              { key: 'sent_by_name', label: 'المستخدم' },
              { key: 'error_message', label: 'تفاصيل/خطأ' },
            ]}
          />
        </Card>
      )}

      {tab === 'control' && (
        <Card title="مركز الرقابة ومراجعة العمليات الحساسة (للإدارة العليا)">
          {!controlSummary ? (
            <p className="text-xs text-slate-500">هذه الشاشة مخصصة للإدارة العليا والمصرح لهم بصلاحية الرقابة.</p>
          ) : (
            <div className="space-y-4">
              <div className="grid gap-3 text-xs sm:grid-cols-4">
                <div className="rounded-lg bg-rose-50 p-3 dark:bg-rose-950/40">فواتير ملغاة/معدلة: <strong>{controlSummary.amendedInvoices.length}</strong></div>
                <div className="rounded-lg bg-amber-50 p-3 dark:bg-amber-950/40">سندات قبض ملغاة: <strong>{controlSummary.cancelledReceipts.length}</strong></div>
                <div className="rounded-lg bg-indigo-50 p-3 dark:bg-indigo-950/40">تسويات عمولات: <strong>{controlSummary.adjustedCommissions.length}</strong></div>
                <div className="rounded-lg bg-slate-100 p-3 dark:bg-slate-800">فروقات خزائن: <strong>{controlSummary.treasuryVariances.length}</strong></div>
              </div>
              <EnterpriseTable
                screenCode="audit_logs"
                title="سجل التدقيق الحساس غير القابل للحذف"
                rows={controlSummary.sensitiveAudits}
                columns={[
                  { key: 'created_at', label: 'التاريخ والوقت' },
                  { key: 'username', label: 'المستخدم' },
                  { key: 'severity', label: 'الدرجة', render: (r) => <Badge tone={r.severity === 'CRITICAL' ? 'rose' : 'amber'}>{String(r.severity)}</Badge> },
                  { key: 'action', label: 'العملية' },
                  { key: 'entity_type', label: 'الكيان' },
                  { key: 'doc_no', label: 'المرجع' },
                  { key: 'reason', label: 'السبب' },
                ]}
              />
            </div>
          )}
        </Card>
      )}

      <Modal open={showTax} onClose={() => setShowTax(false)} title="إضافة قاعدة ضريبية جديدة" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            await apiRequest('/api/tax-rules', {
              method: 'POST',
              body: { ...taxForm, ratePct: Number(taxForm.ratePct) },
            });
            onToast('تم إضافة القاعدة الضريبية');
            setShowTax(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          <Input label="الكود" value={taxForm.code} onChange={(e) => setTaxForm({ ...taxForm, code: e.target.value })} required />
          <Input label="الاسم" value={taxForm.name} onChange={(e) => setTaxForm({ ...taxForm, name: e.target.value })} required />
          <Input label="النسبة %" type="number" step="0.01" value={taxForm.ratePct} onChange={(e) => setTaxForm({ ...taxForm, ratePct: e.target.value })} required />
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={taxForm.isExempt} onChange={(e) => setTaxForm({ ...taxForm, isExempt: e.target.checked })} />
            معفى من الضريبة
          </label>
          <div className="flex justify-end"><Button type="submit">حفظ</Button></div>
        </form>
      </Modal>

      <Modal open={showPlan} onClose={() => setShowPlan(false)} title="إنشاء خطة عمولات شرائحية تصاعدية" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            await apiRequest('/api/commission-plans', {
              method: 'POST',
              body: {
                name: planForm.name,
                basis: planForm.basis,
                tierMode: planForm.tierMode,
                rules: [
                  {
                    ruleName: 'الشرائح التصاعدية القياسية',
                    tiers: [
                      { fromAmount: 0, toAmount: 100000, ratePct: Number(planForm.rate1) },
                      { fromAmount: 100000, toAmount: 200000, ratePct: Number(planForm.rate2) },
                      { fromAmount: 200000, toAmount: null, ratePct: Number(planForm.rate3) },
                    ],
                  },
                ],
              },
            });
            onToast('تم إنشاء خطة العمولات الشرائحية');
            setShowPlan(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          <Input label="اسم الخطة" value={planForm.name} onChange={(e) => setPlanForm({ ...planForm, name: e.target.value })} required />
          <Select label="أساس الاحتساب" value={planForm.basis} onChange={(e) => setPlanForm({ ...planForm, basis: e.target.value })}>
            <option value="NET_SALES">نسبة من صافي المبيعات</option>
            <option value="GROSS_SALES">نسبة من إجمالي المبيعات</option>
            <option value="ACTUAL_COLLECTION">نسبة من التحصيل الفعلي</option>
            <option value="REALIZED_PROFIT">نسبة من الربح المحقق</option>
          </Select>
          <Select label="تطبيق الشرائح" value={planForm.tierMode} onChange={(e) => setPlanForm({ ...planForm, tierMode: e.target.value })}>
            <option value="WHOLE_AMOUNT">على كامل المبيعات</option>
            <option value="MARGINAL_SLABS">على الجزء الواقع داخل الشريحة</option>
          </Select>
          <div className="grid grid-cols-3 gap-2">
            <Input label="حتى 100 ألف %" type="number" step="0.1" value={planForm.rate1} onChange={(e) => setPlanForm({ ...planForm, rate1: e.target.value })} />
            <Input label="100-200 ألف %" type="number" step="0.1" value={planForm.rate2} onChange={(e) => setPlanForm({ ...planForm, rate2: e.target.value })} />
            <Input label="أكثر من 200 ألف %" type="number" step="0.1" value={planForm.rate3} onChange={(e) => setPlanForm({ ...planForm, rate3: e.target.value })} />
          </div>
          <div className="flex justify-end"><Button type="submit">حفظ الخطة</Button></div>
        </form>
      </Modal>

      {/* Commission Payout Treasury Selection Modal */}
      <Modal
        open={Boolean(payCommModal)}
        onClose={() => setPayCommModal(null)}
        title={`صرف عمولة المندوب: ${payCommModal?.repName ?? ''}`}
        size="md"
      >
        {payCommModal && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await apiRequest('/api/commissions/approve-and-pay', {
                  method: 'POST',
                  body: {
                    salesRepId: payCommModal.salesRepId,
                    commissionIds: [payCommModal.id],
                    treasuryId: Number(payCommTreasuryId),
                  },
                });
                onToast('تم صرف العمولة من الخزينة المختارة وترحيل القيد المحاسبي');
                setPayCommModal(null);
                await loadAll();
              } catch (err) {
                onToast(err instanceof Error ? err.message : 'تعذر صرف العمولة', 'err');
              }
            }}
            className="space-y-3 text-xs"
          >
            <div className="rounded-lg bg-emerald-50 p-3 font-bold text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
              قيمة العمولة المستحقة للصرف: <span className="font-mono text-sm">{formatMoney(payCommModal.amountMinor)}</span>
            </div>
            <Select
              label="هيتصرف من أي خزينة / بنك؟ *"
              value={payCommTreasuryId}
              onChange={(e) => setPayCommTreasuryId(e.target.value)}
              required
            >
              <option value="">— اختر الخزينة / البنك الدافع —</option>
              {treasuries.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} {t.current_balance_minor !== undefined ? `— الرصيد: ${formatMoney(Number(t.current_balance_minor))}` : ''}
                </option>
              ))}
            </Select>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setPayCommModal(null)}>إلغاء</Button>
              <Button type="submit" variant="emerald">تأكيد الصرف من الخزينة</Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
