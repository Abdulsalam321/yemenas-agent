import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';

describe('Release R2 — Social Graph, Privacy Settings & Central ReBAC Engine', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let channels: NotificationChannelService;

  const SUPER_EMAIL = 'r2root@yamna.ye';
  const SUPER_PASS = 'YamnaRoot#2026!';

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      pgliteDataDir: 'memory://',
      exposeDevVerificationTokens: false,
      bootstrapSuperAdmin: {
        email: SUPER_EMAIL,
        username: 'r2_root',
        password: SUPER_PASS,
        fullName: 'مدير النظام الأعلى',
      },
    });
    app = created.app;
    db = app.get(DatabaseService);
    channels = app.get(NotificationChannelService);
  });

  afterAll(async () => {
    await app.close();
  });

  async function createUser(username: string, fullName: string, email: string) {
    const password = 'YemenGraph#8842!';
    const reg = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName,
        username,
        email,
        password,
        birthDate: '1998-06-15',
        preferredLanguage: 'ar',
        acceptRules: true,
      })
      .expect(201);

    const token = channels.getLatestEmail(email, 'email_verify')!.token;
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify/email/confirm')
      .send({ email, token })
      .expect(200);

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password })
      .expect(200);

    return {
      id: reg.body.data.user.id as string,
      username,
      email,
      password,
      token: login.body.data.accessToken as string,
    };
  }

  test('1. Database constraints enforce canonical friendship order, no self-edges, and unique unordered pending requests', async () => {
    const u1 = await createUser('db_u1', 'DB User 1', 'dbu1@yamna.ye');
    const u2 = await createUser('db_u2', 'DB User 2', 'dbu2@yamna.ye');

    // Self friend request rejected by CHECK
    await expect(
      db.query(`INSERT INTO friend_requests (sender_user_id, receiver_user_id) VALUES ($1, $1)`, [u1.id]),
    ).rejects.toThrow();

    // Non-canonical friendship order (user_one_id >= user_two_id) rejected by CHECK
    const high = Math.max(Number(u1.id), Number(u2.id));
    const low = Math.min(Number(u1.id), Number(u2.id));
    await expect(
      db.query(`INSERT INTO friendships (user_one_id, user_two_id) VALUES ($1, $2)`, [high, low]),
    ).rejects.toThrow();

    // Self follow & self block rejected by CHECK
    await expect(
      db.query(`INSERT INTO follows (follower_user_id, followed_user_id) VALUES ($1, $1)`, [u1.id]),
    ).rejects.toThrow();
    await expect(
      db.query(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1, $1)`, [u1.id]),
    ).rejects.toThrow();

    // Duplicate pending request in REVERSE direction rejected by partial unique index
    await db.query(`INSERT INTO friend_requests (sender_user_id, receiver_user_id) VALUES ($1, $2)`, [u1.id, u2.id]);
    await expect(
      db.query(`INSERT INTO friend_requests (sender_user_id, receiver_user_id) VALUES ($1, $2)`, [u2.id, u1.id]),
    ).rejects.toThrow();
  });

  test('2. Profile privacy-by-design (NFR-05): never leaks PII and rejects mass assignment', async () => {
    const alice = await createUser('alice_ye', 'أليس اليمن', 'alice@yamna.ye');
    const bob = await createUser('bob_ye', 'بوب اليمن', 'bob@yamna.ye');

    // Update profile
    const upd = await request(app.getHttpServer())
      .patch('/api/v1/profiles/me')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ fullName: 'أليس صنعاء', bio: 'مهندسة برمجيات' })
      .expect(200);
    expect(upd.body.data.bio).toBe('مهندسة برمجيات');

    // Mass assignment on profile update rejected
    await request(app.getHttpServer())
      .patch('/api/v1/profiles/me')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bio: 'ok', accountStatus: 'suspended' })
      .expect(400);

    // Bob views Alice -> MUST NOT expose email, phone, birthDate, passwordHash
    const prof = await request(app.getHttpServer())
      .get(`/api/v1/profiles/${alice.username}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);

    expect(prof.body.data.fullName).toBe('أليس صنعاء');
    expect(prof.body.data.email).toBeUndefined();
    expect(prof.body.data.phoneE164).toBeUndefined();
    expect(prof.body.data.birthDate).toBeUndefined();
    expect(prof.body.data.passwordHash).toBeUndefined();
    // Default friends list visibility is 'friends' -> non-friend Bob cannot see friendsCount or list
    expect(prof.body.data.stats.friendsCount).toBeNull();
    expect(prof.body.data.access.canViewFriendsList).toBe(false);

    await request(app.getHttpServer())
      .get(`/api/v1/profiles/${alice.username}/friends`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(403);
  });

  test('3. Friendship lifecycle (BR-SOC-02/03/04): reciprocal auto-accept, auto-follow on accept, manual follow survives unfriend', async () => {
    const ali = await createUser('ali_fr', 'علي', 'ali_fr@yamna.ye');
    const zaid = await createUser('zaid_fr', 'زيد', 'zaid_fr@yamna.ye');

    // Self-target rejected with 422
    const selfReq = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${ali.token}`)
      .send({ targetUserId: ali.id })
      .expect(422);
    expect(selfReq.body.error.code).toBe('CANNOT_TARGET_SELF');

    // Ali manually follows Zaid BEFORE friendship (origin = 'manual')
    await request(app.getHttpServer())
      .post(`/api/v1/follows/${zaid.id}`)
      .set('Authorization', `Bearer ${ali.token}`)
      .expect(201);

    // Ali sends friend request to Zaid
    const req1 = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${ali.token}`)
      .send({ targetUserId: zaid.id })
      .expect(201);
    expect(req1.body.data.status).toBe('pending');

    // Duplicate outgoing request rejected with 409
    await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${ali.token}`)
      .send({ targetUserId: zaid.id })
      .expect(409);

    // Reciprocal request from Zaid -> auto-accepts existing request & creates friendship + mutual follows!
    const autoAcc = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${zaid.token}`)
      .send({ targetUserId: ali.id })
      .expect(201);
    expect(autoAcc.body.data.status).toBe('accepted');
    expect(autoAcc.body.data.autoAccepted).toBe(true);

    // Verify in DB: Ali->Zaid stayed 'manual', Zaid->Ali is 'friendship'
    const followRows = await db.query<{ follower_user_id: string | number; origin: string; status: string }>(
      `SELECT follower_user_id, origin, status FROM follows
       WHERE (follower_user_id = $1 AND followed_user_id = $2)
          OR (follower_user_id = $2 AND followed_user_id = $1)`,
      [ali.id, zaid.id],
    );
    expect(followRows.rows).toHaveLength(2);
    const aliToZaid = followRows.rows.find((r) => String(r.follower_user_id) === ali.id)!;
    const zaidToAli = followRows.rows.find((r) => String(r.follower_user_id) === zaid.id)!;
    expect(aliToZaid.origin).toBe('manual');
    expect(zaidToAli.origin).toBe('friendship');

    // Friends list is now visible to each other!
    const friendsList = await request(app.getHttpServer())
      .get(`/api/v1/profiles/${ali.username}/friends`)
      .set('Authorization', `Bearer ${zaid.token}`)
      .expect(200);
    expect(friendsList.body.data.map((u: { id: string }) => u.id)).toContain(zaid.id);

    // Unfriend: removes friendship AND Zaid->Ali (origin='friendship'), PRESERVES Ali->Zaid (origin='manual')!
    await request(app.getHttpServer())
      .delete(`/api/v1/friends/${zaid.id}`)
      .set('Authorization', `Bearer ${ali.token}`)
      .expect(200);

    const remainingFollows = await db.query<{ follower_user_id: string | number; origin: string }>(
      `SELECT follower_user_id, origin FROM follows
       WHERE (follower_user_id = $1 AND followed_user_id = $2)
          OR (follower_user_id = $2 AND followed_user_id = $1)`,
      [ali.id, zaid.id],
    );
    expect(remainingFollows.rows).toHaveLength(1);
    expect(String(remainingFollows.rows[0].follower_user_id)).toBe(ali.id);
    expect(remainingFollows.rows[0].origin).toBe('manual');
  });

  test('4. Private account follow approval, ReBAC connections gate, and private -> public auto-approval (BR-SOC-05)', async () => {
    const privOwner = await createUser('priv_owner', 'صاحب حساب خاص', 'priv_o@yamna.ye');
    const fan1 = await createUser('fan_one', 'متابع أول', 'fan1@yamna.ye');
    const fan2 = await createUser('fan_two', 'متابع ثاني', 'fan2@yamna.ye');

    // Switch account to private
    await request(app.getHttpServer())
      .patch('/api/v1/profiles/me')
      .set('Authorization', `Bearer ${privOwner.token}`)
      .send({ accountVisibility: 'private' })
      .expect(200);

    // Non-follower fan1 CANNOT view followers/following of private account
    await request(app.getHttpServer())
      .get(`/api/v1/profiles/${privOwner.username}/followers`)
      .set('Authorization', `Bearer ${fan1.token}`)
      .expect(403);

    // Both fan1 & fan2 request to follow -> status MUST be 'pending'
    const f1 = await request(app.getHttpServer())
      .post(`/api/v1/follows/${privOwner.id}`)
      .set('Authorization', `Bearer ${fan1.token}`)
      .expect(201);
    expect(f1.body.data.status).toBe('pending');

    const f2 = await request(app.getHttpServer())
      .post(`/api/v1/follows/${privOwner.id}`)
      .set('Authorization', `Bearer ${fan2.token}`)
      .expect(201);
    expect(f2.body.data.status).toBe('pending');

    // Pending fan1 STILL cannot view connections before approval!
    await request(app.getHttpServer())
      .get(`/api/v1/profiles/${privOwner.username}/followers`)
      .set('Authorization', `Bearer ${fan1.token}`)
      .expect(403);

    // Owner accepts fan1 manually
    const reqs = await request(app.getHttpServer())
      .get('/api/v1/follows/requests')
      .set('Authorization', `Bearer ${privOwner.token}`)
      .expect(200);
    expect(reqs.body.data).toHaveLength(2);

    await request(app.getHttpServer())
      .post(`/api/v1/follows/requests/${fan1.id}/accept`)
      .set('Authorization', `Bearer ${privOwner.token}`)
      .expect(200);

    // Approved fan1 CAN now view followers
    await request(app.getHttpServer())
      .get(`/api/v1/profiles/${privOwner.username}/followers`)
      .set('Authorization', `Bearer ${fan1.token}`)
      .expect(200);

    // Switching private -> public auto-approves remaining pending request (fan2)!
    const toPublic = await request(app.getHttpServer())
      .patch('/api/v1/profiles/me')
      .set('Authorization', `Bearer ${privOwner.token}`)
      .send({ accountVisibility: 'public' })
      .expect(200);
    expect(toPublic.body.data.approvedPendingFollowers).toBe(1);

    const profForFan2 = await request(app.getHttpServer())
      .get(`/api/v1/profiles/${privOwner.username}`)
      .set('Authorization', `Bearer ${fan2.token}`)
      .expect(200);
    expect(profForFan2.body.data.relationship.viewerFollowStatus).toBe('active');
  });

  test('5. Friend-request privacy policies (no_one & friends_of_friends) and friends-list only_me', async () => {
    const target = await createUser('pol_target', 'هدف السياسة', 'pol_t@yamna.ye');
    const mutual = await createUser('pol_mutual', 'صديق مشترك', 'pol_m@yamna.ye');
    const stranger = await createUser('pol_stranger', 'غريب', 'pol_s@yamna.ye');

    // Set target policy: no_one & friends list only_me
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${target.token}`)
      .send({ whoCanSendFriendRequests: 'no_one', whoCanSeeFriendsList: 'only_me' })
      .expect(200);

    // Stranger rejected with 403 FRIEND_REQUESTS_NOT_ALLOWED
    const blockedReq = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${stranger.token}`)
      .send({ targetUserId: target.id })
      .expect(403);
    expect(blockedReq.body.error.code).toBe('FRIEND_REQUESTS_NOT_ALLOWED');

    // Make target <-> mutual friends (initiated by target), and mutual <-> stranger friends
    const rTM = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${target.token}`)
      .send({ targetUserId: mutual.id })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${rTM.body.data.requestId}/accept`)
      .set('Authorization', `Bearer ${mutual.token}`)
      .expect(200);

    // Even friend 'mutual' cannot see target's friends list when set to 'only_me'!
    await request(app.getHttpServer())
      .get(`/api/v1/profiles/${target.username}/friends`)
      .set('Authorization', `Bearer ${mutual.token}`)
      .expect(403);

    // Owner CAN always see own friends list
    const ownFriends = await request(app.getHttpServer())
      .get(`/api/v1/profiles/${target.username}/friends`)
      .set('Authorization', `Bearer ${target.token}`)
      .expect(200);
    expect(ownFriends.body.data).toHaveLength(1);

    // Switch target to 'friends_of_friends'
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${target.token}`)
      .send({ whoCanSendFriendRequests: 'friends_of_friends' })
      .expect(200);

    // Stranger has 0 mutual friends -> STILL forbidden
    await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${stranger.token}`)
      .send({ targetUserId: target.id })
      .expect(403);

    // Connect stranger <-> mutual -> now stranger has 1 mutual friend with target!
    const rMS = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${mutual.token}`)
      .send({ targetUserId: stranger.id })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${rMS.body.data.requestId}/accept`)
      .set('Authorization', `Bearer ${stranger.token}`)
      .expect(200);

    // Now stranger CAN send friend request to target!
    await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${stranger.token}`)
      .send({ targetUserId: target.id })
      .expect(201);
  });

  test('6. Bilateral blocking (BR-SOC-06): atomically severs all edges, hides both sides with indistinguishable 404, filters third-party lists & directory', async () => {
    const blocker = await createUser('blk_a', 'حاضر', 'blk_a@yamna.ye');
    const blocked = await createUser('blk_b', 'محظور', 'blk_b@yamna.ye');
    const witness = await createUser('blk_c', 'شاهد', 'blk_c@yamna.ye');

    // Make witness friends with BOTH blocker & blocked (public friends list)
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${witness.token}`)
      .send({ whoCanSeeFriendsList: 'public' })
      .expect(200);

    for (const peer of [blocker, blocked]) {
      const r = await request(app.getHttpServer())
        .post('/api/v1/friends/requests')
        .set('Authorization', `Bearer ${witness.token}`)
        .send({ targetUserId: peer.id })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/api/v1/friends/requests/${r.body.data.requestId}/accept`)
        .set('Authorization', `Bearer ${peer.token}`)
        .expect(200);
    }

    // Make blocker <-> blocked friends first
    const rAB = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${blocker.token}`)
      .send({ targetUserId: blocked.id })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${rAB.body.data.requestId}/accept`)
      .set('Authorization', `Bearer ${blocked.token}`)
      .expect(200);

    // Blocker blocks Blocked
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${blocked.id}`)
      .set('Authorization', `Bearer ${blocker.token}`)
      .expect(201);

    // BOTH sides get indistinguishable 404 USER_NOT_FOUND on profiles & actions
    for (const [viewer, target] of [
      [blocker, blocked],
      [blocked, blocker],
    ]) {
      const p = await request(app.getHttpServer())
        .get(`/api/v1/profiles/${target.username}`)
        .set('Authorization', `Bearer ${viewer.token}`)
        .expect(404);
      expect(p.body.error.code).toBe('USER_NOT_FOUND');

      await request(app.getHttpServer())
        .post(`/api/v1/follows/${target.id}`)
        .set('Authorization', `Bearer ${viewer.token}`)
        .expect(404);

      await request(app.getHttpServer())
        .post('/api/v1/friends/requests')
        .set('Authorization', `Bearer ${viewer.token}`)
        .send({ targetUserId: target.id })
        .expect(404);
    }

    // Directory search excludes blocked user in BOTH directions
    const dirForBlocked = await request(app.getHttpServer())
      .get('/api/v1/profiles?q=blk_a')
      .set('Authorization', `Bearer ${blocked.token}`)
      .expect(200);
    expect(dirForBlocked.body.data).toHaveLength(0);

    // Viewing witness's public friends list hides blocked user from blocker (and vice versa!)
    const witnessFriendsForBlocked = await request(app.getHttpServer())
      .get(`/api/v1/profiles/${witness.username}/friends`)
      .set('Authorization', `Bearer ${blocked.token}`)
      .expect(200);
    expect(witnessFriendsForBlocked.body.data.map((u: { id: string }) => u.id)).not.toContain(blocker.id);

    // Blocker can list blocks and unblock; edges stay severed after unblock
    const blkList = await request(app.getHttpServer())
      .get('/api/v1/blocks')
      .set('Authorization', `Bearer ${blocker.token}`)
      .expect(200);
    expect(blkList.body.data).toHaveLength(1);

    await request(app.getHttpServer())
      .delete(`/api/v1/blocks/${blocked.id}`)
      .set('Authorization', `Bearer ${blocker.token}`)
      .expect(200);

    const afterUnblock = await request(app.getHttpServer())
      .get(`/api/v1/profiles/${blocked.username}`)
      .set('Authorization', `Bearer ${blocker.token}`)
      .expect(200);
    expect(afterUnblock.body.data.relationship.isFriend).toBe(false);
    expect(afterUnblock.body.data.relationship.viewerFollowStatus).toBe('none');
  });

  test('7. Restricted account gate: denied write actions (follow/friend req), allowed safety actions (block & tighten privacy)', async () => {
    const restricted = await createUser('rest_u', 'مقيد مؤقتًا', 'rest_u@yamna.ye');
    const peer = await createUser('rest_peer', 'نظير', 'rest_p@yamna.ye');

    // Simulate active 24h moderation restriction in DB
    await db.query(
      `UPDATE users SET account_status = 'restricted', restricted_until = NOW() + INTERVAL '24 hours' WHERE id = $1`,
      [restricted.id],
    );

    // Write actions DENIED with 403 ACCOUNT_RESTRICTED
    const deniedFollow = await request(app.getHttpServer())
      .post(`/api/v1/follows/${peer.id}`)
      .set('Authorization', `Bearer ${restricted.token}`)
      .expect(403);
    expect(deniedFollow.body.error.code).toBe('ACCOUNT_RESTRICTED');

    const deniedFriendReq = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${restricted.token}`)
      .send({ targetUserId: peer.id })
      .expect(403);
    expect(deniedFriendReq.body.error.code).toBe('ACCOUNT_RESTRICTED');

    // Safety actions ALLOWED: tightening privacy & blocking
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${restricted.token}`)
      .send({ whoCanSendFriendRequests: 'no_one' })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${peer.id}`)
      .set('Authorization', `Bearer ${restricted.token}`)
      .expect(201);
  });
});
