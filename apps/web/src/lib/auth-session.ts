import type { Lang } from './i18n';

export const ACCESS_STORAGE_KEY = 'yamna_access_token';
export const REFRESH_STORAGE_KEY = 'yamna_refresh_token';
export const REFRESH_LOCK_STORAGE_KEY = 'yamna_auth_refresh_lock_v1';
export const AUTH_EPOCH_STORAGE_KEY = 'yamna_auth_epoch_v1';
export const AUTH_LOCK_NAME = 'yamna_auth_refresh_v1';
export const AUTH_BROADCAST_CHANNEL = 'yamna_auth_sync_v1';

export const REFRESHABLE_401_CODES = new Set([
  'AUTH_INVALID_TOKEN',
  'AUTH_SESSION_REVOKED',
  'AUTH_SESSION_INVALIDATED',
]);

/**
 * Codes indicating the session was explicitly revoked or security_version bumped.
 * If another tab rotated the session while our request was in flight, waiting on
 * the cross-tab lock reveals a newer accessToken in storage (so we retry without
 * calling /auth/refresh). If NO newer accessToken appeared, we MUST NOT send the
 * revoked refresh token to /auth/refresh (which would trigger TOKEN_REUSE_DETECTED
 * and invalidate unrelated sessions).
 */
const REVOCATION_401_CODES = new Set(['AUTH_SESSION_REVOKED', 'AUTH_SESSION_INVALIDATED']);

export const TERMINAL_REFRESH_ERROR_CODES = new Set([
  'AUTH_INVALID_REFRESH_TOKEN',
  'AUTH_REFRESH_EXPIRED',
  'TOKEN_REUSE_DETECTED',
  'ACCOUNT_NOT_ACTIVE',
  'ACCOUNT_SUSPENDED',
  'ACCOUNT_DELETED',
  'ACCOUNT_DEACTIVATED',
  'AUTH_SESSION_REVOKED',
  'AUTH_SESSION_INVALIDATED',
]);

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds?: number;
  sessionId?: string;
}

export interface RefreshErrorInfo {
  status: number;
  code: string;
  message: string;
  messageAr: string;
}

export class AuthSessionError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly messageAr: string;
  public readonly terminal: boolean;

  constructor(info: RefreshErrorInfo, terminal: boolean) {
    super(info.message);
    this.name = 'AuthSessionError';
    this.status = info.status;
    this.code = info.code;
    this.messageAr = info.messageAr;
    this.terminal = terminal;
  }
}

export type AuthSyncBroadcastMessage =
  | {
      type: 'tokens_updated';
      senderId: string;
      accessToken: string;
      refreshToken: string;
      epoch: number;
    }
  | {
      type: 'session_cleared';
      senderId: string;
      reason: string;
      epoch: number;
    };

export interface AuthSessionEvent {
  type: 'tokens_updated' | 'session_cleared';
  accessToken: string | null;
  refreshToken: string | null;
  reason?: string;
  fromRemoteTab?: boolean;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LockManagerLike {
  request<T>(name: string, options: { mode?: 'exclusive' | 'shared' }, callback: () => Promise<T>): Promise<T>;
}

export interface BroadcastChannelLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
  close(): void;
}

export interface RefreshExecutorResult {
  ok: true;
  data: TokenPair;
}

export interface RefreshExecutorFailure {
  ok: false;
  status: number;
  error: {
    code: string;
    message: string;
    messageAr: string;
  };
}

export type RefreshExecutor = (
  refreshToken: string,
  lang: Lang,
) => Promise<RefreshExecutorResult | RefreshExecutorFailure>;

export interface AuthSessionManagerOptions {
  apiBaseUrl: string;
  storage?: StorageLike | null;
  locks?: LockManagerLike | null;
  createBroadcastChannel?: (() => BroadcastChannelLike | null) | null;
  subscribeStorageEvent?: ((listener: (key: string | null) => void) => () => void) | null;
  refreshExecutor?: RefreshExecutor;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  fallbackLeaseTtlMs?: number;
  fallbackVerifyDelayMs?: number;
  fallbackMaxWaitMs?: number;
  fallbackPollIntervalMs?: number;
  expirySkewMs?: number;
}

interface FallbackLeaseRecord {
  ownerId: string;
  expiresAt: number;
}

const MAX_SUPERSEDED_CACHE = 24;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function generateInstanceId(random: () => number): string {
  const partA = Date.now().toString(36);
  const partB = Math.floor(random() * 1e9).toString(36);
  return `tab_${partA}_${partB}`;
}

/**
 * Best-effort base64url JWT `exp` parser used strictly as a client-side hint
 * to avoid firing doomed 401 bursts during page initialization.
 * Never trusted for security decisions (the API always verifies signatures).
 */
export function decodeJwtExpMs(token: string | null | undefined): number | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const decoded =
      typeof atob === 'function'
        ? atob(padded)
        : typeof Buffer !== 'undefined'
          ? Buffer.from(padded, 'base64').toString('utf8')
          : null;
    if (!decoded) return null;
    const payload = JSON.parse(decoded) as { exp?: unknown };
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return null;
    return payload.exp * 1000;
  } catch {
    return null;
  }
}

export function isJwtExpiredOrNearExpiry(
  token: string | null | undefined,
  nowMs = Date.now(),
  skewMs = 5_000,
): boolean {
  const expMs = decodeJwtExpMs(token);
  if (expMs === null) return false;
  return expMs <= nowMs + skewMs;
}

function createDefaultRefreshExecutor(apiBaseUrl: string): RefreshExecutor {
  return async (refreshToken: string, lang: Lang) => {
    const res = await fetch(`${apiBaseUrl}/auth/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept-Language': lang,
      },
      body: JSON.stringify({ refreshToken }),
      cache: 'no-store',
    });

    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      return {
        ok: false,
        status: res.status,
        error: {
          code: `HTTP_${res.status}`,
          message: res.statusText || 'Unexpected server response during token refresh.',
          messageAr: 'استجابة غير متوقعة من الخادم أثناء تجديد الجلسة.',
        },
      };
    }

    if (
      res.ok &&
      json &&
      typeof json === 'object' &&
      'ok' in json &&
      (json as { ok: unknown }).ok === true &&
      'data' in json
    ) {
      const data = (json as { data: Partial<TokenPair> }).data;
      if (typeof data?.accessToken === 'string' && typeof data?.refreshToken === 'string') {
        return {
          ok: true,
          data: {
            accessToken: data.accessToken,
            refreshToken: data.refreshToken,
            expiresInSeconds: data.expiresInSeconds,
            sessionId: data.sessionId,
          },
        };
      }
    }

    const err =
      json && typeof json === 'object' && 'error' in json && (json as { error?: unknown }).error
        ? ((json as { error: { code?: string; message?: string; messageAr?: string } }).error)
        : undefined;

    return {
      ok: false,
      status: res.status,
      error: {
        code: err?.code ?? `HTTP_${res.status}`,
        message: err?.message ?? (res.statusText || 'Failed to refresh session.'),
        messageAr: err?.messageAr ?? 'تعذّر تجديد الجلسة.',
      },
    };
  };
}

function getBrowserStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function getBrowserLocks(): LockManagerLike | null {
  if (typeof navigator === 'undefined') return null;
  const navLocks = (navigator as unknown as { locks?: LockManagerLike }).locks;
  if (navLocks && typeof navLocks.request === 'function') {
    return navLocks;
  }
  return null;
}

function createBrowserBroadcastChannel(): BroadcastChannelLike | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  try {
    return new BroadcastChannel(AUTH_BROADCAST_CHANNEL);
  } catch {
    return null;
  }
}

function subscribeBrowserStorageEvent(listener: (key: string | null) => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => undefined;
  }
  const handler = (ev: StorageEvent) => {
    listener(ev.key);
  };
  window.addEventListener('storage', handler);
  return () => window.removeEventListener('storage', handler);
}

/**
 * Coordinates single-flight JWT refresh within a tab and exclusive refresh across
 * multiple browser tabs to prevent refresh-token replay (`TOKEN_REUSE_DETECTED`).
 *
 * Locking strategy:
 *  1. In-tab single-flight promise mutex (`inFlightRefresh`) coalesces all concurrent
 *     401s, initializations, and manual rotations inside the same tab.
 *  2. Cross-tab exclusive lock uses `navigator.locks.request(AUTH_LOCK_NAME)` when
 *     supported, falling back to an optimistic write-then-verify `localStorage` lease
 *     with TTL, BroadcastChannel/storage wakeups, and stale-lease recovery.
 *  3. Double-checked locking re-reads storage after acquiring the lock so tabs that
 *     waited on another tab's rotation immediately adopt the new accessToken without
 *     calling `/auth/refresh` a second time.
 */
export class AuthSessionManager {
  private readonly instanceId: string;
  private readonly storage: StorageLike | null;
  private readonly locks: LockManagerLike | null;
  private readonly refreshExecutor: RefreshExecutor;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly fallbackLeaseTtlMs: number;
  private readonly fallbackVerifyDelayMs: number;
  private readonly fallbackMaxWaitMs: number;
  private readonly fallbackPollIntervalMs: number;
  private readonly expirySkewMs: number;

  private currentAccessToken: string | null = null;
  private currentRefreshToken: string | null = null;
  private supersededAccessTokens = new Set<string>();
  private sessionGeneration = 0;

  private inFlightRefresh: Promise<TokenPair | null> | null = null;
  private listeners = new Set<(event: AuthSessionEvent) => void>();
  private remoteWaiters = new Set<() => void>();

  private channel: BroadcastChannelLike | null = null;
  private channelListener: ((ev: { data: unknown }) => void) | null = null;
  private unsubscribeStorage: (() => void) | null = null;

  constructor(options: AuthSessionManagerOptions) {
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
    this.random = options.random ?? Math.random;
    this.instanceId = generateInstanceId(this.random);

    this.storage = options.storage !== undefined ? options.storage : getBrowserStorage();
    this.locks = options.locks !== undefined ? options.locks : getBrowserLocks();
    this.refreshExecutor = options.refreshExecutor ?? createDefaultRefreshExecutor(options.apiBaseUrl);

    this.fallbackLeaseTtlMs = options.fallbackLeaseTtlMs ?? 12_000;
    this.fallbackVerifyDelayMs = options.fallbackVerifyDelayMs ?? 24;
    this.fallbackMaxWaitMs = options.fallbackMaxWaitMs ?? 15_000;
    this.fallbackPollIntervalMs = options.fallbackPollIntervalMs ?? 60;
    this.expirySkewMs = options.expirySkewMs ?? 5_000;

    // Hydrate initial in-memory state from storage if available
    this.readTokensFromStorageIntoMemory(false);

    // Wire cross-tab BroadcastChannel listener
    const channelFactory =
      options.createBroadcastChannel !== undefined ? options.createBroadcastChannel : createBrowserBroadcastChannel;
    if (channelFactory) {
      this.channel = channelFactory();
      if (this.channel) {
        this.channelListener = (ev: { data: unknown }) => {
          this.handleBroadcastMessage(ev.data);
        };
        this.channel.addEventListener('message', this.channelListener);
      }
    }

    // Wire cross-tab `storage` event listener (covers Safari/fallback/non-BC environments)
    const storageSub =
      options.subscribeStorageEvent !== undefined ? options.subscribeStorageEvent : subscribeBrowserStorageEvent;
    if (storageSub) {
      this.unsubscribeStorage = storageSub((key) => {
        if (
          key === null ||
          key === ACCESS_STORAGE_KEY ||
          key === REFRESH_STORAGE_KEY ||
          key === REFRESH_LOCK_STORAGE_KEY ||
          key === AUTH_EPOCH_STORAGE_KEY
        ) {
          this.notifyRemoteWaiters();
          if (key === null || key === ACCESS_STORAGE_KEY || key === REFRESH_STORAGE_KEY) {
            this.syncFromStorage();
          }
        }
      });
    }
  }

  public dispose(): void {
    if (this.channel && this.channelListener) {
      this.channel.removeEventListener('message', this.channelListener);
      this.channel.close();
    }
    this.channel = null;
    this.channelListener = null;
    if (this.unsubscribeStorage) {
      this.unsubscribeStorage();
      this.unsubscribeStorage = null;
    }
    this.listeners.clear();
    this.remoteWaiters.clear();
  }

  public subscribe(listener: (event: AuthSessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getAccessToken(): string | null {
    return this.currentAccessToken;
  }

  public getRefreshToken(): string | null {
    return this.currentRefreshToken;
  }

  /**
   * Hydrates in-memory tokens from persistent storage and returns the pair if present.
   */
  public hydrateFromStorage(): TokenPair | null {
    this.readTokensFromStorageIntoMemory(false);
    if (this.currentAccessToken && this.currentRefreshToken) {
      return {
        accessToken: this.currentAccessToken,
        refreshToken: this.currentRefreshToken,
      };
    }
    return null;
  }

  /**
   * Passively syncs this tab's memory and React listeners with `localStorage`
   * (e.g., on `visibilitychange`, `focus`, or `storage` events) without issuing
   * any network refresh request.
   */
  public syncFromStorage(): void {
    this.readTokensFromStorageIntoMemory(true);
  }

  /**
   * If a caller still holds a React prop containing a recently superseded access token
   * from the active session, transparently upgrades it to the latest valid token.
   */
  public resolveAccessToken(providedToken: string | null | undefined): string | null {
    if (!providedToken) return null;
    if (this.currentAccessToken && this.supersededAccessTokens.has(providedToken)) {
      return this.currentAccessToken;
    }
    return providedToken;
  }

  /**
   * Stores fresh tokens (login, password change, manual rotation) and notifies
   * all listeners and other tabs.
   */
  public setTokens(accessToken: string, refreshToken: string, broadcast = true): void {
    const prevAccess = this.currentAccessToken;
    if (prevAccess && prevAccess !== accessToken) {
      this.trackSupersededToken(prevAccess);
    }
    this.currentAccessToken = accessToken;
    this.currentRefreshToken = refreshToken;
    this.sessionGeneration += 1;

    const epoch = this.bumpStorageEpoch();
    this.safeSetItem(ACCESS_STORAGE_KEY, accessToken);
    this.safeSetItem(REFRESH_STORAGE_KEY, refreshToken);

    if (broadcast) {
      this.postBroadcast({
        type: 'tokens_updated',
        senderId: this.instanceId,
        accessToken,
        refreshToken,
        epoch,
      });
    }

    this.emitEvent({
      type: 'tokens_updated',
      accessToken,
      refreshToken,
      fromRemoteTab: false,
    });
  }

  /**
   * Clears local session state and broadcasts `session_cleared` across tabs.
   * Increments `sessionGeneration` so any stale in-flight refresh cannot resurrect
   * a logged-out session.
   */
  public clearSession(reason = 'logout', broadcast = true): void {
    const hadSession = this.currentAccessToken !== null || this.currentRefreshToken !== null;
    if (this.currentAccessToken) {
      this.trackSupersededToken(this.currentAccessToken);
    }
    this.currentAccessToken = null;
    this.currentRefreshToken = null;
    this.inFlightRefresh = null;
    this.sessionGeneration += 1;

    const epoch = this.bumpStorageEpoch();
    this.safeRemoveItem(ACCESS_STORAGE_KEY);
    this.safeRemoveItem(REFRESH_STORAGE_KEY);

    if (broadcast) {
      this.postBroadcast({
        type: 'session_cleared',
        senderId: this.instanceId,
        reason,
        epoch,
      });
    }

    if (hadSession || reason !== 'logout') {
      this.emitEvent({
        type: 'session_cleared',
        accessToken: null,
        refreshToken: null,
        reason,
        fromRemoteTab: false,
      });
    }
  }

  /**
   * Ensures a usable access token during initialization (or optional proactive checks)
   * without triggering duplicate refreshes across concurrent callers or tabs.
   */
  public async ensureValidAccessToken(lang: Lang = 'ar'): Promise<string | null> {
    this.readTokensFromStorageIntoMemory(false);
    if (!this.currentRefreshToken) {
      return this.currentAccessToken;
    }

    if (
      this.currentAccessToken &&
      !isJwtExpiredOrNearExpiry(this.currentAccessToken, this.now(), this.expirySkewMs)
    ) {
      return this.currentAccessToken;
    }

    const pair = await this.coordinateRefresh({
      failedAccessToken: this.currentAccessToken,
      errorCode: 'AUTH_INVALID_TOKEN',
      lang,
      forceRotate: false,
    });
    return pair?.accessToken ?? null;
  }

  /**
   * Explicit user-initiated rotation (e.g. Security tab "Rotate Refresh Token" button).
   * Shares the exact same single-flight mutex and cross-tab lock as reactive 401 refresh.
   */
  public async rotateTokens(lang: Lang = 'ar'): Promise<TokenPair> {
    this.readTokensFromStorageIntoMemory(false);
    if (!this.currentRefreshToken) {
      throw new AuthSessionError(
        {
          status: 401,
          code: 'AUTH_MISSING_REFRESH_TOKEN',
          message: 'No active refresh token available.',
          messageAr: 'لا يوجد رمز تحديث نشط.',
        },
        true,
      );
    }

    const pair = await this.coordinateRefresh({
      failedAccessToken: this.currentAccessToken,
      errorCode: 'MANUAL_ROTATE',
      lang,
      forceRotate: true,
    });
    if (!pair) {
      throw new AuthSessionError(
        {
          status: 401,
          code: 'AUTH_SESSION_REVOKED',
          message: 'Session is no longer active.',
          messageAr: 'لم تعد الجلسة نشطة.',
        },
        true,
      );
    }
    return pair;
  }

  /**
   * Called by HTTP helpers upon receiving a 401 response for an authenticated request.
   * Returns a fresh accessToken (different from `failedAccessToken`) if recovery succeeded,
   * or `null` if the session is no longer valid / recovery is not applicable.
   */
  public async recoverFromUnauthorized(params: {
    failedAccessToken: string;
    errorCode: string;
    lang?: Lang;
  }): Promise<string | null> {
    const { failedAccessToken, errorCode, lang = 'ar' } = params;
    if (!REFRESHABLE_401_CODES.has(errorCode)) {
      return null;
    }

    // Fast path 1: in-memory token was already updated by another concurrent request or tab
    if (this.currentAccessToken && this.currentAccessToken !== failedAccessToken) {
      return this.currentAccessToken;
    }

    // Fast path 2: storage already holds a newer token written by another tab
    const storedAccess = this.safeGetItem(ACCESS_STORAGE_KEY);
    const storedRefresh = this.safeGetItem(REFRESH_STORAGE_KEY);
    if (storedAccess && storedRefresh && storedAccess !== failedAccessToken) {
      this.adoptTokensFromRemote(storedAccess, storedRefresh);
      return storedAccess;
    }

    // No refresh token in memory or storage -> cannot recover
    if (!storedRefresh && !this.currentRefreshToken) {
      return null;
    }

    const pair = await this.coordinateRefresh({
      failedAccessToken,
      errorCode,
      lang,
      forceRotate: false,
    });

    if (!pair || pair.accessToken === failedAccessToken) {
      return null;
    }
    return pair.accessToken;
  }

  /**
   * Single-flight in-tab mutex wrapping the cross-tab exclusive refresh routine.
   */
  private coordinateRefresh(params: {
    failedAccessToken: string | null;
    errorCode: string;
    lang: Lang;
    forceRotate: boolean;
  }): Promise<TokenPair | null> {
    if (this.inFlightRefresh) {
      return this.inFlightRefresh;
    }

    const startGeneration = this.sessionGeneration;
    const promise = this.runWithCrossTabLock(() =>
      this.executeLockedRefresh(params, startGeneration),
    ).finally(() => {
      if (this.inFlightRefresh === promise) {
        this.inFlightRefresh = null;
      }
    });

    this.inFlightRefresh = promise;
    return promise;
  }

  private async executeLockedRefresh(
    params: {
      failedAccessToken: string | null;
      errorCode: string;
      lang: Lang;
      forceRotate: boolean;
    },
    startGeneration: number,
  ): Promise<TokenPair | null> {
    // Abort immediately if the user explicitly logged out or re-authenticated locally while waiting
    if (this.sessionGeneration !== startGeneration) {
      if (this.currentAccessToken && this.currentRefreshToken) {
        return { accessToken: this.currentAccessToken, refreshToken: this.currentRefreshToken };
      }
      return null;
    }

    // Double-checked read inside the exclusive cross-tab lock
    const storedAccess = this.safeGetItem(ACCESS_STORAGE_KEY) ?? this.currentAccessToken;
    const storedRefresh = this.safeGetItem(REFRESH_STORAGE_KEY) ?? this.currentRefreshToken;

    // Another tab cleared the session while we waited for the lock
    if (!storedRefresh) {
      if (this.currentAccessToken || this.currentRefreshToken) {
        this.clearLocalStateOnly('session_cleared');
      }
      return null;
    }

    // Another tab already rotated tokens while we waited for the lock!
    if (
      !params.forceRotate &&
      storedAccess &&
      params.failedAccessToken &&
      storedAccess !== params.failedAccessToken
    ) {
      this.adoptTokensFromRemote(storedAccess, storedRefresh);
      return { accessToken: storedAccess, refreshToken: storedRefresh };
    }

    // If this was a proactive check and another tab already persisted a fresh JWT, reuse it
    if (
      !params.forceRotate &&
      !params.failedAccessToken &&
      storedAccess &&
      !isJwtExpiredOrNearExpiry(storedAccess, this.now(), this.expirySkewMs)
    ) {
      this.adoptTokensFromRemote(storedAccess, storedRefresh);
      return { accessToken: storedAccess, refreshToken: storedRefresh };
    }

    // CRITICAL SECURITY INVARIANT:
    // If AuthGuard returned AUTH_SESSION_REVOKED / AUTH_SESSION_INVALIDATED and NO other tab
    // rotated the token (even after waiting on the exclusive cross-tab lock), the session was
    // revoked externally (another device / logout-all / password reset).
    // Do NOT send the revoked refresh token to /auth/refresh (which would falsely trigger
    // TOKEN_REUSE_DETECTED and invalidate other valid sessions!). Clear local session safely.
    if (!params.forceRotate && REVOCATION_401_CODES.has(params.errorCode)) {
      this.clearSessionIfRefreshMatches(storedRefresh, params.errorCode);
      return null;
    }

    // Execute the single authoritative POST /auth/refresh call
    const result = await this.refreshExecutor(storedRefresh, params.lang);

    // Check generation again in case logout / fresh login occurred while fetch was in flight
    if (this.sessionGeneration !== startGeneration) {
      if (this.currentAccessToken && this.currentRefreshToken) {
        return { accessToken: this.currentAccessToken, refreshToken: this.currentRefreshToken };
      }
      return null;
    }

    if (result.ok) {
      // Guard against a fresh login in another tab replacing storage while this refresh was in flight
      const latestStoredRefresh = this.safeGetItem(REFRESH_STORAGE_KEY);
      if (latestStoredRefresh && latestStoredRefresh !== storedRefresh) {
        const latestStoredAccess = this.safeGetItem(ACCESS_STORAGE_KEY);
        if (latestStoredAccess) {
          this.adoptTokensFromRemote(latestStoredAccess, latestStoredRefresh);
          return { accessToken: latestStoredAccess, refreshToken: latestStoredRefresh };
        }
      }

      const { accessToken, refreshToken, expiresInSeconds, sessionId } = result.data;
      if (storedAccess && storedAccess !== accessToken) {
        this.trackSupersededToken(storedAccess);
      }
      if (params.failedAccessToken && params.failedAccessToken !== accessToken) {
        this.trackSupersededToken(params.failedAccessToken);
      }

      this.currentAccessToken = accessToken;
      this.currentRefreshToken = refreshToken;

      const epoch = this.bumpStorageEpoch();
      this.safeSetItem(ACCESS_STORAGE_KEY, accessToken);
      this.safeSetItem(REFRESH_STORAGE_KEY, refreshToken);

      this.postBroadcast({
        type: 'tokens_updated',
        senderId: this.instanceId,
        accessToken,
        refreshToken,
        epoch,
      });

      this.emitEvent({
        type: 'tokens_updated',
        accessToken,
        refreshToken,
        fromRemoteTab: false,
      });

      return { accessToken, refreshToken, expiresInSeconds, sessionId };
    }

    const isTerminal =
      result.status === 401 ||
      result.status === 403 ||
      TERMINAL_REFRESH_ERROR_CODES.has(result.error.code);

    if (isTerminal) {
      this.clearSessionIfRefreshMatches(storedRefresh, result.error.code);
    }

    throw new AuthSessionError(
      {
        status: result.status,
        code: result.error.code,
        message: result.error.message,
        messageAr: result.error.messageAr,
      },
      isTerminal,
    );
  }

  /**
   * Acquires an exclusive cross-tab lock via Web Locks API (`navigator.locks`) when
   * supported, or falls back to a verified `localStorage` lease with stale-lock recovery.
   */
  private async runWithCrossTabLock<T>(fn: () => Promise<T>): Promise<T> {
    if (this.locks) {
      return this.locks.request(AUTH_LOCK_NAME, { mode: 'exclusive' }, fn);
    }

    if (!this.storage) {
      return fn();
    }

    const ownerId = `${this.instanceId}_${Math.floor(this.random() * 1e9).toString(36)}`;
    const deadline = this.now() + this.fallbackMaxWaitMs;
    let acquired = false;

    while (!acquired) {
      const existing = this.readFallbackLease();
      const nowMs = this.now();

      if (!existing || existing.expiresAt <= nowMs) {
        const lease: FallbackLeaseRecord = {
          ownerId,
          expiresAt: nowMs + this.fallbackLeaseTtlMs,
        };
        this.safeSetItem(REFRESH_LOCK_STORAGE_KEY, JSON.stringify(lease));

        // Randomized verification window resolves simultaneous read-modify-write races
        const jitterMs = Math.floor(this.random() * Math.max(4, Math.floor(this.fallbackVerifyDelayMs / 2)));
        await this.sleep(this.fallbackVerifyDelayMs + jitterMs);

        const verified = this.readFallbackLease();
        if (verified && verified.ownerId === ownerId) {
          acquired = true;
          break;
        }
      }

      if (this.now() >= deadline) {
        // Safety valve: proceed under double-checked locking rather than hanging forever
        break;
      }

      await this.waitForRemoteSignalOrTimeout(this.fallbackPollIntervalMs);
    }

    try {
      return await fn();
    } finally {
      if (acquired) {
        const current = this.readFallbackLease();
        if (current && current.ownerId === ownerId) {
          this.safeRemoveItem(REFRESH_LOCK_STORAGE_KEY);
        }
      }
    }
  }

  private readFallbackLease(): FallbackLeaseRecord | null {
    const raw = this.safeGetItem(REFRESH_LOCK_STORAGE_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<FallbackLeaseRecord>;
      if (typeof parsed.ownerId === 'string' && typeof parsed.expiresAt === 'number') {
        return { ownerId: parsed.ownerId, expiresAt: parsed.expiresAt };
      }
      return null;
    } catch {
      return null;
    }
  }

  private waitForRemoteSignalOrTimeout(timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.remoteWaiters.delete(done);
        resolve();
      };
      this.remoteWaiters.add(done);
      const timer = setTimeout(done, timeoutMs);
    });
  }

  private notifyRemoteWaiters(): void {
    for (const wake of Array.from(this.remoteWaiters)) {
      wake();
    }
  }

  private handleBroadcastMessage(raw: unknown): void {
    if (!raw || typeof raw !== 'object' || !('type' in raw)) return;
    const msg = raw as Partial<AuthSyncBroadcastMessage>;
    if (msg.senderId === this.instanceId) return;

    this.notifyRemoteWaiters();

    if (
      msg.type === 'tokens_updated' &&
      typeof msg.accessToken === 'string' &&
      typeof msg.refreshToken === 'string'
    ) {
      this.adoptTokensFromRemote(msg.accessToken, msg.refreshToken);
    } else if (msg.type === 'session_cleared') {
      this.clearLocalStateOnly(typeof msg.reason === 'string' ? msg.reason : 'logout');
    }
  }

  private readTokensFromStorageIntoMemory(emitOnChange: boolean): void {
    if (!this.storage) return;
    const storedAccess = this.safeGetItem(ACCESS_STORAGE_KEY);
    const storedRefresh = this.safeGetItem(REFRESH_STORAGE_KEY);

    if (storedAccess && storedRefresh) {
      const changed =
        storedAccess !== this.currentAccessToken || storedRefresh !== this.currentRefreshToken;
      if (this.currentAccessToken && this.currentAccessToken !== storedAccess) {
        this.trackSupersededToken(this.currentAccessToken);
      }
      this.currentAccessToken = storedAccess;
      this.currentRefreshToken = storedRefresh;
      if (emitOnChange && changed) {
        this.emitEvent({
          type: 'tokens_updated',
          accessToken: storedAccess,
          refreshToken: storedRefresh,
          fromRemoteTab: true,
        });
      }
    } else if (!storedAccess && !storedRefresh) {
      const hadSession = this.currentAccessToken !== null || this.currentRefreshToken !== null;
      if (hadSession) {
        this.clearLocalStateOnly('session_cleared', emitOnChange);
      }
    }
  }

  private adoptTokensFromRemote(accessToken: string, refreshToken: string): void {
    const changed =
      this.currentAccessToken !== accessToken || this.currentRefreshToken !== refreshToken;
    if (this.currentAccessToken && this.currentAccessToken !== accessToken) {
      this.trackSupersededToken(this.currentAccessToken);
    }
    this.currentAccessToken = accessToken;
    this.currentRefreshToken = refreshToken;
    if (changed) {
      this.emitEvent({
        type: 'tokens_updated',
        accessToken,
        refreshToken,
        fromRemoteTab: true,
      });
    }
  }

  private clearLocalStateOnly(reason: string, emit = true): void {
    const hadSession = this.currentAccessToken !== null || this.currentRefreshToken !== null;
    if (this.currentAccessToken) {
      this.trackSupersededToken(this.currentAccessToken);
    }
    this.currentAccessToken = null;
    this.currentRefreshToken = null;
    this.inFlightRefresh = null;
    this.sessionGeneration += 1;

    if (emit && hadSession) {
      this.emitEvent({
        type: 'session_cleared',
        accessToken: null,
        refreshToken: null,
        reason,
        fromRemoteTab: true,
      });
    }
  }

  /**
   * Clears persistent storage only if the stored refresh token still matches the
   * token that failed, preventing a stale refresh failure from wiping a concurrent fresh login.
   */
  private clearSessionIfRefreshMatches(failedRefreshToken: string, reason: string): void {
    const currentStoredRefresh = this.safeGetItem(REFRESH_STORAGE_KEY);
    if (currentStoredRefresh && currentStoredRefresh !== failedRefreshToken) {
      // A newer login already replaced tokens in storage -> adopt instead of wiping
      const newerAccess = this.safeGetItem(ACCESS_STORAGE_KEY);
      if (newerAccess) {
        this.adoptTokensFromRemote(newerAccess, currentStoredRefresh);
      }
      return;
    }

    if (this.currentAccessToken) {
      this.trackSupersededToken(this.currentAccessToken);
    }
    this.currentAccessToken = null;
    this.currentRefreshToken = null;
    this.sessionGeneration += 1;

    const epoch = this.bumpStorageEpoch();
    this.safeRemoveItem(ACCESS_STORAGE_KEY);
    this.safeRemoveItem(REFRESH_STORAGE_KEY);

    this.postBroadcast({
      type: 'session_cleared',
      senderId: this.instanceId,
      reason,
      epoch,
    });

    this.emitEvent({
      type: 'session_cleared',
      accessToken: null,
      refreshToken: null,
      reason,
      fromRemoteTab: false,
    });
  }

  private trackSupersededToken(token: string): void {
    this.supersededAccessTokens.add(token);
    if (this.supersededAccessTokens.size > MAX_SUPERSEDED_CACHE) {
      const oldest = this.supersededAccessTokens.values().next().value;
      if (oldest) this.supersededAccessTokens.delete(oldest);
    }
  }

  private bumpStorageEpoch(): number {
    const raw = this.safeGetItem(AUTH_EPOCH_STORAGE_KEY);
    const prev = raw ? Number(raw) : 0;
    const next = Number.isFinite(prev) ? prev + 1 : 1;
    this.safeSetItem(AUTH_EPOCH_STORAGE_KEY, String(next));
    return next;
  }

  private postBroadcast(message: AuthSyncBroadcastMessage): void {
    if (!this.channel) return;
    try {
      this.channel.postMessage(message);
    } catch {
      // Ignore channel closed / unsupported structured clone errors
    }
  }

  private emitEvent(event: AuthSessionEvent): void {
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(event);
      } catch {
        // Never allow a subscriber exception to break auth coordination
      }
    }
  }

  private safeGetItem(key: string): string | null {
    if (!this.storage) return null;
    try {
      return this.storage.getItem(key);
    } catch {
      return null;
    }
  }

  private safeSetItem(key: string, value: string): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(key, value);
    } catch {
      // Ignore quota / private mode storage errors
    }
  }

  private safeRemoveItem(key: string): void {
    if (!this.storage) return;
    try {
      this.storage.removeItem(key);
    } catch {
      // Ignore storage errors
    }
  }
}

export function createAuthSessionManager(options: AuthSessionManagerOptions): AuthSessionManager {
  return new AuthSessionManager(options);
}
