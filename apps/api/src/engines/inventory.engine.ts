import { d, Decimal, QTY_SCALE } from '@print-master/shared';
import { allocateDocNo } from '../core/sequences.js';
import { AppDb, execute, queryAll, queryOne, withTransaction } from '../db/connection.js';

export interface StockLineRequest {
  itemId: number;
  bookEditionId?: number | null;
  uomId: number;
  qtyUomScaled: number;
  unitCostMinor?: number; // Required for inbound receipts/opening/production_in
}

export interface StockMovementInput {
  branchId: number;
  docType:
    | 'RECEIPT'
    | 'ISSUE'
    | 'TRANSFER'
    | 'STOCKTAKE_ADJUST'
    | 'SCRAP'
    | 'PRODUCTION_IN'
    | 'PRODUCTION_OUT'
    | 'OPENING'
    | 'RETURN_IN'
    | 'RETURN_OUT'
    | 'REVERSAL';
  docDate: string;
  fromWarehouseId?: number | null;
  toWarehouseId?: number | null;
  refDocType?: string | null;
  refDocId?: number | null;
  journalEntryId?: number | null;
  notes?: string | null;
  userId: number;
  allowNegativeOverride?: boolean;
  lines: StockLineRequest[];
}

export function getValuationPolicy(db: AppDb): 'WEIGHTED_AVG' | 'FIFO' {
  const row = queryOne<{ inventory_valuation_method: 'WEIGHTED_AVG' | 'FIFO'; allow_negative_stock: number }>(
    db,
    `SELECT inventory_valuation_method, allow_negative_stock FROM company_settings WHERE id = 1`
  );
  return row?.inventory_valuation_method ?? 'WEIGHTED_AVG';
}

export function resolveUomFactorToBase(db: AppDb, itemId: number, uomId: number): number {
  const item = queryOne<{ base_uom_id: number }>(
    db,
    `SELECT base_uom_id FROM items WHERE id = ?`,
    itemId
  );
  if (!item) throw new Error(`الصنف رقم ${itemId} غير موجود`);
  if (item.base_uom_id === uomId) return QTY_SCALE;

  const conv = queryOne<{ factor_to_base_scaled: number }>(
    db,
    `SELECT factor_to_base_scaled FROM item_uom_conversions WHERE item_id = ? AND uom_id = ?`,
    itemId,
    uomId
  );
  if (!conv) {
    throw new Error(`لا يوجد معامل تحويل معرف للصنف ${itemId} مع الوحدة ${uomId}`);
  }
  return conv.factor_to_base_scaled;
}

export function toBaseQtyScaled(db: AppDb, itemId: number, uomId: number, qtyUomScaled: number): number {
  const factorScaled = resolveUomFactorToBase(db, itemId, uomId);
  return d(qtyUomScaled)
    .mul(d(factorScaled))
    .div(QTY_SCALE)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
}

function getOrCreateBalanceRow(db: AppDb, warehouseId: number, itemId: number, bookEditionId: number | null) {
  let row = queryOne<{
    id: number;
    qty_on_hand_scaled: number;
    qty_reserved_scaled: number;
    avg_cost_minor: number;
    total_value_minor: number;
  }>(
    db,
    `SELECT id, qty_on_hand_scaled, qty_reserved_scaled, avg_cost_minor, total_value_minor
     FROM warehouse_balances WHERE warehouse_id = ? AND item_id = ?`,
    warehouseId,
    itemId
  );
  if (!row) {
    execute(
      db,
      `INSERT INTO warehouse_balances (warehouse_id, item_id, book_edition_id, qty_on_hand_scaled, qty_reserved_scaled, avg_cost_minor, total_value_minor)
       VALUES (?, ?, ?, 0, 0, 0, 0)`,
      warehouseId,
      itemId,
      bookEditionId
    );
    row = queryOne(
      db,
      `SELECT id, qty_on_hand_scaled, qty_reserved_scaled, avg_cost_minor, total_value_minor
       FROM warehouse_balances WHERE warehouse_id = ? AND item_id = ?`,
      warehouseId,
      itemId
    )!;
  }
  return row;
}

export function executeInboundLine(
  db: AppDb,
  stockTxId: number,
  warehouseId: number,
  itemId: number,
  bookEditionId: number | null,
  uomId: number,
  qtyUomScaled: number,
  qtyBaseScaled: number,
  unitCostMinor: number,
  docDate: string,
  exactTotalCostMinor?: number
): { totalCostMinor: number; unitCostMinor: number } {
  const totalCostMinor =
    exactTotalCostMinor !== undefined
      ? exactTotalCostMinor
      : d(qtyBaseScaled)
          .div(QTY_SCALE)
          .mul(d(unitCostMinor))
          .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
          .toNumber();

  const bal = getOrCreateBalanceRow(db, warehouseId, itemId, bookEditionId);
  const newQty = bal.qty_on_hand_scaled + qtyBaseScaled;
  const newTotalVal = bal.total_value_minor + totalCostMinor;
  const newAvgCost =
    newQty > 0
      ? d(newTotalVal)
          .div(d(newQty).div(QTY_SCALE))
          .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
          .toNumber()
      : unitCostMinor;

  const now = new Date().toISOString();
  execute(
    db,
    `UPDATE warehouse_balances
     SET qty_on_hand_scaled = ?, avg_cost_minor = ?, total_value_minor = ?, last_movement_at = ?
     WHERE id = ?`,
    newQty,
    newAvgCost,
    newTotalVal,
    now,
    bal.id
  );

  // Create FIFO layer for all inbound receipts so FIFO works seamlessly if enabled
  execute(
    db,
    `INSERT INTO fifo_layers (warehouse_id, item_id, book_edition_id, source_tx_id, received_at, qty_initial_scaled, qty_remaining_scaled, unit_cost_minor)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    warehouseId,
    itemId,
    bookEditionId,
    stockTxId,
    `${docDate}T00:00:00Z`,
    qtyBaseScaled,
    qtyBaseScaled,
    unitCostMinor
  );

  execute(
    db,
    `INSERT INTO stock_ledger_entries (
      stock_transaction_id, warehouse_id, item_id, book_edition_id, movement_dir,
      qty_base_scaled, uom_id, qty_uom_scaled, unit_cost_minor, total_cost_minor,
      balance_after_scaled, avg_cost_after_minor, created_at
    ) VALUES (?, ?, ?, ?, 'IN', ?, ?, ?, ?, ?, ?, ?, ?)`,
    stockTxId,
    warehouseId,
    itemId,
    bookEditionId,
    qtyBaseScaled,
    uomId,
    qtyUomScaled,
    unitCostMinor,
    totalCostMinor,
    newQty,
    newAvgCost,
    now
  );

  return { totalCostMinor, unitCostMinor };
}

export function executeOutboundLine(
  db: AppDb,
  stockTxId: number,
  warehouseId: number,
  itemId: number,
  bookEditionId: number | null,
  uomId: number,
  qtyUomScaled: number,
  qtyBaseScaled: number,
  allowNegativeOverride: boolean
): { totalCostMinor: number; unitCostMinor: number } {
  const wh = queryOne<{ allow_negative_stock: number; name: string }>(
    db,
    `SELECT allow_negative_stock, name FROM warehouses WHERE id = ?`,
    warehouseId
  );
  if (!wh) throw new Error(`المخزن رقم ${warehouseId} غير موجود`);

  const company = queryOne<{ allow_negative_stock: number }>(
    db,
    `SELECT allow_negative_stock FROM company_settings WHERE id = 1`
  );
  const negativeAllowed =
    allowNegativeOverride || wh.allow_negative_stock === 1 || company?.allow_negative_stock === 1;

  const bal = getOrCreateBalanceRow(db, warehouseId, itemId, bookEditionId);
  const availableQty = bal.qty_on_hand_scaled - bal.qty_reserved_scaled;
  if (!negativeAllowed && bal.qty_on_hand_scaled < qtyBaseScaled) {
    const itemRow = queryOne<{ name: string; code: string }>(
      db,
      `SELECT name, code FROM items WHERE id = ?`,
      itemId
    );
    throw new Error(
      `الرصيد غير كافٍ للصنف (${itemRow?.code} - ${itemRow?.name}) في (${wh.name}). المتاح: ${d(bal.qty_on_hand_scaled).div(QTY_SCALE).toFixed(2)} والمطلوب: ${d(qtyBaseScaled).div(QTY_SCALE).toFixed(2)}`
    );
  }
  void availableQty;

  const valuation = getValuationPolicy(db);
  let totalCostMinor = 0;

  if (valuation === 'FIFO') {
    const layers = queryAll<{ id: number; qty_remaining_scaled: number; unit_cost_minor: number }>(
      db,
      `SELECT id, qty_remaining_scaled, unit_cost_minor FROM fifo_layers
       WHERE warehouse_id = ? AND item_id = ? AND qty_remaining_scaled > 0
       ORDER BY received_at ASC, id ASC`,
      warehouseId,
      itemId
    );
    let rem = qtyBaseScaled;
    for (const layer of layers) {
      if (rem <= 0) break;
      const take = Math.min(rem, layer.qty_remaining_scaled);
      const layerCost = d(take)
        .div(QTY_SCALE)
        .mul(d(layer.unit_cost_minor))
        .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
        .toNumber();
      totalCostMinor += layerCost;
      execute(
        db,
        `UPDATE fifo_layers SET qty_remaining_scaled = qty_remaining_scaled - ? WHERE id = ?`,
        take,
        layer.id
      );
      rem -= take;
    }
    if (rem > 0) {
      // Fallback to avg cost if negative stock override consumed beyond layers
      totalCostMinor += d(rem)
        .div(QTY_SCALE)
        .mul(d(bal.avg_cost_minor))
        .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
        .toNumber();
    }
  } else {
    // Weighted Average Valuation
    if (bal.qty_on_hand_scaled === qtyBaseScaled && bal.total_value_minor > 0) {
      // Full depletion empties exact value without leaving sub-millieme residue
      totalCostMinor = bal.total_value_minor;
    } else {
      totalCostMinor = d(qtyBaseScaled)
        .div(QTY_SCALE)
        .mul(d(bal.avg_cost_minor))
        .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
        .toNumber();
    }
  }

  const unitCostMinor =
    qtyBaseScaled > 0
      ? d(totalCostMinor)
          .div(d(qtyBaseScaled).div(QTY_SCALE))
          .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
          .toNumber()
      : bal.avg_cost_minor;

  const newQty = bal.qty_on_hand_scaled - qtyBaseScaled;
  const newVal = Math.max(0, bal.total_value_minor - totalCostMinor);
  const newAvgCost =
    newQty > 0
      ? d(newVal)
          .div(d(newQty).div(QTY_SCALE))
          .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
          .toNumber()
      : bal.avg_cost_minor;

  const now = new Date().toISOString();
  execute(
    db,
    `UPDATE warehouse_balances
     SET qty_on_hand_scaled = ?, avg_cost_minor = ?, total_value_minor = ?, last_movement_at = ?
     WHERE id = ?`,
    newQty,
    newAvgCost,
    newVal,
    now,
    bal.id
  );

  execute(
    db,
    `INSERT INTO stock_ledger_entries (
      stock_transaction_id, warehouse_id, item_id, book_edition_id, movement_dir,
      qty_base_scaled, uom_id, qty_uom_scaled, unit_cost_minor, total_cost_minor,
      balance_after_scaled, avg_cost_after_minor, created_at
    ) VALUES (?, ?, ?, ?, 'OUT', ?, ?, ?, ?, ?, ?, ?, ?)`,
    stockTxId,
    warehouseId,
    itemId,
    bookEditionId,
    qtyBaseScaled,
    uomId,
    qtyUomScaled,
    unitCostMinor,
    totalCostMinor,
    newQty,
    newAvgCost,
    now
  );

  return { totalCostMinor, unitCostMinor };
}

export function postStockMovement(db: AppDb, input: StockMovementInput): {
  stockTransactionId: number;
  docNo: string;
  totalValueMinor: number;
  lineCosts: Array<{ itemId: number; unitCostMinor: number; totalCostMinor: number; qtyBaseScaled: number }>;
} {
  return withTransaction(db, () => {
    if (input.lines.length === 0) {
      throw new Error('حركة المخزون يجب أن تحتوي على صنف واحد على الأقل');
    }
    const { docNo } = allocateDocNo(db, input.branchId, 'STOCK_TRANSACTION', input.docDate);
    const now = new Date().toISOString();

    const txRes = execute(
      db,
      `INSERT INTO stock_transactions (
        doc_no, branch_id, doc_type, doc_date, from_warehouse_id, to_warehouse_id,
        ref_doc_type, ref_doc_id, status, journal_entry_id, notes,
        created_by, approved_by, approved_at, posted_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?, ?, ?, ?, ?, ?)`,
      docNo,
      input.branchId,
      input.docType,
      input.docDate,
      input.fromWarehouseId ?? null,
      input.toWarehouseId ?? null,
      input.refDocType ?? null,
      input.refDocId ?? null,
      input.journalEntryId ?? null,
      input.notes ?? null,
      input.userId,
      input.userId,
      now,
      now,
      now
    );

    const stockTxId = txRes.lastInsertRowid;
    let totalValueMinor = 0;
    const lineCosts: Array<{
      itemId: number;
      unitCostMinor: number;
      totalCostMinor: number;
      qtyBaseScaled: number;
    }> = [];

    for (const line of input.lines) {
      const qtyBaseScaled = toBaseQtyScaled(db, line.itemId, line.uomId, line.qtyUomScaled);
      let bookEditionId = line.bookEditionId ?? null;
      if (!bookEditionId) {
        const edition = queryOne<{ id: number }>(
          db,
          `SELECT id FROM book_editions WHERE item_id = ?`,
          line.itemId
        );
        bookEditionId = edition?.id ?? null;
      }

      if (input.fromWarehouseId && input.toWarehouseId) {
        // Transfer between warehouses (e.g. RAW -> WIP, WIP -> FINISHED, WIP -> SCRAP)
        const outRes = executeOutboundLine(
          db,
          stockTxId,
          input.fromWarehouseId,
          line.itemId,
          bookEditionId,
          line.uomId,
          line.qtyUomScaled,
          qtyBaseScaled,
          Boolean(input.allowNegativeOverride)
        );
        const inboundUnitCost = line.unitCostMinor ?? outRes.unitCostMinor;
        const exactInboundTotal = line.unitCostMinor !== undefined ? undefined : outRes.totalCostMinor;
        const inRes = executeInboundLine(
          db,
          stockTxId,
          input.toWarehouseId,
          line.itemId,
          bookEditionId,
          line.uomId,
          line.qtyUomScaled,
          qtyBaseScaled,
          inboundUnitCost,
          input.docDate,
          exactInboundTotal
        );
        totalValueMinor += inRes.totalCostMinor;
        lineCosts.push({
          itemId: line.itemId,
          unitCostMinor: inRes.unitCostMinor,
          totalCostMinor: inRes.totalCostMinor,
          qtyBaseScaled,
        });
      } else if (input.toWarehouseId) {
        // Pure Inbound
        const unitCost = line.unitCostMinor ?? 0;
        const inRes = executeInboundLine(
          db,
          stockTxId,
          input.toWarehouseId,
          line.itemId,
          bookEditionId,
          line.uomId,
          line.qtyUomScaled,
          qtyBaseScaled,
          unitCost,
          input.docDate
        );
        totalValueMinor += inRes.totalCostMinor;
        lineCosts.push({
          itemId: line.itemId,
          unitCostMinor: inRes.unitCostMinor,
          totalCostMinor: inRes.totalCostMinor,
          qtyBaseScaled,
        });
      } else if (input.fromWarehouseId) {
        // Pure Outbound
        const outRes = executeOutboundLine(
          db,
          stockTxId,
          input.fromWarehouseId,
          line.itemId,
          bookEditionId,
          line.uomId,
          line.qtyUomScaled,
          qtyBaseScaled,
          Boolean(input.allowNegativeOverride)
        );
        totalValueMinor += outRes.totalCostMinor;
        lineCosts.push({
          itemId: line.itemId,
          unitCostMinor: outRes.unitCostMinor,
          totalCostMinor: outRes.totalCostMinor,
          qtyBaseScaled,
        });
      } else {
        throw new Error('يجب تحديد المخزن المصدر أو المخزن المستلم');
      }
    }

    return { stockTransactionId: stockTxId, docNo, totalValueMinor, lineCosts };
  });
}

export function reserveStock(
  db: AppDb,
  params: {
    warehouseId: number;
    itemId: number;
    bookEditionId?: number | null;
    sourceDocType: 'SALES_ORDER' | 'PRODUCTION_ORDER';
    sourceDocId: number;
    qtyBaseScaled: number;
    userId: number;
  }
): void {
  withTransaction(db, () => {
    const bal = getOrCreateBalanceRow(db, params.warehouseId, params.itemId, params.bookEditionId ?? null);
    const freeQty = bal.qty_on_hand_scaled - bal.qty_reserved_scaled;
    if (freeQty < params.qtyBaseScaled) {
      throw new Error('الكمية الحرة بالمخزن غير كافية لحجز الطلب');
    }
    execute(
      db,
      `INSERT INTO stock_reservations (warehouse_id, item_id, book_edition_id, source_doc_type, source_doc_id, qty_reserved_scaled, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
      params.warehouseId,
      params.itemId,
      params.bookEditionId ?? null,
      params.sourceDocType,
      params.sourceDocId,
      params.qtyBaseScaled,
      params.userId,
      new Date().toISOString()
    );
    execute(
      db,
      `UPDATE warehouse_balances SET qty_reserved_scaled = qty_reserved_scaled + ? WHERE id = ?`,
      params.qtyBaseScaled,
      bal.id
    );
  });
}

export function releaseStockReservations(
  db: AppDb,
  sourceDocType: 'SALES_ORDER' | 'PRODUCTION_ORDER',
  sourceDocId: number,
  markStatus: 'RELEASED' | 'CONSUMED' = 'RELEASED'
): void {
  withTransaction(db, () => {
    const active = queryAll<{ id: number; warehouse_id: number; item_id: number; qty_reserved_scaled: number }>(
      db,
      `SELECT id, warehouse_id, item_id, qty_reserved_scaled FROM stock_reservations
       WHERE source_doc_type = ? AND source_doc_id = ? AND status = 'ACTIVE'`,
      sourceDocType,
      sourceDocId
    );
    for (const r of active) {
      execute(
        db,
        `UPDATE warehouse_balances SET qty_reserved_scaled = MAX(0, qty_reserved_scaled - ?)
         WHERE warehouse_id = ? AND item_id = ?`,
        r.qty_reserved_scaled,
        r.warehouse_id,
        r.item_id
      );
      execute(db, `UPDATE stock_reservations SET status = ? WHERE id = ?`, markStatus, r.id);
    }
  });
}
