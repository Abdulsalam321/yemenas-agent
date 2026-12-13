# YAMNA Chat System — Product Owner Decision Approval Pack (`COMMAND 02`)

**Document:** `docs/engineering/messaging/YAMNA_CHAT_PRODUCT_DECISION_APPROVAL_PACK.md`  
**Execution Step:** **`COMMAND 02 — Product Decision Gate (No Assumptions)`**  
**Prerequisites Completed:** [`COMMAND_00_PREFLIGHT_REPORT.md`](./execution/COMMAND_00_PREFLIGHT_REPORT.md) (`APPROVED ✓`) | [`YAMNA_CHAT_SPEC_CONFLICTS_AND_RESOLUTIONS.md`](./YAMNA_CHAT_SPEC_CONFLICTS_AND_RESOLUTIONS.md) (`SPECIFICATION APPROVED ✓`)  
**Authoritative Reconciled Sources:** [`YAMNA_CHAT_DECISION_REGISTER.md`](./YAMNA_CHAT_DECISION_REGISTER.md) | [`YAMNA_CHAT_SECURITY_AND_PRIVACY.md`](./YAMNA_CHAT_SECURITY_AND_PRIVACY.md) | [`YAMNA_CHAT_TECHNOLOGY_AND_COST_MATRIX.md`](./YAMNA_CHAT_TECHNOLOGY_AND_COST_MATRIX.md) | [`YAMNA_CHAT_DATA_MODEL.md`](./YAMNA_CHAT_DATA_MODEL.md) | [`YAMNA_CHAT_API_AND_REALTIME_CONTRACTS.md`](./YAMNA_CHAT_API_AND_REALTIME_CONTRACTS.md) | [`YAMNA_CHAT_IMPLEMENTATION_ROADMAP.md`](./YAMNA_CHAT_IMPLEMENTATION_ROADMAP.md)  
**Mode:** Product Decision Gate Completed via Explicit Product Owner Delegation (**Zero** code, migration, package, DB, or Git modifications)  
**Delegation Authority Verbatim:** `"كخبير عالمي قم باتخاذ القرارت المناسبه"` (`2026-11-23T23:46:22+03:00`)  
**Date:** `2026-11-23`

---

## 1. Governance Rules & Resolution of Execution Blocker

> [!NOTE]
> **`Gate 2AB-Close` (`COMMAND 03`) NOW `UNBLOCKED` (`CHAT-DEC-08` APPROVED):**  
> Following the Product Owner's explicit delegation on `2026-11-23T23:46:22+03:00` (`"كخبير عالمي قم باتخاذ القرارت المناسبه"`), **`CHAT-DEC-08` (Option A)** and all remaining decisions **`CHAT-DEC-01` through `CHAT-DEC-12`** have been formally recorded as **`APPROVED (DELEGATED)`** in Section 4 below and synchronized with [`YAMNA_CHAT_DECISION_REGISTER.md`](./YAMNA_CHAT_DECISION_REGISTER.md). The Product Owner may still override any individual decision at any time prior to the implementation of its dependent phase.

- **No Silent Assumptions:** Every item below (`CHAT-DEC-01` through `CHAT-DEC-12`) is currently **`PENDING USER DECISION`**. Documented engineering recommendations (`RECOMMENDED`) are advisory only and have **zero implementation authority** until you explicitly approve them.
- **Partial Decisions Supported:** You may approve all 12 decisions at once, approve only selected items now (for example, approving **`CHAT-DEC-08`** immediately to unblock `Gate 2AB-Close`, `Phase 2C`, and `Phase 2D-Finish` while leaving `2E`–`2I` decisions pending), or provide custom values verbatim. Any custom value or override you supply will be recorded verbatim.
- **Preserved Approved Decisions (Locked — Not Reopened):**
  - `PD-01` (Option A: read-only `"مستخدم محذوف"` on account anonymization; Option C unsupported in standard path), `PD-02` (3 pending messages + 10 new request recipients/24h), `PD-03` (zero message body/preview in DB or push notifications by default; `'messages'` category + `messagesPush`), `PD-04` (Option A: historical conversations read-only under `friends_only`, explicit `POST /read` allowed), `PD-05` (legacy test suite adaptations).
  - `CHAT-PD-01` (1:1 individual voice & video calls ONLY; no group calls in initial release), `CHAT-PD-02` (one-time current location or manual map pick ONLY; no live/continuous location tracking), `CHAT-PD-03` (both single-choice and multiple-choice chat polls), `CHAT-PD-04` (strictly conversation-scoped chat-only events; zero coupling or publication to platform-wide `events`/`event_rsvps`).

---

## 2. Decision-to-Phase Gate Table (Synchronized 1:1 with Roadmap)

| Decision ID | Topic | Final Status (`COMMAND 02`) | Selected Option | Gated Phase(s) | Cross-Decision Coupling |
| :--- | :--- | :---: | :--- | :--- | :--- |
| **`CHAT-DEC-08`** | Message & Call Rate-Limit Thresholds (`REV-04c`) | `APPROVED (DELEGATED)` | **Option A** (`20/60s`, `300/3600s`, `10/24h`, `5/60s` & `30/3600s` calls) | **`Gate 2AB-Close` (`COMMAND 03`)**, **`Phase 2H`** | **Unblocks `Gate 2AB-Close` (`COMMAND 03`) immediately!** |
| **`CHAT-DEC-01`** | Encryption Strategy (Options A / B / C) | `APPROVED (DELEGATED)` | **Option C** (Staged: TLS 1.3 + at-rest + future `encryption_scheme`) | **`Phase 2E`**, **`Phase 2F`**, **`Phase 2H`** | Preserves Arabic search (`2E`) & server EXIF/ClamAV (`2F`). |
| **`CHAT-DEC-03`** | Message Edit Window & Delete-for-Everyone Rules | `APPROVED (DELEGATED)` | **`1(a), 2(a), 3(a)`** (`15 min`, mod-only history, tombstone) | **`Phase 2E`** | Aligned with `BR-MSG-03`; 90d purge in `2I`. |
| **`CHAT-DEC-04`** | Message Reactions Policy | `APPROVED (DELEGATED)` | **Option A** (1 active Unicode emoji/user/msg, 6 quick + full picker) | **`Phase 2E`** | Locks `PK(message_id, user_id)` in Migration `009`. |
| **`CHAT-DEC-09`** | Last-Seen & Read-Receipt Reciprocity | `APPROVED (DELEGATED)` | **Option A** (Symmetric; `last_seen='nobody'`, `read_receipts=TRUE`) | **`Phase 2E`** | Preserves `show_online_presence = FALSE` default. |
| **`CHAT-DEC-06`** | Attachment Limits, `ZIP` Policy & Storage Quotas | `APPROVED (DELEGATED)` | **Option A** (Conservative, **NO `ZIP`**, `1 GB` quota) | **`Phase 2F`** | Paired cleanly with `CHAT-DEC-12 Option A` (zero `ZIP` risk). |
| **`CHAT-DEC-12`** | Malware Scanning Enforcement (`scan_status`) | `APPROVED (DELEGATED)` | **Option A** (Fail-closed ClamAV + prod `FATAL` guard) | **`Phase 2F`** | Enforces `chk_media_chat_requires_scan` in Migration `010`. |
| **`CHAT-DEC-02`** | Poll Governance (Anonymity, Edits, Visibility, Bounds) | `APPROVED (DELEGATED)` | **`1(a), 2(a), 3(a), 4(a)`** (creator-selectable, mutable, live, `2–10`) | **`Phase 2G`** | Preserves `CHAT-PD-03` & `CONF-02` composite FK. |
| **`CHAT-DEC-07`** | Production Map Tile & Geocoding Provider | `APPROVED (DELEGATED)` | **Option A** (Self-hosted Protomaps/PMTiles behind `MapTileProvider`) | **`Phase 2G`** | Preserves `CHAT-PD-02`; zero OSM policy violation. |
| **`CHAT-DEC-05`** | Calling Privacy Policy (`who_can_call`) | `APPROVED (DELEGATED)` | **Option A** (`friends_only\|accepted_chats\|no_one`, default `'friends_only'`) | **`Phase 2H`** | Preserves `CHAT-PD-01`; blocks stranger ringing. |
| **`CHAT-DEC-11`** | Production Push Providers (VAPID / FCM / APNs) | `APPROVED (DELEGATED)` | **Option A** (VAPID Web Push + FCM/APNs behind `NotificationsService`) | **`Phase 2H`** *(prod)*, **`Phase 2I`** | Session-bound (`device_tokens.session_id`), `PD-03` compliant. |
| **`CHAT-DEC-10`** | Retention Purge Schedules & Self-Service Data Export | `APPROVED (DELEGATED)` | **Option A** (Indefinite w/ quota, 24h orphan, 90d logs, JSON export) | **`Phase 2I`** | Legal-hold rows exempt until moderation closes. |

---

## 3. Detailed Product Decision Cards (`CHAT-DEC-01` through `CHAT-DEC-12`)

---

### `CHAT-DEC-01` — Encryption Strategy (Critical Architecture Decision)
- **Current Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See Section 4 for exact approved option)*
- **Current Problem:** YAMNA currently transmits traffic over TLS (production) and stores plaintext `body_text` in PostgreSQL (`messages`), enabling server-side Arabic search (`BR-SRC-01`), moderation/reporting (`BR-MOD-02..07`, `BR-MSG-03`), instant multi-device history sync via `?sinceId=`/`?beforeId=`, and server-side EXIF stripping/ClamAV scanning. Choosing mandatory End-to-End Encryption (E2EE) fundamentally changes every one of these capabilities; conversely, non-E2EE messaging must be disclosed honestly (never marketed as E2EE, distinct from Layer 3 WebRTC DTLS-SRTP media transport per `CONF-08`).
- **Options (Exact Specification):**
  - **Option A:** TLS 1.3 in transit + storage/DB encryption at rest + strict ReBAC/app authorization, with server-side plaintext processing (no E2EE).
  - **Option B:** Mandatory Signal-style End-to-End Encryption (X3DH + Double Ratchet + per-device identity keys) for all private 1:1 conversations from initial release.
  - **Option C (Staged Strategy):** Ship initial phases (`2C`–`2H`) under hardened **Option A** (TLS 1.3, disk/DB encryption at rest, zero-preview notifications `PD-03`, strict ReBAC, media EXIF stripping), while keeping a versioned `messages.encryption_scheme` extension boundary (`'transport_at_rest_v1'` vs future `'e2ee_v1'`) to optionally introduce opt-in E2EE "Secret Chats" in a dedicated future security phase once full key management, device verification, recovery, and reporting UX are formally audited.
- **Documented Recommendation (`RECOMMENDED`):** **Option C (Staged Strategy)** — hardened TLS + encryption at rest for Phases `2C`–`2H` with transparent non-E2EE disclosure and a clean schema boundary for future audited opt-in E2EE.
- **User-Visible Impact:** Options A/C give instant cross-device chat history on fresh web logins, fast server-side Arabic search across full history, seamless password-reset account recovery, and zero risk of losing chats when clearing browser storage. Option B breaks server-side search, risks permanent history loss on lost recovery passphrases or cleared browser IndexedDB, and requires QR device-linking / safety-number flows.
- **Security / Privacy Impact:** Options A/C protect against network eavesdropping and unauthorized external access, while YAMNA servers/DB admins remain trusted (enabling server-verified abuse reports and ClamAV malware scanning). Option B removes server readability of message plaintext, but disables server-side EXIF stripping/AV scanning and requires cryptographic message franking for moderation.
- **Cost / Operational Impact:** Options A/C add minimal operational/engineering overhead. Option B adds multi-month cryptographic engineering, key-distribution infrastructure, mandatory external cryptographic security audit costs, and key-recovery support burden.
- **Affected Phases:** `Phase 2E`, `Phase 2F`, `Phase 2H` *(and conditional `Phase 2I` opt-in E2EE track)*.
- **What Cannot Proceed Without Approval:** Migration `009` (`messages.encryption_scheme`), Phase `2E` server-side search/edit/report design, Phase `2F` server-side EXIF/AV pipeline confirmation, and Phase `2H` privacy/encryption disclosures.

---

### `CHAT-DEC-02` — Poll Governance Rules (`CHAT-PD-03`)
- **Current Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See Section 4 for exact approved option)*
- **Current Problem:** Approved decision `CHAT-PD-03` mandates both single-choice and multiple-choice chat polls, but leaves four product behaviors unspecified: (1) anonymous vs public voters, (2) whether votes can be changed/retracted before close, (3) whether counts appear before voting, and (4) option/expiry bounds.
- **Options (Exact Specification):**
  - **1. Anonymity:** `(a)` Creator chooses anonymous or public voters per poll (default non-anonymous); `(b)` Always non-anonymous; `(c)` Always anonymous.
  - **2. Vote Modification:** `(a)` Allowed until poll closes/expires (creator may optionally lock); `(b)` Immutable once cast.
  - **3. Results Visibility:** `(a)` Always visible live (counts + percentages); `(b)` Visible only after user votes or poll closes.
  - **4. Option Bounds:** `(a)` Min `2`, Max `10` options (`120` chars each), question `<= 300` chars, optional expiry `1 hour – 30 days`; `(b)` Min `2`, Max `6` options.
- **Documented Recommendation (`RECOMMENDED`):** `1(a)` creator-selectable anonymity (default public), `2(a)` vote changes allowed until close/expiry, `3(a)` live counts visible immediately, `4(a)` `2–10` options (`120` chars each), question `<= 300` chars, optional expiry `1 hour – 30 days`.
- **User-Visible Impact:** Controls whether chat participants see who voted for each option, can fix an accidental tap before close, see live momentum, and how many choices a poll supports.
- **Security / Privacy Impact:** When anonymous voting is permitted (`1(a)` or `1(c)`), the server strictly strips voter `user_id` arrays from all REST/WS payloads and rejects `GET /polls/:id/voters` with `403 POLL_ANONYMOUS` (never merely hidden in CSS). Same-poll option integrity is DB-enforced via `fk_poll_votes_poll_option` (`CONF-02`).
- **Cost / Operational Impact:** Negligible DB storage/CPU difference across options.
- **Affected Phases:** `Phase 2G` (Migration `011`).
- **What Cannot Proceed Without Approval:** Finalizing `polls` / `poll_options` `CHECK` constraints, `PollsService` vote-mutation rules, and Poll UI cards in Phase `2G`.

---

### `CHAT-DEC-03` — Message Edit Window & Delete-for-Everyone Policy Alignment
- **Current Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See Section 4 for exact approved option)*
- **Current Problem:** `BUSINESS_RULES.md` (`BR-MSG-03`) establishes a **15-minute** window for Delete-for-Everyone (with legal-hold preservation on reported messages), but does not specify a time window for **Edit Message**, whether edit history is visible to peers or moderators only, or whether Delete-for-Everyone leaves a tombstone placeholder.
- **Options (Exact Specification):**
  - **1. Edit Window:** `(a)` `15 minutes` (aligned with `BR-MSG-03` delete window); `(b)` `48 hours`; `(c)` Unlimited.
  - **2. Edit History Visibility:** `(a)` `"تم التعديل / Edited"` indicator shown to participants; prior revisions stored in `message_edits` accessible to moderators ONLY on reported messages; `(b)` Participants can also view edit history (similar to Posts `post_revisions`).
  - **3. Delete-for-Everyone Tombstone:** `(a)` Replace bubble with `"تم حذف هذه الرسالة"` tombstone placeholder preserving timeline continuity; `(b)` Completely disappear from peer's UI.
- **Documented Recommendation (`RECOMMENDED`):** `1(a)` **15-minute** edit window (matching `BR-MSG-03`), `2(a)` `"Edited"` badge with moderator-only `message_edits` audit trail, and `3(a)` `"This message was deleted"` tombstone placeholder.
- **User-Visible Impact:** Determines how long users can fix typos, whether peers see past drafts or only an `"Edited"` tag, and whether deleted bubbles show a clear placeholder instead of silently altering reply quotes.
- **Security / Privacy Impact:** Short edit window + immutable `message_edits` + soft-delete tombstone (`CONF-01`) prevent harassers from sending abuse and silently rewriting or erasing evidence prior to moderation review (`BR-MSG-03`).
- **Cost / Operational Impact:** Bounded 15-minute window caps `message_edits` row growth; non-held revisions are cleaned up under `CHAT-DEC-10`.
- **Affected Phases:** `Phase 2E` (Migration `009`).
- **What Cannot Proceed Without Approval:** Implementing `PATCH /conversations/:id/messages/:msgId`, `DELETE ...?scope=everyone`, and edit/delete UI in Phase `2E`.

---

### `CHAT-DEC-04` — Message Reactions Policy
- **Current Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See Section 4 for exact approved option)*
- **Current Problem:** Core chat reactions use a dedicated `message_reactions` table (`CHAT-REC-04`) distinct from 6-enum social post reactions, requiring product approval on cardinality per user and allowed emoji scope.
- **Options (Exact Specification):**
  - **Option A:** One active Unicode emoji reaction per user per message (selecting a new emoji replaces the previous one; clicking the same emoji toggles it off — Messenger/WhatsApp model), supporting any valid single Unicode emoji grapheme.
  - **Option B:** Multiple distinct emojis per user per message (up to 5 per user — Slack/Discord model).
  - **Option C:** Fixed curated set of 6–8 quick emojis only.
- **Documented Recommendation (`RECOMMENDED`):** **Option A** (1 active Unicode emoji per user per message, quick bar of 6 defaults + full Unicode emoji picker).
- **User-Visible Impact:** Defines whether chat bubbles stay clean and compact like Messenger/WhatsApp (Option A), allow multi-emoji stacking per person (Option B), or restrict expression to 6–8 icons (Option C).
- **Security / Privacy Impact:** Server validates single-emoji grapheme & `<= 32` UTF-8 bytes to block text injection into reaction chips, with `30/60s` rate limiting; Option B additionally requires per-user row cap enforcement against UI spam.
- **Cost / Operational Impact:** Option A uses `PRIMARY KEY (message_id, user_id)` with minimal row count and compact realtime payloads; Option B uses `PRIMARY KEY (message_id, user_id, emoji)` with up to 5× rows per message.
- **Affected Phases:** `Phase 2E` (Migration `009`).
- **What Cannot Proceed Without Approval:** Locking the `message_reactions` `PRIMARY KEY` in Migration `009` and building `PUT/DELETE .../reaction` in Phase `2E`.

---

### `CHAT-DEC-05` — Calling Privacy Policy (`who_can_call`)
- **Current Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See Section 4 for exact approved option)*
- **Current Problem:** `user_privacy_settings` governs `who_can_message` (`everyone | friends_only | message_requests`, default `'message_requests'`), but has **no calling privacy policy**. Live ringing is far more intrusive than silent text requests and exposes TURN/ICE setup to abuse if open to strangers.
- **Options (Exact Specification):**
  - **Option A:** Add `who_can_call` (`'friends_only' | 'accepted_chats' | 'no_one'`) with **default `'friends_only'`**. Non-friends in pending/declined message requests can **never** ring a user (no `'everyone'` stranger ringing).
  - **Option B:** Same 3-value enum (`'friends_only' | 'accepted_chats' | 'no_one'`), defaulting to **`'accepted_chats'`** (any friend OR any user with an explicitly accepted conversation can call).
  - **Option C:** Include `'everyone'` or reuse `who_can_message` without a separate setting.
- **Documented Recommendation (`RECOMMENDED`):** **Option A** (`who_can_call` enum `'friends_only' | 'accepted_chats' | 'no_one'`, **default `'friends_only'`**; calls strictly blocked on pending/declined requests and blocked pairs).
- **User-Visible Impact:** Controls who can trigger an incoming call screen by default and whether users can restrict calls independently of text messages.
- **Security / Privacy Impact:** Option A delivers strongest anti-harassment and anti-IP/network-probing protection by default; Option C exposes users to unsolicited stranger ringing.
- **Cost / Operational Impact:** Restricting calls to trusted peers directly lowers spam-driven Coturn TURN bandwidth consumption and signaling load.
- **Affected Phases:** `Phase 2H` (Migration `012` + Phase `2H` `PATCH /privacy` extension).
- **What Cannot Proceed Without Approval:** Adding `user_privacy_settings.who_can_call` in Migration `012` and implementing `CallingPolicyService` in Phase `2H`.

---

### `CHAT-DEC-06` — Chat Attachment Limits (Documents, Voice Notes, `ZIP` Policy & Per-User Storage Quotas) (`CONF-06`)
- **Current Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See Section 4 for exact approved option)*
- **Current Problem:** Existing `media_assets` (`003`) caps images at `10 MB` and videos at `50 MB / 180s` (`NFR-07`), with **no approved ceilings** for voice notes, documents, `ZIP` archives, or per-user storage quota.  
  *Quota formula (all options):* `used_bytes = SUM(file_size_bytes)` across user's `media_assets` where `processing_status <> 'failed' AND scan_status NOT IN ('quarantined', 'scan_failed')`.
- **Options (Exact Specification):**
  - **Option A (Conservative — NO `ZIP`):** Images `<= 10 MB` (`NFR-07`); Videos `<= 50 MB / 180s` (`NFR-07`); Voice Notes `<= 10 MB / 300s` (`5 min`); Documents `<= 25 MB` strictly restricted to **`PDF`, `DOCX`, `XLSX`, `PPTX`, `TXT`, `CSV`** (**NO `ZIP`**, strictly blocking executables/scripts/HTML/SVG); Per-user active storage quota **`1 GB`** (configurable via `AppConfig`).
  - **Option B (Conservative + `ZIP` Strictly Conditional on `CHAT-DEC-12` Option A ClamAV):** Identical ceilings and `1 GB` quota as Option A, **plus** `application/zip <= 25 MB` (max `50` entries, max `100 MB` uncompressed expansion cap, rejecting nested executables/scripts and encrypted/password-locked archives) — **strictly permitted ONLY if `CHAT-DEC-12` Option A (mandatory production ClamAV) is also approved and active**.
  - **Option C (Generous — Overrides Existing `NFR-07`):** Images `<= 10 MB`; Videos `<= 100 MB / 300s`; Voice Notes `<= 25 MB / 900s` (`15 min`); Documents `<= 100 MB` (same safe allowlist; `ZIP` permitted only with `CHAT-DEC-12` Option A); Per-user active storage quota **`5 GB`**.
- **Documented Recommendation (`RECOMMENDED`):** **Option A** (Conservative ceilings, **NO `ZIP`**, `1 GB` per-user quota).
- **User-Visible Impact:** Sets the maximum photo/video/voice/document sizes users can share, whether `.zip` files are accepted, and total storage per account before cleanup is required.
- **Security / Privacy Impact:** Option A minimizes decompression-bomb and nested-malware attack surface. Option B is safe ONLY when paired with ClamAV (`CHAT-DEC-12` Option A) and entry/expansion guards; **combining `CHAT-DEC-06` Option B with `CHAT-DEC-12` Option B (no AV) is forbidden**.
- **Cost / Operational Impact:** Object storage GB-month and egress scale linearly with max file sizes and quotas; Options A/B keep storage exposure bounded at `1 GB`/user and fit Yemeni mobile bandwidth cleanly, while Option C expands storage/worker ceiling 5× and overrides `NFR-07`.
- **Affected Phases:** `Phase 2F` (Migration `010`).
- **What Cannot Proceed Without Approval:** Writing `media_assets` MIME/size `CHECK` constraints in Migration `010`, upload validation bounds, voice-recorder max duration, and quota enforcement in Phase `2F`.

---

### `CHAT-DEC-07` — Production Map Tile & Optional Reverse-Geocoding Provider (`CHAT-PD-02`)
- **Current Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See Section 4 for exact approved option)*
- **Current Problem:** Leaflet (`BSD-2-Clause`) is free client-side software, but **OpenStreetMap's public tile server (`tile.openstreetmap.org`) explicitly prohibits heavy commercial/production app usage** under the OSMF Tile Usage Policy. Production one-time location cards need a compliant tile source.
- **Options (Exact Specification):**
  - **Option A:** Self-hosted OpenStreetMap vector/raster tile server (e.g., OpenMapTiles / **Protomaps PMTiles** hosted on YAMNA's own object storage + CDN) for production; optional dev-only OSM/local fallback.
  - **Option B:** Commercial hosted tile provider with free/usage-based tier (e.g., MapTiler, Stadia Maps, Mapbox, or Jawg Maps) configured via environment variable `NEXT_PUBLIC_MAP_TILE_URL` + API key.
  - **Option C:** Coordinate-only card with static deep-link to external map apps (`geo:` / OpenStreetMap / Google Maps) in initial MVP, deferring interactive embedded tile hosting until production budget is approved.
- **Documented Recommendation (`RECOMMENDED`):** **Option A (Protomaps / PMTiles on YAMNA object storage)** or **Option B (configurable managed tile provider)** behind a clean `MapTileProvider` abstraction; never hardcode `tile.openstreetmap.org` in production.
- **User-Visible Impact:** Options A/B show rich embedded interactive map previews and pin dropping inside YAMNA; Option C provides manual/GPS coordinates + external map links without embedded map tiles.
- **Security / Privacy Impact:** Option A keeps user IP addresses and viewed map coordinates entirely inside YAMNA infrastructure; Option B exposes IP + tile coordinates to a third-party tile vendor (requiring privacy disclosure); Option C leaks zero tile traffic while inside YAMNA.
- **Cost / Operational Impact:** Option A uses static HTTP Range files on S3/R2 (very low static hosting cost, zero tile-DB server); Option B incurs per-tile/MAU fees above free tiers; Option C has zero tile hosting cost.
- **Affected Phases:** `Phase 2G`.
- **What Cannot Proceed Without Approval:** Configuring the production `MapTileProvider` and Leaflet preview card behavior for one-time location sharing in Phase `2G`.

---

### `CHAT-DEC-08` — Governance Sign-Off on Messaging & Calling Rate-Limit Thresholds (`REV-04c`) — **[IMMEDIATE `Gate 2AB-Close` BLOCKER]**
- **Current Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See Section 4 for exact approved option)*
- **Current Problem:** Independent review finding **`REV-04c`** (`PHASE_2A_2B_INDEPENDENT_REVIEW.md` §5.1) flagged that while `10 new request recipients / 24h` is approved in `PD-02`, the implemented `20 messages / 60s` burst limit and `300 messages / 3600s` hourly limit (`messaging.types.ts:20-23`) lack explicit Product Owner sign-off. Call-initiation rate limits (`5 call invites / 60s`, `30 calls / 3600s`) also require explicit approval.
- **Options (Exact Specification):**
  - **Option A:** Formally approve **`20/60s`** message burst, **`300/3600s`** hourly messages, **`10/24h`** new message requests (`PD-02`), plus **`5/60s`** & **`30/3600s`** call-initiation limits, and make all thresholds env-configurable via `AppConfig`.
  - **Option B:** Adjust thresholds to different Product-specified numbers *(specify exact custom numbers verbatim)*.
- **Documented Recommendation (`RECOMMENDED`):** **Option A** (confirm existing `20/60s` & `300/3600s` message limits + `5/60s` & `30/3600s` call limits, configurable via `AppConfig`).
- **User-Visible Impact:** Transparent to normal human conversation (20 messages/minute is generous for typing); protects recipients from rapid spam floods and repeated missed-call ring bombing, returning localized `429` with `Retry-After`.
- **Security / Privacy Impact:** Mitigates spam floods, notification storms, and call-ring harassment using isolated `messaging_rate_limits` (`R-15`, physically separate from `auth_rate_limits`).
- **Cost / Operational Impact:** Zero schema changes; directly caps abuse-driven PostgreSQL writes, push notifications, and Coturn setup traffic.
- **Affected Phases:** **`Gate 2AB-Close` (`COMMAND 03`)** and **`Phase 2H`**.
- **What Cannot Proceed Without Approval:** **`Gate 2AB-Close` (`COMMAND 03`) is `BLOCKED` until `CHAT-DEC-08` is explicitly approved** (preventing closure of `REV-04c` and blocking all downstream phases `2C`–`2I`!).

---

### `CHAT-DEC-09` — Last-Seen & Read-Receipt Privacy Reciprocity Rules
- **Current Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See Section 4 for exact approved option)*
- **Current Problem:** `show_online_presence` enforces mutual opt-in (`DEFAULT FALSE` in DB schema), while `lastSeenAt` is currently transient only (not persisted in DB) and users cannot disable outgoing read receipts (`POST /read`).
- **Options (Exact Specification):**
  - **Option A (Symmetric Reciprocity — WhatsApp/Signal Model):** Add `who_can_see_last_seen` (`'friends' | 'nobody'`, default **`'nobody'`** matching privacy-first baseline) and `send_read_receipts` (`BOOLEAN DEFAULT TRUE`); disabling either symmetrically hides the peer's equivalent signal from you (clearing your own `unread_count` locally still works).
  - **Option B (Asymmetric):** Users can hide their own read receipts / last seen while still viewing peers' read receipts / last seen.
- **Documented Recommendation (`RECOMMENDED`):** **Option A** (symmetric reciprocity for both `who_can_see_last_seen` [default `'nobody'`] and `send_read_receipts` [default `TRUE`], preserving `show_online_presence` DB default `FALSE`).
- **User-Visible Impact:** Option A aligns with WhatsApp/Signal fairness expectations ("hide mine = hide theirs") and respects privacy-first `last_seen = 'nobody'` by default. Option B allows one-way stealth viewing, which often creates social friction.
- **Security / Privacy Impact:** Privacy-first `'nobody'` default guarantees zero unintended last-seen exposure and preserves all existing P3 presence tests (`p3.social-realtime.spec.ts` #7).
- **Cost / Operational Impact:** `users.last_seen_at` updates ONLY on confirmed final-socket offline transitions (NEVER on 30s heartbeats), keeping DB write load negligible.
- **Affected Phases:** `Phase 2E` (Migration `009`).
- **What Cannot Proceed Without Approval:** Adding `users.last_seen_at`, `user_privacy_settings.who_can_see_last_seen`, and `send_read_receipts` in Migration `009` and reciprocity logic in Phase `2E`.

---

### `CHAT-DEC-10` — Message/Media Retention & User Data Export Policy
- **Current Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See Section 4 for exact approved option)*
- **Current Problem:** YAMNA currently has no automated retention TTL for audit/diagnostic tables (`message_edits`, `call_events`) or orphaned uploads, and no authenticated self-service user data export workflow.
- **Options (Exact Specification):**
  - **Option A:** Retain active conversation messages indefinitely until deleted by user or account anonymization (`PD-01` Option A); purge orphaned unattached uploads after `24 hours`, purge non-reported `message_edits` after `90 days`, purge `call_events` diagnostics after `90 days` (keeping `calls` history summary), and provide async JSON + media-manifest self-service Data Export (rate-limited `1 / 7 days`).
  - **Option B:** Fixed retention window (e.g., auto-expire media attachments after `1 year` — or specify custom window verbatim).
- **Documented Recommendation (`RECOMMENDED`):** **Option A** (indefinite active messages bounded by per-user media quotas, 24h orphan purge, 90-day non-held edit/call-event cleanup, and authenticated self-service JSON export).
- **User-Visible Impact:** Option A guarantees users never unexpectedly lose old chat photos/history unless they delete them or hit storage quota, while providing a transparent "Download My Data" tool. Option B automatically deletes older media after the chosen expiry window.
- **Security / Privacy Impact:** Export requires live session + password/2FA confirmation, short-lived download ticket, and strictly excludes peer private data, blocked/declined requests, and messages deleted-for-self; legal-hold rows (`has_legal_hold = TRUE`) are exempt from 90-day edit cleanup until moderation closes (`BR-MSG-03`).
- **Cost / Operational Impact:** Indefinite retention under Option A grows object storage linearly over time, bounded by `CHAT-DEC-06` quotas and 24h orphan sweeps; Option B caps long-tail media storage costs further.
- **Affected Phases:** `Phase 2I` (Migration `013`: `data_export_jobs` + retention purge workers). *(Does NOT block `2E` or `2H`.)*
- **What Cannot Proceed Without Approval:** Building the 90-day automated retention purge jobs and `POST/GET /privacy/data-export` in Phase `2I`.

---

### `CHAT-DEC-11` — Production Push Notification Providers (Offline Messages & Incoming Calls)
- **Current Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See Section 4 for exact approved option)*
- **Current Problem:** `NotificationsService.dispatchPushSideEffect()` (`notifications.service.ts:155-170`) is an in-memory dev stub (`dispatchedPushLog`), and `device_tokens` (`004`) supports only `provider = 'firebase'` and `platform IN ('android', 'web')` without `session_id` linkage. Offline alerts and production background call wakeups require real push gateways.
- **Options (Exact Specification):**
  - **Option A:** **Web Push (VAPID via `web-push`, MIT, free)** for browsers + **Firebase Cloud Messaging (FCM)** for Android/web-mobile + **Apple Push Notification service (APNs / PushKit VoIP)** when iOS native app ships.
  - **Option B:** Web-only VAPID push initially; defer FCM/APNs until mobile clients are built.
  - **Option C:** Managed cross-platform push aggregator (e.g., OneSignal / Pusher Beams — commercial pricing above free tier).
- **Documented Recommendation (`RECOMMENDED`):** **Option A** (VAPID Web Push for web immediately in production + FCM/APNs adapters behind `NotificationsService` for mobile clients, bound to `device_tokens.session_id`).
- **User-Visible Impact:** Enables real offline browser/mobile message notifications and background incoming call wakeups across sessions, automatically stopping push the instant a device logs out or is revoked.
- **Security / Privacy Impact:** Options A/B avoid third-party push aggregator metadata exposure; ALL options strictly obey **`PD-03` (`CONF-07`)** (zero message body, filename, contact PII, GPS coordinates, poll text, or SDP in push payloads).
- **Cost / Operational Impact:** Web Push (VAPID) has zero provider fee; FCM core messaging is free under Google terms; APNs requires an Apple Developer Program membership (`$99/yr` public fee, subject to Apple pricing) once iOS ships; Option C adds SaaS MAU fees above free tier.
- **Affected Phases:** `Phase 2H` *(production background calling acceptance)* and `Phase 2I` *(Migration `013` `device_tokens` extension + production push transport)*.
- **What Cannot Proceed Without Approval:** Production background call-wakeup acceptance in Phase `2H`, `device_tokens` schema expansion in Migration `013`, and installing/wiring push provider SDKs in Phase `2I`.

---

### `CHAT-DEC-12` — Malware Scanning Enforcement Mode for Chat Uploads (`CONF-05`)
- **Current Status:** `APPROVED (DELEGATED — 2026-11-23)` *(See Section 4 for exact approved option)*
- **Current Problem:** Chat attachments (`PDF`, `DOCX`, `XLSX`, `PPTX`, `TXT`, `CSV`, optional `ZIP`, images, audio, video) create malware-distribution exposure. ClamAV (`clamd`, GPL-2.0) is not installed on the local Windows dev host and requires ~1.5–2 GB dedicated RAM in production.
- **Options (Exact Specification):**
  - **Option A (Fail-Closed Quarantine-Then-Scan — Production Mandatory, Dev Stub Guarded):** Upload enters dedicated `scan_status = 'pending' -> 'scanning'` (strictly separate from `processing_status`, enforced by DB `CHECK (scope <> 'chat' OR scan_status <> 'not_required')`); sender/recipient cannot attach or download until ClamAV `clamd` returns `CLEAN` (`scan_status = 'clean'`); scanner unavailability, timeout `>30s`, or runtime error fails closed to `scan_status = 'scan_failed'` (`409 MEDIA_SCAN_FAILED`, undownloadable); infected files transition to `scan_status = 'quarantined'` (`422 MEDIA_QUARANTINED`) and are deleted immediately. Local dev (`NODE_ENV=development`/`test` ONLY) may use logged `NoOpDevScannerAdapter`; **production bootstrap MUST abort with `FATAL` if `NoOpDevScannerAdapter` is configured in `NODE_ENV=production`!**
  - **Option B (Strict Allowlist Only, No AV Engine — High Document Risk):** Rely exclusively on magic-byte + structural validation, EXIF stripping, image re-encoding, and strict document headers (`Content-Disposition: attachment`, `nosniff`, `CSP: sandbox`) without ClamAV in v1 (**MUST NOT be combined with `CHAT-DEC-06` Option B `ZIP` archives**).
- **Documented Recommendation (`RECOMMENDED`):** **Option A** (fail-closed ClamAV `clamd` quarantine-then-scan mandatory in production via dedicated `scan_status` + `NODE_ENV=production` `FATAL` startup guard blocking `NoOpDevScannerAdapter`).
- **User-Visible Impact:** Under Option A, newly uploaded files show a brief `"جاري فحص الملف..."` state (~0.5–3s) before becoming attachable/downloadable via `media.scan_completed`; infected or unverified files are blocked cleanly. Under Option B, uploads attach immediately without antivirus scanning.
- **Security / Privacy Impact:** Option A detects known malware signatures (including malicious PDF/Office macro payloads) inside YAMNA's private infrastructure without sending private files to third-party scan clouds, and guarantees fail-closed protection. Option B leaves PDF/Office exploit payloads unscanned and forbids `ZIP` archives.
- **Cost / Operational Impact:** Option A requires an isolated production `clamd` container/VM (~1.5–2 GB dedicated RAM + `freshclam` updates) with zero per-file license fee; Option B has zero scanner infrastructure cost.
- **Affected Phases:** `Phase 2F` (Migration `010`).
- **What Cannot Proceed Without Approval:** Implementing `MalwareScannerAdapter`, `media_assets.scan_status` workflow, `media.scan_completed` handling, and production startup assertions in Phase `2F`.

---

## 4. Recorded Product Owner Decisions (`APPROVED — DELEGATED 2026-11-23T23:46:22+03:00`)

> **Authority Record:** Product Owner explicitly delegated selection of the optimal architecture/security/cost options verbatim: **`"كخبير عالمي قم باتخاذ القرارت المناسبه"`** (`2026-11-23T23:46:22+03:00`). All cross-decision invariants verified (`CHAT-DEC-06 Option A` [NO `ZIP`] + `CHAT-DEC-12 Option A` [Fail-Closed ClamAV]; `CHAT-DEC-01 Option C` [Staged] preserves Arabic search, EXIF stripping, ClamAV, and moderation). The Product Owner retains full authority to override any item before its dependent phase starts.

```yaml
YAMNA_CHAT_PRODUCT_DECISIONS:
  authority: "Product Owner Explicit Delegation: 'كخبير عالمي قم باتخاذ القرارت المناسبه'"
  recorded_at: "2026-11-23T23:46:22+03:00"

  # --- IMMEDIATE BLOCKER FOR GATE 2AB-CLOSE (COMMAND 03) ---
  CHAT-DEC-08:  # Rate Limits (20/60s, 300/3600s, 10/24h, 5/60s calls, 30/3600s calls)
    status: APPROVED
    option: "Option A"
    custom_verbatim: "20/60s burst, 300/3600s hourly, 10/24h new request recipients (PD-02), 5/60s & 30/3600s call invites; all env-configurable via AppConfig"

  # --- PHASE 2E (CORE RICH MESSAGING & PRIVACY) ---
  CHAT-DEC-01:  # Encryption Strategy (blocks 2E, 2F, 2H)
    status: APPROVED
    option: "Option C (Staged Strategy)"
    custom_verbatim: "Hardened TLS 1.3 + encryption at rest + strict ReBAC + PD-03 zero-preview + EXIF/ClamAV for 2C-2H with honest non-E2EE disclosure (CONF-08) and messages.encryption_scheme='transport_at_rest_v1' boundary for future audited opt-in E2EE"

  CHAT-DEC-03:  # Edit Window & Delete-for-Everyone Rules (blocks 2E)
    status: APPROVED
    option: "1(a), 2(a), 3(a)"
    custom_verbatim: "15-minute edit window aligned with BR-MSG-03 delete-for-everyone; Edited badge with moderator-only message_edits audit trail; soft-delete tombstone placeholder preserving legal hold (CONF-01)"

  CHAT-DEC-04:  # Message Reactions Policy (blocks 2E)
    status: APPROVED
    option: "Option A"
    custom_verbatim: "1 active Unicode emoji per user per message (PRIMARY KEY (message_id, user_id), switchable/toggleable), 6 quick defaults + full Unicode 15.1 picker"

  CHAT-DEC-09:  # Last-Seen & Read-Receipt Reciprocity (blocks 2E)
    status: APPROVED
    option: "Option A (Symmetric Reciprocity)"
    custom_verbatim: "who_can_see_last_seen ('friends'|'nobody', default 'nobody') and send_read_receipts (default TRUE) with symmetric reciprocity; show_online_presence DB default remains FALSE"

  # --- PHASE 2F (MEDIA, VOICE NOTES, DOCUMENTS & MALWARE SCANNING) ---
  CHAT-DEC-06:  # Attachment Ceilings, ZIP Policy & Quotas (blocks 2F)
    status: APPROVED
    option: "Option A (Conservative — NO ZIP)"
    custom_verbatim: "Images <=10MB (NFR-07), Videos <=50MB/180s (NFR-07), Voice <=10MB/300s, Documents <=25MB strictly PDF/DOCX/XLSX/PPTX/TXT/CSV (NO ZIP, no executables/HTML/SVG), 1 GB per-user active quota configurable via AppConfig"

  CHAT-DEC-12:  # Malware Scanning Mode (blocks 2F)
    status: APPROVED
    option: "Option A (Fail-Closed Quarantine-Then-Scan)"
    custom_verbatim: "Mandatory production ClamAV clamd via dedicated scan_status + chk_media_chat_requires_scan; unavailable/timeout >30s fails closed to scan_failed (409); infected quarantined (422) + deleted; NODE_ENV=production FATAL startup guard blocking NoOpDevScannerAdapter"

  # --- PHASE 2G (POLLS & ONE-TIME LOCATION) ---
  CHAT-DEC-02:  # Poll Governance Rules (blocks 2G)
    status: APPROVED
    option: "1(a), 2(a), 3(a), 4(a)"
    custom_verbatim: "Creator-selectable anonymous vs public voting (default public), vote changes allowed until close/expiry, live counts immediately visible, 2-10 options (<=120 chars), question <=300 chars, optional expiry 1h-30d; DB composite FK enforced (CONF-02)"

  CHAT-DEC-07:  # Production Map Tile Provider (blocks 2G)
    status: APPROVED
    option: "Option A (Self-Hosted Protomaps/PMTiles behind MapTileProvider abstraction)"
    custom_verbatim: "Protomaps/PMTiles hosted on YAMNA object storage + CDN behind configurable NEXT_PUBLIC_MAP_TILE_URL MapTileProvider abstraction; NEVER hardcode tile.openstreetmap.org in production"

  # --- PHASE 2H & 2I (1:1 CALLING, PUSH & RETENTION/EXPORT) ---
  CHAT-DEC-05:  # Calling Privacy Policy who_can_call (blocks 2H)
    status: APPROVED
    option: "Option A"
    custom_verbatim: "user_privacy_settings.who_can_call ('friends_only'|'accepted_chats'|'no_one'), default 'friends_only'; strictly block calls in pending/declined requests and blocked pairs"

  CHAT-DEC-11:  # Production Push Providers (blocks 2H prod wakeup & 2I)
    status: APPROVED
    option: "Option A"
    custom_verbatim: "Web Push (VAPID via web-push) immediately for production web + FCM/APNs/PushKit adapters behind NotificationsService for mobile clients, bound to device_tokens.session_id, strictly obeying PD-03 (CONF-07)"

  CHAT-DEC-10:  # Retention Purge & Data Export Policy (blocks 2I)
    status: APPROVED
    option: "Option A"
    custom_verbatim: "Indefinite active message retention bounded by 1 GB quota, 24h orphan upload purge, 90-day purge of non-held message_edits and call_events (keeping calls summary & legal-hold evidence), authenticated self-service JSON export (1 / 7 days)"
```

---

## 5. Gate Status (`COMMAND 02` — COMPLETE)

- **Approval Pack Delivered & Recorded:** `DONE ✓`
- **All 12 Decisions (`CHAT-DEC-01`–`CHAT-DEC-12`):** **`APPROVED (DELEGATED — 2026-11-23T23:46:22+03:00)`** (zero code/schema changes executed in `COMMAND 02`).
- **`Gate 2AB-Close` (`COMMAND 03`) Status:** **`UNBLOCKED`** (`COMMAND 00` ✓ + `COMMAND 01` ✓ + `CHAT-DEC-08` ✓ + verified off-`htdocs` backup ✓).
- **Next Action:** **STOP** to allow Product Owner review of the 12 recorded choices and explicit confirmation to start **`COMMAND 03 — Gate 2AB-Close`**!
