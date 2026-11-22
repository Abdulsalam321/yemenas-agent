import { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { RealtimeEventEnvelope, RealtimeRoomScope } from '@yamna/shared';
import crypto from 'crypto';
import { Client } from 'pg';
import { DatabaseService } from '../../kernel/database.service';
import {
  RealtimeMessageHandler,
  RealtimePubSubAdapter,
  RealtimePubSubMessage,
  RoomEvictionCommand,
  RoomEvictionHandler,
  SessionDisconnectCommand,
  SessionDisconnectHandler,
} from './realtime-pubsub.adapter';
import { RealtimeTelemetryService } from './realtime-telemetry.service';

/**
 * Conservative UTF-8 byte ceiling below PostgreSQL's documented 8000-byte NOTIFY limit.
 */
export const PG_NOTIFY_MAX_BYTES = 7_500;

export interface PgNotificationEvent {
  channel: string;
  payload?: string;
}

export interface PgListenClientLike {
  connect(): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<unknown>;
  end(): Promise<void>;
  on(event: 'notification', listener: (msg: PgNotificationEvent) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  on(event: 'end', listener: () => void): unknown;
  removeAllListeners(): unknown;
}

export interface PgListenNotifyAdapterOptions {
  connectionString: string;
  channel: string;
  db: Pick<DatabaseService, 'query'>;
  telemetry?: RealtimeTelemetryService;
  instanceId?: string;
  clientFactory?: (connectionString: string) => PgListenClientLike;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  silentLogs?: boolean;
  onNotificationGap?: (info: { origin: string; expectedSeq: number; receivedSeq: number; missed: number }) => void;
}

type WireFrame =
  | {
      origin: string;
      seq: number;
      kind: 'msg';
      data: RealtimePubSubMessage;
    }
  | {
      origin: string;
      seq: number;
      kind: 'disc';
      data: SessionDisconnectCommand;
    }
  | {
      origin: string;
      seq: number;
      kind: 'evict';
      data: RoomEvictionCommand;
    };

const PG_CHANNEL_IDENT = /^[a-z_][a-z0-9_]{0,62}$/;
const MAX_TRACKED_ORIGINS = 128;

/**
 * Stage 2 Multi-Replica Pub/Sub Adapter powered exclusively by native PostgreSQL LISTEN/NOTIFY
 * using the existing `pg@8.13.1` dependency (zero Redis).
 *
 * Design Guarantees:
 *  - Transactionally safe post-commit fan-out (invoked strictly via DomainEventBus.runAfterCommit).
 *  - Every NOTIFY payload is strictly bounded under `PG_NOTIFY_MAX_BYTES` (7,500 UTF-8 bytes < 8 KB):
 *      * Large `target.rooms` arrays are automatically split into multi-frame chunks (preserving `eventId`).
 *      * Oversized event payloads (e.g., long Arabic post edits) are safely compacted into cache-hint payloads
 *        so PostgreSQL NEVER rejects a notification for exceeding 8 KB.
 *  - Local fast-path delivery on the originating replica + `origin` filtering to eliminate echo duplicates.
 *  - Per-origin monotonic sequence numbers (`seq`) detect cross-node notification loss/gaps.
 *  - Dedicated listener `pg.Client` automatically reconnects with exponential backoff on outage/disconnect
 *    and tears down cleanly on `close()` / `onModuleDestroy()`.
 */
export class PgListenNotifyAdapter implements RealtimePubSubAdapter, OnModuleInit, OnModuleDestroy {
  public readonly instanceId: string;
  private readonly connectionString: string;
  private readonly channel: string;
  private readonly db: Pick<DatabaseService, 'query'>;
  private readonly telemetry?: RealtimeTelemetryService;
  private readonly clientFactory: (connectionString: string) => PgListenClientLike;
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly silentLogs: boolean;
  private readonly onNotificationGap?: PgListenNotifyAdapterOptions['onNotificationGap'];

  private readonly messageHandlers = new Set<RealtimeMessageHandler>();
  private readonly disconnectHandlers = new Set<SessionDisconnectHandler>();
  private readonly evictionHandlers = new Set<RoomEvictionHandler>();
  private readonly lastSeqByOrigin = new Map<string, number>();

  private listenClient: PgListenClientLike | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private outgoingSeq = 0;
  private connected = false;
  private closed = false;
  private connectInFlight = false;

  constructor(options: PgListenNotifyAdapterOptions) {
    if (!PG_CHANNEL_IDENT.test(options.channel)) {
      throw new Error(`Invalid PostgreSQL LISTEN channel identifier: ${options.channel}`);
    }
    this.instanceId = options.instanceId ?? `inst_${crypto.randomBytes(6).toString('hex')}`;
    this.connectionString = options.connectionString;
    this.channel = options.channel;
    this.db = options.db;
    this.telemetry = options.telemetry;
    this.clientFactory =
      options.clientFactory ??
      ((cs) => new Client({ connectionString: cs }) as unknown as PgListenClientLike);
    this.reconnectBaseDelayMs = Math.max(10, options.reconnectBaseDelayMs ?? 500);
    this.reconnectMaxDelayMs = Math.max(this.reconnectBaseDelayMs, options.reconnectMaxDelayMs ?? 15_000);
    this.silentLogs = options.silentLogs ?? process.env.NODE_ENV === 'test';
    this.onNotificationGap = options.onNotificationGap;

    this.telemetry?.registerPubSubInspector(() => ({
      adapter: 'pg_notify',
      status: this.getStatus(),
    }));
  }

  async onModuleInit(): Promise<void> {
    await this.startListener();
  }

  async startListener(): Promise<void> {
    if (this.closed || this.connected || this.connectInFlight) return;
    this.connectInFlight = true;

    const client = this.clientFactory(this.connectionString);
    try {
      await client.connect();
      if (this.closed) {
        await client.end().catch(() => undefined);
        return;
      }

      client.on('notification', (msg) => {
        if (msg.channel === this.channel && typeof msg.payload === 'string') {
          void this.handleIncomingNotification(msg.payload);
        }
      });

      client.on('error', (err) => {
        this.telemetry?.recordDeliveryFailure('pgNotify');
        if (!this.silentLogs) {
          console.error('[YAMNA_PG_NOTIFY_LISTENER_ERROR]', err.message);
        }
        this.handleListenerLost(client);
      });

      client.on('end', () => {
        this.handleListenerLost(client);
      });

      await client.query(`LISTEN ${this.channel}`);
      this.listenClient = client;
      this.connected = true;
      this.reconnectAttempts = 0;
    } catch (err) {
      this.telemetry?.recordDeliveryFailure('pgNotify');
      if (!this.silentLogs) {
        console.error('[YAMNA_PG_NOTIFY_CONNECT_ERROR]', err);
      }
      try {
        client.removeAllListeners();
        await client.end();
      } catch {
        // ignore cleanup error
      }
      this.scheduleReconnect();
    } finally {
      this.connectInFlight = false;
    }
  }

  private handleListenerLost(client: PgListenClientLike): void {
    if (this.listenClient === client) {
      this.listenClient = null;
      this.connected = false;
    }
    try {
      client.removeAllListeners();
    } catch {
      // ignore
    }
    if (!this.closed) {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    const expDelay = Math.min(
      this.reconnectMaxDelayMs,
      this.reconnectBaseDelayMs * Math.pow(2, Math.min(this.reconnectAttempts, 6)),
    );
    const jitter = Math.floor(expDelay * 0.2 * Math.random());
    this.reconnectAttempts += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closed) {
        void this.startListener();
      }
    }, expDelay + jitter);
    this.reconnectTimer.unref?.();
  }

  getStatus(): Record<string, unknown> {
    return {
      instanceId: this.instanceId,
      channel: this.channel,
      connected: this.connected,
      closed: this.closed,
      reconnectAttempts: this.reconnectAttempts,
      outgoingSeq: this.outgoingSeq,
      trackedPeerOrigins: this.lastSeqByOrigin.size,
      maxPayloadBytes: PG_NOTIFY_MAX_BYTES,
    };
  }

  /**
   * Encodes a pub/sub message into one or more UTF-8 JSON frames guaranteed strictly <= PG_NOTIFY_MAX_BYTES.
   * Public for deterministic verification tests.
   */
  encodeMessageFrames(message: RealtimePubSubMessage): string[] {
    const baseEnvelope = this.ensureCompactEnvelope(message.envelope);
    const rooms = Array.from(new Set(message.target.rooms));
    if (rooms.length === 0) return [];

    // Try single frame first
    const singleSeq = this.outgoingSeq + 1;
    const singleCandidate = JSON.stringify({
      origin: this.instanceId,
      seq: singleSeq,
      kind: 'msg',
      data: { target: { rooms }, envelope: baseEnvelope },
    } satisfies WireFrame);

    if (Buffer.byteLength(singleCandidate, 'utf8') <= PG_NOTIFY_MAX_BYTES) {
      this.outgoingSeq = singleSeq;
      return [singleCandidate];
    }

    // Chunk rooms across multiple frames while keeping each frame strictly <= PG_NOTIFY_MAX_BYTES
    const frames: string[] = [];
    let batch: RealtimeRoomScope[] = [];

    const flushBatch = () => {
      if (batch.length === 0) return;
      this.outgoingSeq += 1;
      const frame = JSON.stringify({
        origin: this.instanceId,
        seq: this.outgoingSeq,
        kind: 'msg',
        data: { target: { rooms: batch }, envelope: baseEnvelope },
      } satisfies WireFrame);
      frames.push(frame);
      batch = [];
    };

    for (const room of rooms) {
      const nextBatch = [...batch, room];
      const probe = JSON.stringify({
        origin: this.instanceId,
        seq: this.outgoingSeq + 1,
        kind: 'msg',
        data: { target: { rooms: nextBatch }, envelope: baseEnvelope },
      } satisfies WireFrame);

      if (Buffer.byteLength(probe, 'utf8') > PG_NOTIFY_MAX_BYTES && batch.length > 0) {
        flushBatch();
        batch = [room];
      } else {
        batch = nextBatch;
      }
    }
    flushBatch();

    return frames;
  }

  private ensureCompactEnvelope(
    envelope: RealtimeEventEnvelope<any, any>,
  ): RealtimeEventEnvelope<any, any> {
    const probe = JSON.stringify({
      origin: this.instanceId,
      seq: this.outgoingSeq + 1,
      kind: 'msg',
      data: { target: { rooms: ['group:000000000000000000:mods'] }, envelope },
    });
    if (Buffer.byteLength(probe, 'utf8') <= PG_NOTIFY_MAX_BYTES - 512) {
      return envelope;
    }

    // Oversized payload (e.g., long multi-byte Arabic text): compact to safe metadata hint < 7500 B
    this.telemetry?.recordDeliveryFailure('payloadCompaction');
    const rawPayload =
      envelope.payload && typeof envelope.payload === 'object'
        ? (envelope.payload as Record<string, unknown>)
        : {};

    const compactPayload: Record<string, unknown> = { __compacted: true };
    for (const key of [
      'postId',
      'commentId',
      'groupId',
      'userId',
      'authorId',
      'authorUsername',
      'audience',
      'newAudience',
      'isEdited',
      'updatedAt',
      'deletedAt',
      'targetType',
      'targetId',
      'reactionsCount',
      'reactionBreakdown',
      'action',
      'actorId',
      'reactionType',
      'status',
      'reason',
      'scope',
      'membershipStatus',
      'memberRole',
    ]) {
      if (key in rawPayload) {
        compactPayload[key] = rawPayload[key];
      }
    }

    return {
      ...envelope,
      payload: compactPayload,
    };
  }

  private async emitPgNotify(serializedFrame: string): Promise<void> {
    if (Buffer.byteLength(serializedFrame, 'utf8') > PG_NOTIFY_MAX_BYTES) {
      this.telemetry?.recordDeliveryFailure('pgNotify');
      return;
    }
    try {
      await this.db.query(`SELECT pg_notify($1, $2)`, [this.channel, serializedFrame]);
    } catch (err) {
      this.telemetry?.recordDeliveryFailure('pgNotify');
      if (!this.silentLogs) {
        console.error('[YAMNA_PG_NOTIFY_PUBLISH_ERROR]', err);
      }
    }
  }

  async publish(message: RealtimePubSubMessage): Promise<void> {
    if (this.closed) return;
    this.telemetry?.recordEventPublished();

    // 1. Dispatch locally immediately (low latency + deterministic ordering on originating replica)
    await this.dispatchLocalMessage(message);

    // 2. Broadcast compact <8KB frame(s) to peer replicas via PostgreSQL pg_notify
    const frames = this.encodeMessageFrames(message);
    for (const frame of frames) {
      await this.emitPgNotify(frame);
    }
  }

  async publishSessionDisconnect(command: SessionDisconnectCommand): Promise<void> {
    if (this.closed) return;
    await this.dispatchLocalDisconnect(command);
    this.outgoingSeq += 1;
    const frame = JSON.stringify({
      origin: this.instanceId,
      seq: this.outgoingSeq,
      kind: 'disc',
      data: command,
    } satisfies WireFrame);
    await this.emitPgNotify(frame);
  }

  async publishRoomEviction(command: RoomEvictionCommand): Promise<void> {
    if (this.closed) return;
    await this.dispatchLocalEviction(command);
    this.outgoingSeq += 1;
    const frame = JSON.stringify({
      origin: this.instanceId,
      seq: this.outgoingSeq,
      kind: 'evict',
      data: command,
    } satisfies WireFrame);
    await this.emitPgNotify(frame);
  }

  private async handleIncomingNotification(rawPayload: string): Promise<void> {
    if (this.closed) return;
    let frame: WireFrame;
    try {
      frame = JSON.parse(rawPayload) as WireFrame;
    } catch {
      this.telemetry?.recordDeliveryFailure('pgNotify');
      return;
    }

    if (!frame || typeof frame !== 'object' || typeof frame.origin !== 'string') {
      return;
    }

    // Ignore our own PostgreSQL NOTIFY echo (already dispatched locally on publish)
    if (frame.origin === this.instanceId) {
      return;
    }

    this.telemetry?.recordCrossNodeEventReceived();

    // Monotonic sequence gap detection per remote replica origin
    if (typeof frame.seq === 'number' && Number.isInteger(frame.seq) && frame.seq > 0) {
      const prevSeq = this.lastSeqByOrigin.get(frame.origin);
      if (prevSeq !== undefined && frame.seq > prevSeq + 1) {
        const missed = frame.seq - prevSeq - 1;
        this.telemetry?.recordDeliveryFailure('sequenceGap');
        this.onNotificationGap?.({
          origin: frame.origin,
          expectedSeq: prevSeq + 1,
          receivedSeq: frame.seq,
          missed,
        });
      }
      this.lastSeqByOrigin.set(frame.origin, frame.seq);
      if (this.lastSeqByOrigin.size > MAX_TRACKED_ORIGINS) {
        const oldest = this.lastSeqByOrigin.keys().next().value;
        if (oldest !== undefined) this.lastSeqByOrigin.delete(oldest);
      }
    }

    if (frame.kind === 'msg') {
      await this.dispatchLocalMessage(frame.data);
    } else if (frame.kind === 'disc') {
      await this.dispatchLocalDisconnect(frame.data);
    } else if (frame.kind === 'evict') {
      await this.dispatchLocalEviction(frame.data);
    }
  }

  private async dispatchLocalMessage(message: RealtimePubSubMessage): Promise<void> {
    for (const handler of Array.from(this.messageHandlers)) {
      try {
        await handler(message);
      } catch (err) {
        this.telemetry?.recordDeliveryFailure('pubsubPublish');
        if (!this.silentLogs) {
          console.error('[YAMNA_REALTIME_PUBSUB_ERROR]', err);
        }
      }
    }
  }

  private async dispatchLocalDisconnect(command: SessionDisconnectCommand): Promise<void> {
    for (const handler of Array.from(this.disconnectHandlers)) {
      try {
        await handler(command);
      } catch (err) {
        this.telemetry?.recordDeliveryFailure('pubsubPublish');
        if (!this.silentLogs) {
          console.error('[YAMNA_REALTIME_DISCONNECT_ERROR]', err);
        }
      }
    }
  }

  private async dispatchLocalEviction(command: RoomEvictionCommand): Promise<void> {
    for (const handler of Array.from(this.evictionHandlers)) {
      try {
        await handler(command);
      } catch (err) {
        this.telemetry?.recordDeliveryFailure('pubsubPublish');
        if (!this.silentLogs) {
          console.error('[YAMNA_REALTIME_EVICTION_ERROR]', err);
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

  subscribeSessionDisconnect(handler: SessionDisconnectHandler): () => void {
    this.disconnectHandlers.add(handler);
    return () => {
      this.disconnectHandlers.delete(handler);
    };
  }

  subscribeRoomEviction(handler: RoomEvictionHandler): () => void {
    this.evictionHandlers.add(handler);
    return () => {
      this.evictionHandlers.delete(handler);
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    this.connected = false;

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const client = this.listenClient;
    this.listenClient = null;
    if (client) {
      try {
        client.removeAllListeners();
        await client.query(`UNLISTEN ${this.channel}`).catch(() => undefined);
        await client.end();
      } catch {
        // Ignore shutdown errors
      }
    }

    this.messageHandlers.clear();
    this.disconnectHandlers.clear();
    this.evictionHandlers.clear();
    this.lastSeqByOrigin.clear();
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }
}
