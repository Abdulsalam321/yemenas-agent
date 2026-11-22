import { Inject, Injectable } from '@nestjs/common';
import {
  REALTIME_EVENT_TYPES,
  RealtimeGroupMembershipUpdatedPayload,
  RealtimeGroupPostApprovedPayload,
  RealtimeGroupPostCreatedPayload,
  RealtimeGroupPostPendingPayload,
} from '@yamna/shared';
import { DatabaseService } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { AuthContext } from '../../kernel/request-context';
import { normalizeArabic } from '../../kernel/text';
import { AuthorizationService } from '../authorization/authorization.service';
import { RebacService, VISIBLE_STATUSES_SQL } from '../authorization/rebac.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NOTIFICATION_TYPES } from '../notifications/notification-types';
import { DomainEventBus } from '../realtime/domain-event-bus.service';

export interface GroupSummary {
  id: string;
  name: string;
  description: string | null;
  privacyType: 'public' | 'private';
  requirePostApproval: boolean;
  status: string;
  membersCount: number;
  viewerMembershipStatus: string | null;
  viewerRole: string | null;
  createdAt: string;
}

export interface PageSummary {
  id: string;
  pageName: string;
  slug: string;
  description: string | null;
  category: string | null;
  status: string;
  followersCount: number;
  viewerIsFollowing: boolean;
  viewerAdminRole: string | null;
  createdAt: string;
}

@Injectable()
export class CommunitiesService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
    @Inject(RebacService) private readonly rebac: RebacService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(DomainEventBus) private readonly eventBus: DomainEventBus,
  ) {}

  // ===========================================================================
  // GROUPS (BR-GRP-01..04)
  // ===========================================================================

  async createGroup(
    auth: AuthContext,
    input: { name: string; description?: string; privacyType: 'public' | 'private'; requirePostApproval: boolean },
  ): Promise<GroupSummary> {
    this.authz.assertAccountCanPerform(auth, 'write');

    const groupId = await this.db.transaction(async (tx) => {
      const ins = await tx.query<{ id: string | number }>(
        `INSERT INTO groups (created_by, name, name_normalized_ar, description, privacy_type, require_post_approval, members_count)
         VALUES ($1, $2, $3, $4, $5, $6, 1)
         RETURNING id`,
        [
          auth.userId,
          input.name,
          normalizeArabic(input.name),
          input.description ?? null,
          input.privacyType,
          input.requirePostApproval,
        ],
      );
      const gid = String(ins.rows[0].id);
      await tx.query(
        `INSERT INTO group_memberships (group_id, user_id, membership_status, member_role, decided_at, decided_by)
         VALUES ($1, $2, 'active', 'admin', NOW(), $2)`,
        [gid, auth.userId],
      );
      return gid;
    });

    return this.getGroup(auth, groupId);
  }

  async listGroups(auth: AuthContext, queryText?: string): Promise<GroupSummary[]> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const params: unknown[] = [auth.userId];
    let filterSql = '';
    if (queryText && queryText.trim().length > 0) {
      params.push(`%${normalizeArabic(queryText)}%`);
      filterSql = `AND g.name_normalized_ar LIKE $2`;
    }

    const res = await this.db.query<{
      id: string | number;
      name: string;
      description: string | null;
      privacy_type: 'public' | 'private';
      require_post_approval: boolean;
      status: string;
      members_count: number;
      created_at: string | Date;
      membership_status: string | null;
      member_role: string | null;
    }>(
      `SELECT g.id, g.name, g.description, g.privacy_type, g.require_post_approval,
              g.status, g.members_count, g.created_at,
              gm.membership_status, gm.member_role
       FROM groups g
       LEFT JOIN group_memberships gm ON gm.group_id = g.id AND gm.user_id = $1::bigint
       WHERE g.status = 'active' ${filterSql}
       ORDER BY g.id DESC
       LIMIT 50`,
      params,
    );

    return res.rows.map((r) => ({
      id: String(r.id),
      name: r.name,
      description: r.description,
      privacyType: r.privacy_type,
      requirePostApproval: Boolean(r.require_post_approval),
      status: r.status,
      membersCount: r.members_count,
      viewerMembershipStatus: r.membership_status ?? null,
      viewerRole: r.membership_status === 'active' ? r.member_role : null,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async getGroup(auth: AuthContext, groupId: string): Promise<GroupSummary> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const res = await this.db.query<{
      id: string | number;
      name: string;
      description: string | null;
      privacy_type: 'public' | 'private';
      require_post_approval: boolean;
      status: string;
      members_count: number;
      created_at: string | Date;
      membership_status: string | null;
      member_role: string | null;
    }>(
      `SELECT g.id, g.name, g.description, g.privacy_type, g.require_post_approval,
              g.status, g.members_count, g.created_at,
              gm.membership_status, gm.member_role
       FROM groups g
       LEFT JOIN group_memberships gm ON gm.group_id = g.id AND gm.user_id = $2::bigint
       WHERE g.id = $1::bigint`,
      [groupId, auth.userId],
    );
    if (res.rows.length === 0 || res.rows[0].status === 'suspended') {
      throw Errors.notFound('Group not found.', 'المجموعة غير موجودة.');
    }
    const r = res.rows[0];
    return {
      id: String(r.id),
      name: r.name,
      description: r.description,
      privacyType: r.privacy_type,
      requirePostApproval: Boolean(r.require_post_approval),
      status: r.status,
      membersCount: r.members_count,
      viewerMembershipStatus: r.membership_status ?? null,
      viewerRole: r.membership_status === 'active' ? r.member_role : null,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async joinGroup(auth: AuthContext, groupId: string) {
    this.authz.assertAccountCanPerform(auth, 'write');

    return this.db.transaction(async (tx) => {
      const gRes = await tx.query<{ id: string | number; privacy_type: 'public' | 'private'; status: string }>(
        `SELECT id, privacy_type, status FROM groups WHERE id = $1 FOR UPDATE`,
        [groupId],
      );
      if (gRes.rows.length === 0 || gRes.rows[0].status !== 'active') {
        throw Errors.notFound('Group not found.', 'المجموعة غير موجودة.');
      }
      const group = gRes.rows[0];

      const existing = await tx.query<{ membership_status: string }>(
        `SELECT membership_status FROM group_memberships WHERE group_id = $1 AND user_id = $2`,
        [groupId, auth.userId],
      );
      if (existing.rows.length > 0) {
        const st = existing.rows[0].membership_status;
        if (st === 'banned') {
          throw Errors.forbidden('GROUP_MEMBER_BANNED', 'You are banned from this group.', 'تم حظرك من هذه المجموعة.');
        }
        if (st === 'active') {
          throw Errors.conflict('ALREADY_GROUP_MEMBER', 'You are already a member of this group.', 'أنت عضو في هذه المجموعة بالفعل.');
        }
        if (st === 'pending') {
          throw Errors.conflict('GROUP_JOIN_PENDING', 'Your join request is already pending.', 'طلب انضمامك قيد المراجعة بالفعل.');
        }
      }

      const nextStatus = group.privacy_type === 'public' ? 'active' : 'pending';
      const decidedAt = nextStatus === 'active' ? new Date().toISOString() : null;

      await tx.query(
        `INSERT INTO group_memberships (group_id, user_id, membership_status, member_role, requested_at, decided_at)
         VALUES ($1, $2, $3, 'member', NOW(), $4)
         ON CONFLICT (group_id, user_id) DO UPDATE SET
           membership_status = EXCLUDED.membership_status,
           member_role = 'member',
           requested_at = NOW(),
           decided_at = EXCLUDED.decided_at`,
        [groupId, auth.userId, nextStatus, decidedAt],
      );

      if (nextStatus === 'active') {
        await tx.query(`UPDATE groups SET members_count = members_count + 1 WHERE id = $1`, [groupId]);
        await this.eventBus.publishAfterCommit<
          'group.membership.updated',
          RealtimeGroupMembershipUpdatedPayload
        >(
          tx,
          { rooms: [DomainEventBus.groupRoom(groupId)] },
          {
            type: REALTIME_EVENT_TYPES.GROUP_MEMBERSHIP_UPDATED,
            entityId: groupId,
            actorId: auth.userId,
            payload: {
              groupId,
              userId: auth.userId,
              membershipStatus: 'active',
              memberRole: 'member',
              action: 'joined',
            },
          },
        );
      }

      return { groupId, membershipStatus: nextStatus };
    });
  }

  async leaveGroup(auth: AuthContext, groupId: string) {
    this.authz.assertAccountCanPerform(auth, 'safety');

    return this.db.transaction(async (tx) => {
      const memRes = await tx.query<{ membership_status: string; member_role: string }>(
        `SELECT membership_status, member_role FROM group_memberships WHERE group_id = $1 AND user_id = $2 FOR UPDATE`,
        [groupId, auth.userId],
      );
      if (memRes.rows.length === 0) {
        throw Errors.notFound('You are not a member of this group.', 'لست عضوًا في هذه المجموعة.');
      }

      const mem = memRes.rows[0];
      // BR-GRP-03: Last active admin CANNOT leave before appointing another admin
      if (mem.membership_status === 'active' && mem.member_role === 'admin') {
        const cnt = await tx.query<{ cnt: string | number }>(
          `SELECT COUNT(*) AS cnt FROM group_memberships
           WHERE group_id = $1 AND membership_status = 'active' AND member_role = 'admin'`,
          [groupId],
        );
        if (Number(cnt.rows[0].cnt) <= 1) {
          throw Errors.conflict(
            'LAST_GROUP_ADMIN_PROTECTED',
            'The last group admin cannot leave before assigning another admin.',
            'لا يمكن لآخر مدير للمجموعة مغادرتها قبل تعيين مدير بديل.',
          );
        }
      }

      await tx.query(`DELETE FROM group_memberships WHERE group_id = $1 AND user_id = $2`, [groupId, auth.userId]);
      if (mem.membership_status === 'active') {
        await tx.query(`UPDATE groups SET members_count = GREATEST(members_count - 1, 0) WHERE id = $1`, [groupId]);
        await this.eventBus.evictRoomsAfterCommit(tx, {
          kind: 'group_member_revoked',
          groupId,
          userId: auth.userId,
          rooms: ['group', 'mods'],
          reason: 'GROUP_LEFT',
        });
        await this.eventBus.publishAfterCommit<
          'group.membership.updated',
          RealtimeGroupMembershipUpdatedPayload
        >(
          tx,
          { rooms: [DomainEventBus.groupRoom(groupId)] },
          {
            type: REALTIME_EVENT_TYPES.GROUP_MEMBERSHIP_UPDATED,
            entityId: groupId,
            actorId: auth.userId,
            payload: {
              groupId,
              userId: auth.userId,
              membershipStatus: 'left',
              memberRole: mem.member_role,
              action: 'left',
            },
          },
        );
      }

      return { left: true, groupId };
    });
  }

  private async assertGroupRole(groupId: string, userId: string, allowedRoles: ('admin' | 'moderator' | 'member')[]) {
    const res = await this.db.query<{ membership_status: string; member_role: string }>(
      `SELECT membership_status, member_role FROM group_memberships WHERE group_id = $1 AND user_id = $2`,
      [groupId, userId],
    );
    if (res.rows.length === 0 || res.rows[0].membership_status !== 'active') {
      throw Errors.forbidden('GROUP_MEMBERSHIP_REQUIRED', 'Active group membership is required.', 'يلزم أن تكون عضوًا نشطًا في المجموعة.');
    }
    if (!allowedRoles.includes(res.rows[0].member_role as 'admin' | 'moderator' | 'member')) {
      throw Errors.forbidden(
        'GROUP_ROLE_FORBIDDEN',
        'Insufficient role inside this group.',
        'ليست لديك الصلاحية الكافية داخل هذه المجموعة.',
      );
    }
    return res.rows[0].member_role;
  }

  async listGroupMembers(auth: AuthContext, groupId: string, statusFilter: 'active' | 'pending' = 'active') {
    this.authz.assertAccountCanPerform(auth, 'read');
    const group = await this.getGroup(auth, groupId);

    if (statusFilter === 'pending') {
      await this.assertGroupRole(groupId, auth.userId, ['admin', 'moderator']);
    } else if (group.privacyType === 'private' && group.viewerMembershipStatus !== 'active') {
      throw Errors.forbidden(
        'GROUP_PRIVATE_MEMBERS_ONLY',
        'Only active members can view members of a private group.',
        'يحق لأعضاء المجموعة الخاصة فقط الاطلاع على قائمة الأعضاء.',
      );
    }

    const res = await this.db.query<{
      user_id: string | number;
      username: string;
      full_name: string;
      member_role: string;
      membership_status: string;
      requested_at: string | Date;
    }>(
      `SELECT gm.user_id, u.username, u.full_name, gm.member_role, gm.membership_status, gm.requested_at
       FROM group_memberships gm
       JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id = $1::bigint
         AND gm.membership_status = $2
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('gm.user_id', '$3::bigint')}
       ORDER BY gm.id DESC
       LIMIT 100`,
      [groupId, statusFilter, auth.userId],
    );

    return res.rows.map((r) => ({
      userId: String(r.user_id),
      username: r.username,
      fullName: r.full_name,
      memberRole: r.member_role,
      membershipStatus: r.membership_status,
      requestedAt: new Date(r.requested_at).toISOString(),
    }));
  }

  async decideJoinRequest(auth: AuthContext, groupId: string, targetUserId: string, decision: 'approve' | 'reject') {
    this.authz.assertAccountCanPerform(auth, 'write');
    await this.assertGroupRole(groupId, auth.userId, ['admin', 'moderator']);

    const outcome = await this.db.transaction(async (tx) => {
      const gRes = await tx.query<{ name: string }>(`SELECT name FROM groups WHERE id = $1`, [groupId]);
      const nextStatus = decision === 'approve' ? 'active' : 'rejected';
      const upd = await tx.query(
        `UPDATE group_memberships
         SET membership_status = $3, decided_at = NOW(), decided_by = $4
         WHERE group_id = $1 AND user_id = $2 AND membership_status = 'pending'
         RETURNING id`,
        [groupId, targetUserId, nextStatus, auth.userId],
      );
      if (upd.rows.length === 0) {
        throw Errors.notFound('Pending join request not found.', 'طلب الانضمام المعلّق غير موجود.');
      }
      if (decision === 'approve') {
        await tx.query(`UPDATE groups SET members_count = members_count + 1 WHERE id = $1`, [groupId]);
        await this.notifications.emit(
          {
            recipientUserId: targetUserId,
            actorUserId: auth.userId,
            notificationType: NOTIFICATION_TYPES.GROUP_JOIN_APPROVED,
            category: 'groups',
            payload: { groupId, groupName: gRes.rows[0]?.name ?? '' },
          },
          tx,
        );
      }

      await this.eventBus.publishAfterCommit<
        'group.membership.updated',
        RealtimeGroupMembershipUpdatedPayload
      >(
        tx,
        { rooms: [DomainEventBus.groupRoom(groupId)] },
        {
          type: REALTIME_EVENT_TYPES.GROUP_MEMBERSHIP_UPDATED,
          entityId: groupId,
          actorId: auth.userId,
          payload: {
            groupId,
            userId: targetUserId,
            membershipStatus: nextStatus,
            memberRole: decision === 'approve' ? 'member' : null,
            action: decision === 'approve' ? 'approved' : 'rejected',
          },
        },
      );

      return { groupName: gRes.rows[0]?.name ?? '', nextStatus };
    });

    return { groupId, userId: targetUserId, membershipStatus: outcome.nextStatus };
  }

  async updateGroupMemberRole(
    auth: AuthContext,
    groupId: string,
    targetUserId: string,
    memberRole: 'member' | 'moderator' | 'admin',
  ) {
    this.authz.assertAccountCanPerform(auth, 'write');
    await this.assertGroupRole(groupId, auth.userId, ['admin']);

    return this.db.transaction(async (tx) => {
      const cur = await tx.query<{ member_role: string; membership_status: string }>(
        `SELECT member_role, membership_status FROM group_memberships WHERE group_id = $1 AND user_id = $2 FOR UPDATE`,
        [groupId, targetUserId],
      );
      if (cur.rows.length === 0 || cur.rows[0].membership_status !== 'active') {
        throw Errors.notFound('Active group member not found.', 'العضو النشط غير موجود في المجموعة.');
      }
      if (cur.rows[0].member_role === 'admin' && memberRole !== 'admin') {
        const cnt = await tx.query<{ cnt: string | number }>(
          `SELECT COUNT(*) AS cnt FROM group_memberships
           WHERE group_id = $1 AND membership_status = 'active' AND member_role = 'admin'`,
          [groupId],
        );
        if (Number(cnt.rows[0].cnt) <= 1) {
          throw Errors.conflict(
            'LAST_GROUP_ADMIN_PROTECTED',
            'Cannot demote the last active admin of the group.',
            'لا يمكن تخفيض رتبة آخر مدير نشط للمجموعة.',
          );
        }
      }
      await tx.query(`UPDATE group_memberships SET member_role = $3 WHERE group_id = $1 AND user_id = $2`, [
        groupId,
        targetUserId,
        memberRole,
      ]);

      // Immediately evict demoted moderators/admins from group:{groupId}:mods after COMMIT
      if (memberRole === 'member' && ['admin', 'moderator'].includes(cur.rows[0].member_role)) {
        await this.eventBus.evictRoomsAfterCommit(tx, {
          kind: 'group_member_revoked',
          groupId,
          userId: targetUserId,
          rooms: ['mods'],
          reason: 'MOD_ROLE_REVOKED',
        });
      }

      await this.eventBus.publishAfterCommit<
        'group.membership.updated',
        RealtimeGroupMembershipUpdatedPayload
      >(
        tx,
        { rooms: [DomainEventBus.groupRoom(groupId)] },
        {
          type: REALTIME_EVENT_TYPES.GROUP_MEMBERSHIP_UPDATED,
          entityId: groupId,
          actorId: auth.userId,
          payload: {
            groupId,
            userId: targetUserId,
            membershipStatus: 'active',
            memberRole,
            action: 'role_changed',
          },
        },
      );

      return { groupId, userId: targetUserId, memberRole };
    });
  }

  async createGroupPost(
    auth: AuthContext,
    groupId: string,
    input: { bodyText: string; mediaAssetIds: string[] },
  ) {
    this.authz.assertAccountCanPerform(auth, 'write');
    const role = await this.assertGroupRole(groupId, auth.userId, ['admin', 'moderator', 'member']);
    const group = await this.getGroup(auth, groupId);

    const status = group.requirePostApproval && role === 'member' ? 'pending_group_approval' : 'published';
    const postType = input.mediaAssetIds.length > 0 ? 'media' : 'text';

    const ins = await this.db.transaction(async (tx) => {
      const pRes = await tx.query<{ id: string | number; created_at: string | Date }>(
        `INSERT INTO posts (author_user_id, group_id, body_text, body_normalized_ar, post_type, audience, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, created_at`,
        [
          auth.userId,
          groupId,
          input.bodyText,
          normalizeArabic(input.bodyText),
          postType,
          group.privacyType === 'private' ? 'friends' : 'public',
          status,
        ],
      );
      const pid = String(pRes.rows[0].id);
      for (let i = 0; i < input.mediaAssetIds.length; i++) {
        await tx.query(`INSERT INTO post_media (post_id, media_asset_id, sort_order) VALUES ($1, $2, $3)`, [
          pid,
          input.mediaAssetIds[i],
          i,
        ]);
      }

      const author = await this.rebac.findUserById(auth.userId, tx);
      const authorUsername = author?.username ?? '';

      if (status === 'published') {
        await this.eventBus.publishAfterCommit<
          'group.post.created',
          RealtimeGroupPostCreatedPayload
        >(
          tx,
          { rooms: [DomainEventBus.groupRoom(groupId)] },
          {
            type: REALTIME_EVENT_TYPES.GROUP_POST_CREATED,
            entityId: pid,
            actorId: auth.userId,
            payload: {
              groupId,
              postId: pid,
              authorId: auth.userId,
              authorUsername,
              bodyText: input.bodyText ?? null,
              status: 'published',
              createdAt: new Date(pRes.rows[0].created_at).toISOString(),
            },
          },
        );
      } else {
        // Moderator-only queue notification
        await this.eventBus.publishAfterCommit<
          'group.post.pending',
          RealtimeGroupPostPendingPayload
        >(
          tx,
          { rooms: [DomainEventBus.groupModsRoom(groupId)] },
          {
            type: REALTIME_EVENT_TYPES.GROUP_POST_PENDING,
            entityId: pid,
            actorId: auth.userId,
            payload: {
              groupId,
              postId: pid,
              authorId: auth.userId,
              authorUsername,
              bodyText: input.bodyText ?? null,
              createdAt: new Date(pRes.rows[0].created_at).toISOString(),
            },
          },
        );
      }

      return { id: pid, createdAt: new Date(pRes.rows[0].created_at).toISOString() };
    });

    return { id: ins.id, groupId, bodyText: input.bodyText, status, createdAt: ins.createdAt };
  }

  async approveGroupPost(auth: AuthContext, groupId: string, postId: string) {
    this.authz.assertAccountCanPerform(auth, 'write');
    await this.assertGroupRole(groupId, auth.userId, ['admin', 'moderator']);

    const upd = await this.db.transaction(async (tx) => {
      const res = await tx.query(
        `UPDATE posts SET status = 'published', updated_at = NOW()
         WHERE id = $1 AND group_id = $2 AND status = 'pending_group_approval'
         RETURNING id`,
        [postId, groupId],
      );
      if (res.rows.length === 0) {
        throw Errors.notFound('Pending group post not found.', 'المنشور المعلّق في المجموعة غير موجود.');
      }

      await this.eventBus.publishAfterCommit<
        'group.post.approved',
        RealtimeGroupPostApprovedPayload
      >(
        tx,
        { rooms: [DomainEventBus.groupRoom(groupId)] },
        {
          type: REALTIME_EVENT_TYPES.GROUP_POST_APPROVED,
          entityId: postId,
          actorId: auth.userId,
          payload: {
            groupId,
            postId,
            approverId: auth.userId,
            status: 'published',
          },
        },
      );

      return res.rows[0];
    });

    return { approved: true, postId, status: 'published' };
  }

  async listGroupPosts(
    auth: AuthContext,
    groupId: string,
    sinceId: string | null = null,
  ) {
    this.authz.assertAccountCanPerform(auth, 'read');
    const group = await this.getGroup(auth, groupId);
    if (group.privacyType === 'private' && group.viewerMembershipStatus !== 'active') {
      throw Errors.forbidden(
        'GROUP_PRIVATE_MEMBERS_ONLY',
        'Only active members can view posts in a private group.',
        'منشورات المجموعة الخاصة متاحة للأعضاء النشطين فقط.',
      );
    }

    const canSeePending = group.viewerRole === 'admin' || group.viewerRole === 'moderator';
    const statusClause = canSeePending ? `p.status IN ('published', 'pending_group_approval')` : `p.status = 'published'`;
    const orderAndLimitSql = sinceId
      ? `AND p.id > $3::bigint ORDER BY p.id ASC LIMIT 50`
      : `AND ($3::bigint IS NULL) ORDER BY p.id DESC LIMIT 30`;

    const res = await this.db.query<{
      id: string | number;
      author_user_id: string | number;
      username: string;
      full_name: string;
      body_text: string | null;
      status: string;
      comments_count: number;
      reactions_count: number;
      created_at: string | Date;
    }>(
      `SELECT p.id, p.author_user_id, u.username, u.full_name, p.body_text, p.status,
              p.comments_count, p.reactions_count, p.created_at
       FROM posts p
       JOIN users u ON u.id = p.author_user_id
       WHERE p.group_id = $1::bigint
         AND ${statusClause}
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('p.author_user_id', '$2::bigint')}
         ${orderAndLimitSql}`,
      [groupId, auth.userId, sinceId],
    );

    return res.rows.map((r) => ({
      id: String(r.id),
      groupId,
      author: { id: String(r.author_user_id), username: r.username, fullName: r.full_name },
      bodyText: r.body_text,
      status: r.status,
      commentsCount: r.comments_count,
      reactionsCount: r.reactions_count,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  // ===========================================================================
  // PAGES (BR-PAG-01..03)
  // ===========================================================================

  async createPage(
    auth: AuthContext,
    input: { pageName: string; slug: string; description?: string; category?: string },
  ): Promise<PageSummary> {
    this.authz.assertAccountCanPerform(auth, 'write');

    const slugLower = input.slug.toLowerCase();
    const dup = await this.db.query(`SELECT 1 FROM pages WHERE LOWER(slug) = $1`, [slugLower]);
    if (dup.rows.length > 0) {
      throw Errors.conflict('PAGE_SLUG_TAKEN', 'Page slug is already in use.', 'المعرّف المختصر للصفحة مستخدم مسبقًا.');
    }

    await this.db.transaction(async (tx) => {
      const ins = await tx.query<{ id: string | number }>(
        `INSERT INTO pages (created_by, page_name, page_name_normalized_ar, slug, description, category)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [auth.userId, input.pageName, normalizeArabic(input.pageName), slugLower, input.description ?? null, input.category ?? null],
      );
      await tx.query(
        `INSERT INTO page_admins (page_id, user_id, admin_role, assigned_by) VALUES ($1, $2, 'owner', $2)`,
        [ins.rows[0].id, auth.userId],
      );
    });

    return this.getPageBySlug(auth, slugLower);
  }

  async listPages(auth: AuthContext, queryText?: string): Promise<PageSummary[]> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const params: unknown[] = [auth.userId];
    let filterSql = '';
    if (queryText && queryText.trim().length > 0) {
      params.push(`%${normalizeArabic(queryText)}%`);
      filterSql = `AND (p.page_name_normalized_ar LIKE $2 OR LOWER(p.slug) LIKE $2)`;
    }

    const res = await this.db.query<{
      id: string | number;
      page_name: string;
      slug: string;
      description: string | null;
      category: string | null;
      status: string;
      followers_count: number;
      created_at: string | Date;
      is_following: boolean;
      admin_role: string | null;
    }>(
      `SELECT p.id, p.page_name, p.slug, p.description, p.category, p.status, p.followers_count, p.created_at,
              EXISTS (SELECT 1 FROM page_followers pf WHERE pf.page_id = p.id AND pf.user_id = $1::bigint) AS is_following,
              (SELECT pa.admin_role FROM page_admins pa WHERE pa.page_id = p.id AND pa.user_id = $1::bigint) AS admin_role
       FROM pages p
       WHERE p.status = 'active' ${filterSql}
       ORDER BY p.id DESC
       LIMIT 50`,
      params,
    );

    return res.rows.map((r) => ({
      id: String(r.id),
      pageName: r.page_name,
      slug: r.slug,
      description: r.description,
      category: r.category,
      status: r.status,
      followersCount: r.followers_count,
      viewerIsFollowing: Boolean(r.is_following),
      viewerAdminRole: r.admin_role ?? null,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async getPageBySlug(auth: AuthContext, slug: string): Promise<PageSummary> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const res = await this.db.query<{
      id: string | number;
      page_name: string;
      slug: string;
      description: string | null;
      category: string | null;
      status: string;
      followers_count: number;
      created_at: string | Date;
      is_following: boolean;
      admin_role: string | null;
    }>(
      `SELECT p.id, p.page_name, p.slug, p.description, p.category, p.status, p.followers_count, p.created_at,
              EXISTS (SELECT 1 FROM page_followers pf WHERE pf.page_id = p.id AND pf.user_id = $2::bigint) AS is_following,
              (SELECT pa.admin_role FROM page_admins pa WHERE pa.page_id = p.id AND pa.user_id = $2::bigint) AS admin_role
       FROM pages p
       WHERE LOWER(p.slug) = LOWER($1) AND p.status = 'active'`,
      [slug, auth.userId],
    );
    if (res.rows.length === 0) throw Errors.notFound('Page not found.', 'الصفحة غير موجودة.');
    const r = res.rows[0];
    return {
      id: String(r.id),
      pageName: r.page_name,
      slug: r.slug,
      description: r.description,
      category: r.category,
      status: r.status,
      followersCount: r.followers_count,
      viewerIsFollowing: Boolean(r.is_following),
      viewerAdminRole: r.admin_role ?? null,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async followPage(auth: AuthContext, pageId: string) {
    this.authz.assertAccountCanPerform(auth, 'write');
    return this.db.transaction(async (tx) => {
      const pRes = await tx.query(`SELECT 1 FROM pages WHERE id = $1 AND status = 'active'`, [pageId]);
      if (pRes.rows.length === 0) throw Errors.notFound('Page not found.', 'الصفحة غير موجودة.');

      const ins = await tx.query(
        `INSERT INTO page_followers (page_id, user_id) VALUES ($1, $2)
         ON CONFLICT (page_id, user_id) DO NOTHING
         RETURNING id`,
        [pageId, auth.userId],
      );
      if (ins.rows.length > 0) {
        await tx.query(`UPDATE pages SET followers_count = followers_count + 1 WHERE id = $1`, [pageId]);
      }
      return { following: true, pageId };
    });
  }

  async unfollowPage(auth: AuthContext, pageId: string) {
    this.authz.assertAccountCanPerform(auth, 'safety');
    return this.db.transaction(async (tx) => {
      const del = await tx.query(
        `DELETE FROM page_followers WHERE page_id = $1 AND user_id = $2 RETURNING id`,
        [pageId, auth.userId],
      );
      if (del.rows.length > 0) {
        await tx.query(`UPDATE pages SET followers_count = GREATEST(followers_count - 1, 0) WHERE id = $1`, [pageId]);
      }
      return { following: false, pageId };
    });
  }

  private async assertPageRole(pageId: string, userId: string, allowed: ('owner' | 'editor' | 'moderator')[]) {
    const res = await this.db.query<{ admin_role: string }>(
      `SELECT admin_role FROM page_admins WHERE page_id = $1 AND user_id = $2`,
      [pageId, userId],
    );
    if (res.rows.length === 0 || !allowed.includes(res.rows[0].admin_role as 'owner' | 'editor' | 'moderator')) {
      throw Errors.forbidden('PAGE_ADMIN_FORBIDDEN', 'Insufficient role on this page.', 'ليست لديك صلاحية إدارة هذه الصفحة.');
    }
    return res.rows[0].admin_role;
  }

  async assignPageAdmin(
    auth: AuthContext,
    pageId: string,
    targetUserId: string,
    adminRole: 'owner' | 'editor' | 'moderator',
  ) {
    this.authz.assertAccountCanPerform(auth, 'write');
    await this.assertPageRole(pageId, auth.userId, ['owner']);

    const target = await this.rebac.findUserById(targetUserId);
    if (!target || !this.rebac.isVisibleStatus(target.accountStatus)) {
      throw Errors.userNotFound();
    }

    await this.db.query(
      `INSERT INTO page_admins (page_id, user_id, admin_role, assigned_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (page_id, user_id) DO UPDATE SET admin_role = EXCLUDED.admin_role`,
      [pageId, targetUserId, adminRole, auth.userId],
    );
    return { pageId, userId: targetUserId, adminRole };
  }

  async removePageAdmin(auth: AuthContext, pageId: string, targetUserId: string) {
    this.authz.assertAccountCanPerform(auth, 'write');
    await this.assertPageRole(pageId, auth.userId, ['owner']);

    return this.db.transaction(async (tx) => {
      const cur = await tx.query<{ admin_role: string }>(
        `SELECT admin_role FROM page_admins WHERE page_id = $1 AND user_id = $2 FOR UPDATE`,
        [pageId, targetUserId],
      );
      if (cur.rows.length === 0) throw Errors.notFound('Page admin not found.', 'مدير الصفحة غير موجود.');

      // BR-PAG-02: Page must ALWAYS retain at least one owner
      if (cur.rows[0].admin_role === 'owner') {
        const cnt = await tx.query<{ cnt: string | number }>(
          `SELECT COUNT(*) AS cnt FROM page_admins WHERE page_id = $1 AND admin_role = 'owner'`,
          [pageId],
        );
        if (Number(cnt.rows[0].cnt) <= 1) {
          throw Errors.conflict(
            'LAST_PAGE_OWNER_PROTECTED',
            'A page must retain at least one owner.',
            'يجب أن يبقى للصفحة مالك واحد على الأقل.',
          );
        }
      }
      await tx.query(`DELETE FROM page_admins WHERE page_id = $1 AND user_id = $2`, [pageId, targetUserId]);
      return { removed: true, pageId, userId: targetUserId };
    });
  }

  async createPagePost(auth: AuthContext, pageId: string, input: { bodyText: string; mediaAssetIds: string[] }) {
    this.authz.assertAccountCanPerform(auth, 'write');
    // BR-PAG-02: only owner or editor can publish on behalf of the page
    await this.assertPageRole(pageId, auth.userId, ['owner', 'editor']);

    const postType = input.mediaAssetIds.length > 0 ? 'media' : 'text';
    const ins = await this.db.transaction(async (tx) => {
      // BR-PAG-03: internal author_user_id stored for audit while post is attributed publicly to page
      const res = await tx.query<{ id: string | number; created_at: string | Date }>(
        `INSERT INTO posts (author_user_id, page_id, body_text, body_normalized_ar, post_type, audience, status)
         VALUES ($1, $2, $3, $4, $5, 'public', 'published')
         RETURNING id, created_at`,
        [auth.userId, pageId, input.bodyText, normalizeArabic(input.bodyText), postType],
      );
      const pid = String(res.rows[0].id);
      for (let i = 0; i < input.mediaAssetIds.length; i++) {
        await tx.query(`INSERT INTO post_media (post_id, media_asset_id, sort_order) VALUES ($1, $2, $3)`, [
          pid,
          input.mediaAssetIds[i],
          i,
        ]);
      }
      return { id: pid, createdAt: new Date(res.rows[0].created_at).toISOString() };
    });

    return { id: ins.id, pageId, bodyText: input.bodyText, createdAt: ins.createdAt };
  }

  async listPagePosts(auth: AuthContext, pageId: string) {
    this.authz.assertAccountCanPerform(auth, 'read');
    const pRes = await this.db.query<{ page_name: string; slug: string }>(
      `SELECT page_name, slug FROM pages WHERE id = $1 AND status = 'active'`,
      [pageId],
    );
    if (pRes.rows.length === 0) throw Errors.notFound('Page not found.', 'الصفحة غير موجودة.');

    const res = await this.db.query<{
      id: string | number;
      body_text: string | null;
      comments_count: number;
      reactions_count: number;
      created_at: string | Date;
    }>(
      `SELECT id, body_text, comments_count, reactions_count, created_at
       FROM posts
       WHERE page_id = $1::bigint AND status = 'published'
       ORDER BY id DESC
       LIMIT 30`,
      [pageId],
    );

    return res.rows.map((r) => ({
      id: String(r.id),
      pageId,
      pageName: pRes.rows[0].page_name,
      pageSlug: pRes.rows[0].slug,
      bodyText: r.body_text,
      commentsCount: r.comments_count,
      reactionsCount: r.reactions_count,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }
}
