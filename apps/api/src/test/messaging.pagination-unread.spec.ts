import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';
import { buildDirectPairKey } from '../modules/messaging/messaging.types';

describe('Phase 2B — Messaging Pagination (>100 Messages, >30 Conversations), Accurate Unread Totals, Search & legacy_read_at', () => {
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

  test('1. >100 messages: initial GET returns latest 40 ascending, beforeId walks cleanly to #1, sinceId catches up forward, and beforeId+sinceId is rejected', async () => {
    const alice = await createVerifiedUser('pg_alice', 'أليس ترقيم', 'pg_alice@yamna.ye');
    const bob = await createVerifiedUser('pg_bob', 'بوب ترقيم', 'pg_bob@yamna.ye');

    // Seed accepted direct conversation with 150 messages directly in DB (avoiding 150 HTTP calls)
    const pairKey = buildDirectPairKey(alice.id, bob.id);
    const convId = (
      await db.query<{ id: string }>(
        `INSERT INTO conversations (conversation_type, direct_pair_key, created_by)
         VALUES ('direct', $1, $2) RETURNING id`,
        [pairKey, alice.id],
      )
    ).rows[0].id;
    await db.query(
      `INSERT INTO conversation_participants (conversation_id, user_id, peer_user_id, request_status)
       VALUES ($1, $2, $3, 'accepted'), ($1, $3, $2, 'accepted')`,
      [convId, alice.id, bob.id],
    );

    const insMsgs = await db.query<{ id: string }>(
      `INSERT INTO messages (conversation_id, sender_user_id, body_text, created_at)
       SELECT $1,
              CASE WHEN (g % 2) = 1 THEN $2::bigint ELSE $3::bigint END,
              'Msg #' || g,
              NOW() - ((151 - g) || ' seconds')::INTERVAL
       FROM generate_series(1, 150) AS g
       RETURNING id`,
      [convId, alice.id, bob.id],
    );
    const allIds = insMsgs.rows.map((r) => String(r.id));
    expect(allIds).toHaveLength(150);

    await db.query(
      `UPDATE conversations SET last_message_id = $2, last_message_at = NOW() WHERE id = $1`,
      [convId, allIds[149]],
    );
    await db.query(
      `UPDATE conversation_participants SET last_activity_msg_id = $2, last_activity_at = NOW() WHERE conversation_id = $1`,
      [convId, allIds[149]],
    );

    // 1A. Initial GET (no beforeId/sinceId) -> returns newest 40 (#111..#150) in ascending order!
    const page1 = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(page1.body.data).toHaveLength(40);
    expect(page1.body.data[0].bodyText).toBe('Msg #111');
    expect(page1.body.data[39].bodyText).toBe('Msg #150');
    expect(page1.body.meta.hasMoreOlder).toBe(true);
    expect(page1.body.meta.beforeCursor).toBe(allIds[110]);
    expect(page1.body.meta.hasMoreNewer).toBe(false);

    // 1B. Walk backward with beforeId -> #71..#110, then #31..#70, then #1..#30 (hasMoreOlder: false)
    const page2 = await request(app.getHttpServer())
      .get(`/api/v1/messages/${alice.id}?beforeId=${page1.body.meta.beforeCursor}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(page2.body.data).toHaveLength(40);
    expect(page2.body.data[0].bodyText).toBe('Msg #71');
    expect(page2.body.data[39].bodyText).toBe('Msg #110');
    expect(page2.body.meta.hasMoreOlder).toBe(true);

    const page3 = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${convId}/messages?beforeId=${page2.body.meta.beforeCursor}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(page3.body.data).toHaveLength(40);
    expect(page3.body.data[0].bodyText).toBe('Msg #31');
    expect(page3.body.data[39].bodyText).toBe('Msg #70');
    expect(page3.body.meta.hasMoreOlder).toBe(true);

    const page4 = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${convId}/messages?beforeId=${page3.body.meta.beforeCursor}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(page4.body.data).toHaveLength(30);
    expect(page4.body.data[0].bodyText).toBe('Msg #1');
    expect(page4.body.data[29].bodyText).toBe('Msg #30');
    expect(page4.body.meta.hasMoreOlder).toBe(false);

    // 1C. Send 2 new messages via REST and recover forward with sinceId = #150
    const m151 = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'Msg #151 live' })
      .expect(201);
    const m152 = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'Msg #152 live' })
      .expect(201);

    const forward = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${convId}/messages?sinceId=${allIds[149]}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(forward.body.data.map((m: { id: string }) => m.id)).toEqual([m151.body.data.id, m152.body.data.id]);
    expect(forward.body.meta.hasMoreNewer).toBe(false);

    // 1D. Mutual exclusion: combining beforeId and sinceId rejected with 400 VALIDATION_ERROR
    const badCombo = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${convId}/messages?beforeId=${allIds[140]}&sinceId=${allIds[100]}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(400);
    expect(badCombo.body.error.code).toBe('VALIDATION_ERROR');
  });

  test('2. >30 conversations (38 total): cursor pagination without overlap, global totalUnread accuracy past legacy 30 cap, unreadOnly filter, Arabic search & SQLi safety', async () => {
    const owner = await createVerifiedUser('inbox_owner', 'سالم المالك', 'inbox_owner@yamna.ye');

    // Seed 38 peer users + 38 accepted conversations; place unread counts in conv #1 (2 unread) and conv #35 (5 unread -> beyond page 1 & legacy 30 cap!)
    const peerIds: string[] = [];
    for (let i = 1; i <= 38; i += 1) {
      const fullName = i === 12 ? 'أحمد الإبراهيمي' : `عضو محادثة ${i}`;
      const u = await db.query<{ id: string }>(
        `INSERT INTO users (full_name, username, email, password_hash, account_status)
         VALUES ($1, $2, $3, 'hash_placeholder', 'active') RETURNING id`,
        [fullName, `conv_peer_${i}`, `conv_peer_${i}@yamna.ye`],
      );
      peerIds.push(String(u.rows[0].id));
    }

    for (let i = 0; i < 38; i += 1) {
      const peerId = peerIds[i];
      const pairKey = buildDirectPairKey(owner.id, peerId);
      // Higher i -> older timestamp so index 0 is newest (#1) and index 34 is #35 (oldest region)
      const activityIso = new Date(Date.now() - (i + 1) * 60_000).toISOString();
      const cId = (
        await db.query<{ id: string }>(
          `INSERT INTO conversations (conversation_type, direct_pair_key, created_by, last_message_at, created_at, updated_at)
           VALUES ('direct', $1, $2, $3, $3, $3) RETURNING id`,
          [pairKey, peerId, activityIso],
        )
      ).rows[0].id;
      const mId = (
        await db.query<{ id: string }>(
          `INSERT INTO messages (conversation_id, sender_user_id, body_text, created_at)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [cId, peerId, `Last message from peer ${i + 1}`, activityIso],
        )
      ).rows[0].id;
      await db.query(`UPDATE conversations SET last_message_id = $2 WHERE id = $1`, [cId, mId]);
      const unread = i === 0 ? 2 : i === 34 ? 5 : 0;
      await db.query(
        `INSERT INTO conversation_participants (conversation_id, user_id, peer_user_id, request_status, unread_count, last_activity_msg_id, last_activity_at)
         VALUES ($1, $2, $3, 'accepted', $4, $5, $6), ($1, $3, $2, 'accepted', 0, $5, $6)`,
        [cId, owner.id, peerId, unread, mId, activityIso],
      );
    }

    // Page 1 (limit=20) -> 20 items, hasMore=true, global meta.unreadCount === 7 (2 from #1 + 5 from #35!)
    const p1 = await request(app.getHttpServer())
      .get('/api/v1/conversations?limit=20')
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(p1.body.data).toHaveLength(20);
    expect(p1.body.meta.hasMore).toBe(true);
    expect(p1.body.meta.cursor).toBeTruthy();
    expect(p1.body.meta.unreadCount).toBe(7);
    expect(p1.body.meta.pendingRequestsCount).toBe(0);

    // Page 2 using cursor -> remaining 18 items, hasMore=false, ZERO overlap
    const p2 = await request(app.getHttpServer())
      .get(`/api/v1/conversations?limit=20&cursor=${encodeURIComponent(p1.body.meta.cursor)}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(p2.body.data).toHaveLength(18);
    expect(p2.body.meta.hasMore).toBe(false);
    expect(p2.body.meta.unreadCount).toBe(7);

    const seenIds = new Set([
      ...p1.body.data.map((c: { conversationId: string }) => c.conversationId),
      ...p2.body.data.map((c: { conversationId: string }) => c.conversationId),
    ]);
    expect(seenIds.size).toBe(38);

    // unreadOnly=true -> returns strictly the 2 conversations with unread_count > 0
    const unreadRes = await request(app.getHttpServer())
      .get('/api/v1/conversations?unreadOnly=true')
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(unreadRes.body.data).toHaveLength(2);
    expect(unreadRes.body.meta.unreadCount).toBe(7);

    // Arabic-normalized search (`احمد الابراهيمي` without hamzas matches `أحمد الإبراهيمي`)
    const arSearch = await request(app.getHttpServer())
      .get(`/api/v1/conversations?q=${encodeURIComponent('احمد الابراهيمي')}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(arSearch.body.data).toHaveLength(1);
    expect(arSearch.body.data[0].peer.username).toBe('conv_peer_12');

    // SQL injection attempt in `q` safely parameterized -> 0 rows, 200 OK
    const sqli = await request(app.getHttpServer())
      .get(`/api/v1/conversations?q=${encodeURIComponent("' OR '1'='1'; DROP TABLE messages;--")}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(sqli.body.data).toHaveLength(0);
  });

  test('3. Historical legacy_read_at preservation via live GET API (distinct per-message historical timestamps never overwritten by watermark)', async () => {
    const sender = await createVerifiedUser('leg_sender', 'مرسل قديم', 'leg_sender@yamna.ye');
    const receiver = await createVerifiedUser('leg_recv', 'مستلم قديم', 'leg_recv@yamna.ye');

    const pairKey = buildDirectPairKey(sender.id, receiver.id);
    const convId = String(
      (
        await db.query<{ id: string }>(
          `INSERT INTO conversations (conversation_type, direct_pair_key, created_by)
           VALUES ('direct', $1, $2) RETURNING id`,
          [pairKey, sender.id],
        )
      ).rows[0].id,
    );

    const t1 = '2026-01-10T08:00:00.000Z';
    const t2 = '2026-01-11T15:30:00.000Z';
    const m1 = String(
      (
        await db.query<{ id: string }>(
          `INSERT INTO messages (conversation_id, sender_user_id, body_text, legacy_read_at, created_at)
           VALUES ($1, $2, 'Legacy msg 1', $3, '2026-01-10T07:55:00.000Z') RETURNING id`,
          [convId, sender.id, t1],
        )
      ).rows[0].id,
    );
    const m2 = String(
      (
        await db.query<{ id: string }>(
          `INSERT INTO messages (conversation_id, sender_user_id, body_text, legacy_read_at, created_at)
           VALUES ($1, $2, 'Legacy msg 2', $3, '2026-01-11T15:25:00.000Z') RETURNING id`,
          [convId, sender.id, t2],
        )
      ).rows[0].id,
    );
    const m3 = String(
      (
        await db.query<{ id: string }>(
          `INSERT INTO messages (conversation_id, sender_user_id, body_text, legacy_read_at, created_at)
           VALUES ($1, $2, 'New post-008 msg 3', NULL, '2026-01-12T10:00:00.000Z') RETURNING id`,
          [convId, sender.id],
        )
      ).rows[0].id,
    );

    await db.query(`UPDATE conversations SET last_message_id = $2, last_message_at = NOW() WHERE id = $1`, [convId, m3]);
    await db.query(
      `INSERT INTO conversation_participants (conversation_id, user_id, peer_user_id, request_status, last_read_message_id, last_read_at, unread_count, last_activity_msg_id)
       VALUES
         ($1, $2, $3, 'accepted', 0, NULL, 0, $4),
         ($1, $3, $2, 'accepted', $5, $6, 1, $4)`,
      [convId, sender.id, receiver.id, m3, m2, t2],
    );

    // Receiver marks m3 read -> watermark advances to m3 with a NEW timestamp > t2
    const readRes = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/read`)
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({ lastReadMessageId: m3 })
      .expect(200);
    const newReadAt = readRes.body.data.readAt as string;

    // Sender fetches thread -> m1 STILL has exact T1, m2 STILL has exact T2, m3 has newReadAt!
    const thread = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${sender.token}`)
      .expect(200);
    expect(thread.body.data).toHaveLength(3);
    expect(thread.body.data[0].id).toBe(m1);
    expect(thread.body.data[0].readAt).toBe(t1);
    expect(thread.body.data[0].deliveryStatus).toBe('read');
    expect(thread.body.data[1].id).toBe(m2);
    expect(thread.body.data[1].readAt).toBe(t2);
    expect(thread.body.data[2].id).toBe(m3);
    expect(thread.body.data[2].readAt).toBe(newReadAt);
  });
});
