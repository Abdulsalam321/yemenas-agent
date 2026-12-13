-- ============================================================================
-- YAMNA Platform — Migration 020
-- Scope: User Interest Profiles (Explicit + Auto-Learned Behavioral Weights)
--        for Interest-Based Personalized Home Feed Ranking
-- Dialect: PostgreSQL 16+
-- ============================================================================

CREATE TABLE IF NOT EXISTS user_interests (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic_slug VARCHAR(40) NOT NULL,
  weight REAL NOT NULL DEFAULT 1.0 CHECK (weight >= 0 AND weight <= 100),
  is_explicit BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, topic_slug)
);

CREATE INDEX IF NOT EXISTS idx_user_interests_user_rank
  ON user_interests (user_id, is_explicit DESC, weight DESC);
