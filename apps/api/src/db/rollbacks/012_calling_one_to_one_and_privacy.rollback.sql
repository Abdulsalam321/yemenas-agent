-- ============================================================================
-- Rollback 012: Reverts Migration 012 (`012_calling_one_to_one_and_privacy.sql`)
-- Cleanly aborts active call locks before dropping calling tables.
-- Stored outside `src/db/migrations/` so DatabaseService never auto-executes it.
-- ============================================================================

BEGIN;

-- Abort any active calls cleanly before teardown
UPDATE calls
SET state = 'ended', end_reason = 'migration_rollback', ended_at = NOW(), updated_at = NOW()
WHERE state IN ('initiated', 'ringing', 'active');

DELETE FROM call_active_participants;

DROP INDEX IF EXISTS idx_call_signal_payloads_expiry;
DROP TABLE IF EXISTS call_signal_payloads;

DROP INDEX IF EXISTS idx_call_events_retention;
DROP INDEX IF EXISTS idx_call_events_call;
DROP TABLE IF EXISTS call_events;

DROP INDEX IF EXISTS idx_call_active_participants_call;
DROP TABLE IF EXISTS call_active_participants;

DROP INDEX IF EXISTS idx_calls_conversation_history;
DROP INDEX IF EXISTS idx_calls_ring_timeout;
DROP INDEX IF EXISTS uq_calls_active_conversation;
DROP TABLE IF EXISTS calls;

ALTER TABLE user_privacy_settings DROP CONSTRAINT IF EXISTS chk_privacy_who_can_call;
ALTER TABLE user_privacy_settings DROP COLUMN IF EXISTS who_can_call;

DELETE FROM schema_migrations WHERE filename = '012_calling_one_to_one_and_privacy.sql';

COMMIT;
