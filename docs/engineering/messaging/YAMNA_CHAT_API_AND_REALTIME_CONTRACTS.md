# YAMNA Chat System — REST API & Realtime Event Contracts

**Document:** `docs/engineering/messaging/YAMNA_CHAT_API_AND_REALTIME_CONTRACTS.md`  
**Parent Entry Point:** [`YAMNA_CHAT_SYSTEM_MASTER_SPEC.md`](./YAMNA_CHAT_SYSTEM_MASTER_SPEC.md)  
**Cross-References:** [`04_API_AND_EVENT_CONTRACTS.md`](./04_API_AND_EVENT_CONTRACTS.md) | [`YAMNA_CHAT_DATA_MODEL.md`](./YAMNA_CHAT_DATA_MODEL.md) | [`YAMNA_CHAT_SECURITY_AND_PRIVACY.md`](./YAMNA_CHAT_SECURITY_AND_PRIVACY.md) | [`YAMNA_CHAT_DECISION_REGISTER.md`](./YAMNA_CHAT_DECISION_REGISTER.md)  
**Mode:** Contract Specification Only — Clearly Distinguishes `VERIFIED EXISTING` vs. `PROPOSED`  
**Date:** `2026-11-23`

---

## 1. Global Envelope, Authentication & Versioning Rules (`VERIFIED EXISTING`)

- **Base URL:** `/api/v1` (all messaging, media, privacy, and calling routes require `Authorization: Bearer <accessToken>` via `AuthGuard`, except `/media/:mediaId/stream?ticket=` which authenticates via session-bound HMAC stream ticket `300s` TTL).
- **Success Envelope:** `{ "ok": true, "data": <T>, "meta": { "requestId": "req_...", ... } }`
- **Error Envelope:** `{ "ok": false, "error": { "code": "<CODE>", "message": "<EN>", "messageAr": "<AR>", "details"?: [...], "retryAfterSeconds"?: number }, "meta": { "requestId": "req_..." } }`
- **Realtime Namespace:** `/realtime` (`Socket.IO v4.8.1`), handshake auth via `socket.handshake.auth.token` ONLY (never query strings).
- **Realtime Envelope (`realtime:event`):** `{ eventId, type, version: 1, occurredAt, entityId, actorId, payload }`.
- **ID Encoding:** All `BIGINT` IDs are serialized as numeric strings (`/^\d{1,19}$/`); `calls.id` and `media_upload_sessions.id` are RFC 4122 UUID strings.

---

## 2. REST API Endpoint Inventory: `EXISTING` vs. `PROPOSED`

### 2.1 Verified Existing Messaging & Supporting Endpoints (`VERIFIED EXISTING`)

| Method & Path | Source File & Line | Status | Key Semantics |
| :--- | :--- | :---: | :--- |
| `GET /conversations` & `GET /messages/conversations` | `messaging.controller.ts:53-81` | `VERIFIED EXISTING` | Cursor-paginated inbox (`folder=inbox\|requests`, `unreadOnly`, `q`, `cursor`, `limit<=50`), returns `unreadCount` & `pendingRequestsCount` *(note `REV-01` query-plan optimization pending in `Gate 2AB-Close`)*. |
| `GET /messages/requests` | `messaging.controller.ts:83-96` | `VERIFIED EXISTING` | Bridge alias for `folder=requests`. |
| `POST /conversations/:id/accept` & `POST /messages/requests/:peerId/accept` | `messaging.controller.ts:102-130` | `VERIFIED EXISTING` | Explicit request acceptance (`R-12`), body `{ markAsRead?: boolean }`. |
| `POST /conversations/:id/reject` & `POST /messages/requests/:peerId/reject` | `messaging.controller.ts:132-151` | `VERIFIED EXISTING` | Explicit decline (empty body; passively masked as `'pending'` to sender on `GET`). |
| `POST /conversations/:id/read` & `POST /messages/:peerId/read` | `messaging.controller.ts:157-185` | `VERIFIED EXISTING` | Incoming-only monotonic read watermark (`sender_user_id <> reader`; `409` on unaccepted request). |
| `GET /conversations/:id/messages` & `GET /messages/:peerId` | `messaging.controller.ts:191-204,228-241` | `VERIFIED EXISTING` | 100% read-only bidirectional keyset pagination (`beforeId` XOR `sinceId`, `limit<=100`); returns `ThreadMetaDto`. |
| `POST /conversations/:id/messages` & `POST /messages/:peerId` | `messaging.controller.ts:206-226,243-263` | `VERIFIED EXISTING` | Acid 6-step idempotent send (`clientMessageId` / `Idempotency-Key`, `201` created / `200` replay); text-only today (`<=2000` chars). |
| `POST /media/upload`, `POST /media/:id/stream-ticket`, `GET /media/:id`, `GET /media/:id/stream` | `media.controller.ts:96-150` | `VERIFIED EXISTING` *(gaps for chat)* | Image/video upload (50 MB RAM buffer!), `206` streaming, stream tickets. **Missing chat authorization in `MediaService.authorizeMediaAsset`.** |
| `GET /privacy`, `PATCH /privacy` | `social.controller.ts` | `VERIFIED EXISTING` | Manages `whoCanMessage`, `showOnlinePresence`, etc. |
| `GET /notifications`, `GET/PATCH /notifications/preferences`, `POST /devices`, `DELETE /devices/:token` | `notifications.controller.ts:32-85` | `VERIFIED EXISTING` | Includes `messagesPush` (`008:100`) and baseline `device_tokens` registration (`platform: 'android' \| 'web'`, `provider: 'firebase'`, not yet bound to `session_id`). |
| `POST /blocks/:id`, `DELETE /blocks/:id`, `GET /auth/sessions`, `DELETE /auth/sessions/:id` | `social.controller.ts`, `identity.controller.ts` | `VERIFIED EXISTING` | Bilateral blocks & multi-device session listing/revocation. |

---

### 2.2 Proposed REST Endpoints (`PROPOSED` — By Implementation Phase)

#### Phase 2E — Rich Core Messaging, Conversation Controls & Moderation
| Method & Path | Purpose | AuthZ & Policy | Request / Response Contract |
| :--- | :--- | :--- | :--- |
| `POST /conversations/:id/messages` *(Additive Extension)* | Support `replyToMessageId` & `messageType` | Same `R-13` pipeline + verify `replyToMessageId` belongs to same `conversationId` and is not deleted-for-everyone | Body adds optional `replyToMessageId?: string`, `messageType?: 'text' \| ...`; response includes embedded `replyPreview: { id, senderUserId, messageType, snippet, deletedForEveryone } \| null`. |
| `PATCH /conversations/:id/messages/:msgId` | Edit text message | Sender only, `message_type='text'`, not deleted, within `15 min` (`CHAT-DEC-03`), active account & non-blocked | Body `{ bodyText: string (1..2000) }` → `200` updated `MessageDto` (`editedAt`, `editVersion`). |
| `DELETE /conversations/:id/messages/:msgId?scope=self\|everyone` | Delete for self (`scope=self`) or soft-delete tombstone for everyone (`scope=everyone`, `CONF-01`) | `self`: any active participant anytime. `everyone`: sender only, `<= 15 min` (`BR-MSG-03`), accepted/active check. NEVER executes physical `DELETE FROM messages`! On embedded poll/event, atomically closes/cancels child + stamps `deleted_at` while preserving `message_reports` legal-hold evidence. | `200 { messageId, scope, deletedAt, legalHoldRetained?: boolean }`. Subsequent reads return tombstone `{ deletedForEveryone: true, bodyText: null, poll: null, event: null, attachments: [] }`. |
| `PUT /conversations/:id/messages/:msgId/reaction` | Add/switch emoji reaction (`CHAT-DEC-04`) | Active accepted participant, non-blocked, msg not deleted | Body `{ emoji: string (single valid Unicode emoji <= 32B) }` → `200 { messageId, reactionsSummary: [{ emoji, count, reactedBySelf }] }`. |
| `DELETE /conversations/:id/messages/:msgId/reaction` | Remove self's reaction | Active accepted participant | `200 { messageId, reactionsSummary }`. |
| `POST /conversations/:id/messages/:msgId/forward` | Forward message to 1..5 target conversations | Viewer authorized on source msg (not deleted/blocked) + passes full send/policy/rate-limit checks on each target | Body `{ targetConversationIds?: string[], targetPeerUserIds?: string[], clientMessageIdBase: string }` (max 5 targets/call) → `201 { results: [{ targetId, status, message? , error? }] }`. Never leaks original sender ID! |
| `POST /conversations/:id/messages/:msgId/pin` & `DELETE .../pin` | Pin / unpin message in conversation | Accepted participant, non-blocked, cap `<= 5` pinned msgs | `200 { conversationId, pinnedMessages: [{ messageId, pinnedByUserId, pinnedAt }] }`. |
| `GET /conversations/:id/messages/search?q=&cursor=&limit=` | In-conversation Arabic-normalized message search (`BR-SRC-01`) | Active participant, non-blocked, excludes `message_deletions` & `deleted_for_everyone_at` | `q` (`1..80` chars), `limit` (`1..30`) → `200 { data: MessageDto[], meta: { cursor, hasMore } }`. |
| `PATCH /conversations/:id/preferences` | Archive, unarchive, mute, unmute, pin/unpin conversation in own inbox | Active participant (updates own `conversation_participants` row only!) | Body `{ archived?: boolean, mutedUntil?: string \| null, pinned?: boolean }` → `200 { conversationId, archivedAt, mutedUntil, pinnedAt }`. |
| `POST /conversations/:id/messages/:msgId/report` | Report abusive message with legal hold (`BR-MSG-03`) | Active participant who can read `msgId`, non-duplicate per `(msgId, reporter)` | Body `{ reasonCode, details? }` → `201 { reportId, status: 'open', createdAt }`. Sets `messages.has_legal_hold = TRUE`. |
| `PATCH /privacy` *(Additive Extension — Phase 2E)* | Extend messaging privacy settings | Authenticated `safety` gate | Adds optional `whoCanSeeLastSeen?: 'friends' \| 'nobody'`, `sendReadReceipts?: boolean` (`CHAT-DEC-09`). *(Note: `whoCanCall` ships in Phase 2H Migration `012` per `CHAT-DEC-05` & `CONF-10`!)* |

#### Phase 2F — Chat Media, Voice Notes, Documents & Resumable Uploads
| Method & Path | Purpose | AuthZ & Policy | Request / Response Contract |
| :--- | :--- | :--- | :--- |
| `POST /media/uploads/init` | Start resumable chat upload session (zero 50 MB RAM buffer!) | Authenticated `write` gate + per-user quota check (`CHAT-DEC-06`) + rate limit | Body `{ scope: 'chat', mediaType: 'image'\|'video'\|'audio'\|'document', declaredSizeBytes, originalFilename, mimeHint? }` → `201 { uploadSessionId, chunkSizeBytes, expiresAt }`. |
| `PUT /media/uploads/:sessionId/chunk` | Upload binary byte slice (`Content-Range: bytes start-end/total`) | Session owner only, status `'uploading'`, strict byte bounds | Raw `application/octet-stream` chunk (`<= 5 MB`/chunk) → `200 { uploadedBytes, remainingBytes }`. |
| `POST /media/uploads/:sessionId/complete` | Assemble, validate magic bytes, strip EXIF, parse audio/video duration, hash SHA-256, enqueue fail-closed ClamAV scan (`scan_status='pending'→'scanning'→'clean'\|'quarantined'\|'scan_failed'`, `CONF-05` / `CHAT-DEC-12`) | Session owner only | Body `{ waveformPeaks?: number[], declaredDurationSeconds?: number }` → `200 { mediaAssetId, mediaType, mimeType, fileSizeBytes, width, height, durationSeconds, processingStatus, scanStatus, thumbnailReady }`. |
| `DELETE /media/uploads/:sessionId` | Cancel in-progress upload & delete temp chunks | Session owner only | `200 { aborted: true }`. |
| `GET /media/:mediaId/thumbnail` | Authorized chat image/video thumbnail download | Same ReBAC + conversation membership + fail-closed `scan_status='clean'` gate (`409 MEDIA_SCAN_PENDING` / `409 MEDIA_SCAN_FAILED` / `422 MEDIA_QUARANTINED`) as `GET /media/:mediaId` | `200 image/webp` (`Cache-Control: private, max-age=300`, `nosniff`). |
| `POST /conversations/:id/messages` *(Attachment Extension)* | Send voice note, image/video album (1..10), or document | **Accepted conversation ONLY** (unaccepted `pending_request` allows plain text only per anti-phishing/anti-malware rule; returns `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED`); verifies caller owns every `mediaAssetId`, `scope='chat'`, fail-closed **`scan_status='clean'`** (never `pending`/`scanning`/`quarantined`/`scan_failed`), unattached; size/MIME ceilings governed by approved `CHAT-DEC-06` option | Body `{ messageType: 'media'\|'voice'\|'document', bodyText?: string, attachmentIds: string[], waveformPeaks?: number[], clientMessageId }` → `201` `MessageDto` with `attachments: AttachmentDto[]`. |

#### Phase 2G — Contacts, One-Time Location (`CHAT-PD-02`), Polls (`CHAT-PD-03`), Chat-Only Events (`CHAT-PD-04`)
| Method & Path | Purpose | AuthZ & Policy | Request / Response Contract |
| :--- | :--- | :--- | :--- |
| `POST /conversations/:id/messages` *(Contact & Location Extensions)* | Send explicit Contact card or one-time Location message | **Accepted conversation ONLY** (unaccepted `pending_request` threads permit plain text only and reject rich cards with `409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED` to prevent unsolicited phishing/location/contact spam) | **Contact:** `{ messageType: 'contact', contact: { displayName, phoneE164?, username?, userId? }, confirmedByUser: true, clientMessageId }`.<br>**Location (`CHAT-PD-02`):** `{ messageType: 'location', location: { lat: -90..90, lng: -180..180, label?: string(<=120), address?: string(<=250), source: 'current_once'\|'manual_pick' }, clientMessageId }`. |
| `POST /conversations/:id/polls` | Create poll message inside conversation (`CHAT-PD-03`) | Accepted participant, non-blocked, rate-limited | Body `{ question (1..300), selectionMode: 'single'\|'multiple', options: string[] (2..10, each 1..120), isAnonymous?: boolean, allowsVoteChange?: boolean, expiresAt?: ISO8601, clientMessageId }` → `201 { message, poll }`. |
| `PUT /conversations/:id/polls/:pollId/vote` | Cast or change vote | Accepted participant, poll open (`deleted_at IS NULL`, `closed_at IS NULL`, unexpired); locks `polls(id) FOR UPDATE`; same-poll option ownership enforced both in DB (`fk_poll_votes_poll_option`, `CONF-02`) and service | Body `{ optionIds: string[] }` (`len===1` for single-choice, `1..10` distinct for multiple-choice; empty array retracts if `allowsVoteChange=true`) → `200 PollDto` (strictly omits `voters` if `isAnonymous=true`!). |
| `POST /conversations/:id/polls/:pollId/close` | Close poll early | Poll creator only (active participant, `deleted_at IS NULL`) | `200 PollDto` (`closedAt` set). |
| `GET /conversations/:id/polls/:pollId/voters` | Inspect voter breakdown | Accepted participant, `deleted_at IS NULL`; **returns `403 POLL_ANONYMOUS` if `isAnonymous=true`!** | `200 { options: [{ optionId, voters: PeerMiniDto[] }] }`. |
| `POST /conversations/:id/events` | Create chat-only event (`CHAT-PD-04`) | Accepted participant, non-blocked; **zero link to `/api/v1/events`** | Body `{ title (2..180), description? (<=2000), startsAt, endsAt?, timezoneIana, locationText?, locationLat?, locationLng?, imageMediaId?, clientMessageId }` → `201 { message, event }`. |
| `PATCH /conversations/:id/events/:eventId` | Edit chat-only event | Creator only, event `'active'` & `deleted_at IS NULL`, accepted participant | Partial update of title/desc/times/location/image → `200 ChatEventDto`. |
| `POST /conversations/:id/events/:eventId/cancel` | Cancel chat-only event | Creator only (`deleted_at IS NULL`) | `200 ChatEventDto` (`status='cancelled'`). |
| `PUT /conversations/:id/events/:eventId/rsvp` | Set attendance response | Accepted participant, event `'active'` & `deleted_at IS NULL` | Body `{ status: 'attending' \| 'maybe' \| 'not_attending' }` → `200 ChatEventDto` (updated counts + attendee list). |

#### Phase 2H — Individual 1:1 Voice & Video Calling (`CHAT-PD-01`)
| Method & Path | Purpose | AuthZ & Policy | Request / Response Contract |
| :--- | :--- | :--- | :--- |
| `POST /calls/ice-servers` | Mint short-lived Coturn HMAC-SHA1 TURN + STUN config | Authenticated active user, rate-limited (`10/min`) | `200 { ttlSeconds: 600, iceServers: [{ urls: ['stun:...', 'turn:...:3478?transport=udp', 'turns:...:443?transport=tcp'], username, credential }] }`. |
| `POST /conversations/:id/calls` | Initiate 1:1 voice or video call (`CHAT-PD-01`) — **SOLE call-initiation entrypoint (`CONF-04`)** | Accepted direct conversation, non-blocked, satisfies `callee.who_can_call` (`CHAT-DEC-05`), call rate limits (`5/min`, `30/hr`), per-conversation glare guard (`uq_calls_active_conversation`) AND cross-conversation single-active-call-per-user lock (`call_active_participants (user_id PK)` inserted in `user_id ASC` order, `CONF-03`) | Body `{ callType: 'voice' \| 'video' }` → `201 CallDto` (`status: 'ringing'`, `ringExpiresAt`). Returns `409 CALLEE_BUSY` if callee holds an active call in any conversation, or `409 CALL_ALREADY_IN_PROGRESS` on same-conversation glare / caller already in a call. |
| `GET /conversations/:id/calls` | Paginated call history for conversation | Active participant, non-blocked | `200 { data: CallDto[], meta: { cursor, hasMore } }`. |
| `GET /calls/:callId/signals/:signalId` | Fetch oversized SDP (`6,001..32,768` bytes `CHAT-REC-06` / `CONF-04` fallback) | Strictly caller or callee on the active `callId` bound session (`caller_session_id` or `callee_session_id`) | `200 { signalId, seq, kind, sdp }`. |
| `PATCH /privacy` *(Additive Extension — Phase 2H)* | Configure calling privacy policy (`CHAT-DEC-05` / `CONF-10`) | Authenticated `safety` gate | Adds optional `whoCanCall?: 'friends_only' \| 'accepted_chats' \| 'no_one'` (default `'friends_only'`, stored in Migration `012`). |

#### Phase 2I — Multi-Device Push Extension & Self-Service Data Export
| Method & Path | Purpose | AuthZ & Policy | Request / Response Contract |
| :--- | :--- | :--- | :--- |
| `POST /devices` *(Additive Extension of Existing `notifications.controller.ts:76`)* & `DELETE /devices/by-id/:deviceId` | Extend existing device registration to bind `req.auth.sessionId` and support `'web_push'`/`'apns'` + `'ios'` (zero duplicate `/devices/push-token` route!); add ID-based delete alongside existing `DELETE /devices/:token` because Web Push endpoint URLs contain `/` | Authenticated user (`user_sessions.id`) | Body `{ token, platform: 'web'\|'android'\|'ios', provider?: 'firebase'\|'apns'\|'web_push', webPushKeys?: { p256dh, auth }, deviceLabel? }` → `201 { deviceId, registered: true }`. |
| `POST /privacy/data-export` & `GET /privacy/data-export/:jobId` | Request & download user chat/account JSON export (`CHAT-DEC-10`) | Authenticated user + password/2FA confirmation, rate-limited `1 / 7 days` | `202 { jobId, status: 'queued' }` → when ready, returns short-lived session-bound download ticket. |

---

## 3. Socket.IO `/realtime` Contracts: `EXISTING` vs. `PROPOSED`

### 3.1 Existing Server → Client Events (`VERIFIED EXISTING` in `packages/shared/src/realtime.ts`)
- `dm.created` (`RealtimeDirectMessagePayload` + Phase 2B request state fields)
- `dm.read` (`RealtimeDmReadPayload` + `conversationId`, `lastReadMessageId`)
- `dm.typing` (`RealtimeDmTypingPayload` — ephemeral, `400ms` server throttle)
- `presence.changed` (`{ userId, status: 'online' | 'offline', lastSeenAt }`)
- `notification.created`, `notification.read`, `notification.read_all`
- `session.revoked`, `cache.purge`

### 3.2 Existing Client → Server Commands (`VERIFIED EXISTING` in `realtime.gateway.ts`)
- `auth:refresh { token }` — seamless JWT rotation over live socket
- `dm:typing { recipientUserId, isTyping }` — *(Phase 2C adds `restricted` + `pending_request` rejection)*
- `presence:heartbeat {}` — 30s zero-DB heartbeat
- `presence:sync {}` — returns array of currently online mutual opted-in friend IDs
- `room:join { room }` / `room:leave { room }` — social rooms (`post:*`, `reel:*`, `group:*`, `group:*:mods`)

### 3.3 Proposed Server → Client Events (`PROPOSED` — By Phase)

| Event Name | Target Rooms | Phase | Payload Summary |
| :--- | :--- | :---: | :--- |
| `message_request.created` | `user:{recipient}` | **2C** | Emitted on pending message #1 ONLY (with 1 notification per `R-02`/`C-02`). `{ conversationId, message, peer, pendingMessagesCount }`. |
| `message_request.updated` | `user:{recipient}` | **2C** | Emitted on pending messages #2–#3 (zero duplicate notifications). `{ conversationId, message, pendingMessagesCount }`. |
| `message_request.accepted` | `user:{sender}`, `user:{recipient}` | **2C** | `{ conversationId, acceptedByUserId, acceptedAt }`. |
| `message_request.rejected` | `user:{recipient}` ONLY! | **2C** | Multi-device sync for recipient ONLY — **NEVER emitted to sender** (preserves passive declined hiding!). |
| `messaging.cache_purge` | `user:{userA}`, `user:{userB}` | **2C** | Triggered inside `handleRoomEviction('bilateral_block')`: `{ peerUserId, reason: 'BILATERAL_BLOCK' }`. Client immediately wipes TanStack thread cache & closes open chat! |
| `dm.delivered` | `user:{sender}` | **2C** | `{ conversationId, messageId, deliveredAt }` when recipient socket acks receipt. |
| `dm.updated` | `user:{sender}`, `user:{recipient}` | **2E** | `{ conversationId, messageId, bodyText, editedAt, editVersion }`. |
| `dm.deleted` | `scope='everyone'`: both users; `scope='self'`: `user:{actor}` only | **2E** | `{ conversationId, messageId, scope, deletedAt }`. |
| `dm.reaction_updated` | Both accepted participants | **2E** | `{ conversationId, messageId, reactionsSummary, actorId }`. |
| `dm.pinned` | Both accepted participants | **2E** | `{ conversationId, pinnedMessages }`. |
| `conversation.updated` | `user:{actor}` (for mute/archive/pin) | **2E** | `{ conversationId, archivedAt, mutedUntil, pinnedAt }`. |
| `media.scan_completed` | `user:{owner}` | **2F** | `{ mediaAssetId, scanStatus: 'clean' \| 'quarantined' \| 'scan_failed', thumbnailReady }`. |
| `poll.updated` | Both accepted participants | **2G** | `{ conversationId, pollId, options: [{ id, voteCount }], totalVoters, closedAt }` (never includes voters if `isAnonymous=true`). |
| `chat_event.updated` | Both accepted participants | **2G** | `{ conversationId, eventId, action: 'edited'\|'cancelled'\|'rsvp_changed', event }`. |
| `call.invited` | `user:{callee}` (all sessions) | **2H** | `{ callId, conversationId, callType, caller: PeerMiniDto, ringExpiresAt }`. |
| `call.ringing` | `session:{callerSessionId}` | **2H** | `{ callId }` (confirms callee device received ring). |
| `call.accepted` | `session:{callerSessionId}` | **2H** | `{ callId, calleeSessionId }`. |
| `call.answered_elsewhere` | `user:{callee}` (sibling sessions ignore if `sessionId === self`) | **2H** | `{ callId, answeredBySessionId }` — stops ringing on other devices! |
| `call.signal` | Strictly `session:{targetSessionId}` (NEVER user-wide!) | **2H** | `{ callId, seq, kind: 'sdp_offer'\|'sdp_answer'\|'ice_candidate'\|'ice_restart', payload?, signalId?, fetchRequired? }` (`CONF-04` / `CHAT-REC-06`: hard cap `32,768`B; `>6,000`B spilled to `call_events.payload_json` + compact pointer to `session:{targetSessionId}`). |
| `call.ended` | `user:{caller}`, `user:{callee}` | **2H** | `{ callId, status, endReason, durationSeconds, summaryMessageId }`. |

### 3.4 Proposed Client → Server Commands (`PROPOSED` — Strict `CONF-04` Naming Invariant)
> **Canonical Naming Rule (`CONF-04`):** Server→Client events are strictly dot-delimited (`call.*`); Client→Server commands are strictly colon-delimited (`call:*`); call initiation is **REST-only** (`POST /api/v1/conversations/:id/calls`); ICE restarts flow exclusively through `call:signal` (`kind: 'ice_restart'`). Separate legacy/ad-hoc Socket.IO event names (`call:ice_restart`, `call:invite`, `call:sdp_offer`, `call:answered_elsewhere`, `call:ended`) are **PROHIBITED** across the entire codebase and contract suite.

- `dm:delivered { conversationId, messageId }` (**Phase 2C** — acks delivery to set `messages.delivered_at`)
- `call:ringing { callId }` (**Phase 2H** — callee device confirms ringing)
- `call:accept { callId }` (**Phase 2H** — locks `calls(id) FOR UPDATE`, binds `callee_session_id`, emits `call.accepted` + `call.answered_elsewhere`)
- `call:reject { callId, reason?: 'declined' \| 'busy' }` (**Phase 2H** — atomically deletes `call_active_participants` on terminal transition)
- `call:end { callId }` (**Phase 2H** — caller cancel during ring or either party hangup; atomically deletes `call_active_participants`)
- `call:signal { callId, seq, kind: 'sdp_offer' \| 'sdp_answer' \| 'ice_candidate' \| 'ice_restart', sdp?, candidate? }` (**Phase 2H** — server validates `callId` ownership, bound `sessionId` match, active/connecting state, monotonic `seq`, and hard `<= 32,768` UTF-8 byte SDP ceiling before relaying inline `<= 6,000`B or via `call_events` pointer strictly to `session:{peerSessionId}`!)
- `call:connected { callId }` (**Phase 2H** — transitions `connecting` → `active`, stamps `answered_at` & `last_heartbeat_at`)

### 3.5 Post-Commit Delivery Durability & Crash-Window Honesty (`CONF-09`)
- Every write endpoint persists canonical state (`messages`, `notifications` `in_app`, `polls`, `chat_events`, `calls`) inside PostgreSQL first and queues realtime broadcasts / external push side-effects exclusively via `DomainEventBus.publishAfterCommit(tx)`.
- **Explicit Durability Boundary:** On transaction `ROLLBACK`, zero events or push notifications fire. If the API process crashes (`SIGKILL` / power loss) strictly *after* PostgreSQL `COMMIT` and *before* post-commit callbacks execute, PostgreSQL rows (`messages` + `in_app` notification) remain **100% durable**, while that single live Socket.IO/`pg_notify` emit and external push dispatch are **best-effort / at-most-once**; clients recover deterministically via `GET /conversations/:id/messages?sinceId=` and `GET /conversations` on reconnect (no Outbox Worker without a separate ADR per `CHAT-DEF-05`).

---

## 4. Bilingual Error Code Registry (Key Additions)

| Error Code | HTTP | Scope | Meaning |
| :--- | :---: | :---: | :--- |
| `CONVERSATION_NOT_FOUND` / `USER_NOT_FOUND` | `404` | Existing | Uniform fail-closed BOLA & bilateral-block response |
| `MESSAGE_REQUEST_ACCEPTANCE_REQUIRED` | `409` | Existing | Recipient must explicitly accept before replying, sending rich cards, calling, or marking read (`R-12`) |
| `MESSAGE_REQUEST_ALREADY_ACCEPTED` | `409` | Existing (`REV-04a`) | Documented formally to close `REV-04a` |
| `MESSAGE_REQUEST_DECLINED` / `MESSAGE_REQUEST_PENDING_LIMIT` | `403` | Existing | Declined request or 3-message pending cap reached (`PD-02`) |
| `MESSAGING_FRIENDS_ONLY` | `403` | Existing | Asymmetric `friends_only` policy (`PD-04`) |
| `MESSAGE_EDIT_WINDOW_EXPIRED` / `MESSAGE_DELETE_WINDOW_EXPIRED` | `409` | Proposed 2E | Exceeded 15-minute window (`BR-MSG-03` / `CHAT-DEC-03`) |
| `MESSAGE_DELETED` / `PIN_LIMIT_EXCEEDED` | `409` | Proposed 2E | Action attempted on soft-deleted message (`CONF-01`) or >5 pinned messages in conversation |
| `MEDIA_QUOTA_EXCEEDED` / `MEDIA_SCAN_PENDING` / `MEDIA_SCAN_FAILED` / `MEDIA_QUARANTINED` | `409` / `422` | Proposed 2F | User quota exceeded (`CHAT-DEC-06`) or attachment fail-closed scan gate (`CONF-05`, `CHAT-DEC-12`: `pending`/`scanning`=`409`, scanner error/timeout `scan_failed`=`409`, infected `quarantined`=`422`) |
| `POLL_CLOSED` / `POLL_EXPIRED` / `POLL_ANONYMOUS` / `POLL_INVALID_OPTIONS` | `409` / `403` / `400` | Proposed 2G | Poll lifecycle, tombstone closure (`CONF-01`), anonymity, & DB/service same-poll option check (`CONF-02`) |
| `CHAT_EVENT_CANCELLED` | `409` | Proposed 2G | Editing or RSVPing a cancelled or tombstoned chat event (`CONF-01`) |
| `CALL_NOT_ALLOWED_BY_PRIVACY` | `403` | Proposed 2H | Denied by `callee.who_can_call` (`CHAT-DEC-05`) |
| `CALLEE_BUSY` / `CALL_ALREADY_IN_PROGRESS` / `CALL_INVALID_STATE` | `409` | Proposed 2H | Cross-conversation concurrency (`call_active_participants`, `CONF-03`), glare, and illegal state transitions |
| `CALL_RATE_LIMITED` | `429` | Proposed 2H | Call-initiation quota exceeded (`CHAT-DEC-08`) |
