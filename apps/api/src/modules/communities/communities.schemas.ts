import { z } from 'zod';

const idString = z.string().regex(/^\d{1,19}$/, 'Must be a numeric identifier');

export const createGroupSchema = z
  .object({
    name: z.string().trim().min(2).max(150),
    description: z.string().trim().max(2000).optional(),
    privacyType: z.enum(['public', 'private']).default('public'),
    visibility: z.enum(['visible', 'hidden']).optional().default('visible'),
    category: z.string().trim().max(80).optional(),
    locationText: z.string().trim().max(120).optional(),
    coverMediaId: idString.nullable().optional(),
    requirePostApproval: z.boolean().optional().default(false),
    allowAnonymousPosts: z.boolean().optional().default(true),
  })
  .strict();

export const updateGroupSchema = z
  .object({
    name: z.string().trim().min(2).max(150).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    privacyType: z.enum(['public', 'private']).optional(),
    visibility: z.enum(['visible', 'hidden']).optional(),
    category: z.string().trim().max(80).nullable().optional(),
    locationText: z.string().trim().max(120).nullable().optional(),
    coverMediaId: idString.nullable().optional(),
    requirePostApproval: z.boolean().optional(),
    allowAnonymousPosts: z.boolean().optional(),
  })
  .strict();

export const updateGroupMemberRoleSchema = z
  .object({
    memberRole: z.enum(['member', 'moderator', 'admin']),
  })
  .strict();

export const createGroupRuleSchema = z
  .object({
    title: z.string().trim().min(2).max(160),
    description: z.string().trim().max(1000).optional(),
  })
  .strict();

export const groupPollInputSchema = z
  .object({
    question: z.string().trim().min(2).max(300),
    options: z.array(z.string().trim().min(1).max(160)).min(2).max(6),
    allowMultiple: z.boolean().optional().default(false),
  })
  .strict();

export const createCommunityPostSchema = z
  .object({
    bodyText: z.string().trim().max(5000).optional().default(''),
    mediaAssetIds: z.array(idString).max(10).optional().default([]),
    isAnonymous: z.boolean().optional().default(false),
    isPinned: z.boolean().optional().default(false),
    poll: groupPollInputSchema.optional(),
  })
  .strict()
  .refine(
    (v) => v.bodyText.trim().length > 0 || v.mediaAssetIds.length > 0 || Boolean(v.poll),
    { message: 'Post must contain text, media, or a poll.' },
  );

export const pinGroupPostSchema = z
  .object({
    pinned: z.boolean(),
  })
  .strict();

export const voteGroupPollSchema = z
  .object({
    optionId: idString,
  })
  .strict();

export const createGroupEventSchema = z
  .object({
    title: z.string().trim().min(2).max(180),
    description: z.string().trim().max(2000).optional(),
    locationText: z.string().trim().min(2).max(180),
    startsAt: z.string().datetime(),
    category: z.enum(['event', 'occasion', 'community']).optional().default('community'),
  })
  .strict();

export const createPageSchema = z
  .object({
    pageName: z.string().trim().min(2).max(160),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9][a-z0-9-]{2,79}$/, 'Slug must be 3-80 lowercase letters, digits, or hyphens'),
    description: z.string().trim().max(2000).optional(),
    category: z.string().trim().max(80).optional(),
  })
  .strict();

export const assignPageAdminSchema = z
  .object({
    userId: idString,
    adminRole: z.enum(['owner', 'editor', 'moderator']).default('editor'),
  })
  .strict();
