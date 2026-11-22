import { z } from 'zod';

const idString = z.string().regex(/^\d{1,19}$/, 'Must be a numeric identifier');

export const createGroupSchema = z
  .object({
    name: z.string().trim().min(2).max(150),
    description: z.string().trim().max(2000).optional(),
    privacyType: z.enum(['public', 'private']).default('public'),
    requirePostApproval: z.boolean().optional().default(false),
  })
  .strict();

export const updateGroupMemberRoleSchema = z
  .object({
    memberRole: z.enum(['member', 'moderator', 'admin']),
  })
  .strict();

export const createCommunityPostSchema = z
  .object({
    bodyText: z.string().trim().min(1).max(5000),
    mediaAssetIds: z.array(idString).max(10).optional().default([]),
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
