'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  ClockIcon,
  EyeIcon,
  GlobeIcon,
  LockIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SendIcon,
  ShieldIcon,
  TrashIcon,
  UsersIcon,
  VolumeOffIcon,
  VolumeOnIcon,
  XIcon,
} from '../../../components/Icons';
import { Avatar } from '../../../components/ui/Avatar';
import { apiRequest, YamnaApiError } from '../../../lib/api';
import { formatCompactCount } from '../../../lib/format';
import type { Lang } from '../../../lib/i18n';
import { invalidateMediaStreamUrl, useMediaBlobUrl, useMediaStreamUrl } from '../../../lib/media-cache';
import { queryKeys } from '../../../lib/query-keys';
import { isPlainLeftClick, profileHref } from '../../../lib/routes';
import { useReportContent } from '../../reports/ReportProvider';
import {
  shortStoryAge,
  STORY_GRADIENTS,
  STORY_REACTION_EMOJI,
  STORY_REACTIONS_LIST,
  StoryAuthorGroup,
  storyAudienceLabel,
  StoryDto,
  StoryReactionType,
  StoryViewersResponseDto,
} from '../types';

const SLIDE_DURATION_MS = 6500;

interface FloatingBurst {
  id: number;
  emoji: string;
  offsetPct: number;
}

function ViewerMediaCanvas({
  mediaId,
  mediaType,
  token,
  paused,
  muted,
  onVideoEnded,
}: {
  mediaId: string;
  mediaType: 'image' | 'video' | null;
  token: string;
  paused: boolean;
  muted: boolean;
  onVideoEnded: () => void;
}) {
  const isVideo = mediaType === 'video';
  const [retrySeed, setRetrySeed] = useState(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imageUrl = useMediaBlobUrl(isVideo ? null : mediaId, token);
  const videoUrl = useMediaStreamUrl(isVideo ? mediaId : null, token, retrySeed);
  const resolved = isVideo ? videoUrl : imageUrl;

  useEffect(() => {
    setRetrySeed(0);
  }, [mediaId]);

  useEffect(() => {
    if (!isVideo || !videoRef.current) return;
    if (paused) videoRef.current.pause();
    else void videoRef.current.play().catch(() => undefined);
  }, [isVideo, paused]);

  if (!resolved) {
    return <div className="ds-skel ym-sty-media-skel" />;
  }

  if (isVideo) {
    return (
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={muted}
        src={resolved}
        className="ym-sty-canvas-img"
        onEnded={onVideoEnded}
        onError={() => {
          if (retrySeed === 0) {
            invalidateMediaStreamUrl(mediaId);
            setRetrySeed(1);
          }
        }}
      />
    );
  }

  return <img src={resolved} alt="" className="ym-sty-canvas-img" />;
}

export interface StoryViewerModalProps {
  lang: Lang;
  token: string;
  currentUserId: string;
  groups: StoryAuthorGroup[];
  initialGroupIndex: number;
  initialMode?: 'active' | 'archive';
  onClose: () => void;
  onOpenCreate: () => void;
  onInspectProfile?: (username: string) => void;
  onDeleteStory: (storyId: string) => Promise<void>;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

export function StoryViewerModal({
  lang,
  token,
  currentUserId,
  groups,
  initialGroupIndex,
  initialMode = 'active',
  onClose,
  onOpenCreate,
  onInspectProfile,
  onDeleteStory,
  onFeedback,
}: StoryViewerModalProps) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const { openReport } = useReportContent();

  const [sidebarMode, setSidebarMode] = useState<'active' | 'archive'>(initialMode);
  const [groupIdx, setGroupIdx] = useState(Math.max(0, Math.min(initialGroupIndex, Math.max(0, groups.length - 1))));
  const [slideIdx, setSlideIdx] = useState(0);
  const [archiveIdx, setArchiveIdx] = useState(0);

  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  const [progress, setProgress] = useState(0);
  const [replyText, setReplyText] = useState('');
  const [sendingReply, setSendingReply] = useState(false);
  const [replyFocused, setReplyFocused] = useState(false);
  const [viewersOpen, setViewersOpen] = useState(false);
  const [bursts, setBursts] = useState<FloatingBurst[]>([]);

  const markedViewedRef = useRef<Set<string>>(new Set());

  // Owner Archive query (loaded when viewing archive tab)
  const archiveQuery = useQuery<StoryDto[]>({
    queryKey: ['stories', 'archive'],
    enabled: Boolean(token && sidebarMode === 'archive'),
    staleTime: 20_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<StoryDto[]>('/stories/archive', { token, lang, signal });
      return res.data;
    },
  });

  const archiveStories = archiveQuery.data ?? [];

  // Resolve current story + slide count
  const activeGroup = sidebarMode === 'active' ? groups[groupIdx] ?? null : null;
  const activeSlides = useMemo(
    () => (sidebarMode === 'archive' ? archiveStories : activeGroup?.stories ?? []),
    [sidebarMode, archiveStories, activeGroup],
  );
  const currentSlideIdx = sidebarMode === 'archive' ? archiveIdx : slideIdx;
  const activeStory = activeSlides[currentSlideIdx] ?? null;
  const isOwner = Boolean(activeStory && activeStory.author.id === currentUserId);

  // Owner Viewers & Reactions Insights Query
  const viewersQuery = useQuery<StoryViewersResponseDto>({
    queryKey: ['stories', 'viewers', activeStory?.id],
    enabled: Boolean(token && activeStory && isOwner && viewersOpen),
    staleTime: 10_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<StoryViewersResponseDto>(`/stories/${activeStory!.id}/viewers`, {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  // When selecting an author group, jump to their first UNSEEN slide (Facebook behavior!)
  const selectAuthorGroup = useCallback(
    (nextGroupIdx: number) => {
      const target = groups[nextGroupIdx];
      if (!target) return;
      setSidebarMode('active');
      setGroupIdx(nextGroupIdx);
      const firstUnseen = target.stories.findIndex((s) => !s.viewerHasSeen);
      setSlideIdx(firstUnseen >= 0 ? firstUnseen : 0);
      setProgress(0);
      setViewersOpen(false);
      setReplyText('');
    },
    [groups],
  );

  // Initial unseen slide jump on mount
  useEffect(() => {
    if (initialMode === 'active' && groups[initialGroupIndex]) {
      const firstUnseen = groups[initialGroupIndex].stories.findIndex((s) => !s.viewerHasSeen);
      if (firstUnseen > 0) setSlideIdx(firstUnseen);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Navigation: Next Slide -> Next Author -> Close
  const goNext = useCallback(() => {
    setProgress(0);
    setViewersOpen(false);
    setReplyText('');
    if (sidebarMode === 'archive') {
      if (archiveIdx + 1 < archiveStories.length) setArchiveIdx((i) => i + 1);
      else onClose();
      return;
    }
    if (activeGroup && slideIdx + 1 < activeGroup.stories.length) {
      setSlideIdx((i) => i + 1);
      return;
    }
    if (groupIdx + 1 < groups.length) {
      selectAuthorGroup(groupIdx + 1);
    } else {
      onClose();
    }
  }, [sidebarMode, archiveIdx, archiveStories.length, activeGroup, slideIdx, groupIdx, groups.length, selectAuthorGroup, onClose]);

  const goPrev = useCallback(() => {
    setProgress(0);
    setViewersOpen(false);
    setReplyText('');
    if (sidebarMode === 'archive') {
      if (archiveIdx > 0) setArchiveIdx((i) => i - 1);
      return;
    }
    if (slideIdx > 0) {
      setSlideIdx((i) => i - 1);
      return;
    }
    if (groupIdx > 0) {
      const prevGroup = groups[groupIdx - 1];
      setGroupIdx(groupIdx - 1);
      setSlideIdx(Math.max(0, (prevGroup?.stories.length ?? 1) - 1));
    }
  }, [sidebarMode, archiveIdx, slideIdx, groupIdx, groups]);

  // Mark story viewed automatically
  useEffect(() => {
    if (!activeStory || activeStory.isExpired || activeStory.viewerHasSeen) return;
    if (markedViewedRef.current.has(activeStory.id)) return;
    markedViewedRef.current.add(activeStory.id);

    void apiRequest(`/stories/${activeStory.id}/view`, { method: 'POST', token, lang })
      .then(() => {
        queryClient.setQueryData<StoryDto[]>(queryKeys.stories.list(), (prev) =>
          (prev ?? []).map((s) =>
            s.id === activeStory.id ? { ...s, viewerHasSeen: true, viewsCount: s.viewsCount + 1 } : s,
          ),
        );
      })
      .catch(() => undefined);
  }, [activeStory, token, lang, queryClient]);

  // Smooth Auto-Advancing Progress Timer (paused when user pauses, types reply, opens viewers, or watches archive)
  const effectivePaused = paused || replyFocused || viewersOpen || sidebarMode === 'archive' || !activeStory;

  useEffect(() => {
    if (effectivePaused || activeStory?.mediaType === 'video') return;
    const startAt = performance.now() - (progress / 100) * SLIDE_DURATION_MS;
    let rafId = 0;

    const tick = (now: number) => {
      const pct = Math.min(100, ((now - startAt) / SLIDE_DURATION_MS) * 100);
      setProgress(pct);
      if (pct >= 100) {
        goNext();
        return;
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectivePaused, activeStory?.id, activeStory?.mediaType, goNext]);

  // Keyboard shortcuts (Escape, Space, ArrowLeft, ArrowRight)
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        onClose();
        return;
      }
      if (replyFocused) return;
      if (ev.key === ' ') {
        ev.preventDefault();
        setPaused((p) => !p);
      } else if (ev.key === 'ArrowRight') {
        if (ar) goPrev();
        else goNext();
      } else if (ev.key === 'ArrowLeft') {
        if (ar) goNext();
        else goPrev();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ar, goNext, goPrev, onClose, replyFocused]);

  // Reaction handler with instant floating emoji burst
  const handleReact = async (reactionType: StoryReactionType) => {
    if (!activeStory || activeStory.isExpired) return;
    const emoji = STORY_REACTION_EMOJI[reactionType];
    const burstId = Date.now() + Math.random();
    setBursts((prev) => [...prev, { id: burstId, emoji, offsetPct: 30 + Math.random() * 40 }]);
    window.setTimeout(() => {
      setBursts((prev) => prev.filter((b) => b.id !== burstId));
    }, 950);

    try {
      const res = await apiRequest<{
        storyId: string;
        viewerReaction: StoryReactionType | null;
        reactionsCount: number;
      }>(`/stories/${activeStory.id}/react`, {
        method: 'POST',
        token,
        lang,
        body: { reactionType },
      });

      queryClient.setQueryData<StoryDto[]>(queryKeys.stories.list(), (prev) =>
        (prev ?? []).map((s) =>
          s.id === activeStory.id
            ? {
                ...s,
                viewerReaction: res.data.viewerReaction,
                reactionsCount: res.data.reactionsCount,
                viewerHasSeen: true,
              }
            : s,
        ),
      );
      void queryClient.invalidateQueries({ queryKey: ['stories', 'viewers', activeStory.id] });
    } catch (err) {
      if (err instanceof YamnaApiError) onFeedback('error', `[${err.code}] ${err.localized(lang)}`);
    }
  };

  // Direct Message Story Reply handler
  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeStory || !replyText.trim() || sendingReply) return;
    setSendingReply(true);
    try {
      await apiRequest(`/stories/${activeStory.id}/reply`, {
        method: 'POST',
        token,
        lang,
        body: { bodyText: replyText.trim() },
      });
      setReplyText('');
      setReplyFocused(false);
      onFeedback('success', ar ? 'تم إرسال ردك إلى المحادثات بنجاح ✓' : 'Reply sent to messages ✓');
    } catch (err) {
      if (err instanceof YamnaApiError) onFeedback('error', `[${err.code}] ${err.localized(lang)}`);
      else if (err instanceof Error) onFeedback('error', err.message);
    } finally {
      setSendingReply(false);
    }
  };

  const handleDeleteCurrent = async () => {
    if (!activeStory) return;
    await onDeleteStory(activeStory.id);
    void queryClient.invalidateQueries({ queryKey: ['stories', 'archive'] });
    if (activeSlides.length <= 1 && groups.length <= 1) {
      onClose();
    } else {
      goNext();
    }
  };

  return (
    <div
      className="ym-sty-viewer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={ar ? 'عارض القصص' : 'Stories Viewer'}
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      {/* Desktop Left/Start Sidebar — Facebook "All Stories" & "My Archive" */}
      <aside className="ym-sty-viewer-sidebar">
        <div className="ym-sty-vs-head">
          <div className="row-inline" style={{ justifyContent: 'space-between', width: '100%' }}>
            <h2>{ar ? 'القصص' : 'Stories'}</h2>
            <button type="button" className="ym-sty-vs-close" onClick={onClose} aria-label={ar ? 'إغلاق' : 'Close'}>
              <XIcon size={18} />
            </button>
          </div>
          <div className="ym-sty-vs-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={sidebarMode === 'active'}
              className={`ym-sty-vs-tab ${sidebarMode === 'active' ? 'active' : ''}`}
              onClick={() => setSidebarMode('active')}
            >
              {ar ? 'القصص النشطة' : 'All Stories'}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sidebarMode === 'archive'}
              className={`ym-sty-vs-tab ${sidebarMode === 'archive' ? 'active' : ''}`}
              onClick={() => {
                setSidebarMode('archive');
                setArchiveIdx(0);
                setViewersOpen(false);
              }}
            >
              <ClockIcon size={14} /> {ar ? 'أرشيفي' : 'Archive'}
            </button>
          </div>
        </div>

        {/* Create Story Shortcut Row */}
        <button
          type="button"
          className="ym-sty-vs-create-btn"
          onClick={() => {
            onClose();
            onOpenCreate();
          }}
        >
          <span className="ym-sty-vs-plus">
            <PlusIcon size={18} />
          </span>
          <div>
            <strong>{ar ? 'إنشاء قصة جديدة' : 'Create a Story'}</strong>
            <span>{ar ? 'شارك صورة أو نصاً لمدة 24 ساعة' : 'Share a photo or write something'}</span>
          </div>
        </button>

        {/* Scrollable List: Active Author Buckets OR Owner Archive */}
        <div className="ym-sty-vs-list">
          {sidebarMode === 'active' ? (
            <>
              <div className="ym-sty-vs-section-lbl">{ar ? 'جميع القصص' : 'All Stories'}</div>
              {groups.map((grp, idx) => (
                <button
                  key={grp.author.id}
                  type="button"
                  className={`ym-sty-vs-item ${idx === groupIdx ? 'active' : ''}`}
                  onClick={() => selectAuthorGroup(idx)}
                >
                  <span className={`ym-sty-vs-ring ${grp.hasUnseen ? 'unseen' : 'seen'}`}>
                    <Avatar name={grp.author.fullName} mediaId={grp.author.avatarMediaId} token={token} size="md" />
                  </span>
                  <div className="ym-sty-vs-item-meta">
                    <strong dir="auto">
                      {grp.isOwn ? (ar ? 'قصتك' : 'Your Story') : grp.author.fullName}
                    </strong>
                    <span>
                      {grp.unseenCount > 0 ? (
                        <em className="ym-sty-new-pill">
                          {grp.unseenCount} {ar ? 'جديد' : 'new'}
                        </em>
                      ) : (
                        `${grp.stories.length} ${ar ? 'شرائح' : 'slides'}`
                      )}{' '}
                      · {shortStoryAge(grp.latestStory.createdAt, ar)}
                    </span>
                  </div>
                </button>
              ))}
            </>
          ) : (
            <>
              <div className="ym-sty-vs-section-lbl">
                {ar ? `أرشيف قصصك (${archiveStories.length})` : `Your Story Archive (${archiveStories.length})`}
              </div>
              {archiveQuery.isPending ? (
                <div className="ds-skel" style={{ height: 54, borderRadius: 10, margin: '0.5rem' }} />
              ) : archiveStories.length === 0 ? (
                <p style={{ padding: '0.75rem', fontSize: '0.84rem', color: 'var(--yamna-text-secondary)', margin: 0 }}>
                  {ar ? 'لا توجد قصص مؤرشفة بعد.' : 'No archived stories yet.'}
                </p>
              ) : (
                archiveStories.map((st, idx) => (
                  <button
                    key={st.id}
                    type="button"
                    className={`ym-sty-vs-item ${idx === archiveIdx ? 'active' : ''}`}
                    onClick={() => {
                      setArchiveIdx(idx);
                      setViewersOpen(false);
                    }}
                  >
                    <span
                      className="ym-sty-arch-swatch"
                      style={{ background: STORY_GRADIENTS[st.bgGradient] ?? STORY_GRADIENTS.crimson }}
                    />
                    <div className="ym-sty-vs-item-meta">
                      <strong dir="auto">{st.caption || (ar ? 'قصة مصورة' : 'Media Story')}</strong>
                      <span>
                        <EyeIcon size={11} /> {st.viewsCount} · {st.isExpired ? (ar ? 'منتهية' : 'Archived') : (ar ? 'نشطة' : 'Active')} ·{' '}
                        {shortStoryAge(st.createdAt, ar)}
                      </span>
                    </div>
                  </button>
                ))
              )}
            </>
          )}
        </div>
      </aside>

      {/* Main Immersive Stage */}
      <div className="ym-sty-viewer-stage">
        {/* Desktop Prev / Next Navigation Arrows */}
        <button
          type="button"
          className="ym-sty-stage-nav prev"
          aria-label={ar ? 'القصة السابقة' : 'Previous story'}
          onClick={goPrev}
        >
          {ar ? <ChevronRightIcon size={24} /> : <ChevronLeftIcon size={24} />}
        </button>
        <button
          type="button"
          className="ym-sty-stage-nav next"
          aria-label={ar ? 'القصة التالية' : 'Next story'}
          onClick={goNext}
        >
          {ar ? <ChevronLeftIcon size={24} /> : <ChevronRightIcon size={24} />}
        </button>

        {!activeStory ? (
          <div className="ym-sty-empty-stage">
            <p>{ar ? 'لا توجد قصص لعرضها هنا.' : 'No stories to display.'}</p>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                onClose();
                onOpenCreate();
              }}
            >
              {ar ? 'إنشاء أول قصة' : 'Create Story'}
            </button>
          </div>
        ) : (
          <div
            className="ym-sty-phone-card"
            style={{ background: STORY_GRADIENTS[activeStory.bgGradient] ?? STORY_GRADIENTS.crimson }}
          >
            {/* Background Media if present */}
            {activeStory.mediaAssetId && (
              <ViewerMediaCanvas
                mediaId={activeStory.mediaAssetId}
                mediaType={activeStory.mediaType}
                token={token}
                paused={effectivePaused}
                muted={muted}
                onVideoEnded={goNext}
              />
            )}
            <div className="ym-sty-canvas-scrim" />

            {/* Invisible Tap Navigation Zones (Start = Prev, End = Next) */}
            <div className="ym-sty-tap-zones" aria-hidden="true">
              <div className="ym-sty-tap-zone" onClick={goPrev} />
              <div
                className="ym-sty-tap-zone center"
                onMouseDown={() => setPaused(true)}
                onMouseUp={() => setPaused(false)}
                onTouchStart={() => setPaused(true)}
                onTouchEnd={() => setPaused(false)}
              />
              <div className="ym-sty-tap-zone" onClick={goNext} />
            </div>

            {/* Top Chrome: Segmented Progress Bars + Author Header + Controls */}
            <div className="ym-sty-card-top">
              <div className="ym-sty-prog-row">
                {activeSlides.map((s, i) => (
                  <div key={s.id} className="ym-sty-prog-seg">
                    <div
                      className="ym-sty-prog-fill"
                      style={{
                        width:
                          i < currentSlideIdx
                            ? '100%'
                            : i === currentSlideIdx
                              ? `${sidebarMode === 'archive' ? 100 : progress}%`
                              : '0%',
                      }}
                    />
                  </div>
                ))}
              </div>

              <div className="ym-sty-viewer-header">
                <a
                  href={profileHref(activeStory.author.username)}
                  className="ym-sty-viewer-author-link"
                  onClick={(e) => {
                    if (!isPlainLeftClick(e)) return;
                    e.preventDefault();
                    onClose();
                    onInspectProfile?.(activeStory.author.username);
                  }}
                >
                  <Avatar
                    name={activeStory.author.fullName}
                    mediaId={activeStory.author.avatarMediaId}
                    token={token}
                    size="sm"
                  />
                  <div className="ym-sty-viewer-meta-txt">
                    <strong dir="auto">{activeStory.author.fullName}</strong>
                    <span>
                      {shortStoryAge(activeStory.createdAt, ar)} ·{' '}
                      {activeStory.audience === 'public' ? (
                        <GlobeIcon size={11} />
                      ) : activeStory.audience === 'close_friends' ? (
                        <ShieldIcon size={11} />
                      ) : (
                        <UsersIcon size={11} />
                      )}{' '}
                      {storyAudienceLabel(activeStory.audience, ar)}
                    </span>
                  </div>
                </a>

                <div className="ym-sty-viewer-ctrls">
                  {sidebarMode === 'active' && (
                    <button
                      type="button"
                      className="ym-sty-ctrl-btn"
                      onClick={() => setPaused((p) => !p)}
                      aria-label={paused ? (ar ? 'تشغيل' : 'Play') : (ar ? 'إيقاف مؤقت' : 'Pause')}
                    >
                      {paused ? <PlayIcon size={16} /> : <PauseIcon size={16} />}
                    </button>
                  )}
                  {activeStory.mediaType === 'video' && (
                    <button
                      type="button"
                      className="ym-sty-ctrl-btn"
                      onClick={() => setMuted((m) => !m)}
                      aria-label={muted ? (ar ? 'تشغيل الصوت' : 'Unmute') : (ar ? 'كتم الصوت' : 'Mute')}
                    >
                      {muted ? <VolumeOffIcon size={16} /> : <VolumeOnIcon size={16} />}
                    </button>
                  )}
                  {!isOwner && (
                    <button
                      type="button"
                      className="ym-sty-ctrl-btn danger"
                      data-report-story-btn="true"
                      onClick={() => {
                        setPaused(true);
                        openReport({
                          targetType: 'story',
                          targetId: activeStory.id,
                          targetOwnerId: activeStory.author.id,
                          targetOwnerName: activeStory.author.fullName,
                          targetOwnerUsername: activeStory.author.username,
                          targetPreview: activeStory.caption ?? (ar ? 'قصة مصورة (24 ساعة)' : '24h Story'),
                        });
                      }}
                      aria-label={ar ? 'إبلاغ عن القصة' : 'Report story'}
                      title={ar ? 'إبلاغ عن محتوى مسيء' : 'Report abusive content'}
                    >
                      <AlertTriangleIcon size={15} />
                    </button>
                  )}
                  {activeStory.canDelete && (
                    <button
                      type="button"
                      className="ym-sty-ctrl-btn danger"
                      onClick={() => void handleDeleteCurrent()}
                      aria-label={ar ? 'حذف القصة' : 'Delete story'}
                    >
                      <TrashIcon size={15} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="ym-sty-ctrl-btn ym-sty-mobile-close-btn"
                    onClick={onClose}
                    aria-label={ar ? 'إغلاق العارض' : 'Close viewer'}
                  >
                    <XIcon size={17} />
                  </button>
                </div>
              </div>
            </div>

            {/* Center Sticker + Styled Caption */}
            <div className="ym-sty-canvas-center">
              {activeStory.stickerText && (
                <div className="ym-sty-sticker-badge" dir="auto">
                  {activeStory.stickerText}
                </div>
              )}
              {activeStory.caption && (
                <p className={`ym-sty-canvas-caption font-${activeStory.fontStyle}`} dir="auto">
                  {activeStory.caption}
                </p>
              )}
            </div>

            {/* Floating Emoji Burst Animations */}
            {bursts.length > 0 && (
              <div className="ym-sty-burst-layer" aria-hidden="true">
                {bursts.map((b) => (
                  <span key={b.id} className="ym-sty-burst-emoji" style={{ insetInlineStart: `${b.offsetPct}%` }}>
                    {b.emoji}
                  </span>
                ))}
              </div>
            )}

            {/* Bottom Interactive Dock (Owner Viewers Bar OR Visitor Reply + 6 Quick Reactions) */}
            <div className="ym-sty-card-bottom">
              {isOwner ? (
                <button
                  type="button"
                  className="ym-sty-owner-insights-bar"
                  onClick={() => setViewersOpen((v) => !v)}
                  aria-expanded={viewersOpen}
                >
                  <span className="row-inline" style={{ gap: '0.5rem' }}>
                    <EyeIcon size={16} />
                    <strong>
                      {formatCompactCount(activeStory.viewsCount, lang)} {ar ? 'مشاهدة' : 'viewers'}
                    </strong>
                    {activeStory.reactionsCount > 0 && (
                      <span>
                        · ❤️ {formatCompactCount(activeStory.reactionsCount, lang)}
                      </span>
                    )}
                  </span>
                  <span className="row-inline" style={{ gap: '0.25rem', fontSize: '0.78rem' }}>
                    <span>{ar ? 'عرض التفاصيل' : 'View insights'}</span>
                    <ChevronUpIcon size={15} />
                  </span>
                </button>
              ) : (
                <>
                  {/* Direct Reply to Story (Sends Real DM) */}
                  {activeStory.allowReplies ? (
                    <form className="ym-sty-reply-form" onSubmit={(e) => void handleSendReply(e)}>
                      <input
                        className="ym-sty-reply-input"
                        dir={replyText ? 'auto' : undefined}
                        placeholder={
                          ar
                            ? `رد على ${activeStory.author.fullName.split(/\s+/)[0]}...`
                            : `Reply to ${activeStory.author.fullName.split(/\s+/)[0]}...`
                        }
                        value={replyText}
                        onFocus={() => setReplyFocused(true)}
                        onBlur={() => setReplyFocused(false)}
                        onChange={(e) => setReplyText(e.target.value)}
                      />
                      {replyText.trim().length > 0 && (
                        <button
                          type="submit"
                          className="ym-sty-reply-send"
                          disabled={sendingReply}
                          aria-label={ar ? 'إرسال الرد' : 'Send reply'}
                        >
                          <SendIcon size={15} />
                        </button>
                      )}
                    </form>
                  ) : (
                    <div className="ym-sty-replies-off">
                      <LockIcon size={13} /> {ar ? 'الردود مغلقة على هذه القصة' : 'Replies are turned off'}
                    </div>
                  )}

                  {/* 6 Facebook Quick Emoji Reactions */}
                  <div className="ym-sty-quick-reacts" role="group" aria-label={ar ? 'تفاعلات سريعة' : 'Quick reactions'}>
                    {STORY_REACTIONS_LIST.map((r) => (
                      <button
                        key={r.type}
                        type="button"
                        className={`ym-sty-react-btn ${activeStory.viewerReaction === r.type ? 'active' : ''}`}
                        title={ar ? r.ar : r.en}
                        aria-label={ar ? r.ar : r.en}
                        onClick={() => void handleReact(r.type)}
                      >
                        {r.emoji}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* Owner Slide-Up Viewers & Reactions Sheet */}
            {isOwner && viewersOpen && (
              <div className="ym-sty-viewers-sheet">
                <div className="ym-sty-viewers-head">
                  <strong>
                    {ar
                      ? `المشاهدون والتفاعلات (${activeStory.viewsCount})`
                      : `Story Viewers & Reactions (${activeStory.viewsCount})`}
                  </strong>
                  <button
                    type="button"
                    className="ds-icon-ghost-btn"
                    onClick={() => setViewersOpen(false)}
                    aria-label={ar ? 'إغلاق القائمة' : 'Close viewers'}
                  >
                    <XIcon size={16} />
                  </button>
                </div>
                <div className="ym-sty-viewers-body">
                  {viewersQuery.isPending ? (
                    <div className="ds-skel" style={{ height: 48, borderRadius: 10 }} />
                  ) : (viewersQuery.data?.viewers.length ?? 0) === 0 ? (
                    <p className="ym-sty-viewers-empty">
                      {ar ? 'لم يشاهد أحد هذه القصة بعد.' : 'No viewers yet.'}
                    </p>
                  ) : (
                    viewersQuery.data!.viewers.map((v) => (
                      <a
                        key={v.user.id}
                        href={profileHref(v.user.username)}
                        className="ym-sty-viewer-row"
                        onClick={(e) => {
                          if (!isPlainLeftClick(e)) return;
                          e.preventDefault();
                          onClose();
                          onInspectProfile?.(v.user.username);
                        }}
                      >
                        <Avatar name={v.user.fullName} mediaId={v.user.avatarMediaId} token={token} size="sm" />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <strong dir="auto">{v.user.fullName}</strong>
                          <span>{shortStoryAge(v.viewedAt, ar)}</span>
                        </div>
                        {v.reactionType && (
                          <span className="ym-sty-viewer-emoji" title={v.reactionType}>
                            {STORY_REACTION_EMOJI[v.reactionType]}
                          </span>
                        )}
                      </a>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
