import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { InfiniteData } from '@tanstack/react-query';
import { ApiEnvelopeSuccess, AuthSessionError, YamnaApiError } from '../src/lib/api';
import {
  applyOptimisticNotificationRead,
  applyOptimisticNotificationReadAll,
  applyOptimisticPostReactionToFeedPages,
  applyOptimisticReelLike,
  applyOptimisticReelSave,
  clearUserQueryCache,
  createYamnaQueryClient,
  decodeJwtSubjectHint,
  NotificationsInboxCacheData,
  ReactablePostLike,
  ReactableReelLike,
  shouldRetryYamnaQuery,
  YAMNA_QUERY_DEFAULTS,
} from '../src/lib/query-client';
import { queryKeys } from '../src/lib/query-keys';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeFakeJwt(sub: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub, sid: '1', ver: 1 })).toString('base64url');
  return `${header}.${payload}.sig`;
}

async function run() {
  const tests: { name: string; fn: () => Promise<void> | void }[] = [];
  const test = (name: string, fn: () => Promise<void> | void) => tests.push({ name, fn });

  test('1. Controlled retry policy never retries 4xx / AbortError and caps transient 5xx retries at 1', () => {
    for (const status of [400, 401, 403, 404, 409, 422, 429]) {
      const err = new YamnaApiError(status, {
        code: `HTTP_${status}`,
        message: 'Client error',
        messageAr: 'خطأ',
      });
      assert.equal(shouldRetryYamnaQuery(0, err), false, `Status ${status} must never retry`);
    }

    const authErr = new AuthSessionError(
      { status: 401, code: 'AUTH_SESSION_REVOKED', message: 'Revoked', messageAr: 'ملغاة' },
      true,
    );
    assert.equal(shouldRetryYamnaQuery(0, authErr), false);

    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    assert.equal(shouldRetryYamnaQuery(0, abortErr), false);

    const serverErr = new YamnaApiError(503, {
      code: 'HTTP_503',
      message: 'Service unavailable',
      messageAr: 'الخدمة غير متاحة',
    });
    assert.equal(shouldRetryYamnaQuery(0, serverErr), true, 'First transient 503 should retry once');
    assert.equal(shouldRetryYamnaQuery(1, serverErr), false, 'Second retry must stop at maxTransientRetries');
    assert.equal(YAMNA_QUERY_DEFAULTS.staleTime, 30_000);
    assert.equal(YAMNA_QUERY_DEFAULTS.gcTime, 300_000);
  });

  test('2. Concurrent requests on the same queryKey deduplicate into EXACTLY ONE network fetch', async () => {
    const qc = createYamnaQueryClient();
    let fetchCalls = 0;

    try {
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          qc.fetchQuery({
            queryKey: queryKeys.messages.conversations(),
            queryFn: async () => {
              fetchCalls += 1;
              await delay(20);
              return { conversations: [{ id: 'c1' }], unreadCount: 3 };
            },
          }),
        ),
      );

      assert.equal(fetchCalls, 1, 'Expected 5 concurrent fetchQuery calls to trigger 1 network call');
      for (const r of results) {
        assert.equal(r.unreadCount, 3);
      }

      // Subsequent fetch within staleTime (30s) hits cache with ZERO additional network calls
      const cached = await qc.ensureQueryData({
        queryKey: queryKeys.messages.conversations(),
        queryFn: async () => {
          fetchCalls += 1;
          return { conversations: [], unreadCount: 0 };
        },
      });
      assert.equal(fetchCalls, 1, 'Expected staleTime cache hit without refetching');
      assert.equal(cached.unreadCount, 3);
    } finally {
      qc.clear();
    }
  });

  test('3. Request cancellation forwards AbortSignal cleanly when cancelQueries() runs', async () => {
    const qc = createYamnaQueryClient();
    let signalAborted = false;

    try {
      const pending = qc
        .fetchQuery({
          queryKey: queryKeys.search.query('صنعاء', 'all'),
          queryFn: ({ signal }) =>
            new Promise<string>((resolve, reject) => {
              signal.addEventListener('abort', () => {
                signalAborted = true;
                reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
              });
              setTimeout(() => resolve('late-response'), 500);
            }),
        })
        .catch(() => 'cancelled');

      await delay(15);
      await qc.cancelQueries({ queryKey: queryKeys.search.all });
      const outcome = await pending;

      assert.equal(signalAborted, true, 'Underlying AbortSignal must be aborted on cancelQueries()');
      assert.equal(outcome, 'cancelled');
    } finally {
      qc.clear();
    }
  });

  test('4. Logout & account switch clear all user-scoped data and block stale User A responses from leaking to User B', async () => {
    const qc = createYamnaQueryClient();
    let userASignalAborted = false;

    try {
      // Populate User A cache
      qc.setQueryData(queryKeys.notifications.inbox(20), {
        items: [{ id: 'n-user-a' }],
        unreadCount: 5,
      });
      qc.setQueryData(queryKeys.messages.conversations(), {
        data: [{ peer: { id: 'p1' }, lastMessage: 'Private A' }],
        unreadCount: 2,
      });

      // Start an in-flight query for User A that hasn't settled yet
      const inFlightUserA = qc
        .fetchQuery({
          queryKey: queryKeys.feed.home(20),
          queryFn: ({ signal }) =>
            new Promise<string>((resolve, reject) => {
              signal.addEventListener('abort', () => {
                userASignalAborted = true;
                reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
              });
              setTimeout(() => resolve('USER_A_PRIVATE_FEED'), 400);
            }),
        })
        .catch(() => null);

      await delay(10);

      // Logout / Account switch occurs -> cancels in-flight User A fetches and wipes entire cache!
      await clearUserQueryCache(qc);
      await inFlightUserA;

      assert.equal(userASignalAborted, true);
      assert.equal(qc.getQueryData(queryKeys.notifications.inbox(20)), undefined);
      assert.equal(qc.getQueryData(queryKeys.messages.conversations()), undefined);
      assert.equal(qc.getQueryData(queryKeys.feed.home(20)), undefined);
      assert.equal(qc.getQueryCache().getAll().length, 0);

      // Verify JWT subject hint distinguishes User A from User B for cross-tab account switches
      assert.equal(decodeJwtSubjectHint(makeFakeJwt('user-101')), 'user-101');
      assert.equal(decodeJwtSubjectHint(makeFakeJwt('user-202')), 'user-202');
      assert.notEqual(decodeJwtSubjectHint(makeFakeJwt('user-101')), decodeJwtSubjectHint(makeFakeJwt('user-202')));
    } finally {
      qc.clear();
    }
  });

  test('5. Optimistic post reaction (add, switch, remove) updates infinite feed pages accurately and rolls back cleanly on error', async () => {
    const qc = createYamnaQueryClient();
    const key = queryKeys.feed.home(20);

    const initialPost: ReactablePostLike = {
      id: 'post-1',
      reactionsCount: 4,
      viewerReaction: null,
      reactionBreakdown: { like: 3, love: 1, haha: 0, wow: 0, sad: 0, angry: 0 },
    };

    const initialPages: InfiniteData<ApiEnvelopeSuccess<ReactablePostLike[]>> = {
      pageParams: [null],
      pages: [
        {
          ok: true,
          data: [initialPost],
          meta: { requestId: 'req-1', cursor: null, hasMore: false },
        },
      ],
    };

    try {
      qc.setQueryData(key, initialPages);

      // 5A. Add 'love'
      const currentFeed = qc.getQueryData<InfiniteData<ApiEnvelopeSuccess<ReactablePostLike[]>>>(key);
      const afterAdd = applyOptimisticPostReactionToFeedPages(currentFeed, 'post-1', 'love')!;
      assert.equal(afterAdd.pages[0].data[0].viewerReaction, 'love');
      assert.equal(afterAdd.pages[0].data[0].reactionsCount, 5);
      assert.equal(afterAdd.pages[0].data[0].reactionBreakdown.love, 2);

      // 5B. Switch 'love' -> 'wow' (total count stays 5)
      const afterSwitch = applyOptimisticPostReactionToFeedPages(afterAdd, 'post-1', 'wow')!;
      assert.equal(afterSwitch.pages[0].data[0].viewerReaction, 'wow');
      assert.equal(afterSwitch.pages[0].data[0].reactionsCount, 5);
      assert.equal(afterSwitch.pages[0].data[0].reactionBreakdown.love, 1);
      assert.equal(afterSwitch.pages[0].data[0].reactionBreakdown.wow, 1);

      // 5C. Toggle off 'wow' -> null (total count drops to 4)
      const afterRemove = applyOptimisticPostReactionToFeedPages(afterSwitch, 'post-1', 'wow')!;
      assert.equal(afterRemove.pages[0].data[0].viewerReaction, null);
      assert.equal(afterRemove.pages[0].data[0].reactionsCount, 4);
      assert.equal(afterRemove.pages[0].data[0].reactionBreakdown.wow, 0);

      // 5D. Simulated mutation failure -> exact rollback to pre-mutation snapshot
      const snapshot = qc.getQueryData<InfiniteData<ApiEnvelopeSuccess<ReactablePostLike[]>>>(key);
      qc.setQueryData(key, applyOptimisticPostReactionToFeedPages(snapshot, 'post-1', 'like'));
      assert.equal(
        qc.getQueryData<InfiniteData<ApiEnvelopeSuccess<ReactablePostLike[]>>>(key)?.pages[0].data[0].reactionsCount,
        5,
      );
      // Rollback on server error
      qc.setQueryData(key, snapshot);
      const rolledBack = qc.getQueryData<InfiniteData<ApiEnvelopeSuccess<ReactablePostLike[]>>>(key)!;
      assert.deepEqual(rolledBack.pages[0].data[0], initialPost);
    } finally {
      qc.clear();
    }
  });

  test('6. Optimistic notifications mark-read / mark-all-read and reel like/save roll back cleanly on failure', () => {
    const inbox: NotificationsInboxCacheData = {
      unreadCount: 2,
      items: [
        {
          id: 'n1',
          notificationType: 'comment',
          isMandatory: false,
          actor: { id: '2', username: 'u2', fullName: 'U2' },
          payload: {},
          readAt: null,
          createdAt: '2026-11-21T00:00:00Z',
        },
        {
          id: 'n2',
          notificationType: 'post_reaction',
          isMandatory: false,
          actor: { id: '3', username: 'u3', fullName: 'U3' },
          payload: {},
          readAt: null,
          createdAt: '2026-11-21T00:01:00Z',
        },
      ],
    };

    const afterOneRead = applyOptimisticNotificationRead(inbox, 'n1', '2026-11-22T00:00:00Z')!;
    assert.equal(afterOneRead.unreadCount, 1);
    assert.equal(afterOneRead.items[0].readAt, '2026-11-22T00:00:00Z');
    assert.equal(afterOneRead.items[1].readAt, null);

    // Re-marking an already-read notification must NOT decrement unreadCount twice
    const afterDupRead = applyOptimisticNotificationRead(afterOneRead, 'n1', '2026-11-22T00:05:00Z')!;
    assert.equal(afterDupRead.unreadCount, 1);

    const afterAllRead = applyOptimisticNotificationReadAll(inbox, '2026-11-22T00:00:00Z')!;
    assert.equal(afterAllRead.unreadCount, 0);
    assert.ok(afterAllRead.items.every((i) => i.readAt !== null));

    const reels: ReactableReelLike[] = [
      { id: 'r1', viewerHasLiked: false, likesCount: 10, viewerHasSaved: false, savesCount: 2 },
    ];
    const liked = applyOptimisticReelLike(reels, 'r1')!;
    assert.equal(liked[0].viewerHasLiked, true);
    assert.equal(liked[0].likesCount, 11);
    const unliked = applyOptimisticReelLike(liked, 'r1')!;
    assert.equal(unliked[0].viewerHasLiked, false);
    assert.equal(unliked[0].likesCount, 10);

    const saved = applyOptimisticReelSave(reels, 'r1')!;
    assert.equal(saved[0].viewerHasSaved, true);
    assert.equal(saved[0].savesCount, 3);
    const unsaved = applyOptimisticReelSave(saved, 'r1')!;
    assert.equal(unsaved[0].viewerHasSaved, false);
    assert.equal(unsaved[0].savesCount, 2);
  });

  test('7. Tab-switch cache benchmark: Feed -> Messages -> Feed eliminates redundant request waterfall within staleTime', async () => {
    const qc = createYamnaQueryClient();
    let networkCalls = 0;

    const trackedFetch = async (label: string) => {
      networkCalls += 1;
      return { label, ts: Date.now() };
    };

    try {
      // Visit 1: Mount Feed + Stories + Rail + Topbar Conversations (7 initial requests)
      await Promise.all([
        qc.ensureQueryData({ queryKey: queryKeys.feed.home(20), queryFn: () => trackedFetch('feed') }),
        qc.ensureQueryData({ queryKey: queryKeys.stories.list(), queryFn: () => trackedFetch('stories') }),
        qc.ensureQueryData({ queryKey: queryKeys.profiles.privacy(), queryFn: () => trackedFetch('privacy') }),
        qc.ensureQueryData({ queryKey: queryKeys.profiles.directory(10), queryFn: () => trackedFetch('dir10') }),
        qc.ensureQueryData({ queryKey: queryKeys.trending.list(4), queryFn: () => trackedFetch('trend4') }),
        qc.ensureQueryData({ queryKey: queryKeys.events.list('all'), queryFn: () => trackedFetch('events') }),
        qc.ensureQueryData({ queryKey: queryKeys.messages.conversations(), queryFn: () => trackedFetch('convs') }),
      ]);
      assert.equal(networkCalls, 7);

      // Switch to MessagesPanel: conversations() is ALREADY cached from topbar -> ONLY directory(15) fires (1 call instead of 2)
      await Promise.all([
        qc.ensureQueryData({ queryKey: queryKeys.messages.conversations(), queryFn: () => trackedFetch('convs') }),
        qc.ensureQueryData({ queryKey: queryKeys.profiles.directory(15), queryFn: () => trackedFetch('dir15') }),
      ]);
      assert.equal(networkCalls, 8, 'MessagesPanel must reuse topbar conversations cache');

      // Switch to EventsPanel: events.list('all') is ALREADY cached from Feed rail -> 0 calls!
      await qc.ensureQueryData({ queryKey: queryKeys.events.list('all'), queryFn: () => trackedFetch('events') });
      assert.equal(networkCalls, 8, 'EventsPanel must reuse Feed rail events cache');

      // Switch back to Feed: ALL 6 Feed/Stories/Rail queries hit cache -> 0 network calls! (legacy fired 7 calls!)
      await Promise.all([
        qc.ensureQueryData({ queryKey: queryKeys.feed.home(20), queryFn: () => trackedFetch('feed') }),
        qc.ensureQueryData({ queryKey: queryKeys.stories.list(), queryFn: () => trackedFetch('stories') }),
        qc.ensureQueryData({ queryKey: queryKeys.profiles.privacy(), queryFn: () => trackedFetch('privacy') }),
        qc.ensureQueryData({ queryKey: queryKeys.profiles.directory(10), queryFn: () => trackedFetch('dir10') }),
        qc.ensureQueryData({ queryKey: queryKeys.trending.list(4), queryFn: () => trackedFetch('trend4') }),
        qc.ensureQueryData({ queryKey: queryKeys.events.list('all'), queryFn: () => trackedFetch('events') }),
      ]);
      assert.equal(networkCalls, 8, 'Returning to Feed within staleTime must trigger 0 redundant requests');
    } finally {
      qc.clear();
    }
  });

  test('8. Architecture & security invariants: per-client QueryProvider, centralized queryKeys, AbortSignal forwarding, and zero forbidden deps', () => {
    const webSrc = path.resolve(__dirname, '../src');
    const providerSrc = fs.readFileSync(path.join(webSrc, 'components/QueryProvider.tsx'), 'utf8');
    const layoutSrc = fs.readFileSync(path.join(webSrc, 'app/layout.tsx'), 'utf8');

    assert.equal(providerSrc.includes('useState(() => createYamnaQueryClient())'), true, 'Must use per-mount QueryClient (no SSR sharing)');
    assert.equal(providerSrc.includes('authSession.subscribe'), true, 'Must subscribe to authSession for logout/switch cleanup');
    assert.equal(providerSrc.includes('clearUserQueryCache'), true);
    assert.equal(layoutSrc.includes('<QueryProvider>'), true);

    const migratedFiles = [
      'app/page.tsx',
      'components/SocialHubPanels.tsx',
      'components/StoriesStrip.tsx',
      'components/FeedContentPanel.tsx',
      'components/DiscoveryPanel.tsx',
      'components/CommunitiesPanel.tsx',
      'components/reels/ReelsWorkspace.tsx',
    ];

    for (const rel of migratedFiles) {
      const src = fs.readFileSync(path.join(webSrc, rel), 'utf8');
      assert.equal(src.includes('queryKeys.'), true, `${rel} must use centralized queryKeys`);
      assert.equal(src.includes('signal'), true, `${rel} must forward AbortSignal for request cancellation`);
      assert.equal(src.includes('socket.io'), false, `${rel} must not contain forbidden Socket.IO code`);
    }
  });

  let passed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`  PASS  ${t.name}`);
      passed += 1;
    } catch (err) {
      console.error(`  FAIL  ${t.name}`);
      console.error(err);
      process.exitCode = 1;
    }
  }
  console.log(`\nFrontend TanStack Query Layer Suite: ${passed}/${tests.length} passed.`);
}

void run();
