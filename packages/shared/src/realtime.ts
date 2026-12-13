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

  // Direct Messages & Message Requests (Phase 2C + 2E Canonical Messaging Events)
  DM_CREATED: 'dm.created',
  DM_READ: 'dm.read',
  DM_DELIVERED: 'dm.delivered',
  DM_TYPING: 'dm.typing',
  DM_UPDATED: 'dm.updated',
  DM_DELETED: 'dm.deleted',
  DM_REACTION_UPDATED: 'dm.reaction_updated',
  DM_PINNED: 'dm.pinned',
  CONVERSATION_UPDATED: 'conversation.updated',
  MESSAGE_REQUEST_CREATED: 'message_request.created',
  MESSAGE_REQUEST_UPDATED: 'message_request.updated',
  MESSAGE_REQUEST_ACCEPTED: 'message_request.accepted',
  MESSAGE_REQUEST_REJECTED: 'message_request.rejected',
  MESSAGING_CACHE_PURGE: 'messaging.cache_purge',

  // Media Scanning (Phase 2F)
  MEDIA_SCAN_COMPLETED: 'media.scan_completed',

  // Interactive Messaging (Phase 2G)
  POLL_UPDATED: 'poll.updated',
  CHAT_EVENT_UPDATED: 'chat_event.updated',

  // Individual 1:1 Calling (Phase 2H — CONF-04 Canonical Event Names ONLY)
  CALL_INVITED: 'call.invited',
  CALL_RINGING: 'call.ringing',
  CALL_ACCEPTED: 'call.accepted',
  CALL_ANSWERED_ELSEWHERE: 'call.answered_elsewhere',
  CALL_SIGNAL: 'call.signal',
  CALL_ENDED: 'call.ended',

  // Friend Requests
  FRIEND_REQUEST_CREATED: 'friend_request.created',
  FRIEND_REQUEST_ACCEPTED: 'friend_request.accepted',
  FRIEND_REQUEST_REJECTED: 'friend_request.rejected',
  FRIEND_REQUEST_CANCELLED: 'friend_request.cancelled',

  // Posts, Comments, Reactions & Feeds
  POST_UPDATED: 'post.updated',
  POST_DELETED: 'post.deleted',
  POST_SHARED: 'post.shared',
  POST_AUDIENCE_CHANGED: 'post.audience_changed',
  POST_REMOVED: 'post.removed',
  COMMENT_CREATED: 'comment.created',
  COMMENT_UPDATED: 'comment.updated',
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
  conversationId?: string;
  senderUserId: string;
  recipientUserId: string;
  bodyText: string;
  clientMessageId?: string | null;
  deliveryStatus?: 'sent' | 'delivered' | 'read';
  deliveredAt?: string | null;
  readAt: string | null;
  createdAt: string;
  viewerRequestStatus?: 'accepted' | 'pending_request' | 'declined';
  peerRequestState?: 'accepted' | 'pending';
  pendingMessagesCount?: number;
  pendingMessagesLimit?: number;
}

export interface RealtimeDmReadPayload {
  conversationId?: string;
  peerUserId: string;
  readerUserId: string;
  lastReadMessageId?: string;
  readAt: string;
  markedCount: number;
}

export interface RealtimeDmDeliveredPayload {
  conversationId: string;
  messageId: string;
  recipientUserId: string;
  deliveredAt: string;
}

export interface RealtimeDmDeliveredCommand {
  conversationId: string;
  messageId: string;
}

export interface RealtimeDmTypingPayload {
  conversationId?: string;
  senderUserId: string;
  recipientUserId: string;
  isTyping: boolean;
}

export interface RealtimeMessageRequestPeerMini {
  id: string;
  username: string;
  fullName: string;
  avatarMediaId: string | null;
}

export interface RealtimeMessageRequestCreatedPayload {
  conversationId: string;
  sender: RealtimeMessageRequestPeerMini;
  messageId: string;
  createdAt: string;
  pendingMessagesCount: number;
  pendingRequestsCount?: number;
}

export interface RealtimeMessageRequestUpdatedPayload {
  conversationId: string;
  senderUserId: string;
  messageId: string;
  createdAt: string;
  pendingMessagesCount: number;
  pendingRequestsCount?: number;
}

export interface RealtimeMessageRequestAcceptedPayload {
  conversationId: string;
  acceptedByUserId: string;
  peerUserId: string;
  acceptedAt: string;
}

export interface RealtimeMessageRequestRejectedPayload {
  conversationId: string;
  rejectedByUserId: string;
  peerUserId: string;
  rejectedAt: string;
}

export interface RealtimeMessagingCachePurgePayload {
  scope: 'messaging';
  peerUserId: string;
  conversationId?: string;
  reason: 'BLOCKED' | 'BILATERAL_BLOCK' | 'ACCOUNT_HIDDEN';
}

// Phase 2E Rich Messaging Event Payloads
export interface RealtimeMessageReactionSummaryItem {
  emoji: string;
  count: number;
  reactedBySelf?: boolean;
}

export interface RealtimeDmUpdatedPayload {
  conversationId: string;
  messageId: string;
  bodyText: string;
  editedAt: string;
  editVersion: number;
}

export interface RealtimeDmDeletedPayload {
  conversationId: string;
  messageId: string;
  scope: 'self' | 'everyone';
  deletedAt: string;
}

export interface RealtimeDmReactionUpdatedPayload {
  conversationId: string;
  messageId: string;
  actorId: string;
  emoji: string | null;
  reactionsSummary: RealtimeMessageReactionSummaryItem[];
}

export interface RealtimeDmPinnedPayload {
  conversationId: string;
  pinnedMessages: {
    messageId: string;
    pinnedByUserId: string | null;
    pinnedAt: string;
  }[];
}

export interface RealtimeConversationUpdatedPayload {
  conversationId: string;
  archivedAt: string | null;
  mutedUntil: string | null;
  pinnedAt: string | null;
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
  scope: 'post' | 'reel' | 'group' | 'user' | 'messaging';
  postId?: string;
  reelId?: string;
  groupId?: string;
  userId?: string;
  peerUserId?: string;
  conversationId?: string;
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

export interface RealtimeCommentUpdatedPayload {
  commentId: string;
  postId: string;
  authorId: string;
  commentText: string;
  isEdited: boolean;
  updatedAt: string;
  targetType?: 'post' | 'reel';
}

export interface RealtimePostSharedPayload {
  postId: string;
  sharesCount: number;
  actorId: string;
}

export interface RealtimeReactionUpdatedPayload {
  targetType: 'post' | 'reel' | 'comment';
  parentType?: 'post' | 'reel';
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

export interface RealtimeMediaScanCompletedPayload {
  mediaId: string;
  scanStatus: 'clean' | 'quarantined' | 'scan_failed';
  mimeType: string;
  fileSizeBytes: number;
  thumbnailUrl?: string | null;
}

export interface RealtimePollUpdatedPayload {
  conversationId: string;
  pollId: string;
  messageId: string;
  totalVotes: number;
  isClosed: boolean;
  closedAt: string | null;
  options: Array<{ id: string; position: number; optionText: string; voteCount: number }>;
}

export interface RealtimeChatEventUpdatedPayload {
  conversationId: string;
  eventId: string;
  messageId: string;
  title: string;
  status: 'scheduled' | 'cancelled';
  startsAt: string;
  endsAt: string | null;
  timezone: string;
  counts: { going: number; maybe: number; declined: number };
}

export interface RealtimeCallInvitedPayload {
  callId: string;
  conversationId: string;
  callType: 'voice' | 'video';
  callerUserId: string;
  calleeUserId: string;
  ringExpiresAt: string;
  createdAt: string;
}

export interface RealtimeCallStatePayload {
  callId: string;
  conversationId: string;
  state: 'ringing' | 'active' | 'ended' | 'rejected' | 'missed' | 'cancelled' | 'failed';
  actorUserId?: string;
  acceptedBySessionId?: string | null;
  endReason?: string | null;
  durationSeconds?: number | null;
  occurredAt: string;
}

export interface RealtimeCallSignalPayload {
  callId: string;
  conversationId: string;
  fromUserId: string;
  fromSessionId: string;
  kind: 'sdp_offer' | 'sdp_answer' | 'ice_candidate' | 'ice_restart';
  payload?: unknown;
  signalId?: string;
  oversized?: boolean;
}
