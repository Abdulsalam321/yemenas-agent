-- ============================================================================
-- Migration 019: Facebook-Grade Reels Comments
-- Adds 6-reaction support on reel_comment_likes and inline editing metadata
-- (is_edited, updated_at) on reel_comments.
-- ============================================================================

ALTER TABLE reel_comment_likes
  ADD COLUMN IF NOT EXISTS reaction_type VARCHAR(16) NOT NULL DEFAULT 'like'
    CHECK (reaction_type IN ('like', 'love', 'haha', 'wow', 'sad', 'angry'));

ALTER TABLE reel_comments
  ADD COLUMN IF NOT EXISTS is_edited BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE reel_comments
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
