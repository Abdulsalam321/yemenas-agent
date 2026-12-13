# YAMNA Chat System — Logical Data Model & Schema Governance

**Document:** `docs/engineering/messaging/YAMNA_CHAT_DATA_MODEL.md`  
**Parent Entry Point:** [`YAMNA_CHAT_SYSTEM_MASTER_SPEC.md`](./YAMNA_CHAT_SYSTEM_MASTER_SPEC.md)  
**Cross-References:** [`03_DATABASE_AND_MIGRATION_DESIGN.md`](./03_DATABASE_AND_MIGRATION_DESIGN.md) | [`YAMNA_CHAT_API_AND_REALTIME_CONTRACTS.md`](./YAMNA_CHAT_API_AND_REALTIME_CONTRACTS.md) | [`YAMNA_CHAT_SECURITY_AND_PRIVACY.md`](./YAMNA_CHAT_SECURITY_AND_PRIVACY.md) | [`YAMNA_CHAT_DECISION_REGISTER.md`](./YAMNA_CHAT_DECISION_REGISTER.md)  
**Mode:** Logical Design Only — **NO executable migrations are created in this task.**  
**Date:** `2026-11-23`

---

## 1. Verified Existing Schema Baseline (Migrations `001`–`008`)

Direct inspection of `apps/api/src/db/migrations/` confirms the following tables already exist and are authoritative:

| Table | Migration | Verified Role | Status for Chat System |
| :--- | :---: | :--- | :--- |
| `users` | `001`, `004`, `006` | Identity, `account_status`, `security_version`, `full_name_normalized_ar`, `avatar_media_id`, `cover_media_id` | **REUSE** (add optional `last_seen_at` if `CHAT-DEC-09` approved) |
| `user_sessions` | `001` | Refresh-token family sessions, `user_agent`, `ip_address`, `revoked_at` | **REUSE** as authoritative multi-device session registry |
| `auth_rate_limits` | `001` | Authentication/OTP lockouts (`NFR-02`) | **DO NOT TOUCH** (physically isolated per `R-15`) |
| `user_privacy_settings` | `002` | `who_can_send_friend_requests`, `who_can_message`, `who_can_see_friends_list`, `default_post_audience`, `show_online_presence` (`DEFAULT FALSE`) | **REUSE & EXTEND** (`who_can_call`, `who_can_see_last_seen`, `send_read_receipts`) |
| `friendships`, `follows`, `blocks`, `friend_requests` | `002` | Canonical social graph & bilateral blocks | **REUSE** via `RebacService` |
| `media_assets` | `003` | Binary metadata (`storage_key`, `media_type`, `mime_type`, `file_size_bytes`, `width`, `height`, `duration_seconds`, `exif_stripped`, `processing_status`) | **REUSE & EXTEND** (add `'audio'`, `'document'`, scan status, checksum, filename, thumbnail) |
| `notifications`, `notification_preferences`, `device_tokens` | `004`, `008` | Canonical `in_app` inbox, `messages_push` (`008:100`), device push tokens | **REUSE & EXTEND** (`device_tokens` platform/provider/session linkage) |
| `events`, `event_rsvps` | `005` | Platform-wide public/community Events | **DO NOT REUSE** (`CHAT-PD-04` strictly forbids coupling chat events to global events) |
| `direct_messages` | `005` | Legacy 1:1 DM table preserved as read-only rollback safety baseline by `008` | **DEPRECATED** (read-only safety baseline until post-cutover retirement) |
| `conversations` | `008:22-35` | Direct/group conversation root (`direct_pair_key`, `last_message_id`, `last_message_at`) | **REUSE** |
| `conversation_participants` | `008:38-59` | Per-member `request_status`, `last_read_message_id`, `last_read_at`, `unread_count`, `muted_until`, `archived_at`, `pinned_at` | **REUSE & EXTEND** (existing mute/archive/pin columns already present!) |
| `messages` | `008:62-79` | Normalized messages (`body_text`, `client_message_id`, `media_asset_id`, `reply_to_message_id`, `delivered_at`, `legacy_read_at`, `edited_at`, `deleted_for_everyone_at`) | **REUSE & EXTEND** |
| `message_deletions` | `008:82-87` | Per-user delete-for-self (`PRIMARY KEY (message_id, user_id)`) | **REUSE** |
| `messaging_rate_limits` | `008:90-96` | Distributed atomic messaging/calling quota buckets (`bucket_key`, `request_count`, `window_expires_at`) | **REUSE** (extend key prefix allowlist for call invites when Phase 2H ships) |

---

## 2. Schema Reuse & Anti-Duplication Decisions

1. **Zero Duplicate File Registries:** Chat images, videos, voice notes, documents, and chat-event cover images MUST reference `media_assets.id` through `message_attachments` (and `chat_events.image_media_id`). Never store large binary blobs (`BYTEA`) inside PostgreSQL.
2. **Zero Duplicate Mute/Archive/Pin Tables:** `conversation_participants` (`008:52-54`) ALREADY contains `muted_until`, `archived_at`, and `pinned_at`. Implement archive/mute/pin directly on these columns with targeted partial indexes.
3. **Zero Duplicate Delete-for-Self Tables:** `message_deletions` (`008:82-87`) ALREADY exists and must be reused verbatim.
4. **Zero Coupling to Platform Events (`CHAT-PD-04`):** Chat-only events MUST live in dedicated `chat_events` and `chat_event_attendees` tables referencing `conversations(id)` and `messages(id)`, completely isolated from `005` `events` and `event_rsvps`.
5. **Dedicated `message_reactions` Table (`CHAT-REC-04`):** Do NOT reuse `003` `reactions` because `reactions` enforces `target_type IN ('post','comment')` with fixed 6 social enums and lacks a foreign key to `messages(id)`.
6. **Zero Duplicate Rate-Limit Tables:** Extend `messaging_rate_limits` key-pattern governance to accept `call:invite_min:*` and `call:invite_hr:*` in Phase 2H rather than creating a third rate-limit table.

---

## 3. Unified Logical Entity-Relationship Diagram

```mermaid
erDiagram
    users ||--o{ conversation_participants : participates
    conversations ||--o{ conversation_participants : has
    conversations ||--o{ messages : contains
    messages ||--o{ messages : replies_to
    messages ||--o{ message_deletions : hidden_for
    messages ||--o{ message_attachments : attaches
    media_assets ||--o{ message_attachments : backs
    messages ||--o{ message_reactions : receives
    messages ||--o{ message_edits : revised_by
    messages ||--o| message_forwards : provenance
    conversations ||--o{ conversation_pinned_messages : pins
    messages ||--o| conversation_pinned_messages : pinned_as
    messages ||--o| polls : embeds_poll
    polls ||--o{ poll_options : offers
    polls ||--o{ poll_votes : collects
    poll_options ||--o{ poll_votes : selected_in
    messages ||--o| chat_events : embeds_event
    chat_events ||--o{ chat_event_attendees : tracks_rsvp
    conversations ||--o{ calls : hosts
    calls ||--o{ call_active_participants : reserves_users
    users ||--o| call_active_participants : at_most_one_active_call
    calls ||--o{ call_events : logs_state
    messages ||--o{ message_reports : reported_in
    users ||--o{ user_sessions : authenticates
    user_sessions ||--o{ device_tokens : binds_push
```

---

## 4. Detailed Entity Specifications

> **Dual-Compatibility Constraint:** All proposed constraints and indexes must remain compatible with both **PostgreSQL 16+** and **PGlite** (avoid `CREATE INDEX CONCURRENTLY` inside transactional migration files and avoid `INCLUDE (...)` covering clauses unless guarded, consistent with `008_messaging_normalized_schema.sql`).

---

### 4.1 `messages` (Additive Evolution of Existing `008` Table)
- **Purpose:** Authoritative append-ordered log of all conversation items (text, media, voice, document, contact card, one-time location, poll anchor, chat-event anchor, call system summary).
- **Existing Key Fields (`008:62-79`):** `id` (BIGINT PK), `conversation_id` (FK → `conversations`), `sender_user_id` (FK → `users`), `body_text` (`TEXT`), `client_message_id` (`VARCHAR(64)`), `media_asset_id` (legacy single-asset FK, kept for backward compatibility during transition to `message_attachments`), `reply_to_message_id` (FK → `messages` `ON DELETE SET NULL`), `delivered_at`, `legacy_read_at`, `edited_at`, `deleted_for_everyone_at`, `created_at`.
- **Proposed Additive Fields:**
  - `message_type VARCHAR(20) NOT NULL DEFAULT 'text'` — `CHECK (message_type IN ('text', 'media', 'voice', 'document', 'contact', 'location', 'poll', 'event', 'call_summary', 'system'))`.
  - `body_normalized_ar TEXT` — normalized Arabic text (`normalizeArabic`) for fast in-conversation message search (`BR-SRC-01`).
  - `structured_payload_json JSONB` — strictly validated schema-bound payload for `contact`, `location`, and `call_summary` messages (e.g., location `{ lat, lng, label, address, source }`, contact `{ displayName, phoneE164?, username?, userId? }`).
  - `encryption_scheme VARCHAR(30) NOT NULL DEFAULT 'transport_at_rest_v1'` — forward-compatible boundary for `CHAT-DEC-01` Option C (`'transport_at_rest_v1' | 'e2ee_v1'`).
  - `edit_version INTEGER NOT NULL DEFAULT 0 CHECK (edit_version >= 0)`.
  - `deleted_for_everyone_by BIGINT REFERENCES users(id) ON DELETE SET NULL`.
  - `has_legal_hold BOOLEAN NOT NULL DEFAULT FALSE` — set `TRUE` atomically when an open `message_reports` row exists (`BR-MSG-03`).
- **Relationships:** Belongs to `conversations(id)` (`ON DELETE CASCADE`); self-references `reply_to_message_id` (`ON DELETE SET NULL`, application-enforced same-conversation invariant).
- **Constraints:**
  - Replace `chk_messages_body_or_media` with type-aware invariant: text messages require trimmed `body_text` `1..2000` chars; `contact`/`location`/`call_summary` require `structured_payload_json IS NOT NULL`; `poll`/`event` backed by child table inserted in same transaction; `media`/`voice`/`document` backed by `media_asset_id` or `message_attachments` (enforced transactionally in application + trigger/constraint).
  - `deleted_for_everyone_at IS NULL OR deleted_for_everyone_by IS NOT NULL`.
- **Unique Indexes:** Existing `uq_messages_idempotency ON messages (conversation_id, sender_user_id, client_message_id) WHERE client_message_id IS NOT NULL`.
- **Query Indexes:**
  - Existing `idx_messages_conv_id_desc ON messages (conversation_id, id DESC)`.
  - Proposed `idx_messages_conv_type_id ON messages (conversation_id, message_type, id DESC)` (for media/files/links gallery filtering).
  - Proposed `idx_messages_conv_search_ar ON messages USING GIN (to_tsvector('simple', COALESCE(body_normalized_ar, '')))` (or `pg_trgm` where installed; in PGlite/PG16 standard `to_tsvector('simple', ...)` is natively built-in with zero extensions!).
- **Deletion Behavior:** Delete-for-self inserts into `message_deletions` (original row untouched). Delete-for-everyone (within 15 min per `BR-MSG-03`) sets `deleted_for_everyone_at = NOW()`, `deleted_for_everyone_by = actor`; if `has_legal_hold = FALSE`, scrubs `body_text = NULL`, `body_normalized_ar = NULL`, `structured_payload_json = NULL` and marks exclusive attachments eligible for orphan purge; if `has_legal_hold = TRUE`, hides content from participants in API projection while retaining encrypted/sealed evidence snapshot until moderation closure.
- **Retention Behavior:** Active messages retained per `CHAT-DEC-10`; anonymized-sender rows retained as read-only (`PD-01` Option A).
- **Transaction Boundaries:** Created inside single ACID `tx` following the canonical `R-13` 6-step lock ordering: `conversations(C) FOR UPDATE` → `conversation_participants(C, user_id ASC) FOR UPDATE` → `SAVEPOINT sp_msg_quota_insert` → `messaging_rate_limits` → `INSERT messages` (+ child rows) → `notifications.emit(..., tx)` → `publishAfterCommit(tx)`.

---

### 4.2 `message_attachments` (NEW — Phase 2F)
- **Purpose:** Associates 1..N `media_assets` (images, videos, voice notes, documents) with a single message, supporting captions, multi-image albums (up to 10 items), voice waveforms, and display ordering without duplicating `media_assets`.
- **Key Fields:**
  - `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`
  - `message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE`
  - `media_asset_id BIGINT NOT NULL REFERENCES media_assets(id) ON DELETE RESTRICT`
  - `attachment_kind VARCHAR(15) NOT NULL CHECK (attachment_kind IN ('image', 'video', 'voice', 'document'))`
  - `sort_order SMALLINT NOT NULL DEFAULT 0 CHECK (sort_order >= 0 AND sort_order < 10)`
  - `display_name VARCHAR(255)` (sanitized user-facing filename for documents; NEVER used as filesystem path!)
  - `waveform_peaks SMALLINT[]` (optional bounded array `<= 64` normalized amplitude samples `0..100` for voice note UI)
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **Relationships:** Many-to-one to `messages(id)` and `media_assets(id)`.
- **Constraints:** `UNIQUE (message_id, media_asset_id)`, `UNIQUE (message_id, sort_order)`, `waveform_peaks IS NULL OR array_length(waveform_peaks, 1) <= 64`.
- **Unique Indexes:** `uq_msg_attachments_pair (message_id, media_asset_id)`, `uq_msg_attachments_order (message_id, sort_order)`.
- **Query Indexes:** `idx_msg_attachments_media (media_asset_id)` (critical for `MediaService.authorizeMediaAsset` O(log N) lookup!), `idx_msg_attachments_msg (message_id, sort_order ASC)`.
- **Deletion & Retention:** Soft-deleting a parent message (`deleted_for_everyone_at`) does NOT trigger `ON DELETE CASCADE`; if `has_legal_hold = FALSE`, exclusive unshared attachments are queued for orphan cleanup once unreferenced; if `has_legal_hold = TRUE`, attachments remain sealed for moderation until closure (`BR-MSG-03`). `ON DELETE CASCADE` on `message_attachments` executes ONLY during administrative hard-purge after legal hold clears. Orphan cleanup sweeps `media_assets` with zero remaining references across `post_media`, `stories`, `events`, `users`, `reels`, `message_attachments`, `messages.media_asset_id`, and `chat_events.image_media_id`.
- **Transaction Boundaries:** Inserted in the same `tx` as `messages` after verifying caller owns every `media_asset_id`, `scope = 'chat'`, **`scan_status = 'clean'`** (fail-closed — never `'pending'`, `'scanning'`, `'quarantined'`, or `'scan_failed'`), and asset is not already bound to another private conversation (preventing cross-conversation IDOR attachment stealing!).

---

### 4.3 `media_assets` & `media_upload_sessions` (EXTEND `003` + NEW Resumable Upload Tracker — Phase 2F)
- **Purpose:** Canonical storage registry for all platform & chat binaries (`StorageAdapter` metadata only; zero large blobs in DB) plus chunked resumable upload sessions for unstable mobile networks.
- **Additive Fields on Existing `media_assets` (`003:9-31`):**
  - Expand `media_type` CHECK to `IN ('image', 'video', 'audio', 'document')`.
  - Expand `mime_type` CHECK to include safe voice (`audio/webm`, `audio/ogg`, `audio/mp4`, `audio/mpeg`) and approved documents per **`CHAT-DEC-06`** (Option A recommended: `application/pdf`, `text/plain`, `text/csv`, `DOCX`, `XLSX`, `PPTX` — NO `ZIP`; Option B adds `application/zip` strictly conditional on `CHAT-DEC-12` Option A ClamAV scanning; NEVER allow executables, scripts, HTML, or SVG).
  - Expand `file_size_bytes` CHECK for `'audio'` and `'document'` strictly per approved **`CHAT-DEC-06`** option (Option A recommended: `'audio' <= 10 MB / 300s`, `'document' <= 25 MB`; existing `'image' <= 10 MB` & `'video' <= 50 MB / 180s` preserved unless Option C explicitly overrides `NFR-07`).
  - `original_filename VARCHAR(255)` (sanitized display name only).
  - `checksum_sha256 CHAR(64)` (computed server-side for integrity verification).
  - `processing_status` (`'uploaded' | 'ready' | 'failed'`) remains strictly the media container/thumbnail processing state (preserving existing `003` posts/reels behavior).
  - `scan_status VARCHAR(20) NOT NULL DEFAULT 'not_required' CHECK (scan_status IN ('not_required', 'pending', 'scanning', 'clean', 'quarantined', 'scan_failed'))` — owns malware scanning exclusively! Existing pre-`010` `'general'` media rows backfill to `'not_required'`.
  - **Fail-Closed DB Invariant (`CONF-05`):** `CONSTRAINT chk_media_chat_requires_scan CHECK (scope <> 'chat' OR scan_status <> 'not_required')` — makes it impossible at the database layer for any `scope = 'chat'` asset to bypass scanning. Chat upload completion ALWAYS inserts with `scope = 'chat', scan_status = 'pending'`.
  - `thumbnail_storage_key TEXT` (optional server-generated WebP/JPEG thumbnail key; never exposed as raw path).
  - `scope VARCHAR(20) NOT NULL DEFAULT 'general' CHECK (scope IN ('general', 'chat'))` (enables strict isolation so chat media is never accidentally reused in public posts without explicit re-upload).
  - `expires_if_unattached_at TIMESTAMPTZ` (24-hour orphan sweep target).
- **New Companion Entity `media_upload_sessions` (Resumable Uploads):**
  - `id UUID PRIMARY KEY`, `owner_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE`, `declared_media_type`, `declared_size_bytes`, `chunk_size_bytes`, `uploaded_bytes`, `storage_temp_key`, `status ('uploading' | 'assembling' | 'completed' | 'aborted' | 'expired')`, `media_asset_id BIGINT REFERENCES media_assets(id)`, `expires_at TIMESTAMPTZ NOT NULL`, `created_at`.
  - Indexes: `idx_media_upload_sessions_owner (owner_user_id, status)`, `idx_media_upload_sessions_expires (expires_at) WHERE status = 'uploading'`.
- **Deletion & Retention:** Unattached `media_assets` (`expires_if_unattached_at < NOW()` and 0 referencing rows), `'quarantined'` / `'scan_failed'` expired binaries, and expired `media_upload_sessions` are deleted from both `StorageAdapter` and DB by bounded periodic cleanup worker. User storage quota computed via `SELECT COALESCE(SUM(file_size_bytes), 0) FROM media_assets WHERE owner_user_id = $1 AND processing_status <> 'failed' AND scan_status NOT IN ('quarantined', 'scan_failed')`.

---

### 4.4 `message_reactions` (NEW — Phase 2E)
- **Purpose:** Stores per-user Unicode emoji reactions on individual messages.
- **Key Fields:** `message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE`, `user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE`, `emoji VARCHAR(32) NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
- **Constraints:**
  - Under recommended `CHAT-DEC-04` Option A: `PRIMARY KEY (message_id, user_id)` (1 active emoji per user per message; upsert switches emoji, delete removes).
  - *(If `CHAT-DEC-04` Option B is chosen instead: `PRIMARY KEY (message_id, user_id, emoji)` + application cap <= 5 per user.)*
  - `CHECK (OCTET_LENGTH(emoji) BETWEEN 1 AND 32)`.
- **Query Indexes:** `idx_msg_reactions_message (message_id, emoji)`.
- **Deletion & Retention:** Cascades automatically when `message` or `user` is deleted. Blocked/removed when message is deleted-for-everyone.
- **Transaction Boundaries:** Verify active conversation membership + non-blocked + accepted request status + message not deleted-for-everyone → UPSERT/DELETE `message_reactions` → recompute reaction summary → `publishAfterCommit(tx, 'dm.reaction_updated')`.

---

### 4.5 `message_edits` (NEW — Phase 2E)
- **Purpose:** Immutable append-only audit trail of message text edits (supports moderation evidence `BR-MOD-07` and prevents post-report tampering).
- **Key Fields:** `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`, `message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE`, `editor_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE`, `previous_body_text TEXT NOT NULL`, `edit_version INTEGER NOT NULL CHECK (edit_version >= 1)`, `edited_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
- **Constraints:** `UNIQUE (message_id, edit_version)`.
- **Query Indexes:** `idx_msg_edits_message (message_id, edit_version DESC)`, `idx_msg_edits_retention (edited_at)`.
- **Deletion & Retention:** Retained for `90 days` (`CHAT-DEC-10`) unless `messages.has_legal_hold = TRUE`, in which case preserved until moderation closure.
- **Transaction Boundaries:** Lock `messages(id) FOR UPDATE` → verify `sender_user_id = auth.userId`, `message_type = 'text'`, `deleted_for_everyone_at IS NULL`, `NOW() - created_at <= INTERVAL '15 minutes'` (`CHAT-DEC-03`) → `INSERT message_edits` → `UPDATE messages SET body_text, body_normalized_ar, edit_version = edit_version + 1, edited_at = NOW()` → `publishAfterCommit(tx, 'dm.updated')`.

---

### 4.6 `message_forwards` (NEW — Phase 2E)
- **Purpose:** Records message forwarding metadata cleanly without leaking the original private sender's identity to third parties, while enabling anti-viral forward-chain throttling (e.g., marking "Frequently Forwarded" at depth >= 5).
- **Key Fields:** `message_id BIGINT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE`, `source_message_id BIGINT REFERENCES messages(id) ON DELETE SET NULL`, `forward_depth SMALLINT NOT NULL DEFAULT 1 CHECK (forward_depth >= 1)`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
- **Constraints:** Application verifies viewer is authorized to read `source_message_id` (and not deleted-for-self/everyone, and not blocked) before creating the forwarded copy; target message gets a fresh `body_text` copy and cloned attachment reference (or newly authorized chat copy) so deleting the original does not silently corrupt the forward, while NEVER exposing `source_message.sender_user_id` or `source_conversation_id` to the new recipient!
- **Query Indexes:** `idx_msg_forwards_source (source_message_id) WHERE source_message_id IS NOT NULL`.
- **Deletion & Retention:** Cascades with target `message_id`; `source_message_id` becomes `NULL` if source message is hard-purged.
- **Transaction Boundaries:** Executed inside the standard `sendMessage` ACID transaction (counts toward sender's `messaging_rate_limits` quotas and `PD-02` pending-request caps!).

---

### 4.7 `conversation_pinned_messages` (NEW — Phase 2E)
- **Purpose:** Tracks messages pinned to the top banner of a conversation (up to `5` pinned messages per conversation).
- **Key Fields:** `conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE`, `message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE`, `pinned_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL`, `pinned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`, `PRIMARY KEY (conversation_id, message_id)`.
- **Constraints:** Message must belong to `conversation_id` and have `deleted_for_everyone_at IS NULL`; max 5 pinned messages per conversation enforced under `conversations(id) FOR UPDATE` lock.
- **Query Indexes:** `idx_conv_pinned_order (conversation_id, pinned_at DESC)`.
- **Deletion & Retention:** Automatically removed on `messages` delete-for-everyone or cascade delete.
- **Transaction Boundaries:** Lock `conversations(id) FOR UPDATE` → verify accepted participant & not blocked → verify message belongs to conversation & not deleted → enforce cap <= 5 → INSERT/DELETE → `publishAfterCommit(tx, 'dm.pinned')`.

---

### 4.8 `polls`, `poll_options`, `poll_votes` (NEW — Phase 2G, `CHAT-PD-03`)
- **Purpose:** Conversation-scoped polls supporting both **single-choice** and **multiple-choice** voting (`CHAT-PD-03`), embedded inside a conversation message (`messages.message_type = 'poll'`).
- **`polls` Key Fields:**
  - `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`
  - `conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE`
  - `message_id BIGINT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE`
  - `creator_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE`
  - `question VARCHAR(300) NOT NULL CHECK (CHAR_LENGTH(TRIM(question)) >= 1)`
  - `selection_mode VARCHAR(10) NOT NULL CHECK (selection_mode IN ('single', 'multiple'))` (`CHAT-PD-03`)
  - `is_anonymous BOOLEAN NOT NULL DEFAULT FALSE` (`CHAT-DEC-02`)
  - `allows_vote_change BOOLEAN NOT NULL DEFAULT TRUE` (`CHAT-DEC-02`)
  - `expires_at TIMESTAMPTZ` (optional; max 30 days from creation)
  - `closed_at TIMESTAMPTZ`, `closed_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL`
  - `deleted_at TIMESTAMPTZ` (stamped atomically when the parent `message` is soft-deleted via delete-for-everyone; preserves `polls` / `poll_options` / `poll_votes` rows for audit & `message_reports` legal hold!)
  - `total_voters INTEGER NOT NULL DEFAULT 0 CHECK (total_voters >= 0)`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **`poll_options` Key Fields:**
  - `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`
  - `poll_id BIGINT NOT NULL REFERENCES polls(id) ON DELETE CASCADE`
  - `option_index SMALLINT NOT NULL CHECK (option_index >= 0 AND option_index < 10)`
  - `label VARCHAR(120) NOT NULL CHECK (CHAR_LENGTH(TRIM(label)) >= 1)`
  - `vote_count INTEGER NOT NULL DEFAULT 0 CHECK (vote_count >= 0)`
  - `UNIQUE (poll_id, option_index)`
  - **`CONSTRAINT uq_poll_options_poll_id_id UNIQUE (poll_id, id)`** (`CONF-02` — enables DB-enforced composite foreign key from `poll_votes` proving every vote's `option_id` belongs to the exact same `poll_id`!)
- **`poll_votes` Key Fields:**
  - `poll_id BIGINT NOT NULL`
  - `option_id BIGINT NOT NULL`
  - `user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `PRIMARY KEY (poll_id, user_id, option_id)` (prevents duplicate votes on the same option in DB!)
  - **`CONSTRAINT fk_poll_votes_poll_option FOREIGN KEY (poll_id, option_id) REFERENCES poll_options (poll_id, id) ON DELETE CASCADE`** (`CONF-02` — mathematically impossible at the PostgreSQL/PGlite level for a vote row to cross-reference an option belonging to another poll! Migration `011.rollback.sql` drops `poll_votes` → `poll_options` → `polls` in strict dependency order.)
- **Constraints & Concurrency Guarantees:**
  - **Same-poll option integrity (`CONF-02`):** Enforced both in DB by `fk_poll_votes_poll_option` (`(poll_id, option_id) → poll_options(poll_id, id)`) and in `PollsService` (`400 POLL_INVALID_OPTIONS`).
  - **Single-choice enforcement:** Under `SELECT ... FROM polls WHERE id = $1 FOR UPDATE`, voting in `'single'` mode deletes any existing `poll_votes` row for `(poll_id, user_id)` before inserting the new `(poll_id, option_id, user_id)`.
  - **Multiple-choice enforcement:** Accepts an array of distinct `optionIds` belonging strictly to `poll_id`, replaces user's prior selection atomically under `polls(id) FOR UPDATE`.
  - **Vote count consistency:** Recompute `poll_options.vote_count` and `polls.total_voters` (`COUNT(DISTINCT user_id)`) inside the same `FOR UPDATE` transaction so concurrent votes NEVER drift!
- **Query Indexes:** `idx_polls_conversation (conversation_id, id DESC)`, `idx_poll_options_poll (poll_id, option_index ASC)`, `uq_poll_options_poll_id_id (poll_id, id)`, `idx_poll_votes_option (option_id, created_at ASC)`, `idx_poll_votes_user (poll_id, user_id)`.
- **Deletion & Retention (`CONF-01` — Soft-Delete Tombstone vs. Hard Purge):**
  - **User Delete-for-Everyone (`<= 15 min`, soft-delete tombstone):** NEVER executes physical `DELETE FROM messages`! Inside the same `tx` as `UPDATE messages SET deleted_for_everyone_at = NOW()`, locks `polls` (`FOR UPDATE`), sets `polls.closed_at = COALESCE(polls.closed_at, NOW())`, `polls.closed_by_user_id = actor`, and `polls.deleted_at = NOW()`. All poll/option/vote rows remain intact in PostgreSQL (preserving `message_reports` legal hold & audit evidence), while participant API projections render a tombstoned message (`deletedForEveryone: true`, `poll: null`) and reject subsequent votes/reads with `409 POLL_CLOSED` / `404`.
  - **User Delete-for-Self:** Inserts into `message_deletions` only; hides the poll locally for that user without closing the poll or altering tallies for the peer.
  - **Physical `ON DELETE CASCADE`:** Applies ONLY to administrative hard-purge of a conversation strictly AFTER `has_legal_hold = FALSE` and zero `message_reports` rows exist (`message_reports.message_id` uses `ON DELETE RESTRICT`!).
- **Transaction Boundaries:** Poll creation runs inside `sendMessage` ACID `tx` (creating `messages` + `polls` + `poll_options`). Voting locks `polls(id) FOR UPDATE` → checks accepted conversation membership, non-blocked, `deleted_at IS NULL`, not closed, not expired → applies vote delta → recomputes counts → `publishAfterCommit(tx, 'poll.updated')`.

---

### 4.9 `chat_events` & `chat_event_attendees` (NEW — Phase 2G, `CHAT-PD-04`)
- **Purpose:** Strictly conversation-scoped events shared inside a chat (`messages.message_type = 'event'`). **Zero foreign keys, queries, feeds, or sync to platform-wide `005` `events` / `event_rsvps` (`CHAT-PD-04`).**
- **`chat_events` Key Fields:**
  - `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`
  - `conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE`
  - `message_id BIGINT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE`
  - `creator_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL`
  - `title VARCHAR(180) NOT NULL CHECK (CHAR_LENGTH(TRIM(title)) >= 2)`
  - `description TEXT CHECK (description IS NULL OR CHAR_LENGTH(description) <= 2000)`
  - `starts_at TIMESTAMPTZ NOT NULL`
  - `ends_at TIMESTAMPTZ CHECK (ends_at IS NULL OR ends_at > starts_at)`
  - `timezone_iana VARCHAR(64) NOT NULL DEFAULT 'Asia/Aden'` (validated against IANA TZ list; `starts_at`/`ends_at` stored canonically in UTC `TIMESTAMPTZ` and rendered using creator's/viewer's TZ!)
  - `location_text VARCHAR(180)` (optional free-text place)
  - `location_lat DOUBLE PRECISION CHECK (location_lat IS NULL OR (location_lat >= -90 AND location_lat <= 90))`
  - `location_lng DOUBLE PRECISION CHECK (location_lng IS NULL OR (location_lng >= -180 AND location_lng <= 180))`
  - `image_media_id BIGINT REFERENCES media_assets(id) ON DELETE SET NULL`
  - `status VARCHAR(15) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled'))`
  - `cancelled_at TIMESTAMPTZ`, `deleted_at TIMESTAMPTZ` (stamped atomically on parent message soft-delete; preserves rows for legal hold & audit), `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **`chat_event_attendees` Key Fields:**
  - `chat_event_id BIGINT NOT NULL REFERENCES chat_events(id) ON DELETE CASCADE`
  - `user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE`
  - `rsvp_status VARCHAR(15) NOT NULL CHECK (rsvp_status IN ('attending', 'maybe', 'not_attending'))`
  - `responded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `PRIMARY KEY (chat_event_id, user_id)`
- **Constraints:** `CHECK ((location_lat IS NULL) = (location_lng IS NULL))`. Creator automatically seeded as `'attending'` in `chat_event_attendees` at creation time.
- **Query Indexes:** `idx_chat_events_conv_starts (conversation_id, status, starts_at ASC)`, `idx_chat_events_image (image_media_id) WHERE image_media_id IS NOT NULL` (for `MediaService.authorizeMediaAsset`), `idx_chat_event_rsvps_event (chat_event_id, rsvp_status)`.
- **Deletion & Edge-Case Semantics (`CONF-01` — Soft-Delete Tombstone vs. Hard Purge):**
  - **Creator leaves conversation (future groups) or account anonymized (`PD-01`):** Event remains readable inside the conversation with `creator_user_id` anonymized/null; remaining participants can still view/RSVP, while only original active creator can edit/cancel.
  - **Parent message deleted-for-everyone (within 15 min — soft-delete tombstone):** NEVER triggers physical `ON DELETE CASCADE`! Inside the same `tx` as `UPDATE messages SET deleted_for_everyone_at = NOW()`, locks `chat_events` (`FOR UPDATE`), sets `status = 'cancelled'`, `cancelled_at = COALESCE(cancelled_at, NOW())`, and `deleted_at = NOW()`, preserving `chat_events` / `chat_event_attendees` rows for `message_reports` legal hold & audit while rendering a tombstone bubble (`deletedForEveryone: true`, `event: null`), rejecting subsequent edits/RSVPs (`409 CHAT_EVENT_CANCELLED`), and emitting `chat_event.updated`.
  - **Parent message deleted-for-self:** Inserts into `message_deletions` only; hides only for that participant while event stays active for peer.
  - **Physical `ON DELETE CASCADE`:** Reserved strictly for administrative conversation hard-purge after `has_legal_hold = FALSE` and zero `message_reports` rows exist (`message_reports.message_id` enforces `ON DELETE RESTRICT`).
- **Transaction Boundaries:** Event creation runs inside `sendMessage` ACID `tx`. Edit/Cancel/RSVP locks `chat_events(id) FOR UPDATE` → verifies accepted conversation membership, `deleted_at IS NULL`, `status = 'active'`, & non-blocked (+ creator check for edit/cancel) → updates row → `publishAfterCommit(tx, 'chat_event.updated')`.

---

### 4.10 `calls`, `call_active_participants` & `call_events` (NEW — Phase 2H, `CHAT-PD-01`, `CONF-03`)
- **Purpose:** Authoritative PostgreSQL state machine, **cross-conversation single-active-call-per-user concurrency lock**, and call history for **1:1 individual voice and video calls** (`CHAT-PD-01`), guaranteeing race-free state across multiple API replicas (`pg_notify`) without Redis.
- **`calls` Key Fields:**
  - `id UUID PRIMARY KEY`
  - `conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE`
  - `caller_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE`
  - `callee_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE`
  - `caller_session_id BIGINT REFERENCES user_sessions(id) ON DELETE SET NULL`
  - `callee_session_id BIGINT REFERENCES user_sessions(id) ON DELETE SET NULL` (populated atomically when a specific device accepts, guaranteeing single-device answer!)
  - `call_type VARCHAR(10) NOT NULL CHECK (call_type IN ('voice', 'video'))`
  - `status VARCHAR(15) NOT NULL CHECK (status IN ('ringing', 'connecting', 'active', 'ended', 'missed', 'rejected', 'busy', 'cancelled', 'failed'))`
  - `end_reason VARCHAR(30)` (`normal`, `timeout`, `caller_cancelled`, `callee_declined`, `callee_busy`, `ice_failed`, `blocked`, `session_revoked`, `watchdog_timeout`)
  - `ring_expires_at TIMESTAMPTZ NOT NULL` (default `NOW() + INTERVAL '45 seconds'`)
  - `last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW()` (updated on `call:connected` and periodic active-call health checks for stale-call watchdog recovery)
  - `started_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `answered_at TIMESTAMPTZ`
  - `ended_at TIMESTAMPTZ`
  - `duration_seconds INTEGER CHECK (duration_seconds IS NULL OR duration_seconds >= 0)`
  - `summary_message_id BIGINT REFERENCES messages(id) ON DELETE SET NULL` (links terminal call summary card inside chat timeline)
- **`call_active_participants` Key Fields (`CONF-03` — Cross-Conversation Concurrency Reservation Table):**
  - `user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE` *(Database PRIMARY KEY mathematically guarantees a user can participate in **AT MOST ONE** active call across **ALL** conversations simultaneously, even under concurrent call-creation transactions on separate API replicas!)*
  - `call_id UUID NOT NULL REFERENCES calls(id) ON DELETE CASCADE`
  - `conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE`
  - `role VARCHAR(10) NOT NULL CHECK (role IN ('caller', 'callee'))`
  - `reserved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **`call_events` Key Fields:**
  - `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`
  - `call_id UUID NOT NULL REFERENCES calls(id) ON DELETE CASCADE`
  - `actor_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL`
  - `session_id BIGINT REFERENCES user_sessions(id) ON DELETE SET NULL`
  - `event_type VARCHAR(30) NOT NULL` (`invited`, `ringing_ack`, `accepted`, `rejected`, `busy`, `cancelled`, `sdp_offer`, `sdp_answer`, `ice_restart`, `connected`, `ended`, `timeout`, `failed`)
  - `payload_json JSONB` (stores bounded oversized SDP fallback `6,001..32,768` bytes per `CHAT-REC-06` or telemetry metadata; scrubbed on call end / purged after 90d; NEVER stores audio/video media!)
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **Constraints & Concurrency Guarantees (`CONF-03`):**
  - `CHECK (caller_user_id <> callee_user_id)`.
  - **Per-conversation anti-glare:** `CREATE UNIQUE INDEX uq_calls_active_conversation ON calls (conversation_id) WHERE status IN ('ringing', 'connecting', 'active');`
  - **Cross-conversation single-active-call-per-user:** Enforced atomically by `call_active_participants (user_id PRIMARY KEY)`. During `POST /conversations/:id/calls`, after locking `conversations(id)` & `conversation_participants`, the transaction inserts `calls` and then inserts **two reservation rows into `call_active_participants` strictly ordered by `user_id ASC`** (`LEAST(caller, callee)` first, `GREATEST(caller, callee)` second) to prevent deadlocks across overlapping pairs `(A,B)` vs `(B,C)`!
  - **Collision Handling (`23505` on `call_active_participants_pkey`):** Transaction rolls back cleanly; if caller's `user_id` collided on the same `conversation_id` (glare), return `409 CALL_ALREADY_IN_PROGRESS` with existing `callId`; if caller is busy in another conversation, return `409 CALL_ALREADY_IN_PROGRESS`; if callee collided in another conversation, return `409 CALLEE_BUSY`.
  - **Deterministic Cleanup & Failure Recovery:** Every terminal state transition (`ended`, `missed`, `rejected`, `busy`, `cancelled`, `failed`, mid-call block, session revocation, multi-replica ring-timeout sweep using `FOR UPDATE SKIP LOCKED`, and stale `'connecting'` > `30s` / dead-heartbeat watchdog) executes `DELETE FROM call_active_participants WHERE call_id = $1` inside the **same `tx`** that updates `calls.status` to terminal! Rollback of an aborted call creation releases both reservations automatically.
- **Query Indexes:**
  - `uq_calls_active_conversation (conversation_id) WHERE status IN ('ringing', 'connecting', 'active')`
  - `idx_call_active_participants_call (call_id)`
  - `idx_calls_conv_history (conversation_id, started_at DESC)`
  - `idx_calls_ring_timeout (ring_expires_at) WHERE status = 'ringing'`
  - `idx_calls_stale_connecting (started_at) WHERE status = 'connecting'`
  - `idx_call_events_call (call_id, id ASC)`
- **Deletion & Retention:** `calls` summary retained alongside conversation history; oversized SDP blobs in `call_events.payload_json` scrubbed upon terminal call end and `call_events` rows purged after `90 days` (`CHAT-DEC-10`). Migration `012.rollback.sql` aborts active calls cleanly (`DELETE call_active_participants` → mark active `calls` `'failed'`) before dropping `call_events`, `call_active_participants`, and `calls` in dependency order.
- **Transaction Boundaries:** Every call state transition (`accept`, `reject`, `cancel`, `end`, `timeout`) executes `SELECT ... FROM calls WHERE id = $1 FOR UPDATE`, validates legal state-machine transition (rejecting stale transitions with `409 CALL_INVALID_STATE`), updates `status` + `callee_session_id` + `ended_at`, deletes `call_active_participants` on any terminal state, inserts terminal `call_summary` message if terminal, and emits Socket.IO signaling via `DomainEventBus.publishAfterCommit(tx)`.

---

### 4.11 `device_tokens` Extension & `message_reports` (NEW / EXTENDED)
- **`device_tokens` Logical Extensions (`004:158-167`):**
  - Add `session_id BIGINT REFERENCES user_sessions(id) ON DELETE CASCADE` so revoking a device session immediately invalidates its push token!
  - Expand `provider` CHECK to `IN ('firebase', 'apns', 'web_push')`.
  - Expand `device_platform` CHECK to `IN ('android', 'ios', 'web')`.
  - Add `device_label VARCHAR(100)`, `web_push_p256dh TEXT`, `web_push_auth TEXT`, `last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
  - Index: `idx_device_tokens_session (session_id) WHERE is_active = TRUE`.
- **`message_reports` (NEW — Phase 2E, `BR-MSG-03` & `BR-MOD-02..07`):**
  - `id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`
  - `message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE RESTRICT`
  - `conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE`
  - `reporter_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE`
  - `reported_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE`
  - `reason_code VARCHAR(40) NOT NULL CHECK (reason_code IN ('harassment', 'spam', 'scam', 'hate_speech', 'violence', 'illegal_content', 'impersonation', 'other'))`
  - `details VARCHAR(1000)`
  - `evidence_snapshot_json JSONB NOT NULL` (frozen copy of message text, metadata, attachment IDs, and recent edit revisions at report time!)
  - `status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_review', 'resolved_action_taken', 'resolved_no_action'))`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`, `resolved_at TIMESTAMPTZ`
  - Unique Index: `uq_message_reports_reporter_msg (message_id, reporter_user_id)` (prevents duplicate report spam per `BR-MOD-03`).
  - Query Index: `idx_message_reports_queue (status, created_at ASC) WHERE status IN ('open', 'in_review')`.
  - Transaction Boundary: Inside `tx`, verify reporter is an active participant with access to `message_id` → `INSERT message_reports` with frozen `evidence_snapshot_json` → `UPDATE messages SET has_legal_hold = TRUE WHERE id = $1` (preserving evidence even if sender triggers delete-for-everyone within 15 minutes per `BR-MSG-03`!).

---

## 5. Deadlock-Free Canonical Lock Ordering

All multi-row write transactions across Messaging, Polls, Events, and Calls MUST acquire locks in this strict global order:
1. `conversations (id)` — `FOR UPDATE` *(for cross-conversation calls, lock `call_active_participants` in strict `user_id ASC` order BEFORE creating `calls`, or acquire `conversations(id)` only after sorting; specifically for call creation: `conversations(id) FOR UPDATE` → `conversation_participants(C, user_id ASC) FOR UPDATE` → `messaging_rate_limits` inside `SAVEPOINT` → `INSERT calls` → `INSERT call_active_participants (LEAST(u1,u2))` → `INSERT call_active_participants (GREATEST(u1,u2))`, and for cross-user call teardown on `block()`, lock `call_active_participants` in `user_id ASC` order → `calls(id) FOR UPDATE`)*
2. `conversation_participants (conversation_id, user_id ASC)` — `ORDER BY user_id ASC FOR UPDATE`
3. Feature aggregate row (`messages(id)` / `polls(id)` / `chat_events(id)` / `calls(id)`) — `FOR UPDATE`
4. `messaging_rate_limits (bucket_key)` — fixed canonical key order (`burst` → `hourly` → `req_daily` or `call:invite_min` → `call:invite_hr`) inside `SAVEPOINT`
5. `call_active_participants (user_id ASC)` (for call initiation/cleanup) and append-only child inserts (`messages`, `message_attachments`, `message_edits`, `poll_votes`, `call_events`, `notifications`)

No transaction may acquire locks in reverse order (e.g., never lock `messages` or `polls` first and then attempt to lock `conversations`).
