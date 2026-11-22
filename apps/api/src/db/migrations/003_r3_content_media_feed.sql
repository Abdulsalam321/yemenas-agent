-- ============================================================================
-- YAMNA Platform — Migration 003 (Release R3)
-- Scope: Media Pipeline (EXIF-stripped, size & duration caps per NFR-07),
--        Posts (exclusive container, audience, edit revisions),
--        Nested Comments, Typed Reactions, In-Platform Shares & Feed Indexes
-- Dialect: PostgreSQL 16+
-- ============================================================================

CREATE TABLE IF NOT EXISTS media_assets (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL UNIQUE,
  media_type VARCHAR(10) NOT NULL CHECK (media_type IN ('image', 'video')),
  mime_type VARCHAR(100) NOT NULL CHECK (
    mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm')
  ),
  file_size_bytes BIGINT NOT NULL CHECK (
    file_size_bytes > 0
    AND (
      (media_type = 'image' AND file_size_bytes <= 10485760)
      OR (media_type = 'video' AND file_size_bytes <= 52428800)
    )
  ),
  width INTEGER CHECK (width IS NULL OR width > 0),
  height INTEGER CHECK (height IS NULL OR height > 0),
  duration_seconds INTEGER CHECK (duration_seconds IS NULL OR (duration_seconds > 0 AND duration_seconds <= 180)),
  exif_stripped BOOLEAN NOT NULL DEFAULT FALSE,
  processing_status VARCHAR(20) NOT NULL DEFAULT 'ready'
    CHECK (processing_status IN ('uploaded', 'ready', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_media_assets_owner
  ON media_assets (owner_user_id, id DESC);

-- ----------------------------------------------------------------------------
-- Posts (BR-CNT-01..06: exclusive container, non-empty content, normalized AR)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS posts (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  author_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  group_id BIGINT NULL,
  page_id BIGINT NULL,
  shared_post_id BIGINT NULL REFERENCES posts(id) ON DELETE SET NULL,
  body_text TEXT CHECK (body_text IS NULL OR char_length(body_text) <= 5000),
  body_normalized_ar TEXT,
  post_type VARCHAR(20) NOT NULL DEFAULT 'text' CHECK (post_type IN ('text', 'media', 'share')),
  audience VARCHAR(20) NOT NULL DEFAULT 'friends'
    CHECK (audience IN ('public', 'followers', 'friends', 'only_me')),
  status VARCHAR(30) NOT NULL DEFAULT 'published' CHECK (
    status IN (
      'published',
      'pending_group_approval',
      'pending_moderation',
      'hidden_by_moderation',
      'deleted_by_author',
      'deleted_by_moderation'
    )
  ),
  is_edited BOOLEAN NOT NULL DEFAULT FALSE,
  comments_count INTEGER NOT NULL DEFAULT 0 CHECK (comments_count >= 0),
  reactions_count INTEGER NOT NULL DEFAULT 0 CHECK (reactions_count >= 0),
  shares_count INTEGER NOT NULL DEFAULT 0 CHECK (shares_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_posts_exclusive_container CHECK (NOT (group_id IS NOT NULL AND page_id IS NOT NULL)),
  CONSTRAINT chk_posts_has_content CHECK (
    NULLIF(trim(COALESCE(body_text, '')), '') IS NOT NULL
    OR shared_post_id IS NOT NULL
    OR post_type = 'media'
  )
);

CREATE INDEX IF NOT EXISTS idx_posts_feed
  ON posts (created_at DESC, id DESC)
  WHERE status = 'published';

CREATE INDEX IF NOT EXISTS idx_posts_author_created
  ON posts (author_user_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_posts_shared
  ON posts (shared_post_id)
  WHERE shared_post_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS post_media (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  post_id BIGINT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  media_asset_id BIGINT NOT NULL REFERENCES media_assets(id) ON DELETE RESTRICT,
  sort_order SMALLINT NOT NULL DEFAULT 0 CHECK (sort_order >= 0 AND sort_order < 10),
  CONSTRAINT uq_post_media_pair UNIQUE (post_id, media_asset_id)
);

CREATE INDEX IF NOT EXISTS idx_post_media_asset
  ON post_media (media_asset_id);

CREATE TABLE IF NOT EXISTS post_revisions (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  post_id BIGINT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  previous_body_text TEXT,
  edited_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_post_revisions_post
  ON post_revisions (post_id, id DESC);

-- ----------------------------------------------------------------------------
-- Nested Comments (BR-CNT-07: up to 2 levels in application rules)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS comments (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  post_id BIGINT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  parent_comment_id BIGINT NULL REFERENCES comments(id) ON DELETE CASCADE,
  comment_text TEXT NOT NULL CHECK (char_length(trim(comment_text)) >= 1 AND char_length(comment_text) <= 2000),
  status VARCHAR(30) NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'pending_moderation', 'hidden_by_moderation', 'deleted')),
  reactions_count INTEGER NOT NULL DEFAULT 0 CHECK (reactions_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_comments_post_active
  ON comments (post_id, id ASC)
  WHERE status = 'active';

-- ----------------------------------------------------------------------------
-- Typed Reactions (BR-CNT-08: 1 reaction per user per target, switch/toggle)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reactions (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  target_type VARCHAR(15) NOT NULL CHECK (target_type IN ('post', 'comment')),
  target_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reaction_type VARCHAR(15) NOT NULL CHECK (reaction_type IN ('like', 'love', 'haha', 'wow', 'sad', 'angry')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_reactions_user_target UNIQUE (user_id, target_type, target_id)
);

CREATE INDEX IF NOT EXISTS idx_reactions_target
  ON reactions (target_type, target_id, reaction_type);
