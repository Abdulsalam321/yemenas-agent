import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { isAtLeastAge } from '../../kernel/age';
import { AppConfig, VerificationMode } from '../../kernel/config';
import { APP_CONFIG, CryptoService } from '../../kernel/crypto.service';
import { DatabaseService, DbExecutor } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { NotificationChannelService } from '../../kernel/messaging.adapters';
import { RateLimitService } from '../../kernel/rate-limit.service';
import { AuthContext, RequestContext } from '../../kernel/request-context';
import { normalizeArabic } from '../../kernel/text';
import { buildOtpAuthUri, generateTotpSecret, verifyTotpCode } from '../../kernel/totp';
import { AuditService } from '../audit/audit.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { DomainEventBus } from '../realtime/domain-event-bus.service';

interface UserRow {
  id: string | number;
  full_name: string;
  username: string;
  email: string | null;
  phone_e164: string | null;
  password_hash: string;
  birth_date: string | Date | null;
  gender: string | null;
  bio: string | null;
  avatar_media_id?: string | number | null;
  cover_media_id?: string | number | null;
  city?: string | null;
  work_title?: string | null;
  website_url?: string | null;
  preferred_language: string;
  phone_verified_at: string | Date | null;
  email_verified_at: string | Date | null;
  account_visibility: string;
  account_status: string;
  restricted_until: string | Date | null;
  security_version: number;
  accepted_rules_version: string;
  last_login_at: string | Date | null;
  created_at: string | Date;
}

interface VerificationTokenRow {
  id: string | number;
  user_id: string | number;
  purpose: string;
  channel_target: string;
  token_hash: string;
  expires_at: string | Date;
  used_at: string | Date | null;
  invalidated_at: string | Date | null;
  attempts: number;
}

interface SessionRow {
  id: string | number;
  user_id: string | number;
  token_family_id: string;
  refresh_token_hash: string;
  user_agent: string | null;
  ip_address: string | null;
  expires_at: string | Date;
  revoked_at: string | Date | null;
  revoke_reason: string | null;
  created_at: string | Date;
}

const OTP_TTL_MS = 5 * 60_000; // 5 minutes (NFR-01)
const EMAIL_TOKEN_TTL_MS = 30 * 60_000; // 30 minutes
const RESET_TOKEN_TTL_MS = 15 * 60_000; // 15 minutes
const DELETION_GRACE_DAYS = 14;
const CURRENT_RULES_VERSION = '1.0';

function shouldActivateAccount(
  mode: VerificationMode,
  emailVerified: boolean,
  phoneVerified: boolean,
): boolean {
  if (mode === 'both') return emailVerified && phoneVerified;
  if (mode === 'phone_required') return phoneVerified;
  return emailVerified || phoneVerified;
}

@Injectable()
export class IdentityService implements OnModuleInit {
  private dummyPasswordHashPromise: Promise<string> | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(RateLimitService) private readonly rateLimiter: RateLimitService,
    @Inject(NotificationChannelService) private readonly channels: NotificationChannelService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
    @Inject(DomainEventBus) private readonly eventBus: DomainEventBus,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.bootstrapSuperAdminIfConfigured();
  }

  private getDummyPasswordHash(): Promise<string> {
    if (!this.dummyPasswordHashPromise) {
      this.dummyPasswordHashPromise = this.crypto.hashPassword('YamnaTimingProtection#2026');
    }
    return this.dummyPasswordHashPromise;
  }

  private formatDateOnly(val: string | Date | null): string | null {
    if (!val) return null;
    if (typeof val === 'string') return val.slice(0, 10);
    return val.toISOString().slice(0, 10);
  }

  private async toSafeUserDto(user: UserRow, tx?: DbExecutor) {
    const exec = tx ?? this.db;
    const { roles, permissions } = await this.authz.getUserRolesAndPermissions(String(user.id), exec);
    const twoFaRes = await exec.query<{ is_enabled: boolean }>(
      `SELECT is_enabled FROM two_factor_settings WHERE user_id = $1`,
      [user.id],
    );
    const twoFactorEnabled = twoFaRes.rows.length > 0 && Boolean(twoFaRes.rows[0].is_enabled);

    return {
      id: String(user.id),
      fullName: user.full_name,
      username: user.username,
      email: user.email,
      phoneE164: user.phone_e164,
      birthDate: this.formatDateOnly(user.birth_date),
      gender: user.gender,
      bio: user.bio,
      avatarMediaId: user.avatar_media_id !== null && user.avatar_media_id !== undefined ? String(user.avatar_media_id) : null,
      coverMediaId: user.cover_media_id !== null && user.cover_media_id !== undefined ? String(user.cover_media_id) : null,
      city: user.city ?? null,
      workTitle: user.work_title ?? null,
      websiteUrl: user.website_url ?? null,
      preferredLanguage: user.preferred_language,
      accountVisibility: user.account_visibility,
      accountStatus: user.account_status,
      phoneVerifiedAt: user.phone_verified_at ? new Date(user.phone_verified_at).toISOString() : null,
      emailVerifiedAt: user.email_verified_at ? new Date(user.email_verified_at).toISOString() : null,
      twoFactorEnabled,
      roles,
      permissions,
      acceptedRulesVersion: user.accepted_rules_version,
      lastLoginAt: user.last_login_at ? new Date(user.last_login_at).toISOString() : null,
      createdAt: new Date(user.created_at).toISOString(),
    };
  }

  async bootstrapSuperAdminIfConfigured(): Promise<void> {
    const boot = this.config.bootstrapSuperAdmin;
    if (!boot) return;

    const existing = await this.db.query<{ id: string | number }>(
      `SELECT u.id
       FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id
       JOIN users u ON u.id = ur.user_id
       WHERE r.code = 'SUPER_ADMIN'
       LIMIT 1`,
    );
    if (existing.rows.length > 0) return;

    const passwordHash = await this.crypto.hashPassword(boot.password);
    await this.db.transaction(async (tx) => {
      const userRes = await tx.query<{ id: string | number }>(
        `INSERT INTO users (
           full_name, username, email, password_hash, birth_date,
           preferred_language, email_verified_at, account_status, accepted_rules_version
         )
         VALUES ($1, $2, $3, $4, '1990-01-01', 'ar', NOW(), 'active', $5)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [boot.fullName, boot.username, boot.email.toLowerCase(), passwordHash, CURRENT_RULES_VERSION],
      );
      if (userRes.rows.length === 0) return;
      const userId = String(userRes.rows[0].id);

      const roleRes = await tx.query<{ id: string | number }>(`SELECT id FROM roles WHERE code = 'SUPER_ADMIN'`);
      if (roleRes.rows.length > 0) {
        await tx.query(
          `INSERT INTO user_roles (user_id, role_id, assigned_by) VALUES ($1, $2, NULL) ON CONFLICT DO NOTHING`,
          [userId, roleRes.rows[0].id],
        );
      }
      await this.audit.record(
        {
          actorUserId: null,
          actorRoleSnapshot: 'SYSTEM',
          actionCode: 'SUPER_ADMIN_BOOTSTRAPPED',
          targetType: 'user',
          targetId: userId,
          afterData: { username: boot.username, role: 'SUPER_ADMIN' },
        },
        tx,
      );
    });
  }

  async register(
    input: {
      fullName: string;
      username: string;
      email: string;
      phoneE164?: string;
      password: string;
      birthDate: string;
      gender?: 'male' | 'female' | 'unspecified';
      preferredLanguage: 'ar' | 'en';
      acceptRules: true;
    },
    ctx: RequestContext,
  ) {
    // BR-AUTH-01: Strict server-side 18+ age verification
    if (!isAtLeastAge(input.birthDate, 18)) {
      throw Errors.ageUnder18();
    }

    const emailNorm = input.email.trim().toLowerCase();
    const usernameNorm = input.username.trim();
    const phoneNorm = input.phoneE164?.trim() || null;

    // Enforce phone requirement when configured in strict phone modes
    if ((this.config.authVerificationMode === 'phone_required' || this.config.authVerificationMode === 'both') && !phoneNorm) {
      throw Errors.validation([
        { path: 'phoneE164', message: 'Phone number is required by current platform verification policy.' },
      ]);
    }

    // Reject passwords identical to username or email prefix
    const emailLocal = emailNorm.split('@')[0];
    if (
      input.password.toLowerCase().includes(usernameNorm.toLowerCase()) ||
      (emailLocal.length >= 4 && input.password.toLowerCase().includes(emailLocal))
    ) {
      throw Errors.validation([
        { path: 'password', message: 'Password must not contain your username or email.' },
      ]);
    }

    const passwordHash = await this.crypto.hashPassword(input.password);

    const created = await this.db.transaction(async (tx) => {
      const dupUsername = await tx.query(`SELECT 1 FROM users WHERE LOWER(username) = LOWER($1)`, [usernameNorm]);
      if (dupUsername.rows.length > 0) {
        throw Errors.conflict('USERNAME_TAKEN', 'Username is already in use.', 'اسم المستخدم مستخدم مسبقًا.');
      }

      const dupEmail = await tx.query(`SELECT 1 FROM users WHERE LOWER(email) = $1`, [emailNorm]);
      if (dupEmail.rows.length > 0) {
        throw Errors.conflict('EMAIL_TAKEN', 'Email address is already registered.', 'البريد الإلكتروني مسجل مسبقًا.');
      }

      if (phoneNorm) {
        const dupPhone = await tx.query(`SELECT 1 FROM users WHERE phone_e164 = $1`, [phoneNorm]);
        if (dupPhone.rows.length > 0) {
          throw Errors.conflict('PHONE_TAKEN', 'Phone number is already registered.', 'رقم الهاتف مسجل مسبقًا.');
        }
      }

      const insertRes = await tx.query<UserRow>(
        `INSERT INTO users (
           full_name, full_name_normalized_ar, username, email, phone_e164, password_hash,
           birth_date, gender, preferred_language, account_status, accepted_rules_version
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending_verification', $10)
         RETURNING *`,
        [
          input.fullName.trim(),
          normalizeArabic(input.fullName),
          usernameNorm,
          emailNorm,
          phoneNorm,
          passwordHash,
          input.birthDate,
          input.gender ?? null,
          input.preferredLanguage,
          CURRENT_RULES_VERSION,
        ],
      );

      const user = insertRes.rows[0];
      const userId = String(user.id);

      // Issue email verification token (HMAC-SHA256)
      const emailToken = this.crypto.generateOpaqueToken(24);
      const emailTokenHash = this.crypto.hmacSha256(emailToken);
      const emailExpires = new Date(Date.now() + EMAIL_TOKEN_TTL_MS).toISOString();
      await tx.query(
        `INSERT INTO verification_tokens (user_id, purpose, channel_target, token_hash, expires_at)
         VALUES ($1, 'email_verify', $2, $3, $4)`,
        [userId, emailNorm, emailTokenHash, emailExpires],
      );

      let phoneOtp: string | undefined;
      if (phoneNorm) {
        phoneOtp = this.crypto.generateOtp6();
        const otpHash = this.crypto.hmacSha256(phoneOtp);
        const otpExpires = new Date(Date.now() + OTP_TTL_MS).toISOString();
        await tx.query(
          `INSERT INTO verification_tokens (user_id, purpose, channel_target, token_hash, expires_at)
           VALUES ($1, 'phone_otp', $2, $3, $4)`,
          [userId, phoneNorm, otpHash, otpExpires],
        );
      }

      await this.audit.record(
        {
          actorUserId: userId,
          actorRoleSnapshot: 'USER',
          actionCode: 'USER_REGISTERED',
          targetType: 'user',
          targetId: userId,
          afterData: {
            username: user.username,
            accountStatus: user.account_status,
            hasPhone: Boolean(phoneNorm),
            acceptedRulesVersion: CURRENT_RULES_VERSION,
          },
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );

      const dto = await this.toSafeUserDto(user, tx);
      return { dto, emailToken, phoneOtp };
    });

    // Dispatch outside DB transaction
    await this.channels.sendTransactional(emailNorm, 'تفعيل حسابك في يمنا — Verify your YAMNA account', created.emailToken, 'email_verify');
    if (phoneNorm && created.phoneOtp) {
      await this.rateLimiter.assertAndConsumeHourlyQuota(`otp_req:${phoneNorm}`, 3);
      await this.channels.sendOtp(phoneNorm, created.phoneOtp, 'phone_otp');
    }

    return {
      user: created.dto,
      verificationMode: this.config.authVerificationMode,
      dispatchedChannels: {
        email: true,
        phoneOtp: Boolean(phoneNorm),
      },
      // Only exposed in local development when explicitly enabled; NEVER in production
      ...(this.config.exposeDevVerificationTokens && this.config.nodeEnv === 'development'
        ? {
            devHints: {
              emailVerificationToken: created.emailToken,
              ...(created.phoneOtp ? { phoneOtpCode: created.phoneOtp } : {}),
            },
          }
        : {}),
    };
  }

  async requestPhoneOtp(phoneE164: string, ctx: RequestContext) {
    const phoneNorm = phoneE164.trim();
    // Enforce NFR-02: max 3 OTP requests per hour per phone number
    await this.rateLimiter.assertAndConsumeHourlyQuota(`otp_req:${phoneNorm}`, 3, 'OTP_RATE_LIMIT_EXCEEDED');

    const userRes = await this.db.query<UserRow>(
      `SELECT * FROM users WHERE phone_e164 = $1 AND account_status <> 'deleted_anonymized'`,
      [phoneNorm],
    );

    if (userRes.rows.length === 0) {
      // Uniform response to avoid phone enumeration
      return { sent: true, expiresInSeconds: OTP_TTL_MS / 1000 };
    }

    const user = userRes.rows[0];
    const otp = this.crypto.generateOtp6();
    const otpHash = this.crypto.hmacSha256(otp);
    const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();

    await this.db.transaction(async (tx) => {
      // NFR-01: Invalidate previous unused OTP tokens immediately on new issue
      await tx.query(
        `UPDATE verification_tokens
         SET invalidated_at = NOW()
         WHERE user_id = $1 AND purpose = 'phone_otp' AND used_at IS NULL AND invalidated_at IS NULL`,
        [user.id],
      );
      await tx.query(
        `INSERT INTO verification_tokens (user_id, purpose, channel_target, token_hash, expires_at)
         VALUES ($1, 'phone_otp', $2, $3, $4)`,
        [user.id, phoneNorm, otpHash, expiresAt],
      );
      await this.audit.record(
        {
          actorUserId: String(user.id),
          actorRoleSnapshot: 'USER',
          actionCode: 'PHONE_OTP_ISSUED',
          targetType: 'user',
          targetId: String(user.id),
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );
    });

    await this.channels.sendOtp(phoneNorm, otp, 'phone_otp');

    return {
      sent: true,
      expiresInSeconds: OTP_TTL_MS / 1000,
      ...(this.config.exposeDevVerificationTokens && this.config.nodeEnv === 'development'
        ? { devHints: { phoneOtpCode: otp } }
        : {}),
    };
  }

  async confirmPhoneOtp(phoneE164: string, code: string, ctx: RequestContext) {
    const phoneNorm = phoneE164.trim();
    const buckets = [`otp_verify:${phoneNorm}`];
    if (ctx.ipAddress) buckets.push(`otp_verify_ip:${ctx.ipAddress}`);

    await this.rateLimiter.assertNotLocked(buckets, 'OTP_VERIFY_RATE_LIMITED');

    const tokenRes = await this.db.query<VerificationTokenRow>(
      `SELECT * FROM verification_tokens
       WHERE purpose = 'phone_otp'
         AND channel_target = $1
         AND used_at IS NULL
         AND invalidated_at IS NULL
       ORDER BY id DESC
       LIMIT 1`,
      [phoneNorm],
    );

    if (tokenRes.rows.length === 0) {
      await this.rateLimiter.recordFailure(buckets);
      throw Errors.unauthorized('OTP_INVALID', 'Invalid or expired verification code.', 'رمز التحقق غير صالح أو منتهي الصلاحية.');
    }

    const tokenRow = tokenRes.rows[0];
    if (new Date(tokenRow.expires_at).getTime() <= Date.now()) {
      await this.rateLimiter.recordFailure(buckets);
      throw Errors.unauthorized('OTP_EXPIRED', 'Verification code has expired.', 'انتهت صلاحية رمز التحقق.');
    }

    const candidateHash = this.crypto.hmacSha256(code);
    const valid = this.crypto.timingSafeEqualHex(candidateHash, tokenRow.token_hash);

    if (!valid) {
      await this.db.query(`UPDATE verification_tokens SET attempts = attempts + 1 WHERE id = $1`, [tokenRow.id]);
      if (tokenRow.attempts + 1 >= 5) {
        await this.db.query(`UPDATE verification_tokens SET invalidated_at = NOW() WHERE id = $1`, [tokenRow.id]);
      }
      await this.rateLimiter.recordFailure(buckets);
      throw Errors.unauthorized('OTP_INVALID', 'Invalid or expired verification code.', 'رمز التحقق غير صالح أو منتهي الصلاحية.');
    }

    const updatedUser = await this.db.transaction(async (tx) => {
      await tx.query(`UPDATE verification_tokens SET used_at = NOW() WHERE id = $1`, [tokenRow.id]);
      const userRes = await tx.query<UserRow>(`SELECT * FROM users WHERE id = $1 FOR UPDATE`, [tokenRow.user_id]);
      const user = userRes.rows[0];

      const activate =
        user.account_status === 'pending_verification' &&
        shouldActivateAccount(this.config.authVerificationMode, Boolean(user.email_verified_at), true);

      const nextStatus = activate ? 'active' : user.account_status;
      const updRes = await tx.query<UserRow>(
        `UPDATE users
         SET phone_verified_at = COALESCE(phone_verified_at, NOW()),
             account_status = $2,
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [user.id, nextStatus],
      );

      await this.audit.record(
        {
          actorUserId: String(user.id),
          actorRoleSnapshot: 'USER',
          actionCode: 'PHONE_VERIFIED',
          targetType: 'user',
          targetId: String(user.id),
          beforeData: { accountStatus: user.account_status },
          afterData: { accountStatus: nextStatus, phoneVerified: true },
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );
      return this.toSafeUserDto(updRes.rows[0], tx);
    });

    await this.rateLimiter.clearBuckets(buckets);
    return { verified: true, user: updatedUser };
  }

  async requestEmailVerification(email: string, ctx: RequestContext) {
    const emailNorm = email.trim().toLowerCase();
    await this.rateLimiter.assertAndConsumeHourlyQuota(`email_req:${emailNorm}`, 5, 'EMAIL_VERIFY_RATE_LIMITED');

    const userRes = await this.db.query<UserRow>(
      `SELECT * FROM users WHERE LOWER(email) = $1 AND account_status <> 'deleted_anonymized'`,
      [emailNorm],
    );
    if (userRes.rows.length === 0) {
      return { sent: true };
    }

    const user = userRes.rows[0];
    const token = this.crypto.generateOpaqueToken(24);
    const tokenHash = this.crypto.hmacSha256(token);
    const expiresAt = new Date(Date.now() + EMAIL_TOKEN_TTL_MS).toISOString();

    await this.db.transaction(async (tx) => {
      await tx.query(
        `UPDATE verification_tokens
         SET invalidated_at = NOW()
         WHERE user_id = $1 AND purpose = 'email_verify' AND used_at IS NULL AND invalidated_at IS NULL`,
        [user.id],
      );
      await tx.query(
        `INSERT INTO verification_tokens (user_id, purpose, channel_target, token_hash, expires_at)
         VALUES ($1, 'email_verify', $2, $3, $4)`,
        [user.id, emailNorm, tokenHash, expiresAt],
      );
      await this.audit.record(
        {
          actorUserId: String(user.id),
          actorRoleSnapshot: 'USER',
          actionCode: 'EMAIL_VERIFY_ISSUED',
          targetType: 'user',
          targetId: String(user.id),
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );
    });

    await this.channels.sendTransactional(emailNorm, 'تفعيل بريدك الإلكتروني في يمنا', token, 'email_verify');

    return {
      sent: true,
      ...(this.config.exposeDevVerificationTokens && this.config.nodeEnv === 'development'
        ? { devHints: { emailVerificationToken: token } }
        : {}),
    };
  }

  async confirmEmailVerification(email: string, token: string, ctx: RequestContext) {
    const emailNorm = email.trim().toLowerCase();
    const tokenRes = await this.db.query<VerificationTokenRow>(
      `SELECT * FROM verification_tokens
       WHERE purpose = 'email_verify'
         AND channel_target = $1
         AND used_at IS NULL
         AND invalidated_at IS NULL
       ORDER BY id DESC
       LIMIT 1`,
      [emailNorm],
    );

    if (tokenRes.rows.length === 0) {
      throw Errors.unauthorized('EMAIL_TOKEN_INVALID', 'Invalid or expired verification link.', 'رابط التفعيل غير صالح أو منتهي الصلاحية.');
    }

    const tokenRow = tokenRes.rows[0];
    if (new Date(tokenRow.expires_at).getTime() <= Date.now()) {
      throw Errors.unauthorized('EMAIL_TOKEN_EXPIRED', 'Verification link has expired.', 'انتهت صلاحية رابط التفعيل.');
    }

    const candidateHash = this.crypto.hmacSha256(token);
    if (!this.crypto.timingSafeEqualHex(candidateHash, tokenRow.token_hash)) {
      throw Errors.unauthorized('EMAIL_TOKEN_INVALID', 'Invalid or expired verification link.', 'رابط التفعيل غير صالح أو منتهي الصلاحية.');
    }

    const updatedUser = await this.db.transaction(async (tx) => {
      await tx.query(`UPDATE verification_tokens SET used_at = NOW() WHERE id = $1`, [tokenRow.id]);
      const userRes = await tx.query<UserRow>(`SELECT * FROM users WHERE id = $1 FOR UPDATE`, [tokenRow.user_id]);
      const user = userRes.rows[0];

      const activate =
        user.account_status === 'pending_verification' &&
        shouldActivateAccount(this.config.authVerificationMode, true, Boolean(user.phone_verified_at));

      const nextStatus = activate ? 'active' : user.account_status;
      const updRes = await tx.query<UserRow>(
        `UPDATE users
         SET email_verified_at = COALESCE(email_verified_at, NOW()),
             account_status = $2,
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [user.id, nextStatus],
      );

      await this.audit.record(
        {
          actorUserId: String(user.id),
          actorRoleSnapshot: 'USER',
          actionCode: 'EMAIL_VERIFIED',
          targetType: 'user',
          targetId: String(user.id),
          beforeData: { accountStatus: user.account_status },
          afterData: { accountStatus: nextStatus, emailVerified: true },
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );
      return this.toSafeUserDto(updRes.rows[0], tx);
    });

    return { verified: true, user: updatedUser };
  }

  async login(
    input: { identifier: string; password: string; totpCode?: string; recoveryCode?: string },
    ctx: RequestContext,
  ) {
    const rawId = input.identifier.trim();
    const normId = rawId.includes('@') ? rawId.toLowerCase() : rawId;
    const buckets = [`login:id:${normId}`];
    if (ctx.ipAddress) buckets.push(`login:ip:${ctx.ipAddress}`);

    // Step 1: Rate-limit gate BEFORE touching Argon2id (protects CPU & enforces NFR-02)
    await this.rateLimiter.assertNotLocked(buckets, 'AUTH_RATE_LIMITED');

    const userRes = await this.db.query<UserRow>(
      `SELECT * FROM users WHERE LOWER(email) = $1 OR phone_e164 = $2 OR LOWER(username) = $3 LIMIT 1`,
      [normId.toLowerCase(), rawId, rawId.toLowerCase()],
    );

    if (userRes.rows.length === 0) {
      // Mitigate user-enumeration via timing side-channel
      const dummy = await this.getDummyPasswordHash();
      await this.crypto.verifyPassword(dummy, input.password);
      await this.rateLimiter.recordFailure(buckets);
      throw Errors.invalidCredentials();
    }

    const user = userRes.rows[0];
    const passwordValid = await this.crypto.verifyPassword(user.password_hash, input.password);
    if (!passwordValid) {
      const outcome = await this.rateLimiter.recordFailure(buckets);
      if (outcome.locked && user.email) {
        await this.channels.sendTransactional(
          user.email,
          'تنبيه أمني: محاولات دخول فاشلة متكررة على حسابك في يمنا',
          `locked:${outcome.retryAfterSeconds}`,
          'security_alert',
        );
      }
      throw Errors.invalidCredentials();
    }

    // Step 2: Account status checks
    if (user.account_status === 'pending_verification') {
      throw Errors.forbidden(
        'ACCOUNT_NOT_VERIFIED',
        'Please verify your email or phone number before signing in.',
        'يرجى تفعيل بريدك الإلكتروني أو رقم هاتفك قبل تسجيل الدخول.',
      );
    }
    if (user.account_status === 'suspended') {
      throw Errors.forbidden(
        'ACCOUNT_SUSPENDED',
        'Your account is suspended. You may submit an appeal within 14 days.',
        'تم إيقاف حسابك. يمكنك تقديم اعتراض خلال 14 يومًا.',
      );
    }
    if (user.account_status === 'deleted_anonymized') {
      throw Errors.forbidden('ACCOUNT_DELETED', 'This account has been permanently deleted.', 'تم حذف هذا الحساب نهائيًا.');
    }

    // Step 3: Optional 2FA Verification
    const twoFaRes = await this.db.query<{
      is_enabled: boolean;
      secret_encrypted: string | null;
      secret_iv: string | null;
      secret_tag: string | null;
    }>(`SELECT is_enabled, secret_encrypted, secret_iv, secret_tag FROM two_factor_settings WHERE user_id = $1`, [
      user.id,
    ]);

    const twoFa = twoFaRes.rows[0];
    if (twoFa?.is_enabled) {
      if (!input.totpCode && !input.recoveryCode) {
        return {
          requiresTwoFactor: true,
          methods: ['totp', 'recovery_code'],
        };
      }

      let verified2fa = false;
      if (input.totpCode && twoFa.secret_encrypted && twoFa.secret_iv && twoFa.secret_tag) {
        const secretBase32 = this.crypto.decryptAes256Gcm(twoFa.secret_encrypted, twoFa.secret_iv, twoFa.secret_tag);
        verified2fa = verifyTotpCode(secretBase32, input.totpCode);
      } else if (input.recoveryCode) {
        const candidateHash = this.crypto.hmacSha256(input.recoveryCode.trim().toUpperCase());
        const codesRes = await this.db.query<{ id: string | number; code_hash: string }>(
          `SELECT id, code_hash FROM two_factor_recovery_codes WHERE user_id = $1 AND used_at IS NULL`,
          [user.id],
        );
        const match = codesRes.rows.find((r) => this.crypto.timingSafeEqualHex(candidateHash, r.code_hash));
        if (match) {
          await this.db.query(`UPDATE two_factor_recovery_codes SET used_at = NOW() WHERE id = $1`, [match.id]);
          verified2fa = true;
        }
      }

      if (!verified2fa) {
        await this.rateLimiter.recordFailure(buckets);
        throw Errors.unauthorized(
          'AUTH_INVALID_2FA_CODE',
          'Invalid two-factor authentication code.',
          'رمز المصادقة الثنائية غير صحيح.',
        );
      }
    }

    // Step 4: Create session + reactivate if deactivated/deletion_scheduled
    const refreshToken = this.crypto.generateOpaqueToken(32);
    const refreshTokenHash = this.crypto.hmacSha256(refreshToken);
    const tokenFamilyId = this.crypto.generateUuid();
    const sessionExpiresAt = new Date(Date.now() + this.config.refreshTokenTtlDays * 86_400_000).toISOString();

    const result = await this.db.transaction(async (tx) => {
      let currentUser = user;
      if (user.account_status === 'deactivated' || user.account_status === 'deletion_scheduled') {
        const upd = await tx.query<UserRow>(
          `UPDATE users SET account_status = 'active', last_login_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *`,
          [user.id],
        );
        currentUser = upd.rows[0];
        await tx.query(
          `UPDATE account_lifecycle_requests
           SET request_status = 'cancelled', processed_at = NOW()
           WHERE user_id = $1 AND request_status = 'pending'`,
          [user.id],
        );
        await this.audit.record(
          {
            actorUserId: String(user.id),
            actorRoleSnapshot: 'USER',
            actionCode: 'ACCOUNT_REACTIVATED',
            targetType: 'user',
            targetId: String(user.id),
            beforeData: { accountStatus: user.account_status },
            afterData: { accountStatus: 'active' },
            ipAddress: ctx.ipAddress,
            requestId: ctx.requestId,
          },
          tx,
        );
      } else {
        const upd = await tx.query<UserRow>(
          `UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *`,
          [user.id],
        );
        currentUser = upd.rows[0];
      }

      const sessRes = await tx.query<{ id: string | number }>(
        `INSERT INTO user_sessions (user_id, token_family_id, refresh_token_hash, user_agent, ip_address, expires_at)
         VALUES ($1, $2::uuid, $3, $4, $5::inet, $6)
         RETURNING id`,
        [currentUser.id, tokenFamilyId, refreshTokenHash, ctx.userAgent, ctx.ipAddress, sessionExpiresAt],
      );

      const sessionId = String(sessRes.rows[0].id);
      const accessToken = this.crypto.signAccessToken({
        sub: String(currentUser.id),
        sid: sessionId,
        ver: currentUser.security_version,
      });

      const dto = await this.toSafeUserDto(currentUser, tx);
      return { accessToken, refreshToken, sessionId, user: dto };
    });

    await this.rateLimiter.clearBuckets(buckets);

    return {
      requiresTwoFactor: false,
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      expiresInSeconds: this.config.accessTokenTtlSeconds,
      sessionId: result.sessionId,
      user: result.user,
    };
  }

  async refresh(refreshTokenRaw: string, ctx: RequestContext) {
    const tokenHash = this.crypto.hmacSha256(refreshTokenRaw);
    const lookupRes = await this.db.query<{ id: string | number; user_id: string | number }>(
      `SELECT id, user_id FROM user_sessions WHERE refresh_token_hash = $1`,
      [tokenHash],
    );

    if (lookupRes.rows.length === 0) {
      throw Errors.unauthorized('AUTH_INVALID_REFRESH_TOKEN', 'Invalid refresh token.', 'رمز التحديث غير صالح.');
    }

    const { id: sessionIdLookup, user_id: userIdLookup } = lookupRes.rows[0];

    // Atomic locked transaction eliminates TOCTOU races between concurrent refresh attempts on pg pools.
    // Lock hierarchy (users -> user_sessions) matches changePassword/resetPassword to prevent deadlocks.
    const outcome = await this.db.transaction(async (tx) => {
      const userRes = await tx.query<UserRow>(`SELECT * FROM users WHERE id = $1 FOR UPDATE`, [userIdLookup]);
      if (userRes.rows.length === 0) {
        return { kind: 'invalid' as const };
      }

      const sessRes = await tx.query<SessionRow>(`SELECT * FROM user_sessions WHERE id = $1 FOR UPDATE`, [
        sessionIdLookup,
      ]);
      if (sessRes.rows.length === 0) {
        return { kind: 'invalid' as const };
      }

      const user = userRes.rows[0];
      const session = sessRes.rows[0];

      // CRITICAL SECURITY CONTROL: Refresh Token Reuse Detection!
      if (session.revoked_at !== null) {
        await tx.query(
          `UPDATE user_sessions
           SET revoked_at = COALESCE(revoked_at, NOW()),
               revoke_reason = COALESCE(revoke_reason, 'reuse_detected')
           WHERE token_family_id = $1::uuid`,
          [session.token_family_id],
        );
        await tx.query(
          `UPDATE users SET security_version = security_version + 1, updated_at = NOW() WHERE id = $1`,
          [session.user_id],
        );
        await this.audit.record(
          {
            actorUserId: String(session.user_id),
            actorRoleSnapshot: 'SYSTEM',
            actionCode: 'TOKEN_REUSE_DETECTED',
            targetType: 'session_family',
            targetId: String(session.id),
            reason: 'Previously rotated or revoked refresh token was replayed; entire token family revoked.',
            afterData: { tokenFamilyId: session.token_family_id },
            ipAddress: ctx.ipAddress,
            requestId: ctx.requestId,
          },
          tx,
        );
        await this.eventBus.disconnectUser(tx, String(session.user_id), 'TOKEN_REUSE_DETECTED');
        return { kind: 'reuse_detected' as const };
      }

      if (new Date(session.expires_at).getTime() <= Date.now()) {
        await tx.query(
          `UPDATE user_sessions SET revoked_at = NOW(), revoke_reason = 'expired' WHERE id = $1`,
          [session.id],
        );
        return { kind: 'expired' as const };
      }

      if (!['active', 'restricted'].includes(user.account_status)) {
        return { kind: 'account_not_active' as const };
      }

      const newRefreshToken = this.crypto.generateOpaqueToken(32);
      const newRefreshHash = this.crypto.hmacSha256(newRefreshToken);
      const newExpiresAt = new Date(Date.now() + this.config.refreshTokenTtlDays * 86_400_000).toISOString();

      const newSessRes = await tx.query<{ id: string | number }>(
        `INSERT INTO user_sessions (user_id, token_family_id, refresh_token_hash, user_agent, ip_address, expires_at)
         VALUES ($1, $2::uuid, $3, $4, $5::inet, $6)
         RETURNING id`,
        [user.id, session.token_family_id, newRefreshHash, ctx.userAgent, ctx.ipAddress, newExpiresAt],
      );
      const newSessionId = String(newSessRes.rows[0].id);

      await tx.query(
        `UPDATE user_sessions
         SET revoked_at = NOW(), revoke_reason = 'rotated', replaced_by_session_id = $2
         WHERE id = $1`,
        [session.id, newSessionId],
      );

      const accessToken = this.crypto.signAccessToken({
        sub: String(user.id),
        sid: newSessionId,
        ver: user.security_version,
      });

      return {
        kind: 'rotated' as const,
        data: {
          accessToken,
          refreshToken: newRefreshToken,
          expiresInSeconds: this.config.accessTokenTtlSeconds,
          sessionId: newSessionId,
        },
      };
    });

    if (outcome.kind === 'invalid') {
      throw Errors.unauthorized('AUTH_INVALID_REFRESH_TOKEN', 'Invalid refresh token.', 'رمز التحديث غير صالح.');
    }
    if (outcome.kind === 'reuse_detected') {
      throw Errors.unauthorized(
        'TOKEN_REUSE_DETECTED',
        'Suspicious session activity detected. All sessions in this family have been revoked. Please sign in again.',
        'تم رصد نشاط مشبوه بإعادة استخدام رمز تحديث سابق. أُبطلت الجلسات حمايةً لحسابك، يرجى تسجيل الدخول مجددًا.',
      );
    }
    if (outcome.kind === 'expired') {
      throw Errors.unauthorized('AUTH_REFRESH_EXPIRED', 'Refresh token has expired.', 'انتهت صلاحية رمز التحديث.');
    }
    if (outcome.kind === 'account_not_active') {
      throw Errors.forbidden(
        'ACCOUNT_NOT_ACTIVE',
        'Account cannot refresh sessions in its current state.',
        'لا يمكن تجديد الجلسة لحالة الحساب الحالية.',
      );
    }

    return outcome.data;
  }

  async logout(auth: AuthContext, allSessions: boolean, ctx: RequestContext) {
    await this.db.transaction(async (tx) => {
      if (allSessions) {
        await tx.query(
          `UPDATE user_sessions
           SET revoked_at = NOW(), revoke_reason = 'logout_all'
           WHERE user_id = $1 AND revoked_at IS NULL`,
          [auth.userId],
        );
        await tx.query(
          `UPDATE users SET security_version = security_version + 1, updated_at = NOW() WHERE id = $1`,
          [auth.userId],
        );
      } else {
        await tx.query(
          `UPDATE user_sessions
           SET revoked_at = NOW(), revoke_reason = 'logout'
           WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
          [auth.sessionId, auth.userId],
        );
      }

      await this.audit.record(
        {
          actorUserId: auth.userId,
          actorRoleSnapshot: this.authz.highestRole(auth.roles) ?? 'USER',
          actionCode: allSessions ? 'LOGOUT_ALL_SESSIONS' : 'LOGOUT_SESSION',
          targetType: 'session',
          targetId: auth.sessionId,
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );

      if (allSessions) {
        await this.eventBus.disconnectUser(tx, auth.userId, 'AUTH_SESSION_REVOKED');
      } else {
        await this.eventBus.disconnectSession(tx, auth.sessionId, 'AUTH_SESSION_REVOKED');
      }
    });

    return { loggedOut: true, allSessions };
  }

  async listSessions(auth: AuthContext) {
    const res = await this.db.query<SessionRow>(
      `SELECT id, user_id, token_family_id, user_agent, ip_address::text AS ip_address, expires_at, revoked_at, revoke_reason, created_at
       FROM user_sessions
       WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > NOW()
       ORDER BY created_at DESC`,
      [auth.userId],
    );

    return res.rows.map((s) => ({
      id: String(s.id),
      isCurrent: String(s.id) === auth.sessionId,
      userAgent: s.user_agent,
      ipAddress: s.ip_address,
      expiresAt: new Date(s.expires_at).toISOString(),
      createdAt: new Date(s.created_at).toISOString(),
    }));
  }

  async revokeSession(auth: AuthContext, sessionId: string) {
    const res = await this.db.query(
      `UPDATE user_sessions
       SET revoked_at = NOW(), revoke_reason = 'user_revoked'
       WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [sessionId, auth.userId],
    );
    if (res.rowCount === 0) {
      throw Errors.notFound('Active session not found.', 'الجلسة النشطة غير موجودة.');
    }
    await this.eventBus.disconnectSession(undefined, sessionId, 'AUTH_SESSION_REVOKED');
    return { revoked: true, sessionId };
  }

  async getMe(auth: AuthContext) {
    const res = await this.db.query<UserRow>(`SELECT * FROM users WHERE id = $1`, [auth.userId]);
    if (res.rows.length === 0) throw Errors.unauthorized();
    return this.toSafeUserDto(res.rows[0]);
  }

  async updatePreferredLanguage(auth: AuthContext, lang: 'ar' | 'en') {
    const res = await this.db.query<UserRow>(
      `UPDATE users SET preferred_language = $2, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [auth.userId, lang],
    );
    return this.toSafeUserDto(res.rows[0]);
  }

  async forgotPassword(channel: 'email' | 'phone', target: string, ctx: RequestContext) {
    const normTarget = channel === 'email' ? target.trim().toLowerCase() : target.trim();
    await this.rateLimiter.assertAndConsumeHourlyQuota(`pwd_reset_req:${normTarget}`, 3, 'PASSWORD_RESET_RATE_LIMITED');

    const userRes = await this.db.query<UserRow>(
      channel === 'email'
        ? `SELECT * FROM users WHERE LOWER(email) = $1 AND account_status <> 'deleted_anonymized'`
        : `SELECT * FROM users WHERE phone_e164 = $1 AND account_status <> 'deleted_anonymized'`,
      [normTarget],
    );

    // Uniform 200 response regardless of existence or verification state (prevents enumeration)
    if (userRes.rows.length === 0) {
      return { accepted: true };
    }

    const user = userRes.rows[0];
    // FR-04: Password recovery ONLY allowed through a previously VERIFIED channel!
    const isChannelVerified =
      (channel === 'email' && user.email_verified_at !== null) ||
      (channel === 'phone' && user.phone_verified_at !== null);

    if (!isChannelVerified) {
      return { accepted: true };
    }

    const rawToken = channel === 'phone' ? this.crypto.generateOtp6() : this.crypto.generateOpaqueToken(24);
    const tokenHash = this.crypto.hmacSha256(rawToken);
    const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString();

    await this.db.transaction(async (tx) => {
      await tx.query(
        `UPDATE verification_tokens
         SET invalidated_at = NOW()
         WHERE user_id = $1 AND purpose = 'password_reset' AND used_at IS NULL AND invalidated_at IS NULL`,
        [user.id],
      );
      await tx.query(
        `INSERT INTO verification_tokens (user_id, purpose, channel_target, token_hash, expires_at)
         VALUES ($1, 'password_reset', $2, $3, $4)`,
        [user.id, normTarget, tokenHash, expiresAt],
      );
      await this.audit.record(
        {
          actorUserId: String(user.id),
          actorRoleSnapshot: 'USER',
          actionCode: 'PASSWORD_RESET_REQUESTED',
          targetType: 'user',
          targetId: String(user.id),
          afterData: { channel },
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );
    });

    if (channel === 'phone') {
      await this.channels.sendOtp(normTarget, rawToken, 'password_reset');
    } else {
      await this.channels.sendTransactional(normTarget, 'استعادة كلمة مرور حسابك في يمنا', rawToken, 'password_reset');
    }

    return {
      accepted: true,
      ...(this.config.exposeDevVerificationTokens && this.config.nodeEnv === 'development'
        ? { devHints: { passwordResetToken: rawToken } }
        : {}),
    };
  }

  async resetPassword(
    channel: 'email' | 'phone',
    target: string,
    token: string,
    newPassword: string,
    ctx: RequestContext,
  ) {
    const normTarget = channel === 'email' ? target.trim().toLowerCase() : target.trim();
    const tokenRes = await this.db.query<VerificationTokenRow>(
      `SELECT * FROM verification_tokens
       WHERE purpose = 'password_reset'
         AND channel_target = $1
         AND used_at IS NULL
         AND invalidated_at IS NULL
       ORDER BY id DESC
       LIMIT 1`,
      [normTarget],
    );

    if (tokenRes.rows.length === 0) {
      throw Errors.unauthorized('RESET_TOKEN_INVALID', 'Invalid or expired reset token.', 'رمز الاستعادة غير صالح أو منتهي الصلاحية.');
    }

    const tokenRow = tokenRes.rows[0];
    if (new Date(tokenRow.expires_at).getTime() <= Date.now()) {
      throw Errors.unauthorized('RESET_TOKEN_EXPIRED', 'Reset token has expired.', 'انتهت صلاحية رمز الاستعادة.');
    }

    const candidateHash = this.crypto.hmacSha256(token);
    if (!this.crypto.timingSafeEqualHex(candidateHash, tokenRow.token_hash)) {
      throw Errors.unauthorized('RESET_TOKEN_INVALID', 'Invalid or expired reset token.', 'رمز الاستعادة غير صالح أو منتهي الصلاحية.');
    }

    const newHash = await this.crypto.hashPassword(newPassword);

    await this.db.transaction(async (tx) => {
      await tx.query(`UPDATE verification_tokens SET used_at = NOW() WHERE id = $1`, [tokenRow.id]);
      await tx.query(
        `UPDATE users
         SET password_hash = $2,
             security_version = security_version + 1,
             updated_at = NOW()
         WHERE id = $1`,
        [tokenRow.user_id, newHash],
      );
      await tx.query(
        `UPDATE user_sessions
         SET revoked_at = NOW(), revoke_reason = 'password_reset'
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [tokenRow.user_id],
      );
      await this.audit.record(
        {
          actorUserId: String(tokenRow.user_id),
          actorRoleSnapshot: 'USER',
          actionCode: 'PASSWORD_RESET_COMPLETED',
          targetType: 'user',
          targetId: String(tokenRow.user_id),
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );
      await this.eventBus.disconnectUser(tx, String(tokenRow.user_id), 'AUTH_SESSION_INVALIDATED');
    });

    return { reset: true };
  }

  async changePassword(auth: AuthContext, currentPassword: string, newPassword: string, ctx: RequestContext) {
    const userRes = await this.db.query<UserRow>(`SELECT * FROM users WHERE id = $1`, [auth.userId]);
    if (userRes.rows.length === 0) throw Errors.unauthorized();
    const user = userRes.rows[0];

    const valid = await this.crypto.verifyPassword(user.password_hash, currentPassword);
    if (!valid) {
      throw Errors.unauthorized('AUTH_INVALID_PASSWORD', 'Current password is incorrect.', 'كلمة المرور الحالية غير صحيحة.');
    }

    const newHash = await this.crypto.hashPassword(newPassword);
    const newRefreshToken = this.crypto.generateOpaqueToken(32);
    const newRefreshHash = this.crypto.hmacSha256(newRefreshToken);
    const tokenFamilyId = this.crypto.generateUuid();
    const expiresAt = new Date(Date.now() + this.config.refreshTokenTtlDays * 86_400_000).toISOString();

    return this.db.transaction(async (tx) => {
      const updUser = await tx.query<UserRow>(
        `UPDATE users
         SET password_hash = $2, security_version = security_version + 1, updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [user.id, newHash],
      );
      await tx.query(
        `UPDATE user_sessions
         SET revoked_at = NOW(), revoke_reason = 'password_change'
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [user.id],
      );
      const newSess = await tx.query<{ id: string | number }>(
        `INSERT INTO user_sessions (user_id, token_family_id, refresh_token_hash, user_agent, ip_address, expires_at)
         VALUES ($1, $2::uuid, $3, $4, $5::inet, $6)
         RETURNING id`,
        [user.id, tokenFamilyId, newRefreshHash, ctx.userAgent, ctx.ipAddress, expiresAt],
      );
      const accessToken = this.crypto.signAccessToken({
        sub: String(user.id),
        sid: String(newSess.rows[0].id),
        ver: updUser.rows[0].security_version,
      });

      await this.audit.record(
        {
          actorUserId: String(user.id),
          actorRoleSnapshot: this.authz.highestRole(auth.roles) ?? 'USER',
          actionCode: 'PASSWORD_CHANGED',
          targetType: 'user',
          targetId: String(user.id),
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );
      await this.eventBus.disconnectUser(
        tx,
        String(user.id),
        'AUTH_SESSION_INVALIDATED',
        String(newSess.rows[0].id),
      );

      return {
        changed: true,
        accessToken,
        refreshToken: newRefreshToken,
        expiresInSeconds: this.config.accessTokenTtlSeconds,
      };
    });
  }

  async setupTwoFactor(auth: AuthContext) {
    const userRes = await this.db.query<UserRow>(`SELECT * FROM users WHERE id = $1`, [auth.userId]);
    if (userRes.rows.length === 0) throw Errors.unauthorized();
    const user = userRes.rows[0];

    const secretBase32 = generateTotpSecret();
    const encrypted = this.crypto.encryptAes256Gcm(secretBase32);

    await this.db.query(
      `INSERT INTO two_factor_settings (user_id, is_enabled, method, secret_encrypted, secret_iv, secret_tag, updated_at)
       VALUES ($1, FALSE, 'totp', $2, $3, $4, NOW())
       ON CONFLICT (user_id) DO UPDATE
       SET is_enabled = FALSE,
           secret_encrypted = EXCLUDED.secret_encrypted,
           secret_iv = EXCLUDED.secret_iv,
           secret_tag = EXCLUDED.secret_tag,
           updated_at = NOW()`,
      [user.id, encrypted.ciphertext, encrypted.iv, encrypted.tag],
    );

    return {
      manualKey: secretBase32,
      otpauthUrl: buildOtpAuthUri(user.username, secretBase32, 'YAMNA'),
    };
  }

  async enableTwoFactor(auth: AuthContext, totpCode: string, ctx: RequestContext) {
    const rowRes = await this.db.query<{
      is_enabled: boolean;
      secret_encrypted: string | null;
      secret_iv: string | null;
      secret_tag: string | null;
    }>(`SELECT is_enabled, secret_encrypted, secret_iv, secret_tag FROM two_factor_settings WHERE user_id = $1`, [
      auth.userId,
    ]);

    if (rowRes.rows.length === 0 || !rowRes.rows[0].secret_encrypted || !rowRes.rows[0].secret_iv || !rowRes.rows[0].secret_tag) {
      throw Errors.conflict('TWO_FA_NOT_INITIALIZED', 'Please initiate 2FA setup first.', 'يرجى بدء إعداد المصادقة الثنائية أولًا.');
    }

    const row = rowRes.rows[0];
    const secretBase32 = this.crypto.decryptAes256Gcm(row.secret_encrypted!, row.secret_iv!, row.secret_tag!);
    if (!verifyTotpCode(secretBase32, totpCode)) {
      throw Errors.unauthorized('AUTH_INVALID_2FA_CODE', 'Invalid TOTP verification code.', 'رمز المصادقة الثنائية غير صحيح.');
    }

    const recoveryCodes = this.crypto.generateRecoveryCodes(8);

    await this.db.transaction(async (tx) => {
      await tx.query(
        `UPDATE two_factor_settings SET is_enabled = TRUE, enabled_at = NOW(), updated_at = NOW() WHERE user_id = $1`,
        [auth.userId],
      );
      await tx.query(`DELETE FROM two_factor_recovery_codes WHERE user_id = $1`, [auth.userId]);
      for (const code of recoveryCodes) {
        await tx.query(`INSERT INTO two_factor_recovery_codes (user_id, code_hash) VALUES ($1, $2)`, [
          auth.userId,
          this.crypto.hmacSha256(code),
        ]);
      }
      await this.audit.record(
        {
          actorUserId: auth.userId,
          actorRoleSnapshot: this.authz.highestRole(auth.roles) ?? 'USER',
          actionCode: 'TWO_FACTOR_ENABLED',
          targetType: 'user',
          targetId: auth.userId,
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );
    });

    return { enabled: true, recoveryCodes };
  }

  async disableTwoFactor(
    auth: AuthContext,
    currentPassword: string,
    totpCode: string | undefined,
    recoveryCode: string | undefined,
    ctx: RequestContext,
  ) {
    const userRes = await this.db.query<UserRow>(`SELECT * FROM users WHERE id = $1`, [auth.userId]);
    if (userRes.rows.length === 0) throw Errors.unauthorized();
    const user = userRes.rows[0];

    if (!(await this.crypto.verifyPassword(user.password_hash, currentPassword))) {
      throw Errors.unauthorized('AUTH_INVALID_PASSWORD', 'Current password is incorrect.', 'كلمة المرور الحالية غير صحيحة.');
    }

    const twoFaRes = await this.db.query<{
      is_enabled: boolean;
      secret_encrypted: string | null;
      secret_iv: string | null;
      secret_tag: string | null;
    }>(`SELECT is_enabled, secret_encrypted, secret_iv, secret_tag FROM two_factor_settings WHERE user_id = $1`, [
      auth.userId,
    ]);
    const twoFa = twoFaRes.rows[0];
    if (!twoFa?.is_enabled) {
      throw Errors.conflict('TWO_FA_NOT_ENABLED', 'Two-factor authentication is not enabled.', 'المصادقة الثنائية غير مفعّلة.');
    }

    let ok = false;
    if (totpCode && twoFa.secret_encrypted && twoFa.secret_iv && twoFa.secret_tag) {
      const secretBase32 = this.crypto.decryptAes256Gcm(twoFa.secret_encrypted, twoFa.secret_iv, twoFa.secret_tag);
      ok = verifyTotpCode(secretBase32, totpCode);
    } else if (recoveryCode) {
      const hash = this.crypto.hmacSha256(recoveryCode.trim().toUpperCase());
      const codes = await this.db.query<{ id: string | number; code_hash: string }>(
        `SELECT id, code_hash FROM two_factor_recovery_codes WHERE user_id = $1 AND used_at IS NULL`,
        [auth.userId],
      );
      ok = codes.rows.some((r) => this.crypto.timingSafeEqualHex(hash, r.code_hash));
    }

    if (!ok) {
      throw Errors.unauthorized('AUTH_INVALID_2FA_CODE', 'Invalid 2FA verification code.', 'رمز المصادقة الثنائية غير صحيح.');
    }

    await this.db.transaction(async (tx) => {
      await tx.query(
        `UPDATE two_factor_settings
         SET is_enabled = FALSE, secret_encrypted = NULL, secret_iv = NULL, secret_tag = NULL, updated_at = NOW()
         WHERE user_id = $1`,
        [auth.userId],
      );
      await tx.query(`DELETE FROM two_factor_recovery_codes WHERE user_id = $1`, [auth.userId]);
      await this.audit.record(
        {
          actorUserId: auth.userId,
          actorRoleSnapshot: this.authz.highestRole(auth.roles) ?? 'USER',
          actionCode: 'TWO_FACTOR_DISABLED',
          targetType: 'user',
          targetId: auth.userId,
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );
    });

    return { enabled: false };
  }

  private async assertNotLastSuperAdmin(userId: string, tx: DbExecutor): Promise<void> {
    const isSuper = await tx.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt
       FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = $1 AND r.code = 'SUPER_ADMIN'`,
      [userId],
    );
    if (Number(isSuper.rows[0].cnt) === 0) return;

    const totalActiveSupers = await tx.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt
       FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id
       JOIN users u ON u.id = ur.user_id
       WHERE r.code = 'SUPER_ADMIN' AND u.account_status = 'active'`,
    );
    if (Number(totalActiveSupers.rows[0].cnt) <= 1) {
      throw Errors.conflict(
        'LAST_SUPER_ADMIN_PROTECTED',
        'The last active SUPER_ADMIN cannot deactivate or delete their account before appointing another SUPER_ADMIN.',
        'لا يمكن لآخر مدير نظام أعلى نشط تعطيل أو حذف حسابه قبل تعيين مدير نظام أعلى بديل.',
      );
    }
  }

  async deactivateAccount(auth: AuthContext, currentPassword: string, ctx: RequestContext) {
    const userRes = await this.db.query<UserRow>(`SELECT * FROM users WHERE id = $1`, [auth.userId]);
    if (userRes.rows.length === 0) throw Errors.unauthorized();
    const user = userRes.rows[0];

    if (!(await this.crypto.verifyPassword(user.password_hash, currentPassword))) {
      throw Errors.unauthorized('AUTH_INVALID_PASSWORD', 'Current password is incorrect.', 'كلمة المرور الحالية غير صحيحة.');
    }

    await this.db.transaction(async (tx) => {
      await this.assertNotLastSuperAdmin(String(user.id), tx);
      await tx.query(
        `UPDATE users
         SET account_status = 'deactivated', security_version = security_version + 1, updated_at = NOW()
         WHERE id = $1`,
        [user.id],
      );
      await tx.query(
        `UPDATE user_sessions SET revoked_at = NOW(), revoke_reason = 'deactivated' WHERE user_id = $1 AND revoked_at IS NULL`,
        [user.id],
      );
      await tx.query(
        `INSERT INTO account_lifecycle_requests (user_id, request_type, request_status, processed_at)
         VALUES ($1, 'deactivate', 'completed', NOW())`,
        [user.id],
      );
      await this.audit.record(
        {
          actorUserId: String(user.id),
          actorRoleSnapshot: this.authz.highestRole(auth.roles) ?? 'USER',
          actionCode: 'ACCOUNT_DEACTIVATED',
          targetType: 'user',
          targetId: String(user.id),
          beforeData: { accountStatus: user.account_status },
          afterData: { accountStatus: 'deactivated' },
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );
      await this.eventBus.disconnectUser(tx, String(user.id), 'ACCOUNT_DEACTIVATED');
    });

    return { accountStatus: 'deactivated' };
  }

  async requestPermanentDeletion(auth: AuthContext, currentPassword: string, ctx: RequestContext) {
    const userRes = await this.db.query<UserRow>(`SELECT * FROM users WHERE id = $1`, [auth.userId]);
    if (userRes.rows.length === 0) throw Errors.unauthorized();
    const user = userRes.rows[0];

    if (!(await this.crypto.verifyPassword(user.password_hash, currentPassword))) {
      throw Errors.unauthorized('AUTH_INVALID_PASSWORD', 'Current password is incorrect.', 'كلمة المرور الحالية غير صحيحة.');
    }

    const scheduledFor = new Date(Date.now() + DELETION_GRACE_DAYS * 86_400_000).toISOString();

    await this.db.transaction(async (tx) => {
      await this.assertNotLastSuperAdmin(String(user.id), tx);
      await tx.query(
        `UPDATE users SET account_status = 'deletion_scheduled', updated_at = NOW() WHERE id = $1`,
        [user.id],
      );
      await tx.query(
        `UPDATE account_lifecycle_requests
         SET request_status = 'cancelled', processed_at = NOW()
         WHERE user_id = $1 AND request_type = 'permanent_delete' AND request_status = 'pending'`,
        [user.id],
      );
      await tx.query(
        `INSERT INTO account_lifecycle_requests (user_id, request_type, request_status, scheduled_for)
         VALUES ($1, 'permanent_delete', 'pending', $2)`,
        [user.id, scheduledFor],
      );
      await this.audit.record(
        {
          actorUserId: String(user.id),
          actorRoleSnapshot: this.authz.highestRole(auth.roles) ?? 'USER',
          actionCode: 'ACCOUNT_DELETION_SCHEDULED',
          targetType: 'user',
          targetId: String(user.id),
          beforeData: { accountStatus: user.account_status },
          afterData: { accountStatus: 'deletion_scheduled', scheduledFor },
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );
    });

    return { accountStatus: 'deletion_scheduled', scheduledFor, graceDays: DELETION_GRACE_DAYS };
  }

  async cancelPermanentDeletion(auth: AuthContext, ctx: RequestContext) {
    return this.db.transaction(async (tx) => {
      const userRes = await tx.query<UserRow>(`SELECT * FROM users WHERE id = $1 FOR UPDATE`, [auth.userId]);
      if (userRes.rows.length === 0) throw Errors.unauthorized();
      const user = userRes.rows[0];
      if (user.account_status !== 'deletion_scheduled') {
        throw Errors.conflict('NO_PENDING_DELETION', 'No pending permanent deletion request found.', 'لا يوجد طلب حذف نهائي معلق.');
      }

      await tx.query(`UPDATE users SET account_status = 'active', updated_at = NOW() WHERE id = $1`, [user.id]);
      await tx.query(
        `UPDATE account_lifecycle_requests
         SET request_status = 'cancelled', processed_at = NOW()
         WHERE user_id = $1 AND request_type = 'permanent_delete' AND request_status = 'pending'`,
        [user.id],
      );
      await this.audit.record(
        {
          actorUserId: String(user.id),
          actorRoleSnapshot: this.authz.highestRole(auth.roles) ?? 'USER',
          actionCode: 'ACCOUNT_DELETION_CANCELLED',
          targetType: 'user',
          targetId: String(user.id),
          beforeData: { accountStatus: 'deletion_scheduled' },
          afterData: { accountStatus: 'active' },
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );
      return { accountStatus: 'active', cancelled: true };
    });
  }

  /**
   * Executes PII anonymization for a scheduled deletion while preserving
   * referential integrity and immutable >= 180-day audit trails (FR-07 + NFR-13).
   */
  async executeAccountAnonymization(actor: AuthContext, targetUserId: string, ctx: RequestContext) {
    const scrubPasswordHash = await this.crypto.hashPassword(this.crypto.generateOpaqueToken(32));

    return this.db.transaction(async (tx) => {
      const userRes = await tx.query<UserRow>(`SELECT * FROM users WHERE id = $1 FOR UPDATE`, [targetUserId]);
      if (userRes.rows.length === 0) {
        throw Errors.notFound('User not found.', 'المستخدم غير موجود.');
      }
      const user = userRes.rows[0];
      if (user.account_status === 'deleted_anonymized') {
        throw Errors.conflict('ALREADY_ANONYMIZED', 'Account is already anonymized.', 'تمت إزالة هوية الحساب مسبقًا.');
      }
      if (user.account_status !== 'deletion_scheduled') {
        throw Errors.conflict(
          'ACCOUNT_NOT_SCHEDULED_FOR_DELETION',
          'Only accounts in deletion_scheduled state can be anonymized.',
          'لا يمكن تنفيذ إزالة الهوية إلا لحساب مجدول للحذف النهائي.',
        );
      }

      const anonUsername = `deleted_user_${user.id}`;
      await tx.query(
        `UPDATE users
         SET full_name = 'مستخدم محذوف',
             full_name_normalized_ar = NULL,
             username = $2,
             email = NULL,
             phone_e164 = NULL,
             password_hash = $3,
             birth_date = NULL,
             gender = NULL,
             bio = NULL,
             avatar_media_id = NULL,
             cover_media_id = NULL,
             city = NULL,
             work_title = NULL,
             website_url = NULL,
             phone_verified_at = NULL,
             email_verified_at = NULL,
             account_status = 'deleted_anonymized',
             security_version = security_version + 1,
             anonymized_at = NOW(),
             updated_at = NOW()
         WHERE id = $1`,
        [user.id, anonUsername, scrubPasswordHash],
      );

      await tx.query(`UPDATE user_sessions SET revoked_at = NOW(), revoke_reason = 'anonymized' WHERE user_id = $1 AND revoked_at IS NULL`, [
        user.id,
      ]);
      await tx.query(`DELETE FROM verification_tokens WHERE user_id = $1`, [user.id]);
      await tx.query(`DELETE FROM two_factor_settings WHERE user_id = $1`, [user.id]);
      await tx.query(`DELETE FROM two_factor_recovery_codes WHERE user_id = $1`, [user.id]);
      await tx.query(`DELETE FROM user_roles WHERE user_id = $1`, [user.id]);
      await tx.query(`DELETE FROM friendships WHERE user_one_id = $1::bigint OR user_two_id = $1::bigint`, [user.id]);
      await tx.query(`DELETE FROM follows WHERE follower_user_id = $1::bigint OR followed_user_id = $1::bigint`, [user.id]);
      await tx.query(`DELETE FROM friend_requests WHERE sender_user_id = $1::bigint OR receiver_user_id = $1::bigint`, [user.id]);
      await tx.query(`DELETE FROM blocks WHERE blocker_user_id = $1::bigint OR blocked_user_id = $1::bigint`, [user.id]);
      await tx.query(`DELETE FROM user_privacy_settings WHERE user_id = $1::bigint`, [user.id]);
      await tx.query(
        `UPDATE posts SET status = 'deleted_by_author', updated_at = NOW() WHERE author_user_id = $1::bigint AND status = 'published'`,
        [user.id],
      );
      await tx.query(
        `UPDATE account_lifecycle_requests
         SET request_status = 'completed', processed_at = NOW()
         WHERE user_id = $1 AND request_type = 'permanent_delete' AND request_status = 'pending'`,
        [user.id],
      );

      await this.audit.record(
        {
          actorUserId: actor.userId,
          actorRoleSnapshot: this.authz.highestRole(actor.roles),
          actionCode: 'ACCOUNT_ANONYMIZED',
          targetType: 'user',
          targetId: String(user.id),
          reason: 'Completed scheduled permanent deletion with PII anonymization while preserving audit integrity.',
          beforeData: { accountStatus: user.account_status },
          afterData: { accountStatus: 'deleted_anonymized', anonymizedUsername: anonUsername },
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );
      await this.eventBus.disconnectUser(tx, String(user.id), 'ACCOUNT_DELETED');

      return { userId: String(user.id), accountStatus: 'deleted_anonymized', anonymizedUsername: anonUsername };
    });
  }
}
