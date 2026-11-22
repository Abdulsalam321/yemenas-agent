import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';

describe('Phase P0-A — JWT Refresh Concurrency, Rotation & Reuse Security Suite', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let channels: NotificationChannelService;

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      databaseDriver: 'pglite',
      pgliteDataDir: 'memory://',
      accessTokenTtlSeconds: 2, // Short TTL for real JWT expiry while avoiding 1s Argon2 boundary flake
      authVerificationMode: 'email_or_phone',
      exposeDevVerificationTokens: false,
    });
    app = created.app;
    db = app.get(DatabaseService);
    channels = app.get(NotificationChannelService);
  });

  afterAll(async () => {
    await app.close();
  });

  async function registerAndLogin(idx: number) {
    const email = `p0a_user_${idx}@yamna.ye`;
    const username = `p0a_user_${idx}`;
    const password = `YamnaLock#${idx}926!`;

    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: `P0A User ${idx}`,
        username,
        email,
        password,
        birthDate: '1997-04-12',
        acceptRules: true,
      })
      .expect(201);

    const verMsg = channels.getLatestEmail(email, 'email_verify');
    expect(verMsg).toBeDefined();

    await request(app.getHttpServer())
      .post('/api/v1/auth/verify/email/confirm')
      .send({ email, token: verMsg!.token })
      .expect(200);

    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password })
      .expect(200);

    return {
      email,
      username,
      password,
      userId: String(loginRes.body.data.user.id),
      accessToken: loginRes.body.data.accessToken as string,
      refreshToken: loginRes.body.data.refreshToken as string,
      sessionId: String(loginRes.body.data.sessionId),
    };
  }

  test('1. Atomic locked refresh: two concurrent duplicate POST /auth/refresh calls deterministically yield 1x 200 and 1x 401 TOKEN_REUSE_DETECTED + family revocation', async () => {
    const user = await registerAndLogin(1);

    const [r1, r2] = await Promise.all([
      request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: user.refreshToken }),
      request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: user.refreshToken }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 401]);

    const winner = r1.status === 200 ? r1 : r2;
    const loser = r1.status === 401 ? r1 : r2;
    expect(loser.body.error.code).toBe('TOKEN_REUSE_DETECTED');

    const auditAfterConcurrent = await db.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM audit_logs WHERE actor_user_id = $1 AND action_code = 'TOKEN_REUSE_DETECTED'`,
      [user.userId],
    );
    expect(Number(auditAfterConcurrent.rows[0].cnt)).toBe(1);

    // Family MUST be revoked and security_version bumped so winner's rotated tokens are also invalidated
    const winnerReplay = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: winner.body.data.refreshToken })
      .expect(401);
    expect(winnerReplay.body.error.code).toBe('TOKEN_REUSE_DETECTED');

    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${winner.body.data.accessToken}`)
      .expect(401);
  });

  test('2. Real expired JWT (2s TTL): five simultaneous 401 requests coalesced by single-flight refresh trigger EXACTLY ONE POST /auth/refresh and all 5 succeed', async () => {
    const user = await registerAndLogin(2);

    // Wait for real HS256 JWT exp (2s TTL) to expire
    await new Promise((resolve) => setTimeout(resolve, 2250));

    let currentAccess = user.accessToken;
    let currentRefresh = user.refreshToken;
    let refreshCallCount = 0;
    let inFlight: Promise<string> | null = null;

    const singleFlightRefresh = async (failedToken: string): Promise<string> => {
      if (currentAccess !== failedToken) return currentAccess;
      if (inFlight) return inFlight;

      inFlight = (async () => {
        refreshCallCount += 1;
        const rot = await request(app.getHttpServer())
          .post('/api/v1/auth/refresh')
          .send({ refreshToken: currentRefresh })
          .expect(200);
        currentAccess = rot.body.data.accessToken as string;
        currentRefresh = rot.body.data.refreshToken as string;
        return currentAccess;
      })().finally(() => {
        inFlight = null;
      });
      return inFlight;
    };

    const callWithSingleFlightRetry = async (path: string) => {
      const usedToken = currentAccess;
      const first = await request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${usedToken}`);
      expect(first.status).toBe(401);
      expect(first.body.error.code).toBe('AUTH_INVALID_TOKEN');

      const fresh = await singleFlightRefresh(usedToken);
      const retry = await request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${fresh}`);
      return retry;
    };

    const endpoints = [
      '/api/v1/auth/me',
      '/api/v1/auth/sessions',
      '/api/v1/notifications',
      '/api/v1/feed',
      '/api/v1/privacy',
    ];
    const responses = await Promise.all(endpoints.map((ep) => callWithSingleFlightRetry(ep)));

    for (const res of responses) {
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
    }
    expect(refreshCallCount).toBe(1);
    expect(currentAccess).not.toBe(user.accessToken);
    expect(currentRefresh).not.toBe(user.refreshToken);

    // Verify zero TOKEN_REUSE_DETECTED events and clean rotation linkage in PostgreSQL
    const reuseAudit = await db.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM audit_logs WHERE actor_user_id = $1 AND action_code = 'TOKEN_REUSE_DETECTED'`,
      [user.userId],
    );
    expect(Number(reuseAudit.rows[0].cnt)).toBe(0);

    const oldSess = await db.query<{ revoke_reason: string | null; replaced_by_session_id: string | number | null }>(
      `SELECT revoke_reason, replaced_by_session_id FROM user_sessions WHERE id = $1`,
      [user.sessionId],
    );
    expect(oldSess.rows[0].revoke_reason).toBe('rotated');
    expect(oldSess.rows[0].replaced_by_session_id).not.toBeNull();
  });

  test('3. Expired refresh token returns 401 AUTH_REFRESH_EXPIRED, marks session expired, and does NOT bump security_version', async () => {
    const user = await registerAndLogin(3);

    const beforeVer = await db.query<{ security_version: number }>(
      `SELECT security_version FROM users WHERE id = $1`,
      [user.userId],
    );

    // Force session expiration in DB
    await db.query(`UPDATE user_sessions SET expires_at = NOW() - INTERVAL '5 minutes' WHERE id = $1`, [
      user.sessionId,
    ]);

    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: user.refreshToken })
      .expect(401);
    expect(res.body.error.code).toBe('AUTH_REFRESH_EXPIRED');

    const sessRow = await db.query<{ revoke_reason: string | null }>(
      `SELECT revoke_reason FROM user_sessions WHERE id = $1`,
      [user.sessionId],
    );
    expect(sessRow.rows[0].revoke_reason).toBe('expired');

    const afterVer = await db.query<{ security_version: number }>(
      `SELECT security_version FROM users WHERE id = $1`,
      [user.userId],
    );
    expect(afterVer.rows[0].security_version).toBe(beforeVer.rows[0].security_version);
  });

  test('4. Revoked session & password change yield AUTH_SESSION_REVOKED / AUTH_SESSION_INVALIDATED while preserving new session', async () => {
    const user = await registerAndLogin(4);

    // Open a second device session
    const secondLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: user.email, password: user.password })
      .expect(200);
    const secondAccess = secondLogin.body.data.accessToken as string;
    const secondSessionId = String(secondLogin.body.data.sessionId);

    // Revoke second session from first session
    await request(app.getHttpServer())
      .delete(`/api/v1/auth/sessions/${secondSessionId}`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);

    // Second session's access token must now return AUTH_SESSION_REVOKED (and first session stays active!)
    const revokedRes = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${secondAccess}`)
      .expect(401);
    expect(revokedRes.body.error.code).toBe('AUTH_SESSION_REVOKED');

    // Change password from first session -> bumps security_version & issues fresh token pair
    const pwdRes = await request(app.getHttpServer())
      .post('/api/v1/auth/password/change')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ currentPassword: user.password, newPassword: 'NewYamnaVault#2026!' })
      .expect(200);

    // Old first-session access token immediately returns AUTH_SESSION_INVALIDATED
    const invRes = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(401);
    expect(invRes.body.error.code).toBe('AUTH_SESSION_INVALIDATED');

    // Fresh access token from password change succeeds
    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${pwdRes.body.data.accessToken}`)
      .expect(200);
  });
});
