# YAMNA Chat System — Phase 2E Implementation Report (`COMMAND 06`)

**Date:** 2026-11-24  
**Phase:** Phase 2E — Rich Core Messaging, Moderation Reports, Legal Hold & Symmetric Privacy  
**Status:** **APPROVED (LOCAL VERIFICATION COMPLETE; PG 16 CI/STAGING REMAINS STAGING GATE)**

---

## 1. Delivered Scope & Approved Decisions Enforced

| Decision / Requirement | Enforced Implementation |
|---|---|
| **`CHAT-DEC-01` Option C** | `messages.encryption_scheme = 'transport_at_rest_v1'` boundary established (no E2EE in initial phases). |
| **`CHAT-DEC-03` Option A** | 15-minute message edit window (`MESSAGE_EDIT_WINDOW_MS`) matching `BR-MSG-03` 15-minute delete-for-everyone; append-only `message_edits` revisions; soft-delete tombstone (`deletedForEveryone: true`, `bodyText: null`) — NEVER physical `DELETE`. |
| **`CHAT-DEC-04` Option A** | Dedicated `message_reactions` table with `PRIMARY KEY (message_id, user_id)` (1 active Unicode emoji per user per message); strict `isValidSingleEmoji` (`<= 32 UTF-8 bytes`, rejects ASCII/HTML/whitespace/multi-emoji). |
| **`CHAT-DEC-09` Option A** | Symmetric privacy on `user_privacy_settings`: `who_can_see_last_seen` (`'friends' | 'nobody'`, default `'nobody'`) and `send_read_receipts` (default `TRUE`, enforced symmetrically in `GET /messages` and `dm.read`). `users.last_seen_at` persisted ONLY on confirmed final-socket offline in `RealtimeGateway.notifyPresenceChange`. |
| **`BR-MSG-03` / `CONF-01`** | Atomic `POST /conversations/:id/messages/:msgId/report` freezes `evidence_snapshot_json` (including edit history) + sets `has_legal_hold = TRUE`; `message_reports.message_id` uses `ON DELETE RESTRICT`; subsequent delete-for-everyone shows tombstone to participants while retaining sealed evidence for RBAC moderators (`GET /moderation/message-reports`). |
| **Forwarding Zero-Leak** | `POST /conversations/:id/messages/:msgId/forward` supports 1–5 targets, enforces target policy/block rules per recipient, records `message_forwards.forward_depth`, and omits original-sender IDs and source conversation IDs from all DTOs. |
| **Pins Cap Concurrency** | `POST /conversations/:id/messages/:msgId/pin` serializes under `conversations(id) FOR UPDATE` (canonical lock order) guaranteeing strict cap `<= 5` (`409 PIN_LIMIT_EXCEEDED`). |
| **Arabic Search & Prefs** | `GET /conversations/:id/messages/search` uses `normalizeArabic()` (`body_normalized_ar`), excluding deleted-for-self and deleted-for-everyone rows; `PATCH /conversations/:id/preferences` updates per-user `archived_at`, `muted_until`, `pinned_at` and broadcasts `conversation.updated` strictly to actor's own devices. |

---

## 2. Files Added & Updated

- **Database Migration & Rollback:**
  - `apps/api/src/db/migrations/009_messaging_rich_core_and_moderation.sql`
  - `apps/api/src/db/rollbacks/009_messaging_rich_core_and_moderation.rollback.sql`
- **Shared Realtime Contract:**
  - `packages/shared/src/realtime.ts` (`DM_UPDATED`, `DM_DELETED`, `DM_REACTION_UPDATED`, `DM_PINNED`, `CONVERSATION_UPDATED`)
- **Backend (`apps/api`):**
  - `apps/api/src/modules/messaging/rich-messaging.service.ts` (new)
  - `apps/api/src/modules/messaging/{messaging.controller.ts,messaging.module.ts,messaging.types.ts,messaging.schemas.ts,messaging.repository.ts,messaging-policy.service.ts,messaging-events.service.ts,messages.service.ts,conversations.service.ts}`
  - `apps/api/src/modules/authorization/rebac.service.ts`
  - `apps/api/src/modules/social/{social.schemas.ts,social-graph.service.ts}`
  - `apps/api/src/modules/realtime/realtime.gateway.ts`
- **Frontend (`apps/web`):**
  - `apps/web/src/features/messaging/components/EmojiPickerPopover.tsx` (zero-CDN RTL/LTR keyboard-accessible Unicode emoji picker)
  - `apps/web/src/lib/realtime-client.ts` (live cache handlers for `dm.updated`, `dm.deleted`, `dm.reaction_updated`, `dm.pinned`, `conversation.updated`)
- **Tests:**
  - `apps/api/src/test/messaging.phase2e.spec.ts`

---

## 3. Verification Evidence

| Check | Result | Notes |
|---|---|---|
| `npm run typecheck` (`@yamna/shared`, `@yamna/api`, `@yamna/web`) | **PASS (exit 0)** | 0 TypeScript errors |
| `messaging.phase2e.spec.ts` | **PASS (6/6 tests)** | Migration `009` up + rollback + re-apply; emoji validator; replies/edit/delete; reactions/concurrent pin cap 5/forwarding/Arabic search/prefs; report + legal hold + RBAC moderator check (`MODERATOR`); symmetric read receipts & privacy |
| `r2.social-graph.rebac.spec.ts` | **PASS** | No regression on `GET/PATCH /privacy` or social graph |
| `messaging.migration.spec.ts` | **PASS** | `rev01LiveInboxPage` = 92 buffers / 0 Sort; combined = 230 buffers |
| Web unit test suites (`apps/web/tests/*.test.ts`) | **PASS (8/8 suites)** | Zero static-assertion or runtime regressions |
| Live PostgreSQL 16 TCP Server Verification | **BLOCKED (Environment)** | `TEST_POSTGRES_URL` unset; carried forward to CI/Staging gate |

---

## 4. Defect Caught & Fixed During Verification

- Test #5 caught a case mismatch between seeded RBAC role codes in `001_r1_identity_rbac_audit.sql` (`'MODERATOR'`, `'ADMIN'`, `'SUPER_ADMIN'`) and lowercase strings in `RichMessagingService.listMessageReportsForModerator`. Fixed with case-insensitive role matching plus `moderation:reports:read` permission verification; re-run passed 6/6.
