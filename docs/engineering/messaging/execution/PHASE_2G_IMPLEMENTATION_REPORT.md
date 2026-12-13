# YAMNA Chat System — Phase 2G Implementation Report (`COMMAND 08`)

**Date:** 2026-11-24  
**Phase:** Phase 2G — Contacts, One-Time Location, Polls & Chat-Only Events  
**Status:** **APPROVED (LOCAL VERIFICATION COMPLETE; PG 16 & STAGING TILE SERVER REMAIN STAGING GATES)**

---

## 1. Delivered Scope & Approved Decisions Enforced

| Decision / Requirement | Enforced Implementation |
|---|---|
| **`CHAT-DEC-02` & `CHAT-PD-03` (Polls)** | `POST /conversations/:id/polls`, `GET .../polls/:pollId`, `PUT .../polls/:pollId/vote`, `POST .../polls/:pollId/close`, `GET .../polls/:pollId/voters`. Supports single-choice & multi-choice (`allowsMultiple`), creator-selectable anonymity (`isAnonymous`, default `false`), vote changing/retraction until close, `2..10` options (`<=120` chars), question `<=300` chars, expiry `<=30d`. Concurrent votes serialize under `conversations(id)` -> `polls(id) FOR UPDATE` with deterministic recomputation of `poll_options.vote_count`. Anonymous polls strictly omit voter identities from all API & WS payloads (`actorId: null`) and return `403 POLL_ANONYMOUS` on `/voters`. |
| **`CONF-02` (DB Cross-Poll Protection)** | `poll_options` declares `uq_poll_options_poll_id_id UNIQUE (poll_id, id)` and `poll_votes` enforces composite FK `fk_poll_votes_poll_option FOREIGN KEY (poll_id, option_id) REFERENCES poll_options (poll_id, id) ON DELETE CASCADE`, blocking cross-poll option injection at both service and SQL levels. |
| **`CHAT-PD-04` (Isolated Chat Events)** | `chat_events` and `chat_event_attendees` are 100% isolated from Migration `005` global `events`/`event_rsvps` tables (`POST/GET/PATCH .../events`, `POST .../cancel`, `PUT .../rsvp`). Validates UTC timestamps + strict IANA timezone identifiers via `Intl.DateTimeFormat`. |
| **`CONF-01` (Tombstone Lifecycle)** | Soft-deleting a poll or chat event parent message (`DELETE ?scope=everyone`) automatically closes the poll / cancels the chat event without physical deletion or cascading away legal-hold evidence. |
| **Contacts & One-Time Location (`CHAT-DEC-07` Option A)** | Explicit contact sharing requires `confirmedByUser: true` and accepted conversation; one-time location validates lat `[-90,90]` / lng `[-180,180]` and `source IN ('current_once','manual_pick')`; frontend `map-config.ts` implements `NEXT_PUBLIC_MAP_TILE_URL` Protomaps/PMTiles abstraction with ZERO hardcoded public OSM production tiles and ZERO `watchPosition` continuous tracking. |

---

## 2. Files Added & Updated

- **Database Migration & Rollback:**
  - `apps/api/src/db/migrations/011_messaging_polls_and_chat_events.sql`
  - `apps/api/src/db/rollbacks/011_messaging_polls_and_chat_events.rollback.sql`
- **Backend (`apps/api`):**
  - `apps/api/src/modules/messaging/interactive-messaging.service.ts` (new)
  - `apps/api/src/modules/messaging/{messaging.module.ts,messaging.schemas.ts,messaging.controller.ts}`
- **Frontend (`apps/web`):**
  - `apps/web/src/features/messaging/map-config.ts` (new — `CHAT-DEC-07` Option A)
- **Tests:**
  - `apps/api/src/test/messaging.phase2g.spec.ts`

---

## 3. Verification Evidence

| Check | Result | Notes |
|---|---|---|
| `npm run typecheck` | **PASS (exit 0)** | 0 errors across all 3 workspaces |
| `messaging.phase2g.spec.ts` | **PASS (4/4 tests)** | Migration `011` up/down + SQL composite FK `fk_poll_votes_poll_option` proof; explicit contacts + one-time location + accepted-only + zero `watchPosition`; single/multi polls + 20 concurrent vote race + cross-poll rejection + `403 POLL_ANONYMOUS` + soft-delete close; isolated chat events (`0` rows touched in global `events`) + IANA timezone validation + RSVP + cancel |
| Live Protomaps Tile Server / PG 16 | **BLOCKED (Environment)** | External staging infrastructure gate |
