import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../kernel/database.service';
import { AuthContext } from '../../kernel/request-context';
import { normalizeArabic } from '../../kernel/text';
import { AuthorizationService } from '../authorization/authorization.service';
import { RebacService, VISIBLE_STATUSES_SQL } from '../authorization/rebac.service';

export type SearchType = 'all' | 'users' | 'posts' | 'groups' | 'pages';

@Injectable()
export class DiscoveryService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
    @Inject(RebacService) private readonly rebac: RebacService,
  ) {}

  /**
   * Unified Arabic-Normalized Search (FR-17, BR-SRC-01).
   * Normalizes query orthography and enforces ReBAC + bilateral block filtering across all entities.
   */
  async search(auth: AuthContext, rawQuery: string, type: SearchType = 'all') {
    this.authz.assertAccountCanPerform(auth, 'read');
    const normalized = normalizeArabic(rawQuery);
    if (normalized.length < 1) {
      return { query: rawQuery, normalizedQuery: normalized, users: [], posts: [], groups: [], pages: [] };
    }
    const likePattern = `%${normalized}%`;

    const [users, posts, groups, pages] = await Promise.all([
      type === 'all' || type === 'users'
        ? this.db
            .query<{ id: string | number; username: string; full_name: string; account_visibility: string }>(
              `SELECT u.id, u.username, u.full_name, u.account_visibility
               FROM users u
               WHERE u.account_status IN ${VISIBLE_STATUSES_SQL}
                 AND ${this.rebac.blockFilterSql('u.id', '$1::bigint')}
                 AND (
                   LOWER(u.username) LIKE $2
                   OR COALESCE(u.full_name_normalized_ar, LOWER(u.full_name)) LIKE $2
                 )
               ORDER BY u.id DESC
               LIMIT 15`,
              [auth.userId, likePattern],
            )
            .then((r) =>
              r.rows.map((u) => ({
                id: String(u.id),
                username: u.username,
                fullName: u.full_name,
                accountVisibility: u.account_visibility,
              })),
            )
        : Promise.resolve([]),

      type === 'all' || type === 'posts'
        ? this.db
            .query<{
              id: string | number;
              body_text: string | null;
              audience: string;
              author_user_id: string | number;
              username: string;
              full_name: string;
              reactions_count: number;
              comments_count: number;
              created_at: string | Date;
            }>(
              `SELECT p.id, p.body_text, p.audience, p.author_user_id,
                      au.username, au.full_name, p.reactions_count, p.comments_count, p.created_at
               FROM posts p
               JOIN users au ON au.id = p.author_user_id
               WHERE p.body_normalized_ar LIKE $2
                 AND p.group_id IS NULL
                 AND p.page_id IS NULL
                 AND ${this.rebac.postVisibilitySql('p', 'au', '$1::bigint')}
               ORDER BY p.id DESC
               LIMIT 15`,
              [auth.userId, likePattern],
            )
            .then((r) =>
              r.rows.map((p) => ({
                id: String(p.id),
                bodyText: p.body_text,
                audience: p.audience,
                author: { id: String(p.author_user_id), username: p.username, fullName: p.full_name },
                reactionsCount: p.reactions_count,
                commentsCount: p.comments_count,
                createdAt: new Date(p.created_at).toISOString(),
              })),
            )
        : Promise.resolve([]),

      type === 'all' || type === 'groups'
        ? this.db
            .query<{ id: string | number; name: string; privacy_type: string; members_count: number }>(
              `SELECT id, name, privacy_type, members_count
               FROM groups
               WHERE status = 'active' AND name_normalized_ar LIKE $1
               ORDER BY members_count DESC, id DESC
               LIMIT 15`,
              [likePattern],
            )
            .then((r) =>
              r.rows.map((g) => ({
                id: String(g.id),
                name: g.name,
                privacyType: g.privacy_type,
                membersCount: g.members_count,
              })),
            )
        : Promise.resolve([]),

      type === 'all' || type === 'pages'
        ? this.db
            .query<{ id: string | number; page_name: string; slug: string; category: string | null; followers_count: number }>(
              `SELECT id, page_name, slug, category, followers_count
               FROM pages
               WHERE status = 'active' AND (page_name_normalized_ar LIKE $1 OR LOWER(slug) LIKE $1)
               ORDER BY followers_count DESC, id DESC
               LIMIT 15`,
              [likePattern],
            )
            .then((r) =>
              r.rows.map((p) => ({
                id: String(p.id),
                pageName: p.page_name,
                slug: p.slug,
                category: p.category,
                followersCount: p.followers_count,
              })),
            )
        : Promise.resolve([]),
    ]);

    return { query: rawQuery, normalizedQuery: normalized, users, posts, groups, pages };
  }

  /**
   * Anti-Manipulation Trending Posts (FR-18, BR-TRD-01, citing Elmas et al. [26]).
   * Scores recent public published posts strictly by DISTINCT verified active interacting accounts
   * (reactions + comments + shares), excluding deleted/hidden/pending posts, private accounts,
   * restricted/unverified accounts, and blocked authors.
   */
  async getTrending(auth: AuthContext, limitRaw = 15) {
    this.authz.assertAccountCanPerform(auth, 'read');
    const limit = Math.min(Math.max(limitRaw, 1), 30);

    const res = await this.db.query<{
      id: string | number;
      body_text: string | null;
      author_user_id: string | number;
      username: string;
      full_name: string;
      reactions_count: number;
      comments_count: number;
      shares_count: number;
      unique_accounts_score: string | number;
      created_at: string | Date;
    }>(
      `WITH unique_engagers AS (
         SELECT r.target_id AS post_id, r.user_id
         FROM reactions r
         JOIN users u ON u.id = r.user_id
         WHERE r.target_type = 'post'
           AND u.account_status = 'active'
           AND (u.email_verified_at IS NOT NULL OR u.phone_verified_at IS NOT NULL)
         UNION
         SELECT c.post_id, c.user_id
         FROM comments c
         JOIN users u ON u.id = c.user_id
         WHERE c.status = 'active'
           AND u.account_status = 'active'
           AND (u.email_verified_at IS NOT NULL OR u.phone_verified_at IS NOT NULL)
         UNION
         SELECT s.shared_post_id AS post_id, s.author_user_id AS user_id
         FROM posts s
         JOIN users u ON u.id = s.author_user_id
         WHERE s.shared_post_id IS NOT NULL
           AND s.status = 'published'
           AND u.account_status = 'active'
           AND (u.email_verified_at IS NOT NULL OR u.phone_verified_at IS NOT NULL)
       )
       SELECT p.id, p.body_text, p.author_user_id, au.username, au.full_name,
              p.reactions_count, p.comments_count, p.shares_count,
              COUNT(DISTINCT ue.user_id) AS unique_accounts_score,
              p.created_at
       FROM posts p
       JOIN users au ON au.id = p.author_user_id
       LEFT JOIN unique_engagers ue ON ue.post_id = p.id
       WHERE p.status = 'published'
         AND p.audience = 'public'
         AND p.group_id IS NULL
         AND p.created_at >= NOW() - INTERVAL '7 days'
         AND au.account_status = 'active'
         AND au.account_visibility = 'public'
         AND ${this.rebac.blockFilterSql('au.id', '$1::bigint')}
       GROUP BY p.id, au.id
       HAVING COUNT(DISTINCT ue.user_id) > 0
       ORDER BY COUNT(DISTINCT ue.user_id) DESC, p.created_at DESC
       LIMIT $2`,
      [auth.userId, limit],
    );

    return res.rows.map((r) => ({
      id: String(r.id),
      bodyText: r.body_text,
      author: { id: String(r.author_user_id), username: r.username, fullName: r.full_name },
      reactionsCount: r.reactions_count,
      commentsCount: r.comments_count,
      sharesCount: r.shares_count,
      uniqueAccountsScore: Number(r.unique_accounts_score),
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }
}
