import React, { useEffect, useState } from 'react';
import { formatMoney } from '@print-master/shared';
import { Banknote, Edit3, Eye, Plus, Printer, Trash2, UserPlus, Users, Wallet } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useCustomization } from '../lib/customization.tsx';
import { useUndoDelete } from '../lib/undoDelete.tsx';
import { DocumentInspectorModal } from '../components/DocumentInspectorModal.tsx';
import { EnterpriseTable } from '../components/EnterpriseTable.tsx';
import { Button, Card, Input, Modal, SearchSelect, Select, StatCard, StatusBadge, Tabs } from '../components/ui.tsx';

interface EmployeeRow {
  id: number;
  code: string;
  name: string;
  job_title: string | null;
  department: string | null;
  phone: string | null;
  national_id: string | null;
  monthly_salary_minor: number;
  hire_date: string | null;
  status: 'ACTIVE' | 'INACTIVE';
  notes: string | null;
  total_paid_minor: number;
  paid_this_month_minor: number;
  last_payment_date: string | null;
}

interface BatchSalaryRow {
  selected: boolean;
  employeeId: number;
  code: string;
  name: string;
  jobTitle: string;
  amount: string;
  notes: string;
}

export function PayrollPage({ onToast }: { onToast: (msg: string, type?: 'ok' | 'err') => void }) {
  const { openDocPrint } = useCustomization();
  const { requestDelete } = useUndoDelete();

  const currentMonth = new Date().toISOString().slice(0, 7);
  const today = new Date().toISOString().slice(0, 10);

  const [tab, setTab] = useState<'payments' | 'employees'>('payments');
  const [employees, setEmployees] = useState<EmployeeRow[]>([]);
  const [payments, setPayments] = useState<Array<Record<string, unknown>>>([]);
  const [treasuries, setTreasuries] = useState<Array<{ id: number; name: string; current_balance_minor?: number }>>([]);
  const [filterMonth, setFilterMonth] = useState('');
  const [inspectDoc, setInspectDoc] = useState<{ docType: string; docId: number; docNo: string; status?: string } | null>(null);

  // Create / Edit Employee Modal
  const [showEmpModal, setShowEmpModal] = useState(false);
  const [editingEmpId, setEditingEmpId] = useState<number | null>(null);
  const [empForm, setEmpForm] = useState({
    name: '',
    jobTitle: '',
    department: '',
    phone: '',
    nationalId: '',
    monthlySalary: '0',
    hireDate: today,
    status: 'ACTIVE' as 'ACTIVE' | 'INACTIVE',
    notes: '',
  });

  // Single Salary Payout Modal
  const [showPayModal, setShowPayModal] = useState(false);
  const [payEmpId, setPayEmpId] = useState('');
  const [payMonth, setPayMonth] = useState(currentMonth);
  const [payDate, setPayDate] = useState(today);
  const [payTreasuryId, setPayTreasuryId] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [payNotes, setPayNotes] = useState('');

  // Batch Monthly Payroll Modal
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [batchMonth, setBatchMonth] = useState(currentMonth);
  const [batchDate, setBatchDate] = useState(today);
  const [batchTreasuryId, setBatchTreasuryId] = useState('');
  const [batchRows, setBatchRows] = useState<BatchSalaryRow[]>([]);

  const loadAll = async (month = filterMonth) => {
    const qs = month ? `?salaryMonth=${encodeURIComponent(month)}` : '';
    const [emps, pays, trs] = await Promise.all([
      apiRequest<EmployeeRow[]>('/api/employees'),
      apiRequest<Array<Record<string, unknown>>>(`/api/salary-payments${qs}`),
      apiRequest<typeof treasuries>('/api/treasuries'),
    ]);
    setEmployees(emps);
    setPayments(pays);
    setTreasuries(trs);
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const openNewEmployee = () => {
    setEditingEmpId(null);
    setEmpForm({
      name: '',
      jobTitle: '',
      department: '',
      phone: '',
      nationalId: '',
      monthlySalary: '0',
      hireDate: today,
      status: 'ACTIVE',
      notes: '',
    });
    setShowEmpModal(true);
  };

  const openEditEmployee = (e: EmployeeRow) => {
    setEditingEmpId(e.id);
    setEmpForm({
      name: e.name,
      jobTitle: e.job_title ?? '',
      department: e.department ?? '',
      phone: e.phone ?? '',
      nationalId: e.national_id ?? '',
      monthlySalary: String(Number(e.monthly_salary_minor ?? 0) / 10000),
      hireDate: e.hire_date ?? today,
      status: e.status,
      notes: e.notes ?? '',
    });
    setShowEmpModal(true);
  };

  const openPayForEmployee = (emp?: EmployeeRow) => {
    setPayEmpId(emp ? String(emp.id) : '');
    setPayAmount(emp && emp.monthly_salary_minor > 0 ? String(emp.monthly_salary_minor / 10000) : '');
    setPayMonth(currentMonth);
    setPayDate(today);
    setPayTreasuryId('');
    setPayNotes('');
    setShowPayModal(true);
  };

  const openBatchPayroll = () => {
    const active = employees.filter((e) => e.status === 'ACTIVE');
    setBatchMonth(currentMonth);
    setBatchDate(today);
    setBatchTreasuryId('');
    setBatchRows(
      active.map((e) => ({
        selected: e.monthly_salary_minor > 0,
        employeeId: e.id,
        code: e.code,
        name: e.name,
        jobTitle: e.job_title ?? '',
        amount: String(Number(e.monthly_salary_minor ?? 0) / 10000),
        notes: '',
      }))
    );
    setShowBatchModal(true);
  };

  const handleSaveEmployee = async (ev: React.FormEvent) => {
    ev.preventDefault();
    try {
      if (editingEmpId) {
        await apiRequest(`/api/employees/${editingEmpId}`, {
          method: 'PUT',
          body: {
            ...empForm,
            monthlySalary: Number(empForm.monthlySalary || 0),
          },
        });
        onToast('تم تحديث بيانات الموظف بنجاح');
      } else {
        const res = await apiRequest<{ code: string }>('/api/employees', {
          method: 'POST',
          body: {
            ...empForm,
            monthlySalary: Number(empForm.monthlySalary || 0),
          },
        });
        onToast(`تم إضافة الموظف بنجاح (${res.code})`);
      }
      setShowEmpModal(false);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر حفظ بيانات الموظف', 'err');
    }
  };

  const handlePaySingle = async (ev: React.FormEvent) => {
    ev.preventDefault();
    try {
      const res = await apiRequest<{ totalMinor: number; created: Array<{ docNo: string; employeeName: string }> }>('/api/salary-payments', {
        method: 'POST',
        body: {
          treasuryId: Number(payTreasuryId),
          salaryMonth: payMonth,
          paymentDate: payDate,
          items: [{ employeeId: Number(payEmpId), amount: Number(payAmount), notes: payNotes || undefined }],
        },
      });
      onToast(`تم صرف راتب ${res.created[0]?.employeeName ?? ''} (${formatMoney(res.totalMinor)}) وإدراجه بالمصروفات وسند ${res.created[0]?.docNo ?? ''}`);
      setShowPayModal(false);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر صرف الراتب', 'err');
    }
  };

  const handlePayBatch = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const chosen = batchRows.filter((r) => r.selected && Number(r.amount) > 0);
    if (chosen.length === 0) {
      onToast('اختر موظفًا واحدًا على الأقل بمبلغ أكبر من صفر', 'err');
      return;
    }
    try {
      const res = await apiRequest<{ count: number; totalMinor: number }>('/api/salary-payments', {
        method: 'POST',
        body: {
          treasuryId: Number(batchTreasuryId),
          salaryMonth: batchMonth,
          paymentDate: batchDate,
          items: chosen.map((c) => ({
            employeeId: c.employeeId,
            amount: Number(c.amount),
            notes: c.notes || undefined,
          })),
        },
      });
      onToast(`تم صرف مرتبات ${res.count} عامل بإجمالي ${formatMoney(res.totalMinor)} وإدراجها في المصروفات`);
      setShowBatchModal(false);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر صرف المرتبات المجمعة', 'err');
    }
  };

  const activeEmployees = employees.filter((e) => e.status === 'ACTIVE');
  const totalMonthlyPayrollMinor = activeEmployees.reduce((s, e) => s + Number(e.monthly_salary_minor || 0), 0);
  const totalPaidThisMonthMinor = employees.reduce((s, e) => s + Number(e.paid_this_month_minor || 0), 0);
  const totalPaidAllTimeMinor = employees.reduce((s, e) => s + Number(e.total_paid_minor || 0), 0);
  const batchSelectedTotalMinor = batchRows
    .filter((r) => r.selected && Number(r.amount) > 0)
    .reduce((s, r) => s + Math.round((Number(r.amount) || 0) * 10000), 0);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="العاملون النشطون"
          value={String(activeEmployees.length)}
          hint={`إجمالي المسجلين: ${employees.length}`}
          icon={<Users className="h-5 w-5" />}
          tone="indigo"
        />
        <StatCard
          label="إجمالي المرتبات الشهرية المقررة"
          value={formatMoney(totalMonthlyPayrollMinor)}
          hint="للعاملين النشطين حاليًا"
          icon={<Banknote className="h-5 w-5" />}
          tone="sky"
        />
        <StatCard
          label={`المصروف عن شهر ${currentMonth}`}
          value={formatMoney(totalPaidThisMonthMinor)}
          hint="مسجل تلقائيًا في حساب 6108 (مرتبات وأجور)"
          icon={<Wallet className="h-5 w-5" />}
          tone="emerald"
        />
        <StatCard
          label="إجمالي المرتبات المصروفة"
          value={formatMoney(totalPaidAllTimeMinor)}
          hint="كل الفترات (مخصومة من الخزائن)"
          icon={<Banknote className="h-5 w-5" />}
          tone="amber"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          active={tab}
          onChange={(id) => setTab(id as typeof tab)}
          tabs={[
            { id: 'payments', label: 'سجل صرف المرتبات', count: payments.length },
            { id: 'employees', label: 'دليل العاملين والموظفين', count: employees.length },
          ]}
        />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={openNewEmployee}>
            <UserPlus className="h-4 w-4" /> موظف جديد
          </Button>
          <Button size="sm" variant="secondary" onClick={openBatchPayroll} disabled={activeEmployees.length === 0}>
            <Users className="h-4 w-4" /> صرف مرتبات الشهر مجمعة
          </Button>
          <Button size="sm" variant="emerald" onClick={() => openPayForEmployee()} disabled={activeEmployees.length === 0}>
            <Plus className="h-4 w-4" /> صرف راتب موظف
          </Button>
        </div>
      </div>

      {tab === 'payments' && (
        <Card
          title="سجل صرف مرتبات العاملين (مرتبط بالخزائن ومصروفات قائمة الدخل 6108)"
          actions={
            <div className="flex items-center gap-2 text-xs">
              <span className="font-semibold text-slate-600 dark:text-slate-300">تصفية بالشهر:</span>
              <input
                type="month"
                title="تصفية سجل المرتبات حسب الشهر"
                value={filterMonth}
                onChange={(e) => {
                  setFilterMonth(e.target.value);
                  void loadAll(e.target.value);
                }}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
              />
              {filterMonth && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setFilterMonth('');
                    void loadAll('');
                  }}
                >
                  كل الشهور
                </Button>
              )}
            </div>
          }
        >
          <EnterpriseTable
            screenCode="salary_payments"
            title="سجل صرف المرتبات"
            rows={payments}
            emptyText="لم يتم صرف أي مرتبات بعد"
            emptyAction={
              activeEmployees.length > 0
                ? { label: '+ صرف أول راتب الآن', onClick: () => openPayForEmployee() }
                : { label: '+ أضف أول موظف الآن', onClick: openNewEmployee }
            }
            columns={[
              {
                key: 'pv_doc_no',
                label: 'رقم سند الصرف',
                render: (r) =>
                  r.payment_voucher_id ? (
                    <button
                      onClick={() =>
                        setInspectDoc({
                          docType: 'PAYMENT_VOUCHER',
                          docId: Number(r.payment_voucher_id),
                          docNo: String(r.pv_doc_no ?? r.doc_no),
                          status: String(r.status),
                        })
                      }
                      className="font-mono font-bold text-sky-600 hover:underline dark:text-sky-400"
                    >
                      {String(r.pv_doc_no ?? r.doc_no)}
                    </button>
                  ) : (
                    <span className="font-mono">{String(r.doc_no)}</span>
                  ),
              },
              { key: 'payment_date', label: 'تاريخ الصرف' },
              { key: 'salary_month', label: 'شهر الراتب', render: (r) => <span className="font-mono font-bold">{String(r.salary_month)}</span> },
              { key: 'employee_name', label: 'الموظف', render: (r) => <strong>{String(r.employee_name)}</strong> },
              { key: 'job_title', label: 'الوظيفة', render: (r) => String(r.job_title ?? '—') },
              { key: 'treasury_name', label: 'الخزينة / البنك' },
              { key: 'amount_minor', label: 'المبلغ المصروف', render: (r) => <strong className="font-mono text-emerald-700 dark:text-emerald-300">{formatMoney(Number(r.amount_minor))}</strong> },
              { key: 'notes', label: 'ملاحظات', render: (r) => String(r.notes ?? '—') },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
              {
                key: 'actions',
                label: 'إجراءات',
                render: (r) => (
                  <div className="flex gap-1">
                    {Boolean(r.payment_voucher_id) && (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            setInspectDoc({
                              docType: 'PAYMENT_VOUCHER',
                              docId: Number(r.payment_voucher_id),
                              docNo: String(r.pv_doc_no ?? r.doc_no),
                              status: String(r.status),
                            })
                          }
                          title="عرض سند الصرف"
                        >
                          <Eye className="h-3.5 w-3.5 text-sky-600" />
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => openDocPrint('PAYMENT_VOUCHER', Number(r.payment_voucher_id))}
                        >
                          <Printer className="h-3.5 w-3.5" /> طباعة
                        </Button>
                      </>
                    )}
                    {r.status === 'POSTED' && (
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() =>
                          requestDelete({
                            label: `صرف راتب ${String(r.employee_name)} (${String(r.salary_month)})`,
                            note: 'سيتم عكس قيد المصروف ورد المبلغ للخزينة تلقائيًا بعد انتهاء مهلة التراجع (15 ثانية).',
                            requirePassword: true,
                            onCommit: async (pwd) => {
                              await apiRequest(`/api/salary-payments/${r.id}/cancel`, {
                                method: 'POST',
                                body: { reason: 'حذف صرف راتب بواسطة المستخدم', managerPassword: pwd || undefined },
                              });
                              await loadAll();
                            },
                            onDone: (ok, msg) => onToast(msg, ok ? 'ok' : 'err'),
                          })
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" /> حذف
                      </Button>
                    )}
                  </div>
                ),
              },
            ]}
          />
        </Card>
      )}

      {tab === 'employees' && (
        <Card
          title="دليل العاملين والموظفين (مرتباتهم الشهرية وما تم صرفه)"
          actions={
            <Button size="sm" onClick={openNewEmployee}>
              <UserPlus className="h-4 w-4" /> إضافة موظف
            </Button>
          }
        >
          <EnterpriseTable
            screenCode="employees"
            title="دليل العاملين"
            rows={employees as unknown as Array<Record<string, unknown>>}
            emptyText="لم يتم تسجيل أي موظفين بعد"
            emptyAction={{ label: '+ أضف أول موظف الآن', onClick: openNewEmployee }}
            columns={[
              { key: 'code', label: 'الكود', render: (r) => <span className="font-mono font-bold">{String(r.code)}</span> },
              { key: 'name', label: 'اسم الموظف', render: (r) => <strong>{String(r.name)}</strong> },
              { key: 'job_title', label: 'الوظيفة', render: (r) => String(r.job_title ?? '—') },
              { key: 'department', label: 'القسم', render: (r) => String(r.department ?? '—') },
              { key: 'phone', label: 'الهاتف', render: (r) => String(r.phone ?? '—') },
              { key: 'monthly_salary_minor', label: 'الراتب الشهري', render: (r) => <strong className="font-mono">{formatMoney(Number(r.monthly_salary_minor))}</strong> },
              { key: 'paid_this_month_minor', label: `مصروف ${currentMonth}`, render: (r) => <span className="font-mono text-emerald-600">{formatMoney(Number(r.paid_this_month_minor))}</span> },
              { key: 'total_paid_minor', label: 'إجمالي المصروف', render: (r) => <span className="font-mono">{formatMoney(Number(r.total_paid_minor))}</span> },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
              {
                key: 'actions',
                label: 'إجراءات',
                render: (r) => {
                  const emp = r as unknown as EmployeeRow;
                  return (
                    <div className="flex flex-wrap gap-1">
                      {emp.status === 'ACTIVE' && (
                        <Button size="sm" variant="emerald" onClick={() => openPayForEmployee(emp)}>
                          <Banknote className="h-3.5 w-3.5" /> صرف راتب
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => openEditEmployee(emp)} title="تعديل">
                        <Edit3 className="h-3.5 w-3.5 text-indigo-600" />
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() =>
                          requestDelete({
                            label: `الموظف ${emp.name}`,
                            note: 'في حال وجود مرتبات مصروفة للموظف سيتم أرشفته لحماية السجلات المالية، وإلا سيتم حذفه نهائيًا.',
                            onCommit: async () => {
                              const res = await apiRequest<{ mode: string }>(`/api/employees/${emp.id}`, { method: 'DELETE' });
                              onToast(res.mode === 'DELETED' ? 'تم حذف الموظف نهائيًا' : 'تمت أرشفة الموظف لوجود مرتبات مصروفة له');
                              await loadAll();
                            },
                            onDone: (ok, msg) => {
                              if (!ok) onToast(msg, 'err');
                            },
                          })
                        }
                        title="حذف"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  );
                },
              },
            ]}
          />
        </Card>
      )}

      {/* Add / Edit Employee Modal */}
      <Modal open={showEmpModal} onClose={() => setShowEmpModal(false)} title={editingEmpId ? 'تعديل بيانات موظف' : 'إضافة موظف جديد'} size="lg">
        <form onSubmit={handleSaveEmployee} className="space-y-3 text-xs">
          <div className="grid gap-3 md:grid-cols-2">
            <Input label="اسم الموظف *" value={empForm.name} onChange={(e) => setEmpForm({ ...empForm, name: e.target.value })} required />
            <Input label="الوظيفة" value={empForm.jobTitle} onChange={(e) => setEmpForm({ ...empForm, jobTitle: e.target.value })} placeholder="مثال: فني طباعة / سائق / محاسب" />
            <Input label="القسم" value={empForm.department} onChange={(e) => setEmpForm({ ...empForm, department: e.target.value })} placeholder="مثال: الإنتاج / المطبعة / الإدارة" />
            <Input label="رقم الهاتف" value={empForm.phone} onChange={(e) => setEmpForm({ ...empForm, phone: e.target.value })} />
            <Input label="الراتب الشهري الأساسي (ج.م)" type="number" step="0.01" min="0" value={empForm.monthlySalary} onChange={(e) => setEmpForm({ ...empForm, monthlySalary: e.target.value })} required />
            <Input label="تاريخ التعيين" type="date" value={empForm.hireDate} onChange={(e) => setEmpForm({ ...empForm, hireDate: e.target.value })} />
            <Input label="الرقم القومي (اختياري)" value={empForm.nationalId} onChange={(e) => setEmpForm({ ...empForm, nationalId: e.target.value })} />
            {editingEmpId && (
              <Select label="الحالة" value={empForm.status} onChange={(e) => setEmpForm({ ...empForm, status: e.target.value as 'ACTIVE' | 'INACTIVE' })}>
                <option value="ACTIVE">نشط</option>
                <option value="INACTIVE">موقوف / منتهي الخدمة</option>
              </Select>
            )}
          </div>
          <Input label="ملاحظات" value={empForm.notes} onChange={(e) => setEmpForm({ ...empForm, notes: e.target.value })} />
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" onClick={() => setShowEmpModal(false)}>إلغاء</Button>
            <Button type="submit">{editingEmpId ? 'حفظ التعديلات' : 'حفظ الموظف'}</Button>
          </div>
        </form>
      </Modal>

      {/* Single Salary Payout Modal */}
      <Modal open={showPayModal} onClose={() => setShowPayModal(false)} title="صرف راتب موظف (يُدرج تلقائيًا بالمصروفات)" size="md">
        <form onSubmit={handlePaySingle} className="space-y-3 text-xs">
          <SearchSelect
            label="الموظف *"
            value={payEmpId}
            onChange={(val) => {
              setPayEmpId(val);
              const found = employees.find((e) => String(e.id) === val);
              if (found && found.monthly_salary_minor > 0) {
                setPayAmount(String(found.monthly_salary_minor / 10000));
              }
            }}
            options={activeEmployees.map((e) => ({
              value: String(e.id),
              label: `${e.code} - ${e.name}`,
              sublabel: `${e.job_title ?? 'موظف'} • الراتب الشهري: ${formatMoney(e.monthly_salary_minor)}`,
            }))}
            placeholder="ابحث عن الموظف..."
            required
          />
          <div className="grid gap-3 md:grid-cols-2">
            <Input label="عن شهر *" type="month" value={payMonth} onChange={(e) => setPayMonth(e.target.value)} required />
            <Input label="تاريخ الصرف *" type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} required />
          </div>
          <Input
            label="المبلغ المصروف (ج.م) * — يمكنك كتابة الراتب كاملًا أو جزء منه"
            type="number"
            step="0.01"
            min="0.01"
            value={payAmount}
            onChange={(e) => setPayAmount(e.target.value)}
            required
          />
          <Select label="هيتصرف من أي خزينة / بنك؟ *" value={payTreasuryId} onChange={(e) => setPayTreasuryId(e.target.value)} required>
            <option value="">— اختر الخزينة / البنك الدافع —</option>
            {treasuries.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} {t.current_balance_minor !== undefined ? `— الرصيد: ${formatMoney(Number(t.current_balance_minor))}` : ''}
              </option>
            ))}
          </Select>
          <Input label="ملاحظات (اختياري)" value={payNotes} onChange={(e) => setPayNotes(e.target.value)} placeholder="مثال: راتب الشهر كامل / دفعة أولى" />
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" onClick={() => setShowPayModal(false)}>إلغاء</Button>
            <Button type="submit" variant="emerald">تأكيد الصرف من الخزينة</Button>
          </div>
        </form>
      </Modal>

      {/* Batch Monthly Payroll Modal */}
      <Modal open={showBatchModal} onClose={() => setShowBatchModal(false)} title="صرف مرتبات الشهر مجمعة للعاملين" size="xl">
        <form onSubmit={handlePayBatch} className="space-y-4 text-xs">
          <div className="grid gap-3 md:grid-cols-3">
            <Input label="عن شهر *" type="month" value={batchMonth} onChange={(e) => setBatchMonth(e.target.value)} required />
            <Input label="تاريخ الصرف *" type="date" value={batchDate} onChange={(e) => setBatchDate(e.target.value)} required />
            <Select label="هيتصرف من أي خزينة / بنك؟ *" value={batchTreasuryId} onChange={(e) => setBatchTreasuryId(e.target.value)} required>
              <option value="">— اختر الخزينة / البنك الدافع —</option>
              {treasuries.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} {t.current_balance_minor !== undefined ? `— الرصيد: ${formatMoney(Number(t.current_balance_minor))}` : ''}
                </option>
              ))}
            </Select>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-100 dark:bg-slate-800">
                <tr>
                  <th className="p-2">صرف</th>
                  <th className="p-2">الموظف</th>
                  <th className="p-2">الوظيفة</th>
                  <th className="p-2">المبلغ المصروف (ج.م)</th>
                  <th className="p-2">ملاحظات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {batchRows.map((row, idx) => (
                  <tr key={row.employeeId}>
                    <td className="p-2">
                      <input
                        type="checkbox"
                        checked={row.selected}
                        onChange={(e) => setBatchRows((p) => p.map((r, i) => (i === idx ? { ...r, selected: e.target.checked } : r)))}
                      />
                    </td>
                    <td className="p-2 font-bold">{row.code} — {row.name}</td>
                    <td className="p-2 text-slate-500">{row.jobTitle || '—'}</td>
                    <td className="p-2">
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={row.amount}
                        onChange={(e) => setBatchRows((p) => p.map((r, i) => (i === idx ? { ...r, amount: e.target.value } : r)))}
                        className="w-32 rounded-lg border border-slate-300 px-2 py-1 font-mono dark:border-slate-700 dark:bg-slate-800"
                      />
                    </td>
                    <td className="p-2">
                      <input
                        type="text"
                        value={row.notes}
                        onChange={(e) => setBatchRows((p) => p.map((r, i) => (i === idx ? { ...r, notes: e.target.value } : r)))}
                        placeholder="اختياري..."
                        className="w-full rounded-lg border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-800"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-emerald-50 p-3 dark:bg-emerald-950/40">
            <div className="font-bold text-emerald-900 dark:text-emerald-200">
              إجمالي المرتبات المحددة للصرف:{' '}
              <span className="font-mono text-base font-black">{formatMoney(batchSelectedTotalMinor)}</span>
            </div>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" onClick={() => setShowBatchModal(false)}>إلغاء</Button>
              <Button type="submit" variant="emerald" disabled={batchSelectedTotalMinor <= 0}>
                اعتماد وصرف المرتبات من الخزينة
              </Button>
            </div>
          </div>
        </form>
      </Modal>

      <DocumentInspectorModal target={inspectDoc} onClose={() => setInspectDoc(null)} />
    </div>
  );
}
