-- ============================================================================
-- Migration 018: Facebook-Grade Universal Content Reporting & Moderation Queue
-- Supports abusive content reports across Posts, Comments, Reels, Reel Comments,
-- Stories, User Profiles, and Groups — with Reporter Support Inbox & Audit Trail.
-- ============================================================================

CREATE TABLE IF NOT EXISTS content_reports (
  id BIGSERIAL PRIMARY KEY,
  target_type VARCHAR(24) NOT NULL CHECK (
    target_type IN ('post', 'comment', 'reel', 'reel_comment', 'story', 'user', 'group')
  ),
  target_id BIGINT NOT NULL,
  reporter_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_owner_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reason_code VARCHAR(40) NOT NULL CHECK (
    reason_code IN (
      'harassment',
      'hate_speech',
      'spam',
      'nudity_violence',
      'misinformation',
      'impersonation',
      'scam_fraud',
      'copyright',
      'self_harm',
      'other'
    )
  ),
  details TEXT CHECK (details IS NULL OR char_length(details) <= 1000),
  target_snapshot TEXT CHECK (target_snapshot IS NULL OR char_length(target_snapshot) <= 500),
  status VARCHAR(24) NOT NULL DEFAULT 'open' CHECK (
    status IN ('open', 'in_review', 'resolved_removed', 'resolved_warned', 'dismissed')
  ),
  moderator_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  moderator_note TEXT CHECK (moderator_note IS NULL OR char_length(moderator_note) <= 1000),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (target_type, target_id, reporter_user_id)
);

CREATE INDEX IF NOT EXISTS idx_content_reports_status_created
  ON content_reports (status, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_content_reports_reporter
  ON content_reports (reporter_user_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_content_reports_target
  ON content_reports (target_type, target_id);
