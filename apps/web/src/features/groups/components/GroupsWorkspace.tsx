'use client';

import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  BanIcon,
  CalendarIcon,
  CameraIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CompassIcon,
  EyeIcon,
  EyeOffIcon,
  GlobeIcon,
  GroupsIcon,
  HomeIcon,
  ImageIcon,
  InfoIcon,
  LockIcon,
  MapPinIcon,
  PlusIcon,
  SearchIcon,
  ShareIcon,
  ShieldIcon,
  SlidersIcon,
  TrashIcon,
  UserCheckIcon,
  UserPlusIcon,
  UsersIcon,
  XIcon,
} from '../../../components/Icons';
import { useRealtime } from '../../../components/RealtimeProvider';
import { useLiveRoomSubscriptions } from '../../../hooks/useLiveRoomSubscriptions';
import { useReportContent } from '../../reports/ReportProvider';
import { Avatar } from '../../../components/ui/Avatar';
import { EmptyState } from '../../../components/ui/EmptyState';
import { MediaAssetItem, MediaGrid } from '../../../components/ui/MediaGrid';
import type { CommentItemDto } from '../../../components/ui/PostCard';
import type { ReactionType } from '../../../components/ui/ReactionBar';
import { apiRequest, apiUploadMedia, YamnaApiError } from '../../../lib/api';
import { formatCompactCount, formatFullDateTime, formatRelativeTime } from '../../../lib/format';
import type { Lang } from '../../../lib/i18n';
import { useMediaBlobUrl } from '../../../lib/media-cache';
import { isAbortLikeError } from '../../../lib/query-client';
import { queryKeys } from '../../../lib/query-keys';
import { groupHref, isPlainLeftClick, profileHref } from '../../../lib/routes';
import {
  GROUP_CATEGORIES,
  GroupEventDto,
  GroupMediaGalleryItemDto,
  GroupMemberDto,
  GroupPostDto,
  GroupSummaryDto,
} from '../types';
import { GroupComposer, GroupComposerSubmitPayload } from './GroupComposer';
import { GroupCreateModal, GroupFormPayload } from './GroupCreateModal';
import { GroupPostCard } from './GroupPostCard';

type HubView = 'feed' | 'discover' | 'yours';
type GroupDetailTab = 'discussion' | 'about' | 'featured' | 'members' | 'media' | 'events' | 'moderation';

export interface GroupsWorkspaceProps {
  lang: Lang;
  token: string;
  currentUser: { id: string; username: string; fullName: string; avatarMediaId?: string | null };
  initialGroupId?: string | null;
  onSelectGroupId?: (groupId: string | null) => void;
  onInspectProfile?: (username: string) => void;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

function GroupCoverImage({
  mediaId,
  token,
  className,
  children,
}: {
  mediaId: string | null;
  token: string;
  className: string;
  children?: React.ReactNode;
}) {
  const url = useMediaBlobUrl(mediaId, token);
  return (
    <div
      className={className}
      style={url ? { backgroundImage: `url(${url})` } : undefined}
    >
      {children}
    </div>
  );
}

function RecentMediaThumb({
  item,
  token,
  onClick,
}: {
  item: GroupMediaGalleryItemDto;
  token: string;
  onClick: () => void;
}) {
  const blobUrl = useMediaBlobUrl(item.mediaType === 'image' ? item.id : null, token);
  return (
    <button type="button" className="ym-grp-recent-thumb" onClick={onClick} aria-label={item.authorName}>
      {item.mediaType === 'image' && blobUrl ? (
        <img src={blobUrl} alt="" loading="lazy" />
      ) : (
        <div className="ym-grp-recent-vid">🎬</div>
      )}
    </button>
  );
}

export function GroupsWorkspace({
  lang,
  token,
  currentUser,
  initialGroupId = null,
  onSelectGroupId,
  onInspectProfile,
  onFeedback,
}: GroupsWorkspaceProps) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const { joinRoom, leaveRoom } = useRealtime();
  const { openReport } = useReportContent();

  // Hub vs Detail navigation state (synced with URL /groups & /groups/:groupId)
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(initialGroupId);
  const [hubView, setHubView] = useState<HubView>('discover');
  const [detailTab, setDetailTab] = useState<GroupDetailTab>('discussion');

  // Filters & search
  const [hubSearch, setHubSearch] = useState('');
  const [hubCategory, setHubCategory] = useState('');
  const [postSort, setPostSort] = useState<'recent' | 'top'>('recent');
  const [groupPostSearch, setGroupPostSearch] = useState('');
  const [memberSearch, setMemberSearch] = useState('');
  const [featuredExpanded, setFeaturedExpanded] = useState(true);
  const [aboutExpanded, setAboutExpanded] = useState(false);

  // Modals & action busy flags
  const [busy, setBusy] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [joinedMenuOpen, setJoinedMenuOpen] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);

  // Rule & Event quick forms
  const [ruleTitle, setRuleTitle] = useState('');
  const [ruleDesc, setRuleDesc] = useState('');
  const [eventModalOpen, setEventModalOpen] = useState(false);
  const [evTitle, setEvTitle] = useState('');
  const [evLocation, setEvLocation] = useState('');
  const [evStartsAt, setEvStartsAt] = useState('');
  const [evDesc, setEvDesc] = useState('');

  // Open comments drawers per post
  const [openCommentsMap, setOpenCommentsMap] = useState<Record<string, boolean>>({});
  const coverInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setSelectedGroupId(initialGroupId ?? null);
    if (initialGroupId) {
      setDetailTab('discussion');
      setJoinedMenuOpen(false);
    }
  }, [initialGroupId]);

  const navigateToGroup = useCallback(
    (gid: string | null) => {
      setSelectedGroupId(gid);
      setJoinedMenuOpen(false);
      if (gid) setDetailTab('discussion');
      onSelectGroupId?.(gid);
    },
    [onSelectGroupId],
  );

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

  // =========================================================================
  // TANSTACK QUERIES — GROUPS HUB & GROUP DETAIL
  // =========================================================================

  const allGroupsQuery = useQuery<GroupSummaryDto[]>({
    queryKey: queryKeys.groups.list(hubSearch, 'all', hubCategory),
    enabled: Boolean(token),
    staleTime: 20_000,
    queryFn: async ({ signal }) => {
      const qs = new URLSearchParams();
      if (hubSearch.trim()) qs.set('q', hubSearch.trim());
      if (hubCategory.trim()) qs.set('category', hubCategory.trim());
      const queryStr = qs.toString();
      const res = await apiRequest<GroupSummaryDto[]>(`/groups${queryStr ? `?${queryStr}` : ''}`, {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const groupsFeedQuery = useQuery<GroupPostDto[]>({
    queryKey: queryKeys.groups.feed(),
    enabled: Boolean(token && !selectedGroupId && hubView === 'feed'),
    staleTime: 20_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<GroupPostDto[]>('/groups/feed', { token, lang, signal });
      return res.data;
    },
  });

  const groupDetailQuery = useQuery<GroupSummaryDto>({
    queryKey: queryKeys.groups.detail(selectedGroupId ?? '__none__'),
    enabled: Boolean(token && selectedGroupId),
    staleTime: 15_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<GroupSummaryDto>(`/groups/${selectedGroupId}`, { token, lang, signal });
      return res.data;
    },
  });

  const selectedGroup = groupDetailQuery.data ?? null;
  const isMember = selectedGroup?.viewerMembershipStatus === 'active';
  const isStaff = selectedGroup?.viewerRole === 'admin' || selectedGroup?.viewerRole === 'moderator';
  const isAdmin = selectedGroup?.viewerRole === 'admin';
  const canReadInternal = Boolean(selectedGroup && (selectedGroup.privacyType === 'public' || isMember));

  // Real-time room subscriptions
  useEffect(() => {
    if (!selectedGroupId || !canReadInternal) return;
    const room = `group:${selectedGroupId}`;
    void joinRoom(room);
    return () => {
      void leaveRoom(room);
    };
  }, [selectedGroupId, canReadInternal, joinRoom, leaveRoom]);

  useEffect(() => {
    if (!selectedGroupId || !isStaff) return;
    const modsRoom = `group:${selectedGroupId}:mods`;
    void joinRoom(modsRoom);
    return () => {
      void leaveRoom(modsRoom);
    };
  }, [selectedGroupId, isStaff, joinRoom, leaveRoom]);

  const effectiveSort = detailTab === 'featured' ? 'featured' : postSort;
  const groupPostsQuery = useQuery<GroupPostDto[]>({
    queryKey: queryKeys.groups.posts(selectedGroupId ?? '__none__', effectiveSort, groupPostSearch),
    enabled: Boolean(token && selectedGroupId && canReadInternal),
    staleTime: 15_000,
    queryFn: async ({ signal }) => {
      const qs = new URLSearchParams();
      if (effectiveSort !== 'recent') qs.set('sort', effectiveSort);
      if (groupPostSearch.trim()) qs.set('q', groupPostSearch.trim());
      const res = await apiRequest<GroupPostDto[]>(
        `/groups/${selectedGroupId}/posts${qs.toString() ? `?${qs.toString()}` : ''}`,
        { token, lang, signal },
      );
      return res.data;
    },
  });

  // Auto-subscribe to live `post:{id}` rooms for visible Group posts & Group Feed posts
  const liveGroupPostRooms = useMemo(() => {
    const src = selectedGroupId ? (groupPostsQuery.data ?? []) : (groupsFeedQuery.data ?? []);
    return src.slice(0, 25).map((p) => `post:${p.id}`);
  }, [selectedGroupId, groupPostsQuery.data, groupsFeedQuery.data]);
  useLiveRoomSubscriptions(liveGroupPostRooms, 25);

  const groupMembersQuery = useQuery<GroupMemberDto[]>({
    queryKey: queryKeys.groups.members(selectedGroupId ?? '__none__', 'active', memberSearch),
    enabled: Boolean(token && selectedGroupId && canReadInternal),
    staleTime: 20_000,
    queryFn: async ({ signal }) => {
      const qs = new URLSearchParams({ status: 'active' });
      if (memberSearch.trim()) qs.set('q', memberSearch.trim());
      const res = await apiRequest<GroupMemberDto[]>(`/groups/${selectedGroupId}/members?${qs.toString()}`, {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const pendingMembersQuery = useQuery<GroupMemberDto[]>({
    queryKey: queryKeys.groups.members(selectedGroupId ?? '__none__', 'pending'),
    enabled: Boolean(token && selectedGroupId && isStaff),
    staleTime: 15_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<GroupMemberDto[]>(`/groups/${selectedGroupId}/members?status=pending`, {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const groupMediaQuery = useQuery<GroupMediaGalleryItemDto[]>({
    queryKey: queryKeys.groups.media(selectedGroupId ?? '__none__'),
    enabled: Boolean(token && selectedGroupId && canReadInternal),
    staleTime: 30_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<GroupMediaGalleryItemDto[]>(`/groups/${selectedGroupId}/media`, {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const groupEventsQuery = useQuery<GroupEventDto[]>({
    queryKey: queryKeys.groups.events(selectedGroupId ?? '__none__'),
    enabled: Boolean(token && selectedGroupId && canReadInternal),
    staleTime: 30_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<GroupEventDto[]>(`/groups/${selectedGroupId}/events`, {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const allGroups = allGroupsQuery.data ?? [];
  const managedGroups = useMemo(
    () => allGroups.filter((g) => g.viewerRole === 'admin' || g.viewerRole === 'moderator'),
    [allGroups],
  );
  const joinedGroups = useMemo(
    () => allGroups.filter((g) => g.viewerMembershipStatus === 'active'),
    [allGroups],
  );

  // Auto-select "Your Feed" as default hub view once user has joined groups & no search active
  const autoSwitchedFeedRef = useRef(false);
  useEffect(() => {
    if (!autoSwitchedFeedRef.current && joinedGroups.length > 0 && !selectedGroupId && !hubSearch && !hubCategory) {
      autoSwitchedFeedRef.current = true;
      setHubView('feed');
    }
  }, [joinedGroups.length, selectedGroupId, hubSearch, hubCategory]);

  const activePostsList: GroupPostDto[] = useMemo(() => {
    if (selectedGroupId) return groupPostsQuery.data ?? [];
    if (hubView === 'feed') return groupsFeedQuery.data ?? [];
    return [];
  }, [selectedGroupId, groupPostsQuery.data, hubView, groupsFeedQuery.data]);

  const pinnedPosts = useMemo(
    () => activePostsList.filter((p) => p.isPinned && p.status === 'published'),
    [activePostsList],
  );
  const pendingPosts = useMemo(
    () => activePostsList.filter((p) => p.status === 'pending_group_approval'),
    [activePostsList],
  );
  const discussionPosts = useMemo(
    () => activePostsList.filter((p) => p.status === 'published'),
    [activePostsList],
  );

  // Auto-prefetch preview comments for top 6 visible group posts with comments + any open comment drawers
  const commentPostIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [pid, isOpen] of Object.entries(openCommentsMap)) {
      if (isOpen) ids.add(pid);
    }
    let count = 0;
    for (const p of activePostsList) {
      if (p.commentsCount > 0 && count < 6) {
        ids.add(p.id);
        count += 1;
      }
    }
    return Array.from(ids);
  }, [openCommentsMap, activePostsList]);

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
  // MUTATIONS & ACTIONS
  // =========================================================================

  const refreshGroups = useCallback(
    async (groupId?: string | null) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.groups.all });
      if (groupId) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.groups.detail(groupId) });
      }
    },
    [queryClient],
  );

  const onCreateGroup = async (payload: GroupFormPayload) => {
    setBusy(true);
    try {
      const res = await apiRequest<GroupSummaryDto>('/groups', {
        method: 'POST',
        token,
        lang,
        body: payload,
      });
      setCreateModalOpen(false);
      await refreshGroups(res.data.id);
      navigateToGroup(res.data.id);
      onFeedback('success', ar ? `تم إنشاء مجموعة "${res.data.name}" وتعيينك مديرًا لها.` : `Group "${res.data.name}" created.`);
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onUpdateGroup = async (payload: GroupFormPayload) => {
    if (!selectedGroup) return;
    setBusy(true);
    try {
      await apiRequest<GroupSummaryDto>(`/groups/${selectedGroup.id}`, {
        method: 'PATCH',
        token,
        lang,
        body: {
          name: payload.name,
          description: payload.description ?? null,
          privacyType: payload.privacyType,
          visibility: payload.visibility,
          category: payload.category ?? null,
          locationText: payload.locationText ?? null,
          coverMediaId: payload.coverMediaId ?? null,
          requirePostApproval: payload.requirePostApproval,
          allowAnonymousPosts: payload.allowAnonymousPosts,
        },
      });
      setEditModalOpen(false);
      await refreshGroups(selectedGroup.id);
      onFeedback('success', ar ? 'تم تحديث إعدادات المجموعة بنجاح.' : 'Group settings updated.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onQuickUploadCover = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedGroup) return;
    setUploadingCover(true);
    try {
      const up = await apiUploadMedia<MediaAssetItem>(file, token, lang);
      await apiRequest(`/groups/${selectedGroup.id}`, {
        method: 'PATCH',
        token,
        lang,
        body: { coverMediaId: up.data.id },
      });
      await refreshGroups(selectedGroup.id);
      onFeedback('success', ar ? 'تم تحديث صورة غلاف المجموعة.' : 'Group cover photo updated.');
    } catch (err) {
      handleErr(err);
    } finally {
      setUploadingCover(false);
    }
  };

  const onJoinGroup = async (groupId: string) => {
    setBusy(true);
    try {
      const res = await apiRequest<{ membershipStatus: string }>(`/groups/${groupId}/join`, {
        method: 'POST',
        token,
        lang,
      });
      await refreshGroups(groupId);
      onFeedback(
        'success',
        res.data.membershipStatus === 'pending'
          ? (ar ? 'أُرسل طلب الانضمام للمجموعة الخاصة بانتظار موافقة المشرف.' : 'Join request submitted for approval.')
          : (ar ? 'تم انضمامك إلى المجموعة بنجاح.' : 'Joined the group.'),
      );
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onLeaveGroup = async (groupId: string) => {
    setBusy(true);
    try {
      await apiRequest(`/groups/${groupId}/leave`, { method: 'POST', token, lang });
      setJoinedMenuOpen(false);
      await refreshGroups(groupId);
      onFeedback('success', ar ? 'تمت مغادرة المجموعة.' : 'Left the group.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onCreateGroupPost = async (payload: GroupComposerSubmitPayload) => {
    if (!selectedGroup) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ status: string }>(`/groups/${selectedGroup.id}/posts`, {
        method: 'POST',
        token,
        lang,
        body: payload,
      });
      await refreshGroups(selectedGroup.id);
      onFeedback(
        'success',
        res.data.status === 'pending_group_approval'
          ? (ar ? 'أُرسل منشورك لقائمة مراجعة المشرفين.' : 'Post submitted for moderator approval.')
          : (ar ? 'تم نشر المنشور في المجموعة.' : 'Post published to group.'),
      );
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onReactPost = async (postId: string, reactionType: ReactionType) => {
    try {
      await apiRequest('/reactions', {
        method: 'PUT',
        token,
        lang,
        body: { targetType: 'post', targetId: postId, reactionType },
      });
      await refreshGroups(selectedGroupId);
    } catch (err) {
      handleErr(err);
    }
  };

  const onVotePoll = async (groupId: string, pollId: string, optionId: string) => {
    try {
      await apiRequest(`/groups/${groupId}/polls/${pollId}/vote`, {
        method: 'POST',
        token,
        lang,
        body: { optionId },
      });
      await refreshGroups(groupId);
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
        refreshGroups(selectedGroupId),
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
        refreshGroups(selectedGroupId),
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

  const onSaveEditPost = async (postId: string, bodyText: string) => {
    setBusy(true);
    try {
      await apiRequest(`/posts/${postId}`, { method: 'PATCH', token, lang, body: { bodyText } });
      await refreshGroups(selectedGroupId);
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
      await refreshGroups(selectedGroupId);
      onFeedback('success', ar ? 'تم حذف المنشور.' : 'Post deleted.');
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
        refreshGroups(selectedGroupId),
        queryClient.invalidateQueries({ queryKey: queryKeys.savedPosts.all }),
      ]);
      onFeedback(
        'success',
        currentlySaved
          ? (ar ? 'تمت إزالة المنشور من المحفوظات.' : 'Removed from Saved.')
          : (ar ? 'تم حفظ المنشور في المحفوظات.' : 'Saved to Bookmarks.'),
      );
    } catch (err) {
      handleErr(err);
    }
  };

  const onTogglePinPost = async (groupId: string, postId: string, pinned: boolean) => {
    setBusy(true);
    try {
      await apiRequest(`/groups/${groupId}/posts/${postId}/pin`, {
        method: 'POST',
        token,
        lang,
        body: { pinned },
      });
      await refreshGroups(groupId);
      onFeedback(
        'success',
        pinned
          ? (ar ? 'تم تثبيت المنشور في العناصر المميزة.' : 'Post pinned to Featured.')
          : (ar ? 'تمت إزالة المنشور من العناصر المميزة.' : 'Post unpinned.'),
      );
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onApprovePendingPost = async (groupId: string, postId: string) => {
    setBusy(true);
    try {
      await apiRequest(`/groups/${groupId}/posts/${postId}/approve`, { method: 'POST', token, lang });
      await refreshGroups(groupId);
      onFeedback('success', ar ? 'تم اعتماد المنشور ونشره.' : 'Post approved and published.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onRejectPendingPost = async (groupId: string, postId: string) => {
    setBusy(true);
    try {
      await apiRequest(`/groups/${groupId}/posts/${postId}/reject`, { method: 'POST', token, lang });
      await refreshGroups(groupId);
      onFeedback('success', ar ? 'تم رفض المنشور المعلّق.' : 'Pending post declined.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onDecideJoin = async (userId: string, decision: 'approve' | 'reject') => {
    if (!selectedGroup) return;
    setBusy(true);
    try {
      await apiRequest(`/groups/${selectedGroup.id}/requests/${userId}/${decision}`, {
        method: 'POST',
        token,
        lang,
      });
      await refreshGroups(selectedGroup.id);
      onFeedback(
        'success',
        decision === 'approve'
          ? (ar ? 'تمت الموافقة على انضمام العضو.' : 'Member approved.')
          : (ar ? 'تم رفض طلب الانضمام.' : 'Join request declined.'),
      );
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onChangeMemberRole = async (userId: string, memberRole: 'member' | 'moderator' | 'admin') => {
    if (!selectedGroup) return;
    setBusy(true);
    try {
      await apiRequest(`/groups/${selectedGroup.id}/members/${userId}/role`, {
        method: 'PATCH',
        token,
        lang,
        body: { memberRole },
      });
      await refreshGroups(selectedGroup.id);
      onFeedback('success', ar ? 'تم تحديث دور العضو داخل المجموعة.' : 'Member role updated.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onRemoveMember = async (userId: string, ban: boolean) => {
    if (!selectedGroup) return;
    setBusy(true);
    try {
      await apiRequest(`/groups/${selectedGroup.id}/members/${userId}${ban ? '?ban=true' : ''}`, {
        method: 'DELETE',
        token,
        lang,
      });
      await refreshGroups(selectedGroup.id);
      onFeedback('success', ban ? (ar ? 'تم حظر العضو من المجموعة.' : 'Member banned.') : (ar ? 'تمت إزالة العضو.' : 'Member removed.'));
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGroup || ruleTitle.trim().length < 2) return;
    setBusy(true);
    try {
      await apiRequest(`/groups/${selectedGroup.id}/rules`, {
        method: 'POST',
        token,
        lang,
        body: { title: ruleTitle.trim(), ...(ruleDesc.trim() ? { description: ruleDesc.trim() } : {}) },
      });
      setRuleTitle('');
      setRuleDesc('');
      await refreshGroups(selectedGroup.id);
      onFeedback('success', ar ? 'تمت إضافة قاعدة المجموعة.' : 'Group rule added.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onDeleteRule = async (ruleId: string) => {
    if (!selectedGroup) return;
    setBusy(true);
    try {
      await apiRequest(`/groups/${selectedGroup.id}/rules/${ruleId}`, { method: 'DELETE', token, lang });
      await refreshGroups(selectedGroup.id);
      onFeedback('success', ar ? 'تم حذف القاعدة.' : 'Rule deleted.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onCreateGroupEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGroup || evTitle.trim().length < 2 || !evLocation.trim() || !evStartsAt) return;
    setBusy(true);
    try {
      await apiRequest(`/groups/${selectedGroup.id}/events`, {
        method: 'POST',
        token,
        lang,
        body: {
          title: evTitle.trim(),
          locationText: evLocation.trim(),
          startsAt: new Date(evStartsAt).toISOString(),
          ...(evDesc.trim() ? { description: evDesc.trim() } : {}),
          category: 'community',
        },
      });
      setEvTitle('');
      setEvLocation('');
      setEvStartsAt('');
      setEvDesc('');
      setEventModalOpen(false);
      await refreshGroups(selectedGroup.id);
      onFeedback('success', ar ? 'تم إنشاء مناسبة المجموعة.' : 'Group event created.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onRsvpEvent = async (eventId: string, status: 'going' | 'interested') => {
    try {
      await apiRequest(`/events/${eventId}/rsvp`, {
        method: 'POST',
        token,
        lang,
        body: { status },
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.groups.events(selectedGroupId ?? '__none__') });
      onFeedback('success', status === 'going' ? (ar ? 'تم تأكيد حضورك للمناسبة.' : 'Marked as Going.') : (ar ? 'تم تسجيل اهتمامك.' : 'Marked as Interested.'));
    } catch (err) {
      handleErr(err);
    }
  };

  const copyGroupInviteLink = (group: GroupSummaryDto) => {
    const url = `${window.location.origin}${groupHref(group.id)}`;
    void navigator.clipboard?.writeText(url);
    onFeedback('success', ar ? 'تم نسخ رابط دعوة المجموعة للمشاركة.' : 'Group invite link copied.');
  };

  const renderGroupPostList = (list: GroupPostDto[], showGroupContext = false) =>
    list.map((gp) => (
      <GroupPostCard
        key={gp.id}
        post={gp}
        lang={lang}
        token={token}
        currentUser={currentUser}
        busy={busy}
        showGroupContext={showGroupContext}
        isStaff={isStaff || gp.canPin}
        comments={commentsByPost[gp.id] ?? []}
        commentsOpen={Boolean(openCommentsMap[gp.id])}
        onOpenGroup={(gid) => navigateToGroup(gid)}
        onInspectAuthor={onInspectProfile}
        onReact={onReactPost}
        onVotePoll={onVotePoll}
        onToggleComments={(pid) => setOpenCommentsMap((prev) => ({ ...prev, [pid]: !prev[pid] }))}
        onAddComment={onAddComment}
        onEditComment={onEditComment}
        onDeleteComment={onDeleteComment}
        onReactComment={onReactComment}
        onSaveEdit={onSaveEditPost}
        onDelete={onDeletePost}
        onToggleSave={onToggleSavePost}
        onTogglePin={onTogglePinPost}
        onApprovePending={onApprovePendingPost}
        onRejectPending={onRejectPendingPost}
      />
    ));

  // =========================================================================
  // VIEW B: FACEBOOK-EXACT GROUP DETAIL PAGE (/groups/:groupId)
  // =========================================================================
  if (selectedGroupId) {
    const members = groupMembersQuery.data ?? [];
    const staffMembers = members.filter((m) => m.memberRole === 'admin' || m.memberRole === 'moderator');
    const regularMembers = members.filter((m) => m.memberRole === 'member');
    const pendingRequests = pendingMembersQuery.data ?? [];
    const mediaGallery = groupMediaQuery.data ?? [];
    const eventsList = groupEventsQuery.data ?? [];
    const totalPendingMod = (selectedGroup?.pendingRequestsCount ?? 0) + (selectedGroup?.pendingPostsCount ?? 0);

    return (
      <div className="ym-grp-detail-page">
        {/* Back to Groups Hub Breadcrumb */}
        <div className="ym-grp-breadcrumb">
          <a
            href="/groups"
            className="ym-grp-back-link"
            onClick={(e) => {
              if (!isPlainLeftClick(e)) return;
              e.preventDefault();
              navigateToGroup(null);
            }}
          >
            <ArrowRightIcon size={16} />
            <span>{ar ? 'العودة إلى المجموعات' : 'Back to Groups'}</span>
          </a>
        </div>

        {groupDetailQuery.isPending && !selectedGroup ? (
          <div className="card" style={{ padding: '2.5rem', textAlign: 'center', color: 'var(--yamna-text-secondary)' }}>
            {ar ? 'جاري تحميل المجموعة...' : 'Loading group...'}
          </div>
        ) : !selectedGroup ? (
          <EmptyState
            icon={<GroupsIcon size={30} />}
            title={ar ? 'المجموعة غير موجودة أو مخفية' : 'Group not found'}
            description={ar ? 'ربما حُذفت المجموعة أو أصبحت مخفية للأعضاء فقط.' : 'This group may have been removed or set to hidden.'}
          />
        ) : (
          <>
            {/* ===============================================================
             * FACEBOOK-EXACT GROUP HERO HEADER (Cover + Managed By + Title + Tabs)
             * =============================================================== */}
            <section className="card ym-grp-hero-card">
              <div className="ym-grp-cover-wrap">
                <GroupCoverImage mediaId={selectedGroup.coverMediaId} token={token} className="ym-grp-cover-banner">
                  {!selectedGroup.coverMediaId && (
                    <div className="ym-grp-cover-emblem">
                      <GroupsIcon size={40} />
                    </div>
                  )}
                </GroupCoverImage>

                {isAdmin && (
                  <>
                    <input
                      ref={coverInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      style={{ display: 'none' }}
                      onChange={(e) => void onQuickUploadCover(e)}
                    />
                    <button
                      type="button"
                      className="ym-grp-cover-edit-btn"
                      disabled={uploadingCover}
                      onClick={() => coverInputRef.current?.click()}
                    >
                      <CameraIcon size={15} />
                      <span>{uploadingCover ? (ar ? 'جاري الرفع...' : 'Uploading...') : (ar ? 'تعديل الغلاف' : 'Edit Cover')}</span>
                    </button>
                  </>
                )}
              </div>

              {/* Iconic Facebook "Group managed by ..." Brand Attribution Bar */}
              {selectedGroup.managedBy && (
                <div className="ym-grp-managed-bar">
                  <span>{ar ? 'مجموعة تتم إدارتها بواسطة' : 'Group managed by'}</span>
                  <a
                    href={profileHref(selectedGroup.managedBy.username)}
                    className="ym-grp-managed-link"
                    dir="auto"
                    onClick={(e) => {
                      if (!isPlainLeftClick(e)) return;
                      e.preventDefault();
                      onInspectProfile?.(selectedGroup.managedBy!.username);
                    }}
                  >
                    {selectedGroup.managedBy.fullName}
                  </a>
                </div>
              )}

              {/* Group Identity + Member Avatar Stack + Action Cluster */}
              <div className="ym-grp-identity-wrap">
                <div className="ym-grp-identity-main">
                  <h1 className="ym-grp-title" dir="auto">{selectedGroup.name}</h1>

                  <div className="ym-grp-meta-line">
                    <span className="ym-grp-meta-pill">
                      {selectedGroup.privacyType === 'private' ? <LockIcon size={14} /> : <GlobeIcon size={14} />}
                      <span>{selectedGroup.privacyType === 'private' ? (ar ? 'مجموعة خاصة' : 'Private group') : (ar ? 'مجموعة عامة' : 'Public group')}</span>
                    </span>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      className="ym-grp-members-count-btn"
                      onClick={() => setDetailTab('members')}
                    >
                      {formatCompactCount(selectedGroup.membersCount, lang)} {ar ? 'عضو' : 'members'}
                    </button>
                    {selectedGroup.category && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="ym-grp-meta-tag">{selectedGroup.category}</span>
                      </>
                    )}
                    {selectedGroup.locationText && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="ym-grp-meta-pill">
                          <MapPinIcon size={13} />
                          <span dir="auto">{selectedGroup.locationText}</span>
                        </span>
                      </>
                    )}
                  </div>

                  {/* Overlapping Member Avatars Stack */}
                  {selectedGroup.memberAvatars.length > 0 && (
                    <button
                      type="button"
                      className="ym-grp-avatar-stack"
                      onClick={() => setDetailTab('members')}
                      aria-label={ar ? 'عرض قائمة الأعضاء' : 'View group members'}
                    >
                      {selectedGroup.memberAvatars.map((av) => (
                        <span key={av.id} className="ym-grp-stack-item">
                          <Avatar name={av.fullName} mediaId={av.avatarMediaId} token={token} size="xs" />
                        </span>
                      ))}
                    </button>
                  )}
                </div>

                {/* Primary Actions Cluster */}
                <div className="ym-grp-hero-actions">
                  {isMember ? (
                    <div className="fb-popover-anchor">
                      <button
                        type="button"
                        className="btn btn-secondary ym-grp-btn-joined"
                        onClick={() => setJoinedMenuOpen((v) => !v)}
                        aria-expanded={joinedMenuOpen}
                      >
                        <UserCheckIcon size={16} />
                        <span>{ar ? 'تم الانضمام' : 'Joined'}</span>
                        <ChevronDownIcon size={15} />
                      </button>
                      {joinedMenuOpen && (
                        <div className="ds-context-menu" role="menu">
                          <button
                            type="button"
                            role="menuitem"
                            className="ds-context-item danger"
                            disabled={busy}
                            onClick={() => void onLeaveGroup(selectedGroup.id)}
                          >
                            <XIcon size={15} />
                            <span>{ar ? 'مغادرة المجموعة' : 'Leave Group'}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : selectedGroup.viewerMembershipStatus === 'pending' ? (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={busy}
                      onClick={() => void onLeaveGroup(selectedGroup.id)}
                    >
                      {ar ? 'إلغاء طلب الانضمام' : 'Cancel Request'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() => void onJoinGroup(selectedGroup.id)}
                    >
                      <UserPlusIcon size={16} />
                      <span>
                        {selectedGroup.privacyType === 'private'
                          ? (ar ? 'طلب الانضمام إلى المجموعة' : 'Request to Join')
                          : (ar ? 'انضمام إلى المجموعة' : 'Join Group')}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => copyGroupInviteLink(selectedGroup)}
                  >
                    <ShareIcon size={15} />
                    <span>{ar ? 'دعوة' : 'Invite'}</span>
                  </button>

                  {isAdmin ? (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setEditModalOpen(true)}
                      aria-label={ar ? 'إعدادات المجموعة' : 'Group Settings'}
                    >
                      <SlidersIcon size={15} />
                      <span>{ar ? 'الإعدادات' : 'Settings'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      data-report-group-btn="true"
                      onClick={() =>
                        openReport({
                          targetType: 'group',
                          targetId: selectedGroup.id,
                          targetOwnerId: selectedGroup.managedBy?.id ?? null,
                          targetOwnerName: selectedGroup.managedBy?.fullName ?? selectedGroup.name,
                          targetOwnerUsername: selectedGroup.managedBy?.username ?? null,
                          targetPreview: selectedGroup.description ?? selectedGroup.name,
                        })
                      }
                      aria-label={ar ? 'إبلاغ عن المجموعة' : 'Report Group'}
                    >
                      <AlertTriangleIcon size={15} />
                      <span>{ar ? 'إبلاغ' : 'Report'}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Facebook-Exact Horizontal Tab Bar */}
              <div className="ym-grp-tablist" role="tablist" aria-label={ar ? 'أقسام المجموعة' : 'Group sections'}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={detailTab === 'about'}
                  className={`ym-grp-tab ${detailTab === 'about' ? 'active' : ''}`}
                  onClick={() => setDetailTab('about')}
                >
                  {ar ? 'حول' : 'About'}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={detailTab === 'discussion'}
                  className={`ym-grp-tab ${detailTab === 'discussion' ? 'active' : ''}`}
                  onClick={() => setDetailTab('discussion')}
                >
                  {ar ? 'مناقشة' : 'Discussion'}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={detailTab === 'featured'}
                  className={`ym-grp-tab ${detailTab === 'featured' ? 'active' : ''}`}
                  onClick={() => setDetailTab('featured')}
                >
                  {ar ? 'العناصر المميزة' : 'Featured'}
                  {pinnedPosts.length > 0 && <span className="ym-grp-tab-count">{pinnedPosts.length}</span>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={detailTab === 'members'}
                  className={`ym-grp-tab ${detailTab === 'members' ? 'active' : ''}`}
                  onClick={() => setDetailTab('members')}
                >
                  {ar ? 'الأعضاء' : 'People'}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={detailTab === 'media'}
                  className={`ym-grp-tab ${detailTab === 'media' ? 'active' : ''}`}
                  onClick={() => setDetailTab('media')}
                >
                  {ar ? 'الوسائط' : 'Media'}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={detailTab === 'events'}
                  className={`ym-grp-tab ${detailTab === 'events' ? 'active' : ''}`}
                  onClick={() => setDetailTab('events')}
                >
                  {ar ? 'المناسبات' : 'Events'}
                </button>
                {isStaff && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={detailTab === 'moderation'}
                    className={`ym-grp-tab ${detailTab === 'moderation' ? 'active' : ''}`}
                    onClick={() => setDetailTab('moderation')}
                  >
                    <ShieldIcon size={14} />
                    <span>{ar ? 'أدوات المشرف' : 'Moderation'}</span>
                    {totalPendingMod > 0 && <span className="ym-grp-tab-badge">{totalPendingMod}</span>}
                  </button>
                )}
              </div>
            </section>

            {/* ===============================================================
             * PRIVATE GROUP GATE (for non-members)
             * =============================================================== */}
            {!canReadInternal && detailTab !== 'about' ? (
              <div className="card ym-grp-private-gate">
                <div className="ym-grp-private-icon">
                  <LockIcon size={28} />
                </div>
                <h2>{ar ? 'هذه مجموعة خاصة' : 'This Group Is Private'}</h2>
                <p>
                  {ar
                    ? 'انضم إلى هذه المجموعة للاطلاع على المناقشات والأعضاء والوسائط أو المشاركة فيها.'
                    : 'Join this group to view or participate in discussions, people, and media.'}
                </p>
                {selectedGroup.description && (
                  <div className="ym-grp-private-desc" dir="auto">
                    {selectedGroup.description}
                  </div>
                )}
                {selectedGroup.viewerMembershipStatus !== 'pending' && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() => void onJoinGroup(selectedGroup.id)}
                  >
                    {ar ? 'طلب الانضمام الآن' : 'Request to Join'}
                  </button>
                )}
              </div>
            ) : detailTab === 'discussion' ? (
              /* =============================================================
               * TAB: مناقشة (FACEBOOK 2-COLUMN ASYMMETRIC DISCUSSION LAYOUT)
               * ============================================================= */
              <div className="ym-grp-discussion-grid">
                {/* Main Stream (~63%) */}
                <div className="ym-grp-main-col">
                  {/* Collapsible Featured Section (Exact Facebook "العناصر المميزة") */}
                  {pinnedPosts.length > 0 && (
                    <section className="card ym-grp-featured-box">
                      <button
                        type="button"
                        className="ym-grp-featured-head"
                        aria-expanded={featuredExpanded}
                        onClick={() => setFeaturedExpanded((v) => !v)}
                      >
                        <div className="row-inline" style={{ gap: '0.45rem' }}>
                          <h2>{ar ? 'العناصر المميزة' : 'Featured'}</h2>
                          <span className="ym-grp-info-dot" title={ar ? 'المنشورات المثبّتة من قبل مشرفي المجموعة' : 'Posts pinned by group admins'}>
                            <InfoIcon size={15} />
                          </span>
                          <span className="badge">{pinnedPosts.length}</span>
                        </div>
                        {featuredExpanded ? <ChevronUpIcon size={18} /> : <ChevronDownIcon size={18} />}
                      </button>
                      {featuredExpanded && (
                        <div className="ym-grp-featured-list">
                          {renderGroupPostList(pinnedPosts.slice(0, 2), false)}
                        </div>
                      )}
                    </section>
                  )}

                  {/* Rich Group Post Composer (Active Members Only) */}
                  {isMember && (
                    <GroupComposer
                      group={selectedGroup}
                      currentUser={currentUser}
                      lang={lang}
                      token={token}
                      busy={busy}
                      isStaff={isStaff}
                      onSubmit={onCreateGroupPost}
                      onFeedback={onFeedback}
                    />
                  )}

                  {/* Pending Posts Staff Alert Strip */}
                  {isStaff && pendingPosts.length > 0 && (
                    <div className="card ym-grp-staff-alert">
                      <div className="row-inline" style={{ gap: '0.55rem' }}>
                        <ShieldIcon size={18} />
                        <span>
                          {ar
                            ? `يوجد ${pendingPosts.length} منشور بانتظار اعتمادك في هذه المجموعة.`
                            : `${pendingPosts.length} pending post(s) awaiting your review.`}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => setDetailTab('moderation')}
                      >
                        {ar ? 'مراجعة الآن' : 'Review'}
                      </button>
                    </div>
                  )}

                  {/* Sort & Inline Search Toolbar */}
                  <div className="card ym-grp-filter-bar">
                    <div className="ym-grp-sort-pills">
                      <button
                        type="button"
                        className={`ym-grp-sort-pill ${postSort === 'recent' ? 'active' : ''}`}
                        onClick={() => setPostSort('recent')}
                      >
                        {ar ? 'أحدث المنشورات' : 'New posts'}
                      </button>
                      <button
                        type="button"
                        className={`ym-grp-sort-pill ${postSort === 'top' ? 'active' : ''}`}
                        onClick={() => setPostSort('top')}
                      >
                        {ar ? 'الأكثر تفاعلاً' : 'Most relevant'}
                      </button>
                    </div>

                    <div className="ym-grp-inline-search">
                      <SearchIcon size={15} />
                      <input
                        type="search"
                        dir={groupPostSearch ? 'auto' : undefined}
                        placeholder={ar ? 'ابحث في المجموعة...' : 'Search this group...'}
                        value={groupPostSearch}
                        onChange={(e) => setGroupPostSearch(e.target.value)}
                      />
                    </div>
                  </div>

                  {/* Discussion Posts Stream */}
                  {groupPostsQuery.isPending ? (
                    <div className="card" style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--yamna-text-secondary)' }}>
                      {ar ? 'جاري تحميل المناقشات...' : 'Loading discussions...'}
                    </div>
                  ) : discussionPosts.length === 0 ? (
                    <EmptyState
                      icon={<GroupsIcon size={28} />}
                      title={groupPostSearch ? (ar ? 'لا توجد نتائج مطابقة' : 'No matching posts') : (ar ? 'ابدأ أول نقاش في المجموعة' : 'Start the first discussion')}
                      description={
                        isMember
                          ? (ar ? 'اكتب سؤالًا أو شارك صورة أو أنشئ استطلاع رأي مع أعضاء المجموعة من الأعلى.' : 'Post a question, photo, or poll above to kick off the conversation.')
                          : (ar ? 'انضم إلى المجموعة للمشاركة في النقاشات.' : 'Join this group to participate.')
                      }
                    />
                  ) : (
                    <div className="stack" style={{ gap: '0.85rem' }}>
                      {renderGroupPostList(discussionPosts, false)}
                    </div>
                  )}
                </div>

                {/* Sticky End Sidebar (~37% — Exact Facebook "حول" + "قواعد المجموعة" + "أحدث الوسائط") */}
                <aside className="ym-grp-side-col">
                  {/* Card 1: حول (About) */}
                  <section className="card ym-grp-side-card">
                    <h2>{ar ? 'حول' : 'About'}</h2>
                    {selectedGroup.description && (
                      <div style={{ marginBottom: '0.85rem' }}>
                        <p dir="auto" className="ym-grp-about-desc">
                          {!aboutExpanded && selectedGroup.description.length > 160
                            ? `${selectedGroup.description.slice(0, 160).trimEnd()}…`
                            : selectedGroup.description}
                        </p>
                        {selectedGroup.description.length > 160 && (
                          <button
                            type="button"
                            className="ds-see-more-btn"
                            onClick={() => setAboutExpanded((v) => !v)}
                          >
                            {aboutExpanded ? (ar ? 'عرض أقل' : 'See less') : (ar ? 'عرض المزيد' : 'See more')}
                          </button>
                        )}
                      </div>
                    )}

                    <div className="ym-grp-about-facts">
                      <div className="ym-grp-fact-row">
                        {selectedGroup.privacyType === 'private' ? <LockIcon size={18} /> : <GlobeIcon size={18} />}
                        <div>
                          <strong>{selectedGroup.privacyType === 'private' ? (ar ? 'خاصة' : 'Private') : (ar ? 'عامة' : 'Public')}</strong>
                          <span>
                            {selectedGroup.privacyType === 'private'
                              ? (ar ? 'يمكن للأعضاء فقط رؤية من في المجموعة وما يقومون بنشره.' : 'Only members can see who is in the group and what they post.')
                              : (ar ? 'يمكن لأي شخص رؤية أعضاء المجموعة وما يقومون بنشره.' : 'Anyone can see who is in the group and what they post.')}
                          </span>
                        </div>
                      </div>

                      <div className="ym-grp-fact-row">
                        {selectedGroup.visibility === 'hidden' ? <EyeOffIcon size={18} /> : <EyeIcon size={18} />}
                        <div>
                          <strong>{selectedGroup.visibility === 'hidden' ? (ar ? 'مخفية' : 'Hidden') : (ar ? 'مرئية' : 'Visible')}</strong>
                          <span>
                            {selectedGroup.visibility === 'hidden'
                              ? (ar ? 'يمكن للأعضاء فقط العثور على هذه المجموعة.' : 'Only members can find this group.')
                              : (ar ? 'يمكن لأي شخص العثور على هذه المجموعة.' : 'Anyone can find this group.')}
                          </span>
                        </div>
                      </div>

                      {selectedGroup.locationText && (
                        <div className="ym-grp-fact-row">
                          <MapPinIcon size={18} />
                          <div>
                            <strong dir="auto">{selectedGroup.locationText}</strong>
                            <span>{selectedGroup.category || (ar ? 'مجتمع محلي' : 'Community')}</span>
                          </div>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      className="btn btn-secondary btn-block btn-sm"
                      style={{ marginTop: '0.85rem' }}
                      onClick={() => setDetailTab('about')}
                    >
                      {ar ? 'معرفة المزيد' : 'Learn more'}
                    </button>
                  </section>

                  {/* Card 2: قواعد المجموعة (Group Rules) */}
                  {selectedGroup.rules.length > 0 && (
                    <section className="card ym-grp-side-card">
                      <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.65rem' }}>
                        <h2 style={{ margin: 0 }}>{ar ? 'قواعد المجموعة' : 'Group Rules'}</h2>
                        <span className="badge">{selectedGroup.rules.length}</span>
                      </div>
                      <ol className="ym-grp-rules-list">
                        {selectedGroup.rules.map((rl, i) => (
                          <li key={rl.id} className="ym-grp-rule-item">
                            <span className="ym-grp-rule-num">{i + 1}</span>
                            <div>
                              <strong dir="auto">{rl.title}</strong>
                              {rl.description && <p dir="auto">{rl.description}</p>}
                            </div>
                          </li>
                        ))}
                      </ol>
                    </section>
                  )}

                  {/* Card 3: أحدث الوسائط (Recent Media 3×3 Grid — Exact Facebook Widget) */}
                  <section className="card ym-grp-side-card">
                    <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.65rem' }}>
                      <h2 style={{ margin: 0 }}>{ar ? 'أحدث الوسائط' : 'Recent Media'}</h2>
                      {mediaGallery.length > 0 && (
                        <button type="button" className="fb-link-btn" style={{ padding: 0, fontSize: '0.8rem' }} onClick={() => setDetailTab('media')}>
                          {ar ? 'عرض الكل' : 'See all'}
                        </button>
                      )}
                    </div>
                    {mediaGallery.length === 0 ? (
                      <p className="ds-rail-empty">{ar ? 'لم تُنشر صور أو فيديوهات في المجموعة بعد.' : 'No photos or videos shared yet.'}</p>
                    ) : (
                      <div className="ym-grp-recent-grid">
                        {mediaGallery.slice(0, 9).map((item) => (
                          <RecentMediaThumb
                            key={`${item.postId}-${item.id}`}
                            item={item}
                            token={token}
                            onClick={() => setDetailTab('media')}
                          />
                        ))}
                      </div>
                    )}
                  </section>
                </aside>
              </div>
            ) : detailTab === 'about' ? (
              /* =============================================================
               * TAB: حول (Full About + Activity Stats + History + Rules)
               * ============================================================= */
              <div className="ym-grp-single-col">
                <section className="card">
                  <h2 style={{ marginTop: 0 }}>{ar ? 'حول هذه المجموعة' : 'About this group'}</h2>
                  <p dir="auto" style={{ color: 'var(--yamna-text-primary)', lineHeight: 1.65 }}>
                    {selectedGroup.description || (ar ? 'لا يوجد وصف تفصيلي بعد.' : 'No description provided yet.')}
                  </p>
                  <hr className="divider" />
                  <div className="ym-grp-stats-grid">
                    <div className="ym-grp-stat-tile">
                      <strong>{formatCompactCount(selectedGroup.membersCount, lang)}</strong>
                      <span>{ar ? 'إجمالي الأعضاء' : 'Total Members'}</span>
                    </div>
                    <div className="ym-grp-stat-tile">
                      <strong>{formatCompactCount(selectedGroup.postsCount, lang)}</strong>
                      <span>{ar ? 'إجمالي المنشورات' : 'Total Posts'}</span>
                    </div>
                    <div className="ym-grp-stat-tile">
                      <strong>{formatCompactCount(selectedGroup.postsLastWeekCount, lang)}</strong>
                      <span>{ar ? 'منشورات آخر 7 أيام' : 'Posts in last 7 days'}</span>
                    </div>
                    <div className="ym-grp-stat-tile">
                      <strong>{formatRelativeTime(selectedGroup.createdAt, lang)}</strong>
                      <span>{ar ? 'تاريخ التأسيس' : 'Created'}</span>
                    </div>
                  </div>
                </section>

                <section className="card">
                  <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.75rem' }}>
                    <h2 style={{ margin: 0 }}>{ar ? 'قواعد المجموعة من المشرفين' : 'Group Rules from Admins'}</h2>
                    {isStaff && (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDetailTab('moderation')}>
                        {ar ? 'إدارة القواعد' : 'Manage Rules'}
                      </button>
                    )}
                  </div>
                  {selectedGroup.rules.length === 0 ? (
                    <p style={{ color: 'var(--yamna-text-secondary)', margin: 0 }}>
                      {ar ? 'لم يضف المشرفون قواعد مخصصة بعد. تسري قواعد مجتمع يمنا العامة.' : 'No custom rules yet. YAMNA Community Standards apply.'}
                    </p>
                  ) : (
                    <ol className="ym-grp-rules-list">
                      {selectedGroup.rules.map((rl, i) => (
                        <li key={rl.id} className="ym-grp-rule-item">
                          <span className="ym-grp-rule-num">{i + 1}</span>
                          <div>
                            <strong dir="auto">{rl.title}</strong>
                            {rl.description && <p dir="auto">{rl.description}</p>}
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              </div>
            ) : detailTab === 'featured' ? (
              /* =============================================================
               * TAB: العناصر المميزة (Featured / Pinned Posts)
               * ============================================================= */
              <div className="ym-grp-single-col">
                {pinnedPosts.length === 0 ? (
                  <EmptyState
                    icon={<ShieldIcon size={28} />}
                    title={ar ? 'لا توجد عناصر مميزة حاليًا' : 'No Featured Posts Yet'}
                    description={
                      isStaff
                        ? (ar ? 'يمكنك تثبيت أي منشور مهم من قائمة الخيارات (•••) ليظهر هنا وفي أعلى المناقشة.' : 'Pin important posts from the post menu (•••) to feature them here.')
                        : (ar ? 'ستظهر هنا المنشورات والإعلانات التي يثبتها مشرفو المجموعة.' : 'Announcements pinned by admins will appear here.')
                    }
                  />
                ) : (
                  <div className="stack" style={{ gap: '0.85rem' }}>
                    {renderGroupPostList(pinnedPosts, false)}
                  </div>
                )}
              </div>
            ) : detailTab === 'members' ? (
              /* =============================================================
               * TAB: الأعضاء (People — Admins/Mods + Members + Search + Roles)
               * ============================================================= */
              <div className="ym-grp-single-col">
                <section className="card">
                  <div className="row-inline" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.65rem', marginBottom: '0.85rem' }}>
                    <h2 style={{ margin: 0 }}>
                      {ar ? `الأعضاء · ${formatCompactCount(selectedGroup.membersCount, lang)}` : `Members · ${formatCompactCount(selectedGroup.membersCount, lang)}`}
                    </h2>
                    <div className="ym-grp-inline-search" style={{ minWidth: '220px' }}>
                      <SearchIcon size={15} />
                      <input
                        type="search"
                        dir={memberSearch ? 'auto' : undefined}
                        placeholder={ar ? 'ابحث عن عضو...' : 'Find a member...'}
                        value={memberSearch}
                        onChange={(e) => setMemberSearch(e.target.value)}
                      />
                    </div>
                  </div>

                  {/* Admins & Moderators */}
                  <h3 className="ym-grp-member-section-title">
                    <ShieldIcon size={15} />
                    <span>{ar ? `المديرون والمشرفون (${staffMembers.length})` : `Admins & Moderators (${staffMembers.length})`}</span>
                  </h3>
                  <div className="stack" style={{ gap: '0.55rem', marginBottom: '1.15rem' }}>
                    {staffMembers.map((m) => (
                      <div key={m.userId} className="ym-grp-member-row">
                        <a
                          href={profileHref(m.username)}
                          className="ds-person-link"
                          style={{ flex: 1 }}
                          onClick={(e) => {
                            if (!isPlainLeftClick(e)) return;
                            e.preventDefault();
                            onInspectProfile?.(m.username);
                          }}
                        >
                          <Avatar name={m.fullName} mediaId={m.avatarMediaId} token={token} size="md" />
                          <div>
                            <div style={{ fontWeight: 700 }} dir="auto">{m.fullName}</div>
                            <div className="row-inline" style={{ gap: '0.35rem', fontSize: '0.78rem', color: 'var(--yamna-text-secondary)' }}>
                              <span className="badge badge-role">
                                {m.memberRole === 'admin' ? (ar ? 'مدير' : 'Admin') : (ar ? 'مشرف' : 'Moderator')}
                              </span>
                              <span className="mono">@{m.username}</span>
                            </div>
                          </div>
                        </a>

                        {isAdmin && m.userId !== currentUser.id && (
                          <div className="row-inline" style={{ gap: '0.35rem' }}>
                            <select
                              className="select"
                              style={{ width: 'auto', minHeight: '34px' }}
                              value={m.memberRole}
                              disabled={busy}
                              onChange={(e) => void onChangeMemberRole(m.userId, e.target.value as 'member' | 'moderator' | 'admin')}
                            >
                              <option value="member">{ar ? 'عضو' : 'Member'}</option>
                              <option value="moderator">{ar ? 'مشرف' : 'Moderator'}</option>
                              <option value="admin">{ar ? 'مدير' : 'Admin'}</option>
                            </select>
                            <button
                              type="button"
                              className="ds-icon-ghost-btn"
                              title={ar ? 'إزالة من المجموعة' : 'Remove member'}
                              disabled={busy}
                              onClick={() => void onRemoveMember(m.userId, false)}
                            >
                              <TrashIcon size={15} />
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Regular Members */}
                  <h3 className="ym-grp-member-section-title">
                    <UsersIcon size={15} />
                    <span>{ar ? `الأعضاء (${regularMembers.length})` : `Members (${regularMembers.length})`}</span>
                  </h3>
                  {regularMembers.length === 0 ? (
                    <p style={{ color: 'var(--yamna-text-secondary)', fontSize: '0.88rem', margin: 0 }}>
                      {ar ? 'لا يوجد أعضاء آخرون مطابقون للبحث.' : 'No other members found.'}
                    </p>
                  ) : (
                    <div className="stack" style={{ gap: '0.55rem' }}>
                      {regularMembers.map((m) => (
                        <div key={m.userId} className="ym-grp-member-row">
                          <a
                            href={profileHref(m.username)}
                            className="ds-person-link"
                            style={{ flex: 1 }}
                            onClick={(e) => {
                              if (!isPlainLeftClick(e)) return;
                              e.preventDefault();
                              onInspectProfile?.(m.username);
                            }}
                          >
                            <Avatar name={m.fullName} mediaId={m.avatarMediaId} token={token} size="md" />
                            <div>
                              <div style={{ fontWeight: 700 }} dir="auto">{m.fullName}</div>
                              <div className="mono" style={{ fontSize: '0.78rem', color: 'var(--yamna-text-secondary)' }}>
                                @{m.username}
                              </div>
                            </div>
                          </a>

                          {isStaff && m.userId !== currentUser.id && (
                            <div className="row-inline" style={{ gap: '0.35rem' }}>
                              {isAdmin && (
                                <select
                                  className="select"
                                  style={{ width: 'auto', minHeight: '34px' }}
                                  value={m.memberRole}
                                  disabled={busy}
                                  onChange={(e) => void onChangeMemberRole(m.userId, e.target.value as 'member' | 'moderator' | 'admin')}
                                >
                                  <option value="member">{ar ? 'عضو' : 'Member'}</option>
                                  <option value="moderator">{ar ? 'مشرف' : 'Moderator'}</option>
                                  <option value="admin">{ar ? 'مدير' : 'Admin'}</option>
                                </select>
                              )}
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                title={ar ? 'إزالة من المجموعة' : 'Remove'}
                                disabled={busy}
                                onClick={() => void onRemoveMember(m.userId, false)}
                              >
                                {ar ? 'إزالة' : 'Remove'}
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                title={ar ? 'حظر من المجموعة' : 'Ban'}
                                disabled={busy}
                                onClick={() => void onRemoveMember(m.userId, true)}
                              >
                                <BanIcon size={13} />
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ) : detailTab === 'media' ? (
              /* =============================================================
               * TAB: الوسائط (Full Media Gallery with Lightbox)
               * ============================================================= */
              <div className="ym-grp-single-col">
                <section className="card">
                  <h2 style={{ marginTop: 0 }}>
                    <ImageIcon size={18} /> {ar ? `وسائط المجموعة (${mediaGallery.length})` : `Group Media (${mediaGallery.length})`}
                  </h2>
                  {mediaGallery.length === 0 ? (
                    <EmptyState
                      icon={<ImageIcon size={28} />}
                      title={ar ? 'لا توجد صور أو فيديوهات بعد' : 'No media yet'}
                      description={ar ? 'ستظهر جميع الصور والفيديوهات المنشورة في هذه المجموعة هنا تلقائيًا.' : 'All photos and videos posted in this group will appear here.'}
                    />
                  ) : (
                    <MediaGrid media={mediaGallery} token={token} lang={lang} />
                  )}
                </section>
              </div>
            ) : detailTab === 'events' ? (
              /* =============================================================
               * TAB: المناسبات (Group Events & RSVP)
               * ============================================================= */
              <div className="ym-grp-single-col">
                <section className="card">
                  <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.85rem' }}>
                    <h2 style={{ margin: 0 }}>
                      <CalendarIcon size={18} /> {ar ? 'مناسبات وفعاليات المجموعة' : 'Group Events'}
                    </h2>
                    {isMember && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => setEventModalOpen((v) => !v)}
                      >
                        <PlusIcon size={14} /> {ar ? 'إنشاء مناسبة' : 'Create Event'}
                      </button>
                    )}
                  </div>

                  {eventModalOpen && (
                    <form className="ym-grp-inline-form" onSubmit={(e) => void onCreateGroupEvent(e)}>
                      <div className="fb-name-row">
                        <div className="form-group">
                          <label>{ar ? 'عنوان المناسبة *' : 'Event Title *'}</label>
                          <input
                            className="input"
                            required
                            dir={evTitle ? 'auto' : undefined}
                            placeholder={ar ? 'مثال: لقاء مطوري صنعاء الأسبوعي' : 'e.g. Weekly Tech Meetup'}
                            value={evTitle}
                            onChange={(e) => setEvTitle(e.target.value)}
                          />
                        </div>
                        <div className="form-group">
                          <label>{ar ? 'المكان / الرابط *' : 'Location *'}</label>
                          <input
                            className="input"
                            required
                            dir={evLocation ? 'auto' : undefined}
                            placeholder={ar ? 'مثال: صنعاء — حدة / بث مباشر' : 'e.g. Sanaa / Online'}
                            value={evLocation}
                            onChange={(e) => setEvLocation(e.target.value)}
                          />
                        </div>
                      </div>
                      <div className="fb-name-row">
                        <div className="form-group">
                          <label>{ar ? 'التاريخ والوقت *' : 'Date & Time *'}</label>
                          <input
                            className="input"
                            type="datetime-local"
                            required
                            value={evStartsAt}
                            onChange={(e) => setEvStartsAt(e.target.value)}
                          />
                        </div>
                        <div className="form-group">
                          <label>{ar ? 'تفاصيل إضافية' : 'Details'}</label>
                          <input
                            className="input"
                            dir={evDesc ? 'auto' : undefined}
                            value={evDesc}
                            onChange={(e) => setEvDesc(e.target.value)}
                          />
                        </div>
                      </div>
                      <div className="row-inline" style={{ justifyContent: 'flex-end', gap: '0.5rem' }}>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEventModalOpen(false)}>
                          {ar ? 'إلغاء' : 'Cancel'}
                        </button>
                        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                          {ar ? 'نشر المناسبة' : 'Publish Event'}
                        </button>
                      </div>
                    </form>
                  )}

                  {eventsList.length === 0 ? (
                    <EmptyState
                      icon={<CalendarIcon size={28} />}
                      title={ar ? 'لا توجد مناسبات قادمة' : 'No Upcoming Events'}
                      description={ar ? 'أنشئ لقاءً أو فعالية لأعضاء المجموعة ليتمكنوا من تأكيد الحضور.' : 'Create an event so group members can RSVP.'}
                    />
                  ) : (
                    <div className="stack" style={{ gap: '0.7rem' }}>
                      {eventsList.map((ev) => (
                        <div key={ev.id} className="ym-grp-event-card">
                          <div className="ym-grp-event-date">
                            <span>{new Date(ev.startsAt).toLocaleDateString(ar ? 'ar-YE' : 'en-US', { day: 'numeric', month: 'short' })}</span>
                          </div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <strong dir="auto" style={{ fontSize: '0.98rem' }}>{ev.title}</strong>
                            <div className="post-meta" style={{ marginTop: '0.2rem' }}>
                              <span>{formatFullDateTime(ev.startsAt, lang)}</span>
                              <span>·</span>
                              <span dir="auto">{ev.locationText}</span>
                              <span>·</span>
                              <span>{ev.attendeesCount} {ar ? 'مشارك' : 'attending'}</span>
                            </div>
                            {ev.description && (
                              <p dir="auto" style={{ margin: '0.35rem 0 0', fontSize: '0.86rem', color: 'var(--yamna-text-secondary)' }}>
                                {ev.description}
                              </p>
                            )}
                          </div>
                          <div className="row-inline" style={{ gap: '0.35rem' }}>
                            <button
                              type="button"
                              className={`btn btn-sm ${ev.viewerRsvp === 'going' ? 'btn-primary' : 'btn-secondary'}`}
                              onClick={() => void onRsvpEvent(ev.id, 'going')}
                            >
                              {ev.viewerRsvp === 'going' ? (ar ? 'سأحضر ✓' : 'Going ✓') : (ar ? 'سأحضر' : 'Going')}
                            </button>
                            <button
                              type="button"
                              className={`btn btn-sm ${ev.viewerRsvp === 'interested' ? 'btn-primary' : 'btn-secondary'}`}
                              onClick={() => void onRsvpEvent(ev.id, 'interested')}
                            >
                              {ar ? 'مهتم' : 'Interested'}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ) : (
              /* =============================================================
               * TAB: أدوات المشرف (Moderation Hub: Join Requests + Pending Posts + Rules)
               * ============================================================= */
              <div className="ym-grp-single-col">
                {/* 1. Member Join Requests */}
                <section className="card">
                  <h2 style={{ marginTop: 0 }}>
                    {ar ? `طلبات الانضمام المعلّقة (${pendingRequests.length})` : `Pending Join Requests (${pendingRequests.length})`}
                  </h2>
                  {pendingRequests.length === 0 ? (
                    <p style={{ color: 'var(--yamna-text-secondary)', margin: 0 }}>
                      {ar ? 'لا توجد طلبات انضمام معلّقة حاليًا.' : 'No pending member requests right now.'}
                    </p>
                  ) : (
                    <div className="stack" style={{ gap: '0.55rem' }}>
                      {pendingRequests.map((req) => (
                        <div key={req.userId} className="ym-grp-member-row">
                          <div className="row-inline" style={{ gap: '0.65rem' }}>
                            <Avatar name={req.fullName} mediaId={req.avatarMediaId} token={token} size="md" />
                            <div>
                              <strong dir="auto">{req.fullName}</strong>
                              <div className="mono" style={{ fontSize: '0.78rem', color: 'var(--yamna-text-secondary)' }}>
                                @{req.username} · {formatRelativeTime(req.requestedAt, lang)}
                              </div>
                            </div>
                          </div>
                          <div className="row-inline" style={{ gap: '0.4rem' }}>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={busy}
                              onClick={() => void onDecideJoin(req.userId, 'approve')}
                            >
                              <CheckCircleIcon size={14} /> {ar ? 'قبول' : 'Approve'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              disabled={busy}
                              onClick={() => void onDecideJoin(req.userId, 'reject')}
                            >
                              {ar ? 'رفض' : 'Decline'}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* 2. Pending Posts Queue */}
                <section className="card">
                  <h2 style={{ marginTop: 0 }}>
                    {ar ? `المنشورات المعلّقة للموافقة (${pendingPosts.length})` : `Pending Posts (${pendingPosts.length})`}
                  </h2>
                  {pendingPosts.length === 0 ? (
                    <p style={{ color: 'var(--yamna-text-secondary)', margin: 0 }}>
                      {ar ? 'لا توجد منشورات معلّقة حاليًا.' : 'No posts waiting for approval.'}
                    </p>
                  ) : (
                    <div className="stack" style={{ gap: '0.75rem' }}>
                      {renderGroupPostList(pendingPosts, false)}
                    </div>
                  )}
                </section>

                {/* 3. Group Rules Manager */}
                <section className="card">
                  <h2 style={{ marginTop: 0 }}>{ar ? 'إدارة قواعد المجموعة' : 'Manage Group Rules'}</h2>
                  {selectedGroup.rules.length > 0 && (
                    <div className="stack" style={{ gap: '0.5rem', marginBottom: '0.9rem' }}>
                      {selectedGroup.rules.map((rl, i) => (
                        <div key={rl.id} className="ym-grp-member-row">
                          <div>
                            <strong dir="auto">{i + 1}. {rl.title}</strong>
                            {rl.description && (
                              <div dir="auto" style={{ fontSize: '0.83rem', color: 'var(--yamna-text-secondary)' }}>
                                {rl.description}
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            className="ds-icon-ghost-btn"
                            aria-label={ar ? 'حذف القاعدة' : 'Delete rule'}
                            disabled={busy}
                            onClick={() => void onDeleteRule(rl.id)}
                          >
                            <TrashIcon size={15} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <form className="ym-grp-inline-form" onSubmit={(e) => void onAddRule(e)}>
                    <div className="form-group">
                      <label>{ar ? 'عنوان القاعدة الجديدة' : 'New Rule Title'}</label>
                      <input
                        className="input"
                        required
                        minLength={2}
                        dir={ruleTitle ? 'auto' : undefined}
                        placeholder={ar ? 'مثال: الاحترام المتبادل ومنع الإساءة' : 'e.g. Be kind and courteous'}
                        value={ruleTitle}
                        onChange={(e) => setRuleTitle(e.target.value)}
                      />
                    </div>
                    <div className="form-group">
                      <label>{ar ? 'تفصيل القاعدة (اختياري)' : 'Rule Details (optional)'}</label>
                      <textarea
                        className="input"
                        rows={2}
                        dir={ruleDesc ? 'auto' : undefined}
                        value={ruleDesc}
                        onChange={(e) => setRuleDesc(e.target.value)}
                      />
                    </div>
                    <button type="submit" className="btn btn-primary btn-sm" disabled={busy || ruleTitle.trim().length < 2}>
                      <PlusIcon size={14} /> {ar ? 'إضافة القاعدة' : 'Add Rule'}
                    </button>
                  </form>
                </section>
              </div>
            )}
          </>
        )}

        {/* Edit Group Settings Modal */}
        {editModalOpen && selectedGroup && (
          <GroupCreateModal
            mode="edit"
            initialGroup={selectedGroup}
            lang={lang}
            token={token}
            busy={busy}
            onClose={() => setEditModalOpen(false)}
            onSubmit={onUpdateGroup}
            onFeedback={onFeedback}
          />
        )}
      </div>
    );
  }

  // =========================================================================
  // VIEW A: FACEBOOK GROUPS HUB (/groups — Your Feed · Discover · Your Groups)
  // =========================================================================
  const feedPosts = groupsFeedQuery.data ?? [];

  return (
    <div className="ym-grp-hub-layout">
      {/* Start Rail: Facebook-Style Groups Hub Navigation */}
      <aside className="card ym-grp-hub-rail">
        <div className="ym-grp-hub-rail-head">
          <h1>{ar ? 'المجموعات' : 'Groups'}</h1>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => setCreateModalOpen(true)}
          >
            <PlusIcon size={15} />
            <span>{ar ? 'إنشاء' : 'Create'}</span>
          </button>
        </div>

        <div className="ym-grp-inline-search" style={{ marginBottom: '0.85rem' }}>
          <SearchIcon size={15} />
          <input
            type="search"
            dir={hubSearch ? 'auto' : undefined}
            placeholder={ar ? 'البحث في المجموعات...' : 'Search groups...'}
            value={hubSearch}
            onChange={(e) => {
              setHubSearch(e.target.value);
              if (e.target.value.trim()) setHubView('discover');
            }}
          />
        </div>

        <nav className="ym-grp-hub-nav" aria-label={ar ? 'تنقل المجموعات' : 'Groups navigation'}>
          <button
            type="button"
            className={`ym-grp-hub-nav-item ${hubView === 'feed' ? 'active' : ''}`}
            onClick={() => setHubView('feed')}
          >
            <span className="ym-grp-hub-icon"><HomeIcon size={18} /></span>
            <span>{ar ? 'موجزك' : 'Your feed'}</span>
          </button>
          <button
            type="button"
            className={`ym-grp-hub-nav-item ${hubView === 'discover' ? 'active' : ''}`}
            onClick={() => setHubView('discover')}
          >
            <span className="ym-grp-hub-icon"><CompassIcon size={18} /></span>
            <span>{ar ? 'استكشاف' : 'Discover'}</span>
          </button>
          <button
            type="button"
            className={`ym-grp-hub-nav-item ${hubView === 'yours' ? 'active' : ''}`}
            onClick={() => setHubView('yours')}
          >
            <span className="ym-grp-hub-icon"><GroupsIcon size={18} /></span>
            <span>{ar ? 'مجموعاتك' : 'Your groups'}</span>
            {joinedGroups.length > 0 && <span className="ym-grp-tab-count">{joinedGroups.length}</span>}
          </button>
        </nav>

        <button
          type="button"
          className="btn ym-grp-create-full-btn"
          onClick={() => setCreateModalOpen(true)}
        >
          <PlusIcon size={16} />
          <span>{ar ? 'إنشاء مجموعة جديدة' : 'Create New Group'}</span>
        </button>

        {/* Quick Shortcuts: Managed Groups */}
        {managedGroups.length > 0 && (
          <div className="ym-grp-rail-section">
            <div className="ym-grp-rail-label">{ar ? 'المجموعات التي تديرها' : 'Groups you manage'}</div>
            <div className="stack" style={{ gap: '0.25rem' }}>
              {managedGroups.slice(0, 6).map((g) => (
                <a
                  key={g.id}
                  href={groupHref(g.id)}
                  className="ym-grp-shortcut-row"
                  onClick={(e) => {
                    if (!isPlainLeftClick(e)) return;
                    e.preventDefault();
                    navigateToGroup(g.id);
                  }}
                >
                  <GroupCoverImage mediaId={g.coverMediaId} token={token} className="ym-grp-shortcut-thumb">
                    {!g.coverMediaId && <GroupsIcon size={16} />}
                  </GroupCoverImage>
                  <div className="ym-grp-shortcut-copy">
                    <strong dir="auto">{g.name}</strong>
                    <span>{ar ? `${g.membersCount} عضو` : `${g.membersCount} members`}</span>
                  </div>
                  {(g.pendingRequestsCount + g.pendingPostsCount) > 0 && (
                    <span className="ym-grp-tab-badge">{g.pendingRequestsCount + g.pendingPostsCount}</span>
                  )}
                </a>
              ))}
            </div>
          </div>
        )}

        {/* Quick Shortcuts: Joined Groups */}
        {joinedGroups.length > 0 && (
          <div className="ym-grp-rail-section">
            <div className="ym-grp-rail-label">{ar ? 'المجموعات التي انضممت إليها' : 'Groups you joined'}</div>
            <div className="stack" style={{ gap: '0.25rem' }}>
              {joinedGroups.slice(0, 8).map((g) => (
                <a
                  key={g.id}
                  href={groupHref(g.id)}
                  className="ym-grp-shortcut-row"
                  onClick={(e) => {
                    if (!isPlainLeftClick(e)) return;
                    e.preventDefault();
                    navigateToGroup(g.id);
                  }}
                >
                  <GroupCoverImage mediaId={g.coverMediaId} token={token} className="ym-grp-shortcut-thumb">
                    {!g.coverMediaId && <GroupsIcon size={16} />}
                  </GroupCoverImage>
                  <div className="ym-grp-shortcut-copy">
                    <strong dir="auto">{g.name}</strong>
                    <span>{ar ? `${g.membersCount} عضو` : `${g.membersCount} members`}</span>
                  </div>
                </a>
              ))}
            </div>
          </div>
        )}
      </aside>

      {/* Main Hub Stage */}
      <section className="ym-grp-hub-stage">
        {hubView === 'feed' ? (
          /* HUB VIEW 1: موجزك (Unified Posts from All Joined Groups) */
          <div className="stack" style={{ gap: '0.85rem' }}>
            <div className="ym-grp-stage-head">
              <h2>{ar ? 'أحدث النشاطات في مجموعاتك' : 'Recent activity in your groups'}</h2>
            </div>

            {groupsFeedQuery.isPending ? (
              <div className="card" style={{ padding: '2rem', textAlign: 'center', color: 'var(--yamna-text-secondary)' }}>
                {ar ? 'جاري تحميل موجز المجموعات...' : 'Loading your groups feed...'}
              </div>
            ) : feedPosts.length === 0 ? (
              <EmptyState
                icon={<GroupsIcon size={32} />}
                title={ar ? 'موجز المجموعات فارغ حاليًا' : 'Your Groups Feed is Quiet'}
                description={
                  ar
                    ? 'انضم إلى مجموعات تهتم بها أو أنشئ مجموعتك الأولى لتظهر أحدث المناقشات هنا مباشرة.'
                    : 'Join communities you care about or create your first group to see posts here.'
                }
                action={
                  <div className="row-inline" style={{ justifyContent: 'center', gap: '0.5rem' }}>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => setHubView('discover')}>
                      <CompassIcon size={15} /> {ar ? 'استكشاف المجموعات' : 'Discover Groups'}
                    </button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setCreateModalOpen(true)}>
                      <PlusIcon size={15} /> {ar ? 'إنشاء مجموعة' : 'Create Group'}
                    </button>
                  </div>
                }
              />
            ) : (
              renderGroupPostList(feedPosts, true)
            )}
          </div>
        ) : hubView === 'yours' ? (
          /* HUB VIEW 3: مجموعاتك (Managed + Joined Cards) */
          <div className="stack" style={{ gap: '1.1rem' }}>
            <div className="ym-grp-stage-head">
              <h2>{ar ? `جميع المجموعات التي انضممت إليها (${joinedGroups.length})` : `All groups you joined (${joinedGroups.length})`}</h2>
            </div>
            {joinedGroups.length === 0 ? (
              <EmptyState
                icon={<GroupsIcon size={30} />}
                title={ar ? 'لم تنضم إلى أي مجموعة بعد' : 'You have not joined any groups yet'}
                description={ar ? 'استكشف المجموعات اليمنية النشطة أو أنشئ مجموعة جديدة لمجتمعك.' : 'Explore active communities or create a new one.'}
                action={
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setCreateModalOpen(true)}>
                    <PlusIcon size={15} /> {ar ? 'إنشاء مجموعة جديدة' : 'Create New Group'}
                  </button>
                }
              />
            ) : (
              <div className="ym-grp-cards-grid">
                {joinedGroups.map((g) => (
                  <article key={g.id} className="card ym-grp-discover-card">
                    <a
                      href={groupHref(g.id)}
                      className="ym-grp-card-cover-link"
                      onClick={(e) => {
                        if (!isPlainLeftClick(e)) return;
                        e.preventDefault();
                        navigateToGroup(g.id);
                      }}
                    >
                      <GroupCoverImage mediaId={g.coverMediaId} token={token} className="ym-grp-card-cover">
                        {!g.coverMediaId && <GroupsIcon size={28} />}
                      </GroupCoverImage>
                    </a>
                    <div className="ym-grp-card-body">
                      <a
                        href={groupHref(g.id)}
                        className="ym-grp-card-title"
                        dir="auto"
                        onClick={(e) => {
                          if (!isPlainLeftClick(e)) return;
                          e.preventDefault();
                          navigateToGroup(g.id);
                        }}
                      >
                        {g.name}
                      </a>
                      <div className="ym-grp-card-meta">
                        <span>{g.privacyType === 'private' ? (ar ? 'خاصة' : 'Private') : (ar ? 'عامة' : 'Public')}</span>
                        <span>·</span>
                        <span>{formatCompactCount(g.membersCount, lang)} {ar ? 'عضو' : 'members'}</span>
                        {g.viewerRole && (
                          <>
                            <span>·</span>
                            <span className="badge badge-role">
                              {g.viewerRole === 'admin' ? (ar ? 'مدير' : 'Admin') : g.viewerRole === 'moderator' ? (ar ? 'مشرف' : 'Mod') : (ar ? 'عضو' : 'Member')}
                            </span>
                          </>
                        )}
                      </div>
                      <a
                        href={groupHref(g.id)}
                        className="btn btn-secondary btn-block btn-sm"
                        style={{ marginTop: 'auto', textDecoration: 'none' }}
                        onClick={(e) => {
                          if (!isPlainLeftClick(e)) return;
                          e.preventDefault();
                          navigateToGroup(g.id);
                        }}
                      >
                        {ar ? 'عرض المجموعة' : 'View Group'}
                      </a>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        ) : (
          /* HUB VIEW 2: استكشاف (Discover Groups Grid with Category Pills) */
          <div className="stack" style={{ gap: '0.95rem' }}>
            <div className="ym-grp-stage-head">
              <div>
                <h2>{ar ? 'مجموعات مقترحة لك' : 'Suggested for you'}</h2>
                <p>{ar ? 'استكشف مجتمعات يمنية وعربية منظمة حسب الاهتمامات والمدن.' : 'Discover active communities organized by interest and city.'}</p>
              </div>
            </div>

            {/* Category Filter Chips */}
            <div className="ym-grp-cat-chips">
              {GROUP_CATEGORIES.map((c) => (
                <button
                  key={c.id || 'all'}
                  type="button"
                  className={`ym-grp-cat-chip ${hubCategory === c.id ? 'active' : ''}`}
                  onClick={() => setHubCategory(c.id)}
                >
                  {ar ? c.ar : c.en}
                </button>
              ))}
            </div>

            {allGroupsQuery.isPending ? (
              <div className="card" style={{ padding: '2rem', textAlign: 'center', color: 'var(--yamna-text-secondary)' }}>
                {ar ? 'جاري تحميل المجموعات...' : 'Loading groups...'}
              </div>
            ) : allGroups.length === 0 ? (
              <EmptyState
                icon={<GroupsIcon size={32} />}
                title={ar ? 'لا توجد مجموعات بعد' : 'No groups yet'}
                description={ar ? 'كن أول من يطلق مجتمعًا جديدًا على يمنا بمواصفات متكاملة!' : 'Be the first to launch a new community on YAMNA!'}
                action={
                  <button type="button" className="btn btn-primary" onClick={() => setCreateModalOpen(true)}>
                    <PlusIcon size={16} /> {ar ? 'إنشاء أول مجموعة' : 'Create First Group'}
                  </button>
                }
              />
            ) : (
              <div className="ym-grp-cards-grid">
                {allGroups.map((g) => (
                  <article key={g.id} className="card ym-grp-discover-card">
                    <a
                      href={groupHref(g.id)}
                      className="ym-grp-card-cover-link"
                      onClick={(e) => {
                        if (!isPlainLeftClick(e)) return;
                        e.preventDefault();
                        navigateToGroup(g.id);
                      }}
                    >
                      <GroupCoverImage mediaId={g.coverMediaId} token={token} className="ym-grp-card-cover">
                        {!g.coverMediaId && <GroupsIcon size={28} />}
                        {g.category && <span className="ym-grp-card-cat-badge">{g.category}</span>}
                      </GroupCoverImage>
                    </a>
                    <div className="ym-grp-card-body">
                      <a
                        href={groupHref(g.id)}
                        className="ym-grp-card-title"
                        dir="auto"
                        onClick={(e) => {
                          if (!isPlainLeftClick(e)) return;
                          e.preventDefault();
                          navigateToGroup(g.id);
                        }}
                      >
                        {g.name}
                      </a>
                      <div className="ym-grp-card-meta">
                        {g.privacyType === 'private' ? <LockIcon size={12} /> : <GlobeIcon size={12} />}
                        <span>{g.privacyType === 'private' ? (ar ? 'خاصة' : 'Private') : (ar ? 'عامة' : 'Public')}</span>
                        <span>·</span>
                        <span>{formatCompactCount(g.membersCount, lang)} {ar ? 'عضو' : 'members'}</span>
                        <span>·</span>
                        <span>{ar ? `${g.postsLastWeekCount} منشور/أسبوع` : `${g.postsLastWeekCount} posts/wk`}</span>
                      </div>
                      {g.description && (
                        <p className="ym-grp-card-desc" dir="auto">{g.description}</p>
                      )}
                      <div style={{ marginTop: 'auto', paddingTop: '0.5rem' }}>
                        {g.viewerMembershipStatus === 'active' ? (
                          <a
                            href={groupHref(g.id)}
                            className="btn btn-secondary btn-block btn-sm"
                            style={{ textDecoration: 'none' }}
                            onClick={(e) => {
                              if (!isPlainLeftClick(e)) return;
                              e.preventDefault();
                              navigateToGroup(g.id);
                            }}
                          >
                            {ar ? 'زيارة المجموعة' : 'Visit Group'}
                          </a>
                        ) : g.viewerMembershipStatus === 'pending' ? (
                          <button type="button" className="btn btn-secondary btn-block btn-sm" disabled>
                            {ar ? 'بانتظار الموافقة' : 'Request Pending'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-primary btn-block btn-sm"
                            disabled={busy}
                            onClick={() => void onJoinGroup(g.id)}
                          >
                            {g.privacyType === 'private' ? (ar ? 'طلب الانضمام' : 'Request to Join') : (ar ? 'انضمام إلى المجموعة' : 'Join Group')}
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Create Group Modal */}
      {createModalOpen && (
        <GroupCreateModal
          mode="create"
          lang={lang}
          token={token}
          busy={busy}
          onClose={() => setCreateModalOpen(false)}
          onSubmit={onCreateGroup}
          onFeedback={onFeedback}
        />
      )}
    </div>
  );
}
