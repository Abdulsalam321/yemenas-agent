'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  BellIcon,
  BellOffIcon,
  CheckCircleIcon,
  CommentIcon,
  FlagIcon,
  GroupsIcon,
  MessageCircleIcon,
  MoreHorizontalIcon,
  ReelsIcon,
  ShieldIcon,
  TrashIcon,
  UserIcon,
  UserPlusIcon,
} from '../../../components/Icons';
import { Avatar } from '../../../components/ui/Avatar';
import { formatRelativeTime } from '../../../lib/format';
import type { Lang } from '../../../lib/i18n';
import { useMediaBlobUrl } from '../../../lib/media-cache';
import {
  NOTIFICATION_TYPES,
  NotificationItem,
  NotificationPreferences,
  normalizeNotificationType,
} from '../../../lib/notifications';
import {
  formatMutualFriendsLabel,
  getNotificationBadgeStyle,
  getNotificationMutualFriendsCount,
  getNotificationPrefKey,
  getNotificationPrefShortLabel,
  getNotificationThumbnailMediaId,
  splitNotificationRichCopy,
} from '../helpers';

export interface NotificationRowCardProps {
  item: NotificationItem;
  lang: Lang;
  token: string;
  prefs?: NotificationPreferences | null;
  compact?: boolean;
  busy?: boolean;
  onOpen: (item: NotificationItem) => void;
  onMarkRead: (id: string) => Promise<void> | void;
  onMarkUnread: (id: string) => Promise<void> | void;
  onDelete: (id: string) => Promise<void> | void;
  onRespondFriendRequest?: (
    notification: NotificationItem,
    requestId: string,
    decision: 'accept' | 'reject',
  ) => Promise<void>;
  onTogglePref?: (key: keyof NotificationPreferences, value: boolean) => Promise<void>;
  onInspectProfile?: (username: string) => void;
}

function TypeOverlayBadge({ item, compact }: { item: NotificationItem; compact: boolean }) {
  const badge = getNotificationBadgeStyle(item);
  const iconSize = compact ? 12 : 14;
  return (
    <span
      className="ym-ntf-type-badge"
      style={{ background: badge.bg }}
      aria-hidden="true"
    >
      {badge.emoji ? (
        <span className="ym-ntf-type-emoji">{badge.emoji}</span>
      ) : badge.kind === 'friend' ? (
        <UserPlusIcon size={iconSize} />
      ) : badge.kind === 'comment' ? (
        <CommentIcon size={iconSize} />
      ) : badge.kind === 'message' ? (
        <MessageCircleIcon size={iconSize} />
      ) : badge.kind === 'group' ? (
        <GroupsIcon size={iconSize} />
      ) : badge.kind === 'reel' ? (
        <ReelsIcon size={iconSize} />
      ) : badge.kind === 'report' ? (
        <FlagIcon size={iconSize} />
      ) : badge.kind === 'security' ? (
        <ShieldIcon size={iconSize} />
      ) : (
        <BellIcon size={iconSize} />
      )}
    </span>
  );
}

function NotificationThumbnail({
  mediaId,
  token,
  alt,
}: {
  mediaId: string;
  token: string;
  alt: string;
}) {
  const blobUrl = useMediaBlobUrl(mediaId, token);
  if (!blobUrl) return null;
  return (
    <span className="ym-ntf-thumb" aria-hidden="true">
      <img src={blobUrl} alt={alt} />
    </span>
  );
}

export function NotificationRowCard({
  item,
  lang,
  token,
  prefs = null,
  compact = false,
  busy = false,
  onOpen,
  onMarkRead,
  onMarkUnread,
  onDelete,
  onRespondFriendRequest,
  onTogglePref,
  onInspectProfile,
}: NotificationRowCardProps) {
  const ar = lang === 'ar';
  const [menuOpen, setMenuOpen] = useState(false);
  const [frActionState, setFrActionState] = useState<'idle' | 'working' | 'accepted' | 'rejected'>('idle');
  const menuAnchorRef = useRef<HTMLDivElement | null>(null);

  // Click-outside & Escape cleanly close the item context menu
  useEffect(() => {
    if (!menuOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (menuAnchorRef.current && !menuAnchorRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const copy = splitNotificationRichCopy(item, ar);
  const canonical = normalizeNotificationType(item.notificationType);
  const requestId = typeof item.payload?.requestId === 'string' ? item.payload.requestId : null;
  const serverFrStatus =
    typeof item.payload?.friendRequestStatus === 'string' ? item.payload.friendRequestStatus : null;
  const thumbnailMediaId = getNotificationThumbnailMediaId(item);
  const mutualCount =
    canonical === NOTIFICATION_TYPES.FRIEND_REQUEST ? getNotificationMutualFriendsCount(item) : 0;

  const prefKey = getNotificationPrefKey(item);
  const prefCurrentlyEnabled = prefKey && prefs ? prefs[prefKey] : null;

  const showInlineFriendActions =
    canonical === NOTIFICATION_TYPES.FRIEND_REQUEST &&
    Boolean(requestId) &&
    Boolean(onRespondFriendRequest) &&
    frActionState === 'idle' &&
    (serverFrStatus === null || serverFrStatus === 'pending');

  const resolvedFrLabel =
    frActionState === 'accepted' || serverFrStatus === 'accepted'
      ? (ar ? 'تم قبول طلب الصداقة ✓' : 'Friend request accepted ✓')
      : frActionState === 'rejected' || serverFrStatus === 'rejected' || serverFrStatus === 'cancelled'
        ? (ar ? 'تم تجاهل الطلب' : 'Request removed')
        : null;

  const isUnread = !item.readAt;

  const handleFriendDecision = async (e: React.MouseEvent, decision: 'accept' | 'reject') => {
    e.stopPropagation();
    if (!requestId || !onRespondFriendRequest) return;
    setFrActionState('working');
    try {
      await onRespondFriendRequest(item, requestId, decision);
      setFrActionState(decision === 'accept' ? 'accepted' : 'rejected');
    } catch {
      setFrActionState('idle');
    }
  };

  return (
    <div
      className={`ym-ntf-row ${isUnread ? 'is-unread' : ''} ${compact ? 'is-compact' : ''} ${menuOpen ? 'is-menu-open' : ''}`}
      data-notification-id={item.id}
      data-notification-unread={isUnread ? 'true' : 'false'}
    >
      <div
        role="button"
        tabIndex={0}
        className="ym-ntf-row-main"
        onClick={() => onOpen(item)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpen(item);
          }
        }}
      >
        <span className="ym-ntf-avatar-wrap">
          <Avatar
            name={item.actor?.fullName ?? (ar ? 'يمنا' : 'YAMNA')}
            mediaId={item.actor?.avatarMediaId ?? null}
            token={token}
            size={compact ? 'md' : 'lg'}
          />
          <TypeOverlayBadge item={item} compact={compact} />
        </span>

        <div className="ym-ntf-body">
          <div className="ym-ntf-text" dir="auto">
            {copy.prefix}
            <strong>{copy.actorName}</strong>
            {copy.suffix}
          </div>

          {copy.snippet && (
            <div className="ym-ntf-snippet" dir="auto">
              «{copy.snippet}»
            </div>
          )}

          {mutualCount > 0 && (
            <div className="ym-ntf-mutual">
              {formatMutualFriendsLabel(mutualCount, ar)}
            </div>
          )}

          <div className="ym-ntf-meta">
            <span className={`ym-ntf-time ${isUnread ? 'is-unread' : ''}`}>
              {formatRelativeTime(item.createdAt, lang)}
            </span>
            {item.isMandatory && (
              <span className="ym-ntf-mandatory-pill">
                <ShieldIcon size={11} />
                <span>
                  {canonical === NOTIFICATION_TYPES.REPORT_UPDATED
                    ? (ar ? 'فريق السلامة' : 'Safety')
                    : (ar ? 'أمني إلزامي' : 'Security')}
                </span>
              </span>
            )}
          </div>

          {/* Facebook Signature Inline Friend Request Confirm / Delete Buttons */}
          {showInlineFriendActions && (
            <div className="ym-ntf-inline-actions" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="btn btn-primary btn-sm ym-ntf-fr-btn"
                disabled={busy}
                onClick={(e) => void handleFriendDecision(e, 'accept')}
              >
                {ar ? 'تأكيد' : 'Confirm'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm ym-ntf-fr-btn"
                disabled={busy}
                onClick={(e) => void handleFriendDecision(e, 'reject')}
              >
                {ar ? 'حذف' : 'Delete'}
              </button>
            </div>
          )}

          {resolvedFrLabel && canonical === NOTIFICATION_TYPES.FRIEND_REQUEST && (
            <div className="ym-ntf-resolved-note">{resolvedFrLabel}</div>
          )}
        </div>

        {/* Optional Facebook 48x48 Content Preview Thumbnail (Photo Post / Reel Cover) */}
        {thumbnailMediaId && (
          <NotificationThumbnail
            mediaId={thumbnailMediaId}
            token={token}
            alt={copy.actorName}
          />
        )}
      </div>

      {/* End Cluster: Floating Hover-Revealed (...) Context Menu + Aligned Unread Dot */}
      <div className="ym-ntf-row-end">
        <div className="fb-popover-anchor ym-ntf-more-anchor" ref={menuAnchorRef}>
          <button
            type="button"
            className="ym-ntf-more-btn"
            aria-label={ar ? 'خيارات الإشعار' : 'Notification options'}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            data-ntf-row-menu-btn="true"
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((v) => !v);
            }}
          >
            <MoreHorizontalIcon size={18} />
          </button>

          {menuOpen && (
            <div
              className="ds-context-menu ym-ntf-item-menu"
              role="menu"
              data-ntf-row-menu="true"
              onClick={(e) => e.stopPropagation()}
            >
              {isUnread ? (
                <button
                  type="button"
                  role="menuitem"
                  className="ds-context-item"
                  disabled={busy}
                  onClick={() => {
                    setMenuOpen(false);
                    void onMarkRead(item.id);
                  }}
                >
                  <CheckCircleIcon size={16} />
                  <span>{ar ? 'تحديد كمقروء' : 'Mark as read'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  className="ds-context-item"
                  disabled={busy}
                  onClick={() => {
                    setMenuOpen(false);
                    void onMarkUnread(item.id);
                  }}
                >
                  <BellIcon size={16} />
                  <span>{ar ? 'وضع علامة كغير مقروء' : 'Mark as unread'}</span>
                </button>
              )}

              {(!item.isMandatory || !isUnread) && (
                <button
                  type="button"
                  role="menuitem"
                  className="ds-context-item"
                  disabled={busy}
                  onClick={() => {
                    setMenuOpen(false);
                    void onDelete(item.id);
                  }}
                >
                  <TrashIcon size={16} />
                  <span>{ar ? 'إزالة هذا الإشعار' : 'Remove this notification'}</span>
                </button>
              )}

              {prefKey && onTogglePref && prefCurrentlyEnabled !== null && (
                <button
                  type="button"
                  role="menuitem"
                  className="ds-context-item"
                  disabled={busy}
                  onClick={() => {
                    setMenuOpen(false);
                    void onTogglePref(prefKey, !prefCurrentlyEnabled);
                  }}
                >
                  {prefCurrentlyEnabled ? <BellOffIcon size={16} /> : <BellIcon size={16} />}
                  <span>
                    {prefCurrentlyEnabled
                      ? (ar
                          ? `إيقاف إشعارات ${getNotificationPrefShortLabel(prefKey, true)}`
                          : `Turn off ${getNotificationPrefShortLabel(prefKey, false)}`)
                      : (ar
                          ? `تفعيل إشعارات ${getNotificationPrefShortLabel(prefKey, true)}`
                          : `Turn on ${getNotificationPrefShortLabel(prefKey, false)}`)}
                  </span>
                </button>
              )}

              {item.actor?.username && onInspectProfile && (
                <button
                  type="button"
                  role="menuitem"
                  className="ds-context-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onInspectProfile(item.actor!.username);
                  }}
                >
                  <UserIcon size={16} />
                  <span>
                    {ar ? `عرض ملف ${item.actor.fullName}` : `View ${item.actor.fullName}'s profile`}
                  </span>
                </button>
              )}
            </div>
          )}
        </div>

        <span className="ym-ntf-dot-slot" aria-hidden={!isUnread}>
          {isUnread && <span className="ym-ntf-unread-dot" aria-label={ar ? 'غير مقروء' : 'Unread'} />}
        </span>
      </div>
    </div>
  );
}
