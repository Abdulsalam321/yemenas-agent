'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDownIcon,
  MessageCircleIcon,
  PanelExpandIcon,
  SendIcon,
  XIcon,
} from '../../../components/Icons';
import { useRealtime } from '../../../components/RealtimeProvider';
import { Avatar } from '../../../components/ui/Avatar';
import { apiRequest, YamnaApiError } from '../../../lib/api';
import { Lang } from '../../../lib/i18n';
import { queryKeys } from '../../../lib/query-keys';
import { isPlainLeftClick, profileHref, tabToHref } from '../../../lib/routes';
import {
  formatMessageClockTime,
  generateClientMessageId,
  mergeMessagesChronologically,
} from '../messaging.utils';
import { DirectMessageItem, PeerMini } from '../types';

export interface MiniChatDockProps {
  peer: PeerMini;
  minimized: boolean;
  lang: Lang;
  token: string;
  currentUserId: string;
  onToggleMinimize: () => void;
  onClose: () => void;
  onExpandFullChat: (peer: PeerMini) => void;
  onInspectProfile: (username: string) => void;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

function summarizeMiniMessage(msg: DirectMessageItem, ar: boolean): string {
  if (msg.messageType === 'poll') {
    const q = msg.poll?.question || msg.bodyText || '';
    return ar ? `📊 استطلاع: ${q}` : `📊 Poll: ${q}`;
  }
  if (msg.messageType === 'event') {
    const title = msg.chatEvent?.title || msg.bodyText || '';
    return ar ? `📅 فعالية: ${title}` : `📅 Event: ${title}`;
  }
  if (msg.messageType === 'voice') {
    return ar ? '🎤 ملاحظة صوتية' : '🎤 Voice note';
  }
  if (msg.messageType === 'media' || msg.messageType === 'document') {
    return msg.bodyText || (ar ? '📎 مرفق وسائط' : '📎 Attachment');
  }
  return msg.bodyText || '';
}

export function MiniChatDock({
  peer,
  minimized,
  lang,
  token,
  currentUserId,
  onToggleMinimize,
  onClose,
  onExpandFullChat,
  onInspectProfile,
  onFeedback,
}: MiniChatDockProps) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const { isUserOnline } = useRealtime();
  const online = isUserOnline(peer.id);

  const [draft, setDraft] = useState('');
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const threadQuery = useQuery<DirectMessageItem[]>({
    queryKey: queryKeys.messages.thread(peer.id),
    enabled: Boolean(token && peer.id && !minimized),
    staleTime: 15_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<DirectMessageItem[]>(`/messages/${peer.id}?limit=25`, {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const messages = threadQuery.data ?? [];

  useEffect(() => {
    if (minimized) return;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, minimized, peer.id]);

  const sendMutation = useMutation({
    mutationFn: async (bodyText: string) => {
      const clientMessageId = generateClientMessageId();
      const res = await apiRequest<DirectMessageItem>(`/messages/${peer.id}`, {
        method: 'POST',
        token,
        lang,
        idempotencyKey: clientMessageId,
        body: { bodyText, clientMessageId },
      });
      return res.data;
    },
    onSuccess: (created) => {
      queryClient.setQueryData<DirectMessageItem[]>(
        queryKeys.messages.thread(peer.id),
        (prev) => mergeMessagesChronologically(prev ?? [], [created]),
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.conversations() });
    },
    onError: (err) => {
      if (err instanceof YamnaApiError) {
        onFeedback('error', `[${err.code}] ${err.localized(lang)}`);
      } else if (err instanceof Error) {
        onFeedback('error', err.message);
      }
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sendMutation.isPending) return;
    setDraft('');
    sendMutation.mutate(text);
  };

  const fullChatHref = tabToHref('messages', { peerId: peer.id });
  const peerProfileUrl = profileHref(peer.username);

  if (minimized) {
    return (
      <div className="ym-mini-chat-dock is-minimized" role="region" aria-label={ar ? `محادثة مصغّرة مع ${peer.fullName}` : `Mini chat with ${peer.fullName}`}>
        <button
          type="button"
          className="ym-mini-chat-pill"
          onClick={onToggleMinimize}
          aria-label={ar ? `استعادة المحادثة مع ${peer.fullName}` : `Restore chat with ${peer.fullName}`}
        >
          <Avatar name={peer.fullName} mediaId={peer.avatarMediaId} token={token} size="xs" online={online} />
          <span className="ym-mini-chat-pill-name" dir="auto">{peer.fullName}</span>
          <MessageCircleIcon size={15} />
        </button>
        <button
          type="button"
          className="ym-mini-chat-pill-close"
          onClick={onClose}
          aria-label={ar ? 'إغلاق المحادثة المصغّرة' : 'Close mini chat'}
        >
          <XIcon size={13} />
        </button>
      </div>
    );
  }

  return (
    <aside
      className="ym-mini-chat-dock"
      role="region"
      aria-label={ar ? `دردشة سريعة مع ${peer.fullName}` : `Quick chat with ${peer.fullName}`}
    >
      <header className="ym-mini-chat-head">
        <a
          href={peerProfileUrl}
          className="ym-mini-chat-peer"
          onClick={(e) => {
            if (!isPlainLeftClick(e)) return;
            e.preventDefault();
            onInspectProfile(peer.username);
          }}
        >
          <Avatar name={peer.fullName} mediaId={peer.avatarMediaId} token={token} size="sm" online={online} />
          <div className="ym-mini-chat-peer-copy">
            <strong dir="auto">{peer.fullName}</strong>
            <span>
              {online
                ? (ar ? 'متصل الآن' : 'Active now')
                : `@${peer.username}`}
            </span>
          </div>
        </a>

        <div className="ym-mini-chat-actions">
          <a
            href={fullChatHref}
            className="ym-mini-chat-icon-btn"
            title={ar ? 'فتح في صفحة الرسائل الكاملة' : 'Open in full Messages'}
            aria-label={ar ? 'فتح في صفحة الرسائل الكاملة' : 'Open in full Messages'}
            onClick={(e) => {
              if (!isPlainLeftClick(e)) return;
              e.preventDefault();
              onExpandFullChat(peer);
            }}
          >
            <PanelExpandIcon size={15} />
          </a>
          <button
            type="button"
            className="ym-mini-chat-icon-btn"
            title={ar ? 'تصغير' : 'Minimize'}
            aria-label={ar ? 'تصغير المحادثة' : 'Minimize chat'}
            onClick={onToggleMinimize}
          >
            <ChevronDownIcon size={16} />
          </button>
          <button
            type="button"
            className="ym-mini-chat-icon-btn"
            title={ar ? 'إغلاق' : 'Close'}
            aria-label={ar ? 'إغلاق المحادثة' : 'Close chat'}
            onClick={onClose}
          >
            <XIcon size={15} />
          </button>
        </div>
      </header>

      <div ref={scrollRef} className="ym-mini-chat-body">
        {threadQuery.isPending ? (
          <div className="ym-mini-chat-empty">
            {ar ? 'جاري تحميل الرسائل...' : 'Loading messages...'}
          </div>
        ) : messages.length === 0 ? (
          <div className="ym-mini-chat-empty">
            <Avatar name={peer.fullName} mediaId={peer.avatarMediaId} token={token} size="md" online={online} />
            <strong dir="auto">{peer.fullName}</strong>
            <span>{ar ? 'ابدأ محادثة سريعة ومباشرة.' : 'Say hello to start chatting.'}</span>
          </div>
        ) : (
          messages.slice(-20).map((m) => {
            const mine = m.senderUserId === currentUserId;
            return (
              <div key={m.id} className={`ym-mini-msg-row ${mine ? 'mine' : 'theirs'}`}>
                <div className={`ym-mini-msg-bubble ${mine ? 'mine' : 'theirs'}`}>
                  <span dir="auto">{summarizeMiniMessage(m, ar)}</span>
                  <span className="ym-mini-msg-time">{formatMessageClockTime(m.createdAt, lang)}</span>
                </div>
              </div>
            );
          })
        )}
      </div>

      <form className="ym-mini-chat-form" onSubmit={handleSubmit}>
        <input
          type="text"
          className="ym-mini-chat-input"
          dir={draft ? 'auto' : undefined}
          placeholder={ar ? 'اكتب رسالة سريعة...' : 'Write a quick message...'}
          aria-label={ar ? 'اكتب رسالة سريعة' : 'Write a quick message'}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button
          type="submit"
          className="ym-mini-chat-send"
          disabled={!draft.trim() || sendMutation.isPending}
          aria-label={ar ? 'إرسال' : 'Send'}
        >
          <SendIcon size={15} />
        </button>
      </form>
    </aside>
  );
}
