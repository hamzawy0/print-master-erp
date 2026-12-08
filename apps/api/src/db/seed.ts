import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapDatabase } from './bootstrap.js';
import { openDatabase } from './connection.js';
import { loadOptionalDemoData } from './demoSeed.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const dbPath = process.env.PM_DB_PATH ?? path.resolve(__dirname, '../../../../data/print_master.db');
const db = openDatabase(dbPath);
bootstrapDatabase(db);
const result = loadOptionalDemoData(db, 1);
console.log(result.message);
db.raw.close();
