import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

// Global modal Escape stack so pressing Esc always closes the topmost open modal
const modalEscapeStack: Array<() => void> = [];
let escListenerAttached = false;

function ensureEscListener() {
  if (escListenerAttached || typeof window === 'undefined') return;
  escListenerAttached = true;
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modalEscapeStack.length > 0) {
      e.preventDefault();
      const topClose = modalEscapeStack[modalEscapeStack.length - 1];
      topClose();
    }
  });
}

export function useModalEscape(open: boolean, onClose: () => void) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    ensureEscListener();
    const handler = () => closeRef.current();
    modalEscapeStack.push(handler);
    return () => {
      const idx = modalEscapeStack.lastIndexOf(handler);
      if (idx >= 0) modalEscapeStack.splice(idx, 1);
    };
  }, [open]);
}

export function Card({
  title,
  subtitle,
  actions,
  children,
  className = '',
}: {
  title?: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`rounded-xl border border-slate-200/90 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900 ${className}`}
    >
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800">
          <div>
            {title && <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">{title}</h3>}
            {subtitle && <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className="p-5">{children}</div>
    </div>
  );
}

export function StatCard({
  label,
  value,
  hint,
  icon,
  tone = 'slate',
}: {
  label: string;
  value: string;
  hint?: string;
  icon?: React.ReactNode;
  tone?: 'slate' | 'emerald' | 'amber' | 'rose' | 'indigo' | 'sky';
}) {
  const toneRing: Record<string, string> = {
    slate: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    emerald: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
    amber: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
    rose: 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
    indigo: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300',
    sky: 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300',
  };
  return (
    <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-sm transition hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</p>
          <p className="mt-1.5 text-xl font-extrabold tracking-tight text-slate-900 dark:text-white">{value}</p>
          {hint && <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{hint}</p>}
        </div>
        {icon && <div className={`rounded-lg p-2.5 ${toneRing[tone]}`}>{icon}</div>}
      </div>
    </div>
  );
}

export function Badge({
  children,
  tone = 'slate',
}: {
  children: React.ReactNode;
  tone?: 'slate' | 'emerald' | 'amber' | 'rose' | 'sky' | 'indigo';
}) {
  const styles: Record<string, string> = {
    slate: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    emerald: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
    amber: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
    rose: 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300',
    sky: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300',
    indigo: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300',
  };
  return (
    <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold ${styles[tone]}`}>
      {children}
    </span>
  );
}

export function StatusBadge({ status }: { status?: string | null }) {
  const s = (status ?? '').toUpperCase();
  const map: Record<string, { label: string; tone: 'slate' | 'emerald' | 'amber' | 'rose' | 'sky' | 'indigo' }> = {
    POSTED: { label: 'مرحل', tone: 'emerald' },
    APPROVED: { label: 'معتمد', tone: 'sky' },
    APPROVED_MATCHED: { label: 'مطابق ومعتمد', tone: 'emerald' },
    COMPLETED: { label: 'مكتمل', tone: 'emerald' },
    ACTIVE: { label: 'نشط', tone: 'emerald' },
    PASS: { label: 'ناجح', tone: 'emerald' },
    PAID: { label: 'مدفوع', tone: 'emerald' },
    RESTORE_VERIFIED: { label: 'موثق ومفحوص', tone: 'emerald' },
    DELIVERED: { label: 'تم التسليم', tone: 'emerald' },
    READ: { label: 'تمت القراءة', tone: 'indigo' },
    SENT: { label: 'تم الإرسال', tone: 'sky' },
    OPENED_CLICK_TO_CHAT: { label: 'فتح واتساب فقط', tone: 'amber' },
    DRAFT: { label: 'مسودة', tone: 'slate' },
    PENDING: { label: 'قيد الانتظار', tone: 'amber' },
    IN_PROGRESS: { label: 'قيد التنفيذ', tone: 'indigo' },
    PARTIAL_COMPLETE: { label: 'تنفيذ جزئي', tone: 'sky' },
    HELD_BY_REP: { label: 'بعهدة المندوب', tone: 'amber' },
    DEPOSITED_APPROVED: { label: 'مورد للخزينة', tone: 'emerald' },
    DIRECT_DEPOSITED: { label: 'إيداع مباشر', tone: 'emerald' },
    DISCREPANCY: { label: 'فروقات مطابقة', tone: 'rose' },
    REVERSED: { label: 'معكوس', tone: 'rose' },
    CANCELLED: { label: 'ملغى', tone: 'rose' },
    AMENDED: { label: 'معدّل', tone: 'amber' },
    FAILED: { label: 'فشل', tone: 'rose' },
    BLOCKED: { label: 'محظور', tone: 'rose' },
    EARNED: { label: 'مكتسبة', tone: 'emerald' },
    ESTIMATED: { label: 'تقديرية', tone: 'amber' },
    SETTLED: { label: 'مسواة', tone: 'slate' },
    OPEN: { label: 'مفتوح', tone: 'sky' },
    CLOSED: { label: 'مغلق', tone: 'slate' },
    RESOLVED: { label: 'تمت المعالجة', tone: 'emerald' },
  };
  const entry = map[s] ?? { label: status ?? '—', tone: 'slate' };
  return <Badge tone={entry.tone}>{entry.label}</Badge>;
}

export function Button({
  variant = 'primary',
  size = 'md',
  className = '',
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost' | 'emerald';
  size?: 'sm' | 'md';
}) {
  const v: Record<string, string> = {
    primary: 'bg-indigo-600 text-white hover:bg-indigo-700 disabled:bg-indigo-400',
    emerald: 'bg-emerald-600 text-white hover:bg-emerald-700 disabled:bg-emerald-400',
    secondary:
      'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700',
    danger: 'bg-rose-600 text-white hover:bg-rose-700 disabled:bg-rose-400',
    ghost: 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800',
  };
  const sz = size === 'sm' ? 'px-2.5 py-1.5 text-xs' : 'px-4 py-2 text-sm';
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold transition focus:outline-none focus:ring-2 focus:ring-indigo-500/40 disabled:cursor-not-allowed ${v[variant]} ${sz} ${className}`}
    >
      {children}
    </button>
  );
}

export function Input({
  label,
  className = '',
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & { label?: string }) {
  return (
    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
      {label && <span className="mb-1 block">{label}</span>}
      <input
        {...props}
        className={`w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 ${className}`}
      />
    </label>
  );
}

export function Select({
  label,
  children,
  className = '',
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement> & { label?: string }) {
  return (
    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
      {label && <span className="mb-1 block">{label}</span>}
      <select
        {...props}
        className={`w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 ${className}`}
      >
        {children}
      </select>
    </label>
  );
}

export function Modal({
  open,
  onClose,
  title,
  size = 'lg',
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  size?: 'md' | 'lg' | 'xl';
  children: React.ReactNode;
}) {
  useModalEscape(open, onClose);
  if (!open) return null;
  const maxW = size === 'md' ? 'max-w-lg' : size === 'xl' ? 'max-w-5xl' : 'max-w-3xl';
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`max-h-[92vh] w-full ${maxW} flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900`}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <h3 className="text-base font-bold text-slate-900 dark:text-white">{title}</h3>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="إغلاق (Esc)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="overflow-y-auto p-5">{children}</div>
      </div>
    </div>
  );
}

export function Tabs({
  tabs,
  active,
  onChange,
}: {
  tabs: Array<{ id: string; label: string; count?: number }>;
  active: string;
  onChange: (id: string) => void;
}) {
  return (
    <div className="mb-4 flex flex-wrap gap-1.5 border-b border-slate-200 pb-2 dark:border-slate-800">
      {tabs.map((t) => {
        const isAct = t.id === active;
        return (
          <button
            key={t.id}
            onClick={() => onChange(t.id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
              isAct
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <span>{t.label}</span>
            {t.count !== undefined && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                  isAct ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200'
                }`}
              >
                {t.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
