import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { AppDb, execute, queryOne } from '../db/connection.js';
import { createNotification } from './notifications.engine.js';

const BACKUP_MAGIC = Buffer.from('PMERP_ENC_V1');

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return crypto.scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
}

export function createEncryptedBackup(
  db: AppDb,
  options: {
    backupDir: string;
    backupType: 'AUTO' | 'MANUAL' | 'PRE_MIGRATION';
    passphrase: string;
    userId?: number | null;
  }
): {
  backupLogId: number;
  filePath: string;
  fileSizeBytes: number;
  sha256Checksum: string;
  restoreVerified: boolean;
} {
  fs.mkdirSync(options.backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const tmpSnap = path.join(os.tmpdir(), `pmerp_snap_${stamp}_${process.pid}.db`);
  const outPath = path.join(options.backupDir, `print_master_${options.backupType.toLowerCase()}_${stamp}.pmerp.bak`);

  try {
    // Consistent online snapshot using VACUUM INTO
    if (fs.existsSync(tmpSnap)) fs.unlinkSync(tmpSnap);
    const escapedPath = tmpSnap.replace(/'/g, "''");
    db.raw.exec(`VACUUM INTO '${escapedPath}';`);

    const plainDb = fs.readFileSync(tmpSnap);
    const compressed = zlib.gzipSync(plainDb, { level: 6 });

    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = deriveKey(options.passphrase, salt);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
    const authTag = cipher.getAuthTag();

    // Format: MAGIC (12B) + SALT (16B) + IV (12B) + TAG (16B) + CIPHERTEXT
    const payload = Buffer.concat([BACKUP_MAGIC, salt, iv, authTag, encrypted]);
    fs.writeFileSync(outPath, payload);

    const sha256Checksum = crypto.createHash('sha256').update(payload).digest('hex');
    const fileSizeBytes = payload.byteLength;

    // Immediately verify restore integrity in an isolated temp DB
    const verification = testRestoreBackupFile(outPath, options.passphrase);
    const now = new Date().toISOString();

    const logRes = execute(
      db,
      `INSERT INTO backup_logs (
        backup_type, file_path, file_size_bytes, sha256_checksum, is_encrypted,
        status, restore_tested_at, error_message, created_by, created_at
      ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
      options.backupType,
      outPath,
      fileSizeBytes,
      sha256Checksum,
      verification.ok ? 'RESTORE_VERIFIED' : 'FAILED',
      verification.ok ? now : null,
      verification.ok ? null : verification.error ?? 'Restore check failed',
      options.userId ?? null,
      now
    );

    if (!verification.ok) {
      createNotification(db, {
        ruleCode: 'BACKUP_FAILED',
        severity: 'CRITICAL',
        title: 'فشل التحقق من النسخة الاحتياطية',
        message: verification.error ?? 'تعذر التحقق من سلامة النسخة الاحتياطية',
        entityType: 'BACKUP',
        entityId: logRes.lastInsertRowid,
      });
      throw new Error(`فشل فحص سلامة النسخة الاحتياطية: ${verification.error}`);
    }

    return {
      backupLogId: logRes.lastInsertRowid,
      filePath: outPath,
      fileSizeBytes,
      sha256Checksum,
      restoreVerified: verification.ok,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    execute(
      db,
      `INSERT INTO backup_logs (
        backup_type, file_path, file_size_bytes, is_encrypted, status, error_message, created_by, created_at
      ) VALUES (?, ?, 0, 1, 'FAILED', ?, ?, ?)`,
      options.backupType,
      outPath,
      msg,
      options.userId ?? null,
      new Date().toISOString()
    );
    createNotification(db, {
      ruleCode: 'BACKUP_FAILED',
      severity: 'CRITICAL',
      title: 'فشل إنشاء النسخة الاحتياطية',
      message: msg,
    });
    throw err;
  } finally {
    if (fs.existsSync(tmpSnap)) {
      try {
        fs.unlinkSync(tmpSnap);
      } catch {
        // ignore
      }
    }
  }
}

export function decryptBackupToBuffer(backupFilePath: string, passphrase: string): Buffer {
  const buf = fs.readFileSync(backupFilePath);
  const magic = buf.subarray(0, BACKUP_MAGIC.length);
  if (!magic.equals(BACKUP_MAGIC)) {
    throw new Error('صيغة ملف النسخة الاحتياطية غير صالحة');
  }
  let offset = BACKUP_MAGIC.length;
  const salt = buf.subarray(offset, offset + 16);
  offset += 16;
  const iv = buf.subarray(offset, offset + 12);
  offset += 12;
  const tag = buf.subarray(offset, offset + 16);
  offset += 16;
  const ciphertext = buf.subarray(offset);

  const key = deriveKey(passphrase, salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return zlib.gunzipSync(compressed);
}

export function testRestoreBackupFile(
  backupFilePath: string,
  passphrase: string
): {
  ok: boolean;
  integrityCheck?: string;
  trialBalanceBalanced?: boolean;
  journalCount?: number;
  error?: string;
} {
  const tmpTestDb = path.join(os.tmpdir(), `pmerp_verify_${Date.now()}_${process.pid}.db`);
  try {
    const dbBytes = decryptBackupToBuffer(backupFilePath, passphrase);
    fs.writeFileSync(tmpTestDb, dbBytes);

    const testConn = new DatabaseSync(tmpTestDb);
    try {
      const integ = testConn.prepare('PRAGMA integrity_check;').get() as { integrity_check: string };
      const tb = testConn
        .prepare(
          `SELECT COALESCE(SUM(total_debit_minor), 0) AS dr,
                  COALESCE(SUM(total_credit_minor), 0) AS cr,
                  COUNT(*) AS cnt
           FROM journal_entries WHERE status IN ('POSTED', 'REVERSED')`
        )
        .get() as { dr: number; cr: number; cnt: number };

      const isBalanced = tb.dr === tb.cr;
      if (integ.integrity_check !== 'ok' || !isBalanced) {
        return {
          ok: false,
          integrityCheck: integ.integrity_check,
          trialBalanceBalanced: isBalanced,
          error: `Integrity: ${integ.integrity_check}, TrialBalanceBalanced: ${isBalanced}`,
        };
      }
      return {
        ok: true,
        integrityCheck: integ.integrity_check,
        trialBalanceBalanced: true,
        journalCount: tb.cnt,
      };
    } finally {
      testConn.close();
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (fs.existsSync(tmpTestDb)) {
      try {
        fs.unlinkSync(tmpTestDb);
      } catch {
        // ignore
      }
    }
  }
}

export function restoreDatabaseFromBackup(
  db: AppDb,
  backupFilePath: string,
  passphrase: string
): { ok: boolean; restoredBytes: number } {
  const check = testRestoreBackupFile(backupFilePath, passphrase);
  if (!check.ok) {
    throw new Error(`فشل التحقق من النسخة قبل الاستعادة: ${check.error}`);
  }
  if (db.dbPath === ':memory:') {
    throw new Error('الاستعادة المباشرة تتطلب قاعدة بيانات ملفية');
  }
  const dbBytes = decryptBackupToBuffer(backupFilePath, passphrase);
  // Save a safety copy before replacing
  const safetyCopy = `${db.dbPath}.pre_restore_${Date.now()}.bak`;
  fs.copyFileSync(db.dbPath, safetyCopy);

  // Close current SQLite handle, replace main + remove stale WAL/SHM, reopen cleanly
  db.raw.close();
  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(db.dbPath + suffix)) {
      fs.unlinkSync(db.dbPath + suffix);
    }
  }
  fs.writeFileSync(db.dbPath, dbBytes);
  const reopened = new DatabaseSync(db.dbPath);
  reopened.exec('PRAGMA journal_mode = WAL;');
  reopened.exec('PRAGMA foreign_keys = ON;');
  reopened.exec('PRAGMA busy_timeout = 10000;');
  db.raw = reopened;

  // Verify settings still readable
  const settings = queryOne<{ id: number }>(db, 'SELECT id FROM company_settings WHERE id = 1');
  if (!settings) {
    throw new Error('تمت الاستعادة ولكن بيانات الإعدادات الأساسية غير موجودة');
  }
  return { ok: true, restoredBytes: dbBytes.byteLength };
}
