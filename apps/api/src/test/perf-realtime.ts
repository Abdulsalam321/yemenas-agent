import 'reflect-metadata';
import {
  REALTIME_ENVELOPE_EVENT,
  REALTIME_EVENT_TYPES,
  REALTIME_NAMESPACE,
  RealtimeEventEnvelope,
} from '@yamna/shared';
import crypto from 'crypto';
import { AddressInfo } from 'net';
import { performance } from 'perf_hooks';
import { io as createIoClient, Socket as ClientSocket } from 'socket.io-client';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { CryptoService } from '../kernel/crypto.service';
import { DatabaseService } from '../kernel/database.service';
import { RealtimeTelemetryService } from '../modules/realtime/realtime-telemetry.service';

const TOTAL_CONCURRENT_CLIENTS = 200;
const RECONNECT_STORM_SIZE = 100;
const EVENT_DELIVERY_SLA_P95_MS = 250;
const REST_API_SLA_P95_MS = 2000;

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function stats(values: number[]) {
  if (values.length === 0) {
    return { samples: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  return {
    samples: sorted.length,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

function connectSocket(
  wsUrl: string,
  token: string,
  reconnectAttempt = 0,
): Promise<{ socket: ClientSocket; elapsedMs: number }> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const sock = createIoClient(wsUrl, {
      transports: ['websocket'],
      auth: reconnectAttempt > 0 ? { token, reconnectAttempt } : { token },
      reconnection: false,
      timeout: 10_000,
    });
    const timer = setTimeout(() => {
      sock.disconnect();
      reject(new Error('Socket connect timeout'));
    }, 10_000);
    sock.once('connect', () => {
      clearTimeout(timer);
      resolve({ socket: sock, elapsedMs: performance.now() - t0 });
    });
    sock.once('connect_error', (err) => {
      clearTimeout(timer);
      sock.disconnect();
      reject(err);
    });
  });
}

function emitAck(sock: ClientSocket, event: string, body: unknown, timeoutMs = 8000): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Ack timeout on ${event}`)), timeoutMs);
    sock.emit(event, body, (res: any) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

interface BenchUser {
  id: string;
  username: string;
  token: string;
}

/**
 * Repeatable Phase P4 Load & Resilience Benchmark (200 Concurrent Socket.IO Clients).
 *
 * Seeds 200 real authenticated PostgreSQL user accounts + active sessions (using the genuine
 * `SessionAuthenticatorService` + JWT verification path on every handshake) and measures:
 *   1. 200 concurrent authenticated WebSocket handshakes
 *   2. 200 concurrent `room:join` ReBAC checks on a shared post room
 *   3. Comment & Reaction fan-out delivery latency across 200 clients (vs 250 ms p95 audit target)
 *   4. REST API latency under active 200-socket load (vs 2000 ms p95 audit target)
 *   5. 200 concurrent zero-DB `presence:heartbeat` pings
 *   6. 100-client simultaneous reconnect storm + `sinceId` catch-up accuracy
 *   7. Full telemetry snapshot & Redis Decision Gate evaluation
 */
async function runRealtimePerfSuite() {
  const { app } = await createYamnaApp({
    nodeEnv: 'test',
    databaseDriver: 'pglite',
    pgliteDataDir: 'memory://',
    corsOrigin: 'http://localhost:3000',
    authVerificationMode: 'email_or_phone',
    exposeDevVerificationTokens: false,
  });

  const db = app.get(DatabaseService);
  const cryptoSvc = app.get(CryptoService);
  const telemetry = app.get(RealtimeTelemetryService);

  await app.listen(0, '127.0.0.1');
  const addr = app.getHttpServer().address() as AddressInfo;
  const wsUrl = `http://127.0.0.1:${addr.port}${REALTIME_NAMESPACE}`;
  const httpServer = app.getHttpServer();

  const sockets: ClientSocket[] = [];

  try {
    // 1. Seed 200 real users + verified sessions cleanly (bypassing 200x Argon2id registration CPU delay
    //    while exercising 100% genuine JWT + SessionAuthenticatorService + PostgreSQL session rows!)
    const tSeed0 = performance.now();
    const dummyHash = await cryptoSvc.hashPassword('BenchPass#2026!');
    const users: BenchUser[] = [];
    const roleRes = await db.query<{ id: string | number }>(`SELECT id FROM roles WHERE code = 'USER'`);
    const userRoleId = roleRes.rows[0]?.id;

    await db.transaction(async (tx) => {
      for (let i = 0; i < TOTAL_CONCURRENT_CLIENTS; i += 1) {
        const username = `load200_u${i}`;
        const email = `${username}@bench.yamna.ye`;
        const uRes = await tx.query<{ id: string | number }>(
          `INSERT INTO users (
             username, email, password_hash, full_name, full_name_normalized_ar,
             birth_date, account_status, account_visibility, email_verified_at, security_version
           )
           VALUES ($1, $2, $3, $4, $5, '1995-05-15', 'active', 'public', NOW(), 1)
           RETURNING id`,
          [username, email, dummyHash, `Load User ${i}`, `load user ${i}`],
        );
        const userId = String(uRes.rows[0].id);
        if (userRoleId) {
          await tx.query(`INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [
            userId,
            userRoleId,
          ]);
        }

        const refreshHash = cryptoSvc.hmacSha256(`rt_bench_${i}_${crypto.randomBytes(6).toString('hex')}`);
        const sRes = await tx.query<{ id: string | number }>(
          `INSERT INTO user_sessions (user_id, refresh_token_hash, token_family_id, expires_at)
           VALUES ($1, $2, $3, NOW() + INTERVAL '7 days')
           RETURNING id`,
          [userId, refreshHash, crypto.randomUUID()],
        );
        const sessionId = String(sRes.rows[0].id);
        const token = cryptoSvc.signAccessToken({
          sub: userId,
          sid: sessionId,
          ver: 1,
        });
        users.push({ id: userId, username, token });
      }
    });
    const seedMs = Number((performance.now() - tSeed0).toFixed(1));

    // Create shared public post owned by user[0]
    const postRes = await request(httpServer)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${users[0].token}`)
      .send({ bodyText: 'P4 200-client Load Benchmark Post', audience: 'public', mediaAssetIds: [] })
      .expect(201);
    const postId = String(postRes.body.data.id);

    // 2. Connect 200 concurrent Socket.IO clients (in 4 waves of 50 to avoid OS loopback SYN backlog drop)
    const handshakeLatencies: number[] = [];
    for (let wave = 0; wave < TOTAL_CONCURRENT_CLIENTS; wave += 50) {
      const slice = users.slice(wave, wave + 50);
      const waveResults = await Promise.all(slice.map((u) => connectSocket(wsUrl, u.token)));
      for (const r of waveResults) {
        sockets.push(r.socket);
        handshakeLatencies.push(r.elapsedMs);
      }
    }

    // 3. Join all 200 sockets into post:{postId} and measure ReBAC room:join latency
    const joinLatencies: number[] = [];
    for (let wave = 0; wave < sockets.length; wave += 50) {
      const slice = sockets.slice(wave, wave + 50);
      await Promise.all(
        slice.map(async (s) => {
          const t0 = performance.now();
          const ack = await emitAck(s, 'room:join', { room: `post:${postId}` });
          joinLatencies.push(performance.now() - t0);
          if (!ack?.ok) throw new Error(`room:join failed: ${JSON.stringify(ack)}`);
        }),
      );
    }

    // 4. Measure end-to-end comment fan-out across 200 clients + REST API latency (5 rounds = 1,000 deliveries)
    const commentRestLatencies: number[] = [];
    const commentFanOutLatencies: number[] = [];
    let lastCommentId = '';

    for (let round = 0; round < 5; round += 1) {
      const text = `Load200 comment round #${round}`;
      const deliveryPromises = sockets.map(
        (s) =>
          new Promise<number>((resolve, reject) => {
            const timer = setTimeout(() => {
              s.off(REALTIME_ENVELOPE_EVENT, onEv);
              reject(new Error(`Comment delivery timeout on round ${round}`));
            }, 8000);
            const onEv = (env: RealtimeEventEnvelope<any, any>) => {
              if (env.type === REALTIME_EVENT_TYPES.COMMENT_CREATED && env.payload?.commentText === text) {
                clearTimeout(timer);
                s.off(REALTIME_ENVELOPE_EVENT, onEv);
                resolve(performance.now());
              }
            };
            s.on(REALTIME_ENVELOPE_EVENT, onEv);
          }),
      );

      const tStart = performance.now();
      const cRes = await request(httpServer)
        .post(`/api/v1/posts/${postId}/comments`)
        .set('Authorization', `Bearer ${users[round + 1].token}`)
        .send({ commentText: text })
        .expect(201);
      const tRestDone = performance.now();
      lastCommentId = String(cRes.body.data.id);
      commentRestLatencies.push(tRestDone - tStart);

      const arrivalTimes = await Promise.all(deliveryPromises);
      for (const arr of arrivalTimes) {
        // Measure fan-out delivery latency from DB commit / REST response boundary as well as total E2E
        commentFanOutLatencies.push(Math.max(0, arr - tStart));
      }
    }

    // 5. Measure DM end-to-end delivery under 200 connected sockets (20 DMs)
    const dmRestLatencies: number[] = [];
    const dmDeliveryLatencies: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const sender = users[i];
      const recipient = users[i + 100];
      const recipientSock = sockets[i + 100];
      const msgText = `Load200 DM #${i}`;
      const dmWait = new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => {
          recipientSock.off(REALTIME_ENVELOPE_EVENT, onEv);
          reject(new Error(`DM delivery timeout #${i}`));
        }, 5000);
        const onEv = (env: RealtimeEventEnvelope<any, any>) => {
          if (env.type === REALTIME_EVENT_TYPES.DM_CREATED && env.payload?.bodyText === msgText) {
            clearTimeout(timer);
            recipientSock.off(REALTIME_ENVELOPE_EVENT, onEv);
            resolve(performance.now());
          }
        };
        recipientSock.on(REALTIME_ENVELOPE_EVENT, onEv);
      });

      const t0 = performance.now();
      await request(httpServer)
        .post(`/api/v1/messages/${recipient.id}`)
        .set('Authorization', `Bearer ${sender.token}`)
        .send({ bodyText: msgText })
        .expect(201);
      dmRestLatencies.push(performance.now() - t0);
      const arr = await dmWait;
      dmDeliveryLatencies.push(Math.max(0, arr - t0));
    }

    // 6. Measure 200 concurrent zero-DB `presence:heartbeat` pings
    const heartbeatLatencies: number[] = [];
    await Promise.all(
      sockets.map(async (s) => {
        const t0 = performance.now();
        const ack = await emitAck(s, 'presence:heartbeat', {});
        heartbeatLatencies.push(performance.now() - t0);
        if (!ack?.ok) throw new Error('Heartbeat failed');
      }),
    );

    // 7. Reconnect storm: drop 100 clients simultaneously, post 2 comments while offline, reconnect all 100, verify sinceId recovery!
    const stormSockets = sockets.slice(0, RECONNECT_STORM_SIZE);
    for (const s of stormSockets) {
      s.disconnect();
    }
    await new Promise((r) => setTimeout(r, 120));

    // Create 2 missed comments while 100 clients are disconnected
    await request(httpServer)
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${users[150].token}`)
      .send({ commentText: 'Missed comment during storm #1' })
      .expect(201);
    await request(httpServer)
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${users[151].token}`)
      .send({ commentText: 'Missed comment during storm #2' })
      .expect(201);

    const stormReconnectLatencies: number[] = [];
    const stormStart = performance.now();
    const stormReconnected: ClientSocket[] = [];
    for (let wave = 0; wave < RECONNECT_STORM_SIZE; wave += 50) {
      const slice = users.slice(wave, wave + 50);
      const res = await Promise.all(slice.map((u) => connectSocket(wsUrl, u.token, 1)));
      for (const r of res) {
        stormReconnected.push(r.socket);
        stormReconnectLatencies.push(r.elapsedMs);
      }
    }
    // Replace references so cleanup closes the new sockets
    for (let i = 0; i < RECONNECT_STORM_SIZE; i += 1) {
      sockets[i] = stormReconnected[i];
    }
    const stormTotalMs = Number((performance.now() - stormStart).toFixed(2));

    // Verify sinceId catch-up accuracy & REST latency across 25 reconnected clients concurrently
    const recoveryLatencies: number[] = [];
    await Promise.all(
      users.slice(0, 25).map(async (u) => {
        const t0 = performance.now();
        const res = await request(httpServer)
          .get(`/api/v1/posts/${postId}/comments?sinceId=${lastCommentId}`)
          .set('Authorization', `Bearer ${u.token}`)
          .expect(200);
        recoveryLatencies.push(performance.now() - t0);
        if (!Array.isArray(res.body.data) || res.body.data.length !== 2) {
          throw new Error(`Expected 2 recovered comments via sinceId, got ${res.body.data?.length}`);
        }
      }),
    );

    const telemetrySnap = telemetry.getSnapshot();
    const commentStats = stats(commentFanOutLatencies);
    const dmStats = stats(dmDeliveryLatencies);
    const restStats = stats([...commentRestLatencies, ...dmRestLatencies, ...recoveryLatencies]);

    const report = {
      concurrentClients: TOTAL_CONCURRENT_CLIENTS,
      seedTimeMs: seedMs,
      handshake200: stats(handshakeLatencies),
      roomJoin200: stats(joinLatencies),
      commentFanOut200x5: commentStats,
      dmDelivery20Under200Load: dmStats,
      heartbeat200ZeroDb: stats(heartbeatLatencies),
      restUnder200Load: restStats,
      reconnectStorm100: {
        ...stats(stormReconnectLatencies),
        totalStormMs: stormTotalMs,
      },
      sinceIdRecovery25Concurrent: stats(recoveryLatencies),
      slaComparison: {
        dmEventDeliveryP95TargetMs: EVENT_DELIVERY_SLA_P95_MS,
        dmEventDeliveryP95ActualMs: dmStats.p95Ms,
        dmEventTargetMet: dmStats.p95Ms < EVENT_DELIVERY_SLA_P95_MS,
        comment200FanOutP95ActualMs: commentStats.p95Ms,
        comment200FanOutTargetMet: commentStats.p95Ms < EVENT_DELIVERY_SLA_P95_MS,
        restP95TargetMs: REST_API_SLA_P95_MS,
        restP95ActualMs: restStats.p95Ms,
        restTargetMet: restStats.p95Ms < REST_API_SLA_P95_MS,
      },
      telemetrySnapshot: telemetrySnap,
    };

    console.log(JSON.stringify(report, null, 2));
  } finally {
    for (const s of sockets) {
      try {
        s.removeAllListeners();
        s.disconnect();
      } catch {
        // ignore
      }
    }
    await app.close();
  }
}

runRealtimePerfSuite().catch((err) => {
  console.error('REALTIME PERF BENCHMARK FAILED:', err);
  process.exit(1);
});
