import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  addDays,
  d,
  Decimal,
  toMinor,
  toScaledPct,
  todayInTimezone,
} from '@print-master/shared';
import { writeAuditLog } from '../../core/audit.js';
import { requireAuth, requirePermission } from '../../core/security.js';
import { allocateDocNo } from '../../core/sequences.js';
import { execute, queryAll, queryOne, withTransaction } from '../../db/connection.js';
import {
  createJournalEntry,
  getIncomeStatement,
  getPartySubledgerStatement,
  getSystemAccountId,
} from '../../engines/accounting.engine.js';

export async function assetsPartnersRoutes(app: FastifyInstance): Promise<void> {
  // ---------------- FIXED ASSETS, DIGITAL PRESS & INSTALLMENTS ----------------
  app.get('/api/fixed-assets', { preHandler: requireAuth }, async (req) => {
    const assets = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT fa.*, cc.name AS cost_center_name, s.name AS supplier_name
       FROM fixed_assets fa
       JOIN cost_centers cc ON cc.id = fa.cost_center_id
       LEFT JOIN suppliers s ON s.id = fa.supplier_id
       ORDER BY fa.id DESC`
    );
    return assets.map((a) => {
      const financing = queryOne<Record<string, unknown>>(
        req.db,
        `SELECT * FROM asset_financings WHERE asset_id = ?`,
        Number(a.id)
      );
      const installments = financing
        ? queryAll(
            req.db,
            `SELECT * FROM asset_installments WHERE financing_id = ? ORDER BY installment_no ASC`,
            Number(financing.id)
          )
        : [];
      const depreciations = queryAll(
        req.db,
        `SELECT dr.*, fp.name AS period_name FROM depreciation_runs dr JOIN fiscal_periods fp ON fp.id = dr.fiscal_period_id WHERE dr.asset_id = ? ORDER BY dr.id DESC`,
        Number(a.id)
      );
      return { ...a, financing, installments, depreciations };
    });
  });

  app.post('/api/fixed-assets', { preHandler: requirePermission('assets.create') }, async (req, reply) => {
    const schema = z.object({
      name: z.string().min(2),
      assetCategory: z.enum(['DIGITAL_PRESS', 'OFFSET_PRESS', 'BINDERY', 'VEHICLE', 'IT', 'OTHER']).default('DIGITAL_PRESS'),
      purchaseDate: z.string().optional(),
      supplierId: z.number().int().positive().nullable().optional(),
      bankTreasuryId: z.number().int().positive().nullable().optional(),
      originalCost: z.union([z.number(), z.string()]),
      salvageValue: z.union([z.number(), z.string()]).default(0),
      usefulLifeMonths: z.number().int().min(1).default(60),
      depreciationMethod: z.enum(['STRAIGHT_LINE', 'DECLINING_BALANCE']).default('STRAIGHT_LINE'),
      allocationTarget: z.enum(['PRODUCTION_OVERHEAD', 'OPERATING_EXPENSE']).default('PRODUCTION_OVERHEAD'),
      downPayment: z.union([z.number(), z.string()]).default(0),
      downPaymentTreasuryId: z.number().int().positive().nullable().optional(),
      financedPrincipal: z.union([z.number(), z.string()]).default(0),
      totalInterest: z.union([z.number(), z.string()]).default(0),
      bankFees: z.union([z.number(), z.string()]).default(0),
      installmentCount: z.number().int().min(0).default(0),
      firstInstallmentDate: z.string().optional(),
    });
    const body = schema.parse(req.body);

    const out = withTransaction(req.db, () => {
      const pDate = body.purchaseDate ?? todayInTimezone();
      const { docNo: code } = allocateDocNo(req.db, req.authUser!.branchId, 'ASSET_CODE', pDate);
      const now = new Date().toISOString();

      const origMinor = toMinor(body.originalCost);
      const salvageMinor = toMinor(body.salvageValue);
      const downMinor = toMinor(body.downPayment);
      const financedMinor = toMinor(body.financedPrincipal);
      const totalInterestMinor = toMinor(body.totalInterest);
      const bankFeesMinor = toMinor(body.bankFees);

      const ccRes = execute(
        req.db,
        `INSERT INTO cost_centers (code, name, center_type, branch_id, is_active, created_at)
         VALUES (?, ?, 'MACHINE', ?, 1, ?)`,
        `CC-${code}`,
        `أصل: ${body.name}`,
        req.authUser!.branchId,
        now
      );

      const assetAcc =
        body.assetCategory === 'DIGITAL_PRESS'
          ? getSystemAccountId(req.db, 'ASSET_DIGITAL_PRESS')
          : getSystemAccountId(req.db, 'ASSET_OFFSET_BINDERY');
      const accumAcc = getSystemAccountId(req.db, 'ACCUM_DEPRECIATION');
      const deprExpAcc =
        body.allocationTarget === 'PRODUCTION_OVERHEAD'
          ? getSystemAccountId(req.db, 'PROD_DEPRECIATION')
          : getSystemAccountId(req.db, 'ADMIN_DEPRECIATION');
      const finPrincipalAcc = getSystemAccountId(req.db, 'ASSET_FINANCING_PRINCIPAL');

      // Acquisition Journal Entry: Debit Asset Original Cost / Credit Down Payment Treasury + Financing Principal (+ AP if unpaid remainder)
      const jeLines: Array<{
        accountId: number;
        partyType?: 'SUPPLIER';
        partyId?: number;
        debitMinor?: number;
        creditMinor?: number;
        description?: string;
      }> = [
        {
          accountId: assetAcc,
          debitMinor: origMinor,
          description: `إثبات أصل ثابت: ${body.name} (${code})`,
        },
      ];

      if (downMinor > 0) {
        const tr = body.downPaymentTreasuryId
          ? queryOne<{ id: number; account_id: number }>(req.db, `SELECT id, account_id FROM treasuries WHERE id = ?`, body.downPaymentTreasuryId)!
          : queryOne<{ id: number; account_id: number }>(req.db, `SELECT id, account_id FROM treasuries ORDER BY id ASC LIMIT 1`)!;
        jeLines.push({
          accountId: tr.account_id,
          creditMinor: downMinor,
          description: `دفعة مقدمة لشراء ${body.name}`,
        });
        execute(req.db, `UPDATE treasuries SET current_balance_minor = current_balance_minor - ? WHERE id = ?`, downMinor, tr.id);
      }

      if (financedMinor > 0) {
        jeLines.push({
          accountId: finPrincipalAcc,
          creditMinor: financedMinor,
          description: `أصل تمويل شراء ${body.name}`,
        });
      }

      const remainder = origMinor - downMinor - financedMinor;
      if (remainder > 0) {
        jeLines.push({
          accountId: getSystemAccountId(req.db, 'AP_CONTROL'),
          partyType: body.supplierId ? 'SUPPLIER' : undefined,
          partyId: body.supplierId ?? undefined,
          creditMinor: remainder,
          description: `مستحق للمورد عن ${body.name}`,
        });
      } else if (remainder < 0) {
        throw new Error('مجموع المقدم والتمويل يتجاوز القيمة الأصلية للأصل');
      }

      const je = createJournalEntry(req.db, {
        branchId: req.authUser!.branchId,
        entryDate: pDate,
        entryType: 'AUTO',
        sourceDocType: 'FIXED_ASSET',
        description: `شراء أصل ثابت: ${body.name} (${code})`,
        createdBy: req.authUser!.id,
        lines: jeLines,
      });

      const faRes = execute(
        req.db,
        `INSERT INTO fixed_assets (
          code, name, asset_category, branch_id, cost_center_id, purchase_date, supplier_id,
          bank_treasury_id, original_cost_minor, salvage_value_minor, useful_life_months,
          depreciation_method, accumulated_depreciation_minor, net_book_value_minor,
          allocation_target, asset_account_id, accum_depr_account_id, depr_expense_account_id,
          purchase_journal_entry_id, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)`,
        code, body.name, body.assetCategory, req.authUser!.branchId, ccRes.lastInsertRowid,
        pDate, body.supplierId ?? null, body.bankTreasuryId ?? null, origMinor, salvageMinor,
        body.usefulLifeMonths, body.depreciationMethod, origMinor, body.allocationTarget,
        assetAcc, accumAcc, deprExpAcc, je.id, now
      );

      let financingId: number | null = null;
      if (body.installmentCount > 0 && financedMinor > 0) {
        const finRes = execute(
          req.db,
          `INSERT INTO asset_financings (
            asset_id, supplier_id, bank_treasury_id, down_payment_minor,
            financed_principal_minor, total_interest_minor, bank_fees_minor,
            installment_count, remaining_principal_minor, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE')`,
          faRes.lastInsertRowid, body.supplierId ?? null, body.bankTreasuryId ?? null,
          downMinor, financedMinor, totalInterestMinor, bankFeesMinor,
          body.installmentCount, financedMinor
        );
        financingId = finRes.lastInsertRowid;

        const basePrincipal = Math.floor(financedMinor / body.installmentCount);
        const baseInterest = Math.floor(totalInterestMinor / body.installmentCount);
        const baseFee = Math.floor(bankFeesMinor / body.installmentCount);
        let remPrin = financedMinor;
        let remInt = totalInterestMinor;
        let remFee = bankFeesMinor;
        const firstDate = body.firstInstallmentDate ?? addDays(pDate, 30);

        for (let i = 1; i <= body.installmentCount; i++) {
          const isLast = i === body.installmentCount;
          const pPart = isLast ? remPrin : basePrincipal;
          const iPart = isLast ? remInt : baseInterest;
          const fPart = isLast ? remFee : baseFee;
          remPrin -= pPart;
          remInt -= iPart;
          remFee -= fPart;
          const dueDate = addDays(firstDate, (i - 1) * 30);
          execute(
            req.db,
            `INSERT INTO asset_installments (
              financing_id, installment_no, due_date, principal_minor, interest_minor,
              bank_fee_minor, total_installment_minor, remaining_principal_after_minor, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
            financingId, i, dueDate, pPart, iPart, fPart, pPart + iPart + fPart, remPrin
          );
        }
      }

      return { id: faRes.lastInsertRowid, code, financingId, journalEntryId: je.id };
    });

    return reply.code(201).send(out);
  });

  // Pay Asset Installment (STRICT separation: Principal vs Interest & Bank Fees)
  app.post('/api/fixed-assets/installments/:installmentId/pay', { preHandler: requirePermission('assets.post') }, async (req, reply) => {
    const instId = Number((req.params as { installmentId: string }).installmentId);
    const body = z.object({
      treasuryId: z.number().int().positive(),
      paidDate: z.string().optional(),
    }).parse(req.body);

    const inst = queryOne<{
      id: number;
      financing_id: number;
      installment_no: number;
      principal_minor: number;
      interest_minor: number;
      bank_fee_minor: number;
      total_installment_minor: number;
      status: string;
      asset_id: number;
      asset_name: string;
    }>(
      req.db,
      `SELECT ai.*, af.asset_id, fa.name AS asset_name
       FROM asset_installments ai
       JOIN asset_financings af ON af.id = ai.financing_id
       JOIN fixed_assets fa ON fa.id = af.asset_id
       WHERE ai.id = ?`,
      instId
    );
    if (!inst) return reply.code(404).send({ error: 'القسط غير موجود' });
    if (inst.status === 'PAID') return reply.code(400).send({ error: 'تم سداد هذا القسط مسبقًا' });

    const out = withTransaction(req.db, () => {
      const pDate = body.paidDate ?? todayInTimezone();
      const tr = queryOne<{ id: number; account_id: number }>(req.db, `SELECT id, account_id FROM treasuries WHERE id = ?`, body.treasuryId)!;
      const finPrincipalAcc = getSystemAccountId(req.db, 'ASSET_FINANCING_PRINCIPAL');
      const intFeesAcc = getSystemAccountId(req.db, 'INTEREST_AND_BANK_FEES');
      const now = new Date().toISOString();

      const jeLines: Array<{ accountId: number; debitMinor?: number; creditMinor?: number; description?: string }> = [];
      if (inst.principal_minor > 0) {
        jeLines.push({
          accountId: finPrincipalAcc,
          debitMinor: inst.principal_minor,
          description: `سداد أصل القسط #${inst.installment_no} - ${inst.asset_name}`,
        });
      }
      const interestAndFees = inst.interest_minor + inst.bank_fee_minor;
      if (interestAndFees > 0) {
        jeLines.push({
          accountId: intFeesAcc,
          debitMinor: interestAndFees,
          description: `فوائد ومصاريف بنكية القسط #${inst.installment_no} - ${inst.asset_name}`,
        });
      }
      jeLines.push({
        accountId: tr.account_id,
        creditMinor: inst.total_installment_minor,
        description: `سداد قسط #${inst.installment_no} - ${inst.asset_name}`,
      });

      const je = createJournalEntry(req.db, {
        branchId: req.authUser!.branchId,
        entryDate: pDate,
        entryType: 'AUTO',
        sourceDocType: 'ASSET_INSTALLMENT',
        sourceDocId: inst.id,
        description: `سداد قسط #${inst.installment_no} لأصل ${inst.asset_name}`,
        createdBy: req.authUser!.id,
        lines: jeLines,
      });

      const { docNo: pvNo } = allocateDocNo(req.db, req.authUser!.branchId, 'PAYMENT_VOUCHER', pDate);
      const pvRes = execute(
        req.db,
        `INSERT INTO payment_vouchers (
          doc_no, branch_id, payment_date, payee_type, payee_id, treasury_id,
          amount_minor, payment_method, journal_entry_id, description, status, created_by, approved_by, posted_at, created_at
        ) VALUES (?, ?, ?, 'OTHER', ?, ?, ?, 'BANK_TRANSFER', ?, ?, 'POSTED', ?, ?, ?, ?)`,
        pvNo, req.authUser!.branchId, pDate, inst.asset_id, tr.id, inst.total_installment_minor,
        je.id, `سداد قسط #${inst.installment_no} (${inst.asset_name})`, req.authUser!.id, req.authUser!.id, now, now
      );

      execute(
        req.db,
        `UPDATE asset_installments SET status = 'PAID', paid_date = ?, payment_voucher_id = ?, journal_entry_id = ? WHERE id = ?`,
        pDate, pvRes.lastInsertRowid, je.id, inst.id
      );
      execute(
        req.db,
        `UPDATE asset_financings SET remaining_principal_minor = MAX(0, remaining_principal_minor - ?),
         status = CASE WHEN remaining_principal_minor - ? <= 0 THEN 'SETTLED' ELSE 'ACTIVE' END
         WHERE id = ?`,
        inst.principal_minor, inst.principal_minor, inst.financing_id
      );
      execute(req.db, `UPDATE treasuries SET current_balance_minor = current_balance_minor - ? WHERE id = ?`, inst.total_installment_minor, tr.id);

      return { ok: true, principalMinor: inst.principal_minor, interestAndFeesMinor: interestAndFees, journalEntryId: je.id };
    });

    return reply.send(out);
  });

  // Periodic Asset Depreciation
  app.post('/api/fixed-assets/:id/depreciate', { preHandler: requirePermission('assets.post') }, async (req, reply) => {
    const assetId = Number((req.params as { id: string }).id);
    const body = z.object({ fiscalPeriodId: z.number().int().positive(), runDate: z.string().optional() }).parse(req.body);
    const fa = queryOne<{
      id: number;
      code: string;
      name: string;
      branch_id: number;
      cost_center_id: number;
      original_cost_minor: number;
      salvage_value_minor: number;
      useful_life_months: number;
      accumulated_depreciation_minor: number;
      net_book_value_minor: number;
      accum_depr_account_id: number;
      depr_expense_account_id: number;
    }>(req.db, `SELECT * FROM fixed_assets WHERE id = ?`, assetId);
    if (!fa) return reply.code(404).send({ error: 'الأصل غير موجود' });

    const out = withTransaction(req.db, () => {
      const depreciable = Math.max(0, fa.original_cost_minor - fa.salvage_value_minor);
      const remainingDepr = Math.max(0, depreciable - fa.accumulated_depreciation_minor);
      if (remainingDepr <= 0) throw new Error('الأصل مهلك دفتريًا بالكامل');

      const monthly = d(depreciable).div(d(fa.useful_life_months)).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
      const amount = Math.min(remainingDepr, monthly);
      const rDate = body.runDate ?? todayInTimezone();

      const je = createJournalEntry(req.db, {
        branchId: fa.branch_id,
        entryDate: rDate,
        entryType: 'AUTO',
        sourceDocType: 'DEPRECIATION',
        sourceDocId: fa.id,
        description: `إهلاك شهري للأصل ${fa.name} (${fa.code})`,
        createdBy: req.authUser!.id,
        lines: [
          { accountId: fa.depr_expense_account_id, costCenterId: fa.cost_center_id, debitMinor: amount, description: `مصروف إهلاك ${fa.name}` },
          { accountId: fa.accum_depr_account_id, creditMinor: amount, description: `مجمع إهلاك ${fa.name}` },
        ],
      });

      execute(
        req.db,
        `INSERT INTO depreciation_runs (asset_id, fiscal_period_id, run_date, depr_amount_minor, journal_entry_id, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        fa.id, body.fiscalPeriodId, rDate, amount, je.id, req.authUser!.id, new Date().toISOString()
      );
      const newAccum = fa.accumulated_depreciation_minor + amount;
      const newNbv = fa.original_cost_minor - newAccum;
      execute(
        req.db,
        `UPDATE fixed_assets SET accumulated_depreciation_minor = ?, net_book_value_minor = ?,
         status = CASE WHEN ? <= salvage_value_minor THEN 'FULLY_DEPRECIATED' ELSE status END WHERE id = ?`,
        newAccum, newNbv, newNbv, fa.id
      );
      return { deprAmountMinor: amount, accumulatedDepreciationMinor: newAccum, netBookValueMinor: newNbv, journalEntryId: je.id };
    });

    return reply.send(out);
  });

  // ---------------- PARTNERS & PROFIT DISTRIBUTION ----------------
  app.get('/api/partners', { preHandler: requireAuth }, async (req) => {
    const partners = queryAll<Record<string, unknown>>(req.db, `SELECT * FROM partners WHERE is_active = 1 ORDER BY id ASC`);
    return partners.map((p) => {
      const pid = Number(p.id);
      const latestOwnership = queryOne<{ ownership_pct_scaled: number; effective_date: string }>(
        req.db,
        `SELECT ownership_pct_scaled, effective_date FROM partner_ownership_history WHERE partner_id = ? ORDER BY effective_date DESC, id DESC LIMIT 1`,
        pid
      );
      const capSum = queryOne<{ net: number }>(
        req.db,
        `SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0) AS net
         FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id
         WHERE jl.party_type = 'PARTNER' AND jl.party_id = ? AND jl.account_id = ? AND je.status IN ('POSTED', 'REVERSED')`,
        pid, Number(p.capital_account_id)
      );
      const drawSum = queryOne<{ net: number }>(
        req.db,
        `SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS net
         FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id
         WHERE jl.party_type = 'PARTNER' AND jl.party_id = ? AND jl.account_id = ? AND je.status IN ('POSTED', 'REVERSED')`,
        pid, Number(p.drawings_account_id)
      );
      const currentSum = queryOne<{ net: number }>(
        req.db,
        `SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0) AS net
         FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id
         WHERE jl.party_type = 'PARTNER' AND jl.party_id = ? AND jl.account_id = ? AND je.status IN ('POSTED', 'REVERSED')`,
        pid, Number(p.current_account_id)
      );
      const profitPayableSum = queryOne<{ net: number }>(
        req.db,
        `SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0) AS net
         FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id
         WHERE jl.party_type = 'PARTNER' AND jl.party_id = ? AND jl.account_id = ? AND je.status IN ('POSTED', 'REVERSED')`,
        pid, Number(p.profit_payable_account_id)
      );
      return {
        ...p,
        ownership_pct_scaled: latestOwnership?.ownership_pct_scaled ?? 0,
        ownership_effective_date: latestOwnership?.effective_date ?? null,
        capital_minor: capSum?.net ?? 0,
        drawings_minor: drawSum?.net ?? 0,
        current_account_minor: currentSum?.net ?? 0,
        profit_payable_minor: profitPayableSum?.net ?? 0,
      };
    });
  });

  app.post('/api/partners', { preHandler: requirePermission('partners.create') }, async (req, reply) => {
    const schema = z.object({
      name: z.string().min(2),
      phone: z.string().optional(),
      email: z.string().optional(),
      ownershipPct: z.union([z.number(), z.string()]),
      effectiveDate: z.string().optional(),
    });
    const body = schema.parse(req.body);
    const out = withTransaction(req.db, () => {
      const code = `PRT-${Date.now().toString().slice(-5)}`;
      const now = new Date().toISOString();
      const capAcc = getSystemAccountId(req.db, 'PARTNER_CAPITAL');
      const drawAcc = getSystemAccountId(req.db, 'PARTNER_DRAWINGS');
      const curAcc = getSystemAccountId(req.db, 'PARTNER_CURRENT');
      const profAcc = getSystemAccountId(req.db, 'PARTNER_PROFIT_PAYABLE');
      const res = execute(
        req.db,
        `INSERT INTO partners (code, name, phone, email, capital_account_id, drawings_account_id, current_account_id, profit_payable_account_id, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        code, body.name, body.phone ?? null, body.email ?? null, capAcc, drawAcc, curAcc, profAcc, now
      );
      execute(
        req.db,
        `INSERT INTO partner_ownership_history (partner_id, ownership_pct_scaled, effective_date, notes, approved_by, created_at)
         VALUES (?, ?, ?, 'نسبة الشراكة الابتدائية', ?, ?)`,
        res.lastInsertRowid, toScaledPct(body.ownershipPct), body.effectiveDate ?? todayInTimezone(), req.authUser!.id, now
      );
      return { id: res.lastInsertRowid, code };
    });
    return reply.code(201).send(out);
  });

  app.post('/api/partners/:id/ownership', { preHandler: requirePermission('partners.edit') }, async (req) => {
    const partnerId = Number((req.params as { id: string }).id);
    const schema = z.object({ ownershipPct: z.union([z.number(), z.string()]), effectiveDate: z.string(), notes: z.string().optional() });
    const body = schema.parse(req.body);
    execute(
      req.db,
      `INSERT INTO partner_ownership_history (partner_id, ownership_pct_scaled, effective_date, notes, approved_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      partnerId, toScaledPct(body.ownershipPct), body.effectiveDate, body.notes ?? null, req.authUser!.id, new Date().toISOString()
    );
    return { ok: true };
  });

  app.get('/api/partners/:id/statement', { preHandler: requireAuth }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const partner = queryOne(req.db, `SELECT * FROM partners WHERE id = ?`, id);
    const ledger = getPartySubledgerStatement(req.db, 'PARTNER', id);
    const ownershipHistory = queryAll(req.db, `SELECT * FROM partner_ownership_history WHERE partner_id = ? ORDER BY effective_date DESC, id DESC`, id);
    return { partner, ledger, ownershipHistory };
  });

  app.get('/api/partner-transactions', { preHandler: requireAuth }, async (req) => {
    return queryAll(
      req.db,
      `SELECT pt.*, p.name AS partner_name, t.name AS treasury_name
       FROM partner_transactions pt
       JOIN partners p ON p.id = pt.partner_id
       JOIN treasuries t ON t.id = pt.treasury_id
       ORDER BY pt.id DESC`
    );
  });

  app.post('/api/partner-transactions', { preHandler: requirePermission('partners.post') }, async (req, reply) => {
    const schema = z.object({
      partnerId: z.number().int().positive(),
      txType: z.enum(['CAPITAL_CONTRIBUTION', 'CAPITAL_REDUCTION', 'DRAWING', 'CURRENT_DEPOSIT', 'CURRENT_WITHDRAWAL', 'PROFIT_PAYOUT']),
      txDate: z.string().optional(),
      amount: z.union([z.number(), z.string()]),
      treasuryId: z.number().int().positive(),
      notes: z.string().optional(),
    });
    const body = schema.parse(req.body);
    const amtMinor = toMinor(body.amount);
    if (amtMinor <= 0) return reply.code(400).send({ error: 'المبلغ يجب أن يكون أكبر من صفر' });

    const out = withTransaction(req.db, () => {
      const tDate = body.txDate ?? todayInTimezone();
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'PARTNER_TX', tDate);
      const partner = queryOne<{
        id: number;
        name: string;
        capital_account_id: number;
        drawings_account_id: number;
        current_account_id: number;
        profit_payable_account_id: number;
      }>(req.db, `SELECT * FROM partners WHERE id = ?`, body.partnerId)!;
      const tr = queryOne<{ id: number; account_id: number }>(req.db, `SELECT id, account_id FROM treasuries WHERE id = ?`, body.treasuryId)!;

      const isInflow = body.txType === 'CAPITAL_CONTRIBUTION' || body.txType === 'CURRENT_DEPOSIT';
      let partnerAccId = partner.current_account_id;
      if (body.txType === 'CAPITAL_CONTRIBUTION' || body.txType === 'CAPITAL_REDUCTION') partnerAccId = partner.capital_account_id;
      if (body.txType === 'DRAWING') partnerAccId = partner.drawings_account_id;
      if (body.txType === 'PROFIT_PAYOUT') partnerAccId = partner.profit_payable_account_id;

      const je = createJournalEntry(req.db, {
        branchId: req.authUser!.branchId,
        entryDate: tDate,
        entryType: 'AUTO',
        sourceDocType: 'PARTNER_TX',
        description: `حركة شريك (${body.txType}) - ${partner.name} (${docNo})`,
        createdBy: req.authUser!.id,
        lines: isInflow
          ? [
              { accountId: tr.account_id, debitMinor: amtMinor, description: `توريد من الشريك ${partner.name}` },
              { accountId: partnerAccId, partyType: 'PARTNER', partyId: partner.id, creditMinor: amtMinor, description: body.notes ?? body.txType },
            ]
          : [
              { accountId: partnerAccId, partyType: 'PARTNER', partyId: partner.id, debitMinor: amtMinor, description: body.notes ?? body.txType },
              { accountId: tr.account_id, creditMinor: amtMinor, description: `صرف للشريك ${partner.name}` },
            ],
      });

      execute(
        req.db,
        `UPDATE treasuries SET current_balance_minor = current_balance_minor + ? WHERE id = ?`,
        isInflow ? amtMinor : -amtMinor,
        tr.id
      );

      const res = execute(
        req.db,
        `INSERT INTO partner_transactions (doc_no, branch_id, partner_id, tx_type, tx_date, amount_minor, treasury_id, journal_entry_id, notes, status, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?)`,
        docNo, req.authUser!.branchId, partner.id, body.txType, tDate, amtMinor, tr.id, je.id, body.notes ?? null, req.authUser!.id, new Date().toISOString()
      );
      return { id: res.lastInsertRowid, docNo, journalEntryId: je.id };
    });

    return reply.code(201).send(out);
  });

  // Profit Distribution after true P&L calculation (NEVER using Treasury Cash balance!)
  app.get('/api/profit-distributions', { preHandler: requireAuth }, async (req) => {
    const rows = queryAll<Record<string, unknown>>(req.db, `SELECT * FROM profit_distributions ORDER BY id DESC`);
    return rows.map((r) => ({
      ...r,
      lines: queryAll(
        req.db,
        `SELECT pdl.*, p.name AS partner_name FROM profit_distribution_lines pdl JOIN partners p ON p.id = pdl.partner_id WHERE pdl.profit_distribution_id = ?`,
        Number(r.id)
      ),
    }));
  });

  app.post('/api/profit-distributions', { preHandler: requirePermission('partners.post') }, async (req, reply) => {
    const schema = z.object({
      fiscalYearId: z.number().int().positive(),
      distributionDate: z.string().optional(),
      distributeRatioPct: z.union([z.number(), z.string()]).default(100),
      approveAndPost: z.boolean().default(true),
    });
    const body = schema.parse(req.body);

    const out = withTransaction(req.db, () => {
      const dDate = body.distributionDate ?? todayInTimezone();
      const fy = queryOne<{ id: number; start_date: string; end_date: string }>(
        req.db,
        `SELECT id, start_date, end_date FROM fiscal_years WHERE id = ?`,
        body.fiscalYearId
      );
      if (!fy) throw new Error('السنة المالية غير موجودة');

      const pnl = getIncomeStatement(req.db, { fromDate: fy.start_date, toDate: fy.end_date });
      if (pnl.netProfitMinor <= 0) {
        throw new Error(`صافي الربح المحقق للفترة (${pnl.netProfitMinor / 10000}) لا يسمح بتوزيع أرباح`);
      }

      // Fetch active partners & ownership % effective as of distributionDate
      const partners = queryAll<{ id: number; name: string; profit_payable_account_id: number }>(
        req.db,
        `SELECT id, name, profit_payable_account_id FROM partners WHERE is_active = 1`
      );
      if (partners.length === 0) throw new Error('لا يوجد شركاء مسجلون للتوزيع');

      const shares = partners.map((p) => {
        const ow = queryOne<{ ownership_pct_scaled: number }>(
          req.db,
          `SELECT ownership_pct_scaled FROM partner_ownership_history
           WHERE partner_id = ? AND effective_date <= ?
           ORDER BY effective_date DESC, id DESC LIMIT 1`,
          p.id, dDate
        );
        return { ...p, pctScaled: ow?.ownership_pct_scaled ?? 0 };
      });
      const totalPct = shares.reduce((s, x) => s + x.pctScaled, 0);
      if (totalPct !== 1_000_000) {
        throw new Error(`مجموع نسب الشركاء بتاريخ ${dDate} يساوي ${(totalPct / 10000).toFixed(2)}% ويجب أن يساوي 100% تمامًا`);
      }

      const ratio = toScaledPct(body.distributeRatioPct);
      const distributableMinor = Math.round((pnl.netProfitMinor * ratio) / 1_000_000);
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'PROFIT_DISTRIBUTION', dDate);
      const now = new Date().toISOString();

      let closingJeId: number | null = null;
      let distJeId: number | null = null;
      const plAccountId = getSystemAccountId(req.db, 'CURRENT_YEAR_PL');

      if (body.approveAndPost) {
        // 1. Close Revenue, COGS, Production Cost, Expense accounts into 3105 Current Year P&L
        const closingLines: Array<{ accountId: number; debitMinor?: number; creditMinor?: number; description?: string }> = [];
        for (const r of pnl.revenues) {
          const bal = r.creditTotalMinor - r.debitTotalMinor;
          if (bal > 0) closingLines.push({ accountId: r.accountId, debitMinor: bal, description: `إقفال إيراد ${r.nameAr}` });
          else if (bal < 0) closingLines.push({ accountId: r.accountId, creditMinor: -bal, description: `إقفال مقابل إيراد ${r.nameAr}` });
        }
        for (const c of [...pnl.cogsAndProd, ...pnl.expenses]) {
          const bal = c.debitTotalMinor - c.creditTotalMinor;
          if (bal > 0) closingLines.push({ accountId: c.accountId, creditMinor: bal, description: `إقفال تكلفة/مصروف ${c.nameAr}` });
          else if (bal < 0) closingLines.push({ accountId: c.accountId, debitMinor: -bal, description: `إقفال رصيد مستوعب ${c.nameAr}` });
        }
        closingLines.push({
          accountId: plAccountId,
          creditMinor: pnl.netProfitMinor,
          description: `ترحيل صافي ربح العام القابل للتوزيع`,
        });

        closingJeId = createJournalEntry(req.db, {
          branchId: req.authUser!.branchId,
          entryDate: dDate,
          entryType: 'CLOSING',
          sourceDocType: 'PROFIT_DISTRIBUTION',
          description: `قيد إقفال الأرباح والخسائر (${docNo})`,
          createdBy: req.authUser!.id,
          lines: closingLines,
        }).id;

        // 2. Distribute from 3105 -> Partner Profit Payable (2105) + Retained Earnings (3104) if any retained
        const distLines: Array<{
          accountId: number;
          partyType?: 'PARTNER';
          partyId?: number;
          debitMinor?: number;
          creditMinor?: number;
          description?: string;
        }> = [
          { accountId: plAccountId, debitMinor: pnl.netProfitMinor, description: `توزيع صافي ربح العام ${docNo}` },
        ];
        let allocatedSum = 0;
        const partnerEntitlements: Array<{ partnerId: number; pctScaled: number; amountMinor: number }> = [];
        shares.forEach((sh, idx) => {
          const amt =
            idx === shares.length - 1
              ? distributableMinor - allocatedSum
              : Math.round((distributableMinor * sh.pctScaled) / 1_000_000);
          allocatedSum += amt;
          partnerEntitlements.push({ partnerId: sh.id, pctScaled: sh.pctScaled, amountMinor: amt });
          if (amt > 0) {
            distLines.push({
              accountId: sh.profit_payable_account_id,
              partyType: 'PARTNER',
              partyId: sh.id,
              creditMinor: amt,
              description: `حصة الشريك ${sh.name} من الأرباح المعتمدة`,
            });
          }
        });
        const retained = pnl.netProfitMinor - distributableMinor;
        if (retained > 0) {
          distLines.push({
            accountId: getSystemAccountId(req.db, 'RETAINED_EARNINGS'),
            creditMinor: retained,
            description: `أرباح محتجزة ${docNo}`,
          });
        }

        distJeId = createJournalEntry(req.db, {
          branchId: req.authUser!.branchId,
          entryDate: dDate,
          entryType: 'CLOSING',
          sourceDocType: 'PROFIT_DISTRIBUTION',
          description: `قيد توزيع الأرباح المعتمد (${docNo})`,
          createdBy: req.authUser!.id,
          lines: distLines,
        }).id;

        const pdRes = execute(
          req.db,
          `INSERT INTO profit_distributions (
            doc_no, branch_id, fiscal_year_id, distribution_date, total_revenue_minor,
            total_cogs_minor, total_expenses_minor, net_closed_profit_minor, distributed_amount_minor,
            status, closing_journal_id, distribution_journal_id, approved_by, approved_at, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?, ?, ?, ?, ?)`,
          docNo, req.authUser!.branchId, body.fiscalYearId, dDate, pnl.netRevenueMinor,
          pnl.totalCogsMinor, pnl.totalExpensesMinor, pnl.netProfitMinor, distributableMinor,
          closingJeId, distJeId, req.authUser!.id, now, req.authUser!.id, now
        );

        for (const pe of partnerEntitlements) {
          execute(
            req.db,
            `INSERT INTO profit_distribution_lines (profit_distribution_id, partner_id, ownership_pct_scaled, entitled_amount_minor)
             VALUES (?, ?, ?, ?)`,
            pdRes.lastInsertRowid, pe.partnerId, pe.pctScaled, pe.amountMinor
          );
        }

        writeAuditLog(req.db, {
          userId: req.authUser!.id,
          action: 'POST_PROFIT_DISTRIBUTION',
          entityType: 'PROFIT_DISTRIBUTION',
          entityId: pdRes.lastInsertRowid,
          docNo,
          newValues: { netProfitMinor: pnl.netProfitMinor, distributableMinor },
          severity: 'CRITICAL',
        });

        return {
          id: pdRes.lastInsertRowid,
          docNo,
          netClosedProfitMinor: pnl.netProfitMinor,
          distributedAmountMinor: distributableMinor,
          closingJeId,
          distJeId,
        };
      }
      return { docNo, netClosedProfitMinor: pnl.netProfitMinor, distributedAmountMinor: distributableMinor };
    });

    return reply.code(201).send(out);
  });
}
