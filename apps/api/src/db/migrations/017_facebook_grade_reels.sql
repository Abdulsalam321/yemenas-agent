-- ============================================================================
-- Migration 017: Facebook-Grade Reels Enhancements
-- 6-Reaction Reels Support, Reel Comment Likes, and Audio Discovery Index
-- ============================================================================

ALTER TABLE reel_likes
  ADD COLUMN IF NOT EXISTS reaction_type VARCHAR(16) NOT NULL DEFAULT 'like'
    CHECK (reaction_type IN ('like', 'love', 'haha', 'wow', 'sad', 'angry'));

ALTER TABLE reel_comments
  ADD COLUMN IF NOT EXISTS likes_count INTEGER NOT NULL DEFAULT 0 CHECK (likes_count >= 0);

CREATE TABLE IF NOT EXISTS reel_comment_likes (
  comment_id BIGINT NOT NULL REFERENCES reel_comments(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (comment_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_reel_comment_likes_comment
  ON reel_comment_likes (comment_id);

CREATE INDEX IF NOT EXISTS idx_reels_audio_title
  ON reels (audio_title)
  WHERE audio_title IS NOT NULL;
