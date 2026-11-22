'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Lang } from '../../lib/i18n';
import { invalidateMediaStreamUrl, useMediaBlobUrl, useMediaStreamUrl } from '../../lib/media-cache';
import {
  FullscreenIcon,
  PauseIcon,
  PlayIcon,
  ReplayIcon,
  VolumeOffIcon,
  VolumeOnIcon,
} from '../Icons';
import { formatVideoClock, ReelAspectRatio } from './types';

export interface ReelVideoPlayerProps {
  mediaId: string;
  coverMediaId?: string | null;
  token: string;
  lang: Lang;
  aspectRatio: ReelAspectRatio;
  durationSeconds: number;
  isActive: boolean;
  shouldPreload: boolean;
  muted: boolean;
  onToggleMute: () => void;
  onTelemetry?: (signal: { watchSeconds: number; completed: boolean; isReplay: boolean }) => void;
}

/**
 * Production-grade 9:16 Vertical Short-Video Player:
 * - Lazy loads ONLY when active or preloaded (never downloads whole collection)
 * - Auto-plays when active, auto-pauses immediately when inactive
 * - Intelligent framing: fills 9:16 cleanly for portrait videos, never distorts landscape videos
 * - Play/Pause, Mute/Unmute, Seekable Timeline, Replay, Fullscreen, Loading & Network Error Retry
 */
export function ReelVideoPlayer({
  mediaId,
  coverMediaId,
  token,
  lang,
  aspectRatio,
  durationSeconds,
  isActive,
  shouldPreload,
  muted,
  onToggleMute,
  onTelemetry,
}: ReelVideoPlayerProps) {
  const ar = lang === 'ar';
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const [retrySeed, setRetrySeed] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(true);
  const [hasError, setHasError] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [realDuration, setRealDuration] = useState(durationSeconds);
  const [fitMode, setFitMode] = useState<'cover' | 'contain'>(() =>
    aspectRatio === '16:9' ? 'contain' : 'cover',
  );
  const [pulseIcon, setPulseIcon] = useState<'play' | 'pause' | null>(null);

  const reportedInitialViewRef = useRef(false);
  const maxWatchedRef = useRef(0);
  const autoRetriedRef = useRef(false);
  const resumeTimeRef = useRef(0);

  // Stream authenticated video via HTTP Range 206 (never downloads full video into JS Blob RAM)
  // Cover image continues using the unified LRU-bounded image Blob cache
  const videoStreamUrl = useMediaStreamUrl(isActive || shouldPreload ? mediaId : null, token, retrySeed);
  const coverBlobUrl = useMediaBlobUrl(coverMediaId ?? null, token);

  useEffect(() => {
    setFitMode(aspectRatio === '16:9' ? 'contain' : 'cover');
    reportedInitialViewRef.current = false;
    maxWatchedRef.current = 0;
    autoRetriedRef.current = false;
    resumeTimeRef.current = 0;
    setCurrentTime(0);
    setHasError(false);
    setRetrySeed(0);
  }, [mediaId, aspectRatio]);

  // Auto-play active video & strictly pause inactive videos (single active playback session)
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.muted = muted;

    if (isActive && videoStreamUrl) {
      const p = vid.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          setPlaying(true);
          setLoading(false);
        }).catch(() => {
          // Autoplay may require mute in strict browser policies
          vid.muted = true;
          vid
            .play()
            .then(() => {
              setPlaying(true);
              setLoading(false);
            })
            .catch(() => {
              setPlaying(false);
              setLoading(false);
            });
        });
      }
    } else {
      vid.pause();
      setPlaying(false);
    }
  }, [isActive, videoStreamUrl, muted, retrySeed]);

  // Flush initial view signal once user watches active video >= 1.5s
  useEffect(() => {
    if (!isActive || !onTelemetry) return;
    if (!reportedInitialViewRef.current && currentTime >= 1.5) {
      reportedInitialViewRef.current = true;
      onTelemetry({
        watchSeconds: Math.max(1, Math.round(currentTime)),
        completed: false,
        isReplay: false,
      });
    }
  }, [currentTime, isActive, onTelemetry]);

  const triggerPulse = (kind: 'play' | 'pause') => {
    setPulseIcon(kind);
    window.setTimeout(() => setPulseIcon((cur) => (cur === kind ? null : cur)), 520);
  };

  const togglePlayPause = () => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      void vid.play().then(() => {
        setPlaying(true);
        triggerPulse('play');
      });
    } else {
      vid.pause();
      setPlaying(false);
      triggerPulse('pause');
    }
  };

  const handleReplay = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const vid = videoRef.current;
    if (!vid) return;
    vid.currentTime = 0;
    void vid.play().then(() => setPlaying(true));
    onTelemetry?.({
      watchSeconds: Math.max(1, Math.round(realDuration)),
      completed: true,
      isReplay: true,
    });
  };

  const handleFullscreen = (e: React.MouseEvent) => {
    e.stopPropagation();
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else if (el.requestFullscreen) {
      void el.requestFullscreen();
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    e.stopPropagation();
    const next = Number(e.target.value);
    const vid = videoRef.current;
    if (vid && Number.isFinite(next)) {
      vid.currentTime = next;
      setCurrentTime(next);
    }
  };

  const progressPercent = realDuration > 0 ? Math.min(100, (currentTime / realDuration) * 100) : 0;

  return (
    <div ref={stageRef} className="rl-player-stage" onClick={togglePlayPause}>
      {/* Poster / Cover backdrop while buffering */}
      {coverBlobUrl && (!videoStreamUrl || loading) && (
        <img src={coverBlobUrl} alt="" className="rl-poster-img" />
      )}

      {videoStreamUrl && !hasError ? (
        <video
          key={`${mediaId}-${retrySeed}`}
          ref={videoRef}
          src={videoStreamUrl}
          className={`rl-video-el ${fitMode === 'contain' ? 'fit-contain' : 'fit-cover'}`}
          playsInline
          muted={muted}
          preload={isActive ? 'auto' : 'metadata'}
          poster={coverBlobUrl ?? undefined}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setRealDuration(d);
            if (resumeTimeRef.current > 0 && Number.isFinite(d) && resumeTimeRef.current < d) {
              e.currentTarget.currentTime = resumeTimeRef.current;
              resumeTimeRef.current = 0;
            }
            setLoading(false);
          }}
          onCanPlay={() => setLoading(false)}
          onWaiting={() => setLoading(true)}
          onPlaying={() => {
            setPlaying(true);
            setLoading(false);
          }}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(e) => {
            const t = e.currentTarget.currentTime;
            setCurrentTime(t);
            if (t > maxWatchedRef.current) maxWatchedRef.current = t;
          }}
          onEnded={() => {
            // Auto-loop seamlessly while recording completion & replay signal
            const vid = videoRef.current;
            onTelemetry?.({
              watchSeconds: Math.max(1, Math.round(realDuration)),
              completed: true,
              isReplay: true,
            });
            if (vid && isActive) {
              vid.currentTime = 0;
              void vid.play().catch(() => setPlaying(false));
            }
          }}
          onError={() => {
            if (!autoRetriedRef.current) {
              autoRetriedRef.current = true;
              resumeTimeRef.current = videoRef.current?.currentTime ?? currentTime;
              invalidateMediaStreamUrl(mediaId);
              setLoading(true);
              setRetrySeed((n) => n + 1);
              return;
            }
            setHasError(true);
            setLoading(false);
          }}
        />
      ) : null}

      {/* Subtle Readability Gradient Scrims (Top & Bottom Only) */}
      <div className="rl-scrim-top" aria-hidden="true" />
      <div className="rl-scrim-bottom" aria-hidden="true" />

      {/* Buffering Spinner */}
      {isActive && loading && !hasError && (
        <div className="rl-center-status" aria-label={ar ? 'جارٍ تحميل الفيديو' : 'Loading video'}>
          <span className="rl-spinner" />
        </div>
      )}

      {/* Error State with Retry */}
      {hasError && (
        <div className="rl-center-status rl-error-box" onClick={(e) => e.stopPropagation()}>
          <p>{ar ? 'تعذر تشغيل هذا الفيديو حاليًا.' : 'Unable to play this video right now.'}</p>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              invalidateMediaStreamUrl(mediaId);
              setHasError(false);
              setLoading(true);
              setRetrySeed((n) => n + 1);
            }}
          >
            <ReplayIcon size={14} />
            <span>{ar ? 'إعادة المحاولة' : 'Retry'}</span>
          </button>
        </div>
      )}

      {/* Paused Play Indicator / Animated Toggle Pulse */}
      {!loading && !hasError && (!playing || pulseIcon) && (
        <div className={`rl-center-play-badge ${pulseIcon ? 'pulse' : ''}`} aria-hidden="true">
          {pulseIcon === 'pause' ? <PauseIcon size={28} /> : <PlayIcon size={28} />}
        </div>
      )}

      {/* Top Playback Controls Bar (Mute, Fit Mode for Landscape, Replay, Fullscreen) */}
      <div className="rl-top-controls" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="rl-ctrl-pill"
          aria-label={muted ? (ar ? 'تشغيل الصوت' : 'Unmute') : ar ? 'كتم الصوت' : 'Mute'}
          title={muted ? (ar ? 'تشغيل الصوت (M)' : 'Unmute (M)') : ar ? 'كتم الصوت (M)' : 'Mute (M)'}
          onClick={onToggleMute}
        >
          {muted ? <VolumeOffIcon size={16} /> : <VolumeOnIcon size={16} />}
        </button>

        {aspectRatio === '16:9' && (
          <button
            type="button"
            className="rl-ctrl-pill"
            title={ar ? 'تبديل احتواء الفيديو' : 'Toggle Fit / Fill'}
            onClick={() => setFitMode((m) => (m === 'contain' ? 'cover' : 'contain'))}
          >
            <span style={{ fontSize: '0.7rem', fontWeight: 700 }}>{fitMode === 'contain' ? '16:9' : '9:16'}</span>
          </button>
        )}

        <button
          type="button"
          className="rl-ctrl-pill"
          aria-label={ar ? 'إعادة التشغيل' : 'Replay'}
          title={ar ? 'إعادة التشغيل' : 'Replay'}
          onClick={handleReplay}
        >
          <ReplayIcon size={15} />
        </button>

        <button
          type="button"
          className="rl-ctrl-pill"
          aria-label={ar ? 'ملء الشاشة' : 'Fullscreen'}
          title={ar ? 'ملء الشاشة (F)' : 'Fullscreen (F)'}
          onClick={handleFullscreen}
        >
          <FullscreenIcon size={15} />
        </button>
      </div>

      {/* Interactive Video Progress Scrubber + Clock */}
      <div className="rl-progress-bar-wrap" onClick={(e) => e.stopPropagation()}>
        <div className="rl-progress-clock">
          <span>{formatVideoClock(currentTime)}</span>
          <span>/</span>
          <span>{formatVideoClock(realDuration)}</span>
        </div>
        <div className="rl-progress-track">
          <div className="rl-progress-fill" style={{ width: `${progressPercent}%` }} />
          <input
            type="range"
            className="rl-progress-input"
            min={0}
            max={Math.max(1, realDuration)}
            step={0.1}
            value={Math.min(currentTime, realDuration)}
            aria-label={ar ? 'شريط التقدم' : 'Seek video'}
            onChange={handleSeek}
          />
        </div>
      </div>
    </div>
  );
}
