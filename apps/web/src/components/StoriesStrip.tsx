'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest, apiUploadMedia, YamnaApiError } from '../lib/api';
import { Lang } from '../lib/i18n';
import { invalidateMediaStreamUrl, useMediaBlobUrl, useMediaStreamUrl } from '../lib/media-cache';
import { isAbortLikeError } from '../lib/query-client';
import { queryKeys } from '../lib/query-keys';
import { ChevronLeftIcon, ChevronRightIcon, EyeIcon, ImageIcon, PlusIcon, TrashIcon, XIcon } from './Icons';
import { Avatar } from './ui/Avatar';
import { MediaAssetItem } from './ui/MediaGrid';

export interface StoryDto {
  id: string;
  author: { id: string; username: string; fullName: string; avatarMediaId?: string | null };
  caption: string | null;
  bgGradient: string;
  mediaAssetId: string | null;
  mediaType: 'image' | 'video' | null;
  viewsCount: number;
  viewerHasSeen: boolean;
  canDelete: boolean;
  expiresAt: string;
  createdAt: string;
}

const STORY_GRADIENTS: Record<string, string> = {
  crimson: 'linear-gradient(155deg, #9C1332 0%, #D7193F 55%, #730B22 100%)',
  sunset: 'linear-gradient(155deg, #8A2C16 0%, #D96B27 55%, #3B1810 100%)',
  emerald: 'linear-gradient(155deg, #0E5A3E 0%, #1E8A5E 55%, #092F22 100%)',
  royal: 'linear-gradient(155deg, #1E2D5F 0%, #37519E 55%, #111833 100%)',
  slate: 'linear-gradient(155deg, #272B33 0%, #485060 55%, #14171C 100%)',
};

function shortStoryAge(iso: string, ar: boolean): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return ar ? 'الآن' : 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return ar ? `${mins} د` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  return ar ? `${hrs} س` : `${hrs}h`;
}

function StoryCardMediaBg({ mediaId, token }: { mediaId: string; token: string }) {
  const blobUrl = useMediaBlobUrl(mediaId, token);
  if (!blobUrl) return null;
  return <img src={blobUrl} alt="" className="hm-story-bg-img" />;
}

function StoryViewerMedia({ mediaId, mediaType, token }: { mediaId: string; mediaType: 'image' | 'video' | null; token: string }) {
  const isVideo = mediaType === 'video';
  const [videoRetrySeed, setVideoRetrySeed] = useState(0);
  const imageUrl = useMediaBlobUrl(isVideo ? null : mediaId, token);
  const videoUrl = useMediaStreamUrl(isVideo ? mediaId : null, token, videoRetrySeed);
  const resolvedUrl = isVideo ? videoUrl : imageUrl;

  useEffect(() => {
    setVideoRetrySeed(0);
  }, [mediaId]);

  if (!resolvedUrl) return <div className="ds-skel" style={{ width: '100%', height: 280, borderRadius: 12 }} />;
  if (isVideo) {
    return (
      <video
        controls
        autoPlay
        playsInline
        src={resolvedUrl}
        className="hm-story-viewer-media"
        onError={() => {
          if (videoRetrySeed === 0) {
            invalidateMediaStreamUrl(mediaId);
            setVideoRetrySeed(1);
          }
        }}
      />
    );
  }
  return <img src={resolvedUrl} alt="" className="hm-story-viewer-media" />;
}

export interface StoriesStripProps {
  lang: Lang;
  token: string;
  openCreatorSignal?: number;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

export function StoriesStrip({ lang, token, openCreatorSignal = 0, onFeedback }: StoriesStripProps) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const rowRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [uploadingMedia, setUploadingMedia] = useState(false);

  // Create Story Modal
  const [createOpen, setCreateOpen] = useState(false);
  const [caption, setCaption] = useState('');
  const [bgGradient, setBgGradient] = useState<'crimson' | 'sunset' | 'emerald' | 'royal' | 'slate'>('crimson');
  const [uploadedMedia, setUploadedMedia] = useState<MediaAssetItem | null>(null);

  // Full-Screen Story Viewer
  const [viewerIdx, setViewerIdx] = useState<number | null>(null);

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

  const storiesQuery = useQuery<StoryDto[]>({
    queryKey: queryKeys.stories.list(),
    enabled: Boolean(token),
    queryFn: async ({ signal }) => {
      const res = await apiRequest<StoryDto[]>('/stories', { token, lang, signal });
      return res.data;
    },
  });

  const stories = storiesQuery.data ?? [];

  const publishStoryMutation = useMutation({
    mutationFn: () =>
      apiRequest('/stories', {
        method: 'POST',
        token,
        lang,
        body: {
          ...(caption.trim() ? { caption: caption.trim() } : {}),
          ...(uploadedMedia ? { mediaAssetId: uploadedMedia.id } : {}),
          bgGradient,
        },
      }),
    onSuccess: () => {
      setCaption('');
      setUploadedMedia(null);
      setCreateOpen(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.stories.list() });
      onFeedback('success', ar ? 'تم نشر قصتك لمدة 24 ساعة.' : 'Your 24-hour story is now live.');
    },
    onError: (err) => handleErr(err),
  });

  const deleteStoryMutation = useMutation({
    mutationFn: (storyId: string) => apiRequest(`/stories/${storyId}`, { method: 'DELETE', token, lang }),
    onSuccess: () => {
      setViewerIdx(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.stories.list() });
      onFeedback('success', ar ? 'تم حذف القصة.' : 'Story deleted.');
    },
    onError: (err) => handleErr(err),
  });

  const busy = uploadingMedia || publishStoryMutation.isPending || deleteStoryMutation.isPending;

  useEffect(() => {
    if (openCreatorSignal > 0) {
      setCreateOpen(true);
    }
  }, [openCreatorSignal]);

  const openStoryAt = async (idx: number) => {
    setViewerIdx(idx);
    const story = stories[idx];
    if (story && !story.viewerHasSeen) {
      try {
        await apiRequest(`/stories/${story.id}/view`, { method: 'POST', token, lang });
        queryClient.setQueryData<StoryDto[]>(queryKeys.stories.list(), (prev) =>
          (prev ?? []).map((s) =>
            s.id === story.id ? { ...s, viewerHasSeen: true, viewsCount: s.viewsCount + 1 } : s,
          ),
        );
      } catch {
        // Non-blocking
      }
    }
  };

  const onUploadStoryMedia = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingMedia(true);
    try {
      const res = await apiUploadMedia<MediaAssetItem>(file, token, lang);
      setUploadedMedia(res.data);
    } catch (err) {
      handleErr(err);
    } finally {
      e.target.value = '';
      setUploadingMedia(false);
    }
  };

  const onPublishStory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!caption.trim() && !uploadedMedia) return;
    await publishStoryMutation.mutateAsync().catch(() => undefined);
  };

  const onDeleteStory = async (storyId: string) => {
    await deleteStoryMutation.mutateAsync(storyId).catch(() => undefined);
  };

  const scrollRow = () => {
    if (!rowRef.current) return;
    rowRef.current.scrollBy({ left: ar ? -240 : 240, behavior: 'smooth' });
  };

  const activeStory = viewerIdx !== null ? stories[viewerIdx] ?? null : null;

  return (
    <>
      <section className="card hm-stories-card" aria-label={ar ? 'القصص اليومية' : 'Daily Stories'}>
        <div ref={rowRef} className="hm-stories-row">
          {/* Exact home.jpg Crimson "إنشاء قصة" Card */}
          <button
            type="button"
            className="hm-story-tile hm-story-create"
            onClick={() => setCreateOpen(true)}
          >
            <span className="hm-story-plus-circle">
              <PlusIcon size={22} />
            </span>
            <span className="hm-story-create-label">{ar ? 'إنشاء قصة' : 'Create Story'}</span>
          </button>

          {/* Active 24h Stories from PostgreSQL */}
          {stories.map((story, idx) => (
            <button
              key={story.id}
              type="button"
              className={`hm-story-tile ${story.viewerHasSeen ? 'seen' : ''}`}
              style={{ background: STORY_GRADIENTS[story.bgGradient] ?? STORY_GRADIENTS.crimson }}
              onClick={() => void openStoryAt(idx)}
            >
              {story.mediaAssetId && story.mediaType !== 'video' && (
                <StoryCardMediaBg mediaId={story.mediaAssetId} token={token} />
              )}
              <div className="hm-story-scrim" />

              <span className={`hm-story-avatar-ring ${story.viewerHasSeen ? 'seen' : ''}`}>
                <Avatar name={story.author.fullName} mediaId={story.author.avatarMediaId} token={token} size="sm" />
              </span>

              {!story.mediaAssetId && story.caption && (
                <span className="hm-story-mini-caption" dir="auto">{story.caption}</span>
              )}

              <div className="hm-story-footer">
                <span className="hm-story-author" dir="auto">{story.author.fullName}</span>
                <span className="hm-story-age">{shortStoryAge(story.createdAt, ar)}</span>
              </div>
            </button>
          ))}
        </div>

        {stories.length >= 3 && (
          <button
            type="button"
            className="hm-stories-next-btn"
            aria-label={ar ? 'المزيد من القصص' : 'Scroll stories'}
            onClick={scrollRow}
          >
            {ar ? <ChevronLeftIcon size={18} /> : <ChevronRightIcon size={18} />}
          </button>
        )}
      </section>

      {/* Create Story Modal */}
      {createOpen && (
        <div
          className="fb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) setCreateOpen(false);
          }}
        >
          <div className="fb-signup-modal">
            <header className="fb-signup-header">
              <div>
                <h2>{ar ? 'إنشاء قصة جديدة (24 ساعة)' : 'Create 24h Story'}</h2>
                <p>{ar ? 'شارك لحظتك مع مجتمع يمنا بصورة أو نص مميز.' : 'Share a moment with a photo or styled note.'}</p>
              </div>
              <button type="button" className="fb-circle-btn" onClick={() => setCreateOpen(false)}>
                <XIcon size={17} />
              </button>
            </header>

            <div className="fb-signup-body">
              <div
                className="hm-story-preview"
                style={{ background: STORY_GRADIENTS[bgGradient] }}
              >
                {uploadedMedia && uploadedMedia.mediaType !== 'video' && (
                  <StoryCardMediaBg mediaId={uploadedMedia.id} token={token} />
                )}
                <div className="hm-story-scrim" />
                <p className="hm-story-preview-text">
                  {caption.trim() || (ar ? 'اكتب نص قصتك هنا...' : 'Your story caption appears here...')}
                </p>
              </div>

              <form onSubmit={onPublishStory} style={{ marginTop: '0.85rem' }}>
                <div className="form-group">
                  <label>{ar ? 'نص القصة' : 'Story Caption'}</label>
                  <textarea
                    className="input"
                    rows={2}
                    maxLength={500}
                    placeholder={ar ? 'بماذا ترغب أن تشارك اليوم؟' : 'Share what is happening...'}
                    value={caption}
                    onChange={(e) => setCaption(e.target.value)}
                  />
                </div>

                <div className="form-group">
                  <label>{ar ? 'لون الخلفية' : 'Backdrop Style'}</label>
                  <div className="row-inline">
                    {(['crimson', 'sunset', 'emerald', 'royal', 'slate'] as const).map((g) => (
                      <button
                        key={g}
                        type="button"
                        className={`hm-swatch-btn ${bgGradient === g ? 'active' : ''}`}
                        style={{ background: STORY_GRADIENTS[g] }}
                        onClick={() => setBgGradient(g)}
                        aria-label={g}
                      />
                    ))}
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
                      style={{ display: 'none' }}
                      onChange={onUploadStoryMedia}
                    />
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ marginInlineStart: 'auto' }}
                      disabled={busy}
                      onClick={() => fileRef.current?.click()}
                    >
                      <ImageIcon size={15} />
                      <span>{uploadedMedia ? (ar ? 'تغيير الوسيط ✓' : 'Change Media ✓') : ar ? 'إرفاق صورة/فيديو' : 'Add Photo'}</span>
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  className="btn btn-primary btn-block"
                  disabled={busy || (!caption.trim() && !uploadedMedia)}
                >
                  {ar ? 'نشر القصة الآن' : 'Publish Story'}
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Full-Screen Story Viewer */}
      {activeStory && viewerIdx !== null && (
        <div
          className="ds-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) setViewerIdx(null);
          }}
        >
          <button type="button" className="ds-lightbox-close" onClick={() => setViewerIdx(null)}>
            <XIcon size={20} />
          </button>

          {stories.length > 1 && (
            <>
              <button
                type="button"
                className="ds-lightbox-nav prev"
                onClick={() => void openStoryAt((viewerIdx - 1 + stories.length) % stories.length)}
              >
                {ar ? <ChevronRightIcon size={22} /> : <ChevronLeftIcon size={22} />}
              </button>
              <button
                type="button"
                className="ds-lightbox-nav next"
                onClick={() => void openStoryAt((viewerIdx + 1) % stories.length)}
              >
                {ar ? <ChevronLeftIcon size={22} /> : <ChevronRightIcon size={22} />}
              </button>
            </>
          )}

          <div
            className="hm-story-viewer-card"
            style={{ background: STORY_GRADIENTS[activeStory.bgGradient] ?? STORY_GRADIENTS.crimson }}
          >
            <div className="hm-story-viewer-top">
              <div className="post-author-row">
                <Avatar name={activeStory.author.fullName} mediaId={activeStory.author.avatarMediaId} token={token} size="sm" />
                <div>
                  <strong style={{ color: '#ffffff', fontSize: '0.92rem' }}>{activeStory.author.fullName}</strong>
                  <div style={{ color: 'rgba(255,255,255,0.8)', fontSize: '0.75rem' }}>
                    {shortStoryAge(activeStory.createdAt, ar)} · <EyeIcon size={12} /> {activeStory.viewsCount}
                  </div>
                </div>
              </div>
              {activeStory.canDelete && (
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={busy}
                  onClick={() => void onDeleteStory(activeStory.id)}
                >
                  <TrashIcon size={14} />
                </button>
              )}
            </div>

            <div className="hm-story-viewer-body">
              {activeStory.mediaAssetId && (
                <StoryViewerMedia
                  mediaId={activeStory.mediaAssetId}
                  mediaType={activeStory.mediaType}
                  token={token}
                />
              )}
              {activeStory.caption && <p className="hm-story-viewer-caption">{activeStory.caption}</p>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
