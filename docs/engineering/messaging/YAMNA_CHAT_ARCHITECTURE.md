# YAMNA Chat System — Logical Architecture, Calling & Deployment Topology

**Document:** `docs/engineering/messaging/YAMNA_CHAT_ARCHITECTURE.md`  
**Parent Entry Point:** [`YAMNA_CHAT_SYSTEM_MASTER_SPEC.md`](./YAMNA_CHAT_SYSTEM_MASTER_SPEC.md)  
**Cross-References:** [`02_ARCHITECTURE_DESIGN.md`](./02_ARCHITECTURE_DESIGN.md) | [`YAMNA_CHAT_DATA_MODEL.md`](./YAMNA_CHAT_DATA_MODEL.md) | [`YAMNA_CHAT_API_AND_REALTIME_CONTRACTS.md`](./YAMNA_CHAT_API_AND_REALTIME_CONTRACTS.md) | [`YAMNA_CHAT_SECURITY_AND_PRIVACY.md`](./YAMNA_CHAT_SECURITY_AND_PRIVACY.md) | [`YAMNA_CHAT_TECHNOLOGY_AND_COST_MATRIX.md`](./YAMNA_CHAT_TECHNOLOGY_AND_COST_MATRIX.md) | [`YAMNA_CHAT_DECISION_REGISTER.md`](./YAMNA_CHAT_DECISION_REGISTER.md)  
**Mode:** Specification & Audit Only (Zero Code or Infrastructure Changes)  
**Date:** `2026-11-23`

---

## 1. Architectural Strategy & Preservation of YAMNA Baseline

YAMNA operates as a **Modular Monolith** (NestJS 10 / Express 4 / TypeScript + Next.js 14 / React 18 / TanStack Query v5 + PostgreSQL `pg` / PGlite + Socket.IO 4.8.1). Every new chat capability MUST plug into existing boundaries rather than duplicating infrastructure:

- **Messaging Core (`VERIFIED EXISTING` — `apps/api/src/modules/messaging/`):** `MessagingModule` (11 files) owns direct conversations, messages, read watermarks, message requests, and isolated rate limiting (`messaging_rate_limits`). Extended cleanly in Phases 2E–2G with focused services (`MessageInteractionsService`, `PollsService`, `ChatEventsService`) without creating circular module dependencies.
- **Media Pipeline (`VERIFIED EXISTING` — `apps/api/src/modules/media/`):** `MediaModule` owns `StorageAdapter`, magic-byte validation, EXIF stripping, server-side video duration inspection, `206 Partial Content` streaming, and short-lived HMAC stream tickets. Extended in Phase 2F to authorize chat attachments, add audio/document support, switch from RAM buffering to disk/presigned streaming, and introduce pluggable malware scanning & thumbnail generation.
- **Calling Module (`MISSING` — Proposed Phase 2H `apps/api/src/modules/calling/`):** Dedicated NestJS module (`CallingModule`) owning 1:1 WebRTC call state in PostgreSQL (`calls`, `call_active_participants`, `call_events`), `CallingPolicyService` (ReBAC + `who_can_call` + bilateral blocks), ephemeral Coturn TURN credential minting, and Socket.IO signaling coordination via `DomainEventBus`.
- **Realtime Transport (`VERIFIED EXISTING` — `apps/api/src/modules/realtime/`):** Single `/realtime` Socket.IO namespace authenticated by `SessionAuthenticatorService`, backed by `InProcessPubSubAdapter` (dev) or `PgListenNotifyAdapter` (multi-replica production, zero Redis).
- **Zero Premature Infrastructure:** No Redis, no Kafka, no Outbox worker, and no SFU media server until empirically measured triggers require them (`CHAT-REC-05`, `CHAT-DEF-05`, `CHAT-DEF-01`).

---

## 2. Logical System Component Diagram

```mermaid
flowchart TD
    subgraph Client["Next.js 14 / React 18 Web Client (RTL AR / LTR EN)"]
        UI["features/messaging/ UI + Call Overlay + Media/Poll/Event/Map Cards"]
        TQ["TanStack Query v5 Cache + RealtimeRecoveryCoordinator"]
        RTC["Browser WebRTC (RTCPeerConnection + getUserMedia)"]
        SIO_C["RealtimeClientManager (Socket.IO Client /realtime)"]
    end

    subgraph API["NestJS 10 Modular Monolith (@yamna/api)"]
        AUTH["AuthGuard + SessionAuthenticatorService + AuthorizationService"]
        REBAC["RebacService (Blocks, Friendships, Privacy)"]
        MSG["MessagingModule (Conversations, Messages, Requests, Interactions, Polls, ChatEvents)"]
        CALL["CallingModule [PROPOSED 2H] (Call State Machine, CallingPolicy, TURN Credential Minter)"]
        MED["MediaModule (Magic-Byte, EXIF Strip, Scan Adapter, Stream Tickets, StorageAdapter)"]
        NTF["NotificationsModule (in_app DB + VAPID/FCM/APNs Push Adapter)"]
        RT["RealtimeGateway + DomainEventBus + PresenceRegistry + PgListenNotifyAdapter"]
        RL["RateLimitService (Isolated messaging_rate_limits)"]
    end

    subgraph DataInfra["Persistence, Media & Network Infrastructure"]
        PG[("PostgreSQL 16 (Prod) / PGlite (Local Dev)")]
        OBJ[("Object Storage: S3/R2/MinIO (Prod) / LocalDisk (Dev)")]
        AV["ClamAV clamd [PROPOSED Prod]"]
        TURN["Coturn STUN/TURN Server [PROPOSED 2H]"]
        PUSH["Web Push VAPID / FCM / APNs [PROPOSED Prod]"]
    end

    UI --> TQ
    UI --> RTC
    TQ -->|HTTPS REST /api/v1| AUTH
    SIO_C <-->|WSS Socket.IO /realtime| RT
    AUTH --> MSG
    AUTH --> CALL
    AUTH --> MED
    MSG --> REBAC
    MSG --> RL
    MSG --> PG
    MSG --> NTF
    MSG --> RT
    CALL --> REBAC
    CALL --> RL
    CALL --> PG
    CALL --> RT
    CALL --> NTF
    CALL -. "HMAC Ephemeral TURN Creds" .-> TURN
    MED --> REBAC
    MED --> PG
    MED --> OBJ
    MED -. "Quarantine Scan" .-> AV
    NTF --> PG
    NTF --> RT
    NTF -. "Zero-Preview Push (PD-03)" .-> PUSH
    RT <-->|LISTEN/NOTIFY <= 7500B| PG
    RTC <==>|"DTLS-SRTP Audio/Video (Direct P2P or Relayed)"| TURN
```

---

## 3. Core Messaging & Attachment Data Flows

### 3.1 Text & Structured Message Send (`R-13` Verified 6-Step Transactional Pipeline)
1. Client generates `clientMessageId` (`[a-zA-Z0-9_-]{8,64}`) and renders optimistic bubble (`localStatus: 'sending'`).
2. `POST /api/v1/conversations/:id/messages` (or `/messages/:peerUserId`) passes `AuthGuard`, `AuthorizationService('write')`, and Zod `.strict()` schema validation.
3. `MessagingPolicyService` enforces non-self target, bilateral block check (`404 USER_NOT_FOUND`), and `PD-04` Option A (`403 MESSAGING_FRIENDS_ONLY`).
4. Inside `DatabaseService.transaction(tx)`:
   - Pre-lock idempotency fast-path (`200 OK` on hit, zero locks, zero quota).
   - `INSERT conversations ... ON CONFLICT (direct_pair_key) WHERE conversation_type = 'direct' DO NOTHING` → `SELECT conversations FOR UPDATE` → `SELECT conversation_participants ORDER BY user_id ASC FOR UPDATE`.
   - Second idempotency lookup under lock (closes concurrent first-message race).
   - Participant policy gates: explicit acceptance required (`409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED`), declined check (`403 MESSAGE_REQUEST_DECLINED`), pending cap (`<= 3`, `403 MESSAGE_REQUEST_PENDING_LIMIT`).
   - `SAVEPOINT sp_msg_quota_insert` → atomic `messaging_rate_limits` consumption (`burst` → `hourly` → `req_daily`) → `INSERT messages` (+ child rows for `message_attachments` / `polls` / `chat_events`) → defensive `23505` catch on `uq_messages_idempotency` rolling back savepoint to return original row (`200 OK`).
   - Atomic summary & `unread_count` increment + `NotificationsService.emit(..., tx)` (`PD-03` zero body preview) + `DomainEventBus.publishAfterCommit(tx)`.
5. After `COMMIT`, `DomainEventBus` fans out via `InProcessPubSubAdapter` or `PgListenNotifyAdapter` to `user:{sender}` (all sender devices) and `user:{recipient}` (all recipient devices — isolated into `message_request.created`/`updated` for pending requests).

### 3.2 Chat Attachment & Voice Note Upload-to-Delivery Flow (Proposed Phase 2F)
```mermaid
sequenceDiagram
    participant C as Sender Client
    participant API as MediaController / MediaService
    participant ST as StorageAdapter (Disk/S3)
    participant AV as ClamAV Scanner (Prod)
    participant MSG as MessagesService
    participant R as Recipient Client

    C->>API: 1. POST /media/uploads/init (type, size, filename)
    API-->>C: 201 { uploadSessionId, chunkSize, maxBytes }
    loop Resumable Chunks (Retry-Safe)
        C->>API: 2. PUT /media/uploads/:sessionId/chunk (Content-Range)
        API->>ST: Stream chunk to temp object (zero 50MB RAM buffer)
    end
    C->>API: 3. POST /media/uploads/:sessionId/complete
    API->>API: Verify magic bytes, strip EXIF, parse audio/video duration, SHA-256
    API->>ST: Finalize object + generate thumbnail (images/videos)
    API->>AV: Quarantine scan (Prod: scan_status='scanning' -> 'clean')
    API-->>C: 200 { mediaAssetId, scanStatus, durationSeconds, thumbnailReady }
    C->>MSG: 4. POST /conversations/:id/messages { messageType, attachmentIds, clientMessageId }
    MSG->>MSG: Verify ownership, scope='chat', scanStatus='clean', unattached
    MSG-->>C: 201 Message DTO + post-COMMIT dm.created
    MSG-->>R: WS dm.created (metadata only, never public URL)
    R->>API: 5. POST /media/:mediaId/stream-ticket (or GET /media/:mediaId)
    API->>API: Re-verify live session + conversation membership + bilateral block
    API-->>R: 200/206 Stream (X-Content-Type-Options: nosniff, private, no-store)
```

---

## 4. Individual Voice & Video Calling Architecture (`CHAT-PD-01`)

### 4.1 Hard Architectural Separation: WebRTC Media vs. Socket.IO Signaling
- **Media Plane (Audio & Video):** Exclusively **WebRTC (`RTCPeerConnection`)** using **DTLS-SRTP** (peer-to-peer media transport encryption — even when relayed through TURN, Coturn relays encrypted DTLS-SRTP packets opaquely and cannot decode audio/video media; note that signaling SDP fingerprints transit the trusted YAMNA server, so DTLS-SRTP is **distinct from SAS-verified messaging E2EE** per `CONF-08`!).
- **Signaling & Control Plane:** Exclusively existing **Socket.IO `/realtime`** + REST endpoints (`POST /api/v1/conversations/:id/calls`, `POST /api/v1/calls/ice-servers`, `GET /api/v1/calls/:callId/signals/:signalId`) coordinated with authoritative **PostgreSQL `calls` & `call_active_participants` state**.
- **Strict Prohibition:** Socket.IO / Node.js API servers MUST **NEVER** proxy, buffer, or transport raw audio/video RTP frames.

### 4.2 Topology Choice: P2P + STUN/TURN vs. SFU (`CHAT-REC-01`)

| Criterion | P2P WebRTC + Coturn STUN/TURN (Selected for `CHAT-PD-01`) | SFU (`mediasoup` / LiveKit) | Paid CPaaS (Twilio / Agora / Daily) |
| :--- | :--- | :--- | :--- |
| **Scope Fit (`CHAT-PD-01`: 1:1 only)** | Optimal (exact 1:1 media path, lowest latency) | Over-engineered for 1:1 | Over-engineered & vendor lock-in |
| **Direct LAN / Non-Symmetric NAT Media Cost** | Zero server bandwidth (direct peer-to-peer) | 100% of calls traverse server | 100% metered per participant-minute |
| **Symmetric NAT / Restricted Firewall Fallback** | Coturn TURN over UDP `3478` + TCP/TLS `443` (`turns:`) | Handled by SFU + TURN | Managed globally |
| **Operational Complexity** | 1 lightweight stateless Coturn VM/service | High (C++/Go media workers, autoscaling, regional routing) | Low ops, high recurring OPEX |
| **Recommendation** | **RECOMMENDED (`CHAT-REC-01`)** | **DEFERRED (`CHAT-DEF-01` — only when group calls >2 are approved)** | **REJECTED for MVP** |

### 4.3 Authoritative Call State Machine (PostgreSQL-Backed)

```mermaid
stateDiagram-v2
    [*] --> ringing: POST /conversations/:id/calls (caller initiates)
    ringing --> connecting: call:accept (callee session locked)
    ringing --> rejected: call:reject (callee declines)
    ringing --> busy: callee has active call / busy ack
    ringing --> cancelled: call:end by caller before answer
    ringing --> missed: 45s ring timeout expires
    connecting --> active: ICE connected + DTLS media flowing
    connecting --> failed: ICE failed / 20s connect timeout
    connecting --> ended: either peer hangs up
    active --> ended: either peer hangs up / block / session revoked
    active --> failed: unrecoverable ICE disconnect > 20s
    ended --> [*]
    missed --> [*]
    rejected --> [*]
    busy --> [*]
    cancelled --> [*]
    failed --> [*]
```

### 4.4 Critical Calling Edge Cases & Safeguards
1. **Cross-Conversation Single-Active-Call & Glare Handling (`CONF-03`):** Enforced jointly by `call_active_participants (user_id PRIMARY KEY)` (preventing ANY user from participating in active calls across two different conversations simultaneously, inserted in canonical `user_id ASC` order inside the call-creation `tx`) AND `uq_calls_active_conversation` (per-conversation glare guard). Simultaneous mutual calls in the same conversation yield `409 CALL_ALREADY_IN_PROGRESS` with the winning `callId`; calling a user already active in another conversation yields `409 CALLEE_BUSY`.
2. **Multi-Device Ringing & Single-Device Answer:**
   - Call creation (`POST /api/v1/conversations/:id/calls`) emits **`call.invited`** post-commit to `user:{callee}` (all active sessions of the callee).
   - When Device B1 sends `call:accept`, PostgreSQL locks `calls(id) FOR UPDATE`, verifies `status = 'ringing'`, sets `status = 'connecting'` and `callee_session_id = sessionB1`.
   - Post-commit emits **`call.accepted`** to `session:{caller_session_id}` and **`call.answered_elsewhere`** to `user:{callee}` so sibling Devices B2/B3 immediately stop ringing; all subsequent `call.signal` messages route strictly to `session:{caller_session_id}` and `session:{callee_session_id}`!
3. **Multi-Replica Ring Timeout (45s) & Stale-Call Watchdog:** Each `calls` row sets `ring_expires_at = NOW() + 45s`. A bounded multi-replica-safe sweep (`SELECT ... FROM calls WHERE status = 'ringing' AND ring_expires_at <= NOW() FOR UPDATE SKIP LOCKED LIMIT 50`, disabled in `NODE_ENV=test`) transitions expired `'ringing'` calls to `'missed'`, deletes `call_active_participants`, inserts a `call_summary` message (`"مكالمة فائتة"`), and broadcasts **`call.ended`** `{ endReason: 'timeout' }`. A matching watchdog recovers stale `'connecting'` (`> 30s`) or dead-heartbeat calls cleanly so reservations never leak.
4. **NAT Traversal & Firewall Resilience (Especially Relevant to Yemeni Mobile Networks):**
   - Mobile carrier CGNAT and corporate firewalls frequently block direct UDP P2P and non-standard ports.
   - Production Coturn MUST listen on **UDP `3478`**, **TCP `3478`**, and **TLS (`turns:`) on TCP `443`** (standard HTTPS port to bypass strict ISP/campus firewalls!).
   - Credentials MUST use **Coturn REST API ephemeral HMAC-SHA1 tokens** (`use-auth-secret`, TTL `10 minutes`, username `{expiry}:{userId}`), minted strictly via authenticated `POST /api/v1/calls/ice-servers` — **NEVER** hardcode static TURN usernames/passwords in frontend bundles!
5. **`PgListenNotifyAdapter` 7,500-Byte SDP Guard (`CHAT-REC-06` / `CONF-04`):**
   - Existing `PgListenNotifyAdapter` (`pg-listen-notify.adapter.ts:20`) caps frames at `PG_NOTIFY_MAX_BYTES = 7_500`.
   - Server enforces a hard incoming SDP cap of **`32,768` UTF-8 bytes**. Any serialized `call.signal` envelope `<= 6,000` UTF-8 bytes flows inline to `session:{targetSessionId}`; any payload `> 6,000` bytes (up to `32,768` bytes) is persisted transiently in `call_events.payload_json` (scrubbed upon call end) and signaled strictly to `session:{targetSessionId}` (NEVER user-wide rooms!) via compact pointer `call.signal { callId, seq, kind, signalId, fetchRequired: true }`, fetched over authenticated `GET /api/v1/calls/:callId/signals/:signalId`.
6. **Device Switching & Network Recovery (`CONF-04` Unified ICE Restart Contract):**
   - Mid-call microphone/camera switching uses `RTCRtpSender.replaceTrack()` (zero renegotiation, zero call drop).
   - Network handoff (Wi-Fi ↔ 4G) triggers WebRTC **ICE Restart** (`pc.createOffer({ iceRestart: true })`) signaled via the single canonical command **`call:signal`** with `{ callId, seq, kind: 'ice_restart', sdp }` (relayed as **`call.signal`** with `kind: 'ice_restart'` — NO separate `call:ice_restart` event!), with a 20-second recovery window before marking the call `'failed'` and cleaning up `call_active_participants`.
7. **Mobile Background Call Limitations:**
   - Web browsers on iOS Safari and locked Android Chrome suspend WebSockets in the background; therefore **web-only clients can only ring reliably while the tab is open/active or when woken by Web Push notification**.
   - True locked-screen native ringing requires future native mobile apps using **Apple PushKit + CallKit (iOS)** and **FCM High-Priority Data Messages + Android ConnectionService** (`CHAT-DEC-11`).
8. **Mid-Call Block or Session Revocation:**
   - Blocking a peer (`POST /blocks/:id`) or revoking a session immediately transitions any active `calls` row for that pair/session to `'ended'` (`end_reason = 'blocked' | 'session_revoked'`), deletes `call_active_participants` atomically in the same `tx`, and emits **`call.ended`** so media tears down cleanly.

---

## 5. Multi-Device, Offline & Transactional Durability Architecture

> **Verification Principle:** Observing a message appear in two tabs on the same laptop proves single-process broadcast only — it does **NOT** prove multi-device consistency across independent devices, network drops, clock skew, background suspension, or session revocation.

### 5.1 Explicit Consistency & Transactional Durability Guarantees (`CONF-09`)

| Guarantee | Mechanism | Failure / Crash-Window Honesty |
| :--- | :--- | :--- |
| **Per-Conversation Total Ordering** | Authoritative server-assigned monotonic `BIGINT` `messages.id` (never client wall clocks). | Messages sent concurrently from two devices of the same user converge to identical server order upon `dm.created` / `?sinceId=`. |
| **Idempotent Single-Persist Send Semantics** | Client-generated `clientMessageId` + `Idempotency-Key` header + `uq_messages_idempotency` (`R-13` 6-step lock + savepoint). | Offline retry or duplicate tap returns `200 OK` with original `id`; guarantees at-most-one DB row, one `in_app` notification row, and one quota unit (does NOT claim exactly-once external push delivery!). |
| **Transactional Side-Effects (`publishAfterCommit` Boundary — `CONF-09`)** | `DatabaseService.transaction(tx)` commits `messages` + `notifications` (`in_app`) atomically; `DomainEventBus.publishAfterCommit(tx)` & push dispatch execute in-process **strictly after PostgreSQL `COMMIT`** (discarded 100% on `ROLLBACK`; listener exceptions isolated from DB state). | **Explicit Crash-Window Honesty (`REV-09` / `ADR-006`):** If the Node.js API process crashes (`SIGKILL`/power loss) strictly *after* PostgreSQL `COMMIT` and *before* `executeAfterCommitCallbacks` finishes: (1) the message and `in_app` notification row remain **100% durable in PostgreSQL**; (2) that single live Socket.IO/`pg_notify` emit and external push dispatch are **dropped (best-effort / at-most-once)**; (3) connected/reconnecting clients recover deterministically via `GET ?sinceId=` + `GET /conversations`. No Persistent Outbox Worker is added without a separately approved ADR (`CHAT-DEF-05`). |
| **Cross-Device Read-State Sync** | `POST /conversations/:id/read` broadcasts `dm.read` to **both** `user:{reader}` (all reader devices) and `user:{peer}` (all peer devices), updating monotonic `last_read_message_id` (`GREATEST`) and recomputing `unread_count`. | Reading a chat on Phone immediately clears the unread badge on Desktop Web; older out-of-order read calls never regress the watermark. |
| **Duplicate Event Suppression** | Client `SeenEventIdDeduplicator` (500-entry FIFO in `realtime-client.ts`) + `clientMessageId` reconciliation (`messaging.utils.ts:66-102`) + server `id` deduplication. | Overlap between live WS delivery and `?sinceId=` catch-up yields zero duplicate bubbles. |
| **Active-Only Safe Recovery** | `RealtimeRecoveryCoordinator` catches up **only** the actively open conversation via `GET ?sinceId=` (strictly read-only, never advancing `read_at`) plus `GET /conversations` inbox summary refresh (Phase 2C fix for `C-03`). | Background cached conversations never trigger spurious unread resets or HTTP storms on reconnect. |
| **Offline Send Behavior** | Browser `offline` event (`realtime-client.ts`) immediately disconnects socket and marks UI offline. Pending drafts remain in local composer; failed sends enter explicit `localStatus: 'failed'` with 1-click idempotent retry reusing the exact same `clientMessageId`. | Never silently drops a user's composed message; never duplicates on reconnect retry. |
| **Session & Device Revocation** | `user_sessions` + `users.security_version` + `device_tokens.session_id` (`ON DELETE CASCADE`). Revoking a device fires `DomainEventBus.disconnectSession(tx, sessionId, reason)` → emits `session.revoked`, closes that socket, and disables its push token. | Stolen/logged-out device immediately loses WS, REST, media stream tickets, and push delivery without disrupting healthy sibling devices. |

---

## 6. Local Development vs. Production Architecture

### 6.1 Local Development Environment (Zero Docker Assumed)

Direct inspection of the current Windows host confirmed: **`Node.js v18.20.4`**, **`npm 10.7.0`**, and **`docker`, `ffmpeg`, `psql`, `turnserver`, `clamd`, `clamscan` are all `NOT_INSTALLED`**.

| Component | Local Dev Runtime | How to Run Locally | Limitations on `localhost` |
| :--- | :--- | :--- | :--- |
| **YAMNA API** | `tsx watch src/main.ts` (`http://localhost:4000/api/v1`) | `npm run dev:api` | Single process; `REALTIME_PUBSUB=memory` |
| **YAMNA Web** | Next.js 14 dev (`http://localhost:3000`) | `npm run dev:web` | `http://localhost` is a W3C Secure Context (allows `getUserMedia`, `navigator.geolocation`, WebCrypto) |
| **Database** | Embedded `PGlite` (`apps/api/.data/yamna-pg`, zero `psql` needed) | Automatic when `DATABASE_URL` unset | Single-connection lock (`withPgliteLock`); cannot prove multi-connection PG 16 lock contention locally |
| **Media Storage** | `LocalDiskStorageAdapter` (`apps/api/.data/media`) | Automatic | Single host disk; not shared across replicas |
| **Realtime PubSub** | `InProcessPubSubAdapter` (`memory`) | Automatic | Multi-replica `pg_notify` requires external PostgreSQL (`DATABASE_DRIVER=pg`) |
| **WebRTC Calls** | Loopback 2 browser tabs/windows on `localhost` (normal + Incognito) | Browser native WebRTC (`iceServers: []` works on loopback!) | Testing across two physical devices on LAN requires **HTTPS** (browsers block `getUserMedia` on non-localhost HTTP `192.168.x.x`!) and testing across different NATs/cellular requires public **STUN + Coturn TURN** |
| **Coturn / FFmpeg / ClamAV** | **Optional locally** (all currently `NOT_INSTALLED`) | Install native Windows FFmpeg binary or WSL/Linux Coturn/ClamAV when testing Phases 2F/2H; dev adapters fail-gracefully with explicit dev banners | Video transcoding, TURN relay fallback, and real malware signature scanning require those binaries/services (or staging environment) |
| **Push Notifications** | `NotificationsService.dispatchedPushLog` in-memory log | Automatic in dev | Real background OS notifications require HTTPS + VAPID keys / FCM / APNs |

### 6.2 Production Architecture Requirements

| Layer | Production Requirement | Key Technical & Network Details |
| :--- | :--- | :--- |
| **HTTPS / TLS Termination** | Mandatory TLS 1.3 via reverse proxy / load balancer (Nginx, Caddy, or cloud ALB) with WSS WebSocket upgrade support (`Upgrade: websocket`, sticky sessions or `pg_notify` multi-replica). | Required by browsers for WebRTC `getUserMedia`, Geolocation API, Web Push, and credential security. |
| **API Hosting** | Stateless NestJS containers/VMs running `node dist/main.js` (`NODE_ENV=production`), `DATABASE_DRIVER=pg`, `REALTIME_PUBSUB=pg_notify`, with mandatory non-default secrets (`config.ts:75-86`). | Horizontal scaling across 2+ replicas behind LB; health check on `GET /api/v1/health`. |
| **Database Hosting** | Managed or HA PostgreSQL 16+ with TLS (`sslmode=require`), connection pooling (PgBouncer transaction mode for queries + dedicated direct session connection for `LISTEN/NOTIFY`!), automated daily backups + WAL Point-in-Time Recovery (PITR). | Dedicated `pg_notify` listener connection MUST bypass PgBouncer transaction pooling! |
| **Media Storage** | S3-compatible private bucket (Cloudflare R2, AWS S3, Backblaze B2, or self-hosted MinIO) with Server-Side Encryption (SSE-S3/KMS), zero public ACLs, private API/signed delivery, lifecycle rules for temp upload chunks. | Never store production uploads on ephemeral container local disk. |
| **TURN Infrastructure** | Dedicated self-hosted **Coturn** node(s) on public static IP(s) with TLS certificate (`turns:turn.yamna.example:443`), `use-auth-secret` ephemeral credentials, `denied-peer-ip` SSRF filters (`10.0.0.0/8`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`). | Firewall ports: **UDP/TCP `3478`**, **TCP `443` / `5349`** (TLS), **UDP `49152–65535`** (media relay range). |
| **Background Processing** | Isolated worker process (same NestJS codebase running worker entrypoint) for async ClamAV scans, FFmpeg thumbnail/video transcoding, orphan media sweeps, ring-timeout sweeps, and data export jobs — backed by PostgreSQL job state (`FOR UPDATE SKIP LOCKED`, zero Redis required!). | Prevents CPU-heavy FFmpeg/AV work from starving HTTP/WebSocket event loop. |
| **Backup & Restore** | Daily encrypted PostgreSQL logical + WAL backups stored off-host, object-storage versioning/replication, and **quarterly tested restore drills** verifying all migration checksums. | Backup directory strictly outside webroot (continuing Gate `0A` discipline). |
| **Observability & Logging** | Structured JSON logs (requestId, userId, conversationId, callId — **zero message bodies, zero JWTs, zero SDP secrets**), Prometheus scrape of existing `RealtimeTelemetryService` metrics + call success/ICE failure/TURN relay ratios + PostgreSQL slow-query logs + alerting. | Monitor DB connection count, `pg_notify` gap count, upload RAM/disk, TURN bandwidth, and ClamAV queue depth. |
| **Secrets Management** | Inject `JWT_ACCESS_SECRET`, `TOKEN_HMAC_SECRET`, `TOTP_ENCRYPTION_KEY`, `DATABASE_URL`, `TURN_SHARED_SECRET`, `S3_*`, `VAPID_*` via cloud secret manager or locked root-only env vaults; zero secrets in Git. | Rotate `TURN_SHARED_SECRET` seamlessly via dual-secret support; rotate JWT/HMAC with planned session impact. |
| **Storage & Bandwidth Planning** | Size object storage by `(active_users × avg_monthly_media_MB × retention_months)` capped by per-user quotas (`CHAT-DEC-06`); size Coturn egress by `(concurrent_relayed_calls × bitrate)` where ~15–25% of global/mobile calls typically require TURN relay (~40–80 kbps voice, ~600–1,500 kbps 720p video). | Exact budget depends on target MAU and must be parameterized before launch (see [`YAMNA_CHAT_TECHNOLOGY_AND_COST_MATRIX.md`](./YAMNA_CHAT_TECHNOLOGY_AND_COST_MATRIX.md)). |
