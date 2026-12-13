import { Inject, Injectable, OnModuleDestroy, Optional, UseFilters } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import {
  PresenceStatus,
  REALTIME_ENVELOPE_EVENT,
  REALTIME_EVENT_TYPES,
  REALTIME_NAMESPACE,
  REALTIME_PROTOCOL_VERSION,
  RealtimeAckResponse,
  RealtimeCachePurgePayload,
  RealtimeDmDeliveredCommand,
  RealtimeDmDeliveredPayload,
  RealtimeDmTypingPayload,
  RealtimeEventEnvelope,
  RealtimeGroupMembershipUpdatedPayload,
  RealtimeMessagingCachePurgePayload,
  RealtimePostRemovedPayload,
  RealtimePresenceChangedPayload,
  RealtimeReactionUpdatedPayload,
  RealtimeRoomJoinRequest,
  RealtimeRoomLeaveRequest,
  RealtimeSessionRevokedPayload,
} from '@yamna/shared';
import crypto from 'crypto';
import { performance } from 'perf_hooks';
import { Namespace, Socket } from 'socket.io';
import { CryptoService } from '../../kernel/crypto.service';
import { DatabaseService } from '../../kernel/database.service';
import { AppError, GlobalExceptionFilter, toStructuredErrorPayload } from '../../kernel/errors';
import { AuthContext } from '../../kernel/request-context';
import { PostAudience, RebacService } from '../authorization/rebac.service';
import { SessionAuthenticatorService } from '../authorization/session-authenticator.service';
import { CallSignalKind, CallingService } from '../calling/calling.service';
import { DomainEventBus } from './domain-event-bus.service';
import { PresenceRegistryService } from './presence-registry.service';
import {
  InProcessPubSubAdapter,
  RealtimePubSubAdapter,
  RealtimePubSubMessage,
  RoomEvictionCommand,
  SessionDisconnectCommand,
} from './realtime-pubsub.adapter';
import { RealtimeTelemetryService, RoomSizeMetrics } from './realtime-telemetry.service';

interface AuthenticatedSocketData {
  auth?: AuthContext;
  expMs?: number | null;
  reconnectAttempt?: number;
}

type YamnaSocket = Socket<
  Record<string, (...args: unknown[]) => void>,
  Record<string, (...args: unknown[]) => void>,
  Record<string, unknown>,
  AuthenticatedSocketData
>;

const TYPING_THROTTLE_MS = 400;
const TYPING_STOP_THROTTLE_MS = 150;
const MAX_TYPING_PEERS_PER_SOCKET = 200;
const REACTION_COALESCE_WINDOW_MS = 300;
const USER_ID_PATTERN = /^\d{1,19}$/;
const MAX_PG_BIGINT = BigInt('9223372036854775807');

function isValidPgBigIntId(raw: string): boolean {
  if (!USER_ID_PATTERN.test(raw)) return false;
  try {
    const val = BigInt(raw);
    return val >= BigInt(1) && val <= MAX_PG_BIGINT;
  } catch {
    return false;
  }
}

const POST_ROOM_REGEX = /^post:(\d+)$/;
const REEL_ROOM_REGEX = /^reel:(\d+)$/;
const GROUP_MODS_ROOM_REGEX = /^group:(\d+):mods$/;
const GROUP_ROOM_REGEX = /^group:(\d+)$/;

/**
 * Authenticated NestJS Socket.IO Gateway for YAMNA Real-Time Infrastructure (P2 + P3).
 *
 * Security & Architecture Invariants:
 *  - Handshake token MUST be supplied via `socket.handshake.auth.token` (never query strings).
 *  - Reuses `SessionAuthenticatorService.authenticateAccessToken()` verbatim.
 *  - Server-controlled personal room isolation (`user:{userId}`, `session:{sessionId}`).
 *  - Authenticated room subscriptions with server-side ReBAC authorization
 *    (`post:*`, `reel:*`, `group:*`, `group:*:mods`).
 *  - Immediate eviction on logout, session revocation, post deletion, audience tightening,
 *    bilateral block, unfriend, group leave/ban, or moderator demotion.
 *  - Per-recipient bilateral-block filtering on shared post, reel, and group rooms.
 *  - Privacy-first presence: opt-in only (`show_online_presence = FALSE` default), mutual
 *    friends only, 30s zero-DB-query heartbeats, 20s offline grace period, multi-tab ref counting.
 *  - Explicit `@Inject(...)` on every constructor dependency for `tsx watch` (esbuild) compatibility.
 */
@Injectable()
@UseFilters(new GlobalExceptionFilter())
@WebSocketGateway({
  namespace: REALTIME_NAMESPACE,
})
export class RealtimeGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy {
  @WebSocketServer()
  private server!: Namespace;

  private readonly expiryTimers = new Map<string, NodeJS.Timeout>();
  private readonly typingThrottleBySocket = new Map<string, Map<string, number>>();
  private readonly deliveredAckBySocket = new Map<string, Set<string>>();

  // Reaction coalesce buffers (300ms trailing window per room + target without losing final aggregate)
  private readonly reactionThrottleTimers = new Map<
    string,
    {
      timer: NodeJS.Timeout;
      latestEnvelope: RealtimeEventEnvelope<'reaction.updated', RealtimeReactionUpdatedPayload>;
      hasNewer: boolean;
      room: string;
    }
  >();

  private unsubMessages: (() => void) | null = null;
  private unsubDisconnects: (() => void) | null = null;
  private unsubEvictions: (() => void) | null = null;

  constructor(
    @Inject(SessionAuthenticatorService)
    private readonly sessionAuth: SessionAuthenticatorService,
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(RebacService) private readonly rebac: RebacService,
    @Inject(InProcessPubSubAdapter) private readonly pubsub: RealtimePubSubAdapter,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(PresenceRegistryService) private readonly presence: PresenceRegistryService,
    @Optional()
    @Inject(RealtimeTelemetryService)
    private readonly telemetry?: RealtimeTelemetryService,
    @Optional()
    @Inject(CallingService)
    private readonly calling?: CallingService,
  ) { }

  afterInit(server: Namespace): void {
    this.server = server;

    // Handshake authentication middleware — runs BEFORE socket connects or joins any room
    server.use((rawSocket, next) => {
      const socket = rawSocket as YamnaSocket;
      void this.authenticateHandshake(socket)
        .then(() => next())
        .catch((err) => {
          this.telemetry?.recordProcessingError('handshakeRejection');
          const structured = toStructuredErrorPayload(err);
          const handshakeErr = new Error(structured.error.code) as Error & {
            data?: Record<string, unknown>;
          };
          handshakeErr.data = {
            statusCode: structured.statusCode,
            code: structured.error.code,
            message: structured.error.message,
            messageAr: structured.error.messageAr,
          };
          next(handshakeErr);
        });
    });

    this.telemetry?.registerGatewayInspectors({
      getActiveSockets: () => this.getActiveConnectionCount(),
      getRoomMetrics: () => this.computeRoomMetrics(),
    });

    this.unsubMessages?.();
    this.unsubDisconnects?.();
    this.unsubEvictions?.();
    // Return promises so InProcessPubSubAdapter preserves strict sequential ordering (e.g. evict before post.updated)
    this.unsubMessages = this.pubsub.subscribe((msg) => this.handlePubSubMessage(msg));
    this.unsubDisconnects = this.pubsub.subscribeSessionDisconnect((cmd) =>
      this.handleSessionDisconnect(cmd),
    );
    this.unsubEvictions = this.pubsub.subscribeRoomEviction((cmd) =>
      this.handleRoomEviction(cmd),
    );
  }

  private async authenticateHandshake(socket: YamnaSocket): Promise<void> {
    const authPayload = socket.handshake.auth as
      | { token?: unknown; reconnectAttempt?: unknown }
      | undefined;
    const rawToken = typeof authPayload?.token === 'string' ? authPayload.token.trim() : '';

    // Strictly reject missing auth.token (never fall back to URL query strings!)
    if (!rawToken) {
      throw new AppError({
        statusCode: 401,
        code: 'AUTH_MISSING_TOKEN',
        message: 'Missing handshake auth token.',
        messageAr: 'رمز المصادقة مفقود في اتصال البث المباشر.',
      });
    }

    const auth = await this.sessionAuth.authenticateAccessToken(rawToken);
    const verified = this.crypto.verifyAccessToken(rawToken);
    const expMs = typeof verified?.exp === 'number' ? verified.exp * 1000 : null;
    const reconnectAttempt =
      typeof authPayload?.reconnectAttempt === 'number' && authPayload.reconnectAttempt > 0
        ? authPayload.reconnectAttempt
        : 0;

    socket.data.auth = auth;
    socket.data.expMs = expMs;
    socket.data.reconnectAttempt = reconnectAttempt;
  }

  async handleConnection(client: YamnaSocket): Promise<void> {
    const auth = client.data.auth;
    if (!auth) {
      client.disconnect(true);
      return;
    }

    // Server-controlled personal room isolation ONLY
    await client.join(DomainEventBus.userRoom(auth.userId));
    await client.join(DomainEventBus.sessionRoom(auth.sessionId));
    this.scheduleExpiryTimer(client, client.data.expMs ?? null);
    this.telemetry?.recordSocketConnected(auth.userId, (client.data.reconnectAttempt ?? 0) > 0);

    // Multi-tab presence reference counting + grace-timer cancellation
    const { becameOnline } = this.presence.registerSocket(auth.userId, client.id);
    if (becameOnline) {
      void this.notifyPresenceChange(auth.userId, 'online');
    }
  }

  handleDisconnect(client: YamnaSocket): void {
    this.clearExpiryTimer(client.id);
    this.typingThrottleBySocket.delete(client.id);
    this.deliveredAckBySocket.delete(client.id);

    const auth = client.data.auth;
    this.telemetry?.recordSocketDisconnected(auth?.userId);
    if (auth) {
      this.presence.unregisterSocket(auth.userId, client.id, (uid) =>
        this.notifyPresenceChange(uid, 'offline'),
      );
    }
  }

  getActiveConnectionCount(): number {
    return this.server?.sockets?.size ?? 0;
  }

  computeRoomMetrics(): RoomSizeMetrics {
    const byScope = { user: 0, session: 0, post: 0, reel: 0, group: 0, groupMods: 0, other: 0 };
    const adapterRooms = this.server?.adapter?.rooms;
    if (!adapterRooms) {
      return { totalRooms: 0, totalSubscriptions: 0, maxRoomSize: 0, byScope };
    }
    const socketIds = this.server.sockets;
    let totalRooms = 0;
    let totalSubscriptions = 0;
    let maxRoomSize = 0;

    for (const [roomName, members] of adapterRooms.entries()) {
      // Skip Socket.IO's automatic per-socket private room (roomName === socket.id)
      if (socketIds.has(roomName)) continue;
      const size = members.size;
      if (size === 0) continue;
      totalRooms += 1;
      totalSubscriptions += size;
      if (size > maxRoomSize) maxRoomSize = size;

      if (roomName.startsWith('user:')) byScope.user += 1;
      else if (roomName.startsWith('session:')) byScope.session += 1;
      else if (roomName.startsWith('post:')) byScope.post += 1;
      else if (roomName.startsWith('reel:')) byScope.reel += 1;
      else if (GROUP_MODS_ROOM_REGEX.test(roomName)) byScope.groupMods += 1;
      else if (roomName.startsWith('group:')) byScope.group += 1;
      else byScope.other += 1;
    }

    return { totalRooms, totalSubscriptions, maxRoomSize, byScope };
  }

  isUserOnline(userId: string): boolean {
    return this.presence.isEffectivelyOnline(userId);
  }

  private async notifyPresenceChange(userId: string, status: PresenceStatus): Promise<void> {
    try {
      // Phase 2E (CHAT-DEC-09): Persist `users.last_seen_at` ONLY on confirmed final-socket offline (NEVER on heartbeat!)
      if (status === 'offline') {
        await this.db
          .query(`UPDATE users SET last_seen_at = NOW() WHERE id = $1::bigint`, [userId])
          .catch(() => undefined);
      }

      const eligibleFriends = await this.rebac.findEligiblePresenceRecipients(userId);
      if (eligibleFriends.length === 0) return;

      const envelope = this.buildPresenceEnvelope(userId, status);
      for (const friendId of eligibleFriends) {
        this.server.to(DomainEventBus.userRoom(friendId)).emit(REALTIME_ENVELOPE_EVENT, envelope);
      }
    } catch {
      // Isolate presence broadcast errors
    }
  }

  private buildPresenceEnvelope(
    userId: string,
    status: PresenceStatus,
  ): RealtimeEventEnvelope<'presence.changed', RealtimePresenceChangedPayload> {
    return {
      eventId: `evt_${crypto.randomUUID()}`,
      type: REALTIME_EVENT_TYPES.PRESENCE_CHANGED,
      version: REALTIME_PROTOCOL_VERSION,
      occurredAt: new Date().toISOString(),
      entityId: userId,
      actorId: userId,
      payload: {
        userId,
        status,
        lastSeenAt: new Date().toISOString(),
      },
    };
  }

  private buildPostRemovedEnvelope(
    postId: string,
    reason: RealtimePostRemovedPayload['reason'],
    targetType: 'post' | 'reel' = 'post',
  ): RealtimeEventEnvelope<'post.removed', RealtimePostRemovedPayload> {
    return {
      eventId: `evt_${crypto.randomUUID()}`,
      type: REALTIME_EVENT_TYPES.POST_REMOVED,
      version: REALTIME_PROTOCOL_VERSION,
      occurredAt: new Date().toISOString(),
      entityId: postId,
      actorId: null,
      payload: { postId, reason, targetType },
    };
  }

  private buildCachePurgeEnvelope(
    entityId: string,
    payload: RealtimeCachePurgePayload,
  ): RealtimeEventEnvelope<'cache.purge', RealtimeCachePurgePayload> {
    return {
      eventId: `evt_${crypto.randomUUID()}`,
      type: REALTIME_EVENT_TYPES.CACHE_PURGE,
      version: REALTIME_PROTOCOL_VERSION,
      occurredAt: new Date().toISOString(),
      entityId,
      actorId: null,
      payload,
    };
  }

  private buildMessagingCachePurgeEnvelope(
    peerUserId: string,
    conversationId: string | undefined,
    reason: RealtimeMessagingCachePurgePayload['reason'],
  ): RealtimeEventEnvelope<'messaging.cache_purge', RealtimeMessagingCachePurgePayload> {
    return {
      eventId: `evt_${crypto.randomUUID()}`,
      type: REALTIME_EVENT_TYPES.MESSAGING_CACHE_PURGE,
      version: REALTIME_PROTOCOL_VERSION,
      occurredAt: new Date().toISOString(),
      entityId: conversationId ?? peerUserId,
      actorId: null,
      payload: {
        scope: 'messaging',
        peerUserId,
        ...(conversationId ? { conversationId } : {}),
        reason,
      },
    };
  }

  private static directPairKey(userAId: string, userBId: string): string {
    const a = BigInt(userAId);
    const b = BigInt(userBId);
    return a < b ? `${a.toString()}:${b.toString()}` : `${b.toString()}:${a.toString()}`;
  }

  private clearExpiryTimer(socketId: string): void {
    const existing = this.expiryTimers.get(socketId);
    if (existing) {
      clearTimeout(existing);
      this.expiryTimers.delete(socketId);
    }
  }

  private scheduleExpiryTimer(client: YamnaSocket, expMs: number | null): void {
    this.clearExpiryTimer(client.id);
    if (!expMs) return;

    const delayMs = Math.max(0, expMs - Date.now()) + 150;
    const clampedDelay = Math.min(delayMs, 2_147_000_000);
    const timer = setTimeout(() => {
      this.expiryTimers.delete(client.id);
      if (!client.connected) return;
      this.emitSessionRevokedAndDisconnect(client, 'AUTH_TOKEN_EXPIRED');
    }, clampedDelay);
    timer.unref?.();
    this.expiryTimers.set(client.id, timer);
  }

  private emitSessionRevokedAndDisconnect(client: YamnaSocket, reason: string): void {
    this.clearExpiryTimer(client.id);
    const auth = client.data.auth;
    if (auth?.sessionId && this.calling) {
      void this.calling.terminateCallsForRevokedSession(auth.sessionId).catch(() => undefined);
    }
    const envelope: RealtimeEventEnvelope<'session.revoked', RealtimeSessionRevokedPayload> = {
      eventId: `evt_${crypto.randomUUID()}`,
      type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
      version: REALTIME_PROTOCOL_VERSION,
      occurredAt: new Date().toISOString(),
      entityId: auth?.sessionId ?? client.id,
      actorId: null,
      payload: {
        reason,
        sessionId: auth?.sessionId,
      },
    };
    client.emit(REALTIME_ENVELOPE_EVENT, envelope);
    client.disconnect(true);
  }

  private async handlePubSubMessage(message: RealtimePubSubMessage): Promise<void> {
    if (!this.server) return;
    const t0 = performance.now();
    const { target, envelope } = message;
    let deliveredCount = 0;

    try {
      for (const room of target.rooms) {
        // 1. Personal & session rooms
        if (room.startsWith('user:') || room.startsWith('session:')) {
          if (envelope.type === REALTIME_EVENT_TYPES.CALL_ANSWERED_ELSEWHERE && room.startsWith('user:')) {
            const acceptedSid = (envelope.payload as { acceptedBySessionId?: string | null })?.acceptedBySessionId;
            const sockets = await this.server.in(room).fetchSockets();
            for (const remote of sockets) {
              const sock = this.server.sockets.get(remote.id) as YamnaSocket | undefined;
              if (!sock) continue;
              if (acceptedSid && sock.data.auth?.sessionId === acceptedSid) continue;
              sock.emit(REALTIME_ENVELOPE_EVENT, envelope);
              deliveredCount += 1;
            }
            continue;
          }
          const roomSize = this.server.adapter?.rooms?.get(room)?.size ?? 0;
          this.server.to(room).emit(REALTIME_ENVELOPE_EVENT, envelope);
          deliveredCount += roomSize;
          continue;
        }

        // 2. Shared social rooms: post:*, reel:*, group:*, group:*:mods
        if (
          room.startsWith('post:') ||
          room.startsWith('reel:') ||
          room.startsWith('group:')
        ) {
          // Post deleted or removed: broadcast then evict all sockets from room
          if (
            envelope.type === REALTIME_EVENT_TYPES.POST_DELETED ||
            envelope.type === REALTIME_EVENT_TYPES.POST_REMOVED
          ) {
            const roomSize = this.server.adapter?.rooms?.get(room)?.size ?? 0;
            this.server.to(room).emit(REALTIME_ENVELOPE_EVENT, envelope);
            deliveredCount += roomSize;
            const sockets = await this.server.in(room).fetchSockets();
            for (const s of sockets) {
              const sock = this.server.sockets.get(s.id);
              if (sock) await sock.leave(room);
            }
            continue;
          }

          // Post audience changed: EVICT unauthorized sockets FIRST (zero leak before post.updated!)
          if (envelope.type === REALTIME_EVENT_TYPES.POST_AUDIENCE_CHANGED) {
            await this.evictUnauthorizedSocketsFromPostRoom(room, envelope.entityId);
            deliveredCount += await this.broadcastWithBlockFilter(room, envelope);
            continue;
          }

          // Reaction updated: apply 300ms server-side throttle/coalesce per room + target
          if (envelope.type === REALTIME_EVENT_TYPES.REACTION_UPDATED) {
            this.dispatchCoalescedReaction(
              room,
              envelope as RealtimeEventEnvelope<'reaction.updated', RealtimeReactionUpdatedPayload>,
            );
            deliveredCount += 1;
            continue;
          }

          // Group membership updated: evict revoked/demoted members BEFORE broadcasting
          if (envelope.type === REALTIME_EVENT_TYPES.GROUP_MEMBERSHIP_UPDATED) {
            const payload = envelope.payload as RealtimeGroupMembershipUpdatedPayload | undefined;
            if (payload?.groupId && payload?.userId) {
              if (
                payload.action === 'left' ||
                payload.action === 'banned' ||
                payload.action === 'rejected'
              ) {
                await this.evictUserFromGroupRooms(
                  payload.groupId,
                  payload.userId,
                  ['group', 'mods'],
                  `GROUP_${payload.action.toUpperCase()}`,
                );
              } else if (
                payload.action === 'role_changed' &&
                payload.memberRole === 'member'
              ) {
                await this.evictUserFromGroupRooms(
                  payload.groupId,
                  payload.userId,
                  ['mods'],
                  'MOD_ROLE_REVOKED',
                );
              }
            }
            const roomSize = this.server.adapter?.rooms?.get(room)?.size ?? 0;
            this.server.to(room).emit(REALTIME_ENVELOPE_EVENT, envelope);
            deliveredCount += roomSize;
            continue;
          }

          // Shared room broadcast with bilateral block filtering per recipient
          if (envelope.actorId) {
            deliveredCount += await this.broadcastWithBlockFilter(room, envelope);
          } else {
            const roomSize = this.server.adapter?.rooms?.get(room)?.size ?? 0;
            this.server.to(room).emit(REALTIME_ENVELOPE_EVENT, envelope);
            deliveredCount += roomSize;
          }
        }
      }
      this.telemetry?.recordEventFanOut(performance.now() - t0, deliveredCount);
    } catch {
      this.telemetry?.recordProcessingError('handlerException');
      this.telemetry?.recordDeliveryFailure('socketEmit');
    }
  }

  private dispatchCoalescedReaction(
    room: string,
    envelope: RealtimeEventEnvelope<'reaction.updated', RealtimeReactionUpdatedPayload>,
  ): void {
    const payload = envelope.payload;
    const throttleKey = `${room}:${payload?.targetType ?? 'post'}:${payload?.targetId ?? envelope.entityId}`;
    const existing = this.reactionThrottleTimers.get(throttleKey);
    if (existing) {
      existing.latestEnvelope = envelope;
      existing.hasNewer = true;
      return;
    }

    // First emission dispatched immediately for low latency (<30ms)
    void this.broadcastWithBlockFilter(room, envelope);

    // Open trailing coalesce window (300ms) for high-frequency bursts without losing final aggregate
    const timer = setTimeout(() => {
      const pending = this.reactionThrottleTimers.get(throttleKey);
      this.reactionThrottleTimers.delete(throttleKey);
      if (pending && pending.hasNewer) {
        void this.broadcastWithBlockFilter(pending.room, pending.latestEnvelope);
      }
    }, REACTION_COALESCE_WINDOW_MS);
    timer.unref?.();

    this.reactionThrottleTimers.set(throttleKey, {
      timer,
      latestEnvelope: envelope,
      hasNewer: false,
      room,
    });
  }

  private async broadcastWithBlockFilter(
    room: string,
    envelope: RealtimeEventEnvelope<any, any>,
  ): Promise<number> {
    const actorId = envelope.actorId;
    if (!actorId) {
      const size = this.server.adapter?.rooms?.get(room)?.size ?? 0;
      this.server.to(room).emit(REALTIME_ENVELOPE_EVENT, envelope);
      return size;
    }

    const sockets = await this.server.in(room).fetchSockets();
    const resolvedSockets: YamnaSocket[] = [];
    const candidateRecipientIds = new Set<string>();

    for (const remote of sockets) {
      const sock = this.server.sockets.get(remote.id) as YamnaSocket | undefined;
      if (!sock) continue;
      resolvedSockets.push(sock);
      const recipientId = sock.data.auth?.userId;
      if (recipientId && recipientId !== actorId) {
        candidateRecipientIds.add(recipientId);
      }
    }

    // Single batched bilateral-block query for the entire room (eliminates O(N) N+1 DB queries!)
    const blockedPeers =
      candidateRecipientIds.size > 0
        ? await this.rebac.findBlockedPeerIds(actorId, Array.from(candidateRecipientIds))
        : new Set<string>();

    let delivered = 0;
    for (const sock of resolvedSockets) {
      const recipientId = sock.data.auth?.userId;
      if (recipientId && recipientId !== actorId && blockedPeers.has(recipientId)) {
        continue; // Bilateral block filter: recipient never receives actor's event
      }
      sock.emit(REALTIME_ENVELOPE_EVENT, envelope);
      delivered += 1;
    }
    return delivered;
  }

  private async canViewerAccessPost(
    viewerId: string,
    post: {
      author_user_id: string | number;
      group_id: string | number | null;
      audience: string;
      status: string;
    },
  ): Promise<boolean> {
    const authorId = String(post.author_user_id);
    const author = await this.rebac.findUserById(authorId);
    if (!author || !this.rebac.isVisibleStatus(author.accountStatus)) return false;

    const rel = await this.rebac.getRelationship(viewerId, author.id);
    if (rel.viewerBlockedTarget || rel.targetBlockedViewer) return false;

    // Group posts MUST enforce group membership / ban / privacy / pending approval checks
    if (post.group_id !== null && post.group_id !== undefined) {
      const groupId = String(post.group_id);
      const gRes = await this.db.query<{ privacy_type: 'public' | 'private'; status: string }>(
        `SELECT privacy_type, status FROM groups WHERE id = $1`,
        [groupId],
      );
      if (gRes.rows.length === 0 || gRes.rows[0].status === 'suspended') return false;

      const memRes = await this.db.query<{ membership_status: string; member_role: string }>(
        `SELECT membership_status, member_role FROM group_memberships WHERE group_id = $1 AND user_id = $2`,
        [groupId, viewerId],
      );
      const mem = memRes.rows[0];
      if (mem && mem.membership_status === 'banned') return false;
      if (gRes.rows[0].privacy_type === 'private' && (!mem || mem.membership_status !== 'active')) {
        return false;
      }
      if (post.status === 'pending_group_approval') {
        const isAuthor = authorId === viewerId;
        const isStaff =
          Boolean(mem && mem.membership_status === 'active' && ['admin', 'moderator'].includes(mem.member_role));
        return isAuthor || isStaff;
      }
      return post.status === 'published';
    }

    return this.rebac.canViewPost(author, post.audience as PostAudience, post.status, rel);
  }

  private async evictUnauthorizedSocketsFromPostRoom(room: string, postId: string): Promise<void> {
    try {
      const sockets = await this.server.in(room).fetchSockets();
      if (sockets.length === 0) return;

      const postRes = await this.db.query<{
        author_user_id: string | number;
        group_id: string | number | null;
        audience: string;
        status: string;
      }>(`SELECT author_user_id, group_id, audience, status FROM posts WHERE id = $1`, [postId]);
      if (postRes.rows.length === 0) return;
      const post = postRes.rows[0];

      for (const remote of sockets) {
        const sock = this.server.sockets.get(remote.id) as YamnaSocket | undefined;
        if (!sock || !sock.data.auth) continue;
        const viewerId = sock.data.auth.userId;
        const canView = await this.canViewerAccessPost(viewerId, post);
        if (!canView) {
          await sock.leave(room);
          sock.emit(
            REALTIME_ENVELOPE_EVENT,
            this.buildPostRemovedEnvelope(postId, 'AUDIENCE_RESTRICTED', 'post'),
          );
          sock.emit(
            REALTIME_ENVELOPE_EVENT,
            this.buildCachePurgeEnvelope(postId, {
              scope: 'post',
              postId,
              reason: 'AUDIENCE_RESTRICTED',
            }),
          );
        }
      }
    } catch {
      // Isolate eviction errors
    }
  }

  private async evictUnauthorizedSocketsFromReelRoom(reelId: string): Promise<void> {
    try {
      const room = DomainEventBus.reelRoom(reelId);
      const sockets = await this.server.in(room).fetchSockets();
      if (sockets.length === 0) return;

      const rRes = await this.db.query<{
        author_user_id: string | number;
        audience: string;
        status: string;
      }>(`SELECT author_user_id, audience, status FROM reels WHERE id = $1`, [reelId]);
      if (rRes.rows.length === 0) return;
      const reel = rRes.rows[0];
      const author = await this.rebac.findUserById(String(reel.author_user_id));

      for (const remote of sockets) {
        const sock = this.server.sockets.get(remote.id) as YamnaSocket | undefined;
        if (!sock || !sock.data.auth) continue;
        const viewerId = sock.data.auth.userId;
        const isSelf = author && author.id === viewerId;
        let canView = false;
        if (author && this.rebac.isVisibleStatus(author.accountStatus) && reel.status !== 'removed') {
          if (isSelf) {
            canView = true;
          } else if (reel.status === 'published') {
            const rel = await this.rebac.getRelationship(viewerId, author.id);
            canView = this.rebac.canViewPost(author, reel.audience as PostAudience, 'published', rel);
          }
        }
        if (!canView) {
          await sock.leave(room);
          sock.emit(
            REALTIME_ENVELOPE_EVENT,
            this.buildPostRemovedEnvelope(reelId, 'AUDIENCE_RESTRICTED', 'reel'),
          );
          sock.emit(
            REALTIME_ENVELOPE_EVENT,
            this.buildCachePurgeEnvelope(reelId, {
              scope: 'reel',
              reelId,
              reason: 'AUDIENCE_RESTRICTED',
            }),
          );
        }
      }
    } catch {
      // Isolate eviction errors
    }
  }

  private async evictUserFromGroupRooms(
    groupId: string,
    userId: string,
    targets: ('group' | 'mods')[],
    reason: string,
  ): Promise<void> {
    if (!this.server) return;
    const roomsToLeave: string[] = [];
    if (targets.includes('group')) roomsToLeave.push(DomainEventBus.groupRoom(groupId));
    if (targets.includes('mods')) roomsToLeave.push(DomainEventBus.groupModsRoom(groupId));

    const userSockets = await this.server.in(DomainEventBus.userRoom(userId)).fetchSockets();
    let evictedAny = false;
    for (const remote of userSockets) {
      const sock = this.server.sockets.get(remote.id) as YamnaSocket | undefined;
      if (!sock) continue;
      for (const room of roomsToLeave) {
        if (sock.rooms.has(room)) {
          await sock.leave(room);
          evictedAny = true;
        }
      }
    }

    if (evictedAny || userSockets.length > 0) {
      this.server.to(DomainEventBus.userRoom(userId)).emit(
        REALTIME_ENVELOPE_EVENT,
        this.buildCachePurgeEnvelope(groupId, {
          scope: 'group',
          groupId,
          reason,
        }),
      );
    }
  }

  private async evictPairFromCounterpartContentRooms(
    userAId: string,
    userBId: string,
    reason: 'BLOCKED' | 'AUDIENCE_RESTRICTED',
    onlyIfUnauthorized: boolean,
  ): Promise<void> {
    const pairs: [string, string][] = [
      [userAId, userBId],
      [userBId, userAId],
    ];

    for (const [viewerId, authorId] of pairs) {
      const viewerSockets = await this.server.in(DomainEventBus.userRoom(viewerId)).fetchSockets();
      if (viewerSockets.length === 0) continue;

      const postIds = new Set<string>();
      const reelIds = new Set<string>();
      for (const remote of viewerSockets) {
        const sock = this.server.sockets.get(remote.id) as YamnaSocket | undefined;
        if (!sock) continue;
        for (const r of sock.rooms) {
          const pm = r.match(POST_ROOM_REGEX);
          if (pm) postIds.add(pm[1]);
          const rm = r.match(REEL_ROOM_REGEX);
          if (rm) reelIds.add(rm[1]);
        }
      }

      if (postIds.size > 0) {
        const res = await this.db.query<{
          id: string | number;
          author_user_id: string | number;
          group_id: string | number | null;
          audience: string;
          status: string;
        }>(
          `SELECT id, author_user_id, group_id, audience, status
           FROM posts
           WHERE id = ANY($1::bigint[]) AND author_user_id = $2::bigint`,
          [Array.from(postIds), authorId],
        );
        for (const post of res.rows) {
          const pid = String(post.id);
          if (onlyIfUnauthorized && (await this.canViewerAccessPost(viewerId, post))) {
            continue;
          }
          const room = DomainEventBus.postRoom(pid);
          for (const remote of viewerSockets) {
            const sock = this.server.sockets.get(remote.id) as YamnaSocket | undefined;
            if (sock && sock.rooms.has(room)) {
              await sock.leave(room);
              sock.emit(
                REALTIME_ENVELOPE_EVENT,
                this.buildPostRemovedEnvelope(pid, reason, 'post'),
              );
              sock.emit(
                REALTIME_ENVELOPE_EVENT,
                this.buildCachePurgeEnvelope(pid, { scope: 'post', postId: pid, reason }),
              );
            }
          }
        }
      }

      if (reelIds.size > 0) {
        const res = await this.db.query<{
          id: string | number;
          author_user_id: string | number;
          audience: string;
          status: string;
        }>(
          `SELECT id, author_user_id, audience, status
           FROM reels
           WHERE id = ANY($1::bigint[]) AND author_user_id = $2::bigint`,
          [Array.from(reelIds), authorId],
        );
        const author = onlyIfUnauthorized ? await this.rebac.findUserById(authorId) : null;
        const rel = onlyIfUnauthorized && author ? await this.rebac.getRelationship(viewerId, author.id) : null;

        for (const reel of res.rows) {
          const rid = String(reel.id);
          if (
            onlyIfUnauthorized &&
            author &&
            rel &&
            this.rebac.canViewPost(author, reel.audience as PostAudience, reel.status, rel)
          ) {
            continue;
          }
          const room = DomainEventBus.reelRoom(rid);
          for (const remote of viewerSockets) {
            const sock = this.server.sockets.get(remote.id) as YamnaSocket | undefined;
            if (sock && sock.rooms.has(room)) {
              await sock.leave(room);
              sock.emit(
                REALTIME_ENVELOPE_EVENT,
                this.buildPostRemovedEnvelope(rid, reason, 'reel'),
              );
              sock.emit(
                REALTIME_ENVELOPE_EVENT,
                this.buildCachePurgeEnvelope(rid, { scope: 'reel', reelId: rid, reason }),
              );
            }
          }
        }
      }
    }
  }

  private async handleRoomEviction(cmd: RoomEvictionCommand): Promise<void> {
    if (!this.server) return;
    try {
      switch (cmd.kind) {
        case 'bilateral_block': {
          // 1. Bilateral block forces immediate offline/invisibility on both sides
          this.server
            .to(DomainEventBus.userRoom(cmd.userAId))
            .emit(REALTIME_ENVELOPE_EVENT, this.buildPresenceEnvelope(cmd.userBId, 'offline'));
          this.server
            .to(DomainEventBus.userRoom(cmd.userBId))
            .emit(REALTIME_ENVELOPE_EVENT, this.buildPresenceEnvelope(cmd.userAId, 'offline'));

          // 2. Phase 2C: Emit `messaging.cache_purge` to EVERY active session of BOTH users
          //    so open blocked conversations close and private message caches purge immediately!
          let directConvId: string | undefined;
          try {
            const pairKey = RealtimeGateway.directPairKey(cmd.userAId, cmd.userBId);
            const convRes = await this.db.query<{ id: string | number }>(
              `SELECT id FROM conversations WHERE direct_pair_key = $1 AND conversation_type = 'direct'`,
              [pairKey],
            );
            if (convRes.rows.length > 0) {
              directConvId = String(convRes.rows[0].id);
            }
          } catch {
            // Best-effort conversationId lookup; peerUserId alone is sufficient for cache purge
          }
          this.server
            .to(DomainEventBus.userRoom(cmd.userAId))
            .emit(
              REALTIME_ENVELOPE_EVENT,
              this.buildMessagingCachePurgeEnvelope(cmd.userBId, directConvId, 'BILATERAL_BLOCK'),
            );
          this.server
            .to(DomainEventBus.userRoom(cmd.userBId))
            .emit(
              REALTIME_ENVELOPE_EVENT,
              this.buildMessagingCachePurgeEnvelope(cmd.userAId, directConvId, 'BILATERAL_BLOCK'),
            );

          // 3. Evict each user from the other's post/reel rooms & purge content caches
          await this.evictPairFromCounterpartContentRooms(cmd.userAId, cmd.userBId, 'BLOCKED', false);
          return;
        }

        case 'unfriend': {
          // 1. No longer mutual friends -> force offline presence visibility
          this.server
            .to(DomainEventBus.userRoom(cmd.userAId))
            .emit(REALTIME_ENVELOPE_EVENT, this.buildPresenceEnvelope(cmd.userBId, 'offline'));
          this.server
            .to(DomainEventBus.userRoom(cmd.userBId))
            .emit(REALTIME_ENVELOPE_EVENT, this.buildPresenceEnvelope(cmd.userAId, 'offline'));

          // 2. Evict from friends-only posts/reels of counterpart
          await this.evictPairFromCounterpartContentRooms(
            cmd.userAId,
            cmd.userBId,
            'AUDIENCE_RESTRICTED',
            true,
          );
          return;
        }

        case 'group_member_revoked': {
          await this.evictUserFromGroupRooms(cmd.groupId, cmd.userId, cmd.rooms, cmd.reason);
          return;
        }

        case 'post_removed': {
          const targetType = cmd.targetType ?? 'post';
          const room =
            targetType === 'reel'
              ? DomainEventBus.reelRoom(cmd.postId)
              : DomainEventBus.postRoom(cmd.postId);
          this.server
            .to(room)
            .emit(
              REALTIME_ENVELOPE_EVENT,
              this.buildPostRemovedEnvelope(cmd.postId, cmd.reason, targetType),
            );
          const sockets = await this.server.in(room).fetchSockets();
          for (const remote of sockets) {
            const sock = this.server.sockets.get(remote.id);
            if (sock) await sock.leave(room);
          }
          return;
        }

        case 'reel_audience_changed': {
          await this.evictUnauthorizedSocketsFromReelRoom(cmd.reelId);
          return;
        }
      }
    } catch {
      // Isolate eviction errors
    }
  }

  private async handleSessionDisconnect(cmd: SessionDisconnectCommand): Promise<void> {
    if (!this.server) return;
    const targetRoom =
      cmd.scope === 'session' && cmd.sessionId
        ? DomainEventBus.sessionRoom(cmd.sessionId)
        : cmd.scope === 'user' && cmd.userId
          ? DomainEventBus.userRoom(cmd.userId)
          : null;

    if (!targetRoom) return;

    const sockets = await this.server.in(targetRoom).fetchSockets();
    for (const remote of sockets) {
      const sock = this.server.sockets.get(remote.id) as YamnaSocket | undefined;
      if (!sock) continue;
      if (cmd.exceptSessionId && sock.data.auth?.sessionId === cmd.exceptSessionId) {
        continue;
      }
      this.emitSessionRevokedAndDisconnect(sock, cmd.reason);
    }
  }

  @SubscribeMessage('auth:refresh')
  async handleAuthRefresh(
    @ConnectedSocket() client: YamnaSocket,
    @MessageBody() body: { token?: unknown } | undefined,
  ): Promise<RealtimeAckResponse<{ sessionId: string; expiresAt: string | null }>> {
    const currentAuth = client.data.auth;
    if (!currentAuth) {
      client.disconnect(true);
      return {
        ok: false,
        error: {
          code: 'AUTH_UNAUTHORIZED',
          message: 'Unauthenticated socket.',
          messageAr: 'اتصال غير مصادق عليه.',
        },
      };
    }

    const rawToken = typeof body?.token === 'string' ? body.token.trim() : '';
    if (!rawToken) {
      return {
        ok: false,
        error: {
          code: 'AUTH_MISSING_TOKEN',
          message: 'Refresh token payload is required.',
          messageAr: 'رمز الوصول الجديد مطلوب.',
        },
      };
    }

    try {
      const nextAuth = await this.sessionAuth.authenticateAccessToken(rawToken);
      if (nextAuth.userId !== currentAuth.userId) {
        const timer = setTimeout(() => {
          if (client.connected) {
            this.emitSessionRevokedAndDisconnect(client, 'AUTH_ACCOUNT_MISMATCH');
          }
        }, 15);
        timer.unref?.();
        return {
          ok: false,
          error: {
            code: 'AUTH_ACCOUNT_MISMATCH',
            message: 'Cannot rebind an existing socket to a different account.',
            messageAr: 'لا يمكن ربط اتصال حالي بحساب مختلف.',
          },
        };
      }

      const oldSessionId = currentAuth.sessionId;
      if (oldSessionId !== nextAuth.sessionId) {
        await client.leave(DomainEventBus.sessionRoom(oldSessionId));
        await client.join(DomainEventBus.sessionRoom(nextAuth.sessionId));
      }

      const verified = this.crypto.verifyAccessToken(rawToken);
      const expMs = typeof verified?.exp === 'number' ? verified.exp * 1000 : null;
      client.data.auth = nextAuth;
      client.data.expMs = expMs;
      this.scheduleExpiryTimer(client, expMs);

      return {
        ok: true,
        data: {
          sessionId: nextAuth.sessionId,
          expiresAt: expMs ? new Date(expMs).toISOString() : null,
        },
      };
    } catch (err) {
      const structured = toStructuredErrorPayload(err);
      if (structured.statusCode === 401 || structured.statusCode === 403) {
        const timer = setTimeout(() => {
          if (client.connected) {
            this.emitSessionRevokedAndDisconnect(client, structured.error.code);
          }
        }, 15);
        timer.unref?.();
      }
      return { ok: false, error: structured.error };
    }
  }

  @SubscribeMessage('dm:typing')
  async handleDmTyping(
    @ConnectedSocket() client: YamnaSocket,
    @MessageBody() body: { recipientUserId?: unknown; isTyping?: unknown } | undefined,
  ): Promise<RealtimeAckResponse<{ delivered: boolean }>> {
    const auth = client.data.auth;
    if (!auth) {
      client.disconnect(true);
      return {
        ok: false,
        error: {
          code: 'AUTH_UNAUTHORIZED',
          message: 'Authentication required.',
          messageAr: 'يلزم تسجيل الدخول.',
        },
      };
    }

    const recipientUserId =
      typeof body?.recipientUserId === 'string' ? body.recipientUserId.trim() : '';
    const isTyping = Boolean(body?.isTyping);

    if (!isValidPgBigIntId(recipientUserId) || recipientUserId === auth.userId) {
      return {
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Valid recipientUserId is required.',
          messageAr: 'معرف المستلم غير صالح.',
        },
      };
    }

    const now = Date.now();
    let perPeer = this.typingThrottleBySocket.get(client.id);
    if (!perPeer) {
      perPeer = new Map<string, number>();
      this.typingThrottleBySocket.set(client.id, perPeer);
    }
    const throttleKey = isTyping ? `${recipientUserId}:1` : `${recipientUserId}:0`;
    const minInterval = isTyping ? TYPING_THROTTLE_MS : TYPING_STOP_THROTTLE_MS;
    const lastSent = perPeer.get(throttleKey) ?? 0;
    if (now - lastSent < minInterval) {
      return { ok: true, data: { delivered: false } };
    }
    perPeer.set(throttleKey, now);
    while (perPeer.size > MAX_TYPING_PEERS_PER_SOCKET) {
      const oldest = perPeer.keys().next().value;
      if (oldest === undefined) break;
      perPeer.delete(oldest);
    }

    // Phase 2C Policy Gate #1: Restricted or non-active accounts MUST NOT emit typing signals
    // (check live DB status too so mid-session admin restriction takes effect immediately!)
    if (auth.accountStatus !== 'active') {
      return { ok: true, data: { delivered: false } };
    }
    try {
      const [senderLive, target] = await Promise.all([
        this.rebac.findUserById(auth.userId),
        this.rebac.findUserById(recipientUserId),
      ]);
      if (!senderLive || senderLive.accountStatus !== 'active') {
        return { ok: true, data: { delivered: false } };
      }

      // Phase 2C Policy Gate #2: Target must be visible (excludes deleted_anonymized, suspended, deactivated)
      if (!target || !this.rebac.isVisibleStatus(target.accountStatus)) {
        return { ok: true, data: { delivered: false } };
      }

      // Phase 2C Policy Gate #3: Bilateral block check
      if (await this.rebac.isBlockedEitherWay(auth.userId, target.id)) {
        return { ok: true, data: { delivered: false } };
      }

      // Phase 2C Policy Gate #4: Asymmetric friends_only & message_requests / pending / declined enforcement
      const [privacy, rel] = await Promise.all([
        this.rebac.getPrivacySettings(target.id),
        this.rebac.getRelationship(auth.userId, target.id),
      ]);
      if (privacy.whoCanMessage === 'friends_only' && !rel.isFriend) {
        return { ok: true, data: { delivered: false } };
      }

      const pairKey = RealtimeGateway.directPairKey(auth.userId, target.id);
      const convRes = await this.db.query<{
        conversation_id: string | number;
        user_id: string | number;
        request_status: string;
      }>(
        `SELECT cp.conversation_id, cp.user_id, cp.request_status
         FROM conversations c
         JOIN conversation_participants cp ON cp.conversation_id = c.id
         WHERE c.direct_pair_key = $1
           AND c.conversation_type = 'direct'`,
        [pairKey],
      );

      let conversationId: string | undefined;
      if (convRes.rows.length > 0) {
        conversationId = String(convRes.rows[0].conversation_id);
        if (!rel.isFriend) {
          // Strictly reject typing if EITHER side is still pending_request or declined!
          const allAccepted =
            convRes.rows.length >= 2 &&
            convRes.rows.every((r) => r.request_status === 'accepted');
          if (!allAccepted) {
            return { ok: true, data: { delivered: false } };
          }
        }
      } else if (!rel.isFriend && privacy.whoCanMessage !== 'everyone') {
        // No existing accepted conversation and target requires message_requests -> reject typing!
        return { ok: true, data: { delivered: false } };
      }

      const envelope: RealtimeEventEnvelope<'dm.typing', RealtimeDmTypingPayload> = {
        eventId: `evt_${crypto.randomUUID()}`,
        type: REALTIME_EVENT_TYPES.DM_TYPING,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: conversationId ?? `${auth.userId}:${target.id}`,
        actorId: auth.userId,
        payload: {
          ...(conversationId ? { conversationId } : {}),
          senderUserId: auth.userId,
          recipientUserId: target.id,
          isTyping,
        },
      };

      this.server.to(DomainEventBus.userRoom(target.id)).emit(REALTIME_ENVELOPE_EVENT, envelope);
      return { ok: true, data: { delivered: true } };
    } catch (err) {
      this.telemetry?.recordProcessingError('handlerException');
      const structured = toStructuredErrorPayload(err);
      return { ok: false, error: structured.error };
    }
  }

  /**
   * Phase 2C Recipient-Only Delivery Acknowledgement (`dm:delivered`).
   *
   * Anti-Spoofing Invariants:
   *  - Strictly incoming messages only (`sender_user_id <> auth.userId`).
   *  - Verifies direct conversation membership, no bilateral block, and visible sender.
   *  - Rejects acknowledgements for unaccepted `pending_request` or `declined` conversations
   *    (unless mutual friends) so recipients never leak delivery metadata before explicit acceptance.
   *  - Deduplicated per socket (bounded FIFO set) to prevent replay spam.
   */
  @SubscribeMessage('dm:delivered')
  async handleDmDelivered(
    @ConnectedSocket() client: YamnaSocket,
    @MessageBody() body: Partial<RealtimeDmDeliveredCommand> | undefined,
  ): Promise<RealtimeAckResponse<{ delivered: boolean; deliveredAt?: string }>> {
    const auth = client.data.auth;
    if (!auth) {
      client.disconnect(true);
      return {
        ok: false,
        error: {
          code: 'AUTH_UNAUTHORIZED',
          message: 'Authentication required.',
          messageAr: 'يلزم تسجيل الدخول.',
        },
      };
    }

    const conversationId =
      typeof body?.conversationId === 'string' ? body.conversationId.trim() : '';
    const messageId = typeof body?.messageId === 'string' ? body.messageId.trim() : '';

    if (!isValidPgBigIntId(conversationId) || !isValidPgBigIntId(messageId)) {
      return {
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Valid conversationId and messageId are required.',
          messageAr: 'معرّف المحادثة ومعرّف الرسالة مطلوبان.',
        },
      };
    }

    // Per-socket bounded dedupe to prevent duplicate delivery spam
    let acked = this.deliveredAckBySocket.get(client.id);
    if (!acked) {
      acked = new Set<string>();
      this.deliveredAckBySocket.set(client.id, acked);
    }
    const dedupeKey = `${conversationId}:${messageId}`;
    if (acked.has(dedupeKey)) {
      return { ok: true, data: { delivered: false } };
    }

    try {
      // Verify message belongs to direct conversation AND was sent by the OTHER participant (anti-spoofing!)
      const msgRes = await this.db.query<{
        sender_user_id: string | number;
        recipient_status: string;
      }>(
        `SELECT m.sender_user_id, viewer_cp.request_status AS recipient_status
         FROM messages m
         JOIN conversations c
           ON c.id = m.conversation_id
          AND c.conversation_type = 'direct'
         JOIN conversation_participants viewer_cp
           ON viewer_cp.conversation_id = m.conversation_id
          AND viewer_cp.user_id = $3::bigint
         WHERE m.id = $1::bigint
           AND m.conversation_id = $2::bigint
           AND m.sender_user_id <> $3::bigint`,
        [messageId, conversationId, auth.userId],
      );

      if (msgRes.rows.length === 0) {
        return {
          ok: false,
          error: {
            code: 'CONVERSATION_NOT_FOUND',
            message: 'Incoming message not found in an accessible conversation.',
            messageAr: 'الرسالة الواردة غير موجودة في محادثة متاحة.',
          },
        };
      }

      const senderId = String(msgRes.rows[0].sender_user_id);
      const recipientStatus = msgRes.rows[0].recipient_status;

      const sender = await this.rebac.findUserById(senderId);
      if (!sender || !this.rebac.isVisibleStatus(sender.accountStatus)) {
        return { ok: true, data: { delivered: false } };
      }

      if (await this.rebac.isBlockedEitherWay(auth.userId, senderId)) {
        return { ok: true, data: { delivered: false } };
      }

      if (recipientStatus !== 'accepted') {
        const rel = await this.rebac.getRelationship(auth.userId, senderId);
        if (!rel.isFriend) {
          return { ok: true, data: { delivered: false } };
        }
      }

      acked.add(dedupeKey);
      while (acked.size > 500) {
        const oldest = acked.values().next().value;
        if (oldest === undefined) break;
        acked.delete(oldest);
      }

      const deliveredAt = new Date().toISOString();
      const envelope: RealtimeEventEnvelope<'dm.delivered', RealtimeDmDeliveredPayload> = {
        eventId: `evt_${crypto.randomUUID()}`,
        type: REALTIME_EVENT_TYPES.DM_DELIVERED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: deliveredAt,
        entityId: messageId,
        actorId: auth.userId,
        payload: {
          conversationId,
          messageId,
          recipientUserId: auth.userId,
          deliveredAt,
        },
      };

      this.server.to(DomainEventBus.userRoom(senderId)).emit(REALTIME_ENVELOPE_EVENT, envelope);
      return { ok: true, data: { delivered: true, deliveredAt } };
    } catch (err) {
      this.telemetry?.recordProcessingError('handlerException');
      const structured = toStructuredErrorPayload(err);
      return { ok: false, error: structured.error };
    }
  }

  /**
   * Authenticated room subscription handler for Phase P3.
   * Strictly enforces server-side ReBAC authorization before granting membership to:
   *  - `post:{postId}`
   *  - `reel:{reelId}`
   *  - `group:{groupId}`
   *  - `group:{groupId}:mods`
   */
  @SubscribeMessage('room:join')
  async handleRoomJoin(
    @ConnectedSocket() client: YamnaSocket,
    @MessageBody() body: RealtimeRoomJoinRequest | undefined,
  ): Promise<RealtimeAckResponse<{ joined: string }>> {
    const auth = client.data.auth;
    if (!auth) {
      client.disconnect(true);
      return {
        ok: false,
        error: {
          code: 'AUTH_UNAUTHORIZED',
          message: 'Authentication required.',
          messageAr: 'يلزم تسجيل الدخول.',
        },
      };
    }

    const room = typeof body?.room === 'string' ? body.room.trim() : '';
    if (!room) {
      return {
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Room identifier is required.',
          messageAr: 'معرف الغرفة مطلوب.',
        },
      };
    }

    if (room.startsWith('user:') || room.startsWith('session:')) {
      this.telemetry?.recordProcessingError('roomJoinDenial');
      return {
        ok: false,
        error: {
          code: 'REALTIME_ROOM_FORBIDDEN',
          message: 'Personal rooms cannot be joined directly.',
          messageAr: 'لا يمكن الانضمام للغرف الشخصية مباشرة.',
        },
      };
    }

    const postMatch = room.match(POST_ROOM_REGEX);
    const reelMatch = room.match(REEL_ROOM_REGEX);
    const groupModsMatch = room.match(GROUP_MODS_ROOM_REGEX);
    const groupMatch = !groupModsMatch ? room.match(GROUP_ROOM_REGEX) : null;

    if (!postMatch && !reelMatch && !groupModsMatch && !groupMatch) {
      this.telemetry?.recordProcessingError('roomJoinDenial');
      return {
        ok: false,
        error: {
          code: 'REALTIME_ROOM_FORBIDDEN',
          message: 'Invalid room scope.',
          messageAr: 'نطاق الغرفة غير صالح.',
        },
      };
    }

    try {
      // 1. Post room authorization: post:{postId}
      if (postMatch) {
        const postId = postMatch[1];
        const postRes = await this.db.query<{
          author_user_id: string | number;
          group_id: string | number | null;
          audience: string;
          status: string;
        }>(
          `SELECT author_user_id, group_id, audience, status FROM posts WHERE id = $1`,
          [postId],
        );
        if (postRes.rows.length === 0 || postRes.rows[0].status.startsWith('deleted_')) {
          return {
            ok: false,
            error: {
              code: 'NOT_FOUND',
              message: 'Post not found.',
              messageAr: 'المنشور غير موجود.',
            },
          };
        }
        const post = postRes.rows[0];
        const authorId = String(post.author_user_id);
        const author = await this.rebac.findUserById(authorId);
        if (!author || !this.rebac.isVisibleStatus(author.accountStatus)) {
          return {
            ok: false,
            error: {
              code: 'NOT_FOUND',
              message: 'Post not found.',
              messageAr: 'المنشور غير موجود.',
            },
          };
        }
        const rel = await this.rebac.getRelationship(auth.userId, authorId);
        if (rel.viewerBlockedTarget || rel.targetBlockedViewer) {
          return {
            ok: false,
            error: {
              code: 'NOT_FOUND',
              message: 'Post not found.',
              messageAr: 'المنشور غير موجود.',
            },
          };
        }
        const canView = await this.canViewerAccessPost(auth.userId, post);
        if (!canView) {
          this.telemetry?.recordProcessingError('roomJoinDenial');
          return {
            ok: false,
            error: {
              code: 'POST_ROOM_FORBIDDEN',
              message: 'Access to this post room is denied.',
              messageAr: 'غير مصرح لك بالوصول لغرفة هذا المنشور.',
            },
          };
        }
        await client.join(room);
        return { ok: true, data: { joined: room } };
      }

      // 2. Reel room authorization: reel:{reelId}
      if (reelMatch) {
        const reelId = reelMatch[1];
        const rRes = await this.db.query<{
          author_user_id: string | number;
          audience: string;
          status: string;
        }>(
          `SELECT author_user_id, audience, status FROM reels WHERE id = $1`,
          [reelId],
        );
        if (rRes.rows.length === 0 || rRes.rows[0].status === 'removed') {
          return {
            ok: false,
            error: {
              code: 'NOT_FOUND',
              message: 'Reel not found.',
              messageAr: 'المقطع غير موجود.',
            },
          };
        }
        const reel = rRes.rows[0];
        const authorId = String(reel.author_user_id);
        const isSelf = authorId === auth.userId;
        if (reel.status === 'draft' && !isSelf) {
          return {
            ok: false,
            error: {
              code: 'NOT_FOUND',
              message: 'Reel not found.',
              messageAr: 'المقطع غير موجود.',
            },
          };
        }
        const author = await this.rebac.findUserById(authorId);
        if (!author || !this.rebac.isVisibleStatus(author.accountStatus)) {
          return {
            ok: false,
            error: {
              code: 'NOT_FOUND',
              message: 'Reel not found.',
              messageAr: 'المقطع غير موجود.',
            },
          };
        }
        const rel = await this.rebac.getRelationship(auth.userId, authorId);
        if (rel.viewerBlockedTarget || rel.targetBlockedViewer) {
          return {
            ok: false,
            error: {
              code: 'NOT_FOUND',
              message: 'Reel not found.',
              messageAr: 'المقطع غير موجود.',
            },
          };
        }
        const canView =
          isSelf ||
          (reel.status === 'published' &&
            this.rebac.canViewPost(author, reel.audience as PostAudience, 'published', rel));
        if (!canView) {
          this.telemetry?.recordProcessingError('roomJoinDenial');
          return {
            ok: false,
            error: {
              code: 'REEL_ROOM_FORBIDDEN',
              message: 'Access to this reel room is denied.',
              messageAr: 'غير مصرح لك بالوصول لغرفة هذا المقطع.',
            },
          };
        }
        await client.join(room);
        return { ok: true, data: { joined: room } };
      }

      // 3. Group mods room: group:{groupId}:mods
      if (groupModsMatch) {
        const groupId = groupModsMatch[1];
        const gRes = await this.db.query<{ status: string }>(
          `SELECT status FROM groups WHERE id = $1`,
          [groupId],
        );
        if (gRes.rows.length === 0 || gRes.rows[0].status === 'suspended') {
          return {
            ok: false,
            error: {
              code: 'NOT_FOUND',
              message: 'Group not found.',
              messageAr: 'المجموعة غير موجودة.',
            },
          };
        }
        const memRes = await this.db.query<{
          membership_status: string;
          member_role: string;
        }>(
          `SELECT membership_status, member_role FROM group_memberships
           WHERE group_id = $1 AND user_id = $2`,
          [groupId, auth.userId],
        );
        if (
          memRes.rows.length === 0 ||
          memRes.rows[0].membership_status !== 'active' ||
          !['admin', 'moderator'].includes(memRes.rows[0].member_role)
        ) {
          this.telemetry?.recordProcessingError('roomJoinDenial');
          return {
            ok: false,
            error: {
              code: 'GROUP_MODS_ROOM_FORBIDDEN',
              message: 'Moderator role required to join mods room.',
              messageAr: 'رتبة مشرف مطلوبة للانضمام لغرفة المشرفين.',
            },
          };
        }
        await client.join(room);
        return { ok: true, data: { joined: room } };
      }

      // 4. Group room: group:{groupId}
      if (groupMatch) {
        const groupId = groupMatch[1];
        const gRes = await this.db.query<{
          privacy_type: 'public' | 'private';
          status: string;
        }>(
          `SELECT privacy_type, status FROM groups WHERE id = $1`,
          [groupId],
        );
        if (gRes.rows.length === 0 || gRes.rows[0].status === 'suspended') {
          return {
            ok: false,
            error: {
              code: 'NOT_FOUND',
              message: 'Group not found.',
              messageAr: 'المجموعة غير موجودة.',
            },
          };
        }
        const group = gRes.rows[0];
        const memRes = await this.db.query<{
          membership_status: string;
        }>(
          `SELECT membership_status FROM group_memberships
           WHERE group_id = $1 AND user_id = $2`,
          [groupId, auth.userId],
        );
        const mem = memRes.rows[0];
        if (mem && mem.membership_status === 'banned') {
          this.telemetry?.recordProcessingError('roomJoinDenial');
          return {
            ok: false,
            error: {
              code: 'GROUP_MEMBER_BANNED',
              message: 'You are banned from this group.',
              messageAr: 'تم حظرك من هذه المجموعة.',
            },
          };
        }
        if (group.privacy_type === 'private' && (!mem || mem.membership_status !== 'active')) {
          this.telemetry?.recordProcessingError('roomJoinDenial');
          return {
            ok: false,
            error: {
              code: 'GROUP_PRIVATE_MEMBERS_ONLY',
              message: 'Only active members can join private group room.',
              messageAr: 'غرفة المجموعة الخاصة متاحة للأعضاء النشطين فقط.',
            },
          };
        }
        await client.join(room);
        return { ok: true, data: { joined: room } };
      }

      return {
        ok: false,
        error: {
          code: 'REALTIME_ROOM_FORBIDDEN',
          message: 'Unsupported room subscription.',
          messageAr: 'اشتراك الغرفة غير مدعوم.',
        },
      };
    } catch (err) {
      this.telemetry?.recordProcessingError('handlerException');
      const structured = toStructuredErrorPayload(err);
      return { ok: false, error: structured.error };
    }
  }

  /**
   * Explicit client room departure handler.
   */
  @SubscribeMessage('room:leave')
  async handleRoomLeave(
    @ConnectedSocket() client: YamnaSocket,
    @MessageBody() body: RealtimeRoomLeaveRequest | undefined,
  ): Promise<RealtimeAckResponse<{ left: string }>> {
    const auth = client.data.auth;
    if (!auth) {
      client.disconnect(true);
      return {
        ok: false,
        error: {
          code: 'AUTH_UNAUTHORIZED',
          message: 'Authentication required.',
          messageAr: 'يلزم تسجيل الدخول.',
        },
      };
    }

    const room = typeof body?.room === 'string' ? body.room.trim() : '';
    if (!room) {
      return {
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Room identifier is required.',
          messageAr: 'معرف الغرفة مطلوب.',
        },
      };
    }

    if (room.startsWith('user:') || room.startsWith('session:')) {
      return {
        ok: false,
        error: {
          code: 'REALTIME_ROOM_FORBIDDEN',
          message: 'Personal rooms cannot be left directly.',
          messageAr: 'لا يمكن مغادرة الغرف الشخصية مباشرة.',
        },
      };
    }

    await client.leave(room);
    return { ok: true, data: { left: room } };
  }

  /**
   * Routine 30-second presence heartbeat handler.
   * ZERO database queries — pure O(1) in-memory timestamp update for multi-socket presence sync.
   */
  @SubscribeMessage('presence:heartbeat')
  handlePresenceHeartbeat(
    @ConnectedSocket() client: YamnaSocket,
  ): RealtimeAckResponse<{ alive: boolean; serverTime: string }> {
    const auth = client.data.auth;
    if (!auth) {
      client.disconnect(true);
      return {
        ok: false,
        error: {
          code: 'AUTH_UNAUTHORIZED',
          message: 'Authentication required.',
          messageAr: 'يلزم تسجيل الدخول.',
        },
      };
    }

    const ts = this.presence.recordHeartbeat(auth.userId, client.id);
    return {
      ok: true,
      data: {
        alive: true,
        serverTime: new Date(ts).toISOString(),
      },
    };
  }

  /**
   * Initial presence synchronization requested by a client.
   * Returns online status of mutual friends who have opted in and are currently active.
   */
  @SubscribeMessage('presence:sync')
  async handlePresenceSync(
    @ConnectedSocket() client: YamnaSocket,
  ): Promise<RealtimeAckResponse<{ onlineUserIds: string[] }>> {
    const auth = client.data.auth;
    if (!auth) {
      return {
        ok: false,
        error: {
          code: 'AUTH_UNAUTHORIZED',
          message: 'Authentication required.',
          messageAr: 'يلزم تسجيل الدخول.',
        },
      };
    }

    try {
      const eligibleFriends = await this.rebac.findEligiblePresenceRecipients(auth.userId);
      const onlineUserIds = eligibleFriends.filter((fid) =>
        this.presence.isEffectivelyOnline(fid),
      );
      return { ok: true, data: { onlineUserIds } };
    } catch (err) {
      this.telemetry?.recordProcessingError('handlerException');
      const structured = toStructuredErrorPayload(err);
      return { ok: false, error: structured.error };
    }
  }

  // ===========================================================================
  // Phase 2H: Canonical 1:1 Calling Socket.IO Signaling (CONF-04 Exact Names ONLY!)
  // ===========================================================================

  private validateUuidCallId(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)
      ? trimmed
      : null;
  }

  @SubscribeMessage('call:ringing')
  async handleCallRinging(
    @ConnectedSocket() client: YamnaSocket,
    @MessageBody() body: { callId?: string },
  ): Promise<RealtimeAckResponse<Record<string, unknown>>> {
    const auth = client.data.auth;
    if (!auth) return { ok: false, error: { code: 'AUTH_UNAUTHORIZED', message: 'Authentication required.', messageAr: 'يلزم تسجيل الدخول.' } };
    const callId = this.validateUuidCallId(body?.callId);
    if (!callId || !this.calling) return { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Valid callId UUID is required.', messageAr: 'معرف المكالمة غير صالح.' } };
    try {
      const data = await this.calling.markRinging(auth, callId);
      return { ok: true, data: data as unknown as Record<string, unknown> };
    } catch (err) {
      return { ok: false, error: toStructuredErrorPayload(err).error };
    }
  }

  @SubscribeMessage('call:accept')
  async handleCallAccept(
    @ConnectedSocket() client: YamnaSocket,
    @MessageBody() body: { callId?: string },
  ): Promise<RealtimeAckResponse<Record<string, unknown>>> {
    const auth = client.data.auth;
    if (!auth) return { ok: false, error: { code: 'AUTH_UNAUTHORIZED', message: 'Authentication required.', messageAr: 'يلزم تسجيل الدخول.' } };
    const callId = this.validateUuidCallId(body?.callId);
    if (!callId || !this.calling) return { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Valid callId UUID is required.', messageAr: 'معرف المكالمة غير صالح.' } };
    try {
      const data = await this.calling.acceptCall(auth, callId);
      return { ok: true, data: data as unknown as Record<string, unknown> };
    } catch (err) {
      return { ok: false, error: toStructuredErrorPayload(err).error };
    }
  }

  @SubscribeMessage('call:reject')
  async handleCallReject(
    @ConnectedSocket() client: YamnaSocket,
    @MessageBody() body: { callId?: string },
  ): Promise<RealtimeAckResponse<Record<string, unknown>>> {
    const auth = client.data.auth;
    if (!auth) return { ok: false, error: { code: 'AUTH_UNAUTHORIZED', message: 'Authentication required.', messageAr: 'يلزم تسجيل الدخول.' } };
    const callId = this.validateUuidCallId(body?.callId);
    if (!callId || !this.calling) return { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Valid callId UUID is required.', messageAr: 'معرف المكالمة غير صالح.' } };
    try {
      const data = await this.calling.rejectCall(auth, callId);
      return { ok: true, data: data as unknown as Record<string, unknown> };
    } catch (err) {
      return { ok: false, error: toStructuredErrorPayload(err).error };
    }
  }

  @SubscribeMessage('call:end')
  async handleCallEnd(
    @ConnectedSocket() client: YamnaSocket,
    @MessageBody() body: { callId?: string; reason?: string },
  ): Promise<RealtimeAckResponse<Record<string, unknown>>> {
    const auth = client.data.auth;
    if (!auth) return { ok: false, error: { code: 'AUTH_UNAUTHORIZED', message: 'Authentication required.', messageAr: 'يلزم تسجيل الدخول.' } };
    const callId = this.validateUuidCallId(body?.callId);
    if (!callId || !this.calling) return { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Valid callId UUID is required.', messageAr: 'معرف المكالمة غير صالح.' } };
    try {
      const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 40) : undefined;
      const data = await this.calling.endCall(auth, callId, reason);
      return { ok: true, data: data as unknown as Record<string, unknown> };
    } catch (err) {
      return { ok: false, error: toStructuredErrorPayload(err).error };
    }
  }

  @SubscribeMessage('call:signal')
  async handleCallSignal(
    @ConnectedSocket() client: YamnaSocket,
    @MessageBody() body: { callId?: string; kind?: string; payload?: unknown },
  ): Promise<RealtimeAckResponse<Record<string, unknown>>> {
    const auth = client.data.auth;
    if (!auth) return { ok: false, error: { code: 'AUTH_UNAUTHORIZED', message: 'Authentication required.', messageAr: 'يلزم تسجيل الدخول.' } };
    const callId = this.validateUuidCallId(body?.callId);
    const kind = body?.kind;
    if (
      !callId ||
      !this.calling ||
      (kind !== 'sdp_offer' && kind !== 'sdp_answer' && kind !== 'ice_candidate' && kind !== 'ice_restart')
    ) {
      return {
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Valid callId and kind (sdp_offer|sdp_answer|ice_candidate|ice_restart) are required.',
          messageAr: 'معرف المكالمة ونوع الإشارة مطلوبان.',
        },
      };
    }
    try {
      const data = await this.calling.relaySignal(auth, callId, kind as CallSignalKind, body?.payload);
      return { ok: true, data: data as unknown as Record<string, unknown> };
    } catch (err) {
      return { ok: false, error: toStructuredErrorPayload(err).error };
    }
  }

  @SubscribeMessage('call:connected')
  async handleCallConnected(
    @ConnectedSocket() client: YamnaSocket,
    @MessageBody() body: { callId?: string },
  ): Promise<RealtimeAckResponse<Record<string, unknown>>> {
    const auth = client.data.auth;
    if (!auth) return { ok: false, error: { code: 'AUTH_UNAUTHORIZED', message: 'Authentication required.', messageAr: 'يلزم تسجيل الدخول.' } };
    const callId = this.validateUuidCallId(body?.callId);
    if (!callId || !this.calling) return { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Valid callId UUID is required.', messageAr: 'معرف المكالمة غير صالح.' } };
    try {
      const data = await this.calling.markConnected(auth, callId);
      return { ok: true, data: data as unknown as Record<string, unknown> };
    } catch (err) {
      return { ok: false, error: toStructuredErrorPayload(err).error };
    }
  }

  onModuleDestroy(): void {
    this.unsubMessages?.();
    this.unsubMessages = null;
    this.unsubDisconnects?.();
    this.unsubDisconnects = null;
    this.unsubEvictions?.();
    this.unsubEvictions = null;

    for (const timer of this.expiryTimers.values()) {
      clearTimeout(timer);
    }
    this.expiryTimers.clear();
    this.typingThrottleBySocket.clear();
    this.deliveredAckBySocket.clear();

    for (const item of this.reactionThrottleTimers.values()) {
      clearTimeout(item.timer);
    }
    this.reactionThrottleTimers.clear();

    if (this.server && typeof this.server.disconnectSockets === 'function') {
      this.server.disconnectSockets(true);
    }
  }
}
