import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../kernel/database.service';
import { RebacService } from '../authorization/rebac.service';

export type FeedMode = 'chronological';

export interface FeedStrategy {
  readonly mode: FeedMode;
  fetchCandidatePostIds(viewerId: string, cursor: string | null, limit: number): Promise<string[]>;
}

/**
 * R3 Default Transparent Strategy: strict reverse-chronological feed (FR-16)
 * showing published posts from self + friends + active followed accounts,
 * filtered in SQL through RebacService.postVisibilitySql().
 * R6 plugs HybridRankedFeedStrategy alongside this strategy behind the same interface.
 */
@Injectable()
export class ChronologicalFeedStrategy implements FeedStrategy {
  public readonly mode: FeedMode = 'chronological';

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(RebacService) private readonly rebac: RebacService,
  ) {}

  async fetchCandidatePostIds(viewerId: string, cursor: string | null, limit: number): Promise<string[]> {
    const res = await this.db.query<{ id: string | number }>(
      `SELECT p.id
       FROM posts p
       JOIN users au ON au.id = p.author_user_id
       WHERE p.group_id IS NULL
         AND p.page_id IS NULL
         AND ${this.rebac.postVisibilitySql('p', 'au', '$1::bigint')}
         AND (
           p.author_user_id = $1::bigint
           OR EXISTS (
             SELECT 1 FROM friendships f
             WHERE f.user_one_id = LEAST($1::bigint, p.author_user_id)
               AND f.user_two_id = GREATEST($1::bigint, p.author_user_id)
           )
           OR EXISTS (
             SELECT 1 FROM follows fo
             WHERE fo.follower_user_id = $1::bigint
               AND fo.followed_user_id = p.author_user_id
               AND fo.status = 'active'
           )
         )
         AND ($2::bigint IS NULL OR p.id < $2::bigint)
       ORDER BY p.id DESC
       LIMIT $3`,
      [viewerId, cursor, limit + 1],
    );
    return res.rows.map((r) => String(r.id));
  }
}
