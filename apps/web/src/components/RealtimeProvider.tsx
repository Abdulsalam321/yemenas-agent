'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  PresenceStatus,
  REALTIME_EVENT_TYPES,
  RealtimeDmTypingPayload,
  RealtimePresenceChangedPayload,
} from '@yamna/shared';
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  applyRealtimeEventToQueryClient,
  realtimeClient,
  RealtimeConnectionStatus,
} from '../lib/realtime-client';
import { RealtimeRecoveryCoordinator } from '../lib/realtime-recovery';

export interface RealtimeContextValue {
  status: RealtimeConnectionStatus;
  typingPeers: Record<string, boolean>;
  onlineUsers: Set<string>;
  newPostsAvailable: boolean;
  emitTyping: (recipientUserId: string, isTyping: boolean) => void;
  isUserOnline: (userId: string) => boolean;
  clearNewPostsAvailable: () => void;
  joinRoom: (room: string) => Promise<boolean>;
  leaveRoom: (room: string) => Promise<boolean>;
}

const RealtimeContext = createContext<RealtimeContextValue>({
  status: 'disconnected',
  typingPeers: {},
  onlineUsers: new Set(),
  newPostsAvailable: false,
  emitTyping: () => undefined,
  isUserOnline: () => false,
  clearNewPostsAvailable: () => undefined,
  joinRoom: async () => false,
  leaveRoom: async () => false,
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
  const [typingPeers, setTypingPeers] = useState<Record<string, boolean>>({});
  const [onlineUsers, setOnlineUsers] = useState<Set<string>>(new Set());
  const [newPostsAvailable, setNewPostsAvailable] = useState<boolean>(false);
  const typingTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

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
        const senderId = (envelope.payload as { senderUserId?: string } | undefined)?.senderUserId;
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
    // (Coalesced to prevent storms; never auto-refetches Home Feed so active reading scroll stays stable)
    const recoveryCoordinator = new RealtimeRecoveryCoordinator({ queryClient });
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

  const isUserOnline = useCallback(
    (userId: string) => {
      return onlineUsers.has(userId);
    },
    [onlineUsers],
  );

  const clearNewPostsAvailable = useCallback(() => {
    setNewPostsAvailable(false);
  }, []);

  const joinRoom = useCallback(async (room: string) => {
    return realtimeClient.joinRoom(room);
  }, []);

  const leaveRoom = useCallback(async (room: string) => {
    return realtimeClient.leaveRoom(room);
  }, []);

  return (
    <RealtimeContext.Provider
      value={{
        status,
        typingPeers,
        onlineUsers,
        newPostsAvailable,
        emitTyping,
        isUserOnline,
        clearNewPostsAvailable,
        joinRoom,
        leaveRoom,
      }}
    >
      {children}
    </RealtimeContext.Provider>
  );
}

export function useRealtime(): RealtimeContextValue {
  return useContext(RealtimeContext);
}
