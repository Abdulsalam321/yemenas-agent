import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  createMediaBlobCache,
  createMediaStreamTicketCache,
  DEFAULT_MEDIA_CACHE_LIMITS,
  MediaFetchResponseLike,
} from '../src/lib/media-cache';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run() {
  const tests: { name: string; fn: () => Promise<void> | void }[] = [];
  const test = (name: string, fn: () => Promise<void> | void) => tests.push({ name, fn });

  test('1. LRU count eviction promotes recently accessed items and revokes evicted URLs', async () => {
    const created: string[] = [];
    const revoked: string[] = [];
    let seq = 0;

    const cache = createMediaBlobCache({
      apiBaseUrl: 'http://test.local/api/v1',
      maxEntries: 3,
      maxTotalBytes: 10_000,
      resolveToken: () => 'tok_1',
      fetchFn: async () => ({
        ok: true,
        status: 200,
        blob: async () => ({ size: 100 }),
      }),
      createObjectURL: () => {
        const u = `blob:test/${++seq}`;
        created.push(u);
        return u;
      },
      revokeObjectURL: (u) => {
        revoked.push(u);
      },
    });

    const uA = await cache.fetchUrl('A');
    const uB = await cache.fetchUrl('B');
    const uC = await cache.fetchUrl('C');
    assert.ok(uA && uB && uC);
    assert.equal(cache.getStats().entryCount, 3);

    // Access A -> A becomes MRU, B becomes LRU!
    const uA2 = await cache.fetchUrl('A');
    assert.equal(uA2, uA);

    // Insert D -> MUST evict B (LRU), keeping A, C, D
    const uD = await cache.fetchUrl('D');
    assert.ok(uD);
    assert.equal(cache.has('B'), false);
    assert.equal(cache.has('A'), true);
    assert.equal(cache.has('C'), true);
    assert.equal(cache.has('D'), true);
    assert.deepEqual(revoked, [uB]);
    assert.equal(cache.getStats().evictionCount, 1);
  });

  test('2. LRU byte-budget cap keeps total cached Blob bytes strictly bounded under repeated views', async () => {
    let seq = 0;
    let peakBytes = 0;
    const revoked: string[] = [];

    const cache = createMediaBlobCache({
      apiBaseUrl: 'http://test.local/api/v1',
      maxEntries: 100,
      maxTotalBytes: 1024, // 1 KiB ceiling
      resolveToken: () => 'tok_1',
      fetchFn: async () => ({
        ok: true,
        status: 200,
        blob: async () => ({ size: 256 }),
      }),
      createObjectURL: () => `blob:mem/${++seq}`,
      revokeObjectURL: (u) => revoked.push(u),
    });

    // Simulate scrolling through 50 distinct images (12,800 bytes total downloaded)
    for (let i = 1; i <= 50; i += 1) {
      const lease = await cache.acquire(`img-${i}`);
      assert.ok(lease);
      peakBytes = Math.max(peakBytes, cache.getStats().totalBytes);
      lease.release();
    }

    const stats = cache.getStats();
    assert.ok(peakBytes <= 1024, `Expected peak cached bytes <= 1024, got ${peakBytes}`);
    assert.equal(stats.totalBytes, 1024);
    assert.equal(stats.entryCount, 4);
    assert.equal(revoked.length, 46);
    assert.equal(stats.evictionCount, 46);
    assert.equal(DEFAULT_MEDIA_CACHE_LIMITS.maxEntries, 64);
    assert.equal(DEFAULT_MEDIA_CACHE_LIMITS.maxTotalBytes, 24 * 1024 * 1024);
  });

  test('3. Active-use protection: URLs with active leases are NEVER revoked while mounted, and revoke safely upon final release', async () => {
    let seq = 0;
    const revoked: string[] = [];

    const cache = createMediaBlobCache({
      apiBaseUrl: 'http://test.local/api/v1',
      maxEntries: 2,
      maxTotalBytes: 10_000,
      resolveToken: () => 'tok_1',
      fetchFn: async () => ({
        ok: true,
        status: 200,
        blob: async () => ({ size: 100 }),
      }),
      createObjectURL: () => `blob:pin/${++seq}`,
      revokeObjectURL: (u) => revoked.push(u),
    });

    // Pin A with 2 concurrent mounted components
    const leaseA1 = await cache.acquire('A');
    const leaseA2 = await cache.acquire('A');
    assert.ok(leaseA1 && leaseA2);
    assert.equal(leaseA1.url, leaseA2.url);

    // Load unpinned B, C, D -> cache overflows maxEntries=2, MUST skip pinned A and evict unpinned entries instead
    const leaseB = await cache.acquire('B');
    leaseB!.release();
    const leaseC = await cache.acquire('C');
    leaseC!.release();
    const leaseD = await cache.acquire('D');
    leaseD!.release();

    // A MUST still be intact and NEVER revoked while mounted
    assert.equal(cache.has('A'), true);
    assert.equal(revoked.includes(leaseA1.url), false);

    // Release 1st mount of A (refCount 2 -> 1) -> STILL protected!
    leaseA1.release();
    // Idempotent duplicate release must NOT underflow refCount
    leaseA1.release();
    assert.equal(revoked.includes(leaseA1.url), false);

    // Load E -> now cache has A (pinned, refCount=1), D (unpinned), E (unpinned) -> D gets evicted, A still protected
    const leaseE = await cache.acquire('E');
    leaseE!.release();
    assert.equal(revoked.includes(leaseA1.url), false);

    // Release 2nd mount of A (refCount 1 -> 0) -> A is still within maxEntries=2 with E, so load F to trigger LRU eviction of A
    leaseA2.release();
    const leaseF = await cache.acquire('F');
    leaseF!.release();
    assert.equal(cache.has('A'), false);
    assert.equal(revoked.includes(leaseA1.url), true);
  });

  test('4. Concurrent fetches for the same mediaId deduplicate into EXACTLY ONE network request', async () => {
    let fetchCalls = 0;
    let seq = 0;

    const cache = createMediaBlobCache({
      apiBaseUrl: 'http://test.local/api/v1',
      resolveToken: () => 'tok_1',
      fetchFn: async () => {
        fetchCalls += 1;
        await delay(25);
        return {
          ok: true,
          status: 200,
          blob: async () => ({ size: 512 }),
        };
      },
      createObjectURL: () => `blob:dedupe/${++seq}`,
      revokeObjectURL: () => undefined,
    });

    const leases = await Promise.all(
      Array.from({ length: 10 }, () => cache.acquire('avatar-42')),
    );

    assert.equal(fetchCalls, 1, 'Expected 10 concurrent requests to share exactly 1 fetch');
    const firstUrl = leases[0]?.url;
    assert.ok(firstUrl);
    for (const lease of leases) {
      assert.equal(lease?.url, firstUrl);
    }
    assert.equal(cache.getStats().pinnedCount, 1);

    for (const lease of leases) {
      lease?.release();
    }
    assert.equal(cache.getStats().pinnedCount, 0);
  });

  test('5. Error recovery (never poisons cache) and single-flight 401 token refresh recovery', async () => {
    let attempts = 0;
    let refreshCalls = 0;
    let seq = 0;

    const cache = createMediaBlobCache({
      apiBaseUrl: 'http://test.local/api/v1',
      resolveToken: () => 'expired_tok',
      recoverUnauthorized: async ({ failedAccessToken, errorCode }) => {
        refreshCalls += 1;
        assert.equal(failedAccessToken, 'expired_tok');
        assert.equal(errorCode, 'AUTH_INVALID_TOKEN');
        return 'fresh_tok';
      },
      fetchFn: async (_url, init): Promise<MediaFetchResponseLike> => {
        attempts += 1;
        const auth = (init?.headers as Record<string, string>)?.Authorization;
        // Attempt 1: transient 500 error (must NOT poison cache)
        if (attempts === 1) {
          return { ok: false, status: 500, blob: async () => ({ size: 0 }) };
        }
        // Attempt 2: 401 with expired token -> triggers recoverUnauthorized -> Attempt 3 succeeds with fresh_tok!
        if (auth === 'Bearer expired_tok') {
          return {
            ok: false,
            status: 401,
            blob: async () => ({ size: 0 }),
            json: async () => ({ ok: false, error: { code: 'AUTH_INVALID_TOKEN' } }),
          };
        }
        assert.equal(auth, 'Bearer fresh_tok');
        return { ok: true, status: 200, blob: async () => ({ size: 300 }) };
      },
      createObjectURL: () => `blob:recover/${++seq}`,
      revokeObjectURL: () => undefined,
    });

    // First call hits transient 500 -> returns null and leaves cache unpoisoned
    const first = await cache.acquire('img-retry');
    assert.equal(first, null);
    assert.equal(cache.has('img-retry'), false);
    assert.equal(cache.getStats().inflightCount, 0);

    // Second call hits 401 -> refreshes once -> retries with fresh_tok -> succeeds & caches!
    const second = await cache.acquire('img-retry');
    assert.ok(second);
    assert.equal(refreshCalls, 1);
    assert.equal(attempts, 3);
    assert.equal(cache.has('img-retry'), true);
    second.release();
  });

  test('6. Logout cleanup revokes unpinned URLs immediately, defers mounted URLs until unmount, and blocks stale in-flight fetches', async () => {
    let seq = 0;
    const created: string[] = [];
    const revoked: string[] = [];
    let releaseSlowFetch!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlowFetch = resolve;
    });

    const cache = createMediaBlobCache({
      apiBaseUrl: 'http://test.local/api/v1',
      resolveToken: () => 'tok_user_a',
      fetchFn: async (url) => {
        if (url.includes('slow-inflight')) {
          await slowGate;
        }
        return { ok: true, status: 200, blob: async () => ({ size: 200 }) };
      },
      createObjectURL: () => {
        const u = `blob:logout/${++seq}`;
        created.push(u);
        return u;
      },
      revokeObjectURL: (u) => revoked.push(u),
    });

    const unpinnedUrl = await cache.fetchUrl('unpinned-1');
    const mountedLease = await cache.acquire('mounted-1');
    assert.ok(unpinnedUrl && mountedLease);

    // Start an in-flight request BEFORE logout
    const slowPromise = cache.acquire('slow-inflight');

    // Trigger logout cleanup!
    cache.clear();

    // Unpinned URL is revoked immediately; mounted URL is detached from cache but NOT revoked mid-render
    assert.equal(cache.has('unpinned-1'), false);
    assert.equal(cache.has('mounted-1'), false);
    assert.equal(cache.getStats().entryCount, 0);
    assert.equal(cache.getStats().totalBytes, 0);
    assert.deepEqual(revoked, [unpinnedUrl]);
    assert.equal(cache.getStats().pendingRevokeCount, 1);

    // Now the pre-logout in-flight fetch finishes AFTER logout -> MUST NOT leak into cache or create a URL!
    releaseSlowFetch();
    const slowResult = await slowPromise;
    assert.equal(slowResult, null);
    assert.equal(cache.has('slow-inflight'), false);
    assert.equal(created.length, 2, 'Stale pre-logout fetch must never create a Blob URL');

    // React unmounts the logged-out component -> pending mounted URL is revoked immediately
    mountedLease.release();
    assert.deepEqual(revoked, [unpinnedUrl, mountedLease.url]);
    assert.equal(cache.getStats().pendingRevokeCount, 0);
  });

  test('7. StreamTicketCache deduplicates video stream tickets with ZERO Blob RAM, renews near expiry, and clears on logout', async () => {
    let nowMs = 1_700_000_000_000;
    let ticketCalls = 0;

    const ticketCache = createMediaStreamTicketCache({
      apiBaseUrl: 'http://localhost:4000/api/v1',
      maxEntries: 2,
      renewSkewMs: 15_000,
      now: () => nowMs,
      resolveToken: () => 'tok_video',
      requestTicket: async (mediaId) => {
        ticketCalls += 1;
        await delay(15);
        return {
          mediaId,
          ticket: `tkt_${mediaId}_${ticketCalls}`,
          streamUrl: `/api/v1/media/${mediaId}/stream?ticket=tkt_${mediaId}_${ticketCalls}`,
          ttlSeconds: 300,
          expiresAt: new Date(nowMs + 300_000).toISOString(),
          mimeType: 'video/mp4',
          fileSizeBytes: 25_000_000,
        };
      },
    });

    // 5 concurrent callers -> 1 ticket API call, resolved absolute stream URL (not blob:)
    const urls = await Promise.all(
      Array.from({ length: 5 }, () => ticketCache.fetchStreamUrl('reel-99')),
    );
    assert.equal(ticketCalls, 1);
    assert.equal(urls[0], 'http://localhost:4000/api/v1/media/reel-99/stream?ticket=tkt_reel-99_1');
    assert.equal(urls[0]?.startsWith('blob:'), false);
    for (const u of urls) assert.equal(u, urls[0]);

    // Advance clock to within 10s of expiry -> auto-renews ticket
    nowMs += 290_000;
    const renewed = await ticketCache.fetchStreamUrl('reel-99');
    assert.equal(ticketCalls, 2);
    assert.equal(renewed, 'http://localhost:4000/api/v1/media/reel-99/stream?ticket=tkt_reel-99_2');

    // Invalidate on playback error -> forces fresh ticket
    ticketCache.invalidate('reel-99');
    const retried = await ticketCache.fetchStreamUrl('reel-99');
    assert.equal(ticketCalls, 3);
    assert.equal(retried, 'http://localhost:4000/api/v1/media/reel-99/stream?ticket=tkt_reel-99_3');

    // Clear on logout
    ticketCache.clear();
    assert.equal(ticketCache.size(), 0);
  });

  test('8. Duplicate media fetcher is eliminated and all video players use Range streaming instead of full-file Blob downloads', () => {
    const webSrc = path.resolve(__dirname, '../src');
    const mediaGridSrc = fs.readFileSync(path.join(webSrc, 'components/ui/MediaGrid.tsx'), 'utf8');
    const storiesSrc = fs.readFileSync(path.join(webSrc, 'components/StoriesStrip.tsx'), 'utf8');
    const reelPlayerSrc = fs.readFileSync(path.join(webSrc, 'components/reels/ReelVideoPlayer.tsx'), 'utf8');

    assert.equal(mediaGridSrc.includes('useAuthenticatedBlobUrl'), false, 'Duplicate useAuthenticatedBlobUrl must be removed from MediaGrid.tsx');
    assert.equal(mediaGridSrc.includes('URL.createObjectURL'), false, 'MediaGrid.tsx must not allocate raw Blob URLs directly');
    assert.equal(mediaGridSrc.includes('useMediaBlobUrl'), true);
    assert.equal(mediaGridSrc.includes('useMediaStreamUrl'), true);

    assert.equal(storiesSrc.includes('useAuthenticatedBlobUrl'), false);
    assert.equal(storiesSrc.includes('useMediaBlobUrl'), true);
    assert.equal(storiesSrc.includes('useMediaStreamUrl'), true);

    assert.equal(reelPlayerSrc.includes('useMediaStreamUrl'), true, 'ReelVideoPlayer must stream videos via HTTP Range');
    assert.equal(
      /const\s+videoBlobUrl\s*=\s*useMediaBlobUrl/.test(reelPlayerSrc),
      false,
      'ReelVideoPlayer must NOT download full videos through useMediaBlobUrl',
    );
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
  console.log(`\nFrontend Media Cache & Streaming Suite: ${passed}/${tests.length} passed.`);
}

void run();
