'use client';

import React, { useEffect, useState } from 'react';
import { Lang } from '../lib/i18n';
import {
  AdminIcon,
  BellIcon,
  BookmarkIcon,
  BuildingIcon,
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

export type SidebarState = 'expanded' | 'compact' | 'hidden';

export interface AppSidebarProps {
  lang: Lang;
  activeTab: AppNavTab;
  sidebarState: SidebarState;
  mobileOpen: boolean;
  darkMode: boolean;
  hasAdminAccess: boolean;
  unreadMessagesCount: number;
  unreadNotificationsCount: number;
  currentUser: {
    fullName: string;
    username: string;
    avatarMediaId?: string | null;
    roles: string[];
  };
  onSetSidebarState: (next: SidebarState) => void;
  onCloseMobile: () => void;
  onNavigateTab: (tab: AppNavTab) => void;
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
  icon: React.ReactNode;
  activeIcon?: React.ReactNode;
  isActive: boolean;
  badge?: number;
  onClick: () => void;
}

export function AppSidebar({
  lang,
  activeTab,
  sidebarState,
  mobileOpen,
  darkMode,
  hasAdminAccess,
  unreadMessagesCount,
  unreadNotificationsCount,
  currentUser,
  onSetSidebarState,
  onCloseMobile,
  onNavigateTab,
  onInspectOwnProfile,
  onOpenNotifications,
  onOpenCreateStory,
  onToggleDarkMode,
  onToggleLanguage,
  onLogout,
}: AppSidebarProps) {
  const ar = lang === 'ar';
  const [showMore, setShowMore] = useState(false);

  // Lock background scroll cleanly while mobile drawer is open
  useEffect(() => {
    if (!mobileOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [mobileOpen]);

  const primaryItems: NavEntry[] = [
    {
      id: 'feed',
      labelAr: 'الرئيسية',
      labelEn: 'Home',
      icon: <HomeIcon size={20} />,
      activeIcon: <HomeFilledIcon size={20} />,
      isActive: activeTab === 'feed',
      onClick: () => onNavigateTab('feed'),
    },
    {
      id: 'reels',
      labelAr: 'الريلز',
      labelEn: 'Reels',
      icon: <ReelsIcon size={20} />,
      activeIcon: <ReelsIcon size={20} filled />,
      isActive: activeTab === 'reels',
      onClick: () => onNavigateTab('reels'),
    },
    {
      id: 'social',
      labelAr: 'الأصدقاء',
      labelEn: 'Friends',
      icon: <UsersIcon size={20} />,
      isActive: activeTab === 'social',
      onClick: () => onNavigateTab('social'),
    },
    {
      id: 'groups',
      labelAr: 'المجموعات',
      labelEn: 'Groups',
      icon: <GroupsIcon size={20} />,
      isActive: activeTab === 'groups',
      onClick: () => onNavigateTab('groups'),
    },
    {
      id: 'pages',
      labelAr: 'الصفحات',
      labelEn: 'Pages',
      icon: <FlagIcon size={19} />,
      isActive: activeTab === 'pages',
      onClick: () => onNavigateTab('pages'),
    },
    {
      id: 'media',
      labelAr: 'الفيديو',
      labelEn: 'Video',
      icon: <VideoIcon size={19} />,
      isActive: activeTab === 'media',
      onClick: () => onNavigateTab('media'),
    },
    {
      id: 'events',
      labelAr: 'الفعاليات',
      labelEn: 'Events',
      icon: <CalendarIcon size={19} />,
      isActive: activeTab === 'events',
      onClick: () => onNavigateTab('events'),
    },
    {
      id: 'messages',
      labelAr: 'الرسائل',
      labelEn: 'Messages',
      icon: <MessageCircleIcon size={19} />,
      isActive: activeTab === 'messages',
      badge: unreadMessagesCount,
      onClick: () => onNavigateTab('messages'),
    },
    {
      id: 'stories',
      labelAr: 'القصص',
      labelEn: 'Stories',
      icon: <StoriesIcon size={19} />,
      isActive: false,
      onClick: onOpenCreateStory,
    },
    {
      id: 'saved',
      labelAr: 'المحفوظات',
      labelEn: 'Saved',
      icon: <BookmarkIcon size={19} />,
      isActive: activeTab === 'saved',
      onClick: () => onNavigateTab('saved'),
    },
    {
      id: 'notifications',
      labelAr: 'الإشعارات',
      labelEn: 'Notifications',
      icon: <BellIcon size={19} />,
      isActive: false,
      badge: unreadNotificationsCount,
      onClick: onOpenNotifications,
    },
    {
      id: 'explore',
      labelAr: 'استكشاف',
      labelEn: 'Explore',
      icon: <CompassIcon size={19} />,
      isActive: activeTab === 'explore',
      onClick: () => onNavigateTab('explore'),
    },
    {
      id: 'occasions',
      labelAr: 'المناسبات',
      labelEn: 'Occasions',
      icon: <GiftIcon size={19} />,
      isActive: activeTab === 'occasions',
      onClick: () => onNavigateTab('occasions'),
    },
    {
      id: 'communities',
      labelAr: 'المجتمعات المحلية',
      labelEn: 'Local Communities',
      icon: <BuildingIcon size={19} />,
      isActive: false,
      onClick: () => onNavigateTab('groups'),
    },
  ];

  const isCompact = sidebarState === 'compact';

  const renderNavItems = (compactMode: boolean, closeAfterClick: boolean) => (
    <nav className="hm-nav-list" aria-label={ar ? 'التنقل الرئيسي' : 'Main Navigation'}>
      {primaryItems.map((item) => {
        const label = ar ? item.labelAr : item.labelEn;
        return (
          <button
            key={item.id}
            type="button"
            className={`hm-nav-row ${item.isActive ? 'active' : ''} ${compactMode ? 'is-compact' : ''}`}
            title={label}
            aria-label={label}
            data-tooltip={compactMode ? label : undefined}
            onClick={() => {
              item.onClick();
              if (closeAfterClick) onCloseMobile();
            }}
          >
            <span className="ym-nav-icon-slot">
              {item.isActive && item.activeIcon ? item.activeIcon : item.icon}
              {compactMode && item.badge && item.badge > 0 ? (
                <span className="ym-compact-dot">{item.badge > 9 ? '9+' : item.badge}</span>
              ) : null}
            </span>
            {!compactMode && <span className="ym-nav-label">{label}</span>}
            {!compactMode && item.badge && item.badge > 0 ? (
              <span className="hm-nav-count">{item.badge > 99 ? '99+' : item.badge}</span>
            ) : null}
          </button>
        );
      })}

      {/* Expandable Secondary Utilities */}
      <button
        type="button"
        className={`hm-nav-row ${compactMode ? 'is-compact' : ''}`}
        title={ar ? 'عرض المزيد' : 'See More'}
        data-tooltip={compactMode ? (ar ? 'المزيد' : 'More') : undefined}
        aria-expanded={showMore}
        onClick={() => setShowMore((v) => !v)}
      >
        <span className="ym-nav-icon-slot">
          <ChevronDownIcon size={18} className={showMore ? 'ym-rotate-180' : ''} />
        </span>
        {!compactMode && (
          <span className="ym-nav-label">
            {showMore ? (ar ? 'عرض أقل' : 'Show Less') : ar ? 'عرض المزيد' : 'See More'}
          </span>
        )}
      </button>

      {showMore && (
        <div className={compactMode ? 'ym-nav-extra-compact' : 'hm-nav-extra'}>
          <button
            type="button"
            className={`hm-nav-row ${activeTab === 'security' ? 'active' : ''} ${compactMode ? 'is-compact' : ''}`}
            title={ar ? 'الأمان و2FA' : 'Security & 2FA'}
            data-tooltip={compactMode ? (ar ? 'الأمان و2FA' : 'Security') : undefined}
            onClick={() => {
              onNavigateTab('security');
              if (closeAfterClick) onCloseMobile();
            }}
          >
            <span className="ym-nav-icon-slot">
              <ShieldIcon size={18} />
            </span>
            {!compactMode && <span className="ym-nav-label">{ar ? 'الأمان و2FA' : 'Security & 2FA'}</span>}
          </button>

          {hasAdminAccess && (
            <button
              type="button"
              className={`hm-nav-row ${activeTab === 'admin' ? 'active' : ''} ${compactMode ? 'is-compact' : ''}`}
              title={ar ? 'لوحة الإدارة' : 'Admin Console'}
              data-tooltip={compactMode ? (ar ? 'لوحة الإدارة' : 'Admin') : undefined}
              onClick={() => {
                onNavigateTab('admin');
                if (closeAfterClick) onCloseMobile();
              }}
            >
              <span className="ym-nav-icon-slot">
                <AdminIcon size={18} />
              </span>
              {!compactMode && <span className="ym-nav-label">{ar ? 'لوحة الإدارة' : 'Admin Console'}</span>}
            </button>
          )}

          <button
            type="button"
            className={`hm-nav-row ${compactMode ? 'is-compact' : ''}`}
            title={ar ? 'English' : 'العربية'}
            data-tooltip={compactMode ? (ar ? 'English' : 'العربية') : undefined}
            onClick={() => {
              onToggleLanguage();
              if (closeAfterClick) onCloseMobile();
            }}
          >
            <span className="ym-nav-icon-slot">
              <GlobeIcon size={18} />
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
       * DESKTOP COLLAPSIBLE SIDEBAR (State A: Expanded | State B: Compact | State C: Hidden)
       * ===================================================================== */}
      {sidebarState !== 'hidden' && (
        <aside
          className={`ym-desktop-sidebar ${isCompact ? 'is-compact' : 'is-expanded'}`}
          data-sidebar-state={sidebarState}
          aria-label={ar ? 'القائمة الجانبية' : 'Sidebar Navigation'}
        >
          <div className="card hm-nav-card ym-sidebar-card">
            {/* Smart Collapse / Expand / Hide Control Bar */}
            <div className={`ym-sidebar-controls ${isCompact ? 'compact' : ''}`}>
              {!isCompact && (
                <span className="ym-sidebar-heading">{ar ? 'القائمة' : 'Menu'}</span>
              )}
              <div className="ym-sidebar-ctrl-btns">
                {isCompact ? (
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
                ) : (
                  <button
                    type="button"
                    className="ym-sb-ctrl-btn"
                    data-sidebar-toggle="compact"
                    title={ar ? 'تصغير للأيقونات فقط' : 'Compact icon mode'}
                    aria-label={ar ? 'تصغير للأيقونات فقط' : 'Compact icon mode'}
                    onClick={() => onSetSidebarState('compact')}
                  >
                    <PanelCollapseIcon size={16} />
                  </button>
                )}

                <button
                  type="button"
                  className="ym-sb-ctrl-btn"
                  data-sidebar-toggle="hide"
                  title={ar ? 'إخفاء القائمة الجانبية' : 'Hide sidebar'}
                  aria-label={ar ? 'إخفاء القائمة الجانبية' : 'Hide sidebar'}
                  onClick={() => onSetSidebarState('hidden')}
                >
                  <XIcon size={15} />
                </button>
              </div>
            </div>

            {renderNavItems(isCompact, false)}

            <hr className="divider" style={{ marginBlock: '0.55rem' }} />

            {/* Dark Mode Toggle (Full Switch in Expanded, Icon Button in Compact) */}
            {isCompact ? (
              <button
                type="button"
                className="hm-nav-row is-compact"
                role="switch"
                aria-checked={darkMode}
                title={ar ? 'الوضع الداكن' : 'Dark Mode'}
                data-tooltip={ar ? 'الوضع الداكن' : 'Dark Mode'}
                onClick={onToggleDarkMode}
              >
                <span className="ym-nav-icon-slot">
                  <MoonIcon size={18} />
                </span>
              </button>
            ) : (
              <>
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

                <div className="hm-rail-copyright">
                  <div>
                    <div>{ar ? 'يمنا 2025 ©' : 'YAMNA 2025 ©'}</div>
                    <div>{ar ? 'جميع الحقوق محفوظة' : 'All rights reserved'}</div>
                  </div>
                  <YemenFlagIcon />
                </div>
              </>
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
          <aside className="ym-drawer-panel">
            <header className="ym-drawer-header">
              <button
                type="button"
                className="ds-person-link"
                onClick={() => {
                  onInspectOwnProfile();
                  onCloseMobile();
                }}
              >
                <Avatar name={currentUser.fullName} mediaId={currentUser.avatarMediaId} size="md" goldRing={currentUser.roles.length > 0} />
                <div style={{ textAlign: 'start', minWidth: 0 }}>
                  <div className="post-author-name">{currentUser.fullName}</div>
                  <div className="mono" style={{ fontSize: '0.76rem', color: 'var(--yamna-text-secondary)' }}>
                    @{currentUser.username}
                  </div>
                </div>
              </button>
              <button
                type="button"
                className="fb-circle-btn"
                aria-label={ar ? 'إغلاق القائمة' : 'Close menu'}
                onClick={onCloseMobile}
              >
                <XIcon size={17} />
              </button>
            </header>

            <div className="ym-drawer-body">
              {renderNavItems(false, true)}

              <hr className="divider" style={{ marginBlock: '0.75rem' }} />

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
                style={{ color: 'var(--yamna-danger)', marginTop: '0.35rem' }}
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

              <div className="hm-rail-copyright" style={{ marginTop: '0.5rem' }}>
                <div>
                  <div>{ar ? 'يمنا 2025 ©' : 'YAMNA 2025 ©'}</div>
                  <div>{ar ? 'جميع الحقوق محفوظة' : 'All rights reserved'}</div>
                </div>
                <YemenFlagIcon />
              </div>
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
