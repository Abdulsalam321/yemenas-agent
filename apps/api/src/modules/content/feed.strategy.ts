import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../kernel/database.service';
import { RebacService } from '../authorization/rebac.service';
import { classifyPostTopics, INTEREST_TOPIC_BY_SLUG } from './interest-taxonomy';

export type FeedMode = 'chronological' | 'interest';

export interface FeedStrategy {
  readonly mode: FeedMode;
  fetchCandidatePostIds(viewerId: string, cursor: string | null, limit: number): Promise<string[]>;
}

export interface RankedFeedItemMeta {
  postId: string;
  matchedTopics: string[];
  interestScore: number;
  interestReasonAr: string | null;
  interestReasonEn: string | null;
}

export interface RankedFeedPage {
  items: RankedFeedItemMeta[];
  nextCursor: string | null;
  hasMore: boolean;
}

/**
 * R3 Default Transparent Strategy: strict reverse-chronological feed (FR-16)
 * showing published posts from self + friends + active followed accounts,
 * filtered in SQL through RebacService.postVisibilitySql().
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

interface CandidatePostRow {
  id: string | number;
  author_user_id: string | number;
  body_text: string | null;
  body_normalized_ar: string | null;
  post_type: string;
  feeling_tag: string | null;
  location_tag: string | null;
  is_live_announcement: boolean;
  reactions_count: number;
  comments_count: number;
  shares_count: number;
  created_at: string | Date;
  is_friend: boolean;
  is_followed: boolean;
  image_count: number;
  video_count: number;
}

/**
 * Facebook-Grade Interest-Based Personalized Feed Ranking Strategy:
 * Combines:
 *  1. Viewer's Explicit Selected Interests (`user_interests.is_explicit = TRUE`)
 *  2. Viewer's Auto-Learned Behavioral Interests (from Reactions, Comments, Shares, Saves)
 *  3. Author Affinity (Friends, Follows, past direct engagement with that author)
 *  4. Media Richness (Playable Videos, Multi-Photo Albums, Single Photos)
 *  5. Community Engagement Quality & Time Decay
 *  6. Author Diversity Reranking (prevents consecutive flooding from a single author)
 * Strictly enforces full ReBAC & bilateral block isolation in SQL.
 */
@Injectable()
export class InterestRankedFeedStrategy {
  public readonly mode: FeedMode = 'interest';

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(RebacService) private readonly rebac: RebacService,
  ) {}

  async fetchRankedPage(
    viewerId: string,
    cursor: string | null,
    limit: number,
    topicFilter?: string | null,
  ): Promise<RankedFeedPage> {
    const offset = cursor && cursor.startsWith('off:') ? Math.max(0, Number(cursor.slice(4)) || 0) : 0;

    // 1. Load viewer's explicit + auto-learned topic interests
    const interestRes = await this.db.query<{
      topic_slug: string;
      weight: number;
      is_explicit: boolean;
    }>(
      `SELECT topic_slug, weight, is_explicit
       FROM user_interests
       WHERE user_id = $1::bigint`,
      [viewerId],
    );

    const explicitSet = new Set<string>();
    const learnedWeights = new Map<string, number>();
    for (const row of interestRes.rows) {
      if (row.is_explicit) explicitSet.add(row.topic_slug);
      if (Number(row.weight) > 0) learnedWeights.set(row.topic_slug, Number(row.weight));
    }

    // 2. Load viewer's recent author affinity (authors whose posts viewer reacted to or commented on)
    const affinityRes = await this.db.query<{ author_id: string | number; interactions: number }>(
      `SELECT author_id, COUNT(*)::int AS interactions FROM (
         SELECT p.author_user_id AS author_id
         FROM reactions r
         JOIN posts p ON p.id = r.target_id
         WHERE r.user_id = $1::bigint AND r.target_type = 'post'
         UNION ALL
         SELECT p.author_user_id AS author_id
         FROM comments c
         JOIN posts p ON p.id = c.post_id
         WHERE c.user_id = $1::bigint AND c.status = 'active'
       ) sub
       WHERE author_id <> $1::bigint
       GROUP BY author_id`,
      [viewerId],
    );
    const authorAffinity = new Map<string, number>();
    for (const row of affinityRes.rows) {
      authorAffinity.set(String(row.author_id), Number(row.interactions));
    }

    // 3. Pull up to 250 ReBAC-safe candidate posts (personal graph + public discovery posts!)
    const candRes = await this.db.query<CandidatePostRow>(
      `SELECT p.id,
              p.author_user_id,
              p.body_text,
              p.body_normalized_ar,
              p.post_type,
              p.feeling_tag,
              p.location_tag,
              p.is_live_announcement,
              p.reactions_count,
              p.comments_count,
              p.shares_count,
              p.created_at,
              EXISTS (
                SELECT 1 FROM friendships f
                WHERE f.user_one_id = LEAST($1::bigint, p.author_user_id)
                  AND f.user_two_id = GREATEST($1::bigint, p.author_user_id)
              ) AS is_friend,
              EXISTS (
                SELECT 1 FROM follows fo
                WHERE fo.follower_user_id = $1::bigint
                  AND fo.followed_user_id = p.author_user_id
                  AND fo.status = 'active'
              ) AS is_followed,
              COALESCE((
                SELECT COUNT(*)::int FROM post_media pm
                JOIN media_assets ma ON ma.id = pm.media_asset_id
                WHERE pm.post_id = p.id AND ma.media_type = 'image'
              ), 0) AS image_count,
              COALESCE((
                SELECT COUNT(*)::int FROM post_media pm
                JOIN media_assets ma ON ma.id = pm.media_asset_id
                WHERE pm.post_id = p.id AND ma.media_type = 'video'
              ), 0) AS video_count
       FROM posts p
       JOIN users au ON au.id = p.author_user_id
       WHERE p.group_id IS NULL
         AND p.page_id IS NULL
         AND ${this.rebac.postVisibilitySql('p', 'au', '$1::bigint')}
         AND (
           p.author_user_id = $1::bigint
           OR p.audience = 'public'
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
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT 250`,
      [viewerId],
    );

    const nowMs = Date.now();
    const normalizedFilter = topicFilter && topicFilter !== 'all' ? topicFilter.trim() : null;

    interface ScoredCandidate {
      postId: string;
      authorId: string;
      matchedTopics: string[];
      baseScore: number;
      reasonAr: string | null;
      reasonEn: string | null;
      createdAtMs: number;
    }

    const scored: ScoredCandidate[] = [];

    for (const row of candRes.rows) {
      const postId = String(row.id);
      const authorId = String(row.author_user_id);
      const imgCount = Number(row.image_count ?? 0);
      const vidCount = Number(row.video_count ?? 0);
      const topics = classifyPostTopics({
        bodyText: row.body_text,
        bodyNormalizedAr: row.body_normalized_ar,
        locationTag: row.location_tag,
        feelingTag: row.feeling_tag,
        hasVideo: vidCount > 0,
        isLiveAnnouncement: Boolean(row.is_live_announcement),
      });

      // Strict topic chip filter when user taps a specific interest pill
      if (normalizedFilter && !topics.includes(normalizedFilter)) {
        continue;
      }

      const createdAtMs = new Date(row.created_at).getTime();
      const ageHours = Math.max(0, (nowMs - createdAtMs) / 3_600_000);
      const isSelf = authorId === viewerId;

      // Signal A: Explicit Interest Match
      let explicitBoost = 0;
      let topExplicitSlug: string | null = null;
      for (const slug of topics) {
        if (explicitSet.has(slug)) {
          explicitBoost += 45;
          if (!topExplicitSlug) topExplicitSlug = slug;
        }
      }
      explicitBoost = Math.min(explicitBoost, 95);

      // Signal B: Learned Behavioral Interest Match
      let learnedBoost = 0;
      let topLearnedSlug: string | null = null;
      let maxLearnedWeight = 0;
      for (const slug of topics) {
        const w = learnedWeights.get(slug) ?? 0;
        if (w > 0) {
          learnedBoost += 16 * Math.log2(1 + w);
          if (w > maxLearnedWeight) {
            maxLearnedWeight = w;
            topLearnedSlug = slug;
          }
        }
      }
      learnedBoost = Math.min(learnedBoost, 65);

      // Signal C: Relationship & Author Affinity
      let socialBoost = 0;
      if (row.is_friend) socialBoost += 18;
      else if (row.is_followed) socialBoost += 12;
      const pastInteractions = authorAffinity.get(authorId) ?? 0;
      if (pastInteractions > 0) {
        socialBoost += Math.min(28, 10 * Math.log2(1 + pastInteractions));
      }

      // Signal D: Media Richness (Videos > Albums > Photos)
      let mediaBoost = 0;
      if (vidCount > 0) mediaBoost = 10;
      else if (imgCount >= 2) mediaBoost = 8;
      else if (imgCount === 1) mediaBoost = 5;

      // Signal E: Engagement Quality
      const weightedEng =
        Number(row.reactions_count ?? 0) * 1.5 +
        Number(row.comments_count ?? 0) * 2.5 +
        Number(row.shares_count ?? 0) * 3.0;
      const engagementBoost = 6 * Math.log2(1 + weightedEng);

      // Signal F: Self-Post Freshness Grace (posts you just published stay on top!)
      const selfFreshBoost = isSelf && ageHours < 0.25 ? 85 : isSelf && ageHours < 2 ? 22 : 0;

      // Combine with gentle time decay so fresh posts rise while strong interest matches win
      const rawScore = 10 + explicitBoost + learnedBoost + socialBoost + mediaBoost + engagementBoost + selfFreshBoost;
      const timeDecay = Math.pow(1 + ageHours / 36, 0.72);
      const baseScore = Number((rawScore / timeDecay).toFixed(3));

      // Compute transparent human-friendly Arabic/English interest reason pill
      let reasonAr: string | null = null;
      let reasonEn: string | null = null;
      if (normalizedFilter && INTEREST_TOPIC_BY_SLUG[normalizedFilter]) {
        const def = INTEREST_TOPIC_BY_SLUG[normalizedFilter];
        reasonAr = `${def.emoji} ${def.ar}`;
        reasonEn = `${def.emoji} ${def.en}`;
      } else if (topExplicitSlug && INTEREST_TOPIC_BY_SLUG[topExplicitSlug]) {
        const def = INTEREST_TOPIC_BY_SLUG[topExplicitSlug];
        reasonAr = `اهتمامك: ${def.emoji} ${def.ar}`;
        reasonEn = `Your interest: ${def.emoji} ${def.en}`;
      } else if (topLearnedSlug && INTEREST_TOPIC_BY_SLUG[topLearnedSlug]) {
        const def = INTEREST_TOPIC_BY_SLUG[topLearnedSlug];
        reasonAr = `بناءً على تفاعلك · ${def.emoji} ${def.ar}`;
        reasonEn = `Based on your activity · ${def.emoji} ${def.en}`;
      } else if (topics.length > 0 && INTEREST_TOPIC_BY_SLUG[topics[0]]) {
        const def = INTEREST_TOPIC_BY_SLUG[topics[0]];
        reasonAr = `${def.emoji} ${def.ar}`;
        reasonEn = `${def.emoji} ${def.en}`;
      }

      scored.push({
        postId,
        authorId,
        matchedTopics: topics,
        baseScore,
        reasonAr,
        reasonEn,
        createdAtMs,
      });
    }

    // 4. Greedy Author-Diversity Reranking (prevents single-author monotonic flooding!)
    const remaining = [...scored].sort((a, b) => b.baseScore - a.baseScore || b.createdAtMs - a.createdAtMs);
    const ordered: ScoredCandidate[] = [];
    const shownByAuthor = new Map<string, number>();
    let lastAuthorId: string | null = null;
    let consecutiveSameAuthor = 0;

    const targetNeeded = Math.min(remaining.length, offset + limit + 1);
    while (ordered.length < targetNeeded && remaining.length > 0) {
      let bestIdx = 0;
      let bestEffective = -Infinity;
      const scanWindow = Math.min(remaining.length, 32);

      for (let i = 0; i < scanWindow; i++) {
        const cand = remaining[i];
        let penalty = (shownByAuthor.get(cand.authorId) ?? 0) * 3.5;
        if (cand.authorId === lastAuthorId) {
          penalty += (consecutiveSameAuthor >= 2 ? 32 : 16);
        }
        const effective = cand.baseScore - penalty;
        if (effective > bestEffective) {
          bestEffective = effective;
          bestIdx = i;
        }
      }

      const [picked] = remaining.splice(bestIdx, 1);
      ordered.push(picked);
      shownByAuthor.set(picked.authorId, (shownByAuthor.get(picked.authorId) ?? 0) + 1);
      if (picked.authorId === lastAuthorId) {
        consecutiveSameAuthor += 1;
      } else {
        lastAuthorId = picked.authorId;
        consecutiveSameAuthor = 1;
      }
    }

    const pageSlice = ordered.slice(offset, offset + limit);
    const hasMore = ordered.length > offset + limit;

    return {
      items: pageSlice.map((c) => ({
        postId: c.postId,
        matchedTopics: c.matchedTopics,
        interestScore: c.baseScore,
        interestReasonAr: c.reasonAr,
        interestReasonEn: c.reasonEn,
      })),
      nextCursor: hasMore ? `off:${offset + limit}` : null,
      hasMore,
    };
  }
}
