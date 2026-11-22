-- ============================================================================
-- Migration 006: Rich User Profile Media & Identity Details
-- Adds real Profile Picture (avatar_media_id), Cover Photo (cover_media_id),
-- plus optional City, Work/Education title, and Website URL to users.
-- ============================================================================

ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_media_id BIGINT REFERENCES media_assets(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS cover_media_id BIGINT REFERENCES media_assets(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS city VARCHAR(100);
ALTER TABLE users ADD COLUMN IF NOT EXISTS work_title VARCHAR(140);
ALTER TABLE users ADD COLUMN IF NOT EXISTS website_url VARCHAR(255);

CREATE INDEX IF NOT EXISTS idx_users_avatar_media
  ON users (avatar_media_id)
  WHERE avatar_media_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_cover_media
  ON users (cover_media_id)
  WHERE cover_media_id IS NOT NULL;
