'use client';

import React, { useRef, useState } from 'react';
import { formatCompactCount } from '../../lib/format';
import { Lang } from '../../lib/i18n';
import { BookmarkIcon, CommentIcon, ShareIcon, ThumbUpIcon } from '../Icons';

export type ReactionType = 'like' | 'love' | 'haha' | 'wow' | 'sad' | 'angry';

export const REACTION_META: Record<ReactionType, { emoji: string; ar: string; en: string; accent: string }> = {
  like: { emoji: '👍', ar: 'إعجاب', en: 'Like', accent: 'var(--yamna-primary)' },
  love: { emoji: '❤️', ar: 'أحببته', en: 'Love', accent: 'var(--yamna-primary)' },
  haha: { emoji: '😂', ar: 'هاها', en: 'Haha', accent: 'var(--yamna-accent-gold)' },
  wow: { emoji: '😮', ar: 'واو', en: 'Wow', accent: 'var(--yamna-accent-gold)' },
  sad: { emoji: '😢', ar: 'حزين', en: 'Sad', accent: 'var(--yamna-text-secondary)' },
  angry: { emoji: '😡', ar: 'غاضب', en: 'Angry', accent: 'var(--yamna-primary-dark)' },
};

const REACTION_ORDER: ReactionType[] = ['like', 'love', 'haha', 'wow', 'sad', 'angry'];

export function ReactionSummaryCluster({
  breakdown,
  total,
  lang,
}: {
  breakdown: Record<ReactionType, number>;
  total: number;
  lang: Lang;
}) {
  if (total <= 0) return <span className="ds-stat-muted" />;

  const topTypes = REACTION_ORDER.filter((t) => (breakdown[t] || 0) > 0)
    .sort((a, b) => (breakdown[b] || 0) - (breakdown[a] || 0))
    .slice(0, 3);

  return (
    <span className="ds-reaction-cluster">
      <span className="ds-emoji-stack" aria-hidden="true">
        {topTypes.map((type) => (
          <span key={type} className="ds-emoji-chip">
            {REACTION_META[type].emoji}
          </span>
        ))}
      </span>
      <span className="ds-stat-count">{formatCompactCount(total, lang)}</span>
    </span>
  );
}

export interface ReactionActionBarProps {
  lang: Lang;
  viewerReaction: ReactionType | null;
  canShare: boolean;
  isSaved?: boolean;
  busy?: boolean;
  onReact: (type: ReactionType) => void;
  onToggleComments: () => void;
  onToggleShare: () => void;
  onToggleSave?: () => void;
}

export function ReactionActionBar({
  lang,
  viewerReaction,
  canShare,
  isSaved = false,
  busy = false,
  onReact,
  onToggleComments,
  onToggleShare,
  onToggleSave,
}: ReactionActionBarProps) {
  const ar = lang === 'ar';
  const [trayOpen, setTrayOpen] = useState(false);
  const closeTimer = useRef<number | null>(null);
  const holdTimer = useRef<number | null>(null);

  const openTray = () => {
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
    setTrayOpen(true);
  };

  const scheduleClose = () => {
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setTrayOpen(false), 180);
  };

  const activeMeta = viewerReaction ? REACTION_META[viewerReaction] : null;

  return (
    <div className="ds-post-actions">
      {/* Primary Like Button + Floating Hover/Long-Press Reaction Tray */}
      <div
        className="ds-react-trigger-wrap"
        onMouseEnter={openTray}
        onMouseLeave={scheduleClose}
      >
        {trayOpen && (
          <div className="ds-reaction-tray" role="menu" aria-label={ar ? 'اختر تفاعلًا' : 'Choose reaction'}>
            {REACTION_ORDER.map((type) => {
              const meta = REACTION_META[type];
              return (
                <button
                  key={type}
                  type="button"
                  role="menuitem"
                  className={`ds-tray-emoji ${viewerReaction === type ? 'selected' : ''}`}
                  title={ar ? meta.ar : meta.en}
                  disabled={busy}
                  onClick={() => {
                    setTrayOpen(false);
                    onReact(type);
                  }}
                >
                  <span>{meta.emoji}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="ds-react-split">
          <button
            type="button"
            className={`ds-action-btn ${viewerReaction ? 'reacted' : ''}`}
            aria-pressed={Boolean(viewerReaction)}
            disabled={busy}
            onClick={() => onReact(viewerReaction ?? 'like')}
            onTouchStart={() => {
              holdTimer.current = window.setTimeout(() => setTrayOpen(true), 350);
            }}
            onTouchEnd={() => {
              if (holdTimer.current) window.clearTimeout(holdTimer.current);
            }}
          >
            {activeMeta ? (
              <span className="ds-action-emoji">{activeMeta.emoji}</span>
            ) : (
              <ThumbUpIcon size={18} />
            )}
            <span>{activeMeta ? (ar ? activeMeta.ar : activeMeta.en) : ar ? 'أعجبني' : 'Like'}</span>
          </button>

          <button
            type="button"
            className="ds-tray-toggle-btn"
            aria-label={ar ? 'المزيد من التفاعلات' : 'More reactions'}
            aria-expanded={trayOpen}
            disabled={busy}
            onClick={() => setTrayOpen((v) => !v)}
          >
            ▾
          </button>
        </div>
      </div>

      {/* Comment Trigger */}
      <button type="button" className="ds-action-btn" onClick={onToggleComments}>
        <CommentIcon size={18} />
        <span>{ar ? 'تعليق' : 'Comment'}</span>
      </button>

      {/* Share Trigger */}
      {canShare && (
        <button type="button" className="ds-action-btn" onClick={onToggleShare}>
          <ShareIcon size={18} />
          <span>{ar ? 'مشاركة' : 'Share'}</span>
        </button>
      )}

      {/* Save / Bookmark Trigger (Exact home.jpg 4th action!) */}
      {onToggleSave && (
        <button
          type="button"
          className={`ds-action-btn ${isSaved ? 'reacted' : ''}`}
          aria-pressed={isSaved}
          disabled={busy}
          onClick={onToggleSave}
        >
          <BookmarkIcon size={18} filled={isSaved} />
          <span>{isSaved ? (ar ? 'محفوظ' : 'Saved') : ar ? 'حفظ' : 'Save'}</span>
        </button>
      )}
    </div>
  );
}
