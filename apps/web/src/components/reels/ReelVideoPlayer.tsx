'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Lang } from '../../lib/i18n';
import { invalidateMediaStreamUrl, useMediaBlobUrl, useMediaStreamUrl } from '../../lib/media-cache';
import {
  FullscreenIcon,
  HeartIcon,
  PauseIcon,
  PlayIcon,
  ReplayIcon,
  VolumeOffIcon,
  VolumeOnIcon,
} from '../Icons';
import { formatVideoClock, ReelAspectRatio } from './types';

const SPEED_STEPS = [1, 1.25, 1.5, 2, 0.5] as const;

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
  playbackRate?: number;
  autoAdvance?: boolean;
  onToggleMute: () => void;
  onCyclePlaybackRate?: (nextRate: number) => void;
  onToggleAutoAdvance?: () => void;
  onAutoAdvanceNext?: () => void;
  onDoubleTapLike?: () => void;
  onTelemetry?: (signal: { watchSeconds: number; completed: boolean; isReplay: boolean }) => void;
}

/**
 * Facebook-Grade 9:16 Vertical Short-Video Player:
 * - Double-tap / double-click to Like with center glowing Heart Burst animation
 * - Playback speed switcher (1x / 1.25x / 1.5x / 2x / 0.5x)
 * - Auto-Advance vs Loop mode toggle
 * - Ambient Cinema Backdrop for 16:9 landscape videos (eliminates dead solid black bars)
 * - Spacebar play/pause + F fullscreen + M mute keyboard shortcuts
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
  playbackRate = 1,
  autoAdvance = false,
  onToggleMute,
  onCyclePlaybackRate,
  onToggleAutoAdvance,
  onAutoAdvanceNext,
  onDoubleTapLike,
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
  const [heartBurstKey, setHeartBurstKey] = useState<number>(0);

  const reportedInitialViewRef = useRef(false);
  const maxWatchedRef = useRef(0);
  const autoRetriedRef = useRef(false);
  const resumeTimeRef = useRef(0);
  const lastTapRef = useRef<number>(0);
  const singleTapTimerRef = useRef<number | null>(null);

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

  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.playbackRate = playbackRate;
  }, [playbackRate, mediaId, retrySeed]);

  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.muted = muted;
    vid.playbackRate = playbackRate;

    if (isActive && videoStreamUrl) {
      const p = vid.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          setPlaying(true);
          setLoading(false);
        }).catch(() => {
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
  }, [isActive, videoStreamUrl, muted, playbackRate, retrySeed]);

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

  const triggerPulse = useCallback((kind: 'play' | 'pause') => {
    setPulseIcon(kind);
    window.setTimeout(() => setPulseIcon((cur) => (cur === kind ? null : cur)), 520);
  }, []);

  const togglePlayPause = useCallback(() => {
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
  }, [triggerPulse]);

  const handleFullscreen = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else if (el.requestFullscreen) {
      void el.requestFullscreen();
    }
  }, []);

  // Keyboard shortcuts when active (Space = play/pause, F = fullscreen)
  useEffect(() => {
    if (!isActive) return;
    const onKey = (ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (ev.key === ' ') {
        ev.preventDefault();
        togglePlayPause();
      } else if (ev.key === 'f' || ev.key === 'F') {
        handleFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isActive, togglePlayPause, handleFullscreen]);

  // Distinguish single-tap (Play/Pause) vs double-tap (Like + Heart Burst!)
  const handleStageTap = () => {
    const now = Date.now();
    if (now - lastTapRef.current < 260) {
      if (singleTapTimerRef.current) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      lastTapRef.current = 0;
      setHeartBurstKey(now);
      onDoubleTapLike?.();
      window.setTimeout(() => setHeartBurstKey((k) => (k === now ? 0 : k)), 820);
      return;
    }
    lastTapRef.current = now;
    singleTapTimerRef.current = window.setTimeout(() => {
      singleTapTimerRef.current = null;
      togglePlayPause();
    }, 220);
  };

  useEffect(() => {
    return () => {
      if (singleTapTimerRef.current) window.clearTimeout(singleTapTimerRef.current);
    };
  }, []);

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

  const handleCycleSpeed = (e: React.MouseEvent) => {
    e.stopPropagation();
    const idx = SPEED_STEPS.indexOf(playbackRate as (typeof SPEED_STEPS)[number]);
    const next = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
    onCyclePlaybackRate?.(next);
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
    <div ref={stageRef} className={`rl-player-stage ${fitMode === 'contain' ? 'is-letterbox' : ''}`} onClick={handleStageTap}>
      {/* Ambient Cinema Glow for 16:9 Landscape Videos (Replaces Stark Black Bars!) */}
      {fitMode === 'contain' && (
        <div
          className="rl-ambient-backdrop"
          style={coverBlobUrl ? { backgroundImage: `url(${coverBlobUrl})` } : undefined}
          aria-hidden="true"
        />
      )}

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
            e.currentTarget.playbackRate = playbackRate;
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
            const vid = videoRef.current;
            onTelemetry?.({
              watchSeconds: Math.max(1, Math.round(realDuration)),
              completed: true,
              isReplay: !autoAdvance,
            });
            if (autoAdvance && onAutoAdvanceNext) {
              onAutoAdvanceNext();
              return;
            }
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

      <div className="rl-scrim-top" aria-hidden="true" />
      <div className="rl-scrim-bottom" aria-hidden="true" />

      {isActive && loading && !hasError && (
        <div className="rl-center-status" aria-label={ar ? 'جارٍ تحميل الفيديو' : 'Loading video'}>
          <span className="rl-spinner" />
        </div>
      )}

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

      {/* Double-Tap Center Crimson Heart Burst */}
      {heartBurstKey > 0 && (
        <div key={heartBurstKey} className="rl-heart-burst" aria-hidden="true">
          <HeartIcon size={76} filled />
        </div>
      )}

      {/* Paused Play Indicator / Animated Toggle Pulse */}
      {!loading && !hasError && (!playing || pulseIcon) && (
        <div className={`rl-center-play-badge ${pulseIcon ? 'pulse' : ''}`} aria-hidden="true">
          {pulseIcon === 'pause' ? <PauseIcon size={28} /> : <PlayIcon size={28} />}
        </div>
      )}

      {/* Top Playback Controls Bar (Mute, Speed, Auto-Next, Fit Mode, Replay, Fullscreen) */}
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

        {onCyclePlaybackRate && (
          <button
            type="button"
            className={`rl-ctrl-pill rl-ctrl-text ${playbackRate !== 1 ? 'active' : ''}`}
            aria-label={ar ? 'سرعة التشغيل' : 'Playback speed'}
            title={ar ? 'تغيير سرعة التشغيل' : 'Change playback speed'}
            onClick={handleCycleSpeed}
          >
            <span>{playbackRate}×</span>
          </button>
        )}

        {onToggleAutoAdvance && (
          <button
            type="button"
            className={`rl-ctrl-pill rl-ctrl-wide ${autoAdvance ? 'active' : ''}`}
            aria-pressed={autoAdvance}
            title={ar ? 'الانتقال التلقائي للريلز التالي عند الانتهاء' : 'Auto-scroll to next Reel'}
            onClick={onToggleAutoAdvance}
          >
            <span>{autoAdvance ? (ar ? 'تلقائي ✓' : 'Auto ✓') : (ar ? 'تكرار' : 'Loop')}</span>
          </button>
        )}

        {aspectRatio === '16:9' && (
          <button
            type="button"
            className="rl-ctrl-pill rl-ctrl-text"
            title={ar ? 'تبديل احتواء الفيديو' : 'Toggle Fit / Fill'}
            onClick={() => setFitMode((m) => (m === 'contain' ? 'cover' : 'contain'))}
          >
            <span>{fitMode === 'contain' ? '16:9' : '9:16'}</span>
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
