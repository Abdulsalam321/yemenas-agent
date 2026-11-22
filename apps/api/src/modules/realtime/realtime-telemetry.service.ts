import { Injectable } from '@nestjs/common';

export interface RoomSizeMetrics {
  totalRooms: number;
  totalSubscriptions: number;
  maxRoomSize: number;
  byScope: {
    user: number;
    session: number;
    post: number;
    reel: number;
    group: number;
    groupMods: number;
    other: number;
  };
}

export interface LatencyDistribution {
  samples: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  avg: number;
}

export interface RealtimeTelemetrySnapshot {
  capturedAt: string;
  uptimeSeconds: number;
  activeSockets: number;
  rooms: RoomSizeMetrics;
  fanOutLatencyMs: LatencyDistribution;
  reconnections: {
    totalHandshakes: number;
    detectedReconnects: number;
    reconnectsLastMinute: number;
    reconnectRatePct: number;
  };
  deliveryFailures: {
    total: number;
    pubsubPublishErrors: number;
    pgNotifyErrors: number;
    socketEmitErrors: number;
    notificationSequenceGaps: number;
    oversizedPayloadCompactions: number;
  };
  eventProcessingErrors: {
    total: number;
    handshakeRejections: number;
    roomJoinDenials: number;
    handlerExceptions: number;
    afterCommitErrors: number;
  };
  throughput: {
    eventsPublishedTotal: number;
    eventsDeliveredTotal: number;
    eventsPerSecond1m: number;
    crossNodeEventsReceived: number;
  };
  pubsub: {
    adapter: 'memory' | 'pg_notify';
    status: Record<string, unknown>;
  };
  redisDecisionGate: {
    recommended: boolean;
    thresholds: {
      maxReplicasWithoutRedis: number;
      maxConcurrentSocketsWithoutRedis: number;
      maxCrossNodeEventsPerSecWithoutRedis: number;
    };
    observed: {
      activeSockets: number;
      eventsPerSecond1m: number;
    };
    reasons: string[];
  };
}

const MAX_LATENCY_SAMPLES = 1_000;
const ROLLING_WINDOW_MS = 60_000;
const RECONNECT_WINDOW_MS = 120_000;
const MAX_RECENT_DISCONNECT_TRACKING = 10_000;

function computePercentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

/**
 * Bounded, zero-dependency SRE telemetry collector for YAMNA Real-Time Infrastructure (P4).
 *
 * Guarantees O(1) memory upper bounds via fixed circular buffers and rolling-window pruning.
 */
@Injectable()
export class RealtimeTelemetryService {
  private readonly startedAtMs = Date.now();

  // Bounded circular buffer for fan-out latency samples (ms)
  private readonly latencyRing = new Array<number>(MAX_LATENCY_SAMPLES);
  private latencyCount = 0;
  private latencyCursor = 0;

  // Rolling 60s event timestamps (bounded)
  private readonly eventTimestampsMs: number[] = [];
  private readonly reconnectTimestampsMs: number[] = [];

  // Tracks recent disconnects per userId to detect reconnects even without client hints
  private readonly recentDisconnectByUser = new Map<string, number>();

  private activeSockets = 0;
  private totalHandshakes = 0;
  private detectedReconnects = 0;

  private eventsPublishedTotal = 0;
  private eventsDeliveredTotal = 0;
  private crossNodeEventsReceived = 0;

  private pubsubPublishErrors = 0;
  private pgNotifyErrors = 0;
  private socketEmitErrors = 0;
  private notificationSequenceGaps = 0;
  private oversizedPayloadCompactions = 0;

  private handshakeRejections = 0;
  private roomJoinDenials = 0;
  private handlerExceptions = 0;
  private afterCommitErrors = 0;

  private roomInspector: (() => RoomSizeMetrics) | null = null;
  private socketCountInspector: (() => number) | null = null;
  private pubsubStatusInspector: (() => { adapter: 'memory' | 'pg_notify'; status: Record<string, unknown> }) | null =
    null;

  registerGatewayInspectors(inspectors: {
    getActiveSockets: () => number;
    getRoomMetrics: () => RoomSizeMetrics;
  }): void {
    this.socketCountInspector = inspectors.getActiveSockets;
    this.roomInspector = inspectors.getRoomMetrics;
  }

  registerPubSubInspector(
    inspector: () => { adapter: 'memory' | 'pg_notify'; status: Record<string, unknown> },
  ): void {
    this.pubsubStatusInspector = inspector;
  }

  recordSocketConnected(userId: string, clientDeclaredReconnect = false): void {
    this.activeSockets += 1;
    this.totalHandshakes += 1;
    const now = Date.now();
    const lastDisc = this.recentDisconnectByUser.get(userId);
    const isReconnect =
      clientDeclaredReconnect || (lastDisc !== undefined && now - lastDisc <= RECONNECT_WINDOW_MS);

    if (isReconnect) {
      this.detectedReconnects += 1;
      this.reconnectTimestampsMs.push(now);
      this.pruneRolling(this.reconnectTimestampsMs, now);
    }
    if (lastDisc !== undefined) {
      this.recentDisconnectByUser.delete(userId);
    }
  }

  recordSocketDisconnected(userId?: string): void {
    this.activeSockets = Math.max(0, this.activeSockets - 1);
    if (userId) {
      const now = Date.now();
      this.recentDisconnectByUser.set(userId, now);
      if (this.recentDisconnectByUser.size > MAX_RECENT_DISCONNECT_TRACKING) {
        const oldestKey = this.recentDisconnectByUser.keys().next().value;
        if (oldestKey !== undefined) {
          this.recentDisconnectByUser.delete(oldestKey);
        }
      }
    }
  }

  recordEventPublished(): void {
    this.eventsPublishedTotal += 1;
    const now = Date.now();
    this.eventTimestampsMs.push(now);
    this.pruneRolling(this.eventTimestampsMs, now);
  }

  recordEventFanOut(latencyMs: number, deliveredRecipients = 1): void {
    const safeLatency = Number.isFinite(latencyMs) && latencyMs >= 0 ? latencyMs : 0;
    this.latencyRing[this.latencyCursor] = safeLatency;
    this.latencyCursor = (this.latencyCursor + 1) % MAX_LATENCY_SAMPLES;
    if (this.latencyCount < MAX_LATENCY_SAMPLES) {
      this.latencyCount += 1;
    }
    this.eventsDeliveredTotal += Math.max(0, deliveredRecipients);
  }

  recordCrossNodeEventReceived(): void {
    this.crossNodeEventsReceived += 1;
  }

  recordDeliveryFailure(
    kind: 'pubsubPublish' | 'pgNotify' | 'socketEmit' | 'sequenceGap' | 'payloadCompaction',
  ): void {
    switch (kind) {
      case 'pubsubPublish':
        this.pubsubPublishErrors += 1;
        break;
      case 'pgNotify':
        this.pgNotifyErrors += 1;
        break;
      case 'socketEmit':
        this.socketEmitErrors += 1;
        break;
      case 'sequenceGap':
        this.notificationSequenceGaps += 1;
        break;
      case 'payloadCompaction':
        this.oversizedPayloadCompactions += 1;
        break;
    }
  }

  recordProcessingError(
    kind: 'handshakeRejection' | 'roomJoinDenial' | 'handlerException' | 'afterCommitError',
  ): void {
    switch (kind) {
      case 'handshakeRejection':
        this.handshakeRejections += 1;
        break;
      case 'roomJoinDenial':
        this.roomJoinDenials += 1;
        break;
      case 'handlerException':
        this.handlerExceptions += 1;
        break;
      case 'afterCommitError':
        this.afterCommitErrors += 1;
        break;
    }
  }

  private pruneRolling(arr: number[], nowMs: number): void {
    const cutoff = nowMs - ROLLING_WINDOW_MS;
    let drop = 0;
    while (drop < arr.length && arr[drop] < cutoff) {
      drop += 1;
    }
    if (drop > 0) {
      arr.splice(0, drop);
    }
    // Hard cap to prevent memory growth under synthetic bursts
    if (arr.length > 50_000) {
      arr.splice(0, arr.length - 50_000);
    }
  }

  private computeLatencyDistribution(): LatencyDistribution {
    if (this.latencyCount === 0) {
      return { samples: 0, p50: 0, p95: 0, p99: 0, max: 0, avg: 0 };
    }
    const active = this.latencyRing.slice(0, this.latencyCount);
    const sum = active.reduce((acc, v) => acc + v, 0);
    const sorted = active.slice().sort((a, b) => a - b);
    return {
      samples: sorted.length,
      p50: computePercentile(sorted, 50),
      p95: computePercentile(sorted, 95),
      p99: computePercentile(sorted, 99),
      max: Number(sorted[sorted.length - 1].toFixed(2)),
      avg: Number((sum / sorted.length).toFixed(2)),
    };
  }

  getSnapshot(): RealtimeTelemetrySnapshot {
    const now = Date.now();
    this.pruneRolling(this.eventTimestampsMs, now);
    this.pruneRolling(this.reconnectTimestampsMs, now);

    const liveActiveSockets = this.socketCountInspector
      ? this.socketCountInspector()
      : this.activeSockets;

    const rooms: RoomSizeMetrics = this.roomInspector
      ? this.roomInspector()
      : {
          totalRooms: 0,
          totalSubscriptions: 0,
          maxRoomSize: 0,
          byScope: { user: 0, session: 0, post: 0, reel: 0, group: 0, groupMods: 0, other: 0 },
        };

    const pubsubInfo = this.pubsubStatusInspector
      ? this.pubsubStatusInspector()
      : { adapter: 'memory' as const, status: { mode: 'in_process' } };

    const eventsPerSecond1m = Number((this.eventTimestampsMs.length / 60).toFixed(2));
    const reconnectRatePct =
      this.totalHandshakes > 0
        ? Number(((this.detectedReconnects / this.totalHandshakes) * 100).toFixed(2))
        : 0;

    const deliveryFailureTotal =
      this.pubsubPublishErrors +
      this.pgNotifyErrors +
      this.socketEmitErrors +
      this.notificationSequenceGaps;

    const processingErrorTotal =
      this.handshakeRejections +
      this.roomJoinDenials +
      this.handlerExceptions +
      this.afterCommitErrors;

    const redisReasons: string[] = [];
    if (liveActiveSockets > 15_000) {
      redisReasons.push(`Active sockets (${liveActiveSockets}) exceeded 15,000 threshold.`);
    }
    if (eventsPerSecond1m > 1_500) {
      redisReasons.push(`Sustained event rate (${eventsPerSecond1m}/s) exceeded 1,500/s threshold.`);
    }

    return {
      capturedAt: new Date(now).toISOString(),
      uptimeSeconds: Math.floor((now - this.startedAtMs) / 1000),
      activeSockets: liveActiveSockets,
      rooms,
      fanOutLatencyMs: this.computeLatencyDistribution(),
      reconnections: {
        totalHandshakes: this.totalHandshakes,
        detectedReconnects: this.detectedReconnects,
        reconnectsLastMinute: this.reconnectTimestampsMs.length,
        reconnectRatePct,
      },
      deliveryFailures: {
        total: deliveryFailureTotal,
        pubsubPublishErrors: this.pubsubPublishErrors,
        pgNotifyErrors: this.pgNotifyErrors,
        socketEmitErrors: this.socketEmitErrors,
        notificationSequenceGaps: this.notificationSequenceGaps,
        oversizedPayloadCompactions: this.oversizedPayloadCompactions,
      },
      eventProcessingErrors: {
        total: processingErrorTotal,
        handshakeRejections: this.handshakeRejections,
        roomJoinDenials: this.roomJoinDenials,
        handlerExceptions: this.handlerExceptions,
        afterCommitErrors: this.afterCommitErrors,
      },
      throughput: {
        eventsPublishedTotal: this.eventsPublishedTotal,
        eventsDeliveredTotal: this.eventsDeliveredTotal,
        eventsPerSecond1m,
        crossNodeEventsReceived: this.crossNodeEventsReceived,
      },
      pubsub: pubsubInfo,
      redisDecisionGate: {
        recommended: redisReasons.length > 0,
        thresholds: {
          maxReplicasWithoutRedis: 4,
          maxConcurrentSocketsWithoutRedis: 15_000,
          maxCrossNodeEventsPerSecWithoutRedis: 1_500,
        },
        observed: {
          activeSockets: liveActiveSockets,
          eventsPerSecond1m,
        },
        reasons:
          redisReasons.length > 0
            ? redisReasons
            : ['All measured thresholds remain well within Stage 1/Stage 2 non-Redis operating envelope.'],
      },
    };
  }
}
