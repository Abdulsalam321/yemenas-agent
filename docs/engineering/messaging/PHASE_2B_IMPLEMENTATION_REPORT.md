# YAMNA Messaging — Phase 2B Implementation Report (Backend Messaging Services)

**Date:** 2026-11-23  
**Phase:** `Phase 2B — Backend Messaging Services` (`COMMAND 03`)  
**Git Branch:** `feat/messaging-p0-foundation`  
**HEAD Commit:** `49deb6d91e0156f9fae997b33f6f622d38fd6fb2` *(zero implementation commits created; Phase 2A + Phase 2B preserved uncommitted for independent review)*  
**Status:** **`PHASE 2B PASSED — READY FOR INDEPENDENT REVIEW`**

---

## 1. Stage-by-Stage Completion Status

| Stage | Scope | Status | Verification Evidence |
| :--- | :--- | :---: | :--- |
| **Pre-Flight** | Baseline audit (Git, Phase 2A Migration `008`, Docs `02`–`07`, existing NestJS DI/ReBAC/Notifications/Transactions) | **PASS** | Branch `feat/messaging-p0-foundation @ 49deb6d`, `008` intact, live DB SHA-256 `0` diffs vs backup |
| **2B.1** | Independent `MessagingModule` scaffolding, shared DTO/row types, strict Zod schemas, `MessagingRepository`, `MessagingPolicyService`, `MessagingEventsService` | **PASS** | `messaging.unit.spec.ts` (6/6), `npm run typecheck` (3/3) |
| **2B.2** | `ConversationsService` (paginated `inbox`/`requests`, global `unreadCount`, `pendingRequestsCount`, `unreadOnly`, Arabic `q` search, explicit incoming-only monotonic `markRead`) | **PASS** | `messaging.pagination-unread.spec.ts` (3/3), `messaging.read-semantics.spec.ts` (4/4) |
| **2B.3** | `MessagesService` (100% read-only `GET` with initial/40, `beforeId`, `sinceId`, `legacy_read_at` preservation; exact 6-step R-13 race-safe `POST` with `SAVEPOINT` + `23505` fallback) | **PASS** | `messaging.pagination-unread.spec.ts` (3/3), `messaging.reliability-security.spec.ts` (5/5) |
| **2B.4** | `MessageRequestsService` (explicit acceptance only `R-12`, `markAsRead` default `true`, passive `declined` privacy hiding, automatic friendship promotion) | **PASS** | `messaging.requests-policy.spec.ts` (3/3) |
| **2B.5** | `MessagingController` (canonical `/conversations/*` + `/messages/*` bridge, exact route ordering) + decoupling legacy DMs from `SocialHubController`/`SocialHubService` + wiring into `AppModule` | **PASS** | `r4b.social-hub.spec.ts` (4/4), all 21 API suites passing |
| **2B.6** | Isolated `messaging_rate_limits` methods in `RateLimitService` (`assertAndConsumeMessagingQuota`, `purgeExpiredMessagingBuckets`) + `MessagingRateLimitCleanupService` (`unref`'d hourly bounded cleanup) | **PASS** | `messaging.reliability-security.spec.ts` test #3 (`auth_rate_limits` 100% untouched), `r1.integration.security.spec.ts` (9/9) |
| **2B.7** | Notification integration (`'messages'` category, `messagesPush` / `messages_push`, zero body/snippet leakage, single notification for pending request #1 only) | **PASS** | `messaging.reliability-security.spec.ts` test #4, `p0b.notifications-privacy.spec.ts` (3/3) |
| **2B.8** | Approved `PD-05` adaptation of 3 legacy tests (`r4b`, `p2`, `p4`) + 5 new Phase 2B test suites (`unit`, `pagination-unread`, `read-semantics`, `requests-policy`, `reliability-security`) | **PASS** | All 21 Jest suites (107/107 tests) PASS |
| **2B.9** | Independent code & security review across all 13 security vectors + TOCTOU & counter consistency hardening | **PASS** | 3 review findings fixed & re-verified by full typecheck + 21/21 test run |
| **2B.10** | Full project verification (`npm run typecheck`, `npm run test:api`, Git & live DB SHA-256 checks) and report | **PASS** | Exit code `0` on all commands; live DB `0` SHA-256 diffs |

---

## 2. Architecture, Module Boundaries & Dependency Injection Decisions

### 2.1 Clean Domain Decoupling
- **Independent `MessagingModule`** created under [`apps/api/src/modules/messaging/`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.module.ts), exporting `MESSAGING_CONTROLLERS` and `MESSAGING_PROVIDERS` and registered cleanly in [`AppModule`](file:///c:/xampp/htdocs/the%20end/apps/api/src/app.module.ts) following the existing explicit-`@Inject(...)` DI convention used throughout the monorepo (no Nest `emitDecoratorMetadata` reliance).
- **`SocialHubController` & `SocialHubService` decoupled cleanly:** Removed only legacy DM routes (`GET/POST messages/*`) and unused `NotificationsService`/`DomainEventBus` injections from [`social-hub.controller.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.controller.ts), [`social-hub.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts), and [`social-hub.schemas.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.schemas.ts). `stories`, `saved_posts`, and `events` remain 100% untouched and verified by [`r4b.social-hub.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/r4b.social-hub.spec.ts).
- **Zero circular dependencies:** `SocialGraphService` has zero dependency on `MessagingModule`. Automatic friendship promotion (`pending_request`/`declined` → `accepted` when `friendships` exists) is computed read-only in SQL on `GET` (`EXISTS (SELECT 1 FROM friendships ...)`) and persisted lazily inside write transactions (`send`, `markRead`, `accept`).

### 2.2 Internal Layering inside `MessagingModule`
1. [`messaging.types.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.types.ts) — Pure DTOs, DB row shapes, `BigInt`-safe `buildDirectPairKey`, `sanitizePeerRequestState`, `deriveMessageReadState`, `evaluateConversationCapabilities`, and `base64url` cursor codecs.
2. [`messaging.schemas.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.schemas.ts) — Strict `.strict()` Zod validators rejecting unknown/mass-assignment fields, oversized payloads, invalid IDs, unbounded limits, and combined `beforeId + sinceId`.
3. [`messaging.repository.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.repository.ts) — Pure parameterized SQL repository over `conversations`, `conversation_participants`, and `messages`; accepts optional `DbExecutor` (`this.db` or `tx`) with zero business policy logic.
4. [`messaging-policy.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging-policy.service.ts) — Central security/policy gate delegating to `AuthorizationService`, `RebacService`, and `RateLimitService`.
5. [`messaging-events.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging-events.service.ts) — Post-commit `DomainEventBus.publishAfterCommit(tx, ...)` boundary emitting **only** existing Phase 2B events (`dm.created`, `dm.read`). Zero modifications to `RealtimeGateway` or `packages/shared/src/realtime.ts` (strictly deferred to Phase 2C).
6. [`conversations.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/conversations.service.ts), [`messages.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messages.service.ts), [`message-requests.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/message-requests.service.ts) — Focused domain services for conversations/read receipts, message retrieval/race-safe sending, and explicit message request lifecycle.
7. [`messaging-cleanup.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging-cleanup.service.ts) — Hourly bounded purge of expired `messaging_rate_limits` rows (`unref()`'d, disabled in `nodeEnv === 'test'`, cleared in `onModuleDestroy`).
8. [`messaging.controller.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.controller.ts) — Thin REST adapter exposing strictly the approved endpoints from `04_API_AND_EVENT_CONTRACTS.md`, with static `/messages/conversations` and `/messages/requests` registered prior to parameterized `/messages/:peerUserId`.

---

## 3. Complete File Inventory (Added & Modified in Phase 2B)

### 3.1 New Files Added (Phase 2B)
| File | Purpose |
| :--- | :--- |
| [`apps/api/src/modules/messaging/messaging.types.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.types.ts) | DTOs, constants, `BigInt` pair key, cursor codec, read-state & capability evaluators |
| [`apps/api/src/modules/messaging/messaging.schemas.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.schemas.ts) | Strict `.strict()` Zod validators & `Idempotency-Key` resolution |
| [`apps/api/src/modules/messaging/messaging.repository.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.repository.ts) | Parameterized PostgreSQL repository (zero N+1, PG 16 partial-index conflict target, `FOR UPDATE` locking) |
| [`apps/api/src/modules/messaging/messaging-policy.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging-policy.service.ts) | Fail-Closed BOLA/IDOR, ReBAC, PD-04 Option A, R-12 explicit acceptance, R-15 quota orchestration |
| [`apps/api/src/modules/messaging/messaging-events.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging-events.service.ts) | Post-commit `dm.created` & `dm.read` publishing boundary |
| [`apps/api/src/modules/messaging/conversations.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/conversations.service.ts) | Paginated inbox/requests listing, global counters, explicit incoming-only monotonic `markRead` |
| [`apps/api/src/modules/messaging/messages.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messages.service.ts) | Pure read-only `GET` + exact 6-step race-safe first-message ACID `POST` pipeline |
| [`apps/api/src/modules/messaging/message-requests.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/message-requests.service.ts) | Explicit `accept` (`markAsRead` default `true`) & `reject` transitions |
| [`apps/api/src/modules/messaging/messaging-cleanup.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging-cleanup.service.ts) | Periodic bounded expired `messaging_rate_limits` purge hook |
| [`apps/api/src/modules/messaging/messaging.controller.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.controller.ts) | Canonical `/conversations/*` + compatibility `/messages/*` REST endpoints |
| [`apps/api/src/modules/messaging/messaging.module.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/messaging/messaging.module.ts) | NestJS module & provider/controller export arrays |
| [`apps/api/src/test/messaging.unit.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/messaging.unit.spec.ts) | 6 unit tests for pure logic, schemas, cursors, privacy & capabilities |
| [`apps/api/src/test/messaging.pagination-unread.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/messaging.pagination-unread.spec.ts) | 3 integration tests (>100 msgs, >30 convs, global unread, Arabic search, SQLi, `legacy_read_at`) |
| [`apps/api/src/test/messaging.read-semantics.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/messaging.read-semantics.spec.ts) | 4 integration tests (read-only `GET`, incoming-only watermark, monotonicity, concurrency, 409 on pending) |
| [`apps/api/src/test/messaging.requests-policy.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/messaging.requests-policy.spec.ts) | 3 integration tests (R-12 explicit accept, PD-02 3-msg cap, declined masking, friendship promotion, BOLA/security) |
| [`apps/api/src/test/messaging.reliability-security.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/messaging.reliability-security.spec.ts) | 5 integration tests (R-13 concurrent first-message race, ACID rollback, R-15 rate limits, notifications, account matrix) |
| [`docs/engineering/messaging/PHASE_2B_IMPLEMENTATION_REPORT.md`](file:///c:/xampp/htdocs/the%20end/docs/engineering/messaging/PHASE_2B_IMPLEMENTATION_REPORT.md) | This implementation and verification report |

### 3.2 Existing Files Modified (Phase 2B)
| File | Scope of Change |
| :--- | :--- |
| [`packages/shared/src/notifications.ts`](file:///c:/xampp/htdocs/the%20end/packages/shared/src/notifications.ts) | Added `'messages'` to `NotificationCategory` and `messagesPush: boolean` to `NotificationPreferencesDTO` |
| [`apps/api/src/modules/notifications/notifications.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/notifications/notifications.service.ts) | Added `messagesPush` (`messages_push`) support to preferences read/write & `isPushAllowedForCategory` |
| [`apps/api/src/modules/notifications/notifications.controller.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/notifications/notifications.controller.ts) | Added `messagesPush: z.boolean().optional()` to `updatePrefsSchema` |
| [`apps/api/src/kernel/rate-limit.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/kernel/rate-limit.service.ts) | Appended ONLY `assertAndConsumeMessagingQuota` & `purgeExpiredMessagingBuckets` targeting `messaging_rate_limits` (`auth_rate_limits` & existing methods 100% untouched) |
| [`apps/api/src/modules/social-hub/social-hub.controller.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.controller.ts) | Removed legacy DM endpoints; preserved `stories`, `saved_posts`, `events` untouched |
| [`apps/api/src/modules/social-hub/social-hub.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts) | Removed legacy DM methods & unused `NotificationsService`/`DomainEventBus` injections |
| [`apps/api/src/modules/social-hub/social-hub.schemas.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.schemas.ts) | Removed unused `sendDirectMessageSchema` |
| [`apps/api/src/app.module.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/app.module.ts) | Registered `...MESSAGING_CONTROLLERS` and `...MESSAGING_PROVIDERS` |
| [`apps/api/src/test/r4b.social-hub.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/r4b.social-hub.spec.ts) | Approved `PD-05` adaptation (explicit request accept/privacy + explicit `POST .../read` + negative read-only `GET` assertion) |
| [`apps/api/src/test/p2.realtime-gateway.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/p2.realtime-gateway.spec.ts) | Approved `PD-05` adaptation (friendship setup in test #3 + explicit `POST .../read` + `whoCanMessage: 'everyone'` in test #6) |
| [`apps/api/src/test/p4.recovery-scalability.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/p4.recovery-scalability.spec.ts) | Approved `PD-05` adaptation (`whoCanMessage: 'everyone'` + explicit `POST .../read` + read-only `GET ?sinceId=` assertion) |

> **Out-of-Scope Integrity Check:** Zero frontend source files (`apps/web/src/**`), zero Flutter files, zero `RealtimeGateway` files, zero `packages/shared/src/realtime.ts` changes, and zero new migrations were created. (`apps/web/tsconfig.tsbuildinfo` is the tracked TypeScript incremental cache updated automatically when `npm run typecheck` ran `tsc --noEmit` after `@yamna/shared` compiled.)

---

## 4. Implemented REST Endpoints Mapped to `04_API_AND_EVENT_CONTRACTS.md`

| Method & Path | Contract Ref | Status Codes | Notes |
| :--- | :---: | :---: | :--- |
| `GET /api/v1/conversations` | `04 §2.1` | `200`, `400`, `401` | Supports `folder` (`inbox`\|`requests`), `unreadOnly`, `q` (Arabic-normalized), `cursor` (base64url), `limit` (`1..50`, default `25`); returns global `meta.unreadCount` & `meta.pendingRequestsCount` |
| `GET /api/v1/messages/conversations` | `04 §2.1` | `200`, `400`, `401` | Backward-compatible bridge sharing identical handler & DTO shape |
| `GET /api/v1/messages/requests` | `04 §2.5` | `200`, `400`, `401` | Forces `folder='requests'` |
| `GET /api/v1/conversations/:conversationId/messages` | `04 §2.2` | `200`, `400`, `401`, `404` | **100% read-only**; Fail-Closed `404 CONVERSATION_NOT_FOUND` for non-members; initial latest-40 ascending, `beforeId` (`<`), `sinceId` (`>`), rejects `beforeId+sinceId` |
| `GET /api/v1/messages/:peerUserId` | `04 §2.2` | `200`, `400`, `401`, `404`, `409` | **100% read-only**; returns `[]` with live policy `threadMeta` if no conversation exists yet with a visible peer |
| `POST /api/v1/conversations/:conversationId/messages` | `04 §2.3` | `201`, `200`, `400`, `401`, `403`, `404`, `409`, `429` | `201 Created` on insert, `200 OK` on idempotent replay (`clientMessageId` or `Idempotency-Key`); exact 6-step R-13 ACID sequence |
| `POST /api/v1/messages/:peerUserId` | `04 §2.3` | `201`, `200`, `400`, `401`, `403`, `404`, `409`, `429` | Same 6-step R-13 pipeline; race-safe conversation creation |
| `POST /api/v1/conversations/:conversationId/read` | `04 §2.4` | `200`, `400`, `401`, `404`, `409` | Requires explicit incoming `lastReadMessageId`; monotonic, atomic `FOR UPDATE`, `409` on unaccepted requests |
| `POST /api/v1/messages/:peerUserId/read` | `04 §2.4` | `200`, `400`, `401`, `404`, `409` | Optional `lastReadMessageId` (defaults to `MAX(id)` incoming); returns `markedCount: 0` cleanly when no incoming messages exist |
| `POST /api/v1/conversations/:conversationId/accept` | `04 §2.5` | `200`, `400`, `401`, `403`, `404` | Explicit acceptance only (`R-12`), optional `{ markAsRead?: boolean }` (default `true`), emits `dm.read` after commit when messages marked |
| `POST /api/v1/messages/requests/:peerUserId/accept` | `04 §2.5` | `200`, `400`, `401`, `403`, `404` | Peer-scoped bridge |
| `POST /api/v1/conversations/:conversationId/reject` | `04 §2.5` | `200`, `400`, `401`, `404`, `409` | Transitions `pending_request → declined`, zeroes recipient `unread_count`, allowed for `restricted` accounts (`safety` action) |
| `POST /api/v1/messages/requests/:peerUserId/reject` | `04 §2.5` | `200`, `400`, `401`, `404`, `409` | Peer-scoped bridge |

All 12 documented `AppError` codes from `04 §3.2` (`SELF_MESSAGE_FORBIDDEN`, `USER_NOT_FOUND`, `CONVERSATION_NOT_FOUND`, `MESSAGING_FRIENDS_ONLY`, `MESSAGE_REQUEST_DECLINED`, `MESSAGE_REQUEST_PENDING_LIMIT`, `MESSAGE_REQUEST_ACCEPTANCE_REQUIRED`, `ACCOUNT_RESTRICTED`, `INVALID_READ_WATERMARK`, `MESSAGING_RATE_LIMITED`, `MESSAGING_HOURLY_LIMIT_EXCEEDED`, `MESSAGE_REQUEST_DAILY_LIMIT`) are enforced with exact HTTP status codes and bilingual EN/AR messages.

---

## 5. Database Query Patterns, Locking & Transaction Design

- **Index alignment with Migration `008`:**
  - `uq_conversations_direct_pair`: `INSERT INTO conversations ... ON CONFLICT (direct_pair_key) WHERE conversation_type = 'direct' DO NOTHING` (PostgreSQL 16 partial-index conflict predicate).
  - `idx_conv_part_inbox_order`: Keyset cursor `(cp.last_activity_at DESC, cp.conversation_id DESC)` for inbox & requests listing.
  - `idx_conv_part_user_unread`: Global `SUM(cp.unread_count)` across all accepted visible non-blocked direct conversations (no legacy 30-conversation truncation).
  - `idx_messages_conv_id_desc`: Keyset initial (`ORDER BY id DESC LIMIT limit+1` reversed in app), `beforeId` (`id < $2 ORDER BY id DESC`), and `sinceId` (`id > $2 ORDER BY id ASC`).
  - `uq_messages_idempotency`: Enforces `(conversation_id, sender_user_id, client_message_id) WHERE client_message_id IS NOT NULL`.
  - `idx_messaging_rate_limits_expires`: Bounded `LIMIT 1000` purge of expired rows.
- **Deadlock-free canonical locking:** Both `ensureAndLockDirectParticipants` and `lockConversationParticipants` acquire row locks via `ORDER BY user_id ASC FOR UPDATE`, eliminating lock-inversion deadlocks under simultaneous bidirectional sends.
- **SAVEPOINT isolation (`sp_msg_quota_insert`):** Inside `MessagesService.executeRaceSafeSend`, rate-limit consumption and `INSERT INTO messages` share a `SAVEPOINT`; any defensive SQLSTATE `23505` duplicate conflict rolls back strictly to `sp_msg_quota_insert` (reversing quota increments too!) and returns the winning message with `200 OK`, zero extra notifications, and zero extra events.
- **Zero N+1 queries:** `ConversationsService.listConversations` batches pending sender message counts for all non-accepted peers on the page via a single `GROUP BY conversation_id` query (`ANY($2::bigint[])`).
- **Per-message `legacy_read_at` preservation:** `deriveMessageReadState` returns `messages.legacy_read_at` verbatim when non-null on accepted conversations, preventing watermark updates on newer messages from overwriting historical timestamps.

---

## 6. Security Controls & Negative-Test Evidence

| # | Threat / Requirement | Enforcement Mechanism | Verified By |
| :-: | :--- | :--- | :--- |
| 1 | **BOLA / IDOR** (`conversationId` probing) | `resolveDirectConversationAccess` returns indistinguishable `404 CONVERSATION_NOT_FOUND` for missing or non-member IDs across GET/POST/read/accept/reject | `messaging.requests-policy.spec.ts` #3 |
| 2 | **Unauthorized access** | Class-level `@UseGuards(AuthGuard)` + `AuthorizationService.assertAccountCanPerform` (`read`/`write`/`safety`) | `messaging.reliability-security.spec.ts` #5, `p0c.shared-context-auth.spec.ts` |
| 3 | **Sender spoofing & mass assignment** | `senderUserId` derived exclusively from `req.auth.userId`; all Zod schemas `.strict()` rejecting injected `senderUserId`, `readAt`, `requestStatus`, `unreadCount` with `400` | `messaging.unit.spec.ts` #3, `messaging.requests-policy.spec.ts` #3 |
| 4 | **Bilateral block bypass & info leakage** | `RebacService.resolveVisibleTarget` + `blockFilterSql` return indistinguishable `404 USER_NOT_FOUND`; blocks also re-checked inside write transactions (zero TOCTOU) | `messaging.requests-policy.spec.ts` #3, `p4.recovery-scalability.spec.ts` #2 |
| 5 | **Privacy policy bypass (`PD-04` Option A)** | `friends_only` asymmetrically blocks non-friends on both new and historical conversations (`403 MESSAGING_FRIENDS_ONLY`), while keeping historical `GET` and `POST .../read` working | `messaging.requests-policy.spec.ts` #3, `messaging.read-semantics.spec.ts` #3 |
| 6 | **Auto-accept by reply (`R-12`)** | Recipient `pending_request` receives `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED` on both `POST /messages` and `POST /read`; `canSend: false` on `GET` | `messaging.requests-policy.spec.ts` #1, `messaging.read-semantics.spec.ts` #4 |
| 7 | **Declined request leakage** | `sanitizePeerRequestState` masks `'declined'` as `'pending'` on all `GET` responses; `403 MESSAGE_REQUEST_DECLINED` returned only on explicit `POST` attempt | `messaging.requests-policy.spec.ts` #2, `messaging.unit.spec.ts` #6 |
| 8 | **SQL injection** | 100% parameterized `$1..$n` SQL; `parseIdParam` + `/^\d{1,19}$/` on all numeric IDs; `q` search normalized safely in memory without dynamic SQL interpolation | `messaging.pagination-unread.spec.ts` #2 (`'; DROP TABLE messages; --`) |
| 9 | **Self-message abuse** | `assertNotSelfTarget` rejects with `409 SELF_MESSAGE_FORBIDDEN` before conversation creation | `messaging.requests-policy.spec.ts` #3 |
| 10 | **Read watermark spoofing** | `findIncomingMessageById` requires `conversation_id = $1 AND sender_user_id <> $reader`; rejects self-sent or foreign IDs with `400 INVALID_READ_WATERMARK` | `messaging.read-semantics.spec.ts` #1 |
| 11 | **Rate-limit bypass & auth interference** | Atomic `INSERT ... ON CONFLICT DO UPDATE ... WHERE` on isolated `messaging_rate_limits`; `^msg:(burst|hourly|req_daily):` guard; `auth_rate_limits` 100% untouched | `messaging.reliability-security.spec.ts` #3 |
| 12 | **Notification content leakage** | Notification payload contains ONLY `{ conversationId, messageId, peerUserId, isRequest }` — zero `bodyText` or preview snippet | `messaging.reliability-security.spec.ts` #4 |
| 13 | **Unbounded pagination** | `conversations` limit capped `1..50`; `messages` limit capped `1..100`; expired rate-limit cleanup bounded `1..1000` | `messaging.unit.spec.ts` #3, `messaging.reliability-security.spec.ts` #3 |

---

## 7. Concurrency, R-13 Idempotency & Explicit Read Semantics Evidence

- **R-13 Concurrent First-Message Race (`messaging.reliability-security.spec.ts` test #1):** 5 simultaneous `POST /api/v1/messages/:receiverId` requests fired via `Promise.all` with identical `Idempotency-Key` / `clientMessageId` before any conversation exists → deterministically yields **`[200, 200, 200, 200, 201]`**, identical `message.id` across all 5 responses, **`1`** conversation row, **`1`** message row, **`1`** notification row, **`1`** `dm.created` event, and **`1`** burst/hourly quota increment.
- **ACID Rollback & Post-Commit Isolation (`messaging.reliability-security.spec.ts` test #2):** Fault injection after `insertMessage` inside `tx` verifies **`0`** messages, **`0`** notifications, **`0`** quota rows, and **`0`** post-commit `InProcessPubSubAdapter.publish` calls; conversely, throwing inside a post-commit notification listener leaves the committed message intact (`201 Created`).
- **Explicit Monotonic Read Watermark (`messaging.read-semantics.spec.ts` tests #1–#4):**
  - `GET /conversations/:id/messages` (initial, `beforeId`, `sinceId`) and `GET /messages/:peerId` perform **zero** mutations to `last_read_message_id`, `last_read_at`, or `unread_count`.
  - Concurrent incoming `POST` alongside `POST .../read` keeps `unread_count` exact (recalculated via `COUNT(*) WHERE id > targetId`).
  - Repeat or out-of-order backward `lastReadMessageId` calls return `markedCount: 0` without regressing watermark or emitting duplicate `dm.read`.

---

## 8. Isolated Rate Limiting & Notification Integration Summary

- **Rate Limits (`messaging_rate_limits` ONLY — `R-15`):**
  - `msg:burst:{userId}`: **20 / 60s** → `429 MESSAGING_RATE_LIMITED` + `Retry-After` (verified under 25 concurrent sends → strictly 20× `201` + 5× `429`).
  - `msg:hourly:{userId}`: **300 / 3600s** → `429 MESSAGING_HOURLY_LIMIT_EXCEEDED` + `Retry-After`.
  - `msg:req_daily:{userId}`: **10 / 86400s** → `429 MESSAGE_REQUEST_DAILY_LIMIT` + `Retry-After` (consumed **only** on `isNewPendingRequest === true`, i.e., message #1 to a new pending recipient).
  - Idempotent retry at `20/20` burst cap succeeds with `200 OK` without hitting `429`.
  - Expired bucket resets atomically to `request_count = 1`; bounded `purgeExpiredMessagingBuckets` cleans expired rows while leaving `auth_rate_limits` rows byte-for-byte intact.
- **Notifications (`PD-03` + `R-02`):**
  - Emitted inside `tx` with `category: 'messages'`, `notificationType: 'direct_message_received'`, payload `{ conversationId, messageId, peerUserId, isRequest }` (zero message text).
  - Pending request message #1 emits **1** notification (`isRequest: true`); messages #2 and #3 emit **0** additional notifications.
  - `GET/PATCH /api/v1/notifications/preferences` exposes and persists independent `messagesPush` (`messages_push` column from Migration `008`) without affecting `friendRequestsPush` or other categories.

---

## 9. Verification Commands, Actual Outputs & Exit Codes

### 9.1 Monorepo Typecheck (`npm run typecheck`)
- **Command:** `npm run typecheck`
- **Exit Code:** **`0`**
- **Result:** `@yamna/shared` (`tsc`), `@yamna/api` (`tsc --noEmit`), and `@yamna/web` (`tsc --noEmit`) all succeeded with **0 errors**.

### 9.2 Full API Jest Suite (`npm run test:api`)
- **Command:** `npm run test:api`
- **Exit Code:** **`0`**
- **Summary:** **`Test Suites: 21 passed, 21 total | Tests: 107 passed, 107 total | Snapshots: 0 total | Time: 140.723 s`**

| # | Test Suite | Tests | Status |
| :-: | :--- | :---: | :---: |
| 1 | `src/test/messaging.migration.spec.ts` (Phase 2A Migration 008 + EXPLAIN) | 6/6 | **PASS** |
| 2 | `src/test/messaging.unit.spec.ts` (Phase 2B Unit) | 6/6 | **PASS** |
| 3 | `src/test/messaging.pagination-unread.spec.ts` (Phase 2B Pagination & Unread) | 3/3 | **PASS** |
| 4 | `src/test/messaging.read-semantics.spec.ts` (Phase 2B Read Watermarks) | 4/4 | **PASS** |
| 5 | `src/test/messaging.requests-policy.spec.ts` (Phase 2B Requests & Security) | 3/3 | **PASS** |
| 6 | `src/test/messaging.reliability-security.spec.ts` (Phase 2B ACID/R-13/R-15/Notif) | 5/5 | **PASS** |
| 7 | `src/test/r4b.social-hub.spec.ts` (PD-05 adapted + Stories/Saved/Events) | 4/4 | **PASS** |
| 8 | `src/test/p2.realtime-gateway.spec.ts` (PD-05 adapted + Realtime Auth/DM) | 6/6 | **PASS** |
| 9 | `src/test/p4.recovery-scalability.spec.ts` (PD-05 adapted + Recovery/PgNotify) | 7/7 | **PASS** |
| 10 | `src/test/p3.social-realtime.spec.ts` | 8/8 | **PASS** |
| 11 | `src/test/r1.integration.security.spec.ts` (Auth rate limits untouched!) | 9/9 | **PASS** |
| 12 | `src/test/r2.social-graph.rebac.spec.ts` | 7/7 | **PASS** |
| 13 | `src/test/r3.content.media.feed.spec.ts` | 6/6 | **PASS** |
| 14 | `src/test/r4.communities.search.notif.spec.ts` | 5/5 | **PASS** |
| 15 | `src/test/r5.reels.spec.ts` | 3/3 | **PASS** |
| 16 | `src/test/p0a.refresh-security.spec.ts` | 4/4 | **PASS** |
| 17 | `src/test/p0b.notifications-privacy.spec.ts` | 3/3 | **PASS** |
| 18 | `src/test/p0c.shared-context-auth.spec.ts` | 4/4 | **PASS** |
| 19 | `src/test/p0d.transactions-media-streaming.spec.ts` | 5/5 | **PASS** |
| 20 | `src/test/db.constraints.spec.ts` | 3/3 | **PASS** |
| 21 | `src/test/unit.kernel.spec.ts` | 6/6 | **PASS** |

### 9.3 Git & Persistent Database Integrity Verification
- `git branch --show-current`: `feat/messaging-p0-foundation`
- `git log -n 2 --oneline`: `49deb6d` (`117f17b` preserved; **0** implementation commits created)
- Live persistent DB `apps/api/.data/yamna-pg` vs. secure off-`htdocs` backup `C:\Users\DigitalPoint\yamna-backups\2026-11-23-phase0a\yamna-pg`: **`live_files=1211 bak_files=1211 sha256_diffs=0`** (100% untouched).

---

## 10. Known Limitations & Scope Boundaries (Deferred by Architecture Plan)

1. **Real-Time Request & Block-Purge Events (Deferred to Phase 2C):** Per COMMAND 03 scope boundaries, `message_request.created`, `message_request.updated`, `message_request.accepted`, `message_request.rejected`, `messaging.cache_purge`, and `dm:typing` policy gating in `RealtimeGateway` were intentionally NOT added in Phase 2B. Existing `dm.created` (routed to sender+recipient when accepted, sender-only when pending) and `dm.read` remain fully operational.
2. **Frontend / Flutter Integration (Deferred to Phase 2D / Phase 3):** Zero `apps/web/src/` or Flutter changes were made; existing frontend callers continue to compile against `@yamna/shared`.
3. **Arabic Conversation Search Bounded Scan:** `GET /conversations?q=...` applies `normalizeArabic` over up to `min(limit * 10 + 50, 500)` indexed rows per cursor page to match `DiscoveryService`'s orthographic rules without schema changes. For accounts with >500 conversations, adding a stored normalized-name index or trigram search can be scheduled in a future optimization phase if needed.
4. **Legacy `direct_messages` Table Preserved:** `direct_messages` remains intact (read-only/untouched by Phase 2B services) to preserve rollback compatibility until Phase 2D cutover completes.

---

## 11. Independent Code & Security Review Findings

An independent line-by-line review of all Phase 2B services, repository SQL, schemas, controller routing, and test assertions uncovered **3 concrete improvements**, all fixed and re-verified before final test execution:

1. **TOCTOU Window Elimination Inside Write Transactions (`MessagesService`, `ConversationsService`, `MessageRequestsService`):** Initial code resolved peer visibility, bilateral blocks, friendship status, and recipient `who_can_message` only prior to `db.transaction`. Hardened all four transactional writes (`executeRaceSafeSend`, `executeMarkRead`, `executeAccept`, `executeReject`) to re-validate `resolveDirectPeer(..., tx)` (and `assertRecipientPolicyAllowsSend` on send) inside `tx`, eliminating any concurrent block/suspension/privacy-toggle TOCTOU window.
2. **Global Unread Counter Direct-Conversation Parity (`MessagingRepository.computeInboxAndRequestCounters`):** Added `JOIN conversations c ON c.id = cp.conversation_id` with `c.conversation_type = 'direct' AND c.last_message_id IS NOT NULL` to `totalUnread` aggregation so it mirrors `listParticipantConversations` and `pendingRequestsCount` identically (group-conversation ready).
3. **Post-Commit Rollback Spy Fidelity (`messaging.reliability-security.spec.ts` test #2A):** Upgraded test #2A to spy directly on `InProcessPubSubAdapter.publish` so the test asserts literally `0` post-commit pub/sub dispatches on transaction rollback (not merely wrapper invocation count).

No unresolved Critical, High, or Medium security or contract defects remain.

---

## 12. Next Phase Recommendation

- **Recommendation:** **PROCEED to Independent Review of Phase 2A + Phase 2B**, and upon sign-off advance to **Phase 2C — Real-Time Messaging Events & Gateway Hardening** (`packages/shared/src/realtime.ts`, `message_request.*`, `messaging.cache_purge` on bilateral block eviction, `dm:typing` policy gating against `MessagingPolicyService`, and `RealtimeGateway` integration tests).

---

**FINAL VERDICT:** `PHASE 2B PASSED — READY FOR INDEPENDENT REVIEW`
