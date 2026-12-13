import fs from 'fs';
import path from 'path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { loadConfig } from '../kernel/config';
import { DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';
import { ChatMediaUploadService } from '../modules/media/chat-media-upload.service';
import {
  MalwareScannerService,
  NoOpDevScannerAdapter,
  YAMNA_TEST_INFECTED_SENTINEL,
} from '../modules/media/malware-scanner.service';
import { LocalDiskStorageAdapter } from '../modules/media/storage.adapter';

const MIGRATIONS_DIR = path.resolve(__dirname, '../db/migrations');
const MIGRATION_010 = '010_messaging_media_and_resumable_uploads.sql';
const ROLLBACK_010 = path.resolve(__dirname, '../db/rollbacks/010_messaging_media_and_resumable_uploads.rollback.sql');

function buildValidPng(width = 64, height = 64): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // RGB
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrCrc = Buffer.alloc(4, 0);
  // Add an EXIF tEXt chunk so EXIF stripping is verified too
  const textPayload = Buffer.from('Comment\0GPS=15.3694,44.1910', 'ascii');
  const textLen = Buffer.alloc(4);
  textLen.writeUInt32BE(textPayload.length, 0);
  const textType = Buffer.from('tEXt', 'ascii');
  const textCrc = Buffer.alloc(4, 0);

  const iend = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, ihdrCrc, textLen, textType, textPayload, textCrc, iend]);
}

describe('Phase 2F — Chat Media, Voice Notes, Resumable Chunked Uploads & Fail-Closed Malware Scanning', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let channels: NotificationChannelService;
  let scanner: MalwareScannerService;
  let uploads: ChatMediaUploadService;
  let storage: LocalDiskStorageAdapter;

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      pgliteDataDir: 'memory://',
      exposeDevVerificationTokens: false,
    });
    app = created.app;
    db = app.get(DatabaseService);
    channels = app.get(NotificationChannelService);
    scanner = app.get(MalwareScannerService);
    uploads = app.get(ChatMediaUploadService);
    storage = app.get(LocalDiskStorageAdapter);
  });

  afterEach(() => {
    scanner.resetAdapterForTesting();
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

  async function uploadChunked(
    token: string,
    opts: {
      mimeType: string;
      filename: string;
      data: Buffer;
      durationSeconds?: number;
      splitIntoChunks?: boolean;
      expectedStatus?: number;
    },
  ) {
    const init = await request(app.getHttpServer())
      .post('/api/v1/media/uploads/init')
      .set('Authorization', `Bearer ${token}`)
      .send({
        scope: 'chat',
        mimeType: opts.mimeType,
        originalFilename: opts.filename,
        fileSizeBytes: opts.data.length,
        durationSeconds: opts.durationSeconds,
      })
      .expect(201);

    const sessionId = init.body.data.sessionId as string;
    if (opts.splitIntoChunks && opts.data.length >= 20) {
      const mid = Math.floor(opts.data.length / 2);
      const part1 = opts.data.subarray(0, mid);
      const part2 = opts.data.subarray(mid);
      // Upload chunk 1
      await request(app.getHttpServer())
        .put(`/api/v1/media/uploads/${sessionId}/chunk`)
        .set('Authorization', `Bearer ${token}`)
        .set('Content-Type', 'application/octet-stream')
        .set('Content-Range', `bytes 0-${mid - 1}/${opts.data.length}`)
        .send(part1)
        .expect(200);
      // Simulate network retry of chunk 1 (idempotent resume!)
      await request(app.getHttpServer())
        .put(`/api/v1/media/uploads/${sessionId}/chunk`)
        .set('Authorization', `Bearer ${token}`)
        .set('Content-Type', 'application/octet-stream')
        .set('Content-Range', `bytes 0-${mid - 1}/${opts.data.length}`)
        .send(part1)
        .expect(200);
      // Upload chunk 2
      await request(app.getHttpServer())
        .put(`/api/v1/media/uploads/${sessionId}/chunk`)
        .set('Authorization', `Bearer ${token}`)
        .set('Content-Type', 'application/octet-stream')
        .set('Content-Range', `bytes ${mid}-${opts.data.length - 1}/${opts.data.length}`)
        .send(part2)
        .expect(200);
    } else {
      await request(app.getHttpServer())
        .put(`/api/v1/media/uploads/${sessionId}/chunk`)
        .set('Authorization', `Bearer ${token}`)
        .set('Content-Type', 'application/octet-stream')
        .set('Content-Range', `bytes 0-${opts.data.length - 1}/${opts.data.length}`)
        .send(opts.data)
        .expect(200);
    }

    const res = await request(app.getHttpServer())
      .post(`/api/v1/media/uploads/${sessionId}/complete`)
      .set('Authorization', `Bearer ${token}`);
    if (opts.expectedStatus !== undefined) {
      if (res.status !== opts.expectedStatus) {
        throw new Error(`Expected status ${opts.expectedStatus}, got ${res.status}: ${JSON.stringify(res.body)}`);
      }
    }
    return res;
  }

  test('1. Migration 010 up, reversible rollback 010 down, re-apply & DB fail-closed chk_media_chat_requires_scan constraint', async () => {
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
      .filter((f) => f.endsWith('.sql') && f < MIGRATION_010)
      .sort();
    for (const file of preFiles) {
      await pglite.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
      await pglite.query('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
    }

    const upSql = fs.readFileSync(path.join(MIGRATIONS_DIR, MIGRATION_010), 'utf8');
    const downSql = fs.readFileSync(ROLLBACK_010, 'utf8');

    await pglite.exec(upSql);
    await pglite.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [MIGRATION_010]);

    const tUp = await pglite.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('media_upload_sessions','message_attachments')`,
    );
    expect(tUp.rows).toHaveLength(2);

    // Seed dummy user and verify DB constraint rejects scope='chat' with scan_status='not_required'
    const uRes = await pglite.query(
      `INSERT INTO users (full_name, username, email, password_hash, birth_date, account_status)
       VALUES ('Test', 'm010_u', 'm010@yamna.ye', 'hash', '1990-01-01', 'active') RETURNING id`,
    );
    const uid = uRes.rows[0].id;
    await expect(
      pglite.query(
        `INSERT INTO media_assets (owner_user_id, storage_key, media_type, mime_type, file_size_bytes, scope, scan_status)
         VALUES ($1, 'bad/key.pdf', 'document', 'application/pdf', 100, 'chat', 'not_required')`,
        [uid],
      ),
    ).rejects.toThrow(/chk_media_chat_requires_scan/);

    // Rollback 010 DOWN cleanly
    await pglite.exec(downSql);
    const tDown = await pglite.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('media_upload_sessions','message_attachments')`,
    );
    expect(tDown.rows).toHaveLength(0);

    // Re-apply 010 UP cleanly
    await pglite.exec(upSql);
    const tReUp = await pglite.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('media_upload_sessions','message_attachments')`,
    );
    expect(tReUp.rows).toHaveLength(2);
    await pglite.close();
  });

  test('2. CHAT-DEC-12 Production FATAL Guard: NoOpDevScannerAdapter rejected when NODE_ENV=production', () => {
    expect(() => new NoOpDevScannerAdapter('production')).toThrow(/FATAL/);
    expect(() =>
      loadConfig({
        nodeEnv: 'production',
        jwtAccessSecret: 'a-very-strong-production-jwt-secret-key-64bytes!',
        tokenHmacSecret: 'a-very-strong-production-hmac-secret-key-64bytes!',
        totpEncryptionKeyHex: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
        mediaScanner: {
          mode: 'dev_noop',
          clamAvHost: '127.0.0.1',
          clamAvPort: 3310,
          clamAvTimeoutMs: 5000,
          chatQuotaBytes: 1_073_741_824,
        },
        calling: {
          turnUrls: ['turns:turn.yamna.ye:5349'],
          turnSharedSecret: 'prod-turn-secret-not-default-64-bytes!',
          turnCredentialTtlSeconds: 600,
          ringTimeoutSeconds: 45,
        },
      }),
    ).toThrow(/FATAL/);
  });

  test('3. Resumable chunked uploads (PNG w/ EXIF strip + retry, OGG voice note w/ waveform, PDF w/ sandbox headers, valid OOXML DOCX) & attachment delivery', async () => {
    const alice = await createVerifiedUser('p2f_alice', 'أليس وسائط', 'p2f_alice@yamna.ye');
    const bob = await createVerifiedUser('p2f_bob', 'بوب وسائط', 'p2f_bob@yamna.ye');
    const eve = await createVerifiedUser('p2f_eve', 'إيف متطفلة', 'p2f_eve@yamna.ye');
    await makeFriends(alice, bob);

    // A) Resumable multi-chunk PNG with retry + EXIF stripped
    const pngData = buildValidPng(120, 80);
    const imgRes = await uploadChunked(alice.token, {
      mimeType: 'image/png',
      filename: 'sanaa_photo.png',
      data: pngData,
      splitIntoChunks: true,
      expectedStatus: 201,
    });
    expect(imgRes.body.data.scanStatus).toBe('clean');
    expect(imgRes.body.data.exifStripped).toBe(true);
    expect(imgRes.body.data.width).toBe(120);
    expect(imgRes.body.data.height).toBe(80);
    expect(imgRes.body.data.thumbnailUrl).toBe(`/api/v1/media/${imgRes.body.data.id}/thumbnail`);

    // B) Voice note (audio/ogg)
    const oggBuf = Buffer.concat([Buffer.from('OggS', 'ascii'), Buffer.alloc(64, 0x22)]);
    const voiceRes = await uploadChunked(alice.token, {
      mimeType: 'audio/ogg',
      filename: 'voice_note.ogg',
      data: oggBuf,
      durationSeconds: 12,
      expectedStatus: 201,
    });
    expect(voiceRes.body.data.mediaType).toBe('audio');
    expect(voiceRes.body.data.scanStatus).toBe('clean');

    // C) PDF document
    const pdfBuf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'ascii');
    const pdfRes = await uploadChunked(alice.token, {
      mimeType: 'application/pdf',
      filename: 'report 2026.pdf',
      data: pdfBuf,
      expectedStatus: 201,
    });
    expect(pdfRes.body.data.mediaType).toBe('document');

    // D) Valid OOXML DOCX
    const docxBuf = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.from(' [Content_Types].xml word/document.xml PK', 'ascii'),
    ]);
    const docxRes = await uploadChunked(alice.token, {
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      filename: 'contract.docx',
      data: docxBuf,
      expectedStatus: 201,
    });
    expect(docxRes.body.data.scanStatus).toBe('clean');

    // Send voice message with waveformPeaks to Bob
    const voiceMsg = await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({
        messageType: 'voice',
        attachmentIds: [voiceRes.body.data.id],
        waveformPeaks: [10, 45, 80, 30, 15],
      })
      .expect(201);
    const convId = voiceMsg.body.meta.conversationId as string;
    expect(voiceMsg.body.data.attachments).toHaveLength(1);
    expect(voiceMsg.body.data.attachments[0].waveformPeaks).toEqual([10, 45, 80, 30, 15]);

    // Send PDF message to Bob
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ messageType: 'document', attachmentIds: [pdfRes.body.data.id] })
      .expect(201);

    // Bob downloads PDF -> receives Content-Disposition: attachment & CSP: sandbox!
    const bobPdf = await request(app.getHttpServer())
      .get(`/api/v1/media/${pdfRes.body.data.id}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(bobPdf.headers['content-disposition']).toContain('attachment');
    expect(bobPdf.headers['content-security-policy']).toBe('sandbox');
    expect(bobPdf.headers['x-content-type-options']).toBe('nosniff');

    // Cross-conversation IDOR: Eve (outsider) CANNOT download Alice-Bob PDF -> indistinguishable 404!
    await request(app.getHttpServer())
      .get(`/api/v1/media/${pdfRes.body.data.id}`)
      .set('Authorization', `Bearer ${eve.token}`)
      .expect(404);

    // Attachment stealing: Eve CANNOT attach Alice's unattached image to a message!
    await makeFriends(eve, bob);
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${eve.token}`)
      .send({ messageType: 'media', attachmentIds: [imgRes.body.data.id] })
      .expect(403);

    // Pending request restriction: Alice CANNOT attach media to stranger Eve before acceptance (409)!
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${eve.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ messageType: 'media', attachmentIds: [imgRes.body.data.id] })
      .expect(409);
  });

  test('4. Security-Negative Validation: ZIP archives, spoofed DOCX, SVG/HTML, PE/EXE, and Pixel Bomb PNG rejected', async () => {
    const user = await createVerifiedUser('p2f_sec', 'فحص أمني', 'p2f_sec@yamna.ye');

    // 1. application/zip rejected immediately at init (CHAT-DEC-06 Option A: NO ZIP!)
    await request(app.getHttpServer())
      .post('/api/v1/media/uploads/init')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        scope: 'chat',
        mimeType: 'application/zip',
        originalFilename: 'archive.zip',
        fileSizeBytes: 128,
      })
      .expect(400);

    // 2. Generic ZIP spoofed as DOCX (missing [Content_Types].xml & word/) rejected at complete!
    const fakeZipDocx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('evil.exe payload', 'ascii')]);
    await uploadChunked(user.token, {
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      filename: 'fake.docx',
      data: fakeZipDocx,
      expectedStatus: 400,
    });

    // 3. Disguised SVG/HTML as text/plain rejected
    await uploadChunked(user.token, {
      mimeType: 'text/plain',
      filename: 'notes.txt',
      data: Buffer.from('<svg onload="alert(1)"></svg>', 'utf8'),
      expectedStatus: 400,
    });

    // 4. Executable PE (MZ) disguised as PDF rejected
    await uploadChunked(user.token, {
      mimeType: 'application/pdf',
      filename: 'invoice.pdf',
      data: Buffer.from('MZ\x90\x00\x03\x00\x00\x00PE_BINARY_PAYLOAD', 'latin1'),
      expectedStatus: 400,
    });

    // 5. Pixel bomb PNG (20000 x 20000 = 400M pixels > 40M ceiling) rejected
    await uploadChunked(user.token, {
      mimeType: 'image/png',
      filename: 'bomb.png',
      data: buildValidPng(20_000, 20_000),
      expectedStatus: 400,
    });
  });

  test('5. Fail-Closed Quarantine (EICAR deleted immediately), Scanner Outage (scan_failed blocked), Pending blocked, and 24h Orphan Purge', async () => {
    const user = await createVerifiedUser('p2f_scan', 'فحص عزل', 'p2f_scan@yamna.ye');
    const peer = await createVerifiedUser('p2f_peer', 'صديق فحص', 'p2f_peer@yamna.ye');
    await makeFriends(user, peer);

    // A) Infected payload signature -> 409 MEDIA_QUARANTINED + file physically deleted!
    const eicarRes = await uploadChunked(user.token, {
      mimeType: 'text/plain',
      filename: 'infected_test.txt',
      data: Buffer.from(`Test upload ${YAMNA_TEST_INFECTED_SENTINEL}`, 'ascii'),
      expectedStatus: 409,
    });
    expect(eicarRes.body.error.code).toBe('MEDIA_QUARANTINED');

    const qRow = await db.query<{ id: string; storage_key: string; scan_status: string }>(
      `SELECT id, storage_key, scan_status FROM media_assets WHERE owner_user_id = $1::bigint AND original_filename = 'infected_test.txt'`,
      [user.id],
    );
    expect(qRow.rows[0].scan_status).toBe('quarantined');
    expect(await storage.statObject(qRow.rows[0].storage_key)).toBeNull();

    // B) Simulated ClamAV outage -> fail-closed scan_failed; download & attach BOTH rejected (409 MEDIA_SCAN_FAILED)
    scanner.setAdapterForTesting({
      adapterName: 'mock_down_clamav',
      scanFile: async () => ({ verdict: 'error', detail: 'clamd TCP ECONNREFUSED' }),
    });
    const failedRes = await uploadChunked(user.token, {
      mimeType: 'text/plain',
      filename: 'hello.txt',
      data: Buffer.from('Safe text while clamd is down', 'utf8'),
      expectedStatus: 201,
    });
    expect(failedRes.body.data.scanStatus).toBe('scan_failed');

    const dlBlocked = await request(app.getHttpServer())
      .get(`/api/v1/media/${failedRes.body.data.id}`)
      .set('Authorization', `Bearer ${user.token}`)
      .expect(409);
    expect(dlBlocked.body.error.code).toBe('MEDIA_SCAN_FAILED');

    const attachBlocked = await request(app.getHttpServer())
      .post(`/api/v1/messages/${peer.id}`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ messageType: 'document', attachmentIds: [failedRes.body.data.id] })
      .expect(409);
    expect(attachBlocked.body.error.code).toBe('MEDIA_SCAN_FAILED');

    // C) Orphan 24h cleanup deletes unattached expired chat asset & physical file
    scanner.resetAdapterForTesting();
    const orphanRes = await uploadChunked(user.token, {
      mimeType: 'text/plain',
      filename: 'orphan.txt',
      data: Buffer.from('Will expire unattached', 'utf8'),
      expectedStatus: 201,
    });
    await db.query(
      `UPDATE media_assets SET expires_if_unattached_at = NOW() - INTERVAL '1 hour' WHERE id = $1::bigint`,
      [orphanRes.body.data.id],
    );
    const purged = await uploads.purgeOrphanChatMedia();
    expect(purged.deletedAssets).toBeGreaterThanOrEqual(1);

    const checkGone = await db.query(`SELECT id FROM media_assets WHERE id = $1::bigint`, [orphanRes.body.data.id]);
    expect(checkGone.rows).toHaveLength(0);
  });
});
