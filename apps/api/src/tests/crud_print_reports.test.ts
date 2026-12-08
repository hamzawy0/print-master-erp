import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { amountToArabicWords } from '@print-master/shared';
import { buildApp } from '../app.js';

function buildMultipartPayload(fieldName: string, filename: string, content: Buffer): { body: Buffer; contentType: string } {
  const boundary = `----PMERPTestBoundary${Date.now()}`;
  const header = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`,
    'utf8'
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return {
    body: Buffer.concat([header, content, footer]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

describe('PRINT MASTER ERP - Full CRUD, Safe Delete/Archive, Invoice Amend/Return, Universal Print, Movements Log & Backup Upload', () => {
  let app: FastifyInstance;
  let tmpDir: string;
  let adminToken: string;

  let whRawId: number;
  let whFinId: number;
  let uomBookId: number;
  let uomReamId: number;
  let taxVat14Id: number;
  let trCashId: number;

  const h = (extra: Record<string, string> = {}) => ({
    Authorization: `Bearer ${adminToken}`,
    ...extra,
  });

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmerp-crud-print-'));
    const built = await buildApp({
      dbPath: path.join(tmpDir, 'test.db'),
      storageDir: path.join(tmpDir, 'storage'),
      backupDir: path.join(tmpDir, 'backups'),
      serveWeb: false,
    });
    app = built.app;

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'admin', deviceId: 'qa-crud-print' },
    });
    expect(loginRes.statusCode).toBe(200);
    adminToken = loginRes.json().token;

    const whs = (await app.inject({ method: 'GET', url: '/api/warehouses', headers: h() })).json();
    whRawId = whs.find((w: { warehouse_type: string }) => w.warehouse_type === 'RAW_MATERIALS').id;
    whFinId = whs.find((w: { warehouse_type: string }) => w.warehouse_type === 'FINISHED_GOODS').id;

    const uoms = (await app.inject({ method: 'GET', url: '/api/uoms', headers: h() })).json();
    uomBookId = uoms.find((u: { code: string }) => u.code === 'BOOK').id;
    uomReamId = uoms.find((u: { code: string }) => u.code === 'REAM').id;

    const taxes = (await app.inject({ method: 'GET', url: '/api/tax-rules', headers: h() })).json();
    taxVat14Id = taxes.find((t: { code: string }) => t.code === 'VAT14').id;

    const trs = (await app.inject({ method: 'GET', url: '/api/treasuries', headers: h() })).json();
    trCashId = trs.find((t: { treasury_type: string }) => t.treasury_type === 'CASH_SAFE').id;
  });

  afterAll(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('Arabic Tafqeet converts monetary amounts accurately', () => {
    const words1 = amountToArabicWords(2500 * 10_000);
    expect(words1).toContain('ألفان');
    expect(words1).toContain('خمسمائة');
    expect(words1).toContain('جنيهًا مصريًا');

    const words2 = amountToArabicWords(125.5 * 10_000);
    expect(words2).toContain('قرشًا');
  });

  it('Safe Master Delete (unreferenced) & Archive (referenced) across Customers, Items, Treasuries, Regions', async () => {
    // 1) Create & Delete unreferenced customer
    const cTemp = (await app.inject({
      method: 'POST',
      url: '/api/customers',
      headers: h(),
      payload: { name: 'عميل مؤقت للحذف', customerType: 'SCHOOL' },
    })).json();
    const delC = await app.inject({ method: 'DELETE', url: `/api/customers/${cTemp.id}`, headers: h() });
    expect(delC.statusCode).toBe(200);
    expect(delC.json().mode).toBe('DELETED');

    // 2) Create & Edit Region then Delete
    const reg = (await app.inject({
      method: 'POST',
      url: '/api/regions',
      headers: h(),
      payload: { code: 'REG-TMP', name: 'منطقة مؤقتة' },
    })).json();
    expect((await app.inject({ method: 'PUT', url: `/api/regions/${reg.id}`, headers: h(), payload: { name: 'منطقة معدلة' } })).statusCode).toBe(200);
    const delReg = await app.inject({ method: 'DELETE', url: `/api/regions/${reg.id}`, headers: h() });
    expect(delReg.json().mode).toBe('DELETED');

    // 3) Create Item & Edit
    const itRes = (await app.inject({
      method: 'POST',
      url: '/api/items',
      headers: h(),
      payload: { name: 'ورق كوشيه 130 جرام', itemType: 'PAPER', baseUomId: uomReamId, defaultSellingPrice: 900 },
    })).json();
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: `/api/items/${itRes.id}`,
          headers: h(),
          payload: { name: 'ورق كوشيه 150 جرام', defaultSellingPrice: 950, minStock: 10, reorderPoint: 20 },
        })
      ).statusCode
    ).toBe(200);
    const delIt = await app.inject({ method: 'DELETE', url: `/api/items/${itRes.id}`, headers: h() });
    expect(delIt.json().mode).toBe('DELETED');
  });

  it('Controlled Sales Invoice Amendment, Pre-filled Return, Universal Print & Movements Log', async () => {
    // Fund opening balance first
    await app.inject({
      method: 'POST',
      url: '/api/opening-balances',
      headers: h(),
      payload: {
        treasuries: [{ treasuryId: trCashId, balance: 100000 }],
        accounts: [],
        autoOffsetEquity: true,
      },
    });

    const sup = (await app.inject({
      method: 'POST',
      url: '/api/suppliers',
      headers: h(),
      payload: { name: 'شركة المطابع الحديثة للورق', creditPeriodDays: 30 },
    })).json();

    const cust = (await app.inject({
      method: 'POST',
      url: '/api/customers',
      headers: h(),
      payload: { name: 'مدارس النور الخاصة', customerType: 'SCHOOL' },
    })).json();

    const bookItem = (await app.inject({
      method: 'POST',
      url: '/api/items',
      headers: h(),
      payload: { name: 'كتاب الرياضيات المطور', itemType: 'BOOK', baseUomId: uomBookId, defaultSellingPrice: 60 },
    })).json();

    // Receipt stock into FINISHED_GOODS
    const movRes = (await app.inject({
      method: 'POST',
      url: '/api/inventory/movements',
      headers: h(),
      payload: {
        docType: 'RECEIPT',
        toWarehouseId: whFinId,
        notes: 'استلام رصيد كتب افتتاحي',
        lines: [{ itemId: bookItem.id, uomId: uomBookId, qty: 200, unitCost: 25 }],
      },
    })).json();
    expect(movRes.stockTransactionId).toBeGreaterThan(0);

    // Check /api/stock-transactions & print STOCK_TRANSACTION
    const stockTxs = (await app.inject({ method: 'GET', url: '/api/stock-transactions', headers: h() })).json();
    expect(stockTxs.length).toBeGreaterThan(0);
    const printStRes = await app.inject({ method: 'GET', url: `/api/print/STOCK_TRANSACTION/${movRes.stockTransactionId}`, headers: h() });
    expect(printStRes.statusCode).toBe(200);
    expect(printStRes.json().lines.length).toBe(1);

    // Post Purchase Invoice
    const pinv = (await app.inject({
      method: 'POST',
      url: '/api/purchase-invoices',
      headers: h(),
      payload: {
        supplierId: sup.id,
        supplierInvoiceNo: 'SUP-INV-771',
        warehouseId: whRawId,
        postImmediately: true,
        lines: [{ itemId: bookItem.id, uomId: uomBookId, qty: 20, unitPrice: 30, taxRuleId: taxVat14Id }],
      },
    })).json();
    expect(pinv.id).toBeGreaterThan(0);
    expect((await app.inject({ method: 'GET', url: `/api/print/PURCHASE_INVOICE/${pinv.id}`, headers: h() })).statusCode).toBe(200);

    // Post Sales Invoice v1
    const sinvV1 = (await app.inject({
      method: 'POST',
      url: '/api/sales-invoices',
      headers: h(),
      payload: {
        customerId: cust.id,
        warehouseId: whFinId,
        paymentMode: 'CREDIT',
        deliveryMode: 'IMMEDIATE',
        postImmediately: true,
        lines: [{ itemId: bookItem.id, uomId: uomBookId, qty: 50, unitPrice: 60, taxRuleId: taxVat14Id }],
      },
    })).json();
    expect(sinvV1.id).toBeGreaterThan(0);

    // Controlled Amend v1 -> creates v2 & marks v1 AMENDED
    const amendRes = await app.inject({
      method: 'POST',
      url: '/api/documents/amend-sales-invoice',
      headers: h(),
      payload: {
        originalInvoiceId: sinvV1.id,
        reason: 'تعديل الكمية من 50 إلى 40 كتاب بناءً على طلب المدرسة',
        confirmStep1: true,
        confirmStep2: true,
        managerPassword: 'admin',
        customerId: cust.id,
        warehouseId: whFinId,
        lines: [{ itemId: bookItem.id, uomId: uomBookId, qty: 40, unitPrice: 60, taxRuleId: taxVat14Id }],
      },
    });
    expect(amendRes.statusCode).toBe(200);
    const sinvV2Id = amendRes.json().newInvoiceId;
    expect(sinvV2Id).toBeGreaterThan(sinvV1.id);

    // Create Sales Return on v2
    const retRes = await app.inject({
      method: 'POST',
      url: '/api/sales-returns',
      headers: h(),
      payload: {
        salesInvoiceId: sinvV2Id,
        warehouseId: whFinId,
        reason: 'مرتجع 5 نسخ فائضة',
        lines: [{ itemId: bookItem.id, uomId: uomBookId, qty: 5, unitPrice: 60, taxRuleId: taxVat14Id }],
      },
    });
    expect(retRes.statusCode).toBe(201);
    const retId = retRes.json().id;

    // Print v2 should include linkedReturns & amountInWords
    const printInvRes = await app.inject({ method: 'GET', url: `/api/print/SALES_INVOICE/${sinvV2Id}`, headers: h() });
    expect(printInvRes.statusCode).toBe(200);
    expect(printInvRes.json().linkedReturns.length).toBe(1);
    expect(printInvRes.json().amountInWords).toContain('جنيه');

    expect((await app.inject({ method: 'GET', url: `/api/print/SALES_RETURN/${retId}`, headers: h() })).statusCode).toBe(200);

    // Receipt Voucher, Payment Voucher & Production Order print endpoints
    const rvRes = (await app.inject({
      method: 'POST',
      url: '/api/receipt-vouchers',
      headers: h(),
      payload: { customerId: cust.id, amount: 500, paymentMethod: 'CASH', targetType: 'TREASURY_DIRECT', treasuryId: trCashId, description: 'دفعة من العميل' },
    })).json();
    expect((await app.inject({ method: 'GET', url: `/api/print/RECEIPT_VOUCHER/${rvRes.id}`, headers: h() })).statusCode).toBe(200);

    const pvRes = (await app.inject({
      method: 'POST',
      url: '/api/payment-vouchers',
      headers: h(),
      payload: { payeeType: 'EXPENSE', treasuryId: trCashId, amount: 250, description: 'شراء أحبار سريعة' },
    })).json();
    expect((await app.inject({ method: 'GET', url: `/api/print/PAYMENT_VOUCHER/${pvRes.id}`, headers: h() })).statusCode).toBe(200);

    const poRes = (await app.inject({
      method: 'POST',
      url: '/api/production-orders',
      headers: h(),
      payload: { itemId: bookItem.id, qtyOrdered: 100, pageCount: 160, trimSize: 'B5', paperGsm: 80, targetDeliveryDate: '2026-12-30', estimatedCost: 2000 },
    })).json();
    expect((await app.inject({ method: 'GET', url: `/api/print/PRODUCTION_ORDER/${poRes.id}`, headers: h() })).statusCode).toBe(200);

    // Referenced customer archive test: DELETE returns ARCHIVED & removes from default GET list
    const archCust = await app.inject({ method: 'DELETE', url: `/api/customers/${cust.id}`, headers: h() });
    expect(archCust.statusCode).toBe(200);
    expect(archCust.json().mode).toBe('ARCHIVED');
    const activeCustomers = (await app.inject({ method: 'GET', url: '/api/customers', headers: h() })).json();
    expect(activeCustomers.some((c: { id: number }) => c.id === cust.id)).toBe(false);

    // Chronological Movements Log & Detailed Reports Suite
    const movLog = (await app.inject({ method: 'GET', url: '/api/reports/movements-log', headers: h() })).json();
    expect(movLog.length).toBeGreaterThanOrEqual(6);
    expect(movLog.some((m: { doc_type: string }) => m.doc_type === 'STOCK_TRANSACTION')).toBe(true);
    expect(movLog.some((m: { doc_type: string }) => m.doc_type === 'SALES_RETURN')).toBe(true);
    expect(movLog.some((m: { doc_type: string }) => m.doc_type === 'PRODUCTION_ORDER')).toBe(true);

    const detailed = (await app.inject({ method: 'GET', url: '/api/reports/detailed-suite', headers: h() })).json();
    expect(detailed.salesRegister.length).toBeGreaterThanOrEqual(2);
    expect(detailed.salesReturnsRegister.length).toBeGreaterThanOrEqual(1);
    expect(detailed.treasuryMovements.length).toBeGreaterThanOrEqual(2);

    // Trial Balance remains strictly balanced
    const tb = (await app.inject({ method: 'GET', url: '/api/accounting/trial-balance', headers: h() })).json();
    expect(tb.isBalanced).toBe(true);
  });

  it('Encrypted Backup Download (.pmerp.bak) & Multipart Upload-Restore', async () => {
    const createRes = (await app.inject({
      method: 'POST',
      url: '/api/backups/create',
      headers: h(),
      payload: { backupType: 'MANUAL' },
    })).json();
    expect(createRes.restoreVerified).toBe(true);

    // Download binary backup file
    const dlRes = await app.inject({
      method: 'GET',
      url: `/api/backups/${createRes.backupLogId}/download`,
      headers: h(),
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.headers['content-disposition']).toContain('.pmerp.bak');
    expect(dlRes.rawPayload.length).toBeGreaterThan(100);

    // Upload corrupted backup -> rejected 400
    const badMp = buildMultipartPayload('file', 'bad.pmerp.bak', Buffer.from('corrupted-data'));
    const badUpload = await app.inject({
      method: 'POST',
      url: '/api/backups/upload-and-restore',
      headers: h({ 'content-type': badMp.contentType }),
      payload: badMp.body,
    });
    expect(badUpload.statusCode).toBe(400);

    // Upload genuine encrypted backup -> restores cleanly!
    const goodMp = buildMultipartPayload('file', 'valid.pmerp.bak', dlRes.rawPayload);
    const goodUpload = await app.inject({
      method: 'POST',
      url: '/api/backups/upload-and-restore',
      headers: h({ 'content-type': goodMp.contentType }),
      payload: goodMp.body,
    });
    expect(goodUpload.statusCode).toBe(200);
    expect(goodUpload.json().ok).toBe(true);
  });

  it('Parent/Child COA Rollup, Treasury/Supplier Running Statements, Item Price Comparison, Doc Inspector, Overdue Alerts, Clear & Factory Reset', async () => {
    // 1. Add Parent & Child accounts under Expenses (code '6') + verify auto-linked Treasury GL
    const accsBefore = (await app.inject({ method: 'GET', url: '/api/accounts', headers: h() })).json() as Array<{
      id: number;
      code: string;
      is_postable: number;
      debit_total_minor: number;
      net_balance_minor: number;
      children_count: number;
    }>;
    const expRoot = accsBefore.find((a) => a.code === '6');
    expect(expRoot).toBeDefined();

    const parentRes = await app.inject({
      method: 'POST',
      url: '/api/accounts',
      headers: h(),
      payload: {
        nameAr: 'مصروفات التشغيل والتسويق الاختبارية',
        nameEn: 'Test Op Expenses',
        parentId: expRoot!.id,
        isPostable: false,
      },
    });
    expect(parentRes.statusCode).toBe(201);
    const parentAcc = parentRes.json() as { id: number; code: string; accountType: string };
    expect(parentAcc.accountType).toBe('EXPENSE');

    const child1Res = await app.inject({
      method: 'POST',
      url: '/api/accounts',
      headers: h(),
      payload: { nameAr: 'حملات إعلانية اختبارية', parentId: parentAcc.id, isPostable: true },
    });
    const child2Res = await app.inject({
      method: 'POST',
      url: '/api/accounts',
      headers: h(),
      payload: { nameAr: 'نقل ومواصلات اختبارية', parentId: parentAcc.id, isPostable: true },
    });
    expect(child1Res.statusCode).toBe(201);
    expect(child2Res.statusCode).toBe(201);
    const child1 = child1Res.json() as { id: number };
    const child2 = child2Res.json() as { id: number };

    // Auto-linked GL on new treasury
    const newTrRes = await app.inject({
      method: 'POST',
      url: '/api/treasuries',
      headers: h(),
      payload: { name: 'خزينة فرعية لاختبار الربط', treasuryType: 'CASH_SAFE' },
    });
    expect(newTrRes.statusCode).toBe(201);

    const cashAcc = accsBefore.find((a) => a.code === '110101');
    expect(cashAcc).toBeDefined();

    const jeRes = await app.inject({
      method: 'POST',
      url: '/api/journal-entries',
      headers: h(),
      payload: {
        description: 'قيد اختبار تجميع شجرة الحسابات',
        postImmediately: true,
        lines: [
          { accountId: child1.id, debit: 1250, credit: 0, description: 'إعلان' },
          { accountId: child2.id, debit: 750, credit: 0, description: 'نقل' },
          { accountId: cashAcc!.id, debit: 0, credit: 2000, description: 'صرف نقدي' },
        ],
      },
    });
    expect(jeRes.statusCode).toBe(201);

    // Parent rollup & subtree GL statement check
    const accsAfter = (await app.inject({ method: 'GET', url: '/api/accounts', headers: h() })).json() as Array<{
      id: number;
      code: string;
      debit_total_minor: number;
      net_balance_minor: number;
      children_count: number;
      linked_treasury_name: string | null;
    }>;
    const rolledParent = accsAfter.find((a) => a.id === parentAcc.id);
    expect(rolledParent?.children_count).toBe(2);
    expect(rolledParent?.debit_total_minor).toBe(2000 * 10000);
    expect(rolledParent?.net_balance_minor).toBe(2000 * 10000);
    expect(accsAfter.some((a) => a.linked_treasury_name === 'خزينة فرعية لاختبار الربط')).toBe(true);

    const parentStmtRes = await app.inject({ method: 'GET', url: `/api/accounts/${parentAcc.id}/statement`, headers: h() });
    expect(parentStmtRes.statusCode).toBe(200);
    expect(parentStmtRes.json().includedAccountCount).toBe(3);
    expect(parentStmtRes.json().closingBalanceMinor).toBe(2000 * 10000);

    // 2. Treasury running statement check
    const trStmtRes = await app.inject({ method: 'GET', url: `/api/treasuries/${trCashId}/statement`, headers: h() });
    expect(trStmtRes.statusCode).toBe(200);
    const trStmt = trStmtRes.json();
    expect(trStmt.rows.length).toBeGreaterThanOrEqual(2);
    expect(typeof trStmt.rows[0].runningBalanceMinor).toBe('number');
    expect(trStmt.rows[trStmt.rows.length - 1].runningBalanceMinor).toBe(trStmt.closingBalanceMinor);

    // 3. Item tracking card + multi-supplier price comparison + Supplier Statement + Document Inspector
    const sup2 = (await app.inject({
      method: 'POST',
      url: '/api/suppliers',
      headers: h(),
      payload: { name: 'مورد أسعار منافس', creditPeriodDays: 15 },
    })).json() as { id: number };
    const itemsList = (await app.inject({ method: 'GET', url: '/api/items', headers: h() })).json() as Array<{ id: number; code: string }>;
    const testItem = itemsList.find((x) => x.code.startsWith('BK-')) ?? itemsList[0];
    expect(testItem).toBeDefined();

    const pinv2 = await app.inject({
      method: 'POST',
      url: '/api/purchase-invoices',
      headers: h(),
      payload: {
        supplierId: sup2.id,
        supplierInvoiceNo: 'COMP-991',
        warehouseId: whRawId,
        postImmediately: true,
        lines: [{ itemId: testItem.id, uomId: uomBookId, qty: 10, unitPrice: 40, taxRuleId: taxVat14Id }],
      },
    });
    expect(pinv2.statusCode).toBe(201);

    const cardRes = await app.inject({ method: 'GET', url: `/api/items/${testItem.id}/tracking-card`, headers: h() });
    expect(cardRes.statusCode).toBe(200);
    const card = cardRes.json();
    expect(card.supplierPriceComparison.length).toBeGreaterThanOrEqual(2);
    expect(card.priceSummary.maxPurchasePriceMinor).toBeGreaterThanOrEqual(40 * 10000);
    expect(card.movements.length).toBeGreaterThan(0);

    const supStmtRes = await app.inject({ method: 'GET', url: `/api/suppliers/${sup2.id}/statement`, headers: h() });
    expect(supStmtRes.statusCode).toBe(200);
    expect(supStmtRes.json().invoices.some((i: { supplier_invoice_no: string }) => i.supplier_invoice_no === 'COMP-991')).toBe(true);
    expect(supStmtRes.json().ledger.rows.length).toBeGreaterThan(0);

    const sinvs = (await app.inject({ method: 'GET', url: '/api/sales-invoices', headers: h() })).json() as Array<{ id: number }>;
    const docDetailsRes = await app.inject({ method: 'GET', url: `/api/documents/SALES_INVOICE/${sinvs[0].id}/details`, headers: h() });
    expect(docDetailsRes.statusCode).toBe(200);
    expect(docDetailsRes.json().journalLines.length).toBeGreaterThan(0);

    // 4. Clear Demo Transactions -> Seed Realistic Demo Data -> Check Dashboard Graphics & Overdue Alerts
    const clearRes = await app.inject({
      method: 'POST',
      url: '/api/system/clear-demo-transactions',
      headers: h(),
      payload: { password: 'admin', keepMasters: false },
    });
    expect(clearRes.statusCode, JSON.stringify(clearRes.json())).toBe(200);
    expect(clearRes.json().safetyBackupId).toBeGreaterThan(0);
    expect((await app.inject({ method: 'GET', url: '/api/sales-invoices', headers: h() })).json().length).toBe(0);

    const seedRes = await app.inject({
      method: 'POST',
      url: '/api/settings/seed-demo',
      headers: h(),
      payload: {},
    });
    expect(seedRes.statusCode).toBe(200);

    const dashRes = await app.inject({ method: 'GET', url: '/api/dashboard', headers: h() });
    expect(dashRes.statusCode).toBe(200);
    const dash = dashRes.json();
    expect(dash.monthlySeries.length).toBeGreaterThanOrEqual(1);
    expect(dash.expenseBreakdown.length).toBeGreaterThanOrEqual(1);

    const alertsRes = await app.inject({ method: 'GET', url: '/api/collections/overdue-alerts', headers: h() });
    expect(alertsRes.statusCode).toBe(200);
    expect(alertsRes.json().length).toBeGreaterThanOrEqual(1);
    expect(alertsRes.json()[0].daysOverdue).toBeGreaterThan(0);

    // 5. Factory Reset verification
    const badReset = await app.inject({
      method: 'POST',
      url: '/api/system/factory-reset',
      headers: h(),
      payload: { password: 'admin', confirmPhrase: 'WRONG', keepCompanyProfile: false },
    });
    expect(badReset.statusCode).toBe(400);

    const okReset = await app.inject({
      method: 'POST',
      url: '/api/system/factory-reset',
      headers: h(),
      payload: { password: 'admin', confirmPhrase: 'RESET', keepCompanyProfile: true },
    });
    expect(okReset.statusCode, JSON.stringify(okReset.json())).toBe(200);
    expect(okReset.json().safetyBackupId).toBeGreaterThan(0);

    // Session remains active & system cleanly zeroed & Trial Balance balanced
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: h() })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/sales-invoices', headers: h() })).json().length).toBe(0);
    const tbAfterReset = (await app.inject({ method: 'GET', url: '/api/accounting/trial-balance', headers: h() })).json();
    expect(tbAfterReset.isBalanced).toBe(true);
  });

  it('runs all interactive Report Center reports, rep custody linkage, draft edit, purchase amend & treasury cash-in', async () => {
    // Seed demo data (now includes rep receipts, handovers, commissions, and production order)
    const seedRes = await app.inject({ method: 'POST', url: '/api/settings/seed-demo', headers: h(), payload: {} });
    expect(seedRes.statusCode, JSON.stringify(seedRes.json())).toBe(200);

    // 1. Catalog & Lookups
    const catRes = await app.inject({ method: 'GET', url: '/api/report-center/catalog', headers: h() });
    expect(catRes.statusCode).toBe(200);
    expect(catRes.json().length).toBe(20);

    const lkpRes = await app.inject({ method: 'GET', url: '/api/report-center/lookups', headers: h() });
    expect(lkpRes.statusCode).toBe(200);
    const lookups = lkpRes.json();
    expect(lookups.reps.length).toBeGreaterThanOrEqual(1);
    expect(lookups.customers.length).toBeGreaterThanOrEqual(1);
    expect(lookups.suppliers.length).toBeGreaterThanOrEqual(1);
    expect(lookups.regions.length).toBeGreaterThanOrEqual(1);

    // 2. Run executive_master, rep_full, region_customers, customer_360, supplier_360, profit_and_loss_detailed
    const execRes = await app.inject({ method: 'GET', url: '/api/report-center/run/executive_master', headers: h() });
    expect(execRes.statusCode).toBe(200);
    expect(execRes.json().sections.length).toBeGreaterThanOrEqual(4);

    const repId = lookups.reps[0].id;
    const repFullRes = await app.inject({ method: 'GET', url: `/api/report-center/run/rep_full?repId=${repId}`, headers: h() });
    expect(repFullRes.statusCode).toBe(200);
    const repFull = repFullRes.json();
    const colSec = repFull.sections.find((s: { key: string }) => s.key === 'rep_collections_detail');
    expect(colSec.rows.length).toBeGreaterThanOrEqual(1);
    expect(colSec.rows[0].customer_name).toBeTruthy();
    expect(colSec.rows[0].receiving_treasury_name).toBeTruthy();

    const regId = lookups.regions[0].id;
    const regCustRes = await app.inject({ method: 'GET', url: `/api/report-center/run/region_customers?regionId=${regId}`, headers: h() });
    expect(regCustRes.statusCode).toBe(200);

    const custId = lookups.customers[0].id;
    const cust360Res = await app.inject({ method: 'GET', url: `/api/report-center/run/customer_360?customerId=${custId}`, headers: h() });
    expect(cust360Res.statusCode).toBe(200);

    const supId = lookups.suppliers[0].id;
    const sup360Res = await app.inject({ method: 'GET', url: `/api/report-center/run/supplier_360?supplierId=${supId}`, headers: h() });
    expect(sup360Res.statusCode).toBe(200);

    const pnlRes = await app.inject({ method: 'GET', url: '/api/report-center/run/profit_and_loss_detailed', headers: h() });
    expect(pnlRes.statusCode).toBe(200);

    // 3. Direct Treasury Cash-In & Printable fallback
    const trCash = (await app.inject({ method: 'GET', url: '/api/treasuries', headers: h() })).json()[0];
    const accs = (await app.inject({ method: 'GET', url: '/api/accounts', headers: h() })).json() as Array<{ id: number; is_postable: number; account_type: string }>;
    const revAcc = accs.find((a) => a.is_postable === 1 && a.account_type === 'REVENUE')!;
    const cashInRes = await app.inject({
      method: 'POST',
      url: '/api/treasury-cash-in',
      headers: h(),
      payload: { treasuryId: trCash.id, creditAccountId: revAcc.id, amount: 1500, description: 'إيداع نقدي تجريبي' },
    });
    expect(cashInRes.statusCode).toBe(201);
    const cashInPrint = await app.inject({ method: 'GET', url: `/api/print/TREASURY_CASH_IN/${cashInRes.json().journalEntryId}`, headers: h() });
    expect(cashInPrint.statusCode).toBe(200);

    // 4. Draft Purchase Invoice Full Edit + Post + Controlled Amendment
    const whs = (await app.inject({ method: 'GET', url: '/api/warehouses', headers: h() })).json() as Array<{ id: number }>;
    const itms = (await app.inject({ method: 'GET', url: '/api/items', headers: h() })).json() as Array<{ id: number; base_uom_id: number }>;
    const draftPur = (await app.inject({
      method: 'POST',
      url: '/api/purchase-invoices',
      headers: h(),
      payload: {
        supplierId: supId,
        warehouseId: whs[0].id,
        paymentMode: 'CREDIT',
        postImmediately: false,
        lines: [{ itemId: itms[0].id, uomId: itms[0].base_uom_id, qty: 2, unitPrice: 100 }],
      },
    })).json();
    const editPur = await app.inject({
      method: 'PUT',
      url: `/api/purchase-invoices/${draftPur.id}`,
      headers: h(),
      payload: {
        notes: 'مسودة معدلة',
        lines: [{ itemId: itms[0].id, uomId: itms[0].base_uom_id, qty: 5, unitPrice: 110 }],
      },
    });
    expect(editPur.statusCode).toBe(200);
    const postPur = await app.inject({ method: 'POST', url: `/api/purchase-invoices/${draftPur.id}/post`, headers: h(), payload: {} });
    expect(postPur.statusCode).toBe(200);

    const amendPur = await app.inject({
      method: 'POST',
      url: '/api/documents/amend-purchase-invoice',
      headers: h(),
      payload: {
        originalInvoiceId: draftPur.id,
        reason: 'تصحيح الكمية',
        confirmStep1: true,
        confirmStep2: true,
        managerPassword: 'admin',
        supplierId: supId,
        warehouseId: whs[0].id,
        lines: [{ itemId: itms[0].id, uomId: itms[0].base_uom_id, qty: 6, unitPrice: 110 }],
      },
    });
    expect(amendPur.statusCode).toBe(200);
    expect(amendPur.json().newInvoiceId).toBeGreaterThan(draftPur.id);

    // 5. Welcome Splash public config & password-protected toggle (wrong password -> 403, right password -> 200)
    const pubCfg1 = await app.inject({ method: 'GET', url: '/api/public/welcome-config' });
    expect(pubCfg1.statusCode).toBe(200);
    expect(pubCfg1.json().welcomeSplashEnabled).toBe(true);

    const badSplash = await app.inject({
      method: 'POST',
      url: '/api/settings/welcome-splash',
      headers: h(),
      payload: { enabled: false, password: 'wrong' },
    });
    expect(badSplash.statusCode).toBe(403);

    const okDisableSplash = await app.inject({
      method: 'POST',
      url: '/api/settings/welcome-splash',
      headers: h(),
      payload: { enabled: false, password: '216185' },
    });
    expect(okDisableSplash.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/public/welcome-config' })).json().welcomeSplashEnabled).toBe(false);

    const okEnableSplash = await app.inject({
      method: 'POST',
      url: '/api/settings/welcome-splash',
      headers: h(),
      payload: { enabled: true, password: '216185' },
    });
    expect(okEnableSplash.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/public/welcome-config' })).json().welcomeSplashEnabled).toBe(true);

    // 6. Fullscreen startup toggle & 8-digit Licensing (Trial single-use + Lifetime)
    const fsOff = await app.inject({
      method: 'POST',
      url: '/api/settings/fullscreen-startup',
      headers: h(),
      payload: { enabled: false },
    });
    expect(fsOff.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/public/welcome-config' })).json().fullscreenOnStartup).toBe(false);

    const licInit = (await app.inject({ method: 'GET', url: '/api/public/license-status' })).json();
    expect(licInit.status).toBe('UNACTIVATED');

    const badLic = await app.inject({ method: 'POST', url: '/api/public/license-activate', payload: { code: '11111111' } });
    expect(badLic.statusCode).toBe(403);

    const trial1 = await app.inject({ method: 'POST', url: '/api/public/license-activate', payload: { code: '48291736' } });
    expect(trial1.statusCode).toBe(200);
    expect(trial1.json().license.status).toBe('TRIAL_ACTIVE');
    expect(trial1.json().license.daysRemaining).toBe(60);

    // Second attempt with the trial code MUST be blocked
    const trial2 = await app.inject({ method: 'POST', url: '/api/public/license-activate', payload: { code: '48291736' } });
    expect(trial2.statusCode).toBe(403);

    // Upgrade to Lifetime 8-digit code
    const life = await app.inject({ method: 'POST', url: '/api/public/license-activate', payload: { code: '95738421' } });
    expect(life.statusCode).toBe(200);
    expect(life.json().license.status).toBe('LIFETIME');

    // 7. Trial Balance strictly balanced after all operations
    const tb = (await app.inject({ method: 'GET', url: '/api/accounting/trial-balance', headers: h() })).json();
    expect(tb.isBalanced).toBe(true);
  });
});
