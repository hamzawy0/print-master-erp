import React, { useEffect, useState } from 'react';
import { Printer, X } from 'lucide-react';

export function WelcomeSplash() {
  const [visible, setVisible] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(5);
  const [logoPath, setLogoPath] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setVisible(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible]);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setInterval> | null = null;
    let hideTimeout: ReturnType<typeof setTimeout> | null = null;

    const startCountdown = () => {
      if (!active) return;
      setVisible(true);
      setSecondsLeft(5);
      timer = setInterval(() => {
        setSecondsLeft((prev) => (prev > 1 ? prev - 1 : 0));
      }, 1000);
      hideTimeout = setTimeout(() => {
        if (active) setVisible(false);
        if (timer) clearInterval(timer);
      }, 5000);
    };

    fetch('/api/public/welcome-config')
      .then((r) => (r.ok ? r.json() : { welcomeSplashEnabled: true }))
      .then((cfg: { welcomeSplashEnabled?: boolean; logoPath?: string | null }) => {
        if (!active) return;
        if (cfg.logoPath) setLogoPath(cfg.logoPath);
        if (cfg.welcomeSplashEnabled !== false) {
          startCountdown();
        }
      })
      .catch(() => {
        // Offline fallback: show welcome splash
        startCountdown();
      });

    return () => {
      active = false;
      if (timer) clearInterval(timer);
      if (hideTimeout) clearTimeout(hideTimeout);
    };
  }, []);

  if (!visible) return null;

  const progressPct = Math.max(0, Math.min(100, ((5 - secondsLeft) / 5) * 100));

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/85 p-6 backdrop-blur-xl transition-opacity duration-500"
      style={{
        background:
          'radial-gradient(circle at 20% 20%, rgba(14,165,233,0.30), transparent 45%), radial-gradient(circle at 80% 80%, rgba(79,70,229,0.28), transparent 48%), linear-gradient(145deg, rgba(6,13,26,0.96) 0%, rgba(15,23,42,0.97) 100%)',
      }}
    >
      <div className="w-full max-w-xl rounded-3xl border border-white/20 bg-white/10 p-8 text-center text-white shadow-2xl backdrop-blur-2xl">
        <div className="mx-auto mb-5 flex h-20 w-20 items-center justify-center rounded-2xl border border-white/25 bg-gradient-to-br from-sky-500 to-indigo-600 shadow-lg shadow-sky-500/30">
          {logoPath ? (
            <img src={logoPath} alt="الشعار" className="h-16 w-16 rounded-xl bg-white object-contain p-1" />
          ) : (
            <Printer className="h-10 w-10 text-white" />
          )}
        </div>

        <h1 className="text-2xl font-black tracking-wide text-white sm:text-3xl">
          مرحبا بكم في برنامج الحسابات
        </h1>

        <div className="mt-4 inline-flex flex-wrap items-center justify-center gap-2 rounded-2xl border border-sky-400/30 bg-sky-500/15 px-5 py-2.5 text-base font-extrabold text-sky-100">
          <span>تصميم م حمزاوي</span>
          <a
            href="https://wa.me/201092610862"
            target="_blank"
            rel="noopener noreferrer"
            dir="ltr"
            className="font-mono text-sky-300 underline decoration-sky-400/60 underline-offset-4 hover:text-white"
          >
            01092610862
          </a>
        </div>

        <div className="mt-7 space-y-2">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/15">
            <div
              className="h-full rounded-full bg-gradient-to-l from-sky-400 to-indigo-400 transition-all duration-1000 ease-linear"
              style={{ width: `${Math.max(15, progressPct)}%` }}
            />
          </div>
          <div className="flex items-center justify-between gap-2 pt-1">
            <p className="text-xs font-semibold text-slate-300">
              جاري الدخول تلقائيًا خلال {secondsLeft} ثوانٍ...
            </p>
            <button
              type="button"
              onClick={() => setVisible(false)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/25 bg-white/15 px-4 py-1.5 text-xs font-extrabold text-white transition hover:bg-white/25"
              title="اضغط للتخطي فورًا (Esc)"
            >
              <X className="h-3.5 w-3.5" /> تخطي المقدمة (Skip)
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
