import { Inject, Injectable } from '@nestjs/common';
import { Algorithm, hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { AppConfig } from './config';

export const APP_CONFIG = Symbol('APP_CONFIG');

export interface AccessTokenPayload {
  sub: string;
  sid: string;
  ver: number;
  jti: string;
  exp?: number;
}

export interface MediaStreamTicketPayload {
  typ: 'media_stream';
  mid: string;
  sub: string;
  sid: string;
  ver: number;
  jti: string;
}

@Injectable()
export class CryptoService {
  private readonly totpKey: Buffer;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.totpKey = Buffer.from(config.totpEncryptionKeyHex, 'hex');
    if (this.totpKey.length !== 32) {
      throw new Error('TOTP encryption key must decode to exactly 32 bytes (AES-256).');
    }
  }

  /**
   * OWASP / NFR-01 minimum parameters:
   * Argon2id, memory = 19 MiB (19456 KiB), timeCost = 2, parallelism = 1, outputLen = 32
   */
  async hashPassword(plain: string): Promise<string> {
    return argon2Hash(plain, {
      algorithm: Algorithm.Argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
      outputLen: 32,
    });
  }

  async verifyPassword(hashStr: string, plain: string): Promise<boolean> {
    try {
      return await argon2Verify(hashStr, plain);
    } catch {
      return false;
    }
  }

  hmacSha256(value: string): string {
    return crypto.createHmac('sha256', this.config.tokenHmacSecret).update(value).digest('hex');
  }

  timingSafeEqualHex(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    try {
      return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
    } catch {
      return false;
    }
  }

  generateOtp6(): string {
    return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  }

  generateOpaqueToken(bytes = 32): string {
    return crypto.randomBytes(bytes).toString('base64url');
  }

  generateUuid(): string {
    return crypto.randomUUID();
  }

  generateRecoveryCodes(count = 8): string[] {
    const codes: string[] = [];
    for (let i = 0; i < count; i++) {
      const raw = crypto.randomBytes(5).toString('hex').toUpperCase();
      codes.push(`${raw.slice(0, 5)}-${raw.slice(5, 10)}`);
    }
    return codes;
  }

  encryptAes256Gcm(plaintext: string): { ciphertext: string; iv: string; tag: string } {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.totpKey, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      ciphertext: encrypted.toString('base64'),
      iv: iv.toString('hex'),
      tag: tag.toString('hex'),
    };
  }

  decryptAes256Gcm(ciphertext: string, ivHex: string, tagHex: string): string {
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.totpKey, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64')), decipher.final()]);
    return decrypted.toString('utf8');
  }

  signAccessToken(payload: Omit<AccessTokenPayload, 'jti' | 'exp'>): string {
    const fullPayload: Omit<AccessTokenPayload, 'exp'> = {
      ...payload,
      jti: crypto.randomUUID(),
    };
    return jwt.sign(fullPayload, this.config.jwtAccessSecret, {
      algorithm: 'HS256',
      expiresIn: this.config.accessTokenTtlSeconds,
      issuer: 'yamna-api',
      audience: 'yamna-clients',
    });
  }

  verifyAccessToken(token: string): AccessTokenPayload | null {
    try {
      const decoded = jwt.verify(token, this.config.jwtAccessSecret, {
        algorithms: ['HS256'],
        issuer: 'yamna-api',
        audience: 'yamna-clients',
      });
      if (typeof decoded !== 'object' || decoded === null) return null;
      const p = decoded as Partial<AccessTokenPayload>;
      if (!p.sub || !p.sid || typeof p.ver !== 'number' || !p.jti) return null;
      return p as AccessTokenPayload;
    } catch {
      return null;
    }
  }

  /**
   * Mints a short-lived, single-media, session-bound signed streaming ticket.
   * Uses a dedicated JWT audience (`yamna-media-stream`) and `typ: 'media_stream'`
   * so it can NEVER be accepted as a general API Bearer token (and vice versa).
   */
  signMediaStreamTicket(
    payload: Omit<MediaStreamTicketPayload, 'typ' | 'jti'>,
    ttlSeconds = 300,
  ): string {
    const fullPayload: MediaStreamTicketPayload = {
      ...payload,
      typ: 'media_stream',
      jti: crypto.randomUUID(),
    };
    return jwt.sign(fullPayload, this.config.jwtAccessSecret, {
      algorithm: 'HS256',
      expiresIn: ttlSeconds,
      issuer: 'yamna-api',
      audience: 'yamna-media-stream',
    });
  }

  verifyMediaStreamTicket(ticket: string): MediaStreamTicketPayload | null {
    try {
      const decoded = jwt.verify(ticket, this.config.jwtAccessSecret, {
        algorithms: ['HS256'],
        issuer: 'yamna-api',
        audience: 'yamna-media-stream',
      });
      if (typeof decoded !== 'object' || decoded === null) return null;
      const p = decoded as Partial<MediaStreamTicketPayload>;
      if (
        p.typ !== 'media_stream' ||
        typeof p.mid !== 'string' ||
        !p.mid ||
        typeof p.sub !== 'string' ||
        !p.sub ||
        typeof p.sid !== 'string' ||
        !p.sid ||
        typeof p.ver !== 'number' ||
        typeof p.jti !== 'string' ||
        !p.jti
      ) {
        return null;
      }
      return p as MediaStreamTicketPayload;
    } catch {
      return null;
    }
  }
}
