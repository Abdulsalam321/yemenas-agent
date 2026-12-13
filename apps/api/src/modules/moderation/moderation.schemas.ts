import { z } from 'zod';

export const REPORT_TARGET_TYPES = [
  'post',
  'comment',
  'reel',
  'reel_comment',
  'story',
  'user',
  'group',
] as const;

export type ReportTargetType = (typeof REPORT_TARGET_TYPES)[number];

export const REPORT_REASON_CODES = [
  'harassment',
  'hate_speech',
  'spam',
  'nudity_violence',
  'misinformation',
  'impersonation',
  'scam_fraud',
  'copyright',
  'self_harm',
  'other',
] as const;

export type ReportReasonCode = (typeof REPORT_REASON_CODES)[number];

export const REPORT_STATUSES = [
  'open',
  'in_review',
  'resolved_removed',
  'resolved_warned',
  'dismissed',
] as const;

export type ReportStatus = (typeof REPORT_STATUSES)[number];

const numericId = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,19}$/.test(v), 'Invalid numeric identifier');

export const createContentReportSchema = z.object({
  targetType: z.enum(REPORT_TARGET_TYPES),
  targetId: numericId,
  reasonCode: z.enum(REPORT_REASON_CODES),
  details: z
    .string()
    .trim()
    .max(1000)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
});

export const resolveContentReportSchema = z.object({
  status: z.enum(['in_review', 'resolved_removed', 'resolved_warned', 'dismissed']),
  moderatorNote: z
    .string()
    .trim()
    .max(1000)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
});

export type CreateContentReportInput = z.infer<typeof createContentReportSchema>;
export type ResolveContentReportInput = z.infer<typeof resolveContentReportSchema>;
