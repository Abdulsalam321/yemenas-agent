import { loadConfig } from '../kernel/config';
import {
  parseListConversationsQuery,
  parseListMessagesQuery,
  resolveIdempotencyKey,
  sendMessageSchema,
  markReadByConversationSchema,
  markReadByPeerSchema,
  acceptRequestSchema,
} from '../modules/messaging/messaging.schemas';
import {
  buildDirectPairKey,
  decodeConversationCursor,
  deriveMessageReadState,
  encodeConversationCursor,
  evaluateConversationCapabilities,
  sanitizePeerRequestState,
} from '../modules/messaging/messaging.types';

describe('Phase 2B Unit Tests — Messaging Schemas, Cursors, Privacy Derivation & Policy Evaluators', () => {
  test('1. buildDirectPairKey is symmetric and BigInt-safe beyond Number.MAX_SAFE_INTEGER', () => {
    expect(buildDirectPairKey('42', '7')).toBe('7:42');
    expect(buildDirectPairKey('7', '42')).toBe('7:42');
    // 18-digit BIGINT IDs exceeding 2^53 - 1
    expect(buildDirectPairKey('900719925474099301', '900719925474099300')).toBe(
      '900719925474099300:900719925474099301',
    );
  });

  test('2. Conversation cursor encode/decode round-trips cleanly and rejects tampered cursors', () => {
    const raw = encodeConversationCursor({
      lastActivityAt: '2026-11-23T01:02:03.000Z',
      conversationId: '104999',
    });
    expect(decodeConversationCursor(raw)).toEqual({
      lastActivityAt: '2026-11-23T01:02:03.000Z',
      conversationId: '104999',
    });

    expect(() => decodeConversationCursor('not-valid-base64url!!!')).toThrow();
    expect(() =>
      decodeConversationCursor(Buffer.from(JSON.stringify({ lastActivityAt: 'bad-date', conversationId: '1' })).toString('base64url')),
    ).toThrow();
    expect(() =>
      decodeConversationCursor(Buffer.from(JSON.stringify({ lastActivityAt: '2026-11-23T00:00:00.000Z', conversationId: '1; DROP TABLE messages' })).toString('base64url')),
    ).toThrow();
  });

  test('3. Strict Zod schemas reject mass assignment, empty/oversized bodies, unbounded pagination & combined beforeId+sinceId', () => {
    expect(sendMessageSchema.parse({ bodyText: '  مرحبا  ' })).toEqual({ bodyText: 'مرحبا' });
    expect(() => sendMessageSchema.parse({ bodyText: '   ' })).toThrow();
    expect(() => sendMessageSchema.parse({ bodyText: 'a'.repeat(2001) })).toThrow();
    // Mass assignment / sender spoofing rejected (.strict())
    expect(() => sendMessageSchema.parse({ bodyText: 'hi', senderUserId: '999' })).toThrow();
    expect(() => sendMessageSchema.parse({ bodyText: 'hi', requestStatus: 'accepted' })).toThrow();

    expect(() => markReadByConversationSchema.parse({})).toThrow();
    expect(markReadByConversationSchema.parse({ lastReadMessageId: '123' })).toEqual({ lastReadMessageId: '123' });
    expect(() => markReadByConversationSchema.parse({ lastReadMessageId: '123', extra: true })).toThrow();
    expect(markReadByPeerSchema.parse({})).toEqual({});
    expect(acceptRequestSchema.parse({})).toEqual({ markAsRead: true });
    expect(acceptRequestSchema.parse({ markAsRead: false })).toEqual({ markAsRead: false });

    // Pagination bounds & mutual exclusion
    expect(parseListConversationsQuery({})).toMatchObject({ folder: 'inbox', limit: 25, unreadOnly: false });
    expect(() => parseListConversationsQuery({ limit: '51' })).toThrow();
    expect(() => parseListConversationsQuery({ limit: '0' })).toThrow();
    expect(() => parseListConversationsQuery({ folder: 'spam' })).toThrow();
    expect(() => parseListConversationsQuery({ q: 'x'.repeat(81) })).toThrow();

    expect(parseListMessagesQuery({})).toEqual({ limit: 40, beforeId: null, sinceId: null });
    expect(parseListMessagesQuery({ sinceId: '50' })).toEqual({ limit: 100, beforeId: null, sinceId: '50' });
    expect(() => parseListMessagesQuery({ limit: '101' })).toThrow();
    expect(() => parseListMessagesQuery({ beforeId: '100', sinceId: '50' })).toThrow();
  });

  test('4. resolveIdempotencyKey enforces valid format and rejects body/header mismatch', () => {
    expect(resolveIdempotencyKey('client-msg-001', undefined)).toBe('client-msg-001');
    expect(resolveIdempotencyKey(undefined, 'header-msg-002')).toBe('header-msg-002');
    expect(resolveIdempotencyKey('same-key-003', 'same-key-003')).toBe('same-key-003');
    expect(resolveIdempotencyKey(undefined, undefined)).toBeNull();
    expect(() => resolveIdempotencyKey('key-aaaa-001', 'key-bbbb-002')).toThrow();
    expect(() => resolveIdempotencyKey(undefined, 'short')).toThrow();
    expect(() => resolveIdempotencyKey(undefined, 'bad space key!!')).toThrow();
  });

  test('5. deriveMessageReadState hides receipts on unaccepted/declined requests and preserves legacy_read_at', () => {
    // Hidden on pending_request and declined regardless of watermark or legacy timestamp
    expect(
      deriveMessageReadState({
        messageId: '10',
        legacyReadAt: '2026-01-01T00:00:00.000Z',
        recipientRequestStatus: 'pending_request',
        recipientLastReadMessageId: '100',
        recipientLastReadAt: '2026-01-02T00:00:00.000Z',
      }),
    ).toEqual({ readAt: null, deliveryStatus: 'sent' });

    expect(
      deriveMessageReadState({
        messageId: '10',
        legacyReadAt: null,
        recipientRequestStatus: 'declined',
        recipientLastReadMessageId: '100',
        recipientLastReadAt: '2026-01-02T00:00:00.000Z',
      }),
    ).toEqual({ readAt: null, deliveryStatus: 'sent' });

    // Accepted + legacy_read_at preserved verbatim over later watermark timestamp
    expect(
      deriveMessageReadState({
        messageId: '10',
        legacyReadAt: '2026-01-01T08:00:00.000Z',
        recipientRequestStatus: 'accepted',
        recipientLastReadMessageId: '20',
        recipientLastReadAt: '2026-01-05T12:00:00.000Z',
      }),
    ).toEqual({ readAt: '2026-01-01T08:00:00.000Z', deliveryStatus: 'read' });

    // Accepted + new message (legacyReadAt=null) checked against watermark
    expect(
      deriveMessageReadState({
        messageId: '20',
        legacyReadAt: null,
        recipientRequestStatus: 'accepted',
        recipientLastReadMessageId: '20',
        recipientLastReadAt: '2026-01-05T12:00:00.000Z',
      }),
    ).toEqual({ readAt: '2026-01-05T12:00:00.000Z', deliveryStatus: 'read' });

    expect(
      deriveMessageReadState({
        messageId: '21',
        legacyReadAt: null,
        recipientRequestStatus: 'accepted',
        recipientLastReadMessageId: '20',
        recipientLastReadAt: '2026-01-05T12:00:00.000Z',
      }),
    ).toEqual({ readAt: null, deliveryStatus: 'sent' });
  });

  test('6. evaluateConversationCapabilities enforces R-12, PD-04 Option A, PD-02 cap, and passive declined hiding', () => {
    expect(sanitizePeerRequestState('accepted')).toBe('accepted');
    expect(sanitizePeerRequestState('pending_request')).toBe('pending');
    expect(sanitizePeerRequestState('declined')).toBe('pending');

    // Restricted account
    expect(
      evaluateConversationCapabilities({
        viewerAccountStatus: 'restricted',
        viewerRequestStatus: 'accepted',
        peerRequestStatus: 'accepted',
        isFriend: true,
        peerWhoCanMessage: 'everyone',
        pendingMessagesCount: 0,
      }),
    ).toEqual({ canSend: false, sendBlockedReason: 'ACCOUNT_RESTRICTED', peerCanReceiveTyping: false });

    // R-12 recipient must explicitly accept first
    expect(
      evaluateConversationCapabilities({
        viewerAccountStatus: 'active',
        viewerRequestStatus: 'pending_request',
        peerRequestStatus: 'accepted',
        isFriend: false,
        peerWhoCanMessage: 'message_requests',
        pendingMessagesCount: 0,
      }),
    ).toEqual({
      canSend: false,
      sendBlockedReason: 'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED',
      peerCanReceiveTyping: false,
    });

    // PD-04 Option A: historical friends_only blocks non-friend send
    expect(
      evaluateConversationCapabilities({
        viewerAccountStatus: 'active',
        viewerRequestStatus: 'accepted',
        peerRequestStatus: 'accepted',
        isFriend: false,
        peerWhoCanMessage: 'friends_only',
        pendingMessagesCount: 0,
      }),
    ).toEqual({ canSend: false, sendBlockedReason: 'MESSAGING_FRIENDS_ONLY', peerCanReceiveTyping: false });

    // Pending cap 3/3
    expect(
      evaluateConversationCapabilities({
        viewerAccountStatus: 'active',
        viewerRequestStatus: 'accepted',
        peerRequestStatus: 'pending_request',
        isFriend: false,
        peerWhoCanMessage: 'message_requests',
        pendingMessagesCount: 3,
      }),
    ).toEqual({ canSend: false, sendBlockedReason: 'MESSAGE_REQUEST_PENDING_LIMIT', peerCanReceiveTyping: false });

    // Passive declined hiding on GET (does NOT expose MESSAGE_REQUEST_DECLINED passively)
    expect(
      evaluateConversationCapabilities({
        viewerAccountStatus: 'active',
        viewerRequestStatus: 'accepted',
        peerRequestStatus: 'declined',
        isFriend: false,
        peerWhoCanMessage: 'message_requests',
        pendingMessagesCount: 1,
      }),
    ).toEqual({ canSend: true, sendBlockedReason: null, peerCanReceiveTyping: false });

    // REV-02 / PD-01 Option A: Historical accepted conversation with deleted_anonymized peer is read-only
    expect(
      evaluateConversationCapabilities({
        viewerAccountStatus: 'active',
        peerAccountStatus: 'deleted_anonymized',
        viewerRequestStatus: 'accepted',
        peerRequestStatus: 'accepted',
        isFriend: false,
        peerWhoCanMessage: 'everyone',
        pendingMessagesCount: 0,
      }),
    ).toEqual({ canSend: false, sendBlockedReason: 'CONVERSATION_READ_ONLY', peerCanReceiveTyping: false });
  });

  test('7. REV-04c / CHAT-DEC-08: AppConfig exposes approved configurable messaging & calling rate-limit defaults', () => {
    const cfg = loadConfig({ nodeEnv: 'test' });
    expect(cfg.messagingRateLimits).toEqual({
      burstMax: 20,
      burstWindowSeconds: 60,
      hourlyMax: 300,
      hourlyWindowSeconds: 3600,
      requestDailyMax: 10,
      requestDailyWindowSeconds: 86400,
      callInviteMinuteMax: 5,
      callInviteHourlyMax: 30,
    });

    const custom = loadConfig({
      nodeEnv: 'test',
      messagingRateLimits: {
        ...cfg.messagingRateLimits,
        burstMax: 15,
        hourlyMax: 200,
      },
    });
    expect(custom.messagingRateLimits.burstMax).toBe(15);
    expect(custom.messagingRateLimits.hourlyMax).toBe(200);
  });
});
