import type React from 'react';
import type { AppNavTab } from '../components/FeedContentPanel';

export interface ResolvedAppRoute {
  tab: AppNavTab;
  peerId: string | null;
  groupId: string | null;
  username: string | null;
  reelId: string | null;
  exploreQuery: string | null;
}

const NUMERIC_ID_RE = /^\d{1,19}$/;

/** Canonical URL path for each YAMNA workspace tab & deep-linkable entity. */
export function tabToHref(
  tab: AppNavTab,
  opts?: {
    peerId?: string | null;
    groupId?: string | null;
    username?: string | null;
    reelId?: string | null;
    query?: string | null;
  },
): string {
  switch (tab) {
    case 'feed':
      return '/';
    case 'social':
      return opts?.username ? `/u/${encodeURIComponent(opts.username)}` : '/friends';
    case 'groups':
      return opts?.groupId && NUMERIC_ID_RE.test(opts.groupId) ? `/groups/${opts.groupId}` : '/groups';
    case 'pages':
      return '/pages';
    case 'reels':
      return opts?.reelId ? `/reels/${encodeURIComponent(opts.reelId)}` : '/reels';
    case 'media':
      return '/watch';
    case 'events':
      return '/events';
    case 'occasions':
      return '/occasions';
    case 'messages':
      return opts?.peerId && NUMERIC_ID_RE.test(opts.peerId) ? `/messages/${opts.peerId}` : '/messages';
    case 'notifications':
      return '/notifications';
    case 'saved':
      return '/saved';
    case 'explore':
      return opts?.query?.trim()
        ? `/explore?q=${encodeURIComponent(opts.query.trim())}`
        : '/explore';
    case 'security':
      return '/security';
    case 'admin':
      return '/admin';
    default:
      return '/';
  }
}

export function profileHref(username: string): string {
  return `/u/${encodeURIComponent(username)}`;
}

export function groupHref(groupId: string): string {
  return NUMERIC_ID_RE.test(groupId) ? `/groups/${groupId}` : '/groups';
}

/** Resolve any YAMNA URL pathname + query string into initial workspace state. */
export function resolveRouteFromLocation(pathname: string, search = ''): ResolvedAppRoute {
  const cleanPath = (pathname || '/').replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(search);
  const empty = { peerId: null, groupId: null, username: null, reelId: null, exploreQuery: null };

  const msgPeerMatch = cleanPath.match(/^\/messages\/(\d{1,19})$/);
  if (cleanPath === '/messages' || msgPeerMatch) {
    return { ...empty, tab: 'messages', peerId: msgPeerMatch ? msgPeerMatch[1] : null };
  }

  const groupMatch = cleanPath.match(/^\/groups\/(\d{1,19})$/);
  if (cleanPath === '/groups' || groupMatch) {
    return { ...empty, tab: 'groups', groupId: groupMatch ? groupMatch[1] : null };
  }

  const profileMatch = cleanPath.match(/^\/u\/([^/]+)$/);
  if (profileMatch) {
    let decoded = profileMatch[1];
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // keep raw segment
    }
    return { ...empty, tab: 'social', username: decoded };
  }

  const reelMatch = cleanPath.match(/^\/reels\/([^/]+)$/);
  if (cleanPath === '/reels' || reelMatch) {
    return { ...empty, tab: 'reels', reelId: reelMatch ? decodeURIComponent(reelMatch[1]) : null };
  }

  if (cleanPath === '/friends') return { ...empty, tab: 'social' };
  if (cleanPath === '/pages') return { ...empty, tab: 'pages' };
  if (cleanPath === '/watch') return { ...empty, tab: 'media' };
  if (cleanPath === '/events') return { ...empty, tab: 'events' };
  if (cleanPath === '/occasions') return { ...empty, tab: 'occasions' };
  if (cleanPath === '/notifications') return { ...empty, tab: 'notifications' };
  if (cleanPath === '/saved') return { ...empty, tab: 'saved' };
  if (cleanPath === '/explore') return { ...empty, tab: 'explore', exploreQuery: params.get('q') };
  if (cleanPath === '/security') return { ...empty, tab: 'security' };
  if (cleanPath === '/admin') return { ...empty, tab: 'admin' };

  return { ...empty, tab: 'feed' };
}

/**
 * Returns true only for ordinary unmodified primary-button clicks.
 * Leaves Ctrl/Cmd/Shift/Middle-click untouched so native `<a href>` opens a new tab!
 */
export function isPlainLeftClick(e: React.MouseEvent<HTMLAnchorElement>): boolean {
  return (
    !e.defaultPrevented &&
    e.button === 0 &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.shiftKey &&
    !e.altKey
  );
}
