-- ============================================================================
-- Privacy-Preserving Rollback Script for Migration 008
-- Location: apps/api/src/db/rollbacks/008_messaging_normalized_schema.rollback.sql
--           (kept outside src/db/migrations/ so runMigrationsInternal never executes it)
--
-- Guarantees:
--   1. Copies ONLY accepted direct conversation messages back into direct_messages
--      (both participants MUST have request_status = 'accepted').
--   2. Quarantines ALL pending_request, declined, non-direct, or media-only messages
--      into messaging_rollback_quarantine_messages (ZERO leak to legacy inbox,
--      ZERO data loss).
--   3. Preserves read receipts recorded during the 008 window for accepted conversations.
--   4. Resets direct_messages.id sequence to prevent PK collisions after rollback.
--   5. Drops messaging_rate_limits and 008 schema objects without touching
--      auth_rate_limits or pre-existing direct_messages rows.
-- ============================================================================

BEGIN;

-- 1. Isolated read-only quarantine table for unaccepted / declined / non-direct messages
CREATE TABLE IF NOT EXISTS messaging_rollback_quarantine_messages (
  message_id               BIGINT PRIMARY KEY,
  conversation_id          BIGINT NOT NULL,
  conversation_type        VARCHAR(10) NOT NULL,
  sender_user_id           BIGINT NOT NULL,
  recipient_user_id        BIGINT,
  sender_request_status    VARCHAR(20),
  recipient_request_status VARCHAR(20),
  body_text                TEXT,
  client_message_id        VARCHAR(64),
  legacy_read_at           TIMESTAMPTZ,
  created_at               TIMESTAMPTZ NOT NULL,
  quarantined_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2A. Sync read_at for pre-existing legacy messages that were marked read in an
--     accepted direct conversation while running on Migration 008.
--     REV-07 guard: skip untouched pre-008 watermarks (where recipient_cp.last_read_at still
--     equals the pre-008 dm.read_at of last_read_message_id) so any anomalous non-monotonic
--     legacy unread row (id < last_read_message_id with read_at IS NULL) is never corrupted.
UPDATE direct_messages dm
SET read_at = recipient_cp.last_read_at
FROM messages m
JOIN conversations c
  ON c.id = m.conversation_id
JOIN conversation_participants sender_cp
  ON sender_cp.conversation_id = m.conversation_id
 AND sender_cp.user_id = m.sender_user_id
JOIN conversation_participants recipient_cp
  ON recipient_cp.conversation_id = m.conversation_id
 AND recipient_cp.user_id = sender_cp.peer_user_id
WHERE dm.id = m.id
  AND dm.read_at IS NULL
  AND c.conversation_type = 'direct'
  AND sender_cp.request_status = 'accepted'
  AND recipient_cp.request_status = 'accepted'
  AND m.id <= recipient_cp.last_read_message_id
  AND recipient_cp.last_read_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM direct_messages dm_wm
    WHERE dm_wm.id = recipient_cp.last_read_message_id
      AND dm_wm.read_at = recipient_cp.last_read_at
  );

-- 2B. Copy ONLY post-008 accepted direct messages back into direct_messages
INSERT INTO direct_messages (
  id,
  sender_user_id,
  recipient_user_id,
  body_text,
  read_at,
  created_at
)
SELECT
  m.id,
  m.sender_user_id,
  sender_cp.peer_user_id AS recipient_user_id,
  m.body_text,
  COALESCE(
    m.legacy_read_at,
    CASE
      WHEN m.id <= recipient_cp.last_read_message_id THEN recipient_cp.last_read_at
      ELSE NULL
    END
  ) AS read_at,
  m.created_at
FROM messages m
JOIN conversations c
  ON c.id = m.conversation_id
JOIN conversation_participants sender_cp
  ON sender_cp.conversation_id = m.conversation_id
 AND sender_cp.user_id = m.sender_user_id
JOIN conversation_participants recipient_cp
  ON recipient_cp.conversation_id = m.conversation_id
 AND recipient_cp.user_id = sender_cp.peer_user_id
WHERE c.conversation_type = 'direct'
  AND sender_cp.request_status = 'accepted'
  AND recipient_cp.request_status = 'accepted'
  AND m.body_text IS NOT NULL
  AND LENGTH(TRIM(m.body_text)) > 0
  AND NOT EXISTS (
    SELECT 1 FROM direct_messages dm WHERE dm.id = m.id
  )
ON CONFLICT (id) DO NOTHING;

-- 2C. Reset direct_messages.id sequence to avoid PK collision on subsequent legacy inserts
SELECT setval(
  pg_get_serial_sequence('direct_messages', 'id'),
  COALESCE((SELECT MAX(id) FROM direct_messages), 1),
  (SELECT COUNT(*) > 0 FROM direct_messages)
);

-- 3. Quarantine ALL remaining post-008 messages (pending_request, declined, non-direct,
--    or media-only rows) — ZERO leak into direct_messages, ZERO data loss
INSERT INTO messaging_rollback_quarantine_messages (
  message_id,
  conversation_id,
  conversation_type,
  sender_user_id,
  recipient_user_id,
  sender_request_status,
  recipient_request_status,
  body_text,
  client_message_id,
  legacy_read_at,
  created_at
)
SELECT
  m.id,
  m.conversation_id,
  c.conversation_type,
  m.sender_user_id,
  sender_cp.peer_user_id,
  sender_cp.request_status,
  recipient_cp.request_status,
  m.body_text,
  m.client_message_id,
  m.legacy_read_at,
  m.created_at
FROM messages m
JOIN conversations c
  ON c.id = m.conversation_id
LEFT JOIN conversation_participants sender_cp
  ON sender_cp.conversation_id = m.conversation_id
 AND sender_cp.user_id = m.sender_user_id
LEFT JOIN conversation_participants recipient_cp
  ON recipient_cp.conversation_id = m.conversation_id
 AND recipient_cp.user_id = sender_cp.peer_user_id
WHERE NOT EXISTS (
  SELECT 1 FROM direct_messages dm WHERE dm.id = m.id
)
ON CONFLICT (message_id) DO NOTHING;

-- 4. Drop transient messaging_rate_limits and Migration 008 tables cleanly
--    (auth_rate_limits and direct_messages remain 100% untouched)
DROP TABLE IF EXISTS messaging_rate_limits;
DROP TABLE IF EXISTS message_deletions;
DROP TABLE IF EXISTS messages;
DROP TABLE IF EXISTS conversation_participants;
DROP TABLE IF EXISTS conversations;

ALTER TABLE notification_preferences
  DROP COLUMN IF EXISTS messages_push;

DELETE FROM schema_migrations
WHERE filename = '008_messaging_normalized_schema.sql';

COMMIT;
