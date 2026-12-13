/**
 * Canonical YAMNA Notification Type Contracts (Single Source of Truth across Backend & Frontend).
 * Values match rows persisted in PostgreSQL `notifications.notification_type`.
 */
export const NOTIFICATION_TYPES = {
  FRIEND_REQUEST: 'friend_request',
  FRIEND_ACCEPTED: 'friend_accepted',
  COMMENT: 'comment',
  COMMENT_REPLY: 'comment_reply',
  POST_REACTION: 'post_reaction',
  DIRECT_MESSAGE_RECEIVED: 'direct_message_received',
  GROUP_JOIN_APPROVED: 'group_join_approved',
  REEL_LIKED: 'reel_liked',
  REEL_COMMENTED: 'reel_commented',
  REPORT_UPDATED: 'report_updated',
  SECURITY_LOGIN_ALERT: 'security_login_alert',
} as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[keyof typeof NOTIFICATION_TYPES];

export type NotificationCategory =
  | 'friend_requests'
  | 'messages'
  | 'comments'
  | 'reactions'
  | 'groups'
  | 'security'
  | 'moderation';

/**
 * Legacy notification type aliases preserved strictly for backward compatibility
 * with older clients or previously stored records.
 */
export const LEGACY_NOTIFICATION_TYPE_ALIASES: Record<string, NotificationType> = {
  friend_request_received: NOTIFICATION_TYPES.FRIEND_REQUEST,
  friend_request_accepted: NOTIFICATION_TYPES.FRIEND_ACCEPTED,
  post_commented: NOTIFICATION_TYPES.COMMENT,
  comment_replied: NOTIFICATION_TYPES.COMMENT_REPLY,
};

const CANONICAL_NOTIFICATION_SET = new Set<string>(Object.values(NOTIFICATION_TYPES));

export interface NotificationActorDTO {
  id: string;
  username: string;
  fullName: string;
  avatarMediaId?: string | null;
}

export interface NotificationItemDTO {
  id: string;
  notificationType: NotificationType | (string & {});
  isMandatory: boolean;
  actor: NotificationActorDTO | null;
  payload: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationPreferencesDTO {
  pushEnabled: boolean;
  emailEnabled: boolean;
  friendRequestsPush: boolean;
  messagesPush: boolean;
  commentsPush: boolean;
  reactionsPush: boolean;
  groupsPush: boolean;
}

export function normalizeNotificationType(raw: string): NotificationType | null {
  if (CANONICAL_NOTIFICATION_SET.has(raw)) {
    return raw as NotificationType;
  }
  return LEGACY_NOTIFICATION_TYPE_ALIASES[raw] ?? null;
}
