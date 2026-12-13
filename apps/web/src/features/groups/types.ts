import type { MediaAssetItem } from '../../components/ui/MediaGrid';
import type { ReactionType } from '../../components/ui/ReactionBar';

export interface GroupRuleDto {
  id: string;
  title: string;
  description: string | null;
  sortOrder: number;
}

export interface GroupManagedByDto {
  id: string;
  username: string;
  fullName: string;
  avatarMediaId: string | null;
}

export interface GroupSummaryDto {
  id: string;
  name: string;
  description: string | null;
  coverMediaId: string | null;
  category: string | null;
  locationText: string | null;
  privacyType: 'public' | 'private';
  visibility: 'visible' | 'hidden';
  requirePostApproval: boolean;
  allowAnonymousPosts: boolean;
  status: string;
  membersCount: number;
  postsCount: number;
  postsLastWeekCount: number;
  pendingRequestsCount: number;
  pendingPostsCount: number;
  viewerMembershipStatus: string | null;
  viewerRole: 'admin' | 'moderator' | 'member' | null;
  managedBy: GroupManagedByDto | null;
  memberAvatars: Array<{ id: string; fullName: string; username: string; avatarMediaId: string | null }>;
  rules: GroupRuleDto[];
  createdAt: string;
}

export interface GroupMemberDto {
  userId: string;
  username: string;
  fullName: string;
  avatarMediaId: string | null;
  memberRole: 'member' | 'moderator' | 'admin';
  membershipStatus: string;
  requestedAt: string;
}

export interface GroupPostPollOptionDto {
  id: string;
  text: string;
  votesCount: number;
  viewerVoted: boolean;
}

export interface GroupPostPollDto {
  id: string;
  question: string;
  allowMultiple: boolean;
  totalVotes: number;
  options: GroupPostPollOptionDto[];
}

export interface GroupPostDto {
  id: string;
  groupId: string;
  groupName: string;
  groupPrivacy: 'public' | 'private';
  author: {
    id: string;
    username: string;
    fullName: string;
    avatarMediaId: string | null;
    accountVisibility: 'public' | 'private';
  };
  bodyText: string | null;
  postType: 'text' | 'media' | 'share';
  audience: 'public' | 'followers' | 'friends' | 'only_me';
  status: string;
  isEdited: boolean;
  isPinned: boolean;
  pinnedAt: string | null;
  isAnonymous: boolean;
  isSaved: boolean;
  commentsCount: number;
  reactionsCount: number;
  sharesCount: number;
  reactionBreakdown: Record<ReactionType, number>;
  viewerReaction: ReactionType | null;
  media: MediaAssetItem[];
  poll: GroupPostPollDto | null;
  sharedPost: null;
  canEdit: boolean;
  canDelete: boolean;
  canShare: boolean;
  canPin: boolean;
  createdAt: string;
}

export interface GroupMediaGalleryItemDto extends MediaAssetItem {
  postId: string;
  authorName: string;
  createdAt: string;
}

export interface GroupEventDto {
  id: string;
  groupId: string;
  title: string;
  description: string | null;
  locationText: string;
  startsAt: string;
  category: string;
  attendeesCount: number;
  viewerRsvp: 'going' | 'interested' | null;
  creator: { id: string; username: string; fullName: string; avatarMediaId: string | null };
  createdAt: string;
}

export const GROUP_CATEGORIES = [
  { id: '', ar: 'الكل', en: 'All' },
  { id: 'تقنية وبرمجة', ar: 'تقنية وبرمجة', en: 'Tech & Coding' },
  { id: 'مجتمع محلي', ar: 'مجتمع محلي', en: 'Local Community' },
  { id: 'تعليم وثقافة', ar: 'تعليم وثقافة', en: 'Education & Culture' },
  { id: 'تجارة وأعمال', ar: 'تجارة وأعمال', en: 'Business & Trade' },
  { id: 'رياضة وهوايات', ar: 'رياضة وهوايات', en: 'Sports & Hobbies' },
  { id: 'فن وتصوير', ar: 'فن وتصوير', en: 'Art & Photography' },
] as const;
