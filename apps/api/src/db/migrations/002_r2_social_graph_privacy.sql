-- ============================================================================
-- YAMNA Platform — Migration 002 (Release R2)
-- Scope: Privacy Settings, Friend Requests, Friendships (canonical ordering),
--        Follows (manual / friendship origin, pending for private accounts),
--        Bilateral Blocks
-- Dialect: PostgreSQL 16+
-- ============================================================================

CREATE TABLE IF NOT EXISTS user_privacy_settings (
  user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  who_can_send_friend_requests VARCHAR(20) NOT NULL DEFAULT 'everyone'
    CHECK (who_can_send_friend_requests IN ('everyone', 'friends_of_friends', 'no_one')),
  who_can_message VARCHAR(20) NOT NULL DEFAULT 'message_requests'
    CHECK (who_can_message IN ('everyone', 'friends_only', 'message_requests')),
  who_can_see_friends_list VARCHAR(10) NOT NULL DEFAULT 'friends'
    CHECK (who_can_see_friends_list IN ('public', 'friends', 'only_me')),
  default_post_audience VARCHAR(10) NOT NULL DEFAULT 'friends'
    CHECK (default_post_audience IN ('public', 'followers', 'friends', 'only_me')),
  show_online_presence BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- Friend Requests: at most ONE pending request per unordered pair (BR-SOC-02)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS friend_requests (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sender_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  receiver_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status VARCHAR(10) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'rejected', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  responded_at TIMESTAMPTZ,
  CONSTRAINT chk_friend_requests_not_self CHECK (sender_user_id <> receiver_user_id),
  CONSTRAINT chk_friend_requests_response_state CHECK ((status = 'pending') = (responded_at IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_friend_requests_pending_pair
  ON friend_requests (LEAST(sender_user_id, receiver_user_id), GREATEST(sender_user_id, receiver_user_id))
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_friend_requests_receiver_pending
  ON friend_requests (receiver_user_id, id DESC)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_friend_requests_sender_pending
  ON friend_requests (sender_user_id, id DESC)
  WHERE status = 'pending';

-- ----------------------------------------------------------------------------
-- Friendships: single canonical row per pair (user_one_id < user_two_id)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS friendships (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_one_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_two_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_request_id BIGINT REFERENCES friend_requests(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_friendships_canonical_order CHECK (user_one_id < user_two_id),
  CONSTRAINT uq_friendships_pair UNIQUE (user_one_id, user_two_id)
);

CREATE INDEX IF NOT EXISTS idx_friendships_user_two
  ON friendships (user_two_id, user_one_id);

-- ----------------------------------------------------------------------------
-- Follows: origin distinguishes auto-follows from friendship vs. manual (BR-SOC-03/04)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS follows (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  follower_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followed_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('pending', 'active')),
  origin VARCHAR(12) NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual', 'friendship')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  responded_at TIMESTAMPTZ,
  CONSTRAINT chk_follows_not_self CHECK (follower_user_id <> followed_user_id),
  CONSTRAINT uq_follows_pair UNIQUE (follower_user_id, followed_user_id)
);

CREATE INDEX IF NOT EXISTS idx_follows_followed_status
  ON follows (followed_user_id, status, id DESC);

CREATE INDEX IF NOT EXISTS idx_follows_follower_status
  ON follows (follower_user_id, status, id DESC);

-- ----------------------------------------------------------------------------
-- Bilateral Blocks (BR-SOC-06): indexed in both directions for O(log n) checks
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS blocks (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  blocker_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_blocks_not_self CHECK (blocker_user_id <> blocked_user_id),
  CONSTRAINT uq_blocks_pair UNIQUE (blocker_user_id, blocked_user_id)
);

CREATE INDEX IF NOT EXISTS idx_blocks_reverse
  ON blocks (blocked_user_id, blocker_user_id);
