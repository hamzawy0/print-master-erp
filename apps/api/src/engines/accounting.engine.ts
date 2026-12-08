import { d, Decimal } from '@print-master/shared';
import { writeAuditLog } from '../core/audit.js';
import { allocateDocNo, getActiveFiscalYearAndPeriod } from '../core/sequences.js';
import { AppDb, execute, queryAll, queryOne, withTransaction } from '../db/connection.js';

export interface JournalLineInput {
  accountId: number;
  costCenterId?: number | null;
  partyType?: 'CUSTOMER' | 'SUPPLIER' | 'SALES_REP' | 'PARTNER' | null;
  partyId?: number | null;
  debitMinor?: number;
  creditMinor?: number;
  description?: string | null;
  dueDate?: string | null;
}

export interface CreateJournalInput {
  branchId: number;
  entryDate: string;
  postingDate?: string;
  entryType: 'OPENING' | 'MANUAL' | 'AUTO' | 'REVERSAL' | 'ADJUSTMENT' | 'CLOSING';
  sourceDocType?: string | null;
  sourceDocId?: number | null;
  description: string;
  lines: JournalLineInput[];
  createdBy: number;
  approvedBy?: number | null;
  postImmediately?: boolean;
  reversedEntryId?: number | null;
}

export function getSystemAccountId(db: AppDb, systemRole: string): number {
  const row = queryOne<{ id: number }>(
    db,
    `SELECT id FROM accounts WHERE system_role = ? AND is_active = 1`,
    systemRole
  );
  if (!row) {
    throw new Error(`الحساب النظامي غير موجود في شجرة الحسابات: ${systemRole}`);
  }
  return row.id;
}

export function createJournalEntry(db: AppDb, input: CreateJournalInput): {
  id: number;
  entryNo: string;
  totalDebitMinor: number;
  totalCreditMinor: number;
  status: string;
} {
  return withTransaction(db, () => {
    const cleanLines = input.lines.filter(
      (l) => (l.debitMinor ?? 0) > 0 || (l.creditMinor ?? 0) > 0
    );
    if (cleanLines.length < 2) {
      throw new Error('القيد المحاسبي يجب أن يحتوي على طرفين على الأقل (مدين ودائن)');
    }

    let totalDebit = 0;
    let totalCredit = 0;
    for (const line of cleanLines) {
      const dr = Math.trunc(line.debitMinor ?? 0);
      const cr = Math.trunc(line.creditMinor ?? 0);
      if (dr < 0 || cr < 0) {
        throw new Error('لا يسمح بقيم سالبة في سطور القيد المحاسبي');
      }
      if (dr > 0 && cr > 0) {
        throw new Error('لا يمكن أن يكون السطر الواحد مدينًا ودائنًا في نفس الوقت');
      }
      const acc = queryOne<{ id: number; is_postable: number; is_active: number; allow_manual_entry: number }>(
        db,
        `SELECT id, is_postable, is_active, allow_manual_entry FROM accounts WHERE id = ?`,
        line.accountId
      );
      if (!acc || acc.is_active !== 1) {
        throw new Error(`الحساب رقم ${line.accountId} غير موجود أو غير نشط`);
      }
      if (acc.is_postable !== 1) {
        throw new Error(`الحساب رقم ${line.accountId} حساب تجميعي لا يقبل الترحيل المباشر`);
      }
      if (input.entryType === 'MANUAL' && acc.allow_manual_entry !== 1) {
        throw new Error(`الحساب رقم ${line.accountId} حساب رقابي لا يقبل القيود اليدوية المباشرة`);
      }
      totalDebit += dr;
      totalCredit += cr;
    }

    if (totalDebit <= 0 || totalDebit !== totalCredit) {
      throw new Error(
        `القيد المحاسبي غير متوازن: إجمالي المدين (${totalDebit}) لا يساوي إجمالي الدائن (${totalCredit})`
      );
    }

    const postingDate = input.postingDate ?? input.entryDate;
    const { fiscalPeriodId } = getActiveFiscalYearAndPeriod(db, postingDate);
    const { docNo } = allocateDocNo(db, input.branchId, 'JOURNAL_ENTRY', postingDate);
    const now = new Date().toISOString();
    const shouldPost = input.postImmediately !== false;
    const status = shouldPost ? 'POSTED' : 'DRAFT';

    const jeRes = execute(
      db,
      `INSERT INTO journal_entries (
        entry_no, branch_id, fiscal_period_id, entry_date, posting_date, entry_type,
        source_doc_type, source_doc_id, description, status, reversed_entry_id,
        total_debit_minor, total_credit_minor, created_by, approved_by, approved_at, posted_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      docNo,
      input.branchId,
      fiscalPeriodId,
      input.entryDate,
      postingDate,
      input.entryType,
      input.sourceDocType ?? null,
      input.sourceDocId ?? null,
      input.description,
      status,
      input.reversedEntryId ?? null,
      totalDebit,
      totalCredit,
      input.createdBy,
      shouldPost ? input.approvedBy ?? input.createdBy : null,
      shouldPost ? now : null,
      shouldPost ? now : null,
      now
    );

    const jeId = jeRes.lastInsertRowid;
    cleanLines.forEach((line, idx) => {
      execute(
        db,
        `INSERT INTO journal_lines (
          journal_entry_id, line_no, account_id, cost_center_id, party_type, party_id,
          debit_minor, credit_minor, description, due_date
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        jeId,
        idx + 1,
        line.accountId,
        line.costCenterId ?? null,
        line.partyType ?? null,
        line.partyId ?? null,
        Math.trunc(line.debitMinor ?? 0),
        Math.trunc(line.creditMinor ?? 0),
        line.description ?? input.description,
        line.dueDate ?? null
      );
    });

    return {
      id: jeId,
      entryNo: docNo,
      totalDebitMinor: totalDebit,
      totalCreditMinor: totalCredit,
      status,
    };
  });
}

export function postDraftJournalEntry(db: AppDb, journalEntryId: number, approvedBy: number): void {
  withTransaction(db, () => {
    const je = queryOne<{ id: number; status: string; total_debit_minor: number; total_credit_minor: number; posting_date: string }>(
      db,
      `SELECT id, status, total_debit_minor, total_credit_minor, posting_date FROM journal_entries WHERE id = ?`,
      journalEntryId
    );
    if (!je) throw new Error('القيد غير موجود');
    if (je.status !== 'DRAFT') throw new Error('يمكن ترحيل القيود التي في حالة مسودة فقط');
    if (je.total_debit_minor !== je.total_credit_minor || je.total_debit_minor <= 0) {
      throw new Error('القيد غير متوازن');
    }
    getActiveFiscalYearAndPeriod(db, je.posting_date);
    const now = new Date().toISOString();
    execute(
      db,
      `UPDATE journal_entries SET status = 'POSTED', approved_by = ?, approved_at = ?, posted_at = ? WHERE id = ?`,
      approvedBy,
      now,
      now,
      journalEntryId
    );
  });
}

export function reverseJournalEntry(
  db: AppDb,
  journalEntryId: number,
  userId: number,
  reason: string,
  reversalDate?: string
): { id: number; entryNo: string } {
  return withTransaction(db, () => {
    const original = queryOne<{
      id: number;
      entry_no: string;
      branch_id: number;
      entry_date: string;
      posting_date: string;
      status: string;
      source_doc_type: string | null;
      source_doc_id: number | null;
      description: string;
    }>(db, `SELECT * FROM journal_entries WHERE id = ?`, journalEntryId);

    if (!original) throw new Error('القيد الأصلي غير موجود');
    if (original.status === 'REVERSED') {
      throw new Error(`القيد ${original.entry_no} تم عكسه مسبقًا ولا يمكن عكسه مرتين`);
    }
    if (original.status !== 'POSTED') {
      throw new Error('لا يمكن عكس قيد غير مرحل');
    }

    const lines = queryAll<{
      account_id: number;
      cost_center_id: number | null;
      party_type: 'CUSTOMER' | 'SUPPLIER' | 'SALES_REP' | 'PARTNER' | null;
      party_id: number | null;
      debit_minor: number;
      credit_minor: number;
      description: string | null;
      due_date: string | null;
    }>(db, `SELECT * FROM journal_lines WHERE journal_entry_id = ? ORDER BY line_no ASC`, journalEntryId);

    const revDate = reversalDate ?? new Date().toISOString().slice(0, 10);
    const reversed = createJournalEntry(db, {
      branchId: original.branch_id,
      entryDate: revDate,
      postingDate: revDate,
      entryType: 'REVERSAL',
      sourceDocType: original.source_doc_type,
      sourceDocId: original.source_doc_id,
      description: `عكس القيد ${original.entry_no} — السبب: ${reason}`,
      reversedEntryId: original.id,
      createdBy: userId,
      approvedBy: userId,
      postImmediately: true,
      lines: lines.map((l) => ({
        accountId: l.account_id,
        costCenterId: l.cost_center_id,
        partyType: l.party_type,
        partyId: l.party_id,
        debitMinor: l.credit_minor,
        creditMinor: l.debit_minor,
        description: `عكس: ${l.description ?? ''}`,
        dueDate: l.due_date,
      })),
    });

    execute(
      db,
      `UPDATE journal_entries SET status = 'REVERSED' WHERE id = ?`,
      original.id
    );

    writeAuditLog(db, {
      userId,
      branchId: original.branch_id,
      action: 'REVERSE_JOURNAL_ENTRY',
      entityType: 'JOURNAL_ENTRY',
      entityId: original.id,
      docNo: original.entry_no,
      reason,
      newValues: { reversalEntryId: reversed.id, reversalEntryNo: reversed.entryNo },
      severity: 'SENSITIVE',
    });

    return { id: reversed.id, entryNo: reversed.entryNo };
  });
}

export interface TrialBalanceRow {
  accountId: number;
  code: string;
  nameAr: string;
  accountType: string;
  normalBalance: string;
  debitTotalMinor: number;
  creditTotalMinor: number;
  netDebitMinor: number;
  netCreditMinor: number;
}

export function getTrialBalance(
  db: AppDb,
  filters: { fromDate?: string; toDate?: string; branchId?: number } = {}
): {
  rows: TrialBalanceRow[];
  totalDebitMinor: number;
  totalCreditMinor: number;
  totalNetDebitMinor: number;
  totalNetCreditMinor: number;
  isBalanced: boolean;
} {
  const params: Array<string | number> = [];
  const conds = [`je.status IN ('POSTED', 'REVERSED')`];
  if (filters.fromDate) {
    conds.push(`je.posting_date >= ?`);
    params.push(filters.fromDate);
  }
  if (filters.toDate) {
    conds.push(`je.posting_date <= ?`);
    params.push(filters.toDate);
  }
  if (filters.branchId) {
    conds.push(`je.branch_id = ?`);
    params.push(filters.branchId);
  }

  const sql = `
    SELECT
      a.id AS accountId,
      a.code,
      a.name_ar AS nameAr,
      a.account_type AS accountType,
      a.normal_balance AS normalBalance,
      COALESCE(SUM(jl.debit_minor), 0) AS debitTotalMinor,
      COALESCE(SUM(jl.credit_minor), 0) AS creditTotalMinor
    FROM accounts a
    LEFT JOIN journal_lines jl ON jl.account_id = a.id
    LEFT JOIN journal_entries je ON je.id = jl.journal_entry_id AND ${conds.join(' AND ')}
    WHERE a.is_postable = 1
    GROUP BY a.id, a.code, a.name_ar, a.account_type, a.normal_balance
    HAVING debitTotalMinor > 0 OR creditTotalMinor > 0
    ORDER BY a.code ASC
  `;

  // Note: SQLite LEFT JOIN filter on je inside ON ensures accounts without matching entries don't inflate
  // Better: aggregate in subquery over valid posted entries so unmatched lines don't sum!
  const safeSql = `
    SELECT
      a.id AS accountId,
      a.code,
      a.name_ar AS nameAr,
      a.account_type AS accountType,
      a.normal_balance AS normalBalance,
      COALESCE(agg.dr, 0) AS debitTotalMinor,
      COALESCE(agg.cr, 0) AS creditTotalMinor
    FROM accounts a
    JOIN (
      SELECT jl.account_id, SUM(jl.debit_minor) AS dr, SUM(jl.credit_minor) AS cr
      FROM journal_lines jl
      JOIN journal_entries je ON je.id = jl.journal_entry_id
      WHERE ${conds.join(' AND ')}
      GROUP BY jl.account_id
    ) agg ON agg.account_id = a.id
    ORDER BY a.code ASC
  `;

  void sql;
  const rawRows = queryAll<{
    accountId: number;
    code: string;
    nameAr: string;
    accountType: string;
    normalBalance: string;
    debitTotalMinor: number;
    creditTotalMinor: number;
  }>(db, safeSql, ...params);

  let totalDebitMinor = 0;
  let totalCreditMinor = 0;
  let totalNetDebitMinor = 0;
  let totalNetCreditMinor = 0;

  const rows: TrialBalanceRow[] = rawRows.map((r) => {
    const diff = r.debitTotalMinor - r.creditTotalMinor;
    const netDebitMinor = diff > 0 ? diff : 0;
    const netCreditMinor = diff < 0 ? -diff : 0;
    totalDebitMinor += r.debitTotalMinor;
    totalCreditMinor += r.creditTotalMinor;
    totalNetDebitMinor += netDebitMinor;
    totalNetCreditMinor += netCreditMinor;
    return {
      ...r,
      netDebitMinor,
      netCreditMinor,
    };
  });

  return {
    rows,
    totalDebitMinor,
    totalCreditMinor,
    totalNetDebitMinor,
    totalNetCreditMinor,
    isBalanced:
      totalDebitMinor === totalCreditMinor && totalNetDebitMinor === totalNetCreditMinor,
  };
}

export function getIncomeStatement(
  db: AppDb,
  filters: { fromDate?: string; toDate?: string; branchId?: number } = {}
) {
  const tb = getTrialBalance(db, filters);
  const revenues = tb.rows.filter((r) => r.accountType === 'REVENUE');
  const cogsAndProd = tb.rows.filter(
    (r) => r.accountType === 'COGS' || r.accountType === 'PRODUCTION_COST'
  );
  const expenses = tb.rows.filter((r) => r.accountType === 'EXPENSE');

  const netRevenueMinor = revenues.reduce(
    (acc, r) => acc + (r.creditTotalMinor - r.debitTotalMinor),
    0
  );
  const totalCogsMinor = cogsAndProd.reduce(
    (acc, r) => acc + (r.debitTotalMinor - r.creditTotalMinor),
    0
  );
  const grossProfitMinor = netRevenueMinor - totalCogsMinor;
  const totalExpensesMinor = expenses.reduce(
    (acc, r) => acc + (r.debitTotalMinor - r.creditTotalMinor),
    0
  );
  const netProfitMinor = grossProfitMinor - totalExpensesMinor;

  return {
    revenues,
    cogsAndProd,
    expenses,
    netRevenueMinor,
    totalCogsMinor,
    grossProfitMinor,
    totalExpensesMinor,
    netProfitMinor,
  };
}

export function getBalanceSheet(
  db: AppDb,
  filters: { toDate?: string; branchId?: number } = {}
) {
  const tb = getTrialBalance(db, { toDate: filters.toDate, branchId: filters.branchId });
  const pnl = getIncomeStatement(db, { toDate: filters.toDate, branchId: filters.branchId });

  const assets = tb.rows.filter((r) => r.accountType === 'ASSET');
  const liabilities = tb.rows.filter((r) => r.accountType === 'LIABILITY');
  const equity = tb.rows.filter((r) => r.accountType === 'EQUITY');

  const totalAssetsMinor = assets.reduce(
    (acc, r) => acc + (r.debitTotalMinor - r.creditTotalMinor),
    0
  );
  const totalLiabilitiesMinor = liabilities.reduce(
    (acc, r) => acc + (r.creditTotalMinor - r.debitTotalMinor),
    0
  );
  const baseEquityMinor = equity.reduce(
    (acc, r) => acc + (r.creditTotalMinor - r.debitTotalMinor),
    0
  );
  // Check if current year P&L already closed into 3105
  const totalEquityMinor = baseEquityMinor + pnl.netProfitMinor;

  return {
    assets,
    liabilities,
    equity,
    totalAssetsMinor,
    totalLiabilitiesMinor,
    baseEquityMinor,
    currentPeriodNetProfitMinor: pnl.netProfitMinor,
    totalEquityMinor,
    totalLiabilitiesAndEquityMinor: totalLiabilitiesMinor + totalEquityMinor,
    isBalanced: totalAssetsMinor === totalLiabilitiesMinor + totalEquityMinor,
  };
}

export function getCashFlowStatement(
  db: AppDb,
  filters: { fromDate?: string; toDate?: string; branchId?: number } = {}
) {
  const cashAccounts = queryAll<{ id: number; code: string; name_ar: string }>(
    db,
    `SELECT id, code, name_ar FROM accounts WHERE code LIKE '1101%' OR code LIKE '1102%'`
  );
  const cashIds = new Set(cashAccounts.map((a) => a.id));

  const conds = [`je.status IN ('POSTED', 'REVERSED')`];
  const params: Array<string | number> = [];
  if (filters.fromDate) {
    conds.push(`je.posting_date >= ?`);
    params.push(filters.fromDate);
  }
  if (filters.toDate) {
    conds.push(`je.posting_date <= ?`);
    params.push(filters.toDate);
  }
  if (filters.branchId) {
    conds.push(`je.branch_id = ?`);
    params.push(filters.branchId);
  }

  const cashLines = queryAll<{
    journal_entry_id: number;
    entry_no: string;
    posting_date: string;
    source_doc_type: string | null;
    description: string;
    debit_minor: number;
    credit_minor: number;
  }>(
    db,
    `SELECT jl.journal_entry_id, je.entry_no, je.posting_date, je.source_doc_type, je.description,
            jl.debit_minor, jl.credit_minor
     FROM journal_lines jl
     JOIN journal_entries je ON je.id = jl.journal_entry_id
     WHERE jl.account_id IN (${Array.from(cashIds).join(',') || '0'})
       AND ${conds.join(' AND ')}
     ORDER BY je.posting_date ASC, je.id ASC`,
    ...params
  );

  let operatingInMinor = 0;
  let operatingOutMinor = 0;
  let investingOutMinor = 0;
  let financingInMinor = 0;
  let financingOutMinor = 0;

  for (const row of cashLines) {
    const net = row.debit_minor - row.credit_minor;
    const src = row.source_doc_type ?? '';
    if (src === 'FIXED_ASSET') {
      if (net < 0) investingOutMinor += -net;
      else operatingInMinor += net;
    } else if (src === 'ASSET_INSTALLMENT' || src === 'PARTNER_TX' || src === 'PROFIT_DISTRIBUTION') {
      if (net >= 0) financingInMinor += net;
      else financingOutMinor += -net;
    } else {
      if (net >= 0) operatingInMinor += net;
      else operatingOutMinor += -net;
    }
  }

  const netOperatingMinor = operatingInMinor - operatingOutMinor;
  const netInvestingMinor = -investingOutMinor;
  const netFinancingMinor = financingInMinor - financingOutMinor;
  const netCashChangeMinor = netOperatingMinor + netInvestingMinor + netFinancingMinor;

  return {
    operatingInMinor,
    operatingOutMinor,
    netOperatingMinor,
    investingOutMinor,
    netInvestingMinor,
    financingInMinor,
    financingOutMinor,
    netFinancingMinor,
    netCashChangeMinor,
    movements: cashLines,
  };
}

export function getPartySubledgerStatement(
  db: AppDb,
  partyType: 'CUSTOMER' | 'SUPPLIER' | 'SALES_REP' | 'PARTNER',
  partyId: number,
  fromDate?: string,
  toDate?: string
) {
  const rows = queryAll<{
    journalEntryId: number;
    entryNo: string;
    postingDate: string;
    entryType: string;
    sourceDocType: string | null;
    sourceDocId: number | null;
    description: string;
    debitMinor: number;
    creditMinor: number;
    dueDate: string | null;
  }>(
    db,
    `SELECT
       je.id AS journalEntryId,
       je.entry_no AS entryNo,
       je.posting_date AS postingDate,
       je.entry_type AS entryType,
       je.source_doc_type AS sourceDocType,
       je.source_doc_id AS sourceDocId,
       COALESCE(jl.description, je.description) AS description,
       jl.debit_minor AS debitMinor,
       jl.credit_minor AS creditMinor,
       jl.due_date AS dueDate
     FROM journal_lines jl
     JOIN journal_entries je ON je.id = jl.journal_entry_id
     WHERE jl.party_type = ? AND jl.party_id = ?
       AND je.status IN ('POSTED', 'REVERSED')
     ORDER BY je.posting_date ASC, je.id ASC, jl.id ASC`,
    partyType,
    partyId
  );

  let openingBalanceMinor = 0;
  let running = 0;
  const filteredRows: Array<(typeof rows)[number] & { runningBalanceMinor: number }> = [];

  for (const r of rows) {
    const delta =
      partyType === 'SUPPLIER' || partyType === 'PARTNER'
        ? r.creditMinor - r.debitMinor
        : r.debitMinor - r.creditMinor;

    if (fromDate && r.postingDate < fromDate) {
      openingBalanceMinor += delta;
      running += delta;
      continue;
    }
    if (toDate && r.postingDate > toDate) {
      continue;
    }
    running += delta;
    filteredRows.push({
      ...r,
      runningBalanceMinor: running,
    });
  }

  return {
    openingBalanceMinor,
    closingBalanceMinor: running,
    totalDebitMinor: filteredRows.reduce((s, x) => s + x.debitMinor, 0),
    totalCreditMinor: filteredRows.reduce((s, x) => s + x.creditMinor, 0),
    rows: filteredRows,
  };
}
