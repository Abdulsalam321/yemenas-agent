/**
 * Official YAMNA Visual Identity — Centralized Design Tokens (Single Source of Truth)
 * Shared across Web Portal, Mobile Web, Admin Console, and future native clients.
 */
export const YAMNA_TOKENS = {
  colors: {
    // Official YAMNA Burgundy Identity
    primary: '#B20D3A',
    primaryDark: '#900A2E',
    primaryActive: '#A90F36',
    primarySoft: '#F9E9EE',
    primarySubtleBg: '#FFF5F7',

    // Neutrals & Clean Surfaces
    surface: '#FFFFFF',
    bgPage: '#F8F8F9',
    bgSubtle: '#F3F3F5',
    bgHover: '#ECECEF',
    textPrimary: '#252525',
    textSecondary: '#777777',
    textMuted: '#A0A0A0',
    border: '#EEEEF0',
    borderSubtle: '#F2F2F4',

    // Semantic Status Colors
    success: '#269B62',
    successSoft: '#E8F6EF',
    warning: '#E5A83B',
    warningSoft: '#FDF5E2',
    danger: '#D62839',
    dangerDark: '#900A2E',
    dangerSoft: '#FCE8EB',
  },
  typography: {
    fontFamilyAr: "'IBM Plex Sans Arabic', 'Segoe UI', Tahoma, 'Noto Sans Arabic', system-ui, sans-serif",
    fontFamilyMono: "ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.84rem',
      base: '0.94rem',
      md: '1rem',
      lg: '1.16rem',
      xl: '1.45rem',
      display: '2.65rem',
    },
  },
  spacing: {
    1: '4px',
    2: '8px',
    3: '12px',
    4: '16px',
    5: '20px',
    6: '24px',
    8: '32px',
  },
  radii: {
    xs: '6px',
    sm: '8px',
    md: '12px',
    lg: '16px',
    pill: '9999px',
  },
  elevation: {
    xs: '0 1px 2px rgba(37, 37, 37, 0.05)',
    sm: '0 1px 4px rgba(37, 37, 37, 0.06), 0 1px 2px rgba(37, 37, 37, 0.03)',
    md: '0 6px 18px rgba(37, 37, 37, 0.09), 0 2px 6px rgba(37, 37, 37, 0.04)',
    lg: '0 12px 30px rgba(37, 37, 37, 0.14), 0 4px 10px rgba(37, 37, 37, 0.06)',
  },
  motion: {
    fast: '150ms',
    normal: '220ms',
    easing: 'cubic-bezier(0.2, 0, 0, 1)',
  },
  breakpoints: {
    smallMobileMax: 374,
    mobileMax: 767,
    tabletMin: 768,
    smallDesktopMin: 1024,
    desktopMin: 1280,
    largeDesktopMin: 1600,
    ultraWideMin: 1920,
  },
  layout: {
    topbarHeightMobile: '56px',
    topbarHeightDesktop: '64px',
    sidebarExpanded: '248px',
    sidebarCompact: '74px',
    endRailDesktop: '296px',
    mobileBottomNavHeight: '58px',
    touchTargetMin: '44px',
    maxShellWidth: '1440px',
  },
} as const;

export type YamnaDesignTokens = typeof YAMNA_TOKENS;
