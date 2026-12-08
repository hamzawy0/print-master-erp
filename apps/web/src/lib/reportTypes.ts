/**
 * Report Center contract shared by the API (`/api/report-center/*`) and the web app.
 *
 * Money values are always MINOR units (scale 10_000) -> format with formatMoney().
 * Quantities are SCALED (scale 1_000_000) -> format with formatQty().
 * Dates are ISO strings (YYYY-MM-DD).
 */

export type ReportColumnType = 'text' | 'money' | 'qty' | 'date' | 'int' | 'pct' | 'status';

export type ReportLinkKind =
  | 'doc' // opens the printable official document (docType + id)
  | 'customer' // -> report code customer_360 { customerId }
  | 'supplier' // -> report code supplier_360 { supplierId }
  | 'rep' // -> report code rep_full { repId }
  | 'region' // -> report code region_customers { regionId }
  | 'item' // -> report code item_card { itemId }
  | 'warehouse' // -> report code warehouse_stock { warehouseId }
  | 'treasury' // -> report code treasury_statement { treasuryId }
  | 'account'; // -> report code account_ledger { accountId }

export interface ReportColumnLink {
  kind: ReportLinkKind;
  /** row key holding the entity id (e.g. 'customer_id') */
  idKey: string;
  /** for kind === 'doc': fixed document type (e.g. 'SALES_INVOICE') ... */
  docType?: string;
  /** ... or a row key holding the document type per row (e.g. 'doc_type') */
  docTypeKey?: string;
}

export interface ReportColumn {
  key: string;
  label: string;
  type?: ReportColumnType;
  align?: 'start' | 'center' | 'end';
  link?: ReportColumnLink;
}

export interface ReportSection {
  key: string;
  title: string;
  note?: string;
  columns: ReportColumn[];
  rows: Array<Record<string, unknown>>;
  /** totals row, keyed by column key (numbers in the same unit as the column type) */
  totals?: Record<string, number>;
}

export interface ReportCard {
  label: string;
  value: number | string;
  type?: 'money' | 'qty' | 'int' | 'pct' | 'text';
  tone?: 'good' | 'bad' | 'warn' | 'info';
}

export interface ReportResult {
  code: string;
  title: string;
  subtitle?: string;
  period?: string;
  cards?: ReportCard[];
  sections: ReportSection[];
  generatedAt: string;
}

export type ReportFilterKey =
  | 'dateRange'
  | 'asOf'
  | 'customerId'
  | 'supplierId'
  | 'repId'
  | 'regionId'
  | 'itemId'
  | 'warehouseId'
  | 'treasuryId'
  | 'accountId';

export interface ReportCatalogItem {
  code: string;
  group: string;
  title: string;
  description: string;
  /** filters the UI should offer */
  filters: ReportFilterKey[];
  /** subset of filters that are mandatory to run */
  required?: ReportFilterKey[];
}

export type ReportParams = Partial<Record<Exclude<ReportFilterKey, 'dateRange' | 'asOf'>, number | string>> & {
  fromDate?: string;
  toDate?: string;
  asOf?: string;
};

/** Report code opened when the user clicks an entity link. */
export const ENTITY_REPORT: Record<Exclude<ReportLinkKind, 'doc'>, { code: string; param: string; title: string }> = {
  customer: { code: 'customer_360', param: 'customerId', title: 'كشف حساب وتعاملات العميل' },
  supplier: { code: 'supplier_360', param: 'supplierId', title: 'كشف حساب وتعاملات المورد' },
  rep: { code: 'rep_full', param: 'repId', title: 'التقرير الكامل للمندوب' },
  region: { code: 'region_customers', param: 'regionId', title: 'عملاء المنطقة' },
  item: { code: 'item_card', param: 'itemId', title: 'كارت الصنف' },
  warehouse: { code: 'warehouse_stock', param: 'warehouseId', title: 'أرصدة المخزن' },
  treasury: { code: 'treasury_statement', param: 'treasuryId', title: 'كشف حركة الخزينة' },
  account: { code: 'account_ledger', param: 'accountId', title: 'كشف حساب الأستاذ' },
};
