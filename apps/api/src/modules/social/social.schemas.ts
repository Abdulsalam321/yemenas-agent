import { z } from 'zod';

const idString = z.string().regex(/^\d{1,19}$/, 'Must be a numeric identifier');

const nullableShortText = (maxLen: number) =>
  z
    .string()
    .trim()
    .max(maxLen)
    .nullable()
    .optional()
    .transform((v) => (v === '' ? null : v));

export const updateProfileSchema = z
  .object({
    fullName: z.string().trim().min(2).max(150).optional(),
    bio: nullableShortText(300),
    avatarMediaId: idString.nullable().optional(),
    coverMediaId: idString.nullable().optional(),
    city: nullableShortText(100),
    hometown: nullableShortText(100),
    workTitle: nullableShortText(140),
    education: nullableShortText(160),
    relationshipStatus: z
      .enum(['single', 'in_relationship', 'engaged', 'married', 'complicated', 'prefer_not_to_say'])
      .nullable()
      .optional(),
    profileCategory: nullableShortText(80),
    pinnedPostId: idString.nullable().optional(),
    websiteUrl: z
      .string()
      .trim()
      .max(255)
      .nullable()
      .optional()
      .transform((v) => (v === '' ? null : v))
      .refine((v) => v === undefined || v === null || /^https?:\/\/.+/i.test(v), {
        message: 'Website must start with http:// or https://',
      }),
    accountVisibility: z.enum(['public', 'private']).optional(),
  })
  .strict()
  .refine(
    (d) =>
      d.fullName !== undefined ||
      d.bio !== undefined ||
      d.avatarMediaId !== undefined ||
      d.coverMediaId !== undefined ||
      d.city !== undefined ||
      d.hometown !== undefined ||
      d.workTitle !== undefined ||
      d.education !== undefined ||
      d.relationshipStatus !== undefined ||
      d.profileCategory !== undefined ||
      d.pinnedPostId !== undefined ||
      d.websiteUrl !== undefined ||
      d.accountVisibility !== undefined,
    {
      message: 'At least one field must be provided',
    },
  );

export const updatePrivacySchema = z
  .object({
    whoCanSendFriendRequests: z.enum(['everyone', 'friends_of_friends', 'no_one']).optional(),
    whoCanMessage: z.enum(['everyone', 'friends_only', 'message_requests']).optional(),
    whoCanSeeFriendsList: z.enum(['public', 'friends', 'only_me']).optional(),
    defaultPostAudience: z.enum(['public', 'followers', 'friends', 'only_me']).optional(),
    showOnlinePresence: z.boolean().optional(),
    whoCanSeeLastSeen: z.enum(['friends', 'nobody']).optional(),
    sendReadReceipts: z.boolean().optional(),
    whoCanCall: z.enum(['friends_only', 'accepted_chats', 'no_one']).optional(),
  })
  .strict()
  .refine((d) => Object.values(d).some((v) => v !== undefined), {
    message: 'At least one privacy setting must be provided',
  });

export const sendFriendRequestSchema = z
  .object({
    targetUserId: idString,
  })
  .strict();

export const friendRequestDirectionSchema = z.enum(['incoming', 'outgoing']).default('incoming');
