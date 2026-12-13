'use client';

import { InfiniteData, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiEnvelopeSuccess, apiRequest, apiUploadMedia, YamnaApiError } from '../lib/api';
import { Lang } from '../lib/i18n';
import { applyOptimisticPostReactionToFeedPages, isAbortLikeError } from '../lib/query-client';
import { queryKeys } from '../lib/query-keys';
import { isPlainLeftClick, profileHref, tabToHref } from '../lib/routes';
import {
  CalendarIcon,
  GiftIcon,
  GlobeIcon,
  ImageIcon,
  MapPinIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RadioLiveIcon,
  RefreshIcon,
  SearchIcon,
  SmileIcon,
  TrendUpIcon,
  UsersIcon,
  VideoIcon,
  XIcon,
} from './Icons';
import { HomeReelsShelf } from './HomeReelsShelf';
import { formatRelativeTime } from '../lib/format';
import { useMediaBlobUrl } from '../lib/media-cache';
import { EventDto, formatEventDayMonth, PeerMini } from './SocialHubPanels';
import { StoriesWorkspaceStrip } from '../features/stories/components/StoriesWorkspaceStrip';
import { Avatar } from './ui/Avatar';
import { EmptyState } from './ui/EmptyState';
import { MediaAssetItem } from './ui/MediaGrid';
import { CommentItemDto, PostAudience, PostCard, PostCardData, RevisionItemDto } from './ui/PostCard';
import { ReactionType } from './ui/ReactionBar';
import { ListRowSkeleton, PostCardSkeleton } from './ui/Skeleton';
import { useRealtime } from './RealtimeProvider';
import { useLiveRoomSubscriptions } from '../hooks/useLiveRoomSubscriptions';

export type AppNavTab =
  | 'feed'
  | 'reels'
  | 'media'
  | 'social'
  | 'groups'
  | 'pages'
  | 'events'
  | 'occasions'
  | 'messages'
  | 'notifications'
  | 'saved'
  | 'explore'
  | 'security'
  | 'admin';

interface SuggestedMember {
  id: string;
  username: string;
  fullName: string;
  avatarMediaId?: string | null;
  accountVisibility: 'public' | 'private';
  mutualFriendsCount?: number;
}

interface MiniTrendingItem {
  id: string;
  bodyText: string | null;
  author: { fullName: string; username: string; avatarMediaId?: string | null };
  uniqueAccountsScore: number;
  reactionsCount: number;
}

const FEELING_OPTIONS = [
  { ar: 'سعيد 😊', en: 'Happy 😊' },
  { ar: 'متحمس 🔥', en: 'Excited 🔥' },
  { ar: 'فخور 🇾🇪', en: 'Proud' },
  { ar: 'ممتن 🤲', en: 'Grateful 🤲' },
  { ar: 'أعمل على مشروع 💻', en: 'Working 💻' },
  { ar: 'قهوة يمنية ☕', en: 'Yemeni Coffee ☕' },
];

const YEMEN_CITIES = ['صنعاء', 'عدن', 'تعز', 'حضرموت', 'إب', 'مأرب', 'الحديدة', 'ذمار', 'سقطرى', 'المغتربون'];

interface IncomingFriendRequestDto {
  requestId: string;
  direction: 'incoming' | 'outgoing';
  createdAt: string;
  user: SuggestedMember;
}

function ComposerMediaPreviewThumb({ item, token, onRemove }: { item: MediaAssetItem; token: string; onRemove: () => void }) {
  const url = useMediaBlobUrl(item.mediaType === 'image' ? item.id : null, token);
  return (
    <div className="fb-composer-media-item">
      {url ? (
        <img src={url} alt="" className="fb-composer-media-img" />
      ) : (
        <div className="fb-composer-media-fallback">
          <span>{item.mediaType === 'video' ? '🎬' : '🖼️'}</span>
          <small>#{item.id}</small>
        </div>
      )}
      <button type="button" className="fb-composer-media-remove" onClick={onRemove} aria-label="Remove">
        <XIcon size={13} />
      </button>
    </div>
  );
}

export interface FeedPanelProps {
  lang: Lang;
  token: string;
  feedMode?: 'all' | 'media';
  storyCreatorSignal?: number;
  postCreatorSignal?: number;
  currentUser: {
    id: string;
    fullName: string;
    username: string;
    avatarMediaId?: string | null;
    accountVisibility: string;
    emailVerifiedAt: string | null;
    phoneVerifiedAt: string | null;
    roles: string[];
  };
  onNavigateTab: (tab: AppNavTab) => void;
  onSearchTopic: (query: string) => void;
  onOpenChatWith: (peer: PeerMini) => void;
  onInspectProfile: (username: string) => void;
  onOpenReel?: (reelId?: string | null) => void;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

export function FeedContentPanel({
  lang,
  token,
  feedMode = 'all',
  storyCreatorSignal = 0,
  postCreatorSignal = 0,
  currentUser,
  onNavigateTab,
  onSearchTopic,
  onOpenChatWith,
  onInspectProfile,
  onOpenReel,
  onFeedback,
}: FeedPanelProps) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  // Facebook Comet Centered Post Composer Modal state
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [bodyText, setBodyText] = useState('');
  const [audience, setAudience] = useState<PostAudience>('public');
  const [uploadedMedia, setUploadedMedia] = useState<MediaAssetItem[]>([]);
  const [feelingTag, setFeelingTag] = useState<string>('');
  const [locationTag, setLocationTag] = useState<string>('');
  const [isLive, setIsLive] = useState(false);
  const [activePicker, setActivePicker] = useState<null | 'feeling' | 'location'>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // End-Rail & Feed local interaction state
  const [dismissedSuggestions, setDismissedSuggestions] = useState<Record<string, boolean>>({});
  const [sentRequests, setSentRequests] = useState<Record<string, boolean>>({});
  const [handledFriendReqIds, setHandledFriendReqIds] = useState<Record<string, 'accepted' | 'rejected'>>({});
  const [hiddenPostIds, setHiddenPostIds] = useState<Record<string, boolean>>({});
  const [contactsSearchOpen, setContactsSearchOpen] = useState(false);
  const [contactsFilter, setContactsFilter] = useState('');

  useEffect(() => {
    if (postCreatorSignal > 0) {
      setComposerExpanded(true);
    }
  }, [postCreatorSignal]);

  useEffect(() => {
    if (!composerExpanded) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setComposerExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [composerExpanded]);

  // Per-post interactive drawers
  const [revisionsByPost, setRevisionsByPost] = useState<Record<string, RevisionItemDto[]>>({});
  const [openCommentsPostIds, setOpenCommentsPostIds] = useState<Record<string, boolean>>({});

  const handleErr = useCallback(
    (err: unknown) => {
      if (isAbortLikeError(err)) return;
      if (err instanceof YamnaApiError) {
        onFeedback('error', `[${err.code}] ${err.localized(lang)}`);
      } else if (err instanceof Error) {
        onFeedback('error', err.message);
      }
    },
    [lang, onFeedback],
  );

  const { newPostsAvailable, clearNewPostsAvailable, joinRoom, leaveRoom, isUserOnline, isSelfOnline, onlineUsers } = useRealtime();
  const joinedPostRoomsRef = useRef<Set<string>>(new Set());

  // Clean up any joined post rooms when leaving FeedContentPanel
  useEffect(() => {
    const joinedSet = joinedPostRoomsRef.current;
    return () => {
      for (const room of Array.from(joinedSet)) {
        void leaveRoom(room);
      }
      joinedSet.clear();
    };
  }, [leaveRoom]);

  // --- TanStack Query: Silent Interest-Based Personalized Home Feed ---

  const feedKey = queryKeys.feed.home(20, 'interest', null);

  const feedQuery = useInfiniteQuery<
    ApiEnvelopeSuccess<PostCardData[]>,
    Error,
    InfiniteData<ApiEnvelopeSuccess<PostCardData[]>>,
    typeof feedKey,
    string | null
  >({
    queryKey: feedKey,
    enabled: Boolean(token),
    initialPageParam: null,
    getNextPageParam: (lastPage) =>
      lastPage.meta.hasMore ? (lastPage.meta.cursor ?? undefined) : undefined,
    queryFn: ({ pageParam, signal }) => {
      const qs = new URLSearchParams({ limit: '20', mode: 'interest' });
      if (pageParam) qs.set('cursor', pageParam);
      return apiRequest<PostCardData[]>(`/feed?${qs.toString()}`, { token, lang, signal });
    },
  });

  const privacyQuery = useQuery<{ defaultPostAudience: PostAudience; showOnlinePresence?: boolean }>({
    queryKey: queryKeys.profiles.privacy(),
    enabled: Boolean(token),
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<{ defaultPostAudience: PostAudience; showOnlinePresence?: boolean }>('/privacy', {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const membersQuery = useQuery<SuggestedMember[]>({
    queryKey: queryKeys.profiles.directory(15),
    enabled: Boolean(token),
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<SuggestedMember[]>('/profiles?limit=15', { token, lang, signal });
      return res.data;
    },
  });

  const friendsQuery = useQuery<SuggestedMember[]>({
    queryKey: queryKeys.profiles.friends(currentUser.username),
    enabled: Boolean(token && currentUser.username),
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<SuggestedMember[]>(
        `/profiles/${encodeURIComponent(currentUser.username)}/friends`,
        { token, lang, signal },
      );
      return res.data;
    },
  });

  const miniTrendingQuery = useQuery<MiniTrendingItem[]>({
    queryKey: queryKeys.trending.list(4),
    enabled: Boolean(token),
    queryFn: async ({ signal }) => {
      const res = await apiRequest<MiniTrendingItem[]>('/trending?limit=4', { token, lang, signal });
      return res.data;
    },
  });

  // Live Incoming Friend Requests for Facebook Comet End Rail
  const incomingRequestsQuery = useQuery<IncomingFriendRequestDto[]>({
    queryKey: queryKeys.friends.incoming(),
    enabled: Boolean(token),
    staleTime: 30_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<IncomingFriendRequestDto[]>('/friends/requests?direction=incoming', {
        token,
        lang,
        signal,
      });
      return Array.isArray(res.data) ? res.data : [];
    },
  });

  // Shares queryKeys.events.list('all') directly with EventsPanel!
  const upcomingEventsQuery = useQuery<EventDto[]>({
    queryKey: queryKeys.events.list('all'),
    enabled: Boolean(token),
    queryFn: async ({ signal }) => {
      const res = await apiRequest<EventDto[]>('/events', { token, lang, signal });
      return res.data;
    },
  });

  useEffect(() => {
    if (feedQuery.error) handleErr(feedQuery.error);
  }, [feedQuery.error, handleErr]);

  useEffect(() => {
    if (privacyQuery.data?.defaultPostAudience) {
      setAudience(privacyQuery.data.defaultPostAudience);
    }
  }, [privacyQuery.data?.defaultPostAudience]);

  const posts = useMemo(() => {
    const pages = feedQuery.data?.pages ?? [];
    const seen = new Set<string>();
    const out: PostCardData[] = [];
    for (const page of pages) {
      for (const p of page.data) {
        if (!seen.has(p.id)) {
          seen.add(p.id);
          out.push(p);
        }
      }
    }
    return out;
  }, [feedQuery.data]);

  // Automatically subscribe to live `post:{id}` rooms for visible feed posts so reactions,
  // comments, replies, edits, and shares appear in real time without refreshing the page!
  const liveFeedPostRooms = useMemo(() => posts.map((p) => `post:${p.id}`), [posts]);
  useLiveRoomSubscriptions(liveFeedPostRooms, 35);

  const initialLoading = feedQuery.isPending;
  const hasMore = Boolean(feedQuery.hasNextPage);
  const members = membersQuery.data ?? [];
  const friendIds = useMemo(() => {
    const map: Record<string, boolean> = {};
    for (const f of friendsQuery.data ?? []) map[f.id] = true;
    return map;
  }, [friendsQuery.data]);
  const miniTrending = miniTrendingQuery.data ?? [];
  const upcomingEvents = useMemo(
    () => (upcomingEventsQuery.data ?? []).slice(0, 2),
    [upcomingEventsQuery.data],
  );
  const railLoading = membersQuery.isPending && miniTrendingQuery.isPending;

  const updateFeedCache = useCallback(
    (updater: (prev: InfiniteData<ApiEnvelopeSuccess<PostCardData[]>>) => InfiniteData<ApiEnvelopeSuccess<PostCardData[]>>) => {
      queryClient.setQueryData<InfiniteData<ApiEnvelopeSuccess<PostCardData[]>>>(feedKey, (prev) =>
        prev ? updater(prev) : prev,
      );
    },
    [queryClient, feedKey],
  );

  const mapPostsInCache = useCallback(
    (mapper: (post: PostCardData) => PostCardData) => {
      updateFeedCache((prev) => ({
        ...prev,
        pages: prev.pages.map((page) => ({
          ...page,
          data: page.data.map(mapper),
        })),
      }));
    },
    [updateFeedCache],
  );

  const prependPostToCache = useCallback(
    (newPost: PostCardData) => {
      updateFeedCache((prev) => {
        if (prev.pages.length === 0) return prev;
        return {
          ...prev,
          pages: [
            {
              ...prev.pages[0],
              data: [newPost, ...prev.pages[0].data.filter((p) => p.id !== newPost.id)],
            },
            ...prev.pages.slice(1),
          ],
        };
      });
    },
    [updateFeedCache],
  );

  const onFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    setComposerExpanded(true);
    setBusy(true);
    try {
      for (const file of files) {
        const res = await apiUploadMedia<MediaAssetItem>(file, token, lang);
        setUploadedMedia((prev) => [...prev, res.data]);
      }
      onFeedback(
        'success',
        ar ? 'تم رفع الوسائط بأمان وتجريد بيانات EXIF تلقائيًا.' : 'Media uploaded safely with EXIF stripped.',
      );
    } catch (err) {
      handleErr(err);
    } finally {
      e.target.value = '';
      setBusy(false);
    }
  };

  const onCreatePost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bodyText.trim() && uploadedMedia.length === 0) return;
    setBusy(true);
    try {
      const res = await apiRequest<PostCardData>('/posts', {
        method: 'POST',
        token,
        lang,
        body: {
          ...(bodyText.trim() ? { bodyText: bodyText.trim() } : {}),
          audience,
          mediaAssetIds: uploadedMedia.map((m) => m.id),
          ...(feelingTag ? { feelingTag } : {}),
          ...(locationTag ? { locationTag } : {}),
          ...(isLive ? { isLiveAnnouncement: true } : {}),
        },
      });
      prependPostToCache(res.data);
      setBodyText('');
      setUploadedMedia([]);
      setFeelingTag('');
      setLocationTag('');
      setIsLive(false);
      setActivePicker(null);
      setComposerExpanded(false);
      onFeedback('success', ar ? 'تم نشر منشورك في الموجز بنجاح.' : 'Post published to your feed.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  // Cached per-post comments: open comment drawers + inline preview for top 8 posts with comments (deduplicated via TanStack Query)
  const commentFetchPostIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [id, isOpen] of Object.entries(openCommentsPostIds)) {
      if (isOpen) ids.add(id);
    }
    let previewCount = 0;
    for (const p of posts) {
      if (p.commentsCount > 0 && previewCount < 8) {
        ids.add(p.id);
        previewCount += 1;
      }
    }
    return Array.from(ids);
  }, [openCommentsPostIds, posts]);

  const commentQueries = useQueries({
    queries: commentFetchPostIds.map((postId) => ({
      queryKey: queryKeys.feed.comments(postId),
      enabled: Boolean(token),
      staleTime: 30_000,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const res = await apiRequest<CommentItemDto[]>(`/posts/${postId}/comments`, {
          token,
          lang,
          signal,
        });
        return res.data;
      },
    })),
  });

  const commentsByPost = useMemo(() => {
    const map: Record<string, CommentItemDto[]> = {};
    commentFetchPostIds.forEach((postId, idx) => {
      const data = commentQueries[idx]?.data;
      if (data) map[postId] = data;
    });
    return map;
  }, [commentFetchPostIds, commentQueries]);

  // Optimistic post reaction mutation (eliminates double GET /posts/:id round-trip & panel-wide busy lock)
  const reactPostMutation = useMutation({
    mutationFn: ({ postId, reactionType }: { postId: string; reactionType: ReactionType }) =>
      apiRequest<{
        action: 'added' | 'switched' | 'removed';
        reactionType: ReactionType | null;
        reactionsCount: number;
        reactionBreakdown?: Record<ReactionType, number>;
      }>('/reactions', {
        method: 'PUT',
        token,
        lang,
        body: { targetType: 'post', targetId: postId, reactionType },
      }),
    onMutate: async ({ postId, reactionType }) => {
      await queryClient.cancelQueries({ queryKey: feedKey });
      const prev = queryClient.getQueryData<InfiniteData<ApiEnvelopeSuccess<PostCardData[]>>>(feedKey);
      queryClient.setQueryData<InfiniteData<ApiEnvelopeSuccess<PostCardData[]>>>(
        feedKey,
        applyOptimisticPostReactionToFeedPages(prev, postId, reactionType),
      );
      return { prev };
    },
    onSuccess: (res, { postId }) => {
      mapPostsInCache((p) =>
        p.id === postId
          ? {
              ...p,
              reactionsCount: res.data.reactionsCount,
              viewerReaction: res.data.reactionType,
              ...(res.data.reactionBreakdown ? { reactionBreakdown: res.data.reactionBreakdown } : {}),
            }
          : p,
      );
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(feedKey, ctx.prev);
      }
      handleErr(err);
    },
  });

  const addCommentMutation = useMutation({
    mutationFn: ({
      postId,
      commentText,
      parentCommentId,
    }: {
      postId: string;
      commentText: string;
      parentCommentId?: string;
    }) =>
      apiRequest<CommentItemDto>(`/posts/${postId}/comments`, {
        method: 'POST',
        token,
        lang,
        body: { commentText, ...(parentCommentId ? { parentCommentId } : {}) },
      }),
    onSuccess: (res, { postId }) => {
      const created = res.data;
      const commentsKey = queryKeys.feed.comments(postId);
      const existing = queryClient.getQueryData<CommentItemDto[]>(commentsKey);
      const alreadyInsertedBySocket = Boolean(
        Array.isArray(existing) &&
          existing.some(
            (c) => c.id === created.id || (Array.isArray(c.replies) && c.replies.some((r) => r.id === created.id)),
          ),
      );

      if (!alreadyInsertedBySocket) {
        mapPostsInCache((p) => (p.id === postId ? { ...p, commentsCount: p.commentsCount + 1 } : p));
        queryClient.setQueryData<CommentItemDto[]>(commentsKey, (prev) => {
          const list = Array.isArray(prev) ? prev : [];
          if (!created.parentCommentId) return [...list, created];
          return list.map((c) =>
            c.id === created.parentCommentId ? { ...c, replies: [...(c.replies ?? []), created] } : c,
          );
        });
      }
      void queryClient.invalidateQueries({ queryKey: commentsKey });
    },
    onError: (err) => handleErr(err),
  });

  const deleteCommentMutation = useMutation({
    mutationFn: async ({ postId, commentId }: { postId: string; commentId: string }) => {
      await apiRequest(`/comments/${commentId}`, { method: 'DELETE', token, lang });
      const pRes = await apiRequest<PostCardData>(`/posts/${postId}`, { token, lang });
      return pRes.data;
    },
    onSuccess: (updatedPost, { postId }) => {
      mapPostsInCache((p) => (p.id === postId ? updatedPost : p));
      void queryClient.invalidateQueries({ queryKey: queryKeys.feed.comments(postId) });
    },
    onError: (err) => handleErr(err),
  });

  const editCommentMutation = useMutation({
    mutationFn: ({ commentId, commentText }: { postId: string; commentId: string; commentText: string }) =>
      apiRequest<CommentItemDto>(`/comments/${commentId}`, {
        method: 'PATCH',
        token,
        lang,
        body: { commentText },
      }),
    onSuccess: (_res, { postId }) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.feed.comments(postId) });
    },
    onError: (err) => handleErr(err),
  });

  const reactCommentMutation = useMutation({
    mutationFn: ({
      commentId,
      reactionType = 'like',
    }: {
      postId: string;
      commentId: string;
      reactionType?: ReactionType;
    }) =>
      apiRequest<{
        action: 'added' | 'switched' | 'removed';
        reactionType: ReactionType | null;
        reactionsCount: number;
        reactionBreakdown?: Record<ReactionType, number>;
      }>('/reactions', {
        method: 'PUT',
        token,
        lang,
        body: { targetType: 'comment', targetId: commentId, reactionType },
      }),
    onMutate: async ({ postId, commentId, reactionType = 'like' }) => {
      const commentsKey = queryKeys.feed.comments(postId);
      await queryClient.cancelQueries({ queryKey: commentsKey });
      const prev = queryClient.getQueryData<CommentItemDto[]>(commentsKey);
      const applyOptimisticComment = (c: CommentItemDto): CommentItemDto => {
        if (c.id !== commentId) return c;
        const prevReaction = c.viewerReaction;
        const bd: Record<ReactionType, number> = {
          like: 0,
          love: 0,
          haha: 0,
          wow: 0,
          sad: 0,
          angry: 0,
          ...(c.reactionBreakdown ?? {}),
        };
        if (prevReaction === reactionType) {
          bd[reactionType] = Math.max(0, (bd[reactionType] ?? 0) - 1);
          return {
            ...c,
            viewerReaction: null,
            reactionsCount: Math.max(0, c.reactionsCount - 1),
            reactionBreakdown: bd,
          };
        }
        if (prevReaction === null) {
          bd[reactionType] = (bd[reactionType] ?? 0) + 1;
          return {
            ...c,
            viewerReaction: reactionType,
            reactionsCount: c.reactionsCount + 1,
            reactionBreakdown: bd,
          };
        }
        bd[prevReaction] = Math.max(0, (bd[prevReaction] ?? 0) - 1);
        bd[reactionType] = (bd[reactionType] ?? 0) + 1;
        return { ...c, viewerReaction: reactionType, reactionBreakdown: bd };
      };
      if (Array.isArray(prev)) {
        queryClient.setQueryData<CommentItemDto[]>(
          commentsKey,
          prev.map((c) => ({
            ...applyOptimisticComment(c),
            replies: Array.isArray(c.replies) ? c.replies.map(applyOptimisticComment) : c.replies,
          })),
        );
      }
      return { prev, postId };
    },
    onSuccess: (res, { postId, commentId }) => {
      const commentsKey = queryKeys.feed.comments(postId);
      queryClient.setQueryData<CommentItemDto[]>(commentsKey, (prev) => {
        if (!Array.isArray(prev)) return prev;
        const reconcile = (c: CommentItemDto): CommentItemDto =>
          c.id === commentId
            ? {
                ...c,
                reactionsCount: res.data.reactionsCount,
                viewerReaction: res.data.reactionType,
                ...(res.data.reactionBreakdown ? { reactionBreakdown: res.data.reactionBreakdown } : {}),
              }
            : c;
        return prev.map((c) => ({
          ...reconcile(c),
          replies: Array.isArray(c.replies) ? c.replies.map(reconcile) : c.replies,
        }));
      });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev && ctx.postId) {
        queryClient.setQueryData(queryKeys.feed.comments(ctx.postId), ctx.prev);
      }
      handleErr(err);
    },
  });

  const onReactPost = async (postId: string, reactionType: ReactionType) => {
    await reactPostMutation.mutateAsync({ postId, reactionType }).catch(() => undefined);
  };

  const onToggleSavePost = async (postId: string, currentlySaved: boolean) => {
    setBusy(true);
    try {
      await apiRequest(`/posts/${postId}/save`, {
        method: currentlySaved ? 'DELETE' : 'POST',
        token,
        lang,
      });
      mapPostsInCache((p) => (p.id === postId ? { ...p, isSaved: !currentlySaved } : p));
      void queryClient.invalidateQueries({ queryKey: queryKeys.savedPosts.all });
      onFeedback(
        'success',
        currentlySaved
          ? ar
            ? 'تمت إزالة المنشور من المحفوظات.'
            : 'Removed from Saved.'
          : ar
            ? 'تم حفظ المنشور في المحفوظات.'
            : 'Saved to your Bookmarks.',
      );
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onSaveEdit = async (postId: string, nextBody: string) => {
    setBusy(true);
    try {
      const updated = await apiRequest<PostCardData>(`/posts/${postId}`, {
        method: 'PATCH',
        token,
        lang,
        body: { bodyText: nextBody },
      });
      mapPostsInCache((p) => (p.id === postId ? updated.data : p));
      onFeedback('success', ar ? 'تم تحديث المنشور وحفظ سجل التعديل.' : 'Post updated.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onLoadRevisions = async (postId: string) => {
    setBusy(true);
    try {
      const res = await queryClient.fetchQuery({
        queryKey: queryKeys.feed.revisions(postId),
        queryFn: async ({ signal }) => {
          const r = await apiRequest<RevisionItemDto[]>(`/posts/${postId}/revisions`, {
            token,
            lang,
            signal,
          });
          return r.data;
        },
      });
      setRevisionsByPost((prev) => ({ ...prev, [postId]: res }));
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onDeletePost = async (postId: string) => {
    setBusy(true);
    try {
      await apiRequest(`/posts/${postId}`, { method: 'DELETE', token, lang });
      updateFeedCache((prev) => ({
        ...prev,
        pages: prev.pages.map((page) => ({
          ...page,
          data: page.data.filter((p) => p.id !== postId),
        })),
      }));
      void queryClient.invalidateQueries({ queryKey: queryKeys.savedPosts.all });
      onFeedback('success', ar ? 'تم حذف المنشور.' : 'Post deleted.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onSharePost = async (originalPostId: string, caption: string) => {
    setBusy(true);
    try {
      const res = await apiRequest<PostCardData>('/posts', {
        method: 'POST',
        token,
        lang,
        body: {
          sharedPostId: originalPostId,
          ...(caption.trim() ? { bodyText: caption.trim() } : {}),
          audience: 'public',
        },
      });
      mapPostsInCache((p) => (p.id === originalPostId ? { ...p, sharesCount: p.sharesCount + 1 } : p));
      prependPostToCache(res.data);
      onFeedback('success', ar ? 'تمت مشاركة المنشور في موجزك.' : 'Post shared.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const toggleComments = async (postId: string) => {
    const room = `post:${postId}`;
    setOpenCommentsPostIds((prev) => {
      const willBeOpen = !prev[postId];
      if (willBeOpen) {
        joinedPostRoomsRef.current.add(room);
        void joinRoom(room);
      } else {
        joinedPostRoomsRef.current.delete(room);
        void leaveRoom(room);
      }
      return { ...prev, [postId]: willBeOpen };
    });
  };

  const onAddComment = async (postId: string, commentText: string, parentCommentId?: string) => {
    await addCommentMutation
      .mutateAsync({ postId, commentText, parentCommentId })
      .catch(() => undefined);
  };

  const onEditComment = async (postId: string, commentId: string, commentText: string) => {
    await editCommentMutation.mutateAsync({ postId, commentId, commentText }).catch(() => undefined);
  };

  const onDeleteComment = async (postId: string, commentId: string) => {
    await deleteCommentMutation.mutateAsync({ postId, commentId }).catch(() => undefined);
  };

  const onReactComment = async (postId: string, commentId: string, reactionType: ReactionType = 'like') => {
    await reactCommentMutation.mutateAsync({ postId, commentId, reactionType }).catch(() => undefined);
  };

  const onSendFriendRequest = async (targetUserId: string) => {
    setBusy(true);
    try {
      await apiRequest('/friends/requests', {
        method: 'POST',
        token,
        lang,
        body: { targetUserId },
      });
      setSentRequests((prev) => ({ ...prev, [targetUserId]: true }));
      onFeedback('success', ar ? 'تم إرسال طلب الصداقة.' : 'Friend request sent.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onRespondIncomingRequest = async (requestId: string, decision: 'accept' | 'reject') => {
    setBusy(true);
    try {
      await apiRequest(`/friends/requests/${requestId}/${decision}`, {
        method: 'POST',
        token,
        lang,
      });
      setHandledFriendReqIds((prev) => ({
        ...prev,
        [requestId]: decision === 'accept' ? 'accepted' : 'rejected',
      }));
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.friends.incoming() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.profiles.friends(currentUser.username) }),
      ]);
      onFeedback(
        'success',
        decision === 'accept'
          ? ar
            ? 'تم قبول طلب الصداقة.'
            : 'Friend request accepted.'
          : ar
            ? 'تم حذف طلب الصداقة.'
            : 'Friend request removed.',
      );
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const visiblePosts =
    feedMode === 'media'
      ? posts.filter((p) => p.media.length > 0 || Boolean(p.sharedPost?.media && p.sharedPost.media.length > 0))
      : posts;

  const incomingFriendRequests = (incomingRequestsQuery.data ?? []).filter(
    (req) => !handledFriendReqIds[req.requestId],
  );
  const visibleSuggestions = members.filter((m) => !dismissedSuggestions[m.id] && !friendIds[m.id]).slice(0, 2);
  const normalizedContactQuery = contactsFilter.trim().toLowerCase();
  const activeContacts = [...members]
    .filter((m) =>
      normalizedContactQuery
        ? `${m.fullName} ${m.username}`.toLowerCase().includes(normalizedContactQuery)
        : true,
    )
    .sort((a, b) => {
      const onlineDiff = Number(isUserOnline(b.id)) - Number(isUserOnline(a.id));
      if (onlineDiff !== 0) return onlineDiff;
      return Number(Boolean(friendIds[b.id])) - Number(Boolean(friendIds[a.id]));
    })
    .slice(0, 10);
  const firstName = currentUser.fullName.trim().split(/\s+/)[0] || currentUser.username;
  const selfOnlineVisible = isSelfOnline && Boolean(privacyQuery.data?.showOnlinePresence);

  return (
    <div className="ym-home-workspace">
      <h1 className="sr-only">
        {feedMode === 'media'
          ? (ar ? 'فيديوهات ووسائط يمنا' : 'YAMNA Videos & Media')
          : (ar ? 'الرئيسية — موجز يمنا' : 'Home — YAMNA Feed')}
      </h1>

      {/* =====================================================================
       * CENTER STREAM (EXACT FACEBOOK COMET ORDER):
       * 1. Post Composer Card (+ Centered Create Post Modal)
       * 2. Seamless Stories Strip
       * 3. Feed Stream + Inline Reels Horizontal Carousel Shelf
       * ===================================================================== */}
      <section className="feed-column">
        {/* Hidden Multi-File Upload Input */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
          style={{ display: 'none' }}
          disabled={busy}
          onChange={onFileSelected}
        />

        {/* 1. FACEBOOK COMET COMPOSER CARD (FIRST!) */}
        <section className="card fb-composer-card" data-fb-composer-card="true">
          <div className="hm-composer-top">
            <a
              href={profileHref(currentUser.username)}
              className="ds-author-trigger"
              aria-label={ar ? `الملف الشخصي لـ ${currentUser.fullName}` : `${currentUser.fullName}'s profile`}
              title={currentUser.fullName}
              onClick={(e) => {
                if (!isPlainLeftClick(e)) return;
                e.preventDefault();
                onInspectProfile(currentUser.username);
              }}
            >
              <Avatar
                name={currentUser.fullName}
                mediaId={currentUser.avatarMediaId}
                token={token}
                size="md"
                online={selfOnlineVisible}
              />
            </a>

            <button
              type="button"
              className="hm-composer-pill fb-composer-pill"
              data-fb-composer-trigger="true"
              onClick={() => setComposerExpanded(true)}
            >
              {ar ? `بم تفكر يا ${firstName}؟` : `What's on your mind, ${firstName}?`}
            </button>
          </div>

          {/* Exact Facebook 3-Button Action Bar: Live Video / Photo-Video / Feeling-Activity */}
          <div className="hm-composer-actions fb-composer-actions-3">
            <button
              type="button"
              className={`hm-comp-action ${isLive ? 'active' : ''}`}
              onClick={() => {
                setIsLive(true);
                setComposerExpanded(true);
              }}
            >
              <RadioLiveIcon size={21} className="fb-comp-ico-live" />
              <span>{ar ? 'فيديو مباشر' : 'Live video'}</span>
            </button>

            <button
              type="button"
              className="hm-comp-action"
              disabled={busy}
              onClick={() => {
                setComposerExpanded(true);
                fileInputRef.current?.click();
              }}
            >
              <ImageIcon size={21} className="fb-comp-ico-photo" />
              <span>{ar ? 'صورة/فيديو' : 'Photo/video'}</span>
            </button>

            <button
              type="button"
              className={`hm-comp-action ${activePicker === 'feeling' ? 'active' : ''}`}
              onClick={() => {
                setComposerExpanded(true);
                setActivePicker('feeling');
              }}
            >
              <SmileIcon size={21} className="fb-comp-ico-feeling" />
              <span>{ar ? 'شعور/نشاط' : 'Feeling/activity'}</span>
            </button>
          </div>
        </section>

        {/* 2. SEAMLESS FACEBOOK STORIES STRIP (DIRECTLY BELOW COMPOSER!) */}
        <StoriesWorkspaceStrip
          lang={lang}
          token={token}
          currentUser={currentUser}
          openCreatorSignal={storyCreatorSignal}
          onInspectProfile={onInspectProfile}
          onFeedback={onFeedback}
        />

        {/* Active Video Filter Banner when viewing Video/Media tab */}
        {feedMode === 'media' && (
          <div className="ds-feed-bar">
            <span className="badge badge-primary">
              <VideoIcon size={14} /> {ar ? 'تصفية المحتوى المرئي (الصور والفيديو)' : 'Photos & Videos Only'}
            </span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigateTab('feed')}>
              {ar ? 'عرض كل الموجز' : 'Show All Feed'}
            </button>
          </div>
        )}

        {/* Real-time New Posts Banner (shows indicator, never auto-prepends into viewport) */}
        {newPostsAvailable && (
          <button
            type="button"
            className="card hm-new-posts-banner"
            style={{
              display: 'block',
              width: '100%',
              textAlign: 'center',
              padding: '0.65rem 1rem',
              marginBottom: '0.5rem',
              background: 'var(--yamna-primary-subtle)',
              border: '1px solid var(--yamna-primary-light)',
              borderRadius: '10px',
              cursor: 'pointer',
            }}
            onClick={() => {
              clearNewPostsAvailable();
              void feedQuery.refetch();
            }}
          >
            <span style={{ fontWeight: 700, color: 'var(--yamna-primary)', fontSize: '0.88rem' }}>
              ↑ {ar ? 'منشورات جديدة — انقر للتحديث' : 'New posts available — Click to refresh'}
            </span>
          </button>
        )}

        {/* 3. NEWS FEED STREAM + INLINE FACEBOOK REELS CAROUSEL SHELF */}
        {initialLoading ? (
          <>
            <PostCardSkeleton />
            <PostCardSkeleton />
          </>
        ) : visiblePosts.length === 0 ? (
          <EmptyState
            icon={feedMode === 'media' ? <VideoIcon size={28} /> : <GlobeIcon size={28} />}
            title={
              feedMode === 'media'
                ? ar
                  ? 'لا توجد منشورات مرئية بعد'
                  : 'No Media Posts Yet'
                : ar
                  ? 'موجزك جاهز لأول مشاركة'
                  : 'Your Feed Is Ready'
            }
            description={
              ar
                ? 'شارك أول منشور أو صورة مع مجتمع يمنا من الصندوق أعلاه.'
                : 'Publish your first post or photo above to start your feed.'
            }
            action={
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setComposerExpanded(true)}>
                {ar ? 'إنشاء منشور' : 'Create Post'}
              </button>
            }
          />
        ) : (
          visiblePosts.map((post, idx) => (
            <React.Fragment key={post.id}>
              {hiddenPostIds[post.id] ? (
                <div className="card fb-hidden-post-card">
                  <div className="fb-hidden-post-copy">
                    <strong>{ar ? 'تم إخفاء المنشور' : 'Post hidden'}</strong>
                    <span>{ar ? 'لن ترى هذا المنشور في موجز الأخبار الخاص بك.' : "You won't see this post in your feed."}</span>
                  </div>
                  <button
                    type="button"
                    className="fb-hidden-undo-btn"
                    onClick={() =>
                      setHiddenPostIds((prev) => {
                        const next = { ...prev };
                        delete next[post.id];
                        return next;
                      })
                    }
                  >
                    {ar ? 'تراجع' : 'Undo'}
                  </button>
                </div>
              ) : (
                <PostCard
                  post={post}
                  lang={lang}
                  token={token}
                  currentUser={currentUser}
                  busy={busy}
                  comments={commentsByPost[post.id]}
                  commentsOpen={Boolean(openCommentsPostIds[post.id])}
                  revisions={revisionsByPost[post.id]}
                  onInspectAuthor={onInspectProfile}
                  onReact={onReactPost}
                  onToggleSave={onToggleSavePost}
                  onSaveEdit={onSaveEdit}
                  onDelete={onDeletePost}
                  onHide={(postId) => setHiddenPostIds((prev) => ({ ...prev, [postId]: true }))}
                  onLoadRevisions={onLoadRevisions}
                  onShare={onSharePost}
                  onToggleComments={toggleComments}
                  onAddComment={onAddComment}
                  onEditComment={onEditComment}
                  onDeleteComment={onDeleteComment}
                  onReactComment={onReactComment}
                />
              )}

              {/* Inline Facebook "Reels and short videos" Shelf after the 1st Post */}
              {idx === 0 && feedMode === 'all' && onOpenReel && (
                <HomeReelsShelf lang={lang} token={token} onOpenReel={onOpenReel} />
              )}
            </React.Fragment>
          ))
        )}

        {hasMore && (
          <button
            type="button"
            className="btn btn-secondary btn-block"
            disabled={busy || feedQuery.isFetchingNextPage}
            onClick={() => void feedQuery.fetchNextPage()}
          >
            <RefreshIcon size={15} />
            <span>
              {feedQuery.isFetchingNextPage
                ? ar
                  ? 'جارٍ تحميل المزيد...'
                  : 'Loading more...'
                : ar
                  ? 'تحميل المزيد من المنشورات'
                  : 'Load More Posts'}
            </span>
          </button>
        )}
      </section>

      {/* =====================================================================
       * FACEBOOK COMET CENTERED "إنشاء منشور" (CREATE POST) MODAL
       * ===================================================================== */}
      {composerExpanded && (
        <div
          className="fb-composer-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={ar ? 'إنشاء منشور' : 'Create post'}
          data-fb-composer-modal="true"
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) setComposerExpanded(false);
          }}
        >
          <div className="fb-composer-modal">
            <header className="fb-composer-modal-header">
              <h2>{ar ? 'إنشاء منشور' : 'Create post'}</h2>
              <button
                type="button"
                className="fb-circle-btn fb-composer-modal-close"
                aria-label={ar ? 'إغلاق' : 'Close'}
                onClick={() => setComposerExpanded(false)}
              >
                <XIcon size={18} />
              </button>
            </header>

            <form className="fb-composer-modal-body" onSubmit={onCreatePost}>
              {/* Author Avatar + Name + Audience Pill */}
              <div className="fb-composer-modal-author">
                <Avatar
                  name={currentUser.fullName}
                  mediaId={currentUser.avatarMediaId}
                  token={token}
                  size="md"
                  online={selfOnlineVisible}
                />
                <div className="fb-composer-modal-author-meta">
                  <div className="fb-composer-author-line">
                    <strong dir="auto">{currentUser.fullName}</strong>
                    {feelingTag && (
                      <span className="fb-composer-context-inline">
                        {ar ? `يشعر بـ ${feelingTag}` : `is feeling ${feelingTag}`}
                      </span>
                    )}
                    {locationTag && (
                      <span className="fb-composer-context-inline">
                        {ar ? `في ${locationTag}` : `at ${locationTag}`}
                      </span>
                    )}
                  </div>
                  <select
                    className="fb-composer-audience-pill"
                    value={audience}
                    aria-label={ar ? 'جمهور المنشور' : 'Post audience'}
                    onChange={(e) => setAudience(e.target.value as PostAudience)}
                  >
                    <option value="public">{ar ? '🌐 عام' : '🌐 Public'}</option>
                    <option value="friends">{ar ? '👥 الأصدقاء' : '👥 Friends'}</option>
                    <option value="followers">{ar ? '👤 المتابعون' : '👤 Followers'}</option>
                    <option value="only_me">{ar ? '🔒 أنا فقط' : '🔒 Only me'}</option>
                  </select>
                </div>
              </div>

              {/* Generous Auto-Focus Textarea */}
              <textarea
                className={`fb-composer-modal-textarea ${bodyText.length < 85 && uploadedMedia.length === 0 ? 'is-large' : ''}`}
                dir={bodyText ? 'auto' : undefined}
                rows={4}
                autoFocus
                maxLength={5000}
                placeholder={ar ? `بم تفكر يا ${firstName}؟` : `What's on your mind, ${firstName}?`}
                value={bodyText}
                onChange={(e) => setBodyText(e.target.value)}
              />

              {/* Selected Context Chips (Live / Feeling / Location) */}
              {(isLive || feelingTag || locationTag) && (
                <div className="fb-composer-tags-row">
                  {isLive && (
                    <span className="hm-live-pill">
                      🔴 {ar ? 'فيديو مباشر' : 'LIVE'}{' '}
                      <button type="button" className="hm-chip-x" onClick={() => setIsLive(false)}>
                        ×
                      </button>
                    </span>
                  )}
                  {feelingTag && (
                    <span className="badge badge-primary">
                      {feelingTag}{' '}
                      <button type="button" className="hm-chip-x" onClick={() => setFeelingTag('')}>
                        ×
                      </button>
                    </span>
                  )}
                  {locationTag && (
                    <span className="badge">
                      <MapPinIcon size={12} /> {locationTag}{' '}
                      <button type="button" className="hm-chip-x" onClick={() => setLocationTag('')}>
                        ×
                      </button>
                    </span>
                  )}
                </div>
              )}

              {/* Live Uploaded Media Preview Grid */}
              {uploadedMedia.length > 0 && (
                <div className="fb-composer-media-grid">
                  {uploadedMedia.map((m) => (
                    <ComposerMediaPreviewThumb
                      key={m.id}
                      item={m}
                      token={token}
                      onRemove={() => setUploadedMedia((prev) => prev.filter((x) => x.id !== m.id))}
                    />
                  ))}
                </div>
              )}

              {/* Feeling / City Pickers */}
              {activePicker === 'feeling' && (
                <div className="hm-picker-tray">
                  {FEELING_OPTIONS.map((f) => (
                    <button
                      key={f.ar}
                      type="button"
                      className={`ds-filter-chip ${feelingTag === (ar ? f.ar : f.en) ? 'active' : ''}`}
                      onClick={() => {
                        setFeelingTag(ar ? f.ar : f.en);
                        setActivePicker(null);
                      }}
                    >
                      {ar ? f.ar : f.en}
                    </button>
                  ))}
                </div>
              )}

              {activePicker === 'location' && (
                <div className="hm-picker-tray">
                  {YEMEN_CITIES.map((city) => (
                    <button
                      key={city}
                      type="button"
                      className={`ds-filter-chip ${locationTag === city ? 'active' : ''}`}
                      onClick={() => {
                        setLocationTag(city);
                        setActivePicker(null);
                      }}
                    >
                      <MapPinIcon size={12} /> {city}
                    </button>
                  ))}
                </div>
              )}

              {/* Facebook Bordered "إضافة إلى منشورك" (Add to your post) Bar */}
              <div className="fb-composer-add-bar">
                <span className="fb-composer-add-label">
                  {ar ? 'إضافة إلى منشورك' : 'Add to your post'}
                </span>
                <div className="fb-composer-add-icons">
                  <button
                    type="button"
                    className="fb-composer-add-ico-btn"
                    title={ar ? 'صورة / فيديو' : 'Photo/video'}
                    disabled={busy}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <ImageIcon size={21} className="fb-comp-ico-photo" />
                  </button>
                  <button
                    type="button"
                    className={`fb-composer-add-ico-btn ${activePicker === 'feeling' ? 'active' : ''}`}
                    title={ar ? 'شعور / نشاط' : 'Feeling/activity'}
                    onClick={() => setActivePicker((p) => (p === 'feeling' ? null : 'feeling'))}
                  >
                    <SmileIcon size={21} className="fb-comp-ico-feeling" />
                  </button>
                  <button
                    type="button"
                    className={`fb-composer-add-ico-btn ${activePicker === 'location' ? 'active' : ''}`}
                    title={ar ? 'تسجيل الدخول في موقع' : 'Check in'}
                    onClick={() => setActivePicker((p) => (p === 'location' ? null : 'location'))}
                  >
                    <MapPinIcon size={21} className="fb-comp-ico-pin" />
                  </button>
                  <button
                    type="button"
                    className={`fb-composer-add-ico-btn ${isLive ? 'active' : ''}`}
                    title={ar ? 'فيديو مباشر' : 'Live video'}
                    onClick={() => setIsLive((v) => !v)}
                  >
                    <RadioLiveIcon size={21} className="fb-comp-ico-live" />
                  </button>
                </div>
              </div>

              {/* Full-Width Primary Publish CTA */}
              <button
                type="submit"
                className="btn btn-primary btn-block fb-composer-submit-btn"
                disabled={busy || (!bodyText.trim() && uploadedMedia.length === 0)}
              >
                {busy ? (ar ? 'جارٍ النشر...' : 'Posting...') : ar ? 'نشر' : 'Post'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* =====================================================================
       * END SIDEBAR RAIL (Left in RTL — Seamless Facebook Comet Divider Rail!)
       * 1. LIVE Friend Requests (Confirm/Delete) or People You May Know
       * 2. Birthdays & Upcoming Events
       * 3. Trending Topics
       * 4. Contacts (with live 🔍 inline filter + green active dots + MiniChatDock)
       * 5. Group Conversations (+ Create new chat)
       * ===================================================================== */}
      <aside className="rail-sticky rail-end fb-end-rail" aria-label={ar ? 'الطلبات والفعاليات وجهات الاتصال' : 'Requests, Events & Contacts'}>
        {/* SECTION 1: LIVE Friend Requests (or People You May Know when empty) */}
        <section className="fb-end-section" data-fb-friend-requests="true">
          <div className="fb-end-section-head">
            <h2>
              {incomingFriendRequests.length > 0
                ? ar
                  ? 'طلبات الصداقة'
                  : 'Friend requests'
                : ar
                  ? 'أشخاص قد تعرفهم'
                  : 'People you may know'}
            </h2>
            <a
              href={tabToHref('social')}
              className="fb-end-see-all"
              onClick={(e) => {
                if (!isPlainLeftClick(e)) return;
                e.preventDefault();
                onNavigateTab('social');
              }}
            >
              {ar ? 'عرض الكل' : 'See all'}
            </a>
          </div>

          {railLoading ? (
            <ListRowSkeleton rows={2} />
          ) : incomingFriendRequests.length > 0 ? (
            <div className="fb-end-stack">
              {incomingFriendRequests.slice(0, 2).map((req) => (
                <div key={req.requestId} className="fb-friend-req-item">
                  <a
                    href={profileHref(req.user.username)}
                    className="ds-author-trigger"
                    onClick={(e) => {
                      if (!isPlainLeftClick(e)) return;
                      e.preventDefault();
                      onInspectProfile(req.user.username);
                    }}
                  >
                    <Avatar
                      name={req.user.fullName}
                      mediaId={req.user.avatarMediaId}
                      token={token}
                      size="md"
                      online={isUserOnline(req.user.id)}
                    />
                  </a>
                  <div className="fb-friend-req-body">
                    <div className="fb-friend-req-top">
                      <a
                        href={profileHref(req.user.username)}
                        className="fb-friend-req-name"
                        dir="auto"
                        onClick={(e) => {
                          if (!isPlainLeftClick(e)) return;
                          e.preventDefault();
                          onInspectProfile(req.user.username);
                        }}
                      >
                        {req.user.fullName}
                      </a>
                      <span className="fb-friend-req-age">{formatRelativeTime(req.createdAt, lang)}</span>
                    </div>
                    {(req.user.mutualFriendsCount ?? 0) > 0 && (
                      <div className="fb-friend-req-mutual">
                        {req.user.mutualFriendsCount} {ar ? 'أصدقاء مشتركين' : 'mutual friends'}
                      </div>
                    )}
                    <div className="fb-friend-req-btns">
                      <button
                        type="button"
                        className="fb-req-btn-confirm"
                        disabled={busy}
                        onClick={() => void onRespondIncomingRequest(req.requestId, 'accept')}
                      >
                        {ar ? 'تأكيد' : 'Confirm'}
                      </button>
                      <button
                        type="button"
                        className="fb-req-btn-delete"
                        disabled={busy}
                        onClick={() => void onRespondIncomingRequest(req.requestId, 'reject')}
                      >
                        {ar ? 'حذف' : 'Delete'}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : visibleSuggestions.length > 0 ? (
            <div className="fb-end-stack">
              {visibleSuggestions.map((m) => (
                <div key={m.id} className="fb-friend-req-item">
                  <a
                    href={profileHref(m.username)}
                    className="ds-author-trigger"
                    onClick={(e) => {
                      if (!isPlainLeftClick(e)) return;
                      e.preventDefault();
                      onInspectProfile(m.username);
                    }}
                  >
                    <Avatar
                      name={m.fullName}
                      mediaId={m.avatarMediaId}
                      token={token}
                      size="md"
                      online={isUserOnline(m.id)}
                    />
                  </a>
                  <div className="fb-friend-req-body">
                    <div className="fb-friend-req-top">
                      <a
                        href={profileHref(m.username)}
                        className="fb-friend-req-name"
                        dir="auto"
                        onClick={(e) => {
                          if (!isPlainLeftClick(e)) return;
                          e.preventDefault();
                          onInspectProfile(m.username);
                        }}
                      >
                        {m.fullName}
                      </a>
                    </div>
                    <div className="fb-friend-req-mutual">
                      {(m.mutualFriendsCount ?? 0) > 0
                        ? `${m.mutualFriendsCount} ${ar ? 'أصدقاء مشتركين' : 'mutual friends'}`
                        : `@${m.username}`}
                    </div>
                    <div className="fb-friend-req-btns">
                      <button
                        type="button"
                        className="fb-req-btn-confirm"
                        disabled={busy || Boolean(sentRequests[m.id])}
                        onClick={() => void onSendFriendRequest(m.id)}
                      >
                        {sentRequests[m.id] ? (ar ? 'تم الإرسال ✓' : 'Sent ✓') : ar ? 'إضافة صديق' : 'Add friend'}
                      </button>
                      <button
                        type="button"
                        className="fb-req-btn-delete"
                        onClick={() => setDismissedSuggestions((prev) => ({ ...prev, [m.id]: true }))}
                      >
                        {ar ? 'إزالة' : 'Remove'}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="ds-rail-empty">{ar ? 'لا توجد طلبات صداقة حاليًا.' : 'No friend requests right now.'}</p>
          )}
        </section>

        <hr className="fb-rail-divider" />

        {/* SECTION 2: Birthdays & Upcoming Events (Compact Iconic Row) */}
        <section className="fb-end-section">
          <div className="fb-end-section-head">
            <h2>{ar ? 'المناسبات والفعاليات' : 'Birthdays & Events'}</h2>
            <a
              href={tabToHref('events')}
              className="fb-end-see-all"
              onClick={(e) => {
                if (!isPlainLeftClick(e)) return;
                e.preventDefault();
                onNavigateTab('events');
              }}
            >
              {ar ? 'عرض الكل' : 'See all'}
            </a>
          </div>

          {upcomingEvents.length === 0 ? (
            <a
              href={tabToHref('occasions')}
              className="fb-end-icon-row"
              onClick={(e) => {
                if (!isPlainLeftClick(e)) return;
                e.preventDefault();
                onNavigateTab('occasions');
              }}
            >
              <span className="fb-nav-icon-badge fb-tone-amber">
                <GiftIcon size={18} />
              </span>
              <span className="fb-end-icon-row-copy">
                <strong>{ar ? 'تابع مناسبات أصدقائك' : "See friends' occasions"}</strong>
                <span>{ar ? 'لا توجد فعاليات قادمة اليوم' : 'No events scheduled today'}</span>
              </span>
            </a>
          ) : (
            <div className="fb-end-stack">
              {upcomingEvents.map((ev) => {
                const dm = formatEventDayMonth(ev.startsAt, lang);
                return (
                  <a
                    key={ev.id}
                    href={tabToHref('events')}
                    className="fb-end-icon-row"
                    onClick={(e) => {
                      if (!isPlainLeftClick(e)) return;
                      e.preventDefault();
                      onNavigateTab('events');
                    }}
                  >
                    <div className="hm-date-box sm">
                      <span className="hm-date-day">{dm.day}</span>
                      <span className="hm-date-month">{dm.month}</span>
                    </div>
                    <span className="fb-end-icon-row-copy">
                      <strong dir="auto">{ev.title}</strong>
                      <span dir="auto">{ev.locationText}</span>
                    </span>
                  </a>
                );
              })}
            </div>
          )}
        </section>

        <hr className="fb-rail-divider" />

        {/* SECTION 3: Trending Topics (Borderless Compact Rows) */}
        <section className="fb-end-section">
          <div className="fb-end-section-head">
            <h2>{ar ? 'الموضوعات الرائجة' : 'Trending'}</h2>
            <a
              href={tabToHref('explore')}
              className="fb-end-see-all"
              onClick={(e) => {
                if (!isPlainLeftClick(e)) return;
                e.preventDefault();
                onNavigateTab('explore');
              }}
            >
              {ar ? 'استكشاف' : 'Explore'}
            </a>
          </div>

          {miniTrending.length > 0 ? (
            <div className="fb-end-stack">
              {miniTrending.slice(0, 3).map((tr) => {
                const snippet = (tr.bodyText ?? tr.author.fullName).slice(0, 34);
                return (
                  <button
                    key={tr.id}
                    type="button"
                    className="fb-end-trend-row"
                    onClick={() => onSearchTopic((tr.bodyText ?? tr.author.fullName).split(/\s+/).slice(0, 2).join(' '))}
                  >
                    <span className="fb-nav-icon-badge fb-tone-brand">
                      <TrendUpIcon size={16} />
                    </span>
                    <div className="hm-trend-info">
                      <div className="hm-trend-title" dir="auto">{snippet}</div>
                      <div className="hm-trend-meta">
                        <span className="hm-red-dot" />
                        <span>
                          {ar ? `${tr.uniqueAccountsScore}+ تفاعل` : `${tr.uniqueAccountsScore}+ engaged`}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="fb-end-stack">
              {[
                { q: 'صنعاء', title: ar ? 'صنعاء الجميلة' : 'Beautiful Sanaa', sub: ar ? 'استكشاف المنشورات' : 'Explore posts' },
                { q: 'اليمن', title: ar ? 'التراث اليمني' : 'Yemeni Heritage', sub: ar ? 'مجتمع يمنا' : 'YAMNA Community' },
              ].map((topic) => (
                <button
                  key={topic.q}
                  type="button"
                  className="fb-end-trend-row"
                  onClick={() => onSearchTopic(topic.q)}
                >
                  <span className="fb-nav-icon-badge fb-tone-brand">#</span>
                  <div className="hm-trend-info">
                    <div className="hm-trend-title">{topic.title}</div>
                    <div className="hm-trend-meta">
                      <span>{topic.sub}</span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        <hr className="fb-rail-divider" />

        {/* SECTION 4: Contacts (Exact Facebook Comet Header with Inline 🔍 Search + Green Active Dots) */}
        <section className="fb-end-section" data-fb-contacts="true">
          <div className="fb-end-section-head">
            <div className="row-inline" style={{ gap: '0.4rem' }}>
              <h2>{ar ? 'جهات الاتصال' : 'Contacts'}</h2>
              {onlineUsers.size > 0 && (
                <span className="ym-msg-online-pill">{onlineUsers.size}</span>
              )}
            </div>
            <div className="fb-contacts-head-tools">
              <button
                type="button"
                className={`fb-rail-ico-btn ${contactsSearchOpen ? 'active' : ''}`}
                aria-label={ar ? 'بحث في جهات الاتصال' : 'Search contacts'}
                title={ar ? 'بحث بالاسم' : 'Search by name'}
                onClick={() => {
                  setContactsSearchOpen((v) => !v);
                  if (contactsSearchOpen) setContactsFilter('');
                }}
              >
                <SearchIcon size={15} />
              </button>
              <a
                href={tabToHref('messages')}
                className="fb-rail-ico-btn"
                aria-label={ar ? 'خيارات المحادثة' : 'Chat options'}
                title={ar ? 'فتح الرسائل' : 'Open Messages'}
                onClick={(e) => {
                  if (!isPlainLeftClick(e)) return;
                  e.preventDefault();
                  onNavigateTab('messages');
                }}
              >
                <MoreHorizontalIcon size={16} />
              </a>
            </div>
          </div>

          {contactsSearchOpen && (
            <div className="fb-contacts-search-box">
              <input
                type="search"
                className="fb-contacts-search-input"
                autoFocus
                placeholder={ar ? 'ابحث في جهات الاتصال...' : 'Search contacts...'}
                value={contactsFilter}
                onChange={(e) => setContactsFilter(e.target.value)}
              />
            </div>
          )}

          {activeContacts.length === 0 ? (
            <p className="ds-rail-empty">
              {normalizedContactQuery
                ? ar
                  ? 'لا توجد نتائج مطابقة.'
                  : 'No matching contacts.'
                : ar
                  ? 'لا توجد جهات اتصال بعد.'
                  : 'No contacts yet.'}
            </p>
          ) : (
            <div className="fb-contacts-list">
              {activeContacts.map((m) => {
                const online = isUserOnline(m.id);
                const label = ar
                  ? `مراسلة ${m.fullName}${online ? ' — متصل الآن' : ''}`
                  : `Message ${m.fullName}${online ? ' — active now' : ''}`;
                return (
                  <button
                    key={m.id}
                    type="button"
                    className="fb-contact-item"
                    onClick={() =>
                      onOpenChatWith({
                        id: m.id,
                        username: m.username,
                        fullName: m.fullName,
                        avatarMediaId: m.avatarMediaId,
                      })
                    }
                    aria-label={label}
                    title={label}
                  >
                    <Avatar name={m.fullName} mediaId={m.avatarMediaId} token={token} size="sm" online={online} />
                    <span className="fb-contact-name" dir="auto">{m.fullName}</span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <hr className="fb-rail-divider" />

        {/* SECTION 5: Group Conversations ("إنشاء محادثة جديدة") */}
        <section className="fb-end-section">
          <div className="fb-end-section-head">
            <h2>{ar ? 'المحادثات الجماعية' : 'Group conversations'}</h2>
          </div>
          <a
            href={tabToHref('messages')}
            className="fb-contact-item"
            onClick={(e) => {
              if (!isPlainLeftClick(e)) return;
              e.preventDefault();
              onNavigateTab('messages');
            }}
          >
            <span className="fb-see-more-circle" style={{ display: 'inline-grid', placeItems: 'center' }}>
              <PlusIcon size={17} />
            </span>
            <span className="fb-contact-name">{ar ? 'إنشاء محادثة جديدة' : 'Create new chat'}</span>
          </a>
        </section>
      </aside>
    </div>
  );
}
