export type ReelAudience = 'public' | 'followers' | 'friends' | 'only_me';

export type ReelAspectRatio = '9:16' | '16:9' | '1:1' | '4:5';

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
