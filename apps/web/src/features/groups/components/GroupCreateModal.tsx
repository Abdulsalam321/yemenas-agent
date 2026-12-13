'use client';

import React, { useRef, useState } from 'react';
import { CameraIcon, GlobeIcon, GroupsIcon, LockIcon, XIcon } from '../../../components/Icons';
import type { MediaAssetItem } from '../../../components/ui/MediaGrid';
import { apiUploadMedia, YamnaApiError } from '../../../lib/api';
import type { Lang } from '../../../lib/i18n';
import { useMediaBlobUrl } from '../../../lib/media-cache';
import { GROUP_CATEGORIES, GroupSummaryDto } from '../types';

export interface GroupFormPayload {
  name: string;
  description?: string;
  privacyType: 'public' | 'private';
  visibility: 'visible' | 'hidden';
  category?: string;
  locationText?: string;
  coverMediaId?: string | null;
  requirePostApproval: boolean;
  allowAnonymousPosts: boolean;
}

export interface GroupCreateModalProps {
  mode: 'create' | 'edit';
  initialGroup?: GroupSummaryDto | null;
  lang: Lang;
  token: string;
  busy?: boolean;
  onClose: () => void;
  onSubmit: (payload: GroupFormPayload) => Promise<void>;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

export function GroupCreateModal({
  mode,
  initialGroup,
  lang,
  token,
  busy = false,
  onClose,
  onSubmit,
  onFeedback,
}: GroupCreateModalProps) {
  const ar = lang === 'ar';
  const isEdit = mode === 'edit' && Boolean(initialGroup);

  const [name, setName] = useState(initialGroup?.name ?? '');
  const [description, setDescription] = useState(initialGroup?.description ?? '');
  const [category, setCategory] = useState(initialGroup?.category ?? '');
  const [locationText, setLocationText] = useState(initialGroup?.locationText ?? '');
  const [privacyType, setPrivacyType] = useState<'public' | 'private'>(initialGroup?.privacyType ?? 'public');
  const [visibility, setVisibility] = useState<'visible' | 'hidden'>(initialGroup?.visibility ?? 'visible');
  const [requirePostApproval, setRequirePostApproval] = useState(Boolean(initialGroup?.requirePostApproval));
  const [allowAnonymousPosts, setAllowAnonymousPosts] = useState(initialGroup?.allowAnonymousPosts ?? true);
  const [coverMediaId, setCoverMediaId] = useState<string | null>(initialGroup?.coverMediaId ?? null);
  const [uploadingCover, setUploadingCover] = useState(false);

  const fileRef = useRef<HTMLInputElement | null>(null);
  const coverUrl = useMediaBlobUrl(coverMediaId, token);

  const handleCoverSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingCover(true);
    try {
      const res = await apiUploadMedia<MediaAssetItem>(file, token, lang);
      setCoverMediaId(res.data.id);
    } catch (err) {
      if (err instanceof YamnaApiError) {
        onFeedback('error', `[${err.code}] ${err.localized(lang)}`);
      } else if (err instanceof Error) {
        onFeedback('error', err.message);
      }
    } finally {
      setUploadingCover(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 2) return;
    await onSubmit({
      name: name.trim(),
      description: description.trim() || undefined,
      privacyType,
      visibility,
      category: category.trim() || undefined,
      locationText: locationText.trim() || undefined,
      coverMediaId,
      requirePostApproval,
      allowAnonymousPosts,
    });
  };

  return (
    <div
      className="fb-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={isEdit ? (ar ? 'إعدادات المجموعة' : 'Group Settings') : (ar ? 'إنشاء مجموعة جديدة' : 'Create New Group')}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="fb-signup-modal ym-grp-modal">
        <div className="fb-signup-header">
          <div>
            <h2>{isEdit ? (ar ? 'إعدادات المجموعة' : 'Group Settings') : (ar ? 'إنشاء مجموعة جديدة' : 'Create New Group')}</h2>
            <p>
              {isEdit
                ? (ar ? 'حدّث هوية المجموعة وصلاحيات الخصوصية والنشر.' : 'Update group identity, privacy, and posting policies.')
                : (ar ? 'ابنِ مجتمعًا يمنيًا حول اهتمام مشترك أو مدينة بخصوصية كاملة.' : 'Build a Yemeni community around a shared interest or city.')}
            </p>
          </div>
          <button type="button" className="ds-icon-ghost-btn" onClick={onClose} aria-label={ar ? 'إغلاق' : 'Close'}>
            <XIcon size={18} />
          </button>
        </div>

        <form className="fb-signup-body ym-grp-modal-body" onSubmit={(e) => void handleSubmit(e)}>
          {/* Live Cover Banner Preview */}
          <div className="ym-grp-modal-cover" style={coverUrl ? { backgroundImage: `url(${coverUrl})` } : undefined}>
            {!coverUrl && (
              <div className="ym-grp-modal-cover-placeholder">
                <GroupsIcon size={28} />
                <span>{name.trim() || (ar ? 'معاينة غلاف المجموعة' : 'Group Cover Preview')}</span>
              </div>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              style={{ display: 'none' }}
              onChange={(e) => void handleCoverSelected(e)}
            />
            <div className="ym-grp-modal-cover-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={uploadingCover || busy}
                onClick={() => fileRef.current?.click()}
              >
                <CameraIcon size={14} />
                <span>
                  {uploadingCover
                    ? (ar ? 'جاري الرفع...' : 'Uploading...')
                    : coverMediaId
                      ? (ar ? 'تغيير الغلاف' : 'Change Cover')
                      : (ar ? 'رفع صورة غلاف' : 'Upload Cover')}
                </span>
              </button>
              {coverMediaId && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={uploadingCover || busy}
                  onClick={() => setCoverMediaId(null)}
                >
                  <XIcon size={13} />
                </button>
              )}
            </div>
          </div>

          <div className="form-group">
            <label>{ar ? 'اسم المجموعة *' : 'Group Name *'}</label>
            <input
              className="input"
              dir={name ? 'auto' : undefined}
              required
              minLength={2}
              maxLength={150}
              placeholder={ar ? 'مثال: مطوّرو صنعاء وعدن — مجتمع التقنية' : 'e.g. Yemen Developers Community'}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label>{ar ? 'وصف المجموعة' : 'Description'}</label>
            <textarea
              className="input"
              dir={description ? 'auto' : undefined}
              rows={3}
              maxLength={2000}
              placeholder={ar ? 'عرّف الأعضاء بهدف المجموعة وموضوعاتها...' : 'Tell people what this group is about...'}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="fb-name-row">
            <div className="form-group">
              <label>{ar ? 'التصنيف' : 'Category'}</label>
              <select className="select" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">{ar ? '— اختر تصنيفًا —' : '— Select category —'}</option>
                {GROUP_CATEGORIES.filter((c) => c.id).map((c) => (
                  <option key={c.id} value={c.id}>
                    {ar ? c.ar : c.en}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label>{ar ? 'المدينة / الموقع (اختياري)' : 'City / Location (optional)'}</label>
              <input
                className="input"
                dir={locationText ? 'auto' : undefined}
                maxLength={120}
                placeholder={ar ? 'مثال: صنعاء · عدن · تعز' : 'e.g. Sanaa, Aden'}
                value={locationText}
                onChange={(e) => setLocationText(e.target.value)}
              />
            </div>
          </div>

          {/* Privacy Cards (Facebook Exact Choice) */}
          <div className="form-group">
            <label>{ar ? 'اختيار الخصوصية' : 'Choose Privacy'}</label>
            <div className="ym-grp-choice-grid">
              <button
                type="button"
                className={`ym-grp-choice-card ${privacyType === 'public' ? 'active' : ''}`}
                onClick={() => setPrivacyType('public')}
              >
                <GlobeIcon size={18} />
                <div>
                  <strong>{ar ? 'عامة' : 'Public'}</strong>
                  <span>{ar ? 'يمكن لأي شخص رؤية الأعضاء والمنشورات والانضمام فورًا.' : 'Anyone can see members, posts, and join immediately.'}</span>
                </div>
              </button>
              <button
                type="button"
                className={`ym-grp-choice-card ${privacyType === 'private' ? 'active' : ''}`}
                onClick={() => setPrivacyType('private')}
              >
                <LockIcon size={18} />
                <div>
                  <strong>{ar ? 'خاصة' : 'Private'}</strong>
                  <span>{ar ? 'الأعضاء فقط يرون المنشورات، والانضمام بموافقة المشرف.' : 'Only members see posts; joining requires approval.'}</span>
                </div>
              </button>
            </div>
          </div>

          {privacyType === 'private' && (
            <div className="form-group">
              <label>{ar ? 'إخفاء المجموعة (الظهور في البحث)' : 'Group Visibility'}</label>
              <select
                className="select"
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as 'visible' | 'hidden')}
              >
                <option value="visible">{ar ? 'مرئية — يمكن لأي شخص العثور على هذه المجموعة' : 'Visible — Anyone can find this group'}</option>
                <option value="hidden">{ar ? 'مخفية — الأعضاء فقط يمكنهم العثور عليها' : 'Hidden — Only members can find this group'}</option>
              </select>
            </div>
          )}

          <div className="ym-grp-toggles">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={requirePostApproval}
                onChange={(e) => setRequirePostApproval(e.target.checked)}
              />
              <span>
                {ar
                  ? 'مراجعة واعتماد منشورات الأعضاء قبل نشرها'
                  : 'Require admin/moderator approval for member posts'}
              </span>
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={allowAnonymousPosts}
                onChange={(e) => setAllowAnonymousPosts(e.target.checked)}
              />
              <span>
                {ar
                  ? 'السماح بالنشر كمشارك مجهول الهوية (مع حفظ الهوية للمشرفين)'
                  : 'Allow anonymous participation (moderators retain audit visibility)'}
              </span>
            </label>
          </div>

          <div className="row-inline" style={{ justifyContent: 'flex-end', marginTop: '0.85rem' }}>
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
              {ar ? 'إلغاء' : 'Cancel'}
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || uploadingCover || name.trim().length < 2}>
              {isEdit ? (ar ? 'حفظ التغييرات' : 'Save Changes') : (ar ? 'إنشاء المجموعة' : 'Create Group')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
