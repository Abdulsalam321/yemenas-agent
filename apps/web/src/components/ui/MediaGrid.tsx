'use client';

import React, { useEffect, useState } from 'react';
import { Lang } from '../../lib/i18n';
import { invalidateMediaStreamUrl, useMediaBlobUrl, useMediaStreamUrl } from '../../lib/media-cache';
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from '../Icons';

export interface MediaAssetItem {
  id: string;
  mediaType: 'image' | 'video';
  mimeType: string;
  fileSizeBytes: number;
  durationSeconds: number | null;
  exifStripped: boolean;
  url: string;
}

function MediaTile({
  asset,
  token,
  single,
  extraOverlay,
  onOpen,
}: {
  asset: MediaAssetItem;
  token: string;
  single: boolean;
  extraOverlay?: number;
  onOpen: () => void;
}) {
  const isVideo = asset.mediaType === 'video';
  const [videoRetrySeed, setVideoRetrySeed] = useState(0);
  const imageBlobUrl = useMediaBlobUrl(isVideo ? null : asset.id, token);
  const videoStreamUrl = useMediaStreamUrl(isVideo ? asset.id : null, token, videoRetrySeed);
  const mediaUrl = isVideo ? videoStreamUrl : imageBlobUrl;

  if (!mediaUrl) {
    return <div className={`ds-media-tile ${single ? 'single' : ''} ds-skel`} />;
  }

  if (isVideo) {
    return (
      <div className={`ds-media-tile ${single ? 'single' : ''} is-video`}>
        <video
          controls
          playsInline
          preload="metadata"
          src={mediaUrl}
          className="ds-media-video"
          onError={() => {
            if (videoRetrySeed === 0) {
              invalidateMediaStreamUrl(asset.id);
              setVideoRetrySeed(1);
            }
          }}
        />
        {asset.durationSeconds !== null && (
          <span className="ds-media-duration">
            {Math.floor(asset.durationSeconds / 60)}:{String(asset.durationSeconds % 60).padStart(2, '0')}
          </span>
        )}
      </div>
    );
  }

  return (
    <button
      type="button"
      className={`ds-media-tile ${single ? 'single' : ''}`}
      onClick={onOpen}
      aria-label={`View media ${asset.id}`}
    >
      <img src={mediaUrl} alt="" className="ds-media-img" loading="lazy" />
      {extraOverlay && extraOverlay > 0 ? (
        <span className="ds-media-more-overlay">+{extraOverlay}</span>
      ) : null}
    </button>
  );
}

function LightboxMedia({ asset, token, lang }: { asset: MediaAssetItem; token: string; lang: Lang }) {
  const isVideo = asset.mediaType === 'video';
  const [videoRetrySeed, setVideoRetrySeed] = useState(0);
  const imageBlobUrl = useMediaBlobUrl(isVideo ? null : asset.id, token);
  const videoStreamUrl = useMediaStreamUrl(isVideo ? asset.id : null, token, videoRetrySeed);
  const mediaUrl = isVideo ? videoStreamUrl : imageBlobUrl;
  const ar = lang === 'ar';

  useEffect(() => {
    setVideoRetrySeed(0);
  }, [asset.id]);

  if (!mediaUrl) {
    return <div className="ds-skel" style={{ width: '70vw', height: '55vh', borderRadius: 12 }} />;
  }

  return (
    <div className="ds-lightbox-stage">
      {isVideo ? (
        <video
          controls
          autoPlay
          playsInline
          src={mediaUrl}
          className="ds-lightbox-media"
          onError={() => {
            if (videoRetrySeed === 0) {
              invalidateMediaStreamUrl(asset.id);
              setVideoRetrySeed(1);
            }
          }}
        />
      ) : (
        <img src={mediaUrl} alt="" className="ds-lightbox-media" />
      )}
      <div className="ds-lightbox-meta">
        <span>{Math.max(1, Math.ceil(asset.fileSizeBytes / 1024))} KB</span>
        {asset.exifStripped && (
          <span className="badge badge-ok" style={{ fontSize: '0.72rem' }}>
            {ar ? 'محمي — حُذفت بيانات EXIF/GPS' : 'Privacy Protected — EXIF Stripped'}
          </span>
        )}
      </div>
    </div>
  );
}

export function MediaGrid({
  media,
  token,
  lang,
}: {
  media: MediaAssetItem[];
  token: string;
  lang: Lang;
}) {
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const ar = lang === 'ar';

  useEffect(() => {
    if (lightboxIdx === null) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setLightboxIdx(null);
      if (ev.key === 'ArrowRight') {
        setLightboxIdx((i) => (i === null ? null : (i + (ar ? -1 : 1) + media.length) % media.length));
      }
      if (ev.key === 'ArrowLeft') {
        setLightboxIdx((i) => (i === null ? null : (i + (ar ? 1 : -1) + media.length) % media.length));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxIdx, media.length, ar]);

  if (media.length === 0) return null;

  const visible = media.slice(0, 4);
  const overflowCount = media.length > 4 ? media.length - 4 : 0;
  const layoutClass =
    visible.length === 1
      ? 'count-1'
      : visible.length === 2
        ? 'count-2'
        : visible.length === 3
          ? 'count-3'
          : 'count-4';

  return (
    <>
      <div className={`ds-media-grid ${layoutClass}`}>
        {visible.map((item, idx) => (
          <MediaTile
            key={item.id}
            asset={item}
            token={token}
            single={visible.length === 1}
            extraOverlay={idx === 3 ? overflowCount : 0}
            onOpen={() => setLightboxIdx(idx)}
          />
        ))}
      </div>

      {lightboxIdx !== null && media[lightboxIdx] && (
        <div
          className="ds-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) setLightboxIdx(null);
          }}
        >
          <button
            type="button"
            className="ds-lightbox-close"
            onClick={() => setLightboxIdx(null)}
            aria-label={ar ? 'إغلاق العارض' : 'Close viewer'}
          >
            <XIcon size={20} />
          </button>

          {media.length > 1 && (
            <>
              <button
                type="button"
                className="ds-lightbox-nav prev"
                onClick={() => setLightboxIdx((lightboxIdx - 1 + media.length) % media.length)}
                aria-label={ar ? 'السابق' : 'Previous'}
              >
                {ar ? <ChevronRightIcon size={24} /> : <ChevronLeftIcon size={24} />}
              </button>
              <button
                type="button"
                className="ds-lightbox-nav next"
                onClick={() => setLightboxIdx((lightboxIdx + 1) % media.length)}
                aria-label={ar ? 'التالي' : 'Next'}
              >
                {ar ? <ChevronLeftIcon size={24} /> : <ChevronRightIcon size={24} />}
              </button>
            </>
          )}

          <LightboxMedia asset={media[lightboxIdx]} token={token} lang={lang} />
        </div>
      )}
    </>
  );
}
