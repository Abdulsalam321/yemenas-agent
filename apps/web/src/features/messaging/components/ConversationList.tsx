'use client';

import React from 'react';
import {
  CheckDoubleIcon,
  CheckIcon,
  ComposeSquareIcon,
  MessageCircleIcon,
  RefreshIcon,
  SearchIcon,
  XIcon,
} from '../../../components/Icons';
import { Avatar } from '../../../components/ui/Avatar';
import { formatRelativeTime } from '../../../lib/format';
import { Lang } from '../../../lib/i18n';
import { formatUnreadBadge } from '../messaging.utils';
import { ConversationItem, MessagingFolder, PeerMini } from '../types';

export type InboxFilterTab = 'all' | 'unread' | 'requests';

interface ConversationListProps {
  lang: Lang;
  token: string;
  conversations: ConversationItem[];
  activePeerId: string | null;
  filterTab: InboxFilterTab;
  searchQuery: string;
  totalUnread: number;
  pendingRequestsCount: number;
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  isError: boolean;
  typingPeers: Record<string, boolean>;
  isUserOnline: (userId: string) => boolean;
  isSelfOnline?: boolean;
  isBrowserOnline?: boolean;
  showOnlinePresence?: boolean;
  onlineFriendsCount?: number;
  togglingPresence?: boolean;
  onToggleOnlinePresence?: () => void;
  onFilterTabChange: (tab: InboxFilterTab) => void;
  onSearchQueryChange: (q: string) => void;
  onSelectConversation: (conv: ConversationItem) => void;
  onOpenNewChat: () => void;
  onLoadMore: () => void;
  onRetry: () => void;
  onQuickStartPeer?: (peer: PeerMini) => void;
}

export function ConversationList({
  lang,
  token,
  conversations,
  activePeerId,
  filterTab,
  searchQuery,
  totalUnread,
  pendingRequestsCount,
  hasMore,
  isLoading,
  isLoadingMore,
  isError,
  typingPeers,
  isUserOnline,
  isSelfOnline = false,
  isBrowserOnline = true,
  showOnlinePresence = false,
  onlineFriendsCount = 0,
  togglingPresence = false,
  onToggleOnlinePresence,
  onFilterTabChange,
  onSearchQueryChange,
  onSelectConversation,
  onOpenNewChat,
  onLoadMore,
  onRetry,
}: ConversationListProps) {
  const ar = lang === 'ar';
  const folder: MessagingFolder = filterTab === 'requests' ? 'requests' : 'inbox';

  return (
    <aside
      className="ym-msg-sidebar"
      aria-label={ar ? 'قائمة المحادثات' : 'Conversations List'}
    >
      {/* Top Header: Title + New Chat Action */}
      <header className="ym-msg-sidebar-head">
        <div className="ym-msg-sidebar-title-group">
          <h1 className="ym-msg-sidebar-title">{ar ? 'المحادثات' : 'Chats'}</h1>
          {totalUnread > 0 && (
            <span className="ym-msg-total-pill" aria-label={ar ? 'غير مقروء' : 'Unread'}>
              {formatUnreadBadge(totalUnread)}
            </span>
          )}
        </div>
        <button
          type="button"
          className="ym-msg-compose-btn"
          onClick={onOpenNewChat}
          title={ar ? 'بدء محادثة جديدة' : 'Start a new conversation'}
          aria-label={ar ? 'محادثة جديدة' : 'New conversation'}
        >
          <ComposeSquareIcon size={17} />
          <span>{ar ? 'جديدة' : 'New'}</span>
        </button>
      </header>

      {/* Live Online Presence Status Strip (Connected to Internet & App Open) */}
      <div className="ym-presence-bar" role="status" aria-live="polite">
        <div className="ym-presence-bar-info">
          <span
            className={`ym-presence-dot ${
              !isBrowserOnline
                ? 'offline'
                : isSelfOnline && showOnlinePresence
                  ? 'online'
                  : isSelfOnline
                    ? 'hidden-status'
                    : 'connecting'
            }`}
            aria-hidden="true"
          />
          <span className="ym-presence-bar-label">
            {!isBrowserOnline
              ? ar
                ? 'غير متصل بالإنترنت'
                : 'Offline'
              : !isSelfOnline
                ? ar
                  ? 'جارٍ الاتصال...'
                  : 'Connecting...'
                : showOnlinePresence
                  ? ar
                    ? 'متصل الآن'
                    : 'Online now'
                  : ar
                    ? 'ظهورك مخفي'
                    : 'Status hidden'}
          </span>
          {isSelfOnline && showOnlinePresence && onlineFriendsCount > 0 && (
            <span className="ym-presence-bar-count">
              {ar ? `· ${onlineFriendsCount} متصل` : `· ${onlineFriendsCount} active`}
            </span>
          )}
        </div>
        {onToggleOnlinePresence && (
          <button
            type="button"
            className={`ym-presence-toggle-btn ${showOnlinePresence ? 'active' : ''}`}
            disabled={togglingPresence}
            onClick={onToggleOnlinePresence}
            title={
              showOnlinePresence
                ? ar
                  ? 'إخفاء حالة اتصالك عن الأصدقاء'
                  : 'Hide your online status'
                : ar
                  ? 'إظهار حالة متصل الآن للأصدقاء'
                  : 'Show online status to friends'
            }
          >
            {showOnlinePresence ? (ar ? 'ظاهر' : 'Visible') : ar ? 'تفعيل' : 'Turn on'}
          </button>
        )}
      </div>

      {/* Search Box */}
      <div className="ym-msg-search-wrap">
        <SearchIcon size={16} className="ym-msg-search-icon" />
        <input
          type="search"
          dir={searchQuery ? 'auto' : undefined}
          className="ym-msg-search-input"
          value={searchQuery}
          onChange={(e) => onSearchQueryChange(e.target.value)}
          placeholder={ar ? 'ابحث في المحادثات...' : 'Search conversations...'}
          aria-label={ar ? 'البحث في المحادثات' : 'Search conversations'}
        />
        {searchQuery && (
          <button
            type="button"
            className="ym-msg-search-clear"
            onClick={() => onSearchQueryChange('')}
            aria-label={ar ? 'مسح البحث' : 'Clear search'}
          >
            <XIcon size={14} />
          </button>
        )}
      </div>

      {/* Filter Pills: All | Unread | Requests */}
      <div className="ym-msg-filters" role="tablist" aria-label={ar ? 'تصفية المحادثات' : 'Filter conversations'}>
        <button
          type="button"
          role="tab"
          aria-selected={filterTab === 'all'}
          className={`ym-msg-filter-pill ${filterTab === 'all' ? 'active' : ''}`}
          onClick={() => onFilterTabChange('all')}
        >
          {ar ? 'الكل' : 'All'}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={filterTab === 'unread'}
          className={`ym-msg-filter-pill ${filterTab === 'unread' ? 'active' : ''}`}
          onClick={() => onFilterTabChange('unread')}
        >
          <span>{ar ? 'غير مقروء' : 'Unread'}</span>
          {totalUnread > 0 && (
            <span className="ym-msg-filter-count">{formatUnreadBadge(totalUnread)}</span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={filterTab === 'requests'}
          className={`ym-msg-filter-pill ${filterTab === 'requests' ? 'active' : ''}`}
          onClick={() => onFilterTabChange('requests')}
        >
          <span>{ar ? 'الطلبات' : 'Requests'}</span>
          {pendingRequestsCount > 0 && (
            <span className="ym-msg-filter-count req">{formatUnreadBadge(pendingRequestsCount)}</span>
          )}
        </button>
      </div>

      {/* Scrollable Conversations Stream (Strictly Conversations Only — Zero Mixed Friend Dump!) */}
      <div className="ym-msg-list-scroll">
        {isLoading ? (
          <div className="ym-msg-skel-list" aria-busy="true">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <div key={n} className="ym-msg-skel-row">
                <div className="ym-msg-skel-avatar" />
                <div className="ym-msg-skel-lines">
                  <div className="ym-msg-skel-line lg" />
                  <div className="ym-msg-skel-line md" />
                </div>
              </div>
            ))}
          </div>
        ) : isError ? (
          <div className="ym-msg-inline-error">
            <p>{ar ? 'تعذّر تحميل المحادثات.' : 'Failed to load conversations.'}</p>
            <button type="button" className="btn btn-secondary" onClick={onRetry}>
              <RefreshIcon size={14} />
              <span>{ar ? 'إعادة المحاولة' : 'Retry'}</span>
            </button>
          </div>
        ) : conversations.length === 0 ? (
          <div className="ym-msg-list-empty">
            <div className="ym-msg-list-empty-icon">
              <MessageCircleIcon size={24} />
            </div>
            {searchQuery.trim() ? (
              <>
                <p className="ym-msg-list-empty-title">
                  {ar
                    ? `لا توجد محادثات مطابقة لـ "${searchQuery.trim()}"`
                    : `No conversations matching "${searchQuery.trim()}"`}
                </p>
                <div className="ym-msg-list-empty-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => onSearchQueryChange('')}
                  >
                    {ar ? 'مسح البحث' : 'Clear Search'}
                  </button>
                  <button type="button" className="btn btn-primary" onClick={onOpenNewChat}>
                    {ar ? 'بحث في الأعضاء' : 'Search All Members'}
                  </button>
                </div>
              </>
            ) : folder === 'requests' ? (
              <>
                <p className="ym-msg-list-empty-title">
                  {ar ? 'لا توجد طلبات مراسلة معلّقة' : 'No pending message requests'}
                </p>
                <p className="ym-msg-list-empty-sub">
                  {ar
                    ? 'ستظهر هنا رسائل الأعضاء غير الأصدقاء قبل قبولها.'
                    : 'Messages from people outside your friends list appear here until accepted.'}
                </p>
              </>
            ) : filterTab === 'unread' ? (
              <>
                <p className="ym-msg-list-empty-title">
                  {ar ? 'كل محادثاتك مقروءة' : 'All caught up!'}
                </p>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => onFilterTabChange('all')}
                >
                  {ar ? 'عرض جميع المحادثات' : 'Show All Chats'}
                </button>
              </>
            ) : (
              <>
                <p className="ym-msg-list-empty-title">
                  {ar ? 'لا توجد محادثات بعد' : 'No conversations yet'}
                </p>
                <p className="ym-msg-list-empty-sub">
                  {ar
                    ? 'ابدأ محادثة خاصة وسريعة مع أصدقائك على يمنا.'
                    : 'Start a fast private conversation with your friends on YAMNA.'}
                </p>
                <button type="button" className="btn btn-primary" onClick={onOpenNewChat}>
                  <ComposeSquareIcon size={15} />
                  <span>{ar ? 'بدء محادثة جديدة' : 'Start New Chat'}</span>
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="ym-msg-conv-items" role="listbox" aria-label={ar ? 'المحادثات' : 'Conversations'}>
            {conversations.map((conv) => {
              const isActive = activePeerId === conv.peer.id;
              const isTyping = Boolean(typingPeers[conv.peer.id]);
              const isOnline = isUserOnline(conv.peer.id);
              const hasUnread = conv.unreadCount > 0;
              const isPendingRequest = conv.viewerRequestStatus === 'pending_request';
              const isLastReadByPeer =
                conv.lastMessageBySelf &&
                Boolean(conv.lastMessageId) &&
                Boolean(conv.lastReadMessageIdByPeer) &&
                conv.lastReadMessageIdByPeer === conv.lastMessageId;

              return (
                <button
                  key={conv.conversationId || conv.peer.id}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  className={`ym-msg-conv-row ${isActive ? 'active' : ''} ${hasUnread ? 'has-unread' : ''}`}
                  onClick={() => onSelectConversation(conv)}
                >
                  <Avatar
                    name={conv.peer.fullName}
                    mediaId={conv.peer.avatarMediaId}
                    token={token}
                    size="md"
                    online={isOnline}
                  />

                  <div className="ym-msg-conv-body">
                    <div className="ym-msg-conv-top">
                      <span className="ym-msg-conv-name" dir="auto">{conv.peer.fullName}</span>
                      <span className={`ym-msg-conv-time ${hasUnread ? 'unread' : ''}`}>
                        {formatRelativeTime(conv.lastMessageAt, lang)}
                      </span>
                    </div>

                    <div className="ym-msg-conv-bottom">
                      <div className={`ym-msg-conv-preview ${isTyping ? 'typing' : ''}`}>
                        {isTyping ? (
                          <span>{ar ? 'يكتب الآن...' : 'Typing...'}</span>
                        ) : (
                          <>
                            {conv.lastMessageBySelf && (
                              <span className="ym-msg-conv-self-prefix">
                                {conv.peerRequestState === 'accepted' && isLastReadByPeer ? (
                                  <CheckDoubleIcon size={13} className="ym-msg-inline-read" />
                                ) : (
                                  <CheckIcon size={12} className="ym-msg-inline-sent" />
                                )}
                                <span>{ar ? 'أنت:' : 'You:'}</span>
                              </span>
                            )}
                            <span className="ym-msg-conv-snippet" dir="auto">
                              {conv.lastMessage || (ar ? 'ابدأ المحادثة' : 'Start chatting')}
                            </span>
                          </>
                        )}
                      </div>

                      {isPendingRequest ? (
                        <span className="ym-msg-req-tag">{ar ? 'طلب' : 'Req'}</span>
                      ) : hasUnread ? (
                        <span className="ym-msg-unread-badge">
                          {formatUnreadBadge(conv.unreadCount)}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </button>
              );
            })}

            {hasMore && (
              <div className="ym-msg-load-more-wrap">
                <button
                  type="button"
                  className="btn btn-secondary ym-msg-load-more-btn"
                  disabled={isLoadingMore}
                  onClick={onLoadMore}
                >
                  {isLoadingMore
                    ? ar
                      ? 'جاري التحميل...'
                      : 'Loading...'
                    : ar
                      ? 'تحميل المزيد'
                      : 'Load more'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
