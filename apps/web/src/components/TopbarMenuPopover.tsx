'use client';

import React, { useMemo, useState } from 'react';
import { Lang } from '../lib/i18n';
import { isPlainLeftClick, tabToHref } from '../lib/routes';
import { AppNavTab } from './FeedContentPanel';
import {
  BookmarkIcon,
  CalendarIcon,
  CompassIcon,
  EditIcon,
  FlagIcon,
  GiftIcon,
  GroupsIcon,
  HomeFilledIcon,
  MessageCircleIcon,
  ReelsIcon,
  SearchIcon,
  StoriesIcon,
  UsersIcon,
  VideoIcon,
} from './Icons';

export interface TopbarMenuPopoverProps {
  lang: Lang;
  onClose: () => void;
  onNavigateTab: (tab: AppNavTab) => void;
  onOpenCreatePost: () => void;
  onOpenCreateStory: () => void;
  onOpenReels: () => void;
}

interface MenuLinkItem {
  id: string;
  section: 'social' | 'entertainment' | 'personal';
  titleAr: string;
  titleEn: string;
  descAr: string;
  descEn: string;
  tone: string;
  tab: AppNavTab;
  icon: React.ReactNode;
}

export function TopbarMenuPopover({
  lang,
  onClose,
  onNavigateTab,
  onOpenCreatePost,
  onOpenCreateStory,
  onOpenReels,
}: TopbarMenuPopoverProps) {
  const ar = lang === 'ar';
  const [query, setQuery] = useState('');

  const items: MenuLinkItem[] = useMemo(
    () => [
      {
        id: 'events',
        section: 'social',
        titleAr: 'الفعاليات',
        titleEn: 'Events',
        descAr: 'تنظيم أو العثور على الفعاليات والأنشطة القريبة منك.',
        descEn: 'Organize or find events and activities nearby.',
        tone: 'fb-tone-red',
        tab: 'events',
        icon: <CalendarIcon size={20} />,
      },
      {
        id: 'friends',
        section: 'social',
        titleAr: 'الأصدقاء',
        titleEn: 'Friends',
        descAr: 'البحث عن أصدقاء أو أشخاص قد تعرفهم في يمنا.',
        descEn: 'Search for friends or people you may know.',
        tone: 'fb-tone-blue',
        tab: 'social',
        icon: <UsersIcon size={20} />,
      },
      {
        id: 'groups',
        section: 'social',
        titleAr: 'المجموعات',
        titleEn: 'Groups',
        descAr: 'التواصل مع أشخاص يشاركونك نفس الاهتمامات.',
        descEn: 'Connect with people who share your interests.',
        tone: 'fb-tone-sky',
        tab: 'groups',
        icon: <GroupsIcon size={20} />,
      },
      {
        id: 'feed',
        section: 'social',
        titleAr: 'آخر الأخبار',
        titleEn: 'Feeds',
        descAr: 'عرض أحدث المنشورات من الأصدقاء والمجموعات والصفحات.',
        descEn: 'See the most recent posts from friends, groups, and pages.',
        tone: 'fb-tone-brand',
        tab: 'feed',
        icon: <HomeFilledIcon size={20} />,
      },
      {
        id: 'pages',
        section: 'social',
        titleAr: 'الصفحات',
        titleEn: 'Pages',
        descAr: 'اكتشف الصفحات التجارية والمجتمعية وتفاعل معها.',
        descEn: 'Discover and connect with communities and pages.',
        tone: 'fb-tone-orange',
        tab: 'pages',
        icon: <FlagIcon size={20} />,
      },
      {
        id: 'reels',
        section: 'entertainment',
        titleAr: 'الريلز',
        titleEn: 'Reels',
        descAr: 'شاهد مقاطع فيديو قصيرة ممتعة من مبدعي يمنا.',
        descEn: 'Watch short, entertaining videos from creators.',
        tone: 'fb-tone-rose',
        tab: 'reels',
        icon: <ReelsIcon size={20} filled />,
      },
      {
        id: 'video',
        section: 'entertainment',
        titleAr: 'الفيديو',
        titleEn: 'Video',
        descAr: 'وجهة مقاطع الفيديو والوسائط المرئية المختارة لك.',
        descEn: 'A video destination personalized to your interests.',
        tone: 'fb-tone-teal',
        tab: 'media',
        icon: <VideoIcon size={20} />,
      },
      {
        id: 'explore',
        section: 'entertainment',
        titleAr: 'استكشاف والرائج',
        titleEn: 'Explore & Trending',
        descAr: 'اكتشف أبرز الموضوعات والمنشورات الأكثر تفاعلاً.',
        descEn: 'Explore trending topics and popular conversations.',
        tone: 'fb-tone-green',
        tab: 'explore',
        icon: <CompassIcon size={20} />,
      },
      {
        id: 'saved',
        section: 'personal',
        titleAr: 'العناصر المحفوظة',
        titleEn: 'Saved',
        descAr: 'اعثر على المنشورات والريلز التي حفظتها للعودة إليها لاحقًا.',
        descEn: 'Find posts and reels that you saved for later.',
        tone: 'fb-tone-purple',
        tab: 'saved',
        icon: <BookmarkIcon size={20} />,
      },
      {
        id: 'occasions',
        section: 'personal',
        titleAr: 'المناسبات والأعياد',
        titleEn: 'Occasions',
        descAr: 'تابع أعياد الميلاد والمناسبات الخاصة بأصدقائك.',
        descEn: 'Keep up with birthdays and special milestones.',
        tone: 'fb-tone-amber',
        tab: 'occasions',
        icon: <GiftIcon size={20} />,
      },
    ],
    [],
  );

  const normalized = query.trim().toLowerCase();
  const filtered = normalized
    ? items.filter((it) =>
        `${it.titleAr} ${it.titleEn} ${it.descAr} ${it.descEn}`.toLowerCase().includes(normalized),
      )
    : items;

  const sections: Array<{ key: 'social' | 'entertainment' | 'personal'; titleAr: string; titleEn: string }> = [
    { key: 'social', titleAr: 'اجتماعي', titleEn: 'Social' },
    { key: 'entertainment', titleAr: 'الترفيه', titleEn: 'Entertainment' },
    { key: 'personal', titleAr: 'شخصي', titleEn: 'Personal' },
  ];

  const createActions = [
    {
      id: 'post',
      labelAr: 'منشور',
      labelEn: 'Post',
      icon: <EditIcon size={18} />,
      onClick: () => {
        onClose();
        onOpenCreatePost();
      },
    },
    {
      id: 'story',
      labelAr: 'قصة',
      labelEn: 'Story',
      icon: <StoriesIcon size={18} />,
      onClick: () => {
        onClose();
        onOpenCreateStory();
      },
    },
    {
      id: 'reel',
      labelAr: 'ريلز',
      labelEn: 'Reel',
      icon: <ReelsIcon size={18} />,
      onClick: () => {
        onClose();
        onOpenReels();
      },
    },
    {
      id: 'group',
      labelAr: 'مجموعة',
      labelEn: 'Group',
      icon: <GroupsIcon size={18} />,
      onClick: () => {
        onClose();
        onNavigateTab('groups');
      },
    },
    {
      id: 'page',
      labelAr: 'صفحة',
      labelEn: 'Page',
      icon: <FlagIcon size={18} />,
      onClick: () => {
        onClose();
        onNavigateTab('pages');
      },
    },
    {
      id: 'event',
      labelAr: 'فعالية',
      labelEn: 'Event',
      icon: <CalendarIcon size={18} />,
      onClick: () => {
        onClose();
        onNavigateTab('events');
      },
    },
    {
      id: 'message',
      labelAr: 'رسالة جديدة',
      labelEn: 'New Message',
      icon: <MessageCircleIcon size={18} />,
      onClick: () => {
        onClose();
        onNavigateTab('messages');
      },
    },
  ];

  return (
    <div
      className="fb-mega-menu-popover"
      role="dialog"
      aria-label={ar ? 'القائمة' : 'Menu'}
      data-fb-app-menu="true"
    >
      <div className="fb-mega-menu-head">
        <h2>{ar ? 'القائمة' : 'Menu'}</h2>
      </div>

      <div className="fb-mega-menu-grid">
        {/* Main Column: Search + Categorized Shortcuts */}
        <div className="fb-mega-menu-main">
          <div className="fb-mega-search-wrap">
            <SearchIcon size={15} className="fb-mega-search-ico" />
            <input
              type="search"
              className="fb-mega-search-input"
              placeholder={ar ? 'بحث في القائمة' : 'Search menu'}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          {sections.map((sec) => {
            const secItems = filtered.filter((it) => it.section === sec.key);
            if (secItems.length === 0) return null;
            return (
              <div key={sec.key} className="fb-mega-section">
                <h3 className="fb-mega-section-title">{ar ? sec.titleAr : sec.titleEn}</h3>
                <div className="fb-mega-list">
                  {secItems.map((it) => (
                    <a
                      key={it.id}
                      href={tabToHref(it.tab)}
                      className="fb-mega-item"
                      onClick={(e) => {
                        if (!isPlainLeftClick(e)) return;
                        e.preventDefault();
                        onClose();
                        if (it.tab === 'reels') {
                          onOpenReels();
                        } else {
                          onNavigateTab(it.tab);
                        }
                      }}
                    >
                      <span className={`fb-nav-icon-badge ${it.tone}`}>{it.icon}</span>
                      <span className="fb-mega-item-copy">
                        <span className="fb-mega-item-title">{ar ? it.titleAr : it.titleEn}</span>
                        <span className="fb-mega-item-desc">{ar ? it.descAr : it.descEn}</span>
                      </span>
                    </a>
                  ))}
                </div>
              </div>
            );
          })}

          {filtered.length === 0 && (
            <p className="ds-rail-empty" style={{ padding: '1rem 0.5rem' }}>
              {ar ? 'لا توجد نتائج مطابقة في القائمة.' : 'No matching menu items.'}
            </p>
          )}
        </div>

        {/* Create Column (Signature Facebook Comet Right/End Column) */}
        <div className="fb-mega-create-card">
          <h3 className="fb-mega-create-title">{ar ? 'إنشاء' : 'Create'}</h3>
          <div className="fb-mega-create-list">
            {createActions.map((act) => (
              <button
                key={act.id}
                type="button"
                className="fb-mega-create-row"
                data-fb-create-action={act.id}
                onClick={act.onClick}
              >
                <span className="fb-mega-create-circle">{act.icon}</span>
                <span>{ar ? act.labelAr : act.labelEn}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
