import { z } from 'zod';

const idString = z.string().regex(/^\d{1,19}$/, 'Must be a numeric identifier');

export const REEL_DURATION_MAX_SECONDS = 180;
export const REEL_DURATION_MIN_SECONDS = 1;
export const REEL_DURATION_ERROR_AR = 'عذراً، لا يمكن أن تتجاوز مدة الريلز 3 دقائق.';

export const reelAudienceSchema = z.enum(['public', 'followers', 'friends', 'only_me']);
export const reelAspectRatioSchema = z.enum(['9:16', '16:9', '1:1', '4:5']).default('9:16');
export const reelReactionTypeSchema = z.enum(['like', 'love', 'haha', 'wow', 'sad', 'angry']);
export const likeReelSchema = z
  .object({
    reactionType: reelReactionTypeSchema.optional().default('like'),
  })
  .strict();
export const reelReportReasonSchema = z.enum([
  'spam',
  'harassment',
  'hate_speech',
  'misinformation',
  'inappropriate',
  'copyright',
  'other',
]);

function normalizeHashtags(raw: string[] | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const item of raw) {
    const tag = item.trim().replace(/^#+/, '').replace(/\s+/g, '_').slice(0, 50);
    if (tag.length >= 1) {
      const key = tag.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        clean.push(tag);
      }
    }
    if (clean.length >= 15) break;
  }
  return clean;
}

export const createReelSchema = z
  .object({
    videoMediaId: idString,
    coverMediaId: idString.nullable().optional(),
    caption: z
      .string()
      .trim()
      .max(2000)
      .nullable()
      .optional()
      .transform((v) => (v === '' ? null : v)),
    hashtags: z
      .array(z.string().trim().min(1).max(60))
      .max(20)
      .optional()
      .transform((arr) => normalizeHashtags(arr)),
    audioTitle: z
      .string()
      .trim()
      .max(140)
      .nullable()
      .optional()
      .transform((v) => (v === '' ? null : v)),
    durationSeconds: z
      .number()
      .int()
      .min(REEL_DURATION_MIN_SECONDS, 'Video duration must be at least 1 second.')
      .max(REEL_DURATION_MAX_SECONDS, REEL_DURATION_ERROR_AR),
    aspectRatio: reelAspectRatioSchema.optional(),
    audience: reelAudienceSchema.default('public'),
    status: z.enum(['published', 'draft']).default('published'),
    idempotencyKey: z.string().trim().min(6).max(120).optional(),
  })
  .strict();

export const updateReelSchema = z
  .object({
    caption: z
      .string()
      .trim()
      .max(2000)
      .nullable()
      .optional()
      .transform((v) => (v === '' ? null : v)),
    hashtags: z
      .array(z.string().trim().min(1).max(60))
      .max(20)
      .optional()
      .transform((arr) => (arr === undefined ? undefined : normalizeHashtags(arr))),
    audioTitle: z
      .string()
      .trim()
      .max(140)
      .nullable()
      .optional()
      .transform((v) => (v === '' ? null : v)),
    coverMediaId: idString.nullable().optional(),
    audience: reelAudienceSchema.optional(),
    status: z.enum(['published', 'draft']).optional(),
  })
  .strict()
  .refine(
    (d) =>
      d.caption !== undefined ||
      d.hashtags !== undefined ||
      d.audioTitle !== undefined ||
      d.coverMediaId !== undefined ||
      d.audience !== undefined ||
      d.status !== undefined,
    { message: 'At least one field must be provided to update the Reel.' },
  );

export const createReelCommentSchema = z
  .object({
    commentText: z.string().trim().min(1).max(1000),
    parentCommentId: idString.optional(),
  })
  .strict();

export const editReelCommentSchema = z
  .object({
    commentText: z.string().trim().min(1).max(1000),
  })
  .strict();

export const recordReelViewSchema = z
  .object({
    watchSeconds: z.number().int().min(0).max(3600).default(1),
    completed: z.boolean().default(false),
    isReplay: z.boolean().default(false),
  })
  .strict();

export const shareReelSchema = z
  .object({
    crossPostToFeed: z.boolean().default(false),
    caption: z.string().trim().max(500).optional(),
  })
  .strict();

export const reportReelSchema = z
  .object({
    reasonCode: reelReportReasonSchema,
    details: z
      .string()
      .trim()
      .max(500)
      .nullable()
      .optional()
      .transform((v) => (v === '' ? null : v)),
  })
  .strict();
