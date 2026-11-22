import { Inject, Injectable } from '@nestjs/common';
import { CryptoService } from '../../kernel/crypto.service';
import { DatabaseService } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { AuthContext } from '../../kernel/request-context';
import { AuthorizationService } from './authorization.service';

/**
 * Transport-agnostic session authenticator shared by HTTP `AuthGuard` and future
 * non-HTTP transports (e.g. WebSocket handshake authentication).
 *
 * Enforces every security invariant identically:
 *  - HS256 JWT signature, issuer, audience & expiry verification
 *  - User existence & `security_version` match
 *  - Active, unrevoked, unexpired `user_sessions` row verification
 *  - Expired temporary restriction auto-clear
 *  - Account lifecycle status gates (`suspended`, `deleted_anonymized`, `deactivated`)
 *  - Authoritative RBAC roles & permissions hydration
 */
@Injectable()
export class SessionAuthenticatorService {
  constructor(
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
  ) {}

  async authenticateAccessToken(rawToken: string): Promise<AuthContext> {
    const token = rawToken.trim();
    if (!token) {
      throw Errors.unauthorized('AUTH_MISSING_TOKEN', 'Missing Bearer access token.', 'رمز الوصول مفقود.');
    }

    const payload = this.crypto.verifyAccessToken(token);
    if (!payload) {
      throw Errors.unauthorized(
        'AUTH_INVALID_TOKEN',
        'Invalid or expired access token.',
        'رمز الوصول غير صالح أو منتهي الصلاحية.',
      );
    }

    return this.authenticateSessionClaims(payload);
  }

  /**
   * Validates a short-lived, media-scoped stream ticket against cryptographic signature,
   * exact `mediaId` binding, and LIVE user/session/security_version/account-status state.
   */
  async authenticateMediaStreamTicket(rawTicket: string, expectedMediaId: string): Promise<AuthContext> {
    const ticket = rawTicket.trim();
    if (!ticket) {
      throw Errors.unauthorized(
        'AUTH_MISSING_STREAM_TICKET',
        'Missing media stream ticket.',
        'تذكرة بث الوسائط مفقودة.',
      );
    }

    const payload = this.crypto.verifyMediaStreamTicket(ticket);
    if (!payload || payload.mid !== expectedMediaId) {
      throw Errors.unauthorized(
        'AUTH_INVALID_STREAM_TICKET',
        'Invalid or expired media stream ticket.',
        'تذكرة بث الوسائط غير صالحة أو منتهية الصلاحية.',
      );
    }

    return this.authenticateSessionClaims(payload);
  }

  async authenticateSessionClaims(payload: { sub: string; sid: string; ver: number }): Promise<AuthContext> {
    const userRes = await this.db.query<{
      id: string | number;
      account_status: string;
      security_version: number;
      restricted_until: string | Date | null;
    }>(
      `SELECT id, account_status, security_version, restricted_until
       FROM users
       WHERE id = $1`,
      [payload.sub],
    );

    if (userRes.rows.length === 0) {
      throw Errors.unauthorized('AUTH_INVALID_TOKEN', 'Invalid access token.', 'رمز الوصول غير صالح.');
    }

    const user = userRes.rows[0];
    if (user.security_version !== payload.ver) {
      throw Errors.unauthorized(
        'AUTH_SESSION_INVALIDATED',
        'Session was invalidated due to a security update. Please sign in again.',
        'تم إنهاء الجلسة بسبب تحديث أمني، يرجى تسجيل الدخول مجددًا.',
      );
    }

    const sessionRes = await this.db.query<{
      id: string | number;
      revoked_at: string | Date | null;
      expires_at: string | Date;
    }>(
      `SELECT id, revoked_at, expires_at
       FROM user_sessions
       WHERE id = $1 AND user_id = $2`,
      [payload.sid, payload.sub],
    );

    if (sessionRes.rows.length === 0) {
      throw Errors.unauthorized('AUTH_SESSION_REVOKED', 'Session not found.', 'الجلسة غير صالحة.');
    }
    const session = sessionRes.rows[0];
    if (session.revoked_at !== null || new Date(session.expires_at).getTime() <= Date.now()) {
      throw Errors.unauthorized(
        'AUTH_SESSION_REVOKED',
        'Session has been revoked or expired.',
        'انتهت صلاحية الجلسة أو تم إبطالها.',
      );
    }

    // Automatically clear expired temporary restriction
    let effectiveStatus = user.account_status;
    if (
      effectiveStatus === 'restricted' &&
      user.restricted_until &&
      new Date(user.restricted_until).getTime() <= Date.now()
    ) {
      await this.db.query(
        `UPDATE users SET account_status = 'active', restricted_until = NULL, updated_at = NOW() WHERE id = $1`,
        [payload.sub],
      );
      effectiveStatus = 'active';
    }

    if (effectiveStatus === 'suspended') {
      throw Errors.forbidden('ACCOUNT_SUSPENDED', 'Account is suspended.', 'الحساب موقوف.');
    }
    if (effectiveStatus === 'deleted_anonymized') {
      throw Errors.forbidden('ACCOUNT_DELETED', 'Account has been deleted.', 'تم حذف الحساب نهائيًا.');
    }
    if (effectiveStatus === 'deactivated') {
      throw Errors.forbidden('ACCOUNT_DEACTIVATED', 'Account is deactivated.', 'الحساب معطل مؤقتًا.');
    }

    const { roles, permissions } = await this.authz.getUserRolesAndPermissions(String(user.id));

    return {
      userId: String(user.id),
      sessionId: String(session.id),
      accountStatus: effectiveStatus,
      securityVersion: user.security_version,
      roles,
      permissions,
    };
  }
}
