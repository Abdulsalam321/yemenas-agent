import { INestApplication } from '@nestjs/common';
import {
  REALTIME_ENVELOPE_EVENT,
  REALTIME_EVENT_TYPES,
  REALTIME_NAMESPACE,
  REALTIME_PROTOCOL_VERSION,
  RealtimeEventEnvelope,
} from '@yamna/shared';
import crypto from 'crypto';
import { EventEmitter } from 'events';
import { AddressInfo } from 'net';
import { io as createIoClient, Socket as ClientSocket } from 'socket.io-client';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { loadConfig } from '../kernel/config';
import { DatabaseService } from '../kernel/database.service';
import { NotificationChannelService } from '../kernel/messaging.adapters';
import { DomainEventBus } from '../modules/realtime/domain-event-bus.service';
import {
  PG_NOTIFY_MAX_BYTES,
  PgListenClientLike,
  PgListenNotifyAdapter,
  PgNotificationEvent,
} from '../modules/realtime/pg-listen-notify.adapter';
import { RealtimePubSubMessage } from '../modules/realtime/realtime-pubsub.adapter';
import { RealtimeTelemetryService } from '../modules/realtime/realtime-telemetry.service';

interface TestUser {
  id: string;
  username: string;
  email: string;
  token: string;
  sessionId: string;
}

function waitForConnect(socket: ClientSocket, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (socket.connected) return resolve();
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for socket connect'));
    }, timeoutMs);
    const onConnect = () => {
      cleanup();
      resolve();
    };
    const onError = (err: Error) => {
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * In-memory simulated PostgreSQL LISTEN/NOTIFY broker for deterministic multi-replica,
 * reconnect, payload-cap, sequence-gap, and outage testing of PgListenNotifyAdapter.
 */
class FakePgBroker {
  private readonly channels = new Map<string, Set<FakePgListenClient>>();
  public readonly notifiedPayloads: { channel: string; payload: string; bytes: number }[] = [];
  public failNextPublishCount = 0;

  createDbExecutor(): Pick<DatabaseService, 'query'> {
    return {
      query: async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
        if (sql.includes('pg_notify')) {
          if (this.failNextPublishCount > 0) {
            this.failNextPublishCount -= 1;
            throw new Error('Simulated PostgreSQL outage on pg_notify');
          }
          const channel = String(params[0]);
          const payload = String(params[1]);
          const bytes = Buffer.byteLength(payload, 'utf8');
          if (bytes > 8000) {
            throw new Error(`PostgreSQL ERROR: payload string too long (${bytes} bytes > 8000)`);
          }
          this.notifiedPayloads.push({ channel, payload, bytes });
          this.broadcast(channel, payload);
        }
        return { rows: [] as T[], rowCount: 0 };
      },
    };
  }

  subscribeClient(channel: string, client: FakePgListenClient): void {
    let set = this.channels.get(channel);
    if (!set) {
      set = new Set();
      this.channels.set(channel, set);
    }
    set.add(client);
  }

  unsubscribeClient(channel: string, client: FakePgListenClient): void {
    this.channels.get(channel)?.delete(client);
  }

  broadcast(channel: string, payload: string): void {
    const subs = Array.from(this.channels.get(channel) ?? []);
    for (const c of subs) {
      if (c.connected) {
        c.emitNotification({ channel, payload });
      }
    }
  }
}

class FakePgListenClient extends EventEmitter implements PgListenClientLike {
  public connected = false;
  public listenedChannels = new Set<string>();
  public ended = false;

  constructor(
    private readonly broker: FakePgBroker,
    private readonly shouldFailConnect = false,
  ) {
    super();
  }

  async connect(): Promise<void> {
    if (this.shouldFailConnect) {
      throw new Error('Simulated PG connect failure');
    }
    this.connected = true;
  }

  async query(sql: string): Promise<unknown> {
    const listenMatch = sql.match(/^LISTEN\s+([a-z_][a-z0-9_]*)$/i);
    if (listenMatch) {
      this.listenedChannels.add(listenMatch[1]);
      this.broker.subscribeClient(listenMatch[1], this);
    }
    const unlistenMatch = sql.match(/^UNLISTEN\s+([a-z_][a-z0-9_]*)$/i);
    if (unlistenMatch) {
      this.listenedChannels.delete(unlistenMatch[1]);
      this.broker.unsubscribeClient(unlistenMatch[1], this);
    }
    return { rows: [] };
  }

  async end(): Promise<void> {
    this.connected = false;
    this.ended = true;
    for (const ch of Array.from(this.listenedChannels)) {
      this.broker.unsubscribeClient(ch, this);
    }
    this.listenedChannels.clear();
  }

  emitNotification(msg: PgNotificationEvent): void {
    this.emit('notification', msg);
  }

  simulateConnectionDrop(): void {
    this.connected = false;
    for (const ch of Array.from(this.listenedChannels)) {
      this.broker.unsubscribeClient(ch, this);
    }
    this.emit('error', new Error('Simulated TCP reset'));
    this.emit('end');
  }
}

describe('Phase P4 — Reliability, Recovery (sinceId), PgListenNotifyAdapter & Observability Telemetry', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let channels: NotificationChannelService;
  let baseWsUrl: string;
  let adminToken: string;
  const openSockets: ClientSocket[] = [];

  beforeAll(async () => {
    const created = await createYamnaApp({
      nodeEnv: 'test',
      databaseDriver: 'pglite',
      pgliteDataDir: 'memory://',
      corsOrigin: 'http://localhost:3000',
      authVerificationMode: 'email_or_phone',
      exposeDevVerificationTokens: false,
      bootstrapSuperAdmin: {
        email: 'p4_super@test.yamna.ye',
        username: 'p4_super',
        password: 'SuperAdmin#2026!',
        fullName: 'P4 Super Admin',
      },
    });
    app = created.app;
    db = app.get(DatabaseService);
    channels = app.get(NotificationChannelService);

    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address() as AddressInfo;
    baseWsUrl = `http://127.0.0.1:${addr.port}${REALTIME_NAMESPACE}`;

    const adminLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: 'p4_super@test.yamna.ye', password: 'SuperAdmin#2026!' })
      .expect(200);
    adminToken = adminLogin.body.data.accessToken as string;
  });

  afterEach(() => {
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
    await app.close();
  });

  async function registerAndLogin(prefix: string): Promise<TestUser> {
    const unique = `${prefix}_${crypto.randomBytes(3).toString('hex')}`;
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

    return {
      id: String(loginRes.body.data.user.id),
      username: unique,
      email,
      token: loginRes.body.data.accessToken as string,
      sessionId: String(loginRes.body.data.sessionId),
    };
  }

  function connectSocket(token: string, reconnectAttempt = 0): ClientSocket {
    const sock = createIoClient(baseWsUrl, {
      transports: ['websocket'],
      auth: reconnectAttempt > 0 ? { token, reconnectAttempt } : { token },
      reconnection: false,
      timeout: 3000,
    });
    openSockets.push(sock);
    return sock;
  }

  // ===========================================================================
  // TEST 1: Notifications sinceId Forward Catch-Up, Backward Compat & ReBAC
  // ===========================================================================
  it('1. Notifications sinceId: forward catch-up, authoritative unreadCount, mutual exclusion with cursor & block parity', async () => {
    const receiver = await registerAndLogin('p4_n1');
    const actor1 = await registerAndLogin('p4_n2');
    const actorBlocked = await registerAndLogin('p4_n3');

    // Create a post so actors can comment and generate notifications
    const postRes = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({ bodyText: 'P4 notification catchup post', audience: 'public', mediaAssetIds: [] })
      .expect(201);
    const postId = postRes.body.data.id;

    // 1st notification before offline gap
    await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${actor1.token}`)
      .send({ commentText: 'First comment' })
      .expect(201);

    // Baseline backward pagination (no sinceId) still works identically
    const baseInbox = await request(app.getHttpServer())
      .get('/api/v1/notifications?limit=20')
      .set('Authorization', `Bearer ${receiver.token}`)
      .expect(200);
    expect(baseInbox.body.data.length).toBe(1);
    expect(baseInbox.body.meta.unreadCount).toBe(1);
    const anchorId = String(baseInbox.body.data[0].id);

    // Rejects simultaneous cursor + sinceId
    await request(app.getHttpServer())
      .get(`/api/v1/notifications?cursor=${anchorId}&sinceId=${anchorId}`)
      .set('Authorization', `Bearer ${receiver.token}`)
      .expect(400);

    // 2 more notifications arrive (1 from actor1, 1 from actorBlocked who then gets blocked)
    await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${actor1.token}`)
      .send({ commentText: 'Missed comment #1' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${actorBlocked.token}`)
      .send({ commentText: 'From soon-blocked user' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${actor1.token}`)
      .send({ commentText: 'Missed comment #2' })
      .expect(201);

    // Receiver blocks actorBlocked -> actorBlocked's notification MUST NOT appear in sinceId recovery or unreadCount!
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${actorBlocked.id}`)
      .set('Authorization', `Bearer ${receiver.token}`)
      .expect(201);

    // Forward catch-up with sinceId=anchorId
    const catchUp = await request(app.getHttpServer())
      .get(`/api/v1/notifications?sinceId=${anchorId}&limit=50`)
      .set('Authorization', `Bearer ${receiver.token}`)
      .expect(200);

    expect(catchUp.body.data.length).toBe(2);
    // Ascending forward order (id[0] < id[1]) strictly > anchorId
    expect(BigInt(catchUp.body.data[0].id) > BigInt(anchorId)).toBe(true);
    expect(BigInt(catchUp.body.data[1].id) > BigInt(catchUp.body.data[0].id)).toBe(true);
    // Authoritative unreadCount excludes blocked actor (1 baseline + 2 missed = 3)
    expect(catchUp.body.meta.unreadCount).toBe(3);
    expect(catchUp.body.meta.hasMore).toBe(false);
  });

  // ===========================================================================
  // TEST 2: Direct Messages sinceId Forward Catch-Up & Block Protection
  // ===========================================================================
  it('2. Messages sinceId: returns only newer messages without mutating read state (PD-05), supports explicit POST /read, and enforces bilateral block 404', async () => {
    const alice = await registerAndLogin('p4_dm1');
    const bob = await registerAndLogin('p4_dm2');

    // PD-05: Set Bob's messaging privacy to 'everyone' so conversation is accepted immediately
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ whoCanMessage: 'everyone' })
      .expect(200);

    const m1 = await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'Message 1' })
      .expect(201);
    const m1Id = String(m1.body.data.id);

    // Bob reads baseline thread (read-only) and explicitly marks m1 as read
    const baseThread = await request(app.getHttpServer())
      .get(`/api/v1/messages/${alice.id}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(baseThread.body.data.length).toBe(1);
    expect(baseThread.body.data[0].readAt).toBeNull();

    await request(app.getHttpServer())
      .post(`/api/v1/messages/${alice.id}/read`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ lastReadMessageId: m1Id })
      .expect(200);

    // While Bob is offline, Alice sends 2 more messages
    const m2 = await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'Message 2 missed' })
      .expect(201);
    const m3 = await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'Message 3 missed' })
      .expect(201);

    // Bob recovers strictly newer messages via sinceId=m1Id — MUST remain unread (read-only GET!)
    const delta = await request(app.getHttpServer())
      .get(`/api/v1/messages/${alice.id}?sinceId=${m1Id}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(delta.body.data.map((m: any) => m.id)).toEqual([String(m2.body.data.id), String(m3.body.data.id)]);
    expect(delta.body.data.every((m: any) => m.readAt === null)).toBe(true);

    // Explicit POST /read advances read watermark cleanly
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${alice.id}/read`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ lastReadMessageId: String(m3.body.data.id) })
      .expect(200);

    const deltaAfterRead = await request(app.getHttpServer())
      .get(`/api/v1/messages/${alice.id}?sinceId=${m1Id}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(deltaAfterRead.body.data.every((m: any) => m.readAt !== null)).toBe(true);

    // If Alice blocks Bob, sinceId recovery returns indistinguishable 404 (no unauthorized data!)
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(201);
    await request(app.getHttpServer())
      .get(`/api/v1/messages/${alice.id}?sinceId=${m1Id}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(404);
  });

  // ===========================================================================
  // TEST 3: Post Comments sinceId Forward Catch-Up (Including Replies to Older Parents!)
  // ===========================================================================
  it('3. Post comments sinceId: recovers new roots AND new replies to pre-sinceId parent comments while enforcing ReBAC & blocks', async () => {
    const owner = await registerAndLogin('p4_cm1');
    const commenter = await registerAndLogin('p4_cm2');
    const stranger = await registerAndLogin('p4_cm3');

    const postRes = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ bodyText: 'Comments sinceId post', audience: 'public', mediaAssetIds: [] })
      .expect(201);
    const postId = postRes.body.data.id;

    // Root comment #1 BEFORE sinceId
    const c1 = await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ commentText: 'Existing root comment' })
      .expect(201);
    const c1Id = String(c1.body.data.id);

    // After sinceId: (a) a reply to pre-sinceId parent c1, (b) a new root c3
    const c2Reply = await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${commenter.token}`)
      .send({ commentText: 'Reply to older parent c1', parentCommentId: c1Id })
      .expect(201);
    const c3Root = await request(app.getHttpServer())
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${commenter.token}`)
      .send({ commentText: 'Brand new root comment' })
      .expect(201);

    const delta = await request(app.getHttpServer())
      .get(`/api/v1/posts/${postId}/comments?sinceId=${c1Id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    // Both the reply to pre-sinceId parent AND the new root MUST be returned!
    expect(delta.body.data.length).toBe(2);
    expect(delta.body.data[0].id).toBe(String(c2Reply.body.data.id));
    expect(delta.body.data[0].parentCommentId).toBe(c1Id);
    expect(delta.body.data[1].id).toBe(String(c3Root.body.data.id));
    expect(delta.body.data[1].parentCommentId).toBeNull();

    // Tighten audience to only_me -> stranger attempting sinceId catch-up gets 404 (no leak!)
    await request(app.getHttpServer())
      .patch(`/api/v1/posts/${postId}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ bodyText: 'Now private', audience: 'only_me' })
      .expect(200);
    await request(app.getHttpServer())
      .get(`/api/v1/posts/${postId}/comments?sinceId=${c1Id}`)
      .set('Authorization', `Bearer ${stranger.token}`)
      .expect(404);
  });

  // ===========================================================================
  // TEST 4: Group Posts sinceId Forward Catch-Up & Private/Pending Enforcement
  // ===========================================================================
  it('4. Group posts sinceId: forward catch-up respects private membership and hides pending posts from regular members', async () => {
    const admin = await registerAndLogin('p4_gp1');
    const member = await registerAndLogin('p4_gp2');
    const outsider = await registerAndLogin('p4_gp3');

    const gRes = await request(app.getHttpServer())
      .post('/api/v1/groups')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'P4 Private Group', privacyType: 'private', requirePostApproval: true })
      .expect(201);
    const groupId = gRes.body.data.id;

    // Member joins & gets approved
    await request(app.getHttpServer())
      .post(`/api/v1/groups/${groupId}/join`)
      .set('Authorization', `Bearer ${member.token}`)
      .expect(200);
    await request(app.getHttpServer())
      .post(`/api/v1/groups/${groupId}/requests/${member.id}/approve`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);

    // Post #1 by admin (published)
    const p1 = await request(app.getHttpServer())
      .post(`/api/v1/groups/${groupId}/posts`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ bodyText: 'Initial group post', mediaAssetIds: [] })
      .expect(201);
    const anchorPostId = String(p1.body.data.id);

    // Post #2 by member (pending_group_approval), Post #3 by admin (published)
    const p2Pending = await request(app.getHttpServer())
      .post(`/api/v1/groups/${groupId}/posts`)
      .set('Authorization', `Bearer ${member.token}`)
      .send({ bodyText: 'Pending member post', mediaAssetIds: [] })
      .expect(201);
    const p3Published = await request(app.getHttpServer())
      .post(`/api/v1/groups/${groupId}/posts`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ bodyText: 'New published post', mediaAssetIds: [] })
      .expect(201);

    // Member catches up via sinceId -> sees ONLY p3Published (NEVER pending p2Pending!)
    const memberDelta = await request(app.getHttpServer())
      .get(`/api/v1/groups/${groupId}/posts?sinceId=${anchorPostId}`)
      .set('Authorization', `Bearer ${member.token}`)
      .expect(200);
    expect(memberDelta.body.data.map((p: any) => p.id)).toEqual([String(p3Published.body.data.id)]);

    // Admin catches up via sinceId -> sees BOTH p2Pending and p3Published in ascending order!
    const adminDelta = await request(app.getHttpServer())
      .get(`/api/v1/groups/${groupId}/posts?sinceId=${anchorPostId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);
    expect(adminDelta.body.data.map((p: any) => p.id)).toEqual([
      String(p2Pending.body.data.id),
      String(p3Published.body.data.id),
    ]);

    // Outsider attempting sinceId catch-up on private group -> 403 GROUP_PRIVATE_MEMBERS_ONLY
    await request(app.getHttpServer())
      .get(`/api/v1/groups/${groupId}/posts?sinceId=${anchorPostId}`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .expect(403);
  });

  // ===========================================================================
  // TEST 5: PgListenNotifyAdapter Multi-Replica Delivery, <8KB Framing, Reconnect, Gaps, Outage & Safety Gate
  // ===========================================================================
  it('5. PgListenNotifyAdapter: cross-replica fan-out, <8KB room chunking & payload compaction, reconnect, gap detection, outage & config gate', async () => {
    // A. Safety gate: pg_notify MUST reject pglite or missing DATABASE_URL!
    expect(() =>
      loadConfig({ realtimePubSub: 'pg_notify', databaseDriver: 'pglite', databaseUrl: undefined }),
    ).toThrow(/REALTIME_PUBSUB=pg_notify requires DATABASE_DRIVER=pg/);
    expect(() =>
      loadConfig({ realtimePubSub: 'pg_notify', databaseDriver: 'pg', databaseUrl: undefined }),
    ).toThrow(/REALTIME_PUBSUB=pg_notify requires DATABASE_DRIVER=pg/);

    const broker = new FakePgBroker();
    const telA = new RealtimeTelemetryService();
    const telB = new RealtimeTelemetryService();
    const clientsB: FakePgListenClient[] = [];
    const detectedGaps: { origin: string; missed: number }[] = [];

    const replicaA = new PgListenNotifyAdapter({
      connectionString: 'postgres://test/yamna',
      channel: 'yamna_test_ch',
      db: broker.createDbExecutor(),
      telemetry: telA,
      instanceId: 'replica_a',
      clientFactory: () => new FakePgListenClient(broker),
      reconnectBaseDelayMs: 25,
      silentLogs: true,
    });

    const replicaB = new PgListenNotifyAdapter({
      connectionString: 'postgres://test/yamna',
      channel: 'yamna_test_ch',
      db: broker.createDbExecutor(),
      telemetry: telB,
      instanceId: 'replica_b',
      clientFactory: () => {
        const c = new FakePgListenClient(broker);
        clientsB.push(c);
        return c;
      },
      reconnectBaseDelayMs: 25,
      silentLogs: true,
      onNotificationGap: (info) => detectedGaps.push({ origin: info.origin, missed: info.missed }),
    });

    await replicaA.startListener();
    await replicaB.startListener();

    const receivedOnA: RealtimePubSubMessage[] = [];
    const receivedOnB: RealtimePubSubMessage[] = [];
    replicaA.subscribe((m) => {
      receivedOnA.push(m);
    });
    replicaB.subscribe((m) => {
      receivedOnB.push(m);
    });

    // B. Cross-replica delivery with ZERO duplicate echo on originating Replica A!
    const sampleMsg: RealtimePubSubMessage = {
      target: { rooms: ['post:500'] },
      envelope: {
        eventId: 'evt_multi_1',
        type: REALTIME_EVENT_TYPES.COMMENT_CREATED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: 'c10',
        actorId: '1',
        payload: { commentText: 'Hello across replicas' },
      },
    };
    await replicaA.publish(sampleMsg);
    await delay(20);
    expect(receivedOnA.length).toBe(1); // Local fast-path only, NO PG echo duplicate!
    expect(receivedOnB.length).toBe(1); // Received via PG LISTEN from Replica A!
    expect(receivedOnB[0].envelope.eventId).toBe('evt_multi_1');

    // C. Strict < 8 KB framing: 600 rooms -> chunked across multiple <7500 B frames!
    const manyRooms = Array.from({ length: 600 }, (_, i) => `user:${100000 + i}` as const);
    const largeRoomMsg: RealtimePubSubMessage = {
      target: { rooms: manyRooms },
      envelope: {
        eventId: 'evt_many_rooms',
        type: REALTIME_EVENT_TYPES.FEED_NEW_AVAILABLE,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: 'p900',
        actorId: '1',
        payload: { postId: 'p900' },
      },
    };
    broker.notifiedPayloads.length = 0;
    await replicaA.publish(largeRoomMsg);
    expect(broker.notifiedPayloads.length).toBeGreaterThan(1);
    for (const p of broker.notifiedPayloads) {
      expect(p.bytes).toBeLessThanOrEqual(PG_NOTIFY_MAX_BYTES);
    }

    // D. Oversized Arabic body (> 10 KB UTF-8) -> automatically compacted strictly <= 7500 B!
    const hugeArabicBody = 'اليمن السعيد '.repeat(800); // > 16 KB UTF-8!
    broker.notifiedPayloads.length = 0;
    await replicaA.publish({
      target: { rooms: ['post:501'] },
      envelope: {
        eventId: 'evt_huge_ar',
        type: REALTIME_EVENT_TYPES.POST_UPDATED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: '501',
        actorId: '1',
        payload: { postId: '501', bodyText: hugeArabicBody, audience: 'public', isEdited: true },
      },
    });
    expect(broker.notifiedPayloads.length).toBe(1);
    expect(broker.notifiedPayloads[0].bytes).toBeLessThanOrEqual(PG_NOTIFY_MAX_BYTES);
    expect(telA.getSnapshot().deliveryFailures.oversizedPayloadCompactions).toBeGreaterThanOrEqual(1);

    // E. Listener drop & automatic exponential-backoff reconnect on Replica B!
    expect(clientsB.length).toBe(1);
    clientsB[0].simulateConnectionDrop();
    expect(replicaB.getStatus().connected).toBe(false);
    await delay(90);
    expect(clientsB.length).toBeGreaterThanOrEqual(2);
    expect(replicaB.getStatus().connected).toBe(true);

    // After reconnect, Replica B receives new cross-node messages cleanly!
    const countBefore = receivedOnB.length;
    await replicaA.publish({
      target: { rooms: ['post:502'] },
      envelope: {
        eventId: 'evt_after_reconnect',
        type: REALTIME_EVENT_TYPES.POST_DELETED,
        version: REALTIME_PROTOCOL_VERSION,
        occurredAt: new Date().toISOString(),
        entityId: '502',
        actorId: '1',
        payload: { postId: '502' },
      },
    });
    await delay(20);
    expect(receivedOnB.length).toBe(countBefore + 1);

    // F. Notification loss / sequence gap detection!
    broker.broadcast(
      'yamna_test_ch',
      JSON.stringify({
        origin: 'replica_peer_z',
        seq: 1,
        kind: 'msg',
        data: sampleMsg,
      }),
    );
    broker.broadcast(
      'yamna_test_ch',
      JSON.stringify({
        origin: 'replica_peer_z',
        seq: 5, // skipped 2, 3, 4 -> missed 3!
        kind: 'msg',
        data: sampleMsg,
      }),
    );
    await delay(20);
    expect(detectedGaps).toEqual([{ origin: 'replica_peer_z', missed: 3 }]);
    expect(telB.getSnapshot().deliveryFailures.notificationSequenceGaps).toBe(1);

    // G. Database outage on publish -> isolated error, increments pgNotifyErrors, never crashes!
    broker.failNextPublishCount = 1;
    await expect(replicaA.publish(sampleMsg)).resolves.toBeUndefined();
    expect(telA.getSnapshot().deliveryFailures.pgNotifyErrors).toBeGreaterThanOrEqual(1);

    // H. Graceful shutdown cleans up timers and listener clients
    await replicaA.close();
    await replicaB.close();
    expect(replicaA.getStatus().closed).toBe(true);
    expect(replicaB.getStatus().closed).toBe(true);
  });

  // ===========================================================================
  // TEST 6: Observability Telemetry Endpoint Security & Live Accuracy
  // ===========================================================================
  it('6. Telemetry endpoint: enforces admin-only RBAC (401/403) and reports live sockets, rooms, p95 latency, reconnects & errors', async () => {
    const regular = await registerAndLogin('p4_tel1');

    // Unauthenticated -> 401; regular user -> 403
    await request(app.getHttpServer()).get('/api/v1/admin/realtime/telemetry').expect(401);
    await request(app.getHttpServer())
      .get('/api/v1/admin/realtime/telemetry')
      .set('Authorization', `Bearer ${regular.token}`)
      .expect(403);

    // Connect socket, trigger a reconnect, and trigger a room join denial to exercise metrics
    const sock1 = connectSocket(regular.token, 0);
    await waitForConnect(sock1);
    sock1.disconnect();
    await delay(50);

    const sock2 = connectSocket(regular.token, 1);
    await waitForConnect(sock2);

    // Trigger forbidden personal room join -> increments roomJoinDenials
    await new Promise<void>((resolve) => {
      sock2.emit('room:join', { room: `user:${regular.id}` }, () => resolve());
    });

    const telRes = await request(app.getHttpServer())
      .get('/api/v1/admin/realtime/telemetry')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    const snap = telRes.body.data;
    expect(snap.activeSockets).toBeGreaterThanOrEqual(1);
    expect(snap.rooms.totalRooms).toBeGreaterThanOrEqual(2); // user:* + session:*
    expect(snap.rooms.byScope.user).toBeGreaterThanOrEqual(1);
    expect(snap.reconnections.totalHandshakes).toBeGreaterThanOrEqual(2);
    expect(snap.reconnections.detectedReconnects).toBeGreaterThanOrEqual(1);
    expect(snap.eventProcessingErrors.roomJoinDenials).toBeGreaterThanOrEqual(1);
    expect(snap.pubsub.adapter).toBe('memory');
    expect(snap.redisDecisionGate.recommended).toBe(false);
    expect(typeof snap.fanOutLatencyMs.p95).toBe('number');
  });

  // ===========================================================================
  // TEST 7: End-to-End Offline Recovery + Multi-Tab Consistency
  // ===========================================================================
  it('7. End-to-end offline gap recovery & multi-tab sync: missed notifications & DMs recovered accurately after reconnect', async () => {
    const userA = await registerAndLogin('p4_rec1');
    const userB = await registerAndLogin('p4_rec2');

    // PD-05: Set User A's messaging privacy to 'everyone' so accepted DM delivers live to both tabs
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ whoCanMessage: 'everyone' })
      .expect(200);

    // User A opens 2 tabs (tab1, tab2)
    const tab1 = connectSocket(userA.token);
    const tab2 = connectSocket(userA.token);
    await Promise.all([waitForConnect(tab1), waitForConnect(tab2)]);

    // Baseline DM #1 delivered live to BOTH tabs (use .on + filter because notification.created arrives alongside dm.created)
    const waitForDm = (sock: ClientSocket) =>
      new Promise<RealtimeEventEnvelope<any, any>>((resolve, reject) => {
        const timer = setTimeout(() => {
          sock.off(REALTIME_ENVELOPE_EVENT, onEv);
          reject(new Error('Timed out waiting for DM_CREATED'));
        }, 4000);
        const onEv = (env: RealtimeEventEnvelope<any, any>) => {
          if (env.type === REALTIME_EVENT_TYPES.DM_CREATED) {
            clearTimeout(timer);
            sock.off(REALTIME_ENVELOPE_EVENT, onEv);
            resolve(env);
          }
        };
        sock.on(REALTIME_ENVELOPE_EVENT, onEv);
      });
    const liveTab1 = waitForDm(tab1);
    const liveTab2 = waitForDm(tab2);
    const dm1 = await request(app.getHttpServer())
      .post(`/api/v1/messages/${userA.id}`)
      .set('Authorization', `Bearer ${userB.token}`)
      .send({ bodyText: 'Live before disconnect' })
      .expect(201);
    const [e1, e2] = await Promise.all([liveTab1, liveTab2]);
    expect(e1.eventId).toBe(e2.eventId); // Same eventId across both tabs!
    const anchorDmId = String(dm1.body.data.id);

    // User A goes completely offline (both tabs disconnect)
    tab1.disconnect();
    tab2.disconnect();
    await delay(60);

    // User B sends 2 messages while User A is offline
    const dm2 = await request(app.getHttpServer())
      .post(`/api/v1/messages/${userA.id}`)
      .set('Authorization', `Bearer ${userB.token}`)
      .send({ bodyText: 'Offline missed #1' })
      .expect(201);
    const dm3 = await request(app.getHttpServer())
      .post(`/api/v1/messages/${userA.id}`)
      .set('Authorization', `Bearer ${userB.token}`)
      .send({ bodyText: 'Offline missed #2' })
      .expect(201);

    // User A reconnects and performs forward sinceId catch-up
    const tab1Reconnected = connectSocket(userA.token, 1);
    await waitForConnect(tab1Reconnected);

    const recovered = await request(app.getHttpServer())
      .get(`/api/v1/messages/${userB.id}?sinceId=${anchorDmId}`)
      .set('Authorization', `Bearer ${userA.token}`)
      .expect(200);

    expect(recovered.body.data.map((m: any) => m.id)).toEqual([
      String(dm2.body.data.id),
      String(dm3.body.data.id),
    ]);
  });
});
