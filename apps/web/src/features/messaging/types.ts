export type ParticipantRequestStatus = 'accepted' | 'pending_request' | 'declined';
export type PeerRequestState = 'accepted' | 'pending';
export type MessagingFolder = 'inbox' | 'requests';
export type MessageDeliveryStatus = 'sent' | 'delivered' | 'read';
export type LocalMessageStatus = 'sending' | 'failed';

export type SendBlockedReason =
  | 'MESSAGING_FRIENDS_ONLY'
  | 'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED'
  | 'MESSAGE_REQUEST_PENDING_LIMIT'
  | 'ACCOUNT_RESTRICTED'
  | 'CONVERSATION_READ_ONLY'
  | null;

export interface PeerMini {
  id: string;
  username: string;
  fullName: string;
  avatarMediaId?: string | null;
  mutualFriendsCount?: number;
}

export interface ConversationItem {
  conversationId?: string;
  conversationType?: 'direct' | 'group';
  peer: PeerMini;
  viewerRequestStatus?: ParticipantRequestStatus;
  peerRequestState?: PeerRequestState;
  canSend?: boolean;
  sendBlockedReason?: SendBlockedReason;
  pendingMessagesCount?: number;
  pendingMessagesLimit?: number;
  lastMessage: string | null;
  lastMessageId?: string | null;
  lastMessageAt: string;
  lastMessageBySelf: boolean;
  unreadCount: number;
  lastReadMessageIdByPeer?: string | null;
}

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

export interface MessageAttachmentItem {
  id: string;
  mediaAssetId: string;
  attachmentKind: 'image' | 'video' | 'voice' | 'document';
  mimeType: string;
  originalFilename: string | null;
  fileSizeBytes: number;
  width?: number | null;
  height?: number | null;
  durationSeconds?: number | null;
  waveformPeaks?: number[] | null;
  url: string;
  thumbnailUrl?: string | null;
}

export interface PollOptionItem {
  id: string;
  optionText: string;
  voteCount: number;
  isVotedByMe?: boolean;
}

export interface PollItem {
  id: string;
  question: string;
  allowsMultiple: boolean;
  isAnonymous: boolean;
  isClosed: boolean;
  totalVotes: number;
  options: PollOptionItem[];
}

export interface ChatEventItem {
  id: string;
  title: string;
  description?: string | null;
  startsAt: string;
  endsAt?: string | null;
  timezone: string;
  locationLabel?: string | null;
  status: 'scheduled' | 'cancelled';
  myRsvp?: 'going' | 'maybe' | 'declined' | null;
}

export interface DirectMessageItem {
  id: string;
  conversationId?: string;
  senderUserId: string;
  recipientUserId: string;
  messageType?: MessageKind;
  bodyText: string | null;
  clientMessageId?: string | null;
  deliveryStatus?: MessageDeliveryStatus;
  deliveredAt?: string | null;
  readAt: string | null;
  createdAt: string;
  attachments?: MessageAttachmentItem[];
  structuredPayload?: Record<string, unknown> | null;
  poll?: PollItem | null;
  chatEvent?: ChatEventItem | null;
  /** Purely local UI optimistic status — never sent to backend */
  localStatus?: LocalMessageStatus;
  localError?: string | null;
}

export interface ThreadMeta {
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

export interface TimelineDateSeparator {
  kind: 'date';
  key: string;
  label: string;
}

export interface TimelineMessageEntry {
  kind: 'message';
  key: string;
  message: DirectMessageItem;
  mine: boolean;
  isFirstInGroup: boolean;
  isLastInGroup: boolean;
  showTime: boolean;
}

export type TimelineEntry = TimelineDateSeparator | TimelineMessageEntry;
