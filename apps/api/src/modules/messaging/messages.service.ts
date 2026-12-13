import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { AuthContext } from '../../kernel/request-context';
import { NOTIFICATION_TYPES } from '../notifications/notification-types';
import { NotificationsService } from '../notifications/notifications.service';
import { MessagingEventsService } from './messaging-events.service';
import { MessagingPolicyService, ResolvedDirectPeerPolicy } from './messaging-policy.service';
import { MessagingRepository } from './messaging.repository';
import { ParsedListMessagesQuery } from './messaging.schemas';
import {
  buildDirectPairKey,
  deriveMessageReadState,
  ChatEventDto,
  DirectMessageDto,
  evaluateConversationCapabilities,
  MESSAGE_REQUEST_PENDING_LIMIT,
  MessageAttachmentDto,
  MessageKind,
  MessageReactionSummaryDto,
  MessageReplyPreviewDto,
  MessageRow,
  ParticipantRequestStatus,
  ParticipantRow,
  PollDto,
  sanitizePeerRequestState,
  SendMessageMetaDto,
  SendMessageResult,
  ThreadMetaDto,
} from './messaging.types';

export interface SendMessageOptions {
  replyToMessageId?: string | null;
  messageType?: MessageKind;
  structuredPayload?: Record<string, unknown> | null;
  mediaAssetId?: string | null;
  attachmentIds?: string[];
  waveformPeaks?: number[];
}

export interface ListMessagesResult {
  messages: DirectMessageDto[];
  meta: ThreadMetaDto;
}

@Injectable()
export class MessagesService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(MessagingRepository) private readonly repo: MessagingRepository,
    @Inject(MessagingPolicyService) private readonly policy: MessagingPolicyService,
    @Inject(MessagingEventsService) private readonly events: MessagingEventsService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
  ) {}

  /**
   * Pure 100% read-only message retrieval via `/conversations/:conversationId/messages`.
   * NEVER modifies `last_read_message_id`, `last_read_at`, `unread_count`, or emits `dm.read`.
   */
  async getMessagesByConversation(
    auth: AuthContext,
    conversationId: string,
    query: ParsedListMessagesQuery,
  ): Promise<ListMessagesResult> {
    this.policy.assertAccountCanRead(auth);
    const access = await this.policy.resolveDirectConversationAccess(
      auth.userId,
      conversationId,
      undefined,
      { allowAnonymizedPeer: true },
    );
    return this.fetchThreadReadOnly({
      auth,
      conversationId: String(access.conversation.id),
      peerUserId: access.peer.id,
      peerAccountStatus: access.peer.accountStatus,
      viewerRow: access.viewerRow,
      peerRow: access.peerRow,
      isFriend: access.relationship.isFriend,
      peerWhoCanMessage: access.peerPrivacy.whoCanMessage,
      query,
    });
  }

  /**
   * Pure 100% read-only message retrieval via `/messages/:peerUserId`.
   * Returns `[]` with live policy metadata when no conversation exists yet with a visible peer.
   */
  async getMessagesByPeer(
    auth: AuthContext,
    peerUserId: string,
    query: ParsedListMessagesQuery,
  ): Promise<ListMessagesResult> {
    this.policy.assertAccountCanRead(auth);
    const resolved = await this.policy.resolveDirectPeerForHistoricalAccess(auth.userId, peerUserId);
    const pairKey = buildDirectPairKey(auth.userId, resolved.target.id);
    const conv = await this.repo.findDirectConversationByPairKey(pairKey);

    if (!conv) {
      const initialPeerStatus = this.policy.determineInitialRecipientStatus(resolved);
      const { canSend, sendBlockedReason, peerCanReceiveTyping } = evaluateConversationCapabilities({
        viewerAccountStatus: auth.accountStatus,
        peerAccountStatus: resolved.target.accountStatus,
        viewerRequestStatus: 'accepted',
        peerRequestStatus: initialPeerStatus,
        isFriend: resolved.relationship.isFriend,
        peerWhoCanMessage: resolved.targetPrivacy.whoCanMessage,
        pendingMessagesCount: 0,
      });

      return {
        messages: [],
        meta: {
          conversationId: null,
          viewerRequestStatus: 'accepted',
          peerRequestState: sanitizePeerRequestState(initialPeerStatus),
          canSend,
          sendBlockedReason,
          peerCanReceiveTyping,
          pendingMessagesCount: 0,
          pendingMessagesLimit: MESSAGE_REQUEST_PENDING_LIMIT,
          hasMoreOlder: false,
          beforeCursor: null,
          hasMoreNewer: false,
          lastReadMessageIdByPeer: null,
        },
      };
    }

    const participants = await this.repo.findConversationParticipants(String(conv.id));
    const viewerRow = participants.find((p) => String(p.user_id) === auth.userId) ?? null;
    const peerRow = participants.find((p) => String(p.user_id) === resolved.target.id) ?? null;

    return this.fetchThreadReadOnly({
      auth,
      conversationId: String(conv.id),
      peerUserId: resolved.target.id,
      peerAccountStatus: resolved.target.accountStatus,
      viewerRow,
      peerRow,
      isFriend: resolved.relationship.isFriend,
      peerWhoCanMessage: resolved.targetPrivacy.whoCanMessage,
      query,
    });
  }

  private async fetchThreadReadOnly(params: {
    auth: AuthContext;
    conversationId: string;
    peerUserId: string;
    peerAccountStatus?: string;
    viewerRow: ParticipantRow | null;
    peerRow: ParticipantRow | null;
    isFriend: boolean;
    peerWhoCanMessage: 'everyone' | 'friends_only' | 'message_requests';
    query: ParsedListMessagesQuery;
  }): Promise<ListMessagesResult> {
    const effectiveViewerStatus: ParticipantRequestStatus = params.isFriend
      ? 'accepted'
      : (params.viewerRow?.request_status ?? 'accepted');
    const effectivePeerStatus: ParticipantRequestStatus = params.isFriend
      ? 'accepted'
      : (params.peerRow?.request_status ?? 'accepted');

    const [rows, pendingMessagesCount, viewerPrivacy, peerPrivacy] = await Promise.all([
      this.repo.listMessages({
        conversationId: params.conversationId,
        viewerUserId: params.auth.userId,
        limit: params.query.limit,
        beforeId: params.query.beforeId,
        sinceId: params.query.sinceId,
      }),
      effectivePeerStatus !== 'accepted' && !params.isFriend
        ? this.repo.countSenderMessagesInConversation(params.conversationId, params.auth.userId)
        : Promise.resolve(0),
      this.policy.getUserPrivacySettings(params.auth.userId),
      this.policy.getUserPrivacySettings(params.peerUserId),
    ]);

    const receiptsEnabledSymmetrically =
      viewerPrivacy.sendReadReceipts && peerPrivacy.sendReadReceipts;

    const hasMore = rows.length > params.query.limit;
    const sliced = hasMore ? rows.slice(0, params.query.limit) : rows;
    // Initial & beforeId queries return DESC; reverse to ascending chronological order [oldest ... newest]
    const orderedRows = params.query.sinceId ? sliced : sliced.slice().reverse();

    const messageIds = orderedRows.map((m) => String(m.id));
    const replyParentIds = Array.from(
      new Set(
        orderedRows
          .map((m) => (m.reply_to_message_id ? String(m.reply_to_message_id) : null))
          .filter((x): x is string => Boolean(x)),
      ),
    );

    const [replyParentsRes, reactionsRes, forwardsRes, attachmentsRes, pollsRes, eventsRes] = await Promise.all([
      replyParentIds.length > 0
        ? this.db.query<{
            id: string | number;
            sender_user_id: string | number;
            message_type: MessageKind;
            body_text: string | null;
            deleted_for_everyone_at: string | Date | null;
          }>(
            `SELECT id, sender_user_id, message_type, body_text, deleted_for_everyone_at
             FROM messages
             WHERE conversation_id = $1::bigint AND id = ANY($2::bigint[])`,
            [params.conversationId, replyParentIds],
          )
        : Promise.resolve({ rows: [] }),
      messageIds.length > 0
        ? this.db.query<{
            message_id: string | number;
            emoji: string;
            cnt: string | number;
            reacted_by_self: boolean;
          }>(
            `SELECT message_id, emoji, COUNT(*) AS cnt, BOOL_OR(user_id = $2::bigint) AS reacted_by_self
             FROM message_reactions
             WHERE message_id = ANY($1::bigint[])
             GROUP BY message_id, emoji
             ORDER BY COUNT(*) DESC, MIN(created_at) ASC`,
            [messageIds, params.auth.userId],
          )
        : Promise.resolve({ rows: [] }),
      messageIds.length > 0
        ? this.db.query<{ message_id: string | number; forward_depth: number }>(
            `SELECT message_id, forward_depth FROM message_forwards WHERE message_id = ANY($1::bigint[])`,
            [messageIds],
          )
        : Promise.resolve({ rows: [] }),
      messageIds.length > 0
        ? this.db.query<{
            id: string | number;
            message_id: string | number;
            media_asset_id: string | number;
            attachment_kind: 'image' | 'video' | 'voice' | 'document';
            mime_type: string;
            original_filename: string | null;
            file_size_bytes: string | number;
            width: number | null;
            height: number | null;
            duration_seconds: number | null;
            waveform_peaks_json: number[] | null;
            thumbnail_storage_key: string | null;
          }>(
            `SELECT att.id, att.message_id, att.media_asset_id, att.attachment_kind,
                    ma.mime_type, ma.original_filename, ma.file_size_bytes,
                    ma.width, ma.height, COALESCE(att.duration_seconds, ma.duration_seconds) AS duration_seconds,
                    att.waveform_peaks_json, ma.thumbnail_storage_key
             FROM message_attachments att
             JOIN media_assets ma ON ma.id = att.media_asset_id
             WHERE att.message_id = ANY($1::bigint[])
             ORDER BY att.message_id ASC, att.sort_order ASC`,
            [messageIds],
          )
        : Promise.resolve({ rows: [] }),
      messageIds.length > 0
        ? this.db.query<{
            poll_id: string | number;
            message_id: string | number;
            conversation_id: string | number;
            creator_user_id: string | number;
            question: string;
            allows_multiple: boolean;
            is_anonymous: boolean;
            closes_at: string | Date | null;
            closed_at: string | Date | null;
            option_id: string | number;
            position: number;
            option_text: string;
            vote_count: string | number;
            is_voted_by_me: boolean;
          }>(
            `SELECT p.id AS poll_id, p.message_id, p.conversation_id, p.creator_user_id,
                    p.question, p.allows_multiple, p.is_anonymous, p.closes_at, p.closed_at,
                    po.id AS option_id, po.position, po.option_text, po.vote_count,
                    COALESCE(BOOL_OR(pv.user_id = $2::bigint), FALSE) AS is_voted_by_me
             FROM polls p
             JOIN poll_options po ON po.poll_id = p.id
             LEFT JOIN poll_votes pv ON pv.poll_id = p.id AND pv.option_id = po.id
             WHERE p.message_id = ANY($1::bigint[]) AND p.deleted_at IS NULL
             GROUP BY p.id, p.message_id, p.conversation_id, p.creator_user_id,
                      p.question, p.allows_multiple, p.is_anonymous, p.closes_at, p.closed_at,
                      po.id, po.position, po.option_text, po.vote_count
             ORDER BY po.position ASC`,
            [messageIds, params.auth.userId],
          )
        : Promise.resolve({ rows: [] }),
      messageIds.length > 0
        ? this.db.query<{
            id: string | number;
            message_id: string | number;
            conversation_id: string | number;
            creator_user_id: string | number;
            title: string;
            description: string | null;
            starts_at: string | Date;
            ends_at: string | Date | null;
            timezone: string;
            location_label: string | null;
            location_lat: number | null;
            location_lng: number | null;
            status: 'scheduled' | 'cancelled';
            cancelled_at: string | Date | null;
            going_count: string | number;
            maybe_count: string | number;
            declined_count: string | number;
            my_rsvp: 'going' | 'maybe' | 'declined' | null;
          }>(
            `SELECT ce.id, ce.message_id, ce.conversation_id, ce.creator_user_id,
                    ce.title, ce.description, ce.starts_at, ce.ends_at, ce.timezone,
                    ce.location_label, ce.location_lat, ce.location_lng, ce.status, ce.cancelled_at,
                    COUNT(CASE WHEN cea.rsvp_status = 'going' THEN 1 END) AS going_count,
                    COUNT(CASE WHEN cea.rsvp_status = 'maybe' THEN 1 END) AS maybe_count,
                    COUNT(CASE WHEN cea.rsvp_status = 'declined' THEN 1 END) AS declined_count,
                    MAX(CASE WHEN cea.user_id = $2::bigint THEN cea.rsvp_status END) AS my_rsvp
             FROM chat_events ce
             LEFT JOIN chat_event_attendees cea ON cea.event_id = ce.id
             WHERE ce.message_id = ANY($1::bigint[]) AND ce.deleted_at IS NULL
             GROUP BY ce.id, ce.message_id, ce.conversation_id, ce.creator_user_id,
                      ce.title, ce.description, ce.starts_at, ce.ends_at, ce.timezone,
                      ce.location_label, ce.location_lat, ce.location_lng, ce.status, ce.cancelled_at`,
            [messageIds, params.auth.userId],
          )
        : Promise.resolve({ rows: [] }),
    ]);

    const replyMap = new Map<string, MessageReplyPreviewDto>();
    for (const r of replyParentsRes.rows) {
      const deleted = r.deleted_for_everyone_at !== null;
      replyMap.set(String(r.id), {
        id: String(r.id),
        senderUserId: String(r.sender_user_id),
        messageType: r.message_type ?? 'text',
        snippet: deleted ? null : r.body_text ? r.body_text.slice(0, 140) : null,
        deletedForEveryone: deleted,
      });
    }

    const reactionsMap = new Map<string, MessageReactionSummaryDto[]>();
    for (const r of reactionsRes.rows) {
      const mid = String(r.message_id);
      const list = reactionsMap.get(mid) ?? [];
      list.push({
        emoji: r.emoji,
        count: Number(r.cnt),
        reactedBySelf: Boolean(r.reacted_by_self),
      });
      reactionsMap.set(mid, list);
    }

    const forwardMap = new Map<string, number>();
    for (const r of forwardsRes.rows) {
      forwardMap.set(String(r.message_id), Number(r.forward_depth));
    }

    const attachmentsMap = new Map<string, MessageAttachmentDto[]>();
    for (const r of attachmentsRes.rows) {
      const mid = String(r.message_id);
      const assetId = String(r.media_asset_id);
      const list = attachmentsMap.get(mid) ?? [];
      list.push({
        id: String(r.id),
        mediaAssetId: assetId,
        attachmentKind: r.attachment_kind,
        mimeType: r.mime_type,
        originalFilename: r.original_filename ?? null,
        fileSizeBytes: Number(r.file_size_bytes),
        width: r.width ?? null,
        height: r.height ?? null,
        durationSeconds: r.duration_seconds ?? null,
        waveformPeaks: Array.isArray(r.waveform_peaks_json) ? r.waveform_peaks_json : null,
        url: `/api/v1/media/${assetId}`,
        thumbnailUrl: r.thumbnail_storage_key ? `/api/v1/media/${assetId}/thumbnail` : null,
      });
      attachmentsMap.set(mid, list);
    }

    const pollsMap = new Map<string, PollDto>();
    for (const r of pollsRes.rows) {
      const mid = String(r.message_id);
      let poll = pollsMap.get(mid);
      if (!poll) {
        const closedAt = r.closed_at ? new Date(r.closed_at).toISOString() : null;
        const closesAt = r.closes_at ? new Date(r.closes_at).toISOString() : null;
        const isClosed = closedAt !== null || (closesAt !== null && new Date(closesAt).getTime() <= Date.now());
        poll = {
          id: String(r.poll_id),
          messageId: mid,
          conversationId: String(r.conversation_id),
          creatorUserId: String(r.creator_user_id),
          question: r.question,
          allowsMultiple: Boolean(r.allows_multiple),
          isAnonymous: Boolean(r.is_anonymous),
          closesAt,
          closedAt,
          isClosed,
          totalVotes: 0,
          options: [],
          mySelectedOptionIds: [],
        };
        pollsMap.set(mid, poll);
      }
      const vCount = Number(r.vote_count);
      poll.totalVotes += vCount;
      const optId = String(r.option_id);
      const isVoted = Boolean(r.is_voted_by_me);
      if (isVoted) {
        poll.mySelectedOptionIds?.push(optId);
      }
      poll.options.push({
        id: optId,
        position: Number(r.position),
        optionText: r.option_text,
        voteCount: vCount,
        isVotedByMe: isVoted,
      });
    }

    const eventsMap = new Map<string, ChatEventDto>();
    for (const r of eventsRes.rows) {
      const mid = String(r.message_id);
      eventsMap.set(mid, {
        id: String(r.id),
        messageId: mid,
        conversationId: String(r.conversation_id),
        creatorUserId: String(r.creator_user_id),
        title: r.title,
        description: r.description ?? null,
        startsAt: new Date(r.starts_at).toISOString(),
        endsAt: r.ends_at ? new Date(r.ends_at).toISOString() : null,
        timezone: r.timezone,
        locationLabel: r.location_label ?? null,
        locationLat: r.location_lat !== null ? Number(r.location_lat) : null,
        locationLng: r.location_lng !== null ? Number(r.location_lng) : null,
        status: r.status,
        cancelledAt: r.cancelled_at ? new Date(r.cancelled_at).toISOString() : null,
        counts: {
          going: Number(r.going_count),
          maybe: Number(r.maybe_count),
          declined: Number(r.declined_count),
        },
        myRsvp: r.my_rsvp ?? null,
      });
    }

    const viewerLastReadId = String(params.viewerRow?.last_read_message_id ?? '0');
    const viewerLastReadAt = params.viewerRow?.last_read_at ?? null;
    const peerLastReadId = String(params.peerRow?.last_read_message_id ?? '0');
    const peerLastReadAt = params.peerRow?.last_read_at ?? null;

    const messages: DirectMessageDto[] = orderedRows.map((m) => {
      const msgId = String(m.id);
      const senderId = String(m.sender_user_id);
      const isSelfSender = senderId === params.auth.userId;
      const recipientId = isSelfSender ? params.peerUserId : params.auth.userId;
      const deletedForEveryone = m.deleted_for_everyone_at !== null && m.deleted_for_everyone_at !== undefined;
      const readState = receiptsEnabledSymmetrically
        ? deriveMessageReadState({
            messageId: msgId,
            legacyReadAt: m.legacy_read_at,
            recipientRequestStatus: isSelfSender ? effectivePeerStatus : effectiveViewerStatus,
            recipientLastReadMessageId: isSelfSender ? peerLastReadId : viewerLastReadId,
            recipientLastReadAt: isSelfSender ? peerLastReadAt : viewerLastReadAt,
          })
        : { readAt: null, deliveryStatus: 'sent' as const };
      const replyId = m.reply_to_message_id ? String(m.reply_to_message_id) : null;
      const fwdDepth = forwardMap.get(msgId);

      return {
        id: msgId,
        conversationId: String(m.conversation_id),
        senderUserId: senderId,
        recipientUserId: recipientId,
        messageType: m.message_type ?? 'text',
        // CONF-01 + BR-MSG-03: Tombstone projection ALWAYS hides content even when has_legal_hold = TRUE!
        bodyText: deletedForEveryone ? null : (m.body_text ?? ''),
        structuredPayload: deletedForEveryone ? null : (m.structured_payload_json ?? null),
        attachments: deletedForEveryone ? [] : (attachmentsMap.get(msgId) ?? []),
        poll: deletedForEveryone ? null : (pollsMap.get(msgId) ?? null),
        chatEvent: deletedForEveryone ? null : (eventsMap.get(msgId) ?? null),
        clientMessageId: m.client_message_id ?? null,
        replyToMessageId: replyId,
        replyPreview: replyId ? (replyMap.get(replyId) ?? null) : null,
        reactionsSummary: deletedForEveryone ? [] : (reactionsMap.get(msgId) ?? []),
        isForwarded: fwdDepth !== undefined,
        forwardDepth: fwdDepth,
        editedAt: !deletedForEveryone && m.edited_at ? new Date(m.edited_at).toISOString() : null,
        editVersion: Number(m.edit_version ?? 0),
        deletedForEveryone,
        deliveryStatus: readState.deliveryStatus,
        readAt: readState.readAt,
        createdAt: new Date(m.created_at).toISOString(),
      };
    });

    const peerRequestState = sanitizePeerRequestState(effectivePeerStatus);
    const { canSend, sendBlockedReason, peerCanReceiveTyping } = evaluateConversationCapabilities({
      viewerAccountStatus: params.auth.accountStatus,
      peerAccountStatus: params.peerAccountStatus,
      viewerRequestStatus: effectiveViewerStatus,
      peerRequestStatus: effectivePeerStatus,
      isFriend: params.isFriend,
      peerWhoCanMessage: params.peerWhoCanMessage,
      pendingMessagesCount,
    });

    const bothAccepted = effectiveViewerStatus === 'accepted' && peerRequestState === 'accepted';

    return {
      messages,
      meta: {
        conversationId: params.conversationId,
        viewerRequestStatus: effectiveViewerStatus,
        peerRequestState,
        canSend,
        sendBlockedReason,
        peerCanReceiveTyping,
        pendingMessagesCount,
        pendingMessagesLimit: MESSAGE_REQUEST_PENDING_LIMIT,
        hasMoreOlder: params.query.sinceId ? false : hasMore,
        beforeCursor:
          !params.query.sinceId && messages.length > 0 ? messages[0].id : null,
        hasMoreNewer: params.query.sinceId ? hasMore : false,
        lastReadMessageIdByPeer:
          receiptsEnabledSymmetrically && bothAccepted && peerLastReadId !== '0'
            ? peerLastReadId
            : null,
      },
    };
  }

  /**
   * Sends a message via `/messages/:peerUserId`.
   */
  async sendMessageByPeer(
    auth: AuthContext,
    peerUserId: string,
    bodyText: string | null,
    idempotencyKey: string | null,
    options?: SendMessageOptions,
  ): Promise<SendMessageResult> {
    this.policy.assertAccountCanWrite(auth);
    const resolved = await this.policy.resolveDirectPeerForHistoricalAccess(auth.userId, peerUserId);
    return this.executeRaceSafeSend(auth, resolved, bodyText, idempotencyKey, options);
  }

  /**
   * Sends a message via `/conversations/:conversationId/messages`.
   * Enforces Fail-Closed BOLA check before delegating to the identical race-safe send pipeline.
   */
  async sendMessageByConversation(
    auth: AuthContext,
    conversationId: string,
    bodyText: string | null,
    idempotencyKey: string | null,
    options?: SendMessageOptions,
  ): Promise<SendMessageResult> {
    this.policy.assertAccountCanWrite(auth);
    const access = await this.policy.resolveDirectConversationAccess(
      auth.userId,
      conversationId,
      undefined,
      { allowAnonymizedPeer: true },
    );
    const resolved: ResolvedDirectPeerPolicy = {
      target: access.peer,
      relationship: access.relationship,
      targetPrivacy: access.peerPrivacy,
    };
    return this.executeRaceSafeSend(auth, resolved, bodyText, idempotencyKey, options);
  }

  /**
   * Exact 6-step race-safe first-message ACID pipeline (R-12, R-13, R-15, R-16):
   *  1. Pre-lock fast-path idempotency lookup (if conversation already exists) -> 200 OK (0 locks, 0 quota)
   *  2. Inside tx: ensureAndLockDirectConversation (PG 16 partial-index ON CONFLICT) + FOR UPDATE on participants (ORDER BY user_id ASC)
   *  3. Second idempotency lookup UNDER FOR UPDATE lock (eliminates concurrent first-message race) -> 200 OK (0 quota, 0 notif, 0 event)
   *  4. Policy & explicit-acceptance checks (409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED / 403 DECLINED / 403 PENDING_LIMIT)
   *  5. SAVEPOINT sp_msg_quota_insert -> atomic isolated messaging_rate_limits quotas -> INSERT INTO messages
   *  6. Defensive SQLSTATE 23505 fallback on uq_messages_idempotency -> ROLLBACK TO SAVEPOINT (reverses quota too!) -> return original 200 OK
   */
  private async executeRaceSafeSend(
    auth: AuthContext,
    resolved: ResolvedDirectPeerPolicy,
    bodyText: string | null,
    idempotencyKey: string | null,
    options?: SendMessageOptions,
  ): Promise<SendMessageResult> {
    this.policy.assertRecipientPolicyAllowsSend(resolved);

    const recipientId = resolved.target.id;
    const pairKey = buildDirectPairKey(auth.userId, recipientId);
    const isFriend = resolved.relationship.isFriend;

    // Step 1: Optional pre-lock fast-path idempotency lookup (0 locks, 0 quota consumed)
    if (idempotencyKey) {
      const existingConv = await this.repo.findDirectConversationByPairKey(pairKey);
      if (existingConv) {
        const existingMsg = await this.repo.findMessageByIdempotencyKey(
          String(existingConv.id),
          auth.userId,
          idempotencyKey,
        );
        if (existingMsg) {
          const participants = await this.repo.findConversationParticipants(String(existingConv.id));
          const senderRow = participants.find((p) => String(p.user_id) === auth.userId);
          const recipientRow = participants.find((p) => String(p.user_id) === recipientId);
          const pendingCount =
            recipientRow && recipientRow.request_status !== 'accepted' && !isFriend
              ? await this.repo.countSenderMessagesInConversation(String(existingConv.id), auth.userId)
              : 0;
          return this.buildSendResult({
            auth,
            row: existingMsg,
            recipientId,
            viewerStatus: isFriend ? 'accepted' : (senderRow?.request_status ?? 'accepted'),
            peerStatus: isFriend ? 'accepted' : (recipientRow?.request_status ?? 'accepted'),
            peerLastReadMessageId: String(recipientRow?.last_read_message_id ?? '0'),
            peerLastReadAt: recipientRow?.last_read_at ?? null,
            isFriend,
            peerWhoCanMessage: resolved.targetPrivacy.whoCanMessage,
            pendingMessagesCount: pendingCount,
            isIdempotentReplay: true,
          });
        }
      }
    }

    return this.db.transaction(async (tx) => {
      // Re-validate visibility, bilateral blocks & recipient policy inside tx to eliminate TOCTOU races
      const txResolved = await this.policy.resolveDirectPeerForHistoricalAccess(auth.userId, recipientId, tx);
      this.policy.assertRecipientPolicyAllowsSend(txResolved);
      const txIsFriend = txResolved.relationship.isFriend;
      const txInitialRecipientStatus = this.policy.determineInitialRecipientStatus(txResolved);

      // Step 2: Create/lock conversation & both participants (serializes concurrent first-message races!)
      const conv = await this.repo.ensureAndLockDirectConversation(pairKey, auth.userId, tx);
      const conversationId = String(conv.id);

      let { senderRow, recipientRow } = await this.repo.ensureAndLockDirectParticipants(
        conversationId,
        auth.userId,
        recipientId,
        txInitialRecipientStatus,
        tx,
      );

      // Automatic friendship promotion inside tx when pair is now friends
      if (txIsFriend && (senderRow.request_status !== 'accepted' || recipientRow.request_status !== 'accepted')) {
        await this.repo.promoteParticipantsToAccepted(conversationId, tx);
        senderRow = { ...senderRow, request_status: 'accepted' };
        recipientRow = { ...recipientRow, request_status: 'accepted' };
      }

      const viewerStatus: ParticipantRequestStatus = senderRow.request_status;
      const peerStatus: ParticipantRequestStatus = recipientRow.request_status;

      // Step 3: Second idempotency lookup UNDER FOR UPDATE lock (strictly BEFORE policy cap & rate-limit consumption!)
      if (idempotencyKey) {
        const winnerMsg = await this.repo.findMessageByIdempotencyKey(
          conversationId,
          auth.userId,
          idempotencyKey,
          tx,
        );
        if (winnerMsg) {
          const pendingCount =
            peerStatus !== 'accepted' && !txIsFriend
              ? await this.repo.countSenderMessagesInConversation(conversationId, auth.userId, tx)
              : 0;
          return this.buildSendResult({
            auth,
            row: winnerMsg,
            recipientId,
            viewerStatus,
            peerStatus,
            peerLastReadMessageId: String(recipientRow.last_read_message_id ?? '0'),
            peerLastReadAt: recipientRow.last_read_at ?? null,
            isFriend: txIsFriend,
            peerWhoCanMessage: txResolved.targetPrivacy.whoCanMessage,
            pendingMessagesCount: pendingCount,
            isIdempotentReplay: true,
          });
        }
      }

      // Step 4: Explicit acceptance (R-12), declined check, and pending-request cap (PD-02)
      const senderPendingBefore =
        peerStatus === 'pending_request' && !txIsFriend
          ? await this.repo.countSenderMessagesInConversation(conversationId, auth.userId, tx)
          : 0;

      this.policy.assertParticipantStateAllowsSend({
        viewerStatus,
        peerStatus,
        isFriend: txIsFriend,
        senderPendingMessagesCount: senderPendingBefore,
      });

      const isNewPendingRequest = !txIsFriend && peerStatus === 'pending_request' && senderPendingBefore === 0;
      const isFollowUpInPendingRequest = !txIsFriend && peerStatus === 'pending_request' && senderPendingBefore > 0;
      const messageType: MessageKind = options?.messageType ?? 'text';

      // Security gate (YAMNA_CHAT_API_AND_REALTIME_CONTRACTS §2.2): Non-text rich messages
      // (media/voice/document/contact/location/poll/event) require an ACCEPTED conversation!
      if (messageType !== 'text' && !txIsFriend && peerStatus !== 'accepted') {
        throw Errors.conflict(
          'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED',
          'Rich attachments and cards are permitted only in accepted conversations.',
          'المرفقات والبطاقات التفاعلية مسموحة في المحادثات المقبولة فقط.',
        );
      }

      // Phase 2E: Same-conversation reply parent validation (not deleted-for-everyone!)
      let replyPreview: MessageReplyPreviewDto | null = null;
      if (options?.replyToMessageId) {
        const parentRes = await tx.query<{
          id: string | number;
          sender_user_id: string | number;
          message_type: MessageKind;
          body_text: string | null;
          deleted_for_everyone_at: string | Date | null;
        }>(
          `SELECT id, sender_user_id, message_type, body_text, deleted_for_everyone_at
           FROM messages
           WHERE id = $1::bigint AND conversation_id = $2::bigint`,
          [options.replyToMessageId, conversationId],
        );
        if (parentRes.rows.length === 0 || parentRes.rows[0].deleted_for_everyone_at !== null) {
          throw Errors.validation([
            {
              path: 'replyToMessageId',
              message: 'Reply parent must belong to the same conversation and not be deleted.',
            },
          ]);
        }
        const p = parentRes.rows[0];
        replyPreview = {
          id: String(p.id),
          senderUserId: String(p.sender_user_id),
          messageType: p.message_type ?? 'text',
          snippet: p.body_text ? p.body_text.slice(0, 140) : null,
          deletedForEveryone: false,
        };
      }

      // Phase 2F: Strict ownership, scope='chat', fail-closed scan_status='clean', and single-use check for attachmentIds
      const uniqueAttachmentIds = Array.from(new Set(options?.attachmentIds ?? []));
      const verifiedAttachments: Array<{
        mediaAssetId: string;
        attachmentKind: 'image' | 'video' | 'voice' | 'document';
        mimeType: string;
        originalFilename: string | null;
        fileSizeBytes: number;
        width: number | null;
        height: number | null;
        durationSeconds: number | null;
        thumbnailStorageKey: string | null;
      }> = [];

      if (uniqueAttachmentIds.length > 0) {
        if ((messageType === 'voice' || messageType === 'document') && uniqueAttachmentIds.length > 1) {
          throw Errors.validation([
            { path: 'attachmentIds', message: `Message type "${messageType}" accepts exactly 1 attachment.` },
          ]);
        }
        const assetsRes = await tx.query<{
          id: string | number;
          owner_user_id: string | number;
          scope: string;
          media_type: 'image' | 'video' | 'audio' | 'document';
          mime_type: string;
          original_filename: string | null;
          file_size_bytes: string | number;
          width: number | null;
          height: number | null;
          duration_seconds: number | null;
          scan_status: string;
          thumbnail_storage_key: string | null;
          already_attached: boolean;
        }>(
          `SELECT ma.id, ma.owner_user_id, ma.scope, ma.media_type, ma.mime_type,
                  ma.original_filename, ma.file_size_bytes, ma.width, ma.height,
                  ma.duration_seconds, ma.scan_status, ma.thumbnail_storage_key,
                  EXISTS (SELECT 1 FROM message_attachments att WHERE att.media_asset_id = ma.id) AS already_attached
           FROM media_assets ma
           WHERE ma.id = ANY($1::bigint[])
           FOR UPDATE`,
          [uniqueAttachmentIds],
        );
        if (assetsRes.rows.length !== uniqueAttachmentIds.length) {
          throw Errors.notFound('One or more media attachments were not found.', 'أحد المرفقات المطلوبة غير موجود.');
        }

        const byId = new Map(assetsRes.rows.map((r) => [String(r.id), r]));
        for (const reqId of uniqueAttachmentIds) {
          const a = byId.get(reqId)!;
          if (String(a.owner_user_id) !== auth.userId || a.scope !== 'chat') {
            throw Errors.forbidden(
              'MEDIA_ATTACHMENT_FORBIDDEN',
              'You can only attach your own chat-scoped media uploads.',
              'يمكنك إرفاق ملفات المحادثة التي قمت برفعها فقط.',
            );
          }
          if (a.scan_status === 'pending' || a.scan_status === 'scanning') {
            throw Errors.conflict(
              'MEDIA_SCAN_PENDING',
              'Attachment malware scan is still pending.',
              'جاري فحص أمان المرفق، يرجى المحاولة بعد قليل.',
            );
          }
          if (a.scan_status === 'quarantined') {
            throw Errors.conflict(
              'MEDIA_QUARANTINED',
              'Quarantined attachment cannot be sent.',
              'لا يمكن إرسال مرفق تم عزله أمنيًا.',
            );
          }
          if (a.scan_status !== 'clean') {
            throw Errors.conflict(
              'MEDIA_SCAN_FAILED',
              'Attachment failed malware scanning and cannot be sent.',
              'فشل فحص أمان المرفق ولا يمكن إرساله.',
            );
          }
          if (a.already_attached) {
            throw Errors.conflict(
              'MEDIA_ALREADY_ATTACHED',
              'Attachment is already linked to another message.',
              'هذا المرفق مرتبط برسالة أخرى بالفعل.',
            );
          }
          if (messageType === 'voice' && a.media_type !== 'audio') {
            throw Errors.validation([{ path: 'attachmentIds', message: 'Voice message requires an audio attachment.' }]);
          }
          if (messageType === 'document' && a.media_type !== 'document') {
            throw Errors.validation([{ path: 'attachmentIds', message: 'Document message requires a document attachment.' }]);
          }
          if (messageType === 'media' && a.media_type !== 'image' && a.media_type !== 'video') {
            throw Errors.validation([{ path: 'attachmentIds', message: 'Media message requires image or video attachments.' }]);
          }

          const attachmentKind: 'image' | 'video' | 'voice' | 'document' =
            a.media_type === 'audio' ? 'voice' : a.media_type;
          verifiedAttachments.push({
            mediaAssetId: String(a.id),
            attachmentKind,
            mimeType: a.mime_type,
            originalFilename: a.original_filename ?? null,
            fileSizeBytes: Number(a.file_size_bytes),
            width: a.width ?? null,
            height: a.height ?? null,
            durationSeconds: a.duration_seconds ?? null,
            thumbnailStorageKey: a.thumbnail_storage_key ?? null,
          });
        }
      }

      // Step 5 & 6: SAVEPOINT + atomic isolated messaging quotas + INSERT + defensive 23505 fallback
      await tx.query('SAVEPOINT sp_msg_quota_insert');
      let insertedRow: MessageRow;
      try {
        await this.policy.consumeSendQuotas(tx, auth.userId, isNewPendingRequest);
        insertedRow = await this.repo.insertMessage(
          {
            conversationId,
            senderUserId: auth.userId,
            bodyText,
            clientMessageId: idempotencyKey,
            replyToMessageId: options?.replyToMessageId ?? null,
            messageType,
            structuredPayloadJson: options?.structuredPayload ?? null,
            mediaAssetId: options?.mediaAssetId ?? null,
          },
          tx,
        );
        await tx.query('RELEASE SAVEPOINT sp_msg_quota_insert');
      } catch (err: unknown) {
        const pgErr = err as { code?: string; constraint?: string };
        // REV-08: Narrow SQLSTATE 23505 recovery strictly to `uq_messages_idempotency`
        if (
          pgErr?.code === '23505' &&
          idempotencyKey &&
          (!pgErr.constraint || pgErr.constraint === 'uq_messages_idempotency')
        ) {
          await tx.query('ROLLBACK TO SAVEPOINT sp_msg_quota_insert');
          await tx.query('RELEASE SAVEPOINT sp_msg_quota_insert');
          const winnerMsg = await this.repo.findMessageByIdempotencyKey(
            conversationId,
            auth.userId,
            idempotencyKey,
            tx,
          );
          if (winnerMsg) {
            const pendingCount =
              peerStatus !== 'accepted' && !txIsFriend
                ? await this.repo.countSenderMessagesInConversation(conversationId, auth.userId, tx)
                : 0;
            return this.buildSendResult({
              auth,
              row: winnerMsg,
              recipientId,
              viewerStatus,
              peerStatus,
              peerLastReadMessageId: String(recipientRow.last_read_message_id ?? '0'),
              peerLastReadAt: recipientRow.last_read_at ?? null,
              isFriend: txIsFriend,
              peerWhoCanMessage: txResolved.targetPrivacy.whoCanMessage,
              pendingMessagesCount: pendingCount,
              isIdempotentReplay: true,
            });
          }
        }
        throw err;
      }

      const messageId = String(insertedRow.id);
      const createdAtIso = new Date(insertedRow.created_at).toISOString();

      const attachedDtos: MessageAttachmentDto[] = [];
      if (verifiedAttachments.length > 0) {
        const peaks = messageType === 'voice' && options?.waveformPeaks ? options.waveformPeaks : null;
        for (let i = 0; i < verifiedAttachments.length; i++) {
          const att = verifiedAttachments[i];
          const insAtt = await tx.query<{ id: string | number }>(
            `INSERT INTO message_attachments (
               message_id, media_asset_id, attachment_kind, sort_order, duration_seconds, waveform_peaks_json
             )
             VALUES ($1::bigint, $2::bigint, $3, $4, $5, $6::jsonb)
             RETURNING id`,
            [
              messageId,
              att.mediaAssetId,
              att.attachmentKind,
              i,
              att.durationSeconds,
              peaks ? JSON.stringify(peaks) : null,
            ],
          );
          attachedDtos.push({
            id: String(insAtt.rows[0].id),
            mediaAssetId: att.mediaAssetId,
            attachmentKind: att.attachmentKind,
            mimeType: att.mimeType,
            originalFilename: att.originalFilename,
            fileSizeBytes: att.fileSizeBytes,
            width: att.width,
            height: att.height,
            durationSeconds: att.durationSeconds,
            waveformPeaks: peaks,
            url: `/api/v1/media/${att.mediaAssetId}`,
            thumbnailUrl: att.thumbnailStorageKey ? `/api/v1/media/${att.mediaAssetId}/thumbnail` : null,
          });
        }
        await tx.query(
          `UPDATE media_assets
           SET expires_if_unattached_at = NULL
           WHERE id = ANY($1::bigint[])`,
          [verifiedAttachments.map((a) => a.mediaAssetId)],
        );
      }

      await this.repo.updateConversationAndParticipantsOnMessage(
        {
          conversationId,
          recipientUserId: recipientId,
          messageId,
          createdAtIso,
        },
        tx,
      );

      // Notification Integration inside tx (R-02 + C-10 + PD-03):
      //  - Accepted conversation: emit category 'messages', ZERO bodyText/preview snippet
      //  - New pending request (#1 ONLY): emit ONCE with isRequest: true, ZERO snippet
      //  - Follow-up pending request (#2-#3): ZERO duplicate notifications!
      if (!isFollowUpInPendingRequest) {
        await this.notifications.emit(
          {
            recipientUserId: recipientId,
            actorUserId: auth.userId,
            notificationType: NOTIFICATION_TYPES.DIRECT_MESSAGE_RECEIVED,
            category: 'messages',
            payload: {
              conversationId,
              messageId,
              peerUserId: auth.userId,
              isRequest: isNewPendingRequest,
            },
          },
          tx,
        );
      }

      const pendingAfter = peerStatus === 'pending_request' && !txIsFriend ? senderPendingBefore + 1 : 0;
      const result = this.buildSendResult({
        auth,
        row: insertedRow,
        recipientId,
        viewerStatus,
        peerStatus,
        peerLastReadMessageId: String(recipientRow.last_read_message_id ?? '0'),
        peerLastReadAt: recipientRow.last_read_at ?? null,
        isFriend: txIsFriend,
        peerWhoCanMessage: txResolved.targetPrivacy.whoCanMessage,
        pendingMessagesCount: pendingAfter,
        isIdempotentReplay: false,
        replyPreview,
        attachments: attachedDtos,
      });

      await this.events.publishMessageCreatedAfterCommit(tx, {
        message: result.message,
        recipientStatus: peerStatus,
        viewerRequestStatus: result.meta.viewerRequestStatus,
        peerRequestState: result.meta.peerRequestState,
        pendingMessagesCount: result.meta.pendingMessagesCount,
        pendingMessagesLimit: result.meta.pendingMessagesLimit,
      });

      // Phase 2C: Emit dedicated recipient-only message_request.created (#1) or message_request.updated (#2-#3)
      // (zero bodyText preview per PD-03 / 04 §4.1!)
      if (isNewPendingRequest || isFollowUpInPendingRequest) {
        const recipCounters = await this.repo.computeInboxAndRequestCounters(recipientId, tx);
        if (isNewPendingRequest) {
          const senderRow = (
            await tx.query<{
              id: string | number;
              username: string;
              full_name: string;
              avatar_media_id: string | number | null;
            }>(
              `SELECT id, username, full_name, avatar_media_id FROM users WHERE id = $1::bigint`,
              [auth.userId],
            )
          ).rows[0];
          await this.events.publishMessageRequestCreatedAfterCommit(tx, {
            conversationId,
            recipientUserId: recipientId,
            sender: {
              id: auth.userId,
              username: senderRow?.username ?? '',
              fullName: senderRow?.full_name ?? '',
              avatarMediaId:
                senderRow?.avatar_media_id !== null && senderRow?.avatar_media_id !== undefined
                  ? String(senderRow.avatar_media_id)
                  : null,
            },
            messageId,
            createdAt: createdAtIso,
            pendingMessagesCount: pendingAfter,
            pendingRequestsCount: recipCounters.pendingRequestsCount,
          });
        } else {
          await this.events.publishMessageRequestUpdatedAfterCommit(tx, {
            conversationId,
            recipientUserId: recipientId,
            senderUserId: auth.userId,
            messageId,
            createdAt: createdAtIso,
            pendingMessagesCount: pendingAfter,
            pendingRequestsCount: recipCounters.pendingRequestsCount,
          });
        }
      }

      return result;
    });
  }

  private buildSendResult(params: {
    auth: AuthContext;
    row: MessageRow;
    recipientId: string;
    viewerStatus: ParticipantRequestStatus;
    peerStatus: ParticipantRequestStatus;
    peerLastReadMessageId: string;
    peerLastReadAt: string | Date | null;
    isFriend: boolean;
    peerWhoCanMessage: 'everyone' | 'friends_only' | 'message_requests';
    pendingMessagesCount: number;
    isIdempotentReplay: boolean;
    replyPreview?: MessageReplyPreviewDto | null;
    attachments?: MessageAttachmentDto[];
  }): SendMessageResult {
    const readState = deriveMessageReadState({
      messageId: String(params.row.id),
      legacyReadAt: params.row.legacy_read_at,
      recipientRequestStatus: params.peerStatus,
      recipientLastReadMessageId: params.peerLastReadMessageId,
      recipientLastReadAt: params.peerLastReadAt,
    });

    const deletedForEveryone =
      params.row.deleted_for_everyone_at !== null && params.row.deleted_for_everyone_at !== undefined;
    const message: DirectMessageDto = {
      id: String(params.row.id),
      conversationId: String(params.row.conversation_id),
      senderUserId: String(params.row.sender_user_id),
      recipientUserId: params.recipientId,
      messageType: params.row.message_type ?? 'text',
      bodyText: deletedForEveryone ? null : (params.row.body_text ?? ''),
      structuredPayload: deletedForEveryone ? null : (params.row.structured_payload_json ?? null),
      attachments: deletedForEveryone ? [] : (params.attachments ?? []),
      clientMessageId: params.row.client_message_id ?? null,
      replyToMessageId: params.row.reply_to_message_id ? String(params.row.reply_to_message_id) : null,
      replyPreview: params.replyPreview ?? null,
      reactionsSummary: [],
      editedAt: params.row.edited_at ? new Date(params.row.edited_at).toISOString() : null,
      editVersion: Number(params.row.edit_version ?? 0),
      deletedForEveryone,
      deliveryStatus: readState.deliveryStatus,
      readAt: readState.readAt,
      createdAt: new Date(params.row.created_at).toISOString(),
    };

    const { canSend, sendBlockedReason } = evaluateConversationCapabilities({
      viewerAccountStatus: params.auth.accountStatus,
      viewerRequestStatus: params.viewerStatus,
      peerRequestStatus: params.peerStatus,
      isFriend: params.isFriend,
      peerWhoCanMessage: params.peerWhoCanMessage,
      pendingMessagesCount: params.pendingMessagesCount,
    });

    const meta: SendMessageMetaDto = {
      conversationId: String(params.row.conversation_id),
      viewerRequestStatus: params.viewerStatus,
      peerRequestState: sanitizePeerRequestState(params.peerStatus),
      canSend,
      sendBlockedReason,
      pendingMessagesCount: params.pendingMessagesCount,
      pendingMessagesLimit: MESSAGE_REQUEST_PENDING_LIMIT,
    };

    return {
      message,
      meta,
      isIdempotentReplay: params.isIdempotentReplay,
    };
  }
}
