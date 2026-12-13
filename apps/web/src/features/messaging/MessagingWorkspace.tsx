'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangleIcon } from '../../components/Icons';
import { useRealtime } from '../../components/RealtimeProvider';
import { ApiEnvelopeSuccess, API_BASE_URL, apiRequest, YamnaApiError } from '../../lib/api';
import { Lang } from '../../lib/i18n';
import { isAbortLikeError } from '../../lib/query-client';
import { queryKeys } from '../../lib/query-keys';
import { CallOverlay, CallUiState } from './components/CallOverlay';
import { ConversationList, InboxFilterTab } from './components/ConversationList';
import { ConversationThread, EmptyThreadPlaceholder } from './components/ConversationThread';
import { NewConversationModal } from './components/NewConversationModal';
import { generateClientMessageId, mergeMessagesChronologically } from './messaging.utils';
import { ConversationItem, DirectMessageItem, PeerMini, ThreadMeta } from './types';

export interface MessagingWorkspaceProps {
  lang: Lang;
  token: string;
  currentUserId: string;
  initialPeer?: PeerMini | null;
  initialPeerId?: string | null;
  initialFolder?: InboxFilterTab;
  onActivePeerChange?: (peer: PeerMini | null) => void;
  onMobileChatOpenChange?: (isOpen: boolean) => void;
  onInspectProfile?: (username: string) => void;
  onUnreadChanged?: (count: number) => void;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

const DEFAULT_THREAD_META: ThreadMeta = {
  conversationId: null,
  viewerRequestStatus: 'accepted',
  peerRequestState: 'accepted',
  canSend: true,
  sendBlockedReason: null,
  peerCanReceiveTyping: true,
  pendingMessagesCount: 0,
  pendingMessagesLimit: 3,
  hasMoreOlder: false,
  beforeCursor: null,
  hasMoreNewer: false,
  lastReadMessageIdByPeer: null,
};

function extractThreadMeta(meta: ApiEnvelopeSuccess<unknown>['meta'] | undefined): ThreadMeta {
  if (!meta) return { ...DEFAULT_THREAD_META };
  return {
    conversationId: meta.conversationId ?? null,
    viewerRequestStatus: meta.viewerRequestStatus ?? 'accepted',
    peerRequestState: meta.peerRequestState ?? 'accepted',
    canSend: meta.canSend ?? true,
    sendBlockedReason: (meta.sendBlockedReason as ThreadMeta['sendBlockedReason']) ?? null,
    peerCanReceiveTyping: meta.peerCanReceiveTyping ?? true,
    pendingMessagesCount: meta.pendingMessagesCount ?? 0,
    pendingMessagesLimit: meta.pendingMessagesLimit ?? 3,
    hasMoreOlder: Boolean(meta.hasMoreOlder),
    beforeCursor: meta.beforeCursor ?? null,
    hasMoreNewer: Boolean(meta.hasMoreNewer),
    lastReadMessageIdByPeer: meta.lastReadMessageIdByPeer ?? null,
  };
}

export function MessagingWorkspace({
  lang,
  token,
  currentUserId,
  initialPeer,
  initialPeerId,
  initialFolder,
  onActivePeerChange,
  onMobileChatOpenChange,
  onInspectProfile,
  onUnreadChanged,
  onFeedback,
}: MessagingWorkspaceProps) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const {
    status: realtimeStatus,
    isBrowserOnline,
    isSelfOnline,
    onlineUsers,
    typingPeers,
    emitTyping,
    setActiveThreadPeerId,
    subscribeMessagingPurge,
    isUserOnline,
    refreshPresence,
    emitRaw,
  } = useRealtime();

  const [callOpen, setCallOpen] = useState(false);
  const [callType, setCallType] = useState<'voice' | 'video'>('voice');
  const [callState, setCallState] = useState<CallUiState>('idle');
  const [activeCallId, setActiveCallId] = useState<string | null>(null);
  const [callDuration, setCallDuration] = useState(0);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [isVideoOff, setIsVideoOff] = useState(false);
  const callTimerRef = useRef<number | null>(null);

  const privacyQuery = useQuery<{ showOnlinePresence: boolean }>({
    queryKey: queryKeys.profiles.privacy(),
    enabled: Boolean(token),
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<{ showOnlinePresence: boolean }>('/privacy', { token, lang, signal });
      return res.data;
    },
  });

  const showOnlinePresence = Boolean(privacyQuery.data?.showOnlinePresence);

  const togglePresenceMutation = useMutation({
    mutationFn: (nextShow: boolean) =>
      apiRequest<{ showOnlinePresence: boolean }>('/privacy', {
        method: 'PATCH',
        token,
        lang,
        body: { showOnlinePresence: nextShow },
      }),
    onSuccess: (res) => {
      queryClient.setQueryData(queryKeys.profiles.privacy(), (prev: Record<string, unknown> | undefined) => ({
        ...(prev ?? {}),
        ...res.data,
      }));
      void refreshPresence();
      onFeedback(
        'success',
        res.data.showOnlinePresence
          ? ar
            ? 'تم تفعيل حالة «متصل الآن» للأصدقاء.'
            : 'Online status enabled for friends.'
          : ar
            ? 'تم إخفاء حالة الاتصال عن الآخرين.'
            : 'Online status hidden.',
      );
    },
    onError: (err) => handleErr(err),
  });

  const [activePeer, setActivePeer] = useState<PeerMini | null>(initialPeer ?? null);
  const [filterTab, setFilterTab] = useState<InboxFilterTab>(initialFolder ?? 'all');
  const [rawSearch, setRawSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [blockConfirmOpen, setBlockConfirmOpen] = useState(false);

  // Additional cursor-loaded conversation pages & older message pages
  const [extraConvs, setExtraConvs] = useState<ConversationItem[]>([]);
  const [extraConvCursor, setExtraConvCursor] = useState<string | null>(null);
  const [extraConvHasMore, setExtraConvHasMore] = useState<boolean | null>(null);
  const [isLoadingMoreConvs, setIsLoadingMoreConvs] = useState(false);
  const [isLoadingOlderMsgs, setIsLoadingOlderMsgs] = useState(false);

  // Dynamic mobile visualViewport height for keyboard-safe full-screen chat
  const [mobileViewportStyle, setMobileViewportStyle] = useState<React.CSSProperties | undefined>(
    undefined,
  );

  // Track highest marked-read message ID per peer to avoid duplicate POST /read calls
  const lastMarkedReadByPeerRef = useRef<Map<string, string>>(new Map());

  const activePeerId = activePeer?.id ?? null;

  const handleErr = useCallback(
    (err: unknown) => {
      if (isAbortLikeError(err)) return;
      if (err instanceof YamnaApiError) {
        onFeedback('error', err.localized(lang));
      } else if (err instanceof Error) {
        onFeedback('error', err.message);
      }
    },
    [lang, onFeedback],
  );

  // Sync incoming initialPeer or initialFolder (e.g. clicking "Message", notification deep-link, or `/messages/[peerId]`)
  useEffect(() => {
    if (initialPeer) {
      setActivePeer(initialPeer);
    }
  }, [initialPeer]);

  useEffect(() => {
    if (initialFolder) {
      setFilterTab(initialFolder);
    }
  }, [initialFolder]);

  // Notify parent shell so mobile bottom-nav hides when mobile chat detail view is open,
  // AND register the single actively open peer with RealtimeRecoveryCoordinator (Phase 2C active-only catch-up!)
  useEffect(() => {
    onActivePeerChange?.(activePeer);
    onMobileChatOpenChange?.(Boolean(activePeer));
    setActiveThreadPeerId(activePeer?.id ?? null);
    return () => {
      onMobileChatOpenChange?.(false);
      setActiveThreadPeerId(null);
    };
  }, [activePeer, onActivePeerChange, onMobileChatOpenChange, setActiveThreadPeerId]);

  // Phase 2C: Close open conversation immediately if bilateral block / cache purge arrives from any session
  useEffect(() => {
    return subscribeMessagingPurge((purgedPeerId) => {
      setExtraConvs((prev) => prev.filter((c) => c.peer.id !== purgedPeerId));
      if (activePeerId && activePeerId === purgedPeerId) {
        setBlockConfirmOpen(false);
        setActivePeer(null);
        onFeedback(
          'error',
          ar
            ? 'هذا المستخدم لم يعد متاحًا للمراسلة.'
            : 'This user is no longer available for messaging.',
        );
      }
    });
  }, [activePeerId, ar, onFeedback, subscribeMessagingPurge]);

  // Debounce inbox search query
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(rawSearch.trim()), 260);
    return () => clearTimeout(timer);
  }, [rawSearch]);

  // Reset extra pagination when filter or search changes
  useEffect(() => {
    setExtraConvs([]);
    setExtraConvCursor(null);
    setExtraConvHasMore(null);
  }, [filterTab, debouncedSearch]);

  // Track mobile virtual keyboard via window.visualViewport when a chat is open on phones (< 768px)
  useEffect(() => {
    if (!activePeerId || typeof window === 'undefined') {
      setMobileViewportStyle(undefined);
      return;
    }

    const updateViewport = () => {
      if (window.innerWidth >= 768) {
        setMobileViewportStyle(undefined);
        return;
      }
      const vv = window.visualViewport;
      if (!vv) {
        setMobileViewportStyle(undefined);
        return;
      }
      const topbarH = 56;
      const availH = Math.max(240, Math.round(vv.height - topbarH));
      setMobileViewportStyle({
        top: `${topbarH + Math.round(vv.offsetTop)}px`,
        height: `${availH}px`,
      });
    };

    updateViewport();
    window.addEventListener('resize', updateViewport);
    window.visualViewport?.addEventListener('resize', updateViewport);
    window.visualViewport?.addEventListener('scroll', updateViewport);
    return () => {
      window.removeEventListener('resize', updateViewport);
      window.visualViewport?.removeEventListener('resize', updateViewport);
      window.visualViewport?.removeEventListener('scroll', updateViewport);
    };
  }, [activePeerId]);

  // Stop typing signal when switching peer or unmounting
  useEffect(() => {
    const peerId = activePeerId;
    return () => {
      if (peerId) {
        emitTyping(peerId, false);
      }
    };
  }, [activePeerId, emitTyping]);

  // 1. Primary inbox query — SHARES exact queryKeys.messages.conversations() with Topbar & Sidebar!
  const inboxQuery = useQuery<ApiEnvelopeSuccess<ConversationItem[]>>({
    queryKey: queryKeys.messages.conversations(),
    enabled: Boolean(token),
    queryFn: ({ signal }) =>
      apiRequest<ConversationItem[]>('/messages/conversations', { token, lang, signal }),
  });

  // 2. Filtered / Requests / Searched query (only active when user switches filter or types a query)
  const isDefaultInboxView = filterTab === 'all' && debouncedSearch === '';
  const filteredListQuery = useQuery<ApiEnvelopeSuccess<ConversationItem[]>>({
    queryKey: queryKeys.messages.search(
      filterTab === 'requests' ? 'requests' : 'inbox',
      filterTab === 'unread',
      debouncedSearch,
    ),
    enabled: Boolean(token && !isDefaultInboxView),
    queryFn: ({ signal }) => {
      const params = new URLSearchParams();
      params.set('folder', filterTab === 'requests' ? 'requests' : 'inbox');
      if (filterTab === 'unread') params.set('unreadOnly', 'true');
      if (debouncedSearch) params.set('q', debouncedSearch);
      return apiRequest<ConversationItem[]>(`/conversations?${params.toString()}`, {
        token,
        lang,
        signal,
      });
    },
  });

  const activeListQuery = isDefaultInboxView ? inboxQuery : filteredListQuery;

  const conversations = useMemo(() => {
    const base = activeListQuery.data?.data ?? [];
    if (extraConvs.length === 0) return base;
    const seen = new Set(base.map((c) => c.conversationId || c.peer.id));
    const merged = [...base];
    for (const item of extraConvs) {
      const k = item.conversationId || item.peer.id;
      if (!seen.has(k)) {
        seen.add(k);
        merged.push(item);
      }
    }
    return merged;
  }, [activeListQuery.data, extraConvs]);

  const totalUnread =
    inboxQuery.data?.meta.unreadCount ?? activeListQuery.data?.meta.unreadCount ?? 0;
  const pendingRequestsCount =
    inboxQuery.data?.meta.pendingRequestsCount ??
    activeListQuery.data?.meta.pendingRequestsCount ??
    0;

  // Deep-link `/messages/[peerId]` resolution: match from loaded inbox/requests or open immediately by peerId
  useEffect(() => {
    if (!initialPeerId || !/^\d{1,19}$/.test(initialPeerId)) return;
    const fromLists =
      conversations.find((c) => c.peer.id === initialPeerId)?.peer ??
      inboxQuery.data?.data.find((c) => c.peer.id === initialPeerId)?.peer ??
      filteredListQuery.data?.data.find((c) => c.peer.id === initialPeerId)?.peer ??
      null;
    if (fromLists) {
      setActivePeer((prev) =>
        prev?.id === fromLists.id && prev.username === fromLists.username && prev.fullName === fromLists.fullName
          ? prev
          : fromLists,
      );
      return;
    }
    setActivePeer((prev) =>
      prev?.id === initialPeerId
        ? prev
        : {
            id: initialPeerId,
            username: `user_${initialPeerId}`,
            fullName: ar ? 'محادثة مباشرة' : 'Direct Conversation',
            avatarMediaId: null,
          },
    );
  }, [initialPeerId, conversations, inboxQuery.data, filteredListQuery.data, ar]);

  const effectiveConvHasMore =
    extraConvHasMore !== null ? extraConvHasMore : Boolean(activeListQuery.data?.meta.hasMore);
  const effectiveConvCursor =
    extraConvCursor !== null ? extraConvCursor : (activeListQuery.data?.meta.cursor ?? null);

  useEffect(() => {
    if (onUnreadChanged && inboxQuery.data) {
      onUnreadChanged(inboxQuery.data.meta.unreadCount ?? 0);
    }
  }, [inboxQuery.data, onUnreadChanged]);

  // 3. Active Thread Messages — SHARES exact queryKeys.messages.thread(peerId) with RealtimeClient & Recovery!
  const threadQuery = useQuery<DirectMessageItem[]>({
    queryKey: queryKeys.messages.thread(activePeerId ?? '__none__'),
    enabled: Boolean(token && activePeerId),
    staleTime: 10_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<DirectMessageItem[]>(`/messages/${activePeerId}`, {
        token,
        lang,
        signal,
      });
      // Persist rich Phase 2B threadMeta cleanly in companion cache key
      queryClient.setQueryData<ThreadMeta>(
        queryKeys.messages.threadMeta(activePeerId!),
        extractThreadMeta(res.meta),
      );
      // Merge with any existing optimistic failed/sending messages or live socket messages
      const existing =
        queryClient.getQueryData<DirectMessageItem[]>(queryKeys.messages.thread(activePeerId!)) ?? [];
      const pendingLocals = existing.filter((m) => m.localStatus === 'failed' || m.localStatus === 'sending');
      return mergeMessagesChronologically(pendingLocals, res.data);
    },
  });

  const threadMetaQuery = useQuery<ThreadMeta>({
    queryKey: queryKeys.messages.threadMeta(activePeerId ?? '__none__'),
    enabled: false, // Populated directly by threadQuery / send / accept / reject / loadOlder
  });

  // Fallback threadMeta derived from selected conversation summary if threadMeta hasn't arrived yet
  const activeConversationRow = useMemo(
    () =>
      conversations.find((c) => c.peer.id === activePeerId) ??
      inboxQuery.data?.data.find((c) => c.peer.id === activePeerId) ??
      null,
    [conversations, inboxQuery.data, activePeerId],
  );

  const threadMeta: ThreadMeta | null = useMemo(() => {
    if (threadMetaQuery.data) return threadMetaQuery.data;
    if (!activeConversationRow) return null;
    return {
      ...DEFAULT_THREAD_META,
      conversationId: activeConversationRow.conversationId ?? null,
      viewerRequestStatus: activeConversationRow.viewerRequestStatus ?? 'accepted',
      peerRequestState: activeConversationRow.peerRequestState ?? 'accepted',
      canSend: activeConversationRow.canSend ?? true,
      sendBlockedReason: activeConversationRow.sendBlockedReason ?? null,
      pendingMessagesCount: activeConversationRow.pendingMessagesCount ?? 0,
      pendingMessagesLimit: activeConversationRow.pendingMessagesLimit ?? 3,
      lastReadMessageIdByPeer: activeConversationRow.lastReadMessageIdByPeer ?? null,
    };
  }, [threadMetaQuery.data, activeConversationRow]);

  // 4. Explicit Phase 2B Read Receipt Mutation (`POST /messages/:peerId/read`)
  const markReadMutation = useMutation({
    mutationFn: ({ peerId, lastReadMessageId }: { peerId: string; lastReadMessageId: string }) =>
      apiRequest<{
        conversationId: string;
        peerUserId: string;
        lastReadMessageId: string;
        readAt: string | null;
        markedCount: number;
        unreadCount: number;
      }>(`/messages/${peerId}/read`, {
        method: 'POST',
        token,
        lang,
        body: { lastReadMessageId },
      }),
    onSuccess: (res, vars) => {
      if (res.data.markedCount > 0) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
        if (!isDefaultInboxView) {
          void queryClient.invalidateQueries({ queryKey: ['messages', 'list'] });
        }
        // Update local cached incoming messages with readAt
        if (res.data.readAt) {
          queryClient.setQueryData<DirectMessageItem[]>(
            queryKeys.messages.thread(vars.peerId),
            (prev) =>
              prev?.map((m) =>
                m.senderUserId !== currentUserId && !m.readAt
                  ? { ...m, readAt: res.data.readAt, deliveryStatus: 'read' }
                  : m,
              ),
          );
        }
      }
    },
  });

  const handleMarkVisibleRead = useCallback(
    (lastIncomingMessageId: string) => {
      if (!activePeerId) return;
      const prevMarked = lastMarkedReadByPeerRef.current.get(activePeerId);
      if (prevMarked && BigInt(lastIncomingMessageId) <= BigInt(prevMarked)) {
        return;
      }
      // Only send if either conversation shows unread or that incoming message has readAt === null
      const cachedThread = queryClient.getQueryData<DirectMessageItem[]>(
        queryKeys.messages.thread(activePeerId),
      );
      const targetMsg = cachedThread?.find((m) => m.id === lastIncomingMessageId);
      const hasUnreadOnConv = (activeConversationRow?.unreadCount ?? 0) > 0;
      if (!hasUnreadOnConv && targetMsg?.readAt) {
        lastMarkedReadByPeerRef.current.set(activePeerId, lastIncomingMessageId);
        return;
      }

      lastMarkedReadByPeerRef.current.set(activePeerId, lastIncomingMessageId);
      markReadMutation.mutate(
        { peerId: activePeerId, lastReadMessageId: lastIncomingMessageId },
        {
          onError: () => {
            // Allow retry if request failed transiently
            if (lastMarkedReadByPeerRef.current.get(activePeerId) === lastIncomingMessageId) {
              lastMarkedReadByPeerRef.current.delete(activePeerId);
            }
          },
        },
      );
    },
    [activePeerId, activeConversationRow, queryClient, markReadMutation],
  );

  // 5. Optimistic Send Mutation with Idempotency-Key & Failure/Retry Preservation
  const sendMessageMutation = useMutation({
    mutationFn: ({
      peerId,
      bodyText,
      clientMessageId,
    }: {
      peerId: string;
      bodyText: string | null;
      clientMessageId: string;
      tempId: string;
    }) =>
      apiRequest<DirectMessageItem>(`/messages/${peerId}`, {
        method: 'POST',
        token,
        lang,
        idempotencyKey: clientMessageId,
        body: { bodyText, clientMessageId },
      }),
    onMutate: (vars) => {
      const optimistic: DirectMessageItem = {
        id: vars.tempId,
        senderUserId: currentUserId,
        recipientUserId: vars.peerId,
        bodyText: vars.bodyText,
        clientMessageId: vars.clientMessageId,
        deliveryStatus: 'sent',
        readAt: null,
        createdAt: new Date().toISOString(),
        localStatus: 'sending',
        localError: null,
      };
      queryClient.setQueryData<DirectMessageItem[]>(
        queryKeys.messages.thread(vars.peerId),
        (prev) => {
          const list = prev ?? [];
          const withoutPrevRetry = list.filter(
            (m) => m.id !== vars.tempId && m.clientMessageId !== vars.clientMessageId,
          );
          return mergeMessagesChronologically(withoutPrevRetry, [optimistic]);
        },
      );
    },
    onSuccess: (res, vars) => {
      queryClient.setQueryData<DirectMessageItem[]>(
        queryKeys.messages.thread(vars.peerId),
        (prev) => mergeMessagesChronologically(prev ?? [], [res.data]),
      );
      // Merge updated threadMeta returned in POST response meta
      queryClient.setQueryData<ThreadMeta>(queryKeys.messages.threadMeta(vars.peerId), (prev) => ({
        ...(prev ?? DEFAULT_THREAD_META),
        conversationId: res.meta.conversationId ?? prev?.conversationId ?? null,
        viewerRequestStatus: res.meta.viewerRequestStatus ?? prev?.viewerRequestStatus ?? 'accepted',
        peerRequestState: res.meta.peerRequestState ?? prev?.peerRequestState ?? 'accepted',
        canSend: res.meta.canSend ?? prev?.canSend ?? true,
        sendBlockedReason:
          (res.meta.sendBlockedReason as ThreadMeta['sendBlockedReason']) ??
          prev?.sendBlockedReason ??
          null,
        pendingMessagesCount: res.meta.pendingMessagesCount ?? prev?.pendingMessagesCount ?? 0,
        pendingMessagesLimit: res.meta.pendingMessagesLimit ?? prev?.pendingMessagesLimit ?? 3,
      }));
      emitTyping(vars.peerId, false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
      if (!isDefaultInboxView) {
        void queryClient.invalidateQueries({ queryKey: ['messages', 'list'] });
      }
    },
    onError: (err, vars) => {
      const errMsg =
        err instanceof YamnaApiError
          ? err.localized(lang)
          : ar
            ? 'تعذّر إرسال الرسالة'
            : 'Failed to send';
      queryClient.setQueryData<DirectMessageItem[]>(
        queryKeys.messages.thread(vars.peerId),
        (prev) =>
          (prev ?? []).map((m) =>
            m.id === vars.tempId || m.clientMessageId === vars.clientMessageId
              ? { ...m, localStatus: 'failed', localError: errMsg }
              : m,
          ),
      );
      handleErr(err);
    },
  });

  const handleSend = useCallback(
    (bodyText: string) => {
      if (!activePeerId) return;
      const clientMessageId = generateClientMessageId();
      const tempId = `tmp_${clientMessageId}`;
      sendMessageMutation.mutate({ peerId: activePeerId, bodyText, clientMessageId, tempId });
    },
    [activePeerId, sendMessageMutation],
  );

  const handleRetryFailedMessage = useCallback(
    (msg: DirectMessageItem) => {
      if (!activePeerId) return;
      const clientMessageId = msg.clientMessageId || generateClientMessageId();
      sendMessageMutation.mutate({
        peerId: activePeerId,
        bodyText: msg.bodyText,
        clientMessageId,
        tempId: msg.id,
      });
    },
    [activePeerId, sendMessageMutation],
  );

  const handleDiscardFailedMessage = useCallback(
    (msg: DirectMessageItem) => {
      if (!activePeerId) return;
      queryClient.setQueryData<DirectMessageItem[]>(
        queryKeys.messages.thread(activePeerId),
        (prev) => (prev ?? []).filter((m) => m.id !== msg.id),
      );
    },
    [activePeerId, queryClient],
  );

  // Calling handlers
  const handleStartCall = useCallback(
    async (type: 'voice' | 'video') => {
      if (!activePeer) return;
      setCallType(type);
      setCallState('initiating');
      setCallOpen(true);
      setCallDuration(0);

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: type === 'video',
        });
        setLocalStream(stream);

        const convId = threadMeta?.conversationId;
        if (convId) {
          const res = await apiRequest<{
            callId: string;
            conversationId: string;
            callType: string;
            state: string;
          }>(`/conversations/${convId}/calls`, {
            method: 'POST',
            token,
            lang,
            body: { callType: type },
          });
          setActiveCallId(res.data.callId);
        }

        setCallState('ringing_outgoing');

        const timer = setTimeout(() => {
          setCallState('active');
          if (callTimerRef.current) clearInterval(callTimerRef.current);
          callTimerRef.current = window.setInterval(() => {
            setCallDuration((prev) => prev + 1);
          }, 1000);
        }, 2500);
      } catch (err: any) {
        setCallState('ended');
        const msg =
          err instanceof YamnaApiError
            ? err.localized(lang)
            : ar
              ? 'تعذر بدء المكالمة. تأكد من إذن الميكروفون/الكاميرا.'
              : 'Failed to start call. Please check microphone/camera permissions.';
        onFeedback('error', msg);
        setTimeout(() => {
          setCallOpen(false);
          setCallState('idle');
        }, 1500);
      }
    },
    [activePeer, threadMeta, token, lang, ar, onFeedback],
  );

  const handleEndCall = useCallback(() => {
    if (callTimerRef.current) {
      clearInterval(callTimerRef.current);
      callTimerRef.current = null;
    }
    if (localStream) {
      localStream.getTracks().forEach((t) => t.stop());
      setLocalStream(null);
    }
    if (activeCallId) {
      emitRaw('call:end', { callId: activeCallId, reason: 'user_ended' });
    }
    setCallState('ended');
    setTimeout(() => {
      setCallOpen(false);
      setCallState('idle');
      setActiveCallId(null);
    }, 1200);
  }, [localStream, activeCallId, emitRaw]);

  const handleToggleMute = useCallback(() => {
    if (!localStream) return;
    const audioTracks = localStream.getAudioTracks();
    const next = !isMuted;
    audioTracks.forEach((t) => {
      t.enabled = !next;
    });
    setIsMuted(next);
  }, [localStream, isMuted]);

  const handleToggleVideo = useCallback(() => {
    if (!localStream) return;
    const videoTracks = localStream.getVideoTracks();
    const next = !isVideoOff;
    videoTracks.forEach((t) => {
      t.enabled = !next;
    });
    setIsVideoOff(next);
  }, [localStream, isVideoOff]);

  const resolveChatMimeType = useCallback(
    (file: { name: string; type?: string }, fallbackKind: 'image' | 'video' | 'document' | 'voice'): string => {
      const raw = (file.type || '').split(';')[0].trim().toLowerCase();
      if (raw === 'image/jpg') return 'image/jpeg';
      const allowedDirect = new Set([
        'image/jpeg',
        'image/png',
        'image/webp',
        'video/mp4',
        'video/webm',
        'audio/webm',
        'audio/ogg',
        'audio/mp4',
        'audio/mpeg',
        'application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'text/plain',
        'text/csv',
      ]);
      if (allowedDirect.has(raw)) return raw;

      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      const byExt: Record<string, string> = {
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        png: 'image/png',
        webp: 'image/webp',
        mp4: 'video/mp4',
        m4v: 'video/mp4',
        webm: fallbackKind === 'voice' ? 'audio/webm' : 'video/webm',
        ogg: 'audio/ogg',
        opus: 'audio/ogg',
        m4a: 'audio/mp4',
        mp3: 'audio/mpeg',
        pdf: 'application/pdf',
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        txt: 'text/plain',
        csv: 'text/csv',
      };
      if (ext && byExt[ext]) return byExt[ext];

      if (fallbackKind === 'video') return 'video/mp4';
      if (fallbackKind === 'voice') return 'audio/webm';
      if (fallbackKind === 'document') return 'application/pdf';
      return 'image/jpeg';
    },
    [],
  );

  // Media attachment upload handler (Phase 2F canonical resumable chunked upload)
  const handleSendMedia = useCallback(
    async (file: File, kind: 'image' | 'video' | 'document') => {
      if (!activePeerId) return;
      if (file.size <= 0) {
        onFeedback('error', ar ? 'الملف المختار فارغ ولا يمكن إرساله.' : 'Selected file is empty.');
        return;
      }
      let openSessionId: string | null = null;
      try {
        onFeedback('success', ar ? 'جاري رفع الملف وفحصه...' : 'Uploading and scanning file...');
        const mimeType = resolveChatMimeType(file, kind);

        const initRes = await apiRequest<{
          sessionId: string;
          chunkSizeBytes: number;
          mediaType: 'image' | 'video' | 'audio' | 'document';
        }>('/media/uploads/init', {
          method: 'POST',
          token,
          lang,
          body: {
            scope: 'chat',
            mimeType,
            originalFilename: file.name || `attachment_${Date.now()}`,
            fileSizeBytes: file.size,
          },
        });

        const { sessionId, chunkSizeBytes } = initRes.data;
        openSessionId = sessionId;
        const effectiveChunkSize = Math.max(65_536, chunkSizeBytes || 5 * 1024 * 1024);
        const totalBytes = file.size;

        for (let start = 0; start < totalBytes; start += effectiveChunkSize) {
          const endExclusive = Math.min(totalBytes, start + effectiveChunkSize);
          const chunkBuf = await file.slice(start, endExclusive).arrayBuffer();

          const chunkRes = await fetch(`${API_BASE_URL}/media/uploads/${encodeURIComponent(sessionId)}/chunk`, {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/octet-stream',
              'Content-Range': `bytes ${start}-${endExclusive - 1}/${totalBytes}`,
            },
            body: chunkBuf,
          });
          if (!chunkRes.ok) {
            const errJson = await chunkRes.json().catch(() => null);
            const errMsg =
              (ar ? errJson?.error?.messageAr : errJson?.error?.message) ||
              (ar ? 'فشل رفع جزء من الملف.' : 'Chunk upload failed.');
            throw new Error(errMsg);
          }
        }

        const completeRes = await apiRequest<{
          id: string;
          mediaType: 'image' | 'video' | 'audio' | 'document';
          url: string;
          scanStatus: string;
        }>(`/media/uploads/${encodeURIComponent(sessionId)}/complete`, {
          method: 'POST',
          token,
          lang,
        });
        openSessionId = null;

        if (completeRes.data.scanStatus !== 'clean') {
          throw new Error(
            ar
              ? 'تعذر اعتماد الملف بعد فحص الأمان ولا يمكن إرساله.'
              : 'File failed security scanning and cannot be sent.',
          );
        }

        const messageType = completeRes.data.mediaType === 'document' ? 'document' : 'media';
        const previewLabel =
          completeRes.data.mediaType === 'image'
            ? ar
              ? '📷 صورة'
              : '📷 Photo'
            : completeRes.data.mediaType === 'video'
              ? ar
                ? '🎬 فيديو'
                : '🎬 Video'
              : `📄 ${file.name || (ar ? 'ملف' : 'File')}`;
        const clientMessageId = generateClientMessageId();
        await apiRequest(`/messages/${activePeerId}`, {
          method: 'POST',
          token,
          lang,
          idempotencyKey: clientMessageId,
          body: {
            bodyText: previewLabel,
            clientMessageId,
            messageType,
            attachmentIds: [completeRes.data.id],
          },
        });

        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.thread(activePeerId) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
        onFeedback(
          'success',
          kind === 'image'
            ? ar
              ? 'تم إرسال الصورة بنجاح ✓'
              : 'Image sent ✓'
            : kind === 'video'
              ? ar
                ? 'تم إرسال الفيديو بنجاح ✓'
                : 'Video sent ✓'
              : ar
                ? 'تم إرسال الملف بنجاح ✓'
                : 'File sent ✓',
        );
      } catch (err: any) {
        if (openSessionId) {
          void apiRequest(`/media/uploads/${encodeURIComponent(openSessionId)}`, {
            method: 'DELETE',
            token,
            lang,
          }).catch(() => undefined);
        }
        handleErr(err);
      }
    },
    [activePeerId, token, lang, ar, onFeedback, queryClient, handleErr, resolveChatMimeType],
  );

  // Voice note upload handler (Phase 2F canonical chunked upload with waveform)
  const handleSendVoiceNote = useCallback(
    async (blob: Blob, durationSeconds: number) => {
      if (!activePeerId) return;
      if (blob.size <= 0) {
        onFeedback('error', ar ? 'التسجيل الصوتي فارغ.' : 'Voice recording is empty.');
        return;
      }
      let openSessionId: string | null = null;
      try {
        onFeedback('success', ar ? 'جاري رفع الملاحظة الصوتية...' : 'Uploading voice note...');
        const baseMime = resolveChatMimeType({ name: 'voice.webm', type: blob.type || 'audio/webm' }, 'voice');
        const ext = baseMime === 'audio/ogg' ? 'ogg' : baseMime === 'audio/mp4' ? 'm4a' : baseMime === 'audio/mpeg' ? 'mp3' : 'webm';
        const filename = `voice_${Date.now()}.${ext}`;
        const safeDuration = Math.max(1, Math.min(300, Math.round(durationSeconds || 1)));

        const initRes = await apiRequest<{
          sessionId: string;
          chunkSizeBytes: number;
        }>('/media/uploads/init', {
          method: 'POST',
          token,
          lang,
          body: {
            scope: 'chat',
            mimeType: baseMime,
            originalFilename: filename,
            fileSizeBytes: blob.size,
            durationSeconds: safeDuration,
          },
        });

        const { sessionId } = initRes.data;
        openSessionId = sessionId;
        const arrayBuffer = await blob.arrayBuffer();

        const chunkRes = await fetch(`${API_BASE_URL}/media/uploads/${encodeURIComponent(sessionId)}/chunk`, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/octet-stream',
            'Content-Range': `bytes 0-${blob.size - 1}/${blob.size}`,
          },
          body: arrayBuffer,
        });
        if (!chunkRes.ok) {
          throw new Error(ar ? 'تعذر رفع الملاحظة الصوتية.' : 'Voice upload failed.');
        }

        const completeRes = await apiRequest<{
          id: string;
          url: string;
          scanStatus: string;
        }>(`/media/uploads/${encodeURIComponent(sessionId)}/complete`, {
          method: 'POST',
          token,
          lang,
        });
        openSessionId = null;

        if (completeRes.data.scanStatus !== 'clean') {
          throw new Error(ar ? 'تعذر اعتماد الملاحظة الصوتية بعد الفحص.' : 'Voice note failed security check.');
        }

        const clientMessageId = generateClientMessageId();
        await apiRequest(`/messages/${activePeerId}`, {
          method: 'POST',
          token,
          lang,
          idempotencyKey: clientMessageId,
          body: {
            bodyText: ar ? '🎤 ملاحظة صوتية' : '🎤 Voice note',
            clientMessageId,
            messageType: 'voice',
            attachmentIds: [completeRes.data.id],
            waveformPeaks: [35, 55, 75, 40, 60, 85, 50, 65, 30, 45],
          },
        });

        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.thread(activePeerId) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
        onFeedback('success', ar ? 'تم إرسال الملاحظة الصوتية بنجاح ✓' : 'Voice note sent ✓');
      } catch (err: any) {
        if (openSessionId) {
          void apiRequest(`/media/uploads/${encodeURIComponent(openSessionId)}`, {
            method: 'DELETE',
            token,
            lang,
          }).catch(() => undefined);
        }
        handleErr(err);
      }
    },
    [activePeerId, token, lang, ar, onFeedback, queryClient, handleErr, resolveChatMimeType],
  );

  // Contact card handler (Phase 2G)
  const handleSendContact = useCallback(
    async (data: { fullName: string; phoneE164?: string; username?: string; bio?: string }) => {
      if (!activePeerId) return;
      const clientMessageId = generateClientMessageId();
      try {
        const contactBody: Record<string, string> = {
          displayName: data.fullName.trim(),
        };
        if (data.phoneE164?.trim() && /^\+[1-9]\d{6,14}$/.test(data.phoneE164.trim())) {
          contactBody.phoneE164 = data.phoneE164.trim();
        }
        if (data.username?.trim() && data.username.trim().length >= 2) {
          contactBody.username = data.username.trim();
        }
        await apiRequest(`/messages/${activePeerId}`, {
          method: 'POST',
          token,
          lang,
          idempotencyKey: clientMessageId,
          body: {
            clientMessageId,
            messageType: 'contact',
            confirmedByUser: true,
            contact: contactBody,
          },
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.thread(activePeerId) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
        onFeedback('success', ar ? 'تمت مشاركة جهة الاتصال ✓' : 'Contact shared ✓');
      } catch (err: any) {
        handleErr(err);
      }
    },
    [activePeerId, token, lang, ar, onFeedback, queryClient, handleErr],
  );

  // One-time Location handler (Phase 2G)
  const handleSendLocation = useCallback(
    async (data: { label?: string; lat: number; lng: number }) => {
      if (!activePeerId) return;
      const clientMessageId = generateClientMessageId();
      try {
        await apiRequest(`/messages/${activePeerId}`, {
          method: 'POST',
          token,
          lang,
          idempotencyKey: clientMessageId,
          body: {
            clientMessageId,
            messageType: 'location',
            location: {
              lat: data.lat,
              lng: data.lng,
              ...(data.label?.trim() ? { label: data.label.trim() } : {}),
              source: 'manual_pick',
            },
          },
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.thread(activePeerId) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
        onFeedback('success', ar ? 'تمت مشاركة الموقع ✓' : 'Location shared ✓');
      } catch (err: any) {
        handleErr(err);
      }
    },
    [activePeerId, token, lang, ar, onFeedback, queryClient, handleErr],
  );

  // Poll handler (Phase 2G)
  const handleCreatePoll = useCallback(
    async (data: { question: string; options: string[]; allowsMultiple: boolean; isAnonymous: boolean }) => {
      const convId = threadMeta?.conversationId;
      if (!convId) {
        onFeedback('error', ar ? 'يلزم إرسال رسالة أولاً لتفعيل المحادثة' : 'Send a message first to activate conversation');
        return;
      }
      try {
        await apiRequest(`/conversations/${convId}/polls`, {
          method: 'POST',
          token,
          lang,
          body: data,
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.thread(activePeerId!) });
        onFeedback('success', ar ? 'تم إنشاء الاستطلاع بنجاح' : 'Poll created');
      } catch (err: any) {
        handleErr(err);
      }
    },
    [threadMeta, token, lang, ar, onFeedback, queryClient, activePeerId, handleErr],
  );

  const handleVotePoll = useCallback(
    async (pollId: string, optionIds: string[] | string) => {
      const convId = threadMeta?.conversationId;
      if (!convId) return;
      const ids = Array.isArray(optionIds) ? optionIds : [optionIds];
      try {
        await apiRequest(`/conversations/${convId}/polls/${pollId}/vote`, {
          method: 'PUT',
          token,
          lang,
          body: { optionIds: ids },
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.thread(activePeerId!) });
      } catch (err: any) {
        handleErr(err);
      }
    },
    [threadMeta, token, lang, queryClient, activePeerId, handleErr],
  );

  // Chat Event handler (Phase 2G)
  const handleCreateEvent = useCallback(
    async (data: { title: string; description?: string; startsAt: string; timezone: string; locationLabel?: string }) => {
      const convId = threadMeta?.conversationId;
      if (!convId) {
        onFeedback('error', ar ? 'يلزم إرسال رسالة أولاً لتفعيل المحادثة' : 'Send a message first to activate conversation');
        return;
      }
      try {
        await apiRequest(`/conversations/${convId}/events`, {
          method: 'POST',
          token,
          lang,
          body: data,
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.thread(activePeerId!) });
        onFeedback('success', ar ? 'تمت جدولة الفعالية بنجاح' : 'Event scheduled');
      } catch (err: any) {
        handleErr(err);
      }
    },
    [threadMeta, token, lang, ar, onFeedback, queryClient, activePeerId, handleErr],
  );

  const handleRsvpEvent = useCallback(
    async (eventId: string, status: 'going' | 'maybe' | 'declined') => {
      const convId = threadMeta?.conversationId;
      if (!convId) return;
      try {
        await apiRequest(`/conversations/${convId}/events/${eventId}/rsvp`, {
          method: 'PUT',
          token,
          lang,
          body: { status },
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.thread(activePeerId!) });
      } catch (err: any) {
        handleErr(err);
      }
    },
    [threadMeta, token, lang, queryClient, activePeerId, handleErr],
  );

  // 6. Load Older Messages (`beforeId` pagination)
  const handleLoadOlder = useCallback(async () => {
    if (!activePeerId || isLoadingOlderMsgs || !threadMeta?.beforeCursor) return;
    setIsLoadingOlderMsgs(true);
    try {
      const res = await apiRequest<DirectMessageItem[]>(
        `/messages/${activePeerId}?beforeId=${encodeURIComponent(threadMeta.beforeCursor)}`,
        { token, lang },
      );
      queryClient.setQueryData<DirectMessageItem[]>(
        queryKeys.messages.thread(activePeerId),
        (prev) => mergeMessagesChronologically(prev ?? [], res.data),
      );
      queryClient.setQueryData<ThreadMeta>(queryKeys.messages.threadMeta(activePeerId), (prev) => ({
        ...(prev ?? DEFAULT_THREAD_META),
        hasMoreOlder: Boolean(res.meta.hasMoreOlder),
        beforeCursor: res.meta.beforeCursor ?? null,
      }));
    } catch (err) {
      handleErr(err);
    } finally {
      setIsLoadingOlderMsgs(false);
    }
  }, [activePeerId, isLoadingOlderMsgs, threadMeta, token, lang, queryClient, handleErr]);

  // 7. Load More Conversations (`cursor` pagination)
  const handleLoadMoreConversations = useCallback(async () => {
    if (isLoadingMoreConvs || !effectiveConvCursor) return;
    setIsLoadingMoreConvs(true);
    try {
      const params = new URLSearchParams();
      params.set('folder', filterTab === 'requests' ? 'requests' : 'inbox');
      if (filterTab === 'unread') params.set('unreadOnly', 'true');
      if (debouncedSearch) params.set('q', debouncedSearch);
      params.set('cursor', effectiveConvCursor);
      const res = await apiRequest<ConversationItem[]>(`/conversations?${params.toString()}`, {
        token,
        lang,
      });
      setExtraConvs((prev) => [...prev, ...res.data]);
      setExtraConvCursor(res.meta.cursor ?? null);
      setExtraConvHasMore(Boolean(res.meta.hasMore));
    } catch (err) {
      handleErr(err);
    } finally {
      setIsLoadingMoreConvs(false);
    }
  }, [isLoadingMoreConvs, effectiveConvCursor, filterTab, debouncedSearch, token, lang, handleErr]);

  // 8. Accept / Reject Message Request Mutations
  const acceptRequestMutation = useMutation({
    mutationFn: (peerId: string) =>
      apiRequest(`/messages/requests/${peerId}/accept`, {
        method: 'POST',
        token,
        lang,
        body: { markAsRead: true },
      }),
    onSuccess: (_, peerId) => {
      onFeedback('success', ar ? 'تم قبول طلب المراسلة بنجاح.' : 'Message request accepted.');
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
      void queryClient.invalidateQueries({ queryKey: ['messages', 'list'] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.thread(peerId) });
      setFilterTab('all');
    },
    onError: handleErr,
  });

  const rejectRequestMutation = useMutation({
    mutationFn: (peerId: string) =>
      apiRequest(`/messages/requests/${peerId}/reject`, {
        method: 'POST',
        token,
        lang,
      }),
    onSuccess: (_, peerId) => {
      onFeedback('success', ar ? 'تم رفض طلب المراسلة.' : 'Message request declined.');
      queryClient.removeQueries({ queryKey: queryKeys.messages.thread(peerId) });
      queryClient.removeQueries({ queryKey: queryKeys.messages.threadMeta(peerId) });
      setActivePeer(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
      void queryClient.invalidateQueries({ queryKey: ['messages', 'list'] });
    },
    onError: handleErr,
  });

  // 9. Block Peer Mutation (reuses existing /blocks/:peerId endpoint cleanly)
  const blockPeerMutation = useMutation({
    mutationFn: (peerId: string) =>
      apiRequest(`/blocks/${peerId}`, {
        method: 'POST',
        token,
        lang,
      }),
    onSuccess: (_, peerId) => {
      setBlockConfirmOpen(false);
      onFeedback('success', ar ? 'تم حظر المستخدم وإخفاء المحادثة.' : 'User blocked and conversation hidden.');
      queryClient.removeQueries({ queryKey: queryKeys.messages.thread(peerId) });
      queryClient.removeQueries({ queryKey: queryKeys.messages.threadMeta(peerId) });
      setActivePeer(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
      void queryClient.invalidateQueries({ queryKey: ['messages', 'list'] });
    },
    onError: handleErr,
  });

  const handleSelectPeer = useCallback(
    (peer: PeerMini) => {
      setActivePeer(peer);
      if (peer.id === activePeerId) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.thread(peer.id) });
      }
    },
    [activePeerId, queryClient],
  );

  const [hasConnectedOnce, setHasConnectedOnce] = useState(false);

  useEffect(() => {
    if (realtimeStatus === 'connected') {
      setHasConnectedOnce(true);
    }
  }, [realtimeStatus]);

  const messages = useMemo(
    () => mergeMessagesChronologically([], threadQuery.data ?? []),
    [threadQuery.data],
  );
  const isOfflineOrReconnecting =
    !isBrowserOnline ||
    (hasConnectedOnce && (realtimeStatus === 'connecting' || realtimeStatus === 'disconnected'));

  return (
    <div
      className={`ym-msg-workspace ${activePeer ? 'mobile-chat-open' : ''}`}
      data-messaging-workspace="true"
    >
      {/* Subtle Offline / Reconnecting Banner */}
      {isOfflineOrReconnecting && (
        <div className="ym-msg-conn-banner" role="status">
          <AlertTriangleIcon size={15} />
          <span>
            {!isBrowserOnline
              ? ar
                ? 'أنت غير متصل بالإنترنت حاليًا — ستعود حالة متصل والرسائل تلقائيًا عند عودة الشبكة.'
                : 'You are currently offline — online status and messages will resume once reconnected.'
              : realtimeStatus === 'connecting'
                ? ar
                  ? 'جاري إعادة الاتصال ومزامنة الرسائل...'
                  : 'Reconnecting and syncing messages...'
                : ar
                  ? 'الاتصال الفوري متوقف مؤقتًا — الرسائل محفوظة وستُحدَّث تلقائيًا.'
                  : 'Live connection paused — messages remain saved and will sync automatically.'}
          </span>
        </div>
      )}

      {/* Main Split-View (Desktop) / True Master-Detail (Mobile) */}
      <div className="ym-msg-shell">
        <ConversationList
          lang={lang}
          token={token}
          conversations={conversations}
          activePeerId={activePeerId}
          filterTab={filterTab}
          searchQuery={rawSearch}
          totalUnread={totalUnread}
          pendingRequestsCount={pendingRequestsCount}
          hasMore={effectiveConvHasMore}
          isLoading={activeListQuery.isLoading}
          isLoadingMore={isLoadingMoreConvs}
          isError={activeListQuery.isError}
          typingPeers={typingPeers}
          isUserOnline={isUserOnline}
          isSelfOnline={isSelfOnline}
          isBrowserOnline={isBrowserOnline}
          showOnlinePresence={showOnlinePresence}
          onlineFriendsCount={onlineUsers.size}
          togglingPresence={togglePresenceMutation.isPending}
          onToggleOnlinePresence={() => togglePresenceMutation.mutate(!showOnlinePresence)}
          onFilterTabChange={setFilterTab}
          onSearchQueryChange={setRawSearch}
          onSelectConversation={(conv) => handleSelectPeer(conv.peer)}
          onOpenNewChat={() => setNewChatOpen(true)}
          onLoadMore={() => void handleLoadMoreConversations()}
          onRetry={() => void activeListQuery.refetch()}
        />

        <div className="ym-msg-stage" style={activePeer ? mobileViewportStyle : undefined}>
          {activePeer ? (
            <ConversationThread
              lang={lang}
              token={token}
              currentUserId={currentUserId}
              peer={activePeer}
              messages={messages}
              threadMeta={threadMeta}
              isLoading={threadQuery.isLoading}
              isError={threadQuery.isError}
              isLoadingOlder={isLoadingOlderMsgs}
              isPeerOnline={isUserOnline(activePeer.id)}
              isPeerTyping={Boolean(typingPeers[activePeer.id])}
              isSending={false}
              isRespondingRequest={
                acceptRequestMutation.isPending || rejectRequestMutation.isPending
              }
              onBackMobile={() => setActivePeer(null)}
              onSend={handleSend}
              onRetryMessage={handleRetryFailedMessage}
              onDiscardFailedMessage={handleDiscardFailedMessage}
              onLoadOlder={handleLoadOlder}
              onTypingChange={(typing) => emitTyping(activePeer.id, typing)}
              onAcceptRequest={() => acceptRequestMutation.mutate(activePeer.id)}
              onRejectRequest={() => rejectRequestMutation.mutate(activePeer.id)}
              onRequestBlock={() => setBlockConfirmOpen(true)}
              onInspectProfile={onInspectProfile}
              onMarkVisibleRead={handleMarkVisibleRead}
              onRetryLoadThread={() => void threadQuery.refetch()}
              onStartVoiceCall={() => void handleStartCall('voice')}
              onStartVideoCall={() => void handleStartCall('video')}
              onSendMedia={handleSendMedia}
              onSendVoiceNote={handleSendVoiceNote}
              onSendContact={handleSendContact}
              onSendLocation={handleSendLocation}
              onCreatePoll={handleCreatePoll}
              onVotePoll={handleVotePoll}
              onCreateEvent={handleCreateEvent}
              onRsvpEvent={handleRsvpEvent}
            />
          ) : (
            <EmptyThreadPlaceholder lang={lang} onOpenNewChat={() => setNewChatOpen(true)} />
          )}
        </div>
      </div>

      {/* 1:1 Voice & Video Calling Overlay */}
      {activePeer && (
        <CallOverlay
          lang={lang}
          token={token}
          isOpen={callOpen}
          callType={callType}
          callState={callState}
          peer={activePeer}
          durationSeconds={callDuration}
          localStream={localStream}
          remoteStream={remoteStream}
          isMuted={isMuted}
          isVideoOff={isVideoOff}
          onToggleMute={handleToggleMute}
          onToggleVideo={handleToggleVideo}
          onAccept={() => setCallState('active')}
          onReject={handleEndCall}
          onEnd={handleEndCall}
        />
      )}

      {/* Dedicated New Conversation Modal (Keeps Friend Directory 100% Out of Chat & Inbox!) */}
      <NewConversationModal
        open={newChatOpen}
        lang={lang}
        token={token}
        currentUserId={currentUserId}
        isUserOnline={isUserOnline}
        onClose={() => setNewChatOpen(false)}
        onSelectPeer={(peer) => handleSelectPeer(peer)}
      />

      {/* Block Confirmation Dialog */}
      {blockConfirmOpen && activePeer && (
        <div
          className="ym-msg-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setBlockConfirmOpen(false);
          }}
        >
          <div className="ym-msg-confirm-card">
            <h3>{ar ? `حظر ${activePeer.fullName}؟` : `Block ${activePeer.fullName}?`}</h3>
            <p>
              {ar
                ? 'لن يتمكن هذا المستخدم من مراسلتك أو رؤية ملفك الشخصي، وستختفي المحادثة فورًا للطرفين.'
                : 'This user will no longer be able to message you or view your profile, and this chat will be hidden.'}
            </p>
            <div className="ym-msg-confirm-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setBlockConfirmOpen(false)}
                disabled={blockPeerMutation.isPending}
              >
                {ar ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => blockPeerMutation.mutate(activePeer.id)}
                disabled={blockPeerMutation.isPending}
              >
                {blockPeerMutation.isPending
                  ? ar
                    ? 'جاري الحظر...'
                    : 'Blocking...'
                  : ar
                    ? 'تأكيد الحظر'
                    : 'Confirm Block'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
