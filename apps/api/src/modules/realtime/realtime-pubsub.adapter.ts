import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import { RealtimeEventEnvelope, RealtimeEventType, RealtimeRoomScope } from '@yamna/shared';
import { RealtimeTelemetryService } from './realtime-telemetry.service';

export interface RealtimeTarget {
  rooms: RealtimeRoomScope[];
}

export interface RealtimePubSubMessage {
  target: RealtimeTarget;
  envelope: RealtimeEventEnvelope<RealtimeEventType, unknown>;
}

export interface SessionDisconnectCommand {
  scope: 'session' | 'user';
  sessionId?: string;
  userId?: string;
  exceptSessionId?: string;
  reason: string;
}

export type RoomEvictionCommand =
  | { kind: 'bilateral_block'; userAId: string; userBId: string }
  | { kind: 'unfriend'; userAId: string; userBId: string }
  | { kind: 'group_member_revoked'; groupId: string; userId: string; rooms: ('group' | 'mods')[]; reason: string }
  | { kind: 'post_removed'; postId: string; reason: 'DELETED' | 'MODERATED'; targetType?: 'post' | 'reel' }
  | { kind: 'reel_audience_changed'; reelId: string };

export type RealtimeMessageHandler = (message: RealtimePubSubMessage) => void | Promise<void>;
export type SessionDisconnectHandler = (command: SessionDisconnectCommand) => void | Promise<void>;
export type RoomEvictionHandler = (command: RoomEvictionCommand) => void | Promise<void>;

/**
 * Transport-agnostic pub/sub boundary for real-time fan-out.
 * Stage 1 uses `InProcessPubSubAdapter` (zero Redis). Future multi-replica stages
 * can swap in PostgreSQL LISTEN/NOTIFY behind this exact interface.
 */
export interface RealtimePubSubAdapter {
  publish(message: RealtimePubSubMessage): Promise<void>;
  subscribe(handler: RealtimeMessageHandler): () => void;
  publishSessionDisconnect(command: SessionDisconnectCommand): Promise<void>;
  subscribeSessionDisconnect(handler: SessionDisconnectHandler): () => void;
  publishRoomEviction(command: RoomEvictionCommand): Promise<void>;
  subscribeRoomEviction(handler: RoomEvictionHandler): () => void;
  close(): Promise<void>;
}

export const REALTIME_PUBSUB_ADAPTER = Symbol('REALTIME_PUBSUB_ADAPTER');

@Injectable()
export class InProcessPubSubAdapter implements RealtimePubSubAdapter, OnModuleDestroy {
  private readonly messageHandlers = new Set<RealtimeMessageHandler>();
  private readonly disconnectHandlers = new Set<SessionDisconnectHandler>();
  private readonly evictionHandlers = new Set<RoomEvictionHandler>();
  private closed = false;

  constructor(
    @Optional()
    @Inject(RealtimeTelemetryService)
    private readonly telemetry?: RealtimeTelemetryService,
  ) {
    this.telemetry?.registerPubSubInspector(() => ({
      adapter: 'memory',
      status: {
        mode: 'in_process',
        closed: this.closed,
        messageSubscribers: this.messageHandlers.size,
      },
    }));
  }

  async publish(message: RealtimePubSubMessage): Promise<void> {
    if (this.closed || this.messageHandlers.size === 0) return;
    this.telemetry?.recordEventPublished();
    for (const handler of Array.from(this.messageHandlers)) {
      try {
        await handler(message);
      } catch (err) {
        this.telemetry?.recordDeliveryFailure('pubsubPublish');
        if (process.env.NODE_ENV !== 'test') {
          console.error('[YAMNA_REALTIME_PUBSUB_ERROR]', err);
        }
      }
    }
  }

  subscribe(handler: RealtimeMessageHandler): () => void {
    this.messageHandlers.add(handler);
    return () => {
      this.messageHandlers.delete(handler);
    };
  }

  async publishSessionDisconnect(command: SessionDisconnectCommand): Promise<void> {
    if (this.closed || this.disconnectHandlers.size === 0) return;
    for (const handler of Array.from(this.disconnectHandlers)) {
      try {
        await handler(command);
      } catch (err) {
        if (process.env.NODE_ENV !== 'test') {
          console.error('[YAMNA_REALTIME_DISCONNECT_ERROR]', err);
        }
      }
    }
  }

  subscribeSessionDisconnect(handler: SessionDisconnectHandler): () => void {
    this.disconnectHandlers.add(handler);
    return () => {
      this.disconnectHandlers.delete(handler);
    };
  }

  async publishRoomEviction(command: RoomEvictionCommand): Promise<void> {
    if (this.closed || this.evictionHandlers.size === 0) return;
    for (const handler of Array.from(this.evictionHandlers)) {
      try {
        await handler(command);
      } catch (err) {
        if (process.env.NODE_ENV !== 'test') {
          console.error('[YAMNA_REALTIME_EVICTION_ERROR]', err);
        }
      }
    }
  }

  subscribeRoomEviction(handler: RoomEvictionHandler): () => void {
    this.evictionHandlers.add(handler);
    return () => {
      this.evictionHandlers.delete(handler);
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    this.messageHandlers.clear();
    this.disconnectHandlers.clear();
    this.evictionHandlers.clear();
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }
}
