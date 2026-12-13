'use client';

import React, { useState } from 'react';
import {
  AlertTriangleIcon,
  BarChartIcon,
  BookmarkIcon,
  CheckCircleIcon,
  EditIcon,
  EyeOffIcon,
  GlobeIcon,
  GroupsIcon,
  LockIcon,
  MoreHorizontalIcon,
  ShieldIcon,
  TrashIcon,
  XIcon,
} from '../../../components/Icons';
import { Avatar } from '../../../components/ui/Avatar';
import { CommentCurrentUserMini, FacebookCommentsSection } from '../../../components/ui/FacebookCommentsSection';
import { MediaGrid } from '../../../components/ui/MediaGrid';
import type { CommentItemDto } from '../../../components/ui/PostCard';
import { ReactionActionBar, ReactionSummaryCluster, ReactionType } from '../../../components/ui/ReactionBar';
import { formatCompactCount, formatFullDateTime, formatRelativeTime } from '../../../lib/format';
import type { Lang } from '../../../lib/i18n';
import { groupHref, isPlainLeftClick, profileHref } from '../../../lib/routes';
import { useReportContent } from '../../reports/ReportProvider';
import type { GroupPostDto } from '../types';

export interface GroupPostCardProps {
  post: GroupPostDto;
  lang: Lang;
  token: string;
  currentUser?: CommentCurrentUserMini | null;
  busy?: boolean;
  showGroupContext?: boolean;
  isStaff?: boolean;
  comments?: CommentItemDto[];
  commentsOpen?: boolean;
  onOpenGroup?: (groupId: string) => void;
  onInspectAuthor?: (username: string) => void;
  onReact: (postId: string, type: ReactionType) => void;
  onVotePoll: (groupId: string, pollId: string, optionId: string) => void;
  onToggleComments: (postId: string) => void;
  onAddComment: (postId: string, text: string, parentCommentId?: string) => Promise<void>;
  onEditComment?: (postId: string, commentId: string, text: string) => Promise<void>;
  onDeleteComment: (postId: string, commentId: string) => void;
  onReactComment: (postId: string, commentId: string, reactionType?: ReactionType) => void;
  onSaveEdit: (postId: string, bodyText: string) => Promise<void>;
  onDelete: (postId: string) => void;
  onToggleSave: (postId: string, currentlySaved: boolean) => void;
  onTogglePin?: (groupId: string, postId: string, pinned: boolean) => void;
  onApprovePending?: (groupId: string, postId: string) => void;
  onRejectPending?: (groupId: string, postId: string) => void;
}

export function GroupPostCard({
  post,
  lang,
  token,
  currentUser = null,
  busy = false,
  showGroupContext = false,
  isStaff = false,
  comments = [],
  commentsOpen = false,
  onOpenGroup,
  onInspectAuthor,
  onReact,
  onVotePoll,
  onToggleComments,
  onAddComment,
  onEditComment,
  onDeleteComment,
  onReactComment,
  onSaveEdit,
  onDelete,
  onToggleSave,
  onTogglePin,
  onApprovePending,
  onRejectPending,
}: GroupPostCardProps) {
  const ar = lang === 'ar';
  const { currentUserId, openReport } = useReportContent();
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(post.bodyText ?? '');
  const [bodyExpanded, setBodyExpanded] = useState(false);

  const isAnonMasked = post.isAnonymous && post.author.id === 'anonymous';
  const rawBody = post.bodyText ?? '';
  const bodyLines = rawBody.split('\n');
  const shouldTruncate = !bodyExpanded && (rawBody.length > 280 || bodyLines.length > 5);
  const displayedBody = shouldTruncate
    ? (bodyLines.length > 5 ? bodyLines.slice(0, 4).join('\n') : rawBody.slice(0, 280).trimEnd()) + '…'
    : rawBody;

  const submitEdit = async () => {
    if (!editDraft.trim()) return;
    await onSaveEdit(post.id, editDraft.trim());
    setEditing(false);
  };

  const handleCopyLink = () => {
    const url = `${window.location.origin}${groupHref(post.groupId)}`;
    void navigator.clipboard?.writeText(url);
  };

  return (
    <article className={`post-card ym-grp-post-card ${post.isPinned ? 'is-pinned' : ''}`}>
      {/* Pinned / Pending Top Banner */}
      {post.status === 'pending_group_approval' && (
        <div className="ym-grp-pending-banner">
          <div className="row-inline" style={{ gap: '0.4rem' }}>
            <ShieldIcon size={15} />
            <strong>{ar ? 'منشور بانتظار اعتماد المشرفين' : 'Pending moderator approval'}</strong>
          </div>
          {isStaff && (
            <div className="row-inline" style={{ gap: '0.4rem' }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy}
                onClick={() => onApprovePending?.(post.groupId, post.id)}
              >
                <CheckCircleIcon size={14} /> {ar ? 'اعتماد ونشر' : 'Approve'}
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={busy}
                onClick={() => onRejectPending?.(post.groupId, post.id)}
              >
                <XIcon size={14} /> {ar ? 'رفض' : 'Decline'}
              </button>
            </div>
          )}
        </div>
      )}

      {post.isPinned && post.status === 'published' && (
        <div className="ym-grp-pinned-ribbon">
          <ShieldIcon size={13} />
          <span>{ar ? 'مثبّت في العناصر المميزة' : 'Pinned in Featured'}</span>
        </div>
      )}

      {/* Post Header (Supports Group Hub Feed Attribution + Anonymous Masking) */}
      <header className="post-header">
        <div className="post-author-row">
          {post.isAnonymous ? (
            <div className="ym-grp-anon-avatar" aria-hidden="true">
              <EyeOffIcon size={18} />
            </div>
          ) : (
            <a
              href={profileHref(post.author.username)}
              className="ds-author-trigger"
              aria-label={ar ? `الملف الشخصي لـ ${post.author.fullName}` : `${post.author.fullName}'s profile`}
              onClick={(e) => {
                if (!isPlainLeftClick(e)) return;
                e.preventDefault();
                onInspectAuthor?.(post.author.username);
              }}
            >
              <Avatar name={post.author.fullName} mediaId={post.author.avatarMediaId} token={token} size="md" />
            </a>
          )}

          <div style={{ minWidth: 0 }}>
            {showGroupContext && (
              <div className="ym-grp-feed-crumb">
                <a
                  href={groupHref(post.groupId)}
                  className="ym-grp-feed-group-link"
                  dir="auto"
                  onClick={(e) => {
                    if (!isPlainLeftClick(e)) return;
                    e.preventDefault();
                    onOpenGroup?.(post.groupId);
                  }}
                >
                  <GroupsIcon size={13} />
                  <span>{post.groupName}</span>
                </a>
              </div>
            )}

            <div className="row-inline" style={{ gap: '0.35rem', flexWrap: 'wrap' }}>
              {post.isAnonymous ? (
                <span className="post-author-name">
                  {ar ? 'مشارك مجهول الهوية' : 'Anonymous Participant'}
                  {!isAnonMasked && (
                    <span className="ym-grp-anon-staff-note">
                      {' '}
                      ({post.author.fullName})
                    </span>
                  )}
                </span>
              ) : (
                <a
                  href={profileHref(post.author.username)}
                  className="ds-author-name-btn"
                  dir="auto"
                  onClick={(e) => {
                    if (!isPlainLeftClick(e)) return;
                    e.preventDefault();
                    onInspectAuthor?.(post.author.username);
                  }}
                >
                  {post.author.fullName}
                </a>
              )}
            </div>

            <div className="post-meta">
              <span title={formatFullDateTime(post.createdAt, lang)}>
                {formatRelativeTime(post.createdAt, lang)}
              </span>
              <span>·</span>
              <span className="ds-audience-meta">
                {post.groupPrivacy === 'private' ? <LockIcon size={12} /> : <GlobeIcon size={12} />}
                <span>{post.groupPrivacy === 'private' ? (ar ? 'مجموعة خاصة' : 'Private group') : (ar ? 'مجموعة عامة' : 'Public group')}</span>
              </span>
              {post.isEdited && (
                <>
                  <span>·</span>
                  <span style={{ color: 'var(--yamna-primary)', fontWeight: 600 }}>
                    {ar ? 'معدَّل' : 'Edited'}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Context Menu */}
        <div className="fb-popover-anchor">
          <button
            type="button"
            className="ds-icon-ghost-btn"
            aria-label={ar ? 'خيارات المنشور' : 'Post options'}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <MoreHorizontalIcon size={18} />
          </button>

          {menuOpen && (
            <div className="ds-context-menu" role="menu">
              {post.canPin && onTogglePin && (
                <button
                  type="button"
                  role="menuitem"
                  className="ds-context-item"
                  disabled={busy}
                  onClick={() => {
                    setMenuOpen(false);
                    onTogglePin(post.groupId, post.id, !post.isPinned);
                  }}
                >
                  <ShieldIcon size={15} />
                  <span>
                    {post.isPinned
                      ? (ar ? 'إزالة من العناصر المميزة' : 'Unpin from Featured')
                      : (ar ? 'تثبيت في العناصر المميزة' : 'Pin to Featured')}
                  </span>
                </button>
              )}

              <button
                type="button"
                role="menuitem"
                className="ds-context-item"
                disabled={busy}
                onClick={() => {
                  setMenuOpen(false);
                  onToggleSave(post.id, post.isSaved);
                }}
              >
                <BookmarkIcon size={15} filled={post.isSaved} />
                <span>
                  {post.isSaved
                    ? (ar ? 'إزالة من المحفوظات' : 'Remove from Saved')
                    : (ar ? 'حفظ المنشور' : 'Save Post')}
                </span>
              </button>

              {post.canEdit && (
                <button
                  type="button"
                  role="menuitem"
                  className="ds-context-item"
                  onClick={() => {
                    setMenuOpen(false);
                    setEditDraft(post.bodyText ?? '');
                    setEditing(true);
                  }}
                >
                  <EditIcon size={15} />
                  <span>{ar ? 'تعديل المنشور' : 'Edit Post'}</span>
                </button>
              )}

              {currentUserId && post.author.id !== currentUserId && (
                <button
                  type="button"
                  role="menuitem"
                  className="ds-context-item danger"
                  disabled={busy}
                  onClick={() => {
                    setMenuOpen(false);
                    openReport({
                      targetType: 'post',
                      targetId: post.id,
                      targetOwnerId: isAnonMasked ? null : post.author.id,
                      targetOwnerName: isAnonMasked
                        ? (ar ? 'مشارك مجهول الهوية' : 'Anonymous Participant')
                        : post.author.fullName,
                      targetOwnerUsername: isAnonMasked ? null : post.author.username,
                      targetPreview: post.bodyText ?? (ar ? 'منشور داخل مجموعة' : 'Group post'),
                    });
                  }}
                >
                  <AlertTriangleIcon size={15} />
                  <span>{ar ? 'إبلاغ عن المنشور' : 'Report Post'}</span>
                </button>
              )}

              {post.canDelete && (
                <button
                  type="button"
                  role="menuitem"
                  className="ds-context-item danger"
                  disabled={busy}
                  onClick={() => {
                    setMenuOpen(false);
                    onDelete(post.id);
                  }}
                >
                  <TrashIcon size={15} />
                  <span>{ar ? 'حذف المنشور' : 'Delete Post'}</span>
                </button>
              )}
            </div>
          )}
        </div>
      </header>

      {/* Body or Inline Edit */}
      {editing ? (
        <div style={{ marginBottom: '0.75rem' }}>
          <textarea
            className="input"
            dir="auto"
            rows={3}
            value={editDraft}
            onChange={(e) => setEditDraft(e.target.value)}
          />
          <div className="row-inline" style={{ justifyContent: 'flex-end', marginTop: '0.5rem' }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(false)}>
              {ar ? 'إلغاء' : 'Cancel'}
            </button>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void submitEdit()}>
              {ar ? 'حفظ التعديل' : 'Save Edit'}
            </button>
          </div>
        </div>
      ) : (
        post.bodyText && (
          <div className="ds-post-body-wrap">
            <p
              dir="auto"
              className={`post-body ${post.media.length === 0 && !post.poll && post.bodyText.length <= 110 ? 'is-short' : ''}`}
            >
              {displayedBody}
            </p>
            {(shouldTruncate || (bodyExpanded && (rawBody.length > 280 || bodyLines.length > 5))) && (
              <button type="button" className="ds-see-more-btn" onClick={() => setBodyExpanded((v) => !v)}>
                {bodyExpanded ? (ar ? 'عرض أقل' : 'See less') : (ar ? 'عرض المزيد' : 'See more')}
              </button>
            )}
          </div>
        )
      )}

      {/* Interactive Group Poll Card */}
      {post.poll && (
        <div className="ym-grp-poll-card">
          <div className="ym-grp-poll-head">
            <BarChartIcon size={16} />
            <strong dir="auto">{post.poll.question}</strong>
          </div>
          <div className="ym-grp-poll-options">
            {post.poll.options.map((opt) => {
              const pct = post.poll!.totalVotes > 0 ? Math.round((opt.votesCount / post.poll!.totalVotes) * 100) : 0;
              return (
                <button
                  key={opt.id}
                  type="button"
                  className={`ym-grp-poll-opt ${opt.viewerVoted ? 'voted' : ''}`}
                  disabled={busy}
                  onClick={() => onVotePoll(post.groupId, post.poll!.id, opt.id)}
                >
                  <span className="ym-grp-poll-bar" style={{ width: `${pct}%` }} />
                  <span className="ym-grp-poll-opt-text" dir="auto">
                    {opt.viewerVoted ? '✓ ' : ''}
                    {opt.text}
                  </span>
                  <span className="ym-grp-poll-opt-meta">
                    {pct}% ({opt.votesCount})
                  </span>
                </button>
              );
            })}
          </div>
          <div className="ym-grp-poll-foot">
            <span>
              {ar ? `${post.poll.totalVotes} صوت` : `${post.poll.totalVotes} votes`}
              {post.poll.allowMultiple ? (ar ? ' · اختيار متعدد' : ' · Multiple choice') : ''}
            </span>
          </div>
        </div>
      )}

      {/* Media Grid + Lightbox */}
      {post.media.length > 0 && (
        <div style={{ marginBottom: '0.75rem' }}>
          <MediaGrid media={post.media} token={token} lang={lang} />
        </div>
      )}

      {/* Reaction Summary & Counters */}
      {(post.reactionsCount > 0 || post.commentsCount > 0) && (
        <div className="post-stats-bar">
          <ReactionSummaryCluster breakdown={post.reactionBreakdown} total={post.reactionsCount} lang={lang} />
          <div className="row-inline" style={{ gap: '0.75rem' }}>
            {post.commentsCount > 0 && (
              <button type="button" className="ds-stat-link" onClick={() => onToggleComments(post.id)}>
                {formatCompactCount(post.commentsCount, lang)} {ar ? 'تعليق' : 'comments'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Facebook-Exact 4-Action Bar */}
      {post.status === 'published' && (
        <ReactionActionBar
          lang={lang}
          viewerReaction={post.viewerReaction}
          canShare={post.canShare}
          isSaved={post.isSaved}
          busy={busy}
          onReact={(type) => onReact(post.id, type)}
          onToggleComments={() => onToggleComments(post.id)}
          onToggleShare={handleCopyLink}
          onToggleSave={() => onToggleSave(post.id, post.isSaved)}
        />
      )}

      {/* Facebook Comet Comments & Threaded Replies */}
      <FacebookCommentsSection
        postId={post.id}
        postAuthorId={post.author.id}
        commentsCount={post.commentsCount}
        comments={comments}
        commentsOpen={commentsOpen}
        lang={lang}
        token={token}
        currentUser={currentUser}
        busy={busy}
        onToggleComments={onToggleComments}
        onInspectAuthor={onInspectAuthor}
        onAddComment={onAddComment}
        onEditComment={onEditComment}
        onDeleteComment={onDeleteComment}
        onReactComment={onReactComment}
      />
    </article>
  );
}
