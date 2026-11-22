import { z } from 'zod';

const idString = z.string().regex(/^\d{1,19}$/, 'Must be a numeric identifier');

export const createStorySchema = z
  .object({
    caption: z.string().trim().max(500).optional(),
    mediaAssetId: idString.optional(),
    bgGradient: z.enum(['crimson', 'sunset', 'emerald', 'royal', 'slate']).optional().default('crimson'),
  })
  .strict()
  .refine((d) => Boolean((d.caption && d.caption.length > 0) || d.mediaAssetId), {
    message: 'Story must include text caption or media.',
  });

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

export const sendMessageSchema = z
  .object({
    bodyText: z.string().trim().min(1).max(2000),
  })
  .strict();
