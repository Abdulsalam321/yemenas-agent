import {
  LEGACY_NOTIFICATION_TYPE_ALIASES,
  NOTIFICATION_TYPES,
  type NotificationCategory,
  type NotificationItemDTO,
  type NotificationPreferencesDTO,
  type NotificationType,
  normalizeNotificationType,
} from '@yamna/shared';

export {
  LEGACY_NOTIFICATION_TYPE_ALIASES,
  NOTIFICATION_TYPES,
  normalizeNotificationType,
  type NotificationCategory,
  type NotificationType,
};

export type NotificationItem = NotificationItemDTO;
export type NotificationPreferences = NotificationPreferencesDTO;

const REACTION_LABELS_AR: Record<string, string> = {
  like: 'إعجاب 👍',
  love: 'حب ❤️',
  haha: 'ضحك 😂',
  wow: 'دهشة 😮',
  sad: 'حزن 😢',
  angry: 'غضب 😡',
};

const REACTION_LABELS_EN: Record<string, string> = {
  like: 'Like 👍',
  love: 'Love ❤️',
  haha: 'Haha 😂',
  wow: 'Wow 😮',
  sad: 'Sad 😢',
  angry: 'Angry 😡',
};

function assertNever(value: never): never {
  throw new Error(`Unhandled notification type: ${String(value)}`);
}

export function formatNotificationText(item: NotificationItem, ar: boolean): string {
  const actorName = item.actor?.fullName ?? (ar ? 'إدارة يمنا' : 'YAMNA System');
  const canonical = normalizeNotificationType(item.notificationType);

  if (!canonical) {
    return ar
      ? `إشعار (${item.notificationType}) من ${actorName}`
      : `Notification (${item.notificationType}) from ${actorName}`;
  }

  switch (canonical) {
    case NOTIFICATION_TYPES.FRIEND_REQUEST:
      return ar ? `أرسل لك ${actorName} طلب صداقة جديدًا.` : `${actorName} sent you a friend request.`;
    case NOTIFICATION_TYPES.FRIEND_ACCEPTED:
      return ar ? `وافق ${actorName} على طلب الصداقة.` : `${actorName} accepted your friend request.`;
    case NOTIFICATION_TYPES.COMMENT:
      return ar ? `علّق ${actorName} على منشورك.` : `${actorName} commented on your post.`;
    case NOTIFICATION_TYPES.COMMENT_REPLY:
      return ar ? `ردّ ${actorName} على تعليقك.` : `${actorName} replied to your comment.`;
    case NOTIFICATION_TYPES.POST_REACTION: {
      const rType = typeof item.payload.reactionType === 'string' ? item.payload.reactionType : '';
      const label = ar ? REACTION_LABELS_AR[rType] : REACTION_LABELS_EN[rType];
      if (label) {
        return ar
          ? `تفاعل ${actorName} بـ (${label}) على منشورك.`
          : `${actorName} reacted (${label}) to your post.`;
      }
      return ar ? `تفاعل ${actorName} على منشورك.` : `${actorName} reacted to your post.`;
    }
    case NOTIFICATION_TYPES.DIRECT_MESSAGE_RECEIVED:
      return ar ? `أرسل لك ${actorName} رسالة جديدة.` : `${actorName} sent you a message.`;
    case NOTIFICATION_TYPES.GROUP_JOIN_APPROVED: {
      const gName = typeof item.payload.groupName === 'string' ? item.payload.groupName : '';
      return ar
        ? `تمت الموافقة على انضمامك لمجموعة ${gName || 'جديدة'}.`
        : `Your request to join ${gName || 'the group'} was approved.`;
    }
    case NOTIFICATION_TYPES.REEL_LIKED:
      return ar ? `أُعجب ${actorName} بفيديو الريلز الخاص بك.` : `${actorName} liked your Reel.`;
    case NOTIFICATION_TYPES.REEL_COMMENTED:
      return ar ? `علّق ${actorName} على فيديو الريلز الخاص بك.` : `${actorName} commented on your Reel.`;
    case NOTIFICATION_TYPES.REPORT_UPDATED: {
      const decision = typeof item.payload.decision === 'string' ? item.payload.decision : '';
      if (decision === 'resolved_removed') {
        return ar
          ? 'تحديث بلاغك: تمت مراجعة بلاغك وإزالة المحتوى المخالف.'
          : 'Report update: we reviewed your report and removed the violating content.';
      }
      if (decision === 'resolved_warned') {
        return ar
          ? 'تحديث بلاغك: تمت مراجعة بلاغك وتوجيه تحذير إشرافي.'
          : 'Report update: we reviewed your report and issued a warning.';
      }
      return ar
        ? 'تحديث بلاغك: تمت مراجعة بلاغك وإغلاقه من قِبل فريق السلامة.'
        : 'Report update: your report has been reviewed by YAMNA Safety.';
    }
    case NOTIFICATION_TYPES.SECURITY_LOGIN_ALERT:
      return ar
        ? 'تنبيه أمني إلزامي: تم رصد نشاط تسجيل دخول على حسابك.'
        : 'Mandatory security alert: login activity detected on your account.';
    default:
      return assertNever(canonical);
  }
}
