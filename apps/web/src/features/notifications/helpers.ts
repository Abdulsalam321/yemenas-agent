import {
  NOTIFICATION_TYPES,
  NotificationItem,
  NotificationPreferences,
  normalizeNotificationType,
} from '../../lib/notifications';

export type NotificationReadFilter = 'all' | 'unread';
export type NotificationCategoryFilter =
  | 'all'
  | 'requests'
  | 'interactions'
  | 'messages'
  | 'groups'
  | 'security';

export interface NotificationRichCopy {
  prefix: string;
  actorName: string;
  suffix: string;
  snippet?: string | null;
}

export interface NotificationBadgeStyle {
  kind: 'friend' | 'comment' | 'reaction' | 'message' | 'group' | 'reel' | 'security' | 'report' | 'bell';
  bg: string;
  emoji?: string;
}

const REACTION_EMOJI_MAP: Record<string, string> = {
  like: '👍',
  love: '❤️',
  haha: '😂',
  wow: '😮',
  sad: '😢',
  angry: '😡',
};

const REACTION_AR_MAP: Record<string, string> = {
  like: 'إعجاب',
  love: 'حب',
  haha: 'ضحك',
  wow: 'دهشة',
  sad: 'حزن',
  angry: 'غضب',
};

export function getNotificationBadgeStyle(item: NotificationItem): NotificationBadgeStyle {
  const canonical = normalizeNotificationType(item.notificationType);
  switch (canonical) {
    case NOTIFICATION_TYPES.FRIEND_REQUEST:
    case NOTIFICATION_TYPES.FRIEND_ACCEPTED:
      return { kind: 'friend', bg: 'linear-gradient(135deg, #3B9BFF 0%, #1877F2 100%)' };
    case NOTIFICATION_TYPES.COMMENT:
    case NOTIFICATION_TYPES.COMMENT_REPLY:
      return { kind: 'comment', bg: 'linear-gradient(135deg, #34D399 0%, #16A34A 100%)' };
    case NOTIFICATION_TYPES.POST_REACTION: {
      const rType = typeof item.payload?.reactionType === 'string' ? item.payload.reactionType : 'like';
      const emoji = REACTION_EMOJI_MAP[rType] ?? '❤️';
      const bg =
        rType === 'like'
          ? 'linear-gradient(135deg, #38A1FF 0%, #1877F2 100%)'
          : rType === 'love'
            ? 'linear-gradient(135deg, #FF5A7E 0%, #E11D48 100%)'
            : rType === 'angry'
              ? 'linear-gradient(135deg, #FB7185 0%, #DC2626 100%)'
              : 'linear-gradient(135deg, #FCD34D 0%, #F59E0B 100%)';
      return { kind: 'reaction', bg, emoji };
    }
    case NOTIFICATION_TYPES.DIRECT_MESSAGE_RECEIVED:
      return { kind: 'message', bg: 'linear-gradient(135deg, #A855F7 0%, #6D28D9 100%)' };
    case NOTIFICATION_TYPES.GROUP_JOIN_APPROVED:
      return { kind: 'group', bg: 'linear-gradient(135deg, #2DD4BF 0%, #0D9488 100%)' };
    case NOTIFICATION_TYPES.REEL_LIKED:
    case NOTIFICATION_TYPES.REEL_COMMENTED:
      return { kind: 'reel', bg: 'linear-gradient(135deg, #EC4899 0%, #B01038 100%)' };
    case NOTIFICATION_TYPES.REPORT_UPDATED:
      return { kind: 'report', bg: 'linear-gradient(135deg, #F59E0B 0%, #B45309 100%)' };
    case NOTIFICATION_TYPES.SECURITY_LOGIN_ALERT:
      return { kind: 'security', bg: 'linear-gradient(135deg, #EF4444 0%, #B91C1C 100%)' };
    default:
      return { kind: 'bell', bg: 'linear-gradient(135deg, #64748B 0%, #475569 100%)' };
  }
}

export function extractNotificationSnippet(item: NotificationItem): string | null {
  const canonical = normalizeNotificationType(item.notificationType);
  // Zero-Preview privacy guarantee for Direct Messages (PD-03)
  if (canonical === NOTIFICATION_TYPES.DIRECT_MESSAGE_RECEIVED) return null;

  const candidates = [
    item.payload?.contentSnippet,
    item.payload?.commentText,
    canonical === NOTIFICATION_TYPES.REPORT_UPDATED ? item.payload?.moderatorNote : null,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim().length > 0) {
      const cleaned = val.replace(/\s+/g, ' ').trim();
      return cleaned.length > 110 ? `${cleaned.slice(0, 109).trimEnd()}…` : cleaned;
    }
  }
  return null;
}

export function getNotificationThumbnailMediaId(item: NotificationItem): string | null {
  const raw = item.payload?.thumbnailMediaId;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

export function getNotificationMutualFriendsCount(item: NotificationItem): number {
  const raw = item.payload?.mutualFriendsCount;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  return 0;
}

export function formatMutualFriendsLabel(count: number, ar: boolean): string {
  if (ar) {
    if (count === 1) return 'صديق مشترك واحد';
    if (count === 2) return 'صديقان مشتركان';
    if (count <= 10) return `${count} أصدقاء مشتركين`;
    return `${count} صديقًا مشتركًا`;
  }
  return count === 1 ? '1 mutual friend' : `${count} mutual friends`;
}

export function getNotificationPrefKey(item: NotificationItem): keyof NotificationPreferences | null {
  if (item.isMandatory) return null;
  const canonical = normalizeNotificationType(item.notificationType);
  switch (canonical) {
    case NOTIFICATION_TYPES.FRIEND_REQUEST:
    case NOTIFICATION_TYPES.FRIEND_ACCEPTED:
      return 'friendRequestsPush';
    case NOTIFICATION_TYPES.COMMENT:
    case NOTIFICATION_TYPES.COMMENT_REPLY:
    case NOTIFICATION_TYPES.REEL_COMMENTED:
      return 'commentsPush';
    case NOTIFICATION_TYPES.POST_REACTION:
    case NOTIFICATION_TYPES.REEL_LIKED:
      return 'reactionsPush';
    case NOTIFICATION_TYPES.DIRECT_MESSAGE_RECEIVED:
      return 'messagesPush';
    case NOTIFICATION_TYPES.GROUP_JOIN_APPROVED:
      return 'groupsPush';
    case NOTIFICATION_TYPES.SECURITY_LOGIN_ALERT:
    case NOTIFICATION_TYPES.REPORT_UPDATED:
    default:
      return null;
  }
}

export function getNotificationPrefShortLabel(key: keyof NotificationPreferences, ar: boolean): string {
  const labels: Record<keyof NotificationPreferences, { ar: string; en: string }> = {
    pushEnabled: { ar: 'الدفع الفوري', en: 'push alerts' },
    emailEnabled: { ar: 'البريد الإلكتروني', en: 'email alerts' },
    friendRequestsPush: { ar: 'طلبات الصداقة', en: 'friend request alerts' },
    messagesPush: { ar: 'الرسائل المباشرة', en: 'message alerts' },
    commentsPush: { ar: 'التعليقات والردود', en: 'comment alerts' },
    reactionsPush: { ar: 'التفاعلات والإعجابات', en: 'reaction alerts' },
    groupsPush: { ar: 'تحديثات المجموعات', en: 'group updates' },
  };
  return ar ? labels[key].ar : labels[key].en;
}

export function splitNotificationRichCopy(item: NotificationItem, ar: boolean): NotificationRichCopy {
  const actorName = item.actor?.fullName ?? (ar ? 'إدارة يمنا' : 'YAMNA System');
  const canonical = normalizeNotificationType(item.notificationType);
  const snippet = extractNotificationSnippet(item);

  switch (canonical) {
    case NOTIFICATION_TYPES.FRIEND_REQUEST:
      return ar
        ? { prefix: 'أرسل لك ', actorName, suffix: ' طلب صداقة جديدًا.', snippet: null }
        : { prefix: '', actorName, suffix: ' sent you a friend request.', snippet: null };
    case NOTIFICATION_TYPES.FRIEND_ACCEPTED:
      return ar
        ? { prefix: 'وافق ', actorName, suffix: ' على طلب الصداقة. أصبحتما صديقين الآن!', snippet: null }
        : { prefix: '', actorName, suffix: ' accepted your friend request.', snippet: null };
    case NOTIFICATION_TYPES.COMMENT:
      return ar
        ? { prefix: 'علّق ', actorName, suffix: ' على منشورك.', snippet }
        : { prefix: '', actorName, suffix: ' commented on your post.', snippet };
    case NOTIFICATION_TYPES.COMMENT_REPLY:
      return ar
        ? { prefix: 'ردّ ', actorName, suffix: ' على تعليقك.', snippet }
        : { prefix: '', actorName, suffix: ' replied to your comment.', snippet };
    case NOTIFICATION_TYPES.POST_REACTION: {
      const rType = typeof item.payload?.reactionType === 'string' ? item.payload.reactionType : '';
      const emoji = REACTION_EMOJI_MAP[rType] ?? '';
      const labelAr = REACTION_AR_MAP[rType];
      return ar
        ? {
            prefix: 'تفاعل ',
            actorName,
            suffix: labelAr ? ` بـ ${labelAr} ${emoji} على منشورك.` : ' على منشورك.',
            snippet,
          }
        : {
            prefix: '',
            actorName,
            suffix: emoji ? ` reacted ${emoji} to your post.` : ' reacted to your post.',
            snippet,
          };
    }
    case NOTIFICATION_TYPES.DIRECT_MESSAGE_RECEIVED:
      return ar
        ? {
            prefix: 'أرسل لك ',
            actorName,
            suffix: item.payload?.isRequest ? ' طلب مراسلة جديدًا.' : ' رسالة مباشرة جديدة.',
            snippet: null,
          }
        : {
            prefix: '',
            actorName,
            suffix: item.payload?.isRequest ? ' sent you a message request.' : ' sent you a new message.',
            snippet: null,
          };
    case NOTIFICATION_TYPES.GROUP_JOIN_APPROVED: {
      const gName = typeof item.payload?.groupName === 'string' ? item.payload.groupName : '';
      return ar
        ? { prefix: 'تمت الموافقة على انضمامك لمجموعة ', actorName: gName || 'المجموعة', suffix: '.', snippet: null }
        : { prefix: 'Your request to join ', actorName: gName || 'the group', suffix: ' was approved.', snippet: null };
    }
    case NOTIFICATION_TYPES.REEL_LIKED:
      return ar
        ? { prefix: 'أُعجب ', actorName, suffix: ' بمقطع الريلز الخاص بك.', snippet }
        : { prefix: '', actorName, suffix: ' liked your Reel.', snippet };
    case NOTIFICATION_TYPES.REEL_COMMENTED:
      return ar
        ? { prefix: 'علّق ', actorName, suffix: ' على مقطع الريلز الخاص بك.', snippet }
        : { prefix: '', actorName, suffix: ' commented on your Reel.', snippet };
    case NOTIFICATION_TYPES.REPORT_UPDATED: {
      const decision = typeof item.payload?.decision === 'string' ? item.payload.decision : '';
      const decisionAr =
        decision === 'resolved_removed'
          ? 'تمت إزالة المحتوى المخالف بعد مراجعة بلاغك.'
          : decision === 'resolved_warned'
            ? 'تمت مراجعة بلاغك وتوجيه تحذير إشرافي.'
            : 'تمت مراجعة بلاغك وإغلاقه من قِبل فريق السلامة.';
      const decisionEn =
        decision === 'resolved_removed'
          ? 'reviewed your report and removed the violating content.'
          : decision === 'resolved_warned'
            ? 'reviewed your report and issued a moderation warning.'
            : 'reviewed and closed your report.';
      return ar
        ? { prefix: 'تحديث بلاغك — ', actorName: 'فريق السلامة في يمنا', suffix: `: ${decisionAr}`, snippet }
        : { prefix: '', actorName: 'YAMNA Safety Team', suffix: ` ${decisionEn}`, snippet };
    }
    case NOTIFICATION_TYPES.SECURITY_LOGIN_ALERT:
      return ar
        ? {
            prefix: 'تنبيه أمني إلزامي: ',
            actorName: 'أمان حسابك',
            suffix: ' — تم رصد نشاط تسجيل دخول جديد.',
            snippet: null,
          }
        : {
            prefix: 'Mandatory security alert: ',
            actorName: 'Account Security',
            suffix: ' — new login activity detected.',
            snippet: null,
          };
    default:
      return ar
        ? { prefix: 'إشعار جديد من ', actorName, suffix: '.', snippet }
        : { prefix: 'New notification from ', actorName, suffix: '.', snippet };
  }
}

export function matchesNotificationCategory(item: NotificationItem, cat: NotificationCategoryFilter): boolean {
  if (cat === 'all') return true;
  const canonical = normalizeNotificationType(item.notificationType);
  if (cat === 'requests') {
    return canonical === NOTIFICATION_TYPES.FRIEND_REQUEST || canonical === NOTIFICATION_TYPES.FRIEND_ACCEPTED;
  }
  if (cat === 'interactions') {
    return (
      canonical === NOTIFICATION_TYPES.COMMENT ||
      canonical === NOTIFICATION_TYPES.COMMENT_REPLY ||
      canonical === NOTIFICATION_TYPES.POST_REACTION ||
      canonical === NOTIFICATION_TYPES.REEL_LIKED ||
      canonical === NOTIFICATION_TYPES.REEL_COMMENTED
    );
  }
  if (cat === 'messages') {
    return canonical === NOTIFICATION_TYPES.DIRECT_MESSAGE_RECEIVED;
  }
  if (cat === 'groups') {
    return canonical === NOTIFICATION_TYPES.GROUP_JOIN_APPROVED;
  }
  if (cat === 'security') {
    return (
      canonical === NOTIFICATION_TYPES.SECURITY_LOGIN_ALERT ||
      canonical === NOTIFICATION_TYPES.REPORT_UPDATED ||
      item.isMandatory
    );
  }
  return true;
}

function normalizeArabicText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();
}

export function matchesNotificationSearch(item: NotificationItem, query: string, ar: boolean): boolean {
  const needle = normalizeArabicText(query);
  if (!needle) return true;
  const copy = splitNotificationRichCopy(item, ar);
  const haystack = normalizeArabicText(
    [
      copy.prefix,
      copy.actorName,
      copy.suffix,
      copy.snippet ?? '',
      item.actor?.username ?? '',
      typeof item.payload?.groupName === 'string' ? item.payload.groupName : '',
    ].join(' '),
  );
  return haystack.includes(needle);
}

export interface NotificationTimeSections {
  fresh: NotificationItem[];
  today: NotificationItem[];
  thisWeek: NotificationItem[];
  earlier: NotificationItem[];
}

/**
 * Facebook Comet 4-bucket chronological grouping:
 * - `fresh` (جديد / New): ALL unread items OR any item within the last 2 hours
 * - `today` (اليوم / Today): read items from earlier today
 * - `thisWeek` (هذا الأسبوع / This Week): read items from the last 7 days
 * - `earlier` (الأقدم / Earlier): read items older than 7 days
 */
export function groupNotificationsByTime(items: NotificationItem[]): NotificationTimeSections {
  const now = Date.now();
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();
  const twoHoursMs = 2 * 60 * 60 * 1000;
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

  const fresh: NotificationItem[] = [];
  const today: NotificationItem[] = [];
  const thisWeek: NotificationItem[] = [];
  const earlier: NotificationItem[] = [];

  for (const item of items) {
    const ts = new Date(item.createdAt).getTime();
    if (!item.readAt || now - ts < twoHoursMs) {
      fresh.push(item);
    } else if (ts >= todayMs) {
      today.push(item);
    } else if (now - ts < sevenDaysMs) {
      thisWeek.push(item);
    } else {
      earlier.push(item);
    }
  }

  return { fresh, today, thisWeek, earlier };
}
