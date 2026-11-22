/**
 * Pure TypeScript Real-Time Event & Envelope Contracts for Future YAMNA Phases (P2/P3).
 * Transport-agnostic (zero Socket.IO, WebSocket, or Redis dependencies).
 */
export const REALTIME_PROTOCOL_VERSION = 1 as const;

export const REALTIME_EVENT_TYPES = {
  // Notifications
  NOTIFICATION_CREATED: 'notification.created',
  NOTIFICATION_READ: 'notification.read',
  NOTIFICATION_READ_ALL: 'notification.read_all',

  // Direct Messages
  DM_CREATED: 'dm.created',
  DM_READ: 'dm.read',
  DM_TYPING: 'dm.typing',

  // Friend Requests
  FRIEND_REQUEST_CREATED: 'friend_request.created',
  FRIEND_REQUEST_ACCEPTED: 'friend_request.accepted',
  FRIEND_REQUEST_REJECTED: 'friend_request.rejected',
  FRIEND_REQUEST_CANCELLED: 'friend_request.cancelled',

  // Posts, Comments, Reactions & Feeds
  POST_UPDATED: 'post.updated',
  POST_DELETED: 'post.deleted',
  POST_AUDIENCE_CHANGED: 'post.audience_changed',
  POST_REMOVED: 'post.removed',
  COMMENT_CREATED: 'comment.created',
  COMMENT_DELETED: 'comment.deleted',
  REACTION_UPDATED: 'reaction.updated',
  FEED_NEW_AVAILABLE: 'feed.new_available',

  // Groups
  GROUP_POST_CREATED: 'group.post.created',
  GROUP_POST_PENDING: 'group.post.pending',
  GROUP_POST_APPROVED: 'group.post.approved',
  GROUP_MEMBERSHIP_UPDATED: 'group.membership.updated',

  // Opt-in Presence & Security Lifecycle
  PRESENCE_CHANGED: 'presence.changed',
  SESSION_REVOKED: 'session.revoked',
  CACHE_PURGE: 'cache.purge',
} as const;

export type RealtimeEventType = (typeof REALTIME_EVENT_TYPES)[keyof typeof REALTIME_EVENT_TYPES];

export type RealtimeRoomScope =
  | `user:${string}`
  | `session:${string}`
  | `post:${string}`
  | `reel:${string}`
  | `group:${string}`
  | `group:${string}:mods`;

export type PresenceStatus = 'online' | 'offline';

export interface RealtimeEventEnvelope<
  TType extends RealtimeEventType = RealtimeEventType,
  TPayload = Record<string, unknown>,
> {
  eventId: string;
  type: TType;
  version: typeof REALTIME_PROTOCOL_VERSION;
  occurredAt: string;
  entityId: string;
  actorId?: string | null;
  payload: TPayload;
}

export interface RealtimeErrorPayload {
  code: string;
  message: string;
  messageAr: string;
  details?: unknown[];
  retryAfterSeconds?: number;
}

export type RealtimeAckResponse<T = Record<string, unknown>> =
  | { ok: true; data: T }
  | { ok: false; error: RealtimeErrorPayload };

export const REALTIME_NAMESPACE = '/realtime' as const;
export const REALTIME_ENVELOPE_EVENT = 'realtime:event' as const;

export interface RealtimeDirectMessagePayload {
  id: string;
  senderUserId: string;
  recipientUserId: string;
  bodyText: string;
  readAt: string | null;
  createdAt: string;
}

export interface RealtimeDmReadPayload {
  peerUserId: string;
  readerUserId: string;
  readAt: string;
  markedCount: number;
}

export interface RealtimeDmTypingPayload {
  senderUserId: string;
  recipientUserId: string;
  isTyping: boolean;
}

export interface RealtimeFriendRequestPayload {
  requestId: string;
  senderUserId: string;
  receiverUserId: string;
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled';
}

export interface RealtimeSessionRevokedPayload {
  reason: string;
  sessionId?: string;
}

// -----------------------------------------------------------------------------
// P3 Payload Types
// -----------------------------------------------------------------------------

export interface RealtimePostUpdatedPayload {
  postId: string;
  authorId: string;
  bodyText: string | null;
  audience: string;
  isEdited: boolean;
  updatedAt: string;
}

export interface RealtimePostDeletedPayload {
  postId: string;
  authorId: string;
  deletedAt: string;
}

export interface RealtimePostAudienceChangedPayload {
  postId: string;
  authorId: string;
  newAudience: string;
  previousAudience?: string;
}

export interface RealtimePostRemovedPayload {
  postId: string;
  reason: 'AUDIENCE_RESTRICTED' | 'BLOCKED' | 'DELETED' | 'MODERATED';
  targetType?: 'post' | 'reel';
}

export interface RealtimeCachePurgePayload {
  scope: 'post' | 'reel' | 'group' | 'user';
  postId?: string;
  reelId?: string;
  groupId?: string;
  userId?: string;
  reason: string;
}

export interface RealtimeCommentCreatedPayload {
  commentId: string;
  postId: string;
  parentCommentId: string | null;
  authorId: string;
  authorUsername: string;
  authorFullName: string;
  authorAvatarMediaId: string | null;
  commentText: string;
  createdAt: string;
  targetType?: 'post' | 'reel';
}

export interface RealtimeCommentDeletedPayload {
  commentId: string;
  postId: string;
  authorId: string;
  removedCount?: number;
  targetType?: 'post' | 'reel';
}

export interface RealtimeReactionUpdatedPayload {
  targetType: 'post' | 'reel' | 'comment';
  targetId: string;
  postId?: string;
  reactionsCount: number;
  reactionBreakdown?: Record<string, number>;
  action: 'added' | 'switched' | 'removed';
  actorId: string;
  reactionType?: string | null;
}

export interface RealtimeFeedNewAvailablePayload {
  postId: string;
  authorId: string;
  authorUsername: string;
  authorFullName: string;
  createdAt: string;
}

export interface RealtimeGroupPostCreatedPayload {
  groupId: string;
  postId: string;
  authorId: string;
  authorUsername: string;
  bodyText: string | null;
  status: 'published' | 'pending_group_approval';
  createdAt: string;
}

export interface RealtimeGroupPostPendingPayload {
  groupId: string;
  postId: string;
  authorId: string;
  authorUsername: string;
  bodyText: string | null;
  createdAt: string;
}

export interface RealtimeGroupPostApprovedPayload {
  groupId: string;
  postId: string;
  approverId: string;
  status: 'published';
}

export interface RealtimeGroupMembershipUpdatedPayload {
  groupId: string;
  userId: string;
  membershipStatus: string;
  memberRole?: string | null;
  action: 'joined' | 'left' | 'approved' | 'rejected' | 'role_changed' | 'banned';
}

export interface RealtimePresenceChangedPayload {
  userId: string;
  status: PresenceStatus;
  lastSeenAt?: string;
}

export interface RealtimeRoomJoinRequest {
  room: string;
}

export interface RealtimeRoomLeaveRequest {
  room: string;
}
