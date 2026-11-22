-- ============================================================================
-- Migration 007: YAMNA Global Short-Video (Reels) Ecosystem
-- Tables: reels, reel_likes, reel_saves, reel_comments, reel_views, reel_reports
-- Enforces strict 1..180 second duration limit at PostgreSQL constraint level.
-- ============================================================================

CREATE TABLE IF NOT EXISTS reels (
  id BIGSERIAL PRIMARY KEY,
  author_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_media_id BIGINT NOT NULL REFERENCES media_assets(id) ON DELETE RESTRICT,
  cover_media_id BIGINT REFERENCES media_assets(id) ON DELETE SET NULL,
  caption TEXT CHECK (caption IS NULL OR char_length(caption) <= 2000),
  hashtags TEXT[] NOT NULL DEFAULT '{}',
  audio_title VARCHAR(140),
  duration_seconds INTEGER NOT NULL CHECK (duration_seconds >= 1 AND duration_seconds <= 180),
  aspect_ratio VARCHAR(16) NOT NULL DEFAULT '9:16' CHECK (aspect_ratio IN ('9:16', '16:9', '1:1', '4:5')),
  audience VARCHAR(20) NOT NULL DEFAULT 'public' CHECK (audience IN ('public', 'followers', 'friends', 'only_me')),
  status VARCHAR(20) NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'removed', 'under_review')),
  views_count INTEGER NOT NULL DEFAULT 0 CHECK (views_count >= 0),
  likes_count INTEGER NOT NULL DEFAULT 0 CHECK (likes_count >= 0),
  comments_count INTEGER NOT NULL DEFAULT 0 CHECK (comments_count >= 0),
  shares_count INTEGER NOT NULL DEFAULT 0 CHECK (shares_count >= 0),
  saves_count INTEGER NOT NULL DEFAULT 0 CHECK (saves_count >= 0),
  replays_count INTEGER NOT NULL DEFAULT 0 CHECK (replays_count >= 0),
  idempotency_key VARCHAR(120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reels_feed ON reels (status, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_reels_author ON reels (author_user_id, status, id DESC);
CREATE INDEX IF NOT EXISTS idx_reels_hashtags_gin ON reels USING GIN (hashtags);
CREATE UNIQUE INDEX IF NOT EXISTS uq_reels_author_idempotency
  ON reels (author_user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Unique likes per user (prevents duplicate reactions)
CREATE TABLE IF NOT EXISTS reel_likes (
  reel_id BIGINT NOT NULL REFERENCES reels(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (reel_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_reel_likes_user ON reel_likes (user_id, created_at DESC);

-- Saved / bookmarked Reels
CREATE TABLE IF NOT EXISTS reel_saves (
  reel_id BIGINT NOT NULL REFERENCES reels(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (reel_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_reel_saves_user ON reel_saves (user_id, created_at DESC);

-- Nested Reels Comments (max 2 levels enforced in service)
CREATE TABLE IF NOT EXISTS reel_comments (
  id BIGSERIAL PRIMARY KEY,
  reel_id BIGINT NOT NULL REFERENCES reels(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_comment_id BIGINT REFERENCES reel_comments(id) ON DELETE CASCADE,
  comment_text TEXT NOT NULL CHECK (char_length(trim(comment_text)) >= 1 AND char_length(comment_text) <= 1000),
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted', 'removed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reel_comments_reel ON reel_comments (reel_id, status, id ASC);

-- Watch & Recommendation Foundation Signals (watch_seconds, completed, replay_count)
CREATE TABLE IF NOT EXISTS reel_views (
  reel_id BIGINT NOT NULL REFERENCES reels(id) ON DELETE CASCADE,
  viewer_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  watch_seconds INTEGER NOT NULL DEFAULT 0 CHECK (watch_seconds >= 0),
  completed BOOLEAN NOT NULL DEFAULT FALSE,
  replay_count INTEGER NOT NULL DEFAULT 0 CHECK (replay_count >= 0),
  last_watched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (reel_id, viewer_user_id)
);

CREATE INDEX IF NOT EXISTS idx_reel_views_viewer ON reel_views (viewer_user_id, last_watched_at DESC);

-- Moderation & Abuse Reports
CREATE TABLE IF NOT EXISTS reel_reports (
  id BIGSERIAL PRIMARY KEY,
  reel_id BIGINT NOT NULL REFERENCES reels(id) ON DELETE CASCADE,
  reporter_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason_code VARCHAR(40) NOT NULL CHECK (
    reason_code IN ('spam', 'harassment', 'hate_speech', 'misinformation', 'inappropriate', 'copyright', 'other')
  ),
  details TEXT CHECK (details IS NULL OR char_length(details) <= 500),
  status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'dismissed', 'action_taken')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (reel_id, reporter_user_id)
);

CREATE INDEX IF NOT EXISTS idx_reel_reports_status ON reel_reports (status, created_at DESC);
