import React, { useEffect, useState } from 'react';
import { formatMoney } from '@print-master/shared';
import {
  ArrowDownToLine,
  ArrowLeftRight,
  Calculator,
  CheckSquare,
  Edit3,
  Eye,
  FileText,
  Plus,
  Printer,
  RefreshCw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useCustomization } from '../lib/customization.tsx';
import { useUndoDelete } from '../lib/undoDelete.tsx';
import { DocumentInspectorModal } from '../components/DocumentInspectorModal.tsx';
import { EnterpriseTable } from '../components/EnterpriseTable.tsx';
import { ReportRunnerModal, type ReportRef } from '../components/ReportRunnerModal.tsx';
import { Button, Card, Input, Modal, Select, StatCard, StatusBadge, Tabs } from '../components/ui.tsx';

interface TreasuryStatementData {
  treasury: { id: number; code: string; name: string; treasury_type: string; current_balance_minor: number };
  openingBalanceMinor: number;
  closingBalanceMinor: number;
  totalInMinor: number;
  totalOutMinor: number;
  rows: Array<{
    journalEntryId: number;
    entryNo: string;
    postingDate: string;
    entryType: string;
    sourceDocType: string | null;
    sourceDocId: number | null;
    description: string;
    debitMinor: number;
    creditMinor: number;
    runningBalanceMinor: number;
  }>;
}

export function TreasuryPage({ onToast }: { onToast: (msg: string, type?: 'ok' | 'err') => void }) {
  const { openDocPrint, openReportPrint, consumePendingAction } = useCustomization();
  const { requestDelete } = useUndoDelete();

  const [tab, setTab] = useState<'treasuries' | 'payments' | 'cheques' | 'recon'>('treasuries');
  const [treasuries, setTreasuries] = useState<Array<Record<string, unknown>>>([]);
  const [payments, setPayments] = useState<Array<Record<string, unknown>>>([]);
  const [cheques, setCheques] = useState<Array<Record<string, unknown>>>([]);
  const [recons, setRecons] = useState<Array<Record<string, unknown>>>([]);
  const [suppliers, setSuppliers] = useState<Array<{ id: number; name: string }>>([]);
  const [accounts, setAccounts] = useState<Array<{ id: number; code: string; name_ar: string; is_postable: number; account_type: string }>>([]);

  // Create / Edit Treasury Modal
  const [showTrModal, setShowTrModal] = useState(false);
  const [editingTrId, setEditingTrId] = useState<number | null>(null);
  const [trForm, setTrForm] = useState({ name: '', treasuryType: 'CASH_SAFE', bankName: '', accountNumber: '', iban: '' });

  // Treasury Running Statement Modal
  const [trStmtModal, setTrStmtModal] = useState<TreasuryStatementData | null>(null);
  const [stmtFrom, setStmtFrom] = useState(`${new Date().getFullYear()}-01-01`);
  const [stmtTo, setStmtTo] = useState(new Date().toISOString().slice(0, 10));

  // Document Inspector Modal + Report Runner + Cash-In + Cancel Payment
  const [inspectDoc, setInspectDoc] = useState<{ docType: string; docId: number; docNo: string; status?: string } | null>(null);
  const [activeReport, setActiveReport] = useState<ReportRef | null>(null);
  const [showCashIn, setShowCashIn] = useState(false);
  const [cashInForm, setCashInForm] = useState({ treasuryId: '', creditAccountId: '', amount: '', description: '' });
  const [cancelPvModal, setCancelPvModal] = useState<{ id: number; docNo: string; preview?: Record<string, unknown> } | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelPwd, setCancelPwd] = useState('');

  const [showPv, setShowPv] = useState(false);
  const [pvForm, setPvForm] = useState({ payeeType: 'EXPENSE', payeeId: '', treasuryId: '', amount: '', expenseAccountId: '', description: '' });

  const [showTransfer, setShowTransfer] = useState(false);
  const [tfForm, setTfForm] = useState({ fromTreasuryId: '', toTreasuryId: '', amount: '', fee: '0', notes: '' });

  const [showCount, setShowCount] = useState(false);
  const [cntForm, setCntForm] = useState({ treasuryId: '', countedBalance: '', notes: '' });

  const [showRecon, setShowRecon] = useState(false);
  const [rcForm, setRcForm] = useState({ treasuryId: '', bankStatementBalance: '' });

  const loadAll = async () => {
    const [tr, pv, ch, rc, sups, accs] = await Promise.all([
      apiRequest<Array<Record<string, unknown>>>('/api/treasuries'),
      apiRequest<Array<Record<string, unknown>>>('/api/payment-vouchers'),
      apiRequest<Array<Record<string, unknown>>>('/api/cheques'),
      apiRequest<Array<Record<string, unknown>>>('/api/bank-reconciliations'),
      apiRequest<typeof suppliers>('/api/suppliers'),
      apiRequest<typeof accounts>('/api/accounts'),
    ]);
    setTreasuries(tr);
    setPayments(pv);
    setCheques(ch);
    setRecons(rc);
    setSuppliers(sups);
    setAccounts(accs);
    if (tr[0] && !cashInForm.treasuryId) setCashInForm((p) => ({ ...p, treasuryId: String(tr[0].id) }));
  };

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    if (consumePendingAction('new_payment')) {
      setTab('payments');
      setShowPv(true);
    }
  });

  const openTreasuryStatement = async (trId: number, from = stmtFrom, to = stmtTo) => {
    const res = await apiRequest<TreasuryStatementData>(
      `/api/treasuries/${trId}/statement?fromDate=${encodeURIComponent(from)}&toDate=${encodeURIComponent(to)}`
    );
    setTrStmtModal(res);
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {treasuries.map((t) => (
          <div key={String(t.id)} className="relative">
            <StatCard
              label={String(t.name)}
              value={formatMoney(Number(t.current_balance_minor))}
              hint={`${String(t.code)} | حساب: ${String(t.account_code)}`}
              tone={t.treasury_type === 'CASH_SAFE' ? 'emerald' : 'indigo'}
            />
            <button
              onClick={() => void openTreasuryStatement(Number(t.id))}
              className="no-print absolute left-2 top-2 flex items-center gap-1 rounded-md border border-slate-200 bg-white/90 px-2 py-0.5 text-[10px] font-bold text-indigo-600 shadow-sm hover:bg-indigo-50 dark:border-slate-700 dark:bg-slate-800 dark:text-indigo-300"
              title="عرض حركات الخزينة والرصيد التراكمي والطباعة"
            >
              <FileText className="h-3 w-3" /> الحركات
            </button>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          active={tab}
          onChange={(id) => setTab(id as typeof tab)}
          tabs={[
            { id: 'treasuries', label: 'الخزائن والبنوك', count: treasuries.length },
            { id: 'payments', label: 'سندات الصرف', count: payments.length },
            { id: 'cheques', label: 'الشيكات', count: cheques.length },
            { id: 'recon', label: 'التسويات البنكية', count: recons.length },
          ]}
        />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="emerald" onClick={() => setShowCashIn(true)}><ArrowDownToLine className="h-4 w-4" /> استلام / إيداع نقدية بخزينة</Button>
          <Button size="sm" variant="secondary" onClick={() => setShowCount(true)}><Calculator className="h-4 w-4" /> جرد خزنة</Button>
          <Button size="sm" variant="secondary" onClick={() => setShowTransfer(true)}><ArrowLeftRight className="h-4 w-4" /> تحويل بين الخزائن</Button>
          <Button size="sm" variant="secondary" onClick={() => setShowPv(true)}><Plus className="h-4 w-4" /> سند صرف نقدية</Button>
          <Button
            size="sm"
            onClick={() => {
              setEditingTrId(null);
              setTrForm({ name: '', treasuryType: 'CASH_SAFE', bankName: '', accountNumber: '', iban: '' });
              setShowTrModal(true);
            }}
          >
            <Plus className="h-4 w-4" /> خزينة / حساب بنكي
          </Button>
        </div>
      </div>

      {tab === 'treasuries' && (
        <Card title="الخزائن والحسابات البنكية (مع عرض حركات كل خزينة بالرصيد التراكمي والطباعة)">
          <EnterpriseTable
            screenCode="treasuries"
            title="الخزائن والبنوك"
            rows={treasuries}
            columns={[
              { key: 'code', label: 'الكود' },
              {
                key: 'name',
                label: 'الاسم',
                render: (r) => (
                  <button
                    onClick={() =>
                      setActiveReport({
                        code: 'treasury_statement',
                        title: `كشف تحركات الخزينة بالرصيد التراكمي: ${String(r.name)}`,
                        params: { treasuryId: Number(r.id) },
                      })
                    }
                    className="font-bold text-indigo-600 hover:underline dark:text-indigo-400 text-right"
                  >
                    {String(r.name)}
                  </button>
                ),
              },
              {
                key: 'treasury_type',
                label: 'النوع',
                render: (r) => {
                  const map: Record<string, string> = { CASH_SAFE: 'خزينة نقدية', BANK_ACCOUNT: 'حساب بنكي', E_WALLET: 'محفظة إلكترونية' };
                  return map[String(r.treasury_type)] ?? String(r.treasury_type);
                },
              },
              { key: 'account_code', label: 'الحساب المحاسبي' },
              { key: 'opening_balance_minor', label: 'الافتتاحي', render: (r) => formatMoney(Number(r.opening_balance_minor)) },
              { key: 'current_balance_minor', label: 'الرصيد الحالي', render: (r) => <strong>{formatMoney(Number(r.current_balance_minor))}</strong> },
              {
                key: 'actions',
                label: 'الحركات والتعديل',
                render: (r) => (
                  <div className="flex gap-1">
                    <Button size="sm" variant="emerald" onClick={() => void openTreasuryStatement(Number(r.id))}>
                      <FileText className="h-3.5 w-3.5" /> الحركات والرصيد
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setEditingTrId(Number(r.id));
                        setTrForm({
                          name: String(r.name),
                          treasuryType: String(r.treasury_type),
                          bankName: String(r.bank_name ?? ''),
                          accountNumber: String(r.account_number ?? ''),
                          iban: String(r.iban ?? ''),
                        });
                        setShowTrModal(true);
                      }}
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() =>
                        requestDelete({
                          label: `الخزينة ${String(r.name)}`,
                          note: 'سيتم حذف الخزينة أو أرشفتها تلقائيًا إذا كانت عليها حركات مالية.',
                          onCommit: async () => {
                            const res = await apiRequest<{ mode: string }>(`/api/treasuries/${r.id}`, { method: 'DELETE' });
                            onToast(res.mode === 'DELETED' ? 'تم حذف الخزينة' : 'تمت أرشفة الخزينة لوجود حركات مالية');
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

      {tab === 'payments' && (
        <Card title="سندات الصرف المعتمدة">
          <EnterpriseTable
            screenCode="payment_vouchers"
            title="سندات الصرف"
            rows={payments}
            columns={[
              { key: 'doc_no', label: 'رقم السند' },
              { key: 'payment_date', label: 'التاريخ' },
              {
                key: 'payee_type',
                label: 'الجهة',
                render: (r) => {
                  const map: Record<string, string> = { EXPENSE: 'مصروف تشغيلي', SUPPLIER: 'سداد مورد', REP_COMMISSION: 'عمولة مندوب', PARTNER: 'شريك', OTHER: 'أخرى' };
                  return map[String(r.payee_type)] ?? String(r.payee_type);
                },
              },
              { key: 'treasury_name', label: 'الخزينة / البنك' },
              { key: 'amount_minor', label: 'المبلغ', render: (r) => formatMoney(Number(r.amount_minor)) },
              { key: 'description', label: 'البيان' },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
              {
                key: 'actions',
                label: 'تفاصيل وطباعة',
                render: (r) => (
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setInspectDoc({ docType: 'PAYMENT_VOUCHER', docId: Number(r.id), docNo: String(r.doc_no), status: String(r.status) })}>
                      <Eye className="h-3.5 w-3.5" />
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => openDocPrint('PAYMENT_VOUCHER', Number(r.id))}>
                      <Printer className="h-3.5 w-3.5" /> طباعة سند
                    </Button>
                    {r.status === 'POSTED' && (
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() =>
                          requestDelete({
                            label: `سند الصرف ${String(r.doc_no)}`,
                            note: 'سيتم عكس أثر سند الصرف ورد المبلغ إلى رصيد الخزينة تلقائيًا بعد انتهاء مهلة التراجع (15 ثانية).',
                            requirePassword: true,
                            onCommit: async (pwd) => {
                              await apiRequest('/api/documents/execute-cancellation', {
                                method: 'POST',
                                body: {
                                  docType: 'PAYMENT_VOUCHER',
                                  docId: Number(r.id),
                                  reason: 'حذف سند الصرف بواسطة المستخدم',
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

      {tab === 'cheques' && (
        <Card title="حافظة الشيكات ومواعيد الاستحقاق">
          <EnterpriseTable
            screenCode="cheques"
            title="الشيكات"
            rows={cheques}
            columns={[
              { key: 'cheque_no', label: 'رقم الشيك' },
              { key: 'direction', label: 'الاتجاه' },
              { key: 'bank_name', label: 'البنك' },
              { key: 'due_date', label: 'تاريخ الاستحقاق' },
              { key: 'amount_minor', label: 'القيمة', render: (r) => formatMoney(Number(r.amount_minor)) },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
              {
                key: 'actions',
                label: 'تحصيل',
                render: (r) =>
                  r.status !== 'COLLECTED' && treasuries[0] ? (
                    <Button
                      size="sm"
                      variant="emerald"
                      onClick={async () => {
                        await apiRequest(`/api/cheques/${r.id}/collect`, {
                          method: 'POST',
                          body: { treasuryId: Number(treasuries[0].id) },
                        });
                        onToast('تم تحصيل الشيك وإيداعه بالبنك/الخزينة');
                        await loadAll();
                      }}
                    >
                      <CheckSquare className="h-3.5 w-3.5" /> تحصيل
                    </Button>
                  ) : null,
              },
            ]}
          />
        </Card>
      )}

      {tab === 'recon' && (
        <Card title="التسويات البنكية" actions={<Button size="sm" onClick={() => setShowRecon(true)}>+ تسوية بنكية</Button>}>
          <EnterpriseTable
            screenCode="bank_reconciliations"
            title="التسويات البنكية"
            rows={recons}
            columns={[
              { key: 'doc_no', label: 'المرجع' },
              { key: 'treasury_name', label: 'الحساب البنكي' },
              { key: 'statement_date', label: 'تاريخ الكشف' },
              { key: 'book_balance_minor', label: 'الرصيد الدفتري', render: (r) => formatMoney(Number(r.book_balance_minor)) },
              { key: 'bank_statement_balance_minor', label: 'رصيد كشف البنك', render: (r) => formatMoney(Number(r.bank_statement_balance_minor)) },
              { key: 'difference_minor', label: 'الفرق', render: (r) => formatMoney(Number(r.difference_minor)) },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
            ]}
          />
        </Card>
      )}

      {/* Treasury Running Statement Modal */}
      <Modal
        open={Boolean(trStmtModal)}
        onClose={() => setTrStmtModal(null)}
        title={`كشف حركات والرصيد التراكمي: ${trStmtModal?.treasury.name ?? ''}`}
        size="xl"
      >
        {trStmtModal && (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
              <div className="flex flex-wrap items-end gap-2">
                <Input label="من تاريخ" type="date" value={stmtFrom} onChange={(e) => setStmtFrom(e.target.value)} />
                <Input label="إلى تاريخ" type="date" value={stmtTo} onChange={(e) => setStmtTo(e.target.value)} />
                <Button size="sm" onClick={() => void openTreasuryStatement(trStmtModal.treasury.id, stmtFrom, stmtTo)}>
                  <RefreshCw className="h-3.5 w-3.5" /> تحديث
                </Button>
              </div>
              <Button
                size="sm"
                variant="emerald"
                onClick={() =>
                  openReportPrint({
                    title: `كشف حركات الخزينة / البنك: ${trStmtModal.treasury.name} (${trStmtModal.treasury.code})`,
                    period: `${stmtFrom} إلى ${stmtTo}`,
                    columns: [
                      { label: 'التاريخ' },
                      { label: 'رقم القيد' },
                      { label: 'البيان' },
                      { label: 'وارد (مدين +)' },
                      { label: 'صادر (دائن -)' },
                      { label: 'الرصيد التراكمي' },
                    ],
                    rows: trStmtModal.rows.map((r) => [
                      r.postingDate,
                      r.entryNo,
                      r.description,
                      r.debitMinor > 0 ? formatMoney(r.debitMinor) : '—',
                      r.creditMinor > 0 ? formatMoney(r.creditMinor) : '—',
                      formatMoney(r.runningBalanceMinor),
                    ]),
                    summary: [
                      { label: 'رصيد أول المدة', value: formatMoney(trStmtModal.openingBalanceMinor) },
                      { label: 'إجمالي الوارد', value: formatMoney(trStmtModal.totalInMinor) },
                      { label: 'إجمالي الصادر', value: formatMoney(trStmtModal.totalOutMinor) },
                      { label: 'الرصيد الختامي', value: formatMoney(trStmtModal.closingBalanceMinor) },
                    ],
                  })
                }
              >
                <Printer className="h-4 w-4" /> طباعة كشف حركات الخزينة الرسمي
              </Button>
            </div>

            <div className="grid gap-3 sm:grid-cols-4">
              <div className="rounded-lg bg-slate-100 p-3 dark:bg-slate-800"><span>رصيد أول الفترة:</span><strong className="block font-mono text-sm">{formatMoney(trStmtModal.openingBalanceMinor)}</strong></div>
              <div className="rounded-lg bg-emerald-50 p-3 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"><span>إجمالي الوارد (+):</span><strong className="block font-mono text-sm">{formatMoney(trStmtModal.totalInMinor)}</strong></div>
              <div className="rounded-lg bg-rose-50 p-3 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300"><span>إجمالي الصادر (-):</span><strong className="block font-mono text-sm">{formatMoney(trStmtModal.totalOutMinor)}</strong></div>
              <div className="rounded-lg bg-indigo-50 p-3 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300"><span>الرصيد التراكمي الحالي:</span><strong className="block font-mono text-sm">{formatMoney(trStmtModal.closingBalanceMinor)}</strong></div>
            </div>

            <EnterpriseTable
              screenCode="treasury_statement"
              title={`حركات ${trStmtModal.treasury.name}`}
              rows={trStmtModal.rows}
              columns={[
                { key: 'postingDate', label: 'التاريخ' },
                { key: 'entryNo', label: 'رقم القيد' },
                { key: 'description', label: 'البيان' },
                { key: 'debitMinor', label: 'وارد (+)', render: (r) => r.debitMinor > 0 ? <span className="font-bold text-emerald-600">{formatMoney(Number(r.debitMinor))}</span> : '—' },
                { key: 'creditMinor', label: 'صادر (-)', render: (r) => r.creditMinor > 0 ? <span className="font-bold text-rose-600">{formatMoney(Number(r.creditMinor))}</span> : '—' },
                { key: 'runningBalanceMinor', label: 'الرصيد التراكمي', render: (r) => <strong className="font-mono text-indigo-700 dark:text-indigo-300">{formatMoney(Number(r.runningBalanceMinor))}</strong> },
              ]}
            />
          </div>
        )}
      </Modal>

      <DocumentInspectorModal target={inspectDoc} onClose={() => setInspectDoc(null)} />

      {/* Treasury Create / Edit Modal */}
      <Modal open={showTrModal} onClose={() => setShowTrModal(false)} title={editingTrId ? 'تعديل خزينة / حساب بنكي' : 'إضافة خزينة أو حساب بنكي (بربط شجرة الحسابات)'} size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (editingTrId) {
              await apiRequest(`/api/treasuries/${editingTrId}`, {
                method: 'PUT',
                body: {
                  name: trForm.name,
                  bankName: trForm.bankName || null,
                  accountNumber: trForm.accountNumber || null,
                  iban: trForm.iban || null,
                },
              });
              onToast('تم تحديث بيانات الخزينة/البنك');
            } else {
              await apiRequest('/api/treasuries', { method: 'POST', body: trForm });
              onToast('تم إضافة الخزينة/البنك وإنشاء حساب فرعي مرتبط بها في شجرة الحسابات');
            }
            setShowTrModal(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          <Input label="الاسم" value={trForm.name} onChange={(e) => setTrForm({ ...trForm, name: e.target.value })} required />
          {!editingTrId && (
            <Select label="النوع" value={trForm.treasuryType} onChange={(e) => setTrForm({ ...trForm, treasuryType: e.target.value })}>
              <option value="CASH_SAFE">خزينة نقدية (تُربط تحت 1101)</option>
              <option value="BANK_ACCOUNT">حساب بنكي (يُربط تحت 1102)</option>
              <option value="E_WALLET">محفظة إلكترونية (تُربط تحت 1102)</option>
            </Select>
          )}
          <Input label="اسم البنك (إن وجد)" value={trForm.bankName} onChange={(e) => setTrForm({ ...trForm, bankName: e.target.value })} />
          <Input label="رقم الحساب" value={trForm.accountNumber} onChange={(e) => setTrForm({ ...trForm, accountNumber: e.target.value })} />
          <Input label="IBAN" value={trForm.iban} onChange={(e) => setTrForm({ ...trForm, iban: e.target.value })} />
          <div className="flex justify-end"><Button type="submit">{editingTrId ? 'حفظ التعديلات' : 'حفظ'}</Button></div>
        </form>
      </Modal>

      <Modal open={showPv} onClose={() => setShowPv(false)} title="إصدار سند صرف" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            await apiRequest('/api/payment-vouchers', {
              method: 'POST',
              body: {
                payeeType: pvForm.payeeType,
                payeeId: pvForm.payeeId ? Number(pvForm.payeeId) : null,
                treasuryId: Number(pvForm.treasuryId),
                amount: Number(pvForm.amount),
                expenseAccountId: pvForm.expenseAccountId ? Number(pvForm.expenseAccountId) : null,
                description: pvForm.description,
              },
            });
            onToast('تم تسجيل وترحيل سند الصرف');
            setShowPv(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          <Select label="جهة الصرف" value={pvForm.payeeType} onChange={(e) => setPvForm({ ...pvForm, payeeType: e.target.value })}>
            <option value="EXPENSE">مصروف تشغيلي / عمومي</option>
            <option value="SUPPLIER">سداد مورد</option>
            <option value="OTHER">أخرى</option>
          </Select>
          {pvForm.payeeType === 'SUPPLIER' && (
            <Select label="المورد" value={pvForm.payeeId} onChange={(e) => setPvForm({ ...pvForm, payeeId: e.target.value })} required>
              <option value="">اختر المورد...</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          )}
          {pvForm.payeeType === 'EXPENSE' && (
            <Select label="حساب المصروف" value={pvForm.expenseAccountId} onChange={(e) => setPvForm({ ...pvForm, expenseAccountId: e.target.value })}>
              <option value="">مصروفات عمومية وإدارية افتراضية</option>
              {accounts.filter((a) => a.is_postable === 1 && (a.account_type === 'EXPENSE' || a.account_type === 'PRODUCTION_COST')).map((a) => (
                <option key={a.id} value={a.id}>{a.code} - {a.name_ar}</option>
              ))}
            </Select>
          )}
          <Select
            label="هيتصرف من أي خزينة / بنك؟ *"
            value={pvForm.treasuryId}
            onChange={(e) => setPvForm({ ...pvForm, treasuryId: e.target.value })}
            required
          >
            <option value="">— اختر الخزينة / البنك الدافع للمصروف —</option>
            {treasuries.map((t) => (
              <option key={String(t.id)} value={String(t.id)}>
                {String(t.name)} ({String(t.account_code)}) — الرصيد: {formatMoney(Number(t.current_balance_minor))}
              </option>
            ))}
          </Select>
          <Input label="المبلغ" type="number" step="0.01" value={pvForm.amount} onChange={(e) => setPvForm({ ...pvForm, amount: e.target.value })} required />
          <Input label="البيان" value={pvForm.description} onChange={(e) => setPvForm({ ...pvForm, description: e.target.value })} required />
          <div className="flex justify-end"><Button type="submit">ترحيل سند الصرف</Button></div>
        </form>
      </Modal>

      <Modal open={showTransfer} onClose={() => setShowTransfer(false)} title="تحويل بين الخزائن والحسابات البنكية" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await apiRequest('/api/treasury-transfers', {
                method: 'POST',
                body: {
                  fromTreasuryId: Number(tfForm.fromTreasuryId),
                  toTreasuryId: Number(tfForm.toTreasuryId),
                  amount: Number(tfForm.amount),
                  fee: Number(tfForm.fee || 0),
                  notes: tfForm.notes,
                },
              });
              onToast('تم تنفيذ التحويل المالي وترحيل القيد');
              setShowTransfer(false);
              await loadAll();
            } catch (err) {
              onToast(err instanceof Error ? err.message : 'فشل التحويل', 'err');
            }
          }}
          className="space-y-3"
        >
          <Select label="من خزينة / بنك" value={tfForm.fromTreasuryId} onChange={(e) => setTfForm({ ...tfForm, fromTreasuryId: e.target.value })} required>
            <option value="">اختر...</option>
            {treasuries.map((t) => <option key={String(t.id)} value={String(t.id)}>{String(t.name)}</option>)}
          </Select>
          <Select label="إلى خزينة / بنك" value={tfForm.toTreasuryId} onChange={(e) => setTfForm({ ...tfForm, toTreasuryId: e.target.value })} required>
            <option value="">اختر...</option>
            {treasuries.map((t) => <option key={String(t.id)} value={String(t.id)}>{String(t.name)}</option>)}
          </Select>
          <Input label="المبلغ المحول" type="number" step="0.01" value={tfForm.amount} onChange={(e) => setTfForm({ ...tfForm, amount: e.target.value })} required />
          <Input label="مصاريف بنكية للتحويل" type="number" step="0.01" value={tfForm.fee} onChange={(e) => setTfForm({ ...tfForm, fee: e.target.value })} />
          <div className="flex justify-end"><Button type="submit">تنفيذ التحويل</Button></div>
        </form>
      </Modal>

      <Modal open={showCount} onClose={() => setShowCount(false)} title="جرد الخزينة والمطابقة" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            await apiRequest('/api/treasury-counts', {
              method: 'POST',
              body: { treasuryId: Number(cntForm.treasuryId), countedBalance: Number(cntForm.countedBalance), notes: cntForm.notes },
            });
            onToast('تم اعتماد جرد الخزينة وتسوية أي فروقات تلقائيًا');
            setShowCount(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          <Select label="الخزينة" value={cntForm.treasuryId} onChange={(e) => setCntForm({ ...cntForm, treasuryId: e.target.value })} required>
            <option value="">اختر الخزينة...</option>
            {treasuries.map((t) => <option key={String(t.id)} value={String(t.id)}>{String(t.name)} (الدفتري: {formatMoney(Number(t.current_balance_minor))})</option>)}
          </Select>
          <Input label="الرصيد المعدود فعليًا" type="number" step="0.01" value={cntForm.countedBalance} onChange={(e) => setCntForm({ ...cntForm, countedBalance: e.target.value })} required />
          <Input label="ملاحظات الجرد" value={cntForm.notes} onChange={(e) => setCntForm({ ...cntForm, notes: e.target.value })} />
          <div className="flex justify-end"><Button type="submit">اعتماد الجرد</Button></div>
        </form>
      </Modal>

      <Modal open={showRecon} onClose={() => setShowRecon(false)} title="تسوية حساب بنكي" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            await apiRequest('/api/bank-reconciliations', {
              method: 'POST',
              body: { treasuryId: Number(rcForm.treasuryId), bankStatementBalance: Number(rcForm.bankStatementBalance) },
            });
            onToast('تم حفظ التسوية البنكية');
            setShowRecon(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          <Select label="الحساب البنكي" value={rcForm.treasuryId} onChange={(e) => setRcForm({ ...rcForm, treasuryId: e.target.value })} required>
            <option value="">اختر الحساب...</option>
            {treasuries.filter((t) => t.treasury_type === 'BANK_ACCOUNT').map((t) => <option key={String(t.id)} value={String(t.id)}>{String(t.name)}</option>)}
          </Select>
          <Input label="الرصيد حسب كشف حساب البنك" type="number" step="0.01" value={rcForm.bankStatementBalance} onChange={(e) => setRcForm({ ...rcForm, bankStatementBalance: e.target.value })} required />
          <div className="flex justify-end"><Button type="submit">حفظ التسوية</Button></div>
        </form>
      </Modal>

      {/* Direct Cash-In / Deposit to Treasury Modal */}
      <Modal open={showCashIn} onClose={() => setShowCashIn(false)} title="استلام / إيداع نقدية مباشرة في خزينة أو بنك" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const res = await apiRequest<{ entryNo: string }>('/api/treasury-cash-in', {
                method: 'POST',
                body: {
                  treasuryId: Number(cashInForm.treasuryId),
                  creditAccountId: Number(cashInForm.creditAccountId),
                  amount: Number(cashInForm.amount),
                  description: cashInForm.description,
                },
              });
              onToast(`تم إيداع النقدية وتحديث رصيد الخزينة بنجاح (قيد: ${res.entryNo})`);
              setShowCashIn(false);
              setCashInForm((p) => ({ ...p, amount: '', description: '' }));
              await loadAll();
            } catch (err) {
              onToast(err instanceof Error ? err.message : 'تعذر تسجيل الإيداع', 'err');
            }
          }}
          className="space-y-3 text-xs"
        >
          <Select label="الخزينة / البنك المستلم" value={cashInForm.treasuryId} onChange={(e) => setCashInForm({ ...cashInForm, treasuryId: e.target.value })} required>
            {treasuries.map((t) => <option key={String(t.id)} value={String(t.id)}>{String(t.name)}</option>)}
          </Select>
          <Select label="مصدر النقدية (الحساب الدائن)" value={cashInForm.creditAccountId} onChange={(e) => setCashInForm({ ...cashInForm, creditAccountId: e.target.value })} required>
            <option value="">اختر الحساب المقابل (إيراد / جاري شريك / أخرى)...</option>
            {accounts.filter((a) => a.is_postable === 1).map((a) => (
              <option key={a.id} value={a.id}>{a.code} — {a.name_ar}</option>
            ))}
          </Select>
          <Input label="المبلغ المستلم" type="number" step="0.01" value={cashInForm.amount} onChange={(e) => setCashInForm({ ...cashInForm, amount: e.target.value })} required />
          <Input label="البيان / السبب" value={cashInForm.description} onChange={(e) => setCashInForm({ ...cashInForm, description: e.target.value })} required />
          <div className="flex justify-end"><Button type="submit" variant="emerald">ترحيل الإيداع للخزينة</Button></div>
        </form>
      </Modal>

      {/* Controlled Payment Voucher Cancellation Modal */}
      <Modal open={Boolean(cancelPvModal)} onClose={() => setCancelPvModal(null)} title={`إلغاء عكسي لسند الصرف ${cancelPvModal?.docNo ?? ''}`} size="md">
        {cancelPvModal && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await apiRequest('/api/documents/execute-cancellation', {
                  method: 'POST',
                  body: {
                    docType: 'PAYMENT_VOUCHER',
                    docId: cancelPvModal.id,
                    reason: cancelReason,
                    confirmStep1: true,
                    confirmStep2: true,
                    managerPassword: cancelPwd || undefined,
                  },
                });
                onToast('تم إلغاء سند الصرف عكسيًا ورد المبلغ للخزينة');
                setCancelPvModal(null);
                await loadAll();
              } catch (err) {
                onToast(err instanceof Error ? err.message : 'تعذر إلغاء السند', 'err');
              }
            }}
            className="space-y-3 text-xs"
          >
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
              {String(cancelPvModal.preview?.blockingMessage || 'سيتم عكس القيد المحاسبي لسند الصرف ورد قيمته إلى رصيد الخزينة.')}
            </div>
            <Input label="سبب الإلغاء" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} required />
            <Input label="كلمة مرور المدير (إن وجدت)" type="password" value={cancelPwd} onChange={(e) => setCancelPwd(e.target.value)} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setCancelPvModal(null)}>تراجع</Button>
              <Button type="submit" variant="danger">تأكيد الإلغاء العكسي</Button>
            </div>
          </form>
        )}
      </Modal>

      <ReportRunnerModal report={activeReport} onClose={() => setActiveReport(null)} />
    </div>
  );
}
