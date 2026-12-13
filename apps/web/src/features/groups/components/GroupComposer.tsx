'use client';

import React, { useRef, useState } from 'react';
import {
  BarChartIcon,
  EyeOffIcon,
  ImageIcon,
  PlusIcon,
  ShieldIcon,
  XIcon,
} from '../../../components/Icons';
import { Avatar } from '../../../components/ui/Avatar';
import type { MediaAssetItem } from '../../../components/ui/MediaGrid';
import { apiUploadMedia, YamnaApiError } from '../../../lib/api';
import type { Lang } from '../../../lib/i18n';
import { useMediaBlobUrl } from '../../../lib/media-cache';
import type { GroupSummaryDto } from '../types';

export interface GroupComposerSubmitPayload {
  bodyText: string;
  mediaAssetIds: string[];
  isAnonymous: boolean;
  isPinned: boolean;
  poll?: { question: string; options: string[]; allowMultiple: boolean };
}

export interface GroupComposerProps {
  group: GroupSummaryDto;
  currentUser: { id: string; username: string; fullName: string; avatarMediaId?: string | null };
  lang: Lang;
  token: string;
  busy?: boolean;
  isStaff: boolean;
  onSubmit: (payload: GroupComposerSubmitPayload) => Promise<void>;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

function UploadedThumb({ asset, token, onRemove }: { asset: MediaAssetItem; token: string; onRemove: () => void }) {
  const blobUrl = useMediaBlobUrl(asset.mediaType === 'image' ? asset.id : null, token);
  return (
    <div className="ym-grp-composer-thumb">
      {asset.mediaType === 'image' && blobUrl ? (
        <img src={blobUrl} alt="" />
      ) : (
        <div className="ym-grp-composer-thumb-vid">🎬</div>
      )}
      <button type="button" className="ym-grp-thumb-rm" onClick={onRemove} aria-label="Remove attachment">
        <XIcon size={12} />
      </button>
    </div>
  );
}

export function GroupComposer({
  group,
  currentUser,
  lang,
  token,
  busy = false,
  isStaff,
  onSubmit,
  onFeedback,
}: GroupComposerProps) {
  const ar = lang === 'ar';
  const [expanded, setExpanded] = useState(false);
  const [bodyText, setBodyText] = useState('');
  const [uploadedMedia, setUploadedMedia] = useState<MediaAssetItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [isPinned, setIsPinned] = useState(false);

  // Group Poll builder state
  const [pollOpen, setPollOpen] = useState(false);
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOptions, setPollOptions] = useState<string[]>(['', '']);
  const [pollMultiple, setPollMultiple] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    setExpanded(true);
    setUploading(true);
    try {
      const next: MediaAssetItem[] = [];
      for (const file of files.slice(0, 6 - uploadedMedia.length)) {
        const res = await apiUploadMedia<MediaAssetItem>(file, token, lang);
        next.push(res.data);
      }
      setUploadedMedia((prev) => [...prev, ...next]);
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

  const validPollOptions = pollOptions.map((o) => o.trim()).filter(Boolean);
  const pollValid = !pollOpen || (pollQuestion.trim().length >= 2 && validPollOptions.length >= 2);
  const hasContent = bodyText.trim().length > 0 || uploadedMedia.length > 0 || (pollOpen && pollValid);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasContent || !pollValid || busy || uploading) return;
    await onSubmit({
      bodyText: bodyText.trim(),
      mediaAssetIds: uploadedMedia.map((m) => m.id),
      isAnonymous: group.allowAnonymousPosts ? isAnonymous : false,
      isPinned: isStaff ? isPinned : false,
      ...(pollOpen
        ? {
            poll: {
              question: pollQuestion.trim(),
              options: validPollOptions,
              allowMultiple: pollMultiple,
            },
          }
        : {}),
    });
    setBodyText('');
    setUploadedMedia([]);
    setIsAnonymous(false);
    setIsPinned(false);
    setPollOpen(false);
    setPollQuestion('');
    setPollOptions(['', '']);
    setPollMultiple(false);
    setExpanded(false);
  };

  return (
    <section className="card ym-grp-composer">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
        style={{ display: 'none' }}
        onChange={(e) => void handleFilesSelected(e)}
      />

      <div className="ym-grp-composer-top">
        {isAnonymous ? (
          <div className="ym-grp-anon-avatar" aria-hidden="true">
            <EyeOffIcon size={18} />
          </div>
        ) : (
          <Avatar name={currentUser.fullName} mediaId={currentUser.avatarMediaId} token={token} size="md" />
        )}
        {!expanded ? (
          <button
            type="button"
            className="ym-grp-composer-pill"
            onClick={() => setExpanded(true)}
          >
            {ar ? `اكتب شيئًا في ${group.name}...` : `Write something in ${group.name}...`}
          </button>
        ) : (
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="ym-grp-composer-author-meta">
              <strong dir="auto">
                {isAnonymous ? (ar ? 'مشارك مجهول الهوية' : 'Anonymous Participant') : currentUser.fullName}
              </strong>
              {group.requirePostApproval && !isStaff && (
                <span className="badge badge-primary">
                  {ar ? 'سيُراجع من المشرف قبل النشر' : 'Requires moderator approval'}
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {expanded && (
        <form onSubmit={(e) => void handleSubmit(e)} style={{ marginTop: '0.65rem' }}>
          <textarea
            className="input ym-grp-composer-textarea"
            dir={bodyText ? 'auto' : undefined}
            rows={3}
            autoFocus
            placeholder={
              pollOpen
                ? (ar ? 'أضف سياقًا اختياريًا حول الاستطلاع...' : 'Add optional context for your poll...')
                : (ar ? `شارك سؤالًا أو خبرة أو صورة مع أعضاء ${group.name}...` : `Share a question, update, or photo with ${group.name}...`)
            }
            value={bodyText}
            onChange={(e) => setBodyText(e.target.value)}
          />

          {/* Uploaded Media Preview Strip */}
          {uploadedMedia.length > 0 && (
            <div className="ym-grp-composer-thumbs">
              {uploadedMedia.map((m) => (
                <UploadedThumb
                  key={m.id}
                  asset={m}
                  token={token}
                  onRemove={() => setUploadedMedia((prev) => prev.filter((x) => x.id !== m.id))}
                />
              ))}
            </div>
          )}

          {/* Inline Group Poll Builder */}
          {pollOpen && (
            <div className="ym-grp-poll-builder">
              <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                <strong style={{ fontSize: '0.86rem' }}>
                  <BarChartIcon size={15} /> {ar ? 'استطلاع رأي للمجموعة' : 'Group Poll'}
                </strong>
                <button
                  type="button"
                  className="ds-icon-ghost-btn"
                  onClick={() => setPollOpen(false)}
                  aria-label={ar ? 'إزالة الاستطلاع' : 'Remove poll'}
                >
                  <XIcon size={15} />
                </button>
              </div>
              <input
                className="input"
                dir={pollQuestion ? 'auto' : undefined}
                placeholder={ar ? 'سؤال الاستطلاع...' : 'Poll question...'}
                value={pollQuestion}
                onChange={(e) => setPollQuestion(e.target.value)}
                style={{ marginBottom: '0.5rem' }}
              />
              <div className="stack" style={{ gap: '0.4rem' }}>
                {pollOptions.map((opt, idx) => (
                  <div key={idx} className="row-inline" style={{ gap: '0.4rem' }}>
                    <input
                      className="input"
                      style={{ flex: 1 }}
                      dir={opt ? 'auto' : undefined}
                      placeholder={ar ? `الخيار ${idx + 1}` : `Option ${idx + 1}`}
                      value={opt}
                      onChange={(e) =>
                        setPollOptions((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
                      }
                    />
                    {pollOptions.length > 2 && (
                      <button
                        type="button"
                        className="ds-icon-ghost-btn"
                        onClick={() => setPollOptions((prev) => prev.filter((_, i) => i !== idx))}
                        aria-label="Remove option"
                      >
                        <XIcon size={14} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <div className="row-inline" style={{ justifyContent: 'space-between', marginTop: '0.55rem' }}>
                {pollOptions.length < 6 ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setPollOptions((prev) => [...prev, ''])}
                  >
                    <PlusIcon size={13} /> {ar ? 'إضافة خيار' : 'Add option'}
                  </button>
                ) : (
                  <span />
                )}
                <label className="checkbox-row" style={{ margin: 0, fontSize: '0.8rem' }}>
                  <input
                    type="checkbox"
                    checked={pollMultiple}
                    onChange={(e) => setPollMultiple(e.target.checked)}
                  />
                  <span>{ar ? 'السماح بأكثر من إجابة' : 'Allow multiple choices'}</span>
                </label>
              </div>
            </div>
          )}

          {/* Post Option Pills (Anonymous / Pin) */}
          <div className="ym-grp-composer-options">
            {group.allowAnonymousPosts && (
              <label className={`ym-grp-opt-chip ${isAnonymous ? 'active' : ''}`}>
                <input
                  type="checkbox"
                  checked={isAnonymous}
                  onChange={(e) => setIsAnonymous(e.target.checked)}
                />
                <EyeOffIcon size={14} />
                <span>{ar ? 'نشر كمجهول الهوية' : 'Post anonymously'}</span>
              </label>
            )}
            {isStaff && (
              <label className={`ym-grp-opt-chip ${isPinned ? 'active' : ''}`}>
                <input
                  type="checkbox"
                  checked={isPinned}
                  onChange={(e) => setIsPinned(e.target.checked)}
                />
                <ShieldIcon size={14} />
                <span>{ar ? 'تثبيت في العناصر المميزة' : 'Pin to Featured'}</span>
              </label>
            )}
          </div>

          <div className="row-inline" style={{ justifyContent: 'flex-end', marginTop: '0.7rem', gap: '0.5rem' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setExpanded(false)}
              disabled={busy || uploading}
            >
              {ar ? 'إلغاء' : 'Cancel'}
            </button>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={busy || uploading || !hasContent || !pollValid}
            >
              {uploading
                ? (ar ? 'جاري رفع الوسائط...' : 'Uploading...')
                : (ar ? 'نشر في المجموعة' : 'Post to Group')}
            </button>
          </div>
        </form>
      )}

      {/* Facebook-Exact Bottom Action Bar (Photo/Video · Anonymous · Poll) */}
      <div className="ym-grp-composer-actions">
        <button
          type="button"
          className="ym-grp-action-btn"
          disabled={uploading}
          onClick={() => fileInputRef.current?.click()}
        >
          <ImageIcon size={18} />
          <span>{ar ? 'صورة / فيديو' : 'Photo / Video'}</span>
        </button>

        {group.allowAnonymousPosts && (
          <button
            type="button"
            className={`ym-grp-action-btn ${isAnonymous ? 'active' : ''}`}
            onClick={() => {
              setExpanded(true);
              setIsAnonymous((v) => !v);
            }}
          >
            <EyeOffIcon size={18} />
            <span>{ar ? 'منشور مجهول' : 'Anonymous Post'}</span>
          </button>
        )}

        <button
          type="button"
          className={`ym-grp-action-btn ${pollOpen ? 'active' : ''}`}
          onClick={() => {
            setExpanded(true);
            setPollOpen((v) => !v);
          }}
        >
          <BarChartIcon size={18} />
          <span>{ar ? 'استطلاع رأي' : 'Poll'}</span>
        </button>
      </div>
    </section>
  );
}
