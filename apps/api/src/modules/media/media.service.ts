import { Inject, Injectable } from '@nestjs/common';
import crypto from 'crypto';
import fs from 'fs';
import { CryptoService } from '../../kernel/crypto.service';
import { DatabaseService } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { AuthContext } from '../../kernel/request-context';
import { AuthorizationService } from '../authorization/authorization.service';
import { PostAudience, RebacService } from '../authorization/rebac.service';
import { SessionAuthenticatorService } from '../authorization/session-authenticator.service';
import { detectMediaByMagicBytes, extractVideoDurationSeconds, stripImageMetadata } from './media.binary';
import { ByteRangeOptions, LocalDiskStorageAdapter } from './storage.adapter';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_VIDEO_BYTES = 50 * 1024 * 1024; // 50 MB (NFR-07)
const MAX_VIDEO_DURATION_SECONDS = 180; // 3 minutes (NFR-07)
export const DEFAULT_STREAM_TICKET_TTL_SECONDS = 300; // 5 minutes (live session & ReBAC re-verified on every Range request)

export interface MediaAssetDto {
  id: string;
  ownerUserId: string;
  mediaType: 'image' | 'video';
  mimeType: string;
  fileSizeBytes: number;
  durationSeconds: number | null;
  exifStripped: boolean;
  url: string;
  createdAt: string;
}

export interface MediaStreamTicketDto {
  mediaId: string;
  ticket: string;
  streamUrl: string;
  ttlSeconds: number;
  expiresAt: string;
  mimeType: string;
  fileSizeBytes: number;
}

export interface AuthorizedMediaStreamResource {
  mediaId: string;
  mediaType: 'image' | 'video' | 'audio' | 'document';
  scope: 'general' | 'chat';
  mimeType: string;
  originalFilename: string | null;
  totalLength: number;
  openStream: (range?: ByteRangeOptions) => fs.ReadStream;
}

interface MediaAssetRow {
  id: string | number;
  owner_user_id: string | number;
  storage_key: string;
  media_type: 'image' | 'video' | 'audio' | 'document';
  mime_type: string;
  original_filename?: string | null;
  scope?: 'general' | 'chat';
  scan_status?: 'not_required' | 'pending' | 'scanning' | 'clean' | 'quarantined' | 'scan_failed';
  thumbnail_storage_key?: string | null;
  file_size_bytes: string | number;
  duration_seconds: number | null;
  exif_stripped: boolean;
  created_at: string | Date;
}

@Injectable()
export class MediaService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(LocalDiskStorageAdapter) private readonly storage: LocalDiskStorageAdapter,
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
    @Inject(RebacService) private readonly rebac: RebacService,
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(SessionAuthenticatorService) private readonly sessionAuth: SessionAuthenticatorService,
  ) {}

  toDto(row: MediaAssetRow): MediaAssetDto {
    const id = String(row.id);
    return {
      id,
      ownerUserId: String(row.owner_user_id),
      mediaType: (row.media_type === 'video' ? 'video' : 'image'),
      mimeType: row.mime_type,
      fileSizeBytes: Number(row.file_size_bytes),
      durationSeconds: row.duration_seconds,
      exifStripped: Boolean(row.exif_stripped),
      url: `/api/v1/media/${id}`,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  async upload(auth: AuthContext, rawBuffer: Buffer, durationSeconds?: number): Promise<MediaAssetDto> {
    this.authz.assertAccountCanPerform(auth, 'write');

    if (!rawBuffer || rawBuffer.length === 0) {
      throw Errors.validation([{ path: 'file', message: 'Uploaded file is empty.' }]);
    }

    const detected = detectMediaByMagicBytes(rawBuffer);
    if (!detected) {
      throw Errors.validation([
        {
          path: 'file',
          message: 'Unsupported or invalid binary file format. Allowed: JPEG, PNG, WebP, MP4, WebM.',
        },
      ]);
    }

    let finalBuffer = rawBuffer;
    let exifStripped = false;
    let normalizedDuration: number | null = null;

    if (detected.mediaType === 'image') {
      if (rawBuffer.length > MAX_IMAGE_BYTES) {
        throw Errors.conflict(
          'MEDIA_SIZE_EXCEEDED',
          'Image exceeds the 10 MB maximum size limit.',
          'حجم الصورة يتجاوز الحد الأقصى المسموح به (10 ميغابايت).',
        );
      }
      const cleaned = stripImageMetadata(
        rawBuffer,
        detected.mimeType as 'image/jpeg' | 'image/png' | 'image/webp',
      );
      finalBuffer = cleaned.buffer;
      exifStripped = cleaned.stripped;
    } else {
      if (rawBuffer.length > MAX_VIDEO_BYTES) {
        throw Errors.conflict(
          'MEDIA_SIZE_EXCEEDED',
          'Video exceeds the 50 MB maximum size limit (NFR-07).',
          'حجم الفيديو يتجاوز الحد الأقصى المسموح به (50 ميغابايت).',
        );
      }

      // Server-side binary container duration verification (MP4 mvhd / WebM EBML)
      const binaryDurationFloat = extractVideoDurationSeconds(
        rawBuffer,
        detected.mimeType as 'video/mp4' | 'video/webm',
      );
      const binaryDurationCeil = binaryDurationFloat !== null ? Math.ceil(binaryDurationFloat) : null;

      if (binaryDurationFloat !== null && binaryDurationFloat > MAX_VIDEO_DURATION_SECONDS) {
        throw Errors.conflict(
          'MEDIA_DURATION_EXCEEDED',
          'Video duration cannot exceed 3 minutes (180 seconds).',
          'عذراً، لا يمكن أن تتجاوز مدة الريلز 3 دقائق.',
        );
      }

      if (durationSeconds !== undefined) {
        if (!Number.isInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > MAX_VIDEO_DURATION_SECONDS) {
          throw Errors.conflict(
            'MEDIA_DURATION_EXCEEDED',
            'Video duration must be between 1 and 180 seconds (3 minutes max).',
            durationSeconds > MAX_VIDEO_DURATION_SECONDS
              ? 'عذراً، لا يمكن أن تتجاوز مدة الريلز 3 دقائق.'
              : 'مدة الفيديو يجب أن تكون ثانية واحدة على الأقل.',
          );
        }
        // Take the higher of server-parsed duration and declared duration so clients can never spoof shorter times
        normalizedDuration =
          binaryDurationCeil !== null ? Math.max(1, Math.max(binaryDurationCeil, durationSeconds)) : durationSeconds;
      } else if (binaryDurationCeil !== null) {
        if (binaryDurationCeil < 1) {
          throw Errors.conflict(
            'MEDIA_DURATION_TOO_SHORT',
            'Video duration must be at least 1 second.',
            'مدة الفيديو يجب أن تكون ثانية واحدة على الأقل.',
          );
        }
        normalizedDuration = binaryDurationCeil;
      }
    }

    const storageKey = `${auth.userId}/${Date.now()}_${crypto.randomBytes(12).toString('hex')}.${detected.ext}`;
    await this.storage.putObject(storageKey, finalBuffer);

    try {
      const ins = await this.db.query<MediaAssetRow>(
        `INSERT INTO media_assets (
           owner_user_id, storage_key, media_type, mime_type,
           file_size_bytes, duration_seconds, exif_stripped, processing_status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'ready')
         RETURNING id, owner_user_id, storage_key, media_type, mime_type,
                   file_size_bytes, duration_seconds, exif_stripped, created_at`,
        [
          auth.userId,
          storageKey,
          detected.mediaType,
          detected.mimeType,
          finalBuffer.length,
          normalizedDuration,
          exifStripped,
        ],
      );
      return this.toDto(ins.rows[0]);
    } catch (err) {
      await this.storage.deleteObject(storageKey);
      throw err;
    }
  }

  /**
   * Authorizes viewer access to a media asset under full ReBAC rules.
   * Returns the MediaAssetRow ONLY if the viewer owns the asset OR has live ReBAC access
   * to a visible post, story, event, profile photo, or published reel attaching it.
   * Otherwise throws indistinguishable 404 (no private media existence leaks).
   */
  private async authorizeMediaAsset(auth: AuthContext, mediaId: string): Promise<MediaAssetRow> {
    this.authz.assertAccountCanPerform(auth, 'read');

    const res = await this.db.query<MediaAssetRow>(
      `SELECT id, owner_user_id, storage_key, media_type, mime_type, original_filename,
              scope, scan_status, thumbnail_storage_key,
              file_size_bytes, duration_seconds, exif_stripped, created_at
       FROM media_assets
       WHERE id = $1`,
      [mediaId],
    );
    if (res.rows.length === 0) {
      throw Errors.notFound('Media asset not found.', 'الملف المطلوب غير موجود.');
    }
    const asset = res.rows[0];
    const isOwner = String(asset.owner_user_id) === auth.userId;

    // CHAT-DEC-12 Option A: Strictly fail-closed quarantine-then-scan check for ALL chat-scoped assets
    if (asset.scope === 'chat') {
      if (asset.scan_status === 'pending' || asset.scan_status === 'scanning') {
        throw Errors.conflict(
          'MEDIA_SCAN_PENDING',
          'Chat attachment is still being scanned for malware.',
          'جاري فحص المرفق للتحقق من خلوه من البرمجيات الخبيثة.',
        );
      }
      if (asset.scan_status === 'quarantined') {
        throw Errors.conflict(
          'MEDIA_QUARANTINED',
          'Chat attachment was quarantined due to a security threat.',
          'تم عزل المرفق بسبب تهديد أمني.',
        );
      }
      if (asset.scan_status !== 'clean') {
        throw Errors.conflict(
          'MEDIA_SCAN_FAILED',
          'Chat attachment failed malware scanning and cannot be downloaded.',
          'تعذر إتمام فحص أمان المرفق ولا يمكن تنزيله.',
        );
      }

      if (!isOwner) {
        // Verify viewer is an active non-blocked participant in a conversation containing a visible message with this attachment
        const chatAccessRes = await this.db.query<{ peer_user_id: string | number }>(
          `SELECT cp.peer_user_id
           FROM message_attachments ma
           JOIN messages m ON m.id = ma.message_id
           JOIN conversation_participants cp
             ON cp.conversation_id = m.conversation_id AND cp.user_id = $2::bigint
           WHERE ma.media_asset_id = $1::bigint
             AND m.deleted_for_everyone_at IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM message_deletions md
               WHERE md.message_id = m.id AND md.user_id = $2::bigint
             )
           LIMIT 5`,
          [mediaId, auth.userId],
        );
        let chatAuthorized = false;
        for (const row of chatAccessRes.rows) {
          const blocked = await this.rebac.isBlockedEitherWay(auth.userId, String(row.peer_user_id));
          if (!blocked) {
            chatAuthorized = true;
            break;
          }
        }
        if (!chatAuthorized) {
          throw Errors.notFound('Media asset not found.', 'الملف المطلوب غير موجود.');
        }
      }
      return asset;
    }

    if (!isOwner) {
      // Check if attached to at least one post visible to the viewer under ReBAC
      const postsRes = await this.db.query<{
        author_user_id: string | number;
        audience: PostAudience;
        status: string;
      }>(
        `SELECT p.author_user_id, p.audience, p.status
         FROM post_media pm
         JOIN posts p ON p.id = pm.post_id
         WHERE pm.media_asset_id = $1`,
        [mediaId],
      );

      let authorized = false;
      for (const p of postsRes.rows) {
        const author = await this.rebac.findUserById(String(p.author_user_id));
        if (!author) continue;
        const rel = await this.rebac.getRelationship(auth.userId, author.id);
        if (this.rebac.canViewPost(author, p.audience, p.status, rel)) {
          authorized = true;
          break;
        }
      }

      if (!authorized) {
        // Also allow viewing media attached to an active non-blocked Story or active Event
        const storyRes = await this.db.query<{ author_user_id: string | number }>(
          `SELECT s.author_user_id
           FROM stories s
           WHERE s.media_asset_id = $1 AND s.expires_at > NOW()`,
          [mediaId],
        );
        for (const st of storyRes.rows) {
          const blocked = await this.rebac.isBlockedEitherWay(auth.userId, String(st.author_user_id));
          if (!blocked) {
            authorized = true;
            break;
          }
        }
      }

      if (!authorized) {
        const eventRes = await this.db.query<{ id: string | number }>(
          `SELECT id FROM events WHERE cover_media_id = $1 AND status = 'active' LIMIT 1`,
          [mediaId],
        );
        if (eventRes.rows.length > 0) {
          authorized = true;
        }
      }

      if (!authorized) {
        // Also allow viewing profile avatar or cover photos of visible, non-blocked users
        const profileMediaRes = await this.db.query<{ id: string | number }>(
          `SELECT id FROM users
           WHERE (avatar_media_id = $1 OR cover_media_id = $1)
             AND account_status IN ('active', 'restricted')
           LIMIT 1`,
          [mediaId],
        );
        if (profileMediaRes.rows.length > 0) {
          const blocked = await this.rebac.isBlockedEitherWay(auth.userId, String(profileMediaRes.rows[0].id));
          if (!blocked) {
            authorized = true;
          }
        }
      }

      if (!authorized) {
        // Also allow viewing video/cover attached to a Reel visible under ReBAC
        const reelRes = await this.db.query<{
          author_user_id: string | number;
          audience: PostAudience;
          status: string;
        }>(
          `SELECT r.author_user_id, r.audience, r.status
           FROM reels r
           WHERE (r.video_media_id = $1 OR r.cover_media_id = $1)
             AND r.status = 'published'`,
          [mediaId],
        );
        for (const rl of reelRes.rows) {
          const author = await this.rebac.findUserById(String(rl.author_user_id));
          if (!author) continue;
          const rel = await this.rebac.getRelationship(auth.userId, author.id);
          if (this.rebac.canViewPost(author, rl.audience, rl.status, rel)) {
            authorized = true;
            break;
          }
        }
      }

      if (!authorized) {
        throw Errors.notFound('Media asset not found.', 'الملف المطلوب غير موجود.');
      }
    }

    return asset;
  }

  /**
   * Serves binary media buffer after full ReBAC check (kept for compatibility with direct callers).
   */
  async getAuthorizedBinary(auth: AuthContext, mediaId: string): Promise<{ buffer: Buffer; mimeType: string }> {
    const asset = await this.authorizeMediaAsset(auth, mediaId);
    const buffer = await this.storage.getObject(asset.storage_key);
    if (!buffer) {
      throw Errors.notFound('Media object missing in storage.', 'تعذر العثور على الملف في التخزين.');
    }

    return { buffer, mimeType: asset.mime_type };
  }

  /**
   * Opens a streamable media descriptor without reading the entire file into Node.js RAM.
   * Re-verifies full ReBAC authorization before exposing file stats or range read stream.
   */
  async getAuthorizedStreamResource(auth: AuthContext, mediaId: string): Promise<AuthorizedMediaStreamResource> {
    const asset = await this.authorizeMediaAsset(auth, mediaId);
    const stat = await this.storage.statObject(asset.storage_key);
    if (!stat) {
      throw Errors.notFound('Media object missing in storage.', 'تعذر العثور على الملف في التخزين.');
    }

    return {
      mediaId: String(asset.id),
      mediaType: asset.media_type,
      scope: asset.scope ?? 'general',
      mimeType: asset.mime_type,
      originalFilename: asset.original_filename ?? null,
      totalLength: stat.size,
      openStream: (range?: ByteRangeOptions) => this.storage.createReadStream(asset.storage_key, range),
    };
  }

  async getAuthorizedThumbnailResource(auth: AuthContext, mediaId: string): Promise<AuthorizedMediaStreamResource> {
    const asset = await this.authorizeMediaAsset(auth, mediaId);
    const key = asset.thumbnail_storage_key;
    if (!key) {
      throw Errors.notFound('Thumbnail not available for this asset.', 'الصورة المصغرة غير متوفرة لهذا الملف.');
    }
    const stat = await this.storage.statObject(key);
    if (!stat) {
      throw Errors.notFound('Thumbnail missing in storage.', 'تعذر العثور على الصورة المصغرة في التخزين.');
    }
    return {
      mediaId: String(asset.id),
      mediaType: 'image',
      scope: asset.scope ?? 'general',
      mimeType: asset.mime_type,
      originalFilename: asset.original_filename ?? null,
      totalLength: stat.size,
      openStream: (range?: ByteRangeOptions) => this.storage.createReadStream(key, range),
    };
  }

  /**
   * Mints a short-lived, single-media, session-bound stream ticket for native HTML5 <video>
   * HTTP Range streaming without passing general API Bearer JWTs in query strings.
   */
  async issueStreamTicket(
    auth: AuthContext,
    mediaId: string,
    ttlSeconds = DEFAULT_STREAM_TICKET_TTL_SECONDS,
  ): Promise<MediaStreamTicketDto> {
    const asset = await this.authorizeMediaAsset(auth, mediaId);
    const stat = await this.storage.statObject(asset.storage_key);
    if (!stat) {
      throw Errors.notFound('Media object missing in storage.', 'تعذر العثور على الملف في التخزين.');
    }

    let securityVersion = auth.securityVersion;
    if (typeof securityVersion !== 'number') {
      const verRes = await this.db.query<{ security_version: number }>(
        `SELECT security_version FROM users WHERE id = $1`,
        [auth.userId],
      );
      if (verRes.rows.length === 0) {
        throw Errors.unauthorized('AUTH_INVALID_TOKEN', 'Invalid access token.', 'رمز الوصول غير صالح.');
      }
      securityVersion = verRes.rows[0].security_version;
    }

    const canonicalId = String(asset.id);
    const ticket = this.crypto.signMediaStreamTicket(
      {
        mid: canonicalId,
        sub: auth.userId,
        sid: auth.sessionId,
        ver: securityVersion,
      },
      ttlSeconds,
    );

    return {
      mediaId: canonicalId,
      ticket,
      streamUrl: `/api/v1/media/${canonicalId}/stream?ticket=${encodeURIComponent(ticket)}`,
      ttlSeconds,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
      mimeType: asset.mime_type,
      fileSizeBytes: stat.size,
    };
  }

  async authenticateStreamRequest(
    mediaId: string,
    rawTicket?: string,
    authHeader?: string,
  ): Promise<AuthContext> {
    if (rawTicket && rawTicket.trim().length > 0) {
      return this.sessionAuth.authenticateMediaStreamTicket(rawTicket, mediaId);
    }
    if (authHeader && authHeader.startsWith('Bearer ')) {
      return this.sessionAuth.authenticateAccessToken(authHeader.slice(7).trim());
    }
    throw Errors.unauthorized(
      'AUTH_MISSING_STREAM_TICKET',
      'Missing media stream ticket or Bearer access token.',
      'تذكرة بث الوسائط أو رمز الوصول مفقود.',
    );
  }
}
