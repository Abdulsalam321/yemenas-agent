'use client';

import React, { useState } from 'react';
import { formatCompactCount, formatFullDateTime, formatRelativeTime } from '../../lib/format';
import { Lang } from '../../lib/i18n';
import {
  BookmarkIcon,
  ClockIcon,
  EditIcon,
  GlobeIcon,
  LockIcon,
  MapPinIcon,
  MoreHorizontalIcon,
  SendIcon,
  TrashIcon,
  UsersIcon,
  VerifiedBlueBadge,
} from '../Icons';
import { Avatar } from './Avatar';
import { MediaAssetItem, MediaGrid } from './MediaGrid';
import { ReactionActionBar, ReactionSummaryCluster, ReactionType } from './ReactionBar';

export type PostAudience = 'public' | 'followers' | 'friends' | 'only_me';

export interface EmbeddedSharedPost {
  unavailable: boolean;
  id?: string;
  author?: { id: string; username: string; fullName: string; avatarMediaId?: string | null };
  bodyText?: string | null;
  audience?: PostAudience;
  media?: MediaAssetItem[];
  createdAt?: string;
}

export interface PostCardData {
  id: string;
  author: { id: string; username: string; fullName: string; avatarMediaId?: string | null; accountVisibility: 'public' | 'private' };
  bodyText: string | null;
  postType: 'text' | 'media' | 'share';
  audience: PostAudience;
  isEdited: boolean;
  feelingTag?: string | null;
  locationTag?: string | null;
  isLiveAnnouncement?: boolean;
  isSaved?: boolean;
  commentsCount: number;
  reactionsCount: number;
  sharesCount: number;
  reactionBreakdown: Record<ReactionType, number>;
  viewerReaction: ReactionType | null;
  media: MediaAssetItem[];
  sharedPost: EmbeddedSharedPost | null;
  canEdit: boolean;
  canDelete: boolean;
  canShare: boolean;
  createdAt: string;
}

export interface CommentItemDto {
  id: string;
  postId: string;
  parentCommentId: string | null;
  author: { id: string; username: string; fullName: string; avatarMediaId?: string | null };
  commentText: string;
  reactionsCount: number;
  viewerReaction: ReactionType | null;
  canDelete: boolean;
  createdAt: string;
  replies: CommentItemDto[];
}

export interface RevisionItemDto {
  id: string;
  previousBodyText: string | null;
  editedAt: string;
}

function AudienceBadge({ audience, ar }: { audience: PostAudience; ar: boolean }) {
  if (audience === 'public') {
    return (
      <span className="ds-audience-meta" title={ar ? 'عام' : 'Public'}>
        <GlobeIcon size={12} />
        <span>{ar ? 'عام' : 'Public'}</span>
      </span>
    );
  }
  if (audience === 'only_me') {
    return (
      <span className="ds-audience-meta" title={ar ? 'أنا فقط' : 'Only Me'}>
        <LockIcon size={12} />
        <span>{ar ? 'أنا فقط' : 'Only Me'}</span>
      </span>
    );
  }
  return (
    <span className="ds-audience-meta" title={audience === 'friends' ? (ar ? 'الأصدقاء' : 'Friends') : ar ? 'المتابعون' : 'Followers'}>
      <UsersIcon size={12} />
      <span>{audience === 'friends' ? (ar ? 'الأصدقاء' : 'Friends') : ar ? 'المتابعون' : 'Followers'}</span>
    </span>
  );
}

export interface PostCardProps {
  post: PostCardData;
  lang: Lang;
  token: string;
  busy?: boolean;
  comments?: CommentItemDto[];
  commentsOpen?: boolean;
  revisions?: RevisionItemDto[];
  onInspectAuthor?: (username: string) => void;
  onReact: (postId: string, type: ReactionType) => void;
  onSaveEdit: (postId: string, bodyText: string) => Promise<void>;
  onDelete: (postId: string) => void;
  onLoadRevisions: (postId: string) => void;
  onShare: (postId: string, caption: string) => Promise<void>;
  onToggleSave?: (postId: string, currentlySaved: boolean) => void;
  onToggleComments: (postId: string) => void;
  onAddComment: (postId: string, text: string, parentCommentId?: string) => Promise<void>;
  onDeleteComment: (postId: string, commentId: string) => void;
  onReactComment: (postId: string, commentId: string) => void;
}

export function PostCard({
  post,
  lang,
  token,
  busy = false,
  comments = [],
  commentsOpen = false,
  revisions,
  onInspectAuthor,
  onReact,
  onSaveEdit,
  onDelete,
  onLoadRevisions,
  onShare,
  onToggleSave,
  onToggleComments,
  onAddComment,
  onDeleteComment,
  onReactComment,
}: PostCardProps) {
  const ar = lang === 'ar';
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(post.bodyText ?? '');
  const [sharing, setSharing] = useState(false);
  const [shareCaption, setShareCaption] = useState('');
  const [commentText, setCommentText] = useState('');
  const [replyTarget, setReplyTarget] = useState<{ id: string; authorName: string } | null>(null);

  const hasMenu = post.canEdit || post.canDelete || Boolean(onToggleSave);

  const submitEdit = async () => {
    await onSaveEdit(post.id, editDraft);
    setEditing(false);
  };

  const submitShare = async () => {
    await onShare(post.id, shareCaption);
    setShareCaption('');
    setSharing(false);
  };

  const submitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentText.trim()) return;
    await onAddComment(post.id, commentText.trim(), replyTarget?.id);
    setCommentText('');
    setReplyTarget(null);
  };

  return (
    <article className="post-card">
      {/* Header: Author Identity + Natural Relative Timestamp + Contextual Menu */}
      <header className="post-header">
        <div className="post-author-row">
          <button
            type="button"
            className="ds-author-trigger"
            onClick={() => onInspectAuthor?.(post.author.username)}
          >
            <Avatar name={post.author.fullName} mediaId={post.author.avatarMediaId} token={token} size="md" />
          </button>
          <div style={{ minWidth: 0 }}>
            <div className="row-inline" style={{ gap: '0.32rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="ds-author-name-btn"
                onClick={() => onInspectAuthor?.(post.author.username)}
              >
                {post.author.fullName}
              </button>
              <VerifiedBlueBadge size={15} />
              {post.feelingTag && (
                <span style={{ fontSize: '0.82rem', color: 'var(--yamna-text-secondary)' }}>
                  {ar ? `يشعر بـ ${post.feelingTag}` : `feeling ${post.feelingTag}`}
                </span>
              )}
              {post.locationTag && (
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.18rem',
                    fontSize: '0.8rem',
                    color: 'var(--yamna-text-secondary)',
                  }}
                >
                  <MapPinIcon size={13} />
                  {post.locationTag}
                </span>
              )}
              {post.isLiveAnnouncement && (
                <span className="hm-live-pill">🔴 {ar ? 'مباشر' : 'LIVE'}</span>
              )}
            </div>
            <div className="post-meta">
              <span title={formatFullDateTime(post.createdAt, lang)}>
                {formatRelativeTime(post.createdAt, lang)}
              </span>
              <span>·</span>
              <AudienceBadge audience={post.audience} ar={ar} />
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

        {/* Clean Contextual ••• Menu */}
        {hasMenu && (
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
                {onToggleSave && (
                  <button
                    type="button"
                    role="menuitem"
                    className="ds-context-item"
                    disabled={busy}
                    onClick={() => {
                      setMenuOpen(false);
                      onToggleSave(post.id, Boolean(post.isSaved));
                    }}
                  >
                    <BookmarkIcon size={15} filled={Boolean(post.isSaved)} />
                    <span>
                      {post.isSaved
                        ? ar
                          ? 'إزالة من المحفوظات'
                          : 'Remove from Saved'
                        : ar
                          ? 'حفظ المنشور'
                          : 'Save Post'}
                    </span>
                  </button>
                )}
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
                {post.isEdited && post.canEdit && (
                  <button
                    type="button"
                    role="menuitem"
                    className="ds-context-item"
                    onClick={() => {
                      setMenuOpen(false);
                      onLoadRevisions(post.id);
                    }}
                  >
                    <ClockIcon size={15} />
                    <span>{ar ? 'عرض سجل التعديلات' : 'View Edit History'}</span>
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
        )}
      </header>

      {/* Post Text / Inline Editor */}
      {editing ? (
        <div className="ds-inline-box">
          <textarea
            className="input"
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
          <p className={`post-body ${post.media.length === 0 && !post.sharedPost && post.bodyText.length <= 110 ? 'is-short' : ''}`}>
            {post.bodyText}
          </p>
        )
      )}

      {/* Adaptive Media Grid + Lightbox */}
      {post.media.length > 0 && (
        <div style={{ marginBottom: '0.75rem' }}>
          <MediaGrid media={post.media} token={token} lang={lang} />
        </div>
      )}

      {/* Embedded Shared Post (ReBAC Safe) */}
      {post.sharedPost && (
        <div className="shared-post-box">
          {post.sharedPost.unavailable ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--yamna-text-secondary)', fontSize: '0.86rem' }}>
              <LockIcon size={15} />
              <span>
                {ar
                  ? 'المحتوى الأصلي غير متاح حاليًا بسبب الحذف أو إعدادات الخصوصية.'
                  : 'Original content is unavailable due to deletion or privacy settings.'}
              </span>
            </div>
          ) : (
            <>
              <div className="post-author-row" style={{ marginBottom: '0.45rem' }}>
                <Avatar name={post.sharedPost.author?.fullName ?? 'ي'} mediaId={post.sharedPost.author?.avatarMediaId} token={token} size="sm" />
                <div>
                  <button
                    type="button"
                    className="ds-author-name-btn"
                    style={{ fontSize: '0.88rem' }}
                    onClick={() => post.sharedPost?.author?.username && onInspectAuthor?.(post.sharedPost.author.username)}
                  >
                    {post.sharedPost.author?.fullName}
                  </button>
                  <div className="post-meta">
                    <span className="mono">@{post.sharedPost.author?.username}</span>
                    {post.sharedPost.createdAt && (
                      <>
                        <span>·</span>
                        <span>{formatRelativeTime(post.sharedPost.createdAt, lang)}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>
              {post.sharedPost.bodyText && (
                <p style={{ margin: '0.2rem 0 0.45rem', whiteSpace: 'pre-wrap', fontSize: '0.92rem' }}>
                  {post.sharedPost.bodyText}
                </p>
              )}
              {post.sharedPost.media && post.sharedPost.media.length > 0 && (
                <MediaGrid media={post.sharedPost.media} token={token} lang={lang} />
              )}
            </>
          )}
        </div>
      )}

      {/* Reaction Summary Cluster & Counters Bar */}
      {(post.reactionsCount > 0 || post.commentsCount > 0 || post.sharesCount > 0) && (
        <div className="post-stats-bar">
          <ReactionSummaryCluster
            breakdown={post.reactionBreakdown}
            total={post.reactionsCount}
            lang={lang}
          />
          <div className="row-inline" style={{ gap: '0.75rem' }}>
            {post.commentsCount > 0 && (
              <button type="button" className="ds-stat-link" onClick={() => onToggleComments(post.id)}>
                {formatCompactCount(post.commentsCount, lang)} {ar ? 'تعليق' : 'comments'}
              </button>
            )}
            {post.sharesCount > 0 && (
              <span>
                {formatCompactCount(post.sharesCount, lang)} {ar ? 'مشاركة' : 'shares'}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Facebook-Exact 4-Action Bar Matching home.jpg (Like · Comment · Share · Save) */}
      <ReactionActionBar
        lang={lang}
        viewerReaction={post.viewerReaction}
        canShare={post.canShare}
        isSaved={Boolean(post.isSaved)}
        busy={busy}
        onReact={(type) => onReact(post.id, type)}
        onToggleComments={() => onToggleComments(post.id)}
        onToggleShare={() => setSharing((v) => !v)}
        onToggleSave={onToggleSave ? () => onToggleSave(post.id, Boolean(post.isSaved)) : undefined}
      />

      {/* Revision History Drawer */}
      {revisions && (
        <div className="alert alert-warn" style={{ marginTop: '0.75rem', marginBottom: 0 }}>
          <strong style={{ display: 'block', marginBottom: '0.35rem' }}>
            {ar ? 'سجل التعديلات السابقة:' : 'Edit History:'}
          </strong>
          {revisions.length === 0 ? (
            <span style={{ fontSize: '0.82rem' }}>{ar ? 'لا توجد نسخ سابقة.' : 'No previous versions.'}</span>
          ) : (
            revisions.map((rev) => (
              <div key={rev.id} style={{ marginTop: '0.3rem', fontSize: '0.83rem' }}>
                <span style={{ color: 'var(--yamna-text-secondary)' }}>
                  {formatFullDateTime(rev.editedAt, lang)}:
                </span>{' '}
                {rev.previousBodyText}
              </div>
            ))
          )}
        </div>
      )}

      {/* Inline Share Composer */}
      {sharing && (
        <div className="ds-inline-box" style={{ marginTop: '0.75rem' }}>
          <div className="row-inline">
            <input
              className="input"
              style={{ flex: 1 }}
              placeholder={ar ? 'أضف تعليقًا اختياريًا مع إعادة النشر...' : 'Say something about this post...'}
              value={shareCaption}
              onChange={(e) => setShareCaption(e.target.value)}
            />
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void submitShare()}>
              {ar ? 'مشاركة الآن' : 'Share Now'}
            </button>
          </div>
        </div>
      )}

      {/* Expandable Nested Comments Section */}
      {commentsOpen && (
        <div className="ds-comments-drawer">
          {comments.length === 0 ? (
            <p style={{ margin: '0 0 0.65rem', fontSize: '0.84rem', color: 'var(--yamna-text-secondary)' }}>
              {ar ? 'كن أول من يعلّق على هذا المنشور.' : 'Be the first to comment on this post.'}
            </p>
          ) : (
            <div className="stack" style={{ gap: '0.65rem', marginBottom: '0.75rem' }}>
              {comments.map((c) => (
                <div key={c.id}>
                  <div className="ds-comment-row">
                    <Avatar name={c.author.fullName} mediaId={c.author.avatarMediaId} token={token} size="sm" />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="comment-bubble">
                        <button
                          type="button"
                          className="ds-author-name-btn"
                          style={{ fontSize: '0.84rem' }}
                          onClick={() => onInspectAuthor?.(c.author.username)}
                        >
                          {c.author.fullName}
                        </button>
                        <div style={{ fontSize: '0.9rem', marginTop: '0.1rem' }}>{c.commentText}</div>
                      </div>
                      <div className="ds-comment-actions">
                        <span>{formatRelativeTime(c.createdAt, lang)}</span>
                        <button
                          type="button"
                          className={`ds-text-action ${c.viewerReaction ? 'active' : ''}`}
                          onClick={() => onReactComment(post.id, c.id)}
                        >
                          {ar ? 'إعجاب' : 'Like'} {c.reactionsCount > 0 ? `(${c.reactionsCount})` : ''}
                        </button>
                        <button
                          type="button"
                          className="ds-text-action"
                          onClick={() => setReplyTarget({ id: c.id, authorName: c.author.fullName })}
                        >
                          {ar ? 'رد' : 'Reply'}
                        </button>
                        {c.canDelete && (
                          <button
                            type="button"
                            className="ds-text-action danger"
                            onClick={() => onDeleteComment(post.id, c.id)}
                          >
                            {ar ? 'حذف' : 'Delete'}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {c.replies.length > 0 && (
                    <div className="comment-replies">
                      {c.replies.map((rep) => (
                        <div key={rep.id} className="ds-comment-row">
                          <Avatar name={rep.author.fullName} mediaId={rep.author.avatarMediaId} token={token} size="xs" />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div className="comment-bubble">
                              <button
                                type="button"
                                className="ds-author-name-btn"
                                style={{ fontSize: '0.82rem' }}
                                onClick={() => onInspectAuthor?.(rep.author.username)}
                              >
                                {rep.author.fullName}
                              </button>
                              <div style={{ fontSize: '0.87rem', marginTop: '0.08rem' }}>{rep.commentText}</div>
                            </div>
                            <div className="ds-comment-actions">
                              <span>{formatRelativeTime(rep.createdAt, lang)}</span>
                              <button
                                type="button"
                                className={`ds-text-action ${rep.viewerReaction ? 'active' : ''}`}
                                onClick={() => onReactComment(post.id, rep.id)}
                              >
                                {ar ? 'إعجاب' : 'Like'} {rep.reactionsCount > 0 ? `(${rep.reactionsCount})` : ''}
                              </button>
                              {rep.canDelete && (
                                <button
                                  type="button"
                                  className="ds-text-action danger"
                                  onClick={() => onDeleteComment(post.id, rep.id)}
                                >
                                  {ar ? 'حذف' : 'Delete'}
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {replyTarget && (
            <div className="row-inline" style={{ marginBottom: '0.45rem' }}>
              <span className="badge badge-primary">
                {ar ? `رد على ${replyTarget.authorName}` : `Replying to ${replyTarget.authorName}`}
              </span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setReplyTarget(null)}>
                ×
              </button>
            </div>
          )}

          <form onSubmit={submitComment} className="ds-comment-input-row">
            <input
              className="input ds-comment-pill-input"
              placeholder={ar ? 'اكتب تعليقًا...' : 'Write a comment...'}
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
            />
            <button
              type="submit"
              className="fb-circle-btn ds-send-btn"
              disabled={busy || !commentText.trim()}
              aria-label={ar ? 'إرسال التعليق' : 'Send comment'}
            >
              <SendIcon size={16} />
            </button>
          </form>
        </div>
      )}
    </article>
  );
}
