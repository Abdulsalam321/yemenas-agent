import { InfiniteData, QueryClient } from '@tanstack/react-query';
import { ApiEnvelopeSuccess, AuthSessionError, YamnaApiError } from './api';
import { NotificationItem } from './notifications';

export const YAMNA_QUERY_DEFAULTS = {
  /** Keep freshly fetched social views warm across tab switches (30s) */
  staleTime: 30_000,
  /** Retain inactive cached views in memory for instant back-navigation (5m) */
  gcTime: 300_000,
  /** Maximum retries strictly for transient 5xx / network failures */
  maxTransientRetries: 1,
} as const;

export function isAbortLikeError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = 'name' in error ? String((error as { name?: unknown }).name) : '';
  return name === 'AbortError' || name === 'CanceledError';
}

/**
 * Controlled retry policy:
 *  - NEVER retries aborted/cancelled requests.
 *  - NEVER retries 4xx client/auth/permission/validation/rate-limit errors (400..499).
 *  - Retries transient 5xx or offline/network errors at most once (`failureCount < 1`).
 */
export function shouldRetryYamnaQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= YAMNA_QUERY_DEFAULTS.maxTransientRetries) {
    return false;
  }
  if (isAbortLikeError(error)) {
    return false;
  }
  if (error instanceof YamnaApiError || error instanceof AuthSessionError) {
    if (error.status >= 400 && error.status < 500) {
      return false;
    }
  }
  return true;
}

/**
 * Creates a fresh, isolated TanStack Query v5 client with safe defaults.
 * Always instantiate per browser session (never share a module-level singleton during SSR).
 */
export function createYamnaQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: YAMNA_QUERY_DEFAULTS.staleTime,
        gcTime: YAMNA_QUERY_DEFAULTS.gcTime,
        retry: shouldRetryYamnaQuery,
        retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 4000),
        refetchOnWindowFocus: false,
        refetchOnReconnect: true,
      },
      mutations: {
        retry: 0,
      },
    },
  });
}

/**
 * Cancels all in-flight queries and wipes all user-scoped cached data immediately.
 * Prevents stale data from leaking across logout or account switching.
 */
export async function clearUserQueryCache(queryClient: QueryClient): Promise<void> {
  await queryClient.cancelQueries();
  queryClient.clear();
}

/**
 * Best-effort JWT `sub` claim extractor used purely as a client-side cache-isolation
 * hint to detect cross-tab account switches. Never trusted for security decisions.
 */
export function decodeJwtSubjectHint(token: string | null | undefined): string | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const decoded =
      typeof atob === 'function'
        ? atob(padded)
        : typeof Buffer !== 'undefined'
          ? Buffer.from(padded, 'base64').toString('utf8')
          : null;
    if (!decoded) return null;
    const payload = JSON.parse(decoded) as { sub?: unknown };
    return typeof payload.sub === 'string' && payload.sub.length > 0 ? payload.sub : null;
  } catch {
    return null;
  }
}

// ============================================================================
// Pure, Deterministically Testable Optimistic Cache Updaters (with Rollback)
// ============================================================================

export type OptimisticReactionType = 'like' | 'love' | 'haha' | 'wow' | 'sad' | 'angry';

export interface ReactablePostLike {
  id: string;
  reactionsCount: number;
  reactionBreakdown: Record<OptimisticReactionType, number>;
  viewerReaction: OptimisticReactionType | null;
}

/**
 * Applies exact add / switch / remove reaction semantics to a single post item,
 * matching backend `ContentService.toggleReaction` rules.
 */
export function applyOptimisticPostReactionToItem<T extends ReactablePostLike>(
  post: T,
  reactionType: OptimisticReactionType,
): T {
  const prev = post.viewerReaction;
  const breakdown: Record<OptimisticReactionType, number> = { ...post.reactionBreakdown };

  if (prev === reactionType) {
    // Toggle off (remove)
    breakdown[reactionType] = Math.max(0, (breakdown[reactionType] ?? 0) - 1);
    return {
      ...post,
      viewerReaction: null,
      reactionsCount: Math.max(0, post.reactionsCount - 1),
      reactionBreakdown: breakdown,
    };
  }

  if (prev === null) {
    // Fresh addition
    breakdown[reactionType] = (breakdown[reactionType] ?? 0) + 1;
    return {
      ...post,
      viewerReaction: reactionType,
      reactionsCount: post.reactionsCount + 1,
      reactionBreakdown: breakdown,
    };
  }

  // Switch from `prev` to `reactionType` (total count unchanged)
  breakdown[prev] = Math.max(0, (breakdown[prev] ?? 0) - 1);
  breakdown[reactionType] = (breakdown[reactionType] ?? 0) + 1;
  return {
    ...post,
    viewerReaction: reactionType,
    reactionBreakdown: breakdown,
  };
}

export function applyOptimisticPostReactionToFeedPages<T extends ReactablePostLike>(
  data: InfiniteData<ApiEnvelopeSuccess<T[]>> | undefined,
  postId: string,
  reactionType: OptimisticReactionType,
): InfiniteData<ApiEnvelopeSuccess<T[]>> | undefined {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      data: page.data.map((post) =>
        post.id === postId ? applyOptimisticPostReactionToItem(post, reactionType) : post,
      ),
    })),
  };
}

export interface NotificationsInboxCacheData {
  items: NotificationItem[];
  unreadCount: number;
}

export function applyOptimisticNotificationRead(
  prev: NotificationsInboxCacheData | undefined,
  notificationId: string,
  nowIso = new Date().toISOString(),
): NotificationsInboxCacheData | undefined {
  if (!prev) return prev;
  let decremented = false;
  const items = prev.items.map((item) => {
    if (item.id === notificationId && !item.readAt) {
      decremented = true;
      return { ...item, readAt: nowIso };
    }
    return item;
  });
  return {
    items,
    unreadCount: decremented ? Math.max(0, prev.unreadCount - 1) : prev.unreadCount,
  };
}

export function applyOptimisticNotificationReadAll(
  prev: NotificationsInboxCacheData | undefined,
  nowIso = new Date().toISOString(),
): NotificationsInboxCacheData | undefined {
  if (!prev) return prev;
  return {
    items: prev.items.map((item) => (item.readAt ? item : { ...item, readAt: nowIso })),
    unreadCount: 0,
  };
}

export interface ReactableReelLike {
  id: string;
  viewerHasLiked: boolean;
  likesCount: number;
  viewerHasSaved: boolean;
  savesCount: number;
}

export function applyOptimisticReelLike<T extends ReactableReelLike>(
  reels: T[] | undefined,
  reelId: string,
): T[] | undefined {
  if (!reels) return reels;
  return reels.map((r) => {
    if (r.id !== reelId) return r;
    const nextLiked = !r.viewerHasLiked;
    return {
      ...r,
      viewerHasLiked: nextLiked,
      likesCount: Math.max(0, r.likesCount + (nextLiked ? 1 : -1)),
    };
  });
}

export function applyOptimisticReelSave<T extends ReactableReelLike>(
  reels: T[] | undefined,
  reelId: string,
): T[] | undefined {
  if (!reels) return reels;
  return reels.map((r) => {
    if (r.id !== reelId) return r;
    const nextSaved = !r.viewerHasSaved;
    return {
      ...r,
      viewerHasSaved: nextSaved,
      savesCount: Math.max(0, r.savesCount + (nextSaved ? 1 : -1)),
    };
  });
}
