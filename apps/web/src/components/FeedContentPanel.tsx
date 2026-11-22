'use client';

import { InfiniteData, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiEnvelopeSuccess, apiRequest, apiUploadMedia, YamnaApiError } from '../lib/api';
import { Lang } from '../lib/i18n';
import { applyOptimisticPostReactionToFeedPages, isAbortLikeError } from '../lib/query-client';
import { queryKeys } from '../lib/query-keys';
import {
  CalendarIcon,
  GlobeIcon,
  ImageIcon,
  MapPinIcon,
  RadioLiveIcon,
  RefreshIcon,
  SmileIcon,
  TrendUpIcon,
  UsersIcon,
  VideoIcon,
  XIcon,
} from './Icons';
import { EventDto, formatEventDayMonth, PeerMini } from './SocialHubPanels';
import { StoriesStrip } from './StoriesStrip';
import { Avatar } from './ui/Avatar';
import { EmptyState } from './ui/EmptyState';
import { MediaAssetItem } from './ui/MediaGrid';
import { CommentItemDto, PostAudience, PostCard, PostCardData, RevisionItemDto } from './ui/PostCard';
import { ReactionType } from './ui/ReactionBar';
import { ListRowSkeleton, PostCardSkeleton } from './ui/Skeleton';
import { useRealtime } from './RealtimeProvider';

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

export interface FeedPanelProps {
  lang: Lang;
  token: string;
  feedMode?: 'all' | 'media';
  storyCreatorSignal?: number;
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
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

export function FeedContentPanel({
  lang,
  token,
  feedMode = 'all',
  storyCreatorSignal = 0,
  currentUser,
  onNavigateTab,
  onSearchTopic,
  onOpenChatWith,
  onInspectProfile,
  onFeedback,
}: FeedPanelProps) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  // Composer state matching home.jpg (text + photo/video + live + feeling + location + audience)
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [bodyText, setBodyText] = useState('');
  const [audience, setAudience] = useState<PostAudience>('public');
  const [uploadedMedia, setUploadedMedia] = useState<MediaAssetItem[]>([]);
  const [feelingTag, setFeelingTag] = useState<string>('');
  const [locationTag, setLocationTag] = useState<string>('');
  const [isLive, setIsLive] = useState(false);
  const [activePicker, setActivePicker] = useState<null | 'feeling' | 'location'>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Left-Rail local interaction state
  const [dismissedSuggestions, setDismissedSuggestions] = useState<Record<string, boolean>>({});
  const [sentRequests, setSentRequests] = useState<Record<string, boolean>>({});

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

  const { newPostsAvailable, clearNewPostsAvailable, joinRoom, leaveRoom, isUserOnline } = useRealtime();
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

  // --- TanStack Query: Infinite Home Feed + Deduplicated Rail Widgets ---

  const feedKey = queryKeys.feed.home(20);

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
    queryFn: ({ pageParam, signal }) =>
      apiRequest<PostCardData[]>(
        `/feed?limit=20${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`,
        { token, lang, signal },
      ),
  });

  const privacyQuery = useQuery<{ defaultPostAudience: PostAudience }>({
    queryKey: queryKeys.profiles.privacy(),
    enabled: Boolean(token),
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<{ defaultPostAudience: PostAudience }>('/privacy', {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const membersQuery = useQuery<SuggestedMember[]>({
    queryKey: queryKeys.profiles.directory(10),
    enabled: Boolean(token),
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<SuggestedMember[]>('/profiles?limit=10', { token, lang, signal });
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

  // Cached per-post comments for currently open comment drawers (with AbortSignal cancellation)
  const openPostIds = useMemo(
    () =>
      Object.entries(openCommentsPostIds)
        .filter(([, isOpen]) => isOpen)
        .map(([id]) => id),
    [openCommentsPostIds],
  );

  const commentQueries = useQueries({
    queries: openPostIds.map((postId) => ({
      queryKey: queryKeys.feed.comments(postId),
      enabled: Boolean(token),
      staleTime: 20_000,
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
    openPostIds.forEach((postId, idx) => {
      const data = commentQueries[idx]?.data;
      if (data) map[postId] = data;
    });
    return map;
  }, [openPostIds, commentQueries]);

  // Optimistic post reaction mutation (eliminates double GET /posts/:id round-trip & panel-wide busy lock)
  const reactPostMutation = useMutation({
    mutationFn: ({ postId, reactionType }: { postId: string; reactionType: ReactionType }) =>
      apiRequest<{ action: 'added' | 'switched' | 'removed'; reactionType: ReactionType | null; reactionsCount: number }>(
        '/reactions',
        {
          method: 'PUT',
          token,
          lang,
          body: { targetType: 'post', targetId: postId, reactionType },
        },
      ),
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
    onSuccess: (_res, { postId }) => {
      mapPostsInCache((p) => (p.id === postId ? { ...p, commentsCount: p.commentsCount + 1 } : p));
      void queryClient.invalidateQueries({ queryKey: queryKeys.feed.comments(postId) });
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

  const reactCommentMutation = useMutation({
    mutationFn: ({ commentId }: { postId: string; commentId: string }) =>
      apiRequest('/reactions', {
        method: 'PUT',
        token,
        lang,
        body: { targetType: 'comment', targetId: commentId, reactionType: 'like' },
      }),
    onSuccess: (_res, { postId }) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.feed.comments(postId) });
    },
    onError: (err) => handleErr(err),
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

  const onDeleteComment = async (postId: string, commentId: string) => {
    await deleteCommentMutation.mutateAsync({ postId, commentId }).catch(() => undefined);
  };

  const onReactComment = async (postId: string, commentId: string) => {
    await reactCommentMutation.mutateAsync({ postId, commentId }).catch(() => undefined);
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

  const visiblePosts =
    feedMode === 'media'
      ? posts.filter((p) => p.media.length > 0 || Boolean(p.sharedPost?.media && p.sharedPost.media.length > 0))
      : posts;

  const visibleSuggestions = members.filter((m) => !dismissedSuggestions[m.id] && !friendIds[m.id]).slice(0, 3);
  const activeContacts = [...members].sort((a, b) => Number(Boolean(friendIds[b.id])) - Number(Boolean(friendIds[a.id]))).slice(0, 5);
  const firstName = currentUser.fullName.trim().split(/\s+/)[0] || currentUser.username;

  return (
    <div className="ym-home-workspace">
      {/* =====================================================================
       * CENTER STREAM: Stories Strip + 5-Action Composer + 4-Action Feed
       * ===================================================================== */}
      <section className="feed-column">
        {/* 1. Stories Card Matching home.jpg */}
        <StoriesStrip
          lang={lang}
          token={token}
          openCreatorSignal={storyCreatorSignal}
          onFeedback={onFeedback}
        />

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

        {/* 2. Exact home.jpg Post Composer Card */}
        <section className="card hm-composer-card">
          <div className="hm-composer-top">
            <button
              type="button"
              className="ds-author-trigger"
              onClick={() => onInspectProfile(currentUser.username)}
            >
              <Avatar name={currentUser.fullName} mediaId={currentUser.avatarMediaId} token={token} size="md" />
            </button>

            {!composerExpanded ? (
              <button
                type="button"
                className="hm-composer-pill"
                onClick={() => setComposerExpanded(true)}
              >
                {ar ? `بم تفكر اليوم يا ${firstName}؟` : `What's on your mind today, ${firstName}?`}
              </button>
            ) : (
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.45rem' }}>
                  <div className="row-inline" style={{ gap: '0.4rem' }}>
                    <strong style={{ fontSize: '0.9rem' }}>{currentUser.fullName}</strong>
                    <select
                      className="select ds-audience-select"
                      value={audience}
                      onChange={(e) => setAudience(e.target.value as PostAudience)}
                    >
                      <option value="public">{ar ? 'عام' : 'Public'}</option>
                      <option value="followers">{ar ? 'المتابعون' : 'Followers'}</option>
                      <option value="friends">{ar ? 'الأصدقاء' : 'Friends'}</option>
                      <option value="only_me">{ar ? 'أنا فقط' : 'Only Me'}</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      if (!bodyText.trim() && uploadedMedia.length === 0) setComposerExpanded(false);
                    }}
                  >
                    <XIcon size={15} />
                  </button>
                </div>

                <form onSubmit={onCreatePost}>
                  <textarea
                    className="input ds-composer-textarea"
                    rows={3}
                    autoFocus
                    maxLength={5000}
                    placeholder={ar ? `بم تفكر اليوم يا ${firstName}؟` : `What's on your mind, ${firstName}?`}
                    value={bodyText}
                    onChange={(e) => setBodyText(e.target.value)}
                  />

                  {/* Active Selected Context Tags (Live / Feeling / Location / Media) */}
                  {(isLive || feelingTag || locationTag || uploadedMedia.length > 0) && (
                    <div className="row-inline" style={{ marginTop: '0.5rem' }}>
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
                          {ar ? `يشعر بـ ${feelingTag}` : feelingTag}{' '}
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
                      {uploadedMedia.map((m) => (
                        <span key={m.id} className="badge badge-ok">
                          {m.mediaType === 'video' ? '🎬' : '🖼️'} #{m.id}
                          {m.exifStripped ? ' · EXIF ✓' : ''}
                          <button
                            type="button"
                            className="hm-chip-x"
                            onClick={() => setUploadedMedia((prev) => prev.filter((x) => x.id !== m.id))}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="row-inline" style={{ justifyContent: 'flex-end', marginTop: '0.6rem' }}>
                    <button
                      type="submit"
                      className="btn btn-primary btn-sm"
                      disabled={busy || (!bodyText.trim() && uploadedMedia.length === 0)}
                    >
                      {busy ? (ar ? 'جارٍ النشر...' : 'Publishing...') : ar ? 'نشر الآن' : 'Publish'}
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>

          {/* Feeling / City Pickers when toggled */}
          {activePicker === 'feeling' && (
            <div className="hm-picker-tray">
              {FEELING_OPTIONS.map((f) => (
                <button
                  key={f.ar}
                  type="button"
                  className={`ds-filter-chip ${feelingTag === (ar ? f.ar : f.en) ? 'active' : ''}`}
                  onClick={() => {
                    setFeelingTag(ar ? f.ar : f.en);
                    setComposerExpanded(true);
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
                    setComposerExpanded(true);
                    setActivePicker(null);
                  }}
                >
                  <MapPinIcon size={12} /> {city}
                </button>
              ))}
            </div>
          )}

          {/* Exact home.jpg 5-Button Composer Bar */}
          <div className="hm-composer-actions">
            <button
              type="button"
              className="hm-comp-action"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              <ImageIcon size={19} className="hm-ico-green" />
              <span>{ar ? 'صورة / فيديو' : 'Photo / Video'}</span>
            </button>

            <button
              type="button"
              className={`hm-comp-action ${isLive ? 'active' : ''}`}
              onClick={() => {
                setIsLive((v) => !v);
                setComposerExpanded(true);
              }}
            >
              <RadioLiveIcon size={19} className="hm-ico-red" />
              <span>{ar ? 'فيديو مباشر' : 'Live Video'}</span>
            </button>

            <button
              type="button"
              className={`hm-comp-action ${activePicker === 'feeling' ? 'active' : ''}`}
              onClick={() => {
                setComposerExpanded(true);
                setActivePicker((p) => (p === 'feeling' ? null : 'feeling'));
              }}
            >
              <SmileIcon size={19} className="hm-ico-amber" />
              <span>{ar ? 'مشاعر / نشاط' : 'Feeling'}</span>
            </button>

            <button
              type="button"
              className={`hm-comp-action ${activePicker === 'location' ? 'active' : ''}`}
              onClick={() => {
                setComposerExpanded(true);
                setActivePicker((p) => (p === 'location' ? null : 'location'));
              }}
            >
              <MapPinIcon size={19} className="hm-ico-purple" />
              <span>{ar ? 'موقع' : 'City'}</span>
            </button>

            <button
              type="button"
              className="hm-comp-action"
              onClick={() => setComposerExpanded(true)}
            >
              <span>{ar ? 'المزيد ...' : 'More ...'}</span>
            </button>
          </div>
        </section>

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
              marginBottom: '0.8rem',
              background: 'var(--color-primary-soft, #e0f2fe)',
              border: '1px solid var(--color-primary, #0284c7)',
              borderRadius: '8px',
              cursor: 'pointer',
            }}
            onClick={() => {
              clearNewPostsAvailable();
              void feedQuery.refetch();
            }}
          >
            <span
              style={{
                fontWeight: 600,
                color: 'var(--color-primary-dark, #0369a1)',
                fontSize: '0.9rem',
              }}
            >
              ↑ {ar ? 'منشورات جديدة — انقر للتحديث' : 'New posts available — Click to refresh'}
            </span>
          </button>
        )}

        {/* 3. Feed Stream */}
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
                {ar ? 'كتابة منشور' : 'Create Post'}
              </button>
            }
          />
        ) : (
          visiblePosts.map((post) => (
            <PostCard
              key={post.id}
              post={post}
              lang={lang}
              token={token}
              busy={busy}
              comments={commentsByPost[post.id]}
              commentsOpen={Boolean(openCommentsPostIds[post.id])}
              revisions={revisionsByPost[post.id]}
              onInspectAuthor={onInspectProfile}
              onReact={onReactPost}
              onToggleSave={onToggleSavePost}
              onSaveEdit={onSaveEdit}
              onDelete={onDeletePost}
              onLoadRevisions={onLoadRevisions}
              onShare={onSharePost}
              onToggleComments={toggleComments}
              onAddComment={onAddComment}
              onDeleteComment={onDeleteComment}
              onReactComment={onReactComment}
            />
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
       * LEFT SIDEBAR RAIL (End Column in RTL — Exact 4 Cards from home.jpg!)
       * ===================================================================== */}
      <aside className="rail-sticky rail-end" aria-label={ar ? 'الرائج والفعاليات والاقتراحات' : 'Trending, Events & Suggestions'}>
        {/* CARD 1: الموضوعات الرائجة */}
        <section className="card hm-widget-card">
          <div className="hm-widget-head">
            <TrendUpIcon size={18} className="hm-ico-red" />
            <h3>{ar ? 'الموضوعات الرائجة' : 'Trending Topics'}</h3>
          </div>

          {railLoading ? (
            <ListRowSkeleton rows={3} />
          ) : miniTrending.length > 0 ? (
            <div className="stack" style={{ gap: '0.6rem' }}>
              {miniTrending.map((tr) => {
                const snippet = (tr.bodyText ?? tr.author.fullName).slice(0, 32);
                return (
                  <button
                    key={tr.id}
                    type="button"
                    className="hm-trend-row"
                    onClick={() => onSearchTopic((tr.bodyText ?? tr.author.fullName).split(/\s+/).slice(0, 2).join(' '))}
                  >
                    <div className="hm-trend-info">
                      <div className="hm-trend-title">{snippet}</div>
                      <div className="hm-trend-meta">
                        <span className="hm-red-dot" />
                        <span>
                          {ar ? `${tr.uniqueAccountsScore}+ تفاعل فريد` : `${tr.uniqueAccountsScore}+ unique`}
                        </span>
                      </div>
                    </div>
                    <div className="hm-trend-thumb">
                      <Avatar name={tr.author.fullName} size="sm" />
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="stack" style={{ gap: '0.55rem' }}>
              {[
                { q: 'صنعاء', title: ar ? 'صنعاء الجميلة' : 'Beautiful Sanaa', sub: ar ? 'استكشاف المنشورات' : 'Explore posts', tone: '#9C1332' },
                { q: 'اليمن', title: ar ? 'التراث اليمني' : 'Yemeni Heritage', sub: ar ? 'استكشاف المجتمع' : 'Explore heritage', tone: '#A8641E' },
                { q: 'تقنية', title: ar ? 'تقنية وابتكار' : 'Tech & Innovation', sub: ar ? 'مطوّرو اليمن' : 'Yemen Tech', tone: '#1E5B7A' },
              ].map((topic) => (
                <button
                  key={topic.q}
                  type="button"
                  className="hm-trend-row"
                  onClick={() => onSearchTopic(topic.q)}
                >
                  <div className="hm-trend-info">
                    <div className="hm-trend-title">{topic.title}</div>
                    <div className="hm-trend-meta">
                      <span className="hm-red-dot" />
                      <span>{topic.sub}</span>
                    </div>
                  </div>
                  <div className="hm-trend-thumb" style={{ backgroundColor: topic.tone, color: '#fff', fontWeight: 800 }}>
                    #
                  </div>
                </button>
              ))}
            </div>
          )}

          <button type="button" className="hm-widget-more" onClick={() => onNavigateTab('explore')}>
            {ar ? 'عرض المزيد' : 'See more'}
          </button>
        </section>

        {/* CARD 2: الفعاليات القادمة */}
        <section className="card hm-widget-card">
          <div className="hm-widget-head">
            <CalendarIcon size={18} className="hm-ico-red" />
            <h3>{ar ? 'الفعاليات القادمة' : 'Upcoming Events'}</h3>
          </div>

          {upcomingEvents.length === 0 ? (
            <p className="ds-rail-empty">{ar ? 'لا توجد فعاليات قادمة بعد — أضف أول فعالية.' : 'No upcoming events yet.'}</p>
          ) : (
            <div className="stack" style={{ gap: '0.7rem' }}>
              {upcomingEvents.map((ev) => {
                const dm = formatEventDayMonth(ev.startsAt, lang);
                return (
                  <button
                    key={ev.id}
                    type="button"
                    className="hm-event-mini"
                    onClick={() => onNavigateTab('events')}
                  >
                    <div className="hm-date-box sm">
                      <span className="hm-date-day">{dm.day}</span>
                      <span className="hm-date-month">{dm.month}</span>
                    </div>
                    <div style={{ flex: 1, minWidth: 0, textAlign: 'start' }}>
                      <div className="hm-trend-title">{ev.title}</div>
                      <div style={{ fontSize: '0.74rem', color: 'var(--yamna-text-secondary)' }}>
                        {ev.locationText}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          <button type="button" className="hm-widget-more" onClick={() => onNavigateTab('events')}>
            {ar ? 'عرض المزيد' : 'See more'}
          </button>
        </section>

        {/* CARD 3: اقتراحات أصدقاء */}
        <section className="card hm-widget-card">
          <div className="hm-widget-head">
            <UsersIcon size={18} />
            <h3>{ar ? 'اقتراحات أصدقاء' : 'Friend Suggestions'}</h3>
          </div>

          {railLoading ? (
            <ListRowSkeleton rows={3} />
          ) : visibleSuggestions.length === 0 ? (
            <p className="ds-rail-empty">{ar ? 'لا توجد اقتراحات جديدة حاليًا.' : 'No new suggestions right now.'}</p>
          ) : (
            <div className="stack" style={{ gap: '0.65rem' }}>
              {visibleSuggestions.map((m) => (
                <div key={m.id} className="hm-suggest-row">
                  <button
                    type="button"
                    className="ds-person-link"
                    style={{ flex: 1 }}
                    onClick={() => onInspectProfile(m.username)}
                  >
                    <Avatar name={m.fullName} mediaId={m.avatarMediaId} token={token} size="sm" />
                    <div style={{ minWidth: 0, textAlign: 'start' }}>
                      <div className="hm-trend-title">{m.fullName}</div>
                      <div className="mono" style={{ fontSize: '0.72rem', color: 'var(--yamna-text-secondary)' }}>
                        @{m.username}
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    className="hm-btn-add"
                    disabled={busy || Boolean(sentRequests[m.id])}
                    onClick={() => void onSendFriendRequest(m.id)}
                  >
                    {sentRequests[m.id] ? (ar ? 'أُرسل ✓' : 'Sent') : ar ? 'إضافة' : 'Add'}
                  </button>
                  <button
                    type="button"
                    className="hm-dismiss-x"
                    aria-label={ar ? 'إخفاء' : 'Dismiss'}
                    onClick={() => setDismissedSuggestions((prev) => ({ ...prev, [m.id]: true }))}
                  >
                    <XIcon size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <button type="button" className="hm-widget-more" onClick={() => onNavigateTab('social')}>
            {ar ? 'عرض المزيد' : 'See more'}
          </button>
        </section>

        {/* CARD 4: جهات الاتصال (Click to open Direct Chat!) */}
        <section className="card hm-widget-card">
          <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.65rem' }}>
            <h3 style={{ margin: 0, fontSize: '0.94rem' }}>{ar ? 'جهات الاتصال' : 'Contacts'}</h3>
            <button
              type="button"
              className="fb-link-btn"
              style={{ fontSize: '0.78rem', padding: 0, minHeight: 'auto' }}
              onClick={() => onNavigateTab('messages')}
            >
              {ar ? 'عرض الكل' : 'See all'}
            </button>
          </div>

          {members.length === 0 ? (
            <p className="ds-rail-empty">{ar ? 'لا توجد جهات اتصال بعد.' : 'No contacts yet.'}</p>
          ) : (
            <div className="hm-active-friends-row">
              {activeContacts.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className="hm-active-friend-item"
                  onClick={() => onOpenChatWith({ id: m.id, username: m.username, fullName: m.fullName, avatarMediaId: m.avatarMediaId })}
                  title={ar ? `مراسلة ${m.fullName}` : `Message ${m.fullName}`}
                >
                  <Avatar name={m.fullName} mediaId={m.avatarMediaId} token={token} size="md" online={isUserOnline(m.id)} />
                  <span className="hm-active-friend-name">{m.fullName.split(' ')[0]}</span>
                </button>
              ))}
            </div>
          )}
        </section>
      </aside>
    </div>
  );
}
