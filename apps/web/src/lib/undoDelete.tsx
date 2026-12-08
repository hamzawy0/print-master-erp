import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { AlertTriangle, RotateCcw, Trash2 } from 'lucide-react';
import { Button, Modal } from '../components/ui.tsx';

export interface UndoDeleteRequest {
  /** Human-readable name of the record being deleted (e.g. "فاتورة المبيعات SINV-2026-B1-00003") */
  label: string;
  /** Optional warning note shown in step 2 */
  note?: string;
  /** If true, asks for admin password in confirmation step 2 */
  requirePassword?: boolean;
  /** Runs after 15 seconds if the user does NOT click Undo */
  onCommit: (password?: string) => Promise<void>;
  /** Optional callback if user clicks Undo within 15s */
  onUndo?: () => void;
  /** Optional callback when commit succeeds or fails */
  onDone?: (ok: boolean, msg: string) => void;
}

interface ActivePendingDelete {
  id: number;
  label: string;
  secondsLeft: number;
  password?: string;
  req: UndoDeleteRequest;
}

interface UndoDeleteContextValue {
  requestDelete: (req: UndoDeleteRequest) => void;
  isPendingDelete: (key: string) => boolean;
}

const UndoDeleteContext = createContext<UndoDeleteContextValue | null>(null);

export function UndoDeleteProvider({ children }: { children: React.ReactNode }) {
  const [confirmReq, setConfirmReq] = useState<UndoDeleteRequest | null>(null);
  const [confirmStep, setConfirmStep] = useState<1 | 2>(1);
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pending, setPending] = useState<ActivePendingDelete | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pendingRef = useRef<ActivePendingDelete | null>(null);
  pendingRef.current = pending;

  const clearTimer = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const commitImmediately = async (item: ActivePendingDelete) => {
    clearTimer();
    setPending(null);
    try {
      await item.req.onCommit(item.password);
      item.req.onDone?.(true, `تم حذف ${item.label} بنجاح`);
    } catch (err) {
      item.req.onDone?.(false, err instanceof Error ? err.message : `تعذر حذف ${item.label}`);
    }
  };

  const startPendingDelete = (req: UndoDeleteRequest, password?: string) => {
    // If another delete was already counting down, commit it first cleanly
    if (pendingRef.current) {
      void commitImmediately(pendingRef.current);
    }
    const item: ActivePendingDelete = {
      id: Date.now(),
      label: req.label,
      secondsLeft: 15,
      password,
      req,
    };
    setPending(item);
    clearTimer();
    timerRef.current = setInterval(() => {
      setPending((prev) => {
        if (!prev) return null;
        if (prev.secondsLeft <= 1) {
          void commitImmediately(prev);
          return null;
        }
        return { ...prev, secondsLeft: prev.secondsLeft - 1 };
      });
    }, 1000);
  };

  const handleUndo = () => {
    const cur = pendingRef.current;
    clearTimer();
    setPending(null);
    if (cur) {
      cur.req.onUndo?.();
      cur.req.onDone?.(true, `تم التراجع عن حذف ${cur.label} بنجاح`);
    }
  };

  useEffect(() => {
    return () => clearTimer();
  }, []);

  const requestDelete = (req: UndoDeleteRequest) => {
    setConfirmReq(req);
    setConfirmStep(1);
    setConfirmPwd('');
  };

  const isPendingDelete = (key: string) => Boolean(pending && pending.label.includes(key));

  return (
    <UndoDeleteContext.Provider value={{ requestDelete, isPendingDelete }}>
      {children}

      {/* 2-Step Confirmation Modal */}
      <Modal
        open={Boolean(confirmReq)}
        onClose={() => setConfirmReq(null)}
        title={confirmStep === 1 ? 'تأكيد الحذف (الرسالة الأولى 1 / 2)' : 'تأكيد الحذف النهائي (الرسالة الثانية 2 / 2)'}
        size="md"
      >
        {confirmReq && (
          <div className="space-y-4 text-xs">
            <div
              className={`flex items-start gap-3 rounded-xl border p-3.5 ${
                confirmStep === 1
                  ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                  : 'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
              }`}
            >
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
              <div className="space-y-1">
                {confirmStep === 1 ? (
                  <>
                    <div className="text-sm font-extrabold">هل تريد حذف: {confirmReq.label}؟</div>
                    <p>اضغط «متابعة للتأكيد» للانتقال إلى رسالة التأكيد الثانية قبل التنفيذ.</p>
                  </>
                ) : (
                  <>
                    <div className="text-sm font-extrabold">تأكيد نهائي — هل أنت متأكد تمامًا من حذف: {confirmReq.label}؟</div>
                    <p>{confirmReq.note || 'سيتم عكس أثر المستند وتحديث الأرصدة تلقائيًا، وسيظهر لك زر «تراجع» لمدة 15 ثانية لإلغاء الحذف إذا غيرت رأيك.'}</p>
                  </>
                )}
              </div>
            </div>

            {confirmStep === 2 && confirmReq.requirePassword && (
              <div>
                <label className="mb-1 block font-bold text-slate-700 dark:text-slate-300">كلمة مرور الأدمن للتأكيد:</label>
                <input
                  type="password"
                  value={confirmPwd}
                  onChange={(e) => setConfirmPwd(e.target.value)}
                  placeholder="أدخل كلمة مرور الأدمن..."
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-rose-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  autoFocus
                />
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setConfirmReq(null)}>
                إلغاء
              </Button>
              {confirmStep === 1 ? (
                <Button type="button" variant="danger" onClick={() => setConfirmStep(2)}>
                  <Trash2 className="h-3.5 w-3.5" /> نعم، متابعة للتأكيد الثاني
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="danger"
                  disabled={Boolean(confirmReq.requirePassword && !confirmPwd.trim())}
                  onClick={() => {
                    const req = confirmReq;
                    const pwd = confirmPwd.trim() || undefined;
                    setConfirmReq(null);
                    setConfirmPwd('');
                    startPendingDelete(req, pwd);
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" /> تأكيد الحذف النهائي الآن
                </Button>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* 15-Second Floating Undo Bar */}
      {pending && (
        <div className="no-print fixed bottom-5 left-1/2 z-[90] flex w-[92vw] max-w-xl -translate-x-1/2 items-center justify-between gap-3 rounded-2xl border border-amber-400/50 bg-slate-900/95 px-4 py-3 text-xs text-white shadow-2xl backdrop-blur-xl">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-rose-500/20 font-mono text-sm font-black text-rose-300 ring-1 ring-rose-400/40">
              {pending.secondsLeft}
            </span>
            <div className="truncate">
              <div className="font-extrabold text-amber-200 truncate">جاري حذف: {pending.label}</div>
              <div className="text-[11px] text-slate-300">
                سيتم التنفيذ النهائي بعد {pending.secondsLeft} ثانية — يمكنك التراجع الآن
              </div>
            </div>
          </div>
          <Button size="sm" variant="emerald" onClick={handleUndo} className="shrink-0">
            <RotateCcw className="h-3.5 w-3.5" /> تراجع ({pending.secondsLeft}ث)
          </Button>
        </div>
      )}
    </UndoDeleteContext.Provider>
  );
}

export function useUndoDelete(): UndoDeleteContextValue {
  const ctx = useContext(UndoDeleteContext);
  if (!ctx) throw new Error('useUndoDelete must be used inside UndoDeleteProvider');
  return ctx;
}
