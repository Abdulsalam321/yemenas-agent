-- ============================================================================
-- YAMNA Platform — Migration 004 (Release R4)
-- Scope: Groups (Public/Private, Memberships, Resource Roles),
--        Pages (Multi-Admin, Followers), Arabic-Normalized Search support,
--        Anti-Manipulation Trending support, Notifications + Preferences + FCM Tokens
-- Dialect: PostgreSQL 16+
-- ============================================================================

-- Add Arabic-normalized full name column for FR-17 search
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS full_name_normalized_ar TEXT;

UPDATE users
SET full_name_normalized_ar = LOWER(trim(full_name))
WHERE full_name_normalized_ar IS NULL;

-- ----------------------------------------------------------------------------
-- Groups & Group Memberships (BR-GRP-01..04)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS groups (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_by BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  name VARCHAR(150) NOT NULL CHECK (char_length(trim(name)) >= 2),
  name_normalized_ar TEXT NOT NULL,
  description TEXT CHECK (description IS NULL OR char_length(description) <= 2000),
  privacy_type VARCHAR(15) NOT NULL DEFAULT 'public' CHECK (privacy_type IN ('public', 'private')),
  require_post_approval BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'suspended')),
  members_count INTEGER NOT NULL DEFAULT 1 CHECK (members_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_groups_status_created
  ON groups (status, id DESC);

CREATE TABLE IF NOT EXISTS group_memberships (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  group_id BIGINT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  membership_status VARCHAR(20) NOT NULL DEFAULT 'active'
    CHECK (membership_status IN ('pending', 'active', 'rejected', 'banned')),
  member_role VARCHAR(20) NOT NULL DEFAULT 'member'
    CHECK (member_role IN ('member', 'moderator', 'admin')),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ,
  decided_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT uq_group_memberships_pair UNIQUE (group_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_group_memberships_group_status
  ON group_memberships (group_id, membership_status, id DESC);

CREATE INDEX IF NOT EXISTS idx_group_memberships_user_active
  ON group_memberships (user_id, membership_status);

-- ----------------------------------------------------------------------------
-- Public Pages, Multi-Admins & Followers (BR-PAG-01..03)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pages (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_by BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  page_name VARCHAR(160) NOT NULL CHECK (char_length(trim(page_name)) >= 2),
  page_name_normalized_ar TEXT NOT NULL,
  slug VARCHAR(80) NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,79}$'),
  description TEXT CHECK (description IS NULL OR char_length(description) <= 2000),
  category VARCHAR(80),
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  followers_count INTEGER NOT NULL DEFAULT 0 CHECK (followers_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pages_slug_lower
  ON pages (LOWER(slug));

CREATE INDEX IF NOT EXISTS idx_pages_status_created
  ON pages (status, id DESC);

CREATE TABLE IF NOT EXISTS page_admins (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  admin_role VARCHAR(20) NOT NULL DEFAULT 'editor'
    CHECK (admin_role IN ('owner', 'editor', 'moderator')),
  assigned_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_page_admins_pair UNIQUE (page_id, user_id)
);

CREATE TABLE IF NOT EXISTS page_followers (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  page_id BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_page_followers_pair UNIQUE (page_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_page_followers_user
  ON page_followers (user_id, page_id);

-- Wire referential integrity from posts.group_id and posts.page_id to groups/pages
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_posts_group_id') THEN
    ALTER TABLE posts
      ADD CONSTRAINT fk_posts_group_id FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_posts_page_id') THEN
    ALTER TABLE posts
      ADD CONSTRAINT fk_posts_page_id FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_posts_group_created
  ON posts (group_id, id DESC)
  WHERE group_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_posts_page_created
  ON posts (page_id, id DESC)
  WHERE page_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- Multi-Channel Notifications, Preferences & Device Tokens (FR-19, FR-20, BR-NTF-01..03)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notifications (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  notification_type VARCHAR(50) NOT NULL,
  channel VARCHAR(15) NOT NULL DEFAULT 'in_app' CHECK (channel IN ('in_app', 'push', 'email')),
  is_mandatory BOOLEAN NOT NULL DEFAULT FALSE,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  delivery_status VARCHAR(20) NOT NULL DEFAULT 'sent' CHECK (delivery_status IN ('pending', 'sent', 'failed')),
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_inbox
  ON notifications (user_id, id DESC)
  WHERE channel = 'in_app';

CREATE INDEX IF NOT EXISTS idx_notifications_unread
  ON notifications (user_id)
  WHERE channel = 'in_app' AND read_at IS NULL;

CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  push_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  email_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  friend_requests_push BOOLEAN NOT NULL DEFAULT TRUE,
  comments_push BOOLEAN NOT NULL DEFAULT TRUE,
  reactions_push BOOLEAN NOT NULL DEFAULT TRUE,
  groups_push BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS device_tokens (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider VARCHAR(30) NOT NULL DEFAULT 'firebase' CHECK (provider IN ('firebase')),
  device_platform VARCHAR(20) NOT NULL DEFAULT 'android' CHECK (device_platform IN ('android', 'web')),
  token TEXT NOT NULL UNIQUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_device_tokens_user_active
  ON device_tokens (user_id)
  WHERE is_active = TRUE;
