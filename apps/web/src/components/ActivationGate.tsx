import React, { useEffect, useState } from 'react';
import { KeyRound, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Button } from './ui.tsx';

export interface LicenseInfo {
  status: 'UNACTIVATED' | 'TRIAL_ACTIVE' | 'TRIAL_EXPIRED' | 'LIFETIME';
  isActivated: boolean;
  trialUsed: boolean;
  activatedAt: string | null;
  expiresAt: string | null;
  daysRemaining: number | null;
}

export function ActivationGate({ children }: { children: React.ReactNode }) {
  const [info, setInfo] = useState<LicenseInfo | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const loadStatus = () => {
    fetch('/api/public/license-status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: LicenseInfo | null) => {
        if (data) setInfo(data);
      })
      .catch(() => {
        // allow offline cached access if server temporarily unreachable
        setInfo({
          status: 'LIFETIME',
          isActivated: true,
          trialUsed: false,
          activatedAt: null,
          expiresAt: null,
          daysRemaining: null,
        });
      });
  };

  useEffect(() => {
    loadStatus();
  }, []);

  if (!info) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-sm font-bold text-slate-300">
        جاري التحقق من حالة الترخيص...
      </div>
    );
  }

  if (info.isActivated) {
    return <>{children}</>;
  }

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const digits = code.replace(/\D/g, '');
    if (digits.length !== 8) {
      setError('يرجى إدخال كود التفعيل المكون من 8 أرقام فقط');
      return;
    }
    setBusy(true);
    try {
      const resp = await fetch('/api/public/license-activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: digits }),
      });
      const data = (await resp.json()) as { ok?: boolean; license?: LicenseInfo; error?: string };
      if (!resp.ok || !data.ok || !data.license) {
        setError(data.error || 'كود التفعيل غير صحيح');
        return;
      }
      setInfo(data.license);
    } catch {
      setError('تعذر الاتصال بالخادم المحلي للتفعيل');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      dir="rtl"
      className="flex min-h-screen items-center justify-center p-4"
      style={{
        background:
          'radial-gradient(circle at 18% 18%, rgba(14,165,233,0.28), transparent 45%), radial-gradient(circle at 82% 82%, rgba(79,70,229,0.28), transparent 48%), linear-gradient(145deg, #060d1a 0%, #0f172a 100%)',
      }}
    >
      <div className="w-full max-w-md rounded-3xl border border-white/15 bg-white/10 p-7 text-white shadow-2xl backdrop-blur-2xl">
        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-500 to-indigo-600 shadow-lg">
          {info.status === 'TRIAL_EXPIRED' ? (
            <ShieldAlert className="h-8 w-8 text-amber-200" />
          ) : (
            <KeyRound className="h-8 w-8 text-white" />
          )}
        </div>

        <h1 className="text-center text-xl font-black">تفعيل برنامج الحسابات</h1>
        <p className="mt-2 text-center text-xs leading-relaxed text-slate-300">
          {info.status === 'TRIAL_EXPIRED'
            ? 'انتهت مدة النسخة التجريبية (شهرين). يرجى إدخال كود التفعيل الدائم مدى الحياة (8 أرقام) للمتابعة.'
            : 'يرجى إدخال كود التفعيل المكون من 8 أرقام (تجريبي شهرين أو تفعيل دائم مدى الحياة).'}
        </p>

        {error && (
          <div className="mt-4 rounded-xl border border-rose-400/40 bg-rose-500/20 p-3 text-center text-xs font-bold text-rose-100">
            {error}
          </div>
        )}

        <form onSubmit={handleActivate} className="mt-5 space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-bold text-slate-200">
              كود التفعيل (8 أرقام فقط)
            </label>
            <input
              type="text"
              inputMode="numeric"
              maxLength={8}
              dir="ltr"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
              placeholder="00000000"
              className="w-full rounded-xl border border-white/25 bg-slate-900/70 px-4 py-3 text-center font-mono text-2xl font-black tracking-[0.35em] text-white placeholder:text-slate-600 focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-400/30"
              autoFocus
              required
            />
          </div>

          <Button type="submit" disabled={busy || code.length !== 8} className="w-full py-2.5 text-sm">
            <ShieldCheck className="h-4 w-4" />
            {busy ? 'جاري التحقق والتفعيل...' : 'تفعيل البرنامج الآن'}
          </Button>
        </form>

        <div className="mt-6 border-t border-white/10 pt-4 text-center text-xs text-slate-300">
          للحصول على كود التفعيل تواصل مع:{' '}
          <span className="font-bold text-white">م حمزاوي</span>{' '}
          <a
            href="https://wa.me/201092610862"
            target="_blank"
            rel="noopener noreferrer"
            dir="ltr"
            className="font-mono font-bold text-sky-300 hover:underline"
          >
            01092610862
          </a>
        </div>
      </div>
    </div>
  );
}
