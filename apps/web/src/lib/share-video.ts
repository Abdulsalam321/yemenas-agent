'use client';

import { API_BASE_URL } from './api';

export type ShareVideoOutcome = 'shared' | 'downloaded' | 'cancelled';

/**
 * Fetches the full authenticated video asset and shares it via the OS Web Share API
 * (actual video file attachment to WhatsApp / Telegram / AirDrop / Android / iOS),
 * falling back cleanly to downloading the full video file on desktop browsers that
 * do not support `navigator.share({ files })`.
 */
export async function shareFullVideoFile(opts: {
  mediaId: string;
  token: string;
  title: string;
  text?: string;
  url?: string;
}): Promise<ShareVideoOutcome> {
  const res = await fetch(`${API_BASE_URL}/media/${encodeURIComponent(opts.mediaId)}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${opts.token}` },
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch video (${res.status})`);
  }

  const blob = await res.blob();
  const mime = blob.type && blob.type.startsWith('video/') ? blob.type : 'video/mp4';
  const ext = mime.includes('webm') ? 'webm' : 'mp4';
  const fileName = `yamna-video-${opts.mediaId}.${ext}`;
  const file = new File([blob], fileName, { type: mime });

  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const sharePayload: ShareData = {
    files: [file],
    title: opts.title,
    text: opts.text,
  };

  if (nav && typeof nav.share === 'function' && typeof nav.canShare === 'function' && nav.canShare(sharePayload)) {
    try {
      await nav.share(sharePayload);
      return 'shared';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return 'cancelled';
      }
      // Fall through to full-video download fallback on unsupported target error
    }
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = fileName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 15_000);
  }
  return 'downloaded';
}
