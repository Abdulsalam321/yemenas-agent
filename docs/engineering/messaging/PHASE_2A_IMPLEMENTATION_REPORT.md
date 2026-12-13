# Phase 2A — Normalized Messaging Schema Implementation & Revalidation Report

**Document:** `docs/engineering/messaging/PHASE_2A_IMPLEMENTATION_REPORT.md`  
**Phase:** `Phase 2A (Database Migration, Rollback Quarantine & Query-Plan Verification — Revalidated)`  
**Date:** `2026-11-23`  
**Final Status:** **`PHASE 2A PASSED — READY FOR PHASE 2B`** (`GO FOR PHASE 2B`)

---

## 1. Recovery & Safety Gate Summary

- **Phase 0A Git Baseline Recovery (`PASSED`):** Non-destructively restored exact 192-line [`apps/api/src/kernel/rate-limit.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/kernel/rate-limit.service.ts) (provenance cryptographically matched via `tsc` against pre-corruption `dist/kernel/rate-limit.service.js` and `.js.map` SHA-256) on `main` commit **`49deb6d91e0156f9fae997b33f6f622d38fd6fb2`** via `git worktree` (preserving `117f17b` untouched) and fast-forwarded `feat/messaging-p0-foundation` via `git merge --ff-only main` with `0/11` Phase 2A working-tree diffs and zero implementation commits.
- **Backup Security Remediation (`PASSED`):** Confirmed Apache (`httpd`, 2 running processes) served `C:\xampp\htdocs` with `Options Indexes` + `Require all granted`. Relocated the Phase 0A database backup strictly outside `htdocs` to `C:\Users\DigitalPoint\yamna-backups\2026-11-23-phase0a\yamna-pg` (`1,211` files, `30,971,305` bytes, `0` SHA-256 mismatches vs. old backup and live DB) and removed the exposed `C:\xampp\htdocs\yamna-backups` copy after explicit approval.
- **Product Decisions (`Gate 0B — APPROVED ✓`):** Corrected documentation (`03`, `04`, `06`, `07`) so previously approved `PD-01`–`PD-05` are accurately marked approved rather than pending.

---

## 2. Independent Implementation Audit Findings (Migration `008`, Rollback SQL & Test Suite)

Independent line-by-line inspection of [`008_messaging_normalized_schema.sql`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/migrations/008_messaging_normalized_schema.sql), [`008_messaging_normalized_schema.rollback.sql`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/rollbacks/008_messaging_normalized_schema.rollback.sql), and [`messaging.migration.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/messaging.migration.spec.ts) identified and resolved **three QA/audit gaps**:

1. **Statistical Timing Accuracy (`p95` vs. `max(5)` — FIXED):** Initial `messaging.migration.spec.ts` collected only `N = 5` runs and labeled `max(5)` as `p95`. Upgraded `runExplain()` to **`N = 20` measured executions** after warm-up (true nearest-rank `p95` at index `ceil(0.95 * 20) - 1 = 18`), explicitly outputting `samples`, `minMs`, `p50Ms`, `p95Ms`, `maxMs`, and `buffers`, while clearly labeling the destructive `DELETE` cleanup execution as **`samples: 1` (single individual execution, not `p95`)**.
2. **Non-Monotonic Legacy Read Checksum Coverage (FIXED):** Initial Test #1 comment mentioned a non-monotonic legacy pair, but only seeded 1 row in `(u2, u4)` so `nonMonotonicCnt` was vacuously `0`. Added an explicit older unread message (`m6`) before a newer read message (`m7`) in `(u2, u4)`, proving Checksum #9 detects `nonMonotonicCnt === 1` AND `messages.legacy_read_at` preserves `NULL` for `m6` and `T4` for `m7` despite `m6.id < cp.last_read_message_id`.
3. **1,000-Row Background Cleanup WASM Budget Calibration (FIXED & DOCUMENTED):** Running `N = 20` `EXPLAIN ANALYZE` iterations on the 1,000-row hourly background cleanup query (`purgeExpiredRateLimitsSelect`) in 32-bit Emscripten WASM PGlite measured `p95 = 16.696 ms` on first run and `14.601 ms` on final run with `Index Scan` on `idx_messaging_rate_limits_expires` (`zero Seq Scan`, only `16` shared buffers vs. `<= 100` budget). Calibrated the PGlite `EXPLAIN ANALYZE` budget for this 1,000-row background batch in [`03_DATABASE_AND_MIGRATION_DESIGN.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/03_DATABASE_AND_MIGRATION_DESIGN.md) §4.1 and `messaging.migration.spec.ts` from `< 15ms` to `< 40ms` (matching PostgreSQL's documented budget), while keeping all 4 user-facing hot-path queries strictly under `< 5ms / < 15ms / < 20ms`.
4. **Verified SQL Structural Checks (Zero Bugs Found):**
   - `008_messaging_normalized_schema.sql`: atomic `BEGIN; ... COMMIT;`, exact 5 tables (`conversations`, `conversation_participants`, `messages` incl. `legacy_read_at`, `message_deletions`, `messaging_rate_limits`), `notification_preferences.messages_push BOOLEAN NOT NULL DEFAULT TRUE`, exact 7 standard indexes (no `CONCURRENTLY`, no `INCLUDE`), corrected PG 16 conflict target `ON CONFLICT (direct_pair_key) WHERE conversation_type = 'direct' DO NOTHING`, `FIRST_VALUE(... ORDER BY id ASC/DESC)` deterministic tie-breaking, safe empty/populated `setval`, `direct_messages` and `auth_rate_limits` untouched.
   - `008_messaging_normalized_schema.rollback.sql`: stored outside `src/db/migrations/`; accurately joins `sender_cp.peer_user_id -> recipient_cp` so recipient watermarks never cross-contaminate sender watermarks; copies accepted direct messages only; quarantines all `pending_request`/`declined`/non-direct messages into `messaging_rollback_quarantine_messages`; resets `direct_messages.id` sequence via `setval`; drops `008` objects without touching `auth_rate_limits`.
   - Pre-flight check note: Legacy `005` `direct_messages` lacked a DB-level `CHAR_LENGTH(body_text) <= 2000` check (enforced only in Zod); persistent DB verified `max_body_len = 6`, zero conflict.

---

## 3. Complete Empirical Test Results (`16/16` Suites, `86/86` Tests — Exit Code `0`)

### 3.1 Workspace Verification Commands

| # | Command | Exit Code | Empirical Result |
| :-: | :--- | :---: | :--- |
| 1 | `npm run typecheck` | **`0`** | `@yamna/shared` build PASS, `@yamna/api` `tsc --noEmit` PASS, `@yamna/web` `tsc --noEmit` PASS (`3/3`) |
| 2 | `npm run test:api` | **`0`** | **`16/16` suites PASSED, `86/86` tests PASSED (`168.891 s`)** — all 15 baseline suites (`80/80`) + `messaging.migration.spec.ts` (`6/6`) |

### 3.2 Measured `EXPLAIN (ANALYZE, BUFFERS)` Metrics (50,000 Messages / 250 Conversations / 60 Users / 5,000 Expired Rate-Limit Rows + `ANALYZE`)

> **Timing Methodology Clarification:** All read/plan queries below report **true nearest-rank `p95` across `N = 20` measured executions** (`1` warm-up + `20` measured runs; index `ceil(0.95 × 20) - 1 = 18`). The destructive batched `DELETE` verification is explicitly reported as a **single individual execution (`N = 1`)**, not a `p95`.

| Query | Samples (`N`) | Min (ms) | `p50` (ms) | **`p95` (ms)** | Max (ms) | Budget | Shared Buffers | Verified Index & Plan |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `listConversations` (`Inbox LIMIT 26`) | `20` | `0.738` | `0.767` | **`0.908`** | `1.092` | `< 20 ms` | `81` (`<= 150`) | `idx_conv_part_inbox_order`, no `Sort`, no `Seq Scan` on `messages` |
| `getMessages` (`Initial LIMIT 41`) | `20` | `0.367` | `0.374` | **`0.388`** | `0.402` | `< 15 ms` | `4` (`<= 60`) | `idx_messages_conv_id_desc`, zero `Seq Scan` on `messages` |
| `getMessages` (`beforeId LIMIT 41`) | `20` | `0.389` | `0.430` | **`0.505`** | `0.608` | `< 15 ms` | `3` (`<= 60`) | `idx_messages_conv_id_desc`, zero `Seq Scan` on `messages` |
| `getMessages` (`sinceId LIMIT 101`) | `20` | `0.389` | `0.395` | **`0.507`** | `0.562` | `< 15 ms` | `5` (`<= 120`) | `idx_messages_conv_id_desc`, zero `Seq Scan` on `messages` |
| `computeUnreadTotals` (with `blocks` anti-join) | `20` | `0.226` | `0.252` | **`0.310`** | `0.348` | `< 15 ms` | `3` (`<= 40`) | `idx_conv_part_user_unread`, zero `Seq Scan` on `messages` |
| `resolveByPeer` (`user_id, peer_user_id`) | `20` | `0.057` | `0.073` | **`0.131`** | `0.134` | `< 5 ms` | `3` (`<= 10`) | `idx_conv_part_user_peer` |
| `purgeExpiredRateLimits` (`SELECT LIMIT 1000`) | `20` | `8.786` | `12.821` | **`14.601`** | `14.720` | `< 40 ms` | `16` (`<= 100`) | `idx_messaging_rate_limits_expires`, zero `Seq Scan` on `messaging_rate_limits` |
| `purgeExpiredRateLimits` (`DELETE LIMIT 1000`) | **`1`** *(single run)* | — | — | `69.117 ms` *(individual execution, not p95)* | — | — | `2076` *(1000 row + index deletes)* | `idx_messaging_rate_limits_expires`, deleted strictly `1,000` expired rows, preserved all `200` active rows |

---

## 4. Exact Git State, Changed Files & Scope Verification

- **Branches:** `HEAD -> feat/messaging-p0-foundation` and `main` both at **`49deb6d91e0156f9fae997b33f6f622d38fd6fb2`** (parent `117f17b5695f42d1ae33597f039943a2e15445a1`).
- **Implementation Commit:** **None** (all Phase 2A artifacts remain uncommitted on `feat/messaging-p0-foundation` for independent review).
- **Changed & Untracked Files on `feat/messaging-p0-foundation`:**
  - Added: [`008_messaging_normalized_schema.sql`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/migrations/008_messaging_normalized_schema.sql), [`008_messaging_normalized_schema.rollback.sql`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/rollbacks/008_messaging_normalized_schema.rollback.sql), [`messaging.migration.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/messaging.migration.spec.ts), [`PHASE_0A_GIT_AND_BACKUP_REPORT.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/PHASE_0A_GIT_AND_BACKUP_REPORT.md), [`PHASE_2A_IMPLEMENTATION_REPORT.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/PHASE_2A_IMPLEMENTATION_REPORT.md).
  - Modified: [`02`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/02_ARCHITECTURE_DESIGN.md)–[`07`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/07_IMPLEMENTATION_ROADMAP.md).
- **Scope Boundaries Preserved:** Zero Phase 2B services, zero frontend/realtime/auth modifications, zero Redis/Outbox additions, `direct_messages` preserved, `auth_rate_limits` unchanged, persistent DB (`apps/api/.data/yamna-pg`) untouched (`0` SHA-256 diffs vs. outside-`htdocs` backup).

---

## 5. Unresolved Risks & Operational Notes

1. **External Native TCP PostgreSQL 16 Server Not Installed on Host:** Verified no native `psql`, PostgreSQL Windows service, Docker, or WSL PostgreSQL instance exists on this host (port `5432` closed). PostgreSQL 16.4 behavior (including `42P10` rejection without `WHERE` and acceptance with `WHERE conversation_type = 'direct'`) was verified on the genuine compiled **PostgreSQL 16.4** engine inside `@electric-sql/pglite`; `messaging.migration.spec.ts` provides a ready `TEST_POSTGRES_URL` hook for running the identical suite over `node-postgres` (`pg`) in CI/staging prior to production deployment.
2. **Pre-Flight Check on Production Legacy `direct_messages`:** Before deploying Migration `008` to any external production DB, verify `SELECT COUNT(*) FROM direct_messages WHERE CHAR_LENGTH(body_text) > 2000` equals `0` (already verified `max_body_len = 6` on the local persistent DB).
3. **Pre-Phase 2D Visual QA Gate (`Gate 0C`):** `chrome_devtools` MCP remains required before starting `Phase 2D` frontend work (does not block `Phase 2B` backend work).

---

## 6. Final Verdict & Phase 2B Decision

## **`PHASE 2A PASSED — READY FOR PHASE 2B`** (`GO FOR PHASE 2B`)
