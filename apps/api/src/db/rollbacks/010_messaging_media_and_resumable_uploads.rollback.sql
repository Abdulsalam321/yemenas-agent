-- ============================================================================
-- Rollback 010: Reverts Migration 010 (`010_messaging_media_and_resumable_uploads.sql`)
-- Stored outside `src/db/migrations/` so DatabaseService never auto-executes it.
-- ============================================================================

BEGIN;

DROP INDEX IF EXISTS idx_msg_attachments_media;
DROP INDEX IF EXISTS idx_msg_attachments_message;
DROP TABLE IF EXISTS message_attachments;

DROP INDEX IF EXISTS idx_media_upload_sessions_expiry;
DROP INDEX IF EXISTS idx_media_upload_sessions_owner_status;
DROP TABLE IF EXISTS media_upload_sessions;

-- Remove chat-scoped assets that violate Migration 003 image/video-only constraints before restoring them
DELETE FROM media_assets WHERE scope = 'chat' OR media_type IN ('audio', 'document');

DROP INDEX IF EXISTS idx_media_assets_orphan;
DROP INDEX IF EXISTS idx_media_assets_chat_quota;

ALTER TABLE media_assets
  DROP CONSTRAINT IF EXISTS chk_media_chat_requires_scan,
  DROP CONSTRAINT IF EXISTS chk_media_assets_scope,
  DROP CONSTRAINT IF EXISTS chk_media_assets_scan_status,
  DROP CONSTRAINT IF EXISTS chk_media_assets_processing_status,
  DROP CONSTRAINT IF EXISTS chk_media_assets_duration,
  DROP CONSTRAINT IF EXISTS chk_media_assets_height,
  DROP CONSTRAINT IF EXISTS chk_media_assets_width,
  DROP CONSTRAINT IF EXISTS chk_media_assets_size,
  DROP CONSTRAINT IF EXISTS chk_media_assets_mime_type,
  DROP CONSTRAINT IF EXISTS chk_media_assets_media_type;

ALTER TABLE media_assets
  DROP COLUMN IF EXISTS expires_if_unattached_at,
  DROP COLUMN IF EXISTS scope,
  DROP COLUMN IF EXISTS thumbnail_storage_key,
  DROP COLUMN IF EXISTS scan_status,
  DROP COLUMN IF EXISTS checksum_sha256,
  DROP COLUMN IF EXISTS original_filename;

ALTER TABLE media_assets
  ALTER COLUMN media_type TYPE VARCHAR(10),
  ALTER COLUMN mime_type TYPE VARCHAR(100);

ALTER TABLE media_assets
  ADD CONSTRAINT media_assets_media_type_check CHECK (media_type IN ('image', 'video')),
  ADD CONSTRAINT media_assets_mime_type_check CHECK (
    mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm')
  ),
  ADD CONSTRAINT media_assets_file_size_bytes_check CHECK (
    file_size_bytes > 0
    AND (
      (media_type = 'image' AND file_size_bytes <= 10485760)
      OR (media_type = 'video' AND file_size_bytes <= 52428800)
    )
  ),
  ADD CONSTRAINT media_assets_width_check CHECK (width IS NULL OR width > 0),
  ADD CONSTRAINT media_assets_height_check CHECK (height IS NULL OR height > 0),
  ADD CONSTRAINT media_assets_duration_seconds_check
    CHECK (duration_seconds IS NULL OR (duration_seconds > 0 AND duration_seconds <= 180)),
  ADD CONSTRAINT media_assets_processing_status_check
    CHECK (processing_status IN ('uploaded', 'ready', 'failed'));

DELETE FROM schema_migrations WHERE filename = '010_messaging_media_and_resumable_uploads.sql';

COMMIT;
