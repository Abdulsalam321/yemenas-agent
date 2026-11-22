/**
 * Centralized, strictly typed TanStack Query v5 key factory for YAMNA (@yamna/web).
 *
 * Hierarchy conventions:
 *  - Every domain exposes an `.all` root tuple for coarse invalidation.
 *  - Sub-keys append deterministic, serializable scope parameters so identical
 *    resources share one cache entry across panels (e.g., topbar + MessagesPanel
 *    sharing `messages.conversations()`, Feed rail + EventsPanel sharing `events.list('all')`).
 */
export const queryKeys = {
  auth: {
    all: ['auth'] as const,
    me: () => ['auth', 'me'] as const,
    sessions: () => ['auth', 'sessions'] as const,
  },

  notifications: {
    all: ['notifications'] as const,
    inbox: (limit = 20) => ['notifications', 'inbox', { limit }] as const,
    preferences: () => ['notifications', 'preferences'] as const,
  },

  friends: {
    all: ['friends'] as const,
    incoming: () => ['friends', 'requests', 'incoming'] as const,
  },

  messages: {
    all: ['messages'] as const,
    conversations: () => ['messages', 'conversations'] as const,
    thread: (peerUserId: string) => ['messages', 'thread', peerUserId] as const,
  },

  profiles: {
    all: ['profiles'] as const,
    directory: (limit = 15) => ['profiles', 'directory', { limit }] as const,
    friends: (username: string) => ['profiles', 'friends', username] as const,
    privacy: () => ['profiles', 'privacy'] as const,
  },

  stories: {
    all: ['stories'] as const,
    list: () => ['stories', 'list'] as const,
  },

  feed: {
    all: ['feed'] as const,
    home: (limit = 20) => ['feed', 'home', { limit }] as const,
    post: (postId: string) => ['feed', 'post', postId] as const,
    comments: (postId: string) => ['feed', 'comments', postId] as const,
    revisions: (postId: string) => ['feed', 'revisions', postId] as const,
  },

  savedPosts: {
    all: ['saved-posts'] as const,
    list: () => ['saved-posts', 'list'] as const,
  },

  events: {
    all: ['events'] as const,
    list: (categoryFilter: 'all' | 'occasion' = 'all') => ['events', 'list', { categoryFilter }] as const,
  },

  trending: {
    all: ['trending'] as const,
    list: (limit = 15) => ['trending', 'list', { limit }] as const,
  },

  search: {
    all: ['search'] as const,
    query: (q: string, type: 'all' | 'users' | 'posts' | 'groups' | 'pages') =>
      ['search', 'query', { q: q.trim(), type }] as const,
  },

  groups: {
    all: ['groups'] as const,
    list: (q = '') => ['groups', 'list', { q: q.trim() }] as const,
    detail: (groupId: string) => ['groups', 'detail', groupId] as const,
    posts: (groupId: string) => ['groups', 'posts', groupId] as const,
    members: (groupId: string, status: 'active' | 'pending') =>
      ['groups', 'members', groupId, { status }] as const,
  },

  pages: {
    all: ['pages'] as const,
    list: (q = '') => ['pages', 'list', { q: q.trim() }] as const,
    detail: (slug: string) => ['pages', 'detail', slug] as const,
    posts: (pageId: string) => ['pages', 'posts', pageId] as const,
  },

  reels: {
    all: ['reels'] as const,
    feed: (filter: 'discover' | 'saved' | 'drafts', tag: string | null) =>
      ['reels', 'feed', { filter, tag: tag ?? null }] as const,
    comments: (reelId: string) => ['reels', 'comments', reelId] as const,
  },
} as const;
