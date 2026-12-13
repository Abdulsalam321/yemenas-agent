'use client';

import { useQuery } from '@tanstack/react-query';
import React, { useEffect, useState } from 'react';
import { apiRequest } from '../lib/api';
import { Lang } from '../lib/i18n';
import { useMediaBlobUrl } from '../lib/media-cache';
import { queryKeys } from '../lib/query-keys';
import { isPlainLeftClick, profileHref, tabToHref } from '../lib/routes';
import {
  AdminIcon,
  AlertTriangleIcon,
  BellIcon,
  BookmarkIcon,
  CalendarIcon,
  ChevronDownIcon,
  CompassIcon,
  FlagIcon,
  GiftIcon,
  GlobeIcon,
  GroupsIcon,
  HomeFilledIcon,
  HomeIcon,
  LogOutIcon,
  MessageCircleIcon,
  MoonIcon,
  PanelCollapseIcon,
  PanelExpandIcon,
  ReelsIcon,
  ShieldIcon,
  StoriesIcon,
  UsersIcon,
  VideoIcon,
  XIcon,
  YemenFlagIcon,
} from './Icons';
import { AppNavTab } from './FeedContentPanel';
import { Avatar } from './ui/Avatar';
import { useReportContent } from '../features/reports/ReportProvider';

export type SidebarState = 'expanded' | 'compact' | 'hidden';

interface ShortcutGroupDto {
  id: string;
  name: string;
  slug?: string;
  coverMediaId?: string | null;
  category?: string | null;
  memberCount?: number;
}

function ShortcutThumb({ group, token }: { group: ShortcutGroupDto; token: string }) {
  const coverUrl = useMediaBlobUrl(group.coverMediaId ?? null, token);
  const initial = (group.name.trim()[0] || 'G').toUpperCase();
  if (coverUrl) {
    return <img src={coverUrl} alt="" className="fb-shortcut-thumb-img" loading="lazy" />;
  }
  return <span className="fb-shortcut-thumb-fallback">{initial}</span>;
}

export interface AppSidebarProps {
  lang: Lang;
  token?: string;
  activeTab: AppNavTab;
  sidebarState: SidebarState;
  mobileOpen: boolean;
  darkMode: boolean;
  hasAdminAccess: boolean;
  unreadMessagesCount: number;
  unreadNotificationsCount: number;
  selfOnline?: boolean;
  currentUser: {
    fullName: string;
    username: string;
    avatarMediaId?: string | null;
    roles: string[];
  };
  onSetSidebarState: (next: SidebarState) => void;
  onCloseMobile: () => void;
  onNavigateTab: (tab: AppNavTab) => void;
  onSelectGroupId?: (groupId: string) => void;
  onInspectOwnProfile: () => void;
  onOpenNotifications: () => void;
  onOpenCreateStory: () => void;
  onToggleDarkMode: () => void;
  onToggleLanguage: () => void;
  onLogout: () => void;
}

interface NavEntry {
  id: string;
  labelAr: string;
  labelEn: string;
  href?: string;
  tone: string;
  icon: React.ReactNode;
  activeIcon?: React.ReactNode;
  isActive: boolean;
  badge?: number;
  onClick: () => void;
}

export function AppSidebar({
  lang,
  token = '',
  activeTab,
  sidebarState,
  mobileOpen,
  darkMode,
  hasAdminAccess,
  unreadMessagesCount,
  unreadNotificationsCount,
  selfOnline = false,
  currentUser,
  onSetSidebarState,
  onCloseMobile,
  onNavigateTab,
  onSelectGroupId,
  onInspectOwnProfile,
  onOpenCreateStory,
  onToggleDarkMode,
  onToggleLanguage,
  onLogout,
}: AppSidebarProps) {
  const ar = lang === 'ar';
  const [showMore, setShowMore] = useState(false);
  const { openSupportInbox } = useReportContent();

  // Live "Your Shortcuts" (Facebook Comet joined groups shortcut rail)
  const joinedGroupsQuery = useQuery<ShortcutGroupDto[]>({
    queryKey: queryKeys.groups.list('', 'joined', ''),
    enabled: Boolean(token),
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<ShortcutGroupDto[]>('/groups?filter=joined', {
        token,
        lang,
        signal,
      });
      return Array.isArray(res.data) ? res.data : [];
    },
  });

  const shortcuts = (joinedGroupsQuery.data ?? []).slice(0, 5);

  // Lock background scroll cleanly while mobile drawer is open
  useEffect(() => {
    if (!mobileOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [mobileOpen]);

  // Core Facebook Comet Top 8 Destinations (vibrant colorful icon badges!)
  const primaryItems: NavEntry[] = [
    {
      id: 'social',
      labelAr: 'الأصدقاء',
      labelEn: 'Friends',
      href: tabToHref('social'),
      tone: 'fb-tone-blue',
      icon: <UsersIcon size={20} />,
      isActive: activeTab === 'social',
      onClick: () => onNavigateTab('social'),
    },
    {
      id: 'saved',
      labelAr: 'العناصر المحفوظة',
      labelEn: 'Saved',
      href: tabToHref('saved'),
      tone: 'fb-tone-purple',
      icon: <BookmarkIcon size={19} />,
      isActive: activeTab === 'saved',
      onClick: () => onNavigateTab('saved'),
    },
    {
      id: 'groups',
      labelAr: 'المجموعات',
      labelEn: 'Groups',
      href: tabToHref('groups'),
      tone: 'fb-tone-sky',
      icon: <GroupsIcon size={20} />,
      isActive: activeTab === 'groups',
      onClick: () => onNavigateTab('groups'),
    },
    {
      id: 'reels',
      labelAr: 'الريلز',
      labelEn: 'Reels',
      href: tabToHref('reels'),
      tone: 'fb-tone-rose',
      icon: <ReelsIcon size={20} />,
      activeIcon: <ReelsIcon size={20} filled />,
      isActive: activeTab === 'reels',
      onClick: () => onNavigateTab('reels'),
    },
    {
      id: 'media',
      labelAr: 'الفيديو',
      labelEn: 'Video',
      href: tabToHref('media'),
      tone: 'fb-tone-teal',
      icon: <VideoIcon size={19} />,
      isActive: activeTab === 'media',
      onClick: () => onNavigateTab('media'),
    },
    {
      id: 'pages',
      labelAr: 'الصفحات',
      labelEn: 'Pages',
      href: tabToHref('pages'),
      tone: 'fb-tone-orange',
      icon: <FlagIcon size={19} />,
      isActive: activeTab === 'pages',
      onClick: () => onNavigateTab('pages'),
    },
    {
      id: 'events',
      labelAr: 'الفعاليات',
      labelEn: 'Events',
      href: tabToHref('events'),
      tone: 'fb-tone-red',
      icon: <CalendarIcon size={19} />,
      isActive: activeTab === 'events',
      onClick: () => onNavigateTab('events'),
    },
    {
      id: 'messages',
      labelAr: 'الرسائل',
      labelEn: 'Messenger',
      href: tabToHref('messages'),
      tone: 'fb-tone-violet',
      icon: <MessageCircleIcon size={19} />,
      isActive: activeTab === 'messages',
      badge: unreadMessagesCount,
      onClick: () => onNavigateTab('messages'),
    },
  ];

  // Expandable Secondary Items (revealed via Facebook circular "عرض المزيد ▾" row)
  const secondaryItems: NavEntry[] = [
    {
      id: 'feed',
      labelAr: 'آخر الأخبار',
      labelEn: 'Feeds',
      href: tabToHref('feed'),
      tone: 'fb-tone-brand',
      icon: <HomeIcon size={19} />,
      activeIcon: <HomeFilledIcon size={19} />,
      isActive: activeTab === 'feed',
      onClick: () => onNavigateTab('feed'),
    },
    {
      id: 'notifications',
      labelAr: 'الإشعارات',
      labelEn: 'Notifications',
      href: tabToHref('notifications'),
      tone: 'fb-tone-brand',
      icon: <BellIcon size={19} />,
      isActive: activeTab === 'notifications',
      badge: unreadNotificationsCount,
      onClick: () => onNavigateTab('notifications'),
    },
    {
      id: 'stories',
      labelAr: 'القصص',
      labelEn: 'Stories',
      tone: 'fb-tone-rose',
      icon: <StoriesIcon size={19} />,
      isActive: false,
      onClick: onOpenCreateStory,
    },
    {
      id: 'explore',
      labelAr: 'استكشاف والرائج',
      labelEn: 'Explore',
      href: tabToHref('explore'),
      tone: 'fb-tone-green',
      icon: <CompassIcon size={19} />,
      isActive: activeTab === 'explore',
      onClick: () => onNavigateTab('explore'),
    },
    {
      id: 'occasions',
      labelAr: 'المناسبات',
      labelEn: 'Occasions',
      href: tabToHref('occasions'),
      tone: 'fb-tone-amber',
      icon: <GiftIcon size={19} />,
      isActive: activeTab === 'occasions',
      onClick: () => onNavigateTab('occasions'),
    },
  ];

  const isCompact = sidebarState === 'compact';

  const renderEntry = (item: NavEntry, compactMode: boolean, closeAfterClick: boolean) => {
    const label = ar ? item.labelAr : item.labelEn;
    const inner = (
      <>
        <span className={`ym-nav-icon-slot fb-nav-icon-badge ${item.tone}`}>
          {item.isActive && item.activeIcon ? item.activeIcon : item.icon}
          {compactMode && item.badge && item.badge > 0 ? (
            <span className="ym-compact-dot">{item.badge > 9 ? '9+' : item.badge}</span>
          ) : null}
        </span>
        {!compactMode && <span className="ym-nav-label">{label}</span>}
        {!compactMode && item.badge && item.badge > 0 ? (
          <span className="hm-nav-count">{item.badge > 99 ? '99+' : item.badge}</span>
        ) : null}
      </>
    );
    const commonClass = `hm-nav-row fb-rail-row ${item.isActive ? 'active' : ''} ${compactMode ? 'is-compact' : ''}`;

    if (item.href) {
      return (
        <a
          key={item.id}
          href={item.href}
          className={commonClass}
          title={label}
          aria-label={label}
          aria-current={item.isActive ? 'page' : undefined}
          data-tooltip={compactMode ? label : undefined}
          onClick={(e) => {
            if (!isPlainLeftClick(e)) return;
            e.preventDefault();
            item.onClick();
            if (closeAfterClick) onCloseMobile();
          }}
        >
          {inner}
        </a>
      );
    }

    return (
      <button
        key={item.id}
        type="button"
        className={commonClass}
        title={label}
        aria-label={label}
        data-tooltip={compactMode ? label : undefined}
        onClick={() => {
          item.onClick();
          if (closeAfterClick) onCloseMobile();
        }}
      >
        {inner}
      </button>
    );
  };

  const renderNavItems = (compactMode: boolean, closeAfterClick: boolean) => (
    <nav className="hm-nav-list" aria-label={ar ? 'التنقل الرئيسي' : 'Main Navigation'}>
      {/* Facebook Comet Row #1: Current User Profile Row */}
      <a
        href={profileHref(currentUser.username)}
        className={`hm-nav-row fb-rail-row fb-rail-profile-row ${compactMode ? 'is-compact' : ''}`}
        title={currentUser.fullName}
        data-tooltip={compactMode ? currentUser.fullName : undefined}
        onClick={(e) => {
          if (!isPlainLeftClick(e)) return;
          e.preventDefault();
          onInspectOwnProfile();
          if (closeAfterClick) onCloseMobile();
        }}
      >
        <Avatar
          name={currentUser.fullName}
          mediaId={currentUser.avatarMediaId}
          token={token || null}
          size="sm"
          goldRing={currentUser.roles.length > 0}
          online={selfOnline}
        />
        {!compactMode && <span className="ym-nav-label fb-rail-profile-name" dir="auto">{currentUser.fullName}</span>}
      </a>

      {primaryItems.map((item) => renderEntry(item, compactMode, closeAfterClick))}

      {/* Facebook Signature Circular "عرض المزيد ▾" Toggle */}
      <button
        type="button"
        className={`hm-nav-row fb-rail-row ${compactMode ? 'is-compact' : ''}`}
        title={ar ? 'عرض المزيد' : 'See more'}
        data-tooltip={compactMode ? (ar ? 'المزيد' : 'More') : undefined}
        aria-expanded={showMore}
        onClick={() => setShowMore((v) => !v)}
      >
        <span className="ym-nav-icon-slot fb-see-more-circle">
          <ChevronDownIcon size={18} className={showMore ? 'ym-rotate-180' : ''} />
        </span>
        {!compactMode && (
          <span className="ym-nav-label">
            {showMore ? (ar ? 'عرض أقل' : 'See less') : ar ? 'عرض المزيد' : 'See more'}
          </span>
        )}
      </button>

      {showMore && (
        <div className={compactMode ? 'ym-nav-extra-compact' : 'fb-rail-extra-group'}>
          {secondaryItems.map((item) => renderEntry(item, compactMode, closeAfterClick))}

          <button
            type="button"
            className={`hm-nav-row fb-rail-row ${compactMode ? 'is-compact' : ''}`}
            data-open-support-inbox="true"
            title={ar ? 'صندوق الدعم وبلاغاتي' : 'Support Inbox'}
            data-tooltip={compactMode ? (ar ? 'بلاغاتي' : 'Reports') : undefined}
            onClick={() => {
              openSupportInbox();
              if (closeAfterClick) onCloseMobile();
            }}
          >
            <span className="ym-nav-icon-slot fb-nav-icon-badge fb-tone-amber">
              <AlertTriangleIcon size={18} />
            </span>
            {!compactMode && <span className="ym-nav-label">{ar ? 'صندوق الدعم وبلاغاتي' : 'Support Inbox'}</span>}
          </button>

          <a
            href={tabToHref('security')}
            className={`hm-nav-row fb-rail-row ${activeTab === 'security' ? 'active' : ''} ${compactMode ? 'is-compact' : ''}`}
            title={ar ? 'الأمان و2FA' : 'Security & 2FA'}
            aria-current={activeTab === 'security' ? 'page' : undefined}
            data-tooltip={compactMode ? (ar ? 'الأمان و2FA' : 'Security') : undefined}
            onClick={(e) => {
              if (!isPlainLeftClick(e)) return;
              e.preventDefault();
              onNavigateTab('security');
              if (closeAfterClick) onCloseMobile();
            }}
          >
            <span className="ym-nav-icon-slot fb-nav-icon-badge fb-tone-green">
              <ShieldIcon size={18} />
            </span>
            {!compactMode && <span className="ym-nav-label">{ar ? 'الأمان و2FA' : 'Security & 2FA'}</span>}
          </a>

          {hasAdminAccess && (
            <a
              href={tabToHref('admin')}
              className={`hm-nav-row fb-rail-row ${activeTab === 'admin' ? 'active' : ''} ${compactMode ? 'is-compact' : ''}`}
              title={ar ? 'لوحة الإدارة' : 'Admin Console'}
              aria-current={activeTab === 'admin' ? 'page' : undefined}
              data-tooltip={compactMode ? (ar ? 'لوحة الإدارة' : 'Admin') : undefined}
              onClick={(e) => {
                if (!isPlainLeftClick(e)) return;
                e.preventDefault();
                onNavigateTab('admin');
                if (closeAfterClick) onCloseMobile();
              }}
            >
              <span className="ym-nav-icon-slot fb-nav-icon-badge fb-tone-brand">
                <AdminIcon size={18} />
              </span>
              {!compactMode && <span className="ym-nav-label">{ar ? 'لوحة الإدارة' : 'Admin Console'}</span>}
            </a>
          )}

          <button
            type="button"
            className={`hm-nav-row fb-rail-row ${compactMode ? 'is-compact' : ''}`}
            role="switch"
            aria-checked={darkMode}
            title={ar ? 'الوضع الداكن' : 'Dark Mode'}
            data-tooltip={compactMode ? (ar ? 'الوضع الداكن' : 'Dark Mode') : undefined}
            onClick={onToggleDarkMode}
          >
            <span className="ym-nav-icon-slot fb-see-more-circle">
              <MoonIcon size={17} />
            </span>
            {!compactMode && (
              <>
                <span className="ym-nav-label">{ar ? 'الوضع الداكن' : 'Dark Mode'}</span>
                <span className={`hm-switch ${darkMode ? 'on' : ''}`}>
                  <span className="hm-switch-knob" />
                </span>
              </>
            )}
          </button>

          <button
            type="button"
            className={`hm-nav-row fb-rail-row ${compactMode ? 'is-compact' : ''}`}
            title={ar ? 'English' : 'العربية'}
            data-tooltip={compactMode ? (ar ? 'English' : 'العربية') : undefined}
            onClick={() => {
              onToggleLanguage();
              if (closeAfterClick) onCloseMobile();
            }}
          >
            <span className="ym-nav-icon-slot fb-see-more-circle">
              <GlobeIcon size={17} />
            </span>
            {!compactMode && <span className="ym-nav-label">{ar ? 'English' : 'العربية'}</span>}
          </button>
        </div>
      )}
    </nav>
  );

  return (
    <>
      {/* =====================================================================
       * DESKTOP SEAMLESS FACEBOOK COMET START SIDEBAR (Right in RTL)
       * ===================================================================== */}
      {sidebarState !== 'hidden' && (
        <aside
          className={`ym-desktop-sidebar fb-start-rail ${isCompact ? 'is-compact' : 'is-expanded'}`}
          data-sidebar-state={sidebarState}
          aria-label={ar ? 'القائمة الجانبية' : 'Sidebar Navigation'}
        >
          <div className="fb-start-rail-inner">
            {renderNavItems(isCompact, false)}

            {/* Facebook Comet LIVE "اختصاراتك" (Your Shortcuts) Section */}
            {!isCompact && (
              <>
                <hr className="fb-rail-divider" />
                <div className="fb-shortcuts-section" data-fb-shortcuts="true">
                  <div className="fb-rail-section-head">
                    <h3>{ar ? 'اختصاراتك' : 'Your shortcuts'}</h3>
                    <button
                      type="button"
                      className="fb-rail-edit-btn"
                      onClick={() => onNavigateTab('groups')}
                    >
                      {ar ? 'عرض الكل' : 'See all'}
                    </button>
                  </div>

                  {shortcuts.length > 0 ? (
                    <div className="hm-nav-list">
                      {shortcuts.map((grp) => (
                        <a
                          key={grp.id}
                          href={`/groups/${grp.id}`}
                          className="hm-nav-row fb-rail-row fb-shortcut-row"
                          onClick={(e) => {
                            if (!isPlainLeftClick(e)) return;
                            e.preventDefault();
                            if (onSelectGroupId) {
                              onSelectGroupId(grp.id);
                            } else {
                              onNavigateTab('groups');
                            }
                          }}
                        >
                          <span className="fb-shortcut-thumb">
                            <ShortcutThumb group={grp} token={token} />
                          </span>
                          <span className="ym-nav-label" dir="auto">{grp.name}</span>
                        </a>
                      ))}
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="hm-nav-row fb-rail-row"
                      onClick={() => onNavigateTab('groups')}
                    >
                      <span className="fb-shortcut-thumb">
                        <span className="fb-shortcut-thumb-fallback">+</span>
                      </span>
                      <span className="ym-nav-label">
                        {ar ? 'استكشف المجموعات للانضمام' : 'Explore groups to join'}
                      </span>
                    </button>
                  )}
                </div>

                {/* Subtle Compact Rail Controls + Facebook Legal Footer */}
                <div className="fb-rail-utility-bar">
                  <button
                    type="button"
                    className="fb-rail-mini-action"
                    data-sidebar-toggle="compact"
                    title={ar ? 'تصغير القائمة' : 'Compact sidebar'}
                    onClick={() => onSetSidebarState('compact')}
                  >
                    <PanelCollapseIcon size={14} />
                    <span>{ar ? 'تصغير' : 'Compact'}</span>
                  </button>
                  <button
                    type="button"
                    className="fb-rail-mini-action"
                    data-sidebar-toggle="hide"
                    title={ar ? 'إخفاء القائمة' : 'Hide sidebar'}
                    onClick={() => onSetSidebarState('hidden')}
                  >
                    <XIcon size={14} />
                    <span>{ar ? 'إخفاء' : 'Hide'}</span>
                  </button>
                </div>

                <footer className="fb-rail-legal-footer">
                  <span>
                    {ar
                      ? 'الخصوصية · الشروط · الإعلانات · ملفات تعريف الارتباط · يمنا © 2026'
                      : 'Privacy · Terms · Advertising · Cookies · YAMNA © 2026'}
                  </span>
                  <YemenFlagIcon />
                </footer>
              </>
            )}

            {isCompact && (
              <div className="fb-rail-compact-footer">
                <button
                  type="button"
                  className="ym-sb-ctrl-btn"
                  data-sidebar-toggle="expand"
                  title={ar ? 'توسيع القائمة' : 'Expand sidebar'}
                  aria-label={ar ? 'توسيع القائمة' : 'Expand sidebar'}
                  onClick={() => onSetSidebarState('expanded')}
                >
                  <PanelExpandIcon size={16} />
                </button>
                <button
                  type="button"
                  className="ym-sb-ctrl-btn"
                  data-sidebar-toggle="hide"
                  title={ar ? 'إخفاء القائمة' : 'Hide sidebar'}
                  aria-label={ar ? 'إخفاء القائمة' : 'Hide sidebar'}
                  onClick={() => onSetSidebarState('hidden')}
                >
                  <XIcon size={15} />
                </button>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* =====================================================================
       * MOBILE & TABLET RTL SLIDE-IN NAVIGATION DRAWER (< 1024px)
       * ===================================================================== */}
      {mobileOpen && (
        <div
          className="ym-drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={ar ? 'قائمة التنقل' : 'Navigation Drawer'}
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) onCloseMobile();
          }}
        >
          <div className="ym-drawer-panel">
            <header className="ym-drawer-header">
              <a
                href={profileHref(currentUser.username)}
                className="ds-person-link"
                style={{ flex: 1, minWidth: 0 }}
                onClick={(e) => {
                  if (!isPlainLeftClick(e)) return;
                  e.preventDefault();
                  onCloseMobile();
                  onInspectOwnProfile();
                }}
              >
                <Avatar
                  name={currentUser.fullName}
                  mediaId={currentUser.avatarMediaId}
                  token={token || null}
                  size="md"
                  goldRing={currentUser.roles.length > 0}
                  online={selfOnline}
                />
                <div style={{ minWidth: 0 }}>
                  <div className="post-author-name" dir="auto">{currentUser.fullName}</div>
                  <div className="mono" style={{ fontSize: '0.74rem', color: 'var(--yamna-text-secondary)' }}>
                    @{currentUser.username}
                  </div>
                </div>
              </a>
              <button
                type="button"
                className="fb-circle-btn"
                aria-label={ar ? 'إغلاق القائمة' : 'Close menu'}
                onClick={onCloseMobile}
              >
                <XIcon size={18} />
              </button>
            </header>

            <div className="ym-drawer-body">
              {renderNavItems(false, true)}

              <hr className="divider" style={{ marginBlock: '0.65rem' }} />

              <button
                type="button"
                className="hm-darkmode-row"
                role="switch"
                aria-checked={darkMode}
                onClick={onToggleDarkMode}
              >
                <span className="row-inline" style={{ gap: '0.5rem' }}>
                  <MoonIcon size={17} />
                  <span>{ar ? 'الوضع الداكن' : 'Dark Mode'}</span>
                </span>
                <span className={`hm-switch ${darkMode ? 'on' : ''}`}>
                  <span className="hm-switch-knob" />
                </span>
              </button>

              <button
                type="button"
                className="hm-nav-row"
                style={{ marginTop: '0.35rem', color: 'var(--yamna-danger)' }}
                onClick={() => {
                  onCloseMobile();
                  onLogout();
                }}
              >
                <span className="ym-nav-icon-slot">
                  <LogOutIcon size={18} />
                </span>
                <span className="ym-nav-label">{ar ? 'تسجيل الخروج' : 'Sign Out'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
