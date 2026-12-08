import {
  addDays,
  calcLineAmountMinor,
  calcPercentOfMinor,
  toMinor,
  toScaledPct,
  toScaledQty,
  todayInTimezone,
} from '@print-master/shared';
import { allocateDocNo } from '../core/sequences.js';
import { AppDb, execute, queryOne, withTransaction } from '../db/connection.js';
import { createJournalEntry, getSystemAccountId } from '../engines/accounting.engine.js';
import { evaluateCommissionForPostedSalesInvoice } from '../engines/commissions.engine.js';
import { postStockMovement } from '../engines/inventory.engine.js';
import { scanAndGenerateOperationalAlerts } from '../engines/notifications.engine.js';

function clampToCurrentYear(dateIso: string, today: string): string {
  const jan2 = `${today.slice(0, 4)}-01-02`;
  return dateIso < jan2 ? jan2 : dateIso;
}

export function loadOptionalDemoData(db: AppDb, userId = 1): { seeded: boolean; message: string } {
  const existingCustomer = queryOne<{ id: number }>(db, `SELECT id FROM customers LIMIT 1`);
  const existingSales = queryOne<{ id: number }>(db, `SELECT id FROM sales_invoices LIMIT 1`);
  if (existingCustomer && existingSales) {
    return { seeded: false, message: 'البيانات التجريبية محملة بالفعل ولا حاجة لتكرارها' };
  }
  if (existingCustomer && !existingSales) {
    return { seeded: false, message: 'توجد بيانات عملاء بالفعل؛ يمكنك مسح الأرقام التجريبية أولًا ثم إعادة التحميل' };
  }

  return withTransaction(db, () => {
    const today = todayInTimezone('Africa/Cairo');
    const now = new Date().toISOString();
    const branchId = queryOne<{ id: number }>(db, `SELECT id FROM branches ORDER BY id ASC LIMIT 1`)!.id;

    const dMinus45 = clampToCurrentYear(addDays(today, -45), today);
    const dMinus30 = clampToCurrentYear(addDays(today, -30), today);
    const dMinus20 = clampToCurrentYear(addDays(today, -20), today);
    const dMinus15 = clampToCurrentYear(addDays(today, -15), today);
    const dMinus10 = clampToCurrentYear(addDays(today, -10), today);
    const dMinus5 = clampToCurrentYear(addDays(today, -5), today);

    // 1. Regions
    const regCairo = execute(
      db,
      `INSERT INTO regions (code, name, description, is_active, created_at) VALUES ('REG-CAI', 'القاهرة الكبرى', 'مدارس ومكتبات القاهرة والجيزة', 1, ?)`,
      now
    ).lastInsertRowid;
    const regDelta = execute(
      db,
      `INSERT INTO regions (code, name, description, is_active, created_at) VALUES ('REG-DLT', 'منطقة الدلتا', 'محافظات الدلتا والإسكندرية', 1, ?)`,
      now
    ).lastInsertRowid;

    // 2. Commission Plan (Progressive Tiered)
    const cPlanId = execute(
      db,
      `INSERT INTO commission_plans (code, name, basis, tier_mode, priority, prevent_duplicate, effective_from, is_active, created_at)
       VALUES ('PLAN-TIER-26', 'خطة الشرائح التصاعدية للمبيعات', 'NET_SALES', 'WHOLE_AMOUNT', 10, 1, '2026-01-01', 1, ?)`,
      now
    ).lastInsertRowid;
    const cRuleId = execute(
      db,
      `INSERT INTO commission_rules (plan_id, rule_name, priority, is_active) VALUES (?, 'الشرائح العامة للمناديب', 10, 1)`,
      cPlanId
    ).lastInsertRowid;
    execute(
      db,
      `INSERT INTO commission_tiers (rule_id, from_amount_minor, to_amount_minor, rate_pct_scaled) VALUES
       (?, 0, ?, ?),
       (?, ?, ?, ?),
       (?, ?, NULL, ?)`,
      cRuleId, toMinor(100000), toScaledPct(2),
      cRuleId, toMinor(100000), toMinor(200000), toScaledPct(2.5),
      cRuleId, toMinor(200000), toScaledPct(3)
    );

    // 3. Sales Reps
    const custodyAcc = getSystemAccountId(db, 'REP_CUSTODY');
    const commAcc = getSystemAccountId(db, 'COMMISSION_PAYABLE');
    const repCode1 = allocateDocNo(db, branchId, 'REP_CODE', today).docNo;
    const repCode2 = allocateDocNo(db, branchId, 'REP_CODE', today).docNo;
    const rep1 = execute(
      db,
      `INSERT INTO sales_reps (code, name, phone, hire_date, region_id, monthly_target_minor, commission_plan_id, custody_account_id, commission_payable_account_id, is_active, created_at)
       VALUES (?, 'أحمد محمود السعيد', '01012345678', ?, ?, ?, ?, ?, ?, 1, ?)`,
      repCode1, dMinus45, regCairo, toMinor(150000), cPlanId, custodyAcc, commAcc, now
    ).lastInsertRowid;
    const rep2 = execute(
      db,
      `INSERT INTO sales_reps (code, name, phone, hire_date, region_id, monthly_target_minor, commission_plan_id, custody_account_id, commission_payable_account_id, is_active, created_at)
       VALUES (?, 'خالد عبد الرحمن', '01122334455', ?, ?, ?, ?, ?, ?, 1, ?)`,
      repCode2, dMinus45, regDelta, toMinor(120000), cPlanId, custodyAcc, commAcc, now
    ).lastInsertRowid;

    // 4. Customers (with generous credit limit)
    const cCode1 = allocateDocNo(db, branchId, 'CUSTOMER_CODE', today).docNo;
    const cCode2 = allocateDocNo(db, branchId, 'CUSTOMER_CODE', today).docNo;
    const cCode3 = allocateDocNo(db, branchId, 'CUSTOMER_CODE', today).docNo;
    const cust1 = execute(
      db,
      `INSERT INTO customers (code, internal_serial, name, school_name, customer_type, region_id, phone_primary, sales_rep_id, credit_limit_minor, payment_term_days, relationship_start_date, status, is_active, created_by, created_at, updated_at)
       VALUES (?, 'INT-10001', 'مدرسة النهضة الحديثة', 'مدرسة النهضة الحديثة - القاهرة', 'SCHOOL', ?, '01099887766', ?, ?, 15, ?, 'ACTIVE', 1, ?, ?, ?)`,
      cCode1, regCairo, rep1, toMinor(500000), dMinus45, userId, now, now
    ).lastInsertRowid;
    const cust2 = execute(
      db,
      `INSERT INTO customers (code, internal_serial, name, school_name, customer_type, region_id, phone_primary, sales_rep_id, credit_limit_minor, payment_term_days, relationship_start_date, status, is_active, created_by, created_at, updated_at)
       VALUES (?, 'INT-10002', 'مدرسة الرواد الدولية', 'مدرسة الرواد - طنطا', 'SCHOOL', ?, '01233445566', ?, ?, 15, ?, 'ACTIVE', 1, ?, ?, ?)`,
      cCode2, regDelta, rep2, toMinor(500000), dMinus45, userId, now, now
    ).lastInsertRowid;
    const cust3 = execute(
      db,
      `INSERT INTO customers (code, internal_serial, name, school_name, customer_type, region_id, phone_primary, sales_rep_id, credit_limit_minor, payment_term_days, relationship_start_date, status, is_active, created_by, created_at, updated_at)
       VALUES (?, 'INT-10003', 'مكتبة المعارف الكبرى', 'مكتبة المعارف', 'BOOKSTORE', ?, '01555667788', ?, ?, 15, ?, 'ACTIVE', 1, ?, ?, ?)`,
      cCode3, regCairo, rep1, toMinor(500000), dMinus45, userId, now, now
    ).lastInsertRowid;

    // 5. Suppliers
    const sCode1 = allocateDocNo(db, branchId, 'SUPPLIER_CODE', today).docNo;
    const sCode2 = allocateDocNo(db, branchId, 'SUPPLIER_CODE', today).docNo;
    const sup1 = execute(
      db,
      `INSERT INTO suppliers (code, name, phone, address, credit_period_days, credit_limit_minor, status, is_active, created_by, created_at, updated_at)
       VALUES (?, 'شركة النيل لتجارة الورق', '01055443322', 'السبتية - القاهرة', 30, ?, 'ACTIVE', 1, ?, ?, ?)`,
      sCode1, toMinor(800000), userId, now, now
    ).lastInsertRowid;
    const sup2 = execute(
      db,
      `INSERT INTO suppliers (code, name, phone, address, credit_period_days, credit_limit_minor, status, is_active, created_by, created_at, updated_at)
       VALUES (?, 'الشركة الدولية للأحبار والورق', '01299887700', 'العبور الصناعية', 45, ?, 'ACTIVE', 1, ?, ?, ?)`,
      sCode2, toMinor(800000), userId, now, now
    ).lastInsertRowid;

    // 6. Items & Books
    const uomSheet = queryOne<{ id: number }>(db, `SELECT id FROM units_of_measure WHERE code = 'SHEET'`)!.id;
    const uomReam = queryOne<{ id: number }>(db, `SELECT id FROM units_of_measure WHERE code = 'REAM'`)!.id;
    const uomBook = queryOne<{ id: number }>(db, `SELECT id FROM units_of_measure WHERE code = 'BOOK'`)!.id;
    const uomKg = queryOne<{ id: number }>(db, `SELECT id FROM units_of_measure WHERE code = 'KG'`)!.id;
    const vat14 = queryOne<{ id: number }>(db, `SELECT id FROM tax_rules WHERE code = 'VAT14'`)!.id;
    const exempt = queryOne<{ id: number }>(db, `SELECT id FROM tax_rules WHERE code = 'EXEMPT'`)!.id;

    const paperItemId = execute(
      db,
      `INSERT INTO items (code, name, item_type, base_uom_id, dimensions, weight_gsm_scaled, sheet_width_mm, sheet_height_mm, min_stock_scaled, reorder_point_scaled, is_taxable, tax_rule_id, is_active, created_at)
       VALUES (?, 'ورق طبع أبيض 70×100 (80 جم)', 'PAPER', ?, '70x100 سم', ?, 700, 1000, ?, ?, 1, ?, 1, ?)`,
      allocateDocNo(db, branchId, 'ITEM_CODE', today).docNo, uomSheet, toScaledQty(80), toScaledQty(5000), toScaledQty(10000), vat14, now
    ).lastInsertRowid;
    execute(
      db,
      `INSERT INTO item_uom_conversions (item_id, uom_id, factor_to_base_scaled) VALUES (?, ?, ?)`,
      paperItemId, uomReam, toScaledQty(500)
    );

    const inkItemId = execute(
      db,
      `INSERT INTO items (code, name, item_type, base_uom_id, min_stock_scaled, reorder_point_scaled, is_taxable, tax_rule_id, is_active, created_at)
       VALUES (?, 'حبر أوفست أسود سريع الجفاف', 'INK', ?, ?, ?, 1, ?, 1, ?)`,
      allocateDocNo(db, branchId, 'ITEM_CODE', today).docNo, uomKg, toScaledQty(20), toScaledQty(50), vat14, now
    ).lastInsertRowid;

    const bkCode = allocateDocNo(db, branchId, 'BOOK_CODE', today).docNo;
    const bookId = execute(
      db,
      `INSERT INTO books (code, title, subject, educational_stage, grade, semester, is_active, created_at)
       VALUES (?, 'سلسلة التفوق في الرياضيات', 'الرياضيات', 'المرحلة الإعدادية', 'الصف الثالث الإعدادي', 'الفصل الأول', 1, ?)`,
      bkCode, now
    ).lastInsertRowid;

    const bookSkuId = execute(
      db,
      `INSERT INTO items (code, name, item_type, base_uom_id, dimensions, default_selling_price_minor, last_purchase_price_minor, is_taxable, tax_rule_id, is_active, created_at)
       VALUES (?, 'سلسلة التفوق في الرياضيات (إصدار 2026 - طبعة 1)', 'BOOK', ?, 'B5 17.6×25 سم', ?, ?, 0, ?, 1, ?)`,
      `${bkCode}-ED2026-R1`, uomBook, toMinor(55), toMinor(20), exempt, now
    ).lastInsertRowid;

    execute(
      db,
      `INSERT INTO book_editions (book_id, item_id, edition_year, print_run_no, page_count, trim_size, paper_spec, cover_spec, binding_method, standard_cost_minor, default_selling_price_minor, is_active, created_at)
       VALUES (?, ?, 2026, 1, 192, '176x250 مم', 'ورق أبيض 80 جم', 'كوشيه 300 جم سلوفان مط', 'بشر/غراء ساخن', ?, ?, 1, ?)`,
      bookId, bookSkuId, toMinor(20), toMinor(55), now
    );

    // 7. Warehouses, Treasuries & Opening Capital
    const rawWh = queryOne<{ id: number; inventory_account_id: number }>(db, `SELECT id, inventory_account_id FROM warehouses WHERE warehouse_type = 'RAW_MATERIALS' LIMIT 1`)!;
    const finWh = queryOne<{ id: number; inventory_account_id: number }>(db, `SELECT id, inventory_account_id FROM warehouses WHERE warehouse_type = 'FINISHED_GOODS' LIMIT 1`)!;
    const trCash = queryOne<{ id: number; account_id: number }>(db, `SELECT id, account_id FROM treasuries WHERE treasury_type = 'CASH_SAFE' LIMIT 1`)!;
    const trBank = queryOne<{ id: number; account_id: number }>(db, `SELECT id, account_id FROM treasuries WHERE treasury_type = 'BANK_ACCOUNT' LIMIT 1`)!;

    const rawMov = postStockMovement(db, {
      branchId,
      docType: 'OPENING',
      docDate: dMinus45,
      toWarehouseId: rawWh.id,
      notes: 'رصيد خامات افتتاحي تجريبي',
      userId,
      lines: [
        { itemId: paperItemId, uomId: uomSheet, qtyUomScaled: toScaledQty(25000), unitCostMinor: toMinor(2) },
        { itemId: inkItemId, uomId: uomKg, qtyUomScaled: toScaledQty(100), unitCostMinor: toMinor(250) },
      ],
    });
    const finMov = postStockMovement(db, {
      branchId,
      docType: 'OPENING',
      docDate: dMinus45,
      toWarehouseId: finWh.id,
      notes: 'رصيد كتب تامة افتتاحي تجريبي',
      userId,
      lines: [{ itemId: bookSkuId, uomId: uomBook, qtyUomScaled: toScaledQty(4000), unitCostMinor: toMinor(20) }],
    });

    const cashInit = toMinor(150000);
    const bankInit = toMinor(350000);
    const totalCapital = cashInit + bankInit + rawMov.totalValueMinor + finMov.totalValueMinor;

    const capAcc = getSystemAccountId(db, 'PARTNER_CAPITAL');
    const drawAcc = getSystemAccountId(db, 'PARTNER_DRAWINGS');
    const curAcc = getSystemAccountId(db, 'PARTNER_CURRENT');
    const profAcc = getSystemAccountId(db, 'PARTNER_PROFIT_PAYABLE');
    const p1 = execute(
      db,
      `INSERT INTO partners (code, name, capital_account_id, drawings_account_id, current_account_id, profit_payable_account_id, is_active, created_at)
       VALUES ('PRT-001', 'أ/ طارق عبد الله (الشريك الرئيسي)', ?, ?, ?, ?, 1, ?)`,
      capAcc, drawAcc, curAcc, profAcc, now
    ).lastInsertRowid;
    const p2 = execute(
      db,
      `INSERT INTO partners (code, name, capital_account_id, drawings_account_id, current_account_id, profit_payable_account_id, is_active, created_at)
       VALUES ('PRT-002', 'م/ شريف مصطفى', ?, ?, ?, ?, 1, ?)`,
      capAcc, drawAcc, curAcc, profAcc, now
    ).lastInsertRowid;
    execute(
      db,
      `INSERT INTO partner_ownership_history (partner_id, ownership_pct_scaled, effective_date, notes, approved_by, created_at) VALUES
       (?, ?, '2026-01-01', 'نسبة التأسيس', ?, ?),
       (?, ?, '2026-01-01', 'نسبة التأسيس', ?, ?)`,
      p1, toScaledPct(60), userId, now,
      p2, toScaledPct(40), userId, now
    );

    createJournalEntry(db, {
      branchId,
      entryDate: dMinus45,
      entryType: 'OPENING',
      sourceDocType: 'DEMO_OPENING',
      description: 'قيد افتتاحي للبيانات التجريبية',
      createdBy: userId,
      lines: [
        { accountId: trCash.account_id, debitMinor: cashInit, description: 'رصيد خزينة افتتاحي' },
        { accountId: trBank.account_id, debitMinor: bankInit, description: 'رصيد بنك افتتاحي' },
        { accountId: rawWh.inventory_account_id, debitMinor: rawMov.totalValueMinor, description: 'خامات افتتاحية' },
        { accountId: finWh.inventory_account_id, debitMinor: finMov.totalValueMinor, description: 'كتب تامة افتتاحية' },
        { accountId: capAcc, partyType: 'PARTNER', partyId: p1, creditMinor: Math.round(totalCapital * 0.6), description: 'رأس مال الشريك الأول' },
        { accountId: capAcc, partyType: 'PARTNER', partyId: p2, creditMinor: totalCapital - Math.round(totalCapital * 0.6), description: 'رأس مال الشريك الثاني' },
      ],
    });
    execute(db, `UPDATE treasuries SET opening_balance_minor = ?, current_balance_minor = ? WHERE id = ?`, cashInit, cashInit, trCash.id);
    execute(db, `UPDATE treasuries SET opening_balance_minor = ?, current_balance_minor = ? WHERE id = ?`, bankInit, bankInit, trBank.id);

    // 8. Machine
    const ccOffset = queryOne<{ id: number }>(db, `SELECT id FROM cost_centers WHERE code = 'CC-OFFSET'`)!.id;
    execute(
      db,
      `INSERT INTO machines (code, name, machine_type, branch_id, cost_center_id, hourly_rate_minor, pm_interval_hours_scaled, next_pm_due_date, status, created_at)
       VALUES ('MCH-OF-01', 'ماكينة هايدلبرج 4 لون أوفست', 'OFFSET_PRESS', ?, ?, ?, ?, '2026-12-30', 'ACTIVE', ?)`,
      branchId, ccOffset, toMinor(450), toScaledQty(250), now
    );

    const apAcc = getSystemAccountId(db, 'AP_CONTROL');
    const arAcc = getSystemAccountId(db, 'AR_CONTROL');
    const vatInAcc = getSystemAccountId(db, 'VAT_INPUT');
    const salesRevAcc = getSystemAccountId(db, 'SALES_REV');
    const cogsAcc = getSystemAccountId(db, 'COGS');
    const adminExpAcc = getSystemAccountId(db, 'ADMIN_EXPENSE');
    const delivExpAcc = getSystemAccountId(db, 'DELIVERY_EXPENSE');

    // 9. Demo Purchase Invoices from 2 Suppliers at different prices for Price Comparison!
    const seedPurchase = (supId: number, supInvNo: string, invDate: string, qtyReams: number, pricePerReam: number) => {
      const { docNo } = allocateDocNo(db, branchId, 'PURCHASE_INVOICE', invDate);
      const qtyScaled = toScaledQty(qtyReams);
      const priceMinor = toMinor(pricePerReam);
      const sub = calcLineAmountMinor(qtyScaled, priceMinor);
      const tax = calcPercentOfMinor(sub, toScaledPct(14));
      const total = sub + tax;
      const due = addDays(invDate, 30);
      const pinvId = execute(
        db,
        `INSERT INTO purchase_invoices (
          doc_no, branch_id, supplier_id, supplier_invoice_no, warehouse_id, invoice_date, due_date,
          payment_mode, subtotal_minor, discount_minor, taxable_base_minor, tax_minor, total_minor,
          paid_minor, remaining_minor, status, notes, created_by, approved_by, approved_at, posted_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'CREDIT', ?, 0, ?, ?, ?, 0, ?, 'POSTED', 'فاتورة خامات تجريبية', ?, ?, ?, ?, ?, ?)`,
        docNo, branchId, supId, supInvNo, rawWh.id, invDate, due, sub, sub, tax, total, total, userId, userId, now, now, now, now
      ).lastInsertRowid;
      const qtyBaseScaled = toScaledQty(qtyReams * 500);
      execute(
        db,
        `INSERT INTO purchase_invoice_lines (purchase_invoice_id, item_id, uom_id, qty_scaled, qty_base_scaled, unit_price_minor, discount_minor, tax_rule_id, tax_minor, line_total_minor)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
        pinvId, paperItemId, uomReam, qtyScaled, qtyBaseScaled, priceMinor, vat14, tax, total
      );
      const baseUnitPriceMinor = Math.round(priceMinor / 500);
      const mov = postStockMovement(db, {
        branchId,
        docType: 'RECEIPT',
        docDate: invDate,
        toWarehouseId: rawWh.id,
        refDocType: 'PURCHASE_INVOICE',
        refDocId: pinvId,
        notes: `استلام مشتريات ${docNo}`,
        userId,
        lines: [{ itemId: paperItemId, uomId: uomReam, qtyUomScaled: qtyScaled, unitCostMinor: baseUnitPriceMinor }],
      });
      execute(db, `UPDATE items SET last_purchase_price_minor = ? WHERE id = ?`, baseUnitPriceMinor, paperItemId);
      const je = createJournalEntry(db, {
        branchId,
        entryDate: invDate,
        entryType: 'AUTO',
        sourceDocType: 'PURCHASE_INVOICE',
        sourceDocId: pinvId,
        description: `مشتريات خامات ${docNo}`,
        createdBy: userId,
        lines: [
          { accountId: rawWh.inventory_account_id, debitMinor: sub, description: `توريد خامات ${docNo}` },
          { accountId: vatInAcc, debitMinor: tax, description: `ضريبة مدخلات ${docNo}` },
          { accountId: apAcc, partyType: 'SUPPLIER', partyId: supId, creditMinor: total, dueDate: due, description: `استحقاق مورد ${docNo}` },
        ],
      });
      execute(db, `UPDATE purchase_invoices SET journal_entry_id = ?, stock_transaction_id = ? WHERE id = ?`, je.id, mov.stockTransactionId, pinvId);
    };

    seedPurchase(sup1, 'DEMO-SUP-101', dMinus30, 30, 1020);
    seedPurchase(sup2, 'DEMO-SUP-205', dMinus15, 25, 960);

    // 10. Demo Sales Invoices across multiple months (including Paid & OVERDUE Credit invoices!)
    const seedSale = (
      custId: number,
      repId: number,
      invDate: string,
      dueDate: string,
      qtyBooks: number,
      unitPrice: number,
      paidMinorDirect: number
    ) => {
      const { docNo } = allocateDocNo(db, branchId, 'SALES_INVOICE', invDate);
      const qtyScaled = toScaledQty(qtyBooks);
      const priceMinor = toMinor(unitPrice);
      const total = calcLineAmountMinor(qtyScaled, priceMinor);
      const rem = Math.max(0, total - paidMinorDirect);
      const mode = rem === 0 ? 'CASH' : paidMinorDirect > 0 ? 'PARTIAL' : 'CREDIT';

      const sinvId = execute(
        db,
        `INSERT INTO sales_invoices (
          doc_no, branch_id, customer_id, sales_rep_id, warehouse_id, invoice_date, due_date,
          payment_mode, delivery_method, delivery_mode, subtotal_minor, line_discount_minor,
          invoice_discount_type, invoice_discount_value_scaled, invoice_discount_minor,
          taxable_base_minor, tax_minor, total_minor, paid_minor, remaining_minor,
          status, notes, created_by, approved_by, approved_at, posted_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'COMPANY_TRUCK', 'IMMEDIATE', ?, 0, 'FIXED', 0, 0, ?, 0, ?, ?, ?, 'POSTED', 'فاتورة مبيعات تجريبية', ?, ?, ?, ?, ?, ?)`,
        docNo, branchId, custId, repId, finWh.id, invDate, dueDate, mode, total, total, total, paidMinorDirect, rem, userId, userId, now, now, now, now
      ).lastInsertRowid;

      execute(
        db,
        `INSERT INTO sales_invoice_lines (sales_invoice_id, item_id, uom_id, qty_scaled, qty_base_scaled, delivered_qty_scaled, unit_price_minor, discount_type, discount_value_scaled, discount_minor, line_total_minor)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'FIXED', 0, 0, ?)`,
        sinvId, bookSkuId, uomBook, qtyScaled, qtyScaled, qtyScaled, priceMinor, total
      );

      const mov = postStockMovement(db, {
        branchId,
        docType: 'ISSUE',
        docDate: invDate,
        fromWarehouseId: finWh.id,
        refDocType: 'SALES_INVOICE',
        refDocId: sinvId,
        notes: `صرف مبيعات ${docNo}`,
        userId,
        lines: [{ itemId: bookSkuId, uomId: uomBook, qtyUomScaled: qtyScaled }],
      });

      const je = createJournalEntry(db, {
        branchId,
        entryDate: invDate,
        entryType: 'AUTO',
        sourceDocType: 'SALES_INVOICE',
        sourceDocId: sinvId,
        description: `فاتورة مبيعات ${docNo}`,
        createdBy: userId,
        lines: [
          { accountId: arAcc, partyType: 'CUSTOMER', partyId: custId, debitMinor: total, dueDate, description: `مديونية فاتورة مبيعات ${docNo}` },
          { accountId: salesRevAcc, creditMinor: total, description: `مبيعات كتب ${docNo}` },
        ],
      });

      let cogsJeId: number | null = null;
      if (mov.totalValueMinor > 0) {
        cogsJeId = createJournalEntry(db, {
          branchId,
          entryDate: invDate,
          entryType: 'AUTO',
          sourceDocType: 'SALES_INVOICE_COGS',
          sourceDocId: sinvId,
          description: `تكلفة مبيعات ${docNo}`,
          createdBy: userId,
          lines: [
            { accountId: cogsAcc, debitMinor: mov.totalValueMinor },
            { accountId: finWh.inventory_account_id, creditMinor: mov.totalValueMinor },
          ],
        }).id;
      }
      execute(db, `UPDATE sales_invoices SET journal_entry_id = ?, cogs_journal_entry_id = ?, stock_transaction_id = ?, cogs_minor = ? WHERE id = ?`, je.id, cogsJeId, mov.stockTransactionId, mov.totalValueMinor, sinvId);
      evaluateCommissionForPostedSalesInvoice(db, sinvId);

      // Record real receipt voucher via Rep Custody (and optionally hand over to Main Cash Safe)
      let rvId: number | null = null;
      if (paidMinorDirect > 0) {
        const { docNo: rvNo } = allocateDocNo(db, branchId, 'RECEIPT_VOUCHER', invDate);
        const rvJe = createJournalEntry(db, {
          branchId,
          entryDate: invDate,
          entryType: 'AUTO',
          sourceDocType: 'RECEIPT_VOUCHER',
          description: `تحصيل المندوب على فاتورة ${docNo} بسند ${rvNo}`,
          createdBy: userId,
          lines: [
            { accountId: custodyAcc, partyType: 'SALES_REP', partyId: repId, debitMinor: paidMinorDirect, description: `تحصيل بعهدة المندوب ${rvNo}` },
            { accountId: arAcc, partyType: 'CUSTOMER', partyId: custId, creditMinor: paidMinorDirect, description: `سداد من العميل على فاتورة ${docNo}` },
          ],
        });
        rvId = execute(
          db,
          `INSERT INTO receipt_vouchers (
            doc_no, branch_id, receipt_date, customer_id, sales_rep_id, sales_invoice_id,
            amount_minor, payment_method, allocation_type, target_type, treasury_id,
            custody_status, journal_entry_id, description, status, created_by, approved_by, posted_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'CASH', ?, 'REP_CUSTODY', NULL, 'HELD_BY_REP', ?, ?, 'POSTED', ?, ?, ?, ?)`,
          rvNo, branchId, invDate, custId, repId, sinvId,
          paidMinorDirect, rem === 0 ? 'FULL' : 'PARTIAL',
          rvJe.id, `تحصيل نقدي بواسطة المندوب عن ${docNo}`, userId, userId, now, now
        ).lastInsertRowid;
        execute(
          db,
          `INSERT INTO receipt_invoice_allocations (receipt_voucher_id, sales_invoice_id, allocated_minor) VALUES (?, ?, ?)`,
          rvId, sinvId, paidMinorDirect
        );
      }
      return { sinvId, docNo, rvId };
    };

    // Paid invoice 45 days ago -> Rep 1 collected 38,500 and handed it over to Main Cash Safe 2 days later!
    const s1 = seedSale(cust1, rep1, dMinus45, dMinus45, 700, 55, toMinor(38500));
    if (s1.rvId) {
      const hovDate = clampToCurrentYear(addDays(dMinus45, 2), today);
      const { docNo: hovNo } = allocateDocNo(db, branchId, 'CUSTODY_HANDOVER', hovDate);
      const amt = toMinor(38500);
      const hovJe = createJournalEntry(db, {
        branchId,
        entryDate: hovDate,
        entryType: 'AUTO',
        sourceDocType: 'CUSTODY_HANDOVER',
        description: `توريد عهدة المندوب للخزينة بسند ${hovNo}`,
        createdBy: userId,
        lines: [
          { accountId: trCash.account_id, debitMinor: amt, description: `استلام عهدة المندوب بالخزينة ${hovNo}` },
          { accountId: custodyAcc, partyType: 'SALES_REP', partyId: rep1, creditMinor: amt, description: `إخلاء طرف المندوب ${hovNo}` },
        ],
      });
      const hovId = execute(
        db,
        `INSERT INTO rep_custody_handovers (
          doc_no, branch_id, handover_date, sales_rep_id, treasury_id,
          amount_claimed_minor, amount_verified_minor, variance_minor,
          journal_entry_id, status, notes, created_by, approved_by, approved_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 'APPROVED_MATCHED', 'توريد تحصيلات مدرسة النهضة للخزينة الرئيسية', ?, ?, ?, ?)`,
        hovNo, branchId, hovDate, rep1, trCash.id, amt, amt, hovJe.id, userId, userId, now, now
      ).lastInsertRowid;
      execute(db, `INSERT INTO rep_custody_handover_items (handover_id, receipt_voucher_id, amount_minor) VALUES (?, ?, ?)`, hovId, s1.rvId, amt);
      execute(db, `UPDATE receipt_vouchers SET custody_status = 'DEPOSITED_APPROVED', treasury_id = ? WHERE id = ?`, trCash.id, s1.rvId);
      execute(db, `UPDATE treasuries SET current_balance_minor = current_balance_minor + ? WHERE id = ?`, amt, trCash.id);
    }

    // Overdue invoice 2: Rep 2 collected 8,000 (still HELD_BY_REP in custody!), 25,000 remaining overdue
    seedSale(cust2, rep2, dMinus30, dMinus10, 600, 55, toMinor(8000));
    // Overdue invoice 3: Rep 1 collected 10,000 (still HELD_BY_REP in custody!), 19,000 remaining overdue
    seedSale(cust3, rep1, dMinus20, dMinus5, 500, 58, toMinor(10000));

    // Seed 1 realistic Production Order so Production reports have live records
    const { docNo: prdNo } = allocateDocNo(db, branchId, 'PRODUCTION_ORDER', dMinus15);
    execute(
      db,
      `INSERT INTO production_orders (
        doc_no, branch_id, item_id, qty_ordered_scaled, qty_completed_scaled, qty_scrap_scaled,
        page_count, trim_size, paper_gsm_scaled, start_date, target_delivery_date, cost_center_id,
        estimated_cost_minor, actual_material_cost_minor, actual_conversion_cost_minor, actual_total_cost_minor,
        status, notes, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 192, '176x250 مم', ?, ?, ?, ?, ?, ?, ?, ?, 'IN_PROGRESS', 'أمر طباعة الدفعة الثانية للفصل الدراسي', ?, ?)`,
      prdNo, branchId, bookSkuId, toScaledQty(2000), toScaledQty(1200), toScaledQty(35),
      toScaledQty(80), dMinus15, addDays(today, 12), ccOffset, toMinor(38000), toMinor(18000), toMinor(5500), toMinor(23500), userId, now
    );

    // 11. Demo Operating Expense Payment Vouchers (so Dashboard Charts show Revenues vs Profits vs Expenses!)
    const seedExpense = (expDate: string, accId: number, amountEgp: number, desc: string) => {
      const { docNo } = allocateDocNo(db, branchId, 'PAYMENT_VOUCHER', expDate);
      const minor = toMinor(amountEgp);
      const je = createJournalEntry(db, {
        branchId,
        entryDate: expDate,
        entryType: 'AUTO',
        sourceDocType: 'PAYMENT_VOUCHER',
        description: `${docNo}: ${desc}`,
        createdBy: userId,
        lines: [
          { accountId: accId, debitMinor: minor, description: desc },
          { accountId: trCash.account_id, creditMinor: minor, description: `صرف من الخزينة - ${desc}` },
        ],
      });
      execute(db, `UPDATE treasuries SET current_balance_minor = current_balance_minor - ? WHERE id = ?`, minor, trCash.id);
      execute(
        db,
        `INSERT INTO payment_vouchers (doc_no, branch_id, payment_date, payee_type, treasury_id, amount_minor, payment_method, expense_account_id, journal_entry_id, description, status, created_by, approved_by, posted_at, created_at)
         VALUES (?, ?, ?, 'EXPENSE', ?, ?, 'CASH', ?, ?, ?, 'POSTED', ?, ?, ?, ?)`,
        docNo, branchId, expDate, trCash.id, minor, accId, je.id, desc, userId, userId, now, now
      );
    };

    seedExpense(dMinus45, adminExpAcc, 4500, 'رواتب وكهرباء شهرية تجريبية');
    seedExpense(dMinus20, delivExpAcc, 2200, 'نقل وتوزيع شحنات المدارس');
    seedExpense(dMinus10, adminExpAcc, 3800, 'مصروفات إدارية وتشغيلية');

    // Generate operational alerts immediately (will detect the 2 overdue customer invoices!)
    scanAndGenerateOperationalAlerts(db);

    return { seeded: true, message: 'تم تحميل البيانات التجريبية الشاملة بنجاح (مبيعات، مشتريات، مصروفات، وتحصيلات متأخرة)' };
  });
}
