-- ============================================================================
-- YAMNA Platform — Migration 015: Facebook-Grade Profile Identity & Pinned Post
-- Adds structured Facebook-style About fields (education, hometown,
-- relationship_status, profile_category) and profile pinned_post_id to users.
-- Dialect: PostgreSQL 16+ / PGlite
-- ============================================================================

ALTER TABLE users ADD COLUMN IF NOT EXISTS education VARCHAR(160);
ALTER TABLE users ADD COLUMN IF NOT EXISTS hometown VARCHAR(100);
ALTER TABLE users ADD COLUMN IF NOT EXISTS relationship_status VARCHAR(40);
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_category VARCHAR(80);
ALTER TABLE users ADD COLUMN IF NOT EXISTS pinned_post_id BIGINT NULL REFERENCES posts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_users_pinned_post
  ON users (pinned_post_id)
  WHERE pinned_post_id IS NOT NULL;
