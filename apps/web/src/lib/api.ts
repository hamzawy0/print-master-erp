import {
  cacheCatalog,
  enqueueOfflineMutation,
  getQueuedMutations,
  readCachedCatalog,
  removeQueuedMutation,
} from '../offline/offlineStore.ts';

export function getAuthToken(): string | null {
  return localStorage.getItem('pm_auth_token');
}

export function setAuthToken(token: string | null): void {
  if (token) localStorage.setItem('pm_auth_token', token);
  else localStorage.removeItem('pm_auth_token');
}

export function newUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `pm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  offlineLabel?: string;
  queueIfOffline?: boolean;
  idempotencyKey?: string;
}

export async function apiRequest<T = unknown>(
  path: string,
  options: ApiRequestOptions = {}
): Promise<T> {
  const method = options.method ?? 'GET';
  const token = getAuthToken();
  const idempotencyKey = options.idempotencyKey ?? (method !== 'GET' ? newUuid() : undefined);

  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

  try {
    const resp = await fetch(path, {
      method,
      headers,
      credentials: 'include',
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    if (resp.status === 401 && !path.includes('/api/auth/login')) {
      setAuthToken(null);
      window.dispatchEvent(new CustomEvent('pm:unauthorized'));
    }

    const contentType = resp.headers.get('content-type') ?? '';
    const data = contentType.includes('application/json') ? await resp.json() : await resp.text();

    if (!resp.ok) {
      const msg = typeof data === 'object' && data && 'error' in data ? String((data as { error: unknown }).error) : `خطأ HTTP ${resp.status}`;
      const err = new Error(msg) as Error & { status?: number; payload?: unknown };
      err.status = resp.status;
      err.payload = data;
      throw err;
    }

    if (method === 'GET') {
      void cacheCatalog(path, data);
    }

    return data as T;
  } catch (err) {
    // Distinguish actual network failure from server HTTP 4xx/5xx error
    const isNetworkError =
      err instanceof TypeError ||
      (typeof navigator !== 'undefined' && !navigator.onLine);

    if (isNetworkError && method === 'GET') {
      const cached = await readCachedCatalog<T>(path);
      if (cached !== null) {
        return cached;
      }
    }

    if (isNetworkError && (method === 'POST' || method === 'PUT') && options.queueIfOffline) {
      const qId = newUuid();
      await enqueueOfflineMutation({
        id: qId,
        method,
        path,
        body: options.body,
        idempotencyKey: idempotencyKey ?? qId,
        label: options.offlineLabel ?? path,
        createdAt: new Date().toISOString(),
      });
      window.dispatchEvent(new CustomEvent('pm:queue-updated'));
      return {
        queuedOffline: true,
        offlineId: qId,
        message: 'تم حفظ العملية محليًا في وضع عدم الاتصال وستتم مزامنتها تلقائيًا فور عودة الاتصال',
      } as T;
    }

    throw err;
  }
}

export async function syncOfflineQueue(): Promise<{ synced: number; failed: number; errors: string[] }> {
  const queue = await getQueuedMutations();
  let synced = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const item of queue) {
    try {
      await apiRequest(item.path, {
        method: item.method,
        body: item.body,
        idempotencyKey: item.idempotencyKey,
        queueIfOffline: false,
      });
      await removeQueuedMutation(item.id);
      synced++;
    } catch (err) {
      failed++;
      errors.push(`${item.label}: ${err instanceof Error ? err.message : 'فشل'}`);
    }
  }
  window.dispatchEvent(new CustomEvent('pm:queue-updated'));
  return { synced, failed, errors };
}

export async function downloadBinary(
  path: string,
  filename: string,
  method: 'GET' | 'POST' = 'GET',
  body?: unknown
): Promise<void> {
  const token = getAuthToken();
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const resp = await fetch(path, {
    method,
    headers,
    credentials: 'include',
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!resp.ok) throw new Error(`فشل تنزيل الملف (${resp.status})`);
  const blob = await resp.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
