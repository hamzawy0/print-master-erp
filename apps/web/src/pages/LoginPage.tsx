import React, { useState } from 'react';
import { Lock, Printer, ShieldCheck, User } from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api.ts';
import { Button, Input } from '../components/ui.tsx';

export interface SessionUser {
  id: number;
  username: string;
  fullName: string;
  roleCode: string;
  roleName: string;
  branchId: number;
  salesRepId: number | null;
  maxDiscountPct: number;
  permissions: string[];
}

export function LoginPage({
  onLoggedIn,
}: {
  onLoggedIn: (user: SessionUser) => void;
}) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      let deviceId = localStorage.getItem('pm_device_id');
      if (!deviceId) {
        deviceId = `dev-${Math.random().toString(36).slice(2, 10)}`;
        localStorage.setItem('pm_device_id', deviceId);
      }
      const res = await apiRequest<{ token: string; user: SessionUser }>('/api/auth/login', {
        method: 'POST',
        body: {
          username,
          password,
          deviceId,
          deviceName: navigator.userAgent.slice(0, 48),
        },
      });
      setAuthToken(res.token);
      onLoggedIn(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل تسجيل الدخول');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-900 via-slate-950 to-indigo-950 p-4">
      <div className="grid w-full max-w-4xl overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/90 shadow-2xl md:grid-cols-2">
        <div className="flex flex-col justify-between bg-gradient-to-br from-indigo-600 to-slate-900 p-8 text-white">
          <div>
            <div className="inline-flex items-center gap-2 rounded-xl bg-white/15 px-3 py-1.5 text-xs font-bold">
              <Printer className="h-4 w-4" />
              PRINT MASTER ERP
            </div>
            <h1 className="mt-6 text-2xl font-extrabold leading-snug">
              نظام الإدارة والتشغيل والمحاسبة المتكامل للمطابع ودور النشر
            </h1>
            <p className="mt-3 text-xs leading-relaxed text-indigo-100/90">
              محاسبة مزدوجة القيد دقيقة، تكاليف صناعية وأوامر تشغيل، مخازن متعددة، عهد وعمولات المناديب،
              وتشغيل محلي Offline-First بالكامل.
            </p>
          </div>
          <div className="mt-8 space-y-2 border-t border-white/15 pt-4 text-xs text-indigo-100">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-emerald-300" />
              <span>تشفير كامل الجلسات وسجل تدقيق غير قابل للحذف</span>
            </div>
            <div className="text-[11px] text-indigo-200/80">
              بيانات الدخول الافتراضية للتثبيت الأول: <code className="rounded bg-black/30 px-1.5 py-0.5">admin / admin</code>
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col justify-center bg-white p-8 dark:bg-slate-900">
          <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">تسجيل الدخول للنظام</h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            أدخل بيانات حسابك للوصول إلى لوحة التحكم والعمليات
          </p>

          {error && (
            <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="mt-5 space-y-4">
            <div className="relative">
              <Input
                label="اسم المستخدم"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                autoFocus
              />
              <User className="pointer-events-none absolute left-3 top-8 h-4 w-4 text-slate-400" />
            </div>
            <div className="relative">
              <Input
                label="كلمة المرور"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                required
              />
              <Lock className="pointer-events-none absolute left-3 top-8 h-4 w-4 text-slate-400" />
            </div>
          </div>

          <Button type="submit" disabled={loading} className="mt-6 w-full py-2.5">
            {loading ? 'جاري التحقق والدخول...' : 'تسجيل الدخول'}
          </Button>
          <div className="mt-6 border-t border-slate-100 pt-3 text-center text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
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
          </div>
        </form>
      </div>
    </div>
  );
}
