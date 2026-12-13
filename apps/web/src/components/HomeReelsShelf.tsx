'use client';

import { useQuery } from '@tanstack/react-query';
import React, { useMemo, useRef, useState } from 'react';
import { useLiveRoomSubscriptions } from '../hooks/useLiveRoomSubscriptions';
import { apiRequest } from '../lib/api';
import { formatCompactCount } from '../lib/format';
import { Lang } from '../lib/i18n';
import { useMediaBlobUrl } from '../lib/media-cache';
import { queryKeys } from '../lib/query-keys';
import { isPlainLeftClick, tabToHref } from '../lib/routes';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  PlayIcon,
  ReelsIcon,
  XIcon,
} from './Icons';
import { ReelDto } from './reels/types';
import { Avatar } from './ui/Avatar';

const FALLBACK_REEL_GRADIENTS = [
  'linear-gradient(155deg, #8F0D32 0%, #D91E48 52%, #1E0A14 100%)',
  'linear-gradient(155deg, #1B3A6B 0%, #2B6CB0 52%, #0F172A 100%)',
  'linear-gradient(155deg, #134E4A 0%, #0D9488 52%, #0B1918 100%)',
  'linear-gradient(155deg, #581C87 0%, #9333EA 52%, #1A0B2E 100%)',
];

function ReelShelfCard({
  reel,
  index,
  token,
  lang,
  onOpen,
}: {
  reel: ReelDto;
  index: number;
  token: string;
  lang: Lang;
  onOpen: (reelId: string) => void;
}) {
  const coverUrl = useMediaBlobUrl(reel.coverMediaId, token);
  const bg = FALLBACK_REEL_GRADIENTS[index % FALLBACK_REEL_GRADIENTS.length];

  return (
    <a
      href={`/reels/${reel.id}`}
      className="fb-reel-shelf-tile"
      style={{ background: bg }}
      onClick={(e) => {
        if (!isPlainLeftClick(e)) return;
        e.preventDefault();
        onOpen(reel.id);
      }}
    >
      {coverUrl && <img src={coverUrl} alt="" className="fb-reel-shelf-img" loading="lazy" />}
      <div className="fb-reel-shelf-scrim" />

      <div className="fb-reel-shelf-top">
        <Avatar
          name={reel.author.fullName}
          mediaId={reel.author.avatarMediaId}
          token={token}
          size="xs"
        />
        <span className="fb-reel-shelf-author" dir="auto">{reel.author.fullName}</span>
      </div>

      <span className="fb-reel-shelf-play-pill" aria-hidden="true">
        <PlayIcon size={16} />
      </span>

      <div className="fb-reel-shelf-bottom">
        {reel.caption && (
          <div className="fb-reel-shelf-caption" dir="auto">{reel.caption}</div>
        )}
        <div className="fb-reel-shelf-views">
          <PlayIcon size={11} />
          <span>{formatCompactCount(reel.viewsCount, lang)}</span>
        </div>
      </div>
    </a>
  );
}

export interface HomeReelsShelfProps {
  lang: Lang;
  token: string;
  onOpenReel: (reelId?: string | null) => void;
}

export function HomeReelsShelf({ lang, token, onOpenReel }: HomeReelsShelfProps) {
  const ar = lang === 'ar';
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [hidden, setHidden] = useState(false);

  const reelsQuery = useQuery<ReelDto[]>({
    queryKey: queryKeys.reels.feed('discover', null, null),
    enabled: Boolean(token),
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<ReelDto[]>('/reels/feed?limit=6', { token, lang, signal });
      return Array.isArray(res.data) ? res.data : [];
    },
  });

  const reels = (reelsQuery.data ?? []).slice(0, 6);
  const liveReelRooms = useMemo(() => reels.map((r) => `reel:${r.id}`), [reels]);
  useLiveRoomSubscriptions(liveReelRooms, 10);
  if (hidden || reels.length === 0) return null;

  const scrollNext = () => {
    if (!rowRef.current) return;
    rowRef.current.scrollBy({ left: ar ? -280 : 280, behavior: 'smooth' });
  };

  return (
    <section
      className="card fb-reels-shelf-card"
      aria-label={ar ? 'ريلز ومقاطع فيديو قصيرة' : 'Reels and short videos'}
      data-fb-reels-shelf="true"
    >
      <header className="fb-reels-shelf-header">
        <div className="fb-reels-shelf-title-wrap">
          <span className="fb-reels-shelf-ico">
            <ReelsIcon size={18} />
          </span>
          <h2>{ar ? 'ريلز ومقاطع فيديو قصيرة' : 'Reels and short videos'}</h2>
        </div>

        <div className="fb-reels-shelf-actions">
          <a
            href={tabToHref('reels')}
            className="fb-reels-shelf-all"
            onClick={(e) => {
              if (!isPlainLeftClick(e)) return;
              e.preventDefault();
              onOpenReel(null);
            }}
          >
            {ar ? 'عرض الكل' : 'See all'}
          </a>
          <button
            type="button"
            className="ds-icon-ghost-btn"
            aria-label={ar ? 'إخفاء قسم الريلز' : 'Hide Reels shelf'}
            title={ar ? 'إخفاء' : 'Hide'}
            onClick={() => setHidden(true)}
          >
            <XIcon size={16} />
          </button>
        </div>
      </header>

      <div className="fb-reels-shelf-viewport">
        <div ref={rowRef} className="fb-reels-shelf-row">
          {reels.map((reel, idx) => (
            <ReelShelfCard
              key={reel.id}
              reel={reel}
              index={idx}
              token={token}
              lang={lang}
              onOpen={(id) => onOpenReel(id)}
            />
          ))}
        </div>

        {reels.length >= 3 && (
          <button
            type="button"
            className="ym-sty-scroll-btn"
            aria-label={ar ? 'المزيد من الريلز' : 'More reels'}
            onClick={scrollNext}
          >
            {ar ? <ChevronLeftIcon size={18} /> : <ChevronRightIcon size={18} />}
          </button>
        )}
      </div>
    </section>
  );
}
