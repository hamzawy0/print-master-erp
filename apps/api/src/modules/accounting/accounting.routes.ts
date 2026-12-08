import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { QTY_SCALE, toMinor, toScaledQty, todayInTimezone } from '@print-master/shared';
import { writeAuditLog } from '../../core/audit.js';
import { requireAuth, requirePermission } from '../../core/security.js';
import { allocateDocNo } from '../../core/sequences.js';
import { execute, queryAll, queryOne, withTransaction } from '../../db/connection.js';
import {
  createJournalEntry,
  getBalanceSheet,
  getCashFlowStatement,
  getIncomeStatement,
  getSystemAccountId,
  getTrialBalance,
  postDraftJournalEntry,
  reverseJournalEntry,
} from '../../engines/accounting.engine.js';
import { postStockMovement } from '../../engines/inventory.engine.js';

export async function accountingRoutes(app: FastifyInstance): Promise<void> {
  // ---------------- CHART OF ACCOUNTS & COST CENTERS ----------------
  app.get('/api/accounts', { preHandler: requireAuth }, async (req) => {
    const raw = queryAll<{
      id: number;
      code: string;
      name_ar: string;
      name_en: string;
      parent_id: number | null;
      level: number;
      account_type: string;
      normal_balance: 'DEBIT' | 'CREDIT';
      is_postable: number;
      is_system: number;
      system_role: string | null;
      allow_manual_entry: number;
      is_active: number;
      parent_code: string | null;
      parent_name_ar: string | null;
      linked_treasury_name: string | null;
      linked_warehouse_name: string | null;
      direct_debit_minor: number;
      direct_credit_minor: number;
    }>(
      req.db,
      `SELECT a.*,
              pa.code AS parent_code, pa.name_ar AS parent_name_ar,
              (SELECT t.name FROM treasuries t WHERE t.account_id = a.id AND t.is_active = 1 LIMIT 1) AS linked_treasury_name,
              (SELECT w.name FROM warehouses w WHERE w.inventory_account_id = a.id AND w.is_active = 1 LIMIT 1) AS linked_warehouse_name,
              COALESCE((
                SELECT SUM(jl.debit_minor) FROM journal_lines jl
                JOIN journal_entries je ON je.id = jl.journal_entry_id
                WHERE jl.account_id = a.id AND je.status IN ('POSTED', 'REVERSED')
              ), 0) AS direct_debit_minor,
              COALESCE((
                SELECT SUM(jl.credit_minor) FROM journal_lines jl
                JOIN journal_entries je ON je.id = jl.journal_entry_id
                WHERE jl.account_id = a.id AND je.status IN ('POSTED', 'REVERSED')
              ), 0) AS direct_credit_minor
       FROM accounts a
       LEFT JOIN accounts pa ON pa.id = a.parent_id
       WHERE a.is_active = 1
       ORDER BY a.code ASC`
    );

    const byId = new Map<
      number,
      (typeof raw)[number] & {
        debit_total_minor: number;
        credit_total_minor: number;
        net_balance_minor: number;
        children_count: number;
      }
    >();
    const childrenMap = new Map<number, number[]>();

    for (const row of raw) {
      byId.set(row.id, {
        ...row,
        debit_total_minor: Number(row.direct_debit_minor ?? 0),
        credit_total_minor: Number(row.direct_credit_minor ?? 0),
        net_balance_minor: 0,
        children_count: 0,
      });
      if (row.parent_id) {
        const list = childrenMap.get(row.parent_id) ?? [];
        list.push(row.id);
        childrenMap.set(row.parent_id, list);
      }
    }

    // Bottom-up hierarchical rollup so parent accounts always aggregate child balances dynamically
    const sortedBottomUp = [...byId.values()].sort((a, b) => b.level - a.level);
    for (const node of sortedBottomUp) {
      const childIds = childrenMap.get(node.id) ?? [];
      node.children_count = childIds.length;
      if (node.parent_id && byId.has(node.parent_id)) {
        const parent = byId.get(node.parent_id)!;
        parent.debit_total_minor += node.debit_total_minor;
        parent.credit_total_minor += node.credit_total_minor;
      }
    }

    for (const node of byId.values()) {
      node.net_balance_minor =
        node.normal_balance === 'DEBIT'
          ? node.debit_total_minor - node.credit_total_minor
          : node.credit_total_minor - node.debit_total_minor;
    }

    return [...byId.values()].sort((a, b) => a.code.localeCompare(b.code));
  });

  app.post('/api/accounts', { preHandler: requirePermission('accounting.create') }, async (req, reply) => {
    const schema = z.object({
      code: z.string().optional(),
      nameAr: z.string().min(2),
      nameEn: z.string().min(1).default('Account'),
      parentId: z.number().int().positive().nullable().optional(),
      level: z.number().int().min(1).max(6).optional(),
      accountType: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'COGS', 'PRODUCTION_COST', 'EXPENSE']).optional(),
      normalBalance: z.enum(['DEBIT', 'CREDIT']).optional(),
      isPostable: z.boolean().default(true),
      allowManualEntry: z.boolean().default(true),
    });
    const body = schema.parse(req.body);

    const out = withTransaction(req.db, () => {
      let level = body.level ?? 1;
      let accountType = body.accountType ?? 'ASSET';
      let normalBalance = body.normalBalance ?? 'DEBIT';
      let code = body.code?.trim();

      if (body.parentId) {
        const parent = queryOne<{
          id: number;
          code: string;
          level: number;
          account_type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'COGS' | 'PRODUCTION_COST' | 'EXPENSE';
          normal_balance: 'DEBIT' | 'CREDIT';
          is_postable: number;
          is_system: number;
        }>(req.db, `SELECT * FROM accounts WHERE id = ? AND is_active = 1`, body.parentId);
        if (!parent) {
          throw new Error('الحساب الأب المختار غير موجود');
        }
        if (parent.is_postable === 1) {
          const postedCnt = queryOne<{ cnt: number }>(
            req.db,
            `SELECT COUNT(*) AS cnt FROM journal_lines WHERE account_id = ?`,
            parent.id
          )?.cnt ?? 0;
          if (postedCnt > 0 || parent.is_system === 1) {
            throw new Error('لا يمكن إضافة حساب فرعي تحت حساب ترحيلي يحتوي على حركات أو حساب نظامي مغلق؛ اختر حسابًا أبًا تجميعيًا أو أنشئ حسابًا أبًا جديدًا');
          }
          execute(req.db, `UPDATE accounts SET is_postable = 0 WHERE id = ?`, parent.id);
        }
        level = body.level ?? Math.min(6, parent.level + 1);
        accountType = body.accountType ?? parent.account_type;
        normalBalance = body.normalBalance ?? parent.normal_balance;

        if (!code) {
          const siblings = queryAll<{ code: string }>(
            req.db,
            `SELECT code FROM accounts WHERE parent_id = ? ORDER BY code ASC`,
            parent.id
          );
          let seq = siblings.length + 1;
          let candidate = `${parent.code}${String(seq).padStart(2, '0')}`;
          while (queryOne(req.db, `SELECT id FROM accounts WHERE code = ?`, candidate)) {
            seq++;
            candidate = `${parent.code}${String(seq).padStart(2, '0')}`;
          }
          code = candidate;
        }
      } else if (!code) {
        const topCount = queryOne<{ cnt: number }>(req.db, `SELECT COUNT(*) AS cnt FROM accounts WHERE parent_id IS NULL`)?.cnt ?? 0;
        let seq = topCount + 1;
        while (queryOne(req.db, `SELECT id FROM accounts WHERE code = ?`, String(seq))) seq++;
        code = String(seq);
      }

      if (queryOne(req.db, `SELECT id FROM accounts WHERE code = ?`, code)) {
        throw new Error(`كود الحساب (${code}) مستخدم بالفعل`);
      }

      const res = execute(
        req.db,
        `INSERT INTO accounts (
          code, name_ar, name_en, parent_id, level, account_type, normal_balance,
          is_postable, is_system, allow_manual_entry, branch_id, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 1, ?)`,
        code,
        body.nameAr.trim(),
        body.nameEn.trim() || body.nameAr.trim(),
        body.parentId ?? null,
        level,
        accountType,
        normalBalance,
        body.isPostable ? 1 : 0,
        body.allowManualEntry ? 1 : 0,
        req.authUser!.branchId,
        new Date().toISOString()
      );
      return { id: res.lastInsertRowid, code, level, accountType, normalBalance };
    });
    return reply.code(201).send(out);
  });

  app.get('/api/accounts/:id/statement', { preHandler: requireAuth }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const q = req.query as { fromDate?: string; toDate?: string };
    const acc = queryOne<{ id: number; code: string; name_ar: string; normal_balance: 'DEBIT' | 'CREDIT'; is_postable: number }>(
      req.db,
      `SELECT id, code, name_ar, normal_balance, is_postable FROM accounts WHERE id = ?`,
      id
    );
    if (!acc) return reply.code(404).send({ error: 'الحساب غير موجود' });

    // Collect self + all active descendants so parent accounts show complete subtree ledger
    const allAccs = queryAll<{ id: number; parent_id: number | null }>(req.db, `SELECT id, parent_id FROM accounts WHERE is_active = 1`);
    const ids = new Set<number>([id]);
    let added = true;
    while (added) {
      added = false;
      for (const a of allAccs) {
        if (a.parent_id && ids.has(a.parent_id) && !ids.has(a.id)) {
          ids.add(a.id);
          added = true;
        }
      }
    }

    const lines = queryAll<{
      journalEntryId: number;
      entryNo: string;
      postingDate: string;
      accountCode: string;
      accountName: string;
      sourceDocType: string | null;
      sourceDocId: number | null;
      description: string;
      debitMinor: number;
      creditMinor: number;
    }>(
      req.db,
      `SELECT je.id AS journalEntryId, je.entry_no AS entryNo, je.posting_date AS postingDate,
              a.code AS accountCode, a.name_ar AS accountName,
              je.source_doc_type AS sourceDocType, je.source_doc_id AS sourceDocId,
              COALESCE(jl.description, je.description) AS description,
              jl.debit_minor AS debitMinor, jl.credit_minor AS creditMinor
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE jl.account_id IN (${Array.from(ids).join(',')})
         AND je.status IN ('POSTED', 'REVERSED')
       ORDER BY je.posting_date ASC, je.id ASC, jl.id ASC`
    );

    let openingBalanceMinor = 0;
    let running = 0;
    const rows: Array<(typeof lines)[number] & { runningBalanceMinor: number }> = [];
    for (const r of lines) {
      const delta = acc.normal_balance === 'DEBIT' ? r.debitMinor - r.creditMinor : r.creditMinor - r.debitMinor;
      if (q.fromDate && r.postingDate < q.fromDate) {
        openingBalanceMinor += delta;
        running += delta;
        continue;
      }
      if (q.toDate && r.postingDate > q.toDate) continue;
      running += delta;
      rows.push({ ...r, runningBalanceMinor: running });
    }

    return {
      account: acc,
      includedAccountCount: ids.size,
      openingBalanceMinor,
      closingBalanceMinor: running,
      totalDebitMinor: rows.reduce((s, r) => s + r.debitMinor, 0),
      totalCreditMinor: rows.reduce((s, r) => s + r.creditMinor, 0),
      rows,
    };
  });

  app.get('/api/cost-centers', { preHandler: requireAuth }, async (req) => {
    return queryAll(req.db, `SELECT * FROM cost_centers ORDER BY id ASC`);
  });

  app.post('/api/cost-centers', { preHandler: requirePermission('accounting.create') }, async (req, reply) => {
    const schema = z.object({
      code: z.string().min(2),
      name: z.string().min(2),
      centerType: z.enum(['DEPARTMENT', 'PROJECT', 'MACHINE', 'PRODUCTION_ORDER']).default('DEPARTMENT'),
    });
    const body = schema.parse(req.body);
    const res = execute(
      req.db,
      `INSERT INTO cost_centers (code, name, center_type, branch_id, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)`,
      body.code.toUpperCase(), body.name, body.centerType, req.authUser!.branchId, new Date().toISOString()
    );
    return reply.code(201).send({ id: res.lastInsertRowid });
  });

  // ---------------- JOURNAL ENTRIES ----------------
  app.get('/api/journal-entries', { preHandler: requireAuth }, async (req) => {
    const q = req.query as { fromDate?: string; toDate?: string; search?: string; entryType?: string };
    const conds = ['1=1'];
    const params: Array<string | number> = [];
    if (q.fromDate) {
      conds.push(`je.posting_date >= ?`);
      params.push(q.fromDate);
    }
    if (q.toDate) {
      conds.push(`je.posting_date <= ?`);
      params.push(q.toDate);
    }
    if (q.entryType) {
      conds.push(`je.entry_type = ?`);
      params.push(q.entryType);
    }
    if (q.search) {
      conds.push(`(je.entry_no LIKE ? OR je.description LIKE ?)`);
      params.push(`%${q.search}%`, `%${q.search}%`);
    }

    const entries = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT je.*, u.full_name AS created_by_name
       FROM journal_entries je
       JOIN users u ON u.id = je.created_by
       WHERE ${conds.join(' AND ')}
       ORDER BY je.id DESC LIMIT 250`,
      ...params
    );
    return entries.map((e) => ({
      ...e,
      lines: queryAll(
        req.db,
        `SELECT jl.*, a.code AS account_code, a.name_ar AS account_name, cc.name AS cost_center_name
         FROM journal_lines jl
         JOIN accounts a ON a.id = jl.account_id
         LEFT JOIN cost_centers cc ON cc.id = jl.cost_center_id
         WHERE jl.journal_entry_id = ? ORDER BY jl.line_no ASC`,
        Number(e.id)
      ),
    }));
  });

  app.post('/api/journal-entries', { preHandler: requirePermission('accounting.create') }, async (req, reply) => {
    const schema = z.object({
      entryDate: z.string().optional(),
      entryType: z.enum(['MANUAL', 'ADJUSTMENT']).default('MANUAL'),
      description: z.string().min(2),
      postImmediately: z.boolean().default(true),
      lines: z.array(z.object({
        accountId: z.number().int().positive(),
        costCenterId: z.number().int().positive().nullable().optional(),
        partyType: z.enum(['CUSTOMER', 'SUPPLIER', 'SALES_REP', 'PARTNER']).nullable().optional(),
        partyId: z.number().int().positive().nullable().optional(),
        debit: z.union([z.number(), z.string()]).default(0),
        credit: z.union([z.number(), z.string()]).default(0),
        description: z.string().optional(),
      })).min(2),
    });
    const body = schema.parse(req.body);
    try {
      const je = createJournalEntry(req.db, {
        branchId: req.authUser!.branchId,
        entryDate: body.entryDate ?? todayInTimezone(),
        entryType: body.entryType,
        description: body.description,
        createdBy: req.authUser!.id,
        postImmediately: body.postImmediately,
        lines: body.lines.map((l) => ({
          accountId: l.accountId,
          costCenterId: l.costCenterId ?? null,
          partyType: l.partyType ?? null,
          partyId: l.partyId ?? null,
          debitMinor: toMinor(l.debit),
          creditMinor: toMinor(l.credit),
          description: l.description,
        })),
      });
      if (body.postImmediately) {
        for (const l of body.lines) {
          const tr = queryOne<{ id: number }>(req.db, `SELECT id FROM treasuries WHERE account_id = ?`, l.accountId);
          if (tr) {
            const delta = toMinor(l.debit) - toMinor(l.credit);
            if (delta !== 0) {
              execute(req.db, `UPDATE treasuries SET current_balance_minor = current_balance_minor + ? WHERE id = ?`, delta, tr.id);
            }
          }
        }
      }
      writeAuditLog(req.db, {
        userId: req.authUser!.id,
        action: 'CREATE_JOURNAL_ENTRY',
        entityType: 'JOURNAL_ENTRY',
        entityId: je.id,
        docNo: je.entryNo,
      });
      return reply.code(201).send(je);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'خطأ في القيد المحاسبي' });
    }
  });

  app.post('/api/journal-entries/:id/post', { preHandler: requirePermission('accounting.post') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    try {
      postDraftJournalEntry(req.db, id, req.authUser!.id);
      const postedLines = queryAll<{ account_id: number; debit_minor: number; credit_minor: number }>(
        req.db,
        `SELECT account_id, debit_minor, credit_minor FROM journal_lines WHERE journal_entry_id = ?`,
        id
      );
      for (const l of postedLines) {
        const tr = queryOne<{ id: number }>(req.db, `SELECT id FROM treasuries WHERE account_id = ?`, l.account_id);
        if (tr) {
          const delta = l.debit_minor - l.credit_minor;
          if (delta !== 0) {
            execute(req.db, `UPDATE treasuries SET current_balance_minor = current_balance_minor + ? WHERE id = ?`, delta, tr.id);
          }
        }
      }
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'تعذر الترحيل' });
    }
  });

  app.post('/api/journal-entries/:id/reverse', { preHandler: requirePermission('accounting.cancel') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const schema = z.object({ reason: z.string().min(3), reversalDate: z.string().optional() });
    const body = schema.parse(req.body);
    try {
      const res = reverseJournalEntry(req.db, id, req.authUser!.id, body.reason, body.reversalDate);
      return res;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'تعذر عكس القيد' });
    }
  });

  // ---------------- OPENING BALANCE WIZARD ----------------
  app.get('/api/opening-balances', { preHandler: requireAuth }, async (req) => {
    return queryAll(req.db, `SELECT * FROM opening_balance_batches ORDER BY id DESC`);
  });

  app.post('/api/opening-balances', { preHandler: requirePermission('opening_balances.post') }, async (req, reply) => {
    const schema = z.object({
      openingDate: z.string().optional(),
      customers: z.array(z.object({ customerId: z.number().int().positive(), balance: z.union([z.number(), z.string()]), side: z.enum(['DEBIT', 'CREDIT']).default('DEBIT'), dueDate: z.string().optional() })).default([]),
      suppliers: z.array(z.object({ supplierId: z.number().int().positive(), balance: z.union([z.number(), z.string()]), side: z.enum(['CREDIT', 'DEBIT']).default('CREDIT'), dueDate: z.string().optional() })).default([]),
      treasuries: z.array(z.object({ treasuryId: z.number().int().positive(), balance: z.union([z.number(), z.string()]) })).default([]),
      inventory: z.array(z.object({ warehouseId: z.number().int().positive(), itemId: z.number().int().positive(), uomId: z.number().int().positive(), qty: z.union([z.number(), z.string()]), unitCost: z.union([z.number(), z.string()]) })).default([]),
      accounts: z.array(z.object({ accountId: z.number().int().positive(), debit: z.union([z.number(), z.string()]).default(0), credit: z.union([z.number(), z.string()]).default(0), partnerId: z.number().int().positive().nullable().optional() })).default([]),
      autoOffsetEquity: z.boolean().default(false),
    });
    const body = schema.parse(req.body);

    try {
      const out = withTransaction(req.db, () => {
        const oDate = body.openingDate ?? todayInTimezone();
        const { docNo, fiscalYearId } = allocateDocNo(req.db, req.authUser!.branchId, 'OPENING_BALANCE', oDate);
        const now = new Date().toISOString();

        const arAcc = getSystemAccountId(req.db, 'AR_CONTROL');
        const apAcc = getSystemAccountId(req.db, 'AP_CONTROL');
        const openingOffsetAcc = getSystemAccountId(req.db, 'OPENING_EQUITY');

        const jeLines: Array<{
          accountId: number;
          partyType?: 'CUSTOMER' | 'SUPPLIER' | 'PARTNER';
          partyId?: number;
          debitMinor?: number;
          creditMinor?: number;
          dueDate?: string;
          description?: string;
        }> = [];

        for (const c of body.customers) {
          const amt = toMinor(c.balance);
          if (amt <= 0) continue;
          jeLines.push({
            accountId: arAcc,
            partyType: 'CUSTOMER',
            partyId: c.customerId,
            debitMinor: c.side === 'DEBIT' ? amt : 0,
            creditMinor: c.side === 'CREDIT' ? amt : 0,
            dueDate: c.dueDate,
            description: `رصيد افتتاحي عميل #${c.customerId}`,
          });
          execute(
            req.db,
            `UPDATE customers SET opening_balance_minor = ?, opening_balance_type = ? WHERE id = ?`,
            amt, c.side, c.customerId
          );
        }

        for (const s of body.suppliers) {
          const amt = toMinor(s.balance);
          if (amt <= 0) continue;
          jeLines.push({
            accountId: apAcc,
            partyType: 'SUPPLIER',
            partyId: s.supplierId,
            creditMinor: s.side === 'CREDIT' ? amt : 0,
            debitMinor: s.side === 'DEBIT' ? amt : 0,
            dueDate: s.dueDate,
            description: `رصيد افتتاحي مورد #${s.supplierId}`,
          });
          execute(
            req.db,
            `UPDATE suppliers SET opening_balance_minor = ?, opening_balance_type = ? WHERE id = ?`,
            amt, s.side, s.supplierId
          );
        }

        for (const t of body.treasuries) {
          const amt = toMinor(t.balance);
          if (amt <= 0) continue;
          const tr = queryOne<{ account_id: number; name: string }>(req.db, `SELECT account_id, name FROM treasuries WHERE id = ?`, t.treasuryId);
          if (!tr) throw new Error(`الخزينة/البنك ${t.treasuryId} غير موجود`);
          jeLines.push({
            accountId: tr.account_id,
            debitMinor: amt,
            description: `رصيد افتتاحي: ${tr.name}`,
          });
          execute(
            req.db,
            `UPDATE treasuries SET opening_balance_minor = ?, current_balance_minor = current_balance_minor + ? WHERE id = ?`,
            amt, amt, t.treasuryId
          );
        }

        // Inventory opening stock
        const invByWh = new Map<number, typeof body.inventory>();
        for (const invLine of body.inventory) {
          const arr = invByWh.get(invLine.warehouseId) ?? [];
          arr.push(invLine);
          invByWh.set(invLine.warehouseId, arr);
        }
        for (const [whId, whLines] of invByWh.entries()) {
          const wh = queryOne<{ inventory_account_id: number; name: string }>(req.db, `SELECT inventory_account_id, name FROM warehouses WHERE id = ?`, whId);
          if (!wh) throw new Error(`المخزن ${whId} غير موجود`);
          const mov = postStockMovement(req.db, {
            branchId: req.authUser!.branchId,
            docType: 'OPENING',
            docDate: oDate,
            toWarehouseId: whId,
            refDocType: 'OPENING_BALANCE',
            notes: `أرصدة افتتاحية مخزنية ${docNo}`,
            userId: req.authUser!.id,
            lines: whLines.map((wl) => ({
              itemId: wl.itemId,
              uomId: wl.uomId,
              qtyUomScaled: toScaledQty(wl.qty),
              unitCostMinor: toMinor(wl.unitCost),
            })),
          });
          if (mov.totalValueMinor > 0) {
            jeLines.push({
              accountId: wh.inventory_account_id,
              debitMinor: mov.totalValueMinor,
              description: `رصيد مخزني افتتاحي: ${wh.name}`,
            });
          }
        }

        for (const a of body.accounts) {
          const dr = toMinor(a.debit);
          const cr = toMinor(a.credit);
          if (dr === 0 && cr === 0) continue;
          jeLines.push({
            accountId: a.accountId,
            partyType: a.partnerId ? 'PARTNER' : undefined,
            partyId: a.partnerId ?? undefined,
            debitMinor: dr,
            creditMinor: cr,
            description: `رصيد افتتاحي حساب #${a.accountId}`,
          });
        }

        const totalDr = jeLines.reduce((s, l) => s + (l.debitMinor ?? 0), 0);
        const totalCr = jeLines.reduce((s, l) => s + (l.creditMinor ?? 0), 0);
        if (totalDr !== totalCr) {
          if (body.autoOffsetEquity) {
            const diff = totalDr - totalCr;
            jeLines.push({
              accountId: openingOffsetAcc,
              debitMinor: diff < 0 ? -diff : 0,
              creditMinor: diff > 0 ? diff : 0,
              description: `تسوية ميزانية افتتاحية ${docNo}`,
            });
          } else {
            throw new Error(`قيد الأرصدة الافتتاحية غير متوازن: المدين (${totalDr / 10000}) لا يساوي الدائن (${totalCr / 10000})`);
          }
        }

        const je = createJournalEntry(req.db, {
          branchId: req.authUser!.branchId,
          entryDate: oDate,
          entryType: 'OPENING',
          sourceDocType: 'OPENING_BALANCE',
          description: `قيد الأرصدة الافتتاحية ${docNo}`,
          createdBy: req.authUser!.id,
          lines: jeLines,
        });

        const batchRes = execute(
          req.db,
          `INSERT INTO opening_balance_batches (
            doc_no, branch_id, fiscal_year_id, opening_date, payload_json, status,
            journal_entry_id, total_debit_minor, total_credit_minor, created_by, posted_by, posted_at, created_at
          ) VALUES (?, ?, ?, ?, ?, 'POSTED', ?, ?, ?, ?, ?, ?, ?)`,
          docNo, req.authUser!.branchId, fiscalYearId, oDate, JSON.stringify(body),
          je.id, je.totalDebitMinor, je.totalCreditMinor, req.authUser!.id, req.authUser!.id, now, now
        );

        return { id: batchRes.lastInsertRowid, docNo, journalEntryId: je.id, totalDebitMinor: je.totalDebitMinor, totalCreditMinor: je.totalCreditMinor };
      });
      return reply.code(201).send(out);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'تعذر حفظ الأرصدة الافتتاحية' });
    }
  });

  // ---------------- FINANCIAL STATEMENTS & LEDGERS ----------------
  app.get('/api/accounting/trial-balance', { preHandler: requireAuth }, async (req) => {
    const q = req.query as { fromDate?: string; toDate?: string; branchId?: string };
    return getTrialBalance(req.db, {
      fromDate: q.fromDate,
      toDate: q.toDate,
      branchId: q.branchId ? Number(q.branchId) : undefined,
    });
  });

  app.get('/api/accounting/income-statement', { preHandler: requireAuth }, async (req) => {
    const q = req.query as { fromDate?: string; toDate?: string; branchId?: string };
    return getIncomeStatement(req.db, {
      fromDate: q.fromDate,
      toDate: q.toDate,
      branchId: q.branchId ? Number(q.branchId) : undefined,
    });
  });

  app.get('/api/accounting/balance-sheet', { preHandler: requireAuth }, async (req) => {
    const q = req.query as { toDate?: string; branchId?: string };
    return getBalanceSheet(req.db, {
      toDate: q.toDate,
      branchId: q.branchId ? Number(q.branchId) : undefined,
    });
  });

  app.get('/api/accounting/cash-flow', { preHandler: requireAuth }, async (req) => {
    const q = req.query as { fromDate?: string; toDate?: string; branchId?: string };
    return getCashFlowStatement(req.db, {
      fromDate: q.fromDate,
      toDate: q.toDate,
      branchId: q.branchId ? Number(q.branchId) : undefined,
    });
  });

  app.get('/api/accounting/account-ledger/:accountId', { preHandler: requireAuth }, async (req) => {
    const accountId = Number((req.params as { accountId: string }).accountId);
    const account = queryOne(req.db, `SELECT * FROM accounts WHERE id = ?`, accountId);
    const rows = queryAll(
      req.db,
      `SELECT jl.*, je.entry_no, je.posting_date, je.entry_type, je.description AS entry_description, cc.name AS cost_center_name
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       LEFT JOIN cost_centers cc ON cc.id = jl.cost_center_id
       WHERE jl.account_id = ? AND je.status IN ('POSTED', 'REVERSED')
       ORDER BY je.posting_date ASC, je.id ASC, jl.id ASC`,
      accountId
    );
    return { account, rows, qtyScale: QTY_SCALE };
  });
}
