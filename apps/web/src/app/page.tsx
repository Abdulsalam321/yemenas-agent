'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { usePathname } from 'next/navigation';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { InboxFilterTab } from '../features/messaging/components/ConversationList';
import { MiniChatDock } from '../features/messaging/components/MiniChatDock';
import { GroupsWorkspace } from '../features/groups/components/GroupsWorkspace';
import { NotificationsPopover } from '../features/notifications/components/NotificationsPopover';
import { NotificationsWorkspace } from '../features/notifications/components/NotificationsWorkspace';
import { ProfileWorkspace } from '../features/profile/components/ProfileWorkspace';
import { AdminModerationQueue } from '../features/reports/components/AdminModerationQueue';
import { ReportProvider, SupportInboxMenuItem } from '../features/reports/ReportProvider';
import { AppSidebar, SidebarState } from '../components/AppSidebar';
import { CommunitiesPanel } from '../components/CommunitiesPanel';
import { DiscoveryPanel } from '../components/DiscoveryPanel';
import { FacebookAuthShell } from '../components/FacebookAuthShell';
import { AppNavTab, FeedContentPanel } from '../components/FeedContentPanel';
import {
  AdminIcon,
  AppMenuGridIcon,
  BellIcon,
  BookmarkIcon,
  ChevronDownIcon,
  CompassIcon,
  GlobeIcon,
  GroupsIcon,
  HomeFilledIcon,
  HomeIcon,
  LogOutIcon,
  MenuIcon,
  MessageCircleIcon,
  MoonIcon,
  PanelExpandIcon,
  ReelsIcon,
  SearchIcon,
  ShieldIcon,
  UsersIcon,
  YamnaWordmark,
} from '../components/Icons';
import { TopbarMenuPopover } from '../components/TopbarMenuPopover';
import { ReelsWorkspace } from '../components/reels/ReelsWorkspace';
import { useRealtime } from '../components/RealtimeProvider';
import { EventsPanel, MessagesPanel, PeerMini, SavedPostsPanel } from '../components/SocialHubPanels';
import { Avatar } from '../components/ui/Avatar';
import { PageHeader } from '../components/ui/PageHeader';
import { ToastBanner } from '../components/ui/Toast';
import { apiRequest, authSession, AuthSessionError, YamnaApiError } from '../lib/api';
import { formatRelativeTime } from '../lib/format';
import { DICT, Lang } from '../lib/i18n';
import { clearMediaBlobCache } from '../lib/media-cache';
import {
  formatNotificationText,
  NOTIFICATION_TYPES,
  NotificationItem,
  NotificationPreferences,
  normalizeNotificationType,
} from '../lib/notifications';
import {
  applyOptimisticNotificationRead,
  applyOptimisticNotificationReadAll,
  clearUserQueryCache,
  NotificationsInboxCacheData,
} from '../lib/query-client';
import { queryKeys } from '../lib/query-keys';
import { isPlainLeftClick, profileHref, resolveRouteFromLocation, tabToHref } from '../lib/routes';

interface UserDto {
  id: string;
  fullName: string;
  username: string;
  email: string | null;
  phoneE164: string | null;
  birthDate: string | null;
  gender: string | null;
  bio: string | null;
  avatarMediaId?: string | null;
  coverMediaId?: string | null;
  city?: string | null;
  workTitle?: string | null;
  websiteUrl?: string | null;
  preferredLanguage: Lang;
  accountVisibility: string;
  accountStatus: string;
  phoneVerifiedAt: string | null;
  emailVerifiedAt: string | null;
  twoFactorEnabled: boolean;
  roles: string[];
  permissions: string[];
  acceptedRulesVersion: string;
  lastLoginAt: string | null;
  createdAt: string;
}

interface SessionItem {
  id: string;
  isCurrent: boolean;
  userAgent: string | null;
  ipAddress: string | null;
  expiresAt: string;
  createdAt: string;
}

interface AdminUserRow {
  id: string;
  fullName: string;
  username: string;
  email: string | null;
  accountStatus: string;
  roles: string[];
  createdAt: string;
}

interface RoleItem {
  id: string;
  code: 'SUPER_ADMIN' | 'ADMIN' | 'MODERATOR';
  nameAr: string;
  nameEn: string;
  permissions: { code: string; nameAr: string; nameEn: string }[];
}

interface AuditLogItem {
  id: string;
  actorUserId: string | null;
  actorUsername: string | null;
  actorRoleSnapshot: string | null;
  actionCode: string;
  targetType: string | null;
  targetId: string | null;
  reason: string | null;
  beforeData: Record<string, unknown> | null;
  afterData: Record<string, unknown> | null;
  createdAt: string;
}

const THEME_STORAGE_KEY = 'yamna_theme_mode';
const SIDEBAR_STORAGE_KEY = 'yamna_sidebar_state';

export default function YamnaHomePage() {
  const queryClient = useQueryClient();
  const pathname = usePathname() || '/';
  const initialRoute = resolveRouteFromLocation(pathname);

  const [lang, setLang] = useState<Lang>('ar');
  const [darkMode, setDarkMode] = useState(false);
  const [apiHealthy, setApiHealthy] = useState<boolean | null>(null);
  const [dbDriver, setDbDriver] = useState<string>('');

  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserDto | null>(null);

  const [memberTab, setMemberTab] = useState<AppNavTab>(initialRoute.tab);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [devHints, setDevHints] = useState<Record<string, string> | null>(null);

  // Topbar Search, Notifications, Messages, Collapsible Sidebar, Mobile Drawer, Mini Chat Dock & Profile Routing
  const [sidebarState, setSidebarState] = useState<SidebarState>('expanded');
  const [messagesSidebarOverride, setMessagesSidebarOverride] = useState<SidebarState | null>(null);
  const [storyCreatorSignal, setStoryCreatorSignal] = useState(0);
  const [postCreatorSignal, setPostCreatorSignal] = useState(0);
  const [topSearchInput, setTopSearchInput] = useState(initialRoute.exploreQuery ?? '');
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [exploreQuery, setExploreQuery] = useState(initialRoute.exploreQuery ?? '');
  const [inspectedUsername, setInspectedUsername] = useState<string | null>(initialRoute.username);
  const [profileDefaultTab, setProfileDefaultTab] = useState<'posts' | 'friends'>(
    initialRoute.tab === 'social' && !initialRoute.username ? 'friends' : 'posts',
  );
  const [activeChatPeer, setActiveChatPeer] = useState<PeerMini | null>(null);
  const [initialChatPeerId, setInitialChatPeerId] = useState<string | null>(initialRoute.peerId);
  const [initialMessagesFolder, setInitialMessagesFolder] = useState<InboxFilterTab>('all');
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const [initialReelId, setInitialReelId] = useState<string | null>(initialRoute.reelId);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(initialRoute.groupId);
  const [miniChatPeer, setMiniChatPeer] = useState<PeerMini | null>(null);
  const [miniChatMinimized, setMiniChatMinimized] = useState(false);

  const [openPopover, setOpenPopover] = useState<null | 'menu' | 'notifications' | 'account'>(null);
  const [notifPopoverTab, setNotifPopoverTab] = useState<'inbox' | 'prefs'>('inbox');

  // Security dashboard state
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [setup2faData, setSetup2faData] = useState<{ manualKey: string; otpauthUrl: string } | null>(null);
  const [enable2faCode, setEnable2faCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [disable2faPass, setDisable2faPass] = useState('');
  const [disable2faCode, setDisable2faCode] = useState('');
  const [curPass, setCurPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [lifecyclePass, setLifecyclePass] = useState('');

  // Admin state
  const [adminSearch, setAdminSearch] = useState('');
  const [adminUsers, setAdminUsers] = useState<AdminUserRow[]>([]);
  const [rolesList, setRolesList] = useState<RoleItem[]>([]);
  const [selectedRoleByUser, setSelectedRoleByUser] = useState<Record<string, string>>({});
  const [roleReason, setRoleReason] = useState('');
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [auditCursor, setAuditCursor] = useState<string | null>(null);
  const [auditHasMore, setAuditHasMore] = useState(false);
  const [auditFilterAction, setAuditFilterAction] = useState('');

  const t = DICT[lang];
  const ar = lang === 'ar';
  const langRef = useRef<Lang>(lang);
  const authBootstrappedRef = useRef(false);

  useEffect(() => {
    langRef.current = lang;
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  useEffect(() => {
    const savedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (savedTheme === 'dark') {
      setDarkMode(true);
      document.documentElement.setAttribute('data-theme', 'dark');
    }
    const savedSidebar = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (savedSidebar === 'expanded' || savedSidebar === 'compact' || savedSidebar === 'hidden') {
      setSidebarState(savedSidebar);
    }
    const initialLoc = resolveRouteFromLocation(window.location.pathname, window.location.search);
    if (initialLoc.exploreQuery) {
      setExploreQuery(initialLoc.exploreQuery);
      setTopSearchInput(initialLoc.exploreQuery);
    }
    if (window.location.pathname === '/messages') {
      const folderParam = new URLSearchParams(window.location.search).get('folder');
      if (folderParam === 'requests') {
        setInitialMessagesFolder('requests');
      }
    }

    const onPopState = () => {
      const resolved = resolveRouteFromLocation(window.location.pathname, window.location.search);
      setOpenPopover(null);
      setMobileSearchOpen(false);
      setMobileMenuOpen(false);
      if (resolved.tab !== 'messages') {
        setMessagesSidebarOverride(null);
      }
      setMemberTab(resolved.tab);
      if (resolved.tab === 'social') {
        setProfileDefaultTab(resolved.username ? 'posts' : 'friends');
      }
      if (resolved.username) {
        setInspectedUsername(resolved.username);
      }
      if (resolved.peerId) {
        setInitialChatPeerId(resolved.peerId);
      }
      if (resolved.reelId !== null) {
        setInitialReelId(resolved.reelId);
      }
      setActiveGroupId(resolved.groupId);
      if (resolved.exploreQuery !== null) {
        setExploreQuery(resolved.exploreQuery);
        setTopSearchInput(resolved.exploreQuery);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const setAndPersistSidebarState = useCallback((next: SidebarState) => {
    if (memberTab === 'messages') {
      setMessagesSidebarOverride(next);
      return;
    }
    setSidebarState(next);
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next);
  }, [memberTab]);

  // Auto-collapse primary sidebar to compact icon rail in Messages workspace (like Messenger)
  // while preserving the user's persisted Feed sidebar preference and allowing manual override.
  const effectiveSidebarState: SidebarState =
    memberTab === 'messages'
      ? (messagesSidebarOverride ?? (sidebarState === 'hidden' ? 'hidden' : 'compact'))
      : sidebarState;

  const openCreateStory = useCallback(() => {
    setOpenPopover(null);
    setMobileSearchOpen(false);
    setMobileMenuOpen(false);
    setMemberTab('feed');
    if (typeof window !== 'undefined' && window.location.pathname !== '/') {
      window.history.pushState(null, '', '/');
    }
    setStoryCreatorSignal((n) => n + 1);
  }, []);

  const openCreatePost = useCallback(() => {
    setOpenPopover(null);
    setMobileSearchOpen(false);
    setMobileMenuOpen(false);
    setMemberTab('feed');
    if (typeof window !== 'undefined' && window.location.pathname !== '/') {
      window.history.pushState(null, '', '/');
    }
    setPostCreatorSignal((n) => n + 1);
  }, []);

  const toggleDarkMode = () => {
    setDarkMode((prev) => {
      const next = !prev;
      document.documentElement.setAttribute('data-theme', next ? 'dark' : 'light');
      window.localStorage.setItem(THEME_STORAGE_KEY, next ? 'dark' : 'light');
      return next;
    });
  };

  useEffect(() => {
    if (!openPopover && !mobileMenuOpen) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setOpenPopover(null);
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openPopover, mobileMenuOpen]);

  const checkHealth = useCallback(async () => {
    try {
      const res = await apiRequest<{ status: string; db: string; driver: string }>('/health', { lang });
      setApiHealthy(res.data.status === 'ok');
      setDbDriver(res.data.driver);
    } catch {
      setApiHealthy(false);
    }
  }, [lang]);

  const clearFeedback = () => {
    setErrorMsg(null);
    setSuccessMsg(null);
  };

  const setFeedback = useCallback((type: 'success' | 'error', msg: string) => {
    if (type === 'error') {
      setSuccessMsg(null);
      setErrorMsg(msg);
    } else {
      setErrorMsg(null);
      setSuccessMsg(msg);
    }
  }, []);

  const handleApiError = useCallback(
    (err: unknown) => {
      if (err instanceof YamnaApiError) {
        setErrorMsg(`[${err.code}] ${err.localized(lang)}`);
      } else if (err instanceof Error) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(lang === 'ar' ? 'حدث خطأ غير متوقع.' : 'Unexpected error occurred.');
      }
    },
    [lang],
  );

  const isAuthenticated = Boolean(accessToken && user);
  const {
    isSelfOnline,
    isBrowserOnline,
    status: realtimeStatus,
    refreshPresence,
  } = useRealtime();

  const myPrivacyQuery = useQuery<{ showOnlinePresence: boolean }>({
    queryKey: queryKeys.profiles.privacy(),
    enabled: isAuthenticated,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<{ showOnlinePresence: boolean }>('/privacy', {
        token: accessToken!,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const showOnlinePresence = Boolean(myPrivacyQuery.data?.showOnlinePresence);
  const selfOnlineVisible = isSelfOnline && showOnlinePresence;

  const toggleOnlinePresenceMutation = useMutation({
    mutationFn: (nextShow: boolean) =>
      apiRequest<{ showOnlinePresence: boolean }>('/privacy', {
        method: 'PATCH',
        token: accessToken!,
        lang,
        body: { showOnlinePresence: nextShow },
      }),
    onSuccess: (res) => {
      queryClient.setQueryData(queryKeys.profiles.privacy(), (prev: Record<string, unknown> | undefined) => ({
        ...(prev ?? {}),
        ...res.data,
      }));
      void refreshPresence();
      setFeedback(
        'success',
        res.data.showOnlinePresence
          ? ar
            ? 'حالة «متصل الآن» مفعّلة للأصدقاء.'
            : 'Online status is now visible to friends.'
          : ar
            ? 'تم إخفاء حالة الاتصال عن الآخرين.'
            : 'Online status hidden.',
      );
    },
    onError: handleApiError,
  });

  // --- TanStack Query: Notifications & Topbar Counters (shared across topbar & panels) ---

  const notificationsInboxQuery = useQuery<NotificationsInboxCacheData>({
    queryKey: queryKeys.notifications.inbox(20),
    enabled: isAuthenticated,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<NotificationItem[]>('/notifications?limit=20', {
        token: accessToken!,
        lang,
        signal,
      });
      return {
        items: res.data,
        unreadCount: res.meta.unreadCount ?? 0,
      };
    },
  });

  const notifPrefsQuery = useQuery<NotificationPreferences>({
    queryKey: queryKeys.notifications.preferences(),
    enabled: isAuthenticated,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<NotificationPreferences>('/notifications/preferences', {
        token: accessToken!,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const incomingFriendsQuery = useQuery<unknown[]>({
    queryKey: queryKeys.friends.incoming(),
    enabled: isAuthenticated,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<unknown[]>('/friends/requests?direction=incoming', {
        token: accessToken!,
        lang,
        signal,
      });
      return res.data;
    },
  });

  const conversationsCounterQuery = useQuery({
    queryKey: queryKeys.messages.conversations(),
    enabled: isAuthenticated,
    queryFn: ({ signal }) =>
      apiRequest<unknown[]>('/messages/conversations', {
        token: accessToken!,
        lang,
        signal,
      }),
  });

  const notifications = notificationsInboxQuery.data?.items ?? [];
  const unreadCount = notificationsInboxQuery.data?.unreadCount ?? 0;
  const notifPrefs = notifPrefsQuery.data ?? null;
  const incomingFriendCount = incomingFriendsQuery.data?.length ?? 0;
  const unreadMessagesCount = conversationsCounterQuery.data?.meta.unreadCount ?? 0;

  const loadMemberData = useCallback(
    async (token: string) => {
      const [meRes, sessRes] = await Promise.all([
        apiRequest<UserDto>('/auth/me', { token, lang }),
        apiRequest<SessionItem[]>('/auth/sessions', { token, lang }),
      ]);
      setUser(meRes.data);
      setSessions(sessRes.data);
    },
    [lang],
  );

  const loadAdminData = useCallback(
    async (token: string, q = '', actionCode = '') => {
      if (!user) return;
      if (user.permissions.includes('users:manage')) {
        const uRes = await apiRequest<AdminUserRow[]>(
          `/admin/users${q ? `?q=${encodeURIComponent(q)}` : ''}`,
          { token, lang },
        );
        setAdminUsers(uRes.data);
      }
      if (user.permissions.includes('roles:assign:moderator') || user.permissions.includes('roles:assign:admin')) {
        const rRes = await apiRequest<RoleItem[]>('/admin/roles', { token, lang });
        setRolesList(rRes.data);
      }
      if (user.permissions.includes('audit:logs:read')) {
        const aRes = await apiRequest<AuditLogItem[]>(
          `/admin/audit-logs?limit=15${actionCode ? `&actionCode=${encodeURIComponent(actionCode)}` : ''}`,
          { token, lang },
        );
        setAuditLogs(aRes.data);
        setAuditCursor(aRes.meta.cursor ?? null);
        setAuditHasMore(Boolean(aRes.meta.hasMore));
      }
    },
    [lang, user],
  );

  const resetLocalSessionUi = useCallback(() => {
    setAccessToken(null);
    setRefreshToken(null);
    setUser(null);
    setSessions([]);
    setOpenPopover(null);
    setMobileMenuOpen(false);
    setAdminUsers([]);
    setAuditLogs([]);
    setSetup2faData(null);
    setRecoveryCodes(null);
    void clearUserQueryCache(queryClient);
    clearMediaBlobCache();
  }, [queryClient]);

  useEffect(() => {
    void checkHealth();
  }, [checkHealth]);

  useEffect(() => {
    const unsubscribe = authSession.subscribe((ev) => {
      if (ev.type === 'tokens_updated') {
        setAccessToken(ev.accessToken);
        setRefreshToken(ev.refreshToken);
      } else if (ev.type === 'session_cleared') {
        resetLocalSessionUi();
        if (ev.reason && ev.reason !== 'logout' && ev.reason !== 'deactivated') {
          setErrorMsg(
            langRef.current === 'ar'
              ? 'انتهت صلاحية الجلسة أو تم إبطالها. يرجى تسجيل الدخول مجددًا.'
              : 'Your session expired or was revoked. Please sign in again.',
          );
        }
      }
    });

    const onVisibilityOrFocus = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        authSession.syncFromStorage();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('focus', onVisibilityOrFocus);

    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      window.removeEventListener('focus', onVisibilityOrFocus);
    };
  }, [resetLocalSessionUi]);

  useEffect(() => {
    const urlReel = new URLSearchParams(window.location.search).get('reel');
    if (urlReel && /^\d+$/.test(urlReel)) {
      setInitialReelId(urlReel);
      setMemberTab('reels');
    }

    if (authBootstrappedRef.current) return;
    authBootstrappedRef.current = true;

    const stored = authSession.hydrateFromStorage();
    if (!stored) return;

    setAccessToken(stored.accessToken);
    setRefreshToken(stored.refreshToken);

    void (async () => {
      try {
        const validAccess = await authSession.ensureValidAccessToken(langRef.current);
        if (!validAccess) return;
        await loadMemberData(validAccess);
      } catch (err) {
        const isTerminal =
          (err instanceof YamnaApiError && (err.status === 401 || err.status === 403)) ||
          (err instanceof AuthSessionError && err.terminal);
        if (isTerminal) {
          authSession.clearSession(
            err instanceof YamnaApiError || err instanceof AuthSessionError ? err.code : 'session_expired',
          );
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (memberTab === 'admin' && accessToken && user) {
      loadAdminData(accessToken, adminSearch, auditFilterAction).catch(handleApiError);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberTab, accessToken]);

  const saveTokens = (access: string, refresh: string) => {
    setAccessToken(access);
    setRefreshToken(refresh);
    authSession.setTokens(access, refresh);
  };

  const handleAuthenticated = async (access: string, refresh: string) => {
    await clearUserQueryCache(queryClient);
    clearMediaBlobCache();
    saveTokens(access, refresh);
    await loadMemberData(access);
    if (typeof window !== 'undefined') {
      const resolved = resolveRouteFromLocation(window.location.pathname, window.location.search);
      setMemberTab(resolved.tab);
      if (resolved.username) setInspectedUsername(resolved.username);
      if (resolved.peerId) setInitialChatPeerId(resolved.peerId);
      if (resolved.reelId) setInitialReelId(resolved.reelId);
      setActiveGroupId(resolved.groupId);
      if (resolved.exploreQuery) {
        setExploreQuery(resolved.exploreQuery);
        setTopSearchInput(resolved.exploreQuery);
      }
    } else {
      setMemberTab('feed');
    }
  };

  const clearSessionState = (reason = 'logout') => {
    authSession.clearSession(reason);
    resetLocalSessionUi();
  };

  const toggleLanguage = async () => {
    const next: Lang = lang === 'ar' ? 'en' : 'ar';
    setLang(next);
    if (accessToken) {
      try {
        const res = await apiRequest<UserDto>('/users/me/language', {
          method: 'PATCH',
          token: accessToken,
          body: { preferredLanguage: next },
          lang: next,
        });
        setUser(res.data);
      } catch {
        // Non-blocking UI switch
      }
    }
  };

  // --- Notifications Actions (Optimistic Mutations with Verified Rollback) ---

  const markNotificationReadMutation = useMutation({
    mutationFn: (notificationId: string) =>
      apiRequest(`/notifications/${notificationId}/read`, { method: 'POST', token: accessToken!, lang }),
    onMutate: async (notificationId) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.notifications.inbox(20) });
      const prev = queryClient.getQueryData<NotificationsInboxCacheData>(queryKeys.notifications.inbox(20));
      queryClient.setQueryData<NotificationsInboxCacheData>(
        queryKeys.notifications.inbox(20),
        applyOptimisticNotificationRead(prev, notificationId),
      );
      return { prev };
    },
    onError: (err, _id, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(queryKeys.notifications.inbox(20), ctx.prev);
      }
      handleApiError(err);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.inbox(20) });
    },
  });

  const markAllNotificationsReadMutation = useMutation({
    mutationFn: () => apiRequest('/notifications/read-all', { method: 'POST', token: accessToken!, lang }),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: queryKeys.notifications.inbox(20) });
      const prev = queryClient.getQueryData<NotificationsInboxCacheData>(queryKeys.notifications.inbox(20));
      queryClient.setQueryData<NotificationsInboxCacheData>(
        queryKeys.notifications.inbox(20),
        applyOptimisticNotificationReadAll(prev),
      );
      return { prev };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(queryKeys.notifications.inbox(20), ctx.prev);
      }
      handleApiError(err);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.inbox(20) });
    },
  });

  const updateNotifPrefMutation = useMutation({
    mutationFn: ({ key, value }: { key: keyof NotificationPreferences; value: boolean }) =>
      apiRequest<NotificationPreferences>('/notifications/preferences', {
        method: 'PATCH',
        token: accessToken!,
        lang,
        body: { [key]: value },
      }),
    onSuccess: (res) => {
      queryClient.setQueryData(queryKeys.notifications.preferences(), res.data);
    },
    onError: (err) => {
      handleApiError(err);
    },
  });

  const onMarkNotificationRead = async (notificationId: string) => {
    if (!accessToken) return;
    await markNotificationReadMutation.mutateAsync(notificationId).catch(() => undefined);
  };

  const onMarkAllNotificationsRead = async () => {
    if (!accessToken) return;
    await markAllNotificationsReadMutation.mutateAsync().catch(() => undefined);
  };

  const onMarkNotificationUnread = async (notificationId: string) => {
    if (!accessToken) return;
    try {
      await apiRequest(`/notifications/${notificationId}/unread`, { method: 'POST', token: accessToken, lang });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all }),
        queryClient.invalidateQueries({ queryKey: ['notifications', 'full-page'] }),
      ]);
    } catch (err) {
      handleApiError(err);
    }
  };

  const onDeleteNotification = async (notificationId: string) => {
    if (!accessToken) return;
    try {
      await apiRequest(`/notifications/${notificationId}`, { method: 'DELETE', token: accessToken, lang });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all }),
        queryClient.invalidateQueries({ queryKey: ['notifications', 'full-page'] }),
      ]);
      setSuccessMsg(ar ? 'تمت إزالة الإشعار.' : 'Notification removed.');
    } catch (err) {
      handleApiError(err);
    }
  };

  const onRespondFriendRequestFromNotif = async (
    notification: NotificationItem,
    requestId: string,
    decision: 'accept' | 'reject',
  ) => {
    if (!accessToken) return;
    try {
      await apiRequest(`/friends/requests/${requestId}/${decision}`, {
        method: 'POST',
        token: accessToken,
        lang,
      });
      if (!notification.readAt) {
        await onMarkNotificationRead(notification.id);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.friends.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all }),
        queryClient.invalidateQueries({ queryKey: ['notifications', 'full-page'] }),
      ]);
      setSuccessMsg(
        decision === 'accept'
          ? (ar ? 'تم قبول طلب الصداقة! أصبحتما صديقين الآن.' : 'Friend request accepted!')
          : (ar ? 'تم تجاهل طلب الصداقة.' : 'Friend request removed.'),
      );
    } catch (err) {
      handleApiError(err);
      throw err;
    }
  };

  const onToggleNotifPref = async (key: keyof NotificationPreferences, value: boolean) => {
    if (!accessToken) return;
    await updateNotifPrefMutation.mutateAsync({ key, value }).catch(() => undefined);
  };

  // --- Security & Admin Actions ---

  const onLogout = async (allSessions: boolean) => {
    clearFeedback();
    if (!accessToken) return;
    setBusy(true);
    try {
      await apiRequest('/auth/logout', { method: 'POST', token: accessToken, body: { allSessions }, lang });
      clearSessionState();
      setSuccessMsg(ar ? 'تم تسجيل الخروج بنجاح.' : 'Signed out successfully.');
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const onRotateRefreshToken = async () => {
    clearFeedback();
    if (!refreshToken) return;
    setBusy(true);
    try {
      const next = await authSession.rotateTokens(lang);
      await loadMemberData(next.accessToken);
      setSuccessMsg(ar ? 'تم تدوير رمز التحديث وإبطال الرمز السابق.' : 'Refresh token rotated cleanly.');
    } catch (err) {
      if (err instanceof AuthSessionError) {
        handleApiError(
          new YamnaApiError(err.status, {
            code: err.code,
            message: err.message,
            messageAr: err.messageAr,
          }),
        );
      } else {
        handleApiError(err);
      }
    } finally {
      setBusy(false);
    }
  };

  const onRevokeSession = async (sessionId: string) => {
    clearFeedback();
    if (!accessToken) return;
    setBusy(true);
    try {
      await apiRequest(`/auth/sessions/${sessionId}`, { method: 'DELETE', token: accessToken, lang });
      await loadMemberData(accessToken);
      setSuccessMsg(ar ? 'تم إبطال الجلسة.' : 'Session revoked.');
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const onSetup2fa = async () => {
    clearFeedback();
    if (!accessToken) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ manualKey: string; otpauthUrl: string }>('/auth/2fa/setup', {
        method: 'POST',
        token: accessToken,
        lang,
      });
      setSetup2faData(res.data);
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const onEnable2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!accessToken) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ enabled: boolean; recoveryCodes: string[] }>('/auth/2fa/enable', {
        method: 'POST',
        token: accessToken,
        body: { totpCode: enable2faCode },
        lang,
      });
      setRecoveryCodes(res.data.recoveryCodes);
      setSetup2faData(null);
      setEnable2faCode('');
      await loadMemberData(accessToken);
      setSuccessMsg(ar ? 'تم تفعيل المصادقة الثنائية! احفظ رموز الاسترداد.' : '2FA enabled! Save recovery codes.');
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const onDisable2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!accessToken) return;
    setBusy(true);
    try {
      await apiRequest('/auth/2fa/disable', {
        method: 'POST',
        token: accessToken,
        body: { currentPassword: disable2faPass, totpCode: disable2faCode },
        lang,
      });
      setDisable2faPass('');
      setDisable2faCode('');
      setRecoveryCodes(null);
      await loadMemberData(accessToken);
      setSuccessMsg(ar ? 'تم تعطيل المصادقة الثنائية.' : '2FA disabled.');
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const onChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!accessToken) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ accessToken: string; refreshToken: string }>('/auth/password/change', {
        method: 'POST',
        token: accessToken,
        body: { currentPassword: curPass, newPassword: newPass },
        lang,
      });
      saveTokens(res.data.accessToken, res.data.refreshToken);
      setCurPass('');
      setNewPass('');
      await loadMemberData(res.data.accessToken);
      setSuccessMsg(ar ? 'تم تحديث كلمة المرور وإبطال الجلسات الأخرى.' : 'Password updated.');
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const onDeactivate = async () => {
    clearFeedback();
    if (!accessToken) return;
    setBusy(true);
    try {
      await apiRequest('/users/me/deactivate', {
        method: 'POST',
        token: accessToken,
        body: { currentPassword: lifecyclePass },
        lang,
      });
      clearSessionState('deactivated');
      setSuccessMsg(ar ? 'تم تعطيل الحساب مؤقتًا.' : 'Account deactivated.');
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const onScheduleDelete = async () => {
    clearFeedback();
    if (!accessToken) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ scheduledFor: string }>('/users/me/delete-request', {
        method: 'POST',
        token: accessToken,
        body: { currentPassword: lifecyclePass },
        lang,
      });
      await loadMemberData(accessToken);
      setSuccessMsg(
        ar
          ? `تمت جدولة الحذف النهائي بتاريخ ${new Date(res.data.scheduledFor).toLocaleDateString('ar-YE')}.`
          : `Permanent deletion scheduled for ${new Date(res.data.scheduledFor).toLocaleDateString()}.`,
      );
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const onCancelDelete = async () => {
    clearFeedback();
    if (!accessToken) return;
    setBusy(true);
    try {
      await apiRequest('/users/me/delete-cancel', { method: 'POST', token: accessToken, lang });
      await loadMemberData(accessToken);
      setSuccessMsg(ar ? 'تم إلغاء طلب الحذف المجدول.' : 'Scheduled deletion cancelled.');
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const onAssignRole = async (targetUserId: string) => {
    clearFeedback();
    if (!accessToken) return;
    const roleCode = selectedRoleByUser[targetUserId] || 'MODERATOR';
    setBusy(true);
    try {
      await apiRequest(`/admin/users/${targetUserId}/roles`, {
        method: 'POST',
        token: accessToken,
        body: { roleCode, ...(roleReason.trim().length >= 3 ? { reason: roleReason.trim() } : {}) },
        lang,
      });
      await loadAdminData(accessToken, adminSearch, auditFilterAction);
      setSuccessMsg(ar ? `تم إسناد الدور ${roleCode} وتوثيقه.` : `Assigned ${roleCode}.`);
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const onRevokeRole = async (targetUserId: string, roleCode: string) => {
    clearFeedback();
    if (!accessToken) return;
    setBusy(true);
    try {
      await apiRequest(
        `/admin/users/${targetUserId}/roles/${roleCode}${roleReason.trim() ? `?reason=${encodeURIComponent(roleReason.trim())}` : ''}`,
        { method: 'DELETE', token: accessToken, lang },
      );
      await loadAdminData(accessToken, adminSearch, auditFilterAction);
      setSuccessMsg(ar ? `تم سحب الدور ${roleCode}.` : `Revoked ${roleCode}.`);
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const onAnonymizeUser = async (targetUserId: string) => {
    clearFeedback();
    if (!accessToken) return;
    setBusy(true);
    try {
      await apiRequest(`/admin/users/${targetUserId}/execute-anonymization`, {
        method: 'POST',
        token: accessToken,
        lang,
      });
      await loadAdminData(accessToken, adminSearch, auditFilterAction);
      setSuccessMsg(ar ? 'تمت إزالة الهوية مع الإبقاء على سجل التدقيق.' : 'Account anonymized.');
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const onLoadMoreAudit = async () => {
    if (!accessToken || !auditCursor) return;
    setBusy(true);
    try {
      const aRes = await apiRequest<AuditLogItem[]>(
        `/admin/audit-logs?limit=15&cursor=${encodeURIComponent(auditCursor)}${auditFilterAction ? `&actionCode=${encodeURIComponent(auditFilterAction)}` : ''}`,
        { token: accessToken, lang },
      );
      setAuditLogs((prev) => [...prev, ...aRes.data]);
      setAuditCursor(aRes.meta.cursor ?? null);
      setAuditHasMore(Boolean(aRes.meta.hasMore));
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const hasAdminAccess = Boolean(
    user &&
    (user.permissions.includes('moderation:reports:read') ||
      user.permissions.includes('users:manage') ||
      user.permissions.includes('audit:logs:read') ||
      user.permissions.includes('roles:assign:moderator') ||
      user.permissions.includes('roles:assign:admin')),
  );

  const pushRouteUrl = (targetUrl: string) => {
    if (typeof window === 'undefined') return;
    const current = `${window.location.pathname}${window.location.search}`;
    if (current !== targetUrl) {
      window.history.pushState({ url: targetUrl }, '', targetUrl);
    }
  };

  const selectMemberTab = (tab: AppNavTab) => {
    clearFeedback();
    setOpenPopover(null);
    setMobileSearchOpen(false);
    setMobileMenuOpen(false);
    if (tab === 'social' && user) {
      setInspectedUsername(user.username);
      setProfileDefaultTab('friends');
    }
    if (tab !== 'messages') {
      setMessagesSidebarOverride(null);
    }
    if (tab === 'groups') {
      setActiveGroupId(null);
    }
    setMemberTab(tab);
    const targetUrl =
      tab === 'messages'
        ? tabToHref('messages', { peerId: activeChatPeer?.id ?? initialChatPeerId })
        : tab === 'explore'
          ? tabToHref('explore', { query: exploreQuery })
          : tabToHref(tab);
    pushRouteUrl(targetUrl);
  };

  const handleSelectGroupId = (groupId: string | null) => {
    setActiveGroupId(groupId);
    pushRouteUrl(tabToHref('groups', { groupId }));
  };

  const openProfile = (username: string) => {
    clearFeedback();
    setOpenPopover(null);
    setMobileSearchOpen(false);
    setMobileMenuOpen(false);
    setMessagesSidebarOverride(null);
    setInspectedUsername(username);
    setProfileDefaultTab('posts');
    setMemberTab('social');
    pushRouteUrl(profileHref(username));
  };

  const handleActiveChatPeerChange = useCallback((peer: PeerMini | null) => {
    setActiveChatPeer(peer);
    if (!peer) {
      setInitialChatPeerId(null);
    }
    if (typeof window !== 'undefined' && window.location.pathname.startsWith('/messages')) {
      const nextUrl = peer?.id ? `/messages/${peer.id}` : '/messages';
      if (window.location.pathname !== nextUrl) {
        window.history.replaceState(null, '', nextUrl);
      }
    }
  }, []);

  const openChatWith = (peer: PeerMini, folder: InboxFilterTab = 'all') => {
    setInitialMessagesFolder(folder);
    setInitialChatPeerId(peer.id);
    setActiveChatPeer(peer);
    setMiniChatPeer(null);
    setMemberTab('messages');
    pushRouteUrl(tabToHref('messages', { peerId: peer.id }));
  };

  const openQuickChat = (peer: PeerMini) => {
    if (typeof window !== 'undefined' && window.innerWidth >= 1024 && memberTab !== 'messages') {
      setMiniChatPeer(peer);
      setMiniChatMinimized(false);
      return;
    }
    openChatWith(peer);
  };

  const onClickNotification = (n: NotificationItem) => {
    if (!n.readAt) {
      void onMarkNotificationRead(n.id);
    }
    setOpenPopover(null);
    const canonical = normalizeNotificationType(n.notificationType);
    if (canonical === NOTIFICATION_TYPES.DIRECT_MESSAGE_RECEIVED) {
      const isRequest = Boolean(n.payload?.isRequest);
      const payloadPeerId =
        typeof n.payload?.peerUserId === 'string' && /^\d{1,19}$/.test(n.payload.peerUserId)
          ? n.payload.peerUserId
          : null;
      const peerId = payloadPeerId ?? n.actor?.id ?? null;
      setInitialMessagesFolder(isRequest ? 'requests' : 'all');
      if (n.actor && peerId) {
        openChatWith(
          {
            id: peerId,
            username: n.actor.username,
            fullName: n.actor.fullName,
            avatarMediaId: null,
          },
          isRequest ? 'requests' : 'all',
        );
      } else if (peerId) {
        setInitialChatPeerId(peerId);
        selectMemberTab('messages');
        if (typeof window !== 'undefined') {
          window.history.replaceState(null, '', `/messages/${peerId}`);
        }
      } else {
        selectMemberTab('messages');
      }
      return;
    }
    if (
      canonical === NOTIFICATION_TYPES.FRIEND_REQUEST ||
      canonical === NOTIFICATION_TYPES.FRIEND_ACCEPTED
    ) {
      selectMemberTab('social');
      return;
    }
    if (
      canonical === NOTIFICATION_TYPES.REEL_LIKED ||
      canonical === NOTIFICATION_TYPES.REEL_COMMENTED
    ) {
      const reelId = typeof n.payload?.reelId === 'string' ? n.payload.reelId : null;
      openReelById(reelId);
      return;
    }
    if (canonical === NOTIFICATION_TYPES.GROUP_JOIN_APPROVED) {
      selectMemberTab('groups');
      return;
    }
    if (
      canonical === NOTIFICATION_TYPES.COMMENT ||
      canonical === NOTIFICATION_TYPES.COMMENT_REPLY ||
      canonical === NOTIFICATION_TYPES.POST_REACTION
    ) {
      selectMemberTab('feed');
    }
  };

  const openReelById = (reelId?: string | null) => {
    setInitialReelId(reelId ?? null);
    clearFeedback();
    setOpenPopover(null);
    setMobileSearchOpen(false);
    setMobileMenuOpen(false);
    setMessagesSidebarOverride(null);
    setMemberTab('reels');
    pushRouteUrl(tabToHref('reels', { reelId: reelId ?? null }));
  };

  const searchTopic = (query: string) => {
    setTopSearchInput(query);
    setExploreQuery(query);
    clearFeedback();
    setOpenPopover(null);
    setMobileSearchOpen(false);
    setMobileMenuOpen(false);
    setMessagesSidebarOverride(null);
    setMemberTab('explore');
    pushRouteUrl(tabToHref('explore', { query }));
  };

  const toggleNotificationsPopover = () => {
    setMobileSearchOpen(false);
    setMobileMenuOpen(false);
    const next = openPopover === 'notifications' ? null : 'notifications';
    setOpenPopover(next);
    if (next === 'notifications' && accessToken) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });
    }
  };

  const onSubmitTopSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!topSearchInput.trim()) return;
    setExploreQuery(topSearchInput.trim());
    setMobileSearchOpen(false);
    selectMemberTab('explore');
  };

  return (
    <ReportProvider
      token={accessToken}
      lang={lang}
      currentUserId={user?.id ?? null}
      onFeedback={setFeedback}
    >
    <div className="yamna-shell">
      {/* =====================================================================
       * EXACT home.jpg STICKY TOP HEADER BAR
       * ===================================================================== */}
      <header className="topbar">
        <div className="topbar-inner hm-topbar-inner">
          {/* START ZONE (Right in RTL): Drawer/Sidebar Reopen + "يمنا" Wordmark + Desktop Search Pill */}
          <div className="ym-topbar-start">
            {user && (
              <>
                {/* Mobile & Tablet (< 1024px) Slide-In Drawer Trigger */}
                <button
                  type="button"
                  className={`fb-circle-btn ym-drawer-trigger-btn ${mobileMenuOpen ? 'active' : ''}`}
                  data-mobile-drawer-open="true"
                  aria-label={ar ? 'فتح القائمة الجانبية' : 'Open Navigation Menu'}
                  aria-expanded={mobileMenuOpen}
                  onClick={() => {
                    setOpenPopover(null);
                    setMobileSearchOpen(false);
                    setMobileMenuOpen((v) => !v);
                  }}
                >
                  <MenuIcon size={19} />
                </button>

                {/* Desktop (>= 1024px) Reopen Sidebar Control (Only when Sidebar is Hidden) */}
                {effectiveSidebarState === 'hidden' && (
                  <button
                    type="button"
                    className="fb-circle-btn ym-sidebar-reopen-btn"
                    data-sidebar-reopen="true"
                    title={ar ? 'إظهار القائمة الجانبية' : 'Show Sidebar'}
                    aria-label={ar ? 'إظهار القائمة الجانبية' : 'Show Sidebar'}
                    onClick={() => setAndPersistSidebarState(memberTab === 'messages' ? 'compact' : 'expanded')}
                  >
                    <PanelExpandIcon size={18} />
                  </button>
                )}
              </>
            )}

            <a
              href="/"
              className="brand-group"
              style={{ border: 0, background: 'transparent', padding: 0, cursor: 'pointer', textAlign: 'start', textDecoration: 'none' }}
              onClick={(e) => {
                if (!user) return;
                if (!isPlainLeftClick(e)) return;
                e.preventDefault();
                selectMemberTab('feed');
              }}
            >
              <YamnaWordmark ar={ar} showSubtitle />
            </a>

            {user && (
              <form className="fb-search-box hm-search-pill" onSubmit={onSubmitTopSearch}>
                <span className="hm-search-icon-start" aria-hidden="true">
                  <SearchIcon size={16} />
                </span>
                <input
                  className="fb-search-input hm-search-input"
                  type="search"
                  dir={topSearchInput ? 'auto' : undefined}
                  placeholder={ar ? 'بحث في يمنا' : 'Search YAMNA'}
                  value={topSearchInput}
                  onChange={(e) => setTopSearchInput(e.target.value)}
                />
              </form>
            )}
          </div>

          {/* CENTER ZONE (Desktop/Tablet): Facebook Comet 5 Wide Icon Navigation Tabs */}
          {user ? (
            <nav className="topbar-nav hm-top-tabs" aria-label={ar ? 'التنقل الرئيسي' : 'Primary Navigation'}>
              <a
                href={tabToHref('feed')}
                className={`hm-top-tab ${memberTab === 'feed' ? 'active' : ''}`}
                aria-current={memberTab === 'feed' ? 'page' : undefined}
                aria-label={ar ? 'الرئيسية' : 'Home'}
                title={ar ? 'الرئيسية' : 'Home'}
                onClick={(e) => {
                  if (!isPlainLeftClick(e)) return;
                  e.preventDefault();
                  selectMemberTab('feed');
                }}
              >
                {memberTab === 'feed' ? <HomeFilledIcon size={24} /> : <HomeIcon size={24} />}
                <span className="hm-top-tab-label">{ar ? 'الرئيسية' : 'Home'}</span>
              </a>

              <a
                href={tabToHref('social')}
                className={`hm-top-tab ${memberTab === 'social' ? 'active' : ''}`}
                aria-current={memberTab === 'social' ? 'page' : undefined}
                aria-label={ar ? 'الأصدقاء' : 'Friends'}
                title={ar ? 'الأصدقاء' : 'Friends'}
                onClick={(e) => {
                  if (!isPlainLeftClick(e)) return;
                  e.preventDefault();
                  selectMemberTab('social');
                }}
              >
                <span className="hm-tab-icon-wrap">
                  <UsersIcon size={24} />
                  {incomingFriendCount > 0 && <span className="hm-tab-badge">{incomingFriendCount}</span>}
                </span>
                <span className="hm-top-tab-label">{ar ? 'الأصدقاء' : 'Friends'}</span>
              </a>

              <a
                href={tabToHref('reels')}
                className={`hm-top-tab ${memberTab === 'reels' ? 'active' : ''}`}
                aria-current={memberTab === 'reels' ? 'page' : undefined}
                aria-label={ar ? 'الريلز والفيديو' : 'Reels & Video'}
                title={ar ? 'الريلز' : 'Reels'}
                onClick={(e) => {
                  if (!isPlainLeftClick(e)) return;
                  e.preventDefault();
                  openReelById(null);
                }}
              >
                <ReelsIcon size={24} filled={memberTab === 'reels'} />
                <span className="hm-top-tab-label">{ar ? 'الريلز' : 'Reels'}</span>
              </a>

              <a
                href={tabToHref('groups')}
                className={`hm-top-tab ${memberTab === 'groups' ? 'active' : ''}`}
                aria-current={memberTab === 'groups' ? 'page' : undefined}
                aria-label={ar ? 'المجموعات' : 'Groups'}
                title={ar ? 'المجموعات' : 'Groups'}
                onClick={(e) => {
                  if (!isPlainLeftClick(e)) return;
                  e.preventDefault();
                  selectMemberTab('groups');
                }}
              >
                <GroupsIcon size={24} />
                <span className="hm-top-tab-label">{ar ? 'المجموعات' : 'Groups'}</span>
              </a>

              <a
                href={tabToHref('explore')}
                className={`hm-top-tab ${memberTab === 'explore' ? 'active' : ''}`}
                aria-current={memberTab === 'explore' ? 'page' : undefined}
                aria-label={ar ? 'استكشاف' : 'Explore'}
                title={ar ? 'استكشاف' : 'Explore'}
                onClick={(e) => {
                  if (!isPlainLeftClick(e)) return;
                  e.preventDefault();
                  selectMemberTab('explore');
                }}
              >
                <CompassIcon size={24} />
                <span className="hm-top-tab-label">{ar ? 'استكشاف' : 'Explore'}</span>
              </a>
            </nav>
          ) : (
            <div />
          )}

          {/* END ZONE (Left in RTL): Facebook Comet 4 Circular Utility Controls (9-Dot Menu, Messenger, Notifications, Avatar) */}
          <div className="topbar-actions">
            {!user ? (
              <>
                <span className="status-dot-pill" title={dbDriver ? `PostgreSQL (${dbDriver})` : 'API Status'}>
                  <span className={`status-dot ${apiHealthy ? 'online' : 'offline'}`} />
                  <span>{apiHealthy ? (ar ? 'متصل' : 'Online') : ar ? 'غير متصل' : 'Offline'}</span>
                </span>
                <button type="button" className="icon-pill-btn" onClick={toggleLanguage}>
                  <GlobeIcon size={15} />
                  <span>{t.langToggle}</span>
                </button>
              </>
            ) : (
              <>
                {/* Adaptive Search Button (Phones & Tablets < 1024px) */}
                <button
                  type="button"
                  className={`fb-circle-btn ym-compact-search-btn ${mobileSearchOpen ? 'active' : ''}`}
                  aria-label={t.searchPlaceholder}
                  onClick={() => {
                    setOpenPopover(null);
                    setMobileSearchOpen((v) => !v);
                  }}
                >
                  <SearchIcon size={18} />
                </button>

                {/* 1. Facebook Comet 9-Dot App & Create Menu Popover */}
                <div className="fb-popover-anchor ym-desktop-only-anchor">
                  <button
                    type="button"
                    className={`fb-circle-btn ${openPopover === 'menu' ? 'active' : ''}`}
                    data-fb-menu-btn="true"
                    aria-label={ar ? 'القائمة' : 'Menu'}
                    aria-expanded={openPopover === 'menu'}
                    title={ar ? 'القائمة' : 'Menu'}
                    onClick={() => {
                      setMobileSearchOpen(false);
                      setOpenPopover((p) => (p === 'menu' ? null : 'menu'));
                    }}
                  >
                    <AppMenuGridIcon size={19} />
                  </button>

                  {openPopover === 'menu' && (
                    <TopbarMenuPopover
                      lang={lang}
                      onClose={() => setOpenPopover(null)}
                      onNavigateTab={selectMemberTab}
                      onOpenCreatePost={openCreatePost}
                      onOpenCreateStory={openCreateStory}
                      onOpenReels={() => openReelById(null)}
                    />
                  )}
                </div>

                {/* 2. Messenger Circular Utility */}
                <a
                  href={tabToHref('messages')}
                  className={`fb-circle-btn ${memberTab === 'messages' ? 'active' : ''}`}
                  aria-label={ar ? 'الرسائل' : 'Messages'}
                  aria-current={memberTab === 'messages' ? 'page' : undefined}
                  title={ar ? 'الرسائل' : 'Messages'}
                  onClick={(e) => {
                    if (!isPlainLeftClick(e)) return;
                    e.preventDefault();
                    selectMemberTab('messages');
                  }}
                >
                  <MessageCircleIcon size={19} />
                  {unreadMessagesCount > 0 && <span className="fb-badge-count">{unreadMessagesCount}</span>}
                </a>

                {/* 3. Notifications Bell + Popover */}
                <button
                  type="button"
                  className={`fb-circle-btn ${openPopover === 'notifications' ? 'active' : ''}`}
                  aria-label={t.navNotifications}
                  aria-expanded={openPopover === 'notifications'}
                  title={t.navNotifications}
                  onClick={toggleNotificationsPopover}
                >
                  <BellIcon size={19} />
                  {unreadCount > 0 && <span className="fb-badge-count">{unreadCount > 9 ? '9+' : unreadCount}</span>}
                </button>

                {/* Notifications Popover Anchor (Serves Both Desktop Bell & Mobile Sheet!) */}
                <div className="fb-popover-anchor">
                  {openPopover === 'notifications' && accessToken && (
                    <NotificationsPopover
                      lang={lang}
                      token={accessToken}
                      notifications={notifications}
                      unreadCount={unreadCount}
                      prefs={notifPrefs}
                      busy={busy}
                      onClose={() => setOpenPopover(null)}
                      onOpenFullPage={() => selectMemberTab('notifications')}
                      onOpenNotification={onClickNotification}
                      onMarkRead={onMarkNotificationRead}
                      onMarkUnread={onMarkNotificationUnread}
                      onMarkAllRead={onMarkAllNotificationsRead}
                      onDeleteNotification={onDeleteNotification}
                      onRespondFriendRequest={onRespondFriendRequestFromNotif}
                      onTogglePref={onToggleNotifPref}
                      onInspectProfile={openProfile}
                    />
                  )}
                </div>

                {/* 4. Facebook Comet Clean Circular Avatar Trigger + Mini Corner Chevron Badge */}
                <div className="fb-popover-anchor">
                  <button
                    type="button"
                    className={`fb-avatar-menu-trigger ${openPopover === 'account' ? 'active' : ''}`}
                    onClick={() => {
                      setMobileSearchOpen(false);
                      setOpenPopover(openPopover === 'account' ? null : 'account');
                    }}
                    aria-label={ar ? 'الحساب' : 'Account'}
                    title={user.fullName}
                  >
                    <Avatar
                      name={user.fullName}
                      mediaId={user.avatarMediaId}
                      token={accessToken}
                      size="md"
                      goldRing={user.roles.length > 0}
                    />
                    <span className="fb-avatar-chevron-badge" aria-hidden="true">
                      <ChevronDownIcon size={11} />
                    </span>
                  </button>

                  {openPopover === 'account' && (
                    <div className="fb-popover">
                      <a
                        href={profileHref(user.username)}
                        className="rail-link"
                        style={{ marginBottom: '0.35rem' }}
                        onClick={(e) => {
                          if (!isPlainLeftClick(e)) return;
                          e.preventDefault();
                          openProfile(user.username);
                        }}
                      >
                        <Avatar
                          name={user.fullName}
                          mediaId={user.avatarMediaId}
                          token={accessToken}
                          size="md"
                          goldRing={user.roles.length > 0}
                          online={selfOnlineVisible}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div className="post-author-name" dir="auto">{user.fullName}</div>
                          <div className="mono" style={{ color: 'var(--yamna-text-secondary)', fontSize: '0.76rem' }}>
                            @{user.username}
                          </div>
                          <div className="ym-account-presence-line">
                            <span
                              className={`ym-presence-dot ${!isBrowserOnline
                                ? 'offline'
                                : selfOnlineVisible
                                  ? 'online'
                                  : isSelfOnline
                                    ? 'hidden-status'
                                    : 'connecting'
                                }`}
                            />
                            <span>
                              {!isBrowserOnline
                                ? ar
                                  ? 'غير متصل بالإنترنت'
                                  : 'Offline'
                                : realtimeStatus !== 'connected'
                                  ? ar
                                    ? 'جارٍ الاتصال...'
                                    : 'Connecting...'
                                  : showOnlinePresence
                                    ? ar
                                      ? 'متصل الآن'
                                      : 'Online now'
                                    : ar
                                      ? 'الظهور مخفي'
                                      : 'Status hidden'}
                            </span>
                          </div>
                        </div>
                      </a>

                      <button
                        type="button"
                        className="hm-darkmode-row"
                        style={{ marginBottom: '0.35rem' }}
                        role="switch"
                        aria-checked={showOnlinePresence}
                        disabled={toggleOnlinePresenceMutation.isPending}
                        onClick={() => toggleOnlinePresenceMutation.mutate(!showOnlinePresence)}
                      >
                        <span className="row-inline" style={{ gap: '0.45rem' }}>
                          <span className={`ym-presence-dot ${selfOnlineVisible ? 'online' : 'hidden-status'}`} />
                          <span>{ar ? 'حالة متصل الآن' : 'Active Status'}</span>
                        </span>
                        <span className={`hm-switch ${showOnlinePresence ? 'on' : ''}`}>
                          <span className="hm-switch-knob" />
                        </span>
                      </button>

                      <hr className="divider" style={{ marginBlock: '0.45rem' }} />

                      <a
                        href={tabToHref('saved')}
                        className="rail-link"
                        onClick={(e) => {
                          if (!isPlainLeftClick(e)) return;
                          e.preventDefault();
                          selectMemberTab('saved');
                        }}
                      >
                        <BookmarkIcon size={17} />
                        <span>{ar ? 'المحفوظات' : 'Saved Items'}</span>
                      </a>

                      <SupportInboxMenuItem ar={ar} onAfterClick={() => setOpenPopover(null)} />

                      <a
                        href={tabToHref('security')}
                        className="rail-link"
                        onClick={(e) => {
                          if (!isPlainLeftClick(e)) return;
                          e.preventDefault();
                          selectMemberTab('security');
                        }}
                      >
                        <ShieldIcon size={17} />
                        <span>{t.navSecurity}</span>
                      </a>

                      {hasAdminAccess && (
                        <a
                          href={tabToHref('admin')}
                          className="rail-link"
                          onClick={(e) => {
                            if (!isPlainLeftClick(e)) return;
                            e.preventDefault();
                            selectMemberTab('admin');
                          }}
                        >
                          <AdminIcon size={17} />
                          <span>{t.navAdmin}</span>
                        </a>
                      )}

                      <button type="button" className="rail-link" onClick={toggleDarkMode}>
                        <MoonIcon size={17} />
                        <span>{darkMode ? (ar ? 'الوضع النهاري' : 'Light Mode') : ar ? 'الوضع الداكن' : 'Dark Mode'}</span>
                      </button>

                      <button
                        type="button"
                        className="rail-link"
                        onClick={() => {
                          setOpenPopover(null);
                          void toggleLanguage();
                        }}
                      >
                        <GlobeIcon size={17} />
                        <span>
                          {ar ? 'اللغة: ' : 'Language: '}
                          {t.langToggle}
                        </span>
                      </button>

                      <hr className="divider" style={{ marginBlock: '0.45rem' }} />

                      <button
                        type="button"
                        className="rail-link"
                        style={{ color: 'var(--yamna-primary)' }}
                        disabled={busy}
                        onClick={() => void onLogout(false)}
                      >
                        <LogOutIcon size={17} />
                        <span>{t.logout}</span>
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Mobile-First Slide-Down Search Drawer (Phones < 768px) */}
        {user && mobileSearchOpen && (
          <div className="mobile-search-drawer">
            <form className="fb-search-box" onSubmit={onSubmitTopSearch}>
              <input
                className="fb-search-input hm-search-input"
                type="search"
                autoFocus
                placeholder={ar ? 'ابحث في يمنا...' : 'Search YAMNA...'}
                value={topSearchInput}
                onChange={(e) => setTopSearchInput(e.target.value)}
              />
              <span className="hm-search-icon-end">
                <SearchIcon size={16} />
              </span>
            </form>
          </div>
        )}
      </header>

      {/* Tap-to-Close Backdrop for Open Popovers */}
      {openPopover && (
        <div className="fb-popover-backdrop" aria-hidden="true" onClick={() => setOpenPopover(null)} />
      )}

      {/* Floating Accessible Toast Feedback */}
      {(errorMsg || successMsg) && (
        <div className="ds-toast-container">
          {errorMsg && <ToastBanner type="error" message={errorMsg} onDismiss={() => setErrorMsg(null)} />}
          {successMsg && <ToastBanner type="success" message={successMsg} onDismiss={() => setSuccessMsg(null)} />}
        </div>
      )}

      {/* =====================================================================
       * MAIN VIEWPORT — UNIFIED GLOBAL RESPONSIVE APP SHELL
       * ===================================================================== */}
      <main
        className={`main-wrap ${user && memberTab === 'reels' ? 'is-reels-mode' : ''} ${user && memberTab === 'messages' ? 'is-messages-mode' : ''
          }`}
      >
        {devHints && (
          <div className="alert alert-warn">
            <strong>{t.devHintNotice}</strong>
            <div className="mono" style={{ marginTop: '0.4rem' }}>
              {Object.entries(devHints).map(([k, v]) => (
                <div key={k}>
                  {k}: <strong>{v}</strong>
                </div>
              ))}
            </div>
          </div>
        )}

        {!user ? (
          <FacebookAuthShell
            lang={lang}
            onAuthenticated={handleAuthenticated}
            onFeedback={setFeedback}
            onDevHints={setDevHints}
          />
        ) : (
          <div className={`ym-app-shell sidebar-${effectiveSidebarState}`}>
            <AppSidebar
              lang={lang}
              token={accessToken ?? ''}
              activeTab={memberTab}
              sidebarState={effectiveSidebarState}
              mobileOpen={mobileMenuOpen}
              darkMode={darkMode}
              hasAdminAccess={hasAdminAccess}
              unreadMessagesCount={unreadMessagesCount}
              unreadNotificationsCount={unreadCount}
              selfOnline={selfOnlineVisible}
              currentUser={user}
              onSetSidebarState={setAndPersistSidebarState}
              onCloseMobile={() => setMobileMenuOpen(false)}
              onNavigateTab={selectMemberTab}
              onSelectGroupId={(gid) => {
                handleSelectGroupId(gid);
                selectMemberTab('groups');
              }}
              onInspectOwnProfile={() => openProfile(user.username)}
              onOpenNotifications={toggleNotificationsPopover}
              onOpenCreateStory={openCreateStory}
              onToggleDarkMode={toggleDarkMode}
              onToggleLanguage={() => void toggleLanguage()}
              onLogout={() => void onLogout(false)}
            />

            <div className="ym-page-stage">
              {(memberTab === 'feed' || memberTab === 'media') && accessToken && (
                <FeedContentPanel
                  lang={lang}
                  token={accessToken}
                  feedMode={memberTab === 'media' ? 'media' : 'all'}
                  storyCreatorSignal={storyCreatorSignal}
                  postCreatorSignal={postCreatorSignal}
                  currentUser={user}
                  onNavigateTab={selectMemberTab}
                  onSearchTopic={searchTopic}
                  onOpenChatWith={openQuickChat}
                  onInspectProfile={openProfile}
                  onOpenReel={openReelById}
                  onFeedback={setFeedback}
                />
              )}

              {memberTab === 'reels' && accessToken && (
                <ReelsWorkspace
                  lang={lang}
                  token={accessToken}
                  initialReelId={initialReelId}
                  currentUser={user}
                  onInspectProfile={openProfile}
                  onFeedback={setFeedback}
                />
              )}

              {memberTab === 'social' && accessToken && (
                <ProfileWorkspace
                  lang={lang}
                  token={accessToken}
                  initialUsername={inspectedUsername}
                  defaultTab={profileDefaultTab}
                  currentUser={user}
                  onUserUpdated={() => loadMemberData(accessToken)}
                  onNavigateProfile={openProfile}
                  onOpenCreateStory={openCreateStory}
                  onOpenChatWith={openQuickChat}
                  onOpenReel={openReelById}
                  onFeedback={setFeedback}
                />
              )}

              {memberTab === 'groups' && accessToken && (
                <GroupsWorkspace
                  lang={lang}
                  token={accessToken}
                  currentUser={user}
                  initialGroupId={activeGroupId}
                  onSelectGroupId={handleSelectGroupId}
                  onInspectProfile={openProfile}
                  onFeedback={setFeedback}
                />
              )}

              {memberTab === 'pages' && accessToken && (
                <CommunitiesPanel mode="pages" lang={lang} token={accessToken} currentUserId={user.id} onFeedback={setFeedback} />
              )}

              {(memberTab === 'events' || memberTab === 'occasions') && accessToken && (
                <EventsPanel
                  lang={lang}
                  token={accessToken}
                  categoryFilter={memberTab === 'occasions' ? 'occasion' : 'all'}
                  onFeedback={setFeedback}
                />
              )}

              {memberTab === 'messages' && accessToken && (
                <MessagesPanel
                  lang={lang}
                  token={accessToken}
                  currentUserId={user.id}
                  initialPeer={activeChatPeer}
                  initialPeerId={initialChatPeerId}
                  initialFolder={initialMessagesFolder}
                  onActivePeerChange={handleActiveChatPeerChange}
                  onMobileChatOpenChange={setMobileChatOpen}
                  onInspectProfile={openProfile}
                  onFeedback={setFeedback}
                />
              )}

              {memberTab === 'notifications' && accessToken && (
                <NotificationsWorkspace
                  lang={lang}
                  token={accessToken}
                  unreadCount={unreadCount}
                  prefs={notifPrefs}
                  busy={busy}
                  onOpenNotification={onClickNotification}
                  onMarkRead={onMarkNotificationRead}
                  onMarkUnread={onMarkNotificationUnread}
                  onMarkAllRead={onMarkAllNotificationsRead}
                  onDeleteNotification={onDeleteNotification}
                  onRespondFriendRequest={onRespondFriendRequestFromNotif}
                  onTogglePref={onToggleNotifPref}
                  onInspectProfile={openProfile}
                />
              )}

              {memberTab === 'saved' && accessToken && (
                <SavedPostsPanel
                  lang={lang}
                  token={accessToken}
                  onInspectProfile={openProfile}
                  onFeedback={setFeedback}
                />
              )}

              {memberTab === 'explore' && accessToken && (
                <DiscoveryPanel
                  lang={lang}
                  token={accessToken}
                  initialQuery={exploreQuery}
                  onNavigateTab={selectMemberTab}
                  onInspectProfile={openProfile}
                  onFeedback={setFeedback}
                />
              )}

              {memberTab === 'security' && (
                <div className="stack">
                  <PageHeader
                    icon={<ShieldIcon size={20} />}
                    title={ar ? 'الأمان والخصوصية والجلسات' : 'Account Security & Sessions'}
                    subtitle={
                      ar
                        ? 'تحكم في الجلسات النشطة، المصادقة الثنائية (2FA)، وتغيير كلمة المرور.'
                        : 'Manage active sessions, two-factor authentication (2FA), and account security.'
                    }
                  />
                  <div className="grid-2">
                    <section className="card">
                      <h2>{t.accountSummary}</h2>
                      <p>
                        <strong>{t.status}:</strong> <span className="badge badge-ok">{user.accountStatus}</span>
                      </p>
                      <p>
                        <strong>{t.email}:</strong> {user.email ?? '—'}{' '}
                        <span className={`badge ${user.emailVerifiedAt ? 'badge-ok' : ''}`}>
                          {user.emailVerifiedAt ? t.emailVerified : t.notVerified}
                        </span>
                      </p>
                      <p>
                        <strong>{t.phoneOptional}:</strong> <span className="mono">{user.phoneE164 ?? '—'}</span>{' '}
                        <span className={`badge ${user.phoneVerifiedAt ? 'badge-ok' : ''}`}>
                          {user.phoneVerifiedAt ? t.phoneVerified : t.notVerified}
                        </span>
                      </p>
                      <div>
                        <strong>{t.rolesLabel}:</strong>{' '}
                        {user.roles.length === 0 ? (
                          <span className="badge">{t.noRoles}</span>
                        ) : (
                          user.roles.map((r) => (
                            <span key={r} className="badge badge-role">
                              {r}
                            </span>
                          ))
                        )}
                      </div>
                    </section>

                    <section className="card">
                      <h2>{t.sessionsTitle}</h2>
                      <div className="row-inline" style={{ marginBottom: '0.8rem' }}>
                        <button type="button" className="btn btn-primary" onClick={onRotateRefreshToken} disabled={busy}>
                          {t.rotateTokenBtn}
                        </button>
                        <button type="button" className="btn btn-danger" onClick={() => onLogout(true)} disabled={busy}>
                          {t.logoutAll}
                        </button>
                      </div>
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th>ID</th>
                              <th>IP</th>
                              <th>Action</th>
                            </tr>
                          </thead>
                          <tbody>
                            {sessions.map((s) => (
                              <tr key={s.id}>
                                <td className="mono">
                                  #{s.id} {s.isCurrent && <span className="badge badge-ok">{t.currentSession}</span>}
                                </td>
                                <td className="mono">{s.ipAddress ?? '—'}</td>
                                <td>
                                  {!s.isCurrent && (
                                    <button
                                      type="button"
                                      className="btn btn-danger btn-sm"
                                      onClick={() => onRevokeSession(s.id)}
                                      disabled={busy}
                                    >
                                      {t.revokeBtn}
                                    </button>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </section>

                    <section className="card">
                      <h2>{t.twoFaTitle}</h2>
                      {!user.twoFactorEnabled ? (
                        <>
                          {!setup2faData ? (
                            <button type="button" className="btn btn-primary" onClick={onSetup2fa} disabled={busy}>
                              {t.setup2faBtn}
                            </button>
                          ) : (
                            <form onSubmit={onEnable2fa}>
                              <div className="alert alert-warn mono">
                                <div>Secret: {setup2faData.manualKey}</div>
                                <div style={{ marginTop: 6 }}>URI: {setup2faData.otpauthUrl}</div>
                              </div>
                              <div className="form-group">
                                <label>{t.totpCode}</label>
                                <input
                                  className="input mono"
                                  required
                                  maxLength={6}
                                  value={enable2faCode}
                                  onChange={(e) => setEnable2faCode(e.target.value)}
                                />
                              </div>
                              <button type="submit" className="btn btn-primary" disabled={busy}>
                                {t.enable2faBtn}
                              </button>
                            </form>
                          )}
                        </>
                      ) : (
                        <form onSubmit={onDisable2fa}>
                          <span className="badge badge-ok" style={{ marginBottom: '0.75rem' }}>
                            2FA Active (TOTP)
                          </span>
                          <div className="form-group">
                            <label>{t.currentPassword}</label>
                            <input
                              className="input"
                              type="password"
                              required
                              value={disable2faPass}
                              onChange={(e) => setDisable2faPass(e.target.value)}
                            />
                          </div>
                          <div className="form-group">
                            <label>{t.totpCode}</label>
                            <input
                              className="input mono"
                              required
                              maxLength={6}
                              value={disable2faCode}
                              onChange={(e) => setDisable2faCode(e.target.value)}
                            />
                          </div>
                          <button type="submit" className="btn btn-danger" disabled={busy}>
                            {t.disable2faBtn}
                          </button>
                        </form>
                      )}

                      {recoveryCodes && (
                        <div className="alert alert-warn" style={{ marginTop: '0.85rem' }}>
                          <div className="mono">{recoveryCodes.join('  |  ')}</div>
                        </div>
                      )}
                    </section>

                    <section className="card">
                      <h2>{t.changePassTitle}</h2>
                      <form onSubmit={onChangePassword}>
                        <div className="form-group">
                          <label>{t.currentPassword}</label>
                          <input
                            className="input"
                            type="password"
                            required
                            value={curPass}
                            onChange={(e) => setCurPass(e.target.value)}
                          />
                        </div>
                        <div className="form-group">
                          <label>{t.newPassword}</label>
                          <input
                            className="input"
                            type="password"
                            required
                            minLength={10}
                            value={newPass}
                            onChange={(e) => setNewPass(e.target.value)}
                          />
                        </div>
                        <button type="submit" className="btn btn-primary" disabled={busy}>
                          {t.changePassBtn}
                        </button>
                      </form>

                      <hr className="divider" />

                      <h3>{t.lifecycleTitle}</h3>
                      <div className="form-group">
                        <label>{t.currentPassword}</label>
                        <input
                          className="input"
                          type="password"
                          value={lifecyclePass}
                          onChange={(e) => setLifecyclePass(e.target.value)}
                        />
                      </div>
                      <div className="row-inline">
                        <button
                          type="button"
                          className="btn btn-secondary"
                          disabled={busy || !lifecyclePass}
                          onClick={onDeactivate}
                        >
                          {t.deactivateBtn}
                        </button>
                        {user.accountStatus === 'deletion_scheduled' ? (
                          <button type="button" className="btn btn-primary" disabled={busy} onClick={onCancelDelete}>
                            {t.cancelDeleteBtn}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-danger"
                            disabled={busy || !lifecyclePass}
                            onClick={onScheduleDelete}
                          >
                            {t.scheduleDeleteBtn}
                          </button>
                        )}
                      </div>
                    </section>
                  </div>
                </div>
              )}

              {memberTab === 'admin' && hasAdminAccess && (
                <div className="stack">
                  <PageHeader
                    icon={<AdminIcon size={20} />}
                    title={ar ? 'لوحة الإدارة والإشراف والتدقيق الأمني' : 'Administration, Moderation & Audit Console'}
                    subtitle={
                      ar
                        ? 'مراجعة بلاغات المحتوى المسيء وإدارة الحسابات والأدوار (RBAC) وسجل التدقيق الحقيقي للمنصة.'
                        : 'Review abusive content reports, manage user accounts & RBAC roles, and inspect audit logs.'
                    }
                  />
                  {user.permissions.includes('moderation:reports:read') && accessToken && (
                    <AdminModerationQueue
                      lang={lang}
                      token={accessToken}
                      canAct={user.permissions.includes('moderation:actions:create')}
                      onInspectProfile={openProfile}
                      onFeedback={setFeedback}
                    />
                  )}
                  {user.permissions.includes('users:manage') && (
                    <section className="card card-admin-header">
                      <h2>
                        <AdminIcon size={19} />
                        <span>{t.adminUsersTitle}</span>
                      </h2>
                      <div className="responsive-filter-row">
                        <input
                          className="input"
                          style={{ flex: '1 1 200px' }}
                          placeholder={t.searchUsersPlaceholder}
                          value={adminSearch}
                          onChange={(e) => setAdminSearch(e.target.value)}
                        />
                        <input
                          className="input"
                          style={{ flex: '1 1 220px' }}
                          placeholder={t.reasonPlaceholder}
                          value={roleReason}
                          onChange={(e) => setRoleReason(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={busy}
                          onClick={() => accessToken && loadAdminData(accessToken, adminSearch, auditFilterAction)}
                        >
                          {t.searchBtn}
                        </button>
                      </div>

                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th>ID / User</th>
                              <th>Status</th>
                              <th>Roles</th>
                              <th>Actions</th>
                            </tr>
                          </thead>
                          <tbody>
                            {adminUsers.map((u) => (
                              <tr key={u.id}>
                                <td>
                                  <strong>{u.fullName}</strong> <span className="mono">(@{u.username} #{u.id})</span>
                                  <div className="mono" style={{ color: 'var(--yamna-text-secondary)' }}>
                                    {u.email ?? '—'}
                                  </div>
                                </td>
                                <td>
                                  <span className={`badge ${u.accountStatus === 'active' ? 'badge-ok' : ''}`}>{u.accountStatus}</span>
                                </td>
                                <td>
                                  {u.roles.map((r) => (
                                    <span key={r} className="badge badge-role">
                                      {r}{' '}
                                      <button
                                        type="button"
                                        style={{
                                          background: 'transparent',
                                          border: 0,
                                          color: 'var(--yamna-primary-dark)',
                                          cursor: 'pointer',
                                          fontWeight: 700,
                                        }}
                                        onClick={() => onRevokeRole(u.id, r)}
                                        disabled={busy}
                                        title={t.revokeRoleBtn}
                                      >
                                        ×
                                      </button>
                                    </span>
                                  ))}
                                </td>
                                <td>
                                  <div className="row-inline">
                                    {rolesList.length > 0 && u.accountStatus === 'active' && (
                                      <>
                                        <select
                                          className="select"
                                          style={{ width: 'auto' }}
                                          value={selectedRoleByUser[u.id] ?? 'MODERATOR'}
                                          onChange={(e) =>
                                            setSelectedRoleByUser((prev) => ({ ...prev, [u.id]: e.target.value }))
                                          }
                                        >
                                          {rolesList.map((rl) => (
                                            <option key={rl.code} value={rl.code}>
                                              {rl.code}
                                            </option>
                                          ))}
                                        </select>
                                        <button
                                          type="button"
                                          className="btn btn-secondary btn-sm"
                                          disabled={busy}
                                          onClick={() => onAssignRole(u.id)}
                                        >
                                          {t.assignRoleBtn}
                                        </button>
                                      </>
                                    )}
                                    {u.accountStatus === 'deletion_scheduled' && (
                                      <button
                                        type="button"
                                        className="btn btn-danger btn-sm"
                                        disabled={busy}
                                        onClick={() => onAnonymizeUser(u.id)}
                                      >
                                        {t.anonymizeBtn}
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  )}

                  {user.permissions.includes('audit:logs:read') && (
                    <section className="card card-admin-header">
                      <h2>
                        <ShieldIcon size={19} />
                        <span>{t.auditLogsTitle}</span>
                      </h2>
                      <div className="responsive-filter-row">
                        <input
                          className="input mono"
                          style={{ flex: '1 1 220px' }}
                          placeholder={t.filterActionPlaceholder}
                          value={auditFilterAction}
                          onChange={(e) => setAuditFilterAction(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn btn-secondary"
                          disabled={busy}
                          onClick={() => accessToken && loadAdminData(accessToken, adminSearch, auditFilterAction)}
                        >
                          {t.refreshBtn}
                        </button>
                      </div>

                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th>#</th>
                              <th>Action</th>
                              <th>Actor / Role</th>
                              <th>Target</th>
                              <th>Reason / Diff</th>
                              <th>Time</th>
                            </tr>
                          </thead>
                          <tbody>
                            {auditLogs.map((log) => (
                              <tr key={log.id}>
                                <td className="mono">{log.id}</td>
                                <td className="mono">
                                  <strong>{log.actionCode}</strong>
                                </td>
                                <td className="mono">
                                  {log.actorUsername ?? 'SYSTEM'} ({log.actorRoleSnapshot ?? '—'})
                                </td>
                                <td className="mono">
                                  {log.targetType ?? '—'} #{log.targetId ?? '—'}
                                </td>
                                <td className="mono">
                                  {log.reason && <div>{log.reason}</div>}
                                  {log.afterData && <div>after: {JSON.stringify(log.afterData)}</div>}
                                </td>
                                <td className="mono">{new Date(log.createdAt).toLocaleString()}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {auditHasMore && (
                        <div style={{ marginTop: '0.85rem' }}>
                          <button type="button" className="btn btn-secondary" onClick={onLoadMoreAudit} disabled={busy}>
                            {t.loadMoreBtn}
                          </button>
                        </div>
                      )}
                    </section>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* Top-Level Semantic Contentinfo Landmark on Auth Landing (Outside <main>) */}
      {!user && (
        <footer className="fb-auth-footer" aria-label={ar ? 'روابط ومعلومات يمنا' : 'YAMNA footer'}>
          <div className="fb-auth-footer-links">
            <span>{ar ? 'العربية (اليمن)' : 'English (US)'}</span>
            <span aria-hidden="true">·</span>
            <span>{ar ? 'الخصوصية حسب التصميم' : 'Privacy by Design'}</span>
            <span aria-hidden="true">·</span>
            <span>{ar ? 'حذف تلقائي لبيانات EXIF' : 'Auto EXIF Stripping'}</span>
            <span aria-hidden="true">·</span>
            <span>{ar ? 'ميثاق المجتمع والحوكمة' : 'Community Rules & Appeals'}</span>
          </div>
          <div className="fb-auth-footer-copy">
            {ar ? 'يمنا © 2026 — منصة التواصل والمجتمع اليمني المستقلة' : 'YAMNA © 2026 — Independent Yemeni Social Platform'}
          </div>
        </footer>
      )}

      {/* Floating Desktop Mini Chat Dock (Like Facebook Chat Heads — chat without leaving the Feed!) */}
      {user && accessToken && miniChatPeer && memberTab !== 'messages' && (
        <MiniChatDock
          peer={miniChatPeer}
          minimized={miniChatMinimized}
          lang={lang}
          token={accessToken}
          currentUserId={user.id}
          onToggleMinimize={() => setMiniChatMinimized((v) => !v)}
          onClose={() => {
            setMiniChatPeer(null);
            setMiniChatMinimized(false);
          }}
          onExpandFullChat={(peer) => openChatWith(peer)}
          onInspectProfile={openProfile}
          onFeedback={setFeedback}
        />
      )}

      {/* =====================================================================
       * MOBILE-FIRST BOTTOM NAVIGATION BAR (Phones < 768px)
       * Exact RTL Order (Right -> Left): الرئيسية | الأصدقاء | [الريلز CENTER] | المجموعات | القائمة
       * ===================================================================== */}
      {user && !(memberTab === 'messages' && mobileChatOpen) && (
        <nav className="mobile-bottom-nav" aria-label="Mobile Navigation">
          <a
            href={tabToHref('feed')}
            className={`mobile-nav-btn ${memberTab === 'feed' ? 'active' : ''}`}
            aria-current={memberTab === 'feed' ? 'page' : undefined}
            onClick={(e) => {
              if (!isPlainLeftClick(e)) return;
              e.preventDefault();
              selectMemberTab('feed');
            }}
          >
            {memberTab === 'feed' ? <HomeFilledIcon size={20} /> : <HomeIcon size={20} />}
            <span>{ar ? 'الرئيسية' : 'Home'}</span>
          </a>

          <a
            href={tabToHref('social')}
            className={`mobile-nav-btn ${memberTab === 'social' ? 'active' : ''}`}
            aria-current={memberTab === 'social' ? 'page' : undefined}
            onClick={(e) => {
              if (!isPlainLeftClick(e)) return;
              e.preventDefault();
              selectMemberTab('social');
            }}
          >
            <UsersIcon size={20} />
            {incomingFriendCount > 0 && (
              <span className="mobile-nav-dot">{incomingFriendCount > 9 ? '9+' : incomingFriendCount}</span>
            )}
            <span>{ar ? 'الأصدقاء' : 'Friends'}</span>
          </a>

          {/* EXACT MATHEMATICAL CENTER (Column 3 of 5): YAMNA Burgundy Reels Hub */}
          <a
            href={tabToHref('reels')}
            className={`mobile-nav-btn mobile-nav-reels-center ${memberTab === 'reels' ? 'active' : ''}`}
            data-mobile-reels-nav="true"
            aria-label={ar ? 'الريلز' : 'Reels'}
            aria-current={memberTab === 'reels' ? 'page' : undefined}
            onClick={(e) => {
              if (!isPlainLeftClick(e)) return;
              e.preventDefault();
              openReelById(null);
            }}
          >
            <span className="rl-center-emblem">
              <ReelsIcon size={20} filled={false} />
            </span>
            <span>{ar ? 'الريلز' : 'Reels'}</span>
          </a>

          <a
            href={tabToHref('groups')}
            className={`mobile-nav-btn ${memberTab === 'groups' ? 'active' : ''}`}
            aria-current={memberTab === 'groups' ? 'page' : undefined}
            onClick={(e) => {
              if (!isPlainLeftClick(e)) return;
              e.preventDefault();
              selectMemberTab('groups');
            }}
          >
            <GroupsIcon size={20} />
            <span>{ar ? 'المجموعات' : 'Groups'}</span>
          </a>

          <button
            type="button"
            className={`mobile-nav-btn ${mobileMenuOpen ? 'active' : ''}`}
            onClick={() => setMobileMenuOpen((v) => !v)}
          >
            <MenuIcon size={20} />
            <span>{ar ? 'القائمة' : 'Menu'}</span>
          </button>
        </nav>
      )}
    </div>
    </ReportProvider>
  );
}
