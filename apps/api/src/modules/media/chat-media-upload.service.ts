import { Inject, Injectable } from '@nestjs/common';
import { REALTIME_EVENT_TYPES, RealtimeMediaScanCompletedPayload } from '@yamna/shared';
import crypto from 'crypto';
import fs from 'fs';
import { AppConfig } from '../../kernel/config';
import { APP_CONFIG } from '../../kernel/crypto.service';
import { DatabaseService } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { AuthContext } from '../../kernel/request-context';
import { AuthorizationService } from '../authorization/authorization.service';
import { DomainEventBus } from '../realtime/domain-event-bus.service';
import {
  CHAT_ALLOWED_MIMES,
  ChatMediaType,
  computeFileSha256,
  inspectChatMediaFile,
  sanitizeFilename,
} from './chat-media.binary';
import { MalwareScannerService } from './malware-scanner.service';
import { stripImageMetadata } from './media.binary';
import { LocalDiskStorageAdapter } from './storage.adapter';

export const MAX_UPLOAD_CHUNK_BYTES = 5 * 1024 * 1024; // 5 MB max single chunk
const MAX_CONCURRENT_OPEN_SESSIONS_PER_USER = 5;
const UPLOAD_SESSION_TTL_HOURS = 24;

export interface InitUploadInput {
  scope?: 'chat' | 'general';
  mimeType: string;
  originalFilename: string;
  fileSizeBytes: number;
  chunkSizeBytes?: number;
  durationSeconds?: number;
}

export interface UploadSessionDto {
  sessionId: string;
  scope: 'chat' | 'general';
  mediaType: ChatMediaType;
  mimeType: string;
  originalFilename: string;
  declaredSizeBytes: number;
  receivedBytes: number;
  chunkSizeBytes: number;
  status: string;
  expiresAt: string;
}

export interface ChatMediaAssetDto {
  id: string;
  ownerUserId: string;
  scope: 'chat' | 'general';
  mediaType: ChatMediaType;
  mimeType: string;
  originalFilename: string | null;
  fileSizeBytes: number;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  checksumSha256: string | null;
  scanStatus: 'not_required' | 'pending' | 'scanning' | 'clean' | 'quarantined' | 'scan_failed';
  exifStripped: boolean;
  url: string;
  thumbnailUrl: string | null;
  createdAt: string;
}

@Injectable()
export class ChatMediaUploadService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(LocalDiskStorageAdapter) private readonly storage: LocalDiskStorageAdapter,
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
    @Inject(MalwareScannerService) private readonly scanner: MalwareScannerService,
    @Inject(DomainEventBus) private readonly eventBus: DomainEventBus,
  ) {}

  async initUpload(auth: AuthContext, input: InitUploadInput): Promise<UploadSessionDto> {
    this.authz.assertAccountCanPerform(auth, 'write');
    const scope = input.scope ?? 'chat';

    const rule = CHAT_ALLOWED_MIMES[input.mimeType];
    if (!rule) {
      throw Errors.validation([
        {
          path: 'mimeType',
          message: `Unsupported MIME type "${input.mimeType}". Archives (ZIP) and executables are rejected (CHAT-DEC-06).`,
        },
      ]);
    }

    if (!Number.isInteger(input.fileSizeBytes) || input.fileSizeBytes <= 0 || input.fileSizeBytes > rule.maxBytes) {
      throw Errors.conflict(
        'MEDIA_SIZE_EXCEEDED',
        `File size exceeds maximum limit (${rule.maxBytes} bytes) for ${input.mimeType}.`,
        'حجم الملف يتجاوز الحد الأقصى المسموح به لهذا النوع.',
      );
    }

    if (
      input.durationSeconds !== undefined &&
      rule.maxDurationSeconds !== undefined &&
      (!Number.isInteger(input.durationSeconds) ||
        input.durationSeconds < 1 ||
        input.durationSeconds > rule.maxDurationSeconds)
    ) {
      throw Errors.conflict(
        'MEDIA_DURATION_EXCEEDED',
        `Media duration exceeds allowed limit (${rule.maxDurationSeconds}s).`,
        'مدة الوسائط تتجاوز الحد الأقصى المسموح به.',
      );
    }

    const chunkSize = Math.min(
      MAX_UPLOAD_CHUNK_BYTES,
      Math.max(65_536, input.chunkSizeBytes ?? MAX_UPLOAD_CHUNK_BYTES),
    );
    const safeName = sanitizeFilename(input.originalFilename);

    // Enforce concurrent open session limit & 1 GB per-user chat media quota (CHAT-DEC-06 Option A)
    const openSessionsRes = await this.db.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt
       FROM media_upload_sessions
       WHERE owner_user_id = $1::bigint AND status = 'open' AND expires_at > NOW()`,
      [auth.userId],
    );
    if (Number(openSessionsRes.rows[0].cnt) >= MAX_CONCURRENT_OPEN_SESSIONS_PER_USER) {
      throw Errors.conflict(
        'TOO_MANY_CONCURRENT_UPLOADS',
        'Maximum number of concurrent open upload sessions reached.',
        'تم بلوغ الحد الأقصى لعمليات الرفع المتزامنة.',
      );
    }

    if (scope === 'chat') {
      const quotaRes = await this.db.query<{ used_bytes: string | number }>(
        `SELECT
           COALESCE((SELECT SUM(file_size_bytes) FROM media_assets WHERE owner_user_id = $1::bigint AND scope = 'chat' AND scan_status <> 'quarantined'), 0)
           + COALESCE((SELECT SUM(declared_size_bytes) FROM media_upload_sessions WHERE owner_user_id = $1::bigint AND scope = 'chat' AND status IN ('open','assembling') AND expires_at > NOW()), 0)
           AS used_bytes`,
        [auth.userId],
      );
      const usedBytes = Number(quotaRes.rows[0].used_bytes ?? 0);
      if (usedBytes + input.fileSizeBytes > this.config.mediaScanner.chatQuotaBytes) {
        throw Errors.conflict(
          'MEDIA_QUOTA_EXCEEDED',
          'Chat media storage quota (1 GB) exceeded.',
          'تم تجاوز حصة التخزين المخصصة لوسائط المحادثات (1 جيجابايت).',
        );
      }
    }

    const sessionId = crypto.randomUUID();
    const tempStorageKey = `tmp/${auth.userId}/${sessionId}.part`;
    const expiresAt = new Date(Date.now() + UPLOAD_SESSION_TTL_HOURS * 3600_000).toISOString();

    await this.storage.initTempObject(tempStorageKey);
    try {
      await this.db.query(
        `INSERT INTO media_upload_sessions (
           id, owner_user_id, scope, media_type, declared_mime_type, original_filename,
           declared_size_bytes, received_bytes, chunk_size_bytes, duration_seconds,
           temp_storage_key, status, expires_at
         )
         VALUES ($1::uuid, $2::bigint, $3, $4, $5, $6, $7, 0, $8, $9, $10, 'open', $11)`,
        [
          sessionId,
          auth.userId,
          scope,
          rule.mediaType,
          input.mimeType,
          safeName,
          input.fileSizeBytes,
          chunkSize,
          input.durationSeconds ?? null,
          tempStorageKey,
          expiresAt,
        ],
      );
    } catch (err) {
      await this.storage.deleteObject(tempStorageKey);
      throw err;
    }

    return {
      sessionId,
      scope,
      mediaType: rule.mediaType,
      mimeType: input.mimeType,
      originalFilename: safeName,
      declaredSizeBytes: input.fileSizeBytes,
      receivedBytes: 0,
      chunkSizeBytes: chunkSize,
      status: 'open',
      expiresAt,
    };
  }

  /**
   * Streams a single bounded chunk (<= 5 MB) directly to disk at exact `Content-Range` offset.
   * Supports resumable retries without holding full multi-megabyte media files in Node.js RAM.
   */
  async uploadChunk(
    auth: AuthContext,
    sessionId: string,
    contentRangeHeader: string | undefined,
    chunk: Buffer,
  ): Promise<{ sessionId: string; receivedBytes: number; declaredSizeBytes: number; complete: boolean }> {
    this.authz.assertAccountCanPerform(auth, 'write');
    if (!chunk || chunk.length === 0 || chunk.length > MAX_UPLOAD_CHUNK_BYTES) {
      throw Errors.validation([
        { path: 'chunk', message: `Chunk size must be between 1 byte and ${MAX_UPLOAD_CHUNK_BYTES} bytes.` },
      ]);
    }

    const sesRes = await this.db.query<{
      id: string;
      owner_user_id: string | number;
      declared_size_bytes: string | number;
      received_bytes: string | number;
      temp_storage_key: string;
      status: string;
      expires_at: string | Date;
    }>(
      `SELECT id, owner_user_id, declared_size_bytes, received_bytes, temp_storage_key, status, expires_at
       FROM media_upload_sessions
       WHERE id = $1::uuid`,
      [sessionId],
    );

    if (sesRes.rows.length === 0 || String(sesRes.rows[0].owner_user_id) !== auth.userId) {
      throw Errors.notFound('Upload session not found.', 'جلسة الرفع غير موجودة.');
    }
    const session = sesRes.rows[0];
    if (session.status !== 'open') {
      throw Errors.conflict('UPLOAD_SESSION_CLOSED', 'Upload session is not open.', 'جلسة الرفع مغلقة.');
    }
    if (new Date(session.expires_at).getTime() <= Date.now()) {
      await this.db.query(`UPDATE media_upload_sessions SET status = 'expired', updated_at = NOW() WHERE id = $1::uuid`, [
        sessionId,
      ]);
      await this.storage.deleteObject(session.temp_storage_key);
      throw Errors.conflict('UPLOAD_SESSION_EXPIRED', 'Upload session has expired.', 'انتهت صلاحية جلسة الرفع.');
    }

    const totalDeclared = Number(session.declared_size_bytes);
    const currentReceived = Number(session.received_bytes);

    let start = currentReceived;
    let end = start + chunk.length - 1;
    if (contentRangeHeader && contentRangeHeader.trim().length > 0) {
      const m = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(contentRangeHeader.trim());
      if (!m) {
        throw Errors.validation([
          { path: 'content-range', message: 'Invalid Content-Range header. Expected: bytes start-end/total.' },
        ]);
      }
      start = Number(m[1]);
      end = Number(m[2]);
      const rangeTotal = Number(m[3]);
      if (
        rangeTotal !== totalDeclared ||
        end < start ||
        end - start + 1 !== chunk.length ||
        end >= totalDeclared ||
        start > currentReceived
      ) {
        throw Errors.validation([
          {
            path: 'content-range',
            message: `Invalid byte range (${start}-${end}/${rangeTotal}); current received offset is ${currentReceived}.`,
          },
        ]);
      }
    } else if (start + chunk.length > totalDeclared) {
      throw Errors.validation([{ path: 'chunk', message: 'Chunk exceeds declared upload file size.' }]);
    }

    await this.storage.writeChunkAtOffset(session.temp_storage_key, start, chunk);
    const nextReceived = Math.max(currentReceived, end + 1);

    await this.db.query(
      `UPDATE media_upload_sessions
       SET received_bytes = $2, updated_at = NOW()
       WHERE id = $1::uuid`,
      [sessionId, nextReceived],
    );

    return {
      sessionId,
      receivedBytes: nextReceived,
      declaredSizeBytes: totalDeclared,
      complete: nextReceived === totalDeclared,
    };
  }

  /**
   * Finalizes a chunked upload:
   *  1. Verifies exact assembled byte count on disk
   *  2. Runs zero-trust magic-byte, container, pixel-bomb & anti-ZIP/HTML/SVG/EXE checks
   *  3. Strips EXIF metadata for images
   *  4. Persists `media_assets` with `scope='chat'`, `scan_status='pending'` (fail-closed!)
   *  5. Runs `MalwareScannerService` (`pending` -> `scanning` -> `clean` | `quarantined` | `scan_failed`)
   *  6. Deletes physical file immediately on `quarantined`; emits `media.scan_completed` to owner!
   */
  async completeUpload(auth: AuthContext, sessionId: string): Promise<ChatMediaAssetDto> {
    this.authz.assertAccountCanPerform(auth, 'write');

    const sesRes = await this.db.query<{
      id: string;
      owner_user_id: string | number;
      scope: 'chat' | 'general';
      media_type: ChatMediaType;
      declared_mime_type: string;
      original_filename: string;
      declared_size_bytes: string | number;
      received_bytes: string | number;
      duration_seconds: number | null;
      temp_storage_key: string;
      status: string;
    }>(
      `SELECT id, owner_user_id, scope, media_type, declared_mime_type, original_filename,
              declared_size_bytes, received_bytes, duration_seconds, temp_storage_key, status
       FROM media_upload_sessions
       WHERE id = $1::uuid`,
      [sessionId],
    );

    if (sesRes.rows.length === 0 || String(sesRes.rows[0].owner_user_id) !== auth.userId) {
      throw Errors.notFound('Upload session not found.', 'جلسة الرفع غير موجودة.');
    }
    const session = sesRes.rows[0];
    if (session.status !== 'open') {
      throw Errors.conflict('UPLOAD_SESSION_CLOSED', 'Upload session is already closed.', 'جلسة الرفع مغلقة مسبقًا.');
    }
    if (Number(session.received_bytes) !== Number(session.declared_size_bytes)) {
      throw Errors.conflict(
        'UPLOAD_INCOMPLETE',
        `Upload incomplete: received ${session.received_bytes} of ${session.declared_size_bytes} bytes.`,
        'عملية الرفع غير مكتملة بعد.',
      );
    }

    await this.db.query(`UPDATE media_upload_sessions SET status = 'assembling', updated_at = NOW() WHERE id = $1::uuid`, [
      sessionId,
    ]);

    const tempPath = this.storage.resolvePath(session.temp_storage_key);
    const stat = await this.storage.statObject(session.temp_storage_key);
    if (!stat || stat.size !== Number(session.declared_size_bytes)) {
      await this.abortInternal(sessionId, session.temp_storage_key);
      throw Errors.conflict('UPLOAD_SIZE_MISMATCH', 'Uploaded file size mismatch on disk.', 'عدم تطابق حجم الملف المرفوع.');
    }

    const inspected = await inspectChatMediaFile(tempPath, session.declared_mime_type, session.duration_seconds);
    if (!inspected.ok) {
      await this.abortInternal(sessionId, session.temp_storage_key);
      throw Errors.validation([{ path: 'file', message: inspected.reason }]);
    }

    let exifStripped = false;
    let finalSize = stat.size;
    if (inspected.info.mediaType === 'image') {
      // Images are capped <= 10 MB; strip EXIF/GPS metadata in place before finalization
      const rawImg = await fs.promises.readFile(tempPath);
      const cleaned = stripImageMetadata(
        rawImg,
        inspected.info.mimeType as 'image/jpeg' | 'image/png' | 'image/webp',
      );
      await fs.promises.writeFile(tempPath, cleaned.buffer);
      exifStripped = cleaned.stripped;
      finalSize = cleaned.buffer.length;
    }

    const checksumSha256 = await computeFileSha256(tempPath);
    const finalStorageKey = `chat/${auth.userId}/${Date.now()}_${crypto.randomBytes(12).toString('hex')}.${inspected.info.ext}`;
    await this.storage.promoteFile(session.temp_storage_key, finalStorageKey);

    const orphanExpiry =
      session.scope === 'chat' ? new Date(Date.now() + 24 * 3600_000).toISOString() : null;
    const initialScanStatus = session.scope === 'chat' ? 'pending' : 'not_required';

    const ins = await this.db.query<{
      id: string | number;
      owner_user_id: string | number;
      scope: 'chat' | 'general';
      media_type: ChatMediaType;
      mime_type: string;
      original_filename: string | null;
      file_size_bytes: string | number;
      width: number | null;
      height: number | null;
      duration_seconds: number | null;
      checksum_sha256: string | null;
      scan_status: ChatMediaAssetDto['scanStatus'];
      exif_stripped: boolean;
      thumbnail_storage_key: string | null;
      created_at: string | Date;
    }>(
      `INSERT INTO media_assets (
         owner_user_id, storage_key, media_type, mime_type, original_filename,
         file_size_bytes, width, height, duration_seconds, exif_stripped,
         checksum_sha256, scan_status, scope, expires_if_unattached_at, processing_status
       )
       VALUES ($1::bigint, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'ready')
       RETURNING id, owner_user_id, scope, media_type, mime_type, original_filename,
                 file_size_bytes, width, height, duration_seconds, checksum_sha256,
                 scan_status, exif_stripped, thumbnail_storage_key, created_at`,
      [
        auth.userId,
        finalStorageKey,
        inspected.info.mediaType,
        inspected.info.mimeType,
        session.original_filename,
        finalSize,
        inspected.info.width,
        inspected.info.height,
        inspected.info.durationSeconds,
        exifStripped,
        checksumSha256,
        initialScanStatus,
        session.scope,
        orphanExpiry,
      ],
    );
    const asset = ins.rows[0];
    const mediaId = String(asset.id);

    await this.db.query(
      `UPDATE media_upload_sessions
       SET status = 'completed', media_asset_id = $2::bigint, updated_at = NOW()
       WHERE id = $1::uuid`,
      [sessionId, mediaId],
    );

    if (session.scope !== 'chat') {
      return this.toDto(asset);
    }

    // Fail-closed Quarantine-then-Scan Pipeline (CHAT-DEC-12 Option A)
    await this.db.query(`UPDATE media_assets SET scan_status = 'scanning' WHERE id = $1::bigint`, [mediaId]);
    const finalPath = this.storage.resolvePath(finalStorageKey);
    const scanResult = await this.scanner.scanFile(finalPath);

    let finalScanStatus: 'clean' | 'quarantined' | 'scan_failed';
    let thumbnailStorageKey: string | null = null;

    if (scanResult.verdict === 'clean') {
      finalScanStatus = 'clean';
      if (inspected.info.mediaType === 'image') {
        // Lightweight thumbnail key pointer (real ffmpeg/sharp transcoding is staging infra)
        thumbnailStorageKey = finalStorageKey;
      }
      await this.db.query(
        `UPDATE media_assets
         SET scan_status = 'clean', thumbnail_storage_key = $2
         WHERE id = $1::bigint`,
        [mediaId, thumbnailStorageKey],
      );
    } else if (scanResult.verdict === 'infected') {
      finalScanStatus = 'quarantined';
      await this.storage.deleteObject(finalStorageKey);
      await this.db.query(
        `UPDATE media_assets
         SET scan_status = 'quarantined', processing_status = 'failed'
         WHERE id = $1::bigint`,
        [mediaId],
      );
    } else {
      // Fail-closed: scanner unreachable/error -> scan_failed, NEVER downloadable or attachable!
      finalScanStatus = 'scan_failed';
      await this.db.query(
        `UPDATE media_assets
         SET scan_status = 'scan_failed', processing_status = 'failed'
         WHERE id = $1::bigint`,
        [mediaId],
      );
    }

    const eventPayload: RealtimeMediaScanCompletedPayload = {
      mediaId,
      scanStatus: finalScanStatus,
      mimeType: asset.mime_type,
      fileSizeBytes: Number(asset.file_size_bytes),
      thumbnailUrl: thumbnailStorageKey ? `/api/v1/media/${mediaId}/thumbnail` : null,
    };
    await this.eventBus.publishAfterCommit(
      undefined,
      { rooms: [DomainEventBus.userRoom(auth.userId)] },
      {
        type: REALTIME_EVENT_TYPES.MEDIA_SCAN_COMPLETED,
        entityId: mediaId,
        actorId: auth.userId,
        payload: eventPayload,
      },
    );

    if (finalScanStatus === 'quarantined') {
      throw Errors.conflict(
        'MEDIA_QUARANTINED',
        `File rejected and quarantined by malware scanner (${scanResult.threatName ?? 'threat detected'}).`,
        'تم رفض الملف وعزله بواسطة فاحص البرمجيات الخبيثة.',
      );
    }

    return this.toDto({
      ...asset,
      scan_status: finalScanStatus,
      thumbnail_storage_key: thumbnailStorageKey,
    });
  }

  async abortUpload(auth: AuthContext, sessionId: string): Promise<{ sessionId: string; status: 'aborted' }> {
    this.authz.assertAccountCanPerform(auth, 'write');
    const sesRes = await this.db.query<{ owner_user_id: string | number; temp_storage_key: string; status: string }>(
      `SELECT owner_user_id, temp_storage_key, status FROM media_upload_sessions WHERE id = $1::uuid`,
      [sessionId],
    );
    if (sesRes.rows.length === 0 || String(sesRes.rows[0].owner_user_id) !== auth.userId) {
      throw Errors.notFound('Upload session not found.', 'جلسة الرفع غير موجودة.');
    }
    await this.abortInternal(sessionId, sesRes.rows[0].temp_storage_key);
    return { sessionId, status: 'aborted' };
  }

  /**
   * 24h Orphan Media & Expired Upload Session Cleanup Job (CHAT-DEC-10 Option A).
   * Strictly skips any asset referenced by `message_attachments` or `messages.media_asset_id`.
   */
  async purgeOrphanChatMedia(): Promise<{ deletedAssets: number; expiredSessions: number }> {
    const orphans = await this.db.query<{ id: string | number; storage_key: string }>(
      `SELECT ma.id, ma.storage_key
       FROM media_assets ma
       WHERE ma.scope = 'chat'
         AND ma.expires_if_unattached_at IS NOT NULL
         AND ma.expires_if_unattached_at < NOW()
         AND NOT EXISTS (SELECT 1 FROM message_attachments att WHERE att.media_asset_id = ma.id)
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.media_asset_id = ma.id)
       LIMIT 200`,
    );

    let deletedAssets = 0;
    for (const row of orphans.rows) {
      await this.storage.deleteObject(row.storage_key);
      const del = await this.db.query(`DELETE FROM media_assets WHERE id = $1::bigint`, [row.id]);
      deletedAssets += del.rowCount;
    }

    const expiredSes = await this.db.query<{ id: string; temp_storage_key: string }>(
      `SELECT id, temp_storage_key
       FROM media_upload_sessions
       WHERE status = 'open' AND expires_at < NOW()
       LIMIT 200`,
    );
    let expiredSessions = 0;
    for (const ses of expiredSes.rows) {
      await this.storage.deleteObject(ses.temp_storage_key);
      await this.db.query(`UPDATE media_upload_sessions SET status = 'expired', updated_at = NOW() WHERE id = $1::uuid`, [
        ses.id,
      ]);
      expiredSessions += 1;
    }

    return { deletedAssets, expiredSessions };
  }

  private async abortInternal(sessionId: string, tempStorageKey: string): Promise<void> {
    await this.storage.deleteObject(tempStorageKey);
    await this.db.query(
      `UPDATE media_upload_sessions SET status = 'aborted', updated_at = NOW() WHERE id = $1::uuid`,
      [sessionId],
    );
  }

  private toDto(row: {
    id: string | number;
    owner_user_id: string | number;
    scope: 'chat' | 'general';
    media_type: ChatMediaType;
    mime_type: string;
    original_filename: string | null;
    file_size_bytes: string | number;
    width: number | null;
    height: number | null;
    duration_seconds: number | null;
    checksum_sha256: string | null;
    scan_status: ChatMediaAssetDto['scanStatus'];
    exif_stripped: boolean;
    thumbnail_storage_key: string | null;
    created_at: string | Date;
  }): ChatMediaAssetDto {
    const id = String(row.id);
    return {
      id,
      ownerUserId: String(row.owner_user_id),
      scope: row.scope,
      mediaType: row.media_type,
      mimeType: row.mime_type,
      originalFilename: row.original_filename ?? null,
      fileSizeBytes: Number(row.file_size_bytes),
      width: row.width ?? null,
      height: row.height ?? null,
      durationSeconds: row.duration_seconds ?? null,
      checksumSha256: row.checksum_sha256 ?? null,
      scanStatus: row.scan_status,
      exifStripped: Boolean(row.exif_stripped),
      url: `/api/v1/media/${id}`,
      thumbnailUrl: row.thumbnail_storage_key ? `/api/v1/media/${id}/thumbnail` : null,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }
}
