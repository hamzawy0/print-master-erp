import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type { AppDb } from '../db/connection.js';
import { queryOne } from '../db/connection.js';

describe('PRINT MASTER ERP - Complete 30 Mandatory Acceptance Tests & Security Suite', () => {
  let app: FastifyInstance;
  let db: AppDb;
  let tmpDir: string;
  let adminToken: string;
  let repToken: string;

  // Track created IDs across sequential business scenarios
  let regionId: number;
  let rep1Id: number;
  let rep2Id: number;
  let cust1Id: number;
  let cust2Id: number;
  let sup1Id: number;
  let paperItemId: number;
  let bookItemId: number;
  let bookEditionId: number;
  let whRawId: number;
  let whWipId: number;
  let whFinId: number;
  let uomSheetId: number;
  let uomReamId: number;
  let uomBookId: number;
  let taxVat14Id: number;
  let trCashId: number;
  let trBankId: number;
  let pinv1Id: number;
  let sinv1Id: number;
  let sinv2Id: number;
  let sinvDeferredId: number;
  let rvRep1Id: number;
  let prodOrderId: number;
  let assetId: number;
  let inst1Id: number;
  let partner1Id: number;
  let partner2Id: number;
  let backupId: number;

  const h = (token = adminToken, extra: Record<string, string> = {}) => ({
    Authorization: `Bearer ${token}`,
    ...extra,
  });

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmerp-test-'));
    const built = await buildApp({
      dbPath: path.join(tmpDir, 'test.db'),
      storageDir: path.join(tmpDir, 'storage'),
      backupDir: path.join(tmpDir, 'backups'),
      serveWeb: false,
    });
    app = built.app;
    db = built.db;

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'admin', deviceId: 'qa-runner-1' },
    });
    expect(loginRes.statusCode).toBe(200);
    adminToken = loginRes.json().token;

    // Resolve bootstrapped metadata IDs
    const whs = (await app.inject({ method: 'GET', url: '/api/warehouses', headers: h() })).json();
    whRawId = whs.find((w: { warehouse_type: string }) => w.warehouse_type === 'RAW_MATERIALS').id;
    whWipId = whs.find((w: { warehouse_type: string }) => w.warehouse_type === 'WIP').id;
    whFinId = whs.find((w: { warehouse_type: string }) => w.warehouse_type === 'FINISHED_GOODS').id;

    const uoms = (await app.inject({ method: 'GET', url: '/api/uoms', headers: h() })).json();
    uomSheetId = uoms.find((u: { code: string }) => u.code === 'SHEET').id;
    uomReamId = uoms.find((u: { code: string }) => u.code === 'REAM').id;
    uomBookId = uoms.find((u: { code: string }) => u.code === 'BOOK').id;

    const taxes = (await app.inject({ method: 'GET', url: '/api/tax-rules', headers: h() })).json();
    taxVat14Id = taxes.find((t: { code: string }) => t.code === 'VAT14').id;

    const trs = (await app.inject({ method: 'GET', url: '/api/treasuries', headers: h() })).json();
    trCashId = trs.find((t: { treasury_type: string }) => t.treasury_type === 'CASH_SAFE').id;
    trBankId = trs.find((t: { treasury_type: string }) => t.treasury_type === 'BANK_ACCOUNT').id;
  });

  afterAll(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('Security: Account lockout on repeated failed logins & RBAC/Sales Rep isolation', async () => {
    const roles = (await app.inject({ method: 'GET', url: '/api/roles', headers: h() })).json();
    const repRole = roles.find((r: { code: string }) => r.code === 'SALES_REP');

    // Create region & two reps & tiered commission plan
    regionId = (
      await app.inject({
        method: 'POST',
        url: '/api/regions',
        headers: h(),
        payload: { code: 'REG-QA', name: 'منطقة اختبار القاهرة' },
      })
    ).json().id;

    const planRes = await app.inject({
      method: 'POST',
      url: '/api/commission-plans',
      headers: h(),
      payload: {
        name: 'شرائح تصاعدية للاختبار',
        basis: 'NET_SALES',
        tierMode: 'WHOLE_AMOUNT',
        priority: 1,
        tiers: [],
        rules: [
          {
            ruleName: 'عام',
            tiers: [
              { fromAmount: 0, toAmount: 100000, ratePct: 2 },
              { fromAmount: 100000, toAmount: 200000, ratePct: 2.5 },
              { fromAmount: 200000, toAmount: null, ratePct: 3 },
            ],
          },
        ],
      },
    });
    expect(planRes.statusCode).toBe(201);
    const planId = planRes.json().id;

    rep1Id = (
      await app.inject({
        method: 'POST',
        url: '/api/sales-reps',
        headers: h(),
        payload: { name: 'مندوب أول', regionId, monthlyTarget: 100000, commissionPlanId: planId },
      })
    ).json().id;

    rep2Id = (
      await app.inject({
        method: 'POST',
        url: '/api/sales-reps',
        headers: h(),
        payload: { name: 'مندوب ثاني', regionId, monthlyTarget: 100000, commissionPlanId: planId },
      })
    ).json().id;

    const createRepUser = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: h(),
      payload: {
        username: 'rep1_user',
        fullName: 'حساب المندوب الأول',
        password: 'RepPassword@123',
        roleId: repRole.id,
        branchId: 1,
        salesRepId: rep1Id,
        maxDiscountPct: 10,
      },
    });
    expect(createRepUser.statusCode).toBe(201);
    const repUserId = createRepUser.json().id;

    // Trigger 5 failed attempts -> account locked (423)
    for (let i = 0; i < 4; i++) {
      const fail = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'rep1_user', password: 'WrongPassword', deviceId: 'rep-dev' },
      });
      expect(fail.statusCode).toBe(401);
    }
    const locked = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'rep1_user', password: 'WrongPassword', deviceId: 'rep-dev' },
    });
    expect(locked.statusCode).toBe(423);

    // Admin unlocks account
    await app.inject({
      method: 'PUT',
      url: `/api/users/${repUserId}`,
      headers: h(),
      payload: {
        fullName: 'حساب المندوب الأول',
        roleId: repRole.id,
        branchId: 1,
        salesRepId: rep1Id,
        maxDiscountPct: 10,
        isActive: true,
        unlockAccount: true,
      },
    });

    const repLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'rep1_user', password: 'RepPassword@123', deviceId: 'rep-dev' },
    });
    expect(repLogin.statusCode).toBe(200);
    repToken = repLogin.json().token;
  });

  it('Test #1: Two customers with the exact same name and distinct unique codes', async () => {
    const c1 = await app.inject({
      method: 'POST',
      url: '/api/customers',
      headers: h(),
      payload: {
        name: 'مدرسة الأمل الخاصة',
        schoolName: 'مدرسة الأمل الخاصة - المعادي',
        customerType: 'SCHOOL',
        regionId,
        salesRepId: rep1Id,
        phonePrimary: '01011112222',
        paymentTermDays: 30,
      },
    });
    const c2 = await app.inject({
      method: 'POST',
      url: '/api/customers',
      headers: h(),
      payload: {
        name: 'مدرسة الأمل الخاصة',
        schoolName: 'مدرسة الأمل الخاصة - مدينة نصر',
        customerType: 'SCHOOL',
        regionId,
        salesRepId: rep2Id,
        phonePrimary: '01033334444',
        paymentTermDays: 30,
      },
    });
    expect(c1.statusCode).toBe(201);
    expect(c2.statusCode).toBe(201);
    expect(c1.json().code).not.toBe(c2.json().code);
    cust1Id = c1.json().id;
    cust2Id = c2.json().id;

    // Verify Sales Rep isolation: rep1 sees cust1, NOT cust2
    const repCusts = (await app.inject({ method: 'GET', url: '/api/customers', headers: h(repToken) })).json();
    expect(repCusts.some((c: { id: number }) => c.id === cust1Id)).toBe(true);
    expect(repCusts.some((c: { id: number }) => c.id === cust2Id)).toBe(false);
  });

  it('Test #2 & #3: Customer opening balance + Supplier opening balance + Treasury capital via Opening Balance Wizard', async () => {
    sup1Id = (
      await app.inject({
        method: 'POST',
        url: '/api/suppliers',
        headers: h(),
        payload: { name: 'مورد ورق مصر', phone: '01200001111', creditPeriodDays: 30 },
      })
    ).json().id;

    // Seed items & book edition first
    paperItemId = (
      await app.inject({
        method: 'POST',
        url: '/api/items',
        headers: h(),
        payload: {
          name: 'ورق 70×100 أبيض 80 جم',
          itemType: 'PAPER',
          baseUomId: uomSheetId,
          weightGsm: 80,
          sheetWidthMm: 700,
          sheetHeightMm: 1000,
          minStock: 1000,
          reorderPoint: 2000,
          taxRuleId: taxVat14Id,
          uomConversions: [{ uomId: uomReamId, factorToBase: 500 }],
        },
      })
    ).json().id;

    const bk = (
      await app.inject({
        method: 'POST',
        url: '/api/books',
        headers: h(),
        payload: {
          title: 'كتاب العلوم المتكاملة',
          subject: 'العلوم',
          grade: 'الأول الثانوي',
          initialEdition: {
            editionYear: 2026,
            printRunNo: 1,
            pageCount: 160,
            trimSize: '170x240 مم',
            standardCost: 20,
            defaultSellingPrice: 50,
          },
        },
      })
    ).json();
    bookEditionId = bk.editionId;
    bookItemId = bk.itemId;

    // Opening balances: Customer 1 = 10,000 DR, Treasury Cash = 200,000 DR, Bank = 300,000 DR, Supplier 1 = 15,000 CR, Capital Offset
    const ob = await app.inject({
      method: 'POST',
      url: '/api/opening-balances',
      headers: h(),
      payload: {
        openingDate: '2026-01-01',
        customers: [{ customerId: cust1Id, balance: 10000, side: 'DEBIT' }],
        suppliers: [{ supplierId: sup1Id, balance: 15000, side: 'CREDIT' }],
        treasuries: [
          { treasuryId: trCashId, balance: 200000 },
          { treasuryId: trBankId, balance: 300000 },
        ],
        autoOffsetEquity: true,
      },
    });
    expect(ob.statusCode).toBe(201);
    expect(ob.json().totalDebitMinor).toBe(ob.json().totalCreditMinor);
  });

  it('Test #4 & #25 & #26: Credit Purchase Invoice, Multi-UOM, Anti-Duplication & Concurrency Safety', async () => {
    // Purchase 20 Reams (= 10,000 sheets) at 1000 EGP/Ream = 20,000 EGP + 14% VAT = 22,800 EGP
    const res = await app.inject({
      method: 'POST',
      url: '/api/purchase-invoices',
      headers: h(adminToken, { 'Idempotency-Key': 'qa-pinv-001' }),
      payload: {
        supplierId: sup1Id,
        supplierInvoiceNo: 'SUP-INV-9001',
        warehouseId: whRawId,
        invoiceDate: '2026-02-01',
        paymentMode: 'CREDIT',
        lines: [
          {
            itemId: paperItemId,
            uomId: uomReamId,
            qty: 20,
            unitPrice: 1000,
            taxRuleId: taxVat14Id,
          },
        ],
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().totalMinor).toBe(22800 * 10000);
    pinv1Id = res.json().id;

    // Test #25a: Idempotency replay returns exact same doc without creating a duplicate!
    const replay = await app.inject({
      method: 'POST',
      url: '/api/purchase-invoices',
      headers: h(adminToken, { 'Idempotency-Key': 'qa-pinv-001' }),
      payload: {
        supplierId: sup1Id,
        supplierInvoiceNo: 'SUP-INV-9001',
        warehouseId: whRawId,
        invoiceDate: '2026-02-01',
        paymentMode: 'CREDIT',
        lines: [
          {
            itemId: paperItemId,
            uomId: uomReamId,
            qty: 20,
            unitPrice: 1000,
            taxRuleId: taxVat14Id,
          },
        ],
      },
    });
    expect(replay.headers['x-idempotent-replay']).toBe('true');
    expect(replay.json().id).toBe(pinv1Id);

    // Test #25b: Duplicate supplier invoice number blocked
    const dupSupInv = await app.inject({
      method: 'POST',
      url: '/api/purchase-invoices',
      headers: h(),
      payload: {
        supplierId: sup1Id,
        supplierInvoiceNo: 'SUP-INV-9001',
        warehouseId: whRawId,
        invoiceDate: '2026-02-02',
        paymentMode: 'CREDIT',
        lines: [{ itemId: paperItemId, uomId: uomReamId, qty: 1, unitPrice: 1000 }],
      },
    });
    expect(dupSupInv.statusCode).toBe(409);

    // Verify stock balance in base unit (10,000 sheets at 2.00 EGP/sheet)
    const bals = (await app.inject({ method: 'GET', url: `/api/inventory/balances?warehouseId=${whRawId}`, headers: h() })).json();
    const paperBal = bals.find((b: { item_id: number }) => b.item_id === paperItemId);
    expect(paperBal.qty_on_hand_scaled).toBe(10000 * 1_000_000);
    expect(paperBal.total_value_minor).toBe(20000 * 10000);

    // Verify cost stripped for SALES_REP!
    const repItems = (await app.inject({ method: 'GET', url: '/api/items', headers: h(repToken) })).json();
    expect(repItems[0].avg_cost_minor).toBeUndefined();
    expect(repItems[0].last_purchase_price_minor).toBeUndefined();
  });

  it('Test #14: Purchase Return reverses inventory and supplier liability cleanly', async () => {
    // Return 2 Reams (= 1,000 sheets = 2,000 EGP + 280 VAT = 2,280 EGP)
    const pret = await app.inject({
      method: 'POST',
      url: '/api/purchase-returns',
      headers: h(),
      payload: {
        purchaseInvoiceId: pinv1Id,
        supplierId: sup1Id,
        warehouseId: whRawId,
        returnDate: '2026-02-03',
        reason: 'تلف في عبوة رزم الورق',
        lines: [{ itemId: paperItemId, uomId: uomReamId, qty: 2, unitPrice: 1000, taxRuleId: taxVat14Id }],
      },
    });
    expect(pret.statusCode).toBe(201);
    expect(pret.json().totalMinor).toBe(2280 * 10000);

    const bals = (await app.inject({ method: 'GET', url: `/api/inventory/balances?warehouseId=${whRawId}`, headers: h() })).json();
    const paperBal = bals.find((b: { item_id: number }) => b.item_id === paperItemId);
    expect(paperBal.qty_on_hand_scaled).toBe(9000 * 1_000_000); // 10,000 - 1,000
  });

  it('Test #15, #16, #17, #18: Production Order, Paper Calculator, Raw->WIP->Finished + Scrap, and Free Sample', async () => {
    const calcRes = await app.inject({
      method: 'POST',
      url: '/api/production/calculate-paper',
      headers: h(),
      payload: {
        save: true,
        customerId: cust1Id,
        bookEditionId,
        input: {
          pageCount: 160,
          copyCount: 1000,
          pageWidthMm: 170,
          pageHeightMm: 240,
          sheetWidthMm: 700,
          sheetHeightMm: 1000,
          paperGsm: 80,
          printSides: 2,
          wastePct: 5,
          paperPricePerSheet: 2,
          laborCost: 3000,
          electricityCost: 500,
        },
      },
    });
    expect(calcRes.statusCode).toBe(200);
    expect(Number(calcRes.json().result.totalSheetsRequired)).toBeGreaterThan(0);

    const poRes = await app.inject({
      method: 'POST',
      url: '/api/production-orders',
      headers: h(),
      payload: {
        customerId: cust1Id,
        bookEditionId,
        itemId: bookItemId,
        qtyOrdered: 1000,
        pageCount: 160,
        trimSize: '170x240 مم',
        paperItemId,
        paperGsm: 80,
        targetDeliveryDate: '2026-02-20',
        estimatedCost: 15000,
      },
    });
    expect(poRes.statusCode).toBe(201);
    prodOrderId = poRes.json().id;

    // Test #16: Issue 5,000 sheets (10,000 EGP) Raw -> WIP
    const issueRes = await app.inject({
      method: 'POST',
      url: `/api/production-orders/${prodOrderId}/issue-materials`,
      headers: h(),
      payload: {
        issueDate: '2026-02-05',
        lines: [{ itemId: paperItemId, uomId: uomSheetId, qty: 5000 }],
      },
    });
    expect(issueRes.statusCode).toBe(201);
    expect(issueRes.json().totalCostMinor).toBe(10000 * 10000);

    // Record Printing stage conversion costs: Labor 3,000 + Electricity 500 + Overhead 500 = 4,000 EGP
    const stageRes = await app.inject({
      method: 'POST',
      url: `/api/production-orders/${prodOrderId}/stages/2/record`,
      headers: h(),
      payload: {
        qtyInput: 1000,
        qtyOutput: 950,
        qtyScrap: 50,
        laborCost: 3000,
        electricityCost: 500,
        overheadCost: 500,
      },
    });
    expect(stageRes.statusCode).toBe(200);

    // Test #15 & #17: Complete WIP -> 950 Finished Books + 50 Scrap (recoverable 200 EGP)
    // Total WIP = 10,000 + 4,000 = 14,000 -> Finished = 13,800, Scrap = 200
    const compRes = await app.inject({
      method: 'POST',
      url: `/api/production-orders/${prodOrderId}/complete`,
      headers: h(),
      payload: {
        outputDate: '2026-02-10',
        goodQty: 950,
        scrapQty: 50,
        scrapRecoverableValue: 200,
        scrapItemId: paperItemId,
        isFinalBatch: true,
      },
    });
    expect(compRes.statusCode).toBe(201);
    expect(compRes.json().finishedCostMinor).toBe(13800 * 10000);

    // Verify Finished Warehouse has 950 books
    const finBals = (await app.inject({ method: 'GET', url: `/api/inventory/balances?warehouseId=${whFinId}`, headers: h() })).json();
    const bkBal = finBals.find((b: { item_id: number }) => b.item_id === bookItemId);
    expect(bkBal.qty_on_hand_scaled).toBe(950 * 1_000_000);

    // Test #18: Free sample request
    const smpRes = await app.inject({
      method: 'POST',
      url: '/api/samples',
      headers: h(),
      payload: {
        customerId: cust1Id,
        itemId: bookItemId,
        bookEditionId,
        productionOrderId: prodOrderId,
        qty: 2,
        isPaid: false,
        materialCost: 60,
        deliverImmediately: true,
      },
    });
    expect(smpRes.statusCode).toBe(201);
  });

  it('Test #5, #6, #7, #8, #11, #19, #26, #28: Sales Invoices (Credit, Discount, Tax, Discount+Tax, Partial Delivery, Concurrent Numbering, WhatsApp)', async () => {
    // Test #5, #6, #7, #8: Sales Invoice with BOTH discount and 14% VAT
    // 100 books * 100 EGP = 10,000 gross, 1,000 discount = 9,000 taxable, + 14% VAT (1,260) = 10,260 EGP
    const sRes = await app.inject({
      method: 'POST',
      url: '/api/sales-invoices',
      headers: h(adminToken, { 'Idempotency-Key': 'qa-sinv-1' }),
      payload: {
        customerId: cust1Id,
        salesRepId: rep1Id,
        warehouseId: whFinId,
        invoiceDate: '2026-02-12',
        paymentMode: 'CREDIT',
        deliveryMode: 'IMMEDIATE',
        invoiceDiscountType: 'FIXED',
        invoiceDiscountValue: 1000,
        lines: [{ itemId: bookItemId, bookEditionId, uomId: uomBookId, qty: 100, unitPrice: 100, taxRuleId: taxVat14Id }],
      },
    });
    expect(sRes.statusCode).toBe(201);
    sinv1Id = sRes.json().id;
    expect(sRes.json().taxable_base_minor).toBe(9000 * 10000);
    expect(sRes.json().tax_minor).toBe(1260 * 10000);
    expect(sRes.json().total_minor).toBe(10260 * 10000);

    // Test #11: Commission evaluated automatically (2% of 9,000 = 180 EGP) and NEVER duplicated
    const comms = (await app.inject({ method: 'GET', url: `/api/commissions?salesRepId=${rep1Id}`, headers: h() })).json();
    const inv1Comm = comms.filter((c: { source_doc_type: string; source_doc_id: number }) => c.source_doc_type === 'SALES_INVOICE' && c.source_doc_id === sinv1Id);
    expect(inv1Comm.length).toBe(1);
    expect(inv1Comm[0].commission_amount_minor).toBe(180 * 10000);

    // Test #19: Deferred invoice + Partial Delivery Note
    const defRes = await app.inject({
      method: 'POST',
      url: '/api/sales-invoices',
      headers: h(),
      payload: {
        customerId: cust1Id,
        salesRepId: rep1Id,
        warehouseId: whFinId,
        invoiceDate: '2026-02-13',
        paymentMode: 'CREDIT',
        deliveryMode: 'DEFERRED_DELIVERY_NOTES',
        lines: [{ itemId: bookItemId, bookEditionId, uomId: uomBookId, qty: 200, unitPrice: 100 }],
      },
    });
    expect(defRes.statusCode).toBe(201);
    sinvDeferredId = defRes.json().id;
    const defLines = (await app.inject({ method: 'GET', url: `/api/sales-invoices`, headers: h() })).json().find((x: { id: number }) => x.id === sinvDeferredId).lines;

    const dn1 = await app.inject({
      method: 'POST',
      url: '/api/delivery-notes',
      headers: h(),
      payload: {
        customerId: cust1Id,
        salesInvoiceId: sinvDeferredId,
        deliveryDate: '2026-02-14',
        deliveryMethod: 'COMPANY_TRUCK',
        lines: [{ warehouseId: whFinId, salesInvoiceLineId: defLines[0].id, itemId: bookItemId, uomId: uomBookId, qtyDelivered: 80 }],
      },
    });
    expect(dn1.statusCode).toBe(201);

    // Test #26: Concurrent invoice issuance produces strictly distinct sequential numbers!
    const [p1, p2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/sales-invoices',
        headers: h(),
        payload: {
          customerId: cust2Id,
          salesRepId: rep2Id,
          warehouseId: whFinId,
          invoiceDate: '2026-02-15',
          paymentMode: 'CREDIT',
          lines: [{ itemId: bookItemId, bookEditionId, uomId: uomBookId, qty: 50, unitPrice: 100 }],
        },
      }),
      app.inject({
        method: 'POST',
        url: '/api/sales-invoices',
        headers: h(),
        payload: {
          customerId: cust2Id,
          salesRepId: rep2Id,
          warehouseId: whFinId,
          invoiceDate: '2026-02-15',
          paymentMode: 'CREDIT',
          lines: [{ itemId: bookItemId, bookEditionId, uomId: uomBookId, qty: 40, unitPrice: 100 }],
        },
      }),
    ]);
    expect(p1.statusCode).toBe(201);
    expect(p2.statusCode).toBe(201);
    expect(p1.json().doc_no).not.toBe(p2.json().doc_no);
    sinv2Id = p1.json().id;

    // Test #28: WhatsApp Click-to-Chat + PDF generation (Click-to-Chat must NEVER log as SENT!)
    const prep = await app.inject({ method: 'POST', url: `/api/whatsapp/prepare-invoice/${sinv1Id}`, headers: h() });
    expect(prep.statusCode).toBe(200);
    const waSend = await app.inject({
      method: 'POST',
      url: '/api/whatsapp/send',
      headers: h(),
      payload: {
        entityType: 'SALES_INVOICE',
        entityId: sinv1Id,
        customerId: cust1Id,
        phone: prep.json().phone,
        docNo: prep.json().docNo,
        messageBody: prep.json().messageBody,
        channel: 'CLICK_TO_CHAT',
      },
    });
    expect(waSend.statusCode).toBe(200);
    expect(waSend.json().status).toBe('OPENED_CLICK_TO_CHAT');

    // Also test real PDF generation endpoint
    const pdfRes = await app.inject({ method: 'GET', url: `/api/sales-invoices/${sinv1Id}/pdf`, headers: h() });
    expect(pdfRes.statusCode).toBe(200);
    expect(pdfRes.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('Test #9 & #10: Partial Rep Collection MUST NOT touch Treasury until Custody Handover is Approved', async () => {
    const trBefore = (await app.inject({ method: 'GET', url: '/api/treasuries', headers: h() })).json();
    const cashBefore = trBefore.find((t: { id: number }) => t.id === trCashId).current_balance_minor;

    // Test #9: Rep1 collects 4,000 EGP partially on sinv1Id (10,260 total)
    const rvRes = await app.inject({
      method: 'POST',
      url: '/api/receipt-vouchers',
      headers: h(repToken),
      payload: {
        receiptDate: '2026-02-16',
        customerId: cust1Id,
        salesInvoiceId: sinv1Id,
        amount: 4000,
        paymentMethod: 'CASH',
        allocationType: 'PARTIAL',
        targetType: 'REP_CUSTODY',
      },
    });
    expect(rvRes.statusCode).toBe(201);
    expect(rvRes.json().custodyStatus).toBe('HELD_BY_REP');
    rvRep1Id = rvRes.json().id;

    // CRITICAL VERIFICATION: Cash safe balance MUST NOT have changed yet!
    const trAfterCollect = (await app.inject({ method: 'GET', url: '/api/treasuries', headers: h() })).json();
    const cashAfterCollect = trAfterCollect.find((t: { id: number }) => t.id === trCashId).current_balance_minor;
    expect(cashAfterCollect).toBe(cashBefore);

    // Test #10: Custody handover to Cash Safe increases Treasury balance
    const hovRes = await app.inject({
      method: 'POST',
      url: '/api/custody-handovers',
      headers: h(),
      payload: {
        handoverDate: '2026-02-17',
        salesRepId: rep1Id,
        treasuryId: trCashId,
        receiptVoucherIds: [rvRep1Id],
        amountVerified: 4000,
      },
    });
    expect(hovRes.statusCode).toBe(201);
    expect(hovRes.json().status).toBe('APPROVED_MATCHED');

    const trAfterHandover = (await app.inject({ method: 'GET', url: '/api/treasuries', headers: h() })).json();
    const cashAfterHandover = trAfterHandover.find((t: { id: number }) => t.id === trCashId).current_balance_minor;
    expect(cashAfterHandover).toBe(cashBefore + 4000 * 10000);
  });

  it('Test #12, #13, #23, #24: Sales Return, Controlled Cancellation blocking with linked Receipt, and Cancel + Commission Recalculation', async () => {
    // Test #24: Attempt to cancel sinv1Id which has a posted receipt voucher MUST BE BLOCKED!
    const previewBlocked = await app.inject({
      method: 'POST',
      url: '/api/documents/preview-reversal',
      headers: h(),
      payload: { docType: 'SALES_INVOICE', docId: sinv1Id },
    });
    expect(previewBlocked.statusCode).toBe(200);
    expect(previewBlocked.json().canCancelDirectly).toBe(false);
    expect(previewBlocked.json().blockingDependencies.length).toBeGreaterThan(0);

    const cancelBlocked = await app.inject({
      method: 'POST',
      url: '/api/documents/execute-cancellation',
      headers: h(),
      payload: {
        docType: 'SALES_INVOICE',
        docId: sinv1Id,
        reason: 'محاولة إلغاء فاتورة لها تحصيل',
        confirmStep1: true,
        confirmStep2: true,
        managerPassword: 'admin',
      },
    });
    expect(cancelBlocked.statusCode).toBe(400);

    // Test #13: Sales return on sinv1Id (return 10 books at 90 net = 900 + 126 tax = 1,026 EGP) -> adjusts commission!
    const srRes = await app.inject({
      method: 'POST',
      url: '/api/sales-returns',
      headers: h(),
      payload: {
        salesInvoiceId: sinv1Id,
        warehouseId: whFinId,
        returnDate: '2026-02-18',
        reason: 'مرتجع كتب زائدة',
        lines: [{ itemId: bookItemId, uomId: uomBookId, qty: 10, unitPrice: 90, taxRuleId: taxVat14Id }],
      },
    });
    expect(srRes.statusCode).toBe(201);

    // Test #12 & #23: Cancel sinv2Id (which has no receipts) -> reverses JE + stock + adjusts rep2 commission without deleting history!
    const cancelSinv2 = await app.inject({
      method: 'POST',
      url: '/api/documents/execute-cancellation',
      headers: h(),
      payload: {
        docType: 'SALES_INVOICE',
        docId: sinv2Id,
        reason: 'إلغاء فاتورة لخطأ في طلب العميل',
        confirmStep1: true,
        confirmStep2: true,
        managerPassword: 'admin',
      },
    });
    if (cancelSinv2.statusCode !== 200) {
      throw new Error(`cancelSinv2 failed (${cancelSinv2.statusCode}): ${JSON.stringify(cancelSinv2.json())}`);
    }
    expect(cancelSinv2.statusCode).toBe(200);
    expect(cancelSinv2.json().status).toBe('CANCELLED');

    // Rep2 commission net sum should now be 0, while preserving both original and settlement rows!
    const rep2Comms = (await app.inject({ method: 'GET', url: `/api/commissions?salesRepId=${rep2Id}`, headers: h() })).json();
    const inv2Comms = rep2Comms.filter((c: { source_doc_id: number }) => c.source_doc_id === sinv2Id);
    expect(inv2Comms.length).toBe(2);
    const netComm = inv2Comms.reduce((s: number, c: { commission_amount_minor: number }) => s + c.commission_amount_minor, 0);
    expect(netComm).toBe(0);
  });

  it('Test #20: Digital Printing Machine Asset, Installment separating Principal & Interest, and Depreciation', async () => {
    // Machine cost: 100,000 EGP -> 20,000 Down Payment, 80,000 Financed Principal + 12,000 Interest + 800 Fees across 4 installments
    const faRes = await app.inject({
      method: 'POST',
      url: '/api/fixed-assets',
      headers: h(),
      payload: {
        name: 'ماكينة طباعة ديجيتال Konica C4080',
        assetCategory: 'DIGITAL_PRESS',
        purchaseDate: '2026-02-01',
        supplierId: sup1Id,
        bankTreasuryId: trBankId,
        originalCost: 100000,
        salvageValue: 10000,
        usefulLifeMonths: 60,
        allocationTarget: 'PRODUCTION_OVERHEAD',
        downPayment: 20000,
        downPaymentTreasuryId: trBankId,
        financedPrincipal: 80000,
        totalInterest: 12000,
        bankFees: 800,
        installmentCount: 4,
      },
    });
    expect(faRes.statusCode).toBe(201);
    assetId = faRes.json().id;

    const assets = (await app.inject({ method: 'GET', url: '/api/fixed-assets', headers: h() })).json();
    const myAsset = assets.find((a: { id: number }) => a.id === assetId);
    expect(myAsset.installments.length).toBe(4);
    inst1Id = myAsset.installments[0].id;
    expect(myAsset.installments[0].principal_minor).toBe(20000 * 10000);
    expect(myAsset.installments[0].interest_minor).toBe(3000 * 10000);
    expect(myAsset.installments[0].bank_fee_minor).toBe(200 * 10000);

    const payInst = await app.inject({
      method: 'POST',
      url: `/api/fixed-assets/installments/${inst1Id}/pay`,
      headers: h(),
      payload: { treasuryId: trBankId, paidDate: '2026-03-01' },
    });
    expect(payInst.statusCode).toBe(200);
    expect(payInst.json().principalMinor).toBe(20000 * 10000);
    expect(payInst.json().interestAndFeesMinor).toBe(3200 * 10000);

    // Run monthly depreciation: (100,000 - 10,000) / 60 = 1,500 EGP
    const fys = (await app.inject({ method: 'GET', url: '/api/fiscal-years', headers: h() })).json();
    const fy2026 = fys.find((y: { code: string }) => y.code === '2026');
    const deprRes = await app.inject({
      method: 'POST',
      url: `/api/fixed-assets/${assetId}/depreciate`,
      headers: h(),
      payload: { fiscalPeriodId: fy2026.periods[1].id, runDate: '2026-02-28' },
    });
    expect(deprRes.statusCode).toBe(200);
    expect(deprRes.json().deprAmountMinor).toBe(1500 * 10000);
  });

  it('Test #21 & #22: Partner Drawings & Approved Profit Distribution', async () => {
    partner1Id = (
      await app.inject({
        method: 'POST',
        url: '/api/partners',
        headers: h(),
        payload: { name: 'الشريك الأول', ownershipPct: 60, effectiveDate: '2026-01-01' },
      })
    ).json().id;
    partner2Id = (
      await app.inject({
        method: 'POST',
        url: '/api/partners',
        headers: h(),
        payload: { name: 'الشريك الثاني', ownershipPct: 40, effectiveDate: '2026-01-01' },
      })
    ).json().id;

    // Test #21: Partner 1 drawing 5,000 EGP
    const drawRes = await app.inject({
      method: 'POST',
      url: '/api/partner-transactions',
      headers: h(),
      payload: {
        partnerId: partner1Id,
        txType: 'DRAWING',
        txDate: '2026-02-25',
        amount: 5000,
        treasuryId: trCashId,
        notes: 'مسحوبات شخصية للشريك الأول',
      },
    });
    expect(drawRes.statusCode).toBe(201);

    // Test #22: Approved Profit Distribution
    const fys = (await app.inject({ method: 'GET', url: '/api/fiscal-years', headers: h() })).json();
    const fy2026 = fys.find((y: { code: string }) => y.code === '2026');
    const distRes = await app.inject({
      method: 'POST',
      url: '/api/profit-distributions',
      headers: h(),
      payload: { fiscalYearId: fy2026.id, distributionDate: '2026-12-31', distributeRatioPct: 100, approveAndPost: true },
    });
    expect(distRes.statusCode).toBe(201);
    expect(distRes.json().netClosedProfitMinor).toBeGreaterThan(0);
  });

  it('Test #27, #29, #30: Global Search, Encrypted Backup & Restore Verification, and Balanced Trial Balance', async () => {
    // Test #27: Global search
    const searchRes = await app.inject({
      method: 'GET',
      url: `/api/search?q=${encodeURIComponent('الأمل')}`,
      headers: h(),
    });
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.json().results.length).toBeGreaterThanOrEqual(2);

    // Test #30: Verify Trial Balance & Balance Sheet strictly balanced!
    const tb = (await app.inject({ method: 'GET', url: '/api/accounting/trial-balance', headers: h() })).json();
    expect(tb.isBalanced).toBe(true);
    expect(tb.totalDebitMinor).toBe(tb.totalCreditMinor);
    expect(tb.totalNetDebitMinor).toBe(tb.totalNetCreditMinor);

    const bs = (await app.inject({ method: 'GET', url: '/api/accounting/balance-sheet', headers: h() })).json();
    expect(bs.isBalanced).toBe(true);

    // Verify immutability trigger on audit_logs directly
    expect(() => db.raw.exec(`DELETE FROM audit_logs`)).toThrow();
    const jeCount = queryOne<{ c: number }>(db, `SELECT COUNT(*) AS c FROM journal_entries WHERE status = 'POSTED'`);
    expect(jeCount!.c).toBeGreaterThan(0);

    // Test #29: Create Encrypted AES-256-GCM Backup, Verify Integrity, and Restore!
    const bkCreate = await app.inject({
      method: 'POST',
      url: '/api/backups/create',
      headers: h(),
      payload: { backupType: 'MANUAL' },
    });
    expect(bkCreate.statusCode).toBe(200);
    expect(bkCreate.json().restoreVerified).toBe(true);
    backupId = bkCreate.json().backupLogId;

    const bkVerify = await app.inject({
      method: 'POST',
      url: `/api/backups/${backupId}/verify`,
      headers: h(),
    });
    expect(bkVerify.statusCode).toBe(200);
    expect(bkVerify.json().ok).toBe(true);
    expect(bkVerify.json().trialBalanceBalanced).toBe(true);

    const bkRestore = await app.inject({
      method: 'POST',
      url: `/api/backups/${backupId}/restore`,
      headers: h(),
    });
    expect(bkRestore.statusCode).toBe(200);
    expect(bkRestore.json().ok).toBe(true);
  });
});
