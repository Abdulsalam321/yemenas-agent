import assert from 'node:assert/strict';
import {
  REALTIME_ENVELOPE_EVENT,
  REALTIME_EVENT_TYPES,
  REALTIME_PROTOCOL_VERSION,
} from '@yamna/shared';
import { ApiEnvelopeSuccess, YamnaApiError } from '../src/lib/api';
import { AuthSessionManager } from '../src/lib/auth-session';
import { createYamnaQueryClient, NotificationsInboxCacheData } from '../src/lib/query-client';
import { queryKeys } from '../src/lib/query-keys';
import {
  applyRealtimeEventToQueryClient,
  createRealtimeClientManager,
  EventTargetLike,
  SocketLike,
} from '../src/lib/realtime-client';
import {
  RealtimeRecoveryCoordinator,
  RealtimeRecoveryReason,
} from '../src/lib/realtime-recovery';

function makeFakeJwt(sub: string, sid = '10'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ sub, sid, ver: 1, exp: Math.floor(Date.now() / 1000) + 900 }),
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

function createFakeSession(userId = '42'): AuthSessionManager {
  const store = new Map<string, string>();
  store.set('yamna_access_token', makeFakeJwt(userId));
  store.set('yamna_refresh_token', 'rt_p4_test');
  return new AuthSessionManager({
    apiBaseUrl: 'http://localhost:4000/api/v1',
    storage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
      removeItem: (k) => {
        store.delete(k);
      },
    },
    createBroadcastChannel: () => null,
  });
}

class FakeEventTarget implements EventTargetLike {
  public visibilityState = 'visible';
  private listeners = new Map<string, Set<(...args: any[]) => void>>();

  addEventListener(type: string, listener: (...args: any[]) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (...args: any[]) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string): void {
    for (const fn of Array.from(this.listeners.get(type) ?? [])) {
      fn();
    }
  }
}

class MockSocket implements SocketLike {
  public connected = false;
  public emitted: { event: string; args: unknown[] }[] = [];
  private listeners = new Map<string, Set<(...args: any[]) => void>>();

  constructor(
    public readonly url: string,
    public readonly opts: Record<string, any>,
  ) {}

  connect(): void {
    this.connected = true;
    this.trigger('connect');
  }

  disconnect(): void {
    const wasConnected = this.connected;
    this.connected = false;
    if (wasConnected) this.trigger('disconnect', 'transport close');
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
}

function envelope<T>(data: T, meta: Record<string, unknown> = {}): ApiEnvelopeSuccess<T> {
  return {
    ok: true,
    data,
    meta: { requestId: 'req_p4', ...meta },
  };
}

async function runP4RecoveryTests() {
  console.log('=== Phase P4 Frontend Recovery & Reliability Suite ===');

  // ---------------------------------------------------------------------------
  // 1. Forward sinceId recovery for notifications, DMs, comments (including reply to older parent) & group posts
  // ---------------------------------------------------------------------------
  {
    const qc = createYamnaQueryClient();
    const session = createFakeSession('42');

    // Seed baseline caches before offline gap
    qc.setQueryData<NotificationsInboxCacheData>(queryKeys.notifications.inbox(20), {
      items: [
        {
          id: '10',
          notificationType: 'comment',
          isMandatory: false,
          actor: { id: '7', username: 'u7', fullName: 'User 7' },
          payload: { postId: '50' },
          readAt: null,
          createdAt: '2026-11-22T10:00:00Z',
        },
      ],
      unreadCount: 1,
    });
    qc.setQueryData(queryKeys.messages.thread('99'), [
      { id: '100', senderUserId: '99', recipientUserId: '42', bodyText: 'Hi', readAt: '2026-11-22T10:00:00Z', createdAt: '2026-11-22T10:00:00Z' },
    ]);
    qc.setQueryData(queryKeys.feed.post('50'), { id: '50', commentsCount: 1 });
    qc.setQueryData(queryKeys.feed.home(20), {
      pages: [{ data: [{ id: '50', commentsCount: 1 }], meta: { cursor: null, hasMore: false, requestId: '' } }],
      pageParams: [null],
    });
    qc.setQueryData(queryKeys.feed.comments('50'), [
      { id: '200', postId: '50', parentCommentId: null, commentText: 'Old root', replies: [] },
    ]);
    qc.setQueryData(queryKeys.groups.posts('88'), [
      { id: '300', groupId: '88', bodyText: 'Old group post' },
    ]);

    const fetchedPaths: string[] = [];
    let homeFeedInvalidated = false;
    qc.getQueryCache().subscribe((ev) => {
      if (ev.query.queryKey[0] === 'feed' && ev.query.queryKey[1] === 'home' && ev.type === 'updated' && (ev as any).action?.type === 'invalidate') {
        homeFeedInvalidated = true;
      }
    });

    const coordinator = new RealtimeRecoveryCoordinator({
      queryClient: qc,
      sessionManager: session,
      coalesceMs: 0,
      getActiveThreadPeerId: () => '99',
      fetcher: async <T>(path: string): Promise<ApiEnvelopeSuccess<T>> => {
        fetchedPaths.push(path);
        if (path.startsWith('/notifications?sinceId=10')) {
          return envelope(
            [
              // Includes duplicate id '10' to verify dedupe + new '11'
              { id: '10', notificationType: 'comment', isMandatory: false, actor: null, payload: {}, readAt: null, createdAt: '2026-11-22T10:00:00Z' },
              { id: '11', notificationType: 'post_reaction', isMandatory: false, actor: null, payload: {}, readAt: null, createdAt: '2026-11-22T10:05:00Z' },
            ] as unknown as T,
            { unreadCount: 2, hasMore: false },
          );
        }
        if (path === '/messages/99?sinceId=100') {
          return envelope([
            { id: '101', senderUserId: '99', recipientUserId: '42', bodyText: 'Missed DM', readAt: '2026-11-22T10:06:00Z', createdAt: '2026-11-22T10:05:00Z' },
          ] as unknown as T);
        }
        if (path === '/posts/50/comments?sinceId=200') {
          return envelope([
            // Reply to pre-sinceId parent '200' + new root '202'
            { id: '201', postId: '50', parentCommentId: '200', commentText: 'Missed reply to 200', replies: [] },
            { id: '202', postId: '50', parentCommentId: null, commentText: 'Missed root 202', replies: [] },
          ] as unknown as T);
        }
        if (path === '/groups/88/posts?sinceId=300') {
          return envelope([
            { id: '301', groupId: '88', bodyText: 'Missed group post' },
          ] as unknown as T);
        }
        throw new Error(`Unexpected path: ${path}`);
      },
    });

    const summary = await coordinator.trigger('reconnect');
    assert.equal(summary.skipped, false);
    assert.equal(summary.notificationsAdded, 1);
    assert.equal(summary.messagesAdded, 1);
    assert.equal(summary.commentsAdded, 2);
    assert.equal(summary.groupPostsAdded, 1);

    // Verify exact sinceId URLs were called
    assert.ok(fetchedPaths.includes('/notifications?sinceId=10&limit=50'));
    assert.ok(fetchedPaths.includes('/messages/99?sinceId=100'));
    assert.ok(fetchedPaths.includes('/posts/50/comments?sinceId=200'));
    assert.ok(fetchedPaths.includes('/groups/88/posts?sinceId=300'));

    // Verify merged notification inbox + authoritative unreadCount = 2
    const inbox = qc.getQueryData<NotificationsInboxCacheData>(queryKeys.notifications.inbox(20))!;
    assert.deepEqual(inbox.items.map((n) => n.id), ['11', '10']);
    assert.equal(inbox.unreadCount, 2);

    // Verify DM thread ascending order & zero duplicates
    const thread = qc.getQueryData<any[]>(queryKeys.messages.thread('99'))!;
    assert.deepEqual(thread.map((m) => m.id), ['100', '101']);

    // Verify comment tree attached reply '201' under old parent '200' and appended root '202' + updated count to 3!
    const comments = qc.getQueryData<any[]>(queryKeys.feed.comments('50'))!;
    assert.equal(comments.length, 2);
    assert.equal(comments[0].replies.length, 1);
    assert.equal(comments[0].replies[0].id, '201');
    assert.equal(qc.getQueryData<any>(queryKeys.feed.post('50')).commentsCount, 3);
    assert.equal(qc.getQueryData<any>(queryKeys.feed.home(20)).pages[0].data[0].commentsCount, 3);

    // Verify group posts descending merge
    const gPosts = qc.getQueryData<any[]>(queryKeys.groups.posts('88'))!;
    assert.deepEqual(gPosts.map((p) => p.id), ['301', '300']);

    // Verify Home Feed was NEVER auto-invalidated / auto-refetched!
    assert.equal(homeFeedInvalidated, false);

    qc.clear();
    console.log('  PASS  1. Forward sinceId recovery merges notifications, DMs, nested comments & group posts accurately with zero feed jump');
  }

  // ---------------------------------------------------------------------------
  // 2. Unauthorized Recovery (403/404) Purges Revoked Private Caches Immediately
  // ---------------------------------------------------------------------------
  {
    const qc = createYamnaQueryClient();
    const session = createFakeSession('42');

    qc.setQueryData(queryKeys.messages.thread('77'), [{ id: '5', senderUserId: '77', recipientUserId: '42', bodyText: 'Secret DM' }]);
    qc.setQueryData(queryKeys.feed.post('66'), { id: '66', bodyText: 'Soon restricted' });
    qc.setQueryData(queryKeys.feed.comments('66'), [{ id: '12', postId: '66', parentCommentId: null, commentText: 'Secret comment', replies: [] }]);
    qc.setQueryData(queryKeys.feed.home(20), {
      pages: [{ data: [{ id: '66', bodyText: 'Soon restricted' }, { id: '67', bodyText: 'Still public' }], meta: { cursor: null, hasMore: false, requestId: '' } }],
      pageParams: [null],
    });
    qc.setQueryData(queryKeys.groups.posts('44'), [{ id: '8', groupId: '44', bodyText: 'Private group post' }]);
    qc.setQueryData(queryKeys.groups.members('44', 'pending'), [{ userId: '9' }]);

    const coordinator = new RealtimeRecoveryCoordinator({
      queryClient: qc,
      sessionManager: session,
      coalesceMs: 0,
      getActiveThreadPeerId: () => '77',
      fetcher: async (path: string) => {
        if (path.startsWith('/messages/77')) {
          throw new YamnaApiError(404, { code: 'USER_NOT_FOUND', message: 'Not found', messageAr: 'غير موجود' });
        }
        if (path.startsWith('/posts/66/comments')) {
          throw new YamnaApiError(404, { code: 'NOT_FOUND', message: 'Post not found', messageAr: 'المنشور غير موجود' });
        }
        if (path.startsWith('/groups/44/posts')) {
          throw new YamnaApiError(403, { code: 'GROUP_PRIVATE_MEMBERS_ONLY', message: 'Forbidden', messageAr: 'محظور' });
        }
        return envelope([] as any);
      },
    });

    const summary = await coordinator.trigger('visibility');
    assert.equal(summary.purgedUnauthorizedCount, 3);
    assert.equal(qc.getQueryData(queryKeys.messages.thread('77')), undefined);
    assert.equal(qc.getQueryData(queryKeys.feed.post('66')), undefined);
    assert.equal(qc.getQueryData(queryKeys.feed.comments('66')), undefined);
    assert.deepEqual(
      qc.getQueryData<any>(queryKeys.feed.home(20)).pages[0].data.map((p: any) => p.id),
      ['67'],
    );
    assert.equal(qc.getQueryData(queryKeys.groups.posts('44')), undefined);
    assert.equal(qc.getQueryData(queryKeys.groups.members('44', 'pending')), undefined);

    qc.clear();
    console.log('  PASS  2. Unauthorized recovery responses (403/404) immediately purge blocked/private/restricted caches');
  }

  // ---------------------------------------------------------------------------
  // 3. Storm Coalescing & Mid-Recovery Account Switch Guard
  // ---------------------------------------------------------------------------
  {
    const qc = createYamnaQueryClient();
    const session = createFakeSession('42');
    qc.setQueryData<NotificationsInboxCacheData>(queryKeys.notifications.inbox(20), {
      items: [{ id: '1', notificationType: 'comment', isMandatory: false, actor: null, payload: {}, readAt: null, createdAt: '' }],
      unreadCount: 1,
    });

    let fetchCalls = 0;
    const coordinator = new RealtimeRecoveryCoordinator({
      queryClient: qc,
      sessionManager: session,
      coalesceMs: 500,
      fetcher: async <T>(): Promise<ApiEnvelopeSuccess<T>> => {
        fetchCalls += 1;
        return envelope([] as unknown as T, { unreadCount: 1, hasMore: false });
      },
    });

    // Simultaneous reconnect + visibility + network_online triggers coalesce into EXACTLY ONE run!
    const [r1, r2, r3] = await Promise.all([
      coordinator.trigger('reconnect'),
      coordinator.trigger('visibility'),
      coordinator.trigger('network_online'),
    ]);
    assert.equal(fetchCalls, 1);
    assert.equal(r1.skipped, false);
    assert.equal(r2.reason, r1.reason);
    assert.equal(r3.reason, r1.reason);

    // Immediate follow-up within cooldown is skipped cleanly
    const r4 = await coordinator.trigger('visibility');
    assert.equal(r4.skipped, true);
    assert.equal(fetchCalls, 1);

    // Mid-recovery account switch guard: User A starts recovery -> switches to User B before fetch resolves -> User A data discarded!
    const qc2 = createYamnaQueryClient();
    const session2 = createFakeSession('42');
    qc2.setQueryData<NotificationsInboxCacheData>(queryKeys.notifications.inbox(20), {
      items: [{ id: '50', notificationType: 'comment', isMandatory: false, actor: null, payload: {}, readAt: null, createdAt: '' }],
      unreadCount: 1,
    });
    const coordinator2 = new RealtimeRecoveryCoordinator({
      queryClient: qc2,
      sessionManager: session2,
      coalesceMs: 0,
      fetcher: async <T>(): Promise<ApiEnvelopeSuccess<T>> => {
        // Account switches from 42 -> 99 while fetch is in flight!
        session2.setTokens(makeFakeJwt('99'), 'rt_99');
        qc2.clear();
        return envelope(
          [{ id: '51', notificationType: 'comment', isMandatory: false, actor: null, payload: {}, readAt: null, createdAt: '' }] as unknown as T,
          { unreadCount: 99, hasMore: false },
        );
      },
    });
    await coordinator2.trigger('reconnect');
    assert.equal(qc2.getQueryData(queryKeys.notifications.inbox(20)), undefined);

    qc.clear();
    qc2.clear();
    console.log('  PASS  3. Recovery coalesces simultaneous triggers (no storm) and discards stale responses on account switch');
  }

  // ---------------------------------------------------------------------------
  // 4. Browser Lifecycle Triggers (visibilitychange, online, reconnect) & reconnectAttempt Telemetry
  // ---------------------------------------------------------------------------
  {
    const fakeWin = new FakeEventTarget();
    const fakeDoc = new FakeEventTarget();
    const sockets: MockSocket[] = [];
    const session = createFakeSession('42');

    const manager = createRealtimeClientManager({
      sessionManager: session,
      heartbeatIntervalMs: 0,
      windowTarget: fakeWin,
      documentTarget: fakeDoc,
      createSocket: (url, opts) => {
        const s = new MockSocket(url, opts);
        sockets.push(s);
        return s;
      },
    });

    const reasons: RealtimeRecoveryReason[] = [];
    manager.subscribeRecovery((r) => reasons.push(r));

    const release = manager.retain();
    const sock = sockets[0];
    assert.ok(sock);

    // Initial auth callback has NO reconnectAttempt
    const auth0 = await new Promise<Record<string, unknown>>((resolve) => sock.opts.auth(resolve));
    assert.equal(auth0.reconnectAttempt, undefined);

    sock.connect();
    assert.deepEqual(reasons, []); // Initial connect is NOT a reconnect recovery

    // Simulate network drop -> reconnectAttempt increments to 1
    sock.disconnect();
    const auth1 = await new Promise<Record<string, unknown>>((resolve) => sock.opts.auth(resolve));
    assert.equal(auth1.reconnectAttempt, 1);

    // Socket reconnects -> fires 'reconnect'
    sock.connect();
    assert.deepEqual(reasons, ['reconnect']);

    // Hidden -> ignored; visible -> fires 'visibility'
    fakeDoc.visibilityState = 'hidden';
    fakeDoc.dispatch('visibilitychange');
    assert.deepEqual(reasons, ['reconnect']);

    fakeDoc.visibilityState = 'visible';
    fakeDoc.dispatch('visibilitychange');
    assert.deepEqual(reasons, ['reconnect', 'visibility']);

    // Network online -> fires 'network_online'
    fakeWin.dispatch('online');
    assert.deepEqual(reasons, ['reconnect', 'visibility', 'network_online']);

    release();
    manager.disposeImmediately();
    console.log('  PASS  4. RealtimeClientManager fires recovery on reconnect, visibilitychange & online + tracks reconnectAttempt');
  }

  // ---------------------------------------------------------------------------
  // 5. Compacted PgListenNotify Payload Handling (Never Clobbers bodyText on >8KB Compaction)
  // ---------------------------------------------------------------------------
  {
    const qc = createYamnaQueryClient();
    const postKey = queryKeys.feed.post('700');
    qc.setQueryData(postKey, { id: '700', bodyText: 'Intact body text before compaction' });

    let invalidated = false;
    qc.getQueryCache().subscribe((ev) => {
      if (ev.query.queryKey[0] === 'feed' && ev.query.queryKey[1] === 'post' && (ev as any).action?.type === 'invalidate') {
        invalidated = true;
      }
    });

    applyRealtimeEventToQueryClient(
      qc,
      {
        eventId: 'evt_compact_1',
        type: REALTIME_EVENT_TYPES.POST_UPDATED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: '700',
        actorId: '1',
        payload: { __compacted: true, postId: '700', audience: 'public', isEdited: true },
      },
      '42',
    );

    // Compacted PG NOTIFY frame preserves existing bodyText and triggers clean REST invalidation!
    assert.equal(qc.getQueryData<any>(postKey).bodyText, 'Intact body text before compaction');
    assert.equal(invalidated, true);

    qc.clear();
    console.log('  PASS  5. Compacted >8KB PgListenNotify frames preserve local bodyText and trigger clean REST refetch');
  }

  // ---------------------------------------------------------------------------
  // 6. Overlap Safety: Duplicate Live Event + Recovered Item Never Duplicates State
  // ---------------------------------------------------------------------------
  {
    const qc = createYamnaQueryClient();
    const session = createFakeSession('42');
    qc.setQueryData(queryKeys.messages.thread('55'), [
      { id: '10', senderUserId: '55', recipientUserId: '42', bodyText: 'Start', readAt: null, createdAt: '' },
    ]);

    // Live socket delivers msg '11'
    applyRealtimeEventToQueryClient(
      qc,
      {
        eventId: 'evt_dm_11',
        type: REALTIME_EVENT_TYPES.DM_CREATED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: '11',
        actorId: '55',
        payload: { id: '11', senderUserId: '55', recipientUserId: '42', bodyText: 'Overlap msg', readAt: null, createdAt: '' },
      },
      '42',
    );

    // Recovery ALSO returns msg '11' and msg '12'
    const coordinator = new RealtimeRecoveryCoordinator({
      queryClient: qc,
      sessionManager: session,
      coalesceMs: 0,
      getActiveThreadPeerId: () => '55',
      fetcher: async <T>(path: string): Promise<ApiEnvelopeSuccess<T>> => {
        if (path.startsWith('/messages/55')) {
          return envelope([
            { id: '11', senderUserId: '55', recipientUserId: '42', bodyText: 'Overlap msg', readAt: '2026-11-22T12:00:00Z', createdAt: '' },
            { id: '12', senderUserId: '55', recipientUserId: '42', bodyText: 'Missed msg 12', readAt: '2026-11-22T12:00:00Z', createdAt: '' },
          ] as unknown as T);
        }
        return envelope([] as unknown as T);
      },
    });
    await coordinator.trigger('reconnect');

    const thread = qc.getQueryData<any[]>(queryKeys.messages.thread('55'))!;
    assert.deepEqual(thread.map((m) => m.id), ['10', '11', '12']);

    qc.clear();
    console.log('  PASS  6. Overlap between live WebSocket events and sinceId recovery produces zero duplicate messages');
  }

  // ---------------------------------------------------------------------------
  // 7. Browser Internet Offline / Online & Pagehide Presence Lifecycle
  // ---------------------------------------------------------------------------
  {
    const fakeWin = new FakeEventTarget();
    const fakeDoc = new FakeEventTarget();
    const sockets: MockSocket[] = [];
    const session = createFakeSession('42');

    const manager = createRealtimeClientManager({
      sessionManager: session,
      heartbeatIntervalMs: 0,
      windowTarget: fakeWin,
      documentTarget: fakeDoc,
      createSocket: (url, opts) => {
        const s = new MockSocket(url, opts);
        sockets.push(s);
        return s;
      },
    });

    const release = manager.retain();
    const sock = sockets[0];
    assert.ok(sock);
    sock.connect();
    assert.equal(manager.getStatus(), 'connected');

    // Device loses internet -> immediately disconnects and reports 'disconnected' (NOT stuck in 'connecting')
    fakeWin.dispatch('offline');
    assert.equal(sock.connected, false);
    assert.equal(manager.getStatus(), 'disconnected');

    // Device regains internet -> reconnects socket cleanly and reports 'connected'
    fakeWin.dispatch('online');
    assert.equal(sock.connected, true);
    assert.equal(manager.getStatus(), 'connected');

    // Closing app/tab (pagehide) -> immediately disconnects socket so server knows user left
    fakeWin.dispatch('pagehide');
    assert.equal(sock.connected, false);

    release();
    manager.disposeImmediately();
    console.log('  PASS  7. Browser offline/online and pagehide events accurately control live online presence status');
  }

  // ---------------------------------------------------------------------------
  // 8. Phase 2C Active-Only DM Catch-Up Isolation (NEVER recovers background threads or mutates read!)
  // ---------------------------------------------------------------------------
  {
    const qc = createYamnaQueryClient();
    const session = createFakeSession('42');

    // Two cached DM threads: '99' (actively open) and '55' (background/closed in cache)
    qc.setQueryData(queryKeys.messages.thread('99'), [
      { id: '100', senderUserId: '99', recipientUserId: '42', bodyText: 'Active thread msg', readAt: null, createdAt: '' },
    ]);
    qc.setQueryData(queryKeys.messages.thread('55'), [
      { id: '200', senderUserId: '55', recipientUserId: '42', bodyText: 'Background thread msg', readAt: null, createdAt: '' },
    ]);
    qc.setQueryData(queryKeys.messages.requests(), []);

    const fetchedPaths: string[] = [];
    const coordinator = new RealtimeRecoveryCoordinator({
      queryClient: qc,
      sessionManager: session,
      coalesceMs: 0,
      fetcher: async <T>(path: string): Promise<ApiEnvelopeSuccess<T>> => {
        fetchedPaths.push(path);
        if (path === '/messages/99?sinceId=100') {
          return envelope([
            { id: '101', senderUserId: '99', recipientUserId: '42', bodyText: 'Recovered unread msg', readAt: null, createdAt: '' },
          ] as unknown as T);
        }
        return envelope([] as unknown as T);
      },
    });

    // 8A. When NO conversation is open (activeThreadPeerId === null), ZERO /messages/* fetches occur & ['messages','list'] invalidates!
    qc.setQueryData(queryKeys.messages.search('requests', false, ''), { data: [], meta: {} });
    await coordinator.trigger('reconnect');
    assert.equal(fetchedPaths.some((p) => p.startsWith('/messages/')), false);
    assert.equal(qc.getQueryState(queryKeys.messages.requests())?.isInvalidated, true);
    assert.equal(qc.getQueryState(queryKeys.messages.search('requests', false, ''))?.isInvalidated, true);

    // 8B. When thread '99' is open, ONLY /messages/99?sinceId=100 is fetched — NEVER /messages/55, and readAt stays null!
    coordinator.setActiveThreadPeerId('99');
    const summary = await coordinator.trigger('visibility');
    assert.equal(summary.messagesAdded, 1);
    assert.ok(fetchedPaths.includes('/messages/99?sinceId=100'));
    assert.equal(fetchedPaths.some((p) => p.startsWith('/messages/55')), false);
    const activeThread = qc.getQueryData<any[]>(queryKeys.messages.thread('99'))!;
    assert.equal(activeThread.length, 2);
    assert.equal(activeThread[1].readAt, null);

    qc.clear();
    console.log('  PASS  8. Phase 2C active-only DM recovery ignores background threads, refreshes requests, and stays read-only');
  }

  console.log('\nAll 8 Frontend Phase P4 & Phase 2C Recovery & Reliability Tests Passed Cleanly!');
}

runP4RecoveryTests().catch((err) => {
  console.error('P4 Frontend Test Failure:', err);
  process.exit(1);
});
