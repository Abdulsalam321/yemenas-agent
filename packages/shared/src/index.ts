export * from './design-tokens';
export * from './notifications';
export * from './realtime';

export type AccountStatus =
  | 'pending_verification'
  | 'active'
  | 'deactivated'
  | 'restricted'
  | 'suspended'
  | 'deletion_scheduled'
  | 'deleted_anonymized';

export type AccountVisibility = 'public' | 'private';
export type SupportedLanguage = 'ar' | 'en';
export type GenderOption = 'male' | 'female' | 'unspecified';
export type PlatformRoleCode = 'SUPER_ADMIN' | 'ADMIN' | 'MODERATOR';

export type PermissionCode =
  | 'moderation:reports:read'
  | 'moderation:actions:create'
  | 'moderation:appeals:review'
  | 'users:manage'
  | 'roles:assign:moderator'
  | 'roles:assign:admin'
  | 'rules:manage'
  | 'audit:logs:read'
  | 'ads:review'
  | 'monetization:payouts:approve';

export interface ApiSuccessResponse<T> {
  ok: true;
  data: T;
  meta: {
    requestId: string;
    cursor?: string | null;
    hasMore?: boolean;
  };
}

export interface ApiErrorResponse {
  ok: false;
  error: {
    code: string;
    message: string;
    messageAr: string;
    details?: unknown[];
    retryAfterSeconds?: number;
  };
  meta: {
    requestId: string;
  };
}

export interface AuthUserDTO {
  id: string;
  fullName: string;
  username: string;
  email: string | null;
  phoneE164: string | null;
  birthDate: string | null;
  gender: GenderOption | null;
  bio: string | null;
  preferredLanguage: SupportedLanguage;
  accountVisibility: AccountVisibility;
  accountStatus: AccountStatus;
  phoneVerifiedAt: string | null;
  emailVerifiedAt: string | null;
  twoFactorEnabled: boolean;
  roles: PlatformRoleCode[];
  permissions: PermissionCode[];
  acceptedRulesVersion: string;
  lastLoginAt: string | null;
  createdAt: string;
}

/**
 * Deterministic Arabic orthographic normalization for search & rule matching (FR-17, FR-22).
 * Unifies hamza forms, taa marbuta, alif maqsura, removes diacritics (tashkeel) and tatweel.
 */
export function normalizeArabic(input: string): string {
  return input
    .normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '') // Remove tashkeel + tatweel
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}
