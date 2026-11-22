import { Inject, Injectable } from '@nestjs/common';
import { REALTIME_EVENT_TYPES } from '@yamna/shared';
import { DatabaseService } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { AuthContext } from '../../kernel/request-context';
import { AuthorizationService } from '../authorization/authorization.service';
import { RebacService, VISIBLE_STATUSES_SQL } from '../authorization/rebac.service';
import { ContentService, PostDto } from '../content/content.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NOTIFICATION_TYPES } from '../notifications/notification-types';
import { DomainEventBus } from '../realtime/domain-event-bus.service';

export interface StoryItemDto {
  id: string;
  author: { id: string; username: string; fullName: string; avatarMediaId: string | null };
  caption: string | null;
  bgGradient: string;
  mediaAssetId: string | null;
  mediaType: 'image' | 'video' | null;
  viewsCount: number;
  viewerHasSeen: boolean;
  canDelete: boolean;
  expiresAt: string;
  createdAt: string;
}

export interface EventItemDto {
  id: string;
  creator: { id: string; username: string; fullName: string; avatarMediaId: string | null };
  title: string;
  description: string | null;
  locationText: string;
  startsAt: string;
  category: 'event' | 'occasion' | 'community';
  coverMediaId: string | null;
  attendeesCount: number;
  viewerRsvp: 'going' | 'interested' | null;
  createdAt: string;
}

export interface ConversationSummaryDto {
  peer: { id: string; username: string; fullName: string; avatarMediaId: string | null };
  lastMessage: string;
  lastMessageAt: string;
  lastMessageBySelf: boolean;
  unreadCount: number;
}

export interface DirectMessageDto {
  id: string;
  senderUserId: string;
  recipientUserId: string;
  bodyText: string;
  readAt: string | null;
  createdAt: string;
}

@Injectable()
export class SocialHubService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
    @Inject(RebacService) private readonly rebac: RebacService,
    @Inject(ContentService) private readonly content: ContentService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(DomainEventBus) private readonly eventBus: DomainEventBus,
  ) { }

  // ===========================================================================
  // 1. 24-HOUR STORIES
  // ===========================================================================

  async createStory(
    auth: AuthContext,
    input: { caption?: string; mediaAssetId?: string; bgGradient: string },
  ): Promise<StoryItemDto> {
    this.authz.assertAccountCanPerform(auth, 'write');

    if (input.mediaAssetId) {
      const own = await this.db.query(
        `SELECT 1 FROM media_assets WHERE id = $1 AND owner_user_id = $2`,
        [input.mediaAssetId, auth.userId],
      );
      if (own.rows.length === 0) {
        throw Errors.forbidden(
          'MEDIA_OWNERSHIP_REQUIRED',
          'Media asset does not belong to you.',
          'ملف الوسائط غير موجود أو لا يعود لحسابك.',
        );
      }
    }

    const ins = await this.db.query<{ id: string | number }>(
      `INSERT INTO stories (author_user_id, media_asset_id, caption, bg_gradient)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [auth.userId, input.mediaAssetId ?? null, input.caption ?? null, input.bgGradient],
    );
    const createdId = String(ins.rows[0].id);
    const list = await this.listActiveStories(auth);
    return list.find((s) => s.id === createdId) ?? list[0];
  }

  async listActiveStories(auth: AuthContext): Promise<StoryItemDto[]> {
    this.authz.assertAccountCanPerform(auth, 'read');

    const res = await this.db.query<{
      id: string | number;
      author_user_id: string | number;
      username: string;
      full_name: string;
      avatar_media_id: string | number | null;
      caption: string | null;
      bg_gradient: string;
      media_asset_id: string | number | null;
      media_type: 'image' | 'video' | null;
      views_count: number;
      viewer_seen: boolean;
      expires_at: string | Date;
      created_at: string | Date;
    }>(
      `SELECT s.id, s.author_user_id, u.username, u.full_name, u.avatar_media_id,
              s.caption, s.bg_gradient, s.media_asset_id, m.media_type,
              s.views_count, s.expires_at, s.created_at,
              EXISTS (SELECT 1 FROM story_views sv WHERE sv.story_id = s.id AND sv.viewer_user_id = $1::bigint) AS viewer_seen
       FROM stories s
       JOIN users u ON u.id = s.author_user_id
       LEFT JOIN media_assets m ON m.id = s.media_asset_id
       WHERE s.expires_at > NOW()
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('s.author_user_id', '$1::bigint')}
       ORDER BY (s.author_user_id = $1::bigint) DESC, s.id DESC
       LIMIT 30`,
      [auth.userId],
    );

    return res.rows.map((r) => ({
      id: String(r.id),
      author: {
        id: String(r.author_user_id),
        username: r.username,
        fullName: r.full_name,
        avatarMediaId: r.avatar_media_id !== null ? String(r.avatar_media_id) : null,
      },
      caption: r.caption,
      bgGradient: r.bg_gradient,
      mediaAssetId: r.media_asset_id !== null ? String(r.media_asset_id) : null,
      mediaType: r.media_type,
      viewsCount: r.views_count,
      viewerHasSeen: Boolean(r.viewer_seen),
      canDelete: String(r.author_user_id) === auth.userId,
      expiresAt: new Date(r.expires_at).toISOString(),
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async markStoryViewed(auth: AuthContext, storyId: string) {
    this.authz.assertAccountCanPerform(auth, 'read');

    return this.db.transaction(async (tx) => {
      const sRes = await tx.query<{ author_user_id: string | number }>(
        `SELECT author_user_id FROM stories WHERE id = $1 AND expires_at > NOW()`,
        [storyId],
      );
      if (sRes.rows.length === 0) throw Errors.notFound('Story not found.', 'القصة غير موجودة أو انتهت مدتها.');
      if (await this.rebac.isBlockedEitherWay(auth.userId, String(sRes.rows[0].author_user_id), tx)) {
        throw Errors.notFound('Story not found.', 'القصة غير موجودة.');
      }

      const ins = await tx.query(
        `INSERT INTO story_views (story_id, viewer_user_id) VALUES ($1, $2)
         ON CONFLICT (story_id, viewer_user_id) DO NOTHING
         RETURNING story_id`,
        [storyId, auth.userId],
      );
      if (ins.rows.length > 0) {
        await tx.query(`UPDATE stories SET views_count = views_count + 1 WHERE id = $1`, [storyId]);
      }
      return { viewed: true, storyId };
    });
  }

  async deleteStory(auth: AuthContext, storyId: string) {
    this.authz.assertAccountCanPerform(auth, 'safety');
    const del = await this.db.query(
      `DELETE FROM stories WHERE id = $1 AND author_user_id = $2 RETURNING id`,
      [storyId, auth.userId],
    );
    if (del.rows.length === 0) throw Errors.notFound('Story not found.', 'القصة غير موجودة.');
    return { deleted: true, storyId };
  }

  // ===========================================================================
  // 2. SAVED POSTS (BOOKMARKS)
  // ===========================================================================

  async savePost(auth: AuthContext, postId: string) {
    this.authz.assertAccountCanPerform(auth, 'write');
    // Verify ReBAC visibility before saving!
    await this.content.getPostById(auth, postId);
    await this.db.query(
      `INSERT INTO saved_posts (user_id, post_id) VALUES ($1, $2) ON CONFLICT (user_id, post_id) DO NOTHING`,
      [auth.userId, postId],
    );
    return { saved: true, postId };
  }

  async unsavePost(auth: AuthContext, postId: string) {
    this.authz.assertAccountCanPerform(auth, 'safety');
    await this.db.query(`DELETE FROM saved_posts WHERE user_id = $1 AND post_id = $2`, [auth.userId, postId]);
    return { saved: false, postId };
  }

  async listSavedPosts(auth: AuthContext): Promise<PostDto[]> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const res = await this.db.query<{ post_id: string | number }>(
      `SELECT sp.post_id
       FROM saved_posts sp
       JOIN posts p ON p.id = sp.post_id
       JOIN users au ON au.id = p.author_user_id
       WHERE sp.user_id = $1::bigint
         AND ${this.rebac.postVisibilitySql('p', 'au', '$1::bigint')}
       ORDER BY sp.created_at DESC
       LIMIT 40`,
      [auth.userId],
    );
    const ids = res.rows.map((r) => String(r.post_id));
    return this.content.hydratePosts(auth.userId, ids);
  }

  // ===========================================================================
  // 3. EVENTS & OCCASIONS
  // ===========================================================================

  async createEvent(
    auth: AuthContext,
    input: {
      title: string;
      description?: string;
      locationText: string;
      startsAt: string;
      category: 'event' | 'occasion' | 'community';
      coverMediaId?: string;
    },
  ): Promise<EventItemDto> {
    this.authz.assertAccountCanPerform(auth, 'write');

    const startsDate = new Date(input.startsAt);
    if (Number.isNaN(startsDate.getTime())) {
      throw Errors.validation([{ path: 'startsAt', message: 'Invalid event date/time.' }]);
    }

    const eventId = await this.db.transaction(async (tx) => {
      const ins = await tx.query<{ id: string | number }>(
        `INSERT INTO events (creator_user_id, title, description, location_text, starts_at, category, cover_media_id, attendees_count)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 1)
         RETURNING id`,
        [
          auth.userId,
          input.title,
          input.description ?? null,
          input.locationText,
          startsDate.toISOString(),
          input.category,
          input.coverMediaId ?? null,
        ],
      );
      const eid = String(ins.rows[0].id);
      await tx.query(
        `INSERT INTO event_rsvps (event_id, user_id, rsvp_status) VALUES ($1, $2, 'going')`,
        [eid, auth.userId],
      );
      return eid;
    });

    const all = await this.listEvents(auth);
    return all.find((e) => e.id === eventId) ?? all[0];
  }

  async listEvents(auth: AuthContext, category?: string): Promise<EventItemDto[]> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const params: unknown[] = [auth.userId];
    let catClause = '';
    if (category && ['event', 'occasion', 'community'].includes(category)) {
      params.push(category);
      catClause = `AND e.category = $2`;
    }

    const res = await this.db.query<{
      id: string | number;
      creator_user_id: string | number;
      username: string;
      full_name: string;
      avatar_media_id: string | number | null;
      title: string;
      description: string | null;
      location_text: string;
      starts_at: string | Date;
      category: 'event' | 'occasion' | 'community';
      cover_media_id: string | number | null;
      attendees_count: number;
      viewer_rsvp: 'going' | 'interested' | null;
      created_at: string | Date;
    }>(
      `SELECT e.id, e.creator_user_id, u.username, u.full_name, u.avatar_media_id,
              e.title, e.description, e.location_text, e.starts_at,
              e.category, e.cover_media_id, e.attendees_count, e.created_at,
              r.rsvp_status AS viewer_rsvp
       FROM events e
       JOIN users u ON u.id = e.creator_user_id
       LEFT JOIN event_rsvps r ON r.event_id = e.id AND r.user_id = $1::bigint
       WHERE e.status = 'active' ${catClause}
         AND ${this.rebac.blockFilterSql('e.creator_user_id', '$1::bigint')}
       ORDER BY e.starts_at ASC, e.id DESC
       LIMIT 40`,
      params,
    );

    return res.rows.map((r) => ({
      id: String(r.id),
      creator: {
        id: String(r.creator_user_id),
        username: r.username,
        fullName: r.full_name,
        avatarMediaId: r.avatar_media_id !== null ? String(r.avatar_media_id) : null,
      },
      title: r.title,
      description: r.description,
      locationText: r.location_text,
      startsAt: new Date(r.starts_at).toISOString(),
      category: r.category,
      coverMediaId: r.cover_media_id !== null ? String(r.cover_media_id) : null,
      attendeesCount: r.attendees_count,
      viewerRsvp: r.viewer_rsvp ?? null,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async rsvpEvent(auth: AuthContext, eventId: string, status: 'going' | 'interested' | 'none') {
    this.authz.assertAccountCanPerform(auth, 'write');

    return this.db.transaction(async (tx) => {
      const exists = await tx.query(`SELECT 1 FROM events WHERE id = $1 AND status = 'active'`, [eventId]);
      if (exists.rows.length === 0) throw Errors.notFound('Event not found.', 'الفعالية غير موجودة.');

      if (status === 'none') {
        await tx.query(`DELETE FROM event_rsvps WHERE event_id = $1 AND user_id = $2`, [eventId, auth.userId]);
      } else {
        await tx.query(
          `INSERT INTO event_rsvps (event_id, user_id, rsvp_status, updated_at)
           VALUES ($1, $2, $3, NOW())
           ON CONFLICT (event_id, user_id) DO UPDATE SET rsvp_status = EXCLUDED.rsvp_status, updated_at = NOW()`,
          [eventId, auth.userId, status],
        );
      }

      const cntRes = await tx.query<{ cnt: string | number }>(
        `SELECT COUNT(*) AS cnt FROM event_rsvps WHERE event_id = $1`,
        [eventId],
      );
      const count = Number(cntRes.rows[0].cnt);
      await tx.query(`UPDATE events SET attendees_count = $2 WHERE id = $1`, [eventId, count]);

      return { eventId, rsvpStatus: status === 'none' ? null : status, attendeesCount: count };
    });
  }

  // ===========================================================================
  // 4. DIRECT MESSAGES (1:1 INBOX WITH BILATERAL BLOCK GUARD)
  // ===========================================================================

  async sendMessage(auth: AuthContext, recipientUserId: string, bodyText: string): Promise<DirectMessageDto> {
    this.authz.assertAccountCanPerform(auth, 'write');
    if (recipientUserId === auth.userId) {
      throw Errors.conflict('SELF_MESSAGE_FORBIDDEN', 'You cannot message yourself.', 'لا يمكنك مراسلة نفسك.');
    }

    const found = await this.rebac.findUserById(recipientUserId);
    const { target, relationship } = await this.rebac.resolveVisibleTarget(auth.userId, found);
    const privacy = await this.rebac.getPrivacySettings(target.id);
    if (privacy.whoCanMessage === 'friends_only') {
      if (!relationship.isFriend) {
        throw Errors.forbidden(
          'MESSAGING_FRIENDS_ONLY',
          'This user only accepts messages from friends.',
          'هذا المستخدم يستقبل الرسائل من الأصدقاء فقط.',
        );
      }
    }

    const ins = await this.db.query<{
      id: string | number;
      sender_user_id: string | number;
      recipient_user_id: string | number;
      body_text: string;
      read_at: string | Date | null;
      created_at: string | Date;
    }>(
      `INSERT INTO direct_messages (sender_user_id, recipient_user_id, body_text)
       VALUES ($1, $2, $3)
       RETURNING id, sender_user_id, recipient_user_id, body_text, read_at, created_at`,
      [auth.userId, target.id, bodyText],
    );

    await this.notifications.emit({
      recipientUserId: target.id,
      actorUserId: auth.userId,
      notificationType: NOTIFICATION_TYPES.DIRECT_MESSAGE_RECEIVED,
      category: 'friend_requests',
      payload: { preview: bodyText.slice(0, 80) },
    });

    const r = ins.rows[0];
    const messageDto: DirectMessageDto = {
      id: String(r.id),
      senderUserId: String(r.sender_user_id),
      recipientUserId: String(r.recipient_user_id),
      bodyText: r.body_text,
      readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
    };

    // Deliver strictly to sender + recipient personal rooms (NEVER shared rooms)
    await this.eventBus.publishAfterCommit(
      undefined,
      { rooms: [DomainEventBus.userRoom(auth.userId), DomainEventBus.userRoom(target.id)] },
      {
        type: REALTIME_EVENT_TYPES.DM_CREATED,
        entityId: messageDto.id,
        actorId: auth.userId,
        payload: messageDto,
      },
    );

    return messageDto;
  }

  async listConversations(auth: AuthContext): Promise<{ conversations: ConversationSummaryDto[]; totalUnread: number }> {
    this.authz.assertAccountCanPerform(auth, 'read');

    const res = await this.db.query<{
      peer_id: string | number;
      username: string;
      full_name: string;
      avatar_media_id: string | number | null;
      body_text: string;
      sender_user_id: string | number;
      created_at: string | Date;
      unread_cnt: string | number;
    }>(
      `WITH ranked AS (
         SELECT
           CASE WHEN dm.sender_user_id = $1::bigint THEN dm.recipient_user_id ELSE dm.sender_user_id END AS peer_id,
           dm.body_text,
           dm.sender_user_id,
           dm.created_at,
           ROW_NUMBER() OVER (
             PARTITION BY CASE WHEN dm.sender_user_id = $1::bigint THEN dm.recipient_user_id ELSE dm.sender_user_id END
             ORDER BY dm.id DESC
           ) AS rn
         FROM direct_messages dm
         WHERE dm.sender_user_id = $1::bigint OR dm.recipient_user_id = $1::bigint
       )
       SELECT r.peer_id, u.username, u.full_name, u.avatar_media_id, r.body_text, r.sender_user_id, r.created_at,
              (SELECT COUNT(*) FROM direct_messages udm
               WHERE udm.sender_user_id = r.peer_id AND udm.recipient_user_id = $1::bigint AND udm.read_at IS NULL) AS unread_cnt
       FROM ranked r
       JOIN users u ON u.id = r.peer_id
       WHERE r.rn = 1
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('r.peer_id', '$1::bigint')}
       ORDER BY r.created_at DESC
       LIMIT 30`,
      [auth.userId],
    );

    let totalUnread = 0;
    const conversations: ConversationSummaryDto[] = res.rows.map((r) => {
      const unread = Number(r.unread_cnt);
      totalUnread += unread;
      return {
        peer: {
          id: String(r.peer_id),
          username: r.username,
          fullName: r.full_name,
          avatarMediaId: r.avatar_media_id !== null ? String(r.avatar_media_id) : null,
        },
        lastMessage: r.body_text,
        lastMessageAt: new Date(r.created_at).toISOString(),
        lastMessageBySelf: String(r.sender_user_id) === auth.userId,
        unreadCount: unread,
      };
    });

    return { conversations, totalUnread };
  }

  async getThread(
    auth: AuthContext,
    peerUserId: string,
    sinceId: string | null = null,
  ): Promise<DirectMessageDto[]> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const found = await this.rebac.findUserById(peerUserId);
    await this.rebac.resolveVisibleTarget(auth.userId, found);

    // Mark incoming messages from peer as read automatically
    const markedRes = await this.db.query<{ id: string | number; read_at: string | Date }>(
      `UPDATE direct_messages SET read_at = NOW()
       WHERE sender_user_id = $1 AND recipient_user_id = $2 AND read_at IS NULL
       RETURNING id, read_at`,
      [peerUserId, auth.userId],
    );

    if (markedRes.rows.length > 0) {
      const readAtIso = new Date(markedRes.rows[0].read_at).toISOString();
      await this.eventBus.publishAfterCommit(
        undefined,
        { rooms: [DomainEventBus.userRoom(auth.userId), DomainEventBus.userRoom(peerUserId)] },
        {
          type: REALTIME_EVENT_TYPES.DM_READ,
          entityId: `${peerUserId}:${auth.userId}`,
          actorId: auth.userId,
          payload: {
            peerUserId,
            readerUserId: auth.userId,
            readAt: readAtIso,
            markedCount: markedRes.rows.length,
          },
        },
      );
    }

    const res = await this.db.query<{
      id: string | number;
      sender_user_id: string | number;
      recipient_user_id: string | number;
      body_text: string;
      read_at: string | Date | null;
      created_at: string | Date;
    }>(
      `SELECT id, sender_user_id, recipient_user_id, body_text, read_at, created_at
       FROM direct_messages
       WHERE ((sender_user_id = $1 AND recipient_user_id = $2)
          OR (sender_user_id = $2 AND recipient_user_id = $1))
         AND ($3::bigint IS NULL OR id > $3::bigint)
       ORDER BY id ASC
       LIMIT 100`,
      [auth.userId, peerUserId, sinceId],
    );

    return res.rows.map((r) => ({
      id: String(r.id),
      senderUserId: String(r.sender_user_id),
      recipientUserId: String(r.recipient_user_id),
      bodyText: r.body_text,
      readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }
}
