import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { todayInTimezone } from '@print-master/shared';
import { buildApp } from './app.js';
import { createEncryptedBackup } from './engines/backup.engine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const port = Number(process.env.PORT ?? 4000);
const host = process.env.HOST ?? '0.0.0.0';
const backupDir = process.env.PM_BACKUP_DIR ?? path.resolve(__dirname, '../../../data/backups');
const backupPassphrase = process.env.PRINT_MASTER_BACKUP_KEY || 'PRINT-MASTER-ERP-LOCAL-BACKUP-KEY-2026';

const { app, db } = await buildApp({ serveWeb: true, backupDir });

// Automated Daily Encrypted Backup (runs once per day on startup + every 6h, keeps last 30 auto backups)
function ensureDailyAutoBackup(): void {
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    const today = todayInTimezone();
    const prefix = `print_master_auto_${today}`;
    const hasTodayFile = fs.readdirSync(backupDir).some((f) => f.startsWith(prefix) && f.endsWith('.pmerp.bak'));
    if (!hasTodayFile) {
      createEncryptedBackup(db, {
        backupDir,
        backupType: 'AUTO',
        passphrase: backupPassphrase,
        userId: null,
      });
      console.log(`[AUTO BACKUP] Daily encrypted backup created for ${today}`);
    }
    // Prune auto backup files older than the newest 30
    const autoFiles = fs
      .readdirSync(backupDir)
      .filter((f) => f.endsWith('.pmerp.bak') && f.toLowerCase().includes('auto'))
      .map((f) => ({ name: f, full: path.join(backupDir, f), mtime: fs.statSync(path.join(backupDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    for (const old of autoFiles.slice(30)) {
      try {
        fs.unlinkSync(old.full);
      } catch {
        // ignore
      }
    }
  } catch (err) {
    console.error('[AUTO BACKUP FAILED]', err);
  }
}

setTimeout(ensureDailyAutoBackup, 3000).unref();
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const timer = setInterval(ensureDailyAutoBackup, SIX_HOURS_MS);
timer.unref();

await app.listen({ port, host });
console.log(`PRINT MASTER ERP Server running on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
