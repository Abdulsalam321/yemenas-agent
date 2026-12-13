import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createYamnaApp } from '../app.factory';
import { NotificationChannelService } from '../kernel/messaging.adapters';

describe('Phase 2B — Message Requests Lifecycle, Privacy Policy Matrix (PD-02/PD-04), Explicit Acceptance (R-12) & BOLA/Security Guards', () => {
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

  async function createVerifiedUser(username: string, fullName: string, email: string) {
    const password = 'StrongPassword#2026!';
    const reg = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        fullName,
        username,
        email,
        password,
        birthDate: '1994-05-10',
        preferredLanguage: 'ar',
        acceptRules: true,
      })
      .expect(201);
    const emailToken = channels.getLatestEmail(email, 'email_verify')!.token;
    await request(app.getHttpServer())
      .post('/api/v1/auth/verify/email/confirm')
      .send({ email, token: emailToken })
      .expect(200);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password })
      .expect(200);
    return { id: reg.body.data.user.id as string, token: login.body.data.accessToken as string };
  }

  test('1. Explicit acceptance only (R-12): recipient pending_request cannot auto-accept by replying (409), 3-message cap (PD-02), hidden readAt, and accept(markAsRead)', async () => {
    const sender = await createVerifiedUser('req_s1', 'مرسل طلبات', 'req_s1@yamna.ye');
    const recipient = await createVerifiedUser('req_r1', 'مستلم طلبات', 'req_r1@yamna.ye');

    // Sender sends 3 messages (1/3, 2/3, 3/3) to non-friend with default message_requests policy
    const m1 = await request(app.getHttpServer())
      .post(`/api/v1/messages/${recipient.id}`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: 'Request #1' })
      .expect(201);
    const convId = m1.body.meta.conversationId as string;
    expect(m1.body.meta.viewerRequestStatus).toBe('accepted');
    expect(m1.body.meta.peerRequestState).toBe('pending');
    expect(m1.body.meta.pendingMessagesCount).toBe(1);
    expect(m1.body.meta.pendingMessagesLimit).toBe(3);
    expect(m1.body.data.readAt).toBeNull();
    expect(m1.body.data.deliveryStatus).toBe('sent');

    // Recipient inbox MUST be empty (0); requests folder MUST show the pending request with canSend: false & MESSAGE_REQUEST_ACCEPTANCE_REQUIRED
    const recInbox = await request(app.getHttpServer())
      .get('/api/v1/conversations?folder=inbox')
      .set('Authorization', `Bearer ${recipient.token}`)
      .expect(200);
    expect(recInbox.body.data).toHaveLength(0);
    expect(recInbox.body.meta.unreadCount).toBe(0);
    expect(recInbox.body.meta.pendingRequestsCount).toBe(1);

    const recRequests = await request(app.getHttpServer())
      .get('/api/v1/conversations?folder=requests')
      .set('Authorization', `Bearer ${recipient.token}`)
      .expect(200);
    expect(recRequests.body.data).toHaveLength(1);
    expect(recRequests.body.data[0].viewerRequestStatus).toBe('pending_request');
    expect(recRequests.body.data[0].peerRequestState).toBe('accepted');
    expect(recRequests.body.data[0].canSend).toBe(false);
    expect(recRequests.body.data[0].sendBlockedReason).toBe('MESSAGE_REQUEST_ACCEPTANCE_REQUIRED');

    // R-12 CRITICAL: Recipient direct POST /messages before acceptance MUST fail with 409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED (NO auto-accept by reply!)
    const directReplyByPeer = await request(app.getHttpServer())
      .post(`/api/v1/messages/${sender.id}`)
      .set('Authorization', `Bearer ${recipient.token}`)
      .send({ bodyText: 'Trying to bypass accept button' })
      .expect(409);
    expect(directReplyByPeer.body.error.code).toBe('MESSAGE_REQUEST_ACCEPTANCE_REQUIRED');

    const directReplyByConv = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${recipient.token}`)
      .send({ bodyText: 'Trying to bypass via conv route' })
      .expect(409);
    expect(directReplyByConv.body.error.code).toBe('MESSAGE_REQUEST_ACCEPTANCE_REQUIRED');

    // Confirm 0 messages were inserted by recipient and status is still pending_request
    const threadCheck = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${recipient.token}`)
      .expect(200);
    expect(threadCheck.body.data).toHaveLength(1);
    expect(threadCheck.body.meta.viewerRequestStatus).toBe('pending_request');
    expect(threadCheck.body.meta.canSend).toBe(false);
    expect(threadCheck.body.meta.sendBlockedReason).toBe('MESSAGE_REQUEST_ACCEPTANCE_REQUIRED');

    // Sender sends #2 and #3; #4 hits 403 MESSAGE_REQUEST_PENDING_LIMIT
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: 'Request #2' })
      .expect(201);
    const m3 = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: 'Request #3' })
      .expect(201);
    expect(m3.body.meta.pendingMessagesCount).toBe(3);
    expect(m3.body.meta.canSend).toBe(false);
    expect(m3.body.meta.sendBlockedReason).toBe('MESSAGE_REQUEST_PENDING_LIMIT');

    const m4 = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: 'Request #4 blocked' })
      .expect(403);
    expect(m4.body.error.code).toBe('MESSAGE_REQUEST_PENDING_LIMIT');

    // Recipient explicitly accepts (default markAsRead: true) -> moves to inbox, zeroes unread, enables reply!
    const acc = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/accept`)
      .set('Authorization', `Bearer ${recipient.token}`)
      .send({})
      .expect(200);
    expect(acc.body.data.viewerRequestStatus).toBe('accepted');
    expect(acc.body.data.markedCount).toBe(3);
    expect(acc.body.data.unreadCount).toBe(0);

    // Now recipient CAN reply and sender CAN send #4!
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${recipient.token}`)
      .send({ bodyText: 'Accepted reply!' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: 'Message #4 now allowed!' })
      .expect(201);
  });

  test('2. Rejection privacy (passive declined masking on GET, 403 MESSAGE_REQUEST_DECLINED on POST) & automatic friendship promotion', async () => {
    const sender = await createVerifiedUser('rej_s', 'مرسل مرفوض', 'rej_s@yamna.ye');
    const recipient = await createVerifiedUser('rej_r', 'رافض الطلب', 'rej_r@yamna.ye');

    const m1 = await request(app.getHttpServer())
      .post(`/api/v1/messages/${recipient.id}`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: 'Hello stranger' })
      .expect(201);
    const convId = m1.body.meta.conversationId as string;

    // Recipient rejects the request
    const rej = await request(app.getHttpServer())
      .post(`/api/v1/messages/requests/${sender.id}/reject`)
      .set('Authorization', `Bearer ${recipient.token}`)
      .expect(200);
    expect(rej.body.data.viewerRequestStatus).toBe('declined');

    // Requests folder is now empty for recipient
    const reqsAfter = await request(app.getHttpServer())
      .get('/api/v1/messages/requests')
      .set('Authorization', `Bearer ${recipient.token}`)
      .expect(200);
    expect(reqsAfter.body.data).toHaveLength(0);
    expect(reqsAfter.body.meta.pendingRequestsCount).toBe(0);

    // Passive GET by sender MUST NOT expose 'declined' (masks as peerRequestState: 'pending', sendBlockedReason !== DECLINED)
    const senderThread = await request(app.getHttpServer())
      .get(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${sender.token}`)
      .expect(200);
    expect(senderThread.body.meta.peerRequestState).toBe('pending');
    expect(senderThread.body.meta.sendBlockedReason).toBeNull();

    // Actual POST by sender fails with 403 MESSAGE_REQUEST_DECLINED
    const blockedRetry = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: 'After reject' })
      .expect(403);
    expect(blockedRetry.body.error.code).toBe('MESSAGE_REQUEST_DECLINED');

    // Now they become friends -> automatic promotion lifts 'declined' to 'accepted'!
    const fr = await request(app.getHttpServer())
      .post('/api/v1/friends/requests')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ targetUserId: recipient.id })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/friends/requests/${fr.body.data.requestId}/accept`)
      .set('Authorization', `Bearer ${recipient.token}`)
      .expect(200);

    // Immediately visible in recipient inbox as accepted without extra DB write on GET
    const recInbox = await request(app.getHttpServer())
      .get('/api/v1/conversations?folder=inbox')
      .set('Authorization', `Bearer ${recipient.token}`)
      .expect(200);
    expect(recInbox.body.data.some((c: { conversationId: string }) => c.conversationId === convId)).toBe(true);

    // Sending now succeeds and promotes persisted rows to 'accepted'
    const postFriendMsg = await request(app.getHttpServer())
      .post(`/api/v1/conversations/${convId}/messages`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ bodyText: 'We are friends now!' })
      .expect(201);
    expect(postFriendMsg.body.meta.viewerRequestStatus).toBe('accepted');
    expect(postFriendMsg.body.meta.peerRequestState).toBe('accepted');
  });

  test('3. Adversarial security matrix: BOLA/IDOR (404), self-message (409), mass assignment/spoofing (400), bilateral blocks (404) & friends_only (403)', async () => {
    const alice = await createVerifiedUser('sec_alice', 'أليس أمان', 'sec_alice@yamna.ye');
    const bob = await createVerifiedUser('sec_bob', 'بوب أمان', 'sec_bob@yamna.ye');
    const attacker = await createVerifiedUser('sec_mallory', 'مهاجم أمان', 'sec_mallory@yamna.ye');

    // Self-message forbidden -> 409 SELF_MESSAGE_FORBIDDEN
    const selfRes = await request(app.getHttpServer())
      .post(`/api/v1/messages/${alice.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'Talking to myself' })
      .expect(409);
    expect(selfRes.body.error.code).toBe('SELF_MESSAGE_FORBIDDEN');

    // Friends-only policy blocks non-friend before creating any conversation
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ whoCanMessage: 'friends_only' })
      .expect(200);

    const foErr = await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'Non-friend blocked' })
      .expect(403);
    expect(foErr.body.error.code).toBe('MESSAGING_FRIENDS_ONLY');

    // Switch Bob to everyone so Alice & Bob create a real conversation
    await request(app.getHttpServer())
      .patch('/api/v1/privacy')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ whoCanMessage: 'everyone' })
      .expect(200);

    const dm = await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'Private Alice-Bob secret' })
      .expect(201);
    const convId = dm.body.meta.conversationId as string;

    // BOLA / IDOR: Attacker tries EVERY endpoint on Alice-Bob conversation -> indistinguishable 404 CONVERSATION_NOT_FOUND
    for (const reqP of [
      request(app.getHttpServer()).get(`/api/v1/conversations/${convId}/messages`).set('Authorization', `Bearer ${attacker.token}`),
      request(app.getHttpServer()).post(`/api/v1/conversations/${convId}/messages`).set('Authorization', `Bearer ${attacker.token}`).send({ bodyText: 'Inject' }),
      request(app.getHttpServer()).post(`/api/v1/conversations/${convId}/read`).set('Authorization', `Bearer ${attacker.token}`).send({ lastReadMessageId: dm.body.data.id }),
      request(app.getHttpServer()).post(`/api/v1/conversations/${convId}/accept`).set('Authorization', `Bearer ${attacker.token}`).send({}),
      request(app.getHttpServer()).post(`/api/v1/conversations/${convId}/reject`).set('Authorization', `Bearer ${attacker.token}`),
    ]) {
      const r = await reqP.expect(404);
      expect(r.body.error.code).toBe('CONVERSATION_NOT_FOUND');
    }

    // Mass assignment / sender spoofing rejected with 400 VALIDATION_ERROR
    await request(app.getHttpServer())
      .post(`/api/v1/messages/${bob.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ bodyText: 'Spoof attempt', senderUserId: bob.id })
      .expect(400);

    // Unauthenticated access rejected with 401
    await request(app.getHttpServer()).get('/api/v1/conversations').expect(401);

    // Bilateral block hides conversation from BOTH sides' inbox & unreadCount and yields indistinguishable 404 USER_NOT_FOUND
    await request(app.getHttpServer())
      .post(`/api/v1/blocks/${alice.id}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(201);

    const aliceInboxAfterBlock = await request(app.getHttpServer())
      .get('/api/v1/conversations')
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(aliceInboxAfterBlock.body.data).toHaveLength(0);

    const bobInboxAfterBlock = await request(app.getHttpServer())
      .get('/api/v1/conversations')
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(bobInboxAfterBlock.body.data).toHaveLength(0);
    expect(bobInboxAfterBlock.body.meta.unreadCount).toBe(0);

    for (const blockedP of [
      request(app.getHttpServer()).get(`/api/v1/messages/${bob.id}`).set('Authorization', `Bearer ${alice.token}`),
      request(app.getHttpServer()).post(`/api/v1/messages/${bob.id}`).set('Authorization', `Bearer ${alice.token}`).send({ bodyText: 'Blocked' }),
      request(app.getHttpServer()).get(`/api/v1/conversations/${convId}/messages`).set('Authorization', `Bearer ${alice.token}`),
      request(app.getHttpServer()).post(`/api/v1/conversations/${convId}/read`).set('Authorization', `Bearer ${bob.token}`).send({ lastReadMessageId: dm.body.data.id }),
    ]) {
      const r = await blockedP.expect(404);
      expect(r.body.error.code).toBe('USER_NOT_FOUND');
    }
  });
});
