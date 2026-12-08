import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type { AppDb } from '../db/connection.js';
import { loadOptionalDemoData } from '../db/demoSeed.js';

describe('PRINT MASTER ERP - Edge Cases: FIFO, Negative Stock, Discount Limits, Amendment & Demo Seed', () => {
  let app: FastifyInstance;
  let db: AppDb;
  let tmpDir: string;
  let adminToken: string;

  const h = (token = adminToken) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmerp-edge-'));
    const built = await buildApp({
      dbPath: path.join(tmpDir, 'edge.db'),
      storageDir: path.join(tmpDir, 'storage'),
      backupDir: path.join(tmpDir, 'backups'),
      serveWeb: false,
    });
    app = built.app;
    db = built.db;
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'admin', deviceId: 'edge-runner' },
    });
    adminToken = login.json().token;
  });

  afterAll(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('Demo Seed loads clean balanced starting state and passes Trial Balance', async () => {
    const res = loadOptionalDemoData(db, 1);
    expect(res.seeded).toBe(true);
    const tb = (await app.inject({ method: 'GET', url: '/api/accounting/trial-balance', headers: h() })).json();
    expect(tb.isBalanced).toBe(true);
  });

  it('FIFO Valuation consumes oldest cost layer first accurately', async () => {
    await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: h(),
      payload: { inventory_valuation_method: 'FIFO' },
    });

    const whs = (await app.inject({ method: 'GET', url: '/api/warehouses', headers: h() })).json();
    const whRaw = whs.find((w: { warehouse_type: string }) => w.warehouse_type === 'RAW_MATERIALS').id;
    const whFin = whs.find((w: { warehouse_type: string }) => w.warehouse_type === 'FINISHED_GOODS').id;
    const uoms = (await app.inject({ method: 'GET', url: '/api/uoms', headers: h() })).json();
    const uomUnit = uoms.find((u: { code: string }) => u.code === 'UNIT').id;

    const itemRes = await app.inject({
      method: 'POST',
      url: '/api/items',
      headers: h(),
      payload: { name: 'غلاف كوشيه 300 جم FIFO', itemType: 'COVER', baseUomId: uomUnit },
    });
    const itemId = itemRes.json().id;
    const supId = (await app.inject({ method: 'GET', url: '/api/suppliers', headers: h() })).json()[0].id;
    const custId = (await app.inject({ method: 'GET', url: '/api/customers', headers: h() })).json()[0].id;

    // Layer 1: 100 units @ 10 EGP on 2026-03-01
    await app.inject({
      method: 'POST',
      url: '/api/purchase-invoices',
      headers: h(),
      payload: {
        supplierId: supId,
        supplierInvoiceNo: 'FIFO-1',
        warehouseId: whRaw,
        invoiceDate: '2026-03-01',
        lines: [{ itemId, uomId: uomUnit, qty: 100, unitPrice: 10 }],
      },
    });

    // Layer 2: 100 units @ 20 EGP on 2026-03-05
    await app.inject({
      method: 'POST',
      url: '/api/purchase-invoices',
      headers: h(),
      payload: {
        supplierId: supId,
        supplierInvoiceNo: 'FIFO-2',
        warehouseId: whRaw,
        invoiceDate: '2026-03-05',
        lines: [{ itemId, uomId: uomUnit, qty: 100, unitPrice: 20 }],
      },
    });

    // Transfer 150 units RAW -> FIN: under FIFO, cost = (100 * 10) + (50 * 20) = 2,000 EGP!
    const mov = await app.inject({
      method: 'POST',
      url: '/api/inventory/movements',
      headers: h(),
      payload: {
        docType: 'TRANSFER',
        docDate: '2026-03-06',
        fromWarehouseId: whRaw,
        toWarehouseId: whFin,
        lines: [{ itemId, uomId: uomUnit, qty: 150 }],
      },
    });
    if (mov.statusCode !== 201) {
      throw new Error(`mov failed (${mov.statusCode}): ${JSON.stringify(mov.json())}`);
    }
    expect(mov.statusCode).toBe(201);
    expect(mov.json().totalValueMinor).toBe(2000 * 10000);

    // Negative stock blocked when trying to sell 200 units (only 150 available in whFin)
    const negAttempt = await app.inject({
      method: 'POST',
      url: '/api/sales-invoices',
      headers: h(),
      payload: {
        customerId: custId,
        warehouseId: whFin,
        invoiceDate: '2026-03-07',
        lines: [{ itemId, uomId: uomUnit, qty: 200, unitPrice: 30 }],
      },
    });
    expect(negAttempt.statusCode).toBe(400);
  });

  it('Discount limit blocks unauthorized excessive discount and Amendment creates snapshot & preserves audit', async () => {
    const roles = (await app.inject({ method: 'GET', url: '/api/roles', headers: h() })).json();
    const repRole = roles.find((r: { code: string }) => r.code === 'SALES_REP');
    const reps = (await app.inject({ method: 'GET', url: '/api/sales-reps', headers: h() })).json();
    const custs = (await app.inject({ method: 'GET', url: '/api/customers', headers: h() })).json();
    const rep1Cust = custs.find((c: { sales_rep_id: number }) => c.sales_rep_id === reps[0].id);

    await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: h(),
      payload: {
        username: 'disc_rep',
        fullName: 'مندوب حد خصم',
        password: 'Disc@1234',
        roleId: repRole.id,
        branchId: 1,
        salesRepId: reps[0].id,
        maxDiscountPct: 5,
      },
    });
    const repLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'disc_rep', password: 'Disc@1234', deviceId: 'disc-dev' },
    });
    const repTok = repLogin.json().token;

    const whs = (await app.inject({ method: 'GET', url: '/api/warehouses', headers: h() })).json();
    const whFin = whs.find((w: { warehouse_type: string }) => w.warehouse_type === 'FINISHED_GOODS').id;
    const editions = (await app.inject({ method: 'GET', url: '/api/editions', headers: h() })).json();
    const ed = editions[0];

    // Rep tries 25% discount (exceeds 5% limit!) -> MUST BE REJECTED!
    const badDisc = await app.inject({
      method: 'POST',
      url: '/api/sales-invoices',
      headers: h(repTok),
      payload: {
        customerId: rep1Cust.id,
        warehouseId: whFin,
        invoiceDate: '2026-03-08',
        invoiceDiscountType: 'PERCENT',
        invoiceDiscountValue: 25,
        lines: [{ itemId: ed.item_id, uomId: ed.base_uom_id, qty: 10, unitPrice: 100 }],
      },
    });
    expect(badDisc.statusCode).toBe(400);

    // Valid invoice by admin then markAmended via Controlled Reversal Protocol
    const goodInv = await app.inject({
      method: 'POST',
      url: '/api/sales-invoices',
      headers: h(),
      payload: {
        customerId: rep1Cust.id,
        salesRepId: reps[0].id,
        warehouseId: whFin,
        invoiceDate: '2026-03-08',
        lines: [{ itemId: ed.item_id, uomId: ed.base_uom_id, qty: 10, unitPrice: 100 }],
      },
    });
    expect(goodInv.statusCode).toBe(201);

    const amend = await app.inject({
      method: 'POST',
      url: '/api/documents/execute-cancellation',
      headers: h(),
      payload: {
        docType: 'SALES_INVOICE',
        docId: goodInv.json().id,
        reason: 'تعديل كمية الطلب بناءً على طلب المدرسة',
        confirmStep1: true,
        confirmStep2: true,
        managerPassword: 'admin',
        markAmended: true,
      },
    });
    expect(amend.statusCode).toBe(200);
    expect(amend.json().status).toBe('AMENDED');

    const ctrl = (await app.inject({ method: 'GET', url: '/api/control-center/summary', headers: h() })).json();
    expect(ctrl.amendedInvoices.length).toBeGreaterThanOrEqual(1);
    expect(ctrl.sensitiveAudits.length).toBeGreaterThanOrEqual(1);
  });
});
