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

export interface GroupRuleDto {
  id: string;
  title: string;
  description: string | null;
  sortOrder: number;
}

export interface GroupManagedByDto {
  id: string;
  username: string;
  fullName: string;
  avatarMediaId: string | null;
}

export interface GroupSummary {
  id: string;
  name: string;
  description: string | null;
  coverMediaId: string | null;
  category: string | null;
  locationText: string | null;
  privacyType: 'public' | 'private';
  visibility: 'visible' | 'hidden';
  requirePostApproval: boolean;
  allowAnonymousPosts: boolean;
  status: string;
  membersCount: number;
  postsCount: number;
  postsLastWeekCount: number;
  pendingRequestsCount: number;
  pendingPostsCount: number;
  viewerMembershipStatus: string | null;
  viewerRole: string | null;
  managedBy: GroupManagedByDto | null;
  memberAvatars: Array<{ id: string; fullName: string; username: string; avatarMediaId: string | null }>;
  rules: GroupRuleDto[];
  createdAt: string;
}

export interface GroupPostPollOptionDto {
  id: string;
  text: string;
  votesCount: number;
  viewerVoted: boolean;
}

export interface GroupPostPollDto {
  id: string;
  question: string;
  allowMultiple: boolean;
  totalVotes: number;
  options: GroupPostPollOptionDto[];
}

export interface GroupPostMediaDto {
  id: string;
  mediaType: 'image' | 'video';
  mimeType: string;
  fileSizeBytes: number;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  exifStripped: boolean;
  url: string;
}

export interface GroupPostDto {
  id: string;
  groupId: string;
  groupName: string;
  groupPrivacy: 'public' | 'private';
  author: {
    id: string;
    username: string;
    fullName: string;
    avatarMediaId: string | null;
    accountVisibility: 'public' | 'private';
  };
  bodyText: string | null;
  postType: 'text' | 'media' | 'share';
  audience: 'public' | 'followers' | 'friends' | 'only_me';
  status: string;
  isEdited: boolean;
  isPinned: boolean;
  pinnedAt: string | null;
  isAnonymous: boolean;
  isSaved: boolean;
  commentsCount: number;
  reactionsCount: number;
  sharesCount: number;
  reactionBreakdown: Record<'like' | 'love' | 'haha' | 'wow' | 'sad' | 'angry', number>;
  viewerReaction: 'like' | 'love' | 'haha' | 'wow' | 'sad' | 'angry' | null;
  media: GroupPostMediaDto[];
  poll: GroupPostPollDto | null;
  sharedPost: null;
  canEdit: boolean;
  canDelete: boolean;
  canShare: boolean;
  canPin: boolean;
  createdAt: string;
}

export interface GroupMediaGalleryItemDto extends GroupPostMediaDto {
  postId: string;
  authorName: string;
  createdAt: string;
}

export interface GroupEventDto {
  id: string;
  groupId: string;
  title: string;
  description: string | null;
  locationText: string;
  startsAt: string;
  category: string;
  attendeesCount: number;
  viewerRsvp: 'going' | 'interested' | null;
  creator: { id: string; username: string; fullName: string; avatarMediaId: string | null };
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
    input: {
      name: string;
      description?: string;
      privacyType: 'public' | 'private';
      visibility?: 'visible' | 'hidden';
      category?: string;
      locationText?: string;
      coverMediaId?: string | null;
      requirePostApproval: boolean;
      allowAnonymousPosts?: boolean;
    },
  ): Promise<GroupSummary> {
    this.authz.assertAccountCanPerform(auth, 'write');

    const groupId = await this.db.transaction(async (tx) => {
      const ins = await tx.query<{ id: string | number }>(
        `INSERT INTO groups (
           created_by, name, name_normalized_ar, description,
           cover_media_id, category, location_text, visibility,
           privacy_type, require_post_approval, allow_anonymous_posts, members_count
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1)
         RETURNING id`,
        [
          auth.userId,
          input.name,
          normalizeArabic(input.name),
          input.description ?? null,
          input.coverMediaId ?? null,
          input.category ?? null,
          input.locationText ?? null,
          input.visibility ?? 'visible',
          input.privacyType,
          input.requirePostApproval,
          input.allowAnonymousPosts ?? true,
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

  async updateGroup(
    auth: AuthContext,
    groupId: string,
    patch: {
      name?: string;
      description?: string | null;
      privacyType?: 'public' | 'private';
      visibility?: 'visible' | 'hidden';
      category?: string | null;
      locationText?: string | null;
      coverMediaId?: string | null;
      requirePostApproval?: boolean;
      allowAnonymousPosts?: boolean;
    },
  ): Promise<GroupSummary> {
    this.authz.assertAccountCanPerform(auth, 'write');
    await this.assertGroupRole(groupId, auth.userId, ['admin']);

    const sets: string[] = ['updated_at = NOW()'];
    const params: unknown[] = [groupId];
    let idx = 2;

    if (patch.name !== undefined) {
      sets.push(`name = $${idx}`, `name_normalized_ar = $${idx + 1}`);
      params.push(patch.name, normalizeArabic(patch.name));
      idx += 2;
    }
    if (patch.description !== undefined) {
      sets.push(`description = $${idx++}`);
      params.push(patch.description);
    }
    if (patch.privacyType !== undefined) {
      sets.push(`privacy_type = $${idx++}`);
      params.push(patch.privacyType);
    }
    if (patch.visibility !== undefined) {
      sets.push(`visibility = $${idx++}`);
      params.push(patch.visibility);
    }
    if (patch.category !== undefined) {
      sets.push(`category = $${idx++}`);
      params.push(patch.category);
    }
    if (patch.locationText !== undefined) {
      sets.push(`location_text = $${idx++}`);
      params.push(patch.locationText);
    }
    if (patch.coverMediaId !== undefined) {
      sets.push(`cover_media_id = $${idx++}`);
      params.push(patch.coverMediaId);
    }
    if (patch.requirePostApproval !== undefined) {
      sets.push(`require_post_approval = $${idx++}`);
      params.push(patch.requirePostApproval);
    }
    if (patch.allowAnonymousPosts !== undefined) {
      sets.push(`allow_anonymous_posts = $${idx++}`);
      params.push(patch.allowAnonymousPosts);
    }

    await this.db.query(`UPDATE groups SET ${sets.join(', ')} WHERE id = $1::bigint`, params);
    return this.getGroup(auth, groupId);
  }

  private async hydrateGroupSummaries(
    viewerId: string,
    rows: Array<{
      id: string | number;
      created_by: string | number;
      name: string;
      description: string | null;
      cover_media_id: string | number | null;
      category: string | null;
      location_text: string | null;
      privacy_type: 'public' | 'private';
      visibility: 'visible' | 'hidden';
      require_post_approval: boolean;
      allow_anonymous_posts: boolean;
      status: string;
      members_count: number;
      created_at: string | Date;
      membership_status: string | null;
      member_role: string | null;
    }>,
    includeRules = false,
  ): Promise<GroupSummary[]> {
    if (rows.length === 0) return [];
    const groupIds = rows.map((r) => String(r.id));

    const [statsRes, pendingReqRes, pendingPostsRes, adminsRes, avatarsRes, rulesRes] = await Promise.all([
      this.db.query<{ group_id: string | number; total_posts: string | number; week_posts: string | number }>(
        `SELECT group_id,
                COUNT(*) FILTER (WHERE status = 'published') AS total_posts,
                COUNT(*) FILTER (WHERE status = 'published' AND created_at >= NOW() - INTERVAL '7 days') AS week_posts
         FROM posts
         WHERE group_id = ANY($1::bigint[])
         GROUP BY group_id`,
        [groupIds],
      ),
      this.db.query<{ group_id: string | number; cnt: string | number }>(
        `SELECT group_id, COUNT(*) AS cnt
         FROM group_memberships
         WHERE group_id = ANY($1::bigint[]) AND membership_status = 'pending'
         GROUP BY group_id`,
        [groupIds],
      ),
      this.db.query<{ group_id: string | number; cnt: string | number }>(
        `SELECT group_id, COUNT(*) AS cnt
         FROM posts
         WHERE group_id = ANY($1::bigint[]) AND status = 'pending_group_approval'
         GROUP BY group_id`,
        [groupIds],
      ),
      this.db.query<{
        group_id: string | number;
        user_id: string | number;
        username: string;
        full_name: string;
        avatar_media_id: string | number | null;
      }>(
        `SELECT DISTINCT ON (gm.group_id) gm.group_id, u.id AS user_id, u.username, u.full_name, u.avatar_media_id
         FROM group_memberships gm
         JOIN users u ON u.id = gm.user_id
         WHERE gm.group_id = ANY($1::bigint[])
           AND gm.membership_status = 'active'
           AND gm.member_role = 'admin'
         ORDER BY gm.group_id, gm.id ASC`,
        [groupIds],
      ),
      this.db.query<{
        group_id: string | number;
        user_id: string | number;
        username: string;
        full_name: string;
        avatar_media_id: string | number | null;
      }>(
        `SELECT group_id, user_id, username, full_name, avatar_media_id
         FROM (
           SELECT gm.group_id, u.id AS user_id, u.username, u.full_name, u.avatar_media_id,
                  ROW_NUMBER() OVER (PARTITION BY gm.group_id ORDER BY gm.id ASC) AS rn
           FROM group_memberships gm
           JOIN users u ON u.id = gm.user_id
           WHERE gm.group_id = ANY($1::bigint[])
             AND gm.membership_status = 'active'
             AND u.account_status IN ${VISIBLE_STATUSES_SQL}
             AND ${this.rebac.blockFilterSql('gm.user_id', '$2::bigint')}
         ) t
         WHERE rn <= 5`,
        [groupIds, viewerId],
      ),
      includeRules
        ? this.db.query<{
            id: string | number;
            group_id: string | number;
            title: string;
            description: string | null;
            sort_order: number;
          }>(
            `SELECT id, group_id, title, description, sort_order
             FROM group_rules
             WHERE group_id = ANY($1::bigint[])
             ORDER BY sort_order ASC, id ASC`,
            [groupIds],
          )
        : Promise.resolve({ rows: [] }),
    ]);

    const statsMap = new Map(statsRes.rows.map((s) => [String(s.group_id), { total: Number(s.total_posts), week: Number(s.week_posts) }]));
    const pendReqMap = new Map(pendingReqRes.rows.map((p) => [String(p.group_id), Number(p.cnt)]));
    const pendPostMap = new Map(pendingPostsRes.rows.map((p) => [String(p.group_id), Number(p.cnt)]));
    const adminMap = new Map(
      adminsRes.rows.map((a) => [
        String(a.group_id),
        {
          id: String(a.user_id),
          username: a.username,
          fullName: a.full_name,
          avatarMediaId: a.avatar_media_id ? String(a.avatar_media_id) : null,
        },
      ]),
    );
    const avatarsMap = new Map<string, Array<{ id: string; fullName: string; username: string; avatarMediaId: string | null }>>();
    for (const av of avatarsRes.rows) {
      const gid = String(av.group_id);
      const list = avatarsMap.get(gid) ?? [];
      list.push({
        id: String(av.user_id),
        username: av.username,
        fullName: av.full_name,
        avatarMediaId: av.avatar_media_id ? String(av.avatar_media_id) : null,
      });
      avatarsMap.set(gid, list);
    }
    const rulesMap = new Map<string, GroupRuleDto[]>();
    for (const rl of rulesRes.rows) {
      const gid = String(rl.group_id);
      const list = rulesMap.get(gid) ?? [];
      list.push({
        id: String(rl.id),
        title: rl.title,
        description: rl.description,
        sortOrder: rl.sort_order,
      });
      rulesMap.set(gid, list);
    }

    return rows.map((r) => {
      const gid = String(r.id);
      const viewerRole = r.membership_status === 'active' ? r.member_role : null;
      const isStaff = viewerRole === 'admin' || viewerRole === 'moderator';
      const st = statsMap.get(gid);
      return {
        id: gid,
        name: r.name,
        description: r.description,
        coverMediaId: r.cover_media_id ? String(r.cover_media_id) : null,
        category: r.category ?? null,
        locationText: r.location_text ?? null,
        privacyType: r.privacy_type,
        visibility: r.visibility === 'hidden' ? 'hidden' : 'visible',
        requirePostApproval: Boolean(r.require_post_approval),
        allowAnonymousPosts: r.allow_anonymous_posts !== undefined ? Boolean(r.allow_anonymous_posts) : true,
        status: r.status,
        membersCount: r.members_count,
        postsCount: st?.total ?? 0,
        postsLastWeekCount: st?.week ?? 0,
        pendingRequestsCount: isStaff ? (pendReqMap.get(gid) ?? 0) : 0,
        pendingPostsCount: isStaff ? (pendPostMap.get(gid) ?? 0) : 0,
        viewerMembershipStatus: r.membership_status ?? null,
        viewerRole,
        managedBy: adminMap.get(gid) ?? null,
        memberAvatars: avatarsMap.get(gid) ?? [],
        rules: rulesMap.get(gid) ?? [],
        createdAt: new Date(r.created_at).toISOString(),
      };
    });
  }

  async listGroups(
    auth: AuthContext,
    queryText?: string,
    filter?: 'all' | 'joined' | 'managed' | 'discover',
    category?: string,
  ): Promise<GroupSummary[]> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const params: unknown[] = [auth.userId];
    const clauses: string[] = [
      `g.status = 'active'`,
      `(g.visibility = 'visible' OR gm.membership_status IN ('active', 'pending'))`,
    ];

    if (queryText && queryText.trim().length > 0) {
      params.push(`%${normalizeArabic(queryText)}%`);
      const pIdx = params.length;
      clauses.push(
        `(g.name_normalized_ar LIKE $${pIdx} OR LOWER(COALESCE(g.category, '')) LIKE $${pIdx} OR LOWER(COALESCE(g.location_text, '')) LIKE $${pIdx})`,
      );
    }

    if (category && category.trim().length > 0) {
      params.push(category.trim());
      clauses.push(`g.category = $${params.length}`);
    }

    if (filter === 'joined') {
      clauses.push(`gm.membership_status = 'active'`);
    } else if (filter === 'managed') {
      clauses.push(`gm.membership_status = 'active' AND gm.member_role IN ('admin', 'moderator')`);
    } else if (filter === 'discover') {
      clauses.push(`(gm.membership_status IS NULL OR gm.membership_status NOT IN ('active', 'banned'))`);
    }

    const res = await this.db.query<{
      id: string | number;
      created_by: string | number;
      name: string;
      description: string | null;
      cover_media_id: string | number | null;
      category: string | null;
      location_text: string | null;
      privacy_type: 'public' | 'private';
      visibility: 'visible' | 'hidden';
      require_post_approval: boolean;
      allow_anonymous_posts: boolean;
      status: string;
      members_count: number;
      created_at: string | Date;
      membership_status: string | null;
      member_role: string | null;
    }>(
      `SELECT g.id, g.created_by, g.name, g.description, g.cover_media_id,
              g.category, g.location_text, g.visibility,
              g.privacy_type, g.require_post_approval, g.allow_anonymous_posts,
              g.status, g.members_count, g.created_at,
              gm.membership_status, gm.member_role
       FROM groups g
       LEFT JOIN group_memberships gm ON gm.group_id = g.id AND gm.user_id = $1::bigint
       WHERE ${clauses.join(' AND ')}
       ORDER BY g.members_count DESC, g.id DESC
       LIMIT 60`,
      params,
    );

    return this.hydrateGroupSummaries(auth.userId, res.rows, false);
  }

  async getGroup(auth: AuthContext, groupId: string): Promise<GroupSummary> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const res = await this.db.query<{
      id: string | number;
      created_by: string | number;
      name: string;
      description: string | null;
      cover_media_id: string | number | null;
      category: string | null;
      location_text: string | null;
      privacy_type: 'public' | 'private';
      visibility: 'visible' | 'hidden';
      require_post_approval: boolean;
      allow_anonymous_posts: boolean;
      status: string;
      members_count: number;
      created_at: string | Date;
      membership_status: string | null;
      member_role: string | null;
    }>(
      `SELECT g.id, g.created_by, g.name, g.description, g.cover_media_id,
              g.category, g.location_text, g.visibility,
              g.privacy_type, g.require_post_approval, g.allow_anonymous_posts,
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
    if (res.rows[0].visibility === 'hidden' && !['active', 'pending'].includes(res.rows[0].membership_status ?? '')) {
      throw Errors.notFound('Group not found.', 'المجموعة غير موجودة.');
    }
    const hydrated = await this.hydrateGroupSummaries(auth.userId, res.rows, true);
    return hydrated[0];
  }

  async addGroupRule(auth: AuthContext, groupId: string, input: { title: string; description?: string }): Promise<GroupRuleDto> {
    this.authz.assertAccountCanPerform(auth, 'write');
    await this.assertGroupRole(groupId, auth.userId, ['admin', 'moderator']);

    const cntRes = await this.db.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM group_rules WHERE group_id = $1::bigint`,
      [groupId],
    );
    const nextOrder = Number(cntRes.rows[0]?.cnt ?? 0);
    if (nextOrder >= 10) {
      throw Errors.conflict('GROUP_RULES_LIMIT', 'A group can have at most 10 rules.', 'الحد الأقصى لقواعد المجموعة هو 10 قواعد.');
    }

    const ins = await this.db.query<{ id: string | number; title: string; description: string | null; sort_order: number }>(
      `INSERT INTO group_rules (group_id, title, description, sort_order, created_by)
       VALUES ($1::bigint, $2, $3, $4, $5::bigint)
       RETURNING id, title, description, sort_order`,
      [groupId, input.title, input.description ?? null, nextOrder, auth.userId],
    );
    const r = ins.rows[0];
    return { id: String(r.id), title: r.title, description: r.description, sortOrder: r.sort_order };
  }

  async deleteGroupRule(auth: AuthContext, groupId: string, ruleId: string) {
    this.authz.assertAccountCanPerform(auth, 'write');
    await this.assertGroupRole(groupId, auth.userId, ['admin', 'moderator']);
    const del = await this.db.query(
      `DELETE FROM group_rules WHERE id = $1::bigint AND group_id = $2::bigint RETURNING id`,
      [ruleId, groupId],
    );
    if (del.rows.length === 0) {
      throw Errors.notFound('Group rule not found.', 'قاعدة المجموعة غير موجودة.');
    }
    return { deleted: true, ruleId };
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

  async listGroupMembers(
    auth: AuthContext,
    groupId: string,
    statusFilter: 'active' | 'pending' = 'active',
    queryText?: string,
  ) {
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

    const params: unknown[] = [groupId, statusFilter, auth.userId];
    let searchSql = '';
    if (queryText && queryText.trim().length > 0) {
      params.push(`%${normalizeArabic(queryText)}%`);
      searchSql = `AND (COALESCE(u.full_name_normalized_ar, LOWER(u.full_name)) LIKE $4 OR LOWER(u.username) LIKE $4)`;
    }

    const res = await this.db.query<{
      user_id: string | number;
      username: string;
      full_name: string;
      avatar_media_id: string | number | null;
      member_role: string;
      membership_status: string;
      requested_at: string | Date;
    }>(
      `SELECT gm.user_id, u.username, u.full_name, u.avatar_media_id, gm.member_role, gm.membership_status, gm.requested_at
       FROM group_memberships gm
       JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id = $1::bigint
         AND gm.membership_status = $2
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('gm.user_id', '$3::bigint')}
         ${searchSql}
       ORDER BY CASE gm.member_role WHEN 'admin' THEN 0 WHEN 'moderator' THEN 1 ELSE 2 END ASC, gm.id DESC
       LIMIT 100`,
      params,
    );

    return res.rows.map((r) => ({
      userId: String(r.user_id),
      username: r.username,
      fullName: r.full_name,
      avatarMediaId: r.avatar_media_id ? String(r.avatar_media_id) : null,
      memberRole: r.member_role,
      membershipStatus: r.membership_status,
      requestedAt: new Date(r.requested_at).toISOString(),
    }));
  }

  async removeGroupMember(auth: AuthContext, groupId: string, targetUserId: string, ban = false) {
    this.authz.assertAccountCanPerform(auth, 'write');
    const actorRole = await this.assertGroupRole(groupId, auth.userId, ['admin', 'moderator']);

    if (targetUserId === auth.userId) {
      throw Errors.conflict(
        'SELF_REMOVE_NOT_ALLOWED',
        'Use leave endpoint to leave the group yourself.',
        'استخدم خيار المغادرة للخروج من المجموعة.',
      );
    }

    return this.db.transaction(async (tx) => {
      const cur = await tx.query<{ member_role: string; membership_status: string }>(
        `SELECT member_role, membership_status FROM group_memberships WHERE group_id = $1 AND user_id = $2 FOR UPDATE`,
        [groupId, targetUserId],
      );
      if (cur.rows.length === 0 || cur.rows[0].membership_status !== 'active') {
        throw Errors.notFound('Active group member not found.', 'العضو النشط غير موجود في المجموعة.');
      }
      if (actorRole === 'moderator' && cur.rows[0].member_role !== 'member') {
        throw Errors.forbidden(
          'GROUP_ROLE_FORBIDDEN',
          'Moderators can only remove regular members.',
          'يمكن للمشرفين إزالة الأعضاء العاديين فقط.',
        );
      }
      if (cur.rows[0].member_role === 'admin') {
        const cnt = await tx.query<{ cnt: string | number }>(
          `SELECT COUNT(*) AS cnt FROM group_memberships
           WHERE group_id = $1 AND membership_status = 'active' AND member_role = 'admin'`,
          [groupId],
        );
        if (Number(cnt.rows[0].cnt) <= 1) {
          throw Errors.conflict(
            'LAST_GROUP_ADMIN_PROTECTED',
            'Cannot remove the last active admin of the group.',
            'لا يمكن إزالة آخر مدير نشط للمجموعة.',
          );
        }
      }

      if (ban) {
        await tx.query(
          `UPDATE group_memberships SET membership_status = 'banned', member_role = 'member', decided_at = NOW(), decided_by = $3
           WHERE group_id = $1 AND user_id = $2`,
          [groupId, targetUserId, auth.userId],
        );
      } else {
        await tx.query(`DELETE FROM group_memberships WHERE group_id = $1 AND user_id = $2`, [groupId, targetUserId]);
      }

      await tx.query(`UPDATE groups SET members_count = GREATEST(members_count - 1, 0) WHERE id = $1`, [groupId]);
      await this.eventBus.evictRoomsAfterCommit(tx, {
        kind: 'group_member_revoked',
        groupId,
        userId: targetUserId,
        rooms: ['group', 'mods'],
        reason: ban ? 'GROUP_BANNED' : 'GROUP_REMOVED',
      });
      await this.eventBus.publishAfterCommit<'group.membership.updated', RealtimeGroupMembershipUpdatedPayload>(
        tx,
        { rooms: [DomainEventBus.groupRoom(groupId)] },
        {
          type: REALTIME_EVENT_TYPES.GROUP_MEMBERSHIP_UPDATED,
          entityId: groupId,
          actorId: auth.userId,
          payload: {
            groupId,
            userId: targetUserId,
            membershipStatus: ban ? 'banned' : 'removed',
            memberRole: null,
            action: 'left',
          },
        },
      );

      return { removed: true, banned: ban, groupId, userId: targetUserId };
    });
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
    input: {
      bodyText: string;
      mediaAssetIds: string[];
      isAnonymous?: boolean;
      isPinned?: boolean;
      poll?: { question: string; options: string[]; allowMultiple: boolean };
    },
  ) {
    this.authz.assertAccountCanPerform(auth, 'write');
    const role = await this.assertGroupRole(groupId, auth.userId, ['admin', 'moderator', 'member']);
    const group = await this.getGroup(auth, groupId);

    const isStaff = role === 'admin' || role === 'moderator';
    const isAnonymous = Boolean(input.isAnonymous && group.allowAnonymousPosts);
    const isPinned = Boolean(input.isPinned && isStaff);
    const status = group.requirePostApproval && role === 'member' ? 'pending_group_approval' : 'published';
    const postType = input.mediaAssetIds.length > 0 ? 'media' : 'text';
    const effectiveBody = input.bodyText.trim() || (input.poll ? input.poll.question : null);

    const ins = await this.db.transaction(async (tx) => {
      const pRes = await tx.query<{ id: string | number; created_at: string | Date }>(
        `INSERT INTO posts (
           author_user_id, group_id, body_text, body_normalized_ar,
           post_type, audience, status, is_pinned, pinned_at, is_anonymous
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id, created_at`,
        [
          auth.userId,
          groupId,
          effectiveBody,
          effectiveBody ? normalizeArabic(effectiveBody) : null,
          postType,
          group.privacyType === 'private' ? 'friends' : 'public',
          status,
          isPinned,
          isPinned ? new Date().toISOString() : null,
          isAnonymous,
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

      if (input.poll) {
        const pollIns = await tx.query<{ id: string | number }>(
          `INSERT INTO group_post_polls (post_id, question, allow_multiple)
           VALUES ($1::bigint, $2, $3)
           RETURNING id`,
          [pid, input.poll.question, Boolean(input.poll.allowMultiple)],
        );
        const pollId = String(pollIns.rows[0].id);
        for (let i = 0; i < input.poll.options.length; i++) {
          await tx.query(
            `INSERT INTO group_post_poll_options (poll_id, option_text, sort_order) VALUES ($1::bigint, $2, $3)`,
            [pollId, input.poll.options[i], i],
          );
        }
      }

      const author = await this.rebac.findUserById(auth.userId, tx);
      const authorUsername = isAnonymous ? 'anonymous' : (author?.username ?? '');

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
              bodyText: effectiveBody,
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
              bodyText: effectiveBody,
              createdAt: new Date(pRes.rows[0].created_at).toISOString(),
            },
          },
        );
      }

      return { id: pid, createdAt: new Date(pRes.rows[0].created_at).toISOString() };
    });

    return { id: ins.id, groupId, bodyText: effectiveBody, status, isPinned, isAnonymous, createdAt: ins.createdAt };
  }

  async approveGroupPost(auth: AuthContext, groupId: string, postId: string) {
    this.authz.assertAccountCanPerform(auth, 'write');
    await this.assertGroupRole(groupId, auth.userId, ['admin', 'moderator']);

    await this.db.transaction(async (tx) => {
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
    });

    return { approved: true, postId, status: 'published' };
  }

  async rejectGroupPost(auth: AuthContext, groupId: string, postId: string) {
    this.authz.assertAccountCanPerform(auth, 'write');
    await this.assertGroupRole(groupId, auth.userId, ['admin', 'moderator']);

    const res = await this.db.query(
      `UPDATE posts SET status = 'deleted_by_moderation', updated_at = NOW()
       WHERE id = $1::bigint AND group_id = $2::bigint AND status = 'pending_group_approval'
       RETURNING id`,
      [postId, groupId],
    );
    if (res.rows.length === 0) {
      throw Errors.notFound('Pending group post not found.', 'المنشور المعلّق في المجموعة غير موجود.');
    }
    return { rejected: true, postId };
  }

  async pinGroupPost(auth: AuthContext, groupId: string, postId: string, pinned: boolean) {
    this.authz.assertAccountCanPerform(auth, 'write');
    await this.assertGroupRole(groupId, auth.userId, ['admin', 'moderator']);

    const res = await this.db.query(
      `UPDATE posts
       SET is_pinned = $3, pinned_at = CASE WHEN $3 THEN NOW() ELSE NULL END, updated_at = NOW()
       WHERE id = $1::bigint AND group_id = $2::bigint AND status = 'published'
       RETURNING id`,
      [postId, groupId, pinned],
    );
    if (res.rows.length === 0) {
      throw Errors.notFound('Published group post not found.', 'المنشور غير موجود في هذه المجموعة.');
    }
    return { postId, isPinned: pinned };
  }

  async voteGroupPoll(auth: AuthContext, groupId: string, pollId: string, optionId: string): Promise<GroupPostPollDto> {
    this.authz.assertAccountCanPerform(auth, 'write');
    await this.assertGroupRole(groupId, auth.userId, ['admin', 'moderator', 'member']);

    return this.db.transaction(async (tx) => {
      const pollRes = await tx.query<{ id: string | number; post_id: string | number; question: string; allow_multiple: boolean }>(
        `SELECT gp.id, gp.post_id, gp.question, gp.allow_multiple
         FROM group_post_polls gp
         JOIN posts p ON p.id = gp.post_id
         WHERE gp.id = $1::bigint AND p.group_id = $2::bigint AND p.status = 'published'`,
        [pollId, groupId],
      );
      if (pollRes.rows.length === 0) {
        throw Errors.notFound('Group poll not found.', 'الاستطلاع غير موجود في هذه المجموعة.');
      }
      const poll = pollRes.rows[0];

      const optRes = await tx.query<{ id: string | number }>(
        `SELECT id FROM group_post_poll_options WHERE id = $1::bigint AND poll_id = $2::bigint`,
        [optionId, pollId],
      );
      if (optRes.rows.length === 0) {
        throw Errors.notFound('Poll option not found.', 'خيار الاستطلاع غير موجود.');
      }

      const existing = await tx.query<{ id: string | number }>(
        `SELECT id FROM group_post_poll_votes WHERE poll_id = $1::bigint AND option_id = $2::bigint AND user_id = $3::bigint`,
        [pollId, optionId, auth.userId],
      );

      if (existing.rows.length > 0) {
        await tx.query(`DELETE FROM group_post_poll_votes WHERE id = $1::bigint`, [existing.rows[0].id]);
        await tx.query(
          `UPDATE group_post_poll_options SET votes_count = GREATEST(votes_count - 1, 0) WHERE id = $1::bigint`,
          [optionId],
        );
      } else {
        if (!poll.allow_multiple) {
          const prevVotes = await tx.query<{ option_id: string | number }>(
            `DELETE FROM group_post_poll_votes WHERE poll_id = $1::bigint AND user_id = $2::bigint RETURNING option_id`,
            [pollId, auth.userId],
          );
          for (const pv of prevVotes.rows) {
            await tx.query(
              `UPDATE group_post_poll_options SET votes_count = GREATEST(votes_count - 1, 0) WHERE id = $1::bigint`,
              [String(pv.option_id)],
            );
          }
        }
        await tx.query(
          `INSERT INTO group_post_poll_votes (poll_id, option_id, user_id) VALUES ($1::bigint, $2::bigint, $3::bigint)`,
          [pollId, optionId, auth.userId],
        );
        await tx.query(
          `UPDATE group_post_poll_options SET votes_count = votes_count + 1 WHERE id = $1::bigint`,
          [optionId],
        );
      }

      const opts = await tx.query<{ id: string | number; option_text: string; votes_count: number; viewer_voted: boolean }>(
        `SELECT o.id, o.option_text, o.votes_count,
                EXISTS (
                  SELECT 1 FROM group_post_poll_votes v
                  WHERE v.option_id = o.id AND v.user_id = $2::bigint
                ) AS viewer_voted
         FROM group_post_poll_options o
         WHERE o.poll_id = $1::bigint
         ORDER BY o.sort_order ASC, o.id ASC`,
        [pollId, auth.userId],
      );

      const options: GroupPostPollOptionDto[] = opts.rows.map((o) => ({
        id: String(o.id),
        text: o.option_text,
        votesCount: Number(o.votes_count),
        viewerVoted: Boolean(o.viewer_voted),
      }));

      return {
        id: String(poll.id),
        question: poll.question,
        allowMultiple: Boolean(poll.allow_multiple),
        totalVotes: options.reduce((acc, o) => acc + o.votesCount, 0),
        options,
      };
    });
  }

  private async hydrateGroupPostRows(
    viewerId: string,
    rows: Array<{
      id: string | number;
      group_id: string | number;
      group_name: string;
      group_privacy: 'public' | 'private';
      viewer_role: string | null;
      author_user_id: string | number;
      username: string;
      full_name: string;
      avatar_media_id: string | number | null;
      account_visibility: 'public' | 'private';
      body_text: string | null;
      post_type: 'text' | 'media' | 'share';
      audience: 'public' | 'followers' | 'friends' | 'only_me';
      status: string;
      is_edited: boolean;
      is_pinned: boolean;
      pinned_at: string | Date | null;
      is_anonymous: boolean;
      comments_count: number;
      reactions_count: number;
      shares_count: number;
      created_at: string | Date;
    }>,
  ): Promise<GroupPostDto[]> {
    if (rows.length === 0) return [];
    const postIds = rows.map((r) => String(r.id));

    const [mediaRes, reactRes, viewerReactRes, savedRes, pollsRes] = await Promise.all([
      this.db.query<{
        post_id: string | number;
        id: string | number;
        media_type: 'image' | 'video';
        mime_type: string;
        file_size_bytes: string | number;
        width: number | null;
        height: number | null;
        duration_seconds: number | null;
      }>(
        `SELECT pm.post_id, ma.id, ma.media_type, ma.mime_type, ma.file_size_bytes, ma.width, ma.height, ma.duration_seconds
         FROM post_media pm
         JOIN media_assets ma ON ma.id = pm.media_asset_id
         WHERE pm.post_id = ANY($1::bigint[])
         ORDER BY pm.sort_order ASC, pm.id ASC`,
        [postIds],
      ),
      this.db.query<{ target_id: string | number; reaction_type: string; cnt: string | number }>(
        `SELECT target_id, reaction_type, COUNT(*) AS cnt
         FROM reactions
         WHERE target_type = 'post' AND target_id = ANY($1::bigint[])
         GROUP BY target_id, reaction_type`,
        [postIds],
      ),
      this.db.query<{ target_id: string | number; reaction_type: string }>(
        `SELECT target_id, reaction_type
         FROM reactions
         WHERE target_type = 'post' AND target_id = ANY($1::bigint[]) AND user_id = $2::bigint`,
        [postIds, viewerId],
      ),
      this.db.query<{ post_id: string | number }>(
        `SELECT post_id FROM saved_posts WHERE user_id = $1::bigint AND post_id = ANY($2::bigint[])`,
        [viewerId, postIds],
      ),
      this.db.query<{
        poll_id: string | number;
        post_id: string | number;
        question: string;
        allow_multiple: boolean;
        option_id: string | number;
        option_text: string;
        votes_count: number;
        viewer_voted: boolean;
      }>(
        `SELECT gp.id AS poll_id, gp.post_id, gp.question, gp.allow_multiple,
                o.id AS option_id, o.option_text, o.votes_count,
                EXISTS (
                  SELECT 1 FROM group_post_poll_votes v
                  WHERE v.option_id = o.id AND v.user_id = $2::bigint
                ) AS viewer_voted
         FROM group_post_polls gp
         JOIN group_post_poll_options o ON o.poll_id = gp.id
         WHERE gp.post_id = ANY($1::bigint[])
         ORDER BY o.sort_order ASC, o.id ASC`,
        [postIds, viewerId],
      ),
    ]);

    const mediaMap = new Map<string, GroupPostMediaDto[]>();
    for (const m of mediaRes.rows) {
      const pid = String(m.post_id);
      const list = mediaMap.get(pid) ?? [];
      list.push({
        id: String(m.id),
        mediaType: m.media_type,
        mimeType: m.mime_type,
        fileSizeBytes: Number(m.file_size_bytes),
        width: m.width,
        height: m.height,
        durationSeconds: m.duration_seconds,
        exifStripped: true,
        url: `/api/v1/media/${String(m.id)}`,
      });
      mediaMap.set(pid, list);
    }

    const breakdownMap = new Map<string, Record<'like' | 'love' | 'haha' | 'wow' | 'sad' | 'angry', number>>();
    for (const rx of reactRes.rows) {
      const pid = String(rx.target_id);
      const bd = breakdownMap.get(pid) ?? { like: 0, love: 0, haha: 0, wow: 0, sad: 0, angry: 0 };
      const key = rx.reaction_type as keyof typeof bd;
      if (key in bd) bd[key] = Number(rx.cnt);
      breakdownMap.set(pid, bd);
    }

    const viewerReactMap = new Map(
      viewerReactRes.rows.map((r) => [String(r.target_id), r.reaction_type as GroupPostDto['viewerReaction']]),
    );
    const savedSet = new Set(savedRes.rows.map((s) => String(s.post_id)));

    const pollMap = new Map<string, GroupPostPollDto>();
    for (const pr of pollsRes.rows) {
      const pid = String(pr.post_id);
      let poll = pollMap.get(pid);
      if (!poll) {
        poll = {
          id: String(pr.poll_id),
          question: pr.question,
          allowMultiple: Boolean(pr.allow_multiple),
          totalVotes: 0,
          options: [],
        };
        pollMap.set(pid, poll);
      }
      const vc = Number(pr.votes_count);
      poll.options.push({
        id: String(pr.option_id),
        text: pr.option_text,
        votesCount: vc,
        viewerVoted: Boolean(pr.viewer_voted),
      });
      poll.totalVotes += vc;
    }

    return rows.map((r) => {
      const pid = String(r.id);
      const isAuthor = String(r.author_user_id) === viewerId;
      const isStaff = r.viewer_role === 'admin' || r.viewer_role === 'moderator';
      const hideAuthorIdentity = Boolean(r.is_anonymous) && !isAuthor && !isStaff;

      return {
        id: pid,
        groupId: String(r.group_id),
        groupName: r.group_name,
        groupPrivacy: r.group_privacy,
        author: hideAuthorIdentity
          ? {
              id: 'anonymous',
              username: 'anonymous',
              fullName: 'مشارك مجهول الهوية',
              avatarMediaId: null,
              accountVisibility: 'public',
            }
          : {
              id: String(r.author_user_id),
              username: r.username,
              fullName: r.full_name,
              avatarMediaId: r.avatar_media_id ? String(r.avatar_media_id) : null,
              accountVisibility: r.account_visibility,
            },
        bodyText: r.body_text,
        postType: r.post_type,
        audience: r.audience,
        status: r.status,
        isEdited: Boolean(r.is_edited),
        isPinned: Boolean(r.is_pinned),
        pinnedAt: r.pinned_at ? new Date(r.pinned_at).toISOString() : null,
        isAnonymous: Boolean(r.is_anonymous),
        isSaved: savedSet.has(pid),
        commentsCount: r.comments_count,
        reactionsCount: r.reactions_count,
        sharesCount: r.shares_count,
        reactionBreakdown: breakdownMap.get(pid) ?? { like: 0, love: 0, haha: 0, wow: 0, sad: 0, angry: 0 },
        viewerReaction: viewerReactMap.get(pid) ?? null,
        media: mediaMap.get(pid) ?? [],
        poll: pollMap.get(pid) ?? null,
        sharedPost: null,
        canEdit: isAuthor,
        canDelete: isAuthor || isStaff,
        canShare: r.group_privacy === 'public',
        canPin: isStaff && r.status === 'published',
        createdAt: new Date(r.created_at).toISOString(),
      };
    });
  }

  async listGroupPosts(
    auth: AuthContext,
    groupId: string,
    sinceId: string | null = null,
    opts?: { sort?: 'recent' | 'top' | 'featured'; q?: string; status?: 'all' | 'pending' },
  ): Promise<GroupPostDto[]> {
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
    let statusClause = canSeePending ? `p.status IN ('published', 'pending_group_approval')` : `p.status = 'published'`;
    if (opts?.status === 'pending') {
      if (!canSeePending) {
        throw Errors.forbidden('GROUP_ROLE_FORBIDDEN', 'Only admins and moderators can view pending posts.', 'يحق للمشرفين والمديرين فقط عرض المنشورات المعلقة.');
      }
      statusClause = `p.status = 'pending_group_approval'`;
    }

    const params: unknown[] = [groupId, auth.userId, sinceId, group.name, group.privacyType, group.viewerRole];
    const extraClauses: string[] = [];

    if (opts?.sort === 'featured') {
      extraClauses.push(`p.is_pinned = TRUE`);
    }
    if (opts?.q && opts.q.trim().length > 0) {
      params.push(`%${normalizeArabic(opts.q)}%`);
      extraClauses.push(`COALESCE(p.body_normalized_ar, LOWER(COALESCE(p.body_text, ''))) LIKE $${params.length}`);
    }

    let orderSql = `ORDER BY p.is_pinned DESC, p.pinned_at DESC NULLS LAST, p.id DESC LIMIT 40`;
    if (sinceId) {
      extraClauses.push(`p.id > $3::bigint`);
      orderSql = `ORDER BY p.id ASC LIMIT 50`;
    } else {
      extraClauses.push(`($3::bigint IS NULL)`);
      if (opts?.sort === 'top') {
        orderSql = `ORDER BY p.is_pinned DESC, (p.reactions_count + p.comments_count * 2) DESC, p.id DESC LIMIT 40`;
      } else if (opts?.sort === 'featured') {
        orderSql = `ORDER BY p.pinned_at DESC NULLS LAST, p.id DESC LIMIT 30`;
      }
    }

    const extraSql = extraClauses.length > 0 ? `AND ${extraClauses.join(' AND ')}` : '';

    const res = await this.db.query<{
      id: string | number;
      group_id: string | number;
      group_name: string;
      group_privacy: 'public' | 'private';
      viewer_role: string | null;
      author_user_id: string | number;
      username: string;
      full_name: string;
      avatar_media_id: string | number | null;
      account_visibility: 'public' | 'private';
      body_text: string | null;
      post_type: 'text' | 'media' | 'share';
      audience: 'public' | 'followers' | 'friends' | 'only_me';
      status: string;
      is_edited: boolean;
      is_pinned: boolean;
      pinned_at: string | Date | null;
      is_anonymous: boolean;
      comments_count: number;
      reactions_count: number;
      shares_count: number;
      created_at: string | Date;
    }>(
      `SELECT p.id, p.group_id, $4::text AS group_name, $5::text AS group_privacy, $6::text AS viewer_role,
              p.author_user_id, u.username, u.full_name, u.avatar_media_id, u.account_visibility,
              p.body_text, p.post_type, p.audience, p.status, p.is_edited,
              p.is_pinned, p.pinned_at, p.is_anonymous,
              p.comments_count, p.reactions_count, p.shares_count, p.created_at
       FROM posts p
       JOIN users u ON u.id = p.author_user_id
       WHERE p.group_id = $1::bigint
         AND ${statusClause}
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('p.author_user_id', '$2::bigint')}
         ${extraSql}
       ${orderSql}`,
      params,
    );

    return this.hydrateGroupPostRows(auth.userId, res.rows);
  }

  async listGroupFeed(auth: AuthContext): Promise<GroupPostDto[]> {
    this.authz.assertAccountCanPerform(auth, 'read');

    const res = await this.db.query<{
      id: string | number;
      group_id: string | number;
      group_name: string;
      group_privacy: 'public' | 'private';
      viewer_role: string | null;
      author_user_id: string | number;
      username: string;
      full_name: string;
      avatar_media_id: string | number | null;
      account_visibility: 'public' | 'private';
      body_text: string | null;
      post_type: 'text' | 'media' | 'share';
      audience: 'public' | 'followers' | 'friends' | 'only_me';
      status: string;
      is_edited: boolean;
      is_pinned: boolean;
      pinned_at: string | Date | null;
      is_anonymous: boolean;
      comments_count: number;
      reactions_count: number;
      shares_count: number;
      created_at: string | Date;
    }>(
      `SELECT p.id, p.group_id, g.name AS group_name, g.privacy_type AS group_privacy,
              gm.member_role AS viewer_role,
              p.author_user_id, u.username, u.full_name, u.avatar_media_id, u.account_visibility,
              p.body_text, p.post_type, p.audience, p.status, p.is_edited,
              p.is_pinned, p.pinned_at, p.is_anonymous,
              p.comments_count, p.reactions_count, p.shares_count, p.created_at
       FROM posts p
       JOIN groups g ON g.id = p.group_id AND g.status = 'active'
       JOIN group_memberships gm ON gm.group_id = g.id AND gm.user_id = $1::bigint AND gm.membership_status = 'active'
       JOIN users u ON u.id = p.author_user_id
       WHERE p.group_id IS NOT NULL
         AND p.status = 'published'
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('p.author_user_id', '$1::bigint')}
       ORDER BY p.id DESC
       LIMIT 40`,
      [auth.userId],
    );

    return this.hydrateGroupPostRows(auth.userId, res.rows);
  }

  async listGroupMedia(auth: AuthContext, groupId: string): Promise<GroupMediaGalleryItemDto[]> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const group = await this.getGroup(auth, groupId);
    if (group.privacyType === 'private' && group.viewerMembershipStatus !== 'active') {
      throw Errors.forbidden(
        'GROUP_PRIVATE_MEMBERS_ONLY',
        'Only active members can view media in a private group.',
        'وسائط المجموعة الخاصة متاحة للأعضاء النشطين فقط.',
      );
    }

    const res = await this.db.query<{
      post_id: string | number;
      id: string | number;
      media_type: 'image' | 'video';
      mime_type: string;
      file_size_bytes: string | number;
      width: number | null;
      height: number | null;
      duration_seconds: number | null;
      is_anonymous: boolean;
      full_name: string;
      created_at: string | Date;
    }>(
      `SELECT p.id AS post_id, ma.id, ma.media_type, ma.mime_type, ma.file_size_bytes,
              ma.width, ma.height, ma.duration_seconds, p.is_anonymous, u.full_name, p.created_at
       FROM post_media pm
       JOIN posts p ON p.id = pm.post_id
       JOIN media_assets ma ON ma.id = pm.media_asset_id
       JOIN users u ON u.id = p.author_user_id
       WHERE p.group_id = $1::bigint
         AND p.status = 'published'
         AND u.account_status IN ${VISIBLE_STATUSES_SQL}
         AND ${this.rebac.blockFilterSql('p.author_user_id', '$2::bigint')}
       ORDER BY p.id DESC, pm.sort_order ASC
       LIMIT 60`,
      [groupId, auth.userId],
    );

    return res.rows.map((r) => ({
      postId: String(r.post_id),
      id: String(r.id),
      mediaType: r.media_type,
      mimeType: r.mime_type,
      fileSizeBytes: Number(r.file_size_bytes),
      width: r.width,
      height: r.height,
      durationSeconds: r.duration_seconds,
      exifStripped: true,
      url: `/api/v1/media/${String(r.id)}`,
      authorName: r.is_anonymous ? 'مشارك مجهول الهوية' : r.full_name,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async listGroupEvents(auth: AuthContext, groupId: string): Promise<GroupEventDto[]> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const group = await this.getGroup(auth, groupId);
    if (group.privacyType === 'private' && group.viewerMembershipStatus !== 'active') {
      throw Errors.forbidden(
        'GROUP_PRIVATE_MEMBERS_ONLY',
        'Only active members can view events in a private group.',
        'فعاليات المجموعة الخاصة متاحة للأعضاء النشطين فقط.',
      );
    }

    const res = await this.db.query<{
      id: string | number;
      title: string;
      description: string | null;
      location_text: string;
      starts_at: string | Date;
      category: string;
      attendees_count: number;
      created_at: string | Date;
      creator_user_id: string | number;
      username: string;
      full_name: string;
      avatar_media_id: string | number | null;
      viewer_rsvp: 'going' | 'interested' | null;
    }>(
      `SELECT e.id, e.title, e.description, e.location_text, e.starts_at, e.category,
              e.attendees_count, e.created_at, e.creator_user_id,
              u.username, u.full_name, u.avatar_media_id,
              r.rsvp_status AS viewer_rsvp
       FROM events e
       JOIN users u ON u.id = e.creator_user_id
       LEFT JOIN event_rsvps r ON r.event_id = e.id AND r.user_id = $2::bigint
       WHERE e.group_id = $1::bigint AND e.status = 'active'
       ORDER BY e.starts_at ASC, e.id DESC
       LIMIT 30`,
      [groupId, auth.userId],
    );

    return res.rows.map((r) => ({
      id: String(r.id),
      groupId,
      title: r.title,
      description: r.description,
      locationText: r.location_text,
      startsAt: new Date(r.starts_at).toISOString(),
      category: r.category,
      attendeesCount: r.attendees_count,
      viewerRsvp: r.viewer_rsvp ?? null,
      creator: {
        id: String(r.creator_user_id),
        username: r.username,
        fullName: r.full_name,
        avatarMediaId: r.avatar_media_id ? String(r.avatar_media_id) : null,
      },
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async createGroupEvent(
    auth: AuthContext,
    groupId: string,
    input: { title: string; description?: string; locationText: string; startsAt: string; category: 'event' | 'occasion' | 'community' },
  ): Promise<GroupEventDto> {
    this.authz.assertAccountCanPerform(auth, 'write');
    await this.assertGroupRole(groupId, auth.userId, ['admin', 'moderator', 'member']);

    const ins = await this.db.transaction(async (tx) => {
      const ev = await tx.query<{ id: string | number; created_at: string | Date }>(
        `INSERT INTO events (creator_user_id, group_id, title, description, location_text, starts_at, category, attendees_count)
         VALUES ($1::bigint, $2::bigint, $3, $4, $5, $6::timestamptz, $7, 1)
         RETURNING id, created_at`,
        [auth.userId, groupId, input.title, input.description ?? null, input.locationText, input.startsAt, input.category],
      );
      const eid = String(ev.rows[0].id);
      await tx.query(
        `INSERT INTO event_rsvps (event_id, user_id, rsvp_status) VALUES ($1::bigint, $2::bigint, 'going')`,
        [eid, auth.userId],
      );
      return { id: eid, createdAt: new Date(ev.rows[0].created_at).toISOString() };
    });

    const creator = await this.rebac.findUserById(auth.userId);
    return {
      id: ins.id,
      groupId,
      title: input.title,
      description: input.description ?? null,
      locationText: input.locationText,
      startsAt: input.startsAt,
      category: input.category,
      attendeesCount: 1,
      viewerRsvp: 'going',
      creator: {
        id: auth.userId,
        username: creator?.username ?? '',
        fullName: creator?.fullName ?? '',
        avatarMediaId: creator?.avatarMediaId ?? null,
      },
      createdAt: ins.createdAt,
    };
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
