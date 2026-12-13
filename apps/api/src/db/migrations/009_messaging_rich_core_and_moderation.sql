-- ============================================================================
-- Migration 009: Phase 2E — Rich Core Messaging, Moderation & Privacy Controls
--
-- Scope (Phase 2E — Approved CHAT-DEC-01/03/04/09):
--   - Reuses existing `message_deletions`, `conversation_participants.{muted_until,archived_at,pinned_at}`,
--     and `messages.{reply_to_message_id,edited_at,deleted_for_everyone_at}` (ZERO duplication)
--   - Extends `messages` with `message_type`, `body_normalized_ar`, `structured_payload_json`,
--     `encryption_scheme`, `edit_version`, `deleted_for_everyone_by`, `has_legal_hold`
--   - Extends `user_privacy_settings` with `who_can_see_last_seen` ('nobody' default) &
--     `send_read_receipts` (TRUE default), plus `users.last_seen_at`
--   - Creates 5 normalized tables: `message_reactions`, `message_edits`, `message_forwards`,
--     `conversation_pinned_messages`, `message_reports`
--   - Dual-compatible with PostgreSQL 16 and PGlite (no CONCURRENTLY, no INCLUDE)
-- ============================================================================

BEGIN;

-- 1. Additive columns on `messages`
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS message_type VARCHAR(20) NOT NULL DEFAULT 'text',
  ADD COLUMN IF NOT EXISTS body_normalized_ar TEXT,
  ADD COLUMN IF NOT EXISTS structured_payload_json JSONB,
  ADD COLUMN IF NOT EXISTS encryption_scheme VARCHAR(30) NOT NULL DEFAULT 'transport_at_rest_v1',
  ADD COLUMN IF NOT EXISTS edit_version INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS deleted_for_everyone_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS has_legal_hold BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE messages DROP CONSTRAINT IF EXISTS chk_messages_body_or_media;
ALTER TABLE messages DROP CONSTRAINT IF EXISTS chk_messages_message_type;
ALTER TABLE messages DROP CONSTRAINT IF EXISTS chk_messages_encryption_scheme;
ALTER TABLE messages DROP CONSTRAINT IF EXISTS chk_messages_edit_version;
ALTER TABLE messages DROP CONSTRAINT IF EXISTS chk_messages_deleted_by;
ALTER TABLE messages DROP CONSTRAINT IF EXISTS chk_messages_content_valid;

ALTER TABLE messages
  ADD CONSTRAINT chk_messages_message_type
    CHECK (message_type IN ('text', 'media', 'voice', 'document', 'contact', 'location', 'poll', 'event', 'call_summary', 'system')),
  ADD CONSTRAINT chk_messages_encryption_scheme
    CHECK (encryption_scheme IN ('transport_at_rest_v1', 'e2ee_v1')),
  ADD CONSTRAINT chk_messages_edit_version
    CHECK (edit_version >= 0),
  ADD CONSTRAINT chk_messages_deleted_by
    CHECK (deleted_for_everyone_at IS NULL OR deleted_for_everyone_by IS NOT NULL),
  ADD CONSTRAINT chk_messages_content_valid CHECK (
    deleted_for_everyone_at IS NOT NULL
    OR (
      message_type = 'text'
      AND (
        (body_text IS NOT NULL AND LENGTH(TRIM(body_text)) > 0 AND CHAR_LENGTH(body_text) <= 2000)
        OR media_asset_id IS NOT NULL
      )
    )
    OR (message_type IN ('contact', 'location', 'call_summary') AND structured_payload_json IS NOT NULL)
    OR message_type IN ('media', 'voice', 'document', 'poll', 'event', 'system')
  );

CREATE INDEX IF NOT EXISTS idx_messages_conv_type_id
  ON messages (conversation_id, message_type, id DESC);

CREATE INDEX IF NOT EXISTS idx_messages_conv_search_ar
  ON messages USING GIN (to_tsvector('simple', body_normalized_ar))
  WHERE body_normalized_ar IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_conv_part_archived
  ON conversation_participants (user_id, archived_at DESC)
  WHERE archived_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_conv_part_pinned
  ON conversation_participants (user_id, pinned_at DESC)
  WHERE pinned_at IS NOT NULL;

-- 2. Privacy & Last-Seen Extensions (CHAT-DEC-09 Option A — Symmetric Reciprocity)
ALTER TABLE user_privacy_settings
  ADD COLUMN IF NOT EXISTS who_can_see_last_seen VARCHAR(20) NOT NULL DEFAULT 'nobody',
  ADD COLUMN IF NOT EXISTS send_read_receipts BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE user_privacy_settings DROP CONSTRAINT IF EXISTS chk_privacy_last_seen;
ALTER TABLE user_privacy_settings
  ADD CONSTRAINT chk_privacy_last_seen CHECK (who_can_see_last_seen IN ('friends', 'nobody'));

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;

-- 3. Dedicated Chat Reactions (CHAT-DEC-04 Option A: 1 active Unicode emoji per user per message)
CREATE TABLE IF NOT EXISTS message_reactions (
  message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji      VARCHAR(32) NOT NULL CHECK (OCTET_LENGTH(emoji) BETWEEN 1 AND 32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (message_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_msg_reactions_message
  ON message_reactions (message_id, emoji);

-- 4. Append-Only Message Edit Revisions (CHAT-DEC-03 Option A — Moderator Evidence)
CREATE TABLE IF NOT EXISTS message_edits (
  id                 BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  message_id         BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  editor_user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  previous_body_text TEXT NOT NULL,
  edit_version       INTEGER NOT NULL CHECK (edit_version >= 1),
  edited_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_msg_edits_version UNIQUE (message_id, edit_version)
);

CREATE INDEX IF NOT EXISTS idx_msg_edits_message
  ON message_edits (message_id, edit_version DESC);

CREATE INDEX IF NOT EXISTS idx_msg_edits_retention
  ON message_edits (edited_at);

-- 5. Forwarded Message Provenance (Zero Original-Sender Identity Leakage)
CREATE TABLE IF NOT EXISTS message_forwards (
  message_id        BIGINT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  source_message_id BIGINT REFERENCES messages(id) ON DELETE SET NULL,
  forward_depth     SMALLINT NOT NULL DEFAULT 1 CHECK (forward_depth >= 1),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_msg_forwards_source
  ON message_forwards (source_message_id)
  WHERE source_message_id IS NOT NULL;

-- 6. Conversation Pinned Messages (Max 5 enforced transactionally under conversations FOR UPDATE)
CREATE TABLE IF NOT EXISTS conversation_pinned_messages (
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id      BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  pinned_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  pinned_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (conversation_id, message_id)
);

CREATE INDEX IF NOT EXISTS idx_conv_pinned_order
  ON conversation_pinned_messages (conversation_id, pinned_at DESC);

-- 7. Message Moderation Reports & Legal Hold (BR-MSG-03 / BR-MOD-02..07 — ON DELETE RESTRICT!)
CREATE TABLE IF NOT EXISTS message_reports (
  id                     BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  message_id             BIGINT NOT NULL REFERENCES messages(id) ON DELETE RESTRICT,
  conversation_id        BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  reporter_user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reported_user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason_code            VARCHAR(40) NOT NULL
    CHECK (reason_code IN ('harassment', 'spam', 'scam', 'hate_speech', 'violence', 'illegal_content', 'impersonation', 'other')),
  details                VARCHAR(1000),
  evidence_snapshot_json JSONB NOT NULL,
  status                 VARCHAR(30) NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'in_review', 'resolved_action_taken', 'resolved_no_action')),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at            TIMESTAMPTZ,
  CONSTRAINT uq_message_reports_reporter_msg UNIQUE (message_id, reporter_user_id)
);

CREATE INDEX IF NOT EXISTS idx_message_reports_queue
  ON message_reports (status, created_at ASC)
  WHERE status IN ('open', 'in_review');

COMMIT;
