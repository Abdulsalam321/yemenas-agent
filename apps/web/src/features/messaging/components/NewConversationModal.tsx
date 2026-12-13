'use client';

import { useQuery } from '@tanstack/react-query';
import React, { useEffect, useRef, useState } from 'react';
import { MessageCircleIcon, SearchIcon, XIcon } from '../../../components/Icons';
import { Avatar } from '../../../components/ui/Avatar';
import { apiRequest } from '../../../lib/api';
import { Lang } from '../../../lib/i18n';
import { queryKeys } from '../../../lib/query-keys';
import { PeerMini } from '../types';

interface NewConversationModalProps {
  open: boolean;
  lang: Lang;
  token: string;
  currentUserId: string;
  isUserOnline: (userId: string) => boolean;
  onClose: () => void;
  onSelectPeer: (peer: PeerMini) => void;
}

export function NewConversationModal({
  open,
  lang,
  token,
  currentUserId,
  isUserOnline,
  onClose,
  onSelectPeer,
}: NewConversationModalProps) {
  const ar = lang === 'ar';
  const [rawQuery, setRawQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setRawQuery('');
      setDebouncedQuery('');
      return;
    }
    const focusTimer = setTimeout(() => inputRef.current?.focus(), 60);
    return () => clearTimeout(focusTimer);
  }, [open]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(rawQuery.trim()), 260);
    return () => clearTimeout(timer);
  }, [rawQuery]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const membersQuery = useQuery<PeerMini[]>({
    queryKey: debouncedQuery
      ? ['profiles', 'new-chat-search', { q: debouncedQuery }]
      : queryKeys.profiles.directory(20),
    enabled: Boolean(open && token),
    staleTime: 30_000,
    queryFn: async ({ signal }) => {
      const path = debouncedQuery
        ? `/profiles?q=${encodeURIComponent(debouncedQuery)}&limit=20`
        : '/profiles?limit=20';
      const res = await apiRequest<PeerMini[]>(path, { token, lang, signal });
      return res.data.filter((u) => u.id !== currentUserId);
    },
  });

  if (!open) return null;

  const users = [...(membersQuery.data ?? [])].sort((a, b) => {
    const onlineDiff = Number(isUserOnline(b.id)) - Number(isUserOnline(a.id));
    if (onlineDiff !== 0) return onlineDiff;
    return (b.mutualFriendsCount ?? 0) - (a.mutualFriendsCount ?? 0);
  });

  return (
    <div
      className="ym-msg-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={ar ? 'بدء محادثة جديدة' : 'Start New Conversation'}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ym-msg-modal">
        <header className="ym-msg-modal-head">
          <div className="ym-msg-modal-title-wrap">
            <span className="ym-msg-modal-icon">
              <MessageCircleIcon size={18} />
            </span>
            <div>
              <h3>{ar ? 'محادثة جديدة' : 'New Conversation'}</h3>
              <p>
                {ar
                  ? 'ابحث عن صديق أو عضو لبدء مراسلة مباشرة'
                  : 'Search for a friend or member to start chatting'}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="ym-msg-icon-btn"
            onClick={onClose}
            aria-label={ar ? 'إغلاق' : 'Close'}
          >
            <XIcon size={18} />
          </button>
        </header>

        <div className="ym-msg-modal-search">
          <SearchIcon size={16} className="ym-msg-search-icon" />
          <input
            ref={inputRef}
            type="search"
            value={rawQuery}
            onChange={(e) => setRawQuery(e.target.value)}
            placeholder={ar ? 'ابحث بالاسم أو @اسم_المستخدم...' : 'Search by name or @username...'}
            aria-label={ar ? 'البحث عن عضو' : 'Search member'}
          />
          {rawQuery && (
            <button
              type="button"
              className="ym-msg-search-clear"
              onClick={() => setRawQuery('')}
              aria-label={ar ? 'مسح البحث' : 'Clear search'}
            >
              <XIcon size={14} />
            </button>
          )}
        </div>

        <div className="ym-msg-modal-body">
          {membersQuery.isLoading ? (
            <div className="ym-msg-skel-list">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="ym-msg-skel-row">
                  <div className="ym-msg-skel-avatar" />
                  <div className="ym-msg-skel-lines">
                    <div className="ym-msg-skel-line lg" />
                    <div className="ym-msg-skel-line sm" />
                  </div>
                </div>
              ))}
            </div>
          ) : membersQuery.isError ? (
            <div className="ym-msg-inline-error">
              <p>{ar ? 'تعذّر تحميل قائمة الأعضاء.' : 'Could not load members.'}</p>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void membersQuery.refetch()}
              >
                {ar ? 'إعادة المحاولة' : 'Retry'}
              </button>
            </div>
          ) : users.length === 0 ? (
            <div className="ym-msg-list-empty">
              <p>
                {debouncedQuery
                  ? ar
                    ? `لا توجد نتائج مطابقة لـ "${debouncedQuery}"`
                    : `No members found for "${debouncedQuery}"`
                  : ar
                    ? 'لا يوجد أعضاء متاحون حاليًا.'
                    : 'No members available right now.'}
              </p>
            </div>
          ) : (
            <>
              <div className="ym-msg-modal-section-label">
                {debouncedQuery
                  ? ar
                    ? 'نتائج البحث'
                    : 'Search Results'
                  : ar
                    ? 'اقتراحات للمراسلة'
                    : 'Suggested People'}
              </div>
              <div className="ym-msg-modal-list">
                {users.map((u) => {
                  const online = isUserOnline(u.id);
                  return (
                    <button
                      key={u.id}
                      type="button"
                      className="ym-msg-modal-item"
                      onClick={() => {
                        onSelectPeer(u);
                        onClose();
                      }}
                    >
                      <Avatar
                        name={u.fullName}
                        mediaId={u.avatarMediaId}
                        token={token}
                        size="md"
                        online={online}
                      />
                      <div className="ym-msg-modal-item-text">
                        <span className="ym-msg-modal-item-name">{u.fullName}</span>
                        <span className="ym-msg-modal-item-sub">
                          <span className="mono">@{u.username}</span>
                          {online && (
                            <span className="ym-msg-online-pill">
                              {ar ? 'متصل الآن' : 'Online'}
                            </span>
                          )}
                          {(u.mutualFriendsCount ?? 0) > 0 && (
                            <span className="ym-mutual-badge">
                              {u.mutualFriendsCount} {ar ? 'مشترك' : 'mutual'}
                            </span>
                          )}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
