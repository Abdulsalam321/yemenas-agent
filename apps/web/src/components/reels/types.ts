export type ReelAudience = 'public' | 'followers' | 'friends' | 'only_me';

export type ReelAspectRatio = '9:16' | '16:9' | '1:1' | '4:5';

export type ReelReactionType = 'like' | 'love' | 'haha' | 'wow' | 'sad' | 'angry';

export type ReelReportReason =
  | 'spam'
  | 'harassment'
  | 'hate_speech'
  | 'misinformation'
  | 'inappropriate'
  | 'copyright'
  | 'other';

export const REEL_DURATION_MIN_SECONDS = 1;
export const REEL_DURATION_MAX_SECONDS = 180;
export const REEL_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const REEL_DURATION_ERROR_AR = 'عذراً، لا يمكن أن تتجاوز مدة الريلز 3 دقائق.';

export const REEL_REACTIONS_LIST: ReadonlyArray<{
  type: ReelReactionType;
  emoji: string;
  ar: string;
  en: string;
}> = [
  { type: 'like', emoji: '👍', ar: 'أعجبني', en: 'Like' },
  { type: 'love', emoji: '❤️', ar: 'أحببته', en: 'Love' },
  { type: 'haha', emoji: '😂', ar: 'أضحكني', en: 'Haha' },
  { type: 'wow', emoji: '😮', ar: 'أدهشني', en: 'Wow' },
  { type: 'sad', emoji: '😢', ar: 'أحزنني', en: 'Sad' },
  { type: 'angry', emoji: '😡', ar: 'أغضبني', en: 'Angry' },
];

export const REEL_REACTION_META: Record<ReelReactionType, { emoji: string; ar: string; en: string }> = {
  like: { emoji: '👍', ar: 'أعجبني', en: 'Like' },
  love: { emoji: '❤️', ar: 'أحببته', en: 'Love' },
  haha: { emoji: '😂', ar: 'أضحكني', en: 'Haha' },
  wow: { emoji: '😮', ar: 'أدهشني', en: 'Wow' },
  sad: { emoji: '😢', ar: 'أحزنني', en: 'Sad' },
  angry: { emoji: '😡', ar: 'أغضبني', en: 'Angry' },
};

export interface ReelAuthorDto {
  id: string;
  username: string;
  fullName: string;
  avatarMediaId: string | null;
  accountVisibility: 'public' | 'private';
  viewerFollowStatus: 'none' | 'pending' | 'active';
  isSelf: boolean;
}

export interface ReelDto {
  id: string;
  author: ReelAuthorDto;
  videoMediaId: string;
  videoUrl: string;
  coverMediaId: string | null;
  coverUrl: string | null;
  caption: string | null;
  hashtags: string[];
  audioTitle: string;
  durationSeconds: number;
  aspectRatio: ReelAspectRatio;
  audience: ReelAudience;
  status: 'draft' | 'published' | 'removed' | 'under_review';
  viewsCount: number;
  likesCount: number;
  commentsCount: number;
  sharesCount: number;
  savesCount: number;
  replaysCount: number;
  viewerHasLiked: boolean;
  viewerReaction?: ReelReactionType | null;
  viewerHasSaved: boolean;
  canEdit: boolean;
  canDelete: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ReelCommentDto {
  id: string;
  reelId: string;
  parentCommentId: string | null;
  author: {
    id: string;
    username: string;
    fullName: string;
    avatarMediaId: string | null;
  };
  commentText: string;
  isEdited?: boolean;
  likesCount?: number;
  reactionBreakdown?: Record<ReelReactionType, number>;
  viewerHasLiked?: boolean;
  viewerReaction?: ReelReactionType | null;
  canEdit?: boolean;
  canDelete: boolean;
  createdAt: string;
  replies: ReelCommentDto[];
}

export function formatVideoClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}
