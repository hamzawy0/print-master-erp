import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { createEncryptedBackup } from './engines/backup.engine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const port = Number(process.env.PORT ?? 4000);
const host = process.env.HOST ?? '0.0.0.0';
const backupDir = process.env.PM_BACKUP_DIR ?? path.resolve(__dirname, '../../../data/backups');
const backupPassphrase = process.env.PRINT_MASTER_BACKUP_KEY || 'PRINT-MASTER-ERP-LOCAL-BACKUP-KEY-2026';

const { app, db } = await buildApp({ serveWeb: true, backupDir });

// Automated Daily Encrypted Backup Scheduler (runs every 24h while server is alive)
const DAILY_MS = 24 * 60 * 60 * 1000;
const timer = setInterval(() => {
  try {
    createEncryptedBackup(db, {
      backupDir,
      backupType: 'AUTO',
      passphrase: backupPassphrase,
      userId: null,
    });
  } catch (err) {
    console.error('[AUTO BACKUP FAILED]', err);
  }
}, DAILY_MS);
timer.unref();

await app.listen({ port, host });
console.log(`PRINT MASTER ERP Server running on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
