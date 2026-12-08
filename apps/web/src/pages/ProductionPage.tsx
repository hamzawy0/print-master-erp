import React, { useEffect, useMemo, useState } from 'react';
import {
  calculatePaperAndPrintCost,
  formatMoney,
  formatQty,
  STANDARD_PAGE_SIZES,
  STANDARD_SHEET_SIZES,
} from '@print-master/shared';
import { Calculator, CheckCircle2, Edit3, Factory, FlaskConical, Layers, Plus, Printer, Trash2, Wrench } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useCustomization } from '../lib/customization.tsx';
import { useUndoDelete } from '../lib/undoDelete.tsx';
import { EnterpriseTable } from '../components/EnterpriseTable.tsx';
import { Button, Card, Input, Modal, SearchSelect, Select, StatusBadge, Tabs } from '../components/ui.tsx';

export function ProductionPage({ onToast }: { onToast: (msg: string, type?: 'ok' | 'err') => void }) {
  const { openDocPrint, consumePendingAction } = useCustomization();
  const { requestDelete } = useUndoDelete();

  const [tab, setTab] = useState<'orders' | 'calculator' | 'samples' | 'quality' | 'machines'>('orders');
  const [orders, setOrders] = useState<Array<Record<string, unknown>>>([]);
  const [samples, setSamples] = useState<Array<Record<string, unknown>>>([]);
  const [qualityLogs, setQualityLogs] = useState<Array<Record<string, unknown>>>([]);
  const [machines, setMachines] = useState<Array<Record<string, unknown>>>([]);
  const [maintLogs, setMaintLogs] = useState<Array<Record<string, unknown>>>([]);
  const [items, setItems] = useState<Array<{ id: number; code: string; name: string; base_uom_id: number; item_type: string }>>([]);
  const [customers, setCustomers] = useState<Array<{ id: number; name: string }>>([]);

  // Paper Calculator live state
  const [calcInput, setCalcInput] = useState({
    pageCount: 160,
    copyCount: 2000,
    extraCopies: 50,
    pageWidthMm: 176,
    pageHeightMm: 250,
    sheetWidthMm: 700,
    sheetHeightMm: 1000,
    paperGsm: 80,
    printSides: 2 as 1 | 2,
    wastePct: 5,
    paperPricePerTon: 48000,
    platesCount: 10,
    plateUnitCost: 150,
    inkCostTotal: 2500,
    coverUnitCost: 3.5,
    bindingUnitCost: 2.5,
    laborCost: 4000,
    electricityCost: 900,
    machineHours: 8,
    machineHourlyRate: 450,
    maintenanceCost: 300,
    overheadCost: 1200,
  });

  const liveCalc = useMemo(() => calculatePaperAndPrintCost(calcInput), [calcInput]);

  // Production Order Modal (New & Edit)
  const [showNewPo, setShowNewPo] = useState(false);
  const [editingPoId, setEditingPoId] = useState<number | null>(null);
  const [poForm, setPoForm] = useState({
    customerId: '',
    itemId: '',
    qtyOrdered: '1000',
    pageCount: '160',
    trimSize: 'B5 17.6×25 سم',
    paperGsm: '80',
    targetDeliveryDate: new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10),
    estimatedCost: liveCalc.totalEstimatedCost,
    primaryMachineId: '',
    notes: '',
  });

  // Machine Edit Modal
  const [editMachine, setEditMachine] = useState<{ id: number; name: string; hourlyRate: string; nextPmDueDate: string } | null>(null);

  const [issuePoId, setIssuePoId] = useState<number | null>(null);
  const [issueItemId, setIssueItemId] = useState('');
  const [issueQty, setIssueQty] = useState('5000');

  const [completePoId, setCompletePoId] = useState<number | null>(null);
  const [compGoodQty, setCompGoodQty] = useState('950');
  const [compScrapQty, setCompScrapQty] = useState('50');
  const [compScrapVal, setCompScrapVal] = useState('0');

  const [showSample, setShowSample] = useState(false);
  const [smpForm, setSmpForm] = useState({ customerId: '', itemId: '', qty: '2', isPaid: false, fee: '0', materialCost: '150' });

  const [showMaint, setShowMaint] = useState(false);
  const [maintForm, setMaintForm] = useState({ machineId: '', maintType: 'PREVENTIVE', downtimeMinutes: '60', laborCost: '400', technicianName: '', notes: '' });

  // Quick inline book/product creation inside New Production Order modal
  const [showQuickBook, setShowQuickBook] = useState(false);
  const [quickBookTitle, setQuickBookTitle] = useState('');
  const [quickBookPrice, setQuickBookPrice] = useState('50');

  const handleQuickAddBook = async () => {
    if (!quickBookTitle.trim()) {
      onToast('أدخل اسم الكتاب أو المنتج أولًا', 'err');
      return;
    }
    try {
      const created = await apiRequest<{ itemId?: number; bookId?: number; code?: string }>('/api/books', {
        method: 'POST',
        body: {
          title: quickBookTitle.trim(),
          editionYear: new Date().getFullYear(),
          printRunNo: 1,
          pageCount: Number(poForm.pageCount || 160),
          trimSize: poForm.trimSize || '170x240 مم',
          standardCost: 0,
          defaultSellingPrice: Number(quickBookPrice || 0),
        },
      });
      await loadAll();
      if (created.itemId) setPoForm((p) => ({ ...p, itemId: String(created.itemId) }));
      setShowQuickBook(false);
      setQuickBookTitle('');
      onToast(`تم إنشاء الكتاب (${created.code ?? ''}) وتحديده تلقائيًا في أمر التشغيل`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'تعذر إنشاء الكتاب السريع', 'err');
    }
  };

  const loadAll = async () => {
    const [po, sm, qc, mc, mn, it, cs] = await Promise.all([
      apiRequest<Array<Record<string, unknown>>>('/api/production-orders').catch(() => []),
      apiRequest<Array<Record<string, unknown>>>('/api/samples').catch(() => []),
      apiRequest<Array<Record<string, unknown>>>('/api/quality-inspections').catch(() => []),
      apiRequest<Array<Record<string, unknown>>>('/api/machines').catch(() => []),
      apiRequest<Array<Record<string, unknown>>>('/api/maintenance-logs').catch(() => []),
      apiRequest<typeof items>('/api/items').catch(() => []),
      apiRequest<typeof customers>('/api/customers').catch(() => []),
    ]);
    setOrders(po);
    setSamples(sm);
    setQualityLogs(qc);
    setMachines(mc);
    setMaintLogs(mn);
    setItems(it);
    setCustomers(cs);
  };

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    if (consumePendingAction('new_production')) {
      setEditingPoId(null);
      setShowNewPo(true);
    }
    if (consumePendingAction('open_calculator')) {
      setTab('calculator');
    }
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          active={tab}
          onChange={(id) => setTab(id as typeof tab)}
          tabs={[
            { id: 'orders', label: 'أوامر التشغيل والمراحل', count: orders.length },
            { id: 'calculator', label: 'حاسبة الورق والتكاليف' },
            { id: 'samples', label: 'دورة العينات', count: samples.length },
            { id: 'quality', label: 'فحص الجودة', count: qualityLogs.length },
            { id: 'machines', label: 'الماكينات والصيانة', count: machines.length },
          ]}
        />
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => setShowSample(true)}>
            <FlaskConical className="h-4 w-4" /> طلب عينة
          </Button>
          <Button
            size="sm"
            onClick={() => {
              setEditingPoId(null);
              setPoForm({
                customerId: '',
                itemId: '',
                qtyOrdered: '1000',
                pageCount: '160',
                trimSize: 'B5 17.6×25 سم',
                paperGsm: '80',
                targetDeliveryDate: new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10),
                estimatedCost: liveCalc.totalEstimatedCost,
                primaryMachineId: '',
                notes: '',
              });
              setShowNewPo(true);
            }}
          >
            <Plus className="h-4 w-4" /> أمر تشغيل جديد
          </Button>
        </div>
      </div>

      {tab === 'orders' && (
        <Card title="أوامر التشغيل الصناعية والمراحل التسع (خامات ← تحت التشغيل ← منتج تام وهالك)">
          <EnterpriseTable
            screenCode="production_orders"
            title="أوامر التشغيل"
            rows={orders}
            columns={[
              { key: 'doc_no', label: 'رقم الأمر' },
              { key: 'item_name', label: 'المنتج / الكتاب' },
              { key: 'customer_name', label: 'العميل' },
              { key: 'qty_ordered_scaled', label: 'الكمية المطلوبة', render: (r) => formatQty(Number(r.qty_ordered_scaled), 0) },
              { key: 'qty_completed_scaled', label: 'المنفذ', render: (r) => formatQty(Number(r.qty_completed_scaled), 0) },
              { key: 'qty_scrap_scaled', label: 'الهالك', render: (r) => formatQty(Number(r.qty_scrap_scaled), 0) },
              { key: 'estimated_cost_minor', label: 'التكلفة التقديرية', render: (r) => r.estimated_cost_minor !== undefined ? formatMoney(Number(r.estimated_cost_minor)) : 'محجوب' },
              { key: 'actual_total_cost_minor', label: 'التكلفة الفعلية', render: (r) => r.actual_total_cost_minor !== undefined ? formatMoney(Number(r.actual_total_cost_minor)) : 'محجوب' },
              { key: 'target_delivery_date', label: 'تاريخ التسليم' },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
              {
                key: 'actions',
                label: 'تشغيل وطباعة وتعديل',
                render: (r) => (
                  <div className="flex gap-1">
                    <Button size="sm" variant="secondary" onClick={() => openDocPrint('PRODUCTION_ORDER', Number(r.id))} title="طباعة أمر التشغيل">
                      <Printer className="h-3.5 w-3.5" />
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => setIssuePoId(Number(r.id))}>
                      <Layers className="h-3.5 w-3.5" /> صرف خامات
                    </Button>
                    <Button size="sm" variant="emerald" onClick={() => setCompletePoId(Number(r.id))}>
                      <CheckCircle2 className="h-3.5 w-3.5" /> تام/هالك
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setEditingPoId(Number(r.id));
                        setPoForm((p) => ({
                          ...p,
                          qtyOrdered: String(Number(r.qty_ordered_scaled ?? 0) / 1_000_000),
                          targetDeliveryDate: String(r.target_delivery_date),
                          estimatedCost: String(Number(r.estimated_cost_minor ?? 0) / 10000),
                          notes: String(r.notes ?? ''),
                        }));
                        setShowNewPo(true);
                      }}
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() =>
                        requestDelete({
                          label: `أمر التشغيل ${String(r.doc_no)}`,
                          note: 'سيتم حذف أمر التشغيل أو إلغاؤه تلقائيًا إذا كانت عليه حركات صرف/إنتاج.',
                          onCommit: async () => {
                            const res = await apiRequest<{ mode: string }>(`/api/production-orders/${r.id}`, { method: 'DELETE' });
                            onToast(res.mode === 'DELETED' ? 'تم حذف أمر التشغيل' : 'تم إلغاء أمر التشغيل لوجود حركات صرف/إنتاج');
                            await loadAll();
                          },
                          onDone: (ok, msg) => {
                            if (!ok) onToast(msg, 'err');
                          },
                        })
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ),
              },
            ]}
          />
        </Card>
      )}

      {tab === 'calculator' && (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card title="حاسبة استهلاك الورق والتكاليف الصناعية للمطبعة" className="lg:col-span-2">
            <div className="grid gap-3 sm:grid-cols-3">
              <Input label="عدد صفحات الكتاب" type="number" value={calcInput.pageCount} onChange={(e) => setCalcInput({ ...calcInput, pageCount: Number(e.target.value) })} />
              <Input label="عدد النسخ المطلوبة" type="number" value={calcInput.copyCount} onChange={(e) => setCalcInput({ ...calcInput, copyCount: Number(e.target.value) })} />
              <Input label="نسخ إضافية احتياطية" type="number" value={calcInput.extraCopies} onChange={(e) => setCalcInput({ ...calcInput, extraCopies: Number(e.target.value) })} />

              <Select
                label="مقاس الصفحة القياسي"
                onChange={(e) => {
                  const found = STANDARD_PAGE_SIZES.find((p) => p.code === e.target.value);
                  if (found) setCalcInput({ ...calcInput, pageWidthMm: found.widthMm, pageHeightMm: found.heightMm });
                }}
              >
                <option value="">مخصص أو اختر مقاس...</option>
                {STANDARD_PAGE_SIZES.map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}
              </Select>
              <Input label="عرض الصفحة (مم)" type="number" value={calcInput.pageWidthMm} onChange={(e) => setCalcInput({ ...calcInput, pageWidthMm: Number(e.target.value) })} />
              <Input label="ارتفاع الصفحة (مم)" type="number" value={calcInput.pageHeightMm} onChange={(e) => setCalcInput({ ...calcInput, pageHeightMm: Number(e.target.value) })} />

              <Select
                label="مقاس فرخ الورق"
                onChange={(e) => {
                  const found = STANDARD_SHEET_SIZES.find((s) => s.code === e.target.value);
                  if (found) setCalcInput({ ...calcInput, sheetWidthMm: found.widthMm, sheetHeightMm: found.heightMm });
                }}
              >
                <option value="">مخصص أو اختر فرخ...</option>
                {STANDARD_SHEET_SIZES.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
              </Select>
              <Input label="وزن الورق (GSM)" type="number" value={calcInput.paperGsm} onChange={(e) => setCalcInput({ ...calcInput, paperGsm: Number(e.target.value) })} />
              <Select label="أوجه الطباعة" value={calcInput.printSides} onChange={(e) => setCalcInput({ ...calcInput, printSides: Number(e.target.value) as 1 | 2 })}>
                <option value={2}>وجهين (2 Sides)</option>
                <option value={1}>وجه واحد (1 Side)</option>
              </Select>

              <Input label="نسبة الهالك %" type="number" step="0.5" value={calcInput.wastePct} onChange={(e) => setCalcInput({ ...calcInput, wastePct: Number(e.target.value) })} />
              <Input label="سعر طن الورق (ج.م)" type="number" value={calcInput.paperPricePerTon} onChange={(e) => setCalcInput({ ...calcInput, paperPricePerTon: Number(e.target.value) })} />
              <Input label="تكلفة الأحبار الإجمالية" type="number" value={calcInput.inkCostTotal} onChange={(e) => setCalcInput({ ...calcInput, inkCostTotal: Number(e.target.value) })} />

              <Input label="عدد الألواح (الزنكات)" type="number" value={calcInput.platesCount} onChange={(e) => setCalcInput({ ...calcInput, platesCount: Number(e.target.value) })} />
              <Input label="سعر اللوح الواحد" type="number" value={calcInput.plateUnitCost} onChange={(e) => setCalcInput({ ...calcInput, plateUnitCost: Number(e.target.value) })} />
              <Input label="تكلفة الغلاف للنسخة" type="number" step="0.1" value={calcInput.coverUnitCost} onChange={(e) => setCalcInput({ ...calcInput, coverUnitCost: Number(e.target.value) })} />

              <Input label="تكلفة التجليد للنسخة" type="number" step="0.1" value={calcInput.bindingUnitCost} onChange={(e) => setCalcInput({ ...calcInput, bindingUnitCost: Number(e.target.value) })} />
              <Input label="العمالة المباشرة" type="number" value={calcInput.laborCost} onChange={(e) => setCalcInput({ ...calcInput, laborCost: Number(e.target.value) })} />
              <Input label="الكهرباء والمرافق" type="number" value={calcInput.electricityCost} onChange={(e) => setCalcInput({ ...calcInput, electricityCost: Number(e.target.value) })} />

              <Input label="ساعات تشغيل الماكينة" type="number" value={calcInput.machineHours} onChange={(e) => setCalcInput({ ...calcInput, machineHours: Number(e.target.value) })} />
              <Input label="تكلفة ساعة الماكينة" type="number" value={calcInput.machineHourlyRate} onChange={(e) => setCalcInput({ ...calcInput, machineHourlyRate: Number(e.target.value) })} />
              <Input label="صيانة ومصروفات غير مباشرة" type="number" value={calcInput.overheadCost} onChange={(e) => setCalcInput({ ...calcInput, overheadCost: Number(e.target.value) })} />
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button
                variant="secondary"
                onClick={async () => {
                  const saved = await apiRequest<{ docNo: string }>('/api/production/calculate-paper', {
                    method: 'POST',
                    body: { save: true, input: calcInput },
                  });
                  onToast(`تم حفظ المقايسة برقم ${saved.docNo}`);
                }}
              >
                <Calculator className="h-4 w-4" /> حفظ المقايسة
              </Button>
            </div>
          </Card>

          <Card title="ملخص المقايسة والاستهلاك الفوري (Decimal)">
            <div className="space-y-2.5 text-xs">
              <div className="flex justify-between"><span>الصفحات في الفرخ (وجهين):</span><strong>{liveCalc.pagesPerFullSheet} صفحة</strong></div>
              <div className="flex justify-between"><span>عدد الملازم بالنسخة:</span><strong>{liveCalc.signaturesPerCopy} ملزمة</strong></div>
              <div className="flex justify-between"><span>الأفراخ الصافية:</span><strong>{liveCalc.netSheetsRequired} فرخ</strong></div>
              <div className="flex justify-between text-amber-600"><span>أفراخ الهالك:</span><strong>{liveCalc.wasteSheets} فرخ</strong></div>
              <div className="flex justify-between border-t pt-2 dark:border-slate-800"><span>إجمالي الأفراخ المطلوبة:</span><strong className="text-indigo-600">{liveCalc.totalSheetsRequired} فرخ</strong></div>
              <div className="flex justify-between"><span>عدد الرزم (500 فرخ):</span><strong>{liveCalc.reamsRequired} رزمة</strong></div>
              <div className="flex justify-between"><span>الوزن الإجمالي للورق:</span><strong>{liveCalc.totalWeightKg} كجم ({liveCalc.totalWeightTons} طن)</strong></div>
              <div className="mt-3 space-y-1.5 border-t pt-3 dark:border-slate-800">
                <div className="flex justify-between"><span>تكلفة الورق:</span><span>{liveCalc.estimatedPaperCost} ج.م</span></div>
                <div className="flex justify-between"><span>الزنكات والأحبار:</span><span>{(Number(liveCalc.platesCost) + Number(liveCalc.inkCost)).toFixed(2)} ج.م</span></div>
                <div className="flex justify-between"><span>الأغلفة والتجليد:</span><span>{(Number(liveCalc.coversCost) + Number(liveCalc.bindingCost)).toFixed(2)} ج.م</span></div>
                <div className="flex justify-between"><span>العمالة والكهرباء والماكينة:</span><span>{(Number(liveCalc.directLaborCost) + Number(liveCalc.electricityCost) + Number(liveCalc.machineCost)).toFixed(2)} ج.م</span></div>
                <div className="flex justify-between border-t pt-2 text-sm font-extrabold text-emerald-600 dark:border-slate-800">
                  <span>التكلفة الإجمالية التقديرية:</span>
                  <span>{liveCalc.totalEstimatedCost} ج.م</span>
                </div>
                <div className="flex justify-between text-sm font-bold text-indigo-600">
                  <span>تكلفة النسخة الواحدة:</span>
                  <span>{liveCalc.estimatedCostPerCopy} ج.م</span>
                </div>
              </div>
            </div>
          </Card>
        </div>
      )}

      {tab === 'samples' && (
        <Card title="إدارة العينات واعتماد العملاء">
          <EnterpriseTable
            screenCode="samples"
            title="طلبات العينات"
            rows={samples}
            columns={[
              { key: 'doc_no', label: 'رقم العينة' },
              { key: 'customer_name', label: 'العميل' },
              { key: 'item_name', label: 'المنتج' },
              { key: 'is_paid', label: 'النوع', render: (r) => r.is_paid ? 'مدفوعة' : 'مجانية' },
              { key: 'total_cost_minor', label: 'التكلفة', render: (r) => r.total_cost_minor !== undefined ? formatMoney(Number(r.total_cost_minor)) : 'محجوب' },
              { key: 'customer_approval_status', label: 'اعتماد العميل', render: (r) => <StatusBadge status={String(r.customer_approval_status)} /> },
              { key: 'status', label: 'حالة العينة', render: (r) => <StatusBadge status={String(r.status)} /> },
              {
                key: 'actions',
                label: 'إجراءات',
                render: (r) => (
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={async () => {
                        await apiRequest(`/api/samples/${r.id}/approve-client`, {
                          method: 'POST',
                          body: { approvalStatus: 'APPROVED' },
                        });
                        onToast('تم تسجيل اعتماد العميل للعينة');
                        await loadAll();
                      }}
                    >
                      اعتماد العميل
                    </Button>
                    {!r.converted_to_finished && (
                      <Button
                        size="sm"
                        variant="emerald"
                        onClick={async () => {
                          await apiRequest(`/api/samples/${r.id}/convert-to-finished`, { method: 'POST', body: {} });
                          onToast('تم تحويل العينة إلى مخزن المنتج التام');
                          await loadAll();
                        }}
                      >
                        تحويل لمنتج تام
                      </Button>
                    )}
                  </div>
                ),
              },
            ]}
          />
        </Card>
      )}

      {tab === 'quality' && (
        <Card title="سجل فحص الجودة والعيوب">
          <EnterpriseTable
            screenCode="quality_inspections"
            title="فحوصات الجودة"
            rows={qualityLogs}
            columns={[
              { key: 'doc_no', label: 'رقم الفحص' },
              { key: 'inspection_type', label: 'نوع الفحص' },
              { key: 'production_order_no', label: 'أمر التشغيل' },
              { key: 'qty_inspected_scaled', label: 'المفحوص', render: (r) => formatQty(Number(r.qty_inspected_scaled), 0) },
              { key: 'qty_rejected_scaled', label: 'المرفوض', render: (r) => formatQty(Number(r.qty_rejected_scaled), 0) },
              { key: 'result', label: 'النتيجة', render: (r) => <StatusBadge status={String(r.result)} /> },
            ]}
          />
        </Card>
      )}

      {tab === 'machines' && (
        <div className="space-y-4">
          <Card
            title="الماكينات وخطوط الطباعة والتجليد"
            actions={<Button size="sm" onClick={() => setShowMaint(true)}><Wrench className="h-4 w-4" /> تسجيل صيانة</Button>}
          >
            <EnterpriseTable
              screenCode="machines"
              title="الماكينات"
              rows={machines}
              columns={[
                { key: 'code', label: 'الكود' },
                { key: 'name', label: 'الماكينة' },
                { key: 'machine_type', label: 'النوع' },
                { key: 'hourly_rate_minor', label: 'تكلفة الساعة', render: (r) => formatMoney(Number(r.hourly_rate_minor ?? 0)) },
                { key: 'running_hours_scaled', label: 'ساعات التشغيل', render: (r) => formatQty(Number(r.running_hours_scaled), 1) },
                { key: 'next_pm_due_date', label: 'موعد الصيانة الدورية' },
                { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
                {
                  key: 'actions',
                  label: 'إدارة',
                  render: (r) => (
                    <div className="flex gap-1">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          setEditMachine({
                            id: Number(r.id),
                            name: String(r.name),
                            hourlyRate: String(Number(r.hourly_rate_minor ?? 0) / 10000),
                            nextPmDueDate: String(r.next_pm_due_date ?? ''),
                          })
                        }
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() =>
                          requestDelete({
                            label: `الماكينة ${String(r.name)}`,
                            note: 'سيتم حذف الماكينة أو تكهينها تلقائيًا إذا كانت عليها سجلات تشغيل/صيانة.',
                            onCommit: async () => {
                              const res = await apiRequest<{ mode: string }>(`/api/machines/${r.id}`, { method: 'DELETE' });
                              onToast(res.mode === 'DELETED' ? 'تم حذف الماكينة' : 'تم تكهين الماكينة لوجود سجلات تشغيل/صيانة');
                              await loadAll();
                            },
                            onDone: (ok, msg) => {
                              if (!ok) onToast(msg, 'err');
                            },
                          })
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ),
                },
              ]}
            />
          </Card>
          <Card title="سجل الصيانة الوقائية والأعطال">
            <EnterpriseTable
              screenCode="maintenance_logs"
              title="سجل الصيانة"
              rows={maintLogs}
              columns={[
                { key: 'doc_no', label: 'رقم الصيانة' },
                { key: 'machine_name', label: 'الماكينة' },
                { key: 'maint_type', label: 'النوع' },
                { key: 'downtime_minutes', label: 'مدة التوقف (دقيقة)' },
                { key: 'total_cost_minor', label: 'التكلفة', render: (r) => formatMoney(Number(r.total_cost_minor)) },
                { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
              ]}
            />
          </Card>
        </div>
      )}

      {/* Machine Edit Modal */}
      <Modal open={Boolean(editMachine)} onClose={() => setEditMachine(null)} title="تعديل بيانات الماكينة" size="md">
        {editMachine && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await apiRequest(`/api/machines/${editMachine.id}`, {
                method: 'PUT',
                body: {
                  name: editMachine.name,
                  hourlyRate: Number(editMachine.hourlyRate || 0),
                  nextPmDueDate: editMachine.nextPmDueDate || null,
                },
              });
              onToast('تم تعديل بيانات الماكينة');
              setEditMachine(null);
              await loadAll();
            }}
            className="space-y-3"
          >
            <Input label="اسم الماكينة" value={editMachine.name} onChange={(e) => setEditMachine({ ...editMachine, name: e.target.value })} required />
            <Input label="تكلفة الساعة (ج.م)" type="number" step="0.01" value={editMachine.hourlyRate} onChange={(e) => setEditMachine({ ...editMachine, hourlyRate: e.target.value })} required />
            <Input label="موعد الصيانة الدورية القادم" type="date" value={editMachine.nextPmDueDate} onChange={(e) => setEditMachine({ ...editMachine, nextPmDueDate: e.target.value })} />
            <div className="flex justify-end"><Button type="submit">حفظ التعديلات</Button></div>
          </form>
        )}
      </Modal>

      {/* New / Edit Production Order Modal */}
      <Modal open={showNewPo} onClose={() => setShowNewPo(false)} title={editingPoId ? 'تعديل أمر التشغيل' : 'إنشاء أمر تشغيل إنتاجي جديد'}>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              if (editingPoId) {
                await apiRequest(`/api/production-orders/${editingPoId}`, {
                  method: 'PUT',
                  body: {
                    qtyOrdered: Number(poForm.qtyOrdered),
                    targetDeliveryDate: poForm.targetDeliveryDate,
                    estimatedCost: Number(poForm.estimatedCost),
                    notes: poForm.notes || null,
                  },
                });
                onToast('تم تحديث أمر التشغيل بنجاح');
              } else {
                const res = await apiRequest<{ docNo: string }>('/api/production-orders', {
                  method: 'POST',
                  body: {
                    customerId: poForm.customerId ? Number(poForm.customerId) : null,
                    itemId: Number(poForm.itemId),
                    qtyOrdered: Number(poForm.qtyOrdered),
                    pageCount: Number(poForm.pageCount),
                    trimSize: poForm.trimSize,
                    paperGsm: Number(poForm.paperGsm),
                    targetDeliveryDate: poForm.targetDeliveryDate,
                    estimatedCost: Number(poForm.estimatedCost),
                    primaryMachineId: poForm.primaryMachineId ? Number(poForm.primaryMachineId) : null,
                  },
                });
                onToast(`تم إصدار أمر التشغيل ${res.docNo} بالمراحل التسع`);
              }
              setShowNewPo(false);
              await loadAll();
            } catch (err) {
              onToast(err instanceof Error ? err.message : 'فشل حفظ أمر التشغيل', 'err');
            }
          }}
          className="space-y-3"
        >
          <div className="grid gap-3 md:grid-cols-2">
            {!editingPoId && (
              <>
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">المنتج / الكتاب المراد تصنيعه *</span>
                    <button
                      type="button"
                      onClick={() => setShowQuickBook((v) => !v)}
                      className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:text-indigo-300"
                    >
                      {showQuickBook ? 'إغلاق السريع' : '+ كتاب / منتج سريع'}
                    </button>
                  </div>
                  <SearchSelect
                    value={poForm.itemId}
                    onChange={(val) => setPoForm({ ...poForm, itemId: val })}
                    options={items.map((it) => ({
                      value: String(it.id),
                      label: `${it.code} - ${it.name}`,
                    }))}
                    placeholder="ابحث عن الكتاب أو المنتج..."
                    required
                  />
                </div>
                <SearchSelect
                  label="العميل (اختياري)"
                  value={poForm.customerId}
                  onChange={(val) => setPoForm({ ...poForm, customerId: val })}
                  options={[
                    { value: '', label: 'إنتاج للمخزن (بدون عميل محدد)' },
                    ...customers.map((c) => ({ value: String(c.id), label: c.name })),
                  ]}
                  placeholder="ابحث عن العميل أو اختر للمخزن..."
                />
                {showQuickBook && (
                  <div className="md:col-span-2 space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 dark:border-indigo-900/50 dark:bg-indigo-950/30">
                    <div className="text-xs font-bold text-indigo-800 dark:text-indigo-200">
                      إضافة كتاب / منتج جديد سريع وتحديده تلقائيًا بأمر التشغيل
                    </div>
                    <div className="grid gap-2 md:grid-cols-3">
                      <Input
                        label="اسم الكتاب / المنتج *"
                        value={quickBookTitle}
                        onChange={(e) => setQuickBookTitle(e.target.value)}
                        placeholder="مثال: كتاب رياض الأطفال لمدرسة بيت آل النبي"
                      />
                      <Input
                        label="سعر البيع الافتراضي (ج.م)"
                        type="number"
                        step="0.01"
                        value={quickBookPrice}
                        onChange={(e) => setQuickBookPrice(e.target.value)}
                      />
                      <div className="flex items-end">
                        <Button type="button" size="sm" variant="emerald" onClick={() => void handleQuickAddBook()}>
                          حفظ واختيار فورًا
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
            <Input label="الكمية المطلوبة" type="number" value={poForm.qtyOrdered} onChange={(e) => setPoForm({ ...poForm, qtyOrdered: e.target.value })} required />
            <Input label="تاريخ التسليم المستهدف" type="date" value={poForm.targetDeliveryDate} onChange={(e) => setPoForm({ ...poForm, targetDeliveryDate: e.target.value })} required />
            {!editingPoId && <Input label="عدد الصفحات" type="number" value={poForm.pageCount} onChange={(e) => setPoForm({ ...poForm, pageCount: e.target.value })} />}
            <Input label="التكلفة التقديرية" type="number" step="0.01" value={poForm.estimatedCost} onChange={(e) => setPoForm({ ...poForm, estimatedCost: e.target.value })} />
            {editingPoId && <Input className="md:col-span-2" label="ملاحظات" value={poForm.notes} onChange={(e) => setPoForm({ ...poForm, notes: e.target.value })} />}
          </div>
          <div className="flex justify-end"><Button type="submit"><Factory className="h-4 w-4" /> {editingPoId ? 'حفظ التعديلات' : 'إصدار أمر التشغيل'}</Button></div>
        </form>
      </Modal>

      {/* Issue Materials Modal */}
      <Modal open={Boolean(issuePoId)} onClose={() => setIssuePoId(null)} title="صرف خامات من المخزن إلى تحت التشغيل (WIP)" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const it = items.find((x) => String(x.id) === issueItemId)!;
              await apiRequest(`/api/production-orders/${issuePoId}/issue-materials`, {
                method: 'POST',
                body: { lines: [{ itemId: Number(issueItemId), uomId: it.base_uom_id, qty: Number(issueQty) }] },
              });
              onToast('تم صرف الخامات وترحيل القيد لحساب تحت التشغيل WIP');
              setIssuePoId(null);
              await loadAll();
            } catch (err) {
              onToast(err instanceof Error ? err.message : 'تعذر صرف الخامات', 'err');
            }
          }}
          className="space-y-3"
        >
          <Select label="الخامة (ورق / حبر / تغليف)" value={issueItemId} onChange={(e) => setIssueItemId(e.target.value)} required>
            <option value="">اختر الخامة...</option>
            {items.filter((i) => i.item_type !== 'BOOK').map((it) => <option key={it.id} value={it.id}>{it.code} - {it.name}</option>)}
          </Select>
          <Input label="الكمية المنصرفة بالوحدة الأساسية" type="number" step="0.01" value={issueQty} onChange={(e) => setIssueQty(e.target.value)} required />
          <div className="flex justify-end"><Button type="submit">تنفيذ الصرف والترحيل</Button></div>
        </form>
      </Modal>

      {/* Complete Production Modal */}
      <Modal open={Boolean(completePoId)} onClose={() => setCompletePoId(null)} title="تحويل تحت التشغيل إلى منتج تام + هالك" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await apiRequest(`/api/production-orders/${completePoId}/complete`, {
                method: 'POST',
                body: {
                  goodQty: Number(compGoodQty),
                  scrapQty: Number(compScrapQty),
                  scrapRecoverableValue: Number(compScrapVal),
                  isFinalBatch: true,
                },
              });
              onToast('تم إقفال التشغيل وترحيل المنتج التام والهالك إلى المخازن والمحاسبة');
              setCompletePoId(null);
              await loadAll();
            } catch (err) {
              onToast(err instanceof Error ? err.message : 'تعذر الإقفال', 'err');
            }
          }}
          className="space-y-3"
        >
          <Input label="الكمية السليمة (المنتج التام)" type="number" value={compGoodQty} onChange={(e) => setCompGoodQty(e.target.value)} required />
          <Input label="كمية الهالك" type="number" value={compScrapQty} onChange={(e) => setCompScrapQty(e.target.value)} />
          <Input label="القيمة الاستردادية للهالك (ج.م)" type="number" step="0.01" value={compScrapVal} onChange={(e) => setCompScrapVal(e.target.value)} />
          <div className="flex justify-end"><Button type="submit" variant="emerald">اعتماد الإتمام والترحيل</Button></div>
        </form>
      </Modal>

      {/* Sample Modal */}
      <Modal open={showSample} onClose={() => setShowSample(false)} title="طلب عينة لعميل" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            await apiRequest('/api/samples', {
              method: 'POST',
              body: {
                customerId: Number(smpForm.customerId),
                itemId: Number(smpForm.itemId),
                qty: Number(smpForm.qty),
                isPaid: smpForm.isPaid,
                fee: Number(smpForm.fee),
                materialCost: Number(smpForm.materialCost),
                deliverImmediately: true,
              },
            });
            onToast('تم تسجيل العينة وإثبات تكلفتها');
            setShowSample(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          <Select label="العميل" value={smpForm.customerId} onChange={(e) => setSmpForm({ ...smpForm, customerId: e.target.value })} required>
            <option value="">اختر العميل...</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          <Select label="المنتج / الكتاب" value={smpForm.itemId} onChange={(e) => setSmpForm({ ...smpForm, itemId: e.target.value })} required>
            <option value="">اختر المنتج...</option>
            {items.map((it) => <option key={it.id} value={it.id}>{it.name}</option>)}
          </Select>
          <Input label="الكمية" type="number" value={smpForm.qty} onChange={(e) => setSmpForm({ ...smpForm, qty: e.target.value })} required />
          <Input label="تكلفة خامات وتجهيز العينة" type="number" step="0.01" value={smpForm.materialCost} onChange={(e) => setSmpForm({ ...smpForm, materialCost: e.target.value })} required />
          <label className="flex items-center gap-2 text-xs font-bold">
            <input type="checkbox" checked={smpForm.isPaid} onChange={(e) => setSmpForm({ ...smpForm, isPaid: e.target.checked })} />
            عينة مدفوعة الأجر؟
          </label>
          {smpForm.isPaid && (
            <Input label="رسوم العينة المحصلة من العميل" type="number" step="0.01" value={smpForm.fee} onChange={(e) => setSmpForm({ ...smpForm, fee: e.target.value })} />
          )}
          <div className="flex justify-end"><Button type="submit">تسجيل العينة</Button></div>
        </form>
      </Modal>

      {/* Maintenance Modal */}
      <Modal open={showMaint} onClose={() => setShowMaint(false)} title="تسجيل صيانة ماكينة" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            await apiRequest('/api/maintenance-logs', {
              method: 'POST',
              body: {
                machineId: Number(maintForm.machineId),
                maintType: maintForm.maintType,
                downtimeMinutes: Number(maintForm.downtimeMinutes),
                laborCost: Number(maintForm.laborCost),
                technicianName: maintForm.technicianName,
                notes: maintForm.notes,
              },
            });
            onToast('تم تسجيل الصيانة وإثبات تكلفتها محاسبيًا');
            setShowMaint(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          <Select label="الماكينة" value={maintForm.machineId} onChange={(e) => setMaintForm({ ...maintForm, machineId: e.target.value })} required>
            <option value="">اختر الماكينة...</option>
            {machines.map((m) => <option key={String(m.id)} value={String(m.id)}>{String(m.name)}</option>)}
          </Select>
          <Select label="نوع الصيانة" value={maintForm.maintType} onChange={(e) => setMaintForm({ ...maintForm, maintType: e.target.value })}>
            <option value="PREVENTIVE">صيانة وقائية</option>
            <option value="BREAKDOWN">إصلاح عطل</option>
          </Select>
          <Input label="مدة التوقف (دقائق)" type="number" value={maintForm.downtimeMinutes} onChange={(e) => setMaintForm({ ...maintForm, downtimeMinutes: e.target.value })} />
          <Input label="تكلفة الصيانة والأجور" type="number" step="0.01" value={maintForm.laborCost} onChange={(e) => setMaintForm({ ...maintForm, laborCost: e.target.value })} />
          <Input label="الفني المسؤول" value={maintForm.technicianName} onChange={(e) => setMaintForm({ ...maintForm, technicianName: e.target.value })} />
          <Input label="ملاحظات" value={maintForm.notes} onChange={(e) => setMaintForm({ ...maintForm, notes: e.target.value })} />
          <div className="flex justify-end"><Button type="submit">حفظ الصيانة</Button></div>
        </form>
      </Modal>
    </div>
  );
}
