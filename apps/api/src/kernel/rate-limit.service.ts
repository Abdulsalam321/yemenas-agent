import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService, DbExecutor } from './database.service';
import { Errors } from './errors';

export interface MessagingQuotaOptions {
  bucketKey: string;
  maxCount: number;
  windowSeconds: number;
  errorCode: string;
  messages: { en: string; ar: string };
}

export interface MessagingQuotaResult {
  requestCount: number;
  windowStartedAt: string;
  windowExpiresAt: string;
}

const MESSAGING_BUCKET_PREFIX_PATTERN = /^(?:msg:(?:burst|hourly|req_daily)|call:(?:invite_min|invite_hr)):[a-zA-Z0-9_-]{1,64}$/;

interface RateLimitRow {
  bucket_key: string;
  failed_count: number;
  escalation_level: number;
  window_started_at: string | Date;
  locked_until: string | Date | null;
}

const LOGIN_MAX_FAILURES = 5;
const LOGIN_BASE_LOCK_MINUTES = 15;
const LOGIN_MAX_LOCK_MINUTES = 24 * 60; // 24h cap — NEVER permanent lock (NFR-02)
const OTP_MAX_PER_HOUR = 3;

@Injectable()
export class RateLimitService {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  /**
   * Checks one or more buckets (account + IP). Throws 429 with Retry-After if locked.
   */
  async assertNotLocked(bucketKeys: string[], errorCode = 'AUTH_RATE_LIMITED'): Promise<void> {
    if (bucketKeys.length === 0) return;

    const now = Date.now();
    const res = await this.db.query<RateLimitRow>(
      `SELECT bucket_key, failed_count, escalation_level, window_started_at, locked_until
       FROM auth_rate_limits
       WHERE bucket_key = ANY($1::text[])`,
      [bucketKeys],
    );

    let maxRetrySec = 0;
    for (const row of res.rows) {
      if (row.locked_until) {
        const untilMs = new Date(row.locked_until).getTime();
        if (untilMs > now) {
          const sec = Math.ceil((untilMs - now) / 1000);
          if (sec > maxRetrySec) maxRetrySec = sec;
        }
      }
    }

    if (maxRetrySec > 0) {
      throw Errors.rateLimited(
        errorCode,
        maxRetrySec,
        `Too many failed attempts. Please wait ${maxRetrySec} seconds before retrying.`,
        `تم تجاوز عدد المحاولات المسموح به. يرجى الانتظار ${maxRetrySec} ثانية قبل إعادة المحاولة.`,
      );
    }
  }

  /**
   * Records a failed login or OTP verification attempt.
   * After 5 consecutive failures -> locks for 15 minutes, doubling on repeated cycles (NFR-02).
   */
  async recordFailure(bucketKeys: string[]): Promise<{ locked: boolean; retryAfterSeconds?: number }> {
    let maxRetrySec = 0;

    for (const key of bucketKeys) {
      const res = await this.db.query<RateLimitRow>(
        `SELECT bucket_key, failed_count, escalation_level, window_started_at, locked_until
         FROM auth_rate_limits
         WHERE bucket_key = $1`,
        [key],
      );

      const now = new Date();
      if (res.rows.length === 0) {
        await this.db.query(
          `INSERT INTO auth_rate_limits (bucket_key, failed_count, escalation_level, window_started_at, locked_until, updated_at)
           VALUES ($1, 1, 0, $2, NULL, $2)`,
          [key, now.toISOString()],
        );
        continue;
      }

      const row = res.rows[0];
      const windowAgeHours = (now.getTime() - new Date(row.window_started_at).getTime()) / 3_600_000;
      const baseFailures = windowAgeHours >= 24 ? 0 : row.failed_count;
      const baseEscalation = windowAgeHours >= 24 ? 0 : row.escalation_level;
      const nextFailures = baseFailures + 1;

      if (nextFailures >= LOGIN_MAX_FAILURES) {
        const lockMinutes = Math.min(
          LOGIN_BASE_LOCK_MINUTES * Math.pow(2, baseEscalation),
          LOGIN_MAX_LOCK_MINUTES,
        );
        const lockedUntil = new Date(now.getTime() + lockMinutes * 60_000);
        const retrySec = lockMinutes * 60;
        if (retrySec > maxRetrySec) maxRetrySec = retrySec;

        await this.db.query(
          `UPDATE auth_rate_limits
           SET failed_count = 0,
               escalation_level = $2,
               window_started_at = $3,
               locked_until = $4,
               updated_at = $3
           WHERE bucket_key = $1`,
          [key, baseEscalation + 1, now.toISOString(), lockedUntil.toISOString()],
        );
      } else {
        await this.db.query(
          `UPDATE auth_rate_limits
           SET failed_count = $2,
               escalation_level = $3,
               window_started_at = $4,
               updated_at = $5
           WHERE bucket_key = $1`,
          [
            key,
            nextFailures,
            baseEscalation,
            windowAgeHours >= 24 ? now.toISOString() : new Date(row.window_started_at).toISOString(),
            now.toISOString(),
          ],
        );
      }
    }

    return maxRetrySec > 0 ? { locked: true, retryAfterSeconds: maxRetrySec } : { locked: false };
  }

  async clearBuckets(bucketKeys: string[]): Promise<void> {
    if (bucketKeys.length === 0) return;
    await this.db.query(`DELETE FROM auth_rate_limits WHERE bucket_key = ANY($1::text[])`, [bucketKeys]);
  }

  /**
   * Enforces max 3 OTP requests per rolling hour per phone/user (NFR-02).
   */
  async assertAndConsumeHourlyQuota(
    bucketKey: string,
    maxPerHour = OTP_MAX_PER_HOUR,
    errorCode = 'OTP_RATE_LIMIT_EXCEEDED',
    messages?: { en: string; ar: string },
  ): Promise<void> {
    const now = new Date();
    const res = await this.db.query<RateLimitRow>(
      `SELECT bucket_key, failed_count, escalation_level, window_started_at, locked_until
       FROM auth_rate_limits
       WHERE bucket_key = $1`,
      [bucketKey],
    );

    if (res.rows.length === 0) {
      await this.db.query(
        `INSERT INTO auth_rate_limits (bucket_key, failed_count, escalation_level, window_started_at, locked_until, updated_at)
         VALUES ($1, 1, 0, $2, NULL, $2)`,
        [bucketKey, now.toISOString()],
      );
      return;
    }

    const row = res.rows[0];
    const windowStartMs = new Date(row.window_started_at).getTime();
    const elapsedMs = now.getTime() - windowStartMs;
    const oneHourMs = 3_600_000;

    if (elapsedMs >= oneHourMs) {
      await this.db.query(
        `UPDATE auth_rate_limits
         SET failed_count = 1, window_started_at = $2, updated_at = $2
         WHERE bucket_key = $1`,
        [bucketKey, now.toISOString()],
      );
      return;
    }

    if (row.failed_count >= maxPerHour) {
      const retryAfterSeconds = Math.max(1, Math.ceil((oneHourMs - elapsedMs) / 1000));
      throw Errors.rateLimited(
        errorCode,
        retryAfterSeconds,
        messages?.en ?? `Maximum of ${maxPerHour} verification requests per hour exceeded.`,
        messages?.ar ?? `تم بلوغ الحد الأقصى (${maxPerHour} طلبات رمز تحقق في الساعة). يرجى المحاولة لاحقًا.`,
      );
    }

    await this.db.query(
      `UPDATE auth_rate_limits
       SET failed_count = failed_count + 1, updated_at = $2
       WHERE bucket_key = $1`,
      [bucketKey, now.toISOString()],
    );
  }

  /**
   * Atomically checks and consumes 1 unit from an isolated messaging fixed-window bucket
   * stored strictly in `messaging_rate_limits` (R-15: physically isolated from `auth_rate_limits`).
   *
   * Safe under concurrent multi-replica requests (PostgreSQL EvalPlanQual) and inside
   * transactions / SAVEPOINTs (e.g. R-13 rollback on 23505 duplicate fallback).
   */
  async assertAndConsumeMessagingQuota(
    exec: DbExecutor,
    opts: MessagingQuotaOptions,
  ): Promise<MessagingQuotaResult> {
    if (!MESSAGING_BUCKET_PREFIX_PATTERN.test(opts.bucketKey)) {
      throw new Error(`Invalid messaging rate-limit bucket key: ${opts.bucketKey}`);
    }
    const maxCount = Math.max(1, Math.floor(opts.maxCount));
    const windowSeconds = Math.max(1, Math.floor(opts.windowSeconds));

    const res = await exec.query<{
      request_count: number;
      window_started_at: string | Date;
      window_expires_at: string | Date;
    }>(
      `INSERT INTO messaging_rate_limits (
         bucket_key, request_count, window_started_at, window_expires_at, updated_at
       )
       VALUES (
         $1, 1, NOW(), NOW() + make_interval(secs => $2::int), NOW()
       )
       ON CONFLICT (bucket_key) DO UPDATE
       SET
         request_count = CASE
           WHEN messaging_rate_limits.window_expires_at <= NOW() THEN 1
           ELSE messaging_rate_limits.request_count + 1
         END,
         window_started_at = CASE
           WHEN messaging_rate_limits.window_expires_at <= NOW() THEN NOW()
           ELSE messaging_rate_limits.window_started_at
         END,
         window_expires_at = CASE
           WHEN messaging_rate_limits.window_expires_at <= NOW()
             THEN NOW() + make_interval(secs => $2::int)
           ELSE messaging_rate_limits.window_expires_at
         END,
         updated_at = NOW()
       WHERE messaging_rate_limits.window_expires_at <= NOW()
          OR messaging_rate_limits.request_count < $3
       RETURNING request_count, window_started_at, window_expires_at`,
      [opts.bucketKey, windowSeconds, maxCount],
    );

    if (res.rows.length > 0) {
      const row = res.rows[0];
      return {
        requestCount: Number(row.request_count),
        windowStartedAt: new Date(row.window_started_at).toISOString(),
        windowExpiresAt: new Date(row.window_expires_at).toISOString(),
      };
    }

    const retryRes = await exec.query<{ retry_after_seconds: number }>(
      `SELECT GREATEST(1, CEIL(EXTRACT(EPOCH FROM (window_expires_at - NOW()))))::int AS retry_after_seconds
       FROM messaging_rate_limits
       WHERE bucket_key = $1`,
      [opts.bucketKey],
    );
    const retryAfterSeconds = Math.max(1, Number(retryRes.rows[0]?.retry_after_seconds ?? 1));

    throw Errors.rateLimited(opts.errorCode, retryAfterSeconds, opts.messages.en, opts.messages.ar);
  }

  /**
   * Bounded batched cleanup of expired `messaging_rate_limits` rows using
   * `idx_messaging_rate_limits_expires`. Never touches `auth_rate_limits`.
   */
  async purgeExpiredMessagingBuckets(limit = 1000, graceMinutes = 60, exec: DbExecutor = this.db): Promise<number> {
    const safeLimit = Math.min(Math.max(Math.floor(limit), 1), 1000);
    const safeGraceMinutes = Math.min(Math.max(Math.floor(graceMinutes), 0), 1440);

    const res = await exec.query(
      `DELETE FROM messaging_rate_limits
       WHERE bucket_key IN (
         SELECT bucket_key
         FROM messaging_rate_limits
         WHERE window_expires_at < NOW() - make_interval(mins => $1::int)
         ORDER BY window_expires_at ASC
         LIMIT $2
       )`,
      [safeGraceMinutes, safeLimit],
    );
    return res.rowCount;
  }
}
