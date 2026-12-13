'use client';

import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangleIcon,
  BanIcon,
  BuildingIcon,
  CalendarIcon,
  CameraIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  EditIcon,
  EyeIcon,
  GlobeIcon,
  HeartIcon,
  HomeIcon,
  ImageIcon,
  LockIcon,
  MapPinIcon,
  MessageCircleIcon,
  MoreHorizontalIcon,
  PlusIcon,
  ReelsIcon,
  SearchIcon,
  ShareIcon,
  ShieldIcon,
  SlidersIcon,
  TrashIcon,
  UserCheckIcon,
  UserPlusIcon,
  UsersIcon,
  VerifiedBlueBadge,
  XIcon,
} from '../../../components/Icons';
import { useRealtime } from '../../../components/RealtimeProvider';
import { useLiveRoomSubscriptions } from '../../../hooks/useLiveRoomSubscriptions';
import { useReportContent } from '../../reports/ReportProvider';
import { formatVideoClock, ReelDto } from '../../../components/reels/types';
import type { PeerMini } from '../../../components/SocialHubPanels';
import { Avatar } from '../../../components/ui/Avatar';
import { EmptyState } from '../../../components/ui/EmptyState';
import { MediaAssetItem, MediaGrid } from '../../../components/ui/MediaGrid';
import { CommentItemDto, PostAudience, PostCard, PostCardData, RevisionItemDto } from '../../../components/ui/PostCard';
import type { ReactionType } from '../../../components/ui/ReactionBar';
import { PostCardSkeleton, ProfileHeroSkeleton } from '../../../components/ui/Skeleton';
import { apiRequest, apiUploadMedia, YamnaApiError } from '../../../lib/api';
import { formatCompactCount, formatFullDateTime, formatRelativeTime } from '../../../lib/format';
import type { Lang } from '../../../lib/i18n';
import { useMediaBlobUrl } from '../../../lib/media-cache';
import { isAbortLikeError } from '../../../lib/query-client';
import { queryKeys } from '../../../lib/query-keys';
import { isPlainLeftClick, profileHref } from '../../../lib/routes';
import {
  BlockItemDto,
  FollowRequestItemDto,
  FriendRequestItemDto,
  PrivacySettingsDto,
  ProfileViewDto,
  RELATIONSHIP_LABELS,
  UserMiniDto,
} from '../types';
import { EditProfileModal, EditProfilePayload } from './EditProfileModal';
import { ProfilePostComposer } from './ProfilePostComposer';

type ProfileTabId = 'posts' | 'about' | 'friends' | 'photos' | 'reels' | 'privacy';
type AboutSectionId = 'overview' | 'work_edu' | 'places' | 'contact' | 'relationship';
type FriendsSubTab = 'friends' | 'followers' | 'following' | 'requests' | 'discover';

export interface ProfileWorkspaceProps {
  lang: Lang;
  token: string;
  initialUsername?: string | null;
  defaultTab?: ProfileTabId;
  currentUser: {
    id: string;
    username: string;
    fullName: string;
    bio?: string | null;
    avatarMediaId?: string | null;
    coverMediaId?: string | null;
    city?: string | null;
    workTitle?: string | null;
    websiteUrl?: string | null;
    accountVisibility: string;
    roles?: string[];
  };
  onUserUpdated: () => Promise<void>;
  onNavigateProfile?: (username: string) => void;
  onOpenCreateStory?: () => void;
  onOpenChatWith?: (peer: PeerMini) => void;
  onOpenReel?: (reelId?: string | null) => void;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

function PhotoSquareThumb({
  asset,
  token,
  onClick,
}: {
  asset: MediaAssetItem;
  token: string;
  onClick: () => void;
}) {
  const url = useMediaBlobUrl(asset.mediaType === 'image' ? asset.id : null, token);
  return (
    <button type="button" className="ym-prof-photo-thumb" onClick={onClick} aria-label={`Photo ${asset.id}`}>
      {asset.mediaType === 'image' && url ? <img src={url} alt="" loading="lazy" /> : <div className="ym-grp-recent-vid">🎬</div>}
    </button>
  );
}

function ImageLightboxModal({
  mediaId,
  token,
  title,
  onClose,
}: {
  mediaId: string;
  token: string;
  title: string;
  onClose: () => void;
}) {
  const url = useMediaBlobUrl(mediaId, token);
  return (
    <div
      className="fb-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ym-prof-lightbox-box">
        <button type="button" className="ym-prof-lightbox-close" onClick={onClose} aria-label="Close">
          <XIcon size={20} />
        </button>
        {url ? <img src={url} alt={title} className="ym-prof-lightbox-img" /> : <div className="ds-skel" style={{ width: 320, height: 320 }} />}
      </div>
    </div>
  );
}

export function ProfileWorkspace({
  lang,
  token,
  initialUsername,
  defaultTab = 'posts',
  currentUser,
  onUserUpdated,
  onNavigateProfile,
  onOpenCreateStory,
  onOpenChatWith,
  onOpenReel,
  onFeedback,
}: ProfileWorkspaceProps) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const { isUserOnline, isSelfOnline, refreshPresence } = useRealtime();
  const { openReport } = useReportContent();

  const [activeUsername, setActiveUsername] = useState<string>(initialUsername || currentUser.username);
  const [profileTab, setProfileTab] = useState<ProfileTabId>(defaultTab);
  const [aboutSection, setAboutSection] = useState<AboutSectionId>('overview');
  const [friendsSubTab, setFriendsSubTab] = useState<FriendsSubTab>('friends');
  const [postsViewMode, setPostsViewMode] = useState<'list' | 'grid'>('list');
  const [postSearch, setPostSearch] = useState('');
  const [friendsSearch, setFriendsSearch] = useState('');

  // Quick inline bio edit & modals
  const [editingBioInline, setEditingBioInline] = useState(false);
  const [inlineBioDraft, setInlineBioDraft] = useState('');
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [lightbox, setLightbox] = useState<{ mediaId: string; title: string } | null>(null);
  const [friendsMenuOpen, setFriendsMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  // Per-post drawers
  const [openComments, setOpenComments] = useState<Record<string, boolean>>({});
  const [revisionsByPost, setRevisionsByPost] = useState<Record<string, RevisionItemDto[]>>({});

  // Action busy flags
  const [busy, setBusy] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState<'avatar' | 'cover' | null>(null);

  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (initialUsername) {
      setActiveUsername(initialUsername);
      setProfileTab(defaultTab);
      setFriendsMenuOpen(false);
      setMoreMenuOpen(false);
    }
  }, [initialUsername, defaultTab]);

  useEffect(() => {
    setProfileTab(defaultTab);
  }, [defaultTab]);

  const handleErr = useCallback(
    (err: unknown) => {
      if (isAbortLikeError(err)) return;
      if (err instanceof YamnaApiError) {
        onFeedback('error', `[${err.code}] ${err.localized(lang)}`);
      } else if (err instanceof Error) {
        onFeedback('error', err.message);
      }
    },
    [lang, onFeedback],
  );

  const openUserProfile = useCallback(
    (username: string) => {
      setActiveUsername(username);
      setProfileTab('posts');
      setFriendsMenuOpen(false);
      setMoreMenuOpen(false);
      onNavigateProfile?.(username);
      if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [onNavigateProfile],
  );

  // =========================================================================
  // INDEPENDENT PARALLEL TANSTACK QUERIES (Eliminates Skeleton Race Bug!)
  // =========================================================================

  const profileQuery = useQuery<ProfileViewDto>({
    queryKey: ['profiles', 'detail', activeUsername],
    enabled: Boolean(token && activeUsername),
    staleTime: 15_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<ProfileViewDto>(`/profiles/${encodeURIComponent(activeUsername)}`, {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const postsQuery = useQuery<PostCardData[]>({
    queryKey: ['profiles', 'posts', activeUsername],
    enabled: Boolean(token && activeUsername),
    staleTime: 15_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<PostCardData[]>(`/profiles/${encodeURIComponent(activeUsername)}/posts?limit=30`, {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const reelsQuery = useQuery<ReelDto[]>({
    queryKey: ['profiles', 'reels', activeUsername],
    enabled: Boolean(token && activeUsername),
    staleTime: 25_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<ReelDto[]>(`/profiles/${encodeURIComponent(activeUsername)}/reels`, {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const privacyQuery = useQuery<PrivacySettingsDto>({
    queryKey: queryKeys.profiles.privacy(),
    enabled: Boolean(token),
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<PrivacySettingsDto>('/privacy', { token, lang, signal });
      return res.data;
    },
  });

  const incomingFriendsQuery = useQuery<FriendRequestItemDto[]>({
    queryKey: queryKeys.friends.incoming(),
    enabled: Boolean(token),
    staleTime: 20_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<FriendRequestItemDto[]>('/friends/requests?direction=incoming', { token, lang, signal });
      return res.data;
    },
  });

  const outgoingFriendsQuery = useQuery<FriendRequestItemDto[]>({
    queryKey: ['friends', 'requests', 'outgoing'],
    enabled: Boolean(token && profileTab === 'friends' && friendsSubTab === 'requests'),
    staleTime: 20_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<FriendRequestItemDto[]>('/friends/requests?direction=outgoing', { token, lang, signal });
      return res.data;
    },
  });

  const followRequestsQuery = useQuery<FollowRequestItemDto[]>({
    queryKey: ['follows', 'requests'],
    enabled: Boolean(token),
    staleTime: 25_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<FollowRequestItemDto[]>('/follows/requests', { token, lang, signal });
      return res.data;
    },
  });

  const blocksQuery = useQuery<BlockItemDto[]>({
    queryKey: ['blocks', 'list'],
    enabled: Boolean(token && profileTab === 'privacy'),
    staleTime: 30_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<BlockItemDto[]>('/blocks', { token, lang, signal });
      return res.data;
    },
  });

  const connectionsKind = friendsSubTab === 'followers' || friendsSubTab === 'following' ? friendsSubTab : 'friends';
  const connectionsQuery = useQuery<UserMiniDto[]>({
    queryKey: ['profiles', 'connections', activeUsername, connectionsKind],
    enabled: Boolean(token && activeUsername && profileTab === 'friends' && ['friends', 'followers', 'following'].includes(friendsSubTab)),
    staleTime: 20_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<UserMiniDto[]>(
        `/profiles/${encodeURIComponent(activeUsername)}/${connectionsKind}`,
        { token, lang, signal },
      );
      return res.data;
    },
  });

  const directoryQuery = useQuery<UserMiniDto[]>({
    queryKey: ['profiles', 'discover', friendsSearch],
    enabled: Boolean(token && profileTab === 'friends' && friendsSubTab === 'discover'),
    staleTime: 25_000,
    queryFn: async ({ signal }) => {
      const q = friendsSearch.trim();
      const res = await apiRequest<UserMiniDto[]>(
        `/profiles${q ? `?q=${encodeURIComponent(q)}` : '?limit=30'}`,
        { token, lang, signal },
      );
      return res.data;
    },
  });

  const profile = profileQuery.data ?? null;
  const profilePosts = postsQuery.data ?? [];
  const profileReels = reelsQuery.data ?? [];
  const privacy = privacyQuery.data ?? {
    whoCanSendFriendRequests: 'everyone',
    whoCanMessage: 'message_requests',
    whoCanSeeFriendsList: 'friends',
    defaultPostAudience: 'friends',
    showOnlinePresence: false,
  };
  const incomingFriends = incomingFriendsQuery.data ?? [];
  const outgoingFriends = outgoingFriendsQuery.data ?? [];
  const followRequests = followRequestsQuery.data ?? [];
  const blocks = blocksQuery.data ?? [];
  const totalRequestsCount = incomingFriends.length + followRequests.length;

  const coverBlobUrl = useMediaBlobUrl(profile?.coverMediaId ?? null, token);

  // Ordered posts (Pinned Profile Post first!) + inline search filter
  const orderedPosts = useMemo(() => {
    let list = [...profilePosts];
    if (postSearch.trim()) {
      const needle = postSearch.trim().toLowerCase();
      list = list.filter((p) => (p.bodyText ?? '').toLowerCase().includes(needle));
    }
    if (profile?.pinnedPostId) {
      list.sort((a, b) => {
        if (a.id === profile.pinnedPostId) return -1;
        if (b.id === profile.pinnedPostId) return 1;
        return 0;
      });
    }
    return list;
  }, [profilePosts, postSearch, profile?.pinnedPostId]);

  const allProfileMedia: MediaAssetItem[] = useMemo(
    () => profilePosts.flatMap((p) => p.media),
    [profilePosts],
  );

  // Auto-subscribe to live post & reel rooms so reactions/comments on Profile update without refresh
  const liveProfileRooms = useMemo(
    () => [
      ...orderedPosts.slice(0, 25).map((p) => `post:${p.id}`),
      ...(reelsQuery.data ?? []).slice(0, 10).map((r) => `reel:${r.id}`),
    ],
    [orderedPosts, reelsQuery.data],
  );
  useLiveRoomSubscriptions(liveProfileRooms, 35);

  // Prefetch preview comments for top 6 visible profile posts with comments + open drawers
  const commentPostIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [pid, isOpen] of Object.entries(openComments)) {
      if (isOpen) ids.add(pid);
    }
    let cnt = 0;
    for (const p of orderedPosts) {
      if (p.commentsCount > 0 && cnt < 6) {
        ids.add(p.id);
        cnt += 1;
      }
    }
    return Array.from(ids);
  }, [openComments, orderedPosts]);

  const commentQueries = useQueries({
    queries: commentPostIds.map((postId) => ({
      queryKey: queryKeys.feed.comments(postId),
      enabled: Boolean(token),
      staleTime: 25_000,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const res = await apiRequest<CommentItemDto[]>(`/posts/${postId}/comments`, { token, lang, signal });
        return res.data;
      },
    })),
  });

  const commentsByPost = useMemo(() => {
    const map: Record<string, CommentItemDto[]> = {};
    commentPostIds.forEach((pid, idx) => {
      const d = commentQueries[idx]?.data;
      if (d) map[pid] = d;
    });
    return map;
  }, [commentPostIds, commentQueries]);

  // =========================================================================
  // MUTATIONS & HANDLERS
  // =========================================================================

  const refreshProfileAll = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['profiles', 'detail', activeUsername] }),
      queryClient.invalidateQueries({ queryKey: ['profiles', 'posts', activeUsername] }),
      queryClient.invalidateQueries({ queryKey: ['profiles', 'connections', activeUsername] }),
      queryClient.invalidateQueries({ queryKey: queryKeys.friends.all }),
      queryClient.invalidateQueries({ queryKey: ['follows', 'requests'] }),
      queryClient.invalidateQueries({ queryKey: ['blocks', 'list'] }),
    ]);
  }, [queryClient, activeUsername]);

  const onSaveFullProfile = async (payload: EditProfilePayload) => {
    setBusy(true);
    try {
      await apiRequest('/profiles/me', {
        method: 'PATCH',
        token,
        lang,
        body: payload,
      });
      setEditModalOpen(false);
      await onUserUpdated();
      await refreshProfileAll();
      onFeedback('success', ar ? 'تم تحديث ملفك الشخصي بنجاح.' : 'Profile updated successfully.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onSaveInlineBio = async () => {
    setBusy(true);
    try {
      await apiRequest('/profiles/me', {
        method: 'PATCH',
        token,
        lang,
        body: { bio: inlineBioDraft.trim() || null },
      });
      setEditingBioInline(false);
      await onUserUpdated();
      await refreshProfileAll();
      onFeedback('success', ar ? 'تم تحديث النبذة المختصرة.' : 'Bio updated.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onQuickUploadPhoto = async (kind: 'avatar' | 'cover', file: File) => {
    setUploadingPhoto(kind);
    setBusy(true);
    try {
      const up = await apiUploadMedia<MediaAssetItem>(file, token, lang);
      await apiRequest('/profiles/me', {
        method: 'PATCH',
        token,
        lang,
        body: kind === 'avatar' ? { avatarMediaId: up.data.id } : { coverMediaId: up.data.id },
      });
      await onUserUpdated();
      await refreshProfileAll();
      onFeedback(
        'success',
        kind === 'avatar'
          ? (ar ? 'تم تحديث صورة الملف الشخصي.' : 'Profile picture updated.')
          : (ar ? 'تم تحديث صورة الغلاف.' : 'Cover photo updated.'),
      );
    } catch (err) {
      handleErr(err);
    } finally {
      setUploadingPhoto(null);
      setBusy(false);
    }
  };

  const onRemovePhoto = async (kind: 'avatar' | 'cover') => {
    setBusy(true);
    try {
      await apiRequest('/profiles/me', {
        method: 'PATCH',
        token,
        lang,
        body: kind === 'avatar' ? { avatarMediaId: null } : { coverMediaId: null },
      });
      await onUserUpdated();
      await refreshProfileAll();
      onFeedback('success', kind === 'avatar' ? (ar ? 'تمت إزالة الصورة.' : 'Avatar removed.') : (ar ? 'تمت إزالة الغلاف.' : 'Cover removed.'));
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onTogglePinProfilePost = async (postId: string, currentlyPinned: boolean) => {
    setBusy(true);
    try {
      await apiRequest('/profiles/me', {
        method: 'PATCH',
        token,
        lang,
        body: { pinnedPostId: currentlyPinned ? null : postId },
      });
      await refreshProfileAll();
      onFeedback(
        'success',
        currentlyPinned
          ? (ar ? 'تمت إزالة تثبيت المنشور من الملف الشخصي.' : 'Post unpinned from profile.')
          : (ar ? 'تم تثبيت المنشور في أعلى ملفك الشخصي.' : 'Post pinned to top of profile.'),
      );
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onPublishProfilePost = async (payload: { bodyText: string; mediaAssetIds: string[]; audience: PostAudience }) => {
    setBusy(true);
    try {
      await apiRequest('/posts', {
        method: 'POST',
        token,
        lang,
        body: {
          ...(payload.bodyText ? { bodyText: payload.bodyText } : {}),
          ...(payload.mediaAssetIds.length > 0 ? { mediaAssetIds: payload.mediaAssetIds } : {}),
          audience: payload.audience,
        },
      });
      await Promise.all([
        refreshProfileAll(),
        queryClient.invalidateQueries({ queryKey: queryKeys.feed.all }),
      ]);
      onFeedback('success', ar ? 'تم نشر المنشور في ملفك الشخصي.' : 'Published on your profile.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const runSocialAction = async (fn: () => Promise<unknown>, okAr: string, okEn: string) => {
    setBusy(true);
    try {
      await fn();
      setFriendsMenuOpen(false);
      setMoreMenuOpen(false);
      await refreshProfileAll();
      onFeedback('success', ar ? okAr : okEn);
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onUpdatePrivacy = async (patch: Partial<PrivacySettingsDto>) => {
    setBusy(true);
    try {
      const res = await apiRequest<PrivacySettingsDto>('/privacy', {
        method: 'PATCH',
        token,
        lang,
        body: patch,
      });
      queryClient.setQueryData(queryKeys.profiles.privacy(), res.data);
      if (patch.showOnlinePresence !== undefined) refreshPresence();
      onFeedback('success', ar ? 'تم حفظ إعدادات الخصوصية.' : 'Privacy settings saved.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  // Post card interactions
  const onReactPost = async (postId: string, reactionType: ReactionType) => {
    try {
      await apiRequest('/reactions', {
        method: 'PUT',
        token,
        lang,
        body: { targetType: 'post', targetId: postId, reactionType },
      });
      await queryClient.invalidateQueries({ queryKey: ['profiles', 'posts', activeUsername] });
    } catch (err) {
      handleErr(err);
    }
  };

  const onSaveEditPost = async (postId: string, bodyText: string) => {
    setBusy(true);
    try {
      await apiRequest(`/posts/${postId}`, { method: 'PATCH', token, lang, body: { bodyText } });
      await queryClient.invalidateQueries({ queryKey: ['profiles', 'posts', activeUsername] });
      onFeedback('success', ar ? 'تم تعديل المنشور.' : 'Post updated.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onDeletePost = async (postId: string) => {
    setBusy(true);
    try {
      await apiRequest(`/posts/${postId}`, { method: 'DELETE', token, lang });
      await refreshProfileAll();
      onFeedback('success', ar ? 'تم حذف المنشور.' : 'Post deleted.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onLoadRevisions = async (postId: string) => {
    try {
      const res = await apiRequest<RevisionItemDto[]>(`/posts/${postId}/revisions`, { token, lang });
      setRevisionsByPost((prev) => ({ ...prev, [postId]: res.data }));
    } catch (err) {
      handleErr(err);
    }
  };

  const onSharePost = async (originalPostId: string, caption: string) => {
    setBusy(true);
    try {
      await apiRequest('/posts', {
        method: 'POST',
        token,
        lang,
        body: {
          sharedPostId: originalPostId,
          ...(caption.trim() ? { bodyText: caption.trim() } : {}),
          audience: 'public',
        },
      });
      await refreshProfileAll();
      onFeedback('success', ar ? 'تمت مشاركة المنشور.' : 'Post shared.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onToggleSavePost = async (postId: string, currentlySaved: boolean) => {
    try {
      await apiRequest(`/posts/${postId}/save`, { method: currentlySaved ? 'DELETE' : 'POST', token, lang });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['profiles', 'posts', activeUsername] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.savedPosts.all }),
      ]);
      onFeedback('success', currentlySaved ? (ar ? 'أُزيل من المحفوظات.' : 'Unsaved.') : (ar ? 'تم الحفظ في المحفوظات.' : 'Saved.'));
    } catch (err) {
      handleErr(err);
    }
  };

  const onAddComment = async (postId: string, text: string, parentCommentId?: string) => {
    try {
      await apiRequest(`/posts/${postId}/comments`, {
        method: 'POST',
        token,
        lang,
        body: { commentText: text, ...(parentCommentId ? { parentCommentId } : {}) },
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.feed.comments(postId) }),
        queryClient.invalidateQueries({ queryKey: ['profiles', 'posts', activeUsername] }),
      ]);
    } catch (err) {
      handleErr(err);
    }
  };

  const onEditComment = async (postId: string, commentId: string, commentText: string) => {
    try {
      await apiRequest(`/comments/${commentId}`, {
        method: 'PATCH',
        token,
        lang,
        body: { commentText },
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.feed.comments(postId) });
    } catch (err) {
      handleErr(err);
    }
  };

  const onDeleteComment = async (postId: string, commentId: string) => {
    try {
      await apiRequest(`/comments/${commentId}`, { method: 'DELETE', token, lang });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.feed.comments(postId) }),
        queryClient.invalidateQueries({ queryKey: ['profiles', 'posts', activeUsername] }),
      ]);
    } catch (err) {
      handleErr(err);
    }
  };

  const onReactComment = async (postId: string, commentId: string, reactionType: ReactionType = 'like') => {
    try {
      await apiRequest('/reactions', {
        method: 'PUT',
        token,
        lang,
        body: { targetType: 'comment', targetId: commentId, reactionType },
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.feed.comments(postId) });
    } catch (err) {
      handleErr(err);
    }
  };

  const copyProfileUrl = () => {
    if (!profile) return;
    const url = `${window.location.origin}${profileHref(profile.username)}`;
    void navigator.clipboard?.writeText(url);
    setMoreMenuOpen(false);
    onFeedback('success', ar ? 'تم نسخ رابط الملف الشخصي.' : 'Profile link copied.');
  };

  const filteredConnections = useMemo(() => {
    const raw = connectionsQuery.data ?? [];
    if (!friendsSearch.trim()) return raw;
    const q = friendsSearch.trim().toLowerCase();
    return raw.filter((u) => u.fullName.toLowerCase().includes(q) || u.username.toLowerCase().includes(q));
  }, [connectionsQuery.data, friendsSearch]);

  const relationshipLabel = profile?.relationshipStatus
    ? (ar ? RELATIONSHIP_LABELS[profile.relationshipStatus]?.ar : RELATIONSHIP_LABELS[profile.relationshipStatus]?.en)
    : null;

  const isOnlineNow = profile
    ? profile.isSelf
      ? isSelfOnline && privacy.showOnlinePresence
      : isUserOnline(profile.id)
    : false;

  return (
    <div className="ym-prof-page">
      {/* =====================================================================
       * 1. FACEBOOK-EXACT PROFILE HERO (Cover + Overlapping Avatar + Tabs)
       * ===================================================================== */}
      {profileQuery.isPending && !profile ? (
        <ProfileHeroSkeleton />
      ) : !profile ? (
        <EmptyState
          icon={<UsersIcon size={30} />}
          title={ar ? 'الملف الشخصي غير متاح' : 'Profile Unavailable'}
          description={ar ? 'قد يكون الحساب محجوبًا أو غير موجود.' : 'This profile may be restricted or unavailable.'}
          action={
            <button type="button" className="btn btn-primary btn-sm" onClick={() => openUserProfile(currentUser.username)}>
              {ar ? 'العودة إلى ملفي الشخصي' : 'Return to My Profile'}
            </button>
          }
        />
      ) : (
        <section className="card ym-prof-hero">
          {/* Hidden Upload Inputs */}
          {profile.isSelf && (
            <>
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void onQuickUploadPhoto('avatar', f);
                }}
              />
              <input
                ref={coverInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void onQuickUploadPhoto('cover', f);
                }}
              />
            </>
          )}

          {/* Cinematic Cover Banner */}
          <div className="ym-prof-cover">
            {coverBlobUrl && (
              <button
                type="button"
                className="ym-prof-cover-click"
                aria-label={ar ? 'عرض صورة غلاف الملف الشخصي' : 'View profile cover photo'}
                onClick={() => profile.coverMediaId && setLightbox({ mediaId: profile.coverMediaId, title: profile.fullName })}
              >
                <img src={coverBlobUrl} alt={profile.fullName} className="ym-prof-cover-img" />
              </button>
            )}

            {!profile.isSelf && (
              <button
                type="button"
                className="ym-prof-cover-back"
                onClick={() => openUserProfile(currentUser.username)}
              >
                {ar ? '← ملفي الشخصي' : '← My Profile'}
              </button>
            )}

            {profile.isSelf && (
              <div className="ym-prof-cover-actions">
                <button
                  type="button"
                  className="ym-prof-cover-btn"
                  disabled={busy}
                  onClick={() => coverInputRef.current?.click()}
                >
                  <CameraIcon size={15} />
                  <span>
                    {uploadingPhoto === 'cover'
                      ? (ar ? 'جاري الرفع...' : 'Uploading...')
                      : profile.coverMediaId
                        ? (ar ? 'تعديل صورة الغلاف' : 'Edit Cover Photo')
                        : (ar ? 'إضافة صورة غلاف' : 'Add Cover Photo')}
                  </span>
                </button>
                {profile.coverMediaId && (
                  <button
                    type="button"
                    className="ym-prof-cover-btn"
                    disabled={busy}
                    aria-label={ar ? 'إزالة صورة الغلاف' : 'Remove cover photo'}
                    onClick={() => void onRemovePhoto('cover')}
                  >
                    <TrashIcon size={14} />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Facebook-Exact Identity Row (Overlapping Large Avatar + Name + Friend Stack + Actions) */}
          <div className="ym-prof-header-body">
            <div className="ym-prof-identity-group">
              <div className="ym-prof-avatar-ring">
                <button
                  type="button"
                  className="ym-prof-avatar-click"
                  aria-label={ar ? `صورة الملف الشخصي لـ ${profile.fullName}` : `${profile.fullName}'s profile picture`}
                  onClick={() => {
                    if (profile.avatarMediaId) setLightbox({ mediaId: profile.avatarMediaId, title: profile.fullName });
                    else if (profile.isSelf) avatarInputRef.current?.click();
                  }}
                >
                  <Avatar
                    name={profile.fullName}
                    mediaId={profile.avatarMediaId}
                    token={token}
                    size="xl"
                    goldRing={profile.isSelf && (currentUser.roles?.length ?? 0) > 0}
                    online={!profile.isSelf && isOnlineNow}
                  />
                </button>
                {profile.isSelf && (
                  <button
                    type="button"
                    className="ym-prof-avatar-cam"
                    disabled={busy}
                    aria-label={ar ? 'تغيير صورة الملف الشخصي' : 'Change profile picture'}
                    onClick={() => avatarInputRef.current?.click()}
                  >
                    <CameraIcon size={16} />
                  </button>
                )}
              </div>

              <div className="ym-prof-name-block">
                <div className="ym-prof-name-row">
                  <h1 className="ym-prof-fullname" dir="auto">{profile.fullName}</h1>
                  <VerifiedBlueBadge size={20} />
                  {isOnlineNow && (
                    <span className="ym-msg-online-pill">
                      <span className="ym-presence-dot online" aria-hidden="true" />
                      <span>{ar ? 'متصل الآن' : 'Online'}</span>
                    </span>
                  )}
                </div>

                <div className="ym-prof-subline">
                  <span className="mono">@{profile.username}</span>
                  {profile.profileCategory && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span dir="auto">{profile.profileCategory}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span className="ym-prof-vis-chip">
                    {profile.accountVisibility === 'private' ? <LockIcon size={12} /> : <GlobeIcon size={12} />}
                    <span>{profile.accountVisibility === 'private' ? (ar ? 'حساب خاص' : 'Private') : (ar ? 'حساب عام' : 'Public')}</span>
                  </span>
                </div>

                {/* Clickable Friends / Followers Counters (Clean, No Ugly Underlines!) */}
                <div className="ym-prof-stats-row">
                  <button
                    type="button"
                    className="ym-prof-stat-btn"
                    onClick={() => {
                      setFriendsSubTab('friends');
                      setProfileTab('friends');
                    }}
                  >
                    <strong>{profile.stats.friendsCount !== null ? formatCompactCount(profile.stats.friendsCount, lang) : '🔒'}</strong>{' '}
                    <span>{ar ? 'صديق' : 'friends'}</span>
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    className="ym-prof-stat-btn"
                    onClick={() => {
                      setFriendsSubTab('followers');
                      setProfileTab('friends');
                    }}
                  >
                    <strong>{formatCompactCount(profile.stats.followersCount, lang)}</strong>{' '}
                    <span>{ar ? 'متابع' : 'followers'}</span>
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    className="ym-prof-stat-btn"
                    onClick={() => {
                      setFriendsSubTab('following');
                      setProfileTab('friends');
                    }}
                  >
                    <strong>{formatCompactCount(profile.stats.followingCount, lang)}</strong>{' '}
                    <span>{ar ? 'يتابع' : 'following'}</span>
                  </button>
                  {profile.mutualFriendsCount !== null && !profile.isSelf && profile.mutualFriendsCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="badge badge-primary">
                        {profile.mutualFriendsCount} {ar ? 'مشترك' : 'mutual'}
                      </span>
                    </>
                  )}
                </div>

                {/* Facebook-Exact Overlapping Friends Avatar Stack */}
                {profile.friendsPreview.length > 0 && (
                  <button
                    type="button"
                    className="ym-grp-avatar-stack"
                    onClick={() => {
                      setFriendsSubTab('friends');
                      setProfileTab('friends');
                    }}
                    aria-label={ar ? 'عرض قائمة الأصدقاء' : 'View friends'}
                  >
                    {profile.friendsPreview.slice(0, 7).map((f) => (
                      <span key={f.id} className="ym-grp-stack-item">
                        <Avatar name={f.fullName} mediaId={f.avatarMediaId} token={token} size="xs" />
                      </span>
                    ))}
                  </button>
                )}
              </div>
            </div>

            {/* Facebook-Exact Primary Action Cluster */}
            <div className="ym-prof-actions">
              {profile.isSelf ? (
                <>
                  {onOpenCreateStory && (
                    <button type="button" className="btn btn-primary" onClick={onOpenCreateStory}>
                      <PlusIcon size={16} />
                      <span>{ar ? 'إضافة إلى القصة' : 'Add to Story'}</span>
                    </button>
                  )}
                  <button type="button" className="btn btn-secondary" onClick={() => setEditModalOpen(true)}>
                    <EditIcon size={15} />
                    <span>{ar ? 'تعديل الملف الشخصي' : 'Edit Profile'}</span>
                  </button>
                  <div className="fb-popover-anchor">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      aria-label={ar ? 'خيارات إضافية للملف الشخصي' : 'More profile options'}
                      aria-expanded={moreMenuOpen}
                      onClick={() => setMoreMenuOpen((v) => !v)}
                    >
                      <MoreHorizontalIcon size={17} />
                    </button>
                    {moreMenuOpen && (
                      <div className="ds-context-menu" role="menu">
                        <button type="button" role="menuitem" className="ds-context-item" onClick={copyProfileUrl}>
                          <ShareIcon size={15} />
                          <span>{ar ? 'نسخ رابط الملف الشخصي' : 'Copy profile link'}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="ds-context-item"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            setProfileTab('privacy');
                          }}
                        >
                          <ShieldIcon size={15} />
                          <span>{ar ? 'إعدادات الخصوصية والحظر' : 'Privacy & Blocking'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </>
              ) : profile.relationship ? (
                <>
                  {profile.relationship.isFriend ? (
                    <div className="fb-popover-anchor">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => setFriendsMenuOpen((v) => !v)}
                        aria-expanded={friendsMenuOpen}
                      >
                        <UserCheckIcon size={15} />
                        <span>{ar ? 'الأصدقاء' : 'Friends'}</span>
                        <ChevronDownIcon size={14} />
                      </button>
                      {friendsMenuOpen && (
                        <div className="ds-context-menu" role="menu">
                          <button
                            type="button"
                            role="menuitem"
                            className="ds-context-item danger"
                            disabled={busy}
                            onClick={() =>
                              void runSocialAction(
                                () => apiRequest(`/friends/${profile.id}`, { method: 'DELETE', token, lang }),
                                'تم إنهاء الصداقة.',
                                'Unfriended.',
                              )
                            }
                          >
                            <XIcon size={15} />
                            <span>{ar ? 'إلغاء الصداقة' : 'Unfriend'}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : profile.relationship.friendRequest?.direction === 'outgoing' ? (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={busy}
                      onClick={() =>
                        void runSocialAction(
                          () => apiRequest(`/friends/requests/${profile.relationship!.friendRequest!.id}`, { method: 'DELETE', token, lang }),
                          'تم إلغاء طلب الصداقة.',
                          'Friend request cancelled.',
                        )
                      }
                    >
                      {ar ? 'إلغاء الطلب' : 'Cancel Request'}
                    </button>
                  ) : profile.relationship.friendRequest?.direction === 'incoming' ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() =>
                        void runSocialAction(
                          () =>
                            apiRequest(`/friends/requests/${profile.relationship!.friendRequest!.id}/accept`, {
                              method: 'POST',
                              token,
                              lang,
                            }),
                          'تم قبول طلب الصداقة.',
                          'Friend request accepted.',
                        )
                      }
                    >
                      <UserCheckIcon size={15} />
                      <span>{ar ? 'قبول الصداقة' : 'Confirm Friend'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() =>
                        void runSocialAction(
                          () => apiRequest('/friends/requests', { method: 'POST', token, lang, body: { targetUserId: profile.id } }),
                          'تم إرسال طلب الصداقة.',
                          'Friend request sent.',
                        )
                      }
                    >
                      <UserPlusIcon size={15} />
                      <span>{ar ? 'إضافة صديق' : 'Add Friend'}</span>
                    </button>
                  )}

                  {onOpenChatWith && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() =>
                        onOpenChatWith({
                          id: profile.id,
                          username: profile.username,
                          fullName: profile.fullName,
                          avatarMediaId: profile.avatarMediaId,
                        })
                      }
                    >
                      <MessageCircleIcon size={15} />
                      <span>{ar ? 'رسالة' : 'Message'}</span>
                    </button>
                  )}

                  {profile.relationship.viewerFollowStatus === 'none' ? (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={busy}
                      onClick={() =>
                        void runSocialAction(
                          () => apiRequest(`/follows/${profile.id}`, { method: 'POST', token, lang }),
                          'تمت المتابعة.',
                          'Followed.',
                        )
                      }
                    >
                      {ar ? 'متابعة' : 'Follow'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={busy}
                      onClick={() =>
                        void runSocialAction(
                          () => apiRequest(`/follows/${profile.id}`, { method: 'DELETE', token, lang }),
                          'تم إلغاء المتابعة.',
                          'Unfollowed.',
                        )
                      }
                    >
                      {profile.relationship.viewerFollowStatus === 'pending'
                        ? (ar ? 'طلب متابعة معلّق' : 'Requested')
                        : (ar ? 'تتابعه ✓' : 'Following ✓')}
                    </button>
                  )}

                  <div className="fb-popover-anchor">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      aria-label={ar ? 'خيارات إضافية' : 'More options'}
                      aria-expanded={moreMenuOpen}
                      onClick={() => setMoreMenuOpen((v) => !v)}
                    >
                      <MoreHorizontalIcon size={17} />
                    </button>
                    {moreMenuOpen && (
                      <div className="ds-context-menu" role="menu">
                        <button type="button" role="menuitem" className="ds-context-item" onClick={copyProfileUrl}>
                          <ShareIcon size={15} />
                          <span>{ar ? 'نسخ رابط الملف' : 'Copy profile link'}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="ds-context-item danger"
                          data-report-profile-btn="true"
                          disabled={busy}
                          onClick={() => {
                            setMoreMenuOpen(false);
                            openReport({
                              targetType: 'user',
                              targetId: profile.id,
                              targetOwnerId: profile.id,
                              targetOwnerName: profile.fullName,
                              targetOwnerUsername: profile.username,
                              targetPreview: profile.bio ?? `@${profile.username}`,
                            });
                          }}
                        >
                          <AlertTriangleIcon size={15} />
                          <span>{ar ? 'إبلاغ عن هذا الحساب' : 'Report Profile'}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="ds-context-item danger"
                          disabled={busy}
                          onClick={() =>
                            void runSocialAction(
                              () => apiRequest(`/blocks/${profile.id}`, { method: 'POST', token, lang }),
                              'تم حظر المستخدم وإزالة جميع الروابط فورًا.',
                              'User blocked.',
                            )
                          }
                        >
                          <BanIcon size={15} />
                          <span>{ar ? 'حظر المستخدم' : 'Block User'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </>
              ) : null}
            </div>
          </div>

          {/* Facebook-Exact Horizontal Profile Tab Bar (WAI-ARIA tablist) */}
          <div className="ym-grp-tablist" role="tablist" aria-label={ar ? 'أقسام الملف الشخصي' : 'Profile sections'}>
            <button
              type="button"
              role="tab"
              aria-selected={profileTab === 'posts'}
              className={`ym-grp-tab ${profileTab === 'posts' ? 'active' : ''}`}
              onClick={() => setProfileTab('posts')}
            >
              {ar ? 'المنشورات' : 'Posts'}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={profileTab === 'about'}
              className={`ym-grp-tab ${profileTab === 'about' ? 'active' : ''}`}
              onClick={() => setProfileTab('about')}
            >
              {ar ? 'حول' : 'About'}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={profileTab === 'friends'}
              className={`ym-grp-tab ${profileTab === 'friends' ? 'active' : ''}`}
              onClick={() => setProfileTab('friends')}
            >
              {ar ? 'الأصدقاء' : 'Friends'}
              {profile.isSelf && totalRequestsCount > 0 && (
                <span className="ym-grp-tab-badge">{totalRequestsCount}</span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={profileTab === 'photos'}
              className={`ym-grp-tab ${profileTab === 'photos' ? 'active' : ''}`}
              onClick={() => setProfileTab('photos')}
            >
              {ar ? 'الصور' : 'Photos'}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={profileTab === 'reels'}
              className={`ym-grp-tab ${profileTab === 'reels' ? 'active' : ''}`}
              onClick={() => setProfileTab('reels')}
            >
              {ar ? 'ريلز' : 'Reels'}
            </button>
            {profile.isSelf && (
              <button
                type="button"
                role="tab"
                aria-selected={profileTab === 'privacy'}
                className={`ym-grp-tab ${profileTab === 'privacy' ? 'active' : ''}`}
                onClick={() => setProfileTab('privacy')}
              >
                <ShieldIcon size={14} />
                <span>{ar ? 'الخصوصية' : 'Privacy'}</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* =====================================================================
       * TAB 1: المنشورات — FACEBOOK 2-COLUMN ASYMMETRIC LAYOUT (Intro/Photos/Friends + Feed)
       * ===================================================================== */}
      {profile && profileTab === 'posts' && (
        <div className="ym-prof-posts-grid">
          {/* Sticky Start Column (~38%): Intro + Photos 3x3 + Friends 3x3 */}
          <aside className="ym-prof-intro-col">
            {/* Card 1: نبذة مختصرة (Intro) */}
            <section className="card ym-prof-side-card">
              <h2>{ar ? 'نبذة مختصرة' : 'Intro'}</h2>

              {editingBioInline ? (
                <div className="ym-prof-inline-bio-box">
                  <textarea
                    className="input"
                    dir={inlineBioDraft ? 'auto' : undefined}
                    rows={3}
                    maxLength={300}
                    autoFocus
                    placeholder={ar ? 'اكتب نبذة مختصرة عنك...' : 'Describe who you are...'}
                    value={inlineBioDraft}
                    onChange={(e) => setInlineBioDraft(e.target.value)}
                  />
                  <div className="row-inline" style={{ justifyContent: 'space-between', marginTop: '0.45rem' }}>
                    <span className="fb-label-hint">{300 - inlineBioDraft.length} {ar ? 'حرف متبقٍ' : 'chars left'}</span>
                    <div className="row-inline" style={{ gap: '0.35rem' }}>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditingBioInline(false)}>
                        {ar ? 'إلغاء' : 'Cancel'}
                      </button>
                      <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void onSaveInlineBio()}>
                        {ar ? 'حفظ' : 'Save'}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="ym-prof-bio-center">
                  {profile.bio ? (
                    <p dir="auto" className="ym-prof-bio-text">{profile.bio}</p>
                  ) : (
                    <p className="ym-prof-bio-empty">
                      {profile.isSelf
                        ? (ar ? 'أضف نبذة مختصرة لتعريف الناس بك.' : 'Add a short bio to tell people more about yourself.')
                        : (ar ? 'لم تُضف نبذة تعريفية بعد.' : 'No bio added yet.')}
                    </p>
                  )}
                  {profile.isSelf && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-block btn-sm"
                      onClick={() => {
                        setInlineBioDraft(profile.bio ?? '');
                        setEditingBioInline(true);
                      }}
                    >
                      {profile.bio ? (ar ? 'تعديل النبذة المختصرة' : 'Edit bio') : (ar ? 'إضافة نبذة مختصرة' : 'Add bio')}
                    </button>
                  )}
                </div>
              )}

              <ul className="ym-prof-facts-list">
                {profile.profileCategory && (
                  <li>
                    <ShieldIcon size={16} />
                    <span>
                      <strong>{ar ? 'ملف شخصي' : 'Profile'}</strong> · <span dir="auto">{profile.profileCategory}</span>
                    </span>
                  </li>
                )}
                {profile.workTitle && (
                  <li>
                    <BuildingIcon size={16} />
                    <span>
                      {ar ? 'يعمل لدى ' : 'Works at '}
                      <strong dir="auto">{profile.workTitle}</strong>
                    </span>
                  </li>
                )}
                {profile.education && (
                  <li>
                    <SlidersIcon size={16} />
                    <span>
                      {ar ? 'درس في ' : 'Studied at '}
                      <strong dir="auto">{profile.education}</strong>
                    </span>
                  </li>
                )}
                {profile.city && (
                  <li>
                    <HomeIcon size={16} />
                    <span>
                      {ar ? 'يقيم في ' : 'Lives in '}
                      <strong dir="auto">{profile.city}</strong>
                    </span>
                  </li>
                )}
                {profile.hometown && (
                  <li>
                    <MapPinIcon size={16} />
                    <span>
                      {ar ? 'من ' : 'From '}
                      <strong dir="auto">{profile.hometown}</strong>
                    </span>
                  </li>
                )}
                {relationshipLabel && (
                  <li>
                    <HeartIcon size={16} />
                    <span>{relationshipLabel}</span>
                  </li>
                )}
                {profile.websiteUrl && (
                  <li>
                    <GlobeIcon size={16} />
                    <a href={profile.websiteUrl} target="_blank" rel="noreferrer" className="mono">
                      {profile.websiteUrl.replace(/^https?:\/\//i, '')}
                    </a>
                  </li>
                )}
                <li>
                  <UsersIcon size={16} />
                  <span>
                    {ar
                      ? `يتابعه ${formatCompactCount(profile.stats.followersCount, lang)} شخص`
                      : `Followed by ${formatCompactCount(profile.stats.followersCount, lang)} people`}
                  </span>
                </li>
                <li>
                  <CalendarIcon size={16} />
                  <span>
                    {ar ? 'انضم إلى يمنا في ' : 'Joined '}
                    {new Date(profile.joinedAt).toLocaleDateString(ar ? 'ar-YE' : 'en-US', { month: 'long', year: 'numeric' })}
                  </span>
                </li>
              </ul>

              {profile.isSelf && (
                <button
                  type="button"
                  className="btn btn-secondary btn-block btn-sm"
                  style={{ marginTop: '0.8rem' }}
                  onClick={() => setEditModalOpen(true)}
                >
                  {ar ? 'تعديل التفاصيل' : 'Edit details'}
                </button>
              )}
            </section>

            {/* Card 2: الصور (Photos 3x3 Preview — Exact Facebook Widget) */}
            <section className="card ym-prof-side-card">
              <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.65rem' }}>
                <h2 style={{ margin: 0 }}>{ar ? 'الصور' : 'Photos'}</h2>
                <button
                  type="button"
                  className="fb-link-btn"
                  style={{ padding: 0, fontSize: '0.82rem' }}
                  onClick={() => setProfileTab('photos')}
                >
                  {ar ? 'عرض كل الصور' : 'See all photos'}
                </button>
              </div>
              {allProfileMedia.length === 0 ? (
                <p className="ds-rail-empty">{ar ? 'لم تُنشر صور في هذا الملف بعد.' : 'No photos posted yet.'}</p>
              ) : (
                <div className="ym-grp-recent-grid">
                  {allProfileMedia.slice(0, 9).map((asset) => (
                    <PhotoSquareThumb
                      key={asset.id}
                      asset={asset}
                      token={token}
                      onClick={() => setProfileTab('photos')}
                    />
                  ))}
                </div>
              )}
            </section>

            {/* Card 3: الأصدقاء (Friends 3x3 Preview — Exact Facebook Widget) */}
            <section className="card ym-prof-side-card">
              <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.2rem' }}>
                <h2 style={{ margin: 0 }}>{ar ? 'الأصدقاء' : 'Friends'}</h2>
                <button
                  type="button"
                  className="fb-link-btn"
                  style={{ padding: 0, fontSize: '0.82rem' }}
                  onClick={() => {
                    setFriendsSubTab('friends');
                    setProfileTab('friends');
                  }}
                >
                  {ar ? 'عرض كل الأصدقاء' : 'See all friends'}
                </button>
              </div>
              {profile.stats.friendsCount !== null && (
                <div style={{ fontSize: '0.82rem', color: 'var(--yamna-text-secondary)', marginBottom: '0.65rem' }}>
                  {formatCompactCount(profile.stats.friendsCount, lang)} {ar ? 'صديق' : 'friends'}
                </div>
              )}

              {!profile.access.canViewFriendsList ? (
                <p className="ds-rail-empty">
                  <LockIcon size={14} /> {ar ? 'قائمة الأصدقاء مخفية وفق إعدادات الخصوصية.' : 'Friends list is private.'}
                </p>
              ) : profile.friendsPreview.length === 0 ? (
                <p className="ds-rail-empty">{ar ? 'لا يوجد أصدقاء بعد.' : 'No friends yet.'}</p>
              ) : (
                <div className="ym-prof-friends-mini-grid">
                  {profile.friendsPreview.slice(0, 9).map((fr) => (
                    <a
                      key={fr.id}
                      href={profileHref(fr.username)}
                      className="ym-prof-friend-mini-tile"
                      onClick={(e) => {
                        if (!isPlainLeftClick(e)) return;
                        e.preventDefault();
                        openUserProfile(fr.username);
                      }}
                    >
                      <Avatar name={fr.fullName} mediaId={fr.avatarMediaId} token={token} size="lg" />
                      <span dir="auto">{fr.fullName}</span>
                    </a>
                  ))}
                </div>
              )}
            </section>
          </aside>

          {/* Main Posts Column (~62%) */}
          <div className="ym-prof-feed-col">
            {/* Profile Post Composer (Owner can post directly on their profile!) */}
            {profile.isSelf && (
              <ProfilePostComposer
                user={profile}
                defaultAudience={privacy.defaultPostAudience}
                lang={lang}
                token={token}
                busy={busy}
                onPublish={onPublishProfilePost}
                onFeedback={onFeedback}
              />
            )}

            {/* Facebook-Exact Posts Toolbar (Title + Search + List/Grid View Switcher) */}
            <div className="card ym-prof-posts-toolbar">
              <div className="row-inline" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.6rem', width: '100%' }}>
                <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800 }}>
                  {ar ? 'المنشورات' : 'Posts'}
                </h2>
                <div className="row-inline" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
                  <div className="ym-grp-inline-search" style={{ height: '34px' }}>
                    <SearchIcon size={14} />
                    <input
                      type="search"
                      dir={postSearch ? 'auto' : undefined}
                      placeholder={ar ? 'بحث في المنشورات...' : 'Search posts...'}
                      value={postSearch}
                      onChange={(e) => setPostSearch(e.target.value)}
                    />
                  </div>
                  <div className="ym-grp-sort-pills">
                    <button
                      type="button"
                      className={`ym-grp-sort-pill ${postsViewMode === 'list' ? 'active' : ''}`}
                      onClick={() => setPostsViewMode('list')}
                    >
                      {ar ? 'عرض القائمة' : 'List view'}
                    </button>
                    <button
                      type="button"
                      className={`ym-grp-sort-pill ${postsViewMode === 'grid' ? 'active' : ''}`}
                      onClick={() => setPostsViewMode('grid')}
                    >
                      {ar ? 'عرض الشبكة' : 'Grid view'}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {postsQuery.isPending ? (
              <PostCardSkeleton />
            ) : orderedPosts.length === 0 ? (
              <EmptyState
                icon={<UsersIcon size={28} />}
                title={postSearch ? (ar ? 'لا توجد منشورات مطابقة' : 'No matching posts') : (ar ? 'لا توجد منشورات ظاهرة هنا' : 'No visible posts yet')}
                description={
                  profile.isSelf
                    ? (ar ? 'اكتب أول منشور من الصندوق أعلاه ليظهر في ملفك الشخصي.' : 'Write your first post above to share on your profile.')
                    : (ar ? 'قد تكون منشورات هذا المستخدم مخصصة للأصدقاء أو المتابعين فقط.' : 'Posts may be restricted to friends or followers.')
                }
              />
            ) : postsViewMode === 'grid' ? (
              <div className="ym-prof-posts-grid-view">
                {orderedPosts.map((p) => (
                  <article key={p.id} className="card ym-prof-grid-post-tile">
                    {profile.pinnedPostId === p.id && (
                      <div className="ym-grp-pinned-ribbon">
                        <ShieldIcon size={12} /> <span>{ar ? 'منشور مثبّت' : 'Pinned'}</span>
                      </div>
                    )}
                    <div className="post-meta" style={{ marginBottom: '0.35rem' }}>
                      <span>{formatRelativeTime(p.createdAt, lang)}</span>
                      <span>·</span>
                      <span>{p.reactionsCount} {ar ? 'تفاعل' : 'reactions'}</span>
                      <span>·</span>
                      <span>{p.commentsCount} {ar ? 'تعليق' : 'comments'}</span>
                    </div>
                    {p.bodyText && (
                      <p dir="auto" className="ym-prof-grid-post-body">{p.bodyText}</p>
                    )}
                    {p.media.length > 0 && (
                      <MediaGrid media={p.media.slice(0, 1)} token={token} lang={lang} />
                    )}
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm btn-block"
                      style={{ marginTop: 'auto' }}
                      onClick={() => setPostsViewMode('list')}
                    >
                      {ar ? 'فتح المنشور الكامل' : 'Open full post'}
                    </button>
                  </article>
                ))}
              </div>
            ) : (
              <div className="stack" style={{ gap: '0.85rem' }}>
                {orderedPosts.map((p) => {
                  const isPinned = profile.pinnedPostId === p.id;
                  return (
                    <div key={p.id} className="ym-prof-post-wrapper">
                      {(isPinned || profile.isSelf) && (
                        <div className={`ym-prof-pin-bar ${isPinned ? 'is-pinned' : ''}`}>
                          {isPinned ? (
                            <span className="ym-grp-pinned-ribbon" style={{ marginBottom: 0 }}>
                              <ShieldIcon size={13} />
                              <span>{ar ? 'منشور مثبّت في أعلى الملف الشخصي' : 'Pinned Post'}</span>
                            </span>
                          ) : (
                            <span />
                          )}
                          {profile.isSelf && (
                            <button
                              type="button"
                              className="ds-text-action"
                              disabled={busy}
                              onClick={() => void onTogglePinProfilePost(p.id, isPinned)}
                            >
                              {isPinned ? (ar ? 'إلغاء التثبيت' : 'Unpin') : (ar ? 'تثبيت في أعلى الملف' : 'Pin to profile')}
                            </button>
                          )}
                        </div>
                      )}
                      <PostCard
                        post={p}
                        lang={lang}
                        token={token}
                        currentUser={currentUser}
                        busy={busy}
                        comments={commentsByPost[p.id] ?? []}
                        commentsOpen={Boolean(openComments[p.id])}
                        revisions={revisionsByPost[p.id]}
                        onInspectAuthor={openUserProfile}
                        onReact={onReactPost}
                        onSaveEdit={onSaveEditPost}
                        onDelete={onDeletePost}
                        onLoadRevisions={onLoadRevisions}
                        onShare={onSharePost}
                        onToggleSave={onToggleSavePost}
                        onToggleComments={(pid) => setOpenComments((prev) => ({ ...prev, [pid]: !prev[pid] }))}
                        onAddComment={onAddComment}
                        onEditComment={onEditComment}
                        onDeleteComment={onDeleteComment}
                        onReactComment={onReactComment}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* =====================================================================
       * TAB 2: حول — FACEBOOK 2-PANE STRUCTURED ABOUT DIRECTORY
       * ===================================================================== */}
      {profile && profileTab === 'about' && (
        <section className="card ym-prof-about-shell">
          <nav className="ym-prof-about-nav" aria-label={ar ? 'أقسام حول' : 'About sections'}>
            <h2 style={{ margin: '0 0 0.65rem', paddingInline: '0.65rem', fontSize: '1.12rem' }}>
              {ar ? 'حول' : 'About'}
            </h2>
            {(
              [
                { id: 'overview', ar: 'نظرة عامة', en: 'Overview' },
                { id: 'work_edu', ar: 'العمل والتعليم', en: 'Work and education' },
                { id: 'places', ar: 'الأماكن التي عشت فيها', en: 'Places lived' },
                { id: 'contact', ar: 'معلومات الاتصال والأساسية', en: 'Contact and basic info' },
                { id: 'relationship', ar: 'العلاقات والنشاط', en: 'Family and relationships' },
              ] as const
            ).map((sec) => (
              <button
                key={sec.id}
                type="button"
                className={`ym-prof-about-nav-btn ${aboutSection === sec.id ? 'active' : ''}`}
                onClick={() => setAboutSection(sec.id)}
              >
                {ar ? sec.ar : sec.en}
              </button>
            ))}
          </nav>

          <div className="ym-prof-about-content">
            <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.9rem' }}>
              <h3 style={{ margin: 0 }}>
                {aboutSection === 'overview'
                  ? (ar ? 'نظرة عامة' : 'Overview')
                  : aboutSection === 'work_edu'
                    ? (ar ? 'العمل والتعليم' : 'Work and Education')
                    : aboutSection === 'places'
                      ? (ar ? 'الأماكن التي عشت فيها' : 'Places Lived')
                      : aboutSection === 'contact'
                        ? (ar ? 'معلومات الاتصال والأساسية' : 'Contact & Basic Info')
                        : (ar ? 'العلاقات' : 'Relationships')}
              </h3>
              {profile.isSelf && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditModalOpen(true)}>
                  <EditIcon size={14} /> {ar ? 'تعديل' : 'Edit'}
                </button>
              )}
            </div>

            {(aboutSection === 'overview' || aboutSection === 'work_edu') && (
              <div className="ym-prof-about-items">
                <div className="ym-prof-about-row">
                  <div className="ym-prof-about-icon"><BuildingIcon size={18} /></div>
                  <div>
                    <strong dir="auto">{profile.workTitle || (ar ? 'لم يُضف مكان عمل بعد' : 'No workplace to show')}</strong>
                    <span>{ar ? 'العمل' : 'Work'}</span>
                  </div>
                </div>
                <div className="ym-prof-about-row">
                  <div className="ym-prof-about-icon"><SlidersIcon size={18} /></div>
                  <div>
                    <strong dir="auto">{profile.education || (ar ? 'لم يُضف تعليم بعد' : 'No schools to show')}</strong>
                    <span>{ar ? 'التعليم' : 'Education'}</span>
                  </div>
                </div>
              </div>
            )}

            {(aboutSection === 'overview' || aboutSection === 'places') && (
              <div className="ym-prof-about-items">
                <div className="ym-prof-about-row">
                  <div className="ym-prof-about-icon"><HomeIcon size={18} /></div>
                  <div>
                    <strong dir="auto">{profile.city || (ar ? 'لم تُحدد مدينة الإقامة بعد' : 'No current city to show')}</strong>
                    <span>{ar ? 'المدينة الحالية' : 'Current city'}</span>
                  </div>
                </div>
                <div className="ym-prof-about-row">
                  <div className="ym-prof-about-icon"><MapPinIcon size={18} /></div>
                  <div>
                    <strong dir="auto">{profile.hometown || (ar ? 'لم تُحدد البلدة الأصلية بعد' : 'No hometown to show')}</strong>
                    <span>{ar ? 'البلدة الأصلية' : 'Hometown'}</span>
                  </div>
                </div>
              </div>
            )}

            {(aboutSection === 'overview' || aboutSection === 'relationship') && (
              <div className="ym-prof-about-items">
                <div className="ym-prof-about-row">
                  <div className="ym-prof-about-icon"><HeartIcon size={18} /></div>
                  <div>
                    <strong>{relationshipLabel || (ar ? 'لا توجد معلومات علاقة للعرض' : 'No relationship info to show')}</strong>
                    <span>{ar ? 'الحالة الاجتماعية' : 'Relationship'}</span>
                  </div>
                </div>
              </div>
            )}

            {(aboutSection === 'overview' || aboutSection === 'contact') && (
              <div className="ym-prof-about-items">
                <div className="ym-prof-about-row">
                  <div className="ym-prof-about-icon"><GlobeIcon size={18} /></div>
                  <div>
                    {profile.websiteUrl ? (
                      <a href={profile.websiteUrl} target="_blank" rel="noreferrer" className="mono">
                        {profile.websiteUrl}
                      </a>
                    ) : (
                      <strong>{ar ? 'لا يوجد موقع إلكتروني مضاف' : 'No website added'}</strong>
                    )}
                    <span>{ar ? 'الموقع الإلكتروني' : 'Website'}</span>
                  </div>
                </div>
                <div className="ym-prof-about-row">
                  <div className="ym-prof-about-icon"><CalendarIcon size={18} /></div>
                  <div>
                    <strong>{formatFullDateTime(profile.joinedAt, lang)}</strong>
                    <span>{ar ? 'تاريخ الانضمام إلى يمنا' : 'Joined YAMNA'}</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* =====================================================================
       * TAB 3: الأصدقاء — FACEBOOK 2-COLUMN CARDS GRID + REQUESTS + DISCOVERY
       * ===================================================================== */}
      {profile && profileTab === 'friends' && (
        <section className="card">
          <div className="row-inline" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '0.85rem' }}>
            <h2 style={{ margin: 0 }}>{ar ? 'الأصدقاء والاتصالات' : 'Friends & Connections'}</h2>
            <div className="ym-grp-inline-search" style={{ minWidth: '220px' }}>
              <SearchIcon size={15} />
              <input
                type="search"
                dir={friendsSearch ? 'auto' : undefined}
                placeholder={ar ? 'ابحث بالاسم أو المعرّف...' : 'Search people...'}
                value={friendsSearch}
                onChange={(e) => setFriendsSearch(e.target.value)}
              />
            </div>
          </div>

          <div className="ym-grp-cat-chips" style={{ marginBottom: '1rem' }}>
            <button
              type="button"
              className={`ym-grp-cat-chip ${friendsSubTab === 'friends' ? 'active' : ''}`}
              onClick={() => setFriendsSubTab('friends')}
            >
              {ar ? 'كل الأصدقاء' : 'All Friends'}
            </button>
            <button
              type="button"
              className={`ym-grp-cat-chip ${friendsSubTab === 'followers' ? 'active' : ''}`}
              onClick={() => setFriendsSubTab('followers')}
            >
              {ar ? `المتابعون (${profile.stats.followersCount})` : `Followers (${profile.stats.followersCount})`}
            </button>
            <button
              type="button"
              className={`ym-grp-cat-chip ${friendsSubTab === 'following' ? 'active' : ''}`}
              onClick={() => setFriendsSubTab('following')}
            >
              {ar ? `يتابع (${profile.stats.followingCount})` : `Following (${profile.stats.followingCount})`}
            </button>
            {profile.isSelf && (
              <>
                <button
                  type="button"
                  className={`ym-grp-cat-chip ${friendsSubTab === 'requests' ? 'active' : ''}`}
                  onClick={() => setFriendsSubTab('requests')}
                >
                  {ar ? `طلبات الصداقة والمتابعة (${totalRequestsCount})` : `Requests (${totalRequestsCount})`}
                </button>
                <button
                  type="button"
                  className={`ym-grp-cat-chip ${friendsSubTab === 'discover' ? 'active' : ''}`}
                  onClick={() => setFriendsSubTab('discover')}
                >
                  {ar ? 'أشخاص قد تعرفهم' : 'People You May Know'}
                </button>
              </>
            )}
          </div>

          {friendsSubTab === 'requests' && profile.isSelf ? (
            <div className="stack" style={{ gap: '1rem' }}>
              <div>
                <h3 className="ym-grp-member-section-title">{ar ? `طلبات صداقة واردة (${incomingFriends.length})` : `Incoming Friend Requests (${incomingFriends.length})`}</h3>
                {incomingFriends.length === 0 ? (
                  <p style={{ color: 'var(--yamna-text-secondary)', fontSize: '0.88rem' }}>{ar ? 'لا توجد طلبات واردة.' : 'No incoming requests.'}</p>
                ) : (
                  <div className="ym-prof-friends-grid">
                    {incomingFriends.map((req) => (
                      <div key={req.requestId} className="ym-prof-friend-card">
                        <a
                          href={profileHref(req.user.username)}
                          className="ds-person-link"
                          style={{ flex: 1 }}
                          onClick={(e) => {
                            if (!isPlainLeftClick(e)) return;
                            e.preventDefault();
                            openUserProfile(req.user.username);
                          }}
                        >
                          <Avatar name={req.user.fullName} mediaId={req.user.avatarMediaId} token={token} size="md" />
                          <div>
                            <strong dir="auto">{req.user.fullName}</strong>
                            <div className="mono" style={{ fontSize: '0.76rem', color: 'var(--yamna-text-secondary)' }}>@{req.user.username}</div>
                          </div>
                        </a>
                        <div className="row-inline" style={{ gap: '0.35rem' }}>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busy}
                            onClick={() =>
                              void runSocialAction(
                                () => apiRequest(`/friends/requests/${req.requestId}/accept`, { method: 'POST', token, lang }),
                                'تم قبول الصداقة.',
                                'Accepted.',
                              )
                            }
                          >
                            <CheckCircleIcon size={14} /> {ar ? 'تأكيد' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={busy}
                            onClick={() =>
                              void runSocialAction(
                                () => apiRequest(`/friends/requests/${req.requestId}/reject`, { method: 'POST', token, lang }),
                                'تم رفض الطلب.',
                                'Declined.',
                              )
                            }
                          >
                            {ar ? 'حذف' : 'Delete'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {followRequests.length > 0 && (
                <div>
                  <h3 className="ym-grp-member-section-title">{ar ? `طلبات متابعة (${followRequests.length})` : `Follow Requests (${followRequests.length})`}</h3>
                  <div className="ym-prof-friends-grid">
                    {followRequests.map((fr) => (
                      <div key={fr.user.id} className="ym-prof-friend-card">
                        <div className="row-inline" style={{ gap: '0.55rem' }}>
                          <Avatar name={fr.user.fullName} mediaId={fr.user.avatarMediaId} token={token} size="md" />
                          <strong dir="auto">{fr.user.fullName}</strong>
                        </div>
                        <div className="row-inline" style={{ gap: '0.35rem' }}>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busy}
                            onClick={() =>
                              void runSocialAction(
                                () => apiRequest(`/follows/requests/${fr.user.id}/accept`, { method: 'POST', token, lang }),
                                'تم قبول المتابعة.',
                                'Follow approved.',
                              )
                            }
                          >
                            {ar ? 'قبول' : 'Approve'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={busy}
                            onClick={() =>
                              void runSocialAction(
                                () => apiRequest(`/follows/requests/${fr.user.id}/reject`, { method: 'POST', token, lang }),
                                'تم رفض المتابعة.',
                                'Declined.',
                              )
                            }
                          >
                            {ar ? 'رفض' : 'Decline'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {outgoingFriends.length > 0 && (
                <div>
                  <h3 className="ym-grp-member-section-title">{ar ? `طلبات صداقة مرسلة (${outgoingFriends.length})` : `Sent Requests (${outgoingFriends.length})`}</h3>
                  <div className="ym-prof-friends-grid">
                    {outgoingFriends.map((req) => (
                      <div key={req.requestId} className="ym-prof-friend-card">
                        <div className="row-inline" style={{ gap: '0.55rem' }}>
                          <Avatar name={req.user.fullName} mediaId={req.user.avatarMediaId} token={token} size="md" />
                          <strong dir="auto">{req.user.fullName}</strong>
                        </div>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={busy}
                          onClick={() =>
                            void runSocialAction(
                              () => apiRequest(`/friends/requests/${req.requestId}`, { method: 'DELETE', token, lang }),
                              'تم إلغاء الطلب.',
                              'Cancelled.',
                            )
                          }
                        >
                          {ar ? 'إلغاء الطلب' : 'Cancel'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : friendsSubTab === 'discover' ? (
            <div className="ym-prof-friends-grid">
              {(directoryQuery.data ?? []).map((u) => (
                <div key={u.id} className="ym-prof-friend-card">
                  <a
                    href={profileHref(u.username)}
                    className="ds-person-link"
                    style={{ flex: 1 }}
                    onClick={(e) => {
                      if (!isPlainLeftClick(e)) return;
                      e.preventDefault();
                      openUserProfile(u.username);
                    }}
                  >
                    <Avatar name={u.fullName} mediaId={u.avatarMediaId} token={token} size="md" online={isUserOnline(u.id)} />
                    <div>
                      <strong dir="auto">{u.fullName}</strong>
                      <div className="mono" style={{ fontSize: '0.76rem', color: 'var(--yamna-text-secondary)' }}>
                        @{u.username}
                        {(u.mutualFriendsCount ?? 0) > 0 ? ` · ${u.mutualFriendsCount} ${ar ? 'مشترك' : 'mutual'}` : ''}
                      </div>
                    </div>
                  </a>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy}
                    onClick={() =>
                      void runSocialAction(
                        () => apiRequest('/friends/requests', { method: 'POST', token, lang, body: { targetUserId: u.id } }),
                        'تم إرسال طلب الصداقة.',
                        'Friend request sent.',
                      )
                    }
                  >
                    <UserPlusIcon size={14} /> {ar ? 'إضافة' : 'Add'}
                  </button>
                </div>
              ))}
            </div>
          ) : connectionsQuery.isError ? (
            <div className="alert alert-warn">
              {ar ? 'هذه القائمة مخفية وفق إعدادات الخصوصية.' : 'This list is hidden by privacy settings.'}
            </div>
          ) : filteredConnections.length === 0 ? (
            <EmptyState
              icon={<UsersIcon size={28} />}
              title={ar ? 'لا توجد نتائج في هذه القائمة' : 'No connections to display'}
              description={ar ? 'يمكنك البحث أو استكشاف أشخاص جدد للتواصل معهم.' : 'Search or discover people to connect with.'}
            />
          ) : (
            <div className="ym-prof-friends-grid">
              {filteredConnections.map((u) => (
                <div key={u.id} className="ym-prof-friend-card">
                  <a
                    href={profileHref(u.username)}
                    className="ds-person-link"
                    style={{ flex: 1 }}
                    onClick={(e) => {
                      if (!isPlainLeftClick(e)) return;
                      e.preventDefault();
                      openUserProfile(u.username);
                    }}
                  >
                    <Avatar name={u.fullName} mediaId={u.avatarMediaId} token={token} size="md" online={isUserOnline(u.id)} />
                    <div>
                      <strong dir="auto">{u.fullName}</strong>
                      <div className="mono" style={{ fontSize: '0.76rem', color: 'var(--yamna-text-secondary)' }}>
                        @{u.username}
                      </div>
                    </div>
                  </a>
                  <div className="row-inline" style={{ gap: '0.35rem' }}>
                    {onOpenChatWith && u.id !== currentUser.id && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        aria-label={ar ? `مراسلة ${u.fullName}` : `Message ${u.fullName}`}
                        onClick={() =>
                          onOpenChatWith({
                            id: u.id,
                            username: u.username,
                            fullName: u.fullName,
                            avatarMediaId: u.avatarMediaId,
                          })
                        }
                      >
                        <MessageCircleIcon size={14} />
                      </button>
                    )}
                    {profile.isSelf && friendsSubTab === 'friends' && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={busy}
                        onClick={() =>
                          void runSocialAction(
                            () => apiRequest(`/friends/${u.id}`, { method: 'DELETE', token, lang }),
                            'تم إلغاء الصداقة.',
                            'Unfriended.',
                          )
                        }
                      >
                        {ar ? 'إلغاء' : 'Unfriend'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* =====================================================================
       * TAB 4: الصور — FULL MEDIA GALLERY WITH LIGHTBOX
       * ===================================================================== */}
      {profile && profileTab === 'photos' && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>
            <ImageIcon size={18} /> {ar ? `الصور والفيديو (${allProfileMedia.length})` : `Photos & Videos (${allProfileMedia.length})`}
          </h2>
          {allProfileMedia.length === 0 ? (
            <EmptyState
              icon={<ImageIcon size={28} />}
              title={ar ? 'لا توجد صور أو فيديوهات بعد' : 'No photos or videos yet'}
              description={ar ? 'ستظهر جميع الصور والفيديوهات المنشورة في هذا الملف الشخصي هنا.' : 'Photos and videos from posts will appear here.'}
            />
          ) : (
            <MediaGrid media={allProfileMedia} token={token} lang={lang} />
          )}
        </section>
      )}

      {/* =====================================================================
       * TAB 5: ريلز — 9:16 REELS GRID
       * ===================================================================== */}
      {profile && profileTab === 'reels' && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>
            <ReelsIcon size={18} /> {ar ? `مقاطع الريلز (${profileReels.length})` : `Reels (${profileReels.length})`}
          </h2>
          {profileReels.length === 0 ? (
            <EmptyState
              icon={<ReelsIcon size={28} />}
              title={ar ? 'لا توجد مقاطع ريلز منشورة بعد' : 'No Reels Yet'}
              description={ar ? 'ستظهر مقاطع الريلز القصيرة التي ينشرها هذا الحساب هنا.' : 'Short videos published by this account appear here.'}
            />
          ) : (
            <div className="rl-profile-grid">
              {profileReels.map((reel) => (
                <button
                  key={reel.id}
                  type="button"
                  className="rl-profile-tile"
                  onClick={() => onOpenReel?.(reel.id)}
                >
                  <div className="rl-profile-tile-bg">
                    <ReelsIcon size={28} />
                  </div>
                  <div className="rl-profile-tile-meta">
                    <span dir="auto" className="rl-profile-tile-caption">
                      {reel.caption || (ar ? 'مقطع ريلز' : 'Reel')}
                    </span>
                    <div className="rl-profile-tile-stats">
                      <span><EyeIcon size={12} /> {formatCompactCount(reel.viewsCount, lang)}</span>
                      <span>{formatVideoClock(reel.durationSeconds)}</span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {/* =====================================================================
       * TAB 6: الخصوصية والحظر — OWNER-ONLY PRIVACY BY DESIGN CONTROLS
       * ===================================================================== */}
      {profile && profile.isSelf && profileTab === 'privacy' && (
        <div className="stack" style={{ gap: '1rem' }}>
          <section className="card">
            <h2 style={{ marginTop: 0 }}>
              <ShieldIcon size={18} /> {ar ? 'إعدادات الخصوصية والأمان الاجتماعي' : 'Social Privacy Settings'}
            </h2>
            <div className="grid-2">
              <div className="form-group">
                <label>{ar ? 'من يمكنه إرسال طلب صداقة؟' : 'Who can send friend requests?'}</label>
                <select
                  className="select"
                  value={privacy.whoCanSendFriendRequests}
                  disabled={busy}
                  onChange={(e) =>
                    void onUpdatePrivacy({
                      whoCanSendFriendRequests: e.target.value as PrivacySettingsDto['whoCanSendFriendRequests'],
                    })
                  }
                >
                  <option value="everyone">{ar ? 'الجميع' : 'Everyone'}</option>
                  <option value="friends_of_friends">{ar ? 'أصدقاء الأصدقاء' : 'Friends of friends'}</option>
                  <option value="no_one">{ar ? 'لا أحد' : 'No one'}</option>
                </select>
              </div>
              <div className="form-group">
                <label>{ar ? 'من يمكنه مراسلتك؟' : 'Who can message you?'}</label>
                <select
                  className="select"
                  value={privacy.whoCanMessage}
                  disabled={busy}
                  onChange={(e) =>
                    void onUpdatePrivacy({
                      whoCanMessage: e.target.value as PrivacySettingsDto['whoCanMessage'],
                    })
                  }
                >
                  <option value="everyone">{ar ? 'الجميع' : 'Everyone'}</option>
                  <option value="message_requests">{ar ? 'طلبات الرسائل (موصى به)' : 'Message requests'}</option>
                  <option value="friends_only">{ar ? 'الأصدقاء فقط' : 'Friends only'}</option>
                </select>
              </div>
              <div className="form-group">
                <label>{ar ? 'من يمكنه رؤية قائمة أصدقائك؟' : 'Who can see your friends list?'}</label>
                <select
                  className="select"
                  value={privacy.whoCanSeeFriendsList}
                  disabled={busy}
                  onChange={(e) =>
                    void onUpdatePrivacy({
                      whoCanSeeFriendsList: e.target.value as PrivacySettingsDto['whoCanSeeFriendsList'],
                    })
                  }
                >
                  <option value="public">{ar ? 'الجميع' : 'Public'}</option>
                  <option value="friends">{ar ? 'الأصدقاء فقط' : 'Friends only'}</option>
                  <option value="only_me">{ar ? 'أنا فقط' : 'Only me'}</option>
                </select>
              </div>
              <div className="form-group">
                <label>{ar ? 'الجمهور الافتراضي لمنشوراتك' : 'Default post audience'}</label>
                <select
                  className="select"
                  value={privacy.defaultPostAudience}
                  disabled={busy}
                  onChange={(e) =>
                    void onUpdatePrivacy({
                      defaultPostAudience: e.target.value as PrivacySettingsDto['defaultPostAudience'],
                    })
                  }
                >
                  <option value="public">{ar ? 'عام' : 'Public'}</option>
                  <option value="friends">{ar ? 'الأصدقاء' : 'Friends'}</option>
                  <option value="followers">{ar ? 'المتابعون' : 'Followers'}</option>
                  <option value="only_me">{ar ? 'أنا فقط' : 'Only me'}</option>
                </select>
              </div>
            </div>

            <label className="checkbox-row" style={{ marginTop: '0.5rem' }}>
              <input
                type="checkbox"
                checked={privacy.showOnlinePresence}
                disabled={busy}
                onChange={(e) => void onUpdatePrivacy({ showOnlinePresence: e.target.checked })}
              />
              <span>{ar ? 'إظهار حالة الاتصال (متصل الآن) لأصدقائك' : 'Show online presence status to friends'}</span>
            </label>
          </section>

          <section className="card">
            <h2 style={{ marginTop: 0 }}>
              <BanIcon size={18} /> {ar ? `المستخدمون المحظورون (${blocks.length})` : `Blocked Users (${blocks.length})`}
            </h2>
            {blocks.length === 0 ? (
              <p style={{ color: 'var(--yamna-text-secondary)', margin: 0 }}>
                {ar ? 'قائمة الحظر فارغة.' : 'No blocked users.'}
              </p>
            ) : (
              <div className="ym-prof-friends-grid">
                {blocks.map((b) => (
                  <div key={b.user.id} className="ym-prof-friend-card">
                    <div className="row-inline" style={{ gap: '0.55rem' }}>
                      <Avatar name={b.user.fullName} mediaId={b.user.avatarMediaId} token={token} size="sm" />
                      <div>
                        <strong dir="auto">{b.user.fullName}</strong>
                        <div className="mono" style={{ fontSize: '0.75rem', color: 'var(--yamna-text-secondary)' }}>@{b.user.username}</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() =>
                        void runSocialAction(
                          () => apiRequest(`/blocks/${b.user.id}`, { method: 'DELETE', token, lang }),
                          'تم إلغاء الحظر.',
                          'Unblocked.',
                        )
                      }
                    >
                      {ar ? 'إلغاء الحظر' : 'Unblock'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Edit Profile Modal */}
      {editModalOpen && profile && profile.isSelf && (
        <EditProfileModal
          profile={profile}
          lang={lang}
          token={token}
          busy={busy}
          onClose={() => setEditModalOpen(false)}
          onSave={onSaveFullProfile}
          onFeedback={onFeedback}
        />
      )}

      {/* Avatar / Cover Lightbox */}
      {lightbox && (
        <ImageLightboxModal
          mediaId={lightbox.mediaId}
          token={token}
          title={lightbox.title}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  );
}
