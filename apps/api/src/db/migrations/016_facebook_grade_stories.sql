-- ============================================================================
-- Migration 016: Facebook-Grade Stories Architecture
-- Story Audience Privacy (public/friends/close_friends), Typography, Stickers,
-- Replies Toggle, Persistent Emoji Reactions, and Story Archive Indexing
-- ============================================================================

ALTER TABLE stories
  ADD COLUMN IF NOT EXISTS audience VARCHAR(24) NOT NULL DEFAULT 'public'
    CHECK (audience IN ('public', 'friends', 'close_friends')),
  ADD COLUMN IF NOT EXISTS font_style VARCHAR(24) NOT NULL DEFAULT 'clean'
    CHECK (font_style IN ('clean', 'bold', 'serif', 'mono')),
  ADD COLUMN IF NOT EXISTS sticker_text VARCHAR(100),
  ADD COLUMN IF NOT EXISTS allow_replies BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS reactions_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS story_reactions (
  story_id BIGINT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reaction_type VARCHAR(16) NOT NULL CHECK (reaction_type IN ('like', 'love', 'haha', 'wow', 'sad', 'fire')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (story_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_story_reactions_story
  ON story_reactions (story_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stories_author_created
  ON stories (author_user_id, created_at DESC);
