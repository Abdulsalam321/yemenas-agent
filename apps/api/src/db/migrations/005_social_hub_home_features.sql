-- ============================================================================
-- Migration 005: Home Experience Full Interactive Features
-- Stories (24h), Saved Posts (Bookmarks), Events & Occasions, Direct Messages,
-- and Voluntary Post Context Tags (Feeling / City Tag / Live Broadcast Flag)
-- ============================================================================

-- 1. Voluntary Post Context Tags (Zero GPS tracking — purely user-typed text)
ALTER TABLE posts ADD COLUMN IF NOT EXISTS feeling_tag VARCHAR(80);
ALTER TABLE posts ADD COLUMN IF NOT EXISTS location_tag VARCHAR(100);
ALTER TABLE posts ADD COLUMN IF NOT EXISTS is_live_announcement BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. Saved Posts (Bookmarks)
CREATE TABLE IF NOT EXISTS saved_posts (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id BIGINT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, post_id)
);

CREATE INDEX IF NOT EXISTS idx_saved_posts_user_created ON saved_posts (user_id, created_at DESC);

-- 3. 24-Hour Stories & Unique Views
CREATE TABLE IF NOT EXISTS stories (
  id BIGSERIAL PRIMARY KEY,
  author_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_asset_id BIGINT REFERENCES media_assets(id) ON DELETE SET NULL,
  caption TEXT,
  bg_gradient VARCHAR(64) NOT NULL DEFAULT 'crimson',
  views_count INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_story_has_content CHECK (
    (caption IS NOT NULL AND LENGTH(TRIM(caption)) > 0) OR media_asset_id IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS idx_stories_active ON stories (expires_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_stories_author ON stories (author_user_id, expires_at DESC);

CREATE TABLE IF NOT EXISTS story_views (
  story_id BIGINT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  viewer_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (story_id, viewer_user_id)
);

-- 4. Community Events & Occasions + RSVPs
CREATE TABLE IF NOT EXISTS events (
  id BIGSERIAL PRIMARY KEY,
  creator_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(180) NOT NULL,
  description TEXT,
  location_text VARCHAR(180) NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  category VARCHAR(40) NOT NULL DEFAULT 'event' CHECK (category IN ('event', 'occasion', 'community')),
  cover_media_id BIGINT REFERENCES media_assets(id) ON DELETE SET NULL,
  attendees_count INTEGER NOT NULL DEFAULT 1,
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_events_upcoming ON events (status, starts_at ASC);

CREATE TABLE IF NOT EXISTS event_rsvps (
  event_id BIGINT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rsvp_status VARCHAR(20) NOT NULL CHECK (rsvp_status IN ('going', 'interested')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (event_id, user_id)
);

-- 5. Direct Messages (Bilateral-Block Safe 1:1 Inbox)
CREATE TABLE IF NOT EXISTS direct_messages (
  id BIGSERIAL PRIMARY KEY,
  sender_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body_text TEXT NOT NULL,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_dm_not_self CHECK (sender_user_id <> recipient_user_id),
  CONSTRAINT chk_dm_non_empty CHECK (LENGTH(TRIM(body_text)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_dm_pair_created
  ON direct_messages (LEAST(sender_user_id, recipient_user_id), GREATEST(sender_user_id, recipient_user_id), id DESC);
CREATE INDEX IF NOT EXISTS idx_dm_recipient_unread
  ON direct_messages (recipient_user_id, read_at) WHERE read_at IS NULL;
