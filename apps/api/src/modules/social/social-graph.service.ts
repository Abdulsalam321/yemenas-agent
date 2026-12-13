import { Inject, Injectable } from '@nestjs/common';
import { REALTIME_EVENT_TYPES } from '@yamna/shared';
import { DatabaseService, DbExecutor } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { RateLimitService } from '../../kernel/rate-limit.service';
import { AuthContext } from '../../kernel/request-context';
import { normalizeArabic } from '../../kernel/text';
import { buildPage, Page } from '../../kernel/validation';
import { AuthorizationService } from '../authorization/authorization.service';
import {
  PrivacySettings,
  RebacService,
  RelationshipSnapshot,
  TargetUser,
  VISIBLE_STATUSES_SQL,
} from '../authorization/rebac.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NOTIFICATION_TYPES } from '../notifications/notification-types';
import { DomainEventBus } from '../realtime/domain-event-bus.service';
import { PresenceRegistryService } from '../realtime/presence-registry.service';

const MAX_FRIENDS = 5000;
const FRIEND_REQUESTS_PER_HOUR = 30;
const FOLLOWS_PER_HOUR = 100;
const PAGE_SIZE = 20;

export interface UserMini {
  id: string;
  username: string;
  fullName: string;
  avatarMediaId: string | null;
  accountVisibility: 'public' | 'private';
  mutualFriendsCount?: number;
}

interface UserMiniRow {
  id: string | number;
  username: string;
  full_name: string;
  avatar_media_id?: string | number | null;
  account_visibility: 'public' | 'private';
  edge_id: string | number;
  mutual_friends_count?: string | number | null;
}

function toMini(r: UserMiniRow): UserMini {
  return {
    id: String(r.id),
    username: r.username,
    fullName: r.full_name,
    avatarMediaId: r.avatar_media_id !== null && r.avatar_media_id !== undefined ? String(r.avatar_media_id) : null,
    accountVisibility: r.account_visibility,
    ...(r.mutual_friends_count !== undefined && r.mutual_friends_count !== null
      ? { mutualFriendsCount: Number(r.mutual_friends_count) }
      : {}),
  };
}

function edgeCursor(r: UserMiniRow): string {
  return String(r.edge_id);
}

/**
 * Social Graph module (write side + listings): profiles, privacy settings, friendships,
 * follows and bilateral blocks. All visibility decisions are delegated to RebacService.
 */
@Injectable()
export class SocialGraphService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(RebacService) private readonly rebac: RebacService,
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
    @Inject(RateLimitService) private readonly rateLimiter: RateLimitService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(DomainEventBus) private readonly eventBus: DomainEventBus,
    @Inject(PresenceRegistryService) private readonly presence: PresenceRegistryService,
  ) {}

  // ---------------------------------------------------------------------------
  // Profiles & privacy settings
  // ---------------------------------------------------------------------------

  async discoverProfiles(auth: AuthContext, queryText?: string, limit = 20): Promise<UserMini[]> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const params: unknown[] = [auth.userId];
    let searchSql = '';

    if (queryText && queryText.trim().length > 0) {
      params.push(`%${queryText.trim().toLowerCase()}%`);
      searchSql = `AND (LOWER(u.username) LIKE $2 OR LOWER(u.full_name) LIKE $2)`;
    }

    params.push(safeLimit);
    const res = await this.db.query<UserMiniRow>(
      `SELECT u.id AS edge_id, u.id, u.username, u.full_name, u.avatar_media_id, u.account_visibility,
              (
                SELECT COUNT(*)::int
                FROM friendships fv
                JOIN friendships fu
                  ON (CASE WHEN fv.user_one_id = $1::bigint THEN fv.user_two_id ELSE fv.user_one_id END)
                   = (CASE WHEN fu.user_one_id = u.id THEN fu.user_two_id ELSE fu.user_one_id END)
                JOIN users um
                  ON um.id = (CASE WHEN fv.user_one_id = $1::bigint THEN fv.user_two_id ELSE fv.user_one_id END)
                WHERE (fv.user_one_id = $1::bigint OR fv.user_two_id = $1::bigint)
                  AND (fu.user_one_id = u.id OR fu.user_two_id = u.id)
                  AND um.account_status IN ${VISIBLE_STATUSES_SQL}
              ) AS mutual_friends_count
       FROM users u
       WHERE u.id <> $1::bigint
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('u.id', '$1::bigint')}
         ${searchSql}
       ORDER BY u.id DESC
       LIMIT $${params.length}`,
      params,
    );
    return res.rows.map(toMini);
  }

  async getProfile(auth: AuthContext, username: string) {
    this.authz.assertAccountCanPerform(auth, 'read');
    const { target, relationship } = await this.rebac.resolveVisibleTarget(
      auth.userId,
      await this.rebac.findUserByUsername(username),
    );
    const privacy = await this.rebac.getPrivacySettings(target.id);
    const canViewFriendsList = this.rebac.canViewFriendsList(relationship, privacy);
    const canViewConnections = this.rebac.canViewConnections(target, relationship);

    const counts = await this.db.query<{ friends: string | number; followers: string | number; following: string | number }>(
      `SELECT
         (SELECT COUNT(*) FROM friendships f
            JOIN users u ON u.id = CASE WHEN f.user_one_id = $1::bigint THEN f.user_two_id ELSE f.user_one_id END
           WHERE (f.user_one_id = $1::bigint OR f.user_two_id = $1::bigint)
             AND u.account_status IN ${VISIBLE_STATUSES_SQL}) AS friends,
         (SELECT COUNT(*) FROM follows fo JOIN users u ON u.id = fo.follower_user_id
           WHERE fo.followed_user_id = $1::bigint AND fo.status = 'active'
             AND u.account_status IN ${VISIBLE_STATUSES_SQL}) AS followers,
         (SELECT COUNT(*) FROM follows fo JOIN users u ON u.id = fo.followed_user_id
           WHERE fo.follower_user_id = $1::bigint AND fo.status = 'active'
             AND u.account_status IN ${VISIBLE_STATUSES_SQL}) AS following`,
      [target.id],
    );
    const c = counts.rows[0];

    const canSendFriendRequest =
      !relationship.isSelf &&
      (await this.rebac.canSendFriendRequest(auth.userId, target.id, relationship, privacy));

    const friendsPreview = canViewFriendsList
      ? (
          await this.db.query<{
            id: string | number;
            username: string;
            full_name: string;
            avatar_media_id: string | number | null;
          }>(
            `SELECT u.id, u.username, u.full_name, u.avatar_media_id
             FROM friendships f
             JOIN users u ON u.id = CASE WHEN f.user_one_id = $1::bigint THEN f.user_two_id ELSE f.user_one_id END
             WHERE (f.user_one_id = $1::bigint OR f.user_two_id = $1::bigint)
               AND u.account_status IN ${VISIBLE_STATUSES_SQL}
               AND ${this.rebac.blockFilterSql('u.id', '$2::bigint')}
             ORDER BY f.id DESC
             LIMIT 9`,
            [target.id, auth.userId],
          )
        ).rows.map((r) => ({
          id: String(r.id),
          username: r.username,
          fullName: r.full_name,
          avatarMediaId: r.avatar_media_id !== null && r.avatar_media_id !== undefined ? String(r.avatar_media_id) : null,
        }))
      : [];

    return {
      id: target.id,
      username: target.username,
      fullName: target.fullName,
      bio: target.bio,
      avatarMediaId: target.avatarMediaId,
      coverMediaId: target.coverMediaId,
      city: target.city,
      hometown: target.hometown,
      workTitle: target.workTitle,
      education: target.education,
      relationshipStatus: target.relationshipStatus,
      profileCategory: target.profileCategory,
      websiteUrl: target.websiteUrl,
      pinnedPostId: target.pinnedPostId,
      accountVisibility: target.accountVisibility,
      joinedAt: target.createdAt,
      isSelf: relationship.isSelf,
      friendsPreview,
      stats: {
        friendsCount: canViewFriendsList ? Number(c.friends) : null,
        followersCount: Number(c.followers),
        followingCount: Number(c.following),
      },
      mutualFriendsCount: relationship.isSelf ? null : await this.rebac.countMutualFriends(auth.userId, target.id),
      relationship: relationship.isSelf
        ? null
        : {
            isFriend: relationship.isFriend,
            viewerFollowStatus: relationship.viewerFollowStatus,
            targetFollowsViewer: relationship.targetFollowStatus === 'active',
            friendRequest: relationship.friendRequest,
          },
      access: {
        canViewConnections,
        canViewFriendsList,
        canSendFriendRequest,
        canFollow: !relationship.isSelf && relationship.viewerFollowStatus === 'none',
      },
    };
  }

  async updateMyProfile(
    auth: AuthContext,
    patch: {
      fullName?: string;
      bio?: string | null;
      avatarMediaId?: string | null;
      coverMediaId?: string | null;
      city?: string | null;
      hometown?: string | null;
      workTitle?: string | null;
      education?: string | null;
      relationshipStatus?: string | null;
      profileCategory?: string | null;
      pinnedPostId?: string | null;
      websiteUrl?: string | null;
      accountVisibility?: 'public' | 'private';
    },
  ) {
    // Changing public identity fields is a write action; only tightening/toggling visibility is "safety".
    const touchesIdentity =
      patch.fullName !== undefined ||
      patch.bio !== undefined ||
      patch.avatarMediaId !== undefined ||
      patch.coverMediaId !== undefined ||
      patch.city !== undefined ||
      patch.hometown !== undefined ||
      patch.workTitle !== undefined ||
      patch.education !== undefined ||
      patch.relationshipStatus !== undefined ||
      patch.profileCategory !== undefined ||
      patch.pinnedPostId !== undefined ||
      patch.websiteUrl !== undefined;
    this.authz.assertAccountCanPerform(auth, touchesIdentity ? 'write' : 'safety');

    // Enforce ownership for pinned profile post
    if (patch.pinnedPostId !== undefined && patch.pinnedPostId !== null) {
      const pCheck = await this.db.query<{ id: string | number }>(
        `SELECT id FROM posts WHERE id = $1::bigint AND author_user_id = $2::bigint AND group_id IS NULL AND page_id IS NULL AND status = 'published'`,
        [patch.pinnedPostId, auth.userId],
      );
      if (pCheck.rows.length === 0) {
        throw Errors.notFound('Post not eligible for pinning to profile.', 'المنشور غير متاح للتثبيت على ملفك الشخصي.');
      }
    }

    // Enforce strict media ownership & image-only type for Avatar and Cover
    for (const [field, mediaId] of [
      ['avatarMediaId', patch.avatarMediaId],
      ['coverMediaId', patch.coverMediaId],
    ] as const) {
      if (mediaId !== undefined && mediaId !== null) {
        const mediaCheck = await this.db.query<{ media_type: string }>(
          `SELECT media_type FROM media_assets WHERE id = $1 AND owner_user_id = $2`,
          [mediaId, auth.userId],
        );
        if (mediaCheck.rows.length === 0) {
          throw Errors.forbidden(
            'MEDIA_OWNERSHIP_REQUIRED',
            `Invalid or unauthorized ${field}.`,
            'الصورة المختارة غير موجودة أو لا تعود لحسابك.',
          );
        }
        if (mediaCheck.rows[0].media_type !== 'image') {
          throw Errors.validation([
            { path: field, message: 'Profile avatar and cover must be image files (JPEG, PNG, WebP).' },
          ]);
        }
      }
    }

    return this.db.transaction(async (tx) => {
      const curRes = await tx.query<{
        full_name: string;
        bio: string | null;
        avatar_media_id: string | number | null;
        cover_media_id: string | number | null;
        city: string | null;
        hometown: string | null;
        work_title: string | null;
        education: string | null;
        relationship_status: string | null;
        profile_category: string | null;
        pinned_post_id: string | number | null;
        website_url: string | null;
        account_visibility: 'public' | 'private';
      }>(
        `SELECT full_name, bio, avatar_media_id, cover_media_id, city, hometown, work_title, education,
                relationship_status, profile_category, pinned_post_id, website_url, account_visibility
         FROM users WHERE id = $1 FOR UPDATE`,
        [auth.userId],
      );
      const cur = curRes.rows[0];
      const nextVisibility = patch.accountVisibility ?? cur.account_visibility;
      const nextFullName = patch.fullName ?? cur.full_name;
      const nextBio = patch.bio !== undefined ? patch.bio : cur.bio;
      const nextAvatar = patch.avatarMediaId !== undefined ? patch.avatarMediaId : cur.avatar_media_id;
      const nextCover = patch.coverMediaId !== undefined ? patch.coverMediaId : cur.cover_media_id;
      const nextCity = patch.city !== undefined ? patch.city : cur.city;
      const nextHometown = patch.hometown !== undefined ? patch.hometown : cur.hometown;
      const nextWork = patch.workTitle !== undefined ? patch.workTitle : cur.work_title;
      const nextEducation = patch.education !== undefined ? patch.education : cur.education;
      const nextRelStatus = patch.relationshipStatus !== undefined ? patch.relationshipStatus : cur.relationship_status;
      const nextCategory = patch.profileCategory !== undefined ? patch.profileCategory : cur.profile_category;
      const nextPinnedPost = patch.pinnedPostId !== undefined ? patch.pinnedPostId : cur.pinned_post_id;
      const nextWebsite = patch.websiteUrl !== undefined ? patch.websiteUrl : cur.website_url;

      const upd = await tx.query<{
        full_name: string;
        bio: string | null;
        avatar_media_id: string | number | null;
        cover_media_id: string | number | null;
        city: string | null;
        hometown: string | null;
        work_title: string | null;
        education: string | null;
        relationship_status: string | null;
        profile_category: string | null;
        pinned_post_id: string | number | null;
        website_url: string | null;
        account_visibility: 'public' | 'private';
      }>(
        `UPDATE users
         SET full_name = $2,
             full_name_normalized_ar = $3,
             bio = $4,
             avatar_media_id = $5,
             cover_media_id = $6,
             city = $7,
             hometown = $8,
             work_title = $9,
             education = $10,
             relationship_status = $11,
             profile_category = $12,
             pinned_post_id = $13,
             website_url = $14,
             account_visibility = $15,
             updated_at = NOW()
         WHERE id = $1
         RETURNING full_name, bio, avatar_media_id, cover_media_id, city, hometown, work_title, education,
                   relationship_status, profile_category, pinned_post_id, website_url, account_visibility`,
        [
          auth.userId,
          nextFullName,
          normalizeArabic(nextFullName),
          nextBio,
          nextAvatar,
          nextCover,
          nextCity,
          nextHometown,
          nextWork,
          nextEducation,
          nextRelStatus,
          nextCategory,
          nextPinnedPost,
          nextWebsite,
          nextVisibility,
        ],
      );

      // BR-SOC-05: switching private -> public auto-approves pending follow requests
      let approvedPendingFollowers = 0;
      if (cur.account_visibility === 'private' && nextVisibility === 'public') {
        const approved = await tx.query(
          `UPDATE follows SET status = 'active', responded_at = NOW()
           WHERE followed_user_id = $1 AND status = 'pending'
           RETURNING id`,
          [auth.userId],
        );
        approvedPendingFollowers = approved.rows.length;
      }

      const u = upd.rows[0];
      return {
        fullName: u.full_name,
        bio: u.bio,
        avatarMediaId: u.avatar_media_id !== null ? String(u.avatar_media_id) : null,
        coverMediaId: u.cover_media_id !== null ? String(u.cover_media_id) : null,
        city: u.city,
        hometown: u.hometown,
        workTitle: u.work_title,
        education: u.education,
        relationshipStatus: u.relationship_status,
        profileCategory: u.profile_category,
        pinnedPostId: u.pinned_post_id !== null ? String(u.pinned_post_id) : null,
        websiteUrl: u.website_url,
        accountVisibility: u.account_visibility,
        approvedPendingFollowers,
      };
    });
  }

  async getMyPrivacy(auth: AuthContext): Promise<PrivacySettings> {
    return this.rebac.getPrivacySettings(auth.userId);
  }

  async updateMyPrivacy(auth: AuthContext, patch: Partial<PrivacySettings>): Promise<PrivacySettings> {
    this.authz.assertAccountCanPerform(auth, 'safety');
    const current = await this.rebac.getPrivacySettings(auth.userId);
    const next: PrivacySettings = { ...current, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };

    await this.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO user_privacy_settings (
           user_id, who_can_send_friend_requests, who_can_message, who_can_see_friends_list,
           default_post_audience, show_online_presence, who_can_see_last_seen, send_read_receipts, who_can_call, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
         ON CONFLICT (user_id) DO UPDATE SET
           who_can_send_friend_requests = EXCLUDED.who_can_send_friend_requests,
           who_can_message = EXCLUDED.who_can_message,
           who_can_see_friends_list = EXCLUDED.who_can_see_friends_list,
           default_post_audience = EXCLUDED.default_post_audience,
           show_online_presence = EXCLUDED.show_online_presence,
           who_can_see_last_seen = EXCLUDED.who_can_see_last_seen,
           send_read_receipts = EXCLUDED.send_read_receipts,
           who_can_call = EXCLUDED.who_can_call,
           updated_at = NOW()`,
        [
          auth.userId,
          next.whoCanSendFriendRequests,
          next.whoCanMessage,
          next.whoCanSeeFriendsList,
          next.defaultPostAudience,
          next.showOnlinePresence,
          next.whoCanSeeLastSeen,
          next.sendReadReceipts,
          next.whoCanCall,
        ],
      );

      // If presence opt-in status toggled, synchronize mutual visibility strictly after COMMIT
      if (next.showOnlinePresence !== current.showOnlinePresence) {
        const optedInFriends = await this.rebac.findOptedInFriends(auth.userId, tx);
        const nowIso = new Date().toISOString();

        if (!next.showOnlinePresence) {
          // Opting OUT (true -> false):
          // 1. Immediately mark self offline to all opted-in friends
          const friendRooms = optedInFriends.map((fid) => DomainEventBus.userRoom(fid));
          if (friendRooms.length > 0) {
            await this.eventBus.publishAfterCommit(
              tx,
              { rooms: friendRooms },
              {
                type: REALTIME_EVENT_TYPES.PRESENCE_CHANGED,
                entityId: auth.userId,
                actorId: auth.userId,
                payload: {
                  userId: auth.userId,
                  status: 'offline',
                  lastSeenAt: nowIso,
                },
              },
            );
          }
          // 2. Mutual opt-in symmetry: clear online friends from self's own sockets
          for (const fid of optedInFriends) {
            if (this.presence.isEffectivelyOnline(fid)) {
              await this.eventBus.publishAfterCommit(
                tx,
                { rooms: [DomainEventBus.userRoom(auth.userId)] },
                {
                  type: REALTIME_EVENT_TYPES.PRESENCE_CHANGED,
                  entityId: fid,
                  actorId: fid,
                  payload: {
                    userId: fid,
                    status: 'offline',
                    lastSeenAt: nowIso,
                  },
                },
              );
            }
          }
        } else {
          // Opting IN (false -> true):
          // 1. Advertise self online to opted-in friends ONLY if actually connected via WS
          if (this.presence.isEffectivelyOnline(auth.userId) && optedInFriends.length > 0) {
            const friendRooms = optedInFriends.map((fid) => DomainEventBus.userRoom(fid));
            await this.eventBus.publishAfterCommit(
              tx,
              { rooms: friendRooms },
              {
                type: REALTIME_EVENT_TYPES.PRESENCE_CHANGED,
                entityId: auth.userId,
                actorId: auth.userId,
                payload: {
                  userId: auth.userId,
                  status: 'online',
                  lastSeenAt: nowIso,
                },
              },
            );
          }
          // 2. Deliver currently-online opted-in friends to self's active sockets immediately
          for (const fid of optedInFriends) {
            if (this.presence.isEffectivelyOnline(fid)) {
              await this.eventBus.publishAfterCommit(
                tx,
                { rooms: [DomainEventBus.userRoom(auth.userId)] },
                {
                  type: REALTIME_EVENT_TYPES.PRESENCE_CHANGED,
                  entityId: fid,
                  actorId: fid,
                  payload: {
                    userId: fid,
                    status: 'online',
                    lastSeenAt: nowIso,
                  },
                },
              );
            }
          }
        }
      }
    });

    return next;
  }

  // ---------------------------------------------------------------------------
  // Friend requests & friendships
  // ---------------------------------------------------------------------------

  private assertNotSelf(actorId: string, targetId: string): void {
    if (actorId === targetId) throw Errors.selfTarget();
  }

  private async countFriends(userId: string, exec: DbExecutor): Promise<number> {
    const res = await exec.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM friendships WHERE user_one_id = $1::bigint OR user_two_id = $1::bigint`,
      [userId],
    );
    return Number(res.rows[0].cnt);
  }

  private async assertFriendCapacity(userIds: string[], exec: DbExecutor): Promise<void> {
    for (const id of userIds) {
      if ((await this.countFriends(id, exec)) >= MAX_FRIENDS) {
        throw Errors.conflict(
          'FRIEND_LIMIT_REACHED',
          `A user cannot exceed ${MAX_FRIENDS} friends.`,
          `لا يمكن أن يتجاوز عدد الأصدقاء ${MAX_FRIENDS} صديق.`,
        );
      }
    }
  }

  async sendFriendRequest(auth: AuthContext, targetUserId: string) {
    this.authz.assertAccountCanPerform(auth, 'write');
    this.assertNotSelf(auth.userId, targetUserId);

    const { target, relationship } = await this.rebac.resolveVisibleTarget(
      auth.userId,
      await this.rebac.findUserById(targetUserId),
    );

    if (relationship.isFriend) {
      throw Errors.conflict('ALREADY_FRIENDS', 'You are already friends.', 'أنتما صديقان بالفعل.');
    }
    if (relationship.friendRequest?.direction === 'outgoing') {
      throw Errors.conflict(
        'FRIEND_REQUEST_ALREADY_PENDING',
        'A friend request is already pending.',
        'يوجد طلب صداقة معلّق بالفعل.',
      );
    }
    if (relationship.friendRequest?.direction === 'incoming') {
      // BR-SOC-02: reciprocal request => accept the existing incoming request
      const accepted = await this.acceptFriendRequest(auth, relationship.friendRequest.id);
      return { status: 'accepted' as const, autoAccepted: true, requestId: relationship.friendRequest.id, ...accepted };
    }

    const privacy = await this.rebac.getPrivacySettings(target.id);
    if (!(await this.rebac.canSendFriendRequest(auth.userId, target.id, relationship, privacy))) {
      throw Errors.forbidden(
        'FRIEND_REQUESTS_NOT_ALLOWED',
        'This user does not accept friend requests from you.',
        'لا يستقبل هذا المستخدم طلبات الصداقة منك وفق إعدادات خصوصيته.',
      );
    }

    await this.assertFriendCapacity([auth.userId, target.id], this.db);
    await this.rateLimiter.assertAndConsumeHourlyQuota(
      `friend_req:${auth.userId}`,
      FRIEND_REQUESTS_PER_HOUR,
      'FRIEND_REQUEST_RATE_LIMITED',
      {
        en: `Maximum of ${FRIEND_REQUESTS_PER_HOUR} friend requests per hour exceeded.`,
        ar: `تم بلوغ الحد الأقصى (${FRIEND_REQUESTS_PER_HOUR} طلب صداقة في الساعة).`,
      },
    );

    return this.db.transaction(async (tx) => {
      // Re-validate inside the transaction to close race windows
      if (await this.rebac.isBlockedEitherWay(auth.userId, target.id, tx)) throw Errors.userNotFound();
      const rel = await this.rebac.getRelationship(auth.userId, target.id, tx);
      if (rel.isFriend) throw Errors.conflict('ALREADY_FRIENDS', 'You are already friends.', 'أنتما صديقان بالفعل.');
      if (rel.friendRequest) {
        throw Errors.conflict('FRIEND_REQUEST_ALREADY_PENDING', 'A friend request is already pending.', 'يوجد طلب صداقة معلّق بالفعل.');
      }

      const ins = await tx.query<{ id: string | number }>(
        `INSERT INTO friend_requests (sender_user_id, receiver_user_id) VALUES ($1, $2) RETURNING id`,
        [auth.userId, target.id],
      );
      const reqId = String(ins.rows[0].id);
      await this.notifications.emit(
        {
          recipientUserId: target.id,
          actorUserId: auth.userId,
          notificationType: NOTIFICATION_TYPES.FRIEND_REQUEST,
          category: 'friend_requests',
          payload: { requestId: reqId },
        },
        tx,
      );
      await this.eventBus.publishAfterCommit(
        tx,
        { rooms: [DomainEventBus.userRoom(target.id), DomainEventBus.userRoom(auth.userId)] },
        {
          type: REALTIME_EVENT_TYPES.FRIEND_REQUEST_CREATED,
          entityId: reqId,
          actorId: auth.userId,
          payload: {
            requestId: reqId,
            senderUserId: auth.userId,
            receiverUserId: target.id,
            status: 'pending' as const,
          },
        },
      );
      return { status: 'pending' as const, autoAccepted: false, requestId: reqId };
    });
  }

  async acceptFriendRequest(auth: AuthContext, requestId: string) {
    this.authz.assertAccountCanPerform(auth, 'write');

    return this.db.transaction(async (tx) => {
      const reqRes = await tx.query<{ id: string | number; sender_user_id: string | number; receiver_user_id: string | number; status: string }>(
        `SELECT id, sender_user_id, receiver_user_id, status FROM friend_requests WHERE id = $1 FOR UPDATE`,
        [requestId],
      );
      const req = reqRes.rows[0];
      if (!req || String(req.receiver_user_id) !== auth.userId) {
        throw Errors.notFound('Friend request not found.', 'طلب الصداقة غير موجود.');
      }
      if (req.status !== 'pending') {
        throw Errors.conflict('FRIEND_REQUEST_NOT_PENDING', 'Friend request is no longer pending.', 'لم يعد طلب الصداقة معلقًا.');
      }

      const senderId = String(req.sender_user_id);
      const sender = await this.rebac.findUserById(senderId, tx);
      if (!sender || !this.rebac.isVisibleStatus(sender.accountStatus) || (await this.rebac.isBlockedEitherWay(senderId, auth.userId, tx))) {
        throw Errors.notFound('Friend request not found.', 'طلب الصداقة غير موجود.');
      }
      await this.assertFriendCapacity([senderId, auth.userId], tx);

      await tx.query(`UPDATE friend_requests SET status = 'accepted', responded_at = NOW() WHERE id = $1`, [requestId]);
      await tx.query(
        `INSERT INTO friendships (user_one_id, user_two_id, source_request_id)
         VALUES (LEAST($1::bigint, $2::bigint), GREATEST($1::bigint, $2::bigint), $3)
         ON CONFLICT (user_one_id, user_two_id) DO NOTHING`,
        [senderId, auth.userId, requestId],
      );

      // BR-SOC-03: mutual follows in the same transaction; existing manual follows keep their origin
      for (const [follower, followed] of [
        [senderId, auth.userId],
        [auth.userId, senderId],
      ]) {
        await tx.query(
          `INSERT INTO follows (follower_user_id, followed_user_id, status, origin, responded_at)
           VALUES ($1, $2, 'active', 'friendship', NOW())
           ON CONFLICT (follower_user_id, followed_user_id)
           DO UPDATE SET status = 'active', responded_at = COALESCE(follows.responded_at, NOW())`,
          [follower, followed],
        );
      }

      await this.notifications.emit(
        {
          recipientUserId: senderId,
          actorUserId: auth.userId,
          notificationType: NOTIFICATION_TYPES.FRIEND_ACCEPTED,
          category: 'friend_requests',
          payload: { requestId },
        },
        tx,
      );
      await this.eventBus.publishAfterCommit(
        tx,
        { rooms: [DomainEventBus.userRoom(senderId), DomainEventBus.userRoom(auth.userId)] },
        {
          type: REALTIME_EVENT_TYPES.FRIEND_REQUEST_ACCEPTED,
          entityId: requestId,
          actorId: auth.userId,
          payload: {
            requestId,
            senderUserId: senderId,
            receiverUserId: auth.userId,
            status: 'accepted' as const,
          },
        },
      );

      return { friendUserId: senderId, friendshipCreated: true };
    });
  }

  async rejectFriendRequest(auth: AuthContext, requestId: string) {
    this.authz.assertAccountCanPerform(auth, 'safety');
    const res = await this.db.query<{ id: string | number; sender_user_id: string | number }>(
      `UPDATE friend_requests SET status = 'rejected', responded_at = NOW()
       WHERE id = $1 AND receiver_user_id = $2 AND status = 'pending'
       RETURNING id, sender_user_id`,
      [requestId, auth.userId],
    );
    if (res.rows.length === 0) throw Errors.notFound('Pending friend request not found.', 'طلب الصداقة المعلق غير موجود.');
    const senderId = String(res.rows[0].sender_user_id);
    await this.eventBus.publishAfterCommit(
      undefined,
      { rooms: [DomainEventBus.userRoom(senderId), DomainEventBus.userRoom(auth.userId)] },
      {
        type: REALTIME_EVENT_TYPES.FRIEND_REQUEST_REJECTED,
        entityId: requestId,
        actorId: auth.userId,
        payload: {
          requestId,
          senderUserId: senderId,
          receiverUserId: auth.userId,
          status: 'rejected' as const,
        },
      },
    );
    return { requestId, status: 'rejected' };
  }

  async cancelFriendRequest(auth: AuthContext, requestId: string) {
    this.authz.assertAccountCanPerform(auth, 'safety');
    const res = await this.db.query<{ id: string | number; receiver_user_id: string | number }>(
      `UPDATE friend_requests SET status = 'cancelled', responded_at = NOW()
       WHERE id = $1 AND sender_user_id = $2 AND status = 'pending'
       RETURNING id, receiver_user_id`,
      [requestId, auth.userId],
    );
    if (res.rows.length === 0) throw Errors.notFound('Pending friend request not found.', 'طلب الصداقة المعلق غير موجود.');
    const receiverId = String(res.rows[0].receiver_user_id);
    await this.eventBus.publishAfterCommit(
      undefined,
      { rooms: [DomainEventBus.userRoom(receiverId), DomainEventBus.userRoom(auth.userId)] },
      {
        type: REALTIME_EVENT_TYPES.FRIEND_REQUEST_CANCELLED,
        entityId: requestId,
        actorId: auth.userId,
        payload: {
          requestId,
          senderUserId: auth.userId,
          receiverUserId: receiverId,
          status: 'cancelled' as const,
        },
      },
    );
    return { requestId, status: 'cancelled' };
  }

  async listFriendRequests(auth: AuthContext, direction: 'incoming' | 'outgoing') {
    const counterpartColumn = direction === 'incoming' ? 'fr.sender_user_id' : 'fr.receiver_user_id';
    const ownerColumn = direction === 'incoming' ? 'fr.receiver_user_id' : 'fr.sender_user_id';
    const res = await this.db.query<UserMiniRow & { created_at: string | Date }>(
      `SELECT fr.id AS edge_id, fr.created_at, u.id, u.username, u.full_name, u.avatar_media_id, u.account_visibility
       FROM friend_requests fr
       JOIN users u ON u.id = ${counterpartColumn}
       WHERE ${ownerColumn} = $1::bigint
         AND fr.status = 'pending'
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('u.id', '$1::bigint')}
       ORDER BY fr.id DESC
       LIMIT 100`,
      [auth.userId],
    );
    return res.rows.map((r) => ({
      requestId: String(r.edge_id),
      direction,
      createdAt: new Date(r.created_at).toISOString(),
      user: toMini(r),
    }));
  }

  async unfriend(auth: AuthContext, targetUserId: string) {
    this.authz.assertAccountCanPerform(auth, 'safety');
    this.assertNotSelf(auth.userId, targetUserId);

    return this.db.transaction(async (tx) => {
      const del = await tx.query(
        `DELETE FROM friendships
         WHERE user_one_id = LEAST($1::bigint, $2::bigint) AND user_two_id = GREATEST($1::bigint, $2::bigint)
         RETURNING id`,
        [auth.userId, targetUserId],
      );
      if (del.rows.length === 0) {
        throw Errors.notFound('You are not friends with this user.', 'لستما صديقين.');
      }
      // BR-SOC-04: remove only friendship-originated follows; manual follows survive
      await tx.query(
        `DELETE FROM follows
         WHERE origin = 'friendship'
           AND ((follower_user_id = $1::bigint AND followed_user_id = $2::bigint)
             OR (follower_user_id = $2::bigint AND followed_user_id = $1::bigint))`,
        [auth.userId, targetUserId],
      );
      await this.eventBus.evictRoomsAfterCommit(tx, {
        kind: 'unfriend',
        userAId: auth.userId,
        userBId: targetUserId,
      });
      return { unfriended: true, userId: targetUserId };
    });
  }

  async listFriends(auth: AuthContext, username: string, cursor: string | null): Promise<Page<UserMini>> {
    const { target, relationship } = await this.rebac.resolveVisibleTarget(
      auth.userId,
      await this.rebac.findUserByUsername(username),
    );
    const privacy = await this.rebac.getPrivacySettings(target.id);
    if (!this.rebac.canViewFriendsList(relationship, privacy)) {
      throw Errors.forbidden('FRIENDS_LIST_PRIVATE', 'This friends list is private.', 'قائمة أصدقاء هذا المستخدم خاصة.');
    }

    const res = await this.db.query<UserMiniRow>(
      `SELECT f.id AS edge_id, u.id, u.username, u.full_name, u.avatar_media_id, u.account_visibility,
              CASE
                WHEN u.id = $2::bigint THEN 0
                ELSE (
                  SELECT COUNT(*)::int
                  FROM friendships fv
                  JOIN friendships fu
                    ON (CASE WHEN fv.user_one_id = $2::bigint THEN fv.user_two_id ELSE fv.user_one_id END)
                     = (CASE WHEN fu.user_one_id = u.id THEN fu.user_two_id ELSE fu.user_one_id END)
                  JOIN users um
                    ON um.id = (CASE WHEN fv.user_one_id = $2::bigint THEN fv.user_two_id ELSE fv.user_one_id END)
                  WHERE (fv.user_one_id = $2::bigint OR fv.user_two_id = $2::bigint)
                    AND (fu.user_one_id = u.id OR fu.user_two_id = u.id)
                    AND um.account_status IN ${VISIBLE_STATUSES_SQL}
                )
              END AS mutual_friends_count
       FROM friendships f
       JOIN users u ON u.id = CASE WHEN f.user_one_id = $1::bigint THEN f.user_two_id ELSE f.user_one_id END
       WHERE (f.user_one_id = $1::bigint OR f.user_two_id = $1::bigint)
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('u.id', '$2::bigint')}
         AND ($3::bigint IS NULL OR f.id < $3::bigint)
       ORDER BY f.id DESC
       LIMIT $4`,
      [target.id, auth.userId, cursor, PAGE_SIZE + 1],
    );
    return buildPage(res.rows, PAGE_SIZE, edgeCursor, toMini);
  }

  // ---------------------------------------------------------------------------
  // Follows
  // ---------------------------------------------------------------------------

  async follow(auth: AuthContext, targetUserId: string) {
    this.authz.assertAccountCanPerform(auth, 'write');
    this.assertNotSelf(auth.userId, targetUserId);

    const { target, relationship } = await this.rebac.resolveVisibleTarget(
      auth.userId,
      await this.rebac.findUserById(targetUserId),
    );
    this.assertFollowable(relationship);

    await this.rateLimiter.assertAndConsumeHourlyQuota(`follow:${auth.userId}`, FOLLOWS_PER_HOUR, 'FOLLOW_RATE_LIMITED', {
      en: `Maximum of ${FOLLOWS_PER_HOUR} follows per hour exceeded.`,
      ar: `تم بلوغ الحد الأقصى (${FOLLOWS_PER_HOUR} متابعة في الساعة).`,
    });

    return this.db.transaction(async (tx) => {
      if (await this.rebac.isBlockedEitherWay(auth.userId, target.id, tx)) throw Errors.userNotFound();
      const rel = await this.rebac.getRelationship(auth.userId, target.id, tx);
      this.assertFollowable(rel);

      // BR-SOC-05: private accounts require approval unless already friends
      const status = target.accountVisibility === 'public' || rel.isFriend ? 'active' : 'pending';
      const respondedAt = status === 'active' ? new Date().toISOString() : null;
      await tx.query(
        `INSERT INTO follows (follower_user_id, followed_user_id, status, origin, responded_at)
         VALUES ($1, $2, $3, 'manual', $4)`,
        [auth.userId, target.id, status, respondedAt],
      );
      return { userId: target.id, status };
    });
  }

  private assertFollowable(rel: RelationshipSnapshot): void {
    if (rel.viewerFollowStatus === 'active') {
      throw Errors.conflict('ALREADY_FOLLOWING', 'You already follow this user.', 'أنت تتابع هذا المستخدم بالفعل.');
    }
    if (rel.viewerFollowStatus === 'pending') {
      throw Errors.conflict('FOLLOW_REQUEST_PENDING', 'Your follow request is pending approval.', 'طلب المتابعة بانتظار الموافقة.');
    }
  }

  async unfollow(auth: AuthContext, targetUserId: string) {
    this.authz.assertAccountCanPerform(auth, 'safety');
    this.assertNotSelf(auth.userId, targetUserId);
    const res = await this.db.query(
      `DELETE FROM follows WHERE follower_user_id = $1 AND followed_user_id = $2 RETURNING id`,
      [auth.userId, targetUserId],
    );
    if (res.rows.length === 0) throw Errors.notFound('You do not follow this user.', 'أنت لا تتابع هذا المستخدم.');
    return { unfollowed: true, userId: targetUserId };
  }

  async removeFollower(auth: AuthContext, followerUserId: string) {
    this.authz.assertAccountCanPerform(auth, 'safety');
    this.assertNotSelf(auth.userId, followerUserId);
    const res = await this.db.query(
      `DELETE FROM follows WHERE follower_user_id = $1 AND followed_user_id = $2 AND status = 'active' RETURNING id`,
      [followerUserId, auth.userId],
    );
    if (res.rows.length === 0) throw Errors.notFound('This user does not follow you.', 'هذا المستخدم لا يتابعك.');
    return { removed: true, userId: followerUserId };
  }

  async listFollowRequests(auth: AuthContext) {
    const res = await this.db.query<UserMiniRow & { created_at: string | Date }>(
      `SELECT fo.id AS edge_id, fo.created_at, u.id, u.username, u.full_name, u.avatar_media_id, u.account_visibility
       FROM follows fo
       JOIN users u ON u.id = fo.follower_user_id
       WHERE fo.followed_user_id = $1::bigint
         AND fo.status = 'pending'
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('u.id', '$1::bigint')}
       ORDER BY fo.id DESC
       LIMIT 100`,
      [auth.userId],
    );
    return res.rows.map((r) => ({ createdAt: new Date(r.created_at).toISOString(), user: toMini(r) }));
  }

  async respondFollowRequest(auth: AuthContext, followerUserId: string, decision: 'accept' | 'reject') {
    this.authz.assertAccountCanPerform(auth, decision === 'accept' ? 'write' : 'safety');
    const res =
      decision === 'accept'
        ? await this.db.query(
            `UPDATE follows SET status = 'active', responded_at = NOW()
             WHERE follower_user_id = $1 AND followed_user_id = $2 AND status = 'pending'
             RETURNING id`,
            [followerUserId, auth.userId],
          )
        : await this.db.query(
            `DELETE FROM follows WHERE follower_user_id = $1 AND followed_user_id = $2 AND status = 'pending' RETURNING id`,
            [followerUserId, auth.userId],
          );
    if (res.rows.length === 0) throw Errors.notFound('Pending follow request not found.', 'طلب المتابعة المعلق غير موجود.');
    return { userId: followerUserId, status: decision === 'accept' ? 'active' : 'rejected' };
  }

  async listConnections(
    auth: AuthContext,
    username: string,
    kind: 'followers' | 'following',
    cursor: string | null,
  ): Promise<Page<UserMini>> {
    const { target, relationship } = await this.rebac.resolveVisibleTarget(
      auth.userId,
      await this.rebac.findUserByUsername(username),
    );
    if (!this.rebac.canViewConnections(target, relationship)) {
      throw Errors.forbidden(
        'CONNECTIONS_PRIVATE',
        'This account is private. Follow it to see its connections.',
        'هذا الحساب خاص. تابعه لتتمكن من رؤية متابعيه ومن يتابعهم.',
      );
    }

    const anchorColumn = kind === 'followers' ? 'fo.followed_user_id' : 'fo.follower_user_id';
    const otherColumn = kind === 'followers' ? 'fo.follower_user_id' : 'fo.followed_user_id';
    const res = await this.db.query<UserMiniRow>(
      `SELECT fo.id AS edge_id, u.id, u.username, u.full_name, u.avatar_media_id, u.account_visibility
       FROM follows fo
       JOIN users u ON u.id = ${otherColumn}
       WHERE ${anchorColumn} = $1::bigint
         AND fo.status = 'active'
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('u.id', '$2::bigint')}
         AND ($3::bigint IS NULL OR fo.id < $3::bigint)
       ORDER BY fo.id DESC
       LIMIT $4`,
      [target.id, auth.userId, cursor, PAGE_SIZE + 1],
    );
    return buildPage(res.rows, PAGE_SIZE, edgeCursor, toMini);
  }

  // ---------------------------------------------------------------------------
  // Bilateral blocks
  // ---------------------------------------------------------------------------

  async block(auth: AuthContext, targetUserId: string) {
    this.authz.assertAccountCanPerform(auth, 'safety');
    this.assertNotSelf(auth.userId, targetUserId);
    const target: TargetUser | null = await this.rebac.findUserById(targetUserId);
    if (!target || target.accountStatus === 'deleted_anonymized') throw Errors.userNotFound();

    return this.db.transaction(async (tx) => {
      const ins = await tx.query(
        `INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1, $2)
         ON CONFLICT (blocker_user_id, blocked_user_id) DO NOTHING
         RETURNING id`,
        [auth.userId, targetUserId],
      );
      if (ins.rows.length === 0) {
        throw Errors.conflict('ALREADY_BLOCKED', 'You have already blocked this user.', 'لقد حظرت هذا المستخدم مسبقًا.');
      }
      // BR-SOC-06: sever every social edge between the pair atomically
      await tx.query(
        `DELETE FROM friendships
         WHERE user_one_id = LEAST($1::bigint, $2::bigint) AND user_two_id = GREATEST($1::bigint, $2::bigint)`,
        [auth.userId, targetUserId],
      );
      await tx.query(
        `DELETE FROM follows
         WHERE (follower_user_id = $1::bigint AND followed_user_id = $2::bigint)
            OR (follower_user_id = $2::bigint AND followed_user_id = $1::bigint)`,
        [auth.userId, targetUserId],
      );
      await tx.query(
        `UPDATE friend_requests SET status = 'cancelled', responded_at = NOW()
         WHERE status = 'pending'
           AND ((sender_user_id = $1::bigint AND receiver_user_id = $2::bigint)
             OR (sender_user_id = $2::bigint AND receiver_user_id = $1::bigint))`,
        [auth.userId, targetUserId],
      );

      // Phase 2H: Mid-call bilateral block immediately tears down any active 1:1 call between the pair!
      const endedCalls = await tx.query<{
        id: string;
        conversation_id: string | number;
        started_at: string | Date | null;
      }>(
        `UPDATE calls
         SET state = 'ended',
             end_reason = 'blocked',
             ended_at = NOW(),
             duration_seconds = CASE
               WHEN started_at IS NOT NULL THEN GREATEST(0, EXTRACT(EPOCH FROM (NOW() - started_at))::int)
               ELSE NULL
             END,
             updated_at = NOW()
         WHERE state IN ('initiated', 'ringing', 'active')
           AND ((caller_user_id = $1::bigint AND callee_user_id = $2::bigint)
             OR (caller_user_id = $2::bigint AND callee_user_id = $1::bigint))
         RETURNING id, conversation_id, started_at`,
        [auth.userId, targetUserId],
      );
      for (const c of endedCalls.rows) {
        await tx.query(`DELETE FROM call_active_participants WHERE call_id = $1::uuid`, [c.id]);
        await tx.query(
          `INSERT INTO call_events (call_id, actor_user_id, event_type, metadata_json)
           VALUES ($1::uuid, $2::bigint, 'ended_by_block', '{}'::jsonb)`,
          [c.id, auth.userId],
        );
        await this.eventBus.publishAfterCommit(
          tx,
          { rooms: [DomainEventBus.userRoom(auth.userId), DomainEventBus.userRoom(targetUserId)] },
          {
            type: REALTIME_EVENT_TYPES.CALL_ENDED,
            entityId: c.id,
            actorId: auth.userId,
            payload: {
              callId: c.id,
              conversationId: String(c.conversation_id),
              state: 'ended',
              endReason: 'blocked',
              occurredAt: new Date().toISOString(),
            },
          },
        );
      }

      await this.eventBus.evictRoomsAfterCommit(tx, {
        kind: 'bilateral_block',
        userAId: auth.userId,
        userBId: targetUserId,
      });
      return { blocked: true, userId: targetUserId };
    });
  }

  async unblock(auth: AuthContext, targetUserId: string) {
    this.authz.assertAccountCanPerform(auth, 'safety');
    const res = await this.db.query(
      `DELETE FROM blocks WHERE blocker_user_id = $1 AND blocked_user_id = $2 RETURNING id`,
      [auth.userId, targetUserId],
    );
    if (res.rows.length === 0) throw Errors.notFound('This user is not blocked.', 'هذا المستخدم غير محظور.');
    return { unblocked: true, userId: targetUserId };
  }

  async listBlocks(auth: AuthContext) {
    const res = await this.db.query<UserMiniRow & { created_at: string | Date }>(
      `SELECT b.id AS edge_id, b.created_at, u.id, u.username, u.full_name, u.avatar_media_id, u.account_visibility
       FROM blocks b JOIN users u ON u.id = b.blocked_user_id
       WHERE b.blocker_user_id = $1
       ORDER BY b.id DESC
       LIMIT 500`,
      [auth.userId],
    );
    return res.rows.map((r) => ({ blockedAt: new Date(r.created_at).toISOString(), user: toMini(r) }));
  }

  // ---------------------------------------------------------------------------
  // Lifecycle integration (called by Identity during PII anonymization)
  // ---------------------------------------------------------------------------

  async purgeUserGraph(userId: string, tx: DbExecutor): Promise<void> {
    await tx.query(`DELETE FROM friendships WHERE user_one_id = $1::bigint OR user_two_id = $1::bigint`, [userId]);
    await tx.query(`DELETE FROM follows WHERE follower_user_id = $1::bigint OR followed_user_id = $1::bigint`, [userId]);
    await tx.query(`DELETE FROM friend_requests WHERE sender_user_id = $1::bigint OR receiver_user_id = $1::bigint`, [userId]);
    await tx.query(`DELETE FROM blocks WHERE blocker_user_id = $1::bigint OR blocked_user_id = $1::bigint`, [userId]);
    await tx.query(`DELETE FROM user_privacy_settings WHERE user_id = $1::bigint`, [userId]);
  }
}
