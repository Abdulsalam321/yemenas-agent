# YAMNA Chat System — Architectural & Product Decision Register

**Document:** `docs/engineering/messaging/YAMNA_CHAT_DECISION_REGISTER.md`  
**Parent Entry Point:** [`YAMNA_CHAT_SYSTEM_MASTER_SPEC.md`](./YAMNA_CHAT_SYSTEM_MASTER_SPEC.md)  
**Cross-References:** [`06_ARCHITECTURE_DECISIONS.md`](./06_ARCHITECTURE_DECISIONS.md) | [`PHASE_2A_2B_INDEPENDENT_REVIEW.md`](./PHASE_2A_2B_INDEPENDENT_REVIEW.md) | [`YAMNA_CHAT_SECURITY_AND_PRIVACY.md`](./YAMNA_CHAT_SECURITY_AND_PRIVACY.md) | [`YAMNA_CHAT_TECHNOLOGY_AND_COST_MATRIX.md`](./YAMNA_CHAT_TECHNOLOGY_AND_COST_MATRIX.md) | [`YAMNA_CHAT_IMPLEMENTATION_ROADMAP.md`](./YAMNA_CHAT_IMPLEMENTATION_ROADMAP.md)  
**Mode:** Specification & Audit Only (Zero Code, Migration, Package, or Infrastructure Changes)  
**Date:** `2026-11-23`

---

## 1. Governance & Classification Definitions

Every technical, security, infrastructure, and product decision in the YAMNA Chat System is tracked in this register under **exactly one** of the six mandatory classifications:

| Classification | Strict Meaning | Implementation Authority |
| :--- | :--- | :--- |
| **`APPROVED`** | Explicitly confirmed by the Product Owner / User (`PD-01`–`PD-05`, `CHAT-PD-01`–`CHAT-PD-04`). Must not be reopened unless a genuine technical conflict is proven. | Binding — do not re-ask user. |
| **`EXISTING`** | Verified directly in repository source code, migrations, `package.json`, or approved baseline ADRs (`ADR-001`–`ADR-010`). | Binding baseline — do not replace without formal ADR & evidence. |
| **`RECOMMENDED`** | Principal engineering recommendation aligned with YAMNA constraints, pending formal phase approval. | Not yet approved — treat as proposal until sign-off. |
| **`PENDING USER DECISION`** | Product, legal, cost, or UX trade-off that **cannot** be silently assumed by engineering. Requires explicit user approval before implementation of the dependent phase. | Hard gate before coding the dependent phase. |
| **`DEFERRED`** | Intentionally excluded from the initial / current release scope to control complexity, cost, and risk. | Out of scope unless explicitly re-scoped. |
| **`BLOCKED`** | Cannot be finalized due to missing external/repository information or unmet prerequisite gate. | Cannot proceed until blocker is resolved. |

---

## 2. Preserved Approved Product Decisions (`APPROVED`)

These decisions are **already approved**. Engineering agents must enforce them verbatim and must **never** re-ask the user to confirm them.

| ID | Classification | Title | Authoritative Decision | Source Authority |
| :--- | :---: | :--- | :--- | :--- |
| **`PD-01`** | `APPROVED` | Account Anonymization Policy (`anonymizeAccount`) | **Option A:** Retain historical conversation rows as read-only `"مستخدم محذوف"` (no avatar, no profile link, excluded from search, no new sends). **Option C** (hard delete) is explicitly unsupported in the standard path (conflicts with `BR-MOD-07` & `BR-MSG-03`). *(Note: Runtime gap `REV-02` exists in current Phase 2B code and must be fixed before Phase 2C.)* | [`06_ARCHITECTURE_DECISIONS.md` §3](./06_ARCHITECTURE_DECISIONS.md#L184) |
| **`PD-02`** | `APPROVED` | Message Request Caps | Maximum **3 messages** in a pending message request before recipient acceptance (`403 MESSAGE_REQUEST_PENDING_LIMIT`) + maximum **10 new message-request recipients per 24 hours** (`429 MESSAGE_REQUEST_DAILY_LIMIT`). | [`06_ARCHITECTURE_DECISIONS.md` §3](./06_ARCHITECTURE_DECISIONS.md#L185) |
| **`PD-03`** | `APPROVED` | Notification Content Privacy | **Zero message body text or preview** in `notifications.payload_json` or push notification payloads by default; independent `'messages'` notification category and `messages_push` preference. | [`06_ARCHITECTURE_DECISIONS.md` §3](./06_ARCHITECTURE_DECISIONS.md#L186) |
| **`PD-04`** | `APPROVED` | Historical Conversations Under `friends_only` | **Option A:** When recipient sets `who_can_message = 'friends_only'` or unfriends, existing conversations become read-only (`canSend: false`, `sendBlockedReason: 'MESSAGING_FRIENDS_ONLY'`, `POST /messages` → `403`, `dm:typing` blocked), while `GET` history and explicit `POST /read` remain permitted. | [`06_ARCHITECTURE_DECISIONS.md` §3](./06_ARCHITECTURE_DECISIONS.md#L187) |
| **`PD-05`** | `APPROVED` | Legacy Test Adaptation | Adapt legacy `r4b`, `p2`, `p4` test suites to explicit `POST /read` and enforced `message_requests` without weakening unrelated assertions. | [`06_ARCHITECTURE_DECISIONS.md` §3](./06_ARCHITECTURE_DECISIONS.md#L188) |
| **`CHAT-PD-01`** | `APPROVED` | Individual Voice & Video Calls | Support **1:1 individual voice calls** and **1:1 individual video calls**. **No group calls** in the initial release. | Master Spec Command §3 |
| **`CHAT-PD-02`** | `APPROVED` | One-Time Location Sharing | Support **one-time sharing of current location** and **manual map location selection**. **No live or continuous location tracking/sharing.** | Master Spec Command §3 |
| **`CHAT-PD-03`** | `APPROVED` | Chat Polls | Support **both single-choice and multiple-choice** voting modes inside conversations. | Master Spec Command §3 |
| **`CHAT-PD-04`** | `APPROVED` | Chat-Only Events | Events created and shared inside conversations are **strictly scoped to their originating conversation**. **No automatic publication** to the platform-wide Events system (`events` / `event_rsvps`) and **no global event discovery**. | Master Spec Command §3 |

---

## 3. Verified Existing Architectural Baseline Decisions (`EXISTING`)

| ID | Classification | Decision | Verified Repository Evidence |
| :--- | :---: | :--- | :--- |
| **`BASE-01`** | `EXISTING` | npm Workspaces Modular Monolith (`@yamna/shared`, `@yamna/api`, `@yamna/web`) | [`package.json:6-9`](../../../package.json#L6-L9) |
| **`BASE-02`** | `EXISTING` | Backend: NestJS `^10.4.7`, Express `^4.21.1`, TypeScript `^5.6.3`, Zod `^3.23.8`, Helmet `^7.1.0`, Argon2id (`@node-rs/argon2 ^2.0.2`), JWT (`jsonwebtoken ^9.0.2`) | [`apps/api/package.json:17-34`](../../../apps/api/package.json#L17-L34) |
| **`BASE-03`** | `EXISTING` | Frontend: Next.js `14.2.35`, React `^18.3.1`, TanStack Query `^5.62.7`, Socket.IO Client `^4.8.1`, Custom RTL/LTR CSS (`globals.css`), Zero Tailwind/CSS-in-JS | [`apps/web/package.json:11-17`](../../../apps/web/package.json#L11-L17) |
| **`BASE-04`** | `EXISTING` | Database: PostgreSQL via `pg ^8.13.1` (`DATABASE_DRIVER=pg`) + embedded PGlite `^0.2.15` for local dev/test (`DATABASE_DRIVER=pglite`) | [`apps/api/src/kernel/config.ts:5,43-47`](../../../apps/api/src/kernel/config.ts#L5) |
| **`BASE-05`** | `EXISTING` | Realtime: Socket.IO `^4.8.1` (`/realtime` namespace), `DomainEventBus.publishAfterCommit(tx)`, `InProcessPubSubAdapter` (dev/single-node) + `PgListenNotifyAdapter` (`REALTIME_PUBSUB=pg_notify`, `7,500`-byte cap, zero Redis) | [`realtime.gateway.ts:90-92`](../../../apps/api/src/modules/realtime/realtime.gateway.ts#L90-L92), [`pg-listen-notify.adapter.ts:20`](../../../apps/api/src/modules/realtime/pg-listen-notify.adapter.ts#L20) |
| **`BASE-06`** | `EXISTING` | Auth & ReBAC: `SessionAuthenticatorService`, `AuthGuard`, `AuthorizationService`, `RebacService` (bilateral blocks returning uniform `404`), `PresenceRegistryService` (opt-in `show_online_presence = FALSE` schema default, 30s zero-DB heartbeat, 20s offline grace) | [`rebac.service.ts`](../../../apps/api/src/modules/authorization/rebac.service.ts), [`presence-registry.service.ts:3-4`](../../../apps/api/src/modules/realtime/presence-registry.service.ts#L3-L4) |
| **`BASE-07`** | `EXISTING` | Normalized Messaging Foundation (`ADR-001`–`ADR-010`): Migration `008` (5 tables + `messages_push` + 7 indexes), rollback quarantine, `MessagingModule` (11 files), explicit `POST /read` (incoming-only), explicit request acceptance only (`R-12`), 6-step concurrency-safe idempotency (`R-13`), isolated `messaging_rate_limits` (`R-15`), zero Redis, zero Outbox Worker | [`008_messaging_normalized_schema.sql`](../../../apps/api/src/db/migrations/008_messaging_normalized_schema.sql), [`messaging.module.ts`](../../../apps/api/src/modules/messaging/messaging.module.ts) |
| **`BASE-08`** | `EXISTING` | Media Pipeline Boundary: `StorageAdapter` (`LocalDiskStorageAdapter` in dev), magic-byte detection (`media.binary.ts`), pure-TS EXIF stripping, server-side MP4/WebM duration parsing, RFC 9110 `206` streaming, short-lived HMAC stream tickets (`300s` TTL) | [`media.service.ts`](../../../apps/api/src/modules/media/media.service.ts), [`storage.adapter.ts`](../../../apps/api/src/modules/media/storage.adapter.ts) |
| **`BASE-09`** | `EXISTING` | YAMNA Visual Identity: Burgundy `#B20D3A`, Arabic RTL primary + English LTR, Dark Mode, **Reels navigation red highlight intentionally preserved** (never treat as UI defect) | [`globals.css`](../../../apps/web/src/app/globals.css), [`06_ARCHITECTURE_DECISIONS.md` ADR-010](./06_ARCHITECTURE_DECISIONS.md#L174) |

---

## 4. Engineering Recommendations (`RECOMMENDED`)

These architectural recommendations are grounded in repository evidence and do not conflict with approved product decisions, but remain **recommendations** until explicitly approved for their implementation phase.

| ID | Classification | Topic | Recommendation | Rationale |
| :--- | :---: | :--- | :--- | :--- |
| **`CHAT-REC-01`** | `RECOMMENDED` | Calling Transport Topology | **Browser WebRTC P2P (`RTCPeerConnection` + DTLS-SRTP) + Existing Socket.IO `/realtime` Signaling + PostgreSQL Call State + Self-Hosted Coturn (STUN/TURN)** | Satisfies `CHAT-PD-01` (1:1 calls) with zero paid CPaaS lock-in, zero SFU overhead, zero Redis, and deterministic cross-replica state via existing PostgreSQL + `PgListenNotifyAdapter`. |
| **`CHAT-REC-02`** | `RECOMMENDED` | Media Storage Architecture | Keep binaries **out of PostgreSQL**; extend existing `StorageAdapter` with an **S3-compatible Object Storage Adapter** (Cloudflare R2, AWS S3, Backblaze B2, or self-hosted MinIO) for production while keeping `LocalDiskStorageAdapter` for local dev. Replace `FileInterceptor` 50 MB RAM buffering with streaming temp-disk or presigned direct uploads. | Prevents Node.js OOM under concurrent uploads and DB bloat/backup degradation while reusing `StorageAdapter` cleanly. |
| **`CHAT-REC-03`** | `RECOMMENDED` | Schema Reuse & Anti-Duplication | Reuse and extend `conversations`, `conversation_participants`, `messages`, `message_deletions`, `messaging_rate_limits`, `media_assets`, `user_sessions`, and `device_tokens`. Introduce new tables **only** for genuinely distinct sub-domains (`message_attachments`, `media_upload_sessions`, `message_reactions`, `message_edits`, `message_forwards`, `conversation_pinned_messages`, `polls`, `poll_options`, `poll_votes`, `chat_events`, `chat_event_attendees`, `calls`, `call_active_participants`, `call_events`, `message_reports`, plus Phase 2I `data_export_jobs`). | Zero duplication of existing entities while maintaining strict isolation from platform `events` (`CHAT-PD-04`), cross-conversation call concurrency (`CONF-03`), and proper FK semantics for chat reactions/reports (`CONF-01`). |
| **`CHAT-REC-04`** | `RECOMMENDED` | Dedicated Chat Reactions Table | Create `message_reactions` rather than overloading `reactions` (`003:129-141`). | `reactions` is polymorphic with no FK cascade and restricted to 6 fixed social enums (`like..angry`); chat reactions require arbitrary Unicode emojis and `ON DELETE CASCADE` on `messages(id)`. |
| **`CHAT-REC-05`** | `RECOMMENDED` | Redis & Outbox Deferral | **Do NOT add Redis or a Persistent Outbox Worker** in Phases 2C–2H. Continue using PostgreSQL + `PgListenNotifyAdapter` (`pg_notify`) + `messaging_rate_limits` + `?sinceId=` forward recovery (with explicit `CONF-09` post-commit crash-window honesty). | Keeps single-database operational footprint and matches `ADR-006`. Define explicit empirical trigger thresholds (e.g., >5,000 concurrent WS connections across >4 API replicas or mandatory crash-proof FCM/VoIP push SLA) to justify adding Redis/Outbox in a future ADR. |
| **`CHAT-REC-06`** | `RECOMMENDED` | SDP Payload Size Guard for `PgListenNotifyAdapter` | Enforce a hard **`32,768`-byte** incoming SDP cap and a strict **`6,000`-byte** UTF-8 ceiling on inline WebRTC SDP payloads broadcast over `pg_notify` (`PG_NOTIFY_MAX_BYTES = 7,500`); if an SDP is `6,001..32,768` bytes, store transiently in `call_events.payload_json` (scrubbed on call end) and emit a compact pointer envelope (`call.signal { callId, seq, kind, signalId, fetchRequired: true }`) strictly to `session:{targetSessionId}` for instant REST retrieval (`GET /calls/:callId/signals/:signalId`, `CONF-04`). | Prevents PostgreSQL 8 KB `NOTIFY` failure or payload compaction corruption during multi-codec WebRTC handshakes and eliminates cross-session SDP leakage. |
| **`CHAT-REC-07`** | `RECOMMENDED` | Emoji Picker Stack | Use Unicode Standard Emoji 15.1 native OS rendering + lightweight open-source metadata (`emojibase-data` MIT, lazy-loaded JSON chunk) inside a custom RTL/keyboard-accessible YAMNA picker component rather than heavy third-party React wrapper bundles. | Zero runtime CDN dependency, full Arabic + English keyword search, WCAG keyboard support, minimal bundle size, zero vendor lock-in. |
| **`CHAT-REC-08`** | `RECOMMENDED` | Phase 2A/2B Remediation Gate (`Gate 2AB-Close`) | Remediate `REV-01` (inbox `UNION ALL` query plan fix to return `<150` buffers with zero `Sort`), `REV-02` (`PD-01` Option A `deleted_anonymized` read-only view + nulling `avatar_media_id`/`cover_media_id`), `REV-03` (missing account-state & `23505` savepoint tests), and `REV-04`–`REV-08` **before** approving Phase 2C/2E+ implementation. | Preserves review integrity per `PHASE_2A_2B_INDEPENDENT_REVIEW.md` verdict (`CONDITIONALLY APPROVED`). |

---

## 5. Product Decisions Approved Under `COMMAND 02` (`APPROVED — DELEGATED 2026-11-23`)

> **Governance Audit Record (`COMMAND 02` Closure):** All 12 decisions below (`CHAT-DEC-01` through `CHAT-DEC-12`) were presented in [`YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md`](./YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md). On `2026-11-23T23:46:22+03:00`, the Product Owner explicitly delegated selection verbatim: **`"كخبير عالمي قم باتخاذ القرارت المناسبه"`**. The authoritative selected options are recorded in §5.1 below (and verbatim in the Approval Pack §4), unblocking **`Gate 2AB-Close` (`COMMAND 03`)** via `CHAT-DEC-08 Option A`. The Product Owner retains full right to override any decision prior to implementation of its dependent phase.

---

### `CHAT-DEC-01` — Encryption Strategy (Critical Architecture Decision)
- **Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See §5.1 & `YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md` §4 for exact approved option)*
- **Context:** YAMNA currently uses TLS in transit (production) and plaintext `body_text` in PostgreSQL (`messages` table), enabling server-side search, moderation (`BR-MOD-02`–`BR-MOD-07`), multi-device history sync via REST `?sinceId=`/`?beforeId=`, and server-side media EXIF stripping/thumbnails. True End-to-End Encryption (E2EE) fundamentally alters search, moderation, multi-device sync, backup/recovery, and media processing (full 10-dimension analysis in [`YAMNA_CHAT_SECURITY_AND_PRIVACY.md` §3](./YAMNA_CHAT_SECURITY_AND_PRIVACY.md#3-critical-encryption-decision-options-a-vs-b-vs-c)).
- **Available Options:**
  - **Option A:** TLS 1.3 in transit + storage/DB encryption at rest + strict ReBAC/app authorization, with server-side plaintext processing (no E2EE).
  - **Option B:** Mandatory Signal-style End-to-End Encryption (X3DH + Double Ratchet + per-device identity keys) for all private 1:1 conversations from initial release.
  - **Option C (Staged Strategy):** Ship initial phases (`2C`–`2H`) under hardened **Option A** (TLS 1.3, disk/DB encryption at rest, zero-preview notifications `PD-03`, strict ReBAC, media EXIF stripping), while keeping a versioned `encryption_scheme` extension boundary (`'transport_at_rest_v1'` vs future `'e2ee_v1'`) to optionally introduce opt-in E2EE "Secret Chats" in a dedicated future security phase once full key management, device verification, recovery, and reporting UX are formally audited.
- **Technical Consequences:** Option A/C preserves full server-side Arabic message search, seamless instant multi-device history sync, server-side thumbnail/malware scanning, and compatibility with existing `messages` rows. Option B breaks server-side search, server-side malware scanning/thumbnailing, and requires complex client-side IndexedDB key storage, device linking QR flows, and encrypted key backup.
- **Security Consequences:** Option A/C protects against network eavesdropping and unauthorized external access, but a fully compromised database/server administrator can read stored messages (server is trusted). Option B eliminates server readability of message contents, but raises severe risks of permanent user data loss if keys are lost, and weakens automated abuse/malware detection (relying solely on client-side reported decryption proofs).
- **Cost Consequences:** Option A/C adds minimal engineering/maintenance cost. Option B adds multi-month cryptographic engineering, mandatory external cryptographic audit costs, and client key-recovery support overhead.
- **Recommended Option:** **Option C** (Staged Strategy: Hardened Option A for Phases 2C–2H, with explicit non-E2EE transparency and clean future opt-in E2EE boundary).
- **Exact Question Requiring User Approval:**  
  > *"Do you approve **Option C** (hardened TLS + encryption at rest for Phases 2C–2H, with explicit non-E2EE disclosure and a clean schema boundary for future opt-in E2EE), or do you require **Option A** (never E2EE) or **Option B** (mandatory E2EE before launching rich chat features, accepting loss of server-side search, server-side media scanning, and multi-month crypto/audit delay)?"*

---

### `CHAT-DEC-02` — Poll Governance Rules (Anonymity, Vote Changes, Visibility & Limits)
- **Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See §5.1 & `YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md` §4 for exact approved option)*
- **Context:** `CHAT-PD-03` approves both single-choice and multiple-choice polls, but does not define four product behaviors: (1) anonymous vs non-anonymous voting, (2) whether voters can change/retract votes before poll close, (3) whether results are visible before voting, and (4) option count/length caps.
- **Available Options:**
  - **Anonymity:** (a) Creator chooses anonymous or public voters per poll (default non-anonymous); (b) Always non-anonymous; (c) Always anonymous.
  - **Vote Modification:** (a) Allowed until poll closes/expires (creator may optionally lock); (b) Immutable once cast.
  - **Results Visibility:** (a) Always visible live (counts + percentages); (b) Visible only after user votes or poll closes.
  - **Option Bounds:** (a) Min `2`, Max `10` options, `120` chars per option, `300` chars question, optional expiry up to `30` days; (b) Min `2`, Max `6` options.
- **Technical Consequences:** Creator-selectable anonymity + mutable votes require transactional vote upsert/replacement under row lock (`SELECT ... FOR UPDATE` on `polls`) and conditional voter-list projection in API responses.
- **Security Consequences:** Anonymous polls must strictly omit voter `user_id` lists from all API responses and WebSocket envelopes (never merely hide in UI).
- **Cost Consequences:** Negligible DB storage/CPU overhead regardless of choice.
- **Recommended Option:** Creator-selectable anonymity (default non-anonymous), vote changes allowed until poll closes, live counts visible immediately, bounds `2–10` options (`120` chars each), question `<= 300` chars, optional expiry `1 hour – 30 days`.
- **Exact Question Requiring User Approval:**  
  > *"For Chat Polls (`CHAT-PD-03`), do you approve: (1) creator-selectable anonymous vs public voting (default public), (2) allowing vote changes until the poll closes, (3) showing live vote totals immediately, and (4) `2–10` options with optional expiry up to 30 days?"*

---

### `CHAT-DEC-03` — Message Edit Window & Delete-for-Everyone Policy Alignment
- **Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See §5.1 & `YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md` §4 for exact approved option)*
- **Context:** `BUSINESS_RULES.md` (`BR-MSG-03`, line 158) specifies **15 minutes** for Delete-for-Everyone (with legal-hold preservation when an open moderation report exists), but does not specify a time limit for **Edit Message** or whether edit history is visible to the peer or moderators only.
- **Available Options:**
  - **Edit Window:** (a) `15 minutes` (aligned with `BR-MSG-03` delete window); (b) `48 hours`; (c) Unlimited.
  - **Edit History Visibility:** (a) `"تم التعديل / Edited"` indicator shown to participants; prior revisions stored in `message_edits` accessible to moderators only on reported messages; (b) Participants can also view edit history (similar to Posts `post_revisions`).
  - **Delete-for-Everyone Tombstone:** (a) Replace bubble with `"تم حذف هذه الرسالة"` placeholder preserving timeline continuity; (b) Completely disappear from peer's UI.
- **Technical Consequences:** `15 minutes` edit window aligns cleanly with `BR-MSG-03` and bounds `message_edits` storage growth; tombstone placeholder keeps pagination & reply-quote references deterministic.
- **Security Consequences:** Retaining `message_edits` and soft-deleted `body_text` under legal hold prevents harassers from sending abuse and erasing evidence before a user files a report.
- **Cost Consequences:** Minimal storage overhead; purge non-reported `message_edits` after retention window (see `CHAT-DEC-10`).
- **Recommended Option:** **15-minute edit window** (matching `BR-MSG-03` 15-minute delete-for-everyone window), `"Edited"` badge with moderator-only `message_edits` history, and `"This message was deleted"` tombstone placeholder.
- **Exact Question Requiring User Approval:**  
  > *"Do you approve a **15-minute** message edit window (matching `BR-MSG-03`'s 15-minute delete-for-everyone rule), storing edit revisions for moderation only (not public peer history), and showing a `'This message was deleted'` placeholder on delete-for-everyone?"*

---

### `CHAT-DEC-04` — Message Reactions Policy
- **Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See §5.1 & `YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md` §4 for exact approved option)*
- **Context:** Core messaging includes message reactions, which differ from social post reactions (`like..angry`). Product rules are needed for emoji cardinality per user and allowed emoji set.
- **Available Options:**
  - **Option A:** One active Unicode emoji reaction per user per message (selecting a new emoji replaces the previous one; clicking the same emoji toggles it off — matching Messenger/WhatsApp UX), supporting any valid single Unicode emoji grapheme.
  - **Option B:** Multiple distinct emojis per user per message (up to 5 per user — matching Slack/Discord UX).
  - **Option C:** Fixed curated set of 6–8 quick emojis only.
- **Technical Consequences:** Option A uses `UNIQUE (message_id, user_id)` with single atomic UPSERT/DELETE and tiny payload size. Option B uses `UNIQUE (message_id, user_id, emoji)` and requires per-user count caps to prevent UI spam.
- **Security Consequences:** Server must validate emoji input against a strict single-emoji grapheme / length (`<= 32` UTF-8 bytes) allowlist to block arbitrary text injection into reaction pills.
- **Cost Consequences:** Option A minimizes row growth and reaction aggregate payload size.
- **Recommended Option:** **Option A** (1 active Unicode emoji per user per message, quick bar of 6 defaults + full emoji picker).
- **Exact Question Requiring User Approval:**  
  > *"For message reactions, do you approve **Option A** (1 active Unicode emoji per user per message, switchable/toggleable, with 6 quick defaults + full emoji picker)?"*

---

### `CHAT-DEC-05` — Calling Privacy Policy (`who_can_call`)
- **Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See §5.1 & `YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md` §4 for exact approved option)*
- **Context:** `user_privacy_settings` currently governs `who_can_message` (`everyone | friends_only | message_requests`, default `'message_requests'`), but has **no calling privacy policy**. Calling is significantly more intrusive than text messaging (triggers ringtone, exposes TURN/ICE negotiation, and enables harassment if left open to strangers).
- **Available Options:**
  - **Option A:** Add `who_can_call` (`'friends_only' | 'accepted_chats' | 'no_one'`) with **default `'friends_only'`**. Non-friends in pending/declined message requests can **never** ring a user (no `'everyone'` stranger ringing).
  - **Option B:** Same 3-value enum (`'friends_only' | 'accepted_chats' | 'no_one'`), defaulting to `'accepted_chats'` (any friend OR any user with an explicitly accepted conversation can call).
  - **Option C:** Include `'everyone'` or reuse `who_can_message` without a separate setting.
- **Technical Consequences:** Adds 1 column to `user_privacy_settings` checked in `CallingPolicyService` inside `POST /api/v1/conversations/:id/calls` before emitting `call.invited` (`CONF-04`).
- **Security Consequences:** Option A (`default = friends_only`) provides strong anti-harassment and anti-TURN-abuse protection by default, preventing unsolicited ringing and IP/network probing from strangers.
- **Cost Consequences:** Restricting calls to trusted peers directly reduces unnecessary TURN bandwidth consumption from spam calls.
- **Recommended Option:** **Option A** (`who_can_call` enum `'friends_only' | 'accepted_chats' | 'no_one'`, **default `'friends_only'`**; strictly forbid calls on pending/declined requests or blocked pairs).
- **Exact Question Requiring User Approval:**  
  > *"Do you approve adding a dedicated `who_can_call` privacy setting (`friends_only | accepted_chats | no_one`) defaulting to **`friends_only`**, and strictly blocking calls inside unaccepted message requests?"*

---

### `CHAT-DEC-06` — Chat Attachment Limits (Documents, Voice Notes, `ZIP` Policy & Per-User Storage Quotas) (`CONF-06`)
- **Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See §5.1 & `YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md` §4 for exact approved option)* *(No file-size ceiling, `ZIP` allowance, or storage quota is assumed approved until explicitly selected by the user.)*
- **Context:** Existing `media_assets` (`003:17-26`) caps images at `10 MB` and videos at `50 MB / 180s` (`NFR-07`), with **no caps** defined yet for voice messages, documents, `ZIP` archives, or total per-user storage quota.
- **Quota Accounting Formula (Applies to All Options):** `used_bytes = SUM(file_size_bytes)` across the user's rows in `media_assets` where `processing_status <> 'failed' AND scan_status NOT IN ('quarantined', 'scan_failed')`. Unattached orphans (`>24h`) and deleted unheld attachments are swept out of quota automatically.
- **Available Options:**
  - **Option A (Recommended — Conservative, NO `ZIP`):** Images `<= 10 MB` (existing `NFR-07`); Videos `<= 50 MB / 180s` (existing `NFR-07`); Voice Notes `<= 10 MB / 300s` (`5 min`); Documents `<= 25 MB` strictly restricted to **`PDF`, `DOCX`, `XLSX`, `PPTX`, `TXT`, `CSV`** (**NO `ZIP`**, strictly blocking executables/scripts/HTML/SVG); Per-user active storage quota **`1 GB`** (configurable via `AppConfig`).
  - **Option B (Conservative + `ZIP` Strictly Conditional on `CHAT-DEC-12` Option A ClamAV):** Identical ceilings and `1 GB` quota as Option A, **plus** `application/zip` `<= 25 MB` (max `50` entries, max `100 MB` uncompressed expansion cap, rejecting nested executables/scripts and encrypted/password-locked archives) — **strictly permitted ONLY if `CHAT-DEC-12` Option A (mandatory production ClamAV quarantine-then-scan) is also approved and active**.
  - **Option C (Generous — Overrides Existing `NFR-07`):** Images `<= 10 MB`; Videos `<= 100 MB / 300s`; Voice Notes `<= 25 MB / 900s` (`15 min`); Documents `<= 100 MB` (same safe allowlist; `ZIP` permitted only with `CHAT-DEC-12` Option A); Per-user active storage quota **`5 GB`**.
- **Technical Consequences:** Options A and B preserve existing `NFR-07` image/video ceilings untouched, fit Yemeni mobile bandwidth conditions cleanly with chunked uploads, and keep object-storage egress predictable. Option B adds archive structural inspection (`entry count <= 50`, uncompressed cap `<= 100 MB`) plus hard dependency on `CHAT-DEC-12` Option A. Option C requires relaxing `003` `NFR-07` video constraints and larger upload/transcode worker budgets.
- **Security Consequences:** Option A minimizes archive-bomb, encrypted-payload, and nested-malware attack surface even if scanning degrades. Option B mitigates `ZIP` risk only when paired with ClamAV (`CHAT-DEC-12` Option A) and strict decompression limits; `ZIP` MUST NEVER be enabled alongside `CHAT-DEC-12` Option B (no AV engine).
- **Cost Consequences:** Object storage GB-month and egress scale linearly with per-file ceilings and per-user quotas; Options A/B keep storage/egress bounded at `1 GB`/user, while Option C expands storage exposure 5×.
- **Recommended Option:** **Option A** (Conservative ceilings, **NO `ZIP`**: Images `10 MB`, Videos `50 MB / 180s`, Voice `10 MB / 300s`, Documents `25 MB` [`PDF`, `DOCX`, `XLSX`, `PPTX`, `TXT`, `CSV` only], `1 GB` per-user quota).
- **Exact Question Requiring User Approval:**  
  > *"For chat attachments and storage quotas (`CHAT-DEC-06`), which option do you approve: **Option A (Recommended)** — Images `10 MB`, Videos `50 MB / 3 min`, Voice `10 MB / 5 min`, Documents `25 MB` (`PDF/DOCX/XLSX/PPTX/TXT/CSV` only — **NO `ZIP`**), `1 GB` per-user quota; **Option B** — Same ceilings + `ZIP <= 25 MB` (`<=50` files / `<=100 MB` uncompressed) strictly conditional on approving ClamAV (`CHAT-DEC-12` Option A); or **Option C** — Generous ceilings (`100 MB` videos/docs, `15 min` voice, `5 GB` quota, overriding `NFR-07`)?"*

---

### `CHAT-DEC-07` — Production Map Tile & Optional Reverse-Geocoding Provider (`CHAT-PD-02`)
- **Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See §5.1 & `YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md` §4 for exact approved option)*
- **Context:** Leaflet (`BSD-2-Clause`) is free open-source client software, but displaying map tiles requires a tile server. **OpenStreetMap's public tile server (`tile.openstreetmap.org`) explicitly prohibits heavy commercial/production app usage** under the OSMF Tile Usage Policy.
- **Available Options:**
  - **Option A:** Self-hosted OpenStreetMap vector/raster tile server (e.g., OpenMapTiles / Protomaps PMTiles hosted on YAMNA's own object storage + CDN) for production; optional dev-only OSM/local fallback.
  - **Option B:** Commercial hosted tile provider with free/usage-based tier (e.g., MapTiler, Stadia Maps, Mapbox, or Jawg Maps) configured via environment variable `NEXT_PUBLIC_MAP_TILE_URL` + API key.
  - **Option C:** Coordinate-only card with static deep-link to external map apps (`geo:` / OpenStreetMap / Google Maps) in initial MVP, deferring interactive embedded tile hosting until production budget is approved.
- **Technical Consequences:** Leaflet + Protomaps (PMTiles on S3/R2) needs zero running tile-database server (only static files over HTTP Range requests), whereas self-hosted raster OSM needs significant RAM/CPU/disk.
- **Security Consequences:** Third-party tile providers receive the user's IP address and viewed map tile coordinates (privacy implication — must be disclosed and proxied or self-hosted if strict location privacy is desired).
- **Cost Consequences:** Option A (PMTiles on object storage) has very low static hosting cost; Option B incurs per-tile/MAU fees above free tiers; Option C has zero tile cost.
- **Recommended Option:** **Option A (Protomaps / PMTiles on YAMNA object storage)** or **Option B (configurable commercial tile provider)** behind a clean `MapTileProvider` env abstraction; NEVER hardcode `tile.openstreetmap.org` as a production tile server.
- **Exact Question Requiring User Approval:**  
  > *"For production map previews in one-time location sharing (`CHAT-PD-02`), do you prefer **Option A** (self-hosted Protomaps/PMTiles on YAMNA object storage), **Option B** (a managed commercial tile provider), or **Option C** (external map link only until tile budget is approved)?"*

---

### `CHAT-DEC-08` — Governance Sign-Off on Messaging Burst & Hourly Rate-Limit Thresholds (`REV-04c`)
- **Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See §5.1 & `YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md` §4 for exact approved option)*
- **Context:** Independent review finding `REV-04c` (`PHASE_2A_2B_INDEPENDENT_REVIEW.md` §5.1) identified that while `10 new recipients / 24h` is formally approved in `PD-02`, the implemented `20 messages / 60s` burst cap and `300 messages / 3600s` hourly cap (`messaging.types.ts:20-23`) were engineering defaults from `02/04/06` without explicit Product Owner sign-off. Additional call-initiation rate limits (e.g., `5 call invites / 60s`, `30 / hour`) also need sign-off.
- **Available Options:**
  - **Option A:** Formally approve `20/60s` message burst, `300/3600s` hourly messages, `10/24h` new message requests (`PD-02`), plus `5/60s` & `30/3600s` call initiation limits, and make all thresholds env-configurable via `AppConfig`.
  - **Option B:** Adjust thresholds to different Product-specified numbers.
- **Technical Consequences:** Zero schema changes; minor `AppConfig` wiring.
- **Security Consequences:** Prevents spam floods, notification storms, and call-ring harassment.
- **Cost Consequences:** Directly limits abuse-driven DB writes, push dispatches, and TURN setup load.
- **Recommended Option:** **Option A** (confirm existing `20/60s` and `300/3600s` + `5/60s` & `30/3600s` call limits, configurable via `AppConfig`).
- **Exact Question Requiring User Approval:**  
  > *"Do you formally approve the rate limits (`20 msg/min`, `300 msg/hr`, `10 new requests/24h`, and `5 call invites/min`, `30 calls/hr`) as configurable `AppConfig` defaults?"*

---

### `CHAT-DEC-09` — Last-Seen & Read-Receipt Privacy Reciprocity Rules
- **Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See §5.1 & `YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md` §4 for exact approved option)*
- **Context:** Currently `show_online_presence` enforces mutual opt-in (`p3.social-realtime.spec.ts` #7), while `lastSeenAt` is emitted only as a live disconnect timestamp (not persisted in DB) and read receipts (`POST /read`) cannot be disabled by users.
- **Available Options:**
  - **Option A (Symmetric Reciprocity — WhatsApp/Signal Model):** Add `who_can_see_last_seen` (`friends | nobody`, default `'nobody'` matching privacy-first baseline) and `send_read_receipts` (`BOOLEAN DEFAULT TRUE`); disabling either symmetrically hides the peer's equivalent signal from you.
  - **Option B (Asymmetric):** Users can hide their own read receipts/last seen while still seeing others'.
- **Technical Consequences:** Adds `last_seen_at` on `users` (throttled updates on final-socket offline confirmation, NEVER on every heartbeat!) plus 2 columns on `user_privacy_settings`.
- **Security Consequences:** Privacy-first default (`who_can_see_last_seen = 'nobody'`) preserves zero unintended presence leakage and does not break existing P3 presence tests.
- **Cost Consequences:** Throttled `last_seen_at` write only on confirmed offline keeps DB write load negligible.
- **Recommended Option:** **Option A** (symmetric reciprocity for both `who_can_see_last_seen` [default `'nobody'`] and `send_read_receipts` [default `TRUE`], while keeping `show_online_presence` default `FALSE` in DB schema).
- **Exact Question Requiring User Approval:**  
  > *"Do you approve symmetric privacy controls for `who_can_see_last_seen` (default `'nobody'`) and `send_read_receipts` (default `TRUE`), where disabling them also hides the other person's corresponding status?"*

---

### `CHAT-DEC-10` — Message/Media Retention & User Data Export Policy
- **Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See §5.1 & `YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md` §4 for exact approved option)*
- **Context:** YAMNA currently has no automated message/attachment TTL purge and no self-service user data export endpoint.
- **Available Options:**
  - **Option A:** Retain active conversation messages indefinitely until deleted by user/account anonymization (`PD-01` Option A); purge orphaned unattached uploads after `24 hours`, purge non-reported `message_edits` after `90 days`, purge `call_events` diagnostics after `90 days` (keeping `calls` history summary), and provide async JSON + media-manifest self-service Data Export (rate-limited `1 / 7 days`).
  - **Option B:** Fixed retention window (e.g., auto-expire media attachments after `1 year`).
- **Technical Consequences:** Requires scheduled cleanup worker and async export job writing a temporary archive to `StorageAdapter` with short-lived download ticket.
- **Security Consequences:** Data export must exclude peer private data, declined requests from blocked users, and messages deleted-for-self; export download must re-verify live session + 2FA/password confirmation.
- **Cost Consequences:** Indefinite media retention grows object storage linearly over time; per-user quota (`CHAT-DEC-06`) caps unbounded growth.
- **Recommended Option:** **Option A** (indefinite active messages capped by per-user media quota, 24h orphan upload purge, 90d diagnostic/edit-history retention unless under moderation legal hold, plus authenticated JSON data export).
- **Exact Question Requiring User Approval:**  
  > *"Do you approve **Option A** (indefinite active message retention bounded by per-user media quotas, 24h orphan media cleanup, 90-day non-reported edit/call-event log cleanup, and authenticated self-service JSON export)?"*

---

### `CHAT-DEC-11` — Production Push Notification Providers (Offline Messages & Incoming Calls)
- **Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See §5.1 & `YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md` §4 for exact approved option)*
- **Context:** `NotificationsService.dispatchPushSideEffect()` (`notifications.service.ts:155-170`) is currently an in-memory dev stub (`dispatchedPushLog`), and `device_tokens` (`004:158-167`) only supports `provider = 'firebase'` and `device_platform IN ('android', 'web')`. Delivering offline message alerts and background incoming call rings on Web, Android, and iOS requires real push gateways.
- **Available Options:**
  - **Option A:** **Web Push (VAPID via `web-push`, MIT, free)** for browsers + **Firebase Cloud Messaging (FCM)** for Android/web-mobile + **Apple Push Notification service (APNs / PushKit VoIP)** when iOS native app ships.
  - **Option B:** Web-only VAPID push initially; defer FCM/APNs until mobile clients are built.
  - **Option C:** Managed cross-platform push aggregator (e.g., OneSignal / Pusher Beams — commercial pricing above free tier).
- **Technical Consequences:** Option A/B avoids third-party aggregator lock-in and requires extending `device_tokens` to support `'web_push'` and `'apns'` + `'ios'` and binding tokens to `user_sessions.id` for automatic logout revocation.
- **Security Consequences:** Push payloads MUST obey `PD-03` (zero message body text in push payloads; metadata only!).
- **Cost Consequences:** Web Push (VAPID) has zero provider fee; FCM core messaging is free (Google terms apply); APNs requires an Apple Developer account annual fee (`$99/yr` public Apple program fee — subject to Apple's current pricing).
- **Recommended Option:** **Option A** (VAPID Web Push for web app immediately in production + FCM/APNs adapters wired behind existing `NotificationsService` boundary when native mobile clients ship).
- **Exact Question Requiring User Approval:**  
  > *"Do you approve **Web Push (VAPID)** for production browser notifications (obeying `PD-03` zero-preview privacy) plus **FCM / APNs** adapters behind `NotificationsService` for mobile clients?"*

---

### `CHAT-DEC-12` — Malware Scanning Enforcement Mode for Chat Uploads (`CONF-05`)
- **Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See §5.1 & `YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md` §4 for exact approved option)*
- **Context:** Allowing documents (`PDF`, `DOCX`, `XLSX`, `PPTX`, `TXT`, `CSV`, and optionally `ZIP` under `CHAT-DEC-06` Option B), audio, images, and videos introduces malware distribution risk. ClamAV (`clamd`, GPL-2.0) is not installed on the local Windows dev host and adds ~1.5–2 GB RAM per production scanner container.
- **Schema & Fail-Closed State Separation (`CONF-05`):**
  - `media_assets.processing_status` (`'uploaded' | 'ready' | 'failed'`) remains strictly for media container/thumbnail processing (preserving `003` posts/reels behavior).
  - `media_assets.scan_status` (`'not_required' | 'pending' | 'scanning' | 'clean' | 'quarantined' | 'scan_failed'`) owns malware scanning exclusively, guarded by DB constraint **`CHECK (scope <> 'chat' OR scan_status <> 'not_required')`**.
  - **Fail-Closed Guarantee:** Every chat upload (`scope = 'chat'`) starts at `scan_status = 'pending'` → `'scanning'`. Attachment to a message and all downloads/stream-tickets/thumbnails require **`scan_status = 'clean'`** strictly (`pending`/`scanning` → `409 MEDIA_SCAN_PENDING`; scanner unavailable, timeout `>30s`, or runtime error → `scan_status = 'scan_failed'`, undownloadable, `409 MEDIA_SCAN_FAILED`; malware detected → `scan_status = 'quarantined'`, immediate binary deletion from `StorageAdapter`, security audit log, `422 MEDIA_QUARANTINED`).
- **Available Options:**
  - **Option A (Recommended — Fail-Closed Quarantine-Then-Scan, Production Mandatory, Dev Stub Guarded):** Upload enters `scan_status = 'pending' -> 'scanning'`; sender/recipient cannot attach or download until ClamAV `clamd` returns `CLEAN` (`scan_status = 'clean'`); scanner failure/timeout (`>30s`) fails closed to `scan_status = 'scan_failed'`; infected files transition to `scan_status = 'quarantined'` and are deleted immediately. Local dev (`NODE_ENV=development` / `test` ONLY) may use a clearly logged `NoOpDevScannerAdapter` (which transitions `pending -> scanning -> clean` unless fed an EICAR test signature); **application bootstrap MUST abort with `FATAL` in `NODE_ENV=production` if `NoOpDevScannerAdapter` is configured!**
  - **Option B (Strict Allowlist Only, No AV Engine — High Document Risk):** Rely exclusively on magic-byte + structural verification, EXIF stripping, image re-encoding, and strict document download headers (`Content-Disposition: attachment`, `nosniff`, `CSP: sandbox`) without ClamAV in v1 (**MUST NOT be combined with `ZIP` archives in `CHAT-DEC-06` Option B**).
- **Technical Consequences:** Option A requires async scan state transitions (`scan_status`) + post-commit **`media.scan_completed`** realtime event (matching `YAMNA_CHAT_API_AND_REALTIME_CONTRACTS.md` §3.3) or short status poll before attachment becomes attachable/downloadable; Option B is synchronous and simpler.
- **Security Consequences:** Option B cannot detect malicious PDF exploits or macro-laden Office documents; Option A enforces fail-closed signature scanning and blocks accidental dev-stub leaks in production.
- **Cost Consequences:** Option A requires dedicated RAM (~1.5–2 GB) on an isolated production scanner sidecar/VM for ClamAV signature databases.
- **Recommended Option:** **Option A** (fail-closed ClamAV `clamd` quarantine-then-scan mandatory in production using dedicated `scan_status`, strict `NODE_ENV=production` `FATAL` startup guard blocking `NoOpDevScannerAdapter`).
- **Exact Question Requiring User Approval:**  
  > *"Do you approve **Option A** (mandatory fail-closed ClamAV quarantine-then-scan in production via dedicated `scan_status` with a `FATAL` startup guard blocking `NoOpDevScannerAdapter` in `NODE_ENV=production`), accepting ~1.5–2 GB production RAM for `clamd`?"*

---

### 5.1 Decision-to-Phase Prerequisite Gate Matrix (`CONF-10` — Authoritative Sync with Roadmap & `COMMAND 02` Closure)

Every phase's decision prerequisites below MUST match [`YAMNA_CHAT_IMPLEMENTATION_ROADMAP.md`](./YAMNA_CHAT_IMPLEMENTATION_ROADMAP.md) 1:1. Zero phase may depend on an unlisted decision.

| Decision ID | Classification | Blocking Phase(s) (Hard Gate) | Non-Blocking Note | Approved Option (`COMMAND 02` Delegated — `2026-11-23`) |
| :--- | :---: | :--- | :--- | :--- |
| **`CHAT-DEC-01`** | `APPROVED (DELEGATED)` | **`Phase 2E`** (schema `encryption_scheme`), **`Phase 2F`** (server AV/EXIF compatibility), **`Phase 2H`** (disclosure alignment) | Does not block `Gate 2AB-Close`, `2C`, or `2D-Finish`. | **Option C** (Staged Strategy: TLS 1.3 + encryption at rest for `2C`–`2H`, transparent non-E2EE disclosure, `encryption_scheme` boundary for future audited opt-in E2EE) |
| **`CHAT-DEC-02`** | `APPROVED (DELEGATED)` | **`Phase 2G`** (Polls `polls`/`poll_options`/`poll_votes`) | — | **`1(a), 2(a), 3(a), 4(a)`** (Creator-selectable anonymity [default public], mutable until close, live totals, `2–10` options, expiry `1h–30d`) |
| **`CHAT-DEC-03`** | `APPROVED (DELEGATED)` | **`Phase 2E`** (Edit / Delete-for-Everyone) | — | **`1(a), 2(a), 3(a)`** (`15 min` edit & delete window, moderator-only `message_edits`, soft-delete tombstone preserving legal hold) |
| **`CHAT-DEC-04`** | `APPROVED (DELEGATED)` | **`Phase 2E`** (Message Reactions) | — | **Option A** (1 active Unicode emoji/user/msg, `PK(message_id, user_id)`, 6 defaults + full Unicode 15.1 picker) |
| **`CHAT-DEC-05`** | `APPROVED (DELEGATED)` | **`Phase 2H`** (1:1 Calling `who_can_call`) *(Note: `PATCH /privacy` schema in `2E` exposes `whoCanSeeLastSeen` & `sendReadReceipts`; `whoCanCall` column/field ships in `2H` Migration `012`)* | Does not block `Phase 2E`. | **Option A** (`friends_only \| accepted_chats \| no_one`, default `'friends_only'`, blocked in pending/declined requests) |
| **`CHAT-DEC-06`** | `APPROVED (DELEGATED)` | **`Phase 2F`** (Attachments, Voice Notes & Storage Quotas) | — | **Option A** (Conservative ceilings, **NO `ZIP`**: Images `10MB`, Videos `50MB/180s`, Voice `10MB/300s`, Docs `25MB` `PDF/DOCX/XLSX/PPTX/TXT/CSV`, `1 GB` quota via `AppConfig`) |
| **`CHAT-DEC-07`** | `APPROVED (DELEGATED)` | **`Phase 2G`** (One-Time Location Map Tiles) | — | **Option A** (Self-hosted Protomaps/PMTiles on YAMNA object storage + CDN behind configurable `MapTileProvider` env abstraction; never hardcode OSM public tiles) |
| **`CHAT-DEC-08`** | `APPROVED (DELEGATED)` | **`Gate 2AB-Close`** (`20/60s`, `300/3600s` `REV-04c` closure) & **`Phase 2H`** (`5/60s`, `30/3600s` call invites) | **Unblocks `Gate 2AB-Close` (`COMMAND 03`)!** | **Option A** (`20/60s`, `300/3600s`, `10/24h` `PD-02`, `5/60s` & `30/3600s` call invites — configurable via `AppConfig`) |
| **`CHAT-DEC-09`** | `APPROVED (DELEGATED)` | **`Phase 2E`** (`who_can_see_last_seen` & `send_read_receipts`) | — | **Option A** (Symmetric reciprocity; `last_seen` default `'nobody'`, `read_receipts` default `TRUE`; `show_online_presence` DB default stays `FALSE`) |
| **`CHAT-DEC-10`** | `APPROVED (DELEGATED)` | **`Phase 2I`** (Automated 90-day purge schedules & Data Export job) | `Phase 2E` writes `message_edits` and `Phase 2H` writes `call_events`, while automated retention purge schedules execute in `Phase 2I` (zero hidden `2E`/`2H` blocker!). | **Option A** (Indefinite active chats bounded by `1 GB` quota, 24h orphan purge, 90d non-held edit/call-event purge, authenticated JSON export `1 / 7 days`) |
| **`CHAT-DEC-11`** | `APPROVED (DELEGATED)` | **`Phase 2H`** (Production background call wakeup acceptance) & **`Phase 2I`** (Production Web Push / FCM / APNs delivery) | Localhost / active-tab WebRTC calling tests in `2H` can run without external push, but production `2H` acceptance requires `CHAT-DEC-11` sign-off. | **Option A** (VAPID Web Push for web + FCM/APNs/PushKit adapters behind `NotificationsService`, session-bound, `PD-03` zero-preview) |
| **`CHAT-DEC-12`** | `APPROVED (DELEGATED)` | **`Phase 2F`** (Chat Upload Malware Scanning) | Coupled with `CHAT-DEC-06` Option A (no `ZIP`, maximum defense-in-depth). | **Option A** (Fail-closed ClamAV `clamd` via `scan_status` + `chk_media_chat_requires_scan` + prod `FATAL` guard blocking `NoOpDevScannerAdapter`) |

---

## 6. Deferred Capabilities (`DEFERRED`)

| ID | Classification | Capability | Reason for Deferral | Re-Entry Trigger |
| :--- | :---: | :--- | :--- | :--- |
| **`CHAT-DEF-01`** | `DEFERRED` | Group Voice & Video Calls (>2 participants) | Explicitly excluded from initial release by `CHAT-PD-01`; requires SFU infrastructure (`mediasoup` / LiveKit) and significantly higher media bandwidth. | Explicit Phase 3+ product approval + SFU budget & capacity plan. |
| **`CHAT-DEF-02`** | `DEFERRED` | Live / Continuous Location Sharing | Explicitly excluded by `CHAT-PD-02` and aligned with `BR-ADS-02` anti-tracking principles. | Not planned; would require a new Product Decision overriding `CHAT-PD-02`. |
| **`CHAT-DEF-03`** | `DEFERRED` | Global Platform Event Syndication from Chat Events | Explicitly excluded by `CHAT-PD-04`. | Not planned; chat events remain strictly conversation-scoped. |
| **`CHAT-DEF-04`** | `DEFERRED` | Stickers & Third-Party GIF Integrations (GIPHY/Tenor) | Separate licensing, moderation, content-filtering, and external IP-leakage privacy scope (Master Spec Command §4.8). | Dedicated UX/Legal approval after core emoji picker ships. |
| **`CHAT-DEF-05`** | `DEFERRED` | Redis & Persistent Outbox Worker | Not currently in YAMNA stack (`ADR-006`); existing `PgListenNotifyAdapter` + `messaging_rate_limits` + `?sinceId=` handles Stage 1–2 scale with zero extra infrastructure. | Triggered only when measured traffic exceeds `PgListenNotifyAdapter` capacity (>5,000 concurrent WS / >4 replicas) or SLA requires crash-proof at-least-once external push. |
| **`CHAT-DEF-06`** | `DEFERRED` | Group Text Chats (up to 100 members per `BR-MSG-01`) | Schema foundation (`conversations.conversation_type = 'group'`) already exists in Migration `008`, but `MessagingPolicyService` currently enforces `direct` only (`messaging-policy.service.ts:122`). Separating 1:1 rich chat & calling from group chat authorization/admin roles keeps rollout safe. | Scheduled as dedicated Phase 2I after 1:1 chat, attachments, interactive cards, and calling stabilize. |
| **`CHAT-DEF-07`** | `DEFERRED` | Full Native Contact Address-Book Sync | Privacy-by-design prohibits harvesting full device address books (Master Spec Command §4.4). Explicit single-contact picker only. | Never planned without strict opt-in legal/privacy review. |

---

## 7. Blocked Items (`BLOCKED`)

| ID | Classification | Item | Blocker Description | Unblock Action |
| :--- | :---: | :--- | :--- | :--- |
| **`CHAT-BLK-01`** | `BLOCKED` | Live Browser Visual QA (`Gate 0C` & `Gate 2D-Exit`) | `chrome_devtools` MCP server is not currently loaded in the assistant execution environment, preventing automated live DOM/viewport screenshot verification across `320px–1440px`. | Enable Chrome DevTools MCP or execute Playwright/manual Chrome QA checklist on `http://localhost:3000`. |
| **`CHAT-BLK-02`** | `BLOCKED` | Multi-Connection PostgreSQL 16 Concurrency Verification (`REV-10`) | Local dev host has no external PostgreSQL 16 service (`psql: NOT_INSTALLED`); local tests run on single-connection PGlite (`withPgliteLock`). | Execute `npm run test:api` with `TEST_POSTGRES_URL` pointed at a real PostgreSQL 16 instance in CI/staging before production cutover. |
| **`CHAT-BLK-03`** | `BLOCKED` | Subsequent Implementation Phases (`2C`–`2I`) | `COMMAND 02` product decisions (`CHAT-DEC-01`–`CHAT-DEC-12`) are now resolved via Product Owner delegation (`2026-11-23`), unblocking `Gate 2AB-Close` (`COMMAND 03`). Remaining blocker before Phases `2C`–`2I`: formal closure & independent re-review of `PHASE_2A_2B_INDEPENDENT_REVIEW.md` findings (`REV-01`–`REV-08`). | Execute and pass `COMMAND 03` (`Gate 2AB-Close`) with independent `APPROVED` verdict. |
