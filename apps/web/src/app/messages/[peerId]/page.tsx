'use client';

import YamnaHomePage from '../../page';

/**
 * Canonical App Router entrypoint for `/messages/[peerId]` (Phase 2D-Finish).
 * Deep-links directly into the conversation with the specified numeric peerId
 * (never exposing message text or private data in URL query parameters).
 */
export default function DirectMessageThreadRoutePage() {
  return <YamnaHomePage />;
}
