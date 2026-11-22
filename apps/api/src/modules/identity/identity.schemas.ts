import { z } from 'zod';

const strongPasswordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters long')
  .max(128, 'Password must be at most 128 characters long')
  .refine((val) => /[a-z]/.test(val) && /[A-Z]/.test(val) && /\d/.test(val), {
    message: 'Password must include uppercase, lowercase, and numeric characters',
  });

const e164PhoneSchema = z
  .string()
  .trim()
  .regex(/^\+[1-9][0-9]{7,14}$/, 'Phone must be in E.164 international format (e.g. +967771234567)');

export const registerSchema = z
  .object({
    fullName: z.string().trim().min(2).max(150),
    username: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_]{3,50}$/, 'Username must be 3-50 alphanumeric or underscore characters'),
    email: z.string().trim().email().max(255),
    phoneE164: e164PhoneSchema.optional(),
    password: strongPasswordSchema,
    birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'birthDate must be YYYY-MM-DD'),
    gender: z.enum(['male', 'female', 'unspecified']).optional(),
    preferredLanguage: z.enum(['ar', 'en']).default('ar'),
    acceptRules: z.literal(true, {
      errorMap: () => ({ message: 'You must accept the community rules and privacy policy.' }),
    }),
  })
  .strict();

export const requestPhoneOtpSchema = z
  .object({
    phoneE164: e164PhoneSchema,
  })
  .strict();

export const confirmPhoneOtpSchema = z
  .object({
    phoneE164: e164PhoneSchema,
    code: z.string().trim().regex(/^\d{6}$/, 'OTP code must be 6 digits'),
  })
  .strict();

export const requestEmailVerifySchema = z
  .object({
    email: z.string().trim().email().max(255),
  })
  .strict();

export const confirmEmailVerifySchema = z
  .object({
    email: z.string().trim().email().max(255),
    token: z.string().trim().min(16).max(200),
  })
  .strict();

export const loginSchema = z
  .object({
    identifier: z.string().trim().min(3).max(255),
    password: z.string().min(1).max(128),
    totpCode: z.string().trim().regex(/^\d{6}$/).optional(),
    recoveryCode: z.string().trim().min(6).max(32).optional(),
  })
  .strict();

export const refreshSchema = z
  .object({
    refreshToken: z.string().trim().min(20).max(300),
  })
  .strict();

export const logoutSchema = z
  .object({
    allSessions: z.boolean().optional().default(false),
  })
  .strict();

export const forgotPasswordSchema = z
  .object({
    channel: z.enum(['email', 'phone']),
    target: z.string().trim().min(3).max(255),
  })
  .strict();

export const resetPasswordSchema = z
  .object({
    channel: z.enum(['email', 'phone']),
    target: z.string().trim().min(3).max(255),
    token: z.string().trim().min(6).max(200),
    newPassword: strongPasswordSchema,
  })
  .strict();

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: strongPasswordSchema,
  })
  .strict();

export const enable2faSchema = z
  .object({
    totpCode: z.string().trim().regex(/^\d{6}$/, 'TOTP code must be 6 digits'),
  })
  .strict();

export const disable2faSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    totpCode: z.string().trim().regex(/^\d{6}$/).optional(),
    recoveryCode: z.string().trim().min(6).max(32).optional(),
  })
  .strict()
  .refine((d) => Boolean(d.totpCode || d.recoveryCode), {
    message: 'Either totpCode or recoveryCode is required to disable 2FA',
  });

export const passwordConfirmSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
  })
  .strict();

export const updateLanguageSchema = z
  .object({
    preferredLanguage: z.enum(['ar', 'en']),
  })
  .strict();
