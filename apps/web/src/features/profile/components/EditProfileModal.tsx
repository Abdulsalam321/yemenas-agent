'use client';

import React, { useRef, useState } from 'react';
import { CameraIcon, TrashIcon, XIcon } from '../../../components/Icons';
import { Avatar } from '../../../components/ui/Avatar';
import type { MediaAssetItem } from '../../../components/ui/MediaGrid';
import { apiUploadMedia, YamnaApiError } from '../../../lib/api';
import type { Lang } from '../../../lib/i18n';
import { useMediaBlobUrl } from '../../../lib/media-cache';
import {
  PROFILE_CATEGORIES,
  ProfileViewDto,
  RELATIONSHIP_LABELS,
  RelationshipStatusKey,
} from '../types';

export interface EditProfilePayload {
  fullName: string;
  bio: string | null;
  avatarMediaId?: string | null;
  coverMediaId?: string | null;
  profileCategory: string | null;
  workTitle: string | null;
  education: string | null;
  city: string | null;
  hometown: string | null;
  relationshipStatus: RelationshipStatusKey | null;
  websiteUrl: string | null;
  accountVisibility: 'public' | 'private';
}

export interface EditProfileModalProps {
  profile: ProfileViewDto;
  lang: Lang;
  token: string;
  busy?: boolean;
  onClose: () => void;
  onSave: (payload: EditProfilePayload) => Promise<void>;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

export function EditProfileModal({
  profile,
  lang,
  token,
  busy = false,
  onClose,
  onSave,
  onFeedback,
}: EditProfileModalProps) {
  const ar = lang === 'ar';

  const [fullName, setFullName] = useState(profile.fullName);
  const [bio, setBio] = useState(profile.bio ?? '');
  const [profileCategory, setProfileCategory] = useState(profile.profileCategory ?? '');
  const [workTitle, setWorkTitle] = useState(profile.workTitle ?? '');
  const [education, setEducation] = useState(profile.education ?? '');
  const [city, setCity] = useState(profile.city ?? '');
  const [hometown, setHometown] = useState(profile.hometown ?? '');
  const [relationshipStatus, setRelationshipStatus] = useState<RelationshipStatusKey | ''>(
    profile.relationshipStatus ?? '',
  );
  const [websiteUrl, setWebsiteUrl] = useState(profile.websiteUrl ?? '');
  const [accountVisibility, setAccountVisibility] = useState<'public' | 'private'>(profile.accountVisibility);

  const [avatarMediaId, setAvatarMediaId] = useState<string | null>(profile.avatarMediaId);
  const [coverMediaId, setCoverMediaId] = useState<string | null>(profile.coverMediaId);
  const [uploading, setUploading] = useState<'avatar' | 'cover' | null>(null);

  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);
  const coverBlobUrl = useMediaBlobUrl(coverMediaId, token);

  const handleUpload = async (kind: 'avatar' | 'cover', file: File) => {
    setUploading(kind);
    try {
      const up = await apiUploadMedia<MediaAssetItem>(file, token, lang);
      if (kind === 'avatar') setAvatarMediaId(up.data.id);
      else setCoverMediaId(up.data.id);
    } catch (err) {
      if (err instanceof YamnaApiError) {
        onFeedback('error', `[${err.code}] ${err.localized(lang)}`);
      } else if (err instanceof Error) {
        onFeedback('error', err.message);
      }
    } finally {
      setUploading(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (fullName.trim().length < 2) return;
    await onSave({
      fullName: fullName.trim(),
      bio: bio.trim() || null,
      avatarMediaId,
      coverMediaId,
      profileCategory: profileCategory.trim() || null,
      workTitle: workTitle.trim() || null,
      education: education.trim() || null,
      city: city.trim() || null,
      hometown: hometown.trim() || null,
      relationshipStatus: relationshipStatus || null,
      websiteUrl: websiteUrl.trim() || null,
      accountVisibility,
    });
  };

  return (
    <div
      className="fb-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={ar ? 'تعديل الملف الشخصي' : 'Edit Profile'}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="fb-signup-modal ym-prof-edit-modal">
        <div className="fb-signup-header">
          <div>
            <h2>{ar ? 'تعديل الملف الشخصي' : 'Edit Profile'}</h2>
            <p>{ar ? 'حدّث صورتك وغلافك ونبذتك وتفاصيل "حول".' : 'Customize your avatar, cover, bio, and About details.'}</p>
          </div>
          <button type="button" className="ds-icon-ghost-btn" onClick={onClose} aria-label={ar ? 'إغلاق' : 'Close'}>
            <XIcon size={18} />
          </button>
        </div>

        <form className="fb-signup-body ym-prof-edit-body" onSubmit={(e) => void handleSubmit(e)}>
          {/* Section 1: Avatar */}
          <div className="ym-prof-edit-section">
            <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.6rem' }}>
              <strong>{ar ? 'صورة الملف الشخصي' : 'Profile Picture'}</strong>
              <div className="row-inline" style={{ gap: '0.35rem' }}>
                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void handleUpload('avatar', f);
                  }}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={Boolean(uploading) || busy}
                  onClick={() => avatarInputRef.current?.click()}
                >
                  <CameraIcon size={14} />
                  <span>{uploading === 'avatar' ? (ar ? 'جاري الرفع...' : 'Uploading...') : (ar ? 'تعديل' : 'Edit')}</span>
                </button>
                {avatarMediaId && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={Boolean(uploading) || busy}
                    onClick={() => setAvatarMediaId(null)}
                    aria-label={ar ? 'إزالة الصورة' : 'Remove avatar'}
                  >
                    <TrashIcon size={14} />
                  </button>
                )}
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <Avatar name={fullName || profile.fullName} mediaId={avatarMediaId} token={token} size="xl" />
            </div>
          </div>

          {/* Section 2: Cover Photo */}
          <div className="ym-prof-edit-section">
            <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.6rem' }}>
              <strong>{ar ? 'صورة الغلاف' : 'Cover Photo'}</strong>
              <div className="row-inline" style={{ gap: '0.35rem' }}>
                <input
                  ref={coverInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void handleUpload('cover', f);
                  }}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={Boolean(uploading) || busy}
                  onClick={() => coverInputRef.current?.click()}
                >
                  <CameraIcon size={14} />
                  <span>{uploading === 'cover' ? (ar ? 'جاري الرفع...' : 'Uploading...') : (ar ? 'تعديل' : 'Edit')}</span>
                </button>
                {coverMediaId && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={Boolean(uploading) || busy}
                    onClick={() => setCoverMediaId(null)}
                    aria-label={ar ? 'إزالة الغلاف' : 'Remove cover'}
                  >
                    <TrashIcon size={14} />
                  </button>
                )}
              </div>
            </div>
            <div
              className="ym-prof-edit-cover-preview"
              style={coverBlobUrl ? { backgroundImage: `url(${coverBlobUrl})` } : undefined}
            />
          </div>

          {/* Section 3: Identity & Bio */}
          <div className="ym-prof-edit-section">
            <div className="form-group">
              <label>{ar ? 'الاسم الكامل *' : 'Full Name *'}</label>
              <input
                className="input"
                dir={fullName ? 'auto' : undefined}
                required
                minLength={2}
                maxLength={150}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
            </div>

            <div className="form-group">
              <div className="row-inline" style={{ justifyContent: 'space-between' }}>
                <label>{ar ? 'النبذة المختصرة (Bio)' : 'Bio'}</label>
                <span className="fb-label-hint">{bio.length}/300</span>
              </div>
              <textarea
                className="input"
                dir={bio ? 'auto' : undefined}
                rows={3}
                maxLength={300}
                placeholder={ar ? 'عرّف أصدقاءك ومتابعيك بك باختصار...' : 'Describe yourself briefly...'}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
              />
            </div>

            <div className="fb-name-row">
              <div className="form-group">
                <label>{ar ? 'التصنيف المهني / الشخصي' : 'Profile Category'}</label>
                <select className="select" value={profileCategory} onChange={(e) => setProfileCategory(e.target.value)}>
                  {PROFILE_CATEGORIES.map((c) => (
                    <option key={c.id || 'none'} value={c.id}>
                      {ar ? c.ar : c.en}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                <label>{ar ? 'الحالة الاجتماعية' : 'Relationship Status'}</label>
                <select
                  className="select"
                  value={relationshipStatus}
                  onChange={(e) => setRelationshipStatus(e.target.value as RelationshipStatusKey | '')}
                >
                  <option value="">{ar ? '— غير محددة —' : '— Not specified —'}</option>
                  {(Object.keys(RELATIONSHIP_LABELS) as RelationshipStatusKey[]).map((key) => (
                    <option key={key} value={key}>
                      {ar ? RELATIONSHIP_LABELS[key].ar : RELATIONSHIP_LABELS[key].en}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="form-group">
              <label>{ar ? 'العمل' : 'Work'}</label>
              <input
                className="input"
                dir={workTitle ? 'auto' : undefined}
                maxLength={140}
                placeholder={ar ? 'مثال: مهندس برمجيات أول لدى يمنا' : 'e.g. Senior Engineer at YAMNA'}
                value={workTitle}
                onChange={(e) => setWorkTitle(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label>{ar ? 'التعليم' : 'Education'}</label>
              <input
                className="input"
                dir={education ? 'auto' : undefined}
                maxLength={160}
                placeholder={ar ? 'مثال: بكالوريوس علوم حاسوب — جامعة صنعاء' : 'e.g. B.Sc. Computer Science — Sanaa University'}
                value={education}
                onChange={(e) => setEducation(e.target.value)}
              />
            </div>

            <div className="fb-name-row">
              <div className="form-group">
                <label>{ar ? 'المدينة الحالية (يقيم في)' : 'Current City'}</label>
                <input
                  className="input"
                  dir={city ? 'auto' : undefined}
                  maxLength={100}
                  placeholder={ar ? 'مثال: صنعاء، اليمن' : 'e.g. Sanaa, Yemen'}
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>{ar ? 'البلدة الأصلية (من)' : 'Hometown'}</label>
                <input
                  className="input"
                  dir={hometown ? 'auto' : undefined}
                  maxLength={100}
                  placeholder={ar ? 'مثال: عدن · تعز · حضرموت' : 'e.g. Aden, Taiz'}
                  value={hometown}
                  onChange={(e) => setHometown(e.target.value)}
                />
              </div>
            </div>

            <div className="fb-name-row">
              <div className="form-group">
                <label>{ar ? 'الموقع الإلكتروني' : 'Website'}</label>
                <input
                  className="input mono"
                  type="url"
                  placeholder="https://..."
                  value={websiteUrl}
                  onChange={(e) => setWebsiteUrl(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>{ar ? 'ظهور الحساب' : 'Account Visibility'}</label>
                <select
                  className="select"
                  value={accountVisibility}
                  onChange={(e) => setAccountVisibility(e.target.value as 'public' | 'private')}
                >
                  <option value="public">{ar ? 'عام (مفتوح للمتابعة)' : 'Public'}</option>
                  <option value="private">{ar ? 'خاص (بموافقة)' : 'Private'}</option>
                </select>
              </div>
            </div>
          </div>

          <div className="row-inline" style={{ justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.75rem' }}>
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
              {ar ? 'إلغاء' : 'Cancel'}
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || Boolean(uploading) || fullName.trim().length < 2}>
              {ar ? 'حفظ التغييرات' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
