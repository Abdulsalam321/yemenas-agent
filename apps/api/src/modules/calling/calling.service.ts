import { Inject, Injectable } from '@nestjs/common';
import {
  REALTIME_EVENT_TYPES,
  RealtimeCallInvitedPayload,
  RealtimeCallSignalPayload,
  RealtimeCallStatePayload,
} from '@yamna/shared';
import crypto from 'crypto';
import { AppConfig } from '../../kernel/config';
import { APP_CONFIG } from '../../kernel/crypto.service';
import { DatabaseService, DbExecutor } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { RateLimitService } from '../../kernel/rate-limit.service';
import { AuthContext } from '../../kernel/request-context';
import { MessagingPolicyService } from '../messaging/messaging-policy.service';
import { MessagingRepository } from '../messaging/messaging.repository';
import { DomainEventBus } from '../realtime/domain-event-bus.service';

export type CallType = 'voice' | 'video';
export type CallState =
  | 'initiated'
  | 'ringing'
  | 'active'
  | 'ended'
  | 'rejected'
  | 'missed'
  | 'cancelled'
  | 'failed';
export type CallSignalKind = 'sdp_offer' | 'sdp_answer' | 'ice_candidate' | 'ice_restart';

const INLINE_SIGNAL_MAX_BYTES = 6_000;
const POINTER_SIGNAL_MAX_BYTES = 32_768;

export interface CallDto {
  callId: string;
  conversationId: string;
  callType: CallType;
  callerUserId: string;
  calleeUserId: string;
  callerSessionId: string | null;
  calleeSessionId: string | null;
  state: CallState;
  endReason: string | null;
  ringExpiresAt: string;
  startedAt: string | null;
  endedAt: string | null;
  durationSeconds: number | null;
  createdAt: string;
}

export interface IceServerEntry {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface IceServersResponseDto {
  iceServers: IceServerEntry[];
  ttlSeconds: number;
  expiresAt: string;
  relayPolicy: {
    deniedCidrs: string[];
    ephemeralCredentials: true;
  };
}

interface CallRow {
  id: string;
  conversation_id: string | number;
  call_type: CallType;
  caller_user_id: string | number;
  callee_user_id: string | number;
  caller_session_id: string | number | null;
  callee_session_id: string | number | null;
  state: CallState;
  end_reason: string | null;
  ring_expires_at: string | Date;
  started_at: string | Date | null;
  ended_at: string | Date | null;
  duration_seconds: number | null;
  created_at: string | Date;
}

/**
 * Phase 2H Individual 1:1 Voice & Video Calling Service.
 *
 * Architectural & Security Invariants:
 *  - Strictly 1:1 direct accepted conversations ONLY (NO group calls, NO SFU, NO call recording!).
 *  - SOLE call initiation entrypoint is REST `POST /conversations/:conversationId/calls` (`CONF-04`).
 *  - `call_active_participants (user_id PK)` inserted in strict `user_id ASC` order enforces
 *    1 active call per user across ALL conversations atomically without deadlocks (`CONF-03`).
 *  - `who_can_call` (`CHAT-DEC-05` Option A) + bilateral blocks + isolated call rate limits (`CHAT-DEC-08`).
 *  - Ephemeral HMAC-SHA1 Coturn REST credentials (`ttl = 600s`, secret NEVER exposed to clients/logs).
 *  - Bound-session signaling (`session:{targetSessionId}`) with 6 KB inline / 32 KB pointer-fetch split.
 */
@Injectable()
export class CallingService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(RateLimitService) private readonly rateLimit: RateLimitService,
    @Inject(MessagingRepository) private readonly msgRepo: MessagingRepository,
    @Inject(MessagingPolicyService) private readonly msgPolicy: MessagingPolicyService,
    @Inject(DomainEventBus) private readonly eventBus: DomainEventBus,
  ) {}

  /**
   * Mints short-lived RFC 8489 / Coturn REST ephemeral TURN credentials via HMAC-SHA1.
   * Secret remains strictly server-side; never logged or exposed to frontend bundles.
   */
  issueIceServers(auth: AuthContext): IceServersResponseDto {
    this.msgPolicy.assertAccountCanRead(auth);
    const ttl = this.config.calling.turnCredentialTtlSeconds;
    const expiryUnix = Math.floor(Date.now() / 1000) + ttl;
    const username = `${expiryUnix}:${auth.userId}`;
    const credential = crypto
      .createHmac('sha1', this.config.calling.turnSharedSecret)
      .update(username)
      .digest('base64');

    const stunUrls = this.config.calling.turnUrls.filter((u) => u.startsWith('stun:'));
    const turnUrls = this.config.calling.turnUrls.filter((u) => u.startsWith('turn:') || u.startsWith('turns:'));

    const iceServers: IceServerEntry[] = [];
    if (stunUrls.length > 0) {
      iceServers.push({ urls: stunUrls });
    }
    if (turnUrls.length > 0) {
      iceServers.push({ urls: turnUrls, username, credential });
    }

    return {
      iceServers,
      ttlSeconds: ttl,
      expiresAt: new Date(expiryUnix * 1000).toISOString(),
      relayPolicy: {
        deniedCidrs: [
          '127.0.0.0/8',
          '10.0.0.0/8',
          '172.16.0.0/12',
          '192.168.0.0/16',
          '169.254.0.0/16',
          '224.0.0.0/4',
          '::1/128',
          'fc00::/7',
          'fe80::/10',
        ],
        ephemeralCredentials: true,
      },
    };
  }

  /**
   * SOLE canonical call-initiation entrypoint (`CONF-04`: POST /conversations/:conversationId/calls).
   */
  async initiateCall(
    auth: AuthContext,
    conversationId: string,
    callType: CallType,
  ): Promise<CallDto> {
    this.msgPolicy.assertAccountCanWrite(auth);
    const access = await this.msgPolicy.resolveDirectConversationAccess(auth.userId, conversationId);

    // Strictly accepted 1:1 conversations ONLY (no calling on pending/declined requests per CHAT-DEC-05!)
    if (
      !access.relationship.isFriend &&
      (access.viewerRow.request_status !== 'accepted' || access.peerRow.request_status !== 'accepted')
    ) {
      throw Errors.conflict(
        'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED',
        'Calls are permitted only in accepted 1:1 conversations.',
        'المكالمات مسموحة فقط في المحادثات الفردية المقبولة.',
      );
    }

    const peerId = access.peer.id;
    return this.db.transaction(async (tx) => {
      // Lock conversation + re-verify peer visibility, blocks, friendship & who_can_call privacy atomically
      const conv = await this.msgRepo.lockConversationById(conversationId, tx);
      if (!conv || conv.conversation_type !== 'direct') {
        throw Errors.conflict(
          'DIRECT_CALL_ONLY',
          'Only 1:1 direct conversations support voice and video calls.',
          'المكالمات الصوتية والمرئية مدعومة في المحادثات الفردية فقط.',
        );
      }

      const resolved = await this.msgPolicy.resolveDirectPeer(auth.userId, peerId, tx);
      const whoCanCall = resolved.targetPrivacy.whoCanCall;
      if (whoCanCall === 'no_one') {
        throw Errors.forbidden(
          'CALL_NOT_ALLOWED',
          'This user does not accept incoming calls.',
          'هذا المستخدم لا يقبل المكالمات الواردة.',
        );
      }
      if (whoCanCall === 'friends_only' && !resolved.relationship.isFriend) {
        throw Errors.forbidden(
          'CALL_NOT_ALLOWED',
          'This user only accepts calls from friends.',
          'هذا المستخدم يقبل المكالمات من الأصدقاء فقط.',
        );
      }

      // Isolated calling rate limits (CHAT-DEC-08: 5/60s, 30/3600s — zero auth_rate_limits coupling!)
      await this.rateLimit.assertAndConsumeMessagingQuota(tx, {
        bucketKey: `call:invite_min:${auth.userId}`,
        maxCount: this.config.messagingRateLimits.callInviteMinuteMax,
        windowSeconds: 60,
        errorCode: 'CALL_RATE_LIMITED',
        messages: {
          en: 'Too many call attempts per minute. Please wait before calling again.',
          ar: 'تم تجاوز الحد الأقصى لمحاولات الاتصال في الدقيقة. يرجى الانتظار.',
        },
      });
      await this.rateLimit.assertAndConsumeMessagingQuota(tx, {
        bucketKey: `call:invite_hr:${auth.userId}`,
        maxCount: this.config.messagingRateLimits.callInviteHourlyMax,
        windowSeconds: 3600,
        errorCode: 'CALL_RATE_LIMITED',
        messages: {
          en: 'Hourly call invitation limit reached. Please try again later.',
          ar: 'تم بلوغ الحد الأقصى للمكالمات في الساعة. يرجى المحاولة لاحقًا.',
        },
      });

      const callId = crypto.randomUUID();
      const ringExpiresAt = new Date(Date.now() + this.config.calling.ringTimeoutSeconds * 1000).toISOString();

      let inserted: CallRow;
      try {
        const insCall = await tx.query<CallRow>(
          `INSERT INTO calls (
             id, conversation_id, call_type, caller_user_id, callee_user_id,
             caller_session_id, state, ring_expires_at
           )
           VALUES ($1::uuid, $2::bigint, $3, $4::bigint, $5::bigint, $6::bigint, 'initiated', $7)
           RETURNING *`,
          [callId, conversationId, callType, auth.userId, peerId, auth.sessionId, ringExpiresAt],
        );
        inserted = insCall.rows[0];
      } catch (err: unknown) {
        if ((err as { code?: string })?.code === '23505') {
          throw Errors.conflict(
            'CALL_ALREADY_IN_PROGRESS',
            'An active call is already in progress in this conversation.',
            'توجد مكالمة نشطة بالفعل في هذه المحادثة.',
          );
        }
        throw err;
      }

      // CONF-03: Insert caller & callee into `call_active_participants` in strict `user_id ASC` order!
      const participants = [
        { userId: auth.userId, role: 'caller' as const, sessionId: auth.sessionId },
        { userId: peerId, role: 'callee' as const, sessionId: null as string | null },
      ].sort((a, b) => (BigInt(a.userId) < BigInt(b.userId) ? -1 : 1));

      for (const p of participants) {
        try {
          await tx.query(
            `INSERT INTO call_active_participants (user_id, call_id, role, session_id)
             VALUES ($1::bigint, $2::uuid, $3, $4::bigint)`,
            [p.userId, callId, p.role, p.sessionId],
          );
        } catch (err: unknown) {
          if ((err as { code?: string })?.code === '23505') {
            if (p.userId === auth.userId) {
              throw Errors.conflict(
                'CALL_ALREADY_IN_PROGRESS',
                'You already have an active call in progress.',
                'لديك مكالمة نشطة بالفعل.',
              );
            }
            throw Errors.conflict(
              'CALLEE_BUSY',
              'The other user is currently on another call.',
              'المستخدم الآخر مشغول حاليًا في مكالمة أخرى.',
            );
          }
          throw err;
        }
      }

      await tx.query(
        `INSERT INTO call_events (call_id, actor_user_id, event_type, metadata_json)
         VALUES ($1::uuid, $2::bigint, 'initiated', $3::jsonb)`,
        [callId, auth.userId, JSON.stringify({ callType, callerSessionId: auth.sessionId })],
      );

      const invitePayload: RealtimeCallInvitedPayload = {
        callId,
        conversationId,
        callType,
        callerUserId: auth.userId,
        calleeUserId: peerId,
        ringExpiresAt,
        createdAt: new Date(inserted.created_at).toISOString(),
      };
      await this.eventBus.publishAfterCommit(
        tx,
        { rooms: [DomainEventBus.userRoom(peerId)] },
        {
          type: REALTIME_EVENT_TYPES.CALL_INVITED,
          entityId: callId,
          actorId: auth.userId,
          payload: invitePayload,
        },
      );

      return this.toDto(inserted);
    });
  }

  async markRinging(auth: AuthContext, callId: string): Promise<CallDto> {
    return this.db.transaction(async (tx) => {
      const call = await this.lockCallForParticipant(callId, auth.userId, tx);
      if (String(call.callee_user_id) !== auth.userId) {
        throw Errors.forbidden('CALL_ACTION_FORBIDDEN', 'Only the callee can acknowledge ringing.', 'يمكن للمستقبل فقط إرسال حالة الرنين.');
      }
      if (call.state !== 'initiated' && call.state !== 'ringing') {
        throw Errors.conflict('CALL_NOT_RINGING', 'Call is no longer awaiting answer.', 'المكالمة لم تعد في حالة انتظار.');
      }
      if (new Date(call.ring_expires_at).getTime() <= Date.now()) {
        throw Errors.conflict('CALL_RING_EXPIRED', 'Call ringing window has expired.', 'انتهت مهلة رنين المكالمة.');
      }

      const upd = await tx.query<CallRow>(
        `UPDATE calls SET state = 'ringing', updated_at = NOW() WHERE id = $1::uuid RETURNING *`,
        [callId],
      );
      await tx.query(
        `INSERT INTO call_events (call_id, actor_user_id, event_type, metadata_json)
         VALUES ($1::uuid, $2::bigint, 'ringing', $3::jsonb)`,
        [callId, auth.userId, JSON.stringify({ sessionId: auth.sessionId })],
      );

      const targetRooms = call.caller_session_id
        ? [DomainEventBus.sessionRoom(String(call.caller_session_id))]
        : [DomainEventBus.userRoom(String(call.caller_user_id))];

      await this.eventBus.publishAfterCommit(
        tx,
        { rooms: targetRooms },
        {
          type: REALTIME_EVENT_TYPES.CALL_RINGING,
          entityId: callId,
          actorId: auth.userId,
          payload: {
            callId,
            conversationId: String(call.conversation_id),
            state: 'ringing',
            actorUserId: auth.userId,
            occurredAt: new Date().toISOString(),
          } satisfies RealtimeCallStatePayload,
        },
      );

      return this.toDto(upd.rows[0]);
    });
  }

  async acceptCall(auth: AuthContext, callId: string): Promise<CallDto> {
    this.msgPolicy.assertAccountCanWrite(auth);
    return this.db.transaction(async (tx) => {
      const call = await this.lockCallForParticipant(callId, auth.userId, tx);
      if (String(call.callee_user_id) !== auth.userId) {
        throw Errors.forbidden('CALL_ACTION_FORBIDDEN', 'Only the callee can accept this call.', 'يمكن للمستقبل فقط قبول المكالمة.');
      }
      if (call.state !== 'initiated' && call.state !== 'ringing') {
        throw Errors.conflict('CALL_ALREADY_HANDLED', 'Call has already been answered or ended.', 'تمت معالجة هذه المكالمة مسبقًا.');
      }
      if (new Date(call.ring_expires_at).getTime() <= Date.now()) {
        throw Errors.conflict('CALL_RING_EXPIRED', 'Call ringing window has expired.', 'انتهت مهلة رنين المكالمة.');
      }
      // Re-verify live bilateral block before activating call!
      await this.msgPolicy.resolveDirectPeer(auth.userId, String(call.caller_user_id), tx);

      const upd = await tx.query<CallRow>(
        `UPDATE calls
         SET state = 'active',
             callee_session_id = $2::bigint,
             started_at = NOW(),
             updated_at = NOW()
         WHERE id = $1::uuid
         RETURNING *`,
        [callId, auth.sessionId],
      );
      await tx.query(
        `UPDATE call_active_participants
         SET session_id = $2::bigint
         WHERE user_id = $1::bigint AND call_id = $3::uuid`,
        [auth.userId, auth.sessionId, callId],
      );
      await tx.query(
        `INSERT INTO call_events (call_id, actor_user_id, event_type, metadata_json)
         VALUES ($1::uuid, $2::bigint, 'accepted', $3::jsonb)`,
        [callId, auth.userId, JSON.stringify({ calleeSessionId: auth.sessionId })],
      );

      const nowIso = new Date().toISOString();
      const acceptedPayload: RealtimeCallStatePayload = {
        callId,
        conversationId: String(call.conversation_id),
        state: 'active',
        actorUserId: auth.userId,
        acceptedBySessionId: auth.sessionId,
        occurredAt: nowIso,
      };
      const boundRooms = [
        call.caller_session_id
          ? DomainEventBus.sessionRoom(String(call.caller_session_id))
          : DomainEventBus.userRoom(String(call.caller_user_id)),
        DomainEventBus.sessionRoom(auth.sessionId),
      ];
      await this.eventBus.publishAfterCommit(
        tx,
        { rooms: boundRooms },
        {
          type: REALTIME_EVENT_TYPES.CALL_ACCEPTED,
          entityId: callId,
          actorId: auth.userId,
          payload: acceptedPayload,
        },
      );

      // Multi-device callee reconciliation: notify callee's OTHER sessions that call was answered elsewhere!
      await this.eventBus.publishAfterCommit(
        tx,
        { rooms: [DomainEventBus.userRoom(auth.userId)] },
        {
          type: REALTIME_EVENT_TYPES.CALL_ANSWERED_ELSEWHERE,
          entityId: callId,
          actorId: auth.userId,
          payload: acceptedPayload,
        },
      );

      return this.toDto(upd.rows[0]);
    });
  }

  async rejectCall(auth: AuthContext, callId: string): Promise<CallDto> {
    return this.terminateCall(auth, callId, 'rejected', 'callee_rejected');
  }

  async endCall(auth: AuthContext, callId: string, reason?: string): Promise<CallDto> {
    return this.terminateCall(auth, callId, 'auto', reason ?? 'hangup');
  }

  async markConnected(auth: AuthContext, callId: string): Promise<{ callId: string; connected: true }> {
    return this.db.transaction(async (tx) => {
      const call = await this.lockCallForParticipant(callId, auth.userId, tx);
      if (call.state !== 'active') {
        throw Errors.conflict('CALL_NOT_ACTIVE', 'Call is not active.', 'المكالمة غير نشطة.');
      }
      this.assertBoundSession(call, auth);
      await tx.query(
        `INSERT INTO call_events (call_id, actor_user_id, event_type, metadata_json)
         VALUES ($1::uuid, $2::bigint, 'media_connected', $3::jsonb)`,
        [callId, auth.userId, JSON.stringify({ sessionId: auth.sessionId })],
      );
      return { callId, connected: true };
    });
  }

  /**
   * Relays WebRTC SDP/ICE signaling (`sdp_offer`, `sdp_answer`, `ice_candidate`, `ice_restart`)
   * strictly between bound sessions with 6 KB inline / 32 KB pointer-fetch overflow protection!
   */
  async relaySignal(
    auth: AuthContext,
    callId: string,
    kind: CallSignalKind,
    payload: unknown,
  ): Promise<{ relayed: true; oversized: boolean; signalId?: string }> {
    const serialized = JSON.stringify(payload ?? {});
    const byteSize = Buffer.byteLength(serialized, 'utf8');
    if (byteSize > POINTER_SIGNAL_MAX_BYTES) {
      throw Errors.validation([
        { path: 'payload', message: `Signaling payload exceeds ${POINTER_SIGNAL_MAX_BYTES} bytes maximum.` },
      ]);
    }

    return this.db.transaction(async (tx) => {
      const call = await this.lockCallForParticipant(callId, auth.userId, tx);
      if (call.state !== 'initiated' && call.state !== 'ringing' && call.state !== 'active') {
        throw Errors.conflict('CALL_ENDED', 'Cannot relay signals on a terminated call.', 'لا يمكن إرسال إشارات لمكالمة منتهية.');
      }

      const isCaller = String(call.caller_user_id) === auth.userId;
      const peerUserId = isCaller ? String(call.callee_user_id) : String(call.caller_user_id);

      // Re-verify bilateral block live before relaying signaling packets!
      await this.msgPolicy.resolveDirectPeer(auth.userId, peerUserId, tx);

      // Enforce exact bound session ownership (once bound, unbound tabs/devices are rejected 403!)
      this.assertBoundSession(call, auth);

      const targetSessionId = isCaller
        ? call.callee_session_id !== null
          ? String(call.callee_session_id)
          : null
        : call.caller_session_id !== null
          ? String(call.caller_session_id)
          : null;

      // Once call is active, target session MUST be bound; pre-accept sdp_offer may target callee's user room
      if (!targetSessionId && (call.state === 'active' || kind !== 'sdp_offer')) {
        throw Errors.conflict(
          'CALL_PEER_SESSION_UNBOUND',
          'Peer session has not accepted this call yet.',
          'جلسة الطرف الآخر لم تقبل المكالمة بعد.',
        );
      }

      const targetRoom = targetSessionId
        ? DomainEventBus.sessionRoom(targetSessionId)
        : DomainEventBus.userRoom(peerUserId);

      let signalId: string | undefined;
      let oversized = false;
      let wsPayload: RealtimeCallSignalPayload;

      if (byteSize > INLINE_SIGNAL_MAX_BYTES) {
        oversized = true;
        signalId = crypto.randomUUID();
        const expiresAt = new Date(Date.now() + 60_000).toISOString();
        await tx.query(
          `INSERT INTO call_signal_payloads (
             id, call_id, sender_user_id, target_user_id, target_session_id, kind, payload_json, expires_at
           )
           VALUES ($1::uuid, $2::uuid, $3::bigint, $4::bigint, $5::bigint, $6, $7::jsonb, $8)`,
          [signalId, callId, auth.userId, peerUserId, targetSessionId, kind, serialized, expiresAt],
        );
        wsPayload = {
          callId,
          conversationId: String(call.conversation_id),
          fromUserId: auth.userId,
          fromSessionId: auth.sessionId,
          kind,
          signalId,
          oversized: true,
        };
      } else {
        wsPayload = {
          callId,
          conversationId: String(call.conversation_id),
          fromUserId: auth.userId,
          fromSessionId: auth.sessionId,
          kind,
          payload,
          oversized: false,
        };
      }

      if (kind === 'ice_restart') {
        await tx.query(
          `INSERT INTO call_events (call_id, actor_user_id, event_type, metadata_json)
           VALUES ($1::uuid, $2::bigint, 'ice_restart', '{}'::jsonb)`,
          [callId, auth.userId],
        );
      }

      await this.eventBus.publishAfterCommit(
        tx,
        { rooms: [targetRoom] },
        {
          type: REALTIME_EVENT_TYPES.CALL_SIGNAL,
          entityId: callId,
          actorId: auth.userId,
          payload: wsPayload,
        },
      );

      return { relayed: true, oversized, signalId };
    });
  }

  /**
   * Pointer-fetch endpoint for oversized SDP (> 6,000 bytes, <= 32,768 bytes) strictly bound to active session!
   */
  async fetchOversizedSignal(auth: AuthContext, callId: string, signalId: string) {
    this.msgPolicy.assertAccountCanRead(auth);
    const res = await this.db.query<{
      id: string;
      call_id: string;
      sender_user_id: string | number;
      target_user_id: string | number;
      target_session_id: string | number | null;
      kind: CallSignalKind;
      payload_json: unknown;
      expires_at: string | Date;
    }>(
      `SELECT id, call_id, sender_user_id, target_user_id, target_session_id, kind, payload_json, expires_at
       FROM call_signal_payloads
       WHERE id = $1::uuid AND call_id = $2::uuid`,
      [signalId, callId],
    );
    if (res.rows.length === 0) {
      throw Errors.notFound('Call signal payload not found.', 'حمولة إشارة المكالمة غير موجودة.');
    }
    const row = res.rows[0];
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      throw Errors.notFound('Call signal payload has expired.', 'انتهت صلاحية إشارة المكالمة.');
    }
    if (String(row.target_user_id) !== auth.userId) {
      throw Errors.forbidden('CALL_SIGNAL_FORBIDDEN', 'You are not the intended recipient of this signal.', 'أنت لست المستلم المصرح له بهذه الإشارة.');
    }
    if (row.target_session_id !== null && String(row.target_session_id) !== auth.sessionId) {
      throw Errors.forbidden(
        'CALL_SESSION_MISMATCH',
        'Signal payload is bound to a different active call session.',
        'إشارة المكالمة مرتبطة بجلسة جهاز آخر.',
      );
    }

    return {
      signalId: row.id,
      callId: row.call_id,
      fromUserId: String(row.sender_user_id),
      kind: row.kind,
      payload: row.payload_json,
    };
  }

  async listConversationCalls(auth: AuthContext, conversationId: string): Promise<CallDto[]> {
    this.msgPolicy.assertAccountCanRead(auth);
    await this.msgPolicy.resolveDirectConversationAccess(auth.userId, conversationId, undefined, {
      allowAnonymizedPeer: true,
    });
    const res = await this.db.query<CallRow>(
      `SELECT * FROM calls
       WHERE conversation_id = $1::bigint
       ORDER BY created_at DESC
       LIMIT 50`,
      [conversationId],
    );
    return res.rows.map((r) => this.toDto(r));
  }

  /**
   * 45-second unanswered ring-timeout sweeper using `FOR UPDATE SKIP LOCKED` (multi-replica safe).
   */
  async sweepExpiredRingingCalls(): Promise<{ missedCount: number }> {
    return this.db.transaction(async (tx) => {
      const expired = await tx.query<CallRow>(
        `SELECT * FROM calls
         WHERE state IN ('initiated', 'ringing')
           AND ring_expires_at <= NOW()
         FOR UPDATE SKIP LOCKED
         LIMIT 50`,
      );
      let missedCount = 0;
      for (const call of expired.rows) {
        await tx.query(
          `UPDATE calls
           SET state = 'missed', end_reason = 'ring_timeout', ended_at = NOW(), updated_at = NOW()
           WHERE id = $1::uuid`,
          [call.id],
        );
        await tx.query(`DELETE FROM call_active_participants WHERE call_id = $1::uuid`, [call.id]);
        await tx.query(
          `INSERT INTO call_events (call_id, actor_user_id, event_type, metadata_json)
           VALUES ($1::uuid, NULL, 'missed_timeout', '{}'::jsonb)`,
          [call.id],
        );
        await this.insertCallSummaryMessage(call, 'missed', null, tx);
        await this.eventBus.publishAfterCommit(
          tx,
          {
            rooms: [
              DomainEventBus.userRoom(String(call.caller_user_id)),
              DomainEventBus.userRoom(String(call.callee_user_id)),
            ],
          },
          {
            type: REALTIME_EVENT_TYPES.CALL_ENDED,
            entityId: call.id,
            actorId: null,
            payload: {
              callId: call.id,
              conversationId: String(call.conversation_id),
              state: 'missed',
              endReason: 'ring_timeout',
              durationSeconds: null,
              occurredAt: new Date().toISOString(),
            } satisfies RealtimeCallStatePayload,
          },
        );
        missedCount += 1;
      }
      // Clean expired oversized signal blobs
      await tx.query(`DELETE FROM call_signal_payloads WHERE expires_at < NOW()`);
      return { missedCount };
    });
  }

  /**
   * Terminates any active call bound to a revoked session (wired from session revocation/logout).
   */
  async terminateCallsForRevokedSession(sessionId: string): Promise<number> {
    return this.db.transaction(async (tx) => {
      const active = await tx.query<CallRow>(
        `SELECT * FROM calls
         WHERE state IN ('initiated', 'ringing', 'active')
           AND (caller_session_id = $1::bigint OR callee_session_id = $1::bigint)
         FOR UPDATE`,
        [sessionId],
      );
      for (const call of active.rows) {
        const dur = call.started_at
          ? Math.max(0, Math.floor((Date.now() - new Date(call.started_at).getTime()) / 1000))
          : null;
        await tx.query(
          `UPDATE calls
           SET state = 'ended', end_reason = 'session_revoked', ended_at = NOW(), duration_seconds = $2, updated_at = NOW()
           WHERE id = $1::uuid`,
          [call.id, dur],
        );
        await tx.query(`DELETE FROM call_active_participants WHERE call_id = $1::uuid`, [call.id]);
        await this.eventBus.publishAfterCommit(
          tx,
          {
            rooms: [
              DomainEventBus.userRoom(String(call.caller_user_id)),
              DomainEventBus.userRoom(String(call.callee_user_id)),
            ],
          },
          {
            type: REALTIME_EVENT_TYPES.CALL_ENDED,
            entityId: call.id,
            actorId: null,
            payload: {
              callId: call.id,
              conversationId: String(call.conversation_id),
              state: 'ended',
              endReason: 'session_revoked',
              durationSeconds: dur,
              occurredAt: new Date().toISOString(),
            } satisfies RealtimeCallStatePayload,
          },
        );
      }
      return active.rows.length;
    });
  }

  private async terminateCall(
    auth: AuthContext,
    callId: string,
    mode: 'rejected' | 'auto',
    reason: string,
  ): Promise<CallDto> {
    return this.db.transaction(async (tx) => {
      const call = await this.lockCallForParticipant(callId, auth.userId, tx);
      if (call.state !== 'initiated' && call.state !== 'ringing' && call.state !== 'active') {
        return this.toDto(call); // Idempotent terminal call return
      }

      const isCaller = String(call.caller_user_id) === auth.userId;
      let nextState: CallState;
      if (mode === 'rejected') {
        if (isCaller) {
          throw Errors.forbidden('CALL_ACTION_FORBIDDEN', 'Caller should cancel/end instead of reject.', 'يجب على المتصل إلغاء المكالمة بدلاً من رفضها.');
        }
        nextState = 'rejected';
      } else if (call.state === 'initiated' || call.state === 'ringing') {
        nextState = isCaller ? 'cancelled' : 'rejected';
      } else {
        this.assertBoundSession(call, auth);
        nextState = 'ended';
      }

      const durationSeconds =
        call.started_at !== null
          ? Math.max(0, Math.floor((Date.now() - new Date(call.started_at).getTime()) / 1000))
          : null;

      const upd = await tx.query<CallRow>(
        `UPDATE calls
         SET state = $2,
             end_reason = $3,
             ended_at = NOW(),
             duration_seconds = $4,
             updated_at = NOW()
         WHERE id = $1::uuid
         RETURNING *`,
        [callId, nextState, reason, durationSeconds],
      );

      // Atomically release BOTH participants from `call_active_participants` (CONF-03)!
      await tx.query(`DELETE FROM call_active_participants WHERE call_id = $1::uuid`, [callId]);
      await tx.query(
        `INSERT INTO call_events (call_id, actor_user_id, event_type, metadata_json)
         VALUES ($1::uuid, $2::bigint, $3, $4::jsonb)`,
        [callId, auth.userId, nextState, JSON.stringify({ reason, durationSeconds })],
      );

      await this.insertCallSummaryMessage(call, nextState, durationSeconds, tx);

      await this.eventBus.publishAfterCommit(
        tx,
        {
          rooms: [
            DomainEventBus.userRoom(String(call.caller_user_id)),
            DomainEventBus.userRoom(String(call.callee_user_id)),
          ],
        },
        {
          type: REALTIME_EVENT_TYPES.CALL_ENDED,
          entityId: callId,
          actorId: auth.userId,
          payload: {
            callId,
            conversationId: String(call.conversation_id),
            state: nextState,
            actorUserId: auth.userId,
            endReason: reason,
            durationSeconds,
            occurredAt: new Date().toISOString(),
          } satisfies RealtimeCallStatePayload,
        },
      );

      return this.toDto(upd.rows[0]);
    });
  }

  private async insertCallSummaryMessage(
    call: CallRow,
    finalState: CallState,
    durationSeconds: number | null,
    tx: DbExecutor,
  ): Promise<void> {
    await this.msgRepo.insertMessage(
      {
        conversationId: String(call.conversation_id),
        senderUserId: String(call.caller_user_id),
        bodyText: null,
        clientMessageId: null,
        messageType: 'call_summary',
        structuredPayloadJson: {
          callId: call.id,
          callType: call.call_type,
          outcome: finalState,
          durationSeconds,
        },
      },
      tx,
    );
  }

  private async lockCallForParticipant(callId: string, userId: string, tx: DbExecutor): Promise<CallRow> {
    const res = await tx.query<CallRow>(`SELECT * FROM calls WHERE id = $1::uuid FOR UPDATE`, [callId]);
    if (res.rows.length === 0) {
      throw Errors.notFound('Call not found.', 'المكالمة غير موجودة.');
    }
    const call = res.rows[0];
    if (String(call.caller_user_id) !== userId && String(call.callee_user_id) !== userId) {
      throw Errors.notFound('Call not found.', 'المكالمة غير موجودة.');
    }
    return call;
  }

  private assertBoundSession(call: CallRow, auth: AuthContext): void {
    const isCaller = String(call.caller_user_id) === auth.userId;
    const expectedSession = isCaller ? call.caller_session_id : call.callee_session_id;
    if (expectedSession !== null && String(expectedSession) !== auth.sessionId) {
      throw Errors.forbidden(
        'CALL_SESSION_MISMATCH',
        'This call is bound to another active session on your account.',
        'هذه المكالمة مرتبطة بجلسة جهاز آخر على حسابك.',
      );
    }
  }

  private toDto(row: CallRow): CallDto {
    return {
      callId: row.id,
      conversationId: String(row.conversation_id),
      callType: row.call_type,
      callerUserId: String(row.caller_user_id),
      calleeUserId: String(row.callee_user_id),
      callerSessionId: row.caller_session_id !== null ? String(row.caller_session_id) : null,
      calleeSessionId: row.callee_session_id !== null ? String(row.callee_session_id) : null,
      state: row.state,
      endReason: row.end_reason ?? null,
      ringExpiresAt: new Date(row.ring_expires_at).toISOString(),
      startedAt: row.started_at ? new Date(row.started_at).toISOString() : null,
      endedAt: row.ended_at ? new Date(row.ended_at).toISOString() : null,
      durationSeconds: row.duration_seconds ?? null,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }
}
