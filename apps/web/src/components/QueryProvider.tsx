'use client';

import { QueryClientProvider } from '@tanstack/react-query';
import React, { useEffect, useRef, useState } from 'react';
import { authSession } from '../lib/api';
import { clearMediaBlobCache } from '../lib/media-cache';
import {
  clearUserQueryCache,
  createYamnaQueryClient,
  decodeJwtSubjectHint,
} from '../lib/query-client';

/**
 * Client-side TanStack Query v5 provider with strict session isolation:
 *  - Instantiates a fresh QueryClient per client mount via `useState` (no SSR cross-request sharing).
 *  - Automatically cancels & clears all user-scoped query data on logout, session revocation,
 *    or cross-tab account switch.
 */
export function QueryProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(() => createYamnaQueryClient());
  const activeSubjectRef = useRef<string | null>(
    decodeJwtSubjectHint(authSession.getAccessToken()),
  );

  useEffect(() => {
    const unsubscribe = authSession.subscribe((ev) => {
      if (ev.type === 'session_cleared') {
        activeSubjectRef.current = null;
        void clearUserQueryCache(queryClient);
        clearMediaBlobCache();
        return;
      }

      if (ev.type === 'tokens_updated') {
        const nextSub = decodeJwtSubjectHint(ev.accessToken);
        const prevSub = activeSubjectRef.current;
        if (prevSub && nextSub && prevSub !== nextSub) {
          // Different user authenticated (e.g., cross-tab account switch) -> wipe previous user's cache immediately
          void clearUserQueryCache(queryClient);
          clearMediaBlobCache();
        }
        if (nextSub) {
          activeSubjectRef.current = nextSub;
        }
      }
    });

    return () => {
      unsubscribe();
    };
  }, [queryClient]);

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
