import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService, DbExecutor } from '../../kernel/database.service';

export interface AuditRecordInput {
  actorUserId?: string | null;
  actorRoleSnapshot?: string | null;
  actionCode: string;
  targetType?: string | null;
  targetId?: string | null;
  ruleCode?: string | null;
  reason?: string | null;
  beforeData?: Record<string, unknown> | null;
  afterData?: Record<string, unknown> | null;
  ipAddress?: string | null;
  requestId?: string | null;
}

export interface AuditLogEntry {
  id: string;
  actorUserId: string | null;
  actorUsername: string | null;
  actorRoleSnapshot: string | null;
  actionCode: string;
  targetType: string | null;
  targetId: string | null;
  ruleCode: string | null;
  reason: string | null;
  beforeData: Record<string, unknown> | null;
  afterData: Record<string, unknown> | null;
  ipAddress: string | null;
  requestId: string | null;
  createdAt: string;
}

interface AuditRow {
  id: string | number;
  actor_user_id: string | number | null;
  actor_username: string | null;
  actor_role_snapshot: string | null;
  action_code: string;
  target_type: string | null;
  target_id: string | number | null;
  rule_code: string | null;
  reason: string | null;
  before_data: Record<string, unknown> | null;
  after_data: Record<string, unknown> | null;
  ip_address: string | null;
  request_id: string | null;
  created_at: string | Date;
}

@Injectable()
export class AuditService {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  async record(input: AuditRecordInput, tx?: DbExecutor): Promise<string> {
    const exec = tx ?? this.db;
    const res = await exec.query<{ id: string | number }>(
      `INSERT INTO audit_logs (
         actor_user_id,
         actor_role_snapshot,
         action_code,
         target_type,
         target_id,
         rule_code,
         reason,
         before_data,
         after_data,
         ip_address,
         request_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::inet, $11)
       RETURNING id`,
      [
        input.actorUserId ?? null,
        input.actorRoleSnapshot ?? null,
        input.actionCode,
        input.targetType ?? null,
        input.targetId ?? null,
        input.ruleCode ?? null,
        input.reason ?? null,
        input.beforeData ? JSON.stringify(input.beforeData) : null,
        input.afterData ? JSON.stringify(input.afterData) : null,
        input.ipAddress ?? null,
        input.requestId ?? null,
      ],
    );
    return String(res.rows[0].id);
  }

  async list(filters: {
    actionCode?: string;
    actorUserId?: string;
    targetType?: string;
    cursor?: string;
    limit?: number;
  }): Promise<{ items: AuditLogEntry[]; nextCursor: string | null; hasMore: boolean }> {
    const limit = Math.min(Math.max(filters.limit ?? 20, 1), 50);
    const where: string[] = [];
    const params: unknown[] = [];

    if (filters.actionCode) {
      params.push(filters.actionCode);
      where.push(`a.action_code = $${params.length}`);
    }
    if (filters.actorUserId && /^\d+$/.test(filters.actorUserId)) {
      params.push(filters.actorUserId);
      where.push(`a.actor_user_id = $${params.length}`);
    }
    if (filters.targetType) {
      params.push(filters.targetType);
      where.push(`a.target_type = $${params.length}`);
    }
    if (filters.cursor && /^\d+$/.test(filters.cursor)) {
      params.push(filters.cursor);
      where.push(`a.id < $${params.length}`);
    }

    params.push(limit + 1);
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const res = await this.db.query<AuditRow>(
      `SELECT a.id,
              a.actor_user_id,
              u.username AS actor_username,
              a.actor_role_snapshot,
              a.action_code,
              a.target_type,
              a.target_id,
              a.rule_code,
              a.reason,
              a.before_data,
              a.after_data,
              a.ip_address::text AS ip_address,
              a.request_id,
              a.created_at
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_user_id
       ${whereSql}
       ORDER BY a.id DESC
       LIMIT $${params.length}`,
      params,
    );

    const hasMore = res.rows.length > limit;
    const slice = hasMore ? res.rows.slice(0, limit) : res.rows;
    const items: AuditLogEntry[] = slice.map((r) => ({
      id: String(r.id),
      actorUserId: r.actor_user_id !== null ? String(r.actor_user_id) : null,
      actorUsername: r.actor_username ?? null,
      actorRoleSnapshot: r.actor_role_snapshot,
      actionCode: r.action_code,
      targetType: r.target_type,
      targetId: r.target_id !== null ? String(r.target_id) : null,
      ruleCode: r.rule_code,
      reason: r.reason,
      beforeData: r.before_data,
      afterData: r.after_data,
      ipAddress: r.ip_address,
      requestId: r.request_id,
      createdAt: new Date(r.created_at).toISOString(),
    }));

    return {
      items,
      nextCursor: hasMore && items.length > 0 ? items[items.length - 1].id : null,
      hasMore,
    };
  }
}
