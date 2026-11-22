import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import fs from 'fs';
import path from 'path';
import { Pool, PoolClient } from 'pg';
import { AppConfig } from './config';
import { APP_CONFIG } from './crypto.service';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export type AfterCommitCallback = () => void | Promise<void>;

export interface AfterCommitErrorInfo {
  error: unknown;
  callbackIndex: number;
  totalCallbacks: number;
}

export interface DbExecutor {
  readonly isTransaction?: boolean;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  afterCommit(callback: AfterCommitCallback): void;
}

interface ActiveTransactionFrame {
  readonly runQuery: <R = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<QueryResult<R>>;
  readonly callbacks: AfterCommitCallback[];
  readonly depth: number;
  savepointSeq: number;
  active: boolean;
}

interface PGliteLike {
  waitReady: Promise<void>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[]; affectedRows?: number }>;
  exec(sql: string): Promise<unknown>;
  close(): Promise<void>;
}

/**
 * Real PostgreSQL Database Service supporting two drivers with identical SQL:
 *  - "pg": Production PostgreSQL server via node-postgres Pool
 *  - "pglite": Embedded real PostgreSQL 16+ (WASM) for zero-daemon local dev & tests
 */
@Injectable()
export class DatabaseService implements DbExecutor, OnModuleInit, OnModuleDestroy {
  public readonly isTransaction = false;
  /**
   * Optional error observer for afterCommit side-effect failures.
   * Never causes a committed database transaction to throw or report rollback.
   */
  public onAfterCommitError?: (info: AfterCommitErrorInfo) => void;

  private pgPool: Pool | null = null;
  private pglite: PGliteLike | null = null;
  private initialized = false;
  private initPromise: Promise<void> | null = null;

  // Serializes transactions on single-connection PGlite to ensure strict ACID isolation under concurrency
  private pgliteLock: Promise<void> = Promise.resolve();
  // Tracks active transaction frames across async calls to support nested SAVEPOINTs & afterCommit ordering
  private readonly txContext = new AsyncLocalStorage<ActiveTransactionFrame>();

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async onModuleInit(): Promise<void> {
    await this.init();
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) {
      await this.initPromise;
      return;
    }

    this.initPromise = (async () => {
      if (this.config.databaseDriver === 'pg') {
        if (!this.config.databaseUrl) {
          throw new Error('DATABASE_URL is required when DATABASE_DRIVER=pg');
        }
        this.pgPool = new Pool({
          connectionString: this.config.databaseUrl,
          max: 20,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 10_000,
        });
        await this.pgPool.query('SELECT 1');
      } else {
        const dataDir = this.config.pgliteDataDir;
        if (dataDir && dataDir !== 'memory://') {
          fs.mkdirSync(dataDir, { recursive: true });
          // Clean stale lockfiles left by an abrupt Windows process termination before opening PGlite
          for (const lockFile of ['postmaster.pid', '.s.PGSQL.5432.lock.out']) {
            const fullLock = path.join(dataDir, lockFile);
            if (fs.existsSync(fullLock)) {
              try {
                fs.unlinkSync(fullLock);
              } catch {
                // Ignore if already removed
              }
            }
          }
        }
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const mod = require('@electric-sql/pglite') as {
          PGlite: new (dataDir?: string) => PGliteLike;
        };
        this.pglite = dataDir === 'memory://' ? new mod.PGlite() : new mod.PGlite(dataDir);
        await this.pglite.waitReady;
      }

      await this.runMigrationsInternal();
      this.initialized = true;
    })();

    try {
      await this.initPromise;
    } catch (err) {
      this.initPromise = null;
      throw err;
    }
  }

  getDriver(): 'pglite' | 'pg' {
    return this.config.databaseDriver;
  }

  private async rawQuery<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    if (this.pgPool) {
      const res = await this.pgPool.query(sql, params);
      return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
    }
    if (!this.pglite) throw new Error('Database is not initialized.');
    return this.withPgliteLock(async () => {
      const res = await this.pglite!.query<T>(sql, params);
      return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
    });
  }

  private async rawExec(sql: string): Promise<void> {
    if (this.pgPool) {
      await this.pgPool.query(sql);
      return;
    }
    if (!this.pglite) throw new Error('Database is not initialized.');
    await this.withPgliteLock(async () => {
      await this.pglite!.exec(sql);
    });
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    if (!this.initialized) {
      await this.init();
    }
    return this.rawQuery<T>(sql, params);
  }

  async execRaw(sql: string): Promise<void> {
    if (!this.initialized) {
      await this.init();
    }
    await this.rawExec(sql);
  }

  isInTransaction(): boolean {
    return Boolean(this.txContext.getStore()?.active);
  }

  afterCommit(callback: AfterCommitCallback): void {
    const activeFrame = this.txContext.getStore();
    if (activeFrame?.active) {
      activeFrame.callbacks.push(callback);
      return;
    }
    void this.executeAfterCommitCallbacks([callback]);
  }

  /**
   * Registers a post-commit side effect when running inside a transaction (awaiting it
   * strictly after the outermost COMMIT succeeds and discarding it on ROLLBACK), OR executes
   * and awaits it immediately with isolated error handling when no transaction is active.
   */
  async runAfterCommit(executor: DbExecutor | undefined, callback: AfterCommitCallback): Promise<void> {
    if (executor?.isTransaction) {
      executor.afterCommit(callback);
      return;
    }
    const activeFrame = this.txContext.getStore();
    if (activeFrame?.active) {
      activeFrame.callbacks.push(callback);
      return;
    }
    await this.executeAfterCommitCallbacks([callback]);
  }

  private createTransactionExecutor(frame: ActiveTransactionFrame): DbExecutor {
    return {
      isTransaction: true,
      query: async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
        if (!frame.active) {
          throw new Error('Cannot execute query on a completed database transaction.');
        }
        return frame.runQuery<R>(sql, params);
      },
      afterCommit: (callback: AfterCommitCallback) => {
        if (!frame.active) {
          throw new Error('Cannot register afterCommit callback on a completed database transaction.');
        }
        frame.callbacks.push(callback);
      },
    };
  }

  private async executeNestedTransaction<T>(
    parentFrame: ActiveTransactionFrame,
    fn: (tx: DbExecutor) => Promise<T>,
  ): Promise<T> {
    parentFrame.savepointSeq += 1;
    const spName = `yamna_sp_${parentFrame.depth + 1}_${parentFrame.savepointSeq}`;
    await parentFrame.runQuery(`SAVEPOINT ${spName}`);

    const childFrame: ActiveTransactionFrame = {
      runQuery: parentFrame.runQuery,
      callbacks: [],
      depth: parentFrame.depth + 1,
      savepointSeq: 0,
      active: true,
    };
    const childExecutor = this.createTransactionExecutor(childFrame);

    try {
      const result = await this.txContext.run(childFrame, () => fn(childExecutor));
      await parentFrame.runQuery(`RELEASE SAVEPOINT ${spName}`);
      childFrame.active = false;
      // Promote child callbacks to parent in strict FIFO order; they still await outermost COMMIT
      if (childFrame.callbacks.length > 0) {
        parentFrame.callbacks.push(...childFrame.callbacks);
        childFrame.callbacks.length = 0;
      }
      return result;
    } catch (err) {
      childFrame.active = false;
      childFrame.callbacks.length = 0;
      try {
        await parentFrame.runQuery(`ROLLBACK TO SAVEPOINT ${spName}`);
        await parentFrame.runQuery(`RELEASE SAVEPOINT ${spName}`);
      } catch {
        // Preserve original failure if connection aborted
      }
      throw err;
    }
  }

  private async executeAfterCommitCallbacks(callbacks: AfterCommitCallback[]): Promise<void> {
    if (callbacks.length === 0) return;
    for (let i = 0; i < callbacks.length; i += 1) {
      try {
        await callbacks[i]();
      } catch (error) {
        const info: AfterCommitErrorInfo = {
          error,
          callbackIndex: i,
          totalCallbacks: callbacks.length,
        };
        if (this.onAfterCommitError) {
          try {
            this.onAfterCommitError(info);
          } catch {
            // Never allow error observer to turn a committed transaction into a failure
          }
        }
        if (this.config.nodeEnv !== 'test') {
          console.error(
            `[YAMNA_DB_AFTER_COMMIT_ERROR] Callback ${i + 1}/${callbacks.length} failed after COMMIT:`,
            error,
          );
        }
      }
    }
  }

  async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    if (!this.initialized) {
      await this.init();
    }

    // Nested transaction inside an active transaction -> PostgreSQL SAVEPOINT on the same connection
    const existingFrame = this.txContext.getStore();
    if (existingFrame?.active) {
      return this.executeNestedTransaction(existingFrame, fn);
    }

    if (this.pgPool) {
      const client: PoolClient = await this.pgPool.connect();
      let result!: T;
      let committedCallbacks: AfterCommitCallback[] = [];

      const runQuery = async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
        const res = await client.query(sql, params);
        return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
      };
      const rootFrame: ActiveTransactionFrame = {
        runQuery,
        callbacks: [],
        depth: 0,
        savepointSeq: 0,
        active: true,
      };
      const executor = this.createTransactionExecutor(rootFrame);

      try {
        await client.query('BEGIN');
        result = await this.txContext.run(rootFrame, () => fn(executor));
        await client.query('COMMIT');
        rootFrame.active = false;
        committedCallbacks = rootFrame.callbacks.slice();
        rootFrame.callbacks.length = 0;
      } catch (err) {
        rootFrame.active = false;
        rootFrame.callbacks.length = 0;
        try {
          await client.query('ROLLBACK');
        } catch {
          // Preserve original error
        }
        throw err;
      } finally {
        client.release();
      }

      // Run afterCommit callbacks strictly AFTER COMMIT & PoolClient release (and outside txContext)
      await this.executeAfterCommitCallbacks(committedCallbacks);
      return result;
    }

    if (!this.pglite) throw new Error('Database is not initialized.');
    let committedCallbacks: AfterCommitCallback[] = [];

    const result = await this.withPgliteLock(async () => {
      const db = this.pglite!;
      const runQuery = async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
        const res = await db.query<R>(sql, params);
        return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
      };
      const rootFrame: ActiveTransactionFrame = {
        runQuery,
        callbacks: [],
        depth: 0,
        savepointSeq: 0,
        active: true,
      };
      const executor = this.createTransactionExecutor(rootFrame);

      await db.query('BEGIN');
      try {
        const res = await this.txContext.run(rootFrame, () => fn(executor));
        await db.query('COMMIT');
        rootFrame.active = false;
        committedCallbacks = rootFrame.callbacks.slice();
        rootFrame.callbacks.length = 0;
        return res;
      } catch (err) {
        rootFrame.active = false;
        rootFrame.callbacks.length = 0;
        try {
          await db.query('ROLLBACK');
        } catch {
          // Preserve original error
        }
        throw err;
      }
    });

    // Run afterCommit callbacks strictly AFTER COMMIT & pgliteLock release (zero deadlock if callbacks query DB!)
    await this.executeAfterCommitCallbacks(committedCallbacks);
    return result;
  }

  private async withPgliteLock<T>(work: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.pgliteLock;
    this.pgliteLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await work();
    } finally {
      release();
    }
  }

  private async runMigrationsInternal(): Promise<string[]> {
    await this.rawExec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename VARCHAR(255) PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const migrationsDir = this.resolveMigrationsDir();
    if (!fs.existsSync(migrationsDir)) {
      return [];
    }

    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    const appliedRes = await this.rawQuery<{ filename: string }>('SELECT filename FROM schema_migrations');
    const appliedSet = new Set(appliedRes.rows.map((r) => r.filename));
    const newlyApplied: string[] = [];

    for (const file of files) {
      if (appliedSet.has(file)) continue;
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      await this.rawExec(sql);
      await this.rawQuery('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING', [
        file,
      ]);
      newlyApplied.push(file);
    }

    return newlyApplied;
  }

  async runMigrations(): Promise<string[]> {
    if (!this.initialized) {
      await this.init();
    }
    return this.runMigrationsInternal();
  }

  private resolveMigrationsDir(): string {
    const candidates = [
      path.resolve(__dirname, '../db/migrations'),
      path.resolve(process.cwd(), 'src/db/migrations'),
      path.resolve(process.cwd(), 'apps/api/src/db/migrations'),
    ];
    for (const dir of candidates) {
      if (fs.existsSync(dir)) return dir;
    }
    return candidates[0];
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  async close(): Promise<void> {
    if (this.pgPool) {
      await this.pgPool.end();
      this.pgPool = null;
    }
    if (this.pglite) {
      await this.pglite.close();
      this.pglite = null;
    }
    this.initialized = false;
    this.initPromise = null;
  }
}
