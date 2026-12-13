'use client';

import React, { useState } from 'react';
import { UserPlusIcon, XIcon } from '../../../components/Icons';
import { Lang } from '../../../lib/i18n';

interface ShareContactModalProps {
  lang: Lang;
  isOpen: boolean;
  isSubmitting: boolean;
  onClose: () => void;
  onSubmit: (data: {
    fullName: string;
    phoneE164?: string;
    username?: string;
    bio?: string;
  }) => void;
}

export function ShareContactModal({
  lang,
  isOpen,
  isSubmitting,
  onClose,
  onSubmit,
}: ShareContactModalProps) {
  const ar = lang === 'ar';
  const [fullName, setFullName] = useState('');
  const [phoneE164, setPhoneE164] = useState('');
  const [username, setUsername] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmedName = fullName.trim();
    if (!trimmedName) {
      setError(ar ? 'يرجى إدخال اسم جهة الاتصال' : 'Please enter contact name');
      return;
    }
    const trimmedPhone = phoneE164.trim();
    if (!trimmedPhone && !username.trim()) {
      setError(ar ? 'يرجى إدخال رقم الهاتف أو المعرف' : 'Please enter phone or username');
      return;
    }
    onSubmit({
      fullName: trimmedName,
      phoneE164: trimmedPhone || undefined,
      username: username.trim().replace(/^@/, '') || undefined,
    });
  };

  return (
    <div className="ym-modal-backdrop" onClick={onClose}>
      <div
        className="ym-modal-card"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ym-contact-title"
      >
        <div className="ym-modal-head">
          <div className="ym-modal-title-wrap">
            <span className="ym-modal-icon-badge" style={{ color: '#10b981', background: '#10b98115' }}>
              <UserPlusIcon size={20} />
            </span>
            <h3 id="ym-contact-title">{ar ? 'مشاركة بطاقة جهة اتصال' : 'Share Contact Card'}</h3>
          </div>
          <button type="button" className="ym-modal-close" onClick={onClose} aria-label={ar ? 'إغلاق' : 'Close'}>
            <XIcon size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="ym-modal-body">
          {error && <div className="ym-modal-alert danger">{error}</div>}

          <div className="ym-form-group">
            <label className="ym-form-label">{ar ? 'الاسم الكامل' : 'Full Name'}</label>
            <input
              type="text"
              className="ym-form-input"
              maxLength={100}
              placeholder={ar ? 'مثال: محمد أحمد' : 'e.g. Mohammed Ahmed'}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              required
              autoFocus
            />
          </div>

          <div className="ym-form-group">
            <label className="ym-form-label">{ar ? 'رقم الهاتف (E.164)' : 'Phone Number'}</label>
            <input
              type="tel"
              className="ym-form-input ltr"
              placeholder="+967..."
              value={phoneE164}
              onChange={(e) => setPhoneE164(e.target.value)}
            />
          </div>

          <div className="ym-form-group">
            <label className="ym-form-label">{ar ? 'اسم المستخدم على يمنا (اختياري)' : 'YAMNA Username (Optional)'}</label>
            <input
              type="text"
              className="ym-form-input ltr"
              placeholder="@username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>

          <div className="ym-modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={isSubmitting}>
              {ar ? 'إلغاء' : 'Cancel'}
            </button>
            <button type="submit" className="btn btn-primary" disabled={isSubmitting}>
              {isSubmitting ? (ar ? 'جاري المشاركة...' : 'Sharing...') : (ar ? 'إرسال جهة الاتصال' : 'Share Contact')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
