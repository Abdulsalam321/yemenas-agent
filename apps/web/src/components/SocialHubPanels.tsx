'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useState } from 'react';
import { ApiEnvelopeSuccess, apiRequest, YamnaApiError } from '../lib/api';
import { formatRelativeTime } from '../lib/format';
import { Lang } from '../lib/i18n';
import { isAbortLikeError } from '../lib/query-client';
import { queryKeys } from '../lib/query-keys';
import { BookmarkIcon, CalendarIcon, CheckCircleIcon, GiftIcon, MapPinIcon, MessageCircleIcon, SendIcon, UsersIcon } from './Icons';
import { useRealtime } from './RealtimeProvider';
import { Avatar } from './ui/Avatar';
import { EmptyState } from './ui/EmptyState';
import { PageHeader } from './ui/PageHeader';
import { CommentItemDto, PostCard, PostCardData, RevisionItemDto } from './ui/PostCard';
import { ReactionType } from './ui/ReactionBar';

// ============================================================================
// 1. DIRECT MESSAGES PANEL (REAL PostgreSQL 1:1 Inbox & Chat)
// ============================================================================

export interface PeerMini {
  id: string;
  username: string;
  fullName: string;
  avatarMediaId?: string | null;
}

export interface ConversationRow {
  peer: PeerMini;
  lastMessage: string;
  lastMessageAt: string;
  lastMessageBySelf: boolean;
  unreadCount: number;
}

interface DirectMessageRow {
  id: string;
  senderUserId: string;
  recipientUserId: string;
  bodyText: string;
  readAt: string | null;
  createdAt: string;
}

export function MessagesPanel({
  lang,
  token,
  currentUserId,
  initialPeer,
  onUnreadChanged,
  onFeedback,
}: {
  lang: Lang;
  token: string;
  currentUserId: string;
  initialPeer?: PeerMini | null;
  onUnreadChanged?: (count: number) => void;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const { typingPeers, emitTyping, isUserOnline } = useRealtime();
  const [activePeer, setActivePeer] = useState<PeerMini | null>(initialPeer ?? null);
  const [draft, setDraft] = useState('');

  const handleErr = useCallback(
    (err: unknown) => {
      if (isAbortLikeError(err)) return;
      if (err instanceof YamnaApiError) onFeedback('error', `[${err.code}] ${err.localized(lang)}`);
      else if (err instanceof Error) onFeedback('error', err.message);
    },
    [lang, onFeedback],
  );

  // Shares queryKeys.messages.conversations() directly with topbar counter in page.tsx (0 duplicate fetch)
  const conversationsQuery = useQuery<ApiEnvelopeSuccess<ConversationRow[]>>({
    queryKey: queryKeys.messages.conversations(),
    enabled: Boolean(token),
    queryFn: ({ signal }) =>
      apiRequest<ConversationRow[]>('/messages/conversations', { token, lang, signal }),
  });

  // Cached independently with 60s staleTime so thread switches / sends NEVER refetch /profiles?limit=15
  const directoryQuery = useQuery<PeerMini[]>({
    queryKey: queryKeys.profiles.directory(15),
    enabled: Boolean(token),
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<PeerMini[]>('/profiles?limit=15', { token, lang, signal });
      return res.data;
    },
  });

  const activePeerId = activePeer?.id ?? null;

  const threadQuery = useQuery<DirectMessageRow[]>({
    queryKey: queryKeys.messages.thread(activePeerId ?? '__none__'),
    enabled: Boolean(token && activePeerId),
    staleTime: 10_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<DirectMessageRow[]>(`/messages/${activePeerId}`, {
        token,
        lang,
        signal,
      });
      // Backend getThread auto-marks incoming messages as read -> refresh conversations counter once if unread existed
      const cachedConvs = queryClient.getQueryData<ApiEnvelopeSuccess<ConversationRow[]>>(
        queryKeys.messages.conversations(),
      );
      const activeConv = cachedConvs?.data.find((c) => c.peer.id === activePeerId);
      if (activeConv && activeConv.unreadCount > 0) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
      }
      return res.data;
    },
  });

  useEffect(() => {
    if (conversationsQuery.error) handleErr(conversationsQuery.error);
  }, [conversationsQuery.error, handleErr]);

  useEffect(() => {
    if (threadQuery.error) handleErr(threadQuery.error);
  }, [threadQuery.error, handleErr]);

  useEffect(() => {
    if (onUnreadChanged && conversationsQuery.data) {
      onUnreadChanged(conversationsQuery.data.meta.unreadCount ?? 0);
    }
  }, [conversationsQuery.data, onUnreadChanged]);

  useEffect(() => {
    if (initialPeer) {
      setActivePeer(initialPeer);
    }
  }, [initialPeer]);

  useEffect(() => {
    const peerId = activePeerId;
    return () => {
      if (peerId) {
        emitTyping(peerId, false);
      }
    };
  }, [activePeerId, emitTyping]);

  const sendMessageMutation = useMutation({
    mutationFn: ({ peerId, bodyText }: { peerId: string; bodyText: string }) =>
      apiRequest<DirectMessageRow>(`/messages/${peerId}`, {
        method: 'POST',
        token,
        lang,
        body: { bodyText },
      }),
    onSuccess: (res, vars) => {
      queryClient.setQueryData<DirectMessageRow[]>(
        queryKeys.messages.thread(vars.peerId),
        (prev) => {
          if (!prev) return [res.data];
          return prev.some((m) => m.id === res.data.id) ? prev : [...prev, res.data];
        },
      );
      emitTyping(vars.peerId, false);
      setDraft('');
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
    },
    onError: (err) => {
      handleErr(err);
    },
  });

  const conversations = conversationsQuery.data?.data ?? [];
  const directory = directoryQuery.data ?? [];
  const messages = threadQuery.data ?? [];
  const busy = sendMessageMutation.isPending;

  const openThread = (peer: PeerMini) => {
    setActivePeer(peer);
    if (peer.id === activePeerId) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.thread(peer.id) });
    }
  };

  const onSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePeer || !draft.trim() || busy) return;
    await sendMessageMutation
      .mutateAsync({ peerId: activePeer.id, bodyText: draft.trim() })
      .catch(() => undefined);
  };

  return (
    <div className="stack">
      <PageHeader
        icon={<MessageCircleIcon size={20} />}
        title={ar ? 'الرسائل والمحادثات المباشرة' : 'Direct Messages'}
        subtitle={ar ? 'مراسلات خاصة محمية بضوابط الخصوصية والحظر الثنائي.' : 'Private 1:1 conversations protected by privacy & bilateral blocks.'}
      />
      <div className="split-sidebar-layout">
      <aside className="stack">
        <section className="card">
          <h2>
            <MessageCircleIcon size={19} />
            <span>{ar ? 'المحادثات والرسائل' : 'Messages'}</span>
          </h2>

          {conversations.length === 0 ? (
            <p className="ds-rail-empty">{ar ? 'لا توجد محادثات بعد. اختر عضوًا أدناه لبدء المراسلة.' : 'No conversations yet. Start one below.'}</p>
          ) : (
            <div className="stack" style={{ gap: '0.45rem' }}>
              {conversations.map((c) => (
                <button
                  key={c.peer.id}
                  type="button"
                  className={`fb-notif-item ${activePeer?.id === c.peer.id ? 'unread' : ''}`}
                  onClick={() => openThread(c.peer)}
                >
                  <Avatar name={c.peer.fullName} mediaId={c.peer.avatarMediaId} token={token} size="md" online={isUserOnline(c.peer.id)} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row-inline" style={{ justifyContent: 'space-between' }}>
                      <strong style={{ fontSize: '0.9rem' }}>{c.peer.fullName}</strong>
                      <span style={{ fontSize: '0.72rem', color: 'var(--yamna-text-secondary)' }}>
                        {formatRelativeTime(c.lastMessageAt, lang)}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--yamna-text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {c.lastMessageBySelf ? (ar ? 'أنت: ' : 'You: ') : ''}
                      {c.lastMessage}
                    </div>
                  </div>
                  {c.unreadCount > 0 && <span className="badge badge-primary">{c.unreadCount}</span>}
                </button>
              ))}
            </div>
          )}

          <hr className="divider" />

          <h3>{ar ? 'بدء محادثة جديدة' : 'Start New Chat'}</h3>
          <div className="stack" style={{ gap: '0.4rem' }}>
            {directory.map((u) => (
              <button key={u.id} type="button" className="rail-link" onClick={() => openThread(u)}>
                <Avatar name={u.fullName} mediaId={u.avatarMediaId} token={token} size="sm" online={isUserOnline(u.id)} />
                <div style={{ minWidth: 0 }}>
                  <div className="ds-rail-name" style={{ fontSize: '0.86rem' }}>{u.fullName}</div>
                  <div className="ds-rail-sub mono">@{u.username}</div>
                </div>
              </button>
            ))}
          </div>
        </section>
      </aside>

      <section className="card hm-chat-card">
        {!activePeer ? (
          <EmptyState
            icon={<MessageCircleIcon size={28} />}
            title={ar ? 'اختر محادثة للبدء' : 'Select a Conversation'}
            description={ar ? 'تُحمى جميع الرسائل الخاصة بضوابط الخصوصية والحظر الثنائي في الخادم.' : 'All direct messages respect server-side privacy & bilateral blocks.'}
          />
        ) : (
          <>
            <header className="hm-chat-header">
              <div className="post-author-row">
                <Avatar name={activePeer.fullName} mediaId={activePeer.avatarMediaId} token={token} size="md" online={isUserOnline(activePeer.id)} />
                <div>
                  <div className="post-author-name">{activePeer.fullName}</div>
                  <div
                    className={typingPeers[activePeer.id] ? undefined : 'mono'}
                    style={{
                      fontSize: '0.76rem',
                      color: typingPeers[activePeer.id]
                        ? 'var(--yamna-primary, #B20D3A)'
                        : 'var(--yamna-text-secondary)',
                    }}
                  >
                    {typingPeers[activePeer.id]
                      ? ar
                        ? 'يكتب الآن...'
                        : 'Typing...'
                      : `@${activePeer.username}`}
                  </div>
                </div>
              </div>
            </header>

            <div className="hm-chat-stream">
              {messages.length === 0 ? (
                <p className="ds-rail-empty" style={{ textAlign: 'center', marginBlock: '2rem' }}>
                  {ar ? `أرسل أول رسالة إلى ${activePeer.fullName}` : `Send your first message to ${activePeer.fullName}`}
                </p>
              ) : (
                messages.map((m) => {
                  const mine = m.senderUserId === currentUserId;
                  return (
                    <div key={m.id} className={`hm-chat-bubble-row ${mine ? 'mine' : 'theirs'}`}>
                      <div className={`hm-chat-bubble ${mine ? 'mine' : 'theirs'}`}>
                        <div>{m.bodyText}</div>
                        <span className="hm-chat-time">{formatRelativeTime(m.createdAt, lang)}</span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <form onSubmit={onSend} className="ds-comment-input-row" style={{ marginTop: '0.75rem' }}>
              <input
                className="input ds-comment-pill-input"
                placeholder={ar ? 'اكتب رسالتك هنا...' : 'Write a message...'}
                value={draft}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setDraft(nextVal);
                  if (activePeer) {
                    emitTyping(activePeer.id, nextVal.trim().length > 0);
                  }
                }}
              />
              <button type="submit" className="fb-circle-btn ds-send-btn" disabled={busy || !draft.trim()}>
                <SendIcon size={16} />
              </button>
            </form>
          </>
        )}
      </section>
    </div>
    </div>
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
            onDeleteComment={async (pid, cid) => {
              await apiRequest(`/comments/${cid}`, { method: 'DELETE', token, lang });
              const res = await apiRequest<CommentItemDto[]>(`/posts/${pid}/comments`, { token, lang });
              setCommentsByPost((prev) => ({ ...prev, [pid]: res.data }));
              await loadSaved();
            }}
            onReactComment={async (pid, cid) => {
              await apiRequest('/reactions', { method: 'PUT', token, lang, body: { targetType: 'comment', targetId: cid, reactionType: 'like' } });
              const res = await apiRequest<CommentItemDto[]>(`/posts/${pid}/comments`, { token, lang });
              setCommentsByPost((prev) => ({ ...prev, [pid]: res.data }));
            }}
          />
        ))
      )}
    </div>
  );
}
