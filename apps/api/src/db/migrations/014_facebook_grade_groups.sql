-- ============================================================================
-- YAMNA Platform — Migration 014: Facebook-Grade Groups Ecosystem
-- Scope:
--   1. Rich Group Metadata (cover_media_id, category, location_text, visibility, allow_anonymous_posts)
--   2. Group Rules (group_rules)
--   3. Group Post Enhancements (is_pinned, pinned_at, is_anonymous)
--   4. Interactive Polls inside Group Posts (group_post_polls, options, votes)
--   5. Group-Linked Events (events.group_id)
-- Dialect: PostgreSQL 16+ / PGlite
-- ============================================================================

-- 1. Rich Group Metadata
ALTER TABLE groups ADD COLUMN IF NOT EXISTS cover_media_id BIGINT NULL REFERENCES media_assets(id) ON DELETE SET NULL;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS category VARCHAR(80) NULL;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS location_text VARCHAR(120) NULL;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS visibility VARCHAR(15) NOT NULL DEFAULT 'visible';
ALTER TABLE groups ADD COLUMN IF NOT EXISTS allow_anonymous_posts BOOLEAN NOT NULL DEFAULT TRUE;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_groups_visibility') THEN
    ALTER TABLE groups
      ADD CONSTRAINT chk_groups_visibility CHECK (visibility IN ('visible', 'hidden'));
  END IF;
END $$;

-- 2. Group Rules
CREATE TABLE IF NOT EXISTS group_rules (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  group_id BIGINT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  title VARCHAR(160) NOT NULL CHECK (char_length(trim(title)) >= 2),
  description TEXT NULL CHECK (description IS NULL OR char_length(description) <= 1000),
  sort_order SMALLINT NOT NULL DEFAULT 0,
  created_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_group_rules_group_order
  ON group_rules (group_id, sort_order ASC, id ASC);

-- 3. Group Post Enhancements (Pinned / Featured + Anonymous Participation)
ALTER TABLE posts ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ NULL;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS is_anonymous BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_posts_group_pinned
  ON posts (group_id, is_pinned DESC, pinned_at DESC, id DESC)
  WHERE group_id IS NOT NULL;

-- 4. Interactive Polls inside Group Posts
CREATE TABLE IF NOT EXISTS group_post_polls (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  post_id BIGINT NOT NULL UNIQUE REFERENCES posts(id) ON DELETE CASCADE,
  question VARCHAR(300) NOT NULL CHECK (char_length(trim(question)) >= 2),
  allow_multiple BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS group_post_poll_options (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  poll_id BIGINT NOT NULL REFERENCES group_post_polls(id) ON DELETE CASCADE,
  option_text VARCHAR(160) NOT NULL CHECK (char_length(trim(option_text)) >= 1),
  sort_order SMALLINT NOT NULL DEFAULT 0,
  votes_count INTEGER NOT NULL DEFAULT 0 CHECK (votes_count >= 0)
);

CREATE INDEX IF NOT EXISTS idx_group_poll_options_poll
  ON group_post_poll_options (poll_id, sort_order ASC, id ASC);

CREATE TABLE IF NOT EXISTS group_post_poll_votes (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  poll_id BIGINT NOT NULL REFERENCES group_post_polls(id) ON DELETE CASCADE,
  option_id BIGINT NOT NULL REFERENCES group_post_poll_options(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_group_poll_vote UNIQUE (poll_id, option_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_group_poll_votes_poll_user
  ON group_post_poll_votes (poll_id, user_id);

-- 5. Group-Linked Events
ALTER TABLE events ADD COLUMN IF NOT EXISTS group_id BIGINT NULL REFERENCES groups(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_events_group_starts
  ON events (group_id, starts_at ASC)
  WHERE group_id IS NOT NULL;
