import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { writeAuditLog } from '../../core/audit.js';
import { activateLicenseCode, getLicenseStatus } from '../../core/license.js';
import { requireAuth, requirePermission } from '../../core/security.js';
import { execute, queryAll, queryOne, withTransaction } from '../../db/connection.js';

export async function settingsRoutes(
  app: FastifyInstance,
  options: { storageDir: string }
): Promise<void> {
  // Public startup welcome splash config (no auth required so splash displays immediately on app launch)
  app.get('/api/public/welcome-config', async (req) => {
    const row = queryOne<{ company_name: string; press_name: string; logo_path: string | null; print_settings_json: string | null }>(
      req.db,
      `SELECT company_name, press_name, logo_path, print_settings_json FROM company_settings WHERE id = 1`
    );
    let welcomeSplashEnabled = true;
    let fullscreenOnStartup = true;
    if (row?.print_settings_json) {
      try {
        const parsed = JSON.parse(row.print_settings_json) as {
          welcomeSplashEnabled?: boolean;
          fullscreenOnStartup?: boolean;
        };
        if (typeof parsed.welcomeSplashEnabled === 'boolean') {
          welcomeSplashEnabled = parsed.welcomeSplashEnabled;
        }
        if (typeof parsed.fullscreenOnStartup === 'boolean') {
          fullscreenOnStartup = parsed.fullscreenOnStartup;
        }
      } catch {
        // defaults true
      }
    }
    return {
      welcomeSplashEnabled,
      fullscreenOnStartup,
      companyName: row?.company_name ?? 'PRINT MASTER ERP',
      pressName: row?.press_name ?? 'برنامج الحسابات',
      logoPath: row?.logo_path ?? null,
    };
  });

  // Public License / Activation Status & Activation Endpoint (8-digit numeric codes)
  app.get('/api/public/license-status', async (req) => {
    return getLicenseStatus(req.db, options.storageDir);
  });

  app.post('/api/public/license-activate', async (req, reply) => {
    const body = z.object({ code: z.string().min(1) }).parse(req.body);
    const res = activateLicenseCode(req.db, options.storageDir, body.code);
    if (!res.ok) {
      return reply.code(403).send({ error: res.error });
    }
    return res;
  });

  // Toggle Fullscreen on Startup (persists to DB + data/launch_config.json for PRINT_MASTER_ERP.exe)
  app.post('/api/settings/fullscreen-startup', { preHandler: requirePermission('settings.edit') }, async (req) => {
    const body = z.object({ enabled: z.boolean() }).parse(req.body);
    const row = queryOne<{ print_settings_json: string | null }>(
      req.db,
      `SELECT print_settings_json FROM company_settings WHERE id = 1`
    );
    let currentJson: Record<string, unknown> = {};
    if (row?.print_settings_json) {
      try {
        currentJson = JSON.parse(row.print_settings_json) as Record<string, unknown>;
      } catch {
        currentJson = {};
      }
    }
    currentJson.fullscreenOnStartup = body.enabled;
    execute(
      req.db,
      `UPDATE company_settings SET print_settings_json = ?, updated_at = ? WHERE id = 1`,
      JSON.stringify(currentJson),
      new Date().toISOString()
    );
    try {
      const launchConfigPath = path.resolve(options.storageDir, '..', 'launch_config.json');
      fs.writeFileSync(launchConfigPath, JSON.stringify({ fullscreen: body.enabled }, null, 2), 'utf8');
    } catch {
      // non-fatal
    }
    return { ok: true, fullscreenOnStartup: body.enabled };
  });

  // Protected toggle for Welcome Splash (password-verified server-side, password never exposed)
  app.post('/api/settings/welcome-splash', { preHandler: requirePermission('settings.edit') }, async (req, reply) => {
    const body = z
      .object({
        enabled: z.boolean(),
        password: z.string().min(1),
      })
      .parse(req.body);

    if (body.password.trim() !== '216185') {
      return reply.code(403).send({ error: 'كلمة المرور غير صحيحة' });
    }

    const row = queryOne<{ print_settings_json: string | null }>(
      req.db,
      `SELECT print_settings_json FROM company_settings WHERE id = 1`
    );
    let currentJson: Record<string, unknown> = {};
    if (row?.print_settings_json) {
      try {
        currentJson = JSON.parse(row.print_settings_json) as Record<string, unknown>;
      } catch {
        currentJson = {};
      }
    }
    currentJson.welcomeSplashEnabled = body.enabled;
    execute(
      req.db,
      `UPDATE company_settings SET print_settings_json = ?, updated_at = ? WHERE id = 1`,
      JSON.stringify(currentJson),
      new Date().toISOString()
    );
    writeAuditLog(req.db, {
      userId: req.authUser!.id,
      action: 'TOGGLE_WELCOME_SPLASH',
      entityType: 'COMPANY_SETTINGS',
      entityId: 1,
      newValues: { welcomeSplashEnabled: body.enabled },
      severity: 'SENSITIVE',
    });
    return { ok: true, welcomeSplashEnabled: body.enabled };
  });

  app.get('/api/settings', { preHandler: requireAuth }, async (req) => {
    const row = queryOne<Record<string, unknown>>(req.db, `SELECT * FROM company_settings WHERE id = 1`);
    return row;
  });

  app.put('/api/settings', { preHandler: requirePermission('settings.edit') }, async (req) => {
    const schema = z.object({
      company_name: z.string().min(1).optional(),
      press_name: z.string().min(1).optional(),
      address: z.string().nullable().optional(),
      phones_json: z.string().optional(),
      email: z.string().nullable().optional(),
      website: z.string().nullable().optional(),
      tax_reg_no: z.string().nullable().optional(),
      commercial_reg_no: z.string().nullable().optional(),
      default_currency: z.string().optional(),
      timezone: z.string().optional(),
      date_format: z.string().optional(),
      show_hijri: z.number().int().min(0).max(1).optional(),
      thousands_sep: z.string().optional(),
      decimal_sep: z.string().optional(),
      currency_decimals: z.number().int().min(0).max(4).optional(),
      qty_decimals: z.number().int().min(0).max(6).optional(),
      weight_decimals: z.number().int().min(0).max(6).optional(),
      rate_decimals: z.number().int().min(0).max(4).optional(),
      inventory_valuation_method: z.enum(['WEIGHTED_AVG', 'FIFO']).optional(),
      allow_negative_stock: z.number().int().min(0).max(1).optional(),
      require_manager_password_for_amend: z.number().int().min(0).max(1).optional(),
      max_failed_login_attempts: z.number().int().min(1).max(20).optional(),
      lockout_minutes: z.number().int().min(1).max(1440).optional(),
      invoice_settings_json: z.string().optional(),
      numbering_settings_json: z.string().optional(),
      warehouse_settings_json: z.string().optional(),
      production_settings_json: z.string().optional(),
      print_settings_json: z.string().optional(),
      whatsapp_settings_json: z.string().optional(),
      backup_settings_json: z.string().optional(),
      eta_settings_json: z.string().optional(),
    });
    const body = schema.parse(req.body);
    const oldVal = queryOne<Record<string, unknown>>(req.db, `SELECT * FROM company_settings WHERE id = 1`);

    const fields = Object.keys(body) as Array<keyof typeof body>;
    if (fields.length > 0) {
      const sets = fields.map((f) => `${String(f)} = ?`).join(', ');
      const vals = fields.map((f) => body[f] as string | number | null);
      execute(
        req.db,
        `UPDATE company_settings SET ${sets}, updated_at = ? WHERE id = 1`,
        ...vals,
        new Date().toISOString()
      );
      writeAuditLog(req.db, {
        userId: req.authUser!.id,
        action: 'UPDATE_COMPANY_SETTINGS',
        entityType: 'COMPANY_SETTINGS',
        entityId: 1,
        oldValues: oldVal,
        newValues: body,
        severity: 'SENSITIVE',
      });
    }
    return queryOne(req.db, `SELECT * FROM company_settings WHERE id = 1`);
  });

  app.post('/api/settings/logo', { preHandler: requirePermission('settings.edit') }, async (req, reply) => {
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'لم يتم إرفاق ملف الشعار' });
    const dir = path.join(options.storageDir, 'logos');
    fs.mkdirSync(dir, { recursive: true });
    const ext = path.extname(file.filename || '.png') || '.png';
    const fileName = `company_logo_${Date.now()}${ext}`;
    const fullPath = path.join(dir, fileName);
    const buf = await file.toBuffer();
    fs.writeFileSync(fullPath, buf);
    const publicRel = `/storage/logos/${fileName}`;
    execute(req.db, `UPDATE company_settings SET logo_path = ?, updated_at = ? WHERE id = 1`, publicRel, new Date().toISOString());
    return { logoPath: publicRel };
  });

  // Custom Invoice Branding: Logo PNG/JPG, Official Stamp/Signature PNG, Invoice Footer Terms & Header Note
  app.post('/api/settings/branding', { preHandler: requirePermission('settings.edit') }, async (req) => {
    const body = z
      .object({
        logoDataUrl: z.string().max(1_500_000).nullable().optional(),
        stampDataUrl: z.string().max(1_500_000).nullable().optional(),
        invoiceTerms: z.string().max(2000).optional(),
        invoiceHeaderNote: z.string().max(500).optional(),
        showLogoOnPrint: z.boolean().optional(),
        showStampOnPrint: z.boolean().optional(),
      })
      .parse(req.body);

    const row = queryOne<{ print_settings_json: string | null }>(
      req.db,
      `SELECT print_settings_json FROM company_settings WHERE id = 1`
    );
    let currentJson: Record<string, unknown> = {};
    if (row?.print_settings_json) {
      try {
        currentJson = JSON.parse(row.print_settings_json) as Record<string, unknown>;
      } catch {
        currentJson = {};
      }
    }
    if (body.logoDataUrl !== undefined) currentJson.logoDataUrl = body.logoDataUrl;
    if (body.stampDataUrl !== undefined) currentJson.stampDataUrl = body.stampDataUrl;
    if (body.invoiceTerms !== undefined) currentJson.invoiceTerms = body.invoiceTerms;
    if (body.invoiceHeaderNote !== undefined) currentJson.invoiceHeaderNote = body.invoiceHeaderNote;
    if (body.showLogoOnPrint !== undefined) currentJson.showLogoOnPrint = body.showLogoOnPrint;
    if (body.showStampOnPrint !== undefined) currentJson.showStampOnPrint = body.showStampOnPrint;

    execute(
      req.db,
      `UPDATE company_settings SET print_settings_json = ?, updated_at = ? WHERE id = 1`,
      JSON.stringify(currentJson),
      new Date().toISOString()
    );
    return { ok: true, branding: currentJson };
  });

  // Branches
  app.get('/api/branches', { preHandler: requireAuth }, async (req) => {
    return queryAll(req.db, `SELECT * FROM branches ORDER BY is_main DESC, id ASC`);
  });

  app.post('/api/branches', { preHandler: requirePermission('settings.create') }, async (req, reply) => {
    const schema = z.object({
      code: z.string().min(2),
      name: z.string().min(2),
      address: z.string().optional(),
      phone: z.string().optional(),
    });
    const body = schema.parse(req.body);
    const res = execute(
      req.db,
      `INSERT INTO branches (code, name, address, phone, is_main, is_active, created_at) VALUES (?, ?, ?, ?, 0, 1, ?)`,
      body.code.toUpperCase(),
      body.name,
      body.address ?? null,
      body.phone ?? null,
      new Date().toISOString()
    );
    return reply.code(201).send({ id: res.lastInsertRowid });
  });

  // Fiscal Years & Periods
  app.get('/api/fiscal-years', { preHandler: requireAuth }, async (req) => {
    const years = queryAll<{ id: number; code: string; name: string; start_date: string; end_date: string; status: string }>(
      req.db,
      `SELECT * FROM fiscal_years ORDER BY start_date DESC`
    );
    return years.map((y) => ({
      ...y,
      periods: queryAll(req.db, `SELECT * FROM fiscal_periods WHERE fiscal_year_id = ? ORDER BY period_no ASC`, y.id),
    }));
  });

  app.post('/api/fiscal-years', { preHandler: requirePermission('settings.create') }, async (req, reply) => {
    const schema = z.object({
      code: z.string().min(2),
      name: z.string().min(2),
      year: z.number().int().min(2020).max(2100),
    });
    const body = schema.parse(req.body);
    const now = new Date().toISOString();
    const fyId = withTransaction(req.db, () => {
      const fyRes = execute(
        req.db,
        `INSERT INTO fiscal_years (code, name, start_date, end_date, status, created_at) VALUES (?, ?, ?, ?, 'OPEN', ?)`,
        body.code,
        body.name,
        `${body.year}-01-01`,
        `${body.year}-12-31`,
        now
      );
      for (let m = 1; m <= 12; m++) {
        const lastDay = new Date(Date.UTC(body.year, m, 0)).getUTCDate();
        const mm = String(m).padStart(2, '0');
        execute(
          req.db,
          `INSERT INTO fiscal_periods (fiscal_year_id, period_no, name, start_date, end_date, status) VALUES (?, ?, ?, ?, ?, 'OPEN')`,
          fyRes.lastInsertRowid,
          m,
          `${body.year}-${mm}`,
          `${body.year}-${mm}-01`,
          `${body.year}-${mm}-${String(lastDay).padStart(2, '0')}`
        );
      }
      return fyRes.lastInsertRowid;
    });
    return reply.code(201).send({ id: fyId });
  });

  app.post('/api/fiscal-periods/:id/toggle', { preHandler: requirePermission('accounting.post') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const p = queryOne<{ id: number; status: string }>(req.db, `SELECT id, status FROM fiscal_periods WHERE id = ?`, id);
    if (!p) return reply.code(404).send({ error: 'الفترة غير موجودة' });
    const next = p.status === 'OPEN' ? 'CLOSED' : 'OPEN';
    execute(req.db, `UPDATE fiscal_periods SET status = ? WHERE id = ?`, next, id);
    writeAuditLog(req.db, {
      userId: req.authUser!.id,
      action: 'TOGGLE_FISCAL_PERIOD',
      entityType: 'FISCAL_PERIOD',
      entityId: id,
      newValues: { status: next },
      severity: 'SENSITIVE',
    });
    return { id, status: next };
  });

  // Document Sequences
  app.get('/api/sequences', { preHandler: requireAuth }, async (req) => {
    return queryAll(
      req.db,
      `SELECT ds.*, b.name AS branch_name, fy.code AS fiscal_year_code
       FROM document_sequences ds
       JOIN branches b ON b.id = ds.branch_id
       JOIN fiscal_years fy ON fy.id = ds.fiscal_year_id
       ORDER BY ds.doc_type ASC`
    );
  });

  // Saved User Views (Custom Columns & Favorite Filters)
  app.get('/api/user-views', { preHandler: requireAuth }, async (req) => {
    const screen = (req.query as { screenCode?: string }).screenCode;
    if (screen) {
      return queryAll(
        req.db,
        `SELECT * FROM saved_user_views WHERE user_id = ? AND screen_code = ? ORDER BY id DESC`,
        req.authUser!.id,
        screen
      );
    }
    return queryAll(req.db, `SELECT * FROM saved_user_views WHERE user_id = ? ORDER BY id DESC`, req.authUser!.id);
  });

  app.post('/api/user-views', { preHandler: requireAuth }, async (req) => {
    const schema = z.object({
      screenCode: z.string().min(1),
      viewName: z.string().min(1),
      filters: z.record(z.unknown()).default({}),
      visibleColumns: z.array(z.string()).default([]),
      isDefault: z.boolean().default(false),
    });
    const body = schema.parse(req.body);
    if (body.isDefault) {
      execute(
        req.db,
        `UPDATE saved_user_views SET is_default = 0 WHERE user_id = ? AND screen_code = ?`,
        req.authUser!.id,
        body.screenCode
      );
    }
    execute(
      req.db,
      `INSERT INTO saved_user_views (user_id, screen_code, view_name, filters_json, visible_columns_json, is_default, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, screen_code, view_name) DO UPDATE SET
         filters_json = excluded.filters_json,
         visible_columns_json = excluded.visible_columns_json,
         is_default = excluded.is_default`,
      req.authUser!.id,
      body.screenCode,
      body.viewName,
      JSON.stringify(body.filters),
      JSON.stringify(body.visibleColumns),
      body.isDefault ? 1 : 0,
      new Date().toISOString()
    );
    return { ok: true };
  });

  app.delete('/api/user-views/:id', { preHandler: requireAuth }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    execute(req.db, `DELETE FROM saved_user_views WHERE id = ? AND user_id = ?`, id, req.authUser!.id);
    return { ok: true };
  });
}
