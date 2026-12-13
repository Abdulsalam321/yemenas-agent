import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService, DbExecutor } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';

/** Account states whose owners are visible to other users. */
export const VISIBLE_ACCOUNT_STATUSES = ['active', 'restricted'] as const;
export const VISIBLE_STATUSES_SQL = `('active', 'restricted')`;

export type FriendRequestPolicy = 'everyone' | 'friends_of_friends' | 'no_one';
export type MessagePolicy = 'everyone' | 'friends_only' | 'message_requests';
export type FriendsListVisibility = 'public' | 'friends' | 'only_me';
export type PostAudience = 'public' | 'followers' | 'friends' | 'only_me';
export type LastSeenPolicy = 'friends' | 'nobody';
export type CallPolicy = 'friends_only' | 'accepted_chats' | 'no_one';

export interface PrivacySettings {
  whoCanSendFriendRequests: FriendRequestPolicy;
  whoCanMessage: MessagePolicy;
  whoCanSeeFriendsList: FriendsListVisibility;
  defaultPostAudience: PostAudience;
  showOnlinePresence: boolean;
  whoCanSeeLastSeen: LastSeenPolicy;
  sendReadReceipts: boolean;
  whoCanCall: CallPolicy;
}

/** Privacy-first defaults (BR-INV-03 + CHAT-DEC-05/09 Option A). Applied when a user has no stored row. */
export const DEFAULT_PRIVACY_SETTINGS: PrivacySettings = {
  whoCanSendFriendRequests: 'everyone',
  whoCanMessage: 'message_requests',
  whoCanSeeFriendsList: 'friends',
  defaultPostAudience: 'friends',
  showOnlinePresence: false,
  whoCanSeeLastSeen: 'nobody',
  sendReadReceipts: true,
  whoCanCall: 'friends_only',
};

export interface TargetUser {
  id: string;
  username: string;
  fullName: string;
  bio: string | null;
  avatarMediaId: string | null;
  coverMediaId: string | null;
  city: string | null;
  hometown: string | null;
  workTitle: string | null;
  education: string | null;
  relationshipStatus: string | null;
  profileCategory: string | null;
  websiteUrl: string | null;
  pinnedPostId: string | null;
  accountVisibility: 'public' | 'private';
  accountStatus: string;
  createdAt: string;
}

export type FollowState = 'none' | 'pending' | 'active';

export interface RelationshipSnapshot {
  isSelf: boolean;
  viewerBlockedTarget: boolean;
  targetBlockedViewer: boolean;
  isFriend: boolean;
  viewerFollowStatus: FollowState;
  targetFollowStatus: FollowState;
  friendRequest: { id: string; direction: 'outgoing' | 'incoming' } | null;
}

interface UserRow {
  id: string | number;
  username: string;
  full_name: string;
  bio: string | null;
  avatar_media_id: string | number | null;
  cover_media_id: string | number | null;
  city: string | null;
  hometown?: string | null;
  work_title: string | null;
  education?: string | null;
  relationship_status?: string | null;
  profile_category?: string | null;
  website_url: string | null;
  pinned_post_id?: string | number | null;
  account_visibility: 'public' | 'private';
  account_status: string;
  created_at: string | Date;
}

interface PrivacyRow {
  who_can_send_friend_requests: FriendRequestPolicy;
  who_can_message: MessagePolicy;
  who_can_see_friends_list: FriendsListVisibility;
  default_post_audience: PostAudience;
  show_online_presence: boolean;
  who_can_see_last_seen?: LastSeenPolicy;
  send_read_receipts?: boolean;
  who_can_call?: CallPolicy;
}

/**
 * Central ReBAC Resolver — Gate 2 (Bilateral Blocks) + Gate 5 (Relationship Visibility).
 * Read-only by design: every module that exposes user-related data must resolve
 * visibility through this service so privacy decisions live in exactly one place.
 */
@Injectable()
export class RebacService {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) { }

  isVisibleStatus(status: string): boolean {
    return (VISIBLE_ACCOUNT_STATUSES as readonly string[]).includes(status);
  }

  private mapUser(row: UserRow): TargetUser {
    return {
      id: String(row.id),
      username: row.username,
      fullName: row.full_name,
      bio: row.bio,
      avatarMediaId: row.avatar_media_id !== null && row.avatar_media_id !== undefined ? String(row.avatar_media_id) : null,
      coverMediaId: row.cover_media_id !== null && row.cover_media_id !== undefined ? String(row.cover_media_id) : null,
      city: row.city ?? null,
      hometown: row.hometown ?? null,
      workTitle: row.work_title ?? null,
      education: row.education ?? null,
      relationshipStatus: row.relationship_status ?? null,
      profileCategory: row.profile_category ?? null,
      websiteUrl: row.website_url ?? null,
      pinnedPostId: row.pinned_post_id !== null && row.pinned_post_id !== undefined ? String(row.pinned_post_id) : null,
      accountVisibility: row.account_visibility,
      accountStatus: row.account_status,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  async findUserByUsername(username: string, exec: DbExecutor = this.db): Promise<TargetUser | null> {
    const res = await exec.query<UserRow>(
      `SELECT id, username, full_name, bio, avatar_media_id, cover_media_id, city, hometown, work_title, education,
              relationship_status, profile_category, website_url, pinned_post_id,
              account_visibility, account_status, created_at
       FROM users WHERE LOWER(username) = LOWER($1)`,
      [username],
    );
    return res.rows.length > 0 ? this.mapUser(res.rows[0]) : null;
  }

  async findUserById(userId: string, exec: DbExecutor = this.db): Promise<TargetUser | null> {
    const res = await exec.query<UserRow>(
      `SELECT id, username, full_name, bio, avatar_media_id, cover_media_id, city, hometown, work_title, education,
              relationship_status, profile_category, website_url, pinned_post_id,
              account_visibility, account_status, created_at
       FROM users WHERE id = $1`,
      [userId],
    );
    return res.rows.length > 0 ? this.mapUser(res.rows[0]) : null;
  }

  async getPrivacySettings(userId: string, exec: DbExecutor = this.db): Promise<PrivacySettings> {
    const res = await exec.query<PrivacyRow>(
      `SELECT who_can_send_friend_requests, who_can_message, who_can_see_friends_list,
              default_post_audience, show_online_presence, who_can_see_last_seen, send_read_receipts, who_can_call
       FROM user_privacy_settings WHERE user_id = $1`,
      [userId],
    );
    if (res.rows.length === 0) return { ...DEFAULT_PRIVACY_SETTINGS };
    const r = res.rows[0];
    return {
      whoCanSendFriendRequests: r.who_can_send_friend_requests,
      whoCanMessage: r.who_can_message,
      whoCanSeeFriendsList: r.who_can_see_friends_list,
      defaultPostAudience: r.default_post_audience,
      showOnlinePresence: Boolean(r.show_online_presence),
      whoCanSeeLastSeen: r.who_can_see_last_seen === 'friends' ? 'friends' : 'nobody',
      sendReadReceipts: r.send_read_receipts !== undefined ? Boolean(r.send_read_receipts) : true,
      whoCanCall:
        r.who_can_call === 'accepted_chats' || r.who_can_call === 'no_one' ? r.who_can_call : 'friends_only',
    };
  }

  async getRelationship(viewerId: string, targetId: string, exec: DbExecutor = this.db): Promise<RelationshipSnapshot> {
    if (viewerId === targetId) {
      return {
        isSelf: true,
        viewerBlockedTarget: false,
        targetBlockedViewer: false,
        isFriend: false,
        viewerFollowStatus: 'none',
        targetFollowStatus: 'none',
        friendRequest: null,
      };
    }

    const res = await exec.query<{
      viewer_blocked: boolean;
      target_blocked: boolean;
      is_friend: boolean;
      viewer_follow: string | null;
      target_follow: string | null;
      req_id: string | number | null;
      req_sender: string | number | null;
    }>(
      `SELECT
         EXISTS (SELECT 1 FROM blocks WHERE blocker_user_id = $1::bigint AND blocked_user_id = $2::bigint) AS viewer_blocked,
         EXISTS (SELECT 1 FROM blocks WHERE blocker_user_id = $2::bigint AND blocked_user_id = $1::bigint) AS target_blocked,
         EXISTS (
           SELECT 1 FROM friendships
           WHERE user_one_id = LEAST($1::bigint, $2::bigint) AND user_two_id = GREATEST($1::bigint, $2::bigint)
         ) AS is_friend,
         (SELECT status FROM follows WHERE follower_user_id = $1::bigint AND followed_user_id = $2::bigint) AS viewer_follow,
         (SELECT status FROM follows WHERE follower_user_id = $2::bigint AND followed_user_id = $1::bigint) AS target_follow,
         fr.id AS req_id,
         fr.sender_user_id AS req_sender
       FROM (SELECT 1) AS anchor
       LEFT JOIN friend_requests fr
         ON fr.status = 'pending'
        AND LEAST(fr.sender_user_id, fr.receiver_user_id) = LEAST($1::bigint, $2::bigint)
        AND GREATEST(fr.sender_user_id, fr.receiver_user_id) = GREATEST($1::bigint, $2::bigint)`,
      [viewerId, targetId],
    );

    const r = res.rows[0];
    return {
      isSelf: false,
      viewerBlockedTarget: Boolean(r.viewer_blocked),
      targetBlockedViewer: Boolean(r.target_blocked),
      isFriend: Boolean(r.is_friend),
      viewerFollowStatus: (r.viewer_follow as FollowState | null) ?? 'none',
      targetFollowStatus: (r.target_follow as FollowState | null) ?? 'none',
      friendRequest:
        r.req_id !== null
          ? {
            id: String(r.req_id),
            direction: String(r.req_sender) === viewerId ? 'outgoing' : 'incoming',
          }
          : null,
    };
  }

  /**
   * Resolves the relationship and enforces existence + account-state + bilateral block gates.
   * Hidden targets always yield an indistinguishable 404 (no block / status disclosure).
   */
  async resolveVisibleTarget(
    viewerId: string,
    target: TargetUser | null,
    exec: DbExecutor = this.db,
  ): Promise<{ target: TargetUser; relationship: RelationshipSnapshot }> {
    if (!target) throw Errors.userNotFound();
    if (target.id === viewerId) {
      return { target, relationship: await this.getRelationship(viewerId, target.id, exec) };
    }
    if (!this.isVisibleStatus(target.accountStatus)) throw Errors.userNotFound();

    const relationship = await this.getRelationship(viewerId, target.id, exec);
    if (relationship.viewerBlockedTarget || relationship.targetBlockedViewer) {
      throw Errors.userNotFound();
    }
    return { target, relationship };
  }

  async isBlockedEitherWay(a: string, b: string, exec: DbExecutor = this.db): Promise<boolean> {
    const res = await exec.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM blocks
         WHERE (blocker_user_id = $1::bigint AND blocked_user_id = $2::bigint)
            OR (blocker_user_id = $2::bigint AND blocked_user_id = $1::bigint)
       ) AS blocked`,
      [a, b],
    );
    return Boolean(res.rows[0].blocked);
  }

  /**
   * Batched bilateral-block lookup for shared room fan-out (eliminates N+1 per-recipient SQL queries).
   * Returns the subset of `candidateIds` that have a block relationship (either direction) with `actorId`.
   */
  async findBlockedPeerIds(
    actorId: string,
    candidateIds: string[],
    exec: DbExecutor = this.db,
  ): Promise<Set<string>> {
    if (candidateIds.length === 0) return new Set();
    const res = await exec.query<{ peer_id: string | number }>(
      `SELECT DISTINCT
         CASE WHEN blocker_user_id = $1::bigint THEN blocked_user_id ELSE blocker_user_id END AS peer_id
       FROM blocks
       WHERE (blocker_user_id = $1::bigint AND blocked_user_id = ANY($2::bigint[]))
          OR (blocked_user_id = $1::bigint AND blocker_user_id = ANY($2::bigint[]))`,
      [actorId, candidateIds],
    );
    return new Set(res.rows.map((r) => String(r.peer_id)));
  }

  async countMutualFriends(a: string, b: string, exec: DbExecutor = this.db): Promise<number> {
    const res = await exec.query<{ cnt: string | number }>(
      `WITH fa AS (
         SELECT CASE WHEN user_one_id = $1::bigint THEN user_two_id ELSE user_one_id END AS fid
         FROM friendships WHERE user_one_id = $1::bigint OR user_two_id = $1::bigint
       ),
       fb AS (
         SELECT CASE WHEN user_one_id = $2::bigint THEN user_two_id ELSE user_one_id END AS fid
         FROM friendships WHERE user_one_id = $2::bigint OR user_two_id = $2::bigint
       )
       SELECT COUNT(*) AS cnt
       FROM fa
       JOIN fb ON fb.fid = fa.fid
       JOIN users u ON u.id = fa.fid
       WHERE u.account_status IN ${VISIBLE_STATUSES_SQL}`,
      [a, b],
    );
    return Number(res.rows[0].cnt);
  }

  /**
   * SQL predicate excluding any user that has a block relation (either direction) with the viewer.
   * Reused by every listing/search/feed query so blocked users never leak into results.
   */
  blockFilterSql(userIdColumn: string, viewerParam: string): string {
    return `NOT EXISTS (
      SELECT 1 FROM blocks bf
      WHERE (bf.blocker_user_id = ${viewerParam} AND bf.blocked_user_id = ${userIdColumn})
         OR (bf.blocker_user_id = ${userIdColumn} AND bf.blocked_user_id = ${viewerParam})
    )`;
  }

  /** Followers / following lists and (from R3) followers-audience content. */
  canViewConnections(target: TargetUser, rel: RelationshipSnapshot): boolean {
    return rel.isSelf || target.accountVisibility === 'public' || rel.isFriend || rel.viewerFollowStatus === 'active';
  }

  canViewFriendsList(rel: RelationshipSnapshot, privacy: PrivacySettings): boolean {
    if (rel.isSelf) return true;
    if (privacy.whoCanSeeFriendsList === 'public') return true;
    if (privacy.whoCanSeeFriendsList === 'friends') return rel.isFriend;
    return false;
  }

  async canSendFriendRequest(
    viewerId: string,
    targetId: string,
    rel: RelationshipSnapshot,
    privacy: PrivacySettings,
    exec: DbExecutor = this.db,
  ): Promise<boolean> {
    if (rel.isSelf || rel.isFriend || rel.friendRequest) return false;
    if (privacy.whoCanSendFriendRequests === 'everyone') return true;
    if (privacy.whoCanSendFriendRequests === 'no_one') return false;
    return (await this.countMutualFriends(viewerId, targetId, exec)) > 0;
  }

  /**
   * Central ReBAC Gate 5 for Post Visibility (BR-CNT-03, BR-CNT-09).
   * Fail-Closed: enforces post status, author visibility, bilateral blocks, private-account ceiling,
   * and per-post audience (public | followers | friends | only_me).
   */
  canViewPost(
    author: TargetUser,
    audience: PostAudience,
    status: string,
    rel: RelationshipSnapshot,
  ): boolean {
    if (status === 'deleted_by_author' || status === 'deleted_by_moderation') return false;
    if (rel.isSelf) {
      return status === 'published' || status === 'pending_moderation' || status === 'pending_group_approval';
    }
    if (status !== 'published') return false;
    if (!this.isVisibleStatus(author.accountStatus)) return false;
    if (rel.viewerBlockedTarget || rel.targetBlockedViewer) return false;

    if (audience === 'only_me') return false;
    if (audience === 'friends') return rel.isFriend;
    if (audience === 'followers') return rel.isFriend || rel.viewerFollowStatus === 'active';

    // BR-CNT-03: Private account caps even 'public' personal posts to approved followers & friends
    if (author.accountVisibility === 'private') {
      return rel.isFriend || rel.viewerFollowStatus === 'active';
    }
    return true;
  }

  /**
   * SQL predicate matching canViewPost() exactly for Feed & Profile Timeline queries.
   * Assumes post alias `p` and author alias `au`, with viewer id at `viewerParam`.
   */
  postVisibilitySql(postAlias: string, authorAlias: string, viewerParam: string): string {
    return `(
      ${postAlias}.status = 'published'
      AND (
        ${postAlias}.author_user_id = ${viewerParam}
        OR (
          ${authorAlias}.account_status IN ${VISIBLE_STATUSES_SQL}
          AND ${this.blockFilterSql(`${authorAlias}.id`, viewerParam)}
          AND (
            (
              ${postAlias}.audience = 'public'
              AND (
                ${authorAlias}.account_visibility = 'public'
                OR EXISTS (
                  SELECT 1 FROM friendships pf
                  WHERE pf.user_one_id = LEAST(${viewerParam}, ${authorAlias}.id)
                    AND pf.user_two_id = GREATEST(${viewerParam}, ${authorAlias}.id)
                )
                OR EXISTS (
                  SELECT 1 FROM follows pfo
                  WHERE pfo.follower_user_id = ${viewerParam}
                    AND pfo.followed_user_id = ${authorAlias}.id
                    AND pfo.status = 'active'
                )
              )
            )
            OR (
              ${postAlias}.audience = 'followers'
              AND (
                EXISTS (
                  SELECT 1 FROM friendships pf
                  WHERE pf.user_one_id = LEAST(${viewerParam}, ${authorAlias}.id)
                    AND pf.user_two_id = GREATEST(${viewerParam}, ${authorAlias}.id)
                )
                OR EXISTS (
                  SELECT 1 FROM follows pfo
                  WHERE pfo.follower_user_id = ${viewerParam}
                    AND pfo.followed_user_id = ${authorAlias}.id
                    AND pfo.status = 'active'
                )
              )
            )
            OR (
              ${postAlias}.audience = 'friends'
              AND EXISTS (
                SELECT 1 FROM friendships pf
                WHERE pf.user_one_id = LEAST(${viewerParam}, ${authorAlias}.id)
                  AND pf.user_two_id = GREATEST(${viewerParam}, ${authorAlias}.id)
              )
            )
          )
        )
      )
    )`;
  }

  /**
   * Discovers mutual friends eligible to exchange presence with `userId`.
   * Enforces:
   *  - Self MUST have opted in (`show_online_presence = TRUE`).
   *  - Friend MUST also have opted in (`show_online_presence = TRUE`).
   *  - Friend account status is visible (active / restricted).
   *  - Bilateral blocks strictly severed (neither party blocked the other).
   */
  async findEligiblePresenceRecipients(userId: string, exec: DbExecutor = this.db): Promise<string[]> {
    const res = await exec.query<{ friend_id: string | number }>(
      `SELECT CASE WHEN f.user_one_id = $1::bigint THEN f.user_two_id ELSE f.user_one_id END AS friend_id
       FROM friendships f
       JOIN user_privacy_settings p_self ON p_self.user_id = $1::bigint AND p_self.show_online_presence = TRUE
       JOIN user_privacy_settings p_friend ON p_friend.user_id = (CASE WHEN f.user_one_id = $1::bigint THEN f.user_two_id ELSE f.user_one_id END) AND p_friend.show_online_presence = TRUE
       JOIN users u ON u.id = (CASE WHEN f.user_one_id = $1::bigint THEN f.user_two_id ELSE f.user_one_id END)
       WHERE (f.user_one_id = $1::bigint OR f.user_two_id = $1::bigint)
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND NOT EXISTS (
           SELECT 1 FROM blocks b
           WHERE (b.blocker_user_id = $1::bigint AND b.blocked_user_id = u.id)
              OR (b.blocker_user_id = u.id AND b.blocked_user_id = $1::bigint)
         )`,
      [userId],
    );
    return res.rows.map((r) => String(r.friend_id));
  }

  /**
   * Finds non-blocked visible friends whose OWN `show_online_presence = TRUE`
   * regardless of `userId`'s current toggle value. Used when `userId` opts OUT
   * (`true -> false`) so those friends immediately receive an `offline` event.
   */
  async findOptedInFriends(userId: string, exec: DbExecutor = this.db): Promise<string[]> {
    const res = await exec.query<{ friend_id: string | number }>(
      `SELECT CASE WHEN f.user_one_id = $1::bigint THEN f.user_two_id ELSE f.user_one_id END AS friend_id
       FROM friendships f
       JOIN user_privacy_settings p_friend ON p_friend.user_id = (CASE WHEN f.user_one_id = $1::bigint THEN f.user_two_id ELSE f.user_one_id END) AND p_friend.show_online_presence = TRUE
       JOIN users u ON u.id = (CASE WHEN f.user_one_id = $1::bigint THEN f.user_two_id ELSE f.user_one_id END)
       WHERE (f.user_one_id = $1::bigint OR f.user_two_id = $1::bigint)
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND NOT EXISTS (
           SELECT 1 FROM blocks b
           WHERE (b.blocker_user_id = $1::bigint AND b.blocked_user_id = u.id)
              OR (b.blocker_user_id = u.id AND b.blocked_user_id = $1::bigint)
         )`,
      [userId],
    );
    return res.rows.map((r) => String(r.friend_id));
  }
}
