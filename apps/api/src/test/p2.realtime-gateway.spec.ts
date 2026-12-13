import { INestApplication } from '@nestjs/common';
import {
  REALTIME_ENVELOPE_EVENT,
  REALTIME_EVENT_TYPES,
  REALTIME_NAMESPACE,
  RealtimeAckResponse,
  RealtimeEventEnvelope,
} from '@yamna/shared';
import { AddressInfo } from 'net';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { io as createIoClient, Socket as ClientSocket } from 'socket.io-client';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { AppConfig } from '../kernel/config';
import { APP_CONFIG } from '../kernel/crypto.service';
import { DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';
import { NOTIFICATION_TYPES } from '../modules/notifications/notification-types';
import { NotificationsService } from '../modules/notifications/notifications.service';
import { DomainEventBus } from '../modules/realtime/domain-event-bus.service';

interface TestUser {
  id: string;
  username: string;
  email: string;
  password: string;
  token: string;
  refreshToken: string;
  sessionId: string;
}

function waitForConnect(socket: ClientSocket, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (socket.connected) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for socket connect'));
    }, timeoutMs);
    const onConnect = () => {
      cleanup();
      resolve();
    };
    const onError = (err: Error & { data?: unknown }) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('connect', onConnect);
      socket.off('connect_error', onError);
    };
    socket.once('connect', onConnect);
    socket.once('connect_error', onError);
  });
}

function expectConnectRejected(socket: ClientSocket, timeoutMs = 4000): Promise<Error & { data?: { code?: string } }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for connect_error'));
    }, timeoutMs);
    const onConnect = () => {
      cleanup();
      reject(new Error('Expected handshake rejection, but socket connected'));
    };
    const onError = (err: Error & { data?: { code?: string } }) => {
      cleanup();
      resolve(err);
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('connect', onConnect);
      socket.off('connect_error', onError);
    };
    socket.once('connect', onConnect);
    socket.once('connect_error', onError);
  });
}

function waitForEnvelope(
  socket: ClientSocket,
  predicate: (env: RealtimeEventEnvelope<any, any>) => boolean,
  timeoutMs = 3000,
): Promise<RealtimeEventEnvelope<any, any>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(REALTIME_ENVELOPE_EVENT, onEvent);
      reject(new Error('Timed out waiting for realtime:event envelope'));
    }, timeoutMs);
    const onEvent = (env: RealtimeEventEnvelope<any, any>) => {
      if (predicate(env)) {
        clearTimeout(timer);
        socket.off(REALTIME_ENVELOPE_EVENT, onEvent);
        resolve(env);
      }
    };
    socket.on(REALTIME_ENVELOPE_EVENT, onEvent);
  });
}

function waitForDisconnect(socket: ClientSocket, timeoutMs = 3000): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!socket.connected) {
      resolve('already_disconnected');
      return;
    }
    const timer = setTimeout(() => {
      socket.off('disconnect', onDisc);
      reject(new Error('Timed out waiting for socket disconnect'));
    }, timeoutMs);
    const onDisc = (reason: string) => {
      clearTimeout(timer);
      resolve(reason);
    };
    socket.once('disconnect', onDisc);
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Phase P2 — Authenticated Real-Time Infrastructure (Notifications, DMs, Friend Requests & Active Revocation)', () => {
  let app: INestApplication;
  let config: AppConfig;
  let db: DatabaseService;
  let channels: NotificationChannelService;
  let notifications: NotificationsService;
  let eventBus: DomainEventBus;
  let baseWsUrl: string;
  const openSockets: ClientSocket[] = [];

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      databaseDriver: 'pglite',
      pgliteDataDir: 'memory://',
      corsOrigin: 'http://localhost:3000',
      authVerificationMode: 'email_or_phone',
      exposeDevVerificationTokens: false,
    });
    app = created.app;
    config = app.get<AppConfig>(APP_CONFIG);
    db = app.get(DatabaseService);
    channels = app.get(NotificationChannelService);
    notifications = app.get(NotificationsService);
    eventBus = app.get(DomainEventBus);

    // Ephemeral port binding for genuine Socket.IO integration tests
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address() as AddressInfo;
    baseWsUrl = `http://127.0.0.1:${addr.port}${REALTIME_NAMESPACE}`;
  });

  afterEach(() => {
    while (openSockets.length > 0) {
      const sock = openSockets.pop()!;
      sock.removeAllListeners();
      sock.disconnect();
    }
  });

  afterAll(async () => {
    await app.close();
  });

  function connectSocket(opts: {
    token?: string;
    queryToken?: string;
    origin?: string;
    transports?: ('websocket' | 'polling')[];
  }): ClientSocket {
    const sock = createIoClient(baseWsUrl, {
      transports: opts.transports ?? ['websocket'],
      reconnection: false,
      auth: opts.token !== undefined ? { token: opts.token } : undefined,
      query: opts.queryToken ? { token: opts.queryToken } : undefined,
      extraHeaders: opts.origin ? { Origin: opts.origin } : undefined,
    });
    openSockets.push(sock);
    return sock;
  }

  async function createUser(username: string, fullName: string, email: string): Promise<TestUser> {
    const password = 'YamnaP2Rt#2026!';
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ fullName, username, email, password, birthDate: '1995-05-12', acceptRules: true })
      .expect(201);
    const ver = channels.getLatestEmail(email, 'email_verify');
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify/email/confirm')
      .send({ email, token: ver!.token })
      .expect(200);
    return loginUser(email, password, username);
  }

  async function loginUser(email: string, password: string, username: string): Promise<TestUser> {
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password })
      .expect(200);
    return {
      id: String(login.body.data.user.id),
      username,
      email,
      password,
      token: login.body.data.accessToken as string,
      refreshToken: login.body.data.refreshToken as string,
      sessionId: String(login.body.data.sessionId),
    };
  }

  test('1. Handshake security matrix: rejects missing/query-only/invalid/revoked/suspended tokens, untrusted CORS, and client room:join', async () => {
    const validUser = await createUser('p2_auth_ok', 'مستخدم مصادق', 'p2_auth_ok@yamna.ye');
    const suspendedUser = await createUser('p2_auth_susp', 'مستخدم موقوف', 'p2_auth_susp@yamna.ye');

    // 1A. Missing token -> rejected
    const sMissing = connectSocket({});
    const errMissing = await expectConnectRejected(sMissing);
    expect(errMissing.message).toBe('AUTH_MISSING_TOKEN');

    // 1B. Passing valid JWT in URL query string instead of auth.token -> MUST be rejected!
    const sQueryOnly = connectSocket({ queryToken: validUser.token });
    const errQuery = await expectConnectRejected(sQueryOnly);
    expect(errQuery.message).toBe('AUTH_MISSING_TOKEN');

    // 1C. Invalid JWT -> rejected
    const sInvalid = connectSocket({ token: 'invalid.jwt.token' });
    const errInvalid = await expectConnectRejected(sInvalid);
    expect(errInvalid.message).toBe('AUTH_INVALID_TOKEN');

    // 1D. Suspended account -> rejected with ACCOUNT_SUSPENDED
    await db.query(`UPDATE users SET account_status = 'suspended' WHERE id = $1`, [suspendedUser.id]);
    const sSusp = connectSocket({ token: suspendedUser.token });
    const errSusp = await expectConnectRejected(sSusp);
    expect(errSusp.message).toBe('ACCOUNT_SUSPENDED');

    // 1E. Untrusted Origin rejected on BOTH HTTP polling AND direct WebSocket upgrade (CSWSH protection)!
    const sBadCorsPolling = connectSocket({
      token: validUser.token,
      origin: 'https://evil-attacker.example',
      transports: ['polling'],
    });
    await expectConnectRejected(sBadCorsPolling);

    const sBadCorsWs = connectSocket({
      token: validUser.token,
      origin: 'https://evil-attacker.example',
      transports: ['websocket'],
    });
    await expectConnectRejected(sBadCorsWs);

    // 1F. Trusted Origin + valid auth.token -> connects cleanly!
    const sOk = connectSocket({
      token: validUser.token,
      origin: 'http://localhost:3000',
      transports: ['polling', 'websocket'],
    });
    await waitForConnect(sOk);

    // 1G. Malicious client attempting to join another user's room -> explicitly denied!
    const ack = await new Promise<RealtimeAckResponse<unknown>>((resolve) => {
      sOk.emit('room:join', { room: `user:${suspendedUser.id}` }, (res: RealtimeAckResponse<unknown>) => {
        resolve(res);
      });
    });
    expect(ack.ok).toBe(false);
    if (!ack.ok) {
      expect(ack.error.code).toBe('REALTIME_ROOM_FORBIDDEN');
    }
  });

  test('2. Post-commit notification delivery (created/read/read_all), multi-tab sync, personal room isolation & zero phantom events on ROLLBACK', async () => {
    const alice = await createUser('p2_ntf_alice', 'أليس إشعارات', 'p2_ntf_alice@yamna.ye');
    const bob = await createUser('p2_ntf_bob', 'بوب إشعارات', 'p2_ntf_bob@yamna.ye');
    const stranger = await createUser('p2_ntf_str', 'غريب إشعارات', 'p2_ntf_str@yamna.ye');

    // Alice opens TWO browser tabs; Stranger is also connected
    const aliceTab1 = connectSocket({ token: alice.token });
    const aliceTab2 = connectSocket({ token: alice.token });
    const strangerSock = connectSocket({ token: stranger.token });
    await Promise.all([waitForConnect(aliceTab1), waitForConnect(aliceTab2), waitForConnect(strangerSock)]);

    const strangerReceived: RealtimeEventEnvelope[] = [];
    strangerSock.on(REALTIME_ENVELOPE_EVENT, (e: RealtimeEventEnvelope) => strangerReceived.push(e));

    // 2A. ROLLBACK safety: emit inside failing transaction -> ZERO events delivered to Alice!
    const rollbackEvents: RealtimeEventEnvelope[] = [];
    const rollbackListener = (e: RealtimeEventEnvelope) => rollbackEvents.push(e);
    aliceTab1.on(REALTIME_ENVELOPE_EVENT, rollbackListener);

    await expect(
      db.transaction(async (tx) => {
        await notifications.emit(
          {
            recipientUserId: alice.id,
            actorUserId: bob.id,
            notificationType: NOTIFICATION_TYPES.COMMENT,
            category: 'comments',
            payload: { postId: '777777', marker: 'must-rollback' },
          },
          tx,
        );
        throw new Error('ROLLBACK_NO_PHANTOM_WS_EVENT');
      }),
    ).rejects.toThrow('ROLLBACK_NO_PHANTOM_WS_EVENT');

    await delay(120);
    aliceTab1.off(REALTIME_ENVELOPE_EVENT, rollbackListener);
    expect(rollbackEvents).toHaveLength(0);

    // 2B. Committed reaction -> BOTH of Alice's tabs receive notification.created; Stranger receives 0
    const postRes = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'منشور اختبار البث الفوري', audience: 'public' })
      .expect(201);
    const postId = String(postRes.body.data.id);

    const tab1CreatedP = waitForEnvelope(
      aliceTab1,
      (e) => e.type === REALTIME_EVENT_TYPES.NOTIFICATION_CREATED,
    );
    const tab2CreatedP = waitForEnvelope(
      aliceTab2,
      (e) => e.type === REALTIME_EVENT_TYPES.NOTIFICATION_CREATED,
    );

    await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'love' })
      .expect(200);

    const [ev1, ev2] = await Promise.all([tab1CreatedP, tab2CreatedP]);
    expect(ev1.eventId).toBe(ev2.eventId);
    expect(ev1.payload.notification.notificationType).toBe(NOTIFICATION_TYPES.POST_REACTION);
    const notifId = ev1.payload.notification.id as string;

    // 2C. Mark read in Tab 1 -> BOTH tabs receive notification.read
    const tab2ReadP = waitForEnvelope(
      aliceTab2,
      (e) => e.type === REALTIME_EVENT_TYPES.NOTIFICATION_READ && e.payload.notificationId === notifId,
    );
    await request(app.getHttpServer())
      .post(`/api/v1/notifications/${notifId}/read`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    await tab2ReadP;

    // 2D. Second notification + markAllRead -> BOTH tabs receive notification.read_all
    const commentCreatedP = waitForEnvelope(
      aliceTab1,
      (e) =>
        e.type === REALTIME_EVENT_TYPES.NOTIFICATION_CREATED &&
        e.payload.notification.notificationType === NOTIFICATION_TYPES.COMMENT,
    );
    await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ commentText: 'تعليق مباشر' })
      .expect(201);
    await commentCreatedP;

    const tab2ReadAllP = waitForEnvelope(
      aliceTab2,
      (e) => e.type === REALTIME_EVENT_TYPES.NOTIFICATION_READ_ALL,
    );
    await request(app.getHttpServer())
      .post('/api/v1/notifications/read-all')
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    const readAllEv = await tab2ReadAllP;
    expect(readAllEv.payload.markedCount).toBe(1);

    await delay(80);
    expect(strangerReceived).toHaveLength(0);
  });

  test('3. Direct Messages (dm.created, dm.read, dm.typing) + bilateral block & privacy isolation + latency measurement', async () => {
    const alice = await createUser('p2_dm_alice', 'أليس رسائل', 'p2_dm_alice@yamna.ye');
    const bob = await createUser('p2_dm_bob', 'بوب رسائل', 'p2_dm_bob@yamna.ye');
    const stranger = await createUser('p2_dm_str', 'غريب رسائل', 'p2_dm_str@yamna.ye');

    // PD-05: Establish friendship between Alice & Bob so accepted DM flow applies under message_requests default
    const fr = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ targetUserId: bob.id })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${fr.body.data.requestId}/accept`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);

    const aliceSock = connectSocket({ token: alice.token });
    const bobSock = connectSocket({ token: bob.token });
    const strangerSock = connectSocket({ token: stranger.token });
    await Promise.all([waitForConnect(aliceSock), waitForConnect(bobSock), waitForConnect(strangerSock)]);

    const strangerReceived: RealtimeEventEnvelope[] = [];
    strangerSock.on(REALTIME_ENVELOPE_EVENT, (e: RealtimeEventEnvelope) => strangerReceived.push(e));

    // 3A. Bob sends DM to Alice -> BOTH Alice & Bob receive dm.created; Stranger receives 0
    const aliceDmP = waitForEnvelope(aliceSock, (e) => e.type === REALTIME_EVENT_TYPES.DM_CREATED);
    const bobDmP = waitForEnvelope(bobSock, (e) => e.type === REALTIME_EVENT_TYPES.DM_CREATED);
    const sendStart = performance.now();

    const firstSend = await request(app.getHttpServer())
      .post(`/api/v1/messages/${alice.id}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ bodyText: 'السلام عليكم في البث المباشر' })
      .expect(201);

    const [aliceDm, bobDm] = await Promise.all([aliceDmP, bobDmP]);
    const singleDmLatencyMs = performance.now() - sendStart;
    expect(aliceDm.payload.bodyText).toBe('السلام عليكم في البث المباشر');
    expect(aliceDm.payload.senderUserId).toBe(bob.id);
    expect(bobDm.eventId).toBe(aliceDm.eventId);
    expect(singleDmLatencyMs).toBeLessThan(500);

    // 3B. PD-05: GET thread is strictly read-only; explicit POST /read emits dm.read to Bob
    const bobReadP = waitForEnvelope(
      bobSock,
      (e) => e.type === REALTIME_EVENT_TYPES.DM_READ && e.payload.readerUserId === alice.id,
    );
    await request(app.getHttpServer())
      .get(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}/read`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ lastReadMessageId: firstSend.body.data.id })
      .expect(200);
    const readEv = await bobReadP;
    expect(readEv.payload.markedCount).toBe(1);

    // 3C. Typing indicator derives sender strictly from socket auth (spoofed senderUserId ignored!)
    const aliceTypingP = waitForEnvelope(aliceSock, (e) => e.type === REALTIME_EVENT_TYPES.DM_TYPING);
    const typingAck = await new Promise<RealtimeAckResponse<{ delivered: boolean }>>((resolve) => {
      bobSock.emit(
        'dm:typing',
        { recipientUserId: alice.id, senderUserId: stranger.id, isTyping: true },
        (res: RealtimeAckResponse<{ delivered: boolean }>) => resolve(res),
      );
    });
    expect(typingAck.ok).toBe(true);
    const typingEv = await aliceTypingP;
    expect(typingEv.payload.senderUserId).toBe(bob.id); // Server auth enforced, spoof ignored!
    expect(typingEv.payload.isTyping).toBe(true);

    // 3D. Latency burst: 15 consecutive DMs delivered over WebSocket -> verify p95 < 250 ms
    const latenciesMs: number[] = [];
    for (let i = 0; i < 15; i += 1) {
      const marker = `burst-${i}`;
      const waitP = waitForEnvelope(
        aliceSock,
        (e) => e.type === REALTIME_EVENT_TYPES.DM_CREATED && e.payload.bodyText === marker,
      );
      const t0 = performance.now();
      await request(app.getHttpServer())
        .post(`/api/v1/messages/${alice.id}`)
        .set('Authorization', `Bearer ${bob.token}`)
        .send({ bodyText: marker })
        .expect(201);
      await waitP;
      latenciesMs.push(performance.now() - t0);
    }
    latenciesMs.sort((a, b) => a - b);
    const p50 = latenciesMs[Math.floor(latenciesMs.length * 0.5)];
    const p95 = latenciesMs[Math.min(latenciesMs.length - 1, Math.floor(latenciesMs.length * 0.95))];
    const maxMs = latenciesMs[latenciesMs.length - 1];
    console.info(
      `[P2-METRICS] DM_LATENCY single=${singleDmLatencyMs.toFixed(1)}ms burst15(p50=${p50.toFixed(1)}ms, p95=${p95.toFixed(1)}ms, max=${maxMs.toFixed(1)}ms)`,
    );
    expect(p95).toBeLessThan(250);

    // 3E. Bilateral block stops typing indicator delivery immediately
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(201);

    await delay(420); // past typing throttle window
    const blockedTypingAck = await new Promise<RealtimeAckResponse<{ delivered: boolean }>>((resolve) => {
      bobSock.emit(
        'dm:typing',
        { recipientUserId: alice.id, isTyping: true },
        (res: RealtimeAckResponse<{ delivered: boolean }>) => resolve(res),
      );
    });
    expect(blockedTypingAck.ok).toBe(true);
    if (blockedTypingAck.ok) {
      expect(blockedTypingAck.data.delivered).toBe(false);
    }

    await delay(80);
    expect(strangerReceived).toHaveLength(0);
  });

  test('4. Friend request real-time lifecycle (created, accepted, rejected, cancelled) isolated strictly to participants', async () => {
    const carol = await createUser('p2_fr_carol', 'كارول صداقة', 'p2_fr_carol@yamna.ye');
    const dave = await createUser('p2_fr_dave', 'ديف صداقة', 'p2_fr_dave@yamna.ye');
    const eve = await createUser('p2_fr_eve', 'إيف صداقة', 'p2_fr_eve@yamna.ye');

    const carolSock = connectSocket({ token: carol.token });
    const daveSock = connectSocket({ token: dave.token });
    const eveSock = connectSocket({ token: eve.token });
    await Promise.all([waitForConnect(carolSock), waitForConnect(daveSock), waitForConnect(eveSock)]);

    // 4A. Carol -> Dave: friend_request.created
    const daveCreatedP = waitForEnvelope(daveSock, (e) => e.type === REALTIME_EVENT_TYPES.FRIEND_REQUEST_CREATED);
    const fr1 = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${carol.token}`)
      .send({ targetUserId: dave.id })
      .expect(201);
    const createdEv = await daveCreatedP;
    expect(createdEv.payload.requestId).toBe(String(fr1.body.data.requestId));

    // 4B. Dave accepts -> Carol receives friend_request.accepted
    const carolAcceptedP = waitForEnvelope(carolSock, (e) => e.type === REALTIME_EVENT_TYPES.FRIEND_REQUEST_ACCEPTED);
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${fr1.body.data.requestId}/accept`)
      .set('Authorization', `Bearer ${dave.token}`)
      .expect(200);
    const acceptedEv = await carolAcceptedP;
    expect(acceptedEv.payload.status).toBe('accepted');

    // 4C. Eve -> Dave -> Dave rejects -> Eve receives friend_request.rejected
    const fr2 = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${eve.token}`)
      .send({ targetUserId: dave.id })
      .expect(201);
    const eveRejectedP = waitForEnvelope(eveSock, (e) => e.type === REALTIME_EVENT_TYPES.FRIEND_REQUEST_REJECTED);
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${fr2.body.data.requestId}/reject`)
      .set('Authorization', `Bearer ${dave.token}`)
      .expect(200);
    const rejectedEv = await eveRejectedP;
    expect(rejectedEv.payload.status).toBe('rejected');

    // 4D. Eve -> Dave -> Eve cancels -> Dave receives friend_request.cancelled
    const fr3 = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${eve.token}`)
      .send({ targetUserId: dave.id })
      .expect(201);
    const daveCancelledP = waitForEnvelope(daveSock, (e) => e.type === REALTIME_EVENT_TYPES.FRIEND_REQUEST_CANCELLED);
    await request(app.getHttpServer())
      .delete(`/api/v1/friends/requests/${fr3.body.data.requestId}`)
      .set('Authorization', `Bearer ${eve.token}`)
      .expect(200);
    const cancelledEv = await daveCancelledP;
    expect(cancelledEv.payload.status).toBe('cancelled');
  });

  test('5. Immediate active socket eviction on single-session logout, logout-all, password change, TOKEN_REUSE_DETECTED, suspension & auth:refresh rotation', async () => {
    const user = await createUser('p2_rev_user', 'مستخدم إبطال', 'p2_rev_user@yamna.ye');
    const other = await createUser('p2_rev_other', 'مستخدم آخر', 'p2_rev_other@yamna.ye');
    const sess2 = await loginUser(user.email, user.password, user.username);

    // 5A. Single-session logout disconnects ONLY Session 1 in < 200 ms, preserving Session 2
    const s1 = connectSocket({ token: user.token });
    const s2 = connectSocket({ token: sess2.token });
    await Promise.all([waitForConnect(s1), waitForConnect(s2)]);

    const s1RevokedP = waitForEnvelope(s1, (e) => e.type === REALTIME_EVENT_TYPES.SESSION_REVOKED);
    const s1DiscP = waitForDisconnect(s1);
    const tLogout = performance.now();

    await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ allSessions: false })
      .expect(200);

    const [s1RevEv] = await Promise.all([s1RevokedP, s1DiscP]);
    const singleLogoutEvictionMs = performance.now() - tLogout;
    expect(singleLogoutEvictionMs).toBeLessThan(200);
    expect(s1RevEv.payload.reason).toBe('AUTH_SESSION_REVOKED');
    expect(s2.connected).toBe(true);

    // 5B. auth:refresh seamlessly rotates session room on an open socket, and blocks cross-account rebind
    const rotated = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: sess2.refreshToken })
      .expect(200);
    const rotatedAccess = rotated.body.data.accessToken as string;

    const refreshAck = await new Promise<RealtimeAckResponse<{ sessionId: string }>>((resolve) => {
      s2.emit('auth:refresh', { token: rotatedAccess }, (res: RealtimeAckResponse<{ sessionId: string }>) =>
        resolve(res),
      );
    });
    expect(refreshAck.ok).toBe(true);
    expect(s2.connected).toBe(true);

    // Cross-account hijack attempt via auth:refresh -> rejected & disconnected!
    const hijackSock = connectSocket({ token: rotatedAccess });
    await waitForConnect(hijackSock);
    const hijackDiscP = waitForDisconnect(hijackSock);
    const hijackAck = await new Promise<RealtimeAckResponse<unknown>>((resolve) => {
      hijackSock.emit('auth:refresh', { token: other.token }, (res: RealtimeAckResponse<unknown>) =>
        resolve(res),
      );
    });
    expect(hijackAck.ok).toBe(false);
    await hijackDiscP;

    // 5C. TOKEN_REUSE_DETECTED: replaying old sess2.refreshToken immediately disconnects active s2!
    const reuseRevokedP = waitForEnvelope(s2, (e) => e.type === REALTIME_EVENT_TYPES.SESSION_REVOKED);
    const reuseDiscP = waitForDisconnect(s2);
    const tReuse = performance.now();

    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: sess2.refreshToken })
      .expect(401);

    const [reuseEv] = await Promise.all([reuseRevokedP, reuseDiscP]);
    const reuseEvictionMs = performance.now() - tReuse;
    console.info(
      `[P2-METRICS] EVICTION singleLogout=${singleLogoutEvictionMs.toFixed(1)}ms tokenReuse=${reuseEvictionMs.toFixed(1)}ms`,
    );
    expect(reuseEvictionMs).toBeLessThan(200);
    expect(reuseEv.payload.reason).toBe('TOKEN_REUSE_DETECTED');

    // 5D. Password change evicts other active sessions immediately
    const sessA = await loginUser(user.email, user.password, user.username);
    const sessB = await loginUser(user.email, user.password, user.username);
    const sockB = connectSocket({ token: sessB.token });
    await waitForConnect(sockB);

    const pwRevokedP = waitForEnvelope(sockB, (e) => e.type === REALTIME_EVENT_TYPES.SESSION_REVOKED);
    const pwDiscP = waitForDisconnect(sockB);
    await request(app.getHttpServer())
      .post('/api/v1/auth/password/change')
      .set('Authorization', `Bearer ${sessA.token}`)
      .send({ currentPassword: user.password, newPassword: 'YamnaNewPass#2027!' })
      .expect(200);

    const [pwEv] = await Promise.all([pwRevokedP, pwDiscP]);
    expect(pwEv.payload.reason).toBe('AUTH_SESSION_INVALIDATED');

    // 5E. Suspension eviction via DomainEventBus immediately disconnects active sockets
    const sessAfterPw = await loginUser(user.email, 'YamnaNewPass#2027!', user.username);
    const sockSusp = connectSocket({ token: sessAfterPw.token });
    await waitForConnect(sockSusp);

    const suspRevokedP = waitForEnvelope(sockSusp, (e) => e.type === REALTIME_EVENT_TYPES.SESSION_REVOKED);
    const suspDiscP = waitForDisconnect(sockSusp);
    await eventBus.disconnectUser(undefined, user.id, 'ACCOUNT_SUSPENDED');
    const [suspEv] = await Promise.all([suspRevokedP, suspDiscP]);
    expect(suspEv.payload.reason).toBe('ACCOUNT_SUSPENDED');
  });

  test('6. Server-side JWT expiry auto-disconnect (AUTH_TOKEN_EXPIRED) & dynamic fresh-token reconnect recovery', async () => {
    const alice = await createUser('p2_exp_alice', 'أليس انتهاء', 'p2_exp_alice@yamna.ye');
    const bob = await createUser('p2_exp_bob', 'بوب انتهاء', 'p2_exp_bob@yamna.ye');

    const userRow = await db.query<{ security_version: number }>(
      `SELECT security_version FROM users WHERE id = $1`,
      [alice.id],
    );

    // 6A. Mint a valid 1-second TTL JWT for Alice's live session
    const shortLivedToken = jwt.sign(
      {
        sub: alice.id,
        sid: alice.sessionId,
        ver: userRow.rows[0].security_version,
        jti: crypto.randomUUID(),
      },
      config.jwtAccessSecret,
      {
        algorithm: 'HS256',
        expiresIn: 1,
        issuer: 'yamna-api',
        audience: 'yamna-clients',
      },
    );

    const expSock = connectSocket({ token: shortLivedToken });
    await waitForConnect(expSock);

    // Server expiry timer MUST automatically emit session.revoked(AUTH_TOKEN_EXPIRED) & disconnect
    const expRevokedP = waitForEnvelope(
      expSock,
      (e) => e.type === REALTIME_EVENT_TYPES.SESSION_REVOKED,
      3500,
    );
    const expDiscP = waitForDisconnect(expSock, 3500);
    const [expEv] = await Promise.all([expRevokedP, expDiscP]);
    expect(expEv.payload.reason).toBe('AUTH_TOKEN_EXPIRED');

    // Reconnecting with the now-expired JWT MUST fail handshake with AUTH_INVALID_TOKEN
    const staleReconnect = connectSocket({ token: shortLivedToken });
    const staleErr = await expectConnectRejected(staleReconnect);
    expect(staleErr.message).toBe('AUTH_INVALID_TOKEN');

    // 6B. Dynamic auth(cb) reconnection with rotated fresh access token restores live event delivery
    let currentToken = alice.token;
    const reconnectSock = createIoClient(baseWsUrl, {
      transports: ['websocket'],
      reconnection: true,
      reconnectionDelay: 80,
      reconnectionDelayMax: 200,
      randomizationFactor: 0.2,
      auth: (cb) => cb({ token: currentToken }),
    });
    openSockets.push(reconnectSock);
    await waitForConnect(reconnectSock);

    // Rotate refresh token via P0-A endpoint and force transport cycle
    const refreshRes = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: alice.refreshToken })
      .expect(200);
    currentToken = refreshRes.body.data.accessToken as string;

    const tRecon = performance.now();
    reconnectSock.disconnect();
    const reconnectedP = waitForConnect(reconnectSock);
    reconnectSock.connect();
    await reconnectedP;
    const reconnectMs = performance.now() - tRecon;
    console.info(`[P2-METRICS] RECONNECT_FRESH_TOKEN elapsed=${reconnectMs.toFixed(1)}ms`);

    // Verify resumed live delivery after reconnect (PD-05: set Alice messaging policy to everyone so accepted DM delivers live)
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${currentToken}`)
      .send({ whoCanMessage: 'everyone' })
      .expect(200);

    const postReconnectDmP = waitForEnvelope(
      reconnectSock,
      (e) => e.type === REALTIME_EVENT_TYPES.DM_CREATED && e.payload.bodyText === 'بعد إعادة الاتصال',
    );
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${alice.id}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ bodyText: 'بعد إعادة الاتصال' })
      .expect(201);
    const postReconnectDm = await postReconnectDmP;
    expect(postReconnectDm.payload.senderUserId).toBe(bob.id);
  });
});
