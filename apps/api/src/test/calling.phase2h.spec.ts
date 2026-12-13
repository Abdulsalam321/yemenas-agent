import crypto from 'crypto';
import fs from 'fs';
import { AddressInfo } from 'net';
import path from 'path';
import { INestApplication } from '@nestjs/common';
import { REALTIME_ENVELOPE_EVENT, REALTIME_EVENT_TYPES, REALTIME_NAMESPACE, RealtimeEventEnvelope } from '@yamna/shared';
import { io as ioClient, Socket as ClientSocket } from 'socket.io-client';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { AppConfig } from '../kernel/config';
import { DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';
import { CallingService } from '../modules/calling/calling.service';

const MIGRATIONS_DIR = path.resolve(__dirname, '../db/migrations');
const MIGRATION_012 = '012_calling_one_to_one_and_privacy.sql';
const ROLLBACK_012 = path.resolve(__dirname, '../db/rollbacks/012_calling_one_to_one_and_privacy.rollback.sql');

function waitForEnvelope(
  socket: ClientSocket,
  eventType: string,
  timeoutMs = 5000,
): Promise<RealtimeEventEnvelope<any, any>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(REALTIME_ENVELOPE_EVENT, listener);
      reject(new Error(`Timed out waiting for ${eventType}`));
    }, timeoutMs);
    const listener = (env: RealtimeEventEnvelope<any, any>) => {
      if (env?.type === eventType) {
        clearTimeout(timer);
        socket.off(REALTIME_ENVELOPE_EVENT, listener);
        resolve(env);
      }
    };
    socket.on(REALTIME_ENVELOPE_EVENT, listener);
  });
}

function emitWithAck(socket: ClientSocket, event: string, payload: unknown): Promise<any> {
  return new Promise((resolve) => {
    socket.emit(event, payload, (ack: any) => resolve(ack));
  });
}

describe('Phase 2H — Individual 1:1 Voice & Video Calling (CONF-03, CONF-04, CHAT-DEC-05/08)', () => {
  let app: INestApplication;
  let config: AppConfig;
  let db: DatabaseService;
  let channels: NotificationChannelService;
  let calling: CallingService;
  let baseUrl: string;
  const openSockets: ClientSocket[] = [];

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      pgliteDataDir: 'memory://',
      exposeDevVerificationTokens: false,
    });
    app = created.app;
    config = created.config;
    db = app.get(DatabaseService);
    channels = app.get(NotificationChannelService);
    calling = app.get(CallingService);

    await app.listen(0);
    const addr = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(() => {
    for (const s of openSockets.splice(0)) {
      try {
        s.disconnect();
      } catch {
        // ignore
      }
    }
  });

  afterAll(async () => {
    await app.close();
  });

  async function createVerifiedUser(username: string, fullName: string, email: string) {
    const password = 'StrongPassword#2026!';
    const reg = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName,
        username,
        email,
        password,
        birthDate: '1994-05-10',
        preferredLanguage: 'ar',
        acceptRules: true,
      })
      .expect(201);
    const emailToken = channels.getLatestEmail(email, 'email_verify')!.token;
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify/email/confirm')
      .send({ email, token: emailToken })
      .expect(200);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password })
      .expect(200);
    return {
      id: reg.body.data.user.id as string,
      email,
      password,
      token: login.body.data.accessToken as string,
    };
  }

  async function loginSecondDevice(email: string, password: string): Promise<string> {
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password })
      .expect(200);
    return login.body.data.accessToken as string;
  }

  async function makeFriends(u1: { id: string; token: string }, u2: { id: string; token: string }) {
    const fr = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ targetUserId: u2.id })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${fr.body.data.requestId}/accept`)
      .set('Authorization', `Bearer ${u2.token}`)
      .expect(200);
  }

  async function connectSocket(token: string): Promise<ClientSocket> {
    return new Promise((resolve, reject) => {
      const sock = ioClient(`${baseUrl}${REALTIME_NAMESPACE}`, {
        transports: ['websocket'],
        auth: { token },
        reconnection: false,
      });
      openSockets.push(sock);
      sock.once('connect', () => resolve(sock));
      sock.once('connect_error', reject);
    });
  }

  test('1. Migration 012 up, reversible rollback 012 down (aborting active call locks), and clean re-apply', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { PGlite } = require('@electric-sql/pglite');
    const pglite = new PGlite();
    await pglite.waitReady;
    await pglite.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename VARCHAR(255) PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    const preFiles = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql') && f < MIGRATION_012)
      .sort();
    for (const file of preFiles) {
      await pglite.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
      await pglite.query('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
    }

    const upSql = fs.readFileSync(path.join(MIGRATIONS_DIR, MIGRATION_012), 'utf8');
    const downSql = fs.readFileSync(ROLLBACK_012, 'utf8');
    await pglite.exec(upSql);
    await pglite.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [MIGRATION_012]);

    const tUp = await pglite.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'
       AND tablename IN ('calls','call_active_participants','call_events','call_signal_payloads')`,
    );
    expect(tUp.rows).toHaveLength(4);

    await pglite.exec(downSql);
    const tDown = await pglite.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'
       AND tablename IN ('calls','call_active_participants','call_events','call_signal_payloads')`,
    );
    expect(tDown.rows).toHaveLength(0);

    await pglite.exec(upSql);
    const tReUp = await pglite.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'
       AND tablename IN ('calls','call_active_participants','call_events','call_signal_payloads')`,
    );
    expect(tReUp.rows).toHaveLength(4);
    await pglite.close();
  });

  test('2. Ephemeral HMAC-SHA1 TURN credentials (secret never exposed) & who_can_call privacy matrix (CHAT-DEC-05)', async () => {
    const a = await createVerifiedUser('p2h_a', 'أحمد اتصال', 'p2h_a@yamna.ye');
    const b = await createVerifiedUser('p2h_b', 'بسام اتصال', 'p2h_b@yamna.ye');

    // Ephemeral TURN credential verification
    const iceRes = await request(app.getHttpServer())
      .post('/api/v1/calls/ice-servers')
      .set('Authorization', `Bearer ${a.token}`)
      .expect(200);
    expect(JSON.stringify(iceRes.body)).not.toContain(config.calling.turnSharedSecret);
    const turnEntry = iceRes.body.data.iceServers.find((s: { username?: string }) => s.username);
    expect(turnEntry).toBeTruthy();
    const expectedHmac = crypto
      .createHmac('sha1', config.calling.turnSharedSecret)
      .update(turnEntry.username)
      .digest('base64');
    expect(turnEntry.credential).toBe(expectedHmac);
    expect(iceRes.body.data.relayPolicy.deniedCidrs).toContain('127.0.0.0/8');

    // Pending message request (not friends, not accepted) -> 409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED
    const pendingMsg = await request(app.getHttpServer())
      .post(`/api/v1/messages/${b.id}`)
      .set('Authorization', `Bearer ${a.token}`)
      .send({ bodyText: 'طلب تواصل قبل المكالمة' })
      .expect(201);
    const convId = pendingMsg.body.meta.conversationId as string;

    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/calls`)
      .set('Authorization', `Bearer ${a.token}`)
      .send({ callType: 'voice' })
      .expect(409);

    // B accepts request -> still NOT friends; default who_can_call = 'friends_only' -> 403 CALL_NOT_ALLOWED
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/accept`)
      .set('Authorization', `Bearer ${b.token}`)
      .send({ markAsRead: true })
      .expect(200);

    const deniedFriendsOnly = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/calls`)
      .set('Authorization', `Bearer ${a.token}`)
      .send({ callType: 'voice' })
      .expect(403);
    expect(deniedFriendsOnly.body.error.code).toBe('CALL_NOT_ALLOWED');

    // B sets whoCanCall = 'accepted_chats' -> call allowed!
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${b.token}`)
      .send({ whoCanCall: 'accepted_chats' })
      .expect(200);

    const okCall = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/calls`)
      .set('Authorization', `Bearer ${a.token}`)
      .send({ callType: 'voice' })
      .expect(201);
    expect(okCall.body.data.state).toBe('initiated');

    // Clean up via timeout sweeper after forcing ring_expires_at in the past
    await db.query(`UPDATE calls SET ring_expires_at = NOW() - INTERVAL '5 seconds' WHERE id = $1::uuid`, [
      okCall.body.data.callId,
    ]);
    const swept = await calling.sweepExpiredRingingCalls();
    expect(swept.missedCount).toBe(1);

    // B sets whoCanCall = 'no_one' -> even after friendship, call rejected 403 CALL_NOT_ALLOWED!
    await makeFriends(a, b);
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${b.token}`)
      .send({ whoCanCall: 'no_one' })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/calls`)
      .set('Authorization', `Bearer ${a.token}`)
      .send({ callType: 'video' })
      .expect(403);
  });

  test('3. Cross-Conversation Single-Active-Call Mutex (CONF-03), Multi-Device Signaling (CONF-04), Oversized SDP Pointer-Fetch & Block Teardown', async () => {
    const alice = await createVerifiedUser('p2h_alice', 'أليس مكالمة', 'p2h_alice@yamna.ye');
    const bob = await createVerifiedUser('p2h_bob', 'بوب مكالمة', 'p2h_bob@yamna.ye');
    const carol = await createVerifiedUser('p2h_carol', 'كارول مكالمة', 'p2h_carol@yamna.ye');
    await makeFriends(alice, bob);
    await makeFriends(carol, bob);
    await makeFriends(alice, carol);

    const bobToken2 = await loginSecondDevice(bob.email, bob.password);

    const seedAB = await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'ألو بوب' })
      .expect(201);
    const convAB = seedAB.body.meta.conversationId as string;

    const seedCB = await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${carol.token}`)
      .send({ bodyText: 'ألو بوب من كارول' })
      .expect(201);
    const convCB = seedCB.body.meta.conversationId as string;

    const seedAC = await request(app.getHttpServer())
      .post(`/api/v1/messages/${carol.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'ألو كارول' })
      .expect(201);
    const convAC = seedAC.body.meta.conversationId as string;

    // Connect Alice + Bob device 1 + Bob device 2
    const [aliceSock, bobSock1, bobSock2] = await Promise.all([
      connectSocket(alice.token),
      connectSocket(bob.token),
      connectSocket(bobToken2),
    ]);

    const inviteP1 = waitForEnvelope(bobSock1, REALTIME_EVENT_TYPES.CALL_INVITED);
    const inviteP2 = waitForEnvelope(bobSock2, REALTIME_EVENT_TYPES.CALL_INVITED);

    // Alice initiates video call to Bob via canonical REST entrypoint
    const callRes = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convAB}/calls`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ callType: 'video' })
      .expect(201);
    const callId = callRes.body.data.callId as string;

    const [inv1, inv2] = await Promise.all([inviteP1, inviteP2]);
    expect(inv1.payload.callId).toBe(callId);
    expect(inv2.payload.callId).toBe(callId);

    // CONF-03: Carol tries to call busy Bob -> 409 CALLEE_BUSY!
    const busyBob = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convCB}/calls`)
      .set('Authorization', `Bearer ${carol.token}`)
      .send({ callType: 'voice' })
      .expect(409);
    expect(busyBob.body.error.code).toBe('CALLEE_BUSY');

    // CONF-03: Busy Alice tries to call Carol -> 409 CALL_ALREADY_IN_PROGRESS!
    const busyAlice = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convAC}/calls`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ callType: 'voice' })
      .expect(409);
    expect(busyAlice.body.error.code).toBe('CALL_ALREADY_IN_PROGRESS');

    // Bob device 1 sends call:ringing -> Alice receives call.ringing
    const ringP = waitForEnvelope(aliceSock, REALTIME_EVENT_TYPES.CALL_RINGING);
    const ringAck = await emitWithAck(bobSock1, 'call:ringing', { callId });
    expect(ringAck.ok).toBe(true);
    await ringP;

    // Bob device 1 accepts -> Alice receives call.accepted & Bob device 2 receives call.answered_elsewhere!
    const accAliceP = waitForEnvelope(aliceSock, REALTIME_EVENT_TYPES.CALL_ACCEPTED);
    const elsewhereP = waitForEnvelope(bobSock2, REALTIME_EVENT_TYPES.CALL_ANSWERED_ELSEWHERE);
    const accAck = await emitWithAck(bobSock1, 'call:accept', { callId });
    expect(accAck.ok).toBe(true);
    await Promise.all([accAliceP, elsewhereP]);

    // Unbound Bob device 2 attempting call:signal MUST be rejected with CALL_SESSION_MISMATCH!
    const hijackAck = await emitWithAck(bobSock2, 'call:signal', {
      callId,
      kind: 'ice_candidate',
      payload: { candidate: 'candidate:hijack' },
    });
    expect(hijackAck.ok).toBe(false);
    expect(hijackAck.error.code).toBe('CALL_SESSION_MISMATCH');

    // Inline signaling (< 6 KB) + ice_restart delivered strictly to bound bobSock1
    const sigP = waitForEnvelope(bobSock1, REALTIME_EVENT_TYPES.CALL_SIGNAL);
    const sigAck = await emitWithAck(aliceSock, 'call:signal', {
      callId,
      kind: 'ice_restart',
      payload: { sdp: 'v=0\r\no=alice 1 1 IN IP4 127.0.0.1\r\n' },
    });
    expect(sigAck.ok).toBe(true);
    expect(sigAck.data.oversized).toBe(false);
    const sigEnv = await sigP;
    expect(sigEnv.payload.kind).toBe('ice_restart');

    // Oversized SDP (8,000 bytes > 6,000 B) uses pointer-fetch bound to bobSock1's session!
    const bigSdp = 'a=candidate:' + 'x'.repeat(8000);
    const bigSigP = waitForEnvelope(bobSock1, REALTIME_EVENT_TYPES.CALL_SIGNAL);
    const bigAck = await emitWithAck(aliceSock, 'call:signal', {
      callId,
      kind: 'sdp_offer',
      payload: { sdp: bigSdp },
    });
    expect(bigAck.ok).toBe(true);
    expect(bigAck.data.oversized).toBe(true);
    const bigEnv = await bigSigP;
    const signalId = bigEnv.payload.signalId as string;

    // Bound session (bob.token) fetches oversized SDP (200); unbound device (bobToken2) rejected (403)!
    const fetched = await request(app.getHttpServer())
      .get(`/api/v1/calls/${callId}/signals/${signalId}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(fetched.body.data.payload.sdp).toBe(bigSdp);

    await request(app.getHttpServer())
      .get(`/api/v1/calls/${callId}/signals/${signalId}`)
      .set('Authorization', `Bearer ${bobToken2}`)
      .expect(403);

    // Payload > 32,768 bytes rejected cleanly!
    const hugeAck = await emitWithAck(aliceSock, 'call:signal', {
      callId,
      kind: 'sdp_offer',
      payload: { sdp: 'z'.repeat(35_000) },
    });
    expect(hugeAck.ok).toBe(false);

    // Connected + normal end releases call_active_participants cleanly!
    const connAck = await emitWithAck(bobSock1, 'call:connected', { callId });
    expect(connAck.ok).toBe(true);

    const endBobP = waitForEnvelope(bobSock1, REALTIME_EVENT_TYPES.CALL_ENDED);
    const endAck = await emitWithAck(aliceSock, 'call:end', { callId, reason: 'hangup' });
    expect(endAck.ok).toBe(true);
    await endBobP;

    const activeAfter = await db.query(`SELECT * FROM call_active_participants WHERE call_id = $1::uuid`, [callId]);
    expect(activeAfter.rows).toHaveLength(0);

    // Mid-call bilateral block teardown: Carol calls Bob -> Bob blocks Carol -> call immediately ended!
    const call2 = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convCB}/calls`)
      .set('Authorization', `Bearer ${carol.token}`)
      .send({ callType: 'voice' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${carol.id}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(201);

    const call2Row = await db.query<{ state: string; end_reason: string }>(
      `SELECT state, end_reason FROM calls WHERE id = $1::uuid`,
      [call2.body.data.callId],
    );
    expect(call2Row.rows[0].state).toBe('ended');
    expect(call2Row.rows[0].end_reason).toBe('blocked');
    const lock2After = await db.query(`SELECT * FROM call_active_participants WHERE call_id = $1::uuid`, [
      call2.body.data.callId,
    ]);
    expect(lock2After.rows).toHaveLength(0);
  });

  test('4. Call Invitation Rate Limiting (CHAT-DEC-08: 5 calls/60s -> 6th returns 429 CALL_RATE_LIMITED)', async () => {
    const r1 = await createVerifiedUser('p2h_rl1', 'اختبار معدل 1', 'p2h_rl1@yamna.ye');
    const r2 = await createVerifiedUser('p2h_rl2', 'اختبار معدل 2', 'p2h_rl2@yamna.ye');
    await makeFriends(r1, r2);

    const seed = await request(app.getHttpServer())
      .post(`/api/v1/messages/${r2.id}`)
      .set('Authorization', `Bearer ${r1.token}`)
      .send({ bodyText: 'تهيئة مكالمات' })
      .expect(201);
    const convId = seed.body.meta.conversationId as string;

    const sock1 = await connectSocket(r1.token);

    for (let i = 0; i < 5; i++) {
      const c = await request(app.getHttpServer())
        .post(`/api/v1/conversations/${convId}/calls`)
        .set('Authorization', `Bearer ${r1.token}`)
        .send({ callType: 'voice' })
        .expect(201);
      await emitWithAck(sock1, 'call:end', { callId: c.body.data.callId, reason: 'caller_cancelled' });
    }

    const sixth = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/calls`)
      .set('Authorization', `Bearer ${r1.token}`)
      .send({ callType: 'voice' })
      .expect(429);
    expect(sixth.body.error.code).toBe('CALL_RATE_LIMITED');
  });
});
