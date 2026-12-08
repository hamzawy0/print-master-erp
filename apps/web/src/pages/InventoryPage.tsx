import React, { useEffect, useState } from 'react';
import { formatMoney, formatQty } from '@print-master/shared';
import {
  ArrowLeftRight,
  BarChart3,
  BookOpen,
  Edit3,
  Eye,
  Plus,
  Printer,
  Trash2,
  Warehouse,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useCustomization } from '../lib/customization.tsx';
import { useUndoDelete } from '../lib/undoDelete.tsx';
import { DocumentInspectorModal } from '../components/DocumentInspectorModal.tsx';
import { EnterpriseTable } from '../components/EnterpriseTable.tsx';
import { Badge, Button, Card, Input, Modal, Select, StatCard, StatusBadge, Tabs } from '../components/ui.tsx';

interface TrackingCardData {
  item: Record<string, unknown>;
  warehouseBalances: Array<Record<string, unknown>>;
  priceSummary: {
    defaultSellingPriceMinor: number;
    lastPurchasePriceMinor: number | null;
    minPurchasePriceMinor: number | null;
    maxPurchasePriceMinor: number | null;
    minSalePriceMinor: number | null;
    maxSalePriceMinor: number | null;
  };
  supplierPriceComparison: Array<{
    supplierId: number;
    supplierName: string;
    minPriceMinor: number;
    maxPriceMinor: number;
    lastPriceMinor: number;
    lastDate: string;
    invoiceCount: number;
    totalQtyScaled: number;
  }>;
  purchaseHistory: Array<Record<string, unknown>>;
  salesHistory: Array<Record<string, unknown>>;
  priceAgreements: Array<Record<string, unknown>>;
  movements: Array<Record<string, unknown>>;
}

export function InventoryPage({ onToast }: { onToast: (msg: string, type?: 'ok' | 'err') => void }) {
  const { openDocPrint, openReportPrint, consumePendingAction } = useCustomization();
  const { requestDelete } = useUndoDelete();
  const [tab, setTab] = useState<'balances' | 'vouchers' | 'items' | 'books' | 'ledger'>('balances');
  const [warehouses, setWarehouses] = useState<Array<Record<string, unknown>>>([]);
  const [balances, setBalances] = useState<Array<Record<string, unknown>>>([]);
  const [vouchers, setVouchers] = useState<Array<Record<string, unknown>>>([]);
  const [items, setItems] = useState<Array<Record<string, unknown>>>([]);
  const [books, setBooks] = useState<Array<Record<string, unknown>>>([]);
  const [ledger, setLedger] = useState<Array<Record<string, unknown>>>([]);
  const [uoms, setUoms] = useState<Array<{ id: number; name_ar: string }>>([]);

  // Item Tracking & Price Comparison Modal
  const [trackingCard, setTrackingCard] = useState<TrackingCardData | null>(null);
  const [tcTab, setTcTab] = useState<'prices' | 'movements' | 'warehouses'>('prices');

  // Stock Voucher Inspector
  const [inspectDoc, setInspectDoc] = useState<{ docType: string; docId: number; docNo: string; status?: string } | null>(null);

  // Warehouse add / edit modals
  const [showNewWh, setShowNewWh] = useState(false);
  const [newWhForm, setNewWhForm] = useState({ name: '', warehouseType: 'FINISHED_GOODS', allowNegativeStock: false });
  const [editWh, setEditWh] = useState<{ id: number; name: string; allowNegativeStock: boolean } | null>(null);

  // Item modal (create / edit)
  const [showItem, setShowItem] = useState(false);
  const [editingItemId, setEditingItemId] = useState<number | null>(null);
  const [itemForm, setItemForm] = useState({ name: '', barcode: '', itemType: 'PAPER', baseUomId: '', dimensions: '', weightGsm: '80', minStock: '100', reorderPoint: '200', defaultSellingPrice: '0', storageLocation: '' });

  // Book modal (create / edit)
  const [showBook, setShowBook] = useState(false);
  const [editingBookId, setEditingBookId] = useState<number | null>(null);
  const [bookForm, setBookForm] = useState({ title: '', subject: '', educationalStage: '', grade: '', semester: '', editionYear: '2026', printRunNo: '1', pageCount: '160', trimSize: '170x240 مم', standardCost: '20', defaultSellingPrice: '50' });

  // Stock Movement modal
  const [showMov, setShowMov] = useState(false);
  const [movForm, setMovForm] = useState({ docType: 'TRANSFER', fromWarehouseId: '', toWarehouseId: '', itemId: '', uomId: '', qty: '1', unitCost: '0', notes: '' });

  const loadAll = async () => {
    const [wh, bl, vc, it, bk, lg, um] = await Promise.all([
      apiRequest<Array<Record<string, unknown>>>('/api/warehouses'),
      apiRequest<Array<Record<string, unknown>>>('/api/inventory/balances'),
      apiRequest<Array<Record<string, unknown>>>('/api/stock-transactions'),
      apiRequest<Array<Record<string, unknown>>>('/api/items'),
      apiRequest<Array<Record<string, unknown>>>('/api/books'),
      apiRequest<Array<Record<string, unknown>>>('/api/inventory/ledger'),
      apiRequest<typeof uoms>('/api/uoms'),
    ]);
    setWarehouses(wh);
    setBalances(bl);
    setVouchers(vc);
    setItems(it);
    setBooks(bk);
    setLedger(lg);
    setUoms(um);
    if (um[0] && !itemForm.baseUomId) setItemForm((p) => ({ ...p, baseUomId: String(um[0].id) }));
  };

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    if (consumePendingAction('new_stock_tx')) {
      setShowMov(true);
    }
    if (consumePendingAction('new_item')) {
      setTab('items');
      setEditingItemId(null);
      setShowItem(true);
    }
    if (consumePendingAction('new_book')) {
      setTab('books');
      setEditingBookId(null);
      setShowBook(true);
    }
  });

  const openTrackingCard = async (itemId: number) => {
    const card = await apiRequest<TrackingCardData>(`/api/items/${itemId}/tracking-card`);
    setTrackingCard(card);
    setTcTab('prices');
  };

  const voucherTypeLabel: Record<string, string> = {
    OPENING: 'إذن رصيد افتتاحي',
    RECEIPT: 'إذن إضافة مخزني',
    ISSUE: 'إذن صرف مخزني',
    TRANSFER: 'إذن تحويل بين مخازن',
    STOCKTAKE_ADJUST: 'تسوية جرد',
    SCRAP: 'إذن إهلاك / دشت',
    PRODUCTION_OUT: 'صرف خامات تشغيل',
    PRODUCTION_IN: 'استلام منتج تام',
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        {warehouses.map((w) => (
          <div key={String(w.id)} className="relative">
            <StatCard
              label={String(w.name)}
              value={formatMoney(Number(w.total_value_minor ?? 0))}
              hint={`${String(w.code)} | ${String(w.account_code ?? '')}`}
              tone="sky"
            />
            <button
              onClick={() => setEditWh({ id: Number(w.id), name: String(w.name), allowNegativeStock: Boolean(w.allow_negative_stock) })}
              className="no-print absolute left-2 top-2 rounded p-1 text-slate-400 opacity-70 hover:bg-slate-200 hover:text-slate-700 hover:opacity-100 dark:hover:bg-slate-800"
              title="تعديل بيانات المخزن"
            >
              <Edit3 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          active={tab}
          onChange={(id) => setTab(id as typeof tab)}
          tabs={[
            { id: 'balances', label: 'أرصدة المخازن الستة', count: balances.length },
            { id: 'vouchers', label: 'إذونات الصرف والاستلام والتحويل', count: vouchers.length },
            { id: 'items', label: 'دليل الأصناف وتتبع الأسعار', count: items.length },
            { id: 'books', label: 'الكتب والإصدارات والطبعات', count: books.length },
            { id: 'ledger', label: 'سجل الحركات التفصيلي', count: ledger.length },
          ]}
        />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => setShowNewWh(true)}><Warehouse className="h-4 w-4" /> مخزن جديد</Button>
          <Button size="sm" variant="secondary" onClick={() => setShowMov(true)}><ArrowLeftRight className="h-4 w-4" /> إذن حركة/جرد/تحويل</Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setEditingBookId(null);
              setBookForm({ title: '', subject: '', educationalStage: '', grade: '', semester: '', editionYear: '2026', printRunNo: '1', pageCount: '160', trimSize: '170x240 مم', standardCost: '20', defaultSellingPrice: '50' });
              setShowBook(true);
            }}
          >
            <BookOpen className="h-4 w-4" /> كتاب وإصدار جديد
          </Button>
          <Button
            size="sm"
            onClick={() => {
              setEditingItemId(null);
              setItemForm({ name: '', barcode: '', itemType: 'PAPER', baseUomId: String(uoms[0]?.id ?? ''), dimensions: '', weightGsm: '80', minStock: '100', reorderPoint: '200', defaultSellingPrice: '0', storageLocation: '' });
              setShowItem(true);
            }}
          >
            <Plus className="h-4 w-4" /> صنف جديد
          </Button>
        </div>
      </div>

      {tab === 'balances' && (
        <Card title="أرصدة المخازن والتقييم المالي (مع فتح كارت تتبع ومقارنة أسعار كل صنف)">
          <EnterpriseTable
            screenCode="inventory_balances"
            title="أرصدة المخازن"
            rows={balances}
            columns={[
              { key: 'warehouse_name', label: 'المخزن' },
              { key: 'item_code', label: 'كود الصنف' },
              { key: 'item_name', label: 'الصنف / الإصدار' },
              { key: 'qty_on_hand_scaled', label: 'الرصيد الفعلي', render: (r) => <strong>{formatQty(Number(r.qty_on_hand_scaled), 2)} {String(r.base_uom_name)}</strong> },
              { key: 'qty_reserved_scaled', label: 'المحجوز', render: (r) => formatQty(Number(r.qty_reserved_scaled), 2) },
              { key: 'avg_cost_minor', label: 'متوسط التكلفة', render: (r) => r.avg_cost_minor !== undefined ? formatMoney(Number(r.avg_cost_minor)) : 'محجوب' },
              { key: 'total_value_minor', label: 'القيمة الإجمالية', render: (r) => r.total_value_minor !== undefined ? formatMoney(Number(r.total_value_minor)) : 'محجوب' },
              {
                key: 'actions',
                label: 'تتبع وأسعار',
                render: (r) => (
                  <Button size="sm" variant="secondary" onClick={() => void openTrackingCard(Number(r.item_id))}>
                    <BarChart3 className="h-3.5 w-3.5 text-indigo-600" /> كارت الصنف
                  </Button>
                ),
              },
            ]}
          />
        </Card>
      )}

      {tab === 'vouchers' && (
        <Card title="إذونات المخازن الرسمية (إذن صرف / إذن استلام / تحويل / جرد) — تفاصيل وطباعة فورية">
          <EnterpriseTable
            screenCode="stock_vouchers"
            title="إذونات المخازن"
            rows={vouchers}
            columns={[
              { key: 'doc_no', label: 'رقم الإذن', render: (r) => <span className="font-mono font-bold">{String(r.doc_no)}</span> },
              { key: 'doc_date', label: 'التاريخ' },
              { key: 'doc_type', label: 'نوع الإذن', render: (r) => voucherTypeLabel[String(r.doc_type)] ?? String(r.doc_type) },
              { key: 'from_warehouse_name', label: 'من مخزن', render: (r) => String(r.from_warehouse_name ?? '—') },
              { key: 'to_warehouse_name', label: 'إلى مخزن', render: (r) => String(r.to_warehouse_name ?? '—') },
              { key: 'lines_count', label: 'عدد الأصناف' },
              { key: 'notes', label: 'ملاحظات' },
              { key: 'created_by_name', label: 'المسؤول' },
              { key: 'status', label: 'الحالة', render: (r) => <StatusBadge status={String(r.status)} /> },
              {
                key: 'actions',
                label: 'تفاصيل وطباعة',
                render: (r) => (
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setInspectDoc({ docType: 'STOCK_TRANSACTION', docId: Number(r.id), docNo: String(r.doc_no), status: String(r.status) })}>
                      <Eye className="h-3.5 w-3.5" />
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => openDocPrint('STOCK_TRANSACTION', Number(r.id))}>
                      <Printer className="h-3.5 w-3.5" /> طباعة الإذن
                    </Button>
                  </div>
                ),
              },
            ]}
          />
        </Card>
      )}

      {tab === 'items' && (
        <Card title="الأصناف والخامات ومستلزمات الطباعة (كارت التتبع + مقارنة الأسعار + تعديل وحذف)">
          <EnterpriseTable
            screenCode="items"
            title="دليل الأصناف"
            rows={items}
            columns={[
              { key: 'code', label: 'الكود' },
              { key: 'name', label: 'اسم الصنف' },
              { key: 'item_type', label: 'النوع' },
              { key: 'base_uom_name', label: 'الوحدة الأساسية' },
              { key: 'total_qty_scaled', label: 'إجمالي المتاح', render: (r) => formatQty(Number(r.total_qty_scaled), 2) },
              { key: 'default_selling_price_minor', label: 'سعر البيع', render: (r) => formatMoney(Number(r.default_selling_price_minor)) },
              {
                key: 'actions',
                label: 'كارت التتبع وتعديل',
                render: (r) => (
                  <div className="flex gap-1">
                    <Button size="sm" variant="emerald" onClick={() => void openTrackingCard(Number(r.id))}>
                      <BarChart3 className="h-3.5 w-3.5" /> كارت الصنف والأسعار
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setEditingItemId(Number(r.id));
                        setItemForm({
                          name: String(r.name),
                          barcode: String(r.barcode ?? ''),
                          itemType: String(r.item_type),
                          baseUomId: String(r.base_uom_id),
                          dimensions: String(r.dimensions ?? ''),
                          weightGsm: String(Number(r.weight_gsm_scaled ?? 0) / 1000000),
                          minStock: String(Number(r.min_stock_scaled ?? 0) / 1000000),
                          reorderPoint: String(Number(r.reorder_point_scaled ?? 0) / 1000000),
                          defaultSellingPrice: String(Number(r.default_selling_price_minor ?? 0) / 10000),
                          storageLocation: String(r.storage_location ?? ''),
                        });
                        setShowItem(true);
                      }}
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() =>
                        requestDelete({
                          label: `الصنف ${String(r.name)}`,
                          note: 'سيتم حذف الصنف أو أرشفته تلقائيًا إذا ارتبط بحركات سابقة.',
                          onCommit: async () => {
                            const res = await apiRequest<{ mode: string }>(`/api/items/${r.id}`, { method: 'DELETE' });
                            onToast(res.mode === 'DELETED' ? 'تم حذف الصنف نهائيًا' : 'تمت أرشفة الصنف لوجود حركات مسجلة عليه');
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

      {tab === 'books' && (
        <Card title="إدارة الكتب المدرسية والملازم والإصدارات (كل طبعة لها SKU مستقل)">
          <EnterpriseTable
            screenCode="books"
            title="الكتب والإصدارات"
            rows={books}
            columns={[
              { key: 'code', label: 'كود الكتاب' },
              { key: 'title', label: 'اسم الكتاب' },
              { key: 'subject', label: 'المادة' },
              { key: 'educational_stage', label: 'المرحلة' },
              { key: 'grade', label: 'الصف' },
              {
                key: 'editions',
                label: 'الإصدارات والمخزون',
                render: (r) => {
                  const eds = (r.editions as Array<Record<string, unknown>>) ?? [];
                  return eds.map((e) => `${e.edition_year} ط${e.print_run_no} (${formatQty(Number(e.stock_qty_scaled), 0)})`).join(' | ');
                },
              },
              {
                key: 'actions',
                label: 'تعديل / حذف',
                render: (r) => (
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setEditingBookId(Number(r.id));
                        setBookForm((p) => ({
                          ...p,
                          title: String(r.title),
                          subject: String(r.subject ?? ''),
                          educationalStage: String(r.educational_stage ?? ''),
                          grade: String(r.grade ?? ''),
                          semester: String(r.semester ?? ''),
                        }));
                        setShowBook(true);
                      }}
                    >
                      <Edit3 className="h-3.5 w-3.5" /> تعديل
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() =>
                        requestDelete({
                          label: `الكتاب ${String(r.title)}`,
                          note: 'سيتم حذف الكتاب أو أرشفته تلقائيًا إذا ارتبط بإصدارات أو حركات.',
                          onCommit: async () => {
                            const res = await apiRequest<{ mode: string }>(`/api/books/${r.id}`, { method: 'DELETE' });
                            onToast(res.mode === 'DELETED' ? 'تم حذف الكتاب' : 'تمت أرشفة الكتاب لارتباطه بإصدارات/حركات');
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

      {tab === 'ledger' && (
        <Card title="دفتر حركة المخزون التفصيلي">
          <EnterpriseTable
            screenCode="stock_ledger"
            title="سجل حركات المخزون"
            rows={ledger}
            columns={[
              { key: 'doc_no', label: 'رقم الإذن' },
              { key: 'doc_date', label: 'التاريخ' },
              { key: 'doc_type', label: 'نوع الحركة' },
              { key: 'warehouse_name', label: 'المخزن' },
              { key: 'item_name', label: 'الصنف' },
              { key: 'movement_dir', label: 'الاتجاه' },
              { key: 'qty_uom_scaled', label: 'الكمية', render: (r) => `${formatQty(Number(r.qty_uom_scaled), 2)} ${String(r.uom_name)}` },
              { key: 'balance_after_scaled', label: 'الرصيد بعد الحركة', render: (r) => formatQty(Number(r.balance_after_scaled), 2) },
              {
                key: 'actions',
                label: 'طباعة',
                render: (r) => (
                  <Button size="sm" variant="secondary" onClick={() => openDocPrint('STOCK_TRANSACTION', Number(r.stock_transaction_id))}>
                    <Printer className="h-3.5 w-3.5" />
                  </Button>
                ),
              },
            ]}
          />
        </Card>
      )}

      {/* Item Tracking & Price Comparison Modal */}
      <Modal
        open={Boolean(trackingCard)}
        onClose={() => setTrackingCard(null)}
        title={`كارت تتبع الصنف ومقارنة الأسعار: ${String(trackingCard?.item.code ?? '')} — ${String(trackingCard?.item.name ?? '')}`}
        size="xl"
      >
        {trackingCard && (
          <div className="space-y-4 text-xs">
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="rounded-lg bg-indigo-50 p-3 dark:bg-indigo-950/40">
                <span className="text-slate-500">سعر البيع الافتراضي:</span>
                <strong className="block font-mono text-sm">{formatMoney(trackingCard.priceSummary.defaultSellingPriceMinor)}</strong>
              </div>
              <div className="rounded-lg bg-slate-100 p-3 dark:bg-slate-800">
                <span className="text-slate-500">آخر سعر شراء:</span>
                <strong className="block font-mono text-sm">
                  {trackingCard.priceSummary.lastPurchasePriceMinor !== null ? formatMoney(trackingCard.priceSummary.lastPurchasePriceMinor) : 'محجوب'}
                </strong>
              </div>
              <div className="rounded-lg bg-emerald-50 p-3 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                <span>أقل سعر شراء مسجل:</span>
                <strong className="block font-mono text-sm">
                  {trackingCard.priceSummary.minPurchasePriceMinor !== null ? formatMoney(trackingCard.priceSummary.minPurchasePriceMinor) : '—'}
                </strong>
              </div>
              <div className="rounded-lg bg-amber-50 p-3 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
                <span>أعلى سعر شراء مسجل:</span>
                <strong className="block font-mono text-sm">
                  {trackingCard.priceSummary.maxPurchasePriceMinor !== null ? formatMoney(trackingCard.priceSummary.maxPurchasePriceMinor) : '—'}
                </strong>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Tabs
                active={tcTab}
                onChange={(id) => setTcTab(id as typeof tcTab)}
                tabs={[
                  { id: 'prices', label: 'مقارنة الأسعار (موردين وعملاء)', count: trackingCard.supplierPriceComparison.length + trackingCard.salesHistory.length },
                  { id: 'movements', label: 'سجل الحركات بالرصيد التراكمي', count: trackingCard.movements.length },
                  { id: 'warehouses', label: 'توزيع الأرصدة بالمخازن', count: trackingCard.warehouseBalances.length },
                ]}
              />
              <Button
                size="sm"
                variant="emerald"
                onClick={() =>
                  openReportPrint({
                    title: `كارت الصنف والأسعار والحركات: ${String(trackingCard.item.name)} (${String(trackingCard.item.code)})`,
                    columns: [
                      { label: 'التاريخ' },
                      { label: 'رقم الإذن' },
                      { label: 'نوع الحركة' },
                      { label: 'المخزن' },
                      { label: 'الاتجاه' },
                      { label: 'الكمية' },
                      { label: 'سعر التكلفة' },
                      { label: 'الرصيد التراكمي' },
                    ],
                    rows: trackingCard.movements.map((m) => [
                      String(m.docDate),
                      String(m.docNo),
                      voucherTypeLabel[String(m.docType)] ?? String(m.docType),
                      String(m.warehouseName),
                      m.movementDir === 'IN' ? 'وارد +' : 'منصرف -',
                      `${formatQty(Number(m.qtyUomScaled), 2)} ${String(m.uomName)}`,
                      m.unitCostMinor !== null ? formatMoney(Number(m.unitCostMinor)) : '—',
                      formatQty(Number(m.runningQtyScaled), 2),
                    ]),
                    summary: [
                      { label: 'سعر البيع الافتراضي', value: formatMoney(trackingCard.priceSummary.defaultSellingPriceMinor) },
                      { label: 'أقل سعر شراء', value: trackingCard.priceSummary.minPurchasePriceMinor !== null ? formatMoney(trackingCard.priceSummary.minPurchasePriceMinor) : '—' },
                      { label: 'أعلى سعر شراء', value: trackingCard.priceSummary.maxPurchasePriceMinor !== null ? formatMoney(trackingCard.priceSummary.maxPurchasePriceMinor) : '—' },
                    ],
                  })
                }
              >
                <Printer className="h-3.5 w-3.5" /> طباعة كارت الصنف والأسعار
              </Button>
            </div>

            {tcTab === 'prices' && (
              <div className="space-y-4">
                <Card title="مقارنة أسعار الشراء بين الموردين">
                  <EnterpriseTable
                    screenCode="item_supplier_price_cmp"
                    title="مقارنة أسعار الموردين"
                    rows={trackingCard.supplierPriceComparison}
                    columns={[
                      { key: 'supplierName', label: 'المورد' },
                      { key: 'minPriceMinor', label: 'أقل سعر شراء', render: (r) => <span className="font-bold text-emerald-600">{formatMoney(Number(r.minPriceMinor))}</span> },
                      { key: 'maxPriceMinor', label: 'أعلى سعر شراء', render: (r) => <span className="font-bold text-rose-600">{formatMoney(Number(r.maxPriceMinor))}</span> },
                      { key: 'lastPriceMinor', label: 'آخر سعر توريد', render: (r) => formatMoney(Number(r.lastPriceMinor)) },
                      { key: 'lastDate', label: 'تاريخ آخر فاتورة' },
                      { key: 'invoiceCount', label: 'عدد الفواتير' },
                      { key: 'totalQtyScaled', label: 'إجمالي الكمية', render: (r) => formatQty(Number(r.totalQtyScaled), 2) },
                    ]}
                  />
                </Card>

                <div className="grid gap-4 lg:grid-cols-2">
                  <Card title="سجل أسعار الشراء التفصيلي">
                    <EnterpriseTable
                      screenCode="item_purchase_prices"
                      title="أسعار الشراء"
                      rows={trackingCard.purchaseHistory}
                      columns={[
                        { key: 'invoiceDate', label: 'التاريخ' },
                        { key: 'docNo', label: 'الفاتورة' },
                        { key: 'supplierName', label: 'المورد' },
                        { key: 'qtyScaled', label: 'الكمية', render: (r) => `${formatQty(Number(r.qtyScaled), 2)} ${String(r.uomName)}` },
                        { key: 'unitPriceMinor', label: 'سعر الوحدة', render: (r) => <strong>{formatMoney(Number(r.unitPriceMinor))}</strong> },
                      ]}
                    />
                  </Card>

                  <Card title="سجل أسعار البيع للعملاء">
                    <EnterpriseTable
                      screenCode="item_sales_prices"
                      title="أسعار البيع"
                      rows={trackingCard.salesHistory}
                      columns={[
                        { key: 'invoiceDate', label: 'التاريخ' },
                        { key: 'docNo', label: 'الفاتورة' },
                        { key: 'customerName', label: 'العميل' },
                        { key: 'qtyScaled', label: 'الكمية', render: (r) => `${formatQty(Number(r.qtyScaled), 2)} ${String(r.uomName)}` },
                        { key: 'unitPriceMinor', label: 'سعر البيع', render: (r) => <strong>{formatMoney(Number(r.unitPriceMinor))}</strong> },
                      ]}
                    />
                  </Card>
                </div>
              </div>
            )}

            {tcTab === 'movements' && (
              <EnterpriseTable
                screenCode="item_tracking_movements"
                title={`حركات الصنف ${String(trackingCard.item.name)}`}
                rows={trackingCard.movements}
                columns={[
                  { key: 'docDate', label: 'التاريخ' },
                  { key: 'docNo', label: 'رقم الإذن' },
                  { key: 'docType', label: 'النوع', render: (r) => voucherTypeLabel[String(r.docType)] ?? String(r.docType) },
                  { key: 'warehouseName', label: 'المخزن' },
                  { key: 'movementDir', label: 'الاتجاه', render: (r) => <Badge tone={r.movementDir === 'IN' ? 'emerald' : 'amber'}>{r.movementDir === 'IN' ? 'وارد +' : 'منصرف -'}</Badge> },
                  { key: 'qtyUomScaled', label: 'الكمية', render: (r) => `${formatQty(Number(r.qtyUomScaled), 2)} ${String(r.uomName)}` },
                  { key: 'unitCostMinor', label: 'سعر التكلفة', render: (r) => r.unitCostMinor !== null ? formatMoney(Number(r.unitCostMinor)) : '—' },
                  { key: 'runningQtyScaled', label: 'الرصيد التراكمي', render: (r) => <strong className="font-mono text-indigo-600">{formatQty(Number(r.runningQtyScaled), 2)}</strong> },
                  {
                    key: 'actions',
                    label: 'طباعة',
                    render: (r) => (
                      <Button size="sm" variant="secondary" onClick={() => openDocPrint('STOCK_TRANSACTION', Number(r.stockTransactionId))}>
                        <Printer className="h-3.5 w-3.5" />
                      </Button>
                    ),
                  },
                ]}
              />
            )}

            {tcTab === 'warehouses' && (
              <EnterpriseTable
                screenCode="item_wh_dist"
                title="توزيع الرصيد على المخازن"
                rows={trackingCard.warehouseBalances}
                columns={[
                  { key: 'warehouse_code', label: 'كود المخزن' },
                  { key: 'warehouse_name', label: 'المخزن' },
                  { key: 'qty_on_hand_scaled', label: 'الكمية المتاحة', render: (r) => <strong>{formatQty(Number(r.qty_on_hand_scaled), 2)}</strong> },
                  { key: 'avg_cost_minor', label: 'متوسط التكلفة', render: (r) => formatMoney(Number(r.avg_cost_minor)) },
                  { key: 'total_value_minor', label: 'إجمالي القيمة', render: (r) => formatMoney(Number(r.total_value_minor)) },
                ]}
              />
            )}
          </div>
        )}
      </Modal>

      <DocumentInspectorModal target={inspectDoc} onClose={() => setInspectDoc(null)} />

      {/* New Warehouse Modal */}
      <Modal open={showNewWh} onClose={() => setShowNewWh(false)} title="إضافة مخزن جديد (مع ربط آلي بحساب مخزون فرعي)" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            await apiRequest('/api/warehouses', { method: 'POST', body: newWhForm });
            onToast('تم إنشاء المخزن وربطه تلقائيًا بحساب فرعي تحت المخزون السلعي 1106');
            setShowNewWh(false);
            setNewWhForm({ name: '', warehouseType: 'FINISHED_GOODS', allowNegativeStock: false });
            await loadAll();
          }}
          className="space-y-3"
        >
          <Input label="اسم المخزن" value={newWhForm.name} onChange={(e) => setNewWhForm({ ...newWhForm, name: e.target.value })} required />
          <Select label="تصنيف المخزن" value={newWhForm.warehouseType} onChange={(e) => setNewWhForm({ ...newWhForm, warehouseType: e.target.value })}>
            <option value="RAW_MATERIALS">مخزن خامات</option>
            <option value="WIP">تحت التشغيل (WIP)</option>
            <option value="FINISHED_GOODS">منتج تام</option>
            <option value="SAMPLES">عينات</option>
            <option value="SCRAP">هالك ودشت</option>
            <option value="RETURNS">مرتجعات</option>
          </Select>
          <label className="flex items-center gap-2 text-xs font-bold">
            <input type="checkbox" checked={newWhForm.allowNegativeStock} onChange={(e) => setNewWhForm({ ...newWhForm, allowNegativeStock: e.target.checked })} />
            السماح بالصرف بالسالب في هذا المخزن
          </label>
          <div className="flex justify-end"><Button type="submit">حفظ المخزن</Button></div>
        </form>
      </Modal>

      {/* Warehouse Edit Modal */}
      <Modal open={Boolean(editWh)} onClose={() => setEditWh(null)} title="تعديل بيانات المخزن" size="md">
        {editWh && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await apiRequest(`/api/warehouses/${editWh.id}`, {
                method: 'PUT',
                body: { name: editWh.name, allowNegativeStock: editWh.allowNegativeStock },
              });
              onToast('تم تعديل بيانات المخزن بنجاح');
              setEditWh(null);
              await loadAll();
            }}
            className="space-y-3"
          >
            <Input label="اسم المخزن" value={editWh.name} onChange={(e) => setEditWh({ ...editWh, name: e.target.value })} required />
            <label className="flex items-center gap-2 text-xs font-bold">
              <input type="checkbox" checked={editWh.allowNegativeStock} onChange={(e) => setEditWh({ ...editWh, allowNegativeStock: e.target.checked })} />
              السماح بالصرف بالسالب في هذا المخزن
            </label>
            <div className="flex justify-end"><Button type="submit">حفظ التعديلات</Button></div>
          </form>
        )}
      </Modal>

      {/* Item Modal */}
      <Modal open={showItem} onClose={() => setShowItem(false)} title={editingItemId ? 'تعديل بيانات الصنف' : 'إضافة صنف جديد'} size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (editingItemId) {
              await apiRequest(`/api/items/${editingItemId}`, {
                method: 'PUT',
                body: {
                  name: itemForm.name,
                  barcode: itemForm.barcode || undefined,
                  minStock: Number(itemForm.minStock),
                  reorderPoint: Number(itemForm.reorderPoint),
                  defaultSellingPrice: Number(itemForm.defaultSellingPrice),
                  storageLocation: itemForm.storageLocation || undefined,
                },
              });
              onToast('تم تحديث بيانات الصنف بنجاح');
            } else {
              await apiRequest('/api/items', {
                method: 'POST',
                body: {
                  ...itemForm,
                  baseUomId: Number(itemForm.baseUomId),
                  weightGsm: Number(itemForm.weightGsm),
                  minStock: Number(itemForm.minStock),
                  reorderPoint: Number(itemForm.reorderPoint),
                  defaultSellingPrice: Number(itemForm.defaultSellingPrice),
                },
              });
              onToast('تم إنشاء الصنف بنجاح');
            }
            setShowItem(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          <Input label="اسم الصنف" value={itemForm.name} onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })} required />
          {!editingItemId && (
            <>
              <Select label="التصنيف" value={itemForm.itemType} onChange={(e) => setItemForm({ ...itemForm, itemType: e.target.value })}>
                <option value="PAPER">ورق</option>
                <option value="INK">أحبار</option>
                <option value="COVER">أغلفة</option>
                <option value="PRINT_SUPPLY">مستلزمات طباعة</option>
                <option value="BINDING_SUPPLY">مستلزمات تجليد</option>
                <option value="PACKAGING">مواد تعبئة</option>
                <option value="BOOK">كتاب تام</option>
                <option value="SPARE_PART">قطع غيار</option>
              </Select>
              <Select label="الوحدة الأساسية" value={itemForm.baseUomId} onChange={(e) => setItemForm({ ...itemForm, baseUomId: e.target.value })} required>
                {uoms.map((u) => <option key={u.id} value={u.id}>{u.name_ar}</option>)}
              </Select>
              <Input label="المقاس" value={itemForm.dimensions} onChange={(e) => setItemForm({ ...itemForm, dimensions: e.target.value })} />
            </>
          )}
          <Input label="الباركود" value={itemForm.barcode} onChange={(e) => setItemForm({ ...itemForm, barcode: e.target.value })} />
          <Input label="حد إعادة الطلب" type="number" value={itemForm.reorderPoint} onChange={(e) => setItemForm({ ...itemForm, reorderPoint: e.target.value })} />
          <Input label="سعر البيع الافتراضي" type="number" step="0.01" value={itemForm.defaultSellingPrice} onChange={(e) => setItemForm({ ...itemForm, defaultSellingPrice: e.target.value })} />
          <div className="flex justify-end"><Button type="submit">{editingItemId ? 'حفظ التعديل' : 'حفظ الصنف'}</Button></div>
        </form>
      </Modal>

      {/* Book Modal */}
      <Modal open={showBook} onClose={() => setShowBook(false)} title={editingBookId ? 'تعديل بيانات الكتاب' : 'تسجيل كتاب وإصدار طباعة جديد'}>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (editingBookId) {
              await apiRequest(`/api/books/${editingBookId}`, {
                method: 'PUT',
                body: {
                  title: bookForm.title,
                  subject: bookForm.subject || null,
                  educationalStage: bookForm.educationalStage || null,
                  grade: bookForm.grade || null,
                  semester: bookForm.semester || null,
                },
              });
              onToast('تم تعديل بيانات الكتاب');
            } else {
              await apiRequest('/api/books', {
                method: 'POST',
                body: {
                  title: bookForm.title,
                  subject: bookForm.subject,
                  educationalStage: bookForm.educationalStage,
                  grade: bookForm.grade,
                  initialEdition: {
                    editionYear: Number(bookForm.editionYear),
                    printRunNo: Number(bookForm.printRunNo),
                    pageCount: Number(bookForm.pageCount),
                    trimSize: bookForm.trimSize,
                    standardCost: Number(bookForm.standardCost),
                    defaultSellingPrice: Number(bookForm.defaultSellingPrice),
                  },
                },
              });
              onToast('تم إنشاء الكتاب والإصدار وربطه بـ SKU مخزني مستقل');
            }
            setShowBook(false);
            await loadAll();
          }}
          className="space-y-3"
        >
          <div className="grid gap-3 md:grid-cols-2">
            <Input label="اسم الكتاب / الملزمة" value={bookForm.title} onChange={(e) => setBookForm({ ...bookForm, title: e.target.value })} required />
            <Input label="المادة" value={bookForm.subject} onChange={(e) => setBookForm({ ...bookForm, subject: e.target.value })} />
            <Input label="المرحلة الدراسية" value={bookForm.educationalStage} onChange={(e) => setBookForm({ ...bookForm, educationalStage: e.target.value })} />
            <Input label="الصف" value={bookForm.grade} onChange={(e) => setBookForm({ ...bookForm, grade: e.target.value })} />
            {!editingBookId && (
              <>
                <Input label="سنة الإصدار" type="number" value={bookForm.editionYear} onChange={(e) => setBookForm({ ...bookForm, editionYear: e.target.value })} required />
                <Input label="رقم الطبعة" type="number" value={bookForm.printRunNo} onChange={(e) => setBookForm({ ...bookForm, printRunNo: e.target.value })} required />
                <Input label="عدد الصفحات" type="number" value={bookForm.pageCount} onChange={(e) => setBookForm({ ...bookForm, pageCount: e.target.value })} required />
                <Input label="المقاس" value={bookForm.trimSize} onChange={(e) => setBookForm({ ...bookForm, trimSize: e.target.value })} required />
                <Input label="التكلفة المعيارية" type="number" step="0.01" value={bookForm.standardCost} onChange={(e) => setBookForm({ ...bookForm, standardCost: e.target.value })} />
                <Input label="سعر البيع" type="number" step="0.01" value={bookForm.defaultSellingPrice} onChange={(e) => setBookForm({ ...bookForm, defaultSellingPrice: e.target.value })} />
              </>
            )}
          </div>
          <div className="flex justify-end"><Button type="submit">{editingBookId ? 'حفظ التعديلات' : 'حفظ الكتاب والإصدار'}</Button></div>
        </form>
      </Modal>

      {/* Stock Movement Modal */}
      <Modal open={showMov} onClose={() => setShowMov(false)} title="إذن مخزني (تحويل / صرف / إضافة / تسوية جرد)" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const res = await apiRequest<{ stockTransactionId?: number; docNo?: string }>('/api/inventory/movements', {
                method: 'POST',
                body: {
                  docType: movForm.docType,
                  fromWarehouseId: movForm.fromWarehouseId ? Number(movForm.fromWarehouseId) : null,
                  toWarehouseId: movForm.toWarehouseId ? Number(movForm.toWarehouseId) : null,
                  notes: movForm.notes,
                  lines: [{ itemId: Number(movForm.itemId), uomId: Number(movForm.uomId), qty: Number(movForm.qty), unitCost: movForm.fromWarehouseId ? undefined : Number(movForm.unitCost) }],
                },
              });
              onToast(`تم تنفيذ وترحيل الإذن المخزني ${res.docNo ?? ''}`);
              setShowMov(false);
              await loadAll();
              if (res.stockTransactionId) openDocPrint('STOCK_TRANSACTION', res.stockTransactionId);
            } catch (err) {
              onToast(err instanceof Error ? err.message : 'فشلت الحركة المخزنية', 'err');
            }
          }}
          className="space-y-3"
        >
          <Select label="نوع الإذن" value={movForm.docType} onChange={(e) => setMovForm({ ...movForm, docType: e.target.value })}>
            <option value="TRANSFER">تحويل بين المخازن</option>
            <option value="STOCKTAKE_ADJUST">تسوية جرد</option>
            <option value="ISSUE">إذن صرف مخزني</option>
            <option value="RECEIPT">إذن إضافة مخزنية</option>
            <option value="SCRAP">إذن إهلاك / دشت</option>
          </Select>
          <Select label="من مخزن" value={movForm.fromWarehouseId} onChange={(e) => setMovForm({ ...movForm, fromWarehouseId: e.target.value })}>
            <option value="">بدون مخزن مصدر (للإضافة)</option>
            {warehouses.map((w) => <option key={String(w.id)} value={String(w.id)}>{String(w.name)}</option>)}
          </Select>
          <Select label="إلى مخزن" value={movForm.toWarehouseId} onChange={(e) => setMovForm({ ...movForm, toWarehouseId: e.target.value })}>
            <option value="">بدون مخزن مستلم (للصرف)</option>
            {warehouses.map((w) => <option key={String(w.id)} value={String(w.id)}>{String(w.name)}</option>)}
          </Select>
          <Select label="الصنف" value={movForm.itemId} onChange={(e) => {
            const it = items.find((x) => String(x.id) === e.target.value);
            setMovForm({ ...movForm, itemId: e.target.value, uomId: it ? String(it.base_uom_id) : '' });
          }} required>
            <option value="">اختر الصنف...</option>
            {items.map((it) => <option key={String(it.id)} value={String(it.id)}>{String(it.code)} - {String(it.name)}</option>)}
          </Select>
          <Input label="الكمية" type="number" step="0.01" value={movForm.qty} onChange={(e) => setMovForm({ ...movForm, qty: e.target.value })} required />
          {!movForm.fromWarehouseId && (
            <Input label="تكلفة الوحدة (للإضافة فقط)" type="number" step="0.01" value={movForm.unitCost} onChange={(e) => setMovForm({ ...movForm, unitCost: e.target.value })} />
          )}
          <Input label="ملاحظات" value={movForm.notes} onChange={(e) => setMovForm({ ...movForm, notes: e.target.value })} />
          <div className="flex justify-end"><Button type="submit">ترحيل وطباعة الإذن</Button></div>
        </form>
      </Modal>
    </div>
  );
}
