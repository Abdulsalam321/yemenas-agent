import { INestApplication } from '@nestjs/common';
import {
  REALTIME_ENVELOPE_EVENT,
  REALTIME_EVENT_TYPES,
  REALTIME_NAMESPACE,
  RealtimeAckResponse,
  RealtimeEventEnvelope,
} from '@yamna/shared';
import { AddressInfo } from 'net';
import { performance } from 'perf_hooks';
import { io as createIoClient, Socket as ClientSocket } from 'socket.io-client';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';
import { IdentityService } from '../modules/identity/identity.service';

interface TestUser {
  id: string;
  username: string;
  email: string;
  password: string;
  token: string;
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
    const onError = (err: Error) => {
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

function emitWithAck<T>(socket: ClientSocket, event: string, payload: unknown): Promise<RealtimeAckResponse<T>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Ack timeout for ${event}`)), 3000);
    socket.emit(event, payload, (res: RealtimeAckResponse<T>) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Phase 2C — Realtime Messaging Hardening (Message Request Events, Typing Policy, Delivery Ack & Multi-Session Cache Purge)', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let identity: IdentityService;
  let channels: NotificationChannelService;
  let baseUrl: string;
  const openSockets: ClientSocket[] = [];

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      databaseDriver: 'pglite',
      pgliteDataDir: 'memory://',
      exposeDevVerificationTokens: true,
    });
    app = created.app;
    db = app.get(DatabaseService);
    identity = app.get(IdentityService);
    channels = app.get(NotificationChannelService);
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }, 30_000);

  afterEach(() => {
    while (openSockets.length > 0) {
      const sock = openSockets.pop();
      try {
        sock?.disconnect();
      } catch {
        // ignore
      }
    }
  });

  afterAll(async () => {
    await app?.close();
  });

  async function createVerifiedUser(username: string, fullName: string): Promise<TestUser> {
    const email = `${username}@yamna.ye`;
    const password = 'StrongPassword#2026!';
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName,
        username,
        email,
        password,
        birthDate: '1995-04-12',
        preferredLanguage: 'ar',
        acceptRules: true,
      })
      .expect(201);

    const ver = channels.getLatestEmail(email, 'email_verify');
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify/email/confirm')
      .send({ email, token: ver!.token })
      .expect(200);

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
    };
  }

  async function loginSecondDevice(user: TestUser): Promise<string> {
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: user.email, password: user.password })
      .expect(200);
    return login.body.data.accessToken as string;
  }

  async function connectSocket(token: string): Promise<ClientSocket> {
    const sock = createIoClient(`${baseUrl}${REALTIME_NAMESPACE}`, {
      transports: ['websocket'],
      reconnection: false,
      auth: { token },
    });
    openSockets.push(sock);
    await waitForConnect(sock);
    return sock;
  }

  test('1. Message request realtime lifecycle: message_request.created (#1, zero bodyText), .updated (#2-#3), .accepted (both), and .rejected (recipient multi-device ONLY)', async () => {
    const senderA = await createVerifiedUser('rt2c_senda', 'مرسل طلب أ');
    const senderB = await createVerifiedUser('rt2c_sendb', 'مرسل طلب ب');
    const recipient = await createVerifiedUser('rt2c_recv', 'مستلم الطلبات');
    const recvTokenDev2 = await loginSecondDevice(recipient);

    const sockSenderA = await connectSocket(senderA.token);
    const sockSenderB = await connectSocket(senderB.token);
    const sockRecv1 = await connectSocket(recipient.token);
    const sockRecv2 = await connectSocket(recvTokenDev2);

    const recv1Events: RealtimeEventEnvelope<any, any>[] = [];
    const recv2Events: RealtimeEventEnvelope<any, any>[] = [];
    const senderBEvents: RealtimeEventEnvelope<any, any>[] = [];
    sockRecv1.on(REALTIME_ENVELOPE_EVENT, (e) => recv1Events.push(e));
    sockRecv2.on(REALTIME_ENVELOPE_EVENT, (e) => recv2Events.push(e));
    sockSenderB.on(REALTIME_ENVELOPE_EVENT, (e) => senderBEvents.push(e));

    // Message #1 (pending_request) -> sender gets dm.created, BOTH recipient devices get message_request.created (NO bodyText, NO dm.created!)
    const pSenderDm1 = waitForEnvelope(sockSenderA, (e) => e.type === REALTIME_EVENT_TYPES.DM_CREATED);
    const pRecv1ReqCreated = waitForEnvelope(
      sockRecv1,
      (e) => e.type === REALTIME_EVENT_TYPES.MESSAGE_REQUEST_CREATED,
    );
    const pRecv2ReqCreated = waitForEnvelope(
      sockRecv2,
      (e) => e.type === REALTIME_EVENT_TYPES.MESSAGE_REQUEST_CREATED,
    );

    const send1 = await request(app.getHttpServer())
      .post(`/api/v1/messages/${recipient.id}`)
      .set('Authorization', `Bearer ${senderA.token}`)
      .send({ bodyText: 'SECRET_REQUEST_BODY_1' })
      .expect(201);
    const convAId = send1.body.meta.conversationId as string;

    const [senderDm1, r1Created, r2Created] = await Promise.all([
      pSenderDm1,
      pRecv1ReqCreated,
      pRecv2ReqCreated,
    ]);
    expect(senderDm1.payload.peerRequestState).toBe('pending');
    expect(r1Created.payload.conversationId).toBe(convAId);
    expect(r1Created.payload.sender.id).toBe(senderA.id);
    expect(r1Created.payload.pendingMessagesCount).toBe(1);
    expect(JSON.stringify(r1Created.payload)).not.toContain('SECRET_REQUEST_BODY_1');
    expect(r2Created.payload.conversationId).toBe(convAId);

    // Messages #2 & #3 -> recipient receives message_request.updated (NOT created, NOT dm.created!)
    const pRecv1Upd2 = waitForEnvelope(
      sockRecv1,
      (e) => e.type === REALTIME_EVENT_TYPES.MESSAGE_REQUEST_UPDATED && e.payload.pendingMessagesCount === 2,
    );
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${recipient.id}`)
      .set('Authorization', `Bearer ${senderA.token}`)
      .send({ bodyText: 'SECRET_REQUEST_BODY_2' })
      .expect(201);
    const upd2 = await pRecv1Upd2;
    expect(upd2.payload.senderUserId).toBe(senderA.id);
    expect(JSON.stringify(upd2.payload)).not.toContain('SECRET_REQUEST_BODY_2');

    const pRecv1Upd3 = waitForEnvelope(
      sockRecv1,
      (e) => e.type === REALTIME_EVENT_TYPES.MESSAGE_REQUEST_UPDATED && e.payload.pendingMessagesCount === 3,
    );
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${recipient.id}`)
      .set('Authorization', `Bearer ${senderA.token}`)
      .send({ bodyText: 'SECRET_REQUEST_BODY_3' })
      .expect(201);
    await pRecv1Upd3;

    // Recipient never received dm.created while request remained pending!
    expect(recv1Events.some((e) => e.type === REALTIME_EVENT_TYPES.DM_CREATED)).toBe(false);
    expect(recv1Events.filter((e) => e.type === REALTIME_EVENT_TYPES.MESSAGE_REQUEST_CREATED)).toHaveLength(1);

    // Explicit Accept -> BOTH senderA AND BOTH recipient devices receive message_request.accepted + dm.read
    const pSenderAcc = waitForEnvelope(
      sockSenderA,
      (e) => e.type === REALTIME_EVENT_TYPES.MESSAGE_REQUEST_ACCEPTED,
    );
    const pRecv2Acc = waitForEnvelope(
      sockRecv2,
      (e) => e.type === REALTIME_EVENT_TYPES.MESSAGE_REQUEST_ACCEPTED,
    );
    const pSenderRead = waitForEnvelope(sockSenderA, (e) => e.type === REALTIME_EVENT_TYPES.DM_READ);

    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convAId}/accept`)
      .set('Authorization', `Bearer ${recipient.token}`)
      .send({ markAsRead: true })
      .expect(200);

    const [sAcc, r2Acc, sRead] = await Promise.all([pSenderAcc, pRecv2Acc, pSenderRead]);
    expect(sAcc.payload.conversationId).toBe(convAId);
    expect(sAcc.payload.acceptedByUserId).toBe(recipient.id);
    expect(r2Acc.payload.conversationId).toBe(convAId);
    expect(sRead.payload.markedCount).toBe(3);

    // Request from Sender B -> Rejected: BOTH recipient devices get message_request.rejected; Sender B gets ZERO!
    const sendB = await request(app.getHttpServer())
      .post(`/api/v1/messages/${recipient.id}`)
      .set('Authorization', `Bearer ${senderB.token}`)
      .send({ bodyText: 'Request to be declined' })
      .expect(201);
    const convBId = sendB.body.meta.conversationId as string;

    const pRecv1Rej = waitForEnvelope(
      sockRecv1,
      (e) => e.type === REALTIME_EVENT_TYPES.MESSAGE_REQUEST_REJECTED,
    );
    const pRecv2Rej = waitForEnvelope(
      sockRecv2,
      (e) => e.type === REALTIME_EVENT_TYPES.MESSAGE_REQUEST_REJECTED,
    );

    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convBId}/reject`)
      .set('Authorization', `Bearer ${recipient.token}`)
      .expect(200);

    const [r1Rej, r2Rej] = await Promise.all([pRecv1Rej, pRecv2Rej]);
    expect(r1Rej.payload.conversationId).toBe(convBId);
    expect(r1Rej.payload.peerUserId).toBe(senderB.id);
    expect(r2Rej.payload.rejectedByUserId).toBe(recipient.id);

    await delay(120);
    expect(senderBEvents.some((e) => e.type === REALTIME_EVENT_TYPES.MESSAGE_REQUEST_REJECTED)).toBe(false);
  });

  test('2. RealtimeGateway.handleDmTyping rejects restricted, uninitiated message_requests, pending, declined, friends_only, blocked & deleted_anonymized peers', async () => {
    const alice = await createVerifiedUser('rt2c_ty_alice', 'أليس كتابة');
    const bob = await createVerifiedUser('rt2c_ty_bob', 'بوب كتابة');
    const carol = await createVerifiedUser('rt2c_ty_carol', 'كارول خصوصية');
    const dave = await createVerifiedUser('rt2c_ty_dave', 'ديف محذوف');

    const sockAlice = await connectSocket(alice.token);
    const sockBob = await connectSocket(bob.token);
    const sockCarol = await connectSocket(carol.token);

    const bobTypingEvents: RealtimeEventEnvelope<any, any>[] = [];
    const carolTypingEvents: RealtimeEventEnvelope<any, any>[] = [];
    sockBob.on(REALTIME_ENVELOPE_EVENT, (e) => {
      if (e.type === REALTIME_EVENT_TYPES.DM_TYPING) bobTypingEvents.push(e);
    });
    sockCarol.on(REALTIME_ENVELOPE_EVENT, (e) => {
      if (e.type === REALTIME_EVENT_TYPES.DM_TYPING) carolTypingEvents.push(e);
    });

    // Defect #3 regression: out-of-range BIGINT IDs return clean VALIDATION_ERROR ack (never unhandled 22003!)
    const overflowTyping = await emitWithAck<{ delivered: boolean }>(sockAlice, 'dm:typing', {
      recipientUserId: '99999999999999999999',
      isTyping: true,
    });
    expect(overflowTyping.ok).toBe(false);
    if (!overflowTyping.ok) expect(overflowTyping.error.code).toBe('VALIDATION_ERROR');

    // 2A. Uninitiated non-friend targeting default message_requests user -> REJECTED!
    const ackUninit = await emitWithAck<{ delivered: boolean }>(sockAlice, 'dm:typing', {
      recipientUserId: bob.id,
      isTyping: true,
    });
    expect(ackUninit).toEqual({ ok: true, data: { delivered: false } });

    // 2B. Pending request conversation (both sender -> recipient AND recipient -> sender) -> REJECTED!
    const reqMsg = await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'Pending req' })
      .expect(201);
    const bobConvId = reqMsg.body.meta.conversationId as string;

    await delay(420);
    const ackPendingFromSender = await emitWithAck<{ delivered: boolean }>(sockAlice, 'dm:typing', {
      recipientUserId: bob.id,
      isTyping: true,
    });
    expect(ackPendingFromSender).toEqual({ ok: true, data: { delivered: false } });

    const ackPendingFromRecv = await emitWithAck<{ delivered: boolean }>(sockBob, 'dm:typing', {
      recipientUserId: alice.id,
      isTyping: true,
    });
    expect(ackPendingFromRecv).toEqual({ ok: true, data: { delivered: false } });

    // 2C. Declined conversation -> REJECTED!
    const carolReq = await request(app.getHttpServer())
      .post(`/api/v1/messages/${carol.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'Will be declined' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${carolReq.body.meta.conversationId}/reject`)
      .set('Authorization', `Bearer ${carol.token}`)
      .expect(200);
    const ackDeclined = await emitWithAck<{ delivered: boolean }>(sockAlice, 'dm:typing', {
      recipientUserId: carol.id,
      isTyping: true,
    });
    expect(ackDeclined).toEqual({ ok: true, data: { delivered: false } });

    // 2D. Accept Alice<->Bob -> typing IS delivered with conversationId!
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${bobConvId}/accept`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ markAsRead: true })
      .expect(200);

    await delay(420);
    const pTypingOk = waitForEnvelope(sockBob, (e) => e.type === REALTIME_EVENT_TYPES.DM_TYPING);
    const ackAccepted = await emitWithAck<{ delivered: boolean }>(sockAlice, 'dm:typing', {
      recipientUserId: bob.id,
      isTyping: true,
    });
    expect(ackAccepted).toEqual({ ok: true, data: { delivered: true } });
    const deliveredTyping = await pTypingOk;
    expect(deliveredTyping.payload.conversationId).toBe(bobConvId);
    expect(deliveredTyping.payload.senderUserId).toBe(alice.id);

    // 2E. Asymmetric friends_only change on Bob -> REJECTED immediately!
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ whoCanMessage: 'friends_only' })
      .expect(200);
    await delay(420);
    const ackFriendsOnly = await emitWithAck<{ delivered: boolean }>(sockAlice, 'dm:typing', {
      recipientUserId: bob.id,
      isTyping: true,
    });
    expect(ackFriendsOnly).toEqual({ ok: true, data: { delivered: false } });

    // Restore everyone for next check
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ whoCanMessage: 'everyone' })
      .expect(200);

    // 2F. Mid-session restricted account -> REJECTED immediately even on already-connected socket!
    await db.query(`UPDATE users SET account_status = 'restricted' WHERE id = $1`, [alice.id]);
    await delay(420);
    const ackRestricted = await emitWithAck<{ delivered: boolean }>(sockAlice, 'dm:typing', {
      recipientUserId: bob.id,
      isTyping: true,
    });
    expect(ackRestricted).toEqual({ ok: true, data: { delivered: false } });
    await db.query(`UPDATE users SET account_status = 'active' WHERE id = $1`, [alice.id]);

    // 2G. Anonymized peer -> REJECTED!
    await db.query(`UPDATE users SET account_status = 'deletion_scheduled' WHERE id = $1`, [dave.id]);
    await identity.executeAccountAnonymization(
      { userId: alice.id, sessionId: '1', accountStatus: 'active', roles: ['super_admin'], permissions: ['*'], securityVersion: 1 },
      dave.id,
      { ipAddress: '127.0.0.1', userAgent: 'jest', requestId: 'req_ty_anon', lang: 'ar' },
    );
    const ackAnon = await emitWithAck<{ delivered: boolean }>(sockAlice, 'dm:typing', {
      recipientUserId: dave.id,
      isTyping: true,
    });
    expect(ackAnon).toEqual({ ok: true, data: { delivered: false } });

    // 2H. Bilateral block -> REJECTED!
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(201);
    await delay(420);
    const ackBlocked = await emitWithAck<{ delivered: boolean }>(sockAlice, 'dm:typing', {
      recipientUserId: bob.id,
      isTyping: true,
    });
    expect(ackBlocked).toEqual({ ok: true, data: { delivered: false } });

    await delay(100);
    // Strictly 1 typing event ever reached Bob (only during 2D accepted state!) and 0 reached Carol
    expect(bobTypingEvents).toHaveLength(1);
    expect(carolTypingEvents).toHaveLength(0);
  });

  test('3. dm:delivered emits dm.delivered ONLY on genuine recipient ack in accepted thread and blocks spoofing / pending leaks', async () => {
    const sender = await createVerifiedUser('rt2c_dlv_s', 'مرسل تسليم');
    const receiver = await createVerifiedUser('rt2c_dlv_r', 'مستلم تسليم');
    const intruder = await createVerifiedUser('rt2c_dlv_x', 'دخيل تسليم');

    const sockSender = await connectSocket(sender.token);
    const sockReceiver = await connectSocket(receiver.token);
    const sockIntruder = await connectSocket(intruder.token);

    const senderDeliveredEvents: RealtimeEventEnvelope<any, any>[] = [];
    sockSender.on(REALTIME_ENVELOPE_EVENT, (e) => {
      if (e.type === REALTIME_EVENT_TYPES.DM_DELIVERED) senderDeliveredEvents.push(e);
    });

    // Pending request message -> recipient ack MUST NOT emit dm.delivered before acceptance!
    const pendMsg = await request(app.getHttpServer())
      .post(`/api/v1/messages/${receiver.id}`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: 'Pending delivery test' })
      .expect(201);
    const convId = pendMsg.body.meta.conversationId as string;
    const pendMsgId = pendMsg.body.data.id as string;

    const ackPend = await emitWithAck<{ delivered: boolean }>(sockReceiver, 'dm:delivered', {
      conversationId: convId,
      messageId: pendMsgId,
    });
    expect(ackPend).toEqual({ ok: true, data: { delivered: false } });

    // Accept conversation and send accepted message
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/accept`)
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({ markAsRead: true })
      .expect(200);

    const accMsg = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: 'Accepted delivery test' })
      .expect(201);
    const accMsgId = accMsg.body.data.id as string;

    // Anti-spoofing #1: Sender CANNOT spoof delivery ack on their own outgoing message!
    const spoofSelf = await emitWithAck<{ delivered: boolean }>(sockSender, 'dm:delivered', {
      conversationId: convId,
      messageId: accMsgId,
    });
    expect(spoofSelf.ok).toBe(false);
    if (!spoofSelf.ok) expect(spoofSelf.error.code).toBe('CONVERSATION_NOT_FOUND');

    // Anti-spoofing #2: Non-member intruder CANNOT spoof delivery ack!
    const spoofIntruder = await emitWithAck<{ delivered: boolean }>(sockIntruder, 'dm:delivered', {
      conversationId: convId,
      messageId: accMsgId,
    });
    expect(spoofIntruder.ok).toBe(false);
    if (!spoofIntruder.ok) expect(spoofIntruder.error.code).toBe('CONVERSATION_NOT_FOUND');

    // Genuine recipient ack -> emits dm.delivered to sender!
    const pDelivered = waitForEnvelope(sockSender, (e) => e.type === REALTIME_EVENT_TYPES.DM_DELIVERED);
    const ackReal = await emitWithAck<{ delivered: boolean; deliveredAt?: string }>(
      sockReceiver,
      'dm:delivered',
      { conversationId: convId, messageId: accMsgId },
    );
    expect(ackReal.ok).toBe(true);
    if (ackReal.ok) {
      expect(ackReal.data.delivered).toBe(true);
      expect(typeof ackReal.data.deliveredAt).toBe('string');
    }
    const dlvEnv = await pDelivered;
    expect(dlvEnv.payload.conversationId).toBe(convId);
    expect(dlvEnv.payload.messageId).toBe(accMsgId);
    expect(dlvEnv.payload.recipientUserId).toBe(receiver.id);

    // Duplicate ack from same socket -> deduplicated (no second dm.delivered!)
    const ackDup = await emitWithAck<{ delivered: boolean }>(sockReceiver, 'dm:delivered', {
      conversationId: convId,
      messageId: accMsgId,
    });
    expect(ackDup).toEqual({ ok: true, data: { delivered: false } });
    await delay(100);
    expect(senderDeliveredEvents).toHaveLength(1);
  });

  test('4. Multi-session bilateral block broadcasts messaging.cache_purge to ALL sessions of both users + measures p95 dm.created latency (<250ms) + read-only ?sinceId=', async () => {
    const uA = await createVerifiedUser('rt2c_blk_a', 'مستخدم حظر أ');
    const uB = await createVerifiedUser('rt2c_blk_b', 'مستخدم حظر ب');
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${uB.token}`)
      .send({ whoCanMessage: 'everyone' })
      .expect(200);

    const uAToken2 = await loginSecondDevice(uA);
    const uBToken2 = await loginSecondDevice(uB);

    const aDev1 = await connectSocket(uA.token);
    const aDev2 = await connectSocket(uAToken2);
    const bDev1 = await connectSocket(uB.token);
    const bDev2 = await connectSocket(uBToken2);

    // Measure end-to-end dm.created Socket.IO latency over N=15 consecutive messages
    const latenciesMs: number[] = [];
    let firstMsgId = '';
    let convId = '';
    for (let i = 1; i <= 15; i += 1) {
      const pRecv = waitForEnvelope(
        bDev1,
        (e) => e.type === REALTIME_EVENT_TYPES.DM_CREATED && e.payload.bodyText === `Latency msg #${i}`,
      );
      const t0 = performance.now();
      const res = await request(app.getHttpServer())
        .post(`/api/v1/messages/${uB.id}`)
        .set('Authorization', `Bearer ${uA.token}`)
        .send({ bodyText: `Latency msg #${i}` })
        .expect(201);
      await pRecv;
      latenciesMs.push(performance.now() - t0);
      if (i === 1) {
        firstMsgId = res.body.data.id as string;
        convId = res.body.meta.conversationId as string;
      }
    }

    latenciesMs.sort((a, b) => a - b);
    const p50 = latenciesMs[Math.ceil(0.5 * latenciesMs.length) - 1];
    const p95 = latenciesMs[Math.ceil(0.95 * latenciesMs.length) - 1];
    const max = latenciesMs[latenciesMs.length - 1];
    // eslint-disable-next-line no-console
    console.log(
      '[PHASE_2C_METRICS]',
      JSON.stringify({
        samples: latenciesMs.length,
        minMs: Number(latenciesMs[0].toFixed(2)),
        p50Ms: Number(p50.toFixed(2)),
        p95Ms: Number(p95.toFixed(2)),
        maxMs: Number(max.toFixed(2)),
      }),
    );
    expect(p95).toBeLessThan(250);

    // Verify GET ?sinceId= is 100% read-only (does NOT mutate readAt or unreadCount!)
    const sinceRes = await request(app.getHttpServer())
      .get(`/api/v1/messages/${uA.id}?sinceId=${firstMsgId}`)
      .set('Authorization', `Bearer ${uB.token}`)
      .expect(200);
    expect(sinceRes.body.data).toHaveLength(14);
    expect(sinceRes.body.data.every((m: { readAt: string | null }) => m.readAt === null)).toBe(true);

    // Bilateral block -> ALL 4 active sockets (2 for A + 2 for B) receive messaging.cache_purge immediately!
    const pPurgeA1 = waitForEnvelope(aDev1, (e) => e.type === REALTIME_EVENT_TYPES.MESSAGING_CACHE_PURGE);
    const pPurgeA2 = waitForEnvelope(aDev2, (e) => e.type === REALTIME_EVENT_TYPES.MESSAGING_CACHE_PURGE);
    const pPurgeB1 = waitForEnvelope(bDev1, (e) => e.type === REALTIME_EVENT_TYPES.MESSAGING_CACHE_PURGE);
    const pPurgeB2 = waitForEnvelope(bDev2, (e) => e.type === REALTIME_EVENT_TYPES.MESSAGING_CACHE_PURGE);

    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${uB.id}`)
      .set('Authorization', `Bearer ${uA.token}`)
      .expect(201);

    const [pA1, pA2, pB1, pB2] = await Promise.all([pPurgeA1, pPurgeA2, pPurgeB1, pPurgeB2]);
    for (const ev of [pA1, pA2]) {
      expect(ev.payload).toMatchObject({
        scope: 'messaging',
        peerUserId: uB.id,
        conversationId: convId,
        reason: 'BILATERAL_BLOCK',
      });
    }
    for (const ev of [pB1, pB2]) {
      expect(ev.payload).toMatchObject({
        scope: 'messaging',
        peerUserId: uA.id,
        conversationId: convId,
        reason: 'BILATERAL_BLOCK',
      });
    }
  });
});
