export type StoryAudience = 'public' | 'friends' | 'close_friends';
export type StoryFontStyle = 'clean' | 'bold' | 'serif' | 'mono';
export type StoryReactionType = 'like' | 'love' | 'haha' | 'wow' | 'sad' | 'fire';

export interface StoryDto {
  id: string;
  author: {
    id: string;
    username: string;
    fullName: string;
    avatarMediaId?: string | null;
  };
  caption: string | null;
  bgGradient: string;
  fontStyle: StoryFontStyle;
  stickerText: string | null;
  audience: StoryAudience;
  allowReplies: boolean;
  mediaAssetId: string | null;
  mediaType: 'image' | 'video' | null;
  viewsCount: number;
  reactionsCount: number;
  viewerReaction: StoryReactionType | null;
  viewerHasSeen: boolean;
  canDelete: boolean;
  isExpired: boolean;
  expiresAt: string;
  createdAt: string;
}

export interface StoryAuthorGroup {
  author: StoryDto['author'];
  stories: StoryDto[]; // Oldest -> newest for natural Facebook slide progression
  latestStory: StoryDto;
  hasUnseen: boolean;
  unseenCount: number;
  isOwn: boolean;
}

export interface StoryViewerItemDto {
  user: {
    id: string;
    username: string;
    fullName: string;
    avatarMediaId?: string | null;
  };
  viewedAt: string;
  reactionType: StoryReactionType | null;
}

export interface StoryViewersResponseDto {
  storyId: string;
  viewsCount: number;
  reactionsCount: number;
  viewers: StoryViewerItemDto[];
}

export const STORY_GRADIENT_KEYS = [
  'crimson',
  'sunset',
  'emerald',
  'royal',
  'gold',
  'violet',
  'midnight',
  'slate',
] as const;

export type StoryGradientKey = (typeof STORY_GRADIENT_KEYS)[number];

export const STORY_GRADIENTS: Record<string, string> = {
  crimson: 'linear-gradient(155deg, #7A0724 0%, #C81038 52%, #470515 100%)',
  sunset: 'linear-gradient(155deg, #8F2B14 0%, #E16A24 52%, #3D140C 100%)',
  emerald: 'linear-gradient(155deg, #094F35 0%, #198A5B 52%, #05261A 100%)',
  royal: 'linear-gradient(155deg, #162559 0%, #2F52B2 52%, #0D1533 100%)',
  gold: 'linear-gradient(155deg, #6E470A 0%, #C98B1E 52%, #3B2405 100%)',
  violet: 'linear-gradient(155deg, #3D1466 0%, #7C2DC9 52%, #1D0933 100%)',
  midnight: 'linear-gradient(155deg, #0D1B2A 0%, #1B3A5C 52%, #070F18 100%)',
  slate: 'linear-gradient(155deg, #232730 0%, #444C5C 52%, #12151B 100%)',
};

export const STORY_REACTIONS_LIST: ReadonlyArray<{
  type: StoryReactionType;
  emoji: string;
  ar: string;
  en: string;
}> = [
  { type: 'like', emoji: '👍', ar: 'أعجبني', en: 'Like' },
  { type: 'love', emoji: '❤️', ar: 'أحببته', en: 'Love' },
  { type: 'haha', emoji: '😂', ar: 'أضحكني', en: 'Haha' },
  { type: 'wow', emoji: '😮', ar: 'أدهشني', en: 'Wow' },
  { type: 'sad', emoji: '😢', ar: 'أحزنني', en: 'Sad' },
  { type: 'fire', emoji: '🔥', ar: 'رائع', en: 'Fire' },
];

export const STORY_REACTION_EMOJI: Record<StoryReactionType, string> = {
  like: '👍',
  love: '❤️',
  haha: '😂',
  wow: '😮',
  sad: '😢',
  fire: '🔥',
};

export const STORY_FONT_OPTIONS: ReadonlyArray<{ id: StoryFontStyle; ar: string; en: string }> = [
  { id: 'clean', ar: 'نظيف', en: 'Clean' },
  { id: 'bold', ar: 'عريض', en: 'Headline' },
  { id: 'serif', ar: 'أدبي', en: 'Classic' },
  { id: 'mono', ar: 'تقني', en: 'Mono' },
];

export const STORY_STICKER_PRESETS: ReadonlyArray<{ ar: string; en: string }> = [
  { ar: '📍 صنعاء، اليمن', en: '📍 Sanaa, Yemen' },
  { ar: '📍 عدن', en: '📍 Aden' },
  { ar: '☕ قهوة يمنية', en: '☕ Yemeni Coffee' },
  { ar: '🔥 لحظة مميزة', en: '🔥 Highlight' },
  { ar: '💻 أعمل على مشروع', en: '💻 Building' },
  { ar: '🌅 صباح الخير', en: '🌅 Good Morning' },
];

export function shortStoryAge(iso: string, ar: boolean): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return ar ? 'الآن' : 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return ar ? `${mins} د` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return ar ? `${hrs} س` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return ar ? `${days} ي` : `${days}d`;
}

export function storyAudienceLabel(audience: StoryAudience, ar: boolean): string {
  if (audience === 'friends') return ar ? 'الأصدقاء' : 'Friends';
  if (audience === 'close_friends') return ar ? 'أصدقاء مقربون' : 'Close Friends';
  return ar ? 'عام' : 'Public';
}

export function groupStoriesByAuthor(stories: StoryDto[], currentUserId?: string): StoryAuthorGroup[] {
  const byAuthor = new Map<string, StoryDto[]>();
  for (const s of stories) {
    const arr = byAuthor.get(s.author.id) ?? [];
    arr.push(s);
    byAuthor.set(s.author.id, arr);
  }

  const groups: StoryAuthorGroup[] = [];
  for (const [authorId, rawSlides] of byAuthor.entries()) {
    // Chronological order (oldest -> newest) inside each author's story sequence
    const sorted = [...rawSlides].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
    const latestStory = sorted[sorted.length - 1];
    const unseenCount = sorted.filter((s) => !s.viewerHasSeen).length;
    groups.push({
      author: latestStory.author,
      stories: sorted,
      latestStory,
      hasUnseen: unseenCount > 0,
      unseenCount,
      isOwn: Boolean(currentUserId && authorId === currentUserId),
    });
  }

  // Sort: Own story first -> Unseen stories -> Most recent story first
  groups.sort((a, b) => {
    if (a.isOwn !== b.isOwn) return a.isOwn ? -1 : 1;
    if (a.hasUnseen !== b.hasUnseen) return a.hasUnseen ? -1 : 1;
    return new Date(b.latestStory.createdAt).getTime() - new Date(a.latestStory.createdAt).getTime();
  });

  return groups;
}
