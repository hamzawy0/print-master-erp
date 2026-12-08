import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface AppDb {
  raw: DatabaseSync;
  dbPath: string;
  txDepth: number;
}

export function resolveMigrationsDir(): string {
  // Works from both src/db and dist/db
  const candidates = [
    path.resolve(__dirname, '../../../../database/migrations'),
    path.resolve(__dirname, '../../../database/migrations'),
    path.resolve(process.cwd(), 'database/migrations'),
    path.resolve(process.cwd(), '../../database/migrations'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Could not locate database/migrations directory');
}

export function openDatabase(dbPath: string): AppDb {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const raw = new DatabaseSync(dbPath);
  raw.exec('PRAGMA journal_mode = WAL;');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec('PRAGMA busy_timeout = 10000;');
  raw.exec('PRAGMA synchronous = NORMAL;');

  const appDb: AppDb = { raw, dbPath, txDepth: 0 };
  runMigrations(appDb);
  return appDb;
}

export function runMigrations(db: AppDb): void {
  db.raw.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const migDir = resolveMigrationsDir();
  const files = fs
    .readdirSync(migDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const appliedRows = db.raw
    .prepare('SELECT version FROM schema_migrations')
    .all() as Array<{ version: string }>;
  const applied = new Set(appliedRows.map((r) => r.version));

  const pending = files.filter((f) => !applied.has(f));
  if (pending.length === 0) return;

  // Pre-migration safety backup for existing file DBs
  if (db.dbPath !== ':memory:' && applied.size > 0 && fs.existsSync(db.dbPath)) {
    const backupDir = path.join(path.dirname(db.dbPath), 'pre_migration_backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(db.dbPath, path.join(backupDir, `pre_mig_${stamp}.db`));
  }

  for (const file of pending) {
    const sql = fs.readFileSync(path.join(migDir, file), 'utf8');
    withTransaction(db, () => {
      db.raw.exec(sql);
      db.raw
        .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(file, new Date().toISOString());
    });
  }
}

export function withTransaction<T>(db: AppDb, fn: () => T): T {
  const isRoot = db.txDepth === 0;
  const savepoint = `sp_${db.txDepth}`;
  if (isRoot) {
    db.raw.exec('BEGIN IMMEDIATE;');
  } else {
    db.raw.exec(`SAVEPOINT ${savepoint};`);
  }
  db.txDepth += 1;
  try {
    const result = fn();
    db.txDepth -= 1;
    if (isRoot) {
      db.raw.exec('COMMIT;');
    } else {
      db.raw.exec(`RELEASE SAVEPOINT ${savepoint};`);
    }
    return result;
  } catch (err) {
    db.txDepth -= 1;
    try {
      if (isRoot) {
        db.raw.exec('ROLLBACK;');
      } else {
        db.raw.exec(`ROLLBACK TO SAVEPOINT ${savepoint};`);
        db.raw.exec(`RELEASE SAVEPOINT ${savepoint};`);
      }
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

export function queryOne<T = Record<string, unknown>>(
  db: AppDb,
  sql: string,
  ...params: Array<string | number | bigint | Uint8Array | null>
): T | undefined {
  return db.raw.prepare(sql).get(...params) as T | undefined;
}

export function queryAll<T = Record<string, unknown>>(
  db: AppDb,
  sql: string,
  ...params: Array<string | number | bigint | Uint8Array | null>
): T[] {
  return db.raw.prepare(sql).all(...params) as T[];
}

export function execute(
  db: AppDb,
  sql: string,
  ...params: Array<string | number | bigint | Uint8Array | null>
): { changes: number; lastInsertRowid: number } {
  const res = db.raw.prepare(sql).run(...params);
  return {
    changes: Number(res.changes),
    lastInsertRowid: Number(res.lastInsertRowid),
  };
}
