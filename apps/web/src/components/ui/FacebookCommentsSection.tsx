'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { formatCompactCount, formatFullDateTime, formatRelativeTime } from '../../lib/format';
import type { Lang } from '../../lib/i18n';
import { isPlainLeftClick, profileHref } from '../../lib/routes';
import { useReportContent } from '../../features/reports/ReportProvider';
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  EditIcon,
  FileTextIcon,
  MoreHorizontalIcon,
  SendIcon,
  SmileIcon,
  TrashIcon,
  XIcon,
} from '../Icons';
import { Avatar } from './Avatar';
import type { CommentItemDto } from './PostCard';
import { REACTION_META, ReactionType } from './ReactionBar';

export type CommentSortMode = 'relevant' | 'newest' | 'all';

export interface CommentCurrentUserMini {
  id: string;
  fullName: string;
  username: string;
  avatarMediaId?: string | null;
}

export interface FacebookCommentsSectionProps {
  postId: string;
  postAuthorId: string;
  commentsCount: number;
  comments: CommentItemDto[];
  commentsOpen: boolean;
  lang: Lang;
  token: string;
  currentUser?: CommentCurrentUserMini | null;
  busy?: boolean;
  loading?: boolean;
  allowCompose?: boolean;
  compactLayout?: boolean;
  reportTargetType?: 'comment' | 'reel_comment';
  composerPlaceholder?: string;
  onToggleComments: (postId: string) => void;
  onInspectAuthor?: (username: string) => void;
  onAddComment: (postId: string, text: string, parentCommentId?: string) => Promise<void>;
  onEditComment?: (postId: string, commentId: string, text: string) => Promise<void>;
  onDeleteComment: (postId: string, commentId: string) => void;
  onReactComment: (postId: string, commentId: string, reactionType?: ReactionType) => void;
}

const REACTION_ORDER: ReactionType[] = ['like', 'love', 'haha', 'wow', 'sad', 'angry'];
const QUICK_EMOJIS = ['😊', '❤️', '🔥', '👏', '😂', '😮', '🙏', '👍', '🎉', '🇾🇪'];

const REACTION_ACTION_COLORS: Record<ReactionType, string> = {
  like: '#1877F2',
  love: '#E11D48',
  haha: '#D97706',
  wow: '#D97706',
  sad: '#D97706',
  angry: '#DC2626',
};

function getTopReactionEmojis(comment: CommentItemDto): string[] {
  const bd = comment.reactionBreakdown;
  if (bd) {
    const ranked = REACTION_ORDER.filter((t) => (bd[t] ?? 0) > 0)
      .sort((a, b) => (bd[b] ?? 0) - (bd[a] ?? 0))
      .slice(0, 3);
    if (ranked.length > 0) return ranked.map((t) => REACTION_META[t].emoji);
  }
  if (comment.viewerReaction) return [REACTION_META[comment.viewerReaction].emoji];
  return [REACTION_META.like.emoji];
}

function formatRepliesToggleLabel(count: number, ar: boolean): string {
  if (ar) {
    if (count === 1) return 'عرض رد واحد';
    if (count === 2) return 'عرض الردين (2)';
    if (count <= 10) return `عرض جميع الردود (${count})`;
    return `عرض جميع الردود (${count})`;
  }
  return count === 1 ? 'View 1 reply' : `View all ${count} replies`;
}

/**
 * Highlights a leading @Mention (e.g. `@خالد محمد ...` or `@مدير النظام الأعلى ...`)
 * cleanly just like Facebook's bold reply mentions.
 */
function renderCommentTextWithMention(
  text: string,
  knownNames: string[],
): React.ReactNode {
  if (!text.startsWith('@')) return text;

  // Match against known thread participant names first (handles multi-word Arabic names cleanly!)
  for (const name of knownNames) {
    const prefix = `@${name}`;
    if (text.startsWith(prefix) && (text.length === prefix.length || /\s/.test(text[prefix.length]))) {
      return (
        <>
          <span className="ym-cmt-mention">{prefix}</span>
          {text.slice(prefix.length)}
        </>
      );
    }
  }

  // Fallback: highlight single-token @username mention
  const match = text.match(/^(@[^\s]+)(\s[\s\S]*)?$/);
  if (match) {
    return (
      <>
        <span className="ym-cmt-mention">{match[1]}</span>
        {match[2] ?? ''}
      </>
    );
  }
  return text;
}

interface CommentComposerPillProps {
  placeholder: string;
  avatarName: string;
  avatarMediaId?: string | null;
  token: string;
  lang: Lang;
  size: 'main' | 'reply';
  busy?: boolean;
  autoFocus?: boolean;
  initialValue?: string;
  replyToName?: string | null;
  onCancel?: () => void;
  onSubmit: (text: string) => Promise<void>;
}

function CommentComposerPill({
  placeholder,
  avatarName,
  avatarMediaId,
  token,
  lang,
  size,
  busy = false,
  autoFocus = false,
  initialValue = '',
  replyToName = null,
  onCancel,
  onSubmit,
}: CommentComposerPillProps) {
  const ar = lang === 'ar';
  const [value, setValue] = useState(initialValue);
  const [submitting, setSubmitting] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const emojiWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setValue(initialValue);
    if (autoFocus && textareaRef.current) {
      textareaRef.current.focus();
      const len = initialValue.length;
      textareaRef.current.setSelectionRange(len, len);
    }
  }, [initialValue, autoFocus]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [value]);

  useEffect(() => {
    if (!emojiOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (emojiWrapRef.current && !emojiWrapRef.current.contains(e.target as Node)) {
        setEmojiOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEmojiOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [emojiOpen]);

  const doSend = async () => {
    const trimmed = value.trim();
    if (!trimmed || busy || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(trimmed);
      setValue('');
      setEmojiOpen(false);
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
    } finally {
      setSubmitting(false);
    }
  };

  const insertEmoji = (emoji: string) => {
    setValue((prev) => `${prev}${emoji}`);
    setEmojiOpen(false);
    textareaRef.current?.focus();
  };

  return (
    <div className={`ym-cmt-composer ${size === 'reply' ? 'is-reply' : ''}`}>
      <Avatar
        name={avatarName}
        mediaId={avatarMediaId}
        token={token}
        size={size === 'reply' ? 'xs' : 'sm'}
      />
      <div className="ym-cmt-composer-box">
        {replyToName && (
          <div className="ym-cmt-reply-tag">
            <span>{ar ? `ردًا على ${replyToName}` : `Replying to ${replyToName}`}</span>
            {onCancel && (
              <button
                type="button"
                className="ym-cmt-reply-tag-close"
                aria-label={ar ? 'إلغاء الرد' : 'Cancel reply'}
                onClick={onCancel}
              >
                <XIcon size={12} />
              </button>
            )}
          </div>
        )}
        <div className="ym-cmt-composer-inner">
          <textarea
            ref={textareaRef}
            rows={1}
            className="ym-cmt-textarea"
            dir={value ? 'auto' : undefined}
            placeholder={placeholder}
            value={value}
            disabled={busy || submitting}
            data-comment-composer={size}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void doSend();
              } else if (e.key === 'Escape' && onCancel) {
                e.preventDefault();
                onCancel();
              }
            }}
          />

          <div className="ym-cmt-composer-tools">
            <div className="fb-popover-anchor" ref={emojiWrapRef}>
              <button
                type="button"
                className="ym-cmt-tool-btn"
                aria-label={ar ? 'إضافة رمز تعبيري' : 'Insert emoji'}
                aria-expanded={emojiOpen}
                onClick={() => setEmojiOpen((v) => !v)}
              >
                <SmileIcon size={16} />
              </button>
              {emojiOpen && (
                <div className="ym-cmt-emoji-popover" role="menu">
                  {QUICK_EMOJIS.map((em) => (
                    <button
                      key={em}
                      type="button"
                      className="ym-cmt-emoji-btn"
                      onClick={() => insertEmoji(em)}
                    >
                      {em}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              className={`ym-cmt-send-btn ${value.trim() ? 'is-ready' : ''}`}
              disabled={busy || submitting || !value.trim()}
              aria-label={ar ? 'إرسال' : 'Send'}
              onClick={() => void doSend()}
            >
              <SendIcon size={15} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface CommentNodeItemProps {
  comment: CommentItemDto;
  postId: string;
  postAuthorId: string;
  isReply?: boolean;
  knownNames: string[];
  lang: Lang;
  token: string;
  currentUserId: string | null;
  reportTargetType?: 'comment' | 'reel_comment';
  busy?: boolean;
  onInspectAuthor?: (username: string) => void;
  onReply: (comment: CommentItemDto) => void;
  onReact: (commentId: string, type: ReactionType) => void;
  onEdit?: (commentId: string, nextText: string) => Promise<void>;
  onDelete: (commentId: string) => void;
}

function CommentNodeItem({
  comment,
  postAuthorId,
  isReply = false,
  knownNames,
  lang,
  token,
  currentUserId,
  reportTargetType = 'comment',
  busy = false,
  onInspectAuthor,
  onReply,
  onReact,
  onEdit,
  onDelete,
}: CommentNodeItemProps) {
  const ar = lang === 'ar';
  const { openReport } = useReportContent();

  const [menuOpen, setMenuOpen] = useState(false);
  const [trayOpen, setTrayOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(comment.commentText);
  const [savingEdit, setSavingEdit] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const closeTrayTimer = useRef<number | null>(null);
  const holdTrayTimer = useRef<number | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    return () => {
      if (closeTrayTimer.current) window.clearTimeout(closeTrayTimer.current);
      if (holdTrayTimer.current) window.clearTimeout(holdTrayTimer.current);
    };
  }, []);

  const openTray = () => {
    if (closeTrayTimer.current) window.clearTimeout(closeTrayTimer.current);
    setTrayOpen(true);
  };

  const scheduleCloseTray = () => {
    if (closeTrayTimer.current) window.clearTimeout(closeTrayTimer.current);
    closeTrayTimer.current = window.setTimeout(() => setTrayOpen(false), 200);
  };

  const isPostAuthor = comment.author.id === postAuthorId;
  const canEdit = Boolean((comment.canEdit ?? (currentUserId && comment.author.id === currentUserId)) && onEdit);
  const canReport = Boolean(currentUserId && comment.author.id !== currentUserId);
  const hasMenu = canEdit || comment.canDelete || canReport || true; // Copy text always available

  const lines = comment.commentText.split('\n');
  const shouldTruncate = !expanded && (comment.commentText.length > 260 || lines.length > 4);
  const displayText = shouldTruncate
    ? `${(lines.length > 4 ? lines.slice(0, 4).join('\n') : comment.commentText.slice(0, 260).trimEnd())}…`
    : comment.commentText;

  const activeMeta = comment.viewerReaction ? REACTION_META[comment.viewerReaction] : null;
  const activeColor = comment.viewerReaction ? REACTION_ACTION_COLORS[comment.viewerReaction] : undefined;
  const topEmojis = comment.reactionsCount > 0 ? getTopReactionEmojis(comment) : [];

  const handleSaveEdit = async () => {
    const trimmed = editDraft.trim();
    if (!trimmed || !onEdit || savingEdit) return;
    if (trimmed === comment.commentText) {
      setEditing(false);
      return;
    }
    setSavingEdit(true);
    try {
      await onEdit(comment.id, trimmed);
      setEditing(false);
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div
      className={`ym-cmt-item ${isReply ? 'is-reply' : ''} ${menuOpen ? 'is-menu-open' : ''}`}
      data-comment-id={comment.id}
      data-comment-level={isReply ? '2' : '1'}
    >
      <a
        href={profileHref(comment.author.username)}
        className="ym-cmt-avatar-link"
        aria-label={ar ? `الملف الشخصي لـ ${comment.author.fullName}` : `${comment.author.fullName}'s profile`}
        onClick={(e) => {
          if (!isPlainLeftClick(e)) return;
          e.preventDefault();
          onInspectAuthor?.(comment.author.username);
        }}
      >
        <Avatar
          name={comment.author.fullName}
          mediaId={comment.author.avatarMediaId}
          token={token}
          size={isReply ? 'xs' : 'sm'}
        />
      </a>

      <div className="ym-cmt-content-col">
        {editing ? (
          <div className="ym-cmt-edit-box" data-comment-edit-box="true">
            <textarea
              className="ym-cmt-edit-textarea"
              dir="auto"
              rows={2}
              value={editDraft}
              autoFocus
              disabled={savingEdit}
              onChange={(e) => setEditDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setEditing(false);
                  setEditDraft(comment.commentText);
                } else if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSaveEdit();
                }
              }}
            />
            <div className="ym-cmt-edit-foot">
              <span className="ym-cmt-edit-hint">
                {ar ? 'اضغط Esc للإلغاء · Enter للحفظ' : 'Press Esc to cancel · Enter to save'}
              </span>
              <div className="row-inline" style={{ gap: '0.35rem' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setEditing(false);
                    setEditDraft(comment.commentText);
                  }}
                >
                  {ar ? 'إلغاء' : 'Cancel'}
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={savingEdit || !editDraft.trim()}
                  onClick={() => void handleSaveEdit()}
                >
                  {ar ? 'حفظ' : 'Save'}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="ym-cmt-bubble-row">
              <div className={`ym-cmt-bubble ${comment.reactionsCount > 0 ? 'has-reactions' : ''}`}>
                <div className="ym-cmt-author-line">
                  <a
                    href={profileHref(comment.author.username)}
                    className="ym-cmt-author-name"
                    dir="auto"
                    onClick={(e) => {
                      if (!isPlainLeftClick(e)) return;
                      e.preventDefault();
                      onInspectAuthor?.(comment.author.username);
                    }}
                  >
                    {comment.author.fullName}
                  </a>
                  {isPostAuthor && (
                    <span className="ym-cmt-author-badge" data-comment-author-badge="true">
                      {ar ? 'المؤلف' : 'Author'}
                    </span>
                  )}
                </div>

                <div className="ym-cmt-text" dir="auto">
                  {renderCommentTextWithMention(displayText, knownNames)}
                </div>

                {(shouldTruncate || (expanded && (comment.commentText.length > 260 || lines.length > 4))) && (
                  <button
                    type="button"
                    className="ym-cmt-see-more"
                    onClick={() => setExpanded((v) => !v)}
                  >
                    {expanded ? (ar ? 'عرض أقل' : 'See less') : (ar ? 'عرض المزيد' : 'See more')}
                  </button>
                )}

                {/* Facebook Signature Floating Reaction Pill Badge on Bottom Corner of Bubble */}
                {comment.reactionsCount > 0 && (
                  <span
                    className="ym-cmt-react-pill"
                    data-comment-react-pill="true"
                    title={
                      ar
                        ? `${comment.reactionsCount} تفاعل`
                        : `${comment.reactionsCount} reaction${comment.reactionsCount === 1 ? '' : 's'}`
                    }
                  >
                    <span className="ym-cmt-react-pill-emojis" aria-hidden="true">
                      {topEmojis.map((em, i) => (
                        <span key={`${em}-${i}`} className="ym-cmt-react-pill-emoji">
                          {em}
                        </span>
                      ))}
                    </span>
                    <span className="ym-cmt-react-pill-count">
                      {formatCompactCount(comment.reactionsCount, lang)}
                    </span>
                  </span>
                )}
              </div>

              {/* Hover-Revealed Facebook Circular (•••) Comment Menu */}
              {hasMenu && (
                <div className="fb-popover-anchor ym-cmt-more-anchor" ref={menuRef}>
                  <button
                    type="button"
                    className="ym-cmt-more-btn"
                    aria-label={ar ? 'خيارات التعليق' : 'Comment options'}
                    aria-expanded={menuOpen}
                    aria-haspopup="menu"
                    data-comment-menu-btn="true"
                    onClick={(e) => {
                      e.stopPropagation();
                      setMenuOpen((v) => !v);
                    }}
                  >
                    <MoreHorizontalIcon size={15} />
                  </button>

                  {menuOpen && (
                    <div
                      className="ds-context-menu ym-cmt-menu"
                      role="menu"
                      data-comment-menu="true"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {canEdit && (
                        <button
                          type="button"
                          role="menuitem"
                          className="ds-context-item"
                          data-comment-edit-btn="true"
                          onClick={() => {
                            setMenuOpen(false);
                            setEditDraft(comment.commentText);
                            setEditing(true);
                          }}
                        >
                          <EditIcon size={15} />
                          <span>{ar ? 'تعديل' : 'Edit'}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        role="menuitem"
                        className="ds-context-item"
                        onClick={() => {
                          setMenuOpen(false);
                          void navigator.clipboard?.writeText(comment.commentText);
                        }}
                      >
                        <FileTextIcon size={15} />
                        <span>{ar ? 'نسخ النص' : 'Copy text'}</span>
                      </button>

                      {canReport && (
                        <button
                          type="button"
                          role="menuitem"
                          className="ds-context-item danger"
                          data-comment-report-btn="true"
                          onClick={() => {
                            setMenuOpen(false);
                            openReport({
                              targetType: reportTargetType,
                              targetId: comment.id,
                              targetOwnerId: comment.author.id,
                              targetOwnerName: comment.author.fullName,
                              targetOwnerUsername: comment.author.username,
                              targetPreview: comment.commentText,
                            });
                          }}
                        >
                          <AlertTriangleIcon size={15} />
                          <span>{ar ? 'إبلاغ عن التعليق' : 'Report comment'}</span>
                        </button>
                      )}

                      {comment.canDelete && (
                        <button
                          type="button"
                          role="menuitem"
                          className="ds-context-item danger"
                          data-comment-delete-btn="true"
                          disabled={busy}
                          onClick={() => {
                            setMenuOpen(false);
                            onDelete(comment.id);
                          }}
                        >
                          <TrashIcon size={15} />
                          <span>{ar ? 'حذف' : 'Delete'}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Ultra-Clean Facebook Action Row: Timestamp · Like (with 6-Emoji Tray!) · Reply · Edited */}
            <div className="ym-cmt-actions">
              <span className="ym-cmt-time" title={formatFullDateTime(comment.createdAt, lang)}>
                {formatRelativeTime(comment.createdAt, lang)}
              </span>

              <div
                className="ym-cmt-react-wrap"
                onMouseEnter={openTray}
                onMouseLeave={scheduleCloseTray}
              >
                {trayOpen && (
                  <div
                    className="ym-cmt-react-tray"
                    role="menu"
                    aria-label={ar ? 'اختر تفاعلًا على التعليق' : 'React to comment'}
                    data-comment-react-tray="true"
                  >
                    {REACTION_ORDER.map((type) => {
                      const meta = REACTION_META[type];
                      return (
                        <button
                          key={type}
                          type="button"
                          role="menuitem"
                          className={`ym-cmt-tray-emoji ${comment.viewerReaction === type ? 'selected' : ''}`}
                          title={ar ? meta.ar : meta.en}
                          disabled={busy}
                          onClick={(e) => {
                            e.stopPropagation();
                            setTrayOpen(false);
                            onReact(comment.id, type);
                          }}
                        >
                          {meta.emoji}
                        </button>
                      );
                    })}
                  </div>
                )}

                <button
                  type="button"
                  className={`ym-cmt-action-btn ${comment.viewerReaction ? 'is-reacted' : ''}`}
                  style={activeColor ? { color: activeColor } : undefined}
                  aria-pressed={Boolean(comment.viewerReaction)}
                  disabled={busy}
                  data-comment-like-btn="true"
                  onClick={() => onReact(comment.id, comment.viewerReaction ?? 'like')}
                  onTouchStart={() => {
                    holdTrayTimer.current = window.setTimeout(() => setTrayOpen(true), 320);
                  }}
                  onTouchEnd={() => {
                    if (holdTrayTimer.current) window.clearTimeout(holdTrayTimer.current);
                  }}
                >
                  {activeMeta ? (ar ? activeMeta.ar : activeMeta.en) : ar ? 'أعجبني' : 'Like'}
                </button>
              </div>

              <button
                type="button"
                className="ym-cmt-action-btn"
                data-comment-reply-btn="true"
                onClick={() => onReply(comment)}
              >
                {ar ? 'رد' : 'Reply'}
              </button>

              {comment.isEdited && (
                <span className="ym-cmt-edited-label" data-comment-edited-label="true">
                  {ar ? 'معدَّل' : 'Edited'}
                </span>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function FacebookCommentsSection({
  postId,
  postAuthorId,
  commentsCount,
  comments,
  commentsOpen,
  lang,
  token,
  currentUser = null,
  busy = false,
  loading = false,
  allowCompose = true,
  compactLayout = false,
  reportTargetType = 'comment',
  composerPlaceholder,
  onToggleComments,
  onInspectAuthor,
  onAddComment,
  onEditComment,
  onDeleteComment,
  onReactComment,
}: FacebookCommentsSectionProps) {
  const ar = lang === 'ar';
  const { currentUserId: reportCtxUserId } = useReportContent();
  const effectiveUserId = currentUser?.id ?? reportCtxUserId ?? null;
  const selfName = currentUser?.fullName ?? (ar ? 'أنت' : 'You');
  const selfAvatarId = currentUser?.avatarMediaId ?? null;

  const [sortMode, setSortMode] = useState<CommentSortMode>('relevant');
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [expandedThreads, setExpandedThreads] = useState<Record<string, boolean>>({});
  const [activeReplyThread, setActiveReplyThread] = useState<{
    parentId: string;
    replyToName: string;
    mentionPrefix: string;
  } | null>(null);

  const sortMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!sortMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (sortMenuRef.current && !sortMenuRef.current.contains(e.target as Node)) {
        setSortMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSortMenuOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [sortMenuOpen]);

  const sortedComments = useMemo(() => {
    const list = [...comments];
    if (sortMode === 'newest') {
      return list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }
    if (sortMode === 'relevant') {
      return list.sort((a, b) => {
        const scoreA =
          a.reactionsCount * 2 +
          a.replies.length * 3 +
          (a.author.id === postAuthorId ? 2 : 0);
        const scoreB =
          b.reactionsCount * 2 +
          b.replies.length * 3 +
          (b.author.id === postAuthorId ? 2 : 0);
        if (scoreB !== scoreA) return scoreB - scoreA;
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });
    }
    // 'all': chronological oldest first
    return list.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }, [comments, sortMode, postAuthorId]);

  const knownParticipantNames = useMemo(() => {
    const set = new Set<string>();
    for (const c of comments) {
      set.add(c.author.fullName);
      for (const r of c.replies) set.add(r.author.fullName);
    }
    // Sort longest names first so multi-word Arabic names match before shorter prefixes
    return Array.from(set).sort((a, b) => b.length - a.length);
  }, [comments]);

  const isThreadExpanded = (comment: CommentItemDto): boolean => {
    if (expandedThreads[comment.id] !== undefined) return expandedThreads[comment.id];
    // Auto-expand crisp short threads (1–2 replies); collapse busy threads (3+) behind curved toggle
    return comment.replies.length <= 2;
  };

  const openInlineReply = (parentComment: CommentItemDto, targetComment: CommentItemDto) => {
    const replyingToNested = targetComment.id !== parentComment.id;
    setExpandedThreads((prev) => ({ ...prev, [parentComment.id]: true }));
    setActiveReplyThread({
      parentId: parentComment.id,
      replyToName: targetComment.author.fullName,
      mentionPrefix: replyingToNested ? `@${targetComment.author.fullName} ` : '',
    });
  };

  const sortLabels: Record<CommentSortMode, { ar: string; en: string; descAr: string; descEn: string }> = {
    relevant: {
      ar: 'الأكثر ملاءمة',
      en: 'Most relevant',
      descAr: 'عرض التعليقات الأكثر تفاعلاً أولاً.',
      descEn: 'Show comments with the most engagement first.',
    },
    newest: {
      ar: 'الأحدث',
      en: 'Newest',
      descAr: 'عرض أحدث التعليقات في الأعلى.',
      descEn: 'Show newest comments first.',
    },
    all: {
      ar: 'جميع التعليقات',
      en: 'All comments',
      descAr: 'عرض جميع التعليقات بالترتيب الزمني.',
      descEn: 'Show all comments chronologically.',
    },
  };

  // --- COLLAPSED INLINE PREVIEW (Shows latest 1-2 comments + curved reply count hint) ---
  if (!commentsOpen) {
    if (comments.length === 0) return null;
    const previewComments = sortedComments.slice(0, 2);
    return (
      <div className="ym-cmt-preview" data-comments-preview="true">
        {commentsCount > previewComments.length && (
          <button
            type="button"
            className="ym-cmt-view-more-btn"
            onClick={() => onToggleComments(postId)}
          >
            {ar
              ? `عرض المزيد من التعليقات (${formatCompactCount(commentsCount, lang)})`
              : `View more comments (${formatCompactCount(commentsCount, lang)})`}
          </button>
        )}

        <div className="ym-cmt-list">
          {previewComments.map((c) => {
            const hasReplies = c.replies.length > 0;
            const latestReply = hasReplies ? c.replies[c.replies.length - 1] : null;
            return (
              <div key={c.id} className={`ym-cmt-thread ${hasReplies ? 'has-branch' : ''}`}>
                <CommentNodeItem
                  comment={c}
                  postId={postId}
                  postAuthorId={postAuthorId}
                  knownNames={knownParticipantNames}
                  lang={lang}
                  token={token}
                  currentUserId={effectiveUserId}
                  busy={busy}
                  onInspectAuthor={onInspectAuthor}
                  onReply={() => {
                    onToggleComments(postId);
                    openInlineReply(c, c);
                  }}
                  onReact={(cid, type) => onReactComment(postId, cid, type)}
                  onEdit={onEditComment ? (cid, txt) => onEditComment(postId, cid, txt) : undefined}
                  onDelete={(cid) => onDeleteComment(postId, cid)}
                />

                {hasReplies && latestReply && (
                  <div className="ym-cmt-branches">
                    <div className="ym-cmt-branch-item is-last">
                      <button
                        type="button"
                        className="ym-cmt-replies-toggle"
                        onClick={() => {
                          setExpandedThreads((prev) => ({ ...prev, [c.id]: true }));
                          onToggleComments(postId);
                        }}
                      >
                        <Avatar
                          name={latestReply.author.fullName}
                          mediaId={latestReply.author.avatarMediaId}
                          token={token}
                          size="xs"
                        />
                        <strong>{latestReply.author.fullName}</strong>
                        <span>· {formatRepliesToggleLabel(c.replies.length, ar)}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // --- FULL EXPANDED FACEBOOK COMET COMMENTS SECTION ---
  const threadsBody = (
    <>
      {/* Facebook Comment Sort Selector (الأكثر ملاءمة ▾ / الأحدث / جميع التعليقات) */}
      {comments.length > 0 && (
        <div className="ym-cmt-sort-bar">
          <div className="fb-popover-anchor" ref={sortMenuRef}>
            <button
              type="button"
              className="ym-cmt-sort-trigger"
              aria-expanded={sortMenuOpen}
              aria-haspopup="menu"
              data-comment-sort-btn="true"
              onClick={() => setSortMenuOpen((v) => !v)}
            >
              <span>{ar ? sortLabels[sortMode].ar : sortLabels[sortMode].en}</span>
              <ChevronDownIcon size={15} />
            </button>

            {sortMenuOpen && (
              <div className="ds-context-menu ym-cmt-sort-menu" role="menu" data-comment-sort-menu="true">
                {(['relevant', 'newest', 'all'] as CommentSortMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    role="menuitemradio"
                    aria-checked={sortMode === mode}
                    className={`ym-cmt-sort-option ${sortMode === mode ? 'active' : ''}`}
                    onClick={() => {
                      setSortMode(mode);
                      setSortMenuOpen(false);
                    }}
                  >
                    <strong>{ar ? sortLabels[mode].ar : sortLabels[mode].en}</strong>
                    <span>{ar ? sortLabels[mode].descAr : sortLabels[mode].descEn}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Threaded Comments & Curved-Branch Replies */}
      {loading ? (
        <div className="ym-cmt-empty">
          {ar ? 'جارٍ تحميل التعليقات...' : 'Loading comments...'}
        </div>
      ) : sortedComments.length === 0 ? (
        <div className="ym-cmt-empty">
          {ar ? 'لا توجد تعليقات بعد — كن أول من يعلّق.' : 'No comments yet — be the first to comment.'}
        </div>
      ) : (
        <div className="ym-cmt-list">
          {sortedComments.map((c) => {
            const replies = c.replies ?? [];
            const expanded = isThreadExpanded(c);
            const isReplyingHere = allowCompose && activeReplyThread?.parentId === c.id;
            const hasBranch = replies.length > 0 || isReplyingHere;
            const latestReply = replies.length > 0 ? replies[replies.length - 1] : null;

            return (
              <div
                key={c.id}
                className={`ym-cmt-thread ${hasBranch ? 'has-branch' : ''}`}
                data-comment-thread={c.id}
              >
                <CommentNodeItem
                  comment={c}
                  postId={postId}
                  postAuthorId={postAuthorId}
                  knownNames={knownParticipantNames}
                  lang={lang}
                  token={token}
                  currentUserId={effectiveUserId}
                  reportTargetType={reportTargetType}
                  busy={busy}
                  onInspectAuthor={onInspectAuthor}
                  onReply={(target) => {
                    if (allowCompose) openInlineReply(c, target);
                  }}
                  onReact={(cid, type) => onReactComment(postId, cid, type)}
                  onEdit={onEditComment ? (cid, txt) => onEditComment(postId, cid, txt) : undefined}
                  onDelete={(cid) => onDeleteComment(postId, cid)}
                />

                {hasBranch && (
                  <div className="ym-cmt-branches" data-comment-replies-branch={c.id}>
                    {replies.length > 0 && !expanded && latestReply && (
                      <div className={`ym-cmt-branch-item ${!isReplyingHere ? 'is-last' : ''}`}>
                        <button
                          type="button"
                          className="ym-cmt-replies-toggle"
                          data-expand-replies-btn="true"
                          onClick={() => setExpandedThreads((prev) => ({ ...prev, [c.id]: true }))}
                        >
                          <Avatar
                            name={latestReply.author.fullName}
                            mediaId={latestReply.author.avatarMediaId}
                            token={token}
                            size="xs"
                          />
                          <strong>{latestReply.author.fullName}</strong>
                          <span>· {formatRepliesToggleLabel(replies.length, ar)}</span>
                        </button>
                      </div>
                    )}

                    {replies.length > 0 && expanded && (
                      <>
                        {replies.map((rep, idx) => {
                          const isLastVisual =
                            idx === replies.length - 1 && !isReplyingHere && replies.length <= 1;
                          return (
                            <div
                              key={rep.id}
                              className={`ym-cmt-branch-item ${isLastVisual ? 'is-last' : ''}`}
                            >
                              <CommentNodeItem
                                comment={rep}
                                postId={postId}
                                postAuthorId={postAuthorId}
                                isReply
                                knownNames={knownParticipantNames}
                                lang={lang}
                                token={token}
                                currentUserId={effectiveUserId}
                                reportTargetType={reportTargetType}
                                busy={busy}
                                onInspectAuthor={onInspectAuthor}
                                onReply={(target) => {
                                  if (allowCompose) openInlineReply(c, target);
                                }}
                                onReact={(cid, type) => onReactComment(postId, cid, type)}
                                onEdit={
                                  onEditComment ? (cid, txt) => onEditComment(postId, cid, txt) : undefined
                                }
                                onDelete={(cid) => onDeleteComment(postId, cid)}
                              />
                            </div>
                          );
                        })}

                        {replies.length >= 2 && (
                          <div className={`ym-cmt-branch-item ${!isReplyingHere ? 'is-last' : ''}`}>
                            <button
                              type="button"
                              className="ym-cmt-collapse-replies"
                              onClick={() => setExpandedThreads((prev) => ({ ...prev, [c.id]: false }))}
                            >
                              {ar ? 'إخفاء الردود' : 'Hide replies'}
                            </button>
                          </div>
                        )}
                      </>
                    )}

                    {/* Facebook Inline Reply Composer Connected Directly by the Curved Thread Line */}
                    {isReplyingHere && activeReplyThread && (
                      <div className="ym-cmt-branch-item is-last" data-inline-reply-composer="true">
                        <CommentComposerPill
                          placeholder={
                            ar
                              ? `اكتب ردًا على ${activeReplyThread.replyToName}...`
                              : `Reply to ${activeReplyThread.replyToName}...`
                          }
                          avatarName={selfName}
                          avatarMediaId={selfAvatarId}
                          token={token}
                          lang={lang}
                          size="reply"
                          busy={busy}
                          autoFocus
                          initialValue={activeReplyThread.mentionPrefix}
                          replyToName={activeReplyThread.replyToName}
                          onCancel={() => setActiveReplyThread(null)}
                          onSubmit={async (text) => {
                            await onAddComment(postId, text, c.id);
                            setExpandedThreads((prev) => ({ ...prev, [c.id]: true }));
                            setActiveReplyThread(null);
                          }}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );

  return (
    <div
      className={`ym-cmt-section ${compactLayout ? 'is-compact-rail' : ''}`}
      data-fb-comments-section="true"
    >
      {compactLayout ? <div className="ym-cmt-scroll-body">{threadsBody}</div> : threadsBody}

      {/* Main Facebook Auto-Growing Pill Comment Composer with User Avatar + Emoji Picker */}
      {allowCompose && (
        <div className="ym-cmt-main-composer">
          <CommentComposerPill
            placeholder={composerPlaceholder ?? (ar ? 'اكتب تعليقًا عامًا...' : 'Write a comment...')}
            avatarName={selfName}
            avatarMediaId={selfAvatarId}
            token={token}
            lang={lang}
            size="main"
            busy={busy}
            onSubmit={async (text) => {
              await onAddComment(postId, text);
            }}
          />
        </div>
      )}
    </div>
  );
}
