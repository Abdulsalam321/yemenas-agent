import 'reflect-metadata';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { NotificationChannelService } from '../kernel/messaging.adapters';

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

async function runR4Perf() {
  const { app } = await createYamnaApp({
    nodeEnv: 'test',
    pgliteDataDir: 'memory://',
    exposeDevVerificationTokens: false,
  });
  const server = app.getHttpServer();
  const channels = app.get(NotificationChannelService);

  async function mkUser(idx: number) {
    const email = `perf_r4_${idx}@yamna.ye`;
    const pass = 'YemenSearch#6291!';
    const reg = await request(server).post('/api/v1/auth/register').send({
      fullName: `أحمد اليمني ${idx}`,
      username: `perf_r4_${idx}`,
      email,
      password: pass,
      birthDate: '1997-04-12',
      acceptRules: true,
    });
    const tok = channels.getLatestEmail(email, 'email_verify')!.token;
    await request(server).post('/api/v1/auth/verify/email/confirm').send({ email, token: tok });
    const login = await request(server).post('/api/v1/auth/login').send({ identifier: email, password: pass });
    return { id: reg.body.data.user.id as string, token: login.body.data.accessToken as string };
  }

  const u0 = await mkUser(0);
  const u1 = await mkUser(1);
  const p = await request(server)
    .post('/api/v1/posts')
    .set('Authorization', `Bearer ${u1.token}`)
    .send({ bodyText: 'أخبار صنعاء وعدن وتعز في منصة يمنا', audience: 'public' });
  await request(server)
    .put('/api/v1/reactions')
    .set('Authorization', `Bearer ${u0.token}`)
    .send({ targetType: 'post', targetId: p.body.data.id, reactionType: 'like' });
  await request(server)
    .post('/api/v1/groups')
    .set('Authorization', `Bearer ${u1.token}`)
    .send({ name: 'مجموعة مطوري صنعاء', privacyType: 'public' });
  await request(server)
    .post('/api/v1/pages')
    .set('Authorization', `Bearer ${u1.token}`)
    .send({ pageName: 'صفحة صنعاء الثقافية', slug: 'sanaa-culture', category: 'Culture' });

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
    await measure('GET /api/v1/search?q=صنعاء (50 concurrent Arabic ReBAC)', 50, async () => {
      const r = await request(server)
        .get(`/api/v1/search?q=${encodeURIComponent('صنعاء')}`)
        .set('Authorization', `Bearer ${u0.token}`);
      return r.status;
    }),
    await measure('GET /api/v1/trending (50 concurrent anti-manipulation)', 50, async () => {
      const r = await request(server).get('/api/v1/trending').set('Authorization', `Bearer ${u0.token}`);
      return r.status;
    }),
    await measure('GET /api/v1/notifications (50 concurrent inbox)', 50, async () => {
      const r = await request(server).get('/api/v1/notifications').set('Authorization', `Bearer ${u0.token}`);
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
  console.log('ALL R4 PERFORMANCE BENCHMARKS PASSED NFR-06 SLA (p95 < 2000ms).');
}

runR4Perf().catch((err) => {
  console.error(err);
  process.exit(1);
});
