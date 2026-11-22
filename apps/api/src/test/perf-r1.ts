import 'reflect-metadata';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { NotificationChannelService } from '../kernel/messaging.adapters';

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

async function runPerformanceSuite() {
  const { app } = await createYamnaApp({
    nodeEnv: 'test',
    pgliteDataDir: 'memory://',
    exposeDevVerificationTokens: false,
    bootstrapSuperAdmin: {
      email: 'perf_root@yamna.ye',
      username: 'perf_root',
      password: 'PerfRoot#2026!',
      fullName: 'Perf Root',
    },
  });

  const server = app.getHttpServer();
  const channels = app.get(NotificationChannelService);

  // Create and verify a test user
  await request(server).post('/api/v1/auth/register').send({
    fullName: 'Perf User',
    username: 'perf_user_1',
    email: 'perf1@yamna.ye',
    password: 'SanaaBench#9812!',
    birthDate: '1997-07-07',
    acceptRules: true,
  });
  const token = channels.getLatestEmail('perf1@yamna.ye', 'email_verify')!.token;
  await request(server).post('/api/v1/auth/verify/email/confirm').send({ email: 'perf1@yamna.ye', token });

  const loginRes = await request(server)
    .post('/api/v1/auth/login')
    .send({ identifier: 'perf1@yamna.ye', password: 'SanaaBench#9812!' });
  const accessToken = loginRes.body.data.accessToken as string;

  const superLogin = await request(server)
    .post('/api/v1/auth/login')
    .send({ identifier: 'perf_root@yamna.ye', password: 'PerfRoot#2026!' });
  const superToken = superLogin.body.data.accessToken as string;

  async function measureConcurrent(name: string, concurrency: number, fn: () => Promise<number>) {
    const startAll = performance.now();
    const durations = await Promise.all(
      Array.from({ length: concurrency }, async () => {
        const t0 = performance.now();
        const status = await fn();
        if (status >= 400) throw new Error(`${name} failed with status ${status}`);
        return performance.now() - t0;
      }),
    );
    const totalMs = performance.now() - startAll;
    durations.sort((a, b) => a - b);
    return {
      endpoint: name,
      concurrency,
      p50Ms: Number(percentile(durations, 50).toFixed(2)),
      p95Ms: Number(percentile(durations, 95).toFixed(2)),
      p99Ms: Number(percentile(durations, 99).toFixed(2)),
      totalMs: Number(totalMs.toFixed(2)),
    };
  }

  const results = [
    await measureConcurrent('GET /api/v1/health (50 concurrent)', 50, async () => {
      const r = await request(server).get('/api/v1/health');
      return r.status;
    }),
    await measureConcurrent('GET /api/v1/auth/me (50 concurrent)', 50, async () => {
      const r = await request(server).get('/api/v1/auth/me').set('Authorization', `Bearer ${accessToken}`);
      return r.status;
    }),
    await measureConcurrent('GET /api/v1/admin/audit-logs (50 concurrent)', 50, async () => {
      const r = await request(server).get('/api/v1/admin/audit-logs').set('Authorization', `Bearer ${superToken}`);
      return r.status;
    }),
    await measureConcurrent('POST /api/v1/auth/login (15 concurrent Argon2id)', 15, async () => {
      const r = await request(server)
        .post('/api/v1/auth/login')
        .send({ identifier: 'perf1@yamna.ye', password: 'SanaaBench#9812!' });
      return r.status;
    }),
  ];

  console.table(results);
  const failedSla = results.filter((r) => r.p95Ms >= 2000);
  await app.close();

  if (failedSla.length > 0) {
    console.error('SLA VIOLATION (NFR-06 p95 >= 2000ms):', failedSla);
    process.exit(1);
  }
  console.log('ALL R1 PERFORMANCE BENCHMARKS PASSED NFR-06 SLA (p95 < 2000ms).');
}

runPerformanceSuite().catch((err) => {
  console.error(err);
  process.exit(1);
});
