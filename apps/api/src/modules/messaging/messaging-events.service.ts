import { Inject, Injectable } from '@nestjs/common';
import { REALTIME_EVENT_TYPES } from '@yamna/shared';
import { DbExecutor } from '../../kernel/database.service';
import { DomainEventBus } from '../realtime/domain-event-bus.service';
import {
  DirectMessageDto,
  ParticipantRequestStatus,
  PeerMiniDto,
  PeerRequestState,
} from './messaging.types';

/**
 * Post-COMMIT domain event boundary for MessagingModule (Phase 2B + Phase 2C).
 *
 * Emits all canonical messaging realtime events strictly AFTER PostgreSQL COMMIT via
 * `DomainEventBus.publishAfterCommit(tx, ...)`:
 *  - `dm.created`: both rooms for accepted conversations; sender room ONLY for pending requests.
 *  - `dm.read`: both rooms on explicit monotonic read watermark advance.
 *  - `message_request.created`: recipient room ONLY on pending message #1 (zero body snippet).
 *  - `message_request.updated`: recipient room ONLY on pending messages #2-#3 (zero duplicate push).
 *  - `message_request.accepted`: both rooms on explicit acceptance.
 *  - `message_request.rejected`: recipient room ONLY (multi-device sync; preserves passive declined hiding).
 */
@Injectable()
export class MessagingEventsService {
  constructor(@Inject(DomainEventBus) private readonly eventBus: DomainEventBus) {}

  async publishMessageCreatedAfterCommit(
    tx: DbExecutor,
    params: {
      message: DirectMessageDto;
      recipientStatus: ParticipantRequestStatus;
      viewerRequestStatus: ParticipantRequestStatus;
      peerRequestState: PeerRequestState;
      pendingMessagesCount: number;
      pendingMessagesLimit: number;
    },
  ): Promise<void> {
    // For accepted conversations: deliver to sender + recipient personal rooms.
    // For pending requests: deliver ONLY to sender room (recipient receives `message_request.created`/`.updated`).
    const rooms =
      params.recipientStatus === 'accepted'
        ? [
            DomainEventBus.userRoom(params.message.senderUserId),
            DomainEventBus.userRoom(params.message.recipientUserId),
          ]
        : [DomainEventBus.userRoom(params.message.senderUserId)];

    await this.eventBus.publishAfterCommit(
      tx,
      { rooms },
      {
        type: REALTIME_EVENT_TYPES.DM_CREATED,
        entityId: params.message.id,
        actorId: params.message.senderUserId,
        payload: {
          ...params.message,
          viewerRequestStatus: params.viewerRequestStatus,
          peerRequestState: params.peerRequestState,
          pendingMessagesCount: params.pendingMessagesCount,
          pendingMessagesLimit: params.pendingMessagesLimit,
        },
      },
    );
  }

  async publishMessageRequestCreatedAfterCommit(
    tx: DbExecutor,
    params: {
      conversationId: string;
      recipientUserId: string;
      sender: PeerMiniDto;
      messageId: string;
      createdAt: string;
      pendingMessagesCount: number;
      pendingRequestsCount: number;
    },
  ): Promise<void> {
    await this.eventBus.publishAfterCommit(
      tx,
      { rooms: [DomainEventBus.userRoom(params.recipientUserId)] },
      {
        type: REALTIME_EVENT_TYPES.MESSAGE_REQUEST_CREATED,
        entityId: params.conversationId,
        actorId: params.sender.id,
        payload: {
          conversationId: params.conversationId,
          sender: params.sender,
          messageId: params.messageId,
          createdAt: params.createdAt,
          pendingMessagesCount: params.pendingMessagesCount,
          pendingRequestsCount: params.pendingRequestsCount,
        },
      },
    );
  }

  async publishMessageRequestUpdatedAfterCommit(
    tx: DbExecutor,
    params: {
      conversationId: string;
      recipientUserId: string;
      senderUserId: string;
      messageId: string;
      createdAt: string;
      pendingMessagesCount: number;
      pendingRequestsCount: number;
    },
  ): Promise<void> {
    await this.eventBus.publishAfterCommit(
      tx,
      { rooms: [DomainEventBus.userRoom(params.recipientUserId)] },
      {
        type: REALTIME_EVENT_TYPES.MESSAGE_REQUEST_UPDATED,
        entityId: params.conversationId,
        actorId: params.senderUserId,
        payload: {
          conversationId: params.conversationId,
          senderUserId: params.senderUserId,
          messageId: params.messageId,
          createdAt: params.createdAt,
          pendingMessagesCount: params.pendingMessagesCount,
          pendingRequestsCount: params.pendingRequestsCount,
        },
      },
    );
  }

  async publishMessageRequestAcceptedAfterCommit(
    tx: DbExecutor,
    params: {
      conversationId: string;
      acceptedByUserId: string;
      peerUserId: string;
      acceptedAt: string;
    },
  ): Promise<void> {
    await this.eventBus.publishAfterCommit(
      tx,
      {
        rooms: [
          DomainEventBus.userRoom(params.acceptedByUserId),
          DomainEventBus.userRoom(params.peerUserId),
        ],
      },
      {
        type: REALTIME_EVENT_TYPES.MESSAGE_REQUEST_ACCEPTED,
        entityId: params.conversationId,
        actorId: params.acceptedByUserId,
        payload: {
          conversationId: params.conversationId,
          acceptedByUserId: params.acceptedByUserId,
          peerUserId: params.peerUserId,
          acceptedAt: params.acceptedAt,
        },
      },
    );
  }

  async publishMessageRequestRejectedAfterCommit(
    tx: DbExecutor,
    params: {
      conversationId: string;
      rejectedByUserId: string;
      peerUserId: string;
      rejectedAt: string;
    },
  ): Promise<void> {
    // Strictly recipient's own room ONLY (multi-device sync; NEVER disclose rejection to sender!)
    await this.eventBus.publishAfterCommit(
      tx,
      { rooms: [DomainEventBus.userRoom(params.rejectedByUserId)] },
      {
        type: REALTIME_EVENT_TYPES.MESSAGE_REQUEST_REJECTED,
        entityId: params.conversationId,
        actorId: params.rejectedByUserId,
        payload: {
          conversationId: params.conversationId,
          rejectedByUserId: params.rejectedByUserId,
          peerUserId: params.peerUserId,
          rejectedAt: params.rejectedAt,
        },
      },
    );
  }

  async publishMessagesReadAfterCommit(
    tx: DbExecutor,
    params: {
      conversationId: string;
      readerUserId: string;
      peerUserId: string;
      lastReadMessageId: string;
      readAt: string;
      markedCount: number;
      suppressPeerBroadcast?: boolean;
    },
  ): Promise<void> {
    const rooms = params.suppressPeerBroadcast
      ? [DomainEventBus.userRoom(params.readerUserId)]
      : [
          DomainEventBus.userRoom(params.readerUserId),
          DomainEventBus.userRoom(params.peerUserId),
        ];
    await this.eventBus.publishAfterCommit(
      tx,
      { rooms },
      {
        type: REALTIME_EVENT_TYPES.DM_READ,
        entityId: `${params.peerUserId}:${params.readerUserId}`,
        actorId: params.readerUserId,
        payload: {
          conversationId: params.conversationId,
          peerUserId: params.peerUserId,
          readerUserId: params.readerUserId,
          lastReadMessageId: params.lastReadMessageId,
          readAt: params.readAt,
          markedCount: params.markedCount,
        },
      },
    );
  }

  async publishMessageUpdatedAfterCommit(
    tx: DbExecutor,
    params: {
      conversationId: string;
      messageId: string;
      actorUserId: string;
      peerUserId: string;
      bodyText: string;
      editedAt: string;
      editVersion: number;
    },
  ): Promise<void> {
    await this.eventBus.publishAfterCommit(
      tx,
      {
        rooms: [
          DomainEventBus.userRoom(params.actorUserId),
          DomainEventBus.userRoom(params.peerUserId),
        ],
      },
      {
        type: REALTIME_EVENT_TYPES.DM_UPDATED,
        entityId: params.messageId,
        actorId: params.actorUserId,
        payload: {
          conversationId: params.conversationId,
          messageId: params.messageId,
          bodyText: params.bodyText,
          editedAt: params.editedAt,
          editVersion: params.editVersion,
        },
      },
    );
  }

  async publishMessageDeletedAfterCommit(
    tx: DbExecutor,
    params: {
      conversationId: string;
      messageId: string;
      actorUserId: string;
      peerUserId: string;
      scope: 'self' | 'everyone';
      deletedAt: string;
    },
  ): Promise<void> {
    const rooms =
      params.scope === 'everyone'
        ? [DomainEventBus.userRoom(params.actorUserId), DomainEventBus.userRoom(params.peerUserId)]
        : [DomainEventBus.userRoom(params.actorUserId)];
    await this.eventBus.publishAfterCommit(
      tx,
      { rooms },
      {
        type: REALTIME_EVENT_TYPES.DM_DELETED,
        entityId: params.messageId,
        actorId: params.actorUserId,
        payload: {
          conversationId: params.conversationId,
          messageId: params.messageId,
          scope: params.scope,
          deletedAt: params.deletedAt,
        },
      },
    );
  }

  async publishMessageReactionUpdatedAfterCommit(
    tx: DbExecutor,
    params: {
      conversationId: string;
      messageId: string;
      actorUserId: string;
      peerUserId: string;
      emoji: string | null;
      reactionsSummary: { emoji: string; count: number }[];
    },
  ): Promise<void> {
    await this.eventBus.publishAfterCommit(
      tx,
      {
        rooms: [
          DomainEventBus.userRoom(params.actorUserId),
          DomainEventBus.userRoom(params.peerUserId),
        ],
      },
      {
        type: REALTIME_EVENT_TYPES.DM_REACTION_UPDATED,
        entityId: params.messageId,
        actorId: params.actorUserId,
        payload: {
          conversationId: params.conversationId,
          messageId: params.messageId,
          actorId: params.actorUserId,
          emoji: params.emoji,
          reactionsSummary: params.reactionsSummary,
        },
      },
    );
  }

  async publishPinnedMessagesUpdatedAfterCommit(
    tx: DbExecutor,
    params: {
      conversationId: string;
      actorUserId: string;
      peerUserId: string;
      pinnedMessages: { messageId: string; pinnedByUserId: string | null; pinnedAt: string }[];
    },
  ): Promise<void> {
    await this.eventBus.publishAfterCommit(
      tx,
      {
        rooms: [
          DomainEventBus.userRoom(params.actorUserId),
          DomainEventBus.userRoom(params.peerUserId),
        ],
      },
      {
        type: REALTIME_EVENT_TYPES.DM_PINNED,
        entityId: params.conversationId,
        actorId: params.actorUserId,
        payload: {
          conversationId: params.conversationId,
          pinnedMessages: params.pinnedMessages,
        },
      },
    );
  }

  async publishConversationUpdatedAfterCommit(
    tx: DbExecutor,
    params: {
      conversationId: string;
      userId: string;
      archivedAt: string | null;
      mutedUntil: string | null;
      pinnedAt: string | null;
    },
  ): Promise<void> {
    // Per-user conversation preferences synchronize strictly across that user's own devices ONLY!
    await this.eventBus.publishAfterCommit(
      tx,
      { rooms: [DomainEventBus.userRoom(params.userId)] },
      {
        type: REALTIME_EVENT_TYPES.CONVERSATION_UPDATED,
        entityId: params.conversationId,
        actorId: params.userId,
        payload: {
          conversationId: params.conversationId,
          archivedAt: params.archivedAt,
          mutedUntil: params.mutedUntil,
          pinnedAt: params.pinnedAt,
        },
      },
    );
  }
}
