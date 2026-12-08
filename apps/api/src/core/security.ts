import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppDb, execute, queryAll, queryOne } from '../db/connection.js';
import { writeAuditLog } from './audit.js';

export interface AuthenticatedUser {
  id: number;
  username: string;
  fullName: string;
  roleId: number;
  roleCode: string;
  roleName: string;
  branchId: number;
  salesRepId: number | null;
  maxDiscountPctScaled: number;
  sessionId: number;
  permissions: Set<string>;
  scopes: {
    branches: number[];
    regions: number[];
    warehouses: number[];
    accounts: number[];
  };
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthenticatedUser;
    db: AppDb;
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexKey] = parts;
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  const original = Buffer.from(hexKey, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export function generateToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function loadUserAuthContext(db: AppDb, userId: number, sessionId: number): AuthenticatedUser | null {
  const user = queryOne<{
    id: number;
    username: string;
    full_name: string;
    role_id: number;
    role_code: string;
    role_name: string;
    branch_id: number;
    sales_rep_id: number | null;
    max_discount_pct_scaled: number;
    is_active: number;
  }>(
    db,
    `SELECT u.id, u.username, u.full_name, u.role_id, r.code AS role_code, r.name AS role_name,
            u.branch_id, u.sales_rep_id, u.max_discount_pct_scaled, u.is_active
     FROM users u
     JOIN roles r ON r.id = u.role_id
     WHERE u.id = ?`,
    userId
  );
  if (!user || user.is_active !== 1) return null;

  const permRows = queryAll<{ code: string }>(
    db,
    `SELECT p.code FROM role_permissions rp
     JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = ?`,
    user.role_id
  );

  const scopeRows = queryAll<{ scope_type: string; scope_entity_id: number }>(
    db,
    `SELECT scope_type, scope_entity_id FROM user_scopes WHERE user_id = ?`,
    user.id
  );

  const scopes = {
    branches: [] as number[],
    regions: [] as number[],
    warehouses: [] as number[],
    accounts: [] as number[],
  };
  for (const s of scopeRows) {
    if (s.scope_type === 'BRANCH') scopes.branches.push(s.scope_entity_id);
    if (s.scope_type === 'REGION') scopes.regions.push(s.scope_entity_id);
    if (s.scope_type === 'WAREHOUSE') scopes.warehouses.push(s.scope_entity_id);
    if (s.scope_type === 'ACCOUNT') scopes.accounts.push(s.scope_entity_id);
  }

  return {
    id: user.id,
    username: user.username,
    fullName: user.full_name,
    roleId: user.role_id,
    roleCode: user.role_code,
    roleName: user.role_name,
    branchId: user.branch_id,
    salesRepId: user.sales_rep_id,
    maxDiscountPctScaled: user.max_discount_pct_scaled,
    sessionId,
    permissions: new Set(permRows.map((p) => p.code)),
    scopes,
  };
}

export function extractBearerOrCookieToken(req: FastifyRequest): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  const cookieToken = (req.cookies as Record<string, string | undefined> | undefined)?.pm_session;
  if (cookieToken) return cookieToken;
  // Optional token query param strictly for browser download links
  const qToken = (req.query as Record<string, string | undefined> | undefined)?.token;
  return qToken || null;
}

export async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = extractBearerOrCookieToken(req);
  if (!token) {
    reply.code(401).send({ error: 'يجب تسجيل الدخول أولًا' });
    return;
  }

  const tokenHashed = hashToken(token);
  const now = new Date().toISOString();
  const session = queryOne<{
    id: number;
    user_id: number;
    is_active: number;
    expires_at: string;
    revoked_at: string | null;
  }>(
    req.db,
    `SELECT id, user_id, is_active, expires_at, revoked_at
     FROM user_sessions WHERE token_hash = ?`,
    tokenHashed
  );

  if (!session || session.is_active !== 1 || session.revoked_at || session.expires_at < now) {
    reply.code(401).send({ error: 'الجلسة غير صالحة أو منتهية الصلاحية' });
    return;
  }

  const authUser = loadUserAuthContext(req.db, session.user_id, session.id);
  if (!authUser) {
    reply.code(403).send({ error: 'حساب المستخدم موقوف أو غير نشط' });
    return;
  }

  execute(
    req.db,
    `UPDATE user_sessions SET last_activity_at = ? WHERE id = ?`,
    now,
    session.id
  );
  req.authUser = authUser;
}

export function hasPermission(user: AuthenticatedUser, permCode: string): boolean {
  if (user.roleCode === 'SUPER_ADMIN') return true;
  return user.permissions.has(permCode);
}

export function requirePermission(permCode: string) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!req.authUser) {
      await requireAuth(req, reply);
      if (reply.sent) return;
    }
    if (!req.authUser || !hasPermission(req.authUser, permCode)) {
      writeAuditLog(req.db, {
        userId: req.authUser?.id ?? null,
        sessionId: req.authUser?.sessionId ?? null,
        action: 'ACCESS_DENIED',
        entityType: 'PERMISSION',
        entityId: permCode,
        ipAddress: req.ip,
        severity: 'WARNING',
      });
      reply.code(403).send({ error: `ليس لديك الصلاحية المطلوبة: ${permCode}` });
    }
  };
}

export function canViewCost(user: AuthenticatedUser): boolean {
  return hasPermission(user, 'system.view_cost');
}

export function canViewProfit(user: AuthenticatedUser): boolean {
  return hasPermission(user, 'system.view_profit');
}

export function stripSensitiveCostFields<T extends Record<string, unknown>>(
  user: AuthenticatedUser,
  record: T
): T {
  const copy = { ...record };
  if (!canViewCost(user)) {
    for (const k of [
      'unit_cost_minor',
      'avg_cost_minor',
      'last_purchase_price_minor',
      'standard_cost_minor',
      'estimated_cost_minor',
      'actual_material_cost_minor',
      'actual_conversion_cost_minor',
      'actual_total_cost_minor',
      'cogs_minor',
      'line_cogs_minor',
      'total_cost_minor',
      'material_cost_minor',
      'total_value_minor',
    ]) {
      if (k in copy) {
        delete copy[k];
      }
    }
  }
  if (!canViewProfit(user)) {
    for (const k of ['gross_profit_minor', 'net_profit_minor', 'margin_pct']) {
      if (k in copy) {
        delete copy[k];
      }
    }
  }
  return copy;
}
