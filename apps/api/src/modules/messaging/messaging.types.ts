import { Errors } from '../../kernel/errors';
import { MessagePolicy } from '../authorization/rebac.service';

export type ConversationType = 'direct' | 'group';
export type ParticipantRole = 'owner' | 'member';
export type ParticipantRequestStatus = 'accepted' | 'pending_request' | 'declined';
export type PeerRequestState = 'accepted' | 'pending';
export type MessagingFolder = 'inbox' | 'requests';
export type MessageDeliveryStatus = 'sent' | 'delivered' | 'read';
export type MessageKind =
  | 'text'
  | 'media'
  | 'voice'
  | 'document'
  | 'contact'
  | 'location'
  | 'poll'
  | 'event'
  | 'call_summary'
  | 'system';

export interface MessageReplyPreviewDto {
  id: string;
  senderUserId: string;
  messageType: MessageKind;
  snippet: string | null;
  deletedForEveryone: boolean;
}

export interface MessageReactionSummaryDto {
  emoji: string;
  count: number;
  reactedBySelf: boolean;
}

export interface PinnedMessageItemDto {
  messageId: string;
  pinnedByUserId: string | null;
  pinnedAt: string;
  snippet?: string | null;
}

export const MESSAGE_EDIT_WINDOW_MS = 15 * 60 * 1000; // Approved CHAT-DEC-03 Option A (15 minutes)
export const MESSAGE_DELETE_WINDOW_MS = 15 * 60 * 1000; // Approved BR-MSG-03 (15 minutes)
export const MAX_PINNED_MESSAGES_PER_CONVERSATION = 5;
export const MAX_FORWARD_TARGETS_PER_CALL = 5;

export type SendBlockedReason =
  | 'MESSAGING_FRIENDS_ONLY'
  | 'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED'
  | 'MESSAGE_REQUEST_PENDING_LIMIT'
  | 'ACCOUNT_RESTRICTED'
  | 'CONVERSATION_READ_ONLY'
  | null;

export const ANONYMIZED_USER_DISPLAY_NAME = 'مستخدم محذوف'; // Approved PD-01 Option A
export const MESSAGE_REQUEST_PENDING_LIMIT = 3; // Approved PD-02
export const MESSAGING_BURST_LIMIT = 20; // Approved CHAT-DEC-08 Option A default (env-configurable via AppConfig)
export const MESSAGING_BURST_WINDOW_SECONDS = 60;
export const MESSAGING_HOURLY_LIMIT = 300; // Approved CHAT-DEC-08 Option A default (env-configurable via AppConfig)
export const MESSAGING_HOURLY_WINDOW_SECONDS = 3600;
export const MESSAGE_REQUEST_DAILY_LIMIT = 10; // Approved PD-02 & CHAT-DEC-08 Option A
export const MESSAGE_REQUEST_DAILY_WINDOW_SECONDS = 86400;

export interface PeerMiniDto {
  id: string;
  username: string;
  fullName: string;
  avatarMediaId: string | null;
}

export interface ConversationSummaryDto {
  conversationId: string;
  conversationType: ConversationType;
  peer: PeerMiniDto;
  viewerRequestStatus: ParticipantRequestStatus;
  peerRequestState: PeerRequestState;
  canSend: boolean;
  sendBlockedReason: SendBlockedReason;
  pendingMessagesCount: number;
  pendingMessagesLimit: number;
  lastMessage: string | null;
  lastMessageId: string | null;
  lastMessageAt: string;
  lastMessageBySelf: boolean;
  unreadCount: number;
  lastReadMessageIdByPeer: string | null;
}

export interface MessageAttachmentDto {
  id: string;
  mediaAssetId: string;
  attachmentKind: 'image' | 'video' | 'voice' | 'document';
  mimeType: string;
  originalFilename: string | null;
  fileSizeBytes: number;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  waveformPeaks: number[] | null;
  url: string;
  thumbnailUrl: string | null;
}

export interface PollOptionDto {
  id: string;
  position: number;
  optionText: string;
  voteCount: number;
  isVotedByMe?: boolean;
}

export interface PollDto {
  id: string;
  messageId: string;
  conversationId: string;
  creatorUserId?: string;
  question: string;
  allowsMultiple: boolean;
  isAnonymous: boolean;
  closesAt: string | null;
  closedAt: string | null;
  isClosed: boolean;
  totalVotes: number;
  options: PollOptionDto[];
  mySelectedOptionIds?: string[];
  createdAt?: string;
}

export interface ChatEventDto {
  id: string;
  messageId: string;
  conversationId: string;
  creatorUserId?: string;
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string | null;
  timezone: string;
  locationLabel: string | null;
  locationLat?: number | null;
  locationLng?: number | null;
  status: 'scheduled' | 'cancelled';
  cancelledAt?: string | null;
  counts: { going: number; maybe: number; declined: number };
  myRsvp: 'going' | 'maybe' | 'declined' | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface DirectMessageDto {
  id: string;
  conversationId: string;
  senderUserId: string;
  recipientUserId: string;
  messageType?: MessageKind;
  bodyText: string | null;
  structuredPayload?: Record<string, unknown> | null;
  attachments?: MessageAttachmentDto[];
  poll?: PollDto | null;
  chatEvent?: ChatEventDto | null;
  clientMessageId: string | null;
  replyToMessageId?: string | null;
  replyPreview?: MessageReplyPreviewDto | null;
  reactionsSummary?: MessageReactionSummaryDto[];
  isForwarded?: boolean;
  forwardDepth?: number;
  editedAt?: string | null;
  editVersion?: number;
  deletedForEveryone?: boolean;
  deliveryStatus: MessageDeliveryStatus;
  readAt: string | null;
  createdAt: string;
}

export interface ThreadMetaDto {
  conversationId: string | null;
  viewerRequestStatus: ParticipantRequestStatus;
  peerRequestState: PeerRequestState;
  canSend: boolean;
  sendBlockedReason: SendBlockedReason;
  peerCanReceiveTyping: boolean;
  pendingMessagesCount: number;
  pendingMessagesLimit: number;
  hasMoreOlder: boolean;
  beforeCursor: string | null;
  hasMoreNewer: boolean;
  lastReadMessageIdByPeer: string | null;
}

export interface SendMessageMetaDto {
  conversationId: string;
  viewerRequestStatus: ParticipantRequestStatus;
  peerRequestState: PeerRequestState;
  canSend: boolean;
  sendBlockedReason: SendBlockedReason;
  pendingMessagesCount: number;
  pendingMessagesLimit: number;
}

export interface SendMessageResult {
  message: DirectMessageDto;
  meta: SendMessageMetaDto;
  isIdempotentReplay: boolean;
}

export interface MarkReadResultDto {
  conversationId: string | null;
  peerUserId: string;
  lastReadMessageId: string;
  readAt: string | null;
  markedCount: number;
  unreadCount: number;
}

export interface AcceptRequestResultDto {
  conversationId: string;
  peerUserId: string;
  viewerRequestStatus: 'accepted';
  acceptedAt: string;
  markedCount: number;
  unreadCount: number;
}

export interface RejectRequestResultDto {
  conversationId: string;
  peerUserId: string;
  viewerRequestStatus: 'declined';
  rejectedAt: string;
}

export interface ConversationRow {
  id: string | number;
  conversation_type: ConversationType;
  direct_pair_key: string | null;
  title: string | null;
  created_by: string | number | null;
  last_message_id: string | number | null;
  last_message_at: string | Date;
  created_at: string | Date;
  updated_at: string | Date;
}

export interface ParticipantRow {
  conversation_id: string | number;
  user_id: string | number;
  peer_user_id: string | number | null;
  role: ParticipantRole;
  request_status: ParticipantRequestStatus;
  request_responded_at: string | Date | null;
  last_read_message_id: string | number;
  last_read_at: string | Date | null;
  unread_count: number;
  last_activity_msg_id: string | number;
  last_activity_at: string | Date;
  joined_at: string | Date;
}

export interface MessageRow {
  id: string | number;
  conversation_id: string | number;
  sender_user_id: string | number;
  message_type?: MessageKind;
  body_text: string | null;
  structured_payload_json?: Record<string, unknown> | null;
  client_message_id: string | null;
  reply_to_message_id?: string | number | null;
  legacy_read_at: string | Date | null;
  edited_at?: string | Date | null;
  edit_version?: number;
  deleted_for_everyone_at?: string | Date | null;
  deleted_for_everyone_by?: string | number | null;
  has_legal_hold?: boolean;
  created_at: string | Date;
}

export interface ConversationCursor {
  lastActivityAt: string;
  conversationId: string;
}

/** Canonical pair key matching Migration 008: LEAST(u1, u2) || ':' || GREATEST(u1, u2) */
export function buildDirectPairKey(userAId: string, userBId: string): string {
  const a = BigInt(userAId);
  const b = BigInt(userBId);
  return a < b ? `${a.toString()}:${b.toString()}` : `${b.toString()}:${a.toString()}`;
}

/** Sanitizes peer participant request_status for privacy: hides 'declined' as 'pending' in GET/WS. */
export function sanitizePeerRequestState(peerStatus: ParticipantRequestStatus): PeerRequestState {
  return peerStatus === 'accepted' ? 'accepted' : 'pending';
}

/**
 * Pure read-receipt derivation rule (03 §3.3 & 04 §2.2):
 *  1. If recipient participant is NOT 'accepted' (pending_request or declined), readAt is ALWAYS hidden (null / 'sent').
 *  2. If migrated message has legacy_read_at IS NOT NULL, preserve that exact historical timestamp.
 *  3. Otherwise, if message.id <= recipient.last_read_message_id and recipient.last_read_at is set, return last_read_at.
 */
export function deriveMessageReadState(params: {
  messageId: string;
  legacyReadAt: string | Date | null;
  recipientRequestStatus: ParticipantRequestStatus;
  recipientLastReadMessageId: string;
  recipientLastReadAt: string | Date | null;
}): { readAt: string | null; deliveryStatus: MessageDeliveryStatus } {
  if (params.recipientRequestStatus !== 'accepted') {
    return { readAt: null, deliveryStatus: 'sent' };
  }
  if (params.legacyReadAt !== null && params.legacyReadAt !== undefined) {
    return { readAt: new Date(params.legacyReadAt).toISOString(), deliveryStatus: 'read' };
  }
  if (
    params.recipientLastReadAt !== null &&
    params.recipientLastReadAt !== undefined &&
    BigInt(params.messageId) <= BigInt(params.recipientLastReadMessageId || '0')
  ) {
    return { readAt: new Date(params.recipientLastReadAt).toISOString(), deliveryStatus: 'read' };
  }
  return { readAt: null, deliveryStatus: 'sent' };
}

/**
 * Pure send-capability evaluation (PD-04 Option A + R-12 Explicit Acceptance + Passive Declined Hiding).
 * NEVER discloses peer 'declined' passively on GET (returns canSend=true with peerRequestState='pending';
 * actual POST rejects with 403 MESSAGE_REQUEST_DECLINED).
 */
export function evaluateConversationCapabilities(params: {
  viewerAccountStatus: string;
  peerAccountStatus?: string;
  viewerRequestStatus: ParticipantRequestStatus;
  peerRequestStatus: ParticipantRequestStatus;
  isFriend: boolean;
  peerWhoCanMessage: MessagePolicy;
  pendingMessagesCount: number;
  pendingMessagesLimit?: number;
}): {
  canSend: boolean;
  sendBlockedReason: SendBlockedReason;
  peerCanReceiveTyping: boolean;
} {
  const limit = params.pendingMessagesLimit ?? MESSAGE_REQUEST_PENDING_LIMIT;

  if (params.viewerAccountStatus !== 'active') {
    return {
      canSend: false,
      sendBlockedReason: 'ACCOUNT_RESTRICTED',
      peerCanReceiveTyping: false,
    };
  }

  // Approved PD-01 Option A (REV-02): Historical accepted conversations with anonymized accounts are read-only
  if (params.peerAccountStatus === 'deleted_anonymized') {
    return {
      canSend: false,
      sendBlockedReason: 'CONVERSATION_READ_ONLY',
      peerCanReceiveTyping: false,
    };
  }

  // R-12: Recipient of an unaccepted request MUST explicitly accept first (no auto-accept by reply)
  if (params.viewerRequestStatus === 'pending_request') {
    return {
      canSend: false,
      sendBlockedReason: 'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED',
      peerCanReceiveTyping: false,
    };
  }

  if (params.viewerRequestStatus === 'declined' && !params.isFriend) {
    return {
      canSend: false,
      sendBlockedReason: 'CONVERSATION_READ_ONLY',
      peerCanReceiveTyping: false,
    };
  }

  // Approved PD-04 Option A: Asymmetric friends_only applies to both new & historical conversations
  if (params.peerWhoCanMessage === 'friends_only' && !params.isFriend) {
    return {
      canSend: false,
      sendBlockedReason: 'MESSAGING_FRIENDS_ONLY',
      peerCanReceiveTyping: false,
    };
  }

  // Pending request cap (note: if peerRequestStatus === 'declined', passively mask as 'pending' on GET)
  if (params.peerRequestStatus !== 'accepted' && !params.isFriend) {
    if (params.pendingMessagesCount >= limit) {
      return {
        canSend: false,
        sendBlockedReason: 'MESSAGE_REQUEST_PENDING_LIMIT',
        peerCanReceiveTyping: false,
      };
    }
    return {
      canSend: true,
      sendBlockedReason: null,
      peerCanReceiveTyping: false, // Never allow typing indicators in unaccepted requests
    };
  }

  return {
    canSend: true,
    sendBlockedReason: null,
    peerCanReceiveTyping: true,
  };
}

export function encodeConversationCursor(cursor: ConversationCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeConversationCursor(raw: string): ConversationCursor {
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as Partial<ConversationCursor>;
    if (
      !parsed ||
      typeof parsed.lastActivityAt !== 'string' ||
      typeof parsed.conversationId !== 'string' ||
      !/^\d{1,19}$/.test(parsed.conversationId) ||
      Number.isNaN(new Date(parsed.lastActivityAt).getTime())
    ) {
      throw new Error('Invalid cursor structure');
    }
    return {
      lastActivityAt: new Date(parsed.lastActivityAt).toISOString(),
      conversationId: parsed.conversationId,
    };
  } catch {
    throw Errors.validation([{ path: 'cursor', message: 'Invalid conversation cursor.' }]);
  }
}
