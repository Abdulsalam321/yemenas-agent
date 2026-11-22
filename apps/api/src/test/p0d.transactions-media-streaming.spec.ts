import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { CryptoService } from '../kernel/crypto.service';
import { AfterCommitErrorInfo, DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';
import { LocalDiskStorageAdapter } from '../modules/media/storage.adapter';
import { NOTIFICATION_TYPES } from '../modules/notifications/notification-types';
import { CommittedNotificationEvent, NotificationsService } from '../modules/notifications/notifications.service';

/**
 * Builds a valid ISO BMFF MP4 buffer of deterministic size (~64 KB) with a recognizable
 * byte pattern inside `mdat` so HTTP Range 206 byte offsets can be verified byte-for-byte.
 */
function buildSizedSyntheticMp4(durationSeconds: number, payloadBytes = 65_536): Buffer {
  const ftyp = Buffer.from('000000146674797069736f6d0000020069736f6d', 'hex');
  const mvhd = Buffer.alloc(108);
  mvhd.writeUInt32BE(108, 0);
  mvhd.write('mvhd', 4, 'ascii');
  mvhd[8] = 0;
  mvhd.writeUInt32BE(1000, 20);
  mvhd.writeUInt32BE(Math.round(durationSeconds * 1000), 24);
  mvhd.writeUInt32BE(0x00010000, 28);

  const moov = Buffer.alloc(8 + mvhd.length);
  moov.writeUInt32BE(moov.length, 0);
  moov.write('moov', 4, 'ascii');
  mvhd.copy(moov, 8);

  const mdatPayload = Buffer.alloc(payloadBytes);
  for (let i = 0; i < payloadBytes; i += 1) {
    mdatPayload[i] = (i * 31 + 17) & 0xff;
  }
  const mdat = Buffer.alloc(8 + payloadBytes);
  mdat.writeUInt32BE(mdat.length, 0);
  mdat.write('mdat', 4, 'ascii');
  mdatPayload.copy(mdat, 8);

  return Buffer.concat([ftyp, moov, mdat]);
}

describe('Phase P0-D — Transaction afterCommit Consistency & Authenticated HTTP Range Media Streaming', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let channels: NotificationChannelService;
  let notifications: NotificationsService;
  let cryptoService: CryptoService;
  let storage: LocalDiskStorageAdapter;

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      databaseDriver: 'pglite',
      pgliteDataDir: 'memory://',
      authVerificationMode: 'email_or_phone',
      exposeDevVerificationTokens: false,
    });
    app = created.app;
    db = app.get(DatabaseService);
    channels = app.get(NotificationChannelService);
    notifications = app.get(NotificationsService);
    cryptoService = app.get(CryptoService);
    storage = app.get(LocalDiskStorageAdapter);

    // Lightweight scratch table strictly for transaction & SAVEPOINT tests
    await db.execRaw(`
      CREATE TABLE IF NOT EXISTS p0d_tx_probe (
        id SERIAL PRIMARY KEY,
        tag TEXT NOT NULL
      );
    `);
  });

  afterAll(async () => {
    await app.close();
  });

  async function createUser(username: string, fullName: string, email: string) {
    const password = 'YamnaP0D#2026!';
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ fullName, username, email, password, birthDate: '1995-03-10', acceptRules: true })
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
      token: login.body.data.accessToken as string,
      refreshToken: login.body.data.refreshToken as string,
      sessionId: String(login.body.data.sessionId),
    };
  }

  async function makeFriends(a: { id: string; token: string }, b: { id: string; token: string }) {
    const fr = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ targetUserId: b.id })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${fr.body.data.requestId}/accept`)
      .set('Authorization', `Bearer ${b.token}`)
      .expect(200);
  }

  test('1. afterCommit runs strictly AFTER COMMIT in FIFO order (with safe DB access) and is discarded on ROLLBACK', async () => {
    const trace: string[] = [];
    let leakedTxRef: Parameters<Parameters<DatabaseService['transaction']>[0]>[0] | null = null;

    // 1A. COMMIT path: callbacks fire ONLY after COMMIT, in strict registration order, and can safely query DB
    const value = await db.transaction(async (tx) => {
      leakedTxRef = tx;
      await tx.query(`INSERT INTO p0d_tx_probe (tag) VALUES ($1)`, ['commit_ok']);
      tx.afterCommit(() => {
        trace.push('cb-1');
      });
      tx.afterCommit(async () => {
        // Proves pgliteLock & txContext are released BEFORE afterCommit callbacks run (zero deadlock)
        const check = await db.query<{ cnt: string | number }>(
          `SELECT COUNT(*) AS cnt FROM p0d_tx_probe WHERE tag = $1`,
          ['commit_ok'],
        );
        expect(Number(check.rows[0].cnt)).toBe(1);
        expect(db.isInTransaction()).toBe(false);
        trace.push('cb-2-db-verified');
      });
      tx.afterCommit(() => {
        trace.push('cb-3');
      });

      // None of the callbacks may run before COMMIT
      expect(trace).toEqual([]);
      return 'committed-result';
    });

    expect(value).toBe('committed-result');
    expect(trace).toEqual(['cb-1', 'cb-2-db-verified', 'cb-3']);

    // Guard against stale tx handle reuse after completion
    expect(() => leakedTxRef!.afterCommit(() => undefined)).toThrow(/completed database transaction/i);
    await expect(leakedTxRef!.query('SELECT 1')).rejects.toThrow(/completed database transaction/i);

    // 1B. ROLLBACK path: callbacks are completely discarded and DB write is rolled back
    const rollbackTrace: string[] = [];
    await expect(
      db.transaction(async (tx) => {
        await tx.query(`INSERT INTO p0d_tx_probe (tag) VALUES ($1)`, ['rollback_row']);
        tx.afterCommit(() => {
          rollbackTrace.push('must-not-run');
        });
        throw new Error('FORCED_TX_FAILURE');
      }),
    ).rejects.toThrow('FORCED_TX_FAILURE');

    expect(rollbackTrace).toEqual([]);
    const rolledRes = await db.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM p0d_tx_probe WHERE tag = $1`,
      ['rollback_row'],
    );
    expect(Number(rolledRes.rows[0].cnt)).toBe(0);
  });

  test('2. afterCommit callback failure never falsely reports a committed transaction as rolled back and isolates sibling callbacks', async () => {
    const executed: string[] = [];
    const capturedErrors: AfterCommitErrorInfo[] = [];
    const prevHook = db.onAfterCommitError;
    db.onAfterCommitError = (info) => capturedErrors.push(info);

    try {
      const result = await db.transaction(async (tx) => {
        await tx.query(`INSERT INTO p0d_tx_probe (tag) VALUES ($1)`, ['commit_survives_cb_error']);
        tx.afterCommit(() => {
          executed.push('first-ok');
        });
        tx.afterCommit(async () => {
          executed.push('second-throws');
          throw new Error('SIDE_EFFECT_DOWNSTREAM_CRASH');
        });
        tx.afterCommit(() => {
          executed.push('third-still-runs');
        });
        return { ok: true, id: 'tx-survives' };
      });

      // Transaction resolved cleanly (did NOT falsely throw or imply rollback)
      expect(result).toEqual({ ok: true, id: 'tx-survives' });
      expect(executed).toEqual(['first-ok', 'second-throws', 'third-still-runs']);
      expect(capturedErrors).toHaveLength(1);
      expect(capturedErrors[0].callbackIndex).toBe(1);
      expect(capturedErrors[0].totalCallbacks).toBe(3);
      expect((capturedErrors[0].error as Error).message).toBe('SIDE_EFFECT_DOWNSTREAM_CRASH');

      // Row is durably committed in PostgreSQL
      const persisted = await db.query<{ cnt: string | number }>(
        `SELECT COUNT(*) AS cnt FROM p0d_tx_probe WHERE tag = $1`,
        ['commit_survives_cb_error'],
      );
      expect(Number(persisted.rows[0].cnt)).toBe(1);
    } finally {
      db.onAfterCommitError = prevHook;
    }
  });

  test('3. Nested transactions (SAVEPOINT) preserve commit ordering, discard rolled-back child callbacks, and discard all on outer rollback', async () => {
    // 3A. Nested commit -> callbacks defer until OUTERMOST commit in strict FIFO order
    const orderA: string[] = [];
    await db.transaction(async (outerTx) => {
      await outerTx.query(`INSERT INTO p0d_tx_probe (tag) VALUES ($1)`, ['nest_a_outer']);
      outerTx.afterCommit(() => {
        orderA.push('outer-1');
      });

      await db.transaction(async (innerTx) => {
        await innerTx.query(`INSERT INTO p0d_tx_probe (tag) VALUES ($1)`, ['nest_a_inner']);
        innerTx.afterCommit(() => {
          orderA.push('inner-1');
        });
        // db.afterCommit() inside nested tx also attaches to innermost active frame
        db.afterCommit(() => {
          orderA.push('inner-2');
        });
      });

      // Inner SAVEPOINT released, but outer has NOT committed yet -> ZERO callbacks may have executed
      expect(orderA).toEqual([]);
      outerTx.afterCommit(() => {
        orderA.push('outer-2');
      });
    });

    expect(orderA).toEqual(['outer-1', 'inner-1', 'inner-2', 'outer-2']);
    const countA = await db.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM p0d_tx_probe WHERE tag IN ('nest_a_outer', 'nest_a_inner')`,
    );
    expect(Number(countA.rows[0].cnt)).toBe(2);

    // 3B. Nested rollback caught by outer commit -> child SQL + child callbacks discarded, outer commits
    const orderB: string[] = [];
    await db.transaction(async (outerTx) => {
      await outerTx.query(`INSERT INTO p0d_tx_probe (tag) VALUES ($1)`, ['nest_b_outer']);
      outerTx.afterCommit(() => {
        orderB.push('outer-before');
      });

      try {
        await db.transaction(async (innerTx) => {
          await innerTx.query(`INSERT INTO p0d_tx_probe (tag) VALUES ($1)`, ['nest_b_inner_rolled_back']);
          innerTx.afterCommit(() => {
            orderB.push('inner-must-not-run');
          });
          throw new Error('CHILD_SAVEPOINT_ABORT');
        });
      } catch (err) {
        expect((err as Error).message).toBe('CHILD_SAVEPOINT_ABORT');
      }

      outerTx.afterCommit(() => {
        orderB.push('outer-after');
      });
    });

    expect(orderB).toEqual(['outer-before', 'outer-after']);
    const outerBRow = await db.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM p0d_tx_probe WHERE tag = 'nest_b_outer'`,
    );
    const innerBRow = await db.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM p0d_tx_probe WHERE tag = 'nest_b_inner_rolled_back'`,
    );
    expect(Number(outerBRow.rows[0].cnt)).toBe(1);
    expect(Number(innerBRow.rows[0].cnt)).toBe(0);

    // 3C. Nested commit promoted to outer, then outer rolls back -> ALL rows & ALL callbacks discarded
    const orderC: string[] = [];
    await expect(
      db.transaction(async (outerTx) => {
        await outerTx.query(`INSERT INTO p0d_tx_probe (tag) VALUES ($1)`, ['nest_c_outer']);
        outerTx.afterCommit(() => {
          orderC.push('outer-c');
        });
        await db.transaction(async (innerTx) => {
          await innerTx.query(`INSERT INTO p0d_tx_probe (tag) VALUES ($1)`, ['nest_c_inner']);
          innerTx.afterCommit(() => {
            orderC.push('inner-c');
          });
        });
        throw new Error('OUTER_ROLLBACK_ALL');
      }),
    ).rejects.toThrow('OUTER_ROLLBACK_ALL');

    expect(orderC).toEqual([]);
    const countC = await db.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM p0d_tx_probe WHERE tag IN ('nest_c_outer', 'nest_c_inner')`,
    );
    expect(Number(countC.rows[0].cnt)).toBe(0);
  });

  test('4. NotificationsService defers push & post-commit listeners strictly outside DB transactions (zero phantoms on rollback, resilient to listener errors)', async () => {
    const recipient = await createUser('p0d_ntf_recv', 'مستقبل إشعار', 'p0d_ntf_recv@yamna.ye');
    const actor = await createUser('p0d_ntf_act', 'مرسل إشعار', 'p0d_ntf_act@yamna.ye');

    await request(app.getHttpServer())
      .post('/api/v1/devices')
      .set('Authorization', `Bearer ${recipient.token}`)
      .send({ token: 'fcm_p0d_recipient_token_999', platform: 'android' })
      .expect(201);

    const observedEvents: CommittedNotificationEvent[] = [];
    const unsubscribe = notifications.registerPostCommitListener((ev) => {
      observedEvents.push(ev);
    });

    try {
      notifications.dispatchedPushLog.length = 0;

      // 4A. Emit inside a transaction that ROLLS BACK -> 0 DB rows, 0 pushes, 0 post-commit events
      await expect(
        db.transaction(async (tx) => {
          const id = await notifications.emit(
            {
              recipientUserId: recipient.id,
              actorUserId: actor.id,
              notificationType: NOTIFICATION_TYPES.COMMENT,
              category: 'comments',
              payload: { postId: '999999', marker: 'rolled-back' },
            },
            tx,
          );
          expect(id).toBeTruthy();
          // Must NOT dispatch while transaction is still open!
          expect(notifications.dispatchedPushLog).toHaveLength(0);
          expect(observedEvents).toHaveLength(0);
          throw new Error('ABORT_AFTER_EMIT');
        }),
      ).rejects.toThrow('ABORT_AFTER_EMIT');

      expect(notifications.dispatchedPushLog).toHaveLength(0);
      expect(observedEvents).toHaveLength(0);
      const inboxAfterRollback = await request(app.getHttpServer())
        .get('/api/v1/notifications')
        .set('Authorization', `Bearer ${recipient.token}`)
        .expect(200);
      expect(inboxAfterRollback.body.data).toHaveLength(0);

      // 4B. Real reaction endpoint with a failing listener -> HTTP 200, DB committed, push & healthy listener STILL run!
      const post = await request(app.getHttpServer())
        .post('/api/v1/posts')
        .set('Authorization', `Bearer ${recipient.token}`)
        .send({ bodyText: 'منشور اختبار ثبات المعاملات', audience: 'public' })
        .expect(201);

      const capturedErrors: AfterCommitErrorInfo[] = [];
      const prevErrorHook = db.onAfterCommitError;
      db.onAfterCommitError = (info) => capturedErrors.push(info);
      const unsubCrash = notifications.registerPostCommitListener(() => {
        throw new Error('EXTERNAL_WEBHOOK_FAILED');
      });

      try {
        await request(app.getHttpServer())
          .put('/api/v1/reactions')
          .set('Authorization', `Bearer ${actor.token}`)
          .send({ targetType: 'post', targetId: String(post.body.data.id), reactionType: 'like' })
          .expect(200);

        expect(capturedErrors).toHaveLength(1);
        expect((capturedErrors[0].error as Error).message).toBe('EXTERNAL_WEBHOOK_FAILED');
        expect(
          notifications.dispatchedPushLog.filter(
            (p) => p.userId === recipient.id && p.type === NOTIFICATION_TYPES.POST_REACTION,
          ),
        ).toHaveLength(1);
        expect(observedEvents.some((e) => e.notificationType === NOTIFICATION_TYPES.POST_REACTION)).toBe(true);

        const inboxAfterCommit = await request(app.getHttpServer())
          .get('/api/v1/notifications')
          .set('Authorization', `Bearer ${recipient.token}`)
          .expect(200);
        expect(inboxAfterCommit.body.data).toHaveLength(1);
      } finally {
        unsubCrash();
        db.onAfterCommitError = prevErrorHook;
      }
    } finally {
      unsubscribe();
    }
  });

  test('5. Authenticated HTTP Range video streaming (206/416, disk ReadStream, scoped stream tickets, live block & session revocation)', async () => {
    const owner = await createUser('p0d_vid_owner', 'صانع ريلز', 'p0d_vid_owner@yamna.ye');
    const friend = await createUser('p0d_vid_friend', 'صديق ريلز', 'p0d_vid_friend@yamna.ye');
    const stranger = await createUser('p0d_vid_stranger', 'غريب ريلز', 'p0d_vid_stranger@yamna.ye');
    await makeFriends(owner, friend);

    const sourceVideo = buildSizedSyntheticMp4(30, 65_536);
    const totalLength = sourceVideo.length;

    const up = await request(app.getHttpServer())
      .post('/api/v1/media/upload')
      .set('Authorization', `Bearer ${owner.token}`)
      .field('durationSeconds', '30')
      .attach('file', sourceVideo, { filename: 'stream_test.mp4', contentType: 'video/mp4' })
      .expect(201);
    const videoMediaId = String(up.body.data.id);

    // Upload a second media asset to verify strict cross-media ticket binding
    const up2 = await request(app.getHttpServer())
      .post('/api/v1/media/upload')
      .set('Authorization', `Bearer ${owner.token}`)
      .field('durationSeconds', '10')
      .attach('file', buildSizedSyntheticMp4(10, 4096), { filename: 'other.mp4', contentType: 'video/mp4' })
      .expect(201);
    const otherMediaId = String(up2.body.data.id);

    // Publish friends-only Reel attached to videoMediaId
    await request(app.getHttpServer())
      .post('/api/v1/reels')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        videoMediaId,
        caption: 'ريلز اختبار البث الجزئي',
        durationSeconds: 30,
        aspectRatio: '9:16',
        audience: 'friends',
        status: 'published',
      })
      .expect(201);

    // 5A. Unauthorized stranger CANNOT mint a stream ticket (404, no existence leak)
    await request(app.getHttpServer())
      .post(`/api/v1/media/${videoMediaId}/stream-ticket`)
      .set('Authorization', `Bearer ${stranger.token}`)
      .expect(404);

    // 5B. Missing ticket and general Bearer access JWT passed in ?ticket= MUST both be rejected (401)
    const missingTicket = await request(app.getHttpServer())
      .get(`/api/v1/media/${videoMediaId}/stream`)
      .expect(401);
    expect(missingTicket.body.error.code).toBe('AUTH_MISSING_STREAM_TICKET');

    const bearerAsTicket = await request(app.getHttpServer())
      .get(`/api/v1/media/${videoMediaId}/stream?ticket=${encodeURIComponent(friend.token)}`)
      .expect(401);
    expect(bearerAsTicket.body.error.code).toBe('AUTH_INVALID_STREAM_TICKET');

    // 5C. Authorized friend mints a short-lived scoped stream ticket
    const ticketRes = await request(app.getHttpServer())
      .post(`/api/v1/media/${videoMediaId}/stream-ticket`)
      .set('Authorization', `Bearer ${friend.token}`)
      .expect(200);
    const { ticket, streamUrl } = ticketRes.body.data as {
      ticket: string;
      streamUrl: string;
      ttlSeconds: number;
      mimeType: string;
      fileSizeBytes: number;
    };
    expect(ticket).toBeTruthy();
    expect(streamUrl).toContain(`/api/v1/media/${videoMediaId}/stream?ticket=`);
    expect(ticketRes.body.data.mimeType).toBe('video/mp4');
    expect(ticketRes.body.data.fileSizeBytes).toBe(totalLength);

    // Verify stream ticket CANNOT be used as a general Bearer access token
    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${ticket}`)
      .expect(401);

    // Verify stream ticket CANNOT be replayed on a different mediaId
    const crossMedia = await request(app.getHttpServer())
      .get(`/api/v1/media/${otherMediaId}/stream?ticket=${encodeURIComponent(ticket)}`)
      .expect(401);
    expect(crossMedia.body.error.code).toBe('AUTH_INVALID_STREAM_TICKET');

    // 5D. True disk byte-range streaming (never calls full-file getObject) + security & cache headers
    const getObjectSpy = jest.spyOn(storage, 'getObject');
    const createReadStreamSpy = jest.spyOn(storage, 'createReadStream');

    try {
      // Explicit range bytes=0-1023 (NO Authorization header — native <video src> flow)
      const chunk1 = await request(app.getHttpServer())
        .get(streamUrl)
        .set('Range', 'bytes=0-1023')
        .buffer(true)
        .expect(206);
      expect(chunk1.headers['content-type']).toBe('video/mp4');
      expect(chunk1.headers['accept-ranges']).toBe('bytes');
      expect(chunk1.headers['content-range']).toBe(`bytes 0-1023/${totalLength}`);
      expect(chunk1.headers['content-length']).toBe('1024');
      expect(chunk1.headers['x-content-type-options']).toBe('nosniff');
      expect(chunk1.headers['cache-control']).toBe('private, no-store');
      expect(chunk1.headers['referrer-policy']).toBe('no-referrer');
      expect(chunk1.headers['cross-origin-resource-policy']).toBe('cross-origin');
      expect(Buffer.compare(chunk1.body as Buffer, sourceVideo.subarray(0, 1024))).toBe(0);

      // Proves backend streamed ONLY bytes 0..1023 from disk without reading full file into Buffer
      expect(getObjectSpy).not.toHaveBeenCalled();
      expect(createReadStreamSpy).toHaveBeenCalledWith(expect.any(String), { start: 0, end: 1023 });

      // Open-ended range bytes=4096-
      const chunk2 = await request(app.getHttpServer())
        .get(streamUrl)
        .set('Range', 'bytes=4096-')
        .buffer(true)
        .expect(206);
      expect(chunk2.headers['content-range']).toBe(`bytes 4096-${totalLength - 1}/${totalLength}`);
      expect((chunk2.body as Buffer).length).toBe(totalLength - 4096);
      expect(Buffer.compare(chunk2.body as Buffer, sourceVideo.subarray(4096))).toBe(0);

      // Suffix range bytes=-512 (last 512 bytes per RFC 9110)
      const chunkSuffix = await request(app.getHttpServer())
        .get(streamUrl)
        .set('Range', 'bytes=-512')
        .buffer(true)
        .expect(206);
      expect(chunkSuffix.headers['content-range']).toBe(
        `bytes ${totalLength - 512}-${totalLength - 1}/${totalLength}`,
      );
      expect(Buffer.compare(chunkSuffix.body as Buffer, sourceVideo.subarray(totalLength - 512))).toBe(0);

      // HEAD probe returns headers without body
      const headRes = await request(app.getHttpServer()).head(streamUrl).expect(200);
      expect(headRes.headers['accept-ranges']).toBe('bytes');
      expect(headRes.headers['content-length']).toBe(String(totalLength));

      // Unsatisfiable & malformed Range headers -> HTTP 416 with Content-Range: bytes */total
      for (const badRange of [
        `bytes=${totalLength}-`,
        'bytes=500-100',
        'bytes=-0',
        'bytes=-',
        'bytes=0-10, 20-30',
        'items=0-10',
      ]) {
        const res416 = await request(app.getHttpServer())
          .get(streamUrl)
          .set('Range', badRange)
          .expect(416);
        expect(res416.headers['content-range']).toBe(`bytes */${totalLength}`);
      }
    } finally {
      getObjectSpy.mockRestore();
      createReadStreamSpy.mockRestore();
    }

    // 5E. Expired stream ticket is immediately rejected
    const expiredTicket = cryptoService.signMediaStreamTicket(
      { mid: videoMediaId, sub: friend.id, sid: friend.sessionId, ver: 1 },
      -5,
    );
    const expRes = await request(app.getHttpServer())
      .get(`/api/v1/media/${videoMediaId}/stream?ticket=${encodeURIComponent(expiredTicket)}`)
      .expect(401);
    expect(expRes.body.error.code).toBe('AUTH_INVALID_STREAM_TICKET');

    // 5F. Live ReBAC revocation: owner blocks friend -> previously valid ticket IMMEDIATELY returns 404!
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${friend.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(201);

    await request(app.getHttpServer())
      .get(streamUrl)
      .set('Range', 'bytes=0-127')
      .expect(404);

    // 5G. Live session revocation: owner logs out -> owner's previously valid ticket IMMEDIATELY returns 401!
    const ownerTicketRes = await request(app.getHttpServer())
      .post(`/api/v1/media/${videoMediaId}/stream-ticket`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    const ownerStreamUrl = ownerTicketRes.body.data.streamUrl as string;

    await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ allSessions: false })
      .expect(200);

    const revokedStreamRes = await request(app.getHttpServer())
      .get(ownerStreamUrl)
      .set('Range', 'bytes=0-127')
      .expect(401);
    expect(revokedStreamRes.body.error.code).toBe('AUTH_SESSION_REVOKED');
  });
});
