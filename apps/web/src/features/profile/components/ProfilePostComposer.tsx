'use client';

import React, { useRef, useState } from 'react';
import { GlobeIcon, ImageIcon, LockIcon, UsersIcon, XIcon } from '../../../components/Icons';
import { Avatar } from '../../../components/ui/Avatar';
import type { MediaAssetItem } from '../../../components/ui/MediaGrid';
import type { PostAudience } from '../../../components/ui/PostCard';
import { apiUploadMedia, YamnaApiError } from '../../../lib/api';
import type { Lang } from '../../../lib/i18n';
import { useMediaBlobUrl } from '../../../lib/media-cache';

export interface ProfilePostComposerProps {
  user: { fullName: string; avatarMediaId?: string | null };
  defaultAudience: PostAudience;
  lang: Lang;
  token: string;
  busy?: boolean;
  onPublish: (payload: { bodyText: string; mediaAssetIds: string[]; audience: PostAudience }) => Promise<void>;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

function ComposerThumb({ asset, token, onRemove }: { asset: MediaAssetItem; token: string; onRemove: () => void }) {
  const url = useMediaBlobUrl(asset.mediaType === 'image' ? asset.id : null, token);
  return (
    <div className="ym-grp-composer-thumb">
      {asset.mediaType === 'image' && url ? <img src={url} alt="" /> : <div className="ym-grp-composer-thumb-vid">🎬</div>}
      <button type="button" className="ym-grp-thumb-rm" onClick={onRemove} aria-label="Remove">
        <XIcon size={12} />
      </button>
    </div>
  );
}

export function ProfilePostComposer({
  user,
  defaultAudience,
  lang,
  token,
  busy = false,
  onPublish,
  onFeedback,
}: ProfilePostComposerProps) {
  const ar = lang === 'ar';
  const [expanded, setExpanded] = useState(false);
  const [bodyText, setBodyText] = useState('');
  const [audience, setAudience] = useState<PostAudience>(defaultAudience);
  const [media, setMedia] = useState<MediaAssetItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const firstName = user.fullName.trim().split(/\s+/)[0] || user.fullName;

  const handleFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    setExpanded(true);
    setUploading(true);
    try {
      const next: MediaAssetItem[] = [];
      for (const file of files.slice(0, 6 - media.length)) {
        const up = await apiUploadMedia<MediaAssetItem>(file, token, lang);
        next.push(up.data);
      }
      setMedia((prev) => [...prev, ...next]);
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

  const canSubmit = (bodyText.trim().length > 0 || media.length > 0) && !busy && !uploading;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    await onPublish({
      bodyText: bodyText.trim(),
      mediaAssetIds: media.map((m) => m.id),
      audience,
    });
    setBodyText('');
    setMedia([]);
    setExpanded(false);
  };

  return (
    <section className="card ym-prof-composer">
      <input
        ref={fileRef}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
        style={{ display: 'none' }}
        onChange={(e) => void handleFiles(e)}
      />

      <div className="ym-grp-composer-top">
        <Avatar name={user.fullName} mediaId={user.avatarMediaId} token={token} size="md" />
        {!expanded ? (
          <button type="button" className="ym-grp-composer-pill" onClick={() => setExpanded(true)}>
            {ar ? `بم تفكر يا ${firstName}؟` : `What's on your mind, ${firstName}?`}
          </button>
        ) : (
          <div className="row-inline" style={{ flex: 1, justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.4rem' }}>
            <strong dir="auto">{user.fullName}</strong>
            <select
              className="select"
              style={{ width: 'auto', minHeight: '32px', fontSize: '0.8rem' }}
              value={audience}
              onChange={(e) => setAudience(e.target.value as PostAudience)}
              aria-label={ar ? 'جمهور المنشور' : 'Post audience'}
            >
              <option value="public">{ar ? '🌐 عام' : '🌐 Public'}</option>
              <option value="friends">{ar ? '👥 الأصدقاء' : '👥 Friends'}</option>
              <option value="followers">{ar ? '📣 المتابعون' : '📣 Followers'}</option>
              <option value="only_me">{ar ? '🔒 أنا فقط' : '🔒 Only Me'}</option>
            </select>
          </div>
        )}
      </div>

      {expanded && (
        <form onSubmit={(e) => void submit(e)} style={{ marginTop: '0.65rem' }}>
          <textarea
            className="input ym-grp-composer-textarea"
            dir={bodyText ? 'auto' : undefined}
            rows={3}
            autoFocus
            placeholder={ar ? `شارك تحديثًا أو صورة على ملفك الشخصي...` : `Share an update or photo on your profile...`}
            value={bodyText}
            onChange={(e) => setBodyText(e.target.value)}
          />

          {media.length > 0 && (
            <div className="ym-grp-composer-thumbs">
              {media.map((m) => (
                <ComposerThumb
                  key={m.id}
                  asset={m}
                  token={token}
                  onRemove={() => setMedia((prev) => prev.filter((x) => x.id !== m.id))}
                />
              ))}
            </div>
          )}

          <div className="row-inline" style={{ justifyContent: 'flex-end', gap: '0.45rem', marginTop: '0.65rem' }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setExpanded(false)} disabled={busy}>
              {ar ? 'إلغاء' : 'Cancel'}
            </button>
            <button type="submit" className="btn btn-primary btn-sm" disabled={!canSubmit}>
              {uploading ? (ar ? 'جاري الرفع...' : 'Uploading...') : (ar ? 'نشر الآن' : 'Post')}
            </button>
          </div>
        </form>
      )}

      <div className="ym-grp-composer-actions">
        <button type="button" className="ym-grp-action-btn" disabled={uploading} onClick={() => fileRef.current?.click()}>
          <ImageIcon size={18} />
          <span>{ar ? 'صورة / فيديو' : 'Photo / Video'}</span>
        </button>
        <button type="button" className="ym-grp-action-btn" onClick={() => setExpanded(true)}>
          {audience === 'only_me' ? <LockIcon size={16} /> : audience === 'public' ? <GlobeIcon size={16} /> : <UsersIcon size={16} />}
          <span>{ar ? 'كتابة منشور' : 'Write Post'}</span>
        </button>
      </div>
    </section>
  );
}
