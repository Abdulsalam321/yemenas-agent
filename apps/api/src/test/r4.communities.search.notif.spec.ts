import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { NotificationChannelService } from '../kernel/messaging.adapters';
import { NotificationsService } from '../modules/notifications/notifications.service';

describe('Release R4 — Groups, Pages, Arabic-Normalized Search, Anti-Manipulation Trending & Notifications', () => {
  let app: INestApplication;
  let channels: NotificationChannelService;
  let notifService: NotificationsService;

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      pgliteDataDir: 'memory://',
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
    const password = 'YemenComm#8412!';
    const reg = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName,
        username,
        email,
        password,
        birthDate: '1997-08-10',
        preferredLanguage: 'ar',
        acceptRules: true,
      })
      .expect(201);

    const tok = channels.getLatestEmail(email, 'email_verify')!.token;
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify/email/confirm')
      .send({ email, token: tok })
      .expect(200);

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

  test('1. Groups (BR-GRP-01..04): private membership gate, post approval queue, role isolation & last-admin guard', async () => {
    const owner = await createUser('grp_owner', 'مؤسس المجموعة', 'grpo@yamna.ye');
    const member = await createUser('grp_mem', 'عضو المجموعة', 'grpm@yamna.ye');
    const outsider = await createUser('grp_out', 'خارج المجموعة', 'grpx@yamna.ye');

    const grp = await request(app.getHttpServer())
      .post('/api/v1/groups')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        name: 'مطورو اليمن — خاص',
        description: 'مجتمع خاص للمطورين',
        privacyType: 'private',
        requirePostApproval: true,
      })
      .expect(201);
    const groupId = grp.body.data.id as string;
    expect(grp.body.data.viewerRole).toBe('admin');

    // Last admin CANNOT leave before appointing another admin (BR-GRP-03)
    const lastLeave = await request(app.getHttpServer())
      .post(`/api/v1/groups/${groupId}/leave`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(409);
    expect(lastLeave.body.error.code).toBe('LAST_GROUP_ADMIN_PROTECTED');

    // Outsider CANNOT view private group posts or members
    await request(app.getHttpServer())
      .get(`/api/v1/groups/${groupId}/posts`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(`/api/v1/groups/${groupId}/members`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .expect(403);

    // Member requests to join private group -> pending
    const joinRes = await request(app.getHttpServer())
      .post(`/api/v1/groups/${groupId}/join`)
      .set('Authorization', `Bearer ${member.token}`)
      .expect(200);
    expect(joinRes.body.data.membershipStatus).toBe('pending');

    // Owner approves join -> member becomes active & receives group_join_approved notification!
    await request(app.getHttpServer())
      .post(`/api/v1/groups/${groupId}/requests/${member.id}/approve`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    // Regular member posts -> held as pending_group_approval
    const gp = await request(app.getHttpServer())
      .post(`/api/v1/groups/${groupId}/posts`)
      .set('Authorization', `Bearer ${member.token}`)
      .send({ bodyText: 'مناقشة بنية قواعد البيانات' })
      .expect(201);
    expect(gp.body.data.status).toBe('pending_group_approval');

    // Owner approves post -> published & visible to active members, STILL forbidden to outsider!
    await request(app.getHttpServer())
      .post(`/api/v1/groups/${groupId}/posts/${gp.body.data.id}/approve`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    const postsForMember = await request(app.getHttpServer())
      .get(`/api/v1/groups/${groupId}/posts`)
      .set('Authorization', `Bearer ${member.token}`)
      .expect(200);
    expect(postsForMember.body.data).toHaveLength(1);

    // Resource role isolation: group admin has ZERO platform admin permissions!
    await request(app.getHttpServer())
      .get('/api/v1/admin/audit-logs')
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(403);
  });

  test('2. Pages (BR-PAG-01..03): multi-admin roles, publishing permissions, follower counts & last-owner guard', async () => {
    const owner = await createUser('pg_owner', 'مالك الصفحة', 'pgo@yamna.ye');
    const editor = await createUser('pg_editor', 'محرر الصفحة', 'pge@yamna.ye');
    const mod = await createUser('pg_mod', 'مشرف تعليقات', 'pgm@yamna.ye');
    const fan = await createUser('pg_fan', 'متابع الصفحة', 'pgf@yamna.ye');

    const page = await request(app.getHttpServer())
      .post('/api/v1/pages')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        pageName: 'أخبار التقنية اليمنية',
        slug: 'yemen-tech-news',
        description: 'منصة أخبار التقنية',
        category: 'Technology',
      })
      .expect(201);
    const pageId = page.body.data.id as string;

    // Assign editor & moderator
    await request(app.getHttpServer())
      .post(`/api/v1/pages/${pageId}/admins`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: editor.id, adminRole: 'editor' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/pages/${pageId}/admins`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: mod.id, adminRole: 'moderator' })
      .expect(201);

    // Moderator CANNOT publish on behalf of page; Editor CAN!
    await request(app.getHttpServer())
      .post(`/api/v1/pages/${pageId}/posts`)
      .set('Authorization', `Bearer ${mod.token}`)
      .send({ bodyText: 'ممنوع للمشرف' })
      .expect(403);

    await request(app.getHttpServer())
      .post(`/api/v1/pages/${pageId}/posts`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ bodyText: 'إطلاق النسخة الرابعة من يمنا!' })
      .expect(201);

    // Last owner CANNOT be removed (BR-PAG-02)
    const remOwner = await request(app.getHttpServer())
      .delete(`/api/v1/pages/${pageId}/admins/${owner.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(409);
    expect(remOwner.body.error.code).toBe('LAST_PAGE_OWNER_PROTECTED');

    // Follow & Unfollow update followersCount cleanly
    await request(app.getHttpServer())
      .post(`/api/v1/pages/${pageId}/follow`)
      .set('Authorization', `Bearer ${fan.token}`)
      .expect(200);
    const afterFollow = await request(app.getHttpServer())
      .get('/api/v1/pages/yemen-tech-news')
      .set('Authorization', `Bearer ${fan.token}`)
      .expect(200);
    expect(afterFollow.body.data.followersCount).toBe(1);
    expect(afterFollow.body.data.viewerIsFollowing).toBe(true);
  });

  test('3. Arabic-normalized unified search (FR-17, BR-SRC-01) enforces ReBAC & bilateral blocks', async () => {
    const searcher = await createUser('src_me', 'باحث يمني', 'src_me@yamna.ye');
    const author = await createUser('src_ahmed', 'أَحْمَدُ اليَمَنِي', 'src_a@yamna.ye');
    const blockedAuthor = await createUser('src_blk', 'أَحْمَدُ المحظور', 'src_b@yamna.ye');

    // Public post with diacritics + hamza + taa marbuta
    await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: 'زيارةٌ إلى الْمَدِينَةِ القَدِيمَةِ في صَنْعَاءَ', audience: 'public' })
      .expect(201);

    // Friends-only post with same keyword -> MUST NOT leak to non-friend searcher!
    const secretPost = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: 'سر خاص في المدينة القديمة', audience: 'friends' })
      .expect(201);

    // Blocked author creates public post & blocks searcher -> MUST NOT appear in users or posts!
    await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${blockedAuthor.token}`)
      .send({ bodyText: 'منشور من المحظور عن المدينة القديمة', audience: 'public' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${searcher.id}`)
      .set('Authorization', `Bearer ${blockedAuthor.token}`)
      .expect(201);

    // Search WITHOUT hamza/diacritics and with ه instead of ة: "احمد" and "المدينه"
    const resUser = await request(app.getHttpServer())
      .get(`/api/v1/search?q=${encodeURIComponent('احمد')}&type=users`)
      .set('Authorization', `Bearer ${searcher.token}`)
      .expect(200);
    const userIds = resUser.body.data.users.map((u: { id: string }) => u.id);
    expect(userIds).toContain(author.id);
    expect(userIds).not.toContain(blockedAuthor.id);

    const resPost = await request(app.getHttpServer())
      .get(`/api/v1/search?q=${encodeURIComponent('المدينه')}&type=posts`)
      .set('Authorization', `Bearer ${searcher.token}`)
      .expect(200);
    const postIds = resPost.body.data.posts.map((p: { id: string }) => p.id);
    expect(postIds.length).toBe(1);
    expect(postIds).not.toContain(secretPost.body.data.id);
  });

  test('4. Anti-manipulation trending (FR-18, BR-TRD-01): counts DISTINCT verified accounts, resists single-account spam', async () => {
    const author = await createUser('trd_author', 'ناشر الرائج', 'trda@yamna.ye');
    const spammer = await createUser('trd_spam', 'سبام', 'trds@yamna.ye');
    const u1 = await createUser('trd_u1', 'مستخدم1', 'trd1@yamna.ye');
    const u2 = await createUser('trd_u2', 'مستخدم2', 'trd2@yamna.ye');
    const u3 = await createUser('trd_u3', 'مستخدم3', 'trd3@yamna.ye');

    const postSpam = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: 'منشور بتكرار سبام من حساب واحد', audience: 'public' })
      .expect(201);

    const postGenuine = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: 'منشور رائج حقيقي من عدة حسابات', audience: 'public' })
      .expect(201);

    // 1 spammer posts 5 comments + 1 reaction on postSpam -> STILL only 1 unique account!
    await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${spammer.token}`)
      .send({ targetType: 'post', targetId: postSpam.body.data.id, reactionType: 'like' })
      .expect(200);
    for (let i = 0; i < 5; i++) {
      await request(app.getHttpServer())
        .post(`/api/v1/posts/${postSpam.body.data.id}/comments`)
        .set('Authorization', `Bearer ${spammer.token}`)
        .send({ commentText: `تعليق مكرر ${i}` })
        .expect(201);
    }

    // 3 DISTINCT verified accounts react once to postGenuine -> score = 3!
    for (const u of [u1, u2, u3]) {
      await request(app.getHttpServer())
        .put('/api/v1/reactions')
        .set('Authorization', `Bearer ${u.token}`)
        .send({ targetType: 'post', targetId: postGenuine.body.data.id, reactionType: 'love' })
        .expect(200);
    }

    const trending = await request(app.getHttpServer())
      .get('/api/v1/trending')
      .set('Authorization', `Bearer ${u1.token}`)
      .expect(200);

    const ranked = trending.body.data as { id: string; uniqueAccountsScore: number }[];
    const idxGenuine = ranked.findIndex((p) => p.id === postGenuine.body.data.id);
    const idxSpam = ranked.findIndex((p) => p.id === postSpam.body.data.id);
    expect(idxGenuine).toBeGreaterThanOrEqual(0);
    expect(idxSpam).toBeGreaterThan(idxGenuine);
    expect(ranked[idxGenuine].uniqueAccountsScore).toBe(3);
    expect(ranked[idxSpam].uniqueAccountsScore).toBe(1);
  });

  test('5. Notifications inbox, preferences, mandatory security bypass (BR-NTF-02) & FCM device tokens', async () => {
    const alice = await createUser('ntf_alice', 'أليس إشعارات', 'ntfa@yamna.ye');
    const bob = await createUser('ntf_bob', 'بوب إشعارات', 'ntfb@yamna.ye');

    // Register FCM device token for Alice
    await request(app.getHttpServer())
      .post('/api/v1/devices')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ token: 'fcm_token_android_alice_1234567890', platform: 'android' })
      .expect(201);

    // Disable push notifications in Alice's preferences
    await request(app.getHttpServer())
      .patch('/api/v1/notifications/preferences')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ pushEnabled: false })
      .expect(200);

    notifService.dispatchedPushLog.length = 0;

    // Bob sends friend request -> creates in_app notification, does NOT send push (pushEnabled=false)
    await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ targetUserId: alice.id })
      .expect(201);

    expect(notifService.dispatchedPushLog.filter((p) => p.userId === alice.id)).toHaveLength(0);

    // Emit mandatory security notification -> MUST bypass pushEnabled=false (BR-NTF-02)!
    await notifService.emit({
      recipientUserId: alice.id,
      notificationType: 'security_login_alert',
      category: 'security',
      isMandatory: true,
      payload: { ip: '198.51.100.7' },
    });
    expect(notifService.dispatchedPushLog.filter((p) => p.userId === alice.id && p.type === 'security_login_alert')).toHaveLength(1);

    // Inbox has 2 unread notifications; mark-all-read zeroes unreadCount
    const inbox = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(inbox.body.meta.unreadCount).toBe(2);

    await request(app.getHttpServer())
      .post('/api/v1/notifications/read-all')
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);

    const afterRead = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(afterRead.body.meta.unreadCount).toBe(0);

    // Facebook-grade controls: mark individual unread, filter unreadOnly & category, delete item
    const friendNotif = afterRead.body.data.find((n: { notificationType: string }) => n.notificationType === 'friend_request');
    expect(friendNotif).toBeDefined();
    expect(friendNotif.payload.friendRequestStatus).toBe('pending');
    expect(friendNotif.actor).toHaveProperty('avatarMediaId');

    await request(app.getHttpServer())
      .post(`/api/v1/notifications/${friendNotif.id}/unread`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);

    const unreadOnlyRes = await request(app.getHttpServer())
      .get('/api/v1/notifications?unreadOnly=true&category=requests')
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(unreadOnlyRes.body.data).toHaveLength(1);
    expect(unreadOnlyRes.body.data[0].id).toBe(friendNotif.id);
    expect(unreadOnlyRes.body.meta.unreadCount).toBe(1);

    await request(app.getHttpServer())
      .delete(`/api/v1/notifications/${friendNotif.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);

    const afterDelete = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(afterDelete.body.data.some((n: { id: string }) => n.id === friendNotif.id)).toBe(false);
  });

  test('6. Facebook-grade notification hydration: mutualFriendsCount, contentSnippet & report_updated security filter', async () => {
    const alice = await createUser('ntf2_alice', 'أليس ثراء', 'ntf2a@yamna.ye');
    const bob = await createUser('ntf2_bob', 'بوب ثراء', 'ntf2b@yamna.ye');
    const mutual = await createUser('ntf2_mut', 'صديق مشترك', 'ntf2m@yamna.ye');

    // Make `mutual` friends with BOTH Alice and Bob
    const req1 = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${mutual.token}`)
      .send({ targetUserId: alice.id })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${req1.body.data.requestId}/accept`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);

    const req2 = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${mutual.token}`)
      .send({ targetUserId: bob.id })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${req2.body.data.requestId}/accept`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);

    // Now Bob sends a friend request to Alice -> Alice should see mutualFriendsCount = 1!
    await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ targetUserId: alice.id })
      .expect(201);

    // Alice publishes a public post; Bob reacts and comments -> snippets should hydrate!
    const postRes = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'أجمل إطلالة صباحية على صنعاء القديمة اليوم', audience: 'public' })
      .expect(201);
    const postId = postRes.body.data.id as string;

    await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'love' })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ commentText: 'منظر خلاب فعلاً ما شاء الله!' })
      .expect(201);

    // Emit a report_updated notification -> must appear in category=security!
    await notifService.emit({
      recipientUserId: alice.id,
      notificationType: 'report_updated',
      category: 'moderation',
      isMandatory: true,
      payload: { reportId: '999', decision: 'resolved_removed', moderatorNote: 'تمت الإزالة بنجاح' },
    });

    const fullInbox = await request(app.getHttpServer())
      .get('/api/v1/notifications?limit=30')
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);

    const items = fullInbox.body.data as Array<{ notificationType: string; actor?: { id: string } | null; payload: Record<string, unknown> }>;

    const bobFrNotif = items.find((n) => n.notificationType === 'friend_request' && n.actor?.id === bob.id);
    expect(bobFrNotif).toBeDefined();
    expect(bobFrNotif!.payload.mutualFriendsCount).toBe(1);

    const commentNotif = items.find((n) => n.notificationType === 'comment');
    expect(commentNotif).toBeDefined();
    expect(commentNotif!.payload.contentSnippet).toBe('منظر خلاب فعلاً ما شاء الله!');

    const reactionNotif = items.find((n) => n.notificationType === 'post_reaction');
    expect(reactionNotif).toBeDefined();
    expect(reactionNotif!.payload.contentSnippet).toContain('صنعاء القديمة');

    const secInbox = await request(app.getHttpServer())
      .get('/api/v1/notifications?category=security')
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(
      (secInbox.body.data as Array<{ notificationType: string }>).some((n) => n.notificationType === 'report_updated'),
    ).toBe(true);
  });
});
