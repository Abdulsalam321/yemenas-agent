-- ============================================================================
-- Reversible Rollback Script for Migration 009 (Phase 2E)
-- Location: apps/api/src/db/rollbacks/009_messaging_rich_core_and_moderation.rollback.sql
-- ============================================================================

BEGIN;

DROP TABLE IF EXISTS message_reports;
DROP TABLE IF EXISTS conversation_pinned_messages;
DROP TABLE IF EXISTS message_forwards;
DROP TABLE IF EXISTS message_edits;
DROP TABLE IF EXISTS message_reactions;

DROP INDEX IF EXISTS idx_conv_part_pinned;
DROP INDEX IF EXISTS idx_conv_part_archived;
DROP INDEX IF EXISTS idx_messages_conv_search_ar;
DROP INDEX IF EXISTS idx_messages_conv_type_id;

ALTER TABLE user_privacy_settings DROP CONSTRAINT IF EXISTS chk_privacy_last_seen;
ALTER TABLE user_privacy_settings
  DROP COLUMN IF EXISTS send_read_receipts,
  DROP COLUMN IF EXISTS who_can_see_last_seen;

ALTER TABLE users DROP COLUMN IF EXISTS last_seen_at;

-- Remove non-text rows or ensure deleted tombstones don't violate pre-009 check before restoring constraint
UPDATE messages
SET body_text = '[deleted]'
WHERE deleted_for_everyone_at IS NOT NULL
  AND body_text IS NULL
  AND media_asset_id IS NULL;

ALTER TABLE messages DROP CONSTRAINT IF EXISTS chk_messages_content_valid;
ALTER TABLE messages DROP CONSTRAINT IF EXISTS chk_messages_deleted_by;
ALTER TABLE messages DROP CONSTRAINT IF EXISTS chk_messages_edit_version;
ALTER TABLE messages DROP CONSTRAINT IF EXISTS chk_messages_encryption_scheme;
ALTER TABLE messages DROP CONSTRAINT IF EXISTS chk_messages_message_type;

ALTER TABLE messages
  DROP COLUMN IF EXISTS has_legal_hold,
  DROP COLUMN IF EXISTS deleted_for_everyone_by,
  DROP COLUMN IF EXISTS edit_version,
  DROP COLUMN IF EXISTS encryption_scheme,
  DROP COLUMN IF EXISTS structured_payload_json,
  DROP COLUMN IF EXISTS body_normalized_ar,
  DROP COLUMN IF EXISTS message_type;

ALTER TABLE messages
  ADD CONSTRAINT chk_messages_body_or_media CHECK (
    (body_text IS NOT NULL AND LENGTH(TRIM(body_text)) > 0 AND CHAR_LENGTH(body_text) <= 2000)
    OR media_asset_id IS NOT NULL
  );

DELETE FROM schema_migrations
WHERE filename = '009_messaging_rich_core_and_moderation.sql';

COMMIT;
