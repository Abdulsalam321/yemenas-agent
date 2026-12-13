-- ============================================================================
-- Rollback 011: Reverts Migration 011 (`011_messaging_polls_and_chat_events.sql`)
-- Stored outside `src/db/migrations/` so DatabaseService never auto-executes it.
-- ============================================================================

BEGIN;

DROP TABLE IF EXISTS chat_event_attendees;
DROP INDEX IF EXISTS idx_chat_events_conversation;
DROP TABLE IF EXISTS chat_events;

DROP INDEX IF EXISTS idx_poll_votes_poll_user;
DROP TABLE IF EXISTS poll_votes;
DROP TABLE IF EXISTS poll_options;
DROP INDEX IF EXISTS idx_polls_conversation;
DROP TABLE IF EXISTS polls;

DELETE FROM schema_migrations WHERE filename = '011_messaging_polls_and_chat_events.sql';

COMMIT;
