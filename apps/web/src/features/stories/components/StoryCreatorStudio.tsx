'use client';

import React, { useRef, useState } from 'react';
import {
  GlobeIcon,
  ImageIcon,
  LockIcon,
  PlusIcon,
  ShieldIcon,
  SmileIcon,
  StoriesIcon,
  TrashIcon,
  UsersIcon,
  XIcon,
} from '../../../components/Icons';
import { Avatar } from '../../../components/ui/Avatar';
import type { MediaAssetItem } from '../../../components/ui/MediaGrid';
import { apiUploadMedia, YamnaApiError } from '../../../lib/api';
import type { Lang } from '../../../lib/i18n';
import { useMediaBlobUrl } from '../../../lib/media-cache';
import {
  STORY_FONT_OPTIONS,
  STORY_GRADIENT_KEYS,
  STORY_GRADIENTS,
  STORY_STICKER_PRESETS,
  StoryAudience,
  StoryFontStyle,
  StoryGradientKey,
  storyAudienceLabel,
} from '../types';

export interface CreateStoryPayload {
  caption?: string;
  mediaAssetId?: string;
  bgGradient: StoryGradientKey;
  audience: StoryAudience;
  fontStyle: StoryFontStyle;
  stickerText?: string | null;
  allowReplies: boolean;
}

export interface StoryCreatorStudioProps {
  lang: Lang;
  token: string;
  currentUser: {
    id: string;
    username: string;
    fullName: string;
    avatarMediaId?: string | null;
  };
  busy?: boolean;
  onClose: () => void;
  onPublish: (payload: CreateStoryPayload) => Promise<void>;
  onOpenArchive?: () => void;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

function StudioMediaBg({ mediaId, token }: { mediaId: string; token: string }) {
  const url = useMediaBlobUrl(mediaId, token);
  if (!url) return null;
  return <img src={url} alt="" className="ym-sty-canvas-img" />;
}

export function StoryCreatorStudio({
  lang,
  token,
  currentUser,
  busy = false,
  onClose,
  onPublish,
  onOpenArchive,
  onFeedback,
}: StoryCreatorStudioProps) {
  const ar = lang === 'ar';
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [mode, setMode] = useState<'text' | 'media'>('text');
  const [caption, setCaption] = useState('');
  const [bgGradient, setBgGradient] = useState<StoryGradientKey>('crimson');
  const [fontStyle, setFontStyle] = useState<StoryFontStyle>('clean');
  const [audience, setAudience] = useState<StoryAudience>('public');
  const [stickerText, setStickerText] = useState('');
  const [allowReplies, setAllowReplies] = useState(true);
  const [uploadedMedia, setUploadedMedia] = useState<MediaAssetItem | null>(null);
  const [uploading, setUploading] = useState(false);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploading(true);
    try {
      const res = await apiUploadMedia<MediaAssetItem>(file, token, lang);
      setUploadedMedia(res.data);
      setMode('media');
    } catch (err) {
      if (err instanceof YamnaApiError) {
        onFeedback('error', `[${err.code}] ${err.localized(lang)}`);
      } else if (err instanceof Error) {
        onFeedback('error', err.message);
      }
    } finally {
      setUploading(false);
    }
  };

  const canPublish = (caption.trim().length > 0 || Boolean(uploadedMedia)) && !busy && !uploading;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canPublish) return;
    await onPublish({
      ...(caption.trim() ? { caption: caption.trim() } : {}),
      ...(uploadedMedia ? { mediaAssetId: uploadedMedia.id } : {}),
      bgGradient,
      audience,
      fontStyle,
      stickerText: stickerText.trim() || null,
      allowReplies,
    });
  };

  return (
    <div
      className="fb-modal-backdrop ym-sty-studio-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={ar ? 'استوديو إنشاء القصة' : 'Create Story Studio'}
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <div className="ym-sty-studio-shell">
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
          style={{ display: 'none' }}
          onChange={(e) => void handleFile(e)}
        />

        {/* Controls Rail (Facebook /stories/create Start Pane) */}
        <aside className="ym-sty-studio-rail">
          <header className="ym-sty-studio-head">
            <div className="row-inline" style={{ gap: '0.55rem' }}>
              <span className="ym-sty-studio-brand-badge">
                <StoriesIcon size={18} />
              </span>
              <div>
                <h2>{ar ? 'إنشاء قصة' : 'Create a Story'}</h2>
                <p>{ar ? 'تظهر لمدة 24 ساعة ثم تُحفظ في أرشيفك' : 'Live for 24 hours, then saved to your archive'}</p>
              </div>
            </div>
            <button
              type="button"
              className="ds-icon-ghost-btn"
              onClick={onClose}
              aria-label={ar ? 'إغلاق استوديو القصة' : 'Close story studio'}
            >
              <XIcon size={18} />
            </button>
          </header>

          {/* Author + Privacy Row */}
          <div className="ym-sty-studio-author">
            <Avatar name={currentUser.fullName} mediaId={currentUser.avatarMediaId} token={token} size="md" />
            <div style={{ minWidth: 0, flex: 1 }}>
              <strong dir="auto" style={{ display: 'block', fontSize: '0.92rem' }}>
                {currentUser.fullName}
              </strong>
              <span style={{ fontSize: '0.76rem', color: 'var(--yamna-text-secondary)' }}>
                {ar ? 'مدة العرض: 24 ساعة' : 'Duration: 24 hours'}
              </span>
            </div>
            {onOpenArchive && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  onClose();
                  onOpenArchive();
                }}
              >
                {ar ? 'الأرشيف' : 'Archive'}
              </button>
            )}
          </div>

          {/* Mode Switcher Tabs (Facebook Photo Story vs Text Story) */}
          <div className="ym-sty-mode-tabs" role="tablist" aria-label={ar ? 'نوع القصة' : 'Story type'}>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'text'}
              className={`ym-sty-mode-tab ${mode === 'text' ? 'active' : ''}`}
              onClick={() => setMode('text')}
            >
              <span>Aa</span>
              <strong>{ar ? 'قصة نصية' : 'Text Story'}</strong>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'media'}
              className={`ym-sty-mode-tab ${mode === 'media' ? 'active' : ''}`}
              onClick={() => {
                setMode('media');
                if (!uploadedMedia) fileRef.current?.click();
              }}
            >
              <ImageIcon size={17} />
              <strong>{ar ? 'صورة / فيديو' : 'Photo / Video'}</strong>
            </button>
          </div>

          <form className="ym-sty-studio-form" onSubmit={(e) => void handleSubmit(e)}>
            {/* Caption */}
            <div className="form-group">
              <div className="row-inline" style={{ justifyContent: 'space-between' }}>
                <label>{ar ? 'ابدأ الكتابة' : 'Start typing'}</label>
                <span className="fb-label-hint">{caption.length}/500</span>
              </div>
              <textarea
                className="input"
                dir={caption ? 'auto' : undefined}
                rows={3}
                maxLength={500}
                placeholder={ar ? 'شارك فكرة، حكمة، أو لحظة من يومك...' : 'Share a thought or moment from your day...'}
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
              />
            </div>

            {/* Media Upload Box (when in media mode or already attached) */}
            {(mode === 'media' || uploadedMedia) && (
              <div className="form-group">
                <label>{ar ? 'الوسائط المرفقة' : 'Attached Media'}</label>
                <div className="row-inline" style={{ gap: '0.45rem' }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ flex: 1 }}
                    disabled={uploading || busy}
                    onClick={() => fileRef.current?.click()}
                  >
                    <ImageIcon size={15} />
                    <span>
                      {uploading
                        ? (ar ? 'جاري الرفع...' : 'Uploading...')
                        : uploadedMedia
                          ? (ar ? 'تغيير الصورة أو الفيديو' : 'Replace photo / video')
                          : (ar ? 'اختيار صورة أو فيديو من جهازك' : 'Choose photo or video')}
                    </span>
                  </button>
                  {uploadedMedia && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setUploadedMedia(null)}
                      aria-label={ar ? 'إزالة الوسائط' : 'Remove media'}
                    >
                      <TrashIcon size={14} />
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Typography Selector */}
            <div className="form-group">
              <label>{ar ? 'نمط الخط' : 'Typography'}</label>
              <div className="ym-sty-font-pills">
                {STORY_FONT_OPTIONS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={`ym-sty-font-pill font-${f.id} ${fontStyle === f.id ? 'active' : ''}`}
                    onClick={() => setFontStyle(f.id)}
                  >
                    {ar ? f.ar : f.en}
                  </button>
                ))}
              </div>
            </div>

            {/* 8 Curated Gradient Backdrops */}
            <div className="form-group">
              <label>{ar ? 'الخلفية' : 'Background'}</label>
              <div className="ym-sty-swatches">
                {STORY_GRADIENT_KEYS.map((key) => (
                  <button
                    key={key}
                    type="button"
                    className={`ym-sty-swatch ${bgGradient === key ? 'active' : ''}`}
                    style={{ background: STORY_GRADIENTS[key] }}
                    aria-label={key}
                    onClick={() => setBgGradient(key)}
                  />
                ))}
              </div>
            </div>

            {/* Optional Sticker / Mood / Location Pill */}
            <div className="form-group">
              <label>
                <SmileIcon size={14} /> {ar ? 'ملصق موقع أو حالة (اختياري)' : 'Location / Mood Sticker (optional)'}
              </label>
              <div className="ym-sty-sticker-chips">
                {STORY_STICKER_PRESETS.map((st) => {
                  const val = ar ? st.ar : st.en;
                  const active = stickerText === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      className={`ym-sty-sticker-chip ${active ? 'active' : ''}`}
                      onClick={() => setStickerText(active ? '' : val)}
                    >
                      {val}
                    </button>
                  );
                })}
              </div>
              <input
                className="input"
                style={{ marginTop: '0.45rem' }}
                dir={stickerText ? 'auto' : undefined}
                maxLength={100}
                placeholder={ar ? 'أو اكتب ملصقك المخصص هنا...' : 'Or type a custom sticker...'}
                value={stickerText}
                onChange={(e) => setStickerText(e.target.value)}
              />
            </div>

            {/* Privacy / Audience Control (Facebook Story Privacy) */}
            <div className="form-group">
              <label>{ar ? 'خصوصية القصة (من يمكنه المشاهدة؟)' : 'Story Privacy'}</label>
              <div className="ym-sty-audience-grid">
                {(
                  [
                    { id: 'public', ar: 'عام', en: 'Public', icon: <GlobeIcon size={15} /> },
                    { id: 'friends', ar: 'الأصدقاء', en: 'Friends', icon: <UsersIcon size={15} /> },
                    { id: 'close_friends', ar: 'أصدقاء مقربون', en: 'Close Friends', icon: <ShieldIcon size={15} /> },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`ym-sty-audience-btn ${audience === opt.id ? 'active' : ''} aud-${opt.id}`}
                    onClick={() => setAudience(opt.id)}
                  >
                    {opt.icon}
                    <span>{ar ? opt.ar : opt.en}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Replies Toggle */}
            <label className="checkbox-row" style={{ marginBottom: '0.75rem' }}>
              <input
                type="checkbox"
                checked={allowReplies}
                onChange={(e) => setAllowReplies(e.target.checked)}
              />
              <span>{ar ? 'السماح للأصدقاء بالرد على القصة عبر المحادثات' : 'Allow replies to this story via messages'}</span>
            </label>

            {/* Footer Actions */}
            <div className="ym-sty-studio-footer">
              <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
                {ar ? 'تجاهل' : 'Discard'}
              </button>
              <button type="submit" className="btn btn-primary" style={{ flex: 1 }} disabled={!canPublish}>
                <PlusIcon size={15} />
                <span>{busy ? (ar ? 'جاري النشر...' : 'Sharing...') : (ar ? 'مشاركة في القصة' : 'Share to Story')}</span>
              </button>
            </div>
          </form>
        </aside>

        {/* Live 9:16 Phone Preview Stage (Facebook /stories/create Canvas) */}
        <section className="ym-sty-studio-stage" aria-label={ar ? 'معاينة القصة' : 'Story Preview'}>
          <div className="ym-sty-stage-label">{ar ? 'معاينة مباشرة (9:16)' : 'Live Preview (9:16)'}</div>
          <div
            className="ym-sty-phone-preview"
            style={{ background: STORY_GRADIENTS[bgGradient] ?? STORY_GRADIENTS.crimson }}
          >
            {uploadedMedia && uploadedMedia.mediaType !== 'video' && (
              <StudioMediaBg mediaId={uploadedMedia.id} token={token} />
            )}
            <div className="ym-sty-canvas-scrim" />

            {/* Mock progress bar + header */}
            <div className="ym-sty-preview-chrome">
              <div className="ym-sty-prog-row">
                <div className="ym-sty-prog-seg">
                  <div className="ym-sty-prog-fill" style={{ width: '58%' }} />
                </div>
              </div>
              <div className="ym-sty-viewer-meta-row">
                <Avatar name={currentUser.fullName} mediaId={currentUser.avatarMediaId} token={token} size="sm" />
                <div className="ym-sty-viewer-meta-txt">
                  <strong dir="auto">{currentUser.fullName}</strong>
                  <span>
                    {ar ? 'الآن' : 'Now'} · {storyAudienceLabel(audience, ar)}
                    {!allowReplies && (
                      <>
                        {' '}
                        · <LockIcon size={11} />
                      </>
                    )}
                  </span>
                </div>
              </div>
            </div>

            {/* Live Center Content */}
            <div className="ym-sty-canvas-center">
              {uploadedMedia?.mediaType === 'video' && (
                <div className="ym-sty-video-pill">🎬 {ar ? 'مقطع فيديو مرفق' : 'Video attached'}</div>
              )}
              {stickerText.trim() && (
                <div className="ym-sty-sticker-badge" dir="auto">
                  {stickerText.trim()}
                </div>
              )}
              <p className={`ym-sty-canvas-caption font-${fontStyle}`} dir="auto">
                {caption.trim() || (uploadedMedia ? '' : (ar ? 'ابدأ الكتابة لمعاينة قصتك هنا...' : 'Start typing to preview...'))}
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
