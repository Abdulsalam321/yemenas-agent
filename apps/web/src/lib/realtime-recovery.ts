'use client';

import { InfiniteData, QueryClient } from '@tanstack/react-query';
import { NotificationItemDTO, RealtimeDirectMessagePayload } from '@yamna/shared';
import { ApiEnvelopeSuccess, apiRequest, authSession, YamnaApiError } from './api';
import type { AuthSessionManager } from './auth-session';
import { decodeJwtSubjectHint, NotificationsInboxCacheData } from './query-client';
import { queryKeys } from './query-keys';

export type RealtimeRecoveryReason = 'reconnect' | 'visibility' | 'network_online';

export type RecoveryApiFetcher = <T>(
  path: string,
  opts: { token: string },
) => Promise<ApiEnvelopeSuccess<T>>;

export interface RecoveryRunSummary {
  reason: RealtimeRecoveryReason;
  skipped: boolean;
  notificationsAdded: number;
  messagesAdded: number;
  commentsAdded: number;
  groupPostsAdded: number;
  purgedUnauthorizedCount: number;
}

const NUMERIC_ID = /^\d{1,19}$/;

export function compareNumericId(a: string, b: string): number {
  const aValid = NUMERIC_ID.test(a);
  const bValid = NUMERIC_ID.test(b);
  if (aValid && bValid) {
    const ba = BigInt(a);
    const bb = BigInt(b);
    return ba < bb ? -1 : ba > bb ? 1 : 0;
  }
  return a.localeCompare(b);
}

export function maxNumericId(ids: Iterable<string>): string | null {
  let maxVal: bigint | null = null;
  for (const id of ids) {
    if (!NUMERIC_ID.test(id)) continue;
    const v = BigInt(id);
    if (maxVal === null || v > maxVal) {
      maxVal = v;
    }
  }
  return maxVal !== null ? maxVal.toString() : null;
}

export function mergeNotificationsForward(
  existing: NotificationsInboxCacheData | undefined,
  incoming: NotificationItemDTO[],
  authoritativeUnreadCount: number | undefined,
  limit = 20,
): { next: NotificationsInboxCacheData; addedCount: number } {
  const map = new Map<string, NotificationItemDTO>();
  for (const item of existing?.items ?? []) {
    map.set(item.id, item);
  }
  let addedCount = 0;
  for (const item of incoming) {
    if (!map.has(item.id)) {
      addedCount += 1;
    }
    map.set(item.id, item);
  }
  const sortedDesc = Array.from(map.values())
    .sort((a, b) => compareNumericId(b.id, a.id))
    .slice(0, limit);

  const unreadCount =
    typeof authoritativeUnreadCount === 'number'
      ? authoritativeUnreadCount
      : existing?.unreadCount ?? sortedDesc.filter((n) => !n.readAt).length;

  return {
    next: { items: sortedDesc, unreadCount },
    addedCount,
  };
}

export function mergeDirectMessagesForward(
  existing: RealtimeDirectMessagePayload[],
  incoming: RealtimeDirectMessagePayload[],
): { next: RealtimeDirectMessagePayload[]; addedCount: number } {
  const rank = (s?: string | null): number =>
    s === 'read' ? 2 : s === 'delivered' ? 1 : 0;
  const map = new Map<string, RealtimeDirectMessagePayload>();
  for (const m of existing) {
    map.set(m.id, m);
  }
  let addedCount = 0;
  for (const m of incoming) {
    const prev = map.get(m.id);
    if (!prev) {
      addedCount += 1;
      map.set(m.id, m);
    } else {
      const mergedReadAt = m.readAt ?? prev.readAt ?? null;
      const mergedDeliveredAt = m.deliveredAt ?? prev.deliveredAt ?? null;
      const bestRank = Math.max(
        rank(prev.deliveryStatus),
        rank(m.deliveryStatus),
        mergedReadAt ? 2 : mergedDeliveredAt ? 1 : 0,
      );
      const merged: Record<string, unknown> = {
        ...prev,
        ...m,
        readAt: mergedReadAt,
        deliveredAt: mergedDeliveredAt,
        deliveryStatus: bestRank >= 2 ? 'read' : bestRank === 1 ? 'delivered' : 'sent',
      };
      if (NUMERIC_ID.test(m.id)) {
        delete merged.localStatus;
        delete merged.localError;
      }
      map.set(m.id, merged as unknown as RealtimeDirectMessagePayload);
    }
  }
  const sortedAsc = Array.from(map.values()).sort((a, b) => compareNumericId(a.id, b.id));
  return { next: sortedAsc, addedCount };
}

export function collectCommentIds(comments: any[]): string[] {
  const ids: string[] = [];
  for (const c of comments) {
    if (c?.id) ids.push(String(c.id));
    if (Array.isArray(c?.replies)) {
      for (const r of c.replies) {
        if (r?.id) ids.push(String(r.id));
      }
    }
  }
  return ids;
}

export function mergeCommentsForward(
  existingRoots: any[],
  incoming: any[],
): { next: any[]; addedCount: number } {
  const existingIds = new Set<string>(collectCommentIds(existingRoots));
  const roots = existingRoots.map((c) => ({
    ...c,
    replies: Array.isArray(c.replies) ? c.replies.slice() : [],
  }));
  const rootById = new Map<string, any>();
  for (const r of roots) {
    rootById.set(String(r.id), r);
  }

  let addedCount = 0;

  const insertSingle = (item: any) => {
    const id = String(item.id);
    if (existingIds.has(id)) return;
    existingIds.add(id);
    addedCount += 1;

    if (!item.parentCommentId) {
      const copy = {
        ...item,
        replies: Array.isArray(item.replies) ? [] : [],
      };
      roots.push(copy);
      rootById.set(id, copy);
      if (Array.isArray(item.replies)) {
        for (const child of item.replies) {
          insertSingle(child);
        }
      }
      return;
    }

    const parent = rootById.get(String(item.parentCommentId));
    if (parent) {
      parent.replies.push(item);
      parent.replies.sort((a: any, b: any) => compareNumericId(String(a.id), String(b.id)));
    } else {
      // Defensive fallback if parent is missing locally
      roots.push({ ...item, replies: Array.isArray(item.replies) ? item.replies : [] });
    }
  };

  for (const item of incoming) {
    insertSingle(item);
  }

  roots.sort((a, b) => compareNumericId(String(a.id), String(b.id)));
  return { next: roots, addedCount };
}

export function mergeGroupPostsForward(
  existing: any[],
  incoming: any[],
): { next: any[]; addedCount: number } {
  const map = new Map<string, any>();
  for (const p of existing) {
    map.set(String(p.id), p);
  }
  let addedCount = 0;
  for (const p of incoming) {
    const id = String(p.id);
    if (!map.has(id)) {
      addedCount += 1;
    }
    map.set(id, p);
  }
  const sortedDesc = Array.from(map.values()).sort((a, b) =>
    compareNumericId(String(b.id), String(a.id)),
  );
  return { next: sortedDesc, addedCount };
}

function isUnauthorizedOrMissingError(err: unknown): boolean {
  if (err instanceof YamnaApiError) {
    return err.status === 403 || err.status === 404;
  }
  const status = (err as { status?: number; statusCode?: number } | null)?.status ??
    (err as { statusCode?: number } | null)?.statusCode;
  return status === 403 || status === 404;
}

function removePostFromHomeFeed(queryClient: QueryClient, postId: string): void {
  queryClient.setQueriesData<InfiniteData<{ data: any[]; meta: any }>>(
    { queryKey: ['feed', 'home'] },
    (prev) => {
      if (!prev || !Array.isArray(prev.pages)) return prev;
      return {
        ...prev,
        pages: prev.pages.map((page) => ({
          ...page,
          data: Array.isArray(page.data) ? page.data.filter((p) => p.id !== postId) : page.data,
        })),
      };
    },
  );
}

function incrementHomeFeedCommentCount(queryClient: QueryClient, postId: string, delta: number): void {
  if (delta <= 0) return;
  queryClient.setQueryData<any>(queryKeys.feed.post(postId), (prev: any) =>
    prev ? { ...prev, commentsCount: (prev.commentsCount || 0) + delta } : prev,
  );
  queryClient.setQueriesData<InfiniteData<{ data: any[]; meta: any }>>(
    { queryKey: ['feed', 'home'] },
    (prev) => {
      if (!prev || !Array.isArray(prev.pages)) return prev;
      return {
        ...prev,
        pages: prev.pages.map((page) => ({
          ...page,
          data: Array.isArray(page.data)
            ? page.data.map((p) =>
                p.id === postId ? { ...p, commentsCount: (p.commentsCount || 0) + delta } : p,
              )
            : page.data,
        })),
      };
    },
  );
}

export interface RealtimeRecoveryCoordinatorOptions {
  queryClient: QueryClient;
  sessionManager?: AuthSessionManager;
  fetcher?: RecoveryApiFetcher;
  coalesceMs?: number;
  /** Phase 2C: Returns the peerUserId of the single actively open conversation (or null if none is open). */
  getActiveThreadPeerId?: () => string | null;
}

/**
 * Coalesced, `sinceId`-powered forward recovery coordinator (Phase P4 + Phase 2C).
 *
 * Guarantees:
 *  - Coalesces simultaneous reconnect + visibility + network_online triggers into ONE run.
 *  - Phase 2C Active-Only DM Catch-Up: recovers `?sinceId=` strictly for the SINGLE actively open
 *    conversation (`activeThreadPeerId`) and NEVER loops over background cached threads!
 *  - Recovery is 100% read-only (never calls `POST /read` or mutates read watermarks).
 *  - Reconciles authoritative `unreadCount` from server metadata and invalidates inbox + requests.
 *  - Purges unauthorized caches immediately if access was revoked while offline (403/404).
 *  - Guards against mid-recovery logout or account switch (zero cross-user leakage).
 *  - NEVER auto-refetches `queryKeys.feed.home` (preserves active reading viewport stability).
 */
export class RealtimeRecoveryCoordinator {
  private readonly queryClient: QueryClient;
  private readonly sessionManager: AuthSessionManager;
  private readonly fetcher: RecoveryApiFetcher;
  private readonly coalesceMs: number;
  private readonly externalActiveThreadGetter?: () => string | null;

  private activeThreadPeerId: string | null = null;
  private lastCompletedAtMs = 0;
  private inFlight: Promise<RecoveryRunSummary> | null = null;

  constructor(options: RealtimeRecoveryCoordinatorOptions) {
    this.queryClient = options.queryClient;
    this.sessionManager = options.sessionManager ?? authSession;
    this.fetcher =
      options.fetcher ??
      (<T>(path: string, opts: { token: string }) => apiRequest<T>(path, { token: opts.token }));
    this.coalesceMs = options.coalesceMs ?? 750;
    this.externalActiveThreadGetter = options.getActiveThreadPeerId;
  }

  public setActiveThreadPeerId(peerId: string | null): void {
    this.activeThreadPeerId = peerId && NUMERIC_ID.test(peerId) ? peerId : null;
  }

  public getActiveThreadPeerId(): string | null {
    const resolved = this.externalActiveThreadGetter
      ? this.externalActiveThreadGetter()
      : this.activeThreadPeerId;
    return resolved && NUMERIC_ID.test(resolved) ? resolved : null;
  }

  public trigger(reason: RealtimeRecoveryReason): Promise<RecoveryRunSummary> {
    if (this.inFlight) {
      return this.inFlight;
    }

    const now = Date.now();
    if (this.coalesceMs > 0 && now - this.lastCompletedAtMs < this.coalesceMs) {
      return Promise.resolve({
        reason,
        skipped: true,
        notificationsAdded: 0,
        messagesAdded: 0,
        commentsAdded: 0,
        groupPostsAdded: 0,
        purgedUnauthorizedCount: 0,
      });
    }

    const runPromise = this.executeRecovery(reason).finally(() => {
      this.inFlight = null;
      this.lastCompletedAtMs = Date.now();
    });
    this.inFlight = runPromise;
    return runPromise;
  }

  private isSessionStillMatching(expectedSubject: string | null): boolean {
    const activeToken = this.sessionManager.getAccessToken();
    if (!activeToken) return false;
    const currentSubject = decodeJwtSubjectHint(activeToken);
    if (expectedSubject && currentSubject && expectedSubject !== currentSubject) {
      return false;
    }
    return true;
  }

  private async executeRecovery(reason: RealtimeRecoveryReason): Promise<RecoveryRunSummary> {
    const summary: RecoveryRunSummary = {
      reason,
      skipped: false,
      notificationsAdded: 0,
      messagesAdded: 0,
      commentsAdded: 0,
      groupPostsAdded: 0,
      purgedUnauthorizedCount: 0,
    };

    const token = this.sessionManager.getAccessToken();
    if (!token) {
      summary.skipped = true;
      return summary;
    }
    const expectedSubject = decodeJwtSubjectHint(token);

    // 1. Notifications forward catch-up (?sinceId=<maxId>)
    const notifKey = queryKeys.notifications.inbox(20);
    const cachedNotifs = this.queryClient.getQueryData<NotificationsInboxCacheData>(notifKey);
    const maxNotifId = cachedNotifs ? maxNumericId(cachedNotifs.items.map((n) => n.id)) : null;

    if (maxNotifId) {
      try {
        const res = await this.fetcher<NotificationItemDTO[]>(
          `/notifications?sinceId=${encodeURIComponent(maxNotifId)}&limit=50`,
          { token },
        );
        if (!this.isSessionStillMatching(expectedSubject)) return summary;
        if (res.meta.hasMore) {
          // User missed > 50 notifications while offline -> full authoritative inbox refresh
          void this.queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });
        } else {
          const latestCached = this.queryClient.getQueryData<NotificationsInboxCacheData>(notifKey);
          const merged = mergeNotificationsForward(
            latestCached,
            res.data,
            res.meta.unreadCount,
            20,
          );
          this.queryClient.setQueryData<NotificationsInboxCacheData>(notifKey, merged.next);
          summary.notificationsAdded += merged.addedCount;
        }
      } catch {
        if (this.isSessionStillMatching(expectedSubject)) {
          void this.queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });
        }
      }
    } else {
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });
    }

    // 2. Phase 2C Active-Only DM Thread forward catch-up (?sinceId=<maxMsgId>) + inbox/requests refresh
    //    NEVER iterates over background cached threads; strictly read-only (zero read watermark mutation!)
    const activePeerId = this.getActiveThreadPeerId();
    if (activePeerId) {
      const threadKey = queryKeys.messages.thread(activePeerId);
      const cachedThread = this.queryClient.getQueryData<RealtimeDirectMessagePayload[]>(threadKey);
      const maxMsgId = Array.isArray(cachedThread)
        ? maxNumericId(cachedThread.map((m) => m.id))
        : null;

      if (maxMsgId) {
        try {
          const res = await this.fetcher<RealtimeDirectMessagePayload[]>(
            `/messages/${encodeURIComponent(activePeerId)}?sinceId=${encodeURIComponent(maxMsgId)}`,
            { token },
          );
          if (!this.isSessionStillMatching(expectedSubject)) return summary;
          const latest =
            this.queryClient.getQueryData<RealtimeDirectMessagePayload[]>(threadKey) ??
            cachedThread ??
            [];
          const merged = mergeDirectMessagesForward(latest, res.data);
          this.queryClient.setQueryData<RealtimeDirectMessagePayload[]>(threadKey, merged.next);
          summary.messagesAdded += merged.addedCount;
        } catch (err) {
          if (!this.isSessionStillMatching(expectedSubject)) return summary;
          if (isUnauthorizedOrMissingError(err)) {
            this.queryClient.removeQueries({ queryKey: threadKey });
            this.queryClient.removeQueries({ queryKey: queryKeys.messages.threadMeta(activePeerId) });
            summary.purgedUnauthorizedCount += 1;
          }
        }
      }
    }
    if (this.isSessionStillMatching(expectedSubject)) {
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.messages.requests() });
      void this.queryClient.invalidateQueries({ queryKey: ['messages', 'list'] });
    }

    // 3. Open Post Comments forward catch-up (?sinceId=<maxCommentId>)
    const commentEntries = this.queryClient.getQueriesData<any[]>({
      queryKey: ['feed', 'comments'],
    });
    for (const [key, cachedComments] of commentEntries) {
      const postId = typeof key[2] === 'string' ? key[2] : '';
      if (!NUMERIC_ID.test(postId) || !Array.isArray(cachedComments)) continue;
      const maxCommentId = maxNumericId(collectCommentIds(cachedComments));
      const url = maxCommentId
        ? `/posts/${encodeURIComponent(postId)}/comments?sinceId=${encodeURIComponent(maxCommentId)}`
        : `/posts/${encodeURIComponent(postId)}/comments`;

      try {
        const res = await this.fetcher<any[]>(url, { token });
        if (!this.isSessionStillMatching(expectedSubject)) return summary;
        const latest =
          this.queryClient.getQueryData<any[]>(queryKeys.feed.comments(postId)) ?? cachedComments;
        const merged = mergeCommentsForward(latest, res.data);
        this.queryClient.setQueryData<any[]>(queryKeys.feed.comments(postId), merged.next);
        if (merged.addedCount > 0) {
          incrementHomeFeedCommentCount(this.queryClient, postId, merged.addedCount);
          summary.commentsAdded += merged.addedCount;
        }
      } catch (err) {
        if (!this.isSessionStillMatching(expectedSubject)) return summary;
        if (isUnauthorizedOrMissingError(err)) {
          // Post was deleted, audience-tightened, or author blocked viewer while offline -> purge!
          this.queryClient.removeQueries({ queryKey: queryKeys.feed.comments(postId) });
          this.queryClient.removeQueries({ queryKey: queryKeys.feed.post(postId) });
          removePostFromHomeFeed(this.queryClient, postId);
          summary.purgedUnauthorizedCount += 1;
        }
      }
    }

    // 4. Active Group Posts forward catch-up (?sinceId=<maxPostId>)
    const groupPostEntries = this.queryClient.getQueriesData<any[]>({
      queryKey: ['groups', 'posts'],
    });
    for (const [key, cachedGroupPosts] of groupPostEntries) {
      const groupId = typeof key[2] === 'string' ? key[2] : '';
      if (!NUMERIC_ID.test(groupId) || !Array.isArray(cachedGroupPosts)) continue;
      const maxPostId = maxNumericId(cachedGroupPosts.map((p) => String(p.id)));
      const url = maxPostId
        ? `/groups/${encodeURIComponent(groupId)}/posts?sinceId=${encodeURIComponent(maxPostId)}`
        : `/groups/${encodeURIComponent(groupId)}/posts`;

      try {
        const res = await this.fetcher<any[]>(url, { token });
        if (!this.isSessionStillMatching(expectedSubject)) return summary;
        const latest =
          this.queryClient.getQueryData<any[]>(queryKeys.groups.posts(groupId)) ?? cachedGroupPosts;
        const merged = mergeGroupPostsForward(latest, res.data);
        this.queryClient.setQueryData<any[]>(queryKeys.groups.posts(groupId), merged.next);
        summary.groupPostsAdded += merged.addedCount;
      } catch (err) {
        if (!this.isSessionStillMatching(expectedSubject)) return summary;
        if (isUnauthorizedOrMissingError(err)) {
          // Viewer lost access to private group while offline -> purge sensitive cached posts!
          this.queryClient.removeQueries({ queryKey: queryKeys.groups.posts(groupId) });
          this.queryClient.removeQueries({
            queryKey: queryKeys.groups.members(groupId, 'pending'),
          });
          void this.queryClient.invalidateQueries({ queryKey: queryKeys.groups.detail(groupId) });
          summary.purgedUnauthorizedCount += 1;
        }
      }
    }

    // 5. Reconcile friend requests (never invalidates active Home Feed viewport!)
    if (this.isSessionStillMatching(expectedSubject)) {
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.friends.all });
    }

    return summary;
  }
}
