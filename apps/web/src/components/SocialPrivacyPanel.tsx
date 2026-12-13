'use client';

import { useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest, apiUploadMedia, YamnaApiError } from '../lib/api';
import { formatFullDateTime } from '../lib/format';
import { Lang } from '../lib/i18n';
import { useMediaBlobUrl } from '../lib/media-cache';
import { queryKeys } from '../lib/query-keys';
import { useRealtime } from './RealtimeProvider';
import {
  BanIcon,
  BuildingIcon,
  CameraIcon,
  EditIcon,
  EyeIcon,
  GlobeIcon,
  HeartIcon,
  ImageIcon,
  LockIcon,
  MapPinIcon,
  MessageCircleIcon,
  MoreHorizontalIcon,
  ReelsIcon,
  SearchIcon,
  ShieldIcon,
  SlidersIcon,
  TrashIcon,
  UserCheckIcon,
  UserPlusIcon,
  UsersIcon,
  VerifiedBlueBadge,
} from './Icons';
import { PeerMini } from './SocialHubPanels';
import { formatVideoClock, ReelDto } from './reels/types';
import { Avatar } from './ui/Avatar';
import { EmptyState } from './ui/EmptyState';
import { MediaAssetItem, MediaGrid } from './ui/MediaGrid';
import { CommentItemDto, PostCard, PostCardData, RevisionItemDto } from './ui/PostCard';
import { ReactionType } from './ui/ReactionBar';
import { PostCardSkeleton, ProfileHeroSkeleton } from './ui/Skeleton';

interface UserMini {
  id: string;
  username: string;
  fullName: string;
  avatarMediaId?: string | null;
  accountVisibility: 'public' | 'private';
  mutualFriendsCount?: number;
}

interface PrivacySettings {
  whoCanSendFriendRequests: 'everyone' | 'friends_of_friends' | 'no_one';
  whoCanMessage: 'everyone' | 'friends_only' | 'message_requests';
  whoCanSeeFriendsList: 'public' | 'friends' | 'only_me';
  defaultPostAudience: 'public' | 'followers' | 'friends' | 'only_me';
  showOnlinePresence: boolean;
}

interface ProfileView {
  id: string;
  username: string;
  fullName: string;
  bio: string | null;
  avatarMediaId: string | null;
  coverMediaId: string | null;
  city: string | null;
  workTitle: string | null;
  websiteUrl: string | null;
  accountVisibility: 'public' | 'private';
  joinedAt: string;
  isSelf: boolean;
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

interface FriendRequestItem {
  requestId: string;
  direction: 'incoming' | 'outgoing';
  createdAt: string;
  user: UserMini;
}

interface FollowRequestItem {
  createdAt: string;
  user: UserMini;
}

interface BlockItem {
  blockedAt: string;
  user: UserMini;
}

export interface SocialPanelProps {
  lang: Lang;
  token: string;
  initialUsername?: string | null;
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
  onOpenChatWith?: (peer: PeerMini) => void;
  onOpenReel?: (reelId?: string | null) => void;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

type ProfileTab = 'posts' | 'reels' | 'media' | 'connections' | 'hub' | 'about';

export function SocialPrivacyPanel({
  lang,
  token,
  initialUsername,
  currentUser,
  onUserUpdated,
  onOpenChatWith,
  onOpenReel,
  onFeedback,
}: SocialPanelProps) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const { isUserOnline, isSelfOnline, refreshPresence } = useRealtime();
  const [busy, setBusy] = useState(false);
  const [profileLoading, setProfileLoading] = useState(true);
  const [postsLoading, setPostsLoading] = useState(true);

  const [activeUsername, setActiveUsername] = useState<string>(initialUsername || currentUser.username);
  const [profileTab, setProfileTab] = useState<ProfileTab>('posts');
  const [profile, setProfile] = useState<ProfileView | null>(null);
  const [profilePosts, setProfilePosts] = useState<PostCardData[]>([]);
  const [profileReels, setProfileReels] = useState<ReelDto[]>([]);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);

  // Per-post drawers inside Profile Posts tab
  const [commentsByPost, setCommentsByPost] = useState<Record<string, CommentItemDto[]>>({});
  const [openComments, setOpenComments] = useState<Record<string, boolean>>({});
  const [revisionsByPost, setRevisionsByPost] = useState<Record<string, RevisionItemDto[]>>({});

  // Connections sub-list
  const [connKind, setConnKind] = useState<'friends' | 'followers' | 'following'>('friends');
  const [connUsers, setConnUsers] = useState<UserMini[]>([]);
  const [connError, setConnError] = useState<string | null>(null);

  // Own profile editor + Profile/Cover Media + Privacy settings
  const [fullName, setFullName] = useState(currentUser.fullName);
  const [bio, setBio] = useState(currentUser.bio ?? '');
  const [city, setCity] = useState(currentUser.city ?? '');
  const [workTitle, setWorkTitle] = useState(currentUser.workTitle ?? '');
  const [websiteUrl, setWebsiteUrl] = useState(currentUser.websiteUrl ?? '');
  const [visibility, setVisibility] = useState<'public' | 'private'>(
    currentUser.accountVisibility === 'private' ? 'private' : 'public',
  );
  const [uploadingPhoto, setUploadingPhoto] = useState<'avatar' | 'cover' | null>(null);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);
  const coverBlobUrl = useMediaBlobUrl(profile?.coverMediaId ?? null, token);
  const [privacy, setPrivacy] = useState<PrivacySettings>({
    whoCanSendFriendRequests: 'everyone',
    whoCanMessage: 'message_requests',
    whoCanSeeFriendsList: 'friends',
    defaultPostAudience: 'friends',
    showOnlinePresence: false,
  });

  // Friends Hub & Directory
  const [searchQ, setSearchQ] = useState('');
  const [directory, setDirectory] = useState<UserMini[]>([]);
  const [incomingFriends, setIncomingFriends] = useState<FriendRequestItem[]>([]);
  const [outgoingFriends, setOutgoingFriends] = useState<FriendRequestItem[]>([]);
  const [followRequests, setFollowRequests] = useState<FollowRequestItem[]>([]);
  const [blocks, setBlocks] = useState<BlockItem[]>([]);

  useEffect(() => {
    if (initialUsername) {
      setActiveUsername(initialUsername);
      setProfileTab('posts');
    }
  }, [initialUsername]);

  const handleErr = useCallback(
    (err: unknown) => {
      if (err instanceof YamnaApiError) {
        onFeedback('error', `[${err.code}] ${err.localized(lang)}`);
      } else if (err instanceof Error) {
        onFeedback('error', err.message);
      }
    },
    [lang, onFeedback],
  );

  const loadHubData = useCallback(
    async (q = '') => {
      try {
        const [privRes, dirRes, inRes, outRes, folRes, blkRes] = await Promise.all([
          apiRequest<PrivacySettings>('/privacy', { token, lang }),
          apiRequest<UserMini[]>(`/profiles${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`, { token, lang }),
          apiRequest<FriendRequestItem[]>('/friends/requests?direction=incoming', { token, lang }),
          apiRequest<FriendRequestItem[]>('/friends/requests?direction=outgoing', { token, lang }),
          apiRequest<FollowRequestItem[]>('/follows/requests', { token, lang }),
          apiRequest<BlockItem[]>('/blocks', { token, lang }),
        ]);
        setPrivacy(privRes.data);
        setDirectory(dirRes.data);
        setIncomingFriends(inRes.data);
        setOutgoingFriends(outRes.data);
        setFollowRequests(folRes.data);
        setBlocks(blkRes.data);
      } catch (err) {
        handleErr(err);
      }
    },
    [token, lang, handleErr],
  );

  const loadProfileBundle = useCallback(
    async (username: string) => {
      setProfileLoading(true);
      setPostsLoading(true);
      setProfileMenuOpen(false);
      try {
        const pRes = await apiRequest<ProfileView>(`/profiles/${encodeURIComponent(username)}`, { token, lang });
        setProfile(pRes.data);
        if (pRes.data.isSelf) {
          setFullName(pRes.data.fullName);
          setBio(pRes.data.bio ?? '');
          setCity(pRes.data.city ?? '');
          setWorkTitle(pRes.data.workTitle ?? '');
          setWebsiteUrl(pRes.data.websiteUrl ?? '');
          setVisibility(pRes.data.accountVisibility);
        }
        try {
          const [postsRes, reelsRes] = await Promise.all([
            apiRequest<PostCardData[]>(`/profiles/${encodeURIComponent(username)}/posts?limit=20`, { token, lang }),
            apiRequest<ReelDto[]>(`/profiles/${encodeURIComponent(username)}/reels`, { token, lang }),
          ]);
          setProfilePosts(postsRes.data);
          setProfileReels(reelsRes.data);
        } catch {
          setProfilePosts([]);
          setProfileReels([]);
        }
      } catch (err) {
        setProfile(null);
        setProfilePosts([]);
        handleErr(err);
      } finally {
        setProfileLoading(false);
        setPostsLoading(false);
      }
    },
    [token, lang, handleErr],
  );

  const loadConnections = useCallback(
    async (username: string, kind: 'friends' | 'followers' | 'following') => {
      setConnError(null);
      try {
        const res = await apiRequest<UserMini[]>(`/profiles/${encodeURIComponent(username)}/${kind}`, { token, lang });
        setConnUsers(res.data);
      } catch (err) {
        setConnUsers([]);
        if (err instanceof YamnaApiError) {
          setConnError(err.localized(lang));
        } else {
          setConnError(ar ? 'تعذّر عرض هذه القائمة وفق إعدادات الخصوصية.' : 'List unavailable under privacy settings.');
        }
      }
    },
    [token, lang, ar],
  );

  useEffect(() => {
    void loadHubData(searchQ);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    void loadProfileBundle(activeUsername);
  }, [activeUsername, loadProfileBundle]);

  useEffect(() => {
    if (profileTab === 'connections' && profile) {
      void loadConnections(profile.username, connKind);
    }
  }, [profileTab, connKind, profile, loadConnections]);

  const openUserProfile = (username: string) => {
    setActiveUsername(username);
    setProfileTab('posts');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const runSocialAction = async (fn: () => Promise<void>, successAr: string, successEn: string) => {
    setBusy(true);
    try {
      await fn();
      await Promise.all([loadHubData(searchQ), loadProfileBundle(activeUsername)]);
      onFeedback('success', ar ? successAr : successEn);
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onUploadProfileImage = async (kind: 'avatar' | 'cover', file: File) => {
    setUploadingPhoto(kind);
    setBusy(true);
    try {
      const uploaded = await apiUploadMedia<MediaAssetItem>(file, token, lang);
      await apiRequest('/profiles/me', {
        method: 'PATCH',
        token,
        lang,
        body: kind === 'avatar' ? { avatarMediaId: uploaded.data.id } : { coverMediaId: uploaded.data.id },
      });
      await Promise.all([onUserUpdated(), loadHubData(searchQ), loadProfileBundle(currentUser.username)]);
      onFeedback(
        'success',
        kind === 'avatar'
          ? ar
            ? 'تم تحديث صورة البروفايل وحفظها في قاعدة البيانات بنجاح (مع تجريد EXIF).'
            : 'Profile photo updated and saved.'
          : ar
            ? 'تم تحديث صورة الغلاف وحفظها بنجاح.'
            : 'Cover photo updated and saved.',
      );
    } catch (err) {
      handleErr(err);
    } finally {
      setUploadingPhoto(null);
      setBusy(false);
    }
  };

  const onRemoveProfileImage = async (kind: 'avatar' | 'cover') => {
    setBusy(true);
    try {
      await apiRequest('/profiles/me', {
        method: 'PATCH',
        token,
        lang,
        body: kind === 'avatar' ? { avatarMediaId: null } : { coverMediaId: null },
      });
      await Promise.all([onUserUpdated(), loadHubData(searchQ), loadProfileBundle(currentUser.username)]);
      onFeedback(
        'success',
        kind === 'avatar'
          ? ar
            ? 'تمت إزالة صورة البروفايل.'
            : 'Profile photo removed.'
          : ar
            ? 'تمت إزالة صورة الغلاف.'
            : 'Cover photo removed.',
      );
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest<{ approvedPendingFollowers: number }>('/profiles/me', {
        method: 'PATCH',
        token,
        lang,
        body: {
          fullName,
          bio: bio.trim() || null,
          city: city.trim() || null,
          workTitle: workTitle.trim() || null,
          websiteUrl: websiteUrl.trim() || null,
          accountVisibility: visibility,
        },
      });
      await Promise.all([onUserUpdated(), loadHubData(searchQ), loadProfileBundle(currentUser.username)]);
      const extra =
        res.data.approvedPendingFollowers > 0
          ? ar
            ? ` (تم قبول ${res.data.approvedPendingFollowers} طلب متابعة تلقائيًا)`
            : ` (${res.data.approvedPendingFollowers} pending follow requests auto-approved)`
          : '';
      onFeedback('success', (ar ? 'تم تحديث ملفك الشخصي بنجاح.' : 'Profile updated.') + extra);
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onSavePrivacy = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest<PrivacySettings>('/privacy', {
        method: 'PATCH',
        token,
        lang,
        body: privacy,
      });
      setPrivacy(res.data);
      queryClient.setQueryData(queryKeys.profiles.privacy(), res.data);
      void refreshPresence();
      onFeedback('success', ar ? 'تم حفظ إعدادات الخصوصية المركزية.' : 'Central privacy settings saved.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  // --- Post Card Interactions inside Profile ---
  const onReactPost = async (postId: string, reactionType: ReactionType) => {
    setBusy(true);
    try {
      await apiRequest('/reactions', {
        method: 'PUT',
        token,
        lang,
        body: { targetType: 'post', targetId: postId, reactionType },
      });
      const updated = await apiRequest<PostCardData>(`/posts/${postId}`, { token, lang });
      setProfilePosts((prev) => prev.map((p) => (p.id === postId ? updated.data : p)));
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onSaveEdit = async (postId: string, bodyText: string) => {
    setBusy(true);
    try {
      const updated = await apiRequest<PostCardData>(`/posts/${postId}`, {
        method: 'PATCH',
        token,
        lang,
        body: { bodyText },
      });
      setProfilePosts((prev) => prev.map((p) => (p.id === postId ? updated.data : p)));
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
      setProfilePosts((prev) => prev.filter((p) => p.id !== postId));
      onFeedback('success', ar ? 'تم حذف المنشور.' : 'Post deleted.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onLoadRevisions = async (postId: string) => {
    setBusy(true);
    try {
      const res = await apiRequest<RevisionItemDto[]>(`/posts/${postId}/revisions`, { token, lang });
      setRevisionsByPost((prev) => ({ ...prev, [postId]: res.data }));
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onSharePost = async (originalPostId: string, caption: string) => {
    setBusy(true);
    try {
      await apiRequest('/posts', {
        method: 'POST',
        token,
        lang,
        body: { sharedPostId: originalPostId, ...(caption.trim() ? { bodyText: caption.trim() } : {}), audience: 'public' },
      });
      await loadProfileBundle(activeUsername);
      onFeedback('success', ar ? 'تمت مشاركة المنشور.' : 'Post shared.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const toggleComments = async (postId: string) => {
    if (openComments[postId]) {
      setOpenComments((prev) => ({ ...prev, [postId]: false }));
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<CommentItemDto[]>(`/posts/${postId}/comments`, { token, lang });
      setCommentsByPost((prev) => ({ ...prev, [postId]: res.data }));
      setOpenComments((prev) => ({ ...prev, [postId]: true }));
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onAddComment = async (postId: string, commentText: string, parentCommentId?: string) => {
    setBusy(true);
    try {
      await apiRequest(`/posts/${postId}/comments`, {
        method: 'POST',
        token,
        lang,
        body: { commentText, ...(parentCommentId ? { parentCommentId } : {}) },
      });
      const [cRes, pRes] = await Promise.all([
        apiRequest<CommentItemDto[]>(`/posts/${postId}/comments`, { token, lang }),
        apiRequest<PostCardData>(`/posts/${postId}`, { token, lang }),
      ]);
      setCommentsByPost((prev) => ({ ...prev, [postId]: cRes.data }));
      setProfilePosts((prev) => prev.map((p) => (p.id === postId ? pRes.data : p)));
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onDeleteComment = async (postId: string, commentId: string) => {
    setBusy(true);
    try {
      await apiRequest(`/comments/${commentId}`, { method: 'DELETE', token, lang });
      const [cRes, pRes] = await Promise.all([
        apiRequest<CommentItemDto[]>(`/posts/${postId}/comments`, { token, lang }),
        apiRequest<PostCardData>(`/posts/${postId}`, { token, lang }),
      ]);
      setCommentsByPost((prev) => ({ ...prev, [postId]: cRes.data }));
      setProfilePosts((prev) => prev.map((p) => (p.id === postId ? pRes.data : p)));
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onEditComment = async (postId: string, commentId: string, commentText: string) => {
    setBusy(true);
    try {
      await apiRequest(`/comments/${commentId}`, {
        method: 'PATCH',
        token,
        lang,
        body: { commentText },
      });
      const cRes = await apiRequest<CommentItemDto[]>(`/posts/${postId}/comments`, { token, lang });
      setCommentsByPost((prev) => ({ ...prev, [postId]: cRes.data }));
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onReactComment = async (postId: string, commentId: string, reactionType: ReactionType = 'like') => {
    setBusy(true);
    try {
      await apiRequest('/reactions', {
        method: 'PUT',
        token,
        lang,
        body: { targetType: 'comment', targetId: commentId, reactionType },
      });
      const cRes = await apiRequest<CommentItemDto[]>(`/posts/${postId}/comments`, { token, lang });
      setCommentsByPost((prev) => ({ ...prev, [postId]: cRes.data }));
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const allProfileMedia: MediaAssetItem[] = profilePosts.flatMap((p) => p.media);
  const totalRequestsCount = incomingFriends.length + followRequests.length;

  return (
    <div className="stack ym-profile-container">
      {/* =====================================================================
       * FACEBOOK-GRADE PROFILE HERO CARD (Cover + Overlapping Avatar + Tabs)
       * ===================================================================== */}
      {profileLoading ? (
        <ProfileHeroSkeleton />
      ) : !profile ? (
        <EmptyState
          icon={<UsersIcon size={28} />}
          title={ar ? 'الملف الشخصي غير متاح' : 'Profile Unavailable'}
          description={ar ? 'قد يكون الحساب محجوبًا أو غير موجود.' : 'This profile may be restricted or unavailable.'}
          action={
            <button type="button" className="btn btn-primary btn-sm" onClick={() => openUserProfile(currentUser.username)}>
              {ar ? 'العودة إلى ملفي الشخصي' : 'Return to My Profile'}
            </button>
          }
        />
      ) : (
        <section className="card ds-profile-hero">
          {/* Hidden File Inputs for Real Profile Avatar & Cover Uploads */}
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
                  if (f) void onUploadProfileImage('avatar', f);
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
                  if (f) void onUploadProfileImage('cover', f);
                }}
              />
            </>
          )}

          {/* Real Uploaded Cover Photo OR YAMNA Burgundy Architectural Cover */}
          <div className="ds-profile-cover">
            {coverBlobUrl && (
              <img src={coverBlobUrl} alt={profile.fullName} className="ds-profile-cover-img" />
            )}
            {!profile.isSelf && (
              <button
                type="button"
                className="ds-cover-back-btn"
                onClick={() => openUserProfile(currentUser.username)}
              >
                {ar ? '← العودة لملفي' : '← My Profile'}
              </button>
            )}
            {profile.isSelf && (
              <div className="ds-cover-actions">
                <button
                  type="button"
                  className="ds-cover-upload-btn"
                  disabled={busy}
                  onClick={() => coverInputRef.current?.click()}
                >
                  <CameraIcon size={15} />
                  <span>
                    {uploadingPhoto === 'cover'
                      ? ar
                        ? 'جارٍ الرفع...'
                        : 'Uploading...'
                      : profile.coverMediaId
                        ? ar
                          ? 'تغيير صورة الغلاف'
                          : 'Change Cover'
                        : ar
                          ? 'إضافة صورة غلاف'
                          : 'Add Cover Photo'}
                  </span>
                </button>
                {profile.coverMediaId && (
                  <button
                    type="button"
                    className="ds-cover-upload-btn"
                    disabled={busy}
                    title={ar ? 'إزالة الغلاف' : 'Remove cover'}
                    aria-label={ar ? 'إزالة الغلاف' : 'Remove cover'}
                    onClick={() => void onRemoveProfileImage('cover')}
                  >
                    <TrashIcon size={14} />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Overlapping Avatar + Direct Camera Upload Button + Identity & Social Actions */}
          <div className="ds-profile-header-body">
            <div className="ds-profile-identity">
              <div className="ds-profile-avatar-overlap">
                <Avatar
                  name={profile.fullName}
                  mediaId={profile.avatarMediaId}
                  token={token}
                  size="xl"
                  goldRing={profile.isSelf && (currentUser.roles?.length ?? 0) > 0}
                  online={profile.isSelf ? isSelfOnline && privacy.showOnlinePresence : isUserOnline(profile.id)}
                />
                {profile.isSelf && (
                  <button
                    type="button"
                    className="ds-avatar-camera-btn"
                    data-avatar-upload-btn="true"
                    disabled={busy}
                    title={ar ? 'إضافة أو تغيير صورة البروفايل' : 'Add or change profile photo'}
                    aria-label={ar ? 'إضافة أو تغيير صورة البروفايل' : 'Add or change profile photo'}
                    onClick={() => avatarInputRef.current?.click()}
                  >
                    <CameraIcon size={16} />
                  </button>
                )}
              </div>

              <div className="ds-profile-titles">
                <div className="row-inline" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
                  <h1 className="ds-profile-name">{profile.fullName}</h1>
                  <VerifiedBlueBadge size={18} />
                  {(profile.isSelf ? isSelfOnline && privacy.showOnlinePresence : isUserOnline(profile.id)) && (
                    <span className="ym-msg-online-pill ym-profile-online-badge">
                      <span className="ym-presence-dot online" aria-hidden="true" />
                      <span>{ar ? 'متصل الآن' : 'Online now'}</span>
                    </span>
                  )}
                  <span className="badge">
                    {profile.accountVisibility === 'private' ? <LockIcon size={12} /> : <GlobeIcon size={12} />}
                    {profile.accountVisibility === 'private' ? (ar ? 'حساب خاص' : 'Private') : ar ? 'حساب عام' : 'Public'}
                  </span>
                </div>
                <div className="mono" style={{ color: 'var(--yamna-text-secondary)', fontSize: '0.84rem' }}>
                  @{profile.username}
                </div>
                {profile.bio && <p className="ds-profile-bio">{profile.bio}</p>}

                {/* Live Stats Strip */}
                <div className="ds-profile-stats">
                  <button
                    type="button"
                    className="ds-stat-link"
                    onClick={() => {
                      setConnKind('friends');
                      setProfileTab('connections');
                    }}
                  >
                    <strong>{profile.stats.friendsCount !== null ? profile.stats.friendsCount : '🔒'}</strong>{' '}
                    <span>{ar ? 'صديق' : 'Friends'}</span>
                  </button>
                  <span>·</span>
                  <button
                    type="button"
                    className="ds-stat-link"
                    onClick={() => {
                      setConnKind('followers');
                      setProfileTab('connections');
                    }}
                  >
                    <strong>{profile.stats.followersCount}</strong> <span>{ar ? 'متابع' : 'Followers'}</span>
                  </button>
                  <span>·</span>
                  <button
                    type="button"
                    className="ds-stat-link"
                    onClick={() => {
                      setConnKind('following');
                      setProfileTab('connections');
                    }}
                  >
                    <strong>{profile.stats.followingCount}</strong> <span>{ar ? 'يتابع' : 'Following'}</span>
                  </button>
                  {profile.mutualFriendsCount !== null && !profile.isSelf && (
                    <>
                      <span>·</span>
                      <span className="badge badge-primary">
                        {profile.mutualFriendsCount} {ar ? 'صديق مشترك' : 'mutual'}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Social Action Buttons */}
            <div className="ds-profile-actions">
              {profile.isSelf ? (
                <>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setProfileTab('about')}>
                    <EditIcon size={15} />
                    <span>{ar ? 'تعديل الملف الشخصي' : 'Edit Profile'}</span>
                  </button>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setProfileTab('hub')}>
                    <UsersIcon size={15} />
                    <span>
                      {ar ? 'الأصدقاء والطلبات' : 'Friends Hub'}
                      {totalRequestsCount > 0 ? ` (${totalRequestsCount})` : ''}
                    </span>
                  </button>
                </>
              ) : profile.relationship ? (
                <>
                  {profile.relationship.isFriend ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() =>
                        runSocialAction(
                          () => apiRequest(`/friends/${profile.id}`, { method: 'DELETE', token, lang }).then(() => undefined),
                          'تم إنهاء الصداقة.',
                          'Unfriended.',
                        )
                      }
                    >
                      <UserCheckIcon size={15} />
                      <span>{ar ? 'أصدقاء (إنهاء)' : 'Friends · Unfriend'}</span>
                    </button>
                  ) : profile.relationship.friendRequest?.direction === 'outgoing' ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() =>
                        runSocialAction(
                          () =>
                            apiRequest(`/friends/requests/${profile.relationship!.friendRequest!.id}`, {
                              method: 'DELETE',
                              token,
                              lang,
                            }).then(() => undefined),
                          'تم إلغاء طلب الصداقة.',
                          'Friend request cancelled.',
                        )
                      }
                    >
                      {ar ? 'إلغاء الطلب المعلّق' : 'Cancel Request'}
                    </button>
                  ) : profile.relationship.friendRequest?.direction === 'incoming' ? (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy}
                      onClick={() =>
                        runSocialAction(
                          () =>
                            apiRequest(`/friends/requests/${profile.relationship!.friendRequest!.id}/accept`, {
                              method: 'POST',
                              token,
                              lang,
                            }).then(() => undefined),
                          'تم قبول طلب الصداقة.',
                          'Friend request accepted.',
                        )
                      }
                    >
                      <UserCheckIcon size={15} />
                      <span>{ar ? 'قبول الصداقة' : 'Accept Friend'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy}
                      onClick={() =>
                        runSocialAction(
                          () =>
                            apiRequest('/friends/requests', {
                              method: 'POST',
                              token,
                              lang,
                              body: { targetUserId: profile.id },
                            }).then(() => undefined),
                          'تم إرسال طلب الصداقة.',
                          'Friend request sent.',
                        )
                      }
                    >
                      <UserPlusIcon size={15} />
                      <span>{ar ? 'إضافة صديق' : 'Add Friend'}</span>
                    </button>
                  )}

                  {profile.relationship.viewerFollowStatus === 'none' ? (
                    <button
                      type="button"
                      className="btn btn-soft btn-sm"
                      disabled={busy}
                      onClick={() =>
                        runSocialAction(
                          () => apiRequest(`/follows/${profile.id}`, { method: 'POST', token, lang }).then(() => undefined),
                          'تم إرسال المتابعة.',
                          'Followed.',
                        )
                      }
                    >
                      {ar ? 'متابعة' : 'Follow'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() =>
                        runSocialAction(
                          () => apiRequest(`/follows/${profile.id}`, { method: 'DELETE', token, lang }).then(() => undefined),
                          'تم إلغاء المتابعة.',
                          'Unfollowed.',
                        )
                      }
                    >
                      {profile.relationship.viewerFollowStatus === 'pending'
                        ? ar
                          ? 'طلب متابعة معلّق'
                          : 'Follow Requested'
                        : ar
                          ? 'تتابعه ✓'
                          : 'Following ✓'}
                    </button>
                  )}

                  {onOpenChatWith && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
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

                  <div className="fb-popover-anchor">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      aria-label={ar ? 'المزيد' : 'More'}
                      onClick={() => setProfileMenuOpen((v) => !v)}
                    >
                      <MoreHorizontalIcon size={17} />
                    </button>
                    {profileMenuOpen && (
                      <div className="ds-context-menu" role="menu">
                        <button
                          type="button"
                          role="menuitem"
                          className="ds-context-item danger"
                          disabled={busy}
                          onClick={() => {
                            setProfileMenuOpen(false);
                            void runSocialAction(
                              () => apiRequest(`/blocks/${profile.id}`, { method: 'POST', token, lang }).then(() => undefined),
                              'تم حظر المستخدم وإزالة جميع الروابط فورًا.',
                              'User blocked and all relationships severed.',
                            );
                          }}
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

          {/* Facebook-Exact Profile Navigation Tabs */}
          <nav className="ds-profile-tabs" aria-label={ar ? 'أقسام الملف الشخصي' : 'Profile sections'}>
            {(
              [
                { id: 'posts', label: ar ? `المنشورات (${profilePosts.length})` : `Posts (${profilePosts.length})` },
                { id: 'reels', label: ar ? `الريلز (${profileReels.length})` : `Reels (${profileReels.length})` },
                { id: 'media', label: ar ? `الصور والفيديو (${allProfileMedia.length})` : `Media (${allProfileMedia.length})` },
                { id: 'connections', label: ar ? 'الأصدقاء والاتصالات' : 'Friends & Follows' },
                {
                  id: 'hub',
                  label: ar
                    ? `الطلبات والاكتشاف${totalRequestsCount > 0 ? ` (${totalRequestsCount})` : ''}`
                    : `Requests & People${totalRequestsCount > 0 ? ` (${totalRequestsCount})` : ''}`,
                },
                { id: 'about', label: ar ? 'حول والخصوصية' : 'About & Privacy' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                className={`ds-profile-tab ${profileTab === item.id ? 'active' : ''}`}
                onClick={() => setProfileTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>
        </section>
      )}

      {/* =====================================================================
       * TAB 1: PROFILE POSTS (Real GET /profiles/:username/posts)
       * ===================================================================== */}
      {profile && profileTab === 'posts' && (
        <div className="split-sidebar-layout">
          <aside className="stack">
            <div className="card">
              <h3>{ar ? 'نبذة مختصرة' : 'Intro'}</h3>
              <p style={{ margin: '0 0 0.7rem', color: 'var(--yamna-text-secondary)', fontSize: '0.9rem' }}>
                {profile.bio || (ar ? 'لم تُضف نبذة تعريفية بعد.' : 'No biography added yet.')}
              </p>
              <div className="stack" style={{ gap: '0.48rem', fontSize: '0.84rem', color: 'var(--yamna-text-secondary)' }}>
                {profile.workTitle && (
                  <div className="row-inline">
                    <BuildingIcon size={15} />
                    <span>{profile.workTitle}</span>
                  </div>
                )}
                {profile.city && (
                  <div className="row-inline">
                    <MapPinIcon size={15} />
                    <span>{profile.city}</span>
                  </div>
                )}
                {profile.websiteUrl && (
                  <div className="row-inline">
                    <GlobeIcon size={15} />
                    <a href={profile.websiteUrl} target="_blank" rel="noreferrer" className="mono">
                      {profile.websiteUrl.replace(/^https?:\/\//i, '')}
                    </a>
                  </div>
                )}
                <div className="row-inline">
                  {profile.accountVisibility === 'private' ? <LockIcon size={15} /> : <GlobeIcon size={15} />}
                  <span>
                    {profile.accountVisibility === 'private'
                      ? ar
                        ? 'حساب خاص (المتابعة تتطلب موافقة)'
                        : 'Private account (approval required)'
                      : ar
                        ? 'حساب عام مفتوح للمتابعة'
                        : 'Public profile'}
                  </span>
                </div>
                <div className="row-inline">
                  <ShieldIcon size={15} />
                  <span>
                    {ar ? 'عضو في يمنا منذ ' : 'Joined YAMNA '}
                    {formatFullDateTime(profile.joinedAt, lang)}
                  </span>
                </div>
              </div>
              {profile.isSelf && (
                <div className="stack" style={{ gap: '0.45rem', marginTop: '0.85rem' }}>
                  <button
                    type="button"
                    className="btn btn-soft btn-block btn-sm"
                    disabled={busy}
                    onClick={() => avatarInputRef.current?.click()}
                  >
                    <CameraIcon size={15} />
                    <span>
                      {profile.avatarMediaId
                        ? ar
                          ? 'تغيير صورة البروفايل'
                          : 'Change Profile Photo'
                        : ar
                          ? 'إضافة صورة بروفايل'
                          : 'Add Profile Photo'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-block btn-sm"
                    onClick={() => setProfileTab('about')}
                  >
                    {ar ? 'تعديل تفاصيل البروفايل والخصوصية' : 'Edit Profile Details & Privacy'}
                  </button>
                </div>
              )}
            </div>
          </aside>

          <section className="stack">
            {postsLoading ? (
              <PostCardSkeleton />
            ) : profilePosts.length === 0 ? (
              <EmptyState
                icon={<GlobeIcon size={26} />}
                title={ar ? 'لا توجد منشورات ظاهرة هنا' : 'No Visible Posts'}
                description={
                  profile.isSelf
                    ? ar
                      ? 'شارك منشورك الأول من الصفحة الرئيسية ليظهر في ملفك الشخصي.'
                      : 'Publish your first post from the Home feed to see it here.'
                    : ar
                      ? 'لا توجد منشورات متاحة لك وفق إعدادات خصوصية هذا الحساب.'
                      : 'No posts are visible to you under this profile’s privacy settings.'
                }
              />
            ) : (
              profilePosts.map((post) => (
                <PostCard
                  key={post.id}
                  post={post}
                  lang={lang}
                  token={token}
                  busy={busy}
                  comments={commentsByPost[post.id]}
                  commentsOpen={Boolean(openComments[post.id])}
                  revisions={revisionsByPost[post.id]}
                  onInspectAuthor={openUserProfile}
                  onReact={onReactPost}
                  onSaveEdit={onSaveEdit}
                  onDelete={onDeletePost}
                  onLoadRevisions={onLoadRevisions}
                  onShare={onSharePost}
                  onToggleComments={toggleComments}
                  onAddComment={onAddComment}
                  onEditComment={onEditComment}
                  onDeleteComment={onDeleteComment}
                  onReactComment={onReactComment}
                />
              ))
            )}
          </section>
        </div>
      )}

      {/* =====================================================================
       * TAB 1B: CREATOR REELS GALLERY (Real GET /profiles/:username/reels)
       * ===================================================================== */}
      {profile && profileTab === 'reels' && (
        <section className="card">
          <h2>
            <ReelsIcon size={19} />
            <span>{ar ? `فيديوهات الريلز (${profileReels.length})` : `Reels (${profileReels.length})`}</span>
          </h2>
          {profileReels.length === 0 ? (
            <EmptyState
              icon={<ReelsIcon size={28} />}
              title={ar ? 'لا توجد فيديوهات ريلز بعد' : 'No Reels Yet'}
              description={
                profile.isSelf
                  ? ar
                    ? 'انشر أول ريلز قصير لك (حتى 3 دقائق) ليظهر هنا في ملفك الشخصي.'
                    : 'Publish your first short Reel (up to 3 minutes) to showcase it here.'
                  : ar
                    ? 'لم ينشر هذا المستخدم أي ريلز مرئي لك بعد.'
                    : 'No visible Reels from this creator yet.'
              }
              action={
                profile.isSelf && onOpenReel ? (
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpenReel(null)}>
                    {ar ? 'فتح قسم الريلز' : 'Open Reels'}
                  </button>
                ) : undefined
              }
            />
          ) : (
            <div className="rl-profile-grid">
              {profileReels.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className="rl-profile-card"
                  onClick={() => onOpenReel?.(r.id)}
                >
                  <div className="rl-profile-card-top">
                    <span className="rl-profile-dur mono">{formatVideoClock(r.durationSeconds)}</span>
                  </div>
                  <div className="rl-profile-card-center">
                    <ReelsIcon size={28} />
                  </div>
                  <div className="rl-profile-card-foot">
                    <div className="rl-profile-card-cap">{r.caption || r.audioTitle}</div>
                    <div className="row-inline" style={{ gap: '0.55rem', fontSize: '0.72rem', opacity: 0.9 }}>
                      <span className="row-inline" style={{ gap: '0.2rem' }}>
                        <EyeIcon size={12} /> {r.viewsCount}
                      </span>
                      <span className="row-inline" style={{ gap: '0.2rem' }}>
                        <HeartIcon size={12} /> {r.likesCount}
                      </span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {/* =====================================================================
       * TAB 2: PROFILE PHOTOS & VIDEOS GALLERY (Real Uploaded Media + Lightbox)
       * ===================================================================== */}
      {profile && profileTab === 'media' && (
        <section className="card">
          <h2>
            <ImageIcon size={19} />
            <span>{ar ? 'الصور والفيديوهات المنشورة' : 'Published Photos & Videos'}</span>
          </h2>
          {allProfileMedia.length === 0 ? (
            <EmptyState
              icon={<ImageIcon size={26} />}
              title={ar ? 'لا توجد صور أو فيديوهات بعد' : 'No Media Yet'}
              description={ar ? 'ستظهر هنا كل الصور ومقاطع الفيديو المرفقة بالمنشورات المرئية لك.' : 'Photos and videos from visible posts appear here.'}
            />
          ) : (
            <MediaGrid media={allProfileMedia} token={token} lang={lang} />
          )}
        </section>
      )}

      {/* =====================================================================
       * TAB 3: FRIENDS & CONNECTIONS (Real ReBAC-Gated Lists)
       * ===================================================================== */}
      {profile && profileTab === 'connections' && (
        <section className="card">
          <div className="tabs">
            {(
              [
                { id: 'friends', label: ar ? 'الأصدقاء' : 'Friends' },
                { id: 'followers', label: ar ? 'المتابعون' : 'Followers' },
                { id: 'following', label: ar ? 'يتابع' : 'Following' },
              ] as const
            ).map((k) => (
              <button
                key={k.id}
                type="button"
                className={`tab-btn ${connKind === k.id ? 'active' : ''}`}
                onClick={() => setConnKind(k.id)}
              >
                {k.label}
              </button>
            ))}
          </div>

          {connError ? (
            <div className="alert alert-warn" style={{ marginBottom: 0 }}>
              <LockIcon size={15} /> {connError}
            </div>
          ) : connUsers.length === 0 ? (
            <EmptyState
              icon={<UsersIcon size={26} />}
              title={ar ? 'القائمة فارغة حاليًا' : 'No Connections Yet'}
              description={ar ? 'ابدأ بالتواصل مع أعضاء مجتمع يمنا من تبويب الاكتشاف.' : 'Connect with members from the Discovery tab.'}
            />
          ) : (
            <div className="grid-2">
              {connUsers.map((u) => {
                const online = u.id === currentUser.id ? isSelfOnline && privacy.showOnlinePresence : isUserOnline(u.id);
                return (
                  <div key={u.id} className="ds-member-card">
                    <button type="button" className="ds-person-link" onClick={() => openUserProfile(u.username)}>
                      <Avatar name={u.fullName} mediaId={u.avatarMediaId} token={token} size="md" online={online} />
                      <div style={{ textAlign: 'start', minWidth: 0 }}>
                        <div className="row-inline" style={{ gap: '0.35rem', flexWrap: 'wrap' }}>
                          <span className="post-author-name">{u.fullName}</span>
                          {online && <span className="ym-msg-online-pill">{ar ? 'متصل الآن' : 'Online'}</span>}
                        </div>
                        <div className="row-inline" style={{ gap: '0.35rem', flexWrap: 'wrap', marginTop: '0.12rem' }}>
                          <span className="mono" style={{ fontSize: '0.78rem', color: 'var(--yamna-text-secondary)' }}>
                            @{u.username}
                          </span>
                          {(u.mutualFriendsCount ?? 0) > 0 && (
                            <span className="ym-mutual-badge">
                              {u.mutualFriendsCount} {ar ? 'صديق مشترك' : 'mutual'}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                    <div className="row-inline" style={{ gap: '0.35rem' }}>
                      {onOpenChatWith && u.id !== currentUser.id && (
                        <button
                          type="button"
                          className="btn btn-soft btn-sm"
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
                          <span>{ar ? 'مراسلة' : 'Chat'}</span>
                        </button>
                      )}
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => openUserProfile(u.username)}>
                        {ar ? 'الملف' : 'Profile'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* =====================================================================
       * TAB 4: FRIENDS HUB — REQUESTS & PEOPLE DISCOVERY
       * ===================================================================== */}
      {profileTab === 'hub' && (
        <div className="grid-2">
          <section className="card">
            <h2>
              <UsersIcon size={19} />
              <span>{ar ? 'طلبات الصداقة والمتابعة' : 'Friend & Follow Requests'}</span>
            </h2>

            <h3>{ar ? `طلبات صداقة واردة (${incomingFriends.length})` : `Incoming Friend Requests (${incomingFriends.length})`}</h3>
            {incomingFriends.length === 0 ? (
              <p className="ds-rail-empty">{ar ? 'لا توجد طلبات واردة حاليًا.' : 'No incoming requests.'}</p>
            ) : (
              <div className="stack" style={{ gap: '0.6rem', marginBottom: '1rem' }}>
                {incomingFriends.map((r) => (
                  <div key={r.requestId} className="ds-member-card">
                    <button type="button" className="ds-person-link" onClick={() => openUserProfile(r.user.username)}>
                      <Avatar name={r.user.fullName} mediaId={r.user.avatarMediaId} token={token} size="md" />
                      <div style={{ textAlign: 'start' }}>
                        <div className="post-author-name">{r.user.fullName}</div>
                        <div className="mono" style={{ fontSize: '0.76rem', color: 'var(--yamna-text-secondary)' }}>
                          @{r.user.username}
                        </div>
                      </div>
                    </button>
                    <div className="row-inline">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busy}
                        onClick={() =>
                          runSocialAction(
                            () => apiRequest(`/friends/requests/${r.requestId}/accept`, { method: 'POST', token, lang }).then(() => undefined),
                            'تم قبول الصداقة.',
                            'Friend request accepted.',
                          )
                        }
                      >
                        {ar ? 'قبول' : 'Accept'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={busy}
                        onClick={() =>
                          runSocialAction(
                            () => apiRequest(`/friends/requests/${r.requestId}/reject`, { method: 'POST', token, lang }).then(() => undefined),
                            'تم رفض الطلب.',
                            'Request rejected.',
                          )
                        }
                      >
                        {ar ? 'رفض' : 'Decline'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <h3>{ar ? `طلبات صداقة صادرة (${outgoingFriends.length})` : `Sent Requests (${outgoingFriends.length})`}</h3>
            {outgoingFriends.length === 0 ? (
              <p className="ds-rail-empty">{ar ? 'لا توجد طلبات صادرة.' : 'No outgoing requests.'}</p>
            ) : (
              <div className="stack" style={{ gap: '0.55rem', marginBottom: '1rem' }}>
                {outgoingFriends.map((r) => (
                  <div key={r.requestId} className="ds-member-card">
                    <button type="button" className="ds-person-link" onClick={() => openUserProfile(r.user.username)}>
                      <Avatar name={r.user.fullName} mediaId={r.user.avatarMediaId} token={token} size="sm" />
                      <div style={{ textAlign: 'start' }}>
                        <strong style={{ fontSize: '0.88rem' }}>{r.user.fullName}</strong>
                        <div className="mono" style={{ fontSize: '0.74rem', color: 'var(--yamna-text-secondary)' }}>
                          @{r.user.username}
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() =>
                        runSocialAction(
                          () => apiRequest(`/friends/requests/${r.requestId}`, { method: 'DELETE', token, lang }).then(() => undefined),
                          'تم إلغاء الطلب.',
                          'Request cancelled.',
                        )
                      }
                    >
                      {ar ? 'إلغاء' : 'Cancel'}
                    </button>
                  </div>
                ))}
              </div>
            )}

            <h3>{ar ? `طلبات متابعة لحسابك الخاص (${followRequests.length})` : `Private Follow Requests (${followRequests.length})`}</h3>
            {followRequests.length === 0 ? (
              <p className="ds-rail-empty">{ar ? 'لا توجد طلبات متابعة معلّقة.' : 'No pending follow requests.'}</p>
            ) : (
              <div className="stack" style={{ gap: '0.55rem' }}>
                {followRequests.map((r) => (
                  <div key={r.user.id} className="ds-member-card">
                    <button type="button" className="ds-person-link" onClick={() => openUserProfile(r.user.username)}>
                      <Avatar name={r.user.fullName} mediaId={r.user.avatarMediaId} token={token} size="sm" />
                      <strong style={{ fontSize: '0.88rem' }}>{r.user.fullName}</strong>
                    </button>
                    <div className="row-inline">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busy}
                        onClick={() =>
                          runSocialAction(
                            () => apiRequest(`/follows/requests/${r.user.id}/accept`, { method: 'POST', token, lang }).then(() => undefined),
                            'تم قبول المتابع.',
                            'Follower approved.',
                          )
                        }
                      >
                        {ar ? 'قبول' : 'Accept'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={busy}
                        onClick={() =>
                          runSocialAction(
                            () => apiRequest(`/follows/requests/${r.user.id}/reject`, { method: 'POST', token, lang }).then(() => undefined),
                            'تم رفض المتابعة.',
                            'Follow declined.',
                          )
                        }
                      >
                        {ar ? 'رفض' : 'Decline'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="card">
            <h2>
              <SearchIcon size={18} />
              <span>{ar ? 'استكشاف أعضاء مجتمع يمنا' : 'People on YAMNA'}</span>
            </h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadHubData(searchQ);
              }}
              className="row-inline"
              style={{ marginBottom: '0.85rem' }}
            >
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder={ar ? 'ابحث بالاسم أو @username...' : 'Search by name or @username...'}
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
              />
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                {ar ? 'بحث' : 'Search'}
              </button>
            </form>

            {directory.length === 0 ? (
              <p className="ds-rail-empty">{ar ? 'لا يوجد أعضاء ظاهرون بهذا البحث.' : 'No visible members match.'}</p>
            ) : (
              <div className="stack" style={{ gap: '0.6rem' }}>
                {directory.map((u) => {
                  const online = isUserOnline(u.id);
                  return (
                    <div key={u.id} className="ds-member-card">
                      <button type="button" className="ds-person-link" onClick={() => openUserProfile(u.username)}>
                        <Avatar name={u.fullName} mediaId={u.avatarMediaId} token={token} size="md" online={online} />
                        <div style={{ textAlign: 'start', minWidth: 0 }}>
                          <div className="row-inline" style={{ gap: '0.35rem', flexWrap: 'wrap' }}>
                            <span className="post-author-name">{u.fullName}</span>
                            {online && <span className="ym-msg-online-pill">{ar ? 'متصل الآن' : 'Online'}</span>}
                          </div>
                          <div className="row-inline" style={{ gap: '0.35rem', flexWrap: 'wrap', marginTop: '0.12rem' }}>
                            <span className="mono" style={{ fontSize: '0.76rem', color: 'var(--yamna-text-secondary)' }}>
                              @{u.username} · {u.accountVisibility === 'private' ? (ar ? 'خاص' : 'Private') : ar ? 'عام' : 'Public'}
                            </span>
                            {(u.mutualFriendsCount ?? 0) > 0 && (
                              <span className="ym-mutual-badge">
                                {u.mutualFriendsCount} {ar ? 'صديق مشترك' : 'mutual'}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                      <button type="button" className="btn btn-soft btn-sm" onClick={() => openUserProfile(u.username)}>
                        {ar ? 'عرض الملف' : 'View'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* =====================================================================
       * TAB 5: ABOUT, PROFILE EDIT, CENTRAL ReBAC PRIVACY & BLOCKS
       * ===================================================================== */}
      {profileTab === 'about' && (
        <div className="grid-2">
          <section className="card">
            <h2>
              <EditIcon size={18} />
              <span>{ar ? 'إعداد وتعديل البروفايل الشخصي' : 'Profile Setup & Identity'}</span>
            </h2>

            {/* Profile Picture & Cover Photo Upload Controls */}
            <div className="ds-inline-box" style={{ marginTop: 0, marginBottom: '1rem' }}>
              <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.65rem' }}>
                <div className="row-inline" style={{ gap: '0.7rem' }}>
                  <Avatar name={fullName || currentUser.fullName} mediaId={currentUser.avatarMediaId} token={token} size="lg" />
                  <div>
                    <strong style={{ display: 'block', fontSize: '0.9rem' }}>
                      {ar ? 'صورة البروفايل والغلاف' : 'Profile & Cover Photos'}
                    </strong>
                    <span style={{ fontSize: '0.76rem', color: 'var(--yamna-text-secondary)' }}>
                      {ar ? 'يدعم JPEG / PNG / WebP حتى 10MB مع حذف بيانات الموقع تلقائيًا.' : 'Supports JPEG/PNG/WebP up to 10MB with automatic EXIF stripping.'}
                    </span>
                  </div>
                </div>
              </div>
              <div className="row-inline">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={() => avatarInputRef.current?.click()}
                >
                  <CameraIcon size={15} />
                  <span>
                    {uploadingPhoto === 'avatar'
                      ? ar
                        ? 'جارٍ الرفع...'
                        : 'Uploading...'
                      : ar
                        ? 'رفع صورة بروفايل'
                        : 'Upload Avatar'}
                  </span>
                </button>
                {currentUser.avatarMediaId && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={busy}
                    onClick={() => void onRemoveProfileImage('avatar')}
                  >
                    <TrashIcon size={14} />
                    <span>{ar ? 'إزالة الصورة' : 'Remove'}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={busy}
                  onClick={() => coverInputRef.current?.click()}
                >
                  <ImageIcon size={15} />
                  <span>{ar ? 'رفع صورة غلاف' : 'Upload Cover'}</span>
                </button>
              </div>
            </div>

            <form onSubmit={onSaveProfile}>
              <div className="form-group">
                <label>{ar ? 'الاسم الكامل' : 'Full Name'}</label>
                <input className="input" required value={fullName} onChange={(e) => setFullName(e.target.value)} />
              </div>
              <div className="form-group">
                <label>{ar ? 'النبذة التعريفية (حتى 300 حرف)' : 'Bio (max 300 chars)'}</label>
                <textarea
                  className="input"
                  rows={3}
                  maxLength={300}
                  placeholder={ar ? 'اكتب نبذة مختصرة عنك لتظهر في ملفك الشخصي...' : 'Tell people a bit about yourself...'}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                />
              </div>
              <div className="grid-2" style={{ gap: '0.65rem' }}>
                <div className="form-group">
                  <label>{ar ? 'المدينة / المحافظة' : 'City / Governorate'}</label>
                  <input
                    className="input"
                    maxLength={100}
                    placeholder={ar ? 'مثال: صنعاء، عدن، تعز...' : 'e.g. Sanaa, Aden...'}
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label>{ar ? 'العمل أو الدراسة' : 'Work or Education'}</label>
                  <input
                    className="input"
                    maxLength={140}
                    placeholder={ar ? 'مثال: مهندس برمجيات / طالب جامعي' : 'e.g. Software Engineer'}
                    value={workTitle}
                    onChange={(e) => setWorkTitle(e.target.value)}
                  />
                </div>
              </div>
              <div className="form-group">
                <label>{ar ? 'الموقع الإلكتروني (اختياري)' : 'Website URL (optional)'}</label>
                <input
                  className="input mono"
                  type="url"
                  maxLength={255}
                  placeholder="https://example.com"
                  value={websiteUrl}
                  onChange={(e) => setWebsiteUrl(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>{ar ? 'نوع الحساب (عام / خاص)' : 'Account Visibility'}</label>
                <select
                  className="select"
                  value={visibility}
                  onChange={(e) => setVisibility(e.target.value as 'public' | 'private')}
                >
                  <option value="public">{ar ? 'عام — متابعة فورية' : 'Public — Instant follow'}</option>
                  <option value="private">{ar ? 'خاص — يتطلب موافقة للمتابعة' : 'Private — Approval required'}</option>
                </select>
              </div>
              <button className="btn btn-primary" type="submit" disabled={busy}>
                {ar ? 'حفظ البروفايل والتغييرات' : 'Save Profile Changes'}
              </button>
            </form>

            <hr className="divider" />

            <h3>
              <BanIcon size={16} /> {ar ? `المستخدمون المحظورون (${blocks.length})` : `Blocked Accounts (${blocks.length})`}
            </h3>
            {blocks.length === 0 ? (
              <p className="ds-rail-empty">{ar ? 'لم تحظر أي حساب.' : 'No blocked accounts.'}</p>
            ) : (
              <div className="stack" style={{ gap: '0.5rem' }}>
                {blocks.map((b) => (
                  <div key={b.user.id} className="ds-member-card">
                    <div>
                      <strong>{b.user.fullName}</strong>{' '}
                      <span className="mono" style={{ color: 'var(--yamna-text-secondary)' }}>
                        @{b.user.username}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() =>
                        runSocialAction(
                          () => apiRequest(`/blocks/${b.user.id}`, { method: 'DELETE', token, lang }).then(() => undefined),
                          'تم فك الحظر.',
                          'User unblocked.',
                        )
                      }
                    >
                      {ar ? 'فك الحظر' : 'Unblock'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="card">
            <h2>
              <SlidersIcon size={18} />
              <span>{ar ? 'إعدادات الخصوصية المركزية (ReBAC)' : 'Central Privacy Controls (ReBAC)'}</span>
            </h2>
            <p className="section-subtitle">
              {ar
                ? 'تُطبّق جميع هذه السياسات مباشرة في الخادم على كل استعلام (لا تُعتمد أبدًا على الواجهة وحدها).'
                : 'Every rule is strictly enforced server-side on every query.'}
            </p>
            <form onSubmit={onSavePrivacy}>
              <div className="form-group">
                <label>{ar ? 'من يمكنه إرسال طلبات الصداقة؟' : 'Who can send friend requests?'}</label>
                <select
                  className="select"
                  value={privacy.whoCanSendFriendRequests}
                  onChange={(e) =>
                    setPrivacy({
                      ...privacy,
                      whoCanSendFriendRequests: e.target.value as PrivacySettings['whoCanSendFriendRequests'],
                    })
                  }
                >
                  <option value="everyone">{ar ? 'الجميع' : 'Everyone'}</option>
                  <option value="friends_of_friends">{ar ? 'أصدقاء الأصدقاء فقط' : 'Friends of friends only'}</option>
                  <option value="no_one">{ar ? 'لا أحد' : 'No one'}</option>
                </select>
              </div>
              <div className="form-group">
                <label>{ar ? 'من يمكنه رؤية قائمة أصدقائك؟' : 'Who can see your friends list?'}</label>
                <select
                  className="select"
                  value={privacy.whoCanSeeFriendsList}
                  onChange={(e) =>
                    setPrivacy({
                      ...privacy,
                      whoCanSeeFriendsList: e.target.value as PrivacySettings['whoCanSeeFriendsList'],
                    })
                  }
                >
                  <option value="public">{ar ? 'العامة' : 'Public'}</option>
                  <option value="friends">{ar ? 'الأصدقاء فقط' : 'Friends only'}</option>
                  <option value="only_me">{ar ? 'أنا فقط' : 'Only me'}</option>
                </select>
              </div>
              <div className="form-group">
                <label>{ar ? 'الجمهور الافتراضي لمنشوراتك الجديدة' : 'Default Post Audience'}</label>
                <select
                  className="select"
                  value={privacy.defaultPostAudience}
                  onChange={(e) =>
                    setPrivacy({
                      ...privacy,
                      defaultPostAudience: e.target.value as PrivacySettings['defaultPostAudience'],
                    })
                  }
                >
                  <option value="public">{ar ? 'العامة' : 'Public'}</option>
                  <option value="followers">{ar ? 'المتابعون' : 'Followers'}</option>
                  <option value="friends">{ar ? 'الأصدقاء' : 'Friends'}</option>
                  <option value="only_me">{ar ? 'أنا فقط' : 'Only me'}</option>
                </select>
              </div>
              <div className="form-group">
                <label>{ar ? 'سياسة استقبال الرسائل' : 'Messaging Policy'}</label>
                <select
                  className="select"
                  value={privacy.whoCanMessage}
                  onChange={(e) => setPrivacy({ ...privacy, whoCanMessage: e.target.value as PrivacySettings['whoCanMessage'] })}
                >
                  <option value="everyone">{ar ? 'الجميع' : 'Everyone'}</option>
                  <option value="message_requests">{ar ? 'طلبات مراسلة لغير الأصدقاء' : 'Message requests'}</option>
                  <option value="friends_only">{ar ? 'الأصدقاء فقط' : 'Friends only'}</option>
                </select>
              </div>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={privacy.showOnlinePresence}
                  onChange={(e) => setPrivacy({ ...privacy, showOnlinePresence: e.target.checked })}
                />
                <span>{ar ? 'إظهار حالة الاتصال للآخرين' : 'Show online status to others'}</span>
              </label>
              <button className="btn btn-primary" type="submit" disabled={busy}>
                {ar ? 'حفظ إعدادات الخصوصية' : 'Save Privacy Settings'}
              </button>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
