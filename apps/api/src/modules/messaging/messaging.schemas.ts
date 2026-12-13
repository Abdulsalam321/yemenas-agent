import { z } from 'zod';
import { Errors } from '../../kernel/errors';
import { ConversationCursor, decodeConversationCursor, MessagingFolder } from './messaging.types';

const numericIdRegex = /^\d{1,19}$/;
const idempotencyKeyRegex = /^[a-zA-Z0-9_-]{8,64}$/;

export const numericIdSchema = z.string().regex(numericIdRegex, 'Must be a valid numeric identifier');
export const idempotencyKeySchema = z
  .string()
  .regex(idempotencyKeyRegex, 'Idempotency key must be 8-64 characters of [a-zA-Z0-9_-]');

export const sendMessageSchema = z
  .object({
    bodyText: z
      .string()
      .transform((s) => s.trim())
      .refine((s) => s.length >= 1, { message: 'Message body cannot be empty.' })
      .refine((s) => s.length <= 2000, { message: 'Message body cannot exceed 2000 characters.' })
      .optional(),
    clientMessageId: idempotencyKeySchema.optional(),
    replyToMessageId: numericIdSchema.optional(),
    messageType: z.enum(['text', 'media', 'voice', 'document', 'contact', 'location']).optional().default('text'),
    attachmentIds: z.array(numericIdSchema).min(1).max(10).optional(),
    waveformPeaks: z.array(z.number().int().min(0).max(100)).max(64).optional(),
    contact: z
      .object({
        displayName: z.string().trim().min(1).max(150),
        phoneE164: z.string().trim().regex(/^\+[1-9]\d{6,14}$/, 'Invalid E.164 phone number').optional(),
        username: z.string().trim().min(2).max(50).optional(),
        userId: numericIdSchema.optional(),
      })
      .strict()
      .optional(),
    confirmedByUser: z.boolean().optional(),
    location: z
      .object({
        lat: z.number().finite().min(-90).max(90),
        lng: z.number().finite().min(-180).max(180),
        label: z.string().trim().max(120).optional(),
        address: z.string().trim().max(250).optional(),
        source: z.enum(['current_once', 'manual_pick']),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.messageType === 'text' && (!val.bodyText || val.bodyText.length < 1)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['bodyText'],
        message: 'Message body cannot be empty.',
      });
    }
    if ((val.messageType === 'media' || val.messageType === 'voice' || val.messageType === 'document') && (!val.attachmentIds || val.attachmentIds.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['attachmentIds'],
        message: 'At least one attachmentId is required.',
      });
    }
    if (val.messageType === 'contact' && (!val.contact || val.confirmedByUser !== true)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['contact'],
        message: 'Explicit contact payload and confirmedByUser=true are required.',
      });
    }
    if (val.messageType === 'location' && !val.location) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['location'],
        message: 'One-time location coordinates are required.',
      });
    }
  });

export const editMessageSchema = z
  .object({
    bodyText: z
      .string()
      .transform((s) => s.trim())
      .refine((s) => s.length >= 1, { message: 'Message body cannot be empty.' })
      .refine((s) => s.length <= 2000, { message: 'Message body cannot exceed 2000 characters.' }),
  })
  .strict();

export const deleteMessageScopeSchema = z.enum(['self', 'everyone']).default('self');

export const setReactionSchema = z
  .object({
    emoji: z.string().trim().min(1).max(32),
  })
  .strict();

export const forwardMessageSchema = z
  .object({
    targetConversationIds: z.array(numericIdSchema).max(5).optional().default([]),
    targetPeerUserIds: z.array(numericIdSchema).max(5).optional().default([]),
    clientMessageIdBase: idempotencyKeySchema.optional(),
  })
  .strict()
  .refine(
    (d) => {
      const total = d.targetConversationIds.length + d.targetPeerUserIds.length;
      return total >= 1 && total <= 5;
    },
    { message: 'Provide between 1 and 5 forwarding targets.' },
  );

export const searchMessagesQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(80),
    cursor: numericIdSchema.optional(),
    limit: z.coerce.number().int().min(1).max(30).optional().default(20),
  })
  .strict();

export const updateConversationPrefsSchema = z
  .object({
    archived: z.boolean().optional(),
    mutedUntil: z.string().datetime().nullable().optional(),
    pinned: z.boolean().optional(),
  })
  .strict()
  .refine((d) => d.archived !== undefined || d.mutedUntil !== undefined || d.pinned !== undefined, {
    message: 'At least one preference field is required.',
  });

export const reportMessageSchema = z
  .object({
    reasonCode: z.enum([
      'harassment',
      'spam',
      'scam',
      'hate_speech',
      'violence',
      'illegal_content',
      'impersonation',
      'other',
    ]),
    details: z.string().trim().max(1000).optional(),
  })
  .strict();

export const createPollSchema = z
  .object({
    question: z.string().trim().min(1).max(300),
    options: z.array(z.string().trim().min(1).max(120)).min(2).max(10),
    allowsMultiple: z.boolean().optional().default(false),
    isAnonymous: z.boolean().optional().default(false),
    closesAt: z.string().datetime().nullable().optional(),
  })
  .strict();

export const votePollSchema = z
  .object({
    optionIds: z.array(numericIdSchema).max(10),
  })
  .strict();

export const createChatEventSchema = z
  .object({
    title: z.string().trim().min(1).max(180),
    description: z.string().trim().max(1000).nullable().optional(),
    startsAt: z.string().datetime(),
    endsAt: z.string().datetime().nullable().optional(),
    timezone: z.string().trim().min(1).max(64),
    locationLabel: z.string().trim().max(200).nullable().optional(),
    locationLat: z.number().finite().min(-90).max(90).nullable().optional(),
    locationLng: z.number().finite().min(-180).max(180).nullable().optional(),
  })
  .strict();

export const updateChatEventSchema = z
  .object({
    title: z.string().trim().min(1).max(180).optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    startsAt: z.string().datetime().optional(),
    endsAt: z.string().datetime().nullable().optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
    locationLabel: z.string().trim().max(200).nullable().optional(),
  })
  .strict();

export const rsvpChatEventSchema = z
  .object({
    status: z.enum(['going', 'maybe', 'declined']),
  })
  .strict();

export const markReadByConversationSchema = z
  .object({
    lastReadMessageId: numericIdSchema,
  })
  .strict();

export const markReadByPeerSchema = z
  .object({
    lastReadMessageId: numericIdSchema.optional(),
  })
  .strict();

export const acceptRequestSchema = z
  .object({
    markAsRead: z.boolean().optional().default(true),
  })
  .strict();

const listConversationsRawSchema = z
  .object({
    folder: z.enum(['inbox', 'requests']).optional().default('inbox'),
    unreadOnly: z.enum(['true', 'false']).optional(),
    q: z.string().trim().max(80).optional(),
    cursor: z.string().trim().min(1).max(512).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional().default(25),
  })
  .strict();

export interface ParsedListConversationsQuery {
  folder: MessagingFolder;
  unreadOnly: boolean;
  q: string | null;
  cursor: ConversationCursor | null;
  limit: number;
}

export function parseListConversationsQuery(
  rawQuery: Record<string, unknown>,
  forcedFolder?: MessagingFolder,
): ParsedListConversationsQuery {
  const cleaned = Object.fromEntries(
    Object.entries(rawQuery).filter(([, v]) => v !== undefined && v !== ''),
  );
  const parsed = listConversationsRawSchema.parse(cleaned);
  return {
    folder: forcedFolder ?? parsed.folder,
    unreadOnly: parsed.unreadOnly === 'true',
    q: parsed.q && parsed.q.length > 0 ? parsed.q : null,
    cursor: parsed.cursor ? decodeConversationCursor(parsed.cursor) : null,
    limit: parsed.limit,
  };
}

const listMessagesRawSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).optional(),
    beforeId: numericIdSchema.optional(),
    sinceId: numericIdSchema.optional(),
  })
  .strict();

export interface ParsedListMessagesQuery {
  limit: number;
  beforeId: string | null;
  sinceId: string | null;
}

export function parseListMessagesQuery(rawQuery: Record<string, unknown>): ParsedListMessagesQuery {
  const cleaned = Object.fromEntries(
    Object.entries(rawQuery).filter(([, v]) => v !== undefined && v !== ''),
  );
  const parsed = listMessagesRawSchema.parse(cleaned);
  if (parsed.beforeId && parsed.sinceId) {
    throw Errors.validation([
      { path: 'sinceId', message: 'Cannot combine beforeId (backward) and sinceId (forward) pagination.' },
    ]);
  }
  const defaultLimit = parsed.sinceId ? 100 : 40;
  return {
    limit: parsed.limit ?? defaultLimit,
    beforeId: parsed.beforeId ?? null,
    sinceId: parsed.sinceId ?? null,
  };
}

export function resolveIdempotencyKey(
  bodyClientMessageId: string | undefined,
  headerValue: string | undefined,
): string | null {
  const trimmedHeader = headerValue !== undefined ? headerValue.trim() : undefined;
  let validatedHeader: string | undefined;
  if (trimmedHeader !== undefined && trimmedHeader.length > 0) {
    const parsed = idempotencyKeySchema.safeParse(trimmedHeader);
    if (!parsed.success) {
      throw Errors.validation([
        { path: 'Idempotency-Key', message: 'Invalid Idempotency-Key header format.' },
      ]);
    }
    validatedHeader = parsed.data;
  }

  if (bodyClientMessageId && validatedHeader && bodyClientMessageId !== validatedHeader) {
    throw Errors.validation([
      { path: 'clientMessageId', message: 'clientMessageId must match Idempotency-Key header when both are provided.' },
    ]);
  }

  return bodyClientMessageId ?? validatedHeader ?? null;
}
