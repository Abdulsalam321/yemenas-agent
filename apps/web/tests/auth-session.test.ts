import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  ACCESS_STORAGE_KEY,
  AuthSessionEvent,
  AuthSessionManager,
  BroadcastChannelLike,
  createAuthSessionManager,
  LockManagerLike,
  REFRESH_LOCK_STORAGE_KEY,
  REFRESH_STORAGE_KEY,
  StorageLike,
} from '../src/lib/auth-session';
import { apiRequest, YamnaApiError } from '../src/lib/api';

// ---------------------------------------------------------------------------
// Deterministic In-Memory Multi-Tab Test Harnesses
// ---------------------------------------------------------------------------

class SharedMemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  private readonly listeners = new Set<{ owner: string; cb: (key: string | null) => void }>();

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
    this.notify(key);
  }

  removeItem(key: string): void {
    this.map.delete(key);
    this.notify(key);
  }

  subscribe(owner: string, cb: (key: string | null) => void): () => void {
    const entry = { owner, cb };
    this.listeners.add(entry);
    return () => this.listeners.delete(entry);
  }

  private notify(key: string | null): void {
    for (const entry of Array.from(this.listeners)) {
      entry.cb(key);
    }
  }
}

class SharedLockManager implements LockManagerLike {
  private readonly tails = new Map<string, Promise<void>>();
  public acquireCount = 0;

  async request<T>(
    name: string,
    _options: { mode?: 'exclusive' | 'shared' },
    callback: () => Promise<T>,
  ): Promise<T> {
    this.acquireCount += 1;
    const prev = this.tails.get(name) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tails.set(name, prev.then(() => next));

    await prev;
    try {
      return await callback();
    } finally {
      release();
    }
  }
}

class SharedBroadcastBus {
  private readonly channels = new Set<TestBroadcastChannel>();

  createChannel(): BroadcastChannelLike {
    const ch = new TestBroadcastChannel(this);
    this.channels.add(ch);
    return ch;
  }

  dispatch(sender: TestBroadcastChannel, data: unknown): void {
    for (const ch of Array.from(this.channels)) {
      if (ch === sender) continue;
      ch.deliver(data);
    }
  }

  remove(ch: TestBroadcastChannel): void {
    this.channels.delete(ch);
  }
}

class TestBroadcastChannel implements BroadcastChannelLike {
  private readonly listeners = new Set<(ev: { data: unknown }) => void>();
  private closed = false;

  constructor(private readonly bus: SharedBroadcastBus) {}

  postMessage(message: unknown): void {
    if (this.closed) return;
    this.bus.dispatch(this, message);
  }

  addEventListener(_type: 'message', listener: (ev: { data: unknown }) => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: 'message', listener: (ev: { data: unknown }) => void): void {
    this.listeners.delete(listener);
  }

  deliver(data: unknown): void {
    if (this.closed) return;
    for (const l of Array.from(this.listeners)) {
      l({ data });
    }
  }

  close(): void {
    this.closed = true;
    this.listeners.clear();
    this.bus.remove(this);
  }
}

function makeFakeJwt(expUnixSeconds: number, sid: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: '2', sid, ver: 1, exp: expUnixSeconds })).toString('base64url');
  return `${header}.${payload}.sig_${sid}`;
}

interface MockAuthServerState {
  validAccessTokens: Set<string>;
  activeRefreshToken: string;
  usedRefreshTokens: Set<string>;
  familyRevoked: boolean;
  refreshCalls: number;
  apiCalls: { path: string; token: string | null; status: number }[];
  refreshDelayMs: number;
  forceAll401Code?: string;
  forceRefreshFailure?: { status: number; code: string; message: string; messageAr: string };
  onRefreshStart?: () => Promise<void>;
  rotationCounter: number;
}

async function startMockApiServer(state: MockAuthServerState): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url ?? '/').replace(/^\/api\/v1/, '');
    const chunks: Buffer[] = [];
    for await (const c of req) {
      chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};

    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    if (req.method === 'POST' && urlPath === '/auth/refresh') {
      state.refreshCalls += 1;
      if (state.onRefreshStart) {
        await state.onRefreshStart();
      }
      if (state.refreshDelayMs > 0) {
        await new Promise((r) => setTimeout(r, state.refreshDelayMs));
      }

      if (state.forceRefreshFailure) {
        const f = state.forceRefreshFailure;
        send(f.status, {
          ok: false,
          error: { code: f.code, message: f.message, messageAr: f.messageAr },
          meta: { requestId: 'req_mock' },
        });
        return;
      }

      const token = String(body.refreshToken ?? '');
      if (state.familyRevoked || state.usedRefreshTokens.has(token)) {
        state.familyRevoked = true;
        state.validAccessTokens.clear();
        send(401, {
          ok: false,
          error: {
            code: 'TOKEN_REUSE_DETECTED',
            message: 'Refresh token replay detected.',
            messageAr: 'تم رصد إعادة استخدام رمز التحديث.',
          },
          meta: { requestId: 'req_mock' },
        });
        return;
      }

      if (token !== state.activeRefreshToken) {
        send(401, {
          ok: false,
          error: {
            code: 'AUTH_INVALID_REFRESH_TOKEN',
            message: 'Invalid refresh token.',
            messageAr: 'رمز التحديث غير صالح.',
          },
          meta: { requestId: 'req_mock' },
        });
        return;
      }

      // Rotate atomically (mirroring IdentityService.refresh)
      state.usedRefreshTokens.add(token);
      state.rotationCounter += 1;
      const nextAccess = makeFakeJwt(Math.floor(Date.now() / 1000) + 900, `sid_${state.rotationCounter}`);
      const nextRefresh = `refresh_tok_${state.rotationCounter}_${'x'.repeat(24)}`;
      state.validAccessTokens.clear();
      state.validAccessTokens.add(nextAccess);
      state.activeRefreshToken = nextRefresh;

      send(200, {
        ok: true,
        data: {
          accessToken: nextAccess,
          refreshToken: nextRefresh,
          expiresInSeconds: 900,
          sessionId: `sid_${state.rotationCounter}`,
        },
        meta: { requestId: 'req_mock' },
      });
      return;
    }

    // Authenticated API routes
    const authHeader = req.headers.authorization ?? '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

    if (state.forceAll401Code) {
      state.apiCalls.push({ path: urlPath, token: bearer, status: 401 });
      send(401, {
        ok: false,
        error: {
          code: state.forceAll401Code,
          message: 'Forced 401.',
          messageAr: 'خطأ مصادقة.',
        },
        meta: { requestId: 'req_mock' },
      });
      return;
    }

    if (!bearer || !state.validAccessTokens.has(bearer)) {
      const code = state.usedRefreshTokens.size > 0 ? 'AUTH_SESSION_REVOKED' : 'AUTH_INVALID_TOKEN';
      state.apiCalls.push({ path: urlPath, token: bearer, status: 401 });
      send(401, {
        ok: false,
        error: {
          code,
          message: 'Expired or rotated token.',
          messageAr: 'رمز الوصول منتهي الصلاحية.',
        },
        meta: { requestId: 'req_mock' },
      });
      return;
    }

    state.apiCalls.push({ path: urlPath, token: bearer, status: 200 });
    send(200, {
      ok: true,
      data: { path: urlPath, ok: true },
      meta: { requestId: 'req_mock' },
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/api/v1`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((e) => (e ? reject(e) : resolve()));
      }),
  };
}

function makeInitialState(overrides: Partial<MockAuthServerState> = {}): MockAuthServerState {
  return {
    validAccessTokens: new Set<string>(),
    activeRefreshToken: `refresh_tok_1_${'a'.repeat(24)}`,
    usedRefreshTokens: new Set<string>(),
    familyRevoked: false,
    refreshCalls: 0,
    apiCalls: [],
    refreshDelayMs: 35,
    rotationCounter: 1,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Test Runner
// ---------------------------------------------------------------------------

const tests: { name: string; fn: () => Promise<void> }[] = [];
function it(name: string, fn: () => Promise<void>) {
  tests.push({ name, fn });
}

it('1. Five simultaneous 401 responses trigger EXACTLY ONE refresh and all 5 succeed with the new token', async () => {
  const state = makeInitialState();
  const srv = await startMockApiServer(state);
  const storage = new SharedMemoryStorage();
  const locks = new SharedLockManager();
  const expiredAccess = makeFakeJwt(Math.floor(Date.now() / 1000) - 60, 'sid_1');

  const manager = createAuthSessionManager({
    apiBaseUrl: srv.baseUrl,
    storage,
    locks,
    createBroadcastChannel: null,
    subscribeStorageEvent: null,
  });
  manager.setTokens(expiredAccess, state.activeRefreshToken, false);

  try {
    const endpoints = ['/auth/me', '/auth/sessions', '/feed', '/notifications', '/messages/conversations'];
    const results = await Promise.all(
      endpoints.map((ep) =>
        apiRequest<{ path: string; ok: boolean }>(ep, {
          token: expiredAccess,
          sessionManager: manager,
          apiBaseUrl: srv.baseUrl,
        }),
      ),
    );

    assert.equal(results.length, 5);
    results.forEach((r, idx) => assert.equal(r.data.path, endpoints[idx]));
    assert.equal(state.refreshCalls, 1, 'Expected EXACTLY ONE /auth/refresh request');
    assert.equal(state.familyRevoked, false, 'Must NOT trigger TOKEN_REUSE_DETECTED');
    assert.equal(
      state.apiCalls.filter((c) => c.status === 401).length,
      5,
      'All 5 initial calls should have hit 401',
    );
    assert.equal(
      state.apiCalls.filter((c) => c.status === 200).length,
      5,
      'All 5 retried calls should succeed with 200',
    );

    const newAccess = manager.getAccessToken();
    assert.ok(newAccess && newAccess !== expiredAccess);
    assert.equal(storage.getItem(ACCESS_STORAGE_KEY), newAccess);

    // A 6th call from a stale component prop still holding `expiredAccess` auto-upgrades without 401!
    const sixth = await apiRequest<{ path: string }>('/privacy', {
      token: expiredAccess,
      sessionManager: manager,
      apiBaseUrl: srv.baseUrl,
    });
    assert.equal(sixth.data.path, '/privacy');
    assert.equal(state.refreshCalls, 1, 'Stale prop upgrade must NOT trigger another refresh');
    assert.equal(
      state.apiCalls.filter((c) => c.status === 401).length,
      5,
      'Stale prop upgrade must avoid an extra 401',
    );
  } finally {
    manager.dispose();
    await srv.close();
  }
});

it('2. Multi-tab coordination with navigator.locks: 6 simultaneous 401s across 2 tabs -> EXACTLY ONE refresh', async () => {
  const state = makeInitialState({ refreshDelayMs: 50 });
  const srv = await startMockApiServer(state);
  const storage = new SharedMemoryStorage();
  const locks = new SharedLockManager();
  const bus = new SharedBroadcastBus();
  const expiredAccess = makeFakeJwt(Math.floor(Date.now() / 1000) - 60, 'sid_1');

  storage.setItem(ACCESS_STORAGE_KEY, expiredAccess);
  storage.setItem(REFRESH_STORAGE_KEY, state.activeRefreshToken);

  const tabA = createAuthSessionManager({
    apiBaseUrl: srv.baseUrl,
    storage,
    locks,
    createBroadcastChannel: () => bus.createChannel(),
    subscribeStorageEvent: (cb) => storage.subscribe('tabA', cb),
  });
  const tabB = createAuthSessionManager({
    apiBaseUrl: srv.baseUrl,
    storage,
    locks,
    createBroadcastChannel: () => bus.createChannel(),
    subscribeStorageEvent: (cb) => storage.subscribe('tabB', cb),
  });

  try {
    const res = await Promise.all([
      apiRequest('/feed', { token: expiredAccess, sessionManager: tabA, apiBaseUrl: srv.baseUrl }),
      apiRequest('/notifications', { token: expiredAccess, sessionManager: tabA, apiBaseUrl: srv.baseUrl }),
      apiRequest('/auth/me', { token: expiredAccess, sessionManager: tabA, apiBaseUrl: srv.baseUrl }),
      apiRequest('/feed', { token: expiredAccess, sessionManager: tabB, apiBaseUrl: srv.baseUrl }),
      apiRequest('/messages/conversations', { token: expiredAccess, sessionManager: tabB, apiBaseUrl: srv.baseUrl }),
      apiRequest('/auth/sessions', { token: expiredAccess, sessionManager: tabB, apiBaseUrl: srv.baseUrl }),
    ]);

    assert.equal(res.length, 6);
    assert.equal(state.refreshCalls, 1, 'Multi-tab navigator.locks must allow ONLY 1 refresh');
    assert.equal(state.familyRevoked, false);
    assert.equal(tabA.getAccessToken(), tabB.getAccessToken());
    assert.equal(tabA.getRefreshToken(), tabB.getRefreshToken());
    assert.notEqual(tabA.getAccessToken(), expiredAccess);
  } finally {
    tabA.dispose();
    tabB.dispose();
    await srv.close();
  }
});

it('3. Multi-tab fallback coordination (NO navigator.locks, NO BroadcastChannel): 2 simultaneous tabs -> EXACTLY ONE refresh', async () => {
  const state = makeInitialState({ refreshDelayMs: 60 });
  const srv = await startMockApiServer(state);
  const storage = new SharedMemoryStorage();
  const expiredAccess = makeFakeJwt(Math.floor(Date.now() / 1000) - 60, 'sid_1');

  storage.setItem(ACCESS_STORAGE_KEY, expiredAccess);
  storage.setItem(REFRESH_STORAGE_KEY, state.activeRefreshToken);

  const tabA = createAuthSessionManager({
    apiBaseUrl: srv.baseUrl,
    storage,
    locks: null,
    createBroadcastChannel: null,
    subscribeStorageEvent: (cb) => storage.subscribe('tabA', cb),
    fallbackVerifyDelayMs: 20,
    fallbackPollIntervalMs: 25,
  });
  const tabB = createAuthSessionManager({
    apiBaseUrl: srv.baseUrl,
    storage,
    locks: null,
    createBroadcastChannel: null,
    subscribeStorageEvent: (cb) => storage.subscribe('tabB', cb),
    fallbackVerifyDelayMs: 20,
    fallbackPollIntervalMs: 25,
  });

  try {
    const [rA, rB] = await Promise.all([
      apiRequest('/auth/me', { token: expiredAccess, sessionManager: tabA, apiBaseUrl: srv.baseUrl }),
      apiRequest('/feed', { token: expiredAccess, sessionManager: tabB, apiBaseUrl: srv.baseUrl }),
    ]);

    assert.equal(rA.ok, true);
    assert.equal(rB.ok, true);
    assert.equal(state.refreshCalls, 1, 'Fallback localStorage lease must serialize to EXACTLY ONE refresh');
    assert.equal(state.familyRevoked, false);
    assert.equal(tabA.getAccessToken(), tabB.getAccessToken());
    assert.equal(storage.getItem(REFRESH_LOCK_STORAGE_KEY), null, 'Fallback lock must be released cleanly');
  } finally {
    tabA.dispose();
    tabB.dispose();
    await srv.close();
  }
});

it('4. Fallback lease recovers cleanly from a crashed tab leaving a stale expired lock', async () => {
  const state = makeInitialState({ refreshDelayMs: 15 });
  const srv = await startMockApiServer(state);
  const storage = new SharedMemoryStorage();
  const expiredAccess = makeFakeJwt(Math.floor(Date.now() / 1000) - 60, 'sid_1');

  storage.setItem(ACCESS_STORAGE_KEY, expiredAccess);
  storage.setItem(REFRESH_STORAGE_KEY, state.activeRefreshToken);
  // Simulate crashed tab leaving an expired lease behind
  storage.setItem(
    REFRESH_LOCK_STORAGE_KEY,
    JSON.stringify({ ownerId: 'crashed_tab_99', expiresAt: Date.now() - 5000 }),
  );

  const tab = createAuthSessionManager({
    apiBaseUrl: srv.baseUrl,
    storage,
    locks: null,
    createBroadcastChannel: null,
    subscribeStorageEvent: null,
    fallbackVerifyDelayMs: 10,
  });

  try {
    const res = await apiRequest('/auth/me', { token: expiredAccess, sessionManager: tab, apiBaseUrl: srv.baseUrl });
    assert.equal(res.ok, true);
    assert.equal(state.refreshCalls, 1);
    assert.equal(storage.getItem(REFRESH_LOCK_STORAGE_KEY), null);
  } finally {
    tab.dispose();
    await srv.close();
  }
});

it('5. AUTH_SESSION_REVOKED: retries seamlessly if another tab rotated, but does NOT replay revoked refresh token if externally revoked', async () => {
  // 5A: Rotation overlap (Tab B gets AUTH_SESSION_REVOKED while Tab A finishes rotating)
  const stateA = makeInitialState({ refreshDelayMs: 50 });
  const srvA = await startMockApiServer(stateA);
  const storageA = new SharedMemoryStorage();
  const locksA = new SharedLockManager();
  const oldAccess = makeFakeJwt(Math.floor(Date.now() / 1000) + 600, 'sid_1');
  storageA.setItem(ACCESS_STORAGE_KEY, oldAccess);
  storageA.setItem(REFRESH_STORAGE_KEY, stateA.activeRefreshToken);

  const tab1 = createAuthSessionManager({
    apiBaseUrl: srvA.baseUrl,
    storage: storageA,
    locks: locksA,
    createBroadcastChannel: null,
    subscribeStorageEvent: null,
  });
  const tab2 = createAuthSessionManager({
    apiBaseUrl: srvA.baseUrl,
    storage: storageA,
    locks: locksA,
    createBroadcastChannel: null,
    subscribeStorageEvent: null,
  });

  try {
    // Tab 1 explicitly rotates while Tab 2 hits an endpoint that returns AUTH_SESSION_REVOKED for oldAccess
    const [rot, req2] = await Promise.all([
      tab1.rotateTokens('en'),
      (async () => {
        await new Promise((r) => setTimeout(r, 10));
        return apiRequest('/auth/me', { token: oldAccess, sessionManager: tab2, apiBaseUrl: srvA.baseUrl });
      })(),
    ]);
    assert.ok(rot.accessToken !== oldAccess);
    assert.equal(req2.ok, true);
    assert.equal(stateA.refreshCalls, 1, 'Tab 2 must adopt Tab 1 rotated token without calling /auth/refresh');
  } finally {
    tab1.dispose();
    tab2.dispose();
    await srvA.close();
  }

  // 5B: Genuine external revocation (NO tab rotated) -> MUST NOT call /auth/refresh!
  const stateB = makeInitialState({ forceAll401Code: 'AUTH_SESSION_REVOKED' });
  const srvB = await startMockApiServer(stateB);
  const storageB = new SharedMemoryStorage();
  const eventsB: AuthSessionEvent[] = [];
  storageB.setItem(ACCESS_STORAGE_KEY, oldAccess);
  storageB.setItem(REFRESH_STORAGE_KEY, stateB.activeRefreshToken);

  const tabExt = createAuthSessionManager({
    apiBaseUrl: srvB.baseUrl,
    storage: storageB,
    locks: new SharedLockManager(),
    createBroadcastChannel: null,
    subscribeStorageEvent: null,
  });
  tabExt.subscribe((ev) => eventsB.push(ev));

  try {
    await assert.rejects(
      () => apiRequest('/auth/me', { token: oldAccess, sessionManager: tabExt, apiBaseUrl: srvB.baseUrl }),
      (err: unknown) => err instanceof YamnaApiError && err.code === 'AUTH_SESSION_REVOKED',
    );
    assert.equal(
      stateB.refreshCalls,
      0,
      'Must NOT replay revoked refresh token (protects other devices from false TOKEN_REUSE_DETECTED)',
    );
    assert.equal(storageB.getItem(ACCESS_STORAGE_KEY), null);
    assert.equal(storageB.getItem(REFRESH_STORAGE_KEY), null);
    assert.ok(eventsB.some((e) => e.type === 'session_cleared' && e.reason === 'AUTH_SESSION_REVOKED'));
  } finally {
    tabExt.dispose();
    await srvB.close();
  }
});

it('6. Infinite refresh loop is impossible: persistent 401 after refresh stops after 1 retry; /auth/refresh never recurses', async () => {
  const state = makeInitialState({ forceAll401Code: 'AUTH_INVALID_TOKEN', refreshDelayMs: 10 });
  const srv = await startMockApiServer(state);
  const storage = new SharedMemoryStorage();
  const expiredAccess = makeFakeJwt(Math.floor(Date.now() / 1000) - 60, 'sid_1');
  storage.setItem(ACCESS_STORAGE_KEY, expiredAccess);
  storage.setItem(REFRESH_STORAGE_KEY, state.activeRefreshToken);

  const manager = createAuthSessionManager({
    apiBaseUrl: srv.baseUrl,
    storage,
    locks: new SharedLockManager(),
    createBroadcastChannel: null,
    subscribeStorageEvent: null,
  });

  try {
    await assert.rejects(
      () => apiRequest('/auth/me', { token: expiredAccess, sessionManager: manager, apiBaseUrl: srv.baseUrl }),
      (err: unknown) => err instanceof YamnaApiError && err.status === 401 && err.code === 'AUTH_INVALID_TOKEN',
    );
    assert.equal(state.refreshCalls, 1, 'Must refresh at most once per request');
    assert.equal(state.apiCalls.length, 2, 'Initial attempt + 1 retry only (no loop)');

    // Direct call to /auth/refresh returning 401 must never recursively trigger refresh
    await assert.rejects(
      () =>
        apiRequest('/auth/refresh', {
          method: 'POST',
          token: expiredAccess,
          body: { refreshToken: 'bad_token_12345678901234567890' },
          sessionManager: manager,
          apiBaseUrl: srv.baseUrl,
        }),
      (err: unknown) => err instanceof YamnaApiError && err.status === 401,
    );
    assert.equal(state.refreshCalls, 2, 'Exactly 1 direct refresh call, zero recursive calls');
  } finally {
    manager.dispose();
    await srv.close();
  }
});

it('7. Terminal refresh failures (expired, invalid, reused, inactive account) clear session and notify sibling tabs', async () => {
  const terminalCases = [
    { status: 401, code: 'AUTH_REFRESH_EXPIRED', message: 'Expired', messageAr: 'منتهي' },
    { status: 401, code: 'AUTH_INVALID_REFRESH_TOKEN', message: 'Invalid', messageAr: 'غير صالح' },
    { status: 401, code: 'TOKEN_REUSE_DETECTED', message: 'Reused', messageAr: 'إعادة استخدام' },
    { status: 403, code: 'ACCOUNT_NOT_ACTIVE', message: 'Inactive', messageAr: 'غير نشط' },
  ];

  for (const tc of terminalCases) {
    const state = makeInitialState({ forceRefreshFailure: tc, refreshDelayMs: 5 });
    const srv = await startMockApiServer(state);
    const storage = new SharedMemoryStorage();
    const bus = new SharedBroadcastBus();
    const expiredAccess = makeFakeJwt(Math.floor(Date.now() / 1000) - 60, 'sid_1');
    storage.setItem(ACCESS_STORAGE_KEY, expiredAccess);
    storage.setItem(REFRESH_STORAGE_KEY, state.activeRefreshToken);

    const tabA = createAuthSessionManager({
      apiBaseUrl: srv.baseUrl,
      storage,
      locks: new SharedLockManager(),
      createBroadcastChannel: () => bus.createChannel(),
      subscribeStorageEvent: null,
    });
    const tabB = createAuthSessionManager({
      apiBaseUrl: srv.baseUrl,
      storage,
      locks: new SharedLockManager(),
      createBroadcastChannel: () => bus.createChannel(),
      subscribeStorageEvent: null,
    });
    const tabBEvents: AuthSessionEvent[] = [];
    tabB.subscribe((e) => tabBEvents.push(e));

    try {
      await assert.rejects(
        () => apiRequest('/auth/me', { token: expiredAccess, sessionManager: tabA, apiBaseUrl: srv.baseUrl }),
        (err: unknown) => err instanceof YamnaApiError && err.code === tc.code && err.status === tc.status,
      );
      assert.equal(storage.getItem(ACCESS_STORAGE_KEY), null, `Access must be cleared on ${tc.code}`);
      assert.equal(storage.getItem(REFRESH_STORAGE_KEY), null, `Refresh must be cleared on ${tc.code}`);
      assert.equal(tabA.getAccessToken(), null);
      assert.equal(tabB.getAccessToken(), null, `Sibling tab must clear session on ${tc.code}`);
      assert.ok(tabBEvents.some((e) => e.type === 'session_cleared' && e.reason === tc.code));
    } finally {
      tabA.dispose();
      tabB.dispose();
      await srv.close();
    }
  }
});

it('8. Transient 503 failure during refresh does NOT wipe stored session tokens', async () => {
  const state = makeInitialState({
    forceRefreshFailure: {
      status: 503,
      code: 'HTTP_503',
      message: 'Service temporarily unavailable',
      messageAr: 'الخدمة غير متاحة مؤقتًا',
    },
    refreshDelayMs: 5,
  });
  const srv = await startMockApiServer(state);
  const storage = new SharedMemoryStorage();
  const expiredAccess = makeFakeJwt(Math.floor(Date.now() / 1000) - 60, 'sid_1');
  storage.setItem(ACCESS_STORAGE_KEY, expiredAccess);
  storage.setItem(REFRESH_STORAGE_KEY, state.activeRefreshToken);

  const manager = createAuthSessionManager({
    apiBaseUrl: srv.baseUrl,
    storage,
    locks: new SharedLockManager(),
    createBroadcastChannel: null,
    subscribeStorageEvent: null,
  });

  try {
    await assert.rejects(
      () => apiRequest('/auth/me', { token: expiredAccess, sessionManager: manager, apiBaseUrl: srv.baseUrl }),
      (err: unknown) => err instanceof YamnaApiError && err.status === 503,
    );
    assert.equal(storage.getItem(ACCESS_STORAGE_KEY), expiredAccess, 'Tokens must survive transient 5xx');
    assert.equal(storage.getItem(REFRESH_STORAGE_KEY), state.activeRefreshToken);
  } finally {
    manager.dispose();
    await srv.close();
  }
});

it('9. Logout race guard: clearing session while a refresh is in flight prevents resurrecting tokens', async () => {
  let releaseRefresh!: () => void;
  const refreshGate = new Promise<void>((resolve) => {
    releaseRefresh = resolve;
  });
  let refreshStarted!: () => void;
  const startedGate = new Promise<void>((resolve) => {
    refreshStarted = resolve;
  });

  const state = makeInitialState({
    refreshDelayMs: 0,
    onRefreshStart: async () => {
      refreshStarted();
      await refreshGate;
    },
  });
  const srv = await startMockApiServer(state);
  const storage = new SharedMemoryStorage();
  const expiredAccess = makeFakeJwt(Math.floor(Date.now() / 1000) - 60, 'sid_1');
  storage.setItem(ACCESS_STORAGE_KEY, expiredAccess);
  storage.setItem(REFRESH_STORAGE_KEY, state.activeRefreshToken);

  const manager = createAuthSessionManager({
    apiBaseUrl: srv.baseUrl,
    storage,
    locks: new SharedLockManager(),
    createBroadcastChannel: null,
    subscribeStorageEvent: null,
  });

  try {
    const reqPromise = apiRequest('/auth/me', {
      token: expiredAccess,
      sessionManager: manager,
      apiBaseUrl: srv.baseUrl,
    });

    await startedGate;
    // User logs out while refresh HTTP is still in flight
    manager.clearSession('logout');
    releaseRefresh();

    await assert.rejects(() => reqPromise, (err: unknown) => err instanceof YamnaApiError && err.status === 401);
    assert.equal(manager.getAccessToken(), null, 'Stale refresh must NOT resurrect logged-out access token');
    assert.equal(manager.getRefreshToken(), null);
    assert.equal(storage.getItem(ACCESS_STORAGE_KEY), null);
    assert.equal(storage.getItem(REFRESH_STORAGE_KEY), null);
  } finally {
    manager.dispose();
    await srv.close();
  }
});

it('10. Page initialization, StrictMode double-init, and passive tab-focus sync produce AT MOST ONE refresh', async () => {
  const state = makeInitialState({ refreshDelayMs: 30 });
  const srv = await startMockApiServer(state);
  const storage = new SharedMemoryStorage();
  const locks = new SharedLockManager();
  const expiredJwt = makeFakeJwt(Math.floor(Date.now() / 1000) - 120, 'sid_1');
  storage.setItem(ACCESS_STORAGE_KEY, expiredJwt);
  storage.setItem(REFRESH_STORAGE_KEY, state.activeRefreshToken);

  const manager = createAuthSessionManager({
    apiBaseUrl: srv.baseUrl,
    storage,
    locks,
    createBroadcastChannel: null,
    subscribeStorageEvent: null,
  });

  try {
    // Simultaneous init calls + passive focus syncs
    const [t1, t2, t3] = await Promise.all([
      manager.ensureValidAccessToken('ar'),
      manager.ensureValidAccessToken('ar'),
      manager.ensureValidAccessToken('ar'),
    ]);
    manager.syncFromStorage();
    manager.syncFromStorage();

    assert.ok(t1 && t1 !== expiredJwt);
    assert.equal(t1, t2);
    assert.equal(t2, t3);
    assert.equal(state.refreshCalls, 1, 'Multiple init/focus calls must issue ONLY ONE refresh');
  } finally {
    manager.dispose();
    await srv.close();
  }
});

it('11. Manual rotateTokens() coalesces safely with a simultaneous reactive 401 refresh', async () => {
  const state = makeInitialState({ refreshDelayMs: 35 });
  const srv = await startMockApiServer(state);
  const storage = new SharedMemoryStorage();
  const expiredAccess = makeFakeJwt(Math.floor(Date.now() / 1000) - 60, 'sid_1');
  storage.setItem(ACCESS_STORAGE_KEY, expiredAccess);
  storage.setItem(REFRESH_STORAGE_KEY, state.activeRefreshToken);

  const manager = createAuthSessionManager({
    apiBaseUrl: srv.baseUrl,
    storage,
    locks: new SharedLockManager(),
    createBroadcastChannel: null,
    subscribeStorageEvent: null,
  });

  try {
    const [apiRes, rotRes] = await Promise.all([
      apiRequest('/auth/me', { token: expiredAccess, sessionManager: manager, apiBaseUrl: srv.baseUrl }),
      manager.rotateTokens('ar'),
    ]);
    assert.equal(apiRes.ok, true);
    assert.ok(rotRes.accessToken !== expiredAccess);
    assert.equal(state.refreshCalls, 1, 'Manual rotation + reactive 401 must coalesce into 1 refresh');
    assert.equal(state.familyRevoked, false);
  } finally {
    manager.dispose();
    await srv.close();
  }
});

it('12. Cross-tab logout clears sibling tab state immediately', async () => {
  const storage = new SharedMemoryStorage();
  const bus = new SharedBroadcastBus();
  const access = makeFakeJwt(Math.floor(Date.now() / 1000) + 900, 'sid_1');
  const refresh = `refresh_tok_1_${'z'.repeat(24)}`;
  storage.setItem(ACCESS_STORAGE_KEY, access);
  storage.setItem(REFRESH_STORAGE_KEY, refresh);

  const tabA = createAuthSessionManager({
    apiBaseUrl: 'http://127.0.0.1:4000/api/v1',
    storage,
    locks: new SharedLockManager(),
    createBroadcastChannel: () => bus.createChannel(),
    subscribeStorageEvent: (cb) => storage.subscribe('tabA', cb),
  });
  const tabB = createAuthSessionManager({
    apiBaseUrl: 'http://127.0.0.1:4000/api/v1',
    storage,
    locks: new SharedLockManager(),
    createBroadcastChannel: () => bus.createChannel(),
    subscribeStorageEvent: (cb) => storage.subscribe('tabB', cb),
  });

  const eventsB: AuthSessionEvent[] = [];
  tabB.subscribe((ev) => eventsB.push(ev));

  try {
    tabA.clearSession('logout');
    assert.equal(tabA.getAccessToken(), null);
    assert.equal(tabB.getAccessToken(), null);
    assert.equal(tabB.getRefreshToken(), null);
    assert.ok(eventsB.some((e) => e.type === 'session_cleared' && e.fromRemoteTab === true));
  } finally {
    tabA.dispose();
    tabB.dispose();
  }
});

// Execute all tests sequentially for deterministic output
async function main() {
  let passed = 0;
  for (const t of tests) {
    const start = Date.now();
    try {
      await t.fn();
      passed += 1;
      console.log(`  PASS  ${t.name} (${Date.now() - start} ms)`);
    } catch (err) {
      console.error(`  FAIL  ${t.name}`);
      console.error(err);
      process.exitCode = 1;
      return;
    }
  }
  console.log(`\nFrontend Auth Session Suite: ${passed}/${tests.length} passed.`);
}

void main();
