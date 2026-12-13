'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  PresenceStatus,
  REALTIME_EVENT_TYPES,
  RealtimeDirectMessagePayload,
  RealtimeDmTypingPayload,
  RealtimeMessagingCachePurgePayload,
  RealtimePresenceChangedPayload,
} from '@yamna/shared';
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  applyRealtimeEventToQueryClient,
  realtimeClient,
  RealtimeConnectionStatus,
} from '../lib/realtime-client';
import { RealtimeRecoveryCoordinator } from '../lib/realtime-recovery';

export type MessagingCachePurgeListener = (peerUserId: string, reason: string) => void;

export interface RealtimeContextValue {
  status: RealtimeConnectionStatus;
  isBrowserOnline: boolean;
  isSelfOnline: boolean;
  typingPeers: Record<string, boolean>;
  onlineUsers: Set<string>;
  newPostsAvailable: boolean;
  emitTyping: (recipientUserId: string, isTyping: boolean) => void;
  emitDelivered: (conversationId: string, messageId: string) => void;
  setActiveThreadPeerId: (peerId: string | null) => void;
  subscribeMessagingPurge: (listener: MessagingCachePurgeListener) => () => void;
  isUserOnline: (userId: string) => boolean;
  refreshPresence: () => Promise<void>;
  clearNewPostsAvailable: () => void;
  joinRoom: (room: string) => Promise<boolean>;
  leaveRoom: (room: string) => Promise<boolean>;
  emitRaw: (event: string, data: any) => void;
}

const RealtimeContext = createContext<RealtimeContextValue>({
  status: 'disconnected',
  isBrowserOnline: true,
  isSelfOnline: false,
  typingPeers: {},
  onlineUsers: new Set(),
  newPostsAvailable: false,
  emitTyping: () => undefined,
  emitDelivered: () => undefined,
  setActiveThreadPeerId: () => undefined,
  subscribeMessagingPurge: () => () => undefined,
  isUserOnline: () => false,
  refreshPresence: async () => undefined,
  clearNewPostsAvailable: () => undefined,
  joinRoom: async () => false,
  leaveRoom: async () => false,
  emitRaw: () => undefined,
});

const TYPING_DISPLAY_TTL_MS = 3_500;

/**
 * StrictMode- & Fast-Refresh-safe Real-Time Provider bridging Socket.IO events
 * into TanStack Query v5 caches, ephemeral DM typing state, room subscriptions,
 * feed update banners, and privacy-first presence.
 */
export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<RealtimeConnectionStatus>(() => realtimeClient.getStatus());
  const [isBrowserOnline, setIsBrowserOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [typingPeers, setTypingPeers] = useState<Record<string, boolean>>({});
  const [onlineUsers, setOnlineUsers] = useState<Set<string>>(new Set());
  const [newPostsAvailable, setNewPostsAvailable] = useState<boolean>(false);
  const typingTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const activeThreadPeerIdRef = useRef<string | null>(null);
  const messagingPurgeListenersRef = useRef<Set<MessagingCachePurgeListener>>(new Set());

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => setIsBrowserOnline(true);
    const handleOffline = () => {
      setIsBrowserOnline(false);
      setOnlineUsers(new Set());
    };
    setIsBrowserOnline(typeof navigator !== 'undefined' ? navigator.onLine : true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    const releaseLease = realtimeClient.retain();
    const unsubStatus = realtimeClient.subscribeStatus((newStatus) => {
      setStatus(newStatus);
      if (newStatus === 'connected') {
        // Sync initial presence of mutual opted-in friends upon connection
        void realtimeClient.syncPresence().then((ids) => {
          setOnlineUsers(new Set(ids ?? []));
        });
      } else if (newStatus === 'disconnected') {
        setOnlineUsers(new Set());
        setNewPostsAvailable(false);
      }
    });

    const unsubEnvelopes = realtimeClient.subscribeEnvelopes((envelope) => {
      // Ephemeral DM typing indicator
      if (envelope.type === REALTIME_EVENT_TYPES.DM_TYPING) {
        const payload = envelope.payload as RealtimeDmTypingPayload | undefined;
        if (!payload?.senderUserId) return;
        const peerId = payload.senderUserId;

        const existingTimer = typingTimersRef.current.get(peerId);
        if (existingTimer) {
          clearTimeout(existingTimer);
          typingTimersRef.current.delete(peerId);
        }

        if (payload.isTyping) {
          setTypingPeers((prev) => (prev[peerId] ? prev : { ...prev, [peerId]: true }));
          const timer = setTimeout(() => {
            typingTimersRef.current.delete(peerId);
            setTypingPeers((prev) => {
              if (!prev[peerId]) return prev;
              const next = { ...prev };
              delete next[peerId];
              return next;
            });
          }, TYPING_DISPLAY_TTL_MS);
          typingTimersRef.current.set(peerId, timer);
        } else {
          setTypingPeers((prev) => {
            if (!prev[peerId]) return prev;
            const next = { ...prev };
            delete next[peerId];
            return next;
          });
        }
        return;
      }

      if (envelope.type === REALTIME_EVENT_TYPES.DM_CREATED) {
        const msgPayload = envelope.payload as RealtimeDirectMessagePayload | undefined;
        const senderId = msgPayload?.senderUserId;
        const currentUid = realtimeClient.getCurrentUserId();
        if (senderId) {
          const existingTimer = typingTimersRef.current.get(senderId);
          if (existingTimer) {
            clearTimeout(existingTimer);
            typingTimersRef.current.delete(senderId);
          }
          setTypingPeers((prev) => {
            if (!prev[senderId]) return prev;
            const next = { ...prev };
            delete next[senderId];
            return next;
          });
        }
        // Phase 2C: Emit recipient delivery ack ONLY on genuine incoming accepted dm.created
        if (
          msgPayload?.id &&
          msgPayload.conversationId &&
          senderId &&
          currentUid &&
          senderId !== currentUid &&
          msgPayload.viewerRequestStatus !== 'pending_request'
        ) {
          realtimeClient.emitDelivered(msgPayload.conversationId, msgPayload.id);
        }
      }

      // Phase 2C: Immediate bilateral-block messaging cache purge across all active tabs/sessions
      if (envelope.type === REALTIME_EVENT_TYPES.MESSAGING_CACHE_PURGE) {
        const payload = envelope.payload as RealtimeMessagingCachePurgePayload | undefined;
        if (payload?.peerUserId) {
          const peerId = payload.peerUserId;
          const existingTimer = typingTimersRef.current.get(peerId);
          if (existingTimer) {
            clearTimeout(existingTimer);
            typingTimersRef.current.delete(peerId);
          }
          setTypingPeers((prev) => {
            if (!prev[peerId]) return prev;
            const next = { ...prev };
            delete next[peerId];
            return next;
          });
          setOnlineUsers((prev) => {
            if (!prev.has(peerId)) return prev;
            const next = new Set(prev);
            next.delete(peerId);
            return next;
          });
          applyRealtimeEventToQueryClient(
            queryClient,
            envelope,
            realtimeClient.getCurrentUserId(),
          );
          for (const listener of Array.from(messagingPurgeListenersRef.current)) {
            try {
              listener(peerId, payload.reason);
            } catch {
              // Isolate subscriber errors
            }
          }
        }
        return;
      }

      // Privacy-First Presence updates
      if (envelope.type === REALTIME_EVENT_TYPES.PRESENCE_CHANGED) {
        const payload = envelope.payload as RealtimePresenceChangedPayload | undefined;
        if (payload?.userId) {
          const userId = payload.userId;
          setOnlineUsers((prev) => {
            const next = new Set(prev);
            if (payload.status === 'online') {
              next.add(userId);
            } else {
              next.delete(userId);
            }
            return next;
          });
        }
        return;
      }

      // Feed new available indicator (shows banner, never auto-prepends)
      if (envelope.type === REALTIME_EVENT_TYPES.FEED_NEW_AVAILABLE) {
        setNewPostsAvailable(true);
      }

      // Apply to TanStack Query caches
      applyRealtimeEventToQueryClient(
        queryClient,
        envelope,
        realtimeClient.getCurrentUserId(),
      );
    });

    // Reliable `sinceId` forward recovery on socket reconnect, tab visibility restoration, & network online
    // Phase 2C: Strictly catches up ONLY the actively open conversation (`activeThreadPeerIdRef`) — read-only!
    const recoveryCoordinator = new RealtimeRecoveryCoordinator({
      queryClient,
      getActiveThreadPeerId: () => activeThreadPeerIdRef.current,
    });
    const unsubRecovery = realtimeClient.subscribeRecovery((reason) => {
      void recoveryCoordinator.trigger(reason);
      void realtimeClient.syncPresence().then((ids) => {
        setOnlineUsers(new Set(ids ?? []));
      });
    });

    return () => {
      unsubRecovery();
      unsubEnvelopes();
      unsubStatus();
      releaseLease();
      for (const timer of typingTimersRef.current.values()) {
        clearTimeout(timer);
      }
      typingTimersRef.current.clear();
    };
  }, [queryClient]);

  const emitTyping = useCallback((recipientUserId: string, isTyping: boolean) => {
    realtimeClient.emitTyping(recipientUserId, isTyping);
  }, []);

  const emitDelivered = useCallback((conversationId: string, messageId: string) => {
    realtimeClient.emitDelivered(conversationId, messageId);
  }, []);

  const setActiveThreadPeerId = useCallback((peerId: string | null) => {
    activeThreadPeerIdRef.current = peerId;
  }, []);

  const subscribeMessagingPurge = useCallback((listener: MessagingCachePurgeListener) => {
    messagingPurgeListenersRef.current.add(listener);
    return () => {
      messagingPurgeListenersRef.current.delete(listener);
    };
  }, []);

  const isUserOnline = useCallback(
    (userId: string) => {
      return isBrowserOnline && onlineUsers.has(userId);
    },
    [isBrowserOnline, onlineUsers],
  );

  const refreshPresence = useCallback(async () => {
    if (!isBrowserOnline) {
      setOnlineUsers(new Set());
      return;
    }
    const ids = await realtimeClient.syncPresence();
    setOnlineUsers(new Set(ids ?? []));
  }, [isBrowserOnline]);

  const clearNewPostsAvailable = useCallback(() => {
    setNewPostsAvailable(false);
  }, []);

  const joinRoom = useCallback(async (room: string) => {
    return realtimeClient.joinRoom(room);
  }, []);

  const leaveRoom = useCallback(async (room: string) => {
    return realtimeClient.leaveRoom(room);
  }, []);

  const emitRaw = useCallback((event: string, data: any) => {
    realtimeClient.emitRaw(event, data);
  }, []);

  const isSelfOnline = isBrowserOnline && status === 'connected';

  return (
    <RealtimeContext.Provider
      value={{
        status,
        isBrowserOnline,
        isSelfOnline,
        typingPeers,
        onlineUsers,
        newPostsAvailable,
        emitTyping,
        emitDelivered,
        setActiveThreadPeerId,
        subscribeMessagingPurge,
        isUserOnline,
        refreshPresence,
        clearNewPostsAvailable,
        joinRoom,
        leaveRoom,
        emitRaw,
      }}
    >
      {children}
    </RealtimeContext.Provider>
  );
}

export function useRealtime(): RealtimeContextValue {
  return useContext(RealtimeContext);
}
