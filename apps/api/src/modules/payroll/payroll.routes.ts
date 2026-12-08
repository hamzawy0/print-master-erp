import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { toMinor, todayInTimezone } from '@print-master/shared';
import { writeAuditLog } from '../../core/audit.js';
import { requireAuth, requirePermission } from '../../core/security.js';
import { allocateDocNo } from '../../core/sequences.js';
import { type AppDb, execute, queryAll, queryOne, withTransaction } from '../../db/connection.js';
import { createJournalEntry } from '../../engines/accounting.engine.js';
import { executeControlledCancellation } from '../../engines/reversal.engine.js';

function ensureSalariesExpenseAccount(db: AppDb): number {
  const existing = queryOne<{ id: number }>(
    db,
    `SELECT id FROM accounts WHERE code = '6108' LIMIT 1`
  );
  if (existing) return existing.id;

  const parent = queryOne<{ id: number }>(
    db,
    `SELECT id FROM accounts WHERE code = '61' LIMIT 1`
  );
  const res = execute(
    db,
    `INSERT INTO accounts (
      code, name_ar, name_en, parent_id, level, account_type, normal_balance,
      is_postable, is_system, allow_manual_entry, is_active, created_at
    ) VALUES ('6108', 'مرتبات وأجور العاملين', 'Employee Salaries & Wages', ?, 3, 'EXPENSE', 'DEBIT', 1, 1, 1, 1, ?)`,
    parent?.id ?? null,
    new Date().toISOString()
  );
  return Number(res.lastInsertRowid);
}

export async function payrollRoutes(app: FastifyInstance): Promise<void> {
  // ---------------- EMPLOYEES CRUD ----------------
  app.get('/api/employees', { preHandler: requireAuth }, async (req) => {
    const currentMonth = todayInTimezone().slice(0, 7);
    return queryAll(
      req.db,
      `SELECT e.*,
              COALESCE((
                SELECT SUM(sp.amount_minor) FROM salary_payments sp
                WHERE sp.employee_id = e.id AND sp.status = 'POSTED'
              ), 0) AS total_paid_minor,
              COALESCE((
                SELECT SUM(sp.amount_minor) FROM salary_payments sp
                WHERE sp.employee_id = e.id AND sp.status = 'POSTED' AND sp.salary_month = ?
              ), 0) AS paid_this_month_minor,
              (
                SELECT MAX(sp.payment_date) FROM salary_payments sp
                WHERE sp.employee_id = e.id AND sp.status = 'POSTED'
              ) AS last_payment_date
       FROM employees e
       ORDER BY CASE WHEN e.status = 'ACTIVE' THEN 0 ELSE 1 END, e.id DESC`,
      currentMonth
    );
  });

  app.post('/api/employees', { preHandler: requirePermission('treasury.create') }, async (req, reply) => {
    const schema = z.object({
      name: z.string().min(2),
      jobTitle: z.string().optional(),
      department: z.string().optional(),
      phone: z.string().optional(),
      nationalId: z.string().optional(),
      monthlySalary: z.union([z.number(), z.string()]).default(0),
      hireDate: z.string().optional(),
      notes: z.string().optional(),
    });
    const body = schema.parse(req.body);
    const out = withTransaction(req.db, () => {
      const cnt = queryOne<{ c: number }>(req.db, `SELECT COUNT(*) AS c FROM employees`)?.c ?? 0;
      const code = `EMP-${String(cnt + 1).padStart(4, '0')}`;
      const res = execute(
        req.db,
        `INSERT INTO employees (
          code, name, job_title, department, phone, national_id,
          monthly_salary_minor, hire_date, status, notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
        code,
        body.name.trim(),
        body.jobTitle?.trim() || null,
        body.department?.trim() || null,
        body.phone?.trim() || null,
        body.nationalId?.trim() || null,
        toMinor(body.monthlySalary || 0),
        body.hireDate || todayInTimezone(),
        body.notes?.trim() || null,
        new Date().toISOString()
      );
      writeAuditLog(req.db, {
        userId: req.authUser!.id,
        action: 'CREATE',
        entityType: 'EMPLOYEE',
        entityId: Number(res.lastInsertRowid),
        newValues: { code, name: body.name },
      });
      return { id: Number(res.lastInsertRowid), code };
    });
    return reply.code(201).send(out);
  });

  app.put('/api/employees/:id', { preHandler: requirePermission('treasury.create') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const schema = z.object({
      name: z.string().min(2),
      jobTitle: z.string().nullable().optional(),
      department: z.string().nullable().optional(),
      phone: z.string().nullable().optional(),
      nationalId: z.string().nullable().optional(),
      monthlySalary: z.union([z.number(), z.string()]).default(0),
      hireDate: z.string().nullable().optional(),
      status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
      notes: z.string().nullable().optional(),
    });
    const body = schema.parse(req.body);
    execute(
      req.db,
      `UPDATE employees
       SET name = ?, job_title = ?, department = ?, phone = ?, national_id = ?,
           monthly_salary_minor = ?, hire_date = ?, status = ?, notes = ?
       WHERE id = ?`,
      body.name.trim(),
      body.jobTitle?.trim() || null,
      body.department?.trim() || null,
      body.phone?.trim() || null,
      body.nationalId?.trim() || null,
      toMinor(body.monthlySalary || 0),
      body.hireDate || null,
      body.status,
      body.notes?.trim() || null,
      id
    );
    return { ok: true };
  });

  app.delete('/api/employees/:id', { preHandler: requirePermission('treasury.create') }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const used = queryOne<{ c: number }>(
      req.db,
      `SELECT COUNT(*) AS c FROM salary_payments WHERE employee_id = ?`,
      id
    )?.c ?? 0;
    if (used > 0) {
      execute(req.db, `UPDATE employees SET status = 'INACTIVE' WHERE id = ?`, id);
      return { mode: 'ARCHIVED' };
    }
    execute(req.db, `DELETE FROM employees WHERE id = ?`, id);
    return { mode: 'DELETED' };
  });

  // ---------------- SALARY PAYMENTS ----------------
  app.get('/api/salary-payments', { preHandler: requireAuth }, async (req) => {
    const q = req.query as { employeeId?: string; salaryMonth?: string };
    const conds = ['1=1'];
    const params: Array<string | number> = [];
    if (q.employeeId) {
      conds.push('sp.employee_id = ?');
      params.push(Number(q.employeeId));
    }
    if (q.salaryMonth) {
      conds.push('sp.salary_month = ?');
      params.push(q.salaryMonth);
    }
    return queryAll(
      req.db,
      `SELECT sp.*,
              e.code AS employee_code,
              e.name AS employee_name,
              e.job_title,
              e.department,
              t.name AS treasury_name,
              pv.doc_no AS pv_doc_no
       FROM salary_payments sp
       JOIN employees e ON e.id = sp.employee_id
       JOIN treasuries t ON t.id = sp.treasury_id
       LEFT JOIN payment_vouchers pv ON pv.id = sp.payment_voucher_id
       WHERE ${conds.join(' AND ')}
       ORDER BY sp.payment_date DESC, sp.id DESC`,
      ...params
    );
  });

  app.post('/api/salary-payments', { preHandler: requirePermission('treasury.create') }, async (req, reply) => {
    const singleItem = z.object({
      employeeId: z.number().int().positive(),
      amount: z.union([z.number(), z.string()]),
      notes: z.string().optional(),
    });
    const schema = z.object({
      treasuryId: z.number().int().positive(),
      salaryMonth: z.string().regex(/^\d{4}-\d{2}$/),
      paymentDate: z.string().optional(),
      items: z.array(singleItem).min(1),
    });
    const body = schema.parse(req.body);

    const out = withTransaction(req.db, () => {
      const pDate = body.paymentDate || todayInTimezone();
      const now = new Date().toISOString();
      const tr = queryOne<{ id: number; name: string; account_id: number }>(
        req.db,
        `SELECT id, name, account_id FROM treasuries WHERE id = ?`,
        body.treasuryId
      );
      if (!tr) throw new Error('الخزينة أو البنك المختار غير موجود');

      const salaryAccId = ensureSalariesExpenseAccount(req.db);
      const created: Array<{ id: number; docNo: string; employeeName: string; amountMinor: number; paymentVoucherId: number }> = [];

      for (const item of body.items) {
        const emp = queryOne<{ id: number; code: string; name: string }>(
          req.db,
          `SELECT id, code, name FROM employees WHERE id = ?`,
          item.employeeId
        );
        if (!emp) throw new Error(`الموظف رقم ${item.employeeId} غير موجود`);

        const amountMinor = toMinor(item.amount);
        if (amountMinor <= 0) throw new Error(`مبلغ راتب ${emp.name} يجب أن يكون أكبر من صفر`);

        const desc = item.notes?.trim()
          ? `صرف راتب الموظف: ${emp.name} (${emp.code}) عن شهر ${body.salaryMonth} — ${item.notes.trim()}`
          : `صرف راتب الموظف: ${emp.name} (${emp.code}) عن شهر ${body.salaryMonth}`;

        const je = createJournalEntry(req.db, {
          branchId: req.authUser!.branchId,
          entryDate: pDate,
          entryType: 'AUTO',
          sourceDocType: 'PAYMENT_VOUCHER',
          description: desc,
          createdBy: req.authUser!.id,
          lines: [
            {
              accountId: salaryAccId,
              debitMinor: amountMinor,
              description: `مصروف مرتب — ${emp.name} (${body.salaryMonth})`,
            },
            {
              accountId: tr.account_id,
              creditMinor: amountMinor,
              description: `صرف راتب من ${tr.name}`,
            },
          ],
        });

        const { docNo: pvNo } = allocateDocNo(req.db, req.authUser!.branchId, 'PAYMENT_VOUCHER', pDate);
        const pvRes = execute(
          req.db,
          `INSERT INTO payment_vouchers (
            doc_no, branch_id, payment_date, payee_type, payee_id, treasury_id,
            amount_minor, payment_method, expense_account_id, journal_entry_id,
            description, status, created_by, approved_by, posted_at, created_at
          ) VALUES (?, ?, ?, 'EXPENSE', ?, ?, ?, 'CASH', ?, ?, ?, 'POSTED', ?, ?, ?, ?)`,
          pvNo,
          req.authUser!.branchId,
          pDate,
          emp.id,
          tr.id,
          amountMinor,
          salaryAccId,
          je.id,
          desc,
          req.authUser!.id,
          req.authUser!.id,
          now,
          now
        );
        const pvId = Number(pvRes.lastInsertRowid);

        execute(
          req.db,
          `UPDATE treasuries SET current_balance_minor = current_balance_minor - ? WHERE id = ?`,
          amountMinor,
          tr.id
        );

        const spDocNo = `SAL-${pvNo}`;
        const spRes = execute(
          req.db,
          `INSERT INTO salary_payments (
            doc_no, employee_id, salary_month, payment_date, treasury_id,
            amount_minor, payment_voucher_id, journal_entry_id, notes, status, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?)`,
          spDocNo,
          emp.id,
          body.salaryMonth,
          pDate,
          tr.id,
          amountMinor,
          pvId,
          je.id,
          item.notes?.trim() || null,
          req.authUser!.id,
          now
        );

        created.push({
          id: Number(spRes.lastInsertRowid),
          docNo: pvNo,
          employeeName: emp.name,
          amountMinor,
          paymentVoucherId: pvId,
        });
      }

      return { count: created.length, totalMinor: created.reduce((s, x) => s + x.amountMinor, 0), created };
    });

    return reply.code(201).send(out);
  });

  app.post('/api/salary-payments/:id/cancel', { preHandler: requirePermission('documents.cancel_posted') }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const schema = z.object({
      reason: z.string().min(3).default('حذف صرف راتب بواسطة المستخدم'),
      managerPassword: z.string().optional(),
    });
    const body = schema.parse(req.body ?? {});

    const sp = queryOne<{ id: number; payment_voucher_id: number | null; status: string }>(
      req.db,
      `SELECT id, payment_voucher_id, status FROM salary_payments WHERE id = ?`,
      id
    );
    if (!sp) return reply.code(404).send({ error: 'سجل صرف الراتب غير موجود' });
    if (sp.status === 'CANCELLED') return reply.code(400).send({ error: 'تم إلغاء صرف الراتب مسبقًا' });

    if (sp.payment_voucher_id) {
      executeControlledCancellation(req.db, {
        docType: 'PAYMENT_VOUCHER',
        docId: sp.payment_voucher_id,
        reason: body.reason,
        confirmStep1: true,
        confirmStep2: true,
        managerPassword: body.managerPassword,
        markAmended: false,
        userId: req.authUser!.id,
      });
    }
    execute(req.db, `UPDATE salary_payments SET status = 'CANCELLED' WHERE id = ?`, id);
    return { ok: true };
  });
}
