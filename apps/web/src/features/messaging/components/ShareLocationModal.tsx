'use client';

import React, { useState } from 'react';
import { MapPinIcon, RefreshIcon, XIcon } from '../../../components/Icons';
import { Lang } from '../../../lib/i18n';

interface ShareLocationModalProps {
  lang: Lang;
  isOpen: boolean;
  isSubmitting: boolean;
  onClose: () => void;
  onSubmit: (data: {
    label?: string;
    lat: number;
    lng: number;
  }) => void;
}

export function ShareLocationModal({
  lang,
  isOpen,
  isSubmitting,
  onClose,
  onSubmit,
}: ShareLocationModalProps) {
  const ar = lang === 'ar';
  const [label, setLabel] = useState('');
  const [lat, setLat] = useState<number | null>(null);
  const [lng, setLng] = useState<number | null>(null);
  const [isLocating, setIsLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleGetLocation = () => {
    if (!navigator.geolocation) {
      setError(ar ? 'خدمة تحديد الموقع غير مدعومة في متصفحك' : 'Geolocation is not supported by your browser');
      return;
    }
    setIsLocating(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(Number(pos.coords.latitude.toFixed(6)));
        setLng(Number(pos.coords.longitude.toFixed(6)));
        setIsLocating(false);
      },
      (err) => {
        setIsLocating(false);
        setError(
          ar
            ? 'تعذر تحديد موقعك الحالي. تأكد من منح الإذن للمتصفح أو أدخل الإحداثيات يدوياً.'
            : 'Could not acquire your current location. Please check browser permissions.',
        );
      },
      { timeout: 10_000, enableHighAccuracy: true },
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (lat === null || lng === null) {
      setError(ar ? 'يرجى تحديد الموقع أو جلب إحداثياتك الحالية أولاً' : 'Please get or enter coordinates first');
      return;
    }
    onSubmit({
      label: label.trim() || undefined,
      lat,
      lng,
    });
  };

  return (
    <div className="ym-modal-backdrop" onClick={onClose}>
      <div
        className="ym-modal-card"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ym-loc-title"
      >
        <div className="ym-modal-head">
          <div className="ym-modal-title-wrap">
            <span className="ym-modal-icon-badge" style={{ color: '#f59e0b', background: '#f59e0b15' }}>
              <MapPinIcon size={20} />
            </span>
            <h3 id="ym-loc-title">{ar ? 'مشاركة الموقع لمرة واحدة' : 'Share One-Time Location'}</h3>
          </div>
          <button type="button" className="ym-modal-close" onClick={onClose} aria-label={ar ? 'إغلاق' : 'Close'}>
            <XIcon size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="ym-modal-body">
          {error && <div className="ym-modal-alert danger">{error}</div>}

          <div className="ym-loc-acquire-box">
            <p>
              {ar
                ? 'مشاركة آمنة لمرة واحدة لنقطة موقعك الحالية (بدون أي تتبع مباشر في الخلفية).'
                : 'One-time static point sharing. Zero live background location tracking.'}
            </p>
            <button
              type="button"
              className="btn btn-secondary ym-loc-btn"
              onClick={handleGetLocation}
              disabled={isLocating}
            >
              {isLocating ? <RefreshIcon size={16} className="spin" /> : <MapPinIcon size={16} />}
              <span>{isLocating ? (ar ? 'جاري تحديد موقعك...' : 'Locating...') : (ar ? 'تحديد موقعي الحالي بدقة' : 'Get My Current Location')}</span>
            </button>
          </div>

          <div className="ym-form-group">
            <label className="ym-form-label">{ar ? 'اسم أو وصف المكان (اختياري)' : 'Place Label (Optional)'}</label>
            <input
              type="text"
              className="ym-form-input"
              maxLength={200}
              placeholder={ar ? 'مثال: البيت، ميدان التحرير، العمل...' : 'e.g. Home, Office, Downtown...'}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </div>

          <div className="ym-form-row">
            <div className="ym-form-group">
              <label className="ym-form-label">{ar ? 'خط العرض (Latitude)' : 'Latitude'}</label>
              <input
                type="number"
                step="0.000001"
                className="ym-form-input ltr"
                placeholder="15.369445"
                value={lat !== null ? lat : ''}
                onChange={(e) => setLat(parseFloat(e.target.value) || null)}
                required
              />
            </div>
            <div className="ym-form-group">
              <label className="ym-form-label">{ar ? 'خط الطول (Longitude)' : 'Longitude'}</label>
              <input
                type="number"
                step="0.000001"
                className="ym-form-input ltr"
                placeholder="44.191006"
                value={lng !== null ? lng : ''}
                onChange={(e) => setLng(parseFloat(e.target.value) || null)}
                required
              />
            </div>
          </div>

          <div className="ym-modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={isSubmitting}>
              {ar ? 'إلغاء' : 'Cancel'}
            </button>
            <button type="submit" className="btn btn-primary" disabled={isSubmitting || lat === null || lng === null}>
              {isSubmitting ? (ar ? 'جاري المشاركة...' : 'Sharing...') : (ar ? 'إرسال الموقع' : 'Send Location')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
