import { AppDb, execute, queryOne, withTransaction } from '../db/connection.js';

const DEFAULT_PREFIXES: Record<string, string> = {
  JOURNAL_ENTRY: 'JE',
  OPENING_BALANCE: 'OB',
  PURCHASE_REQUEST: 'PRQ',
  RFQ: 'RFQ',
  PURCHASE_ORDER: 'PO',
  PURCHASE_RECEIPT: 'GRN',
  PURCHASE_INVOICE: 'PUR',
  PURCHASE_RETURN: 'PRET',
  DEBIT_CREDIT_NOTE: 'DCN',
  SALES_QUOTATION: 'QT',
  SALES_ORDER: 'SO',
  SALES_INVOICE: 'INV',
  DELIVERY_NOTE: 'DN',
  SALES_RETURN: 'RET',
  STOCK_TRANSACTION: 'STK',
  PRODUCTION_ORDER: 'PRD',
  MATERIAL_ISSUE: 'PMI',
  PRODUCTION_OUTPUT: 'PRO',
  REWORK_AUTH: 'RWK',
  PAPER_CALC: 'CAL',
  SAMPLE_REQUEST: 'SMP',
  QUALITY_INSPECTION: 'QC',
  MAINTENANCE_LOG: 'MNT',
  RECEIPT_VOUCHER: 'RV',
  CUSTODY_HANDOVER: 'CHV',
  PAYMENT_VOUCHER: 'PV',
  TREASURY_TRANSFER: 'TRF',
  TREASURY_COUNT: 'CNT',
  BANK_RECONCILIATION: 'BRC',
  PROFIT_DISTRIBUTION: 'DIST',
  PARTNER_TX: 'PTX',
  CUSTOMER_CODE: 'CUST',
  SUPPLIER_CODE: 'SUP',
  REP_CODE: 'REP',
  ITEM_CODE: 'ITM',
  BOOK_CODE: 'BK',
  ASSET_CODE: 'AST',
};

export function getActiveFiscalYearAndPeriod(
  db: AppDb,
  dateIso: string
): { fiscalYearId: number; fiscalPeriodId: number; yearCode: string } {
  const period = queryOne<{
    id: number;
    fiscal_year_id: number;
    status: string;
    year_code: string;
    year_status: string;
  }>(
    db,
    `SELECT fp.id, fp.fiscal_year_id, fp.status, fy.code AS year_code, fy.status AS year_status
     FROM fiscal_periods fp
     JOIN fiscal_years fy ON fy.id = fp.fiscal_year_id
     WHERE ? BETWEEN fp.start_date AND fp.end_date
     ORDER BY fp.id DESC LIMIT 1`,
    dateIso.slice(0, 10)
  );

  if (period) {
    if (period.year_status === 'CLOSED' || period.status === 'CLOSED') {
      throw new Error(`الفترة المالية للتاريخ ${dateIso} مغلقة ولا تقبل الترحيل`);
    }
    return {
      fiscalYearId: period.fiscal_year_id,
      fiscalPeriodId: period.id,
      yearCode: period.year_code,
    };
  }

  // Fallback to active open fiscal year & first open period if date falls outside auto-seeded year
  const openPeriod = queryOne<{ id: number; fiscal_year_id: number; year_code: string }>(
    db,
    `SELECT fp.id, fp.fiscal_year_id, fy.code AS year_code
     FROM fiscal_periods fp
     JOIN fiscal_years fy ON fy.id = fp.fiscal_year_id
     WHERE fy.status = 'OPEN' AND fp.status = 'OPEN'
     ORDER BY fp.id ASC LIMIT 1`
  );
  if (!openPeriod) {
    throw new Error('لا توجد سنة مالية أو فترة مالية مفتوحة في النظام');
  }
  return {
    fiscalYearId: openPeriod.fiscal_year_id,
    fiscalPeriodId: openPeriod.id,
    yearCode: openPeriod.year_code,
  };
}

export function allocateDocNo(
  db: AppDb,
  branchId: number,
  docType: string,
  docDate?: string
): { docNo: string; fiscalYearId: number; fiscalPeriodId: number } {
  return withTransaction(db, () => {
    const dateStr = docDate ?? new Date().toISOString().slice(0, 10);
    const { fiscalYearId, fiscalPeriodId, yearCode } = getActiveFiscalYearAndPeriod(db, dateStr);
    const defaultPrefix = DEFAULT_PREFIXES[docType] ?? docType.slice(0, 4).toUpperCase();

    let seq = queryOne<{ id: number; prefix: string; next_no: number; padding: number }>(
      db,
      `SELECT id, prefix, next_no, padding FROM document_sequences
       WHERE branch_id = ? AND fiscal_year_id = ? AND doc_type = ?`,
      branchId,
      fiscalYearId,
      docType
    );

    if (!seq) {
      execute(
        db,
        `INSERT INTO document_sequences (branch_id, fiscal_year_id, doc_type, prefix, next_no, padding)
         VALUES (?, ?, ?, ?, 1, 4)`,
        branchId,
        fiscalYearId,
        docType,
        defaultPrefix
      );
      seq = queryOne<{ id: number; prefix: string; next_no: number; padding: number }>(
        db,
        `SELECT id, prefix, next_no, padding FROM document_sequences
         WHERE branch_id = ? AND fiscal_year_id = ? AND doc_type = ?`,
        branchId,
        fiscalYearId,
        docType
      )!;
    }

    const current = seq.next_no;
    execute(
      db,
      `UPDATE document_sequences SET next_no = next_no + 1 WHERE id = ?`,
      seq.id
    );

    const padLen = Math.min(seq.padding, 4);
    const numPart = String(current).padStart(padLen, '0');
    const isMasterCode = docType.endsWith('_CODE');
    // Short, clean document numbers: INV-0001, PUR-0001, RV-0001, PV-0001 (adds -B2 only for non-main branches)
    const shortPrefix =
      docType === 'SALES_INVOICE' && seq.prefix === 'SINV'
        ? 'INV'
        : docType === 'PURCHASE_INVOICE' && seq.prefix === 'PINV'
        ? 'PUR'
        : docType === 'SALES_RETURN' && seq.prefix === 'SRET'
        ? 'RET'
        : seq.prefix;
    const docNo =
      isMasterCode || branchId === 1
        ? `${shortPrefix}-${numPart}`
        : `${shortPrefix}-B${branchId}-${numPart}`;

    return { docNo, fiscalYearId, fiscalPeriodId };
  });
}
