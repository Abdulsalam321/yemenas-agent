import { INestApplication } from '@nestjs/common';
import {
  REALTIME_ENVELOPE_EVENT,
  REALTIME_EVENT_TYPES,
  REALTIME_NAMESPACE,
  RealtimeEventEnvelope,
} from '@yamna/shared';
import crypto from 'crypto';
import { AddressInfo } from 'net';
import { io as createIoClient, Socket as ClientSocket } from 'socket.io-client';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';
import { DomainEventBus } from '../modules/realtime/domain-event-bus.service';
import { PresenceRegistryService } from '../modules/realtime/presence-registry.service';

interface TestUser {
  id: string;
  username: string;
  email: string;
  password: string;
  token: string;
  refreshToken: string;
  sessionId: string;
}

function waitForConnect(socket: ClientSocket, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (socket.connected) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for socket connect'));
    }, timeoutMs);
    const onConnect = () => {
      cleanup();
      resolve();
    };
    const onError = (err: Error & { data?: unknown }) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('connect', onConnect);
      socket.off('connect_error', onError);
    };
    socket.once('connect', onConnect);
    socket.once('connect_error', onError);
  });
}

function waitForEnvelope(
  socket: ClientSocket,
  predicate: (env: RealtimeEventEnvelope<any, any>) => boolean,
  timeoutMs = 4000,
): Promise<RealtimeEventEnvelope<any, any>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(REALTIME_ENVELOPE_EVENT, onEvent);
      reject(new Error('Timed out waiting for realtime:event envelope'));
    }, timeoutMs);
    const onEvent = (env: RealtimeEventEnvelope<any, any>) => {
      if (predicate(env)) {
        clearTimeout(timer);
        socket.off(REALTIME_ENVELOPE_EVENT, onEvent);
        resolve(env);
      }
    };
    socket.on(REALTIME_ENVELOPE_EVENT, onEvent);
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Phase P3 — Social Real-Time Features (Rooms, Posts, Comments, Reactions, Reels, Groups, Feed & Presence)', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let channels: NotificationChannelService;
  let eventBus: DomainEventBus;
  let presence: PresenceRegistryService;
  let baseWsUrl: string;
  const openSockets: ClientSocket[] = [];

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      databaseDriver: 'pglite',
      pgliteDataDir: 'memory://',
      corsOrigin: 'http://localhost:3000',
      authVerificationMode: 'email_or_phone',
      exposeDevVerificationTokens: false,
    });
    app = created.app;
    db = app.get(DatabaseService);
    channels = app.get(NotificationChannelService);
    eventBus = app.get(DomainEventBus);
    presence = app.get(PresenceRegistryService);

    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address() as AddressInfo;
    baseWsUrl = `http://127.0.0.1:${addr.port}${REALTIME_NAMESPACE}`;
  });

  afterEach(() => {
    presence.setOfflineGraceMs(20_000);
    while (openSockets.length > 0) {
      const s = openSockets.pop();
      try {
        s?.removeAllListeners();
        s?.disconnect();
      } catch {
        // ignore
      }
    }
  });

  afterAll(async () => {
    for (const s of openSockets) {
      try {
        s.disconnect();
      } catch {
        // ignore
      }
    }
    await app.close();
  });

  async function registerAndLogin(usernamePrefix: string): Promise<TestUser> {
    const unique = `${usernamePrefix}_${crypto.randomBytes(3).toString('hex')}`;
    const email = `${unique}@test.yamna.ye`;
    const password = 'YamnaPassword#2026!';

    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        email,
        password,
        fullName: `User ${unique}`,
        username: unique,
        birthDate: '1995-05-15',
        acceptRules: true,
      })
      .expect(201);

    const ver = channels.getLatestEmail(email, 'email_verify');
    if (ver?.token) {
      await request(app.getHttpServer())
        .post('/api/v1/auth/verify/email/confirm')
        .send({ email, token: ver.token })
        .expect(200);
    }

    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password })
      .expect(200);

    const data = loginRes.body.data;
    return {
      id: String(data.user.id),
      username: unique,
      email,
      password,
      token: data.accessToken as string,
      refreshToken: data.refreshToken as string,
      sessionId: String(data.sessionId),
    };
  }

  async function makeFriends(u1: TestUser, u2: TestUser): Promise<void> {
    const reqRes = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ targetUserId: u2.id })
      .expect(201);
    const reqId = reqRes.body.data.requestId;
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${reqId}/accept`)
      .set('Authorization', `Bearer ${u2.token}`)
      .expect(200);
  }

  function connectSocket(token: string): ClientSocket {
    const sock = createIoClient(baseWsUrl, {
      transports: ['websocket'],
      auth: { token },
      reconnection: false,
      timeout: 3000,
    });
    openSockets.push(sock);
    return sock;
  }

  function emitAck(socket: ClientSocket, event: string, body: unknown): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout waiting for ack on ${event}`)), 3000);
      socket.emit(event, body, (response: any) => {
        clearTimeout(timer);
        resolve(response);
      });
    });
  }

  // ===========================================================================
  // TEST 1: Authenticated Room Subscription Authorization Matrix
  // ===========================================================================
  it('1. Room authorization: enforces server-side ReBAC for post/reel/group/mods rooms and private group posts', async () => {
    const author = await registerAndLogin('p3_u1');
    const friend = await registerAndLogin('p3_u2');
    const stranger = await registerAndLogin('p3_u3');

    await makeFriends(author, friend);

    // Create a friends-only personal post
    const postRes = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: 'Friends only secret post', audience: 'friends', mediaAssetIds: [] })
      .expect(201);
    const postId = postRes.body.data.id;

    // Create a private group (author is admin; friend is NOT a member of this private group!)
    const grpRes = await request(app.getHttpServer())
      .post('/api/v1/groups')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ name: 'Private VIP Group', privacyType: 'private', requirePostApproval: false })
      .expect(201);
    const groupId = grpRes.body.data.id;

    // Author posts inside private group
    const privGrpPost = await request(app.getHttpServer())
      .post(`/api/v1/groups/${groupId}/posts`)
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: 'Secret private group post', mediaAssetIds: [] })
      .expect(201);
    const privGrpPostId = privGrpPost.body.data.id;

    const friendSock = connectSocket(friend.token);
    const strangerSock = connectSocket(stranger.token);
    await Promise.all([waitForConnect(friendSock), waitForConnect(strangerSock)]);

    // A. Rejects personal room subscription attempts
    const denyUserRoom = await emitAck(friendSock, 'room:join', { room: `user:${author.id}` });
    expect(denyUserRoom.ok).toBe(false);
    expect(denyUserRoom.error?.code).toBe('REALTIME_ROOM_FORBIDDEN');

    const denySessionRoom = await emitAck(friendSock, 'room:join', { room: `session:${author.sessionId}` });
    expect(denySessionRoom.ok).toBe(false);
    expect(denySessionRoom.error?.code).toBe('REALTIME_ROOM_FORBIDDEN');

    // B. Post room ReBAC: friend CAN join friends-only personal post, stranger CANNOT
    const friendJoinPost = await emitAck(friendSock, 'room:join', { room: `post:${postId}` });
    expect(friendJoinPost.ok).toBe(true);
    expect(friendJoinPost.data?.joined).toBe(`post:${postId}`);

    const strangerJoinPost = await emitAck(strangerSock, 'room:join', { room: `post:${postId}` });
    expect(strangerJoinPost.ok).toBe(false);
    expect(strangerJoinPost.error?.code).toBe('POST_ROOM_FORBIDDEN');

    // C. Security invariant: even a mutual friend who is NOT a private group member CANNOT join its post room!
    const friendJoinPrivGroupPost = await emitAck(friendSock, 'room:join', { room: `post:${privGrpPostId}` });
    expect(friendJoinPrivGroupPost.ok).toBe(false);
    expect(friendJoinPrivGroupPost.error?.code).toBe('POST_ROOM_FORBIDDEN');

    // D. Private group room: non-member denied
    const strangerJoinGrp = await emitAck(strangerSock, 'room:join', { room: `group:${groupId}` });
    expect(strangerJoinGrp.ok).toBe(false);
    expect(strangerJoinGrp.error?.code).toBe('GROUP_PRIVATE_MEMBERS_ONLY');

    // E. Group mods room: non-moderator denied
    const friendJoinMods = await emitAck(friendSock, 'room:join', { room: `group:${groupId}:mods` });
    expect(friendJoinMods.ok).toBe(false);
    expect(friendJoinMods.error?.code).toBe('GROUP_MODS_ROOM_FORBIDDEN');

    // F. Clean room:leave (and cannot leave personal rooms)
    const leavePost = await emitAck(friendSock, 'room:leave', { room: `post:${postId}` });
    expect(leavePost.ok).toBe(true);
    expect(leavePost.data?.left).toBe(`post:${postId}`);

    const denyLeavePersonal = await emitAck(friendSock, 'room:leave', { room: `user:${friend.id}` });
    expect(denyLeavePersonal.ok).toBe(false);
    expect(denyLeavePersonal.error?.code).toBe('REALTIME_ROOM_FORBIDDEN');
  });

  // ===========================================================================
  // TEST 2: Post Lifecycle, Audience Tightening Eviction (Zero Leak!), & Rollback Safety
  // ===========================================================================
  it('2. Post events: post.updated, audience tightening evicts BEFORE post.updated (zero leak), post.deleted & rollback safety', async () => {
    const author = await registerAndLogin('p3_p1');
    const viewer = await registerAndLogin('p3_p2');

    const pRes = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: 'Initial public post', audience: 'public', mediaAssetIds: [] })
      .expect(201);
    const postId = pRes.body.data.id;

    const viewerSock = connectSocket(viewer.token);
    await waitForConnect(viewerSock);

    const joinRes = await emitAck(viewerSock, 'room:join', { room: `post:${postId}` });
    expect(joinRes.ok).toBe(true);

    // A. Edit post -> post.updated emitted to room
    const updatedPromise = waitForEnvelope(
      viewerSock,
      (env) => env.type === REALTIME_EVENT_TYPES.POST_UPDATED && env.entityId === postId,
    );

    await request(app.getHttpServer())
      .patch(`/api/v1/posts/${postId}`)
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: 'Edited body text for post' })
      .expect(200);

    const updatedEnv = await updatedPromise;
    expect(updatedEnv.payload.bodyText).toBe('Edited body text for post');
    expect(updatedEnv.payload.isEdited).toBe(true);

    // B. Tighten audience public -> only_me with secret body text:
    //    Viewer MUST be evicted with post.removed + cache.purge AND MUST NEVER receive the secret bodyText!
    let leakedSecretBody = false;
    viewerSock.on(REALTIME_ENVELOPE_EVENT, (env) => {
      if (env.type === REALTIME_EVENT_TYPES.POST_UPDATED && env.payload?.bodyText === 'TOP SECRET ONLY ME TEXT') {
        leakedSecretBody = true;
      }
    });

    const removedPromise = waitForEnvelope(
      viewerSock,
      (env) => env.type === REALTIME_EVENT_TYPES.POST_REMOVED && env.entityId === postId,
    );
    const purgePromise = waitForEnvelope(
      viewerSock,
      (env) => env.type === REALTIME_EVENT_TYPES.CACHE_PURGE && env.entityId === postId,
    );

    await request(app.getHttpServer())
      .patch(`/api/v1/posts/${postId}`)
      .set('Authorization', `Bearer ${author.token}`)
      .send({ bodyText: 'TOP SECRET ONLY ME TEXT', audience: 'only_me' })
      .expect(200);

    const [removedEnv, purgeEnv] = await Promise.all([removedPromise, purgePromise]);
    expect(removedEnv.payload.reason).toBe('AUDIENCE_RESTRICTED');
    expect(purgeEnv.payload.reason).toBe('AUDIENCE_RESTRICTED');

    await delay(120);
    expect(leakedSecretBody).toBe(false);

    // Viewer CANNOT re-join the tightened post room
    const rejoinDenied = await emitAck(viewerSock, 'room:join', { room: `post:${postId}` });
    expect(rejoinDenied.ok).toBe(false);
    expect(rejoinDenied.error?.code).toBe('POST_ROOM_FORBIDDEN');

    // C. Re-open audience, re-join, then author deletes post -> post.deleted emitted and viewer evicted
    await db.query(`UPDATE posts SET audience = 'public' WHERE id = $1`, [postId]);
    const rejoinOk = await emitAck(viewerSock, 'room:join', { room: `post:${postId}` });
    expect(rejoinOk.ok).toBe(true);

    const deletedPromise = waitForEnvelope(
      viewerSock,
      (env) => env.type === REALTIME_EVENT_TYPES.POST_DELETED && env.entityId === postId,
    );

    await request(app.getHttpServer())
      .delete(`/api/v1/posts/${postId}`)
      .set('Authorization', `Bearer ${author.token}`)
      .expect(200);

    const delEnv = await deletedPromise;
    expect(delEnv.payload.authorId).toBe(author.id);

    // D. Rollback safety: publishAfterCommit inside a rolled-back transaction produces ZERO events
    let phantomReceived = false;
    viewerSock.on(REALTIME_ENVELOPE_EVENT, (env) => {
      if (env.type === REALTIME_EVENT_TYPES.POST_UPDATED && env.payload?.bodyText === 'Phantom Rolled Back Text') {
        phantomReceived = true;
      }
    });

    await expect(
      db.transaction(async (tx) => {
        await eventBus.publishAfterCommit(
          tx,
          { rooms: [DomainEventBus.userRoom(viewer.id)] },
          {
            type: REALTIME_EVENT_TYPES.POST_UPDATED,
            entityId: postId,
            actorId: author.id,
            payload: { postId, authorId: author.id, bodyText: 'Phantom Rolled Back Text', audience: 'public', isEdited: true, updatedAt: new Date().toISOString() },
          },
        );
        throw new Error('Simulated Rollback Error');
      }),
    ).rejects.toThrow('Simulated Rollback Error');

    await delay(120);
    expect(phantomReceived).toBe(false);
  });

  // ===========================================================================
  // TEST 3: Comments, Bilateral-Block Per-Recipient Filtering & Live Block Eviction
  // ===========================================================================
  it('3. Comments & Bilateral Blocks: per-recipient filtering on shared rooms + live eviction when blocking active viewer', async () => {
    const postOwner = await registerAndLogin('p3_c1');
    const commenter = await registerAndLogin('p3_c2');
    const blockedViewer = await registerAndLogin('p3_c3');
    const friendlyViewer = await registerAndLogin('p3_c4');

    const postRes = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${postOwner.token}`)
      .send({ bodyText: 'Comment discussion post', audience: 'public', mediaAssetIds: [] })
      .expect(201);
    const postId = postRes.body.data.id;

    // commenter blocks blockedViewer (postOwner did NOT block blockedViewer, so both can sit in postOwner's room!)
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${blockedViewer.id}`)
      .set('Authorization', `Bearer ${commenter.token}`)
      .expect(201);

    const friendlySock = connectSocket(friendlyViewer.token);
    const blockedSock = connectSocket(blockedViewer.token);
    await Promise.all([waitForConnect(friendlySock), waitForConnect(blockedSock)]);

    await emitAck(friendlySock, 'room:join', { room: `post:${postId}` });
    await emitAck(blockedSock, 'room:join', { room: `post:${postId}` });

    let blockedReceivedComment = false;
    blockedSock.on(REALTIME_ENVELOPE_EVENT, (env) => {
      if (env.type === REALTIME_EVENT_TYPES.COMMENT_CREATED && env.actorId === commenter.id) {
        blockedReceivedComment = true;
      }
    });

    const friendlyPromise = waitForEnvelope(
      friendlySock,
      (env) => env.type === REALTIME_EVENT_TYPES.COMMENT_CREATED && env.actorId === commenter.id,
    );

    const commRes = await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${commenter.token}`)
      .send({ commentText: 'This is a test comment from commenter' })
      .expect(201);
    const commentId = commRes.body.data.id;

    const friendlyEnv = await friendlyPromise;
    expect(friendlyEnv.payload.commentText).toBe('This is a test comment from commenter');
    expect(friendlyEnv.payload.authorUsername).toBe(commenter.username);

    // Security invariant: blockedViewer in the same room MUST NOT receive commenter's event!
    await delay(120);
    expect(blockedReceivedComment).toBe(false);

    // Delete comment
    const delCommentPromise = waitForEnvelope(
      friendlySock,
      (env) => env.type === REALTIME_EVENT_TYPES.COMMENT_DELETED && env.entityId === commentId,
    );

    await request(app.getHttpServer())
      .delete(`/api/v1/comments/${commentId}`)
      .set('Authorization', `Bearer ${commenter.token}`)
      .expect(200);

    const delCommentEnv = await delCommentPromise;
    expect(delCommentEnv.payload.commentId).toBe(commentId);

    // Live block eviction: postOwner now blocks blockedViewer while blockedViewer is subscribed to postOwner's room!
    const evictedOnBlockPromise = waitForEnvelope(
      blockedSock,
      (env) => env.type === REALTIME_EVENT_TYPES.POST_REMOVED && env.entityId === postId && env.payload?.reason === 'BLOCKED',
    );

    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${blockedViewer.id}`)
      .set('Authorization', `Bearer ${postOwner.token}`)
      .expect(201);

    const evictedEnv = await evictedOnBlockPromise;
    expect(evictedEnv.payload.reason).toBe('BLOCKED');

    // blockedViewer can no longer join postOwner's post room (indistinguishable NOT_FOUND)
    const blockedRejoin = await emitAck(blockedSock, 'room:join', { room: `post:${postId}` });
    expect(blockedRejoin.ok).toBe(false);
    expect(blockedRejoin.error?.code).toBe('NOT_FOUND');
  });

  // ===========================================================================
  // TEST 4: Reaction Accuracy (Counts + Breakdown) & 300ms Burst Coalescing
  // ===========================================================================
  it('4. Reactions: accurate aggregate counts + breakdown, and 300ms coalescing preserves final aggregate', async () => {
    const postAuthor = await registerAndLogin('p3_r1');
    const reactor1 = await registerAndLogin('p3_r2');
    const reactor2 = await registerAndLogin('p3_r3');
    const observer = await registerAndLogin('p3_r4');

    const postRes = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${postAuthor.token}`)
      .send({ bodyText: 'Post for reactions test', audience: 'public', mediaAssetIds: [] })
      .expect(201);
    const postId = postRes.body.data.id;

    const obsSock = connectSocket(observer.token);
    await waitForConnect(obsSock);
    await emitAck(obsSock, 'room:join', { room: `post:${postId}` });

    // A. Single reaction: low-latency delivery with accurate breakdown
    const reactionPromise = waitForEnvelope(
      obsSock,
      (env) => env.type === REALTIME_EVENT_TYPES.REACTION_UPDATED && env.entityId === postId,
    );

    await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${reactor1.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'love' })
      .expect(200);

    const reactionEnv = await reactionPromise;
    expect(reactionEnv.payload.action).toBe('added');
    expect(reactionEnv.payload.reactionsCount).toBe(1);
    expect(reactionEnv.payload.reactionBreakdown?.love).toBe(1);

    // Wait for initial coalesce window to close cleanly before burst test
    await delay(360);

    // B. Burst coalescing: 4 rapid sequential mutations within <100ms -> coalesced into <=2 emissions with final count = 3
    const receivedBurst: RealtimeEventEnvelope<any, any>[] = [];
    obsSock.on(REALTIME_ENVELOPE_EVENT, (env) => {
      if (env.type === REALTIME_EVENT_TYPES.REACTION_UPDATED && env.entityId === postId) {
        receivedBurst.push(env);
      }
    });

    await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${reactor1.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'haha' })
      .expect(200);
    await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${postAuthor.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'like' })
      .expect(200);
    await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${reactor2.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'wow' })
      .expect(200);
    await request(app.getHttpServer())
      .put('/api/v1/reactions')
      .set('Authorization', `Bearer ${reactor1.token}`)
      .send({ targetType: 'post', targetId: postId, reactionType: 'love' })
      .expect(200);

    await delay(420);

    // 4 rapid mutations coalesced into at most 2 emissions (leading + trailing final aggregate)
    expect(receivedBurst.length).toBeGreaterThanOrEqual(1);
    expect(receivedBurst.length).toBeLessThanOrEqual(2);
    const finalEnv = receivedBurst[receivedBurst.length - 1];
    expect(finalEnv.payload.reactionsCount).toBe(3);
    expect(finalEnv.payload.reactionBreakdown?.love).toBe(1);
    expect(finalEnv.payload.reactionBreakdown?.like).toBe(1);
    expect(finalEnv.payload.reactionBreakdown?.wow).toBe(1);
  });

  // ===========================================================================
  // TEST 5: Groups Workflow + Immediate Eviction on Demotion, Leave & Ban
  // ===========================================================================
  it('5. Groups: pending mods-only delivery, approved broadcast, and immediate eviction on demotion, leave & ban', async () => {
    const admin = await registerAndLogin('p3_g1');
    const modMember = await registerAndLogin('p3_g2');
    const regularMember = await registerAndLogin('p3_g3');

    // Create private group requiring post approval
    const gRes = await request(app.getHttpServer())
      .post('/api/v1/groups')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Private Approval Group', privacyType: 'private', requirePostApproval: true })
      .expect(201);
    const groupId = gRes.body.data.id;

    // Both modMember and regularMember request to join and are approved by admin
    for (const u of [modMember, regularMember]) {
      await request(app.getHttpServer())
        .post(`/api/v1/groups/${groupId}/join`)
        .set('Authorization', `Bearer ${u.token}`)
        .expect(200);
      await request(app.getHttpServer())
        .post(`/api/v1/groups/${groupId}/requests/${u.id}/approve`)
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(200);
    }

    // Promote modMember to moderator
    await request(app.getHttpServer())
      .patch(`/api/v1/groups/${groupId}/members/${modMember.id}/role`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ memberRole: 'moderator' })
      .expect(200);

    const adminSock = connectSocket(admin.token);
    const modSock = connectSocket(modMember.token);
    const regSock = connectSocket(regularMember.token);
    await Promise.all([waitForConnect(adminSock), waitForConnect(modSock), waitForConnect(regSock)]);

    // Admin & mod join both group room and mods room; regularMember joins group room only
    expect((await emitAck(adminSock, 'room:join', { room: `group:${groupId}` })).ok).toBe(true);
    expect((await emitAck(adminSock, 'room:join', { room: `group:${groupId}:mods` })).ok).toBe(true);
    expect((await emitAck(modSock, 'room:join', { room: `group:${groupId}` })).ok).toBe(true);
    expect((await emitAck(modSock, 'room:join', { room: `group:${groupId}:mods` })).ok).toBe(true);
    expect((await emitAck(regSock, 'room:join', { room: `group:${groupId}` })).ok).toBe(true);

    // Regular member CANNOT join mods room
    const regDeniedMods = await emitAck(regSock, 'room:join', { room: `group:${groupId}:mods` });
    expect(regDeniedMods.ok).toBe(false);
    expect(regDeniedMods.error?.code).toBe('GROUP_MODS_ROOM_FORBIDDEN');

    let regReceivedPending = false;
    regSock.on(REALTIME_ENVELOPE_EVENT, (env) => {
      if (env.type === REALTIME_EVENT_TYPES.GROUP_POST_PENDING) {
        regReceivedPending = true;
      }
    });

    const pendingAdminPromise = waitForEnvelope(
      adminSock,
      (env) => env.type === REALTIME_EVENT_TYPES.GROUP_POST_PENDING && env.payload.groupId === groupId,
    );
    const pendingModPromise = waitForEnvelope(
      modSock,
      (env) => env.type === REALTIME_EVENT_TYPES.GROUP_POST_PENDING && env.payload.groupId === groupId,
    );

    // Regular member creates post -> pending approval (HTTP 201)
    const postRes = await request(app.getHttpServer())
      .post(`/api/v1/groups/${groupId}/posts`)
      .set('Authorization', `Bearer ${regularMember.token}`)
      .send({ bodyText: 'Post waiting for moderation approval', mediaAssetIds: [] })
      .expect(201);
    const pendingPostId = postRes.body.data.id;

    const [pAdmin, pMod] = await Promise.all([pendingAdminPromise, pendingModPromise]);
    expect(pAdmin.payload.postId).toBe(pendingPostId);
    expect(pMod.payload.postId).toBe(pendingPostId);

    await delay(100);
    expect(regReceivedPending).toBe(false);

    // Admin approves post -> emitted to group room
    const approvedPromise = waitForEnvelope(
      regSock,
      (env) => env.type === REALTIME_EVENT_TYPES.GROUP_POST_APPROVED && env.payload.postId === pendingPostId,
    );
    await request(app.getHttpServer())
      .post(`/api/v1/groups/${groupId}/posts/${pendingPostId}/approve`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);
    expect((await approvedPromise).payload.approverId).toBe(admin.id);

    // Demotion eviction: demote modMember -> member => evicted from group:{id}:mods immediately!
    const demotePurgePromise = waitForEnvelope(
      modSock,
      (env) => env.type === REALTIME_EVENT_TYPES.CACHE_PURGE && env.payload?.groupId === groupId && env.payload?.reason === 'MOD_ROLE_REVOKED',
    );
    await request(app.getHttpServer())
      .patch(`/api/v1/groups/${groupId}/members/${modMember.id}/role`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ memberRole: 'member' })
      .expect(200);
    await demotePurgePromise;

    let demotedModGotPending = false;
    modSock.on(REALTIME_ENVELOPE_EVENT, (env) => {
      if (env.type === REALTIME_EVENT_TYPES.GROUP_POST_PENDING) {
        demotedModGotPending = true;
      }
    });

    // Another pending post arrives -> demoted mod MUST NOT receive it!
    await request(app.getHttpServer())
      .post(`/api/v1/groups/${groupId}/posts`)
      .set('Authorization', `Bearer ${regularMember.token}`)
      .send({ bodyText: 'Second pending post after mod demotion', mediaAssetIds: [] })
      .expect(201);
    await delay(120);
    expect(demotedModGotPending).toBe(false);

    // Leave eviction: regularMember leaves private group -> evicted from group:{id} immediately!
    const leavePurgePromise = waitForEnvelope(
      regSock,
      (env) => env.type === REALTIME_EVENT_TYPES.CACHE_PURGE && env.payload?.groupId === groupId,
    );
    await request(app.getHttpServer())
      .post(`/api/v1/groups/${groupId}/leave`)
      .set('Authorization', `Bearer ${regularMember.token}`)
      .expect(200);
    await leavePurgePromise;

    let leftMemberGotPost = false;
    regSock.on(REALTIME_ENVELOPE_EVENT, (env) => {
      if (env.type === REALTIME_EVENT_TYPES.GROUP_POST_CREATED && env.payload?.groupId === groupId) {
        leftMemberGotPost = true;
      }
    });
    await request(app.getHttpServer())
      .post(`/api/v1/groups/${groupId}/posts`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ bodyText: 'Private post after member left', mediaAssetIds: [] })
      .expect(201);
    await delay(120);
    expect(leftMemberGotPost).toBe(false);
    expect((await emitAck(regSock, 'room:join', { room: `group:${groupId}` })).error?.code).toBe('GROUP_PRIVATE_MEMBERS_ONLY');

    // Ban eviction: mark modMember banned and dispatch eviction -> evicted & denied re-join with GROUP_MEMBER_BANNED
    await db.transaction(async (tx) => {
      await tx.query(
        `UPDATE group_memberships SET membership_status = 'banned' WHERE group_id = $1 AND user_id = $2`,
        [groupId, modMember.id],
      );
      await eventBus.evictRoomsAfterCommit(tx, {
        kind: 'group_member_revoked',
        groupId,
        userId: modMember.id,
        rooms: ['group', 'mods'],
        reason: 'GROUP_BANNED',
      });
    });
    const bannedJoin = await emitAck(modSock, 'room:join', { room: `group:${groupId}` });
    expect(bannedJoin.ok).toBe(false);
    expect(bannedJoin.error?.code).toBe('GROUP_MEMBER_BANNED');
  });

  // ===========================================================================
  // TEST 6: Feed Updates (Connected-Only, ReBAC Friends vs Followers, Block Excluded)
  // ===========================================================================
  it('6. Feed updates: feed.new_available reaches connected eligible friends only; excludes non-friend followers on friends-only posts & blocked users', async () => {
    const poster = await registerAndLogin('p3_f1');
    const friend = await registerAndLogin('p3_f2');
    const followerOnly = await registerAndLogin('p3_f3');
    const blockedFriend = await registerAndLogin('p3_f4');

    await makeFriends(poster, friend);
    await makeFriends(poster, blockedFriend);

    // followerOnly follows poster (not a friend!)
    await request(app.getHttpServer())
      .post(`/api/v1/follows/${poster.id}`)
      .set('Authorization', `Bearer ${followerOnly.token}`)
      .expect(201);

    // poster blocks blockedFriend
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${blockedFriend.id}`)
      .set('Authorization', `Bearer ${poster.token}`)
      .expect(201);

    const friendSock = connectSocket(friend.token);
    const followerSock = connectSocket(followerOnly.token);
    const blockedSock = connectSocket(blockedFriend.token);
    await Promise.all([
      waitForConnect(friendSock),
      waitForConnect(followerSock),
      waitForConnect(blockedSock),
    ]);

    let followerReceivedFriendsOnly = false;
    let blockedReceivedFeed = false;
    followerSock.on(REALTIME_ENVELOPE_EVENT, (env) => {
      if (env.type === REALTIME_EVENT_TYPES.FEED_NEW_AVAILABLE && env.actorId === poster.id) {
        followerReceivedFriendsOnly = true;
      }
    });
    blockedSock.on(REALTIME_ENVELOPE_EVENT, (env) => {
      if (env.type === REALTIME_EVENT_TYPES.FEED_NEW_AVAILABLE && env.actorId === poster.id) {
        blockedReceivedFeed = true;
      }
    });

    const friendFeedPromise = waitForEnvelope(
      friendSock,
      (env) => env.type === REALTIME_EVENT_TYPES.FEED_NEW_AVAILABLE && env.actorId === poster.id,
    );

    await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${poster.token}`)
      .send({ bodyText: 'Friends-only new post banner trigger', audience: 'friends', mediaAssetIds: [] })
      .expect(201);

    const feedEnv = await friendFeedPromise;
    expect(feedEnv.payload.authorUsername).toBe(poster.username);

    await delay(140);
    // Security invariants: non-friend follower and blocked user MUST NOT receive friends-only feed.new_available!
    expect(followerReceivedFriendsOnly).toBe(false);
    expect(blockedReceivedFeed).toBe(false);
  });

  // ===========================================================================
  // TEST 7: Privacy-First Presence (Default FALSE, Mutual Opt-In, Opt-Out, Multi-Tab, Heartbeat, Grace, Block Invisibility)
  // ===========================================================================
  it('7. Presence: default FALSE, mutual opt-in, immediate opt-out offline, zero-DB heartbeat, multi-tab counting, grace period & block invisibility', async () => {
    const userA = await registerAndLogin('p3_pr1');
    const userB = await registerAndLogin('p3_pr2');
    await makeFriends(userA, userB);

    // 1. Default show_online_presence = FALSE -> zero presence events emitted!
    let bReceivedPresence = false;
    const sockB = connectSocket(userB.token);
    await waitForConnect(sockB);
    sockB.on(REALTIME_ENVELOPE_EVENT, (env) => {
      if (env.type === REALTIME_EVENT_TYPES.PRESENCE_CHANGED && env.payload?.userId === userA.id) {
        bReceivedPresence = true;
      }
    });

    const sockA1 = connectSocket(userA.token);
    await waitForConnect(sockA1);
    await delay(120);
    expect(bReceivedPresence).toBe(false);

    // 2. User A opts in alone -> B still NOT opted in -> ZERO events to B!
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ showOnlinePresence: true })
      .expect(200);
    await delay(120);
    expect(bReceivedPresence).toBe(false);

    // 3. User B opts in -> mutual opt-in satisfied! B immediately receives A's online presence & syncPresence sees A!
    const aOnlineForBPromise = waitForEnvelope(
      sockB,
      (env) =>
        env.type === REALTIME_EVENT_TYPES.PRESENCE_CHANGED &&
        env.payload?.userId === userA.id &&
        env.payload?.status === 'online',
    );
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${userB.token}`)
      .send({ showOnlinePresence: true })
      .expect(200);
    await aOnlineForBPromise;

    const syncRes = await emitAck(sockB, 'presence:sync', {});
    expect(syncRes.ok).toBe(true);
    expect(syncRes.data?.onlineUserIds).toContain(userA.id);

    // 4. Zero-DB routine heartbeat test: spy on db.query to prove 0 DB calls during presence:heartbeat!
    const querySpy = jest.spyOn(db, 'query');
    const hbAck = await emitAck(sockA1, 'presence:heartbeat', {});
    expect(hbAck.ok).toBe(true);
    expect(hbAck.data?.alive).toBe(true);
    expect(querySpy).not.toHaveBeenCalled();
    querySpy.mockRestore();

    // 5. Multi-tab reference counting: 2nd socket for A does NOT fire duplicate online event; closing 1 keeps A online
    let duplicateOnlineCount = 0;
    sockB.on(REALTIME_ENVELOPE_EVENT, (env) => {
      if (
        env.type === REALTIME_EVENT_TYPES.PRESENCE_CHANGED &&
        env.payload?.userId === userA.id &&
        env.payload?.status === 'online'
      ) {
        duplicateOnlineCount += 1;
      }
    });

    const sockA2 = connectSocket(userA.token);
    await waitForConnect(sockA2);
    await delay(100);
    expect(duplicateOnlineCount).toBe(0);

    sockA2.disconnect();
    await delay(120);
    const syncStillOnline = await emitAck(sockB, 'presence:sync', {});
    expect(syncStillOnline.data?.onlineUserIds).toContain(userA.id);

    // 6. Grace period verification (fast deterministic 180ms grace window):
    //    Closing last socket holds online during grace; reconnecting cancels offline; staying closed emits offline!
    presence.setOfflineGraceMs(180);
    let offlineCount = 0;
    sockB.on(REALTIME_ENVELOPE_EVENT, (env) => {
      if (
        env.type === REALTIME_EVENT_TYPES.PRESENCE_CHANGED &&
        env.payload?.userId === userA.id &&
        env.payload?.status === 'offline'
      ) {
        offlineCount += 1;
      }
    });

    // Disconnect last socket and reconnect within 70ms (< 180ms grace) -> ZERO offline flap!
    sockA1.disconnect();
    await delay(70);
    const sockA3 = connectSocket(userA.token);
    await waitForConnect(sockA3);
    await delay(180);
    expect(offlineCount).toBe(0);

    // Now disconnect last socket and wait past grace -> offline emitted!
    const offlineAfterGrace = waitForEnvelope(
      sockB,
      (env) =>
        env.type === REALTIME_EVENT_TYPES.PRESENCE_CHANGED &&
        env.payload?.userId === userA.id &&
        env.payload?.status === 'offline',
    );
    sockA3.disconnect();
    await offlineAfterGrace;

    // 7. Reconnect A, then A opts OUT (`showOnlinePresence: false`) -> B immediately gets offline!
    const sockA4 = connectSocket(userA.token);
    const reOnline = waitForEnvelope(
      sockB,
      (env) =>
        env.type === REALTIME_EVENT_TYPES.PRESENCE_CHANGED &&
        env.payload?.userId === userA.id &&
        env.payload?.status === 'online',
    );
    await waitForConnect(sockA4);
    await reOnline;

    const optOutOffline = waitForEnvelope(
      sockB,
      (env) =>
        env.type === REALTIME_EVENT_TYPES.PRESENCE_CHANGED &&
        env.payload?.userId === userA.id &&
        env.payload?.status === 'offline',
    );
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ showOnlinePresence: false })
      .expect(200);
    await optOutOffline;

    // 8. Re-enable A, then B blocks A -> immediate bilateral offline invisibility!
    const reOnline2 = waitForEnvelope(
      sockB,
      (env) =>
        env.type === REALTIME_EVENT_TYPES.PRESENCE_CHANGED &&
        env.payload?.userId === userA.id &&
        env.payload?.status === 'online',
    );
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ showOnlinePresence: true })
      .expect(200);
    await reOnline2;

    const blockOfflineForA = waitForEnvelope(
      sockA4,
      (env) =>
        env.type === REALTIME_EVENT_TYPES.PRESENCE_CHANGED &&
        env.payload?.userId === userB.id &&
        env.payload?.status === 'offline',
    );
    const blockOfflineForB = waitForEnvelope(
      sockB,
      (env) =>
        env.type === REALTIME_EVENT_TYPES.PRESENCE_CHANGED &&
        env.payload?.userId === userA.id &&
        env.payload?.status === 'offline',
    );
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${userA.id}`)
      .set('Authorization', `Bearer ${userB.token}`)
      .expect(201);
    await Promise.all([blockOfflineForA, blockOfflineForB]);
  });

  // ===========================================================================
  // TEST 8: Reels Real-Time Events (Room Auth, Likes, Comments, Block Filter & Delete Eviction)
  // ===========================================================================
  it('8. Reels real-time: room authorization, reaction.updated, comment.created/deleted with block filter, and delete eviction', async () => {
    const creator = await registerAndLogin('p3_rl1');
    const viewer = await registerAndLogin('p3_rl2');
    const blockedViewer = await registerAndLogin('p3_rl3');

    // Seed a valid video media asset owned by creator (for test harness without multipart upload overhead)
    const mediaRes = await db.query<{ id: string | number }>(
      `INSERT INTO media_assets (owner_user_id, media_type, mime_type, storage_key, file_size_bytes, duration_seconds, exif_stripped)
       VALUES ($1::bigint, 'video', 'video/mp4', 'test/p3_reel.mp4', 102400, 15, TRUE)
       RETURNING id`,
      [creator.id],
    );
    const videoMediaId = String(mediaRes.rows[0].id);

    const reelRes = await request(app.getHttpServer())
      .post('/api/v1/reels')
      .set('Authorization', `Bearer ${creator.token}`)
      .send({
        videoMediaId,
        caption: 'P3 Realtime Reel',
        durationSeconds: 15,
        audience: 'public',
        status: 'published',
      })
      .expect(201);
    const reelId = reelRes.body.data.id;

    // creator blocks blockedViewer -> blockedViewer cannot join reel room
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${blockedViewer.id}`)
      .set('Authorization', `Bearer ${creator.token}`)
      .expect(201);

    const viewerSock = connectSocket(viewer.token);
    const blockedSock = connectSocket(blockedViewer.token);
    await Promise.all([waitForConnect(viewerSock), waitForConnect(blockedSock)]);

    expect((await emitAck(viewerSock, 'room:join', { room: `reel:${reelId}` })).ok).toBe(true);
    expect((await emitAck(blockedSock, 'room:join', { room: `reel:${reelId}` })).ok).toBe(false);

    // Reel like -> reaction.updated on reel:{reelId}
    const likePromise = waitForEnvelope(
      viewerSock,
      (env) => env.type === REALTIME_EVENT_TYPES.REACTION_UPDATED && env.payload?.targetType === 'reel' && env.entityId === reelId,
    );
    await request(app.getHttpServer())
      .post(`/api/v1/reels/${reelId}/like`)
      .set('Authorization', `Bearer ${creator.token}`)
      .expect(200);
    const likeEnv = await likePromise;
    expect(likeEnv.payload.reactionsCount).toBe(1);

    // Reel comment -> comment.created on reel:{reelId}
    const commPromise = waitForEnvelope(
      viewerSock,
      (env) => env.type === REALTIME_EVENT_TYPES.COMMENT_CREATED && env.payload?.targetType === 'reel',
    );
    const cRes = await request(app.getHttpServer())
      .post(`/api/v1/reels/${reelId}/comments`)
      .set('Authorization', `Bearer ${creator.token}`)
      .send({ commentText: 'Live reel comment!' })
      .expect(201);
    const reelCommentId = cRes.body.data.id;
    expect((await commPromise).payload.commentText).toBe('Live reel comment!');

    // Delete reel comment -> comment.deleted
    const delCommPromise = waitForEnvelope(
      viewerSock,
      (env) => env.type === REALTIME_EVENT_TYPES.COMMENT_DELETED && env.entityId === reelCommentId,
    );
    await request(app.getHttpServer())
      .delete(`/api/v1/reels/comments/${reelCommentId}`)
      .set('Authorization', `Bearer ${creator.token}`)
      .expect(200);
    await delCommPromise;

    // Delete reel -> post.removed (targetType: 'reel') + room eviction
    const delReelPromise = waitForEnvelope(
      viewerSock,
      (env) => env.type === REALTIME_EVENT_TYPES.POST_REMOVED && env.entityId === reelId && env.payload?.targetType === 'reel',
    );
    await request(app.getHttpServer())
      .delete(`/api/v1/reels/${reelId}`)
      .set('Authorization', `Bearer ${creator.token}`)
      .expect(200);
    await delReelPromise;
  });
});
