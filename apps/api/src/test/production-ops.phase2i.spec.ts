import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';
import { NotificationsService } from '../modules/notifications/notifications.service';
import { sanitizePushPayloadZeroPreview } from '../modules/notifications/push-providers.adapter';

const MIGRATIONS_DIR = path.resolve(__dirname, '../db/migrations');
const MIGRATION_013 = '013_production_push_and_data_export.sql';
const ROLLBACK_013 = path.resolve(__dirname, '../db/rollbacks/013_production_push_and_data_export.rollback.sql');

function hashDirectoryRecursive(dir: string): string {
  const hash = crypto.createHash('sha256');
  const walk = (cur: string) => {
    const entries = fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      const rel = path.relative(dir, full).replace(/\\/g, '/');
      hash.update(rel);
      if (ent.isDirectory()) {
        walk(full);
      } else {
        hash.update(fs.readFileSync(full));
      }
    }
  };
  walk(dir);
  return hash.digest('hex');
}

describe('Phase 2I — Session-Bound Push (PD-03), Self-Service Export (CHAT-DEC-10), Ops Monitoring & Isolated Backup/Restore Drill', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let channels: NotificationChannelService;
  let notifications: NotificationsService;

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      pgliteDataDir: 'memory://',
      exposeDevVerificationTokens: false,
    });
    app = created.app;
    db = app.get(DatabaseService);
    channels = app.get(NotificationChannelService);
    notifications = app.get(NotificationsService);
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
      refreshToken: login.body.data.refreshToken as string,
    };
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

  test('1. Migration 013 up, reversible rollback 013 down, and clean re-apply on isolated PGlite', async () => {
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
      .filter((f) => f.endsWith('.sql') && f < MIGRATION_013)
      .sort();
    for (const file of preFiles) {
      await pglite.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
      await pglite.query('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
    }

    const upSql = fs.readFileSync(path.join(MIGRATIONS_DIR, MIGRATION_013), 'utf8');
    const downSql = fs.readFileSync(ROLLBACK_013, 'utf8');
    await pglite.exec(upSql);
    await pglite.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [MIGRATION_013]);

    const tUp = await pglite.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'data_export_jobs'`,
    );
    expect(tUp.rows).toHaveLength(1);

    await pglite.exec(downSql);
    const tDown = await pglite.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'data_export_jobs'`,
    );
    expect(tDown.rows).toHaveLength(0);

    await pglite.exec(upSql);
    const tReUp = await pglite.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'data_export_jobs'`,
    );
    expect(tReUp.rows).toHaveLength(1);
    await pglite.close();
  });

  test('2. Session-Bound Push Delivery (CHAT-DEC-11), PD-03 Zero-Preview Sanitizer & Immediate Push Cutoff on Session Revocation', async () => {
    // Unit proof: PD-03 sanitizer strips bodyText, coordinates, phone, SDP, URLs
    const sanitized = sanitizePushPayloadZeroPreview('DIRECT_MESSAGE_RECEIVED', {
      conversationId: '123',
      peerUserId: '456',
      isRequest: false,
      bodyText: 'SECRET_PRIVATE_MESSAGE_BODY',
      lat: 15.3694,
      lng: 44.191,
      phoneE164: '+967771234567',
      sdp: 'v=0 secret sdp',
    });
    const serializedSanitized = JSON.stringify(sanitized);
    expect(serializedSanitized).not.toContain('SECRET_PRIVATE_MESSAGE_BODY');
    expect(serializedSanitized).not.toContain('15.3694');
    expect(serializedSanitized).not.toContain('+967771234567');
    expect(serializedSanitized).not.toContain('secret sdp');
    expect(sanitized.deepLinkPath).toBe('/messages/456');

    const sender = await createVerifiedUser('p2i_push_s', 'مرسل دفع', 'p2i_push_s@yamna.ye');
    const receiver = await createVerifiedUser('p2i_push_r', 'مستلم دفع', 'p2i_push_r@yamna.ye');
    await makeFriends(sender, receiver);

    // Register Web Push VAPID device bound to receiver's active session
    const devReg = await request(app.getHttpServer())
      .post('/api/v1/devices')
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({
        token: 'https://push.example.yamna/sub/abcdef1234567890',
        platform: 'web',
        provider: 'web_push',
        deviceLabel: 'Chrome Desktop',
        webPushKeys: {
          p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
          auth: 'tBHItJI5svbpez7KI4CCXg',
        },
      })
      .expect(201);
    expect(devReg.body.data.provider).toBe('web_push');
    expect(devReg.body.data.sessionId).toBeTruthy();

    notifications.dispatchedPushLog.length = 0;

    // Sender sends DM -> receiver gets zero-preview push on active session!
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${receiver.id}`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: 'نص سري لا يجب ظهوره في إشعار الدفع' })
      .expect(201);

    const activePushes = notifications.dispatchedPushLog.filter((p) => p.userId === receiver.id);
    expect(activePushes).toHaveLength(1);
    expect(JSON.stringify(activePushes[0])).not.toContain('نص سري');

    // Receiver logs out (revoking the bound session!) -> subsequent DM MUST NOT push to revoked session!
    await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({ allSessions: false })
      .expect(200);

    notifications.dispatchedPushLog.length = 0;
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${receiver.id}`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: 'رسالة بعد تسجيل الخروج' })
      .expect(201);

    const afterLogoutPushes = notifications.dispatchedPushLog.filter((p) => p.userId === receiver.id);
    expect(afterLogoutPushes).toHaveLength(0);
  });

  test('3. Self-Service Data Export (CHAT-DEC-10: password re-auth, delete-for-self exclusion, 7-day rate limit & cross-user protection)', async () => {
    const alice = await createVerifiedUser('p2i_exp_a', 'أليس تصدير', 'p2i_exp_a@yamna.ye');
    const bob = await createVerifiedUser('p2i_exp_b', 'بوب تصدير', 'p2i_exp_b@yamna.ye');
    await makeFriends(alice, bob);

    const m1 = await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'رسالة محفوظة للتصدير' })
      .expect(201);
    const convId = m1.body.meta.conversationId as string;

    const m2 = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ bodyText: 'رسالة ستحذفها أليس لنفسها فقط' })
      .expect(201);

    // Alice deletes m2 for self -> MUST NOT appear in Alice's export!
    await request(app.getHttpServer())
      .delete(`/api/v1/conversations/${convId}/messages/${m2.body.data.id}?scope=self`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);

    // Wrong password rejected (401 AUTH_REAUTH_FAILED)
    await request(app.getHttpServer())
      .post('/api/v1/privacy/data-export')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ currentPassword: 'WrongPassword#999' })
      .expect(401);

    // Valid password succeeds
    const exp = await request(app.getHttpServer())
      .post('/api/v1/privacy/data-export')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ currentPassword: alice.password })
      .expect(201);
    const { jobId, downloadToken } = exp.body.data;

    // Cross-user download blocked (404) & wrong download token blocked (403)
    await request(app.getHttpServer())
      .get(`/api/v1/privacy/data-export/${jobId}/download?token=${downloadToken}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(404);
    await request(app.getHttpServer())
      .get(`/api/v1/privacy/data-export/${jobId}/download?token=invalidtoken`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(403);

    // Authorized download returns strictly scoped JSON (excludes m2 deleted-for-self & password_hash!)
    const dl = await request(app.getHttpServer())
      .get(`/api/v1/privacy/data-export/${jobId}/download?token=${downloadToken}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    const parsed = JSON.parse(dl.text);
    expect(parsed.schemaVersion).toBe('yamna_chat_export_v1');
    expect(parsed.messages.some((m: { id: string }) => m.id === m1.body.data.id)).toBe(true);
    expect(parsed.messages.some((m: { id: string }) => m.id === m2.body.data.id)).toBe(false);
    expect(dl.text).not.toContain('password_hash');

    // Second export within 7 days rejected with 429 EXPORT_RATE_LIMITED!
    const second = await request(app.getHttpServer())
      .post('/api/v1/privacy/data-export')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ currentPassword: alice.password })
      .expect(429);
    expect(second.body.error.code).toBe('EXPORT_RATE_LIMITED');
  });

  test('4. Admin Monitoring Health & Retention Dry-Run honoring Legal Hold (RBAC-gated)', async () => {
    const user = await createVerifiedUser('p2i_norm', 'مستخدم عادي', 'p2i_norm@yamna.ye');
    const peer = await createVerifiedUser('p2i_peer', 'صديق عادي', 'p2i_peer@yamna.ye');
    const admin = await createVerifiedUser('p2i_admin', 'مدير العمليات', 'p2i_admin@yamna.ye');
    await makeFriends(user, peer);

    // Promote admin to ADMIN role
    await db.query(
      `INSERT INTO user_roles (user_id, role_id)
       SELECT $1::bigint, id FROM roles WHERE code = 'ADMIN'
       ON CONFLICT DO NOTHING`,
      [admin.id],
    );
    const adminLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: admin.email, password: admin.password })
      .expect(200);
    const adminToken = adminLogin.body.data.accessToken as string;

    // Regular user rejected 403
    await request(app.getHttpServer())
      .get('/api/v1/admin/ops/messaging-health')
      .set('Authorization', `Bearer ${user.token}`)
      .expect(403);
    await request(app.getHttpServer())
      .post('/api/v1/admin/ops/retention-dry-run')
      .set('Authorization', `Bearer ${user.token}`)
      .expect(403);

    // Create 2 edited messages: one reported (legal hold), one not; backdate both edit rows > 90 days
    const mHeld = await request(app.getHttpServer())
      .post(`/api/v1/messages/${peer.id}`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ bodyText: 'رسالة خاضعة لحجز قانوني' })
      .expect(201);
    const convId = mHeld.body.meta.conversationId as string;
    await request(app.getHttpServer())
      .patch(`/api/v1/conversations/${convId}/messages/${mHeld.body.data.id}`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ bodyText: 'رسالة محجوزة معدلة' })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages/${mHeld.body.data.id}/report`)
      .set('Authorization', `Bearer ${peer.token}`)
      .send({ reasonCode: 'harassment' })
      .expect(201);

    const mFree = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ bodyText: 'رسالة عادية بدون بلاغ' })
      .expect(201);
    await request(app.getHttpServer())
      .patch(`/api/v1/conversations/${convId}/messages/${mFree.body.data.id}`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ bodyText: 'رسالة عادية معدلة' })
      .expect(200);

    await db.query(`UPDATE message_edits SET edited_at = NOW() - INTERVAL '95 days'`);

    const health = await request(app.getHttpServer())
      .get('/api/v1/admin/ops/messaging-health')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(health.body.data.status).toBe('healthy');
    expect(health.body.data.counts.messages).toBeGreaterThan(0);

    const dryRun = await request(app.getHttpServer())
      .post('/api/v1/admin/ops/retention-dry-run')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(dryRun.body.data.eligibleForPurge.activeMessages).toBe(0);
    expect(dryRun.body.data.eligibleForPurge.messageEditsOlderThan90dWithoutLegalHold).toBeGreaterThanOrEqual(1);
    expect(dryRun.body.data.protectedByLegalHold.messageEditsOlderThan90dRetained).toBeGreaterThanOrEqual(1);
  });

  test('5. Isolated Backup & Verified Restore Drill (File-Backed PGlite + SHA-256 Checksum + Legal-Hold Integrity)', async () => {
    const drillRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'yamna-restore-drill-'));
    const primaryDir = path.join(drillRoot, 'primary-pg');
    const backupDir = path.join(drillRoot, 'backup-pg');
    const restoredDir = path.join(drillRoot, 'restored-pg');

    try {
      // 1. Boot primary file-backed app & write realistic messaging + legal-hold data
      const primary = await createYamnaApp({
        nodeEnv: 'test',
        pgliteDataDir: primaryDir,
        exposeDevVerificationTokens: false,
      });
      const pDb = primary.app.get(DatabaseService);
      await pDb.query(
        `INSERT INTO users (full_name, username, email, password_hash, birth_date, account_status)
         VALUES ('Restore A', 'rst_a', 'rst_a@yamna.ye', 'h1', '1990-01-01', 'active'),
                ('Restore B', 'rst_b', 'rst_b@yamna.ye', 'h2', '1991-01-01', 'active')`,
      );
      const uRows = await pDb.query<{ id: string }>(`SELECT id FROM users ORDER BY id ASC`);
      const conv = await pDb.query<{ id: string }>(
        `INSERT INTO conversations (conversation_type, direct_pair_key) VALUES ('direct', $1) RETURNING id`,
        [`${uRows.rows[0].id}:${uRows.rows[1].id}`],
      );
      const msg = await pDb.query<{ id: string }>(
        `INSERT INTO messages (conversation_id, sender_user_id, body_text, has_legal_hold)
         VALUES ($1, $2, 'بيانات حرجة للتحقق من الاستعادة', TRUE) RETURNING id`,
        [conv.rows[0].id, uRows.rows[0].id],
      );
      const originalMsgId = String(msg.rows[0].id);
      await primary.app.close();

      // 2. Copy primary -> backup -> restored and verify cryptographic checksum equality!
      fs.cpSync(primaryDir, backupDir, { recursive: true });
      const backupHash = hashDirectoryRecursive(backupDir);
      fs.cpSync(backupDir, restoredDir, { recursive: true });
      const restoredHash = hashDirectoryRecursive(restoredDir);
      expect(restoredHash).toBe(backupHash);

      // 3. Boot fresh app directly against restored directory & prove 100% data + legal-hold integrity!
      const restored = await createYamnaApp({
        nodeEnv: 'test',
        pgliteDataDir: restoredDir,
        exposeDevVerificationTokens: false,
      });
      const rDb = restored.app.get(DatabaseService);
      const checkMsg = await rDb.query<{ body_text: string; has_legal_hold: boolean }>(
        `SELECT body_text, has_legal_hold FROM messages WHERE id = $1::bigint`,
        [originalMsgId],
      );
      expect(checkMsg.rows).toHaveLength(1);
      expect(checkMsg.rows[0].body_text).toBe('بيانات حرجة للتحقق من الاستعادة');
      expect(checkMsg.rows[0].has_legal_hold).toBe(true);

      const migCount = await rDb.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM schema_migrations`);
      expect(Number(migCount.rows[0].cnt)).toBeGreaterThanOrEqual(13);
      await restored.app.close();
    } finally {
      fs.rmSync(drillRoot, { recursive: true, force: true });
    }
  });
});
