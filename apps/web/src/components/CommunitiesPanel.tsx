'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest, YamnaApiError } from '../lib/api';
import { formatRelativeTime } from '../lib/format';
import { Lang } from '../lib/i18n';
import { isAbortLikeError } from '../lib/query-client';
import { queryKeys } from '../lib/query-keys';
import { CheckCircleIcon, FlagIcon, GlobeIcon, GroupsIcon, LockIcon, SearchIcon, ShieldIcon, UsersIcon } from './Icons';
import { useRealtime } from './RealtimeProvider';
import { Avatar } from './ui/Avatar';
import { EmptyState } from './ui/EmptyState';
import { PageHeader } from './ui/PageHeader';

interface GroupSummary {
  id: string;
  name: string;
  description: string | null;
  privacyType: 'public' | 'private';
  requirePostApproval: boolean;
  status: string;
  membersCount: number;
  viewerMembershipStatus: string | null;
  viewerRole: string | null;
  createdAt: string;
}

interface GroupMemberRow {
  userId: string;
  username: string;
  fullName: string;
  memberRole: 'member' | 'moderator' | 'admin';
  membershipStatus: string;
  requestedAt: string;
}

interface GroupPostRow {
  id: string;
  groupId: string;
  author: { id: string; username: string; fullName: string };
  bodyText: string | null;
  status: string;
  commentsCount: number;
  reactionsCount: number;
  createdAt: string;
}

interface PageSummary {
  id: string;
  pageName: string;
  slug: string;
  description: string | null;
  category: string | null;
  status: string;
  followersCount: number;
  viewerIsFollowing: boolean;
  viewerAdminRole: string | null;
  createdAt: string;
}

interface PagePostRow {
  id: string;
  pageId: string;
  pageName: string;
  pageSlug: string;
  bodyText: string | null;
  commentsCount: number;
  reactionsCount: number;
  createdAt: string;
}

export interface CommunitiesPanelProps {
  mode: 'groups' | 'pages';
  lang: Lang;
  token: string;
  currentUserId: string;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
}

export function CommunitiesPanel({ mode, lang, token, currentUserId, onFeedback }: CommunitiesPanelProps) {
  const ar = lang === 'ar';
  const queryClient = useQueryClient();
  const { joinRoom, leaveRoom } = useRealtime();
  const [busy, setBusy] = useState(false);
  const workspaceRef = useRef<HTMLElement | null>(null);

  const scrollToWorkspaceOnMobile = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 900) {
      setTimeout(() => {
        workspaceRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  };

  // Groups local UI & form state
  const [groupQuery, setGroupQuery] = useState('');
  const [submittedGroupQuery, setSubmittedGroupQuery] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [groupSubTab, setGroupSubTab] = useState<'posts' | 'members' | 'requests'>('posts');
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupDesc, setNewGroupDesc] = useState('');
  const [newGroupPrivacy, setNewGroupPrivacy] = useState<'public' | 'private'>('public');
  const [newGroupApproval, setNewGroupApproval] = useState(false);
  const [groupPostBody, setGroupPostBody] = useState('');

  // Pages local UI & form state
  const [pageQuery, setPageQuery] = useState('');
  const [submittedPageQuery, setSubmittedPageQuery] = useState('');
  const [selectedPageTarget, setSelectedPageTarget] = useState<{ id: string; slug: string } | null>(null);
  const [newPageName, setNewPageName] = useState('');
  const [newPageSlug, setNewPageSlug] = useState('');
  const [newPageCategory, setNewPageCategory] = useState('');
  const [newPageDesc, setNewPageDesc] = useState('');
  const [pagePostBody, setPagePostBody] = useState('');
  const [adminTargetUserId, setAdminTargetUserId] = useState('');
  const [adminTargetRole, setAdminTargetRole] = useState<'owner' | 'editor' | 'moderator'>('editor');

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

  // --- TanStack Query: Groups ---

  const groupsQuery = useQuery<GroupSummary[]>({
    queryKey: queryKeys.groups.list(submittedGroupQuery),
    enabled: Boolean(token && mode === 'groups'),
    queryFn: async ({ signal }) => {
      const q = submittedGroupQuery.trim();
      const res = await apiRequest<GroupSummary[]>(
        `/groups${q ? `?q=${encodeURIComponent(q)}` : ''}`,
        { token, lang, signal },
      );
      return res.data;
    },
  });

  const groupDetailQuery = useQuery<GroupSummary>({
    queryKey: queryKeys.groups.detail(selectedGroupId ?? '__none__'),
    enabled: Boolean(token && mode === 'groups' && selectedGroupId),
    queryFn: async ({ signal }) => {
      const res = await apiRequest<GroupSummary>(`/groups/${selectedGroupId}`, { token, lang, signal });
      return res.data;
    },
  });

  const selectedGroup = groupDetailQuery.data ?? null;
  const canReadGroupInternal = Boolean(
    selectedGroup && (selectedGroup.privacyType === 'public' || selectedGroup.viewerMembershipStatus === 'active'),
  );
  const isGroupStaffViewer = Boolean(
    selectedGroup && (selectedGroup.viewerRole === 'admin' || selectedGroup.viewerRole === 'moderator'),
  );

  // Authenticated real-time room subscriptions for active group & moderator queue
  useEffect(() => {
    if (mode !== 'groups' || !selectedGroupId || !canReadGroupInternal) return;
    const room = `group:${selectedGroupId}`;
    void joinRoom(room);
    return () => {
      void leaveRoom(room);
    };
  }, [mode, selectedGroupId, canReadGroupInternal, joinRoom, leaveRoom]);

  useEffect(() => {
    if (mode !== 'groups' || !selectedGroupId || !isGroupStaffViewer) return;
    const modsRoom = `group:${selectedGroupId}:mods`;
    void joinRoom(modsRoom);
    return () => {
      void leaveRoom(modsRoom);
    };
  }, [mode, selectedGroupId, isGroupStaffViewer, joinRoom, leaveRoom]);

  const groupPostsQuery = useQuery<GroupPostRow[]>({
    queryKey: queryKeys.groups.posts(selectedGroupId ?? '__none__'),
    enabled: Boolean(token && mode === 'groups' && selectedGroupId && canReadGroupInternal),
    queryFn: async ({ signal }) => {
      const res = await apiRequest<GroupPostRow[]>(`/groups/${selectedGroupId}/posts`, {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const groupMembersQuery = useQuery<GroupMemberRow[]>({
    queryKey: queryKeys.groups.members(selectedGroupId ?? '__none__', 'active'),
    enabled: Boolean(token && mode === 'groups' && selectedGroupId && canReadGroupInternal),
    queryFn: async ({ signal }) => {
      const res = await apiRequest<GroupMemberRow[]>(`/groups/${selectedGroupId}/members?status=active`, {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const pendingMembersQuery = useQuery<GroupMemberRow[]>({
    queryKey: queryKeys.groups.members(selectedGroupId ?? '__none__', 'pending'),
    enabled: Boolean(token && mode === 'groups' && selectedGroupId && isGroupStaffViewer),
    queryFn: async ({ signal }) => {
      const res = await apiRequest<GroupMemberRow[]>(`/groups/${selectedGroupId}/members?status=pending`, {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  // --- TanStack Query: Pages ---

  const pagesQuery = useQuery<PageSummary[]>({
    queryKey: queryKeys.pages.list(submittedPageQuery),
    enabled: Boolean(token && mode === 'pages'),
    queryFn: async ({ signal }) => {
      const q = submittedPageQuery.trim();
      const res = await apiRequest<PageSummary[]>(
        `/pages${q ? `?q=${encodeURIComponent(q)}` : ''}`,
        { token, lang, signal },
      );
      return res.data;
    },
  });

  const pageDetailQuery = useQuery<PageSummary>({
    queryKey: queryKeys.pages.detail(selectedPageTarget?.slug ?? '__none__'),
    enabled: Boolean(token && mode === 'pages' && selectedPageTarget),
    queryFn: async ({ signal }) => {
      const res = await apiRequest<PageSummary>(
        `/pages/${encodeURIComponent(selectedPageTarget!.slug)}`,
        { token, lang, signal },
      );
      return res.data;
    },
  });

  const pagePostsQuery = useQuery<PagePostRow[]>({
    queryKey: queryKeys.pages.posts(selectedPageTarget?.id ?? '__none__'),
    enabled: Boolean(token && mode === 'pages' && selectedPageTarget),
    queryFn: async ({ signal }) => {
      const res = await apiRequest<PagePostRow[]>(`/pages/${selectedPageTarget!.id}/posts`, {
        token,
        lang,
        signal,
      });
      return res.data;
    },
  });

  useEffect(() => {
    if (groupsQuery.error) handleErr(groupsQuery.error);
  }, [groupsQuery.error, handleErr]);

  useEffect(() => {
    if (groupDetailQuery.error) handleErr(groupDetailQuery.error);
  }, [groupDetailQuery.error, handleErr]);

  useEffect(() => {
    if (pagesQuery.error) handleErr(pagesQuery.error);
  }, [pagesQuery.error, handleErr]);

  useEffect(() => {
    if (pageDetailQuery.error) handleErr(pageDetailQuery.error);
  }, [pageDetailQuery.error, handleErr]);

  const groups = groupsQuery.data ?? [];
  const groupPosts = canReadGroupInternal ? (groupPostsQuery.data ?? []) : [];
  const groupMembers = canReadGroupInternal ? (groupMembersQuery.data ?? []) : [];
  const pendingMembers = isGroupStaffViewer ? (pendingMembersQuery.data ?? []) : [];
  const pages = pagesQuery.data ?? [];
  const selectedPage = pageDetailQuery.data ?? null;
  const pagePosts = pagePostsQuery.data ?? [];

  // Cache-backed refresh adapters preserving all existing UI & mutation call sites
  const loadGroups = useCallback(
    async (q = '') => {
      const trimmed = q.trim();
      setSubmittedGroupQuery(trimmed);
      await queryClient.invalidateQueries({ queryKey: queryKeys.groups.list(trimmed) });
    },
    [queryClient],
  );

  const loadGroupDetails = useCallback(
    async (groupId: string) => {
      setSelectedGroupId(groupId);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.groups.detail(groupId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.groups.posts(groupId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.groups.members(groupId, 'active') }),
        queryClient.invalidateQueries({ queryKey: queryKeys.groups.members(groupId, 'pending') }),
      ]);
    },
    [queryClient],
  );

  const loadPages = useCallback(
    async (q = '') => {
      const trimmed = q.trim();
      setSubmittedPageQuery(trimmed);
      await queryClient.invalidateQueries({ queryKey: queryKeys.pages.list(trimmed) });
    },
    [queryClient],
  );

  const loadPageDetails = useCallback(
    async (page: PageSummary) => {
      setSelectedPageTarget({ id: page.id, slug: page.slug });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.pages.detail(page.slug) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.pages.posts(page.id) }),
      ]);
    },
    [queryClient],
  );

  // --- Group Actions ---

  const onCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest<GroupSummary>('/groups', {
        method: 'POST',
        token,
        lang,
        body: {
          name: newGroupName.trim(),
          ...(newGroupDesc.trim() ? { description: newGroupDesc.trim() } : {}),
          privacyType: newGroupPrivacy,
          requirePostApproval: newGroupApproval,
        },
      });
      setNewGroupName('');
      setNewGroupDesc('');
      setNewGroupApproval(false);
      await loadGroups(groupQuery);
      await loadGroupDetails(res.data.id);
      onFeedback('success', ar ? `تم إنشاء المجموعة "${res.data.name}" وتعيينك مديرًا لها.` : `Group "${res.data.name}" created.`);
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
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
      await loadGroups(groupQuery);
      await loadGroupDetails(groupId);
      onFeedback(
        'success',
        res.data.membershipStatus === 'pending'
          ? ar
            ? 'أُرسل طلب الانضمام للمجموعة الخاصة وهو بانتظار موافقة المشرف.'
            : 'Join request submitted for admin approval.'
          : ar
            ? 'تم انضمامك للمجموعة بنجاح.'
            : 'Joined the group.',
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
      await loadGroups(groupQuery);
      await loadGroupDetails(groupId);
      onFeedback('success', ar ? 'غادرت المجموعة.' : 'Left the group.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onCreateGroupPost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGroup || !groupPostBody.trim()) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ status: string }>(`/groups/${selectedGroup.id}/posts`, {
        method: 'POST',
        token,
        lang,
        body: { bodyText: groupPostBody.trim() },
      });
      setGroupPostBody('');
      await loadGroupDetails(selectedGroup.id);
      onFeedback(
        'success',
        res.data.status === 'pending_group_approval'
          ? ar
            ? 'أُرسل منشورك لقائمة اعتماد المشرفين في المجموعة.'
            : 'Post submitted for group moderator approval.'
          : ar
            ? 'تم نشر المنشور في المجموعة.'
            : 'Group post published.',
      );
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onApproveGroupPost = async (postId: string) => {
    if (!selectedGroup) return;
    setBusy(true);
    try {
      await apiRequest(`/groups/${selectedGroup.id}/posts/${postId}/approve`, {
        method: 'POST',
        token,
        lang,
      });
      await loadGroupDetails(selectedGroup.id);
      onFeedback('success', ar ? 'تم اعتماد المنشور ونشره للأعضاء.' : 'Group post approved and published.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onDecideJoin = async (targetUserId: string, action: 'approve' | 'reject') => {
    if (!selectedGroup) return;
    setBusy(true);
    try {
      await apiRequest(`/groups/${selectedGroup.id}/requests/${targetUserId}/${action}`, {
        method: 'POST',
        token,
        lang,
      });
      await loadGroups(groupQuery);
      await loadGroupDetails(selectedGroup.id);
      onFeedback(
        'success',
        action === 'approve'
          ? ar
            ? 'تم قبول العضو وإرسال إشعار له.'
            : 'Member approved and notified.'
          : ar
            ? 'تم رفض طلب الانضمام.'
            : 'Join request rejected.',
      );
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onChangeMemberRole = async (targetUserId: string, memberRole: 'member' | 'moderator' | 'admin') => {
    if (!selectedGroup) return;
    setBusy(true);
    try {
      await apiRequest(`/groups/${selectedGroup.id}/members/${targetUserId}/role`, {
        method: 'PATCH',
        token,
        lang,
        body: { memberRole },
      });
      await loadGroupDetails(selectedGroup.id);
      onFeedback('success', ar ? `تم تحديث دور العضو إلى ${memberRole}.` : `Member role updated to ${memberRole}.`);
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  // --- Page Actions ---

  const onCreatePage = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest<PageSummary>('/pages', {
        method: 'POST',
        token,
        lang,
        body: {
          pageName: newPageName.trim(),
          slug: newPageSlug.trim().toLowerCase(),
          ...(newPageCategory.trim() ? { category: newPageCategory.trim() } : {}),
          ...(newPageDesc.trim() ? { description: newPageDesc.trim() } : {}),
        },
      });
      setNewPageName('');
      setNewPageSlug('');
      setNewPageCategory('');
      setNewPageDesc('');
      await loadPages(pageQuery);
      await loadPageDetails(res.data);
      onFeedback('success', ar ? `تم إنشاء الصفحة "${res.data.pageName}" بنجاح.` : `Page "${res.data.pageName}" created.`);
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onToggleFollowPage = async (page: PageSummary) => {
    setBusy(true);
    try {
      await apiRequest(`/pages/${page.id}/follow`, {
        method: page.viewerIsFollowing ? 'DELETE' : 'POST',
        token,
        lang,
      });
      await loadPages(pageQuery);
      if (selectedPage?.id === page.id) {
        await loadPageDetails(page);
      }
      onFeedback(
        'success',
        page.viewerIsFollowing
          ? ar
            ? 'تم إلغاء متابعة الصفحة.'
            : 'Unfollowed page.'
          : ar
            ? 'أصبحت تتابع الصفحة الآن.'
            : 'Now following page.',
      );
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onCreatePagePost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPage || !pagePostBody.trim()) return;
    setBusy(true);
    try {
      await apiRequest(`/pages/${selectedPage.id}/posts`, {
        method: 'POST',
        token,
        lang,
        body: { bodyText: pagePostBody.trim() },
      });
      setPagePostBody('');
      await loadPageDetails(selectedPage);
      onFeedback('success', ar ? 'تم النشر باسم الصفحة.' : 'Published on behalf of the page.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onAssignPageAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPage || !adminTargetUserId.trim()) return;
    setBusy(true);
    try {
      await apiRequest(`/pages/${selectedPage.id}/admins`, {
        method: 'POST',
        token,
        lang,
        body: { userId: adminTargetUserId.trim(), adminRole: adminTargetRole },
      });
      setAdminTargetUserId('');
      onFeedback('success', ar ? 'تم تعيين مدير الصفحة بنجاح.' : 'Page admin assigned.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const onRemovePageAdmin = async () => {
    if (!selectedPage || !adminTargetUserId.trim()) return;
    setBusy(true);
    try {
      await apiRequest(`/pages/${selectedPage.id}/admins/${adminTargetUserId.trim()}`, {
        method: 'DELETE',
        token,
        lang,
      });
      setAdminTargetUserId('');
      onFeedback('success', ar ? 'تم إزالة صلاحية المدير من الصفحة.' : 'Page admin removed.');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  if (mode === 'groups') {
    const isGroupStaff = selectedGroup?.viewerRole === 'admin' || selectedGroup?.viewerRole === 'moderator';
    const isGroupMember = selectedGroup?.viewerMembershipStatus === 'active';

    return (
      <div className="stack">
        <PageHeader
          icon={<GroupsIcon size={20} />}
          title={ar ? 'المجموعات والمجتمعات المحلية' : 'Groups & Local Communities'}
          subtitle={ar ? 'تواصل مع مجتمعات الاهتمامات والمدن اليمنية بصلاحيات معزولة وآمنة.' : 'Join public or private Yemeni communities with isolated group moderation.'}
        />
        <div className="split-sidebar-layout">
          {/* Left/Start Rail: Create Group + Search & Browse */}
          <aside className="stack">
            <section className="card">
              <h2>
                <GroupsIcon size={19} />
                <span>{ar ? 'إنشاء مجموعة جديدة' : 'Create New Group'}</span>
              </h2>
              <form onSubmit={onCreateGroup}>
                <div className="form-group">
                  <label>{ar ? 'اسم المجموعة' : 'Group Name'}</label>
                  <input
                    className="input"
                    required
                    minLength={2}
                    placeholder={ar ? 'مثال: مبرمجو صنعاء وعدن' : 'e.g. Yemen Developers'}
                    value={newGroupName}
                    onChange={(e) => setNewGroupName(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label>{ar ? 'الوصف (اختياري)' : 'Description (optional)'}</label>
                  <textarea
                    className="input"
                    rows={2}
                    value={newGroupDesc}
                    onChange={(e) => setNewGroupDesc(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label>{ar ? 'خصوصية المجموعة' : 'Group Privacy'}</label>
                  <select
                    className="select"
                    value={newGroupPrivacy}
                    onChange={(e) => setNewGroupPrivacy(e.target.value as 'public' | 'private')}
                  >
                    <option value="public">{ar ? 'عامة (انضمام فوري)' : 'Public (Instant Join)'}</option>
                    <option value="private">{ar ? 'خاصة (تتطلب موافقة المشرف)' : 'Private (Requires Approval)'}</option>
                  </select>
                </div>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={newGroupApproval}
                    onChange={(e) => setNewGroupApproval(e.target.checked)}
                  />
                  <span>{ar ? 'تفعيل مراجعة واعتماد منشورات الأعضاء قبل نشرها' : 'Require admin/mod approval for member posts'}</span>
                </label>
                <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
                  {ar ? 'إنشاء المجموعة' : 'Create Group'}
                </button>
              </form>
            </section>

            <section className="card">
              <h2>{ar ? 'استكشاف المجموعات' : 'Discover Groups'}</h2>
              <div className="row-inline" style={{ marginBottom: '0.85rem' }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  placeholder={ar ? 'ابحث بالعربية (تطبيع ذكي)...' : 'Search groups...'}
                  value={groupQuery}
                  onChange={(e) => setGroupQuery(e.target.value)}
                />
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => loadGroups(groupQuery)}>
                  <SearchIcon size={15} />
                </button>
              </div>

              {groups.length === 0 ? (
                <p style={{ margin: 0, color: 'var(--yamna-text-secondary)', fontSize: '0.88rem' }}>
                  {ar ? 'لا توجد مجموعات بعد. أنشئ أول مجموعة للمجتمع!' : 'No groups yet. Create the first one!'}
                </p>
              ) : (
                <div className="stack" style={{ gap: '0.6rem' }}>
                  {groups.map((g) => (
                    <div
                      key={g.id}
                      className="card card-compact"
                      style={{
                        borderColor: selectedGroup?.id === g.id ? 'var(--yamna-primary)' : 'var(--yamna-border)',
                        backgroundColor: selectedGroup?.id === g.id ? 'var(--yamna-primary-light)' : 'var(--yamna-surface)',
                        cursor: 'pointer',
                      }}
                      onClick={() => {
                        void loadGroupDetails(g.id);
                        scrollToWorkspaceOnMobile();
                      }}
                    >
                      <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.25rem' }}>
                        <strong style={{ fontSize: '0.94rem' }}>{g.name}</strong>
                        <span className="badge">
                          {g.privacyType === 'private' ? <LockIcon size={12} /> : <GlobeIcon size={12} />}
                          {g.privacyType === 'private' ? (ar ? 'خاصة' : 'Private') : ar ? 'عامة' : 'Public'}
                        </span>
                      </div>
                      <div className="row-inline" style={{ justifyContent: 'space-between', fontSize: '0.8rem', color: 'var(--yamna-text-secondary)' }}>
                        <span>{ar ? `${g.membersCount} عضو` : `${g.membersCount} members`}</span>
                        {g.viewerRole ? (
                          <span className="badge badge-role">{g.viewerRole}</span>
                        ) : g.viewerMembershipStatus === 'pending' ? (
                          <span className="badge badge-primary">{ar ? 'بانتظار الموافقة' : 'Pending'}</span>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </aside>

          {/* Main Column: Selected Group Workspace (Facebook Group Shell) */}
          <section ref={workspaceRef} className="stack">
            {!selectedGroup ? (
              <EmptyState
                icon={<GroupsIcon size={30} />}
                title={ar ? 'اختر مجموعة لعرض منشوراتها وأعضائها' : 'Select a Group to View Posts & Members'}
                description={
                  ar
                    ? 'أدوار المجموعات معزولة تمامًا عن صلاحيات المنصة (BR-GRP-01) مع حماية آخر مدير من المغادرة.'
                    : 'Group roles are strictly isolated from platform RBAC (BR-GRP-01) with last-admin protection.'
                }
              />
            ) : (
              <>
                {/* Group Cover Banner */}
                <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                  <div className="ds-community-cover" />
                  <div style={{ padding: '1rem 1.15rem' }}>
                    <div className="row-inline" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                      <div>
                        <h2 style={{ marginBottom: '0.25rem', fontSize: '1.25rem' }}>{selectedGroup.name}</h2>
                        <div className="row-inline" style={{ marginBottom: '0.5rem' }}>
                          <span className="badge">
                            {selectedGroup.privacyType === 'private' ? <LockIcon size={12} /> : <GlobeIcon size={12} />}
                            {selectedGroup.privacyType === 'private' ? (ar ? 'مجموعة خاصة' : 'Private Group') : ar ? 'مجموعة عامة' : 'Public Group'}
                          </span>
                          <span className="badge">{ar ? `${selectedGroup.membersCount} عضو` : `${selectedGroup.membersCount} members`}</span>
                          {selectedGroup.requirePostApproval && (
                            <span className="badge badge-primary">{ar ? 'اعتماد المنشورات مفعّل' : 'Post Approval On'}</span>
                          )}
                          {selectedGroup.viewerRole && <span className="badge badge-role">{selectedGroup.viewerRole}</span>}
                        </div>
                        {selectedGroup.description && (
                          <p style={{ margin: 0, color: 'var(--yamna-text-secondary)', fontSize: '0.9rem' }}>
                            {selectedGroup.description}
                          </p>
                        )}
                      </div>

                      <div className="row-inline">
                        {selectedGroup.viewerMembershipStatus === 'active' ? (
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={busy}
                            onClick={() => onLeaveGroup(selectedGroup.id)}
                          >
                            {ar ? 'مغادرة المجموعة' : 'Leave Group'}
                          </button>
                        ) : selectedGroup.viewerMembershipStatus === 'pending' ? (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={busy}
                            onClick={() => onLeaveGroup(selectedGroup.id)}
                          >
                            {ar ? 'إلغاء طلب الانضمام' : 'Cancel Request'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busy}
                            onClick={() => onJoinGroup(selectedGroup.id)}
                          >
                            {selectedGroup.privacyType === 'private'
                              ? ar
                                ? 'طلب الانضمام'
                                : 'Request to Join'
                              : ar
                                ? 'انضمام للمجموعة'
                                : 'Join Group'}
                          </button>
                        )}
                      </div>
                    </div>

                    <hr className="divider" />

                    <div className="tabs" style={{ marginBottom: 0 }}>
                      <button
                        type="button"
                        className={`tab-btn ${groupSubTab === 'posts' ? 'active' : ''}`}
                        onClick={() => setGroupSubTab('posts')}
                      >
                        {ar ? `النقاش والمنشورات (${groupPosts.length})` : `Discussion (${groupPosts.length})`}
                      </button>
                      <button
                        type="button"
                        className={`tab-btn ${groupSubTab === 'members' ? 'active' : ''}`}
                        onClick={() => setGroupSubTab('members')}
                      >
                        {ar ? `الأعضاء (${groupMembers.length})` : `Members (${groupMembers.length})`}
                      </button>
                      {isGroupStaff && (
                        <button
                          type="button"
                          className={`tab-btn ${groupSubTab === 'requests' ? 'active' : ''}`}
                          onClick={() => setGroupSubTab('requests')}
                        >
                          {ar ? `طلبات الانضمام (${pendingMembers.length})` : `Join Requests (${pendingMembers.length})`}
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Group Sub-Views */}
                {selectedGroup.privacyType === 'private' && !isGroupMember ? (
                  <div className="card" style={{ textAlign: 'center', padding: '2rem' }}>
                    <LockIcon size={28} />
                    <h3 style={{ marginTop: '0.6rem' }}>{ar ? 'هذه مجموعة خاصة' : 'This Group Is Private'}</h3>
                    <p style={{ color: 'var(--yamna-text-secondary)', margin: 0 }}>
                      {ar
                        ? 'انضم للمجموعة واحصل على موافقة المشرف للاطلاع على المنشورات وقائمة الأعضاء.'
                        : 'Request to join and get approved to see posts and member lists.'}
                    </p>
                  </div>
                ) : groupSubTab === 'posts' ? (
                  <>
                    {isGroupMember && (
                      <div className="card">
                        <form onSubmit={onCreateGroupPost}>
                          <textarea
                            className="input"
                            rows={3}
                            required
                            placeholder={ar ? `اكتب منشورًا في ${selectedGroup.name}...` : `Write something in ${selectedGroup.name}...`}
                            value={groupPostBody}
                            onChange={(e) => setGroupPostBody(e.target.value)}
                          />
                          <div className="row-inline" style={{ justifyContent: 'flex-end', marginTop: '0.6rem' }}>
                            <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !groupPostBody.trim()}>
                              {ar ? 'نشر في المجموعة' : 'Post to Group'}
                            </button>
                          </div>
                        </form>
                      </div>
                    )}

                    {groupPosts.length === 0 ? (
                      <div className="card" style={{ color: 'var(--yamna-text-secondary)' }}>
                        {ar ? 'لا توجد منشورات في هذه المجموعة بعد.' : 'No posts in this group yet.'}
                      </div>
                    ) : (
                      groupPosts.map((gp) => (
                        <article key={gp.id} className="post-card">
                          <div className="post-header">
                            <div className="post-author-row">
                              <Avatar name={gp.author.fullName} size="md" />
                              <div>
                                <div className="post-author-name">{gp.author.fullName}</div>
                                <div className="post-meta">
                                  <span className="mono">@{gp.author.username}</span>
                                  <span>·</span>
                                  <span>{formatRelativeTime(gp.createdAt, lang)}</span>
                                  {gp.status === 'pending_group_approval' && (
                                    <span className="badge badge-primary">{ar ? 'بانتظار اعتماد المشرف' : 'Pending Approval'}</span>
                                  )}
                                </div>
                              </div>
                            </div>
                            {gp.status === 'pending_group_approval' && isGroupStaff && (
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={busy}
                                onClick={() => onApproveGroupPost(gp.id)}
                              >
                                <CheckCircleIcon size={14} /> {ar ? 'اعتماد ونشر' : 'Approve Post'}
                              </button>
                            )}
                          </div>
                          <p className="post-body" style={{ marginBottom: 0 }}>
                            {gp.bodyText}
                          </p>
                        </article>
                      ))
                    )}
                  </>
                ) : groupSubTab === 'members' ? (
                  <div className="card">
                    <h3>{ar ? 'الأعضاء النشطون' : 'Active Members'}</h3>
                    <div className="stack" style={{ gap: '0.6rem' }}>
                      {groupMembers.map((m) => (
                        <div key={m.userId} className="row-inline" style={{ justifyContent: 'space-between', paddingBlock: '0.4rem', borderBottom: '1px solid var(--yamna-border)' }}>
                          <div>
                            <strong>{m.fullName}</strong>{' '}
                            <span className="mono" style={{ color: 'var(--yamna-text-secondary)' }}>
                              @{m.username} #{m.userId}
                            </span>
                          </div>
                          <div className="row-inline">
                            <span className="badge badge-role">{m.memberRole}</span>
                            {selectedGroup.viewerRole === 'admin' && m.userId !== currentUserId && (
                              <select
                                className="select"
                                style={{ width: 'auto', padding: '0.25rem 0.5rem', fontSize: '0.8rem' }}
                                value={m.memberRole}
                                disabled={busy}
                                onChange={(e) =>
                                  onChangeMemberRole(m.userId, e.target.value as 'member' | 'moderator' | 'admin')
                                }
                              >
                                <option value="member">member</option>
                                <option value="moderator">moderator</option>
                                <option value="admin">admin</option>
                              </select>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="card">
                    <h3>{ar ? 'طلبات الانضمام المعلّقة' : 'Pending Join Requests'}</h3>
                    {pendingMembers.length === 0 ? (
                      <p style={{ color: 'var(--yamna-text-secondary)', margin: 0 }}>
                        {ar ? 'لا توجد طلبات انضمام معلّقة حاليًا.' : 'No pending join requests right now.'}
                      </p>
                    ) : (
                      <div className="stack" style={{ gap: '0.65rem' }}>
                        {pendingMembers.map((pm) => (
                          <div key={pm.userId} className="row-inline" style={{ justifyContent: 'space-between' }}>
                            <div>
                              <strong>{pm.fullName}</strong> <span className="mono">@{pm.username}</span>
                            </div>
                            <div className="row-inline">
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={busy}
                                onClick={() => onDecideJoin(pm.userId, 'approve')}
                              >
                                {ar ? 'قبول' : 'Approve'}
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                disabled={busy}
                                onClick={() => onDecideJoin(pm.userId, 'reject')}
                              >
                                {ar ? 'رفض' : 'Reject'}
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </div>
    );
  }

  // =========================================================================
  // PAGES MODE
  // =========================================================================
  const canPublishPage = selectedPage?.viewerAdminRole === 'owner' || selectedPage?.viewerAdminRole === 'editor';
  const isPageOwner = selectedPage?.viewerAdminRole === 'owner';

  return (
    <div className="stack">
      <PageHeader
        icon={<FlagIcon size={20} />}
        title={ar ? 'الصفحات العامة' : 'Public Pages'}
        subtitle={ar ? 'تابع الجامعات والمؤسسات والمبادرات أو أنشئ صفحتك بإدارة متعددة الأدوار.' : 'Follow institutions and initiatives or manage your own multi-admin page.'}
      />
      <div className="split-sidebar-layout">
        <aside className="stack">
          <section className="card">
            <h2>
              <FlagIcon size={19} />
              <span>{ar ? 'إنشاء صفحة عامة' : 'Create Public Page'}</span>
            </h2>
            <form onSubmit={onCreatePage}>
              <div className="form-group">
                <label>{ar ? 'اسم الصفحة' : 'Page Name'}</label>
                <input
                  className="input"
                  required
                  minLength={2}
                  placeholder={ar ? 'مثال: أخبار التقنية اليمنية' : 'e.g. Yemen Tech News'}
                  value={newPageName}
                  onChange={(e) => setNewPageName(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>{ar ? 'المعرّف المختصر (Slug إنجليزي)' : 'Page Slug (lowercase & hyphens)'}</label>
                <input
                  className="input mono"
                  required
                  placeholder="yemen-tech-news"
                  value={newPageSlug}
                  onChange={(e) => setNewPageSlug(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>{ar ? 'التصنيف (اختياري)' : 'Category (optional)'}</label>
                <input
                  className="input"
                  placeholder={ar ? 'تقنية، ثقافة، أخبار، رياضة...' : 'Tech, Culture, News...'}
                  value={newPageCategory}
                  onChange={(e) => setNewPageCategory(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>{ar ? 'نبذة عن الصفحة' : 'Description'}</label>
                <textarea
                  className="input"
                  rows={2}
                  value={newPageDesc}
                  onChange={(e) => setNewPageDesc(e.target.value)}
                />
              </div>
              <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
                {ar ? 'إنشاء الصفحة' : 'Create Page'}
              </button>
            </form>
          </section>

          <section className="card">
            <h2>{ar ? 'دليل الصفحات' : 'Browse Pages'}</h2>
            <div className="row-inline" style={{ marginBottom: '0.85rem' }}>
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder={ar ? 'ابحث باسم الصفحة أو الـ slug...' : 'Search pages...'}
                value={pageQuery}
                onChange={(e) => setPageQuery(e.target.value)}
              />
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => loadPages(pageQuery)}>
                <SearchIcon size={15} />
              </button>
            </div>

            {pages.length === 0 ? (
              <p style={{ margin: 0, color: 'var(--yamna-text-secondary)', fontSize: '0.88rem' }}>
                {ar ? 'لا توجد صفحات بعد. أنشئ أول صفحة على يمنا!' : 'No pages yet. Create the first one!'}
              </p>
            ) : (
              <div className="stack" style={{ gap: '0.6rem' }}>
                {pages.map((p) => (
                  <div
                    key={p.id}
                    className="card card-compact"
                    style={{
                      borderColor: selectedPage?.id === p.id ? 'var(--yamna-primary)' : 'var(--yamna-border)',
                      backgroundColor: selectedPage?.id === p.id ? 'var(--yamna-primary-light)' : 'var(--yamna-surface)',
                      cursor: 'pointer',
                    }}
                    onClick={() => {
                      void loadPageDetails(p);
                      scrollToWorkspaceOnMobile();
                    }}
                  >
                    <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.2rem' }}>
                      <strong>{p.pageName}</strong>
                      {p.category && <span className="badge">{p.category}</span>}
                    </div>
                    <div className="row-inline" style={{ justifyContent: 'space-between', fontSize: '0.8rem', color: 'var(--yamna-text-secondary)' }}>
                      <span className="mono">@{p.slug}</span>
                      <span>{ar ? `${p.followersCount} متابع` : `${p.followersCount} followers`}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </aside>

        <section ref={workspaceRef} className="stack">
          {!selectedPage ? (
            <EmptyState
              icon={<FlagIcon size={30} />}
              title={ar ? 'اختر صفحة لعرض منشوراتها وإدارتها' : 'Select a Page to View & Manage'}
              description={
                ar
                  ? 'تدعم صفحات يمنا تعدد المديرين (Owner / Editor / Moderator) مع حفظ المالك الأخير والنشر باسم الصفحة.'
                  : 'YAMNA Pages support multi-admin roles (Owner / Editor / Moderator) with last-owner protection.'
              }
            />
          ) : (
            <>
              <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                <div className="ds-community-cover" />
                <div style={{ padding: '1rem 1.15rem' }}>
                  <div className="row-inline" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <h2 style={{ marginBottom: '0.25rem', fontSize: '1.25rem' }}>{selectedPage.pageName}</h2>
                      <div className="row-inline" style={{ marginBottom: '0.5rem' }}>
                        <span className="mono badge">@{selectedPage.slug}</span>
                        {selectedPage.category && <span className="badge">{selectedPage.category}</span>}
                        <span className="badge badge-ok">
                          <UsersIcon size={12} /> {ar ? `${selectedPage.followersCount} متابع` : `${selectedPage.followersCount} followers`}
                        </span>
                        {selectedPage.viewerAdminRole && <span className="badge badge-role">{selectedPage.viewerAdminRole}</span>}
                      </div>
                      {selectedPage.description && (
                        <p style={{ margin: 0, color: 'var(--yamna-text-secondary)', fontSize: '0.9rem' }}>
                          {selectedPage.description}
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      className={`btn btn-sm ${selectedPage.viewerIsFollowing ? 'btn-secondary' : 'btn-primary'}`}
                      disabled={busy}
                      onClick={() => onToggleFollowPage(selectedPage)}
                    >
                      {selectedPage.viewerIsFollowing
                        ? ar
                          ? 'إلغاء المتابعة ✓'
                          : 'Following ✓'
                        : ar
                          ? 'متابعة الصفحة'
                          : 'Follow Page'}
                    </button>
                  </div>
                </div>
              </div>

              {canPublishPage && (
                <div className="card">
                  <h3>{ar ? `النشر باسم ${selectedPage.pageName}` : `Publish as ${selectedPage.pageName}`}</h3>
                  <form onSubmit={onCreatePagePost}>
                    <textarea
                      className="input"
                      rows={3}
                      required
                      placeholder={ar ? 'شارك تحديثًا رسميًا لمتابعي الصفحة...' : 'Share an official update with page followers...'}
                      value={pagePostBody}
                      onChange={(e) => setPagePostBody(e.target.value)}
                    />
                    <div className="row-inline" style={{ justifyContent: 'flex-end', marginTop: '0.6rem' }}>
                      <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !pagePostBody.trim()}>
                        {ar ? 'نشر عبر الصفحة' : 'Publish on Page'}
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {isPageOwner && (
                <div className="card card-admin-header">
                  <h3>
                    <ShieldIcon size={16} /> {ar ? 'إدارة فريق الصفحة (للمالك فقط)' : 'Manage Page Team (Owner Only)'}
                  </h3>
                  <form onSubmit={onAssignPageAdmin} className="row-inline">
                    <input
                      className="input mono"
                      style={{ flex: '1 1 130px' }}
                      required
                      placeholder={ar ? 'رقم المستخدم (ID)' : 'User ID'}
                      value={adminTargetUserId}
                      onChange={(e) => setAdminTargetUserId(e.target.value)}
                    />
                    <select
                      className="select"
                      style={{ width: 'auto' }}
                      value={adminTargetRole}
                      onChange={(e) => setAdminTargetRole(e.target.value as 'owner' | 'editor' | 'moderator')}
                    >
                      <option value="editor">editor</option>
                      <option value="moderator">moderator</option>
                      <option value="owner">owner</option>
                    </select>
                    <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                      {ar ? 'تعيين' : 'Assign'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={busy || !adminTargetUserId.trim()}
                      onClick={onRemovePageAdmin}
                    >
                      {ar ? 'إزالة' : 'Remove'}
                    </button>
                  </form>
                </div>
              )}

              {pagePosts.length === 0 ? (
                <div className="card" style={{ color: 'var(--yamna-text-secondary)' }}>
                  {ar ? 'لا توجد منشورات على هذه الصفحة بعد.' : 'No posts published on this page yet.'}
                </div>
              ) : (
                pagePosts.map((pp) => (
                  <article key={pp.id} className="post-card">
                    <div className="post-header">
                      <div className="post-author-row">
                        <Avatar name={pp.pageName} size="md" />
                        <div>
                          <div className="post-author-name">{pp.pageName}</div>
                          <div className="post-meta">
                            <span className="mono">@{pp.pageSlug}</span>
                            <span>·</span>
                            <span>{formatRelativeTime(pp.createdAt, lang)}</span>
                          </div>
                        </div>
                      </div>
                    </div>
                    <p className="post-body" style={{ marginBottom: 0 }}>
                      {pp.bodyText}
                    </p>
                  </article>
                ))
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
