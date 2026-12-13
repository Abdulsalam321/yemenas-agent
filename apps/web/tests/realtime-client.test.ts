import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  REALTIME_ENVELOPE_EVENT,
  REALTIME_EVENT_TYPES,
  REALTIME_PROTOCOL_VERSION,
  RealtimeEventEnvelope,
  RealtimeEventType,
} from '@yamna/shared';
import { AuthSessionEvent, AuthSessionManager } from '../src/lib/auth-session';
import { createYamnaQueryClient, NotificationsInboxCacheData } from '../src/lib/query-client';
import { queryKeys } from '../src/lib/query-keys';
import {
  applyRealtimeEventToQueryClient,
  createRealtimeClientManager,
  REALTIME_RECONNECT_CONFIG,
  resolveRealtimeEndpoint,
  SeenEventIdDeduplicator,
  SocketLike,
} from '../src/lib/realtime-client';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeFakeJwt(sub: string, sid = '10'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ sub, sid, ver: 1, exp: Math.floor(Date.now() / 1000) + 900 }),
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

class FakeSocket implements SocketLike {
  public connected = false;
  public connectCalls = 0;
  public disconnectCalls = 0;
  public emitted: { event: string; args: unknown[] }[] = [];
  private listeners = new Map<string, Set<(...args: any[]) => void>>();

  constructor(
    public readonly url: string,
    public readonly opts: Record<string, any>,
  ) {}

  connect(): void {
    this.connectCalls += 1;
    this.connected = true;
    this.trigger('connect');
  }

  disconnect(): void {
    this.disconnectCalls += 1;
    const wasConnected = this.connected;
    this.connected = false;
    if (wasConnected) {
      this.trigger('disconnect', 'io client disconnect');
    }
  }

  emit(event: string, ...args: unknown[]): void {
    this.emitted.push({ event, args });
  }

  on(event: string, listener: (...args: any[]) => void): void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
  }

  off(event: string, listener?: (...args: any[]) => void): void {
    if (!listener) {
      this.listeners.delete(event);
      return;
    }
    this.listeners.get(event)?.delete(listener);
  }

  removeAllListeners(): void {
    this.listeners.clear();
  }

  trigger(event: string, ...args: unknown[]): void {
    for (const fn of Array.from(this.listeners.get(event) ?? [])) {
      fn(...args);
    }
  }

  listenerCount(event: string): number {
    return this.listeners.get(event)?.size ?? 0;
  }
}

class FakeAuthSession {
  public accessToken: string | null;
  public ensureValidCalls = 0;
  public clearCalls: string[] = [];
  public recoverCalls = 0;
  private subscribers = new Set<(ev: AuthSessionEvent) => void>();

  constructor(initialToken: string | null) {
    this.accessToken = initialToken;
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  async ensureValidAccessToken(): Promise<string | null> {
    this.ensureValidCalls += 1;
    return this.accessToken;
  }

  async recoverFromUnauthorized(): Promise<string> {
    this.recoverCalls += 1;
    if (!this.accessToken) throw new Error('No token');
    return this.accessToken;
  }

  clearSession(reason?: string): void {
    this.accessToken = null;
    this.clearCalls.push(reason ?? 'manual');
    this.broadcast({ type: 'session_cleared', accessToken: null, refreshToken: null, reason });
  }

  rotateToken(nextToken: string): void {
    this.accessToken = nextToken;
    this.broadcast({ type: 'tokens_updated', accessToken: nextToken, refreshToken: 'fake_rt' });
  }

  subscribe(listener: (ev: AuthSessionEvent) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  private broadcast(ev: AuthSessionEvent): void {
    for (const fn of Array.from(this.subscribers)) {
      fn(ev);
    }
  }
}

function makeEnvelope<T extends RealtimeEventType, P>(
  eventId: string,
  type: T,
  payload: P,
  entityId = '1',
): RealtimeEventEnvelope<T, P> {
  return {
    eventId,
    type,
    version: REALTIME_PROTOCOL_VERSION,
    occurredAt: new Date().toISOString(),
    entityId,
    actorId: '2',
    payload,
  };
}

async function run() {
  const tests: { name: string; fn: () => Promise<void> | void }[] = [];
  const test = (name: string, fn: () => Promise<void> | void) => tests.push({ name, fn });

  test('1. React 18 StrictMode double-mount (retain -> release -> retain) opens EXACTLY ONE connection and cleans up after unmount', async () => {
    const auth = new FakeAuthSession(makeFakeJwt('101', '501'));
    const createdSockets: FakeSocket[] = [];

    const mgr = createRealtimeClientManager({
      apiBaseUrl: 'http://localhost:4000/api/v1',
      sessionManager: auth as unknown as AuthSessionManager,
      releaseGraceMs: 40,
      createSocket: (url, opts) => {
        const sock = new FakeSocket(url, opts as Record<string, any>);
        createdSockets.push(sock);
        return sock;
      },
    });

    // Simulate StrictMode mount -> immediate unmount -> immediate remount
    const rel1 = mgr.retain();
    rel1();
    const rel2 = mgr.retain();

    await delay(60); // wait past grace timer to verify timer was cancelled by remount
    assert.equal(createdSockets.length, 1, 'StrictMode double-mount must create EXACTLY ONE socket');
    assert.equal(createdSockets[0].disconnectCalls, 0, 'Active remounted socket must NOT have disconnected');
    assert.equal(createdSockets[0].listenerCount(REALTIME_ENVELOPE_EVENT), 1, 'Zero duplicate event listeners');
    assert.equal(createdSockets[0].url, 'http://localhost:4000/realtime');

    // Final real unmount tears down after grace window
    rel2();
    await delay(70);
    assert.equal(createdSockets[0].disconnectCalls, 1, 'Final unmount must disconnect socket cleanly');
    assert.equal(mgr.getStatus(), 'disconnected');
  });

  test('2. Exponential backoff with jitter and dynamic fresh-token auth(cb) (zero JWTs in URL/query)', async () => {
    assert.equal(resolveRealtimeEndpoint('http://localhost:4000/api/v1'), 'http://localhost:4000/realtime');
    assert.equal(REALTIME_RECONNECT_CONFIG.reconnection, true);
    assert.equal(REALTIME_RECONNECT_CONFIG.reconnectionDelay, 1_000);
    assert.equal(REALTIME_RECONNECT_CONFIG.reconnectionDelayMax, 30_000);
    assert.equal(REALTIME_RECONNECT_CONFIG.randomizationFactor, 0.5);

    const token1 = makeFakeJwt('202', '601');
    const auth = new FakeAuthSession(token1);
    const createdSockets: FakeSocket[] = [];

    const mgr = createRealtimeClientManager({
      apiBaseUrl: 'http://localhost:4000/api/v1',
      sessionManager: auth as unknown as AuthSessionManager,
      releaseGraceMs: 0,
      createSocket: (url, opts) => {
        const sock = new FakeSocket(url, opts as Record<string, any>);
        createdSockets.push(sock);
        return sock;
      },
    });

    const release = mgr.retain();
    try {
      assert.equal(createdSockets.length, 1);
      const sock = createdSockets[0];
      assert.equal(sock.opts.query, undefined, 'JWT must NEVER be passed in query params');
      assert.equal(typeof sock.opts.auth, 'function', 'Handshake auth must be dynamic callback');
      assert.equal(sock.opts.reconnectionDelay, 1_000);
      assert.equal(sock.opts.reconnectionDelayMax, 30_000);
      assert.equal(sock.opts.randomizationFactor, 0.5);

      const authPayload = await new Promise<Record<string, unknown>>((resolve) => {
        sock.opts.auth((data: Record<string, unknown>) => resolve(data));
      });
      assert.equal(authPayload.token, token1);
      assert.equal(auth.ensureValidCalls, 1, 'Dynamic auth(cb) must invoke ensureValidAccessToken()');
    } finally {
      release();
    }
  });

  test('3. SeenEventIdDeduplicator drops duplicate eventIds and bounds memory via FIFO eviction', () => {
    const deduper = new SeenEventIdDeduplicator(20);
    assert.equal(deduper.markIfNew('evt_1'), true);
    assert.equal(deduper.markIfNew('evt_1'), false, 'Duplicate eventId must be rejected');

    for (let i = 2; i <= 25; i += 1) {
      assert.equal(deduper.markIfNew(`evt_${i}`), true);
    }
    assert.equal(deduper.size(), 20, 'Deduplicator must never exceed maxSize');
    // Oldest entries (evt_1..evt_5) were evicted, newest (evt_25) remains deduped
    assert.equal(deduper.markIfNew('evt_25'), false);
    assert.equal(deduper.markIfNew('evt_1'), true);
  });

  test('4. TanStack Query bridge handles notification.created, notification.read, and notification.read_all idempotently', () => {
    const qc = createYamnaQueryClient();
    const inboxKey = queryKeys.notifications.inbox(20);

    try {
      qc.setQueryData<NotificationsInboxCacheData>(inboxKey, {
        items: [],
        unreadCount: 0,
      });

      const notif = {
        id: '9001',
        notificationType: 'post_reaction' as const,
        category: 'reactions',
        payload: { postId: '55', reactionType: 'love' },
        readAt: null,
        createdAt: new Date().toISOString(),
        actor: { id: '2', username: 'bob', fullName: 'Bob' },
      };

      const createdEnv = makeEnvelope('evt_n1', REALTIME_EVENT_TYPES.NOTIFICATION_CREATED, {
        notification: notif,
      });

      // Applying twice must NOT duplicate item or double-increment unreadCount
      applyRealtimeEventToQueryClient(qc, createdEnv, '1');
      applyRealtimeEventToQueryClient(qc, createdEnv, '1');

      let state = qc.getQueryData<NotificationsInboxCacheData>(inboxKey)!;
      assert.equal(state.items.length, 1);
      assert.equal(state.items[0].id, '9001');
      assert.equal(state.unreadCount, 1);

      // notification.read decrements unreadCount and marks readAt
      applyRealtimeEventToQueryClient(
        qc,
        makeEnvelope('evt_n2', REALTIME_EVENT_TYPES.NOTIFICATION_READ, { notificationId: '9001' }),
        '1',
      );
      state = qc.getQueryData<NotificationsInboxCacheData>(inboxKey)!;
      assert.equal(state.unreadCount, 0);
      assert.ok(state.items[0].readAt);

      // Second notification + notification.read_all clears all unread
      applyRealtimeEventToQueryClient(
        qc,
        makeEnvelope('evt_n3', REALTIME_EVENT_TYPES.NOTIFICATION_CREATED, {
          notification: { ...notif, id: '9002' },
        }),
        '1',
      );
      assert.equal(qc.getQueryData<NotificationsInboxCacheData>(inboxKey)!.unreadCount, 1);

      applyRealtimeEventToQueryClient(
        qc,
        makeEnvelope('evt_n4', REALTIME_EVENT_TYPES.NOTIFICATION_READ_ALL, { markedCount: 1 }),
        '1',
      );
      state = qc.getQueryData<NotificationsInboxCacheData>(inboxKey)!;
      assert.equal(state.unreadCount, 0);
      assert.ok(state.items.every((item) => Boolean(item.readAt)));
    } finally {
      qc.clear();
    }
  });

  test('5. TanStack Query bridge handles dm.created (deduplicated), dm.read, and friend_request.* invalidations', () => {
    const qc = createYamnaQueryClient();
    try {
      const threadKey = queryKeys.messages.thread('20');
      qc.setQueryData(threadKey, []);

      const dmPayload = {
        id: 'dm_501',
        senderUserId: '20',
        recipientUserId: '10',
        bodyText: 'مرحبا بالبث المباشر',
        readAt: null,
        createdAt: new Date().toISOString(),
      };

      // Deliver same DM payload twice -> strictly 1 entry in thread cache
      const dmEnv = makeEnvelope('evt_dm1', REALTIME_EVENT_TYPES.DM_CREATED, dmPayload);
      applyRealtimeEventToQueryClient(qc, dmEnv, '10');
      applyRealtimeEventToQueryClient(qc, dmEnv, '10');

      let thread = qc.getQueryData<any[]>(threadKey)!;
      assert.equal(thread.length, 1);
      assert.equal(thread[0].id, 'dm_501');
      assert.equal(thread[0].readAt, null);

      // dm.read marks readAt on recipient's unread messages
      const readAtIso = new Date().toISOString();
      applyRealtimeEventToQueryClient(
        qc,
        makeEnvelope('evt_dm2', REALTIME_EVENT_TYPES.DM_READ, {
          readerUserId: '10',
          peerUserId: '20',
          markedCount: 1,
          readAt: readAtIso,
        }),
        '10',
      );
      thread = qc.getQueryData<any[]>(threadKey)!;
      assert.equal(thread[0].readAt, readAtIso);

      // friend_request.* invalidates incoming friend requests query cleanly
      qc.setQueryData(queryKeys.friends.incoming(), [{ requestId: '1' }]);
      const beforeInvalid = qc.getQueryState(queryKeys.friends.incoming())?.isInvalidated;
      assert.equal(beforeInvalid, false);

      applyRealtimeEventToQueryClient(
        qc,
        makeEnvelope('evt_fr1', REALTIME_EVENT_TYPES.FRIEND_REQUEST_CREATED, {
          requestId: '2',
          requesterUserId: '20',
          addresseeUserId: '10',
          status: 'pending',
        }),
        '10',
      );
      assert.equal(qc.getQueryState(queryKeys.friends.incoming())?.isInvalidated, true);
    } finally {
      qc.clear();
    }
  });

  test('6. Reconnect triggers reconciliation listeners ONLY on reconnect (not initial connect) and drops duplicate eventIds', () => {
    const auth = new FakeAuthSession(makeFakeJwt('303', '701'));
    const createdSockets: FakeSocket[] = [];
    let reconnectCount = 0;
    const receivedIds: string[] = [];

    const mgr = createRealtimeClientManager({
      apiBaseUrl: 'http://localhost:4000/api/v1',
      sessionManager: auth as unknown as AuthSessionManager,
      releaseGraceMs: 0,
      createSocket: (url, opts) => {
        const sock = new FakeSocket(url, opts as Record<string, any>);
        createdSockets.push(sock);
        return sock;
      },
    });

    const unsubRecon = mgr.subscribeReconnect(() => {
      reconnectCount += 1;
    });
    const unsubEnv = mgr.subscribeEnvelopes((env) => {
      receivedIds.push(env.eventId);
    });
    const release = mgr.retain();

    try {
      const sock = createdSockets[0];
      // Initial connect -> status connected, reconnectCount still 0
      sock.connected = true;
      sock.trigger('connect');
      assert.equal(mgr.getStatus(), 'connected');
      assert.equal(reconnectCount, 0);

      // Deliver event twice -> only processed once via deduper
      const env = makeEnvelope('evt_dedup_1', REALTIME_EVENT_TYPES.NOTIFICATION_READ_ALL, { markedCount: 1 });
      sock.trigger(REALTIME_ENVELOPE_EVENT, env);
      sock.trigger(REALTIME_ENVELOPE_EVENT, env);
      assert.deepEqual(receivedIds, ['evt_dedup_1']);

      // Simulate disconnect -> reconnect
      sock.connected = false;
      sock.trigger('disconnect', 'transport close');
      assert.equal(mgr.getStatus(), 'connecting');

      sock.connected = true;
      sock.trigger('connect');
      assert.equal(mgr.getStatus(), 'connected');
      assert.equal(reconnectCount, 1, 'Reconnect must trigger cache reconciliation exactly once');
    } finally {
      unsubEnv();
      unsubRecon();
      release();
    }
  });

  test('7. Token rotation emits auth:refresh seamlessly; account switch, logout & terminal session.revoked tear down immediately', async () => {
    const auth = new FakeAuthSession(makeFakeJwt('401', '801'));
    const createdSockets: FakeSocket[] = [];

    const mgr = createRealtimeClientManager({
      apiBaseUrl: 'http://localhost:4000/api/v1',
      sessionManager: auth as unknown as AuthSessionManager,
      releaseGraceMs: 0,
      createSocket: (url, opts) => {
        const sock = new FakeSocket(url, opts as Record<string, any>);
        createdSockets.push(sock);
        return sock;
      },
    });

    const release = mgr.retain();
    try {
      const sock1 = createdSockets[0];
      sock1.connected = true;
      sock1.trigger('connect');

      // 7A. Same-user token rotation -> emits auth:refresh over open socket (no reconnect)
      const rotated = makeFakeJwt('401', '802');
      auth.rotateToken(rotated);
      assert.equal(createdSockets.length, 1);
      assert.equal(sock1.emitted.some((e) => e.event === 'auth:refresh'), true);

      // 7B. Account switch (user 401 -> user 402) -> destroys old socket & opens clean new socket
      const otherUserToken = makeFakeJwt('402', '901');
      auth.rotateToken(otherUserToken);
      assert.equal(sock1.disconnectCalls, 1, 'Previous user socket must disconnect on account switch');
      assert.equal(createdSockets.length, 2, 'New user must receive fresh isolated socket');
      const sock2 = createdSockets[1];
      sock2.connected = true;
      sock2.trigger('connect');

      // 7C. Non-terminal AUTH_TOKEN_EXPIRED -> silent refresh + reconnect WITHOUT clearing session!
      sock2.trigger(
        REALTIME_ENVELOPE_EVENT,
        makeEnvelope('evt_exp', REALTIME_EVENT_TYPES.SESSION_REVOKED, { reason: 'AUTH_TOKEN_EXPIRED' }),
      );
      await delay(20);
      assert.equal(auth.clearCalls.length, 0, 'AUTH_TOKEN_EXPIRED must NOT log out the user');
      assert.equal(createdSockets.length, 3, 'AUTH_TOKEN_EXPIRED must reconnect with fresh token');

      // 7D. Terminal TOKEN_REUSE_DETECTED -> destroys socket & clears session immediately
      const sock3 = createdSockets[2];
      sock3.connected = true;
      sock3.trigger('connect');
      sock3.trigger(
        REALTIME_ENVELOPE_EVENT,
        makeEnvelope('evt_reuse', REALTIME_EVENT_TYPES.SESSION_REVOKED, { reason: 'TOKEN_REUSE_DETECTED' }),
      );
      assert.equal(sock3.disconnectCalls, 1);
      assert.deepEqual(auth.clearCalls, ['TOKEN_REUSE_DETECTED']);
      assert.equal(mgr.getStatus(), 'disconnected');
    } finally {
      release();
    }
  });

  test('8. Static P2 security & scope verification (layout wiring, no hardcoded online, zero Redis / query JWT / P3 rooms)', () => {
    const webRoot = path.resolve(__dirname, '..');
    const apiRoot = path.resolve(__dirname, '../../api');

    const layoutSrc = fs.readFileSync(path.join(webRoot, 'src/app/layout.tsx'), 'utf8');
    assert.ok(layoutSrc.includes('<QueryProvider>') && layoutSrc.includes('<RealtimeProvider>'));

    const socialHubSrc = fs.readFileSync(path.join(webRoot, 'src/components/SocialHubPanels.tsx'), 'utf8');
    const messagingWorkspaceSrc = fs.readFileSync(
      path.join(webRoot, 'src/features/messaging/MessagingWorkspace.tsx'),
      'utf8',
    );
    assert.ok(
      socialHubSrc.includes('useRealtime') || messagingWorkspaceSrc.includes('useRealtime'),
      'MessagingWorkspace / MessagesPanel must consume useRealtime() for typing',
    );
    for (const src of [socialHubSrc, messagingWorkspaceSrc]) {
      assert.ok(
        !/<Avatar\b[^>]*\bonline(?:\s*=\s*\{?\s*true\s*\}?|\s|\/|>)/.test(src),
        'Messaging panels must never reintroduce hardcoded online indicators',
      );
    }

    const realtimeClientSrc = fs.readFileSync(path.join(webRoot, 'src/lib/realtime-client.ts'), 'utf8');
    assert.ok(!realtimeClientSrc.includes('query:'), 'Realtime client must never pass tokens in URL query');

    const gatewaySrc = fs.readFileSync(
      path.join(apiRoot, 'src/modules/realtime/realtime.gateway.ts'),
      'utf8',
    );
    assert.ok(!gatewaySrc.includes('ioredis') && !gatewaySrc.includes('redis'), 'P2 must remain strictly in-process (no Redis)');
    assert.ok(!gatewaySrc.includes('handshake.query'), 'Gateway must never authenticate from query strings');
    assert.ok(
      gatewaySrc.includes('@Inject(SessionAuthenticatorService)') &&
        gatewaySrc.includes('@Inject(CryptoService)') &&
        gatewaySrc.includes('@Inject(RebacService)') &&
        gatewaySrc.includes('@Inject(InProcessPubSubAdapter)'),
      'Gateway must declare explicit @Inject decorators for tsx watch compatibility',
    );
  });

  test('9. Phase 2C messaging realtime bridge (out-of-order dm.created, dm.delivered, monotonic dm.read, message_request.*, messaging.cache_purge & emitDelivered dedupe)', () => {
    const qc = createYamnaQueryClient();
    const auth = new FakeAuthSession(makeFakeJwt('10', '910'));
    const createdSockets: FakeSocket[] = [];
    const mgr = createRealtimeClientManager({
      apiBaseUrl: 'http://localhost:4000/api/v1',
      sessionManager: auth as unknown as AuthSessionManager,
      releaseGraceMs: 0,
      createSocket: (url, opts) => {
        const sock = new FakeSocket(url, opts as Record<string, any>);
        createdSockets.push(sock);
        return sock;
      },
    });
    const release = mgr.retain();

    try {
      const sock = createdSockets[0];
      sock.connected = true;
      sock.trigger('connect');

      // 9A. emitDelivered deduplicates repeated acks for same (convId, msgId)
      mgr.emitDelivered('700', '1001');
      mgr.emitDelivered('700', '1001');
      const deliveredEmits = sock.emitted.filter((e) => e.event === 'dm:delivered');
      assert.equal(deliveredEmits.length, 1);

      // 9B. Out-of-order dm.created maintains BigInt ascending order, replaces optimistic clientMessageId & strips localStatus!
      const threadKey = queryKeys.messages.thread('20');
      qc.setQueryData(threadKey, [
        { id: 'temp_1', clientMessageId: 'cid_100', senderUserId: '10', recipientUserId: '20', bodyText: 'First', deliveryStatus: 'sent', localStatus: 'sending', readAt: null, createdAt: '' },
        { id: '1005', senderUserId: '20', recipientUserId: '10', bodyText: 'Newer', deliveryStatus: 'sent', readAt: null, createdAt: '' },
      ]);
      applyRealtimeEventToQueryClient(
        qc,
        makeEnvelope('evt_2c_1', REALTIME_EVENT_TYPES.DM_CREATED, {
          id: '1002',
          conversationId: '700',
          clientMessageId: 'cid_100',
          senderUserId: '10',
          recipientUserId: '20',
          bodyText: 'First',
          deliveryStatus: 'sent',
          readAt: null,
          createdAt: '',
        }),
        '10',
      );
      let thread = qc.getQueryData<any[]>(threadKey)!;
      assert.deepEqual(thread.map((m) => m.id), ['1002', '1005']);
      assert.equal(thread[0].localStatus, undefined);

      // 9C. dm.delivered upgrades 'sent' -> 'delivered' and NEVER downgrades 'read'
      applyRealtimeEventToQueryClient(
        qc,
        makeEnvelope('evt_2c_2', REALTIME_EVENT_TYPES.DM_DELIVERED, {
          conversationId: '700',
          messageId: '1002',
          recipientUserId: '20',
          deliveredAt: '2026-11-24T01:00:00Z',
        }),
        '10',
      );
      thread = qc.getQueryData<any[]>(threadKey)!;
      assert.equal(thread[0].deliveryStatus, 'delivered');

      // Monotonic dm.read marks up to lastReadMessageId ('1002') and updates threadMeta.lastReadMessageIdByPeer
      qc.setQueryData(queryKeys.messages.threadMeta('20'), {
        conversationId: '700',
        viewerRequestStatus: 'accepted',
        peerRequestState: 'accepted',
        canSend: true,
        sendBlockedReason: null,
        peerCanReceiveTyping: true,
        lastReadMessageIdByPeer: null,
      });
      applyRealtimeEventToQueryClient(
        qc,
        makeEnvelope('evt_2c_3', REALTIME_EVENT_TYPES.DM_READ, {
          conversationId: '700',
          readerUserId: '20',
          peerUserId: '10',
          lastReadMessageId: '1002',
          readAt: '2026-11-24T01:01:00Z',
          markedCount: 1,
        }),
        '10',
      );
      thread = qc.getQueryData<any[]>(threadKey)!;
      assert.equal(thread[0].deliveryStatus, 'read');
      assert.equal(qc.getQueryData<any>(queryKeys.messages.threadMeta('20')).lastReadMessageIdByPeer, '1002');

      // Late dm.delivered for already-read message MUST NOT downgrade 'read' -> 'delivered'!
      applyRealtimeEventToQueryClient(
        qc,
        makeEnvelope('evt_2c_4', REALTIME_EVENT_TYPES.DM_DELIVERED, {
          conversationId: '700',
          messageId: '1002',
          recipientUserId: '20',
          deliveredAt: '2026-11-24T01:00:00Z',
        }),
        '10',
      );
      assert.equal(qc.getQueryData<any[]>(threadKey)![0].deliveryStatus, 'read');

      // 9D. message_request.created / updated / accepted / rejected synchronize requests & threadMeta
      qc.setQueryData(queryKeys.messages.requests(), { data: [], meta: {} });
      applyRealtimeEventToQueryClient(
        qc,
        makeEnvelope('evt_2c_5', REALTIME_EVENT_TYPES.MESSAGE_REQUEST_CREATED, {
          conversationId: '701',
          sender: { id: '30', username: 'u30', fullName: 'User 30', avatarMediaId: null },
          messageId: '2001',
          createdAt: '2026-11-24T01:02:00Z',
          pendingMessagesCount: 1,
          pendingRequestsCount: 1,
        }),
        '10',
      );
      assert.equal(qc.getQueryState(queryKeys.messages.requests())?.isInvalidated, true);

      qc.setQueryData(queryKeys.messages.threadMeta('30'), {
        conversationId: '701',
        viewerRequestStatus: 'pending_request',
        peerRequestState: 'accepted',
        canSend: false,
        sendBlockedReason: 'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED',
        peerCanReceiveTyping: false,
      });
      applyRealtimeEventToQueryClient(
        qc,
        makeEnvelope('evt_2c_6', REALTIME_EVENT_TYPES.MESSAGE_REQUEST_ACCEPTED, {
          conversationId: '701',
          acceptedByUserId: '10',
          peerUserId: '30',
          acceptedAt: '2026-11-24T01:03:00Z',
        }),
        '10',
      );
      const acceptedMeta = qc.getQueryData<any>(queryKeys.messages.threadMeta('30'));
      assert.equal(acceptedMeta.viewerRequestStatus, 'accepted');
      assert.equal(acceptedMeta.canSend, true);

      // 9E. messaging.cache_purge immediately purges thread, threadMeta, and strips peer from conversations/requests
      qc.setQueryData(queryKeys.messages.conversations(), {
        ok: true,
        data: [{ conversationId: '700', peer: { id: '20' } }, { conversationId: '701', peer: { id: '30' } }],
        meta: {},
      });
      applyRealtimeEventToQueryClient(
        qc,
        makeEnvelope('evt_2c_7', REALTIME_EVENT_TYPES.MESSAGING_CACHE_PURGE, {
          scope: 'messaging',
          peerUserId: '20',
          conversationId: '700',
          reason: 'BILATERAL_BLOCK',
        }),
        '10',
      );
      assert.equal(qc.getQueryData(queryKeys.messages.thread('20')), undefined);
      assert.equal(qc.getQueryData(queryKeys.messages.threadMeta('20')), undefined);
      const remainingConvs = qc.getQueryData<any>(queryKeys.messages.conversations()).data;
      assert.deepEqual(remainingConvs.map((c: any) => c.peer.id), ['30']);
    } finally {
      release();
      qc.clear();
    }
  });

  let passed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`PASS: ${t.name}`);
      passed += 1;
    } catch (err) {
      console.error(`FAIL: ${t.name}`);
      console.error(err);
      process.exitCode = 1;
    }
  }
  console.log(`\nFrontend Realtime Tests: ${passed}/${tests.length} passed`);
}

void run();
