'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  PlusIcon,
} from '../../../components/Icons';
import { Avatar } from '../../../components/ui/Avatar';
import { apiRequest, YamnaApiError } from '../../../lib/api';
import type { Lang } from '../../../lib/i18n';
import { useMediaBlobUrl } from '../../../lib/media-cache';
import { isAbortLikeError } from '../../../lib/query-client';
import { queryKeys } from '../../../lib/query-keys';
import {
  groupStoriesByAuthor,
  shortStoryAge,
  STORY_GRADIENTS,
  StoryDto,
} from '../types';
import { CreateStoryPayload, StoryCreatorStudio } from './StoryCreatorStudio';
import { StoryViewerModal } from './StoryViewerModal';

function TileMediaBg({ mediaId, token }: { mediaId: string; token: string }) {
  const url = useMediaBlobUrl(mediaId, token);
  if (!url) return null;
  return <img src={url} alt="" className="ym-sty-tile-img" loading="lazy" />;
}

function CreateTileAvatarBackdrop({
  fullName,
  mediaId,
  token,
}: {
  fullName: string;
  mediaId?: string | null;
  token: string;
}) {
  const url = useMediaBlobUrl(mediaId ?? null, token);
  if (url) {
    return <img src={url} alt={fullName} className="ym-sty-create-photo" />;
  }
  return (
    <div className="ym-sty-create-fallback">
      <Avatar name={fullName} mediaId={null} token={token} size="lg" />
    </div>
  );
}

export interface StoriesWorkspaceStripProps {
  lang: Lang;
  token: string;
  currentUser: {
    id: string;
    username: string;
    fullName: string;
    avatarMediaId?: string | null;
  };
  openCreatorSignal?: number;
  onInspectProfile?: (username: string) => void;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

export function StoriesWorkspaceStrip({
  lang,
  token,
  currentUser,
  openCreatorSignal = 0,
  onInspectProfile,
  onFeedback,
}: StoriesWorkspaceStripProps) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const rowRef = useRef<HTMLDivElement | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [viewerState, setViewerState] = useState<{
    groupIndex: number;
    mode: 'active' | 'archive';
  } | null>(null);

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
    staleTime: 20_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<StoryDto[]>('/stories', { token, lang, signal });
      return res.data;
    },
  });

  const stories = storiesQuery.data ?? [];
  const authorGroups = useMemo(
    () => groupStoriesByAuthor(stories, currentUser.id),
    [stories, currentUser.id],
  );

  const publishMutation = useMutation({
    mutationFn: (payload: CreateStoryPayload) =>
      apiRequest('/stories', {
        method: 'POST',
        token,
        lang,
        body: payload,
      }),
    onSuccess: () => {
      setCreateOpen(false);
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.stories.list() }),
        queryClient.invalidateQueries({ queryKey: ['stories', 'archive'] }),
      ]);
      onFeedback('success', ar ? 'تم نشر قصتك بنجاح لمدة 24 ساعة.' : 'Your 24-hour story is now live.');
    },
    onError: (err) => handleErr(err),
  });

  const deleteMutation = useMutation({
    mutationFn: (storyId: string) => apiRequest(`/stories/${storyId}`, { method: 'DELETE', token, lang }),
    onSuccess: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.stories.list() }),
        queryClient.invalidateQueries({ queryKey: ['stories', 'archive'] }),
      ]);
      onFeedback('success', ar ? 'تم حذف القصة.' : 'Story deleted.');
    },
    onError: (err) => handleErr(err),
  });

  useEffect(() => {
    if (openCreatorSignal > 0) {
      setCreateOpen(true);
    }
  }, [openCreatorSignal]);

  const scrollRow = (dir: 'next' | 'prev') => {
    if (!rowRef.current) return;
    const step = 260;
    const delta = dir === 'next' ? (ar ? -step : step) : (ar ? step : -step);
    rowRef.current.scrollBy({ left: delta, behavior: 'smooth' });
  };

  return (
    <>
      <section className="ym-sty-strip-seamless" aria-label={ar ? 'القصص اليومية' : 'Daily Stories'}>
        <div className="ym-sty-strip-viewport">
          <div ref={rowRef} className="ym-sty-strip-row">
            {/* Facebook Signature Split Create Story Tile */}
            <button
              type="button"
              className="ym-sty-tile ym-sty-create-tile"
              onClick={() => setCreateOpen(true)}
            >
              <div className="ym-sty-create-top">
                <CreateTileAvatarBackdrop
                  fullName={currentUser.fullName}
                  mediaId={currentUser.avatarMediaId}
                  token={token}
                />
              </div>
              <div className="ym-sty-create-bottom">
                <span className="ym-sty-create-plus" aria-hidden="true">
                  <PlusIcon size={19} />
                </span>
                <span className="ym-sty-create-label">{ar ? 'إنشاء قصة' : 'Create story'}</span>
              </div>
            </button>

            {/* Grouped Author Buckets (1 Tile per Author — Facebook Architecture!) */}
            {authorGroups.map((group, idx) => {
              const latest = group.latestStory;
              return (
                <button
                  key={group.author.id}
                  type="button"
                  className={`ym-sty-tile ym-sty-story-tile ${group.hasUnseen ? 'is-unseen' : 'is-seen'}`}
                  style={{ background: STORY_GRADIENTS[latest.bgGradient] ?? STORY_GRADIENTS.crimson }}
                  onClick={() => setViewerState({ groupIndex: idx, mode: 'active' })}
                >
                  {latest.mediaAssetId && latest.mediaType !== 'video' && (
                    <TileMediaBg mediaId={latest.mediaAssetId} token={token} />
                  )}
                  <div className="ym-sty-tile-scrim" />

                  <div className="ym-sty-tile-top">
                    <span
                      className={`ym-sty-tile-ring ${group.hasUnseen ? 'unseen' : 'seen'} ${
                        latest.audience === 'close_friends' ? 'close-friends' : ''
                      }`}
                    >
                      <Avatar
                        name={group.author.fullName}
                        mediaId={group.author.avatarMediaId}
                        token={token}
                        size="sm"
                      />
                    </span>

                    {group.stories.length > 1 && (
                      <span className="ym-sty-slide-badge" title={ar ? `${group.stories.length} قصص` : `${group.stories.length} slides`}>
                        {group.stories.length}
                      </span>
                    )}
                  </div>

                  {!latest.mediaAssetId && (
                    <div className="ym-sty-tile-snippet">
                      {latest.stickerText && (
                        <span className="ym-sty-tile-mini-sticker" dir="auto">
                          {latest.stickerText}
                        </span>
                      )}
                      {latest.caption && (
                        <span className={`ym-sty-tile-caption font-${latest.fontStyle}`} dir="auto">
                          {latest.caption}
                        </span>
                      )}
                    </div>
                  )}

                  <div className="ym-sty-tile-footer">
                    <span className="ym-sty-tile-author" dir="auto">
                      {group.isOwn ? (ar ? 'قصتك' : 'Your Story') : group.author.fullName}
                    </span>
                    <span className="ym-sty-tile-age">{shortStoryAge(latest.createdAt, ar)}</span>
                  </div>
                </button>
              );
            })}

            {/* Subtle Facebook Archive Tile (keeps Story Archive 1-click accessible without bulky header) */}
            <button
              type="button"
              className="ym-sty-tile ym-sty-archive-tile"
              onClick={() => setViewerState({ groupIndex: 0, mode: 'archive' })}
              title={ar ? 'أرشيف قصصي' : 'Story Archive'}
            >
              <span className="ym-sty-archive-icon">
                <ClockIcon size={20} />
              </span>
              <span className="ym-sty-archive-tile-label">{ar ? 'أرشيف قصصي' : 'Story Archive'}</span>
            </button>
          </div>

          {authorGroups.length >= 3 && (
            <button
              type="button"
              className="ym-sty-scroll-btn"
              aria-label={ar ? 'المزيد من القصص' : 'More stories'}
              onClick={() => scrollRow('next')}
            >
              {ar ? <ChevronLeftIcon size={18} /> : <ChevronRightIcon size={18} />}
            </button>
          )}
        </div>
      </section>

      {/* Facebook 2-Pane Stories Studio */}
      {createOpen && (
        <StoryCreatorStudio
          lang={lang}
          token={token}
          currentUser={currentUser}
          busy={publishMutation.isPending}
          onClose={() => setCreateOpen(false)}
          onPublish={async (payload) => {
            await publishMutation.mutateAsync(payload).catch(() => undefined);
          }}
          onOpenArchive={() => setViewerState({ groupIndex: 0, mode: 'archive' })}
          onFeedback={onFeedback}
        />
      )}

      {/* Facebook Full-Screen Stories Viewer + Archive */}
      {viewerState && (
        <StoryViewerModal
          lang={lang}
          token={token}
          currentUserId={currentUser.id}
          groups={authorGroups}
          initialGroupIndex={viewerState.groupIndex}
          initialMode={viewerState.mode}
          onClose={() => setViewerState(null)}
          onOpenCreate={() => setCreateOpen(true)}
          onInspectProfile={onInspectProfile}
          onDeleteStory={async (storyId) => {
            await deleteMutation.mutateAsync(storyId).catch(() => undefined);
          }}
          onFeedback={onFeedback}
        />
      )}
    </>
  );
}
