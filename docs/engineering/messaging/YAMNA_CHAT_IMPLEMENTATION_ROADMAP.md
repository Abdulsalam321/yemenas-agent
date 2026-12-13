# YAMNA Chat System — Phased Implementation Roadmap & Acceptance Gates

**Document:** `docs/engineering/messaging/YAMNA_CHAT_IMPLEMENTATION_ROADMAP.md`  
**Parent Entry Point:** [`YAMNA_CHAT_SYSTEM_MASTER_SPEC.md`](./YAMNA_CHAT_SYSTEM_MASTER_SPEC.md)  
**Cross-References:** [`07_IMPLEMENTATION_ROADMAP.md`](./07_IMPLEMENTATION_ROADMAP.md) | [`PHASE_2A_2B_INDEPENDENT_REVIEW.md`](./PHASE_2A_2B_INDEPENDENT_REVIEW.md) | [`YAMNA_CHAT_DECISION_REGISTER.md`](./YAMNA_CHAT_DECISION_REGISTER.md) | [`YAMNA_CHAT_DATA_MODEL.md`](./YAMNA_CHAT_DATA_MODEL.md) | [`YAMNA_CHAT_API_AND_REALTIME_CONTRACTS.md`](./YAMNA_CHAT_API_AND_REALTIME_CONTRACTS.md)  
**Mode:** Planning & Gate Specification Only — **NO implementation of Phases 2C–2I is started in this task.**  
**Date:** `2026-11-23`

---

## 1. Current Baseline Status & Prerequisite Governance

- **Completed (Preserved Uncommitted on `feat/messaging-p0-foundation` @ `49deb6d`):**
  - **Phase 0A (`DONE ✓`):** Git baseline `49deb6d`, off-`htdocs` verified pre-`008` backup intact at `C:\Users\DigitalPoint\yamna-backups\2026-11-23-phase0a\yamna-pg` (`1,211` files, `30,971,305` bytes, `PG_VERSION=16`, Manifest SHA-256 verified in [`COMMAND_00_PREFLIGHT_REPORT.md`](./execution/COMMAND_00_PREFLIGHT_REPORT.md)). Note: live local dev PGlite DB (`apps/api/.data/yamna-pg`) has intentionally evolved to `1,233` files / `31,372,713` bytes following Phase 2A/2B runtime + dev seed accounts; do not mutate the off-`htdocs` backup.
  - **Phase 0B (`DONE ✓`):** Product decisions `PD-01`–`PD-05` approved.
  - **Phase 2A (`IMPLEMENTED — REVIEWED CONDITIONALLY`):** Migration `008_messaging_normalized_schema.sql`, rollback quarantine script, 7 indexes, `messaging.migration.spec.ts` (`6/6`).
  - **Phase 2B (`IMPLEMENTED — REVIEWED CONDITIONALLY`):** `MessagingModule` (11 files), `messaging_rate_limits`, `messages_push`, 5 new API spec suites + `PD-05` adaptations (`21/21` suites, `107/107` tests).
  - **UI Reconstruction & Live Presence Polish (`IMPLEMENTED — PENDING BROWSER QA`):** `apps/web/src/features/messaging/` Master-Detail / Split-View workspace (`ConversationList`, `ConversationThread`, `MessageBubble`, `NewConversationModal`), browser `offline`/`online`/`pagehide` presence lifecycle, 1-click presence toggle, and `mutualFriendsCount` visibility (`27/27` frontend tests).
- **Mandatory Hard Prerequisite Before Approving Any New Phase (`2C`–`2I`):**
  - [`PHASE_2A_2B_INDEPENDENT_REVIEW.md`](./PHASE_2A_2B_INDEPENDENT_REVIEW.md) issued **`CONDITIONALLY APPROVED — MINOR FINDINGS REQUIRE RESOLUTION`** (`0` Critical, `0` High, `3` Medium `REV-01`–`REV-03`, `5` Low `REV-04`–`REV-08`).
  - **Decision-to-Phase Prerequisite Sync (`CONF-10`):** Every phase below strictly matches [`YAMNA_CHAT_DECISION_REGISTER.md` §5.1](./YAMNA_CHAT_DECISION_REGISTER.md#51-decision-to-phase-prerequisite-gate-matrix-conf-10--authoritative-sync-with-roadmap). **No phase beyond `Gate 2AB-Close` may merge until `COMMAND 00` ✓, `COMMAND 01` ✓, `REV-01`–`REV-08` closure, and every listed `CHAT-DEC-*` prerequisite for that phase are explicitly approved by the user!**

---

## 2. Dependency Graph

```mermaid
flowchart TD
    P2AB["Preserved Phase 2A + Phase 2B<br/>(Conditionally Approved in Review)"]
    G_REV["Gate 2AB-Close (P0 Prerequisite)<br/>Fix REV-01..REV-08 + PG16 CI Concurrency<br/>+ Close User Decisions CHAT-DEC-01..12"]
    P2C["Phase 2C (P0 — Realtime Hardening)<br/>8 Shared Events, dm:typing Policy,<br/>Block Cache Purge, Active-Only Recovery, dm.delivered"]
    P2D["Phase 2D-Finish & Browser QA Gate<br/>/messages Routes, Notif Deep-Link,<br/>Chrome MCP / Playwright 10-Point Matrix + WCAG"]
    P2E["Phase 2E (MVP+ — Rich Core Messaging)<br/>Reply, Reactions, Edit, Delete-Self/Everyone (15m),<br/>Forward, Pin, Search, Archive/Mute, Emoji, Reports, Privacy"]
    P2F["Phase 2F (Rich Media & Voice Notes)<br/>Chat Media AuthZ, Chunked Disk/S3 Uploads,<br/>Voice, Images, Videos, Docs, Thumbnails, ClamAV, Quotas"]
    P2G["Phase 2G (Interactive Chat Cards)<br/>Explicit Contacts, One-Time Location (CHAT-PD-02),<br/>Polls (CHAT-PD-03), Chat-Only Events (CHAT-PD-04)"]
    P2H["Phase 2H (Individual 1:1 Calling)<br/>WebRTC P2P + Socket.IO Signaling + PG Calls State<br/>+ Coturn Ephemeral TURN + Call History (CHAT-PD-01)"]
    P2I["Phase 2I (Production Ops & Future Scope)<br/>Web Push/FCM/APNs, Data Export, Group Chats (100),<br/>Staged Opt-In E2EE (if approved), SFU (if triggered)"]

    P2AB --> G_REV
    G_REV --> P2C
    P2C --> P2D
    P2D --> P2E
    P2E --> P2F
    P2E --> P2G
    P2F --> P2G
    P2D --> P2H
    P2F --> P2I
    P2G --> P2I
    P2H --> P2I
```

---

## 3. Detailed Phase Specifications

---

### Gate `2AB-Close` — Phase 2A/2B Independent Review Remediation & Baseline Commit
- **Scope:** Resolve all verified findings (`REV-01`–`REV-08`) from [`PHASE_2A_2B_INDEPENDENT_REVIEW.md`](./PHASE_2A_2B_INDEPENDENT_REVIEW.md), verify multi-connection PostgreSQL 16 concurrency (`REV-10` — note: external PG 16 required because local Windows host lacks `psql`/`docker`, see `CHAT-BLK-02`), and clean Git hygiene (`*.tsbuildinfo`).
- **Prerequisites:** `COMMAND 00` Preflight (`APPROVED ✓`), `COMMAND 01` Spec Conflict Resolution (`SPECIFICATION APPROVED ✓`), Phase 2A & 2B review report complete (`DONE ✓`), and explicit user sign-off on **`CHAT-DEC-08`** (rate-limit governance `REV-04c`).
- **Required Database Work:** Zero new migrations; verify `EXPLAIN (ANALYZE, BUFFERS)` of remediated `listParticipantConversations` SQL on PGlite and PostgreSQL 16.
- **Backend Work:**
  - `REV-01`: Rewrite `MessagingRepository.listParticipantConversations` using an indexed `UNION ALL` CTE so PostgreSQL uses `idx_conv_part_inbox_order` with zero `Sort` and `<= 150` shared buffers.
  - `REV-02`: Implement `PD-01` Option A read-only projection for `deleted_anonymized` peers (`fullName='مستخدم محذوف'`, `avatarMediaId=null`, `canSend=false`, `CONVERSATION_READ_ONLY`, excluded from search) and clear `avatar_media_id`/`cover_media_id`/`city`/`work_title`/`website_url` in `IdentityService.anonymizeAccount`.
  - `REV-04`–`REV-08`: Document `MESSAGE_REQUEST_ALREADY_ACCEPTED`, fix `conversationId` nullability on empty peer read, remove dead `findDirectParticipantByPeer` or wire it, narrow `23505` catch to `uq_messages_idempotency`, untrack `apps/web/tsconfig.tsbuildinfo` via `.gitignore`.
- **Frontend Work:** None (preserve existing `features/messaging/`).
- **Realtime Work:** None.
- **Security Work:** Verify `REV-03a` account lifecycle matrix (`restricted` `POST /read`, `deactivated`, `deleted_anonymized`, `pending_verification`) and `REV-03b` Step 6 `23505` savepoint quota-rollback fault test.
- **Testing:** Add live repository `EXPLAIN` test (`<= 150` buffers, no `Sort`), `PD-01` Option A integration test, `REV-03` tests, and run full `npm run test:api` on both PGlite and external PostgreSQL 16 (`TEST_POSTGRES_URL`).
- **Acceptance Criteria:** Independent re-review verdict upgraded to **`APPROVED`**; `npm run typecheck` exit `0`; 100% API & frontend tests passing on PGlite + PG 16.
- **Rollback / Recovery Strategy:** Isolated commit on `feat/messaging-p0-foundation`; revertible with zero schema change.
- **Explicit Out-of-Scope:** Any Phase 2C–2I feature, new packages, or new migrations.

---

### Phase `2C` — Realtime Messaging Hardening & Active-Only Recovery (MVP P0)
- **Scope:** Close remaining realtime event, typing-policy, block-eviction, delivery-ack, and recovery gaps (`C-02`, `C-03`, `C-07`, `C-12`).
- **Prerequisites:** `Gate 2AB-Close` passed.
- **Required Database Work:** None (`messages.delivered_at` already exists in Migration `008:70`).
- **Backend Work:** Update `MessagingEventsService` to emit `message_request.created` (msg #1 only), `message_request.updated` (msgs #2–#3, 0 notifications), `message_request.accepted`, `message_request.rejected` (recipient room only!), and handle `dm:delivered` acks setting `messages.delivered_at`.
- **Frontend Work:** Update `realtime-client.ts` & `RealtimeRecoveryCoordinator` to handle all 8 events, immediately purge caches & close active chat on `messaging.cache_purge`, restrict `?sinceId=` catch-up to `activeThreadPeerId` ONLY, and emit `dm:delivered` when connected.
- **Realtime Work:** Update `packages/shared/src/realtime.ts` with new event constants/DTOs; update `RealtimeGateway.handleDmTyping` to block `restricted` users and `pending_request`/`declined` conversations; emit `messaging.cache_purge` inside `handleRoomEviction('bilateral_block')`.
- **Security Work:** Verify zero typing or declined-state leakage; verify instant cache wipe on bilateral block across open tabs/devices.
- **Testing:** Extend `p2.realtime-gateway.spec.ts`, `p4.recovery-scalability.spec.ts`, `realtime-client.test.ts`, and `p4-recovery.test.ts` (including negative tests: typing from `restricted` user, typing on `pending_request`, background cached thread untouched by recovery).
- **Acceptance Criteria:** 100% pass across all API & web realtime tests; `dm.created` p95 `< 250 ms` verified; zero phantom read-state mutations during reconnect recovery.
- **Rollback / Recovery Strategy:** Revert Phase 2C commit; `008` schema unaffected; clients gracefully ignore unknown event types.
- **Explicit Out-of-Scope:** Attachments, polls, events, calling, or UI redesign.

---

### Phase `2D-Finish` — Messaging Routing, Notification Deep-Linking & Live Browser QA Gate (MVP P1)
- **Scope:** Complete remaining UI shell integration items from `05_UI_UX_SPECIFICATION.md` and pass live browser visual & accessibility QA (`Gate 0C` / `Gate 2D-Exit`).
- **Prerequisites:** Phase `2C` passed; Chrome DevTools MCP or Playwright runner available (`CHAT-BLK-01`).
- **Required Database Work:** None.
- **Backend Work:** None.
- **Frontend Work:** Add Next.js App Router wrappers `apps/web/src/app/messages/page.tsx` and `apps/web/src/app/messages/[peerId]/page.tsx`; wire clicking a message notification in `page.tsx:1164` to navigate directly to the target conversation/requests tab; verify `99+` badges, RTL icon flips, and `messagesPush` toggle inside notification preferences popover (`page.tsx:1188-1195`). **Preserve red Reels navigation button untouched.**
- **Realtime Work:** Verify live unread badge, typing indicator, presence, and `messaging.cache_purge` visually across 2 authenticated browser sessions.
- **Security Work:** Verify zero PII/message-body exposure in notification popover and URL routes (no message text in query params).
- **Testing:** Execute full 10-point live Browser QA matrix across `320px / 375px / 768px / 1024px / 1440px` × `AR RTL / EN LTR` × `Light / Dark` + WCAG 2.1 AA keyboard/focus/contrast/44×44 touch-target audit.
- **Acceptance Criteria:** 10/10 Browser QA matrix pass, 0 console/network errors, 0 horizontal overflow, full keyboard accessibility.
- **Rollback / Recovery Strategy:** Revert frontend route/popover diff; existing unified shell tab continues functioning.
- **Explicit Out-of-Scope:** Rich message actions (edit/delete/reactions), attachments, polls, events, calling.

---

### Phase `2E` — Rich Core Messaging, Conversation Controls, Emoji & Moderation Reports
- **Scope:** Replies, Emoji Reactions, Edit Message, Delete-for-Self & Delete-for-Everyone (15 min soft-delete tombstone + legal hold per `CONF-01`), Message Forwarding, Pin/Unpin Messages, In-Conversation Arabic Message Search, Archive/Mute/Pin Conversations, Unicode Emoji Picker, Message Reporting (`POST /api/v1/conversations/:id/messages/:msgId/report`, `BR-MSG-03`, `CONF-11`), and Privacy Extensions (`who_can_see_last_seen`, `send_read_receipts` — note `who_can_call` ships in Phase 2H Migration `012` per `CONF-10`).
- **Prerequisites:** Phase `2D-Finish` passed + User Approval on **`CHAT-DEC-01`** (Encryption boundary `encryption_scheme`), **`CHAT-DEC-03`** (Edit/Delete window), **`CHAT-DEC-04`** (Reactions), **`CHAT-DEC-09`** (Last-seen/Read-receipts). *(Note: `Phase 2E` writes `message_edits` audit rows, while automated 90-day retention purge runs in `Phase 2I` gated on `CHAT-DEC-10`, so `2E` has zero hidden dependency on `CHAT-DEC-10` or `CHAT-DEC-05`!)*
- **Required Database Work:** Migration `009` (additive): `messages` (`message_type`, `body_normalized_ar`, `structured_payload_json`, `encryption_scheme`, `edit_version`, `deleted_for_everyone_by`, `has_legal_hold`, GIN search index), `message_reactions`, `message_edits`, `message_forwards`, `conversation_pinned_messages`, `message_reports` (`message_id` `ON DELETE RESTRICT` per `CONF-01`), `users.last_seen_at`, `user_privacy_settings` (`who_can_see_last_seen`, `send_read_receipts`) + matching rollback script!
- **Backend Work:** Add `MessageInteractionsService`, `MessageReportsService`, extend `ConversationsService` (`PATCH /preferences`, search), extend `MessagesService` (`replyToMessageId`, `edit`, `delete`, `forward`, `pin`, `search`).
- **Frontend Work:** Reply preview & jump-to-parent, reaction bar + custom RTL/WCAG emoji picker (`emojibase-data` lazy-loaded), edit inline mode, delete confirmation dialog (self vs everyone), forward modal (max 5 targets), pinned message banner, conversation search drawer, archive/mute/pin controls, report dialog.
- **Realtime Work:** Emit & handle `dm.updated`, `dm.deleted`, `dm.reaction_updated`, `dm.pinned`, `conversation.updated`.
- **Security Work:** Same-conversation `replyToMessageId` check, 15-min edit/delete server enforcement, legal-hold evidence preservation (`BR-MSG-03` / `CONF-01`), zero original-sender leak on forwards, strict single-emoji validation, `PD-03` notification allowlist tests (`CONF-07`), BOLA tests on every new endpoint.
- **Testing:** Unit, integration, migration + rollback, concurrency (simultaneous edit + delete + report; concurrent pin cap <= 5), negative security tests, accessibility keyboard tests on emoji picker & context menus.
- **Acceptance Criteria:** All new endpoints & events covered by positive + negative automated tests; `EXPLAIN (ANALYZE, BUFFERS)` verified for message search and archive filtering; 0 regressions in existing suites.
- **Rollback / Recovery Strategy:** Paired `009.rollback.sql` preserving core `008` messages; feature flags disable new UI actions cleanly.
- **Explicit Out-of-Scope:** Media attachments, voice notes, contacts, location, polls, chat events, calling (`who_can_call`), stickers/GIFs.

---

### Phase `2F` — Chat Media, Voice Messages, Documents & Secure Upload Infrastructure
- **Scope:** Chat Images, Videos, Voice Notes (record/preview/cancel/upload/playback/waveform), and Documents; chunked resumable uploads replacing 50 MB RAM buffer; chat media authorization in `MediaService`; thumbnails; fail-closed ClamAV malware scanning (`scan_status`, `CONF-05`); per-user quotas (`CHAT-DEC-06`); 24h orphan cleanup.
- **Prerequisites:** Phase `2E` passed + User Approval on **`CHAT-DEC-01`** (server-side EXIF/AV compatibility), **`CHAT-DEC-06`** (size/MIME/`ZIP`/quota ceilings — no limits silently assumed), & **`CHAT-DEC-12`** (fail-closed ClamAV quarantine-then-scan mode).
- **Required Database Work:** Migration `010` (additive): extend `media_assets` (`audio`/`document` types, `original_filename`, `checksum_sha256`, dedicated `scan_status IN ('not_required','pending','scanning','clean','quarantined','scan_failed')` separate from `processing_status`, DB constraint `chk_media_chat_requires_scan CHECK (scope <> 'chat' OR scan_status <> 'not_required')` per `CONF-05`, `thumbnail_storage_key`, `scope`, `expires_if_unattached_at`), create `message_attachments` and `media_upload_sessions` + rollback script.
- **Backend Work:** Extend `MediaService.authorizeMediaAsset` for chat `message_attachments` / `messages.media_asset_id` (enforcing membership, non-blocked, deletion, fail-closed `scan_status='clean'`, `scope='chat'`); implement chunked upload endpoints (`/media/uploads/*`) writing directly to temp disk/S3 multipart (zero 50 MB RAM buffer); add `S3StorageAdapter`, `sharp` image thumbnail/dimension processor, optional FFmpeg poster-frame/audio-duration adapter, `MalwareScannerAdapter` (fail-closed ClamAV `clamd` prod where timeout `>30s`/error → `scan_failed` + **`NODE_ENV=production` `FATAL` startup guard blocking `NoOpDevScannerAdapter`** per `CONF-05`), storage quota check, and bounded orphan cleanup worker.
- **Frontend Work:** Attachment menu (Photo/Video, Document), Voice Recorder component (`MediaRecorder` with live timer, waveform, preview, cancel, retryable upload), Voice Note Player (play/pause, scrubbable progress, duration, speed), Image/Video Lightbox Viewer (stream tickets + Range streaming), Document Card (type icon, size, safe download), upload progress & cancellation UI.
- **Realtime Work:** Emit `media.scan_completed` to uploader room; include `attachments` metadata in `dm.created` (never raw storage paths!).
- **Security Work:** Magic-byte + structural validation for audio/PDF/OOXML, block HTML/SVG/executables, pixel-bomb cap (`<= 40 MP`), ClamAV EICAR test file detection & scanner-unavailable/timeout fail-closed `scan_failed` tests (`CONF-05`), `PD-03` zero-preview attachment notification tests (`CONF-07`), `Content-Disposition: attachment` + `nosniff` + `CSP: sandbox` on document downloads, cross-conversation `mediaId` attachment-stealing prevention.
- **Testing:** Malicious upload suite (extension spoofing, polyglot JPEG/HTML, oversized chunk, decompression bomb, EICAR virus test, scanner timeout/down → `scan_failed` test, `NODE_ENV=production` `NoOpDevScannerAdapter` startup `FATAL` test), resumable interrupt/retry test, unauthorized cross-user download `404` test, RAM memory profile under 10 concurrent uploads, orphan sweep test.
- **Acceptance Criteria:** Zero 50 MB RAM buffering; 100% pass on malicious-file, fail-closed scanner, & BOLA download tests; voice record→upload→playback verified across Chrome/Safari/Edge/mobile; per-user quota enforced accurately per approved `CHAT-DEC-06`.
- **Rollback / Recovery Strategy:** Keep `LocalDiskStorageAdapter` and existing post/reel media endpoints 100% backward-compatible; feature-flag chat attachments if storage/scanner degrades.
- **Explicit Out-of-Scope:** Contacts, location, polls, chat events, live calling.

---

### Phase `2G` — Interactive Chat Cards: Contacts, One-Time Location, Polls & Chat-Only Events
- **Scope:** Explicit Contact sharing, One-Time Location sharing (`CHAT-PD-02`), Single/Multiple-Choice Polls (`CHAT-PD-03`), and strictly Conversation-Scoped Chat Events (`CHAT-PD-04`).
- **Prerequisites:** Phase `2E` passed + Phase `2F` passed (for optional `chat_events.image_media_id`) + User Approval on **`CHAT-DEC-02`** (poll rules) & **`CHAT-DEC-07`** (production map tile strategy).
- **Required Database Work:** Migration `011` (additive): `polls` (with `deleted_at` tombstone column per `CONF-01`), `poll_options` (with `CONSTRAINT uq_poll_options_poll_id_id UNIQUE (poll_id, id)` per `CONF-02`), `poll_votes` (with composite FK `CONSTRAINT fk_poll_votes_poll_option FOREIGN KEY (poll_id, option_id) REFERENCES poll_options (poll_id, id) ON DELETE CASCADE` per `CONF-02`), `chat_events` (with `deleted_at` tombstone column per `CONF-01`), `chat_event_attendees` + rollback script dropping `poll_votes → poll_options → polls` and `chat_event_attendees → chat_events` in strict dependency order. **Zero modifications to `005` `events` / `event_rsvps`.**
- **Backend Work:** Add `PollsService` (atomic `FOR UPDATE` single/multi voting, expiry/close, soft-delete tombstone closure preserving legal-hold rows per `CONF-01`, anonymous voter scrubbing), `ChatEventsService` (strictly conversation-scoped CRUD + `attending/maybe/not_attending` RSVP + IANA TZ validation + soft-delete tombstone cancel per `CONF-01` + creator-leave/delete handling), and strict schema validation for `contact` (`confirmedByUser: true`) and `location` (`-90..90`, `-180..180`, `source: 'current_once'|'manual_pick'`) messages.
- **Frontend Work:** Explicit Contact picker + confirmation dialog (zero bulk address-book access), Leaflet (`ssr: false`) one-time location picker & preview card + external map deep-link (`geo:` / OSM / Google Maps), Poll creator & live voting card, Chat Event creator & RSVP card.
- **Realtime Work:** Emit & reconcile `poll.updated` and `chat_event.updated` inside `RealtimeProvider` / TanStack Query caches.
- **Security Work:** Verify anonymous poll voter IDs never appear in network JSON/WS; verify DB composite FK rejects cross-poll option injection (`CONF-02`); verify soft-delete of reported poll/event preserves `message_reports` evidence (`CONF-01`); verify chat events never appear in `/api/v1/events` or `/api/v1/search`; verify `PD-03` notification allowlist omits contact phones, GPS coordinates, poll questions, and event titles (`CONF-07`); verify zero background geolocation watchers (`navigator.geolocation.watchPosition` forbidden by static lint/test!).
- **Testing:** Concurrent poll voting race test (20 parallel votes verifying exact `vote_count` & `total_voters`), cross-poll `option_id` DB FK rejection test (`CONF-02`), soft-delete legal-hold preservation test (`CONF-01`), anonymous voter leakage negative test, chat-event global-isolation negative test, coordinate out-of-range negative tests, permission-denied fallback to manual map pick test.
- **Acceptance Criteria:** 100% isolation from global Events (`CHAT-PD-04`), zero duplicate poll votes & DB-enforced option-to-poll integrity (`CHAT-PD-03`, `CONF-02`), zero continuous location tracking (`CHAT-PD-02`), legal-hold evidence intact on soft-delete (`CONF-01`).
- **Rollback / Recovery Strategy:** Paired `011.rollback.sql` (`poll_votes → poll_options → polls`, `chat_event_attendees → chat_events`); disable interactive attachment menu entries via config flag.
- **Explicit Out-of-Scope:** Live location sharing, global event publication, voice/video calling.

---

### Phase `2H` — Individual 1:1 Voice & Video Calling (`CHAT-PD-01`)
- **Scope:** 1:1 WebRTC voice and video calls over DTLS-SRTP (Layer 3 peer media transport encryption — NOT SAS-verified E2EE per `CONF-08`), Socket.IO `/realtime` signaling (`CONF-04`), PostgreSQL `calls` + `call_active_participants` + `call_events` state machine (`CONF-03`), Coturn ephemeral HMAC-SHA1 TURN credentials, call history cards, multi-device ringing/answered-elsewhere, device switching, and canonical `call:signal (kind: 'ice_restart')` recovery.
- **Prerequisites:** Phase `2D-Finish` passed + User Approval on **`CHAT-DEC-01`** (4-layer encryption disclosure alignment), **`CHAT-DEC-05`** (`who_can_call`), **`CHAT-DEC-08`** (call rate limits), and **`CHAT-DEC-11`** (push wakeups for production background calling — localhost/active-tab calling tests can execute before external push, while production `2H` acceptance requires `CHAT-DEC-11`).
- **Required Database Work:** Migration `012` (additive): `calls` (with `last_heartbeat_at`), **`call_active_participants (user_id BIGINT PRIMARY KEY)`** (`CONF-03` cross-conversation single-active-call guarantee), `call_events`, `uq_calls_active_conversation`, `user_privacy_settings.who_can_call` + rollback script (cleanly terminating active calls & dropping `call_events → call_active_participants → calls`).
- **Backend Work:** Create `CallingModule` (`CallingController`, `CallingService`, `CallingPolicyService`, `TurnCredentialsService`, `CallTimeoutSweepService` using `FOR UPDATE SKIP LOCKED` + stale `'connecting'` watchdog); add `whoCanCall` to `PATCH /privacy`; insert `call_active_participants` strictly in `user_id ASC` order inside `POST /conversations/:id/calls` and delete atomically on every terminal transition (`CONF-03`); extend `RateLimitService` messaging bucket regex to allow `call:invite_min:*` & `call:invite_hr:*`; terminate active calls on bilateral block (`SocialGraphService.block`) and session revocation (`IdentityService`).
- **Frontend Work:** Full WebRTC call controller (`RTCPeerConnection`, `getUserMedia`, `replaceTrack` device switching, ICE restart via canonical `call:signal { kind: 'ice_restart' }`, mute/camera/speaker controls, connection quality telemetry via `getStats()`), Incoming Call Modal (ringtone, accept audio/video, decline, accessible focus trap), Active Call Overlay (picture-in-picture local preview, timer, reconnect status), Call History bubbles in timeline.
- **Realtime Work:** Add canonical `call.*` server events (`call.invited`, `call.ringing`, `call.accepted`, `call.answered_elsewhere`, `call.signal`, `call.ended`) and `call:*` client commands (`call:ringing`, `call:accept`, `call:reject`, `call:connected`, `call:end`, `call:signal` with `seq` — zero separate `call:ice_restart`/`call:invite`/`call:sdp_offer` per `CONF-04`) in `packages/shared/src/realtime.ts` & `RealtimeGateway`, enforcing `32,768`B hard SDP cap, `6,000`-byte `pg_notify` spill guard (`CHAT-REC-06`), and strict session-targeted relay (`session:{targetSessionId}`).
- **Security Work:** Ephemeral 10-min Coturn HMAC credentials (zero static credentials in frontend), Coturn `denied-peer-ip` SSRF filters, call invitation spoofing & hijacking negative tests, `who_can_call` & pending-request call denial tests, `PD-03` zero-SDP/zero-secret call notification tests (`CONF-07`).
- **Testing:** Call state-machine unit tests, same-conversation glare + **cross-conversation concurrent-call test** (`A` calling `B` while `C` calls `B` on TCP PG 16 verifying `call_active_participants` guarantees 1 winner + `409 CALLEE_BUSY` and zero deadlocks on overlapping `(A,B)` vs `(B,C)` per `CONF-03`), multi-device accept (`call.answered_elsewhere`), 45s multi-replica ring-timeout + stale-connecting watchdog tests, block-mid-call termination test, browser permission denial tests, localhost 2-session loopback call test, and staging Coturn NAT-traversal (UDP + TLS `443`) E2E test across two physical networks!
- **Acceptance Criteria:** Call setup, audio/video mute, camera switch, ICE restart via `call:signal`, cross-conversation single-active-call guarantee, busy/reject/missed/cancel states, and Coturn TURN relay verified end-to-end; zero audio/video bytes routed through Socket.IO.
- **Rollback / Recovery Strategy:** Paired `012.rollback.sql`; master kill-switch env `CALLING_ENABLED=false` instantly hides call triggers and rejects **`POST /conversations/:id/calls`** with `503`.
- **Explicit Out-of-Scope:** Group calls (`CHAT-PD-01` / `CHAT-DEF-01`), SFU media servers, call recording.

---

### Phase `2I` — Production Hardening, Push Delivery, Data Export & Future Conditional Scope
- **Scope:** Production Web Push (VAPID) + FCM/APNs adapters bound to `device_tokens.session_id` (`CHAT-DEC-11`), scheduled 90-day retention purges (`message_edits`, `call_events`) & authenticated Data Export (`CHAT-DEC-10`), Prometheus/Grafana monitoring dashboards, backup/restore drills — plus separately approved future tracks: Group Text Chats (up to 100 members `BR-MSG-01`), Opt-In E2EE Secret Chats (if `CHAT-DEC-01` Option C Stage 2 triggered), and SFU Group Calls (if `CHAT-DEF-01` re-scoped).
- **Prerequisites:** Phases `2C`–`2H` stabilized + User Approval on **`CHAT-DEC-10`** & **`CHAT-DEC-11`** (and separate ADRs for any conditional track).
- **Required Database Work:** Migration `013`: `device_tokens` extensions (`session_id`, `'apns'`, `'web_push'`, `'ios'`, `web_push_p256dh`, `web_push_auth`), `data_export_jobs`.
- **Backend / Frontend / Ops Work:** Wire VAPID/FCM/APNs behind `NotificationsService` (`PD-03` zero-preview enforced), Service Worker Web Push registration UI, async Data Export worker + download ticket, quarterly PG backup/restore rehearsal.
- **Acceptance Criteria:** Verified offline browser/mobile push delivery with zero message preview leakage; verified session revocation immediately halts push; verified full DB + object-storage backup restore drill.
- **Rollback / Recovery Strategy:** Disable external push transport via `PUSH_DELIVERY_ENABLED=false` (canonical `in_app` notifications continue unaffected per `BR-NTF-01`).
- **Explicit Out-of-Scope:** Redis / Outbox / SFU unless measured production telemetry crosses the explicit ADR trigger thresholds defined in `YAMNA_CHAT_DECISION_REGISTER.md` (`CHAT-REC-05`, `CHAT-DEF-05`).
