-- ============================================================================
-- Migration 010: Phase 2F — Chat Media, Voice Notes, Resumable Uploads & Fail-Closed Scanning
--
-- Scope (Approved CHAT-DEC-06 Option A & CHAT-DEC-12 Option A):
--   - Extends `media_assets` additively for audio & approved documents (ZERO ZIP archives!),
--     scope ('general' | 'chat'), fail-closed scan_status, original_filename, checksum_sha256,
--     thumbnail_storage_key, and expires_if_unattached_at.
--   - Enforces DB fail-closed invariant:
--       `chk_media_chat_requires_scan CHECK (scope <> 'chat' OR scan_status <> 'not_required')`
--   - Creates `media_upload_sessions` (disk-backed resumable chunked uploads)
--   - Creates `message_attachments` (with `idx_msg_attachments_media` & waveform peaks)
--   - Dual-compatible with PostgreSQL 16 and PGlite (no CONCURRENTLY, no INCLUDE)
-- ============================================================================

BEGIN;

-- 1. Drop unnamed inline CHECK constraints from Migration 003 on `media_assets` safely
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'media_assets'::regclass
      AND contype = 'c'
  LOOP
    EXECUTE format('ALTER TABLE media_assets DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

-- 2. Widen media_type / mime_type and add Phase 2F chat media columns
ALTER TABLE media_assets
  ALTER COLUMN media_type TYPE VARCHAR(16),
  ALTER COLUMN mime_type TYPE VARCHAR(128);

ALTER TABLE media_assets
  ADD COLUMN IF NOT EXISTS original_filename VARCHAR(255),
  ADD COLUMN IF NOT EXISTS checksum_sha256 CHAR(64),
  ADD COLUMN IF NOT EXISTS scan_status VARCHAR(20) NOT NULL DEFAULT 'not_required',
  ADD COLUMN IF NOT EXISTS thumbnail_storage_key TEXT,
  ADD COLUMN IF NOT EXISTS scope VARCHAR(20) NOT NULL DEFAULT 'general',
  ADD COLUMN IF NOT EXISTS expires_if_unattached_at TIMESTAMPTZ;

-- 3. Re-apply strict named CHECK constraints (CHAT-DEC-06 Option A — NO ZIP!)
ALTER TABLE media_assets
  ADD CONSTRAINT chk_media_assets_media_type
    CHECK (media_type IN ('image', 'video', 'audio', 'document')),
  ADD CONSTRAINT chk_media_assets_mime_type CHECK (
    mime_type IN (
      'image/jpeg', 'image/png', 'image/webp',
      'video/mp4', 'video/webm',
      'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg',
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'text/plain', 'text/csv'
    )
  ),
  ADD CONSTRAINT chk_media_assets_size CHECK (
    file_size_bytes > 0
    AND (
      (media_type = 'image' AND file_size_bytes <= 10485760)
      OR (media_type = 'video' AND file_size_bytes <= 52428800)
      OR (media_type = 'audio' AND file_size_bytes <= 10485760)
      OR (media_type = 'document' AND file_size_bytes <= 26214400)
    )
  ),
  ADD CONSTRAINT chk_media_assets_width CHECK (width IS NULL OR width > 0),
  ADD CONSTRAINT chk_media_assets_height CHECK (height IS NULL OR height > 0),
  ADD CONSTRAINT chk_media_assets_duration CHECK (
    duration_seconds IS NULL
    OR (media_type = 'video' AND duration_seconds > 0 AND duration_seconds <= 180)
    OR (media_type = 'audio' AND duration_seconds > 0 AND duration_seconds <= 300)
  ),
  ADD CONSTRAINT chk_media_assets_processing_status
    CHECK (processing_status IN ('uploaded', 'ready', 'failed')),
  ADD CONSTRAINT chk_media_assets_scan_status
    CHECK (scan_status IN ('not_required', 'pending', 'scanning', 'clean', 'quarantined', 'scan_failed')),
  ADD CONSTRAINT chk_media_assets_scope
    CHECK (scope IN ('general', 'chat')),
  ADD CONSTRAINT chk_media_chat_requires_scan
    CHECK (scope <> 'chat' OR scan_status <> 'not_required');

CREATE INDEX IF NOT EXISTS idx_media_assets_chat_quota
  ON media_assets (owner_user_id, scope)
  WHERE scope = 'chat' AND scan_status <> 'quarantined';

CREATE INDEX IF NOT EXISTS idx_media_assets_orphan
  ON media_assets (expires_if_unattached_at)
  WHERE scope = 'chat' AND expires_if_unattached_at IS NOT NULL;

-- 4. Disk-backed Resumable Chunked Upload Sessions (zero 50 MB RAM buffering)
CREATE TABLE IF NOT EXISTS media_upload_sessions (
  id                  UUID PRIMARY KEY,
  owner_user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope               VARCHAR(20) NOT NULL DEFAULT 'chat' CHECK (scope IN ('general', 'chat')),
  media_type          VARCHAR(16) NOT NULL CHECK (media_type IN ('image', 'video', 'audio', 'document')),
  declared_mime_type  VARCHAR(128) NOT NULL,
  original_filename   VARCHAR(255) NOT NULL,
  declared_size_bytes BIGINT NOT NULL CHECK (declared_size_bytes > 0 AND declared_size_bytes <= 52428800),
  received_bytes      BIGINT NOT NULL DEFAULT 0 CHECK (received_bytes >= 0 AND received_bytes <= declared_size_bytes),
  chunk_size_bytes    INTEGER NOT NULL DEFAULT 5242880 CHECK (chunk_size_bytes BETWEEN 65536 AND 5242880),
  duration_seconds    INTEGER CHECK (duration_seconds IS NULL OR (duration_seconds > 0 AND duration_seconds <= 300)),
  temp_storage_key    TEXT NOT NULL UNIQUE,
  status              VARCHAR(20) NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'assembling', 'completed', 'aborted', 'expired')),
  media_asset_id      BIGINT REFERENCES media_assets(id) ON DELETE SET NULL,
  expires_at          TIMESTAMPTZ NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_media_upload_sessions_owner_status
  ON media_upload_sessions (owner_user_id, status, expires_at);

CREATE INDEX IF NOT EXISTS idx_media_upload_sessions_expiry
  ON media_upload_sessions (expires_at)
  WHERE status = 'open';

-- 5. Message Attachments (many-to-one with `messages`, FK to `media_assets` ON DELETE RESTRICT)
CREATE TABLE IF NOT EXISTS message_attachments (
  id                  BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  message_id          BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  media_asset_id      BIGINT NOT NULL REFERENCES media_assets(id) ON DELETE RESTRICT,
  attachment_kind     VARCHAR(20) NOT NULL CHECK (attachment_kind IN ('image', 'video', 'voice', 'document')),
  sort_order          SMALLINT NOT NULL DEFAULT 0 CHECK (sort_order >= 0 AND sort_order < 10),
  duration_seconds    INTEGER CHECK (duration_seconds IS NULL OR (duration_seconds > 0 AND duration_seconds <= 300)),
  waveform_peaks_json JSONB,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_msg_attachments_msg_media UNIQUE (message_id, media_asset_id),
  CONSTRAINT uq_msg_attachments_single_use UNIQUE (media_asset_id)
);

CREATE INDEX IF NOT EXISTS idx_msg_attachments_message
  ON message_attachments (message_id, sort_order ASC);

CREATE INDEX IF NOT EXISTS idx_msg_attachments_media
  ON message_attachments (media_asset_id);

COMMIT;
