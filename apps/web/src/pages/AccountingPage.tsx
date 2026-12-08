import React, { useEffect, useState } from 'react';
import { formatMoney } from '@print-master/shared';
import {
  BookOpenCheck,
  Building2,
  ChevronDown,
  ChevronLeft,
  Edit3,
  Eye,
  FileText,
  FolderTree,
  Plus,
  Printer,
  RotateCcw,
  Trash2,
  Users,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useCustomization } from '../lib/customization.tsx';
import { useUndoDelete } from '../lib/undoDelete.tsx';
import { DocumentInspectorModal } from '../components/DocumentInspectorModal.tsx';
import { EnterpriseTable } from '../components/EnterpriseTable.tsx';
import { Badge, Button, Card, Input, Modal, Select, StatusBadge, Tabs } from '../components/ui.tsx';

interface CoaNode {
  id: number;
  code: string;
  name_ar: string;
  name_en: string;
  parent_id: number | null;
  level: number;
  account_type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'COGS' | 'PRODUCTION_COST' | 'EXPENSE';
  normal_balance: 'DEBIT' | 'CREDIT';
  is_postable: number;
  is_system: number;
  allow_manual_entry: number;
  parent_name_ar?: string | null;
  linked_treasury_name?: string | null;
  linked_warehouse_name?: string | null;
  debit_total_minor: number;
  credit_total_minor: number;
  net_balance_minor: number;
  children_count: number;
  [key: string]: unknown;
}

export function AccountingPage({ onToast }: { onToast: (msg: string, type?: 'ok' | 'err') => void }) {
  const { openDocPrint, openReportPrint } = useCustomization();
  const { requestDelete } = useUndoDelete();

  const [tab, setTab] = useState<'coa' | 'journals' | 'statements' | 'opening' | 'assets' | 'partners'>('coa');
  const [coaViewMode, setCoaViewMode] = useState<'tree' | 'table'>('tree');
  const [expandedNodes, setExpandedNodes] = useState<Set<number>>(new Set());

  const [accounts, setAccounts] = useState<CoaNode[]>([]);
  const [journals, setJournals] = useState<Array<Record<string, unknown>>>([]);
  const [trialBalance, setTrialBalance] = useState<{ rows: Array<Record<string, unknown>>; totalDebitMinor: number; totalCreditMinor: number; isBalanced: boolean } | null>(null);
  const [incomeStmt, setIncomeStmt] = useState<{ netRevenueMinor: number; totalCogsMinor: number; grossProfitMinor: number; totalExpensesMinor: number; netProfitMinor: number } | null>(null);
  const [balanceSheet, setBalanceSheet] = useState<{ totalAssetsMinor: number; totalLiabilitiesMinor: number; totalEquityMinor: number; isBalanced: boolean } | null>(null);
  const [assets, setAssets] = useState<Array<Record<string, unknown>>>([]);
  const [partners, setPartners] = useState<Array<Record<string, unknown>>>([]);
  const [fiscalYears, setFiscalYears] = useState<Array<{ id: number; name: string; periods: Array<{ id: number; name: string }> }>>([]);
  const [treasuries, setTreasuries] = useState<Array<{ id: number; name: string }>>([]);

  // Add Parent / Child Account Modal
  const [showAddAcc, setShowAddAcc] = useState(false);
  const [newAccForm, setNewAccForm] = useState({
    code: '',
    nameAr: '',
    nameEn: '',
    parentId: '',
    accountType: 'ASSET' as CoaNode['account_type'],
    normalBalance: 'DEBIT' as 'DEBIT' | 'CREDIT',
    isPostable: true,
    allowManualEntry: true,
  });

  // Edit Account Modal
  const [editAcc, setEditAcc] = useState<{ id: number; code: string; nameAr: string; allowManualEntry: boolean } | null>(null);

  // Account Statement Modal
  const [accStmt, setAccStmt] = useState<{
    account: { id: number; code: string; name_ar: string; normal_balance: string; is_postable: number };
    includedAccountCount: number;
    openingBalanceMinor: number;
    closingBalanceMinor: number;
    totalDebitMinor: number;
    totalCreditMinor: number;
    rows: Array<Record<string, unknown>>;
  } | null>(null);

  // Document Cycle Inspector Modal
  const [inspectDoc, setInspectDoc] = useState<{ docType: string; docId: number; docNo: string; status?: string } | null>(null);

  // Manual Journal Entry Modal
  const [showJe, setShowJe] = useState(false);
  const [jeDesc, setJeDesc] = useState('');
  const [jeDrAcc, setJeDrAcc] = useState('');
  const [jeCrAcc, setJeCrAcc] = useState('');
  const [jeAmt, setJeAmt] = useState('');

  // Opening Balance Wizard
  const [obCashId, setObCashId] = useState('');
  const [obCashAmt, setObCashAmt] = useState('0');
  const [obCapAccId, setObCapAccId] = useState('');
  const [obCapAmt, setObCapAmt] = useState('0');

  // New Asset Modal
  const [showAsset, setShowAsset] = useState(false);
  const [astForm, setAstForm] = useState({
    name: 'ماكينة طباعة ديجيتال',
    assetCategory: 'DIGITAL_PRESS',
    originalCost: '250000',
    salvageValue: '25000',
    usefulLifeMonths: '60',
    downPayment: '50000',
    financedPrincipal: '200000',
    totalInterest: '36000',
    bankFees: '1500',
    installmentCount: '12',
    downPaymentTreasuryId: '',
  });

  // Partner & Transaction Modals
  const [showPartner, setShowPartner] = useState(false);
  const [prtName, setPrtName] = useState('');
  const [prtPct, setPrtPct] = useState('50');
  const [showPrtTx, setShowPrtTx] = useState(false);
  const [prtTx, setPrtTx] = useState({ partnerId: '', txType: 'DRAWING', amount: '', treasuryId: '', notes: '' });

  const loadAll = async () => {
    const [acc, je, tb, pnl, bs, ast, prt, fys, trs] = await Promise.all([
      apiRequest<CoaNode[]>('/api/accounts'),
      apiRequest<Array<Record<string, unknown>>>('/api/journal-entries'),
      apiRequest<typeof trialBalance>('/api/accounting/trial-balance'),
      apiRequest<typeof incomeStmt>('/api/accounting/income-statement'),
      apiRequest<typeof balanceSheet>('/api/accounting/balance-sheet'),
      apiRequest<Array<Record<string, unknown>>>('/api/fixed-assets'),
      apiRequest<Array<Record<string, unknown>>>('/api/partners'),
      apiRequest<typeof fiscalYears>('/api/fiscal-years'),
      apiRequest<typeof treasuries>('/api/treasuries'),
    ]);
    setAccounts(acc);
    if (expandedNodes.size === 0) {
      setExpandedNodes(new Set(acc.filter((a) => a.level <= 2).map((a) => a.id)));
    }
    setJournals(je);
    setTrialBalance(tb);
    setIncomeStmt(pnl);
    setBalanceSheet(bs);
    setAssets(ast);
    setPartners(prt);
    setFiscalYears(fys);
    setTreasuries(trs);
    if (trs[0] && !obCashId) setObCashId(String(trs[0].id));
    if (trs[0] && !astForm.downPaymentTreasuryId) setAstForm((p) => ({ ...p, downPaymentTreasuryId: String(trs[0].id) }));
    if (trs[0] && !prtTx.treasuryId) setPrtTx((p) => ({ ...p, treasuryId: String(trs[0].id) }));
    const cap = acc.find((a) => a.system_role === 'PARTNER_CAPITAL');
    if (cap && !obCapAccId) setObCapAccId(String(cap.id));
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const openAddModalUnder = (parentNode?: CoaNode) => {
    if (parentNode) {
      setNewAccForm({
        code: '',
        nameAr: '',
        nameEn: '',
        parentId: String(parentNode.id),
        accountType: parentNode.account_type,
        normalBalance: parentNode.normal_balance,
        isPostable: true,
        allowManualEntry: true,
      });
    } else {
      setNewAccForm({
        code: '',
        nameAr: '',
        nameEn: '',
        parentId: '',
        accountType: 'ASSET',
        normalBalance: 'DEBIT',
        isPostable: false,
        allowManualEntry: true,
      });
    }
    setShowAddAcc(true);
  };

  const openAccountStatement = async (id: number) => {
    const st = await apiRequest<NonNullable<typeof accStmt>>(`/api/accounts/${id}/statement`);
    setAccStmt(st);
  };

  const renderTreeNodes = (parentId: number | null, depth = 0): React.ReactNode => {
    const children = accounts.filter((a) => (a.parent_id ?? null) === parentId);
    if (children.length === 0) return null;

    return children.map((node) => {
      const hasKids = accounts.some((a) => a.parent_id === node.id);
      const isExpanded = expandedNodes.has(node.id);
      const isParent = node.is_postable === 0 || hasKids;

      return (
        <div key={node.id} className="border-b border-slate-100 last:border-b-0 dark:border-slate-800/70">
          <div
            className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs transition hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
              isParent ? 'bg-slate-50/70 font-bold dark:bg-slate-800/30' : ''
            }`}
            style={{ paddingRight: `${depth * 22 + 12}px` }}
          >
            <div className="flex items-center gap-2 min-w-0">
              {hasKids ? (
                <button
                  onClick={() =>
                    setExpandedNodes((prev) => {
                      const next = new Set(prev);
                      if (next.has(node.id)) next.delete(node.id);
                      else next.add(node.id);
                      return next;
                    })
                  }
                  className="rounded p-0.5 text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-700"
                >
                  {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
                </button>
              ) : (
                <span className="inline-block w-5 text-center text-slate-300">•</span>
              )}

              <span className="font-mono text-[11px] font-bold text-indigo-600 dark:text-indigo-400">{node.code}</span>
              <span className="truncate text-slate-900 dark:text-white">{node.name_ar}</span>
              <Badge tone={isParent ? 'indigo' : 'emerald'}>{isParent ? 'أب تجميعي' : 'فرعي'}</Badge>
              {node.linked_treasury_name && <Badge tone="sky">خزينة: {node.linked_treasury_name}</Badge>}
              {node.linked_warehouse_name && <Badge tone="amber">مخزن: {node.linked_warehouse_name}</Badge>}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex gap-3 font-mono text-[11px]">
                <span className="text-slate-500">مدين: {formatMoney(node.debit_total_minor)}</span>
                <span className="text-slate-500">دائن: {formatMoney(node.credit_total_minor)}</span>
                <span className={`font-extrabold ${node.net_balance_minor >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                  الصافي: {formatMoney(node.net_balance_minor)}
                </span>
              </div>

              <div className="flex items-center gap-1">
                {!node.is_system || node.is_postable === 0 ? (
                  <Button size="sm" variant="ghost" onClick={() => openAddModalUnder(node)} title="إضافة حساب فرعي تحت هذا الحساب">
                    <Plus className="h-3.5 w-3.5 text-emerald-600" />
                  </Button>
                ) : null}
                <Button size="sm" variant="ghost" onClick={() => void openAccountStatement(node.id)} title="كشف حركة الحساب (تجميعي للأب / تفصيلي للفرعي)">
                  <FileText className="h-3.5 w-3.5 text-indigo-600" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setEditAcc({ id: node.id, code: node.code, nameAr: node.name_ar, allowManualEntry: Boolean(node.allow_manual_entry) })}
                  title="تعديل"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                </Button>
                {!node.is_system && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      requestDelete({
                        label: `الحساب ${node.name_ar} (${node.code})`,
                        note: 'سيتم حذف الحساب أو أرشفته تلقائيًا إذا كانت عليه حركات.',
                        onCommit: async () => {
                          const res = await apiRequest<{ mode: string }>(`/api/accounts/${node.id}`, { method: 'DELETE' });
                          onToast(res.mode === 'DELETED' ? 'تم حذف الحساب' : 'تمت أرشفة الحساب لوجود حركات');
                          await loadAll();
                        },
                        onDone: (ok, msg) => {
                          if (!ok) onToast(msg, 'err');
                        },
                      })
                    }
                    title="حذف الحساب"
                  >
                    <Trash2 className="h-3.5 w-3.5 text-rose-600" />
                  </Button>
                )}
              </div>
            </div>
          </div>

          {hasKids && isExpanded && renderTreeNodes(node.id, depth + 1)}
        </div>
      );
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          active={tab}
          onChange={(id) => setTab(id as typeof tab)}
          tabs={[
            { id: 'coa', label: 'شجرة الحسابات', count: accounts.length },
            { id: 'journals', label: 'القيود اليومية', count: journals.length },
            { id: 'statements', label: 'ميزان المراجعة والقوائم' },
            { id: 'opening', label: 'معالج الأرصدة الافتتاحية' },
            { id: 'assets', label: 'الأصول وماكينة الديجيتال والأقساط', count: assets.length },
            { id: 'partners', label: 'الشركاء وتوزيع الأرباح', count: partners.length },
          ]}
        />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => openAddModalUnder()}>
            <FolderTree className="h-4 w-4" /> + حساب أب / فرعي
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setShowAsset(true)}><Building2 className="h-4 w-4" /> أصل / ماكينة بأقساط</Button>
          <Button size="sm" onClick={() => setShowJe(true)}><Plus className="h-4 w-4" /> قيد يومية يدوي</Button>
        </div>
      </div>

      {tab === 'coa' && (
        <Card
          title="شجرة الحسابات الهرمية المترابطة (كل حركة تسمّع في الحساب الفرعي وتتجمع تلقائيًا في الأب)"
          subtitle="أضف حسابات رئيسية (أب) أو فرعية، وافتح كشف حساب أي حساب رئيسي أو فرعي بميزان تلقائي"
          actions={
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" variant={coaViewMode === 'tree' ? 'primary' : 'secondary'} onClick={() => setCoaViewMode('tree')}>
                <FolderTree className="h-3.5 w-3.5" /> العرض الشجري
              </Button>
              <Button size="sm" variant={coaViewMode === 'table' ? 'primary' : 'secondary'} onClick={() => setCoaViewMode('table')}>
                عرض جدول
              </Button>
              {coaViewMode === 'tree' && (
                <>
                  <Button size="sm" variant="secondary" onClick={() => setExpandedNodes(new Set(accounts.map((a) => a.id)))}>توسيع الكل</Button>
                  <Button size="sm" variant="secondary" onClick={() => setExpandedNodes(new Set())}>طي الكل</Button>
                </>
              )}
              <Button size="sm" variant="emerald" onClick={() => openAddModalUnder()}>
                <Plus className="h-3.5 w-3.5" /> إضافة حساب للشجرة
              </Button>
            </div>
          }
        >
          {coaViewMode === 'tree' ? (
            <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
              {renderTreeNodes(null, 0)}
            </div>
          ) : (
            <EnterpriseTable
              screenCode="chart_of_accounts"
              title="شجرة الحسابات"
              rows={accounts}
              columns={[
                { key: 'code', label: 'رقم الحساب' },
                { key: 'name_ar', label: 'اسم الحساب' },
                { key: 'parent_name_ar', label: 'الحساب الأب', render: (r) => String(r.parent_name_ar ?? 'جذر رئيسي') },
                { key: 'is_postable', label: 'النوع', render: (r) => <Badge tone={r.is_postable ? 'emerald' : 'indigo'}>{r.is_postable ? 'فرعي' : 'أب تجميعي'}</Badge> },
                { key: 'debit_total_minor', label: 'إجمالي مدين', render: (r) => formatMoney(Number(r.debit_total_minor)) },
                { key: 'credit_total_minor', label: 'إجمالي دائن', render: (r) => formatMoney(Number(r.credit_total_minor)) },
                { key: 'net_balance_minor', label: 'الرصيد الصافي', render: (r) => <strong>{formatMoney(Number(r.net_balance_minor))}</strong> },
                {
                  key: 'actions',
                  label: 'إجراءات',
                  render: (r) => (
                    <div className="flex gap-1">
                      <Button size="sm" variant="secondary" onClick={() => void openAccountStatement(Number(r.id))}>كشف</Button>
                      <Button size="sm" variant="ghost" onClick={() => openAddModalUnder(r)} title="إضافة فرعي تحته"><Plus className="h-3.5 w-3.5" /></Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setEditAcc({
                            id: Number(r.id),
                            code: String(r.code),
                            nameAr: String(r.name_ar),
                            allowManualEntry: Boolean(r.allow_manual_entry),
                          })
                        }
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ),
                },
              ]}
            />
          )}
        </Card>
      )}

      {tab === 'journals' && (
        <Card title="دفتر القيود اليومية (الطباعة + عرض التفاصيل والارتباطات + عكس المرحل)">
          <EnterpriseTable
            screenCode="journal_entries"
            title="القيود اليومية"
            rows={journals}
            columns={[
              { key: 'entry_no', label: 'رقم القيد' },
              { key: 'posting_date', label: 'التاريخ' },
              { key: 'entry_type', label: 'النوع' },
              { key: 'description', label: 'البيان' },
              { key: 'total_debit_minor', label: 'المدين', render: (r) => formatMoney(Number(r.total_debit_minor)) },
              { key: 'total_credit_minor', label: 'الدائن', render: (r) => formatMoney(Number(r.total_credit_minor)) },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
              {
                key: 'actions',
                label: 'تفاصيل وطباعة وعكس',
                render: (r) => (
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setInspectDoc({ docType: 'JOURNAL_ENTRY', docId: Number(r.id), docNo: String(r.entry_no), status: String(r.status) })} title="تفاصيل القيد">
                      <Eye className="h-3.5 w-3.5" />
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => openDocPrint('JOURNAL_ENTRY', Number(r.id))}>
                      <Printer className="h-3.5 w-3.5" /> طباعة
                    </Button>
                    {r.status === 'POSTED' && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={async () => {
                          if (!window.confirm('تحذير: عكس القيد ينشئ قيدًا عكسيًا متوازنًا مع الاحتفاظ بالقيد الأصلي في سجل التدقيق. متابعة؟')) return;
                          const reason = window.prompt('أدخل سبب عكس القيد المحاسبي:');
                          if (!reason) return;
                          await apiRequest(`/api/journal-entries/${r.id}/reverse`, { method: 'POST', body: { reason } });
                          onToast('تم إنشاء قيد عكسي متوازن');
                          await loadAll();
                        }}
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> عكس
                      </Button>
                    )}
                    {r.status === 'DRAFT' && (
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() =>
                          requestDelete({
                            label: `مسودة القيد ${String(r.entry_no ?? r.id)}`,
                            onCommit: async () => {
                              await apiRequest(`/api/journal-entries/${r.id}`, { method: 'DELETE' });
                              onToast('تم حذف مسودة القيد');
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
                    )}
                  </div>
                ),
              },
            ]}
          />
        </Card>
      )}

      {tab === 'statements' && trialBalance && incomeStmt && balanceSheet && (
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-3">
            <Card title="حالة ميزان المراجعة">
              <div className="space-y-2 text-xs">
                <div className="flex justify-between"><span>إجمالي المجاميع المدينة:</span><strong>{formatMoney(trialBalance.totalDebitMinor)}</strong></div>
                <div className="flex justify-between"><span>إجمالي المجاميع الدائنة:</span><strong>{formatMoney(trialBalance.totalCreditMinor)}</strong></div>
                <div className="pt-1">
                  <Badge tone={trialBalance.isBalanced ? 'emerald' : 'rose'}>
                    {trialBalance.isBalanced ? 'ميزان المراجعة متوازن 100%' : 'يوجد عدم توازن!'}
                  </Badge>
                </div>
              </div>
            </Card>
            <Card title="ملخص قائمة الدخل">
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between"><span>صافي الإيرادات:</span><strong>{formatMoney(incomeStmt.netRevenueMinor)}</strong></div>
                <div className="flex justify-between"><span>تكلفة المبيعات والإنتاج:</span><strong>{formatMoney(incomeStmt.totalCogsMinor)}</strong></div>
                <div className="flex justify-between"><span>مجمل الربح:</span><strong>{formatMoney(incomeStmt.grossProfitMinor)}</strong></div>
                <div className="flex justify-between"><span>المصروفات التشغيلية والتمويلية:</span><strong>{formatMoney(incomeStmt.totalExpensesMinor)}</strong></div>
                <div className="flex justify-between border-t pt-1.5 text-sm font-extrabold text-emerald-600 dark:border-slate-800">
                  <span>صافي الربح / الخسارة:</span>
                  <span>{formatMoney(incomeStmt.netProfitMinor)}</span>
                </div>
              </div>
            </Card>
            <Card title="ملخص الميزانية العمومية">
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between"><span>إجمالي الأصول:</span><strong>{formatMoney(balanceSheet.totalAssetsMinor)}</strong></div>
                <div className="flex justify-between"><span>إجمالي الخصوم والالتزامات:</span><strong>{formatMoney(balanceSheet.totalLiabilitiesMinor)}</strong></div>
                <div className="flex justify-between"><span>إجمالي حقوق الملكية:</span><strong>{formatMoney(balanceSheet.totalEquityMinor)}</strong></div>
                <div className="pt-1">
                  <Badge tone={balanceSheet.isBalanced ? 'emerald' : 'rose'}>
                    {balanceSheet.isBalanced ? 'الأصول = الخصوم + الملكية (متوازنة)' : 'غير متوازنة'}
                  </Badge>
                </div>
              </div>
            </Card>
          </div>

          <Card
            title="تفصيل ميزان المراجعة"
            actions={
              <Button
                size="sm"
                variant="emerald"
                onClick={() =>
                  openReportPrint({
                    title: 'ميزان المراجعة التفصيلي',
                    columns: [
                      { label: 'الكود' },
                      { label: 'الحساب' },
                      { label: 'مجموع مدين' },
                      { label: 'مجموع دائن' },
                      { label: 'رصيد مدين' },
                      { label: 'رصيد دائن' },
                    ],
                    rows: trialBalance.rows.map((r) => [
                      String(r.code),
                      String(r.nameAr),
                      formatMoney(Number(r.debitTotalMinor)),
                      formatMoney(Number(r.creditTotalMinor)),
                      formatMoney(Number(r.netDebitMinor)),
                      formatMoney(Number(r.netCreditMinor)),
                    ]),
                    summary: [
                      { label: 'مجموع مدين', value: formatMoney(trialBalance.totalDebitMinor) },
                      { label: 'مجموع دائن', value: formatMoney(trialBalance.totalCreditMinor) },
                      { label: 'حالة التوازن', value: trialBalance.isBalanced ? 'متوازن' : 'غير متوازن' },
                    ],
                  })
                }
              >
                <Printer className="h-4 w-4" /> طباعة ميزان المراجعة
              </Button>
            }
          >
            <EnterpriseTable
              screenCode="trial_balance"
              title="ميزان المراجعة"
              rows={trialBalance.rows}
              columns={[
                { key: 'code', label: 'الكود' },
                { key: 'nameAr', label: 'الحساب' },
                { key: 'debitTotalMinor', label: 'مجموع مدين', render: (r) => formatMoney(Number(r.debitTotalMinor)) },
                { key: 'creditTotalMinor', label: 'مجموع دائن', render: (r) => formatMoney(Number(r.creditTotalMinor)) },
                { key: 'netDebitMinor', label: 'رصيد مدين', render: (r) => formatMoney(Number(r.netDebitMinor)) },
                { key: 'netCreditMinor', label: 'رصيد دائن', render: (r) => formatMoney(Number(r.netCreditMinor)) },
              ]}
            />
          </Card>
        </div>
      )}

      {tab === 'opening' && (
        <Card title="معالج الأرصدة الافتتاحية المتوازن" subtitle="إدخال الأرصدة الافتتاحية للخزائن ورأس المال مع التحقق الصارم من التوازن قبل الترحيل">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const res = await apiRequest<{ docNo: string }>('/api/opening-balances', {
                  method: 'POST',
                  body: {
                    treasuries: Number(obCashAmt) > 0 ? [{ treasuryId: Number(obCashId), balance: Number(obCashAmt) }] : [],
                    accounts: Number(obCapAmt) > 0 ? [{ accountId: Number(obCapAccId), credit: Number(obCapAmt) }] : [],
                    autoOffsetEquity: false,
                  },
                });
                onToast(`تم ترحيل قيد الأرصدة الافتتاحية المتوازن (${res.docNo})`);
                await loadAll();
              } catch (err) {
                onToast(err instanceof Error ? err.message : 'القيد غير متوازن', 'err');
              }
            }}
            className="grid gap-4 md:grid-cols-2"
          >
            <Select label="الخزينة / البنك الافتتاحي" value={obCashId} onChange={(e) => setObCashId(e.target.value)}>
              {treasuries.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
            <Input label="الرصيد الافتتاحي المدين (ج.م)" type="number" step="0.01" value={obCashAmt} onChange={(e) => setObCashAmt(e.target.value)} />
            <Select label="حساب المقابل الدائن (رأس المال)" value={obCapAccId} onChange={(e) => setObCapAccId(e.target.value)}>
              {accounts.filter((a) => a.is_postable === 1).map((a) => <option key={a.id} value={a.id}>{a.code} - {a.name_ar}</option>)}
            </Select>
            <Input label="القيمة الدائنة المقابلة (ج.م)" type="number" step="0.01" value={obCapAmt} onChange={(e) => setObCapAmt(e.target.value)} />
            <div className="md:col-span-2 flex justify-end">
              <Button type="submit">فحص التوازن واعتماد قيد الافتتاح</Button>
            </div>
          </form>
        </Card>
      )}

      {tab === 'assets' && (
        <div className="space-y-4">
          {assets.map((ast) => {
            const insts = (ast.installments as Array<Record<string, unknown>>) ?? [];
            return (
              <Card
                key={String(ast.id)}
                title={`${String(ast.code)} — ${String(ast.name)}`}
                subtitle={`الأصل: ${formatMoney(Number(ast.original_cost_minor))} | مجمع الإهلاك: ${formatMoney(Number(ast.accumulated_depreciation_minor))} | القيمة الدفترية: ${formatMoney(Number(ast.net_book_value_minor))}`}
                actions={
                  fiscalYears[0]?.periods?.[0] && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={async () => {
                        try {
                          await apiRequest(`/api/fixed-assets/${ast.id}/depreciate`, {
                            method: 'POST',
                            body: { fiscalPeriodId: fiscalYears[0].periods[0].id },
                          });
                          onToast('تم احتساب وترحيل قسط الإهلاك الشهري');
                          await loadAll();
                        } catch (err) {
                          onToast(err instanceof Error ? err.message : 'تعذر الإهلاك', 'err');
                        }
                      }}
                    >
                      احتساب إهلاك الفترة
                    </Button>
                  )
                }
              >
                {insts.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-xs">
                      <thead className="bg-slate-100 dark:bg-slate-800">
                        <tr>
                          <th className="p-2">القسط #</th>
                          <th className="p-2">تاريخ الاستحقاق</th>
                          <th className="p-2">أصل القسط</th>
                          <th className="p-2">الفوائد</th>
                          <th className="p-2">مصاريف بنكية</th>
                          <th className="p-2">الإجمالي</th>
                          <th className="p-2">الحالة</th>
                          <th className="p-2">سداد</th>
                        </tr>
                      </thead>
                      <tbody>
                        {insts.map((ins) => (
                          <tr key={String(ins.id)} className="border-t dark:border-slate-800">
                            <td className="p-2 font-bold">{String(ins.installment_no)}</td>
                            <td className="p-2">{String(ins.due_date)}</td>
                            <td className="p-2">{formatMoney(Number(ins.principal_minor))}</td>
                            <td className="p-2">{formatMoney(Number(ins.interest_minor))}</td>
                            <td className="p-2">{formatMoney(Number(ins.bank_fee_minor))}</td>
                            <td className="p-2 font-bold">{formatMoney(Number(ins.total_installment_minor))}</td>
                            <td className="p-2"><StatusBadge status={String(ins.status)} /></td>
                            <td className="p-2">
                              {ins.status !== 'PAID' && treasuries[0] && (
                                <Button
                                  size="sm"
                                  variant="emerald"
                                  onClick={async () => {
                                    await apiRequest(`/api/fixed-assets/installments/${ins.id}/pay`, {
                                      method: 'POST',
                                      body: { treasuryId: treasuries[0].id },
                                    });
                                    onToast('تم سداد القسط وفصل أصل الدين عن الفوائد محاسبيًا');
                                    await loadAll();
                                  }}
                                >
                                  سداد القسط
                                </Button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {tab === 'partners' && (
        <div className="space-y-4">
          <Card
            title="الشركاء (فصل رأس المال عن المسحوبات والحساب الجاري والأرباح)"
            actions={
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" onClick={() => setShowPrtTx(true)}>مسحوبات / إيداع شريك</Button>
                <Button size="sm" variant="secondary" onClick={() => setShowPartner(true)}><Users className="h-4 w-4" /> شريك جديد</Button>
                {fiscalYears[0] && (
                  <Button
                    size="sm"
                    variant="emerald"
                    onClick={async () => {
                      try {
                        const res = await apiRequest<{ netClosedProfitMinor: number }>('/api/profit-distributions', {
                          method: 'POST',
                          body: { fiscalYearId: fiscalYears[0].id, distributeRatioPct: 100, approveAndPost: true },
                        });
                        onToast(`تم إقفال وتوزيع صافي الربح (${formatMoney(res.netClosedProfitMinor)}) على الشركاء`);
                        await loadAll();
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : 'تعذر توزيع الأرباح', 'err');
                      }
                    }}
                  >
                    <BookOpenCheck className="h-4 w-4" /> إقفال وتوزيع الأرباح المعتمدة
                  </Button>
                )}
              </div>
            }
          >
            <EnterpriseTable
              screenCode="partners"
              title="الشركاء"
              rows={partners}
              columns={[
                { key: 'code', label: 'الكود' },
                { key: 'name', label: 'اسم الشريك' },
                { key: 'ownership_pct_scaled', label: 'نسبة الملكية', render: (r) => `${(Number(r.ownership_pct_scaled) / 10000).toFixed(2)}%` },
                { key: 'capital_minor', label: 'رأس المال', render: (r) => formatMoney(Number(r.capital_minor)) },
                { key: 'drawings_minor', label: 'المسحوبات', render: (r) => formatMoney(Number(r.drawings_minor)) },
                { key: 'current_account_minor', label: 'الحساب الجاري', render: (r) => formatMoney(Number(r.current_account_minor)) },
                { key: 'profit_payable_minor', label: 'الأرباح المستحقة', render: (r) => <strong>{formatMoney(Number(r.profit_payable_minor))}</strong> },
              ]}
            />
          </Card>
        </div>
      )}

      {/* Add Parent or Child Account Modal */}
      <Modal open={showAddAcc} onClose={() => setShowAddAcc(false)} title="إضافة حساب أب أو فرعي في شجرة الحسابات" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const res = await apiRequest<{ code: string }>('/api/accounts', {
                method: 'POST',
                body: {
                  code: newAccForm.code.trim() || undefined,
                  nameAr: newAccForm.nameAr,
                  nameEn: newAccForm.nameEn || newAccForm.nameAr,
                  parentId: newAccForm.parentId ? Number(newAccForm.parentId) : null,
                  accountType: newAccForm.accountType,
                  normalBalance: newAccForm.normalBalance,
                  isPostable: newAccForm.isPostable,
                  allowManualEntry: newAccForm.allowManualEntry,
                },
              });
              onToast(`تم إنشاء الحساب (${res.code}) وربطه بشجرة الحسابات تلقائيًا`);
              setShowAddAcc(false);
              await loadAll();
            } catch (err) {
              onToast(err instanceof Error ? err.message : 'تعذر إنشاء الحساب', 'err');
            }
          }}
          className="space-y-3 text-xs"
        >
          <Select
            label="الحساب الأب (اختياري — اتركه فارغًا لحساب رئيسي بالمستوى 1)"
            value={newAccForm.parentId}
            onChange={(e) => {
              const p = accounts.find((a) => String(a.id) === e.target.value);
              setNewAccForm({
                ...newAccForm,
                parentId: e.target.value,
                accountType: p ? p.account_type : newAccForm.accountType,
                normalBalance: p ? p.normal_balance : newAccForm.normalBalance,
              });
            }}
          >
            <option value="">حساب جذر رئيسي (بدون أب)</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {'— '.repeat(Math.max(0, a.level - 1))}
                {a.code} - {a.name_ar} {a.is_postable === 0 ? '(أب)' : ''}
              </option>
            ))}
          </Select>

          <Select
            label="دور الحساب في الشجرة"
            value={newAccForm.isPostable ? 'LEAF' : 'PARENT'}
            onChange={(e) => setNewAccForm({ ...newAccForm, isPostable: e.target.value === 'LEAF' })}
          >
            <option value="LEAF">حساب فرعي تحليلي (يقبل القيود والترحيل المباشر)</option>
            <option value="PARENT">حساب أب تجميعي (يتفرع تحته حسابات فرعية ويجمع أرصدتها تلقائيًا)</option>
          </Select>

          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="كود الحساب (اختياري — يُولّد تلقائيًا)"
              value={newAccForm.code}
              onChange={(e) => setNewAccForm({ ...newAccForm, code: e.target.value })}
              placeholder="مثال: 6108"
            />
            <Input
              label="اسم الحساب بالعربية"
              value={newAccForm.nameAr}
              onChange={(e) => setNewAccForm({ ...newAccForm, nameAr: e.target.value })}
              required
            />
            <Select
              label="التصنيف المحاسبي"
              value={newAccForm.accountType}
              onChange={(e) => setNewAccForm({ ...newAccForm, accountType: e.target.value as CoaNode['account_type'] })}
            >
              <option value="ASSET">أصول (ASSET)</option>
              <option value="LIABILITY">خصوم والتزامات (LIABILITY)</option>
              <option value="EQUITY">حقوق ملكية (EQUITY)</option>
              <option value="REVENUE">إيرادات (REVENUE)</option>
              <option value="COGS">تكلفة مبيعات (COGS)</option>
              <option value="PRODUCTION_COST">تكاليف إنتاج (PRODUCTION_COST)</option>
              <option value="EXPENSE">مصروفات (EXPENSE)</option>
            </Select>
            <Select
              label="الطبيعة"
              value={newAccForm.normalBalance}
              onChange={(e) => setNewAccForm({ ...newAccForm, normalBalance: e.target.value as 'DEBIT' | 'CREDIT' })}
            >
              <option value="DEBIT">مدين (DEBIT)</option>
              <option value="CREDIT">دائن (CREDIT)</option>
            </Select>
          </div>
          {newAccForm.isPostable && (
            <label className="flex items-center gap-2 font-bold">
              <input
                type="checkbox"
                checked={newAccForm.allowManualEntry}
                onChange={(e) => setNewAccForm({ ...newAccForm, allowManualEntry: e.target.checked })}
              />
              السماح باستخدامه في القيود اليدوية المباشرة
            </label>
          )}
          <div className="flex justify-end"><Button type="submit">حفظ وربط بالشجرة</Button></div>
        </form>
      </Modal>

      {/* Account Statement Modal */}
      <Modal
        open={Boolean(accStmt)}
        onClose={() => setAccStmt(null)}
        title={`كشف حركة الحساب: ${accStmt?.account.code ?? ''} — ${accStmt?.account.name_ar ?? ''}`}
        size="xl"
      >
        {accStmt && (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
              <div className="flex flex-wrap gap-4 font-bold">
                <span>الحسابات المشمولة: <Badge tone="indigo">{accStmt.includedAccountCount}</Badge></span>
                <span>مجموع المدين: <strong className="font-mono text-emerald-600">{formatMoney(accStmt.totalDebitMinor)}</strong></span>
                <span>مجموع الدائن: <strong className="font-mono text-rose-600">{formatMoney(accStmt.totalCreditMinor)}</strong></span>
                <span>الرصيد الختامي: <strong className="font-mono text-indigo-600">{formatMoney(accStmt.closingBalanceMinor)}</strong></span>
              </div>
              <Button
                size="sm"
                variant="emerald"
                onClick={() =>
                  openReportPrint({
                    title: `كشف حساب أستاذ: ${accStmt.account.code} - ${accStmt.account.name_ar}`,
                    columns: [
                      { label: 'التاريخ' },
                      { label: 'رقم القيد' },
                      { label: 'الحساب الفرعي' },
                      { label: 'البيان' },
                      { label: 'مدين' },
                      { label: 'دائن' },
                      { label: 'الرصيد التراكمي' },
                    ],
                    rows: accStmt.rows.map((r) => [
                      String(r.postingDate),
                      String(r.entryNo),
                      `${String(r.accountCode)} - ${String(r.accountName)}`,
                      String(r.description),
                      formatMoney(Number(r.debitMinor)),
                      formatMoney(Number(r.creditMinor)),
                      formatMoney(Number(r.runningBalanceMinor)),
                    ]),
                    summary: [{ label: 'الرصيد الختامي', value: formatMoney(accStmt.closingBalanceMinor) }],
                  })
                }
              >
                <Printer className="h-3.5 w-3.5" /> طباعة كشف الحساب الرسمي
              </Button>
            </div>
            <EnterpriseTable
              screenCode="gl_account_statement"
              title={`كشف حركة ${accStmt.account.name_ar}`}
              rows={accStmt.rows}
              columns={[
                { key: 'postingDate', label: 'التاريخ' },
                { key: 'entryNo', label: 'رقم القيد' },
                { key: 'accountName', label: 'الحساب', render: (r) => `${String(r.accountCode)} - ${String(r.accountName)}` },
                { key: 'description', label: 'البيان' },
                { key: 'debitMinor', label: 'مدين', render: (r) => formatMoney(Number(r.debitMinor)) },
                { key: 'creditMinor', label: 'دائن', render: (r) => formatMoney(Number(r.creditMinor)) },
                { key: 'runningBalanceMinor', label: 'الرصيد التراكمي', render: (r) => <strong>{formatMoney(Number(r.runningBalanceMinor))}</strong> },
              ]}
            />
          </div>
        )}
      </Modal>

      {/* Document Inspector */}
      <DocumentInspectorModal target={inspectDoc} onClose={() => setInspectDoc(null)} />

      {/* Edit Account Modal */}
      <Modal open={Boolean(editAcc)} onClose={() => setEditAcc(null)} title={`تعديل الحساب ${editAcc?.code ?? ''}`} size="md">
        {editAcc && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await apiRequest(`/api/accounts/${editAcc.id}`, {
                method: 'PUT',
                body: { nameAr: editAcc.nameAr, allowManualEntry: editAcc.allowManualEntry },
              });
              onToast('تم تعديل بيانات الحساب');
              setEditAcc(null);
              await loadAll();
            }}
            className="space-y-3"
          >
            <Input label="اسم الحساب بالعربية" value={editAcc.nameAr} onChange={(e) => setEditAcc({ ...editAcc, nameAr: e.target.value })} required />
            <label className="flex items-center gap-2 text-xs font-bold">
              <input type="checkbox" checked={editAcc.allowManualEntry} onChange={(e) => setEditAcc({ ...editAcc, allowManualEntry: e.target.checked })} />
              السماح بالترحيل اليدوي على هذا الحساب
            </label>
            <div className="flex justify-end"><Button type="submit">حفظ التعديلات</Button></div>
          </form>
        )}
      </Modal>

      {/* Manual Journal Modal */}
      <Modal open={showJe} onClose={() => setShowJe(false)} title="إنشاء قيد يومية يدوي متوازن" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await apiRequest('/api/journal-entries', {
                method: 'POST',
                body: {
                  description: jeDesc,
                  lines: [
                    { accountId: Number(jeDrAcc), debit: Number(jeAmt) },
                    { accountId: Number(jeCrAcc), credit: Number(jeAmt) },
                  ],
                },
              });
              onToast('تم إنشاء وترحيل القيد المتوازن');
              setShowJe(false);
              await loadAll();
            } catch (err) {
              onToast(err instanceof Error ? err.message : 'فشل القيد', 'err');
            }
          }}
          className="space-y-3"
        >
          <Input label="البيان" value={jeDesc} onChange={(e) => setJeDesc(e.target.value)} required />
          <Select label="الحساب المدين" value={jeDrAcc} onChange={(e) => setJeDrAcc(e.target.value)} required>
            <option value="">اختر الحساب...</option>
            {accounts.filter((a) => a.is_postable === 1 && a.allow_manual_entry === 1).map((a) => (
              <option key={a.id} value={a.id}>{a.code} - {a.name_ar}</option>
            ))}
          </Select>
          <Select label="الحساب الدائن" value={jeCrAcc} onChange={(e) => setJeCrAcc(e.target.value)} required>
            <option value="">اختر الحساب...</option>
            {accounts.filter((a) => a.is_postable === 1 && a.allow_manual_entry === 1).map((a) => (
              <option key={a.id} value={a.id}>{a.code} - {a.name_ar}</option>
            ))}
          </Select>
          <Input label="المبلغ" type="number" step="0.01" value={jeAmt} onChange={(e) => setJeAmt(e.target.value)} required />
          <div className="flex justify-end"><Button type="submit">ترحيل القيد</Button></div>
        </form>
      </Modal>

      {/* New Asset Modal */}
      <Modal open={showAsset} onClose={() => setShowAsset(false)} title="إثبات أصل ثابت (ماكينة ديجيتال) وجدول الأقساط">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            await apiRequest('/api/fixed-assets', {
              method: 'POST',
              body: {
                name: astForm.name,
                assetCategory: astForm.assetCategory,
                originalCost: Number(astForm.originalCost),
                salvageValue: Number(astForm.salvageValue),
                usefulLifeMonths: Number(astForm.usefulLifeMonths),
                downPayment: Number(astForm.downPayment),
                downPaymentTreasuryId: astForm.downPaymentTreasuryId ? Number(astForm.downPaymentTreasuryId) : null,
                financedPrincipal: Number(astForm.financedPrincipal),
                totalInterest: Number(astForm.totalInterest),
                bankFees: Number(astForm.bankFees),
                installmentCount: Number(astForm.installmentCount),
              },
            });
            onToast('تم إثبات الأصل وجدولة الأقساط بفصل أصل الدين عن الفوائد');
            setShowAsset(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          <div className="grid gap-3 md:grid-cols-2">
            <Input label="اسم الأصل / الماكينة" value={astForm.name} onChange={(e) => setAstForm({ ...astForm, name: e.target.value })} required />
            <Input label="القيمة الأصلية النقدية" type="number" value={astForm.originalCost} onChange={(e) => setAstForm({ ...astForm, originalCost: e.target.value })} required />
            <Input label="قيمة المقدم المدفوع" type="number" value={astForm.downPayment} onChange={(e) => setAstForm({ ...astForm, downPayment: e.target.value })} />
            <Input label="أصل التمويل المتبقي" type="number" value={astForm.financedPrincipal} onChange={(e) => setAstForm({ ...astForm, financedPrincipal: e.target.value })} />
            <Input label="إجمالي الفوائد" type="number" value={astForm.totalInterest} onChange={(e) => setAstForm({ ...astForm, totalInterest: e.target.value })} />
            <Input label="المصاريف البنكية" type="number" value={astForm.bankFees} onChange={(e) => setAstForm({ ...astForm, bankFees: e.target.value })} />
            <Input label="عدد الأقساط" type="number" value={astForm.installmentCount} onChange={(e) => setAstForm({ ...astForm, installmentCount: e.target.value })} />
            <Input label="العمر الإنتاجي (بالأشهر)" type="number" value={astForm.usefulLifeMonths} onChange={(e) => setAstForm({ ...astForm, usefulLifeMonths: e.target.value })} />
          </div>
          <div className="flex justify-end"><Button type="submit">حفظ وجدولة الأقساط</Button></div>
        </form>
      </Modal>

      {/* New Partner Modal */}
      <Modal open={showPartner} onClose={() => setShowPartner(false)} title="إضافة شريك" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            await apiRequest('/api/partners', { method: 'POST', body: { name: prtName, ownershipPct: Number(prtPct) } });
            onToast('تم إضافة الشريك');
            setShowPartner(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          <Input label="اسم الشريك" value={prtName} onChange={(e) => setPrtName(e.target.value)} required />
          <Input label="نسبة الملكية %" type="number" step="0.01" value={prtPct} onChange={(e) => setPrtPct(e.target.value)} required />
          <div className="flex justify-end"><Button type="submit">حفظ</Button></div>
        </form>
      </Modal>

      {/* Partner Transaction Modal */}
      <Modal open={showPrtTx} onClose={() => setShowPrtTx(false)} title="تسجيل حركة شريك (مسحوبات / رأس مال / جاري)" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            await apiRequest('/api/partner-transactions', {
              method: 'POST',
              body: { ...prtTx, partnerId: Number(prtTx.partnerId), amount: Number(prtTx.amount), treasuryId: Number(prtTx.treasuryId) },
            });
            onToast('تم تسجيل حركة الشريك وترحيلها محاسبيًا');
            setShowPrtTx(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          <Select label="الشريك" value={prtTx.partnerId} onChange={(e) => setPrtTx({ ...prtTx, partnerId: e.target.value })} required>
            <option value="">اختر الشريك...</option>
            {partners.map((p) => <option key={String(p.id)} value={String(p.id)}>{String(p.name)}</option>)}
          </Select>
          <Select label="نوع الحركة" value={prtTx.txType} onChange={(e) => setPrtTx({ ...prtTx, txType: e.target.value })}>
            <option value="DRAWING">مسحوبات شريك</option>
            <option value="CAPITAL_CONTRIBUTION">زيادة / إيداع رأس المال</option>
            <option value="CURRENT_DEPOSIT">إيداع بالحساب الجاري</option>
            <option value="CURRENT_WITHDRAWAL">سحب من الجاري</option>
            <option value="PROFIT_PAYOUT">صرف أرباح مستحقة</option>
          </Select>
          <Select label="الخزينة / البنك" value={prtTx.treasuryId} onChange={(e) => setPrtTx({ ...prtTx, treasuryId: e.target.value })} required>
            {treasuries.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
          <Input label="المبلغ" type="number" step="0.01" value={prtTx.amount} onChange={(e) => setPrtTx({ ...prtTx, amount: e.target.value })} required />
          <Input label="ملاحظات" value={prtTx.notes} onChange={(e) => setPrtTx({ ...prtTx, notes: e.target.value })} />
          <div className="flex justify-end"><Button type="submit">ترحيل الحركة</Button></div>
        </form>
      </Modal>
    </div>
  );
}
