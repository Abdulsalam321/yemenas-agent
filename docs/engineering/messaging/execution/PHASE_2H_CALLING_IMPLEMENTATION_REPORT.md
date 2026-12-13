# YAMNA Chat System — Phase 2H Calling Implementation Report (`COMMAND 09`)

**Date:** 2026-11-24  
**Phase:** Phase 2H — Individual 1:1 Voice & Video Calls  
**Status:** **APPROVED (LOCAL VERIFICATION COMPLETE; EXTERNAL COTURN MULTI-NETWORK NAT TRAVERSAL & PG 16 REMAIN STAGING GATES)**

---

## 1. Delivered Scope & Approved Decisions Enforced

| Decision / Requirement | Enforced Implementation |
|---|---|
| **`CHAT-DEC-05` Option A (`who_can_call`)** | Added `user_privacy_settings.who_can_call` (`'friends_only' | 'accepted_chats' | 'no_one'`, default `'friends_only'`). Enforced on every call initiation along with bilateral blocks and accepted-only 1:1 conversation checks (calls strictly rejected on pending/declined message requests; ZERO group calls, ZERO SFU, ZERO call recording). |
| **`CONF-03` (Global Single-Active-Call Mutex)** | `call_active_participants (user_id BIGINT PRIMARY KEY)` enforces at most 1 active call per user across ALL conversations at the DB level. Rows are inserted in strict `user_id ASC` order inside one transaction (deadlock-free) and atomically deleted on every terminal state (`ended`, `rejected`, `missed`, `cancelled`, `failed`, mid-call block, session revocation). |
| **`CONF-04` (Canonical Signaling Contract)** | SOLE call initiation entrypoint: `POST /api/v1/conversations/:conversationId/calls`. Socket.IO `/realtime` registers ONLY the 6 canonical client handlers (`call:ringing`, `call:accept`, `call:reject`, `call:end`, `call:signal` [`sdp_offer`/`sdp_answer`/`ice_candidate`/`ice_restart`], `call:connected`) and emits ONLY canonical server events (`call.invited`, `call.ringing`, `call.accepted`, `call.answered_elsewhere`, `call.signal`, `call.ended`). |
| **Multi-Device & Oversized SDP Security** | Accepting on Device 1 binds `callee_session_id` and emits `call.answered_elsewhere` strictly to Device 2+ (filtered away from accepting session). Signaling payloads `<= 6,000 B` relay inline strictly to `session:{targetSessionId}`; payloads `6,001..32,768 B` persist to `call_signal_payloads` (60s TTL) and relay a pointer fetched via `GET /api/v1/calls/:callId/signals/:signalId` (enforcing exact bound session ownership — `403 CALL_SESSION_MISMATCH` for unbound devices); payloads `> 32,768 B` are rejected. |
| **Ephemeral Coturn Credentials & Relay Policy** | `POST /api/v1/calls/ice-servers` generates short-lived (`600s`) RFC 8489 / Coturn REST HMAC-SHA1 credentials (`username = "<expiry>:<userId>"`). `turnSharedSecret` is strictly server-side (and production startup aborts with `FATAL` if default dev secret is used). |
| **`CHAT-DEC-08` (Isolated Call Rate Limits)** | Uses `messaging_rate_limits` (`call:invite_min:` `5/60s`, `call:invite_hr:` `30/3600s`) — physically isolated from `auth_rate_limits`. |
| **Lifecycle Teardown** | 45-second ring timeout sweeper (`sweepExpiredRingingCalls` using `FOR UPDATE SKIP LOCKED`), atomic mid-call bilateral block teardown inside `SocialGraphService.block()`, and session-revocation teardown in `RealtimeGateway`. |

---

## 2. Files Added & Updated

- **Database Migration & Rollback:**
  - `apps/api/src/db/migrations/012_calling_one_to_one_and_privacy.sql`
  - `apps/api/src/db/rollbacks/012_calling_one_to_one_and_privacy.rollback.sql`
- **Calling Module (`apps/api/src/modules/calling/`):**
  - `calling.service.ts` (new), `calling.controller.ts` (new)
- **Integration Updates:**
  - `apps/api/src/kernel/rate-limit.service.ts` (`call:(invite_min|invite_hr):` prefix allowlist)
  - `apps/api/src/modules/authorization/rebac.service.ts`, `apps/api/src/modules/social/{social.schemas.ts,social-graph.service.ts}` (`whoCanCall` + atomic mid-call block teardown)
  - `apps/api/src/modules/realtime/realtime.gateway.ts` (6 canonical `CONF-04` handlers + `call.answered_elsewhere` session filtering + revoked-session call teardown)
  - `apps/api/src/app.module.ts`
- **Tests:**
  - `apps/api/src/test/calling.phase2h.spec.ts`

---

## 3. Verification Evidence

| Check | Result | Notes |
|---|---|---|
| `npm run typecheck` | **PASS (exit 0)** | 0 errors across all 3 workspaces |
| `calling.phase2h.spec.ts` | **PASS (4/4 tests)** | Migration `012` up/down; ephemeral TURN HMAC-SHA1 + `who_can_call` matrix + ring timeout sweep; cross-conversation `CALLEE_BUSY`/`CALL_ALREADY_IN_PROGRESS` (`CONF-03`) + multi-device `call.answered_elsewhere` + unbound session hijack rejection + inline & oversized 8 KB SDP pointer-fetch + 32 KB limit + mid-call block teardown; `5/60s` call rate limit `429` |
| `p2.realtime-gateway.spec.ts` | **PASS (6/6 tests)** | `DM_LATENCY p95 = 62.3ms`, `EVICTION singleLogout = 18.6ms` |
| Two-Network Real Coturn NAT/TURN Audio-Video Media Relay | **BLOCKED (Environment)** | External Coturn server & dual-network mobile/desktop browsers unavailable locally; carried forward to staging release gate |
