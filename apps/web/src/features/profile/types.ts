export interface UserMiniDto {
  id: string;
  username: string;
  fullName: string;
  avatarMediaId?: string | null;
  accountVisibility: 'public' | 'private';
  mutualFriendsCount?: number;
}

export interface PrivacySettingsDto {
  whoCanSendFriendRequests: 'everyone' | 'friends_of_friends' | 'no_one';
  whoCanMessage: 'everyone' | 'friends_only' | 'message_requests';
  whoCanSeeFriendsList: 'public' | 'friends' | 'only_me';
  defaultPostAudience: 'public' | 'followers' | 'friends' | 'only_me';
  showOnlinePresence: boolean;
  whoCanSeeLastSeen?: 'friends' | 'nobody';
  sendReadReceipts?: boolean;
  whoCanCall?: 'friends_only' | 'accepted_chats' | 'no_one';
}

export type RelationshipStatusKey =
  | 'single'
  | 'in_relationship'
  | 'engaged'
  | 'married'
  | 'complicated'
  | 'prefer_not_to_say';

export interface ProfileViewDto {
  id: string;
  username: string;
  fullName: string;
  bio: string | null;
  avatarMediaId: string | null;
  coverMediaId: string | null;
  city: string | null;
  hometown: string | null;
  workTitle: string | null;
  education: string | null;
  relationshipStatus: RelationshipStatusKey | null;
  profileCategory: string | null;
  websiteUrl: string | null;
  pinnedPostId: string | null;
  accountVisibility: 'public' | 'private';
  joinedAt: string;
  isSelf: boolean;
  friendsPreview: Array<{
    id: string;
    username: string;
    fullName: string;
    avatarMediaId: string | null;
  }>;
  stats: {
    friendsCount: number | null;
    followersCount: number;
    followingCount: number;
  };
  mutualFriendsCount: number | null;
  relationship: {
    isFriend: boolean;
    viewerFollowStatus: 'none' | 'pending' | 'active';
    targetFollowsViewer: boolean;
    friendRequest: { id: string; direction: 'outgoing' | 'incoming' } | null;
  } | null;
  access: {
    canViewConnections: boolean;
    canViewFriendsList: boolean;
    canSendFriendRequest: boolean;
    canFollow: boolean;
  };
}

export interface FriendRequestItemDto {
  requestId: string;
  direction: 'incoming' | 'outgoing';
  createdAt: string;
  user: UserMiniDto;
}

export interface FollowRequestItemDto {
  createdAt: string;
  user: UserMiniDto;
}

export interface BlockItemDto {
  blockedAt: string;
  user: UserMiniDto;
}

export const RELATIONSHIP_LABELS: Record<RelationshipStatusKey, { ar: string; en: string }> = {
  single: { ar: 'أعزب / عزباء', en: 'Single' },
  in_relationship: { ar: 'مرتبط', en: 'In a relationship' },
  engaged: { ar: 'مخطوب', en: 'Engaged' },
  married: { ar: 'متزوج', en: 'Married' },
  complicated: { ar: 'الأمر معقّد', en: "It's complicated" },
  prefer_not_to_say: { ar: 'أفضّل عدم التحديد', en: 'Prefer not to say' },
};

export const PROFILE_CATEGORIES = [
  { id: '', ar: '— بدون تصنيف —', en: '— No category —' },
  { id: 'منشئ محتوى رقمي', ar: 'منشئ محتوى رقمي', en: 'Digital creator' },
  { id: 'مطوّر ومهندس برمجيات', ar: 'مطوّر ومهندس برمجيات', en: 'Software engineer' },
  { id: 'شخصية عامة', ar: 'شخصية عامة', en: 'Public figure' },
  { id: 'رائد أعمال', ar: 'رائد أعمال', en: 'Entrepreneur' },
  { id: 'فنان ومصوّر', ar: 'فنان ومصوّر', en: 'Artist & photographer' },
  { id: 'طالب وباحث', ar: 'طالب وباحث', en: 'Student & researcher' },
  { id: 'صحفي وكاتب', ar: 'صحفي وكاتب', en: 'Journalist & writer' },
] as const;
