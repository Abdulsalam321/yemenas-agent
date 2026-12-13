import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { NotificationChannelService } from '../kernel/messaging.adapters';

describe('YAMNA Universal Abusive Content Reporting & Moderation Queue (Migration 018)', () => {
  let app: INestApplication;
  let channels: NotificationChannelService;

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      pgliteDataDir: 'memory://',
      exposeDevVerificationTokens: false,
    });
    app = created.app;
    channels = app.get(NotificationChannelService);
  });

  afterAll(async () => {
    await app.close();
  });

  async function createUser(username: string, fullName: string, email: string) {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName,
        username,
        email,
        password: 'ReportUser#2026!',
        birthDate: '1997-04-12',
        gender: 'male',
        acceptRules: true,
      })
      .expect(201);

    const tokenHint = channels.getLatestEmail(email, 'email_verify')!.token;
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify/email/confirm')
      .send({ email, token: tokenHint })
      .expect(200);

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: 'ReportUser#2026!' })
      .expect(200);

    return {
      id: login.body.data.user.id as string,
      token: login.body.data.accessToken as string,
      username,
    };
  }

  async function loginAdmin() {
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: 'admin@yamna.ye', password: 'YamnaRoot#2026!' })
      .expect(200);
    return {
      id: login.body.data.user.id as string,
      token: login.body.data.accessToken as string,
    };
  }

  it('supports reporting posts, comments, stories, users, and groups with self-report prevention and Support Inbox', async () => {
    const offender = await createUser('offender_u1', 'حساب مخالف', 'offender1@yamna.ye');
    const reporter = await createUser('reporter_u1', 'مبلغ أمين', 'reporter1@yamna.ye');

    // Offender creates a post, a comment on it, a story, and a group
    const postRes = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${offender.token}`)
      .send({ bodyText: 'منشور مسيء للاختبار يجب الإبلاغ عنه', audience: 'public' })
      .expect(201);
    const postId = postRes.body.data.id as string;

    const commentRes = await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${offender.token}`)
      .send({ commentText: 'تعليق مسيء جداً للاختبار' })
      .expect(201);
    const commentId = commentRes.body.data.id as string;

    const storyRes = await request(app.getHttpServer())
      .post('/api/v1/stories')
      .set('Authorization', `Bearer ${offender.token}`)
      .send({ caption: 'قصة مخالفة للاختبار', audience: 'public', bgGradient: 'crimson' })
      .expect(201);
    const storyId = storyRes.body.data.id as string;

    const groupRes = await request(app.getHttpServer())
      .post('/api/v1/groups')
      .set('Authorization', `Bearer ${offender.token}`)
      .send({ name: 'مجموعة مخالفة اختبارية', description: 'وصف اختباري', privacyType: 'public' })
      .expect(201);
    const groupId = groupRes.body.data.id as string;

    // Self-report must be rejected cleanly with 409
    await request(app.getHttpServer())
      .post('/api/v1/reports')
      .set('Authorization', `Bearer ${offender.token}`)
      .send({ targetType: 'post', targetId: postId, reasonCode: 'spam' })
      .expect(409);

    await request(app.getHttpServer())
      .post('/api/v1/reports')
      .set('Authorization', `Bearer ${offender.token}`)
      .send({ targetType: 'user', targetId: offender.id, reasonCode: 'harassment' })
      .expect(409);

    // Reporter reports post, comment, story, user, and group
    const postRep = await request(app.getHttpServer())
      .post('/api/v1/reports')
      .set('Authorization', `Bearer ${reporter.token}`)
      .send({
        targetType: 'post',
        targetId: postId,
        reasonCode: 'harassment',
        details: 'يتضمن إساءة لفظية واضحة',
      })
      .expect(201);
    expect(postRep.body.data.status).toBe('open');
    expect(postRep.body.data.targetOwner.id).toBe(offender.id);
    expect(postRep.body.data.targetSnapshot).toContain('منشور مسيء');

    await request(app.getHttpServer())
      .post('/api/v1/reports')
      .set('Authorization', `Bearer ${reporter.token}`)
      .send({ targetType: 'comment', targetId: commentId, reasonCode: 'hate_speech' })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/v1/reports')
      .set('Authorization', `Bearer ${reporter.token}`)
      .send({ targetType: 'story', targetId: storyId, reasonCode: 'nudity_violence' })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/v1/reports')
      .set('Authorization', `Bearer ${reporter.token}`)
      .send({ targetType: 'user', targetId: offender.id, reasonCode: 'impersonation' })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/v1/reports')
      .set('Authorization', `Bearer ${reporter.token}`)
      .send({ targetType: 'group', targetId: groupId, reasonCode: 'scam_fraud' })
      .expect(201);

    // Reporter Support Inbox shows all 5 reports
    const mine = await request(app.getHttpServer())
      .get('/api/v1/reports/mine')
      .set('Authorization', `Bearer ${reporter.token}`)
      .expect(200);
    expect(mine.body.data.length).toBe(5);

    // Offender has 0 submitted reports
    const offenderMine = await request(app.getHttpServer())
      .get('/api/v1/reports/mine')
      .set('Authorization', `Bearer ${offender.token}`)
      .expect(200);
    expect(offenderMine.body.data.length).toBe(0);
  });

  it('enforces RBAC on moderation queue, removes offending post on resolved_removed, logs audit & notifies reporter', async () => {
    const author = await createUser('offender_u2', 'ناشر مخالف', 'offender2@yamna.ye');
    const citizen = await createUser('reporter_u2', 'مبلغ ثانٍ', 'reporter2@yamna.ye');
    const admin = await loginAdmin();

    // Non-moderator cannot access admin reports queue
    await request(app.getHttpServer())
      .get('/api/v1/admin/reports')
      .set('Authorization', `Bearer ${citizen.token}`)
      .expect(403);

    const pRes = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: 'محتوى ينتهك معايير مجتمع يمنا للإزالة', audience: 'public' })
      .expect(201);
    const postId = pRes.body.data.id as string;

    const rRes = await request(app.getHttpServer())
      .post('/api/v1/reports')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({
        targetType: 'post',
        targetId: postId,
        reasonCode: 'hate_speech',
        details: 'مخالفة صريحة للقواعد',
      })
      .expect(201);
    const reportId = rRes.body.data.id as string;

    // Non-moderator cannot resolve report
    await request(app.getHttpServer())
      .patch(`/api/v1/admin/reports/${reportId}`)
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({ status: 'resolved_removed' })
      .expect(403);

    // Admin views moderation queue
    const queue = await request(app.getHttpServer())
      .get('/api/v1/admin/reports?status=open&targetType=post')
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);
    expect(queue.body.data.counts.open).toBeGreaterThanOrEqual(1);
    expect(queue.body.data.items.some((r: { id: string }) => r.id === reportId)).toBe(true);

    // Admin resolves report with resolved_removed
    const resolved = await request(app.getHttpServer())
      .patch(`/api/v1/admin/reports/${reportId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        status: 'resolved_removed',
        moderatorNote: 'تمت إزالة المنشور لمخالفته معايير المجتمع.',
      })
      .expect(200);
    expect(resolved.body.data.status).toBe('resolved_removed');
    expect(resolved.body.data.moderator.id).toBe(admin.id);

    // Verify offending post is immediately gone from public feed
    const feed = await request(app.getHttpServer())
      .get('/api/v1/feed')
      .set('Authorization', `Bearer ${citizen.token}`)
      .expect(200);
    expect(feed.body.data.some((p: { id: string }) => p.id === postId)).toBe(false);

    // Verify reporter received mandatory report_updated notification
    const notifs = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${citizen.token}`)
      .expect(200);
    expect(
      notifs.body.data.some(
        (n: { notificationType: string; payload?: { reportId?: string } }) =>
          n.notificationType === 'report_updated' && n.payload?.reportId === reportId,
      ),
    ).toBe(true);

    // Verify immutable audit log entry exists
    const audit = await request(app.getHttpServer())
      .get('/api/v1/admin/audit-logs?actionCode=MODERATION_REPORT_RESOLVED')
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);
    expect(audit.body.data.some((l: { targetId: string }) => l.targetId === postId)).toBe(true);
  });
});
