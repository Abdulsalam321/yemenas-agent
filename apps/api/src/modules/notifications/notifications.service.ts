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

export interface NotificationPreferences {
  pushEnabled: boolean;
  emailEnabled: boolean;
  friendRequestsPush: boolean;
  commentsPush: boolean;
  reactionsPush: boolean;
  groupsPush: boolean;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPreferences = {
  pushEnabled: true,
  emailEnabled: true,
  friendRequestsPush: true,
  commentsPush: true,
  reactionsPush: true,
  groupsPush: true,
};

export interface NotificationItem {
  id: string;
  notificationType: NotificationType | (string & {});
  isMandatory: boolean;
  actor: { id: string; username: string; fullName: string } | null;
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
  // Captured push dispatches for deterministic verification in dev/test (FCM adapter boundary)
  public readonly dispatchedPushLog: { userId: string; token: string; type: string; payload: Record<string, unknown> }[] =
    [];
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

    const devices = await this.db.query<{ token: string }>(
      `SELECT token FROM device_tokens WHERE user_id = $1 AND is_active = TRUE`,
      [event.recipientUserId],
    );
    for (const dev of devices.rows) {
      this.dispatchedPushLog.push({
        userId: event.recipientUserId,
        token: dev.token,
        type: event.notificationType,
        payload: event.payload,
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
  ): Promise<Page<NotificationItem> & { unreadCount: number }> {
    this.authz.assertAccountCanPerform(auth, 'read');
    if (cursor && sinceId) {
      throw Errors.validation([
        { path: 'sinceId', message: 'Cannot combine cursor (backward) and sinceId (forward) pagination.' },
      ]);
    }
    const limit = Math.min(Math.max(limitRaw ?? 20, 1), 50);
    const visibilitySql = this.visibleNotificationPredicate('n', '$1::bigint');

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
        payload_json: Record<string, unknown>;
        read_at: string | Date | null;
        created_at: string | Date;
      }>(
        `SELECT n.id, n.notification_type, n.is_mandatory, n.actor_user_id,
                u.username AS actor_username, u.full_name AS actor_full_name,
                n.payload_json, n.read_at, n.created_at
         FROM notifications n
         LEFT JOIN users u ON u.id = n.actor_user_id
         WHERE n.user_id = $1::bigint
           AND n.channel = 'in_app'
           AND ${visibilitySql}
           ${anchorClause}
         LIMIT $3`,
        [auth.userId, sinceId ?? cursor, limit + 1],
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

    const page = buildPage(
      rowsRes.rows,
      limit,
      (r) => String(r.id),
      (r): NotificationItem => ({
        id: String(r.id),
        notificationType: r.notification_type,
        isMandatory: Boolean(r.is_mandatory),
        actor:
          r.actor_user_id !== null && r.actor_username
            ? { id: String(r.actor_user_id), username: r.actor_username, fullName: r.actor_full_name ?? r.actor_username }
            : null,
        payload: r.payload_json ?? {},
        readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
        createdAt: new Date(r.created_at).toISOString(),
      }),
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
         user_id, push_enabled, email_enabled, friend_requests_push,
         comments_push, reactions_push, groups_push, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         push_enabled = EXCLUDED.push_enabled,
         email_enabled = EXCLUDED.email_enabled,
         friend_requests_push = EXCLUDED.friend_requests_push,
         comments_push = EXCLUDED.comments_push,
         reactions_push = EXCLUDED.reactions_push,
         groups_push = EXCLUDED.groups_push,
         updated_at = NOW()`,
      [
        auth.userId,
        next.pushEnabled,
        next.emailEnabled,
        next.friendRequestsPush,
        next.commentsPush,
        next.reactionsPush,
        next.groupsPush,
      ],
    );
    return next;
  }

  async registerDeviceToken(auth: AuthContext, token: string, platform: 'android' | 'web') {
    this.authz.assertAccountCanPerform(auth, 'read');
    await this.db.query(
      `INSERT INTO device_tokens (user_id, provider, device_platform, token, is_active, updated_at)
       VALUES ($1, 'firebase', $2, $3, TRUE, NOW())
       ON CONFLICT (token) DO UPDATE SET
         user_id = EXCLUDED.user_id,
         device_platform = EXCLUDED.device_platform,
         is_active = TRUE,
         updated_at = NOW()`,
      [auth.userId, platform, token],
    );
    return { registered: true, platform };
  }

  async unregisterDeviceToken(auth: AuthContext, token: string) {
    this.authz.assertAccountCanPerform(auth, 'read');
    await this.db.query(
      `UPDATE device_tokens SET is_active = FALSE, updated_at = NOW() WHERE user_id = $1 AND token = $2`,
      [auth.userId, token],
    );
    return { unregistered: true };
  }
}
