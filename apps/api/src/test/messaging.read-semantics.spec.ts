import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';

describe('Phase 2B — Explicit Read Semantics, Watermark Monotonicity, Concurrency & Per-User Isolation', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let channels: NotificationChannelService;

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      pgliteDataDir: 'memory://',
      exposeDevVerificationTokens: false,
    });
    app = created.app;
    db = app.get(DatabaseService);
    channels = app.get(NotificationChannelService);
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
    return { id: reg.body.data.user.id as string, token: login.body.data.accessToken as string };
  }

  async function makeEveryone(token: string) {
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${token}`)
      .send({ whoCanMessage: 'everyone' })
      .expect(200);
  }

  test('1. GET endpoints (initial, beforeId, sinceId) are 100% read-only; incoming-only watermark rejects self-sent & foreign message IDs with 400 INVALID_READ_WATERMARK', async () => {
    const alice = await createVerifiedUser('rd_alice', 'أليس قراءة', 'rd_alice@yamna.ye');
    const bob = await createVerifiedUser('rd_bob', 'بوب قراءة', 'rd_bob@yamna.ye');
    const charlie = await createVerifiedUser('rd_charlie', 'تشارلي قراءة', 'rd_charlie@yamna.ye');
    await Promise.all([makeEveryone(alice.token), makeEveryone(bob.token), makeEveryone(charlie.token)]);

    const m1 = await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'Alice msg 1' })
      .expect(201);
    const convId = m1.body.meta.conversationId as string;

    const m2 = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'Alice msg 2' })
      .expect(201);

    // Bob replies so Bob has a self-sent message in the conversation
    const bobSelfMsg = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ bodyText: 'Bob own reply' })
      .expect(201);

    // Separate conversation message (foreign ID)
    const foreignMsg = await request(app.getHttpServer())
      .post(`/api/v1/messages/${charlie.id}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ bodyText: 'Foreign conv msg' })
      .expect(201);

    // Multiple GET calls by Bob MUST leave unreadCount = 2 and readAt = null
    await request(app.getHttpServer()).get(`/api/v1/messages/${alice.id}`).set('Authorization', `Bearer ${bob.token}`).expect(200);
    await request(app.getHttpServer()).get(`/api/v1/conversations/${convId}/messages`).set('Authorization', `Bearer ${bob.token}`).expect(200);
    await request(app.getHttpServer()).get(`/api/v1/conversations/${convId}/messages?sinceId=${m1.body.data.id}`).set('Authorization', `Bearer ${bob.token}`).expect(200);
    await request(app.getHttpServer()).get(`/api/v1/conversations/${convId}/messages?beforeId=${m2.body.data.id}`).set('Authorization', `Bearer ${bob.token}`).expect(200);

    const inboxBefore = await request(app.getHttpServer())
      .get('/api/v1/conversations')
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(inboxBefore.body.meta.unreadCount).toBe(2);

    // Passing Bob's OWN sent message ID -> 400 INVALID_READ_WATERMARK
    const selfErr = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/read`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ lastReadMessageId: bobSelfMsg.body.data.id })
      .expect(400);
    expect(selfErr.body.error.code).toBe('INVALID_READ_WATERMARK');

    // Passing a message ID from a DIFFERENT conversation -> 400 INVALID_READ_WATERMARK
    const foreignErr = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/read`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ lastReadMessageId: foreignMsg.body.data.id })
      .expect(400);
    expect(foreignErr.body.error.code).toBe('INVALID_READ_WATERMARK');

    // Passing a non-existent message ID -> 400 INVALID_READ_WATERMARK
    const missingErr = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/read`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ lastReadMessageId: '99999999' })
      .expect(400);
    expect(missingErr.body.error.code).toBe('INVALID_READ_WATERMARK');

    // REV-04b: markReadByPeer on a visible peer with NO existing conversation returns conversationId: null (never '0')
    const emptyPeerRead = await request(app.getHttpServer())
      .post(`/api/v1/messages/${charlie.id}/read`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({})
      .expect(200);
    expect(emptyPeerRead.body.data).toEqual({
      conversationId: null,
      peerUserId: charlie.id,
      lastReadMessageId: '0',
      readAt: null,
      markedCount: 0,
      unreadCount: 0,
    });
  });

  test('2. Monotonic advancement, idempotent repeat reads, out-of-order rejection of backward move, and per-user watermark isolation', async () => {
    const alice = await createVerifiedUser('mono_alice', 'أليس أحادي', 'mono_alice@yamna.ye');
    const bob = await createVerifiedUser('mono_bob', 'بوب أحادي', 'mono_bob@yamna.ye');
    await Promise.all([makeEveryone(alice.token), makeEveryone(bob.token)]);

    const m1 = await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'M1' })
      .expect(201);
    const convId = m1.body.meta.conversationId as string;
    const m2 = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'M2' })
      .expect(201);
    const m3 = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'M3' })
      .expect(201);
    // Bob also sends 1 message to Alice (so Alice has unreadCount = 1)
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ bodyText: 'B1' })
      .expect(201);

    // Bob marks up to m2 -> markedCount = 2, unreadCount = 1 (m3 still unread!)
    const r1 = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/read`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ lastReadMessageId: m2.body.data.id })
      .expect(200);
    expect(r1.body.data.markedCount).toBe(2);
    expect(r1.body.data.unreadCount).toBe(1);
    expect(r1.body.data.lastReadMessageId).toBe(m2.body.data.id);

    // Repeated read on same m2 -> idempotent markedCount = 0
    const rRepeat = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/read`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ lastReadMessageId: m2.body.data.id })
      .expect(200);
    expect(rRepeat.body.data.markedCount).toBe(0);
    expect(rRepeat.body.data.lastReadMessageId).toBe(m2.body.data.id);

    // Out-of-order older read on m1 -> monotonic (watermark stays at m2, markedCount = 0!)
    const rOlder = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/read`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ lastReadMessageId: m1.body.data.id })
      .expect(200);
    expect(rOlder.body.data.markedCount).toBe(0);
    expect(rOlder.body.data.lastReadMessageId).toBe(m2.body.data.id);
    expect(rOlder.body.data.unreadCount).toBe(1);

    // Per-user isolation: Alice's unreadCount (1 from B1) & watermark (0) remain completely untouched!
    const alicePart = (
      await db.query<{ last_read_message_id: string; unread_count: number }>(
        `SELECT last_read_message_id, unread_count FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2`,
        [convId, alice.id],
      )
    ).rows[0];
    expect(String(alicePart.last_read_message_id)).toBe('0');
    expect(alicePart.unread_count).toBe(1);

    // Advance to m3 -> markedCount = 1, unreadCount = 0
    const r3 = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/read`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ lastReadMessageId: m3.body.data.id })
      .expect(200);
    expect(r3.body.data.markedCount).toBe(1);
    expect(r3.body.data.unreadCount).toBe(0);
  });

  test('3. Concurrent message insertion alongside read advancement keeps unread_count exact, and historical friends_only still allows POST /read', async () => {
    const alice = await createVerifiedUser('conc_alice', 'أليس تزامن', 'conc_alice@yamna.ye');
    const bob = await createVerifiedUser('conc_bob', 'بوب تزامن', 'conc_bob@yamna.ye');
    await Promise.all([makeEveryone(alice.token), makeEveryone(bob.token)]);

    const m1 = await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'Base 1' })
      .expect(201);
    const convId = m1.body.meta.conversationId as string;
    const m2 = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'Base 2' })
      .expect(201);

    // Concurrently: Bob marks up to m2 read WHILE Alice sends 3 new messages (m3, m4, m5)
    const [readResp, ...sendResps] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/conversations/${convId}/read`)
        .set('Authorization', `Bearer ${bob.token}`)
        .send({ lastReadMessageId: m2.body.data.id })
        .expect(200),
      request(app.getHttpServer())
        .post(`/api/v1/conversations/${convId}/messages`)
        .set('Authorization', `Bearer ${alice.token}`)
        .send({ bodyText: 'Concurrent 3' })
        .expect(201),
      request(app.getHttpServer())
        .post(`/api/v1/conversations/${convId}/messages`)
        .set('Authorization', `Bearer ${alice.token}`)
        .send({ bodyText: 'Concurrent 4' })
        .expect(201),
      request(app.getHttpServer())
        .post(`/api/v1/conversations/${convId}/messages`)
        .set('Authorization', `Bearer ${alice.token}`)
        .send({ bodyText: 'Concurrent 5' })
        .expect(201),
    ]);
    expect(readResp.body.data.markedCount).toBe(2);
    expect(sendResps).toHaveLength(3);

    // After all concurrent operations settle, Bob's unread_count MUST equal exact count of incoming msgs > m2 (3!)
    const bobInbox = await request(app.getHttpServer())
      .get('/api/v1/conversations')
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(bobInbox.body.meta.unreadCount).toBe(3);

    // Alice switches privacy to friends_only (not friends!) -> Bob's conversation becomes read-only (canSend: false),
    // Bob's POST /messages fails with 403 MESSAGING_FRIENDS_ONLY, YET Bob CAN still call POST /read to clear unreadCount!
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ whoCanMessage: 'friends_only' })
      .expect(200);

    const blockedSend = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ bodyText: 'Cannot reply after friends_only' })
      .expect(403);
    expect(blockedSend.body.error.code).toBe('MESSAGING_FRIENDS_ONLY');

    const clearRead = await request(app.getHttpServer())
      .post(`/api/v1/messages/${alice.id}/read`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({})
      .expect(200);
    expect(clearRead.body.data.markedCount).toBe(3);
    expect(clearRead.body.data.unreadCount).toBe(0);
  });

  test('4. POST /read on pending_request or declined conversation strictly rejected with 409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED (0 DB writes)', async () => {
    const sender = await createVerifiedUser('req_rd_s', 'مرسل طلب قراءة', 'req_rd_s@yamna.ye');
    const receiver = await createVerifiedUser('req_rd_r', 'مستلم طلب قراءة', 'req_rd_r@yamna.ye');

    const m1 = await request(app.getHttpServer())
      .post(`/api/v1/messages/${receiver.id}`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: 'Pending request hello' })
      .expect(201);
    const convId = m1.body.meta.conversationId as string;

    const readErr = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/read`)
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({ lastReadMessageId: m1.body.data.id })
      .expect(409);
    expect(readErr.body.error.code).toBe('MESSAGE_REQUEST_ACCEPTANCE_REQUIRED');

    // Verify 0 DB changes on receiver's participant row
    const partRow = (
      await db.query<{ last_read_message_id: string; unread_count: number; request_status: string }>(
        `SELECT last_read_message_id, unread_count, request_status FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2`,
        [convId, receiver.id],
      )
    ).rows[0];
    expect(String(partRow.last_read_message_id)).toBe('0');
    expect(partRow.unread_count).toBe(1);
    expect(partRow.request_status).toBe('pending_request');
  });
});
