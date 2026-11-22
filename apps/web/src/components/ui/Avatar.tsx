'use client';

import React from 'react';
import { getInitials } from '../../lib/format';
import { useMediaBlobUrl } from '../../lib/media-cache';

export interface AvatarProps {
  name: string;
  mediaId?: string | null;
  token?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  goldRing?: boolean;
  verified?: boolean;
  online?: boolean;
  className?: string;
}

export function Avatar({
  name,
  mediaId,
  token,
  size = 'md',
  goldRing = false,
  verified = false,
  online = false,
  className = '',
}: AvatarProps) {
  const blobUrl = useMediaBlobUrl(mediaId, token);

  return (
    <span className={`ds-avatar-wrap ${className}`}>
      <span
        className={`avatar ${size !== 'md' ? size : ''} ${goldRing ? 'gold-ring' : ''}`}
        aria-hidden={!blobUrl}
      >
        {blobUrl ? (
          <img src={blobUrl} alt={name} className="ds-avatar-img" />
        ) : (
          getInitials(name)
        )}
      </span>
      {online && <span className="ds-avatar-online" />}
      {verified && !online && <span className="ds-avatar-verified" title="Verified">✓</span>}
    </span>
  );
}
