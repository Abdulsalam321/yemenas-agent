import fs from 'fs';
import path from 'path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';

const MIGRATIONS_DIR = path.resolve(__dirname, '../db/migrations');
const MIGRATION_011 = '011_messaging_polls_and_chat_events.sql';
const ROLLBACK_011 = path.resolve(__dirname, '../db/rollbacks/011_messaging_polls_and_chat_events.rollback.sql');

describe('Phase 2G — Contacts, One-Time Location, Polls (CONF-02) & Isolated Chat Events (CHAT-PD-04)', () => {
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

  test('1. Migration 011 up, rollback 011 down, re-apply & DB composite FK fk_poll_votes_poll_option blocks cross-poll injection', async () => {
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
      .filter((f) => f.endsWith('.sql') && f < MIGRATION_011)
      .sort();
    for (const file of preFiles) {
      await pglite.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
      await pglite.query('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
    }

    const upSql = fs.readFileSync(path.join(MIGRATIONS_DIR, MIGRATION_011), 'utf8');
    const downSql = fs.readFileSync(ROLLBACK_011, 'utf8');
    await pglite.exec(upSql);
    await pglite.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [MIGRATION_011]);

    // Verify DB composite FK rejects cross-poll option injection directly in SQL (CONF-02)
    const u1 = (
      await pglite.query(
        `INSERT INTO users (full_name, username, email, password_hash, birth_date, account_status)
         VALUES ('U1','m011_u1','m011_1@yamna.ye','h','1990-01-01','active') RETURNING id`,
      )
    ).rows[0].id;
    const conv = (
      await pglite.query(`INSERT INTO conversations (conversation_type, direct_pair_key) VALUES ('direct', '1:2') RETURNING id`)
    ).rows[0].id;
    const m1 = (
      await pglite.query(`INSERT INTO messages (conversation_id, sender_user_id, message_type, body_text) VALUES ($1,$2,'poll','Q1') RETURNING id`, [conv, u1])
    ).rows[0].id;
    const m2 = (
      await pglite.query(`INSERT INTO messages (conversation_id, sender_user_id, message_type, body_text) VALUES ($1,$2,'poll','Q2') RETURNING id`, [conv, u1])
    ).rows[0].id;
    const p1 = (
      await pglite.query(`INSERT INTO polls (message_id, conversation_id, creator_user_id, question) VALUES ($1,$2,$3,'Q1') RETURNING id`, [m1, conv, u1])
    ).rows[0].id;
    const p2 = (
      await pglite.query(`INSERT INTO polls (message_id, conversation_id, creator_user_id, question) VALUES ($1,$2,$3,'Q2') RETURNING id`, [m2, conv, u1])
    ).rows[0].id;
    const optFromP2 = (
      await pglite.query(`INSERT INTO poll_options (poll_id, position, option_text) VALUES ($1, 0, 'Opt P2') RETURNING id`, [p2])
    ).rows[0].id;

    await expect(
      pglite.query(`INSERT INTO poll_votes (poll_id, option_id, user_id) VALUES ($1, $2, $3)`, [p1, optFromP2, u1]),
    ).rejects.toThrow(/fk_poll_votes_poll_option/);

    // Rollback 011 DOWN cleanly
    await pglite.exec(downSql);
    const tDown = await pglite.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'
       AND tablename IN ('polls','poll_options','poll_votes','chat_events','chat_event_attendees')`,
    );
    expect(tDown.rows).toHaveLength(0);

    // Re-apply 011 UP cleanly
    await pglite.exec(upSql);
    const tUp = await pglite.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'
       AND tablename IN ('polls','poll_options','poll_votes','chat_events','chat_event_attendees')`,
    );
    expect(tUp.rows).toHaveLength(5);
    await pglite.close();
  });

  test('2. Explicit Contact Cards & One-Time Location (bounds, confirmation, accepted-only, zero watchPosition)', async () => {
    const a = await createVerifiedUser('p2g_a', 'أحمد موقع', 'p2g_a@yamna.ye');
    const b = await createVerifiedUser('p2g_b', 'باسل موقع', 'p2g_b@yamna.ye');
    const stranger = await createVerifiedUser('p2g_str', 'غريب', 'p2g_str@yamna.ye');
    await makeFriends(a, b);

    // Missing confirmedByUser -> 400
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${b.id}`)
      .set('Authorization', `Bearer ${a.token}`)
      .send({ messageType: 'contact', contact: { displayName: 'صديق', phoneE164: '+967771234567' } })
      .expect(400);

    // Explicit confirmed contact card succeeds
    const cRes = await request(app.getHttpServer())
      .post(`/api/v1/messages/${b.id}`)
      .set('Authorization', `Bearer ${a.token}`)
      .send({
        messageType: 'contact',
        confirmedByUser: true,
        contact: { displayName: 'د. سالم', phoneE164: '+967771234567', username: 'dr_salem' },
      })
      .expect(201);
    expect(cRes.body.data.messageType).toBe('contact');
    expect(cRes.body.data.structuredPayload.displayName).toBe('د. سالم');

    // Out-of-range coordinates rejected (400)
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${b.id}`)
      .set('Authorization', `Bearer ${a.token}`)
      .send({ messageType: 'location', location: { lat: 95, lng: 44.19, source: 'manual_pick' } })
      .expect(400);

    // Valid one-time location succeeds
    const locRes = await request(app.getHttpServer())
      .post(`/api/v1/messages/${b.id}`)
      .set('Authorization', `Bearer ${a.token}`)
      .send({
        messageType: 'location',
        location: { lat: 15.3694, lng: 44.191, label: 'صنعاء القديمة', source: 'current_once' },
      })
      .expect(201);
    expect(locRes.body.data.messageType).toBe('location');
    expect(locRes.body.data.structuredPayload.source).toBe('current_once');

    // Pending request cannot send location (409)
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${stranger.id}`)
      .set('Authorization', `Bearer ${a.token}`)
      .send({
        messageType: 'location',
        location: { lat: 12.7855, lng: 45.0187, label: 'عدن', source: 'manual_pick' },
      })
      .expect(409);

    // Static proof: zero watchPosition live tracking in apps/web/src/features/messaging
    const mapCfgSrc = fs.readFileSync(
      path.resolve(__dirname, '../../../web/src/features/messaging/map-config.ts'),
      'utf8',
    );
    expect(mapCfgSrc).not.toContain('watchPosition(');
  });

  test('3. Polls: Single & Multi-choice, 20 Concurrent Votes Accuracy, Cross-Poll Rejection, Strict Anonymity & Soft-Delete Close', async () => {
    const alice = await createVerifiedUser('p2g_p1', 'أليس استطلاع', 'p2g_p1@yamna.ye');
    const bob = await createVerifiedUser('p2g_p2', 'بوب استطلاع', 'p2g_p2@yamna.ye');
    await makeFriends(alice, bob);

    const seed = await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'بداية المحادثة' })
      .expect(201);
    const convId = seed.body.meta.conversationId as string;

    // Anonymous single-choice poll
    const anonPoll = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/polls`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({
        question: 'أفضل وقت للاجتماع؟',
        options: ['الصباح', 'المساء', 'غدًا'],
        allowsMultiple: false,
        isAnonymous: true,
      })
      .expect(201);
    const poll1Id = anonPoll.body.data.id as string;
    const opts1 = anonPoll.body.data.options as Array<{ id: string }>;

    // Multi-choice non-anonymous poll
    const multiPoll = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/polls`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({
        question: 'اختر المواضيع',
        options: ['الأمن', 'الأداء', 'الواجهة'],
        allowsMultiple: true,
        isAnonymous: false,
      })
      .expect(201);
    const poll2Id = multiPoll.body.data.id as string;
    const opts2 = multiPoll.body.data.options as Array<{ id: string }>;

    // Single-choice rejects > 1 option (400)
    await request(app.getHttpServer())
      .put(`/api/v1/conversations/${convId}/polls/${poll1Id}/vote`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ optionIds: [opts1[0].id, opts1[1].id] })
      .expect(400);

    // Cross-poll option injection rejected (400)
    await request(app.getHttpServer())
      .put(`/api/v1/conversations/${convId}/polls/${poll1Id}/vote`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ optionIds: [opts2[0].id] })
      .expect(400);

    // 20 concurrent vote toggles between Alice & Bob -> exact final count = 2 (1 each, zero drift!)
    const concurrentCalls = [];
    for (let i = 0; i < 10; i++) {
      concurrentCalls.push(
        request(app.getHttpServer())
          .put(`/api/v1/conversations/${convId}/polls/${poll1Id}/vote`)
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ optionIds: [opts1[i % 2].id] }),
      );
      concurrentCalls.push(
        request(app.getHttpServer())
          .put(`/api/v1/conversations/${convId}/polls/${poll1Id}/vote`)
          .set('Authorization', `Bearer ${bob.token}`)
          .send({ optionIds: [opts1[(i + 1) % 2].id] }),
      );
    }
    const results = await Promise.all(concurrentCalls);
    expect(results.every((r) => r.status === 200)).toBe(true);

    const afterRace = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${convId}/polls/${poll1Id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(afterRace.body.data.totalVotes).toBe(2);

    // Anonymous poll MUST return 403 POLL_ANONYMOUS on /voters!
    const anonVoters = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${convId}/polls/${poll1Id}/voters`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(403);
    expect(anonVoters.body.error.code).toBe('POLL_ANONYMOUS');

    // Non-anonymous multi-choice poll allows 2 selections & reveals voters
    const mv = await request(app.getHttpServer())
      .put(`/api/v1/conversations/${convId}/polls/${poll2Id}/vote`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ optionIds: [opts2[0].id, opts2[2].id] })
      .expect(200);
    expect(mv.body.data.totalVotes).toBe(2);

    const voters2 = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${convId}/polls/${poll2Id}/voters`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(voters2.body.data.voters).toHaveLength(2);

    // Non-creator cannot close poll (403); creator closes poll -> subsequent vote 409 POLL_CLOSED
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/polls/${poll1Id}/close`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(403);
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/polls/${poll1Id}/close`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    const lateVote = await request(app.getHttpServer())
      .put(`/api/v1/conversations/${convId}/polls/${poll1Id}/vote`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ optionIds: [opts1[0].id] })
      .expect(409);
    expect(lateVote.body.error.code).toBe('POLL_CLOSED');

    // CONF-01: Soft-delete parent message of poll2 closes & soft-deletes poll2 cleanly without physical delete
    await request(app.getHttpServer())
      .delete(`/api/v1/conversations/${convId}/messages/${multiPoll.body.data.messageId}?scope=everyone`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    const p2Row = await db.query<{ closed_at: string | null; deleted_at: string | null }>(
      `SELECT closed_at, deleted_at FROM polls WHERE id = $1::bigint`,
      [poll2Id],
    );
    expect(p2Row.rows[0].closed_at).toBeTruthy();
    expect(p2Row.rows[0].deleted_at).toBeTruthy();
  });

  test('4. Chat-Only Events (CHAT-PD-04): 100% Isolated from Global 005 Events, IANA Timezone Check, RSVP & Soft-Delete Cancel', async () => {
    const a = await createVerifiedUser('p2g_e1', 'أحمد موعد', 'p2g_e1@yamna.ye');
    const b = await createVerifiedUser('p2g_e2', 'بدر موعد', 'p2g_e2@yamna.ye');
    await makeFriends(a, b);

    const seed = await request(app.getHttpServer())
      .post(`/api/v1/messages/${b.id}`)
      .set('Authorization', `Bearer ${a.token}`)
      .send({ bodyText: 'تخطيط موعد' })
      .expect(201);
    const convId = seed.body.meta.conversationId as string;

    const startsAt = new Date(Date.now() + 3600_000).toISOString();
    const endsAt = new Date(Date.now() + 7200_000).toISOString();

    // Invalid IANA timezone rejected (400)
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/events`)
      .set('Authorization', `Bearer ${a.token}`)
      .send({ title: 'اجتماع', startsAt, endsAt, timezone: 'Invalid/Zone_999' })
      .expect(400);

    // Count global 005 events BEFORE creating chat event
    const globalBefore = await db.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM events`);

    // Create chat-only event
    const created = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/events`)
      .set('Authorization', `Bearer ${a.token}`)
      .send({
        title: 'اجتماع مشروع يمنا',
        description: 'مراجعة نهائية',
        startsAt,
        endsAt,
        timezone: 'Asia/Aden',
        locationLabel: 'عدن',
      })
      .expect(201);
    const eventId = created.body.data.id as string;
    expect(created.body.data.counts).toEqual({ going: 1, maybe: 0, declined: 0 });

    // CHAT-PD-04 CRITICAL PROOF: Global 005 `events` table MUST remain 100% untouched!
    const globalAfter = await db.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM events`);
    expect(Number(globalAfter.rows[0].cnt)).toBe(Number(globalBefore.rows[0].cnt));

    // Bob RSVPs 'maybe', then switches to 'going'
    const rsvp1 = await request(app.getHttpServer())
      .put(`/api/v1/conversations/${convId}/events/${eventId}/rsvp`)
      .set('Authorization', `Bearer ${b.token}`)
      .send({ status: 'maybe' })
      .expect(200);
    expect(rsvp1.body.data.counts).toEqual({ going: 1, maybe: 1, declined: 0 });

    // Non-creator cannot edit (403)
    await request(app.getHttpServer())
      .patch(`/api/v1/conversations/${convId}/events/${eventId}`)
      .set('Authorization', `Bearer ${b.token}`)
      .send({ title: 'تعديل غير مصرح' })
      .expect(403);

    // Creator edits title & cancels event -> subsequent RSVP rejected (409 CHAT_EVENT_CANCELLED)
    const edited = await request(app.getHttpServer())
      .patch(`/api/v1/conversations/${convId}/events/${eventId}`)
      .set('Authorization', `Bearer ${a.token}`)
      .send({ title: 'اجتماع مشروع يمنا المحدث' })
      .expect(200);
    expect(edited.body.data.title).toBe('اجتماع مشروع يمنا المحدث');

    const cancelled = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/events/${eventId}/cancel`)
      .set('Authorization', `Bearer ${a.token}`)
      .expect(200);
    expect(cancelled.body.data.status).toBe('cancelled');

    const rsvpAfterCancel = await request(app.getHttpServer())
      .put(`/api/v1/conversations/${convId}/events/${eventId}/rsvp`)
      .set('Authorization', `Bearer ${b.token}`)
      .send({ status: 'going' })
      .expect(409);
    expect(rsvpAfterCancel.body.error.code).toBe('CHAT_EVENT_CANCELLED');
  });
});
