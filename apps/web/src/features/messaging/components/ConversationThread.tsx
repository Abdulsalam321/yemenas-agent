'use client';

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BanIcon,
  ChevronDownIcon,
  InfoIcon,
  LockIcon,
  MessageCircleIcon,
  MicIcon,
  MoreHorizontalIcon,
  PaperclipIcon,
  PhoneIcon,
  RefreshIcon,
  SendIcon,
  ShieldIcon,
  UserCheckIcon,
  VideoIcon,
} from '../../../components/Icons';
import { Avatar } from '../../../components/ui/Avatar';
import { Lang } from '../../../lib/i18n';
import { buildTimelineEntries } from '../messaging.utils';
import { DirectMessageItem, PeerMini, ThreadMeta } from '../types';
import { AttachmentActionSheet } from './AttachmentActionSheet';
import { CreateEventModal } from './CreateEventModal';
import { CreatePollModal } from './CreatePollModal';
import { MessageBubble } from './MessageBubble';
import { ShareContactModal } from './ShareContactModal';
import { ShareLocationModal } from './ShareLocationModal';
import { VoiceRecorderModal } from './VoiceRecorderModal';

interface ConversationThreadProps {
  lang: Lang;
  token: string;
  currentUserId: string;
  peer: PeerMini;
  messages: DirectMessageItem[];
  threadMeta: ThreadMeta | null;
  isLoading: boolean;
  isError: boolean;
  isLoadingOlder: boolean;
  isPeerOnline: boolean;
  isPeerTyping: boolean;
  isSending: boolean;
  isRespondingRequest: boolean;
  onBackMobile: () => void;
  onSend: (bodyText: string) => void;
  onRetryMessage: (msg: DirectMessageItem) => void;
  onDiscardFailedMessage: (msg: DirectMessageItem) => void;
  onLoadOlder: () => Promise<void>;
  onTypingChange: (isTyping: boolean) => void;
  onAcceptRequest: () => void;
  onRejectRequest: () => void;
  onRequestBlock: () => void;
  onInspectProfile?: (username: string) => void;
  onMarkVisibleRead: (lastIncomingMessageId: string) => void;
  onRetryLoadThread: () => void;
  onStartVoiceCall?: () => void;
  onStartVideoCall?: () => void;
  onSendMedia?: (file: File, kind: 'image' | 'video' | 'document') => void;
  onSendVoiceNote?: (blob: Blob, durationSeconds: number) => void;
  onSendContact?: (data: { fullName: string; phoneE164?: string; username?: string; bio?: string }) => void;
  onSendLocation?: (data: { label?: string; lat: number; lng: number }) => void;
  onCreatePoll?: (data: { question: string; options: string[]; allowsMultiple: boolean; isAnonymous: boolean }) => void;
  onVotePoll?: (pollId: string, optionIds: string[] | string) => void;
  onCreateEvent?: (data: { title: string; description?: string; startsAt: string; timezone: string; locationLabel?: string }) => void;
  onRsvpEvent?: (eventId: string, status: 'going' | 'maybe' | 'declined') => void;
}

const MAX_BODY_CHARS = 2000;
const NEAR_BOTTOM_PX = 140;
const NUMERIC_ID_RE = /^\d{1,19}$/;

export function ConversationThread({
  lang,
  token,
  currentUserId,
  peer,
  messages,
  threadMeta,
  isLoading,
  isError,
  isLoadingOlder,
  isPeerOnline,
  isPeerTyping,
  isSending,
  isRespondingRequest,
  onBackMobile,
  onSend,
  onRetryMessage,
  onDiscardFailedMessage,
  onLoadOlder,
  onTypingChange,
  onAcceptRequest,
  onRejectRequest,
  onRequestBlock,
  onInspectProfile,
  onMarkVisibleRead,
  onRetryLoadThread,
  onStartVoiceCall,
  onStartVideoCall,
  onSendMedia,
  onSendVoiceNote,
  onSendContact,
  onSendLocation,
  onCreatePoll,
  onVotePoll,
  onCreateEvent,
  onRsvpEvent,
}: ConversationThreadProps) {
  const ar = lang === 'ar';
  const [draft, setDraft] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [unseenBelowCount, setUnseenBelowCount] = useState(0);

  const [attachmentSheetOpen, setAttachmentSheetOpen] = useState(false);
  const [pollModalOpen, setPollModalOpen] = useState(false);
  const [eventModalOpen, setEventModalOpen] = useState(false);
  const [contactModalOpen, setContactModalOpen] = useState(false);
  const [locationModalOpen, setLocationModalOpen] = useState(false);
  const [voiceModalOpen, setVoiceModalOpen] = useState(false);
  const [isSubmittingModal, setIsSubmittingModal] = useState(false);

  const streamRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);
  const initialSnapDoneRef = useRef<string | null>(null);
  const prevLastMsgIdRef = useRef<string | null>(null);
  const prependAnchorRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);

  const viewerStatus = threadMeta?.viewerRequestStatus ?? 'accepted';
  const peerRequestState = threadMeta?.peerRequestState ?? 'accepted';
  const canSend = threadMeta ? threadMeta.canSend : true;
  const sendBlockedReason = threadMeta?.sendBlockedReason ?? null;
  const peerCanReceiveTyping = threadMeta ? threadMeta.peerCanReceiveTyping : true;
  const pendingCount = threadMeta?.pendingMessagesCount ?? 0;
  const pendingLimit = threadMeta?.pendingMessagesLimit ?? 3;
  const hasMoreOlder = Boolean(threadMeta?.hasMoreOlder && threadMeta?.beforeCursor);
  const isRecipientPendingRequest = viewerStatus === 'pending_request';
  const isSenderPendingRequest = viewerStatus === 'accepted' && peerRequestState === 'pending';
  const hideReadReceipts = viewerStatus !== 'accepted' || peerRequestState !== 'accepted';

  const timeline = useMemo(
    () => buildTimelineEntries(messages, currentUserId, lang),
    [messages, currentUserId, lang],
  );

  // Reset per-thread local UI state when switching peer
  useEffect(() => {
    setDraft('');
    setMenuOpen(false);
    setIsNearBottom(true);
    setUnseenBelowCount(0);
    initialSnapDoneRef.current = null;
    prevLastMsgIdRef.current = null;
    prependAnchorRef.current = null;
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  }, [peer.id]);

  // Close actions menu on outside click / Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = streamRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    setIsNearBottom(true);
    setUnseenBelowCount(0);
  }, []);

  // Preserve exact scroll offset after prepending older messages (`beforeId`)
  useLayoutEffect(() => {
    const el = streamRef.current;
    const anchor = prependAnchorRef.current;
    if (!el || !anchor) return;
    const delta = el.scrollHeight - anchor.scrollHeight;
    el.scrollTop = anchor.scrollTop + Math.max(0, delta);
    prependAnchorRef.current = null;
  }, [messages]);

  // Smart Auto-Scroll: initial snap to newest + smooth scroll on new incoming/outgoing messages
  useEffect(() => {
    if (isLoading) return;
    const el = streamRef.current;
    if (!el) return;

    const lastMsg = messages.length > 0 ? messages[messages.length - 1] : null;
    const lastId = lastMsg?.id ?? null;

    if (initialSnapDoneRef.current !== peer.id) {
      initialSnapDoneRef.current = peer.id;
      prevLastMsgIdRef.current = lastId;
      scrollToBottom('auto');
      return;
    }

    if (lastId && lastId !== prevLastMsgIdRef.current) {
      const isMine = lastMsg?.senderUserId === currentUserId;
      prevLastMsgIdRef.current = lastId;
      if (isMine || isNearBottom) {
        scrollToBottom('smooth');
      } else {
        setUnseenBelowCount((c) => c + 1);
      }
    }
  }, [messages, isLoading, peer.id, currentUserId, isNearBottom, scrollToBottom]);

  // Scroll smoothly when peer starts typing and user is near bottom
  useEffect(() => {
    if (isPeerTyping && isNearBottom) {
      scrollToBottom('smooth');
    }
  }, [isPeerTyping, isNearBottom, scrollToBottom]);

  // Trigger explicit Phase 2B read receipt when user views incoming messages in an accepted thread
  const tryMarkIncomingRead = useCallback(() => {
    if (isLoading || viewerStatus !== 'accepted') return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    if (!isNearBottom) return;

    let latestIncomingId: string | null = null;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.senderUserId !== currentUserId && NUMERIC_ID_RE.test(m.id)) {
        latestIncomingId = m.id;
        break;
      }
    }
    if (latestIncomingId) {
      onMarkVisibleRead(latestIncomingId);
    }
  }, [isLoading, viewerStatus, isNearBottom, messages, currentUserId, onMarkVisibleRead]);

  useEffect(() => {
    tryMarkIncomingRead();
  }, [tryMarkIncomingRead]);

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        tryMarkIncomingRead();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [tryMarkIncomingRead]);

  const handleStreamScroll = () => {
    const el = streamRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distanceFromBottom <= NEAR_BOTTOM_PX;
    setIsNearBottom(near);
    if (near && unseenBelowCount > 0) {
      setUnseenBelowCount(0);
    }
  };

  const handleLoadOlderClick = async () => {
    const el = streamRef.current;
    if (el) {
      prependAnchorRef.current = {
        scrollHeight: el.scrollHeight,
        scrollTop: el.scrollTop,
      };
    }
    await onLoadOlder();
  };

  const resizeTextarea = (ta: HTMLTextAreaElement) => {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 120)}px`;
  };

  const submitDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed || !canSend) return;
    onSend(trimmed);
    setDraft('');
    onTypingChange(false);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.focus();
    }
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter') return;
    const isDesktop = typeof window !== 'undefined' && window.innerWidth >= 768;
    if (isDesktop && !e.shiftKey) {
      e.preventDefault();
      submitDraft();
    }
  };

  const renderStatusText = () => {
    if (isPeerTyping) {
      return (
        <span className="ym-msg-head-status typing">
          {ar ? 'يكتب الآن...' : 'Typing...'}
        </span>
      );
    }
    if (isPeerOnline) {
      return (
        <span className="ym-msg-head-status online">
          <span className="ym-msg-status-dot" />
          {ar ? 'متصل الآن' : 'Active now'}
        </span>
      );
    }
    return <span className="ym-msg-head-status mono">@{peer.username}</span>;
  };

  const renderBlockedNotice = () => {
    if (sendBlockedReason === 'MESSAGING_FRIENDS_ONLY') {
      return {
        title: ar
          ? 'يستقبل هذا المستخدم الرسائل من الأصدقاء فقط'
          : 'This user only accepts messages from friends',
        sub: ar
          ? 'يمكنك قراءة الرسائل السابقة هنا، أو زيارة الملف الشخصي لإرسال طلب صداقة.'
          : 'You can still read previous messages here, or visit their profile to send a friend request.',
      };
    }
    if (sendBlockedReason === 'ACCOUNT_RESTRICTED') {
      return {
        title: ar ? 'حسابك مقيّد مؤقتًا عن إرسال الرسائل' : 'Your account is temporarily restricted from sending messages',
        sub: ar
          ? 'يمكنك تصفح محادثاتك السابقة فقط حتى ينتهي التقييد.'
          : 'You can still read your existing conversations while restricted.',
      };
    }
    if (sendBlockedReason === 'MESSAGE_REQUEST_PENDING_LIMIT') {
      return {
        title: ar
          ? `وصلت إلى الحد الأقصى (${pendingLimit} رسائل) قبل القبول`
          : `You reached the ${pendingLimit}-message limit before acceptance`,
        sub: ar
          ? `ستتمكن من إرسال المزيد فور قبول ${peer.fullName} لطلب المراسلة.`
          : `You can send more messages once ${peer.fullName} accepts your request.`,
      };
    }
    return {
      title: ar ? 'هذه المحادثة للقراءة فقط حاليًا' : 'This conversation is currently read-only',
      sub: ar ? 'لا يمكن إرسال رسائل جديدة في الوقت الحالي.' : 'New messages cannot be sent at this time.',
    };
  };

  const BackIcon = ar ? ArrowRightIcon : ArrowLeftIcon;

  return (
    <section
      className="ym-msg-thread"
      aria-label={ar ? `محادثة مع ${peer.fullName}` : `Chat with ${peer.fullName}`}
    >
      {/* 1. PINNED CHAT HEADER */}
      <header className="ym-msg-thread-head">
        <div className="ym-msg-head-start">
          <button
            type="button"
            className="ym-msg-back-btn"
            onClick={onBackMobile}
            aria-label={ar ? 'العودة إلى قائمة المحادثات' : 'Back to conversations'}
          >
            <BackIcon size={20} />
          </button>

          <button
            type="button"
            className="ym-msg-peer-identity"
            onClick={() => onInspectProfile?.(peer.username)}
            disabled={!onInspectProfile}
          >
            <Avatar
              name={peer.fullName}
              mediaId={peer.avatarMediaId}
              token={token}
              size="md"
              online={isPeerOnline}
            />
            <div className="ym-msg-head-titles">
              <div className="ym-msg-head-name">{peer.fullName}</div>
              {renderStatusText()}
            </div>
          </button>
        </div>

        <div className="ym-msg-head-actions" ref={menuRef}>
          {onStartVoiceCall && canSend && (
            <button
              type="button"
              className="ym-msg-icon-btn ym-call-action-btn"
              onClick={onStartVoiceCall}
              title={ar ? 'مكالمة صوتية' : 'Voice Call'}
              aria-label={ar ? 'مكالمة صوتية' : 'Voice Call'}
            >
              <PhoneIcon size={18} />
            </button>
          )}

          {onStartVideoCall && canSend && (
            <button
              type="button"
              className="ym-msg-icon-btn ym-call-action-btn"
              onClick={onStartVideoCall}
              title={ar ? 'مكالمة فيديو' : 'Video Call'}
              aria-label={ar ? 'مكالمة فيديو' : 'Video Call'}
            >
              <VideoIcon size={18} />
            </button>
          )}

          {onInspectProfile && (
            <button
              type="button"
              className="ym-msg-icon-btn"
              onClick={() => onInspectProfile(peer.username)}
              title={ar ? 'عرض الملف الشخصي' : 'View Profile'}
              aria-label={ar ? 'عرض الملف الشخصي' : 'View Profile'}
            >
              <InfoIcon size={18} />
            </button>
          )}
          <button
            type="button"
            className={`ym-msg-icon-btn ${menuOpen ? 'active' : ''}`}
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            title={ar ? 'خيارات المحادثة' : 'Conversation options'}
            aria-label={ar ? 'خيارات المحادثة' : 'Conversation options'}
          >
            <MoreHorizontalIcon size={19} />
          </button>

          {menuOpen && (
            <div className="ym-msg-head-menu" role="menu">
              {onInspectProfile && (
                <button
                  type="button"
                  role="menuitem"
                  className="ym-msg-menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onInspectProfile(peer.username);
                  }}
                >
                  <UserCheckIcon size={16} />
                  <span>{ar ? 'زيارة الملف الشخصي' : 'View Profile'}</span>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className="ym-msg-menu-item danger"
                onClick={() => {
                  setMenuOpen(false);
                  onRequestBlock();
                }}
              >
                <BanIcon size={16} />
                <span>{ar ? `حظر ${peer.fullName}` : `Block ${peer.fullName}`}</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Sender Pending-Request Status Ribbon (subtle & non-intrusive) */}
      {isSenderPendingRequest && canSend && (
        <div className="ym-msg-info-strip">
          <ShieldIcon size={15} />
          <span>
            {ar
              ? `طلب مراسلة قيد الانتظار (${pendingCount}/${pendingLimit}) — ستظهر حالة القراءة والكتابة بعد قبول ${peer.fullName}.`
              : `Message request pending (${pendingCount}/${pendingLimit}) — read receipts and typing appear after ${peer.fullName} accepts.`}
          </span>
        </div>
      )}

      {/* 2. SCROLLABLE MESSAGE STREAM */}
      <div className="ym-msg-stream-wrap">
        <div
          ref={streamRef}
          className="ym-msg-stream"
          onScroll={handleStreamScroll}
        >
          <div className="ym-msg-stream-inner">
            {/* Load Older History Button */}
            {hasMoreOlder && !isLoading && (
              <div className="ym-msg-older-wrap">
                <button
                  type="button"
                  className="ym-msg-older-btn"
                  disabled={isLoadingOlder}
                  onClick={() => void handleLoadOlderClick()}
                >
                  {isLoadingOlder
                    ? ar
                      ? 'جاري تحميل الرسائل الأقدم...'
                      : 'Loading older messages...'
                    : ar
                      ? 'تحميل رسائل أقدم'
                      : 'Load older messages'}
                </button>
              </div>
            )}

            {isLoading ? (
              <div className="ym-msg-thread-skeleton" aria-busy="true">
                <div className="ym-msg-skel-bubble theirs w-60" />
                <div className="ym-msg-skel-bubble mine w-45" />
                <div className="ym-msg-skel-bubble mine w-70" />
                <div className="ym-msg-skel-bubble theirs w-50" />
              </div>
            ) : isError ? (
              <div className="ym-msg-stream-empty">
                <p>{ar ? 'تعذّر تحميل رسائل هذه المحادثة.' : 'Could not load messages for this conversation.'}</p>
                <button type="button" className="btn btn-secondary" onClick={onRetryLoadThread}>
                  <RefreshIcon size={14} />
                  <span>{ar ? 'إعادة المحاولة' : 'Retry'}</span>
                </button>
              </div>
            ) : timeline.length === 0 ? (
              <div className="ym-msg-stream-empty intro">
                <Avatar
                  name={peer.fullName}
                  mediaId={peer.avatarMediaId}
                  token={token}
                  size="lg"
                  online={isPeerOnline}
                />
                <h3>{peer.fullName}</h3>
                <span className="mono">@{peer.username}</span>
                <p>
                  {ar
                    ? `ابدأ محادثتك الأولى مع ${peer.fullName} الآن.`
                    : `Start your first conversation with ${peer.fullName}.`}
                </p>
              </div>
            ) : (
              timeline.map((entry) => {
                if (entry.kind === 'date') {
                  return (
                    <div key={entry.key} className="ym-msg-date-sep" role="separator">
                      <span>{entry.label}</span>
                    </div>
                  );
                }

                return (
                  <MessageBubble
                    key={entry.key}
                    message={entry.message}
                    mine={entry.mine}
                    peer={peer}
                    token={token}
                    lang={lang}
                    isFirstInGroup={entry.isFirstInGroup}
                    isLastInGroup={entry.isLastInGroup}
                    showTime={entry.showTime}
                    hideReadReceipts={hideReadReceipts}
                    onRetry={onRetryMessage}
                    onDiscardFailed={onDiscardFailedMessage}
                    onVotePoll={onVotePoll}
                    onRsvpEvent={onRsvpEvent}
                  />
                );
              })
            )}

            {/* Animated Messenger-style Typing Bubble */}
            {isPeerTyping && (
              <div className="ym-msg-row theirs is-first is-last">
                <div className="ym-msg-avatar-slot">
                  <Avatar name={peer.fullName} mediaId={peer.avatarMediaId} token={token} size="xs" />
                </div>
                <div className="ym-msg-typing-bubble" aria-label={ar ? 'يكتب الآن' : 'Typing'}>
                  <span />
                  <span />
                  <span />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Floating "New Messages" / Jump-to-Bottom Pill */}
        {!isNearBottom && (
          <button
            type="button"
            className="ym-msg-scroll-down-btn"
            onClick={() => scrollToBottom('smooth')}
            aria-label={ar ? 'النزول إلى أحدث الرسائل' : 'Scroll to latest messages'}
          >
            <ChevronDownIcon size={16} />
            {unseenBelowCount > 0 && (
              <span>
                {ar
                  ? `رسائل جديدة (${unseenBelowCount})`
                  : `${unseenBelowCount} new`}
              </span>
            )}
          </button>
        )}
      </div>

      {/* 3. PINNED BOTTOM AREA: Message Request Gate OR Blocked Notice OR Auto-Growing Composer */}
      {isRecipientPendingRequest ? (
        <div className="ym-msg-request-gate">
          <div className="ym-msg-request-gate-copy">
            <strong>
              {ar
                ? `طلب مراسلة من ${peer.fullName}`
                : `Message request from ${peer.fullName}`}
            </strong>
            <p>
              {ar
                ? 'لن يعرف المرسل أنك قرأت رسائله ولن يتمكن من رؤية حالة الكتابة حتى تقبل الطلب.'
                : 'They will not know you read their messages until you accept this request.'}
            </p>
          </div>
          <div className="ym-msg-request-gate-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={isRespondingRequest}
              onClick={onAcceptRequest}
            >
              {ar ? 'قبول المراسلة' : 'Accept'}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={isRespondingRequest}
              onClick={onRejectRequest}
            >
              {ar ? 'رفض' : 'Decline'}
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={isRespondingRequest}
              onClick={onRequestBlock}
            >
              {ar ? 'حظر' : 'Block'}
            </button>
          </div>
        </div>
      ) : !canSend ? (
        <div className="ym-msg-readonly-bar">
          <LockIcon size={17} />
          <div className="ym-msg-readonly-text">
            <strong>{renderBlockedNotice().title}</strong>
            <span>{renderBlockedNotice().sub}</span>
          </div>
          {sendBlockedReason === 'MESSAGING_FRIENDS_ONLY' && onInspectProfile && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => onInspectProfile(peer.username)}
            >
              {ar ? 'الملف الشخصي' : 'Profile'}
            </button>
          )}
        </div>
      ) : (
        <div className="ym-msg-composer-wrap">
          {/* Attachment Action Popover */}
          <AttachmentActionSheet
            lang={lang}
            isOpen={attachmentSheetOpen}
            onClose={() => setAttachmentSheetOpen(false)}
            onSelectPhotoVideo={() => mediaInputRef.current?.click()}
            onSelectVoiceNote={() => setVoiceModalOpen(true)}
            onSelectDocument={() => docInputRef.current?.click()}
            onSelectContact={() => setContactModalOpen(true)}
            onSelectLocation={() => setLocationModalOpen(true)}
            onSelectPoll={() => setPollModalOpen(true)}
            onSelectEvent={() => setEventModalOpen(true)}
          />

          {/* Hidden File Inputs */}
          <input
            ref={mediaInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
            data-chat-media-input="true"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const isVideo =
                file.type.startsWith('video/') || /\.(mp4|webm)$/i.test(file.name);
              onSendMedia?.(file, isVideo ? 'video' : 'image');
              e.target.value = '';
            }}
          />
          <input
            ref={docInputRef}
            type="file"
            accept=".pdf,.docx,.xlsx,.pptx,.txt,.csv"
            data-chat-doc-input="true"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              onSendMedia?.(file, 'document');
              e.target.value = '';
            }}
          />

          <form
            className="ym-msg-composer"
            onSubmit={(e) => {
              e.preventDefault();
              submitDraft();
            }}
          >
            {/* Attachment Button */}
            <button
              type="button"
              className={`ym-msg-attach-btn ${attachmentSheetOpen ? 'active' : ''}`}
              onClick={() => setAttachmentSheetOpen((prev) => !prev)}
              title={ar ? 'إرفاق (صورة، فيديو، مستند، تصويت...)' : 'Attach'}
              aria-label={ar ? 'إرفاق' : 'Attach'}
            >
              <PaperclipIcon size={19} />
            </button>

            <div className="ym-msg-composer-box">
              <textarea
                ref={textareaRef}
                dir={draft ? 'auto' : undefined}
                rows={1}
                maxLength={MAX_BODY_CHARS}
                className="ym-msg-composer-input"
                placeholder={ar ? 'اكتب رسالتك...' : 'Write a message...'}
                aria-label={ar ? 'اكتب رسالتك' : 'Write a message'}
                value={draft}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setDraft(nextVal);
                  resizeTextarea(e.currentTarget);
                  if (peerCanReceiveTyping) {
                    onTypingChange(nextVal.trim().length > 0);
                  }
                }}
                onKeyDown={handleComposerKeyDown}
              />
              {draft.length >= 1650 && (
                <span
                  className={`ym-msg-char-counter ${draft.length >= 1950 ? 'near-max' : ''}`}
                >
                  {draft.length} / {MAX_BODY_CHARS}
                </span>
              )}
            </div>

            {/* Voice Note Button (when draft is empty) OR Send Button */}
            {onSendVoiceNote && !draft.trim() && (
              <button
                type="button"
                className="ym-msg-mic-btn"
                onClick={() => setVoiceModalOpen(true)}
                title={ar ? 'تسجيل ملاحظة صوتية' : 'Record voice note'}
                aria-label={ar ? 'تسجيل ملاحظة صوتية' : 'Record voice note'}
              >
                <MicIcon size={19} />
              </button>
            )}

            <button
              type="submit"
              className="ym-msg-send-btn"
              disabled={!draft.trim() || isSending}
              aria-label={ar ? 'إرسال الرسالة' : 'Send message'}
              title={ar ? 'إرسال (Enter)' : 'Send (Enter)'}
            >
              <SendIcon size={18} className="ym-msg-send-icon" />
            </button>
          </form>
        </div>
      )}

      {/* Interactive Modals */}
      <CreatePollModal
        lang={lang}
        isOpen={pollModalOpen}
        isSubmitting={isSubmittingModal}
        onClose={() => setPollModalOpen(false)}
        onSubmit={async (data) => {
          setIsSubmittingModal(true);
          try {
            await onCreatePoll?.(data);
            setPollModalOpen(false);
          } finally {
            setIsSubmittingModal(false);
          }
        }}
      />

      <CreateEventModal
        lang={lang}
        isOpen={eventModalOpen}
        isSubmitting={isSubmittingModal}
        onClose={() => setEventModalOpen(false)}
        onSubmit={async (data) => {
          setIsSubmittingModal(true);
          try {
            await onCreateEvent?.(data);
            setEventModalOpen(false);
          } finally {
            setIsSubmittingModal(false);
          }
        }}
      />

      <ShareContactModal
        lang={lang}
        isOpen={contactModalOpen}
        isSubmitting={isSubmittingModal}
        onClose={() => setContactModalOpen(false)}
        onSubmit={async (data) => {
          setIsSubmittingModal(true);
          try {
            await onSendContact?.(data);
            setContactModalOpen(false);
          } finally {
            setIsSubmittingModal(false);
          }
        }}
      />

      <ShareLocationModal
        lang={lang}
        isOpen={locationModalOpen}
        isSubmitting={isSubmittingModal}
        onClose={() => setLocationModalOpen(false)}
        onSubmit={async (data) => {
          setIsSubmittingModal(true);
          try {
            await onSendLocation?.(data);
            setLocationModalOpen(false);
          } finally {
            setIsSubmittingModal(false);
          }
        }}
      />

      <VoiceRecorderModal
        lang={lang}
        isOpen={voiceModalOpen}
        isSubmitting={isSubmittingModal}
        onClose={() => setVoiceModalOpen(false)}
        onSubmit={async (blob, duration) => {
          setIsSubmittingModal(true);
          try {
            await onSendVoiceNote?.(blob, duration);
            setVoiceModalOpen(false);
          } finally {
            setIsSubmittingModal(false);
          }
        }}
      />
    </section>
  );
}

/** Clean Desktop Empty Pane when no conversation is selected yet */
export function EmptyThreadPlaceholder({
  lang,
  onOpenNewChat,
}: {
  lang: Lang;
  onOpenNewChat: () => void;
}) {
  const ar = lang === 'ar';
  return (
    <section className="ym-msg-thread empty-stage" aria-label={ar ? 'منطقة المحادثة' : 'Chat Area'}>
      <div className="ym-msg-empty-hero">
        <div className="ym-msg-empty-circle">
          <MessageCircleIcon size={34} />
        </div>
        <h2>{ar ? 'رسائلك المباشرة على يمنا' : 'Your YAMNA Direct Messages'}</h2>
        <p>
          {ar
            ? 'اختر محادثة من القائمة لعرض الرسائل، أو ابدأ محادثة خاصة جديدة مع أصدقائك.'
            : 'Select a conversation from the list to view messages, or start a new private chat.'}
        </p>
        <button type="button" className="btn btn-primary" onClick={onOpenNewChat}>
          {ar ? 'بدء محادثة جديدة' : 'Start New Conversation'}
        </button>
      </div>
    </section>
  );
}
