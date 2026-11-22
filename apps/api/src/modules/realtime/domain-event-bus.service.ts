import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  REALTIME_PROTOCOL_VERSION,
  RealtimeEventEnvelope,
  RealtimeEventType,
  RealtimeRoomScope,
} from '@yamna/shared';
import crypto from 'crypto';
import { DatabaseService, DbExecutor } from '../../kernel/database.service';
import {
  InProcessPubSubAdapter,
  RealtimePubSubAdapter,
  RealtimeTarget,
  RoomEvictionCommand,
  SessionDisconnectCommand,
} from './realtime-pubsub.adapter';
import { RealtimeTelemetryService } from './realtime-telemetry.service';

export interface DomainEventInput<
  TType extends RealtimeEventType = RealtimeEventType,
  TPayload = Record<string, unknown>,
> {
  type: TType;
  entityId: string;
  actorId?: string | null;
  payload: TPayload;
}

/**
 * Centralized post-commit DomainEventBus.
 *
 * Strictly enforces transactional event consistency:
 *  - Inside any open DB transaction (`tx`), events and session-revocation disconnects
 *    are registered via `DatabaseService.runAfterCommit(tx, ...)` so they fire ONLY
 *    after PostgreSQL `COMMIT` succeeds and are 100% discarded on `ROLLBACK`.
 *  - Outside a transaction (auto-committed single queries), they dispatch immediately
 *    with isolated error handling so transport issues never fail domain writes.
 */
@Injectable()
export class DomainEventBus {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(InProcessPubSubAdapter) private readonly pubsub: RealtimePubSubAdapter,
    @Optional()
    @Inject(RealtimeTelemetryService)
    private readonly telemetry?: RealtimeTelemetryService,
  ) {}

  static userRoom(userId: string): RealtimeRoomScope {
    return `user:${userId}`;
  }

  static sessionRoom(sessionId: string): RealtimeRoomScope {
    return `session:${sessionId}`;
  }

  static postRoom(postId: string): RealtimeRoomScope {
    return `post:${postId}`;
  }

  static reelRoom(reelId: string): RealtimeRoomScope {
    return `reel:${reelId}`;
  }

  static groupRoom(groupId: string): RealtimeRoomScope {
    return `group:${groupId}`;
  }

  static groupModsRoom(groupId: string): RealtimeRoomScope {
    return `group:${groupId}:mods`;
  }

  async publishAfterCommit<TType extends RealtimeEventType, TPayload>(
    tx: DbExecutor | undefined,
    target: RealtimeTarget,
    event: DomainEventInput<TType, TPayload>,
  ): Promise<RealtimeEventEnvelope<TType, TPayload>> {
    const dedupedRooms = Array.from(new Set(target.rooms));
    const envelope: RealtimeEventEnvelope<TType, TPayload> = {
      eventId: `evt_${crypto.randomUUID()}`,
      type: event.type,
      version: REALTIME_PROTOCOL_VERSION,
      occurredAt: new Date().toISOString(),
      entityId: event.entityId,
      actorId: event.actorId ?? null,
      payload: event.payload,
    };

    if (dedupedRooms.length === 0) {
      return envelope;
    }

    await this.db.runAfterCommit(tx, async () => {
      try {
        await this.pubsub.publish({
          target: { rooms: dedupedRooms },
          envelope,
        });
      } catch (err) {
        this.telemetry?.recordProcessingError('afterCommitError');
        throw err;
      }
    });

    return envelope;
  }

  async disconnectSessionAfterCommit(
    tx: DbExecutor | undefined,
    command: SessionDisconnectCommand,
  ): Promise<void> {
    await this.db.runAfterCommit(tx, async () => {
      await this.pubsub.publishSessionDisconnect(command);
    });
  }

  async disconnectSession(
    tx: DbExecutor | undefined,
    sessionId: string,
    reason: string,
  ): Promise<void> {
    await this.disconnectSessionAfterCommit(tx, {
      scope: 'session',
      sessionId,
      reason,
    });
  }

  async disconnectUser(
    tx: DbExecutor | undefined,
    userId: string,
    reason: string,
    exceptSessionId?: string,
  ): Promise<void> {
    await this.disconnectSessionAfterCommit(tx, {
      scope: 'user',
      userId,
      exceptSessionId,
      reason,
    });
  }

  async evictRoomsAfterCommit(
    tx: DbExecutor | undefined,
    command: RoomEvictionCommand,
  ): Promise<void> {
    await this.db.runAfterCommit(tx, async () => {
      await this.pubsub.publishRoomEviction(command);
    });
  }
}
