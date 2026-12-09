import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  DatabaseBackup,
  Download,
  Edit3,
  FileSpreadsheet,
  Image as ImageIcon,
  Moon,
  Palette,
  Plus,
  RotateCcw,
  Search,
  Shield,
  Sparkles,
  Sun,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import { apiRequest, downloadBinary, getAuthToken } from '../lib/api.ts';
import { compressImageToDataUrl, parseCompanyBranding } from '../lib/branding.ts';
import { THEME_PALETTES, type PaperSize, type ThemeId, useCustomization } from '../lib/customization.tsx';
import type { ReportCatalogItem, ReportParams } from '../lib/reportTypes.ts';
import { EnterpriseTable } from '../components/EnterpriseTable.tsx';
import { ReportViewer } from '../components/ReportRunnerModal.tsx';
import { Badge, Button, Card, Input, Modal, Select, StatusBadge, Tabs } from '../components/ui.tsx';

interface LookupRow {
  id: number;
  code: string;
  name: string;
  is_postable?: number;
}

interface ReportLookups {
  customers: LookupRow[];
  suppliers: LookupRow[];
  reps: LookupRow[];
  regions: LookupRow[];
  items: LookupRow[];
  warehouses: LookupRow[];
  treasuries: LookupRow[];
  accounts: LookupRow[];
}

export function ReportsPage() {
  const { consumePendingAction } = useCustomization();
  const [catalog, setCatalog] = useState<ReportCatalogItem[]>([]);
  const [lookups, setLookups] = useState<ReportLookups | null>(null);
  const [activeGroup, setActiveGroup] = useState<string>('ALL');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [selectedCode, setSelectedCode] = useState<string>('executive_master');

  const [repId, setRepId] = useState<string>('');
  const [regionId, setRegionId] = useState<string>('');
  const [customerId, setCustomerId] = useState<string>('');
  const [supplierId, setSupplierId] = useState<string>('');
  const [itemId, setItemId] = useState<string>('');
  const [warehouseId, setWarehouseId] = useState<string>('');
  const [treasuryId, setTreasuryId] = useState<string>('');
  const [accountId, setAccountId] = useState<string>('');

  useEffect(() => {
    Promise.all([
      apiRequest<ReportCatalogItem[]>('/api/report-center/catalog'),
      apiRequest<ReportLookups>('/api/report-center/lookups'),
    ])
      .then(([cat, lkp]) => {
        setCatalog(cat);
        setLookups(lkp);
        if (lkp.reps[0]) setRepId(String(lkp.reps[0].id));
        if (lkp.customers[0]) setCustomerId(String(lkp.customers[0].id));
        if (lkp.suppliers[0]) setSupplierId(String(lkp.suppliers[0].id));
        if (lkp.items[0]) setItemId(String(lkp.items[0].id));
        if (lkp.warehouses[0]) setWarehouseId(String(lkp.warehouses[0].id));
        if (lkp.treasuries[0]) setTreasuryId(String(lkp.treasuries[0].id));
        if (lkp.accounts[0]) setAccountId(String(lkp.accounts[0].id));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (consumePendingAction('open_movements')) {
      setSelectedCode('daily_journal_movements');
      setActiveGroup('ALL');
    }
  });

  const groups = useMemo(() => {
    const uniq: string[] = [];
    for (const item of catalog) {
      if (!uniq.includes(item.group)) uniq.push(item.group);
    }
    return uniq;
  }, [catalog]);

  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return catalog.filter((c) => {
      if (activeGroup !== 'ALL' && c.group !== activeGroup) return false;
      if (!q) return true;
      return c.title.toLowerCase().includes(q) || c.description.toLowerCase().includes(q);
    });
  }, [catalog, activeGroup, catalogSearch]);

  const activeMeta = useMemo(
    () => catalog.find((c) => c.code === selectedCode) ?? catalog[0],
    [catalog, selectedCode]
  );

  const activeParams = useMemo<ReportParams>(() => {
    const p: ReportParams = {};
    const flt = activeMeta?.filters ?? [];
    if (flt.includes('repId') && repId) p.repId = Number(repId);
    if (flt.includes('regionId') && regionId) p.regionId = Number(regionId);
    if (flt.includes('customerId') && customerId) p.customerId = Number(customerId);
    if (flt.includes('supplierId') && supplierId) p.supplierId = Number(supplierId);
    if (flt.includes('itemId') && itemId) p.itemId = Number(itemId);
    if (flt.includes('warehouseId') && warehouseId) p.warehouseId = Number(warehouseId);
    if (flt.includes('treasuryId') && treasuryId) p.treasuryId = Number(treasuryId);
    if (flt.includes('accountId') && accountId) p.accountId = Number(accountId);
    return p;
  }, [activeMeta, repId, regionId, customerId, supplierId, itemId, warehouseId, treasuryId, accountId]);

  return (
    <div className="space-y-4">
      <Card
        title={`مركز التقارير التفاعلية الشاملة والمجمعة (${catalog.length} تقريرًا احترافيًا مترابطًا 360°)`}
        actions={
          <div className="relative w-56 sm:w-72">
            <Search className="pointer-events-none absolute right-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              value={catalogSearch}
              onChange={(e) => setCatalogSearch(e.target.value)}
              placeholder="ابحث عن تقرير (مندوب، عميل، خزينة، أرباح...)"
              className="w-full rounded-xl border border-slate-300 bg-white py-1.5 pl-3 pr-8 text-xs focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
        }
      >
        <div className="space-y-3">
          {/* Group Filter Tabs */}
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={() => setActiveGroup('ALL')}
              className={`rounded-xl px-3 py-1.5 text-xs font-extrabold transition ${
                activeGroup === 'ALL'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
              }`}
            >
              كل التقارير ({catalog.length})
            </button>
            {groups.map((g) => (
              <button
                key={g}
                onClick={() => setActiveGroup(g)}
                className={`rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                  activeGroup === g
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                }`}
              >
                {g} ({catalog.filter((x) => x.group === g).length})
              </button>
            ))}
          </div>

          {/* Report Selector Grid */}
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {filteredCatalog.map((rep) => {
              const active = rep.code === selectedCode;
              return (
                <button
                  key={rep.code}
                  onClick={() => setSelectedCode(rep.code)}
                  className={`flex flex-col justify-between rounded-xl border p-3 text-right transition ${
                    active
                      ? 'border-indigo-600 bg-indigo-50/90 ring-2 ring-indigo-500/25 dark:border-indigo-400 dark:bg-indigo-950/50'
                      : 'border-slate-200 bg-white/80 hover:border-indigo-300 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900/70 dark:hover:border-slate-700'
                  }`}
                >
                  <div>
                    <div className="mb-1 flex items-center justify-between gap-1">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {rep.group}
                      </span>
                      {active ? (
                        <FileSpreadsheet className="h-4 w-4 shrink-0 text-indigo-600" />
                      ) : (
                        <BarChart3 className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      )}
                    </div>
                    <div className="text-xs font-extrabold text-slate-900 dark:text-white">{rep.title}</div>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                    {rep.description}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      </Card>

      {/* Dynamic Entity Filter Bar when the chosen report filters by an entity */}
      {activeMeta && lookups && activeMeta.filters.some((f) => f !== 'dateRange') && (
        <Card title={`تخصيص محددات التقرير: ${activeMeta.title}`}>
          <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3">
            {activeMeta.filters.includes('repId') && (
              <Select label="اختر المندوب لعرض تقريره الكامل وعهدته" value={repId} onChange={(e) => setRepId(e.target.value)}>
                {lookups.reps.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code} — {r.name}
                  </option>
                ))}
              </Select>
            )}

            {activeMeta.filters.includes('regionId') && (
              <Select label="اختر المنطقة الجغرافية" value={regionId} onChange={(e) => setRegionId(e.target.value)}>
                <option value="">كل المناطق الجغرافية (مقارنة شاملة + العملاء)</option>
                {lookups.regions.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code} — {r.name}
                  </option>
                ))}
              </Select>
            )}

            {activeMeta.filters.includes('customerId') && (
              <Select label="اختر العميل لكشف الحساب الشامل وفواتيره" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                {lookups.customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} — {c.name}
                  </option>
                ))}
              </Select>
            )}

            {activeMeta.filters.includes('supplierId') && (
              <Select label="اختر المورد لكشف الحساب وفواتيره" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                {lookups.suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </Select>
            )}

            {activeMeta.filters.includes('itemId') && (
              <Select label="اختر الصنف / الخامة / الكتاب لكارت التتبع ومقارنة الأسعار" value={itemId} onChange={(e) => setItemId(e.target.value)}>
                {lookups.items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.code} — {i.name}
                  </option>
                ))}
              </Select>
            )}

            {activeMeta.filters.includes('warehouseId') && (
              <Select label="اختر المخزن" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                {lookups.warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.name}
                  </option>
                ))}
              </Select>
            )}

            {activeMeta.filters.includes('treasuryId') && (
              <Select label="اختر الخزينة أو الحساب البنكي" value={treasuryId} onChange={(e) => setTreasuryId(e.target.value)}>
                {lookups.treasuries.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.code} — {t.name}
                  </option>
                ))}
              </Select>
            )}

            {activeMeta.filters.includes('accountId') && (
              <Select label="اختر الحساب المحاسبي (أب تجميعي أو فرعي)" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                {lookups.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} — {a.name} {a.is_postable ? '(فرعي)' : '(حساب أب تجميعي)'}
                  </option>
                ))}
              </Select>
            )}
          </div>
        </Card>
      )}

      {/* Interactive Multi-Section Report Viewer with Drill-Down & Isolated Vector Print */}
      <Card title={activeMeta ? activeMeta.title : 'عارض التقارير الرسمي'}>
        <ReportViewer
          initial={{
            code: selectedCode,
            title: activeMeta?.title,
            params: activeParams,
          }}
          showDateFilter
        />
      </Card>
    </div>
  );
}

export function SettingsPage({
  onToast,
  onCompanyUpdated,
}: {
  onToast: (msg: string, type?: 'ok' | 'err') => void;
  onCompanyUpdated: () => void;
}) {
  const { state, updateState, updatePrintPrefs, setZoom, setFontSizePx, toggleDark, resetDefaults } = useCustomization();
  const [tab, setTab] = useState<'company' | 'appearance' | 'users' | 'backups' | 'fiscal'>('company');
  const [settings, setSettings] = useState<Record<string, unknown> | null>(null);
  const [phoneInput, setPhoneInput] = useState('');
  const [welcomeEnabled, setWelcomeEnabled] = useState(true);
  const [welcomePwd, setWelcomePwd] = useState('');
  const [welcomeBusy, setWelcomeBusy] = useState(false);
  const [fullscreenStartup, setFullscreenStartup] = useState(true);
  const [licenseStatus, setLicenseStatus] = useState<{
    status: string;
    daysRemaining: number | null;
    expiresAt: string | null;
  } | null>(null);
  const [upgradeCode, setUpgradeCode] = useState('');
  const [upgradeBusy, setUpgradeBusy] = useState(false);
  const [users, setUsers] = useState<Array<Record<string, unknown>>>([]);
  const [roles, setRoles] = useState<Array<{ id: number; code: string; name: string }>>([]);
  const [sessions, setSessions] = useState<Array<Record<string, unknown>>>([]);
  const [backups, setBackups] = useState<Array<Record<string, unknown>>>([]);
  const [branches, setBranches] = useState<Array<Record<string, unknown>>>([]);
  const [fiscalYears, setFiscalYears] = useState<Array<Record<string, unknown>>>([]);

  const logoInputRef = useRef<HTMLInputElement>(null);
  const stampInputRef = useRef<HTMLInputElement>(null);
  const backupUploadRef = useRef<HTMLInputElement>(null);

  const [branding, setBranding] = useState({
    logoDataUrl: null as string | null,
    stampDataUrl: null as string | null,
    invoiceTerms: '',
    invoiceHeaderNote: '',
    showLogoOnPrint: true,
    showStampOnPrint: true,
  });
  const [savingBranding, setSavingBranding] = useState(false);

  const [showNewUser, setShowNewUser] = useState(false);
  const [editingUser, setEditingUser] = useState<Record<string, unknown> | null>(null);
  const [userForm, setUserForm] = useState({ username: '', fullName: '', password: '', roleId: '', branchId: '1', maxDiscountPct: '5', isActive: true });

  const [clearDemoModal, setClearDemoModal] = useState(false);
  const [clearPassword, setClearPassword] = useState('');
  const [keepMasters, setKeepMasters] = useState(true);
  const [clearBusy, setClearBusy] = useState(false);

  const [resetModal, setResetModal] = useState(false);
  const [resetPassword, setResetPassword] = useState('');
  const [resetPhrase, setResetPhrase] = useState('');
  const [keepCompanyProfile, setKeepCompanyProfile] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);

  const loadAll = async () => {
    const [st, br, fy, ss] = await Promise.all([
      apiRequest<Record<string, unknown>>('/api/settings'),
      apiRequest<Array<Record<string, unknown>>>('/api/branches'),
      apiRequest<Array<Record<string, unknown>>>('/api/fiscal-years'),
      apiRequest<Array<Record<string, unknown>>>('/api/auth/sessions'),
    ]);
    setSettings(st);
    setBranding(parseCompanyBranding(st));
    try {
      const parsedPrint = st.print_settings_json
        ? (JSON.parse(String(st.print_settings_json)) as { welcomeSplashEnabled?: boolean; fullscreenOnStartup?: boolean })
        : {};
      setWelcomeEnabled(parsedPrint.welcomeSplashEnabled !== false);
      setFullscreenStartup(parsedPrint.fullscreenOnStartup !== false);
    } catch {
      setWelcomeEnabled(true);
      setFullscreenStartup(true);
    }
    fetch('/api/public/license-status')
      .then((r) => (r.ok ? r.json() : null))
      .then((lic) => { if (lic) setLicenseStatus(lic); })
      .catch(() => {});
    try {
      const parsedPhones = st.phones_json ? (JSON.parse(String(st.phones_json)) as string[]) : [];
      setPhoneInput(Array.isArray(parsedPhones) ? parsedPhones.join(' - ') : String(st.phones_json ?? ''));
    } catch {
      setPhoneInput(String(st.phones_json ?? ''));
    }
    setBranches(br);
    setFiscalYears(fy);
    setSessions(ss);
    try {
      const [us, rl, bk] = await Promise.all([
        apiRequest<Array<Record<string, unknown>>>('/api/users'),
        apiRequest<typeof roles>('/api/roles'),
        apiRequest<Array<Record<string, unknown>>>('/api/backups'),
      ]);
      setUsers(us);
      setRoles(rl);
      setBackups(bk);
      if (rl[0] && !userForm.roleId) setUserForm((p) => ({ ...p, roleId: String(rl[0].id) }));
    } catch {
      // restricted
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const uploadLogo = async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    const token = getAuthToken();
    const resp = await fetch('/api/settings/logo', {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: fd,
    });
    if (!resp.ok) throw new Error('فشل رفع الشعار');
    const data = (await resp.json()) as { logoPath: string };
    setSettings((s) => (s ? { ...s, logo_path: data.logoPath } : s));
    onToast('تم رفع شعار الشركة (اللوجو) بنجاح وسيظهر في الترويسة وجميع الفواتير');
    onCompanyUpdated();
  };

  const uploadAndRestoreBackup = async (file: File) => {
    if (!window.confirm('تحذير: سيتم استبدال قاعدة البيانات الحالية بمحتوى ملف النسخة المرفوع. هل تريد المتابعة؟')) return;
    const fd = new FormData();
    fd.append('file', file);
    const token = getAuthToken();
    const resp = await fetch('/api/backups/upload-and-restore', {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: fd,
    });
    const payload = (await resp.json()) as { error?: string };
    if (!resp.ok) {
      onToast(payload.error || 'فشلت استعادة الملف المرفوع', 'err');
      return;
    }
    onToast('تمت استعادة النسخة الاحتياطية من الملف الخارجي بنجاح!');
    await loadAll();
    onCompanyUpdated();
  };

  return (
    <div className="space-y-4">
      <Tabs
        active={tab}
        onChange={(id) => setTab(id as typeof tab)}
        tabs={[
          { id: 'company', label: 'إعدادات الشركة واللوجو' },
          { id: 'appearance', label: 'الثيمات (AeroGlass) وحجم الخط والزوم' },
          { id: 'users', label: 'المستخدمون والصلاحيات والجلسات', count: users.length },
          { id: 'backups', label: 'النسخ الاحتياطي والتحميل والاستعادة', count: backups.length },
          { id: 'fiscal', label: 'الفروع والسنوات المالية' },
        ]}
      />

      {tab === 'appearance' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="ثيمات البرنامج والألوان (بما فيها ثيم AeroGlass الزجاجي)">
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {THEME_PALETTES.map((th) => (
                  <button
                    key={th.id}
                    onClick={() => {
                      updateState({ themeId: th.id as ThemeId });
                      onToast(`تم تفعيل ثيم: ${th.name}`);
                    }}
                    className={`flex items-center justify-between rounded-xl border p-3 text-right font-bold transition ${
                      state.themeId === th.id
                        ? 'border-indigo-600 bg-indigo-50 ring-2 ring-indigo-500/25 dark:bg-indigo-950/50'
                        : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="h-6 w-6 rounded-full border border-white/60 shadow" style={{ backgroundColor: th.swatch }} />
                      <div>
                        <div className="font-extrabold">{th.name}</div>
                        {th.id === 'aeroglass' && (
                          <div className="text-[10px] text-sky-600 dark:text-sky-400">شفافية زجاجية وألوان عصرية</div>
                        )}
                      </div>
                    </div>
                    {state.themeId === th.id && <Badge tone="indigo">مفعّل</Badge>}
                  </button>
                ))}
              </div>

              <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-800/50">
                <div>
                  <div className="font-extrabold">الوضع النهاري / الليلي</div>
                  <div className="text-[11px] text-slate-500">يعمل بتناغم كامل مع ثيم إيروجلاس وباقي الثيمات</div>
                </div>
                <Button size="sm" variant="secondary" onClick={toggleDark}>
                  {state.dark ? (
                    <>
                      <Sun className="h-4 w-4 text-amber-400" /> تفعيل الوضع النهاري
                    </>
                  ) : (
                    <>
                      <Moon className="h-4 w-4" /> تفعيل الوضع الليلي
                    </>
                  )}
                </Button>
              </div>
            </div>
          </Card>

          <Card title="تكبير وتصغير خط البرنامج وزوم مقاس شاشة العميل">
            <div className="space-y-5 text-xs">
              <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                <div className="mb-2 flex items-center justify-between font-extrabold">
                  <span className="inline-flex items-center gap-1.5">
                    <Type className="h-4 w-4 text-indigo-600" /> حجم الخط في البرنامج (Font Size):
                  </span>
                  <span className="rounded bg-indigo-100 px-2 py-0.5 font-mono text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                    {state.fontSizePx || 16}px
                  </span>
                </div>
                <input
                  type="range"
                  min={13}
                  max={22}
                  step={1}
                  value={state.fontSizePx || 16}
                  onChange={(e) => setFontSizePx(Number(e.target.value))}
                  className="w-full"
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {[
                    { px: 14, label: 'صغير (14px)' },
                    { px: 16, label: 'قياسي (16px)' },
                    { px: 18, label: 'كبير (18px)' },
                    { px: 20, label: 'كبير جدًا (20px)' },
                    { px: 22, label: 'أقصى وضوح (22px)' },
                  ].map((opt) => (
                    <button
                      key={opt.px}
                      onClick={() => setFontSizePx(opt.px)}
                      className={`rounded-lg border px-2.5 py-1 font-bold transition ${
                        (state.fontSizePx || 16) === opt.px
                          ? 'border-indigo-600 bg-indigo-600 text-white'
                          : 'border-slate-300 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                <div className="mb-2 flex items-center justify-between font-extrabold">
                  <span className="inline-flex items-center gap-1.5">
                    <Palette className="h-4 w-4 text-indigo-600" /> زوم الشاشة الكلي (ضبط مقاس شاشة العميل):
                  </span>
                  <span className="rounded bg-indigo-100 px-2 py-0.5 font-mono text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                    {state.zoom}%
                  </span>
                </div>
                <input
                  type="range"
                  min={70}
                  max={150}
                  step={5}
                  value={state.zoom}
                  onChange={(e) => setZoom(Number(e.target.value))}
                  className="w-full"
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {[75, 85, 90, 100, 110, 125, 140].map((z) => (
                    <button
                      key={z}
                      onClick={() => setZoom(z)}
                      className={`rounded-lg border px-2.5 py-1 font-mono font-bold transition ${
                        state.zoom === z
                          ? 'border-indigo-600 bg-indigo-600 text-white'
                          : 'border-slate-300 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800'
                      }`}
                    >
                      {z}%
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <Select
                  label="كثافة عرض الجداول"
                  value={state.tableDensity}
                  onChange={(e) => updateState({ tableDensity: e.target.value as 'comfortable' | 'compact' })}
                >
                  <option value="comfortable">مريح (مسافات واسعة)</option>
                  <option value="compact">مدمج (إظهار أكبر عدد أعمدة)</option>
                </Select>
                <Select
                  label="مقاس ورق الطباعة الافتراضي"
                  value={state.printPrefs.defaultPaper}
                  onChange={(e) => updatePrintPrefs({ defaultPaper: e.target.value as PaperSize })}
                >
                  <option value="A4">A4 رسمي</option>
                  <option value="A5">A5 نصف صفحة</option>
                  <option value="THERMAL">إيصال حراري 80mm</option>
                </Select>
              </div>

              <div className="flex justify-end">
                <Button variant="secondary" onClick={resetDefaults}>
                  استعادة المظهر الافتراضي (AeroGlass 16px / 100%)
                </Button>
              </div>
            </div>
          </Card>
        </div>
      )}

      {tab === 'company' && settings && (
        <div className="space-y-4">
          {/* Company Logo, Official Stamp/Signature & Invoice Terms Card */}
          <Card title="هوية الشركة وقالب الفواتير (اللوجو + الختم والتوقيع + شروط الفاتورة)">
            <div className="space-y-5 text-xs">
              <div className="grid gap-4 md:grid-cols-2">
                {/* Logo Box */}
                <div className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                  <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-dashed border-slate-300 bg-slate-50 dark:border-slate-700 dark:bg-slate-800">
                    {branding.logoDataUrl || settings.logo_path ? (
                      <img src={branding.logoDataUrl || String(settings.logo_path)} alt="الشعار" className="h-full w-full object-contain p-1" />
                    ) : (
                      <ImageIcon className="h-8 w-8 text-slate-400" />
                    )}
                  </div>
                  <div className="flex-1 space-y-2">
                    <p className="font-extrabold text-slate-800 dark:text-slate-100">شعار الشركة / المطبعة (اللوجو)</p>
                    <p className="text-[11px] text-slate-500">يظهر تلقائيًا في ترويسة الفواتير وسندات القبض والصرف وكشوف الحساب.</p>
                    <input
                      ref={logoInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        try {
                          const dataUrl = await compressImageToDataUrl(f, 450);
                          await apiRequest('/api/settings/branding', { method: 'POST', body: { logoDataUrl: dataUrl } });
                          await uploadLogo(f).catch(() => {});
                          setBranding((p) => ({ ...p, logoDataUrl: dataUrl }));
                          onToast('تم رفع وحفظ شعار الشركة بنجاح');
                          onCompanyUpdated?.();
                        } catch (err) {
                          onToast(err instanceof Error ? err.message : 'تعذر رفع الشعار', 'err');
                        }
                      }}
                    />
                    <div className="flex flex-wrap gap-1.5">
                      <Button size="sm" onClick={() => logoInputRef.current?.click()}>
                        <Upload className="h-3.5 w-3.5" /> رفع اللوجو
                      </Button>
                      {Boolean(branding.logoDataUrl || settings.logo_path) && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={async () => {
                            await apiRequest('/api/settings/branding', { method: 'POST', body: { logoDataUrl: null } });
                            setBranding((p) => ({ ...p, logoDataUrl: null }));
                            onToast('تم إزالة اللوجو من الفواتير');
                            onCompanyUpdated?.();
                          }}
                        >
                          إزالة
                        </Button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Official Stamp / Signature Box */}
                <div className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                  <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-dashed border-slate-300 bg-slate-50 dark:border-slate-700 dark:bg-slate-800">
                    {branding.stampDataUrl ? (
                      <img src={branding.stampDataUrl} alt="الختم والتوقيع" className="h-full w-full object-contain p-1" />
                    ) : (
                      <ImageIcon className="h-8 w-8 text-slate-400" />
                    )}
                  </div>
                  <div className="flex-1 space-y-2">
                    <p className="font-extrabold text-slate-800 dark:text-slate-100">ختم وتوقيع الشركة الإلكتروني (PNG شفاف)</p>
                    <p className="text-[11px] text-slate-500">يظهر أسفل الفواتير والسندات وكشوف الحساب عند الطباعة أو التصدير PDF / Word.</p>
                    <input
                      ref={stampInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        try {
                          const dataUrl = await compressImageToDataUrl(f, 450);
                          await apiRequest('/api/settings/branding', { method: 'POST', body: { stampDataUrl: dataUrl } });
                          setBranding((p) => ({ ...p, stampDataUrl: dataUrl }));
                          onToast('تم رفع وحفظ ختم وتوقيع الشركة بنجاح');
                          onCompanyUpdated?.();
                        } catch (err) {
                          onToast(err instanceof Error ? err.message : 'تعذر رفع الختم', 'err');
                        }
                      }}
                    />
                    <div className="flex flex-wrap gap-1.5">
                      <Button size="sm" variant="emerald" onClick={() => stampInputRef.current?.click()}>
                        <Upload className="h-3.5 w-3.5" /> رفع الختم / التوقيع
                      </Button>
                      {branding.stampDataUrl && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={async () => {
                            await apiRequest('/api/settings/branding', { method: 'POST', body: { stampDataUrl: null } });
                            setBranding((p) => ({ ...p, stampDataUrl: null }));
                            onToast('تم إزالة الختم من الفواتير');
                            onCompanyUpdated?.();
                          }}
                        >
                          إزالة
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                <Input
                  label="سطر الترويسة الفرعي في الفواتير (اختياري — مثل: العنوان / الهاتف / السجل الضريبي)"
                  value={branding.invoiceHeaderNote}
                  onChange={(e) => setBranding((p) => ({ ...p, invoiceHeaderNote: e.target.value }))}
                  placeholder="مثال: القاهرة - مدينة نصر • ت: 01000000000 • س.ت: 12345"
                />
                <div className="flex flex-wrap items-end gap-4 pb-2">
                  <label className="flex cursor-pointer items-center gap-2 font-bold">
                    <input
                      type="checkbox"
                      checked={branding.showLogoOnPrint}
                      onChange={(e) => setBranding((p) => ({ ...p, showLogoOnPrint: e.target.checked }))}
                    />
                    إظهار اللوجو في الفواتير والطباعة
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 font-bold">
                    <input
                      type="checkbox"
                      checked={branding.showStampOnPrint}
                      onChange={(e) => setBranding((p) => ({ ...p, showStampOnPrint: e.target.checked }))}
                    />
                    إظهار الختم والتوقيع أسفل المستند
                  </label>
                </div>
              </div>

              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                <span className="mb-1 block">شروط وملاحظات تذييل الفاتورة (تظهر أسفل كل فاتورة عند العرض والطباعة)</span>
                <textarea
                  rows={3}
                  value={branding.invoiceTerms}
                  onChange={(e) => setBranding((p) => ({ ...p, invoiceTerms: e.target.value }))}
                  placeholder="مثال: البضاعة المباعة لا تُرد ولا تُستبدل بعد 14 يوم من تاريخ الفاتورة — يرجى مراجعة الأصناف عند الاستلام."
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </label>

              <div className="flex justify-end">
                <Button
                  size="sm"
                  disabled={savingBranding}
                  onClick={async () => {
                    setSavingBranding(true);
                    try {
                      await apiRequest('/api/settings/branding', {
                        method: 'POST',
                        body: {
                          invoiceTerms: branding.invoiceTerms,
                          invoiceHeaderNote: branding.invoiceHeaderNote,
                          showLogoOnPrint: branding.showLogoOnPrint,
                          showStampOnPrint: branding.showStampOnPrint,
                        },
                      });
                      onToast('تم حفظ إعدادات قالب الفواتير والشروط والختم بنجاح');
                      onCompanyUpdated?.();
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : 'تعذر حفظ القالب', 'err');
                    } finally {
                      setSavingBranding(false);
                    }
                  }}
                >
                  {savingBranding ? 'جاري الحفظ...' : 'حفظ إعدادات قالب الفواتير'}
                </Button>
              </div>
            </div>
          </Card>

          {/* Welcome Splash Protected Setting */}
          <Card title="شاشة الترحيب عند بدء التشغيل (5 ثوانٍ)">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!welcomePwd.trim()) {
                  onToast('يرجى إدخال كلمة المرور لتعديل هذا الخيار', 'err');
                  return;
                }
                setWelcomeBusy(true);
                try {
                  const nextState = !welcomeEnabled;
                  const res = await apiRequest<{ ok: boolean; welcomeSplashEnabled: boolean }>('/api/settings/welcome-splash', {
                    method: 'POST',
                    body: { enabled: nextState, password: welcomePwd },
                  });
                  setWelcomeEnabled(res.welcomeSplashEnabled);
                  setWelcomePwd('');
                  onToast(res.welcomeSplashEnabled ? 'تم تفعيل شاشة الترحيب عند بدء التشغيل' : 'تم تعطيل شاشة الترحيب عند بدء التشغيل');
                } catch (err) {
                  onToast(err instanceof Error ? err.message : 'كلمة المرور غير صحيحة', 'err');
                } finally {
                  setWelcomeBusy(false);
                }
              }}
              className="flex flex-wrap items-end justify-between gap-4 text-xs"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-bold">
                  <span>الحالة الحالية:</span>
                  <Badge tone={welcomeEnabled ? 'emerald' : 'slate'}>
                    {welcomeEnabled ? 'مفعّلة (تظهر 5 ثوانٍ عند فتح البرنامج)' : 'معطّلة'}
                  </Badge>
                </div>
                <p className="text-slate-500">
                  يتطلب تغيير هذا الخيار إدخال كلمة المرور الخاصة بالتحكم في شاشة الترحيب.
                </p>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <Input
                  label="كلمة المرور الخاصة"
                  type="password"
                  value={welcomePwd}
                  onChange={(e) => setWelcomePwd(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="off"
                  required
                />
                <Button type="submit" variant={welcomeEnabled ? 'danger' : 'emerald'} disabled={welcomeBusy}>
                  {welcomeBusy ? 'جارٍ التحقق...' : welcomeEnabled ? 'تعطيل شاشة الترحيب' : 'تفعيل شاشة الترحيب'}
                </Button>
              </div>
            </form>
          </Card>

          {/* Startup Fullscreen Toggle & License Info */}
          <div className="grid gap-4 md:grid-cols-2">
            <Card title="وضع الفتح عند تشغيل البرنامج (الشاشة الكاملة)">
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 font-bold">
                    <span>الوضع الحالي:</span>
                    <Badge tone={fullscreenStartup ? 'indigo' : 'slate'}>
                      {fullscreenStartup ? 'يفتح بشاشة كاملة (Fullscreen)' : 'يفتح في نافذة عادية مكبرة'}
                    </Badge>
                  </div>
                  <p className="text-slate-500">
                    يسري التعديل تلقائيًا عند فتح ملف البرنامج المستقل في المرة القادمة.
                  </p>
                </div>
                <Button
                  size="sm"
                  variant={fullscreenStartup ? 'secondary' : 'primary'}
                  onClick={async () => {
                    const nextVal = !fullscreenStartup;
                    await apiRequest('/api/settings/fullscreen-startup', {
                      method: 'POST',
                      body: { enabled: nextVal },
                    });
                    setFullscreenStartup(nextVal);
                    onToast(nextVal ? 'تم تفعيل الفتح بشاشة كاملة عند التشغيل' : 'تم إلغاء الفتح على الشاشة الكاملة (سيفتح في نافذة عادية)');
                  }}
                >
                  {fullscreenStartup ? 'إلغاء الفتح على الشاشة الكاملة' : 'تفعيل الفتح على الشاشة الكاملة'}
                </Button>
              </div>
            </Card>

            <Card title="حالة التفعيل والترخيص">
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-bold">نوع الترخيص الحالي:</span>
                  {licenseStatus?.status === 'LIFETIME' ? (
                    <Badge tone="emerald">نسخة مفعّلة مدى الحياة</Badge>
                  ) : licenseStatus?.status === 'TRIAL_ACTIVE' ? (
                    <Badge tone="amber">
                      نسخة تجريبية (متبقي {licenseStatus.daysRemaining ?? 0} يوم)
                    </Badge>
                  ) : (
                    <Badge tone="rose">غير مفعّل</Badge>
                  )}
                </div>
                {licenseStatus?.status !== 'LIFETIME' && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setUpgradeBusy(true);
                      try {
                        const resp = await fetch('/api/public/license-activate', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ code: upgradeCode.replace(/\D/g, '') }),
                        });
                        const data = (await resp.json()) as { ok?: boolean; license?: typeof licenseStatus; message?: string; error?: string };
                        if (!resp.ok || !data.ok) {
                          onToast(data.error || 'كود التفعيل غير صحيح', 'err');
                        } else {
                          if (data.license) setLicenseStatus(data.license);
                          setUpgradeCode('');
                          onToast(data.message || 'تم ترقية التفعيل بنجاح!');
                        }
                      } finally {
                        setUpgradeBusy(false);
                      }
                    }}
                    className="flex flex-wrap items-end gap-2"
                  >
                    <Input
                      label="ترقية إلى التفعيل الدائم (8 أرقام)"
                      value={upgradeCode}
                      maxLength={8}
                      onChange={(e) => setUpgradeCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                      placeholder="00000000"
                    />
                    <Button type="submit" size="sm" variant="emerald" disabled={upgradeBusy || upgradeCode.length !== 8}>
                      تفعيل دائم
                    </Button>
                  </form>
                )}
              </div>
            </Card>
          </div>

          <Card
            title="الإعدادات العامة للشركة والعملة والتقييم"
            actions={
              <Button
                size="sm"
                variant="secondary"
                onClick={async () => {
                  const res = await apiRequest<{ message: string }>('/api/settings/seed-demo', { method: 'POST', body: {} });
                  onToast(res.message);
                  onCompanyUpdated();
                }}
              >
                <Sparkles className="h-4 w-4 text-amber-500" /> تحميل بيانات تجريبية اختيارية
              </Button>
            }
          >
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const phonesArr = phoneInput
                  .split(/[-،,/]+/)
                  .map((s) => s.trim())
                  .filter(Boolean);
                await apiRequest('/api/settings', {
                  method: 'PUT',
                  body: {
                    company_name: String(settings.company_name),
                    press_name: String(settings.press_name),
                    address: settings.address ? String(settings.address) : null,
                    phones_json: JSON.stringify(phonesArr),
                    email: settings.email ? String(settings.email) : null,
                    tax_reg_no: settings.tax_reg_no ? String(settings.tax_reg_no) : null,
                    commercial_reg_no: settings.commercial_reg_no ? String(settings.commercial_reg_no) : null,
                    timezone: String(settings.timezone),
                    date_format: String(settings.date_format),
                    show_hijri: Number(settings.show_hijri),
                    inventory_valuation_method: String(settings.inventory_valuation_method),
                  },
                });
                if (settings.invoice_footer_text) {
                  updatePrintPrefs({ footerNote: String(settings.invoice_footer_text) });
                }
                onToast('تم حفظ إعدادات الشركة والسياسات بنجاح');
                onCompanyUpdated();
              }}
              className="grid gap-4 md:grid-cols-3"
            >
              <Input label="اسم الشركة" value={String(settings.company_name ?? '')} onChange={(e) => setSettings({ ...settings, company_name: e.target.value })} />
              <Input label="اسم المطبعة" value={String(settings.press_name ?? '')} onChange={(e) => setSettings({ ...settings, press_name: e.target.value })} />
              <Input label="أرقام الهاتف (افصل بعلامة -)" value={phoneInput} onChange={(e) => setPhoneInput(e.target.value)} placeholder="01000000000 - 0225000000" />
              <Input label="الرقم الضريبي" value={String(settings.tax_reg_no ?? '')} onChange={(e) => setSettings({ ...settings, tax_reg_no: e.target.value })} />
              <Input label="السجل التجاري" value={String(settings.commercial_reg_no ?? '')} onChange={(e) => setSettings({ ...settings, commercial_reg_no: e.target.value })} />
              <Input label="العنوان" value={String(settings.address ?? '')} onChange={(e) => setSettings({ ...settings, address: e.target.value })} />
              <Input label="البريد الإلكتروني" value={String(settings.email ?? '')} onChange={(e) => setSettings({ ...settings, email: e.target.value })} />
              <Select label="طريقة تقييم المخزون" value={String(settings.inventory_valuation_method ?? 'WEIGHTED_AVG')} onChange={(e) => setSettings({ ...settings, inventory_valuation_method: e.target.value })}>
                <option value="WEIGHTED_AVG">المتوسط المرجح (Weighted Average)</option>
                <option value="FIFO">الوارد أولًا يصرف أولًا (FIFO)</option>
              </Select>
              <Select label="صيغة التاريخ" value={String(settings.date_format ?? 'YYYY-MM-DD')} onChange={(e) => setSettings({ ...settings, date_format: e.target.value })}>
                <option value="YYYY-MM-DD">YYYY-MM-DD</option>
                <option value="DD/MM/YYYY">DD/MM/YYYY</option>
              </Select>
              <Input className="md:col-span-2" label="تذييل الفواتير الافتراضي" value={String(settings.invoice_footer_text ?? '')} onChange={(e) => setSettings({ ...settings, invoice_footer_text: e.target.value })} />
              <Select label="عرض التاريخ الهجري" value={String(settings.show_hijri ?? 0)} onChange={(e) => setSettings({ ...settings, show_hijri: Number(e.target.value) })}>
                <option value="0">الميلادي فقط</option>
                <option value="1">الميلادي + الهجري</option>
              </Select>
              <div className="md:col-span-3 flex justify-end"><Button type="submit">حفظ الإعدادات</Button></div>
            </form>
          </Card>
        </div>
      )}

      {tab === 'users' && (
        <div className="space-y-4">
          <Card
            title="المستخدمون والصلاحيات"
            actions={
              <Button
                size="sm"
                onClick={() => {
                  setEditingUser(null);
                  setUserForm({ username: '', fullName: '', password: '', roleId: String(roles[0]?.id ?? ''), branchId: '1', maxDiscountPct: '5', isActive: true });
                  setShowNewUser(true);
                }}
              >
                <Plus className="h-4 w-4" /> مستخدم جديد
              </Button>
            }
          >
            <EnterpriseTable
              screenCode="users"
              title="المستخدمون"
              rows={users}
              columns={[
                { key: 'username', label: 'اسم المستخدم' },
                { key: 'full_name', label: 'الاسم الكامل' },
                { key: 'role_name', label: 'الدور الوظيفي' },
                { key: 'branch_name', label: 'الفرع' },
                { key: 'allowed_devices_limit', label: 'حد الأجهزة' },
                { key: 'is_active', label: 'الحالة', render: (r) => <StatusBadge status={r.is_active ? 'ACTIVE' : 'BLOCKED'} /> },
                {
                  key: 'actions',
                  label: 'إدارة',
                  render: (r) => (
                    <div className="flex gap-1">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setEditingUser(r);
                          setUserForm({
                            username: String(r.username),
                            fullName: String(r.full_name),
                            password: '',
                            roleId: String(r.role_id),
                            branchId: String(r.branch_id),
                            maxDiscountPct: String(Number(r.max_discount_pct_scaled ?? 0) / 100),
                            isActive: Boolean(r.is_active),
                          });
                          setShowNewUser(true);
                        }}
                      >
                        <Edit3 className="h-3.5 w-3.5" /> تعديل
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={async () => {
                          if (!window.confirm(`حذف/تعطيل المستخدم ${String(r.full_name)}؟`)) return;
                          try {
                            await apiRequest(`/api/users/${r.id}`, { method: 'DELETE' });
                            onToast('تم حذف أو تعطيل المستخدم بنجاح');
                            await loadAll();
                          } catch (err) {
                            onToast(err instanceof Error ? err.message : 'تعذر الحذف', 'err');
                          }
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

          <Card title="الجلسات والأجهزة المتصلة">
            <EnterpriseTable
              screenCode="sessions"
              title="الجلسات النشطة"
              rows={sessions}
              columns={[
                { key: 'username', label: 'المستخدم' },
                { key: 'device_id', label: 'معرف الجهاز' },
                { key: 'ip_address', label: 'IP' },
                { key: 'last_activity_at', label: 'آخر نشاط' },
                { key: 'is_active', label: 'الحالة', render: (r) => <StatusBadge status={r.is_active ? 'ACTIVE' : 'CLOSED'} /> },
                {
                  key: 'actions',
                  label: 'إنهاء',
                  render: (r) =>
                    r.is_active ? (
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={async () => {
                          await apiRequest(`/api/auth/sessions/${r.id}`, { method: 'DELETE' });
                          onToast('تم إنهاء الجلسة');
                          await loadAll();
                        }}
                      >
                        إغلاق الجلسة
                      </Button>
                    ) : null,
                },
              ]}
            />
          </Card>
        </div>
      )}

      {tab === 'backups' && (
        <div className="space-y-4">
        <Card
          title="النسخ الاحتياطي المشفر (AES-256-GCM) وتحميلها واستعادتها"
          actions={
            <div className="flex flex-wrap gap-2">
              <input
                ref={backupUploadRef}
                type="file"
                accept=".bak,.pmerp.bak"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadAndRestoreBackup(f);
                  e.target.value = '';
                }}
              />
              <Button size="sm" variant="secondary" onClick={() => backupUploadRef.current?.click()}>
                <Upload className="h-4 w-4" /> استعادة من ملف خارجي (.pmerp.bak)
              </Button>
              <Button
                size="sm"
                onClick={async () => {
                  const res = await apiRequest<{ backupLogId: number; restoreVerified: boolean }>('/api/backups/create', {
                    method: 'POST',
                    body: { backupType: 'MANUAL' },
                  });
                  onToast(res.restoreVerified ? 'تم إنشاء نسخة احتياطية مشفرة والتحقق من سلامتها بالكامل' : 'تم إنشاء النسخة');
                  await loadAll();
                }}
              >
                <DatabaseBackup className="h-4 w-4" /> إنشاء نسخة احتياطية مشفرة الآن
              </Button>
            </div>
          }
        >
          <EnterpriseTable
            screenCode="backups"
            title="سجل النسخ الاحتياطي"
            rows={backups}
            columns={[
              { key: 'created_at', label: 'التاريخ' },
              { key: 'backup_type', label: 'النوع' },
              { key: 'file_size_bytes', label: 'الحجم (بايت)' },
              { key: 'is_encrypted', label: 'التشفير', render: (r) => <Badge tone="indigo">{r.is_encrypted ? 'AES-256-GCM' : 'غير مشفر'}</Badge> },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
              {
                key: 'actions',
                label: 'تحميل وفحص واستعادة',
                render: (r) => (
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      variant="emerald"
                      onClick={() => downloadBinary(`/api/backups/${r.id}/download`, `print_master_backup_${r.id}.pmerp.bak`)}
                    >
                      <Download className="h-3.5 w-3.5" /> تحميل لجهازك
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={async () => {
                        const res = await apiRequest<{ ok: boolean; trialBalanceBalanced?: boolean }>(`/api/backups/${r.id}/verify`, { method: 'POST', body: {} });
                        onToast(res.ok ? 'النسخة سليمة وميزان المراجعة متوازن!' : 'فشل التحقق', res.ok ? 'ok' : 'err');
                        await loadAll();
                      }}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> فحص
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={async () => {
                        if (!window.confirm('هل أنت متأكد من استعادة هذه النسخة الاحتياطية الآن؟')) return;
                        await apiRequest(`/api/backups/${r.id}/restore`, { method: 'POST', body: {} });
                        onToast('تمت استعادة النسخة الاحتياطية بنجاح');
                      }}
                    >
                      <Shield className="h-3.5 w-3.5" /> استعادة
                    </Button>
                  </div>
                ),
              },
            ]}
          />
        </Card>

        <Card title="صيانة البيانات — مسح الأرقام التجريبية أو إعادة ضبط المصنع">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-900/40 dark:bg-amber-950/20">
              <div className="flex items-start gap-3">
                <Trash2 className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                <div className="space-y-2 text-xs">
                  <div className="text-sm font-black text-amber-800 dark:text-amber-300">مسح الأرقام التجريبية وتصفير الحركات</div>
                  <p className="text-slate-600 dark:text-slate-300">
                    يمسح جميع الفواتير، سندات القبض والصرف، القيود المحاسبية، حركات المخزون، أوامر التشغيل والإشعارات ويعيد كافة الأرصدة إلى الصفر، مع أخذ نسخة احتياطية مشفرة تلقائيًا قبل التنفيذ.
                  </p>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setClearPassword('');
                      setKeepMasters(true);
                      setClearDemoModal(true);
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-amber-600" /> مسح الأرقام التجريبية الآن
                  </Button>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-4 dark:border-rose-900/40 dark:bg-rose-950/20">
              <div className="flex items-start gap-3">
                <RotateCcw className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
                <div className="space-y-2 text-xs">
                  <div className="text-sm font-black text-rose-800 dark:text-rose-300">إعادة تعيين البرنامج بالكامل (Factory Reset)</div>
                  <p className="text-slate-600 dark:text-slate-300">
                    يعيد قاعدة البيانات كاملة إلى وضع المصنع النظيف من الصفر (شجرة الحسابات الأساسية + الخزينة والمخزن الرئيسي + حساب admin)، مع حفظ نسخة احتياطية مشفرة تلقائيًا قبل التصفير.
                  </p>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => {
                      setResetPassword('');
                      setResetPhrase('');
                      setKeepCompanyProfile(false);
                      setResetModal(true);
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> إعادة تعيين البرنامج
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </Card>
        </div>
      )}

      {tab === 'fiscal' && (
        <div className="grid gap-4 md:grid-cols-2">
          <Card title="الفروع">
            {branches.map((b) => (
              <div key={String(b.id)} className="flex justify-between border-b py-2 text-xs dark:border-slate-800">
                <span><strong>{String(b.code)}</strong> — {String(b.name)}</span>
                <StatusBadge status={b.is_active ? 'ACTIVE' : 'CLOSED'} />
              </div>
            ))}
          </Card>
          <Card title="السنوات المالية">
            {fiscalYears.map((fy) => (
              <div key={String(fy.id)} className="flex justify-between border-b py-2 text-xs dark:border-slate-800">
                <span><strong>{String(fy.code)}</strong> — {String(fy.name)} ({String(fy.start_date)} ← {String(fy.end_date)})</span>
                <StatusBadge status={String(fy.status)} />
              </div>
            ))}
          </Card>
        </div>
      )}

      <Modal open={showNewUser} onClose={() => setShowNewUser(false)} title={editingUser ? 'تعديل بيانات المستخدم' : 'إضافة مستخدم جديد'} size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (editingUser) {
              await apiRequest(`/api/users/${editingUser.id}`, {
                method: 'PUT',
                body: {
                  fullName: userForm.fullName,
                  roleId: Number(userForm.roleId),
                  branchId: Number(userForm.branchId),
                  maxDiscountPct: Number(userForm.maxDiscountPct),
                  isActive: userForm.isActive,
                  unlockAccount: true,
                },
              });
              onToast('تم تعديل المستخدم بنجاح');
            } else {
              await apiRequest('/api/users', {
                method: 'POST',
                body: {
                  username: userForm.username,
                  fullName: userForm.fullName,
                  password: userForm.password,
                  roleId: Number(userForm.roleId),
                  branchId: Number(userForm.branchId),
                  maxDiscountPct: Number(userForm.maxDiscountPct),
                },
              });
              onToast('تم إنشاء المستخدم بنجاح');
            }
            setShowNewUser(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          {!editingUser && (
            <Input label="اسم المستخدم" value={userForm.username} onChange={(e) => setUserForm({ ...userForm, username: e.target.value })} required />
          )}
          <Input label="الاسم الكامل" value={userForm.fullName} onChange={(e) => setUserForm({ ...userForm, fullName: e.target.value })} required />
          {!editingUser && (
            <Input label="كلمة المرور" type="password" value={userForm.password} onChange={(e) => setUserForm({ ...userForm, password: e.target.value })} required />
          )}
          <Select label="الدور الوظيفي" value={userForm.roleId} onChange={(e) => setUserForm({ ...userForm, roleId: e.target.value })} required>
            {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
          <Input label="الحد الأقصى للخصم %" type="number" value={userForm.maxDiscountPct} onChange={(e) => setUserForm({ ...userForm, maxDiscountPct: e.target.value })} />
          {editingUser && (
            <label className="flex items-center gap-2 text-xs font-bold">
              <input type="checkbox" checked={userForm.isActive} onChange={(e) => setUserForm({ ...userForm, isActive: e.target.checked })} />
              الحساب نشط
            </label>
          )}
          <div className="flex justify-end"><Button type="submit">{editingUser ? 'حفظ التعديلات' : 'حفظ المستخدم'}</Button></div>
        </form>
      </Modal>

      <Modal open={clearDemoModal} onClose={() => setClearDemoModal(false)} title="تأكيد مسح الأرقام التجريبية" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setClearBusy(true);
            try {
              const res = await apiRequest<{ message: string; safetyBackupId: number }>('/api/system/clear-demo-transactions', {
                method: 'POST',
                body: { password: clearPassword, keepMasters },
              });
              onToast(`${res.message} (نسخة أمان #${res.safetyBackupId})`);
              setClearDemoModal(false);
              await loadAll();
              onCompanyUpdated();
            } catch (err) {
              onToast((err as Error).message, 'err');
            } finally {
              setClearBusy(false);
            }
          }}
          className="space-y-3 text-xs"
        >
          <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>سيتم مسح جميع الحركات المالية والمخزنية والقيود والفواتير نهائيًا وتصفير الأرصدة. سيتم أولًا إنشاء نسخة احتياطية مشفرة في سجل النسخ الاحتياطي للرجوع إليها في أي وقت.</div>
          </div>
          <label className="flex items-center gap-2 font-bold">
            <input type="checkbox" checked={keepMasters} onChange={(e) => setKeepMasters(e.target.checked)} />
            الإبقاء على البيانات الأساسية (العملاء، الموردين، الأصناف، شجرة الحسابات، اتفاقيات الأسعار) وتصفير أرصدتها فقط
          </label>
          <Input
            label="كلمة مرور الأدمن للتأكيد"
            type="password"
            value={clearPassword}
            onChange={(e) => setClearPassword(e.target.value)}
            required
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setClearDemoModal(false)}>إلغاء</Button>
            <Button type="submit" variant="danger" disabled={clearBusy}>{clearBusy ? 'جارٍ التنفيذ...' : 'تأكيد مسح الأرقام'}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={resetModal} onClose={() => setResetModal(false)} title="تحذير: إعادة تعيين البرنامج بالكامل (Factory Reset)" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setResetBusy(true);
            try {
              const res = await apiRequest<{ message: string; safetyBackupId: number }>('/api/system/factory-reset', {
                method: 'POST',
                body: { password: resetPassword, confirmPhrase: resetPhrase.trim().toUpperCase(), keepCompanyProfile },
              });
              onToast(`${res.message} (نسخة أمان #${res.safetyBackupId})`);
              setResetModal(false);
              await loadAll();
              onCompanyUpdated();
            } catch (err) {
              onToast((err as Error).message, 'err');
            } finally {
              setResetBusy(false);
            }
          }}
          className="space-y-3 text-xs"
        >
          <div className="flex items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 p-3 text-rose-900 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>تحذير شديد: هذا الإجراء يحذف كل الحركات والعملاء والموردين والأصناف والحسابات الإضافية ويعيد البرنامج إلى نقطة الصفر النظيفة، مع حفظ نسخة احتياطية مشفرة قبل التصفير وتجديد جلسة الأدمن الحالية.</div>
          </div>
          <label className="flex items-center gap-2 font-bold">
            <input type="checkbox" checked={keepCompanyProfile} onChange={(e) => setKeepCompanyProfile(e.target.checked)} />
            الاحتفاظ باسم الشركة واللوجو وبيانات التواصل الحالية فقط
          </label>
          <Input
            label="اكتب كلمة RESET بالإنجليزية للتأكيد"
            value={resetPhrase}
            onChange={(e) => setResetPhrase(e.target.value)}
            placeholder="RESET"
            required
          />
          <Input
            label="كلمة مرور الأدمن"
            type="password"
            value={resetPassword}
            onChange={(e) => setResetPassword(e.target.value)}
            required
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setResetModal(false)}>تراجع</Button>
            <Button type="submit" variant="danger" disabled={resetBusy || resetPhrase.trim().toUpperCase() !== 'RESET'}>
              {resetBusy ? 'جارٍ إعادة الضبط...' : 'تنفيذ إعادة التعيين بالكامل'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
