export const PERMISSION_ACTIONS = [
  'view',
  'create',
  'edit',
  'delete_draft',
  'cancel',
  'approve',
  'post',
  'print',
  'export',
  'view_cost',
  'view_profit',
  'view_balances',
  'manage_users',
  'override_negative_stock',
  'override_discount_limit',
  'manage_backups',
  'view_control_center',
] as const;

export type PermissionAction = (typeof PERMISSION_ACTIONS)[number];

export const PERMISSION_MODULES = [
  'settings',
  'users',
  'customers',
  'regions',
  'sales_reps',
  'collections',
  'commissions',
  'suppliers',
  'purchases',
  'warehouses',
  'production',
  'samples',
  'books',
  'quality',
  'maintenance',
  'sales',
  'taxes',
  'treasuries',
  'assets',
  'partners',
  'accounting',
  'opening_balances',
  'reports',
  'notifications',
  'control_center',
  'backups',
  'whatsapp',
] as const;

export type PermissionModule = (typeof PERMISSION_MODULES)[number];

export const SPECIAL_PERMISSIONS = [
  'system.view_cost',
  'system.view_profit',
  'system.view_balances',
  'system.manage_users',
  'system.override_negative_stock',
  'system.override_discount_limit',
  'system.manage_backups',
  'system.view_control_center',
  'documents.amend_posted',
  'documents.cancel_posted',
] as const;

export interface RoleTemplate {
  code: string;
  name: string;
  description: string;
  permissions: string[];
}

export function buildAllPermissionCodes(): string[] {
  const codes: string[] = [];
  for (const mod of PERMISSION_MODULES) {
    for (const action of [
      'view',
      'create',
      'edit',
      'delete_draft',
      'cancel',
      'approve',
      'post',
      'print',
      'export',
    ]) {
      codes.push(`${mod}.${action}`);
    }
  }
  codes.push(...SPECIAL_PERMISSIONS);
  return codes;
}

export const SYSTEM_ROLE_TEMPLATES: RoleTemplate[] = [
  {
    code: 'SUPER_ADMIN',
    name: 'المدير العام للنظام',
    description: 'صلاحيات كاملة على جميع الوحدات والرقابة والإعدادات والأمان',
    permissions: buildAllPermissionCodes(),
  },
  {
    code: 'CFO_ACCOUNTANT',
    name: 'المدير المالي والمحاسب العام',
    description: 'إدارة المحاسبة والقيود والأصول والشركاء والتقارير والاعتماد المالي',
    permissions: buildAllPermissionCodes().filter(
      (p) => !p.startsWith('users.delete') && p !== 'system.manage_users'
    ),
  },
  {
    code: 'PRODUCTION_MANAGER',
    name: 'مدير الإنتاج والتجهيز',
    description: 'إدارة أوامر التشغيل وحاسبة الورق والعينات والجودة والصيانة بدون صلاحية حذف قيود',
    permissions: [
      'production.view', 'production.create', 'production.edit', 'production.delete_draft', 'production.approve', 'production.post', 'production.print',
      'samples.view', 'samples.create', 'samples.edit', 'samples.approve', 'samples.print',
      'books.view', 'books.create', 'books.edit', 'books.print',
      'quality.view', 'quality.create', 'quality.edit', 'quality.approve',
      'maintenance.view', 'maintenance.create', 'maintenance.edit', 'maintenance.approve',
      'warehouses.view', 'warehouses.create', 'warehouses.print',
      'notifications.view', 'reports.view', 'reports.print', 'reports.export',
      'system.view_cost',
    ],
  },
  {
    code: 'WAREHOUSE_KEEPER',
    name: 'أمين المخازن',
    description: 'إدارة المخازن وأذون الإضافة والصرف والتحويل والجرد والاستلام والتسليم',
    permissions: [
      'warehouses.view', 'warehouses.create', 'warehouses.edit', 'warehouses.delete_draft', 'warehouses.approve', 'warehouses.post', 'warehouses.print', 'warehouses.export',
      'purchases.view', 'purchases.print',
      'sales.view', 'sales.print',
      'production.view', 'production.print',
      'books.view', 'samples.view', 'notifications.view', 'reports.view', 'reports.print',
    ],
  },
  {
    code: 'SALES_REP',
    name: 'مندوب مبيعات وتحصيل',
    description: 'يرى عملاءه المصرح له بهم فقط، ينشئ فواتير وعروض وتحصلات بعهدته بدون رؤية التكلفة أو الأرباح',
    permissions: [
      'customers.view', 'customers.create', 'customers.edit', 'customers.print',
      'sales.view', 'sales.create', 'sales.edit', 'sales.delete_draft', 'sales.print',
      'collections.view', 'collections.create', 'collections.print',
      'commissions.view',
      'books.view', 'samples.view', 'samples.create',
      'whatsapp.view', 'whatsapp.create',
      'notifications.view',
    ],
  },
  {
    code: 'CASHIER',
    name: 'أمين الخزينة',
    description: 'إدارة الخزائن واستلام عهد المناديب وسندات القبض والصرف والجرد اليومي',
    permissions: [
      'treasuries.view', 'treasuries.create', 'treasuries.edit', 'treasuries.approve', 'treasuries.post', 'treasuries.print',
      'collections.view', 'collections.approve', 'collections.post', 'collections.print',
      'customers.view', 'suppliers.view', 'sales_reps.view',
      'notifications.view', 'system.view_balances',
    ],
  },
];
