import { Inject, Injectable } from '@nestjs/common';
import { REALTIME_EVENT_TYPES } from '@yamna/shared';
import { DatabaseService, DbExecutor } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { AuthContext } from '../../kernel/request-context';
import { buildPage, Page } from '../../kernel/validation';
import { AuthorizationService } from '../authorization/authorization.service';
import { RebacService } from '../authorization/rebac.service';
import { DomainEventBus } from '../realtime/domain-event-bus.service';
import { NotificationCategory, NotificationType } from './notification-types';
import {
  PushPlatformKind,
  PushProviderKind,
  sanitizePushPayloadZeroPreview,
} from './push-providers.adapter';

export interface NotificationPreferences {
  pushEnabled: boolean;
  emailEnabled: boolean;
  friendRequestsPush: boolean;
  messagesPush: boolean;
  commentsPush: boolean;
  reactionsPush: boolean;
  groupsPush: boolean;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPreferences = {
  pushEnabled: true,
  emailEnabled: true,
  friendRequestsPush: true,
  messagesPush: true,
  commentsPush: true,
  reactionsPush: true,
  groupsPush: true,
};

export interface NotificationItem {
  id: string;
  notificationType: NotificationType | (string & {});
  isMandatory: boolean;
  actor: { id: string; username: string; fullName: string; avatarMediaId: string | null } | null;
  payload: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
}

export interface EmitNotificationInput {
  recipientUserId: string;
  actorUserId?: string | null;
  notificationType: NotificationType;
  payload: Record<string, unknown>;
  isMandatory?: boolean;
  category?: NotificationCategory;
}

export interface CommittedNotificationEvent {
  notificationId: string;
  recipientUserId: string;
  actorUserId: string | null;
  notificationType: NotificationType;
  category?: NotificationCategory;
  isMandatory: boolean;
  payload: Record<string, unknown>;
}

export type PostCommitNotificationListener = (event: CommittedNotificationEvent) => void | Promise<void>;

@Injectable()
export class NotificationsService {
  // Captured push dispatches for deterministic verification in dev/test (VAPID/FCM/APNs adapter boundary)
  public readonly dispatchedPushLog: {
    userId: string;
    token: string;
    provider?: PushProviderKind;
    platform?: PushPlatformKind;
    sessionId?: string | null;
    type: string;
    payload: Record<string, unknown>;
  }[] = [];
  private readonly postCommitListeners = new Set<PostCommitNotificationListener>();

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
    @Inject(RebacService) private readonly rebac: RebacService,
    @Inject(DomainEventBus) private readonly eventBus: DomainEventBus,
  ) { }

  /**
   * Registers a post-commit observer invoked strictly AFTER the notification's enclosing
   * transaction commits (never during open transactions or after rollback).
   */
  registerPostCommitListener(listener: PostCommitNotificationListener): () => void {
    this.postCommitListeners.add(listener);
    return () => {
      this.postCommitListeners.delete(listener);
    };
  }

  /**
   * Emits canonical in_app notification (BR-NTF-01) atomically within `tx` (if provided) and
   * defers all non-transactional delivery side effects (push preference check, device-token lookup,
   * FCM push dispatch, and post-commit event listeners) strictly outside the transaction via `afterCommit`.
   *
   * Preserves BR-NTF-02 (mandatory security/moderation notices never silenced) and
   * BR-NTF-03 (never notifying across a bilateral block or to a suspended account).
   */
  async emit(input: EmitNotificationInput, tx?: DbExecutor): Promise<string | null> {
    const exec = tx ?? this.db;
    if (input.actorUserId && input.actorUserId === input.recipientUserId) return null;

    const recipient = await this.rebac.findUserById(input.recipientUserId, exec);
    if (!recipient || recipient.accountStatus === 'deleted_anonymized') return null;
    if (!input.isMandatory && recipient.accountStatus === 'suspended') return null;

    if (input.actorUserId && !input.isMandatory) {
      if (await this.rebac.isBlockedEitherWay(input.actorUserId, input.recipientUserId, exec)) {
        return null;
      }
    }

    const ins = await exec.query<{ id: string | number; created_at: string | Date }>(
      `INSERT INTO notifications (
         user_id, actor_user_id, notification_type, channel, is_mandatory, payload_json, delivery_status
       )
       VALUES ($1, $2, $3, 'in_app', $4, $5::jsonb, 'sent')
       RETURNING id, created_at`,
      [
        input.recipientUserId,
        input.actorUserId ?? null,
        input.notificationType,
        Boolean(input.isMandatory),
        JSON.stringify(input.payload),
      ],
    );

    const notificationId = String(ins.rows[0].id);
    const createdAtIso = new Date(ins.rows[0].created_at).toISOString();
    const committedEvent: CommittedNotificationEvent = {
      notificationId,
      recipientUserId: input.recipientUserId,
      actorUserId: input.actorUserId ?? null,
      notificationType: input.notificationType,
      category: input.category,
      isMandatory: Boolean(input.isMandatory),
      payload: { ...input.payload },
    };

    // Defer external push dispatch & live personal-room real-time event strictly outside DB transaction (post-COMMIT only)
    await this.db.runAfterCommit(tx, async () => {
      await this.dispatchPushSideEffect(committedEvent);
      await this.publishRealtimeCreated(committedEvent, createdAtIso);
    });

    // Defer registered post-commit event listeners individually so one failure cannot block another
    if (this.postCommitListeners.size > 0) {
      for (const listener of Array.from(this.postCommitListeners)) {
        await this.db.runAfterCommit(tx, async () => {
          await listener(committedEvent);
        });
      }
    }

    return notificationId;
  }

  private async dispatchPushSideEffect(event: CommittedNotificationEvent): Promise<void> {
    const prefs = await this.getPreferencesByUserId(event.recipientUserId, this.db);
    const shouldPush = event.isMandatory || this.isPushAllowedForCategory(prefs, event.category);
    if (!shouldPush) return;

    // Phase 2I (CHAT-DEC-11 Option A): ONLY dispatch push to active tokens whose bound session is still valid!
    const devices = await this.db.query<{
      token: string;
      provider: PushProviderKind;
      device_platform: PushPlatformKind;
      session_id: string | number | null;
    }>(
      `SELECT dt.token, dt.provider, dt.device_platform, dt.session_id
       FROM device_tokens dt
       LEFT JOIN user_sessions us ON us.id = dt.session_id
       WHERE dt.user_id = $1::bigint
         AND dt.is_active = TRUE
         AND (dt.session_id IS NULL OR (us.revoked_at IS NULL AND us.expires_at > NOW()))`,
      [event.recipientUserId],
    );
    // PD-03 Zero-Preview Guarantee: sanitize payload before push dispatch!
    const sanitized = sanitizePushPayloadZeroPreview(event.notificationType, event.payload);
    for (const dev of devices.rows) {
      this.dispatchedPushLog.push({
        userId: event.recipientUserId,
        token: dev.token,
        provider: dev.provider,
        platform: dev.device_platform,
        sessionId: dev.session_id !== null ? String(dev.session_id) : null,
        type: event.notificationType,
        payload: {
          ...sanitized.metadata,
          titleAr: sanitized.titleAr,
          titleEn: sanitized.titleEn,
          deepLinkPath: sanitized.deepLinkPath,
        },
      });
    }
  }

  private async publishRealtimeCreated(
    event: CommittedNotificationEvent,
    createdAtIso: string,
  ): Promise<void> {
    let actor: NotificationItem['actor'] = null;
    if (event.actorUserId) {
      const actorRow = await this.rebac.findUserById(event.actorUserId, this.db);
      if (actorRow) {
        actor = {
          id: actorRow.id,
          username: actorRow.username,
          fullName: actorRow.fullName,
          avatarMediaId: actorRow.avatarMediaId ?? null,
        };
      }
    }

    const item: NotificationItem = {
      id: event.notificationId,
      notificationType: event.notificationType,
      isMandatory: event.isMandatory,
      actor,
      payload: event.payload,
      readAt: null,
      createdAt: createdAtIso,
    };

    await this.eventBus.publishAfterCommit(
      undefined,
      { rooms: [DomainEventBus.userRoom(event.recipientUserId)] },
      {
        type: REALTIME_EVENT_TYPES.NOTIFICATION_CREATED,
        entityId: event.notificationId,
        actorId: event.actorUserId,
        payload: { notification: item },
      },
    );
  }

  private isPushAllowedForCategory(
    prefs: NotificationPreferences,
    category?: EmitNotificationInput['category'],
  ): boolean {
    if (!prefs.pushEnabled) return false;
    if (category === 'friend_requests') return prefs.friendRequestsPush;
    if (category === 'messages') return prefs.messagesPush;
    if (category === 'comments') return prefs.commentsPush;
    if (category === 'reactions') return prefs.reactionsPush;
    if (category === 'groups') return prefs.groupsPush;
    return true;
  }

  /**
   * Shared ReBAC visibility predicate for in-app notifications (BR-NTF-02 + BR-NTF-03).
   * Guarantees identical bilateral-block filtering across inbox items, unreadCount, markRead, and markAllRead.
   */
  private visibleNotificationPredicate(alias: string, viewerParam: string): string {
    const col = alias ? `${alias}.` : '';
    return `(
      ${col}is_mandatory = TRUE
      OR ${col}actor_user_id IS NULL
      OR ${this.rebac.blockFilterSql(`${col}actor_user_id`, viewerParam)}
    )`;
  }

  async listInbox(
    auth: AuthContext,
    cursor: string | null,
    limitRaw?: number,
    sinceId: string | null = null,
    filters?: { unreadOnly?: boolean; category?: string },
  ): Promise<Page<NotificationItem> & { unreadCount: number }> {
    this.authz.assertAccountCanPerform(auth, 'read');
    if (cursor && sinceId) {
      throw Errors.validation([
        { path: 'sinceId', message: 'Cannot combine cursor (backward) and sinceId (forward) pagination.' },
      ]);
    }
    const limit = Math.min(Math.max(limitRaw ?? 20, 1), 50);
    const visibilitySql = this.visibleNotificationPredicate('n', '$1::bigint');

    const extraConditions: string[] = [];
    if (filters?.unreadOnly) {
      extraConditions.push(`n.read_at IS NULL`);
    }
    const categoryTypesMap: Record<string, string[]> = {
      requests: ['friend_request', 'friend_accepted', 'friend_request_received', 'friend_request_accepted'],
      interactions: ['comment', 'comment_reply', 'post_reaction', 'reel_liked', 'reel_commented', 'post_commented', 'comment_replied'],
      messages: ['direct_message_received'],
      groups: ['group_join_approved'],
      security: ['security_login_alert', 'report_updated'],
    };
    const categoryTypes = filters?.category ? categoryTypesMap[filters.category] : undefined;
    const params: unknown[] = [auth.userId, sinceId ?? cursor, limit + 1];
    if (categoryTypes && categoryTypes.length > 0) {
      params.push(categoryTypes);
      extraConditions.push(`n.notification_type = ANY($${params.length}::text[])`);
    }
    const extraWhereSql = extraConditions.length > 0 ? `AND ${extraConditions.join(' AND ')}` : '';

    const anchorClause = sinceId
      ? `AND n.id > $2::bigint ORDER BY n.id ASC`
      : `AND ($2::bigint IS NULL OR n.id < $2::bigint) ORDER BY n.id DESC`;

    const [rowsRes, unreadRes] = await Promise.all([
      this.db.query<{
        id: string | number;
        notification_type: string;
        is_mandatory: boolean;
        actor_user_id: string | number | null;
        actor_username: string | null;
        actor_full_name: string | null;
        actor_avatar_media_id: string | number | null;
        payload_json: Record<string, unknown>;
        read_at: string | Date | null;
        created_at: string | Date;
      }>(
        `SELECT n.id, n.notification_type, n.is_mandatory, n.actor_user_id,
                u.username AS actor_username, u.full_name AS actor_full_name,
                u.avatar_media_id AS actor_avatar_media_id,
                n.payload_json, n.read_at, n.created_at
         FROM notifications n
         LEFT JOIN users u ON u.id = n.actor_user_id
         WHERE n.user_id = $1::bigint
           AND n.channel = 'in_app'
           AND ${visibilitySql}
           ${extraWhereSql}
           ${anchorClause}
         LIMIT $3`,
        params,
      ),
      this.db.query<{ cnt: string | number }>(
        `SELECT COUNT(*) AS cnt
         FROM notifications n
         WHERE n.user_id = $1::bigint
           AND n.channel = 'in_app'
           AND n.read_at IS NULL
           AND ${visibilitySql}`,
        [auth.userId],
      ),
    ]);

    // Hydrate rich Facebook-grade row context in parallel (zero N+1 queries):
    // 1. Live friend request statuses + mutual friends count
    // 2. Quoted content snippets (comments, posts, reels) + authenticated content thumbnails
    // Note: Direct messages intentionally stay zero-preview (PD-03 privacy guarantee).
    const isNumericId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,19}$/.test(v);
    const truncateSnippet = (raw: string | null | undefined, maxLen = 110): string | null => {
      if (!raw) return null;
      const cleaned = raw.replace(/\s+/g, ' ').trim();
      if (!cleaned) return null;
      return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1).trimEnd()}…` : cleaned;
    };

    const reqIds = Array.from(
      new Set(
        rowsRes.rows
          .map((r) => (isNumericId(r.payload_json?.requestId) ? r.payload_json.requestId : null))
          .filter((x): x is string => Boolean(x)),
      ),
    );

    const friendReqActorIds = Array.from(
      new Set(
        rowsRes.rows
          .filter(
            (r) =>
              (r.notification_type === 'friend_request' || r.notification_type === 'friend_request_received') &&
              r.actor_user_id !== null,
          )
          .map((r) => String(r.actor_user_id)),
      ),
    );

    const postIds = Array.from(
      new Set(
        rowsRes.rows
          .map((r) => (isNumericId(r.payload_json?.postId) ? r.payload_json.postId : null))
          .filter((x): x is string => Boolean(x)),
      ),
    );

    const postCommentIds = Array.from(
      new Set(
        rowsRes.rows
          .filter(
            (r) =>
              (r.notification_type === 'comment' ||
                r.notification_type === 'comment_reply' ||
                r.notification_type === 'post_commented' ||
                r.notification_type === 'comment_replied') &&
              isNumericId(r.payload_json?.commentId),
          )
          .map((r) => String(r.payload_json.commentId)),
      ),
    );

    const reelIds = Array.from(
      new Set(
        rowsRes.rows
          .map((r) => (isNumericId(r.payload_json?.reelId) ? r.payload_json.reelId : null))
          .filter((x): x is string => Boolean(x)),
      ),
    );

    const reelCommentIds = Array.from(
      new Set(
        rowsRes.rows
          .filter((r) => r.notification_type === 'reel_commented' && isNumericId(r.payload_json?.commentId))
          .map((r) => String(r.payload_json.commentId)),
      ),
    );

    const reqStatusById = new Map<string, string>();
    const mutualCountByActorId = new Map<string, number>();
    const postContextById = new Map<string, { snippet: string | null; thumbnailMediaId: string | null }>();
    const postCommentTextById = new Map<string, string>();
    const reelContextById = new Map<string, { snippet: string | null; thumbnailMediaId: string | null }>();
    const reelCommentTextById = new Map<string, string>();

    await Promise.all([
      reqIds.length > 0
        ? this.db
            .query<{ id: string | number; status: string }>(
              `SELECT id, status FROM friend_requests WHERE id = ANY($1::bigint[])`,
              [reqIds],
            )
            .then((res) => {
              for (const fr of res.rows) reqStatusById.set(String(fr.id), fr.status);
            })
        : Promise.resolve(),

      friendReqActorIds.length > 0
        ? this.db
            .query<{ actor_id: string | number; cnt: string | number }>(
              `WITH viewer_friends AS (
                 SELECT CASE WHEN user_one_id = $1::bigint THEN user_two_id ELSE user_one_id END AS friend_id
                 FROM friendships
                 WHERE user_one_id = $1::bigint OR user_two_id = $1::bigint
               )
               SELECT af.actor_id, COUNT(*)::int AS cnt
               FROM (
                 SELECT f.user_one_id AS actor_id, f.user_two_id AS other_id
                 FROM friendships f
                 WHERE f.user_one_id = ANY($2::bigint[])
                 UNION ALL
                 SELECT f.user_two_id AS actor_id, f.user_one_id AS other_id
                 FROM friendships f
                 WHERE f.user_two_id = ANY($2::bigint[])
               ) af
               INNER JOIN viewer_friends vf ON vf.friend_id = af.other_id
               GROUP BY af.actor_id`,
              [auth.userId, friendReqActorIds],
            )
            .then((res) => {
              for (const row of res.rows) mutualCountByActorId.set(String(row.actor_id), Number(row.cnt));
            })
        : Promise.resolve(),

      postIds.length > 0
        ? this.db
            .query<{ id: string | number; body_text: string | null; thumb_media_id: string | number | null }>(
              `SELECT p.id, p.body_text,
                      (
                        SELECT pm.media_asset_id
                        FROM post_media pm
                        INNER JOIN media_assets ma ON ma.id = pm.media_asset_id
                        WHERE pm.post_id = p.id AND ma.media_type = 'image'
                        ORDER BY pm.sort_order ASC
                        LIMIT 1
                      ) AS thumb_media_id
               FROM posts p
               WHERE p.id = ANY($1::bigint[])
                 AND p.status IN ('published', 'pending_group_approval')`,
              [postIds],
            )
            .then((res) => {
              for (const row of res.rows) {
                postContextById.set(String(row.id), {
                  snippet: truncateSnippet(row.body_text),
                  thumbnailMediaId: row.thumb_media_id !== null ? String(row.thumb_media_id) : null,
                });
              }
            })
        : Promise.resolve(),

      postCommentIds.length > 0
        ? this.db
            .query<{ id: string | number; comment_text: string }>(
              `SELECT id, comment_text FROM comments WHERE id = ANY($1::bigint[]) AND status = 'active'`,
              [postCommentIds],
            )
            .then((res) => {
              for (const row of res.rows) {
                const sn = truncateSnippet(row.comment_text);
                if (sn) postCommentTextById.set(String(row.id), sn);
              }
            })
        : Promise.resolve(),

      reelIds.length > 0
        ? this.db
            .query<{ id: string | number; caption: string | null; cover_media_id: string | number | null }>(
              `SELECT id, caption, cover_media_id
               FROM reels
               WHERE id = ANY($1::bigint[]) AND status = 'published'`,
              [reelIds],
            )
            .then((res) => {
              for (const row of res.rows) {
                reelContextById.set(String(row.id), {
                  snippet: truncateSnippet(row.caption),
                  thumbnailMediaId: row.cover_media_id !== null ? String(row.cover_media_id) : null,
                });
              }
            })
        : Promise.resolve(),

      reelCommentIds.length > 0
        ? this.db
            .query<{ id: string | number; comment_text: string }>(
              `SELECT id, comment_text FROM reel_comments WHERE id = ANY($1::bigint[]) AND status = 'active'`,
              [reelCommentIds],
            )
            .then((res) => {
              for (const row of res.rows) {
                const sn = truncateSnippet(row.comment_text);
                if (sn) reelCommentTextById.set(String(row.id), sn);
              }
            })
        : Promise.resolve(),
    ]);

    const page = buildPage(
      rowsRes.rows,
      limit,
      (r) => String(r.id),
      (r): NotificationItem => {
        const basePayload = { ...(r.payload_json ?? {}) };
        if (typeof basePayload.requestId === 'string' && reqStatusById.has(basePayload.requestId)) {
          basePayload.friendRequestStatus = reqStatusById.get(basePayload.requestId);
        }
        if (
          (r.notification_type === 'friend_request' || r.notification_type === 'friend_request_received') &&
          r.actor_user_id !== null
        ) {
          basePayload.mutualFriendsCount = mutualCountByActorId.get(String(r.actor_user_id)) ?? 0;
        }
        if (isNumericId(basePayload.postId)) {
          const postCtx = postContextById.get(basePayload.postId);
          if (postCtx?.thumbnailMediaId) {
            basePayload.thumbnailMediaId = postCtx.thumbnailMediaId;
          }
          const isPostComment =
            r.notification_type === 'comment' ||
            r.notification_type === 'comment_reply' ||
            r.notification_type === 'post_commented' ||
            r.notification_type === 'comment_replied';
          const commentSn =
            isPostComment && isNumericId(basePayload.commentId)
              ? postCommentTextById.get(basePayload.commentId) ?? null
              : null;
          const resolvedSnippet = commentSn ?? postCtx?.snippet ?? null;
          if (resolvedSnippet) {
            basePayload.contentSnippet = resolvedSnippet;
          }
        }
        if (isNumericId(basePayload.reelId)) {
          const reelCtx = reelContextById.get(basePayload.reelId);
          if (reelCtx?.thumbnailMediaId) {
            basePayload.thumbnailMediaId = reelCtx.thumbnailMediaId;
          }
          const reelCommentSn =
            r.notification_type === 'reel_commented' && isNumericId(basePayload.commentId)
              ? reelCommentTextById.get(basePayload.commentId) ?? null
              : null;
          const resolvedSnippet = reelCommentSn ?? reelCtx?.snippet ?? null;
          if (resolvedSnippet) {
            basePayload.contentSnippet = resolvedSnippet;
          }
        }
        return {
          id: String(r.id),
          notificationType: r.notification_type,
          isMandatory: Boolean(r.is_mandatory),
          actor:
            r.actor_user_id !== null && r.actor_username
              ? {
                  id: String(r.actor_user_id),
                  username: r.actor_username,
                  fullName: r.actor_full_name ?? r.actor_username,
                  avatarMediaId: r.actor_avatar_media_id !== null ? String(r.actor_avatar_media_id) : null,
                }
              : null,
          payload: basePayload,
          readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
          createdAt: new Date(r.created_at).toISOString(),
        };
      },
    );

    return { ...page, unreadCount: Number(unreadRes.rows[0].cnt) };
  }

  async markRead(auth: AuthContext, notificationId: string) {
    this.authz.assertAccountCanPerform(auth, 'read');
    const visibilitySql = this.visibleNotificationPredicate('', '$2::bigint');
    const res = await this.db.query(
      `UPDATE notifications SET read_at = COALESCE(read_at, NOW())
       WHERE id = $1 AND user_id = $2::bigint AND channel = 'in_app'
         AND ${visibilitySql}
       RETURNING id`,
      [notificationId, auth.userId],
    );
    if (res.rows.length === 0) throw Errors.notFound('Notification not found.', 'الإشعار غير موجود.');
    await this.eventBus.publishAfterCommit(
      undefined,
      { rooms: [DomainEventBus.userRoom(auth.userId)] },
      {
        type: REALTIME_EVENT_TYPES.NOTIFICATION_READ,
        entityId: notificationId,
        actorId: auth.userId,
        payload: { notificationId },
      },
    );
    return { read: true, id: notificationId };
  }

  async markUnread(auth: AuthContext, notificationId: string) {
    this.authz.assertAccountCanPerform(auth, 'read');
    const visibilitySql = this.visibleNotificationPredicate('', '$2::bigint');
    const res = await this.db.query(
      `UPDATE notifications SET read_at = NULL
       WHERE id = $1 AND user_id = $2::bigint AND channel = 'in_app'
         AND ${visibilitySql}
       RETURNING id`,
      [notificationId, auth.userId],
    );
    if (res.rows.length === 0) throw Errors.notFound('Notification not found.', 'الإشعار غير موجود.');
    return { read: false, id: notificationId };
  }

  async deleteNotification(auth: AuthContext, notificationId: string) {
    this.authz.assertAccountCanPerform(auth, 'safety');
    const existing = await this.db.query<{ id: string | number; is_mandatory: boolean; read_at: string | Date | null }>(
      `SELECT id, is_mandatory, read_at FROM notifications
       WHERE id = $1 AND user_id = $2::bigint AND channel = 'in_app'`,
      [notificationId, auth.userId],
    );
    if (existing.rows.length === 0) {
      throw Errors.notFound('Notification not found.', 'الإشعار غير موجود.');
    }
    if (existing.rows[0].is_mandatory && !existing.rows[0].read_at) {
      throw Errors.conflict(
        'MANDATORY_UNREAD_PROTECTED',
        'Please read this mandatory security notification before removing it.',
        'يرجى قراءة التنبيه الأمني الإلزامي قبل إزالته.',
      );
    }
    await this.db.query(
      `DELETE FROM notifications WHERE id = $1 AND user_id = $2::bigint AND channel = 'in_app'`,
      [notificationId, auth.userId],
    );
    return { deleted: true, id: notificationId };
  }

  async markAllRead(auth: AuthContext) {
    this.authz.assertAccountCanPerform(auth, 'read');
    const visibilitySql = this.visibleNotificationPredicate('', '$1::bigint');
    const res = await this.db.query(
      `UPDATE notifications SET read_at = NOW()
       WHERE user_id = $1::bigint AND channel = 'in_app' AND read_at IS NULL
         AND ${visibilitySql}
       RETURNING id`,
      [auth.userId],
    );
    if (res.rows.length > 0) {
      await this.eventBus.publishAfterCommit(
        undefined,
        { rooms: [DomainEventBus.userRoom(auth.userId)] },
        {
          type: REALTIME_EVENT_TYPES.NOTIFICATION_READ_ALL,
          entityId: auth.userId,
          actorId: auth.userId,
          payload: { markedCount: res.rows.length },
        },
      );
    }
    return { markedCount: res.rows.length };
  }

  async getPreferencesByUserId(userId: string, exec: DbExecutor = this.db): Promise<NotificationPreferences> {
    const res = await exec.query<{
      push_enabled: boolean;
      email_enabled: boolean;
      friend_requests_push: boolean;
      messages_push?: boolean;
      comments_push: boolean;
      reactions_push: boolean;
      groups_push: boolean;
    }>(`SELECT * FROM notification_preferences WHERE user_id = $1`, [userId]);

    if (res.rows.length === 0) return { ...DEFAULT_NOTIFICATION_PREFS };
    const r = res.rows[0];
    return {
      pushEnabled: Boolean(r.push_enabled),
      emailEnabled: Boolean(r.email_enabled),
      friendRequestsPush: Boolean(r.friend_requests_push),
      messagesPush: r.messages_push === undefined ? true : Boolean(r.messages_push),
      commentsPush: Boolean(r.comments_push),
      reactionsPush: Boolean(r.reactions_push),
      groupsPush: Boolean(r.groups_push),
    };
  }

  async updatePreferences(auth: AuthContext, patch: Partial<NotificationPreferences>): Promise<NotificationPreferences> {
    this.authz.assertAccountCanPerform(auth, 'safety');
    const cur = await this.getPreferencesByUserId(auth.userId);
    const next: NotificationPreferences = {
      ...cur,
      ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
    };

    await this.db.query(
      `INSERT INTO notification_preferences (
         user_id, push_enabled, email_enabled, friend_requests_push, messages_push,
         comments_push, reactions_push, groups_push, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         push_enabled = EXCLUDED.push_enabled,
         email_enabled = EXCLUDED.email_enabled,
         friend_requests_push = EXCLUDED.friend_requests_push,
         messages_push = EXCLUDED.messages_push,
         comments_push = EXCLUDED.comments_push,
         reactions_push = EXCLUDED.reactions_push,
         groups_push = EXCLUDED.groups_push,
         updated_at = NOW()`,
      [
        auth.userId,
        next.pushEnabled,
        next.emailEnabled,
        next.friendRequestsPush,
        next.messagesPush,
        next.commentsPush,
        next.reactionsPush,
        next.groupsPush,
      ],
    );
    return next;
  }

  async registerDeviceToken(
    auth: AuthContext,
    token: string,
    platform: PushPlatformKind,
    options?: {
      provider?: PushProviderKind;
      deviceLabel?: string;
      webPushKeys?: { p256dh: string; auth: string };
    },
  ) {
    this.authz.assertAccountCanPerform(auth, 'read');
    const provider: PushProviderKind =
      options?.provider ?? (platform === 'ios' ? 'apns' : 'firebase');
    if (provider === 'web_push' && (!options?.webPushKeys?.p256dh || !options?.webPushKeys?.auth)) {
      throw Errors.validation([
        { path: 'webPushKeys', message: 'Web Push VAPID registration requires p256dh and auth keys.' },
      ]);
    }
    const res = await this.db.query<{ id: string | number }>(
      `INSERT INTO device_tokens (
         user_id, session_id, provider, device_platform, token,
         device_label, web_push_p256dh, web_push_auth, is_active, last_seen_at, updated_at
       )
       VALUES ($1::bigint, $2::bigint, $3, $4, $5, $6, $7, $8, TRUE, NOW(), NOW())
       ON CONFLICT (token) DO UPDATE SET
         user_id = EXCLUDED.user_id,
         session_id = EXCLUDED.session_id,
         provider = EXCLUDED.provider,
         device_platform = EXCLUDED.device_platform,
         device_label = COALESCE(EXCLUDED.device_label, device_tokens.device_label),
         web_push_p256dh = EXCLUDED.web_push_p256dh,
         web_push_auth = EXCLUDED.web_push_auth,
         is_active = TRUE,
         last_seen_at = NOW(),
         updated_at = NOW()
       RETURNING id`,
      [
        auth.userId,
        auth.sessionId,
        provider,
        platform,
        token,
        options?.deviceLabel ?? null,
        options?.webPushKeys?.p256dh ?? null,
        options?.webPushKeys?.auth ?? null,
      ],
    );
    return {
      deviceId: String(res.rows[0].id),
      registered: true,
      provider,
      platform,
      sessionId: auth.sessionId,
    };
  }

  async unregisterDeviceToken(auth: AuthContext, token: string) {
    this.authz.assertAccountCanPerform(auth, 'read');
    await this.db.query(
      `UPDATE device_tokens SET is_active = FALSE, updated_at = NOW() WHERE user_id = $1 AND token = $2`,
      [auth.userId, token],
    );
    return { unregistered: true };
  }

  async unregisterDeviceById(auth: AuthContext, deviceId: string) {
    this.authz.assertAccountCanPerform(auth, 'read');
    const res = await this.db.query(
      `UPDATE device_tokens SET is_active = FALSE, updated_at = NOW()
       WHERE id = $1::bigint AND user_id = $2::bigint`,
      [deviceId, auth.userId],
    );
    if (res.rowCount === 0) {
      throw Errors.notFound('Device registration not found.', 'تسجيل الجهاز غير موجود.');
    }
    return { unregistered: true, deviceId };
  }
}
