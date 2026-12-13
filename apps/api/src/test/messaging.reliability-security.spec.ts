import { INestApplication } from '@nestjs/common';
import { REALTIME_EVENT_TYPES } from '@yamna/shared';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';
import { RateLimitService } from '../kernel/rate-limit.service';
import { IdentityService } from '../modules/identity/identity.service';
import { MessagingRepository } from '../modules/messaging/messaging.repository';
import { NotificationsService } from '../modules/notifications/notifications.service';
import { DomainEventBus } from '../modules/realtime/domain-event-bus.service';
import { InProcessPubSubAdapter } from '../modules/realtime/realtime-pubsub.adapter';

describe('Phase 2B — ACID Reliability, Concurrent First-Message Idempotency (R-13), Isolated Rate Limits (R-15), Notifications & Account Matrix', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let channels: NotificationChannelService;
  let rateLimiter: RateLimitService;
  let notifications: NotificationsService;
  let eventBus: DomainEventBus;
  let pubsub: InProcessPubSubAdapter;
  let repo: MessagingRepository;
  let identity: IdentityService;

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      pgliteDataDir: 'memory://',
      exposeDevVerificationTokens: false,
    });
    app = created.app;
    db = app.get(DatabaseService);
    channels = app.get(NotificationChannelService);
    rateLimiter = app.get(RateLimitService);
    notifications = app.get(NotificationsService);
    eventBus = app.get(DomainEventBus);
    pubsub = app.get(InProcessPubSubAdapter);
    repo = app.get(MessagingRepository);
    identity = app.get(IdentityService);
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

  test('1. R-13 Concurrent duplicate first-message race (Promise.all before conversation exists) -> strictly 1 conversation, 1 message, 1 notification, 1 dm.created event, 1 quota increment', async () => {
    const sender = await createVerifiedUser('idem_s1', 'مرسل تزامن اول', 'idem_s1@yamna.ye');
    const receiver = await createVerifiedUser('idem_r1', 'مستلم تزامن اول', 'idem_r1@yamna.ye');

    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({ whoCanMessage: 'everyone' })
      .expect(200);

    const dmEvents: string[] = [];
    const origPublish = eventBus.publishAfterCommit.bind(eventBus);
    const spy = jest.spyOn(eventBus, 'publishAfterCommit').mockImplementation(async (tx, target, input) => {
      if (input.type === REALTIME_EVENT_TYPES.DM_CREATED) {
        dmEvents.push(input.entityId);
      }
      return origPublish(tx, target, input);
    });

    try {
      const idemKey = 'first-msg-race-uuid-0001';
      // Fire 5 simultaneous duplicate FIRST-MESSAGE requests for a brand-new pair!
      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          request(app.getHttpServer())
            .post(`/api/v1/messages/${receiver.id}`)
            .set('Authorization', `Bearer ${sender.token}`)
            .set('Idempotency-Key', idemKey)
            .send({ bodyText: 'Concurrent first hello', clientMessageId: idemKey }),
        ),
      );

      // Strictly 1x 201 Created + 4x 200 OK, ALL returning the exact same message.id
      const statuses = responses.map((r) => r.status).sort();
      expect(statuses).toEqual([200, 200, 200, 200, 201]);
      const uniqueMsgIds = new Set(responses.map((r) => r.body.data.id));
      expect(uniqueMsgIds.size).toBe(1);
      const winningMsgId = responses[0].body.data.id as string;
      const convId = responses[0].body.meta.conversationId as string;

      // DB verification: 1 conversation, 1 message, 1 notification, 1 dm.created event, 1 quota consumed!
      const convCnt = Number(
        (await db.query<{ cnt: string }>('SELECT COUNT(*) AS cnt FROM conversations WHERE id = $1', [convId])).rows[0].cnt,
      );
      const msgCnt = Number(
        (await db.query<{ cnt: string }>('SELECT COUNT(*) AS cnt FROM messages WHERE conversation_id = $1', [convId])).rows[0].cnt,
      );
      const notifCnt = Number(
        (
          await db.query<{ cnt: string }>(
            `SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = $1 AND actor_user_id = $2 AND notification_type = 'direct_message_received'`,
            [receiver.id, sender.id],
          )
        ).rows[0].cnt,
      );
      const burstRow = (
        await db.query<{ request_count: number }>(
          `SELECT request_count FROM messaging_rate_limits WHERE bucket_key = $1`,
          [`msg:burst:${sender.id}`],
        )
      ).rows[0];
      const hourlyRow = (
        await db.query<{ request_count: number }>(
          `SELECT request_count FROM messaging_rate_limits WHERE bucket_key = $1`,
          [`msg:hourly:${sender.id}`],
        )
      ).rows[0];

      expect(convCnt).toBe(1);
      expect(msgCnt).toBe(1);
      expect(notifCnt).toBe(1);
      expect(dmEvents).toEqual([winningMsgId]);
      expect(burstRow.request_count).toBe(1);
      expect(hourlyRow.request_count).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  test('2. ACID rollback leaves 0 messages, 0 notifications, 0 quota & 0 events; post-commit push failure never rolls back committed message', async () => {
    const sender = await createVerifiedUser('acid_s', 'مرسل معاملة', 'acid_s@yamna.ye');
    const receiver = await createVerifiedUser('acid_r', 'مستلم معاملة', 'acid_r@yamna.ye');

    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({ whoCanMessage: 'everyone' })
      .expect(200);

    // 2A. Inject failure AFTER insertMessage inside tx -> full ROLLBACK!
    const failSpy = jest
      .spyOn(repo, 'updateConversationAndParticipantsOnMessage')
      .mockRejectedValueOnce(new Error('INJECTED_TX_FAILURE'));
    const emitted: string[] = [];
    const origPubSubPublish = pubsub.publish.bind(pubsub);
    const evSpy = jest.spyOn(pubsub, 'publish').mockImplementation(async (message) => {
      emitted.push(message.envelope.type);
      return origPubSubPublish(message);
    });

    try {
      await request(app.getHttpServer())
        .post(`/api/v1/messages/${receiver.id}`)
        .set('Authorization', `Bearer ${sender.token}`)
        .send({ bodyText: 'Should roll back completely' })
        .expect(500);
    } finally {
      failSpy.mockRestore();
      evSpy.mockRestore();
    }

    const msgCnt = Number(
      (await db.query<{ cnt: string }>('SELECT COUNT(*) AS cnt FROM messages WHERE sender_user_id = $1', [sender.id])).rows[0].cnt,
    );
    const notifCnt = Number(
      (await db.query<{ cnt: string }>('SELECT COUNT(*) AS cnt FROM notifications WHERE actor_user_id = $1', [sender.id])).rows[0].cnt,
    );
    const quotaRows = await db.query(`SELECT * FROM messaging_rate_limits WHERE bucket_key = $1`, [`msg:burst:${sender.id}`]);
    expect(msgCnt).toBe(0);
    expect(notifCnt).toBe(0);
    expect(quotaRows.rows).toHaveLength(0);
    expect(emitted).toHaveLength(0);

    // 2B. Post-commit notification listener failure MUST NOT roll back committed message!
    const unsub = notifications.registerPostCommitListener(async () => {
      throw new Error('INJECTED_PUSH_LISTENER_FAILURE');
    });
    try {
      const okSend = await request(app.getHttpServer())
        .post(`/api/v1/messages/${receiver.id}`)
        .set('Authorization', `Bearer ${sender.token}`)
        .send({ bodyText: 'Committed despite push error' })
        .expect(201);
      const saved = await db.query('SELECT id FROM messages WHERE id = $1', [okSend.body.data.id]);
      expect(saved.rows).toHaveLength(1);
    } finally {
      unsub();
    }
  });

  test('3. Isolated messaging_rate_limits: concurrent 25->20 burst cap, idempotent retry at 20/20 cap, hourly & daily request caps, expiry reset, bounded cleanup, and ZERO auth_rate_limits interference', async () => {
    const spammer = await createVerifiedUser('rl_spammer', 'مرسل كثيف', 'rl_spammer@yamna.ye');
    const receiver = await createVerifiedUser('rl_target', 'مستلم كثيف', 'rl_target@yamna.ye');

    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({ whoCanMessage: 'everyone' })
      .expect(200);

    // Snapshot auth_rate_limits before messaging rate-limit stress
    await db.query(
      `INSERT INTO auth_rate_limits (bucket_key, failed_count, escalation_level, window_started_at, locked_until, updated_at)
       VALUES ('login:id:preserve_me@yamna.ye', 3, 1, NOW(), NOW() + INTERVAL '15 minutes', NOW())
       ON CONFLICT (bucket_key) DO NOTHING`,
    );
    const authBefore = (await db.query('SELECT * FROM auth_rate_limits ORDER BY bucket_key')).rows;

    // Fire 25 concurrent unique messages -> strictly 20 succeed (201) and 5 fail (429 MESSAGING_RATE_LIMITED + Retry-After)
    const burstResponses = await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        request(app.getHttpServer())
          .post(`/api/v1/messages/${receiver.id}`)
          .set('Authorization', `Bearer ${spammer.token}`)
          .send({ bodyText: `Burst message ${i + 1}`, clientMessageId: `burst-key-${String(i + 1).padStart(4, '0')}` }),
      ),
    );
    const succeeded = burstResponses.filter((r) => r.status === 201);
    const limited = burstResponses.filter((r) => r.status === 429);
    expect(succeeded).toHaveLength(20);
    expect(limited).toHaveLength(5);
    expect(limited.every((r) => r.body.error.code === 'MESSAGING_RATE_LIMITED')).toBe(true);
    expect(limited.every((r) => Number(r.headers['retry-after']) >= 1)).toBe(true);

    // Idempotent retry of a previously succeeded message AT the 20/20 ceiling MUST return 200 OK (0 quota consumed!)
    const winningKey = succeeded[0].body.data.clientMessageId as string;
    const replayAtCap = await request(app.getHttpServer())
      .post(`/api/v1/messages/${receiver.id}`)
      .set('Authorization', `Bearer ${spammer.token}`)
      .send({ bodyText: 'Retry at 20/20 cap', clientMessageId: winningKey })
      .expect(200);
    expect(replayAtCap.body.data.id).toBe(succeeded[0].body.data.id);

    // Window expiry reset: expire burst bucket -> next send succeeds with request_count = 1!
    await db.query(
      `UPDATE messaging_rate_limits SET window_expires_at = NOW() - INTERVAL '2 minutes' WHERE bucket_key = $1`,
      [`msg:burst:${spammer.id}`],
    );
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${receiver.id}`)
      .set('Authorization', `Bearer ${spammer.token}`)
      .send({ bodyText: 'After burst window reset' })
      .expect(201);
    const afterReset = (
      await db.query<{ request_count: number }>(`SELECT request_count FROM messaging_rate_limits WHERE bucket_key = $1`, [
        `msg:burst:${spammer.id}`,
      ])
    ).rows[0];
    expect(afterReset.request_count).toBe(1);

    // Hourly cap (300/3600s): set hourly bucket to 300 -> next send returns 429 MESSAGING_HOURLY_LIMIT_EXCEEDED
    await db.query(
      `UPDATE messaging_rate_limits SET request_count = 300, window_expires_at = NOW() + INTERVAL '30 minutes' WHERE bucket_key = $1`,
      [`msg:hourly:${spammer.id}`],
    );
    const hourlyLimited = await request(app.getHttpServer())
      .post(`/api/v1/messages/${receiver.id}`)
      .set('Authorization', `Bearer ${spammer.token}`)
      .send({ bodyText: 'Over hourly cap' })
      .expect(429);
    expect(hourlyLimited.body.error.code).toBe('MESSAGING_HOURLY_LIMIT_EXCEEDED');

    // Reset spammer's burst & hourly to test daily new message-request cap (10 / 86400s)
    await db.query(`DELETE FROM messaging_rate_limits WHERE bucket_key IN ($1, $2)`, [
      `msg:burst:${spammer.id}`,
      `msg:hourly:${spammer.id}`,
    ]);
    await db.query(
      `INSERT INTO messaging_rate_limits (bucket_key, request_count, window_started_at, window_expires_at)
       VALUES ($1, 10, NOW(), NOW() + INTERVAL '20 hours')`,
      [`msg:req_daily:${spammer.id}`],
    );
    const stranger11 = await createVerifiedUser('rl_stranger11', 'غريب 11', 'rl_stranger11@yamna.ye');
    const dailyLimited = await request(app.getHttpServer())
      .post(`/api/v1/messages/${stranger11.id}`)
      .set('Authorization', `Bearer ${spammer.token}`)
      .send({ bodyText: '11th new stranger request' })
      .expect(429);
    expect(dailyLimited.body.error.code).toBe('MESSAGE_REQUEST_DAILY_LIMIT');

    // Bounded cleanup: seed 5 expired buckets (> 1h grace) and 1 active bucket -> limit=3 deletes strictly 3!
    for (let i = 1; i <= 5; i += 1) {
      await db.query(
        `INSERT INTO messaging_rate_limits (bucket_key, request_count, window_started_at, window_expires_at)
         VALUES ($1, 1, NOW() - INTERVAL '3 hours', NOW() - INTERVAL '2 hours' - ($2 || ' minutes')::INTERVAL)`,
        [`msg:burst:expired_cleanup_${i}`, i],
      );
    }
    const deletedBatch1 = await rateLimiter.purgeExpiredMessagingBuckets(3, 60);
    expect(deletedBatch1).toBe(3);
    const deletedBatch2 = await rateLimiter.purgeExpiredMessagingBuckets(10, 60);
    expect(deletedBatch2).toBe(2);

    // auth_rate_limits MUST be 100% identical to snapshot before stress & cleanup!
    const authAfter = (await db.query('SELECT * FROM auth_rate_limits ORDER BY bucket_key')).rows;
    expect(authAfter).toEqual(authBefore);
  });

  test('4. Notifications integration: category=messages, zero bodyText/preview snippet leakage, single pending-request notification (#1 only, 0 for #2-#3), and independent messagesPush preference', async () => {
    const sender = await createVerifiedUser('ntf_s', 'مرسل اشعار', 'ntf_s@yamna.ye');
    const receiver = await createVerifiedUser('ntf_r', 'مستلم اشعار', 'ntf_r@yamna.ye');

    // Register receiver FCM device token to inspect push dispatches
    await request(app.getHttpServer())
      .post('/api/v1/devices')
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({ token: 'fcm_test_token_messaging_0001', platform: 'web' })
      .expect(201);

    // Disable friendRequestsPush ONLY — messagesPush remains TRUE (must NOT silence DM push!)
    const prefs1 = await request(app.getHttpServer())
      .patch('/api/v1/notifications/preferences')
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({ friendRequestsPush: false })
      .expect(200);
    expect(prefs1.body.data.friendRequestsPush).toBe(false);
    expect(prefs1.body.data.messagesPush).toBe(true);

    const pushLogStart = notifications.dispatchedPushLog.length;

    // Send 3 pending-request messages (#1 -> 1 notification + 1 push; #2 and #3 -> ZERO extra notifications!)
    const secretText = 'TOP_SECRET_PRIVATE_BODY_DO_NOT_LEAK_9988';
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${receiver.id}`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: secretText })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${receiver.id}`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: 'Follow-up pending #2' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${receiver.id}`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: 'Follow-up pending #3' })
      .expect(201);

    const dbNotifs = await db.query<{ payload_json: Record<string, unknown> }>(
      `SELECT payload_json FROM notifications WHERE user_id = $1 AND actor_user_id = $2 AND notification_type = 'direct_message_received'`,
      [receiver.id, sender.id],
    );
    expect(dbNotifs.rows).toHaveLength(1); // Strictly 1 notification for pending request #1!
    const payload = dbNotifs.rows[0].payload_json;
    expect(payload.isRequest).toBe(true);
    expect(payload.peerUserId).toBe(sender.id);
    expect(payload.preview).toBeUndefined();
    expect(JSON.stringify(payload)).not.toContain(secretText);

    const newPushes = notifications.dispatchedPushLog.slice(pushLogStart).filter((p) => p.userId === receiver.id);
    expect(newPushes).toHaveLength(1); // Push delivered despite friendRequestsPush=false!
    expect(JSON.stringify(newPushes[0].payload)).not.toContain(secretText);

    // Accept request, then disable messagesPush -> next accepted DM creates in-app notification (isRequest: false) but suppresses push!
    await request(app.getHttpServer())
      .post(`/api/v1/messages/requests/${sender.id}/accept`)
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({})
      .expect(200);

    const prefs2 = await request(app.getHttpServer())
      .patch('/api/v1/notifications/preferences')
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({ messagesPush: false })
      .expect(200);
    expect(prefs2.body.data.messagesPush).toBe(false);

    const pushBeforeSilenced = notifications.dispatchedPushLog.length;
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${receiver.id}`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: 'Accepted message with push silenced' })
      .expect(201);

    const dbNotifsAfter = await db.query<{ payload_json: Record<string, unknown> }>(
      `SELECT payload_json FROM notifications WHERE user_id = $1 AND actor_user_id = $2 AND notification_type = 'direct_message_received' ORDER BY id ASC`,
      [receiver.id, sender.id],
    );
    expect(dbNotifsAfter.rows).toHaveLength(2);
    expect(dbNotifsAfter.rows[1].payload_json.isRequest).toBe(false);
    expect(dbNotifsAfter.rows[1].payload_json.preview).toBeUndefined();

    const pushesAfterSilenced = notifications.dispatchedPushLog.slice(pushBeforeSilenced).filter((p) => p.userId === receiver.id);
    expect(pushesAfterSilenced).toHaveLength(0);
  });

  test('5. REV-02 + REV-03a: Full account lifecycle matrix (restricted read/markRead/reject vs send/accept; suspended/deactivated/pending_verification denied & hidden; PD-01 Option A deleted_anonymized read-only & scrubbed)', async () => {
    const activePeer = await createVerifiedUser('life_active', 'نشط', 'life_active@yamna.ye');
    const acceptedPeer = await createVerifiedUser('life_accpeer', 'صديق مقبول', 'life_accpeer@yamna.ye');
    const strangerPeer = await createVerifiedUser('life_stranger', 'غريب', 'life_stranger@yamna.ye');
    const restrictedUser = await createVerifiedUser('life_restr', 'مقيد', 'life_restr@yamna.ye');
    const suspendedUser = await createVerifiedUser('life_susp', 'موقوف', 'life_susp@yamna.ye');
    const deactivatedUser = await createVerifiedUser('life_deact', 'معطل', 'life_deact@yamna.ye');
    const anonUser = await createVerifiedUser('life_anon', 'حساب سيُحذف', 'life_anon@yamna.ye');

    // Register an unverified (pending_verification) user directly
    const pendReg = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'غير موثق',
        username: 'life_pendver',
        email: 'life_pendver@yamna.ye',
        password: 'StrongPassword#2026!',
        birthDate: '1994-05-10',
        preferredLanguage: 'ar',
        acceptRules: true,
      })
      .expect(201);
    const pendingVerUserId = String(pendReg.body.data.user.id);

    // 1. Seed both a pending request AND an accepted unread conversation for restrictedUser before restriction
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${restrictedUser.id}`)
      .set('Authorization', `Bearer ${activePeer.token}`)
      .send({ bodyText: 'Pending request before restriction' })
      .expect(201);

    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${restrictedUser.token}`)
      .send({ whoCanMessage: 'everyone' })
      .expect(200);
    const acceptedMsgToRestr = await request(app.getHttpServer())
      .post(`/api/v1/messages/${restrictedUser.id}`)
      .set('Authorization', `Bearer ${acceptedPeer.token}`)
      .send({ bodyText: 'Accepted msg for restricted markRead test' })
      .expect(201);
    const acceptedConvWithRestr = acceptedMsgToRestr.body.meta.conversationId as string;

    // 2. Seed an accepted historical conversation + unread incoming message from anonUser -> activePeer,
    //    AND an unaccepted pending request from anonUser -> acceptedPeer (must stay hidden after anonymization!)
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${activePeer.token}`)
      .send({ whoCanMessage: 'everyone' })
      .expect(200);
    const anonHistMsg = await request(app.getHttpServer())
      .post(`/api/v1/messages/${activePeer.id}`)
      .set('Authorization', `Bearer ${anonUser.token}`)
      .send({ bodyText: 'Historical message before account deletion' })
      .expect(201);
    const anonHistConvId = anonHistMsg.body.meta.conversationId as string;

    await request(app.getHttpServer())
      .post(`/api/v1/messages/${acceptedPeer.id}`)
      .set('Authorization', `Bearer ${anonUser.token}`)
      .send({ bodyText: 'Unaccepted request from soon-to-be-deleted user' })
      .expect(201);

    // Populate residual profile & media PII columns on anonUser prior to anonymization (REV-02)
    const dummyMedia = await db.query<{ id: string }>(
      `INSERT INTO media_assets (owner_user_id, storage_key, media_type, mime_type, file_size_bytes, processing_status)
       VALUES ($1, 'anon_avatar_test.jpg', 'image', 'image/jpeg', 1024, 'ready') RETURNING id`,
      [anonUser.id],
    );
    await db.query(
      `UPDATE users
       SET avatar_media_id = $2, cover_media_id = $2, city = 'صنعاء', work_title = 'مهندس',
           website_url = 'https://yamna.example', full_name_normalized_ar = 'حساب سيحذف',
           account_status = 'deletion_scheduled'
       WHERE id = $1`,
      [anonUser.id, dummyMedia.rows[0].id],
    );

    // Execute real IdentityService.executeAccountAnonymization (PD-01 Option A)
    await identity.executeAccountAnonymization(
      {
        userId: activePeer.id,
        sessionId: '1',
        accountStatus: 'active',
        roles: ['super_admin'],
        permissions: ['*'],
        securityVersion: 1,
      },
      anonUser.id,
      { ipAddress: '127.0.0.1', userAgent: 'jest', requestId: 'req_anon_test', lang: 'ar' },
    );

    // Verify ALL residual PII / media columns on users are scrubbed to NULL (REV-02)
    const scrubbedRow = (
      await db.query<{
        full_name: string;
        full_name_normalized_ar: string | null;
        avatar_media_id: string | null;
        cover_media_id: string | null;
        city: string | null;
        work_title: string | null;
        website_url: string | null;
        account_status: string;
      }>(
        `SELECT full_name, full_name_normalized_ar, avatar_media_id, cover_media_id, city, work_title, website_url, account_status
         FROM users WHERE id = $1`,
        [anonUser.id],
      )
    ).rows[0];
    expect(scrubbedRow).toEqual({
      full_name: 'مستخدم محذوف',
      full_name_normalized_ar: null,
      avatar_media_id: null,
      cover_media_id: null,
      city: null,
      work_title: null,
      website_url: null,
      account_status: 'deleted_anonymized',
    });

    // Apply restricted / suspended / deactivated states
    await db.query(`UPDATE users SET account_status = 'restricted' WHERE id = $1`, [restrictedUser.id]);
    await db.query(`UPDATE users SET account_status = 'suspended' WHERE id = $1`, [suspendedUser.id]);
    await db.query(`UPDATE users SET account_status = 'deactivated' WHERE id = $1`, [deactivatedUser.id]);

    // --- A. Restricted user matrix ---
    await request(app.getHttpServer())
      .get('/api/v1/messages/requests')
      .set('Authorization', `Bearer ${restrictedUser.token}`)
      .expect(200);

    // REV-03a: Restricted user CAN markRead on an accepted conversation (read-level authz -> 200)
    const restrRead = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${acceptedConvWithRestr}/read`)
      .set('Authorization', `Bearer ${restrictedUser.token}`)
      .send({ lastReadMessageId: acceptedMsgToRestr.body.data.id })
      .expect(200);
    expect(restrRead.body.data.markedCount).toBe(1);
    expect(restrRead.body.data.unreadCount).toBe(0);

    // Restricted user CANNOT send messages or accept requests (403 ACCOUNT_RESTRICTED)
    const sendErr = await request(app.getHttpServer())
      .post(`/api/v1/messages/${activePeer.id}`)
      .set('Authorization', `Bearer ${restrictedUser.token}`)
      .send({ bodyText: 'Blocked while restricted' })
      .expect(403);
    expect(sendErr.body.error.code).toBe('ACCOUNT_RESTRICTED');

    const accErr = await request(app.getHttpServer())
      .post(`/api/v1/messages/requests/${activePeer.id}/accept`)
      .set('Authorization', `Bearer ${restrictedUser.token}`)
      .send({})
      .expect(403);
    expect(accErr.body.error.code).toBe('ACCOUNT_RESTRICTED');

    // Restricted user CAN reject pending request (protective safety action -> 200)
    await request(app.getHttpServer())
      .post(`/api/v1/messages/requests/${activePeer.id}/reject`)
      .set('Authorization', `Bearer ${restrictedUser.token}`)
      .expect(200);

    // --- B. Suspended, Deactivated & Pending-Verification accounts hidden (404) and blocked as callers ---
    for (const hiddenTargetId of [suspendedUser.id, deactivatedUser.id, pendingVerUserId]) {
      const targetErr = await request(app.getHttpServer())
        .post(`/api/v1/messages/${hiddenTargetId}`)
        .set('Authorization', `Bearer ${activePeer.token}`)
        .send({ bodyText: 'Should be hidden 404' })
        .expect(404);
      expect(targetErr.body.error.code).toBe('USER_NOT_FOUND');
    }

    for (const blockedToken of [suspendedUser.token, deactivatedUser.token, anonUser.token]) {
      const callerRes = await request(app.getHttpServer())
        .get('/api/v1/conversations')
        .set('Authorization', `Bearer ${blockedToken}`);
      expect([401, 403]).toContain(callerRes.status);
    }

    // --- C. PD-01 Option A (REV-02): Surviving peer reads historical accepted thread with deleted_anonymized ---
    const activeInbox = await request(app.getHttpServer())
      .get('/api/v1/conversations')
      .set('Authorization', `Bearer ${activePeer.token}`)
      .expect(200);
    const anonSummary = activeInbox.body.data.find(
      (c: { conversationId: string }) => c.conversationId === anonHistConvId,
    );
    expect(anonSummary).toBeDefined();
    expect(anonSummary.peer.fullName).toBe('مستخدم محذوف');
    expect(anonSummary.peer.avatarMediaId).toBeNull();
    expect(anonSummary.canSend).toBe(false);
    expect(anonSummary.sendBlockedReason).toBe('CONVERSATION_READ_ONLY');
    expect(anonSummary.unreadCount).toBe(1);
    expect(activeInbox.body.meta.unreadCount).toBeGreaterThanOrEqual(1);

    // PD-01 search exclusion: deleted_anonymized conversations MUST NEVER appear in ?q= search
    const searchAr = await request(app.getHttpServer())
      .get(`/api/v1/conversations?q=${encodeURIComponent('محذوف')}`)
      .set('Authorization', `Bearer ${activePeer.token}`)
      .expect(200);
    expect(searchAr.body.data).toHaveLength(0);

    const searchUser = await request(app.getHttpServer())
      .get(`/api/v1/conversations?q=${encodeURIComponent('deleted_user')}`)
      .set('Authorization', `Bearer ${activePeer.token}`)
      .expect(200);
    expect(searchUser.body.data).toHaveLength(0);

    // Both GET /conversations/:id/messages and GET /messages/:peerId return read-only historical thread
    const histByConv = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${anonHistConvId}/messages`)
      .set('Authorization', `Bearer ${activePeer.token}`)
      .expect(200);
    expect(histByConv.body.data).toHaveLength(1);
    expect(histByConv.body.data[0].bodyText).toBe('Historical message before account deletion');
    expect(histByConv.body.meta.canSend).toBe(false);
    expect(histByConv.body.meta.sendBlockedReason).toBe('CONVERSATION_READ_ONLY');
    expect(histByConv.body.meta.peerCanReceiveTyping).toBe(false);

    const histByPeer = await request(app.getHttpServer())
      .get(`/api/v1/messages/${anonUser.id}`)
      .set('Authorization', `Bearer ${activePeer.token}`)
      .expect(200);
    expect(histByPeer.body.data).toHaveLength(1);
    expect(histByPeer.body.meta.sendBlockedReason).toBe('CONVERSATION_READ_ONLY');

    // Surviving peer CAN clear unread via POST /read on historical anonymized thread
    const anonRead = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${anonHistConvId}/read`)
      .set('Authorization', `Bearer ${activePeer.token}`)
      .send({ lastReadMessageId: anonHistMsg.body.data.id })
      .expect(200);
    expect(anonRead.body.data.markedCount).toBe(1);
    expect(anonRead.body.data.unreadCount).toBe(0);

    // Sending to historical anonymized thread MUST fail with 403 CONVERSATION_READ_ONLY (both routes!)
    const sendConvErr = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${anonHistConvId}/messages`)
      .set('Authorization', `Bearer ${activePeer.token}`)
      .send({ bodyText: 'Cannot send to deleted peer' })
      .expect(403);
    expect(sendConvErr.body.error.code).toBe('CONVERSATION_READ_ONLY');

    const sendPeerErr = await request(app.getHttpServer())
      .post(`/api/v1/messages/${anonUser.id}`)
      .set('Authorization', `Bearer ${activePeer.token}`)
      .send({ bodyText: 'Cannot send to deleted peer via peer route' })
      .expect(403);
    expect(sendPeerErr.body.error.code).toBe('CONVERSATION_READ_ONLY');

    // Stranger (no historical accepted conversation) probing deleted user still gets 404 USER_NOT_FOUND
    const strangerGet = await request(app.getHttpServer())
      .get(`/api/v1/messages/${anonUser.id}`)
      .set('Authorization', `Bearer ${strangerPeer.token}`)
      .expect(404);
    expect(strangerGet.body.error.code).toBe('USER_NOT_FOUND');

    const strangerPost = await request(app.getHttpServer())
      .post(`/api/v1/messages/${anonUser.id}`)
      .set('Authorization', `Bearer ${strangerPeer.token}`)
      .send({ bodyText: 'Stranger probe' })
      .expect(404);
    expect(strangerPost.body.error.code).toBe('USER_NOT_FOUND');

    // Unaccepted pending request from deleted user stays hidden from requests folder & peer GET (404)
    const accPeerReqs = await request(app.getHttpServer())
      .get('/api/v1/messages/requests')
      .set('Authorization', `Bearer ${acceptedPeer.token}`)
      .expect(200);
    expect(
      accPeerReqs.body.data.some((c: { peer: { id: string } }) => c.peer.id === anonUser.id),
    ).toBe(false);
    await request(app.getHttpServer())
      .get(`/api/v1/messages/${anonUser.id}`)
      .set('Authorization', `Bearer ${acceptedPeer.token}`)
      .expect(404);
  });

  test('6. REV-03b + REV-08: MessagesService Step 6 real SQLSTATE 23505 rolls back SAVEPOINT sp_msg_quota_insert (0 quota consumed) and never swallows unrelated 23505 constraints', async () => {
    const sender = await createVerifiedUser('sp6_sender', 'مرسل سباق', 'sp6_sender@yamna.ye');
    const receiver = await createVerifiedUser('sp6_recv', 'مستلم سباق', 'sp6_recv@yamna.ye');
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({ whoCanMessage: 'everyone' })
      .expect(200);

    const raceKey = 'step6_savepoint_race_001';
    const first = await request(app.getHttpServer())
      .post(`/api/v1/messages/${receiver.id}`)
      .set('Authorization', `Bearer ${sender.token}`)
      .set('Idempotency-Key', raceKey)
      .send({ bodyText: 'Initial winning row' })
      .expect(201);
    const winningMsgId = first.body.data.id as string;

    const getQuotaCounts = async () => {
      const res = await db.query<{ bucket_key: string; request_count: number }>(
        `SELECT bucket_key, request_count FROM messaging_rate_limits
         WHERE bucket_key IN ($1, $2) ORDER BY bucket_key ASC`,
        [`msg:burst:${sender.id}`, `msg:hourly:${sender.id}`],
      );
      return new Map(res.rows.map((r) => [r.bucket_key, Number(r.request_count)]));
    };

    const beforeQuotas = await getQuotaCounts();
    expect(beforeQuotas.get(`msg:burst:${sender.id}`)).toBe(1);
    expect(beforeQuotas.get(`msg:hourly:${sender.id}`)).toBe(1);

    // Simulate concurrent winner arriving strictly between Step 3 and Step 5:
    // Force Step 1 (pre-lock) & Step 3 (under-lock) idempotency lookups to miss once,
    // so Step 5 genuinely increments quotas inside SAVEPOINT sp_msg_quota_insert and then
    // real PostgreSQL INSERT throws SQLSTATE 23505 on uq_messages_idempotency -> Step 6 recovers!
    const origFindIdem = repo.findMessageByIdempotencyKey.bind(repo);
    let lookupCalls = 0;
    const findSpy = jest
      .spyOn(repo, 'findMessageByIdempotencyKey')
      .mockImplementation(async (convId, senderId, key, exec) => {
        lookupCalls += 1;
        if (lookupCalls <= 2) {
          return null;
        }
        return origFindIdem(convId, senderId, key, exec);
      });

    try {
      const replay = await request(app.getHttpServer())
        .post(`/api/v1/messages/${receiver.id}`)
        .set('Authorization', `Bearer ${sender.token}`)
        .set('Idempotency-Key', raceKey)
        .send({ bodyText: 'Concurrent loser hitting Step 6 23505' })
        .expect(200);
      expect(replay.body.data.id).toBe(winningMsgId);
      expect(replay.body.data.bodyText).toBe('Initial winning row');
      expect(lookupCalls).toBe(3); // Step 1 miss -> Step 3 miss -> Step 6 recovery hit!
    } finally {
      findSpy.mockRestore();
    }

    // Verify ROLLBACK TO SAVEPOINT sp_msg_quota_insert actually reversed both burst & hourly increments!
    const afterStep6Quotas = await getQuotaCounts();
    expect(afterStep6Quotas.get(`msg:burst:${sender.id}`)).toBe(1);
    expect(afterStep6Quotas.get(`msg:hourly:${sender.id}`)).toBe(1);

    // REV-08 Negative Proof: an unrelated 23505 constraint (e.g. messages_pkey) MUST NOT be swallowed!
    const insertSpy = jest.spyOn(repo, 'insertMessage').mockImplementationOnce(async () => {
      const err = new Error('duplicate key value violates unique constraint "messages_pkey"') as Error & {
        code?: string;
        constraint?: string;
      };
      err.code = '23505';
      err.constraint = 'messages_pkey';
      throw err;
    });

    try {
      const unrelatedErr = await request(app.getHttpServer())
        .post(`/api/v1/messages/${receiver.id}`)
        .set('Authorization', `Bearer ${sender.token}`)
        .set('Idempotency-Key', 'step6_unrelated_23505_key')
        .send({ bodyText: 'Should not swallow unrelated 23505' })
        .expect(409);
      expect(unrelatedErr.body.error.code).toBe('CONFLICT_DUPLICATE');
    } finally {
      insertSpy.mockRestore();
    }
  });
});
