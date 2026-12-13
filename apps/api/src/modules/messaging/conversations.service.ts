import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../kernel/database.service';
import { AuthContext } from '../../kernel/request-context';
import { DEFAULT_PRIVACY_SETTINGS } from '../authorization/rebac.service';
import { MessagingEventsService } from './messaging-events.service';
import {
  conversationNotFoundError,
  invalidReadWatermarkError,
  MessagingPolicyService,
} from './messaging-policy.service';
import { MessagingRepository } from './messaging.repository';
import { ParsedListConversationsQuery } from './messaging.schemas';
import {
  ANONYMIZED_USER_DISPLAY_NAME,
  buildDirectPairKey,
  ConversationSummaryDto,
  encodeConversationCursor,
  evaluateConversationCapabilities,
  MarkReadResultDto,
  MESSAGE_REQUEST_PENDING_LIMIT,
  ParticipantRequestStatus,
  sanitizePeerRequestState,
} from './messaging.types';

export interface ListConversationsResult {
  conversations: ConversationSummaryDto[];
  cursor: string | null;
  hasMore: boolean;
  unreadCount: number;
  pendingRequestsCount: number;
}

@Injectable()
export class ConversationsService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(MessagingRepository) private readonly repo: MessagingRepository,
    @Inject(MessagingPolicyService) private readonly policy: MessagingPolicyService,
    @Inject(MessagingEventsService) private readonly events: MessagingEventsService,
  ) {}

  async listConversations(
    auth: AuthContext,
    query: ParsedListConversationsQuery,
  ): Promise<ListConversationsResult> {
    this.policy.assertAccountCanRead(auth);

    const [rows, counters] = await Promise.all([
      this.repo.listParticipantConversations({
        userId: auth.userId,
        folder: query.folder,
        unreadOnly: query.unreadOnly,
        queryText: query.q,
        cursor: query.cursor,
        limit: query.limit,
      }),
      this.repo.computeInboxAndRequestCounters(auth.userId),
    ]);

    const hasMore = rows.length > query.limit;
    const slice = hasMore ? rows.slice(0, query.limit) : rows;

    // Batch-count sender messages ONLY for conversations where peer is still pending/declined and not friend (zero N+1)
    const pendingConvIds = slice
      .filter((r) => !Boolean(r.is_friend) && r.peer_request_status !== 'accepted')
      .map((r) => String(r.conversation_id));
    const pendingCountMap = await this.repo.countSenderMessagesByConversationIds(
      auth.userId,
      pendingConvIds,
    );

    const conversations: ConversationSummaryDto[] = slice.map((r) => {
      const convId = String(r.conversation_id);
      const isAnonymizedPeer = r.peer_account_status === 'deleted_anonymized';
      const isFriend = !isAnonymizedPeer && Boolean(r.is_friend);
      const effectiveViewerStatus: ParticipantRequestStatus = isFriend
        ? 'accepted'
        : r.viewer_request_status;
      const effectivePeerStatus: ParticipantRequestStatus = isFriend
        ? 'accepted'
        : r.peer_request_status;
      const peerRequestState = sanitizePeerRequestState(effectivePeerStatus);
      const pendingMessagesCount =
        effectivePeerStatus !== 'accepted' ? (pendingCountMap.get(convId) ?? 0) : 0;

      const { canSend, sendBlockedReason } = evaluateConversationCapabilities({
        viewerAccountStatus: auth.accountStatus,
        peerAccountStatus: r.peer_account_status,
        viewerRequestStatus: effectiveViewerStatus,
        peerRequestStatus: effectivePeerStatus,
        isFriend,
        peerWhoCanMessage: r.peer_who_can_message ?? DEFAULT_PRIVACY_SETTINGS.whoCanMessage,
        pendingMessagesCount,
      });

      const bothAccepted = effectiveViewerStatus === 'accepted' && peerRequestState === 'accepted';
      const peerLastReadId = String(r.peer_last_read_message_id ?? '0');

      return {
        conversationId: convId,
        conversationType: r.conversation_type,
        peer: {
          id: String(r.peer_id),
          username: r.peer_username,
          fullName: isAnonymizedPeer ? ANONYMIZED_USER_DISPLAY_NAME : r.peer_full_name,
          avatarMediaId:
            !isAnonymizedPeer && r.peer_avatar_media_id !== null
              ? String(r.peer_avatar_media_id)
              : null,
        },
        viewerRequestStatus: effectiveViewerStatus,
        peerRequestState,
        canSend,
        sendBlockedReason,
        pendingMessagesCount,
        pendingMessagesLimit: MESSAGE_REQUEST_PENDING_LIMIT,
        lastMessage: r.last_msg_body ?? null,
        lastMessageId:
          r.last_activity_msg_id !== null && String(r.last_activity_msg_id) !== '0'
            ? String(r.last_activity_msg_id)
            : null,
        lastMessageAt: new Date(r.last_activity_at).toISOString(),
        lastMessageBySelf:
          r.last_msg_sender_id !== null && String(r.last_msg_sender_id) === auth.userId,
        unreadCount: Number(r.unread_count),
        lastReadMessageIdByPeer:
          bothAccepted && peerLastReadId !== '0' ? peerLastReadId : null,
      };
    });

    const lastItem = slice.length > 0 ? slice[slice.length - 1] : null;
    const nextCursor =
      hasMore && lastItem
        ? encodeConversationCursor({
            lastActivityAt: new Date(lastItem.last_activity_at).toISOString(),
            conversationId: String(lastItem.conversation_id),
          })
        : null;

    return {
      conversations,
      cursor: nextCursor,
      hasMore,
      unreadCount: counters.totalUnread,
      pendingRequestsCount: counters.pendingRequestsCount,
    };
  }

  /**
   * Explicit incoming-only monotonic read receipt via `/conversations/:conversationId/read`.
   * Requires explicit `lastReadMessageId` belonging to an incoming message (`sender_user_id <> reader`).
   */
  async markReadByConversation(
    auth: AuthContext,
    conversationId: string,
    lastReadMessageId: string,
  ): Promise<MarkReadResultDto> {
    this.policy.assertAccountCanRead(auth);
    const access = await this.policy.resolveDirectConversationAccess(
      auth.userId,
      conversationId,
      undefined,
      { allowAnonymizedPeer: true },
    );
    return this.executeMarkRead(auth.userId, String(access.conversation.id), access.peer.id, lastReadMessageId);
  }

  /**
   * Explicit incoming-only monotonic read receipt via `/messages/:peerUserId/read`.
   * When `lastReadMessageId` is omitted, selects MAX(id) of incoming messages in the conversation.
   */
  async markReadByPeer(
    auth: AuthContext,
    peerUserId: string,
    lastReadMessageId?: string,
  ): Promise<MarkReadResultDto> {
    this.policy.assertAccountCanRead(auth);
    const resolved = await this.policy.resolveDirectPeerForHistoricalAccess(auth.userId, peerUserId);
    const pairKey = buildDirectPairKey(auth.userId, resolved.target.id);
    const conv = await this.repo.findDirectConversationByPairKey(pairKey);

    if (!conv) {
      if (lastReadMessageId) {
        throw conversationNotFoundError();
      }
      return {
        conversationId: null,
        peerUserId: resolved.target.id,
        lastReadMessageId: '0',
        readAt: null,
        markedCount: 0,
        unreadCount: 0,
      };
    }

    return this.executeMarkRead(
      auth.userId,
      String(conv.id),
      resolved.target.id,
      lastReadMessageId ?? null,
    );
  }

  private async executeMarkRead(
    readerUserId: string,
    conversationId: string,
    peerUserId: string,
    requestedLastReadMessageId: string | null,
  ): Promise<MarkReadResultDto> {
    return this.db.transaction(async (tx) => {
      // Re-validate visibility & bilateral blocks inside tx to eliminate TOCTOU race with concurrent blocks
      const txResolved = await this.policy.resolveDirectPeerForHistoricalAccess(readerUserId, peerUserId, tx);
      const txIsFriend = txResolved.relationship.isFriend;

      // Lock reader's participant row FOR UPDATE to serialize concurrent read advances
      const readerRow = await this.repo.lockParticipantForUpdate(conversationId, readerUserId, tx);
      if (!readerRow) {
        throw conversationNotFoundError();
      }

      // Automatic friendship promotion if newly friends
      let viewerStatus = readerRow.request_status;
      if (txIsFriend && viewerStatus !== 'accepted') {
        await this.repo.promoteParticipantsToAccepted(conversationId, tx);
        viewerStatus = 'accepted';
      }

      // R-03: Strictly reject marking read on pending_request or declined requests with 409
      this.policy.assertCanMarkRead(viewerStatus, txIsFriend);

      let targetMessageId: string | null = requestedLastReadMessageId;
      if (targetMessageId !== null) {
        // Incoming-message-only watermark validation (rejects self-sent or foreign message IDs!)
        const incoming = await this.repo.findIncomingMessageById(
          conversationId,
          readerUserId,
          targetMessageId,
          tx,
        );
        if (!incoming) {
          throw invalidReadWatermarkError();
        }
      } else {
        targetMessageId = await this.repo.findMaxIncomingMessageId(conversationId, readerUserId, tx);
        if (targetMessageId === null) {
          return {
            conversationId,
            peerUserId,
            lastReadMessageId: '0',
            readAt: null,
            markedCount: 0,
            unreadCount: 0,
          };
        }
      }

      const prevLastReadId = String(readerRow.last_read_message_id ?? '0');

      // Monotonic & idempotent guard: never move watermark backward; emit 0 events on repeat/older ID
      if (BigInt(targetMessageId) <= BigInt(prevLastReadId)) {
        return {
          conversationId,
          peerUserId,
          lastReadMessageId: prevLastReadId,
          readAt: readerRow.last_read_at ? new Date(readerRow.last_read_at).toISOString() : null,
          markedCount: 0,
          unreadCount: Number(readerRow.unread_count),
        };
      }

      const advanced = await this.repo.advanceReadWatermark(
        {
          conversationId,
          readerUserId,
          prevLastReadMessageId: prevLastReadId,
          targetMessageId,
        },
        tx,
      );

      if (advanced.markedCount > 0) {
        // CHAT-DEC-09 Option A: Symmetric read receipts — if either party disabled sendReadReceipts,
        // still clear reader's own unread count locally while suppressing peer dm.read broadcast!
        const viewerPrivacy = await this.policy.getUserPrivacySettings(readerUserId, tx);
        const peerReceiptsAllowed =
          viewerPrivacy.sendReadReceipts && txResolved.targetPrivacy.sendReadReceipts;
        await this.events.publishMessagesReadAfterCommit(tx, {
          conversationId,
          readerUserId,
          peerUserId,
          lastReadMessageId: targetMessageId,
          readAt: advanced.readAt,
          markedCount: advanced.markedCount,
          suppressPeerBroadcast: !peerReceiptsAllowed,
        });
      }

      return {
        conversationId,
        peerUserId,
        lastReadMessageId: targetMessageId,
        readAt: advanced.readAt,
        markedCount: advanced.markedCount,
        unreadCount: advanced.unreadCount,
      };
    });
  }
}
