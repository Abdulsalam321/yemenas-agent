import { z } from 'zod';

const idString = z.string().regex(/^\d{1,19}$/, 'Must be a numeric identifier');

export const createPostSchema = z
  .object({
    bodyText: z
      .string()
      .trim()
      .max(5000)
      .optional()
      .transform((v) => (v === '' ? undefined : v)),
    audience: z.enum(['public', 'followers', 'friends', 'only_me']).optional(),
    mediaAssetIds: z.array(idString).max(10, 'Maximum 10 media assets per post').optional().default([]),
    sharedPostId: idString.optional(),
    feelingTag: z.string().trim().max(80).optional(),
    locationTag: z.string().trim().max(100).optional(),
    isLiveAnnouncement: z.boolean().optional().default(false),
  })
  .strict()
  .refine(
    (d) => Boolean(d.bodyText || d.sharedPostId || (d.mediaAssetIds && d.mediaAssetIds.length > 0)),
    { message: 'Post must contain text, at least one media asset, or a shared post.' },
  )
  .refine((d) => !(d.sharedPostId && d.mediaAssetIds && d.mediaAssetIds.length > 0), {
    message: 'A share post cannot attach new media assets simultaneously.',
  });

export const editPostSchema = z
  .object({
    bodyText: z.string().trim().min(1).max(5000),
    audience: z.enum(['public', 'followers', 'friends', 'only_me']).optional(),
  })
  .strict();

export const createCommentSchema = z
  .object({
    commentText: z.string().trim().min(1).max(2000),
    parentCommentId: idString.optional(),
  })
  .strict();

export const editCommentSchema = z
  .object({
    commentText: z.string().trim().min(1).max(2000),
  })
  .strict();

export const reactSchema = z
  .object({
    targetType: z.enum(['post', 'comment']),
    targetId: idString,
    reactionType: z.enum(['like', 'love', 'haha', 'wow', 'sad', 'angry']),
  })
  .strict();

export const updateUserInterestsSchema = z
  .object({
    topics: z.array(z.string().trim().min(1).max(40)).max(10),
  })
  .strict();
