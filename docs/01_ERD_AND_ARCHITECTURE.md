# المعمارية الفنية ومخطط قاعدة البيانات (ERD) — PRINT MASTER ERP

## 1. الهيكل البرمجي (Monorepo Offline-First)
- `packages/shared`: محرك الحسابات العشرية الدقيقة `Decimal.js` (مقياس $10^4$ للمبالغ و$10^6$ للأوزان والكميات)، محرك التواريخ والهجري (`Africa/Cairo`)، حاسبة استهلاك الورق والتكاليف الصناعية، ومصفوفة الصلاحيات.
- `apps/api`: خادم Fastify API، طبقة المصادقة و`RBAC + ABAC`، التسلسل الآمن المضاد للتزامن، مفتاح منع التكرار `Idempotency-Key`، محرك القيد المزدوج، محرك المخازن (`WEIGHTED_AVG` / `FIFO`)، محرك العمولات، محرك العكس والتعديل الموثق (9 خطوات)، النسخ الاحتياطي المشفر `AES-256-GCM`، وإصدار PDF وواتساب.
- `apps/web`: واجهة عربية RTL متجاوبة (Desktop / Tablet / Mobile)، تعمل Offline-First عبر Service Worker و`IndexedDB`، مع خطوط عربية مدمجة محليًا، Dark/Light Mode، اختصارات لوحة المفاتيح، وتخصيص الأعمدة والفلاتر.

## 2. مخطط العلاقات الرئيسي (ERD)

```mermaid
erDiagram
    BRANCHES ||--o{ USERS : "employs"
    ROLES ||--o{ USERS : "assigned_to"
    REGIONS ||--o{ CUSTOMERS : "contains"
    SALES_REPS ||--o{ CUSTOMERS : "serves"
    BOOKS ||--o{ BOOK_EDITIONS : "published_as"
    ITEMS ||--o| BOOK_EDITIONS : "sku"
    WAREHOUSES ||--o{ WAREHOUSE_BALANCES : "holds"
    SUPPLIERS ||--o{ PURCHASE_INVOICES : "issues"
    CUSTOMERS ||--o{ SALES_INVOICES : "billed_by"
    PRODUCTION_ORDERS ||--o{ PRODUCTION_ORDER_STAGES : "executes"
    SALES_REPS ||--o{ RECEIPT_VOUCHERS : "collects"
    REP_CUSTODY_HANDOVERS ||--o{ REP_CUSTODY_HANDOVER_ITEMS : "bundles"
    TREASURIES ||--o{ REP_CUSTODY_HANDOVERS : "receives"
    COMMISSION_PLANS ||--o{ COMMISSION_RULES : "defines"
    ACCOUNTS ||--o{ JOURNAL_LINES : "posted_to"
    JOURNAL_ENTRIES ||--o{ JOURNAL_LINES : "balances"
    FIXED_ASSETS ||--o{ ASSET_INSTALLMENTS : "scheduled"
    PARTNERS ||--o{ PROFIT_DISTRIBUTION_LINES : "entitled"
```

## 3. جداول قاعدة البيانات (6 ملفات Migration)
تم تعريف الجداول والقيود والمفاتيح الأجنبية والفهارس والمشغلات المانعة للتلاعب (`Triggers`) في:
- `database/migrations/001_core_and_security.sql`
- `database/migrations/002_parties_and_inventory.sql`
- `database/migrations/003_accounting_and_stock_ledger.sql`
- `database/migrations/004_purchasing_and_sales.sql`
- `database/migrations/005_production_samples_quality_maintenance.sql`
- `database/migrations/006_treasury_commissions_assets_partners_notifications.sql`
