'use client';

import { InfiniteData, QueryClient } from '@tanstack/react-query';
import {
  NotificationItemDTO,
  REALTIME_ENVELOPE_EVENT,
  REALTIME_EVENT_TYPES,
  REALTIME_NAMESPACE,
  REALTIME_PROTOCOL_VERSION,
  RealtimeCachePurgePayload,
  RealtimeCommentCreatedPayload,
  RealtimeCommentDeletedPayload,
  RealtimeCommentUpdatedPayload,
  RealtimeDirectMessagePayload,
  RealtimeDmDeliveredPayload,
  RealtimeDmDeletedPayload,
  RealtimeDmPinnedPayload,
  RealtimeDmReactionUpdatedPayload,
  RealtimeDmReadPayload,
  RealtimeDmUpdatedPayload,
  RealtimeEventEnvelope,
  RealtimeGroupMembershipUpdatedPayload,
  RealtimeMessageRequestAcceptedPayload,
  RealtimeMessageRequestCreatedPayload,
  RealtimeMessageRequestRejectedPayload,
  RealtimeMessageRequestUpdatedPayload,
  RealtimeMessagingCachePurgePayload,
  RealtimePostAudienceChangedPayload,
  RealtimePostDeletedPayload,
  RealtimePostRemovedPayload,
  RealtimePostSharedPayload,
  RealtimePostUpdatedPayload,
  RealtimeReactionUpdatedPayload,
  RealtimeSessionRevokedPayload,
} from '@yamna/shared';
import { io as createIoClient, ManagerOptions, Socket, SocketOptions } from 'socket.io-client';
import { API_BASE_URL, authSession } from './api';
import type { AuthSessionManager } from './auth-session';
import {
  applyOptimisticNotificationRead,
  applyOptimisticNotificationReadAll,
  decodeJwtSubjectHint,
  NotificationsInboxCacheData,
} from './query-client';
import { queryKeys } from './query-keys';
import type { RealtimeRecoveryReason } from './realtime-recovery';

export type RealtimeConnectionStatus = 'disconnected' | 'connecting' | 'connected';

export const PRESENCE_HEARTBEAT_INTERVAL_MS = 30_000;

export const REALTIME_RECONNECT_CONFIG = {
  reconnection: true,
  reconnectionDelay: 1_000,
  reconnectionDelayMax: 30_000,
  randomizationFactor: 0.5,
  transports: ['websocket', 'polling'] as ('websocket' | 'polling')[],
} as const;

const TERMINAL_SOCKET_REVOKE_REASONS = new Set([
  'AUTH_SESSION_REVOKED',
  'AUTH_SESSION_INVALIDATED',
  'TOKEN_REUSE_DETECTED',
  'ACCOUNT_SUSPENDED',
  'ACCOUNT_DEACTIVATED',
  'ACCOUNT_DELETED',
]);

const VERSIONED_STATE_EVENT_TYPES = new Set<string>([
  REALTIME_EVENT_TYPES.POST_UPDATED,
  REALTIME_EVENT_TYPES.REACTION_UPDATED,
  REALTIME_EVENT_TYPES.PRESENCE_CHANGED,
]);

export function resolveRealtimeEndpoint(apiBaseUrl: string): string {
  const base = apiBaseUrl.replace(/\/api\/v1\/?$/, '');
  return `${base}${REALTIME_NAMESPACE}`;
}

/**
 * Bounded eventId deduplicator (LRU/FIFO ring buffer) preventing duplicate processing
 * across reconnects or repeated emissions while guaranteeing bounded memory.
 */
export class SeenEventIdDeduplicator {
  private readonly seen = new Set<string>();
  private readonly maxSize: number;

  constructor(maxSize = 500) {
    this.maxSize = Math.max(16, maxSize);
  }

  markIfNew(eventId: string): boolean {
    if (!eventId) return true;
    if (this.seen.has(eventId)) return false;
    this.seen.add(eventId);
    while (this.seen.size > this.maxSize) {
      const oldest = this.seen.values().next().value;
      if (oldest === undefined) break;
      this.seen.delete(oldest);
    }
    return true;
  }

  size(): number {
    return this.seen.size;
  }

  clear(): void {
    this.seen.clear();
  }
}

/**
 * Bounded monotonic entity timestamp guard preventing out-of-order stale state events
 * (e.g. older `post.updated`, `reaction.updated`, or `presence.changed`) from overwriting newer cache state.
 */
export class StaleEventVersionGuard {
  private readonly latestMsByKey = new Map<string, number>();
  private readonly maxSize: number;

  constructor(maxSize = 1000) {
    this.maxSize = Math.max(32, maxSize);
  }

  acceptIfFresh(envelope: RealtimeEventEnvelope<any, any>): boolean {
    // 1. Protocol version check: reject unsupported or malformed protocol versions
    if (
      typeof envelope.version !== 'number' ||
      !Number.isInteger(envelope.version) ||
      envelope.version < 1 ||
      envelope.version > REALTIME_PROTOCOL_VERSION
    ) {
      return false;
    }

    // 2. Entity monotonic timestamp check for state-overwriting events
    if (!VERSIONED_STATE_EVENT_TYPES.has(envelope.type)) {
      return true;
    }

    const parsedMs = typeof envelope.occurredAt === 'string' ? Date.parse(envelope.occurredAt) : NaN;
    if (Number.isNaN(parsedMs)) {
      return true;
    }

    const key = `${envelope.type}:${envelope.entityId}`;
    const prevMs = this.latestMsByKey.get(key);
    if (prevMs !== undefined && parsedMs < prevMs) {
      return false;
    }

    this.latestMsByKey.set(key, parsedMs);
    while (this.latestMsByKey.size > this.maxSize) {
      const oldestKey = this.latestMsByKey.keys().next().value;
      if (oldestKey === undefined) break;
      this.latestMsByKey.delete(oldestKey);
    }
    return true;
  }

  clear(): void {
    this.latestMsByKey.clear();
  }
}

function patchHomeFeedPages(
  queryClient: QueryClient,
  mapper: (posts: any[]) => any[],
): void {
  queryClient.setQueriesData<InfiniteData<{ data: any[]; meta: any }>>(
    { queryKey: ['feed', 'home'] },
    (prev) => {
      if (!prev || !Array.isArray(prev.pages)) return prev;
      return {
        ...prev,
        pages: prev.pages.map((page) => ({
          ...page,
          data: Array.isArray(page.data) ? mapper(page.data) : page.data,
        })),
      };
    },
  );
}

function patchAllPostCaches(
  queryClient: QueryClient,
  mapper: (posts: any[]) => any[],
): void {
  patchHomeFeedPages(queryClient, mapper);
  queryClient.setQueriesData<any[]>(
    { queryKey: ['profiles', 'posts'] },
    (prev) => (Array.isArray(prev) ? mapper(prev) : prev),
  );
  queryClient.setQueriesData<any[]>(
    { queryKey: ['saved-posts', 'list'] },
    (prev) => (Array.isArray(prev) ? mapper(prev) : prev),
  );
  queryClient.setQueriesData<any[]>(
    { queryKey: ['groups', 'posts'] },
    (prev) => (Array.isArray(prev) ? mapper(prev) : prev),
  );
  queryClient.setQueriesData<any[]>(
    { queryKey: ['groups', 'feed'] },
    (prev) => (Array.isArray(prev) ? mapper(prev) : prev),
  );
}

function patchReelsFeedCaches(
  queryClient: QueryClient,
  mapper: (reels: any[]) => any[],
): void {
  queryClient.setQueriesData<any[]>(
    { queryKey: ['reels', 'feed'] },
    (prev) => (Array.isArray(prev) ? mapper(prev) : prev),
  );
  queryClient.setQueriesData<any[]>(
    { queryKey: ['profiles', 'reels'] },
    (prev) => (Array.isArray(prev) ? mapper(prev) : prev),
  );
}

function compareMessageNumericId(a: string, b: string): number {
  const numPattern = /^\d{1,19}$/;
  const aNum = numPattern.test(a);
  const bNum = numPattern.test(b);
  if (aNum && bNum) {
    const ba = BigInt(a);
    const bb = BigInt(b);
    return ba < bb ? -1 : ba > bb ? 1 : 0;
  }
  if (aNum && !bNum) return -1;
  if (!aNum && bNum) return 1;
  return a.localeCompare(b);
}

function purgeMessagingPeerFromCaches(queryClient: QueryClient, peerUserId: string): void {
  if (!peerUserId) return;
  queryClient.removeQueries({ queryKey: queryKeys.messages.thread(peerUserId) });
  queryClient.removeQueries({ queryKey: queryKeys.messages.threadMeta(peerUserId) });

  const stripPeer = (prev: any) => {
    if (!prev) return prev;
    if (Array.isArray(prev)) {
      return prev.filter((item: any) => item?.peer?.id !== peerUserId);
    }
    if (Array.isArray(prev.data)) {
      return {
        ...prev,
        data: prev.data.filter((item: any) => item?.peer?.id !== peerUserId),
      };
    }
    return prev;
  };

  queryClient.setQueryData(queryKeys.messages.conversations(), stripPeer);
  queryClient.setQueryData(queryKeys.messages.requests(), stripPeer);
  queryClient.setQueriesData({ queryKey: ['messages', 'list'] }, stripPeer);
  void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
  void queryClient.invalidateQueries({ queryKey: queryKeys.messages.requests() });
  void queryClient.invalidateQueries({ queryKey: ['messages', 'list'] });
}

/**
 * Pure TanStack Query v5 cache bridge for Phase P2 & P3 real-time envelopes.
 * Keeps Notifications, Direct Messages, Friend Requests, Posts, Comments, Reactions,
 * Reels, and Groups caches synchronized across tabs with strict deduplication,
 * user-scoped reaction isolation, and ZERO active-viewport feed jumps.
 */
export function applyRealtimeEventToQueryClient(
  queryClient: QueryClient,
  envelope: RealtimeEventEnvelope<any, any>,
  currentUserId: string | null,
): void {
  switch (envelope.type) {
    case REALTIME_EVENT_TYPES.NOTIFICATION_CREATED: {
      const notif = (envelope.payload as { notification?: NotificationItemDTO } | undefined)?.notification;
      if (notif && notif.id) {
        const inboxKey = queryKeys.notifications.inbox(20);
        const existing = queryClient.getQueryData<NotificationsInboxCacheData>(inboxKey);
        if (existing) {
          const alreadyPresent = existing.items.some((item) => item.id === notif.id);
          if (!alreadyPresent) {
            queryClient.setQueryData<NotificationsInboxCacheData>(inboxKey, {
              items: [notif, ...existing.items].slice(0, 20),
              unreadCount: existing.unreadCount + (notif.readAt ? 0 : 1),
            });
          }
        } else {
          void queryClient.invalidateQueries({ queryKey: inboxKey });
        }
      } else {
        void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });
      }
      return;
    }

    case REALTIME_EVENT_TYPES.NOTIFICATION_READ: {
      const notifId = (envelope.payload as { notificationId?: string } | undefined)?.notificationId;
      if (notifId) {
        const inboxKey = queryKeys.notifications.inbox(20);
        queryClient.setQueryData<NotificationsInboxCacheData>(
          inboxKey,
          (prev) => applyOptimisticNotificationRead(prev, notifId),
        );
      } else {
        void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });
      }
      return;
    }

    case REALTIME_EVENT_TYPES.NOTIFICATION_READ_ALL: {
      const inboxKey = queryKeys.notifications.inbox(20);
      queryClient.setQueryData<NotificationsInboxCacheData>(
        inboxKey,
        (prev) => applyOptimisticNotificationReadAll(prev),
      );
      return;
    }

    case REALTIME_EVENT_TYPES.DM_CREATED: {
      const msg = envelope.payload as RealtimeDirectMessagePayload | undefined;
      if (msg && msg.id && msg.senderUserId && msg.recipientUserId) {
        const peerId =
          currentUserId && msg.senderUserId === currentUserId
            ? msg.recipientUserId
            : currentUserId && msg.recipientUserId === currentUserId
              ? msg.senderUserId
              : null;

        if (peerId) {
          const threadKey = queryKeys.messages.thread(peerId);
          const existingThread = queryClient.getQueryData<RealtimeDirectMessagePayload[]>(threadKey);
          if (existingThread) {
            const existingIdx = existingThread.findIndex(
              (m) =>
                m.id === msg.id ||
                (Boolean(msg.clientMessageId) && m.clientMessageId === msg.clientMessageId),
            );
            let nextThread: RealtimeDirectMessagePayload[];
            const isServerId = /^\d{1,19}$/.test(msg.id);
            const rank = (s?: string | null): number =>
              s === 'read' ? 2 : s === 'delivered' ? 1 : 0;
            if (existingIdx >= 0) {
              const prev = existingThread[existingIdx] as RealtimeDirectMessagePayload & {
                localStatus?: unknown;
                localError?: unknown;
              };
              const mergedReadAt = msg.readAt ?? prev.readAt ?? null;
              const mergedDeliveredAt = msg.deliveredAt ?? prev.deliveredAt ?? null;
              const bestRank = Math.max(
                rank(prev.deliveryStatus),
                rank(msg.deliveryStatus),
                mergedReadAt ? 2 : mergedDeliveredAt ? 1 : 0,
              );
              const merged: Record<string, unknown> = {
                ...prev,
                ...msg,
                readAt: mergedReadAt,
                deliveredAt: mergedDeliveredAt,
                deliveryStatus: bestRank >= 2 ? 'read' : bestRank === 1 ? 'delivered' : 'sent',
              };
              if (isServerId) {
                delete merged.localStatus;
                delete merged.localError;
              }
              nextThread = existingThread.slice();
              nextThread[existingIdx] = merged as unknown as RealtimeDirectMessagePayload;
            } else {
              nextThread = [...existingThread, msg];
            }
            nextThread.sort((a, b) => compareMessageNumericId(a.id, b.id));
            queryClient.setQueryData<RealtimeDirectMessagePayload[]>(threadKey, nextThread);
          }
        }
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
      return;
    }

    case REALTIME_EVENT_TYPES.DM_DELIVERED: {
      const payload = envelope.payload as RealtimeDmDeliveredPayload | undefined;
      if (payload?.messageId && payload.recipientUserId) {
        const threadKey = queryKeys.messages.thread(payload.recipientUserId);
        const existingThread = queryClient.getQueryData<RealtimeDirectMessagePayload[]>(threadKey);
        if (existingThread) {
          queryClient.setQueryData<RealtimeDirectMessagePayload[]>(
            threadKey,
            existingThread.map((m) =>
              m.id === payload.messageId && !m.readAt && m.deliveryStatus !== 'read'
                ? { ...m, deliveryStatus: 'delivered', deliveredAt: payload.deliveredAt }
                : m,
            ),
          );
        }
      }
      return;
    }

    case REALTIME_EVENT_TYPES.DM_READ: {
      const payload = envelope.payload as RealtimeDmReadPayload | undefined;
      if (payload && payload.peerUserId && payload.readerUserId) {
        const otherPeerId =
          currentUserId && payload.readerUserId === currentUserId
            ? payload.peerUserId
            : payload.readerUserId;
        const threadKey = queryKeys.messages.thread(otherPeerId);
        const existingThread = queryClient.getQueryData<RealtimeDirectMessagePayload[]>(threadKey);
        const numPattern = /^\d{1,19}$/;
        const watermark =
          payload.lastReadMessageId && numPattern.test(payload.lastReadMessageId)
            ? BigInt(payload.lastReadMessageId)
            : null;

        if (existingThread) {
          queryClient.setQueryData<RealtimeDirectMessagePayload[]>(
            threadKey,
            existingThread.map((m) => {
              if (m.recipientUserId !== payload.readerUserId || m.readAt) return m;
              if (watermark !== null && numPattern.test(m.id) && BigInt(m.id) > watermark) {
                return m;
              }
              return { ...m, readAt: payload.readAt, deliveryStatus: 'read' };
            }),
          );
        }

        // Update peer's monotonic read watermark in threadMeta cache when peer read our messages
        if (
          payload.lastReadMessageId &&
          numPattern.test(payload.lastReadMessageId) &&
          currentUserId &&
          payload.readerUserId !== currentUserId
        ) {
          queryClient.setQueryData<any>(queryKeys.messages.threadMeta(otherPeerId), (prev: any) => {
            if (!prev) return prev;
            const prevWm =
              prev.lastReadMessageIdByPeer && numPattern.test(prev.lastReadMessageIdByPeer)
                ? BigInt(prev.lastReadMessageIdByPeer)
                : BigInt(0);
            if (BigInt(payload.lastReadMessageId!) <= prevWm) return prev;
            return { ...prev, lastReadMessageIdByPeer: payload.lastReadMessageId };
          });
        }
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
      return;
    }

    case REALTIME_EVENT_TYPES.MESSAGE_REQUEST_CREATED: {
      void envelope.payload as RealtimeMessageRequestCreatedPayload | undefined;
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.requests() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
      void queryClient.invalidateQueries({ queryKey: ['messages', 'list'] });
      return;
    }

    case REALTIME_EVENT_TYPES.MESSAGE_REQUEST_UPDATED: {
      const payload = envelope.payload as RealtimeMessageRequestUpdatedPayload | undefined;
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.requests() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
      void queryClient.invalidateQueries({ queryKey: ['messages', 'list'] });
      if (payload?.senderUserId) {
        const existingThread = queryClient.getQueryData(
          queryKeys.messages.thread(payload.senderUserId),
        );
        if (existingThread) {
          void queryClient.invalidateQueries({
            queryKey: queryKeys.messages.thread(payload.senderUserId),
          });
        }
      }
      return;
    }

    case REALTIME_EVENT_TYPES.MESSAGE_REQUEST_ACCEPTED: {
      const payload = envelope.payload as RealtimeMessageRequestAcceptedPayload | undefined;
      if (payload?.acceptedByUserId && payload.peerUserId) {
        const otherPeerId =
          currentUserId && payload.acceptedByUserId === currentUserId
            ? payload.peerUserId
            : payload.acceptedByUserId;
        queryClient.setQueryData<any>(queryKeys.messages.threadMeta(otherPeerId), (prev: any) =>
          prev
            ? {
                ...prev,
                viewerRequestStatus: 'accepted',
                peerRequestState: 'accepted',
                canSend: true,
                sendBlockedReason: null,
                peerCanReceiveTyping: true,
              }
            : prev,
        );
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.requests() });
      void queryClient.invalidateQueries({ queryKey: ['messages', 'list'] });
      return;
    }

    case REALTIME_EVENT_TYPES.MESSAGE_REQUEST_REJECTED: {
      const payload = envelope.payload as RealtimeMessageRequestRejectedPayload | undefined;
      if (payload?.peerUserId) {
        queryClient.setQueryData<any>(queryKeys.messages.threadMeta(payload.peerUserId), (prev: any) =>
          prev
            ? {
                ...prev,
                viewerRequestStatus: 'declined',
                canSend: false,
                sendBlockedReason: 'CONVERSATION_READ_ONLY',
                peerCanReceiveTyping: false,
              }
            : prev,
        );
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.requests() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
      void queryClient.invalidateQueries({ queryKey: ['messages', 'list'] });
      return;
    }

    case REALTIME_EVENT_TYPES.MESSAGING_CACHE_PURGE: {
      const payload = envelope.payload as RealtimeMessagingCachePurgePayload | undefined;
      if (payload?.peerUserId) {
        purgeMessagingPeerFromCaches(queryClient, payload.peerUserId);
      }
      return;
    }

    case REALTIME_EVENT_TYPES.DM_UPDATED: {
      const payload = envelope.payload as RealtimeDmUpdatedPayload | undefined;
      if (payload?.messageId) {
        queryClient.setQueriesData<any[]>({ queryKey: ['messages', 'thread'] }, (prev) =>
          Array.isArray(prev)
            ? prev.map((m) =>
                m.id === payload.messageId
                  ? { ...m, bodyText: payload.bodyText, editedAt: payload.editedAt, editVersion: payload.editVersion }
                  : m,
              )
            : prev,
        );
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
      }
      return;
    }

    case REALTIME_EVENT_TYPES.DM_DELETED: {
      const payload = envelope.payload as RealtimeDmDeletedPayload | undefined;
      if (payload?.messageId) {
        queryClient.setQueriesData<any[]>({ queryKey: ['messages', 'thread'] }, (prev) => {
          if (!Array.isArray(prev)) return prev;
          if (payload.scope === 'self') {
            return prev.filter((m) => m.id !== payload.messageId);
          }
          return prev.map((m) =>
            m.id === payload.messageId
              ? { ...m, deletedForEveryone: true, bodyText: null, reactionsSummary: [] }
              : m,
          );
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
      }
      return;
    }

    case REALTIME_EVENT_TYPES.DM_REACTION_UPDATED: {
      const payload = envelope.payload as RealtimeDmReactionUpdatedPayload | undefined;
      if (payload?.messageId && Array.isArray(payload.reactionsSummary)) {
        const isOwn = Boolean(currentUserId && payload.actorId === currentUserId);
        queryClient.setQueriesData<any[]>({ queryKey: ['messages', 'thread'] }, (prev) =>
          Array.isArray(prev)
            ? prev.map((m) => {
                if (m.id !== payload.messageId) return m;
                const prevMine = new Set<string>(
                  Array.isArray(m.reactionsSummary)
                    ? m.reactionsSummary.filter((r: any) => r.reactedBySelf).map((r: any) => r.emoji)
                    : [],
                );
                const nextSummary = payload.reactionsSummary.map((r) => ({
                  emoji: r.emoji,
                  count: r.count,
                  reactedBySelf: isOwn ? payload.emoji === r.emoji : prevMine.has(r.emoji),
                }));
                return { ...m, reactionsSummary: nextSummary };
              })
            : prev,
        );
      }
      return;
    }

    case REALTIME_EVENT_TYPES.DM_PINNED:
    case REALTIME_EVENT_TYPES.CONVERSATION_UPDATED: {
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
      void queryClient.invalidateQueries({ queryKey: ['messages', 'list'] });
      return;
    }

    case REALTIME_EVENT_TYPES.FRIEND_REQUEST_CREATED:
    case REALTIME_EVENT_TYPES.FRIEND_REQUEST_ACCEPTED:
    case REALTIME_EVENT_TYPES.FRIEND_REQUEST_REJECTED:
    case REALTIME_EVENT_TYPES.FRIEND_REQUEST_CANCELLED: {
      void queryClient.invalidateQueries({ queryKey: queryKeys.friends.incoming() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.friends.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.profiles.all });
      return;
    }

    case REALTIME_EVENT_TYPES.POST_UPDATED: {
      const payload = envelope.payload as (RealtimePostUpdatedPayload & { __compacted?: boolean }) | undefined;
      if (payload?.postId) {
        if (payload.__compacted) {
          void queryClient.invalidateQueries({ queryKey: queryKeys.feed.post(payload.postId) });
          return;
        }
        const applyPatch = (prev: any) => ({
          ...prev,
          bodyText: payload.bodyText,
          audience: payload.audience,
          isEdited: payload.isEdited,
          updatedAt: payload.updatedAt,
        });
        queryClient.setQueryData<any>(queryKeys.feed.post(payload.postId), (prev: any) =>
          prev ? applyPatch(prev) : prev,
        );
        patchAllPostCaches(queryClient, (posts) =>
          posts.map((p) => (p.id === payload.postId ? applyPatch(p) : p)),
        );
      }
      return;
    }

    case REALTIME_EVENT_TYPES.POST_SHARED: {
      const payload = envelope.payload as RealtimePostSharedPayload | undefined;
      if (payload?.postId && typeof payload.sharesCount === 'number') {
        queryClient.setQueryData<any>(queryKeys.feed.post(payload.postId), (prev: any) =>
          prev ? { ...prev, sharesCount: payload.sharesCount } : prev,
        );
        patchAllPostCaches(queryClient, (posts) =>
          posts.map((p) => (p.id === payload.postId ? { ...p, sharesCount: payload.sharesCount } : p)),
        );
      }
      return;
    }

    case REALTIME_EVENT_TYPES.POST_DELETED: {
      const payload = envelope.payload as RealtimePostDeletedPayload | undefined;
      if (payload?.postId) {
        queryClient.removeQueries({ queryKey: queryKeys.feed.post(payload.postId) });
        queryClient.removeQueries({ queryKey: queryKeys.feed.comments(payload.postId) });
        patchAllPostCaches(queryClient, (posts) => posts.filter((p) => p.id !== payload.postId));
      }
      return;
    }

    case REALTIME_EVENT_TYPES.POST_REMOVED: {
      const payload = envelope.payload as RealtimePostRemovedPayload | undefined;
      if (payload?.postId) {
        if (payload.targetType === 'reel') {
          queryClient.removeQueries({ queryKey: queryKeys.reels.comments(payload.postId) });
          patchReelsFeedCaches(queryClient, (reels) => reels.filter((r) => r.id !== payload.postId));
        } else {
          queryClient.removeQueries({ queryKey: queryKeys.feed.post(payload.postId) });
          queryClient.removeQueries({ queryKey: queryKeys.feed.comments(payload.postId) });
          patchAllPostCaches(queryClient, (posts) => posts.filter((p) => p.id !== payload.postId));
        }
      }
      return;
    }

    case REALTIME_EVENT_TYPES.POST_AUDIENCE_CHANGED: {
      const payload = envelope.payload as RealtimePostAudienceChangedPayload | undefined;
      if (payload?.postId) {
        queryClient.setQueryData<any>(queryKeys.feed.post(payload.postId), (prev: any) =>
          prev ? { ...prev, audience: payload.newAudience } : prev,
        );
        patchAllPostCaches(queryClient, (posts) =>
          posts.map((p) => (p.id === payload.postId ? { ...p, audience: payload.newAudience } : p)),
        );
      }
      return;
    }

    case REALTIME_EVENT_TYPES.COMMENT_CREATED: {
      const payload = envelope.payload as (RealtimeCommentCreatedPayload & { __compacted?: boolean }) | undefined;
      if (payload?.postId && payload.commentId) {
        const isReel = payload.targetType === 'reel';
        const commentsKey = isReel
          ? queryKeys.reels.comments(payload.postId)
          : queryKeys.feed.comments(payload.postId);

        if (payload.__compacted) {
          void queryClient.invalidateQueries({ queryKey: commentsKey });
          return;
        }

        const hadCachedList = Array.isArray(queryClient.getQueryData<any[]>(commentsKey));
        let inserted = false;
        queryClient.setQueryData<any[]>(commentsKey, (prev) => {
          const list = Array.isArray(prev) ? prev : [];
          const existsAnywhere = list.some(
            (c) =>
              c.id === payload.commentId ||
              (Array.isArray(c.replies) && c.replies.some((r: any) => r.id === payload.commentId)),
          );
          if (existsAnywhere) return list;

          inserted = true;
          const emptyBd = { like: 0, love: 0, haha: 0, wow: 0, sad: 0, angry: 0 };
          const newComment = {
            id: payload.commentId,
            ...(isReel ? { reelId: payload.postId } : { postId: payload.postId }),
            parentCommentId: payload.parentCommentId,
            author: {
              id: payload.authorId,
              username: payload.authorUsername,
              fullName: payload.authorFullName,
              avatarMediaId: payload.authorAvatarMediaId,
            },
            commentText: payload.commentText,
            isEdited: false,
            ...(isReel
              ? { likesCount: 0, viewerHasLiked: false }
              : { reactionsCount: 0 }),
            reactionBreakdown: emptyBd,
            viewerReaction: null,
            canEdit: currentUserId === payload.authorId,
            canDelete: currentUserId === payload.authorId,
            createdAt: payload.createdAt,
            replies: [],
          };

          if (!payload.parentCommentId) {
            return [...list, newComment];
          }

          let attachedToParent = false;
          const next = list.map((parent) => {
            if (parent.id === payload.parentCommentId) {
              attachedToParent = true;
              const replies = parent.replies || [];
              if (replies.some((r: any) => r.id === payload.commentId)) return parent;
              return { ...parent, replies: [...replies, newComment] };
            }
            return parent;
          });
          // If replying to a parent not yet hydrated in cache, keep list intact and let background refetch hydrate
          return attachedToParent ? next : list;
        });

        if (inserted) {
          if (isReel) {
            patchReelsFeedCaches(queryClient, (reels) =>
              reels.map((r) =>
                r.id === payload.postId
                  ? { ...r, commentsCount: (r.commentsCount || 0) + 1 }
                  : r,
              ),
            );
          } else {
            queryClient.setQueryData<any>(queryKeys.feed.post(payload.postId), (prev: any) => {
              if (!prev) return prev;
              return { ...prev, commentsCount: (prev.commentsCount || 0) + 1 };
            });
            patchAllPostCaches(queryClient, (posts) =>
              posts.map((p) =>
                p.id === payload.postId
                  ? { ...p, commentsCount: (p.commentsCount || 0) + 1 }
                  : p,
              ),
            );
          }
          // If the comment thread wasn't loaded before (e.g. reply to older parent), sync in background
          if (!hadCachedList && payload.parentCommentId) {
            void queryClient.invalidateQueries({ queryKey: commentsKey });
          }
        }
      }
      return;
    }

    case REALTIME_EVENT_TYPES.COMMENT_UPDATED: {
      const payload = envelope.payload as RealtimeCommentUpdatedPayload | undefined;
      if (payload?.postId && payload.commentId) {
        const isReel = payload.targetType === 'reel';
        const commentsKey = isReel
          ? queryKeys.reels.comments(payload.postId)
          : queryKeys.feed.comments(payload.postId);

        queryClient.setQueryData<any[]>(commentsKey, (prev) => {
          if (!Array.isArray(prev)) return prev;
          const patchComment = (c: any) =>
            c.id === payload.commentId
              ? { ...c, commentText: payload.commentText, isEdited: true }
              : c;
          return prev.map((c) => ({
            ...patchComment(c),
            replies: Array.isArray(c.replies) ? c.replies.map(patchComment) : c.replies,
          }));
        });
      }
      return;
    }

    case REALTIME_EVENT_TYPES.COMMENT_DELETED: {
      const payload = envelope.payload as RealtimeCommentDeletedPayload | undefined;
      if (payload?.postId && payload.commentId) {
        const isReel = payload.targetType === 'reel';
        const commentsKey = isReel
          ? queryKeys.reels.comments(payload.postId)
          : queryKeys.feed.comments(payload.postId);

        queryClient.setQueryData<any[]>(commentsKey, (prev = []) => {
          return prev
            .filter((c) => c.id !== payload.commentId)
            .map((c) => ({
              ...c,
              replies: (c.replies || []).filter((r: any) => r.id !== payload.commentId),
            }));
        });

        const removed = payload.removedCount || 1;
        if (isReel) {
          patchReelsFeedCaches(queryClient, (reels) =>
            reels.map((r) =>
              r.id === payload.postId
                ? { ...r, commentsCount: Math.max(0, (r.commentsCount || 0) - removed) }
                : r,
            ),
          );
        } else {
          queryClient.setQueryData<any>(queryKeys.feed.post(payload.postId), (prev: any) => {
            if (!prev) return prev;
            return { ...prev, commentsCount: Math.max(0, (prev.commentsCount || 0) - removed) };
          });
          patchAllPostCaches(queryClient, (posts) =>
            posts.map((p) =>
              p.id === payload.postId
                ? { ...p, commentsCount: Math.max(0, (p.commentsCount || 0) - removed) }
                : p,
            ),
          );
        }
      }
      return;
    }

    case REALTIME_EVENT_TYPES.REACTION_UPDATED: {
      const payload = envelope.payload as RealtimeReactionUpdatedPayload | undefined;
      if (payload?.targetId) {
        const isOwnAction = Boolean(currentUserId && payload.actorId === currentUserId);

        if (payload.targetType === 'post') {
          const patchPost = (prev: any) => ({
            ...prev,
            reactionsCount: payload.reactionsCount,
            ...(payload.reactionBreakdown ? { reactionBreakdown: payload.reactionBreakdown } : {}),
            // Keep viewerReaction strictly user-scoped: NEVER overwrite another viewer's selected reaction!
            ...(isOwnAction ? { viewerReaction: payload.reactionType ?? null } : {}),
          });

          queryClient.setQueryData<any>(queryKeys.feed.post(payload.targetId), (prev: any) =>
            prev ? patchPost(prev) : prev,
          );
          patchAllPostCaches(queryClient, (posts) =>
            posts.map((p) => (p.id === payload.targetId ? patchPost(p) : p)),
          );
        } else if (payload.targetType === 'reel') {
          patchReelsFeedCaches(queryClient, (reels) =>
            reels.map((r) =>
              r.id === payload.targetId
                ? {
                  ...r,
                  likesCount: payload.reactionsCount,
                  ...(isOwnAction
                    ? {
                        viewerHasLiked: payload.action !== 'removed',
                        viewerReaction: payload.reactionType ?? null,
                      }
                    : {}),
                }
                : r,
            ),
          );
        } else if (payload.targetType === 'comment' && payload.postId) {
          const isReelComment = payload.parentType === 'reel';
          const commentsKey = isReelComment
            ? queryKeys.reels.comments(payload.postId)
            : queryKeys.feed.comments(payload.postId);
          queryClient.setQueryData<any[]>(commentsKey, (prev) => {
            if (!Array.isArray(prev)) return prev;
            const patchComment = (c: any) =>
              c.id === payload.targetId
                ? {
                  ...c,
                  ...(isReelComment
                    ? { likesCount: payload.reactionsCount }
                    : { reactionsCount: payload.reactionsCount }),
                  ...(payload.reactionBreakdown ? { reactionBreakdown: payload.reactionBreakdown } : {}),
                  ...(isOwnAction
                    ? {
                        viewerReaction: payload.reactionType ?? null,
                        ...(isReelComment ? { viewerHasLiked: payload.action !== 'removed' } : {}),
                      }
                    : {}),
                }
                : c;
            return prev.map((c) => ({
              ...patchComment(c),
              replies: Array.isArray(c.replies) ? c.replies.map(patchComment) : c.replies,
            }));
          });
        }
      }
      return;
    }

    case REALTIME_EVENT_TYPES.FEED_NEW_AVAILABLE: {
      // STRICT UX INVARIANT (Requirement 16):
      // NEVER invalidate/auto-refetch or auto-prepend into the active feed viewport!
      // RealtimeProvider flips `newPostsAvailable = true` to display the "منشورات جديدة" banner,
      // and content is fetched ONLY after explicit user click.
      return;
    }

    case REALTIME_EVENT_TYPES.GROUP_POST_CREATED:
    case REALTIME_EVENT_TYPES.GROUP_POST_APPROVED:
    case REALTIME_EVENT_TYPES.GROUP_POST_PENDING: {
      const payload = envelope.payload as { groupId?: string } | undefined;
      if (payload?.groupId) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.groups.posts(payload.groupId) });
      }
      return;
    }

    case REALTIME_EVENT_TYPES.GROUP_MEMBERSHIP_UPDATED: {
      const payload = envelope.payload as RealtimeGroupMembershipUpdatedPayload | undefined;
      if (payload?.groupId) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.groups.detail(payload.groupId) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.groups.members(payload.groupId, 'active') });
        void queryClient.invalidateQueries({ queryKey: queryKeys.groups.members(payload.groupId, 'pending') });
      }
      return;
    }

    case REALTIME_EVENT_TYPES.CACHE_PURGE: {
      const payload = envelope.payload as RealtimeCachePurgePayload | undefined;
      if (payload?.scope === 'post' && payload.postId) {
        queryClient.removeQueries({ queryKey: queryKeys.feed.post(payload.postId) });
        queryClient.removeQueries({ queryKey: queryKeys.feed.comments(payload.postId) });
        patchHomeFeedPages(queryClient, (posts) => posts.filter((p) => p.id !== payload.postId));
      } else if (payload?.scope === 'reel' && payload.reelId) {
        queryClient.removeQueries({ queryKey: queryKeys.reels.comments(payload.reelId) });
        patchReelsFeedCaches(queryClient, (reels) => reels.filter((r) => r.id !== payload.reelId));
      } else if (payload?.scope === 'group' && payload.groupId) {
        queryClient.removeQueries({ queryKey: queryKeys.groups.posts(payload.groupId) });
        queryClient.removeQueries({ queryKey: queryKeys.groups.members(payload.groupId, 'pending') });
        void queryClient.invalidateQueries({ queryKey: queryKeys.groups.detail(payload.groupId) });
      } else if (payload?.scope === 'messaging' && payload.peerUserId) {
        purgeMessagingPeerFromCaches(queryClient, payload.peerUserId);
      }
      return;
    }

    default:
      return;
  }
}

export interface SocketLike {
  connected: boolean;
  connect(): void;
  disconnect(): void;
  emit(event: string, ...args: unknown[]): void;
  on(event: string, listener: (...args: any[]) => void): void;
  off(event: string, listener?: (...args: any[]) => void): void;
  removeAllListeners(): void;
}

export interface EventTargetLike {
  addEventListener(type: string, listener: (...args: any[]) => void): void;
  removeEventListener(type: string, listener: (...args: any[]) => void): void;
  visibilityState?: string;
}

export interface RealtimeClientManagerOptions {
  apiBaseUrl?: string;
  sessionManager?: AuthSessionManager;
  createSocket?: (url: string, opts: Partial<ManagerOptions & SocketOptions>) => SocketLike;
  releaseGraceMs?: number;
  heartbeatIntervalMs?: number;
  windowTarget?: EventTargetLike | null;
  documentTarget?: EventTargetLike | null;
}

export type RealtimeEnvelopeListener = (envelope: RealtimeEventEnvelope<any, any>) => void;
export type RealtimeStatusListener = (status: RealtimeConnectionStatus) => void;
export type RealtimeReconnectListener = () => void;
export type RealtimeRecoveryListener = (reason: RealtimeRecoveryReason) => void;

/**
 * Reference-counted, React 18 StrictMode- & Fast-Refresh-safe Socket.IO singleton.
 *
 * Guarantees:
 *  - Double-invoked `useEffect` in StrictMode shares EXACTLY ONE socket connection
 *    via a short unmount grace timer (`releaseGraceMs = 120 ms`).
 *  - Dynamic `auth(cb)` fetches a fresh valid JWT via P0-A's single-flight refresh mutex
 *    before every connect/reconnect attempt (never passes JWTs in query strings).
 *  - Deduplicates envelopes by `eventId` AND rejects unsupported/stale event versions.
 *  - Emits lightweight 30-second `presence:heartbeat` pings while connected (zero server DB queries).
 *  - Seamlessly sends `auth:refresh` on token rotation and immediately disconnects + clears
 *    subscribed rooms and version caches on logout, account switch, or terminal `session.revoked`.
 */
export class RealtimeClientManager {
  private readonly endpointUrl: string;
  private readonly sessionManager: AuthSessionManager;
  private readonly createSocketFn: (
    url: string,
    opts: Partial<ManagerOptions & SocketOptions>,
  ) => SocketLike;
  private readonly releaseGraceMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly windowTarget: EventTargetLike | null;
  private readonly documentTarget: EventTargetLike | null;

  private readonly deduper = new SeenEventIdDeduplicator(500);
  private readonly versionGuard = new StaleEventVersionGuard(1000);
  private readonly envelopeListeners = new Set<RealtimeEnvelopeListener>();
  private readonly statusListeners = new Set<RealtimeStatusListener>();
  private readonly reconnectListeners = new Set<RealtimeReconnectListener>();
  private readonly recoveryListeners = new Set<RealtimeRecoveryListener>();
  private readonly lastTypingEmitByPeer = new Map<string, number>();
  private readonly ackedDeliveredIds = new Set<string>();
  private readonly subscribedRooms = new Set<string>();
  private readonly roomRefCounts = new Map<string, number>();

  private socket: SocketLike | null = null;
  private refCount = 0;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private unsubAuth: (() => void) | null = null;
  private detachLifecycleListeners: (() => void) | null = null;
  private status: RealtimeConnectionStatus = 'disconnected';
  private activeSubject: string | null = null;
  private hasConnectedOnce = false;
  private reconnectAttemptCount = 0;
  private isBrowserOffline = false;

  constructor(options: RealtimeClientManagerOptions = {}) {
    this.endpointUrl = resolveRealtimeEndpoint(options.apiBaseUrl ?? API_BASE_URL);
    this.sessionManager = options.sessionManager ?? authSession;
    this.createSocketFn =
      options.createSocket ??
      ((url, opts) => createIoClient(url, opts) as unknown as SocketLike);
    this.releaseGraceMs = options.releaseGraceMs ?? 120;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? PRESENCE_HEARTBEAT_INTERVAL_MS;
    this.windowTarget =
      options.windowTarget !== undefined
        ? options.windowTarget
        : typeof window !== 'undefined'
          ? (window as unknown as EventTargetLike)
          : null;
    this.documentTarget =
      options.documentTarget !== undefined
        ? options.documentTarget
        : typeof document !== 'undefined'
          ? (document as unknown as EventTargetLike)
          : null;
    if (
      typeof window !== 'undefined' &&
      this.windowTarget === (window as unknown as EventTargetLike) &&
      typeof navigator !== 'undefined' &&
      navigator.onLine === false
    ) {
      this.isBrowserOffline = true;
    }
  }

  public getStatus(): RealtimeConnectionStatus {
    return this.status;
  }

  public getCurrentUserId(): string | null {
    return this.activeSubject ?? decodeJwtSubjectHint(this.sessionManager.getAccessToken());
  }

  public subscribeEnvelopes(listener: RealtimeEnvelopeListener): () => void {
    this.envelopeListeners.add(listener);
    return () => {
      this.envelopeListeners.delete(listener);
    };
  }

  public subscribeStatus(listener: RealtimeStatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.status);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  public subscribeReconnect(listener: RealtimeReconnectListener): () => void {
    this.reconnectListeners.add(listener);
    return () => {
      this.reconnectListeners.delete(listener);
    };
  }

  /**
   * Subscribes to all recovery triggers: socket reconnect, browser visibility restoration,
   * and browser network-online recovery (Phase P4).
   */
  public subscribeRecovery(listener: RealtimeRecoveryListener): () => void {
    this.recoveryListeners.add(listener);
    return () => {
      this.recoveryListeners.delete(listener);
    };
  }

  /**
   * Acquires a ref-counted lease (called by `RealtimeProvider` on mount).
   * Cancels any pending StrictMode unmount disconnect timer immediately.
   */
  public retain(): () => void {
    if (this.releaseTimer) {
      clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
    }

    this.refCount += 1;
    if (this.refCount === 1) {
      this.attachAuthSubscription();
      this.attachLifecycleListeners();
      if (this.sessionManager.getAccessToken()) {
        this.ensureSocketConnected();
      }
    }

    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.refCount = Math.max(0, this.refCount - 1);
      if (this.refCount === 0) {
        if (this.releaseGraceMs <= 0) {
          this.teardown();
        } else {
          this.releaseTimer = setTimeout(() => {
            this.releaseTimer = null;
            if (this.refCount === 0) {
              this.teardown();
            }
          }, this.releaseGraceMs);
        }
      }
    };
  }

  public emitTyping(recipientUserId: string, isTyping: boolean): void {
    if (!this.socket || !this.socket.connected) return;
    if (!recipientUserId) return;

    if (isTyping) {
      const now = Date.now();
      const last = this.lastTypingEmitByPeer.get(recipientUserId) ?? 0;
      if (now - last < 450) return;
      this.lastTypingEmitByPeer.set(recipientUserId, now);
    } else {
      this.lastTypingEmitByPeer.delete(recipientUserId);
    }

    this.socket.emit('dm:typing', { recipientUserId, isTyping });
  }

  public emitDelivered(conversationId: string, messageId: string): void {
    if (!this.socket || !this.socket.connected) return;
    if (!conversationId || !messageId) return;
    const dedupeKey = `${conversationId}:${messageId}`;
    if (this.ackedDeliveredIds.has(dedupeKey)) return;
    this.ackedDeliveredIds.add(dedupeKey);
    while (this.ackedDeliveredIds.size > 500) {
      const oldest = this.ackedDeliveredIds.values().next().value;
      if (oldest === undefined) break;
      this.ackedDeliveredIds.delete(oldest);
    }
    this.socket.emit('dm:delivered', { conversationId, messageId });
  }

  public emitRaw(event: string, data: any): void {
    if (!this.socket || !this.socket.connected) return;
    this.socket.emit(event, data);
  }

  public async joinRoom(room: string): Promise<boolean> {
    if (!room) return false;
    const prevCount = this.roomRefCounts.get(room) ?? 0;
    this.roomRefCounts.set(room, prevCount + 1);
    const alreadySubscribed = this.subscribedRooms.has(room);
    this.subscribedRooms.add(room);
    if (!this.socket || !this.socket.connected) return false;
    if (alreadySubscribed && prevCount > 0) return true;
    return new Promise<boolean>((resolve) => {
      this.socket?.emit('room:join', { room }, (ack: any) => {
        const ok = Boolean(ack && ack.ok);
        if (!ok) {
          this.subscribedRooms.delete(room);
          this.roomRefCounts.delete(room);
        }
        resolve(ok);
      });
    });
  }

  public async leaveRoom(room: string): Promise<boolean> {
    if (!room) return false;
    const prevCount = this.roomRefCounts.get(room) ?? 0;
    if (prevCount > 1) {
      this.roomRefCounts.set(room, prevCount - 1);
      return true;
    }
    this.roomRefCounts.delete(room);
    this.subscribedRooms.delete(room);
    if (!this.socket || !this.socket.connected) return false;
    return new Promise<boolean>((resolve) => {
      this.socket?.emit('room:leave', { room }, (ack: any) => {
        resolve(Boolean(ack && ack.ok));
      });
    });
  }

  public async syncPresence(): Promise<string[]> {
    if (!this.socket || !this.socket.connected) return [];
    return new Promise<string[]>((resolve) => {
      this.socket?.emit('presence:sync', {}, (ack: any) => {
        if (ack && ack.ok && Array.isArray(ack.data?.onlineUserIds)) {
          resolve(ack.data.onlineUserIds);
        } else {
          resolve([]);
        }
      });
    });
  }

  public disposeImmediately(): void {
    if (this.releaseTimer) {
      clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
    }
    this.refCount = 0;
    this.teardown();
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    if (this.heartbeatIntervalMs <= 0) return;
    this.heartbeatTimer = setInterval(() => {
      if (this.socket && this.socket.connected) {
        this.socket.emit('presence:heartbeat', {});
      }
    }, this.heartbeatIntervalMs);
    if (typeof (this.heartbeatTimer as any)?.unref === 'function') {
      (this.heartbeatTimer as any).unref();
    }
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private pruneEvictedRooms(envelope: RealtimeEventEnvelope<any, any>): void {
    const drop = (room: string) => {
      this.subscribedRooms.delete(room);
      this.roomRefCounts.delete(room);
    };
    if (envelope.type === REALTIME_EVENT_TYPES.POST_REMOVED) {
      const p = envelope.payload as RealtimePostRemovedPayload | undefined;
      if (p?.postId) {
        drop(p.targetType === 'reel' ? `reel:${p.postId}` : `post:${p.postId}`);
      }
    } else if (envelope.type === REALTIME_EVENT_TYPES.POST_DELETED) {
      const p = envelope.payload as RealtimePostDeletedPayload | undefined;
      if (p?.postId) {
        drop(`post:${p.postId}`);
      }
    } else if (envelope.type === REALTIME_EVENT_TYPES.CACHE_PURGE) {
      const p = envelope.payload as RealtimeCachePurgePayload | undefined;
      if (p?.scope === 'post' && p.postId) {
        drop(`post:${p.postId}`);
      } else if (p?.scope === 'reel' && p.reelId) {
        drop(`reel:${p.reelId}`);
      } else if (p?.scope === 'group' && p.groupId) {
        if (p.reason === 'MOD_ROLE_REVOKED') {
          drop(`group:${p.groupId}:mods`);
        } else {
          drop(`group:${p.groupId}`);
          drop(`group:${p.groupId}:mods`);
        }
      }
    }
  }

  private setStatus(next: RealtimeConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    for (const listener of Array.from(this.statusListeners)) {
      try {
        listener(next);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  private emitRecovery(reason: RealtimeRecoveryReason): void {
    for (const listener of Array.from(this.recoveryListeners)) {
      try {
        listener(reason);
      } catch {
        // Isolate listener errors
      }
    }
  }

  private attachLifecycleListeners(): void {
    if (this.detachLifecycleListeners) return;
    const cleanups: (() => void)[] = [];

    if (this.windowTarget) {
      const onOnline = () => {
        this.isBrowserOffline = false;
        if (!this.sessionManager.getAccessToken() || this.refCount <= 0) return;
        if (!this.socket || !this.socket.connected) {
          this.ensureSocketConnected();
        } else {
          this.socket.emit('presence:heartbeat', {});
        }
        this.emitRecovery('network_online');
      };
      const onOffline = () => {
        this.isBrowserOffline = true;
        this.stopHeartbeat();
        if (this.socket && this.socket.connected) {
          try {
            this.socket.disconnect();
          } catch {
            // ignore disconnect errors while offline
          }
        }
        this.setStatus('disconnected');
      };
      const onPageHide = () => {
        this.stopHeartbeat();
        if (this.socket && this.socket.connected) {
          try {
            this.socket.disconnect();
          } catch {
            // ignore unload disconnect errors
          }
        }
      };
      this.windowTarget.addEventListener('online', onOnline);
      this.windowTarget.addEventListener('offline', onOffline);
      this.windowTarget.addEventListener('pagehide', onPageHide);
      cleanups.push(() => this.windowTarget?.removeEventListener('online', onOnline));
      cleanups.push(() => this.windowTarget?.removeEventListener('offline', onOffline));
      cleanups.push(() => this.windowTarget?.removeEventListener('pagehide', onPageHide));
    }

    if (this.documentTarget) {
      const onVisibilityChange = () => {
        if (this.documentTarget?.visibilityState !== 'visible') return;
        if (this.isBrowserOffline || !this.sessionManager.getAccessToken() || this.refCount <= 0) return;
        if (!this.socket || !this.socket.connected) {
          this.ensureSocketConnected();
        } else {
          this.socket.emit('presence:heartbeat', {});
        }
        this.emitRecovery('visibility');
      };
      this.documentTarget.addEventListener('visibilitychange', onVisibilityChange);
      cleanups.push(() =>
        this.documentTarget?.removeEventListener('visibilitychange', onVisibilityChange),
      );
    }

    this.detachLifecycleListeners = () => {
      for (const fn of cleanups) {
        try {
          fn();
        } catch {
          // ignore
        }
      }
    };
  }

  private attachAuthSubscription(): void {
    if (this.unsubAuth) return;
    this.unsubAuth = this.sessionManager.subscribe((ev) => {
      if (ev.type === 'session_cleared') {
        this.activeSubject = null;
        this.hasConnectedOnce = false;
        this.reconnectAttemptCount = 0;
        this.deduper.clear();
        this.versionGuard.clear();
        this.subscribedRooms.clear();
        this.roomRefCounts.clear();
        this.destroySocket();
        return;
      }

      if (ev.type === 'tokens_updated' && ev.accessToken) {
        const nextSub = decodeJwtSubjectHint(ev.accessToken);
        const prevSub = this.activeSubject;

        // Account switch -> tear down previous user's socket, rooms & version caches cleanly
        if (prevSub && nextSub && prevSub !== nextSub) {
          this.activeSubject = nextSub;
          this.hasConnectedOnce = false;
          this.reconnectAttemptCount = 0;
          this.deduper.clear();
          this.versionGuard.clear();
          this.subscribedRooms.clear();
        this.roomRefCounts.clear();
          this.destroySocket();
          if (this.refCount > 0) {
            this.ensureSocketConnected();
          }
          return;
        }

        if (nextSub) {
          this.activeSubject = nextSub;
        }

        if (this.socket && this.socket.connected) {
          // Seamless credential rotation over open socket without dropping connection
          this.socket.emit('auth:refresh', { token: ev.accessToken });
        } else if (this.refCount > 0) {
          this.ensureSocketConnected();
        }
      }
    });
  }

  private ensureSocketConnected(): void {
    if (this.isBrowserOffline) {
      this.setStatus('disconnected');
      return;
    }

    if (this.socket) {
      if (!this.socket.connected) {
        this.setStatus('connecting');
        this.socket.connect();
      }
      return;
    }

    const currentToken = this.sessionManager.getAccessToken();
    if (!currentToken) return;

    this.activeSubject = decodeJwtSubjectHint(currentToken);
    this.setStatus('connecting');

    const socket = this.createSocketFn(this.endpointUrl, {
      ...REALTIME_RECONNECT_CONFIG,
      autoConnect: true,
      auth: (cb: (data: Record<string, unknown>) => void) => {
        const attempt = this.reconnectAttemptCount;
        void this.resolveFreshHandshakeToken()
          .then((token) =>
            cb(attempt > 0 ? { token: token ?? '', reconnectAttempt: attempt } : { token: token ?? '' }),
          )
          .catch(() =>
            cb(
              attempt > 0
                ? { token: this.sessionManager.getAccessToken() ?? '', reconnectAttempt: attempt }
                : { token: this.sessionManager.getAccessToken() ?? '' },
            ),
          );
      },
    });

    socket.on('connect', () => {
      const isReconnect = this.hasConnectedOnce;
      this.isBrowserOffline = false;
      this.hasConnectedOnce = true;
      this.setStatus('connected');
      this.startHeartbeat();

      // Re-join subscribed rooms after connect/reconnect
      for (const room of Array.from(this.subscribedRooms)) {
        socket.emit('room:join', { room }, (ack: any) => {
          if (ack && ack.ok === false) {
            this.subscribedRooms.delete(room);
          }
        });
      }

      if (isReconnect) {
        for (const listener of Array.from(this.reconnectListeners)) {
          try {
            listener();
          } catch {
            // Isolate listener errors
          }
        }
        this.emitRecovery('reconnect');
      }
    });

    socket.on('disconnect', () => {
      this.stopHeartbeat();
      if (this.socket === socket) {
        if (this.hasConnectedOnce && !this.isBrowserOffline && this.sessionManager.getAccessToken()) {
          this.reconnectAttemptCount += 1;
        }
        this.setStatus(
          this.isBrowserOffline || !this.sessionManager.getAccessToken() ? 'disconnected' : 'connecting',
        );
      }
    });

    socket.on('connect_error', (err: Error & { data?: { code?: string } }) => {
      const code = err?.data?.code ?? err?.message;
      if (code === 'AUTH_INVALID_TOKEN') {
        // Trigger P0-A single-flight refresh before next backoff attempt
        const failed = this.sessionManager.getAccessToken();
        if (failed) {
          void this.sessionManager
            .recoverFromUnauthorized({ failedAccessToken: failed, errorCode: 'AUTH_INVALID_TOKEN' })
            .catch(() => undefined);
        }
      } else if (code && TERMINAL_SOCKET_REVOKE_REASONS.has(code)) {
        this.subscribedRooms.clear();
        this.roomRefCounts.clear();
        this.destroySocket();
        this.sessionManager.clearSession(code);
      }
    });

    socket.on(REALTIME_ENVELOPE_EVENT, (envelope: RealtimeEventEnvelope<any, any>) => {
      if (!envelope || typeof envelope !== 'object' || typeof envelope.type !== 'string') {
        return;
      }

      if (envelope.type === REALTIME_EVENT_TYPES.SESSION_REVOKED) {
        const payload = envelope.payload as RealtimeSessionRevokedPayload | undefined;
        const reason = payload?.reason ?? 'AUTH_SESSION_REVOKED';
        if (reason === 'AUTH_TOKEN_EXPIRED') {
          void this.sessionManager
            .ensureValidAccessToken()
            .then((fresh) => {
              if (fresh && this.refCount > 0) {
                this.destroySocket();
                this.ensureSocketConnected();
              }
            })
            .catch(() => undefined);
          return;
        }
        if (TERMINAL_SOCKET_REVOKE_REASONS.has(reason)) {
          this.subscribedRooms.clear();
        this.roomRefCounts.clear();
          this.destroySocket();
          this.sessionManager.clearSession(reason);
          return;
        }
      }

      // Deduplicate eventId AND reject unsupported / stale out-of-order event versions
      if (!this.deduper.markIfNew(envelope.eventId)) {
        return;
      }
      if (!this.versionGuard.acceptIfFresh(envelope)) {
        return;
      }

      this.pruneEvictedRooms(envelope);

      for (const listener of Array.from(this.envelopeListeners)) {
        try {
          listener(envelope);
        } catch {
          // Isolate listener errors
        }
      }
    });

    this.socket = socket;
  }

  private async resolveFreshHandshakeToken(): Promise<string | null> {
    try {
      const valid = await this.sessionManager.ensureValidAccessToken();
      return valid ?? this.sessionManager.getAccessToken();
    } catch {
      return this.sessionManager.getAccessToken();
    }
  }

  private destroySocket(): void {
    this.stopHeartbeat();
    if (!this.socket) {
      this.setStatus('disconnected');
      return;
    }
    const sock = this.socket;
    this.socket = null;
    sock.removeAllListeners();
    sock.disconnect();
    this.lastTypingEmitByPeer.clear();
    this.setStatus('disconnected');
  }

  private teardown(): void {
    if (this.unsubAuth) {
      this.unsubAuth();
      this.unsubAuth = null;
    }
    if (this.detachLifecycleListeners) {
      this.detachLifecycleListeners();
      this.detachLifecycleListeners = null;
    }
    this.destroySocket();
    this.hasConnectedOnce = false;
    this.reconnectAttemptCount = 0;
    this.deduper.clear();
    this.versionGuard.clear();
    this.ackedDeliveredIds.clear();
    this.subscribedRooms.clear();
  }
}

export function createRealtimeClientManager(
  options?: RealtimeClientManagerOptions,
): RealtimeClientManager {
  return new RealtimeClientManager(options);
}

// Fast-Refresh-safe singleton stored on globalThis so HMR never opens duplicate connections
const globalHolder = globalThis as unknown as {
  __yamnaRealtimeClient?: RealtimeClientManager;
};

export const realtimeClient: RealtimeClientManager =
  globalHolder.__yamnaRealtimeClient ??
  (globalHolder.__yamnaRealtimeClient = createRealtimeClientManager());
