'use client';

import React, { useState } from 'react';
import { CalendarIcon, XIcon } from '../../../components/Icons';
import { Lang } from '../../../lib/i18n';

interface CreateEventModalProps {
  lang: Lang;
  isOpen: boolean;
  isSubmitting: boolean;
  onClose: () => void;
  onSubmit: (data: {
    title: string;
    description?: string;
    startsAt: string;
    endsAt?: string;
    timezone: string;
    locationLabel?: string;
  }) => void;
}

export function CreateEventModal({
  lang,
  isOpen,
  isSubmitting,
  onClose,
  onSubmit,
}: CreateEventModalProps) {
  const ar = lang === 'ar';
  const defaultTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Aden';

  // Default to tomorrow 10:00 AM
  const defaultStartsAt = new Date(Date.now() + 86_400_000);
  defaultStartsAt.setMinutes(0, 0, 0);
  const defaultStartsStr = defaultStartsAt.toISOString().slice(0, 16);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [startsAt, setStartsAt] = useState(defaultStartsStr);
  const [locationLabel, setLocationLabel] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError(ar ? 'يرجى إدخال عنوان الموعد أو الفعالية' : 'Please enter event title');
      return;
    }
    const startMs = new Date(startsAt).getTime();
    if (isNaN(startMs) || startMs <= Date.now()) {
      setError(ar ? 'يجب أن يكون وقت بدء الفعالية في المستقبل' : 'Start time must be in the future');
      return;
    }
    onSubmit({
      title: trimmedTitle,
      description: description.trim() || undefined,
      startsAt: new Date(startsAt).toISOString(),
      timezone: defaultTimezone,
      locationLabel: locationLabel.trim() || undefined,
    });
  };

  return (
    <div className="ym-modal-backdrop" onClick={onClose}>
      <div
        className="ym-modal-card"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ym-event-title"
      >
        <div className="ym-modal-head">
          <div className="ym-modal-title-wrap">
            <span className="ym-modal-icon-badge" style={{ color: '#ec4899', background: '#ec489915' }}>
              <CalendarIcon size={20} />
            </span>
            <h3 id="ym-event-title">{ar ? 'تحديد موعد / فعالية دردشة' : 'Schedule Chat Event'}</h3>
          </div>
          <button type="button" className="ym-modal-close" onClick={onClose} aria-label={ar ? 'إغلاق' : 'Close'}>
            <XIcon size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="ym-modal-body">
          {error && <div className="ym-modal-alert danger">{error}</div>}

          <div className="ym-form-group">
            <label className="ym-form-label">{ar ? 'عنوان الموعد أو الفعالية' : 'Event Title'}</label>
            <input
              type="text"
              className="ym-form-input"
              maxLength={180}
              placeholder={ar ? 'مثال: اجتماع عمل، مناسبة، موعد...' : 'e.g., Meeting, Coffee, Review...'}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              autoFocus
            />
          </div>

          <div className="ym-form-group">
            <label className="ym-form-label">{ar ? 'التاريخ والوقت' : 'Date and Time'}</label>
            <input
              type="datetime-local"
              className="ym-form-input"
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
              required
            />
            <span className="ym-form-hint">
              {ar ? `المنطقة الزمنية: ${defaultTimezone}` : `Timezone: ${defaultTimezone}`}
            </span>
          </div>

          <div className="ym-form-group">
            <label className="ym-form-label">{ar ? 'المكان أو الرابط (اختياري)' : 'Location / Link (Optional)'}</label>
            <input
              type="text"
              className="ym-form-input"
              maxLength={200}
              placeholder={ar ? 'مثال: صنعاء، كافيه، أو رابط مكالمة' : 'e.g., Cafe, Office, or Link'}
              value={locationLabel}
              onChange={(e) => setLocationLabel(e.target.value)}
            />
          </div>

          <div className="ym-form-group">
            <label className="ym-form-label">{ar ? 'تفاصيل إضافية (اختياري)' : 'Description (Optional)'}</label>
            <textarea
              rows={2}
              className="ym-form-input"
              maxLength={1000}
              placeholder={ar ? 'أي ملاحظات للمشاركين...' : 'Any details for attendees...'}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="ym-modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={isSubmitting}>
              {ar ? 'إلغاء' : 'Cancel'}
            </button>
            <button type="submit" className="btn btn-primary" disabled={isSubmitting}>
              {isSubmitting ? (ar ? 'جاري الحفظ...' : 'Scheduling...') : (ar ? 'مشاركة الموعد' : 'Share Event')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
