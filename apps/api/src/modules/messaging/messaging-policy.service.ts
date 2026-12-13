import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import { AppConfig } from '../../kernel/config';
import { APP_CONFIG } from '../../kernel/crypto.service';
import { DbExecutor } from '../../kernel/database.service';
import { AppError, Errors } from '../../kernel/errors';
import { RateLimitService } from '../../kernel/rate-limit.service';
import { AuthContext } from '../../kernel/request-context';
import { AuthorizationService } from '../authorization/authorization.service';
import {
  DEFAULT_PRIVACY_SETTINGS,
  PrivacySettings,
  RebacService,
  RelationshipSnapshot,
  TargetUser,
} from '../authorization/rebac.service';
import { MessagingRepository } from './messaging.repository';
import {
  ANONYMIZED_USER_DISPLAY_NAME,
  buildDirectPairKey,
  ConversationRow,
  MESSAGE_REQUEST_DAILY_LIMIT,
  MESSAGE_REQUEST_DAILY_WINDOW_SECONDS,
  MESSAGE_REQUEST_PENDING_LIMIT,
  MESSAGING_BURST_LIMIT,
  MESSAGING_BURST_WINDOW_SECONDS,
  MESSAGING_HOURLY_LIMIT,
  MESSAGING_HOURLY_WINDOW_SECONDS,
  ParticipantRequestStatus,
  ParticipantRow,
} from './messaging.types';

export interface ResolvedDirectPeerPolicy {
  target: TargetUser;
  relationship: RelationshipSnapshot;
  targetPrivacy: PrivacySettings;
}

export interface ResolvedConversationAccess {
  conversation: ConversationRow;
  viewerRow: ParticipantRow;
  peerRow: ParticipantRow;
  peer: TargetUser;
  relationship: RelationshipSnapshot;
  peerPrivacy: PrivacySettings;
}

export function conversationNotFoundError(): AppError {
  return new AppError({
    statusCode: HttpStatus.NOT_FOUND,
    code: 'CONVERSATION_NOT_FOUND',
    message: 'Conversation not found.',
    messageAr: 'المحادثة غير موجودة.',
  });
}

export function invalidReadWatermarkError(): AppError {
  return new AppError({
    statusCode: HttpStatus.BAD_REQUEST,
    code: 'INVALID_READ_WATERMARK',
    message: 'The specified lastReadMessageId is invalid for this conversation.',
    messageAr: 'معرّف الرسالة المقروءة غير صالح لهذه المحادثة.',
  });
}

/**
 * Central Messaging Security & Policy Gate (02 §3.2):
 *  - Account lifecycle enforcement (AuthorizationService)
 *  - Bilateral blocks & target visibility (RebacService)
 *  - Approved PD-04 Option A (`friends_only` asymmetric enforcement)
 *  - R-12 Explicit Acceptance Only (`409 MESSAGE_REQUEST_ACCEPTANCE_REQUIRED`)
 *  - R-15 Isolated Messaging Rate Limits (`messaging_rate_limits` ONLY)
 */
@Injectable()
export class MessagingPolicyService {
  constructor(
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
    @Inject(RebacService) private readonly rebac: RebacService,
    @Inject(RateLimitService) private readonly rateLimiter: RateLimitService,
    @Inject(MessagingRepository) private readonly repo: MessagingRepository,
    @Optional() @Inject(APP_CONFIG) private readonly config?: AppConfig,
  ) {}

  private sanitizeAnonymizedPeer(target: TargetUser): TargetUser {
    return {
      ...target,
      fullName: ANONYMIZED_USER_DISPLAY_NAME,
      avatarMediaId: null,
      coverMediaId: null,
      bio: null,
      city: null,
      workTitle: null,
      websiteUrl: null,
    };
  }

  private emptyRelationship(): RelationshipSnapshot {
    return {
      isSelf: false,
      viewerBlockedTarget: false,
      targetBlockedViewer: false,
      isFriend: false,
      viewerFollowStatus: 'none',
      targetFollowStatus: 'none',
      friendRequest: null,
    };
  }

  assertAccountCanRead(auth: AuthContext): void {
    this.authz.assertAccountCanPerform(auth, 'read');
  }

  assertAccountCanWrite(auth: AuthContext): void {
    this.authz.assertAccountCanPerform(auth, 'write');
  }

  assertAccountCanSafety(auth: AuthContext): void {
    this.authz.assertAccountCanPerform(auth, 'safety');
  }

  assertAccountCanPerformDelete(auth: AuthContext, scope: 'self' | 'everyone'): void {
    this.authz.assertAccountCanPerform(auth, scope === 'self' ? 'read' : 'write');
  }

  async getUserPrivacySettings(userId: string, exec?: DbExecutor): Promise<PrivacySettings> {
    return this.rebac.getPrivacySettings(userId, exec);
  }

  assertNotSelfTarget(viewerUserId: string, targetUserId: string): void {
    if (viewerUserId === targetUserId) {
      throw Errors.conflict(
        'SELF_MESSAGE_FORBIDDEN',
        'You cannot message yourself.',
        'لا يمكنك مراسلة نفسك.',
      );
    }
  }

  async resolveDirectPeer(
    viewerUserId: string,
    peerUserId: string,
    exec?: DbExecutor,
  ): Promise<ResolvedDirectPeerPolicy> {
    this.assertNotSelfTarget(viewerUserId, peerUserId);
    const found = await this.rebac.findUserById(peerUserId, exec);
    const { target, relationship } = await this.rebac.resolveVisibleTarget(viewerUserId, found, exec);
    const targetPrivacy = await this.rebac.getPrivacySettings(target.id, exec);
    return { target, relationship, targetPrivacy };
  }

  /**
   * Approved PD-01 Option A (REV-02): Resolves a peer allowing read-only historical access
   * to a `deleted_anonymized` peer ONLY when a prior accepted direct conversation already exists
   * between viewer and peer (and neither party is blocked). Strangers probing a deleted user ID
   * still receive uniform `404 USER_NOT_FOUND`.
   */
  async resolveDirectPeerForHistoricalAccess(
    viewerUserId: string,
    peerUserId: string,
    exec?: DbExecutor,
  ): Promise<ResolvedDirectPeerPolicy> {
    this.assertNotSelfTarget(viewerUserId, peerUserId);
    const found = await this.rebac.findUserById(peerUserId, exec);
    if (found && found.accountStatus === 'deleted_anonymized') {
      const blocked = await this.rebac.isBlockedEitherWay(viewerUserId, found.id, exec);
      if (blocked) {
        throw Errors.userNotFound();
      }
      const pairKey = buildDirectPairKey(viewerUserId, found.id);
      const existingConv = await this.repo.findDirectConversationByPairKey(pairKey, exec);
      if (existingConv && existingConv.last_message_id !== null) {
        const participants = await this.repo.findConversationParticipants(String(existingConv.id), exec);
        const viewerRow = participants.find((p) => String(p.user_id) === viewerUserId);
        const peerRow = participants.find((p) => String(p.user_id) === found.id);
        if (viewerRow?.request_status === 'accepted' && peerRow?.request_status === 'accepted') {
          return {
            target: this.sanitizeAnonymizedPeer(found),
            relationship: this.emptyRelationship(),
            targetPrivacy: { ...DEFAULT_PRIVACY_SETTINGS },
          };
        }
      }
      throw Errors.userNotFound();
    }

    const { target, relationship } = await this.rebac.resolveVisibleTarget(viewerUserId, found, exec);
    const targetPrivacy = await this.rebac.getPrivacySettings(target.id, exec);
    return { target, relationship, targetPrivacy };
  }

  /**
   * Fail-Closed BOLA/IDOR gate for `/conversations/:conversationId/*` routes.
   * Non-existent conversations and non-member viewers yield identical `404 CONVERSATION_NOT_FOUND`.
   * Blocked or non-visible peers yield indistinguishable `404 USER_NOT_FOUND`.
   * When `allowAnonymizedPeer` is true (PD-01 Option A), historical accepted conversations
   * with a `deleted_anonymized` peer remain readable in read-only mode (`CONVERSATION_READ_ONLY`).
   */
  async resolveDirectConversationAccess(
    viewerUserId: string,
    conversationId: string,
    exec?: DbExecutor,
    options?: { allowAnonymizedPeer?: boolean },
  ): Promise<ResolvedConversationAccess> {
    const conversation = await this.repo.findConversationById(conversationId, exec);
    if (!conversation || conversation.conversation_type !== 'direct') {
      throw conversationNotFoundError();
    }

    const participants = await this.repo.findConversationParticipants(conversationId, exec);
    const viewerRow = participants.find((p) => String(p.user_id) === viewerUserId);
    if (!viewerRow || viewerRow.peer_user_id === null) {
      throw conversationNotFoundError();
    }
    const peerId = String(viewerRow.peer_user_id);
    const peerRow = participants.find((p) => String(p.user_id) === peerId);
    if (!peerRow) {
      throw conversationNotFoundError();
    }

    const foundPeer = await this.rebac.findUserById(peerId, exec);
    if (options?.allowAnonymizedPeer && foundPeer && foundPeer.accountStatus === 'deleted_anonymized') {
      const blocked = await this.rebac.isBlockedEitherWay(viewerUserId, foundPeer.id, exec);
      if (
        blocked ||
        conversation.last_message_id === null ||
        viewerRow.request_status !== 'accepted' ||
        peerRow.request_status !== 'accepted'
      ) {
        throw Errors.userNotFound();
      }
      return {
        conversation,
        viewerRow,
        peerRow,
        peer: this.sanitizeAnonymizedPeer(foundPeer),
        relationship: this.emptyRelationship(),
        peerPrivacy: { ...DEFAULT_PRIVACY_SETTINGS },
      };
    }

    const { target: peer, relationship } = await this.rebac.resolveVisibleTarget(viewerUserId, foundPeer, exec);
    const peerPrivacy = await this.rebac.getPrivacySettings(peer.id, exec);

    return { conversation, viewerRow, peerRow, peer, relationship, peerPrivacy };
  }

  /**
   * Pre-transaction send eligibility check:
   *  - Approved PD-01 Option A (REV-02): historical anonymized threads reject sends with 403 CONVERSATION_READ_ONLY.
   *  - Approved PD-04 Option A: asymmetric friends_only blocks both new and historical conversations
   *    when recipient sets friends_only and is not a friend.
   */
  assertRecipientPolicyAllowsSend(resolved: ResolvedDirectPeerPolicy): void {
    if (resolved.target.accountStatus === 'deleted_anonymized') {
      throw Errors.forbidden(
        'CONVERSATION_READ_ONLY',
        'This conversation is read-only because the other account was deleted.',
        'هذه المحادثة للقراءة فقط لأن الحساب الآخر محذوف.',
      );
    }

    if (resolved.targetPrivacy.whoCanMessage === 'friends_only' && !resolved.relationship.isFriend) {
      throw Errors.forbidden(
        'MESSAGING_FRIENDS_ONLY',
        'This user only accepts messages from friends.',
        'هذا المستخدم يستقبل الرسائل من الأصدقاء فقط.',
      );
    }
  }

  determineInitialRecipientStatus(resolved: ResolvedDirectPeerPolicy): ParticipantRequestStatus {
    if (resolved.relationship.isFriend || resolved.targetPrivacy.whoCanMessage === 'everyone') {
      return 'accepted';
    }
    return 'pending_request';
  }

  /**
   * Enforces explicit request acceptance (R-12), declined block, and pending message cap (PD-02)
   * under the conversation FOR UPDATE lock, strictly AFTER second idempotency lookup and BEFORE quota consumption.
   */
  assertParticipantStateAllowsSend(params: {
    viewerStatus: ParticipantRequestStatus;
    peerStatus: ParticipantRequestStatus;
    isFriend: boolean;
    senderPendingMessagesCount: number;
  }): void {
    if (params.isFriend) return;

    // R-12: Recipient of pending_request MUST explicitly call POST /accept first (no auto-accept by reply)
    if (params.viewerStatus === 'pending_request') {
      throw Errors.conflict(
        'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED',
        'You must accept the message request before replying or marking messages as read.',
        'يجب قبول طلب المراسلة أولًا قبل الرد أو تعليم الرسائل كمقروءة.',
      );
    }

    if (params.viewerStatus === 'declined' || params.peerStatus === 'declined') {
      throw Errors.forbidden(
        'MESSAGE_REQUEST_DECLINED',
        'Cannot send message because the message request was declined.',
        'تعذّر إرسال الرسالة لأن طلب المراسلة مرفوض.',
      );
    }

    if (
      params.peerStatus === 'pending_request' &&
      params.senderPendingMessagesCount >= MESSAGE_REQUEST_PENDING_LIMIT
    ) {
      throw Errors.forbidden(
        'MESSAGE_REQUEST_PENDING_LIMIT',
        `You have reached the maximum of ${MESSAGE_REQUEST_PENDING_LIMIT} messages before the recipient accepts your request.`,
        'وصلت إلى الحد الأقصى للرسائل قبل قبول طلب المراسلة.',
      );
    }
  }

  assertCanMarkRead(viewerStatus: ParticipantRequestStatus, isFriend: boolean): void {
    if (!isFriend && viewerStatus !== 'accepted') {
      throw Errors.conflict(
        'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED',
        'You must accept the message request before replying or marking messages as read.',
        'يجب قبول طلب المراسلة أولًا قبل الرد أو تعليم الرسائل كمقروءة.',
      );
    }
  }

  /**
   * Consumes isolated messaging quotas in deterministic canonical order (burst -> hourly -> req_daily)
   * strictly inside the enclosing `SAVEPOINT sp_msg_quota_insert` on `messaging_rate_limits` (R-15).
   */
  async consumeSendQuotas(
    tx: DbExecutor,
    senderUserId: string,
    isNewPendingRequest: boolean,
  ): Promise<void> {
    const limits = this.config?.messagingRateLimits;
    const burstMax = limits?.burstMax ?? MESSAGING_BURST_LIMIT;
    const burstWindowSeconds = limits?.burstWindowSeconds ?? MESSAGING_BURST_WINDOW_SECONDS;
    const hourlyMax = limits?.hourlyMax ?? MESSAGING_HOURLY_LIMIT;
    const hourlyWindowSeconds = limits?.hourlyWindowSeconds ?? MESSAGING_HOURLY_WINDOW_SECONDS;
    const requestDailyMax = limits?.requestDailyMax ?? MESSAGE_REQUEST_DAILY_LIMIT;
    const requestDailyWindowSeconds =
      limits?.requestDailyWindowSeconds ?? MESSAGE_REQUEST_DAILY_WINDOW_SECONDS;

    await this.rateLimiter.assertAndConsumeMessagingQuota(tx, {
      bucketKey: `msg:burst:${senderUserId}`,
      maxCount: burstMax,
      windowSeconds: burstWindowSeconds,
      errorCode: 'MESSAGING_RATE_LIMITED',
      messages: {
        en: 'Messaging burst rate limit exceeded. Please slow down and try again shortly.',
        ar: 'تم تجاوز معدل إرسال الرسائل المسموح به. يرجى المحاولة لاحقًا.',
      },
    });

    await this.rateLimiter.assertAndConsumeMessagingQuota(tx, {
      bucketKey: `msg:hourly:${senderUserId}`,
      maxCount: hourlyMax,
      windowSeconds: hourlyWindowSeconds,
      errorCode: 'MESSAGING_HOURLY_LIMIT_EXCEEDED',
      messages: {
        en: 'Hourly messaging limit exceeded. Please wait before sending more messages.',
        ar: 'تم بلوغ الحد الساعي لإرسال الرسائل. يرجى الانتظار.',
      },
    });

    if (isNewPendingRequest) {
      await this.rateLimiter.assertAndConsumeMessagingQuota(tx, {
        bucketKey: `msg:req_daily:${senderUserId}`,
        maxCount: requestDailyMax,
        windowSeconds: requestDailyWindowSeconds,
        errorCode: 'MESSAGE_REQUEST_DAILY_LIMIT',
        messages: {
          en: 'Daily limit for new message requests exceeded.',
          ar: 'تم بلوغ الحد اليومي لطلبات المراسلة الجديدة.',
        },
      });
    }
  }
}
