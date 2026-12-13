import 'dotenv/config';
import path from 'path';

export type VerificationMode = 'email_or_phone' | 'phone_required' | 'both';
export type DatabaseDriver = 'pglite' | 'pg';
export type RealtimePubSubMode = 'memory' | 'pg_notify';

const PG_IDENT_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  corsOrigin: string;
  databaseDriver: DatabaseDriver;
  pgliteDataDir: string;
  databaseUrl: string | undefined;
  realtimePubSub: RealtimePubSubMode;
  realtimePgChannel: string;
  jwtAccessSecret: string;
  tokenHmacSecret: string;
  totpEncryptionKeyHex: string;
  authVerificationMode: VerificationMode;
  accessTokenTtlSeconds: number;
  refreshTokenTtlDays: number;
  exposeDevVerificationTokens: boolean;
  /** Approved CHAT-DEC-08 Option A configurable messaging & calling rate-limit defaults */
  messagingRateLimits: {
    burstMax: number;
    burstWindowSeconds: number;
    hourlyMax: number;
    hourlyWindowSeconds: number;
    requestDailyMax: number;
    requestDailyWindowSeconds: number;
    callInviteMinuteMax: number;
    callInviteHourlyMax: number;
  };
  /** Approved CHAT-DEC-06 & CHAT-DEC-12 media quota & fail-closed malware scanning config */
  mediaScanner: {
    mode: 'clamav' | 'dev_noop';
    clamAvHost: string;
    clamAvPort: number;
    clamAvTimeoutMs: number;
    chatQuotaBytes: number;
  };
  /** Approved Phase 2H 1:1 calling & ephemeral Coturn TURN config */
  calling: {
    turnUrls: string[];
    turnSharedSecret: string;
    turnCredentialTtlSeconds: number;
    ringTimeoutSeconds: number;
  };
  bootstrapSuperAdmin?: {
    email: string;
    username: string;
    password: string;
    fullName: string;
  };
}

const DEFAULT_DEV_JWT = 'yamna-dev-jwt-secret-change-in-production-32bytes!';
const DEFAULT_DEV_HMAC = 'yamna-dev-hmac-secret-change-in-production-32bytes!';
const DEFAULT_DEV_TOTP_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const nodeEnvRaw = overrides.nodeEnv ?? process.env.NODE_ENV ?? 'development';
  const nodeEnv: AppConfig['nodeEnv'] =
    nodeEnvRaw === 'production' || nodeEnvRaw === 'test' ? nodeEnvRaw : 'development';

  const databaseDriver: DatabaseDriver =
    (overrides.databaseDriver ?? (process.env.DATABASE_DRIVER as DatabaseDriver)) ||
    (process.env.DATABASE_URL ? 'pg' : 'pglite');

  const databaseUrl = overrides.databaseUrl ?? process.env.DATABASE_URL;

  const pubsubRaw = overrides.realtimePubSub ?? (process.env.REALTIME_PUBSUB as RealtimePubSubMode) ?? 'memory';
  const realtimePubSub: RealtimePubSubMode = pubsubRaw === 'pg_notify' ? 'pg_notify' : 'memory';
  const realtimePgChannel = (
    overrides.realtimePgChannel ??
    process.env.REALTIME_PG_CHANNEL ??
    'yamna_realtime_events'
  ).trim();

  if (!PG_IDENT_PATTERN.test(realtimePgChannel)) {
    throw new Error(
      `FATAL: Invalid REALTIME_PG_CHANNEL "${realtimePgChannel}". Must match /^[a-z_][a-z0-9_]{0,62}$/.`,
    );
  }

  // Requirement 22 safety gate: NEVER activate multi-replica pg_notify without verified PostgreSQL config
  if (realtimePubSub === 'pg_notify' && (databaseDriver !== 'pg' || !databaseUrl)) {
    throw new Error(
      'FATAL: REALTIME_PUBSUB=pg_notify requires DATABASE_DRIVER=pg and a configured DATABASE_URL.',
    );
  }

  const jwtAccessSecret = overrides.jwtAccessSecret ?? process.env.JWT_ACCESS_SECRET ?? DEFAULT_DEV_JWT;
  const tokenHmacSecret = overrides.tokenHmacSecret ?? process.env.TOKEN_HMAC_SECRET ?? DEFAULT_DEV_HMAC;
  const totpEncryptionKeyHex =
    overrides.totpEncryptionKeyHex ?? process.env.TOTP_ENCRYPTION_KEY ?? DEFAULT_DEV_TOTP_KEY;

  if (nodeEnv === 'production') {
    if (
      jwtAccessSecret === DEFAULT_DEV_JWT ||
      tokenHmacSecret === DEFAULT_DEV_HMAC ||
      totpEncryptionKeyHex === DEFAULT_DEV_TOTP_KEY
    ) {
      throw new Error('FATAL: Default development secrets cannot be used in production.');
    }
    if (totpEncryptionKeyHex.length !== 64) {
      throw new Error('FATAL: TOTP_ENCRYPTION_KEY must be a 64-character hex string (32 bytes).');
    }
  }

  const verificationModeRaw =
    overrides.authVerificationMode ?? (process.env.AUTH_VERIFICATION_MODE as VerificationMode) ?? 'email_or_phone';
  const authVerificationMode: VerificationMode =
    verificationModeRaw === 'phone_required' || verificationModeRaw === 'both'
      ? verificationModeRaw
      : 'email_or_phone';

  const pgliteDataDir =
    overrides.pgliteDataDir ??
    (nodeEnv === 'test'
      ? 'memory://'
      : path.resolve(process.cwd(), process.env.PGLITE_DATA_DIR || './.data/yamna-pg'));

  const exposeDevVerificationTokens =
    overrides.exposeDevVerificationTokens ??
    (nodeEnv !== 'production' && (process.env.EXPOSE_DEV_VERIFICATION_TOKENS ?? 'true') === 'true');

  let bootstrapSuperAdmin = overrides.bootstrapSuperAdmin;
  if (!bootstrapSuperAdmin && process.env.BOOTSTRAP_SUPER_ADMIN_EMAIL && process.env.BOOTSTRAP_SUPER_ADMIN_PASSWORD) {
    bootstrapSuperAdmin = {
      email: process.env.BOOTSTRAP_SUPER_ADMIN_EMAIL,
      username: process.env.BOOTSTRAP_SUPER_ADMIN_USERNAME || 'yamna_root',
      password: process.env.BOOTSTRAP_SUPER_ADMIN_PASSWORD,
      fullName: process.env.BOOTSTRAP_SUPER_ADMIN_NAME || 'مدير النظام الأعلى',
    };
  }

  const mediaScannerModeRaw =
    overrides.mediaScanner?.mode ??
    (process.env.MEDIA_SCANNER_MODE as 'clamav' | 'dev_noop' | undefined) ??
    (nodeEnv === 'production' ? 'clamav' : 'dev_noop');
  const mediaScannerMode: 'clamav' | 'dev_noop' =
    mediaScannerModeRaw === 'clamav' ? 'clamav' : 'dev_noop';

  if (nodeEnv === 'production' && mediaScannerMode !== 'clamav') {
    throw new Error(
      'FATAL: NoOpDevScannerAdapter is forbidden in production (CHAT-DEC-12 fail-closed quarantine-then-scan required).',
    );
  }

  const turnSharedSecret =
    overrides.calling?.turnSharedSecret ??
    process.env.TURN_SHARED_SECRET ??
    'yamna-dev-turn-hmac-secret-change-in-production!';
  if (
    nodeEnv === 'production' &&
    turnSharedSecret === 'yamna-dev-turn-hmac-secret-change-in-production!'
  ) {
    throw new Error('FATAL: Default development TURN_SHARED_SECRET cannot be used in production.');
  }

  const turnUrls =
    overrides.calling?.turnUrls ??
    (process.env.TURN_URLS
      ? process.env.TURN_URLS.split(',')
          .map((u) => u.trim())
          .filter(Boolean)
      : ['stun:stun.l.google.com:19302', 'turn:turn.yamna.local:3478?transport=udp', 'turns:turn.yamna.local:5349?transport=tcp']);

  return {
    nodeEnv,
    port: overrides.port ?? Number(process.env.PORT || 4000),
    corsOrigin: overrides.corsOrigin ?? (process.env.CORS_ORIGIN || 'http://localhost:3000'),
    databaseDriver,
    pgliteDataDir,
    databaseUrl,
    realtimePubSub,
    realtimePgChannel,
    jwtAccessSecret,
    tokenHmacSecret,
    totpEncryptionKeyHex,
    authVerificationMode,
    accessTokenTtlSeconds: overrides.accessTokenTtlSeconds ?? Number(process.env.ACCESS_TOKEN_TTL_SECONDS || 900),
    refreshTokenTtlDays: overrides.refreshTokenTtlDays ?? Number(process.env.REFRESH_TOKEN_TTL_DAYS || 30),
    exposeDevVerificationTokens,
    messagingRateLimits: {
      burstMax: overrides.messagingRateLimits?.burstMax ?? parsePositiveInt(process.env.MESSAGING_BURST_LIMIT, 20),
      burstWindowSeconds:
        overrides.messagingRateLimits?.burstWindowSeconds ??
        parsePositiveInt(process.env.MESSAGING_BURST_WINDOW_SECONDS, 60),
      hourlyMax: overrides.messagingRateLimits?.hourlyMax ?? parsePositiveInt(process.env.MESSAGING_HOURLY_LIMIT, 300),
      hourlyWindowSeconds:
        overrides.messagingRateLimits?.hourlyWindowSeconds ??
        parsePositiveInt(process.env.MESSAGING_HOURLY_WINDOW_SECONDS, 3600),
      requestDailyMax:
        overrides.messagingRateLimits?.requestDailyMax ?? parsePositiveInt(process.env.MESSAGE_REQUEST_DAILY_LIMIT, 10),
      requestDailyWindowSeconds:
        overrides.messagingRateLimits?.requestDailyWindowSeconds ??
        parsePositiveInt(process.env.MESSAGE_REQUEST_DAILY_WINDOW_SECONDS, 86400),
      callInviteMinuteMax:
        overrides.messagingRateLimits?.callInviteMinuteMax ??
        parsePositiveInt(process.env.CALL_INVITE_MINUTE_LIMIT, 5),
      callInviteHourlyMax:
        overrides.messagingRateLimits?.callInviteHourlyMax ??
        parsePositiveInt(process.env.CALL_INVITE_HOURLY_LIMIT, 30),
    },
    mediaScanner: {
      mode: mediaScannerMode,
      clamAvHost: overrides.mediaScanner?.clamAvHost ?? (process.env.CLAMAV_HOST || '127.0.0.1'),
      clamAvPort: overrides.mediaScanner?.clamAvPort ?? parsePositiveInt(process.env.CLAMAV_PORT, 3310),
      clamAvTimeoutMs: overrides.mediaScanner?.clamAvTimeoutMs ?? parsePositiveInt(process.env.CLAMAV_TIMEOUT_MS, 15000),
      chatQuotaBytes:
        overrides.mediaScanner?.chatQuotaBytes ?? parsePositiveInt(process.env.CHAT_MEDIA_QUOTA_BYTES, 1_073_741_824),
    },
    calling: {
      turnUrls,
      turnSharedSecret,
      turnCredentialTtlSeconds:
        overrides.calling?.turnCredentialTtlSeconds ?? parsePositiveInt(process.env.TURN_CREDENTIAL_TTL_SECONDS, 600),
      ringTimeoutSeconds:
        overrides.calling?.ringTimeoutSeconds ?? parsePositiveInt(process.env.CALL_RING_TIMEOUT_SECONDS, 45),
    },
    bootstrapSuperAdmin,
  };
}
