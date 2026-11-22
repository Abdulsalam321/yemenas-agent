import { Lang } from './i18n';

/**
 * Natural Arabic-First & English Relative Timestamps.
 * Replaces verbose ISO/locale strings with social-network-grade phrasing.
 */
export function formatRelativeTime(isoDate: string, lang: Lang): string {
  const ts = new Date(isoDate).getTime();
  if (Number.isNaN(ts)) return isoDate;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  const ar = lang === 'ar';

  if (diffSec < 45) return ar ? 'الآن' : 'Just now';

  const mins = Math.floor(diffSec / 60);
  if (mins < 60) {
    if (ar) {
      if (mins === 1) return 'منذ دقيقة';
      if (mins === 2) return 'منذ دقيقتين';
      if (mins <= 10) return `منذ ${mins} دقائق`;
      return `منذ ${mins} دقيقة`;
    }
    return `${mins}m`;
  }

  const hrs = Math.floor(mins / 60);
  if (hrs < 24) {
    if (ar) {
      if (hrs === 1) return 'منذ ساعة';
      if (hrs === 2) return 'منذ ساعتين';
      if (hrs <= 10) return `منذ ${hrs} ساعات`;
      return `منذ ${hrs} ساعة`;
    }
    return `${hrs}h`;
  }

  const days = Math.floor(hrs / 24);
  if (days === 1) return ar ? 'أمس' : 'Yesterday';
  if (days < 7) {
    if (ar) {
      if (days === 2) return 'منذ يومين';
      return `منذ ${days} أيام`;
    }
    return `${days}d`;
  }

  try {
    return new Intl.DateTimeFormat(ar ? 'ar-EG' : 'en-US', {
      day: 'numeric',
      month: 'short',
      year: days > 300 ? 'numeric' : undefined,
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleDateString();
  }
}

export function formatFullDateTime(isoDate: string, lang: Lang): string {
  const ts = new Date(isoDate).getTime();
  if (Number.isNaN(ts)) return isoDate;
  try {
    return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleString();
  }
}

export function getInitials(name: string): string {
  const clean = name.trim();
  if (!clean) return 'ي';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0][0].toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function formatCompactCount(count: number, lang: Lang): string {
  if (count < 1000) return String(count);
  try {
    return new Intl.NumberFormat(lang === 'ar' ? 'ar-EG' : 'en-US', {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(count);
  } catch {
    return `${(count / 1000).toFixed(1)}k`;
  }
}
