import {
  buildAllPermissionCodes,
  SYSTEM_ACCOUNT_ROLES,
  SYSTEM_ROLE_TEMPLATES,
  toScaledPct,
} from '@print-master/shared';
import { hashPassword } from '../core/security.js';
import { AppDb, execute, queryOne, withTransaction } from './connection.js';

interface CoaSeedRow {
  code: string;
  nameAr: string;
  nameEn: string;
  parentCode: string | null;
  level: number;
  accountType: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'COGS' | 'PRODUCTION_COST' | 'EXPENSE';
  normalBalance: 'DEBIT' | 'CREDIT';
  isPostable: boolean;
  systemRole?: string;
  allowManual?: boolean;
}

const CHART_OF_ACCOUNTS: CoaSeedRow[] = [
  // Level 1
  { code: '1', nameAr: 'الأصول', nameEn: 'Assets', parentCode: null, level: 1, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: false },
  { code: '2', nameAr: 'الخصوم والالتزامات', nameEn: 'Liabilities', parentCode: null, level: 1, accountType: 'LIABILITY', normalBalance: 'CREDIT', isPostable: false },
  { code: '3', nameAr: 'حقوق الملكية', nameEn: 'Equity', parentCode: null, level: 1, accountType: 'EQUITY', normalBalance: 'CREDIT', isPostable: false },
  { code: '4', nameAr: 'الإيرادات', nameEn: 'Revenues', parentCode: null, level: 1, accountType: 'REVENUE', normalBalance: 'CREDIT', isPostable: false },
  { code: '5', nameAr: 'تكلفة المبيعات وتكاليف الإنتاج', nameEn: 'COGS & Production Costs', parentCode: null, level: 1, accountType: 'COGS', normalBalance: 'DEBIT', isPostable: false },
  { code: '6', nameAr: 'المصروفات التشغيلية والتمويلية', nameEn: 'Operating & Financing Expenses', parentCode: null, level: 1, accountType: 'EXPENSE', normalBalance: 'DEBIT', isPostable: false },

  // Level 2 - Assets
  { code: '11', nameAr: 'الأصول المتداولة', nameEn: 'Current Assets', parentCode: '1', level: 2, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: false },
  { code: '12', nameAr: 'الأصول الثابتة ومجمعات الإهلاك', nameEn: 'Fixed Assets', parentCode: '1', level: 2, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: false },

  // Level 3 & 4 - Current Assets
  { code: '1101', nameAr: 'النقدية بالخزائن', nameEn: 'Cash Safes', parentCode: '11', level: 3, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: false },
  { code: '110101', nameAr: 'الخزينة الرئيسية', nameEn: 'Main Cash Safe', parentCode: '1101', level: 4, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.CASH_DEFAULT },
  { code: '1102', nameAr: 'البنوك والمحافظ الإلكترونية', nameEn: 'Banks & E-Wallets', parentCode: '11', level: 3, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: false },
  { code: '110201', nameAr: 'الحساب البنكي الرئيسي', nameEn: 'Main Bank Account', parentCode: '1102', level: 4, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.BANK_DEFAULT },
  { code: '1103', nameAr: 'أوراق قبض وشيكات تحت التحصيل', nameEn: 'Cheques Receivable', parentCode: '11', level: 3, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.CHEQUES_RECEIVABLE },
  { code: '1104', nameAr: 'العملاء والذمم المدينة', nameEn: 'Accounts Receivable', parentCode: '11', level: 3, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.AR_CONTROL, allowManual: false },
  { code: '1105', nameAr: 'عهد المناديب (تحصيلات غير موردة)', nameEn: 'Sales Rep Custody', parentCode: '11', level: 3, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.REP_CUSTODY, allowManual: false },
  { code: '1106', nameAr: 'المخزون السلعي والصناعي', nameEn: 'Inventory', parentCode: '11', level: 3, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: false },
  { code: '110601', nameAr: 'مخزن الخامات', nameEn: 'Raw Materials Inventory', parentCode: '1106', level: 4, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.INV_RAW },
  { code: '110602', nameAr: 'مخزن تحت التشغيل (WIP)', nameEn: 'Work In Progress Inventory', parentCode: '1106', level: 4, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.INV_WIP },
  { code: '110603', nameAr: 'مخزن المنتج التام', nameEn: 'Finished Goods Inventory', parentCode: '1106', level: 4, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.INV_FINISHED },
  { code: '110604', nameAr: 'مخزن العينات', nameEn: 'Samples Inventory', parentCode: '1106', level: 4, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.INV_SAMPLES },
  { code: '110605', nameAr: 'مخزن الهالك والدشت', nameEn: 'Scrap Inventory', parentCode: '1106', level: 4, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.INV_SCRAP },
  { code: '110606', nameAr: 'مخزن المرتجعات والمرفوضات', nameEn: 'Returns Inventory', parentCode: '1106', level: 4, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.INV_RETURNS },
  { code: '1107', nameAr: 'ضريبة القيمة المضافة - مدخلات', nameEn: 'VAT Input', parentCode: '11', level: 3, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.VAT_INPUT },
  { code: '1108', nameAr: 'سلف ومصروفات مدفوعة مقدمًا', nameEn: 'Prepaid & Advances', parentCode: '11', level: 3, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: true },

  // Level 3 - Fixed Assets
  { code: '1201', nameAr: 'ماكينات الطباعة الديجيتال', nameEn: 'Digital Printing Machines', parentCode: '12', level: 3, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.ASSET_DIGITAL_PRESS },
  { code: '1202', nameAr: 'ماكينات الأوفست والقص والتجليد', nameEn: 'Offset & Bindery Machines', parentCode: '12', level: 3, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.ASSET_OFFSET_BINDERY },
  { code: '1203', nameAr: 'سيارات التوزيع والنقل', nameEn: 'Delivery Vehicles', parentCode: '12', level: 3, accountType: 'ASSET', normalBalance: 'DEBIT', isPostable: true },
  { code: '1209', nameAr: 'مجمع إهلاك الأصول الثابتة', nameEn: 'Accumulated Depreciation', parentCode: '12', level: 3, accountType: 'ASSET', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.ACCUM_DEPRECIATION },

  // Level 2 & 3 - Liabilities
  { code: '21', nameAr: 'الالتزامات المتداولة', nameEn: 'Current Liabilities', parentCode: '2', level: 2, accountType: 'LIABILITY', normalBalance: 'CREDIT', isPostable: false },
  { code: '2101', nameAr: 'الموردون والذمم الدائنة', nameEn: 'Accounts Payable', parentCode: '21', level: 3, accountType: 'LIABILITY', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.AP_CONTROL, allowManual: false },
  { code: '2102', nameAr: 'أوراق دفع وشيكات صادرة', nameEn: 'Cheques Payable', parentCode: '21', level: 3, accountType: 'LIABILITY', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.CHEQUES_PAYABLE },
  { code: '2103', nameAr: 'ضريبة القيمة المضافة - مخرجات', nameEn: 'VAT Output', parentCode: '21', level: 3, accountType: 'LIABILITY', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.VAT_OUTPUT },
  { code: '2104', nameAr: 'عمولات مناديب مستحقة', nameEn: 'Commissions Payable', parentCode: '21', level: 3, accountType: 'LIABILITY', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.COMMISSION_PAYABLE },
  { code: '2105', nameAr: 'أرباح مستحقة التوزيع للشركاء', nameEn: 'Partner Dividends Payable', parentCode: '21', level: 3, accountType: 'LIABILITY', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.PARTNER_PROFIT_PAYABLE },
  { code: '2106', nameAr: 'مصروفات مستحقة (أجور/كهرباء/صيانة)', nameEn: 'Accrued Expenses', parentCode: '21', level: 3, accountType: 'LIABILITY', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.ACCRUED_EXPENSES },
  { code: '22', nameAr: 'التزامات تمويلية طويلة الأجل', nameEn: 'Long-Term Financing', parentCode: '2', level: 2, accountType: 'LIABILITY', normalBalance: 'CREDIT', isPostable: false },
  { code: '2201', nameAr: 'تمويل وأقساط ماكينات (أصل الدين)', nameEn: 'Equipment Financing Principal', parentCode: '22', level: 3, accountType: 'LIABILITY', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.ASSET_FINANCING_PRINCIPAL },

  // Level 2 & 3 - Equity
  { code: '31', nameAr: 'رأس المال والاحتياطيات والأرباح', nameEn: 'Capital & Retained Earnings', parentCode: '3', level: 2, accountType: 'EQUITY', normalBalance: 'CREDIT', isPostable: false },
  { code: '3101', nameAr: 'رأس المال المدفوع', nameEn: 'Paid-in Capital', parentCode: '31', level: 3, accountType: 'EQUITY', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.PARTNER_CAPITAL },
  { code: '3102', nameAr: 'مسحوبات الشركاء', nameEn: 'Partner Drawings', parentCode: '31', level: 3, accountType: 'EQUITY', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.PARTNER_DRAWINGS },
  { code: '3103', nameAr: 'الحساب الجاري للشركاء', nameEn: 'Partner Current Account', parentCode: '31', level: 3, accountType: 'EQUITY', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.PARTNER_CURRENT },
  { code: '3104', nameAr: 'الأرباح المحتجزة', nameEn: 'Retained Earnings', parentCode: '31', level: 3, accountType: 'EQUITY', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.RETAINED_EARNINGS },
  { code: '3105', nameAr: 'أرباح وخسائر العام الجاري', nameEn: 'Current Year P&L', parentCode: '31', level: 3, accountType: 'EQUITY', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.CURRENT_YEAR_PL },
  { code: '3106', nameAr: 'حساب تسوية الأرصدة الافتتاحية', nameEn: 'Opening Balance Offset', parentCode: '31', level: 3, accountType: 'EQUITY', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.OPENING_EQUITY },

  // Level 2 & 3 - Revenues
  { code: '41', nameAr: 'إيرادات النشاط الرئيسي', nameEn: 'Operating Revenues', parentCode: '4', level: 2, accountType: 'REVENUE', normalBalance: 'CREDIT', isPostable: false },
  { code: '4101', nameAr: 'مبيعات الكتب والملازم والمطبوعات', nameEn: 'Print & Book Sales', parentCode: '41', level: 3, accountType: 'REVENUE', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.SALES_REV },
  { code: '4102', nameAr: 'مردودات ومسموحات المبيعات', nameEn: 'Sales Returns', parentCode: '41', level: 3, accountType: 'REVENUE', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.SALES_RETURN },
  { code: '4103', nameAr: 'خصومات المبيعات المسموح بها', nameEn: 'Sales Discounts Allowed', parentCode: '41', level: 3, accountType: 'REVENUE', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.SALES_DISCOUNT },
  { code: '4104', nameAr: 'إيرادات عينات مدفوعة وتجهيزات', nameEn: 'Paid Samples Revenue', parentCode: '41', level: 3, accountType: 'REVENUE', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.PAID_SAMPLES_REV },
  { code: '4105', nameAr: 'إيرادات بيع الهالك والدشت', nameEn: 'Scrap Sales Revenue', parentCode: '41', level: 3, accountType: 'REVENUE', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.SCRAP_SALES_REV },

  // Level 2 & 3 - COGS & Production Cost Pool
  { code: '51', nameAr: 'تكلفة المبيعات', nameEn: 'Cost of Goods Sold', parentCode: '5', level: 2, accountType: 'COGS', normalBalance: 'DEBIT', isPostable: false },
  { code: '5101', nameAr: 'تكلفة الكتب والمطبوعات المباعة', nameEn: 'COGS - Books & Prints', parentCode: '51', level: 3, accountType: 'COGS', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.COGS },
  { code: '5102', nameAr: 'تكلفة العينات المجانية', nameEn: 'Free Samples Cost', parentCode: '51', level: 3, accountType: 'COGS', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.SAMPLE_COST },
  { code: '5103', nameAr: 'فروقات الجرد والهالك غير الطبيعي', nameEn: 'Inventory Variance & Abnormal Scrap', parentCode: '51', level: 3, accountType: 'COGS', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.INVENTORY_VARIANCE },
  { code: '5104', nameAr: 'فروق التقريب الحسابية', nameEn: 'Rounding Variance', parentCode: '51', level: 3, accountType: 'COGS', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.ROUNDING_VARIANCE },
  { code: '52', nameAr: 'مجمع تكاليف الإنتاج الصناعية', nameEn: 'Production Cost Pool', parentCode: '5', level: 2, accountType: 'PRODUCTION_COST', normalBalance: 'DEBIT', isPostable: false },
  { code: '5201', nameAr: 'خامات مباشرة مستهلكة بالإنتاج', nameEn: 'Direct Materials Absorbed', parentCode: '52', level: 3, accountType: 'PRODUCTION_COST', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.PROD_DIRECT_MATERIALS },
  { code: '5202', nameAr: 'أجور وعمالة إنتاج مباشرة محملة', nameEn: 'Direct Labor Absorbed', parentCode: '52', level: 3, accountType: 'PRODUCTION_COST', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.PROD_DIRECT_LABOR },
  { code: '5203', nameAr: 'كهرباء وقوى محركة محملة', nameEn: 'Production Electricity Absorbed', parentCode: '52', level: 3, accountType: 'PRODUCTION_COST', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.PROD_ELECTRICITY },
  { code: '5204', nameAr: 'إهلاك ماكينات الإنتاج', nameEn: 'Production Depreciation', parentCode: '52', level: 3, accountType: 'PRODUCTION_COST', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.PROD_DEPRECIATION },
  { code: '5205', nameAr: 'صيانة وقطع غيار ماكينات الإنتاج', nameEn: 'Production Maintenance', parentCode: '52', level: 3, accountType: 'PRODUCTION_COST', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.PROD_MAINTENANCE },
  { code: '5206', nameAr: 'مصروفات صناعية غير مباشرة محملة', nameEn: 'Production Overhead Absorbed', parentCode: '52', level: 3, accountType: 'PRODUCTION_COST', normalBalance: 'CREDIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.PROD_OVERHEAD },
  { code: '5207', nameAr: 'انحراف تكلفة الإنتاج', nameEn: 'Production Cost Variance', parentCode: '52', level: 3, accountType: 'PRODUCTION_COST', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.PROD_COST_VARIANCE },

  // Level 2 & 3 - Operating & Financing Expenses
  { code: '61', nameAr: 'المصروفات البيعية والإدارية والتمويلية', nameEn: 'S&A and Financing Expenses', parentCode: '6', level: 2, accountType: 'EXPENSE', normalBalance: 'DEBIT', isPostable: false },
  { code: '6101', nameAr: 'مصروف عمولات المناديب', nameEn: 'Sales Rep Commission Expense', parentCode: '61', level: 3, accountType: 'EXPENSE', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.COMMISSION_EXPENSE },
  { code: '6102', nameAr: 'مصروفات النقل والشحن والتوصيل', nameEn: 'Shipping & Delivery Expense', parentCode: '61', level: 3, accountType: 'EXPENSE', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.DELIVERY_EXPENSE },
  { code: '6103', nameAr: 'مصروفات التسويق والعينات', nameEn: 'Marketing & Samples Expense', parentCode: '61', level: 3, accountType: 'EXPENSE', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.MARKETING_EXPENSE },
  { code: '6104', nameAr: 'مصروفات عمومية وإدارية', nameEn: 'General & Admin Expense', parentCode: '61', level: 3, accountType: 'EXPENSE', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.ADMIN_EXPENSE },
  { code: '6105', nameAr: 'إهلاك الأصول الإدارية والبيعية', nameEn: 'Admin Depreciation', parentCode: '61', level: 3, accountType: 'EXPENSE', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.ADMIN_DEPRECIATION },
  { code: '6106', nameAr: 'فوائد تمويل الماكينات والمصاريف البنكية', nameEn: 'Financing Interest & Bank Fees', parentCode: '61', level: 3, accountType: 'EXPENSE', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.INTEREST_AND_BANK_FEES },
  { code: '6107', nameAr: 'فروقات وعجز/زيادة الخزينة', nameEn: 'Treasury Cash Variance', parentCode: '61', level: 3, accountType: 'EXPENSE', normalBalance: 'DEBIT', isPostable: true, systemRole: SYSTEM_ACCOUNT_ROLES.TREASURY_VARIANCE },
];

export function bootstrapDatabase(db: AppDb): void {
  const existingSettings = queryOne<{ id: number }>(db, 'SELECT id FROM company_settings WHERE id = 1');
  if (existingSettings) return;

  const now = new Date().toISOString();

  withTransaction(db, () => {
    // 1. Company Settings
    execute(
      db,
      `INSERT INTO company_settings (
        id, company_name, press_name, address, phones_json, default_currency, timezone,
        date_format, show_hijri, thousands_sep, decimal_sep, currency_decimals,
        qty_decimals, weight_decimals, rate_decimals, inventory_valuation_method,
        allow_negative_stock, require_manager_password_for_amend,
        max_failed_login_attempts, lockout_minutes,
        invoice_settings_json, numbering_settings_json, warehouse_settings_json,
        production_settings_json, print_settings_json, whatsapp_settings_json,
        backup_settings_json, eta_settings_json, updated_at
      ) VALUES (
        1, 'شركة برنت ماستر للطباعة والنشر', 'مطبعة برنت ماستر الحديثة', 'المنطقة الصناعية - القاهرة',
        '["01000000000"]', 'EGP', 'Africa/Cairo',
        'YYYY-MM-DD', 0, ',', '.', 2,
        2, 3, 2, 'WEIGHTED_AVG',
        0, 1,
        5, 15,
        '{"defaultTemplate":"A4_PRO","showSignature":true,"defaultPaymentTermsDays":30}',
        '{"resetYearly":true}',
        '{"enforceReservation":true}',
        '{"defaultWastePct":5}',
        '{"paperSize":"A4","thermalWidthMm":80}',
        '{"mode":"CLICK_TO_CHAT","phoneNumberId":"","accessToken":"","apiVersion":"v21.0"}',
        '{"autoDailyEnabled":true,"retentionDays":30,"encryptBackups":true}',
        '{"environment":"PREPROD","clientId":"","activityCode":"1811"}',
        ?
      )`,
      now
    );

    // 2. Main Branch
    const branchRes = execute(
      db,
      `INSERT INTO branches (code, name, address, phone, is_main, is_active, created_at)
       VALUES ('HQ', 'الفرع الرئيسي - المطبعة المركزية', 'المنطقة الصناعية - القاهرة', '01000000000', 1, 1, ?)`,
      now
    );
    const mainBranchId = branchRes.lastInsertRowid;

    // 3. Fiscal Years (2025, 2026, 2027) & Monthly Periods
    const monthNames = [
      'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
      'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
    ];
    for (const yr of [2025, 2026, 2027]) {
      const fyRes = execute(
        db,
        `INSERT INTO fiscal_years (code, name, start_date, end_date, status, created_at)
         VALUES (?, ?, ?, ?, 'OPEN', ?)`,
        String(yr),
        `السنة المالية ${yr}`,
        `${yr}-01-01`,
        `${yr}-12-31`,
        now
      );
      const fyId = fyRes.lastInsertRowid;
      for (let m = 1; m <= 12; m++) {
        const lastDay = new Date(Date.UTC(yr, m, 0)).getUTCDate();
        const mm = String(m).padStart(2, '0');
        execute(
          db,
          `INSERT INTO fiscal_periods (fiscal_year_id, period_no, name, start_date, end_date, status)
           VALUES (?, ?, ?, ?, ?, 'OPEN')`,
          fyId,
          m,
          `${monthNames[m - 1]} ${yr}`,
          `${yr}-${mm}-01`,
          `${yr}-${mm}-${String(lastDay).padStart(2, '0')}`
        );
      }
    }

    // 4. Cost Centers
    execute(
      db,
      `INSERT INTO cost_centers (code, name, center_type, branch_id, is_active, created_at) VALUES
       ('CC-ADMIN', 'الإدارة العامة', 'DEPARTMENT', ?, 1, ?),
       ('CC-OFFSET', 'قسم الطباعة الأوفست', 'DEPARTMENT', ?, 1, ?),
       ('CC-DIGITAL', 'قسم الطباعة الديجيتال', 'DEPARTMENT', ?, 1, ?),
       ('CC-BIND', 'قسم التجليد والتشطيب', 'DEPARTMENT', ?, 1, ?),
       ('CC-SALES', 'إدارة المبيعات والتوزيع', 'DEPARTMENT', ?, 1, ?)`,
      mainBranchId, now, mainBranchId, now, mainBranchId, now, mainBranchId, now, mainBranchId, now
    );

    // 5. Chart of Accounts
    const accountIdByCode = new Map<string, number>();
    for (const acc of CHART_OF_ACCOUNTS) {
      const parentId = acc.parentCode ? accountIdByCode.get(acc.parentCode) ?? null : null;
      const res = execute(
        db,
        `INSERT INTO accounts (
          code, name_ar, name_en, parent_id, level, account_type, normal_balance,
          is_postable, is_system, system_role, allow_manual_entry, branch_id, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 1, ?)`,
        acc.code,
        acc.nameAr,
        acc.nameEn,
        parentId,
        acc.level,
        acc.accountType,
        acc.normalBalance,
        acc.isPostable ? 1 : 0,
        acc.systemRole ?? null,
        acc.allowManual === false ? 0 : 1,
        mainBranchId,
        now
      );
      accountIdByCode.set(acc.code, res.lastInsertRowid);
    }

    // 6. Six Core Warehouses
    const whSeeds: Array<{ code: string; name: string; type: string; accCode: string }> = [
      { code: 'WH-RAW', name: 'مخزن الخامات الرئيسي', type: 'RAW_MATERIALS', accCode: '110601' },
      { code: 'WH-WIP', name: 'مخزن تحت التشغيل', type: 'WIP', accCode: '110602' },
      { code: 'WH-SMP', name: 'مخزن العينات', type: 'SAMPLES', accCode: '110604' },
      { code: 'WH-FIN', name: 'مخزن المنتج التام', type: 'FINISHED_GOODS', accCode: '110603' },
      { code: 'WH-SCR', name: 'مخزن الهالك والدشت', type: 'SCRAP', accCode: '110605' },
      { code: 'WH-RET', name: 'مخزن المرتجعات والمرفوضات', type: 'RETURNS', accCode: '110606' },
    ];
    for (const w of whSeeds) {
      execute(
        db,
        `INSERT INTO warehouses (code, name, branch_id, warehouse_type, inventory_account_id, allow_negative_stock, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, 0, 1, ?)`,
        w.code,
        w.name,
        mainBranchId,
        w.type,
        accountIdByCode.get(w.accCode)!,
        now
      );
    }

    // 7. Units of Measure
    execute(
      db,
      `INSERT INTO units_of_measure (code, name_ar, name_en) VALUES
       ('SHEET', 'فرخ', 'Sheet'),
       ('REAM', 'رزمة (500 فرخ)', 'Ream'),
       ('KG', 'كيلوجرام', 'Kilogram'),
       ('TON', 'طن', 'Ton'),
       ('BOOK', 'نسخة / كتاب', 'Book'),
       ('PACK', 'باكو', 'Pack'),
       ('CARTON', 'كرتونة', 'Carton'),
       ('LITER', 'لتر', 'Liter'),
       ('PLATE', 'زنكة / بليت', 'Plate'),
       ('UNIT', 'وحدة', 'Unit')`
    );

    // 8. Item Categories
    execute(
      db,
      `INSERT INTO item_categories (code, name, item_nature) VALUES
       ('CAT-PAPER', 'ورق طباعة وورق كوشيه', 'PAPER'),
       ('CAT-INK', 'أحبار ومذيبات', 'INK'),
       ('CAT-COVER', 'أغلفة وكرتون', 'COVER'),
       ('CAT-BIND', 'مستلزمات تجليد وتدبيس', 'BINDING_SUPPLY'),
       ('CAT-PRINT', 'مستلزمات طباعة وبليتات', 'PRINT_SUPPLY'),
       ('CAT-PACK', 'مواد تعبئة وتغليف', 'PACKAGING'),
       ('CAT-BOOK', 'كتب مدرسية وملازم تامة', 'BOOK'),
       ('CAT-SPARE', 'قطع غيار ومواد صيانة', 'SPARE_PART')`
    );

    // 9. Dynamic Tax Rules (editable in UI, never hardcoded in logic)
    execute(
      db,
      `INSERT INTO tax_rules (code, name, tax_type, rate_pct_scaled, is_inclusive, is_exempt, eta_tax_type, eta_sub_type, liability_account_id, recoverable_account_id, effective_from, is_active) VALUES
       ('EXEMPT', 'معفى من الضريبة (0%)', 'EXEMPT', 0, 0, 1, 'T1', 'V001', ?, ?, '2020-01-01', 1),
       ('VAT14', 'ضريبة القيمة المضافة القياسية', 'VAT', ?, 0, 0, 'T1', 'V009', ?, ?, '2020-01-01', 1)`,
      accountIdByCode.get('2103')!,
      accountIdByCode.get('1107')!,
      toScaledPct(14),
      accountIdByCode.get('2103')!,
      accountIdByCode.get('1107')!
    );

    // 10. Default Treasuries (Main Safe & Main Bank)
    execute(
      db,
      `INSERT INTO treasuries (code, name, treasury_type, branch_id, account_id, opening_balance_minor, current_balance_minor, is_active, created_at) VALUES
       ('TR-CASH-01', 'الخزينة الرئيسية', 'CASH_SAFE', ?, ?, 0, 0, 1, ?),
       ('TR-BANK-01', 'الحساب البنكي الرئيسي', 'BANK_ACCOUNT', ?, ?, 0, 0, 1, ?)`,
      mainBranchId, accountIdByCode.get('110101')!, now,
      mainBranchId, accountIdByCode.get('110201')!, now
    );

    // 11. Permissions & System Roles
    const allPerms = buildAllPermissionCodes();
    const permIdByCode = new Map<string, number>();
    for (const code of allPerms) {
      const [mod, act] = code.split('.');
      const res = execute(
        db,
        `INSERT INTO permissions (code, module, action, description) VALUES (?, ?, ?, ?)`,
        code,
        mod ?? 'system',
        act ?? code,
        code
      );
      permIdByCode.set(code, res.lastInsertRowid);
    }

    let superAdminRoleId = 1;
    for (const tpl of SYSTEM_ROLE_TEMPLATES) {
      const roleRes = execute(
        db,
        `INSERT INTO roles (code, name, description, is_system, created_at) VALUES (?, ?, ?, 1, ?)`,
        tpl.code,
        tpl.name,
        tpl.description,
        now
      );
      if (tpl.code === 'SUPER_ADMIN') {
        superAdminRoleId = roleRes.lastInsertRowid;
      }
      for (const pCode of tpl.permissions) {
        const pid = permIdByCode.get(pCode);
        if (pid) {
          execute(
            db,
            `INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`,
            roleRes.lastInsertRowid,
            pid
          );
        }
      }
    }

    // 12. Initial Super Admin User (password: admin)
    execute(
      db,
      `INSERT INTO users (
        username, full_name, password_hash, role_id, branch_id,
        max_discount_pct_scaled, allowed_devices_limit, must_change_password,
        is_active, created_at, updated_at
      ) VALUES ('admin', 'مدير النظام العام', ?, ?, ?, ?, 10, 0, 1, ?, ?)`,
      hashPassword('admin'),
      superAdminRoleId,
      mainBranchId,
      toScaledPct(100),
      now,
      now
    );
  });
}
