import { Lang } from '../../lib/i18n';
import { DirectMessageItem, TimelineEntry } from './types';

const NUMERIC_ID_RE = /^\d{1,19}$/;
const GROUP_WINDOW_MS = 3 * 60 * 1000; // Group consecutive same-sender messages within 3 minutes

/**
 * BigInt-safe comparison for numeric PostgreSQL BIGINT IDs, placing optimistic
 * temporary IDs (`tmp_...`) cleanly after committed messages in chronological order.
 */
export function compareMessagesChronologically(a: DirectMessageItem, b: DirectMessageItem): number {
  const aNum = NUMERIC_ID_RE.test(a.id);
  const bNum = NUMERIC_ID_RE.test(b.id);
  if (aNum && bNum) {
    const ba = BigInt(a.id);
    const bb = BigInt(b.id);
    if (ba < bb) return -1;
    if (ba > bb) return 1;
    return 0;
  }
  const ta = new Date(a.createdAt).getTime();
  const tb = new Date(b.createdAt).getTime();
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) {
    return ta - tb;
  }
  if (aNum !== bNum) return aNum ? -1 : 1;
  return a.id.localeCompare(b.id);
}

/**
 * Deduplicates and merges message lists chronologically by server `id` and `clientMessageId`,
 * automatically replacing optimistic local messages when the committed server copy arrives.
 */
export function mergeMessagesChronologically(
  existing: DirectMessageItem[],
  incoming: DirectMessageItem[],
): DirectMessageItem[] {
  const byId = new Map<string, DirectMessageItem>();
  const clientIdToServerId = new Map<string, string>();

  const upsert = (msg: DirectMessageItem) => {
    const isServer = NUMERIC_ID_RE.test(msg.id);
    if (isServer && msg.clientMessageId) {
      clientIdToServerId.set(msg.clientMessageId, msg.id);
      // Remove any optimistic temp placeholder matching this clientMessageId
      for (const [k, v] of byId.entries()) {
        if (!NUMERIC_ID_RE.test(k) && v.clientMessageId === msg.clientMessageId) {
          byId.delete(k);
        }
      }
    }
    if (!isServer && msg.clientMessageId && clientIdToServerId.has(msg.clientMessageId)) {
      return;
    }
    const prev = byId.get(msg.id);
    if (!prev) {
      byId.set(
        msg.id,
        isServer ? { ...msg, localStatus: undefined, localError: undefined } : msg,
      );
    } else {
      const rank = (s?: string | null): number =>
        s === 'read' ? 2 : s === 'delivered' ? 1 : 0;
      const mergedReadAt = msg.readAt ?? prev.readAt ?? null;
      const mergedDeliveredAt = msg.deliveredAt ?? prev.deliveredAt ?? null;
      const bestRank = Math.max(
        rank(prev.deliveryStatus),
        rank(msg.deliveryStatus),
        mergedReadAt ? 2 : mergedDeliveredAt ? 1 : 0,
      );
      const mergedStatus = bestRank >= 2 ? 'read' : bestRank === 1 ? 'delivered' : 'sent';
      byId.set(msg.id, {
        ...prev,
        ...msg,
        deliveredAt: mergedDeliveredAt,
        readAt: mergedReadAt,
        deliveryStatus: mergedStatus,
        localStatus: isServer ? undefined : msg.localStatus,
        localError: isServer ? undefined : msg.localError,
      });
    }
  };

  for (const m of existing) upsert(m);
  for (const m of incoming) upsert(m);

  return Array.from(byId.values()).sort(compareMessagesChronologically);
}

/** Formats crisp clock time for message bubbles (e.g., 10:15 م / 10:15 PM). */
export function formatMessageClockTime(iso: string, lang: Lang): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-US', {
      hour: 'numeric',
      minute: '2-digit',
    }).format(d);
  } catch {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
}

function getLocalDayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Formats clean Messenger/WhatsApp day separator labels (اليوم / أمس / ٢٣ نوفمبر). */
export function formatDaySeparatorLabel(iso: string, lang: Lang): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const todayKey = getLocalDayKey(now);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const yesterdayKey = getLocalDayKey(yesterday);
  const targetKey = getLocalDayKey(d);

  if (targetKey === todayKey) return lang === 'ar' ? 'اليوم' : 'Today';
  if (targetKey === yesterdayKey) return lang === 'ar' ? 'أمس' : 'Yesterday';

  try {
    return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-US', {
      day: 'numeric',
      month: 'long',
      year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
    }).format(d);
  } catch {
    return d.toLocaleDateString();
  }
}

/**
 * Transforms a chronological message array into a grouped Messenger-grade timeline
 * with date divider pills and consecutive same-sender bubble clusters.
 */
export function buildTimelineEntries(
  messages: DirectMessageItem[],
  currentUserId: string,
  lang: Lang,
): TimelineEntry[] {
  const sorted = [...messages].sort(compareMessagesChronologically);
  const entries: TimelineEntry[] = [];
  let lastDayKey: string | null = null;

  for (let i = 0; i < sorted.length; i += 1) {
    const cur = sorted[i];
    const prev = i > 0 ? sorted[i - 1] : null;
    const next = i + 1 < sorted.length ? sorted[i + 1] : null;

    const curDate = new Date(cur.createdAt);
    const curDayKey = Number.isNaN(curDate.getTime()) ? 'unknown' : getLocalDayKey(curDate);

    if (curDayKey !== lastDayKey) {
      entries.push({
        kind: 'date',
        key: `date-${curDayKey}-${i}`,
        label: formatDaySeparatorLabel(cur.createdAt, lang),
      });
      lastDayKey = curDayKey;
    }

    const curTs = curDate.getTime();
    const prevDate = prev ? new Date(prev.createdAt) : null;
    const nextDate = next ? new Date(next.createdAt) : null;

    const samePrevSender =
      prev !== null &&
      prev.senderUserId === cur.senderUserId &&
      prevDate !== null &&
      getLocalDayKey(prevDate) === curDayKey &&
      Math.abs(curTs - prevDate.getTime()) <= GROUP_WINDOW_MS &&
      prev.localStatus !== 'failed';

    const sameNextSender =
      next !== null &&
      next.senderUserId === cur.senderUserId &&
      nextDate !== null &&
      getLocalDayKey(nextDate) === curDayKey &&
      Math.abs(nextDate.getTime() - curTs) <= GROUP_WINDOW_MS &&
      cur.localStatus !== 'failed';

    entries.push({
      kind: 'message',
      key: cur.id,
      message: cur,
      mine: cur.senderUserId === currentUserId,
      isFirstInGroup: !samePrevSender,
      isLastInGroup: !sameNextSender,
      showTime: !sameNextSender || cur.localStatus === 'failed' || cur.localStatus === 'sending',
    });
  }

  return entries;
}

/** Generates a 8-64 char [a-zA-Z0-9_-] idempotency key matching backend messaging.schemas.ts. */
export function generateClientMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const rand = Math.random().toString(36).slice(2, 12);
  return `msg_${Date.now().toString(36)}_${rand}`;
}

export function formatUnreadBadge(count: number): string {
  if (count > 99) return '99+';
  return String(count);
}
