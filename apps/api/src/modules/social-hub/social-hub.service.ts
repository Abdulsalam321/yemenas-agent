import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { AuthContext } from '../../kernel/request-context';
import { AuthorizationService } from '../authorization/authorization.service';
import { RebacService, VISIBLE_STATUSES_SQL } from '../authorization/rebac.service';
import { ContentService, PostDto } from '../content/content.service';
import { MessagesService } from '../messaging/messages.service';

export type StoryAudience = 'public' | 'friends' | 'close_friends';
export type StoryFontStyle = 'clean' | 'bold' | 'serif' | 'mono';
export type StoryReactionType = 'like' | 'love' | 'haha' | 'wow' | 'sad' | 'fire';

export interface StoryItemDto {
  id: string;
  author: { id: string; username: string; fullName: string; avatarMediaId: string | null };
  caption: string | null;
  bgGradient: string;
  fontStyle: StoryFontStyle;
  stickerText: string | null;
  audience: StoryAudience;
  allowReplies: boolean;
  mediaAssetId: string | null;
  mediaType: 'image' | 'video' | null;
  viewsCount: number;
  reactionsCount: number;
  viewerReaction: StoryReactionType | null;
  viewerHasSeen: boolean;
  canDelete: boolean;
  isExpired: boolean;
  expiresAt: string;
  createdAt: string;
}

export interface StoryViewerItemDto {
  user: { id: string; username: string; fullName: string; avatarMediaId: string | null };
  viewedAt: string;
  reactionType: StoryReactionType | null;
}

export interface StoryViewersResponseDto {
  storyId: string;
  viewsCount: number;
  reactionsCount: number;
  viewers: StoryViewerItemDto[];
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

@Injectable()
export class SocialHubService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
    @Inject(RebacService) private readonly rebac: RebacService,
    @Inject(ContentService) private readonly content: ContentService,
    @Inject(MessagesService) private readonly messages: MessagesService,
  ) { }

  // ===========================================================================
  // 1. FACEBOOK-GRADE 24-HOUR STORIES (Audience, Reactions, Viewers, Replies, Archive)
  // ===========================================================================

  private storyVisibilitySql(storyAlias: string, viewerParam: string): string {
    return `(
      ${storyAlias}.author_user_id = ${viewerParam}
      OR ${storyAlias}.audience = 'public'
      OR (
        ${storyAlias}.audience IN ('friends', 'close_friends')
        AND EXISTS (
          SELECT 1 FROM friendships sf
          WHERE sf.user_one_id = LEAST(${viewerParam}, ${storyAlias}.author_user_id)
            AND sf.user_two_id = GREATEST(${viewerParam}, ${storyAlias}.author_user_id)
        )
      )
    )`;
  }

  private mapStoryRow(
    r: {
      id: string | number;
      author_user_id: string | number;
      username: string;
      full_name: string;
      avatar_media_id: string | number | null;
      caption: string | null;
      bg_gradient: string;
      font_style: StoryFontStyle;
      sticker_text: string | null;
      audience: StoryAudience;
      allow_replies: boolean;
      media_asset_id: string | number | null;
      media_type: 'image' | 'video' | null;
      views_count: number;
      reactions_count: number;
      viewer_reaction: StoryReactionType | null;
      viewer_seen: boolean;
      expires_at: string | Date;
      created_at: string | Date;
    },
    viewerUserId: string,
  ): StoryItemDto {
    const expiresDate = new Date(r.expires_at);
    return {
      id: String(r.id),
      author: {
        id: String(r.author_user_id),
        username: r.username,
        fullName: r.full_name,
        avatarMediaId: r.avatar_media_id !== null ? String(r.avatar_media_id) : null,
      },
      caption: r.caption,
      bgGradient: r.bg_gradient,
      fontStyle: r.font_style ?? 'clean',
      stickerText: r.sticker_text ?? null,
      audience: r.audience ?? 'public',
      allowReplies: r.allow_replies !== false,
      mediaAssetId: r.media_asset_id !== null ? String(r.media_asset_id) : null,
      mediaType: r.media_type,
      viewsCount: Number(r.views_count ?? 0),
      reactionsCount: Number(r.reactions_count ?? 0),
      viewerReaction: r.viewer_reaction ?? null,
      viewerHasSeen: Boolean(r.viewer_seen),
      canDelete: String(r.author_user_id) === viewerUserId,
      isExpired: expiresDate.getTime() <= Date.now(),
      expiresAt: expiresDate.toISOString(),
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async createStory(
    auth: AuthContext,
    input: {
      caption?: string;
      mediaAssetId?: string;
      bgGradient: string;
      audience?: StoryAudience;
      fontStyle?: StoryFontStyle;
      stickerText?: string | null;
      allowReplies?: boolean;
    },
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
      `INSERT INTO stories (
         author_user_id, media_asset_id, caption, bg_gradient,
         audience, font_style, sticker_text, allow_replies
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        auth.userId,
        input.mediaAssetId ?? null,
        input.caption ?? null,
        input.bgGradient,
        input.audience ?? 'public',
        input.fontStyle ?? 'clean',
        input.stickerText?.trim() || null,
        input.allowReplies ?? true,
      ],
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
      font_style: StoryFontStyle;
      sticker_text: string | null;
      audience: StoryAudience;
      allow_replies: boolean;
      media_asset_id: string | number | null;
      media_type: 'image' | 'video' | null;
      views_count: number;
      reactions_count: number;
      viewer_reaction: StoryReactionType | null;
      viewer_seen: boolean;
      expires_at: string | Date;
      created_at: string | Date;
    }>(
      `SELECT s.id, s.author_user_id, u.username, u.full_name, u.avatar_media_id,
              s.caption, s.bg_gradient, s.font_style, s.sticker_text, s.audience, s.allow_replies,
              s.media_asset_id, m.media_type,
              s.views_count, s.reactions_count, s.expires_at, s.created_at,
              sr.reaction_type AS viewer_reaction,
              EXISTS (SELECT 1 FROM story_views sv WHERE sv.story_id = s.id AND sv.viewer_user_id = $1::bigint) AS viewer_seen
       FROM stories s
       JOIN users u ON u.id = s.author_user_id
       LEFT JOIN media_assets m ON m.id = s.media_asset_id
       LEFT JOIN story_reactions sr ON sr.story_id = s.id AND sr.user_id = $1::bigint
       WHERE s.expires_at > NOW()
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('s.author_user_id', '$1::bigint')}
         AND ${this.storyVisibilitySql('s', '$1::bigint')}
       ORDER BY (s.author_user_id = $1::bigint) DESC, s.id DESC
       LIMIT 60`,
      [auth.userId],
    );

    return res.rows.map((r) => this.mapStoryRow(r, auth.userId));
  }

  async listArchivedStories(auth: AuthContext): Promise<StoryItemDto[]> {
    this.authz.assertAccountCanPerform(auth, 'read');

    const res = await this.db.query<{
      id: string | number;
      author_user_id: string | number;
      username: string;
      full_name: string;
      avatar_media_id: string | number | null;
      caption: string | null;
      bg_gradient: string;
      font_style: StoryFontStyle;
      sticker_text: string | null;
      audience: StoryAudience;
      allow_replies: boolean;
      media_asset_id: string | number | null;
      media_type: 'image' | 'video' | null;
      views_count: number;
      reactions_count: number;
      viewer_reaction: StoryReactionType | null;
      viewer_seen: boolean;
      expires_at: string | Date;
      created_at: string | Date;
    }>(
      `SELECT s.id, s.author_user_id, u.username, u.full_name, u.avatar_media_id,
              s.caption, s.bg_gradient, s.font_style, s.sticker_text, s.audience, s.allow_replies,
              s.media_asset_id, m.media_type,
              s.views_count, s.reactions_count, s.expires_at, s.created_at,
              sr.reaction_type AS viewer_reaction,
              TRUE AS viewer_seen
       FROM stories s
       JOIN users u ON u.id = s.author_user_id
       LEFT JOIN media_assets m ON m.id = s.media_asset_id
       LEFT JOIN story_reactions sr ON sr.story_id = s.id AND sr.user_id = $1::bigint
       WHERE s.author_user_id = $1::bigint
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT 50`,
      [auth.userId],
    );

    return res.rows.map((r) => this.mapStoryRow(r, auth.userId));
  }

  async markStoryViewed(auth: AuthContext, storyId: string) {
    this.authz.assertAccountCanPerform(auth, 'read');

    return this.db.transaction(async (tx) => {
      const sRes = await tx.query<{ author_user_id: string | number }>(
        `SELECT s.author_user_id
         FROM stories s
         JOIN users u ON u.id = s.author_user_id
         WHERE s.id = $1 AND s.expires_at > NOW()
           AND u.account_status IN ${VISIBLE_STATUSES_SQL}
           AND ${this.storyVisibilitySql('s', '$2::bigint')}`,
        [storyId, auth.userId],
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

  async reactToStory(auth: AuthContext, storyId: string, reactionType: StoryReactionType) {
    this.authz.assertAccountCanPerform(auth, 'write');

    return this.db.transaction(async (tx) => {
      const sRes = await tx.query<{ author_user_id: string | number }>(
        `SELECT s.author_user_id
         FROM stories s
         JOIN users u ON u.id = s.author_user_id
         WHERE s.id = $1 AND s.expires_at > NOW()
           AND u.account_status IN ${VISIBLE_STATUSES_SQL}
           AND ${this.storyVisibilitySql('s', '$2::bigint')}`,
        [storyId, auth.userId],
      );
      if (sRes.rows.length === 0) throw Errors.notFound('Story not found.', 'القصة غير موجودة أو انتهت مدتها.');
      if (await this.rebac.isBlockedEitherWay(auth.userId, String(sRes.rows[0].author_user_id), tx)) {
        throw Errors.notFound('Story not found.', 'القصة غير موجودة.');
      }

      // Ensure view is recorded when reacting
      const viewIns = await tx.query(
        `INSERT INTO story_views (story_id, viewer_user_id) VALUES ($1, $2)
         ON CONFLICT (story_id, viewer_user_id) DO NOTHING
         RETURNING story_id`,
        [storyId, auth.userId],
      );
      if (viewIns.rows.length > 0) {
        await tx.query(`UPDATE stories SET views_count = views_count + 1 WHERE id = $1`, [storyId]);
      }

      const existing = await tx.query<{ reaction_type: StoryReactionType }>(
        `SELECT reaction_type FROM story_reactions WHERE story_id = $1 AND user_id = $2`,
        [storyId, auth.userId],
      );

      let nextReaction: StoryReactionType | null = reactionType;
      if (existing.rows.length > 0 && existing.rows[0].reaction_type === reactionType) {
        // Toggle off same reaction
        await tx.query(`DELETE FROM story_reactions WHERE story_id = $1 AND user_id = $2`, [storyId, auth.userId]);
        await tx.query(`UPDATE stories SET reactions_count = GREATEST(0, reactions_count - 1) WHERE id = $1`, [storyId]);
        nextReaction = null;
      } else if (existing.rows.length > 0) {
        // Switch reaction
        await tx.query(
          `UPDATE story_reactions SET reaction_type = $3, created_at = NOW() WHERE story_id = $1 AND user_id = $2`,
          [storyId, auth.userId, reactionType],
        );
      } else {
        // Insert new reaction
        await tx.query(
          `INSERT INTO story_reactions (story_id, user_id, reaction_type) VALUES ($1, $2, $3)`,
          [storyId, auth.userId, reactionType],
        );
        await tx.query(`UPDATE stories SET reactions_count = reactions_count + 1 WHERE id = $1`, [storyId]);
      }

      const countRes = await tx.query<{ reactions_count: number }>(`SELECT reactions_count FROM stories WHERE id = $1`, [
        storyId,
      ]);

      return {
        storyId,
        viewerReaction: nextReaction,
        reactionsCount: Number(countRes.rows[0]?.reactions_count ?? 0),
      };
    });
  }

  async listStoryViewers(auth: AuthContext, storyId: string): Promise<StoryViewersResponseDto> {
    this.authz.assertAccountCanPerform(auth, 'read');

    const own = await this.db.query<{ views_count: number; reactions_count: number }>(
      `SELECT views_count, reactions_count FROM stories WHERE id = $1 AND author_user_id = $2`,
      [storyId, auth.userId],
    );
    if (own.rows.length === 0) {
      throw Errors.forbidden(
        'STORY_OWNER_REQUIRED',
        'Only the story author can inspect viewers.',
        'فقط صاحب القصة يمكنه عرض قائمة المشاهدين.',
      );
    }

    const rows = await this.db.query<{
      user_id: string | number;
      username: string;
      full_name: string;
      avatar_media_id: string | number | null;
      viewed_at: string | Date;
      reaction_type: StoryReactionType | null;
    }>(
      `SELECT sv.viewer_user_id AS user_id, u.username, u.full_name, u.avatar_media_id,
              sv.viewed_at, sr.reaction_type
       FROM story_views sv
       JOIN users u ON u.id = sv.viewer_user_id
       LEFT JOIN story_reactions sr ON sr.story_id = sv.story_id AND sr.user_id = sv.viewer_user_id
       WHERE sv.story_id = $1
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('sv.viewer_user_id', '$2::bigint')}
       ORDER BY (sr.reaction_type IS NOT NULL) DESC, sv.viewed_at DESC
       LIMIT 100`,
      [storyId, auth.userId],
    );

    return {
      storyId,
      viewsCount: Number(own.rows[0].views_count ?? 0),
      reactionsCount: Number(own.rows[0].reactions_count ?? 0),
      viewers: rows.rows.map((r) => ({
        user: {
          id: String(r.user_id),
          username: r.username,
          fullName: r.full_name,
          avatarMediaId: r.avatar_media_id !== null ? String(r.avatar_media_id) : null,
        },
        viewedAt: new Date(r.viewed_at).toISOString(),
        reactionType: r.reaction_type ?? null,
      })),
    };
  }

  async replyToStory(auth: AuthContext, storyId: string, bodyText: string) {
    this.authz.assertAccountCanPerform(auth, 'write');

    const sRes = await this.db.query<{
      author_user_id: string | number;
      caption: string | null;
      allow_replies: boolean;
    }>(
      `SELECT s.author_user_id, s.caption, s.allow_replies
       FROM stories s
       JOIN users u ON u.id = s.author_user_id
       WHERE s.id = $1 AND s.expires_at > NOW()
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.storyVisibilitySql('s', '$2::bigint')}`,
      [storyId, auth.userId],
    );
    if (sRes.rows.length === 0) throw Errors.notFound('Story not found.', 'القصة غير موجودة أو انتهت مدتها.');

    const story = sRes.rows[0];
    const authorId = String(story.author_user_id);
    if (authorId === auth.userId) {
      throw Errors.conflict(
        'CANNOT_REPLY_OWN_STORY',
        'You cannot send a direct reply to your own story.',
        'لا يمكنك إرسال رد مباشر على قصتك الخاصة.',
      );
    }
    if (!story.allow_replies) {
      throw Errors.forbidden(
        'STORY_REPLIES_DISABLED',
        'Replies are disabled for this story.',
        'الردود مغلقة على هذه القصة.',
      );
    }

    const snippet = story.caption
      ? story.caption.trim().slice(0, 60) + (story.caption.trim().length > 60 ? '…' : '')
      : 'قصة مصورة';
    const messageBody = `↩️ ردّ على قصتك «${snippet}»:\n${bodyText.trim()}`;

    const sent = await this.messages.sendMessageByPeer(auth, authorId, messageBody, null);
    return {
      replied: true,
      storyId,
      conversationId: sent.message.conversationId,
      messageId: sent.message.id,
    };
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
}
