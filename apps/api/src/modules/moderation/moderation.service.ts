import { Inject, Injectable } from '@nestjs/common';
import { NOTIFICATION_TYPES } from '@yamna/shared';
import { DatabaseService } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { AuthContext, RequestContext } from '../../kernel/request-context';
import { AuditService } from '../audit/audit.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { RebacService } from '../authorization/rebac.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  CreateContentReportInput,
  ReportReasonCode,
  ReportStatus,
  ReportTargetType,
  ResolveContentReportInput,
} from './moderation.schemas';

export interface ContentReportUserRef {
  id: string;
  username: string;
  fullName: string;
  avatarMediaId: string | null;
}

export interface ContentReportDto {
  id: string;
  targetType: ReportTargetType;
  targetId: string;
  targetSnapshot: string | null;
  reasonCode: ReportReasonCode;
  details: string | null;
  status: ReportStatus;
  moderatorNote: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  reporter: ContentReportUserRef;
  targetOwner: ContentReportUserRef | null;
  moderator: ContentReportUserRef | null;
}

export interface ModerationQueueSummaryDto {
  items: ContentReportDto[];
  counts: {
    open: number;
    inReview: number;
    resolvedRemoved: number;
    resolvedWarned: number;
    dismissed: number;
    total: number;
  };
}

interface RawReportRow {
  id: string | number;
  target_type: ReportTargetType;
  target_id: string | number;
  target_snapshot: string | null;
  reason_code: ReportReasonCode;
  details: string | null;
  status: ReportStatus;
  moderator_note: string | null;
  resolved_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
  reporter_user_id: string | number;
  reporter_username: string;
  reporter_full_name: string;
  reporter_avatar_media_id: string | number | null;
  owner_user_id: string | number | null;
  owner_username: string | null;
  owner_full_name: string | null;
  owner_avatar_media_id: string | number | null;
  moderator_user_id: string | number | null;
  moderator_username: string | null;
  moderator_full_name: string | null;
  moderator_avatar_media_id: string | number | null;
}

@Injectable()
export class ModerationService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
    @Inject(RebacService) private readonly rebac: RebacService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
  ) {}

  private mapRow(row: RawReportRow): ContentReportDto {
    return {
      id: String(row.id),
      targetType: row.target_type,
      targetId: String(row.target_id),
      targetSnapshot: row.target_snapshot,
      reasonCode: row.reason_code,
      details: row.details,
      status: row.status,
      moderatorNote: row.moderator_note,
      resolvedAt: row.resolved_at ? new Date(row.resolved_at).toISOString() : null,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      reporter: {
        id: String(row.reporter_user_id),
        username: row.reporter_username,
        fullName: row.reporter_full_name,
        avatarMediaId: row.reporter_avatar_media_id ? String(row.reporter_avatar_media_id) : null,
      },
      targetOwner: row.owner_user_id
        ? {
            id: String(row.owner_user_id),
            username: row.owner_username ?? 'unknown',
            fullName: row.owner_full_name ?? 'مستخدم',
            avatarMediaId: row.owner_avatar_media_id ? String(row.owner_avatar_media_id) : null,
          }
        : null,
      moderator: row.moderator_user_id
        ? {
            id: String(row.moderator_user_id),
            username: row.moderator_username ?? 'moderator',
            fullName: row.moderator_full_name ?? 'مشرف',
            avatarMediaId: row.moderator_avatar_media_id ? String(row.moderator_avatar_media_id) : null,
          }
        : null,
    };
  }

  private async resolveTargetMeta(
    auth: AuthContext,
    targetType: ReportTargetType,
    targetId: string,
  ): Promise<{ ownerUserId: string | null; snapshot: string }> {
    if (targetType === 'post') {
      const res = await this.db.query<{
        id: string | number;
        author_user_id: string | number;
        body_text: string | null;
        status: string;
      }>(
        `SELECT id, author_user_id, body_text, status FROM posts WHERE id = $1::bigint`,
        [targetId],
      );
      if (
        res.rows.length === 0 ||
        (res.rows[0].status !== 'published' && res.rows[0].status !== 'pending_group_approval')
      ) {
        throw Errors.notFound('Post not found.', 'المنشور غير موجود أو لم يعد متاحًا.');
      }
      const ownerId = String(res.rows[0].author_user_id);
      if (ownerId === auth.userId) {
        throw Errors.conflict('SELF_REPORT_FORBIDDEN', 'You cannot report your own post.', 'لا يمكنك الإبلاغ عن منشورك الخاص.');
      }
      const rel = await this.rebac.getRelationship(auth.userId, ownerId);
      if (rel.viewerBlockedTarget || rel.targetBlockedViewer) {
        throw Errors.notFound('Post not found.', 'المنشور غير متاح.');
      }
      const text = (res.rows[0].body_text ?? '').trim();
      return {
        ownerUserId: ownerId,
        snapshot: text ? text.slice(0, 240) : 'منشور وسائط / مشاركة',
      };
    }

    if (targetType === 'comment') {
      const res = await this.db.query<{
        id: string | number;
        user_id: string | number;
        comment_text: string;
        status: string;
      }>(
        `SELECT id, user_id, comment_text, status FROM comments WHERE id = $1::bigint`,
        [targetId],
      );
      if (res.rows.length === 0 || res.rows[0].status !== 'active') {
        throw Errors.notFound('Comment not found.', 'التعليق غير موجود.');
      }
      const ownerId = String(res.rows[0].user_id);
      if (ownerId === auth.userId) {
        throw Errors.conflict('SELF_REPORT_FORBIDDEN', 'You cannot report your own comment.', 'لا يمكنك الإبلاغ عن تعليقك الخاص.');
      }
      return {
        ownerUserId: ownerId,
        snapshot: res.rows[0].comment_text.trim().slice(0, 240),
      };
    }

    if (targetType === 'reel') {
      const res = await this.db.query<{
        id: string | number;
        author_user_id: string | number;
        caption: string | null;
        status: string;
      }>(
        `SELECT id, author_user_id, caption, status FROM reels WHERE id = $1::bigint`,
        [targetId],
      );
      if (res.rows.length === 0 || res.rows[0].status !== 'published') {
        throw Errors.notFound('Reel not found.', 'مقطع الريلز غير موجود.');
      }
      const ownerId = String(res.rows[0].author_user_id);
      if (ownerId === auth.userId) {
        throw Errors.conflict('SELF_REPORT_FORBIDDEN', 'You cannot report your own Reel.', 'لا يمكنك الإبلاغ عن الريلز الخاص بك.');
      }
      const caption = (res.rows[0].caption ?? '').trim();
      return {
        ownerUserId: ownerId,
        snapshot: caption ? caption.slice(0, 240) : 'فيديو ريلز قصير',
      };
    }

    if (targetType === 'reel_comment') {
      const res = await this.db.query<{
        id: string | number;
        user_id: string | number;
        comment_text: string;
        status: string;
      }>(
        `SELECT id, user_id, comment_text, status FROM reel_comments WHERE id = $1::bigint`,
        [targetId],
      );
      if (res.rows.length === 0 || res.rows[0].status !== 'active') {
        throw Errors.notFound('Reel comment not found.', 'تعليق الريلز غير موجود.');
      }
      const ownerId = String(res.rows[0].user_id);
      if (ownerId === auth.userId) {
        throw Errors.conflict('SELF_REPORT_FORBIDDEN', 'You cannot report your own comment.', 'لا يمكنك الإبلاغ عن تعليقك الخاص.');
      }
      return {
        ownerUserId: ownerId,
        snapshot: res.rows[0].comment_text.trim().slice(0, 240),
      };
    }

    if (targetType === 'story') {
      const res = await this.db.query<{
        id: string | number;
        author_user_id: string | number;
        caption: string | null;
      }>(
        `SELECT id, author_user_id, caption FROM stories WHERE id = $1::bigint`,
        [targetId],
      );
      if (res.rows.length === 0) {
        throw Errors.notFound('Story not found.', 'القصة غير موجودة أو انتهت صلاحيتها.');
      }
      const ownerId = String(res.rows[0].author_user_id);
      if (ownerId === auth.userId) {
        throw Errors.conflict('SELF_REPORT_FORBIDDEN', 'You cannot report your own story.', 'لا يمكنك الإبلاغ عن قصتك الخاصة.');
      }
      const caption = (res.rows[0].caption ?? '').trim();
      return {
        ownerUserId: ownerId,
        snapshot: caption ? caption.slice(0, 240) : 'قصة مصورة (24 ساعة)',
      };
    }

    if (targetType === 'user') {
      if (targetId === auth.userId) {
        throw Errors.conflict('SELF_REPORT_FORBIDDEN', 'You cannot report your own account.', 'لا يمكنك الإبلاغ عن حسابك الشخصي.');
      }
      const res = await this.db.query<{
        id: string | number;
        username: string;
        full_name: string;
        account_status: string;
      }>(
        `SELECT id, username, full_name, account_status FROM users WHERE id = $1::bigint`,
        [targetId],
      );
      if (res.rows.length === 0 || res.rows[0].account_status === 'deleted_anonymized') {
        throw Errors.notFound('User not found.', 'الحساب غير موجود.');
      }
      return {
        ownerUserId: String(res.rows[0].id),
        snapshot: `${res.rows[0].full_name} (@${res.rows[0].username})`.slice(0, 240),
      };
    }

    // group
    const res = await this.db.query<{
      id: string | number;
      created_by: string | number;
      name: string;
      description: string | null;
      status: string;
    }>(
      `SELECT id, created_by, name, description, status FROM groups WHERE id = $1::bigint`,
      [targetId],
    );
    if (res.rows.length === 0 || res.rows[0].status === 'suspended') {
      throw Errors.notFound('Group not found.', 'المجموعة غير موجودة.');
    }
    const ownerId = String(res.rows[0].created_by);
    if (ownerId === auth.userId) {
      throw Errors.conflict('SELF_REPORT_FORBIDDEN', 'You cannot report a group you created.', 'لا يمكنك الإبلاغ عن مجموعة أنشأتها بنفسك.');
    }
    const desc = (res.rows[0].description ?? '').trim();
    return {
      ownerUserId: ownerId,
      snapshot: `${res.rows[0].name}${desc ? ` — ${desc}` : ''}`.slice(0, 240),
    };
  }

  async createReport(
    auth: AuthContext,
    input: CreateContentReportInput,
    ctx: RequestContext,
  ): Promise<ContentReportDto> {
    this.authz.assertAccountCanPerform(auth, 'safety');
    const targetMeta = await this.resolveTargetMeta(auth, input.targetType, input.targetId);

    const ins = await this.db.query<{ id: string | number }>(
      `INSERT INTO content_reports (
         target_type, target_id, reporter_user_id, target_owner_user_id,
         reason_code, details, target_snapshot, status
       )
       VALUES ($1, $2::bigint, $3::bigint, $4::bigint, $5, $6, $7, 'open')
       ON CONFLICT (target_type, target_id, reporter_user_id)
       DO UPDATE SET
         reason_code = EXCLUDED.reason_code,
         details = EXCLUDED.details,
         target_snapshot = EXCLUDED.target_snapshot,
         status = CASE
           WHEN content_reports.status IN ('open', 'in_review') THEN 'open'
           ELSE content_reports.status
         END,
         updated_at = NOW()
       RETURNING id`,
      [
        input.targetType,
        input.targetId,
        auth.userId,
        targetMeta.ownerUserId,
        input.reasonCode,
        input.details,
        targetMeta.snapshot,
      ],
    );

    const reportId = String(ins.rows[0].id);

    await this.audit.record({
      actorUserId: auth.userId,
      actorRoleSnapshot: 'USER',
      actionCode: 'CONTENT_REPORT_SUBMITTED',
      targetType: input.targetType,
      targetId: input.targetId,
      reason: input.reasonCode,
      afterData: {
        reportId,
        reasonCode: input.reasonCode,
        targetOwnerUserId: targetMeta.ownerUserId,
      },
      ipAddress: ctx.ipAddress,
      requestId: ctx.requestId,
    });

    const full = await this.findReportById(reportId);
    return full!;
  }

  private async findReportById(reportId: string): Promise<ContentReportDto | null> {
    const res = await this.db.query<RawReportRow>(
      `SELECT r.id, r.target_type, r.target_id, r.target_snapshot,
              r.reason_code, r.details, r.status, r.moderator_note,
              r.resolved_at, r.created_at, r.updated_at,
              r.reporter_user_id, rep.username AS reporter_username, rep.full_name AS reporter_full_name, rep.avatar_media_id AS reporter_avatar_media_id,
              r.target_owner_user_id AS owner_user_id, own.username AS owner_username, own.full_name AS owner_full_name, own.avatar_media_id AS owner_avatar_media_id,
              r.moderator_user_id, mod.username AS moderator_username, mod.full_name AS moderator_full_name, mod.avatar_media_id AS moderator_avatar_media_id
       FROM content_reports r
       JOIN users rep ON rep.id = r.reporter_user_id
       LEFT JOIN users own ON own.id = r.target_owner_user_id
       LEFT JOIN users mod ON mod.id = r.moderator_user_id
       WHERE r.id = $1::bigint`,
      [reportId],
    );
    if (res.rows.length === 0) return null;
    return this.mapRow(res.rows[0]);
  }

  async listMyReports(auth: AuthContext): Promise<ContentReportDto[]> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const res = await this.db.query<RawReportRow>(
      `SELECT r.id, r.target_type, r.target_id, r.target_snapshot,
              r.reason_code, r.details, r.status, r.moderator_note,
              r.resolved_at, r.created_at, r.updated_at,
              r.reporter_user_id, rep.username AS reporter_username, rep.full_name AS reporter_full_name, rep.avatar_media_id AS reporter_avatar_media_id,
              r.target_owner_user_id AS owner_user_id, own.username AS owner_username, own.full_name AS owner_full_name, own.avatar_media_id AS owner_avatar_media_id,
              r.moderator_user_id, mod.username AS moderator_username, mod.full_name AS moderator_full_name, mod.avatar_media_id AS moderator_avatar_media_id
       FROM content_reports r
       JOIN users rep ON rep.id = r.reporter_user_id
       LEFT JOIN users own ON own.id = r.target_owner_user_id
       LEFT JOIN users mod ON mod.id = r.moderator_user_id
       WHERE r.reporter_user_id = $1::bigint
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT 50`,
      [auth.userId],
    );
    return res.rows.map((row) => this.mapRow(row));
  }

  async listAdminQueue(
    auth: AuthContext,
    filters: { status?: string; targetType?: string; limit?: number },
  ): Promise<ModerationQueueSummaryDto> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);
    const params: unknown[] = [];
    const where: string[] = [];

    if (filters.status && filters.status !== 'all') {
      params.push(filters.status);
      where.push(`r.status = $${params.length}`);
    }
    if (filters.targetType && filters.targetType !== 'all') {
      params.push(filters.targetType);
      where.push(`r.target_type = $${params.length}`);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    params.push(limit);

    const [rowsRes, countsRes] = await Promise.all([
      this.db.query<RawReportRow>(
        `SELECT r.id, r.target_type, r.target_id, r.target_snapshot,
                r.reason_code, r.details, r.status, r.moderator_note,
                r.resolved_at, r.created_at, r.updated_at,
                r.reporter_user_id, rep.username AS reporter_username, rep.full_name AS reporter_full_name, rep.avatar_media_id AS reporter_avatar_media_id,
                r.target_owner_user_id AS owner_user_id, own.username AS owner_username, own.full_name AS owner_full_name, own.avatar_media_id AS owner_avatar_media_id,
                r.moderator_user_id, mod.username AS moderator_username, mod.full_name AS moderator_full_name, mod.avatar_media_id AS moderator_avatar_media_id
         FROM content_reports r
         JOIN users rep ON rep.id = r.reporter_user_id
         LEFT JOIN users own ON own.id = r.target_owner_user_id
         LEFT JOIN users mod ON mod.id = r.moderator_user_id
         ${whereSql}
         ORDER BY
           CASE r.status WHEN 'open' THEN 0 WHEN 'in_review' THEN 1 ELSE 2 END ASC,
           r.created_at DESC,
           r.id DESC
         LIMIT $${params.length}`,
        params,
      ),
      this.db.query<{ status: ReportStatus; cnt: string | number }>(
        `SELECT status, COUNT(*) AS cnt FROM content_reports GROUP BY status`,
      ),
    ]);

    const counts = {
      open: 0,
      inReview: 0,
      resolvedRemoved: 0,
      resolvedWarned: 0,
      dismissed: 0,
      total: 0,
    };
    for (const r of countsRes.rows) {
      const n = Number(r.cnt);
      counts.total += n;
      if (r.status === 'open') counts.open = n;
      else if (r.status === 'in_review') counts.inReview = n;
      else if (r.status === 'resolved_removed') counts.resolvedRemoved = n;
      else if (r.status === 'resolved_warned') counts.resolvedWarned = n;
      else if (r.status === 'dismissed') counts.dismissed = n;
    }

    return {
      items: rowsRes.rows.map((row) => this.mapRow(row)),
      counts,
    };
  }

  async resolveReport(
    auth: AuthContext,
    reportId: string,
    input: ResolveContentReportInput,
    ctx: RequestContext,
  ): Promise<ContentReportDto> {
    this.authz.assertAccountCanPerform(auth, 'write');

    const updatedInfo = await this.db.transaction(async (tx) => {
      const existing = await tx.query<{
        id: string | number;
        target_type: ReportTargetType;
        target_id: string | number;
        reporter_user_id: string | number;
        target_owner_user_id: string | number | null;
        status: ReportStatus;
        reason_code: ReportReasonCode;
      }>(
        `SELECT id, target_type, target_id, reporter_user_id, target_owner_user_id, status, reason_code
         FROM content_reports
         WHERE id = $1::bigint`,
        [reportId],
      );

      if (existing.rows.length === 0) {
        throw Errors.notFound('Report not found.', 'البلاغ غير موجود.');
      }

      const row = existing.rows[0];
      const targetIdStr = String(row.target_id);
      const isFinalDecision = input.status !== 'in_review';

      // Execute real moderation enforcement when removing offending content
      if (input.status === 'resolved_removed') {
        if (row.target_type === 'post') {
          await tx.query(
            `UPDATE posts SET status = 'deleted_by_moderation', updated_at = NOW() WHERE id = $1::bigint`,
            [targetIdStr],
          );
        } else if (row.target_type === 'comment') {
          const cUpd = await tx.query<{ post_id: string | number }>(
            `UPDATE comments SET status = 'hidden_by_moderation', updated_at = NOW()
             WHERE id = $1::bigint AND status = 'active'
             RETURNING post_id`,
            [targetIdStr],
          );
          if (cUpd.rows.length > 0) {
            await tx.query(
              `UPDATE posts SET comments_count = GREATEST(0, comments_count - 1) WHERE id = $1::bigint`,
              [cUpd.rows[0].post_id],
            );
          }
        } else if (row.target_type === 'reel') {
          await tx.query(
            `UPDATE reels SET status = 'removed', updated_at = NOW() WHERE id = $1::bigint`,
            [targetIdStr],
          );
        } else if (row.target_type === 'reel_comment') {
          const rcUpd = await tx.query<{ reel_id: string | number }>(
            `UPDATE reel_comments SET status = 'deleted'
             WHERE id = $1::bigint AND status = 'active'
             RETURNING reel_id`,
            [targetIdStr],
          );
          if (rcUpd.rows.length > 0) {
            await tx.query(
              `UPDATE reels SET comments_count = GREATEST(0, comments_count - 1) WHERE id = $1::bigint`,
              [rcUpd.rows[0].reel_id],
            );
          }
        } else if (row.target_type === 'story') {
          await tx.query(
            `UPDATE stories SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1::bigint`,
            [targetIdStr],
          );
        } else if (row.target_type === 'group') {
          await tx.query(
            `UPDATE groups SET status = 'suspended', updated_at = NOW() WHERE id = $1::bigint`,
            [targetIdStr],
          );
        } else if (row.target_type === 'user') {
          if (targetIdStr === auth.userId) {
            throw Errors.forbidden(
              'CANNOT_RESTRICT_SELF',
              'Moderators cannot restrict their own account.',
              'لا يمكن للمشرف تقييد حسابه الشخصي.',
            );
          }
          const superCheck = await tx.query<{ code: string }>(
            `SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1::bigint AND r.code = 'SUPER_ADMIN'`,
            [targetIdStr],
          );
          if (superCheck.rows.length > 0) {
            throw Errors.forbidden(
              'CANNOT_RESTRICT_SUPER_ADMIN',
              'Cannot restrict a Super Administrator account.',
              'لا يمكن تقييد حساب مدير النظام الأعلى.',
            );
          }
          await tx.query(
            `UPDATE users SET account_status = 'restricted', updated_at = NOW() WHERE id = $1::bigint`,
            [targetIdStr],
          );
        }
      }

      await tx.query(
        `UPDATE content_reports
         SET status = $2,
             moderator_user_id = $3::bigint,
             moderator_note = COALESCE($4, moderator_note),
             resolved_at = CASE WHEN $5::boolean THEN NOW() ELSE resolved_at END,
             updated_at = NOW()
         WHERE id = $1::bigint`,
        [reportId, input.status, auth.userId, input.moderatorNote, isFinalDecision],
      );

      // If offending content was removed, auto-resolve sibling open reports for the same target
      if (input.status === 'resolved_removed') {
        await tx.query(
          `UPDATE content_reports
           SET status = 'resolved_removed',
               moderator_user_id = $3::bigint,
               moderator_note = COALESCE($4, moderator_note),
               resolved_at = NOW(),
               updated_at = NOW()
           WHERE target_type = $1 AND target_id = $2::bigint AND id <> $5::bigint AND status IN ('open', 'in_review')`,
          [row.target_type, targetIdStr, auth.userId, input.moderatorNote, reportId],
        );
      }

      await this.audit.record(
        {
          actorUserId: auth.userId,
          actorRoleSnapshot: auth.roles[0] ?? 'MODERATOR',
          actionCode: 'MODERATION_REPORT_RESOLVED',
          targetType: row.target_type,
          targetId: targetIdStr,
          reason: input.moderatorNote ?? input.status,
          beforeData: { status: row.status },
          afterData: {
            reportId,
            status: input.status,
            reasonCode: row.reason_code,
          },
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );

      if (isFinalDecision) {
        await this.notifications.emit(
          {
            recipientUserId: String(row.reporter_user_id),
            actorUserId: null,
            notificationType: NOTIFICATION_TYPES.REPORT_UPDATED,
            isMandatory: true,
            category: 'moderation',
            payload: {
              reportId,
              targetType: row.target_type,
              targetId: targetIdStr,
              decision: input.status,
              moderatorNote: input.moderatorNote,
            },
          },
          tx,
        );
      }

      return { reportId };
    });

    const full = await this.findReportById(updatedInfo.reportId);
    return full!;
  }
}
