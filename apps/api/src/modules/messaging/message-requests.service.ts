import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { AuthContext } from '../../kernel/request-context';
import { MessagingEventsService } from './messaging-events.service';
import { conversationNotFoundError, MessagingPolicyService } from './messaging-policy.service';
import { MessagingRepository } from './messaging.repository';
import {
  AcceptRequestResultDto,
  buildDirectPairKey,
  RejectRequestResultDto,
} from './messaging.types';

/**
 * Explicit Message Request Lifecycle Service (R-12):
 *  - Only explicit `POST /accept` (or friendship promotion) transitions `pending_request -> accepted`.
 *  - `POST /reject` transitions `pending_request -> declined` and zeroes recipient unread count.
 *  - Blocking from a request uses existing `POST /api/v1/blocks/:senderId` (zero coupling to SocialGraphService).
 */
@Injectable()
export class MessageRequestsService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(MessagingRepository) private readonly repo: MessagingRepository,
    @Inject(MessagingPolicyService) private readonly policy: MessagingPolicyService,
    @Inject(MessagingEventsService) private readonly events: MessagingEventsService,
  ) {}

  async acceptByConversation(
    auth: AuthContext,
    conversationId: string,
    markAsRead = true,
  ): Promise<AcceptRequestResultDto> {
    this.policy.assertAccountCanWrite(auth);
    const access = await this.policy.resolveDirectConversationAccess(auth.userId, conversationId);
    return this.executeAccept(
      auth.userId,
      String(access.conversation.id),
      access.peer.id,
      markAsRead,
    );
  }

  async acceptByPeer(
    auth: AuthContext,
    peerUserId: string,
    markAsRead = true,
  ): Promise<AcceptRequestResultDto> {
    this.policy.assertAccountCanWrite(auth);
    const resolved = await this.policy.resolveDirectPeer(auth.userId, peerUserId);
    const pairKey = buildDirectPairKey(auth.userId, resolved.target.id);
    const conv = await this.repo.findDirectConversationByPairKey(pairKey);
    if (!conv) {
      throw conversationNotFoundError();
    }
    return this.executeAccept(
      auth.userId,
      String(conv.id),
      resolved.target.id,
      markAsRead,
    );
  }

  async rejectByConversation(
    auth: AuthContext,
    conversationId: string,
  ): Promise<RejectRequestResultDto> {
    this.policy.assertAccountCanSafety(auth);
    const access = await this.policy.resolveDirectConversationAccess(auth.userId, conversationId);
    return this.executeReject(auth.userId, String(access.conversation.id), access.peer.id);
  }

  async rejectByPeer(auth: AuthContext, peerUserId: string): Promise<RejectRequestResultDto> {
    this.policy.assertAccountCanSafety(auth);
    const resolved = await this.policy.resolveDirectPeer(auth.userId, peerUserId);
    const pairKey = buildDirectPairKey(auth.userId, resolved.target.id);
    const conv = await this.repo.findDirectConversationByPairKey(pairKey);
    if (!conv) {
      throw conversationNotFoundError();
    }
    return this.executeReject(auth.userId, String(conv.id), resolved.target.id);
  }

  private async executeAccept(
    recipientUserId: string,
    conversationId: string,
    peerUserId: string,
    markAsRead: boolean,
  ): Promise<AcceptRequestResultDto> {
    return this.db.transaction(async (tx) => {
      const txResolved = await this.policy.resolveDirectPeer(recipientUserId, peerUserId, tx);
      const txIsFriend = txResolved.relationship.isFriend;

      const conv = await this.repo.lockConversationById(conversationId, tx);
      if (!conv) throw conversationNotFoundError();

      const participants = await this.repo.lockConversationParticipants(conversationId, tx);
      const viewerRow = participants.find((p) => String(p.user_id) === recipientUserId);
      if (!viewerRow) throw conversationNotFoundError();

      if (viewerRow.request_status === 'declined' && !txIsFriend) {
        throw Errors.forbidden(
          'MESSAGE_REQUEST_DECLINED',
          'Cannot accept a previously declined message request unless you become friends.',
          'تعذّر قبول طلب المراسلة لأنه تم رفضه مسبقًا.',
        );
      }

      let acceptedAt: string;
      let transitionedToAccepted = false;
      if (txIsFriend && participants.some((p) => p.request_status !== 'accepted')) {
        await this.repo.promoteParticipantsToAccepted(conversationId, tx);
        acceptedAt = new Date().toISOString();
        transitionedToAccepted = true;
      } else if (viewerRow.request_status !== 'accepted') {
        const upd = await this.repo.updateParticipantRequestStatus(
          conversationId,
          recipientUserId,
          'accepted',
          false,
          tx,
        );
        acceptedAt = upd.respondedAt;
        transitionedToAccepted = true;
      } else {
        acceptedAt = viewerRow.request_responded_at
          ? new Date(viewerRow.request_responded_at).toISOString()
          : new Date().toISOString();
      }

      if (transitionedToAccepted) {
        await this.events.publishMessageRequestAcceptedAfterCommit(tx, {
          conversationId,
          acceptedByUserId: recipientUserId,
          peerUserId,
          acceptedAt,
        });
      }

      let markedCount = 0;
      let unreadCount = Number(viewerRow.unread_count);

      if (markAsRead) {
        const maxIncomingId = await this.repo.findMaxIncomingMessageId(
          conversationId,
          recipientUserId,
          tx,
        );
        const prevLastReadId = String(viewerRow.last_read_message_id ?? '0');

        if (maxIncomingId && BigInt(maxIncomingId) > BigInt(prevLastReadId)) {
          const advanced = await this.repo.advanceReadWatermark(
            {
              conversationId,
              readerUserId: recipientUserId,
              prevLastReadMessageId: prevLastReadId,
              targetMessageId: maxIncomingId,
            },
            tx,
          );
          markedCount = advanced.markedCount;
          unreadCount = advanced.unreadCount;

          if (advanced.markedCount > 0) {
            await this.events.publishMessagesReadAfterCommit(tx, {
              conversationId,
              readerUserId: recipientUserId,
              peerUserId,
              lastReadMessageId: maxIncomingId,
              readAt: advanced.readAt,
              markedCount: advanced.markedCount,
            });
          }
        }
      }

      return {
        conversationId,
        peerUserId,
        viewerRequestStatus: 'accepted',
        acceptedAt,
        markedCount,
        unreadCount,
      };
    });
  }

  private async executeReject(
    recipientUserId: string,
    conversationId: string,
    peerUserId: string,
  ): Promise<RejectRequestResultDto> {
    return this.db.transaction(async (tx) => {
      await this.policy.resolveDirectPeer(recipientUserId, peerUserId, tx);
      const conv = await this.repo.lockConversationById(conversationId, tx);
      if (!conv) throw conversationNotFoundError();

      const participants = await this.repo.lockConversationParticipants(conversationId, tx);
      const viewerRow = participants.find((p) => String(p.user_id) === recipientUserId);
      if (!viewerRow) throw conversationNotFoundError();

      if (viewerRow.request_status === 'accepted') {
        throw Errors.conflict(
          'MESSAGE_REQUEST_ALREADY_ACCEPTED',
          'Cannot reject a conversation that is already accepted.',
          'لا يمكن رفض محادثة مقبولة بالفعل.',
        );
      }

      if (viewerRow.request_status === 'declined') {
        return {
          conversationId,
          peerUserId,
          viewerRequestStatus: 'declined',
          rejectedAt: viewerRow.request_responded_at
            ? new Date(viewerRow.request_responded_at).toISOString()
            : new Date().toISOString(),
        };
      }

      const upd = await this.repo.updateParticipantRequestStatus(
        conversationId,
        recipientUserId,
        'declined',
        true,
        tx,
      );

      // Phase 2C: Multi-device sync for recipient ONLY (NEVER emitted to sender!)
      await this.events.publishMessageRequestRejectedAfterCommit(tx, {
        conversationId,
        rejectedByUserId: recipientUserId,
        peerUserId,
        rejectedAt: upd.respondedAt,
      });

      return {
        conversationId,
        peerUserId,
        viewerRequestStatus: 'declined',
        rejectedAt: upd.respondedAt,
      };
    });
  }
}
