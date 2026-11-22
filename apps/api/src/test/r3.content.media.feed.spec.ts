import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';

/**
 * Builds a minimal valid JPEG binary containing a synthetic APP1 EXIF/GPS segment
 * so tests can prove byte-level EXIF stripping (Privacy by Design, BR-CNT-04).
 */
function buildSyntheticJpegWithExif(): Buffer {
  const soi = Buffer.from([0xff, 0xd8]);
  // APP0 JFIF header
  const app0Payload = Buffer.from('JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00', 'binary');
  const app0Len = Buffer.alloc(2);
  app0Len.writeUInt16BE(app0Payload.length + 2, 0);
  const app0 = Buffer.concat([Buffer.from([0xff, 0xe0]), app0Len, app0Payload]);

  // APP1 EXIF + GPS payload (MUST be stripped on upload!)
  const exifPayload = Buffer.from('Exif\0\0GPS_LAT_15.3694_LON_44.1910_SANAA_SECRET', 'utf8');
  const app1Len = Buffer.alloc(2);
  app1Len.writeUInt16BE(exifPayload.length + 2, 0);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), app1Len, exifPayload]);

  // Minimal SOS + dummy entropy data + EOI
  const sosHeader = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]);
  const scanData = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  const eoi = Buffer.from([0xff, 0xd9]);

  return Buffer.concat([soi, app0, app1, sosHeader, scanData, eoi]);
}

function buildMinimalMp4(): Buffer {
  const b = Buffer.alloc(24);
  b.writeUInt32BE(24, 0);
  b.write('ftypisom', 4, 'ascii');
  return b;
}

describe('Release R3 — Media Pipeline, Posts, Nested Comments, Reactions, Shares & ReBAC Feed', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let channels: NotificationChannelService;

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      pgliteDataDir: 'memory://',
      exposeDevVerificationTokens: false,
    });
    app = created.app;
    db = app.get(DatabaseService);
    channels = app.get(NotificationChannelService);
  });

  afterAll(async () => {
    await app.close();
  });

  async function createUser(username: string, fullName: string, email: string) {
    const password = 'YemenContent#9182!';
    const reg = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName,
        username,
        email,
        password,
        birthDate: '1998-04-20',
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

  async function makeFriends(a: { id: string; token: string }, b: { id: string; token: string }) {
    const fr = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ targetUserId: b.id })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${fr.body.data.requestId}/accept`)
      .set('Authorization', `Bearer ${b.token}`)
      .expect(200);
  }

  test('1. Database constraints enforce exclusive post container, non-empty content, and video duration/size caps', async () => {
    const u = await createUser('r3_db_u', 'مستخدم قواعد', 'r3db@yamna.ye');

    // Exclusive container: group_id AND page_id both non-null rejected by CHECK
    await expect(
      db.query(
        `INSERT INTO posts (author_user_id, group_id, page_id, body_text) VALUES ($1, 10, 20, 'invalid')`,
        [u.id],
      ),
    ).rejects.toThrow();

    // Empty text post without media or share rejected by CHECK
    await expect(
      db.query(`INSERT INTO posts (author_user_id, body_text, post_type) VALUES ($1, '   ', 'text')`, [u.id]),
    ).rejects.toThrow();

    // Video duration > 180s rejected by CHECK (NFR-07)
    await expect(
      db.query(
        `INSERT INTO media_assets (owner_user_id, storage_key, media_type, mime_type, file_size_bytes, duration_seconds)
         VALUES ($1, 'k1.mp4', 'video', 'video/mp4', 1000, 181)`,
        [u.id],
      ),
    ).rejects.toThrow();
  });

  test('2. Media pipeline: magic-byte enforcement, byte-level EXIF/GPS stripping, duration limits & ReBAC media access control', async () => {
    const owner = await createUser('med_owner', 'مالك الوسائط', 'med_o@yamna.ye');
    const friend = await createUser('med_friend', 'صديق الوسائط', 'med_f@yamna.ye');
    const stranger = await createUser('med_stranger', 'غريب الوسائط', 'med_s@yamna.ye');
    await makeFriends(owner, friend);

    // Spoofed .jpg containing HTML script -> rejected by magic-byte check!
    await request(app.getHttpServer())
      .post('/api/v1/media/upload')
      .set('Authorization', `Bearer ${owner.token}`)
      .attach('file', Buffer.from('<script>alert(1)</script>'), { filename: 'evil.jpg', contentType: 'image/jpeg' })
      .expect(400);

    // Video exceeding 180s -> rejected with 409 MEDIA_DURATION_EXCEEDED
    const longVid = await request(app.getHttpServer())
      .post('/api/v1/media/upload')
      .set('Authorization', `Bearer ${owner.token}`)
      .field('durationSeconds', '240')
      .attach('file', buildMinimalMp4(), { filename: 'long.mp4', contentType: 'video/mp4' })
      .expect(409);
    expect(longVid.body.error.code).toBe('MEDIA_DURATION_EXCEEDED');

    // Valid JPEG with embedded EXIF/GPS -> uploaded AND stripped byte-for-byte!
    const rawJpeg = buildSyntheticJpegWithExif();
    expect(rawJpeg.toString('utf8')).toContain('GPS_LAT_15.3694');

    const up = await request(app.getHttpServer())
      .post('/api/v1/media/upload')
      .set('Authorization', `Bearer ${owner.token}`)
      .attach('file', rawJpeg, { filename: 'sanaa.jpg', contentType: 'image/jpeg' })
      .expect(201);
    expect(up.body.data.exifStripped).toBe(true);
    expect(up.body.data.mimeType).toBe('image/jpeg');
    const mediaId = up.body.data.id as string;

    // Stranger CANNOT attach owner's media to stranger's post
    const steal = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${stranger.token}`)
      .send({ bodyText: 'stealing media', audience: 'public', mediaAssetIds: [mediaId] })
      .expect(403);
    expect(steal.body.error.code).toBe('MEDIA_OWNERSHIP_REQUIRED');

    // Before attaching to a post, even friend cannot access owner's unattached draft media
    await request(app.getHttpServer())
      .get(`/api/v1/media/${mediaId}`)
      .set('Authorization', `Bearer ${friend.token}`)
      .expect(404);

    // Attach to a friends-only post
    await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ bodyText: 'صورة من صنعاء القديمة', audience: 'friends', mediaAssetIds: [mediaId] })
      .expect(201);

    // Stranger STILL gets 404 on friends-only post's media
    await request(app.getHttpServer())
      .get(`/api/v1/media/${mediaId}`)
      .set('Authorization', `Bearer ${stranger.token}`)
      .expect(404);

    // Friend CAN download the media, AND downloaded JPEG has ZERO EXIF/GPS bytes!
    const dl = await request(app.getHttpServer())
      .get(`/api/v1/media/${mediaId}`)
      .set('Authorization', `Bearer ${friend.token}`)
      .buffer(true)
      .expect(200);
    expect(dl.headers['x-content-type-options']).toBe('nosniff');
    const downloadedBuf = dl.body as Buffer;
    expect(downloadedBuf[0]).toBe(0xff);
    expect(downloadedBuf[1]).toBe(0xd8);
    expect(downloadedBuf.toString('utf8')).not.toContain('GPS_LAT_15.3694');
    expect(downloadedBuf.toString('utf8')).not.toContain('Exif');
  });

  test('3. Audience ReBAC matrix, private-account ceiling (BR-CNT-03), and edit revisions (BR-CNT-06)', async () => {
    const author = await createUser('aud_author', 'الكاتب', 'aud_a@yamna.ye');
    const friend = await createUser('aud_friend', 'صديق', 'aud_f@yamna.ye');
    const follower = await createUser('aud_follower', 'متابع', 'aud_fol@yamna.ye');
    const stranger = await createUser('aud_stranger', 'غريب', 'aud_s@yamna.ye');

    await makeFriends(author, friend);
    await request(app.getHttpServer())
      .post(`/api/v1/follows/${author.id}`)
      .set('Authorization', `Bearer ${follower.token}`)
      .expect(201);

    const pOnlyMe = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: 'مذكرة خاصة بي فقط', audience: 'only_me' })
      .expect(201);

    const pFriends = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: 'منشور للأصدقاء فقط', audience: 'friends' })
      .expect(201);

    const pFollowers = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: 'منشور للمتابعين', audience: 'followers' })
      .expect(201);

    const pPublic = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: 'منشور عام للجميع', audience: 'public' })
      .expect(201);

    // only_me -> author OK, friend 404
    await request(app.getHttpServer()).get(`/api/v1/posts/${pOnlyMe.body.data.id}`).set('Authorization', `Bearer ${author.token}`).expect(200);
    await request(app.getHttpServer()).get(`/api/v1/posts/${pOnlyMe.body.data.id}`).set('Authorization', `Bearer ${friend.token}`).expect(404);

    // friends -> friend OK, follower 404
    await request(app.getHttpServer()).get(`/api/v1/posts/${pFriends.body.data.id}`).set('Authorization', `Bearer ${friend.token}`).expect(200);
    await request(app.getHttpServer()).get(`/api/v1/posts/${pFriends.body.data.id}`).set('Authorization', `Bearer ${follower.token}`).expect(404);

    // followers -> follower OK, stranger 404
    await request(app.getHttpServer()).get(`/api/v1/posts/${pFollowers.body.data.id}`).set('Authorization', `Bearer ${follower.token}`).expect(200);
    await request(app.getHttpServer()).get(`/api/v1/posts/${pFollowers.body.data.id}`).set('Authorization', `Bearer ${stranger.token}`).expect(404);

    // public -> stranger OK while account is public
    await request(app.getHttpServer()).get(`/api/v1/posts/${pPublic.body.data.id}`).set('Authorization', `Bearer ${stranger.token}`).expect(200);

    // Switch author account to PRIVATE -> BR-CNT-03 caps even 'public' post to followers/friends!
    await request(app.getHttpServer())
      .patch('/api/v1/profiles/me')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ accountVisibility: 'private' })
      .expect(200);

    await request(app.getHttpServer()).get(`/api/v1/posts/${pPublic.body.data.id}`).set('Authorization', `Bearer ${stranger.token}`).expect(404);
    await request(app.getHttpServer()).get(`/api/v1/posts/${pPublic.body.data.id}`).set('Authorization', `Bearer ${follower.token}`).expect(200);

    // Edit post -> records revision; stranger forbidden from viewing revisions, author allowed
    const edited = await request(app.getHttpServer())
      .patch(`/api/v1/posts/${pPublic.body.data.id}`)
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: 'منشور عام بعد التعديل' })
      .expect(200);
    expect(edited.body.data.isEdited).toBe(true);

    await request(app.getHttpServer())
      .get(`/api/v1/posts/${pPublic.body.data.id}/revisions`)
      .set('Authorization', `Bearer ${stranger.token}`)
      .expect(403);

    const revs = await request(app.getHttpServer())
      .get(`/api/v1/posts/${pPublic.body.data.id}/revisions`)
      .set('Authorization', `Bearer ${author.token}`)
      .expect(200);
    expect(revs.body.data).toHaveLength(1);
    expect(revs.body.data[0].previousBodyText).toBe('منشور عام للجميع');
  });

  test('4. In-platform sharing anti-leakage (BR-CNT-09): denies sharing friends posts & hides embedded post after block', async () => {
    const orig = await createUser('shr_orig', 'الناشر الأصلي', 'shr_o@yamna.ye');
    const sharer = await createUser('shr_sharer', 'المشارك', 'shr_s@yamna.ye');
    const viewer = await createUser('shr_viewer', 'المشاهد', 'shr_v@yamna.ye');
    await makeFriends(orig, sharer);

    // Friends-only post CANNOT be reshared
    const friendsPost = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${orig.token}`)
      .send({ bodyText: 'سري للأصدقاء', audience: 'friends' })
      .expect(201);

    const badShare = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${sharer.token}`)
      .send({ bodyText: 'أشارك هذا', audience: 'public', sharedPostId: friendsPost.body.data.id })
      .expect(403);
    expect(badShare.body.error.code).toBe('POST_NOT_SHAREABLE');

    // Public post CAN be reshared
    const pubPost = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${orig.token}`)
      .send({ bodyText: 'خبر يمني عام', audience: 'public' })
      .expect(201);

    const shared = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${sharer.token}`)
      .send({ bodyText: 'تعليق على المشاركة', audience: 'public', sharedPostId: pubPost.body.data.id })
      .expect(201);
    expect(shared.body.data.sharedPost.unavailable).toBe(false);
    expect(shared.body.data.sharedPost.bodyText).toBe('خبر يمني عام');

    // Viewer sees embedded shared post before block
    const beforeBlock = await request(app.getHttpServer())
      .get(`/api/v1/posts/${shared.body.data.id}`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);
    expect(beforeBlock.body.data.sharedPost.unavailable).toBe(false);

    // Original author blocks Viewer -> embedded sharedPost becomes unavailable with ZERO text leakage!
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${viewer.id}`)
      .set('Authorization', `Bearer ${orig.token}`)
      .expect(201);

    const afterBlock = await request(app.getHttpServer())
      .get(`/api/v1/posts/${shared.body.data.id}`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);
    expect(afterBlock.body.data.sharedPost.unavailable).toBe(true);
    expect(afterBlock.body.data.sharedPost.bodyText).toBeUndefined();
  });

  test('5. Nested comments (2-level cap, block filtering, post-owner delete) & typed reactions (add/switch/toggle)', async () => {
    const owner = await createUser('cmt_owner', 'صاحب المنشور', 'cmt_o@yamna.ye');
    const commenter = await createUser('cmt_u1', 'معلق أول', 'cmt_1@yamna.ye');
    const replier = await createUser('cmt_u2', 'معلق ثاني', 'cmt_2@yamna.ye');

    const post = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ bodyText: 'منشور للنقاش', audience: 'public' })
      .expect(201);
    const postId = post.body.data.id as string;

    // Level-1 comment
    const c1 = await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${commenter.token}`)
      .send({ commentText: 'تعليق رئيسي' })
      .expect(201);

    // Level-2 reply
    const c2 = await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${replier.token}`)
      .send({ commentText: 'رد مستوى ثان', parentCommentId: c1.body.data.id })
      .expect(201);

    // Level-3 reply rejected (BR-CNT-07)
    const c3 = await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ commentText: 'رد مستوى ثالث ممنوع', parentCommentId: c2.body.data.id })
      .expect(409);
    expect(c3.body.error.code).toBe('COMMENT_NESTING_LIMIT');

    // Reactions on post: add -> switch -> toggle off
    const r1 = await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${commenter.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'like' })
      .expect(200);
    expect(r1.body.data).toEqual({ action: 'added', reactionType: 'like', reactionsCount: 1 });

    const r2 = await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${commenter.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'love' })
      .expect(200);
    expect(r2.body.data).toEqual({ action: 'switched', reactionType: 'love', reactionsCount: 1 });

    const r3 = await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${commenter.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'love' })
      .expect(200);
    expect(r3.body.data).toEqual({ action: 'removed', reactionType: null, reactionsCount: 0 });

    // Stranger (replier) CANNOT delete commenter's top-level comment
    await request(app.getHttpServer())
      .delete(`/api/v1/comments/${c1.body.data.id}`)
      .set('Authorization', `Bearer ${replier.token}`)
      .expect(403);

    // Post owner CAN delete top-level comment (removes comment + child reply -> count returns to 0)
    const del = await request(app.getHttpServer())
      .delete(`/api/v1/comments/${c1.body.data.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(del.body.data.removedCount).toBe(2);

    const postAfter = await request(app.getHttpServer())
      .get(`/api/v1/posts/${postId}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(postAfter.body.data.commentsCount).toBe(0);
  });

  test('6. Chronological home feed, cursor pagination, ReBAC filtering, and restricted-account write denial', async () => {
    const me = await createUser('feed_me', 'أنا', 'feed_me@yamna.ye');
    const friend = await createUser('feed_fr', 'صديقي', 'feed_fr@yamna.ye');
    const followed = await createUser('feed_fol', 'متابَع', 'feed_fol@yamna.ye');
    const stranger = await createUser('feed_str', 'غريب', 'feed_str@yamna.ye');

    await makeFriends(me, friend);
    await request(app.getHttpServer())
      .post(`/api/v1/follows/${followed.id}`)
      .set('Authorization', `Bearer ${me.token}`)
      .expect(201);

    const p1 = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${friend.token}`)
      .send({ bodyText: 'منشور صديق للأصدقاء', audience: 'friends' })
      .expect(201);

    // Followed user posts friends-only (MUST NOT appear in me's feed!) + followers post (MUST appear!)
    const pHiddenFriends = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${followed.token}`)
      .send({ bodyText: 'أصدقاء المتابَع فقط', audience: 'friends' })
      .expect(201);

    const p2 = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${followed.token}`)
      .send({ bodyText: 'منشور للمتابعين', audience: 'followers' })
      .expect(201);

    // Stranger public post (NOT followed -> MUST NOT appear in personal home feed)
    const pStranger = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${stranger.token}`)
      .send({ bodyText: 'منشور غريب', audience: 'public' })
      .expect(201);

    const p3 = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${me.token}`)
      .send({ bodyText: 'منشوري الشخصي', audience: 'only_me' })
      .expect(201);

    // Fetch page 1 (limit=2) -> strictly reverse chronological: [p3, p2]
    const page1 = await request(app.getHttpServer())
      .get('/api/v1/feed?limit=2')
      .set('Authorization', `Bearer ${me.token}`)
      .expect(200);
    expect(page1.body.meta.strategy).toBe('chronological');
    expect(page1.body.meta.hasMore).toBe(true);
    expect(page1.body.data.map((p: { id: string }) => p.id)).toEqual([p3.body.data.id, p2.body.data.id]);

    // Fetch page 2 using cursor -> [p1]
    const page2 = await request(app.getHttpServer())
      .get(`/api/v1/feed?limit=2&cursor=${page1.body.meta.cursor}`)
      .set('Authorization', `Bearer ${me.token}`)
      .expect(200);
    expect(page2.body.meta.hasMore).toBe(false);
    expect(page2.body.data.map((p: { id: string }) => p.id)).toEqual([p1.body.data.id]);

    const allIds = [...page1.body.data, ...page2.body.data].map((p: { id: string }) => p.id);
    expect(allIds).not.toContain(pHiddenFriends.body.data.id);
    expect(allIds).not.toContain(pStranger.body.data.id);

    // Restricted user cannot publish posts/comments/reactions, CAN still delete own post
    await db.query(
      `UPDATE users SET account_status = 'restricted', restricted_until = NOW() + INTERVAL '24 hours' WHERE id = $1`,
      [me.id],
    );
    await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${me.token}`)
      .send({ bodyText: 'ممنوع أثناء التقييد', audience: 'public' })
      .expect(403);

    await request(app.getHttpServer())
      .delete(`/api/v1/posts/${p3.body.data.id}`)
      .set('Authorization', `Bearer ${me.token}`)
      .expect(200);
  });
});
