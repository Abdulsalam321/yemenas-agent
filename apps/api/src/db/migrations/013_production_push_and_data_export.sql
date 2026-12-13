-- ============================================================================
-- Migration 013: Phase 2I — Session-Bound Multi-Provider Push & Self-Service Data Export
--
-- Scope (Approved CHAT-DEC-10 Option A & CHAT-DEC-11 Option A):
--   - Extends `device_tokens` with `session_id` (FK to `user_sessions` ON DELETE CASCADE),
--     multi-provider support (`firebase`, `apns`, `web_push`), `ios` platform, `device_label`,
--     Web Push VAPID key material (`web_push_p256dh`, `web_push_auth`), and `last_seen_at`.
--   - Creates `data_export_jobs` for authenticated self-service JSON exports (1 / 7 days).
--   - Dual-compatible with PostgreSQL 16 and PGlite (no CONCURRENTLY, no INCLUDE).
-- ============================================================================

BEGIN;

-- 1. Drop unnamed inline CHECK constraints from Migration 004 on `device_tokens` safely
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'device_tokens'::regclass
      AND contype = 'c'
  LOOP
    EXECUTE format('ALTER TABLE device_tokens DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE device_tokens
  ADD COLUMN IF NOT EXISTS session_id BIGINT REFERENCES user_sessions(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS device_label VARCHAR(100),
  ADD COLUMN IF NOT EXISTS web_push_p256dh TEXT,
  ADD COLUMN IF NOT EXISTS web_push_auth TEXT,
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE device_tokens
  ADD CONSTRAINT chk_device_tokens_provider
    CHECK (provider IN ('firebase', 'apns', 'web_push')),
  ADD CONSTRAINT chk_device_tokens_platform
    CHECK (device_platform IN ('android', 'ios', 'web'));

CREATE INDEX IF NOT EXISTS idx_device_tokens_session
  ON device_tokens (session_id)
  WHERE session_id IS NOT NULL;

-- 2. Self-Service Data Export Jobs (CHAT-DEC-10 Option A — 1 per 7 days, re-authenticated)
CREATE TABLE IF NOT EXISTS data_export_jobs (
  id                  UUID PRIMARY KEY,
  user_id             BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status              VARCHAR(20) NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'completed', 'failed', 'expired')),
  download_token_hash CHAR(64),
  storage_key         TEXT,
  file_size_bytes     BIGINT CHECK (file_size_bytes IS NULL OR file_size_bytes >= 0),
  expires_at          TIMESTAMPTZ NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at        TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_data_export_jobs_user
  ON data_export_jobs (user_id, created_at DESC);

COMMIT;
