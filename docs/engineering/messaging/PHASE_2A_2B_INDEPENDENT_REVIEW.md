# YAMNA Messaging — Independent Engineering Review (Phase 2A + Phase 2B)

**Document:** `docs/engineering/messaging/PHASE_2A_2B_INDEPENDENT_REVIEW.md`  
**Audit Command:** `COMMAND 04 — YAMNA INDEPENDENT ENGINEERING REVIEW (READ-ONLY AUDIT)`  
**Date:** `2026-11-23`  
**Audit Mode:** Strictly Read-Only (zero source, test, existing documentation, Git, or database modifications)  
**Final Verdict:** **`CONDITIONALLY APPROVED — MINOR FINDINGS REQUIRE RESOLUTION`**

---

## 1. Review Scope & Git Baseline

### 1.1 Repository & Git State (Independently Verified)
| Check | Command | Observed Result |
| :--- | :--- | :--- |
| **Active Branch** | `git branch --show-current` | `feat/messaging-p0-foundation` |
| **Commit History** | `git log -n 5 --oneline` | `49deb6d chore(baseline): restore exact pre-corruption rate-limit.service.ts for compiling baseline`<br>`117f17b chore: baseline snapshot before messaging Phase 2A (docs 01-07 approved)` |
| **Implementation Commits** | `git log -n 2` | **0** implementation commits (Phase 2A + Phase 2B remain uncommitted for review) |
| **Staged Changes** | `git diff --cached --stat` | Empty (**0** staged files) |
| **Unstaged Tracked Diff** | `git diff --stat` | **18** tracked files modified (`+275` / `-317` lines), including `apps/web/tsconfig.tsbuildinfo` (see §10) |
| **Untracked Files** | `git status --porcelain=v1 -uall` | **22** untracked files (2 SQL migration/rollback files, 11 `MessagingModule` source files, 6 Jest spec files, 3 phase reports) |
| **Whitespace / Conflict Check** | `git diff --check` | Exit code **`0`** (zero conflict markers, zero trailing whitespace violations) |

### 1.2 Persistent Database & Off-`htdocs` Backup Integrity
- **Persistent User DB:** `c:\xampp\htdocs\the end\apps\api\.data\yamna-pg`
- **Relocated Backup Outside `htdocs`:** `C:\Users\DigitalPoint\yamna-backups\2026-11-23-phase0a\yamna-pg`
- **Independent SHA-256 Verification (Live DB vs. Backup):**
  - `live_files = 1211`, `bak_files = 1211`, **`sha256_diffs = 0`** (exit code `0`).
  - Confirmed the persistent user database was neither migrated nor altered during Phase 2A, Phase 2B, or this review.

---

## 2. Files Reviewed

Every material artifact from Phase 0A, Phase 2A, Phase 2B, and the authoritative specifications was inspected directly from source (not taken on faith from implementation reports):

- **Authoritative Specifications & Governance:**
  - [`BUSINESS_RULES.md`](file:///c:/xampp/htdocs/the%20end/BUSINESS_RULES.md#L145-L185), [`02_ARCHITECTURE_DESIGN.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/02_ARCHITECTURE_DESIGN.md), [`03_DATABASE_AND_MIGRATION_DESIGN.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/03_DATABASE_AND_MIGRATION_DESIGN.md), [`04_API_AND_EVENT_CONTRACTS.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/04_API_AND_EVENT_CONTRACTS.md), [`05_UI_UX_SPECIFICATION.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/05_UI_UX_SPECIFICATION.md), [`06_ARCHITECTURE_DECISIONS.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/06_ARCHITECTURE_DECISIONS.md), [`07_IMPLEMENTATION_ROADMAP.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/07_IMPLEMENTATION_ROADMAP.md)
  - [`PHASE_0A_GIT_AND_BACKUP_REPORT.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/PHASE_0A_GIT_AND_BACKUP_REPORT.md), [`PHASE_2A_IMPLEMENTATION_REPORT.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/PHASE_2A_IMPLEMENTATION_REPORT.md), [`PHASE_2B_IMPLEMENTATION_REPORT.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/PHASE_2B_IMPLEMENTATION_REPORT.md)
  - [`package.json`](file:///c:/xampp/htdocs/the%20end/package.json), [`apps/api/package.json`](file:///c:/xampp/htdocs/the%20end/apps/api/package.json), [`.gitignore`](file:///c:/xampp/htdocs/the%20end/.gitignore)
- **Phase 2A SQL & Migration Tests:**
  - [`005_social_hub_home_features.sql`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/migrations/005_social_hub_home_features.sql), [`008_messaging_normalized_schema.sql`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/migrations/008_messaging_normalized_schema.sql), [`008_messaging_normalized_schema.rollback.sql`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/rollbacks/008_messaging_normalized_schema.rollback.sql), [`messaging.migration.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/messaging.migration.spec.ts)
- **Phase 2B `MessagingModule` (all 11 files):**
  - [`messaging.module.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.module.ts), [`messaging.controller.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.controller.ts), [`messaging.types.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.types.ts), [`messaging.schemas.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.schemas.ts), [`messaging.repository.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.repository.ts), [`messaging-policy.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging-policy.service.ts), [`messaging-events.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging-events.service.ts), [`conversations.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/conversations.service.ts), [`messages.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messages.service.ts), [`message-requests.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/message-requests.service.ts), [`messaging-cleanup.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging-cleanup.service.ts)
- **Modified Core / Existing Files & Referenced Kernel/Infrastructure:**
  - [`packages/shared/src/notifications.ts`](file:///c:/xampp/htdocs/the%20end/packages/shared/src/notifications.ts), [`app.module.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/app.module.ts), [`rate-limit.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/kernel/rate-limit.service.ts), [`database.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/kernel/database.service.ts), [`notifications.controller.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/notifications/notifications.controller.ts), [`notifications.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/notifications/notifications.service.ts), [`social-hub.controller.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.controller.ts), [`social-hub.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts), [`social-hub.schemas.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.schemas.ts), [`identity.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/identity/identity.service.ts#L1555-L1620), [`rebac.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/authorization/rebac.service.ts#L1-L130), [`domain-event-bus.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/realtime/domain-event-bus.service.ts), [`realtime-pubsub.adapter.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/realtime/realtime-pubsub.adapter.ts), [`pg-listen-notify.adapter.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/realtime/pg-listen-notify.adapter.ts#L1-L120)
- **Phase 2B & Adapted Legacy Test Suites:**
  - [`messaging.unit.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/messaging.unit.spec.ts), [`messaging.pagination-unread.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/messaging.pagination-unread.spec.ts), [`messaging.read-semantics.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/messaging.read-semantics.spec.ts), [`messaging.requests-policy.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/messaging.requests-policy.spec.ts), [`messaging.reliability-security.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/messaging.reliability-security.spec.ts), [`r4b.social-hub.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/r4b.social-hub.spec.ts), [`p2.realtime-gateway.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/p2.realtime-gateway.spec.ts), [`p4.recovery-scalability.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/p4.recovery-scalability.spec.ts)

---

## 3. Phase 2A Database Audit Findings

Direct verification of [`008_messaging_normalized_schema.sql`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/migrations/008_messaging_normalized_schema.sql), [`008_messaging_normalized_schema.rollback.sql`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/rollbacks/008_messaging_normalized_schema.rollback.sql), [`database.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/kernel/database.service.ts#L397-L430), and [`messaging.migration.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/messaging.migration.spec.ts):

| Audit Area | Verified Status | Evidence |
| :--- | :---: | :--- |
| **5 Tables + `messages_push`** | **PASS** | Exact definitions for `conversations`, `conversation_participants`, `messages` (incl. `legacy_read_at`), `message_deletions`, `messaging_rate_limits`, and `notification_preferences.messages_push BOOLEAN NOT NULL DEFAULT TRUE` (`008:22-100`). |
| **7 Documented Indexes** | **PASS** | Exact names, columns, and partial predicates verified against `pg_indexes` (`messaging.migration.spec.ts:861-910`). Zero `CONCURRENTLY`, zero `INCLUDE` (PG 16 & PGlite compatible). |
| **PG 16 Partial Conflict Predicate** | **PASS** | `008:190` uses `ON CONFLICT (direct_pair_key) WHERE conversation_type = 'direct' DO NOTHING`; negative test proves bare `ON CONFLICT (direct_pair_key)` throws `42P10` (`messaging.migration.spec.ts:706-717`). |
| **Legacy Backfill & `legacy_read_at`** | **PASS** | Preserves exact `direct_messages.id`, `created_at`, and per-message `read_at` → `messages.legacy_read_at`; deterministic tie-breaking via `FIRST_VALUE(... ORDER BY dm.id ASC/DESC)`; all 10 checksums verified (`messaging.migration.spec.ts:211-385`). |
| **Sequence Behavior (Empty & Populated)** | **PASS** | `setval(pg_get_serial_sequence('messages','id'), COALESCE((SELECT MAX(id) FROM messages), 1), (SELECT COUNT(*) > 0 FROM messages))` verified on both empty DB (starts at `1`, `messaging.migration.spec.ts:858`) and populated DB (`> MAX(dm.id)`, line `383`). |
| **Migration Idempotency & Transaction Boundary** | **PASS** | Wrapped in `BEGIN; ... COMMIT;`; `DatabaseService.runMigrationsInternal` executes `rawExec(sql)` outside an outer transaction (`database.service.ts:422`). Double application verified (`messaging.migration.spec.ts:201-202`). |
| **Rollback Quarantine & Privacy** | **PASS** *(1 Low edge case — `REV-07`)* | Stored outside `src/db/migrations/`; copies ONLY accepted direct messages back to `direct_messages`, quarantines `pending_request`/`declined`/non-direct rows into `messaging_rollback_quarantine_messages`, resets `direct_messages.id` sequence, and drops `008` tables + `messages_push`. See `REV-07` for rare non-monotonic legacy `read_at` edge case in Step 2A (`rollback.sql:38-55`). |
| **`auth_rate_limits` Isolation** | **PASS** | Zero DDL/DML on `auth_rate_limits`; schema, indexes, and live rows verified identical across `008`, quota writes, and rollback (`messaging.migration.spec.ts:575-693`). |
| **Pre-Flight Schema Gap (`body_text` > 2000)** | **NOTED (Low/Pre-Flight)** | `005` `direct_messages` lacked a DB `CHAR_LENGTH(body_text) <= 2000` check while `008:76` adds it. Local persistent DB verified `max_body_len = 6`; production cutover must keep this pre-flight check mandatory. |

---

## 4. Phase 2B Architecture & Code Audit Findings

### 4.1 Verified Strengths
- **Clean DI & Zero Circular Dependencies:** [`MessagingModule`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.module.ts) uses explicit `@Inject(...)` decorators throughout, registers cleanly in [`AppModule`](file:///c:/xampp/htdocs/the%20end/apps/api/src/app.module.ts), decouples messaging from [`SocialHubController`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.controller.ts) / [`SocialHubService`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts) (preserving `stories`, `saved_posts`, `events`), and maintains zero coupling from `SocialGraphService`.
- **Route Ordering & Strict Validation:** Static `/messages/conversations` and `/messages/requests` are registered before parameterized `/messages/:peerUserId` (`messaging.controller.ts:68-96,228-263`). All request bodies/queries use `.strict()` Zod schemas (`messaging.schemas.ts`) and `parseIdParam`.
- **Parameterized SQL & Scope Boundaries:** 100% `$1..$n` bound parameters across `MessagingRepository` and `RateLimitService`. Zero changes to `apps/web/src/**`, Flutter, `RealtimeGateway`, `packages/shared/src/realtime.ts`, or existing auth methods in `RateLimitService`.
- **Resource Lifecycle:** [`MessagingRateLimitCleanupService`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging-cleanup.service.ts) disables timers in `nodeEnv === 'test'`, calls `timer.unref()`, and clears the interval in `onModuleDestroy()`.

### 4.2 Verified Architecture, Performance & Contract Findings
1. **`REV-01` (`Medium` — Live Query Plan Regression vs. `03 §4.1`):**
   - Phase 2A tested `EXPLAIN (ANALYZE, BUFFERS)` only on a simplified `cp.request_status = 'accepted'` query (`messaging.migration.spec.ts:1177-1186`).
   - Phase 2B introduced `AND (cp.request_status = 'accepted' OR EXISTS (SELECT 1 FROM friendships ...))` in [`messaging.repository.ts:382-385`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.repository.ts#L382-L385).
   - **Independent Empirical Verification:** Executing `EXPLAIN (ANALYZE, BUFFERS)` directly on the live `listParticipantConversations` SQL on an isolated in-memory PGlite DB seeded identically to Phase 2A (50,000 messages, 250 conversations, 60 users + `ANALYZE`) revealed:
     - PostgreSQL **did NOT use `idx_conv_part_inbox_order`** (fell back to `Bitmap Index Scan on idx_conv_part_user_peer` + `Filter: (request_status = 'accepted' OR hashed SubPlan 4)`).
     - PostgreSQL inserted an explicit **`Sort` node** (`Sort Key: cp.last_activity_at DESC, cp.conversation_id DESC`, `Sort Method: quicksort`).
     - Total shared buffer reads jumped to **`510`** — **3.4× above** the `<= 150` budget in `03 §4.1` (`Execution Time: 4.701 ms`) because all 45 conversations had to be joined to `conversations`, `peer_cp`, `users`, `user_privacy_settings`, and `messages` prior to sorting and truncating to `LIMIT 26`.
     - *(In contrast, `computeInboxAndRequestCounters` still used `Bitmap Index Scan on idx_conv_part_user_unread` with `35` buffers `<= 40` and `1.579 ms`.)*
2. **`REV-02` (`Medium` — `PD-01` Option A Runtime Gap):** See §5 (`PD-01`).
3. **`REV-04` (`Low` — Contract/Policy Discrepancies):** Undocumented `MESSAGE_REQUEST_ALREADY_ACCEPTED` error code (`message-requests.service.ts:188`), synthetic `conversationId: '0'` on peer read for non-existent thread (`conversations.service.ts:176`), and `20/60s` + `300/3600s` rate-limit governance check (§5).
4. **`REV-05` (`Low` — Dead Code / Unused Index):** `MessagingRepository.findDirectParticipantByPeer` (`messaging.repository.ts:103-117`) has zero callers; `idx_conv_part_user_peer` is never intentionally invoked by peer-scoped services.
5. **`REV-07` (`Low` — Non-Monotonic Legacy `read_at` Derivation):** `deriveMessageReadState` (`messaging.types.ts:193-199`) reports an older unread legacy message (`legacy_read_at IS NULL`, `id < last_read_message_id`) as `'read'`.

---

## 5. Business-Rule Compliance Matrix (`PD-01`–`PD-05` & Rate-Limit Authority)

| Rule / Policy | Authoritative Requirement | Observed Implementation & Evidence | Compliance Status |
| :--- | :--- | :--- | :---: |
| **`PD-01`** | Option A approved (`03 §6`, `06 §3`): retain historical messages after `anonymizeAccount` as read-only `"مستخدم محذوف"` (no avatar/profile link, excluded from search, no new sends). Option C unsupported in standard path. | **DB Retention:** `IdentityService.anonymizeAccount` (`identity.service.ts:1556-1617`) preserves `users` row (`account_status = 'deleted_anonymized'`, `full_name = 'مستخدم محذوف'`) and does NOT delete `conversations`/`messages`.<br>**Gaps (`REV-02`):** (1) `MessagingRepository` (`u.account_status IN ('active','restricted')`) and `MessagingPolicyService` (`rebac.resolveVisibleTarget`) hide `deleted_anonymized` conversations entirely (`404 USER_NOT_FOUND`), so surviving users **cannot** read anonymized historical threads. (2) `IdentityService.anonymizeAccount` does **not** clear `avatar_media_id` / `cover_media_id`. (3) `messaging.reliability-security.spec.ts` Test #5 never exercises `deleted_anonymized` (`REV-03`). *(Note: `03 §6` line 322 & `06 C-12` deferred `anonymizeAccount` wiring to P1, but `PHASE_2B_IMPLEMENTATION_REPORT.md` failed to flag this.)* | **PARTIAL (`REV-02`, `REV-03`)** |
| **`PD-02`** | Max **3 messages** in a pending request before acceptance (`403 MESSAGE_REQUEST_PENDING_LIMIT`) + max **10 new recipients / 24h** (`429 MESSAGE_REQUEST_DAILY_LIMIT`). | Enforced in `messaging.types.ts:19,24-25`, `messaging-policy.service.ts:194-203,247-258`, and `messages.service.ts:364-377`. Verified in `messaging.requests-policy.spec.ts:112-133` (#4 rejected `403`) and `messaging.reliability-security.spec.ts:286-297` (#11 rejected `429`). | **PASS** |
| **`PD-03`** | Zero message body or text preview in `notifications.payload_json` or push payloads by default; independent `'messages'` category & `messagesPush`. | `messages.service.ts:451-457` emits `{ conversationId, messageId, peerUserId, isRequest }` only. Verified in `messaging.reliability-security.spec.ts:340-402` (both DB `payload_json` and `dispatchedPushLog` contain zero `bodyText`; `messagesPush` independent of `friendRequestsPush`; single notification on pending #1, 0 on #2–#3). | **PASS** |
| **`PD-04`** | Option A approved: if recipient changes to `friends_only` (or unfriends), historical conversations become read-only (`canSend: false`, `sendBlockedReason: 'MESSAGING_FRIENDS_ONLY'`, `POST /messages` → `403`), while `GET` and explicit `POST /read` remain allowed. | Enforced in `messaging.types.ts:249-255`, `messaging-policy.service.ts:148-156`, and `conversations.service.ts:194-288`. Verified in `messaging.read-semantics.spec.ts:260-279` and `messaging.requests-policy.spec.ts:240-252`. *(Note: `dm:typing` blocking in `RealtimeGateway` is properly scoped to Phase 2C.)* | **PASS** |
| **`PD-05`** | Adapt legacy tests (`r4b`, `p2`, `p4`) to explicit `POST /read` and `message_requests` without weakening unrelated assertions; verify friendship promotion does not bypass explicit request acceptance. | Audited full `git diff` on `r4b`, `p2`, `p4`: zero unrelated assertions removed or weakened (Stories, Saved Posts, Events, Profile Media, Auth Eviction, Blocks, `sinceId`, `PgListenNotifyAdapter`, Telemetry intact). Automatic friendship promotion triggers **only** when a mutual `friendships` row exists (`isFriend === true`, which requires mutual friend-request acceptance in `SocialGraphService`); non-friends attempting `POST /messages` or `POST /read` on `pending_request` strictly receive `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED`. | **PASS** |

### 5.1 Authority Audit for Rate-Limit Thresholds
| Threshold | Implemented Constant | Authority Provenance | Governance Classification |
| :--- | :--- | :--- | :--- |
| **`10 new recipients / 86400s`** | `MESSAGE_REQUEST_DAILY_LIMIT = 10` (`messaging.types.ts:24-25`) | Explicitly approved by Product Owner in **`PD-02`** (`06 §3:185`, `07 §1:21`) and specified in `02 §4.1`, `04 §2.5, §3.1`. | **Approved Product Decision (`PD-02 ✓`)** |
| **`20 / 60s` (`msg:burst`)** | `MESSAGING_BURST_LIMIT = 20` (`messaging.types.ts:20-21`) | Specified in architecture docs `02 §4.1:153`, `04 §3.1:227`, `06 §1 C-05:64`. **Not** listed in `PD-01`–`PD-05` or `BUSINESS_RULES.md`. | **Architecture-Specified Default (No Explicit `PD-*` Sign-Off — `REV-04c`)** |
| **`300 / 3600s` (`msg:hourly`)** | `MESSAGING_HOURLY_LIMIT = 300` (`messaging.types.ts:22-23`) | Specified in architecture docs `02 §4.1:154`, `04 §3.1:228`, `06 §1 C-05:64`. **Not** listed in `PD-01`–`PD-05` or `BUSINESS_RULES.md`. | **Architecture-Specified Default (No Explicit `PD-*` Sign-Off — `REV-04c`)** |

---

## 6. Security Review Matrix (All 13 Vectors)

| # | Vector | Code Inspection Result | Test Quality Verification | Verdict |
| :-: | :--- | :--- | :--- | :---: |
| **1** | **BOLA / IDOR** | `resolveDirectConversationAccess` checks conversation existence + membership + `direct` type, yielding uniform `404 CONVERSATION_NOT_FOUND` across all 5 `/conversations/:id/*` endpoints. | `messaging.requests-policy.spec.ts:268-278` exercises all 5 endpoints as an authenticated non-member attacker. | **PASS** |
| **2** | **AuthN & Account AuthZ** | Class-level `@UseGuards(AuthGuard)` + `AuthorizationService.assertAccountCanPerform` (`read` / `write` / `safety`). | Unauth `401` (`requests-policy:288`), `restricted` send/accept `403` & reject `200`, `suspended` denied (`reliability-security:421-460`). **Gap (`REV-03a`):** Test #5 does not actually test `restricted` `POST /read`, `deactivated`, `deleted_anonymized`, or `pending_verification`. | **PARTIAL (`REV-03a`)** |
| **3** | **Sender Spoofing & Mass Assignment** | `senderUserId` sourced exclusively from `req.auth.userId`; all DTO schemas use `.strict()`. `reject` endpoints do not read `@Body()`. | `messaging.unit.spec.ts:53-58` and `messaging.requests-policy.spec.ts:280-285` prove `400 VALIDATION_ERROR`. | **PASS** |
| **4** | **Bilateral Block Bypass** | `RebacService.resolveVisibleTarget` + `blockFilterSql` enforced on reads AND re-validated inside `tx` on all 4 write paths (`send`, `markRead`, `accept`, `reject`), closing application-level TOCTOU. | `messaging.requests-policy.spec.ts:290-317` exercises both sides' inboxes, unread counters, peer routes, and conversation routes (`404 USER_NOT_FOUND`). | **PASS** |
| **5** | **Privacy Policy Bypass** | `assertRecipientPolicyAllowsSend` enforced pre-tx AND inside `tx` under lock (`messages.service.ts:269,311-312`). | `messaging.requests-policy.spec.ts:240-252` + `messaging.read-semantics.spec.ts:260-272` (`403 MESSAGING_FRIENDS_ONLY`). | **PASS** |
| **6** | **Automatic Request Acceptance** | `assertParticipantStateAllowsSend` & `assertCanMarkRead` reject `viewerStatus === 'pending_request'` with `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED` when `!isFriend`. | `messaging.requests-policy.spec.ts:87-111` tests both peer & conversation `POST /messages` (`409`, 0 messages inserted); `messaging.read-semantics.spec.ts:282-310` tests `POST /read` (`409`, 0 DB writes). | **PASS** |
| **7** | **Declined Request Leakage** | `sanitizePeerRequestState` maps `'declined'` → `'pending'`; `evaluateConversationCapabilities` never returns `'MESSAGE_REQUEST_DECLINED'` passively on `GET`. | `messaging.requests-policy.spec.ts:183-198` verifies `GET` masks as `'pending'` + `sendBlockedReason: null`, while `POST` returns `403 MESSAGE_REQUEST_DECLINED`. | **PASS** |
| **8** | **SQL Injection** | 100% parameterized queries (`$1..$n`), `parseIdParam` + `/^\d{1,19}$/` on IDs, validated base64url cursor fields, and in-memory `normalizeArabic` filtering for `q`. | `messaging.pagination-unread.spec.ts:247-252` + `messaging.unit.spec.ts:39-45` test SQLi in `q` and tampered cursors. | **PASS** |
| **9** | **Self-Message Abuse** | `assertNotSelfTarget` throws `409 SELF_MESSAGE_FORBIDDEN`; DB constraint `chk_conv_part_peer_not_self` provides defense-in-depth. | `messaging.requests-policy.spec.ts:232-238` proves `409 SELF_MESSAGE_FORBIDDEN`. | **PASS** |
| **10** | **Read Watermark Spoofing** | `findIncomingMessageById` enforces `id = $1 AND conversation_id = $2 AND sender_user_id <> $3`, rejecting self-sent, foreign-conversation, and non-existent IDs with `400 INVALID_READ_WATERMARK`. | `messaging.read-semantics.spec.ts:106-129` tests all 3 invalid watermark classes. | **PASS** |
| **11** | **Rate-Limit Bypass & Auth Isolation** | Single-statement atomic UPSERT on `messaging_rate_limits` with `WHERE window_expires_at <= NOW() OR request_count < $3`; strict `^msg:(burst|hourly|req_daily):` key guard; `auth_rate_limits` completely untouched. | `messaging.reliability-security.spec.ts:219-315` proves 25→20 burst cap, idempotent replay at 20/20 cap, hourly/daily caps, expiry reset, bounded purge, and byte-identical `auth_rate_limits`. | **PASS** |
| **12** | **Notification Content Leakage** | Payload restricted strictly to `{ conversationId, messageId, peerUserId, isRequest }`. | `messaging.reliability-security.spec.ts:340-400` verifies absence of secret body text in both DB `payload_json` and `dispatchedPushLog`. | **PASS** |
| **13** | **Unbounded Pagination** | Conversations `limit` bounded `1..50`; messages `limit` bounded `1..100`; `q` bounded `<= 80` chars (scan capped `500` rows); rate-limit cleanup bounded `1..1000`. | `messaging.unit.spec.ts:63-74` and `messaging.reliability-security.spec.ts:299-310`. | **PASS** |

---

## 7. Transaction, Concurrency & Idempotency Findings

- **6-Step R-13 Pipeline Inspection ([`messages.service.ts:263-489`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messages.service.ts#L263-L489)):**
  1. **Step 1 (Pre-Lock Fast Path):** Correctly returns `200 OK` without acquiring locks or consuming rate-limit quotas when `(conversation_id, sender_user_id, client_message_id)` already exists.
  2. **Step 2 (Conversation & Participant Serialization):** Uses PG 16 partial-index conflict target `ON CONFLICT (direct_pair_key) WHERE conversation_type = 'direct' DO NOTHING` followed by `SELECT ... FOR UPDATE` on `conversations` and `ORDER BY user_id ASC FOR UPDATE` on `conversation_participants`.
  3. **Step 3 (Post-Lock Idempotency Lookup):** Executes under `FOR UPDATE` strictly *before* policy cap checks and *before* quota consumption, guaranteeing 1 message, 1 notification, 1 event, and 1 quota unit under concurrent duplicate first-message races.
  4. **Step 4 (State & Cap Checks):** Enforces `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED`, `403 MESSAGE_REQUEST_DECLINED`, and `403 MESSAGE_REQUEST_PENDING_LIMIT`.
  5. **Step 5 & 6 (`SAVEPOINT sp_msg_quota_insert` + `23505` Fallback):** Quotas execute in fixed order `msg:burst` → `msg:hourly` → `msg:req_daily` inside the savepoint; defensive `23505` catch rolls back the savepoint (reversing quota increments) and returns the committed message as `200 OK`.
     - **Findings:** `REV-03b` (Step 6 `23505` catch branch in `MessagesService` is never reached under PGlite's single-connection `withPgliteLock`, so it lacks an application-layer test) and `REV-08` (narrow `23505` catch to `uq_messages_idempotency`).
- **Deadlock Analysis (Verified Deadlock-Free):**
  - `send` vs. `send`: `conversations(C)` → `conversation_participants(C, user_id ASC)` → `messaging_rate_limits(burst → hourly → req_daily)`.
  - `send` vs. `accept`/`reject`: `conversations(C)` → `conversation_participants(C, user_id ASC)`.
  - `send` vs. `markRead`: `markRead` locks only single row `conversation_participants(C, readerUserId)` and never acquires `conversations` or peer rows. Because `send` locks `cp(C, recipient)` *before* inserting the message, `advanceReadWatermark` (`COUNT(*) WHERE id > targetId`) is strictly serialized against concurrent incoming inserts, keeping `unread_count` exact.
- **Multi-Connection TCP PG Caveat (`REV-10`):** Real `pg` connection-pool concurrency has not yet been executed against an external TCP PostgreSQL 16 server on this host (`TEST_POSTGRES_URL` hook exists for CI/staging).

---

## 8. Notification & Event Durability Findings

- **In-Transaction Atomicity:** `NotificationsService.emit(..., tx)` inserts the `in_app` notification row inside the same `tx` as `INSERT INTO messages` and registers push dispatch, `notification.created`, and registered post-commit listeners via `this.db.runAfterCommit(tx, ...)` (`notifications.service.ts:110-150`).
- **Post-Commit Real-Time Dispatch:** `MessagingEventsService` publishes `dm.created` (sender + recipient for accepted; sender-only for pending requests) and `dm.read` exclusively via `DomainEventBus.publishAfterCommit(tx, ...)` (`messaging-events.service.ts:46-96`).
- **Rollback & Listener Failure Behavior:**
  - On `ROLLBACK`, `DatabaseService` discards `rootFrame.callbacks` completely (`database.service.ts:324,368`), verified by `messaging.reliability-security.spec.ts` Test #2A (`0` messages, `0` notifications, `0` quota rows, `0` `InProcessPubSubAdapter.publish` calls).
  - If an `afterCommit` callback or push listener throws, `DatabaseService.executeAfterCommitCallbacks` (`database.service.ts:258-284`) catches and isolates each callback without affecting sibling callbacks or rolling back the committed transaction, verified by Test #2B.
- **Process Crash Durability Boundary (`REV-09` — Consistent with `ADR-006`):** Because Persistent Outbox was explicitly excluded in `02 §4.2` / `ADR-006`, a hard process crash (`SIGKILL` / power loss) strictly between PostgreSQL `COMMIT` and `executeAfterCommitCallbacks` preserves the message and `in_app` notification row durably in PostgreSQL, while dropping that single in-memory Socket.IO / push emission. In-app clients recover deterministically via `GET ?sinceId=`; external push delivery (when FCM/APNs is wired in production) remains at-most-once until a future Outbox stage is enabled.

---

## 9. Test Commands & Actual Independent Results

Verified manifest scripts in [`package.json`](file:///c:/xampp/htdocs/the%20end/package.json) and [`apps/api/package.json`](file:///c:/xampp/htdocs/the%20end/apps/api/package.json) before execution. Executed strictly the two authorized read-only/isolated commands:

| # | Command | Exit Code | Actual Measured Result |
| :-: | :--- | :---: | :--- |
| **1** | `npm run typecheck` | **`0`** | `@yamna/shared` (`tsc`), `@yamna/api` (`tsc --noEmit`), `@yamna/web` (`tsc --noEmit`) — **0 errors** |
| **2** | `npm run test:api` | **`0`** | **`Test Suites: 21 passed, 21 total`** \| **`Tests: 107 passed, 107 total`** \| **`0 failed, 0 skipped`** (`Time: 133.156 s`) |

### Suite Breakdown Confirmed Active (Zero Disabled or Skipped Suites)
- **Phase 2A (1 suite, 6 tests):** `messaging.migration.spec.ts` (`6/6`, including fresh `N=20` `EXPLAIN` metrics: `listConversations p95=0.861ms`, `getMessagesInit p95=0.427ms`, `computeUnreadTotals p95=0.316ms`, `resolveByPeer p95=0.092ms`, `purgeExpiredRateLimitsSelect p95=6.924ms`).
- **Phase 2B New Suites (5 suites, 21 tests):** `messaging.unit.spec.ts` (`6/6`), `messaging.pagination-unread.spec.ts` (`3/3`), `messaging.read-semantics.spec.ts` (`4/4`), `messaging.requests-policy.spec.ts` (`3/3`), `messaging.reliability-security.spec.ts` (`5/5`).
- **Adapted Legacy Suites per `PD-05` (3 suites, 17 tests):** `r4b.social-hub.spec.ts` (`4/4`), `p2.realtime-gateway.spec.ts` (`6/6`, DM burst15 `p95=50.5ms`), `p4.recovery-scalability.spec.ts` (`7/7`).
- **Unmodified Baseline Regression Suites (12 suites, 63 tests):** `p3.social-realtime`, `r3.content.media.feed`, `r2.social-graph.rebac`, `r4.communities.search.notif`, `r1.integration.security`, `p0b.notifications-privacy`, `p0d.transactions-media-streaming`, `r5.reels`, `p0a.refresh-security`, `p0c.shared-context-auth`, `db.constraints`, `unit.kernel` — all **PASS**.

---

## 10. Changed-File & Generated-Cache Findings

- **18 Tracked Modified Files:**
  - 6 architecture docs (`02`–`07`, updated with `R-11`–`R-16` and Gate `0A`/`0B` status).
  - 11 legitimate Phase 2B backend/shared/test files (`app.module.ts`, `rate-limit.service.ts`, `notifications.controller.ts`, `notifications.service.ts`, `social-hub.{controller,service,schemas}.ts`, `packages/shared/src/notifications.ts`, `r4b`/`p2`/`p4` specs).
  - **1 Unexpected Generated Cache File (`REV-06`):** `apps/web/tsconfig.tsbuildinfo` (`M`). Inspected via `git diff` and `git log -- apps/web/tsconfig.tsbuildinfo`: it was committed in `117f17b` because `.gitignore` lacks `*.tsbuildinfo`, and is purely TypeScript 5.9.3 incremental build metadata refreshed automatically when `npm run typecheck` compiled `@yamna/shared` and typechecked `@yamna/web`. **Confirmed zero modifications to any `apps/web/src/**` source file.**
- **22 Untracked Files:** All 22 belong strictly to Phase 0A/2A/2B (`008` migration + rollback, 11 `MessagingModule` files, 6 messaging test suites, 3 phase reports).

---

## 11. Complete Issue Register

| ID | Severity | File & Exact Lines | Evidence / Reproduction | Affected Requirement | Impact | Recommended Correction |
| :--- | :---: | :--- | :--- | :--- | :--- | :--- |
| **REV-01** | **Medium** | [`messaging.repository.ts:376-449`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.repository.ts#L376-L449) | Empirical `EXPLAIN (ANALYZE, BUFFERS)` on live `listParticipantConversations` SQL (50k msgs / 250 convs): **`idx_conv_part_inbox_order` unused**; fell back to `idx_conv_part_user_peer` + **`Sort (quicksort)`** + **`510` shared buffers** (`> 150` budget) because `OR EXISTS (friendships)` breaks index leading-key `request_status`. | `03 §4.1` (`listConversations` plan, no `Sort`, `<= 150` buffers) | Inbox pagination degrades linearly with a user's total conversation count (joins & sorts every conversation before `LIMIT 26`). | Rewrite inbox query using an indexed `UNION ALL` CTE (Branch 1: `request_status = 'accepted'` hitting `idx_conv_part_inbox_order` with `LIMIT`; Branch 2: rare unpromoted friend rows) and paginate before joining `users`/`messages`, OR promote participants on friendship acceptance; add `EXPLAIN` test on live repository SQL. |
| **REV-02** | **Medium** | [`messaging.repository.ts:393`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.repository.ts#L393), [`messaging-policy.service.ts:106,138`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging-policy.service.ts#L106), [`messaging.types.ts:208-278`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.types.ts#L208-L278), [`identity.service.ts:1556-1575`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/identity/identity.service.ts#L1556-L1575) | `deleted_anonymized` peers are filtered out by `VISIBLE_STATUSES_SQL` and return `404 USER_NOT_FOUND`; `IdentityService.anonymizeAccount` does not null out `avatar_media_id`/`cover_media_id`; `PHASE_2B_IMPLEMENTATION_REPORT.md` did not document this deferral. | `PD-01` Option A (`03 §6`, `06 §3`, `C-12`) | Surviving users lose read-only access to historical conversations after a peer deletes their account (no data loss in DB, but inaccessible via API). | Implement `PD-01` Option A read-only handling for historical accepted threads with `deleted_anonymized` peers (`fullName='مستخدم محذوف'`, `avatarMediaId=null`, `canSend=false`, `sendBlockedReason='CONVERSATION_READ_ONLY'`, hidden from `q` search), clear `avatar_media_id`/`cover_media_id` in `anonymizeAccount`, and add integration tests. |
| **REV-03** | **Medium** | [`messaging.reliability-security.spec.ts:405-461`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/messaging.reliability-security.spec.ts#L405-L461), [`messages.service.ts:394-425`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messages.service.ts#L394-L425) | (a) Test #5 title claims `restricted` `markRead` + `deactivated`/`deleted` coverage, yet never executes those calls.<br>(b) Step 6 `23505` + `ROLLBACK TO SAVEPOINT sp_msg_quota_insert` in `MessagesService` is never reached in tests due to PGlite's `withPgliteLock`. | `02 §3.4`, `04 §2.3 (R-13)`, `07 §3 Phase 2B` | Unexercised paths in `MessagesService` Step 6 and account lifecycle states could regress undetected. | Add explicit assertions in Test #5 for `restricted` `POST /read` (`200`), `deactivated`, `deleted_anonymized`, and `pending_verification`; add a unit/integration fault test forcing real `23505` in `MessagesService` Step 6 to prove savepoint quota rollback & `200 OK` replay. |
| **REV-04** | **Low** | [`message-requests.service.ts:188`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/message-requests.service.ts#L188), [`conversations.service.ts:176`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/conversations.service.ts#L176), [`messaging.types.ts:20-23`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.types.ts#L20-L23) | (a) `MESSAGE_REQUEST_ALREADY_ACCEPTED` absent from `04 §3.2`.<br>(b) `markReadByPeer` returns synthetic `conversationId: '0'` when no thread exists.<br>(c) `20/60s` and `300/3600s` rate-limit values exist in `02/04/06` engineering specs but have no explicit `PD-*` product approval. | `04 §2.4, §3.1, §3.2`, Governance | Minor client contract ambiguity and undocumented product sign-off on burst/hourly thresholds. | Document `MESSAGE_REQUEST_ALREADY_ACCEPTED` in `04 §3.2`, align `conversationId` nullability on empty peer read, and confirm `20/60s` & `300/3600s` policy sign-off (or make configurable via `AppConfig`). |
| **REV-05** | **Low** | [`messaging.repository.ts:103-117`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.repository.ts#L103-L117) | `findDirectParticipantByPeer` has 0 callers across codebase; `idx_conv_part_user_peer` is unused by live peer resolution (which uses `uq_conversations_direct_pair`). | Maintainability / `03 §4` | Minor dead code and unused index write overhead. | Either use `findDirectParticipantByPeer` in peer-scoped read methods or remove the dead method. |
| **REV-06** | **Low** | [`.gitignore:1-12`](file:///c:/xampp/htdocs/the%20end/.gitignore), `apps/web/tsconfig.tsbuildinfo` | `apps/web/tsconfig.tsbuildinfo` is tracked in Git and dirtied automatically by `npm run typecheck`. | Repo Hygiene | Pollutes backend diffs with generated TypeScript build cache. | Add `*.tsbuildinfo` to `.gitignore` and untrack `apps/web/tsconfig.tsbuildinfo` (`git rm --cached`) in a cleanup commit. |
| **REV-07** | **Low** | [`messaging.types.ts:193-199`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.types.ts#L193-L199), [`008_messaging_normalized_schema.rollback.sql:38-55`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/rollbacks/008_messaging_normalized_schema.rollback.sql#L38-L55) | If pre-008 DB contains a non-monotonic legacy unread row (`id < last_read_message_id` with `read_at IS NULL`), `deriveMessageReadState` shows it as `'read'` and rollback Step 2A updates its `dm.read_at`. | `03 §3.3, §5.3 #9` | Rare edge case affecting only anomalous non-monotonic legacy records. | Enforce Checksum #9 `nonMonotonicCnt === 0` during production pre-flight; optionally refine rollback Step 2A predicate. |
| **REV-08** | **Low** | [`messages.service.ts:396`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messages.service.ts#L396) | `if (pgErr?.code === '23505' && idempotencyKey)` does not check `pgErr.constraint`. | Defensive Error Handling | Could theoretically misclassify an unrelated `23505` (e.g., PK sequence drift) if an idempotency key is present. | Guard with `(!pgErr.constraint || pgErr.constraint === 'uq_messages_idempotency')`. |
| **REV-09** | **Observation** | [`database.service.ts:258-380`](file:///c:/xampp/htdocs/the%20end/apps/api/src/kernel/database.service.ts#L258-L380), [`domain-event-bus.service.ts:93-103`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/realtime/domain-event-bus.service.ts#L93-L103) | Post-commit in-process dispatch drops a live Socket.IO/push event if the process dies between `COMMIT` and callback execution. | `02 §4.2`, `ADR-006` | Accepted limitation; in-app state recovers via `?sinceId=`. | Keep documented; adopt Outbox only when external FCM/APNs SLA requires crash-proof at-least-once delivery. |
| **REV-10** | **Observation** | [`messaging.migration.spec.ts:950-979`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/messaging.migration.spec.ts#L950-L979) | All 21 suites executed on single-connection PGlite (PG 16.4 WASM); no external TCP PostgreSQL 16 server on host. | `03 §5.1`, Concurrency Assurance | Multi-connection `pg` pool locking verified statically, not dynamically on TCP PG. | Run full `npm run test:api` with `DATABASE_DRIVER=pg` and `TEST_POSTGRES_URL` in CI/staging before production deployment. |
| **REV-11** | **Observation** | [`messaging.repository.ts:412`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.repository.ts#L412) | Arabic search `q` scans up to `500` indexed rows per cursor page in memory; Phase 2C/2D features remain deferred per roadmap. | `07_IMPLEMENTATION_ROADMAP.md` | Accounts with >500 conversations may see partial `q` matches per page. | Acceptable for P0/P1; consider stored normalized column / trigram index if inbox scale warrants it. |

---

## 12. Unresolved Risks & Deferred Work

1. **Performance Regression Under Large Inboxes (`REV-01`):** Must be resolved before production load (ideally in a focused Phase 2B fix pass before Phase 2C).
2. **`PD-01` Option A Runtime Integration (`REV-02`):** Must be scheduled explicitly (either in the Phase 2B fix pass or as a mandatory backend prerequisite before Phase 2D cutover) so deleted-account threads do not vanish with `404`.
3. **External PostgreSQL 16 TCP Pool Verification (`REV-10`):** Run the full suite against a multi-connection PostgreSQL 16 server in CI/staging prior to production release.
4. **Deferred Roadmap Phases (Properly Out of Scope for 2A/2B):**
   - **Phase 2C:** `packages/shared/src/realtime.ts` (8 events incl. `message_request.created`/`.updated`/`.accepted`/`.rejected` & `messaging.cache_purge`), `RealtimeGateway` `dm:typing` policy gating (`restricted`, `pending_request`, `friends_only`), and `RealtimeRecoveryCoordinator` active-thread-only recovery.
   - **Gate `0C` & Phase 2D:** Live Chrome DevTools baseline QA, `apps/web/src/features/messaging/` UI, and `Gate 2D-Exit` 10-point browser matrix.

---

## 13. Final Recommendation

Phase 2A and Phase 2B demonstrate strong database engineering, clean NestJS module decoupling, deadlock-free transaction locking, verified `auth_rate_limits` isolation, zero Critical or High defects, and `21/21` passing suites (`107/107` tests, `npm run typecheck` exit `0`).

**Recommended Next Action:** Execute a small, targeted remediation pass resolving the **3 Medium findings** (`REV-01` inbox query plan using `idx_conv_part_inbox_order` with zero `Sort` + live-SQL `EXPLAIN` test; `REV-02` `PD-01` Option A read-only handling & `avatar_media_id` scrub or formal deferral sign-off; `REV-03` expanding Test #5 and testing `MessagesService` Step 6 `23505` savepoint rollback) plus Low hygiene items (`REV-04`, `REV-06`, `REV-08`), re-verify `npm run typecheck` & `npm run test:api`, and then proceed immediately into **Phase 2C**.

---

## Final Verdict

**`CONDITIONALLY APPROVED — MINOR FINDINGS REQUIRE RESOLUTION`**
