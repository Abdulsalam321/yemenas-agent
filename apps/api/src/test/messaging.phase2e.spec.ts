import fs from 'fs';
import path from 'path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';
import { isValidSingleEmoji } from '../modules/messaging/rich-messaging.service';

const MIGRATIONS_DIR = path.resolve(__dirname, '../db/migrations');
const MIGRATION_009 = '009_messaging_rich_core_and_moderation.sql';
const ROLLBACK_009 = path.resolve(__dirname, '../db/rollbacks/009_messaging_rich_core_and_moderation.rollback.sql');

describe('Phase 2E — Rich Core Messaging, Moderation Reports, Legal Hold & Symmetric Privacy', () => {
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
    const reqRes = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ targetUserId: u2.id })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${reqRes.body.data.requestId}/accept`)
      .set('Authorization', `Bearer ${u2.token}`)
      .expect(200);
  }

  test('1. Migration 009 up, reversible rollback 009 down, and clean re-apply on isolated PGlite', async () => {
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
      .filter((f) => f.endsWith('.sql') && f < MIGRATION_009)
      .sort();
    for (const file of preFiles) {
      await pglite.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
      await pglite.query('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
    }

    const upSql = fs.readFileSync(path.join(MIGRATIONS_DIR, MIGRATION_009), 'utf8');
    const downSql = fs.readFileSync(ROLLBACK_009, 'utf8');

    // Apply 009 UP
    await pglite.exec(upSql);
    await pglite.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [MIGRATION_009]);

    const tablesUp = await pglite.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'
       AND tablename IN ('message_reactions','message_edits','message_forwards','conversation_pinned_messages','message_reports')`,
    );
    expect(tablesUp.rows).toHaveLength(5);

    // Apply 009 DOWN (rollback)
    await pglite.exec(downSql);
    const tablesDown = await pglite.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'
       AND tablename IN ('message_reactions','message_edits','message_forwards','conversation_pinned_messages','message_reports')`,
    );
    expect(tablesDown.rows).toHaveLength(0);

    // Re-apply 009 UP cleanly
    await pglite.exec(upSql);
    const tablesReUp = await pglite.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'
       AND tablename IN ('message_reactions','message_edits','message_forwards','conversation_pinned_messages','message_reports')`,
    );
    expect(tablesReUp.rows).toHaveLength(5);
    await pglite.close();
  });

  test('2. Strict single-Unicode-emoji validator (CHAT-DEC-04 Option A)', () => {
    expect(isValidSingleEmoji('👍')).toBe(true);
    expect(isValidSingleEmoji('❤️')).toBe(true);
    expect(isValidSingleEmoji('🇾🇪')).toBe(true);
    expect(isValidSingleEmoji('👨‍👩‍👧')).toBe(true);

    expect(isValidSingleEmoji('')).toBe(false);
    expect(isValidSingleEmoji('abc')).toBe(false);
    expect(isValidSingleEmoji('<script>')).toBe(false);
    expect(isValidSingleEmoji('👍❤️')).toBe(false);
    expect(isValidSingleEmoji(' 👍')).toBe(false);
    expect(isValidSingleEmoji('1')).toBe(false);
  });

  test('3. Replies (positive + cross-conversation rejection), Edit (15m window + history), and Delete (self vs everyone tombstone)', async () => {
    const alice = await createVerifiedUser('p2e_alice', 'أليس يمنا', 'p2e_alice@yamna.ye');
    const bob = await createVerifiedUser('p2e_bob', 'بوب يمنا', 'p2e_bob@yamna.ye');
    const carol = await createVerifiedUser('p2e_carol', 'كارول يمنا', 'p2e_carol@yamna.ye');
    await makeFriends(alice, bob);
    await makeFriends(alice, carol);

    const m1 = await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'مرحبا بوب الأصلي' })
      .expect(201);
    const convAB = m1.body.meta.conversationId as string;
    const msg1Id = m1.body.data.id as string;

    const mCarol = await request(app.getHttpServer())
      .post(`/api/v1/messages/${carol.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'رسالة في محادثة أخرى' })
      .expect(201);
    const convAC = mCarol.body.meta.conversationId as string;

    // Cross-conversation reply MUST be rejected (400 VALIDATION_ERROR)
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convAC}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'رد عابر للمحادثات', replyToMessageId: msg1Id })
      .expect(400);

    // Same-conversation reply succeeds with replyPreview
    const reply = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convAB}/messages`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ bodyText: 'أهلاً أليس!', replyToMessageId: msg1Id })
      .expect(201);
    expect(reply.body.data.replyToMessageId).toBe(msg1Id);

    // Edit by non-sender forbidden (403)
    await request(app.getHttpServer())
      .patch(`/api/v1/conversations/${convAB}/messages/${msg1Id}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ bodyText: 'محاولة تعديل غير مصرح بها' })
      .expect(403);

    // Edit by sender within 15 min succeeds & records message_edits
    const edited = await request(app.getHttpServer())
      .patch(`/api/v1/conversations/${convAB}/messages/${msg1Id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'مرحبا بوب المعدل' })
      .expect(200);
    expect(edited.body.data.editVersion).toBe(1);
    expect(edited.body.data.editedAt).toBeTruthy();

    const editsRows = await db.query<{ previous_body_text: string; edit_version: number }>(
      `SELECT previous_body_text, edit_version FROM message_edits WHERE message_id = $1::bigint`,
      [msg1Id],
    );
    expect(editsRows.rows).toHaveLength(1);
    expect(editsRows.rows[0].previous_body_text).toBe('مرحبا بوب الأصلي');

    // Backdate msg1 beyond 15m -> edit rejected with 409 MESSAGE_EDIT_WINDOW_EXPIRED & delete-everyone 409 MESSAGE_DELETE_WINDOW_EXPIRED
    await db.query(`UPDATE messages SET created_at = NOW() - INTERVAL '16 minutes' WHERE id = $1::bigint`, [msg1Id]);
    const expEdit = await request(app.getHttpServer())
      .patch(`/api/v1/conversations/${convAB}/messages/${msg1Id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'تعديل متأخر' })
      .expect(409);
    expect(expEdit.body.error.code).toBe('MESSAGE_EDIT_WINDOW_EXPIRED');

    const expDel = await request(app.getHttpServer())
      .delete(`/api/v1/conversations/${convAB}/messages/${msg1Id}?scope=everyone`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(409);
    expect(expDel.body.error.code).toBe('MESSAGE_DELETE_WINDOW_EXPIRED');

    // Delete-for-self hides ONLY for Bob, Alice still sees msg1
    await request(app.getHttpServer())
      .delete(`/api/v1/conversations/${convAB}/messages/${msg1Id}?scope=self`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);

    const bobThread = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${convAB}/messages`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(bobThread.body.data.some((m: { id: string }) => m.id === msg1Id)).toBe(false);

    const aliceThread = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${convAB}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(aliceThread.body.data.some((m: { id: string }) => m.id === msg1Id)).toBe(true);

    // Delete-for-everyone within 15m by Bob on his reply -> tombstone bodyText: null for BOTH
    const delEvery = await request(app.getHttpServer())
      .delete(`/api/v1/conversations/${convAB}/messages/${reply.body.data.id}?scope=everyone`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(delEvery.body.data.scope).toBe('everyone');

    const afterTombstone = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${convAB}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    const tombMsg = afterTombstone.body.data.find((m: { id: string }) => m.id === reply.body.data.id);
    expect(tombMsg.bodyText).toBeNull();
    expect(tombMsg.deletedForEveryone).toBe(true);
  });

  test('4. Reactions (CHAT-DEC-04 Option A single-emoji switch), Pins (concurrency cap <= 5), Forwarding (zero original-sender leak), Arabic Search & Preferences', async () => {
    const u1 = await createVerifiedUser('p2e_u1', 'إبراهيم صنعاء', 'p2e_u1@yamna.ye');
    const u2 = await createVerifiedUser('p2e_u2', 'سارة عدن', 'p2e_u2@yamna.ye');
    const u3 = await createVerifiedUser('p2e_u3', 'خالد تعز', 'p2e_u3@yamna.ye');
    await makeFriends(u1, u2);
    await makeFriends(u2, u3);

    // u1 sends 6 messages (including Arabic hamza/tashkeel text)
    const msgIds: string[] = [];
    let conv12 = '';
    for (let i = 1; i <= 6; i++) {
      const res = await request(app.getHttpServer())
        .post(`/api/v1/messages/${u2.id}`)
        .set('Authorization', `Bearer ${u1.token}`)
        .send({ bodyText: i === 1 ? 'إِبْرَاهِيم يتحدث عن اليمن السعيد' : `رسالة رقم ${i}` })
        .expect(201);
      conv12 = res.body.meta.conversationId;
      msgIds.push(res.body.data.id);
    }

    // Invalid emoji rejected (400)
    await request(app.getHttpServer())
      .put(`/api/v1/conversations/${conv12}/messages/${msgIds[0]}/reaction`)
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ emoji: 'not-an-emoji' })
      .expect(400);

    // Valid single emoji reaction + switching emoji replaces previous (1 active per user)
    const r1 = await request(app.getHttpServer())
      .put(`/api/v1/conversations/${conv12}/messages/${msgIds[0]}/reaction`)
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ emoji: '👍' })
      .expect(200);
    expect(r1.body.data.reactionsSummary).toEqual([{ emoji: '👍', count: 1, reactedBySelf: true }]);

    const r2 = await request(app.getHttpServer())
      .put(`/api/v1/conversations/${conv12}/messages/${msgIds[0]}/reaction`)
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ emoji: '❤️' })
      .expect(200);
    expect(r2.body.data.reactionsSummary).toEqual([{ emoji: '❤️', count: 1, reactedBySelf: true }]);

    // Pin first 4 sequentially, then race pin #5 & pin #6 concurrently -> max 5 enforced cleanly!
    for (let i = 0; i < 4; i++) {
      await request(app.getHttpServer())
        .post(`/api/v1/conversations/${conv12}/messages/${msgIds[i]}/pin`)
        .set('Authorization', `Bearer ${u1.token}`)
        .expect(200);
    }
    const [pin5, pin6] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/conversations/${conv12}/messages/${msgIds[4]}/pin`)
        .set('Authorization', `Bearer ${u1.token}`),
      request(app.getHttpServer())
        .post(`/api/v1/conversations/${conv12}/messages/${msgIds[5]}/pin`)
        .set('Authorization', `Bearer ${u2.token}`),
    ]);
    const statuses = [pin5.status, pin6.status].sort();
    expect(statuses).toEqual([200, 409]);

    const pinsList = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${conv12}/pins`)
      .set('Authorization', `Bearer ${u1.token}`)
      .expect(200);
    expect(pinsList.body.data.pinnedMessages).toHaveLength(5);

    // Forward msgIds[0] from u2 to u3 -> zero original-sender ID (u1.id) leaked!
    const fwd = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${conv12}/messages/${msgIds[0]}/forward`)
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ targetPeerUserIds: [u3.id] })
      .expect(201);
    expect(fwd.body.data.results).toHaveLength(1);
    expect(fwd.body.data.results[0].status).toBe('sent');
    expect(fwd.body.data.results[0].message.isForwarded).toBe(true);
    expect(JSON.stringify(fwd.body.data.results[0].message)).not.toContain(`"${u1.id}"`);

    // Forward > 5 targets rejected (400)
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${conv12}/messages/${msgIds[0]}/forward`)
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ targetPeerUserIds: ['1', '2', '3', '4', '5', '6'] })
      .expect(400);

    // Arabic-normalized search matches 'ابراهيم' against 'إِبْرَاهِيم'
    const searchHit = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${conv12}/messages/search?q=${encodeURIComponent('ابراهيم')}`)
      .set('Authorization', `Bearer ${u2.token}`)
      .expect(200);
    expect(searchHit.body.data.map((m: { id: string }) => m.id)).toContain(msgIds[0]);

    // Delete-for-self removes msgIds[0] from u2's search results
    await request(app.getHttpServer())
      .delete(`/api/v1/conversations/${conv12}/messages/${msgIds[0]}?scope=self`)
      .set('Authorization', `Bearer ${u2.token}`)
      .expect(200);
    const searchAfterDel = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${conv12}/messages/search?q=${encodeURIComponent('ابراهيم')}`)
      .set('Authorization', `Bearer ${u2.token}`)
      .expect(200);
    expect(searchAfterDel.body.data.map((m: { id: string }) => m.id)).not.toContain(msgIds[0]);

    // Per-user conversation preferences (archived / pinned / mutedUntil)
    const futureIso = new Date(Date.now() + 3600_000).toISOString();
    const prefRes = await request(app.getHttpServer())
      .patch(`/api/v1/conversations/${conv12}/preferences`)
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ archived: true, pinned: true, mutedUntil: futureIso })
      .expect(200);
    expect(prefRes.body.data.archivedAt).toBeTruthy();
    expect(prefRes.body.data.pinnedAt).toBeTruthy();
    expect(prefRes.body.data.mutedUntil).toBeTruthy();
  });

  test('5. Moderation Report + Legal Hold survival across delete-for-everyone + RBAC Moderator-only access', async () => {
    const abuser = await createVerifiedUser('p2e_abuser', 'مستخدم مخالف', 'p2e_abuser@yamna.ye');
    const victim = await createVerifiedUser('p2e_victim', 'مستخدم مبلغ', 'p2e_victim@yamna.ye');
    const modUser = await createVerifiedUser('p2e_mod', 'مشرف المنصة', 'p2e_mod@yamna.ye');
    await makeFriends(abuser, victim);

    // Promote modUser to MODERATOR role in DB
    await db.query(
      `INSERT INTO user_roles (user_id, role_id)
       SELECT $1::bigint, id FROM roles WHERE code = 'MODERATOR'
       ON CONFLICT DO NOTHING`,
      [modUser.id],
    );
    // Re-login moderator to refresh JWT roles
    const modLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: 'p2e_mod@yamna.ye', password: 'StrongPassword#2026!' })
      .expect(200);
    const modToken = modLogin.body.data.accessToken as string;

    const sent = await request(app.getHttpServer())
      .post(`/api/v1/messages/${victim.id}`)
      .set('Authorization', `Bearer ${abuser.token}`)
      .send({ bodyText: 'محتوى مسيء خطير للإبلاغ' })
      .expect(201);
    const convId = sent.body.meta.conversationId as string;
    const msgId = sent.body.data.id as string;

    // Victim reports the message -> atomic evidence snapshot + has_legal_hold = TRUE
    const rep = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages/${msgId}/report`)
      .set('Authorization', `Bearer ${victim.token}`)
      .send({ reasonCode: 'harassment', details: 'تهديد مباشر' })
      .expect(201);
    expect(rep.body.data.legalHoldActive).toBe(true);

    // Duplicate report by same user rejected (409)
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages/${msgId}/report`)
      .set('Authorization', `Bearer ${victim.token}`)
      .send({ reasonCode: 'harassment' })
      .expect(409);

    // Abuser tries to erase evidence via delete-for-everyone!
    const delRes = await request(app.getHttpServer())
      .delete(`/api/v1/conversations/${convId}/messages/${msgId}?scope=everyone`)
      .set('Authorization', `Bearer ${abuser.token}`)
      .expect(200);
    expect(delRes.body.data.legalHoldRetained).toBe(true);

    // Participants see ONLY the tombstone (bodyText: null)
    const victimView = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${victim.token}`)
      .expect(200);
    expect(victimView.body.data[0].bodyText).toBeNull();
    expect(victimView.body.data[0].deletedForEveryone).toBe(true);

    // Regular user CANNOT access moderation reports (403 FORBIDDEN_MODERATOR_ONLY)
    await request(app.getHttpServer())
      .get('/api/v1/moderation/message-reports')
      .set('Authorization', `Bearer ${victim.token}`)
      .expect(403);

    // Moderator CAN inspect frozen evidence snapshot + intact raw content!
    const modReports = await request(app.getHttpServer())
      .get('/api/v1/moderation/message-reports')
      .set('Authorization', `Bearer ${modToken}`)
      .expect(200);
    const found = modReports.body.data.find((r: { messageId: string }) => r.messageId === msgId);
    expect(found).toBeTruthy();
    expect(found.hasLegalHold).toBe(true);
    expect(found.deletedForEveryone).toBe(true);
    expect(found.evidenceSnapshot.bodyText).toBe('محتوى مسيء خطير للإبلاغ');
  });

  test('6. Symmetric Read Receipts & Last Seen Privacy (CHAT-DEC-09 Option A)', async () => {
    const a = await createVerifiedUser('p2e_priv_a', 'مستخدم خصوصية أ', 'p2e_priv_a@yamna.ye');
    const b = await createVerifiedUser('p2e_priv_b', 'مستخدم خصوصية ب', 'p2e_priv_b@yamna.ye');
    await makeFriends(a, b);

    // Default privacy: whoCanSeeLastSeen = 'nobody', sendReadReceipts = true
    const defPriv = await request(app.getHttpServer())
      .get('/api/v1/privacy')
      .set('Authorization', `Bearer ${a.token}`)
      .expect(200);
    expect(defPriv.body.data.whoCanSeeLastSeen).toBe('nobody');
    expect(defPriv.body.data.sendReadReceipts).toBe(true);

    // User A disables sendReadReceipts -> symmetric hiding!
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ sendReadReceipts: false })
      .expect(200);

    const mFromA = await request(app.getHttpServer())
      .post(`/api/v1/messages/${b.id}`)
      .set('Authorization', `Bearer ${a.token}`)
      .send({ bodyText: 'اختبار إشعارات القراءة المتماثلة' })
      .expect(201);
    const convId = mFromA.body.meta.conversationId as string;

    // B marks conversation read (B has sendReadReceipts=true, A has sendReadReceipts=false)
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/read`)
      .set('Authorization', `Bearer ${b.token}`)
      .send({ lastReadMessageId: mFromA.body.data.id })
      .expect(200);

    // Because A disabled sendReadReceipts, A MUST NOT see B's readAt (symmetric reciprocity!)
    const aThread = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${a.token}`)
      .expect(200);
    expect(aThread.body.data[0].readAt).toBeNull();
    expect(aThread.body.data[0].deliveryStatus).toBe('sent');
  });
});
