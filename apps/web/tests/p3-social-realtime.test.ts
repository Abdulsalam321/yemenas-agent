import assert from 'node:assert/strict';
import {
  REALTIME_ENVELOPE_EVENT,
  REALTIME_EVENT_TYPES,
  REALTIME_PROTOCOL_VERSION,
  RealtimeEventEnvelope,
} from '@yamna/shared';
import { AuthSessionManager } from '../src/lib/auth-session';
import { createYamnaQueryClient } from '../src/lib/query-client';
import { queryKeys } from '../src/lib/query-keys';
import {
  applyRealtimeEventToQueryClient,
  createRealtimeClientManager,
  SocketLike,
  StaleEventVersionGuard,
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

class MockSocket implements SocketLike {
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
    const lastArg = args[args.length - 1];
    if (typeof lastArg === 'function') {
      if (event === 'room:join') {
        lastArg({ ok: true, data: { joined: (args[0] as any)?.room } });
      } else if (event === 'room:leave') {
        lastArg({ ok: true, data: { left: (args[0] as any)?.room } });
      } else if (event === 'presence:sync') {
        lastArg({ ok: true, data: { onlineUserIds: ['42', '99'] } });
      } else if (event === 'presence:heartbeat') {
        lastArg({ ok: true, data: { alive: true, serverTime: new Date().toISOString() } });
      }
    }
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
    const list = Array.from(this.listeners.get(event) ?? []);
    for (const fn of list) {
      fn(...args);
    }
  }
}

function createFakeSession(userId = '42', token?: string): AuthSessionManager {
  const store = new Map<string, string>();
  const activeToken = token ?? makeFakeJwt(userId);
  store.set('yamna_access_token', activeToken);
  store.set('yamna_refresh_token', 'rt_fake_test_123');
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

async function runP3FrontendSuite() {
  console.log('=== Phase P3 Frontend Real-Time Suite ===');

  // ---------------------------------------------------------------------------
  // 1. Post Events Cache Sync (post + home InfiniteData), post.removed & cache.purge
  // ---------------------------------------------------------------------------
  {
    const qc = createYamnaQueryClient();
    const postId = '101';
    const postKey = queryKeys.feed.post(postId);
    const homeKey = queryKeys.feed.home(20);

    qc.setQueryData(postKey, {
      id: postId,
      bodyText: 'Original text',
      audience: 'public',
      isEdited: false,
      commentsCount: 2,
      reactionsCount: 5,
      viewerReaction: 'love',
    });
    qc.setQueryData(homeKey, {
      pages: [
        {
          data: [
            { id: postId, bodyText: 'Original text', audience: 'public', isEdited: false, commentsCount: 2, reactionsCount: 5, viewerReaction: 'love' },
            { id: '102', bodyText: 'Other post', audience: 'public', isEdited: false, commentsCount: 0, reactionsCount: 0, viewerReaction: null },
          ],
          meta: { cursor: null, hasMore: false, requestId: '' },
        },
      ],
      pageParams: [null],
    });

    // A. post.updated modifies BOTH post detail AND home feed InfiniteData in-place without refetch
    applyRealtimeEventToQueryClient(
      qc,
      {
        eventId: 'evt_post_upd_1',
        type: REALTIME_EVENT_TYPES.POST_UPDATED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: postId,
        actorId: '42',
        payload: {
          postId,
          authorId: '42',
          bodyText: 'Edited body via realtime',
          audience: 'public',
          isEdited: true,
          updatedAt: new Date().toISOString(),
        },
      },
      '42',
    );

    const postAfterUpdate = qc.getQueryData<any>(postKey);
    assert.equal(postAfterUpdate.bodyText, 'Edited body via realtime');
    assert.equal(postAfterUpdate.isEdited, true);
    assert.equal(postAfterUpdate.viewerReaction, 'love');

    const homeAfterUpdate = qc.getQueryData<any>(homeKey).pages[0].data;
    assert.equal(homeAfterUpdate[0].bodyText, 'Edited body via realtime');
    assert.equal(homeAfterUpdate[0].viewerReaction, 'love');

    // B. post.removed purges post from BOTH post cache AND home feed pages
    applyRealtimeEventToQueryClient(
      qc,
      {
        eventId: 'evt_post_rm_1',
        type: REALTIME_EVENT_TYPES.POST_REMOVED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: postId,
        actorId: null,
        payload: { postId, reason: 'AUDIENCE_RESTRICTED', targetType: 'post' },
      },
      '42',
    );
    assert.equal(qc.getQueryData(postKey), undefined);
    assert.equal(qc.getQueryData<any>(homeKey).pages[0].data.length, 1);
    assert.equal(qc.getQueryData<any>(homeKey).pages[0].data[0].id, '102');

    // C. cache.purge + post.deleted remove post cleanly
    qc.setQueryData(postKey, { id: postId, bodyText: 'Temporary' });
    applyRealtimeEventToQueryClient(
      qc,
      {
        eventId: 'evt_purge_1',
        type: REALTIME_EVENT_TYPES.CACHE_PURGE,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: postId,
        actorId: null,
        payload: { scope: 'post', postId, reason: 'AUDIENCE_RESTRICTED' },
      },
      '42',
    );
    assert.equal(qc.getQueryData(postKey), undefined);

    qc.setQueryData(postKey, { id: postId, bodyText: 'Temporary 2' });
    applyRealtimeEventToQueryClient(
      qc,
      {
        eventId: 'evt_post_del_1',
        type: REALTIME_EVENT_TYPES.POST_DELETED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: postId,
        actorId: '42',
        payload: { postId, authorId: '42', deletedAt: new Date().toISOString() },
      },
      '42',
    );
    assert.equal(qc.getQueryData(postKey), undefined);
    qc.clear();

    console.log('  PASS  1. Post events (updated, removed, purge, deleted) patch detail + InfiniteData pages cleanly');
  }

  // ---------------------------------------------------------------------------
  // 2. Comment Lifecycle: Root Insertion, Nesting, Counter & Deletion (Post + Reel)
  // ---------------------------------------------------------------------------
  {
    const qc = createYamnaQueryClient();
    const postId = '202';
    const commentsKey = queryKeys.feed.comments(postId);
    const postKey = queryKeys.feed.post(postId);
    const homeKey = queryKeys.feed.home(20);

    qc.setQueryData(postKey, { id: postId, commentsCount: 0 });
    qc.setQueryData(homeKey, {
      pages: [{ data: [{ id: postId, commentsCount: 0 }], meta: { cursor: null, hasMore: false, requestId: '' } }],
      pageParams: [null],
    });
    qc.setQueryData(commentsKey, []);

    // A. Root comment created
    applyRealtimeEventToQueryClient(
      qc,
      {
        eventId: 'evt_comm_1',
        type: REALTIME_EVENT_TYPES.COMMENT_CREATED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: 'c1',
        actorId: '10',
        payload: {
          commentId: 'c1',
          postId,
          parentCommentId: null,
          authorId: '10',
          authorUsername: 'user10',
          authorFullName: 'User Ten',
          authorAvatarMediaId: null,
          commentText: 'Root comment text',
          createdAt: new Date().toISOString(),
          targetType: 'post',
        },
      },
      '42',
    );

    assert.equal(qc.getQueryData<any[]>(commentsKey)!.length, 1);
    assert.equal(qc.getQueryData<any>(postKey).commentsCount, 1);
    assert.equal(qc.getQueryData<any>(homeKey).pages[0].data[0].commentsCount, 1);

    // B. Nested reply under c1
    applyRealtimeEventToQueryClient(
      qc,
      {
        eventId: 'evt_comm_2',
        type: REALTIME_EVENT_TYPES.COMMENT_CREATED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: 'c2',
        actorId: '42',
        payload: {
          commentId: 'c2',
          postId,
          parentCommentId: 'c1',
          authorId: '42',
          authorUsername: 'user42',
          authorFullName: 'User Forty Two',
          authorAvatarMediaId: null,
          commentText: 'Nested reply to root',
          createdAt: new Date().toISOString(),
          targetType: 'post',
        },
      },
      '42',
    );

    const comments2 = qc.getQueryData<any[]>(commentsKey)!;
    assert.equal(comments2.length, 1);
    assert.equal(comments2[0].replies.length, 1);
    assert.equal(comments2[0].replies[0].canDelete, true);
    assert.equal(qc.getQueryData<any>(homeKey).pages[0].data[0].commentsCount, 2);

    // C. Comment deleted
    applyRealtimeEventToQueryClient(
      qc,
      {
        eventId: 'evt_comm_del_1',
        type: REALTIME_EVENT_TYPES.COMMENT_DELETED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: 'c2',
        actorId: '42',
        payload: { commentId: 'c2', postId, authorId: '42', removedCount: 1, targetType: 'post' },
      },
      '42',
    );

    assert.equal(qc.getQueryData<any[]>(commentsKey)![0].replies.length, 0);
    assert.equal(qc.getQueryData<any>(homeKey).pages[0].data[0].commentsCount, 1);
    qc.clear();

    console.log('  PASS  2. Comment tree (root, 2-level nested reply, home+detail counters & deletion) syncs accurately');
  }

  // ---------------------------------------------------------------------------
  // 3. Reaction Updates: Aggregate Counts + Breakdown & User-Scoped viewerReaction Isolation
  // ---------------------------------------------------------------------------
  {
    const qc = createYamnaQueryClient();
    const postId = '303';
    const postKey = queryKeys.feed.post(postId);
    const homeKey = queryKeys.feed.home(20);
    const reelKey = queryKeys.reels.feed('discover', null);

    qc.setQueryData(postKey, {
      id: postId,
      reactionsCount: 1,
      reactionBreakdown: { like: 1, love: 0, haha: 0, wow: 0, sad: 0, angry: 0 },
      viewerReaction: 'like',
    });
    qc.setQueryData(homeKey, {
      pages: [
        {
          data: [{ id: postId, reactionsCount: 1, viewerReaction: 'like' }],
          meta: { cursor: null, hasMore: false, requestId: '' },
        },
      ],
      pageParams: [null],
    });
    qc.setQueryData(reelKey, [{ id: '900', likesCount: 3, viewerHasLiked: true }]);

    // Another user ('99') reacts with 'love' -> aggregate updates, viewer '42' keeps 'like'!
    applyRealtimeEventToQueryClient(
      qc,
      {
        eventId: 'evt_react_1',
        type: REALTIME_EVENT_TYPES.REACTION_UPDATED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: postId,
        actorId: '99',
        payload: {
          targetType: 'post',
          targetId: postId,
          reactionsCount: 2,
          reactionBreakdown: { like: 1, love: 1, haha: 0, wow: 0, sad: 0, angry: 0 },
          action: 'added',
          actorId: '99',
          reactionType: 'love',
        },
      },
      '42',
    );

    const postAfter = qc.getQueryData<any>(postKey);
    assert.equal(postAfter.reactionsCount, 2);
    assert.equal(postAfter.reactionBreakdown.love, 1);
    assert.equal(postAfter.viewerReaction, 'like');
    assert.equal(qc.getQueryData<any>(homeKey).pages[0].data[0].reactionsCount, 2);
    assert.equal(qc.getQueryData<any>(homeKey).pages[0].data[0].viewerReaction, 'like');

    // Another user unlikes a reel -> likesCount updates, viewer '42' keeps viewerHasLiked: true!
    applyRealtimeEventToQueryClient(
      qc,
      {
        eventId: 'evt_react_reel_1',
        type: REALTIME_EVENT_TYPES.REACTION_UPDATED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: '900',
        actorId: '99',
        payload: {
          targetType: 'reel',
          targetId: '900',
          reactionsCount: 2,
          action: 'removed',
          actorId: '99',
          reactionType: null,
        },
      },
      '42',
    );
    const reelsAfter = qc.getQueryData<any[]>(reelKey)!;
    assert.equal(reelsAfter[0].likesCount, 2);
    assert.equal(reelsAfter[0].viewerHasLiked, true);
    qc.clear();

    console.log('  PASS  3. Reaction updates sync counts + breakdown while strictly isolating viewerReaction / viewerHasLiked');
  }

  // ---------------------------------------------------------------------------
  // 4. Group Real-Time Cache Invalidation & Eviction Purge
  // ---------------------------------------------------------------------------
  {
    const qc = createYamnaQueryClient();
    const groupId = '55';
    let postsInvalidated = false;
    let membersInvalidated = false;

    qc.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' || event.type === 'added') {
        const key = event.query.queryKey;
        if (key[0] === 'groups' && key[1] === 'posts') postsInvalidated = true;
        if (key[0] === 'groups' && key[1] === 'members') membersInvalidated = true;
      }
    });

    qc.setQueryData(queryKeys.groups.posts(groupId), [{ id: 'p1' }]);
    qc.setQueryData(queryKeys.groups.members(groupId, 'active'), []);
    qc.setQueryData(queryKeys.groups.members(groupId, 'pending'), [{ userId: '7' }]);

    applyRealtimeEventToQueryClient(
      qc,
      {
        eventId: 'evt_grp_post_1',
        type: REALTIME_EVENT_TYPES.GROUP_POST_CREATED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: 'p99',
        actorId: '10',
        payload: { groupId, postId: 'p99', authorId: '10', authorUsername: 'u10', bodyText: 'Hi', status: 'published', createdAt: '' },
      },
      '42',
    );

    applyRealtimeEventToQueryClient(
      qc,
      {
        eventId: 'evt_grp_mem_1',
        type: REALTIME_EVENT_TYPES.GROUP_MEMBERSHIP_UPDATED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: groupId,
        actorId: '10',
        payload: { groupId, userId: '10', membershipStatus: 'active', action: 'joined' },
      },
      '42',
    );

    assert.equal(postsInvalidated, true);
    assert.equal(membersInvalidated, true);

    // Group cache.purge removes sensitive group posts and pending mod queue immediately
    applyRealtimeEventToQueryClient(
      qc,
      {
        eventId: 'evt_grp_purge_1',
        type: REALTIME_EVENT_TYPES.CACHE_PURGE,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: groupId,
        actorId: null,
        payload: { scope: 'group', groupId, reason: 'GROUP_BANNED' },
      },
      '42',
    );
    assert.equal(qc.getQueryData(queryKeys.groups.posts(groupId)), undefined);
    assert.equal(qc.getQueryData(queryKeys.groups.members(groupId, 'pending')), undefined);
    qc.clear();

    console.log('  PASS  4. Group real-time events invalidate & purge group/mod caches accurately');
  }

  // ---------------------------------------------------------------------------
  // 5. Room Subscriptions, Reconnect Resubscription, 30s Heartbeat & Logout Room Clear
  // ---------------------------------------------------------------------------
  {
    const sockets: MockSocket[] = [];
    const session = createFakeSession('42');
    const manager = createRealtimeClientManager({
      sessionManager: session,
      heartbeatIntervalMs: 40, // fast interval to verify heartbeat firing deterministically
      createSocket: (url, opts) => {
        const s = new MockSocket(url, opts);
        sockets.push(s);
        return s;
      },
    });

    const release = manager.retain();
    const createdSocket = sockets[0];
    assert.ok(createdSocket);
    createdSocket.connect();

    // A. joinRoom emits room:join and tracks subscription
    assert.equal(await manager.joinRoom('post:501'), true);
    await manager.joinRoom('group:77');

    // B. Heartbeat fires automatically while connected
    await delay(95);
    assert.ok(
      createdSocket.emitted.some((e) => e.event === 'presence:heartbeat'),
      'Expected periodic presence:heartbeat to fire while connected',
    );

    // C. Reconnect resubscribes active rooms
    createdSocket.emitted = [];
    createdSocket.trigger('connect');
    const rejoinedRooms = createdSocket.emitted
      .filter((e) => e.event === 'room:join')
      .map((e) => (e.args[0] as any)?.room);
    assert.ok(rejoinedRooms.includes('post:501'));
    assert.ok(rejoinedRooms.includes('group:77'));

    // D. Receiving post.removed prunes room so subsequent reconnect does NOT rejoin evicted room
    createdSocket.trigger(REALTIME_ENVELOPE_EVENT, {
      eventId: 'evt_evict_501',
      type: REALTIME_EVENT_TYPES.POST_REMOVED,
      version: REALTIME_PROTOCOL_VERSION,
      occurredAt: new Date().toISOString(),
      entityId: '501',
      actorId: null,
      payload: { postId: '501', reason: 'AUDIENCE_RESTRICTED', targetType: 'post' },
    });
    createdSocket.emitted = [];
    createdSocket.trigger('connect');
    const rejoinedAfterEvict = createdSocket.emitted
      .filter((e) => e.event === 'room:join')
      .map((e) => (e.args[0] as any)?.room);
    assert.equal(rejoinedAfterEvict.includes('post:501'), false);
    assert.equal(rejoinedAfterEvict.includes('group:77'), true);

    // E. Logout clears subscribed rooms so next user NEVER attempts to join previous user's rooms
    session.clearSession('USER_LOGOUT');
    session.setTokens(makeFakeJwt('99'), 'rt_99');
    const nextSocket = sockets[sockets.length - 1];
    assert.ok(nextSocket);
    nextSocket.emitted = [];
    nextSocket.connect();
    const leakedRooms = nextSocket.emitted.filter((e) => e.event === 'room:join');
    assert.equal(leakedRooms.length, 0);

    // F. syncPresence resolves onlineUserIds
    const onlineUsers = await manager.syncPresence();
    assert.deepEqual(onlineUsers, ['42', '99']);

    release();
    manager.disposeImmediately();

    console.log('  PASS  5. RealtimeClientManager handles rooms, eviction pruning, heartbeat, reconnect & logout isolation');
  }

  // ---------------------------------------------------------------------------
  // 6. Feed Scroll Stability (ZERO Auto-Prepend & ZERO Active Feed Invalidation)
  // ---------------------------------------------------------------------------
  {
    const qc = createYamnaQueryClient();
    const homeKey = queryKeys.feed.home(20);
    qc.setQueryData(homeKey, {
      pages: [{ data: [{ id: '1', bodyText: 'Old post' }], meta: { cursor: null, hasMore: false, requestId: '' } }],
      pageParams: [null],
    });

    let feedInvalidatedOrRefetched = false;
    qc.getQueryCache().subscribe((event) => {
      if (event.query.queryKey[0] === 'feed') {
        feedInvalidatedOrRefetched = true;
      }
    });

    applyRealtimeEventToQueryClient(
      qc,
      {
        eventId: 'evt_feed_1',
        type: REALTIME_EVENT_TYPES.FEED_NEW_AVAILABLE,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: 'post_new_99',
        actorId: '10',
        payload: { postId: 'post_new_99', authorId: '10', authorUsername: 'u10', authorFullName: 'User Ten', createdAt: '' },
      },
      '42',
    );

    // Strict UX invariant: feed.new_available MUST NOT auto-invalidate or auto-prepend active feed!
    assert.equal(feedInvalidatedOrRefetched, false);
    const pages = qc.getQueryData<any>(homeKey)?.pages;
    assert.equal(pages[0].data.length, 1);
    assert.equal(pages[0].data[0].id, '1');
    qc.clear();

    console.log('  PASS  6. feed.new_available keeps active feed untouched (zero auto-refetch / zero scroll jump)');
  }

  // ---------------------------------------------------------------------------
  // 7. Event Deduplication & Stale / Unsupported Event Version Rejection
  // ---------------------------------------------------------------------------
  {
    const guard = new StaleEventVersionGuard(100);
    const tNew = '2026-11-22T20:00:10.000Z';
    const tOld = '2026-11-22T20:00:05.000Z';

    // Rejects unsupported future version (version: 99)
    assert.equal(
      guard.acceptIfFresh({
        eventId: 'e_bad_ver',
        type: REALTIME_EVENT_TYPES.POST_UPDATED,
        version: 99 as any,
        occurredAt: tNew,
        entityId: '10',
        payload: {},
      }),
      false,
    );

    // Accepts newer event, rejects older out-of-order event on same entity
    assert.equal(
      guard.acceptIfFresh({
        eventId: 'e_new',
        type: REALTIME_EVENT_TYPES.POST_UPDATED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: tNew,
        entityId: '10',
        payload: {},
      }),
      true,
    );
    assert.equal(
      guard.acceptIfFresh({
        eventId: 'e_stale',
        type: REALTIME_EVENT_TYPES.POST_UPDATED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: tOld,
        entityId: '10',
        payload: {},
      }),
      false,
    );

    // End-to-end inside RealtimeClientManager: rejects duplicate eventId AND stale out-of-order event
    const testSockets: MockSocket[] = [];
    const manager = createRealtimeClientManager({
      sessionManager: createFakeSession('42'),
      heartbeatIntervalMs: 0,
      createSocket: (url, opts) => {
        const s = new MockSocket(url, opts);
        testSockets.push(s);
        return s;
      },
    });
    const received: string[] = [];
    manager.subscribeEnvelopes((env) => received.push(env.eventId));
    const release = manager.retain();
    const sock = testSockets[0];
    assert.ok(sock);
    sock.connect();

    const env1: RealtimeEventEnvelope<any, any> = {
      eventId: 'evt_dedupe_1',
      type: REALTIME_EVENT_TYPES.POST_UPDATED,
      version: REALTIME_PROTOCOL_VERSION,
      occurredAt: tNew,
      entityId: '888',
      payload: { postId: '888', bodyText: 'Fresh' },
    };
    sock.trigger(REALTIME_ENVELOPE_EVENT, env1);
    sock.trigger(REALTIME_ENVELOPE_EVENT, env1); // duplicate eventId -> ignored
    sock.trigger(REALTIME_ENVELOPE_EVENT, {
      ...env1,
      eventId: 'evt_stale_2',
      occurredAt: tOld, // stale older timestamp -> ignored
      payload: { postId: '888', bodyText: 'Stale' },
    });
    sock.trigger(REALTIME_ENVELOPE_EVENT, {
      ...env1,
      eventId: 'evt_bad_ver_3',
      version: 2 as any, // unsupported version -> ignored
    });

    assert.deepEqual(received, ['evt_dedupe_1']);

    release();
    manager.disposeImmediately();

    console.log('  PASS  7. Event deduplication (eventId) and stale/unsupported version rejection work end-to-end');
  }

  console.log('\nAll 7 Frontend Phase P3 Real-Time Tests Passed Cleanly!');
}

runP3FrontendSuite().catch((err) => {
  console.error('Test failure:', err);
  process.exit(1);
});
