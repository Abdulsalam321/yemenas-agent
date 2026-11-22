import { ArgumentsHost, CallHandler, ExecutionContext, HttpException, HttpStatus, INestApplication } from '@nestjs/common';
import fs from 'fs';
import path from 'path';
import { firstValueFrom, of } from 'rxjs';
import request from 'supertest';
import { z } from 'zod';
import {
  LEGACY_NOTIFICATION_TYPE_ALIASES,
  NOTIFICATION_TYPES as SHARED_NOTIFICATION_TYPES,
  normalizeNotificationType,
  REALTIME_EVENT_TYPES,
  REALTIME_PROTOCOL_VERSION,
  YAMNA_TOKENS,
} from '@yamna/shared';
import { createYamnaApp } from '../app.factory';
import { CryptoService } from '../kernel/crypto.service';
import { DatabaseService } from '../kernel/database.service';
import { AppError, Errors, GlobalExceptionFilter } from '../kernel/errors';
import { NotificationChannelService } from '../kernel/messaging.adapters';
import { ResponseEnvelopeInterceptor, withMeta } from '../kernel/request-context';
import { SessionAuthenticatorService } from '../modules/authorization/session-authenticator.service';
import { NOTIFICATION_TYPES as API_NOTIFICATION_TYPES } from '../modules/notifications/notification-types';

describe('Phase P0-C — Shared Workspace, Non-HTTP Context Safety & Centralized SessionAuthenticatorService', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let crypto: CryptoService;
  let channels: NotificationChannelService;
  let sessionAuth: SessionAuthenticatorService;

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      databaseDriver: 'pglite',
      pgliteDataDir: 'memory://',
      accessTokenTtlSeconds: 60,
      authVerificationMode: 'email_or_phone',
      exposeDevVerificationTokens: false,
    });
    app = created.app;
    db = app.get(DatabaseService);
    crypto = app.get(CryptoService);
    channels = app.get(NotificationChannelService);
    sessionAuth = app.get(SessionAuthenticatorService);
  });

  afterAll(async () => {
    await app.close();
  });

  async function createAuthenticatedUser(suffix: string) {
    const email = `p0c_${suffix}@yamna.ye`;
    const username = `p0c_${suffix}`;
    const password = `YamnaP0C#${suffix}2026!`;

    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ fullName: `P0C User ${suffix}`, username, email, password, birthDate: '1996-03-20', acceptRules: true })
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
      userId: String(login.body.data.user.id),
      sessionId: String(login.body.data.sessionId),
      accessToken: login.body.data.accessToken as string,
      refreshToken: login.body.data.refreshToken as string,
      email,
      password,
    };
  }

  test('1. @yamna/shared resolves cleanly across API runtime, matches API re-exports, and stale src JS artifacts are gone', () => {
    expect(API_NOTIFICATION_TYPES).toBe(SHARED_NOTIFICATION_TYPES);
    expect(SHARED_NOTIFICATION_TYPES.POST_REACTION).toBe('post_reaction');
    expect(normalizeNotificationType('post_commented')).toBe(SHARED_NOTIFICATION_TYPES.COMMENT);
    expect(LEGACY_NOTIFICATION_TYPE_ALIASES.friend_request_received).toBe(SHARED_NOTIFICATION_TYPES.FRIEND_REQUEST);
    expect(REALTIME_PROTOCOL_VERSION).toBe(1);
    expect(REALTIME_EVENT_TYPES.DM_CREATED).toBe('dm.created');
    expect(YAMNA_TOKENS.colors.primary).toBe('#B20D3A');

    const sharedSrcDir = path.resolve(__dirname, '../../../../packages/shared/src');
    expect(fs.existsSync(path.join(sharedSrcDir, 'index.js'))).toBe(false);
    expect(fs.existsSync(path.join(sharedSrcDir, 'index.js.map'))).toBe(false);
  });

  test('2. ResponseEnvelopeInterceptor preserves HTTP envelopes and passes non-HTTP (ws/rpc) contexts through untouched', async () => {
    const interceptor = new ResponseEnvelopeInterceptor();
    const rawPayload = { event: 'ping', seq: 42 };
    const next: CallHandler = { handle: () => of(rawPayload) };

    // HTTP context wraps in standard envelope
    const httpCtx = {
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => ({ ctx: { requestId: 'req_http_123' } }),
      }),
    } as unknown as ExecutionContext;
    const httpOut = await firstValueFrom(interceptor.intercept(httpCtx, next));
    expect(httpOut).toEqual({ ok: true, data: rawPayload, meta: { requestId: 'req_http_123' } });

    // HTTP context with withMeta merges metadata cleanly
    const metaOut = await firstValueFrom(
      interceptor.intercept(httpCtx, { handle: () => of(withMeta([1, 2], { hasMore: true })) }),
    );
    expect(metaOut).toEqual({ ok: true, data: [1, 2], meta: { requestId: 'req_http_123', hasMore: true } });

    // WS context MUST bypass switchToHttp and preserve raw payload
    const wsSwitchHttp = jest.fn(() => {
      throw new Error('switchToHttp must NOT be called for ws context');
    });
    const wsCtx = {
      getType: () => 'ws',
      switchToHttp: wsSwitchHttp,
    } as unknown as ExecutionContext;
    const wsOut = await firstValueFrom(interceptor.intercept(wsCtx, next));
    expect(wsOut).toBe(rawPayload);
    expect(wsSwitchHttp).not.toHaveBeenCalled();

    // RPC context MUST bypass switchToHttp and preserve raw payload
    const rpcCtx = {
      getType: () => 'rpc',
      switchToHttp: wsSwitchHttp,
    } as unknown as ExecutionContext;
    const rpcOut = await firstValueFrom(interceptor.intercept(rpcCtx, next));
    expect(rpcOut).toBe(rawPayload);
    expect(wsSwitchHttp).not.toHaveBeenCalled();
  });

  test('3. GlobalExceptionFilter preserves HTTP error contracts and handles non-HTTP (ws/rpc) contexts safely', () => {
    const filter = new GlobalExceptionFilter();

    // HTTP: AppError with Retry-After header
    const headers: Record<string, string> = {};
    let httpStatus = 0;
    let httpBody: unknown = null;
    const httpHost = {
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => ({ ctx: { requestId: 'req_err_1' } }),
        getResponse: () => ({
          setHeader: (k: string, v: string) => {
            headers[k] = v;
          },
          status: (s: number) => {
            httpStatus = s;
            return {
              json: (body: unknown) => {
                httpBody = body;
              },
            };
          },
        }),
      }),
    } as unknown as ArgumentsHost;

    filter.catch(Errors.rateLimited('RATE_LIM', 45, 'Slow down', 'تمهّل'), httpHost);
    expect(httpStatus).toBe(429);
    expect(headers['Retry-After']).toBe('45');
    expect(httpBody).toEqual({
      ok: false,
      error: {
        code: 'RATE_LIM',
        message: 'Slow down',
        messageAr: 'تمهّل',
        retryAfterSeconds: 45,
      },
      meta: { requestId: 'req_err_1' },
    });

    // HTTP: ZodError & HttpException & PG 23505
    const zodErr = z.object({ name: z.string().min(3) }).safeParse({ name: 'a' });
    expect(zodErr.success).toBe(false);
    if (!zodErr.success) {
      filter.catch(zodErr.error, httpHost);
      expect(httpStatus).toBe(400);
      expect((httpBody as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');
    }

    filter.catch(new HttpException('Not Acceptable', HttpStatus.NOT_ACCEPTABLE), httpHost);
    expect(httpStatus).toBe(406);
    expect((httpBody as { error: { code: string } }).error.code).toBe('HTTP_406');

    filter.catch({ code: '23505' }, httpHost);
    expect(httpStatus).toBe(409);
    expect((httpBody as { error: { code: string } }).error.code).toBe('CONFLICT_DUPLICATE');

    // WS context: emits structured bilingual error on 'exception' without calling switchToHttp
    const emitted: { event: string; payload: unknown }[] = [];
    const forbiddenHttpSwitch = jest.fn(() => {
      throw new Error('switchToHttp must NOT be called for ws context');
    });
    const wsHost = {
      getType: () => 'ws',
      switchToHttp: forbiddenHttpSwitch,
      switchToWs: () => ({
        getClient: () => ({
          emit: (event: string, payload: unknown) => emitted.push({ event, payload }),
        }),
      }),
    } as unknown as ArgumentsHost;

    filter.catch(Errors.forbidden('WS_ROOM_DENIED', 'Room denied.', 'الدخول مرفوض.'), wsHost);
    expect(forbiddenHttpSwitch).not.toHaveBeenCalled();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toEqual({
      event: 'exception',
      payload: {
        ok: false,
        error: { code: 'WS_ROOM_DENIED', message: 'Room denied.', messageAr: 'الدخول مرفوض.' },
      },
    });

    // WS context with unexpected raw error never leaks internal message or crashes
    filter.catch(new Error('secret db connection string'), wsHost);
    expect(emitted).toHaveLength(2);
    expect(emitted[1].payload).toEqual({
      ok: false,
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred.',
        messageAr: 'حدث خطأ غير متوقع في الخادم.',
      },
    });

    // WS context with client lacking emit() does not throw TypeError
    const wsNoEmitHost = {
      getType: () => 'ws',
      switchToHttp: forbiddenHttpSwitch,
      switchToWs: () => ({ getClient: () => ({}) }),
    } as unknown as ArgumentsHost;
    expect(() => filter.catch(Errors.unauthorized(), wsNoEmitHost)).not.toThrow();

    // RPC context rethrows cleanly without calling switchToHttp
    const rpcErr = Errors.notFound('Missing', 'غير موجود');
    const rpcHost = {
      getType: () => 'rpc',
      switchToHttp: forbiddenHttpSwitch,
    } as unknown as ArgumentsHost;
    expect(() => filter.catch(rpcErr, rpcHost)).toThrow(AppError);
    expect(forbiddenHttpSwitch).not.toHaveBeenCalled();
  });

  test('4. SessionAuthenticatorService.authenticateAccessToken enforces all JWT, session, security_version, restriction & status invariants identically to HTTP AuthGuard', async () => {
    const u = await createAuthenticatedUser('auth1');

    // Valid token succeeds directly and via HTTP AuthGuard
    const ctx = await sessionAuth.authenticateAccessToken(u.accessToken);
    expect(ctx.userId).toBe(u.userId);
    expect(ctx.sessionId).toBe(u.sessionId);
    expect(ctx.accountStatus).toBe('active');
    expect(Array.isArray(ctx.roles)).toBe(true);
    expect(Array.isArray(ctx.permissions)).toBe(true);

    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${u.accessToken}`)
      .expect(200);

    // Missing/empty token -> AUTH_MISSING_TOKEN
    await expect(sessionAuth.authenticateAccessToken('   ')).rejects.toMatchObject({
      statusCode: 401,
      code: 'AUTH_MISSING_TOKEN',
    });

    // Invalid / tampered token -> AUTH_INVALID_TOKEN
    await expect(sessionAuth.authenticateAccessToken('not.a.valid.jwt')).rejects.toMatchObject({
      statusCode: 401,
      code: 'AUTH_INVALID_TOKEN',
    });

    // Valid signature for non-existent user -> AUTH_INVALID_TOKEN
    const ghostJwt = crypto.signAccessToken({ sub: '99999999', sid: u.sessionId, ver: 1 });
    await expect(sessionAuth.authenticateAccessToken(ghostJwt)).rejects.toMatchObject({
      statusCode: 401,
      code: 'AUTH_INVALID_TOKEN',
    });

    // Auto-clear expired temporary restriction
    await db.query(
      `UPDATE users SET account_status = 'restricted', restricted_until = NOW() - INTERVAL '1 minute' WHERE id = $1`,
      [u.userId],
    );
    const clearedCtx = await sessionAuth.authenticateAccessToken(u.accessToken);
    expect(clearedCtx.accountStatus).toBe('active');

    // Account status gates: suspended, deactivated, deleted_anonymized
    for (const [status, expectedCode] of [
      ['suspended', 'ACCOUNT_SUSPENDED'],
      ['deactivated', 'ACCOUNT_DEACTIVATED'],
      ['deleted_anonymized', 'ACCOUNT_DELETED'],
    ] as const) {
      await db.query(`UPDATE users SET account_status = $2 WHERE id = $1`, [u.userId, status]);
      await expect(sessionAuth.authenticateAccessToken(u.accessToken)).rejects.toMatchObject({
        statusCode: 403,
        code: expectedCode,
      });
      const httpRes = await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${u.accessToken}`)
        .expect(403);
      expect(httpRes.body.error.code).toBe(expectedCode);
    }
    await db.query(`UPDATE users SET account_status = 'active' WHERE id = $1`, [u.userId]);

    // Revoked session -> AUTH_SESSION_REVOKED
    await db.query(`UPDATE user_sessions SET revoked_at = NOW(), revoke_reason = 'test_revoke' WHERE id = $1`, [
      u.sessionId,
    ]);
    await expect(sessionAuth.authenticateAccessToken(u.accessToken)).rejects.toMatchObject({
      statusCode: 401,
      code: 'AUTH_SESSION_REVOKED',
    });
    const revHttp = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${u.accessToken}`)
      .expect(401);
    expect(revHttp.body.error.code).toBe('AUTH_SESSION_REVOKED');

    // Security version bump -> AUTH_SESSION_INVALIDATED
    await db.query(`UPDATE user_sessions SET revoked_at = NULL WHERE id = $1`, [u.sessionId]);
    await db.query(`UPDATE users SET security_version = security_version + 1 WHERE id = $1`, [u.userId]);
    await expect(sessionAuth.authenticateAccessToken(u.accessToken)).rejects.toMatchObject({
      statusCode: 401,
      code: 'AUTH_SESSION_INVALIDATED',
    });
    const invHttp = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${u.accessToken}`)
      .expect(401);
    expect(invHttp.body.error.code).toBe('AUTH_SESSION_INVALIDATED');
  });
});
