import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { toMinor, todayInTimezone } from '@print-master/shared';
import { writeAuditLog } from '../../core/audit.js';
import { executeIdempotent } from '../../core/idempotency.js';
import { requireAuth, requirePermission } from '../../core/security.js';
import { allocateDocNo } from '../../core/sequences.js';
import { execute, queryAll, queryOne, withTransaction } from '../../db/connection.js';
import { createJournalEntry, getSystemAccountId } from '../../engines/accounting.engine.js';
import { evaluateCommissionForReceipt } from '../../engines/commissions.engine.js';

export async function treasuryRoutes(app: FastifyInstance): Promise<void> {
  // ---------------- TREASURIES & BANKS ----------------
  app.get('/api/treasuries', { preHandler: requireAuth }, async (req) => {
    return queryAll(
      req.db,
      `SELECT t.*, a.code AS account_code, a.name_ar AS account_name, b.name AS branch_name
       FROM treasuries t
       JOIN accounts a ON a.id = t.account_id
       JOIN branches b ON b.id = t.branch_id
       WHERE t.is_active = 1
       ORDER BY t.id ASC`
    );
  });

  app.post('/api/treasuries', { preHandler: requirePermission('treasuries.create') }, async (req, reply) => {
    const schema = z.object({
      name: z.string().min(2),
      treasuryType: z.enum(['CASH_SAFE', 'BANK_ACCOUNT', 'E_WALLET']),
      bankName: z.string().optional(),
      accountNumber: z.string().optional(),
      iban: z.string().optional(),
      accountId: z.number().int().positive().optional(),
    });
    const body = schema.parse(req.body);
    const out = withTransaction(req.db, () => {
      const code = `TR-${Date.now().toString().slice(-5)}`;
      let accountId = body.accountId;
      if (!accountId) {
        const parentCode = body.treasuryType === 'CASH_SAFE' ? '1101' : '1102';
        const parent = queryOne<{ id: number; level: number }>(req.db, `SELECT id, level FROM accounts WHERE code = ?`, parentCode);
        let seq = (queryOne<{ cnt: number }>(req.db, `SELECT COUNT(*) AS cnt FROM accounts WHERE parent_id = ?`, parent?.id ?? 0)?.cnt ?? 0) + 1;
        let accCode = `${parentCode}${String(seq).padStart(2, '0')}`;
        while (queryOne(req.db, `SELECT id FROM accounts WHERE code = ?`, accCode)) {
          seq++;
          accCode = `${parentCode}${String(seq).padStart(2, '0')}`;
        }
        const accRes = execute(
          req.db,
          `INSERT INTO accounts (
            code, name_ar, name_en, parent_id, level, account_type, normal_balance,
            is_postable, is_system, allow_manual_entry, branch_id, is_active, created_at
          ) VALUES (?, ?, ?, ?, ?, 'ASSET', 'DEBIT', 1, 0, 1, ?, 1, ?)`,
          accCode, body.name, body.name, parent?.id ?? null, (parent?.level ?? 3) + 1, req.authUser!.branchId, new Date().toISOString()
        );
        accountId = accRes.lastInsertRowid;
      }
      const res = execute(
        req.db,
        `INSERT INTO treasuries (
          code, name, treasury_type, branch_id, account_id, bank_name, account_number, iban,
          opening_balance_minor, current_balance_minor, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 1, ?)`,
        code, body.name, body.treasuryType, req.authUser!.branchId, accountId,
        body.bankName ?? null, body.accountNumber ?? null, body.iban ?? null, new Date().toISOString()
      );
      return { id: res.lastInsertRowid, code, accountId };
    });
    return reply.code(201).send(out);
  });

  // ---------------- RECEIPT VOUCHERS & REP CUSTODY ----------------
  app.get('/api/receipt-vouchers', { preHandler: requireAuth }, async (req) => {
    const u = req.authUser!;
    const q = req.query as { custodyStatus?: string; salesRepId?: string; customerId?: string };
    const conds = ['1=1'];
    const params: Array<string | number> = [];
    if (u.roleCode === 'SALES_REP' && u.salesRepId) {
      conds.push(`rv.sales_rep_id = ?`);
      params.push(u.salesRepId);
    } else if (q.salesRepId) {
      conds.push(`rv.sales_rep_id = ?`);
      params.push(Number(q.salesRepId));
    }
    if (q.custodyStatus) {
      conds.push(`rv.custody_status = ?`);
      params.push(q.custodyStatus);
    }
    if (q.customerId) {
      conds.push(`rv.customer_id = ?`);
      params.push(Number(q.customerId));
    }
    return queryAll(
      req.db,
      `SELECT rv.*, c.name AS customer_name, sr.name AS sales_rep_name,
              t.name AS treasury_name, si.doc_no AS invoice_doc_no, u.full_name AS created_by_name
       FROM receipt_vouchers rv
       JOIN customers c ON c.id = rv.customer_id
       LEFT JOIN sales_reps sr ON sr.id = rv.sales_rep_id
       LEFT JOIN treasuries t ON t.id = rv.treasury_id
       LEFT JOIN sales_invoices si ON si.id = rv.sales_invoice_id
       JOIN users u ON u.id = rv.created_by
       WHERE ${conds.join(' AND ')}
       ORDER BY rv.id DESC`,
      ...params
    );
  });

  app.post('/api/receipt-vouchers', { preHandler: requirePermission('collections.create') }, async (req, reply) => {
    const schema = z.object({
      receiptDate: z.string().optional(),
      customerId: z.number().int().positive(),
      salesRepId: z.number().int().positive().nullable().optional(),
      salesInvoiceId: z.number().int().positive().nullable().optional(),
      amount: z.union([z.number(), z.string()]),
      paymentMethod: z.enum(['CASH', 'BANK_TRANSFER', 'CHEQUE', 'ELECTRONIC']).default('CASH'),
      allocationType: z.enum(['FULL', 'PARTIAL', 'ON_ACCOUNT']).default('PARTIAL'),
      targetType: z.enum(['REP_CUSTODY', 'TREASURY_DIRECT']).default('REP_CUSTODY'),
      treasuryId: z.number().int().positive().nullable().optional(),
      chequeNo: z.string().optional(),
      chequeBank: z.string().optional(),
      chequeDueDate: z.string().optional(),
      description: z.string().optional(),
    });
    const body = schema.parse(req.body);
    const amountMinor = toMinor(body.amount);
    if (amountMinor <= 0) return reply.code(400).send({ error: 'يجب أن يكون مبلغ التحصيل أكبر من صفر' });

    const u = req.authUser!;
    const effectiveRepId = body.salesRepId ?? (u.roleCode === 'SALES_REP' ? u.salesRepId : null);

    if (body.targetType === 'REP_CUSTODY' && !effectiveRepId) {
      return reply.code(400).send({ error: 'يجب تحديد المندوب عند التحصيل في عهدة المندوب' });
    }
    if (body.targetType === 'TREASURY_DIRECT' && !body.treasuryId) {
      return reply.code(400).send({ error: 'يجب تحديد الخزينة أو البنك عند التحصيل المباشر' });
    }

    const res = executeIdempotent(req.db, req, reply, () => {
      return withTransaction(req.db, () => {
        const rDate = body.receiptDate ?? todayInTimezone();
        const { docNo } = allocateDocNo(req.db, u.branchId, 'RECEIPT_VOUCHER', rDate);
        const now = new Date().toISOString();

        // Cheque handling if cheque method
        let chequeId: number | null = null;
        if (body.paymentMethod === 'CHEQUE') {
          const chRes = execute(
            req.db,
            `INSERT INTO cheques (cheque_no, direction, bank_name, issue_date, due_date, amount_minor, party_type, party_id, treasury_id, status, created_by, created_at)
             VALUES (?, 'INCOMING', ?, ?, ?, ?, 'CUSTOMER', ?, ?, 'RECEIVED', ?, ?)`,
            body.chequeNo || docNo,
            body.chequeBank || 'غير محدد',
            rDate,
            body.chequeDueDate || rDate,
            amountMinor,
            body.customerId,
            body.treasuryId ?? null,
            u.id,
            now
          );
          chequeId = chRes.lastInsertRowid;
        }

        const arAcc = getSystemAccountId(req.db, 'AR_CONTROL');
        let debitAccId: number;
        let custodyStatus: 'HELD_BY_REP' | 'DIRECT_DEPOSITED';
        let treasuryIdToStore: number | null = null;

        if (body.targetType === 'REP_CUSTODY') {
          // STRICT RULE: Debit Rep Custody (1105), NEVER increase Treasury balance here!
          debitAccId = getSystemAccountId(req.db, 'REP_CUSTODY');
          custodyStatus = 'HELD_BY_REP';
        } else {
          const tr = queryOne<{ id: number; account_id: number }>(
            req.db,
            `SELECT id, account_id FROM treasuries WHERE id = ?`,
            body.treasuryId!
          );
          if (!tr) throw new Error('الخزينة أو البنك غير موجود');
          debitAccId = body.paymentMethod === 'CHEQUE' ? getSystemAccountId(req.db, 'CHEQUES_RECEIVABLE') : tr.account_id;
          custodyStatus = 'DIRECT_DEPOSITED';
          treasuryIdToStore = tr.id;
          if (body.paymentMethod !== 'CHEQUE') {
            execute(req.db, `UPDATE treasuries SET current_balance_minor = current_balance_minor + ? WHERE id = ?`, amountMinor, tr.id);
          }
        }

        const je = createJournalEntry(req.db, {
          branchId: u.branchId,
          entryDate: rDate,
          entryType: 'AUTO',
          sourceDocType: 'RECEIPT_VOUCHER',
          description: body.description || `سند قبض ${docNo} (${body.targetType === 'REP_CUSTODY' ? 'عهدة مندوب' : 'توريد مباشر'})`,
          createdBy: u.id,
          lines: [
            {
              accountId: debitAccId,
              partyType: body.targetType === 'REP_CUSTODY' ? 'SALES_REP' : undefined,
              partyId: body.targetType === 'REP_CUSTODY' ? effectiveRepId! : undefined,
              debitMinor: amountMinor,
              description: body.targetType === 'REP_CUSTODY' ? `عهدة تحصيل مندوب ${docNo}` : `إيداع خزينة/بنك ${docNo}`,
            },
            {
              accountId: arAcc,
              partyType: 'CUSTOMER',
              partyId: body.customerId,
              creditMinor: amountMinor,
              description: `تحصيل من العميل بسند ${docNo}`,
            },
          ],
        });

        const rvRes = execute(
          req.db,
          `INSERT INTO receipt_vouchers (
            doc_no, branch_id, receipt_date, customer_id, sales_rep_id, sales_invoice_id,
            amount_minor, payment_method, allocation_type, target_type, treasury_id,
            custody_status, cheque_id, journal_entry_id, description, status, created_by, approved_by, posted_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?, ?, ?)`,
          docNo, u.branchId, rDate, body.customerId, effectiveRepId, body.salesInvoiceId ?? null,
          amountMinor, body.paymentMethod, body.allocationType, body.targetType, treasuryIdToStore,
          custodyStatus, chequeId, je.id, body.description ?? null, u.id, u.id, now, now
        );

        const rvId = rvRes.lastInsertRowid;

        if (body.salesInvoiceId) {
          const inv = queryOne<{ remaining_minor: number }>(
            req.db,
            `SELECT remaining_minor FROM sales_invoices WHERE id = ?`,
            body.salesInvoiceId
          );
          if (inv) {
            const alloc = Math.min(amountMinor, inv.remaining_minor);
            if (alloc > 0) {
              execute(
                req.db,
                `INSERT INTO receipt_invoice_allocations (receipt_voucher_id, sales_invoice_id, allocated_minor) VALUES (?, ?, ?)`,
                rvId, body.salesInvoiceId, alloc
              );
              execute(
                req.db,
                `UPDATE sales_invoices SET paid_minor = paid_minor + ?, remaining_minor = remaining_minor - ? WHERE id = ?`,
                alloc, alloc, body.salesInvoiceId
              );
            }
          }
        }

        // Trigger collection-based commission calculation
        evaluateCommissionForReceipt(req.db, rvId);

        writeAuditLog(req.db, {
          userId: u.id,
          action: 'CREATE_RECEIPT_VOUCHER',
          entityType: 'RECEIPT_VOUCHER',
          entityId: rvId,
          docNo,
          newValues: { amountMinor, targetType: body.targetType, custodyStatus },
        });

        return {
          status: 201,
          body: { id: rvId, docNo, custodyStatus, amountMinor, journalEntryId: je.id },
        };
      });
    });

    if (res) return reply.send(res);
  });

  // ---------------- REP CUSTODY HANDOVER TO TREASURY ----------------
  app.get('/api/custody-handovers', { preHandler: requireAuth }, async (req) => {
    const rows = queryAll<Record<string, unknown>>(
      req.db,
      `SELECT h.*, sr.name AS sales_rep_name, t.name AS treasury_name
       FROM rep_custody_handovers h
       JOIN sales_reps sr ON sr.id = h.sales_rep_id
       JOIN treasuries t ON t.id = h.treasury_id
       ORDER BY h.id DESC`
    );
    return rows.map((h) => ({
      ...h,
      items: queryAll(
        req.db,
        `SELECT hi.*, rv.doc_no AS receipt_doc_no, rv.receipt_date, c.name AS customer_name
         FROM rep_custody_handover_items hi
         JOIN receipt_vouchers rv ON rv.id = hi.receipt_voucher_id
         JOIN customers c ON c.id = rv.customer_id
         WHERE hi.handover_id = ?`,
        Number(h.id)
      ),
    }));
  });

  app.post('/api/custody-handovers', { preHandler: requirePermission('collections.post') }, async (req, reply) => {
    const schema = z.object({
      handoverDate: z.string().optional(),
      salesRepId: z.number().int().positive(),
      treasuryId: z.number().int().positive(),
      receiptVoucherIds: z.array(z.number().int().positive()).min(1),
      amountVerified: z.union([z.number(), z.string()]).optional(),
      notes: z.string().optional(),
    });
    const body = schema.parse(req.body);

    const out = withTransaction(req.db, () => {
      const hDate = body.handoverDate ?? todayInTimezone();
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'CUSTODY_HANDOVER', hDate);
      const now = new Date().toISOString();

      const tr = queryOne<{ id: number; account_id: number; name: string }>(
        req.db,
        `SELECT id, account_id, name FROM treasuries WHERE id = ?`,
        body.treasuryId
      );
      if (!tr) throw new Error('الخزينة المستلمة غير موجودة');

      const receipts: Array<{ id: number; doc_no: string; amount_minor: number; custody_status: string; sales_rep_id: number }> = [];
      let claimedTotal = 0;
      for (const rvId of body.receiptVoucherIds) {
        const rv = queryOne<{ id: number; doc_no: string; amount_minor: number; custody_status: string; sales_rep_id: number; status: string }>(
          req.db,
          `SELECT id, doc_no, amount_minor, custody_status, sales_rep_id, status FROM receipt_vouchers WHERE id = ?`,
          rvId
        );
        if (!rv || rv.status !== 'POSTED') throw new Error(`سند القبض #${rvId} غير موجود أو غير مرحل`);
        if (rv.sales_rep_id !== body.salesRepId) throw new Error(`السند ${rv.doc_no} لا يخص هذا المندوب`);
        if (rv.custody_status !== 'HELD_BY_REP') {
          throw new Error(`السند ${rv.doc_no} تم توريده مسبقًا أو ليس في عهدة المندوب`);
        }
        receipts.push(rv);
        claimedTotal += rv.amount_minor;
      }

      const verifiedMinor = body.amountVerified !== undefined ? toMinor(body.amountVerified) : claimedTotal;
      const varianceMinor = verifiedMinor - claimedTotal;
      const custodyAcc = getSystemAccountId(req.db, 'REP_CUSTODY');
      const varianceAcc = getSystemAccountId(req.db, 'TREASURY_VARIANCE');

      const jeLines: Array<{
        accountId: number;
        partyType?: 'SALES_REP';
        partyId?: number;
        debitMinor?: number;
        creditMinor?: number;
        description?: string;
      }> = [
        {
          accountId: tr.account_id,
          debitMinor: verifiedMinor,
          description: `استلام عهدة مندوب بسند ${docNo}`,
        },
        {
          accountId: custodyAcc,
          partyType: 'SALES_REP',
          partyId: body.salesRepId,
          creditMinor: claimedTotal,
          description: `إخلاء عهدة المندوب بسند ${docNo}`,
        },
      ];
      if (varianceMinor < 0) {
        jeLines.push({
          accountId: varianceAcc,
          debitMinor: -varianceMinor,
          description: `عجز توريد عهدة مندوب ${docNo}`,
        });
      } else if (varianceMinor > 0) {
        jeLines.push({
          accountId: varianceAcc,
          creditMinor: varianceMinor,
          description: `زيادة توريد عهدة مندوب ${docNo}`,
        });
      }

      const je = createJournalEntry(req.db, {
        branchId: req.authUser!.branchId,
        entryDate: hDate,
        entryType: 'AUTO',
        sourceDocType: 'CUSTODY_HANDOVER',
        description: `سند تسليم عهدة مندوب للخزينة ${docNo}`,
        createdBy: req.authUser!.id,
        lines: jeLines,
      });

      const status = varianceMinor === 0 ? 'APPROVED_MATCHED' : 'DISCREPANCY';
      const hRes = execute(
        req.db,
        `INSERT INTO rep_custody_handovers (
          doc_no, branch_id, handover_date, sales_rep_id, treasury_id,
          amount_claimed_minor, amount_verified_minor, variance_minor,
          status, journal_entry_id, received_by, approved_by, approved_at, notes, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        docNo, req.authUser!.branchId, hDate, body.salesRepId, body.treasuryId,
        claimedTotal, verifiedMinor, varianceMinor, status, je.id,
        req.authUser!.id, req.authUser!.id, now, body.notes ?? null, req.authUser!.id, now
      );

      for (const rv of receipts) {
        execute(
          req.db,
          `INSERT INTO rep_custody_handover_items (handover_id, receipt_voucher_id, amount_minor) VALUES (?, ?, ?)`,
          hRes.lastInsertRowid, rv.id, rv.amount_minor
        );
        execute(
          req.db,
          `UPDATE receipt_vouchers SET custody_status = 'DEPOSITED_APPROVED', treasury_id = ? WHERE id = ?`,
          body.treasuryId, rv.id
        );
      }

      // NOW increase the Treasury actual balance!
      execute(
        req.db,
        `UPDATE treasuries SET current_balance_minor = current_balance_minor + ? WHERE id = ?`,
        verifiedMinor,
        body.treasuryId
      );

      writeAuditLog(req.db, {
        userId: req.authUser!.id,
        action: 'APPROVE_CUSTODY_HANDOVER',
        entityType: 'CUSTODY_HANDOVER',
        entityId: hRes.lastInsertRowid,
        docNo,
        newValues: { claimedTotal, verifiedMinor, varianceMinor, status },
        severity: varianceMinor !== 0 ? 'CRITICAL' : 'INFO',
      });

      return {
        id: hRes.lastInsertRowid,
        docNo,
        status,
        claimedMinor: claimedTotal,
        verifiedMinor,
        varianceMinor,
        journalEntryId: je.id,
      };
    });

    return reply.code(201).send(out);
  });

  app.get('/api/custody-report', { preHandler: requireAuth }, async (req) => {
    return queryAll(
      req.db,
      `SELECT sr.id, sr.code, sr.name,
              COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.sales_rep_id = sr.id AND rv.status = 'POSTED'), 0) AS total_collected_minor,
              COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.sales_rep_id = sr.id AND rv.status = 'POSTED' AND rv.custody_status = 'HELD_BY_REP'), 0) AS unhanded_minor,
              COALESCE((SELECT SUM(rv.amount_minor) FROM receipt_vouchers rv WHERE rv.sales_rep_id = sr.id AND rv.status = 'POSTED' AND rv.custody_status IN ('DEPOSITED_APPROVED', 'DIRECT_DEPOSITED')), 0) AS deposited_minor,
              COALESCE((SELECT SUM(h.variance_minor) FROM rep_custody_handovers h WHERE h.sales_rep_id = sr.id), 0) AS variance_minor
       FROM sales_reps sr ORDER BY sr.id ASC`
    );
  });

  // ---------------- PAYMENT VOUCHERS, TRANSFERS, COUNTS, BANK RECON & CHEQUES ----------------
  app.get('/api/payment-vouchers', { preHandler: requireAuth }, async (req) => {
    return queryAll(
      req.db,
      `SELECT pv.*, t.name AS treasury_name, s.name AS supplier_name, a.name_ar AS expense_account_name
       FROM payment_vouchers pv
       JOIN treasuries t ON t.id = pv.treasury_id
       LEFT JOIN suppliers s ON pv.payee_type = 'SUPPLIER' AND s.id = pv.payee_id
       LEFT JOIN accounts a ON a.id = pv.expense_account_id
       ORDER BY pv.id DESC`
    );
  });

  app.post('/api/payment-vouchers', { preHandler: requirePermission('treasuries.post') }, async (req, reply) => {
    const schema = z.object({
      paymentDate: z.string().optional(),
      payeeType: z.enum(['SUPPLIER', 'EXPENSE', 'REP_COMMISSION', 'PARTNER', 'OTHER']),
      payeeId: z.number().int().positive().nullable().optional(),
      purchaseInvoiceId: z.number().int().positive().nullable().optional(),
      treasuryId: z.number().int().positive(),
      amount: z.union([z.number(), z.string()]),
      paymentMethod: z.enum(['CASH', 'BANK_TRANSFER', 'CHEQUE', 'ELECTRONIC']).default('CASH'),
      costCenterId: z.number().int().positive().nullable().optional(),
      expenseAccountId: z.number().int().positive().nullable().optional(),
      description: z.string().min(2),
    });
    const body = schema.parse(req.body);
    const amountMinor = toMinor(body.amount);
    if (amountMinor <= 0) return reply.code(400).send({ error: 'يجب أن يكون مبلغ الصرف أكبر من صفر' });

    const out = withTransaction(req.db, () => {
      const pDate = body.paymentDate ?? todayInTimezone();
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'PAYMENT_VOUCHER', pDate);
      const now = new Date().toISOString();

      const tr = queryOne<{ id: number; account_id: number }>(req.db, `SELECT id, account_id FROM treasuries WHERE id = ?`, body.treasuryId);
      if (!tr) throw new Error('الخزينة غير موجودة');

      let debitAccountId: number;
      let partyType: 'SUPPLIER' | 'SALES_REP' | 'PARTNER' | undefined;
      let partyId: number | undefined;

      if (body.payeeType === 'SUPPLIER') {
        debitAccountId = getSystemAccountId(req.db, 'AP_CONTROL');
        partyType = 'SUPPLIER';
        partyId = body.payeeId ?? undefined;
      } else if (body.payeeType === 'REP_COMMISSION') {
        debitAccountId = getSystemAccountId(req.db, 'COMMISSION_PAYABLE');
        partyType = 'SALES_REP';
        partyId = body.payeeId ?? undefined;
      } else if (body.payeeType === 'PARTNER') {
        debitAccountId = getSystemAccountId(req.db, 'PARTNER_CURRENT');
        partyType = 'PARTNER';
        partyId = body.payeeId ?? undefined;
      } else {
        debitAccountId = body.expenseAccountId ?? getSystemAccountId(req.db, 'ADMIN_EXPENSE');
      }

      const je = createJournalEntry(req.db, {
        branchId: req.authUser!.branchId,
        entryDate: pDate,
        entryType: 'AUTO',
        sourceDocType: 'PAYMENT_VOUCHER',
        description: `${body.description} (${docNo})`,
        createdBy: req.authUser!.id,
        lines: [
          {
            accountId: debitAccountId,
            costCenterId: body.costCenterId ?? null,
            partyType,
            partyId,
            debitMinor: amountMinor,
            description: body.description,
          },
          {
            accountId: tr.account_id,
            creditMinor: amountMinor,
            description: `صرف من الخزينة/البنك (${docNo})`,
          },
        ],
      });

      const pvRes = execute(
        req.db,
        `INSERT INTO payment_vouchers (
          doc_no, branch_id, payment_date, payee_type, payee_id, purchase_invoice_id,
          treasury_id, amount_minor, payment_method, cost_center_id, expense_account_id,
          journal_entry_id, description, status, created_by, approved_by, posted_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?, ?, ?)`,
        docNo, req.authUser!.branchId, pDate, body.payeeType, body.payeeId ?? null,
        body.purchaseInvoiceId ?? null, body.treasuryId, amountMinor, body.paymentMethod,
        body.costCenterId ?? null, debitAccountId, je.id, body.description,
        req.authUser!.id, req.authUser!.id, now, now
      );

      execute(req.db, `UPDATE treasuries SET current_balance_minor = current_balance_minor - ? WHERE id = ?`, amountMinor, body.treasuryId);
      if (body.purchaseInvoiceId) {
        execute(
          req.db,
          `UPDATE purchase_invoices SET paid_minor = paid_minor + ?, remaining_minor = MAX(0, remaining_minor - ?) WHERE id = ?`,
          amountMinor, amountMinor, body.purchaseInvoiceId
        );
      }

      return { id: pvRes.lastInsertRowid, docNo, journalEntryId: je.id };
    });

    return reply.code(201).send(out);
  });

  // Direct Cash / Treasury Receipt (استلام نقدية أو إيداع مباشر وتوجيهها لأي خزينة / حساب بنكي)
  app.post('/api/treasury-cash-in', { preHandler: requirePermission('treasuries.post') }, async (req, reply) => {
    const body = z.object({
      receiptDate: z.string().optional(),
      treasuryId: z.number().int().positive(),
      creditAccountId: z.number().int().positive(),
      amount: z.union([z.number(), z.string()]),
      description: z.string().min(2),
    }).parse(req.body);
    const amountMinor = toMinor(body.amount);
    if (amountMinor <= 0) return reply.code(400).send({ error: 'المبلغ المستلم يجب أن يكون أكبر من صفر' });

    const out = withTransaction(req.db, () => {
      const rDate = body.receiptDate ?? todayInTimezone();
      const tr = queryOne<{ id: number; account_id: number; name: string }>(
        req.db,
        `SELECT id, account_id, name FROM treasuries WHERE id = ?`,
        body.treasuryId
      );
      if (!tr) throw new Error('الخزينة المختارة غير موجودة');
      const crAcc = queryOne<{ id: number; is_postable: number; name_ar: string }>(
        req.db,
        `SELECT id, is_postable, name_ar FROM accounts WHERE id = ? AND is_active = 1`,
        body.creditAccountId
      );
      if (!crAcc || crAcc.is_postable !== 1) {
        throw new Error('الحساب المقابل غير موجود أو حساب أب غير قابل للترحيل المباشر');
      }

      const je = createJournalEntry(req.db, {
        branchId: req.authUser!.branchId,
        entryDate: rDate,
        entryType: 'MANUAL',
        sourceDocType: 'TREASURY_CASH_IN',
        description: `إيداع / استلام نقدية بالخزينة (${tr.name}): ${body.description}`,
        createdBy: req.authUser!.id,
        lines: [
          { accountId: tr.account_id, debitMinor: amountMinor, description: `${body.description} — وارد ${tr.name}` },
          { accountId: crAcc.id, creditMinor: amountMinor, description: body.description },
        ],
      });
      execute(req.db, `UPDATE treasuries SET current_balance_minor = current_balance_minor + ? WHERE id = ?`, amountMinor, tr.id);
      return { journalEntryId: je.id, entryNo: je.entryNo, amountMinor };
    });
    return reply.code(201).send(out);
  });

  app.post('/api/treasury-transfers', { preHandler: requirePermission('treasuries.post') }, async (req, reply) => {
    const schema = z.object({
      fromTreasuryId: z.number().int().positive(),
      toTreasuryId: z.number().int().positive(),
      transferDate: z.string().optional(),
      amount: z.union([z.number(), z.string()]),
      fee: z.union([z.number(), z.string()]).default(0),
      notes: z.string().optional(),
    });
    const body = schema.parse(req.body);
    if (body.fromTreasuryId === body.toTreasuryId) {
      return reply.code(400).send({ error: 'لا يمكن التحويل لنفس الخزينة' });
    }
    const out = withTransaction(req.db, () => {
      const tDate = body.transferDate ?? todayInTimezone();
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'TREASURY_TRANSFER', tDate);
      const fromTr = queryOne<{ id: number; account_id: number; name: string }>(req.db, `SELECT id, account_id, name FROM treasuries WHERE id = ?`, body.fromTreasuryId)!;
      const toTr = queryOne<{ id: number; account_id: number; name: string }>(req.db, `SELECT id, account_id, name FROM treasuries WHERE id = ?`, body.toTreasuryId)!;
      const amtMinor = toMinor(body.amount);
      const feeMinor = toMinor(body.fee);

      const jeLines: Array<{ accountId: number; debitMinor?: number; creditMinor?: number; description?: string }> = [
        { accountId: toTr.account_id, debitMinor: amtMinor, description: `تحويل وارد من ${fromTr.name}` },
        { accountId: fromTr.account_id, creditMinor: amtMinor + feeMinor, description: `تحويل صادر إلى ${toTr.name}` },
      ];
      if (feeMinor > 0) {
        jeLines.push({ accountId: getSystemAccountId(req.db, 'INTEREST_AND_BANK_FEES'), debitMinor: feeMinor, description: `رسوم تحويل ${docNo}` });
      }
      const je = createJournalEntry(req.db, {
        branchId: req.authUser!.branchId,
        entryDate: tDate,
        entryType: 'AUTO',
        sourceDocType: 'TREASURY_TRANSFER',
        description: `تحويل بين خزائن ${docNo}: ${fromTr.name} -> ${toTr.name}`,
        createdBy: req.authUser!.id,
        lines: jeLines,
      });

      const res = execute(
        req.db,
        `INSERT INTO treasury_transfers (doc_no, branch_id, from_treasury_id, to_treasury_id, transfer_date, amount_minor, fee_minor, notes, status, journal_entry_id, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?, ?)`,
        docNo, req.authUser!.branchId, body.fromTreasuryId, body.toTreasuryId, tDate, amtMinor, feeMinor,
        body.notes ?? null, je.id, req.authUser!.id, new Date().toISOString()
      );
      execute(req.db, `UPDATE treasuries SET current_balance_minor = current_balance_minor - ? WHERE id = ?`, amtMinor + feeMinor, body.fromTreasuryId);
      execute(req.db, `UPDATE treasuries SET current_balance_minor = current_balance_minor + ? WHERE id = ?`, amtMinor, body.toTreasuryId);
      return { id: res.lastInsertRowid, docNo, journalEntryId: je.id };
    });
    return reply.code(201).send(out);
  });

  app.post('/api/treasury-counts', { preHandler: requirePermission('treasuries.post') }, async (req, reply) => {
    const schema = z.object({
      treasuryId: z.number().int().positive(),
      countDate: z.string().optional(),
      countedBalance: z.union([z.number(), z.string()]),
      denominations: z.record(z.number()).default({}),
      notes: z.string().optional(),
    });
    const body = schema.parse(req.body);
    const out = withTransaction(req.db, () => {
      const cDate = body.countDate ?? todayInTimezone();
      const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'TREASURY_COUNT', cDate);
      const tr = queryOne<{ id: number; account_id: number; current_balance_minor: number; name: string }>(
        req.db,
        `SELECT id, account_id, current_balance_minor, name FROM treasuries WHERE id = ?`,
        body.treasuryId
      )!;
      const countedMinor = toMinor(body.countedBalance);
      const variance = countedMinor - tr.current_balance_minor;
      let jeId: number | null = null;
      if (variance !== 0) {
        const varAcc = getSystemAccountId(req.db, 'TREASURY_VARIANCE');
        const je = createJournalEntry(req.db, {
          branchId: req.authUser!.branchId,
          entryDate: cDate,
          entryType: 'ADJUSTMENT',
          sourceDocType: 'TREASURY_COUNT',
          description: `تسوية جرد خزينة ${tr.name} (${docNo})`,
          createdBy: req.authUser!.id,
          lines:
            variance > 0
              ? [
                  { accountId: tr.account_id, debitMinor: variance },
                  { accountId: varAcc, creditMinor: variance },
                ]
              : [
                  { accountId: varAcc, debitMinor: -variance },
                  { accountId: tr.account_id, creditMinor: -variance },
                ],
        });
        jeId = je.id;
        execute(req.db, `UPDATE treasuries SET current_balance_minor = ? WHERE id = ?`, countedMinor, tr.id);
      }
      const res = execute(
        req.db,
        `INSERT INTO treasury_counts (doc_no, treasury_id, count_date, expected_balance_minor, counted_balance_minor, variance_minor, denominations_json, journal_entry_id, status, notes, counted_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?, ?)`,
        docNo, tr.id, cDate, tr.current_balance_minor, countedMinor, variance,
        JSON.stringify(body.denominations), jeId, body.notes ?? null, req.authUser!.id, new Date().toISOString()
      );
      return { id: res.lastInsertRowid, docNo, varianceMinor: variance, journalEntryId: jeId };
    });
    return reply.code(201).send(out);
  });

  app.get('/api/cheques', { preHandler: requireAuth }, async (req) => {
    return queryAll(req.db, `SELECT * FROM cheques ORDER BY due_date ASC, id DESC`);
  });

  app.post('/api/cheques/:id/collect', { preHandler: requirePermission('treasuries.post') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const body = z.object({ treasuryId: z.number().int().positive(), collectDate: z.string().optional() }).parse(req.body);
    const ch = queryOne<{ id: number; cheque_no: string; amount_minor: number; status: string; party_id: number | null }>(
      req.db,
      `SELECT * FROM cheques WHERE id = ?`,
      id
    );
    if (!ch || ch.status === 'COLLECTED') return reply.code(400).send({ error: 'الشيك غير موجود أو تم تحصيله مسبقًا' });

    withTransaction(req.db, () => {
      const tr = queryOne<{ id: number; account_id: number }>(req.db, `SELECT id, account_id FROM treasuries WHERE id = ?`, body.treasuryId)!;
      const chAcc = getSystemAccountId(req.db, 'CHEQUES_RECEIVABLE');
      const dte = body.collectDate ?? todayInTimezone();
      createJournalEntry(req.db, {
        branchId: req.authUser!.branchId,
        entryDate: dte,
        entryType: 'AUTO',
        sourceDocType: 'CHEQUE_COLLECTION',
        sourceDocId: ch.id,
        description: `تحصيل شيك رقم ${ch.cheque_no}`,
        createdBy: req.authUser!.id,
        lines: [
          { accountId: tr.account_id, debitMinor: ch.amount_minor },
          { accountId: chAcc, creditMinor: ch.amount_minor },
        ],
      });
      execute(req.db, `UPDATE treasuries SET current_balance_minor = current_balance_minor + ? WHERE id = ?`, ch.amount_minor, tr.id);
      execute(req.db, `UPDATE cheques SET status = 'COLLECTED', treasury_id = ? WHERE id = ?`, tr.id, ch.id);
    });
    return { ok: true };
  });

  app.get('/api/bank-reconciliations', { preHandler: requireAuth }, async (req) => {
    return queryAll(req.db, `SELECT br.*, t.name AS treasury_name FROM bank_reconciliations br JOIN treasuries t ON t.id = br.treasury_id ORDER BY br.id DESC`);
  });

  app.post('/api/bank-reconciliations', { preHandler: requirePermission('treasuries.post') }, async (req, reply) => {
    const schema = z.object({
      treasuryId: z.number().int().positive(),
      statementDate: z.string().optional(),
      bankStatementBalance: z.union([z.number(), z.string()]),
    });
    const body = schema.parse(req.body);
    const tr = queryOne<{ current_balance_minor: number }>(req.db, `SELECT current_balance_minor FROM treasuries WHERE id = ?`, body.treasuryId)!;
    const stmtMinor = toMinor(body.bankStatementBalance);
    const diff = stmtMinor - tr.current_balance_minor;
    const { docNo } = allocateDocNo(req.db, req.authUser!.branchId, 'BANK_RECONCILIATION');
    const res = execute(
      req.db,
      `INSERT INTO bank_reconciliations (doc_no, treasury_id, statement_date, book_balance_minor, bank_statement_balance_minor, difference_minor, status, reconciled_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      docNo, body.treasuryId, body.statementDate ?? todayInTimezone(), tr.current_balance_minor, stmtMinor, diff,
      diff === 0 ? 'RECONCILED' : 'DRAFT', req.authUser!.id, new Date().toISOString()
    );
    return reply.code(201).send({ id: res.lastInsertRowid, docNo, differenceMinor: diff });
  });
}
