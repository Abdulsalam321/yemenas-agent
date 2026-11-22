import 'reflect-metadata';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { NotificationChannelService } from '../kernel/messaging.adapters';

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

async function runR3Perf() {
  const { app } = await createYamnaApp({
    nodeEnv: 'test',
    pgliteDataDir: 'memory://',
    exposeDevVerificationTokens: false,
  });
  const server = app.getHttpServer();
  const channels = app.get(NotificationChannelService);

  async function mkUser(idx: number) {
    const email = `perf_r3_${idx}@yamna.ye`;
    const pass = 'YemenFeed#5521!';
    const reg = await request(server).post('/api/v1/auth/register').send({
      fullName: `كاتب أداء ${idx}`,
      username: `perf_r3_${idx}`,
      email,
      password: pass,
      birthDate: '1997-02-14',
      acceptRules: true,
    });
    const tok = channels.getLatestEmail(email, 'email_verify')!.token;
    await request(server).post('/api/v1/auth/verify/email/confirm').send({ email, token: tok });
    const login = await request(server).post('/api/v1/auth/login').send({ identifier: email, password: pass });
    return { id: reg.body.data.user.id as string, token: login.body.data.accessToken as string };
  }

  const viewer = await mkUser(0);
  const author = await mkUser(1);
  const fr = await request(server)
    .post('/api/v1/friends/requests')
    .set('Authorization', `Bearer ${viewer.token}`)
    .send({ targetUserId: author.id });
  await request(server)
    .post(`/api/v1/friends/requests/${fr.body.data.requestId}/accept`)
    .set('Authorization', `Bearer ${author.token}`);

  // Seed 25 posts + comments for realistic feed page hydration (20 items)
  let samplePostId = '';
  for (let i = 0; i < 25; i++) {
    const p = await request(server)
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: `منشور تجريبي رقم ${i} لقياس أداء الموجز اليمني`, audience: i % 2 === 0 ? 'public' : 'friends' });
    samplePostId = p.body.data.id;
  }
  for (let c = 0; c < 10; c++) {
    await request(server)
      .post(`/api/v1/posts/${samplePostId}/comments`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ commentText: `تعليق تجريبي ${c}` });
  }

  async function measure(name: string, concurrency: number, fn: (idx: number) => Promise<number>) {
    const tAll = performance.now();
    const durations = await Promise.all(
      Array.from({ length: concurrency }, async (_, idx) => {
        const t0 = performance.now();
        const status = await fn(idx);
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
    await measure('GET /api/v1/feed (50 concurrent, 20-post ReBAC hydration)', 50, async () => {
      const r = await request(server).get('/api/v1/feed?limit=20').set('Authorization', `Bearer ${viewer.token}`);
      return r.status;
    }),
    await measure('GET /api/v1/posts/:id/comments (50 concurrent nested)', 50, async () => {
      const r = await request(server)
        .get(`/api/v1/posts/${samplePostId}/comments`)
        .set('Authorization', `Bearer ${viewer.token}`);
      return r.status;
    }),
    await measure('POST /api/v1/posts (20 concurrent writes)', 20, async (i) => {
      const r = await request(server)
        .post('/api/v1/posts')
        .set('Authorization', `Bearer ${viewer.token}`)
        .send({ bodyText: `منشور متزامن ${i}`, audience: 'public' });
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
  console.log('ALL R3 PERFORMANCE BENCHMARKS PASSED NFR-06 SLA (p95 < 2000ms).');
}

runR3Perf().catch((err) => {
  console.error(err);
  process.exit(1);
});
