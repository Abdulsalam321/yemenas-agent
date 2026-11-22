import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import crypto from 'crypto';
import { NextFunction, Request, Response } from 'express';
import net from 'net';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

export interface RequestContext {
  requestId: string;
  ipAddress: string | null;
  userAgent: string | null;
  lang: 'ar' | 'en';
}

export interface AuthContext {
  userId: string;
  sessionId: string;
  accountStatus: string;
  securityVersion?: number;
  roles: string[];
  permissions: string[];
}

export type YamnaRequest = Request & {
  ctx: RequestContext;
  auth?: AuthContext;
};

export function normalizeIpForPostgres(raw: string | undefined): string | null {
  if (!raw) return null;
  const first = raw.split(',')[0].trim();
  const stripped = first.startsWith('::ffff:') ? first.slice(7) : first;
  return net.isIP(stripped) ? stripped : null;
}

export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const existingId = req.header('x-request-id');
  const requestId =
    existingId && /^[a-zA-Z0-9_-]{8,64}$/.test(existingId) ? existingId : `req_${crypto.randomBytes(10).toString('hex')}`;

  const acceptLang = (req.header('accept-language') || 'ar').toLowerCase();
  const lang: 'ar' | 'en' = acceptLang.startsWith('en') ? 'en' : 'ar';

  const rawIp = req.header('x-forwarded-for') || req.ip || req.socket?.remoteAddress;
  const ipAddress = normalizeIpForPostgres(rawIp);
  const ua = req.header('user-agent');

  (req as YamnaRequest).ctx = {
    requestId,
    ipAddress,
    userAgent: ua ? ua.slice(0, 300) : null,
    lang,
  };
  res.setHeader('X-Request-Id', requestId);
  next();
}

export interface EnvelopePayload<T = unknown> {
  __envelopeMeta?: Record<string, unknown>;
  data: T;
}

export function withMeta<T>(data: T, meta: Record<string, unknown>): EnvelopePayload<T> {
  return { __envelopeMeta: meta, data };
}

@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const req = context.switchToHttp().getRequest<YamnaRequest>();
    const requestId = req?.ctx?.requestId ?? 'unknown';

    return next.handle().pipe(
      map((value) => {
        if (value && typeof value === 'object' && '__envelopeMeta' in value && 'data' in value) {
          const wrapped = value as EnvelopePayload;
          return {
            ok: true,
            data: wrapped.data,
            meta: { requestId, ...wrapped.__envelopeMeta },
          };
        }
        return {
          ok: true,
          data: value,
          meta: { requestId },
        };
      }),
    );
  }
}
