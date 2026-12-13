import fs from 'fs';
import os from 'os';
import path from 'path';
import { loadConfig } from '../kernel/config';
import { DatabaseService } from '../kernel/database.service';
import { RebacService } from '../modules/authorization/rebac.service';
import { MessagingRepository } from '../modules/messaging/messaging.repository';

const MIGRATIONS_DIR = path.resolve(__dirname, '../db/migrations');
const ROLLBACK_008_PATH = path.resolve(__dirname, '../db/rollbacks/008_messaging_normalized_schema.rollback.sql');
const MIGRATION_008_FILENAME = '008_messaging_normalized_schema.sql';

interface ExplainPlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Shared Hit Blocks'?: number;
  'Shared Read Blocks'?: number;
  Plans?: ExplainPlanNode[];
}

interface ExplainJsonRoot {
  Plan: ExplainPlanNode;
  'Execution Time': number;
  'Planning Time': number;
}

function collectPlanNodes(node: ExplainPlanNode, acc: ExplainPlanNode[] = []): ExplainPlanNode[] {
  acc.push(node);
  if (Array.isArray(node.Plans)) {
    for (const child of node.Plans) {
      collectPlanNodes(child, acc);
    }
  }
  return acc;
}

function totalSharedBuffers(node: ExplainPlanNode): number {
  return (node['Shared Hit Blocks'] ?? 0) + (node['Shared Read Blocks'] ?? 0);
}

/**
 * Helper that boots an isolated disposable PGlite instance running ONLY migrations 001..007
 * so tests can seed realistic pre-008 legacy data before explicitly applying Migration 008.
 */
async function createPre008IsolatedPglite(dataDir?: string): Promise<{
  query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: T[]; rowCount: number }>;
  exec: (sql: string) => Promise<void>;
  close: () => Promise<void>;
}> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { PGlite } = require('@electric-sql/pglite') as {
    PGlite: new (dir?: string) => {
      waitReady: Promise<void>;
      query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: T[]; affectedRows?: number }>;
      exec: (sql: string) => Promise<unknown>;
      close: () => Promise<void>;
    };
  };

  const pglite = dataDir ? new PGlite(dataDir) : new PGlite();
  await pglite.waitReady;

  await pglite.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename VARCHAR(255) PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const preFiles = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && f < MIGRATION_008_FILENAME)
    .sort();

  for (const file of preFiles) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    await pglite.exec(sql);
    await pglite.query('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING', [file]);
  }

  return {
    query: async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
      const res = await pglite.query<T>(sql, params);
      return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
    },
    exec: async (sql: string) => {
      await pglite.exec(sql);
    },
    close: async () => {
      await pglite.close();
    },
  };
}

async function applyMigration008(exec: (sql: string) => Promise<void>, query: (sql: string, params?: unknown[]) => Promise<unknown>): Promise<void> {
  const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, MIGRATION_008_FILENAME), 'utf8');
  await exec(sql);
  await query('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING', [
    MIGRATION_008_FILENAME,
  ]);
}

async function seedUsers(
  query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: T[]; rowCount: number }>,
  count: number,
): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    const res = await query<{ id: string | number }>(
      `INSERT INTO users (full_name, username, email, password_hash, account_status)
       VALUES ($1, $2, $3, 'hash_placeholder', 'active')
       RETURNING id`,
      [`User ${i}`, `mig_user_${i}`, `mig_user_${i}@yamna.test`],
    );
    ids.push(String(res.rows[0].id));
  }
  return ids;
}

describe('Phase 2A — Migration 008 Normalized Messaging Schema, Rollback Quarantine & Query Plans', () => {
  const rollback008Sql = fs.readFileSync(ROLLBACK_008_PATH, 'utf8');

  test('1 & 2. Migration 008 correctness, all 10 verification checksums, idempotency, and per-message legacy_read_at preservation', async () => {
    const db = await createPre008IsolatedPglite();
    try {
      const [u1, u2, u3, u4] = await seedUsers(db.query, 4);

      // Seed notification_preferences row prior to 008 to verify default TRUE on messages_push
      await db.query(`INSERT INTO notification_preferences (user_id) VALUES ($1)`, [u1]);

      // Seed realistic legacy direct_messages:
      // - Pair (u1, u2): multiple read messages with DISTINCT historical read_at timestamps + unread messages + bidirectional traffic
      // - Pair (u1, u3): one-way messages only (u1 -> u3, all unread) so u1 has 0 incoming rows
      // - Pair (u2, u4): all read + deliberate non-monotonic legacy read (older unread before newer read) to prove legacy_read_at preserves per-row fidelity
      const tRead1 = '2026-01-10T08:00:00.000Z';
      const tRead2 = '2026-01-11T14:30:00.000Z';
      const tRead3 = '2026-01-12T09:15:00.000Z';
      const tRead4 = '2026-01-15T19:45:00.000Z';

      const m1 = (
        await db.query<{ id: string }>(
          `INSERT INTO direct_messages (sender_user_id, recipient_user_id, body_text, read_at, created_at)
           VALUES ($1, $2, 'Pair1 msg 1 (read at T1)', $3, '2026-01-10T07:55:00.000Z') RETURNING id`,
          [u1, u2, tRead1],
        )
      ).rows[0].id;
      const m2 = (
        await db.query<{ id: string }>(
          `INSERT INTO direct_messages (sender_user_id, recipient_user_id, body_text, read_at, created_at)
           VALUES ($1, $2, 'Pair1 msg 2 (read at T2)', $3, '2026-01-11T14:00:00.000Z') RETURNING id`,
          [u1, u2, tRead2],
        )
      ).rows[0].id;
      const m3 = (
        await db.query<{ id: string }>(
          `INSERT INTO direct_messages (sender_user_id, recipient_user_id, body_text, read_at, created_at)
           VALUES ($1, $2, 'Pair1 reply from u2 (read at T3)', $3, '2026-01-12T09:00:00.000Z') RETURNING id`,
          [u2, u1, tRead3],
        )
      ).rows[0].id;
      const m4 = (
        await db.query<{ id: string }>(
          `INSERT INTO direct_messages (sender_user_id, recipient_user_id, body_text, read_at, created_at)
           VALUES ($1, $2, 'Pair1 unread msg from u1', NULL, '2026-01-12T10:00:00.000Z') RETURNING id`,
          [u1, u2],
        )
      ).rows[0].id;
      // Same timestamp as m4 to test deterministic MAX(id) tie-breaking
      const m5 = (
        await db.query<{ id: string }>(
          `INSERT INTO direct_messages (sender_user_id, recipient_user_id, body_text, read_at, created_at)
           VALUES ($1, $2, 'Pair1 unread msg #2 same timestamp', NULL, '2026-01-12T10:00:00.000Z') RETURNING id`,
          [u1, u2],
        )
      ).rows[0].id;

      // Pair (u1, u3): one-way only
      await db.query(
        `INSERT INTO direct_messages (sender_user_id, recipient_user_id, body_text, read_at, created_at)
         VALUES ($1, $2, 'One-way hello to u3', NULL, '2026-01-13T11:00:00.000Z')`,
        [u1, u3],
      );

      // Pair (u2, u4): deliberate non-monotonic legacy read (older unread m6 followed by newer read m7)
      // proves Checksum #9 detects non-monotonic rows AND legacy_read_at preserves NULL for m6 & T4 for m7
      const m6 = (
        await db.query<{ id: string }>(
          `INSERT INTO direct_messages (sender_user_id, recipient_user_id, body_text, read_at, created_at)
           VALUES ($1, $2, 'Pair3 older unread before newer read', NULL, '2026-01-15T18:00:00.000Z') RETURNING id`,
          [u2, u4],
        )
      ).rows[0].id;
      const m7 = (
        await db.query<{ id: string }>(
          `INSERT INTO direct_messages (sender_user_id, recipient_user_id, body_text, read_at, created_at)
           VALUES ($1, $2, 'Pair3 newer read message', $3, '2026-01-15T19:00:00.000Z') RETURNING id`,
          [u2, u4, tRead4],
        )
      ).rows[0].id;

      // Apply Migration 008 (and re-run once to prove idempotency!)
      await applyMigration008(db.exec, db.query);
      await applyMigration008(db.exec, db.query);

      // Verify notification_preferences.messages_push default TRUE
      const prefRes = await db.query<{ messages_push: boolean }>(
        `SELECT messages_push FROM notification_preferences WHERE user_id = $1`,
        [u1],
      );
      expect(prefRes.rows[0].messages_push).toBe(true);

      // --- CHECKSUM 1: Total message count ---
      const c1Dm = Number((await db.query<{ cnt: string }>('SELECT COUNT(*) AS cnt FROM direct_messages')).rows[0].cnt);
      const c1Msg = Number((await db.query<{ cnt: string }>('SELECT COUNT(*) AS cnt FROM messages')).rows[0].cnt);
      expect(c1Msg).toBe(c1Dm);
      expect(c1Msg).toBe(8);

      // --- CHECKSUM 2: MIN(id) and MAX(id) exact match ---
      const c2Dm = (await db.query<{ min_id: string; max_id: string }>('SELECT MIN(id) AS min_id, MAX(id) AS max_id FROM direct_messages')).rows[0];
      const c2Msg = (await db.query<{ min_id: string; max_id: string }>('SELECT MIN(id) AS min_id, MAX(id) AS max_id FROM messages')).rows[0];
      expect(c2Msg).toEqual(c2Dm);

      // --- CHECKSUM 3: Distinct pair count === direct conversations count ---
      const c3Pairs = Number(
        (
          await db.query<{ cnt: string }>(
            `SELECT COUNT(DISTINCT (LEAST(sender_user_id, recipient_user_id)::text || ':' || GREATEST(sender_user_id, recipient_user_id)::text)) AS cnt
             FROM direct_messages`,
          )
        ).rows[0].cnt,
      );
      const c3Convs = Number(
        (await db.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM conversations WHERE conversation_type = 'direct'`)).rows[0].cnt,
      );
      expect(c3Convs).toBe(c3Pairs);
      expect(c3Convs).toBe(3);

      // --- CHECKSUM 4: Participant count === 2 * conversation count ---
      const c4Parts = Number((await db.query<{ cnt: string }>('SELECT COUNT(*) AS cnt FROM conversation_participants')).rows[0].cnt);
      expect(c4Parts).toBe(2 * c3Convs);

      // --- CHECKSUM 5: Total unread count ---
      const c5Dm = Number((await db.query<{ cnt: string }>('SELECT COUNT(*) AS cnt FROM direct_messages WHERE read_at IS NULL')).rows[0].cnt);
      const c5Cp = Number((await db.query<{ cnt: string }>('SELECT COALESCE(SUM(unread_count), 0) AS cnt FROM conversation_participants')).rows[0].cnt);
      expect(c5Cp).toBe(c5Dm);
      expect(c5Cp).toBe(4);

      // --- CHECKSUM 6: Per-pair unread FULL OUTER JOIN (0 mismatches) ---
      const c6Diffs = await db.query(
        `WITH legacy_unread AS (
           SELECT recipient_user_id AS user_id, sender_user_id AS peer_user_id, COUNT(*)::int AS cnt
           FROM direct_messages
           WHERE read_at IS NULL
           GROUP BY recipient_user_id, sender_user_id
         ),
         new_unread AS (
           SELECT user_id, peer_user_id, unread_count AS cnt
           FROM conversation_participants
           WHERE unread_count > 0
         )
         SELECT COALESCE(l.user_id, n.user_id) AS user_id,
                COALESCE(l.peer_user_id, n.peer_user_id) AS peer_user_id,
                COALESCE(l.cnt, 0) AS legacy_cnt,
                COALESCE(n.cnt, 0) AS new_cnt
         FROM legacy_unread l
         FULL OUTER JOIN new_unread n
           ON l.user_id = n.user_id AND l.peer_user_id = n.peer_user_id
         WHERE COALESCE(l.cnt, 0) <> COALESCE(n.cnt, 0)`,
      );
      expect(c6Diffs.rows).toHaveLength(0);

      // --- CHECKSUM 7: Per-participant last_read_message_id & last_read_at (0 mismatches) ---
      const c7Diffs = await db.query(
        `WITH legacy_reads AS (
           SELECT recipient_user_id AS user_id,
                  sender_user_id AS peer_user_id,
                  COALESCE(MAX(id) FILTER (WHERE read_at IS NOT NULL), 0) AS max_read_id,
                  MAX(read_at) FILTER (WHERE read_at IS NOT NULL) AS max_read_at
           FROM direct_messages
           GROUP BY recipient_user_id, sender_user_id
         )
         SELECT cp.user_id, cp.peer_user_id
         FROM conversation_participants cp
         LEFT JOIN legacy_reads lr
           ON lr.user_id = cp.user_id AND lr.peer_user_id = cp.peer_user_id
         WHERE cp.last_read_message_id <> COALESCE(lr.max_read_id, 0)
            OR cp.last_read_at IS DISTINCT FROM lr.max_read_at`,
      );
      expect(c7Diffs.rows).toHaveLength(0);

      // --- CHECKSUM 8: Conversation summary & participant activity (0 mismatches) ---
      const c8ConvDiffs = await db.query(
        `WITH pair_expected AS (
           SELECT DISTINCT ON (pair_key)
             pair_key,
             FIRST_VALUE(sender_user_id) OVER (PARTITION BY pair_key ORDER BY id ASC) AS expected_created_by,
             FIRST_VALUE(id) OVER (PARTITION BY pair_key ORDER BY id DESC) AS expected_last_id,
             FIRST_VALUE(created_at) OVER (PARTITION BY pair_key ORDER BY id DESC) AS expected_last_at
           FROM (
             SELECT dm.*,
                    LEAST(sender_user_id, recipient_user_id)::text || ':' || GREATEST(sender_user_id, recipient_user_id)::text AS pair_key
             FROM direct_messages dm
           ) s
           ORDER BY pair_key
         )
         SELECT c.id
         FROM conversations c
         JOIN pair_expected pe ON pe.pair_key = c.direct_pair_key
         JOIN conversation_participants cp ON cp.conversation_id = c.id
         WHERE c.last_message_id <> pe.expected_last_id
            OR c.last_message_at IS DISTINCT FROM pe.expected_last_at
            OR c.created_by IS DISTINCT FROM pe.expected_created_by
            OR cp.last_activity_msg_id <> pe.expected_last_id
            OR cp.last_activity_at IS DISTINCT FROM pe.expected_last_at`,
      );
      expect(c8ConvDiffs.rows).toHaveLength(0);

      // --- CHECKSUM 9: Full-row tuple hash across all 6 columns + non-monotonic audit ---
      const c9LegacyHash = (
        await db.query<{ h: string }>(
          `SELECT md5(string_agg(
             id::text || '|' || sender_user_id::text || '|' || recipient_user_id::text || '|'
             || body_text || '|' || to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|'
             || COALESCE(to_char(read_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), '<NULL>'),
             E'\n' ORDER BY id ASC
           )) AS h
           FROM direct_messages`,
        )
      ).rows[0].h;

      const c9NewHash = (
        await db.query<{ h: string }>(
          `SELECT md5(string_agg(
             m.id::text || '|' || m.sender_user_id::text || '|' || cp.peer_user_id::text || '|'
             || m.body_text || '|' || to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|'
             || COALESCE(to_char(m.legacy_read_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), '<NULL>'),
             E'\n' ORDER BY m.id ASC
           )) AS h
           FROM messages m
           JOIN conversation_participants cp
             ON cp.conversation_id = m.conversation_id
            AND cp.user_id = m.sender_user_id`,
        )
      ).rows[0].h;
      expect(c9NewHash).toBe(c9LegacyHash);

      const nonMonotonicCnt = Number(
        (
          await db.query<{ cnt: string }>(
            `SELECT COUNT(*) AS cnt
             FROM direct_messages dm
             JOIN conversation_participants cp
               ON cp.user_id = dm.recipient_user_id AND cp.peer_user_id = dm.sender_user_id
             WHERE dm.read_at IS NULL AND dm.id < cp.last_read_message_id`,
          )
        ).rows[0].cnt,
      );
      // Non-monotonic legacy read audit detects exact 1 seeded out-of-order unread row (m6 < m7)
      expect(nonMonotonicCnt).toBe(1);

      // --- Requirement #2: Exact per-message legacy_read_at preservation (including non-monotonic m6=NULL before m7=T4) ---
      const legacyRows = await db.query<{ id: string; legacy_read_at: Date | string | null }>(
        `SELECT id, legacy_read_at FROM messages WHERE id IN ($1, $2, $3, $4, $5, $6, $7) ORDER BY id ASC`,
        [m1, m2, m3, m4, m5, m6, m7],
      );
      const byId = new Map(legacyRows.rows.map((r) => [String(r.id), r.legacy_read_at ? new Date(r.legacy_read_at).toISOString() : null]));
      expect(byId.get(String(m1))).toBe(tRead1); // Distinct T1 preserved, NOT overwritten by T2!
      expect(byId.get(String(m2))).toBe(tRead2);
      expect(byId.get(String(m3))).toBe(tRead3);
      expect(byId.get(String(m4))).toBeNull();
      expect(byId.get(String(m5))).toBeNull();
      expect(byId.get(String(m6))).toBeNull(); // Non-monotonic older unread preserved as NULL despite id < last_read_message_id!
      expect(byId.get(String(m7))).toBe(tRead4);

      // --- CHECKSUM 10: Sequence continuity probe inside rolled-back transaction ---
      const convId = (await db.query<{ id: string }>('SELECT id FROM conversations ORDER BY id ASC LIMIT 1')).rows[0].id;
      await db.query('BEGIN');
      const probe = await db.query<{ id: string }>(
        `INSERT INTO messages (conversation_id, sender_user_id, body_text)
         VALUES ($1, $2, 'Sequence continuity probe')
         RETURNING id`,
        [convId, u1],
      );
      expect(BigInt(probe.rows[0].id)).toBeGreaterThan(BigInt(c2Dm.max_id));
      await db.query('ROLLBACK');
    } finally {
      await db.close();
    }
  });

  test('3. Privacy-preserving rollback copies ONLY accepted messages, quarantines pending & declined requests, preserves auth_rate_limits, and resets direct_messages sequence', async () => {
    const db = await createPre008IsolatedPglite();
    try {
      const [u1, u2, u3, u4] = await seedUsers(db.query, 4);

      // Seed 2 legacy pre-008 messages between u1 and u2 (one read, one unread)
      const legacyRead = (
        await db.query<{ id: string }>(
          `INSERT INTO direct_messages (sender_user_id, recipient_user_id, body_text, read_at)
           VALUES ($1, $2, 'Legacy pre-008 read', '2026-02-01T10:00:00.000Z') RETURNING id`,
          [u1, u2],
        )
      ).rows[0].id;
      const legacyUnread = (
        await db.query<{ id: string }>(
          `INSERT INTO direct_messages (sender_user_id, recipient_user_id, body_text, read_at)
           VALUES ($1, $2, 'Legacy pre-008 unread', NULL) RETURNING id`,
          [u1, u2],
        )
      ).rows[0].id;

      await applyMigration008(db.exec, db.query);

      // 1) Post-008 accepted direct messages in existing (u1, u2) conversation
      const acceptedConvId = (
        await db.query<{ id: string }>(
          `SELECT id FROM conversations WHERE direct_pair_key = $1 AND conversation_type = 'direct'`,
          [`${Math.min(Number(u1), Number(u2))}:${Math.max(Number(u1), Number(u2))}`],
        )
      ).rows[0].id;

      const postAcceptedRead = (
        await db.query<{ id: string }>(
          `INSERT INTO messages (conversation_id, sender_user_id, body_text)
           VALUES ($1, $2, 'Post-008 accepted and read') RETURNING id`,
          [acceptedConvId, u1],
        )
      ).rows[0].id;
      const postAcceptedUnread = (
        await db.query<{ id: string }>(
          `INSERT INTO messages (conversation_id, sender_user_id, body_text)
           VALUES ($1, $2, 'Post-008 accepted and unread') RETURNING id`,
          [acceptedConvId, u1],
        )
      ).rows[0].id;

      // Simulate u2 reading up to postAcceptedRead during 008 (which also covers legacyUnread!)
      const postReadAt = '2026-02-02T12:00:00.000Z';
      await db.query(
        `UPDATE conversation_participants
         SET last_read_message_id = $1, last_read_at = $2, unread_count = 1
         WHERE conversation_id = $3 AND user_id = $4`,
        [postAcceptedRead, postReadAt, acceptedConvId, u2],
      );

      // 2) Post-008 PENDING_REQUEST conversation (u1 -> u3)
      const pendingPairKey = `${Math.min(Number(u1), Number(u3))}:${Math.max(Number(u1), Number(u3))}`;
      const pendingConvId = (
        await db.query<{ id: string }>(
          `INSERT INTO conversations (conversation_type, direct_pair_key, created_by)
           VALUES ('direct', $1, $2) RETURNING id`,
          [pendingPairKey, u1],
        )
      ).rows[0].id;
      await db.query(
        `INSERT INTO conversation_participants (conversation_id, user_id, peer_user_id, request_status)
         VALUES ($1, $2, $3, 'accepted'), ($1, $3, $2, 'pending_request')`,
        [pendingConvId, u1, u3],
      );
      const pendingMsg1 = (
        await db.query<{ id: string }>(
          `INSERT INTO messages (conversation_id, sender_user_id, body_text)
           VALUES ($1, $2, 'Pending request secret #1') RETURNING id`,
          [pendingConvId, u1],
        )
      ).rows[0].id;
      const pendingMsg2 = (
        await db.query<{ id: string }>(
          `INSERT INTO messages (conversation_id, sender_user_id, body_text)
           VALUES ($1, $2, 'Pending request secret #2') RETURNING id`,
          [pendingConvId, u1],
        )
      ).rows[0].id;

      // 3) Post-008 DECLINED conversation (u1 -> u4)
      const declinedPairKey = `${Math.min(Number(u1), Number(u4))}:${Math.max(Number(u1), Number(u4))}`;
      const declinedConvId = (
        await db.query<{ id: string }>(
          `INSERT INTO conversations (conversation_type, direct_pair_key, created_by)
           VALUES ('direct', $1, $2) RETURNING id`,
          [declinedPairKey, u1],
        )
      ).rows[0].id;
      await db.query(
        `INSERT INTO conversation_participants (conversation_id, user_id, peer_user_id, request_status)
         VALUES ($1, $2, $3, 'accepted'), ($1, $3, $2, 'declined')`,
        [declinedConvId, u1, u4],
      );
      const declinedMsg1 = (
        await db.query<{ id: string }>(
          `INSERT INTO messages (conversation_id, sender_user_id, body_text)
           VALUES ($1, $2, 'Declined request secret #1') RETURNING id`,
          [declinedConvId, u1],
        )
      ).rows[0].id;

      // Populate transient messaging_rate_limits row to verify clean drop on rollback
      await db.query(
        `INSERT INTO messaging_rate_limits (bucket_key, request_count, window_started_at, window_expires_at)
         VALUES ($1, 5, NOW(), NOW() + INTERVAL '60 seconds')`,
        [`msg:burst:${u1}`],
      );

      // Execute privacy-preserving rollback
      await db.exec(rollback008Sql);

      // Assert direct_messages has ONLY the 2 pre-008 + 2 accepted post-008 = 4 rows (ZERO pending/declined leaks!)
      const dmRows = await db.query<{ id: string; body_text: string; read_at: string | Date | null }>(
        `SELECT id, body_text, read_at FROM direct_messages ORDER BY id ASC`,
      );
      expect(dmRows.rows.map((r) => String(r.id))).toEqual([
        String(legacyRead),
        String(legacyUnread),
        String(postAcceptedRead),
        String(postAcceptedUnread),
      ]);

      // Verify read receipts on accepted rows were accurately preserved
      const dmById = new Map(dmRows.rows.map((r) => [String(r.id), r.read_at ? new Date(r.read_at).toISOString() : null]));
      expect(dmById.get(String(legacyRead))).toBe('2026-02-01T10:00:00.000Z');
      expect(dmById.get(String(legacyUnread))).toBe(postReadAt);
      expect(dmById.get(String(postAcceptedRead))).toBe(postReadAt);
      expect(dmById.get(String(postAcceptedUnread))).toBeNull();

      // Assert pending & declined messages NEVER leaked to direct_messages
      const leaked = await db.query(
        `SELECT id FROM direct_messages WHERE id IN ($1, $2, $3)`,
        [pendingMsg1, pendingMsg2, declinedMsg1],
      );
      expect(leaked.rows).toHaveLength(0);

      // Assert pending & declined messages ARE safely preserved in quarantine table
      const quarantined = await db.query<{ message_id: string; recipient_request_status: string }>(
        `SELECT message_id, recipient_request_status FROM messaging_rollback_quarantine_messages ORDER BY message_id ASC`,
      );
      expect(quarantined.rows.map((r) => ({ id: String(r.message_id), status: r.recipient_request_status }))).toEqual([
        { id: String(pendingMsg1), status: 'pending_request' },
        { id: String(pendingMsg2), status: 'pending_request' },
        { id: String(declinedMsg1), status: 'declined' },
      ]);

      // Assert 008 tables and messages_push column are dropped, and schema_migrations entry removed
      const droppedTables = await db.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public'
           AND table_name IN ('conversations', 'conversation_participants', 'messages', 'message_deletions', 'messaging_rate_limits')`,
      );
      expect(droppedTables.rows).toHaveLength(0);

      const prefCol = await db.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'notification_preferences' AND column_name = 'messages_push'`,
      );
      expect(prefCol.rows).toHaveLength(0);

      const migRow = await db.query(`SELECT filename FROM schema_migrations WHERE filename = $1`, [MIGRATION_008_FILENAME]);
      expect(migRow.rows).toHaveLength(0);

      // Assert direct_messages.id sequence was reset so new legacy inserts do not collide
      const postRollbackLegacy = await db.query<{ id: string }>(
        `INSERT INTO direct_messages (sender_user_id, recipient_user_id, body_text)
         VALUES ($1, $2, 'Legacy insert after rollback') RETURNING id`,
        [u1, u2],
      );
      expect(BigInt(postRollbackLegacy.rows[0].id)).toBeGreaterThan(BigInt(postAcceptedUnread));

      // Verify clean re-application of Migration 008 works after rollback
      await applyMigration008(db.exec, db.query);
      const reAppliedCount = Number((await db.query<{ cnt: string }>('SELECT COUNT(*) AS cnt FROM messages')).rows[0].cnt);
      expect(reAppliedCount).toBe(5);
    } finally {
      await db.close();
    }
  });

  test('4. auth_rate_limits schema, indexes, and live auth lockout rows remain 100% untouched across Migration 008, messaging quota writes, and rollback', async () => {
    const db = await createPre008IsolatedPglite();
    try {
      // Seed active auth brute-force lockout and OTP buckets before 008
      const lockUntil = '2026-12-01T12:00:00.000Z';
      const winStart = '2026-12-01T11:00:00.000Z';
      await db.query(
        `INSERT INTO auth_rate_limits (bucket_key, failed_count, escalation_level, window_started_at, locked_until, updated_at)
         VALUES
           ('login:id:ali@example.com', 0, 2, $1, $2, $1),
           ('login:ip:10.0.0.1', 3, 0, $1, NULL, $1),
           ('otp_req:+967771234567', 2, 0, $1, NULL, $1)`,
        [winStart, lockUntil],
      );

      const snapshotAuth = async () => {
        const cols = (
          await db.query(
            `SELECT column_name, data_type, character_maximum_length, is_nullable
             FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'auth_rate_limits'
             ORDER BY ordinal_position`,
          )
        ).rows;
        const idxs = (
          await db.query(
            `SELECT indexname, indexdef FROM pg_indexes
             WHERE schemaname = 'public' AND tablename = 'auth_rate_limits'
             ORDER BY indexname`,
          )
        ).rows;
        const rows = (
          await db.query(
            `SELECT bucket_key, failed_count, escalation_level, window_started_at, locked_until, updated_at
             FROM auth_rate_limits
             ORDER BY bucket_key`,
          )
        ).rows;
        return { cols, idxs, rows };
      };

      const before008 = await snapshotAuth();

      await applyMigration008(db.exec, db.query);

      // Exercise messaging_rate_limits atomic UPSERT, 429 saturation, window expiry reset, and TTL cleanup
      const atomicUpsertSql = `
        INSERT INTO messaging_rate_limits (bucket_key, request_count, window_started_at, window_expires_at, updated_at)
        VALUES ($1, 1, NOW(), NOW() + make_interval(secs => $2::int), NOW())
        ON CONFLICT (bucket_key) DO UPDATE
        SET
          request_count = CASE
            WHEN messaging_rate_limits.window_expires_at <= NOW() THEN 1
            ELSE messaging_rate_limits.request_count + 1
          END,
          window_started_at = CASE
            WHEN messaging_rate_limits.window_expires_at <= NOW() THEN NOW()
            ELSE messaging_rate_limits.window_started_at
          END,
          window_expires_at = CASE
            WHEN messaging_rate_limits.window_expires_at <= NOW()
              THEN NOW() + make_interval(secs => $2::int)
            ELSE messaging_rate_limits.window_expires_at
          END,
          updated_at = NOW()
        WHERE messaging_rate_limits.window_expires_at <= NOW()
           OR messaging_rate_limits.request_count < $3
        RETURNING request_count, window_started_at, window_expires_at
      `;

      // Hit burst cap of 3
      expect((await db.query(atomicUpsertSql, ['msg:burst:42', 60, 3])).rows).toHaveLength(1);
      expect((await db.query(atomicUpsertSql, ['msg:burst:42', 60, 3])).rows).toHaveLength(1);
      expect((await db.query(atomicUpsertSql, ['msg:burst:42', 60, 3])).rows).toHaveLength(1);
      // 4th attempt returns 0 rows (capped without WAL write)
      expect((await db.query(atomicUpsertSql, ['msg:burst:42', 60, 3])).rows).toHaveLength(0);

      // Verify Retry-After calculation >= 1
      const retryRes = await db.query<{ retry_after_seconds: number }>(
        `SELECT GREATEST(1, CEIL(EXTRACT(EPOCH FROM (window_expires_at - NOW()))))::int AS retry_after_seconds
         FROM messaging_rate_limits WHERE bucket_key = $1`,
        ['msg:burst:42'],
      );
      expect(retryRes.rows[0].retry_after_seconds).toBeGreaterThanOrEqual(1);
      expect(retryRes.rows[0].retry_after_seconds).toBeLessThanOrEqual(60);

      // Simulate window expiry -> atomic reset back to request_count = 1
      await db.query(
        `UPDATE messaging_rate_limits SET window_expires_at = NOW() - INTERVAL '2 hours' WHERE bucket_key = $1`,
        ['msg:burst:42'],
      );
      const resetRes = await db.query<{ request_count: number }>(atomicUpsertSql, ['msg:burst:42', 60, 3]);
      expect(resetRes.rows).toHaveLength(1);
      expect(resetRes.rows[0].request_count).toBe(1);

      // Run TTL cleanup against an expired messaging bucket
      await db.query(
        `INSERT INTO messaging_rate_limits (bucket_key, request_count, window_started_at, window_expires_at)
         VALUES ('msg:burst:999', 20, NOW() - INTERVAL '3 hours', NOW() - INTERVAL '2 hours')`,
      );
      await db.query(
        `DELETE FROM messaging_rate_limits
         WHERE bucket_key IN (
           SELECT bucket_key FROM messaging_rate_limits
           WHERE window_expires_at < NOW() - INTERVAL '1 hour'
           LIMIT 1000
         )`,
      );

      const after008 = await snapshotAuth();
      expect(after008).toEqual(before008);

      await db.exec(rollback008Sql);
      const afterRollback = await snapshotAuth();
      expect(afterRollback).toEqual(before008);
    } finally {
      await db.close();
    }
  });

  test('5, 6 & 7. Partial-index conflict target on PostgreSQL 16 (negative 42P10 + positive WHERE predicate), uq_conversations_direct_pair concurrency, and uq_messages_idempotency SAVEPOINT rollback', async () => {
    const db = await createPre008IsolatedPglite();
    try {
      const ver = (await db.query<{ version: string }>('SELECT version()')).rows[0].version;
      expect(ver).toMatch(/PostgreSQL 16/i);

      await applyMigration008(db.exec, db.query);
      const [u1, u2] = await seedUsers(db.query, 2);
      const pairKey = `${Math.min(Number(u1), Number(u2))}:${Math.max(Number(u1), Number(u2))}`;

      // --- Requirement #7 (Negative proof): Uncorrected ON CONFLICT (direct_pair_key) without WHERE fails with 42P10 on PG 16 ---
      let pg16ErrorCode: string | undefined;
      try {
        await db.query(
          `INSERT INTO conversations (conversation_type, direct_pair_key, created_by)
           VALUES ('direct', $1, $2)
           ON CONFLICT (direct_pair_key) DO NOTHING`,
          [pairKey, u1],
        );
      } catch (err: unknown) {
        pg16ErrorCode = (err as { code?: string }).code;
      }
      expect(pg16ErrorCode).toBe('42P10');

      // --- Requirement #5 & #7 (Positive proof): Corrected partial-index conflict target under concurrency ---
      await Promise.all(
        Array.from({ length: 10 }, () =>
          db.query(
            `INSERT INTO conversations (conversation_type, direct_pair_key, created_by)
             VALUES ('direct', $1, $2)
             ON CONFLICT (direct_pair_key) WHERE conversation_type = 'direct' DO NOTHING`,
            [pairKey, u1],
          ),
        ),
      );
      const convRows = await db.query<{ id: string }>(
        `SELECT id FROM conversations WHERE direct_pair_key = $1 AND conversation_type = 'direct'`,
        [pairKey],
      );
      expect(convRows.rows).toHaveLength(1);
      const convId = convRows.rows[0].id;

      // Raw duplicate without ON CONFLICT must raise 23505
      let dupPairCode: string | undefined;
      try {
        await db.query(
          `INSERT INTO conversations (conversation_type, direct_pair_key, created_by)
           VALUES ('direct', $1, $2)`,
          [pairKey, u1],
        );
      } catch (err: unknown) {
        dupPairCode = (err as { code?: string }).code;
      }
      expect(dupPairCode).toBe('23505');

      // Group conversations (direct_pair_key IS NULL) are NOT blocked by uq_conversations_direct_pair
      await db.query(
        `INSERT INTO conversations (conversation_type, direct_pair_key, title, created_by)
         VALUES ('group', NULL, 'Group A', $1), ('group', NULL, 'Group B', $1)`,
        [u1],
      );
      const groupCount = Number(
        (await db.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM conversations WHERE conversation_type = 'group'`)).rows[0].cnt,
      );
      expect(groupCount).toBe(2);

      // --- Requirement #6: uq_messages_idempotency + SAVEPOINT rollback of quota on 23505 ---
      const firstMsg = (
        await db.query<{ id: string }>(
          `INSERT INTO messages (conversation_id, sender_user_id, body_text, client_message_id)
           VALUES ($1, $2, 'Idempotent message #1', 'client-uuid-0001')
           RETURNING id`,
          [convId, u1],
        )
      ).rows[0].id;

      // Seed initial quota = 1 for the winning message
      await db.query(
        `INSERT INTO messaging_rate_limits (bucket_key, request_count, window_started_at, window_expires_at)
         VALUES ($1, 1, NOW(), NOW() + INTERVAL '60 seconds')`,
        [`msg:burst:${u1}`],
      );

      // Simulate defensive R-13 SAVEPOINT fallback: increment quota, attempt duplicate insert -> 23505 -> ROLLBACK TO SAVEPOINT -> fetch original
      await db.query('BEGIN');
      await db.query('SAVEPOINT sp_msg_quota_insert');
      await db.query(
        `UPDATE messaging_rate_limits SET request_count = request_count + 1 WHERE bucket_key = $1`,
        [`msg:burst:${u1}`],
      );
      let dupMsgCode: string | undefined;
      try {
        await db.query(
          `INSERT INTO messages (conversation_id, sender_user_id, body_text, client_message_id)
           VALUES ($1, $2, 'Duplicate retry body', 'client-uuid-0001')`,
          [convId, u1],
        );
      } catch (err: unknown) {
        dupMsgCode = (err as { code?: string }).code;
        await db.query('ROLLBACK TO SAVEPOINT sp_msg_quota_insert');
      }
      expect(dupMsgCode).toBe('23505');
      const winner = await db.query<{ id: string }>(
        `SELECT id FROM messages WHERE conversation_id = $1 AND sender_user_id = $2 AND client_message_id = $3`,
        [convId, u1, 'client-uuid-0001'],
      );
      await db.query('COMMIT');

      expect(String(winner.rows[0].id)).toBe(String(firstMsg));
      // Quota rollback verified: still 1, not 2!
      const quotaAfter = (
        await db.query<{ request_count: number }>(
          `SELECT request_count FROM messaging_rate_limits WHERE bucket_key = $1`,
          [`msg:burst:${u1}`],
        )
      ).rows[0].request_count;
      expect(quotaAfter).toBe(1);

      // Multiple NULL client_message_id rows allowed (partial index predicate WHERE client_message_id IS NOT NULL)
      await db.query(
        `INSERT INTO messages (conversation_id, sender_user_id, body_text, client_message_id)
         VALUES ($1, $2, 'Legacy client no idempotency 1', NULL), ($1, $2, 'Legacy client no idempotency 2', NULL)`,
        [convId, u1],
      );
      // Same client_message_id from DIFFERENT sender in same conversation allowed
      await db.query(
        `INSERT INTO messages (conversation_id, sender_user_id, body_text, client_message_id)
         VALUES ($1, $2, 'Peer same client uuid', 'client-uuid-0001')`,
        [convId, u2],
      );
      const totalConvMsgs = Number(
        (await db.query<{ cnt: string }>('SELECT COUNT(*) AS cnt FROM messages WHERE conversation_id = $1', [convId])).rows[0].cnt,
      );
      expect(totalConvMsgs).toBe(4);
    } finally {
      await db.close();
    }
  });

  test('8 & 9. Independent PGlite compatibility (DatabaseService memory:// + disposable file-backed persistence) & exact verification of all 7 documented indexes', async () => {
    // 8A. DatabaseService auto-migration on isolated memory:// PGlite (empty legacy direct_messages edge case)
    const memDb = new DatabaseService(loadConfig({ nodeEnv: 'test', databaseDriver: 'pglite', pgliteDataDir: 'memory://' }));
    await memDb.init();
    try {
      const migs = await memDb.query<{ filename: string }>('SELECT filename FROM schema_migrations ORDER BY filename');
      expect(migs.rows.map((r) => r.filename)).toContain(MIGRATION_008_FILENAME);

      // Verify empty messages table sequence starts cleanly at 1
      const [u1, u2] = await seedUsers(memDb.query.bind(memDb), 2);
      const c = (
        await memDb.query<{ id: string }>(
          `INSERT INTO conversations (conversation_type, direct_pair_key, created_by)
           VALUES ('direct', $1, $2) RETURNING id`,
          [`${Math.min(Number(u1), Number(u2))}:${Math.max(Number(u1), Number(u2))}`, u1],
        )
      ).rows[0].id;
      const firstId = (
        await memDb.query<{ id: string }>(
          `INSERT INTO messages (conversation_id, sender_user_id, body_text)
           VALUES ($1, $2, 'First msg on empty migrated db') RETURNING id`,
          [c, u1],
        )
      ).rows[0].id;
      expect(String(firstId)).toBe('1');

      // --- Requirement #9: Exact definitions of all 7 documented indexes in pg_indexes ---
      const idxRes = await memDb.query<{ indexname: string; tablename: string; indexdef: string }>(
        `SELECT indexname, tablename, indexdef
         FROM pg_indexes
         WHERE schemaname = 'public'
           AND indexname IN (
             'uq_conversations_direct_pair',
             'uq_messages_idempotency',
             'idx_conv_part_inbox_order',
             'idx_conv_part_user_unread',
             'idx_conv_part_user_peer',
             'idx_messages_conv_id_desc',
             'idx_messaging_rate_limits_expires'
           )
         ORDER BY indexname`,
      );
      expect(idxRes.rows).toHaveLength(7);

      const idxMap = new Map(idxRes.rows.map((r) => [r.indexname, r]));

      // Group A: 2 Unique Partial Indexes
      const uqPair = idxMap.get('uq_conversations_direct_pair')!;
      expect(uqPair.tablename).toBe('conversations');
      expect(uqPair.indexdef).toMatch(/^CREATE UNIQUE INDEX uq_conversations_direct_pair ON public\.conversations USING btree \(direct_pair_key\) WHERE \(\(conversation_type\)::text = 'direct'::text\)$/);

      const uqIdem = idxMap.get('uq_messages_idempotency')!;
      expect(uqIdem.tablename).toBe('messages');
      expect(uqIdem.indexdef).toMatch(/^CREATE UNIQUE INDEX uq_messages_idempotency ON public\.messages USING btree \(conversation_id, sender_user_id, client_message_id\) WHERE \(client_message_id IS NOT NULL\)$/);

      // Group B: 4 Query-Plan Indexes
      const idxInbox = idxMap.get('idx_conv_part_inbox_order')!;
      expect(idxInbox.tablename).toBe('conversation_participants');
      expect(idxInbox.indexdef).toMatch(/^CREATE INDEX idx_conv_part_inbox_order ON public\.conversation_participants USING btree \(user_id, request_status, last_activity_at DESC, conversation_id DESC\)$/);

      const idxUnread = idxMap.get('idx_conv_part_user_unread')!;
      expect(idxUnread.tablename).toBe('conversation_participants');
      expect(idxUnread.indexdef).toMatch(/^CREATE INDEX idx_conv_part_user_unread ON public\.conversation_participants USING btree \(user_id, request_status, peer_user_id, unread_count\) WHERE \(unread_count > 0\)$/);

      const idxPeer = idxMap.get('idx_conv_part_user_peer')!;
      expect(idxPeer.tablename).toBe('conversation_participants');
      expect(idxPeer.indexdef).toMatch(/^CREATE INDEX idx_conv_part_user_peer ON public\.conversation_participants USING btree \(user_id, peer_user_id\) WHERE \(peer_user_id IS NOT NULL\)$/);

      const idxMsgs = idxMap.get('idx_messages_conv_id_desc')!;
      expect(idxMsgs.tablename).toBe('messages');
      expect(idxMsgs.indexdef).toMatch(/^CREATE INDEX idx_messages_conv_id_desc ON public\.messages USING btree \(conversation_id, id DESC\)$/);

      // Group C: 1 Rate-Limit TTL Cleanup Index
      const idxRlExp = idxMap.get('idx_messaging_rate_limits_expires')!;
      expect(idxRlExp.tablename).toBe('messaging_rate_limits');
      expect(idxRlExp.indexdef).toMatch(/^CREATE INDEX idx_messaging_rate_limits_expires ON public\.messaging_rate_limits USING btree \(window_expires_at\)$/);
    } finally {
      await memDb.close();
    }

    // 8B. File-backed disposable PGlite directory persistence & restart test (strictly in os.tmpdir())
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yamna-phase2a-pglite-'));
    try {
      const fileDb1 = new DatabaseService(loadConfig({ nodeEnv: 'test', databaseDriver: 'pglite', pgliteDataDir: tmpDir }));
      await fileDb1.init();
      const [u1, u2] = await seedUsers(fileDb1.query.bind(fileDb1), 2);
      const convId = (
        await fileDb1.query<{ id: string }>(
          `INSERT INTO conversations (conversation_type, direct_pair_key, created_by)
           VALUES ('direct', $1, $2)
           ON CONFLICT (direct_pair_key) WHERE conversation_type = 'direct' DO NOTHING
           RETURNING id`,
          [`${Math.min(Number(u1), Number(u2))}:${Math.max(Number(u1), Number(u2))}`, u1],
        )
      ).rows[0].id;
      await fileDb1.query(
        `INSERT INTO messages (conversation_id, sender_user_id, body_text, client_message_id)
         VALUES ($1, $2, 'Persisted across file-backed PGlite restart', 'file-persist-001')`,
        [convId, u1],
      );
      await fileDb1.close();

      // Re-open the same disposable file-backed directory (migration 008 must be skipped idempotently)
      const fileDb2 = new DatabaseService(loadConfig({ nodeEnv: 'test', databaseDriver: 'pglite', pgliteDataDir: tmpDir }));
      await fileDb2.init();
      const persisted = await fileDb2.query<{ body_text: string }>(
        `SELECT body_text FROM messages WHERE client_message_id = 'file-persist-001'`,
      );
      expect(persisted.rows).toHaveLength(1);
      expect(persisted.rows[0].body_text).toBe('Persisted across file-backed PGlite restart');
      await fileDb2.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 8C. Optional external PostgreSQL 16 TCP driver verification when TEST_POSTGRES_URL is provided
    if (process.env.TEST_POSTGRES_URL) {
      const pgDb = new DatabaseService(
        loadConfig({ nodeEnv: 'test', databaseDriver: 'pg', databaseUrl: process.env.TEST_POSTGRES_URL }),
      );
      await pgDb.init();
      try {
        const ver = (await pgDb.query<{ version: string }>('SELECT version()')).rows[0].version;
        expect(ver).toMatch(/PostgreSQL 16/i);
        const idxCnt = Number(
          (
            await pgDb.query<{ cnt: string }>(
              `SELECT COUNT(*) AS cnt FROM pg_indexes
               WHERE schemaname = 'public'
                 AND indexname IN (
                   'uq_conversations_direct_pair',
                   'uq_messages_idempotency',
                   'idx_conv_part_inbox_order',
                   'idx_conv_part_user_unread',
                   'idx_conv_part_user_peer',
                   'idx_messages_conv_id_desc',
                   'idx_messaging_rate_limits_expires'
                 )`,
            )
          ).rows[0].cnt,
        );
        expect(idxCnt).toBe(7);
      } finally {
        await pgDb.close();
      }
    }
  });

  test(
    '10. Query-plan verification via EXPLAIN (ANALYZE, BUFFERS) on 50,000 messages, 250 conversations, 50 users, and 5,000 expired rate-limit rows',
    async () => {
      const db = new DatabaseService(loadConfig({ nodeEnv: 'test', databaseDriver: 'pglite', pgliteDataDir: 'memory://' }));
      await db.init();
      try {
        // Seed 60 users
        await db.query(`
          INSERT INTO users (full_name, username, email, password_hash, account_status)
          SELECT
            'Perf User ' || g,
            'perf_user_' || g,
            'perf_user_' || g || '@yamna.test',
            'hash_placeholder',
            'active'
          FROM generate_series(1, 60) AS g
        `);

        // Seed 250 distinct direct conversations:
        // - User 1 has 50 conversations (users 2..51), mix of accepted (45) and pending_request (5)
        // - Additional 200 conversations among users 2..60 so total = 250 conversations (500 participants)
        await db.query(`
          WITH pairs AS (
            SELECT 1::BIGINT AS u_a, (g + 1)::BIGINT AS u_b
            FROM generate_series(1, 50) AS g
            UNION ALL
            SELECT u_a, u_b
            FROM (
              SELECT a::BIGINT AS u_a, b::BIGINT AS u_b
              FROM generate_series(2, 60) a
              JOIN generate_series(2, 60) b ON b > a
              ORDER BY a, b
              LIMIT 200
            ) extra
          )
          INSERT INTO conversations (conversation_type, direct_pair_key, created_by, last_message_at, created_at, updated_at)
          SELECT
            'direct',
            LEAST(u_a, u_b)::text || ':' || GREATEST(u_a, u_b)::text,
            u_a,
            NOW() - ((ROW_NUMBER() OVER ()) || ' minutes')::INTERVAL,
            NOW() - INTERVAL '30 days',
            NOW() - ((ROW_NUMBER() OVER ()) || ' minutes')::INTERVAL
          FROM pairs
          ON CONFLICT (direct_pair_key) WHERE conversation_type = 'direct' DO NOTHING
        `);

        // Seed 50,000 messages (200 messages per each of the 250 conversations)
        await db.query(`
          INSERT INTO messages (conversation_id, sender_user_id, body_text, created_at)
          SELECT
            c.id,
            CASE WHEN (n % 2) = 0
              THEN split_part(c.direct_pair_key, ':', 1)::BIGINT
              ELSE split_part(c.direct_pair_key, ':', 2)::BIGINT
            END,
            'Perf message #' || n || ' in conv ' || c.id,
            NOW() - ((50001 - ((c.id - 1) * 200 + n)) || ' seconds')::INTERVAL
          FROM conversations c
          CROSS JOIN generate_series(1, 200) AS n
          WHERE c.conversation_type = 'direct'
        `);

        // Sync conversations.last_message_id / last_message_at
        await db.query(`
          UPDATE conversations c
          SET last_message_id = sub.max_id,
              last_message_at = sub.max_at
          FROM (
            SELECT conversation_id, MAX(id) AS max_id, MAX(created_at) AS max_at
            FROM messages
            GROUP BY conversation_id
          ) sub
          WHERE c.id = sub.conversation_id
        `);

        // Populate 500 conversation_participants rows (varied unread_count and request_status)
        await db.query(`
          WITH members AS (
            SELECT c.id AS conversation_id,
                   split_part(c.direct_pair_key, ':', 1)::BIGINT AS user_id,
                   split_part(c.direct_pair_key, ':', 2)::BIGINT AS peer_user_id,
                   c.last_message_id,
                   c.last_message_at,
                   c.created_at
            FROM conversations c
            WHERE c.conversation_type = 'direct'
            UNION ALL
            SELECT c.id AS conversation_id,
                   split_part(c.direct_pair_key, ':', 2)::BIGINT AS user_id,
                   split_part(c.direct_pair_key, ':', 1)::BIGINT AS peer_user_id,
                   c.last_message_id,
                   c.last_message_at,
                   c.created_at
            FROM conversations c
            WHERE c.conversation_type = 'direct'
          )
          INSERT INTO conversation_participants (
            conversation_id, user_id, peer_user_id, request_status,
            unread_count, last_activity_msg_id, last_activity_at, joined_at
          )
          SELECT
            conversation_id,
            user_id,
            peer_user_id,
            CASE WHEN user_id = 1 AND peer_user_id > 46 THEN 'pending_request' ELSE 'accepted' END,
            CASE WHEN (conversation_id % 4) = 0 THEN 3 ELSE 0 END,
            COALESCE(last_message_id, 0),
            last_message_at,
            created_at
          FROM members
        `);

        // Seed 5,000 expired + 200 active rows in messaging_rate_limits
        await db.query(`
          INSERT INTO messaging_rate_limits (bucket_key, request_count, window_started_at, window_expires_at)
          SELECT
            'msg:burst:exp_' || g,
            20,
            NOW() - INTERVAL '3 hours',
            NOW() - INTERVAL '2 hours' - (g || ' seconds')::INTERVAL
          FROM generate_series(1, 5000) AS g
          UNION ALL
          SELECT
            'msg:burst:act_' || g,
            5,
            NOW(),
            NOW() + INTERVAL '60 seconds'
          FROM generate_series(1, 200) AS g
        `);

        // Refresh planner statistics (required before EXPLAIN ANALYZE verification)
        await db.execRaw(`
          ANALYZE users;
          ANALYZE blocks;
          ANALYZE friendships;
          ANALYZE user_privacy_settings;
          ANALYZE conversations;
          ANALYZE conversation_participants;
          ANALYZE messages;
          ANALYZE messaging_rate_limits;
        `);

        const totalMsgs = Number((await db.query<{ cnt: string }>('SELECT COUNT(*) AS cnt FROM messages')).rows[0].cnt);
        const totalConvs = Number((await db.query<{ cnt: string }>('SELECT COUNT(*) AS cnt FROM conversations')).rows[0].cnt);
        expect(totalMsgs).toBe(50_000);
        expect(totalConvs).toBe(250);

        const targetConvId = (
          await db.query<{ id: string }>(
            `SELECT conversation_id AS id FROM conversation_participants WHERE user_id = 1 AND peer_user_id = 2`,
          )
        ).rows[0].id;
        const midMsgId = (
          await db.query<{ id: string }>(
            `SELECT id FROM messages WHERE conversation_id = $1 ORDER BY id DESC OFFSET 50 LIMIT 1`,
            [targetConvId],
          )
        ).rows[0].id;

        const SAMPLE_COUNT = 20; // N=20 measured executions after warm-up for true nearest-rank p95 (index ceil(0.95*20)-1 = 18)
        const runExplain = async (sql: string, params: unknown[] = []): Promise<{
          nodes: ExplainPlanNode[];
          samples: number;
          minMs: number;
          p50Ms: number;
          p95Ms: number;
          maxMs: number;
          buffers: number;
        }> => {
          const times: number[] = [];
          let lastRoot!: ExplainJsonRoot;
          // 1 warm-up + 20 measured executions
          for (let i = 0; i <= SAMPLE_COUNT; i += 1) {
            const res = await db.query<{ 'QUERY PLAN': ExplainJsonRoot[] }>(
              `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`,
              params,
            );
            const root = res.rows[0]['QUERY PLAN'][0];
            lastRoot = root;
            if (i > 0) times.push(root['Execution Time']);
          }
          times.sort((a, b) => a - b);
          const p50Ms = times[Math.ceil(0.5 * times.length) - 1];
          const p95Ms = times[Math.ceil(0.95 * times.length) - 1];
          return {
            nodes: collectPlanNodes(lastRoot.Plan),
            samples: times.length,
            minMs: times[0],
            p50Ms,
            p95Ms,
            maxMs: times[times.length - 1],
            buffers: totalSharedBuffers(lastRoot.Plan),
          };
        };

        // --- Query 1: listConversations (Inbox LIMIT 26) -> idx_conv_part_inbox_order ---
        const q1 = await runExplain(
          `SELECT cp.conversation_id, cp.peer_user_id, cp.unread_count, cp.last_activity_at,
                  m.body_text AS last_message
           FROM conversation_participants cp
           LEFT JOIN messages m ON m.id = cp.last_activity_msg_id
           WHERE cp.user_id = $1
             AND cp.request_status = 'accepted'
           ORDER BY cp.last_activity_at DESC, cp.conversation_id DESC
           LIMIT 26`,
          [1],
        );
        expect(q1.nodes.some((n) => n['Index Name'] === 'idx_conv_part_inbox_order')).toBe(true);
        expect(q1.nodes.some((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'messages')).toBe(false);
        expect(q1.nodes.some((n) => n['Node Type'] === 'Sort')).toBe(false);
        expect(q1.p95Ms).toBeLessThan(20);
        expect(q1.buffers).toBeLessThanOrEqual(150);

        // --- Query 2A: getMessages Initial Latest-41 -> idx_messages_conv_id_desc ---
        const q2Init = await runExplain(
          `SELECT id, conversation_id, sender_user_id, body_text, legacy_read_at, created_at
           FROM messages
           WHERE conversation_id = $1
           ORDER BY id DESC
           LIMIT 41`,
          [targetConvId],
        );
        expect(q2Init.nodes.some((n) => n['Index Name'] === 'idx_messages_conv_id_desc')).toBe(true);
        expect(q2Init.nodes.some((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'messages')).toBe(false);
        expect(q2Init.p95Ms).toBeLessThan(15);
        expect(q2Init.buffers).toBeLessThanOrEqual(60);

        // --- Query 2B: getMessages beforeId backward -> idx_messages_conv_id_desc ---
        const q2Before = await runExplain(
          `SELECT id, conversation_id, sender_user_id, body_text, legacy_read_at, created_at
           FROM messages
           WHERE conversation_id = $1 AND id < $2
           ORDER BY id DESC
           LIMIT 41`,
          [targetConvId, midMsgId],
        );
        expect(q2Before.nodes.some((n) => n['Index Name'] === 'idx_messages_conv_id_desc')).toBe(true);
        expect(q2Before.nodes.some((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'messages')).toBe(false);
        expect(q2Before.p95Ms).toBeLessThan(15);
        expect(q2Before.buffers).toBeLessThanOrEqual(60);

        // --- Query 2C: getMessages sinceId forward -> idx_messages_conv_id_desc ---
        const q2Since = await runExplain(
          `SELECT id, conversation_id, sender_user_id, body_text, legacy_read_at, created_at
           FROM messages
           WHERE conversation_id = $1 AND id > $2
           ORDER BY id ASC
           LIMIT 101`,
          [targetConvId, midMsgId],
        );
        expect(q2Since.nodes.some((n) => n['Index Name'] === 'idx_messages_conv_id_desc')).toBe(true);
        expect(q2Since.nodes.some((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'messages')).toBe(false);
        expect(q2Since.p95Ms).toBeLessThan(15);
        expect(q2Since.buffers).toBeLessThanOrEqual(120);

        // --- Query 3: computeUnreadTotals -> idx_conv_part_user_unread ---
        const q3 = await runExplain(
          `SELECT COALESCE(SUM(cp.unread_count), 0)::int AS total_unread
           FROM conversation_participants cp
           WHERE cp.user_id = $1
             AND cp.request_status = 'accepted'
             AND cp.unread_count > 0
             AND NOT EXISTS (
               SELECT 1 FROM blocks b
               WHERE (b.blocker_user_id = $1 AND b.blocked_user_id = cp.peer_user_id)
                  OR (b.blocker_user_id = cp.peer_user_id AND b.blocked_user_id = $1)
             )`,
          [1],
        );
        expect(q3.nodes.some((n) => n['Index Name'] === 'idx_conv_part_user_unread')).toBe(true);
        expect(q3.nodes.some((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'messages')).toBe(false);
        expect(q3.p95Ms).toBeLessThan(15);
        expect(q3.buffers).toBeLessThanOrEqual(40);

        // --- Query 4: resolveByPeer -> idx_conv_part_user_peer ---
        const q4 = await runExplain(
          `SELECT conversation_id, request_status
           FROM conversation_participants
           WHERE user_id = $1 AND peer_user_id = $2`,
          [1, 2],
        );
        expect(q4.nodes.some((n) => n['Index Name'] === 'idx_conv_part_user_peer')).toBe(true);
        expect(q4.p95Ms).toBeLessThan(5);
        expect(q4.buffers).toBeLessThanOrEqual(10);

        // --- Query 5: purgeExpiredMessagingBuckets -> idx_messaging_rate_limits_expires ---
        const q5 = await runExplain(
          `SELECT bucket_key
           FROM messaging_rate_limits
           WHERE window_expires_at < NOW() - INTERVAL '1 hour'
           ORDER BY window_expires_at ASC
           LIMIT 1000`,
        );
        expect(q5.nodes.some((n) => n['Index Name'] === 'idx_messaging_rate_limits_expires')).toBe(true);
        expect(q5.nodes.some((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'messaging_rate_limits')).toBe(false);
        expect(q5.p95Ms).toBeLessThan(40);
        expect(q5.buffers).toBeLessThanOrEqual(100);

        // Also verify actual batched DELETE execution deletes strictly 1,000 expired rows and keeps all 200 active rows
        const delPlanRes = await db.query<{ 'QUERY PLAN': ExplainJsonRoot[] }>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           DELETE FROM messaging_rate_limits
           WHERE bucket_key IN (
             SELECT bucket_key
             FROM messaging_rate_limits
             WHERE window_expires_at < NOW() - INTERVAL '1 hour'
             ORDER BY window_expires_at ASC
             LIMIT 1000
           )`,
        );
        const delRoot = delPlanRes.rows[0]['QUERY PLAN'][0];
        const delNodes = collectPlanNodes(delRoot.Plan);
        expect(delNodes.some((n) => n['Index Name'] === 'idx_messaging_rate_limits_expires')).toBe(true);
        expect(delNodes.some((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'messaging_rate_limits')).toBe(false);
        const remainingBuckets = Number(
          (await db.query<{ cnt: string }>('SELECT COUNT(*) AS cnt FROM messaging_rate_limits')).rows[0].cnt,
        );
        const remainingActive = Number(
          (
            await db.query<{ cnt: string }>(
              `SELECT COUNT(*) AS cnt FROM messaging_rate_limits WHERE bucket_key LIKE 'msg:burst:act_%'`,
            )
          ).rows[0].cnt,
        );
        expect(remainingBuckets).toBe(4200); // 5000 expired - 1000 deleted + 200 active
        expect(remainingActive).toBe(200);

        const fmt = (r: { samples: number; minMs: number; p50Ms: number; p95Ms: number; maxMs: number; buffers: number }) => ({
          samples: r.samples,
          minMs: Number(r.minMs.toFixed(3)),
          p50Ms: Number(r.p50Ms.toFixed(3)),
          p95Ms: Number(r.p95Ms.toFixed(3)),
          maxMs: Number(r.maxMs.toFixed(3)),
          buffers: r.buffers,
        });

        // --- Query 1B (REV-01 Live Repository SQL): MessagingRepository.buildInboxPageQuery + Batch Hydration ---
        const rebac = new RebacService(db);
        const liveRepo = new MessagingRepository(db, rebac);
        const liveInboxQuery = liveRepo.buildInboxPageQuery({
          userId: '1',
          folder: 'inbox',
          unreadOnly: false,
          queryText: null,
          cursor: null,
          limit: 25,
        });
        const q1LivePage = await runExplain(liveInboxQuery.sql, liveInboxQuery.sqlParams);
        expect(q1LivePage.nodes.some((n) => n['Index Name'] === 'idx_conv_part_inbox_order')).toBe(true);
        expect(q1LivePage.nodes.some((n) => n['Node Type'] === 'Sort')).toBe(false);
        expect(q1LivePage.nodes.some((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'messages')).toBe(false);
        expect(q1LivePage.buffers).toBeLessThanOrEqual(150);

        // Also validate cursor pagination on the live repository SQL (row-value B-tree predicate on idx_conv_part_inbox_order).
        // Note: In this synthetic seed, user 1's conversations (c.id 1..50) sit in the oldest 18% of table-wide last_activity_at,
        // so PG's single-column histogram underestimates rows remaining (< LIMIT) and may choose Bitmap Index Scan + tiny Sort
        // on idx_conv_part_inbox_order; we verify index usage, zero Seq Scan on messages, and <= 150 buffers honestly.
        const livePageRows = (await db.query<{ conversation_id: string; last_activity_at: string | Date; last_activity_msg_id: string }>(
          liveInboxQuery.sql,
          liveInboxQuery.sqlParams,
        )).rows;
        expect(livePageRows).toHaveLength(26);
        const row25 = livePageRows[24];
        const liveCursorQuery = liveRepo.buildInboxPageQuery({
          userId: '1',
          folder: 'inbox',
          unreadOnly: false,
          queryText: null,
          cursor: {
            lastActivityAt: new Date(row25.last_activity_at).toISOString(),
            conversationId: String(row25.conversation_id),
          },
          limit: 25,
        });
        const q1LiveCursor = await runExplain(liveCursorQuery.sql, liveCursorQuery.sqlParams);
        expect(q1LiveCursor.nodes.some((n) => n['Index Name'] === 'idx_conv_part_inbox_order')).toBe(true);
        expect(q1LiveCursor.nodes.some((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'messages')).toBe(false);
        expect(q1LiveCursor.buffers).toBeLessThanOrEqual(150);

        // Measure batch hydration steps honestly alongside the indexed page scan
        const pageConvIds = livePageRows.map((r) => String(r.conversation_id));
        const pageMsgIds = livePageRows.map((r) => String(r.last_activity_msg_id));
        const q1LiveLastMsgs = await runExplain(
          `SELECT id, body_text, sender_user_id FROM messages WHERE id = ANY($1::bigint[])`,
          [pageMsgIds],
        );
        const q1LivePeerMeta = await runExplain(
          `SELECT peer_cp.conversation_id, u.id AS peer_id, u.username, u.full_name, u.avatar_media_id, u.account_status,
                  peer_cp.request_status, peer_cp.last_read_message_id, ups.who_can_message,
                  EXISTS (SELECT 1 FROM friendships f WHERE f.user_one_id = LEAST($1::bigint, peer_cp.user_id) AND f.user_two_id = GREATEST($1::bigint, peer_cp.user_id)) AS is_friend
           FROM conversation_participants peer_cp
           JOIN users u ON u.id = peer_cp.user_id
           LEFT JOIN user_privacy_settings ups ON ups.user_id = peer_cp.user_id
           WHERE peer_cp.conversation_id = ANY($2::bigint[]) AND peer_cp.user_id <> $1::bigint`,
          ['1', pageConvIds],
        );
        expect(q1LivePage.buffers + q1LiveLastMsgs.buffers).toBeLessThanOrEqual(150);
        expect(q1LiveLastMsgs.nodes.some((n) => n['Node Type'] === 'Sort')).toBe(false);
        expect(q1LivePeerMeta.nodes.some((n) => n['Node Type'] === 'Sort')).toBe(false);

        // Log true N=20 percentile metrics cleanly for Phase 2A / Gate 2AB-Close report evidence
        // eslint-disable-next-line no-console
        console.log(
          '[PHASE_2A_EXPLAIN_METRICS]',
          JSON.stringify({
            listConversations: fmt(q1),
            rev01LiveInboxPage: fmt(q1LivePage),
            rev01LiveInboxCursorPage: {
              ...fmt(q1LiveCursor),
              hasBitmapTailSort: q1LiveCursor.nodes.some((n) => n['Node Type'] === 'Sort'),
            },
            rev01LiveLastMsgsBatch: fmt(q1LiveLastMsgs),
            rev01LivePeerMetaBatch: fmt(q1LivePeerMeta),
            rev01LivePagePlusMsgsBuffers: q1LivePage.buffers + q1LiveLastMsgs.buffers,
            rev01LiveCombinedAllTablesBuffers:
              q1LivePage.buffers + q1LiveLastMsgs.buffers + q1LivePeerMeta.buffers,
            getMessagesInit: fmt(q2Init),
            getMessagesBefore: fmt(q2Before),
            getMessagesSince: fmt(q2Since),
            computeUnreadTotals: fmt(q3),
            resolveByPeer: fmt(q4),
            purgeExpiredRateLimitsSelect: fmt(q5),
            purgeExpiredRateLimitsDeleteSingleRun: {
              samples: 1,
              executionMs: Number(delRoot['Execution Time'].toFixed(3)),
              buffers: totalSharedBuffers(delRoot.Plan),
            },
          }),
        );
      } finally {
        await db.close();
      }
    },
    60_000,
  );

  test('7. REV-07: Rollback Step 2A preserves untouched non-monotonic legacy unread rows (read_at IS NULL) while still syncing genuine post-008 reads', async () => {
    const db = await createPre008IsolatedPglite();
    try {
      await db.exec(`
        INSERT INTO users (full_name, username, email, password_hash, account_status)
        VALUES
          ('سالم القديم', 'rev07_sender', 'rev07_sender@yamna.ye', 'hash', 'active'),
          ('نورة القديمة', 'rev07_recv', 'rev07_recv@yamna.ye', 'hash', 'active');
      `);
      const u1 = String((await db.query<{ id: string }>(`SELECT id FROM users WHERE username = 'rev07_sender'`)).rows[0].id);
      const u2 = String((await db.query<{ id: string }>(`SELECT id FROM users WHERE username = 'rev07_recv'`)).rows[0].id);

      // Seed anomalous non-monotonic legacy pair: dm1 unread (read_at IS NULL), dm2 newer & read!
      const readAtT2 = '2026-02-01T10:00:00.000Z';
      const dm1 = String(
        (
          await db.query<{ id: string }>(
            `INSERT INTO direct_messages (sender_user_id, recipient_user_id, body_text, read_at, created_at)
             VALUES ($1, $2, 'Older anomalous unread', NULL, '2026-02-01T09:00:00.000Z') RETURNING id`,
            [u1, u2],
          )
        ).rows[0].id,
      );
      const dm2 = String(
        (
          await db.query<{ id: string }>(
            `INSERT INTO direct_messages (sender_user_id, recipient_user_id, body_text, read_at, created_at)
             VALUES ($1, $2, 'Newer already read', $3, '2026-02-01T09:30:00.000Z') RETURNING id`,
            [u1, u2, readAtT2],
          )
        ).rows[0].id,
      );

      // Apply Migration 008, do NOT advance watermark, then immediately run rollback
      const migration008Sql = fs.readFileSync(path.join(MIGRATIONS_DIR, MIGRATION_008_FILENAME), 'utf8');
      const rollback008Sql = fs.readFileSync(ROLLBACK_008_PATH, 'utf8');
      await db.exec(migration008Sql);
      await db.exec(rollback008Sql);

      // Verify dm1.read_at was NOT falsely corrupted by untouched pre-008 watermark!
      const afterUntouched = await db.query<{ id: string; read_at: string | Date | null }>(
        `SELECT id, read_at FROM direct_messages WHERE id IN ($1, $2) ORDER BY id ASC`,
        [dm1, dm2],
      );
      expect(afterUntouched.rows[0].read_at).toBeNull();
      expect(new Date(afterUntouched.rows[1].read_at as string | Date).toISOString()).toBe(readAtT2);
    } finally {
      await db.close();
    }
  });
});
