import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  d,
  Decimal,
  fromMinor,
  QTY_SCALE,
  toMinor,
  toScaledQty,
  todayInTimezone,
} from '@print-master/shared';
import { writeAuditLog } from '../../core/audit.js';
import { executeIdempotent } from '../../core/idempotency.js';
import {
  hasPermission,
  requireAuth,
  requirePermission,
  stripSensitiveCostFields,
} from '../../core/security.js';
import { allocateDocNo } from '../../core/sequences.js';
import { execute, queryAll, queryOne, withTransaction } from '../../db/connection.js';
import { createJournalEntry, getSystemAccountId } from '../../engines/accounting.engine.js';
import { postStockMovement, resolveUomFactorToBase, toBaseQtyScaled } from '../../engines/inventory.engine.js';

export async function inventoryRoutes(
  app: FastifyInstance,
  options: { storageDir: string }
): Promise<void> {
  // ---------------- WAREHOUSES ----------------
  app.get('/api/warehouses', { preHandler: requireAuth }, async (req) => {
    return queryAll(
      req.db,
      `SELECT w.*, a.code AS account_code, a.name_ar AS account_name, b.name AS branch_name,
              COALESCE((SELECT SUM(wb.total_value_minor) FROM warehouse_balances wb WHERE wb.warehouse_id = w.id), 0) AS total_value_minor
       FROM warehouses w
       JOIN accounts a ON a.id = w.inventory_account_id
       JOIN branches b ON b.id = w.branch_id
       WHERE w.is_active = 1
       ORDER BY w.id ASC`
    );
  });

  app.post('/api/warehouses', { preHandler: requirePermission('warehouses.create') }, async (req, reply) => {
    const schema = z.object({
      code: z.string().optional(),
      name: z.string().min(2),
      branchId: z.number().int().positive().optional(),
      warehouseType: z.enum(['RAW_MATERIALS', 'WIP', 'SAMPLES', 'FINISHED_GOODS', 'SCRAP', 'RETURNS']),
      inventoryAccountId: z.number().int().positive().optional(),
      allowNegativeStock: z.boolean().default(false),
    });
    const body = schema.parse(req.body);
    const out = withTransaction(req.db, () => {
      const code = body.code?.trim().toUpperCase() || `WH-${Date.now().toString().slice(-4)}`;
      let accId = body.inventoryAccountId;
      if (!accId) {
        const parent = queryOne<{ id: number }>(req.db, `SELECT id FROM accounts WHERE code = '1106'`);
        let seq = (queryOne<{ cnt: number }>(req.db, `SELECT COUNT(*) AS cnt FROM accounts WHERE parent_id = ?`, parent?.id ?? 0)?.cnt ?? 0) + 1;
        let accCode = `1106${String(seq).padStart(2, '0')}`;
        while (queryOne(req.db, `SELECT id FROM accounts WHERE code = ?`, accCode)) {
          seq++;
          accCode = `1106${String(seq).padStart(2, '0')}`;
        }
        accId = execute(
          req.db,
          `INSERT INTO accounts (
            code, name_ar, name_en, parent_id, level, account_type, normal_balance,
            is_postable, is_system, allow_manual_entry, branch_id, is_active, created_at
          ) VALUES (?, ?, ?, ?, 4, 'ASSET', 'DEBIT', 1, 0, 1, ?, 1, ?)`,
          accCode, body.name, body.name, parent?.id ?? null, body.branchId ?? req.authUser!.branchId, new Date().toISOString()
        ).lastInsertRowid;
      }
      const res = execute(
        req.db,
        `INSERT INTO warehouses (code, name, branch_id, warehouse_type, inventory_account_id, allow_negative_stock, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
        code,
        body.name,
        body.branchId ?? req.authUser!.branchId,
        body.warehouseType,
        accId,
        body.allowNegativeStock ? 1 : 0,
        new Date().toISOString()
      );
      return { id: res.lastInsertRowid, code, inventoryAccountId: accId };
    });
    return reply.code(201).send(out);
  });

  // ---------------- UOMs & CATEGORIES ----------------
  app.get('/api/uoms', { preHandler: requireAuth }, async (req) => {
    return queryAll(req.db, `SELECT * FROM units_of_measure ORDER BY id ASC`);
  });

  app.post('/api/uoms', { preHandler: requirePermission('warehouses.create') }, async (req, reply) => {
    const schema = z.object({ code: z.string().min(1), nameAr: z.string().min(1), nameEn: z.string().min(1) });
    const body = schema.parse(req.body);
    const res = execute(
      req.db,
      `INSERT INTO units_of_measure (code, name_ar, name_en) VALUES (?, ?, ?)`,
      body.code.toUpperCase(),
      body.nameAr,
      body.nameEn
    );
    return reply.code(201).send({ id: res.lastInsertRowid });
  });

  app.get('/api/item-categories', { preHandler: requireAuth }, async (req) => {
    return queryAll(req.db, `SELECT * FROM item_categories ORDER BY id ASC`);
  });

  // ---------------- ITEMS ----------------
  app.get('/api/items', { preHandler: requireAuth }, async (req) => {
    const q = req.query as { search?: string; itemType?: string };
    const conds = ['i.is_active = 1'];
    const params: Array<string | number> = [];
    if (q.search) {
      conds.push(`(i.code LIKE ? OR i.barcode LIKE ? OR i.name LIKE ?)`);
      const like = `%${q.search.trim()}%`;
      params.push(like, like, like);
    }
    if (q.itemType) {
      conds.push(`i.item_type = ?`);
      params.push(q.itemType);
    }

    const rows = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT i.*, u.name_ar AS base_uom_name, u.code AS base_uom_code,
              c.name AS category_name, tr.name AS tax_rule_name, tr.rate_pct_scaled AS tax_rate_pct_scaled,
              COALESCE((SELECT SUM(wb.qty_on_hand_scaled) FROM warehouse_balances wb WHERE wb.item_id = i.id), 0) AS total_qty_scaled,
              COALESCE((SELECT SUM(wb.qty_reserved_scaled) FROM warehouse_balances wb WHERE wb.item_id = i.id), 0) AS total_reserved_scaled,
              COALESCE((SELECT SUM(wb.total_value_minor) FROM warehouse_balances wb WHERE wb.item_id = i.id), 0) AS total_value_minor,
              COALESCE((SELECT wb.avg_cost_minor FROM warehouse_balances wb WHERE wb.item_id = i.id AND wb.avg_cost_minor > 0 LIMIT 1), i.last_purchase_price_minor) AS avg_cost_minor
       FROM items i
       JOIN units_of_measure u ON u.id = i.base_uom_id
       LEFT JOIN item_categories c ON c.id = i.category_id
       LEFT JOIN tax_rules tr ON tr.id = i.tax_rule_id
       WHERE ${conds.join(' AND ')}
       ORDER BY i.id DESC`,
      ...params
    );

    return rows.map((r) => {
      const stripped = stripSensitiveCostFields(req.authUser!, r);
      const conversions = queryAll(
        req.db,
        `SELECT iuc.*, u.name_ar AS uom_name, u.code AS uom_code
         FROM item_uom_conversions iuc JOIN units_of_measure u ON u.id = iuc.uom_id
         WHERE iuc.item_id = ?`,
        Number(r.id)
      );
      return { ...stripped, uomConversions: conversions };
    });
  });

  app.post('/api/items', { preHandler: requirePermission('warehouses.create') }, async (req, reply) => {
    const schema = z.object({
      code: z.string().optional(),
      barcode: z.string().optional(),
      name: z.string().min(2),
      categoryId: z.number().int().positive().nullable().optional(),
      itemType: z.enum([
        'PAPER', 'INK', 'COVER', 'PRINT_SUPPLY', 'BINDING_SUPPLY', 'PACKAGING',
        'BOOK', 'SIGNATURE', 'SEMI_FINISHED', 'SPARE_PART', 'MAINTENANCE',
      ]),
      baseUomId: z.number().int().positive(),
      dimensions: z.string().optional(),
      weightGsm: z.union([z.number(), z.string()]).default(0),
      sheetWidthMm: z.number().int().min(0).default(0),
      sheetHeightMm: z.number().int().min(0).default(0),
      preferredSupplierId: z.number().int().positive().nullable().optional(),
      minStock: z.union([z.number(), z.string()]).default(0),
      reorderPoint: z.union([z.number(), z.string()]).default(0),
      defaultSellingPrice: z.union([z.number(), z.string()]).default(0),
      storageLocation: z.string().optional(),
      isTaxable: z.boolean().default(true),
      taxRuleId: z.number().int().positive().nullable().optional(),
      etaItemCode: z.string().optional(),
      uomConversions: z
        .array(
          z.object({
            uomId: z.number().int().positive(),
            factorToBase: z.union([z.number(), z.string()]),
          })
        )
        .default([]),
    });
    const body = schema.parse(req.body);
    const id = withTransaction(req.db, () => {
      const code = body.code?.trim() || allocateDocNo(req.db, req.authUser!.branchId, 'ITEM_CODE').docNo;
      const now = new Date().toISOString();
      const res = execute(
        req.db,
        `INSERT INTO items (
          code, barcode, name, category_id, item_type, base_uom_id, dimensions,
          weight_gsm_scaled, sheet_width_mm, sheet_height_mm, preferred_supplier_id,
          min_stock_scaled, reorder_point_scaled, default_selling_price_minor,
          storage_location, is_taxable, tax_rule_id, eta_item_code, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        code,
        body.barcode || null,
        body.name.trim(),
        body.categoryId ?? null,
        body.itemType,
        body.baseUomId,
        body.dimensions ?? null,
        toScaledQty(body.weightGsm),
        body.sheetWidthMm,
        body.sheetHeightMm,
        body.preferredSupplierId ?? null,
        toScaledQty(body.minStock),
        toScaledQty(body.reorderPoint),
        toMinor(body.defaultSellingPrice),
        body.storageLocation ?? null,
        body.isTaxable ? 1 : 0,
        body.taxRuleId ?? null,
        body.etaItemCode ?? null,
        now
      );
      for (const conv of body.uomConversions) {
        if (conv.uomId === body.baseUomId) continue;
        execute(
          req.db,
          `INSERT INTO item_uom_conversions (item_id, uom_id, factor_to_base_scaled) VALUES (?, ?, ?)`,
          res.lastInsertRowid,
          conv.uomId,
          toScaledQty(conv.factorToBase)
        );
      }
      return { id: res.lastInsertRowid, code };
    });
    return reply.code(201).send(id);
  });

  app.put('/api/items/:id', { preHandler: requirePermission('warehouses.edit') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const schema = z.object({
      name: z.string().min(2),
      barcode: z.string().nullable().optional(),
      minStock: z.union([z.number(), z.string()]).default(0),
      reorderPoint: z.union([z.number(), z.string()]).default(0),
      defaultSellingPrice: z.union([z.number(), z.string()]).default(0),
      storageLocation: z.string().nullable().optional(),
      taxRuleId: z.number().int().positive().nullable().optional(),
    });
    const body = schema.parse(req.body);
    execute(
      req.db,
      `UPDATE items SET name = ?, barcode = ?, min_stock_scaled = ?, reorder_point_scaled = ?,
       default_selling_price_minor = ?, storage_location = ?, tax_rule_id = ? WHERE id = ?`,
      body.name,
      body.barcode ?? null,
      toScaledQty(body.minStock),
      toScaledQty(body.reorderPoint),
      toMinor(body.defaultSellingPrice),
      body.storageLocation ?? null,
      body.taxRuleId ?? null,
      id
    );
    return { ok: true };
  });

  // ---------------- BOOKS & EDITIONS ----------------
  app.get('/api/books', { preHandler: requireAuth }, async (req) => {
    const books = queryAll<Record<string, unknown>>(req.db, `SELECT * FROM books WHERE is_active = 1 ORDER BY id DESC`);
    return books.map((b) => {
      const editions = queryAll<Record<string, unknown>>(
        req.db,
        `SELECT be.*, i.code AS sku_code, i.name AS sku_name,
                COALESCE((SELECT SUM(wb.qty_on_hand_scaled) FROM warehouse_balances wb WHERE wb.item_id = be.item_id), 0) AS stock_qty_scaled
         FROM book_editions be
         JOIN items i ON i.id = be.item_id
         WHERE be.book_id = ? ORDER BY be.edition_year DESC, be.print_run_no DESC`,
        Number(b.id)
      ).map((e) => stripSensitiveCostFields(req.authUser!, e));
      return { ...b, editions };
    });
  });

  app.get('/api/editions', { preHandler: requireAuth }, async (req) => {
    const rows = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT be.*, b.title AS book_title, b.code AS book_code, b.subject, b.educational_stage, b.grade, b.semester,
              i.code AS sku_code, i.base_uom_id,
              COALESCE((SELECT SUM(wb.qty_on_hand_scaled) FROM warehouse_balances wb WHERE wb.item_id = be.item_id), 0) AS stock_qty_scaled
       FROM book_editions be
       JOIN books b ON b.id = be.book_id
       JOIN items i ON i.id = be.item_id
       WHERE be.is_active = 1 ORDER BY be.id DESC`
    );
    return rows.map((r) => stripSensitiveCostFields(req.authUser!, r));
  });

  app.post('/api/books', { preHandler: requirePermission('books.create') }, async (req, reply) => {
    const schema = z.object({
      title: z.string().min(2),
      subject: z.string().optional(),
      educationalStage: z.string().optional(),
      grade: z.string().optional(),
      semester: z.string().optional(),
      description: z.string().optional(),
      initialEdition: z
        .object({
          editionYear: z.number().int().min(2000).max(2100),
          printRunNo: z.number().int().min(1).default(1),
          pageCount: z.number().int().min(1),
          trimSize: z.string().min(1),
          paperSpec: z.string().optional(),
          coverSpec: z.string().optional(),
          bindingMethod: z.string().optional(),
          standardCost: z.union([z.number(), z.string()]).default(0),
          defaultSellingPrice: z.union([z.number(), z.string()]).default(0),
          taxRuleId: z.number().int().positive().nullable().optional(),
        })
        .optional(),
    });
    const body = schema.parse(req.body);

    const out = withTransaction(req.db, () => {
      const { docNo: bookCode } = allocateDocNo(req.db, req.authUser!.branchId, 'BOOK_CODE');
      const now = new Date().toISOString();
      const bRes = execute(
        req.db,
        `INSERT INTO books (code, title, subject, educational_stage, grade, semester, description, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        bookCode,
        body.title,
        body.subject ?? null,
        body.educationalStage ?? null,
        body.grade ?? null,
        body.semester ?? null,
        body.description ?? null,
        now
      );

      let editionId: number | null = null;
      let itemId: number | null = null;

      if (body.initialEdition) {
        const ed = body.initialEdition;
        const bookUom = queryOne<{ id: number }>(req.db, `SELECT id FROM units_of_measure WHERE code = 'BOOK'`)!;
        const cat = queryOne<{ id: number }>(req.db, `SELECT id FROM item_categories WHERE code = 'CAT-BOOK'`);
        const skuCode = `${bookCode}-ED${ed.editionYear}-R${ed.printRunNo}`;
        const skuName = `${body.title} (إصدار ${ed.editionYear} - طبعة ${ed.printRunNo})`;

        const itemRes = execute(
          req.db,
          `INSERT INTO items (
            code, name, category_id, item_type, base_uom_id, dimensions,
            default_selling_price_minor, last_purchase_price_minor, is_taxable, tax_rule_id, is_active, created_at
          ) VALUES (?, ?, ?, 'BOOK', ?, ?, ?, ?, 1, ?, 1, ?)`,
          skuCode,
          skuName,
          cat?.id ?? null,
          bookUom.id,
          ed.trimSize,
          toMinor(ed.defaultSellingPrice),
          toMinor(ed.standardCost),
          ed.taxRuleId ?? null,
          now
        );
        itemId = itemRes.lastInsertRowid;

        const edRes = execute(
          req.db,
          `INSERT INTO book_editions (
            book_id, item_id, edition_year, print_run_no, page_count, trim_size,
            paper_spec, cover_spec, binding_method, standard_cost_minor, default_selling_price_minor, is_active, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
          bRes.lastInsertRowid,
          itemId,
          ed.editionYear,
          ed.printRunNo,
          ed.pageCount,
          ed.trimSize,
          ed.paperSpec ?? null,
          ed.coverSpec ?? null,
          ed.bindingMethod ?? null,
          toMinor(ed.standardCost),
          toMinor(ed.defaultSellingPrice),
          now
        );
        editionId = edRes.lastInsertRowid;
      }

      return { id: bRes.lastInsertRowid, code: bookCode, editionId, itemId };
    });

    return reply.code(201).send(out);
  });

  app.post('/api/books/:id/editions', { preHandler: requirePermission('books.create') }, async (req, reply) => {
    const bookId = Number((req.params as { id: string }).id);
    const book = queryOne<{ id: number; code: string; title: string }>(req.db, `SELECT id, code, title FROM books WHERE id = ?`, bookId);
    if (!book) return reply.code(404).send({ error: 'الكتاب غير موجود' });

    const schema = z.object({
      editionYear: z.number().int().min(2000).max(2100),
      printRunNo: z.number().int().min(1),
      pageCount: z.number().int().min(1),
      trimSize: z.string().min(1),
      paperSpec: z.string().optional(),
      coverSpec: z.string().optional(),
      bindingMethod: z.string().optional(),
      standardCost: z.union([z.number(), z.string()]).default(0),
      defaultSellingPrice: z.union([z.number(), z.string()]).default(0),
    });
    const body = schema.parse(req.body);

    const res = withTransaction(req.db, () => {
      const now = new Date().toISOString();
      const bookUom = queryOne<{ id: number }>(req.db, `SELECT id FROM units_of_measure WHERE code = 'BOOK'`)!;
      const cat = queryOne<{ id: number }>(req.db, `SELECT id FROM item_categories WHERE code = 'CAT-BOOK'`);
      const skuCode = `${book.code}-ED${body.editionYear}-R${body.printRunNo}`;
      const skuName = `${book.title} (إصدار ${body.editionYear} - طبعة ${body.printRunNo})`;

      const itemRes = execute(
        req.db,
        `INSERT INTO items (
          code, name, category_id, item_type, base_uom_id, dimensions,
          default_selling_price_minor, last_purchase_price_minor, is_taxable, is_active, created_at
        ) VALUES (?, ?, ?, 'BOOK', ?, ?, ?, ?, 1, 1, ?)`,
        skuCode,
        skuName,
        cat?.id ?? null,
        bookUom.id,
        body.trimSize,
        toMinor(body.defaultSellingPrice),
        toMinor(body.standardCost),
        now
      );

      const edRes = execute(
        req.db,
        `INSERT INTO book_editions (
          book_id, item_id, edition_year, print_run_no, page_count, trim_size,
          paper_spec, cover_spec, binding_method, standard_cost_minor, default_selling_price_minor, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        bookId,
        itemRes.lastInsertRowid,
        body.editionYear,
        body.printRunNo,
        body.pageCount,
        body.trimSize,
        body.paperSpec ?? null,
        body.coverSpec ?? null,
        body.bindingMethod ?? null,
        toMinor(body.standardCost),
        toMinor(body.defaultSellingPrice),
        now
      );
      return { id: edRes.lastInsertRowid, itemId: itemRes.lastInsertRowid, skuCode };
    });

    return reply.code(201).send(res);
  });

  app.post('/api/editions/:id/revisions', { preHandler: requirePermission('books.edit') }, async (req, reply) => {
    const editionId = Number((req.params as { id: string }).id);
    const schema = z.object({
      fileName: z.string().min(1),
      changeSummary: z.string().min(2),
      approve: z.boolean().default(true),
    });
    const body = schema.parse(req.body);
    const maxRev = queryOne<{ m: number }>(
      req.db,
      `SELECT COALESCE(MAX(revision_no), 0) AS m FROM book_design_revisions WHERE book_edition_id = ?`,
      editionId
    );
    const nextRev = (maxRev?.m ?? 0) + 1;
    const now = new Date().toISOString();
    const res = execute(
      req.db,
      `INSERT INTO book_design_revisions (book_edition_id, revision_no, file_name, change_summary, approved_by, approved_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      editionId,
      nextRev,
      body.fileName,
      body.changeSummary,
      body.approve ? req.authUser!.id : null,
      body.approve ? now : null,
      req.authUser!.id,
      now
    );
    return reply.code(201).send({ id: res.lastInsertRowid, revisionNo: nextRev });
  });

  app.post('/api/editions/:id/upload-design', { preHandler: requirePermission('books.edit') }, async (req, reply) => {
    const editionId = Number((req.params as { id: string }).id);
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'لم يتم إرفاق ملف التصميم' });
    const buf = await file.toBuffer();
    const dir = path.join(options.storageDir, 'book_designs');
    fs.mkdirSync(dir, { recursive: true });
    const safeName = `${Date.now()}_${path.basename(file.filename || 'design.pdf')}`;
    const fullPath = path.join(dir, safeName);
    fs.writeFileSync(fullPath, buf);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const now = new Date().toISOString();

    const attId = withTransaction(req.db, () => {
      const att = execute(
        req.db,
        `INSERT INTO attachments (entity_type, entity_id, file_name, stored_path, mime_type, file_size_bytes, sha256_hash, uploaded_by, created_at)
         VALUES ('BOOK_EDITION', ?, ?, ?, ?, ?, ?, ?, ?)`,
        editionId,
        file.filename || 'design.pdf',
        fullPath,
        file.mimetype || 'application/pdf',
        buf.byteLength,
        sha256,
        req.authUser!.id,
        now
      );
      execute(req.db, `UPDATE book_editions SET approved_design_attachment_id = ? WHERE id = ?`, att.lastInsertRowid, editionId);
      return att.lastInsertRowid;
    });
    return { attachmentId: attId, fileName: file.filename };
  });

  // ---------------- INVENTORY BALANCES, LEDGER & TRANSFERS ----------------
  app.get('/api/inventory/balances', { preHandler: requireAuth }, async (req) => {
    const q = req.query as { warehouseId?: string; itemId?: string; lowOnly?: string };
    const conds = ['1=1'];
    const params: Array<string | number> = [];
    if (q.warehouseId) {
      conds.push(`wb.warehouse_id = ?`);
      params.push(Number(q.warehouseId));
    }
    if (q.itemId) {
      conds.push(`wb.item_id = ?`);
      params.push(Number(q.itemId));
    }
    if (q.lowOnly === '1') {
      conds.push(`wb.qty_on_hand_scaled <= MAX(i.min_stock_scaled, i.reorder_point_scaled)`);
    }

    const rows = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT wb.*, w.name AS warehouse_name, w.warehouse_type,
              i.code AS item_code, i.name AS item_name, i.item_type, i.min_stock_scaled, i.reorder_point_scaled,
              u.name_ar AS base_uom_name, be.edition_year, be.print_run_no
       FROM warehouse_balances wb
       JOIN warehouses w ON w.id = wb.warehouse_id
       JOIN items i ON i.id = wb.item_id
       JOIN units_of_measure u ON u.id = i.base_uom_id
       LEFT JOIN book_editions be ON be.id = wb.book_edition_id
       WHERE ${conds.join(' AND ')}
       ORDER BY w.id ASC, i.code ASC`,
      ...params
    );
    return rows.map((r) => stripSensitiveCostFields(req.authUser!, r));
  });

  app.get('/api/inventory/ledger', { preHandler: requireAuth }, async (req) => {
    const q = req.query as { warehouseId?: string; itemId?: string };
    const conds = ['1=1'];
    const params: Array<string | number> = [];
    if (q.warehouseId) {
      conds.push(`sle.warehouse_id = ?`);
      params.push(Number(q.warehouseId));
    }
    if (q.itemId) {
      conds.push(`sle.item_id = ?`);
      params.push(Number(q.itemId));
    }

    const rows = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT sle.*, st.doc_no, st.doc_type, st.doc_date, st.notes,
              w.name AS warehouse_name, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name
       FROM stock_ledger_entries sle
       JOIN stock_transactions st ON st.id = sle.stock_transaction_id
       JOIN warehouses w ON w.id = sle.warehouse_id
       JOIN items i ON i.id = sle.item_id
       JOIN units_of_measure u ON u.id = sle.uom_id
       WHERE ${conds.join(' AND ')}
       ORDER BY sle.id DESC LIMIT 300`,
      ...params
    );
    return rows.map((r) => stripSensitiveCostFields(req.authUser!, r));
  });

  app.post('/api/inventory/movements', { preHandler: requirePermission('warehouses.post') }, async (req, reply) => {
    const schema = z.object({
      docType: z.enum(['RECEIPT', 'ISSUE', 'TRANSFER', 'STOCKTAKE_ADJUST', 'SCRAP']),
      docDate: z.string().optional(),
      fromWarehouseId: z.number().int().positive().nullable().optional(),
      toWarehouseId: z.number().int().positive().nullable().optional(),
      notes: z.string().optional(),
      allowNegativeOverride: z.boolean().default(false),
      lines: z
        .array(
          z.object({
            itemId: z.number().int().positive(),
            uomId: z.number().int().positive(),
            qty: z.union([z.number(), z.string()]),
            unitCost: z.union([z.number(), z.string()]).optional(),
          })
        )
        .min(1),
    });
    const body = schema.parse(req.body);
    if (body.allowNegativeOverride && !hasPermission(req.authUser!, 'system.override_negative_stock')) {
      return reply.code(403).send({ error: 'لا تملك صلاحية تجاوز المخزون السالب' });
    }

    const docDate = body.docDate ?? todayInTimezone();
    const res = executeIdempotent(req.db, req, reply, () => {
      return withTransaction(req.db, () => {
        const mov = postStockMovement(req.db, {
          branchId: req.authUser!.branchId,
          docType: body.docType,
          docDate,
          fromWarehouseId: body.fromWarehouseId ?? null,
          toWarehouseId: body.toWarehouseId ?? null,
          notes: body.notes ?? null,
          userId: req.authUser!.id,
          allowNegativeOverride: body.allowNegativeOverride,
          lines: body.lines.map((l) => {
            let baseUnitCostMinor: number | undefined;
            if (l.unitCost !== undefined) {
              const factorScaled = resolveUomFactorToBase(req.db, l.itemId, l.uomId);
              baseUnitCostMinor = d(toMinor(l.unitCost))
                .div(d(factorScaled).div(QTY_SCALE))
                .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
                .toNumber();
            }
            return {
              itemId: l.itemId,
              uomId: l.uomId,
              qtyUomScaled: toScaledQty(l.qty),
              unitCostMinor: baseUnitCostMinor,
            };
          }),
        });

        // Create balanced GL entry for warehouse transfer, scrap, or stocktake adjustment
        if (mov.totalValueMinor > 0) {
          const fromWh = body.fromWarehouseId
            ? queryOne<{ inventory_account_id: number }>(req.db, `SELECT inventory_account_id FROM warehouses WHERE id = ?`, body.fromWarehouseId)
            : null;
          const toWh = body.toWarehouseId
            ? queryOne<{ inventory_account_id: number }>(req.db, `SELECT inventory_account_id FROM warehouses WHERE id = ?`, body.toWarehouseId)
            : null;
          const varAcc = getSystemAccountId(req.db, 'INVENTORY_VARIANCE');

          if (fromWh && toWh && fromWh.inventory_account_id !== toWh.inventory_account_id) {
            const je = createJournalEntry(req.db, {
              branchId: req.authUser!.branchId,
              entryDate: docDate,
              entryType: 'AUTO',
              sourceDocType: 'STOCK_TRANSACTION',
              sourceDocId: mov.stockTransactionId,
              description: `حركة مخزنية ${mov.docNo} (${body.docType})`,
              createdBy: req.authUser!.id,
              lines: [
                { accountId: toWh.inventory_account_id, debitMinor: mov.totalValueMinor },
                { accountId: fromWh.inventory_account_id, creditMinor: mov.totalValueMinor },
              ],
            });
            execute(req.db, `UPDATE stock_transactions SET journal_entry_id = ? WHERE id = ?`, je.id, mov.stockTransactionId);
          } else if (body.docType === 'RECEIPT' || body.docType === 'STOCKTAKE_ADJUST' || body.docType === 'SCRAP' || body.docType === 'ISSUE') {
            if (fromWh && !toWh) {
              const je = createJournalEntry(req.db, {
                branchId: req.authUser!.branchId,
                entryDate: docDate,
                entryType: 'AUTO',
                sourceDocType: 'STOCK_TRANSACTION',
                sourceDocId: mov.stockTransactionId,
                description: `تسوية/صرف مخزني ${mov.docNo}`,
                createdBy: req.authUser!.id,
                lines: [
                  { accountId: varAcc, debitMinor: mov.totalValueMinor },
                  { accountId: fromWh.inventory_account_id, creditMinor: mov.totalValueMinor },
                ],
              });
              execute(req.db, `UPDATE stock_transactions SET journal_entry_id = ? WHERE id = ?`, je.id, mov.stockTransactionId);
            } else if (toWh && !fromWh) {
              const je = createJournalEntry(req.db, {
                branchId: req.authUser!.branchId,
                entryDate: docDate,
                entryType: 'AUTO',
                sourceDocType: 'STOCK_TRANSACTION',
                sourceDocId: mov.stockTransactionId,
                description: `إضافة/تسوية جرد مخزني ${mov.docNo}`,
                createdBy: req.authUser!.id,
                lines: [
                  { accountId: toWh.inventory_account_id, debitMinor: mov.totalValueMinor },
                  { accountId: varAcc, creditMinor: mov.totalValueMinor },
                ],
              });
              execute(req.db, `UPDATE stock_transactions SET journal_entry_id = ? WHERE id = ?`, je.id, mov.stockTransactionId);
            }
          }
        }

        writeAuditLog(req.db, {
          userId: req.authUser!.id,
          action: `STOCK_${body.docType}`,
          entityType: 'STOCK_TRANSACTION',
          entityId: mov.stockTransactionId,
          docNo: mov.docNo,
        });
        return { status: 201, body: mov };
      });
    });

    if (res) {
      return reply.send({
        ...res,
        qtyScale: QTY_SCALE,
        totalValueDisplay: fromMinor(res.totalValueMinor).toFixed(2),
      });
    }
  });
}
