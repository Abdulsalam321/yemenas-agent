# YAMNA — COMMAND 00: Execution Preflight & Repository Safety Audit Report

**Document:** `docs/engineering/messaging/execution/COMMAND_00_PREFLIGHT_REPORT.md`  
**Execution Pack:** `YAMNA_EXECUTION_PART_1_GOVERNANCE_AND_FOUNDATION.md` — `COMMAND 00`  
**Audit Date:** `2026-11-23T22:33+03:00`  
**Audit Mode:** Strictly Read-Only (zero edits to existing source/docs, zero package installations, zero migrations created/executed, zero database alterations, zero Git state changes/commits)  
**COMMAND 00 Verdict:** **`APPROVED`** *(Preflight Audit Complete)*  
**Go / No-Go Recommendations:**
- **`COMMAND 01` (Specification Conflict Resolution — Docs Only):** **`GO`**
- **`COMMAND 02` (Product Decision Approval Pack):** **`GO (SEQUENTIALLY AFTER COMMAND 01)`**
- **`Gate 2AB-Close` (`COMMAND 03` — Remediate `REV-01`–`REV-08`):** **`NO-GO — BLOCKED`** *(pending `COMMAND 01`, explicit Product Owner approval of `CHAT-DEC-08`, and external PostgreSQL 16 availability for `REV-10`)*

---

## 1. Repository, Git & Worktree Baseline (Empirically Verified)

| Check | Command Executed | Observed Result |
| :--- | :--- | :--- |
| **Repository Root** | `(Get-Location).Path` | `C:\xampp\htdocs\the end` |
| **Active Branch** | `git branch --show-current` | `feat/messaging-p0-foundation` |
| **HEAD Commit** | `git log -n 5 --oneline` | `49deb6d chore(baseline): restore exact pre-corruption rate-limit.service.ts for compiling baseline`<br>`117f17b chore: baseline snapshot before messaging Phase 2A (docs 01-07 approved)` |
| **Staged Changes** | `git diff --cached --stat` | Empty (**`0`** staged files) |
| **Whitespace / Conflict Check** | `git diff --check` | Exit code **`0`** (zero conflict markers, zero trailing whitespace violations) |
| **Unstaged Tracked Modified Files** | `git status --porcelain=v1 -uall` | **`32`** tracked files modified |
| **Untracked Files (Prior to This Report)** | `git status --porcelain=v1 -uall` | **`40`** untracked files (`2` SQL, `11` `MessagingModule`, `6` API spec files, `7` `features/messaging/` web files, `1` `messaging-ui.test.ts`, `13` docs under `docs/engineering/messaging/`) |
| **Tracked Generated Cache (`REV-06`)** | `git ls-files apps/web/tsconfig.tsbuildinfo` | `apps/web/tsconfig.tsbuildinfo` (**still tracked in Git** and modified) |
| **Running Local Dev Daemons** | Background task inspection | `npm run dev:api` (`http://localhost:4000/api/v1`, `pglite`) and `npm run dev:web` (`http://localhost:3000`, Next.js 14) active during audit (untouched) |

### 1.1 Applicability of Commit `49deb6d` Baseline & Post-Review Changes Preserved
- **Is `49deb6d` still the Git HEAD?** **YES** — zero new commits have been added since `49deb6d`.
- **Has the working tree changed since `PHASE_2A_2B_INDEPENDENT_REVIEW.md` (`COMMAND 04`)?** **YES — SIGNIFICANTLY.** Direct `git status` comparison against `PHASE_2A_2B_INDEPENDENT_REVIEW.md` §1.1 (`18` tracked modified + `22` untracked) confirms **three distinct post-`COMMAND 04` change waves** now coexist uncommitted on top of Phase 2A/2B and MUST be preserved:
  1. **Wave A — Preserved Phase 0A / 2A / 2B Backend & Docs (`18` tracked + `22` untracked):**
     - Tracked: `apps/api/src/app.module.ts`, `apps/api/src/kernel/rate-limit.service.ts`, `notifications.{controller,service}.ts`, `social-hub.{controller,schemas,service}.ts`, `packages/shared/src/notifications.ts`, `p2`/`p4`/`r4b` specs, `docs/engineering/messaging/02`–`07`, `apps/web/tsconfig.tsbuildinfo`.
     - Untracked: `008_messaging_normalized_schema.sql`, `008_messaging_normalized_schema.rollback.sql`, `apps/api/src/modules/messaging/*` (11 files), `apps/api/src/test/messaging.*.spec.ts` (6 files), `PHASE_0A`/`2A`/`2B` reports + `PHASE_2A_2B_INDEPENDENT_REVIEW.md`.
  2. **Wave B — Post-Review Messaging UI Reconstruction + Live Online Presence & Mutual Friends (`14` additional tracked + `8` untracked):**
     - Tracked: `apps/api/src/modules/social/social-graph.service.ts` (adds `mutualFriendsCount` in `discoverProfiles` & `listFriends`), `apps/web/src/app/globals.css`, `apps/web/src/app/page.tsx`, `apps/web/src/components/AppSidebar.tsx`, `FeedContentPanel.tsx`, `Icons.tsx`, `RealtimeProvider.tsx`, `SocialHubPanels.tsx`, `SocialPrivacyPanel.tsx`, `apps/web/src/lib/api.ts`, `query-keys.ts`, `realtime-client.ts`, `apps/web/tests/p4-recovery.test.ts`, `realtime-client.test.ts`.
     - Untracked: `apps/web/src/features/messaging/` (7 files) and `apps/web/tests/messaging-ui.test.ts`.
  3. **Wave C — Master Specification Suite (`8` untracked docs):**
     - `docs/engineering/messaging/YAMNA_CHAT_{SYSTEM_MASTER_SPEC,ARCHITECTURE,SECURITY_AND_PRIVACY,TECHNOLOGY_AND_COST_MATRIX,DATA_MODEL,API_AND_REALTIME_CONTRACTS,IMPLEMENTATION_ROADMAP,DECISION_REGISTER}.md`.
- **Governance Impact:** Any future commit strategy in `Gate 2AB-Close` MUST explicitly separate or account for Wave A vs. Wave B vs. Wave C files rather than blindly running `git add .`.

---

## 2. Package, Workspace, Runtime & Configuration Audit

- **Runtime:** `Node.js v18.20.4`, `npm 10.7.0`.
- **Workspace Scripts (Exact Discovered in [`package.json`](../../../../package.json)):**
  - `dev:api`, `dev:web`, `build:shared`, `build:api`, `build:web`, `test:api`, `test:perf`, `test:perf:r2`, `test:perf:r3`, `test:perf:r4`, `test:perf:realtime`, `typecheck`.
  - Note: No root `test:web` script exists; frontend tests under `apps/web/tests/` (`8` `.test.ts` files) are executed via `npx tsx apps/web/tests/<file>.test.ts`.
- **Installed Dependencies (Exact Evidence from `package.json`):**
  - `@yamna/api`: `@electric-sql/pglite ^0.2.15`, `@nestjs/{common,core,platform-express,platform-socket.io,websockets} ^10.4.7`, `@node-rs/argon2 ^2.0.2`, `dotenv ^16.4.5`, `express ^4.21.1`, `helmet ^7.1.0`, `jsonwebtoken ^9.0.2`, `pg ^8.13.1`, `reflect-metadata ^0.2.2`, `rxjs ^7.8.1`, `socket.io ^4.8.1`, `zod ^3.23.8`.
  - `@yamna/web`: `@tanstack/react-query ^5.62.7`, `next 14.2.35`, `react ^18.3.1`, `react-dom ^18.3.1`, `socket.io-client ^4.8.1`.
  - `@yamna/shared`: zero runtime dependencies.
  - **Confirmed NOT installed:** `redis`, `ioredis`, `@aws-sdk/client-s3`, `sharp`, `fluent-ffmpeg`, `clamscan`, `leaflet`, `emojibase-data`, `emoji-mart`, `web-push`, `firebase-admin`, `mediasoup`, `playwright`, `puppeteer`.
- **Database Driver & Configuration (Non-Secret Env Key Inspection):**
  - `.env` and `apps/api/.env` exist (keys verified: `NODE_ENV`, `PORT`, `CORS_ORIGIN`, `DATABASE_DRIVER`, `PGLITE_DATA_DIR`, `JWT_ACCESS_SECRET`, `TOKEN_HMAC_SECRET`, `TOTP_ENCRYPTION_KEY`, `AUTH_VERIFICATION_MODE`, `ACCESS_TOKEN_TTL_SECONDS`, `REFRESH_TOKEN_TTL_DAYS`, `BOOTSTRAP_SUPER_ADMIN_*`, `EXPOSE_DEV_VERIFICATION_TOKENS`, `NEXT_PUBLIC_API_BASE_URL`).
  - `DATABASE_URL` = **`UNSET`**; `TEST_POSTGRES_URL` = **`UNSET`**; active dev driver defaults to **`pglite`** (`apps/api/.data/yamna-pg`, [`apps/api/src/kernel/config.ts:43-47`](../../../../apps/api/src/kernel/config.ts#L43-L47)) and `REALTIME_PUBSUB` defaults to **`memory`**.
  - **Migrations Present (`8` files):** `001` through `008_messaging_normalized_schema.sql` under `apps/api/src/db/migrations/`; `1` rollback script (`008_messaging_normalized_schema.rollback.sql`) isolated under `apps/api/src/db/rollbacks/`.
  - **Test Suites Present:** `21` Jest `*.spec.ts` files under `apps/api/src/test/` and `8` `*.test.ts` files under `apps/web/tests/`.

---

## 3. Off-Webroot Backup Integrity & Live DB Drift Evidence (Non-Destructive)

| Check | Verified Path / Value | Status |
| :--- | :--- | :---: |
| **Off-Webroot Backup Location** | `C:\Users\DigitalPoint\yamna-backups\2026-11-23-phase0a\yamna-pg` (strictly outside `C:\xampp\htdocs`) | **VERIFIED** |
| **Legacy Webroot Backup Removed** | `C:\xampp\htdocs\yamna-backups` → `Test-Path = False` | **VERIFIED** |
| **Backup File Count** | **`1,211`** files (matches `PHASE_0A_GIT_AND_BACKUP_REPORT.md` & `PHASE_2A_2B_INDEPENDENT_REVIEW.md` §1.2 verbatim) | **VERIFIED** |
| **Backup Total Size** | **`30,971,305`** bytes (byte-exact match to Phase 0A report) | **VERIFIED** |
| **Backup `PG_VERSION`** | **`16`** | **VERIFIED** |
| **Backup Recursive Manifest SHA-256** | `80b73e8358a9ca4419e508d46e9798e4c282e6bc062782f64b1f23201f06abc2` (computed non-destructively over all 1,211 sorted files) | **VERIFIED** |
| **Live Local Dev DB (`apps/api/.data/yamna-pg`)** | **`1,233`** files, **`31,372,713`** bytes, last write `2026-11-23T22:22:14+03:00` | **CONFLICTING WITH STALE `COMMAND 04` CLAIM** |

> **Critical Drift Finding (`PRE-DRIFT-01`):** `PHASE_2A_2B_INDEPENDENT_REVIEW.md` §1.2 recorded `0` SHA-256 diffs between live `apps/api/.data/yamna-pg` and the Phase 0A backup at the time of `COMMAND 04`. Since then, running the local dev API applied Migration `008` and seeded 6 dev mutual-friend accounts (`1,211 → 1,233` files; `+401,408` bytes). The pre-`008` Phase 0A backup at `C:\Users\DigitalPoint\yamna-backups\2026-11-23-phase0a\yamna-pg` remains **100% intact and recoverable**, while the live dev DB now represents a post-`008` development state.

---

## 4. Verification Matrix for `REV-01` Through `REV-10` (Current Live Source Check)

Every finding from [`PHASE_2A_2B_INDEPENDENT_REVIEW.md` §11](../PHASE_2A_2B_INDEPENDENT_REVIEW.md#L188-L200) was re-verified directly against current source files on disk:

| Finding ID | Severity | Verified Source & Exact Current Lines | Current Status | Exact Observed Evidence |
| :--- | :---: | :--- | :---: | :--- |
| **`REV-01`** | **Medium** | [`messaging.repository.ts:376-395,438-448`](../../../../apps/api/src/modules/messaging/messaging.repository.ts#L376-L395) | **`OPEN` (Confirmed)** | `listParticipantConversations` still uses `(cp.request_status = 'accepted' OR EXISTS (SELECT 1 FROM friendships ...))` in `WHERE`, defeating `idx_conv_part_inbox_order` and causing the `Sort` + `510`-buffer plan regression (`>150` budget). |
| **`REV-02`** | **Medium** | [`messaging.repository.ts:393`](../../../../apps/api/src/modules/messaging/messaging.repository.ts#L393), [`messaging-policy.service.ts:106,138`](../../../../apps/api/src/modules/messaging/messaging-policy.service.ts#L106), [`messaging.types.ts:208-278`](../../../../apps/api/src/modules/messaging/messaging.types.ts#L208-L278), [`identity.service.ts:1557-1575`](../../../../apps/api/src/modules/identity/identity.service.ts#L1557-L1575) | **`OPEN` (Confirmed)** | `VISIBLE_STATUSES_SQL` & `rebac.resolveVisibleTarget` still hide `deleted_anonymized` threads (`404 USER_NOT_FOUND`), `evaluateConversationCapabilities` has no `deleted_anonymized` read-only path, and `IdentityService.anonymizeAccount` still does NOT null `avatar_media_id`, `cover_media_id`, `city`, `work_title`, `website_url`, or `full_name_normalized_ar`. |
| **`REV-03a`** | **Medium** | [`messaging.reliability-security.spec.ts:405-461`](../../../../apps/api/src/test/messaging.reliability-security.spec.ts#L405-L461) | **`OPEN` (Confirmed)** | Test #5 title claims coverage of `restricted` `markRead` and `deactivated`/`deleted` accounts, yet test body only asserts `restricted` `GET /messages/requests`, `POST /messages`, `POST /accept`, `POST /reject`, and `suspended` caller/target. |
| **`REV-03b`** | **Medium** | [`messages.service.ts:384-430`](../../../../apps/api/src/modules/messaging/messages.service.ts#L384-L430) | **`OPEN` (Confirmed)** | Step 6 `23505` + `ROLLBACK TO SAVEPOINT sp_msg_quota_insert` catch block (`lines 399-428`) remains unreachable in PGlite `withPgliteLock` tests and lacks a dedicated application-layer fault test. |
| **`REV-04a`** | **Low** | [`message-requests.service.ts:190-196`](../../../../apps/api/src/modules/messaging/message-requests.service.ts#L190-L196) | **`OPEN` (Partially Documented)** | Throws `MESSAGE_REQUEST_ALREADY_ACCEPTED`; added to `YAMNA_CHAT_API_AND_REALTIME_CONTRACTS.md` §4, still absent from legacy `04_API_AND_EVENT_CONTRACTS.md` §3.2. |
| **`REV-04b`** | **Low** | [`conversations.service.ts:175-182`](../../../../apps/api/src/modules/messaging/conversations.service.ts#L175-L182) | **`OPEN` (Confirmed)** | `markReadByPeer` still returns synthetic `conversationId: '0'` when no conversation exists. |
| **`REV-04c`** | **Low** | [`messaging.types.ts:20-23`](../../../../apps/api/src/modules/messaging/messaging.types.ts#L20-L23) | **`OPEN — GATED ON CHAT-DEC-08`** | `MESSAGING_BURST_LIMIT = 20` (`/60s`) and `MESSAGING_HOURLY_LIMIT = 300` (`/3600s`) remain hardcoded constants without explicit Product Owner approval (`CHAT-DEC-08`). |
| **`REV-05`** | **Low** | [`messaging.repository.ts:103-117`](../../../../apps/api/src/modules/messaging/messaging.repository.ts#L103-L117) | **`OPEN` (Confirmed)** | Recursive scan across `apps/api/src/**/*.ts` confirms **0 callers** of `findDirectParticipantByPeer`. |
| **`REV-06`** | **Low** | [`.gitignore:1-12`](../../../../.gitignore#L1-L12), `apps/web/tsconfig.tsbuildinfo` | **`OPEN` (Confirmed)** | `*.tsbuildinfo` is absent from `.gitignore`; `apps/web/tsconfig.tsbuildinfo` remains tracked in Git and dirtied on typecheck. |
| **`REV-07`** | **Low** | [`messaging.types.ts:193-199`](../../../../apps/api/src/modules/messaging/messaging.types.ts#L193-L199), [`008_messaging_normalized_schema.rollback.sql:38-55`](../../../../apps/api/src/db/rollbacks/008_messaging_normalized_schema.rollback.sql#L38-L55) | **`OPEN` (Confirmed)** | Non-monotonic legacy unread row (`legacy_read_at IS NULL` with `id <= last_read_message_id`) still derives `'read'` and updates `dm.read_at` during rollback Step 2A. |
| **`REV-08`** | **Low** | [`messages.service.ts:400`](../../../../apps/api/src/modules/messaging/messages.service.ts#L400) | **`OPEN` (Confirmed)** | `if (pgErr?.code === '23505' && idempotencyKey)` still does not guard `pgErr.constraint === 'uq_messages_idempotency'`. *(Note: exact current line is `400`, shifted from `396`.)* |
| **`REV-09`** | **Observation** | [`domain-event-bus.service.ts:93-103`](../../../../apps/api/src/modules/realtime/domain-event-bus.service.ts#L93-L103) | **`ACCEPTED` (`ADR-006`)** | In-process `afterCommit` crash window accepted; recovered deterministically via `?sinceId=`. |
| **`REV-10`** | **Environment Gap** | Local host + `TEST_POSTGRES_URL` | **`OPEN — BLOCKED LOCALLY`** | No external PostgreSQL 16 service is available on this host (`psql`/`postgres`/`docker` all `NOT_INSTALLED`, `TEST_POSTGRES_URL=UNSET`). True multi-connection PG 16 concurrency remains unexecuted. |

---

## 5. Factual Capability & Documentation Inventory

| Domain / Artifact | Classification | Repository Evidence vs. Documentation Claim |
| :--- | :---: | :--- |
| **Eight Master Spec Docs (`YAMNA_CHAT_*.md`)** | **`CONFLICTING` *(minor spec risks for COMMAND 01)*** | All 8 files exist (`16.5 KB–54.5 KB` each). However, as identified in `COMMAND 01` §3, specific technical edge cases still require formal reconciliation in documentation before coding: (a) soft-delete tombstone vs `ON DELETE CASCADE` on polls/chat events, (b) composite `(poll_id, option_id)` DB FK proof, (c) cross-conversation single-active-call-per-user concurrency guarantee, (d) canonical ICE restart contract (`call.signal` `kind:'ice_restart'` vs `call:ice_restart`), (e) fail-closed media scan state defaults, and (f) `CHAT-DEC-06` ZIP vs no-ZIP wording reconciliation. |
| **Phase 2A Migration `008` & Rollback** | **`VERIFIED`** | Both SQL files and `messaging.migration.spec.ts` exist on disk; `008` matches 5 tables + `messages_push` + 7 indexes. |
| **Phase 2B `MessagingModule`** | **`PARTIALLY IMPLEMENTED`** | 11 module files & 5 new spec suites verified on disk, but `REV-01`–`REV-08` remain open (`CONDITIONALLY APPROVED`). |
| **AuthN / AuthZ / ReBAC / Social Graph** | **`VERIFIED`** | Verified in `apps/api/src/modules/authorization/`, `identity/`, `social/`; `social-graph.service.ts` also includes post-review `mutualFriendsCount` in `discoverProfiles` & `listFriends`. |
| **Notifications & Device Tokens** | **`PARTIALLY IMPLEMENTED`** | `notifications`, `notification_preferences.messages_push`, `device_tokens`, `POST /devices`, `DELETE /devices/:token` verified in `notifications.controller.ts:32-85`; external push transport is an in-memory stub (`notifications.service.ts:66,165`). |
| **Realtime Gateway & PubSub** | **`PARTIALLY IMPLEMENTED`** | Socket.IO `4.8.1`, `DomainEventBus`, `InProcessPubSubAdapter`, `PgListenNotifyAdapter`, `PresenceRegistryService` verified; Phase 2C events (`message_request.*`, `messaging.cache_purge`), `dm:typing` `restricted`/`pending` guards, and active-only recovery in `realtime-recovery.ts:369-401` are still missing. |
| **Media Upload & Streaming** | **`PARTIALLY IMPLEMENTED`** | `MediaController`, `MediaService`, `media.binary.ts`, `LocalDiskStorageAdapter` verified; **critical gaps confirmed:** `authorizeMediaAsset` (`media.service.ts:205-320`) lacks chat message auth, `FileInterceptor` buffers up to 50 MB in RAM (`media.controller.ts:99-101`), no audio/document MIME types, no thumbnails/AV scan/quotas/resumable uploads. |
| **Frontend Messaging UI (`features/messaging/`)** | **`PARTIALLY IMPLEMENTED`** | 7 components/utils + `messaging-ui.test.ts` + browser `offline`/`online`/`pagehide` presence lifecycle exist (built post-`COMMAND 04`); `/messages` & `/messages/[peerId]` Next.js routes, notification deep-link click handler (`page.tsx:1164`), and live Chrome Browser QA remain missing. |
| **Rich Messaging (2E), Chat Media/Voice (2F), Contacts/Location/Polls/Events (2G), 1:1 Calling (2H), Push/Export (2I)** | **`MISSING`** | Zero implementation code exists (by design — gated on Phases 2E–2I and `CHAT-DEC-01`–`12`). |
| **Legacy `direct_messages` Table** | **`DEPRECATED`** | Preserved read-only in `005`/`008` strictly for rollback safety; zero active writes. |
| **Live Browser Visual/Responsive QA & Multi-Connection PG 16 Performance** | **`UNKNOWN`** | Cannot be observed empirically on current host due to unavailable `chrome_devtools` MCP / Playwright and absent PostgreSQL 16 server. |
| **Live Dev DB Parity with Phase 0A Backup** | **`CONFLICTING`** | `PHASE_2A_2B_INDEPENDENT_REVIEW.md` §1.2 states live DB matched Phase 0A backup (`1,211` files, `0` diffs); live audit proves `apps/api/.data/yamna-pg` now has `1,233` files (post-`008` + dev seed), while off-`htdocs` Phase 0A backup remains intact at `1,211` files (`30,971,305` bytes). |

---

## 6. Unavailable Test Environments & Tools Matrix (Zero Installations Performed)

| Environment / Tool | Observed Availability | Exact Impact on Execution Phases & Gates |
| :--- | :---: | :--- |
| **External PostgreSQL 16 Server (`psql` / `pg_ctl` / `postgres` / `docker` / `TEST_POSTGRES_URL`)** | **`UNAVAILABLE`** (`NOT_INSTALLED`, `TEST_POSTGRES_URL=UNSET`, 0 PG Windows services) | **Blocks full closure of `REV-10` in `Gate 2AB-Close` (`COMMAND 03`)** and PG 16 multi-connection concurrency / `EXPLAIN (ANALYZE, BUFFERS)` verification across Phases 2E–2H. PGlite runs locally, but per Global Rule #10 PGlite MUST NEVER be claimed as PG 16 concurrency proof. |
| **Browser Automation (`chrome_devtools` MCP / `playwright` / `puppeteer`)** | **`UNAVAILABLE`** *(Desktop `chrome.exe` & `msedge.exe` exist on disk, but neither Playwright/Puppeteer nor Chrome DevTools MCP is installed/loaded)* | **Blocks automated live Browser QA (`Gate 0C` / `Gate 2D-Exit`, `CHAT-BLK-01`)** unless Chrome DevTools MCP is enabled, Playwright is approved/installed, or a documented manual Chrome QA pass is accepted. |
| **Second Independent Physical Client / Device (LAN/WAN)** | **`UNAVAILABLE` (to agent)** | Prevents agent-executed cross-device WAN/mobile validation (iOS Safari `MediaRecorder` `audio/mp4`, locked-screen push behavior, real multi-network WebRTC NAT traversal). |
| **STUN/TURN Server (`Coturn` / `turnserver`)** | **`UNAVAILABLE`** (`NOT_INSTALLED`, no Docker) | Prevents real NAT-traversal & TURN relay (`UDP 3478` / `turns: TCP 443`) testing in **Phase 2H** (localhost loopback WebRTC testing remains feasible without Coturn). |
| **Video/Audio Processor (`FFmpeg` / `ffprobe`)** | **`UNAVAILABLE`** (`NOT_INSTALLED`) | Prevents real video poster thumbnail extraction & transcoding tests in **Phase 2F** (existing pure-TS MP4/WebM duration parser still works without FFmpeg). |
| **Malware Scanner (`ClamAV` `clamd` / `clamscan`)** | **`UNAVAILABLE`** (`NOT_INSTALLED`, no Docker) | Prevents real EICAR virus detection testing in **Phase 2F** (`NoOpDevScannerAdapter` stub only locally; production `clamd` requires Linux/staging). |
| **Object Storage (S3 / R2 / B2 / `minio`)** | **`UNAVAILABLE`** (`minio` `NOT_INSTALLED`, no `@aws-sdk/client-s3`, no S3 env keys) | Limits **Phase 2F** local testing to `LocalDiskStorageAdapter`; S3-compatible multipart/SSE integration requires staging bucket or local MinIO. |
| **External Push Providers (VAPID / FCM / APNs)** | **`UNAVAILABLE`** (no `web-push`/`firebase-admin`, no VAPID/FCM/APNs env keys) | Limits notification testing to `NotificationsService.dispatchedPushLog` in-memory assertions until **Phase 2I** credentials & packages are approved. |

---

## 7. Unresolved Risks & Governance Gaps

1. **Post-Review Uncommitted Worktree Mixing (`RISK-PRE-01`):** Wave A (Phase 2A/2B), Wave B (Messaging UI + Online Presence + Mutual Friends), and Wave C (8 Master Spec docs) currently sit uncommitted together on `feat/messaging-p0-foundation`. Care is required during future commits not to conflate Phase 2A/2B remediation with unrelated UI/spec files.
2. **Specification Edge-Case Conflicts (`RISK-PRE-02`):** Six concrete technical edge cases in the 8 `YAMNA_CHAT_*.md` documents (soft-delete vs cascade, composite poll option FK, cross-conversation single-call-per-user lock, unified ICE restart contract, fail-closed media scan defaults, and `CHAT-DEC-06` ZIP wording) require resolution in **`COMMAND 01`** before any Phase 2E–2H implementation.
3. **12 Pending Product Decisions (`RISK-PRE-03`):** `CHAT-DEC-01` through `CHAT-DEC-12` remain `PENDING USER DECISION`; in particular, **`CHAT-DEC-08`** is an explicit prerequisite to `Gate 2AB-Close` (`COMMAND 03`).
4. **PostgreSQL 16 Verification Gap (`RISK-PRE-04`):** Without an external PG 16 instance (`TEST_POSTGRES_URL`), `REV-10` multi-connection concurrency and PG 16 native `EXPLAIN (ANALYZE, BUFFERS)` cannot be executed on this workstation and must be reported transparently as `BLOCKED` until CI/staging PG 16 is connected.
5. **Live Dev DB Divergence from Phase 0A Backup (`RISK-PRE-05`):** The off-`htdocs` Phase 0A backup (`1,211` files, pre-`008`) is intact and recoverable, whereas live `apps/api/.data/yamna-pg` (`1,233` files) now contains Migration `008` + seeded dev mutual friends.

---

## 8. Go / No-Go Recommendation

| Next Command / Gate | Recommendation | Justification |
| :--- | :---: | :--- |
| **`COMMAND 01` — Specification Conflict Resolution (Docs Only)** | **`GO`** | All 8 specification documents and baseline evidence are verified on disk; strictly documentation-only, zero external tool blockers, directly resolves `RISK-PRE-02`. |
| **`COMMAND 02` — Product Decision Gate (`CHAT-DEC-01`–`12`)** | **`GO (AFTER COMMAND 01)`** | Must follow `COMMAND 01` so the Product Owner approval pack reflects reconciled decision wording (`CHAT-DEC-06`, `CHAT-DEC-08`, etc.). |
| **`Gate 2AB-Close` (`COMMAND 03`)** | **`NO-GO — CURRENTLY BLOCKED`** | Three preconditions are currently unmet: (1) `COMMAND 01` not yet completed, (2) `CHAT-DEC-08` not yet explicitly approved by the Product Owner via `COMMAND 02`, and (3) no external PostgreSQL 16 service is available for `REV-10` verification (if the user later authorizes executing `COMMAND 03` on PGlite only, `REV-10` must be formally reported as `BLOCKED`). |

---

## 9. Changed-File List, Test & Migration Status

- **Files Created:** [`docs/engineering/messaging/execution/COMMAND_00_PREFLIGHT_REPORT.md`](./COMMAND_00_PREFLIGHT_REPORT.md) *(this report only)*
- **Application Source / Existing Docs / Package / Git / DB Changes:** **ZERO** (strictly read-only audit).
- **Migrations / Rollback Executed:** **NONE** (existing `008` & rollback files inspected read-only only).
- **Tests Executed:** None required/authorized beyond read-only inspection in `COMMAND 00` (all 21 API spec files and 8 web test files verified present; no code changed since prior passing runs).

---

## Final Verdict (`COMMAND 00`)

**`APPROVED`** — Preflight audit complete with full empirical evidence. **STOPPED per execution pack rule; awaiting user review and authorization before starting `COMMAND 01`.**
