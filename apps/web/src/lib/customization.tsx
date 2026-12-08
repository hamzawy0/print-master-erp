import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { type AppLang } from './i18n.ts';

export type ThemeId = 'aeroglass' | 'indigo' | 'emerald' | 'ocean' | 'amber' | 'violet' | 'obsidian';
export type TableDensity = 'comfortable' | 'compact';
export type PaperSize = 'A4' | 'A5' | 'THERMAL';

export interface ThemePalette {
  id: ThemeId;
  name: string;
  swatch: string;
  accent: string;
  accentHover: string;
  accentSoft: string;
  accentText: string;
  accentRing: string;
  sidebarBg: string;
}

export const THEME_PALETTES: ThemePalette[] = [
  {
    id: 'aeroglass',
    name: 'إيروجلاس زجاجي (AeroGlass)',
    swatch: '#0ea5e9',
    accent: '#0284c7',
    accentHover: '#0369a1',
    accentSoft: 'rgba(14, 165, 233, 0.14)',
    accentText: '#0369a1',
    accentRing: 'rgba(14, 165, 233, 0.34)',
    sidebarBg: 'rgba(15, 23, 42, 0.84)',
  },
  {
    id: 'indigo',
    name: 'نيلي مؤسسي',
    swatch: '#4f46e5',
    accent: '#4f46e5',
    accentHover: '#4338ca',
    accentSoft: '#eef2ff',
    accentText: '#4338ca',
    accentRing: 'rgba(79, 70, 229, 0.28)',
    sidebarBg: '#0f172a',
  },
  {
    id: 'emerald',
    name: 'زمردي طبيعي',
    swatch: '#059669',
    accent: '#059669',
    accentHover: '#047857',
    accentSoft: '#ecfdf5',
    accentText: '#047857',
    accentRing: 'rgba(5, 150, 105, 0.28)',
    sidebarBg: '#06281e',
  },
  {
    id: 'ocean',
    name: 'أزرق محيطي',
    swatch: '#0284c7',
    accent: '#0284c7',
    accentHover: '#0369a1',
    accentSoft: '#f0f9ff',
    accentText: '#0369a1',
    accentRing: 'rgba(2, 132, 199, 0.28)',
    sidebarBg: '#0b1e33',
  },
  {
    id: 'amber',
    name: 'عنبر ذهبي',
    swatch: '#d97706',
    accent: '#d97706',
    accentHover: '#b45309',
    accentSoft: '#fffbeb',
    accentText: '#b45309',
    accentRing: 'rgba(217, 119, 6, 0.28)',
    sidebarBg: '#1c140d',
  },
  {
    id: 'violet',
    name: 'بنفسجي ملكي',
    swatch: '#7c3aed',
    accent: '#7c3aed',
    accentHover: '#6d28d9',
    accentSoft: '#f5f3ff',
    accentText: '#6d28d9',
    accentRing: 'rgba(124, 58, 237, 0.28)',
    sidebarBg: '#1b1033',
  },
  {
    id: 'obsidian',
    name: 'تنفيذي داكن',
    swatch: '#334155',
    accent: '#334155',
    accentHover: '#1e293b',
    accentSoft: '#f1f5f9',
    accentText: '#1e293b',
    accentRing: 'rgba(51, 65, 85, 0.28)',
    sidebarBg: '#090d16',
  },
];

export interface QuickActionDef {
  id: string;
  label: string;
  tab: string;
  action?: string;
  tone: 'primary' | 'emerald' | 'sky' | 'amber' | 'violet';
}

export const ALL_QUICK_ACTIONS: QuickActionDef[] = [
  { id: 'qa_sales_invoice', label: '+ فاتورة مبيعات', tab: 'sales', action: 'new_sales_invoice', tone: 'primary' },
  { id: 'qa_new_book', label: '+ كتاب جديد', tab: 'inventory', action: 'new_book', tone: 'violet' },
  { id: 'qa_new_item', label: '+ صنف جديد', tab: 'inventory', action: 'new_item', tone: 'sky' },
  { id: 'qa_sales_return', label: 'مرتجع مبيعات', tab: 'sales', action: 'new_sales_return', tone: 'amber' },
  { id: 'qa_receipt', label: '+ سند قبض', tab: 'collections', action: 'new_receipt', tone: 'emerald' },
  { id: 'qa_payment', label: '+ سند صرف', tab: 'treasury', action: 'new_payment', tone: 'amber' },
  { id: 'qa_stock_tx', label: '+ إذن مخزني', tab: 'inventory', action: 'new_stock_tx', tone: 'sky' },
  { id: 'qa_purchase', label: '+ فاتورة مشتريات', tab: 'purchasing', action: 'new_purchase', tone: 'violet' },
  { id: 'qa_production', label: '+ أمر تشغيل', tab: 'production', action: 'new_production', tone: 'sky' },
  { id: 'qa_paper_calc', label: 'حاسبة الورق', tab: 'production', action: 'open_calculator', tone: 'emerald' },
  { id: 'qa_movements', label: 'سجل الحركات', tab: 'reports', action: 'open_movements', tone: 'primary' },
  { id: 'qa_backup', label: 'نسخة احتياطية', tab: 'settings', action: 'instant_backup', tone: 'emerald' },
];

export interface PrintPreferences {
  defaultPaper: PaperSize;
  showLogo: boolean;
  showTaxNo: boolean;
  showTafqeet: boolean;
  showSignatures: boolean;
  headerNote: string;
  footerNote: string;
}

export interface CustomizationState {
  themeId: ThemeId;
  dark: boolean;
  zoom: number;
  fontSizePx: number;
  tableDensity: TableDensity;
  lang: AppLang;
  showQuickBar: boolean;
  enabledQuickActions: string[];
  hiddenNavIds: string[];
  printPrefs: PrintPreferences;
}

const DEFAULT_STATE: CustomizationState = {
  themeId: 'aeroglass',
  dark: false,
  zoom: 100,
  fontSizePx: 16,
  tableDensity: 'comfortable',
  lang: 'ar',
  showQuickBar: true,
  enabledQuickActions: ALL_QUICK_ACTIONS.map((a) => a.id),
  hiddenNavIds: [],
  printPrefs: {
    defaultPaper: 'A4',
    showLogo: true,
    showTaxNo: true,
    showTafqeet: true,
    showSignatures: true,
    headerNote: '',
    footerNote: 'تحرر هذا المستند إلكترونيًا عبر نظام PRINT MASTER ERP ويُعتد به رسميًا.',
  },
};

export interface ReportPrintPayload {
  title: string;
  subtitle?: string;
  period?: string;
  columns: Array<{ label: string }>;
  rows: Array<Array<string | number>>;
  summary?: Array<{ label: string; value: string }>;
  /** multi-section reports (customer 360, rep full report, executive summary...) */
  sections?: Array<{
    title: string;
    columns: Array<{ label: string }>;
    rows: Array<Array<string | number>>;
    totals?: Array<string | number>;
  }>;
}

export type PrintModalRequest =
  | { kind: 'DOC'; docType: string; docId: number }
  | { kind: 'REPORT'; report: ReportPrintPayload }
  | null;

interface CustomizationContextValue {
  state: CustomizationState;
  palette: ThemePalette;
  updateState: (patch: Partial<CustomizationState>) => void;
  updatePrintPrefs: (patch: Partial<PrintPreferences>) => void;
  setZoom: (z: number) => void;
  setFontSizePx: (px: number) => void;
  toggleDark: () => void;
  resetDefaults: () => void;
  pendingAction: string | null;
  triggerAction: (actionId: string) => void;
  consumePendingAction: (actionId: string) => boolean;
  printRequest: PrintModalRequest;
  openDocPrint: (docType: string, docId: number) => void;
  openReportPrint: (report: ReportPrintPayload) => void;
  closePrint: () => void;
}

const STORAGE_KEY = 'pm_customization_v2';
const LEGACY_STORAGE_KEY = 'pm_customization_v1';
const CustomizationContext = createContext<CustomizationContextValue | null>(null);

function loadInitialState(): CustomizationState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    const legacyDark = localStorage.getItem('pm_theme') === 'dark';
    const legacyHidden = JSON.parse(localStorage.getItem('pm_hidden_nav') || '[]');
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CustomizationState>;
      const mergedQuick = Array.isArray(parsed.enabledQuickActions)
        ? Array.from(new Set([...parsed.enabledQuickActions, 'qa_new_book', 'qa_new_item']))
        : DEFAULT_STATE.enabledQuickActions;
      return {
        ...DEFAULT_STATE,
        ...parsed,
        enabledQuickActions: mergedQuick,
        fontSizePx: typeof parsed.fontSizePx === 'number' ? parsed.fontSizePx : DEFAULT_STATE.fontSizePx,
        printPrefs: { ...DEFAULT_STATE.printPrefs, ...(parsed.printPrefs ?? {}) },
      };
    }
    if (legacyRaw) {
      const parsed = JSON.parse(legacyRaw) as Partial<CustomizationState>;
      return {
        ...DEFAULT_STATE,
        ...parsed,
        themeId: parsed.themeId && parsed.themeId !== 'indigo' ? parsed.themeId : 'aeroglass',
        fontSizePx: DEFAULT_STATE.fontSizePx,
        printPrefs: { ...DEFAULT_STATE.printPrefs, ...(parsed.printPrefs ?? {}) },
      };
    }
    return {
      ...DEFAULT_STATE,
      dark: legacyDark,
      hiddenNavIds: Array.isArray(legacyHidden) ? legacyHidden : [],
    };
  } catch {
    return DEFAULT_STATE;
  }
}

export function CustomizationProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<CustomizationState>(loadInitialState);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [printRequest, setPrintRequest] = useState<PrintModalRequest>(null);

  const palette = useMemo(
    () => THEME_PALETTES.find((t) => t.id === state.themeId) ?? THEME_PALETTES[0],
    [state.themeId]
  );

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    localStorage.setItem('pm_theme', state.dark ? 'dark' : 'light');
    localStorage.setItem('pm_hidden_nav', JSON.stringify(state.hiddenNavIds));

    const root = document.documentElement;
    root.classList.toggle('dark', state.dark);
    root.dir = state.lang === 'ar' ? 'rtl' : 'ltr';
    root.lang = state.lang;
    root.setAttribute('data-theme', state.themeId);
    root.style.fontSize = `${state.fontSizePx || 16}px`;
    const bodyStyle = document.body.style as unknown as { zoom?: string };
    bodyStyle.zoom = `${state.zoom}%`;
    root.style.setProperty('--pm-accent', palette.accent);
    root.style.setProperty('--pm-accent-hover', palette.accentHover);
    root.style.setProperty('--pm-accent-soft', palette.accentSoft);
    root.style.setProperty('--pm-accent-text', palette.accentText);
    root.style.setProperty('--pm-accent-ring', palette.accentRing);
    root.style.setProperty('--pm-sidebar', palette.sidebarBg);
  }, [state, palette]);

  const updateState = (patch: Partial<CustomizationState>) =>
    setState((prev) => ({ ...prev, ...patch }));

  const updatePrintPrefs = (patch: Partial<PrintPreferences>) =>
    setState((prev) => ({ ...prev, printPrefs: { ...prev.printPrefs, ...patch } }));

  const setZoom = (z: number) =>
    setState((prev) => ({ ...prev, zoom: Math.min(150, Math.max(70, Math.round(z))) }));

  const setFontSizePx = (px: number) =>
    setState((prev) => ({ ...prev, fontSizePx: Math.min(22, Math.max(13, Math.round(px))) }));

  const toggleDark = () => setState((prev) => ({ ...prev, dark: !prev.dark }));

  const resetDefaults = () => setState(DEFAULT_STATE);

  const triggerAction = (actionId: string) => setPendingAction(actionId);

  const consumePendingAction = (actionId: string): boolean => {
    if (pendingAction === actionId) {
      setPendingAction(null);
      return true;
    }
    return false;
  };

  return (
    <CustomizationContext.Provider
      value={{
        state,
        palette,
        updateState,
        updatePrintPrefs,
        setZoom,
        setFontSizePx,
        toggleDark,
        resetDefaults,
        pendingAction,
        triggerAction,
        consumePendingAction,
        printRequest,
        openDocPrint: (docType, docId) => setPrintRequest({ kind: 'DOC', docType, docId }),
        openReportPrint: (report) => setPrintRequest({ kind: 'REPORT', report }),
        closePrint: () => setPrintRequest(null),
      }}
    >
      {children}
    </CustomizationContext.Provider>
  );
}

export function useCustomization(): CustomizationContextValue {
  const ctx = useContext(CustomizationContext);
  if (!ctx) throw new Error('useCustomization must be used inside CustomizationProvider');
  return ctx;
}
