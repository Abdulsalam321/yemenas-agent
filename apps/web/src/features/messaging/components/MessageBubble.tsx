'use client';

import { useQuery } from '@tanstack/react-query';
import React, { useRef, useState } from 'react';
import {
  AlertTriangleIcon,
  BarChartIcon,
  CalendarIcon,
  CheckDoubleIcon,
  CheckIcon,
  ClockIcon,
  DownloadIcon,
  FileTextIcon,
  MapPinIcon,
  PauseIcon,
  PhoneIcon,
  PlayIcon,
  ReelsIcon,
  RefreshIcon,
  TrashIcon,
  UserCheckIcon,
} from '../../../components/Icons';
import { Avatar } from '../../../components/ui/Avatar';
import type { ReelDto } from '../../../components/reels/types';
import { API_BASE_URL, apiRequest } from '../../../lib/api';
import { formatFullDateTime } from '../../../lib/format';
import { Lang } from '../../../lib/i18n';
import { invalidateMediaStreamUrl, useMediaBlobUrl, useMediaStreamUrl } from '../../../lib/media-cache';
import { formatMessageClockTime } from '../messaging.utils';
import { DirectMessageItem, MessageAttachmentItem, PeerMini } from '../types';

function ChatImageAttachment({ att, token }: { att: MessageAttachmentItem; token: string }) {
  const blobUrl = useMediaBlobUrl(att.mediaAssetId, token);
  if (!blobUrl) {
    return (
      <div className="ym-msg-att-image">
        <div className="ds-skel" style={{ width: 220, height: 165, borderRadius: 10 }} />
      </div>
    );
  }
  return (
    <div className="ym-msg-att-image" data-chat-att-image={att.mediaAssetId}>
      <a href={blobUrl} target="_blank" rel="noopener noreferrer" title={att.originalFilename || 'Image'}>
        <img
          src={blobUrl}
          alt={att.originalFilename || 'Image'}
          loading="lazy"
          className="ym-msg-image-content"
        />
      </a>
    </div>
  );
}

function ChatVideoAttachment({ att, token }: { att: MessageAttachmentItem; token: string }) {
  const [retrySeed, setRetrySeed] = useState(0);
  const streamUrl = useMediaStreamUrl(att.mediaAssetId, token, retrySeed);
  if (!streamUrl) {
    return (
      <div className="ym-msg-att-video">
        <div className="ds-skel" style={{ width: 240, height: 170, borderRadius: 10 }} />
      </div>
    );
  }
  return (
    <div className="ym-msg-att-video" data-chat-att-video={att.mediaAssetId}>
      <video
        src={streamUrl}
        controls
        playsInline
        preload="metadata"
        className="ym-msg-video-content"
        onError={() => {
          if (retrySeed === 0) {
            invalidateMediaStreamUrl(att.mediaAssetId);
            setRetrySeed(1);
          }
        }}
      />
    </div>
  );
}

function ChatVoiceAttachment({ att, token }: { att: MessageAttachmentItem; token: string }) {
  const [retrySeed, setRetrySeed] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const streamUrl = useMediaStreamUrl(att.mediaAssetId, token, retrySeed);

  const toggle = () => {
    if (!audioRef.current || !streamUrl) return;
    if (isPlaying) {
      audioRef.current.pause();
      setIsPlaying(false);
    } else {
      void audioRef.current.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false));
    }
  };

  return (
    <div className="ym-msg-voice-player" data-chat-att-voice={att.mediaAssetId}>
      <button
        type="button"
        className="ym-msg-voice-toggle"
        disabled={!streamUrl}
        onClick={toggle}
        aria-label={isPlaying ? 'Pause' : 'Play'}
      >
        {isPlaying ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
      </button>
      <div className="ym-msg-voice-waveform">
        <span /><span /><span /><span /><span /><span /><span /><span />
      </div>
      <span className="ym-msg-voice-duration ltr">
        {att.durationSeconds
          ? `${Math.floor(att.durationSeconds / 60)}:${(att.durationSeconds % 60).toString().padStart(2, '0')}`
          : '0:00'}
      </span>
      {streamUrl && (
        <audio
          ref={audioRef}
          src={streamUrl}
          onEnded={() => setIsPlaying(false)}
          onError={() => {
            if (retrySeed === 0) {
              invalidateMediaStreamUrl(att.mediaAssetId);
              setRetrySeed(1);
            }
          }}
          className="hidden"
        />
      )}
    </div>
  );
}

function ChatDocumentAttachment({ att, token, ar }: { att: MessageAttachmentItem; token: string; ar: boolean }) {
  const [downloading, setDownloading] = useState(false);

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const res = await fetch(`${API_BASE_URL}/media/${encodeURIComponent(att.mediaAssetId)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      try {
        const a = document.createElement('a');
        a.href = objUrl;
        a.download = att.originalFilename || `document_${att.mediaAssetId}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(objUrl), 15_000);
      }
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="ym-msg-att-doc" data-chat-att-doc={att.mediaAssetId}>
      <span className="ym-msg-doc-icon">
        <FileTextIcon size={20} />
      </span>
      <div className="ym-msg-doc-info">
        <span className="ym-msg-doc-name" dir="auto">{att.originalFilename || (ar ? 'مستند' : 'Document')}</span>
        <span className="ym-msg-doc-size ltr">
          {Math.max(1, Math.round(att.fileSizeBytes / 1024))} KB
        </span>
      </div>
      <button
        type="button"
        className="ym-msg-doc-download"
        disabled={downloading}
        onClick={() => void handleDownload()}
        title={ar ? 'تنزيل الملف' : 'Download File'}
        aria-label={ar ? 'تنزيل الملف' : 'Download File'}
      >
        <DownloadIcon size={16} />
      </button>
    </div>
  );
}

function extractSharedReelId(text?: string | null): string | null {
  if (!text) return null;
  const m = text.match(/\/reels\/(\d{1,19})(?:\b|[/?#])/);
  return m ? m[1] : null;
}

function SharedReelChatCard({
  reelId,
  token,
  lang,
}: {
  reelId: string;
  token: string;
  lang: Lang;
}) {
  const ar = lang === 'ar';
  const [retrySeed, setRetrySeed] = useState(0);
  const reelQuery = useQuery<ReelDto>({
    queryKey: ['reels', 'chat-embed', reelId],
    enabled: Boolean(token && reelId),
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<ReelDto>(`/reels/${encodeURIComponent(reelId)}`, {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const reel = reelQuery.data ?? null;
  const streamUrl = useMediaStreamUrl(reel?.videoMediaId ?? null, token, retrySeed);

  if (reelQuery.isPending) {
    return (
      <div className="ym-msg-reel-card">
        <div className="ds-skel" style={{ width: '100%', height: 190, borderRadius: 10 }} />
      </div>
    );
  }
  if (!reel) return null;

  return (
    <div className="ym-msg-reel-card" data-chat-shared-reel={reel.id}>
      <div className="ym-msg-reel-head">
        <ReelsIcon size={14} />
        <strong dir="auto">{reel.author.fullName}</strong>
        <span className="mono" style={{ opacity: 0.78, fontSize: '0.72rem' }}>@{reel.author.username}</span>
      </div>
      {streamUrl ? (
        <video
          controls
          playsInline
          preload="metadata"
          src={streamUrl}
          className="ym-msg-reel-video"
          onError={() => {
            if (retrySeed === 0) {
              invalidateMediaStreamUrl(reel.videoMediaId);
              setRetrySeed(1);
            }
          }}
        />
      ) : (
        <div className="ds-skel" style={{ width: '100%', height: 180, borderRadius: 8 }} />
      )}
      {reel.caption && (
        <p className="ym-msg-reel-caption" dir="auto">
          {reel.caption}
        </p>
      )}
      <a href={`/reels/${encodeURIComponent(reel.id)}`} className="ym-msg-reel-open-link">
        {ar ? 'فتح الفيديو في الريلز' : 'Open full Reel'}
      </a>
    </div>
  );
}

interface MessageBubbleProps {
  message: DirectMessageItem;
  mine: boolean;
  peer: PeerMini;
  token: string;
  lang: Lang;
  isFirstInGroup: boolean;
  isLastInGroup: boolean;
  showTime: boolean;
  hideReadReceipts: boolean;
  onRetry?: (msg: DirectMessageItem) => void;
  onDiscardFailed?: (msg: DirectMessageItem) => void;
  onVotePoll?: (pollId: string, optionIds: string[] | string) => void;
  onRsvpEvent?: (eventId: string, status: 'going' | 'maybe' | 'declined') => void;
}

export function MessageBubble({
  message,
  mine,
  peer,
  token,
  lang,
  isFirstInGroup,
  isLastInGroup,
  showTime,
  hideReadReceipts,
  onRetry,
  onDiscardFailed,
  onVotePoll,
  onRsvpEvent,
}: MessageBubbleProps) {
  const ar = lang === 'ar';
  const isSending = message.localStatus === 'sending';
  const isFailed = message.localStatus === 'failed';
  const isRead =
    !hideReadReceipts &&
    !isSending &&
    !isFailed &&
    (Boolean(message.readAt) || message.deliveryStatus === 'read');
  const isDelivered =
    !hideReadReceipts && !isSending && !isFailed && !isRead && message.deliveryStatus === 'delivered';

  const clusterClass = [
    isFirstInGroup ? 'is-first' : 'is-cont',
    isLastInGroup ? 'is-last' : 'has-next',
  ].join(' ');

  const payload = message.structuredPayload as Record<string, any> | undefined;

  return (
    <div
      className={`ym-msg-row ${mine ? 'mine' : 'theirs'} ${clusterClass}`}
      data-msg-id={message.id}
    >
      {/* Compact peer avatar shown only on the last bubble of an incoming consecutive cluster */}
      {!mine && (
        <div className="ym-msg-avatar-slot" aria-hidden={!isLastInGroup}>
          {isLastInGroup && (
            <Avatar
              name={peer.fullName}
              mediaId={peer.avatarMediaId}
              token={token}
              size="xs"
            />
          )}
        </div>
      )}

      <div className="ym-msg-bubble-col">
        <div
          className={`ym-msg-bubble ${mine ? 'mine' : 'theirs'} ${clusterClass} ${isSending ? 'is-sending' : ''} ${isFailed ? 'is-failed' : ''}`}
          title={formatFullDateTime(message.createdAt, lang)}
        >
          {/* 1. AUTHENTICATED MEDIA ATTACHMENTS (Images, Videos, Voice Notes, Documents) */}
          {message.attachments && message.attachments.length > 0 && (
            <div className="ym-msg-attachments-wrap">
              {message.attachments.map((att) => {
                if (att.attachmentKind === 'image') {
                  return <ChatImageAttachment key={att.id} att={att} token={token} />;
                }
                if (att.attachmentKind === 'video') {
                  return <ChatVideoAttachment key={att.id} att={att} token={token} />;
                }
                if (att.attachmentKind === 'voice') {
                  return <ChatVoiceAttachment key={att.id} att={att} token={token} />;
                }
                return <ChatDocumentAttachment key={att.id} att={att} token={token} ar={ar} />;
              })}
            </div>
          )}

          {/* 2. CONTACT CARD */}
          {message.messageType === 'contact' && (() => {
            const contact = payload?.contact ?? (payload?.displayName || payload?.fullName ? payload : null);
            if (!contact) return null;
            return (
              <div className="ym-msg-card-contact">
                <div className="ym-msg-contact-avatar">
                  <UserCheckIcon size={22} />
                </div>
                <div className="ym-msg-contact-details">
                  <strong className="ym-msg-contact-name" dir="auto">{contact.displayName || contact.fullName}</strong>
                  {contact.phoneE164 && (
                    <span className="ym-msg-contact-phone ltr">{contact.phoneE164}</span>
                  )}
                  {contact.username && (
                    <span className="ym-msg-contact-handle">@{contact.username}</span>
                  )}
                </div>
                {contact.phoneE164 && (
                  <button
                    type="button"
                    className="btn btn-secondary ym-msg-contact-action"
                    onClick={() => {
                      void navigator.clipboard?.writeText(contact.phoneE164);
                    }}
                  >
                    {ar ? 'نسخ الرقم' : 'Copy'}
                  </button>
                )}
              </div>
            );
          })()}

          {/* 3. LOCATION CARD */}
          {message.messageType === 'location' && (() => {
            const loc = payload?.location ?? (typeof payload?.lat === 'number' && typeof payload?.lng === 'number' ? payload : null);
            if (!loc) return null;
            return (
              <div className="ym-msg-card-location">
                <div className="ym-msg-loc-header">
                  <MapPinIcon size={18} className="ym-msg-loc-icon" />
                  <strong dir="auto">{loc.label || (ar ? 'موقع جغرافي مشترك' : 'Shared Location')}</strong>
                </div>
                <div className="ym-msg-loc-coords ltr">
                  {Number(loc.lat).toFixed(5)}, {Number(loc.lng).toFixed(5)}
                </div>
                <a
                  href={`https://www.openstreetmap.org/?mlat=${loc.lat}&mlon=${loc.lng}#map=16/${loc.lat}/${loc.lng}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-secondary ym-msg-loc-link"
                >
                  {ar ? 'فتح في الخريطة' : 'Open in Map'}
                </a>
              </div>
            );
          })()}

          {/* 4. INTERACTIVE POLL CARD */}
          {(message.messageType === 'poll' || message.poll || payload?.poll) && (() => {
            const poll = message.poll || payload?.poll || {
              id: '',
              question: message.bodyText || '',
              allowsMultiple: false,
              isAnonymous: false,
              isClosed: false,
              totalVotes: 0,
              options: [],
            };
            const total = poll.totalVotes || 0;
            const hasVotedAny = poll.options?.some((o: any) => o.isVotedByMe);

            const handleVoteOption = (opt: any) => {
              if (poll.isClosed || !poll.id) return;
              let nextIds: string[];
              const isSelected = Boolean(opt.isVotedByMe);
              if (poll.allowsMultiple) {
                const current = (poll.options || [])
                  .filter((o: any) => o.isVotedByMe)
                  .map((o: any) => String(o.id));
                if (isSelected) {
                  nextIds = current.filter((id: string) => id !== String(opt.id));
                } else {
                  nextIds = [...current, String(opt.id)];
                }
              } else {
                nextIds = isSelected ? [] : [String(opt.id)];
              }
              onVotePoll?.(poll.id, nextIds);
            };

            return (
              <div className="ym-msg-card-poll">
                {/* Poll Header & Badges */}
                <div className="ym-msg-poll-top-meta">
                  <div className="ym-msg-poll-type-badge">
                    <BarChartIcon size={14} />
                    <span>{ar ? 'استطلاع رأي' : 'Poll'}</span>
                  </div>
                  <span className="ym-msg-poll-dot">•</span>
                  <span className="ym-msg-poll-sub-badge">
                    {poll.isAnonymous
                      ? (ar ? 'تصويت سري' : 'Anonymous')
                      : (ar ? 'تصويت علني' : 'Public')}
                  </span>
                  <span className="ym-msg-poll-dot">•</span>
                  <span className="ym-msg-poll-sub-badge">
                    {poll.allowsMultiple
                      ? (ar ? 'اختيارات متعددة' : 'Multiple choices')
                      : (ar ? 'اختيار واحد' : 'Single choice')}
                  </span>
                </div>

                {/* Poll Question */}
                <h4 className="ym-msg-poll-question" dir="auto">{poll.question}</h4>

                {/* Options List */}
                <div className="ym-msg-poll-options">
                  {poll.options && poll.options.length > 0 ? (
                    poll.options.map((opt: any) => {
                      const vCount = Number(opt.voteCount || 0);
                      const pct = total > 0 ? Math.round((vCount / total) * 100) : 0;
                      const isVoted = Boolean(opt.isVotedByMe);

                      return (
                        <button
                          key={opt.id}
                          type="button"
                          className={`ym-msg-poll-opt-btn ${isVoted ? 'voted' : ''}`}
                          onClick={() => handleVoteOption(opt)}
                          disabled={poll.isClosed || !poll.id}
                          title={poll.isClosed ? (ar ? 'الاستطلاع مغلق' : 'Poll is closed') : undefined}
                        >
                          {/* Animated Progress Bar */}
                          <div
                            className="ym-msg-poll-opt-fill"
                            style={{ width: `${pct}%` }}
                          />

                          {/* Leading Selection Indicator */}
                          <div className="ym-msg-poll-opt-lead">
                            <span
                              className={`ym-poll-marker ${poll.allowsMultiple ? 'square' : 'circle'} ${isVoted ? 'checked' : ''}`}
                            >
                              {isVoted && <span className="ym-poll-check-mark">✓</span>}
                            </span>
                            <span className="ym-msg-poll-opt-text" dir="auto">{opt.optionText}</span>
                          </div>

                          {/* Trailing Percentage & Vote Count */}
                          <div className="ym-msg-poll-opt-trailing">
                            {hasVotedAny && (
                              <span className="ym-msg-poll-opt-count ltr">
                                ({vCount})
                              </span>
                            )}
                            <span className="ym-msg-poll-opt-pct ltr">{pct}%</span>
                          </div>
                        </button>
                      );
                    })
                  ) : (
                    <div className="ym-msg-poll-empty-hint">
                      {ar ? 'جاري تحميل خيارات الاستطلاع...' : 'Loading options...'}
                    </div>
                  )}
                </div>

                {/* Poll Footer */}
                <div className="ym-msg-poll-foot">
                  <div className="ym-msg-poll-total">
                    <span>
                      {ar
                        ? total === 1
                          ? 'صوت واحد'
                          : total === 2
                            ? 'صوتان'
                            : total > 2 && total < 11
                              ? `${total} أصوات`
                              : `${total} صوت`
                        : `${total} ${total === 1 ? 'vote' : 'votes'}`}
                    </span>
                    {hasVotedAny && (
                      <span className="ym-poll-voted-pill">
                        {ar ? 'تم التصويت' : 'Voted'}
                      </span>
                    )}
                  </div>
                  {poll.isClosed && (
                    <span className="ym-poll-closed-badge">
                      {ar ? 'مغلق' : 'Closed'}
                    </span>
                  )}
                </div>
              </div>
            );
          })()}

          {/* 5. CHAT EVENT CARD */}
          {message.messageType === 'event' && (message.chatEvent || payload?.chatEvent) && (() => {
            const ev = message.chatEvent || payload?.chatEvent;
            return (
              <div className="ym-msg-card-event">
                <div className="ym-msg-event-head">
                  <CalendarIcon size={18} />
                  <strong>{ev.title}</strong>
                </div>
                <div className="ym-msg-event-time">
                  <span>{new Date(ev.startsAt).toLocaleString(lang === 'ar' ? 'ar-YE' : 'en-US')}</span>
                  {ev.locationLabel && <span className="ym-msg-event-loc">📍 {ev.locationLabel}</span>}
                </div>
                <div className="ym-msg-event-rsvp-row">
                  <button
                    type="button"
                    className={`ym-msg-rsvp-btn ${ev.myRsvp === 'going' ? 'active' : ''}`}
                    onClick={() => onRsvpEvent?.(ev.id, 'going')}
                  >
                    {ar ? 'سأحضر' : 'Going'}
                  </button>
                  <button
                    type="button"
                    className={`ym-msg-rsvp-btn ${ev.myRsvp === 'maybe' ? 'active' : ''}`}
                    onClick={() => onRsvpEvent?.(ev.id, 'maybe')}
                  >
                    {ar ? 'ربما' : 'Maybe'}
                  </button>
                  <button
                    type="button"
                    className={`ym-msg-rsvp-btn ${ev.myRsvp === 'declined' ? 'active' : ''}`}
                    onClick={() => onRsvpEvent?.(ev.id, 'declined')}
                  >
                    {ar ? 'معتذر' : 'Decline'}
                  </button>
                </div>
              </div>
            );
          })()}

          {/* 6. CALL SUMMARY CARD */}
          {message.messageType === 'call_summary' && (
            <div className="ym-msg-card-call">
              <PhoneIcon size={18} />
              <div className="ym-msg-call-info">
                <strong>
                  {payload?.callType === 'video'
                    ? ar ? 'مكالمة فيديو' : 'Video Call'
                    : ar ? 'مكالمة صوتية' : 'Voice Call'}
                </strong>
                {payload?.durationSeconds ? (
                  <span className="ltr">
                    {Math.floor(payload.durationSeconds / 60)}:
                    {(payload.durationSeconds % 60).toString().padStart(2, '0')}
                  </span>
                ) : (
                  <span>{ar ? 'مكالمة لم يُرد عليها' : 'Missed Call'}</span>
                )}
              </div>
            </div>
          )}

          {/* 7. SHARED REEL FULL VIDEO EMBED + STANDARD BODY TEXT */}
          {message.bodyText && !['poll', 'event', 'contact', 'location', 'call_summary'].includes(message.messageType || '') && (() => {
            const hasAtts = Boolean(message.attachments && message.attachments.length > 0);
            const trimmed = message.bodyText.trim();
            const isAutoAttLabel =
              hasAtts &&
              (trimmed === '📷 صورة' ||
                trimmed === '📷 Photo' ||
                trimmed === '🎬 فيديو' ||
                trimmed === '🎬 Video' ||
                trimmed === '🎤 ملاحظة صوتية' ||
                trimmed === '🎤 Voice note' ||
                trimmed.startsWith('📄 '));
            if (isAutoAttLabel) return null;
            const sharedReelId = extractSharedReelId(message.bodyText);
            return (
              <>
                {sharedReelId && <SharedReelChatCard reelId={sharedReelId} token={token} lang={lang} />}
                <div className="ym-msg-text" dir="auto">{message.bodyText}</div>
              </>
            );
          })()}

          {showTime && (
            <div className="ym-msg-meta">
              <span className="ym-msg-clock">
                {isSending
                  ? ar
                    ? 'جاري الإرسال...'
                    : 'Sending...'
                  : formatMessageClockTime(message.createdAt, lang)}
              </span>

              {mine && !isFailed && (
                <span
                  className={`ym-msg-receipt ${isRead ? 'is-read' : ''}`}
                  aria-label={
                    isSending
                      ? ar
                        ? 'جاري الإرسال'
                        : 'Sending'
                      : isRead
                        ? ar
                          ? 'تمت القراءة'
                          : 'Read'
                        : isDelivered
                          ? ar
                            ? 'تم التسليم'
                            : 'Delivered'
                          : ar
                            ? 'تم الإرسال'
                            : 'Sent'
                  }
                  title={
                    isSending
                      ? ar
                        ? 'جاري الإرسال'
                        : 'Sending'
                      : isRead
                        ? message.readAt
                          ? `${ar ? 'قُرئت' : 'Read'} ${formatFullDateTime(message.readAt, lang)}`
                          : ar
                            ? 'تمت القراءة'
                            : 'Read'
                        : isDelivered
                          ? ar
                            ? 'تم التسليم'
                            : 'Delivered'
                          : ar
                            ? 'تم الإرسال'
                            : 'Sent'
                  }
                >
                  {isSending ? (
                    <ClockIcon size={12} />
                  ) : isRead || isDelivered ? (
                    <CheckDoubleIcon size={14} />
                  ) : (
                    <CheckIcon size={13} />
                  )}
                </span>
              )}
            </div>
          )}
        </div>

        {isFailed && (
          <div className="ym-msg-failed-bar" role="alert">
            <AlertTriangleIcon size={13} />
            <span>{message.localError || (ar ? 'تعذّر إرسال الرسالة' : 'Failed to send')}</span>
            {onRetry && (
              <button
                type="button"
                className="ym-msg-failed-action"
                onClick={() => onRetry(message)}
              >
                <RefreshIcon size={12} />
                <span>{ar ? 'إعادة المحاولة' : 'Retry'}</span>
              </button>
            )}
            {onDiscardFailed && (
              <button
                type="button"
                className="ym-msg-failed-action danger"
                onClick={() => onDiscardFailed(message)}
                aria-label={ar ? 'حذف' : 'Discard'}
              >
                <TrashIcon size={12} />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
