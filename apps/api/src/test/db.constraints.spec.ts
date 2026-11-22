import { loadConfig } from '../kernel/config';
import { DatabaseService } from '../kernel/database.service';

describe('Database Constraints, Indexes & Immutability Triggers (PostgreSQL)', () => {
  let db: DatabaseService;

  beforeAll(async () => {
    const config = loadConfig({ nodeEnv: 'test', pgliteDataDir: 'memory://' });
    db = new DatabaseService(config);
    await db.init();
  });

  afterAll(async () => {
    await db.close();
  });

  test('Runs genuine PostgreSQL engine and seeds all 3 platform roles & 10 permissions', async () => {
    const ver = await db.query<{ version: string }>('SELECT version()');
    expect(ver.rows[0].version).toContain('PostgreSQL');

    const roles = await db.query<{ code: string }>('SELECT code FROM roles ORDER BY code');
    expect(roles.rows.map((r) => r.code)).toEqual(['ADMIN', 'MODERATOR', 'SUPER_ADMIN']);

    const perms = await db.query<{ cnt: string | number }>('SELECT COUNT(*) AS cnt FROM permissions');
    expect(Number(perms.rows[0].cnt)).toBe(10);
  });

  test('Enforces case-insensitive unique username/email indexes and CHECK constraints', async () => {
    await db.query(
      `INSERT INTO users (full_name, username, email, phone_e164, password_hash, birth_date)
       VALUES ('Ali Saleh', 'Ali_Yemen', 'Ali@Example.com', '+967771000001', 'hash1', '1998-01-01')`,
    );

    // Case-insensitive duplicate username rejected
    await expect(
      db.query(
        `INSERT INTO users (full_name, username, email, password_hash, birth_date)
         VALUES ('Ali 2', 'ali_yemen', 'ali2@example.com', 'hash2', '1998-01-01')`,
      ),
    ).rejects.toThrow();

    // Case-insensitive duplicate email rejected
    await expect(
      db.query(
        `INSERT INTO users (full_name, username, email, password_hash, birth_date)
         VALUES ('Ali 3', 'ali_yemen_3', 'ali@example.com', 'hash3', '1998-01-01')`,
      ),
    ).rejects.toThrow();

    // Invalid account_status CHECK rejected
    await expect(
      db.query(
        `INSERT INTO users (full_name, username, email, password_hash, birth_date, account_status)
         VALUES ('Bad Status', 'bad_status_user', 'bad@example.com', 'hash', '1998-01-01', 'hacked_status')`,
      ),
    ).rejects.toThrow();

    // Invalid E.164 phone CHECK rejected
    await expect(
      db.query(
        `INSERT INTO users (full_name, username, email, phone_e164, password_hash, birth_date)
         VALUES ('Bad Phone', 'bad_phone_user', 'badp@example.com', '0771234567', 'hash', '1998-01-01')`,
      ),
    ).rejects.toThrow();
  });

  test('PostgreSQL trigger strictly prevents UPDATE and DELETE on audit_logs (Append-Only NFR-13)', async () => {
    const ins = await db.query<{ id: string | number }>(
      `INSERT INTO audit_logs (action_code, reason) VALUES ('TEST_IMMUTABLE_EVENT', 'Verify append-only') RETURNING id`,
    );
    const id = ins.rows[0].id;

    await expect(
      db.query(`UPDATE audit_logs SET reason = 'TAMPERED' WHERE id = $1`, [id]),
    ).rejects.toThrow(/append-only and immutable/i);

    await expect(
      db.query(`DELETE FROM audit_logs WHERE id = $1`, [id]),
    ).rejects.toThrow(/append-only and immutable/i);

    // Verify original record remained untouched
    const check = await db.query<{ reason: string }>(`SELECT reason FROM audit_logs WHERE id = $1`, [id]);
    expect(check.rows[0].reason).toBe('Verify append-only');
  });
});
