import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { NotificationChannelService } from '../kernel/messaging.adapters';
import { NOTIFICATION_TYPES } from '../modules/notifications/notification-types';
import { NotificationsService } from '../modules/notifications/notifications.service';

describe('Phase P0-B — Notification Type Contracts, Post-Reaction Notifications & Bilateral Block Unread Parity', () => {
  let app: INestApplication;
  let channels: NotificationChannelService;
  let notifService: NotificationsService;

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      databaseDriver: 'pglite',
      pgliteDataDir: 'memory://',
      authVerificationMode: 'email_or_phone',
      exposeDevVerificationTokens: false,
    });
    app = created.app;
    channels = app.get(NotificationChannelService);
    notifService = app.get(NotificationsService);
  });

  afterAll(async () => {
    await app.close();
  });

  async function createUser(username: string, fullName: string, email: string) {
    const password = 'YamnaP0B#2026!';
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ fullName, username, email, password, birthDate: '1995-06-15', acceptRules: true })
      .expect(201);
    const ver = channels.getLatestEmail(email, 'email_verify');
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify/email/confirm')
      .send({ email, token: ver!.token })
      .expect(200);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password })
      .expect(200);
    return {
      id: String(login.body.data.user.id),
      token: login.body.data.accessToken as string,
      username,
    };
  }

  test('1. Post-reaction notifications: emit on add only, suppress self/switch/remove/duplicate spam, respect reactionsPush preference & bilateral blocks', async () => {
    const author = await createUser('p0b_author', 'كاتب المنشور', 'p0b_author@yamna.ye');
    const reactor = await createUser('p0b_reactor', 'متفاعل', 'p0b_reactor@yamna.ye');
    const reactor2 = await createUser('p0b_reactor2', 'متفاعل ثان', 'p0b_reactor2@yamna.ye');
    const blocked = await createUser('p0b_blocked', 'محظور', 'p0b_blocked@yamna.ye');

    // Register FCM token for author so we can verify reactionsPush preference enforcement
    await request(app.getHttpServer())
      .post('/api/v1/devices')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ token: 'fcm_p0b_author_device_token_12345', platform: 'android' })
      .expect(201);

    const postRes = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: 'منشور لاختبار إشعارات التفاعل', audience: 'public' })
      .expect(201);
    const postId = String(postRes.body.data.id);

    notifService.dispatchedPushLog.length = 0;

    // 1A. Self-reaction MUST NOT emit notification or push
    const selfReact = await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'like' })
      .expect(200);
    expect(selfReact.body.data).toEqual({ action: 'added', reactionType: 'like', reactionsCount: 1 });

    let inbox = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${author.token}`)
      .expect(200);
    expect(inbox.body.data).toHaveLength(0);
    expect(inbox.body.meta.unreadCount).toBe(0);
    expect(notifService.dispatchedPushLog.filter((p) => p.userId === author.id)).toHaveLength(0);

    // 1B. First reaction by reactor emits 1 post_reaction notification + 1 FCM push
    const addRes = await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${reactor.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'love' })
      .expect(200);
    expect(addRes.body.data).toEqual({ action: 'added', reactionType: 'love', reactionsCount: 2 });

    inbox = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${author.token}`)
      .expect(200);
    expect(inbox.body.data).toHaveLength(1);
    expect(inbox.body.meta.unreadCount).toBe(1);
    expect(inbox.body.data[0].notificationType).toBe(NOTIFICATION_TYPES.POST_REACTION);
    expect(inbox.body.data[0].payload).toEqual({ postId, reactionType: 'love' });
    expect(
      notifService.dispatchedPushLog.filter(
        (p) => p.userId === author.id && p.type === NOTIFICATION_TYPES.POST_REACTION,
      ),
    ).toHaveLength(1);

    // 1C. Switching reaction (love -> wow) MUST NOT create duplicate notification or push
    const switchRes = await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${reactor.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'wow' })
      .expect(200);
    expect(switchRes.body.data).toEqual({ action: 'switched', reactionType: 'wow', reactionsCount: 2 });

    // 1D. Removing reaction (wow -> off) MUST NOT create notification or push
    const removeRes = await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${reactor.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'wow' })
      .expect(200);
    expect(removeRes.body.data).toEqual({ action: 'removed', reactionType: null, reactionsCount: 1 });

    // 1E. Re-adding reaction while previous reaction notification is still UNREAD MUST NOT spam duplicates
    await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${reactor.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'like' })
      .expect(200);

    inbox = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${author.token}`)
      .expect(200);
    expect(inbox.body.data).toHaveLength(1);
    expect(inbox.body.meta.unreadCount).toBe(1);
    expect(
      notifService.dispatchedPushLog.filter(
        (p) => p.userId === author.id && p.type === NOTIFICATION_TYPES.POST_REACTION,
      ),
    ).toHaveLength(1);

    // 1F. Disabling reactionsPush silences FCM push while still storing canonical in_app notification (BR-NTF-01)
    await request(app.getHttpServer())
      .patch('/api/v1/notifications/preferences')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ reactionsPush: false })
      .expect(200);

    notifService.dispatchedPushLog.length = 0;

    await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${reactor2.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'haha' })
      .expect(200);

    inbox = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${author.token}`)
      .expect(200);
    expect(inbox.body.data).toHaveLength(2);
    expect(inbox.body.meta.unreadCount).toBe(2);
    expect(notifService.dispatchedPushLog.filter((p) => p.userId === author.id)).toHaveLength(0);

    // 1G. Blocked user cannot react (404) and direct emit across bilateral block returns null (BR-NTF-03)
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${blocked.id}`)
      .set('Authorization', `Bearer ${author.token}`)
      .expect(201);

    await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${blocked.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'like' })
      .expect(404);

    const suppressed = await notifService.emit({
      recipientUserId: author.id,
      actorUserId: blocked.id,
      notificationType: NOTIFICATION_TYPES.POST_REACTION,
      category: 'reactions',
      payload: { postId, reactionType: 'like' },
    });
    expect(suppressed).toBeNull();
  });

  test('2. Bilateral block filtering parity across listInbox items, unreadCount, markRead, and markAllRead', async () => {
    const alice = await createUser('p0b_alice', 'أليس حظر', 'p0b_alice@yamna.ye');
    const bob = await createUser('p0b_bob', 'بوب حظر', 'p0b_bob@yamna.ye');
    const carol = await createUser('p0b_carol', 'كارول حظر', 'p0b_carol@yamna.ye');

    const postRes = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'منشور لاختبار عداد الإشعارات بعد الحظر', audience: 'public' })
      .expect(201);
    const postId = String(postRes.body.data.id);

    // Bob reacts & Carol comments -> 2 unread social notifications
    await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'like' })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${carol.token}`)
      .send({ commentText: 'تعليق قبل الحظر' })
      .expect(201);

    // Emit 1 mandatory system security alert -> total 3 unread
    await notifService.emit({
      recipientUserId: alice.id,
      notificationType: NOTIFICATION_TYPES.SECURITY_LOGIN_ALERT,
      category: 'security',
      isMandatory: true,
      payload: { ip: '198.51.100.42' },
    });

    const beforeBlock = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(beforeBlock.body.data).toHaveLength(3);
    expect(beforeBlock.body.meta.unreadCount).toBe(3);

    const bobNotif = (beforeBlock.body.data as { id: string; actor: { id: string } | null }[]).find(
      (n) => n.actor?.id === bob.id,
    );
    expect(bobNotif).toBeDefined();

    // Direction 1: Alice blocks Bob -> Bob's notification disappears from BOTH items AND unreadCount!
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(201);

    const afterAliceBlocksBob = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(afterAliceBlocksBob.body.data).toHaveLength(2);
    expect(afterAliceBlocksBob.body.meta.unreadCount).toBe(2);
    expect(
      (afterAliceBlocksBob.body.data as { actor: { id: string } | null }[]).some((n) => n.actor?.id === bob.id),
    ).toBe(false);

    // Probing hidden blocked notification via markRead must return 404 (no disclosure)
    await request(app.getHttpServer())
      .post(`/api/v1/notifications/${bobNotif!.id}/read`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(404);

    // Direction 2 (reverse block): Carol blocks Alice -> Carol's notification also excluded from items & unreadCount!
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${alice.id}`)
      .set('Authorization', `Bearer ${carol.token}`)
      .expect(201);

    const afterCarolBlocksAlice = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(afterCarolBlocksAlice.body.data).toHaveLength(1);
    expect(afterCarolBlocksAlice.body.meta.unreadCount).toBe(1);
    expect(afterCarolBlocksAlice.body.data[0].notificationType).toBe(NOTIFICATION_TYPES.SECURITY_LOGIN_ALERT);
    expect(afterCarolBlocksAlice.body.data[0].isMandatory).toBe(true);

    // markAllRead must report ONLY visible count (1), never disclosing hidden blocked notifications
    const readAll = await request(app.getHttpServer())
      .post('/api/v1/notifications/read-all')
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(readAll.body.data.markedCount).toBe(1);

    const afterReadAll = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(afterReadAll.body.meta.unreadCount).toBe(0);
  });

  test('3. All canonical notification types emitted by real flows match centralized NOTIFICATION_TYPES constants', async () => {
    const u1 = await createUser('p0b_u1', 'مستخدم أول', 'p0b_u1@yamna.ye');
    const u2 = await createUser('p0b_u2', 'مستخدم ثان', 'p0b_u2@yamna.ye');

    // 1) friend_request -> u1 receives
    const freq = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ targetUserId: u1.id })
      .expect(201);

    // 2) friend_accepted -> u2 receives
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${freq.body.data.requestId}/accept`)
      .set('Authorization', `Bearer ${u1.token}`)
      .expect(200);

    // 3) post_reaction, comment, comment_reply -> u1 receives
    const post = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ bodyText: 'منشور اختبار شامل للأنواع', audience: 'public' })
      .expect(201);
    const postId = String(post.body.data.id);

    await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'like' })
      .expect(200);

    const c1 = await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ commentText: 'تعليق رئيسي' })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ commentText: 'رد فرعي', parentCommentId: c1.body.data.id })
      .expect(201);

    // 4) direct_message_received -> u1 receives
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${u1.id}`)
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ bodyText: 'مرحبًا في اختبار الإشعارات' })
      .expect(201);

    // 5) group_join_approved -> u2 receives
    const grp = await request(app.getHttpServer())
      .post('/api/v1/groups')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ name: 'مجموعة اختبار الإشعارات', privacyType: 'private', requirePostApproval: false })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/groups/${grp.body.data.id}/join`)
      .set('Authorization', `Bearer ${u2.token}`)
      .expect(200);

    await request(app.getHttpServer())
      .post(`/api/v1/groups/${grp.body.data.id}/requests/${u2.id}/approve`)
      .set('Authorization', `Bearer ${u1.token}`)
      .expect(200);

    const inbox1 = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${u1.token}`)
      .expect(200);
    const types1 = new Set((inbox1.body.data as { notificationType: string }[]).map((n) => n.notificationType));
    expect(types1.has(NOTIFICATION_TYPES.FRIEND_REQUEST)).toBe(true);
    expect(types1.has(NOTIFICATION_TYPES.POST_REACTION)).toBe(true);
    expect(types1.has(NOTIFICATION_TYPES.COMMENT)).toBe(true);
    expect(types1.has(NOTIFICATION_TYPES.COMMENT_REPLY)).toBe(true);
    expect(types1.has(NOTIFICATION_TYPES.DIRECT_MESSAGE_RECEIVED)).toBe(true);

    const inbox2 = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${u2.token}`)
      .expect(200);
    const types2 = new Set((inbox2.body.data as { notificationType: string }[]).map((n) => n.notificationType));
    expect(types2.has(NOTIFICATION_TYPES.FRIEND_ACCEPTED)).toBe(true);
    expect(types2.has(NOTIFICATION_TYPES.GROUP_JOIN_APPROVED)).toBe(true);
  });
});
