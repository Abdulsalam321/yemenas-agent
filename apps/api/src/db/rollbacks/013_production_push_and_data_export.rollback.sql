-- ============================================================================
-- Rollback 013: Reverts Migration 013 (`013_production_push_and_data_export.sql`)
-- Stored outside `src/db/migrations/` so DatabaseService never auto-executes it.
-- ============================================================================

BEGIN;

DROP INDEX IF EXISTS idx_data_export_jobs_user;
DROP TABLE IF EXISTS data_export_jobs;

DROP INDEX IF EXISTS idx_device_tokens_session;

-- Remove non-firebase / ios tokens before restoring 004 constraints
DELETE FROM device_tokens WHERE provider <> 'firebase' OR device_platform = 'ios';

ALTER TABLE device_tokens
  DROP CONSTRAINT IF EXISTS chk_device_tokens_platform,
  DROP CONSTRAINT IF EXISTS chk_device_tokens_provider;

ALTER TABLE device_tokens
  DROP COLUMN IF EXISTS last_seen_at,
  DROP COLUMN IF EXISTS web_push_auth,
  DROP COLUMN IF EXISTS web_push_p256dh,
  DROP COLUMN IF EXISTS device_label,
  DROP COLUMN IF EXISTS session_id;

ALTER TABLE device_tokens
  ADD CONSTRAINT device_tokens_provider_check CHECK (provider IN ('firebase')),
  ADD CONSTRAINT device_tokens_device_platform_check CHECK (device_platform IN ('android', 'web'));

DELETE FROM schema_migrations WHERE filename = '013_production_push_and_data_export.sql';

COMMIT;
