import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppDb, execute, queryOne } from '../db/connection.js';
import { writeAuditLog } from './audit.js';

export function hashRequestPayload(body: unknown): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(body ?? {}))
    .digest('hex');
}

export function executeIdempotent<T>(
  db: AppDb,
  req: FastifyRequest,
  reply: FastifyReply,
  fn: () => { status: number; body: T }
): T | undefined {
  const headerKey = req.headers['idempotency-key'];
  const key = Array.isArray(headerKey) ? headerKey[0] : headerKey;
  if (!key || !req.authUser) {
    const result = fn();
    reply.code(result.status);
    return result.body;
  }

  const endpoint = `${req.method}:${req.routeOptions?.url ?? req.url}`;
  const reqHash = hashRequestPayload(req.body);
  const existing = queryOne<{
    request_hash: string;
    response_status: number;
    response_body_json: string;
  }>(
    db,
    `SELECT request_hash, response_status, response_body_json
     FROM idempotency_keys
     WHERE user_id = ? AND endpoint = ? AND idempotency_key = ?`,
    req.authUser.id,
    endpoint,
    key
  );

  if (existing) {
    if (existing.request_hash !== reqHash) {
      writeAuditLog(db, {
        userId: req.authUser.id,
        sessionId: req.authUser.sessionId,
        action: 'DUPLICATE_IDEMPOTENCY_CONFLICT',
        entityType: 'DOCUMENT',
        reason: `Idempotency key ${key} reused with mismatched payload`,
        ipAddress: req.ip,
        severity: 'SENSITIVE',
      });
      reply.code(409).send({
        error: 'تم استخدام مفتاح منع التكرار سابقًا لعملية مختلفة',
      });
      return undefined;
    }
    reply.header('X-Idempotent-Replay', 'true');
    reply.code(existing.response_status);
    return JSON.parse(existing.response_body_json) as T;
  }

  const result = fn();
  execute(
    db,
    `INSERT INTO idempotency_keys (user_id, endpoint, idempotency_key, request_hash, response_status, response_body_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    req.authUser.id,
    endpoint,
    key,
    reqHash,
    result.status,
    JSON.stringify(result.body),
    new Date().toISOString()
  );
  reply.code(result.status);
  return result.body;
}
