import React, { useEffect, useRef, useState } from 'react';
import { formatMoney } from '@print-master/shared';
import {
  BarChart3,
  Bell,
  BookOpen,
  Factory,
  HandCoins,
  Keyboard,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Package,
  Palette,
  PhoneCall,
  Printer,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Sliders,
  Sun,
  Type,
  Users,
  Vault,
  Wifi,
  WifiOff,
  Zap,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { apiRequest, downloadBinary, getAuthToken, setAuthToken, syncOfflineQueue } from './lib/api.ts';
import {
  ALL_QUICK_ACTIONS,
  THEME_PALETTES,
  type PaperSize,
  type ThemeId,
  useCustomization,
} from './lib/customization.tsx';
import { DICT } from './lib/i18n.ts';
import { getQueuedMutations } from './offline/offlineStore.ts';
import { DocumentInspectorModal } from './components/DocumentInspectorModal.tsx';
import { PartyStatementModal } from './components/PartyStatementModal.tsx';
import { PrintDocumentModal } from './components/PrintDocumentModal.tsx';
import { Button, Input, Modal, Select } from './components/ui.tsx';
import { AccountingPage } from './pages/AccountingPage.tsx';
import { CollectionsPage } from './pages/CollectionsPage.tsx';
import { CrmPage } from './pages/CrmPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { GovernancePage } from './pages/GovernancePage.tsx';
import { InventoryPage } from './pages/InventoryPage.tsx';
import { LoginPage, type SessionUser } from './pages/LoginPage.tsx';
import { PayrollPage } from './pages/PayrollPage.tsx';
import { ProductionPage } from './pages/ProductionPage.tsx';
import { PurchasingPage } from './pages/PurchasingPage.tsx';
import { ReportsPage, SettingsPage } from './pages/ReportsAndSettingsPages.tsx';
import { SalesPage } from './pages/SalesPage.tsx';
import { TreasuryPage } from './pages/TreasuryPage.tsx';

interface NavItem {
  id: string;
  labelKey: string;
  icon: React.ReactNode;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', labelKey: 'dashboard', icon: <LayoutDashboard className="h-4 w-4" /> },
  { id: 'sales', labelKey: 'sales', icon: <ShoppingCart className="h-4 w-4" /> },
  { id: 'collections', labelKey: 'collections', icon: <HandCoins className="h-4 w-4" /> },
  { id: 'crm', labelKey: 'crm', icon: <Users className="h-4 w-4" /> },
  { id: 'production', labelKey: 'production', icon: <Factory className="h-4 w-4" /> },
  { id: 'purchasing', labelKey: 'purchasing', icon: <Package className="h-4 w-4" /> },
  { id: 'inventory', labelKey: 'inventory', icon: <BookOpen className="h-4 w-4" /> },
  { id: 'treasury', labelKey: 'treasury', icon: <Vault className="h-4 w-4" /> },
  { id: 'payroll', labelKey: 'payroll', icon: <Users className="h-4 w-4" /> },
  { id: 'accounting', labelKey: 'accounting', icon: <BarChart3 className="h-4 w-4" /> },
  { id: 'governance', labelKey: 'governance', icon: <ShieldCheck className="h-4 w-4" /> },
  { id: 'reports', labelKey: 'reports', icon: <BarChart3 className="h-4 w-4" /> },
  { id: 'settings', labelKey: 'settings', icon: <Settings className="h-4 w-4" /> },
];

export default function App() {
  const {
    state,
    updateState,
    updatePrintPrefs,
    setZoom,
    setFontSizePx,
    toggleDark,
    resetDefaults,
    triggerAction,
    openDocPrint,
  } = useCustomization();

  const [user, setUser] = useState<SessionUser | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showCustomizer, setShowCustomizer] = useState(false);

  const [company, setCompany] = useState<Record<string, unknown> | null>(null);
  const [unreadAlerts, setUnreadAlerts] = useState(0);
  const [openNotifs, setOpenNotifs] = useState<
    Array<{
      id: number;
      is_read: number;
      status?: string;
      created_at?: string;
      title: string;
      message: string;
      severity: string;
      entity_type?: string | null;
      entity_id?: number | null;
      doc_no?: string | null;
      party_type?: 'customer' | 'supplier' | null;
      party_id?: number | null;
      party_name?: string | null;
      rep_name?: string | null;
    }>
  >([]);
  const [overdueAlerts, setOverdueAlerts] = useState<
    Array<{ id: number; doc_no: string; customer_id?: number; customer_name: string; customer_phone: string | null; daysOverdue: number; remaining_minor: number }>
  >([]);
  const [notifInspectDoc, setNotifInspectDoc] = useState<{
    docType: string;
    docId: number;
    docNo: string;
    partyKind?: 'customer' | 'supplier';
    partyId?: number;
  } | null>(null);
  const [notifPartyStmt, setNotifPartyStmt] = useState<{ kind: 'customer' | 'supplier'; id: number; name?: string } | null>(null);
  const [showNotifCenter, setShowNotifCenter] = useState(false);
  const [notifTab, setNotifTab] = useState<'overdue' | 'system'>('overdue');
  const [scanningNotifs, setScanningNotifs] = useState(false);

  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [pendingQueueCount, setPendingQueueCount] = useState(0);
  const [toast, setToast] = useState<{ msg: string; type: 'ok' | 'err' } | null>(null);
  const [backingUp, setBackingUp] = useState(false);

  // Global Search
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQ, setSearchQ] = useState('');
  const [searchResults, setSearchResults] = useState<
    Array<{ entityType: string; entityLabel: string; id: number; codeOrDocNo: string; title: string; subtitle: string; amountMinor?: number; route: string }>
  >([]);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Shortcuts & Password modals
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showPwdModal, setShowPwdModal] = useState(false);
  const [pwdForm, setPwdForm] = useState({ currentPassword: '', newPassword: '' });

  const showToast = (msg: string, type: 'ok' | 'err' = 'ok') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 4500);
  };

  const refreshMeta = async () => {
    try {
      const [comp, notifs, overdue] = await Promise.all([
        apiRequest<Record<string, unknown>>('/api/settings'),
        apiRequest<typeof openNotifs>('/api/notifications?status=OPEN'),
        apiRequest<typeof overdueAlerts>('/api/collections/overdue-alerts').catch(() => []),
      ]);
      setCompany(comp);
      setOpenNotifs(notifs);
      setOverdueAlerts(overdue);
      setUnreadAlerts(notifs.filter((n) => n.is_read === 0).length + overdue.length);
    } catch {
      // ignore offline
    }
  };

  useEffect(() => {
    const token = getAuthToken();
    if (!token) {
      setCheckingAuth(false);
      return;
    }
    apiRequest<SessionUser>('/api/auth/me')
      .then((u) => {
        setUser(u);
        void refreshMeta();
      })
      .catch(() => {
        setAuthToken(null);
      })
      .finally(() => setCheckingAuth(false));

    const handleUnauth = () => setUser(null);
    window.addEventListener('pm:unauthorized', handleUnauth);
    return () => window.removeEventListener('pm:unauthorized', handleUnauth);
  }, []);

  useEffect(() => {
    const updateQueueCount = () => {
      void getQueuedMutations().then((q) => setPendingQueueCount(q.length));
    };
    const onOnline = async () => {
      setIsOnline(true);
      const res = await syncOfflineQueue();
      if (res.synced > 0) showToast(`تمت مزامنة ${res.synced} عمليات معلقة تلقائيًا`);
      updateQueueCount();
    };
    const onOffline = () => setIsOnline(false);

    updateQueueCount();
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('pm:queue-updated', updateQueueCount);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('pm:queue-updated', updateQueueCount);
    };
  }, []);

  // Global Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
        setTimeout(() => searchInputRef.current?.focus(), 60);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        toggleDark();
      } else if (e.key === 'F1') {
        e.preventDefault();
        setShowShortcuts((s) => !s);
      } else if (e.altKey && e.key >= '1' && e.key <= '9') {
        const idx = Number(e.key) - 1;
        if (NAV_ITEMS[idx]) {
          e.preventDefault();
          setActiveTab(NAV_ITEMS[idx].id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleDark]);

  useEffect(() => {
    if (!searchOpen) return;
    const t = setTimeout(() => {
      if (!searchQ.trim()) {
        setSearchResults([]);
        return;
      }
      apiRequest<{ results: typeof searchResults }>(`/api/search?q=${encodeURIComponent(searchQ)}`)
        .then((r) => setSearchResults(r.results))
        .catch(() => {});
    }, 200);
    return () => clearTimeout(t);
  }, [searchQ, searchOpen]);

  const handleQuickAction = async (qa: (typeof ALL_QUICK_ACTIONS)[number]) => {
    if (qa.action === 'instant_backup') {
      try {
        setBackingUp(true);
        const res = await apiRequest<{ backupLogId: number; restoreVerified: boolean }>('/api/backups/create', {
          method: 'POST',
          body: { backupType: 'MANUAL' },
        });
        await downloadBinary(
          `/api/backups/${res.backupLogId}/download`,
          `print_master_backup_${new Date().toISOString().slice(0, 10)}.pmerp.bak`
        );
        showToast(
          res.restoreVerified
            ? 'تم إنشاء نسخة احتياطية مشفرة والتحقق من سلامتها وتحميلها إلى جهازك'
            : 'تم إنشاء وتحميل النسخة الاحتياطية بنجاح'
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'فشل إنشاء النسخة الاحتياطية', 'err');
      } finally {
        setBackingUp(false);
      }
      return;
    }
    setActiveTab(qa.tab);
    if (qa.action) triggerAction(qa.action);
  };

  if (checkingAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm font-bold text-slate-600 dark:text-slate-300">
        جاري تهيئة PRINT MASTER ERP...
      </div>
    );
  }

  if (!user) {
    return (
      <LoginPage
        onLoggedIn={(u) => {
          setUser(u);
          void refreshMeta();
        }}
      />
    );
  }

  const t = DICT[state.lang];
  const visibleNav = NAV_ITEMS.filter((n) => !state.hiddenNavIds.includes(n.id));
  const enabledQuickButtons = ALL_QUICK_ACTIONS.filter((a) => state.enabledQuickActions.includes(a.id));
  const logoPath = company?.logo_path ? String(company.logo_path) : '';

  const qaColor: Record<string, string> = {
    primary: 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:text-indigo-200 dark:border-indigo-800',
    emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-200 dark:border-emerald-800',
    amber: 'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-800',
    sky: 'bg-sky-50 text-sky-700 border-sky-200 hover:bg-sky-100 dark:bg-sky-950/60 dark:text-sky-200 dark:border-sky-800',
    violet: 'bg-violet-50 text-violet-700 border-violet-200 hover:bg-violet-100 dark:bg-violet-950/60 dark:text-violet-200 dark:border-violet-800',
  };

  return (
    <div
      className="pm-app-shell flex min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100"
      style={state.zoom < 100 ? { minHeight: `${Math.ceil(10000 / state.zoom)}vh` } : undefined}
    >
      {/* Sidebar — permanently pinned on desktop */}
      <aside
        className={`no-print pm-sidebar fixed inset-y-0 right-0 z-40 flex flex-col border-l border-slate-200 bg-slate-900 text-slate-100 transition-all dark:border-slate-800 lg:sticky lg:top-0 lg:h-screen lg:shrink-0 ${
          mobileMenuOpen ? 'translate-x-0' : 'translate-x-full lg:translate-x-0'
        } ${sidebarCollapsed ? 'w-16' : 'w-60'}`}
      >
        <div className="flex h-16 items-center justify-between gap-2 border-b border-white/10 px-3">
          <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
            {logoPath ? (
              <img
                src={logoPath}
                alt="شعار الشركة"
                className="h-9 w-9 shrink-0 rounded-xl bg-white object-contain p-0.5 shadow"
              />
            ) : (
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white shadow">
                <Printer className="h-5 w-5" />
              </div>
            )}
            {!sidebarCollapsed && (
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-extrabold tracking-wide text-white" title={String(company?.company_name ?? t.brand)}>
                  {String(company?.company_name ?? t.brand)}
                </div>
                <div className="truncate text-[10px] text-slate-300" title={String(company?.press_name ?? 'PRINT MASTER ERP')}>
                  {String(company?.press_name ?? 'PRINT MASTER ERP')}
                </div>
              </div>
            )}
          </div>
          <button
            onClick={() => setSidebarCollapsed((c) => !c)}
            className="hidden rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white lg:block"
            title="طي / توسيع القائمة"
          >
            <Menu className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto p-2">
          {visibleNav.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setActiveTab(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-bold transition ${
                  active
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
                title={t[item.labelKey]}
              >
                <span className="shrink-0">{item.icon}</span>
                {!sidebarCollapsed && <span className="truncate">{t[item.labelKey]}</span>}
              </button>
            );
          })}
        </nav>

        <div className="space-y-1 border-t border-white/10 p-2">
          {!sidebarCollapsed && (
            <button
              onClick={() => setShowCustomizer(true)}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[11px] text-slate-300 hover:bg-white/10 hover:text-white"
            >
              <Sliders className="h-3.5 w-3.5" /> تخصيص النظام والمظهر
            </button>
          )}
          <button
            onClick={async () => {
              await apiRequest('/api/auth/logout', { method: 'POST', body: {} }).catch(() => {});
              setAuthToken(null);
              setUser(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-rose-400 hover:bg-rose-950/50"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            {!sidebarCollapsed && <span>تسجيل الخروج</span>}
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar */}
        <header className="no-print sticky top-0 z-30 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white/95 px-3 py-2 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setMobileMenuOpen((o) => !o)}
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <button
              onClick={() => {
                setSearchOpen(true);
                setTimeout(() => searchInputRef.current?.focus(), 60);
              }}
              className="flex w-48 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-500 hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400 sm:w-64"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="truncate">{t.searchPlaceholder}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Font Size Controls */}
            <div className="hidden sm:flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50/90 px-1.5 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-800/90">
              <Type className="h-3.5 w-3.5 text-indigo-600" />
              <button
                onClick={() => setFontSizePx((state.fontSizePx || 16) - 1)}
                className="rounded px-1 text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-700 font-bold"
                title="تصغير حجم الخط"
              >
                A-
              </button>
              <button
                onClick={() => setFontSizePx(16)}
                className="min-w-[2.1rem] text-center font-mono font-bold text-slate-700 dark:text-slate-200"
                title="إرجاع حجم الخط الافتراضي 16px"
              >
                {state.fontSizePx || 16}px
              </button>
              <button
                onClick={() => setFontSizePx((state.fontSizePx || 16) + 1)}
                className="rounded px-1 text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-700 font-bold"
                title="تكبير حجم الخط"
              >
                A+
              </button>
            </div>

            {/* Zoom Controls */}
            <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50/90 px-1.5 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-800/90">
              <button
                onClick={() => setZoom(state.zoom - 5)}
                className="rounded p-0.5 text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-700"
                title="تصغير زوم الشاشة"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setZoom(100)}
                className="min-w-[2.4rem] text-center font-mono font-bold text-slate-700 dark:text-slate-200"
                title="إرجاع زوم الشاشة 100%"
              >
                {state.zoom}%
              </button>
              <button
                onClick={() => setZoom(state.zoom + 5)}
                className="rounded p-0.5 text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-700"
                title="تكبير زوم الشاشة"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Offline / Sync Pill */}
            <div
              className={`flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-bold ${
                isOnline
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
              }`}
            >
              {isOnline ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
              <span className="hidden xl:inline">{isOnline ? t.online : t.offline}</span>
              {pendingQueueCount > 0 && (
                <button
                  onClick={async () => {
                    const res = await syncOfflineQueue();
                    showToast(`تمت مزامنة ${res.synced}، فشل ${res.failed}`);
                  }}
                  className="mr-1 inline-flex items-center gap-1 rounded bg-indigo-600 px-1.5 py-0.5 text-[10px] text-white"
                >
                  <RefreshCw className="h-2.5 w-2.5" /> {pendingQueueCount}
                </button>
              )}
            </div>

            <button
              onClick={() => setShowCustomizer(true)}
              className="flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              title="الألوان والثيمات والتخصيص الكامل"
            >
              <Palette className="h-3.5 w-3.5 text-indigo-600" />
              <span className="hidden md:inline">تخصيص</span>
            </button>

            <div className="relative">
              <button
                onClick={() => {
                  setNotifTab(overdueAlerts.length > 0 ? 'overdue' : 'system');
                  setShowNotifCenter(true);
                  void refreshMeta();
                }}
                className="relative flex items-center gap-1 rounded-lg border border-slate-200/80 bg-white/70 px-2 py-1.5 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200 dark:hover:bg-slate-800"
                title="فتح مركز الإشعارات والتنبيهات والتحصيلات المتأخرة"
              >
                <Bell className={`h-4 w-4 ${overdueAlerts.length > 0 ? 'text-rose-600 animate-pulse' : ''}`} />
                <span className="hidden lg:inline text-[11px] font-bold">الإشعارات</span>
                {unreadAlerts > 0 && (
                  <span className="flex h-4 min-w-[18px] items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white shadow">
                    {unreadAlerts}
                  </span>
                )}
              </button>
            </div>

            <button
              onClick={() => updateState({ lang: state.lang === 'ar' ? 'en' : 'ar' })}
              className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-bold hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              title="تبديل اللغة"
            >
              {state.lang === 'ar' ? 'EN' : 'عربي'}
            </button>

            <button
              onClick={toggleDark}
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              title="تبديل الوضع الليلي / النهاري (Ctrl+Shift+D)"
            >
              {state.dark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4" />}
            </button>

            <button
              onClick={() => setShowShortcuts(true)}
              className="hidden rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 sm:block"
              title="اختصارات لوحة المفاتيح (F1)"
            >
              <Keyboard className="h-4 w-4" />
            </button>

            <button
              onClick={() => setShowPwdModal(true)}
              className="flex items-center gap-2 rounded-xl border border-slate-200 px-2 py-1 text-right text-xs hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <div className="flex h-6 w-6 items-center justify-center rounded-full bg-indigo-100 font-bold text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                {user.fullName.slice(0, 1)}
              </div>
              <div className="hidden md:block">
                <div className="font-bold leading-tight">{user.fullName}</div>
                <div className="text-[10px] text-slate-500">{user.roleName}</div>
              </div>
            </button>
          </div>
        </header>

        {/* Top Quick Action Ribbon */}
        {state.showQuickBar && enabledQuickButtons.length > 0 && (
          <div className="no-print flex flex-wrap items-center gap-1.5 border-b border-slate-200 bg-slate-100/70 px-3 py-1.5 dark:border-slate-800 dark:bg-slate-900/60">
            <span className="ml-1 inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 dark:text-slate-400">
              <Zap className="h-3.5 w-3.5 text-amber-500" />
              مهام سريعة:
            </span>
            {enabledQuickButtons.map((qa) => (
              <button
                key={qa.id}
                disabled={qa.action === 'instant_backup' && backingUp}
                onClick={() => void handleQuickAction(qa)}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${qaColor[qa.tone]}`}
              >
                {qa.action === 'instant_backup' && backingUp ? 'جاري النسخ...' : qa.label}
              </button>
            ))}
          </div>
        )}

        {toast && (
          <div
            className={`no-print fixed bottom-5 left-5 z-50 rounded-xl px-4 py-3 text-xs font-bold text-white shadow-xl ${
              toast.type === 'err' ? 'bg-rose-600' : 'bg-emerald-600'
            }`}
          >
            {toast.msg}
          </div>
        )}

        <main className="flex-1 p-3 lg:p-5">
          {activeTab === 'dashboard' && <DashboardPage onNavigate={setActiveTab} onToast={showToast} />}
          {activeTab === 'sales' && <SalesPage company={company} onToast={showToast} />}
          {activeTab === 'collections' && <CollectionsPage onToast={showToast} />}
          {activeTab === 'crm' && <CrmPage onToast={showToast} />}
          {activeTab === 'production' && <ProductionPage onToast={showToast} />}
          {activeTab === 'purchasing' && <PurchasingPage onToast={showToast} />}
          {activeTab === 'inventory' && <InventoryPage onToast={showToast} />}
          {activeTab === 'treasury' && <TreasuryPage onToast={showToast} />}
          {activeTab === 'payroll' && <PayrollPage onToast={showToast} />}
          {activeTab === 'accounting' && <AccountingPage onToast={showToast} />}
          {activeTab === 'governance' && <GovernancePage onToast={showToast} />}
          {activeTab === 'reports' && <ReportsPage />}
          {activeTab === 'settings' && <SettingsPage onToast={showToast} onCompanyUpdated={() => void refreshMeta()} />}
        </main>

        <footer className="no-print border-t border-slate-200/80 bg-white/80 px-4 py-2 text-center text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-400">
          من تصميم م حمزاوي{' '}
          <a
            href="https://wa.me/201092610862"
            target="_blank"
            rel="noopener noreferrer"
            dir="ltr"
            className="font-mono font-bold text-indigo-600 hover:underline dark:text-indigo-400"
          >
            01092610862
          </a>
        </footer>
      </div>

      {/* Isolated Print Preview & Document Modal */}
      <PrintDocumentModal company={company} />

      {/* Global Search Modal */}
      <Modal open={searchOpen} onClose={() => setSearchOpen(false)} title="البحث الشامل في النظام (Ctrl+K)" size="lg">
        <div className="space-y-3">
          <input
            ref={searchInputRef}
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            placeholder="ابحث باسم العميل، المورد، الكود، رقم الفاتورة، أمر التشغيل، سند القبض..."
            className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800"
          />
          <div className="max-h-96 divide-y overflow-y-auto dark:divide-slate-800">
            {searchResults.map((r, i) => (
              <button
                key={i}
                onClick={() => {
                  setActiveTab(r.route);
                  setSearchOpen(false);
                }}
                className="flex w-full items-center justify-between px-3 py-2.5 text-right text-xs hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <div>
                  <span className="ml-2 rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                    {r.entityLabel}
                  </span>
                  <span className="font-bold">{r.title}</span>
                  <span className="mr-2 font-mono text-slate-500">({r.codeOrDocNo})</span>
                </div>
                {r.amountMinor !== undefined && <span className="font-bold">{formatMoney(r.amountMinor)}</span>}
              </button>
            ))}
            {searchQ.trim() && searchResults.length === 0 && (
              <p className="py-6 text-center text-xs text-slate-400">لا توجد نتائج مطابقة</p>
            )}
          </div>
        </div>
      </Modal>

      {/* Full Customization Modal */}
      <Modal open={showCustomizer} onClose={() => setShowCustomizer(false)} title="تخصيص البرنامج والمظهر والطباعة" size="xl">
        <div className="space-y-6 text-xs">
          {/* Themes & Dark Mode */}
          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border p-4 dark:border-slate-800 space-y-3">
              <h4 className="font-bold text-sm">الألوان والثيمات</h4>
              <div className="grid grid-cols-2 gap-2">
                {THEME_PALETTES.map((th) => (
                  <button
                    key={th.id}
                    onClick={() => updateState({ themeId: th.id as ThemeId })}
                    className={`flex items-center gap-2 rounded-lg border p-2 text-right font-bold transition ${
                      state.themeId === th.id
                        ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/50'
                        : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span className="h-5 w-5 rounded-full border border-white/40 shadow" style={{ backgroundColor: th.swatch }} />
                    <span>{th.name}</span>
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between border-t pt-3 dark:border-slate-800">
                <span className="font-bold">الوضع النهاري / الليلي:</span>
                <Button size="sm" variant="secondary" onClick={toggleDark}>
                  {state.dark ? <><Sun className="h-3.5 w-3.5 text-amber-400" /> التحويل للنهاري</> : <><Moon className="h-3.5 w-3.5" /> التحويل لليلي</>}
                </Button>
              </div>
            </div>

            {/* Zoom, Font Scaling & Density */}
            <div className="rounded-xl border p-4 dark:border-slate-800 space-y-3">
              <h4 className="font-bold text-sm">حجم الخط وزوم الشاشة وكثافة الجداول</h4>
              <div>
                <div className="mb-1 flex justify-between font-bold">
                  <span>حجم خط البرنامج (للقراءة المريحة):</span>
                  <span className="font-mono text-indigo-600">{state.fontSizePx || 16}px</span>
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
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {[14, 15, 16, 18, 20, 22].map((px) => (
                    <button
                      key={px}
                      onClick={() => setFontSizePx(px)}
                      className={`rounded border px-2 py-0.5 font-mono font-bold ${
                        (state.fontSizePx || 16) === px
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      {px}px
                    </button>
                  ))}
                </div>
              </div>
              <div className="border-t pt-2.5 dark:border-slate-800">
                <div className="mb-1 flex justify-between font-bold">
                  <span>زوم الشاشة الكلي (لمقاس شاشة العميل):</span>
                  <span className="font-mono text-indigo-600">{state.zoom}%</span>
                </div>
                <input
                  type="range"
                  min={70}
                  max={140}
                  step={5}
                  value={state.zoom}
                  onChange={(e) => setZoom(Number(e.target.value))}
                  className="w-full"
                />
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {[80, 90, 100, 110, 125].map((z) => (
                    <button
                      key={z}
                      onClick={() => setZoom(z)}
                      className={`rounded border px-2 py-0.5 font-mono font-bold ${
                        state.zoom === z ? 'bg-indigo-600 text-white border-indigo-600' : 'border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      {z}%
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center justify-between border-t pt-2.5 dark:border-slate-800">
                <span className="font-bold">كثافة الجداول (لإظهار كل الأعمدة):</span>
                <div className="flex gap-1">
                  <Button
                    size="sm"
                    variant={state.tableDensity === 'comfortable' ? 'primary' : 'secondary'}
                    onClick={() => updateState({ tableDensity: 'comfortable' })}
                  >
                    مريح
                  </Button>
                  <Button
                    size="sm"
                    variant={state.tableDensity === 'compact' ? 'primary' : 'secondary'}
                    onClick={() => updateState({ tableDensity: 'compact' })}
                  >
                    مدمج
                  </Button>
                </div>
              </div>
            </div>
          </div>

          {/* Quick Bar & Print Defaults */}
          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border p-4 dark:border-slate-800 space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="font-bold text-sm">شريط الأزرار السريعة بالأعلى</h4>
                <label className="flex items-center gap-1 font-bold">
                  <input
                    type="checkbox"
                    checked={state.showQuickBar}
                    onChange={(e) => updateState({ showQuickBar: e.target.checked })}
                  />
                  إظهار الشريط
                </label>
              </div>
              <div className="grid grid-cols-2 gap-1.5 pt-1">
                {ALL_QUICK_ACTIONS.map((qa) => (
                  <label key={qa.id} className="flex items-center gap-2 rounded border p-1.5 dark:border-slate-800">
                    <input
                      type="checkbox"
                      checked={state.enabledQuickActions.includes(qa.id)}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? [...state.enabledQuickActions, qa.id]
                          : state.enabledQuickActions.filter((x) => x !== qa.id);
                        updateState({ enabledQuickActions: next });
                      }}
                    />
                    <span>{qa.label}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="rounded-xl border p-4 dark:border-slate-800 space-y-2">
              <h4 className="font-bold text-sm">تخصيص ترويسة وورق الطباعة الافتراضي</h4>
              <Select
                label="مقاس الورق الافتراضي"
                value={state.printPrefs.defaultPaper}
                onChange={(e) => updatePrintPrefs({ defaultPaper: e.target.value as PaperSize })}
              >
                <option value="A4">A4 رسمي</option>
                <option value="A5">A5 نصف صفحة</option>
                <option value="THERMAL">إيصال حراري 80mm</option>
              </Select>
              <div className="grid grid-cols-2 gap-2 pt-1">
                <label className="flex items-center gap-2"><input type="checkbox" checked={state.printPrefs.showLogo} onChange={(e) => updatePrintPrefs({ showLogo: e.target.checked })} /> إظهار اللوجو</label>
                <label className="flex items-center gap-2"><input type="checkbox" checked={state.printPrefs.showTaxNo} onChange={(e) => updatePrintPrefs({ showTaxNo: e.target.checked })} /> الرقم الضريبي والسجل</label>
                <label className="flex items-center gap-2"><input type="checkbox" checked={state.printPrefs.showTafqeet} onChange={(e) => updatePrintPrefs({ showTafqeet: e.target.checked })} /> التفقيط العربي للمبالغ</label>
                <label className="flex items-center gap-2"><input type="checkbox" checked={state.printPrefs.showSignatures} onChange={(e) => updatePrintPrefs({ showSignatures: e.target.checked })} /> مربعات التوقيعات</label>
              </div>
              <Input
                label="نص تذييل الفواتير والمستندات"
                value={state.printPrefs.footerNote}
                onChange={(e) => updatePrintPrefs({ footerNote: e.target.value })}
              />
            </div>
          </div>

          {/* Sidebar Nav Customization */}
          <div className="rounded-xl border p-4 dark:border-slate-800">
            <h4 className="mb-2 font-bold text-sm">أقسام القائمة الجانبية</h4>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 md:grid-cols-4">
              {NAV_ITEMS.map((item) => (
                <label key={item.id} className="flex items-center gap-2 rounded border p-2 dark:border-slate-800">
                  <input
                    type="checkbox"
                    checked={!state.hiddenNavIds.includes(item.id)}
                    onChange={(e) => {
                      const next = e.target.checked
                        ? state.hiddenNavIds.filter((x) => x !== item.id)
                        : [...state.hiddenNavIds, item.id];
                      updateState({ hiddenNavIds: next });
                    }}
                  />
                  <span>{t[item.labelKey]}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="flex justify-between">
            <Button variant="secondary" onClick={resetDefaults}>استعادة الإعدادات الافتراضية</Button>
            <Button onClick={() => setShowCustomizer(false)}>إغلاق</Button>
          </div>
        </div>
      </Modal>

      {/* Full Notification Center Modal */}
      <Modal
        open={showNotifCenter}
        onClose={() => setShowNotifCenter(false)}
        title="مركز الإشعارات والتنبيهات والتحصيلات المتأخرة"
        size="xl"
      >
        <div className="space-y-4 text-xs">
          {/* Summary Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-800/60">
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setNotifTab('overdue')}
                className={`rounded-lg px-3 py-1.5 font-bold transition ${
                  notifTab === 'overdue'
                    ? 'bg-rose-600 text-white shadow-sm'
                    : 'bg-white text-slate-700 border border-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-700'
                }`}
              >
                فواتير متأخرة التحصيل ({overdueAlerts.length})
              </button>
              <button
                onClick={() => setNotifTab('system')}
                className={`rounded-lg px-3 py-1.5 font-bold transition ${
                  notifTab === 'system'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-white text-slate-700 border border-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-700'
                }`}
              >
                إشعارات وتنبيهات التشغيل ({openNotifs.length})
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant="secondary"
                disabled={scanningNotifs}
                onClick={async () => {
                  try {
                    setScanningNotifs(true);
                    await apiRequest('/api/notifications/scan', { method: 'POST', body: {} });
                    await refreshMeta();
                    showToast('تم فحص وتحديث كافة تنبيهات النظام والتحصيلات المتأخرة');
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : 'تعذر فحص التنبيهات', 'err');
                  } finally {
                    setScanningNotifs(false);
                  }
                }}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${scanningNotifs ? 'animate-spin' : ''}`} />
                فحص تنبيهات جديدة الآن
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setShowNotifCenter(false);
                  setActiveTab('governance');
                }}
              >
                فتح مركز الرقابة الكامل
              </Button>
            </div>
          </div>

          {notifTab === 'overdue' && (
            <div className="space-y-2.5">
              {overdueAlerts.length === 0 ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-6 text-center font-bold text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300">
                  ممتاز! لا توجد أي فواتير مبيعات متأخرة عن ميعاد استحقاقها حاليًا.
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between rounded-lg bg-rose-50 px-3 py-2 font-bold text-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
                    <span>إجمالي المديونيات المتأخرة المستحقة للتحصيل الفوري:</span>
                    <span className="font-mono text-sm">
                      {formatMoney(overdueAlerts.reduce((s, x) => s + Number(x.remaining_minor || 0), 0))}
                    </span>
                  </div>
                  <div className="max-h-96 space-y-2 overflow-y-auto">
                    {overdueAlerts.map((oa) => (
                      <div
                        key={oa.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-white p-3 shadow-sm dark:border-rose-900/60 dark:bg-slate-900"
                      >
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            {oa.customer_id ? (
                              <button
                                onClick={() => {
                                  setShowNotifCenter(false);
                                  setNotifPartyStmt({ kind: 'customer', id: Number(oa.customer_id), name: oa.customer_name });
                                }}
                                className="font-extrabold text-sm text-indigo-700 hover:underline dark:text-indigo-300"
                                title="اضغط لعرض كشف حساب العميل التفصيلي"
                              >
                                {oa.customer_name}
                              </button>
                            ) : (
                              <span className="font-extrabold text-sm text-slate-900 dark:text-white">{oa.customer_name}</span>
                            )}
                            <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-extrabold text-rose-700 dark:bg-rose-950 dark:text-rose-300">
                              متأخر {oa.daysOverdue} يوم
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-600 dark:text-slate-300">
                            رقم الفاتورة:{' '}
                            <button
                              onClick={() => {
                                setShowNotifCenter(false);
                                setNotifInspectDoc({
                                  docType: 'SALES_INVOICE',
                                  docId: oa.id,
                                  docNo: oa.doc_no,
                                  partyKind: oa.customer_id ? 'customer' : undefined,
                                  partyId: oa.customer_id ? Number(oa.customer_id) : undefined,
                                });
                              }}
                              className="font-mono font-bold text-sky-600 hover:underline dark:text-sky-400"
                              title="اضغط لعرض الفاتورة"
                            >
                              {oa.doc_no}
                            </button>{' '}
                            • الرصيد المتبقي:{' '}
                            <strong className="font-mono text-rose-700 dark:text-rose-300">{formatMoney(oa.remaining_minor)}</strong>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {oa.customer_phone && (
                            <a
                              href={`tel:${oa.customer_phone}`}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-[11px] font-bold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              <PhoneCall className="h-3.5 w-3.5 text-emerald-600" />
                              {oa.customer_phone}
                            </a>
                          )}
                          {oa.customer_id && (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => {
                                setShowNotifCenter(false);
                                setNotifPartyStmt({ kind: 'customer', id: Number(oa.customer_id), name: oa.customer_name });
                              }}
                            >
                              كشف الحساب
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              setShowNotifCenter(false);
                              setNotifInspectDoc({
                                docType: 'SALES_INVOICE',
                                docId: oa.id,
                                docNo: oa.doc_no,
                                partyKind: oa.customer_id ? 'customer' : undefined,
                                partyId: oa.customer_id ? Number(oa.customer_id) : undefined,
                              });
                            }}
                          >
                            <Printer className="h-3.5 w-3.5" /> عرض الفاتورة
                          </Button>
                          <Button
                            size="sm"
                            variant="emerald"
                            onClick={() => {
                              setShowNotifCenter(false);
                              setActiveTab('collections');
                              triggerAction('new_receipt');
                            }}
                          >
                            <HandCoins className="h-3.5 w-3.5" /> تحصيل الآن
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {notifTab === 'system' && (
            <div className="max-h-96 space-y-2 overflow-y-auto">
              {openNotifs.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center font-bold text-slate-500 dark:border-slate-800 dark:bg-slate-800/40">
                  لا توجد إشعارات تشغيلية مفتوحة حاليًا. اضغط &quot;فحص تنبيهات جديدة الآن&quot; للتحديث.
                </div>
              ) : (
                openNotifs.map((n) => (
                  <div
                    key={n.id}
                    className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 ${
                      n.is_read === 0
                        ? 'border-indigo-200 bg-indigo-50/50 dark:border-indigo-900/60 dark:bg-indigo-950/25'
                        : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-extrabold ${
                            n.severity === 'CRITICAL'
                              ? 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300'
                              : n.severity === 'WARNING'
                              ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                              : 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300'
                          }`}
                        >
                          {n.severity === 'CRITICAL' ? 'هام جدًا' : n.severity === 'WARNING' ? 'تنبيه' : 'معلومة'}
                        </span>
                        <span className="font-extrabold text-slate-900 dark:text-white">{n.title}</span>
                      </div>
                      <div className="text-[11px] text-slate-600 dark:text-slate-300">{n.message}</div>
                      {(n.doc_no || n.party_name || n.rep_name) && (
                        <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px]">
                          {n.doc_no && n.entity_type && n.entity_id && (
                            <button
                              onClick={() => {
                                setShowNotifCenter(false);
                                setNotifInspectDoc({
                                  docType: String(n.entity_type),
                                  docId: Number(n.entity_id),
                                  docNo: String(n.doc_no),
                                  partyKind: n.party_type ?? undefined,
                                  partyId: n.party_id ? Number(n.party_id) : undefined,
                                });
                              }}
                              className="inline-flex items-center gap-1 rounded-md bg-sky-50 px-2 py-0.5 font-mono font-bold text-sky-700 hover:bg-sky-100 dark:bg-sky-950/60 dark:text-sky-300"
                              title="اضغط لعرض المستند"
                            >
                              المستند: {n.doc_no}
                            </button>
                          )}
                          {n.party_name && n.party_type && n.party_id && (
                            <button
                              onClick={() => {
                                setShowNotifCenter(false);
                                setNotifPartyStmt({
                                  kind: n.party_type!,
                                  id: Number(n.party_id),
                                  name: n.party_name ?? undefined,
                                });
                              }}
                              className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2 py-0.5 font-bold text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:text-indigo-300"
                              title="اضغط لعرض كشف الحساب التفصيلي"
                            >
                              {n.party_type === 'supplier' ? 'المورد:' : 'العميل:'} {n.party_name}
                            </button>
                          )}
                          {n.rep_name && (
                            <span className="rounded-md bg-amber-50 px-2 py-0.5 font-bold text-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
                              المندوب: {n.rep_name}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {n.is_read === 0 && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={async () => {
                            await apiRequest(`/api/notifications/${n.id}/read`, { method: 'POST', body: {} });
                            await refreshMeta();
                          }}
                        >
                          كمقروء
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="emerald"
                        onClick={async () => {
                          await apiRequest(`/api/notifications/${n.id}/resolve`, { method: 'POST', body: {} });
                          await refreshMeta();
                          showToast('تم إغلاق التنبيه بنجاح');
                        }}
                      >
                        تمت المعالجة ✓
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </Modal>

      {/* Keyboard Shortcuts */}
      <Modal open={showShortcuts} onClose={() => setShowShortcuts(false)} title="اختصارات لوحة المفاتيح" size="md">
        <div className="space-y-2 text-xs">
          <div className="flex justify-between border-b py-1.5 dark:border-slate-800"><span>فتح البحث الشامل</span><kbd className="rounded bg-slate-200 px-2 py-0.5 dark:bg-slate-800">Ctrl + K</kbd></div>
          <div className="flex justify-between border-b py-1.5 dark:border-slate-800"><span>تبديل Dark / Light Mode</span><kbd className="rounded bg-slate-200 px-2 py-0.5 dark:bg-slate-800">Ctrl + Shift + D</kbd></div>
          <div className="flex justify-between border-b py-1.5 dark:border-slate-800"><span>التنقل السريع بين الأقسام</span><kbd className="rounded bg-slate-200 px-2 py-0.5 dark:bg-slate-800">Alt + 1..9</kbd></div>
          <div className="flex justify-between py-1.5"><span>فتح قائمة الاختصارات</span><kbd className="rounded bg-slate-200 px-2 py-0.5 dark:bg-slate-800">F1</kbd></div>
        </div>
      </Modal>

      {/* Change Password */}
      <Modal open={showPwdModal} onClose={() => setShowPwdModal(false)} title="تغيير كلمة المرور" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await apiRequest('/api/auth/change-password', { method: 'POST', body: pwdForm });
              showToast('تم تغيير كلمة المرور بنجاح');
              setShowPwdModal(false);
              setPwdForm({ currentPassword: '', newPassword: '' });
            } catch (err) {
              showToast(err instanceof Error ? err.message : 'فشل التغيير', 'err');
            }
          }}
          className="space-y-3"
        >
          <Input label="كلمة المرور الحالية" type="password" value={pwdForm.currentPassword} onChange={(e) => setPwdForm({ ...pwdForm, currentPassword: e.target.value })} required />
          <Input label="كلمة المرور الجديدة" type="password" value={pwdForm.newPassword} onChange={(e) => setPwdForm({ ...pwdForm, newPassword: e.target.value })} required />
          <div className="flex justify-end"><Button type="submit">حفظ كلمة المرور</Button></div>
        </form>
      </Modal>
      {/* Notification Quick Document View & Party Statement Modals */}
      <DocumentInspectorModal
        target={notifInspectDoc}
        onClose={() => setNotifInspectDoc(null)}
        onOpenParty={(kind, id, name) => {
          setNotifInspectDoc(null);
          setNotifPartyStmt({ kind, id, name });
        }}
      />
      <PartyStatementModal
        target={notifPartyStmt}
        onClose={() => setNotifPartyStmt(null)}
        onOpenDoc={(docType, docId, docNo) => {
          setNotifPartyStmt(null);
          setNotifInspectDoc({ docType, docId, docNo });
        }}
      />
    </div>
  );
}
