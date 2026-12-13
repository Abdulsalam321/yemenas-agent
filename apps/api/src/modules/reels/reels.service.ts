import { Inject, Injectable } from '@nestjs/common';
import {
  normalizeArabic,
  REALTIME_EVENT_TYPES,
  RealtimeCommentCreatedPayload,
  RealtimeCommentDeletedPayload,
  RealtimeCommentUpdatedPayload,
  RealtimeReactionUpdatedPayload,
} from '@yamna/shared';
import { DatabaseService } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { RateLimitService } from '../../kernel/rate-limit.service';
import { AuthContext, RequestContext } from '../../kernel/request-context';
import { AuditService } from '../audit/audit.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { PostAudience, RebacService, VISIBLE_STATUSES_SQL } from '../authorization/rebac.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NOTIFICATION_TYPES } from '../notifications/notification-types';
import { DomainEventBus } from '../realtime/domain-event-bus.service';
import {
  REEL_DURATION_ERROR_AR,
  REEL_DURATION_MAX_SECONDS,
  REEL_DURATION_MIN_SECONDS,
} from './reels.schemas';

const REELS_PER_HOUR = 20;
const REEL_COMMENTS_PER_HOUR = 60;

export interface ReelAuthorDto {
  id: string;
  username: string;
  fullName: string;
  avatarMediaId: string | null;
  accountVisibility: 'public' | 'private';
  viewerFollowStatus: 'none' | 'pending' | 'active';
  isSelf: boolean;
}

export type ReelReactionType = 'like' | 'love' | 'haha' | 'wow' | 'sad' | 'angry';

export interface ReelDto {
  id: string;
  author: ReelAuthorDto;
  videoMediaId: string;
  videoUrl: string;
  coverMediaId: string | null;
  coverUrl: string | null;
  caption: string | null;
  hashtags: string[];
  audioTitle: string;
  durationSeconds: number;
  aspectRatio: '9:16' | '16:9' | '1:1' | '4:5';
  audience: PostAudience;
  status: 'draft' | 'published' | 'removed' | 'under_review';
  viewsCount: number;
  likesCount: number;
  commentsCount: number;
  sharesCount: number;
  savesCount: number;
  replaysCount: number;
  viewerHasLiked: boolean;
  viewerReaction: ReelReactionType | null;
  viewerHasSaved: boolean;
  canEdit: boolean;
  canDelete: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ReelCommentDto {
  id: string;
  reelId: string;
  parentCommentId: string | null;
  author: {
    id: string;
    username: string;
    fullName: string;
    avatarMediaId: string | null;
  };
  commentText: string;
  isEdited: boolean;
  likesCount: number;
  reactionBreakdown: Record<ReelReactionType, number>;
  viewerHasLiked: boolean;
  viewerReaction: ReelReactionType | null;
  canEdit: boolean;
  canDelete: boolean;
  createdAt: string;
  replies: ReelCommentDto[];
}

function emptyReelReactions(): Record<ReelReactionType, number> {
  return { like: 0, love: 0, haha: 0, wow: 0, sad: 0, angry: 0 };
}

export interface ReelReportDto {
  id: string;
  reelId: string;
  reporter: { id: string; username: string; fullName: string };
  reasonCode: string;
  details: string | null;
  status: string;
  createdAt: string;
}

interface RawReelRow {
  id: string | number;
  author_user_id: string | number;
  video_media_id: string | number;
  cover_media_id: string | number | null;
  caption: string | null;
  hashtags: string[] | null;
  audio_title: string | null;
  duration_seconds: number;
  aspect_ratio: '9:16' | '16:9' | '1:1' | '4:5';
  audience: PostAudience;
  status: 'draft' | 'published' | 'removed' | 'under_review';
  views_count: number;
  likes_count: number;
  comments_count: number;
  shares_count: number;
  saves_count: number;
  replays_count: number;
  created_at: string | Date;
  updated_at: string | Date;
  author_username: string;
  author_full_name: string;
  author_avatar_media_id: string | number | null;
  author_visibility: 'public' | 'private';
  viewer_has_liked: boolean;
  viewer_reaction: ReelReactionType | null;
  viewer_has_saved: boolean;
  viewer_follow_status: 'none' | 'pending' | 'active' | null;
}

@Injectable()
export class ReelsService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
    @Inject(RebacService) private readonly rebac: RebacService,
    @Inject(RateLimitService) private readonly rateLimiter: RateLimitService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(DomainEventBus) private readonly eventBus: DomainEventBus,
  ) {}

  private mapReelRow(r: RawReelRow, viewerId: string, viewerCanModerate: boolean): ReelDto {
    const authorId = String(r.author_user_id);
    const isSelf = authorId === viewerId;
    const videoMediaId = String(r.video_media_id);
    const coverMediaId = r.cover_media_id !== null && r.cover_media_id !== undefined ? String(r.cover_media_id) : null;

    return {
      id: String(r.id),
      author: {
        id: authorId,
        username: r.author_username,
        fullName: r.author_full_name,
        avatarMediaId:
          r.author_avatar_media_id !== null && r.author_avatar_media_id !== undefined
            ? String(r.author_avatar_media_id)
            : null,
        accountVisibility: r.author_visibility,
        viewerFollowStatus: isSelf ? 'none' : r.viewer_follow_status ?? 'none',
        isSelf,
      },
      videoMediaId,
      videoUrl: `/api/v1/media/${videoMediaId}`,
      coverMediaId,
      coverUrl: coverMediaId ? `/api/v1/media/${coverMediaId}` : null,
      caption: r.caption,
      hashtags: Array.isArray(r.hashtags) ? r.hashtags : [],
      audioTitle: r.audio_title || `الصوت الأصلي — ${r.author_full_name}`,
      durationSeconds: Number(r.duration_seconds),
      aspectRatio: r.aspect_ratio,
      audience: r.audience,
      status: r.status,
      viewsCount: Number(r.views_count),
      likesCount: Number(r.likes_count),
      commentsCount: Number(r.comments_count),
      sharesCount: Number(r.shares_count),
      savesCount: Number(r.saves_count),
      replaysCount: Number(r.replays_count),
      viewerHasLiked: Boolean(r.viewer_has_liked),
      viewerReaction: r.viewer_reaction ?? (r.viewer_has_liked ? 'like' : null),
      viewerHasSaved: Boolean(r.viewer_has_saved),
      canEdit: isSelf,
      canDelete: isSelf || viewerCanModerate,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    };
  }

  private canModerate(auth: AuthContext): boolean {
    return auth.permissions.includes('users:manage') || auth.permissions.includes('audit:logs:read');
  }

  private async assertCanViewReel(auth: AuthContext, reelId: string): Promise<RawReelRow> {
    const res = await this.db.query<RawReelRow>(
      `SELECT r.*,
              u.username AS author_username, u.full_name AS author_full_name,
              u.avatar_media_id AS author_avatar_media_id, u.account_visibility AS author_visibility,
              EXISTS (SELECT 1 FROM reel_likes rl WHERE rl.reel_id = r.id AND rl.user_id = $2::bigint) AS viewer_has_liked,
              (SELECT rl2.reaction_type FROM reel_likes rl2 WHERE rl2.reel_id = r.id AND rl2.user_id = $2::bigint) AS viewer_reaction,
              EXISTS (SELECT 1 FROM reel_saves rs WHERE rs.reel_id = r.id AND rs.user_id = $2::bigint) AS viewer_has_saved,
              (SELECT fo.status FROM follows fo
               WHERE fo.follower_user_id = $2::bigint AND fo.followed_user_id = r.author_user_id) AS viewer_follow_status
       FROM reels r
       JOIN users u ON u.id = r.author_user_id
       WHERE r.id = $1::bigint`,
      [reelId, auth.userId],
    );
    if (res.rows.length === 0) {
      throw Errors.notFound('Reel not found.', 'الريلز غير موجود.');
    }
    const row = res.rows[0];
    const authorId = String(row.author_user_id);
    const isSelf = authorId === auth.userId;

    if (row.status === 'removed') {
      throw Errors.notFound('Reel not found.', 'الريلز غير موجود.');
    }
    if (row.status === 'draft' && !isSelf) {
      throw Errors.notFound('Reel not found.', 'الريلز غير موجود.');
    }
    if (row.status === 'under_review' && !isSelf && !this.canModerate(auth)) {
      throw Errors.notFound('Reel not found.', 'الريلز غير موجود.');
    }

    const author = await this.rebac.findUserById(authorId);
    if (!author) throw Errors.notFound('Reel not found.', 'الريلز غير موجود.');
    const rel = await this.rebac.getRelationship(auth.userId, author.id);

    // Reuses central ReBAC visibility matrix identically to Posts!
    if (!isSelf && !this.rebac.canViewPost(author, row.audience, 'published', rel)) {
      throw Errors.notFound('Reel not found.', 'الريلز غير موجود.');
    }

    return row;
  }

  // ===========================================================================
  // 1. CREATE / DRAFT / UPDATE / DELETE REEL
  // ===========================================================================

  async createReel(
    auth: AuthContext,
    input: {
      videoMediaId: string;
      coverMediaId?: string | null;
      caption?: string | null;
      hashtags?: string[];
      audioTitle?: string | null;
      durationSeconds: number;
      aspectRatio?: '9:16' | '16:9' | '1:1' | '4:5';
      audience: PostAudience;
      status: 'published' | 'draft';
      idempotencyKey?: string;
    },
  ): Promise<ReelDto> {
    this.authz.assertAccountCanPerform(auth, 'write');

    // Prevent accidental duplicate publication via idempotency key
    if (input.idempotencyKey) {
      const dup = await this.db.query<{ id: string | number }>(
        `SELECT id FROM reels WHERE author_user_id = $1::bigint AND idempotency_key = $2`,
        [auth.userId, input.idempotencyKey],
      );
      if (dup.rows.length > 0) {
        return this.getReelById(auth, String(dup.rows[0].id));
      }
    }

    // Strict server-side duration validation (1s..180s)
    if (input.durationSeconds > REEL_DURATION_MAX_SECONDS) {
      throw Errors.conflict(
        'REEL_DURATION_EXCEEDED',
        'Reel duration cannot exceed 3 minutes (180 seconds).',
        REEL_DURATION_ERROR_AR,
      );
    }
    if (input.durationSeconds < REEL_DURATION_MIN_SECONDS) {
      throw Errors.conflict(
        'REEL_DURATION_TOO_SHORT',
        'Reel duration must be at least 1 second.',
        'مدة الريلز يجب أن تكون ثانية واحدة على الأقل.',
      );
    }

    // Verify uploaded video ownership, type, and authoritative server-stored duration!
    const mediaRes = await this.db.query<{
      owner_user_id: string | number;
      media_type: string;
      duration_seconds: number | null;
    }>(
      `SELECT owner_user_id, media_type, duration_seconds FROM media_assets WHERE id = $1::bigint`,
      [input.videoMediaId],
    );
    if (mediaRes.rows.length === 0 || String(mediaRes.rows[0].owner_user_id) !== auth.userId) {
      throw Errors.forbidden(
        'MEDIA_OWNERSHIP_REQUIRED',
        'Video asset does not exist or does not belong to you.',
        'ملف الفيديو غير موجود أو لا يعود لحسابك.',
      );
    }
    if (mediaRes.rows[0].media_type !== 'video') {
      throw Errors.validation([{ path: 'videoMediaId', message: 'Reels require a valid video file (MP4 or WebM).' }]);
    }

    const storedDuration = mediaRes.rows[0].duration_seconds;
    if (storedDuration !== null && storedDuration > REEL_DURATION_MAX_SECONDS) {
      throw Errors.conflict(
        'REEL_DURATION_EXCEEDED',
        'Reel duration cannot exceed 3 minutes (180 seconds).',
        REEL_DURATION_ERROR_AR,
      );
    }
    const authoritativeDuration =
      storedDuration !== null ? Math.max(storedDuration, input.durationSeconds) : input.durationSeconds;
    if (authoritativeDuration > REEL_DURATION_MAX_SECONDS) {
      throw Errors.conflict(
        'REEL_DURATION_EXCEEDED',
        'Reel duration cannot exceed 3 minutes (180 seconds).',
        REEL_DURATION_ERROR_AR,
      );
    }

    // Verify optional cover image ownership & type
    if (input.coverMediaId) {
      const cov = await this.db.query<{ owner_user_id: string | number; media_type: string }>(
        `SELECT owner_user_id, media_type FROM media_assets WHERE id = $1::bigint`,
        [input.coverMediaId],
      );
      if (cov.rows.length === 0 || String(cov.rows[0].owner_user_id) !== auth.userId || cov.rows[0].media_type !== 'image') {
        throw Errors.forbidden(
          'INVALID_COVER_MEDIA',
          'Cover image must be an image file owned by your account.',
          'صورة الغلاف يجب أن تكون ملف صورة مملوكًا لحسابك.',
        );
      }
    }

    // Enforce Private Account Ceiling (BR-CNT-03 parity): private users cannot publish 'public' Reels
    const author = (await this.rebac.findUserById(auth.userId))!;
    if (author.accountVisibility === 'private' && input.audience === 'public') {
      throw Errors.forbidden(
        'PRIVATE_ACCOUNT_PUBLIC_AUDIENCE_FORBIDDEN',
        'Private accounts cannot publish public Reels. Choose Followers, Friends, or Only Me.',
        'الحسابات الخاصة لا يمكنها نشر ريلز بجمهور عام. اختر المتابعين أو الأصدقاء أو أنا فقط.',
      );
    }

    await this.rateLimiter.assertAndConsumeHourlyQuota(
      `reel_create:${auth.userId}`,
      REELS_PER_HOUR,
      'REEL_RATE_LIMIT_EXCEEDED',
      {
        en: `Maximum of ${REELS_PER_HOUR} Reels per hour exceeded.`,
        ar: `تم بلوغ الحد الأقصى لنشر الريلز (${REELS_PER_HOUR} ريلز في الساعة).`,
      },
    );

    const ins = await this.db.query<{ id: string | number }>(
      `INSERT INTO reels (
         author_user_id, video_media_id, cover_media_id, caption, hashtags,
         audio_title, duration_seconds, aspect_ratio, audience, status, idempotency_key
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id`,
      [
        auth.userId,
        input.videoMediaId,
        input.coverMediaId ?? null,
        input.caption ?? null,
        input.hashtags ?? [],
        input.audioTitle ?? null,
        authoritativeDuration,
        input.aspectRatio ?? '9:16',
        input.audience,
        input.status,
        input.idempotencyKey ?? null,
      ],
    );

    return this.getReelById(auth, String(ins.rows[0].id));
  }

  async getReelById(auth: AuthContext, reelId: string): Promise<ReelDto> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const row = await this.assertCanViewReel(auth, reelId);
    return this.mapReelRow(row, auth.userId, this.canModerate(auth));
  }

  async updateReel(
    auth: AuthContext,
    reelId: string,
    patch: {
      caption?: string | null;
      hashtags?: string[];
      audioTitle?: string | null;
      coverMediaId?: string | null;
      audience?: PostAudience;
      status?: 'published' | 'draft';
    },
  ): Promise<ReelDto> {
    this.authz.assertAccountCanPerform(auth, 'write');
    const curRes = await this.db.query<{
      author_user_id: string | number;
      caption: string | null;
      hashtags: string[];
      audio_title: string | null;
      cover_media_id: string | number | null;
      audience: PostAudience;
      status: string;
    }>(
      `SELECT author_user_id, caption, hashtags, audio_title, cover_media_id, audience, status
       FROM reels WHERE id = $1::bigint AND status <> 'removed'`,
      [reelId],
    );
    if (curRes.rows.length === 0) throw Errors.notFound('Reel not found.', 'الريلز غير موجود.');
    const cur = curRes.rows[0];
    if (String(cur.author_user_id) !== auth.userId) {
      throw Errors.forbidden('REEL_EDIT_FORBIDDEN', 'Only the creator can edit this Reel.', 'فقط صاحب الريلز يمكنه تعديله.');
    }

    const nextAudience = patch.audience ?? cur.audience;
    const author = (await this.rebac.findUserById(auth.userId))!;
    if (author.accountVisibility === 'private' && nextAudience === 'public') {
      throw Errors.forbidden(
        'PRIVATE_ACCOUNT_PUBLIC_AUDIENCE_FORBIDDEN',
        'Private accounts cannot publish public Reels.',
        'الحسابات الخاصة لا يمكنها نشر ريلز عام.',
      );
    }

    if (patch.coverMediaId !== undefined && patch.coverMediaId !== null) {
      const cov = await this.db.query<{ owner_user_id: string | number; media_type: string }>(
        `SELECT owner_user_id, media_type FROM media_assets WHERE id = $1::bigint`,
        [patch.coverMediaId],
      );
      if (cov.rows.length === 0 || String(cov.rows[0].owner_user_id) !== auth.userId || cov.rows[0].media_type !== 'image') {
        throw Errors.forbidden('INVALID_COVER_MEDIA', 'Invalid cover image.', 'صورة الغلاف غير صالحة.');
      }
    }

    const nextStatus = patch.status ?? cur.status;
    await this.db.transaction(async (tx) => {
      await tx.query(
        `UPDATE reels
         SET caption = $2,
             hashtags = $3,
             audio_title = $4,
             cover_media_id = $5,
             audience = $6,
             status = $7,
             updated_at = NOW()
         WHERE id = $1::bigint`,
        [
          reelId,
          patch.caption !== undefined ? patch.caption : cur.caption,
          patch.hashtags !== undefined ? patch.hashtags : cur.hashtags,
          patch.audioTitle !== undefined ? patch.audioTitle : cur.audio_title,
          patch.coverMediaId !== undefined ? patch.coverMediaId : cur.cover_media_id,
          nextAudience,
          nextStatus,
        ],
      );

      if (nextAudience !== cur.audience || nextStatus !== cur.status) {
        await this.eventBus.evictRoomsAfterCommit(tx, {
          kind: 'reel_audience_changed',
          reelId,
        });
      }
    });

    return this.getReelById(auth, reelId);
  }

  async deleteReel(auth: AuthContext, reelId: string, ctx: RequestContext) {
    this.authz.assertAccountCanPerform(auth, 'safety');
    const curRes = await this.db.query<{ author_user_id: string | number; status: string }>(
      `SELECT author_user_id, status FROM reels WHERE id = $1::bigint AND status <> 'removed'`,
      [reelId],
    );
    if (curRes.rows.length === 0) throw Errors.notFound('Reel not found.', 'الريلز غير موجود.');

    const isOwner = String(curRes.rows[0].author_user_id) === auth.userId;
    const isMod = this.canModerate(auth);
    if (!isOwner && !isMod) {
      throw Errors.forbidden('REEL_DELETE_FORBIDDEN', 'You do not have permission to delete this Reel.', 'لا تملك صلاحية حذف هذا الريلز.');
    }

    await this.db.transaction(async (tx) => {
      await tx.query(`UPDATE reels SET status = 'removed', updated_at = NOW() WHERE id = $1::bigint`, [reelId]);
      await this.eventBus.evictRoomsAfterCommit(tx, {
        kind: 'post_removed',
        postId: reelId,
        reason: isOwner ? 'DELETED' : 'MODERATED',
        targetType: 'reel',
      });
    });

    if (!isOwner && isMod) {
      await this.audit.record({
        actorUserId: auth.userId,
        actorRoleSnapshot: auth.roles[0] ?? 'MODERATOR',
        actionCode: 'REEL_MODERATOR_REMOVED',
        targetType: 'reel',
        targetId: reelId,
        beforeData: { status: curRes.rows[0].status },
        afterData: { status: 'removed' },
        ipAddress: ctx.ipAddress,
        requestId: ctx.requestId,
      });
    }

    return { deleted: true, reelId };
  }

  // ===========================================================================
  // 2. REELS DISCOVERY FEED, DRAFTS, SAVED & CREATOR PROFILE REELS
  // ===========================================================================

  /**
   * ReBAC-filtered Reels discovery feed with transparent signal-aware ordering
   * (freshness + engagement + followed creator boost + completion/replay foundation).
   */
  async getFeed(
    auth: AuthContext,
    opts: {
      limit?: number;
      offset?: number;
      tag?: string;
      audio?: string;
      creatorUsername?: string;
      savedOnly?: boolean;
      followingOnly?: boolean;
      draftsOnly?: boolean;
    } = {},
  ): Promise<{ items: ReelDto[]; hasMore: boolean; nextOffset: number | null }> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const safeLimit = Math.min(Math.max(opts.limit ?? 15, 1), 30);
    const safeOffset = Math.max(opts.offset ?? 0, 0);

    const params: unknown[] = [auth.userId];
    const where: string[] = [];

    if (opts.draftsOnly) {
      where.push(`r.author_user_id = $1::bigint AND r.status = 'draft'`);
    } else {
      where.push(`r.status = 'published'`);
      where.push(`u.account_status IN ${VISIBLE_STATUSES_SQL}`);
      where.push(this.rebac.blockFilterSql('r.author_user_id', '$1::bigint'));
      where.push(
        `(
          r.author_user_id = $1::bigint
          OR (r.audience = 'public' AND u.account_visibility = 'public')
          OR (
            r.audience = 'followers' AND (
              EXISTS (SELECT 1 FROM follows fo WHERE fo.follower_user_id = $1::bigint AND fo.followed_user_id = r.author_user_id AND fo.status = 'active')
              OR EXISTS (SELECT 1 FROM friendships fr WHERE fr.user_one_id = LEAST($1::bigint, r.author_user_id) AND fr.user_two_id = GREATEST($1::bigint, r.author_user_id))
            )
          )
          OR (
            r.audience = 'friends' AND EXISTS (
              SELECT 1 FROM friendships fr
              WHERE fr.user_one_id = LEAST($1::bigint, r.author_user_id)
                AND fr.user_two_id = GREATEST($1::bigint, r.author_user_id)
            )
          )
        )`,
      );
    }

    if (opts.savedOnly) {
      where.push(`EXISTS (SELECT 1 FROM reel_saves rs2 WHERE rs2.reel_id = r.id AND rs2.user_id = $1::bigint)`);
    }

    if (opts.followingOnly && !opts.draftsOnly) {
      where.push(
        `(
          EXISTS (SELECT 1 FROM follows fo3 WHERE fo3.follower_user_id = $1::bigint AND fo3.followed_user_id = r.author_user_id AND fo3.status = 'active')
          OR EXISTS (SELECT 1 FROM friendships fr3 WHERE fr3.user_one_id = LEAST($1::bigint, r.author_user_id) AND fr3.user_two_id = GREATEST($1::bigint, r.author_user_id))
        )`,
      );
    }

    if (opts.tag && opts.tag.trim()) {
      params.push(opts.tag.trim().replace(/^#+/, ''));
      where.push(`$${params.length} = ANY(r.hashtags)`);
    }

    if (opts.audio && opts.audio.trim()) {
      params.push(opts.audio.trim());
      where.push(`COALESCE(r.audio_title, 'الصوت الأصلي — ' || u.full_name) = $${params.length}`);
    }

    if (opts.creatorUsername && opts.creatorUsername.trim()) {
      const target = await this.rebac.findUserByUsername(opts.creatorUsername.trim());
      if (!target) return { items: [], hasMore: false, nextOffset: null };
      if (target.id !== auth.userId && (await this.rebac.isBlockedEitherWay(auth.userId, target.id))) {
        return { items: [], hasMore: false, nextOffset: null };
      }
      params.push(target.id);
      where.push(`r.author_user_id = $${params.length}::bigint`);
    }

    params.push(safeLimit + 1);
    const limitIdx = params.length;
    params.push(safeOffset);
    const offsetIdx = params.length;

    // Transparent discovery ranking foundation using real stored engagement + recency + follow boost
    const orderClause = opts.draftsOnly || opts.creatorUsername
      ? `r.id DESC`
      : `(
          (r.likes_count * 2 + r.comments_count * 3 + r.shares_count * 4 + r.saves_count * 3 + r.replays_count * 2)
          + CASE WHEN EXISTS (SELECT 1 FROM follows fo2 WHERE fo2.follower_user_id = $1::bigint AND fo2.followed_user_id = r.author_user_id AND fo2.status = 'active') THEN 6 ELSE 0 END
          - (EXTRACT(EPOCH FROM (NOW() - r.created_at)) / 3600.0) * 0.15
        ) DESC, r.id DESC`;

    const res = await this.db.query<RawReelRow>(
      `SELECT r.*,
              u.username AS author_username, u.full_name AS author_full_name,
              u.avatar_media_id AS author_avatar_media_id, u.account_visibility AS author_visibility,
              EXISTS (SELECT 1 FROM reel_likes rl WHERE rl.reel_id = r.id AND rl.user_id = $1::bigint) AS viewer_has_liked,
              (SELECT rl2.reaction_type FROM reel_likes rl2 WHERE rl2.reel_id = r.id AND rl2.user_id = $1::bigint) AS viewer_reaction,
              EXISTS (SELECT 1 FROM reel_saves rs WHERE rs.reel_id = r.id AND rs.user_id = $1::bigint) AS viewer_has_saved,
              (SELECT fo.status FROM follows fo
               WHERE fo.follower_user_id = $1::bigint AND fo.followed_user_id = r.author_user_id) AS viewer_follow_status
       FROM reels r
       JOIN users u ON u.id = r.author_user_id
       WHERE ${where.join(' AND ')}
       ORDER BY ${orderClause}
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params,
    );

    const hasMore = res.rows.length > safeLimit;
    const slice = hasMore ? res.rows.slice(0, safeLimit) : res.rows;
    const mod = this.canModerate(auth);

    return {
      items: slice.map((r) => this.mapReelRow(r, auth.userId, mod)),
      hasMore,
      nextOffset: hasMore ? safeOffset + slice.length : null,
    };
  }

  // ===========================================================================
  // 3. INTERACTIONS: LIKE, SAVE, SHARE, VIEWS/TELEMETRY & NESTED COMMENTS
  // ===========================================================================

  async toggleLike(auth: AuthContext, reelId: string, reactionType: ReelReactionType = 'like') {
    this.authz.assertAccountCanPerform(auth, 'write');
    const row = await this.assertCanViewReel(auth, reelId);

    return this.db.transaction(async (tx) => {
      const existing = await tx.query<{ reaction_type: ReelReactionType }>(
        `SELECT reaction_type FROM reel_likes WHERE reel_id = $1::bigint AND user_id = $2::bigint`,
        [reelId, auth.userId],
      );

      let liked: boolean;
      let nextReaction: ReelReactionType | null;
      if (existing.rows.length > 0 && existing.rows[0].reaction_type === reactionType) {
        await tx.query(
          `DELETE FROM reel_likes WHERE reel_id = $1::bigint AND user_id = $2::bigint`,
          [reelId, auth.userId],
        );
        liked = false;
        nextReaction = null;
      } else if (existing.rows.length > 0) {
        await tx.query(
          `UPDATE reel_likes SET reaction_type = $3, created_at = NOW() WHERE reel_id = $1::bigint AND user_id = $2::bigint`,
          [reelId, auth.userId, reactionType],
        );
        liked = true;
        nextReaction = reactionType;
      } else {
        await tx.query(
          `INSERT INTO reel_likes (reel_id, user_id, reaction_type) VALUES ($1::bigint, $2::bigint, $3) ON CONFLICT (reel_id, user_id) DO UPDATE SET reaction_type = EXCLUDED.reaction_type`,
          [reelId, auth.userId, reactionType],
        );
        liked = true;
        nextReaction = reactionType;
      }

      const cnt = await tx.query<{ cnt: string | number }>(
        `SELECT COUNT(*) AS cnt FROM reel_likes WHERE reel_id = $1::bigint`,
        [reelId],
      );
      const likesCount = Number(cnt.rows[0].cnt);
      await tx.query(`UPDATE reels SET likes_count = $2 WHERE id = $1::bigint`, [reelId, likesCount]);

      if (liked && existing.rows.length === 0 && String(row.author_user_id) !== auth.userId) {
        await this.notifications.emit(
          {
            recipientUserId: String(row.author_user_id),
            actorUserId: auth.userId,
            notificationType: NOTIFICATION_TYPES.REEL_LIKED,
            category: 'reactions',
            payload: { reelId, reactionType: nextReaction },
          },
          tx,
        );
      }

      const reactionAction: 'added' | 'switched' | 'removed' = !liked
        ? 'removed'
        : existing.rows.length > 0
          ? 'switched'
          : 'added';

      await this.eventBus.publishAfterCommit<
        'reaction.updated',
        RealtimeReactionUpdatedPayload
      >(
        tx,
        { rooms: [DomainEventBus.reelRoom(reelId)] },
        {
          type: REALTIME_EVENT_TYPES.REACTION_UPDATED,
          entityId: reelId,
          actorId: auth.userId,
          payload: {
            targetType: 'reel',
            targetId: reelId,
            reactionsCount: likesCount,
            action: reactionAction,
            actorId: auth.userId,
            reactionType: nextReaction,
          },
        },
      );

      return { reelId, liked, reactionType: nextReaction, likesCount };
    });
  }

  async toggleSave(auth: AuthContext, reelId: string) {
    this.authz.assertAccountCanPerform(auth, 'write');
    await this.assertCanViewReel(auth, reelId);

    return this.db.transaction(async (tx) => {
      const existing = await tx.query(
        `DELETE FROM reel_saves WHERE reel_id = $1::bigint AND user_id = $2::bigint RETURNING reel_id`,
        [reelId, auth.userId],
      );

      let saved: boolean;
      if (existing.rows.length > 0) {
        saved = false;
      } else {
        await tx.query(
          `INSERT INTO reel_saves (reel_id, user_id) VALUES ($1::bigint, $2::bigint) ON CONFLICT DO NOTHING`,
          [reelId, auth.userId],
        );
        saved = true;
      }

      const cnt = await tx.query<{ cnt: string | number }>(
        `SELECT COUNT(*) AS cnt FROM reel_saves WHERE reel_id = $1::bigint`,
        [reelId],
      );
      const savesCount = Number(cnt.rows[0].cnt);
      await tx.query(`UPDATE reels SET saves_count = $2 WHERE id = $1::bigint`, [reelId, savesCount]);

      return { reelId, saved, savesCount };
    });
  }

  async recordShare(auth: AuthContext, reelId: string, opts: { crossPostToFeed?: boolean; caption?: string }) {
    this.authz.assertAccountCanPerform(auth, 'write');
    const row = await this.assertCanViewReel(auth, reelId);

    const isSelf = String(row.author_user_id) === auth.userId;
    const canCrossPost = isSelf || (row.author_visibility === 'public' && row.audience === 'public');

    return this.db.transaction(async (tx) => {
      const upd = await tx.query<{ shares_count: number }>(
        `UPDATE reels SET shares_count = shares_count + 1 WHERE id = $1::bigint RETURNING shares_count`,
        [reelId],
      );

      // Cross-post the FULL playable Reel video (attached via post_media) to the user's feed
      let sharedPostId: string | null = null;
      if (opts.crossPostToFeed && canCrossPost) {
        const text =
          (opts.caption ? `${opts.caption.trim()}\n\n` : '') +
          `🎬 مشاركة ريلز من @${row.author_username}${row.caption ? `: ${row.caption.slice(0, 200)}` : ''}`;
        const postAudience: PostAudience = isSelf ? row.audience : 'public';
        const pIns = await tx.query<{ id: string | number }>(
          `INSERT INTO posts (author_user_id, body_text, body_normalized_ar, post_type, audience, status)
           VALUES ($1::bigint, $2, $3, 'media', $4, 'published')
           RETURNING id`,
          [auth.userId, text, normalizeArabic(text), postAudience],
        );
        sharedPostId = String(pIns.rows[0].id);

        await tx.query(
          `INSERT INTO post_media (post_id, media_asset_id, sort_order)
           VALUES ($1::bigint, $2::bigint, 0)
           ON CONFLICT DO NOTHING`,
          [sharedPostId, String(row.video_media_id)],
        );
      }

      return {
        reelId,
        sharesCount: Number(upd.rows[0].shares_count),
        sharedPostId,
        videoMediaId: String(row.video_media_id),
      };
    });
  }

  async recordView(
    auth: AuthContext,
    reelId: string,
    signal: { watchSeconds: number; completed: boolean; isReplay: boolean },
  ) {
    this.authz.assertAccountCanPerform(auth, 'read');
    await this.assertCanViewReel(auth, reelId);

    return this.db.transaction(async (tx) => {
      const existing = await tx.query<{ watch_seconds: number; completed: boolean; replay_count: number }>(
        `SELECT watch_seconds, completed, replay_count FROM reel_views WHERE reel_id = $1::bigint AND viewer_user_id = $2::bigint`,
        [reelId, auth.userId],
      );

      let incrementedView = false;
      if (existing.rows.length === 0) {
        await tx.query(
          `INSERT INTO reel_views (reel_id, viewer_user_id, watch_seconds, completed, replay_count, last_watched_at)
           VALUES ($1::bigint, $2::bigint, $3, $4, $5, NOW())`,
          [reelId, auth.userId, signal.watchSeconds, signal.completed, signal.isReplay ? 1 : 0],
        );
        incrementedView = true;
      } else {
        const cur = existing.rows[0];
        await tx.query(
          `UPDATE reel_views
           SET watch_seconds = GREATEST(watch_seconds, $3),
               completed = (completed OR $4),
               replay_count = replay_count + $5,
               last_watched_at = NOW()
           WHERE reel_id = $1::bigint AND viewer_user_id = $2::bigint`,
          [reelId, auth.userId, signal.watchSeconds, signal.completed, signal.isReplay ? 1 : 0],
        );
      }

      const upd = await tx.query<{ views_count: number; replays_count: number }>(
        `UPDATE reels
         SET views_count = views_count + $2,
             replays_count = replays_count + $3
         WHERE id = $1::bigint
         RETURNING views_count, replays_count`,
        [reelId, incrementedView ? 1 : 0, signal.isReplay ? 1 : 0],
      );

      return {
        reelId,
        viewsCount: Number(upd.rows[0].views_count),
        replaysCount: Number(upd.rows[0].replays_count),
      };
    });
  }

  async listComments(auth: AuthContext, reelId: string): Promise<ReelCommentDto[]> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const row = await this.assertCanViewReel(auth, reelId);
    const reelOwnerId = String(row.author_user_id);

    const res = await this.db.query<{
      id: string | number;
      reel_id: string | number;
      user_id: string | number;
      parent_comment_id: string | number | null;
      comment_text: string;
      is_edited: boolean;
      likes_count: number;
      viewer_reaction: ReelReactionType | null;
      created_at: string | Date;
      username: string;
      full_name: string;
      avatar_media_id: string | number | null;
    }>(
      `SELECT c.id, c.reel_id, c.user_id, c.parent_comment_id, c.comment_text, c.is_edited, c.likes_count, c.created_at,
              (SELECT rcl.reaction_type FROM reel_comment_likes rcl WHERE rcl.comment_id = c.id AND rcl.user_id = $2::bigint) AS viewer_reaction,
              u.username, u.full_name, u.avatar_media_id
       FROM reel_comments c
       JOIN users u ON u.id = c.user_id
       WHERE c.reel_id = $1::bigint
         AND c.status = 'active'
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('c.user_id', '$2::bigint')}
       ORDER BY c.id ASC
       LIMIT 200`,
      [reelId, auth.userId],
    );

    const commentIds = res.rows.map((r) => String(r.id));
    const breakdownByCommentId = new Map<string, Record<ReelReactionType, number>>();
    if (commentIds.length > 0) {
      const bdRes = await this.db.query<{
        comment_id: string | number;
        reaction_type: ReelReactionType;
        cnt: string | number;
      }>(
        `SELECT comment_id, reaction_type, COUNT(*)::int AS cnt
         FROM reel_comment_likes
         WHERE comment_id = ANY($1::bigint[])
         GROUP BY comment_id, reaction_type`,
        [commentIds],
      );
      for (const bRow of bdRes.rows) {
        const cid = String(bRow.comment_id);
        let bd = breakdownByCommentId.get(cid);
        if (!bd) {
          bd = emptyReelReactions();
          breakdownByCommentId.set(cid, bd);
        }
        bd[bRow.reaction_type] = Number(bRow.cnt);
      }
    }

    const mapById = new Map<string, ReelCommentDto>();
    const roots: ReelCommentDto[] = [];
    const isMod = this.canModerate(auth);

    for (const r of res.rows) {
      const cid = String(r.id);
      const viewerReaction = r.viewer_reaction ?? null;
      const dto: ReelCommentDto = {
        id: cid,
        reelId: String(r.reel_id),
        parentCommentId: r.parent_comment_id !== null ? String(r.parent_comment_id) : null,
        author: {
          id: String(r.user_id),
          username: r.username,
          fullName: r.full_name,
          avatarMediaId: r.avatar_media_id !== null ? String(r.avatar_media_id) : null,
        },
        commentText: r.comment_text,
        isEdited: Boolean(r.is_edited),
        likesCount: Number(r.likes_count ?? 0),
        reactionBreakdown: breakdownByCommentId.get(cid) ?? emptyReelReactions(),
        viewerHasLiked: Boolean(viewerReaction),
        viewerReaction,
        canEdit: String(r.user_id) === auth.userId,
        canDelete: String(r.user_id) === auth.userId || reelOwnerId === auth.userId || isMod,
        createdAt: new Date(r.created_at).toISOString(),
        replies: [],
      };
      mapById.set(dto.id, dto);
    }

    for (const dto of mapById.values()) {
      if (dto.parentCommentId && mapById.has(dto.parentCommentId)) {
        mapById.get(dto.parentCommentId)!.replies.push(dto);
      } else if (!dto.parentCommentId) {
        roots.push(dto);
      }
    }
    return roots;
  }

  async addComment(
    auth: AuthContext,
    reelId: string,
    input: { commentText: string; parentCommentId?: string },
  ): Promise<ReelCommentDto> {
    this.authz.assertAccountCanPerform(auth, 'write');
    const row = await this.assertCanViewReel(auth, reelId);

    await this.rateLimiter.assertAndConsumeHourlyQuota(
      `reel_comment:${auth.userId}`,
      REEL_COMMENTS_PER_HOUR,
      'COMMENT_RATE_LIMIT_EXCEEDED',
      {
        en: `Maximum of ${REEL_COMMENTS_PER_HOUR} comments per hour exceeded.`,
        ar: `تم بلوغ الحد الأقصى للتعليقات (${REEL_COMMENTS_PER_HOUR} تعليقًا في الساعة).`,
      },
    );

    const ins = await this.db.transaction(async (tx) => {
      let parentAuthorId: string | null = null;
      if (input.parentCommentId) {
        const pRes = await tx.query<{
          reel_id: string | number;
          user_id: string | number;
          parent_comment_id: string | number | null;
          status: string;
        }>(
          `SELECT reel_id, user_id, parent_comment_id, status FROM reel_comments WHERE id = $1::bigint`,
          [input.parentCommentId],
        );
        if (pRes.rows.length === 0 || pRes.rows[0].status !== 'active' || String(pRes.rows[0].reel_id) !== reelId) {
          throw Errors.notFound('Parent comment not found.', 'التعليق الأصلي غير موجود.');
        }
        if (pRes.rows[0].parent_comment_id !== null) {
          throw Errors.conflict(
            'COMMENT_NESTING_LIMIT',
            'Replies are limited to 2 levels deep.',
            'الردود متاحة حتى مستويين فقط.',
          );
        }
        parentAuthorId = String(pRes.rows[0].user_id);
      }

      const created = await tx.query<{ id: string | number; created_at: string | Date }>(
        `INSERT INTO reel_comments (reel_id, user_id, parent_comment_id, comment_text, status)
         VALUES ($1::bigint, $2::bigint, $3, $4, 'active')
         RETURNING id, created_at`,
        [reelId, auth.userId, input.parentCommentId ?? null, input.commentText],
      );
      await tx.query(`UPDATE reels SET comments_count = comments_count + 1 WHERE id = $1::bigint`, [reelId]);

      const newCommentId = String(created.rows[0].id);
      if (parentAuthorId && parentAuthorId !== auth.userId) {
        await this.notifications.emit(
          {
            recipientUserId: parentAuthorId,
            actorUserId: auth.userId,
            notificationType: NOTIFICATION_TYPES.REEL_COMMENTED,
            category: 'comments',
            payload: { reelId, commentId: newCommentId },
          },
          tx,
        );
      }
      if (String(row.author_user_id) !== auth.userId && String(row.author_user_id) !== parentAuthorId) {
        await this.notifications.emit(
          {
            recipientUserId: String(row.author_user_id),
            actorUserId: auth.userId,
            notificationType: NOTIFICATION_TYPES.REEL_COMMENTED,
            category: 'comments',
            payload: { reelId, commentId: newCommentId },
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
        { rooms: [DomainEventBus.reelRoom(reelId)] },
        {
          type: REALTIME_EVENT_TYPES.COMMENT_CREATED,
          entityId: newCommentId,
          actorId: auth.userId,
          payload: {
            commentId: newCommentId,
            postId: reelId,
            parentCommentId: input.parentCommentId ?? null,
            authorId: auth.userId,
            authorUsername: author.username,
            authorFullName: author.fullName,
            authorAvatarMediaId: author.avatarMediaId,
            commentText: input.commentText,
            createdAt: new Date(created.rows[0].created_at).toISOString(),
            targetType: 'reel',
          },
        },
      );

      return created.rows[0];
    });

    const author = (await this.rebac.findUserById(auth.userId))!;
    return {
      id: String(ins.id),
      reelId,
      parentCommentId: input.parentCommentId ?? null,
      author: {
        id: author.id,
        username: author.username,
        fullName: author.fullName,
        avatarMediaId: author.avatarMediaId,
      },
      commentText: input.commentText,
      isEdited: false,
      likesCount: 0,
      reactionBreakdown: emptyReelReactions(),
      viewerHasLiked: false,
      viewerReaction: null,
      canEdit: true,
      canDelete: true,
      createdAt: new Date(ins.created_at).toISOString(),
      replies: [],
    };
  }

  async editComment(
    auth: AuthContext,
    commentId: string,
    input: { commentText: string },
  ): Promise<ReelCommentDto> {
    this.authz.assertAccountCanPerform(auth, 'write');
    const preRes = await this.db.query<{
      id: string | number;
      reel_id: string | number;
      user_id: string | number;
      status: string;
    }>(`SELECT id, reel_id, user_id, status FROM reel_comments WHERE id = $1::bigint`, [commentId]);

    if (preRes.rows.length === 0 || preRes.rows[0].status !== 'active') {
      throw Errors.notFound('Comment not found.', 'التعليق غير موجود.');
    }
    if (String(preRes.rows[0].user_id) !== auth.userId) {
      throw Errors.forbidden(
        'COMMENT_EDIT_FORBIDDEN',
        'Only the comment author can edit this comment.',
        'يحق لكاتب التعليق فقط تعديل هذا التعليق.',
      );
    }
    await this.assertCanViewReel(auth, String(preRes.rows[0].reel_id));

    const updated = await this.db.transaction(async (tx) => {
      const updRes = await tx.query<{
        id: string | number;
        reel_id: string | number;
        parent_comment_id: string | number | null;
        comment_text: string;
        likes_count: number;
        created_at: string | Date;
      }>(
        `UPDATE reel_comments
         SET comment_text = $2, is_edited = TRUE, updated_at = NOW()
         WHERE id = $1::bigint AND status = 'active'
         RETURNING id, reel_id, parent_comment_id, comment_text, likes_count, created_at`,
        [commentId, input.commentText],
      );
      const bdRes = await tx.query<{ reaction_type: ReelReactionType; cnt: string | number }>(
        `SELECT reaction_type, COUNT(*)::int AS cnt
         FROM reel_comment_likes
         WHERE comment_id = $1::bigint
         GROUP BY reaction_type`,
        [commentId],
      );
      const breakdown = emptyReelReactions();
      for (const bRow of bdRes.rows) {
        breakdown[bRow.reaction_type] = Number(bRow.cnt);
      }
      const vrRes = await tx.query<{ reaction_type: ReelReactionType }>(
        `SELECT reaction_type FROM reel_comment_likes
         WHERE comment_id = $1::bigint AND user_id = $2::bigint`,
        [commentId, auth.userId],
      );
      await this.eventBus.publishAfterCommit<'comment.updated', RealtimeCommentUpdatedPayload>(
        tx,
        { rooms: [DomainEventBus.reelRoom(String(updRes.rows[0].reel_id))] },
        {
          type: REALTIME_EVENT_TYPES.COMMENT_UPDATED,
          entityId: commentId,
          actorId: auth.userId,
          payload: {
            commentId,
            postId: String(updRes.rows[0].reel_id),
            authorId: auth.userId,
            commentText: updRes.rows[0].comment_text,
            isEdited: true,
            updatedAt: new Date().toISOString(),
            targetType: 'reel',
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
      reelId: String(updated.row.reel_id),
      parentCommentId: updated.row.parent_comment_id !== null ? String(updated.row.parent_comment_id) : null,
      author: {
        id: author.id,
        username: author.username,
        fullName: author.fullName,
        avatarMediaId: author.avatarMediaId,
      },
      commentText: updated.row.comment_text,
      isEdited: true,
      likesCount: Number(updated.row.likes_count ?? 0),
      reactionBreakdown: updated.breakdown,
      viewerHasLiked: Boolean(updated.viewerReaction),
      viewerReaction: updated.viewerReaction,
      canEdit: true,
      canDelete: true,
      createdAt: new Date(updated.row.created_at).toISOString(),
      replies: [],
    };
  }

  async toggleCommentLike(
    auth: AuthContext,
    commentId: string,
    reactionType: ReelReactionType = 'like',
  ) {
    this.authz.assertAccountCanPerform(auth, 'write');
    const cRes = await this.db.query<{ reel_id: string | number; status: string }>(
      `SELECT reel_id, status FROM reel_comments WHERE id = $1::bigint`,
      [commentId],
    );
    if (cRes.rows.length === 0 || cRes.rows[0].status !== 'active') {
      throw Errors.notFound('Comment not found.', 'التعليق غير موجود.');
    }
    await this.assertCanViewReel(auth, String(cRes.rows[0].reel_id));

    return this.db.transaction(async (tx) => {
      const existing = await tx.query<{ reaction_type: ReelReactionType }>(
        `SELECT reaction_type FROM reel_comment_likes
         WHERE comment_id = $1::bigint AND user_id = $2::bigint
         FOR UPDATE`,
        [commentId, auth.userId],
      );

      let liked: boolean;
      let nextReaction: ReelReactionType | null;
      if (existing.rows.length > 0 && existing.rows[0].reaction_type === reactionType) {
        await tx.query(
          `DELETE FROM reel_comment_likes WHERE comment_id = $1::bigint AND user_id = $2::bigint`,
          [commentId, auth.userId],
        );
        liked = false;
        nextReaction = null;
      } else if (existing.rows.length > 0) {
        await tx.query(
          `UPDATE reel_comment_likes SET reaction_type = $3
           WHERE comment_id = $1::bigint AND user_id = $2::bigint`,
          [commentId, auth.userId, reactionType],
        );
        liked = true;
        nextReaction = reactionType;
      } else {
        await tx.query(
          `INSERT INTO reel_comment_likes (comment_id, user_id, reaction_type)
           VALUES ($1::bigint, $2::bigint, $3)`,
          [commentId, auth.userId, reactionType],
        );
        liked = true;
        nextReaction = reactionType;
      }

      const cnt = await tx.query<{ cnt: string | number }>(
        `SELECT COUNT(*) AS cnt FROM reel_comment_likes WHERE comment_id = $1::bigint`,
        [commentId],
      );
      const likesCount = Number(cnt.rows[0].cnt);
      await tx.query(`UPDATE reel_comments SET likes_count = $2 WHERE id = $1::bigint`, [commentId, likesCount]);

      const bdRes = await tx.query<{ reaction_type: ReelReactionType; cnt: string | number }>(
        `SELECT reaction_type, COUNT(*)::int AS cnt
         FROM reel_comment_likes
         WHERE comment_id = $1::bigint
         GROUP BY reaction_type`,
        [commentId],
      );
      const reactionBreakdown = emptyReelReactions();
      for (const bRow of bdRes.rows) {
        reactionBreakdown[bRow.reaction_type] = Number(bRow.cnt);
      }

      const reelIdStr = String(cRes.rows[0].reel_id);
      const commentAction: 'added' | 'switched' | 'removed' = !liked
        ? 'removed'
        : existing.rows.length > 0
          ? 'switched'
          : 'added';

      await this.eventBus.publishAfterCommit<'reaction.updated', RealtimeReactionUpdatedPayload>(
        tx,
        { rooms: [DomainEventBus.reelRoom(reelIdStr)] },
        {
          type: REALTIME_EVENT_TYPES.REACTION_UPDATED,
          entityId: commentId,
          actorId: auth.userId,
          payload: {
            targetType: 'comment',
            parentType: 'reel',
            targetId: commentId,
            postId: reelIdStr,
            reactionsCount: likesCount,
            reactionBreakdown: { ...reactionBreakdown } as Record<string, number>,
            action: commentAction,
            actorId: auth.userId,
            reactionType: nextReaction,
          },
        },
      );

      return { commentId, liked, viewerReaction: nextReaction, likesCount, reactionBreakdown };
    });
  }

  async deleteComment(auth: AuthContext, commentId: string) {
    this.authz.assertAccountCanPerform(auth, 'safety');
    return this.db.transaction(async (tx) => {
      const cRes = await tx.query<{
        id: string | number;
        reel_id: string | number;
        user_id: string | number;
        reel_owner_id: string | number;
        status: string;
      }>(
        `SELECT c.id, c.reel_id, c.user_id, r.author_user_id AS reel_owner_id, c.status
         FROM reel_comments c
         JOIN reels r ON r.id = c.reel_id
         WHERE c.id = $1::bigint`,
        [commentId],
      );
      if (cRes.rows.length === 0 || cRes.rows[0].status !== 'active') {
        throw Errors.notFound('Comment not found.', 'التعليق غير موجود.');
      }
      const row = cRes.rows[0];
      const allowed =
        String(row.user_id) === auth.userId ||
        String(row.reel_owner_id) === auth.userId ||
        this.canModerate(auth);
      if (!allowed) {
        throw Errors.forbidden('COMMENT_DELETE_FORBIDDEN', 'Not allowed to delete this comment.', 'لا تملك صلاحية حذف هذا التعليق.');
      }

      const upd = await tx.query<{ id: string | number }>(
        `UPDATE reel_comments SET status = 'deleted'
         WHERE (id = $1::bigint OR parent_comment_id = $1::bigint) AND status = 'active'
         RETURNING id`,
        [commentId],
      );
      await tx.query(
        `UPDATE reels SET comments_count = GREATEST(0, comments_count - $2) WHERE id = $1::bigint`,
        [row.reel_id, upd.rows.length],
      );

      await this.eventBus.publishAfterCommit<
        'comment.deleted',
        RealtimeCommentDeletedPayload
      >(
        tx,
        { rooms: [DomainEventBus.reelRoom(String(row.reel_id))] },
        {
          type: REALTIME_EVENT_TYPES.COMMENT_DELETED,
          entityId: commentId,
          actorId: auth.userId,
          payload: {
            commentId,
            postId: String(row.reel_id),
            authorId: auth.userId,
            removedCount: upd.rows.length,
            targetType: 'reel',
          },
        },
      );

      return { deleted: true, commentId, reelId: String(row.reel_id) };
    });
  }

  // ===========================================================================
  // 4. REPORTING & MODERATION WORKFLOW
  // ===========================================================================

  async reportReel(
    auth: AuthContext,
    reelId: string,
    input: { reasonCode: string; details?: string | null },
    ctx: RequestContext,
  ) {
    this.authz.assertAccountCanPerform(auth, 'safety');
    const row = await this.assertCanViewReel(auth, reelId);
    if (String(row.author_user_id) === auth.userId) {
      throw Errors.conflict('SELF_REPORT_FORBIDDEN', 'You cannot report your own Reel.', 'لا يمكنك الإبلاغ عن الريلز الخاص بك.');
    }

    const ins = await this.db.query<{ id: string | number }>(
      `INSERT INTO reel_reports (reel_id, reporter_user_id, reason_code, details)
       VALUES ($1::bigint, $2::bigint, $3, $4)
       ON CONFLICT (reel_id, reporter_user_id)
       DO UPDATE SET reason_code = EXCLUDED.reason_code, details = EXCLUDED.details, status = 'open'
       RETURNING id`,
      [reelId, auth.userId, input.reasonCode, input.details ?? null],
    );

    await this.audit.record({
      actorUserId: auth.userId,
      actorRoleSnapshot: 'USER',
      actionCode: 'REEL_REPORTED',
      targetType: 'reel',
      targetId: reelId,
      reason: input.reasonCode,
      afterData: { reportId: String(ins.rows[0].id), reasonCode: input.reasonCode },
      ipAddress: ctx.ipAddress,
      requestId: ctx.requestId,
    });

    return { reported: true, reportId: String(ins.rows[0].id), reelId };
  }

  async listModerationReports(auth: AuthContext): Promise<ReelReportDto[]> {
    if (!this.canModerate(auth)) {
      throw Errors.forbidden('MODERATION_REQUIRED', 'Moderator permission required.', 'يتطلب صلاحية الإشراف.');
    }
    const res = await this.db.query<{
      id: string | number;
      reel_id: string | number;
      reporter_user_id: string | number;
      username: string;
      full_name: string;
      reason_code: string;
      details: string | null;
      status: string;
      created_at: string | Date;
    }>(
      `SELECT rr.id, rr.reel_id, rr.reporter_user_id, u.username, u.full_name,
              rr.reason_code, rr.details, rr.status, rr.created_at
       FROM reel_reports rr
       JOIN users u ON u.id = rr.reporter_user_id
       ORDER BY rr.id DESC
       LIMIT 100`,
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      reelId: String(r.reel_id),
      reporter: { id: String(r.reporter_user_id), username: r.username, fullName: r.full_name },
      reasonCode: r.reason_code,
      details: r.details,
      status: r.status,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }
}
