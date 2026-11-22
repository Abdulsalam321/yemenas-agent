'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppSidebar, SidebarState } from '../components/AppSidebar';
import { CommunitiesPanel } from '../components/CommunitiesPanel';
import { DiscoveryPanel } from '../components/DiscoveryPanel';
import { FacebookAuthShell } from '../components/FacebookAuthShell';
import { AppNavTab, FeedContentPanel } from '../components/FeedContentPanel';
import {
  AdminIcon,
  BellIcon,
  BookmarkIcon,
  ChevronDownIcon,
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
import { ReelsWorkspace } from '../components/reels/ReelsWorkspace';
import { EventsPanel, MessagesPanel, PeerMini, SavedPostsPanel } from '../components/SocialHubPanels';
import { SocialPrivacyPanel } from '../components/SocialPrivacyPanel';
import { Avatar } from '../components/ui/Avatar';
import { PageHeader } from '../components/ui/PageHeader';
import { ToastBanner } from '../components/ui/Toast';
import { apiRequest, authSession, AuthSessionError, YamnaApiError } from '../lib/api';
import { formatRelativeTime } from '../lib/format';
import { DICT, Lang } from '../lib/i18n';
import { clearMediaBlobCache } from '../lib/media-cache';
import {
  formatNotificationText,
  NotificationItem,
  NotificationPreferences,
} from '../lib/notifications';
import {
  applyOptimisticNotificationRead,
  applyOptimisticNotificationReadAll,
  clearUserQueryCache,
  NotificationsInboxCacheData,
} from '../lib/query-client';
import { queryKeys } from '../lib/query-keys';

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
  const [lang, setLang] = useState<Lang>('ar');
  const [darkMode, setDarkMode] = useState(false);
  const [apiHealthy, setApiHealthy] = useState<boolean | null>(null);
  const [dbDriver, setDbDriver] = useState<string>('');

  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserDto | null>(null);

  const [memberTab, setMemberTab] = useState<AppNavTab>('feed');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [devHints, setDevHints] = useState<Record<string, string> | null>(null);

  // Topbar Search, Notifications, Messages, Collapsible Sidebar, Mobile Drawer & Profile Routing
  const [sidebarState, setSidebarState] = useState<SidebarState>('expanded');
  const [storyCreatorSignal, setStoryCreatorSignal] = useState(0);
  const [topSearchInput, setTopSearchInput] = useState('');
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [exploreQuery, setExploreQuery] = useState('');
  const [inspectedUsername, setInspectedUsername] = useState<string | null>(null);
  const [activeChatPeer, setActiveChatPeer] = useState<PeerMini | null>(null);
  const [initialReelId, setInitialReelId] = useState<string | null>(null);

  const [openPopover, setOpenPopover] = useState<null | 'notifications' | 'account'>(null);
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
  }, []);

  const setAndPersistSidebarState = useCallback((next: SidebarState) => {
    setSidebarState(next);
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next);
  }, []);

  const openCreateStory = useCallback(() => {
    setOpenPopover(null);
    setMobileSearchOpen(false);
    setMobileMenuOpen(false);
    setMemberTab('feed');
    setStoryCreatorSignal((n) => n + 1);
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
    setMemberTab('feed');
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
    (user.permissions.includes('users:manage') ||
      user.permissions.includes('audit:logs:read') ||
      user.permissions.includes('roles:assign:moderator') ||
      user.permissions.includes('roles:assign:admin')),
  );

  const selectMemberTab = (tab: AppNavTab) => {
    clearFeedback();
    setOpenPopover(null);
    setMobileSearchOpen(false);
    setMobileMenuOpen(false);
    if (tab === 'social' && user) {
      setInspectedUsername(user.username);
    }
    setMemberTab(tab);
  };

  const openProfile = (username: string) => {
    clearFeedback();
    setOpenPopover(null);
    setMobileSearchOpen(false);
    setMobileMenuOpen(false);
    setInspectedUsername(username);
    setMemberTab('social');
  };

  const openChatWith = (peer: PeerMini) => {
    setActiveChatPeer(peer);
    selectMemberTab('messages');
  };

  const openReelById = (reelId?: string | null) => {
    setInitialReelId(reelId ?? null);
    selectMemberTab('reels');
  };

  const searchTopic = (query: string) => {
    setTopSearchInput(query);
    setExploreQuery(query);
    selectMemberTab('explore');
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
                {sidebarState === 'hidden' && (
                  <button
                    type="button"
                    className="fb-circle-btn ym-sidebar-reopen-btn"
                    data-sidebar-reopen="true"
                    title={ar ? 'إظهار القائمة الجانبية' : 'Show Sidebar'}
                    aria-label={ar ? 'إظهار القائمة الجانبية' : 'Show Sidebar'}
                    onClick={() => setAndPersistSidebarState('expanded')}
                  >
                    <PanelExpandIcon size={18} />
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              className="brand-group"
              style={{ border: 0, background: 'transparent', padding: 0, cursor: 'pointer', textAlign: 'start' }}
              onClick={() => user && selectMemberTab('feed')}
            >
              <YamnaWordmark ar={ar} showSubtitle />
            </button>

            {user && (
              <form className="fb-search-box hm-search-pill" onSubmit={onSubmitTopSearch}>
                <input
                  className="fb-search-input hm-search-input"
                  type="search"
                  placeholder={ar ? 'ابحث في يمنا' : 'Search YAMNA'}
                  value={topSearchInput}
                  onChange={(e) => setTopSearchInput(e.target.value)}
                />
                <span className="hm-search-icon-end">
                  <SearchIcon size={16} />
                </span>
              </form>
            )}
          </div>

          {/* CENTER ZONE (Desktop/Tablet): Exact home.jpg 6 Vertical Icon+Label Tabs */}
          {user ? (
            <nav className="topbar-nav hm-top-tabs" aria-label="Primary Navigation">
              <button
                type="button"
                className={`hm-top-tab ${memberTab === 'feed' ? 'active' : ''}`}
                onClick={() => selectMemberTab('feed')}
              >
                {memberTab === 'feed' ? <HomeFilledIcon size={21} /> : <HomeIcon size={21} />}
                <span>{ar ? 'الرئيسية' : 'Home'}</span>
              </button>

              <button
                type="button"
                className={`hm-top-tab ${memberTab === 'social' ? 'active' : ''}`}
                onClick={() => selectMemberTab('social')}
              >
                <span className="hm-tab-icon-wrap">
                  <UsersIcon size={21} />
                  {incomingFriendCount > 0 && <span className="hm-tab-badge">{incomingFriendCount}</span>}
                </span>
                <span>{ar ? 'الأصدقاء' : 'Friends'}</span>
              </button>

              <button
                type="button"
                className={`hm-top-tab ${memberTab === 'groups' ? 'active' : ''}`}
                onClick={() => selectMemberTab('groups')}
              >
                <GroupsIcon size={21} />
                <span>{ar ? 'المجموعات' : 'Groups'}</span>
              </button>

              <button
                type="button"
                className={`hm-top-tab ${memberTab === 'reels' ? 'active' : ''}`}
                onClick={() => openReelById(null)}
              >
                <ReelsIcon size={21} filled={memberTab === 'reels'} />
                <span>{ar ? 'الريلز' : 'Reels'}</span>
              </button>

              <button
                type="button"
                className={`hm-top-tab ${openPopover === 'notifications' ? 'active' : ''}`}
                onClick={toggleNotificationsPopover}
              >
                <span className="hm-tab-icon-wrap">
                  <BellIcon size={21} />
                  {unreadCount > 0 && <span className="hm-tab-badge">{unreadCount > 99 ? '99+' : unreadCount}</span>}
                </span>
                <span>{ar ? 'الإشعارات' : 'Notifications'}</span>
              </button>

              <button
                type="button"
                className={`hm-top-tab ${memberTab === 'messages' ? 'active' : ''}`}
                onClick={() => selectMemberTab('messages')}
              >
                <span className="hm-tab-icon-wrap">
                  <MessageCircleIcon size={21} />
                  {unreadMessagesCount > 0 && <span className="hm-tab-badge">{unreadMessagesCount}</span>}
                </span>
                <span>{ar ? 'الرسائل' : 'Messages'}</span>
              </button>
            </nav>
          ) : (
            <div />
          )}

          {/* END ZONE (Left in RTL): Mobile Quick Icons + User Profile Trigger */}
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

                {/* Mobile-Only Quick Circle Buttons (Phones < 768px) */}
                <button
                  type="button"
                  className={`fb-circle-btn fb-mobile-search-btn ${memberTab === 'messages' ? 'active' : ''}`}
                  aria-label={ar ? 'الرسائل' : 'Messages'}
                  onClick={() => selectMemberTab('messages')}
                >
                  <MessageCircleIcon size={18} />
                  {unreadMessagesCount > 0 && <span className="fb-badge-count">{unreadMessagesCount}</span>}
                </button>

                <button
                  type="button"
                  className={`fb-circle-btn fb-mobile-search-btn ${openPopover === 'notifications' ? 'active' : ''}`}
                  aria-label={t.navNotifications}
                  onClick={toggleNotificationsPopover}
                >
                  <BellIcon size={18} />
                  {unreadCount > 0 && <span className="fb-badge-count">{unreadCount > 9 ? '9+' : unreadCount}</span>}
                </button>

                {/* Notifications Popover Anchor (Serves Both Desktop Tab & Mobile Bell!) */}
                <div className="fb-popover-anchor">
                  {openPopover === 'notifications' && (
                    <div className="fb-popover" role="region" aria-label={t.navNotifications}>
                      <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: '0.6rem' }}>
                        <strong style={{ fontSize: '1.05rem' }}>{t.navNotifications}</strong>
                        {unreadCount > 0 && notifPopoverTab === 'inbox' && (
                          <button
                            type="button"
                            className="fb-link-btn"
                            style={{ fontSize: '0.78rem' }}
                            disabled={busy}
                            onClick={onMarkAllNotificationsRead}
                          >
                            {ar ? 'تحديد الكل كمقروء' : 'Mark all read'}
                          </button>
                        )}
                      </div>

                      <div className="tabs" style={{ marginBottom: '0.7rem' }}>
                        <button
                          type="button"
                          className={`tab-btn ${notifPopoverTab === 'inbox' ? 'active' : ''}`}
                          onClick={() => setNotifPopoverTab('inbox')}
                        >
                          {ar ? `الوارد (${unreadCount})` : `Inbox (${unreadCount})`}
                        </button>
                        <button
                          type="button"
                          className={`tab-btn ${notifPopoverTab === 'prefs' ? 'active' : ''}`}
                          onClick={() => setNotifPopoverTab('prefs')}
                        >
                          {ar ? 'التفضيلات' : 'Preferences'}
                        </button>
                      </div>

                      {notifPopoverTab === 'inbox' ? (
                        notifications.length === 0 ? (
                          <p style={{ margin: '0.5rem 0', fontSize: '0.86rem', color: 'var(--yamna-text-secondary)', textAlign: 'center' }}>
                            {ar ? 'لا توجد إشعارات حتى الآن.' : 'No notifications yet.'}
                          </p>
                        ) : (
                          <div className="stack" style={{ gap: '0.35rem' }}>
                            {notifications.map((n) => (
                              <button
                                key={n.id}
                                type="button"
                                className={`fb-notif-item ${!n.readAt ? 'unread' : ''}`}
                                onClick={() => !n.readAt && void onMarkNotificationRead(n.id)}
                              >
                                <Avatar name={n.actor?.fullName ?? 'يمنا'} size="sm" />
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <div style={{ fontSize: '0.85rem', fontWeight: n.readAt ? 500 : 700, color: 'var(--yamna-text-primary)' }}>
                                    {formatNotificationText(n, ar)}
                                  </div>
                                  <div className="row-inline" style={{ marginTop: '0.2rem', fontSize: '0.72rem', color: 'var(--yamna-text-secondary)' }}>
                                    <span>{formatRelativeTime(n.createdAt, lang)}</span>
                                    {n.isMandatory && (
                                      <span className="badge badge-role" style={{ fontSize: '0.68rem' }}>
                                        {ar ? 'إلزامي' : 'Mandatory'}
                                      </span>
                                    )}
                                  </div>
                                </div>
                                {!n.readAt && <span className="ds-unread-dot" aria-hidden="true" />}
                              </button>
                            ))}
                          </div>
                        )
                      ) : notifPrefs ? (
                        <div className="stack" style={{ gap: '0.45rem' }}>
                          {(
                            [
                              { key: 'pushEnabled', arLabel: 'إشعارات الدفع الفوري', enLabel: 'Push Notifications' },
                              { key: 'emailEnabled', arLabel: 'إشعارات البريد الإلكتروني', enLabel: 'Email Notifications' },
                              { key: 'friendRequestsPush', arLabel: 'طلبات الصداقة', enLabel: 'Friend Requests' },
                              { key: 'commentsPush', arLabel: 'التعليقات والردود', enLabel: 'Comments & Replies' },
                              { key: 'reactionsPush', arLabel: 'التفاعلات', enLabel: 'Reactions' },
                              { key: 'groupsPush', arLabel: 'تحديثات المجموعات', enLabel: 'Group Updates' },
                            ] as const
                          ).map((item) => (
                            <label
                              key={item.key}
                              className="row-inline"
                              style={{ justifyContent: 'space-between', padding: '0.35rem 0.2rem', cursor: 'pointer', fontSize: '0.86rem' }}
                            >
                              <span>{ar ? item.arLabel : item.enLabel}</span>
                              <input
                                type="checkbox"
                                style={{ accentColor: 'var(--yamna-primary)' }}
                                checked={notifPrefs[item.key]}
                                disabled={busy}
                                onChange={(e) => void onToggleNotifPref(item.key, e.target.checked)}
                              />
                            </label>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>

                {/* Exact home.jpg User Profile Trigger (Avatar + Full Name + Chevron) */}
                <div className="fb-popover-anchor">
                  <button
                    type="button"
                    className="hm-user-trigger"
                    onClick={() => {
                      setMobileSearchOpen(false);
                      setOpenPopover(openPopover === 'account' ? null : 'account');
                    }}
                    aria-label="Account Menu"
                  >
                    <Avatar name={user.fullName} mediaId={user.avatarMediaId} token={accessToken} size="sm" goldRing={user.roles.length > 0} />
                    <span className="hm-user-fullname">{user.fullName}</span>
                    <ChevronDownIcon size={15} className="hm-user-chevron" />
                  </button>

                  {openPopover === 'account' && (
                    <div className="fb-popover">
                      <button
                        type="button"
                        className="rail-link"
                        style={{ marginBottom: '0.35rem' }}
                        onClick={() => openProfile(user.username)}
                      >
                        <Avatar name={user.fullName} mediaId={user.avatarMediaId} token={accessToken} size="md" goldRing={user.roles.length > 0} />
                        <div style={{ minWidth: 0 }}>
                          <div className="post-author-name">{user.fullName}</div>
                          <div className="mono" style={{ color: 'var(--yamna-text-secondary)', fontSize: '0.76rem' }}>
                            @{user.username}
                          </div>
                        </div>
                      </button>

                      <hr className="divider" style={{ marginBlock: '0.45rem' }} />

                      <button type="button" className="rail-link" onClick={() => selectMemberTab('saved')}>
                        <BookmarkIcon size={17} />
                        <span>{ar ? 'المحفوظات' : 'Saved Items'}</span>
                      </button>

                      <button type="button" className="rail-link" onClick={() => selectMemberTab('security')}>
                        <ShieldIcon size={17} />
                        <span>{t.navSecurity}</span>
                      </button>

                      {hasAdminAccess && (
                        <button type="button" className="rail-link" onClick={() => selectMemberTab('admin')}>
                          <AdminIcon size={17} />
                          <span>{t.navAdmin}</span>
                        </button>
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
      <main className={`main-wrap ${user && memberTab === 'reels' ? 'is-reels-mode' : ''}`}>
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
          <div className={`ym-app-shell sidebar-${sidebarState}`}>
            <AppSidebar
              lang={lang}
              activeTab={memberTab}
              sidebarState={sidebarState}
              mobileOpen={mobileMenuOpen}
              darkMode={darkMode}
              hasAdminAccess={hasAdminAccess}
              unreadMessagesCount={unreadMessagesCount}
              unreadNotificationsCount={unreadCount}
              currentUser={user}
              onSetSidebarState={setAndPersistSidebarState}
              onCloseMobile={() => setMobileMenuOpen(false)}
              onNavigateTab={selectMemberTab}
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
                  currentUser={user}
                  onNavigateTab={selectMemberTab}
                  onSearchTopic={searchTopic}
                  onOpenChatWith={openChatWith}
                  onInspectProfile={openProfile}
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
                <SocialPrivacyPanel
                  lang={lang}
                  token={accessToken}
                  initialUsername={inspectedUsername}
                  currentUser={user}
                  onUserUpdated={() => loadMemberData(accessToken)}
                  onOpenChatWith={openChatWith}
                  onOpenReel={openReelById}
                  onFeedback={setFeedback}
                />
              )}

              {memberTab === 'groups' && accessToken && (
                <CommunitiesPanel mode="groups" lang={lang} token={accessToken} currentUserId={user.id} onFeedback={setFeedback} />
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
                  onFeedback={setFeedback}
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
                    title={ar ? 'لوحة الإدارة والتدقيق الأمني' : 'Administration & Audit Console'}
                    subtitle={
                      ar
                        ? 'إدارة الحسابات والأدوار (RBAC) ومراجعة سجل التدقيق الحقيقي للمنصة.'
                        : 'Manage user accounts, RBAC roles, and immutable platform audit logs.'
                    }
                  />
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

      {/* =====================================================================
       * MOBILE-FIRST BOTTOM NAVIGATION BAR (Phones < 768px)
       * Exact RTL Order (Right -> Left): الرئيسية | الأصدقاء | [الريلز CENTER] | المجموعات | القائمة
       * ===================================================================== */}
      {user && (
        <nav className="mobile-bottom-nav" aria-label="Mobile Navigation">
          <button
            type="button"
            className={`mobile-nav-btn ${memberTab === 'feed' ? 'active' : ''}`}
            onClick={() => selectMemberTab('feed')}
          >
            {memberTab === 'feed' ? <HomeFilledIcon size={20} /> : <HomeIcon size={20} />}
            <span>{ar ? 'الرئيسية' : 'Home'}</span>
          </button>

          <button
            type="button"
            className={`mobile-nav-btn ${memberTab === 'social' ? 'active' : ''}`}
            onClick={() => selectMemberTab('social')}
          >
            <UsersIcon size={20} />
            {incomingFriendCount > 0 && (
              <span className="mobile-nav-dot">{incomingFriendCount > 9 ? '9+' : incomingFriendCount}</span>
            )}
            <span>{ar ? 'الأصدقاء' : 'Friends'}</span>
          </button>

          {/* EXACT MATHEMATICAL CENTER (Column 3 of 5): YAMNA Burgundy Reels Hub */}
          <button
            type="button"
            className={`mobile-nav-btn mobile-nav-reels-center ${memberTab === 'reels' ? 'active' : ''}`}
            data-mobile-reels-nav="true"
            aria-label={ar ? 'الريلز' : 'Reels'}
            onClick={() => openReelById(null)}
          >
            <span className="rl-center-emblem">
              <ReelsIcon size={20} filled={false} />
            </span>
            <span>{ar ? 'الريلز' : 'Reels'}</span>
          </button>

          <button
            type="button"
            className={`mobile-nav-btn ${memberTab === 'groups' ? 'active' : ''}`}
            onClick={() => selectMemberTab('groups')}
          >
            <GroupsIcon size={20} />
            <span>{ar ? 'المجموعات' : 'Groups'}</span>
          </button>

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
  );
}
