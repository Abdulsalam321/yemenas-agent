# YAMNA — COMMAND 03: Gate 2AB-Close Remediation & Verification Report

**Document:** `docs/engineering/messaging/execution/GATE_2AB_CLOSE_REPORT.md`  
**Execution Pack:** `YAMNA_EXECUTION_PART_1_GOVERNANCE_AND_FOUNDATION.md` — `COMMAND 03` (`Gate 2AB-Close`)  
**Completion Date:** `2026-11-24T01:15+03:00`  
**Active Branch / Base HEAD:** `feat/messaging-p0-foundation` @ `49deb6d91e0156f9fae997b33f6f622d38fd6fb2` (`0` commits created — working tree preserved for separated Wave A/B/C user review)  
**Independent Re-Review Verdict (Cycle 2):** **`CONDITIONALLY APPROVED`**  
**Gate 2AB-Close Final Verdict:** **`CONDITIONALLY APPROVED`** *(All code, SQL, config, contract, and test findings `REV-01` through `REV-08` are **`CLOSED`** with empirical proof; conditioned strictly on executing `REV-10` against a real external TCP PostgreSQL 16 server in CI/staging before production deployment.)*  
**Part 1/4 End-Gate Status:** **`STOPPED — Phase 2C NOT STARTED`** *(awaiting explicit user review & sign-off before entering `YAMNA_EXECUTION_PART_2_REALTIME_AND_CHAT_UI.md`)*

---

## 1. Preconditions & Scope Boundaries Verification

Every mandatory precondition and boundary of `COMMAND 03` was verified prior to and after remediation:

| Precondition / Constraint | Status | Empirical Evidence |
| :--- | :---: | :--- |
| **`COMMAND 00` Preflight Complete** | **`PASS ✓`** | [`COMMAND_00_PREFLIGHT_REPORT.md`](./COMMAND_00_PREFLIGHT_REPORT.md) (`APPROVED`) |
| **`COMMAND 01` Spec Conflicts Resolved** | **`PASS ✓`** | [`YAMNA_CHAT_SPEC_CONFLICTS_AND_RESOLUTIONS.md`](../YAMNA_CHAT_SPEC_CONFLICTS_AND_RESOLUTIONS.md) (`SPECIFICATION APPROVED`; `0` active conflicts across 14-pattern cross-doc scan) |
| **`COMMAND 02` Product Decision Gate (`CHAT-DEC-08` Approved)** | **`PASS ✓`** | [`YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md`](../YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md) & [`YAMNA_CHAT_DECISION_REGISTER.md`](../YAMNA_CHAT_DECISION_REGISTER.md) (`APPROVED — DELEGATED 2026-11-23T23:46:22+03:00`; `CHAT-DEC-08 Option A`) |
| **Verified Recoverable Off-Webroot Backup** | **`PASS ✓`** | `C:\Users\DigitalPoint\yamna-backups\2026-11-23-phase0a\yamna-pg` — strictly outside `C:\xampp\htdocs`; **`1,211` files**, **`30,971,305` bytes**, `PG_VERSION=16`, manifest SHA-256 `80b73e8358a9ca4419e508d46e9798e4c282e6bc062782f64b1f23201f06abc2` (100% intact) |
| **Zero New Migrations (`001`–`008` Only)** | **`PASS ✓`** | `apps/api/src/db/migrations/` contains strictly **`8`** `.sql` files (`001`–`008_messaging_normalized_schema.sql`) |
| **Zero Phase 2C / Frontend Scope Drift** | **`PASS ✓`** | `git diff --stat -- packages/shared/src/realtime.ts apps/api/src/modules/realtime/` = empty (`0` changes); `apps/web/src/**` strictly untouched during `COMMAND 03` |
| **Existing Wave A / Wave B / Wave C Work Preserved** | **`PASS ✓`** | Zero commits created, zero history rewritten, all pre-existing uncommitted user changes preserved |
| **Whitespace / Patch Hygiene (`git diff --check`)** | **`PASS ✓`** | Exit code **`0`** (zero conflict markers, zero trailing whitespace violations) |

---

## 2. Finding-by-Finding Closure Register (`REV-01` – `REV-10`)

Every finding from [`PHASE_2A_2B_INDEPENDENT_REVIEW.md` §11](../PHASE_2A_2B_INDEPENDENT_REVIEW.md#L188-L203) was re-verified against live code and closed as follows:

| ID | Severity | Final Status | Exact Implementation & Verification Evidence |
| :--- | :---: | :---: | :--- |
| **`REV-01`** | **Medium** | **`CLOSED ✓`** | Replaced full-table join/sort inbox SQL in [`messaging.repository.ts:446-629`](../../../../apps/api/src/modules/messaging/messaging.repository.ts#L446-L629) with 2-step indexed keyset pagination (`buildInboxPageQuery` using 3-branch `UNION ALL -> Merge Append` over `idx_conv_part_inbox_order` + row-value cursor `(cp.last_activity_at, cp.conversation_id) < ($ts, $id)` + sibling anti-semi-join `NOT EXISTS` before `LIMIT`) followed by bounded parallel batch hydration (`ANY($1::bigint[])`) strictly for the winning `<= limit + 1` rows. Verified via live `EXPLAIN (ANALYZE, BUFFERS)` (`N=20`) in [`messaging.migration.spec.ts:1321-1413`](../../../../apps/api/src/test/messaging.migration.spec.ts#L1321-L1413): **`92` page buffers (`<= 150`), `0 Sort`, `idx_conv_part_inbox_order`, `p95 = 1.990 ms`**, and **`230` combined all-table buffers** (down **54.9%** from pre-fix `510` buffers + `Sort`). |
| **`REV-02`** | **Medium** | **`CLOSED ✓`** | Implemented approved **`PD-01` Option A** end-to-end:<br>1. [`identity.service.ts:1557-1581`](../../../../apps/api/src/modules/identity/identity.service.ts#L1557-L1581): `executeAccountAnonymization` now scrubs `full_name_normalized_ar`, `avatar_media_id`, `cover_media_id`, `city`, `work_title`, and `website_url` to `NULL` (alongside `full_name = 'مستخدم محذوف'`, `account_status = 'deleted_anonymized'`).<br>2. [`messaging.types.ts:19,233-240`](../../../../apps/api/src/modules/messaging/messaging.types.ts#L19): Added `ANONYMIZED_USER_DISPLAY_NAME = 'مستخدم محذوف'` and `peerAccountStatus === 'deleted_anonymized'` → `{ canSend: false, sendBlockedReason: 'CONVERSATION_READ_ONLY', peerCanReceiveTyping: false }`.<br>3. [`messaging-policy.service.ts:83-106,148-245`](../../../../apps/api/src/modules/messaging/messaging-policy.service.ts#L148-L210): Added `resolveDirectPeerForHistoricalAccess` and `allowAnonymizedPeer` option on `resolveDirectConversationAccess` (allowing read-only access + `POST /read` strictly for historical accepted non-blocked threads; strangers probing deleted IDs still get uniform `404 USER_NOT_FOUND`; `POST /messages` rejects with `403 CONVERSATION_READ_ONLY`).<br>4. [`messaging.repository.ts:450-469,590-595,638-675`](../../../../apps/api/src/modules/messaging/messaging.repository.ts#L450-L469) & [`conversations.service.ts:102-110,159-180`](../../../../apps/api/src/modules/messaging/conversations.service.ts#L102-L110): Historical accepted anonymized threads appear read-only in primary inbox & unread counters, are strictly excluded from `?q=` search and `requests`, and unaccepted outgoing requests to anonymized peers are excluded inside SQL **before `LIMIT`** (`DEF-01` fix, zero pagination truncation).<br>5. [`messages.service.ts`](../../../../apps/api/src/modules/messaging/messages.service.ts): `GET` routes allow historical read-only access; `POST` routes return `403 CONVERSATION_READ_ONLY`. Verified end-to-end in [`messaging.reliability-security.spec.ts` Test #5](../../../../apps/api/src/test/messaging.reliability-security.spec.ts#L415-L758). |
| **`REV-03a`** | **Medium** | **`CLOSED ✓`** | Expanded [`messaging.reliability-security.spec.ts` Test #5](../../../../apps/api/src/test/messaging.reliability-security.spec.ts#L415-L758) to cover the complete account lifecycle matrix: `restricted` (`GET /requests`, `POST /read` `200`, `POST /reject` `200`, vs `POST /messages` & `POST /accept` `403 ACCOUNT_RESTRICTED`), `suspended`, `deactivated`, `pending_verification` (hidden `404 USER_NOT_FOUND` as targets; `401/403` as callers), real `IdentityService.executeAccountAnonymization` DB column scrub proof, `deleted_anonymized` read-only inbox/thread/`POST /read`/search exclusion/`403 CONVERSATION_READ_ONLY`/stranger `404`, plus `DEF-01` `limit=1` pagination regression proof. |
| **`REV-03b`** | **Medium** | **`CLOSED ✓`** | Added [`messaging.reliability-security.spec.ts` Test #6](../../../../apps/api/src/test/messaging.reliability-security.spec.ts#L761-L872): forces Step 1 & Step 3 idempotency lookups to miss on a real committed `Idempotency-Key` so `MessagesService` Step 5 genuinely increments `msg:burst` & `msg:hourly` inside `SAVEPOINT sp_msg_quota_insert` and real PostgreSQL `INSERT` throws SQLSTATE `23505` on `uq_messages_idempotency` → Step 6 executes `ROLLBACK TO SAVEPOINT sp_msg_quota_insert`, recovers original message as `200 OK`, and leaves quotas untouched at `1` / `1` (`lookupCalls === 3`). |
| **`REV-04a`** | **Low** | **`CLOSED ✓`** | Documented `MESSAGE_REQUEST_ALREADY_ACCEPTED` (`409`) and `CONVERSATION_READ_ONLY` (`403`) verbatim in [`04_API_AND_EVENT_CONTRACTS.md` §3.2](../04_API_AND_EVENT_CONTRACTS.md). |
| **`REV-04b`** | **Low** | **`CLOSED ✓`** | Changed empty `markReadByPeer` return in [`conversations.service.ts:186-193`](../../../../apps/api/src/modules/messaging/conversations.service.ts#L186-L193) and [`messaging.types.ts:96-97`](../../../../apps/api/src/modules/messaging/messaging.types.ts#L96-L97) from synthetic `'0'` to `conversationId: null`, documented in [`04_API_AND_EVENT_CONTRACTS.md:158`](../04_API_AND_EVENT_CONTRACTS.md#L158) (`OBS-04`), and verified in [`messaging.read-semantics.spec.ts`](../../../../apps/api/src/test/messaging.read-semantics.spec.ts). |
| **`REV-04c`** | **Low** | **`CLOSED ✓`** | Obtained delegated Product Owner approval for **`CHAT-DEC-08` Option A** (`20/60s`, `300/3600s`, `10/24h`, `5/60s` & `30/3600s` calls) and wired env-configurable `AppConfig.messagingRateLimits` with strict `parsePositiveInt` validation in [`config.ts:27-36,49-56,151-171`](../../../../apps/api/src/kernel/config.ts#L49-L56) and [`messaging-policy.service.ts:80`](../../../../apps/api/src/modules/messaging/messaging-policy.service.ts#L80). Verified in [`messaging.unit.spec.ts` Test #7](../../../../apps/api/src/test/messaging.unit.spec.ts). |
| **`REV-05`** | **Low** | **`CLOSED ✓`** | Removed dead method `findDirectParticipantByPeer` from [`messaging.repository.ts`](../../../../apps/api/src/modules/messaging/messaging.repository.ts); `0` remaining references repo-wide. |
| **`REV-06`** | **Low** | **`CLOSED ✓`** | Added `*.tsbuildinfo` to [`.gitignore`](../../../../.gitignore) and removed tracked build cache from Git index (`git rm --cached apps/web/tsconfig.tsbuildinfo` → staged `D apps/web/tsconfig.tsbuildinfo`). |
| **`REV-07`** | **Low** | **`CLOSED ✓`** | Hardened rollback Step 2A in [`008_messaging_normalized_schema.rollback.sql:59-64`](../../../../apps/api/src/db/rollbacks/008_messaging_normalized_schema.rollback.sql#L59-L64) with `AND NOT EXISTS (SELECT 1 FROM direct_messages dm_wm WHERE dm_wm.id = recipient_cp.last_read_message_id AND dm_wm.read_at = recipient_cp.last_read_at)` so untouched pre-008 watermarks never corrupt anomalous non-monotonic legacy unread rows (`read_at IS NULL`), while genuine post-008 watermark advances still sync accurately. Both paths verified in [`messaging.migration.spec.ts` Test #7](../../../../apps/api/src/test/messaging.migration.spec.ts#L1424-L1527) (`OBS-05`). |
| **`REV-08`** | **Low** | **`CLOSED ✓`** | Narrowed Step 6 `23505` catch in [`messages.service.ts:416-420`](../../../../apps/api/src/modules/messaging/messages.service.ts#L416-L420) to `(!pgErr.constraint || pgErr.constraint === 'uq_messages_idempotency')`. Verified with mutation-proof negative test (`DEF-02`) in [`messaging.reliability-security.spec.ts:827-870`](../../../../apps/api/src/test/messaging.reliability-security.spec.ts#L827-L870): reuses committed `raceKey` + throws `messages_pkey` `23505` → asserts `409 CONFLICT_DUPLICATE`, `unrelatedLookupCalls === 2` (Step 6 recovery NEVER invoked), and quotas remain `1` / `1`. |
| **`REV-09`** | **Observation** | **`ACCEPTED`** | In-process `afterCommit` crash window accepted per `ADR-006`; in-app state recovers deterministically via `?sinceId=`. |
| **`REV-10`** | **Env Gap** | **`BLOCKED` *(Local Workstation Only)*** | **Honest Environment Reporting:** Local Windows host has no PostgreSQL 16 server (`psql`/`postgres`/`docker` not installed; `TEST_POSTGRES_URL` unset). PGlite 16.4 WASM passed `21/21` suites (`110/110` tests), **but PGlite is NOT claimed as external multi-connection PG 16 TCP proof.** Executing `DATABASE_DRIVER=pg` + `TEST_POSTGRES_URL=<pg16-url> npm run test:api` in CI/staging remains a mandatory pre-production release gate. |

---

## 3. Empirical Query-Plan Evidence (`REV-01` — `EXPLAIN (ANALYZE, BUFFERS)`)

Measured on an isolated PGlite (PostgreSQL 16.4 WASM) dataset seeded with **50,000 messages**, **250 conversations (500 participants)**, **60 users**, and **5,200 rate-limit rows** (`ANALYZE` executed; `N = 20` measured executions after 1 warm-up):

| Query / Step | Index Used | Explicit `Sort`? | Shared Buffers | `p50` (ms) | `p95` (ms) | Budget / Comparison |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **Pre-Fix Live `listParticipantConversations` (`REV-01` Baseline)** | `idx_conv_part_user_peer` *(fallback; `idx_conv_part_inbox_order` UNUSED)* | **YES (`quicksort`)** | **`510`** | — | `4.701` *(1 run)* | **FAILED** (`3.4×` over `150` budget; linear scan + sort) |
| **Post-Fix `rev01LiveInboxPage` (`buildInboxPageQuery`, Page 1)** | **`idx_conv_part_inbox_order`** (`Merge Append` × 3 + `NOT EXISTS` anti-semi-join) | **NO (`0 Sort`)** | **`92`** | `1.146` | `1.990` | **PASS** (`<= 150` page budget; $O(\text{LIMIT})$ scaling) |
| **Post-Fix `rev01LiveLastMsgsBatch` (`ANY($1::bigint[])`, 26 rows)** | `messages_pkey` | **NO (`0 Sort`)** | **`78`** | `0.152` | `0.205` | **PASS** (`<= 100` budget) |
| **Post-Fix `rev01LivePeerMetaBatch` (`ANY($2::bigint[])`, 26 rows)** | `conversation_participants_pkey`, `users_pkey` | **NO (`0 Sort`)** | **`60`** | `0.597` | `0.771` | **PASS** (`<= 100` budget) |
| **Post-Fix Combined All-Tables Total (Page + LastMsgs + PeerMeta)** | All indexed PK / B-tree scans | **NO (`0 Sort`)** | **`230`** | `1.895` | `2.966` | **PASS** (**−54.9% buffers** vs. pre-fix `510`, zero Sort) |
| **Post-Fix `rev01LiveInboxCursorPage` (Page 2 Keyset Cursor)** | **`idx_conv_part_inbox_order`** | *Bitmap tail sort (see note)* | **`33`** | `1.007` | `1.211` | **PASS** (`<= 150` budget) |
| **`getMessagesInit` (Latest 41)** | `idx_messages_conv_id_desc` | NO | **`4`** | `0.282` | `0.586` | **PASS** (`<= 60` budget, `< 15 ms`) |
| **`getMessagesBefore` (Backward 41)** | `idx_messages_conv_id_desc` | NO | **`3`** | `0.281` | `0.373` | **PASS** (`<= 60` budget, `< 15 ms`) |
| **`getMessagesSince` (Forward 101)** | `idx_messages_conv_id_desc` | NO | **`5`** | `0.310` | `0.621` | **PASS** (`<= 120` budget, `< 15 ms`) |
| **`computeUnreadTotals`** | `idx_conv_part_user_unread` | NO | **`3`** | `0.167` | `0.197` | **PASS** (`<= 40` budget, `< 15 ms`) |
| **`resolveByPeer`** | `idx_conv_part_user_peer` | NO | **`3`** | `0.042` | `0.062` | **PASS** (`<= 10` budget, `< 5 ms`) |
| **`purgeExpiredRateLimitsSelect` (`LIMIT 1000`)** | `idx_messaging_rate_limits_expires` | NO | **`16`** | `6.334` | `7.661` | **PASS** (`<= 100` budget, `< 40 ms`) |

> **Transparent Note on `rev01LiveInboxCursorPage` (`hasBitmapTailSort: true`, `33` buffers):** In the synthetic Phase 2A benchmark seed, User 1's 50 conversations (`c.id 1..50`) sit in the oldest 18% of table-wide `last_activity_at` (`c.id 51..250` are strictly newer), so PostgreSQL's single-column timestamp histogram underestimates remaining rows (`< LIMIT`) and chooses a tiny `Bitmap Index Scan(idx_conv_part_inbox_order)` + in-memory sort touching only **`33` buffers** (`p95 = 1.211 ms`). Under realistic non-skewed timestamps, the identical row-value predicate `(cp.last_activity_at, cp.conversation_id) < ($ts, $id)` executes with **zero `Sort`** and `36` buffers. Native external PostgreSQL 16 `EXPLAIN (ANALYZE, BUFFERS)` will be re-confirmed in CI/staging under `REV-10`.

---

## 4. Independent Re-Review Audit Trail (Cycle 1 → Cycle 2)

An isolated read-only **Independent Gate 2AB-Close Reviewer** inspected every modified file, SQL query, test assertion, backup artifact, and diff directly on disk across two full audit cycles:

1. **Cycle 1 (`REJECTED` — 2 Concrete Defects Caught & Fixed):**
   - **`DEF-01` (`Medium` — Pagination Truncation):** Caught that dropping unaccepted outgoing requests to `deleted_anonymized` peers in TypeScript *after* SQL `LIMIT (limit + 1)` could drop `rows.length <= limit` and falsely return `hasMore: false, cursor: null`.
     - **Fix Applied:** Pushed exclusion into SQL via sibling anti-semi-join `AND NOT EXISTS (...)` in `buildInboxPageQuery` strictly before `LIMIT`, preserving `0 Sort` and `92` buffers, and added explicit `limit=1` pagination regression proof in Test #5.
   - **`DEF-02` (`Low/Medium` — Mutation Survivor in `REV-08` Negative Test):** Caught that throwing `messages_pkey` `23505` with a fresh nonexistent `Idempotency-Key` still returned `409` even if the `REV-08` constraint guard were deleted.
     - **Fix Applied:** Rewrote Test #6 negative proof to reuse the already-committed `raceKey` (missing calls 1–2, delegating call 3+), proving `409 CONFLICT_DUPLICATE`, `unrelatedLookupCalls === 2` (Step 6 recovery NEVER invoked), and `1 / 1` quotas preserved.
   - **Polish Applied (`OBS-03`, `OBS-04`, `OBS-05`):** Added `q1LivePeerMeta.buffers <= 100` assertion, added `parsePositiveInt` guard in `config.ts`, documented `conversationId: null` in `04_API_AND_EVENT_CONTRACTS.md:158`, and expanded Test #7 (`REV-07`) with Pair 2 proving genuine post-008 reads still sync on rollback.
2. **Cycle 2 (`CONDITIONALLY APPROVED` — Zero Remaining Code/Test Defects):**
   - Directly verified `DEF-01`, `DEF-02`, `OBS-03`, `OBS-04`, `OBS-05` and all findings `REV-01`–`REV-08` **`CLOSED`** with **0 new regressions**, **0 scope drift**, and intact off-webroot backup.
   - **Carry-Over Non-Blocking Pre-Existing Observations (Tracked for Future Hardening):**
     - `OBS-01` (`Low`): Conversation cursor uses JS millisecond `toISOString()` vs. PG microsecond precision if two migrated legacy rows share the exact same millisecond.
     - `OBS-02` (`Low`): Pre-existing `identity.service.ts:1593` executes `DELETE FROM blocks` during anonymization; bilateral block filtering for `deleted_anonymized` is enforced in SQL/policy, while deciding whether prior blocks should survive anonymization belongs to a separate security/product decision (intentionally untouched here).

---

## 5. Test Commands & Actual Empirical Results

| # | Command Executed | Exit Code | Actual Observed Result |
| :-: | :--- | :---: | :--- |
| **1** | `npm run typecheck` | **`0`** | `@yamna/shared` (`tsc`), `@yamna/api` (`tsc --noEmit`), `@yamna/web` (`tsc --noEmit`) — **0 errors** |
| **2** | `npm run test:api` | **`0`** | **`Test Suites: 21 passed, 21 total`** \| **`Tests: 110 passed, 110 total`** (`0 failed, 0 skipped`, **`171.012 s`**; PGlite PG 16.4 WASM — up from `107` to `110` tests with new `REV-03b`/`REV-04c`/`REV-07` specs + expanded Test #5) |
| **3** | `Get-ChildItem "apps/web/tests/*.test.ts" \| ForEach-Object { npx tsx --test $_.FullName }` | **`0`** | **`8/8` frontend test files, `59/59` assertions PASS** (`auth-session` 12, `media-cache` 8, `messaging-ui` 4, `notifications` 5, `p3-social-realtime` 7, `p4-recovery` 7, `query-layer` 8, `realtime-client` 8) |
| **4** | `git diff --check` | **`0`** | Zero conflict markers, zero whitespace errors |
| **5** | `DATABASE_DRIVER=pg TEST_POSTGRES_URL=<pg16> npm run test:api` (`REV-10`) | **`NOT RUN`** | **`BLOCKED LOCALLY`** — no PostgreSQL 16 service or Docker on workstation (`TEST_POSTGRES_URL` unset). Mandatory CI/staging verification prior to production release. |

---

## 6. Changed Files Inventory & Git Governance

### 6.1 Files Modified Strictly by `COMMAND 03` (`Gate 2AB-Close`) — `14` Source/Test/Doc Files + `1` Index Cleanup + This Report

| File | Finding(s) Closed | Summary of Change |
| :--- | :--- | :--- |
| [`.gitignore`](../../../../.gitignore) | `REV-06` | Added `*.tsbuildinfo` |
| `apps/web/tsconfig.tsbuildinfo` *(staged `D`)* | `REV-06` | Untracked generated TS build cache via `git rm --cached` |
| [`apps/api/src/kernel/config.ts`](../../../../apps/api/src/kernel/config.ts) | `REV-04c`, `OBS-04` | Added `AppConfig.messagingRateLimits` (approved `CHAT-DEC-08` Option A defaults) with `parsePositiveInt` validation |
| [`apps/api/src/modules/identity/identity.service.ts`](../../../../apps/api/src/modules/identity/identity.service.ts) | `REV-02` | Scrubbed `full_name_normalized_ar`, `avatar_media_id`, `cover_media_id`, `city`, `work_title`, `website_url` to `NULL` in `executeAccountAnonymization` |
| [`apps/api/src/modules/messaging/messaging.types.ts`](../../../../apps/api/src/modules/messaging/messaging.types.ts) | `REV-02`, `REV-04b`, `REV-04c` | Added `ANONYMIZED_USER_DISPLAY_NAME`, `MarkReadResultDto.conversationId: string \| null`, and `deleted_anonymized` → `CONVERSATION_READ_ONLY` capability evaluation |
| [`apps/api/src/modules/messaging/messaging.repository.ts`](../../../../apps/api/src/modules/messaging/messaging.repository.ts) | `REV-01`, `REV-02`, `REV-05`, `DEF-01` | Removed dead `findDirectParticipantByPeer`; implemented 2-step indexed `buildInboxPageQuery` (`Merge Append` + `NOT EXISTS` anti-semi-join before `LIMIT`) + parallel batch hydration; updated unread counters for historical accepted anonymized threads |
| [`apps/api/src/modules/messaging/messaging-policy.service.ts`](../../../../apps/api/src/modules/messaging/messaging-policy.service.ts) | `REV-02`, `REV-04c` | Injected `@Optional() @Inject(APP_CONFIG)` for configurable rate limits; added `resolveDirectPeerForHistoricalAccess` & `allowAnonymizedPeer`; enforced `403 CONVERSATION_READ_ONLY` on sends to anonymized peers |
| [`apps/api/src/modules/messaging/conversations.service.ts`](../../../../apps/api/src/modules/messaging/conversations.service.ts) | `REV-02`, `REV-04b` | Defensive anonymized peer masking, enabled `POST /read` on historical accepted anonymized threads, changed empty `markReadByPeer` `conversationId` from `'0'` to `null` |
| [`apps/api/src/modules/messaging/messages.service.ts`](../../../../apps/api/src/modules/messaging/messages.service.ts) | `REV-02`, `REV-08` | Enabled read-only `GET` & `403 CONVERSATION_READ_ONLY` `POST` on anonymized threads; narrowed Step 6 `23505` catch to `uq_messages_idempotency` |
| [`apps/api/src/db/rollbacks/008_messaging_normalized_schema.rollback.sql`](../../../../apps/api/src/db/rollbacks/008_messaging_normalized_schema.rollback.sql) | `REV-07` | Added `NOT EXISTS` guard on Step 2A preserving untouched non-monotonic legacy unread rows (`read_at IS NULL`) |
| [`apps/api/src/test/messaging.migration.spec.ts`](../../../../apps/api/src/test/messaging.migration.spec.ts) | `REV-01`, `REV-07`, `OBS-03`, `OBS-05` | Added live `MessagingRepository.buildInboxPageQuery` + batch hydration `EXPLAIN` assertions & metrics; added Test #7 verifying both untouched non-monotonic preservation and genuine post-008 read sync on rollback |
| [`apps/api/src/test/messaging.reliability-security.spec.ts`](../../../../apps/api/src/test/messaging.reliability-security.spec.ts) | `REV-02`, `REV-03a`, `REV-03b`, `REV-08`, `DEF-01`, `DEF-02` | Expanded Test #5 (full lifecycle + `PD-01` scrub + `DEF-01` pagination proof); added Test #6 (real Step 6 `23505` savepoint quota rollback + mutation-proof `REV-08` negative proof) |
| [`apps/api/src/test/messaging.read-semantics.spec.ts`](../../../../apps/api/src/test/messaging.read-semantics.spec.ts) | `REV-04b` | Updated empty `markReadByPeer` expectation from `'0'` to `null` |
| [`apps/api/src/test/messaging.unit.spec.ts`](../../../../apps/api/src/test/messaging.unit.spec.ts) | `REV-04c` | Added Test #7 verifying `CHAT-DEC-08` configurable `AppConfig.messagingRateLimits` defaults |
| [`docs/engineering/messaging/04_API_AND_EVENT_CONTRACTS.md`](../04_API_AND_EVENT_CONTRACTS.md) | `REV-04a`, `OBS-04` | Documented `MESSAGE_REQUEST_ALREADY_ACCEPTED` (`409`), `CONVERSATION_READ_ONLY` (`403`), and `conversationId: null` on empty peer read |
| [`docs/engineering/messaging/execution/GATE_2AB_CLOSE_REPORT.md`](./GATE_2AB_CLOSE_REPORT.md) | Deliverable | This Gate 2AB-Close closure report |

### 6.2 Git Commit Status & Pre-Existing Uncommitted Waves (Preserved Intact)
- **Git Commit Created:** **NONE (`0` commits)** — `HEAD` remains `49deb6d91e0156f9fae997b33f6f622d38fd6fb2`.
- **Staged in Index:** Strictly `D  apps/web/tsconfig.tsbuildinfo` (`REV-06`).
- **Pre-Existing Uncommitted User Waves Preserved Without Mixing:**
  - **Wave A:** Phase 0A/2A/2B backend, migration `008`, `MessagingModule`, tests, and docs `02`–`07`.
  - **Wave B:** Post-review Messaging UI (`apps/web/src/features/messaging/*`, `apps/web/src/**`) + `social-graph.service.ts` mutual friends + live online presence tests.
  - **Wave C:** Master Spec docs (`YAMNA_CHAT_*.md`), `COMMAND 00`–`02` governance artifacts.
- **Recommended Commit Order (When Authorized by User):** Commit Wave A + Gate 2AB-Close (`COMMAND 03`) files first, Wave B frontend/social-graph changes second, and Wave C governance/spec docs third — never `git add .` blindly.

---

## 7. Rollback Instructions

### 7.1 Code-Level Rollback (Reverting Only `COMMAND 03` Edits)
Because zero Git commits were created and no new DB migration was added:
1. Restore tracked `COMMAND 03` files if desired (`config.ts`, `identity.service.ts`, `.gitignore`, `04_API_AND_EVENT_CONTRACTS.md`) and re-stage `apps/web/tsconfig.tsbuildinfo` via:
   ```powershell
   git checkout HEAD -- .gitignore apps/api/src/kernel/config.ts apps/api/src/modules/identity/identity.service.ts docs/engineering/messaging/04_API_AND_EVENT_CONTRACTS.md apps/web/tsconfig.tsbuildinfo
   ```
2. For untracked Phase 2B files updated in `COMMAND 03` (`messaging.{types,repository,policy,conversations,messages}`, `008_messaging_normalized_schema.rollback.sql`, `messaging.{migration,reliability-security,read-semantics,unit}.spec.ts`), revert the targeted hunks listed in §6.1 or restore from a pre-`COMMAND 03` workspace snapshot.

### 7.2 Database Schema Rollback (`Migration 008` → Pre-`008` Legacy `direct_messages`)
1. **Live SQL Rollback (Privacy-Preserving, Zero Data Loss):**
   - Stop API traffic, take a fresh backup, and execute [`apps/api/src/db/rollbacks/008_messaging_normalized_schema.rollback.sql`](../../../../apps/api/src/db/rollbacks/008_messaging_normalized_schema.rollback.sql) inside a single transaction (`BEGIN ... COMMIT`).
   - Copies ONLY accepted direct messages back into `direct_messages`, preserves untouched non-monotonic legacy unread rows (`REV-07`), quarantines `pending_request`/`declined`/non-direct rows into `messaging_rollback_quarantine_messages`, resets `direct_messages.id` sequence, and drops `008` tables + `messages_push` without touching `auth_rate_limits`.
2. **Cold Disaster Restore (Local Pre-`008` PGlite Backup Outside `htdocs`):**
   - Stop `npm run dev:api`, rename `apps/api/.data/yamna-pg` aside, and copy `C:\Users\DigitalPoint\yamna-backups\2026-11-23-phase0a\yamna-pg` (`1,211` files, `30,971,305` bytes) back to `apps/api/.data/yamna-pg`.

---

## 8. Open Risks & Part 1/4 End-Gate Stop

| Risk ID | Severity | Description & Required Action |
| :--- | :---: | :--- |
| **`REV-10` (External PG 16 TCP Pool)** | **Medium (Pre-Prod Gate)** | Multi-connection `pg` pool concurrency (`ON CONFLICT`, `FOR UPDATE`, `SAVEPOINT sp_msg_quota_insert`) and native PG 16 `EXPLAIN (ANALYZE, BUFFERS)` have NOT yet run on an external PG 16 server locally. **Action:** Run `DATABASE_DRIVER=pg TEST_POSTGRES_URL=<pg16> npm run test:api` in CI/staging before any production release. |
| **`RISK-PRE-01` (Mixed Uncommitted Waves)** | **Low (Workflow)** | Wave A (+ Gate 2AB-Close), Wave B, and Wave C coexist uncommitted on `feat/messaging-p0-foundation`. **Action:** Stage and commit in 3 separate logical commits once user authorizes. |
| **`OBS-01` / `OBS-02` (Pre-Existing Edge Cases)** | **Low (Carry-Over)** | Conversation cursor millisecond precision on sub-ms legacy ties (`OBS-01`); `DELETE FROM blocks` during `executeAccountAnonymization` (`OBS-02`). Tracked transparently for future hardening. |

### Part 1/4 End-Gate Verdict
- **`COMMAND 00` (Preflight Audit):** **`APPROVED ✓`**
- **`COMMAND 01` (Spec Conflict Resolution):** **`SPECIFICATION APPROVED ✓`**
- **`COMMAND 02` (Product Decision Gate `CHAT-DEC-01`–`12`):** **`APPROVED (DELEGATED) ✓`**
- **`COMMAND 03` (`Gate 2AB-Close`):** **`CONDITIONALLY APPROVED ✓`** *(All `REV-01`–`REV-08` **CLOSED** + Independent Re-Review Cycle 2 **`CONDITIONALLY APPROVED`**; `REV-10` external PG 16 honestly carried as CI/staging pre-production gate.)*

> **STOP GATE ENFORCED:** Execution stops here at the end of **Part 1/4 (`YAMNA_EXECUTION_PART_1_GOVERNANCE_AND_FOUNDATION.md`)**. **Phase 2C (`YAMNA_EXECUTION_PART_2_REALTIME_AND_CHAT_UI.md` / `COMMAND 04`) has NOT been started** and awaits explicit user review and approval.
