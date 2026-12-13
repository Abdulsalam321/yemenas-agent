import {
  AuthSessionError,
  AuthSessionManager,
  createAuthSessionManager,
  REFRESHABLE_401_CODES,
} from './auth-session';
import { Lang } from './i18n';

export const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:4000/api/v1';
const API_BASE = API_BASE_URL;

export const authSession: AuthSessionManager = createAuthSessionManager({
  apiBaseUrl: API_BASE_URL,
});

export { AuthSessionError, AuthSessionManager, createAuthSessionManager };

const AUTH_REFRESH_BYPASS_PREFIXES = [
  '/auth/refresh',
  '/auth/login',
  '/auth/register',
  '/auth/password/forgot',
  '/auth/password/reset',
  '/auth/verify/',
];

function isAuthRefreshBypassPath(path: string): boolean {
  const normalized = path.split('?')[0];
  return AUTH_REFRESH_BYPASS_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(prefix),
  );
}

export interface ApiEnvelopeSuccess<T> {
  ok: true;
  data: T;
  meta: {
    requestId: string;
    cursor?: string | null;
    hasMore?: boolean;
    unreadCount?: number;
    pendingRequestsCount?: number;
    conversationId?: string | null;
    viewerRequestStatus?: 'accepted' | 'pending_request' | 'declined';
    peerRequestState?: 'accepted' | 'pending';
    canSend?: boolean;
    sendBlockedReason?: string | null;
    peerCanReceiveTyping?: boolean;
    pendingMessagesCount?: number;
    pendingMessagesLimit?: number;
    hasMoreOlder?: boolean;
    beforeCursor?: string | null;
    hasMoreNewer?: boolean;
    lastReadMessageIdByPeer?: string | null;
  };
}

export interface ApiEnvelopeError {
  ok: false;
  error: {
    code: string;
    message: string;
    messageAr: string;
    details?: { path: string; message: string }[];
    retryAfterSeconds?: number;
  };
  meta?: { requestId: string };
}

export class YamnaApiError extends Error {
  public readonly code: string;
  public readonly messageAr: string;
  public readonly status: number;
  public readonly retryAfterSeconds?: number;
  public readonly details?: { path: string; message: string }[];

  constructor(status: number, err: ApiEnvelopeError['error']) {
    super(err.message);
    this.status = status;
    this.code = err.code;
    this.messageAr = err.messageAr;
    this.retryAfterSeconds = err.retryAfterSeconds;
    this.details = err.details;
  }

  localized(lang: Lang): string {
    const base = lang === 'ar' ? this.messageAr || this.message : this.message;
    if (this.details && this.details.length > 0) {
      const extra = this.details.map((d) => `${d.path}: ${d.message}`).join(' | ');
      return `${base} (${extra})`;
    }
    return base;
  }
}

function toYamnaError(err: unknown): never {
  if (err instanceof YamnaApiError) {
    throw err;
  }
  if (err instanceof AuthSessionError) {
    throw new YamnaApiError(err.status, {
      code: err.code,
      message: err.message,
      messageAr: err.messageAr,
    });
  }
  throw err;
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string | null;
    lang?: Lang;
    signal?: AbortSignal;
    idempotencyKey?: string;
    skipAuthRefresh?: boolean;
    sessionManager?: AuthSessionManager;
    apiBaseUrl?: string;
  } = {},
): Promise<ApiEnvelopeSuccess<T>> {
  const manager = options.sessionManager ?? authSession;
  const baseUrl = options.apiBaseUrl ?? API_BASE;
  const lang = options.lang ?? 'ar';
  let activeToken = options.token
    ? (manager.resolveAccessToken(options.token) ?? options.token)
    : null;

  const canRefresh =
    Boolean(activeToken) && !options.skipAuthRefresh && !isAuthRefreshBypassPath(path);

  // Hard cap of 2 attempts (initial request + at most 1 retry after single-flight refresh)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const headers: Record<string, string> = {
      'Accept-Language': lang,
    };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (options.idempotencyKey) {
      headers['Idempotency-Key'] = options.idempotencyKey;
    }
    if (activeToken) {
      headers['Authorization'] = `Bearer ${activeToken}`;
    }

    const res = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: 'no-store',
      signal: options.signal,
    });

    let json: ApiEnvelopeSuccess<T> | ApiEnvelopeError | null = null;
    try {
      json = (await res.json()) as ApiEnvelopeSuccess<T> | ApiEnvelopeError;
    } catch {
      json = null;
    }

    if (res.ok && json && json.ok) {
      return json;
    }

    const errObj: ApiEnvelopeError['error'] =
      json && 'error' in json
        ? json.error
        : {
            code: `HTTP_${res.status}`,
            message: res.statusText || 'Request failed.',
            messageAr: res.statusText || 'فشل الطلب.',
          };

    if (
      attempt === 0 &&
      canRefresh &&
      activeToken &&
      res.status === 401 &&
      REFRESHABLE_401_CODES.has(errObj.code)
    ) {
      let nextToken: string | null = null;
      try {
        nextToken = await manager.recoverFromUnauthorized({
          failedAccessToken: activeToken,
          errorCode: errObj.code,
          lang,
        });
      } catch (refreshErr) {
        toYamnaError(refreshErr);
      }

      if (nextToken && nextToken !== activeToken) {
        activeToken = nextToken;
        continue;
      }
    }

    throw new YamnaApiError(res.status, errObj);
  }

  throw new YamnaApiError(401, {
    code: 'AUTH_INVALID_TOKEN',
    message: 'Session could not be refreshed.',
    messageAr: 'تعذّر تجديد الجلسة.',
  });
}

export async function apiUploadMedia<T>(
  file: File,
  token: string,
  lang: Lang,
  durationSeconds?: number,
): Promise<ApiEnvelopeSuccess<T>> {
  let activeToken = authSession.resolveAccessToken(token) ?? token;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const form = new FormData();
    form.append('file', file);
    if (durationSeconds !== undefined) {
      form.append('durationSeconds', String(durationSeconds));
    }

    const res = await fetch(`${API_BASE}/media/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${activeToken}`,
        'Accept-Language': lang,
      },
      body: form,
    });

    let json: ApiEnvelopeSuccess<T> | ApiEnvelopeError | null = null;
    try {
      json = (await res.json()) as ApiEnvelopeSuccess<T> | ApiEnvelopeError;
    } catch {
      json = null;
    }

    if (res.ok && json && json.ok) {
      return json;
    }

    const errObj: ApiEnvelopeError['error'] =
      json && 'error' in json
        ? json.error
        : {
            code: `HTTP_${res.status}`,
            message: res.statusText || 'Upload failed.',
            messageAr: res.statusText || 'تعذّر رفع الملف.',
          };

    if (attempt === 0 && res.status === 401 && REFRESHABLE_401_CODES.has(errObj.code)) {
      let nextToken: string | null = null;
      try {
        nextToken = await authSession.recoverFromUnauthorized({
          failedAccessToken: activeToken,
          errorCode: errObj.code,
          lang,
        });
      } catch (refreshErr) {
        toYamnaError(refreshErr);
      }

      if (nextToken && nextToken !== activeToken) {
        activeToken = nextToken;
        continue;
      }
    }

    throw new YamnaApiError(res.status, errObj);
  }

  throw new YamnaApiError(401, {
    code: 'AUTH_INVALID_TOKEN',
    message: 'Session could not be refreshed.',
    messageAr: 'تعذّر تجديد الجلسة.',
  });
}

function sendXhrUpload<T>(
  file: File,
  token: string,
  lang: Lang,
  durationSeconds?: number,
  onProgress?: (percent: number) => void,
): Promise<ApiEnvelopeSuccess<T>> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('file', file);
    if (durationSeconds !== undefined) {
      form.append('durationSeconds', String(durationSeconds));
    }

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/media/upload`, true);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Accept-Language', lang);

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && onProgress) {
        onProgress(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
      }
    };

    xhr.onerror = () => {
      reject(
        new YamnaApiError(0, {
          code: 'NETWORK_ERROR',
          message: 'Network error while uploading video. Please check your connection and try again.',
          messageAr: 'تعذر الاتصال بالخادم أثناء رفع الفيديو. يرجى التحقق من الشبكة والمحاولة مجددًا.',
        }),
      );
    };

    xhr.onload = () => {
      try {
        const json = JSON.parse(xhr.responseText) as ApiEnvelopeSuccess<T> | ApiEnvelopeError;
        if (xhr.status >= 200 && xhr.status < 300 && json.ok) {
          onProgress?.(100);
          resolve(json);
          return;
        }
        const errObj =
          'error' in json
            ? json.error
            : { code: `HTTP_${xhr.status}`, message: xhr.statusText, messageAr: xhr.statusText };
        reject(new YamnaApiError(xhr.status, errObj));
      } catch {
        reject(
          new YamnaApiError(xhr.status || 500, {
            code: 'UPLOAD_PARSE_ERROR',
            message: 'Unexpected server response during upload.',
            messageAr: 'استجابة غير متوقعة من الخادم أثناء الرفع.',
          }),
        );
      }
    };

    xhr.send(form);
  });
}

export async function apiUploadMediaWithProgress<T>(
  file: File,
  token: string,
  lang: Lang,
  durationSeconds?: number,
  onProgress?: (percent: number) => void,
): Promise<ApiEnvelopeSuccess<T>> {
  const initialToken = authSession.resolveAccessToken(token) ?? token;
  try {
    return await sendXhrUpload<T>(file, initialToken, lang, durationSeconds, onProgress);
  } catch (err) {
    if (
      err instanceof YamnaApiError &&
      err.status === 401 &&
      REFRESHABLE_401_CODES.has(err.code)
    ) {
      let nextToken: string | null = null;
      try {
        nextToken = await authSession.recoverFromUnauthorized({
          failedAccessToken: initialToken,
          errorCode: err.code,
          lang,
        });
      } catch (refreshErr) {
        toYamnaError(refreshErr);
      }

      if (nextToken && nextToken !== initialToken) {
        return sendXhrUpload<T>(file, nextToken, lang, durationSeconds, onProgress);
      }
    }
    throw err;
  }
}
