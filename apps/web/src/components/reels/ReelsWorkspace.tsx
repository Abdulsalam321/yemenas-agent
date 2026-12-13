'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest, YamnaApiError } from '../../lib/api';
import { formatCompactCount, formatRelativeTime } from '../../lib/format';
import { Lang } from '../../lib/i18n';
import {
  applyOptimisticReelLike,
  applyOptimisticReelSave,
  isAbortLikeError,
} from '../../lib/query-client';
import { queryKeys } from '../../lib/query-keys';
import { isPlainLeftClick, profileHref } from '../../lib/routes';
import { shareFullVideoFile } from '../../lib/share-video';
import {
  AlertTriangleIcon,
  BookmarkIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CommentIcon,
  DownloadIcon,
  EditIcon,
  EyeIcon,
  GlobeIcon,
  HeartIcon,
  LockIcon,
  MessageCircleIcon,
  MusicNoteIcon,
  PlusIcon,
  ReelsIcon,
  SendIcon,
  ShareIcon,
  ThumbUpIcon,
  TrashIcon,
  UserCheckIcon,
  UserPlusIcon,
  UsersIcon,
  VerifiedBlueBadge,
  XIcon,
} from '../Icons';
import { useRealtime } from '../RealtimeProvider';
import { useReportContent } from '../../features/reports/ReportProvider';
import { Avatar } from '../ui/Avatar';
import { EmptyState } from '../ui/EmptyState';
import { FacebookCommentsSection } from '../ui/FacebookCommentsSection';
import type { CommentItemDto } from '../ui/PostCard';
import type { ReactionType } from '../ui/ReactionBar';
import { ReelCreatorModal } from './ReelCreatorModal';
import { ReelVideoPlayer } from './ReelVideoPlayer';
import {
  formatVideoClock,
  REEL_REACTION_META,
  REEL_REACTIONS_LIST,
  ReelAudience,
  ReelCommentDto,
  ReelDto,
  ReelReactionType,
} from './types';

export interface ReelsWorkspaceProps {
  lang: Lang;
  token: string;
  initialReelId?: string | null;
  currentUser: {
    id: string;
    fullName: string;
    username: string;
    avatarMediaId?: string | null;
    accountVisibility: string;
  };
  onInspectProfile: (username: string) => void;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

type ReelsFilter = 'discover' | 'following' | 'saved' | 'drafts';

interface FriendMini {
  id: string;
  username: string;
  fullName: string;
  avatarMediaId?: string | null;
}

export function ReelsWorkspace({
  lang,
  token,
  initialReelId,
  currentUser,
  onInspectProfile,
  onFeedback,
}: ReelsWorkspaceProps) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const { joinRoom, leaveRoom } = useRealtime();
  const { openReport } = useReportContent();

  const [filter, setFilter] = useState<ReelsFilter>('discover');
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [activeAudio, setActiveAudio] = useState<string | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const [busyAction, setBusyAction] = useState(false);

  // Playback session controls (shared across Reels stream)
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [autoAdvance, setAutoAdvance] = useState(false);

  // Companion panel tab on 768px-1359px laptops (Comments vs Up-Next Queue)
  const [panelTab, setPanelTab] = useState<'comments' | 'queue'>('comments');
  const [reactTrayOpen, setReactTrayOpen] = useState(false);

  // Modals & Drawers
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [mobileCommentsOpen, setMobileCommentsOpen] = useState(false);
  const [shareModalReel, setShareModalReel] = useState<ReelDto | null>(null);
  const [shareCaption, setShareCaption] = useState('');
  const [sentToFriendIds, setSentToFriendIds] = useState<Record<string, boolean>>({});
  const [editModalReel, setEditModalReel] = useState<ReelDto | null>(null);
  const [editCaption, setEditCaption] = useState('');
  const [editHashtags, setEditHashtags] = useState('');
  const [editAudioTitle, setEditAudioTitle] = useState('');
  const [editAudience, setEditAudience] = useState<ReelAudience>('public');
  const [expandedCaption, setExpandedCaption] = useState(false);

  // Touch swipe & Wheel throttle refs
  const touchStartYRef = useRef<number | null>(null);
  const wheelLockRef = useRef<number>(0);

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

  // --- TanStack Query: Reels Feed + Active Reel Comments + Friends (for Share) ---

  const reelsKey = queryKeys.reels.feed(filter, activeTag, activeAudio);

  const reelsQuery = useQuery<ReelDto[]>({
    queryKey: reelsKey,
    enabled: Boolean(token),
    queryFn: async ({ signal }) => {
      let endpoint = '/reels/feed?limit=25';
      if (filter === 'drafts') {
        endpoint = '/reels/drafts';
      } else {
        if (filter === 'saved') endpoint += '&savedOnly=true';
        if (filter === 'following') endpoint += '&followingOnly=true';
        if (activeTag) endpoint += `&tag=${encodeURIComponent(activeTag)}`;
        if (activeAudio) endpoint += `&audio=${encodeURIComponent(activeAudio)}`;
      }
      const res = await apiRequest<ReelDto[]>(endpoint, { token, lang, signal });
      return res.data;
    },
  });

  const shareFriendsQuery = useQuery<FriendMini[]>({
    queryKey: queryKeys.profiles.friends(currentUser.username),
    enabled: Boolean(token && shareModalReel),
    staleTime: 45_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<FriendMini[]>(
        `/profiles/${encodeURIComponent(currentUser.username)}/friends`,
        { token, lang, signal },
      );
      return res.data;
    },
  });

  useEffect(() => {
    if (reelsQuery.error) handleErr(reelsQuery.error);
  }, [reelsQuery.error, handleErr]);

  const reels = reelsQuery.data ?? [];
  const loading = reelsQuery.isPending;

  const deepLinkAppliedRef = useRef<string | null>(null);

  useEffect(() => {
    setActiveIdx(0);
    deepLinkAppliedRef.current = null;
  }, [filter, activeTag, activeAudio]);

  useEffect(() => {
    if (initialReelId && reels.length > 0 && deepLinkAppliedRef.current !== initialReelId) {
      const idx = reels.findIndex((r) => r.id === initialReelId);
      if (idx >= 0) {
        setActiveIdx(idx);
      }
      deepLinkAppliedRef.current = initialReelId;
    }
  }, [initialReelId, reels]);

  const activeReel: ReelDto | null = reels[activeIdx] ?? null;

  // Canonical URL Sync as user scrolls/arrows across Reels (Facebook Reels pattern!)
  useEffect(() => {
    if (!activeReel || typeof window === 'undefined') return;
    if (!window.location.pathname.startsWith('/reels')) return;
    const canonical = `/reels/${encodeURIComponent(activeReel.id)}`;
    if (window.location.pathname !== canonical) {
      window.history.replaceState(null, '', canonical);
    }
  }, [activeReel?.id]);

  // Authenticated real-time subscription for currently viewed published reel
  useEffect(() => {
    if (!activeReel || activeReel.status !== 'published') return;
    const room = `reel:${activeReel.id}`;
    void joinRoom(room);
    return () => {
      void leaveRoom(room);
    };
  }, [activeReel?.id, activeReel?.status, joinRoom, leaveRoom]);

  const commentsQuery = useQuery<ReelCommentDto[]>({
    queryKey: queryKeys.reels.comments(activeReel?.id ?? '__none__'),
    enabled: Boolean(token && activeReel && activeReel.status === 'published'),
    staleTime: 20_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<ReelCommentDto[]>(`/reels/${activeReel!.id}/comments`, {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  useEffect(() => {
    if (commentsQuery.error) handleErr(commentsQuery.error);
  }, [commentsQuery.error, handleErr]);

  const commentsLoading = commentsQuery.isPending && Boolean(activeReel && activeReel.status === 'published');

  useEffect(() => {
    setExpandedCaption(false);
    setReactTrayOpen(false);
  }, [activeReel?.id, activeReel?.status]);

  const loadCommentsFor = useCallback(
    async (reelId: string) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.reels.comments(reelId) });
    },
    [queryClient],
  );

  const goNext = useCallback(() => {
    setActiveIdx((idx) => (idx + 1 < reels.length ? idx + 1 : idx));
  }, [reels.length]);

  const goPrev = useCallback(() => {
    setActiveIdx((idx) => (idx > 0 ? idx - 1 : 0));
  }, []);

  // Desktop Keyboard Navigation (ArrowDown / ArrowUp / M to Mute)
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (creatorOpen || shareModalReel || editModalReel) return;
      const tagName = (ev.target as HTMLElement | null)?.tagName;
      if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') return;
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        goNext();
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        goPrev();
      } else if (ev.key === 'm' || ev.key === 'M') {
        setMuted((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [creatorOpen, shareModalReel, editModalReel, goNext, goPrev]);

  const handleStageWheel = (e: React.WheelEvent) => {
    if (Math.abs(e.deltaY) < 28) return;
    const now = Date.now();
    if (now - wheelLockRef.current < 420) return;
    wheelLockRef.current = now;
    if (e.deltaY > 0) goNext();
    else goPrev();
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartYRef.current === null) return;
    const endY = e.changedTouches[0]?.clientY ?? touchStartYRef.current;
    const delta = touchStartYRef.current - endY;
    touchStartYRef.current = null;
    if (Math.abs(delta) < 52) return;
    if (delta > 0) goNext();
    else goPrev();
  };

  // --- Real Backend Interaction Handlers ---

  const updateReelsCache = useCallback(
    (updater: (prev: ReelDto[]) => ReelDto[]) => {
      queryClient.setQueryData<ReelDto[]>(reelsKey, (prev) => updater(prev ?? []));
    },
    [queryClient, reelsKey],
  );

  const patchLocalReel = useCallback(
    (reelId: string, updater: (r: ReelDto) => ReelDto) => {
      updateReelsCache((prev) => prev.map((r) => (r.id === reelId ? updater(r) : r)));
    },
    [updateReelsCache],
  );

  const toggleLikeMutation = useMutation({
    mutationFn: ({ reelId, reactionType }: { reelId: string; reactionType: ReelReactionType }) =>
      apiRequest<{ liked: boolean; reactionType: ReelReactionType | null; likesCount: number }>(
        `/reels/${reelId}/like`,
        {
          method: 'POST',
          token,
          lang,
          body: { reactionType },
        },
      ),
    onMutate: async ({ reelId, reactionType }) => {
      await queryClient.cancelQueries({ queryKey: reelsKey });
      const prev = queryClient.getQueryData<ReelDto[]>(reelsKey);
      queryClient.setQueryData<ReelDto[]>(reelsKey, (list) => {
        if (!list) return list;
        return list.map((r) => {
          if (r.id !== reelId) return r;
          const current = r.viewerReaction ?? (r.viewerHasLiked ? 'like' : null);
          if (current === reactionType) {
            return { ...r, viewerHasLiked: false, viewerReaction: null, likesCount: Math.max(0, r.likesCount - 1) };
          }
          if (current) {
            return { ...r, viewerHasLiked: true, viewerReaction: reactionType };
          }
          return { ...r, viewerHasLiked: true, viewerReaction: reactionType, likesCount: r.likesCount + 1 };
        });
      });
      return { prev };
    },
    onSuccess: (res, { reelId }) => {
      patchLocalReel(reelId, (r) => ({
        ...r,
        viewerHasLiked: res.data.liked,
        viewerReaction: res.data.reactionType,
        likesCount: res.data.likesCount,
      }));
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(reelsKey, ctx.prev);
      handleErr(err);
    },
  });

  const toggleSaveMutation = useMutation({
    mutationFn: (reelId: string) =>
      apiRequest<{ saved: boolean; savesCount: number }>(`/reels/${reelId}/save`, {
        method: 'POST',
        token,
        lang,
      }),
    onMutate: async (reelId) => {
      await queryClient.cancelQueries({ queryKey: reelsKey });
      const prev = queryClient.getQueryData<ReelDto[]>(reelsKey);
      queryClient.setQueryData<ReelDto[]>(reelsKey, applyOptimisticReelSave(prev, reelId));
      return { prev };
    },
    onSuccess: (res, reelId) => {
      patchLocalReel(reelId, (r) => ({
        ...r,
        viewerHasSaved: res.data.saved,
        savesCount: res.data.savesCount,
      }));
      void queryClient.invalidateQueries({ queryKey: queryKeys.reels.feed('saved', null) });
      onFeedback(
        'success',
        res.data.saved
          ? ar
            ? 'تم حفظ الريلز في محفوظاتك.'
            : 'Saved to your Reels.'
          : ar
            ? 'تمت الإزالة من المحفوظات.'
            : 'Removed from saved.',
      );
    },
    onError: (err, _reelId, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(reelsKey, ctx.prev);
      handleErr(err);
    },
  });

  const onReactReel = async (reel: ReelDto, reactionType: ReelReactionType) => {
    if (toggleLikeMutation.isPending || reel.status !== 'published') return;
    setReactTrayOpen(false);
    await toggleLikeMutation.mutateAsync({ reelId: reel.id, reactionType }).catch(() => undefined);
  };

  const onDoubleTapLike = (reel: ReelDto) => {
    if (reel.status !== 'published') return;
    if (!reel.viewerHasLiked) {
      void toggleLikeMutation.mutateAsync({ reelId: reel.id, reactionType: 'love' }).catch(() => undefined);
    }
  };

  const onToggleSave = async (reel: ReelDto) => {
    if (toggleSaveMutation.isPending || reel.status !== 'published') return;
    await toggleSaveMutation.mutateAsync(reel.id).catch(() => undefined);
  };

  const onFollowAuthor = async (reel: ReelDto) => {
    if (reel.author.isSelf || busyAction) return;
    setBusyAction(true);
    try {
      const isFollowing = reel.author.viewerFollowStatus === 'active' || reel.author.viewerFollowStatus === 'pending';
      if (isFollowing) {
        await apiRequest(`/follows/${reel.author.id}`, { method: 'DELETE', token, lang });
        updateReelsCache((prev) =>
          prev.map((r) =>
            r.author.id === reel.author.id ? { ...r, author: { ...r.author, viewerFollowStatus: 'none' } } : r,
          ),
        );
        onFeedback('success', ar ? 'تم إلغاء المتابعة.' : 'Unfollowed creator.');
      } else {
        const res = await apiRequest<{ status: 'active' | 'pending' }>(`/follows/${reel.author.id}`, {
          method: 'POST',
          token,
          lang,
        });
        updateReelsCache((prev) =>
          prev.map((r) =>
            r.author.id === reel.author.id
              ? { ...r, author: { ...r.author, viewerFollowStatus: res.data.status } }
              : r,
          ),
        );
        onFeedback(
          'success',
          res.data.status === 'pending'
            ? ar
              ? 'تم إرسال طلب متابعة للحساب الخاص.'
              : 'Follow request sent.'
            : ar
              ? `أصبحت تتابع ${reel.author.fullName}.`
              : `Now following ${reel.author.fullName}.`,
        );
      }
    } catch (err) {
      handleErr(err);
    } finally {
      setBusyAction(false);
    }
  };

  const onTelemetry = useCallback(
    (reelId: string, signal: { watchSeconds: number; completed: boolean; isReplay: boolean }) => {
      void apiRequest<{ viewsCount: number; replaysCount: number }>(`/reels/${reelId}/view`, {
        method: 'POST',
        token,
        lang,
        body: signal,
      })
        .then((res) => {
          patchLocalReel(reelId, (r) => ({
            ...r,
            viewsCount: res.data.viewsCount,
            replaysCount: res.data.replaysCount,
          }));
        })
        .catch(() => undefined);
    },
    [token, lang, patchLocalReel],
  );

  const onAddReelComment = async (reelId: string, text: string, parentCommentId?: string) => {
    if (!text.trim() || busyAction) return;
    setBusyAction(true);
    try {
      await apiRequest(`/reels/${reelId}/comments`, {
        method: 'POST',
        token,
        lang,
        body: {
          commentText: text.trim(),
          ...(parentCommentId ? { parentCommentId } : {}),
        },
      });
      await loadCommentsFor(reelId);
      patchLocalReel(reelId, (r) => ({ ...r, commentsCount: r.commentsCount + 1 }));
    } catch (err) {
      handleErr(err);
    } finally {
      setBusyAction(false);
    }
  };

  const onEditReelComment = async (reelId: string, commentId: string, text: string) => {
    if (!text.trim()) return;
    try {
      await apiRequest(`/reels/comments/${commentId}`, {
        method: 'PATCH',
        token,
        lang,
        body: { commentText: text.trim() },
      });
      await loadCommentsFor(reelId);
    } catch (err) {
      handleErr(err);
    }
  };

  const onReactReelComment = async (
    reelId: string,
    commentId: string,
    reactionType: ReactionType = 'like',
  ) => {
    try {
      await apiRequest(`/reels/comments/${commentId}/like`, {
        method: 'POST',
        token,
        lang,
        body: { reactionType },
      });
      await loadCommentsFor(reelId);
    } catch (err) {
      handleErr(err);
    }
  };

  const onDeleteReelComment = async (reelId: string, commentId: string) => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      await apiRequest(`/reels/comments/${commentId}`, { method: 'DELETE', token, lang });
      await loadCommentsFor(reelId);
      patchLocalReel(reelId, (r) => ({ ...r, commentsCount: Math.max(0, r.commentsCount - 1) }));
    } catch (err) {
      handleErr(err);
    } finally {
      setBusyAction(false);
    }
  };

  const onSendReelToFriend = async (friend: FriendMini) => {
    if (!shareModalReel || busyAction) return;
    setBusyAction(true);
    try {
      const reelUrl = `${window.location.origin}/reels/${encodeURIComponent(shareModalReel.id)}`;
      const msgBody = `🎬 شاهد هذا الريلز من ${shareModalReel.author.fullName}${shareModalReel.caption ? `:\n"${shareModalReel.caption.slice(0, 100)}"` : ''}\n${reelUrl}`;
      await apiRequest(`/messages/${friend.id}`, {
        method: 'POST',
        token,
        lang,
        body: { bodyText: msgBody },
      });
      await apiRequest(`/reels/${shareModalReel.id}/share`, {
        method: 'POST',
        token,
        lang,
        body: { crossPostToFeed: false },
      }).catch(() => undefined);
      setSentToFriendIds((prev) => ({ ...prev, [friend.id]: true }));
      patchLocalReel(shareModalReel.id, (r) => ({ ...r, sharesCount: r.sharesCount + 1 }));
      onFeedback('success', ar ? `تم إرسال الريلز إلى ${friend.fullName} ✓` : `Sent Reel to ${friend.fullName} ✓`);
    } catch (err) {
      handleErr(err);
    } finally {
      setBusyAction(false);
    }
  };

  const onConfirmShare = async (crossPost: boolean) => {
    if (!shareModalReel || busyAction) return;
    setBusyAction(true);
    try {
      const res = await apiRequest<{ sharesCount: number }>(`/reels/${shareModalReel.id}/share`, {
        method: 'POST',
        token,
        lang,
        body: { crossPostToFeed: crossPost, ...(shareCaption.trim() ? { caption: shareCaption.trim() } : {}) },
      });
      patchLocalReel(shareModalReel.id, (r) => ({ ...r, sharesCount: res.data.sharesCount }));
      if (crossPost) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.feed.all });
        void queryClient.invalidateQueries({ queryKey: ['profiles', 'posts'] });
      }
      if (!crossPost && navigator.clipboard) {
        await navigator.clipboard
          .writeText(`${window.location.origin}/reels/${encodeURIComponent(shareModalReel.id)}`)
          .catch(() => undefined);
      }
      onFeedback(
        'success',
        crossPost
          ? ar
            ? 'تمت مشاركة الفيديو بالكامل كمنشور في موجزك العام!'
            : 'Full Reel video shared to your feed!'
          : ar
            ? 'تم نسخ رابط الريلز المباشر وتسجيل المشاركة.'
            : 'Direct Reel link copied!',
      );
      setShareModalReel(null);
      setShareCaption('');
      setSentToFriendIds({});
    } catch (err) {
      handleErr(err);
    } finally {
      setBusyAction(false);
    }
  };

  const onShareFullVideoExternally = async () => {
    if (!shareModalReel || busyAction) return;
    setBusyAction(true);
    try {
      const outcome = await shareFullVideoFile({
        mediaId: shareModalReel.videoMediaId,
        token,
        title: ar ? `ريلز من ${shareModalReel.author.fullName}` : `Reel by ${shareModalReel.author.fullName}`,
        text:
          shareModalReel.caption?.trim() ||
          (ar ? `شاهد هذا الريلز على يمنا (@${shareModalReel.author.username})` : `Watch this Reel on YAMNA (@${shareModalReel.author.username})`),
      });
      if (outcome !== 'cancelled') {
        const res = await apiRequest<{ sharesCount: number }>(`/reels/${shareModalReel.id}/share`, {
          method: 'POST',
          token,
          lang,
          body: { crossPostToFeed: false },
        }).catch(() => null);
        if (res) {
          patchLocalReel(shareModalReel.id, (r) => ({ ...r, sharesCount: res.data.sharesCount }));
        }
        onFeedback(
          'success',
          outcome === 'shared'
            ? ar
              ? 'تمت مشاركة ملف الفيديو بالكامل بنجاح!'
              : 'Full video file shared!'
            : ar
              ? 'تم تجهيز وتنزيل ملف الفيديو بالكامل للمشاركة!'
              : 'Full video file downloaded and ready to share!',
        );
        setShareModalReel(null);
      }
    } catch (err) {
      handleErr(err);
    } finally {
      setBusyAction(false);
    }
  };

  const openEditModal = (reel: ReelDto) => {
    setEditModalReel(reel);
    setEditCaption(reel.caption ?? '');
    setEditHashtags(reel.hashtags.map((t) => `#${t}`).join(' '));
    setEditAudioTitle(reel.audioTitle);
    setEditAudience(reel.audience);
  };

  const onSaveEditReel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editModalReel || busyAction) return;
    setBusyAction(true);
    try {
      const tags = Array.from(
        new Set(
          editHashtags
            .split(/[\s,،]+/)
            .map((s) => s.trim().replace(/^#+/, ''))
            .filter(Boolean),
        ),
      ).slice(0, 15);
      const res = await apiRequest<ReelDto>(`/reels/${editModalReel.id}`, {
        method: 'PATCH',
        token,
        lang,
        body: {
          caption: editCaption.trim() || null,
          hashtags: tags,
          audioTitle: editAudioTitle.trim() || null,
          audience: editAudience,
        },
      });
      patchLocalReel(editModalReel.id, () => res.data);
      setEditModalReel(null);
      onFeedback('success', ar ? 'تم تحديث بيانات الريلز بنجاح.' : 'Reel updated.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusyAction(false);
    }
  };

  const onPublishDraft = async (reel: ReelDto) => {
    setBusyAction(true);
    try {
      await apiRequest(`/reels/${reel.id}`, {
        method: 'PATCH',
        token,
        lang,
        body: { status: 'published' },
      });
      onFeedback('success', ar ? 'تم نشر المسودة بنجاح!' : 'Draft published!');
      void queryClient.invalidateQueries({ queryKey: queryKeys.reels.all });
      setFilter('discover');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusyAction(false);
    }
  };

  const onDeleteReel = async (reel: ReelDto) => {
    setBusyAction(true);
    try {
      await apiRequest(`/reels/${reel.id}`, { method: 'DELETE', token, lang });
      updateReelsCache((prev) => {
        const next = prev.filter((r) => r.id !== reel.id);
        setActiveIdx((i) => Math.min(i, Math.max(0, next.length - 1)));
        return next;
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.reels.all });
      onFeedback('success', ar ? 'تم حذف الريلز.' : 'Reel deleted.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusyAction(false);
    }
  };

  const trendingTags = Array.from(new Set(reels.flatMap((r) => r.hashtags))).slice(0, 8);
  const activeComments = activeReel ? (commentsQuery.data ?? []) : [];
  const activeReactionKey: ReelReactionType | null = activeReel
    ? activeReel.viewerReaction ?? (activeReel.viewerHasLiked ? 'like' : null)
    : null;
  const activeReactionMeta = activeReactionKey ? REEL_REACTION_META[activeReactionKey] : null;

  const renderQueueItems = () => (
    <div className="stack" style={{ gap: '0.45rem' }}>
      {reels.slice(0, 12).map((r, idx) => (
        <button
          key={r.id}
          type="button"
          className={`rl-queue-item ${idx === activeIdx ? 'active' : ''}`}
          onClick={() => {
            setActiveIdx(idx);
            setPanelTab('comments');
          }}
        >
          <Avatar name={r.author.fullName} mediaId={r.author.avatarMediaId} token={token} size="sm" />
          <div style={{ flex: 1, minWidth: 0, textAlign: 'start' }}>
            <div className="hm-trend-title" dir="auto">
              {r.caption || r.author.fullName}
            </div>
            <div className="hm-trend-meta">
              <span dir="auto">{r.author.fullName}</span>
              <span>·</span>
              <span className="mono">{formatVideoClock(r.durationSeconds)}</span>
              <span>·</span>
              <span>{formatCompactCount(r.viewsCount, lang)} 👁</span>
            </div>
          </div>
          {idx === activeIdx && <span className="rl-now-playing">{ar ? 'الآن' : 'Now'}</span>}
        </button>
      ))}
    </div>
  );

  const mapReelCommentToItem = (c: ReelCommentDto): CommentItemDto => ({
    id: c.id,
    postId: c.reelId,
    parentCommentId: c.parentCommentId,
    author: c.author,
    commentText: c.commentText,
    isEdited: Boolean(c.isEdited),
    reactionsCount: c.likesCount ?? 0,
    reactionBreakdown: c.reactionBreakdown,
    viewerReaction: c.viewerReaction ?? (c.viewerHasLiked ? 'like' : null),
    canEdit: c.canEdit ?? c.author.id === currentUser.id,
    canDelete: c.canDelete,
    createdAt: c.createdAt,
    replies: (c.replies ?? []).map(mapReelCommentToItem),
  });

  const renderCommentsSection = () => {
    if (!activeReel) return null;
    const mappedComments = activeComments.map(mapReelCommentToItem);
    return (
      <div className="rl-comments-box" data-reels-fb-comments="true">
        <FacebookCommentsSection
          postId={activeReel.id}
          postAuthorId={activeReel.author.id}
          commentsCount={activeReel.commentsCount}
          comments={mappedComments}
          commentsOpen
          lang={lang}
          token={token}
          currentUser={currentUser}
          busy={busyAction}
          loading={commentsLoading}
          allowCompose={activeReel.status === 'published'}
          compactLayout
          reportTargetType="reel_comment"
          composerPlaceholder={ar ? 'أضف تعليقًا على الريلز...' : 'Add a comment...'}
          onToggleComments={() => undefined}
          onInspectAuthor={onInspectProfile}
          onAddComment={onAddReelComment}
          onEditComment={onEditReelComment}
          onDeleteComment={(rid, cid) => void onDeleteReelComment(rid, cid)}
          onReactComment={(rid, cid, type) => void onReactReelComment(rid, cid, type)}
        />
      </div>
    );
  };

  return (
    <div className="rl-workspace-root">
      <h1 className="sr-only">{ar ? 'ريلز يمنا — الفيديوهات القصيرة' : 'YAMNA Reels'}</h1>

      {/* Facebook-Exact Discovery Toolbar (For You / Following / Saved / Drafts + Create Reel) */}
      <div className="rl-toolbar">
        <div className="rl-filter-pills" role="tablist" aria-label={ar ? 'تصفية الريلز' : 'Reels feed filters'}>
          {(
            [
              { id: 'discover', label: ar ? 'لك' : 'For You' },
              { id: 'following', label: ar ? 'أتابعهم' : 'Following' },
              { id: 'saved', label: ar ? 'المحفوظات' : 'Saved' },
              { id: 'drafts', label: ar ? 'مسوداتي' : 'Drafts' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={filter === f.id}
              className={`ds-filter-chip ${filter === f.id ? 'active' : ''}`}
              onClick={() => {
                setActiveTag(null);
                setActiveAudio(null);
                setFilter(f.id);
              }}
            >
              {f.label}
            </button>
          ))}
          {activeTag && (
            <button type="button" className="ds-filter-chip active" onClick={() => setActiveTag(null)}>
              <span dir="auto">#{activeTag}</span>
              <XIcon size={12} />
            </button>
          )}
          {activeAudio && (
            <button type="button" className="ds-filter-chip active" onClick={() => setActiveAudio(null)}>
              <MusicNoteIcon size={12} />
              <span dir="auto" style={{ maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {activeAudio}
              </span>
              <XIcon size={12} />
            </button>
          )}
        </div>

        <button
          type="button"
          className="btn btn-primary btn-sm rl-create-cta"
          data-open-reel-creator="true"
          onClick={() => setCreatorOpen(true)}
        >
          <PlusIcon size={15} />
          <span>{ar ? 'إنشاء ريلز' : 'Create Reel'}</span>
        </button>
      </div>

      {/* Main Responsive Stage */}
      {loading ? (
        <div className="rl-empty-card card">
          <span className="rl-spinner dark" />
          <p className="ds-rail-empty">{ar ? 'جارٍ تحميل الريلز...' : 'Loading Reels...'}</p>
        </div>
      ) : !activeReel ? (
        <div className="card">
          <EmptyState
            icon={<ReelsIcon size={28} />}
            title={
              filter === 'following'
                ? ar
                  ? 'لا توجد ريلز من الحسابات التي تتابعها بعد'
                  : 'No Reels from followed creators yet'
                : filter === 'drafts'
                  ? ar
                    ? 'لا توجد مسودات ريلز بعد'
                    : 'No Reel Drafts'
                  : filter === 'saved'
                    ? ar
                      ? 'لم تحفظ أي ريلز بعد'
                      : 'No Saved Reels'
                    : ar
                      ? 'لا توجد فيديوهات ريلز متاحة حاليًا'
                      : 'No Reels Yet'
            }
            description={
              filter === 'following'
                ? ar
                  ? 'تابع صناع المحتوى في تبويب «لك» لتظهر مقاطعهم هنا فور نشرها.'
                  : 'Follow creators in For You to see their Reels here.'
                : ar
                  ? 'ابدأ بنشر أول فيديو ريلز قصير (حتى 3 دقائق) ليظهر هنا ويتفاعل معه مجتمع يمنا.'
                  : 'Publish your first short video Reel (up to 3 minutes) to kick off discovery.'
            }
            action={
              filter === 'following' ? (
                <button type="button" className="btn btn-primary" onClick={() => setFilter('discover')}>
                  {ar ? 'تصفح تبويب «لك»' : 'Browse For You'}
                </button>
              ) : (
                <button type="button" className="btn btn-primary" onClick={() => setCreatorOpen(true)}>
                  <PlusIcon size={16} />
                  <span>{ar ? 'إنشاء أول ريلز' : 'Create First Reel'}</span>
                </button>
              )
            }
          />
        </div>
      ) : (
        <div className="rl-studio-grid">
          {/* ==============================================================
           * ZONE 1 (CENTER): 9:16 VERTICAL PLAYER + DOUBLE-TAP LIKE + SWIPE
           * ============================================================== */}
          <div
            className="rl-stage-column"
            onWheel={handleStageWheel}
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
          >
            <div className="rl-phone-frame">
              <ReelVideoPlayer
                key={activeReel.id}
                mediaId={activeReel.videoMediaId}
                coverMediaId={activeReel.coverMediaId}
                token={token}
                lang={lang}
                aspectRatio={activeReel.aspectRatio}
                durationSeconds={activeReel.durationSeconds}
                isActive={true}
                shouldPreload={true}
                muted={muted}
                playbackRate={playbackRate}
                autoAdvance={autoAdvance}
                onToggleMute={() => setMuted((v) => !v)}
                onCyclePlaybackRate={setPlaybackRate}
                onToggleAutoAdvance={() => setAutoAdvance((v) => !v)}
                onAutoAdvanceNext={goNext}
                onDoubleTapLike={() => onDoubleTapLike(activeReel)}
                onTelemetry={(sig) => onTelemetry(activeReel.id, sig)}
              />

              {/* Intelligent Background Preload of ONLY Next Adjacent Reel */}
              {reels[activeIdx + 1] && (
                <div style={{ display: 'none' }} aria-hidden="true">
                  <ReelVideoPlayer
                    mediaId={reels[activeIdx + 1].videoMediaId}
                    token={token}
                    lang={lang}
                    aspectRatio={reels[activeIdx + 1].aspectRatio}
                    durationSeconds={reels[activeIdx + 1].durationSeconds}
                    isActive={false}
                    shouldPreload={true}
                    muted={true}
                    onToggleMute={() => undefined}
                  />
                </div>
              )}

              {/* Draft Banner */}
              {activeReel.status === 'draft' && (
                <div className="rl-draft-banner">
                  <span>{ar ? 'مسودة خاصة — غير منشورة بعد' : 'Private Draft'}</span>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busyAction}
                    onClick={() => void onPublishDraft(activeReel)}
                  >
                    {ar ? 'نشر الآن' : 'Publish Now'}
                  </button>
                </div>
              )}

              {/* MOBILE OVERLAY: Floating Vertical Action Rail (Inline-End Edge) */}
              <div className="rl-mobile-action-rail" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  className={`rl-rail-btn ${activeReel.viewerHasLiked ? 'active' : ''}`}
                  aria-label={ar ? 'إعجاب' : 'Like'}
                  onClick={() => void onReactReel(activeReel, activeReactionKey ?? 'love')}
                >
                  {activeReactionMeta && activeReactionKey !== 'like' ? (
                    <span style={{ fontSize: '1.35rem', lineHeight: 1 }}>{activeReactionMeta.emoji}</span>
                  ) : (
                    <HeartIcon size={23} filled={activeReel.viewerHasLiked} />
                  )}
                  <span>{formatCompactCount(activeReel.likesCount, lang)}</span>
                </button>

                <button
                  type="button"
                  className="rl-rail-btn"
                  aria-label={ar ? 'تعليق' : 'Comment'}
                  onClick={() => setMobileCommentsOpen(true)}
                >
                  <CommentIcon size={22} />
                  <span>{formatCompactCount(activeReel.commentsCount, lang)}</span>
                </button>

                <button
                  type="button"
                  className="rl-rail-btn"
                  aria-label={ar ? 'مشاركة' : 'Share'}
                  onClick={() => {
                    setSentToFriendIds({});
                    setShareModalReel(activeReel);
                  }}
                >
                  <ShareIcon size={21} />
                  <span>{formatCompactCount(activeReel.sharesCount, lang)}</span>
                </button>

                <button
                  type="button"
                  className={`rl-rail-btn ${activeReel.viewerHasSaved ? 'active' : ''}`}
                  aria-label={ar ? 'حفظ' : 'Save'}
                  onClick={() => void onToggleSave(activeReel)}
                >
                  <BookmarkIcon size={21} filled={activeReel.viewerHasSaved} />
                  <span>{formatCompactCount(activeReel.savesCount, lang)}</span>
                </button>

                <div className="rl-rail-stat" title={ar ? 'المشاهدات' : 'Views'}>
                  <EyeIcon size={18} />
                  <span>{formatCompactCount(activeReel.viewsCount, lang)}</span>
                </div>

                {!activeReel.author.isSelf && (
                  <button
                    type="button"
                    className="rl-rail-btn"
                    data-report-reel-mobile-btn="true"
                    aria-label={ar ? 'إبلاغ عن محتوى مسيء' : 'Report abusive Reel'}
                    title={ar ? 'إبلاغ' : 'Report'}
                    onClick={() =>
                      openReport({
                        targetType: 'reel',
                        targetId: activeReel.id,
                        targetOwnerId: activeReel.author.id,
                        targetOwnerName: activeReel.author.fullName,
                        targetOwnerUsername: activeReel.author.username,
                        targetPreview: activeReel.caption ?? activeReel.audioTitle,
                      })
                    }
                  >
                    <AlertTriangleIcon size={19} />
                    <span>{ar ? 'إبلاغ' : 'Report'}</span>
                  </button>
                )}

                {/* Spinning Audio Disc (Facebook/Instagram Reels Signature) */}
                <button
                  type="button"
                  className="rl-audio-disc"
                  aria-label={ar ? 'تصفية حسب الصوت' : 'Filter by audio'}
                  title={activeReel.audioTitle}
                  onClick={() => setActiveAudio((cur) => (cur === activeReel.audioTitle ? null : activeReel.audioTitle))}
                >
                  <MusicNoteIcon size={14} />
                </button>
              </div>

              {/* MOBILE OVERLAY: Bottom Creator Info + Caption + Hashtags + Audio */}
              <div className="rl-mobile-bottom-meta" onClick={(e) => e.stopPropagation()}>
                <div className="row-inline" style={{ gap: '0.5rem', flexWrap: 'nowrap' }}>
                  <a
                    href={profileHref(activeReel.author.username)}
                    className="ds-author-trigger"
                    onClick={(e) => {
                      if (!isPlainLeftClick(e)) return;
                      e.preventDefault();
                      onInspectProfile(activeReel.author.username);
                    }}
                  >
                    <Avatar
                      name={activeReel.author.fullName}
                      mediaId={activeReel.author.avatarMediaId}
                      token={token}
                      size="sm"
                    />
                  </a>
                  <a
                    href={profileHref(activeReel.author.username)}
                    className="ds-author-name-btn"
                    style={{ color: '#ffffff', fontWeight: 800, fontSize: '0.9rem', textDecoration: 'none' }}
                    dir="auto"
                    onClick={(e) => {
                      if (!isPlainLeftClick(e)) return;
                      e.preventDefault();
                      onInspectProfile(activeReel.author.username);
                    }}
                  >
                    {activeReel.author.fullName}
                  </a>
                  <VerifiedBlueBadge size={14} />
                  {!activeReel.author.isSelf && (
                    <button
                      type="button"
                      className={`rl-follow-chip ${activeReel.author.viewerFollowStatus !== 'none' ? 'following' : ''}`}
                      onClick={() => void onFollowAuthor(activeReel)}
                    >
                      {activeReel.author.viewerFollowStatus === 'active'
                        ? ar
                          ? 'تتابعه ✓'
                          : 'Following'
                        : activeReel.author.viewerFollowStatus === 'pending'
                          ? ar
                            ? 'بانتظار الموافقة'
                            : 'Pending'
                          : ar
                            ? 'متابعة'
                            : 'Follow'}
                    </button>
                  )}
                </div>

                {activeReel.caption && (
                  <p
                    dir="auto"
                    className={`rl-overlay-caption ${expandedCaption ? 'expanded' : ''}`}
                    onClick={() => setExpandedCaption((v) => !v)}
                  >
                    {activeReel.caption}
                  </p>
                )}

                {activeReel.hashtags.length > 0 && (
                  <div className="rl-overlay-tags">
                    {activeReel.hashtags.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        className="rl-tag-link"
                        dir="auto"
                        onClick={() => setActiveTag(tag)}
                      >
                        #{tag}
                      </button>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  className="rl-overlay-audio"
                  onClick={() => setActiveAudio((cur) => (cur === activeReel.audioTitle ? null : activeReel.audioTitle))}
                >
                  <MusicNoteIcon size={13} />
                  <span dir="auto">{activeReel.audioTitle}</span>
                </button>
              </div>
            </div>

            {/* Desktop & Tablet Prev/Next Vertical Navigation Controls */}
            <div className="rl-nav-arrows">
              <button
                type="button"
                className="fb-circle-btn"
                disabled={activeIdx <= 0}
                aria-label={ar ? 'الريلز السابق' : 'Previous Reel'}
                title={ar ? 'السابق (↑)' : 'Previous (↑)'}
                onClick={goPrev}
              >
                <ChevronUpIcon size={19} />
              </button>
              <span className="rl-counter-pill mono">
                {activeIdx + 1}/{reels.length}
              </span>
              <button
                type="button"
                className="fb-circle-btn"
                disabled={activeIdx >= reels.length - 1}
                aria-label={ar ? 'الريلز التالي' : 'Next Reel'}
                title={ar ? 'التالي (↓)' : 'Next (↓)'}
                onClick={goNext}
              >
                <ChevronDownIcon size={19} />
              </button>
            </div>
          </div>

          {/* ==============================================================
           * ZONE 2 (TABLET & DESKTOP): CREATOR INFO, 6 REACTIONS, COMMENTS & QUEUE
           * ============================================================== */}
          <aside className="card rl-info-panel">
            {/* Creator Header */}
            <div className="rl-creator-head">
              <a
                href={profileHref(activeReel.author.username)}
                className="ds-person-link"
                style={{ textDecoration: 'none' }}
                onClick={(e) => {
                  if (!isPlainLeftClick(e)) return;
                  e.preventDefault();
                  onInspectProfile(activeReel.author.username);
                }}
              >
                <Avatar
                  name={activeReel.author.fullName}
                  mediaId={activeReel.author.avatarMediaId}
                  token={token}
                  size="md"
                />
                <div style={{ minWidth: 0 }}>
                  <div className="row-inline" style={{ gap: '0.3rem', flexWrap: 'nowrap' }}>
                    <strong className="post-author-name" dir="auto">
                      {activeReel.author.fullName}
                    </strong>
                    <VerifiedBlueBadge size={14} />
                  </div>
                  <div className="mono" style={{ fontSize: '0.76rem', color: 'var(--yamna-text-secondary)' }}>
                    @{activeReel.author.username}
                  </div>
                </div>
              </a>

              {!activeReel.author.isSelf ? (
                <button
                  type="button"
                  className={`btn btn-sm ${activeReel.author.viewerFollowStatus === 'none' ? 'btn-primary' : 'btn-secondary'}`}
                  disabled={busyAction}
                  onClick={() => void onFollowAuthor(activeReel)}
                >
                  {activeReel.author.viewerFollowStatus === 'active' ? (
                    <>
                      <UserCheckIcon size={14} />
                      <span>{ar ? 'تتابعه' : 'Following'}</span>
                    </>
                  ) : activeReel.author.viewerFollowStatus === 'pending' ? (
                    <span>{ar ? 'معلّق' : 'Pending'}</span>
                  ) : (
                    <>
                      <UserPlusIcon size={14} />
                      <span>{ar ? 'متابعة' : 'Follow'}</span>
                    </>
                  )}
                </button>
              ) : (
                <div className="row-inline" style={{ gap: '0.35rem' }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busyAction}
                    onClick={() => openEditModal(activeReel)}
                  >
                    <EditIcon size={14} />
                    <span>{ar ? 'تعديل' : 'Edit'}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={busyAction}
                    aria-label={ar ? 'حذف الريلز' : 'Delete Reel'}
                    onClick={() => void onDeleteReel(activeReel)}
                  >
                    <TrashIcon size={14} />
                  </button>
                </div>
              )}
            </div>

            {/* Metadata + Caption + Hashtags + Clickable Audio Track */}
            <div className="rl-meta-block">
              <div className="row-inline" style={{ gap: '0.45rem', fontSize: '0.76rem', color: 'var(--yamna-text-secondary)' }}>
                <span>{formatRelativeTime(activeReel.createdAt, lang)}</span>
                <span>·</span>
                <span className="ds-audience-meta">
                  {activeReel.audience === 'public' ? <GlobeIcon size={12} /> : activeReel.audience === 'only_me' ? <LockIcon size={12} /> : <UsersIcon size={12} />}
                  <span>
                    {activeReel.audience === 'public'
                      ? ar
                        ? 'عام'
                        : 'Public'
                      : activeReel.audience === 'friends'
                        ? ar
                          ? 'الأصدقاء'
                          : 'Friends'
                        : activeReel.audience === 'followers'
                          ? ar
                            ? 'المتابعون'
                            : 'Followers'
                          : ar
                            ? 'أنا فقط'
                            : 'Only me'}
                  </span>
                </span>
                <span>·</span>
                <span className="mono">{formatVideoClock(activeReel.durationSeconds)}</span>
              </div>

              {activeReel.caption && (
                <p className="rl-panel-caption" dir="auto">
                  {activeReel.caption}
                </p>
              )}

              {activeReel.hashtags.length > 0 && (
                <div className="row-inline" style={{ gap: '0.35rem' }}>
                  {activeReel.hashtags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      className="badge badge-primary"
                      style={{ cursor: 'pointer' }}
                      dir="auto"
                      onClick={() => setActiveTag(tag)}
                    >
                      #{tag}
                    </button>
                  ))}
                </div>
              )}

              <button
                type="button"
                className="rl-audio-bar"
                title={ar ? 'عرض جميع الريلز بهذا الصوت' : 'Browse Reels with this audio'}
                onClick={() => setActiveAudio((cur) => (cur === activeReel.audioTitle ? null : activeReel.audioTitle))}
              >
                <span className="rl-audio-mini-disc" aria-hidden="true">
                  <MusicNoteIcon size={12} />
                </span>
                <span dir="auto">{activeReel.audioTitle}</span>
              </button>
            </div>

            {/* 4-Action Engagement Strip with Facebook 6-Reaction Hover/Click Flyout */}
            <div className="rl-metrics-grid">
              <div
                className="rl-react-anchor"
                onMouseEnter={() => setReactTrayOpen(true)}
                onMouseLeave={() => setReactTrayOpen(false)}
              >
                {reactTrayOpen && activeReel.status === 'published' && (
                  <div className="rl-react-tray" role="group" aria-label={ar ? 'اختر تفاعلاً' : 'Choose reaction'}>
                    {REEL_REACTIONS_LIST.map((r) => (
                      <button
                        key={r.type}
                        type="button"
                        className={`rl-react-opt ${activeReactionKey === r.type ? 'active' : ''}`}
                        title={ar ? r.ar : r.en}
                        aria-label={ar ? r.ar : r.en}
                        onClick={() => void onReactReel(activeReel, r.type)}
                      >
                        {r.emoji}
                      </button>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  className={`rl-metric-btn ${activeReel.viewerHasLiked ? 'active' : ''}`}
                  style={{ width: '100%' }}
                  onClick={() => void onReactReel(activeReel, activeReactionKey ?? 'love')}
                >
                  {activeReactionMeta ? (
                    <span style={{ fontSize: '1.12rem', lineHeight: 1.1 }}>{activeReactionMeta.emoji}</span>
                  ) : (
                    <ThumbUpIcon size={18} />
                  )}
                  <strong>{formatCompactCount(activeReel.likesCount, lang)}</strong>
                  <span>{activeReactionMeta ? (ar ? activeReactionMeta.ar : activeReactionMeta.en) : ar ? 'تفاعل' : 'React'}</span>
                </button>
              </div>

              <button
                type="button"
                className={`rl-metric-btn ${panelTab === 'comments' ? 'active' : ''}`}
                onClick={() => setPanelTab('comments')}
              >
                <CommentIcon size={18} />
                <strong>{formatCompactCount(activeReel.commentsCount, lang)}</strong>
                <span>{ar ? 'تعليق' : 'Comments'}</span>
              </button>

              <button
                type="button"
                className="rl-metric-btn"
                onClick={() => {
                  setSentToFriendIds({});
                  setShareModalReel(activeReel);
                }}
              >
                <ShareIcon size={17} />
                <strong>{formatCompactCount(activeReel.sharesCount, lang)}</strong>
                <span>{ar ? 'مشاركة' : 'Shares'}</span>
              </button>

              <button
                type="button"
                className={`rl-metric-btn ${activeReel.viewerHasSaved ? 'active' : ''}`}
                onClick={() => void onToggleSave(activeReel)}
              >
                <BookmarkIcon size={17} filled={activeReel.viewerHasSaved} />
                <strong>{formatCompactCount(activeReel.savesCount, lang)}</strong>
                <span>{ar ? 'حفظ' : 'Save'}</span>
              </button>
            </div>

            {/* Stats + Compact Companion Subtabs (Comments | Up Next on 768-1359px!) */}
            <div className="rl-panel-subbar">
              <div className="rl-panel-subtabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={panelTab === 'comments'}
                  className={`rl-subtab-btn ${panelTab === 'comments' ? 'active' : ''}`}
                  onClick={() => setPanelTab('comments')}
                >
                  {ar ? `التعليقات (${activeReel.commentsCount})` : `Comments (${activeReel.commentsCount})`}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={panelTab === 'queue'}
                  className={`rl-subtab-btn rl-subtab-queue-only ${panelTab === 'queue' ? 'active' : ''}`}
                  onClick={() => setPanelTab('queue')}
                >
                  {ar ? `التالي (${reels.length})` : `Up Next (${reels.length})`}
                </button>
              </div>

              <div className="row-inline" style={{ gap: '0.55rem', fontSize: '0.76rem', color: 'var(--yamna-text-secondary)' }}>
                <span className="row-inline" style={{ gap: '0.25rem' }}>
                  <EyeIcon size={13} />
                  <span>
                    {formatCompactCount(activeReel.viewsCount, lang)} {ar ? 'مشاهدة' : 'views'}
                  </span>
                </span>
                {!activeReel.author.isSelf && (
                  <button
                    type="button"
                    className="ds-text-action danger"
                    data-report-reel-btn="true"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', whiteSpace: 'nowrap' }}
                    onClick={() =>
                      openReport({
                        targetType: 'reel',
                        targetId: activeReel.id,
                        targetOwnerId: activeReel.author.id,
                        targetOwnerName: activeReel.author.fullName,
                        targetOwnerUsername: activeReel.author.username,
                        targetPreview: activeReel.caption ?? activeReel.audioTitle,
                      })
                    }
                  >
                    <AlertTriangleIcon size={13} />
                    <span>{ar ? 'إبلاغ' : 'Report'}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Active Companion Body: Comments OR Up-Next Queue */}
            {panelTab === 'queue' ? (
              <div className="rl-comments-list" style={{ paddingTop: '0.65rem' }}>
                {renderQueueItems()}
              </div>
            ) : (
              renderCommentsSection()
            )}
          </aside>

          {/* ==============================================================
           * ZONE 3 (WIDE DESKTOP >= 1360px): PERMANENT UP-NEXT QUEUE & TAGS
           * ============================================================== */}
          <aside className="rl-queue-rail">
            <section className="card hm-widget-card">
              <div className="hm-widget-head">
                <ReelsIcon size={17} />
                <h3>{ar ? 'قائمة الريلز التالية' : 'Up Next Reels'}</h3>
              </div>
              {renderQueueItems()}
            </section>

            {trendingTags.length > 0 && (
              <section className="card hm-widget-card">
                <div className="hm-widget-head">
                  <h3>{ar ? 'وسوم الريلز النشطة' : 'Active Hashtags'}</h3>
                </div>
                <div className="row-inline" style={{ gap: '0.35rem' }}>
                  {trendingTags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      className={`ds-filter-chip ${activeTag === tag ? 'active' : ''}`}
                      dir="auto"
                      onClick={() => setActiveTag((cur) => (cur === tag ? null : tag))}
                    >
                      #{tag}
                    </button>
                  ))}
                </div>
              </section>
            )}
          </aside>
        </div>
      )}

      {/* MOBILE SLIDE-UP COMMENTS SHEET */}
      {mobileCommentsOpen && activeReel && (
        <div
          className="fb-modal-backdrop rl-sheet-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) setMobileCommentsOpen(false);
          }}
        >
          <div className="rl-mobile-comments-sheet">
            <header className="fb-signup-header">
              <div>
                <h2>
                  {ar ? `التعليقات (${activeReel.commentsCount})` : `Comments (${activeReel.commentsCount})`}
                </h2>
              </div>
              <button type="button" className="fb-circle-btn" onClick={() => setMobileCommentsOpen(false)}>
                <XIcon size={17} />
              </button>
            </header>
            <div className="rl-mobile-sheet-body">{renderCommentsSection()}</div>
          </div>
        </div>
      )}

      {/* FACEBOOK-GRADE SHARE MODAL (Send in Messages + Cross-post + Copy Canonical Link) */}
      {shareModalReel && (
        <div
          className="fb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={ar ? 'مشاركة الريلز' : 'Share Reel'}
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) setShareModalReel(null);
          }}
        >
          <div className="fb-signup-modal">
            <header className="fb-signup-header">
              <div>
                <h2>{ar ? 'مشاركة الريلز' : 'Share Reel'}</h2>
                <p>@{shareModalReel.author.username}</p>
              </div>
              <button type="button" className="fb-circle-btn" onClick={() => setShareModalReel(null)}>
                <XIcon size={17} />
              </button>
            </header>
            <div className="fb-signup-body stack">
              {/* Send Directly to Friends in YAMNA Messages */}
              <div>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.84rem', fontWeight: 700, marginBottom: '0.45rem' }}>
                  <MessageCircleIcon size={14} />
                  <span>{ar ? 'إرسال مباشر في المحادثات' : 'Send in Messages'}</span>
                </label>
                {shareFriendsQuery.isPending ? (
                  <p className="ds-rail-empty">{ar ? 'جاري تحميل الأصدقاء...' : 'Loading friends...'}</p>
                ) : (shareFriendsQuery.data?.length ?? 0) === 0 ? (
                  <p className="ds-rail-empty">{ar ? 'لا يوجد أصدقاء لإرسال الريلز إليهم.' : 'No friends to send to yet.'}</p>
                ) : (
                  <div className="rl-share-friends">
                    {shareFriendsQuery.data!.slice(0, 6).map((fr) => (
                      <div key={fr.id} className="rl-share-friend-row">
                        <div className="row-inline" style={{ gap: '0.5rem', minWidth: 0 }}>
                          <Avatar name={fr.fullName} mediaId={fr.avatarMediaId} token={token} size="sm" />
                          <strong dir="auto" style={{ fontSize: '0.85rem', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {fr.fullName}
                          </strong>
                        </div>
                        <button
                          type="button"
                          className={`btn btn-sm ${sentToFriendIds[fr.id] ? 'btn-secondary' : 'btn-primary'}`}
                          disabled={busyAction || Boolean(sentToFriendIds[fr.id])}
                          onClick={() => void onSendReelToFriend(fr)}
                        >
                          {sentToFriendIds[fr.id] ? (ar ? 'أُرسل ✓' : 'Sent ✓') : (ar ? 'إرسال' : 'Send')}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {(shareModalReel.author.isSelf ||
                (shareModalReel.audience === 'public' && shareModalReel.author.accountVisibility === 'public')) && (
                <>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>{ar ? 'أضف تعليقًا مع الفيديو عند مشاركته في الموجز (اختياري)' : 'Add a caption for your feed (optional)'}</label>
                    <input
                      className="input"
                      dir={shareCaption ? 'auto' : undefined}
                      placeholder={ar ? 'اكتب تعليقك...' : 'Say something...'}
                      value={shareCaption}
                      onChange={(e) => setShareCaption(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-block"
                    data-share-reel-feed-btn="true"
                    disabled={busyAction}
                    onClick={() => void onConfirmShare(true)}
                  >
                    <ShareIcon size={16} />
                    <span>{ar ? 'مشاركة الفيديو بالكامل في الموجز' : 'Share Full Video to Home Feed'}</span>
                  </button>
                </>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-block"
                data-share-reel-file-btn="true"
                disabled={busyAction}
                onClick={() => void onShareFullVideoExternally()}
              >
                <DownloadIcon size={16} />
                <span>
                  {busyAction
                    ? ar
                      ? 'جاري تجهيز ملف الفيديو بالكامل...'
                      : 'Preparing full video file...'
                    : ar
                      ? 'مشاركة ملف الفيديو بالكامل (التطبيقات / الجهاز)'
                      : 'Share Full Video File (Apps / Device)'}
                </span>
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-block"
                disabled={busyAction}
                onClick={() => void onConfirmShare(false)}
              >
                {ar ? 'نسخ رابط الريلز المباشر' : 'Copy Direct Reel Link'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* OWNER EDIT REEL MODAL */}
      {editModalReel && (
        <div
          className="fb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={ar ? 'تعديل الريلز' : 'Edit Reel'}
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) setEditModalReel(null);
          }}
        >
          <div className="fb-signup-modal">
            <header className="fb-signup-header">
              <div>
                <h2>{ar ? 'تعديل بيانات الريلز' : 'Edit Reel'}</h2>
                <p>{ar ? 'عدّل الوصف، الهاشتاقات، اسم الصوت، أو الجمهور.' : 'Update caption, hashtags, audio title, or audience.'}</p>
              </div>
              <button type="button" className="fb-circle-btn" onClick={() => setEditModalReel(null)}>
                <XIcon size={17} />
              </button>
            </header>
            <form onSubmit={(e) => void onSaveEditReel(e)} className="fb-signup-body stack">
              <div className="form-group">
                <label>{ar ? 'وصف الريلز' : 'Caption'}</label>
                <textarea
                  className="input"
                  dir={editCaption ? 'auto' : undefined}
                  rows={3}
                  maxLength={2000}
                  value={editCaption}
                  onChange={(e) => setEditCaption(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>{ar ? 'الهاشتاقات' : 'Hashtags'}</label>
                <input
                  className="input"
                  dir={editHashtags ? 'auto' : undefined}
                  placeholder="#اليمن #صنعاء #يمنا"
                  value={editHashtags}
                  onChange={(e) => setEditHashtags(e.target.value)}
                />
              </div>
              <div className="grid-2" style={{ gap: '0.6rem' }}>
                <div className="form-group">
                  <label>{ar ? 'اسم الصوت' : 'Audio Title'}</label>
                  <input
                    className="input"
                    dir={editAudioTitle ? 'auto' : undefined}
                    maxLength={140}
                    value={editAudioTitle}
                    onChange={(e) => setEditAudioTitle(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label>{ar ? 'الجمهور' : 'Audience'}</label>
                  <select
                    className="select"
                    value={editAudience}
                    onChange={(e) => setEditAudience(e.target.value as ReelAudience)}
                  >
                    {currentUser.accountVisibility !== 'private' && (
                      <option value="public">{ar ? 'عام' : 'Public'}</option>
                    )}
                    <option value="followers">{ar ? 'المتابعون' : 'Followers'}</option>
                    <option value="friends">{ar ? 'الأصدقاء' : 'Friends'}</option>
                    <option value="only_me">{ar ? 'أنا فقط' : 'Only me'}</option>
                  </select>
                </div>
              </div>
              <div className="row-inline" style={{ justifyContent: 'flex-end', gap: '0.5rem' }}>
                <button type="button" className="btn btn-secondary" onClick={() => setEditModalReel(null)}>
                  {ar ? 'إلغاء' : 'Cancel'}
                </button>
                <button type="submit" className="btn btn-primary" disabled={busyAction}>
                  {ar ? 'حفظ التعديلات' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DEDICATED 4-STEP "إنشاء ريلز" CREATION STUDIO */}
      {creatorOpen && (
        <ReelCreatorModal
          lang={lang}
          token={token}
          currentUser={currentUser}
          onClose={() => setCreatorOpen(false)}
          onCreated={(created) => {
            if (created.status === 'draft') {
              setFilter('drafts');
              queryClient.setQueryData<ReelDto[]>(queryKeys.reels.feed('drafts', null), (prev) => [
                created,
                ...(prev ?? []).filter((x) => x.id !== created.id),
              ]);
            } else {
              setFilter('discover');
              setActiveTag(null);
              setActiveAudio(null);
              queryClient.setQueryData<ReelDto[]>(queryKeys.reels.feed('discover', null), (prev) => [
                created,
                ...(prev ?? []).filter((x) => x.id !== created.id),
              ]);
            }
            void queryClient.invalidateQueries({ queryKey: queryKeys.reels.all });
            setActiveIdx(0);
          }}
          onFeedback={onFeedback}
        />
      )}
    </div>
  );
}
