import 'reflect-metadata';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { NotificationChannelService } from '../kernel/messaging.adapters';

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

async function runR2Perf() {
  const { app } = await createYamnaApp({
    nodeEnv: 'test',
    pgliteDataDir: 'memory://',
    exposeDevVerificationTokens: false,
  });
  const server = app.getHttpServer();
  const channels = app.get(NotificationChannelService);

  async function mkUser(idx: number) {
    const email = `perf_r2_${idx}@yamna.ye`;
    const pass = 'YemenSpeed#7741!';
    const reg = await request(server).post('/api/v1/auth/register').send({
      fullName: `مستخدم أداء ${idx}`,
      username: `perf_r2_${idx}`,
      email,
      password: pass,
      birthDate: '1997-01-10',
      acceptRules: true,
    });
    const tok = channels.getLatestEmail(email, 'email_verify')!.token;
    await request(server).post('/api/v1/auth/verify/email/confirm').send({ email, token: tok });
    const login = await request(server).post('/api/v1/auth/login').send({ identifier: email, password: pass });
    return { id: reg.body.data.user.id as string, username: `perf_r2_${idx}`, token: login.body.data.accessToken as string };
  }

  const viewer = await mkUser(0);
  const hub = await mkUser(1);
  await request(server)
    .patch('/api/v1/privacy')
    .set('Authorization', `Bearer ${hub.token}`)
    .send({ whoCanSeeFriendsList: 'public' });

  for (let i = 2; i <= 10; i++) {
    const peer = await mkUser(i);
    const fr = await request(server)
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${hub.token}`)
      .send({ targetUserId: peer.id });
    await request(server)
      .post(`/api/v1/friends/requests/${fr.body.data.requestId}/accept`)
      .set('Authorization', `Bearer ${peer.token}`);
  }

  async function measure(name: string, concurrency: number, fn: () => Promise<number>) {
    const tAll = performance.now();
    const durations = await Promise.all(
      Array.from({ length: concurrency }, async () => {
        const t0 = performance.now();
        const status = await fn();
        if (status >= 400) throw new Error(`${name} failed with ${status}`);
        return performance.now() - t0;
      }),
    );
    durations.sort((a, b) => a - b);
    return {
      endpoint: name,
      concurrency,
      p50Ms: Number(percentile(durations, 50).toFixed(2)),
      p95Ms: Number(percentile(durations, 95).toFixed(2)),
      p99Ms: Number(percentile(durations, 99).toFixed(2)),
      totalMs: Number((performance.now() - tAll).toFixed(2)),
    };
  }

  const results = [
    await measure('GET /api/v1/profiles/:username (50 concurrent ReBAC)', 50, async () => {
      const r = await request(server)
        .get(`/api/v1/profiles/${hub.username}`)
        .set('Authorization', `Bearer ${viewer.token}`);
      return r.status;
    }),
    await measure('GET /api/v1/profiles/:username/friends (50 concurrent)', 50, async () => {
      const r = await request(server)
        .get(`/api/v1/profiles/${hub.username}/friends`)
        .set('Authorization', `Bearer ${viewer.token}`);
      return r.status;
    }),
    await measure('GET /api/v1/profiles?q=perf (50 concurrent discovery)', 50, async () => {
      const r = await request(server)
        .get('/api/v1/profiles?q=perf')
        .set('Authorization', `Bearer ${viewer.token}`);
      return r.status;
    }),
  ];

  console.table(results);
  const failed = results.filter((r) => r.p95Ms >= 2000);
  await app.close();
  if (failed.length > 0) {
    console.error('SLA VIOLATION (NFR-06):', failed);
    process.exit(1);
  }
  console.log('ALL R2 PERFORMANCE BENCHMARKS PASSED NFR-06 SLA (p95 < 2000ms).');
}

runR2Perf().catch((err) => {
  console.error(err);
  process.exit(1);
});
