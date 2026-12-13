# YAMNA Chat & Calling System — Production Operational Runbooks (`COMMAND 10`)

**Document Version:** 1.0 (Phase 2I)  
**Scope:** PostgreSQL 16 + NestJS Modular Monolith (`apps/api`) + Socket.IO `/realtime` + Media Pipeline (`ClamAV` + S3/Disk) + 1:1 WebRTC Calling (`Coturn`) + Push (`VAPID/FCM/APNs`)

---

## 1. PostgreSQL Database Outage or High Latency

1. **Detection:** `/api/v1/health` degraded, `GET /api/v1/admin/ops/messaging-health` slow, or `PG_LISTEN_NOTIFY` disconnects in logs.
2. **Immediate Triage:**
   - Check PostgreSQL connection pool saturation and lock waits (`pg_stat_activity`, `pg_locks`).
   - Verify canonical lock ordering (`conversations(id)` -> `conversation_participants(user_id ASC)` -> `messages(id)` -> `polls(id)` / `chat_events(id)` and `call_active_participants(user_id ASC)`).
   - Inspect `EXPLAIN (ANALYZE, BUFFERS)` on inbox query (`idx_conv_part_inbox_order`, target `0 Sort` nodes).
3. **Recovery:**
   - Fail over to warm standby or restore from latest verified WAL/basebackup (see §8).
   - Confirm `REALTIME_PUBSUB=pg_notify` reconnects cleanly and clients execute read-only `?sinceId=` delta recovery without message duplication.

---

## 2. Media Object Storage Outage

1. **Detection:** `POST /media/uploads/init` or `GET /media/:mediaId` returns `5xx` storage errors.
2. **Mitigation:**
   - Text messaging, polls, chat events, and 1:1 calling continue unaffected (degraded media mode).
   - Never bypass `MediaService.authorizeMediaAsset` or expose direct unauthenticated bucket URLs.
3. **Recovery:**
   - Restore S3/MinIO connectivity; run `ChatMediaUploadService.purgeOrphanChatMedia()` to clear abandoned `media_upload_sessions` older than 24h.

---

## 3. Malware Scanner (`clamd`) Outage — Fail-Closed Behavior (`CHAT-DEC-12`)

1. **Expected Behavior (By Design):**
   - `ClamAvTcpScannerAdapter` returns `verdict: 'error'`, setting `media_assets.scan_status = 'scan_failed'`.
   - Downloads (`GET /media/:mediaId`) and message attachments (`POST /messages`) **FAIL CLOSED** (`409 MEDIA_SCAN_FAILED`).
   - **NEVER** set `MEDIA_SCANNER_MODE=dev_noop` in production (startup will abort with `FATAL`).
2. **Recovery:**
   - Restart `clamd` daemon & refresh virus definitions (`freshclam`).
   - Verify TCP port `3310` `PING -> PONG` before re-scanning affected `scan_failed` rows.

---

## 4. Push Notification Provider Outage (VAPID / FCM / APNs)

1. **Detection:** Elevated push delivery failures; in-app notifications (`notifications` table) and live Socket.IO `notification.created` continue normally (`BR-NTF-01`).
2. **Mitigation:**
   - Verify `PD-03` zero-preview sanitizer remains active (`sanitizePushPayloadZeroPreview`) — ZERO private message text, coordinates, contacts, or SDP in push logs or retry queues.
   - Rotate expired VAPID/APNs/FCM credentials without modifying `device_tokens` schema; deactivate invalid/410 tokens cleanly.

---

## 5. Coturn TURN Server Outage (1:1 Calling)

1. **Detection:** Elevated `call_events` failures without `media_connected`, or `POST /calls/ice-servers` unreachable TURN hosts.
2. **Mitigation:**
   - Direct LAN/STUN calls may continue; symmetric-NAT calls fail cleanly and release `call_active_participants` via `call:end` or the 45-second `sweepExpiredRingingCalls()` job.
   - Verify Coturn `denied-peer-ip` rules block loopback/private/link-local/multicast ranges (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1/128`, `fc00::/7`, `fe80::/10`).
3. **Recovery:**
   - Restart Coturn (`turnserver`), confirm UDP `3478` + TLS `5349` reachability, and confirm `TURN_SHARED_SECRET` matches `static-auth-secret`.

---

## 6. Stuck Resumable Uploads & Orphan Media Cleanup

1. Inspect open sessions via `GET /api/v1/admin/ops/messaging-health` (`openUploadSessions`).
2. Inspect dry-run purge counts via `POST /api/v1/admin/ops/retention-dry-run`.
3. Run `ChatMediaUploadService.purgeOrphanChatMedia()` (safely skips all rows linked to `message_attachments` or `messages.media_asset_id`) and `RateLimitService.purgeExpiredMessagingBuckets()` (never touches `auth_rate_limits`).

---

## 7. Secret & Key Rotation (`JWT`, `HMAC`, `TOTP`, `TURN`, `VAPID`)

1. **`TURN_SHARED_SECRET`:** Update Coturn (`static-auth-secret`) and `apps/api` env together; existing ephemeral credentials expire naturally within 600 seconds.
2. **`JWT_ACCESS_SECRET` / `TOKEN_HMAC_SECRET`:** Rotate during planned maintenance window; all active sessions re-authenticate cleanly and `RealtimeGateway` disconnects expired sockets immediately.
3. **`VAPID` / `FCM` / `APNs` Keys:** Rotate provider credentials; Web Push clients re-register on next `POST /api/v1/devices` call bound to active `session_id`.

---

## 8. Verified Backup & Restore Procedure (PostgreSQL 16 & Local PGlite)

1. **PostgreSQL 16 Staging/Production:**
   - Take encrypted logical/base backup (`pg_basebackup` / `pg_dump -Fc`) off-webroot with SHA-256 checksum manifest.
   - Restore into an isolated staging DB; verify `schema_migrations` contains `001`..`013`, verify row counts across `users`, `conversations`, `messages`, `message_reports` (`has_legal_hold = TRUE`), `media_assets`, `polls`, `chat_events`, `calls`, and run read-only smoke queries.
2. **Migration Rollback Procedure:**
   - Reversible rollback scripts live exclusively in `apps/api/src/db/rollbacks/008..013*.rollback.sql` (never auto-executed on boot).
   - Always take a verified pre-rollback backup, stop writes, apply rollbacks strictly in reverse numeric order (`013` -> `012` -> ...), and verify `schema_migrations`.

---

## 9. Emergency Session Revocation & Moderation Legal Hold

1. **Compromised Account:** Increment `users.security_version`, revoke rows in `user_sessions` (`revoked_at = NOW()`):
   - Immediately disconnects all Socket.IO sessions (`session.revoked`).
   - Immediately terminates active 1:1 calls bound to revoked sessions (`terminateCallsForRevokedSession`).
   - Immediately stops push delivery to all `device_tokens` bound to revoked sessions (`us.revoked_at IS NULL` check).
2. **Legal Hold (`BR-MSG-03` / `CHAT-DEC-10`):**
   - Reported messages carry `messages.has_legal_hold = TRUE` and `message_reports.message_id ON DELETE RESTRICT`.
   - Retention dry-run and purge jobs **MUST** exclude `has_legal_hold = TRUE` rows from 90-day `message_edits` pruning and message deletion until explicit legal release.
