'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest, YamnaApiError } from '../../lib/api';
import { formatRelativeTime } from '../../lib/format';
import { Lang } from '../../lib/i18n';
import {
  applyOptimisticReelLike,
  applyOptimisticReelSave,
  isAbortLikeError,
} from '../../lib/query-client';
import { queryKeys } from '../../lib/query-keys';
import {
  AlertTriangleIcon,
  BookmarkIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CommentIcon,
  EyeIcon,
  GlobeIcon,
  HeartIcon,
  LockIcon,
  MusicNoteIcon,
  PlusIcon,
  ReelsIcon,
  SendIcon,
  ShareIcon,
  TrashIcon,
  UserCheckIcon,
  UserPlusIcon,
  UsersIcon,
  VerifiedBlueBadge,
  XIcon,
} from '../Icons';
import { useRealtime } from '../RealtimeProvider';
import { Avatar } from '../ui/Avatar';
import { EmptyState } from '../ui/EmptyState';
import { ReelCreatorModal } from './ReelCreatorModal';
import { ReelVideoPlayer } from './ReelVideoPlayer';
import { formatVideoClock, ReelCommentDto, ReelDto, ReelReportReason } from './types';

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

type ReelsFilter = 'discover' | 'saved' | 'drafts';

const REPORT_REASONS: { code: ReelReportReason; ar: string; en: string }[] = [
  { code: 'inappropriate', ar: 'محتوى غير لائق أو مخالف', en: 'Inappropriate content' },
  { code: 'spam', ar: 'محتوى مزعج أو مكرر (سبام)', en: 'Spam or misleading' },
  { code: 'harassment', ar: 'مضايقة أو تنمّر', en: 'Harassment or bullying' },
  { code: 'hate_speech', ar: 'خطاب كراهية أو تحريض', en: 'Hate speech' },
  { code: 'misinformation', ar: 'معلومات مضللة', en: 'Misinformation' },
  { code: 'copyright', ar: 'انتهاك حقوق الملكية الفكرية', en: 'Copyright violation' },
  { code: 'other', ar: 'سبب آخر', en: 'Other' },
];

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

  const [filter, setFilter] = useState<ReelsFilter>('discover');
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const [busyAction, setBusyAction] = useState(false);

  // Shared audio mute preference across Reels session
  const [muted, setMuted] = useState(false);

  // Modals & Drawers
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [mobileCommentsOpen, setMobileCommentsOpen] = useState(false);
  const [shareModalReel, setShareModalReel] = useState<ReelDto | null>(null);
  const [shareCaption, setShareCaption] = useState('');
  const [reportModalReel, setReportModalReel] = useState<ReelDto | null>(null);
  const [reportReason, setReportReason] = useState<ReelReportReason>('inappropriate');
  const [reportDetails, setReportDetails] = useState('');
  const [expandedCaption, setExpandedCaption] = useState(false);

  // Comment composer local state
  const [commentDraft, setCommentDraft] = useState('');
  const [replyToCommentId, setReplyToCommentId] = useState<string | null>(null);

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

  // --- TanStack Query: Reels Feed + Active Reel Comments ---

  const reelsKey = queryKeys.reels.feed(filter, activeTag);

  const reelsQuery = useQuery<ReelDto[]>({
    queryKey: reelsKey,
    enabled: Boolean(token),
    queryFn: async ({ signal }) => {
      let endpoint = '/reels/feed?limit=25';
      if (filter === 'drafts') {
        endpoint = '/reels/drafts';
      } else {
        if (filter === 'saved') endpoint += '&savedOnly=true';
        if (activeTag) endpoint += `&tag=${encodeURIComponent(activeTag)}`;
      }
      const res = await apiRequest<ReelDto[]>(endpoint, { token, lang, signal });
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
  }, [filter, activeTag]);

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
    setReplyToCommentId(null);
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
      if (creatorOpen || shareModalReel || reportModalReel) return;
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
  }, [creatorOpen, shareModalReel, reportModalReel, goNext, goPrev]);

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

  // --- Real Backend Interaction Handlers (Optimistic Like/Save with Verified Rollback) ---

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
    mutationFn: (reelId: string) =>
      apiRequest<{ liked: boolean; likesCount: number }>(`/reels/${reelId}/like`, {
        method: 'POST',
        token,
        lang,
      }),
    onMutate: async (reelId) => {
      await queryClient.cancelQueries({ queryKey: reelsKey });
      const prev = queryClient.getQueryData<ReelDto[]>(reelsKey);
      queryClient.setQueryData<ReelDto[]>(reelsKey, applyOptimisticReelLike(prev, reelId));
      return { prev };
    },
    onSuccess: (res, reelId) => {
      patchLocalReel(reelId, (r) => ({
        ...r,
        viewerHasLiked: res.data.liked,
        likesCount: res.data.likesCount,
      }));
    },
    onError: (err, _reelId, ctx) => {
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

  const onToggleLike = async (reel: ReelDto) => {
    if (toggleLikeMutation.isPending || reel.status !== 'published') return;
    await toggleLikeMutation.mutateAsync(reel.id).catch(() => undefined);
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

  const onSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeReel || !commentDraft.trim() || busyAction) return;
    setBusyAction(true);
    try {
      await apiRequest(`/reels/${activeReel.id}/comments`, {
        method: 'POST',
        token,
        lang,
        body: {
          commentText: commentDraft.trim(),
          ...(replyToCommentId ? { parentCommentId: replyToCommentId } : {}),
        },
      });
      setCommentDraft('');
      setReplyToCommentId(null);
      await loadCommentsFor(activeReel.id);
      patchLocalReel(activeReel.id, (r) => ({ ...r, commentsCount: r.commentsCount + 1 }));
    } catch (err) {
      handleErr(err);
    } finally {
      setBusyAction(false);
    }
  };

  const onDeleteComment = async (commentId: string) => {
    if (!activeReel || busyAction) return;
    setBusyAction(true);
    try {
      await apiRequest(`/reels/comments/${commentId}`, { method: 'DELETE', token, lang });
      await loadCommentsFor(activeReel.id);
      patchLocalReel(activeReel.id, (r) => ({ ...r, commentsCount: Math.max(0, r.commentsCount - 1) }));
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
      }
      if (!crossPost && navigator.clipboard) {
        await navigator.clipboard.writeText(`${window.location.origin}/?reel=${shareModalReel.id}`).catch(() => undefined);
      }
      onFeedback(
        'success',
        crossPost
          ? ar
            ? 'تمت مشاركة الريلز في موجزك العام!'
            : 'Reel shared to your feed!'
          : ar
            ? 'تم نسخ رابط الريلز وتسجيل المشاركة.'
            : 'Reel link copied!',
      );
      setShareModalReel(null);
      setShareCaption('');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusyAction(false);
    }
  };

  const onSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportModalReel || busyAction) return;
    setBusyAction(true);
    try {
      await apiRequest(`/reels/${reportModalReel.id}/report`, {
        method: 'POST',
        token,
        lang,
        body: { reasonCode: reportReason, details: reportDetails.trim() || null },
      });
      onFeedback('success', ar ? 'تم استلام بلاغك وتوثيقه لمراجعة فريق الإشراف.' : 'Report submitted for moderation review.');
      setReportModalReel(null);
      setReportDetails('');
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

  // Discoverable hashtags extracted cleanly from current feed
  const trendingTags = Array.from(new Set(reels.flatMap((r) => r.hashtags))).slice(0, 8);
  const activeComments = activeReel ? (commentsQuery.data ?? []) : [];

  const renderCommentsSection = () => (
    <div className="rl-comments-box">
      <div className="rl-comments-list">
        {commentsLoading ? (
          <p className="ds-rail-empty">{ar ? 'جارٍ تحميل التعليقات...' : 'Loading comments...'}</p>
        ) : activeComments.length === 0 ? (
          <p className="ds-rail-empty">{ar ? 'كن أول من يعلّق على هذا الريلز.' : 'Be the first to comment.'}</p>
        ) : (
          activeComments.map((c) => (
            <div key={c.id} className="ds-comment-row">
              <Avatar name={c.author.fullName} mediaId={c.author.avatarMediaId} token={token} size="sm" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="comment-bubble">
                  <button
                    type="button"
                    className="ds-author-name-btn"
                    style={{ fontSize: '0.82rem', fontWeight: 800, display: 'block' }}
                    onClick={() => onInspectProfile(c.author.username)}
                  >
                    {c.author.fullName}
                  </button>
                  <span>{c.commentText}</span>
                </div>
                <div className="ds-comment-actions">
                  <span>{formatRelativeTime(c.createdAt, lang)}</span>
                  <button
                    type="button"
                    className="ds-text-action"
                    onClick={() => setReplyToCommentId(c.id)}
                  >
                    {ar ? 'رد' : 'Reply'}
                  </button>
                  {c.canDelete && (
                    <button type="button" className="ds-text-action danger" onClick={() => void onDeleteComment(c.id)}>
                      {ar ? 'حذف' : 'Delete'}
                    </button>
                  )}
                </div>

                {c.replies.length > 0 && (
                  <div className="comment-replies">
                    {c.replies.map((rep) => (
                      <div key={rep.id} className="ds-comment-row">
                        <Avatar name={rep.author.fullName} mediaId={rep.author.avatarMediaId} token={token} size="xs" />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="comment-bubble">
                            <strong style={{ fontSize: '0.78rem', display: 'block' }}>{rep.author.fullName}</strong>
                            <span>{rep.commentText}</span>
                          </div>
                          <div className="ds-comment-actions">
                            <span>{formatRelativeTime(rep.createdAt, lang)}</span>
                            {rep.canDelete && (
                              <button
                                type="button"
                                className="ds-text-action danger"
                                onClick={() => void onDeleteComment(rep.id)}
                              >
                                {ar ? 'حذف' : 'Delete'}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {activeReel?.status === 'published' && (
        <form onSubmit={onSubmitComment} className="rl-comment-form">
          {replyToCommentId && (
            <div className="row-inline" style={{ justifyContent: 'space-between', fontSize: '0.74rem', marginBottom: '0.3rem', color: 'var(--yamna-primary)' }}>
              <span>{ar ? 'الرد على تعليق...' : 'Replying to comment...'}</span>
              <button type="button" className="ds-text-action" onClick={() => setReplyToCommentId(null)}>
                {ar ? 'إلغاء' : 'Cancel'}
              </button>
            </div>
          )}
          <div className="ds-comment-input-row">
            <input
              className="ds-comment-pill-input"
              placeholder={ar ? 'أضف تعليقًا على الريلز...' : 'Add a comment...'}
              value={commentDraft}
              onChange={(e) => setCommentDraft(e.target.value)}
            />
            <button type="submit" className="ds-send-btn" disabled={busyAction || !commentDraft.trim()} aria-label={ar ? 'إرسال' : 'Send'}>
              <SendIcon size={15} />
            </button>
          </div>
        </form>
      )}
    </div>
  );

  return (
    <div className="rl-workspace-root">
      {/* Top Floating / Header Controls Strip */}
      <div className="rl-toolbar">
        <div className="rl-filter-pills">
          {(
            [
              { id: 'discover', label: ar ? 'استكشاف الريلز' : 'For You' },
              { id: 'saved', label: ar ? 'المحفوظات' : 'Saved' },
              { id: 'drafts', label: ar ? 'مسوداتي' : 'My Drafts' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              className={`ds-filter-chip ${filter === f.id ? 'active' : ''}`}
              onClick={() => {
                setActiveTag(null);
                setFilter(f.id);
              }}
            >
              {f.label}
            </button>
          ))}
          {activeTag && (
            <button type="button" className="ds-filter-chip active" onClick={() => setActiveTag(null)}>
              <span>#{activeTag}</span>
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

      {/* Main Responsive Stage: Empty / Loading / Active 3-Tier Reels Experience */}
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
              filter === 'drafts'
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
              ar
                ? 'ابدأ بنشر أول فيديو ريلز قصير (حتى 3 دقائق) ليظهر هنا ويتفاعل معه مجتمع يمنا.'
                : 'Publish your first short video Reel (up to 3 minutes) to kick off discovery.'
            }
            action={
              <button type="button" className="btn btn-primary" onClick={() => setCreatorOpen(true)}>
                <PlusIcon size={16} />
                <span>{ar ? 'إنشاء أول ريلز' : 'Create First Reel'}</span>
              </button>
            }
          />
        </div>
      ) : (
        <div className="rl-studio-grid">
          {/* ==============================================================
           * ZONE 1 (CENTER): 9:16 VERTICAL PLAYER + TOUCH SWIPE + WHEEL NAV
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
                onToggleMute={() => setMuted((v) => !v)}
                onTelemetry={(sig) => onTelemetry(activeReel.id, sig)}
              />

              {/* Intelligent Background Preload of ONLY the Next Adjacent Reel (zero full-list fetch) */}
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
                  onClick={() => void onToggleLike(activeReel)}
                >
                  <HeartIcon size={22} filled={activeReel.viewerHasLiked} />
                  <span>{activeReel.likesCount}</span>
                </button>

                <button
                  type="button"
                  className="rl-rail-btn"
                  aria-label={ar ? 'تعليق' : 'Comment'}
                  onClick={() => setMobileCommentsOpen(true)}
                >
                  <CommentIcon size={21} />
                  <span>{activeReel.commentsCount}</span>
                </button>

                <button
                  type="button"
                  className="rl-rail-btn"
                  aria-label={ar ? 'مشاركة' : 'Share'}
                  onClick={() => setShareModalReel(activeReel)}
                >
                  <ShareIcon size={20} />
                  <span>{activeReel.sharesCount}</span>
                </button>

                <button
                  type="button"
                  className={`rl-rail-btn ${activeReel.viewerHasSaved ? 'active' : ''}`}
                  aria-label={ar ? 'حفظ' : 'Save'}
                  onClick={() => void onToggleSave(activeReel)}
                >
                  <BookmarkIcon size={20} filled={activeReel.viewerHasSaved} />
                  <span>{activeReel.savesCount}</span>
                </button>

                <div className="rl-rail-stat" title={ar ? 'المشاهدات' : 'Views'}>
                  <EyeIcon size={18} />
                  <span>{activeReel.viewsCount}</span>
                </div>

                {!activeReel.author.isSelf && (
                  <button
                    type="button"
                    className="rl-rail-btn"
                    aria-label={ar ? 'إبلاغ' : 'Report'}
                    onClick={() => setReportModalReel(activeReel)}
                  >
                    <AlertTriangleIcon size={18} />
                  </button>
                )}
              </div>

              {/* MOBILE OVERLAY: Bottom Creator Info + Expandable Description + Hashtags + Audio */}
              <div className="rl-mobile-bottom-meta" onClick={(e) => e.stopPropagation()}>
                <div className="row-inline" style={{ gap: '0.5rem', flexWrap: 'nowrap' }}>
                  <button
                    type="button"
                    className="ds-author-trigger"
                    onClick={() => onInspectProfile(activeReel.author.username)}
                  >
                    <Avatar
                      name={activeReel.author.fullName}
                      mediaId={activeReel.author.avatarMediaId}
                      token={token}
                      size="sm"
                    />
                  </button>
                  <button
                    type="button"
                    className="ds-author-name-btn"
                    style={{ color: '#ffffff', fontWeight: 800, fontSize: '0.9rem' }}
                    onClick={() => onInspectProfile(activeReel.author.username)}
                  >
                    {activeReel.author.fullName}
                  </button>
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
                        onClick={() => setActiveTag(tag)}
                      >
                        #{tag}
                      </button>
                    ))}
                  </div>
                )}

                <div className="rl-overlay-audio">
                  <MusicNoteIcon size={13} />
                  <span>{activeReel.audioTitle}</span>
                </div>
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
           * ZONE 2 (TABLET & DESKTOP): CREATOR INFO, INTERACTIONS & COMMENTS
           * ============================================================== */}
          <aside className="card rl-info-panel">
            {/* Creator Header */}
            <div className="rl-creator-head">
              <button
                type="button"
                className="ds-person-link"
                onClick={() => onInspectProfile(activeReel.author.username)}
              >
                <Avatar
                  name={activeReel.author.fullName}
                  mediaId={activeReel.author.avatarMediaId}
                  token={token}
                  size="md"
                />
                <div style={{ minWidth: 0 }}>
                  <div className="row-inline" style={{ gap: '0.3rem', flexWrap: 'nowrap' }}>
                    <strong className="post-author-name">{activeReel.author.fullName}</strong>
                    <VerifiedBlueBadge size={14} />
                  </div>
                  <div className="mono" style={{ fontSize: '0.76rem', color: 'var(--yamna-text-secondary)' }}>
                    @{activeReel.author.username}
                  </div>
                </div>
              </button>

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
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={busyAction}
                  onClick={() => void onDeleteReel(activeReel)}
                >
                  <TrashIcon size={14} />
                  <span>{ar ? 'حذف' : 'Delete'}</span>
                </button>
              )}
            </div>

            {/* Metadata + Description + Hashtags + Audio */}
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

              {activeReel.caption && <p className="rl-panel-caption">{activeReel.caption}</p>}

              {activeReel.hashtags.length > 0 && (
                <div className="row-inline" style={{ gap: '0.35rem' }}>
                  {activeReel.hashtags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      className="badge badge-primary"
                      style={{ cursor: 'pointer' }}
                      onClick={() => setActiveTag(tag)}
                    >
                      #{tag}
                    </button>
                  ))}
                </div>
              )}

              <div className="rl-audio-bar">
                <MusicNoteIcon size={14} />
                <span>{activeReel.audioTitle}</span>
              </div>
            </div>

            {/* Real Metrics & Interactive Action Strip */}
            <div className="rl-metrics-grid">
              <button
                type="button"
                className={`rl-metric-btn ${activeReel.viewerHasLiked ? 'active' : ''}`}
                onClick={() => void onToggleLike(activeReel)}
              >
                <HeartIcon size={18} filled={activeReel.viewerHasLiked} />
                <strong>{activeReel.likesCount}</strong>
                <span>{ar ? 'إعجاب' : 'Likes'}</span>
              </button>

              <div className="rl-metric-btn static">
                <CommentIcon size={18} />
                <strong>{activeReel.commentsCount}</strong>
                <span>{ar ? 'تعليق' : 'Comments'}</span>
              </div>

              <button
                type="button"
                className="rl-metric-btn"
                onClick={() => setShareModalReel(activeReel)}
              >
                <ShareIcon size={17} />
                <strong>{activeReel.sharesCount}</strong>
                <span>{ar ? 'مشاركة' : 'Shares'}</span>
              </button>

              <button
                type="button"
                className={`rl-metric-btn ${activeReel.viewerHasSaved ? 'active' : ''}`}
                onClick={() => void onToggleSave(activeReel)}
              >
                <BookmarkIcon size={17} filled={activeReel.viewerHasSaved} />
                <strong>{activeReel.savesCount}</strong>
                <span>{ar ? 'حفظ' : 'Saves'}</span>
              </button>
            </div>

            <div className="row-inline" style={{ justifyContent: 'space-between', fontSize: '0.78rem', color: 'var(--yamna-text-secondary)', paddingBlock: '0.35rem', borderBottom: '1px solid var(--yamna-border-subtle)' }}>
              <span className="row-inline" style={{ gap: '0.3rem' }}>
                <EyeIcon size={14} />
                <span>
                  {activeReel.viewsCount} {ar ? 'مشاهدة' : 'views'}
                </span>
              </span>

              {!activeReel.author.isSelf && (
                <button
                  type="button"
                  className="ds-text-action"
                  onClick={() => setReportModalReel(activeReel)}
                >
                  <span className="row-inline" style={{ gap: '0.25rem' }}>
                    <AlertTriangleIcon size={13} />
                    <span>{ar ? 'إبلاغ عن المحتوى' : 'Report'}</span>
                  </span>
                </button>
              )}
            </div>

            {/* Comments Panel */}
            {renderCommentsSection()}
          </aside>

          {/* ==============================================================
           * ZONE 3 (DESKTOP >= 1280px): RELATED / UP-NEXT QUEUE & TAGS
           * ============================================================== */}
          <aside className="rl-queue-rail">
            <section className="card hm-widget-card">
              <div className="hm-widget-head">
                <ReelsIcon size={17} />
                <h3>{ar ? 'قائمة الريلز التالية' : 'Up Next Reels'}</h3>
              </div>

              <div className="stack" style={{ gap: '0.5rem' }}>
                {reels.slice(0, 8).map((r, idx) => (
                  <button
                    key={r.id}
                    type="button"
                    className={`rl-queue-item ${idx === activeIdx ? 'active' : ''}`}
                    onClick={() => setActiveIdx(idx)}
                  >
                    <Avatar name={r.author.fullName} mediaId={r.author.avatarMediaId} token={token} size="sm" />
                    <div style={{ flex: 1, minWidth: 0, textAlign: 'start' }}>
                      <div className="hm-trend-title">{r.caption || r.author.fullName}</div>
                      <div className="hm-trend-meta">
                        <span>{r.author.fullName}</span>
                        <span>·</span>
                        <span>{formatVideoClock(r.durationSeconds)}</span>
                        <span>·</span>
                        <span>{r.viewsCount} 👁</span>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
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

      {/* SHARE MODAL */}
      {shareModalReel && (
        <div
          className="fb-modal-backdrop"
          role="dialog"
          aria-modal="true"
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
              {shareModalReel.audience === 'public' && shareModalReel.author.accountVisibility === 'public' && (
                <>
                  <div className="form-group">
                    <label>{ar ? 'أضف تعليقًا لمشاركته في الموجز (اختياري)' : 'Add a note for your feed (optional)'}</label>
                    <input
                      className="input"
                      placeholder={ar ? 'اكتب تعليقك...' : 'Say something...'}
                      value={shareCaption}
                      onChange={(e) => setShareCaption(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-block"
                    disabled={busyAction}
                    onClick={() => void onConfirmShare(true)}
                  >
                    <ShareIcon size={16} />
                    <span>{ar ? 'مشاركة كمنشور في الموجز' : 'Share to Home Feed'}</span>
                  </button>
                </>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-block"
                disabled={busyAction}
                onClick={() => void onConfirmShare(false)}
              >
                {ar ? 'نسخ رابط الريلز' : 'Copy Reel Link'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODERATION REPORT MODAL */}
      {reportModalReel && (
        <div
          className="fb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) setReportModalReel(null);
          }}
        >
          <div className="fb-signup-modal">
            <header className="fb-signup-header">
              <div>
                <h2>{ar ? 'الإبلاغ عن ريلز مخالف' : 'Report Reel'}</h2>
                <p>{ar ? 'يُحال البلاغ لفريق الإشراف ويوثّق في سجل التدقيق.' : 'Submitted to moderation & audit trail.'}</p>
              </div>
              <button type="button" className="fb-circle-btn" onClick={() => setReportModalReel(null)}>
                <XIcon size={17} />
              </button>
            </header>
            <form onSubmit={onSubmitReport} className="fb-signup-body stack">
              <div className="form-group">
                <label>{ar ? 'سبب الإبلاغ' : 'Reason'}</label>
                <select
                  className="select"
                  value={reportReason}
                  onChange={(e) => setReportReason(e.target.value as ReelReportReason)}
                >
                  {REPORT_REASONS.map((r) => (
                    <option key={r.code} value={r.code}>
                      {ar ? r.ar : r.en}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                <label>{ar ? 'تفاصيل إضافية (اختياري)' : 'Additional details (optional)'}</label>
                <textarea
                  className="input"
                  rows={3}
                  maxLength={500}
                  value={reportDetails}
                  onChange={(e) => setReportDetails(e.target.value)}
                />
              </div>
              <button type="submit" className="btn btn-danger btn-block" disabled={busyAction}>
                <AlertTriangleIcon size={15} />
                <span>{ar ? 'إرسال البلاغ' : 'Submit Report'}</span>
              </button>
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
