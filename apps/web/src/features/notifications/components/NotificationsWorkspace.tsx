'use client';

import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BellIcon,
  CheckCircleIcon,
  CommentIcon,
  FlagIcon,
  GroupsIcon,
  HeartIcon,
  MailIcon,
  MessageCircleIcon,
  MoreHorizontalIcon,
  RefreshIcon,
  SearchIcon,
  ShieldIcon,
  SlidersIcon,
  UserPlusIcon,
  XIcon,
} from '../../../components/Icons';
import { EmptyState } from '../../../components/ui/EmptyState';
import { ListRowSkeleton } from '../../../components/ui/Skeleton';
import { apiRequest } from '../../../lib/api';
import type { Lang } from '../../../lib/i18n';
import {
  NOTIFICATION_TYPES,
  type NotificationItem,
  type NotificationPreferences,
  normalizeNotificationType,
} from '../../../lib/notifications';
import { queryKeys } from '../../../lib/query-keys';
import { useReportContent } from '../../reports/ReportProvider';
import {
  groupNotificationsByTime,
  matchesNotificationSearch,
  NotificationCategoryFilter,
  NotificationReadFilter,
} from '../helpers';
import { NotificationRowCard } from './NotificationRowCard';
import { NotificationToggleSwitch } from './NotificationToggleSwitch';

export interface NotificationsWorkspaceProps {
  lang: Lang;
  token: string;
  unreadCount: number;
  prefs: NotificationPreferences | null;
  busy?: boolean;
  onOpenNotification: (item: NotificationItem) => void;
  onMarkRead: (id: string) => Promise<void> | void;
  onMarkUnread: (id: string) => Promise<void> | void;
  onMarkAllRead: () => Promise<void> | void;
  onDeleteNotification: (id: string) => Promise<void> | void;
  onRespondFriendRequest: (
    notification: NotificationItem,
    requestId: string,
    decision: 'accept' | 'reject',
  ) => Promise<void>;
  onTogglePref: (key: keyof NotificationPreferences, value: boolean) => Promise<void>;
  onInspectProfile?: (username: string) => void;
}

/**
 * Optional secondary category toggle chips — intentionally excludes a redundant "الكل" pill
 * because the primary Facebook Comet filter bar already provides `الكل | غير مقروءة`.
 * Clicking an active chip toggles back to all categories cleanly.
 */
const CATEGORY_CHIPS: ReadonlyArray<{
  id: Exclude<NotificationCategoryFilter, 'all'>;
  ar: string;
  en: string;
}> = [
  { id: 'requests', ar: 'طلبات الصداقة', en: 'Friend Requests' },
  { id: 'interactions', ar: 'التفاعلات', en: 'Interactions' },
  { id: 'messages', ar: 'الرسائل', en: 'Messages' },
  { id: 'groups', ar: 'المجموعات', en: 'Groups' },
  { id: 'security', ar: 'الأمان والبلاغات', en: 'Security & Reports' },
];

interface PrefRowDef {
  key: keyof NotificationPreferences;
  group: 'channels' | 'activity';
  iconBg: string;
  iconColor: string;
  icon: 'push' | 'email' | 'friends' | 'messages' | 'comments' | 'reactions' | 'groups';
  arTitle: string;
  arDesc: string;
  enTitle: string;
  enDesc: string;
}

const PREF_ROWS: ReadonlyArray<PrefRowDef> = [
  {
    key: 'pushEnabled',
    group: 'channels',
    iconBg: 'rgba(176, 16, 56, 0.12)',
    iconColor: '#B01038',
    icon: 'push',
    arTitle: 'إشعارات الدفع الفوري (Push)',
    arDesc: 'استلام تنبيهات فورية على المتصفح والهاتف فور حدوث أي نشاط.',
    enTitle: 'Push Notifications',
    enDesc: 'Receive instant alerts on web and mobile devices.',
  },
  {
    key: 'emailEnabled',
    group: 'channels',
    iconBg: 'rgba(24, 119, 242, 0.12)',
    iconColor: '#1877F2',
    icon: 'email',
    arTitle: 'ملخصات البريد الإلكتروني',
    arDesc: 'إرسال تنبيهات الحساب المهمة إلى بريدك الإلكتروني الموثّق.',
    enTitle: 'Email Notifications',
    enDesc: 'Send important account alerts to your verified email.',
  },
  {
    key: 'friendRequestsPush',
    group: 'activity',
    iconBg: 'rgba(24, 119, 242, 0.12)',
    iconColor: '#1877F2',
    icon: 'friends',
    arTitle: 'طلبات الصداقة والقبول',
    arDesc: 'تنبيهك عندما يرسل لك أحدهم طلب صداقة أو يقبل طلبك.',
    enTitle: 'Friend Requests',
    enDesc: 'When someone sends or accepts a friend request.',
  },
  {
    key: 'messagesPush',
    group: 'activity',
    iconBg: 'rgba(124, 58, 237, 0.12)',
    iconColor: '#7C3AED',
    icon: 'messages',
    arTitle: 'الرسائل المباشرة',
    arDesc: 'إشعارك بوصول رسالة أو طلب مراسلة جديد (بدون معاينة نصية حفاظًا على الخصوصية).',
    enTitle: 'Direct Messages',
    enDesc: 'When you receive a new direct message or message request.',
  },
  {
    key: 'commentsPush',
    group: 'activity',
    iconBg: 'rgba(22, 163, 74, 0.12)',
    iconColor: '#16A34A',
    icon: 'comments',
    arTitle: 'التعليقات والردود',
    arDesc: 'عندما يعلّق أحدهم على منشوراتك أو مقاطع الريلز الخاصة بك.',
    enTitle: 'Comments & Replies',
    enDesc: 'When someone comments on your posts or Reels.',
  },
  {
    key: 'reactionsPush',
    group: 'activity',
    iconBg: 'rgba(225, 29, 72, 0.12)',
    iconColor: '#E11D48',
    icon: 'reactions',
    arTitle: 'التفاعلات والإعجابات',
    arDesc: 'عندما يتفاعل الأصدقاء مع منشوراتك أو مقاطعك.',
    enTitle: 'Reactions',
    enDesc: 'When people react to your posts or Reels.',
  },
  {
    key: 'groupsPush',
    group: 'activity',
    iconBg: 'rgba(13, 148, 136, 0.12)',
    iconColor: '#0D9488',
    icon: 'groups',
    arTitle: 'تحديثات المجموعات',
    arDesc: 'الموافقة على طلبات الانضمام ونشاط مجموعاتك.',
    enTitle: 'Group Updates',
    enDesc: 'Membership approvals and updates in your groups.',
  },
];

function PrefCategoryIcon({ kind }: { kind: PrefRowDef['icon'] }) {
  switch (kind) {
    case 'push':
      return <BellIcon size={18} />;
    case 'email':
      return <MailIcon size={18} />;
    case 'friends':
      return <UserPlusIcon size={18} />;
    case 'messages':
      return <MessageCircleIcon size={18} />;
    case 'comments':
      return <CommentIcon size={18} />;
    case 'reactions':
      return <HeartIcon size={18} />;
    case 'groups':
      return <GroupsIcon size={18} />;
  }
}

export function NotificationsWorkspace({
  lang,
  token,
  unreadCount,
  prefs,
  busy = false,
  onOpenNotification,
  onMarkRead,
  onMarkUnread,
  onMarkAllRead,
  onDeleteNotification,
  onRespondFriendRequest,
  onTogglePref,
  onInspectProfile,
}: NotificationsWorkspaceProps) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const { openSupportInbox } = useReportContent();

  const [section, setSection] = useState<'inbox' | 'settings'>('inbox');
  const [readFilter, setReadFilter] = useState<NotificationReadFilter>('all');
  const [category, setCategory] = useState<NotificationCategoryFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);
  const headerMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!headerMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (headerMenuRef.current && !headerMenuRef.current.contains(e.target as Node)) {
        setHeaderMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHeaderMenuOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [headerMenuOpen]);

  useEffect(() => {
    if (!inlineNotice) return;
    const timer = window.setTimeout(() => setInlineNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [inlineNotice]);

  const fullInboxQuery = useInfiniteQuery({
    queryKey: ['notifications', 'full-page', readFilter, category],
    enabled: Boolean(token && section === 'inbox'),
    initialPageParam: null as string | null,
    staleTime: 15_000,
    queryFn: async ({ pageParam, signal }) => {
      const qs = new URLSearchParams();
      qs.set('limit', '20');
      if (pageParam) qs.set('cursor', pageParam);
      if (readFilter === 'unread') qs.set('unreadOnly', 'true');
      if (category !== 'all') qs.set('category', category);
      return apiRequest<NotificationItem[]>(`/notifications?${qs.toString()}`, { token, lang, signal });
    },
    getNextPageParam: (lastPage) => (lastPage.meta?.hasMore ? lastPage.meta.cursor ?? undefined : undefined),
  });

  const items = useMemo(() => {
    const pages = fullInboxQuery.data?.pages ?? [];
    const seen = new Set<string>();
    const list: NotificationItem[] = [];
    for (const p of pages) {
      for (const item of p.data) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          list.push(item);
        }
      }
    }
    return list;
  }, [fullInboxQuery.data]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return items;
    return items.filter((n) => matchesNotificationSearch(n, q, ar));
  }, [items, searchQuery, ar]);

  const grouped = useMemo(() => groupNotificationsByTime(filteredItems), [filteredItems]);

  const refreshFull = () => {
    void queryClient.invalidateQueries({ queryKey: ['notifications', 'full-page'] });
    void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.inbox() });
  };

  const wrapAction =
    <T extends unknown[]>(fn: (...args: T) => Promise<void> | void) =>
    async (...args: T) => {
      await fn(...args);
      refreshFull();
    };

  const handleDeleteWithNotice = async (id: string) => {
    await onDeleteNotification(id);
    refreshFull();
    setInlineNotice(ar ? 'تمت إزالة هذا الإشعار من قائمتك.' : 'Notification removed.');
  };

  const handleTogglePrefWithNotice = async (key: keyof NotificationPreferences, value: boolean) => {
    await onTogglePref(key, value);
    if (section === 'inbox') {
      setInlineNotice(
        value
          ? (ar ? 'تم تفعيل تنبيهات هذا النوع من الإشعارات.' : 'Notifications for this type turned on.')
          : (ar ? 'تم إيقاف تنبيهات هذا النوع من الإشعارات.' : 'Notifications for this type turned off.'),
      );
    }
  };

  const handleOpenItem = (item: NotificationItem) => {
    const canonical = normalizeNotificationType(item.notificationType);
    if (canonical === NOTIFICATION_TYPES.REPORT_UPDATED) {
      if (!item.readAt) void wrapAction(onMarkRead)(item.id);
      openSupportInbox();
      return;
    }
    onOpenNotification(item);
  };

  const renderSectionGroup = (
    key: string,
    title: string,
    list: NotificationItem[],
    showInlineMarkAll = false,
  ) => {
    if (list.length === 0) return null;
    return (
      <section key={key} className="ym-ntf-group" aria-label={title}>
        <div className="ym-ntf-group-head-row">
          <h2 className="ym-ntf-group-heading">{title}</h2>
          {showInlineMarkAll && unreadCount > 0 && (
            <button
              type="button"
              className="ym-ntf-inline-link"
              disabled={busy}
              onClick={() => void wrapAction(onMarkAllRead)()}
            >
              {ar ? 'تحديد الكل كمقروء' : 'Mark all as read'}
            </button>
          )}
        </div>
        <div className="ym-ntf-group-items">
          {list.map((n) => (
            <NotificationRowCard
              key={n.id}
              item={n}
              lang={lang}
              token={token}
              prefs={prefs}
              busy={busy}
              onOpen={handleOpenItem}
              onMarkRead={wrapAction(onMarkRead)}
              onMarkUnread={wrapAction(onMarkUnread)}
              onDelete={handleDeleteWithNotice}
              onRespondFriendRequest={wrapAction(onRespondFriendRequest)}
              onTogglePref={handleTogglePrefWithNotice}
              onInspectProfile={onInspectProfile}
            />
          ))}
        </div>
      </section>
    );
  };

  const channelPrefs = PREF_ROWS.filter((r) => r.group === 'channels');
  const activityPrefs = PREF_ROWS.filter((r) => r.group === 'activity');

  return (
    <div className="ym-ntf-page" data-notifications-page="true">
      {/* Centered 680px Facebook Comet Notifications Surface */}
      <section className="card ym-ntf-page-card">
        <header className="ym-ntf-page-head">
          <div className="ym-ntf-page-title-cluster">
            {section === 'settings' && (
              <button
                type="button"
                className="ym-ntf-circle-btn"
                aria-label={ar ? 'العودة للإشعارات' : 'Back to Notifications'}
                onClick={() => setSection('inbox')}
              >
                {ar ? <ArrowRightIcon size={18} /> : <ArrowLeftIcon size={18} />}
              </button>
            )}
            <h1>
              {section === 'settings'
                ? (ar ? 'إعدادات الإشعارات' : 'Notification Settings')
                : (ar ? 'الإشعارات' : 'Notifications')}
            </h1>
          </div>

          {section === 'inbox' && (
            <div className="fb-popover-anchor" ref={headerMenuRef}>
              <button
                type="button"
                className={`ym-ntf-circle-btn ${headerMenuOpen ? 'is-active' : ''}`}
                aria-label={ar ? 'خيارات الإشعارات' : 'Notification options'}
                aria-expanded={headerMenuOpen}
                aria-haspopup="menu"
                data-ntf-header-menu-btn="true"
                onClick={() => setHeaderMenuOpen((v) => !v)}
              >
                <MoreHorizontalIcon size={20} />
              </button>

              {headerMenuOpen && (
                <div className="ds-context-menu ym-ntf-head-menu" role="menu" data-ntf-header-menu="true">
                  <button
                    type="button"
                    role="menuitem"
                    className="ds-context-item"
                    disabled={busy || unreadCount === 0}
                    onClick={() => {
                      setHeaderMenuOpen(false);
                      void wrapAction(onMarkAllRead)();
                    }}
                  >
                    <CheckCircleIcon size={16} />
                    <span>{ar ? 'تحديد الكل كمقروء' : 'Mark all as read'}</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    className="ds-context-item"
                    data-ntf-open-settings="true"
                    onClick={() => {
                      setHeaderMenuOpen(false);
                      setSection('settings');
                    }}
                  >
                    <SlidersIcon size={16} />
                    <span>{ar ? 'إعدادات الإشعارات' : 'Notification settings'}</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    className="ds-context-item"
                    onClick={() => {
                      setHeaderMenuOpen(false);
                      openSupportInbox();
                    }}
                  >
                    <FlagIcon size={16} />
                    <span>{ar ? 'صندوق الدعم وبلاغاتي' : 'Support Inbox & Reports'}</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    className="ds-context-item"
                    onClick={() => {
                      setHeaderMenuOpen(false);
                      refreshFull();
                    }}
                  >
                    <RefreshIcon size={16} />
                    <span>{ar ? 'تحديث الإشعارات' : 'Refresh notifications'}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </header>

        {section === 'settings' ? (
          <div className="ym-ntf-settings-pane" data-ntf-settings-pane="true">
            <div className="ym-ntf-settings-group">
              <h2 className="ym-ntf-settings-subhead">
                {ar ? 'قنوات الاستلام' : 'Where you receive notifications'}
              </h2>
              <div className="ym-ntf-settings-list">
                {prefs &&
                  channelPrefs.map((row) => (
                    <div
                      key={row.key}
                      className="ym-ntf-setting-card"
                      onClick={() => !busy && void onTogglePref(row.key, !prefs[row.key])}
                    >
                      <span
                        className="ym-ntf-setting-icon"
                        style={{ backgroundColor: row.iconBg, color: row.iconColor }}
                        aria-hidden="true"
                      >
                        <PrefCategoryIcon kind={row.icon} />
                      </span>
                      <div className="ym-ntf-setting-text">
                        <strong>{ar ? row.arTitle : row.enTitle}</strong>
                        <span>{ar ? row.arDesc : row.enDesc}</span>
                      </div>
                      <NotificationToggleSwitch
                        checked={prefs[row.key]}
                        disabled={busy}
                        label={ar ? row.arTitle : row.enTitle}
                        onChange={(next) => void onTogglePref(row.key, next)}
                      />
                    </div>
                  ))}
              </div>
            </div>

            <div className="ym-ntf-settings-group">
              <h2 className="ym-ntf-settings-subhead">
                {ar ? 'الإشعارات التي تتلقاها' : 'What notifications you receive'}
              </h2>
              <div className="ym-ntf-settings-list">
                {prefs &&
                  activityPrefs.map((row) => (
                    <div
                      key={row.key}
                      className="ym-ntf-setting-card"
                      onClick={() => !busy && void onTogglePref(row.key, !prefs[row.key])}
                    >
                      <span
                        className="ym-ntf-setting-icon"
                        style={{ backgroundColor: row.iconBg, color: row.iconColor }}
                        aria-hidden="true"
                      >
                        <PrefCategoryIcon kind={row.icon} />
                      </span>
                      <div className="ym-ntf-setting-text">
                        <strong>{ar ? row.arTitle : row.enTitle}</strong>
                        <span>{ar ? row.arDesc : row.enDesc}</span>
                      </div>
                      <NotificationToggleSwitch
                        checked={prefs[row.key]}
                        disabled={busy}
                        label={ar ? row.arTitle : row.enTitle}
                        onChange={(next) => void onTogglePref(row.key, next)}
                      />
                    </div>
                  ))}
              </div>
            </div>

            <div className="ym-ntf-security-note">
              <ShieldIcon size={16} />
              <span>
                {ar
                  ? 'سياسة الأمان (BR-NTF-02): التنبيهات الأمنية الإلزامية وتحديثات البلاغات تصلك دائمًا لحماية حسابك ولا يمكن تعطيلها.'
                  : 'Security Policy (BR-NTF-02): Mandatory security and report updates always bypass mute settings to protect your account.'}
              </span>
            </div>
          </div>
        ) : (
          <>
            {/* Facebook Comet Primary Bar: All / Unread Pills + Inline Search */}
            <div className="ym-ntf-page-filters">
              <div className="ym-ntf-primary-row">
                <div
                  className="ym-ntf-filter-pills"
                  role="tablist"
                  aria-label={ar ? 'تصفية حالة القراءة' : 'Read state filter'}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={readFilter === 'all'}
                    className={`ym-ntf-pill ${readFilter === 'all' ? 'active' : ''}`}
                    onClick={() => setReadFilter('all')}
                  >
                    {ar ? 'الكل' : 'All'}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={readFilter === 'unread'}
                    className={`ym-ntf-pill ${readFilter === 'unread' ? 'active' : ''}`}
                    onClick={() => setReadFilter('unread')}
                  >
                    <span>{ar ? 'غير مقروءة' : 'Unread'}</span>
                    {unreadCount > 0 && <span className="ym-ntf-pill-badge">{unreadCount}</span>}
                  </button>
                </div>

                <div className="ym-ntf-search-wrap">
                  <SearchIcon size={15} className="ym-ntf-search-icon" />
                  <input
                    type="search"
                    className="ym-ntf-search-input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={ar ? 'ابحث في الإشعارات...' : 'Search notifications...'}
                    aria-label={ar ? 'ابحث في الإشعارات' : 'Search notifications'}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="ym-ntf-search-clear"
                      aria-label={ar ? 'مسح البحث' : 'Clear search'}
                      onClick={() => setSearchQuery('')}
                    >
                      <XIcon size={13} />
                    </button>
                  )}
                </div>
              </div>

              {/* Sleek Secondary Category Toggle Chips (Zero Duplicate "الكل"!) */}
              <div
                className="ym-ntf-cat-chips"
                role="group"
                aria-label={ar ? 'تصفية حسب التصنيف' : 'Filter by category'}
              >
                {CATEGORY_CHIPS.map((c) => {
                  const isActive = category === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      aria-pressed={isActive}
                      className={`ym-ntf-cat-chip ${isActive ? 'active' : ''}`}
                      onClick={() => setCategory(isActive ? 'all' : c.id)}
                    >
                      <span>{ar ? c.ar : c.en}</span>
                      {isActive && <XIcon size={12} />}
                    </button>
                  );
                })}
              </div>
            </div>

            {inlineNotice && (
              <div className="ym-ntf-inline-notice" role="status">
                <span>{inlineNotice}</span>
                <button
                  type="button"
                  className="ym-ntf-notice-close"
                  aria-label={ar ? 'إغلاق' : 'Dismiss'}
                  onClick={() => setInlineNotice(null)}
                >
                  <XIcon size={14} />
                </button>
              </div>
            )}

            {/* Full Paginated 4-Bucket Chronological List */}
            {fullInboxQuery.isPending ? (
              <div className="stack ym-ntf-skeletons">
                <ListRowSkeleton />
                <ListRowSkeleton />
                <ListRowSkeleton />
                <ListRowSkeleton />
              </div>
            ) : filteredItems.length === 0 ? (
              <EmptyState
                icon={<BellIcon size={32} />}
                title={
                  searchQuery.trim()
                    ? (ar ? 'لا توجد إشعارات مطابقة لبحثك' : 'No matching notifications')
                    : readFilter === 'unread'
                      ? (ar ? 'لا توجد إشعارات غير مقروءة' : 'No unread notifications')
                      : (ar ? 'لا توجد إشعارات في هذا التصنيف' : 'No notifications in this category')
                }
                description={
                  searchQuery.trim()
                    ? (ar ? 'جرّب كلمة بحث أخرى أو امسح مربع البحث.' : 'Try a different keyword or clear the search box.')
                    : (ar
                        ? 'ستظهر طلبات الصداقة والتفاعلات والتعليقات والرسائل الجديدة هنا فور وصولها.'
                        : 'Friend requests, reactions, comments, and new alerts will appear here.')
                }
                action={
                  searchQuery.trim() || category !== 'all' || readFilter === 'unread' ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setSearchQuery('');
                        setCategory('all');
                        setReadFilter('all');
                      }}
                    >
                      {ar ? 'عرض جميع الإشعارات' : 'Show all notifications'}
                    </button>
                  ) : undefined
                }
              />
            ) : (
              <div className="ym-ntf-page-sections">
                {renderSectionGroup('fresh', ar ? 'جديد' : 'New', grouped.fresh, true)}
                {renderSectionGroup('today', ar ? 'اليوم' : 'Today', grouped.today, grouped.fresh.length === 0)}
                {renderSectionGroup(
                  'thisWeek',
                  ar ? 'هذا الأسبوع' : 'This Week',
                  grouped.thisWeek,
                  grouped.fresh.length === 0 && grouped.today.length === 0,
                )}
                {renderSectionGroup(
                  'earlier',
                  ar ? 'الأقدم' : 'Earlier',
                  grouped.earlier,
                  grouped.fresh.length === 0 && grouped.today.length === 0 && grouped.thisWeek.length === 0,
                )}

                {fullInboxQuery.hasNextPage && (
                  <div className="ym-ntf-load-more">
                    <button
                      type="button"
                      className="btn btn-secondary btn-block ym-ntf-load-more-btn"
                      disabled={fullInboxQuery.isFetchingNextPage}
                      onClick={() => void fullInboxQuery.fetchNextPage()}
                    >
                      {fullInboxQuery.isFetchingNextPage
                        ? (ar ? 'جاري التحميل...' : 'Loading...')
                        : (ar ? 'عرض الإشعارات السابقة' : 'See previous notifications')}
                    </button>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
