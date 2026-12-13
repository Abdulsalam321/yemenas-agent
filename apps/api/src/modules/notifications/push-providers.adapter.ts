/**
 * Approved CHAT-DEC-11 Option A Push Provider Boundary & PD-03 Zero-Preview Sanitizer.
 *
 * Supports Web Push (VAPID), FCM (Android), and APNs (iOS) behind a single provider abstraction.
 * STRICTLY strips ALL sensitive content fields (`bodyText`, `snippet`, `coordinates`, `lat`, `lng`,
 * `phoneE164`, `sdp`, `candidate`, `storageKey`, `url`) before any push payload ever leaves YAMNA!
 */
export type PushProviderKind = 'firebase' | 'apns' | 'web_push';
export type PushPlatformKind = 'android' | 'ios' | 'web';

export interface PushDispatchTarget {
  deviceId: string;
  userId: string;
  sessionId: string | null;
  provider: PushProviderKind;
  platform: PushPlatformKind;
  token: string;
  webPushP256dh?: string | null;
  webPushAuth?: string | null;
}

export interface SanitizedPushEnvelope {
  notificationType: string;
  titleAr: string;
  titleEn: string;
  deepLinkPath: string;
  metadata: Record<string, string | boolean | null>;
}

const FORBIDDEN_PUSH_KEYS = new Set([
  'bodytext',
  'body_text',
  'body',
  'text',
  'snippet',
  'preview',
  'message',
  'lat',
  'lng',
  'latitude',
  'longitude',
  'coordinates',
  'location',
  'phone',
  'phonee164',
  'contact',
  'sdp',
  'candidate',
  'storagekey',
  'url',
  'downloadtoken',
  'password',
  'token',
]);

/**
 * PD-03 Zero-Preview Push Payload Sanitizer.
 * Whitelists only safe routing IDs & boolean flags; strips ALL private user content!
 */
export function sanitizePushPayloadZeroPreview(
  notificationType: string,
  rawPayload: Record<string, unknown>,
): SanitizedPushEnvelope {
  const safeMeta: Record<string, string | boolean | null> = {};
  for (const [k, v] of Object.entries(rawPayload ?? {})) {
    if (FORBIDDEN_PUSH_KEYS.has(k.toLowerCase())) continue;
    if (typeof v === 'string' && v.length <= 64 && /^[a-zA-Z0-9_:-]+$/.test(v)) {
      safeMeta[k] = v;
    } else if (typeof v === 'boolean' || v === null) {
      safeMeta[k] = v;
    }
  }

  let deepLinkPath = '/';
  let titleAr = 'لديك إشعار جديد في يمنا';
  let titleEn = 'You have a new YAMNA notification';

  if (notificationType === 'DIRECT_MESSAGE_RECEIVED') {
    const isRequest = safeMeta.isRequest === true;
    const peerId = typeof safeMeta.peerUserId === 'string' ? safeMeta.peerUserId : null;
    deepLinkPath = isRequest ? '/messages?folder=requests' : peerId ? `/messages/${peerId}` : '/messages';
    titleAr = isRequest ? 'طلب مراسلة جديد' : 'رسالة خاصة جديدة';
    titleEn = isRequest ? 'New message request' : 'New direct message';
  } else if (notificationType === 'INCOMING_CALL') {
    deepLinkPath = '/messages';
    titleAr = 'مكالمة واردة';
    titleEn = 'Incoming call';
  }

  return {
    notificationType,
    titleAr,
    titleEn,
    deepLinkPath,
    metadata: safeMeta,
  };
}
