'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useLiveRoomSubscriptions } from '../hooks/useLiveRoomSubscriptions';
import { InboxFilterTab } from '../features/messaging/components/ConversationList';
import { MessagingWorkspace } from '../features/messaging/MessagingWorkspace';
import { ConversationItem, PeerMini } from '../features/messaging/types';
import { apiRequest, YamnaApiError } from '../lib/api';
import { Lang } from '../lib/i18n';
import { isAbortLikeError } from '../lib/query-client';
import { queryKeys } from '../lib/query-keys';
import { BookmarkIcon, CalendarIcon, CheckCircleIcon, GiftIcon, MapPinIcon, UsersIcon } from './Icons';
import { Avatar } from './ui/Avatar';
import { EmptyState } from './ui/EmptyState';
import { PageHeader } from './ui/PageHeader';
import { CommentItemDto, PostCard, PostCardData, RevisionItemDto } from './ui/PostCard';
import { ReactionType } from './ui/ReactionBar';

// ============================================================================
// 1. DIRECT MESSAGES PANEL (Thin Wrapper -> features/messaging/MessagingWorkspace)
// ============================================================================

export type { PeerMini };
export type ConversationRow = ConversationItem;

export function MessagesPanel({
  lang,
  token,
  currentUserId,
  initialPeer,
  initialPeerId,
  initialFolder,
  onActivePeerChange,
  onMobileChatOpenChange,
  onInspectProfile,
  onUnreadChanged,
  onFeedback,
}: {
  lang: Lang;
  token: string;
  currentUserId: string;
  initialPeer?: PeerMini | null;
  initialPeerId?: string | null;
  initialFolder?: InboxFilterTab;
  onActivePeerChange?: (peer: PeerMini | null) => void;
  onMobileChatOpenChange?: (isOpen: boolean) => void;
  onInspectProfile?: (username: string) => void;
  onUnreadChanged?: (count: number) => void;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}) {
  return (
    <MessagingWorkspace
      lang={lang}
      token={token}
      currentUserId={currentUserId}
      initialPeer={initialPeer}
      initialPeerId={initialPeerId}
      initialFolder={initialFolder}
      onActivePeerChange={onActivePeerChange}
      onMobileChatOpenChange={onMobileChatOpenChange}
      onInspectProfile={onInspectProfile}
      onUnreadChanged={onUnreadChanged}
      onFeedback={onFeedback}
    />
  );
}

// ============================================================================
// 2. EVENTS & OCCASIONS PANEL (REAL PostgreSQL Events + RSVPs)
// ============================================================================

export interface EventDto {
  id: string;
  creator: PeerMini;
  title: string;
  description: string | null;
  locationText: string;
  startsAt: string;
  category: 'event' | 'occasion' | 'community';
  coverMediaId: string | null;
  attendeesCount: number;
  viewerRsvp: 'going' | 'interested' | null;
  createdAt: string;
}

export function formatEventDayMonth(iso: string, lang: Lang): { day: string; month: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { day: '—', month: '' };
  const ar = lang === 'ar';
  return {
    day: String(d.getDate()),
    month: new Intl.DateTimeFormat(ar ? 'ar-EG' : 'en-US', { month: 'long' }).format(d),
  };
}

export function EventsPanel({
  lang,
  token,
  categoryFilter = 'all',
  onFeedback,
}: {
  lang: Lang;
  token: string;
  categoryFilter?: 'all' | 'occasion';
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const [title, setTitle] = useState('');
  const [locationText, setLocationText] = useState('');
  const [startsAt, setStartsAt] = useState('2026-12-25T10:00');
  const [category, setCategory] = useState<'event' | 'occasion' | 'community'>(
    categoryFilter === 'occasion' ? 'occasion' : 'event',
  );
  const [description, setDescription] = useState('');

  const handleErr = useCallback(
    (err: unknown) => {
      if (isAbortLikeError(err)) return;
      if (err instanceof YamnaApiError) onFeedback('error', `[${err.code}] ${err.localized(lang)}`);
      else if (err instanceof Error) onFeedback('error', err.message);
    },
    [lang, onFeedback],
  );

  const eventsQuery = useQuery<EventDto[]>({
    queryKey: queryKeys.events.list(categoryFilter),
    enabled: Boolean(token),
    queryFn: async ({ signal }) => {
      const qs = categoryFilter === 'occasion' ? '?category=occasion' : '';
      const res = await apiRequest<EventDto[]>(`/events${qs}`, { token, lang, signal });
      return res.data;
    },
  });

  useEffect(() => {
    if (eventsQuery.error) handleErr(eventsQuery.error);
  }, [eventsQuery.error, handleErr]);

  const createEventMutation = useMutation({
    mutationFn: () =>
      apiRequest('/events', {
        method: 'POST',
        token,
        lang,
        body: {
          title: title.trim(),
          locationText: locationText.trim(),
          startsAt: new Date(startsAt).toISOString(),
          category,
          ...(description.trim() ? { description: description.trim() } : {}),
        },
      }),
    onSuccess: () => {
      setTitle('');
      setLocationText('');
      setDescription('');
      void queryClient.invalidateQueries({ queryKey: queryKeys.events.all });
      onFeedback('success', ar ? 'تم إنشاء الفعالية ونشرها للمجتمع.' : 'Event created and published.');
    },
    onError: (err) => handleErr(err),
  });

  const rsvpMutation = useMutation({
    mutationFn: ({ eventId, status }: { eventId: string; status: 'going' | 'interested' | 'none' }) =>
      apiRequest(`/events/${eventId}/rsvp`, {
        method: 'POST',
        token,
        lang,
        body: { status },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.events.all });
    },
    onError: (err) => handleErr(err),
  });

  const events = eventsQuery.data ?? [];
  const busy = createEventMutation.isPending || rsvpMutation.isPending;

  const onCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    await createEventMutation.mutateAsync().catch(() => undefined);
  };

  const onRsvp = async (eventId: string, status: 'going' | 'interested' | 'none') => {
    await rsvpMutation.mutateAsync({ eventId, status }).catch(() => undefined);
  };

  return (
    <div className="stack">
      <PageHeader
        icon={categoryFilter === 'occasion' ? <GiftIcon size={20} /> : <CalendarIcon size={20} />}
        title={
          categoryFilter === 'occasion'
            ? ar
              ? 'المناسبات المجتمعية'
              : 'Community Occasions'
            : ar
              ? 'الفعاليات القادمة'
              : 'Upcoming Events'
        }
        subtitle={
          categoryFilter === 'occasion'
            ? ar
              ? 'شارك الاحتفالات والمناسبات المحلية مع أصدقائك ومجتمعك.'
              : 'Share local celebrations and occasions with your community.'
            : ar
              ? 'اكتشف الفعاليات المجتمعية والثقافية وتابع حضورك بسهولة.'
              : 'Discover local community events and manage your RSVPs.'
        }
      />
      <div className="split-sidebar-layout">
        <aside className="stack">
          <section className="card">
            <h2>
              {categoryFilter === 'occasion' ? <GiftIcon size={19} /> : <CalendarIcon size={19} />}
              <span>{categoryFilter === 'occasion' ? (ar ? 'إضافة مناسبة مجتمعية' : 'Add Occasion') : ar ? 'إنشاء فعالية جديدة' : 'Create Event'}</span>
            </h2>
            <form onSubmit={onCreate}>
              <div className="form-group">
                <label>{ar ? 'العنوان' : 'Title'}</label>
                <input
                  className="input"
                  required
                  placeholder={ar ? 'مثال: معرض الكتاب اليمني' : 'e.g. Yemeni Book Fair'}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>{ar ? 'المكان / المدينة' : 'Venue / City'}</label>
                <input
                  className="input"
                  required
                  placeholder={ar ? 'صنعاء - قاعة المعارض' : 'Sanaa Exhibition Hall'}
                  value={locationText}
                  onChange={(e) => setLocationText(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>{ar ? 'التاريخ والوقت' : 'Date & Time'}</label>
                <input
                  className="input"
                  type="datetime-local"
                  required
                  value={startsAt}
                  onChange={(e) => setStartsAt(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>{ar ? 'التصنيف' : 'Category'}</label>
                <select
                  className="select"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as 'event' | 'occasion' | 'community')}
                >
                  <option value="event">{ar ? 'فعالية عامة' : 'Public Event'}</option>
                  <option value="occasion">{ar ? 'مناسبة مجتمعية' : 'Community Occasion'}</option>
                  <option value="community">{ar ? 'لقاء محلي' : 'Local Meetup'}</option>
                </select>
              </div>
              <div className="form-group">
                <label>{ar ? 'التفاصيل (اختياري)' : 'Description'}</label>
                <textarea className="input" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
              </div>
              <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
                {ar ? 'نشر الفعالية' : 'Publish Event'}
              </button>
            </form>
          </section>
        </aside>

        <section className="stack">
          {events.length === 0 ? (
            <EmptyState
              icon={categoryFilter === 'occasion' ? <GiftIcon size={28} /> : <CalendarIcon size={28} />}
              title={ar ? 'لا توجد فعاليات قادمة بعد' : 'No Upcoming Events Yet'}
              description={ar ? 'أنشئ أول فعالية أو مناسبة لمجتمعك من النموذج الجانبي.' : 'Create the first community event from the sidebar.'}
            />
          ) : (
            events.map((ev) => {
              const dm = formatEventDayMonth(ev.startsAt, lang);
              return (
                <article key={ev.id} className="card">
                  <div className="row-inline" style={{ alignItems: 'flex-start', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', gap: '0.85rem', alignItems: 'flex-start' }}>
                      <div className="hm-date-box">
                        <span className="hm-date-day">{dm.day}</span>
                        <span className="hm-date-month">{dm.month}</span>
                      </div>
                      <div>
                        <h3 style={{ margin: '0 0 0.25rem', fontSize: '1.05rem' }}>{ev.title}</h3>
                        <div className="post-meta" style={{ marginBottom: '0.35rem' }}>
                          <MapPinIcon size={13} />
                          <span>{ev.locationText}</span>
                          <span>·</span>
                          <UsersIcon size={13} />
                          <span>{ar ? `${ev.attendeesCount} مشارك` : `${ev.attendeesCount} going`}</span>
                        </div>
                        {ev.description && <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--yamna-text-secondary)' }}>{ev.description}</p>}
                      </div>
                    </div>

                    <div className="row-inline">
                      <button
                        type="button"
                        className={`btn btn-sm ${ev.viewerRsvp === 'going' ? 'btn-primary' : 'btn-soft'}`}
                        disabled={busy}
                        onClick={() => void onRsvp(ev.id, ev.viewerRsvp === 'going' ? 'none' : 'going')}
                      >
                        <CheckCircleIcon size={14} />
                        <span>{ev.viewerRsvp === 'going' ? (ar ? 'سأحضر ✓' : 'Going ✓') : ar ? 'سأحضر' : 'Going'}</span>
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm ${ev.viewerRsvp === 'interested' ? 'btn-primary' : 'btn-secondary'}`}
                        disabled={busy}
                        onClick={() => void onRsvp(ev.id, ev.viewerRsvp === 'interested' ? 'none' : 'interested')}
                      >
                        {ev.viewerRsvp === 'interested' ? (ar ? 'مهتم ✓' : 'Interested ✓') : ar ? 'مهتم' : 'Interested'}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </section>
      </div>
    </div>
  );
}

// ============================================================================
// 3. SAVED POSTS PANEL (REAL Bookmarks from PostgreSQL)
// ============================================================================

export function SavedPostsPanel({
  lang,
  token,
  onInspectProfile,
  onFeedback,
}: {
  lang: Lang;
  token: string;
  onInspectProfile: (username: string) => void;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [commentsByPost, setCommentsByPost] = useState<Record<string, CommentItemDto[]>>({});
  const [openComments, setOpenComments] = useState<Record<string, boolean>>({});
  const [revisionsByPost, setRevisionsByPost] = useState<Record<string, RevisionItemDto[]>>({});

  const handleErr = useCallback(
    (err: unknown) => {
      if (isAbortLikeError(err)) return;
      if (err instanceof YamnaApiError) onFeedback('error', `[${err.code}] ${err.localized(lang)}`);
      else if (err instanceof Error) onFeedback('error', err.message);
    },
    [lang, onFeedback],
  );

  const savedPostsQuery = useQuery<PostCardData[]>({
    queryKey: queryKeys.savedPosts.list(),
    enabled: Boolean(token),
    queryFn: async ({ signal }) => {
      const res = await apiRequest<PostCardData[]>('/saved-posts', { token, lang, signal });
      return res.data;
    },
  });

  useEffect(() => {
    if (savedPostsQuery.error) handleErr(savedPostsQuery.error);
  }, [savedPostsQuery.error, handleErr]);

  const posts = savedPostsQuery.data ?? [];
  const liveSavedRooms = useMemo(() => posts.slice(0, 25).map((p) => `post:${p.id}`), [posts]);
  useLiveRoomSubscriptions(liveSavedRooms, 25);

  const loadSaved = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.savedPosts.list() });
  }, [queryClient]);

  const onToggleSave = async (postId: string, currentlySaved: boolean) => {
    setBusy(true);
    try {
      await apiRequest(`/posts/${postId}/save`, { method: currentlySaved ? 'DELETE' : 'POST', token, lang });
      await loadSaved();
      void queryClient.invalidateQueries({ queryKey: queryKeys.feed.all });
      onFeedback('success', currentlySaved ? (ar ? 'تمت الإزالة من المحفوظات.' : 'Removed from saved.') : ar ? 'تم الحفظ.' : 'Saved.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack ym-centered-stream">
      <PageHeader
        icon={<BookmarkIcon size={20} filled />}
        title={ar ? `المحفوظات (${posts.length})` : `Saved Items (${posts.length})`}
        subtitle={ar ? 'المنشورات التي حفظتها للرجوع إليها لاحقًا بأمان.' : 'Posts you bookmarked for quick reference.'}
      />

      {posts.length === 0 ? (
        <EmptyState
          icon={<BookmarkIcon size={28} />}
          title={ar ? 'لا توجد منشورات محفوظة بعد' : 'No Saved Posts Yet'}
          description={ar ? 'اضغط على زر «حفظ» أسفل أي منشور في الموجز للعودة إليه هنا في أي وقت.' : 'Tap Save on any post in your feed to bookmark it here.'}
        />
      ) : (
        posts.map((post) => (
          <PostCard
            key={post.id}
            post={post}
            lang={lang}
            token={token}
            busy={busy}
            comments={commentsByPost[post.id]}
            commentsOpen={Boolean(openComments[post.id])}
            revisions={revisionsByPost[post.id]}
            onInspectAuthor={onInspectProfile}
            onToggleSave={onToggleSave}
            onReact={async (pid, type: ReactionType) => {
              setBusy(true);
              try {
                await apiRequest('/reactions', { method: 'PUT', token, lang, body: { targetType: 'post', targetId: pid, reactionType: type } });
                await loadSaved();
              } catch (err) {
                handleErr(err);
              } finally {
                setBusy(false);
              }
            }}
            onSaveEdit={async (pid, bodyText) => {
              await apiRequest(`/posts/${pid}`, { method: 'PATCH', token, lang, body: { bodyText } });
              await loadSaved();
            }}
            onDelete={async (pid) => {
              await apiRequest(`/posts/${pid}`, { method: 'DELETE', token, lang });
              await loadSaved();
            }}
            onLoadRevisions={async (pid) => {
              const res = await apiRequest<RevisionItemDto[]>(`/posts/${pid}/revisions`, { token, lang });
              setRevisionsByPost((prev) => ({ ...prev, [pid]: res.data }));
            }}
            onShare={async (pid, caption) => {
              await apiRequest('/posts', {
                method: 'POST',
                token,
                lang,
                body: { sharedPostId: pid, ...(caption.trim() ? { bodyText: caption.trim() } : {}), audience: 'public' },
              });
              onFeedback('success', ar ? 'تمت المشاركة.' : 'Shared.');
            }}
            onToggleComments={async (pid) => {
              if (openComments[pid]) {
                setOpenComments((prev) => ({ ...prev, [pid]: false }));
                return;
              }
              const res = await apiRequest<CommentItemDto[]>(`/posts/${pid}/comments`, { token, lang });
              setCommentsByPost((prev) => ({ ...prev, [pid]: res.data }));
              setOpenComments((prev) => ({ ...prev, [pid]: true }));
            }}
            onAddComment={async (pid, commentText, parentCommentId) => {
              await apiRequest(`/posts/${pid}/comments`, {
                method: 'POST',
                token,
                lang,
                body: { commentText, ...(parentCommentId ? { parentCommentId } : {}) },
              });
              const res = await apiRequest<CommentItemDto[]>(`/posts/${pid}/comments`, { token, lang });
              setCommentsByPost((prev) => ({ ...prev, [pid]: res.data }));
              await loadSaved();
            }}
            onEditComment={async (pid, cid, commentText) => {
              await apiRequest(`/comments/${cid}`, { method: 'PATCH', token, lang, body: { commentText } });
              const res = await apiRequest<CommentItemDto[]>(`/posts/${pid}/comments`, { token, lang });
              setCommentsByPost((prev) => ({ ...prev, [pid]: res.data }));
            }}
            onDeleteComment={async (pid, cid) => {
              await apiRequest(`/comments/${cid}`, { method: 'DELETE', token, lang });
              const res = await apiRequest<CommentItemDto[]>(`/posts/${pid}/comments`, { token, lang });
              setCommentsByPost((prev) => ({ ...prev, [pid]: res.data }));
              await loadSaved();
            }}
            onReactComment={async (pid, cid, reactionType: ReactionType = 'like') => {
              await apiRequest('/reactions', { method: 'PUT', token, lang, body: { targetType: 'comment', targetId: cid, reactionType } });
              const res = await apiRequest<CommentItemDto[]>(`/posts/${pid}/comments`, { token, lang });
              setCommentsByPost((prev) => ({ ...prev, [pid]: res.data }));
            }}
          />
        ))
      )}
    </div>
  );
}
