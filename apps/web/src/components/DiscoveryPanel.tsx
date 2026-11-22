'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest, YamnaApiError } from '../lib/api';
import { formatRelativeTime } from '../lib/format';
import { Lang } from '../lib/i18n';
import { isAbortLikeError } from '../lib/query-client';
import { queryKeys } from '../lib/query-keys';
import { FlagIcon, FlameIcon, GroupsIcon, RefreshIcon, SearchIcon, UsersIcon } from './Icons';
import { Avatar } from './ui/Avatar';
import { EmptyState } from './ui/EmptyState';
import { PageHeader } from './ui/PageHeader';

interface SearchResultPayload {
  query: string;
  normalizedQuery: string;
  users: { id: string; username: string; fullName: string; accountVisibility: string }[];
  posts: {
    id: string;
    bodyText: string | null;
    audience: string;
    author: { id: string; username: string; fullName: string };
    reactionsCount: number;
    commentsCount: number;
    createdAt: string;
  }[];
  groups: { id: string; name: string; privacyType: string; membersCount: number }[];
  pages: { id: string; pageName: string; slug: string; category: string | null; followersCount: number }[];
}

interface TrendingPostItem {
  id: string;
  bodyText: string | null;
  author: { id: string; username: string; fullName: string };
  reactionsCount: number;
  commentsCount: number;
  sharesCount: number;
  uniqueAccountsScore: number;
  createdAt: string;
}

export interface DiscoveryPanelProps {
  lang: Lang;
  token: string;
  initialQuery?: string;
  onNavigateTab: (tab: 'social' | 'groups' | 'pages') => void;
  onInspectProfile?: (username: string) => void;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

type FilterType = 'all' | 'users' | 'posts' | 'groups' | 'pages';

export function DiscoveryPanel({
  lang,
  token,
  initialQuery = '',
  onNavigateTab,
  onInspectProfile,
  onFeedback,
}: DiscoveryPanelProps) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const [query, setQuery] = useState(initialQuery);
  const [submittedQuery, setSubmittedQuery] = useState(initialQuery.trim());
  const [filter, setFilter] = useState<FilterType>('all');

  const handleErr = useCallback(
    (err: unknown) => {
      if (isAbortLikeError(err)) return;
      if (err instanceof YamnaApiError) {
        onFeedback('error', `[${err.code}] ${err.localized(lang)}`);
      } else if (err instanceof Error) {
        onFeedback('error', err.message);
      }
    },
    [lang, onFeedback],
  );

  // Automatic AbortSignal cancellation whenever submittedQuery or filter changes!
  const searchQuery = useQuery<SearchResultPayload>({
    queryKey: queryKeys.search.query(submittedQuery, filter),
    enabled: Boolean(token && submittedQuery.trim().length > 0),
    queryFn: async ({ signal }) => {
      const res = await apiRequest<SearchResultPayload>(
        `/search?q=${encodeURIComponent(submittedQuery.trim())}&type=${filter}`,
        { token, lang, signal },
      );
      return res.data;
    },
  });

  const trendingQuery = useQuery<TrendingPostItem[]>({
    queryKey: queryKeys.trending.list(15),
    enabled: Boolean(token),
    queryFn: async ({ signal }) => {
      const res = await apiRequest<TrendingPostItem[]>('/trending?limit=15', { token, lang, signal });
      return res.data;
    },
  });

  useEffect(() => {
    if (searchQuery.error) handleErr(searchQuery.error);
  }, [searchQuery.error, handleErr]);

  useEffect(() => {
    if (trendingQuery.error) handleErr(trendingQuery.error);
  }, [trendingQuery.error, handleErr]);

  useEffect(() => {
    if (initialQuery && initialQuery.trim()) {
      setQuery(initialQuery);
      setSubmittedQuery(initialQuery.trim());
    }
  }, [initialQuery]);

  const runSearch = useCallback(
    (qText: string, type: FilterType) => {
      const trimmed = qText.trim();
      setSubmittedQuery(trimmed);
      if (trimmed && trimmed === submittedQuery && type === filter) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.search.query(trimmed, type) });
      }
    },
    [submittedQuery, filter, queryClient],
  );

  const loadTrending = useCallback(async () => {
    await trendingQuery.refetch();
  }, [trendingQuery]);

  const followUserMutation = useMutation({
    mutationFn: (userId: string) =>
      apiRequest<{ status: string }>(`/follows/${userId}`, { method: 'POST', token, lang }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.profiles.all });
      onFeedback(
        'success',
        res.data.status === 'pending'
          ? ar
            ? 'أُرسل طلب متابعة للحساب الخاص.'
            : 'Follow request sent.'
          : ar
            ? 'تمت المتابعة بنجاح.'
            : 'Now following user.',
      );
    },
    onError: (err) => handleErr(err),
  });

  const joinGroupMutation = useMutation({
    mutationFn: (groupId: string) =>
      apiRequest<{ membershipStatus: string }>(`/groups/${groupId}/join`, {
        method: 'POST',
        token,
        lang,
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.groups.all });
      onFeedback(
        'success',
        res.data.membershipStatus === 'pending'
          ? ar
            ? 'أُرسل طلب الانضمام للمجموعة.'
            : 'Group join request sent.'
          : ar
            ? 'انضممت للمجموعة.'
            : 'Joined group.',
      );
    },
    onError: (err) => handleErr(err),
  });

  const followPageMutation = useMutation({
    mutationFn: (pageId: string) =>
      apiRequest(`/pages/${pageId}/follow`, { method: 'POST', token, lang }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.pages.all });
      onFeedback('success', ar ? 'أصبحت تتابع الصفحة الآن.' : 'Now following page.');
    },
    onError: (err) => handleErr(err),
  });

  const results = submittedQuery ? (searchQuery.data ?? null) : null;
  const trending = trendingQuery.data ?? [];
  const busy =
    searchQuery.isFetching ||
    followUserMutation.isPending ||
    joinGroupMutation.isPending ||
    followPageMutation.isPending;

  const quickFollowUser = async (userId: string) => {
    await followUserMutation.mutateAsync(userId).catch(() => undefined);
  };

  const quickJoinGroup = async (groupId: string) => {
    await joinGroupMutation.mutateAsync(groupId).catch(() => undefined);
  };

  const quickFollowPage = async (pageId: string) => {
    await followPageMutation.mutateAsync(pageId).catch(() => undefined);
  };

  const totalMatches = results
    ? results.users.length + results.posts.length + results.groups.length + results.pages.length
    : 0;

  return (
    <div className="stack">
      <PageHeader
        icon={<SearchIcon size={20} />}
        title={ar ? 'استكشاف وبحث يمنا' : 'Explore & Arabic Search'}
        subtitle={ar ? 'بحث عربي مطبّع عبر الأشخاص والمنشورات والمجموعات والصفحات مع الرائج المقاوم للتلاعب.' : 'Arabic-normalized ReBAC search paired with anti-manipulation trending.'}
      />
      <div className="split-discovery-layout">
      {/* Start Column: Unified Arabic-Normalized Search (FR-17) */}
      <section className="stack">
        <div className="card">
          <h2>
            <SearchIcon size={19} />
            <span>{ar ? 'البحث الموحّد في يمنا (تطبيع عربي ذكي)' : 'Unified Arabic-Normalized Search'}</span>
          </h2>
          <p className="section-subtitle">
            {ar
              ? 'يطابق الهمزات (أ/إ/آ ← ا) والتاء المربوطة (ة ← ه) والياء والتشكيل، مع تطبيق صارم لصلاحيات الخصوصية والحظر (FR-17).'
              : 'Normalizes Arabic orthography (أ/إ/آ, ة/ه, diacritics) while strictly enforcing ReBAC & bilateral blocks (FR-17).'}
          </p>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch(query, filter);
            }}
            className="row-inline"
            style={{ marginBottom: '0.85rem' }}
          >
            <input
              className="input"
              style={{ flex: 1 }}
              placeholder={ar ? 'ابحث عن أشخاص، منشورات، مجموعات، أو صفحات...' : 'Search people, posts, groups, or pages...'}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button type="submit" className="btn btn-primary" disabled={busy || !query.trim()}>
              <SearchIcon size={16} />
              <span>{ar ? 'بحث' : 'Search'}</span>
            </button>
          </form>

          <div className="tabs" style={{ marginBottom: results ? '0.9rem' : 0 }}>
            {(
              [
                { id: 'all', label: ar ? 'الكل' : 'All' },
                { id: 'users', label: ar ? 'الأشخاص' : 'People' },
                { id: 'posts', label: ar ? 'المنشورات' : 'Posts' },
                { id: 'groups', label: ar ? 'المجموعات' : 'Groups' },
                { id: 'pages', label: ar ? 'الصفحات' : 'Pages' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                className={`tab-btn ${filter === item.id ? 'active' : ''}`}
                onClick={() => {
                  setFilter(item.id);
                  if (query.trim()) void runSearch(query, item.id);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>

          {results && (
            <div className="row-inline" style={{ justifyContent: 'space-between', fontSize: '0.82rem', color: 'var(--yamna-text-secondary)' }}>
              <span>
                {ar ? `النتائج المطابقة: ${totalMatches}` : `Total matches: ${totalMatches}`}
              </span>
              <span className="badge mono">
                {ar ? 'الصيغة المطبّعة:' : 'Normalized:'} {results.normalizedQuery}
              </span>
            </div>
          )}
        </div>

        {results && totalMatches === 0 && (
          <EmptyState
            icon={<SearchIcon size={26} />}
            title={ar ? 'لا توجد نتائج مطابقة' : 'No Matching Results'}
            description={ar ? 'جرّب كلمات أخرى أو تحقّق من التبويب المختار أعلاه.' : 'Try different keywords or switch the filter tab above.'}
          />
        )}

        {results && results.users.length > 0 && (
          <div className="card">
            <h3>
              <UsersIcon size={16} /> {ar ? `الأشخاص (${results.users.length})` : `People (${results.users.length})`}
            </h3>
            <div className="stack" style={{ gap: '0.55rem' }}>
              {results.users.map((u) => (
                <div key={u.id} className="ds-member-card">
                  <button
                    type="button"
                    className="ds-person-link"
                    onClick={() => (onInspectProfile ? onInspectProfile(u.username) : onNavigateTab('social'))}
                  >
                    <Avatar name={u.fullName} size="md" />
                    <div style={{ textAlign: 'start', minWidth: 0 }}>
                      <div className="post-author-name">{u.fullName}</div>
                      <div className="mono" style={{ fontSize: '0.76rem', color: 'var(--yamna-text-secondary)' }}>
                        @{u.username} · {u.accountVisibility}
                      </div>
                    </div>
                  </button>
                  <div className="row-inline">
                    <button type="button" className="btn btn-soft btn-sm" disabled={busy} onClick={() => quickFollowUser(u.id)}>
                      {ar ? 'متابعة' : 'Follow'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => (onInspectProfile ? onInspectProfile(u.username) : onNavigateTab('social'))}
                    >
                      {ar ? 'الملف' : 'Profile'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {results && results.groups.length > 0 && (
          <div className="card">
            <h3>
              <GroupsIcon size={16} /> {ar ? `المجموعات (${results.groups.length})` : `Groups (${results.groups.length})`}
            </h3>
            <div className="stack" style={{ gap: '0.6rem' }}>
              {results.groups.map((g) => (
                <div key={g.id} className="row-inline" style={{ justifyContent: 'space-between' }}>
                  <div>
                    <strong>{g.name}</strong>{' '}
                    <span className="badge">{g.privacyType}</span>{' '}
                    <span style={{ fontSize: '0.82rem', color: 'var(--yamna-text-secondary)' }}>
                      {ar ? `${g.membersCount} عضو` : `${g.membersCount} members`}
                    </span>
                  </div>
                  <div className="row-inline">
                    <button type="button" className="btn btn-soft btn-sm" disabled={busy} onClick={() => quickJoinGroup(g.id)}>
                      {ar ? 'انضمام' : 'Join'}
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigateTab('groups')}>
                      {ar ? 'فتح' : 'Open'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {results && results.pages.length > 0 && (
          <div className="card">
            <h3>
              <FlagIcon size={16} /> {ar ? `الصفحات (${results.pages.length})` : `Pages (${results.pages.length})`}
            </h3>
            <div className="stack" style={{ gap: '0.6rem' }}>
              {results.pages.map((p) => (
                <div key={p.id} className="row-inline" style={{ justifyContent: 'space-between' }}>
                  <div>
                    <strong>{p.pageName}</strong>{' '}
                    <span className="mono" style={{ color: 'var(--yamna-text-secondary)' }}>
                      @{p.slug}
                    </span>{' '}
                    {p.category && <span className="badge">{p.category}</span>}
                  </div>
                  <div className="row-inline">
                    <button type="button" className="btn btn-soft btn-sm" disabled={busy} onClick={() => quickFollowPage(p.id)}>
                      {ar ? 'متابعة' : 'Follow'}
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigateTab('pages')}>
                      {ar ? 'فتح' : 'Open'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {results && results.posts.length > 0 && (
          <div className="card">
            <h3>{ar ? `المنشورات (${results.posts.length})` : `Posts (${results.posts.length})`}</h3>
            <div className="stack" style={{ gap: '0.75rem' }}>
              {results.posts.map((p) => (
                <article key={p.id} style={{ paddingBottom: '0.7rem', borderBottom: '1px solid var(--yamna-border)' }}>
                  <div className="post-meta" style={{ marginBottom: '0.3rem' }}>
                    <strong style={{ color: 'var(--yamna-text-primary)' }}>{p.author.fullName}</strong>
                    <span className="mono">@{p.author.username}</span>
                    <span>•</span>
                    <span>{new Date(p.createdAt).toLocaleString()}</span>
                  </div>
                  <p style={{ margin: '0.2rem 0 0.35rem', whiteSpace: 'pre-wrap' }}>{p.bodyText}</p>
                  <div className="post-meta">
                    <span>{ar ? `${p.reactionsCount} تفاعل` : `${p.reactionsCount} reactions`}</span>
                    <span>•</span>
                    <span>{ar ? `${p.commentsCount} تعليق` : `${p.commentsCount} comments`}</span>
                  </div>
                </article>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* End Column: Anti-Manipulation Trending (FR-18 / BR-TRD-01) */}
      <aside className="stack">
        <div className="card" style={{ borderTop: '3px solid var(--yamna-primary)' }}>
          <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.35rem' }}>
            <h2 style={{ margin: 0 }}>
              <FlameIcon size={19} />
              <span>{ar ? 'الرائج في يمنا' : 'Trending on YAMNA'}</span>
            </h2>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void loadTrending()}>
              <RefreshIcon size={14} />
              <span>{ar ? 'تحديث' : 'Refresh'}</span>
            </button>
          </div>
          <p className="section-subtitle" style={{ marginTop: '0.2rem' }}>
            {ar
              ? 'مرتّب حصريًا بعدد الحسابات النشطة الموثّقة الفريدة المتفاعلة (BR-TRD-01) لمقاومة التلاعب والسبام.'
              : 'Ranked strictly by unique active verified interacting accounts (BR-TRD-01) to resist spam manipulation.'}
          </p>

          {trending.length === 0 ? (
            <EmptyState
              icon={<FlameIcon size={24} />}
              title={ar ? 'لا توجد منشورات رائجة بعد' : 'No Trending Posts Yet'}
              description={
                ar
                  ? 'تفاعل أو علّق على المنشورات العامة لتظهر الموضوعات الأعلى تفاعلًا هنا فورًا.'
                  : 'Engage with public posts to surface verified trending topics here.'
              }
            />
          ) : (
            <div className="stack" style={{ gap: '0.7rem' }}>
              {trending.map((item, idx) => (
                <article
                  key={item.id}
                  className="card card-compact"
                  style={{ backgroundColor: 'var(--yamna-surface-subtle)' }}
                >
                  <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.35rem' }}>
                    <button
                      type="button"
                      className="ds-person-link"
                      onClick={() => onInspectProfile?.(item.author.username)}
                    >
                      <span className="ds-rank-pill">#{idx + 1}</span>
                      <Avatar name={item.author.fullName} size="xs" />
                      <strong style={{ fontSize: '0.88rem' }}>{item.author.fullName}</strong>
                    </button>
                    <span className="badge badge-role" title={ar ? 'حسابات فريدة موثّقة' : 'Unique verified accounts'}>
                      <FlameIcon size={12} /> {item.uniqueAccountsScore} {ar ? 'فريد' : 'unique'}
                    </span>
                  </div>
                  <p style={{ margin: '0.25rem 0 0.45rem', fontSize: '0.9rem', whiteSpace: 'pre-wrap' }}>
                    {item.bodyText}
                  </p>
                  <div className="post-meta">
                    <span>{formatRelativeTime(item.createdAt, lang)}</span>
                    <span>·</span>
                    <span>{ar ? `${item.reactionsCount} تفاعل` : `${item.reactionsCount} reactions`}</span>
                    <span>·</span>
                    <span>{ar ? `${item.commentsCount} تعليق` : `${item.commentsCount} comments`}</span>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </aside>
    </div>
    </div>
  );
}
