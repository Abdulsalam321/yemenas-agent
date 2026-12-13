import { z } from 'zod';

const idString = z.string().regex(/^\d{1,19}$/, 'Must be a numeric identifier');

export const STORY_GRADIENTS = [
  'crimson',
  'sunset',
  'emerald',
  'royal',
  'slate',
  'gold',
  'violet',
  'midnight',
] as const;

export const STORY_AUDIENCES = ['public', 'friends', 'close_friends'] as const;
export const STORY_FONT_STYLES = ['clean', 'bold', 'serif', 'mono'] as const;
export const STORY_REACTIONS = ['like', 'love', 'haha', 'wow', 'sad', 'fire'] as const;

export const createStorySchema = z
  .object({
    caption: z.string().trim().max(500).optional(),
    mediaAssetId: idString.optional(),
    bgGradient: z.enum(STORY_GRADIENTS).optional().default('crimson'),
    audience: z.enum(STORY_AUDIENCES).optional().default('public'),
    fontStyle: z.enum(STORY_FONT_STYLES).optional().default('clean'),
    stickerText: z.string().trim().max(100).optional().nullable(),
    allowReplies: z.boolean().optional().default(true),
  })
  .strict()
  .refine((d) => Boolean((d.caption && d.caption.length > 0) || d.mediaAssetId), {
    message: 'Story must include text caption or media.',
  });

export const reactStorySchema = z
  .object({
    reactionType: z.enum(STORY_REACTIONS),
  })
  .strict();

export const replyStorySchema = z
  .object({
    bodyText: z.string().trim().min(1).max(1000),
  })
  .strict();

export const createEventSchema = z
  .object({
    title: z.string().trim().min(2).max(180),
    description: z.string().trim().max(2000).optional(),
    locationText: z.string().trim().min(2).max(180),
    startsAt: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}/)),
    category: z.enum(['event', 'occasion', 'community']).optional().default('event'),
    coverMediaId: idString.optional(),
  })
  .strict();

export const rsvpEventSchema = z
  .object({
    status: z.enum(['going', 'interested', 'none']),
  })
  .strict();
