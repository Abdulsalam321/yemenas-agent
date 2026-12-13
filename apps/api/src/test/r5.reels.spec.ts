import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { NotificationChannelService } from '../kernel/messaging.adapters';
import { REEL_DURATION_ERROR_AR } from '../modules/reels/reels.schemas';

/**
 * Builds a valid minimal ISO BMFF MP4 buffer with an exact mvhd duration (version 0)
 * so we can test server-side binary duration enforcement and HTTP Range streaming authentically.
 */
function buildSyntheticMp4(durationSeconds: number, timescale = 1000): Buffer {
  const ftyp = Buffer.from('000000146674797069736f6d0000020069736f6d', 'hex');
  // mvhd box (108 bytes total: 8 header + 100 v0 body)
  const mvhd = Buffer.alloc(108);
  mvhd.writeUInt32BE(108, 0);
  mvhd.write('mvhd', 4, 'ascii');
  mvhd[8] = 0; // version 0
  mvhd.writeUInt32BE(timescale, 20); // timescale at offset 8 + 12
  mvhd.writeUInt32BE(Math.round(durationSeconds * timescale), 24); // duration at offset 8 + 16
  mvhd.writeUInt32BE(0x00010000, 28); // rate 1.0

  const moov = Buffer.alloc(8 + mvhd.length);
  moov.writeUInt32BE(moov.length, 0);
  moov.write('moov', 4, 'ascii');
  mvhd.copy(moov, 8);

  const mdatPayload = Buffer.alloc(256, 0xaa);
  const mdat = Buffer.alloc(8 + mdatPayload.length);
  mdat.writeUInt32BE(mdat.length, 0);
  mdat.write('mdat', 4, 'ascii');
  mdatPayload.copy(mdat, 8);

  return Buffer.concat([ftyp, moov, mdat]);
}

describe('YAMNA Short-Video (Reels) Ecosystem — Validation, Streaming, Interactions, Privacy & Moderation', () => {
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
        password: 'ReelsUser#2026!',
        birthDate: '1996-05-10',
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
      .send({ identifier: email, password: 'ReelsUser#2026!' })
      .expect(200);

    return {
      id: login.body.data.user.id as string,
      username,
      token: login.body.data.accessToken as string,
    };
  }

  test('1. Server-side MP4 binary parser strictly rejects videos > 180s even if client spoofs durationSeconds', async () => {
    const creator = await createUser('reel_dur_u1', 'فؤاد المقطري', 'reel_dur_u1@yamna.ye');
    const longMp4 = buildSyntheticMp4(185); // 3m 05s — MUST BE REJECTED!

    const res = await request(app.getHttpServer())
      .post('/api/v1/media/upload')
      .set('Authorization', `Bearer ${creator.token}`)
      .field('durationSeconds', '30') // spoofed short duration!
      .attach('file', longMp4, { filename: 'too_long.mp4', contentType: 'video/mp4' })
      .expect(409);

    expect(res.body.ok).toBe(false);
    expect(res.body.error.code).toBe('MEDIA_DURATION_EXCEEDED');
    expect(res.body.error.messageAr).toBe(REEL_DURATION_ERROR_AR);
  });

  test('2. Valid Reel lifecycle: upload, Range 206 streaming, draft -> publish, idempotency, interactions & comments', async () => {
    const creator = await createUser('reel_creator', 'طارق الحداد', 'reel_creator@yamna.ye');
    const viewer = await createUser('reel_viewer', 'ندى الصبري', 'reel_viewer@yamna.ye');

    const validMp4 = buildSyntheticMp4(42);
    const up = await request(app.getHttpServer())
      .post('/api/v1/media/upload')
      .set('Authorization', `Bearer ${creator.token}`)
      .field('durationSeconds', '42')
      .attach('file', validMp4, { filename: 'sanaa_reel.mp4', contentType: 'video/mp4' })
      .expect(201);
    const videoMediaId = up.body.data.id as string;
    expect(up.body.data.durationSeconds).toBe(42);

    // Create as Draft first with Idempotency Key
    const idemKey = 'reel-idem-key-001';
    const draft = await request(app.getHttpServer())
      .post('/api/v1/reels')
      .set('Authorization', `Bearer ${creator.token}`)
      .send({
        videoMediaId,
        caption: 'جولة صباحية في صنعاء القديمة',
        hashtags: ['#صنعاء', 'اليمن', '#صنعاء'],
        audioTitle: 'ألحان يمنية أصيلة',
        durationSeconds: 42,
        aspectRatio: '9:16',
        audience: 'public',
        status: 'draft',
        idempotencyKey: idemKey,
      })
      .expect(201);
    const reelId = draft.body.data.id as string;
    expect(draft.body.data.status).toBe('draft');
    expect(draft.body.data.hashtags).toEqual(['صنعاء', 'اليمن']);

    // Duplicate publish with same idempotencyKey returns the exact same Reel without duplicating
    const dup = await request(app.getHttpServer())
      .post('/api/v1/reels')
      .set('Authorization', `Bearer ${creator.token}`)
      .send({
        videoMediaId,
        caption: 'جولة صباحية في صنعاء القديمة',
        durationSeconds: 42,
        audience: 'public',
        status: 'draft',
        idempotencyKey: idemKey,
      })
      .expect(201);
    expect(dup.body.data.id).toBe(reelId);

    // Other users cannot view a draft Reel
    await request(app.getHttpServer())
      .get(`/api/v1/reels/${reelId}`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(404);

    // Promote Draft -> Published
    const published = await request(app.getHttpServer())
      .patch(`/api/v1/reels/${reelId}`)
      .set('Authorization', `Bearer ${creator.token}`)
      .send({ status: 'published' })
      .expect(200);
    expect(published.body.data.status).toBe('published');

    // HTTP Range 206 Partial Content streaming works for authorized viewer
    const rangeRes = await request(app.getHttpServer())
      .get(`/api/v1/media/${videoMediaId}`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .set('Range', 'bytes=0-63')
      .expect(206);
    expect(rangeRes.headers['accept-ranges']).toBe('bytes');
    expect(rangeRes.headers['content-range']).toMatch(/^bytes 0-63\/\d+$/);

    // Interactions: Like (toggle prevents duplicates), Save, Share, View + Replay, Nested Comments
    const like1 = await request(app.getHttpServer())
      .post(`/api/v1/reels/${reelId}/like`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);
    expect(like1.body.data.liked).toBe(true);
    expect(like1.body.data.likesCount).toBe(1);

    const save1 = await request(app.getHttpServer())
      .post(`/api/v1/reels/${reelId}/save`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);
    expect(save1.body.data.saved).toBe(true);
    expect(save1.body.data.savesCount).toBe(1);

    const share1 = await request(app.getHttpServer())
      .post(`/api/v1/reels/${reelId}/share`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ crossPostToFeed: true, caption: 'فيديو جميل جدًا!' })
      .expect(200);
    expect(share1.body.data.sharesCount).toBe(1);
    expect(share1.body.data.sharedPostId).toBeTruthy();

    const view1 = await request(app.getHttpServer())
      .post(`/api/v1/reels/${reelId}/view`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ watchSeconds: 42, completed: true, isReplay: false })
      .expect(200);
    expect(view1.body.data.viewsCount).toBe(1);

    const replay1 = await request(app.getHttpServer())
      .post(`/api/v1/reels/${reelId}/view`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ watchSeconds: 42, completed: true, isReplay: true })
      .expect(200);
    expect(replay1.body.data.viewsCount).toBe(1); // unique view preserved
    expect(replay1.body.data.replaysCount).toBe(1);

    const c1 = await request(app.getHttpServer())
      .post(`/api/v1/reels/${reelId}/comments`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ commentText: 'تصوير مبدع جدًا!' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/reels/${reelId}/comments`)
      .set('Authorization', `Bearer ${creator.token}`)
      .send({ commentText: 'شكرًا لك!', parentCommentId: c1.body.data.id })
      .expect(201);

    const comments = await request(app.getHttpServer())
      .get(`/api/v1/reels/${reelId}/comments`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);
    expect(comments.body.data.length).toBe(1);
    expect(comments.body.data[0].replies.length).toBe(1);

    // Saved feed & creator profile reels include this Reel
    const savedFeed = await request(app.getHttpServer())
      .get('/api/v1/reels/feed?savedOnly=true')
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);
    expect(savedFeed.body.data.some((r: { id: string }) => r.id === reelId)).toBe(true);

    const creatorProfileReels = await request(app.getHttpServer())
      .get(`/api/v1/profiles/${creator.username}/reels`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);
    expect(creatorProfileReels.body.data.length).toBe(1);
  });

  test('3. Privacy, ReBAC, Unauthorized Deletion Guard, Reporting & Bilateral Block Protection', async () => {
    const owner = await createUser('reel_priv_own', 'ياسين المخلافي', 'reel_priv_own@yamna.ye');
    const stranger = await createUser('reel_stranger', 'ماجد العمري', 'reel_stranger@yamna.ye');

    const up = await request(app.getHttpServer())
      .post('/api/v1/media/upload')
      .set('Authorization', `Bearer ${owner.token}`)
      .field('durationSeconds', '15')
      .attach('file', buildSyntheticMp4(15), { filename: 'friends_only.mp4', contentType: 'video/mp4' })
      .expect(201);
    const mediaId = up.body.data.id as string;

    const friendsReel = await request(app.getHttpServer())
      .post('/api/v1/reels')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        videoMediaId: mediaId,
        caption: 'ريلز خاص للأصدقاء فقط',
        durationSeconds: 15,
        audience: 'friends',
        status: 'published',
      })
      .expect(201);
    const reelId = friendsReel.body.data.id as string;

    // Stranger CANNOT see friends-only Reel OR download its video binary
    await request(app.getHttpServer())
      .get(`/api/v1/reels/${reelId}`)
      .set('Authorization', `Bearer ${stranger.token}`)
      .expect(404);
    await request(app.getHttpServer())
      .get(`/api/v1/media/${mediaId}`)
      .set('Authorization', `Bearer ${stranger.token}`)
      .expect(404);

    // Stranger CANNOT delete owner's Reel
    await request(app.getHttpServer())
      .delete(`/api/v1/reels/${reelId}`)
      .set('Authorization', `Bearer ${stranger.token}`)
      .expect(403);

    // Make them friends -> now stranger CAN view, stream & report
    const fr = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${stranger.token}`)
      .send({ targetUserId: owner.id })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${fr.body.data.requestId}/accept`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    await request(app.getHttpServer())
      .get(`/api/v1/reels/${reelId}`)
      .set('Authorization', `Bearer ${stranger.token}`)
      .expect(200);

    const rep = await request(app.getHttpServer())
      .post(`/api/v1/reels/${reelId}/report`)
      .set('Authorization', `Bearer ${stranger.token}`)
      .send({ reasonCode: 'spam', details: 'اختبار الإبلاغ الأمني' })
      .expect(201);
    expect(rep.body.data.reported).toBe(true);

    // Bilateral block immediately revokes Reel & video binary access
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${stranger.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(201);

    await request(app.getHttpServer())
      .get(`/api/v1/reels/${reelId}`)
      .set('Authorization', `Bearer ${stranger.token}`)
      .expect(404);
    await request(app.getHttpServer())
      .get(`/api/v1/media/${mediaId}`)
      .set('Authorization', `Bearer ${stranger.token}`)
      .expect(404);
  });

  test('4. Facebook-Grade Reels: 6 reactions switching, comment likes, Following-only feed & audio track filter', async () => {
    const creator = await createUser('reel_fb_creator', 'سالم اليافعي', 'reel_fb_c@yamna.ye');
    const fan = await createUser('reel_fb_fan', 'أروى الحضرمية', 'reel_fb_f@yamna.ye');

    const up = await request(app.getHttpServer())
      .post('/api/v1/media/upload')
      .set('Authorization', `Bearer ${creator.token}`)
      .field('durationSeconds', '18')
      .attach('file', buildSyntheticMp4(18), { filename: 'hadramout.mp4', contentType: 'video/mp4' })
      .expect(201);

    const created = await request(app.getHttpServer())
      .post('/api/v1/reels')
      .set('Authorization', `Bearer ${creator.token}`)
      .send({
        videoMediaId: up.body.data.id,
        caption: 'جولة في شبام حضرموت',
        hashtags: ['حضرموت'],
        audioTitle: 'ألحان حضرمية أصيلة',
        durationSeconds: 18,
        audience: 'public',
        status: 'published',
      })
      .expect(201);
    const reelId = created.body.data.id as string;

    // Following-only feed is empty before following, populated after following
    const beforeFollow = await request(app.getHttpServer())
      .get('/api/v1/reels/feed?followingOnly=true')
      .set('Authorization', `Bearer ${fan.token}`)
      .expect(200);
    expect(beforeFollow.body.data.some((r: { id: string }) => r.id === reelId)).toBe(false);

    await request(app.getHttpServer())
      .post(`/api/v1/follows/${creator.id}`)
      .set('Authorization', `Bearer ${fan.token}`)
      .expect(201);

    const afterFollow = await request(app.getHttpServer())
      .get('/api/v1/reels/feed?followingOnly=true')
      .set('Authorization', `Bearer ${fan.token}`)
      .expect(200);
    expect(afterFollow.body.data.some((r: { id: string }) => r.id === reelId)).toBe(true);

    // Audio filter returns matching Reel
    const byAudio = await request(app.getHttpServer())
      .get(`/api/v1/reels/feed?audio=${encodeURIComponent('ألحان حضرمية أصيلة')}`)
      .set('Authorization', `Bearer ${fan.token}`)
      .expect(200);
    expect(byAudio.body.data.some((r: { id: string }) => r.id === reelId)).toBe(true);

    // 6-reaction switching (like -> love -> toggle off love)
    const r1 = await request(app.getHttpServer())
      .post(`/api/v1/reels/${reelId}/like`)
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ reactionType: 'like' })
      .expect(200);
    expect(r1.body.data).toMatchObject({ liked: true, reactionType: 'like', likesCount: 1 });

    const r2 = await request(app.getHttpServer())
      .post(`/api/v1/reels/${reelId}/like`)
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ reactionType: 'love' })
      .expect(200);
    expect(r2.body.data).toMatchObject({ liked: true, reactionType: 'love', likesCount: 1 });

    // Comment & Comment Like toggle
    const cRes = await request(app.getHttpServer())
      .post(`/api/v1/reels/${reelId}/comments`)
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ commentText: 'منظر خلاب تبارك الله!' })
      .expect(201);
    const commentId = cRes.body.data.id as string;

    const cl1 = await request(app.getHttpServer())
      .post(`/api/v1/reels/comments/${commentId}/like`)
      .set('Authorization', `Bearer ${creator.token}`)
      .expect(200);
    expect(cl1.body.data).toMatchObject({ liked: true, likesCount: 1 });

    // Sharing Reel to Home Feed attaches the FULL playable video via post_media!
    const sharedRes = await request(app.getHttpServer())
      .post(`/api/v1/reels/${reelId}/share`)
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ crossPostToFeed: true, caption: 'فيديو رائع يستحق المشاركة بالكامل!' })
      .expect(200);
    expect(sharedRes.body.data.sharedPostId).toBeTruthy();
    expect(sharedRes.body.data.videoMediaId).toBe(up.body.data.id);

    const feedRes = await request(app.getHttpServer())
      .get('/api/v1/feed')
      .set('Authorization', `Bearer ${fan.token}`)
      .expect(200);
    const sharedPost = feedRes.body.data.find((p: { id: string }) => p.id === sharedRes.body.data.sharedPostId);
    expect(sharedPost).toBeDefined();
    expect(sharedPost.postType).toBe('media');
    expect(sharedPost.media.length).toBe(1);
    expect(sharedPost.media[0].id).toBe(up.body.data.id);
    expect(sharedPost.media[0].mediaType).toBe('video');

    // Verify viewer can stream the shared Reel video from the shared Feed post
    await request(app.getHttpServer())
      .get(`/api/v1/media/${sharedPost.media[0].id}`)
      .set('Authorization', `Bearer ${fan.token}`)
      .set('Range', 'bytes=0-63')
      .expect(206);
  });

  test('5. Facebook-grade Reels comments: 6-reaction switching, reactionBreakdown & author-only inline edit (PATCH)', async () => {
    const creator = await createUser('reel_cmt_cr', 'مبدع ريلز', 'reel_cmt_cr@yamna.ye');
    const fan = await createUser('reel_cmt_fn', 'مشاهد ريلز', 'reel_cmt_fn@yamna.ye');

    const up = await request(app.getHttpServer())
      .post('/api/v1/media/upload')
      .set('Authorization', `Bearer ${creator.token}`)
      .field('durationSeconds', '18')
      .attach('file', buildSyntheticMp4(18), { filename: 'fb_comments_reel.mp4', contentType: 'video/mp4' })
      .expect(201);

    const reelRes = await request(app.getHttpServer())
      .post('/api/v1/reels')
      .set('Authorization', `Bearer ${creator.token}`)
      .send({
        videoMediaId: up.body.data.id,
        caption: 'اختبار تعليقات الريلز الشبيهة بفيسبوك',
        durationSeconds: 18,
        audience: 'public',
        status: 'published',
      })
      .expect(201);
    const reelId = reelRes.body.data.id as string;

    const c1 = await request(app.getHttpServer())
      .post(`/api/v1/reels/${reelId}/comments`)
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ commentText: 'تعليق أولي على الريلز' })
      .expect(201);
    const cid = c1.body.data.id as string;
    expect(c1.body.data.isEdited).toBe(false);
    expect(c1.body.data.canEdit).toBe(true);

    // Non-author (even Reel creator) CANNOT edit fan's comment
    await request(app.getHttpServer())
      .patch(`/api/v1/reels/comments/${cid}`)
      .set('Authorization', `Bearer ${creator.token}`)
      .send({ commentText: 'تعديل غير مصرح به' })
      .expect(403);

    // Author CAN edit own comment -> isEdited = true!
    const edited = await request(app.getHttpServer())
      .patch(`/api/v1/reels/comments/${cid}`)
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ commentText: 'تعليق محدّث ورائع على الريلز!' })
      .expect(200);
    expect(edited.body.data.commentText).toBe('تعليق محدّث ورائع على الريلز!');
    expect(edited.body.data.isEdited).toBe(true);

    // 6-reaction support: creator reacts 'love', then switches to 'haha'; fan reacts 'love'
    const rx1 = await request(app.getHttpServer())
      .post(`/api/v1/reels/comments/${cid}/like`)
      .set('Authorization', `Bearer ${creator.token}`)
      .send({ reactionType: 'love' })
      .expect(200);
    expect(rx1.body.data).toMatchObject({ liked: true, viewerReaction: 'love', likesCount: 1 });

    const rx2 = await request(app.getHttpServer())
      .post(`/api/v1/reels/comments/${cid}/like`)
      .set('Authorization', `Bearer ${creator.token}`)
      .send({ reactionType: 'haha' })
      .expect(200);
    expect(rx2.body.data).toMatchObject({ liked: true, viewerReaction: 'haha', likesCount: 1 });

    await request(app.getHttpServer())
      .post(`/api/v1/reels/comments/${cid}/like`)
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ reactionType: 'love' })
      .expect(200);

    const listRes = await request(app.getHttpServer())
      .get(`/api/v1/reels/${reelId}/comments`)
      .set('Authorization', `Bearer ${creator.token}`)
      .expect(200);
    expect(listRes.body.data).toHaveLength(1);
    expect(listRes.body.data[0].isEdited).toBe(true);
    expect(listRes.body.data[0].canEdit).toBe(false);
    expect(listRes.body.data[0].likesCount).toBe(2);
    expect(listRes.body.data[0].viewerReaction).toBe('haha');
    expect(listRes.body.data[0].reactionBreakdown.haha).toBe(1);
    expect(listRes.body.data[0].reactionBreakdown.love).toBe(1);
  });
});
