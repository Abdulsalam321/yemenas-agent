'use client';

import { useEffect, useState } from 'react';
import { API_BASE_URL, apiRequest, authSession } from './api';
import { REFRESHABLE_401_CODES } from './auth-session';

export const DEFAULT_MEDIA_CACHE_LIMITS = {
  /** Maximum cached image Blob URLs held simultaneously in memory */
  maxEntries: 64,
  /** Hard total byte budget across cached image Blobs (24 MiB) */
  maxTotalBytes: 24 * 1024 * 1024,
  /** Single-asset cap for long-lived Blob caching (12 MiB); larger assets use ephemeral unmount-revoked leases */
  maxSingleBlobBytes: 12 * 1024 * 1024,
  /** Maximum short-lived signed video stream tickets cached in memory */
  maxStreamTickets: 64,
  /** Safety skew before ticket expiration to proactively fetch a fresh stream ticket */
  streamTicketRenewSkewMs: 15_000,
} as const;

export interface MediaBlobLease {
  mediaId: string;
  url: string;
  release: () => void;
}

export interface MediaCacheStats {
  entryCount: number;
  totalBytes: number;
  inflightCount: number;
  pinnedCount: number;
  pendingRevokeCount: number;
  evictionCount: number;
  revokedCount: number;
  streamTicketCount: number;
  epoch: number;
}

export interface MediaBlobLike {
  readonly size: number;
}

export interface MediaFetchResponseLike {
  ok: boolean;
  status: number;
  blob(): Promise<MediaBlobLike>;
  json?(): Promise<unknown>;
}

export interface MediaBlobCacheOptions {
  apiBaseUrl?: string;
  maxEntries?: number;
  maxTotalBytes?: number;
  maxSingleBlobBytes?: number;
  fetchFn?: (url: string, init?: RequestInit) => Promise<MediaFetchResponseLike>;
  createObjectURL?: (blob: MediaBlobLike) => string;
  revokeObjectURL?: (url: string) => void;
  resolveToken?: (explicitToken?: string | null) => string | null;
  recoverUnauthorized?: (params: { failedAccessToken: string; errorCode: string }) => Promise<string | null>;
}

interface BlobCacheEntry {
  mediaId: string;
  url: string;
  sizeBytes: number;
  refCount: number;
  pendingRevoke: boolean;
  inCache: boolean;
  epoch: number;
}

interface InflightEntry {
  epoch: number;
  promise: Promise<BlobCacheEntry | null>;
}

function defaultResolveToken(explicitToken?: string | null): string | null {
  const fromSession = explicitToken
    ? (authSession.resolveAccessToken(explicitToken) ?? explicitToken)
    : authSession.getAccessToken();
  if (fromSession) return fromSession;
  if (typeof window !== 'undefined') {
    try {
      return window.localStorage.getItem('yamna_access_token');
    } catch {
      return null;
    }
  }
  return null;
}

function defaultCreateObjectURL(blob: MediaBlobLike): string {
  return URL.createObjectURL(blob as Blob);
}

function defaultRevokeObjectURL(url: string): void {
  URL.revokeObjectURL(url);
}

/**
 * Reusable, LRU-bounded, reference-counted authenticated media Blob URL cache.
 *
 * Guarantees:
 *  - Strict count (`maxEntries`) and byte (`maxTotalBytes`) LRU eviction ceilings
 *  - In-flight request deduplication per `mediaId`
 *  - Reference-counted leases (`acquire` / `release`): NEVER revokes a URL while actively mounted
 *  - Deferred revocation for entries evicted or cleared while still mounted
 *  - Epoch-fenced logout cleanup: in-flight fetches started before logout cannot leak back into cache
 *  - Transparent single-flight 401 refresh recovery (integrates with P0-A AuthSessionManager)
 *  - Non-poisoning error handling (failed fetches are never cached)
 */
export class MediaBlobCache {
  private readonly apiBaseUrl: string;
  private readonly maxEntries: number;
  private readonly maxTotalBytes: number;
  private readonly maxSingleBlobBytes: number;
  private readonly fetchFn: (url: string, init?: RequestInit) => Promise<MediaFetchResponseLike>;
  private readonly createObjectURLFn: (blob: MediaBlobLike) => string;
  private readonly revokeObjectURLFn: (url: string) => void;
  private readonly resolveTokenFn: (explicitToken?: string | null) => string | null;
  private readonly recoverUnauthorizedFn?: (params: {
    failedAccessToken: string;
    errorCode: string;
  }) => Promise<string | null>;

  // Map preserves insertion order: oldest (LRU) at head, most recently used (MRU) at tail
  private readonly entries = new Map<string, BlobCacheEntry>();
  private readonly inflight = new Map<string, InflightEntry>();
  private readonly pendingRevokeEntries = new Set<BlobCacheEntry>();

  private totalBytes = 0;
  private epoch = 0;
  private evictionCount = 0;
  private revokedCount = 0;

  constructor(options: MediaBlobCacheOptions = {}) {
    this.apiBaseUrl = options.apiBaseUrl ?? API_BASE_URL;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MEDIA_CACHE_LIMITS.maxEntries);
    this.maxTotalBytes = Math.max(1, options.maxTotalBytes ?? DEFAULT_MEDIA_CACHE_LIMITS.maxTotalBytes);
    this.maxSingleBlobBytes = Math.max(
      1,
      Math.min(
        options.maxSingleBlobBytes ?? DEFAULT_MEDIA_CACHE_LIMITS.maxSingleBlobBytes,
        this.maxTotalBytes,
      ),
    );
    this.fetchFn =
      options.fetchFn ??
      ((url, init) => fetch(url, init) as unknown as Promise<MediaFetchResponseLike>);
    this.createObjectURLFn = options.createObjectURL ?? defaultCreateObjectURL;
    this.revokeObjectURLFn = options.revokeObjectURL ?? defaultRevokeObjectURL;
    this.resolveTokenFn = options.resolveToken ?? defaultResolveToken;
    this.recoverUnauthorizedFn = options.recoverUnauthorized;
  }

  public getStats(streamTicketCount = 0): MediaCacheStats {
    let pinnedCount = 0;
    for (const entry of this.entries.values()) {
      if (entry.refCount > 0) pinnedCount += 1;
    }
    return {
      entryCount: this.entries.size,
      totalBytes: this.totalBytes,
      inflightCount: this.inflight.size,
      pinnedCount,
      pendingRevokeCount: this.pendingRevokeEntries.size,
      evictionCount: this.evictionCount,
      revokedCount: this.revokedCount,
      streamTicketCount,
      epoch: this.epoch,
    };
  }

  public has(mediaId: string): boolean {
    return this.entries.has(mediaId);
  }

  /**
   * Synchronously acquires a ref-counted lease if `mediaId` is already cached.
   * Promotes the entry to MRU so React renders immediately without flicker.
   */
  public acquireSyncIfCached(mediaId: string): MediaBlobLease | null {
    const entry = this.entries.get(mediaId);
    if (!entry) return null;
    this.touch(entry);
    return this.createLease(entry);
  }

  /**
   * Acquires a ref-counted lease for an authenticated media Blob URL.
   * Deduplicates concurrent requests for the same `mediaId`.
   * Caller MUST invoke `lease.release()` on unmount/cleanup.
   */
  public async acquire(mediaId: string, explicitToken?: string | null): Promise<MediaBlobLease | null> {
    const existing = this.acquireSyncIfCached(mediaId);
    if (existing) return existing;

    const entry = await this.loadOrReuseInflight(mediaId, explicitToken);
    if (!entry) return null;

    // Logout/clear occurred while resolving -> ensure URL is not leaked
    if (entry.epoch !== this.epoch) {
      if (entry.refCount === 0 && entry.pendingRevoke) {
        this.finalizeRevoke(entry);
      }
      return null;
    }

    if (entry.inCache) {
      this.touch(entry);
    }
    return this.createLease(entry);
  }

  /**
   * Imperative helper (backward-compatible) returning a cached Blob URL without pinning refCount.
   * Prefer `acquire()` / `useMediaBlobUrl()` inside React components for active-use protection.
   */
  public async fetchUrl(mediaId: string, explicitToken?: string | null): Promise<string | null> {
    const existing = this.entries.get(mediaId);
    if (existing) {
      this.touch(existing);
      return existing.url;
    }
    const entry = await this.loadOrReuseInflight(mediaId, explicitToken);
    if (!entry || entry.epoch !== this.epoch) {
      return null;
    }
    return entry.url;
  }

  /**
   * Evicts a single mediaId from cache (revoking immediately if unused, or on final release if pinned).
   */
  public invalidate(mediaId: string): void {
    const entry = this.entries.get(mediaId);
    if (!entry) return;
    this.removeFromCache(entry, false);
  }

  /**
   * Clears all cached entries and invalidates all in-flight fetches (called on logout / session_cleared).
   * Entries with `refCount === 0` are revoked immediately; actively mounted entries are detached
   * from cache immediately and revoked safely the instant their components release their leases.
   */
  public clear(): void {
    this.epoch += 1;
    this.inflight.clear();

    const snapshot = Array.from(this.entries.values());
    this.entries.clear();
    this.totalBytes = 0;

    for (const entry of snapshot) {
      entry.inCache = false;
      if (entry.refCount <= 0) {
        this.finalizeRevoke(entry);
      } else {
        entry.pendingRevoke = true;
        this.pendingRevokeEntries.add(entry);
      }
    }
  }

  private touch(entry: BlobCacheEntry): void {
    if (!entry.inCache) return;
    this.entries.delete(entry.mediaId);
    this.entries.set(entry.mediaId, entry);
  }

  private createLease(entry: BlobCacheEntry): MediaBlobLease {
    entry.refCount += 1;
    let released = false;
    return {
      mediaId: entry.mediaId,
      url: entry.url,
      release: () => {
        if (released) return;
        released = true;
        entry.refCount = Math.max(0, entry.refCount - 1);
        if (entry.refCount === 0) {
          if (entry.pendingRevoke || !entry.inCache) {
            this.finalizeRevoke(entry);
          } else {
            this.evictIfNeeded();
          }
        }
      },
    };
  }

  private removeFromCache(entry: BlobCacheEntry, countAsEviction: boolean): void {
    if (!entry.inCache) return;
    this.entries.delete(entry.mediaId);
    entry.inCache = false;
    this.totalBytes = Math.max(0, this.totalBytes - entry.sizeBytes);
    if (countAsEviction) {
      this.evictionCount += 1;
    }

    if (entry.refCount <= 0) {
      this.finalizeRevoke(entry);
    } else {
      entry.pendingRevoke = true;
      this.pendingRevokeEntries.add(entry);
    }
  }

  private finalizeRevoke(entry: BlobCacheEntry): void {
    this.pendingRevokeEntries.delete(entry);
    if (!entry.url) return;
    const urlToRevoke = entry.url;
    entry.url = '';
    entry.pendingRevoke = false;
    this.revokedCount += 1;
    try {
      this.revokeObjectURLFn(urlToRevoke);
    } catch {
      // Ignore double-revoke or environment teardown errors
    }
  }

  private evictIfNeeded(protectedMediaId?: string): void {
    if (this.entries.size <= this.maxEntries && this.totalBytes <= this.maxTotalBytes) {
      return;
    }

    // Scan from LRU (head) to MRU (tail), evicting ONLY unpinned entries (refCount === 0)
    for (const candidate of Array.from(this.entries.values())) {
      if (this.entries.size <= this.maxEntries && this.totalBytes <= this.maxTotalBytes) {
        break;
      }
      if (candidate.mediaId === protectedMediaId) continue;
      if (candidate.refCount > 0) continue;
      this.removeFromCache(candidate, true);
    }
  }

  private loadOrReuseInflight(
    mediaId: string,
    explicitToken?: string | null,
  ): Promise<BlobCacheEntry | null> {
    const startEpoch = this.epoch;
    const existingInflight = this.inflight.get(mediaId);
    if (existingInflight && existingInflight.epoch === startEpoch) {
      return existingInflight.promise;
    }

    const token = this.resolveTokenFn(explicitToken);
    if (!token) {
      return Promise.resolve(null);
    }

    const promise = this.fetchBlobWithRecovery(mediaId, token)
      .then((blob): BlobCacheEntry | null => {
        if (!blob || blob.size <= 0) return null;

        // If clear()/logout happened while fetch was in flight, never create or cache a stale URL
        if (this.epoch !== startEpoch) {
          return null;
        }

        const alreadyCached = this.entries.get(mediaId);
        if (alreadyCached) {
          this.touch(alreadyCached);
          return alreadyCached;
        }

        const url = this.createObjectURLFn(blob);
        const oversized = blob.size > this.maxSingleBlobBytes;

        const entry: BlobCacheEntry = {
          mediaId,
          url,
          sizeBytes: blob.size,
          refCount: 0,
          pendingRevoke: oversized,
          inCache: !oversized,
          epoch: startEpoch,
        };

        if (oversized) {
          // Oversized asset is not pinned into LRU; revoked automatically when caller releases lease
          this.pendingRevokeEntries.add(entry);
          return entry;
        }

        this.entries.set(mediaId, entry);
        this.totalBytes += entry.sizeBytes;
        this.evictIfNeeded(mediaId);
        return entry;
      })
      .catch(() => null)
      .finally(() => {
        const cur = this.inflight.get(mediaId);
        if (cur && cur.promise === promise) {
          this.inflight.delete(mediaId);
        }
      });

    this.inflight.set(mediaId, { epoch: startEpoch, promise });
    return promise;
  }

  private async fetchBlobWithRecovery(
    mediaId: string,
    initialToken: string,
  ): Promise<MediaBlobLike | null> {
    let activeToken = initialToken;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await this.fetchFn(
        `${this.apiBaseUrl}/media/${encodeURIComponent(mediaId)}`,
        {
          headers: { Authorization: `Bearer ${activeToken}` },
          cache: 'no-store',
        },
      );

      if (res.ok) {
        return await res.blob();
      }

      if (attempt === 0 && res.status === 401 && this.recoverUnauthorizedFn) {
        let errorCode = 'AUTH_INVALID_TOKEN';
        if (typeof res.json === 'function') {
          try {
            const parsed = (await res.json()) as { error?: { code?: string } };
            if (parsed?.error?.code) {
              errorCode = parsed.error.code;
            }
          } catch {
            // Non-JSON 401 body falls back to AUTH_INVALID_TOKEN
          }
        }
        if (REFRESHABLE_401_CODES.has(errorCode)) {
          try {
            const nextToken = await this.recoverUnauthorizedFn({
              failedAccessToken: activeToken,
              errorCode,
            });
            if (nextToken && nextToken !== activeToken) {
              activeToken = nextToken;
              continue;
            }
          } catch {
            return null;
          }
        }
      }

      return null;
    }

    return null;
  }
}

interface StreamTicketEntry {
  mediaId: string;
  streamUrl: string;
  expiresAtMs: number;
  epoch: number;
}

interface MediaStreamTicketResponse {
  mediaId: string;
  ticket: string;
  streamUrl: string;
  ttlSeconds: number;
  expiresAt: string;
  mimeType: string;
  fileSizeBytes: number;
}

export interface StreamTicketCacheOptions {
  apiBaseUrl?: string;
  maxEntries?: number;
  renewSkewMs?: number;
  now?: () => number;
  requestTicket?: (mediaId: string, token: string) => Promise<MediaStreamTicketResponse | null>;
  resolveToken?: (explicitToken?: string | null) => string | null;
}

function resolveAbsoluteStreamUrl(apiBaseUrl: string, streamPath: string): string {
  if (streamPath.startsWith('http://') || streamPath.startsWith('https://')) {
    return streamPath;
  }
  const originBase = apiBaseUrl.replace(/\/api\/v1\/?$/, '');
  const normalizedPath = streamPath.startsWith('/') ? streamPath : `/${streamPath}`;
  return `${originBase}${normalizedPath}`;
}

/**
 * Bounded LRU cache for short-lived signed HTTP Range video streaming URLs.
 * Keeps video bytes completely out of JS Blob RAM while deduplicating ticket requests
 * and clearing cleanly on logout.
 */
export class MediaStreamTicketCache {
  private readonly apiBaseUrl: string;
  private readonly maxEntries: number;
  private readonly renewSkewMs: number;
  private readonly now: () => number;
  private readonly requestTicketFn: (mediaId: string, token: string) => Promise<MediaStreamTicketResponse | null>;
  private readonly resolveTokenFn: (explicitToken?: string | null) => string | null;

  private readonly entries = new Map<string, StreamTicketEntry>();
  private readonly inflight = new Map<string, { epoch: number; promise: Promise<string | null> }>();
  private epoch = 0;

  constructor(options: StreamTicketCacheOptions = {}) {
    this.apiBaseUrl = options.apiBaseUrl ?? API_BASE_URL;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MEDIA_CACHE_LIMITS.maxStreamTickets);
    this.renewSkewMs = options.renewSkewMs ?? DEFAULT_MEDIA_CACHE_LIMITS.streamTicketRenewSkewMs;
    this.now = options.now ?? (() => Date.now());
    this.resolveTokenFn = options.resolveToken ?? defaultResolveToken;
    this.requestTicketFn =
      options.requestTicket ??
      (async (mediaId, token) => {
        const res = await apiRequest<MediaStreamTicketResponse>(
          `/media/${encodeURIComponent(mediaId)}/stream-ticket`,
          {
            method: 'POST',
            token,
            apiBaseUrl: this.apiBaseUrl,
          },
        );
        return res.data;
      });
  }

  public size(): number {
    return this.entries.size;
  }

  public getCachedUrl(mediaId: string): string | null {
    const entry = this.entries.get(mediaId);
    if (!entry) return null;
    if (entry.expiresAtMs <= this.now() + this.renewSkewMs) {
      this.entries.delete(mediaId);
      return null;
    }
    this.entries.delete(mediaId);
    this.entries.set(mediaId, entry);
    return entry.streamUrl;
  }

  public async fetchStreamUrl(
    mediaId: string,
    explicitToken?: string | null,
    forceRefresh = false,
  ): Promise<string | null> {
    if (forceRefresh) {
      this.entries.delete(mediaId);
    } else {
      const cached = this.getCachedUrl(mediaId);
      if (cached) return cached;
    }

    const startEpoch = this.epoch;
    if (!forceRefresh) {
      const existing = this.inflight.get(mediaId);
      if (existing && existing.epoch === startEpoch) {
        return existing.promise;
      }
    }

    const token = this.resolveTokenFn(explicitToken);
    if (!token) return null;

    const promise = this.requestTicketFn(mediaId, token)
      .then((ticketDto): string | null => {
        if (!ticketDto?.streamUrl || this.epoch !== startEpoch) {
          return null;
        }
        const absoluteUrl = resolveAbsoluteStreamUrl(this.apiBaseUrl, ticketDto.streamUrl);
        const parsedExp = Date.parse(ticketDto.expiresAt);
        const expiresAtMs = Number.isFinite(parsedExp)
          ? parsedExp
          : this.now() + Math.max(30, ticketDto.ttlSeconds || 300) * 1000;

        this.entries.delete(mediaId);
        this.entries.set(mediaId, {
          mediaId,
          streamUrl: absoluteUrl,
          expiresAtMs,
          epoch: startEpoch,
        });

        while (this.entries.size > this.maxEntries) {
          const oldestKey = this.entries.keys().next().value;
          if (oldestKey === undefined) break;
          this.entries.delete(oldestKey);
        }

        return absoluteUrl;
      })
      .catch(() => null)
      .finally(() => {
        const cur = this.inflight.get(mediaId);
        if (cur && cur.promise === promise) {
          this.inflight.delete(mediaId);
        }
      });

    this.inflight.set(mediaId, { epoch: startEpoch, promise });
    return promise;
  }

  public invalidate(mediaId: string): void {
    this.entries.delete(mediaId);
    this.inflight.delete(mediaId);
  }

  public clear(): void {
    this.epoch += 1;
    this.entries.clear();
    this.inflight.clear();
  }
}

export function createMediaBlobCache(options?: MediaBlobCacheOptions): MediaBlobCache {
  return new MediaBlobCache(options);
}

export function createMediaStreamTicketCache(options?: StreamTicketCacheOptions): MediaStreamTicketCache {
  return new MediaStreamTicketCache(options);
}

export const mediaBlobCache = createMediaBlobCache({
  apiBaseUrl: API_BASE_URL,
  recoverUnauthorized: ({ failedAccessToken, errorCode }) =>
    authSession.recoverFromUnauthorized({
      failedAccessToken,
      errorCode,
    }),
});

export const mediaStreamTicketCache = createMediaStreamTicketCache({
  apiBaseUrl: API_BASE_URL,
});

// Automatically purge all authenticated Blob URLs & signed stream tickets whenever the session clears
authSession.subscribe((ev) => {
  if (ev.type === 'session_cleared') {
    mediaBlobCache.clear();
    mediaStreamTicketCache.clear();
  }
});

export async function fetchAuthorizedMediaUrl(
  mediaId: string,
  explicitToken?: string | null,
): Promise<string | null> {
  return mediaBlobCache.fetchUrl(mediaId, explicitToken);
}

export async function fetchAuthorizedMediaStreamUrl(
  mediaId: string,
  explicitToken?: string | null,
  forceRefresh = false,
): Promise<string | null> {
  return mediaStreamTicketCache.fetchStreamUrl(mediaId, explicitToken, forceRefresh);
}

export function invalidateMediaStreamUrl(mediaId: string): void {
  mediaStreamTicketCache.invalidate(mediaId);
}

export function clearMediaBlobCache(): void {
  mediaBlobCache.clear();
  mediaStreamTicketCache.clear();
}

export function getMediaCacheStats(): MediaCacheStats {
  return mediaBlobCache.getStats(mediaStreamTicketCache.size());
}

/**
 * React hook for authenticated IMAGE Blob URLs backed by the unified LRU-bounded,
 * reference-counted cache (safe against premature URL revocation & StrictMode double-mount).
 */
export function useMediaBlobUrl(mediaId?: string | null, explicitToken?: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!mediaId) {
      setUrl(null);
      return;
    }

    let active = true;
    let lease: MediaBlobLease | null = mediaBlobCache.acquireSyncIfCached(mediaId);
    if (lease) {
      setUrl(lease.url);
    } else {
      setUrl(null);
      void mediaBlobCache.acquire(mediaId, explicitToken).then((acquired) => {
        if (!active) {
          acquired?.release();
          return;
        }
        lease = acquired;
        setUrl(acquired?.url ?? null);
      });
    }

    return () => {
      active = false;
      lease?.release();
      lease = null;
    };
  }, [mediaId, explicitToken]);

  return url;
}

/**
 * React hook for authenticated VIDEO HTTP Range streaming via short-lived, media-scoped signed URLs.
 * Never downloads entire video files into JS Blob memory.
 */
export function useMediaStreamUrl(
  mediaId?: string | null,
  explicitToken?: string | null,
  refreshSeed = 0,
): string | null {
  const [streamUrl, setStreamUrl] = useState<string | null>(() =>
    mediaId && refreshSeed === 0 ? mediaStreamTicketCache.getCachedUrl(mediaId) : null,
  );

  useEffect(() => {
    if (!mediaId) {
      setStreamUrl(null);
      return;
    }

    const forceRefresh = refreshSeed > 0;
    if (!forceRefresh) {
      const existing = mediaStreamTicketCache.getCachedUrl(mediaId);
      if (existing) {
        setStreamUrl(existing);
        return;
      }
    }

    let active = true;
    setStreamUrl(null);
    void mediaStreamTicketCache
      .fetchStreamUrl(mediaId, explicitToken, forceRefresh)
      .then((resolved) => {
        if (active) {
          setStreamUrl(resolved);
        }
      });

    return () => {
      active = false;
    };
  }, [mediaId, explicitToken, refreshSeed]);

  return streamUrl;
}
