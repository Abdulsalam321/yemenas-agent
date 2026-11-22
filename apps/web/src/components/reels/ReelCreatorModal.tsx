'use client';

import React, { useEffect, useRef, useState } from 'react';
import { apiRequest, apiUploadMediaWithProgress, YamnaApiError } from '../../lib/api';
import { Lang } from '../../lib/i18n';
import {
  CheckCircleIcon,
  GlobeIcon,
  ImageIcon,
  LockIcon,
  MusicNoteIcon,
  ReelsIcon,
  UsersIcon,
  VideoIcon,
  XIcon,
} from '../Icons';
import { Avatar } from '../ui/Avatar';
import { MediaAssetItem } from '../ui/MediaGrid';
import {
  formatVideoClock,
  REEL_DURATION_ERROR_AR,
  REEL_DURATION_MAX_SECONDS,
  REEL_DURATION_MIN_SECONDS,
  REEL_MAX_FILE_BYTES,
  ReelAspectRatio,
  ReelAudience,
  ReelDto,
} from './types';

export interface ReelCreatorModalProps {
  lang: Lang;
  token: string;
  currentUser: {
    id: string;
    fullName: string;
    username: string;
    avatarMediaId?: string | null;
    accountVisibility: string;
  };
  onClose: () => void;
  onCreated: (reel: ReelDto) => void;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

type CreatorStep = 1 | 2 | 3 | 4;

function detectAspectBucket(width: number, height: number): ReelAspectRatio {
  if (!width || !height) return '9:16';
  const ratio = width / height;
  if (ratio < 0.7) return '9:16';
  if (ratio < 0.92) return '4:5';
  if (ratio <= 1.15) return '1:1';
  return '16:9';
}

function generateIdempotencyKey(): string {
  return `reel_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Dedicated 4-Step "إنشاء ريلز" Creation Studio:
 * Step 1: Select Video + Metadata Inspection + Strict 1..180s Validation
 * Step 2: Caption, Hashtags, Audio Info, Cover Image & Audience/Privacy
 * Step 3: Realistic 9:16 Live Preview
 * Step 4: Upload Progress (0-100%), Processing Status, Draft OR Publish (Idempotent)
 */
export function ReelCreatorModal({
  lang,
  token,
  currentUser,
  onClose,
  onCreated,
  onFeedback,
}: ReelCreatorModalProps) {
  const ar = lang === 'ar';
  const isPrivateAccount = currentUser.accountVisibility === 'private';

  const [step, setStep] = useState<CreatorStep>(1);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoPreviewUrl, setVideoPreviewUrl] = useState<string | null>(null);
  const [durationSec, setDurationSec] = useState<number | null>(null);
  const [aspectRatio, setAspectRatio] = useState<ReelAspectRatio>('9:16');
  const [videoDims, setVideoDims] = useState<{ w: number; h: number } | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [inspecting, setInspecting] = useState(false);

  // Step 2: Details
  const [caption, setCaption] = useState('');
  const [hashtagsRaw, setHashtagsRaw] = useState('');
  const [audioTitle, setAudioTitle] = useState('');
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [coverPreviewUrl, setCoverPreviewUrl] = useState<string | null>(null);
  const [audience, setAudience] = useState<ReelAudience>(isPrivateAccount ? 'followers' : 'public');

  // Step 4: Upload & Publication State
  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [phaseLabel, setPhaseLabel] = useState<string>('');
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishedReel, setPublishedReel] = useState<ReelDto | null>(null);
  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
      if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl);
    };
  }, [videoPreviewUrl, coverPreviewUrl]);

  const parsedHashtags = Array.from(
    new Set(
      hashtagsRaw
        .split(/[\s,،]+/)
        .map((s) => s.trim().replace(/^#+/, ''))
        .filter((s) => s.length > 0),
    ),
  ).slice(0, 15);

  const handleVideoFileSelect = (file: File) => {
    setValidationError(null);
    setPublishError(null);
    setDurationSec(null);
    setVideoDims(null);

    if (!['video/mp4', 'video/webm'].includes(file.type)) {
      setValidationError(
        ar
          ? 'صيغة الفيديو غير مدعومة. الصيغ المدعومة حاليًا: MP4 وWebM.'
          : 'Unsupported video format. Please select an MP4 or WebM video.',
      );
      return;
    }

    if (file.size > REEL_MAX_FILE_BYTES) {
      setValidationError(
        ar
          ? 'حجم الفيديو يتجاوز الحد الأقصى المسموح به (50 ميغابايت).'
          : 'Video file exceeds the 50 MB size limit.',
      );
      return;
    }

    if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
    const localUrl = URL.createObjectURL(file);
    setVideoPreviewUrl(localUrl);
    setVideoFile(file);
    setInspecting(true);
    idempotencyKeyRef.current = generateIdempotencyKey();

    // Probe real video duration & resolution in browser before allowing upload!
    const probe = document.createElement('video');
    probe.preload = 'metadata';
    probe.src = localUrl;
    probe.onloadedmetadata = () => {
      const rawDur = probe.duration;
      const w = probe.videoWidth;
      const h = probe.videoHeight;
      setInspecting(false);

      if (!Number.isFinite(rawDur) || rawDur <= 0) {
        setValidationError(
          ar ? 'تعذر قراءة مدة الفيديو. يرجى اختيار ملف فيديو صالح.' : 'Unable to read video duration.',
        );
        return;
      }

      const rounded = Math.ceil(rawDur);
      setDurationSec(rounded);
      setVideoDims({ w, h });
      setAspectRatio(detectAspectBucket(w, h));

      if (rawDur > REEL_DURATION_MAX_SECONDS) {
        // Exact required Arabic error message (Section 03)
        setValidationError(REEL_DURATION_ERROR_AR);
      } else if (rawDur < REEL_DURATION_MIN_SECONDS) {
        setValidationError(
          ar ? 'مدة الفيديو قصيرة جدًا (الحد الأدنى ثانية واحدة).' : 'Video must be at least 1 second long.',
        );
      }
    };
    probe.onerror = () => {
      setInspecting(false);
      setValidationError(
        ar ? 'ملف الفيديو تالف أو غير مدعوم من المتصفح.' : 'Corrupted or unreadable video file.',
      );
    };
  };

  const handleCoverFileSelect = (file: File) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      onFeedback('error', ar ? 'صورة الغلاف يجب أن تكون JPEG أو PNG أو WebP.' : 'Cover must be JPEG, PNG, or WebP.');
      return;
    }
    if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl);
    setCoverFile(file);
    setCoverPreviewUrl(URL.createObjectURL(file));
  };

  const canProceedFromStep1 =
    Boolean(videoFile) &&
    !inspecting &&
    !validationError &&
    durationSec !== null &&
    durationSec >= REEL_DURATION_MIN_SECONDS &&
    durationSec <= REEL_DURATION_MAX_SECONDS;

  const handlePublish = async (publishStatus: 'published' | 'draft') => {
    if (!videoFile || durationSec === null || submitting) return;
    if (durationSec > REEL_DURATION_MAX_SECONDS) {
      setValidationError(REEL_DURATION_ERROR_AR);
      setStep(1);
      return;
    }

    setStep(4);
    setSubmitting(true);
    setPublishError(null);
    setUploadProgress(5);
    setPhaseLabel(ar ? 'جارٍ رفع الفيديو والتحقق الأمني في الخادم...' : 'Uploading video & verifying duration on server...');

    try {
      const uploadedVideo = await apiUploadMediaWithProgress<MediaAssetItem>(
        videoFile,
        token,
        lang,
        durationSec,
        (pct) => setUploadProgress(Math.round(pct * 0.78)),
      );

      let coverMediaId: string | null = null;
      if (coverFile) {
        setPhaseLabel(ar ? 'جارٍ رفع صورة الغلاف وتجريد بيانات EXIF...' : 'Uploading cover image & stripping EXIF...');
        const uploadedCover = await apiUploadMediaWithProgress<MediaAssetItem>(
          coverFile,
          token,
          lang,
          undefined,
          (pct) => setUploadProgress(78 + Math.round(pct * 0.14)),
        );
        coverMediaId = uploadedCover.data.id;
      }

      setUploadProgress(94);
      setPhaseLabel(
        publishStatus === 'draft'
          ? ar
            ? 'جارٍ حفظ المسودة في قاعدة البيانات...'
            : 'Saving draft to database...'
          : ar
            ? 'جارٍ معالجة ونشر الريلز...'
            : 'Processing & publishing Reel...',
      );

      const created = await apiRequest<ReelDto>('/reels', {
        method: 'POST',
        token,
        lang,
        body: {
          videoMediaId: uploadedVideo.data.id,
          coverMediaId,
          caption: caption.trim() || null,
          hashtags: parsedHashtags,
          audioTitle: audioTitle.trim() || null,
          durationSeconds: durationSec,
          aspectRatio,
          audience,
          status: publishStatus,
          idempotencyKey: idempotencyKeyRef.current,
        },
      });

      setUploadProgress(100);
      setPublishedReel(created.data);
      setPhaseLabel(
        publishStatus === 'draft'
          ? ar
            ? 'تم حفظ الريلز كمسودة بنجاح!'
            : 'Draft saved successfully!'
          : ar
            ? 'تم نشر الريلز بنجاح!'
            : 'Reel published successfully!',
      );
      onFeedback(
        'success',
        publishStatus === 'draft'
          ? ar
            ? 'تم حفظ الريلز في مسوداتك.'
            : 'Reel saved to your drafts.'
          : ar
            ? 'تم نشر الريلز بنجاح وهو متاح الآن للمشاهدة!'
            : 'Your Reel is now live!',
      );
      onCreated(created.data);
    } catch (err) {
      const msg =
        err instanceof YamnaApiError
          ? err.localized(lang)
          : err instanceof Error
            ? err.message
            : ar
              ? 'حدث خطأ أثناء نشر الريلز.'
              : 'Failed to publish Reel.';
      setPublishError(msg);
      onFeedback('error', msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fb-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={ar ? 'إنشاء ريلز جديد' : 'Create New Reel'}
      onClick={(ev) => {
        if (ev.target === ev.currentTarget && !submitting) onClose();
      }}
    >
      <div className="rl-creator-modal">
        {/* Header */}
        <header className="fb-signup-header">
          <div className="row-inline" style={{ gap: '0.6rem' }}>
            <span className="ym-page-header-icon" style={{ width: 38, height: 38 }}>
              <ReelsIcon size={20} />
            </span>
            <div>
              <h2>{ar ? 'إنشاء ريلز' : 'Create Reel'}</h2>
              <p>{ar ? 'فيديوهات قصيرة بمدة أقصاها 3 دقائق (180 ثانية)' : 'Short videos up to 3 minutes (180s max)'}</p>
            </div>
          </div>
          <button
            type="button"
            className="fb-circle-btn"
            disabled={submitting}
            aria-label={ar ? 'إغلاق' : 'Close'}
            onClick={onClose}
          >
            <XIcon size={17} />
          </button>
        </header>

        {/* 4-Step Progress Indicator */}
        <div className="rl-stepper">
          {(
            [
              { n: 1, arLabel: '1. الفيديو', enLabel: '1. Video' },
              { n: 2, arLabel: '2. التفاصيل', enLabel: '2. Info' },
              { n: 3, arLabel: '3. المعاينة', enLabel: '3. Preview' },
              { n: 4, arLabel: '4. النشر', enLabel: '4. Publish' },
            ] as const
          ).map((s) => (
            <button
              key={s.n}
              type="button"
              className={`rl-step-pill ${step === s.n ? 'active' : step > s.n ? 'done' : ''}`}
              disabled={submitting || (s.n > 1 && !canProceedFromStep1) || s.n === 4}
              onClick={() => s.n < 4 && setStep(s.n)}
            >
              {ar ? s.arLabel : s.enLabel}
            </button>
          ))}
        </div>

        <div className="fb-signup-body">
          {/* ==============================================================
           * STEP 1: SELECT VIDEO & STRICT 3-MINUTE VALIDATION
           * ============================================================== */}
          {step === 1 && (
            <div className="stack">
              <input
                ref={fileInputRef}
                type="file"
                accept="video/mp4,video/webm"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) handleVideoFileSelect(f);
                }}
              />

              <div
                className={`rl-dropzone ${validationError ? 'has-error' : ''}`}
                onClick={() => fileInputRef.current?.click()}
              >
                <span className="ym-page-header-icon" style={{ width: 52, height: 52 }}>
                  <VideoIcon size={24} />
                </span>
                <strong>{videoFile ? videoFile.name : ar ? 'اختر فيديو من جهازك' : 'Select a video from your device'}</strong>
                <span style={{ fontSize: '0.8rem', color: 'var(--yamna-text-secondary)' }}>
                  {ar
                    ? 'يدعم MP4 وWebM · الحد الأقصى 3 دقائق (180 ثانية) وحجم 50MB'
                    : 'MP4 or WebM · Max 3 minutes (180s) & 50 MB'}
                </span>
                <button type="button" className="btn btn-primary btn-sm" style={{ marginTop: '0.35rem' }}>
                  {videoFile ? (ar ? 'تغيير الفيديو' : 'Change Video') : ar ? 'اختيار ملف فيديو' : 'Choose Video File'}
                </button>
              </div>

              {validationError && (
                <div className="alert alert-error" role="alert" style={{ marginBottom: 0 }}>
                  <strong>{validationError}</strong>
                </div>
              )}

              {videoFile && videoPreviewUrl && (
                <div className="rl-video-meta-grid">
                  <div className="rl-mini-preview-box">
                    <video src={videoPreviewUrl} controls playsInline muted className="rl-mini-preview-vid" />
                  </div>
                  <div className="stack" style={{ gap: '0.45rem' }}>
                    <h3 style={{ margin: 0 }}>{ar ? 'بيانات الفيديو المكتشفة' : 'Detected Video Info'}</h3>
                    <div className="row-inline" style={{ justifyContent: 'space-between', fontSize: '0.84rem' }}>
                      <span style={{ color: 'var(--yamna-text-secondary)' }}>{ar ? 'المدة:' : 'Duration:'}</span>
                      <strong
                        style={{
                          color:
                            durationSec !== null && durationSec > REEL_DURATION_MAX_SECONDS
                              ? 'var(--yamna-danger)'
                              : 'var(--yamna-success)',
                        }}
                      >
                        {inspecting
                          ? ar
                            ? 'جارٍ الفحص...'
                            : 'Checking...'
                          : durationSec !== null
                            ? `${formatVideoClock(durationSec)} (${durationSec}s)`
                            : '—'}
                      </strong>
                    </div>
                    <div className="row-inline" style={{ justifyContent: 'space-between', fontSize: '0.84rem' }}>
                      <span style={{ color: 'var(--yamna-text-secondary)' }}>{ar ? 'الصيغة:' : 'Format:'}</span>
                      <span className="mono">{videoFile.type}</span>
                    </div>
                    <div className="row-inline" style={{ justifyContent: 'space-between', fontSize: '0.84rem' }}>
                      <span style={{ color: 'var(--yamna-text-secondary)' }}>{ar ? 'الحجم:' : 'Size:'}</span>
                      <span className="mono">{(videoFile.size / (1024 * 1024)).toFixed(2)} MB</span>
                    </div>
                    {videoDims && (
                      <div className="row-inline" style={{ justifyContent: 'space-between', fontSize: '0.84rem' }}>
                        <span style={{ color: 'var(--yamna-text-secondary)' }}>{ar ? 'الأبعاد:' : 'Resolution:'}</span>
                        <span className="mono">
                          {videoDims.w}×{videoDims.h} ({aspectRatio})
                        </span>
                      </div>
                    )}
                    <div className="badge badge-ok" style={{ alignSelf: 'flex-start', marginTop: '0.2rem' }}>
                      {canProceedFromStep1
                        ? ar
                          ? '✓ جاهز للمتابعة (ضمن حد الـ 3 دقائق)'
                          : '✓ Validated (within 3-min limit)'
                        : ar
                          ? 'تحقق من الشروط قبل المتابعة'
                          : 'Check validation rules'}
                    </div>
                  </div>
                </div>
              )}

              <div className="row-inline" style={{ justifyContent: 'flex-end', marginTop: '0.4rem' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!canProceedFromStep1}
                  onClick={() => setStep(2)}
                >
                  {ar ? 'التالي: إضافة التفاصيل ←' : 'Next: Video Details →'}
                </button>
              </div>
            </div>
          )}

          {/* ==============================================================
           * STEP 2: CAPTION, HASHTAGS, AUDIO, COVER & PRIVACY
           * ============================================================== */}
          {step === 2 && (
            <div className="stack">
              <div className="form-group">
                <label>{ar ? 'وصف الفيديو' : 'Video Description'}</label>
                <textarea
                  className="input"
                  rows={3}
                  maxLength={2000}
                  placeholder={ar ? 'اكتب وصفًا جذابًا للريلز...' : 'Describe your Reel...'}
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                />
              </div>

              <div className="form-group">
                <label>{ar ? 'الوسوم والهاشتاقات (افصلها بمسافة أو فاصلة)' : 'Hashtags (space or comma separated)'}</label>
                <input
                  className="input"
                  placeholder={ar ? 'مثال: #اليمن #صنعاء #يمنا #إبداع' : 'e.g. #yemen #yamna #reels'}
                  value={hashtagsRaw}
                  onChange={(e) => setHashtagsRaw(e.target.value)}
                />
                {parsedHashtags.length > 0 && (
                  <div className="row-inline" style={{ marginTop: '0.35rem', gap: '0.3rem' }}>
                    {parsedHashtags.map((tag) => (
                      <span key={tag} className="badge badge-primary">
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid-2" style={{ gap: '0.65rem' }}>
                <div className="form-group">
                  <label>{ar ? 'معلومات الصوت (اختياري)' : 'Audio Info (optional)'}</label>
                  <input
                    className="input"
                    maxLength={140}
                    placeholder={ar ? `الصوت الأصلي — ${currentUser.fullName}` : `Original audio — ${currentUser.fullName}`}
                    value={audioTitle}
                    onChange={(e) => setAudioTitle(e.target.value)}
                  />
                </div>

                <div className="form-group">
                  <label>{ar ? 'الجمهور والخصوصية' : 'Audience & Privacy'}</label>
                  <select
                    className="select"
                    value={audience}
                    onChange={(e) => setAudience(e.target.value as ReelAudience)}
                  >
                    {!isPrivateAccount && <option value="public">{ar ? 'عام — للجميع' : 'Public — Everyone'}</option>}
                    <option value="followers">{ar ? 'المتابعون فقط' : 'Followers only'}</option>
                    <option value="friends">{ar ? 'الأصدقاء فقط' : 'Friends only'}</option>
                    <option value="only_me">{ar ? 'أنا فقط (خاص)' : 'Only me (Private)'}</option>
                  </select>
                </div>
              </div>

              <div className="form-group">
                <label>{ar ? 'صورة غلاف للريلز (اختياري)' : 'Cover Image (optional)'}</label>
                <input
                  ref={coverInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) handleCoverFileSelect(f);
                  }}
                />
                <div className="row-inline">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => coverInputRef.current?.click()}
                  >
                    <ImageIcon size={15} />
                    <span>{coverFile ? coverFile.name : ar ? 'اختيار صورة غلاف' : 'Choose Cover Image'}</span>
                  </button>
                  {coverFile && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setCoverFile(null);
                        setCoverPreviewUrl(null);
                      }}
                    >
                      {ar ? 'إزالة' : 'Remove'}
                    </button>
                  )}
                </div>
              </div>

              <div className="row-inline" style={{ justifyContent: 'space-between', marginTop: '0.35rem' }}>
                <button type="button" className="btn btn-secondary" onClick={() => setStep(1)}>
                  {ar ? '→ السابق' : '← Back'}
                </button>
                <button type="button" className="btn btn-primary" onClick={() => setStep(3)}>
                  {ar ? 'التالي: معاينة الريلز ←' : 'Next: Preview Reel →'}
                </button>
              </div>
            </div>
          )}

          {/* ==============================================================
           * STEP 3: REALISTIC 9:16 REEL PREVIEW BEFORE PUBLISHING
           * ============================================================== */}
          {step === 3 && videoPreviewUrl && (
            <div className="stack">
              <div className="rl-preview-stage-wrap">
                <div className="rl-preview-phone">
                  <video
                    src={videoPreviewUrl}
                    poster={coverPreviewUrl ?? undefined}
                    autoPlay
                    loop
                    muted
                    playsInline
                    className={`rl-video-el ${aspectRatio === '16:9' ? 'fit-contain' : 'fit-cover'}`}
                  />
                  <div className="rl-scrim-bottom" />
                  <div className="rl-preview-overlay">
                    <div className="row-inline" style={{ gap: '0.5rem', marginBottom: '0.35rem' }}>
                      <Avatar name={currentUser.fullName} mediaId={currentUser.avatarMediaId} token={token} size="sm" />
                      <strong style={{ color: '#fff', fontSize: '0.88rem' }}>{currentUser.fullName}</strong>
                      <span className="badge" style={{ background: 'rgba(0,0,0,0.45)', color: '#fff', borderColor: 'rgba(255,255,255,0.25)' }}>
                        {audience === 'public' ? (
                          <>
                            <GlobeIcon size={11} /> {ar ? 'عام' : 'Public'}
                          </>
                        ) : audience === 'only_me' ? (
                          <>
                            <LockIcon size={11} /> {ar ? 'أنا فقط' : 'Only me'}
                          </>
                        ) : (
                          <>
                            <UsersIcon size={11} /> {audience === 'friends' ? (ar ? 'الأصدقاء' : 'Friends') : ar ? 'المتابعون' : 'Followers'}
                          </>
                        )}
                      </span>
                    </div>
                    {caption && <p className="rl-overlay-caption">{caption}</p>}
                    {parsedHashtags.length > 0 && (
                      <div className="rl-overlay-tags">
                        {parsedHashtags.map((t) => `#${t}`).join(' ')}
                      </div>
                    )}
                    <div className="rl-overlay-audio">
                      <MusicNoteIcon size={13} />
                      <span>{audioTitle.trim() || `${ar ? 'الصوت الأصلي' : 'Original audio'} — ${currentUser.fullName}`}</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="row-inline" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                <button type="button" className="btn btn-secondary" onClick={() => setStep(2)}>
                  {ar ? '→ تعديل التفاصيل' : '← Edit Info'}
                </button>
                <div className="row-inline">
                  <button
                    type="button"
                    className="btn btn-soft"
                    disabled={submitting}
                    onClick={() => void handlePublish('draft')}
                  >
                    {ar ? 'حفظ كمسودة' : 'Save Draft'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={submitting}
                    onClick={() => void handlePublish('published')}
                  >
                    <ReelsIcon size={16} />
                    <span>{ar ? 'نشر الريلز الآن' : 'Publish Reel'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* ==============================================================
           * STEP 4: UPLOAD PROGRESS, PROCESSING & CONFIRMATION
           * ============================================================== */}
          {step === 4 && (
            <div className="stack" style={{ alignItems: 'center', textAlign: 'center', paddingBlock: '1rem' }}>
              {publishedReel ? (
                <>
                  <span className="ds-empty-icon" style={{ background: 'var(--yamna-success-soft)', color: 'var(--yamna-success)' }}>
                    <CheckCircleIcon size={28} />
                  </span>
                  <h3 style={{ margin: 0 }}>{phaseLabel}</h3>
                  <p className="section-subtitle" style={{ margin: 0 }}>
                    {publishedReel.status === 'draft'
                      ? ar
                        ? 'يمكنك الرجوع إلى المسودة وتعديلها أو نشرها في أي وقت من قسم «مسوداتي».'
                        : 'You can edit or publish this draft anytime from My Drafts.'
                      : ar
                        ? 'الريلز محفوظ الآن في قاعدة البيانات وجاهز للتفاعل والمشاهدة.'
                        : 'Your Reel is persisted and ready for discovery.'}
                  </p>
                  <button type="button" className="btn btn-primary" onClick={onClose}>
                    {ar ? 'الانتقال إلى الريلز' : 'Go to Reels'}
                  </button>
                </>
              ) : publishError ? (
                <>
                  <div className="alert alert-error" style={{ width: '100%' }}>
                    <strong>{publishError}</strong>
                  </div>
                  <div className="row-inline">
                    <button type="button" className="btn btn-secondary" onClick={() => setStep(3)}>
                      {ar ? 'العودة للمعاينة' : 'Back to Preview'}
                    </button>
                    <button type="button" className="btn btn-primary" onClick={() => void handlePublish('published')}>
                      {ar ? 'إعادة المحاولة' : 'Retry Upload'}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <span className="rl-spinner dark" />
                  <h3 style={{ margin: 0 }}>{phaseLabel}</h3>
                  <div className="rl-upload-bar">
                    <div className="rl-upload-bar-fill" style={{ width: `${uploadProgress}%` }} />
                  </div>
                  <strong className="mono">{uploadProgress}%</strong>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
