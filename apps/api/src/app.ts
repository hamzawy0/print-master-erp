import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { requirePermission } from './core/security.js';
import { bootstrapDatabase } from './db/bootstrap.js';
import { AppDb, openDatabase } from './db/connection.js';
import { loadOptionalDemoData } from './db/demoSeed.js';
import { accountingRoutes } from './modules/accounting/accounting.routes.js';
import { assetsPartnersRoutes } from './modules/assets_partners/assets_partners.routes.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { commissionsControlRoutes } from './modules/commissions_control/commissions_control.routes.js';
import { inventoryRoutes } from './modules/inventory/inventory.routes.js';
import { partiesRoutes } from './modules/parties/parties.routes.js';
import { payrollRoutes } from './modules/payroll/payroll.routes.js';
import { printAndCrudRoutes } from './modules/print_and_crud/print_and_crud.routes.js';
import { productionRoutes } from './modules/production/production.routes.js';
import { purchasingRoutes } from './modules/purchasing/purchasing.routes.js';
import { reportCenterRoutes } from './modules/reports_dashboard/report_center.routes.js';
import { reportsDashboardRoutes } from './modules/reports_dashboard/reports_dashboard.routes.js';
import { salesRoutes } from './modules/sales/sales.routes.js';
import { settingsRoutes } from './modules/settings/settings.routes.js';
import { treasuryRoutes } from './modules/treasury/treasury.routes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface BuildAppOptions {
  dbPath?: string;
  storageDir?: string;
  backupDir?: string;
  serveWeb?: boolean;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<{ app: FastifyInstance; db: AppDb }> {
  const rootDataDir = path.resolve(__dirname, '../../../data');
  const dbPath = options.dbPath ?? process.env.PM_DB_PATH ?? path.join(rootDataDir, 'print_master.db');
  const storageDir = options.storageDir ?? process.env.PM_STORAGE_DIR ?? path.join(rootDataDir, 'storage');
  const backupDir = options.backupDir ?? process.env.PM_BACKUP_DIR ?? path.join(rootDataDir, 'backups');

  fs.mkdirSync(storageDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });

  const db = openDatabase(dbPath);
  bootstrapDatabase(db);

  const app = Fastify({ logger: false });

  await app.register(cookie);
  await app.register(cors, {
    origin: true,
    credentials: true,
  });
  await app.register(multipart, { limits: { fileSize: 25 * 1024 * 1024 } });

  app.decorateRequest('db', { getter: () => db });

  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: 'بيانات الإدخال غير مكتملة أو غير صالحة',
        details: error.errors,
      });
    }
    const statusCode = (error as { statusCode?: number }).statusCode ?? 400;
    return reply.code(statusCode).send({
      error: error instanceof Error ? error.message : 'حدث خطأ غير متوقع',
    });
  });

  app.get('/api/health', async () => ({
    ok: true,
    system: 'PRINT MASTER ERP',
    timestamp: new Date().toISOString(),
    offlineReady: true,
  }));

  app.post('/api/settings/seed-demo', { preHandler: requirePermission('settings.edit') }, async (req) => {
    return loadOptionalDemoData(req.db, req.authUser!.id);
  });

  // Register all ERP domain modules
  await app.register(authRoutes);
  await settingsRoutes(app, { storageDir });
  await app.register(partiesRoutes);
  await app.register(payrollRoutes);
  await inventoryRoutes(app, { storageDir });
  await app.register(purchasingRoutes);
  await app.register(salesRoutes);
  await app.register(productionRoutes);
  await app.register(accountingRoutes);
  await app.register(treasuryRoutes);
  await app.register(assetsPartnersRoutes);
  await commissionsControlRoutes(app, { storageDir, backupDir });
  await app.register(reportsDashboardRoutes);
  await app.register(reportCenterRoutes);
  await app.register(printAndCrudRoutes);

  // Serve local storage files
  await app.register(fastifyStatic, {
    root: storageDir,
    prefix: '/storage/',
    decorateReply: false,
  });

  // Serve compiled Web UI offline bundle in production / LAN mode
  const webDistDir = path.resolve(__dirname, '../../../apps/web/dist');
  const altWebDist = path.resolve(__dirname, '../../web/dist');
  const staticDist = fs.existsSync(webDistDir) ? webDistDir : fs.existsSync(altWebDist) ? altWebDist : null;

  if (options.serveWeb !== false && staticDist) {
    await app.register(fastifyStatic, {
      root: staticDist,
      prefix: '/',
      decorateReply: true,
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) {
        return reply.code(404).send({ error: 'المسار غير موجود' });
      }
      return reply.sendFile('index.html');
    });
  }

  app.addHook('onClose', async () => {
    try {
      db.raw.close();
    } catch {
      // ignore
    }
  });

  return { app, db };
}
