import React, { useEffect, useState } from 'react';
import { formatMoney } from '@print-master/shared';
import { ArrowDownToLine, BarChart3, Eye, Plus, Printer, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useCustomization } from '../lib/customization.tsx';
import { useUndoDelete } from '../lib/undoDelete.tsx';
import { DocumentInspectorModal } from '../components/DocumentInspectorModal.tsx';
import { EnterpriseTable } from '../components/EnterpriseTable.tsx';
import { PartyStatementModal } from '../components/PartyStatementModal.tsx';
import { ReportRunnerModal, type ReportRef } from '../components/ReportRunnerModal.tsx';
import { Button, Card, Input, Modal, Select, StatusBadge, Tabs } from '../components/ui.tsx';

export function CollectionsPage({
  onToast,
}: {
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}) {
  const { openDocPrint, consumePendingAction } = useCustomization();
  const { requestDelete } = useUndoDelete();
  const [inspectDoc, setInspectDoc] = useState<{ docType: string; docId: number; docNo: string; status?: string; partyKind?: 'customer' | 'supplier'; partyId?: number } | null>(null);
  const [partyStmt, setPartyStmt] = useState<{ kind: 'customer' | 'supplier'; id: number; name?: string } | null>(null);
  const [activeReport, setActiveReport] = useState<ReportRef | null>(null);
  const [cancelRvModal, setCancelRvModal] = useState<{ id: number; docNo: string; preview?: Record<string, unknown> } | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelPwd, setCancelPwd] = useState('');

  const [tab, setTab] = useState<'receipts' | 'handovers' | 'report'>('receipts');
  const [receipts, setReceipts] = useState<Array<Record<string, unknown>>>([]);
  const [handovers, setHandovers] = useState<Array<Record<string, unknown>>>([]);
  const [custodyReport, setCustodyReport] = useState<Array<Record<string, unknown>>>([]);

  const [customers, setCustomers] = useState<Array<{ id: number; name: string; code: string; sales_rep_id: number | null }>>([]);
  const [reps, setReps] = useState<Array<{ id: number; name: string }>>([]);
  const [invoices, setInvoices] = useState<Array<{ id: number; doc_no: string; customer_id: number; remaining_minor: number }>>([]);
  const [treasuries, setTreasuries] = useState<Array<{ id: number; name: string }>>([]);

  // New Receipt Modal
  const [showRv, setShowRv] = useState(false);
  const [custId, setCustId] = useState('');
  const [repId, setRepId] = useState('');
  const [invId, setInvId] = useState('');
  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'BANK_TRANSFER' | 'CHEQUE' | 'ELECTRONIC'>('CASH');
  const [targetType, setTargetType] = useState<'REP_CUSTODY' | 'TREASURY_DIRECT'>('REP_CUSTODY');
  const [treasuryId, setTreasuryId] = useState('');
  const [description, setDescription] = useState('');

  // Custody Handover Modal
  const [showHov, setShowHov] = useState(false);
  const [hovRepId, setHovRepId] = useState('');
  const [hovTreasuryId, setHovTreasuryId] = useState('');
  const [selectedRvIds, setSelectedRvIds] = useState<number[]>([]);
  const [amountVerified, setAmountVerified] = useState('');
  const [hovNotes, setHovNotes] = useState('');

  const loadAll = async () => {
    const [rvs, hovs, repRpt, custs, rps, invs, trs] = await Promise.all([
      apiRequest<Array<Record<string, unknown>>>('/api/receipt-vouchers'),
      apiRequest<Array<Record<string, unknown>>>('/api/custody-handovers'),
      apiRequest<Array<Record<string, unknown>>>('/api/custody-report'),
      apiRequest<typeof customers>('/api/customers'),
      apiRequest<typeof reps>('/api/sales-reps'),
      apiRequest<typeof invoices>('/api/sales-invoices?status=POSTED'),
      apiRequest<typeof treasuries>('/api/treasuries'),
    ]);
    setReceipts(rvs);
    setHandovers(hovs);
    setCustodyReport(repRpt);
    setCustomers(custs);
    setReps(rps);
    setInvoices(invs.filter((i) => i.remaining_minor > 0));
    setTreasuries(trs);
    if (trs[0] && !treasuryId) setTreasuryId(String(trs[0].id));
    if (trs[0] && !hovTreasuryId) setHovTreasuryId(String(trs[0].id));
  };

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    if (consumePendingAction('new_receipt')) setShowRv(true);
  });

  const heldReceiptsForRep = receipts.filter(
    (r) => String(r.sales_rep_id) === hovRepId && r.custody_status === 'HELD_BY_REP' && r.status === 'POSTED'
  );

  const claimedSumMinor = heldReceiptsForRep
    .filter((r) => selectedRvIds.includes(Number(r.id)))
    .reduce((s, r) => s + Number(r.amount_minor), 0);

  const handleCreateReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{ queuedOffline?: boolean; message?: string; docNo?: string; id?: number }>('/api/receipt-vouchers', {
        method: 'POST',
        queueIfOffline: true,
        offlineLabel: 'سند قبض وتحصيل عميل',
        body: {
          customerId: Number(custId),
          salesRepId: repId ? Number(repId) : null,
          salesInvoiceId: invId ? Number(invId) : null,
          amount: Number(amount),
          paymentMethod,
          allocationType: invId ? 'PARTIAL' : 'ON_ACCOUNT',
          targetType,
          treasuryId: targetType === 'TREASURY_DIRECT' ? Number(treasuryId) : null,
          description,
        },
      });
      onToast(
        res.queuedOffline
          ? res.message!
          : `تم تسجيل سند القبض ${res.docNo} (${targetType === 'REP_CUSTODY' ? 'في عهدة المندوب - لم تتأثر الخزنة بعد' : 'مورد للخزينة مباشرة'})`
      );
      setShowRv(false);
      setAmount('');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'فشل تسجيل سند القبض', 'err');
    }
  };

  const handleHandover = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{ docNo: string; status: string }>('/api/custody-handovers', {
        method: 'POST',
        body: {
          salesRepId: Number(hovRepId),
          treasuryId: Number(hovTreasuryId),
          receiptVoucherIds: selectedRvIds,
          amountVerified: amountVerified ? Number(amountVerified) : claimedSumMinor / 10000,
          notes: hovNotes,
        },
      });
      onToast(`تم اعتماد سند تسليم العهدة للخزنة ${res.docNo} بنجاح`);
      setShowHov(false);
      setSelectedRvIds([]);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر اعتماد تسليم العهدة', 'err');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          active={tab}
          onChange={(id) => setTab(id as typeof tab)}
          tabs={[
            { id: 'receipts', label: 'سندات القبض والتحصيل', count: receipts.length },
            { id: 'handovers', label: 'سندات تسليم العهدة للخزينة', count: handovers.length },
            { id: 'report', label: 'كشف عهد المناديب والفروقات', count: custodyReport.length },
          ]}
        />
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => setShowHov(true)}>
            <ArrowDownToLine className="h-4 w-4" />
            توريد عهدة للخزنة
          </Button>
          <Button size="sm" onClick={() => setShowRv(true)}>
            <Plus className="h-4 w-4" />
            سند قبض / تحصيل جديد
          </Button>
        </div>
      </div>

      {tab === 'receipts' && (
        <Card title="سندات القبض — عزل صارم بين عهدة المندوب ورصيد الخزينة الفعلي">
          <EnterpriseTable
            screenCode="receipt_vouchers"
            title="سندات القبض"
            rows={receipts}
            columns={[
              {
                key: 'doc_no',
                label: 'رقم السند',
                render: (r) => (
                  <button
                    onClick={() =>
                      setInspectDoc({
                        docType: 'RECEIPT_VOUCHER',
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
              { key: 'receipt_date', label: 'التاريخ' },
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
              { key: 'invoice_doc_no', label: 'الفاتورة' },
              { key: 'amount_minor', label: 'المبلغ', render: (r) => formatMoney(Number(r.amount_minor)) },
              { key: 'payment_method', label: 'الوسيلة' },
              { key: 'custody_status', label: 'مسار العهدة', render: (r) => <StatusBadge status={String(r.custody_status)} /> },
              { key: 'treasury_name', label: 'الخزينة المورد لها' },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
              {
                key: 'actions',
                label: 'إجراءات السند',
                render: (r) => (
                  <div className="flex flex-wrap gap-1">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        setInspectDoc({
                          docType: 'RECEIPT_VOUCHER',
                          docId: Number(r.id),
                          docNo: String(r.doc_no),
                          status: String(r.status),
                          partyKind: 'customer',
                          partyId: Number(r.customer_id),
                        })
                      }
                      title="عرض السند"
                    >
                      <Eye className="h-3.5 w-3.5" /> عرض
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => openDocPrint('RECEIPT_VOUCHER', Number(r.id))}>
                      <Printer className="h-3.5 w-3.5" /> طباعة
                    </Button>
                    {r.status === 'POSTED' && (
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() =>
                          requestDelete({
                            label: `سند القبض ${String(r.doc_no)}`,
                            note: 'سيتم عكس أثر سند القبض وتعديل رصيد العميل والخزينة تلقائيًا بعد انتهاء مهلة التراجع (15 ثانية).',
                            requirePassword: true,
                            onCommit: async (pwd) => {
                              await apiRequest('/api/documents/execute-cancellation', {
                                method: 'POST',
                                body: {
                                  docType: 'RECEIPT_VOUCHER',
                                  docId: Number(r.id),
                                  reason: 'حذف سند القبض بواسطة المستخدم',
                                  confirmStep1: true,
                                  confirmStep2: true,
                                  managerPassword: pwd || undefined,
                                },
                              });
                              await loadAll();
                            },
                            onDone: (ok, msg) => onToast(msg, ok ? 'ok' : 'err'),
                          })
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" /> حذف
                      </Button>
                    )}
                  </div>
                ),
              },
            ]}
          />
        </Card>
      )}

      {tab === 'handovers' && (
        <Card title="سندات تسليم عهد المناديب للخزينة">
          <EnterpriseTable
            screenCode="custody_handovers"
            title="تسليمات العهدة"
            rows={handovers}
            columns={[
              { key: 'doc_no', label: 'رقم سند التسليم' },
              { key: 'handover_date', label: 'تاريخ التوريد' },
              { key: 'sales_rep_name', label: 'المندوب' },
              { key: 'treasury_name', label: 'الخزينة المستلمة' },
              { key: 'amount_claimed_minor', label: 'المبلغ المحصل', render: (r) => formatMoney(Number(r.amount_claimed_minor)) },
              { key: 'amount_verified_minor', label: 'المبلغ المستلم فعليًا', render: (r) => formatMoney(Number(r.amount_verified_minor)) },
              { key: 'variance_minor', label: 'الفرق', render: (r) => formatMoney(Number(r.variance_minor)) },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
              {
                key: 'actions',
                label: 'عرض وطباعة',
                render: (r) => (
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setInspectDoc({ docType: 'CUSTODY_HANDOVER', docId: Number(r.id), docNo: String(r.doc_no), status: String(r.status) })}
                    >
                      <Eye className="h-3.5 w-3.5" /> عرض
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => openDocPrint('CUSTODY_HANDOVER', Number(r.id))}>
                      <Printer className="h-3.5 w-3.5" /> طباعة
                    </Button>
                  </div>
                ),
              },
            ]}
          />
        </Card>
      )}

      {tab === 'report' && (
        <Card title="تقرير عهد المناديب والمبالغ غير الموردة والفروقات">
          <EnterpriseTable
            screenCode="custody_report"
            title="تقرير عهد المناديب"
            rows={custodyReport}
            columns={[
              { key: 'code', label: 'الكود' },
              {
                key: 'name',
                label: 'اسم المندوب',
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
              { key: 'total_collected_minor', label: 'إجمالي المحصل', render: (r) => formatMoney(Number(r.total_collected_minor)) },
              { key: 'deposited_minor', label: 'المورد والمعتمد بالخزينة', render: (r) => formatMoney(Number(r.deposited_minor)) },
              { key: 'unhanded_minor', label: 'المبلغ المتبقي بعهدة المندوب', render: (r) => <span className="font-bold text-amber-600">{formatMoney(Number(r.unhanded_minor))}</span> },
              { key: 'variance_minor', label: 'فروقات التوريد', render: (r) => formatMoney(Number(r.variance_minor)) },
              {
                key: 'actions',
                label: 'كشف العهدة والتوريد',
                render: (r) => (
                  <div className="flex flex-wrap gap-1">
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() =>
                        setActiveReport({
                          code: 'rep_full',
                          title: `كشف العهدة والتحصيلات التفصيلي: ${String(r.name)}`,
                          params: { repId: Number(r.id) },
                        })
                      }
                    >
                      <BarChart3 className="h-3.5 w-3.5" /> عرض كشف العهدة التفصيلي
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setHovRepId(String(r.id));
                        setSelectedRvIds([]);
                        setShowHov(true);
                      }}
                    >
                      <ArrowDownToLine className="h-3.5 w-3.5" /> توريد عهدة
                    </Button>
                  </div>
                ),
              },
            ]}
          />
        </Card>
      )}

      <Modal open={showRv} onClose={() => setShowRv(false)} title="تسجيل سند قبض / تحصيل عميل" size="lg">
        <form onSubmit={handleCreateReceipt} className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <Select
              label="العميل"
              value={custId}
              onChange={(e) => {
                setCustId(e.target.value);
                const c = customers.find((x) => String(x.id) === e.target.value);
                if (c?.sales_rep_id) setRepId(String(c.sales_rep_id));
              }}
              required
            >
              <option value="">اختر العميل...</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.code} - {c.name}</option>)}
            </Select>
            <Select label="المندوب المحصّل" value={repId} onChange={(e) => setRepId(e.target.value)}>
              <option value="">تحصيل مباشر بدون مندوب</option>
              {reps.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
            <Select label="تخصيص لفاتورة (اختياري)" value={invId} onChange={(e) => setInvId(e.target.value)}>
              <option value="">دفعة على الحساب العام</option>
              {invoices
                .filter((i) => !custId || String(i.customer_id) === custId)
                .map((i) => (
                  <option key={i.id} value={i.id}>{i.doc_no} (متبقي: {formatMoney(i.remaining_minor)})</option>
                ))}
            </Select>
            <Input label="المبلغ المحصل" type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required />
            <Select label="وسيلة الدفع" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as typeof paymentMethod)}>
              <option value="CASH">نقدي</option>
              <option value="BANK_TRANSFER">تحويل بنكي</option>
              <option value="CHEQUE">شيك</option>
              <option value="ELECTRONIC">دفع إلكتروني</option>
            </Select>
            <Select label="وجهة التحصيل" value={targetType} onChange={(e) => setTargetType(e.target.value as typeof targetType)}>
              <option value="REP_CUSTODY">في عهدة المندوب (لا يدخل الخزينة حتى التوريد)</option>
              <option value="TREASURY_DIRECT">توريد مباشر للخزينة أو البنك</option>
            </Select>
          </div>
          {targetType === 'TREASURY_DIRECT' && (
            <Select label="الخزينة / البنك المستلم" value={treasuryId} onChange={(e) => setTreasuryId(e.target.value)} required>
              {treasuries.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          )}
          <Input label="البيان / الملاحظات" value={description} onChange={(e) => setDescription(e.target.value)} />
          <div className="flex justify-end"><Button type="submit">حفظ وترحيل سند القبض</Button></div>
        </form>
      </Modal>

      <Modal open={showHov} onClose={() => setShowHov(false)} title="سند تسليم عهدة من المندوب للخزينة" size="lg">
        <form onSubmit={handleHandover} className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            <Select
              label="المندوب المورّد"
              value={hovRepId}
              onChange={(e) => {
                setHovRepId(e.target.value);
                setSelectedRvIds([]);
              }}
              required
            >
              <option value="">اختر المندوب...</option>
              {reps.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
            <Select label="الخزينة / البنك المستلم" value={hovTreasuryId} onChange={(e) => setHovTreasuryId(e.target.value)} required>
              {treasuries.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </div>

          <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <p className="mb-2 text-xs font-bold">اختر سندات القبض الموجودة في عهدة المندوب:</p>
            {heldReceiptsForRep.length === 0 ? (
              <p className="text-xs text-slate-400">لا توجد تحصيلات معلقة بعهدة هذا المندوب.</p>
            ) : (
              <div className="max-h-48 space-y-1.5 overflow-y-auto">
                {heldReceiptsForRep.map((rv) => (
                  <label key={String(rv.id)} className="flex cursor-pointer items-center justify-between rounded bg-slate-50 px-3 py-2 text-xs dark:bg-slate-800">
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={selectedRvIds.includes(Number(rv.id))}
                        onChange={(e) => {
                          const id = Number(rv.id);
                          setSelectedRvIds((p) => (e.target.checked ? [...p, id] : p.filter((x) => x !== id)));
                        }}
                      />
                      <span>{String(rv.doc_no)} — {String(rv.customer_name)} ({String(rv.receipt_date)})</span>
                    </span>
                    <span className="font-bold">{formatMoney(Number(rv.amount_minor))}</span>
                  </label>
                ))}
              </div>
            )}
            <div className="mt-2 text-left text-xs font-bold text-indigo-600">
              إجمالي السندات المختارة: {formatMoney(claimedSumMinor)}
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <Input
              label="المبلغ المستلم وعدّه فعليًا بالخزينة"
              type="number"
              step="0.01"
              value={amountVerified || (claimedSumMinor > 0 ? String(claimedSumMinor / 10000) : '')}
              onChange={(e) => setAmountVerified(e.target.value)}
            />
            <Input label="ملاحظات المطابقة" value={hovNotes} onChange={(e) => setHovNotes(e.target.value)} />
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={selectedRvIds.length === 0}>اعتماد التوريد وإدخال المبلغ بالخزينة</Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(cancelRvModal)}
        onClose={() => setCancelRvModal(null)}
        title={`إلغاء عكسي محكوم لسند القبض ${cancelRvModal?.docNo ?? ''}`}
        size="md"
      >
        {cancelRvModal && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await apiRequest('/api/documents/execute-cancellation', {
                  method: 'POST',
                  body: {
                    docType: 'RECEIPT_VOUCHER',
                    docId: cancelRvModal.id,
                    reason: cancelReason,
                    confirmStep1: true,
                    confirmStep2: true,
                    managerPassword: cancelPwd || undefined,
                  },
                });
                onToast('تم الإلغاء العكسي لسند القبض وعكس أثره المحاسبي بنجاح');
                setCancelRvModal(null);
                await loadAll();
              } catch (err) {
                onToast(err instanceof Error ? err.message : 'تعذر إلغاء السند', 'err');
              }
            }}
            className="space-y-3 text-xs"
          >
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
              {String(cancelRvModal.preview?.blockingMessage || 'سيتم عكس القيد المحاسبي لسند القبض وتعديل رصيد العميل أو الخزينة.')}
            </div>
            <Input label="سبب الإلغاء" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} required />
            <Input label="كلمة مرور المدير للتأكيد (إن وجدت)" type="password" value={cancelPwd} onChange={(e) => setCancelPwd(e.target.value)} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setCancelRvModal(null)}>تراجع</Button>
              <Button type="submit" variant="danger" disabled={Boolean(cancelRvModal.preview?.hasBlockingLinks)}>
                تأكيد الإلغاء العكسي
              </Button>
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
