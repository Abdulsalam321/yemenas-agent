import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { ZodError } from 'zod';

export interface AppErrorOptions {
  statusCode: number;
  code: string;
  message: string;
  messageAr: string;
  details?: unknown[];
  retryAfterSeconds?: number;
}

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly messageAr: string;
  public readonly details?: unknown[];
  public readonly retryAfterSeconds?: number;

  constructor(opts: AppErrorOptions) {
    super(opts.message);
    this.name = 'AppError';
    this.statusCode = opts.statusCode;
    this.code = opts.code;
    this.messageAr = opts.messageAr;
    this.details = opts.details;
    this.retryAfterSeconds = opts.retryAfterSeconds;
  }
}

export const Errors = {
  validation: (details: unknown[]) =>
    new AppError({
      statusCode: HttpStatus.BAD_REQUEST,
      code: 'VALIDATION_ERROR',
      message: 'One or more input fields are invalid.',
      messageAr: 'بعض الحقول المدخلة غير صالحة.',
      details,
    }),

  ageUnder18: () =>
    new AppError({
      statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
      code: 'AGE_UNDER_18',
      message: 'Registration is restricted to users aged 18 and older.',
      messageAr: 'التسجيل متاح فقط لمن بلغوا 18 عامًا فأكثر.',
    }),

  selfTarget: () =>
    new AppError({
      statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
      code: 'CANNOT_TARGET_SELF',
      message: 'This action cannot target your own account.',
      messageAr: 'لا يمكن تنفيذ هذه العملية على حسابك نفسه.',
    }),

  userNotFound: () =>
    new AppError({
      statusCode: HttpStatus.NOT_FOUND,
      code: 'USER_NOT_FOUND',
      message: 'User not found.',
      messageAr: 'المستخدم غير موجود.',
    }),

  conflict: (code: string, message: string, messageAr: string) =>
    new AppError({
      statusCode: HttpStatus.CONFLICT,
      code,
      message,
      messageAr,
    }),

  invalidCredentials: () =>
    new AppError({
      statusCode: HttpStatus.UNAUTHORIZED,
      code: 'AUTH_INVALID_CREDENTIALS',
      message: 'Invalid login credentials.',
      messageAr: 'بيانات الدخول غير صحيحة.',
    }),

  unauthorized: (
    code = 'AUTH_UNAUTHORIZED',
    message = 'Authentication is required.',
    messageAr = 'يلزم تسجيل الدخول لإتمام هذه العملية.',
  ) =>
    new AppError({
      statusCode: HttpStatus.UNAUTHORIZED,
      code,
      message,
      messageAr,
    }),

  forbidden: (
    code = 'AUTH_FORBIDDEN',
    message = 'You do not have permission to perform this action.',
    messageAr = 'ليست لديك الصلاحية الكافية لتنفيذ هذه العملية.',
  ) =>
    new AppError({
      statusCode: HttpStatus.FORBIDDEN,
      code,
      message,
      messageAr,
    }),

  notFound: (message = 'Resource not found.', messageAr = 'العنصر المطلوب غير موجود.') =>
    new AppError({
      statusCode: HttpStatus.NOT_FOUND,
      code: 'RESOURCE_NOT_FOUND',
      message,
      messageAr,
    }),

  rateLimited: (code: string, retryAfterSeconds: number, message: string, messageAr: string) =>
    new AppError({
      statusCode: HttpStatus.TOO_MANY_REQUESTS,
      code,
      message,
      messageAr,
      retryAfterSeconds,
    }),
};

export interface StructuredErrorResult {
  statusCode: number;
  error: {
    code: string;
    message: string;
    messageAr: string;
    details?: unknown[];
    retryAfterSeconds?: number;
  };
  isUnexpected: boolean;
}

export function toStructuredErrorPayload(exception: unknown): StructuredErrorResult {
  if (exception instanceof AppError) {
    return {
      statusCode: exception.statusCode,
      error: {
        code: exception.code,
        message: exception.message,
        messageAr: exception.messageAr,
        ...(exception.details ? { details: exception.details } : {}),
        ...(exception.retryAfterSeconds ? { retryAfterSeconds: exception.retryAfterSeconds } : {}),
      },
      isUnexpected: false,
    };
  }

  if (exception instanceof ZodError) {
    return {
      statusCode: HttpStatus.BAD_REQUEST,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'One or more input fields are invalid.',
        messageAr: 'بعض الحقول المدخلة غير صالحة.',
        details: exception.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        })),
      },
      isUnexpected: false,
    };
  }

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const body = exception.getResponse();
    const msg =
      typeof body === 'string'
        ? body
        : typeof body === 'object' && body !== null && 'message' in body
          ? String((body as { message: unknown }).message)
          : exception.message;
    return {
      statusCode: status,
      error: {
        code: `HTTP_${status}`,
        message: msg,
        messageAr: msg,
      },
      isUnexpected: false,
    };
  }

  // PostgreSQL unique/check violation fallback
  const pgErr = exception as { code?: string; constraint?: string; message?: string };
  if (pgErr?.code === '23505') {
    return {
      statusCode: HttpStatus.CONFLICT,
      error: {
        code: 'CONFLICT_DUPLICATE',
        message: 'A record with the provided unique value already exists.',
        messageAr: 'توجد قيمة مطابقة مسجلة مسبقًا في النظام.',
      },
      isUnexpected: false,
    };
  }
  if (pgErr?.code === '23514') {
    return {
      statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
      error: {
        code: 'CONSTRAINT_VIOLATION',
        message: 'Data violates a database integrity rule.',
        messageAr: 'البيانات تخالف أحد قيود سلامة النظام.',
      },
      isUnexpected: false,
    };
  }

  return {
    statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred.',
      messageAr: 'حدث خطأ غير متوقع في الخادم.',
    },
    isUnexpected: true,
  };
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const structured = toStructuredErrorPayload(exception);
    const contextType = host.getType();

    if (contextType !== 'http') {
      if (structured.isUnexpected && process.env.NODE_ENV !== 'test') {
        console.error(`[YAMNA_${String(contextType).toUpperCase()}_ERROR]`, exception);
      }

      if (contextType === 'ws') {
        const client = host.switchToWs().getClient<{ emit?: (event: string, payload: unknown) => void } | undefined>();
        if (client && typeof client.emit === 'function') {
          client.emit('exception', {
            ok: false,
            error: structured.error,
          });
        }
        return;
      }

      throw exception;
    }

    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request & { ctx?: { requestId: string } }>();
    const requestId = req?.ctx?.requestId ?? 'unknown';

    if (!res || typeof res.status !== 'function') {
      return;
    }

    if (structured.isUnexpected && process.env.NODE_ENV !== 'test') {
      console.error('[YAMNA_API_ERROR]', requestId, exception);
    }

    if (structured.error.retryAfterSeconds) {
      res.setHeader('Retry-After', String(structured.error.retryAfterSeconds));
    }

    return res.status(structured.statusCode).json({
      ok: false,
      error: structured.error,
      meta: { requestId },
    });
  }
}
