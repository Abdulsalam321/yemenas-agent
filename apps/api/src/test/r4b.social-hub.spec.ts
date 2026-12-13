import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { NotificationChannelService } from '../kernel/messaging.adapters';

describe('Home Social Hub — Stories, Saved Posts, Events, Direct Messages & Post Tags', () => {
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
    const password = 'YemenHub#9876!';
    const reg = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName,
        username,
        email,
        password,
        birthDate: '1996-05-12',
        preferredLanguage: 'ar',
        acceptRules: true,
      })
      .expect(201);

    const tok = channels.getLatestEmail(email, 'email_verify')!.token;
    await request(app.getHttpServer()).post('/api/v1/auth/verify/email/confirm').send({ email, token: tok }).expect(200);

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password })
      .expect(200);

    return {
      id: reg.body.data.user.id as string,
      username,
      token: login.body.data.accessToken as string,
    };
  }

  test('1. Stories lifecycle: create, list, unique view count, and bilateral block hiding', async () => {
    const alice = await createUser('story_alice', 'سارة الزرحاني', 'story_alice@yamna.ye');
    const bob = await createUser('story_bob', 'محمد الأنسي', 'story_bob@yamna.ye');

    const created = await request(app.getHttpServer())
      .post('/api/v1/stories')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ caption: 'صباح الخير من صنعاء القديمة', bgGradient: 'crimson' })
      .expect(201);
    const storyId = created.body.data.id as string;

    // Bob sees Alice's active story and marks viewed twice (counts once)
    const listBob = await request(app.getHttpServer())
      .get('/api/v1/stories')
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(listBob.body.data.some((s: { id: string }) => s.id === storyId)).toBe(true);

    await request(app.getHttpServer())
      .post(`/api/v1/stories/${storyId}/view`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    await request(app.getHttpServer())
      .post(`/api/v1/stories/${storyId}/view`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);

    const afterView = await request(app.getHttpServer())
      .get('/api/v1/stories')
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    const st = afterView.body.data.find((s: { id: string }) => s.id === storyId);
    expect(st.viewsCount).toBe(1);

    // Block hides story
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${alice.id}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(201);

    const hiddenList = await request(app.getHttpServer())
      .get('/api/v1/stories')
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(hiddenList.body.data.some((s: { id: string }) => s.id === storyId)).toBe(false);
  });

  test('1b. Facebook-Grade Stories: audience privacy, reactions, owner viewers insights, DM reply & archive', async () => {
    const owner = await createUser('st_owner', 'طارق المرادي', 'st_owner@yamna.ye');
    const friend = await createUser('st_friend', 'ندى باوزير', 'st_friend@yamna.ye');
    const stranger = await createUser('st_stranger', 'وليد العزي', 'st_stranger@yamna.ye');

    // Make owner & friend actual friends
    const reqRes = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ targetUserId: friend.id })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${reqRes.body.data.requestId}/accept`)
      .set('Authorization', `Bearer ${friend.token}`)
      .expect(200);

    // Owner creates a friends-only story with bold typography & sticker
    const created = await request(app.getHttpServer())
      .post('/api/v1/stories')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        caption: 'لحظة خاصة للأصدقاء فقط',
        bgGradient: 'gold',
        fontStyle: 'bold',
        stickerText: '☕ قهوة يمنية',
        audience: 'friends',
        allowReplies: true,
      })
      .expect(201);
    const storyId = created.body.data.id as string;
    expect(created.body.data.audience).toBe('friends');
    expect(created.body.data.fontStyle).toBe('bold');
    expect(created.body.data.stickerText).toBe('☕ قهوة يمنية');

    // Stranger CANNOT see friends-only story; Friend CAN see it
    const strangerStories = await request(app.getHttpServer())
      .get('/api/v1/stories')
      .set('Authorization', `Bearer ${stranger.token}`)
      .expect(200);
    expect(strangerStories.body.data.some((s: { id: string }) => s.id === storyId)).toBe(false);

    const friendStories = await request(app.getHttpServer())
      .get('/api/v1/stories')
      .set('Authorization', `Bearer ${friend.token}`)
      .expect(200);
    expect(friendStories.body.data.some((s: { id: string }) => s.id === storyId)).toBe(true);

    // Friend reacts with 'fire', then switches to 'love'
    const react1 = await request(app.getHttpServer())
      .post(`/api/v1/stories/${storyId}/react`)
      .set('Authorization', `Bearer ${friend.token}`)
      .send({ reactionType: 'fire' })
      .expect(200);
    expect(react1.body.data.viewerReaction).toBe('fire');
    expect(react1.body.data.reactionsCount).toBe(1);

    const react2 = await request(app.getHttpServer())
      .post(`/api/v1/stories/${storyId}/react`)
      .set('Authorization', `Bearer ${friend.token}`)
      .send({ reactionType: 'love' })
      .expect(200);
    expect(react2.body.data.viewerReaction).toBe('love');
    expect(react2.body.data.reactionsCount).toBe(1);

    // Owner sees Friend + love reaction in Viewers Insights; non-owner gets 403
    await request(app.getHttpServer())
      .get(`/api/v1/stories/${storyId}/viewers`)
      .set('Authorization', `Bearer ${friend.token}`)
      .expect(403);

    const viewers = await request(app.getHttpServer())
      .get(`/api/v1/stories/${storyId}/viewers`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(viewers.body.data.viewsCount).toBe(1);
    expect(viewers.body.data.viewers[0].user.id).toBe(friend.id);
    expect(viewers.body.data.viewers[0].reactionType).toBe('love');

    // Friend replies directly -> delivered into real Direct Messages!
    const replyRes = await request(app.getHttpServer())
      .post(`/api/v1/stories/${storyId}/reply`)
      .set('Authorization', `Bearer ${friend.token}`)
      .send({ bodyText: 'أحلى قهوة يمنية!' })
      .expect(200);
    expect(replyRes.body.data.replied).toBe(true);
    expect(replyRes.body.data.messageId).toBeTruthy();

    // Owner checks Story Archive
    const archiveRes = await request(app.getHttpServer())
      .get('/api/v1/stories/archive')
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(archiveRes.body.data.some((s: { id: string }) => s.id === storyId)).toBe(true);
  });

  test('2. Post feeling/location tags + Saved Posts (bookmarks) with ReBAC', async () => {
    const author = await createUser('tag_author', 'عمر الحضرمي', 'tag_author@yamna.ye');
    const reader = await createUser('tag_reader', 'رحمة علي', 'tag_reader@yamna.ye');

    const post = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${author.token}`)
      .send({
        bodyText: 'ورشة عمل الذكاء الاصطناعي في التعليم',
        audience: 'public',
        feelingTag: 'فخور',
        locationTag: 'صنعاء',
        isLiveAnnouncement: true,
      })
      .expect(201);

    expect(post.body.data.feelingTag).toBe('فخور');
    expect(post.body.data.locationTag).toBe('صنعاء');
    expect(post.body.data.isLiveAnnouncement).toBe(true);
    expect(post.body.data.isSaved).toBe(false);

    const postId = post.body.data.id as string;

    await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/save`)
      .set('Authorization', `Bearer ${reader.token}`)
      .expect(200);

    const saved = await request(app.getHttpServer())
      .get('/api/v1/saved-posts')
      .set('Authorization', `Bearer ${reader.token}`)
      .expect(200);
    expect(saved.body.data.length).toBe(1);
    expect(saved.body.data[0].id).toBe(postId);
    expect(saved.body.data[0].isSaved).toBe(true);

    await request(app.getHttpServer())
      .delete(`/api/v1/posts/${postId}/save`)
      .set('Authorization', `Bearer ${reader.token}`)
      .expect(200);

    const afterUnsave = await request(app.getHttpServer())
      .get('/api/v1/saved-posts')
      .set('Authorization', `Bearer ${reader.token}`)
      .expect(200);
    expect(afterUnsave.body.data.length).toBe(0);
  });

  test('3. Events & Direct Messages: RSVP count, conversation unread counter, read clearing & block guard', async () => {
    const host = await createUser('evt_host', 'حسين الأكوع', 'evt_host@yamna.ye');
    const guest = await createUser('evt_guest', 'أمل الحمادي', 'evt_guest@yamna.ye');

    const ev = await request(app.getHttpServer())
      .post('/api/v1/events')
      .set('Authorization', `Bearer ${host.token}`)
      .send({
        title: 'معرض الكتاب اليمني',
        locationText: 'صنعاء - قاعة المعارض',
        startsAt: '2026-12-25T10:00:00.000Z',
        category: 'event',
      })
      .expect(201);
    const eventId = ev.body.data.id as string;
    expect(ev.body.data.attendeesCount).toBe(1);

    const rsvp = await request(app.getHttpServer())
      .post(`/api/v1/events/${eventId}/rsvp`)
      .set('Authorization', `Bearer ${guest.token}`)
      .send({ status: 'going' })
      .expect(200);
    expect(rsvp.body.data.attendeesCount).toBe(2);

    // Direct message from host to guest (non-friends -> enters guest's message requests per BR-MSG-02 / PD-05)
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${guest.id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ bodyText: 'مرحبًا بك في معرض الكتاب اليمني!' })
      .expect(201);

    // Guest sees pending message request in requests folder, not yet in accepted inbox
    const reqs = await request(app.getHttpServer())
      .get('/api/v1/messages/requests')
      .set('Authorization', `Bearer ${guest.token}`)
      .expect(200);
    expect(reqs.body.meta.pendingRequestsCount).toBe(1);
    expect(reqs.body.data[0].peer.id).toBe(host.id);
    expect(reqs.body.data[0].viewerRequestStatus).toBe('pending_request');

    // Guest explicitly accepts the request (markAsRead: false to verify GET purity & explicit POST /read)
    await request(app.getHttpServer())
      .post(`/api/v1/messages/requests/${host.id}/accept`)
      .set('Authorization', `Bearer ${guest.token}`)
      .send({ markAsRead: false })
      .expect(200);

    const inbox = await request(app.getHttpServer())
      .get('/api/v1/messages/conversations')
      .set('Authorization', `Bearer ${guest.token}`)
      .expect(200);
    expect(inbox.body.meta.unreadCount).toBe(1);
    expect(inbox.body.data[0].peer.id).toBe(host.id);

    // GET thread is strictly read-only (does NOT auto-mark read — C-03 / PD-05)
    const thread = await request(app.getHttpServer())
      .get(`/api/v1/messages/${host.id}`)
      .set('Authorization', `Bearer ${guest.token}`)
      .expect(200);
    expect(thread.body.data.length).toBe(1);

    const inboxStillUnread = await request(app.getHttpServer())
      .get('/api/v1/messages/conversations')
      .set('Authorization', `Bearer ${guest.token}`)
      .expect(200);
    expect(inboxStillUnread.body.meta.unreadCount).toBe(1);

    // Explicit POST /read clears unread counter
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${host.id}/read`)
      .set('Authorization', `Bearer ${guest.token}`)
      .send({ lastReadMessageId: thread.body.data[0].id })
      .expect(200);

    const inboxAfter = await request(app.getHttpServer())
      .get('/api/v1/messages/conversations')
      .set('Authorization', `Bearer ${guest.token}`)
      .expect(200);
    expect(inboxAfter.body.meta.unreadCount).toBe(0);

    // Blocking prevents messaging
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${host.id}`)
      .set('Authorization', `Bearer ${guest.token}`)
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${guest.id}`)
      .set('Authorization', `Bearer ${host.token}`)
      .send({ bodyText: 'لن تصل بعد الحظر' })
      .expect(404);
  });

  test('4. User Profile Media (Avatar + Cover) & Rich Identity Fields with Ownership & Block Guards', async () => {
    const owner = await createUser('prof_owner', 'خالد السقاف', 'prof_owner@yamna.ye');
    const friend = await createUser('prof_friend', 'سالم باوزير', 'prof_friend@yamna.ye');

    // Valid minimal 1x1 PNG binary
    const tinyPng = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex',
    );

    const up = await request(app.getHttpServer())
      .post('/api/v1/media/upload')
      .set('Authorization', `Bearer ${owner.token}`)
      .attach('file', tinyPng, { filename: 'avatar.png', contentType: 'image/png' })
      .expect(201);
    const avatarId = up.body.data.id as string;

    // Update profile with Avatar, Cover, City, Work Title, Website
    const patched = await request(app.getHttpServer())
      .patch('/api/v1/profiles/me')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        avatarMediaId: avatarId,
        coverMediaId: avatarId,
        city: 'صنعاء، اليمن',
        workTitle: 'مهندس برمجيات',
        websiteUrl: 'https://yamna.ye',
        bio: 'مطور ويب وموبايل',
      })
      .expect(200);
    expect(patched.body.data.avatarMediaId).toBe(avatarId);
    expect(patched.body.data.city).toBe('صنعاء، اليمن');
    expect(patched.body.data.workTitle).toBe('مهندس برمجيات');

    // /auth/me & /profiles/:username expose avatar & profile fields
    const me = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(me.body.data.avatarMediaId).toBe(avatarId);

    const view = await request(app.getHttpServer())
      .get(`/api/v1/profiles/${owner.username}`)
      .set('Authorization', `Bearer ${friend.token}`)
      .expect(200);
    expect(view.body.data.avatarMediaId).toBe(avatarId);
    expect(view.body.data.city).toBe('صنعاء، اليمن');

    // Non-blocked user can load the profile avatar binary
    await request(app.getHttpServer())
      .get(`/api/v1/media/${avatarId}`)
      .set('Authorization', `Bearer ${friend.token}`)
      .expect(200);

    // Ownership guard: friend CANNOT assign owner's mediaId as their own avatar
    await request(app.getHttpServer())
      .patch('/api/v1/profiles/me')
      .set('Authorization', `Bearer ${friend.token}`)
      .send({ avatarMediaId: avatarId })
      .expect(403);

    // Bilateral block hides profile avatar binary (404)
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${friend.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(201);
    await request(app.getHttpServer())
      .get(`/api/v1/media/${avatarId}`)
      .set('Authorization', `Bearer ${friend.token}`)
      .expect(404);
  });
});
