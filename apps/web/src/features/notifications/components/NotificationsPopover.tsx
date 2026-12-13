'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BellIcon,
  CheckCircleIcon,
  FlagIcon,
  MoreHorizontalIcon,
  ShieldIcon,
  SlidersIcon,
  XIcon,
} from '../../../components/Icons';
import type { Lang } from '../../../lib/i18n';
import {
  NOTIFICATION_TYPES,
  type NotificationItem,
  type NotificationPreferences,
  normalizeNotificationType,
} from '../../../lib/notifications';
import { isPlainLeftClick, tabToHref } from '../../../lib/routes';
import { useReportContent } from '../../reports/ReportProvider';
import { groupNotificationsByTime, NotificationReadFilter } from '../helpers';
import { NotificationRowCard } from './NotificationRowCard';
import { NotificationToggleSwitch } from './NotificationToggleSwitch';

export interface NotificationsPopoverProps {
  lang: Lang;
  token: string;
  notifications: NotificationItem[];
  unreadCount: number;
  prefs: NotificationPreferences | null;
  busy?: boolean;
  onClose: () => void;
  onOpenFullPage: () => void;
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

const PREF_ITEMS: ReadonlyArray<{
  key: keyof NotificationPreferences;
  arLabel: string;
  enLabel: string;
}> = [
  { key: 'pushEnabled', arLabel: 'إشعارات الدفع الفوري', enLabel: 'Push Notifications' },
  { key: 'emailEnabled', arLabel: 'إشعارات البريد الإلكتروني', enLabel: 'Email Notifications' },
  { key: 'friendRequestsPush', arLabel: 'طلبات الصداقة', enLabel: 'Friend Requests' },
  { key: 'messagesPush', arLabel: 'الرسائل المباشرة', enLabel: 'Direct Messages' },
  { key: 'commentsPush', arLabel: 'التعليقات والردود', enLabel: 'Comments & Replies' },
  { key: 'reactionsPush', arLabel: 'التفاعلات', enLabel: 'Reactions' },
  { key: 'groupsPush', arLabel: 'تحديثات المجموعات', enLabel: 'Group Updates' },
];

export function NotificationsPopover({
  lang,
  token,
  notifications,
  unreadCount,
  prefs,
  busy = false,
  onClose,
  onOpenFullPage,
  onOpenNotification,
  onMarkRead,
  onMarkUnread,
  onMarkAllRead,
  onDeleteNotification,
  onRespondFriendRequest,
  onTogglePref,
  onInspectProfile,
}: NotificationsPopoverProps) {
  const ar = lang === 'ar';
  const { openSupportInbox } = useReportContent();
  const [readFilter, setReadFilter] = useState<NotificationReadFilter>('all');
  const [showPrefs, setShowPrefs] = useState(false);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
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

  const visibleItems = useMemo(
    () => (readFilter === 'unread' ? notifications.filter((n) => !n.readAt) : notifications),
    [notifications, readFilter],
  );

  const grouped = useMemo(() => groupNotificationsByTime(visibleItems), [visibleItems]);

  const handleOpenItem = (item: NotificationItem) => {
    const canonical = normalizeNotificationType(item.notificationType);
    if (canonical === NOTIFICATION_TYPES.REPORT_UPDATED) {
      if (!item.readAt) void onMarkRead(item.id);
      onClose();
      openSupportInbox();
      return;
    }
    onOpenNotification(item);
  };

  const renderPopGroup = (key: string, title: string, list: NotificationItem[], showSeeAll = false) => {
    if (list.length === 0) return null;
    return (
      <div key={key} className="ym-ntf-group">
        <div className="ym-ntf-group-head">
          <span>{title}</span>
          {showSeeAll && (
            <a
              href={tabToHref('notifications')}
              className="ym-ntf-see-all-inline"
              onClick={(e) => {
                if (!isPlainLeftClick(e)) return;
                e.preventDefault();
                onClose();
                onOpenFullPage();
              }}
            >
              {ar ? 'عرض الكل' : 'See all'}
            </a>
          )}
        </div>
        {list.map((n) => (
          <NotificationRowCard
            key={n.id}
            item={n}
            lang={lang}
            token={token}
            prefs={prefs}
            compact
            busy={busy}
            onOpen={handleOpenItem}
            onMarkRead={onMarkRead}
            onMarkUnread={onMarkUnread}
            onDelete={onDeleteNotification}
            onRespondFriendRequest={onRespondFriendRequest}
            onTogglePref={onTogglePref}
            onInspectProfile={
              onInspectProfile
                ? (username) => {
                    onClose();
                    onInspectProfile(username);
                  }
                : undefined
            }
          />
        ))}
      </div>
    );
  };

  return (
    <div
      className="fb-popover ym-ntf-popover"
      role="region"
      aria-label={ar ? 'الإشعارات' : 'Notifications'}
    >
      {/* Facebook Comet Header: Title + Circular Header Options Menu (...) */}
      <div className="ym-ntf-pop-head">
        <div className="ym-ntf-page-title-cluster">
          {showPrefs && (
            <button
              type="button"
              className="ym-ntf-circle-btn ym-ntf-circle-btn-sm"
              aria-label={ar ? 'عودة للوارد' : 'Back'}
              onClick={() => setShowPrefs(false)}
            >
              {ar ? <ArrowRightIcon size={16} /> : <ArrowLeftIcon size={16} />}
            </button>
          )}
          <h2>{showPrefs ? (ar ? 'إعدادات الإشعارات' : 'Notification Settings') : (ar ? 'الإشعارات' : 'Notifications')}</h2>
        </div>

        <div className="row-inline" style={{ gap: '0.25rem' }}>
          {!showPrefs && (
            <div className="fb-popover-anchor" ref={headerMenuRef}>
              <button
                type="button"
                className={`ym-ntf-circle-btn ym-ntf-circle-btn-sm ${headerMenuOpen ? 'is-active' : ''}`}
                aria-label={ar ? 'خيارات الإشعارات' : 'Notification panel options'}
                aria-expanded={headerMenuOpen}
                onClick={() => setHeaderMenuOpen((v) => !v)}
              >
                <MoreHorizontalIcon size={18} />
              </button>

              {headerMenuOpen && (
                <div className="ds-context-menu ym-ntf-head-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="ds-context-item"
                    disabled={busy || unreadCount === 0}
                    onClick={() => {
                      setHeaderMenuOpen(false);
                      void onMarkAllRead();
                    }}
                  >
                    <CheckCircleIcon size={15} />
                    <span>{ar ? 'تحديد الكل كمقروء' : 'Mark all as read'}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="ds-context-item"
                    onClick={() => {
                      setHeaderMenuOpen(false);
                      setShowPrefs(true);
                    }}
                  >
                    <SlidersIcon size={15} />
                    <span>{ar ? 'إعدادات الإشعارات' : 'Notification settings'}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="ds-context-item"
                    onClick={() => {
                      setHeaderMenuOpen(false);
                      onClose();
                      openSupportInbox();
                    }}
                  >
                    <FlagIcon size={15} />
                    <span>{ar ? 'صندوق الدعم وبلاغاتي' : 'Support Inbox & Reports'}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="ds-context-item"
                    onClick={() => {
                      setHeaderMenuOpen(false);
                      onClose();
                      onOpenFullPage();
                    }}
                  >
                    <BellIcon size={15} />
                    <span>{ar ? 'فتح صفحة الإشعارات' : 'Open Notifications'}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            className="ds-icon-ghost-btn ym-ntf-mobile-close"
            onClick={onClose}
            aria-label={ar ? 'إغلاق' : 'Close'}
          >
            <XIcon size={17} />
          </button>
        </div>
      </div>

      {showPrefs ? (
        <div className="ym-ntf-prefs-body">
          {prefs &&
            PREF_ITEMS.map((item) => (
              <div
                key={item.key}
                className="ym-ntf-pref-row"
                onClick={() => !busy && void onTogglePref(item.key, !prefs[item.key])}
              >
                <span>{ar ? item.arLabel : item.enLabel}</span>
                <NotificationToggleSwitch
                  checked={prefs[item.key]}
                  disabled={busy}
                  label={ar ? item.arLabel : item.enLabel}
                  onChange={(next) => void onTogglePref(item.key, next)}
                />
              </div>
            ))}
          <div className="ym-ntf-security-note">
            <ShieldIcon size={14} />
            <span>
              {ar
                ? 'التنبيهات الأمنية الإلزامية وتحديثات البلاغات تصلك دائمًا لحماية حسابك ولا يمكن كتمها.'
                : 'Mandatory security and report alerts are always delivered to protect your account.'}
            </span>
          </div>
        </div>
      ) : (
        <>
          {/* Facebook Exact All / Unread Filter Pills + Quick Mark-All-Read */}
          <div className="ym-ntf-filter-bar">
            <div className="ym-ntf-filter-pills" role="tablist" aria-label={ar ? 'تصفية الإشعارات' : 'Filter notifications'}>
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

            {unreadCount > 0 && (
              <button
                type="button"
                className="ym-ntf-inline-link"
                disabled={busy}
                onClick={() => void onMarkAllRead()}
              >
                {ar ? 'تحديد الكل كمقروء' : 'Mark all read'}
              </button>
            )}
          </div>

          {/* Scrollable 4-Bucket Grouped List: جديد · اليوم · هذا الأسبوع · الأقدم */}
          <div className="ym-ntf-pop-list">
            {visibleItems.length === 0 ? (
              <div className="ym-ntf-empty">
                <BellIcon size={28} />
                <strong>
                  {readFilter === 'unread'
                    ? (ar ? 'لا توجد إشعارات غير مقروءة' : 'All caught up!')
                    : (ar ? 'لا توجد إشعارات حتى الآن' : 'No notifications yet')}
                </strong>
                <span>
                  {readFilter === 'unread'
                    ? (ar ? 'لقد قرأت جميع تنبيهاتك الحالية.' : 'You have read all your notifications.')
                    : (ar ? 'ستظهر التفاعلات وطلبات الصداقة والرسائل الجديدة هنا.' : 'New interactions and alerts will appear here.')}
                </span>
              </div>
            ) : (
              <>
                {renderPopGroup('fresh', ar ? 'جديد' : 'New', grouped.fresh, true)}
                {renderPopGroup('today', ar ? 'اليوم' : 'Today', grouped.today, grouped.fresh.length === 0)}
                {renderPopGroup(
                  'thisWeek',
                  ar ? 'هذا الأسبوع' : 'This Week',
                  grouped.thisWeek,
                  grouped.fresh.length === 0 && grouped.today.length === 0,
                )}
                {renderPopGroup(
                  'earlier',
                  ar ? 'الأقدم' : 'Earlier',
                  grouped.earlier,
                  grouped.fresh.length === 0 && grouped.today.length === 0 && grouped.thisWeek.length === 0,
                )}
              </>
            )}
          </div>

          {/* Sticky Footer Link to Full /notifications Page */}
          <div className="ym-ntf-pop-footer">
            <a
              href={tabToHref('notifications')}
              className="btn btn-secondary btn-block btn-sm"
              style={{ textDecoration: 'none', justifyContent: 'center' }}
              onClick={(e) => {
                if (!isPlainLeftClick(e)) return;
                e.preventDefault();
                onClose();
                onOpenFullPage();
              }}
            >
              {ar ? 'عرض كل الإشعارات' : 'See all notifications'}
            </a>
          </div>
        </>
      )}
    </div>
  );
}
