import { AppDb, execute } from '../db/connection.js';

export type AuditSeverity = 'INFO' | 'WARNING' | 'SENSITIVE' | 'CRITICAL';

export interface AuditInput {
  userId?: number | null;
  sessionId?: number | null;
  branchId?: number | null;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  docNo?: string | null;
  reason?: string | null;
  oldValues?: unknown;
  newValues?: unknown;
  ipAddress?: string | null;
  severity?: AuditSeverity;
}

export function writeAuditLog(db: AppDb, input: AuditInput): void {
  execute(
    db,
    `INSERT INTO audit_logs (
      user_id, session_id, branch_id, action, entity_type, entity_id, doc_no,
      reason, old_values_json, new_values_json, ip_address, severity, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.userId ?? null,
    input.sessionId ?? null,
    input.branchId ?? null,
    input.action,
    input.entityType,
    input.entityId !== undefined && input.entityId !== null ? String(input.entityId) : null,
    input.docNo ?? null,
    input.reason ?? null,
    input.oldValues !== undefined ? JSON.stringify(input.oldValues) : null,
    input.newValues !== undefined ? JSON.stringify(input.newValues) : null,
    input.ipAddress ?? null,
    input.severity ?? 'INFO',
    new Date().toISOString()
  );
}
