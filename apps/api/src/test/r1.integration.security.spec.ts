import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';
import { generateTotpCode } from '../kernel/totp';

describe('Release R1 — End-to-End API, Security & Negative Authorization Suite', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let channels: NotificationChannelService;

  const SUPER_EMAIL = 'root@yamna.ye';
  const SUPER_PASS = 'YamnaRoot#2026!';

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      pgliteDataDir: 'memory://',
      exposeDevVerificationTokens: false,
      bootstrapSuperAdmin: {
        email: SUPER_EMAIL,
        username: 'yamna_root',
        password: SUPER_PASS,
        fullName: 'مدير النظام الأعلى',
      },
    });
    app = created.app;
    db = app.get(DatabaseService);
    channels = app.get(NotificationChannelService);
  });

  afterAll(async () => {
    await app.close();
  });

  async function registerAndVerifyUser(opts: {
    fullName: string;
    username: string;
    email: string;
    phoneE164?: string;
    password: string;
    birthDate?: string;
  }) {
    const regRes = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: opts.fullName,
        username: opts.username,
        email: opts.email,
        ...(opts.phoneE164 ? { phoneE164: opts.phoneE164 } : {}),
        password: opts.password,
        birthDate: opts.birthDate ?? '1999-04-12',
        preferredLanguage: 'ar',
        acceptRules: true,
      })
      .expect(201);

    const emailMsg = channels.getLatestEmail(opts.email, 'email_verify');
    expect(emailMsg).toBeDefined();

    await request(app.getHttpServer())
      .post('/api/v1/auth/verify/email/confirm')
      .send({ email: opts.email, token: emailMsg!.token })
      .expect(200);

    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: opts.email, password: opts.password })
      .expect(200);

    return {
      userId: regRes.body.data.user.id as string,
      accessToken: loginRes.body.data.accessToken as string,
      refreshToken: loginRes.body.data.refreshToken as string,
    };
  }

  test('1. Health check returns connected PostgreSQL + security headers + X-Request-Id', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.data.db).toBe('connected');
    expect(res.headers['x-request-id']).toBeDefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  test('2. Registration rejects under-18, missing acceptRules, and Mass Assignment fields', async () => {
    // Under 18
    const under18 = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'Minor User',
        username: 'minor_user',
        email: 'minor@yamna.ye',
        password: 'StrongPassword#2026',
        birthDate: '2012-01-01',
        acceptRules: true,
      })
      .expect(422);
    expect(under18.body.error.code).toBe('AGE_UNDER_18');

    // Mass Assignment attempt (strict schema rejects unknown privilege fields)
    const massAssign = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'Attacker User',
        username: 'attacker_mass',
        email: 'attacker@yamna.ye',
        password: 'StrongPassword#2026',
        birthDate: '1995-01-01',
        acceptRules: true,
        accountStatus: 'active',
        roles: ['SUPER_ADMIN'],
      })
      .expect(400);
    expect(massAssign.body.error.code).toBe('VALIDATION_ERROR');
    // Password containing username/email rejected (BR-AUTH-06)
    const weakPass = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'Weak Pass User',
        username: 'sanaa_dev',
        email: 'sanaa@yamna.ye',
        password: 'SanaaPassword#2026',
        birthDate: '1995-01-01',
        acceptRules: true,
      })
      .expect(400);
    expect(weakPass.body.error.code).toBe('VALIDATION_ERROR');
  });

  test('3. Registration hashes password with Argon2id & OTP with HMAC-SHA256, blocks unverified login, invalidates prior OTP, enforces 3/hr OTP quota', async () => {
    const phone = '+967771112233';
    const email = 'omar@yamna.ye';
    const pass = 'YemenSecure#9941';

    const reg = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName: 'عمر الأكوع',
        username: 'omar_ye',
        email,
        phoneE164: phone,
        password: pass,
        birthDate: '2000-03-10',
        preferredLanguage: 'ar',
        acceptRules: true,
      })
      .expect(201);

    expect(reg.body.data.user.accountStatus).toBe('pending_verification');
    expect(reg.body.data.user.passwordHash).toBeUndefined();
    expect(reg.body.data.devHints).toBeUndefined(); // Never exposed when disabled

    // Inspect DB directly: password must be Argon2id & OTP must NEVER be plaintext
    const otp1 = channels.getLatestSms(phone, 'phone_otp')!.code;
    expect(otp1).toMatch(/^\d{6}$/);

    const dbUser = await db.query<{ password_hash: string }>(`SELECT password_hash FROM users WHERE username = 'omar_ye'`);
    expect(dbUser.rows[0].password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);

    const dbToken = await db.query<{ token_hash: string }>(
      `SELECT token_hash FROM verification_tokens WHERE channel_target = $1 AND purpose = 'phone_otp'`,
      [phone],
    );
    expect(dbToken.rows[0].token_hash).not.toBe(otp1);
    expect(dbToken.rows[0].token_hash).toHaveLength(64);

    // Unverified user MUST NOT be able to login
    const unverifiedLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: pass })
      .expect(403);
    expect(unverifiedLogin.body.error.code).toBe('ACCOUNT_NOT_VERIFIED');

    // Request OTP #2 -> invalidates OTP #1 immediately (NFR-01)
    await request(app.getHttpServer()).post('/api/v1/auth/verify/phone/request').send({ phoneE164: phone }).expect(200);
    const otp2 = channels.getLatestSms(phone, 'phone_otp')!.code;

    // Trying invalidated otp1 must fail
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify/phone/confirm')
      .send({ phoneE164: phone, code: otp1 })
      .expect(401);

    // Request OTP #3 -> allowed (quota = 3/hr: reg #1 + req #2 + req #3)
    await request(app.getHttpServer()).post('/api/v1/auth/verify/phone/request').send({ phoneE164: phone }).expect(200);
    const otp3 = channels.getLatestSms(phone, 'phone_otp')!.code;

    // Request OTP #4 within same hour -> MUST return 429 with Retry-After (NFR-02)
    const rateRes = await request(app.getHttpServer())
      .post('/api/v1/auth/verify/phone/request')
      .send({ phoneE164: phone })
      .expect(429);
    expect(rateRes.body.error.code).toBe('OTP_RATE_LIMIT_EXCEEDED');
    expect(Number(rateRes.headers['retry-after'])).toBeGreaterThan(0);

    // Confirm valid latest OTP (#3) -> activates account!
    const confirm = await request(app.getHttpServer())
      .post('/api/v1/auth/verify/phone/confirm')
      .send({ phoneE164: phone, code: otp3 })
      .expect(200);
    expect(confirm.body.data.user.accountStatus).toBe('active');
    expect(confirm.body.data.user.phoneVerifiedAt).not.toBeNull();
    expect(otp2).toBeDefined();

    // Reusing the same OTP must fail
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify/phone/confirm')
      .send({ phoneE164: phone, code: otp3 })
      .expect(401);
  });

  test('4. Login rate-limiting locks temporarily after 5 failures without permanent account lock (NFR-02)', async () => {
    const email = 'rate_target@yamna.ye';
    await registerAndVerifyUser({
      fullName: 'Rate Target',
      username: 'rate_target',
      email,
      password: 'ValidPassword#2026',
    });

    for (let i = 0; i < 5; i++) {
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', '198.51.100.10')
        .send({ identifier: email, password: 'WrongPassword#999' })
        .expect(401);
    }

    // 6th attempt must be rejected with 429 AUTH_RATE_LIMITED
    const locked = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('X-Forwarded-For', '198.51.100.10')
      .send({ identifier: email, password: 'ValidPassword#2026' })
      .expect(429);
    expect(locked.body.error.code).toBe('AUTH_RATE_LIMITED');
    expect(locked.body.error.retryAfterSeconds).toBeGreaterThanOrEqual(890);

    // Account itself MUST remain active (no permanent lockout DoS!)
    const dbStatus = await db.query<{ account_status: string }>(`SELECT account_status FROM users WHERE email = $1`, [
      email,
    ]);
    expect(dbStatus.rows[0].account_status).toBe('active');
  });

  test('5. Refresh Token Rotation works and Replay Reuse Detection revokes entire family + active access tokens', async () => {
    const user = await registerAndVerifyUser({
      fullName: 'Session User',
      username: 'session_user',
      email: 'session@yamna.ye',
      password: 'AdenVault#7721',
    });

    // Rotate refreshToken #1 -> #2
    const rot = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: user.refreshToken })
      .expect(200);

    const refresh2 = rot.body.data.refreshToken as string;
    const access2 = rot.body.data.accessToken as string;
    expect(refresh2).not.toBe(user.refreshToken);

    // New access token works
    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${access2}`)
      .expect(200);

    // Replay OLD refreshToken #1 -> MUST trigger TOKEN_REUSE_DETECTED!
    const replay = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: user.refreshToken })
      .expect(401);
    expect(replay.body.error.code).toBe('TOKEN_REUSE_DETECTED');

    // Now BOTH refresh2 AND access2 MUST be immediately revoked!
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: refresh2 })
      .expect(401);

    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${access2}`)
      .expect(401);
  });

  test('6. Optional 2FA (TOTP AES-256-GCM + one-time recovery codes) full lifecycle', async () => {
    const email = 'twofa@yamna.ye';
    const pass = 'TaizShield#8832';
    const u = await registerAndVerifyUser({
      fullName: 'Two Factor User',
      username: 'twofa_user',
      email,
      password: pass,
    });

    // Setup 2FA
    const setup = await request(app.getHttpServer())
      .post('/api/v1/auth/2fa/setup')
      .set('Authorization', `Bearer ${u.accessToken}`)
      .expect(200);
    const manualKey = setup.body.data.manualKey as string;
    expect(setup.body.data.otpauthUrl).toContain('otpauth://totp/');

    // Verify secret is encrypted at rest in DB (NOT plaintext)
    const db2fa = await db.query<{ secret_encrypted: string }>(
      `SELECT secret_encrypted FROM two_factor_settings WHERE user_id = $1`,
      [u.userId],
    );
    expect(db2fa.rows[0].secret_encrypted).not.toContain(manualKey);

    // Enable 2FA with valid TOTP
    const code = generateTotpCode(manualKey);
    const enabled = await request(app.getHttpServer())
      .post('/api/v1/auth/2fa/enable')
      .set('Authorization', `Bearer ${u.accessToken}`)
      .send({ totpCode: code })
      .expect(200);
    const recoveryCodes = enabled.body.data.recoveryCodes as string[];
    expect(recoveryCodes).toHaveLength(8);

    // Login without 2FA returns requiresTwoFactor: true and NO tokens
    const challenge = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: pass })
      .expect(200);
    expect(challenge.body.data.requiresTwoFactor).toBe(true);
    expect(challenge.body.data.accessToken).toBeUndefined();

    // Login with valid TOTP succeeds
    const totpLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: pass, totpCode: generateTotpCode(manualKey) })
      .expect(200);
    expect(totpLogin.body.data.accessToken).toBeDefined();

    // Login with one-time recovery code succeeds ONCE
    const recLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: pass, recoveryCode: recoveryCodes[0] })
      .expect(200);
    expect(recLogin.body.data.accessToken).toBeDefined();

    // Replaying same recovery code MUST fail
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: pass, recoveryCode: recoveryCodes[0] })
      .expect(401);

    // Disable 2FA
    await request(app.getHttpServer())
      .post('/api/v1/auth/2fa/disable')
      .set('Authorization', `Bearer ${recLogin.body.data.accessToken}`)
      .send({ currentPassword: pass, totpCode: generateTotpCode(manualKey) })
      .expect(200);
  });

  test('7. Password reset ONLY sends via verified channel and revokes all active sessions (FR-04)', async () => {
    const email = 'reset@yamna.ye';
    const unverifiedPhone = '+967779998877';
    const oldPass = 'OldStrongPass#2026';
    const newPass = 'NewStrongPass#2026';

    const u = await registerAndVerifyUser({
      fullName: 'Reset User',
      username: 'reset_user',
      email,
      phoneE164: unverifiedPhone,
      password: oldPass,
    });

    channels.clearCaptured();

    // Attempt password reset via UNVERIFIED phone -> uniform 200 but NO SMS dispatched!
    await request(app.getHttpServer())
      .post('/api/v1/auth/password/forgot')
      .send({ channel: 'phone', target: unverifiedPhone })
      .expect(200);
    expect(channels.getLatestSms(unverifiedPhone, 'password_reset')).toBeUndefined();

    // Request reset via VERIFIED email -> dispatches token
    await request(app.getHttpServer())
      .post('/api/v1/auth/password/forgot')
      .send({ channel: 'email', target: email })
      .expect(200);
    const resetMsg = channels.getLatestEmail(email, 'password_reset');
    expect(resetMsg).toBeDefined();

    // Confirm password reset
    await request(app.getHttpServer())
      .post('/api/v1/auth/password/reset')
      .send({ channel: 'email', target: email, token: resetMsg!.token, newPassword: newPass })
      .expect(200);

    // Previous access token MUST be immediately invalidated (security_version bumped)
    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${u.accessToken}`)
      .expect(401);

    // Old password fails, new password works
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: oldPass })
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: newPass })
      .expect(200);
  });

  test('8. RBAC Privilege Boundaries, Negative AuthZ Matrix, Last Super Admin Guard & Audit Trail', async () => {
    // Login as bootstrapped SUPER_ADMIN
    const superLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: SUPER_EMAIL, password: SUPER_PASS })
      .expect(200);
    const superToken = superLogin.body.data.accessToken as string;
    const superId = superLogin.body.data.user.id as string;

    // Create 3 regular users: userA (will become ADMIN), userB (will become MODERATOR), userC (stays regular)
    const userA = await registerAndVerifyUser({
      fullName: 'User Admin',
      username: 'user_admin_a',
      email: 'admin_a@yamna.ye',
      password: 'UserAdmin#2026',
    });
    const userB = await registerAndVerifyUser({
      fullName: 'User Mod',
      username: 'user_mod_b',
      email: 'mod_b@yamna.ye',
      password: 'UserModB#2026',
    });
    const userC = await registerAndVerifyUser({
      fullName: 'Regular User',
      username: 'user_reg_c',
      email: 'reg_c@yamna.ye',
      password: 'UserRegC#2026',
    });

    // NEGATIVE: Unauthenticated -> 401
    await request(app.getHttpServer()).get('/api/v1/admin/audit-logs').expect(401);
    await request(app.getHttpServer()).get('/api/v1/admin/roles').expect(401);

    // NEGATIVE: Regular user -> 403 on all admin routes
    await request(app.getHttpServer())
      .get('/api/v1/admin/audit-logs')
      .set('Authorization', `Bearer ${userC.accessToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .post(`/api/v1/admin/users/${userC.userId}/roles`)
      .set('Authorization', `Bearer ${userC.accessToken}`)
      .send({ roleCode: 'MODERATOR' })
      .expect(403);

    // SUPER_ADMIN assigns ADMIN to userA
    await request(app.getHttpServer())
      .post(`/api/v1/admin/users/${userA.userId}/roles`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ roleCode: 'ADMIN', reason: 'Promote platform admin' })
      .expect(201);

    // ADMIN CAN assign MODERATOR to userB
    await request(app.getHttpServer())
      .post(`/api/v1/admin/users/${userB.userId}/roles`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ roleCode: 'MODERATOR', reason: 'Assign content moderator' })
      .expect(201);

    // NEGATIVE: ADMIN CANNOT escalate someone to ADMIN or SUPER_ADMIN!
    const escalate = await request(app.getHttpServer())
      .post(`/api/v1/admin/users/${userC.userId}/roles`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ roleCode: 'ADMIN' })
      .expect(403);
    expect(escalate.body.error.code).toBe('ROLE_ASSIGN_ADMIN_FORBIDDEN');

    // NEGATIVE: MODERATOR CANNOT read audit logs or manage users/roles
    await request(app.getHttpServer())
      .get('/api/v1/admin/audit-logs')
      .set('Authorization', `Bearer ${userB.accessToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${userB.accessToken}`)
      .expect(403);

    // NEGATIVE: Cannot revoke the LAST active SUPER_ADMIN
    const lastSuper = await request(app.getHttpServer())
      .delete(`/api/v1/admin/users/${superId}/roles/SUPER_ADMIN`)
      .set('Authorization', `Bearer ${superToken}`)
      .expect(409);
    expect(lastSuper.body.error.code).toBe('LAST_SUPER_ADMIN_PROTECTED');

    // NEGATIVE: Last active SUPER_ADMIN cannot deactivate or schedule deletion either
    const lastDeact = await request(app.getHttpServer())
      .post('/api/v1/users/me/deactivate')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ currentPassword: SUPER_PASS })
      .expect(409);
    expect(lastDeact.body.error.code).toBe('LAST_SUPER_ADMIN_PROTECTED');

    // SUPER_ADMIN reads immutable audit logs and sees ROLE_ASSIGNED entries
    const logsRes = await request(app.getHttpServer())
      .get('/api/v1/admin/audit-logs?actionCode=ROLE_ASSIGNED')
      .set('Authorization', `Bearer ${superToken}`)
      .expect(200);
    expect(logsRes.body.data.length).toBeGreaterThanOrEqual(2);
    expect(logsRes.body.data[0].beforeData).toBeDefined();
    expect(logsRes.body.data[0].afterData).toBeDefined();
  });

  test('9. Account Lifecycle: Deactivation -> Auto-Reactivation, Scheduled Deletion -> Anonymization preserves Audit Trail (FR-07 + NFR-13)', async () => {
    const email = 'lifecycle@yamna.ye';
    const pass = 'DhamarGuard#5519';
    const u = await registerAndVerifyUser({
      fullName: 'Lifecycle User',
      username: 'lifecycle_u',
      email,
      password: pass,
    });

    // Deactivate
    await request(app.getHttpServer())
      .post('/api/v1/users/me/deactivate')
      .set('Authorization', `Bearer ${u.accessToken}`)
      .send({ currentPassword: pass })
      .expect(200);

    // Old token immediately rejected
    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${u.accessToken}`)
      .expect(401);

    // Logging in reactivates account automatically
    const reactivated = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: pass })
      .expect(200);
    expect(reactivated.body.data.user.accountStatus).toBe('active');
    const token2 = reactivated.body.data.accessToken as string;

    // Schedule permanent deletion (14-day grace)
    const sched = await request(app.getHttpServer())
      .post('/api/v1/users/me/delete-request')
      .set('Authorization', `Bearer ${token2}`)
      .send({ currentPassword: pass })
      .expect(200);
    expect(sched.body.data.accountStatus).toBe('deletion_scheduled');
    expect(sched.body.data.graceDays).toBe(14);

    // Cancel deletion
    const cancelled = await request(app.getHttpServer())
      .post('/api/v1/users/me/delete-cancel')
      .set('Authorization', `Bearer ${token2}`)
      .expect(200);
    expect(cancelled.body.data.accountStatus).toBe('active');

    // Re-schedule permanent deletion and let SUPER_ADMIN execute anonymization
    await request(app.getHttpServer())
      .post('/api/v1/users/me/delete-request')
      .set('Authorization', `Bearer ${token2}`)
      .send({ currentPassword: pass })
      .expect(200);

    const superLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: SUPER_EMAIL, password: SUPER_PASS })
      .expect(200);

    const anon = await request(app.getHttpServer())
      .post(`/api/v1/admin/users/${u.userId}/execute-anonymization`)
      .set('Authorization', `Bearer ${superLogin.body.data.accessToken}`)
      .expect(200);
    expect(anon.body.data.accountStatus).toBe('deleted_anonymized');

    // Verify PII scrubbed in DB while audit logs remain 100% intact
    const dbRow = await db.query<{ email: string | null; phone_e164: string | null; birth_date: string | null; username: string }>(
      `SELECT email, phone_e164, birth_date, username FROM users WHERE id = $1`,
      [u.userId],
    );
    expect(dbRow.rows[0].email).toBeNull();
    expect(dbRow.rows[0].phone_e164).toBeNull();
    expect(dbRow.rows[0].birth_date).toBeNull();
    expect(dbRow.rows[0].username).toBe(`deleted_user_${u.userId}`);

    const auditCount = await db.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM audit_logs WHERE target_id = $1`,
      [u.userId],
    );
    expect(Number(auditCount.rows[0].cnt)).toBeGreaterThanOrEqual(4);
  });
});
