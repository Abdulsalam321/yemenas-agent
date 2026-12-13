import { Inject, Injectable } from '@nestjs/common';
import {
  REALTIME_EVENT_TYPES,
  RealtimeCommentCreatedPayload,
  RealtimeCommentDeletedPayload,
  RealtimeCommentUpdatedPayload,
  RealtimeFeedNewAvailablePayload,
  RealtimePostAudienceChangedPayload,
  RealtimePostDeletedPayload,
  RealtimePostSharedPayload,
  RealtimePostUpdatedPayload,
  RealtimeReactionUpdatedPayload,
} from '@yamna/shared';
import { DatabaseService, DbExecutor } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { RateLimitService } from '../../kernel/rate-limit.service';
import { AuthContext } from '../../kernel/request-context';
import { normalizeArabic } from '../../kernel/text';
import { Page } from '../../kernel/validation';
import { AuthorizationService } from '../authorization/authorization.service';
import { PostAudience, RebacService, VISIBLE_STATUSES_SQL } from '../authorization/rebac.service';
import { MediaAssetDto } from '../media/media.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NOTIFICATION_TYPES } from '../notifications/notification-types';
import { DomainEventBus } from '../realtime/domain-event-bus.service';
import { PresenceRegistryService } from '../realtime/presence-registry.service';
import { ChronologicalFeedStrategy, FeedMode, InterestRankedFeedStrategy } from './feed.strategy';
import { classifyPostTopics, INTEREST_TOPICS, VALID_INTEREST_SLUGS } from './interest-taxonomy';

export type ReactionType = 'like' | 'love' | 'haha' | 'wow' | 'sad' | 'angry';

const POSTS_PER_HOUR = 30;
const COMMENTS_PER_HOUR = 60;
const DEFAULT_FEED_LIMIT = 20; // NFR-07

export interface ReactionSummary {
  like: number;
  love: number;
  haha: number;
  wow: number;
  sad: number;
  angry: number;
}

export interface EmbeddedSharedPostDto {
  unavailable: boolean;
  id?: string;
  author?: { id: string; username: string; fullName: string; avatarMediaId?: string | null };
  bodyText?: string | null;
  postType?: string;
  audience?: PostAudience;
  media?: MediaAssetDto[];
  createdAt?: string;
}

export interface PostDto {
  id: string;
  author: {
    id: string;
    username: string;
    fullName: string;
    avatarMediaId: string | null;
    accountVisibility: 'public' | 'private';
  };
  bodyText: string | null;
  postType: 'text' | 'media' | 'share';
  audience: PostAudience;
  status: string;
  isEdited: boolean;
  feelingTag: string | null;
  locationTag: string | null;
  isLiveAnnouncement: boolean;
  isSaved: boolean;
  commentsCount: number;
  reactionsCount: number;
  sharesCount: number;
  reactionBreakdown: ReactionSummary;
  viewerReaction: ReactionType | null;
  media: MediaAssetDto[];
  sharedPost: EmbeddedSharedPostDto | null;
  canEdit: boolean;
  canDelete: boolean;
  canShare: boolean;
  matchedTopics?: string[];
  interestReasonAr?: string | null;
  interestReasonEn?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CommentDto {
  id: string;
  postId: string;
  parentCommentId: string | null;
  author: { id: string; username: string; fullName: string; avatarMediaId: string | null };
  commentText: string;
  isEdited: boolean;
  reactionsCount: number;
  reactionBreakdown: ReactionSummary;
  viewerReaction: ReactionType | null;
  canEdit: boolean;
  canDelete: boolean;
  createdAt: string;
  replies: CommentDto[];
}

interface RawPostRow {
  id: string | number;
  author_user_id: string | number;
  shared_post_id: string | number | null;
  body_text: string | null;
  post_type: 'text' | 'media' | 'share';
  audience: PostAudience;
  status: string;
  is_edited: boolean;
  feeling_tag: string | null;
  location_tag: string | null;
  is_live_announcement: boolean;
  comments_count: number;
  reactions_count: number;
  shares_count: number;
  created_at: string | Date;
  updated_at: string | Date;
  author_username: string;
  author_full_name: string;
  author_avatar_media_id?: string | number | null;
  author_visibility: 'public' | 'private';
}

function emptyReactions(): ReactionSummary {
  return { like: 0, love: 0, haha: 0, wow: 0, sad: 0, angry: 0 };
}

@Injectable()
export class ContentService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
    @Inject(RebacService) private readonly rebac: RebacService,
    @Inject(RateLimitService) private readonly rateLimiter: RateLimitService,
    @Inject(ChronologicalFeedStrategy) private readonly feedStrategy: ChronologicalFeedStrategy,
    @Inject(InterestRankedFeedStrategy) private readonly interestFeedStrategy: InterestRankedFeedStrategy,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(DomainEventBus) private readonly eventBus: DomainEventBus,
    @Inject(PresenceRegistryService) private readonly presence: PresenceRegistryService,
  ) { }

  // ---------------------------------------------------------------------------
  // Posts CRUD + Revisions + In-Platform Sharing
  // ---------------------------------------------------------------------------

  async createPost(
    auth: AuthContext,
    input: {
      bodyText?: string;
      audience?: PostAudience;
      mediaAssetIds: string[];
      sharedPostId?: string;
      feelingTag?: string;
      locationTag?: string;
      isLiveAnnouncement?: boolean;
    },
  ): Promise<PostDto> {
    this.authz.assertAccountCanPerform(auth, 'write');

    await this.rateLimiter.assertAndConsumeHourlyQuota(`post_create:${auth.userId}`, POSTS_PER_HOUR, 'POST_RATE_LIMIT_EXCEEDED', {
      en: `Maximum of ${POSTS_PER_HOUR} posts per hour exceeded.`,
      ar: `تم بلوغ الحد الأقصى للنشر (${POSTS_PER_HOUR} منشورًا في الساعة).`,
    });

    const uniqueMediaIds = Array.from(new Set(input.mediaAssetIds));
    const privacy = await this.rebac.getPrivacySettings(auth.userId);
    const audience: PostAudience = input.audience ?? privacy.defaultPostAudience;

    let resolvedSharedId: string | null = null;
    if (input.sharedPostId) {
      const origRes = await this.db.query<{
        id: string | number;
        author_user_id: string | number;
        shared_post_id: string | number | null;
        audience: PostAudience;
        status: string;
      }>(`SELECT id, author_user_id, shared_post_id, audience, status FROM posts WHERE id = $1`, [input.sharedPostId]);

      if (origRes.rows.length === 0) {
        throw Errors.notFound('Original post not found.', 'المنشور الأصلي غير موجود.');
      }

      // If sharing a share, point to the canonical root post
      const candidate = origRes.rows[0];
      const rootId = candidate.shared_post_id ? String(candidate.shared_post_id) : String(candidate.id);
      const rootRes =
        rootId === String(candidate.id)
          ? origRes
          : await this.db.query<{
            id: string | number;
            author_user_id: string | number;
            shared_post_id: string | number | null;
            audience: PostAudience;
            status: string;
          }>(`SELECT id, author_user_id, shared_post_id, audience, status FROM posts WHERE id = $1`, [rootId]);

      if (rootRes.rows.length === 0) {
        throw Errors.notFound('Original post not found.', 'المنشور الأصلي غير موجود.');
      }
      const rootPost = rootRes.rows[0];
      const rootAuthor = await this.rebac.findUserById(String(rootPost.author_user_id));
      if (!rootAuthor) throw Errors.notFound('Original post not found.', 'المنشور الأصلي غير موجود.');

      const rel = await this.rebac.getRelationship(auth.userId, rootAuthor.id);
      if (!this.rebac.canViewPost(rootAuthor, rootPost.audience, rootPost.status, rel)) {
        throw Errors.notFound('Original post not found.', 'المنشور الأصلي غير موجود.');
      }

      // BR-CNT-09: Private / friends / only_me posts MUST NOT be reshared to prevent privacy leakage
      if (
        rootPost.audience === 'only_me' ||
        rootPost.audience === 'friends' ||
        rootAuthor.accountVisibility === 'private'
      ) {
        throw Errors.forbidden(
          'POST_NOT_SHAREABLE',
          'Private or friends-only posts cannot be shared.',
          'لا يمكن مشاركة المنشورات الخاصة أو المحصورة بالأصدقاء حمايةً للخصوصية.',
        );
      }

      resolvedSharedId = rootId;
    }

    const postType: 'text' | 'media' | 'share' = resolvedSharedId
      ? 'share'
      : uniqueMediaIds.length > 0
        ? 'media'
        : 'text';
    const bodyNormalized = input.bodyText ? normalizeArabic(input.bodyText) : null;

    const createdId = await this.db.transaction(async (tx) => {
      if (uniqueMediaIds.length > 0) {
        const ownedRes = await tx.query<{ id: string | number }>(
          `SELECT id FROM media_assets WHERE id = ANY($1::bigint[]) AND owner_user_id = $2::bigint`,
          [uniqueMediaIds, auth.userId],
        );
        if (ownedRes.rows.length !== uniqueMediaIds.length) {
          throw Errors.forbidden(
            'MEDIA_OWNERSHIP_REQUIRED',
            'One or more media assets do not exist or do not belong to you.',
            'بعض ملفات الوسائط غير موجودة أو لا تعود لحسابك.',
          );
        }
      }

      const ins = await tx.query<{ id: string | number }>(
        `INSERT INTO posts (
           author_user_id, shared_post_id, body_text, body_normalized_ar,
           post_type, audience, status, feeling_tag, location_tag, is_live_announcement
         )
         VALUES ($1, $2, $3, $4, $5, $6, 'published', $7, $8, $9)
         RETURNING id`,
        [
          auth.userId,
          resolvedSharedId,
          input.bodyText ?? null,
          bodyNormalized,
          postType,
          audience,
          input.feelingTag ?? null,
          input.locationTag ?? null,
          Boolean(input.isLiveAnnouncement),
        ],
      );
      const postId = String(ins.rows[0].id);

      for (let i = 0; i < uniqueMediaIds.length; i++) {
        await tx.query(
          `INSERT INTO post_media (post_id, media_asset_id, sort_order) VALUES ($1, $2, $3)`,
          [postId, uniqueMediaIds[i], i],
        );
      }

      if (resolvedSharedId) {
        const shUpd = await tx.query<{ shares_count: number }>(
          `UPDATE posts SET shares_count = shares_count + 1 WHERE id = $1 RETURNING shares_count`,
          [resolvedSharedId],
        );
        const sharesCount = Number(shUpd.rows[0]?.shares_count ?? 1);
        await this.eventBus.publishAfterCommit<'post.shared', RealtimePostSharedPayload>(
          tx,
          { rooms: [DomainEventBus.postRoom(resolvedSharedId)] },
          {
            type: REALTIME_EVENT_TYPES.POST_SHARED,
            entityId: resolvedSharedId,
            actorId: auth.userId,
            payload: {
              postId: resolvedSharedId,
              sharesCount,
              actorId: auth.userId,
            },
          },
        );
        await this.reinforceUserInterestsFromPost(tx, auth.userId, resolvedSharedId, 2.5);
      }

      // Publish feed.new_available ONLY to currently connected, ReBAC-eligible friends/followers after COMMIT
      if (audience !== 'only_me') {
        const connectedCandidates = this.presence
          .getConnectedUserIds()
          .filter((uid) => uid !== auth.userId);
        if (connectedCandidates.length > 0) {
          const author = await this.rebac.findUserById(auth.userId, tx);
          // Enforce ReBAC audience strictly: 'friends' -> friendships ONLY; 'followers'|'public' -> friends UNION active followers
          const relationUnionSql =
            audience === 'friends'
              ? `SELECT CASE WHEN user_one_id = $1::bigint THEN user_two_id ELSE user_one_id END AS uid
                 FROM friendships WHERE user_one_id = $1::bigint OR user_two_id = $1::bigint`
              : `SELECT CASE WHEN user_one_id = $1::bigint THEN user_two_id ELSE user_one_id END AS uid
                 FROM friendships WHERE user_one_id = $1::bigint OR user_two_id = $1::bigint
                 UNION
                 SELECT follower_user_id AS uid FROM follows WHERE followed_user_id = $1::bigint AND status = 'active'`;

          const recipientRes = await tx.query<{ uid: string | number }>(
            `SELECT DISTINCT u.id AS uid FROM (
               ${relationUnionSql}
             ) sub
             JOIN users u ON u.id = sub.uid
             WHERE u.id = ANY($2::bigint[])
               AND u.account_status IN ${VISIBLE_STATUSES_SQL}
               AND NOT EXISTS (
                 SELECT 1 FROM blocks b
                 WHERE (b.blocker_user_id = $1::bigint AND b.blocked_user_id = u.id)
                    OR (b.blocker_user_id = u.id AND b.blocked_user_id = $1::bigint)
               )`,
            [auth.userId, connectedCandidates],
          );
          const recipientRooms = recipientRes.rows.map((r) => DomainEventBus.userRoom(String(r.uid)));
          if (recipientRooms.length > 0 && author) {
            await this.eventBus.publishAfterCommit<
              'feed.new_available',
              RealtimeFeedNewAvailablePayload
            >(
              tx,
              { rooms: recipientRooms },
              {
                type: REALTIME_EVENT_TYPES.FEED_NEW_AVAILABLE,
                entityId: postId,
                actorId: auth.userId,
                payload: {
                  postId,
                  authorId: auth.userId,
                  authorUsername: author.username,
                  authorFullName: author.fullName,
                  createdAt: new Date().toISOString(),
                },
              },
            );
          }
        }
      }

      return postId;
    });

    const hydrated = await this.hydratePosts(auth.userId, [createdId]);
    return hydrated[0];
  }

  async getPostById(auth: AuthContext, postId: string): Promise<PostDto> {
    this.authz.assertAccountCanPerform(auth, 'read');
    await this.assertCanViewPostById(auth.userId, postId);
    const hydrated = await this.hydratePosts(auth.userId, [postId]);
    if (hydrated.length === 0) throw Errors.notFound('Post not found.', 'المنشور غير موجود.');
    return hydrated[0];
  }

  async editPost(
    auth: AuthContext,
    postId: string,
    patch: { bodyText: string; audience?: PostAudience },
  ): Promise<PostDto> {
    this.authz.assertAccountCanPerform(auth, 'write');

    await this.db.transaction(async (tx) => {
      const res = await tx.query<{
        id: string | number;
        author_user_id: string | number;
        body_text: string | null;
        audience: PostAudience;
        status: string;
      }>(`SELECT id, author_user_id, body_text, audience, status FROM posts WHERE id = $1 FOR UPDATE`, [postId]);

      if (res.rows.length === 0 || res.rows[0].status.startsWith('deleted_')) {
        throw Errors.notFound('Post not found.', 'المنشور غير موجود.');
      }
      const post = res.rows[0];
      if (String(post.author_user_id) !== auth.userId) {
        throw Errors.forbidden('POST_EDIT_FORBIDDEN', 'Only the post author can edit this post.', 'يحق لصاحب المنشور فقط تعديله.');
      }

      // BR-CNT-06: Record edit revision for moderation transparency
      if (post.body_text !== patch.bodyText) {
        await tx.query(`INSERT INTO post_revisions (post_id, previous_body_text) VALUES ($1, $2)`, [
          postId,
          post.body_text,
        ]);
      }

      await tx.query(
        `UPDATE posts
         SET body_text = $2,
             body_normalized_ar = $3,
             audience = $4,
             is_edited = TRUE,
             updated_at = NOW()
         WHERE id = $1`,
        [postId, patch.bodyText, normalizeArabic(patch.bodyText), patch.audience ?? post.audience],
      );

      const nextAudience = patch.audience ?? post.audience;
      if (patch.audience && patch.audience !== post.audience) {
        await this.eventBus.publishAfterCommit<
          'post.audience_changed',
          RealtimePostAudienceChangedPayload
        >(
          tx,
          { rooms: [DomainEventBus.postRoom(postId)] },
          {
            type: REALTIME_EVENT_TYPES.POST_AUDIENCE_CHANGED,
            entityId: postId,
            actorId: auth.userId,
            payload: {
              postId,
              authorId: auth.userId,
              newAudience: nextAudience,
              previousAudience: post.audience,
            },
          },
        );
      }

      await this.eventBus.publishAfterCommit<
        'post.updated',
        RealtimePostUpdatedPayload
      >(
        tx,
        { rooms: [DomainEventBus.postRoom(postId)] },
        {
          type: REALTIME_EVENT_TYPES.POST_UPDATED,
          entityId: postId,
          actorId: auth.userId,
          payload: {
            postId,
            authorId: auth.userId,
            bodyText: patch.bodyText,
            audience: nextAudience,
            isEdited: true,
            updatedAt: new Date().toISOString(),
          },
        },
      );
    });

    const hydrated = await this.hydratePosts(auth.userId, [postId]);
    return hydrated[0];
  }

  async listPostRevisions(auth: AuthContext, postId: string) {
    this.authz.assertAccountCanPerform(auth, 'read');
    const postRes = await this.db.query<{ author_user_id: string | number }>(
      `SELECT author_user_id FROM posts WHERE id = $1`,
      [postId],
    );
    if (postRes.rows.length === 0) throw Errors.notFound('Post not found.', 'المنشور غير موجود.');

    const isAuthor = String(postRes.rows[0].author_user_id) === auth.userId;
    const isMod = this.authz.hasPermission(auth, 'moderation:reports:read');
    if (!isAuthor && !isMod) {
      throw Errors.forbidden(
        'REVISIONS_FORBIDDEN',
        'Only the author or platform moderators can inspect edit history.',
        'يحق لصاحب المنشور أو المشرفين فقط الاطلاع على سجل التعديلات.',
      );
    }

    const revRes = await this.db.query<{ id: string | number; previous_body_text: string | null; edited_at: string | Date }>(
      `SELECT id, previous_body_text, edited_at FROM post_revisions WHERE post_id = $1 ORDER BY id DESC`,
      [postId],
    );
    return revRes.rows.map((r) => ({
      id: String(r.id),
      previousBodyText: r.previous_body_text,
      editedAt: new Date(r.edited_at).toISOString(),
    }));
  }

  async deletePost(auth: AuthContext, postId: string) {
    // Deleting own content is a safety action (allowed even while restricted)
    this.authz.assertAccountCanPerform(auth, 'safety');

    return this.db.transaction(async (tx) => {
      const res = await tx.query<{
        id: string | number;
        author_user_id: string | number;
        group_id: string | number | null;
        shared_post_id: string | number | null;
        status: string;
      }>(`SELECT id, author_user_id, group_id, shared_post_id, status FROM posts WHERE id = $1 FOR UPDATE`, [postId]);

      if (res.rows.length === 0 || res.rows[0].status === 'deleted_by_author' || res.rows[0].status === 'deleted_by_moderation') {
        throw Errors.notFound('Post not found.', 'المنشور غير موجود.');
      }
      const post = res.rows[0];
      let canDelete = String(post.author_user_id) === auth.userId;
      if (!canDelete && post.group_id) {
        const staffRes = await tx.query<{ member_role: string }>(
          `SELECT member_role FROM group_memberships
           WHERE group_id = $1 AND user_id = $2 AND membership_status = 'active'`,
          [String(post.group_id), auth.userId],
        );
        if (staffRes.rows.length > 0 && ['admin', 'moderator'].includes(staffRes.rows[0].member_role)) {
          canDelete = true;
        }
      }
      if (!canDelete) {
        throw Errors.forbidden('POST_DELETE_FORBIDDEN', 'Only the post author can delete this post.', 'يحق لصاحب المنشور فقط حذفه.');
      }

      await tx.query(`UPDATE posts SET status = 'deleted_by_author', updated_at = NOW() WHERE id = $1`, [postId]);
      if (post.shared_post_id) {
        await tx.query(`UPDATE posts SET shares_count = GREATEST(shares_count - 1, 0) WHERE id = $1`, [
          post.shared_post_id,
        ]);
      }

      await this.eventBus.publishAfterCommit<
        'post.deleted',
        RealtimePostDeletedPayload
      >(
        tx,
        { rooms: [DomainEventBus.postRoom(postId)] },
        {
          type: REALTIME_EVENT_TYPES.POST_DELETED,
          entityId: postId,
          actorId: auth.userId,
          payload: {
            postId,
            authorId: auth.userId,
            deletedAt: new Date().toISOString(),
          },
        },
      );

      return { deleted: true, postId };
    });
  }

  // ---------------------------------------------------------------------------
  // Feed & User Interests (Interest-Based Personalized Ranking + Chronological)
  // ---------------------------------------------------------------------------

  async getHomeFeed(
    auth: AuthContext,
    cursor: string | null,
    limitRaw?: number,
    options?: { mode?: FeedMode; topic?: string | null },
  ): Promise<Page<PostDto> & { strategy: FeedMode; activeTopic: string | null }> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const limit = Math.min(Math.max(limitRaw ?? DEFAULT_FEED_LIMIT, 1), 50);
    const mode: FeedMode = options?.mode === 'interest' ? 'interest' : 'chronological';
    const activeTopic =
      options?.topic && VALID_INTEREST_SLUGS.has(options.topic) ? options.topic : null;

    if (mode === 'interest') {
      const ranked = await this.interestFeedStrategy.fetchRankedPage(
        auth.userId,
        cursor,
        limit,
        activeTopic,
      );
      const pageIds = ranked.items.map((r) => r.postId);
      const hydrated = await this.hydratePosts(auth.userId, pageIds);
      const metaById = new Map(ranked.items.map((r) => [r.postId, r]));
      const items = hydrated.map((post) => {
        const m = metaById.get(post.id);
        return m
          ? {
              ...post,
              matchedTopics: m.matchedTopics,
              interestReasonAr: m.interestReasonAr,
              interestReasonEn: m.interestReasonEn,
            }
          : post;
      });
      return {
        items,
        nextCursor: ranked.nextCursor,
        hasMore: ranked.hasMore,
        strategy: 'interest',
        activeTopic,
      };
    }

    const candidateIds = await this.feedStrategy.fetchCandidatePostIds(auth.userId, cursor, limit);
    const hasMore = candidateIds.length > limit;
    const pageIds = hasMore ? candidateIds.slice(0, limit) : candidateIds;
    const items = await this.hydratePosts(auth.userId, pageIds);

    return {
      items,
      nextCursor: hasMore && pageIds.length > 0 ? pageIds[pageIds.length - 1] : null,
      hasMore,
      strategy: 'chronological',
      activeTopic: null,
    };
  }

  async getUserInterests(auth: AuthContext) {
    this.authz.assertAccountCanPerform(auth, 'read');
    const res = await this.db.query<{
      topic_slug: string;
      weight: number;
      is_explicit: boolean;
    }>(
      `SELECT topic_slug, weight, is_explicit
       FROM user_interests
       WHERE user_id = $1::bigint
       ORDER BY is_explicit DESC, weight DESC`,
      [auth.userId],
    );

    const explicitTopics = res.rows.filter((r) => r.is_explicit).map((r) => r.topic_slug);
    const learnedTopics = res.rows
      .filter((r) => Number(r.weight) > 0)
      .map((r) => ({ slug: r.topic_slug, weight: Number(Number(r.weight).toFixed(2)), isExplicit: Boolean(r.is_explicit) }));

    return {
      catalog: INTEREST_TOPICS.map(({ slug, ar, en, emoji }) => ({ slug, ar, en, emoji })),
      explicitTopics,
      learnedTopics,
    };
  }

  async updateUserInterests(auth: AuthContext, topicsRaw: string[]) {
    this.authz.assertAccountCanPerform(auth, 'write');
    const validTopics = Array.from(new Set(topicsRaw.filter((s) => VALID_INTEREST_SLUGS.has(s))));

    await this.db.transaction(async (tx) => {
      // Clear previous explicit flags while preserving learned behavioral weights
      await tx.query(
        `UPDATE user_interests SET is_explicit = FALSE, updated_at = NOW() WHERE user_id = $1::bigint`,
        [auth.userId],
      );

      for (const slug of validTopics) {
        await tx.query(
          `INSERT INTO user_interests (user_id, topic_slug, weight, is_explicit, updated_at)
           VALUES ($1::bigint, $2, 3.0, TRUE, NOW())
           ON CONFLICT (user_id, topic_slug)
           DO UPDATE SET is_explicit = TRUE,
                         weight = GREATEST(user_interests.weight, 3.0),
                         updated_at = NOW()`,
          [auth.userId, slug],
        );
      }
    });

    return this.getUserInterests(auth);
  }

  private async reinforceUserInterestsFromPost(
    tx: DbExecutor,
    userId: string,
    postId: string,
    deltaWeight: number,
  ): Promise<void> {
    try {
      const pRes = await tx.query<{
        body_text: string | null;
        body_normalized_ar: string | null;
        location_tag: string | null;
        feeling_tag: string | null;
        is_live_announcement: boolean;
        has_video: boolean;
      }>(
        `SELECT p.body_text, p.body_normalized_ar, p.location_tag, p.feeling_tag, p.is_live_announcement,
                EXISTS (
                  SELECT 1 FROM post_media pm
                  JOIN media_assets ma ON ma.id = pm.media_asset_id
                  WHERE pm.post_id = p.id AND ma.media_type = 'video'
                ) AS has_video
         FROM posts p
         WHERE p.id = $1::bigint`,
        [postId],
      );
      if (pRes.rows.length === 0) return;
      const row = pRes.rows[0];
      const topics = classifyPostTopics({
        bodyText: row.body_text,
        bodyNormalizedAr: row.body_normalized_ar,
        locationTag: row.location_tag,
        feelingTag: row.feeling_tag,
        hasVideo: Boolean(row.has_video),
        isLiveAnnouncement: Boolean(row.is_live_announcement),
      });
      for (const slug of topics) {
        await tx.query(
          `INSERT INTO user_interests (user_id, topic_slug, weight, is_explicit, updated_at)
           VALUES ($1::bigint, $2, $3, FALSE, NOW())
           ON CONFLICT (user_id, topic_slug)
           DO UPDATE SET weight = LEAST(100.0, user_interests.weight + $3),
                         updated_at = NOW()`,
          [userId, slug, deltaWeight],
        );
      }
    } catch {
      // Never fail primary user interaction if interest reinforcement encounters a non-critical error
    }
  }

  async getUserTimeline(auth: AuthContext, username: string, cursor: string | null, limitRaw?: number): Promise<Page<PostDto>> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const { target } = await this.rebac.resolveVisibleTarget(
      auth.userId,
      await this.rebac.findUserByUsername(username),
    );
    const limit = Math.min(Math.max(limitRaw ?? DEFAULT_FEED_LIMIT, 1), 50);

    const res = await this.db.query<{ id: string | number }>(
      `SELECT p.id
       FROM posts p
       JOIN users au ON au.id = p.author_user_id
       WHERE p.author_user_id = $1::bigint
         AND p.group_id IS NULL
         AND p.page_id IS NULL
         AND ${this.rebac.postVisibilitySql('p', 'au', '$2::bigint')}
         AND ($3::bigint IS NULL OR p.id < $3::bigint)
       ORDER BY p.id DESC
       LIMIT $4`,
      [target.id, auth.userId, cursor, limit + 1],
    );

    const ids = res.rows.map((r) => String(r.id));
    const hasMore = ids.length > limit;
    const pageIds = hasMore ? ids.slice(0, limit) : ids;
    const items = await this.hydratePosts(auth.userId, pageIds);

    return {
      items,
      nextCursor: hasMore && pageIds.length > 0 ? pageIds[pageIds.length - 1] : null,
      hasMore,
    };
  }

  // ---------------------------------------------------------------------------
  // Nested Comments (BR-CNT-07: max 2 levels, block-filtered)
  // ---------------------------------------------------------------------------

  async createComment(
    auth: AuthContext,
    postId: string,
    input: { commentText: string; parentCommentId?: string },
  ): Promise<CommentDto> {
    this.authz.assertAccountCanPerform(auth, 'write');
    const postAuthorId = await this.assertCanViewPostById(auth.userId, postId);

    await this.rateLimiter.assertAndConsumeHourlyQuota(
      `comment_create:${auth.userId}`,
      COMMENTS_PER_HOUR,
      'COMMENT_RATE_LIMIT_EXCEEDED',
      {
        en: `Maximum of ${COMMENTS_PER_HOUR} comments per hour exceeded.`,
        ar: `تم بلوغ الحد الأقصى للتعليقات (${COMMENTS_PER_HOUR} تعليقًا في الساعة).`,
      },
    );

    const inserted = await this.db.transaction(async (tx) => {
      let parentCommentAuthorId: string | null = null;
      if (input.parentCommentId) {
        const parentRes = await tx.query<{
          id: string | number;
          post_id: string | number;
          user_id: string | number;
          parent_comment_id: string | number | null;
          status: string;
        }>(`SELECT id, post_id, user_id, parent_comment_id, status FROM comments WHERE id = $1`, [
          input.parentCommentId,
        ]);

        if (parentRes.rows.length === 0 || parentRes.rows[0].status !== 'active' || String(parentRes.rows[0].post_id) !== postId) {
          throw Errors.notFound('Parent comment not found.', 'التعليق الأصلي غير موجود.');
        }
        const parent = parentRes.rows[0];
        parentCommentAuthorId = String(parent.user_id);
        if (await this.rebac.isBlockedEitherWay(auth.userId, parentCommentAuthorId, tx)) {
          throw Errors.notFound('Parent comment not found.', 'التعليق الأصلي غير موجود.');
        }
        // BR-CNT-07: enforce 2-level nesting ceiling
        if (parent.parent_comment_id !== null) {
          throw Errors.conflict(
            'COMMENT_NESTING_LIMIT',
            'Replies are limited to 2 levels deep. Reply directly to the top-level comment.',
            'الردود متاحة حتى مستويين فقط؛ يمكنك الرد على التعليق الرئيسي مباشرة.',
          );
        }
      }

      const ins = await tx.query<{ id: string | number; created_at: string | Date }>(
        `INSERT INTO comments (post_id, user_id, parent_comment_id, comment_text, status)
         VALUES ($1, $2, $3, $4, 'active')
         RETURNING id, created_at`,
        [postId, auth.userId, input.parentCommentId ?? null, input.commentText],
      );
      await tx.query(`UPDATE posts SET comments_count = comments_count + 1 WHERE id = $1`, [postId]);
      await this.reinforceUserInterestsFromPost(tx, auth.userId, postId, 2.0);

      const newCommentId = String(ins.rows[0].id);
      if (input.parentCommentId && parentCommentAuthorId && parentCommentAuthorId !== auth.userId) {
        await this.notifications.emit(
          {
            recipientUserId: parentCommentAuthorId,
            actorUserId: auth.userId,
            notificationType: NOTIFICATION_TYPES.COMMENT_REPLY,
            category: 'comments',
            payload: { postId, commentId: newCommentId },
          },
          tx,
        );
      }
      if (postAuthorId !== auth.userId && postAuthorId !== parentCommentAuthorId) {
        await this.notifications.emit(
          {
            recipientUserId: postAuthorId,
            actorUserId: auth.userId,
            notificationType: input.parentCommentId ? NOTIFICATION_TYPES.COMMENT_REPLY : NOTIFICATION_TYPES.COMMENT,
            category: 'comments',
            payload: { postId, commentId: newCommentId },
          },
          tx,
        );
      }

      const author = (await this.rebac.findUserById(auth.userId, tx))!;
      await this.eventBus.publishAfterCommit<
        'comment.created',
        RealtimeCommentCreatedPayload
      >(
        tx,
        { rooms: [DomainEventBus.postRoom(postId)] },
        {
          type: REALTIME_EVENT_TYPES.COMMENT_CREATED,
          entityId: newCommentId,
          actorId: auth.userId,
          payload: {
            commentId: newCommentId,
            postId,
            parentCommentId: input.parentCommentId ?? null,
            authorId: auth.userId,
            authorUsername: author.username,
            authorFullName: author.fullName,
            authorAvatarMediaId: author.avatarMediaId,
            commentText: input.commentText,
            createdAt: new Date(ins.rows[0].created_at).toISOString(),
            targetType: 'post',
          },
        },
      );

      return ins.rows[0];
    });

    const author = (await this.rebac.findUserById(auth.userId))!;
    return {
      id: String(inserted.id),
      postId,
      parentCommentId: input.parentCommentId ?? null,
      author: { id: author.id, username: author.username, fullName: author.fullName, avatarMediaId: author.avatarMediaId },
      commentText: input.commentText,
      isEdited: false,
      reactionsCount: 0,
      reactionBreakdown: emptyReactions(),
      viewerReaction: null,
      canEdit: true,
      canDelete: true,
      createdAt: new Date(inserted.created_at).toISOString(),
      replies: [],
    };
  }

  async listComments(
    auth: AuthContext,
    postId: string,
    sinceId: string | null = null,
  ): Promise<CommentDto[]> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const postAuthorId = await this.assertCanViewPostById(auth.userId, postId);

    const res = await this.db.query<{
      id: string | number;
      post_id: string | number;
      user_id: string | number;
      parent_comment_id: string | number | null;
      comment_text: string;
      reactions_count: number;
      created_at: string | Date;
      updated_at: string | Date;
      username: string;
      full_name: string;
      avatar_media_id: string | number | null;
      viewer_reaction: ReactionType | null;
    }>(
      `SELECT c.id, c.post_id, c.user_id, c.parent_comment_id, c.comment_text,
              c.reactions_count, c.created_at, c.updated_at, u.username, u.full_name, u.avatar_media_id,
              (SELECT r.reaction_type FROM reactions r
               WHERE r.target_type = 'comment' AND r.target_id = c.id AND r.user_id = $2::bigint) AS viewer_reaction
       FROM comments c
       JOIN users u ON u.id = c.user_id
       WHERE c.post_id = $1::bigint
         AND c.status = 'active'
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('c.user_id', '$2::bigint')}
         AND (
           c.parent_comment_id IS NULL
           OR EXISTS (
             SELECT 1 FROM comments pc
             JOIN users pu ON pu.id = pc.user_id
             WHERE pc.id = c.parent_comment_id
               AND pc.status = 'active'
               AND pu.account_status IN ${VISIBLE_STATUSES_SQL}
               AND ${this.rebac.blockFilterSql('pc.user_id', '$2::bigint')}
           )
         )
         AND ($3::bigint IS NULL OR c.id > $3::bigint)
       ORDER BY c.id ASC
       LIMIT 200`,
      [postId, auth.userId, sinceId],
    );

    const commentIds = res.rows.map((r) => String(r.id));
    const breakdownByCommentId = new Map<string, ReactionSummary>();
    if (commentIds.length > 0) {
      const bdRes = await this.db.query<{
        target_id: string | number;
        reaction_type: ReactionType;
        cnt: string | number;
      }>(
        `SELECT target_id, reaction_type, COUNT(*)::int AS cnt
         FROM reactions
         WHERE target_type = 'comment' AND target_id = ANY($1::bigint[])
         GROUP BY target_id, reaction_type`,
        [commentIds],
      );
      for (const row of bdRes.rows) {
        const cid = String(row.target_id);
        let bd = breakdownByCommentId.get(cid);
        if (!bd) {
          bd = emptyReactions();
          breakdownByCommentId.set(cid, bd);
        }
        bd[row.reaction_type] = Number(row.cnt);
      }
    }

    const mapById = new Map<string, CommentDto>();
    const roots: CommentDto[] = [];

    for (const r of res.rows) {
      const cid = String(r.id);
      const createdAtMs = new Date(r.created_at).getTime();
      const updatedAtMs = new Date(r.updated_at).getTime();
      const dto: CommentDto = {
        id: cid,
        postId: String(r.post_id),
        parentCommentId: r.parent_comment_id !== null ? String(r.parent_comment_id) : null,
        author: {
          id: String(r.user_id),
          username: r.username,
          fullName: r.full_name,
          avatarMediaId: r.avatar_media_id !== null && r.avatar_media_id !== undefined ? String(r.avatar_media_id) : null,
        },
        commentText: r.comment_text,
        isEdited: updatedAtMs > createdAtMs + 500,
        reactionsCount: r.reactions_count,
        reactionBreakdown: breakdownByCommentId.get(cid) ?? emptyReactions(),
        viewerReaction: r.viewer_reaction ?? null,
        canEdit: String(r.user_id) === auth.userId,
        canDelete: String(r.user_id) === auth.userId || postAuthorId === auth.userId,
        createdAt: new Date(r.created_at).toISOString(),
        replies: [],
      };
      mapById.set(dto.id, dto);
    }

    for (const dto of mapById.values()) {
      if (dto.parentCommentId && mapById.has(dto.parentCommentId)) {
        mapById.get(dto.parentCommentId)!.replies.push(dto);
      } else if (!dto.parentCommentId || sinceId !== null) {
        // In forward sinceId catch-up mode, replies whose parent already existed (<= sinceId)
        // are returned with parentCommentId preserved so the client attaches them without loss.
        roots.push(dto);
      }
    }

    return roots;
  }

  async editComment(
    auth: AuthContext,
    commentId: string,
    input: { commentText: string },
  ): Promise<CommentDto> {
    this.authz.assertAccountCanPerform(auth, 'write');

    const updated = await this.db.transaction(async (tx) => {
      const existingRes = await tx.query<{
        id: string | number;
        post_id: string | number;
        user_id: string | number;
        parent_comment_id: string | number | null;
        status: string;
      }>(
        `SELECT id, post_id, user_id, parent_comment_id, status
         FROM comments
         WHERE id = $1
         FOR UPDATE`,
        [commentId],
      );

      if (existingRes.rows.length === 0 || existingRes.rows[0].status !== 'active') {
        throw Errors.notFound('Comment not found.', 'التعليق غير موجود.');
      }
      const c = existingRes.rows[0];
      if (String(c.user_id) !== auth.userId) {
        throw Errors.forbidden(
          'COMMENT_EDIT_FORBIDDEN',
          'Only the comment author can edit this comment.',
          'يحق لكاتب التعليق فقط تعديل هذا التعليق.',
        );
      }

      const updRes = await tx.query<{
        id: string | number;
        post_id: string | number;
        user_id: string | number;
        parent_comment_id: string | number | null;
        comment_text: string;
        reactions_count: number;
        created_at: string | Date;
        updated_at: string | Date;
      }>(
        `UPDATE comments
         SET comment_text = $2,
             updated_at = GREATEST(NOW(), created_at + INTERVAL '2 seconds')
         WHERE id = $1
         RETURNING id, post_id, user_id, parent_comment_id, comment_text, reactions_count, created_at, updated_at`,
        [commentId, input.commentText],
      );

      const bdRes = await tx.query<{ reaction_type: ReactionType; cnt: string | number }>(
        `SELECT reaction_type, COUNT(*)::int AS cnt
         FROM reactions
         WHERE target_type = 'comment' AND target_id = $1::bigint
         GROUP BY reaction_type`,
        [commentId],
      );
      const breakdown = emptyReactions();
      for (const row of bdRes.rows) {
        breakdown[row.reaction_type] = Number(row.cnt);
      }

      const vrRes = await tx.query<{ reaction_type: ReactionType }>(
        `SELECT reaction_type FROM reactions
         WHERE target_type = 'comment' AND target_id = $1::bigint AND user_id = $2::bigint`,
        [commentId, auth.userId],
      );

      const updatedAtIso = new Date(updRes.rows[0].updated_at).toISOString();
      await this.eventBus.publishAfterCommit<'comment.updated', RealtimeCommentUpdatedPayload>(
        tx,
        { rooms: [DomainEventBus.postRoom(String(updRes.rows[0].post_id))] },
        {
          type: REALTIME_EVENT_TYPES.COMMENT_UPDATED,
          entityId: commentId,
          actorId: auth.userId,
          payload: {
            commentId,
            postId: String(updRes.rows[0].post_id),
            authorId: auth.userId,
            commentText: updRes.rows[0].comment_text,
            isEdited: true,
            updatedAt: updatedAtIso,
            targetType: 'post',
          },
        },
      );

      return {
        row: updRes.rows[0],
        breakdown,
        viewerReaction: vrRes.rows[0]?.reaction_type ?? null,
      };
    });

    const author = (await this.rebac.findUserById(auth.userId))!;
    return {
      id: String(updated.row.id),
      postId: String(updated.row.post_id),
      parentCommentId: updated.row.parent_comment_id !== null ? String(updated.row.parent_comment_id) : null,
      author: {
        id: author.id,
        username: author.username,
        fullName: author.fullName,
        avatarMediaId: author.avatarMediaId,
      },
      commentText: updated.row.comment_text,
      isEdited: true,
      reactionsCount: updated.row.reactions_count,
      reactionBreakdown: updated.breakdown,
      viewerReaction: updated.viewerReaction,
      canEdit: true,
      canDelete: true,
      createdAt: new Date(updated.row.created_at).toISOString(),
      replies: [],
    };
  }

  async deleteComment(auth: AuthContext, commentId: string) {
    this.authz.assertAccountCanPerform(auth, 'safety');

    return this.db.transaction(async (tx) => {
      const res = await tx.query<{
        id: string | number;
        post_id: string | number;
        user_id: string | number;
        status: string;
        post_author_id: string | number;
      }>(
        `SELECT c.id, c.post_id, c.user_id, c.status, p.author_user_id AS post_author_id
         FROM comments c
         JOIN posts p ON p.id = c.post_id
         WHERE c.id = $1
         FOR UPDATE OF c`,
        [commentId],
      );

      if (res.rows.length === 0 || res.rows[0].status === 'deleted') {
        throw Errors.notFound('Comment not found.', 'التعليق غير موجود.');
      }
      const c = res.rows[0];
      const isCommentAuthor = String(c.user_id) === auth.userId;
      const isPostAuthor = String(c.post_author_id) === auth.userId;
      if (!isCommentAuthor && !isPostAuthor) {
        throw Errors.forbidden(
          'COMMENT_DELETE_FORBIDDEN',
          'Only the comment author or post owner can delete this comment.',
          'يحق لكاتب التعليق أو صاحب المنشور فقط حذف هذا التعليق.',
        );
      }

      // Soft-delete comment and any active direct child replies, updating post counter accurately
      const childDel = await tx.query(
        `UPDATE comments SET status = 'deleted', updated_at = NOW()
         WHERE parent_comment_id = $1 AND status = 'active'
         RETURNING id`,
        [commentId],
      );
      await tx.query(`UPDATE comments SET status = 'deleted', updated_at = NOW() WHERE id = $1`, [commentId]);
      const removedTotal = 1 + childDel.rows.length;
      await tx.query(`UPDATE posts SET comments_count = GREATEST(comments_count - $2, 0) WHERE id = $1`, [
        c.post_id,
        removedTotal,
      ]);

      await this.eventBus.publishAfterCommit<
        'comment.deleted',
        RealtimeCommentDeletedPayload
      >(
        tx,
        { rooms: [DomainEventBus.postRoom(String(c.post_id))] },
        {
          type: REALTIME_EVENT_TYPES.COMMENT_DELETED,
          entityId: commentId,
          actorId: auth.userId,
          payload: {
            commentId,
            postId: String(c.post_id),
            authorId: auth.userId,
            removedCount: removedTotal,
            targetType: 'post',
          },
        },
      );

      return { deleted: true, commentId, removedCount: removedTotal };
    });
  }

  // ---------------------------------------------------------------------------
  // Typed Reactions (BR-CNT-08: Toggle / Switch on Posts & Comments)
  // ---------------------------------------------------------------------------

  async toggleReaction(
    auth: AuthContext,
    input: { targetType: 'post' | 'comment'; targetId: string; reactionType: ReactionType },
  ) {
    this.authz.assertAccountCanPerform(auth, 'write');

    let postAuthorId: string | null = null;
    let parentPostIdForComment: string | null = null;
    if (input.targetType === 'post') {
      postAuthorId = await this.assertCanViewPostById(auth.userId, input.targetId);
    } else {
      const cRes = await this.db.query<{ post_id: string | number; user_id: string | number; status: string }>(
        `SELECT post_id, user_id, status FROM comments WHERE id = $1`,
        [input.targetId],
      );
      if (cRes.rows.length === 0 || cRes.rows[0].status !== 'active') {
        throw Errors.notFound('Comment not found.', 'التعليق غير موجود.');
      }
      if (await this.rebac.isBlockedEitherWay(auth.userId, String(cRes.rows[0].user_id))) {
        throw Errors.notFound('Comment not found.', 'التعليق غير موجود.');
      }
      parentPostIdForComment = String(cRes.rows[0].post_id);
      await this.assertCanViewPostById(auth.userId, parentPostIdForComment);
    }

    const table = input.targetType === 'post' ? 'posts' : 'comments';

    return this.db.transaction(async (tx) => {
      const emitReactionEvent = async (
        action: 'added' | 'removed' | 'switched',
        reactionsCount: number,
        reactionType: ReactionType | null,
      ): Promise<ReactionSummary> => {
        const bdRes = await tx.query<{ reaction_type: ReactionType; cnt: string | number }>(
          `SELECT reaction_type, COUNT(*)::int AS cnt
           FROM reactions
           WHERE target_type = $1 AND target_id = $2::bigint
           GROUP BY reaction_type`,
          [input.targetType, input.targetId],
        );
        const breakdown: ReactionSummary = { ...emptyReactions() };
        for (const row of bdRes.rows) {
          breakdown[row.reaction_type] = Number(row.cnt);
        }

        const breakdownRecord: Record<string, number> = { ...breakdown };

        if (input.targetType === 'post') {
          await this.eventBus.publishAfterCommit<
            'reaction.updated',
            RealtimeReactionUpdatedPayload
          >(
            tx,
            { rooms: [DomainEventBus.postRoom(input.targetId)] },
            {
              type: REALTIME_EVENT_TYPES.REACTION_UPDATED,
              entityId: input.targetId,
              actorId: auth.userId,
              payload: {
                targetType: 'post',
                targetId: input.targetId,
                reactionsCount,
                reactionBreakdown: breakdownRecord,
                action,
                actorId: auth.userId,
                reactionType,
              },
            },
          );
        } else if (parentPostIdForComment) {
          await this.eventBus.publishAfterCommit<
            'reaction.updated',
            RealtimeReactionUpdatedPayload
          >(
            tx,
            { rooms: [DomainEventBus.postRoom(parentPostIdForComment)] },
            {
              type: REALTIME_EVENT_TYPES.REACTION_UPDATED,
              entityId: input.targetId,
              actorId: auth.userId,
              payload: {
                targetType: 'comment',
                parentType: 'post',
                targetId: input.targetId,
                postId: parentPostIdForComment,
                reactionsCount,
                reactionBreakdown: breakdownRecord,
                action,
                actorId: auth.userId,
                reactionType,
              },
            },
          );
        }
        return breakdown;
      };

      const existing = await tx.query<{ id: string | number; reaction_type: ReactionType }>(
        `SELECT id, reaction_type FROM reactions
         WHERE user_id = $1 AND target_type = $2 AND target_id = $3
         FOR UPDATE`,
        [auth.userId, input.targetType, input.targetId],
      );

      if (existing.rows.length === 0) {
        await tx.query(
          `INSERT INTO reactions (target_type, target_id, user_id, reaction_type) VALUES ($1, $2, $3, $4)`,
          [input.targetType, input.targetId, auth.userId, input.reactionType],
        );
        const upd = await tx.query<{ reactions_count: number }>(
          `UPDATE ${table} SET reactions_count = reactions_count + 1 WHERE id = $1 RETURNING reactions_count`,
          [input.targetId],
        );

        // Emit post-reaction notification strictly on newly added reactions (never on self, switch, or remove)
        // and deduplicate against an existing unread reaction notice from the same actor on the same post.
        if (input.targetType === 'post' && postAuthorId && postAuthorId !== auth.userId) {
          const dup = await tx.query(
            `SELECT 1 FROM notifications
             WHERE user_id = $1::bigint
               AND actor_user_id = $2::bigint
               AND notification_type = $3
               AND channel = 'in_app'
               AND read_at IS NULL
               AND payload_json->>'postId' = $4
             LIMIT 1`,
            [postAuthorId, auth.userId, NOTIFICATION_TYPES.POST_REACTION, input.targetId],
          );
          if (dup.rows.length === 0) {
            await this.notifications.emit(
              {
                recipientUserId: postAuthorId,
                actorUserId: auth.userId,
                notificationType: NOTIFICATION_TYPES.POST_REACTION,
                category: 'reactions',
                payload: { postId: input.targetId, reactionType: input.reactionType },
              },
              tx,
            );
          }
        }

        if (input.targetType === 'post') {
          await this.reinforceUserInterestsFromPost(tx, auth.userId, input.targetId, 1.5);
        }

        const reactionBreakdown = await emitReactionEvent('added', upd.rows[0].reactions_count, input.reactionType);

        return {
          action: 'added' as const,
          reactionType: input.reactionType,
          reactionsCount: upd.rows[0].reactions_count,
          reactionBreakdown,
        };
      }

      const prev = existing.rows[0];
      if (prev.reaction_type === input.reactionType) {
        await tx.query(`DELETE FROM reactions WHERE id = $1`, [prev.id]);
        const upd = await tx.query<{ reactions_count: number }>(
          `UPDATE ${table} SET reactions_count = GREATEST(reactions_count - 1, 0) WHERE id = $1 RETURNING reactions_count`,
          [input.targetId],
        );

        const reactionBreakdown = await emitReactionEvent('removed', upd.rows[0].reactions_count, null);

        return {
          action: 'removed' as const,
          reactionType: null,
          reactionsCount: upd.rows[0].reactions_count,
          reactionBreakdown,
        };
      }

      await tx.query(`UPDATE reactions SET reaction_type = $2, updated_at = NOW() WHERE id = $1`, [
        prev.id,
        input.reactionType,
      ]);
      const cur = await tx.query<{ reactions_count: number }>(`SELECT reactions_count FROM ${table} WHERE id = $1`, [
        input.targetId,
      ]);

      const reactionBreakdown = await emitReactionEvent('switched', cur.rows[0].reactions_count, input.reactionType);

      return {
        action: 'switched' as const,
        reactionType: input.reactionType,
        reactionsCount: cur.rows[0].reactions_count,
        reactionBreakdown,
      };
    });
  }

  // ---------------------------------------------------------------------------
  // Internal ReBAC Post Guard & Batch Hydration
  // ---------------------------------------------------------------------------

  private async assertCanViewPostById(viewerId: string, postId: string): Promise<string> {
    const res = await this.db.query<{
      author_user_id: string | number;
      group_id: string | number | null;
      audience: PostAudience;
      status: string;
    }>(`SELECT author_user_id, group_id, audience, status FROM posts WHERE id = $1`, [postId]);

    if (res.rows.length === 0) throw Errors.notFound('Post not found.', 'المنشور غير موجود.');
    const row = res.rows[0];
    const author = await this.rebac.findUserById(String(row.author_user_id));
    if (!author) throw Errors.notFound('Post not found.', 'المنشور غير موجود.');

    const rel = await this.rebac.getRelationship(viewerId, author.id);

    // Group posts enforce group-scoped visibility (BR-GRP-01..04) + bilateral blocks
    if (row.group_id !== null && row.group_id !== undefined) {
      if (!rel.isSelf && (!this.rebac.isVisibleStatus(author.accountStatus) || rel.viewerBlockedTarget || rel.targetBlockedViewer)) {
        throw Errors.notFound('Post not found.', 'المنشور غير موجود.');
      }
      const gRes = await this.db.query<{ privacy_type: 'public' | 'private'; status: string }>(
        `SELECT privacy_type, status FROM groups WHERE id = $1`,
        [String(row.group_id)],
      );
      if (gRes.rows.length === 0 || gRes.rows[0].status !== 'active') {
        throw Errors.notFound('Post not found.', 'المنشور غير موجود.');
      }
      const memRes = await this.db.query<{ membership_status: string; member_role: string }>(
        `SELECT membership_status, member_role FROM group_memberships WHERE group_id = $1 AND user_id = $2`,
        [String(row.group_id), viewerId],
      );
      const activeMem = memRes.rows[0]?.membership_status === 'active';
      const isStaff = activeMem && ['admin', 'moderator'].includes(memRes.rows[0].member_role);

      if (row.status === 'pending_group_approval') {
        if (!rel.isSelf && !isStaff) {
          throw Errors.notFound('Post not found.', 'المنشور غير موجود.');
        }
        return author.id;
      }
      if (row.status !== 'published') {
        throw Errors.notFound('Post not found.', 'المنشور غير موجود.');
      }
      if (gRes.rows[0].privacy_type === 'private' && !activeMem) {
        throw Errors.notFound('Post not found.', 'المنشور غير موجود.');
      }
      return author.id;
    }

    if (!this.rebac.canViewPost(author, row.audience, row.status, rel)) {
      throw Errors.notFound('Post not found.', 'المنشور غير موجود.');
    }
    return author.id;
  }

  async hydratePosts(viewerId: string, postIds: string[]): Promise<PostDto[]> {
    if (postIds.length === 0) return [];

    const postsRes = await this.db.query<RawPostRow>(
      `SELECT p.id, p.author_user_id, p.shared_post_id, p.body_text, p.post_type,
              p.audience, p.status, p.is_edited, p.feeling_tag, p.location_tag,
              p.is_live_announcement, p.comments_count, p.reactions_count,
              p.shares_count, p.created_at, p.updated_at,
              u.username AS author_username, u.full_name AS author_full_name,
              u.avatar_media_id AS author_avatar_media_id,
              u.account_visibility AS author_visibility
       FROM posts p
       JOIN users u ON u.id = p.author_user_id
       WHERE p.id = ANY($1::bigint[])`,
      [postIds],
    );

    const postMap = new Map<string, RawPostRow>();
    const sharedIds: string[] = [];
    for (const r of postsRes.rows) {
      const id = String(r.id);
      postMap.set(id, r);
      if (r.shared_post_id !== null) sharedIds.push(String(r.shared_post_id));
    }

    const allMediaPostIds = Array.from(new Set([...postIds, ...sharedIds]));
    const mediaRes = await this.db.query<{
      post_id: string | number;
      id: string | number;
      owner_user_id: string | number;
      media_type: 'image' | 'video';
      mime_type: string;
      file_size_bytes: string | number;
      duration_seconds: number | null;
      exif_stripped: boolean;
      created_at: string | Date;
    }>(
      `SELECT pm.post_id, m.id, m.owner_user_id, m.media_type, m.mime_type,
              m.file_size_bytes, m.duration_seconds, m.exif_stripped, m.created_at
       FROM post_media pm
       JOIN media_assets m ON m.id = pm.media_asset_id
       WHERE pm.post_id = ANY($1::bigint[])
       ORDER BY pm.sort_order ASC`,
      [allMediaPostIds],
    );

    const mediaByPost = new Map<string, MediaAssetDto[]>();
    for (const m of mediaRes.rows) {
      const pid = String(m.post_id);
      if (!mediaByPost.has(pid)) mediaByPost.set(pid, []);
      mediaByPost.get(pid)!.push({
        id: String(m.id),
        ownerUserId: String(m.owner_user_id),
        mediaType: m.media_type,
        mimeType: m.mime_type,
        fileSizeBytes: Number(m.file_size_bytes),
        durationSeconds: m.duration_seconds,
        exifStripped: Boolean(m.exif_stripped),
        url: `/api/v1/media/${m.id}`,
        createdAt: new Date(m.created_at).toISOString(),
      });
    }

    // Reaction breakdowns + viewer's own reaction
    const reactCountsRes = await this.db.query<{
      target_id: string | number;
      reaction_type: ReactionType;
      cnt: string | number;
    }>(
      `SELECT target_id, reaction_type, COUNT(*) AS cnt
       FROM reactions
       WHERE target_type = 'post' AND target_id = ANY($1::bigint[])
       GROUP BY target_id, reaction_type`,
      [postIds],
    );
    const breakdownByPost = new Map<string, ReactionSummary>();
    for (const rc of reactCountsRes.rows) {
      const pid = String(rc.target_id);
      if (!breakdownByPost.has(pid)) breakdownByPost.set(pid, emptyReactions());
      breakdownByPost.get(pid)![rc.reaction_type] = Number(rc.cnt);
    }

    const viewerReactsRes = await this.db.query<{ target_id: string | number; reaction_type: ReactionType }>(
      `SELECT target_id, reaction_type FROM reactions
       WHERE target_type = 'post' AND target_id = ANY($1::bigint[]) AND user_id = $2::bigint`,
      [postIds, viewerId],
    );
    const viewerReactByPost = new Map<string, ReactionType>();
    for (const vr of viewerReactsRes.rows) {
      viewerReactByPost.set(String(vr.target_id), vr.reaction_type);
    }

    const savedRes = await this.db.query<{ post_id: string | number }>(
      `SELECT post_id FROM saved_posts WHERE user_id = $1::bigint AND post_id = ANY($2::bigint[])`,
      [viewerId, postIds],
    );
    const savedSet = new Set<string>(savedRes.rows.map((r) => String(r.post_id)));

    // Hydrate embedded shared posts with strict ReBAC check per viewer (BR-CNT-09!)
    const sharedMap = new Map<string, EmbeddedSharedPostDto>();
    if (sharedIds.length > 0) {
      const uniqueShared = Array.from(new Set(sharedIds));
      const sRes = await this.db.query<RawPostRow>(
        `SELECT p.id, p.author_user_id, p.shared_post_id, p.body_text, p.post_type,
                p.audience, p.status, p.is_edited, p.comments_count, p.reactions_count,
                p.shares_count, p.created_at, p.updated_at,
                u.username AS author_username, u.full_name AS author_full_name,
                u.account_visibility AS author_visibility
         FROM posts p
         JOIN users u ON u.id = p.author_user_id
         WHERE p.id = ANY($1::bigint[])`,
        [uniqueShared],
      );

      for (const sr of sRes.rows) {
        const sid = String(sr.id);
        const author = await this.rebac.findUserById(String(sr.author_user_id));
        const rel = author ? await this.rebac.getRelationship(viewerId, author.id) : null;
        if (author && rel && this.rebac.canViewPost(author, sr.audience, sr.status, rel)) {
          sharedMap.set(sid, {
            unavailable: false,
            id: sid,
            author: { id: author.id, username: author.username, fullName: author.fullName, avatarMediaId: author.avatarMediaId },
            bodyText: sr.body_text,
            postType: sr.post_type,
            audience: sr.audience,
            media: mediaByPost.get(sid) ?? [],
            createdAt: new Date(sr.created_at).toISOString(),
          });
        } else {
          sharedMap.set(sid, { unavailable: true });
        }
      }
    }

    const ordered: PostDto[] = [];
    for (const pid of postIds) {
      const p = postMap.get(pid);
      if (!p) continue;
      const authorId = String(p.author_user_id);
      const isAuthor = authorId === viewerId;
      const canShare =
        p.status === 'published' &&
        p.author_visibility === 'public' &&
        (p.audience === 'public' || p.audience === 'followers');

      const sharedPost: EmbeddedSharedPostDto | null =
        p.shared_post_id !== null
          ? sharedMap.get(String(p.shared_post_id)) ?? { unavailable: true }
          : null;

      ordered.push({
        id: pid,
        author: {
          id: authorId,
          username: p.author_username,
          fullName: p.author_full_name,
          avatarMediaId: p.author_avatar_media_id !== null && p.author_avatar_media_id !== undefined ? String(p.author_avatar_media_id) : null,
          accountVisibility: p.author_visibility,
        },
        bodyText: p.body_text,
        postType: p.post_type,
        audience: p.audience,
        status: p.status,
        isEdited: Boolean(p.is_edited),
        feelingTag: p.feeling_tag ?? null,
        locationTag: p.location_tag ?? null,
        isLiveAnnouncement: Boolean(p.is_live_announcement),
        isSaved: savedSet.has(pid),
        commentsCount: p.comments_count,
        reactionsCount: p.reactions_count,
        sharesCount: p.shares_count,
        reactionBreakdown: breakdownByPost.get(pid) ?? emptyReactions(),
        viewerReaction: viewerReactByPost.get(pid) ?? null,
        media: mediaByPost.get(pid) ?? [],
        sharedPost,
        canEdit: isAuthor,
        canDelete: isAuthor,
        canShare,
        createdAt: new Date(p.created_at).toISOString(),
        updatedAt: new Date(p.updated_at).toISOString(),
      });
    }

    return ordered;
  }
}
