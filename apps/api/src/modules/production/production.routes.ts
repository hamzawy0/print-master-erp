import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  calculatePaperAndPrintCost,
  d,
  Decimal,
  PRODUCTION_DEFAULT_STAGES,
  QTY_SCALE,
  toMinor,
  toScaledPct,
  toScaledQty,
  todayInTimezone,
} from '@print-master/shared';
import { writeAuditLog } from '../../core/audit.js';
import {
  requireAuth,
  requirePermission,
  stripSensitiveCostFields,
} from '../../core/security.js';
import { allocateDocNo } from '../../core/sequences.js';
import { execute, queryAll, queryOne, withTransaction } from '../../db/connection.js';
import { createJournalEntry, getSystemAccountId } from '../../engines/accounting.engine.js';
import { postStockMovement } from '../../engines/inventory.engine.js';

export async function productionRoutes(app: FastifyInstance): Promise<void> {
  // ---------------- MACHINES ----------------
  app.get('/api/machines', { preHandler: requireAuth }, async (req) => {
    return queryAll(
      req.db,
      `SELECT m.*, cc.name AS cost_center_name, b.name AS branch_name
       FROM machines m
       LEFT JOIN cost_centers cc ON cc.id = m.cost_center_id
       LEFT JOIN branches b ON b.id = m.branch_id
       WHERE m.status != 'RETIRED'
       ORDER BY m.id ASC`
    );
  });

  app.post('/api/machines', { preHandler: requirePermission('production.create') }, async (req, reply) => {
    const schema = z.object({
      code: z.string().min(2),
      name: z.string().min(2),
      machineType: z.enum(['DIGITAL_PRESS', 'OFFSET_PRESS', 'CUTTER', 'COLLATOR', 'STITCHER', 'BINDER', 'LAMINATOR', 'OTHER']),
      hourlyRate: z.union([z.number(), z.string()]).default(0),
      pmIntervalHours: z.union([z.number(), z.string()]).default(250),
      nextPmDueDate: z.string().optional(),
      fixedAssetId: z.number().int().positive().nullable().optional(),
    });
    const body = schema.parse(req.body);
    const out = withTransaction(req.db, () => {
      const now = new Date().toISOString();
      const ccRes = execute(
        req.db,
        `INSERT INTO cost_centers (code, name, center_type, branch_id, is_active, created_at)
         VALUES (?, ?, 'MACHINE', ?, 1, ?)`,
        `CC-${body.code.toUpperCase()}`,
        `مركز تكلفة: ${body.name}`,
        req.authUser!.branchId,
        now
      );
      const res = execute(
        req.db,
        `INSERT INTO machines (
          fixed_asset_id, code, name, machine_type, branch_id, cost_center_id,
          hourly_rate_minor, pm_interval_hours_scaled, next_pm_due_date, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)`,
        body.fixedAssetId ?? null,
        body.code.toUpperCase(),
        body.name,
        body.machineType,
        req.authUser!.branchId,
        ccRes.lastInsertRowid,
        toMinor(body.hourlyRate),
        toScaledQty(body.pmIntervalHours),
        body.nextPmDueDate ?? null,
        now
      );
      return { id: res.lastInsertRowid, costCenterId: ccRes.lastInsertRowid };
    });
    return reply.code(201).send(out);
  });

  // ---------------- PAPER & INDUSTRIAL COST CALCULATOR ----------------
  app.get('/api/production/calculations', { preHandler: requireAuth }, async (req) => {
    return queryAll(
      req.db,
      `SELECT pcc.*, c.name AS customer_name
       FROM paper_cost_calculations pcc
       LEFT JOIN customers c ON c.id = pcc.customer_id
       ORDER BY pcc.id DESC LIMIT 100`
    );
  });

  app.post('/api/production/calculate-paper', { preHandler: requireAuth }, async (req) => {
    const schema = z.object({
      save: z.boolean().default(false),
      customerId: z.number().int().positive().nullable().optional(),
      bookEditionId: z.number().int().positive().nullable().optional(),
      manualOverrideReason: z.string().optional(),
      input: z.object({
        pageCount: z.number().int().positive(),
        copyCount: z.number().int().positive(),
        extraCopies: z.number().int().min(0).default(0),
        pageWidthMm: z.number().positive(),
        pageHeightMm: z.number().positive(),
        sheetWidthMm: z.number().positive(),
        sheetHeightMm: z.number().positive(),
        paperGsm: z.number().positive(),
        printSides: z.union([z.literal(1), z.literal(2)]).default(2),
        wastePct: z.number().min(0).max(100).default(5),
        paperPricePerTon: z.number().min(0).optional(),
        paperPricePerSheet: z.number().min(0).optional(),
        inkCostTotal: z.number().min(0).optional(),
        platesCount: z.number().min(0).optional(),
        plateUnitCost: z.number().min(0).optional(),
        coverUnitCost: z.number().min(0).optional(),
        bindingUnitCost: z.number().min(0).optional(),
        laborCost: z.number().min(0).optional(),
        electricityCost: z.number().min(0).optional(),
        machineHours: z.number().min(0).optional(),
        machineHourlyRate: z.number().min(0).optional(),
        maintenanceCost: z.number().min(0).optional(),
        overheadCost: z.number().min(0).optional(),
        manualPaperSheetsOverride: z.number().int().positive().optional(),
      }),
    });
    const body = schema.parse(req.body);
    const result = calculatePaperAndPrintCost(body.input);

    let savedId: number | null = null;
    let docNo: string | null = null;
    if (body.save) {
      const alloc = allocateDocNo(req.db, req.authUser!.branchId, 'PAPER_CALC');
      docNo = alloc.docNo;
      const res = execute(
        req.db,
        `INSERT INTO paper_cost_calculations (
          doc_no, customer_id, book_edition_id, input_json, result_json,
          manual_override_sheets, manual_override_by, manual_override_reason, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        docNo,
        body.customerId ?? null,
        body.bookEditionId ?? null,
        JSON.stringify(body.input),
        JSON.stringify(result),
        body.input.manualPaperSheetsOverride ?? null,
        body.input.manualPaperSheetsOverride ? req.authUser!.id : null,
        body.manualOverrideReason ?? null,
        req.authUser!.id,
        new Date().toISOString()
      );
      savedId = res.lastInsertRowid;
    }
    return { id: savedId, docNo, input: body.input, result };
  });

  // ---------------- BOMs ----------------
  app.get('/api/boms', { preHandler: requireAuth }, async (req) => {
    const boms = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT b.*, i.name AS item_name, i.code AS item_code
       FROM boms b JOIN items i ON i.id = b.item_id ORDER BY b.id DESC`
    );
    return boms.map((b) => ({
      ...stripSensitiveCostFields(req.authUser!, b),
      lines: queryAll(
        req.db,
        `SELECT bl.*, i.name AS item_name, u.name_ar AS uom_name
         FROM bom_lines bl
         LEFT JOIN items i ON i.id = bl.item_id
         LEFT JOIN units_of_measure u ON u.id = bl.uom_id
         WHERE bl.bom_id = ?`,
        Number(b.id)
      ),
    }));
  });

  app.post('/api/boms', { preHandler: requirePermission('production.create') }, async (req, reply) => {
    const schema = z.object({
      name: z.string().min(2),
      itemId: z.number().int().positive(),
      bookEditionId: z.number().int().positive().nullable().optional(),
      batchQty: z.union([z.number(), z.string()]).default(1000),
      standardWastePct: z.union([z.number(), z.string()]).default(5),
      lines: z.array(z.object({
        componentType: z.enum(['PAPER', 'INK', 'PLATE', 'COVER', 'BINDING', 'PACKAGING', 'LABOR', 'ELECTRICITY', 'MACHINE', 'MAINTENANCE', 'OVERHEAD']),
        itemId: z.number().int().positive().nullable().optional(),
        uomId: z.number().int().positive().nullable().optional(),
        qtyPerBatch: z.union([z.number(), z.string()]).default(0),
        wastePct: z.union([z.number(), z.string()]).default(0),
        standardCost: z.union([z.number(), z.string()]).default(0),
        notes: z.string().optional(),
      })).min(1),
    });
    const body = schema.parse(req.body);
    const out = withTransaction(req.db, () => {
      const code = `BOM-${Date.now().toString().slice(-6)}`;
      const res = execute(
        req.db,
        `INSERT INTO boms (code, name, item_id, book_edition_id, batch_qty_scaled, standard_waste_pct_scaled, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
        code, body.name, body.itemId, body.bookEditionId ?? null,
        toScaledQty(body.batchQty), toScaledPct(body.standardWastePct), new Date().toISOString()
      );
      for (const l of body.lines) {
        execute(
          req.db,
          `INSERT INTO bom_lines (bom_id, component_type, item_id, uom_id, qty_per_batch_scaled, waste_pct_scaled, standard_cost_minor, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          res.lastInsertRowid, l.componentType, l.itemId ?? null, l.uomId ?? null,
          toScaledQty(l.qtyPerBatch), toScaledPct(l.wastePct), toMinor(l.standardCost), l.notes ?? null
        );
      }
      return { id: res.lastInsertRowid, code };
    });
    return reply.code(201).send(out);
  });

  // ---------------- PRODUCTION ORDERS ----------------
  app.get('/api/production-orders', { preHandler: requireAuth }, async (req) => {
    const rows = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT po.*, c.name AS customer_name, i.name AS item_name, i.code AS item_code,
              m.name AS machine_name, u.full_name AS supervisor_name,
              be.edition_year, be.print_run_no
       FROM production_orders po
       LEFT JOIN customers c ON c.id = po.customer_id
       JOIN items i ON i.id = po.item_id
       LEFT JOIN machines m ON m.id = po.primary_machine_id
       LEFT JOIN users u ON u.id = po.supervisor_id
       LEFT JOIN book_editions be ON be.id = po.book_edition_id
       ORDER BY po.id DESC`
    );
    return rows.map((r) => {
      const stripped = stripSensitiveCostFields(req.authUser!, r);
      const stages = queryAll(
        req.db,
        `SELECT pos.*, m.name AS machine_name FROM production_order_stages pos
         LEFT JOIN machines m ON m.id = pos.machine_id
         WHERE pos.production_order_id = ? ORDER BY pos.stage_seq ASC`,
        Number(r.id)
      );
      const materialIssues = queryAll(
        req.db,
        `SELECT * FROM production_material_issues WHERE production_order_id = ? ORDER BY id DESC`,
        Number(r.id)
      );
      const outputs = queryAll(
        req.db,
        `SELECT * FROM production_outputs WHERE production_order_id = ? ORDER BY id DESC`,
        Number(r.id)
      );
      const reworks = queryAll(
        req.db,
        `SELECT * FROM rework_authorizations WHERE production_order_id = ? ORDER BY id DESC`,
        Number(r.id)
      );
      return { ...stripped, stages, materialIssues, outputs, reworks };
    });
  });

  app.post('/api/production-orders', { preHandler: requirePermission('production.create') }, async (req, reply) => {
    const schema = z.object({
      customerId: z.number().int().positive().nullable().optional(),
      salesOrderId: z.number().int().positive().nullable().optional(),
      bookEditionId: z.number().int().positive().nullable().optional(),
      itemId: z.number().int().positive(),
      bomId: z.number().int().positive().nullable().optional(),
      calculationId: z.number().int().positive().nullable().optional(),
      qtyOrdered: z.union([z.number(), z.string()]),
      pageCount: z.number().int().min(0).default(0),
      trimSize: z.string().optional(),
      paperItemId: z.number().int().positive().nullable().optional(),
      paperGsm: z.union([z.number(), z.string()]).default(0),
      colorsFront: z.number().int().min(0).default(1),
      colorsBack: z.number().int().min(0).default(1),
      printSides: z.union([z.literal(1), z.literal(2)]).default(2),
      coverSpec: z.string().optional(),
      bindingMethod: z.string().optional(),
      startDate: z.string().optional(),
      targetDeliveryDate: z.string(),
      primaryMachineId: z.number().int().positive().nullable().optional(),
      supervisorId: z.number().int().positive().nullable().optional(),
      estimatedCost: z.union([z.number(), z.string()]).default(0),
      customStages: z.array(z.object({ code: z.string(), name: z.string() })).optional(),
      notes: z.string().optional(),
    });
    const body = schema.parse(req.body);

    const out = withTransaction(req.db, () => {
      const sDate = body.startDate ?? todayInTimezone();
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'PRODUCTION_ORDER', sDate);
      const now = new Date().toISOString();

      // Create dedicated cost center for this production order
      const ccRes = execute(
        req.db,
        `INSERT INTO cost_centers (code, name, center_type, branch_id, is_active, created_at)
         VALUES (?, ?, 'PRODUCTION_ORDER', ?, 1, ?)`,
        `CC-${docNo}`,
        `أمر تشغيل: ${docNo}`,
        req.authUser!.branchId,
        now
      );

      let bookEditionId = body.bookEditionId ?? null;
      if (!bookEditionId) {
        const ed = queryOne<{ id: number }>(req.db, `SELECT id FROM book_editions WHERE item_id = ?`, body.itemId);
        bookEditionId = ed?.id ?? null;
      }

      const res = execute(
        req.db,
        `INSERT INTO production_orders (
          doc_no, branch_id, customer_id, sales_order_id, book_edition_id, item_id, bom_id, calculation_id,
          qty_ordered_scaled, page_count, trim_size, paper_item_id, paper_gsm_scaled,
          colors_front, colors_back, print_sides, cover_spec, binding_method,
          start_date, target_delivery_date, primary_machine_id, supervisor_id, cost_center_id,
          estimated_cost_minor, status, notes, created_by, approved_by, approved_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'APPROVED', ?, ?, ?, ?, ?)`,
        docNo, req.authUser!.branchId, body.customerId ?? null, body.salesOrderId ?? null, bookEditionId,
        body.itemId, body.bomId ?? null, body.calculationId ?? null, toScaledQty(body.qtyOrdered),
        body.pageCount, body.trimSize ?? null, body.paperItemId ?? null, toScaledQty(body.paperGsm),
        body.colorsFront, body.colorsBack, body.printSides, body.coverSpec ?? null, body.bindingMethod ?? null,
        sDate, body.targetDeliveryDate, body.primaryMachineId ?? null,
        body.supervisorId ?? req.authUser!.id, ccRes.lastInsertRowid, toMinor(body.estimatedCost),
        body.notes ?? null, req.authUser!.id, req.authUser!.id, now, now
      );

      const stages = body.customStages && body.customStages.length > 0
        ? body.customStages.map((s, idx) => ({ seq: idx + 1, code: s.code, name: s.name }))
        : [...PRODUCTION_DEFAULT_STAGES];

      for (const st of stages) {
        execute(
          req.db,
          `INSERT INTO production_order_stages (
            production_order_id, stage_seq, stage_code, stage_name, machine_id, supervisor_id, status
          ) VALUES (?, ?, ?, ?, ?, ?, 'PENDING')`,
          res.lastInsertRowid, st.seq, st.code, st.name, body.primaryMachineId ?? null, body.supervisorId ?? req.authUser!.id
        );
      }

      return { id: res.lastInsertRowid, docNo, costCenterId: ccRes.lastInsertRowid };
    });

    return reply.code(201).send(out);
  });

  // Issue Raw Materials -> WIP Warehouse
  app.post('/api/production-orders/:id/issue-materials', { preHandler: requirePermission('production.post') }, async (req, reply) => {
    const poId = Number((req.params as { id: string }).id);
    const schema = z.object({
      fromWarehouseId: z.number().int().positive().optional(),
      wipWarehouseId: z.number().int().positive().optional(),
      issueDate: z.string().optional(),
      lines: z.array(z.object({
        itemId: z.number().int().positive(),
        uomId: z.number().int().positive(),
        qty: z.union([z.number(), z.string()]),
      })).min(1),
    });
    const body = schema.parse(req.body);

    const po = queryOne<{ id: number; doc_no: string; branch_id: number; cost_center_id: number }>(
      req.db,
      `SELECT id, doc_no, branch_id, cost_center_id FROM production_orders WHERE id = ?`,
      poId
    );
    if (!po) return reply.code(404).send({ error: 'أمر التشغيل غير موجود' });

    const out = withTransaction(req.db, () => {
      const iDate = body.issueDate ?? todayInTimezone();
      const rawWh = body.fromWarehouseId
        ? queryOne<{ id: number; inventory_account_id: number }>(req.db, `SELECT id, inventory_account_id FROM warehouses WHERE id = ?`, body.fromWarehouseId)!
        : queryOne<{ id: number; inventory_account_id: number }>(req.db, `SELECT id, inventory_account_id FROM warehouses WHERE warehouse_type = 'RAW_MATERIALS' LIMIT 1`)!;
      const wipWh = body.wipWarehouseId
        ? queryOne<{ id: number; inventory_account_id: number }>(req.db, `SELECT id, inventory_account_id FROM warehouses WHERE id = ?`, body.wipWarehouseId)!
        : queryOne<{ id: number; inventory_account_id: number }>(req.db, `SELECT id, inventory_account_id FROM warehouses WHERE warehouse_type = 'WIP' LIMIT 1`)!;

      const mov = postStockMovement(req.db, {
        branchId: po.branch_id,
        docType: 'PRODUCTION_OUT',
        docDate: iDate,
        fromWarehouseId: rawWh.id,
        toWarehouseId: wipWh.id,
        refDocType: 'PRODUCTION_ORDER',
        refDocId: po.id,
        notes: `صرف خامات لأمر تشغيل ${po.doc_no}`,
        userId: req.authUser!.id,
        lines: body.lines.map((l) => ({
          itemId: l.itemId,
          uomId: l.uomId,
          qtyUomScaled: toScaledQty(l.qty),
        })),
      });

      const { docNo: pmiNo } = allocateDocNo(req.db, po.branch_id, 'MATERIAL_ISSUE', iDate);
      const je = createJournalEntry(req.db, {
        branchId: po.branch_id,
        entryDate: iDate,
        entryType: 'AUTO',
        sourceDocType: 'PRODUCTION_MATERIAL_ISSUE',
        sourceDocId: po.id,
        description: `صرف خامات لأمر تشغيل ${po.doc_no} (${pmiNo})`,
        createdBy: req.authUser!.id,
        lines: [
          {
            accountId: wipWh.inventory_account_id,
            costCenterId: po.cost_center_id,
            debitMinor: mov.totalValueMinor,
            description: `تحميل خامات تحت التشغيل ${po.doc_no}`,
          },
          {
            accountId: rawWh.inventory_account_id,
            creditMinor: mov.totalValueMinor,
            description: `صرف من مخزن الخامات ${po.doc_no}`,
          },
        ],
      });

      const pmiRes = execute(
        req.db,
        `INSERT INTO production_material_issues (
          doc_no, production_order_id, from_warehouse_id, wip_warehouse_id, issue_date,
          total_cost_minor, stock_transaction_id, journal_entry_id, status, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?)`,
        pmiNo, po.id, rawWh.id, wipWh.id, iDate, mov.totalValueMinor, mov.stockTransactionId, je.id, req.authUser!.id, new Date().toISOString()
      );

      body.lines.forEach((l, idx) => {
        const c = mov.lineCosts[idx];
        execute(
          req.db,
          `INSERT INTO production_material_issue_lines (issue_id, item_id, uom_id, qty_scaled, unit_cost_minor, total_cost_minor)
           VALUES (?, ?, ?, ?, ?, ?)`,
          pmiRes.lastInsertRowid, l.itemId, l.uomId, toScaledQty(l.qty), c?.unitCostMinor ?? 0, c?.totalCostMinor ?? 0
        );
      });

      execute(
        req.db,
        `UPDATE production_orders
         SET actual_material_cost_minor = actual_material_cost_minor + ?,
             actual_total_cost_minor = actual_total_cost_minor + ?,
             wip_balance_minor = wip_balance_minor + ?,
             status = CASE WHEN status IN ('DRAFT', 'APPROVED') THEN 'IN_PROGRESS' ELSE status END
         WHERE id = ?`,
        mov.totalValueMinor,
        mov.totalValueMinor,
        mov.totalValueMinor,
        po.id
      );

      return { id: pmiRes.lastInsertRowid, docNo: pmiNo, totalCostMinor: mov.totalValueMinor, journalEntryId: je.id };
    });

    return reply.code(201).send(out);
  });

  // Record Stage Progress & Conversion Costs (Labor, Electricity, Machine, Overhead)
  app.post('/api/production-orders/:id/stages/:stageSeq/record', { preHandler: requirePermission('production.post') }, async (req, reply) => {
    const { id, stageSeq } = req.params as { id: string; stageSeq: string };
    const poId = Number(id);
    const seq = Number(stageSeq);
    const schema = z.object({
      machineId: z.number().int().positive().nullable().optional(),
      qtyInput: z.union([z.number(), z.string()]),
      qtyOutput: z.union([z.number(), z.string()]),
      qtyRejected: z.union([z.number(), z.string()]).default(0),
      qtyScrap: z.union([z.number(), z.string()]).default(0),
      startedAt: z.string().optional(),
      endedAt: z.string().optional(),
      runningHours: z.union([z.number(), z.string()]).default(0),
      laborCost: z.union([z.number(), z.string()]).default(0),
      electricityCost: z.union([z.number(), z.string()]).default(0),
      machineCost: z.union([z.number(), z.string()]).default(0),
      overheadCost: z.union([z.number(), z.string()]).default(0),
      markCompleted: z.boolean().default(true),
      notes: z.string().optional(),
    });
    const body = schema.parse(req.body);

    const po = queryOne<{ id: number; doc_no: string; branch_id: number; cost_center_id: number }>(
      req.db,
      `SELECT id, doc_no, branch_id, cost_center_id FROM production_orders WHERE id = ?`,
      poId
    );
    if (!po) return reply.code(404).send({ error: 'أمر التشغيل غير موجود' });

    const stage = queryOne<{ id: number; stage_name: string }>(
      req.db,
      `SELECT id, stage_name FROM production_order_stages WHERE production_order_id = ? AND stage_seq = ?`,
      poId,
      seq
    );
    if (!stage) return reply.code(404).send({ error: 'مرحلة التشغيل غير موجودة' });

    const out = withTransaction(req.db, () => {
      const laborMinor = toMinor(body.laborCost);
      const elecMinor = toMinor(body.electricityCost);
      const machMinor = toMinor(body.machineCost);
      const overMinor = toMinor(body.overheadCost);
      const totalStageCost = laborMinor + elecMinor + machMinor + overMinor;
      const now = new Date().toISOString();

      let jeId: number | null = null;
      if (totalStageCost > 0) {
        const wipAcc = getSystemAccountId(req.db, 'INV_WIP');
        const lines: Array<{ accountId: number; costCenterId?: number; debitMinor?: number; creditMinor?: number; description?: string }> = [
          {
            accountId: wipAcc,
            costCenterId: po.cost_center_id,
            debitMinor: totalStageCost,
            description: `تكلفة تحويل مرحلة ${stage.stage_name} لأمر ${po.doc_no}`,
          },
        ];
        if (laborMinor > 0) lines.push({ accountId: getSystemAccountId(req.db, 'PROD_DIRECT_LABOR'), creditMinor: laborMinor });
        if (elecMinor > 0) lines.push({ accountId: getSystemAccountId(req.db, 'PROD_ELECTRICITY'), creditMinor: elecMinor });
        if (machMinor + overMinor > 0) lines.push({ accountId: getSystemAccountId(req.db, 'PROD_OVERHEAD'), creditMinor: machMinor + overMinor });

        const je = createJournalEntry(req.db, {
          branchId: po.branch_id,
          entryDate: todayInTimezone(),
          entryType: 'AUTO',
          sourceDocType: 'PRODUCTION_STAGE',
          sourceDocId: stage.id,
          description: `تحميل تكاليف مرحلة ${stage.stage_name} لأمر ${po.doc_no}`,
          createdBy: req.authUser!.id,
          lines,
        });
        jeId = je.id;
      }

      execute(
        req.db,
        `UPDATE production_order_stages
         SET machine_id = COALESCE(?, machine_id),
             qty_input_scaled = qty_input_scaled + ?,
             qty_output_scaled = qty_output_scaled + ?,
             qty_rejected_scaled = qty_rejected_scaled + ?,
             qty_scrap_scaled = qty_scrap_scaled + ?,
             started_at = COALESCE(started_at, ?),
             ended_at = ?,
             labor_cost_minor = labor_cost_minor + ?,
             electricity_cost_minor = electricity_cost_minor + ?,
             machine_cost_minor = machine_cost_minor + ?,
             overhead_cost_minor = overhead_cost_minor + ?,
             stage_cost_minor = stage_cost_minor + ?,
             status = ?,
             journal_entry_id = COALESCE(?, journal_entry_id),
             notes = COALESCE(?, notes)
         WHERE id = ?`,
        body.machineId ?? null,
        toScaledQty(body.qtyInput),
        toScaledQty(body.qtyOutput),
        toScaledQty(body.qtyRejected),
        toScaledQty(body.qtyScrap),
        body.startedAt ?? now,
        body.endedAt ?? now,
        laborMinor,
        elecMinor,
        machMinor,
        overMinor,
        totalStageCost,
        body.markCompleted ? 'COMPLETED' : 'IN_PROGRESS',
        jeId,
        body.notes ?? null,
        stage.id
      );

      if (body.machineId && Number(body.runningHours) > 0) {
        execute(
          req.db,
          `UPDATE machines SET running_hours_scaled = running_hours_scaled + ? WHERE id = ?`,
          toScaledQty(body.runningHours),
          body.machineId
        );
      }

      execute(
        req.db,
        `UPDATE production_orders
         SET actual_conversion_cost_minor = actual_conversion_cost_minor + ?,
             actual_total_cost_minor = actual_total_cost_minor + ?,
             wip_balance_minor = wip_balance_minor + ?,
             qty_scrap_scaled = qty_scrap_scaled + ?,
             status = CASE WHEN status IN ('DRAFT', 'APPROVED') THEN 'IN_PROGRESS' ELSE status END
         WHERE id = ?`,
        totalStageCost,
        totalStageCost,
        totalStageCost,
        toScaledQty(body.qtyScrap),
        poId
      );

      return { ok: true, stageCostMinor: totalStageCost, journalEntryId: jeId };
    });

    return reply.send(out);
  });

  // Documented Rework Return to Previous Stage
  app.post('/api/production-orders/:id/rework', { preHandler: requirePermission('production.approve') }, async (req, reply) => {
    const poId = Number((req.params as { id: string }).id);
    const schema = z.object({
      fromStageSeq: z.number().int().positive(),
      toStageSeq: z.number().int().positive(),
      qtyReturned: z.union([z.number(), z.string()]),
      reason: z.string().min(2),
    });
    const body = schema.parse(req.body);
    if (body.toStageSeq >= body.fromStageSeq) {
      return reply.code(400).send({ error: 'يجب أن تكون المرحلة المرجع إليها سابقة للمرحلة الحالية' });
    }

    const out = withTransaction(req.db, () => {
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'REWORK_AUTH');
      const now = new Date().toISOString();
      const res = execute(
        req.db,
        `INSERT INTO rework_authorizations (
          doc_no, production_order_id, from_stage_seq, to_stage_seq, qty_returned_scaled,
          reason, authorized_by, authorized_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        docNo, poId, body.fromStageSeq, body.toStageSeq, toScaledQty(body.qtyReturned),
        body.reason, req.authUser!.id, now
      );
      execute(
        req.db,
        `UPDATE production_order_stages SET status = 'REWORK_RETURNED'
         WHERE production_order_id = ? AND stage_seq BETWEEN ? AND ?`,
        poId, body.toStageSeq, body.fromStageSeq
      );
      writeAuditLog(req.db, {
        userId: req.authUser!.id,
        action: 'PRODUCTION_REWORK_RETURN',
        entityType: 'PRODUCTION_ORDER',
        entityId: poId,
        docNo,
        reason: body.reason,
        severity: 'WARNING',
      });
      return { id: res.lastInsertRowid, docNo };
    });

    return reply.code(201).send(out);
  });

  // Complete / Partial Batch Transfer: WIP -> Finished Goods + Scrap Warehouse
  app.post('/api/production-orders/:id/complete', { preHandler: requirePermission('production.post') }, async (req, reply) => {
    const poId = Number((req.params as { id: string }).id);
    const schema = z.object({
      outputDate: z.string().optional(),
      goodQty: z.union([z.number(), z.string()]),
      scrapQty: z.union([z.number(), z.string()]).default(0),
      scrapRecoverableValue: z.union([z.number(), z.string()]).default(0),
      scrapItemId: z.number().int().positive().nullable().optional(),
      toFinishedWarehouseId: z.number().int().positive().optional(),
      toScrapWarehouseId: z.number().int().positive().optional(),
      isFinalBatch: z.boolean().default(true),
    });
    const body = schema.parse(req.body);

    const po = queryOne<{
      id: number;
      doc_no: string;
      branch_id: number;
      item_id: number;
      book_edition_id: number | null;
      qty_ordered_scaled: number;
      qty_completed_scaled: number;
      wip_balance_minor: number;
      cost_center_id: number;
    }>(req.db, `SELECT * FROM production_orders WHERE id = ?`, poId);
    if (!po) return reply.code(404).send({ error: 'أمر التشغيل غير موجود' });

    const out = withTransaction(req.db, () => {
      const oDate = body.outputDate ?? todayInTimezone();
      const goodScaled = toScaledQty(body.goodQty);
      const scrapScaled = toScaledQty(body.scrapQty);
      if (goodScaled <= 0 && scrapScaled <= 0) {
        throw new Error('يجب إدخال كمية منتج تام أو هالك أكبر من صفر');
      }

      const finWh = body.toFinishedWarehouseId
        ? queryOne<{ id: number; inventory_account_id: number }>(req.db, `SELECT id, inventory_account_id FROM warehouses WHERE id = ?`, body.toFinishedWarehouseId)!
        : queryOne<{ id: number; inventory_account_id: number }>(req.db, `SELECT id, inventory_account_id FROM warehouses WHERE warehouse_type = 'FINISHED_GOODS' LIMIT 1`)!;
      const scrWh = body.toScrapWarehouseId
        ? queryOne<{ id: number; inventory_account_id: number }>(req.db, `SELECT id, inventory_account_id FROM warehouses WHERE id = ?`, body.toScrapWarehouseId)!
        : queryOne<{ id: number; inventory_account_id: number }>(req.db, `SELECT id, inventory_account_id FROM warehouses WHERE warehouse_type = 'SCRAP' LIMIT 1`)!;
      const wipWh = queryOne<{ id: number; inventory_account_id: number }>(
        req.db,
        `SELECT id, inventory_account_id FROM warehouses WHERE warehouse_type = 'WIP' LIMIT 1`
      )!;

      const item = queryOne<{ base_uom_id: number }>(req.db, `SELECT base_uom_id FROM items WHERE id = ?`, po.item_id)!;

      // Allocate WIP balance to this batch
      const remainingOrdered = Math.max(goodScaled, po.qty_ordered_scaled - po.qty_completed_scaled);
      const wipToClear = body.isFinalBatch
        ? po.wip_balance_minor
        : d(po.wip_balance_minor)
            .mul(d(goodScaled))
            .div(d(remainingOrdered))
            .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
            .toNumber();

      const scrapRecovMinor = Math.min(wipToClear, toMinor(body.scrapRecoverableValue));
      const finishedCostMinor = Math.max(0, wipToClear - scrapRecovMinor);
      const unitFinishedCost =
        goodScaled > 0
          ? d(finishedCostMinor).div(d(goodScaled).div(QTY_SCALE)).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber()
          : 0;

      // Move physical finished goods into WH-FIN
      let stockTxId: number | null = null;
      if (goodScaled > 0) {
        const mov = postStockMovement(req.db, {
          branchId: po.branch_id,
          docType: 'PRODUCTION_IN',
          docDate: oDate,
          toWarehouseId: finWh.id,
          refDocType: 'PRODUCTION_ORDER',
          refDocId: po.id,
          notes: `استلام منتج تام من أمر التشغيل ${po.doc_no}`,
          userId: req.authUser!.id,
          lines: [
            {
              itemId: po.item_id,
              bookEditionId: po.book_edition_id,
              uomId: item.base_uom_id,
              qtyUomScaled: goodScaled,
              unitCostMinor: unitFinishedCost,
            },
          ],
        });
        stockTxId = mov.stockTransactionId;
      }

      // Record scrap in WH-SCR if scrapQty > 0
      if (scrapScaled > 0) {
        const scrapItemId = body.scrapItemId ?? po.item_id;
        const scrapItem = queryOne<{ base_uom_id: number }>(req.db, `SELECT base_uom_id FROM items WHERE id = ?`, scrapItemId)!;
        const unitScrapVal = d(scrapRecovMinor)
          .div(d(scrapScaled).div(QTY_SCALE))
          .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
          .toNumber();
        postStockMovement(req.db, {
          branchId: po.branch_id,
          docType: 'SCRAP',
          docDate: oDate,
          toWarehouseId: scrWh.id,
          refDocType: 'PRODUCTION_ORDER',
          refDocId: po.id,
          notes: `هالك إنتاج من أمر التشغيل ${po.doc_no}`,
          userId: req.authUser!.id,
          lines: [
            {
              itemId: scrapItemId,
              uomId: scrapItem.base_uom_id,
              qtyUomScaled: scrapScaled,
              unitCostMinor: unitScrapVal,
            },
          ],
        });
      }

      const { docNo: outNo } = allocateDocNo(req.db, po.branch_id, 'PRODUCTION_OUTPUT', oDate);
      let jeId: number | null = null;
      if (wipToClear > 0) {
        const jeLines: Array<{ accountId: number; costCenterId?: number; debitMinor?: number; creditMinor?: number; description?: string }> = [];
        if (finishedCostMinor > 0) {
          jeLines.push({
            accountId: finWh.inventory_account_id,
            debitMinor: finishedCostMinor,
            description: `توريد منتج تام ${po.doc_no}`,
          });
        }
        if (scrapRecovMinor > 0) {
          jeLines.push({
            accountId: scrWh.inventory_account_id,
            debitMinor: scrapRecovMinor,
            description: `إثبات قيمة هالك مسترد ${po.doc_no}`,
          });
        }
        jeLines.push({
          accountId: wipWh.inventory_account_id,
          costCenterId: po.cost_center_id,
          creditMinor: wipToClear,
          description: `إقفال تحت التشغيل ${po.doc_no}`,
        });

        const je = createJournalEntry(req.db, {
          branchId: po.branch_id,
          entryDate: oDate,
          entryType: 'AUTO',
          sourceDocType: 'PRODUCTION_OUTPUT',
          sourceDocId: po.id,
          description: `إتمام وإقفال تكلفة أمر التشغيل ${po.doc_no} (${outNo})`,
          createdBy: req.authUser!.id,
          lines: jeLines,
        });
        jeId = je.id;
      }

      const now = new Date().toISOString();
      const outRes = execute(
        req.db,
        `INSERT INTO production_outputs (
          doc_no, production_order_id, output_date, good_qty_scaled, scrap_qty_scaled,
          to_finished_warehouse_id, to_scrap_warehouse_id, finished_cost_minor,
          scrap_recoverable_value_minor, stock_transaction_id, journal_entry_id, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        outNo, po.id, oDate, goodScaled, scrapScaled, finWh.id, scrWh.id,
        finishedCostMinor, scrapRecovMinor, stockTxId, jeId, req.authUser!.id, now
      );

      const newStatus = body.isFinalBatch ? 'COMPLETED' : 'PARTIAL_COMPLETE';
      execute(
        req.db,
        `UPDATE production_orders
         SET qty_completed_scaled = qty_completed_scaled + ?,
             qty_scrap_scaled = qty_scrap_scaled + ?,
             wip_balance_minor = MAX(0, wip_balance_minor - ?),
             status = ?,
             completed_at = CASE WHEN ? = 'COMPLETED' THEN ? ELSE completed_at END
         WHERE id = ?`,
        goodScaled, scrapScaled, wipToClear, newStatus, newStatus, now, po.id
      );

      // Update book edition standard/latest unit cost if linked
      if (po.book_edition_id && unitFinishedCost > 0) {
        execute(
          req.db,
          `UPDATE book_editions SET standard_cost_minor = ? WHERE id = ?`,
          unitFinishedCost,
          po.book_edition_id
        );
      }

      return {
        id: outRes.lastInsertRowid,
        docNo: outNo,
        finishedCostMinor,
        unitFinishedCostMinor: unitFinishedCost,
        scrapRecoverableValueMinor: scrapRecovMinor,
        journalEntryId: jeId,
      };
    });

    return reply.code(201).send(out);
  });

  // ---------------- SAMPLES CYCLE ----------------
  app.get('/api/samples', { preHandler: requireAuth }, async (req) => {
    const rows = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT sr.*, c.name AS customer_name, i.name AS item_name, i.code AS item_code
       FROM sample_requests sr
       JOIN customers c ON c.id = sr.customer_id
       JOIN items i ON i.id = sr.item_id
       ORDER BY sr.id DESC`
    );
    return rows.map((r) => stripSensitiveCostFields(req.authUser!, r));
  });

  app.post('/api/samples', { preHandler: requirePermission('samples.create') }, async (req, reply) => {
    const schema = z.object({
      customerId: z.number().int().positive(),
      itemId: z.number().int().positive(),
      bookEditionId: z.number().int().positive().nullable().optional(),
      productionOrderId: z.number().int().positive().nullable().optional(),
      qty: z.union([z.number(), z.string()]).default(1),
      isPaid: z.boolean().default(false),
      fee: z.union([z.number(), z.string()]).default(0),
      materialCost: z.union([z.number(), z.string()]).default(0),
      materialsUsed: z.array(z.object({ name: z.string(), qty: z.number(), cost: z.number() })).default([]),
      deliverImmediately: z.boolean().default(true),
    });
    const body = schema.parse(req.body);

    const out = withTransaction(req.db, () => {
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'SAMPLE_REQUEST');
      const now = new Date().toISOString();
      const today = now.slice(0, 10);
      const qtyScaled = toScaledQty(body.qty);
      const matCostMinor = toMinor(body.materialCost);
      const feeMinor = body.isPaid ? toMinor(body.fee) : 0;

      const smpWh = queryOne<{ id: number; inventory_account_id: number }>(
        req.db,
        `SELECT id, inventory_account_id FROM warehouses WHERE warehouse_type = 'SAMPLES' LIMIT 1`
      )!;
      const item = queryOne<{ base_uom_id: number }>(req.db, `SELECT base_uom_id FROM items WHERE id = ?`, body.itemId)!;

      // Put sample into WH-SMP first (if materialCost > 0) then deliver or hold
      const unitCostMinor = d(matCostMinor).div(d(qtyScaled).div(QTY_SCALE)).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
      let stkTxId: number | null = null;
      let jeId: number | null = null;

      if (matCostMinor > 0) {
        // Record sample production receipt in WH-SMP
        const inMov = postStockMovement(req.db, {
          branchId: req.authUser!.branchId,
          docType: 'RECEIPT',
          docDate: today,
          toWarehouseId: smpWh.id,
          refDocType: 'SAMPLE_REQUEST',
          notes: `تجهيز عينة ${docNo}`,
          userId: req.authUser!.id,
          lines: [{ itemId: body.itemId, uomId: item.base_uom_id, qtyUomScaled: qtyScaled, unitCostMinor }],
        });
        stkTxId = inMov.stockTransactionId;

        if (body.deliverImmediately) {
          postStockMovement(req.db, {
            branchId: req.authUser!.branchId,
            docType: 'ISSUE',
            docDate: today,
            fromWarehouseId: smpWh.id,
            refDocType: 'SAMPLE_DELIVERY',
            notes: `تسليم عينة للعميل ${docNo}`,
            userId: req.authUser!.id,
            lines: [{ itemId: body.itemId, uomId: item.base_uom_id, qtyUomScaled: qtyScaled }],
          });
        }

        const sampleCostAcc = getSystemAccountId(req.db, 'SAMPLE_COST');
        const prodOverheadAcc = getSystemAccountId(req.db, 'PROD_OVERHEAD');
        const jeLines: Array<{ accountId: number; partyType?: 'CUSTOMER'; partyId?: number; debitMinor?: number; creditMinor?: number; description?: string }> = [
          {
            accountId: body.deliverImmediately ? sampleCostAcc : smpWh.inventory_account_id,
            debitMinor: matCostMinor,
            description: `تكلفة عينة ${docNo}`,
          },
          {
            accountId: prodOverheadAcc,
            creditMinor: matCostMinor,
            description: `استيعاب تكلفة تجهيز عينة ${docNo}`,
          },
        ];
        if (body.isPaid && feeMinor > 0) {
          jeLines.push({
            accountId: getSystemAccountId(req.db, 'AR_CONTROL'),
            partyType: 'CUSTOMER',
            partyId: body.customerId,
            debitMinor: feeMinor,
            description: `رسوم عينة مدفوعة ${docNo}`,
          });
          jeLines.push({
            accountId: getSystemAccountId(req.db, 'PAID_SAMPLES_REV'),
            creditMinor: feeMinor,
            description: `إيراد عينة مدفوعة ${docNo}`,
          });
        }
        const je = createJournalEntry(req.db, {
          branchId: req.authUser!.branchId,
          entryDate: today,
          entryType: 'AUTO',
          sourceDocType: 'SAMPLE_REQUEST',
          description: `عينة رقم ${docNo} (${body.isPaid ? 'مدفوعة' : 'مجانية'})`,
          createdBy: req.authUser!.id,
          lines: jeLines,
        });
        jeId = je.id;
      }

      const res = execute(
        req.db,
        `INSERT INTO sample_requests (
          doc_no, branch_id, customer_id, item_id, book_edition_id, production_order_id,
          qty_scaled, is_paid, fee_minor, material_cost_minor, total_cost_minor,
          materials_used_json, stock_transaction_id, journal_entry_id, status, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        docNo, req.authUser!.branchId, body.customerId, body.itemId, body.bookEditionId ?? null,
        body.productionOrderId ?? null, qtyScaled, body.isPaid ? 1 : 0, feeMinor, matCostMinor,
        matCostMinor, JSON.stringify(body.materialsUsed), stkTxId, jeId,
        body.deliverImmediately ? 'DELIVERED' : 'DRAFT', req.authUser!.id, now
      );

      return { id: res.lastInsertRowid, docNo, totalCostMinor: matCostMinor, journalEntryId: jeId };
    });

    return reply.code(201).send(out);
  });

  app.post('/api/samples/:id/approve-client', { preHandler: requirePermission('samples.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const schema = z.object({
      approvalStatus: z.enum(['APPROVED', 'REVISION_REQUESTED', 'REJECTED']),
      revisionNotes: z.string().optional(),
    });
    const body = schema.parse(req.body);
    execute(
      req.db,
      `UPDATE sample_requests SET customer_approval_status = ?, revision_notes = ? WHERE id = ?`,
      body.approvalStatus,
      body.revisionNotes ?? null,
      id
    );
    return { ok: true };
  });

  app.post('/api/samples/:id/convert-to-finished', { preHandler: requirePermission('samples.approve') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const smp = queryOne<{
      id: number;
      doc_no: string;
      branch_id: number;
      item_id: number;
      qty_scaled: number;
      total_cost_minor: number;
      converted_to_finished: number;
    }>(req.db, `SELECT * FROM sample_requests WHERE id = ?`, id);
    if (!smp) return reply.code(404).send({ error: 'طلب العينة غير موجود' });
    if (smp.converted_to_finished === 1) return reply.code(400).send({ error: 'تم تحويل العينة مسبقًا' });

    withTransaction(req.db, () => {
      const smpWh = queryOne<{ id: number; inventory_account_id: number }>(req.db, `SELECT id, inventory_account_id FROM warehouses WHERE warehouse_type = 'SAMPLES' LIMIT 1`)!;
      const finWh = queryOne<{ id: number; inventory_account_id: number }>(req.db, `SELECT id, inventory_account_id FROM warehouses WHERE warehouse_type = 'FINISHED_GOODS' LIMIT 1`)!;
      const item = queryOne<{ base_uom_id: number }>(req.db, `SELECT base_uom_id FROM items WHERE id = ?`, smp.item_id)!;
      const today = todayInTimezone();

      const mov = postStockMovement(req.db, {
        branchId: smp.branch_id,
        docType: 'TRANSFER',
        docDate: today,
        fromWarehouseId: smpWh.id,
        toWarehouseId: finWh.id,
        refDocType: 'SAMPLE_CONVERT',
        refDocId: smp.id,
        notes: `تحويل العينة ${smp.doc_no} إلى منتج تام`,
        userId: req.authUser!.id,
        allowNegativeOverride: true,
        lines: [{ itemId: smp.item_id, uomId: item.base_uom_id, qtyUomScaled: smp.qty_scaled, unitCostMinor: smp.total_cost_minor }],
      });
      if (mov.totalValueMinor > 0) {
        createJournalEntry(req.db, {
          branchId: smp.branch_id,
          entryDate: today,
          entryType: 'AUTO',
          sourceDocType: 'SAMPLE_CONVERT',
          sourceDocId: smp.id,
          description: `تحويل عينة ${smp.doc_no} إلى مخزن المنتج التام`,
          createdBy: req.authUser!.id,
          lines: [
            { accountId: finWh.inventory_account_id, debitMinor: mov.totalValueMinor },
            { accountId: smpWh.inventory_account_id, creditMinor: mov.totalValueMinor },
          ],
        });
      }
      execute(req.db, `UPDATE sample_requests SET converted_to_finished = 1, status = 'CONVERTED_TO_FINISHED' WHERE id = ?`, id);
    });
    return { ok: true };
  });

  // ---------------- QUALITY INSPECTIONS ----------------
  app.get('/api/quality-inspections', { preHandler: requireAuth }, async (req) => {
    return queryAll(
      req.db,
      `SELECT qi.*, po.doc_no AS production_order_no, u.full_name AS inspector_name
       FROM quality_inspections qi
       LEFT JOIN production_orders po ON po.id = qi.production_order_id
       JOIN users u ON u.id = qi.inspector_id
       ORDER BY qi.id DESC`
    );
  });

  app.post('/api/quality-inspections', { preHandler: requirePermission('quality.create') }, async (req, reply) => {
    const schema = z.object({
      inspectionType: z.enum(['SAMPLE', 'PRINTING', 'BINDING', 'DIMENSIONS', 'FINAL']),
      productionOrderId: z.number().int().positive().nullable().optional(),
      stageId: z.number().int().positive().nullable().optional(),
      sampleRequestId: z.number().int().positive().nullable().optional(),
      qtyInspected: z.union([z.number(), z.string()]),
      qtyPassed: z.union([z.number(), z.string()]),
      qtyRejected: z.union([z.number(), z.string()]).default(0),
      defects: z.array(z.string()).default([]),
      reworkReason: z.string().optional(),
      result: z.enum(['PASS', 'CONDITIONAL', 'FAIL']),
    });
    const body = schema.parse(req.body);
    const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'QUALITY_INSPECTION');
    const res = execute(
      req.db,
      `INSERT INTO quality_inspections (
        doc_no, inspection_type, production_order_id, stage_id, sample_request_id,
        qty_inspected_scaled, qty_passed_scaled, qty_rejected_scaled, defect_details_json,
        rework_reason, inspector_id, result, inspected_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      docNo, body.inspectionType, body.productionOrderId ?? null, body.stageId ?? null,
      body.sampleRequestId ?? null, toScaledQty(body.qtyInspected), toScaledQty(body.qtyPassed),
      toScaledQty(body.qtyRejected), JSON.stringify(body.defects), body.reworkReason ?? null,
      req.authUser!.id, body.result, new Date().toISOString()
    );
    return reply.code(201).send({ id: res.lastInsertRowid, docNo });
  });

  // ---------------- MACHINE MAINTENANCE ----------------
  app.get('/api/maintenance-logs', { preHandler: requireAuth }, async (req) => {
    return queryAll(
      req.db,
      `SELECT ml.*, m.code AS machine_code, m.name AS machine_name
       FROM maintenance_logs ml
       JOIN machines m ON m.id = ml.machine_id
       ORDER BY ml.id DESC`
    );
  });

  app.post('/api/maintenance-logs', { preHandler: requirePermission('maintenance.create') }, async (req, reply) => {
    const schema = z.object({
      machineId: z.number().int().positive(),
      maintType: z.enum(['PREVENTIVE', 'BREAKDOWN']),
      downtimeMinutes: z.number().int().min(0).default(0),
      laborCost: z.union([z.number(), z.string()]).default(0),
      technicianName: z.string().optional(),
      notes: z.string().optional(),
      nextPmDueDate: z.string().optional(),
      spareParts: z.array(z.object({
        itemId: z.number().int().positive(),
        uomId: z.number().int().positive(),
        qty: z.union([z.number(), z.string()]),
        warehouseId: z.number().int().positive(),
      })).default([]),
    });
    const body = schema.parse(req.body);
    const machine = queryOne<{ id: number; branch_id: number; cost_center_id: number; name: string }>(
      req.db,
      `SELECT id, branch_id, cost_center_id, name FROM machines WHERE id = ?`,
      body.machineId
    );
    if (!machine) return reply.code(404).send({ error: 'الماكينة غير موجودة' });

    const out = withTransaction(req.db, () => {
      const today = todayInTimezone();
      const { docNo } = allocateDocNo(req.db, machine.branch_id, 'MAINTENANCE_LOG', today);
      const now = new Date().toISOString();
      let partsCostMinor = 0;
      let stkTxId: number | null = null;
      const maintExpenseAcc = getSystemAccountId(req.db, 'PROD_MAINTENANCE');
      const jeLines: Array<{ accountId: number; costCenterId?: number; debitMinor?: number; creditMinor?: number; description?: string }> = [];

      if (body.spareParts.length > 0) {
        const whId = body.spareParts[0].warehouseId;
        const mov = postStockMovement(req.db, {
          branchId: machine.branch_id,
          docType: 'ISSUE',
          docDate: today,
          fromWarehouseId: whId,
          refDocType: 'MAINTENANCE_LOG',
          notes: `صرف قطع غيار صيانة ${machine.name} (${docNo})`,
          userId: req.authUser!.id,
          lines: body.spareParts.map((sp) => ({
            itemId: sp.itemId,
            uomId: sp.uomId,
            qtyUomScaled: toScaledQty(sp.qty),
          })),
        });
        partsCostMinor = mov.totalValueMinor;
        stkTxId = mov.stockTransactionId;
        const whAcc = queryOne<{ inventory_account_id: number }>(req.db, `SELECT inventory_account_id FROM warehouses WHERE id = ?`, whId)!;
        if (partsCostMinor > 0) {
          jeLines.push({ accountId: whAcc.inventory_account_id, creditMinor: partsCostMinor, description: `قطع غيار صيانة ${docNo}` });
        }
      }

      const laborMinor = toMinor(body.laborCost);
      if (laborMinor > 0) {
        jeLines.push({ accountId: getSystemAccountId(req.db, 'ACCRUED_EXPENSES'), creditMinor: laborMinor, description: `أجور صيانة ${docNo}` });
      }
      const totalCost = partsCostMinor + laborMinor;
      let jeId: number | null = null;
      if (totalCost > 0) {
        jeLines.unshift({
          accountId: maintExpenseAcc,
          costCenterId: machine.cost_center_id,
          debitMinor: totalCost,
          description: `تكلفة صيانة الماكينة ${machine.name}`,
        });
        jeId = createJournalEntry(req.db, {
          branchId: machine.branch_id,
          entryDate: today,
          entryType: 'AUTO',
          sourceDocType: 'MAINTENANCE_LOG',
          description: `صيانة ماكينة ${machine.name} (${docNo})`,
          createdBy: req.authUser!.id,
          lines: jeLines,
        }).id;
      }

      const res = execute(
        req.db,
        `INSERT INTO maintenance_logs (
          doc_no, machine_id, maint_type, reported_at, completed_at, downtime_minutes,
          spare_parts_json, spare_parts_cost_minor, labor_cost_minor, total_cost_minor,
          technician_name, stock_transaction_id, journal_entry_id, status, notes, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', ?, ?)`,
        docNo, body.machineId, body.maintType, now, now, body.downtimeMinutes,
        JSON.stringify(body.spareParts), partsCostMinor, laborMinor, totalCost,
        body.technicianName ?? null, stkTxId, jeId, body.notes ?? null, req.authUser!.id
      );

      if (body.nextPmDueDate) {
        execute(req.db, `UPDATE machines SET next_pm_due_date = ? WHERE id = ?`, body.nextPmDueDate, body.machineId);
      }

      return { id: res.lastInsertRowid, docNo, totalCostMinor: totalCost, journalEntryId: jeId };
    });

    return reply.code(201).send(out);
  });
}
