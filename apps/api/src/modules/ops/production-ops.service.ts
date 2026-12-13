import { Inject, Injectable, Optional } from '@nestjs/common';
import crypto from 'crypto';
import { CryptoService } from '../../kernel/crypto.service';
import { DatabaseService } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { AuthContext } from '../../kernel/request-context';
import { AuthorizationService } from '../authorization/authorization.service';
import { RebacService } from '../authorization/rebac.service';
import { MalwareScannerService } from '../media/malware-scanner.service';
import { LocalDiskStorageAdapter } from '../media/storage.adapter';
import { RealtimeTelemetryService } from '../realtime/realtime-telemetry.service';

const EXPORT_COOLDOWN_DAYS = 7;
const EXPORT_LINK_TTL_HOURS = 24;

/**
 * Phase 2I Production Operations, Self-Service Export & Compliance Service:
 *  - Authenticated Self-Service JSON Export (`CHAT-DEC-10` Option A: password re-auth, 1 / 7 days,
 *    strict user scoping excluding deleted-for-self content, peer private fields & credentials)
 *  - RBAC Admin Health & Messaging Telemetry Snapshot
 *  - RBAC Admin Read-Only Retention Dry-Run honoring `has_legal_hold = TRUE` & indefinite active retention
 */
@Injectable()
export class ProductionOpsService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
    @Inject(RebacService) private readonly rebac: RebacService,
    @Inject(LocalDiskStorageAdapter) private readonly storage: LocalDiskStorageAdapter,
    @Inject(MalwareScannerService) private readonly scanner: MalwareScannerService,
    @Optional()
    @Inject(RealtimeTelemetryService)
    private readonly telemetry?: RealtimeTelemetryService,
  ) {}

  // ===========================================================================
  // 1. SELF-SERVICE DATA EXPORT (CHAT-DEC-10 Option A — 1 / 7 days, re-auth)
  // ===========================================================================

  async requestDataExport(auth: AuthContext, currentPassword: string) {
    this.authz.assertAccountCanPerform(auth, 'read');

    const userRes = await this.db.query<{
      id: string | number;
      username: string;
      full_name: string;
      email: string | null;
      phone_e164: string | null;
      password_hash: string;
      account_visibility: string;
      account_status: string;
      preferred_language: string;
      created_at: string | Date;
    }>(
      `SELECT id, username, full_name, email, phone_e164, password_hash,
              account_visibility, account_status, preferred_language, created_at
       FROM users
       WHERE id = $1::bigint`,
      [auth.userId],
    );
    if (userRes.rows.length === 0) {
      throw Errors.unauthorized('AUTH_INVALID_TOKEN', 'User account not found.', 'الحساب غير موجود.');
    }
    const user = userRes.rows[0];

    // Mandatory password re-authentication before exporting personal messaging history!
    const passwordOk = await this.crypto.verifyPassword(user.password_hash, currentPassword);
    if (!passwordOk) {
      throw Errors.unauthorized(
        'AUTH_REAUTH_FAILED',
        'Current password verification failed.',
        'فشل التحقق من كلمة المرور الحالية.',
      );
    }

    // CHAT-DEC-10 Option A: 1 self-service export per 7 days
    const recentRes = await this.db.query<{ created_at: string | Date }>(
      `SELECT created_at
       FROM data_export_jobs
       WHERE user_id = $1::bigint
         AND status IN ('queued', 'completed')
         AND created_at > NOW() - INTERVAL '${EXPORT_COOLDOWN_DAYS} days'
       ORDER BY created_at DESC
       LIMIT 1`,
      [auth.userId],
    );
    if (recentRes.rows.length > 0) {
      const nextEligibleMs =
        new Date(recentRes.rows[0].created_at).getTime() + EXPORT_COOLDOWN_DAYS * 86_400_000;
      const retryAfterSec = Math.max(60, Math.ceil((nextEligibleMs - Date.now()) / 1000));
      throw Errors.rateLimited(
        'EXPORT_RATE_LIMITED',
        retryAfterSec,
        'Data export is limited to once every 7 days.',
        'يُسمح بتصدير البيانات مرة واحدة كل 7 أيام.',
      );
    }

    const privacy = await this.rebac.getPrivacySettings(auth.userId);

    // Strictly scoped export: exclude deleted-for-self, hide deleted-for-everyone body,
    // exclude declined requests from blocked users, and NEVER include credentials or peer private fields!
    const [convsRes, msgsRes, pollsRes, eventsRes, callsRes, devicesRes] = await Promise.all([
      this.db.query<{
        conversation_id: string | number;
        peer_user_id: string | number;
        request_status: string;
        archived_at: string | Date | null;
        pinned_at: string | Date | null;
        muted_until: string | Date | null;
        joined_at: string | Date;
      }>(
        `SELECT cp.conversation_id, cp.peer_user_id, cp.request_status,
                cp.archived_at, cp.pinned_at, cp.muted_until, cp.joined_at
         FROM conversation_participants cp
         WHERE cp.user_id = $1::bigint
           AND NOT (
             cp.request_status = 'declined'
             AND EXISTS (
               SELECT 1 FROM blocks b
               WHERE (b.blocker_user_id = $1::bigint AND b.blocked_user_id = cp.peer_user_id)
                  OR (b.blocker_user_id = cp.peer_user_id AND b.blocked_user_id = $1::bigint)
             )
           )
         ORDER BY cp.joined_at DESC`,
        [auth.userId],
      ),
      this.db.query<{
        id: string | number;
        conversation_id: string | number;
        sender_user_id: string | number;
        message_type: string;
        body_text: string | null;
        deleted_for_everyone_at: string | Date | null;
        edited_at: string | Date | null;
        created_at: string | Date;
      }>(
        `SELECT m.id, m.conversation_id, m.sender_user_id, m.message_type,
                m.body_text, m.deleted_for_everyone_at, m.edited_at, m.created_at
         FROM messages m
         JOIN conversation_participants cp
           ON cp.conversation_id = m.conversation_id AND cp.user_id = $1::bigint
         WHERE NOT EXISTS (
           SELECT 1 FROM message_deletions md
           WHERE md.message_id = m.id AND md.user_id = $1::bigint
         )
         ORDER BY m.id ASC
         LIMIT 5000`,
        [auth.userId],
      ),
      this.db.query<{ id: string | number; conversation_id: string | number; question: string; created_at: string | Date }>(
        `SELECT id, conversation_id, question, created_at
         FROM polls
         WHERE creator_user_id = $1::bigint AND deleted_at IS NULL
         ORDER BY created_at DESC`,
        [auth.userId],
      ),
      this.db.query<{
        id: string | number;
        conversation_id: string | number;
        title: string;
        starts_at: string | Date;
        timezone: string;
        status: string;
      }>(
        `SELECT id, conversation_id, title, starts_at, timezone, status
         FROM chat_events
         WHERE creator_user_id = $1::bigint AND deleted_at IS NULL
         ORDER BY created_at DESC`,
        [auth.userId],
      ),
      this.db.query<{
        id: string;
        conversation_id: string | number;
        call_type: string;
        state: string;
        duration_seconds: number | null;
        created_at: string | Date;
      }>(
        `SELECT id, conversation_id, call_type, state, duration_seconds, created_at
         FROM calls
         WHERE caller_user_id = $1::bigint OR callee_user_id = $1::bigint
         ORDER BY created_at DESC
         LIMIT 500`,
        [auth.userId],
      ),
      this.db.query<{
        id: string | number;
        provider: string;
        device_platform: string;
        device_label: string | null;
        is_active: boolean;
        created_at: string | Date;
      }>(
        `SELECT id, provider, device_platform, device_label, is_active, created_at
         FROM device_tokens
         WHERE user_id = $1::bigint
         ORDER BY created_at DESC`,
        [auth.userId],
      ),
    ]);

    const exportBundle = {
      schemaVersion: 'yamna_chat_export_v1',
      exportedAt: new Date().toISOString(),
      account: {
        id: String(user.id),
        username: user.username,
        fullName: user.full_name,
        email: user.email,
        phoneE164: user.phone_e164,
        accountVisibility: user.account_visibility,
        preferredLanguage: user.preferred_language,
        createdAt: new Date(user.created_at).toISOString(),
      },
      privacySettings: privacy,
      conversations: convsRes.rows.map((c) => ({
        conversationId: String(c.conversation_id),
        peerUserId: String(c.peer_user_id),
        requestStatus: c.request_status,
        archivedAt: c.archived_at ? new Date(c.archived_at).toISOString() : null,
        pinnedAt: c.pinned_at ? new Date(c.pinned_at).toISOString() : null,
        mutedUntil: c.muted_until ? new Date(c.muted_until).toISOString() : null,
      })),
      messages: msgsRes.rows.map((m) => ({
        id: String(m.id),
        conversationId: String(m.conversation_id),
        senderUserId: String(m.sender_user_id),
        messageType: m.message_type,
        bodyText: m.deleted_for_everyone_at !== null ? null : m.body_text,
        deletedForEveryone: m.deleted_for_everyone_at !== null,
        editedAt: m.edited_at ? new Date(m.edited_at).toISOString() : null,
        createdAt: new Date(m.created_at).toISOString(),
      })),
      pollsCreated: pollsRes.rows.map((p) => ({
        id: String(p.id),
        conversationId: String(p.conversation_id),
        question: p.question,
        createdAt: new Date(p.created_at).toISOString(),
      })),
      chatEventsCreated: eventsRes.rows.map((e) => ({
        id: String(e.id),
        conversationId: String(e.conversation_id),
        title: e.title,
        startsAt: new Date(e.starts_at).toISOString(),
        timezone: e.timezone,
        status: e.status,
      })),
      calls: callsRes.rows.map((c) => ({
        callId: c.id,
        conversationId: String(c.conversation_id),
        callType: c.call_type,
        state: c.state,
        durationSeconds: c.duration_seconds,
        createdAt: new Date(c.created_at).toISOString(),
      })),
      registeredDevices: devicesRes.rows.map((d) => ({
        deviceId: String(d.id),
        provider: d.provider,
        platform: d.device_platform,
        deviceLabel: d.device_label,
        isActive: Boolean(d.is_active),
        createdAt: new Date(d.created_at).toISOString(),
      })),
    };

    const jsonBuffer = Buffer.from(JSON.stringify(exportBundle, null, 2), 'utf8');
    const jobId = crypto.randomUUID();
    const downloadToken = crypto.randomBytes(24).toString('hex');
    const downloadTokenHash = crypto.createHash('sha256').update(downloadToken).digest('hex');
    const storageKey = `exports/${auth.userId}/${jobId}.json`;
    const expiresAt = new Date(Date.now() + EXPORT_LINK_TTL_HOURS * 3600_000).toISOString();

    await this.storage.putObject(storageKey, jsonBuffer);
    await this.db.query(
      `INSERT INTO data_export_jobs (
         id, user_id, status, download_token_hash, storage_key, file_size_bytes, expires_at, completed_at
       )
       VALUES ($1::uuid, $2::bigint, 'completed', $3, $4, $5, $6, NOW())`,
      [jobId, auth.userId, downloadTokenHash, storageKey, jsonBuffer.length, expiresAt],
    );

    return {
      jobId,
      status: 'completed' as const,
      fileSizeBytes: jsonBuffer.length,
      downloadToken,
      downloadUrl: `/api/v1/privacy/data-export/${jobId}/download`,
      expiresAt,
    };
  }

  async getExportJobStatus(auth: AuthContext, jobId: string) {
    this.authz.assertAccountCanPerform(auth, 'read');
    const res = await this.db.query<{
      id: string;
      status: string;
      file_size_bytes: string | number | null;
      expires_at: string | Date;
      created_at: string | Date;
      completed_at: string | Date | null;
    }>(
      `SELECT id, status, file_size_bytes, expires_at, created_at, completed_at
       FROM data_export_jobs
       WHERE id = $1::uuid AND user_id = $2::bigint`,
      [jobId, auth.userId],
    );
    if (res.rows.length === 0) {
      throw Errors.notFound('Export job not found.', 'طلب تصدير البيانات غير موجود.');
    }
    const r = res.rows[0];
    return {
      jobId: r.id,
      status: new Date(r.expires_at).getTime() <= Date.now() ? 'expired' : r.status,
      fileSizeBytes: r.file_size_bytes !== null ? Number(r.file_size_bytes) : null,
      expiresAt: new Date(r.expires_at).toISOString(),
      createdAt: new Date(r.created_at).toISOString(),
      completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
    };
  }

  async downloadExportBundle(auth: AuthContext, jobId: string, rawToken: string): Promise<Buffer> {
    this.authz.assertAccountCanPerform(auth, 'read');
    const res = await this.db.query<{
      storage_key: string | null;
      download_token_hash: string | null;
      expires_at: string | Date;
      status: string;
    }>(
      `SELECT storage_key, download_token_hash, expires_at, status
       FROM data_export_jobs
       WHERE id = $1::uuid AND user_id = $2::bigint`,
      [jobId, auth.userId],
    );
    if (res.rows.length === 0) {
      throw Errors.notFound('Export job not found.', 'طلب تصدير البيانات غير موجود.');
    }
    const row = res.rows[0];
    const storageKey = row.storage_key;
    const expectedHash = row.download_token_hash;
    if (!storageKey || !expectedHash) {
      throw Errors.notFound('Export job not found.', 'طلب تصدير البيانات غير موجود.');
    }
    if (row.status !== 'completed' || new Date(row.expires_at).getTime() <= Date.now()) {
      throw Errors.conflict('EXPORT_EXPIRED', 'Export download link has expired.', 'انتهت صلاحية رابط تحميل البيانات.');
    }

    const suppliedHash = crypto.createHash('sha256').update(rawToken ?? '').digest('hex');
    const expectedBuf = Buffer.from(expectedHash, 'hex');
    const suppliedBuf = Buffer.from(suppliedHash, 'hex');
    if (expectedBuf.length !== suppliedBuf.length || !crypto.timingSafeEqual(expectedBuf, suppliedBuf)) {
      throw Errors.forbidden('EXPORT_TOKEN_INVALID', 'Invalid export download token.', 'رمز تحميل البيانات غير صالح.');
    }

    const data = await this.storage.getObject(storageKey);
    if (!data) {
      throw Errors.notFound('Export archive not found in storage.', 'ملف التصدير غير موجود في التخزين.');
    }
    return data;
  }

  // ===========================================================================
  // 2. RBAC ADMIN MONITORING & RETENTION DRY-RUN (CHAT-DEC-10 + Phase 2I Ops)
  // ===========================================================================

  private assertAdminRole(auth: AuthContext): void {
    this.authz.assertAccountCanPerform(auth, 'read');
    const upper = new Set(auth.roles.map((r) => r.toUpperCase()));
    if (!upper.has('SUPER_ADMIN') && !upper.has('ADMIN') && !auth.permissions.includes('*')) {
      throw Errors.forbidden(
        'FORBIDDEN_ADMIN_ONLY',
        'Platform administrator privileges are required.',
        'يلزم صلاحية مدير منصة للوصول إلى هذا المورد.',
      );
    }
  }

  async getMessagingOpsHealth(auth: AuthContext) {
    this.assertAdminRole(auth);
    const [convCnt, msgCnt, activeCalls, openUploads, scanStats, openReports, activeDevices] = await Promise.all([
      this.db.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM conversations`),
      this.db.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM messages`),
      this.db.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM call_active_participants`),
      this.db.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM media_upload_sessions WHERE status = 'open'`),
      this.db.query<{ scan_status: string; cnt: string }>(
        `SELECT scan_status, COUNT(*) AS cnt FROM media_assets WHERE scope = 'chat' GROUP BY scan_status`,
      ),
      this.db.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM message_reports WHERE status IN ('open','in_review')`),
      this.db.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM device_tokens WHERE is_active = TRUE`),
    ]);

    const chatMediaByScanStatus: Record<string, number> = {};
    for (const r of scanStats.rows) {
      chatMediaByScanStatus[r.scan_status] = Number(r.cnt);
    }

    return {
      status: 'healthy',
      generatedAt: new Date().toISOString(),
      scannerAdapter: this.scanner.getAdapterName(),
      counts: {
        conversations: Number(convCnt.rows[0].cnt),
        messages: Number(msgCnt.rows[0].cnt),
        activeCallParticipants: Number(activeCalls.rows[0].cnt),
        openUploadSessions: Number(openUploads.rows[0].cnt),
        openModerationReports: Number(openReports.rows[0].cnt),
        activePushDevices: Number(activeDevices.rows[0].cnt),
      },
      chatMediaByScanStatus,
      realtimeTelemetry: this.telemetry?.getSnapshot() ?? null,
    };
  }

  /**
   * Read-only Retention Dry-Run honoring `CHAT-DEC-10` Option A & `has_legal_hold = TRUE`:
   *  - Active messages: NEVER auto-purged (0 eligible)
   *  - Unattached orphan chat media > 24h: eligible
   *  - `message_edits` > 90 days: ONLY rows whose parent message has `has_legal_hold = FALSE`!
   *  - `call_events` > 90 days: eligible
   *  - Expired `messaging_rate_limits` & `data_export_jobs`: eligible
   */
  async runRetentionDryRun(auth: AuthContext) {
    this.assertAdminRole(auth);
    const [orphanMedia, editsPurgeable, editsHeld, oldCallEvents, expiredRateLimits, expiredExports] =
      await Promise.all([
        this.db.query<{ cnt: string }>(
          `SELECT COUNT(*) AS cnt FROM media_assets ma
           WHERE ma.scope = 'chat'
             AND ma.expires_if_unattached_at IS NOT NULL
             AND ma.expires_if_unattached_at < NOW()
             AND NOT EXISTS (SELECT 1 FROM message_attachments att WHERE att.media_asset_id = ma.id)`,
        ),
        this.db.query<{ cnt: string }>(
          `SELECT COUNT(*) AS cnt
           FROM message_edits me
           JOIN messages m ON m.id = me.message_id
           WHERE me.edited_at < NOW() - INTERVAL '90 days'
             AND m.has_legal_hold = FALSE`,
        ),
        this.db.query<{ cnt: string }>(
          `SELECT COUNT(*) AS cnt
           FROM message_edits me
           JOIN messages m ON m.id = me.message_id
           WHERE me.edited_at < NOW() - INTERVAL '90 days'
             AND m.has_legal_hold = TRUE`,
        ),
        this.db.query<{ cnt: string }>(
          `SELECT COUNT(*) AS cnt FROM call_events WHERE created_at < NOW() - INTERVAL '90 days'`,
        ),
        this.db.query<{ cnt: string }>(
          `SELECT COUNT(*) AS cnt FROM messaging_rate_limits WHERE window_expires_at < NOW() - INTERVAL '60 minutes'`,
        ),
        this.db.query<{ cnt: string }>(
          `SELECT COUNT(*) AS cnt FROM data_export_jobs WHERE expires_at < NOW()`,
        ),
      ]);

    return {
      dryRun: true,
      executedAt: new Date().toISOString(),
      policy: 'CHAT-DEC-10 Option A',
      eligibleForPurge: {
        activeMessages: 0, // Indefinite retention capped by media quota (PD-01 / CHAT-DEC-10)
        unattachedChatMedia24h: Number(orphanMedia.rows[0].cnt),
        messageEditsOlderThan90dWithoutLegalHold: Number(editsPurgeable.rows[0].cnt),
        callEventsOlderThan90d: Number(oldCallEvents.rows[0].cnt),
        expiredMessagingRateLimits: Number(expiredRateLimits.rows[0].cnt),
        expiredDataExports: Number(expiredExports.rows[0].cnt),
      },
      protectedByLegalHold: {
        messageEditsOlderThan90dRetained: Number(editsHeld.rows[0].cnt),
      },
    };
  }
}
