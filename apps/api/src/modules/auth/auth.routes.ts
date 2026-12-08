import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { toScaledPct } from '@print-master/shared';
import { writeAuditLog } from '../../core/audit.js';
import {
  generateToken,
  hashPassword,
  hashToken,
  loadUserAuthContext,
  requireAuth,
  requirePermission,
  verifyPassword,
} from '../../core/security.js';
import { execute, queryAll, queryOne, withTransaction } from '../../db/connection.js';
import { createNotification } from '../../engines/notifications.engine.js';

export async function authRoutes(app: FastifyInstance): Promise<void> {
  // Login
  app.post('/api/auth/login', async (req, reply) => {
    const schema = z.object({
      username: z.string().min(1),
      password: z.string().min(1),
      deviceId: z.string().min(1).default('web-browser'),
      deviceName: z.string().optional(),
    });
    const body = schema.parse(req.body);
    const now = new Date();
    const nowIso = now.toISOString();

    const settings = queryOne<{ max_failed_login_attempts: number; lockout_minutes: number }>(
      req.db,
      `SELECT max_failed_login_attempts, lockout_minutes FROM company_settings WHERE id = 1`
    );
    const maxFails = settings?.max_failed_login_attempts ?? 5;
    const lockoutMins = settings?.lockout_minutes ?? 15;

    const user = queryOne<{
      id: number;
      username: string;
      full_name: string;
      password_hash: string;
      role_id: number;
      branch_id: number;
      failed_login_count: number;
      locked_until: string | null;
      is_active: number;
      allowed_devices_limit: number;
      must_change_password: number;
    }>(req.db, `SELECT * FROM users WHERE username = ?`, body.username.trim());

    if (!user) {
      writeAuditLog(req.db, {
        action: 'LOGIN_FAILED_UNKNOWN_USER',
        entityType: 'AUTH',
        docNo: body.username,
        ipAddress: req.ip,
        severity: 'WARNING',
      });
      return reply.code(401).send({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
    }

    if (user.is_active !== 1) {
      return reply.code(403).send({ error: 'هذا الحساب موقوف، يرجى مراجعة الإدارة' });
    }

    if (user.locked_until && user.locked_until > nowIso) {
      return reply.code(423).send({
        error: `الحساب مقفل مؤقتًا بسبب محاولات دخول فاشلة متكررة حتى ${user.locked_until}`,
      });
    }

    const ok = verifyPassword(body.password, user.password_hash);
    if (!ok) {
      const nextFails = user.failed_login_count + 1;
      let lockedUntil: string | null = null;
      if (nextFails >= maxFails) {
        lockedUntil = new Date(now.getTime() + lockoutMins * 60_000).toISOString();
        createNotification(req.db, {
          ruleCode: 'ACCOUNT_LOCKED',
          severity: 'CRITICAL',
          title: `قفل حساب المستخدم: ${user.username}`,
          message: `تم قفل الحساب ${user.username} لمدة ${lockoutMins} دقيقة بعد ${nextFails} محاولات دخول فاشلة من IP: ${req.ip}`,
          entityType: 'USER',
          entityId: user.id,
        });
      }
      execute(
        req.db,
        `UPDATE users SET failed_login_count = ?, locked_until = ?, updated_at = ? WHERE id = ?`,
        nextFails,
        lockedUntil,
        nowIso,
        user.id
      );
      writeAuditLog(req.db, {
        userId: user.id,
        branchId: user.branch_id,
        action: lockedUntil ? 'ACCOUNT_LOCKED_ON_FAILED_LOGIN' : 'LOGIN_FAILED',
        entityType: 'USER',
        entityId: user.id,
        newValues: { failedCount: nextFails, lockedUntil },
        ipAddress: req.ip,
        severity: lockedUntil ? 'CRITICAL' : 'WARNING',
      });
      return reply.code(lockedUntil ? 423 : 401).send({
        error: lockedUntil
          ? `تم قفل الحساب مؤقتًا بعد تجاوز عدد المحاولات (${maxFails})`
          : 'اسم المستخدم أو كلمة المرور غير صحيحة',
      });
    }

    // Check active distinct devices limit
    const activeSessions = queryAll<{ id: number; device_id: string }>(
      req.db,
      `SELECT id, device_id FROM user_sessions
       WHERE user_id = ? AND is_active = 1 AND revoked_at IS NULL AND expires_at > ?`,
      user.id,
      nowIso
    );
    const activeDistinctDevices = new Set(activeSessions.map((s) => s.device_id));
    if (!activeDistinctDevices.has(body.deviceId) && activeDistinctDevices.size >= user.allowed_devices_limit) {
      writeAuditLog(req.db, {
        userId: user.id,
        branchId: user.branch_id,
        action: 'LOGIN_BLOCKED_DEVICE_LIMIT',
        entityType: 'USER',
        entityId: user.id,
        reason: `Exceeded allowed devices limit (${user.allowed_devices_limit})`,
        ipAddress: req.ip,
        severity: 'SENSITIVE',
      });
      return reply.code(403).send({
        error: `تم الوصول للحد الأقصى للأجهزة المسموح بها (${user.allowed_devices_limit}). قم بتسجيل الخروج من جهاز آخر أولًا.`,
      });
    }

    const token = generateToken();
    const tokenHashed = hashToken(token);
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60_000).toISOString();

    const sessRes = execute(
      req.db,
      `INSERT INTO user_sessions (
        user_id, token_hash, device_id, device_name, ip_address, user_agent,
        is_active, last_activity_at, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      user.id,
      tokenHashed,
      body.deviceId,
      body.deviceName ?? 'Browser',
      req.ip,
      String(req.headers['user-agent'] ?? ''),
      nowIso,
      expiresAt,
      nowIso
    );

    execute(
      req.db,
      `UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = ?, updated_at = ? WHERE id = ?`,
      nowIso,
      nowIso,
      user.id
    );

    writeAuditLog(req.db, {
      userId: user.id,
      sessionId: sessRes.lastInsertRowid,
      branchId: user.branch_id,
      action: 'LOGIN_SUCCESS',
      entityType: 'USER',
      entityId: user.id,
      newValues: { deviceId: body.deviceId },
      ipAddress: req.ip,
      severity: 'INFO',
    });

    const ctx = loadUserAuthContext(req.db, user.id, sessRes.lastInsertRowid)!;
    reply.setCookie('pm_session', token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      expires: new Date(expiresAt),
    });

    return {
      token,
      mustChangePassword: user.must_change_password === 1,
      user: {
        id: ctx.id,
        username: ctx.username,
        fullName: ctx.fullName,
        roleCode: ctx.roleCode,
        roleName: ctx.roleName,
        branchId: ctx.branchId,
        salesRepId: ctx.salesRepId,
        maxDiscountPct: ctx.maxDiscountPctScaled / 10000,
        permissions: Array.from(ctx.permissions),
        scopes: ctx.scopes,
      },
    };
  });

  app.post('/api/auth/logout', { preHandler: requireAuth }, async (req, reply) => {
    const nowIso = new Date().toISOString();
    execute(
      req.db,
      `UPDATE user_sessions SET is_active = 0, revoked_at = ? WHERE id = ?`,
      nowIso,
      req.authUser!.sessionId
    );
    writeAuditLog(req.db, {
      userId: req.authUser!.id,
      sessionId: req.authUser!.sessionId,
      action: 'LOGOUT',
      entityType: 'USER',
      entityId: req.authUser!.id,
      ipAddress: req.ip,
    });
    reply.clearCookie('pm_session', { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: requireAuth }, async (req) => {
    const u = req.authUser!;
    return {
      id: u.id,
      username: u.username,
      fullName: u.fullName,
      roleId: u.roleId,
      roleCode: u.roleCode,
      roleName: u.roleName,
      branchId: u.branchId,
      salesRepId: u.salesRepId,
      maxDiscountPct: u.maxDiscountPctScaled / 10000,
      permissions: Array.from(u.permissions),
      scopes: u.scopes,
    };
  });

  app.post('/api/auth/change-password', { preHandler: requireAuth }, async (req, reply) => {
    const schema = z.object({
      currentPassword: z.string().min(1),
      newPassword: z.string().min(6),
    });
    const body = schema.parse(req.body);
    const row = queryOne<{ password_hash: string }>(
      req.db,
      `SELECT password_hash FROM users WHERE id = ?`,
      req.authUser!.id
    )!;
    if (!verifyPassword(body.currentPassword, row.password_hash)) {
      return reply.code(400).send({ error: 'كلمة المرور الحالية غير صحيحة' });
    }
    const nowIso = new Date().toISOString();
    execute(
      req.db,
      `UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?`,
      hashPassword(body.newPassword),
      nowIso,
      req.authUser!.id
    );
    writeAuditLog(req.db, {
      userId: req.authUser!.id,
      sessionId: req.authUser!.sessionId,
      action: 'CHANGE_PASSWORD',
      entityType: 'USER',
      entityId: req.authUser!.id,
      ipAddress: req.ip,
      severity: 'SENSITIVE',
    });
    return { ok: true };
  });

  // Sessions Management
  app.get('/api/auth/sessions', { preHandler: requireAuth }, async (req) => {
    const isAdmin = req.authUser!.roleCode === 'SUPER_ADMIN' || req.authUser!.permissions.has('system.manage_users');
    if (isAdmin) {
      return queryAll(
        req.db,
        `SELECT s.id, s.user_id, u.username, u.full_name, s.device_id, s.device_name,
                s.ip_address, s.is_active, s.last_activity_at, s.expires_at, s.revoked_at, s.created_at
         FROM user_sessions s JOIN users u ON u.id = s.user_id
         ORDER BY s.created_at DESC LIMIT 200`
      );
    }
    return queryAll(
      req.db,
      `SELECT id, user_id, device_id, device_name, ip_address, is_active, last_activity_at, expires_at, revoked_at, created_at
       FROM user_sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`,
      req.authUser!.id
    );
  });

  app.delete('/api/auth/sessions/:id', { preHandler: requireAuth }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const sess = queryOne<{ id: number; user_id: number }>(
      req.db,
      `SELECT id, user_id FROM user_sessions WHERE id = ?`,
      id
    );
    if (!sess) return reply.code(404).send({ error: 'الجلسة غير موجودة' });
    const isAdmin = req.authUser!.roleCode === 'SUPER_ADMIN' || req.authUser!.permissions.has('system.manage_users');
    if (!isAdmin && sess.user_id !== req.authUser!.id) {
      return reply.code(403).send({ error: 'غير مصرح بإنهاء جلسة مستخدم آخر' });
    }
    execute(
      req.db,
      `UPDATE user_sessions SET is_active = 0, revoked_at = ? WHERE id = ?`,
      new Date().toISOString(),
      id
    );
    return { ok: true };
  });

  // Roles & Permissions
  app.get('/api/permissions', { preHandler: requireAuth }, async (req) => {
    return queryAll(req.db, `SELECT * FROM permissions ORDER BY module, action`);
  });

  app.get('/api/roles', { preHandler: requireAuth }, async (req) => {
    const roles = queryAll<{ id: number; code: string; name: string; description: string; is_system: number }>(
      req.db,
      `SELECT * FROM roles ORDER BY id ASC`
    );
    return roles.map((r) => {
      const perms = queryAll<{ code: string }>(
        req.db,
        `SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ?`,
        r.id
      );
      return { ...r, permissions: perms.map((p) => p.code) };
    });
  });

  app.post('/api/roles', { preHandler: requirePermission('system.manage_users') }, async (req) => {
    const schema = z.object({
      code: z.string().min(2),
      name: z.string().min(2),
      description: z.string().optional(),
      permissions: z.array(z.string()),
    });
    const body = schema.parse(req.body);
    return withTransaction(req.db, () => {
      const res = execute(
        req.db,
        `INSERT INTO roles (code, name, description, is_system, created_at) VALUES (?, ?, ?, 0, ?)`,
        body.code.toUpperCase(),
        body.name,
        body.description ?? '',
        new Date().toISOString()
      );
      for (const pCode of body.permissions) {
        const p = queryOne<{ id: number }>(req.db, `SELECT id FROM permissions WHERE code = ?`, pCode);
        if (p) {
          execute(
            req.db,
            `INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`,
            res.lastInsertRowid,
            p.id
          );
        }
      }
      return { id: res.lastInsertRowid };
    });
  });

  app.put('/api/roles/:id', { preHandler: requirePermission('system.manage_users') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const schema = z.object({
      name: z.string().min(2),
      description: z.string().optional(),
      permissions: z.array(z.string()),
    });
    const body = schema.parse(req.body);
    const existing = queryOne<{ id: number }>(req.db, `SELECT id FROM roles WHERE id = ?`, id);
    if (!existing) return reply.code(404).send({ error: 'الدور غير موجود' });

    withTransaction(req.db, () => {
      execute(req.db, `UPDATE roles SET name = ?, description = ? WHERE id = ?`, body.name, body.description ?? '', id);
      execute(req.db, `DELETE FROM role_permissions WHERE role_id = ?`, id);
      for (const pCode of body.permissions) {
        const p = queryOne<{ id: number }>(req.db, `SELECT id FROM permissions WHERE code = ?`, pCode);
        if (p) {
          execute(req.db, `INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`, id, p.id);
        }
      }
      writeAuditLog(req.db, {
        userId: req.authUser!.id,
        action: 'UPDATE_ROLE_PERMISSIONS',
        entityType: 'ROLE',
        entityId: id,
        newValues: { permissionsCount: body.permissions.length },
        severity: 'SENSITIVE',
      });
    });
    return { ok: true };
  });

  // Users CRUD
  app.get('/api/users', { preHandler: requirePermission('system.manage_users') }, async (req) => {
    const users = queryAll<{
      id: number;
      username: string;
      full_name: string;
      role_id: number;
      role_code: string;
      role_name: string;
      branch_id: number;
      branch_name: string;
      sales_rep_id: number | null;
      max_discount_pct_scaled: number;
      allowed_devices_limit: number;
      is_active: number;
      locked_until: string | null;
      last_login_at: string | null;
    }>(
      req.db,
      `SELECT u.id, u.username, u.full_name, u.role_id, r.code AS role_code, r.name AS role_name,
              u.branch_id, b.name AS branch_name, u.sales_rep_id, u.max_discount_pct_scaled,
              u.allowed_devices_limit, u.is_active, u.locked_until, u.last_login_at
       FROM users u
       JOIN roles r ON r.id = u.role_id
       JOIN branches b ON b.id = u.branch_id
       ORDER BY u.id ASC`
    );
    return users.map((u) => ({
      ...u,
      scopes: queryAll(req.db, `SELECT scope_type, scope_entity_id FROM user_scopes WHERE user_id = ?`, u.id),
    }));
  });

  app.post('/api/users', { preHandler: requirePermission('system.manage_users') }, async (req, reply) => {
    const schema = z.object({
      username: z.string().min(3),
      fullName: z.string().min(2),
      password: z.string().min(6),
      roleId: z.number().int().positive(),
      branchId: z.number().int().positive(),
      salesRepId: z.number().int().positive().nullable().optional(),
      maxDiscountPct: z.number().min(0).max(100).default(0),
      allowedDevicesLimit: z.number().int().min(1).default(3),
      scopes: z
        .array(
          z.object({
            scopeType: z.enum(['BRANCH', 'REGION', 'WAREHOUSE', 'ACCOUNT']),
            scopeEntityId: z.number().int().positive(),
          })
        )
        .optional(),
    });
    const body = schema.parse(req.body);
    const exists = queryOne<{ id: number }>(req.db, `SELECT id FROM users WHERE username = ?`, body.username.trim());
    if (exists) return reply.code(409).send({ error: 'اسم المستخدم مسجل بالفعل' });

    const nowIso = new Date().toISOString();
    const id = withTransaction(req.db, () => {
      const res = execute(
        req.db,
        `INSERT INTO users (
          username, full_name, password_hash, role_id, branch_id, sales_rep_id,
          max_discount_pct_scaled, allowed_devices_limit, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        body.username.trim(),
        body.fullName,
        hashPassword(body.password),
        body.roleId,
        body.branchId,
        body.salesRepId ?? null,
        toScaledPct(body.maxDiscountPct),
        body.allowedDevicesLimit,
        nowIso,
        nowIso
      );
      for (const s of body.scopes ?? []) {
        execute(
          req.db,
          `INSERT OR IGNORE INTO user_scopes (user_id, scope_type, scope_entity_id) VALUES (?, ?, ?)`,
          res.lastInsertRowid,
          s.scopeType,
          s.scopeEntityId
        );
      }
      writeAuditLog(req.db, {
        userId: req.authUser!.id,
        action: 'CREATE_USER',
        entityType: 'USER',
        entityId: res.lastInsertRowid,
        newValues: { username: body.username, roleId: body.roleId },
        severity: 'SENSITIVE',
      });
      return res.lastInsertRowid;
    });
    return reply.code(201).send({ id });
  });

  app.put('/api/users/:id', { preHandler: requirePermission('system.manage_users') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const schema = z.object({
      fullName: z.string().min(2),
      roleId: z.number().int().positive(),
      branchId: z.number().int().positive(),
      salesRepId: z.number().int().positive().nullable().optional(),
      maxDiscountPct: z.number().min(0).max(100).default(0),
      allowedDevicesLimit: z.number().int().min(1).default(3),
      isActive: z.boolean().default(true),
      unlockAccount: z.boolean().optional(),
      scopes: z
        .array(
          z.object({
            scopeType: z.enum(['BRANCH', 'REGION', 'WAREHOUSE', 'ACCOUNT']),
            scopeEntityId: z.number().int().positive(),
          })
        )
        .optional(),
    });
    const body = schema.parse(req.body);
    const existing = queryOne<{ id: number; username: string }>(req.db, `SELECT id, username FROM users WHERE id = ?`, id);
    if (!existing) return reply.code(404).send({ error: 'المستخدم غير موجود' });

    withTransaction(req.db, () => {
      execute(
        req.db,
        `UPDATE users SET full_name = ?, role_id = ?, branch_id = ?, sales_rep_id = ?,
         max_discount_pct_scaled = ?, allowed_devices_limit = ?, is_active = ?,
         failed_login_count = CASE WHEN ? = 1 THEN 0 ELSE failed_login_count END,
         locked_until = CASE WHEN ? = 1 THEN NULL ELSE locked_until END,
         updated_at = ?
         WHERE id = ?`,
        body.fullName,
        body.roleId,
        body.branchId,
        body.salesRepId ?? null,
        toScaledPct(body.maxDiscountPct),
        body.allowedDevicesLimit,
        body.isActive ? 1 : 0,
        body.unlockAccount ? 1 : 0,
        body.unlockAccount ? 1 : 0,
        new Date().toISOString(),
        id
      );

      if (body.scopes) {
        execute(req.db, `DELETE FROM user_scopes WHERE user_id = ?`, id);
        for (const s of body.scopes) {
          execute(
            req.db,
            `INSERT OR IGNORE INTO user_scopes (user_id, scope_type, scope_entity_id) VALUES (?, ?, ?)`,
            id,
            s.scopeType,
            s.scopeEntityId
          );
        }
      }
      if (!body.isActive) {
        execute(
          req.db,
          `UPDATE user_sessions SET is_active = 0, revoked_at = ? WHERE user_id = ? AND is_active = 1`,
          new Date().toISOString(),
          id
        );
      }
      writeAuditLog(req.db, {
        userId: req.authUser!.id,
        action: 'UPDATE_USER',
        entityType: 'USER',
        entityId: id,
        newValues: body,
        severity: 'SENSITIVE',
      });
    });
    return { ok: true };
  });

  app.post('/api/users/:id/reset-password', { preHandler: requirePermission('system.manage_users') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const schema = z.object({ newPassword: z.string().min(6) });
    const body = schema.parse(req.body);
    const existing = queryOne<{ id: number }>(req.db, `SELECT id FROM users WHERE id = ?`, id);
    if (!existing) return reply.code(404).send({ error: 'المستخدم غير موجود' });

    execute(
      req.db,
      `UPDATE users SET password_hash = ?, must_change_password = 1, failed_login_count = 0, locked_until = NULL, updated_at = ? WHERE id = ?`,
      hashPassword(body.newPassword),
      new Date().toISOString(),
      id
    );
    writeAuditLog(req.db, {
      userId: req.authUser!.id,
      action: 'ADMIN_RESET_PASSWORD',
      entityType: 'USER',
      entityId: id,
      severity: 'CRITICAL',
    });
    return { ok: true };
  });
}
