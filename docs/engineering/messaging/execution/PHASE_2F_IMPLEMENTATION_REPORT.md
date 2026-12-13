# YAMNA Chat System — Phase 2F Implementation Report (`COMMAND 07`)

**Date:** 2026-11-24  
**Phase:** Phase 2F — Chat Media, Voice Notes, Resumable Chunked Uploads & Fail-Closed Malware Scanning  
**Status:** **APPROVED (LOCAL VERIFICATION COMPLETE; EXTERNAL CLAMAV / FFMPEG / S3 / PG 16 REMAIN STAGING GATES)**

---

## 1. Delivered Scope & Approved Decisions Enforced

| Decision / Requirement | Enforced Implementation |
|---|---|
| **`CHAT-DEC-06` Option A (Zero ZIP!)** | Strict chat MIME allowlist enforced in BOTH `010` DB `CHECK` constraints and `CHAT_ALLOWED_MIMES`: Images (`JPEG/PNG/WebP <= 10MB`), Videos (`MP4/WebM <= 50MB/180s`), Voice/Audio (`audio/webm|ogg|mp4|mpeg <= 10MB/300s`), Documents (`PDF`, verified OOXML `DOCX/XLSX/PPTX`, `TXT`, `CSV <= 25MB`). Generic `.zip` archives, spoofed OOXML zips, SVG/HTML/JS, executables (`MZ`/`ELF`), and pixel bombs (`>10,000px` or `>40M px`) are strictly rejected. `1 GB` per-user `scope='chat'` storage quota enforced at upload init. |
| **`CHAT-DEC-12` Option A (Fail-Closed Quarantine-then-Scan)** | DB invariant `chk_media_chat_requires_scan CHECK (scope <> 'chat' OR scan_status <> 'not_required')`; `MalwareScannerService` (`ClamAvTcpScannerAdapter` streaming TCP `INSTREAM` + `NoOpDevScannerAdapter` with EICAR/sentinel detection). Production startup **aborts with `FATAL`** in both `loadConfig()` and `NoOpDevScannerAdapter` / `MalwareScannerService.onModuleInit()` if `NODE_ENV=production` and `mediaScanner.mode !== 'clamav'`. Quarantined assets are immediately deleted from storage; `pending`/`scanning`/`scan_failed` assets are blocked from download AND attachment. |
| **Disk-Backed Resumable Chunked Uploads** | `POST /media/uploads/init`, `PUT /media/uploads/:sessionId/chunk` (bounded `<= 5 MB` raw stream written directly at `Content-Range` disk offset — ZERO 50 MB RAM buffering!), `POST /media/uploads/:sessionId/complete` (streaming SHA-256 + magic-byte validation + EXIF strip + fail-closed scan + `media.scan_completed` realtime event), `DELETE /media/uploads/:sessionId`, `GET /media/:mediaId/thumbnail`. |
| **Authorization & Safe Delivery Headers** | `MediaService.authorizeMediaAsset` enforces fail-closed `scan_status === 'clean'` + active non-blocked conversation membership + deletion visibility on all `scope='chat'` assets (indistinguishable `404` on cross-conversation IDOR). Document downloads enforce `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`, `Cache-Control: private, no-store`. |
| **Message Attachment Integrity & Orphan Cleanup** | `MessagesService` enforces accepted conversations ONLY (`409` on pending requests), caller ownership (`403` on attachment stealing), `scope='chat'`, `scan_status='clean'`, single-use `message_attachments` uniqueness, voice `waveformPeaks`, and `ChatMediaUploadService.purgeOrphanChatMedia()` 24h cleanup. |

---

## 2. Files Added & Updated

- **Database Migration & Rollback:**
  - `apps/api/src/db/migrations/010_messaging_media_and_resumable_uploads.sql`
  - `apps/api/src/db/rollbacks/010_messaging_media_and_resumable_uploads.rollback.sql`
- **Shared Contract & Config:**
  - `packages/shared/src/realtime.ts` (`MEDIA_SCAN_COMPLETED` + Phase 2G/2H contracts)
  - `apps/api/src/kernel/config.ts` (`mediaScanner` config + production `FATAL` guard; fixed `overrides.nodeEnv` handling)
  - `apps/api/src/app.factory.ts` (`Content-Range` / `Content-Disposition` CORS headers)
- **Media Pipeline (`apps/api/src/modules/media/`):**
  - `chat-media.binary.ts` (new), `malware-scanner.service.ts` (new), `chat-media-upload.service.ts` (new)
  - `storage.adapter.ts`, `media.service.ts`, `media.controller.ts`, `apps/api/src/app.module.ts`
- **Messaging Integration:**
  - `apps/api/src/modules/messaging/{messaging.types.ts,messages.service.ts,messaging.controller.ts}`
- **Tests:**
  - `apps/api/src/test/messaging.phase2f.spec.ts`

---

## 3. Verification Evidence

| Check | Result | Notes |
|---|---|---|
| `npm run typecheck` | **PASS (exit 0)** | 0 errors across `@yamna/shared`, `@yamna/api`, `@yamna/web` |
| `messaging.phase2f.spec.ts` | **PASS (5/5 tests)** | Migration `010` up/down + `chk_media_chat_requires_scan`; production `FATAL` guard; resumable chunked retry + EXIF strip + voice waveform + PDF sandbox headers + DOCX + IDOR/stealing/pending guards; ZIP/fake-DOCX/SVG/EXE/pixel-bomb rejection; quarantine deletion + scanner outage fail-closed + 24h orphan purge |
| `r3.content.media.feed.spec.ts` | **PASS** | Zero regression on existing post/feed media uploads |
| `p0d.transactions-media-streaming.spec.ts` | **PASS** | Zero regression on HTTP Range media streaming tickets |
| Live ClamAV (`clamd`) / FFmpeg / S3 / PG 16 | **BLOCKED (Environment)** | Not installed on local workstation; `ClamAvTcpScannerAdapter` & `StorageAdapter` boundaries are implemented and ready for staging deployment |
