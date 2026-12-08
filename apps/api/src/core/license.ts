import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppDb, execute, queryOne } from '../db/connection.js';

const LICENSE_SALT = 'PMERP-LIC-2026-HMZ:';

function sha256(val: string): string {
  return crypto.createHash('sha256').update(LICENSE_SALT + val).digest('hex');
}

// 8-digit numeric codes stored only as salted SHA-256 digests:
// Trial (60 days / 2 months, strictly single-use per machine): 48291736
// Lifetime (permanent activation): 95738421
const TRIAL_CODE_HASH = sha256('48291736');
const LIFETIME_CODE_HASH = sha256('95738421');
const TRIAL_DAYS = 60;

export interface LicenseStateRecord {
  mode: 'UNACTIVATED' | 'TRIAL' | 'LIFETIME';
  trialUsed: boolean;
  activatedAt: string | null;
  expiresAt: string | null;
  machineHash?: string;
}

export interface LicenseStatusResponse {
  status: 'UNACTIVATED' | 'TRIAL_ACTIVE' | 'TRIAL_EXPIRED' | 'LIFETIME';
  isActivated: boolean;
  trialUsed: boolean;
  activatedAt: string | null;
  expiresAt: string | null;
  daysRemaining: number | null;
}

function getMachineHash(): string {
  const raw = `${os.hostname()}|${os.platform()}|${os.arch()}|${os.userInfo().username}`;
  return crypto.createHash('sha256').update('PMERP-MCH:' + raw).digest('hex').slice(0, 24);
}

function getLockFilePath(storageDir: string): string {
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
    return path.join(storageDir, 'lic_state.dat');
  }
  const baseDir = process.env.LOCALAPPDATA || os.homedir();
  return path.join(baseDir, 'PrintMasterERP', 'lic_state.dat');
}

function readLockFile(lockPath: string): LicenseStateRecord | null {
  try {
    if (!fs.existsSync(lockPath)) return null;
    const b64 = fs.readFileSync(lockPath, 'utf8').trim();
    const json = Buffer.from(b64, 'base64').toString('utf8');
    const parsed = JSON.parse(json) as Partial<LicenseStateRecord>;
    return {
      mode: parsed.mode === 'LIFETIME' ? 'LIFETIME' : parsed.mode === 'TRIAL' ? 'TRIAL' : 'UNACTIVATED',
      trialUsed: Boolean(parsed.trialUsed),
      activatedAt: parsed.activatedAt ?? null,
      expiresAt: parsed.expiresAt ?? null,
      machineHash: parsed.machineHash,
    };
  } catch {
    return null;
  }
}

function writeLockFile(lockPath: string, rec: LicenseStateRecord): void {
  try {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    const payload = Buffer.from(JSON.stringify(rec), 'utf8').toString('base64');
    fs.writeFileSync(lockPath, payload, 'utf8');
  } catch {
    // non-fatal if filesystem is read-only
  }
}

function readDbLicense(db: AppDb): LicenseStateRecord | null {
  const row = queryOne<{ print_settings_json: string | null }>(
    db,
    `SELECT print_settings_json FROM company_settings WHERE id = 1`
  );
  if (!row?.print_settings_json) return null;
  try {
    const parsed = JSON.parse(row.print_settings_json) as { license?: Partial<LicenseStateRecord> };
    if (!parsed.license) return null;
    const lic = parsed.license;
    return {
      mode: lic.mode === 'LIFETIME' ? 'LIFETIME' : lic.mode === 'TRIAL' ? 'TRIAL' : 'UNACTIVATED',
      trialUsed: Boolean(lic.trialUsed),
      activatedAt: lic.activatedAt ?? null,
      expiresAt: lic.expiresAt ?? null,
      machineHash: lic.machineHash,
    };
  } catch {
    return null;
  }
}

function saveDbLicense(db: AppDb, rec: LicenseStateRecord): void {
  const row = queryOne<{ print_settings_json: string | null }>(
    db,
    `SELECT print_settings_json FROM company_settings WHERE id = 1`
  );
  let json: Record<string, unknown> = {};
  if (row?.print_settings_json) {
    try {
      json = JSON.parse(row.print_settings_json) as Record<string, unknown>;
    } catch {
      json = {};
    }
  }
  json.license = rec;
  execute(
    db,
    `UPDATE company_settings SET print_settings_json = ?, updated_at = ? WHERE id = 1`,
    JSON.stringify(json),
    new Date().toISOString()
  );
}

function mergeRecords(a: LicenseStateRecord | null, b: LicenseStateRecord | null): LicenseStateRecord {
  const trialUsed = Boolean(a?.trialUsed || b?.trialUsed);
  if (a?.mode === 'LIFETIME' || b?.mode === 'LIFETIME') {
    const src = a?.mode === 'LIFETIME' ? a : b!;
    return { mode: 'LIFETIME', trialUsed, activatedAt: src.activatedAt, expiresAt: null, machineHash: getMachineHash() };
  }
  if (a?.mode === 'TRIAL' || b?.mode === 'TRIAL') {
    // Pick the earliest expiration if both exist to prevent clock/db tampering
    const src = a?.mode === 'TRIAL' && b?.mode === 'TRIAL'
      ? ((a.expiresAt ?? '') <= (b.expiresAt ?? '') ? a : b)
      : (a?.mode === 'TRIAL' ? a : b!);
    return { mode: 'TRIAL', trialUsed: true, activatedAt: src.activatedAt, expiresAt: src.expiresAt, machineHash: getMachineHash() };
  }
  return { mode: 'UNACTIVATED', trialUsed, activatedAt: null, expiresAt: null, machineHash: getMachineHash() };
}

export function getLicenseStatus(db: AppDb, storageDir: string): LicenseStatusResponse {
  const lockPath = getLockFilePath(storageDir);
  let merged = mergeRecords(readDbLicense(db), readLockFile(lockPath));

  // Auto-start FREE 2-month (60-day) trial on very first launch without requiring any code.
  // Locked to machine + DB so deleting or reinstalling never resets the 60-day period.
  if (merged.mode === 'UNACTIVATED' && !merged.trialUsed) {
    const now = new Date();
    const exp = new Date(now.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
    merged = {
      mode: 'TRIAL',
      trialUsed: true,
      activatedAt: now.toISOString(),
      expiresAt: exp.toISOString(),
      machineHash: getMachineHash(),
    };
    saveDbLicense(db, merged);
    writeLockFile(lockPath, merged);
  }

  if (merged.mode === 'LIFETIME') {
    return {
      status: 'LIFETIME',
      isActivated: true,
      trialUsed: merged.trialUsed,
      activatedAt: merged.activatedAt,
      expiresAt: null,
      daysRemaining: null,
    };
  }

  if (merged.mode === 'TRIAL' && merged.expiresAt) {
    const nowMs = Date.now();
    const expMs = new Date(merged.expiresAt).getTime();
    const diffDays = Math.ceil((expMs - nowMs) / (1000 * 60 * 60 * 24));
    if (diffDays > 0) {
      return {
        status: 'TRIAL_ACTIVE',
        isActivated: true,
        trialUsed: true,
        activatedAt: merged.activatedAt,
        expiresAt: merged.expiresAt,
        daysRemaining: diffDays,
      };
    }
    return {
      status: 'TRIAL_EXPIRED',
      isActivated: false,
      trialUsed: true,
      activatedAt: merged.activatedAt,
      expiresAt: merged.expiresAt,
      daysRemaining: 0,
    };
  }

  return {
    status: 'TRIAL_EXPIRED',
    isActivated: false,
    trialUsed: true,
    activatedAt: merged.activatedAt,
    expiresAt: merged.expiresAt,
    daysRemaining: 0,
  };
}

export function activateLicenseCode(
  db: AppDb,
  storageDir: string,
  rawCode: string
): { ok: true; license: LicenseStatusResponse; message: string } | { ok: false; error: string } {
  const code = rawCode.trim();
  if (!/^\d{8}$/.test(code)) {
    return { ok: false, error: 'كود التفعيل يجب أن يتكون من 8 أرقام فقط' };
  }

  const digest = sha256(code);
  const lockPath = getLockFilePath(storageDir);
  const current = mergeRecords(readDbLicense(db), readLockFile(lockPath));
  const now = new Date();
  const nowIso = now.toISOString();

  if (digest === LIFETIME_CODE_HASH) {
    const next: LicenseStateRecord = {
      mode: 'LIFETIME',
      trialUsed: current.trialUsed,
      activatedAt: nowIso,
      expiresAt: null,
      machineHash: getMachineHash(),
    };
    saveDbLicense(db, next);
    writeLockFile(lockPath, next);
    return {
      ok: true,
      license: getLicenseStatus(db, storageDir),
      message: 'تم تفعيل النسخة الدائمة (مدى الحياة) بنجاح!',
    };
  }

  if (digest === TRIAL_CODE_HASH) {
    if (current.mode === 'LIFETIME') {
      return { ok: false, error: 'البرنامج مفعّل بالفعل مدى الحياة ولا يحتاج إلى كود تجريبي' };
    }
    if (current.trialUsed) {
      return {
        ok: false,
        error: 'تم استخدام كود التفعيل التجريبي مسبقًا على هذا الجهاز ولا يمكن إدخاله مرتين — يرجى إدخال كود التفعيل الدائم مدى الحياة',
      };
    }
    const exp = new Date(now.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
    const next: LicenseStateRecord = {
      mode: 'TRIAL',
      trialUsed: true,
      activatedAt: nowIso,
      expiresAt: exp.toISOString(),
      machineHash: getMachineHash(),
    };
    saveDbLicense(db, next);
    writeLockFile(lockPath, next);
    return {
      ok: true,
      license: getLicenseStatus(db, storageDir),
      message: `تم تفعيل النسخة التجريبية بنجاح لمدة شهرين (${TRIAL_DAYS} يومًا)`,
    };
  }

  return { ok: false, error: 'كود التفعيل غير صحيح — يرجى التأكد من الأرقام الثمانية والمحاولة مرة أخرى' };
}
