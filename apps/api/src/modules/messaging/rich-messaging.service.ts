import { Inject, Injectable } from '@nestjs/common';
import { normalizeArabic } from '../../kernel/text';
import { DatabaseService, DbExecutor } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { AuthContext } from '../../kernel/request-context';
import { AuthorizationService } from '../authorization/authorization.service';
import { MessagesService } from './messages.service';
import { MessagingEventsService } from './messaging-events.service';
import { conversationNotFoundError, MessagingPolicyService } from './messaging-policy.service';
import { MessagingRepository } from './messaging.repository';
import {
  MAX_FORWARD_TARGETS_PER_CALL,
  MAX_PINNED_MESSAGES_PER_CONVERSATION,
  MESSAGE_DELETE_WINDOW_MS,
  MESSAGE_EDIT_WINDOW_MS,
  MessageKind,
  MessageReactionSummaryDto,
  PinnedMessageItemDto,
} from './messaging.types';

const SINGLE_EMOJI_PATTERN =
  /^(?:\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*|\p{Regional_Indicator}{2})$/u;

/**
 * Strict single-Unicode-emoji grapheme validator (CHAT-DEC-04 Option A).
 * Rejects arbitrary text, ASCII letters/digits, HTML, whitespace, multi-emoji strings, and > 32 UTF-8 bytes.
 */
export function isValidSingleEmoji(raw: string): boolean {
  if (!raw || raw.trim() !== raw) return false;
  const byteLen = Buffer.byteLength(raw, 'utf8');
  if (byteLen < 1 || byteLen > 32) return false;
  return SINGLE_EMOJI_PATTERN.test(raw);
}

/**
 * Phase 2E Rich Core Messaging & Moderation Service:
 *  - Edit message (15-min window per CHAT-DEC-03 + append-only `message_edits`)
 *  - Delete message (per-user `message_deletions` OR 15-min soft-delete tombstone honoring `has_legal_hold` & `CONF-01`)
 *  - Emoji reactions (1 active emoji per user per message per CHAT-DEC-04 Option A)
 *  - Forwarding (1..5 targets, full target policy/quota checks, zero original-sender leak!)
 *  - Conversation pinned messages (race-safe cap <= 5 under `conversations(id) FOR UPDATE`)
 *  - In-conversation Arabic-normalized message search (excludes deleted-for-self/everyone)
 *  - Per-user conversation preferences (`archived_at`, `muted_until`, `pinned_at`, synced to actor's devices ONLY)
 *  - Message moderation reports (atomic evidence snapshot + `has_legal_hold = TRUE` + RBAC moderator read)
 */
@Injectable()
export class RichMessagingService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(MessagingRepository) private readonly repo: MessagingRepository,
    @Inject(MessagingPolicyService) private readonly policy: MessagingPolicyService,
    @Inject(MessagingEventsService) private readonly events: MessagingEventsService,
    @Inject(MessagesService) private readonly messages: MessagesService,
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
  ) {}

  async editMessage(
    auth: AuthContext,
    conversationId: string,
    messageId: string,
    bodyText: string,
  ) {
    this.policy.assertAccountCanWrite(auth);
    const access = await this.policy.resolveDirectConversationAccess(auth.userId, conversationId);

    return this.db.transaction(async (tx) => {
      // Canonical lock order: conversations(id) -> messages(id)
      const conv = await this.repo.lockConversationById(conversationId, tx);
      if (!conv) throw conversationNotFoundError();
      await this.policy.resolveDirectPeer(auth.userId, access.peer.id, tx);

      const msgRes = await tx.query<{
        id: string | number;
        sender_user_id: string | number;
        message_type: MessageKind;
        body_text: string | null;
        edit_version: number;
        deleted_for_everyone_at: string | Date | null;
        created_at: string | Date;
      }>(
        `SELECT id, sender_user_id, message_type, body_text, edit_version, deleted_for_everyone_at, created_at
         FROM messages
         WHERE id = $1::bigint AND conversation_id = $2::bigint
         FOR UPDATE`,
        [messageId, conversationId],
      );
      if (msgRes.rows.length === 0) {
        throw Errors.notFound('Message not found.', 'الرسالة غير موجودة.');
      }
      const msg = msgRes.rows[0];
      if (String(msg.sender_user_id) !== auth.userId) {
        throw Errors.forbidden(
          'MESSAGE_EDIT_FORBIDDEN',
          'Only the message sender can edit this message.',
          'يمكن لمرسل الرسالة فقط تعديلها.',
        );
      }
      if (msg.deleted_for_everyone_at !== null) {
        throw Errors.conflict(
          'MESSAGE_DELETED',
          'Cannot edit a deleted message.',
          'لا يمكن تعديل رسالة محذوفة.',
        );
      }
      if (msg.message_type !== 'text') {
        throw Errors.conflict(
          'MESSAGE_NOT_EDITABLE',
          'Only text messages can be edited.',
          'يمكن تعديل الرسائل النصية فقط.',
        );
      }
      const ageMs = Date.now() - new Date(msg.created_at).getTime();
      if (ageMs > MESSAGE_EDIT_WINDOW_MS) {
        throw Errors.conflict(
          'MESSAGE_EDIT_WINDOW_EXPIRED',
          'Messages can only be edited within 15 minutes of sending.',
          'يمكن تعديل الرسائل خلال 15 دقيقة فقط من الإرسال.',
        );
      }

      const nextVersion = Number(msg.edit_version) + 1;
      await tx.query(
        `INSERT INTO message_edits (message_id, editor_user_id, previous_body_text, edit_version)
         VALUES ($1::bigint, $2::bigint, $3, $4)`,
        [messageId, auth.userId, msg.body_text ?? '', nextVersion],
      );

      const updRes = await tx.query<{ edited_at: string | Date }>(
        `UPDATE messages
         SET body_text = $2,
             body_normalized_ar = $3,
             edit_version = $4,
             edited_at = NOW()
         WHERE id = $1::bigint
         RETURNING edited_at`,
        [messageId, bodyText, normalizeArabic(bodyText), nextVersion],
      );
      const editedAt = new Date(updRes.rows[0].edited_at).toISOString();

      await this.events.publishMessageUpdatedAfterCommit(tx, {
        conversationId,
        messageId,
        actorUserId: auth.userId,
        peerUserId: access.peer.id,
        bodyText,
        editedAt,
        editVersion: nextVersion,
      });

      return {
        id: messageId,
        conversationId,
        senderUserId: auth.userId,
        recipientUserId: access.peer.id,
        bodyText,
        editedAt,
        editVersion: nextVersion,
      };
    });
  }

  async deleteMessage(
    auth: AuthContext,
    conversationId: string,
    messageId: string,
    scope: 'self' | 'everyone',
  ) {
    this.policy.assertAccountCanPerformDelete(auth, scope);
    const access = await this.policy.resolveDirectConversationAccess(
      auth.userId,
      conversationId,
      undefined,
      { allowAnonymizedPeer: scope === 'self' },
    );

    return this.db.transaction(async (tx) => {
      const conv = await this.repo.lockConversationById(conversationId, tx);
      if (!conv) throw conversationNotFoundError();

      const msgRes = await tx.query<{
        id: string | number;
        sender_user_id: string | number;
        message_type: MessageKind;
        deleted_for_everyone_at: string | Date | null;
        has_legal_hold: boolean;
        created_at: string | Date;
      }>(
        `SELECT id, sender_user_id, message_type, deleted_for_everyone_at, has_legal_hold, created_at
         FROM messages
         WHERE id = $1::bigint AND conversation_id = $2::bigint
         FOR UPDATE`,
        [messageId, conversationId],
      );
      if (msgRes.rows.length === 0) {
        throw Errors.notFound('Message not found.', 'الرسالة غير موجودة.');
      }
      const msg = msgRes.rows[0];

      if (scope === 'self') {
        const delRes = await tx.query<{ deleted_at: string | Date }>(
          `INSERT INTO message_deletions (message_id, user_id)
           VALUES ($1::bigint, $2::bigint)
           ON CONFLICT (message_id, user_id) DO UPDATE SET deleted_at = message_deletions.deleted_at
           RETURNING deleted_at`,
          [messageId, auth.userId],
        );
        const deletedAt = new Date(delRes.rows[0].deleted_at).toISOString();

        await this.events.publishMessageDeletedAfterCommit(tx, {
          conversationId,
          messageId,
          actorUserId: auth.userId,
          peerUserId: access.peer.id,
          scope: 'self',
          deletedAt,
        });

        return { messageId, scope: 'self' as const, deletedAt };
      }

      // scope === 'everyone': strict sender-only, 15-minute BR-MSG-03 window, NEVER physical DELETE!
      await this.policy.resolveDirectPeer(auth.userId, access.peer.id, tx);
      if (String(msg.sender_user_id) !== auth.userId) {
        throw Errors.forbidden(
          'MESSAGE_DELETE_FORBIDDEN',
          'Only the sender can delete a message for everyone.',
          'يمكن لمرسل الرسالة فقط حذفها لدى الجميع.',
        );
      }
      if (msg.deleted_for_everyone_at !== null) {
        return {
          messageId,
          scope: 'everyone' as const,
          deletedAt: new Date(msg.deleted_for_everyone_at).toISOString(),
          legalHoldRetained: Boolean(msg.has_legal_hold),
        };
      }
      const ageMs = Date.now() - new Date(msg.created_at).getTime();
      if (ageMs > MESSAGE_DELETE_WINDOW_MS) {
        throw Errors.conflict(
          'MESSAGE_DELETE_WINDOW_EXPIRED',
          'Messages can only be deleted for everyone within 15 minutes of sending.',
          'يمكن حذف الرسالة لدى الجميع خلال 15 دقيقة فقط من الإرسال.',
        );
      }

      // CONF-01 + BR-MSG-03: Soft-delete tombstone ONLY!
      // Preserve sealed raw content if has_legal_hold = TRUE; otherwise scrub body & structured payload.
      const updRes = await tx.query<{ deleted_for_everyone_at: string | Date }>(
        msg.has_legal_hold
          ? `UPDATE messages
             SET deleted_for_everyone_at = NOW(),
                 deleted_for_everyone_by = $2::bigint
             WHERE id = $1::bigint
             RETURNING deleted_for_everyone_at`
          : `UPDATE messages
             SET deleted_for_everyone_at = NOW(),
                 deleted_for_everyone_by = $2::bigint,
                 body_text = NULL,
                 body_normalized_ar = NULL,
                 structured_payload_json = NULL
             WHERE id = $1::bigint
             RETURNING deleted_for_everyone_at`,
        [messageId, auth.userId],
      );
      const deletedAt = new Date(updRes.rows[0].deleted_for_everyone_at).toISOString();

      // Remove from conversation pins & reactions
      await tx.query(
        `DELETE FROM conversation_pinned_messages WHERE conversation_id = $1::bigint AND message_id = $2::bigint`,
        [conversationId, messageId],
      );
      await tx.query(`DELETE FROM message_reactions WHERE message_id = $1::bigint`, [messageId]);

      // CONF-01: Close/cancel attached poll or chat_event if those Phase 2G tables exist (zero physical CASCADE!)
      if (msg.message_type === 'poll') {
        await tx
          .query(
            `UPDATE polls
             SET closed_at = COALESCE(closed_at, NOW()),
                 closed_by_user_id = COALESCE(closed_by_user_id, $2::bigint),
                 deleted_at = NOW()
             WHERE message_id = $1::bigint`,
            [messageId, auth.userId],
          )
          .catch(() => undefined);
      } else if (msg.message_type === 'event') {
        await tx
          .query(
            `UPDATE chat_events
             SET status = 'cancelled',
                 cancelled_at = COALESCE(cancelled_at, NOW()),
                 deleted_at = NOW(),
                 updated_at = NOW()
             WHERE message_id = $1::bigint`,
            [messageId],
          )
          .catch(() => undefined);
      }

      await this.events.publishMessageDeletedAfterCommit(tx, {
        conversationId,
        messageId,
        actorUserId: auth.userId,
        peerUserId: access.peer.id,
        scope: 'everyone',
        deletedAt,
      });

      return {
        messageId,
        scope: 'everyone' as const,
        deletedAt,
        legalHoldRetained: Boolean(msg.has_legal_hold),
      };
    });
  }

  async setReaction(
    auth: AuthContext,
    conversationId: string,
    messageId: string,
    emoji: string,
  ) {
    this.policy.assertAccountCanWrite(auth);
    if (!isValidSingleEmoji(emoji)) {
      throw Errors.validation([
        { path: 'emoji', message: 'Reaction must be a single valid Unicode emoji (<= 32 UTF-8 bytes).' },
      ]);
    }
    const access = await this.policy.resolveDirectConversationAccess(auth.userId, conversationId);
    if (!access.relationship.isFriend && access.viewerRow.request_status !== 'accepted') {
      throw Errors.conflict(
        'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED',
        'Accept the message request before reacting to messages.',
        'يجب قبول طلب المراسلة أولًا قبل التفاعل مع الرسائل.',
      );
    }

    return this.db.transaction(async (tx) => {
      await this.policy.resolveDirectPeer(auth.userId, access.peer.id, tx);
      const msgRes = await tx.query<{ id: string | number; deleted_for_everyone_at: string | Date | null }>(
        `SELECT id, deleted_for_everyone_at FROM messages
         WHERE id = $1::bigint AND conversation_id = $2::bigint`,
        [messageId, conversationId],
      );
      if (msgRes.rows.length === 0) {
        throw Errors.notFound('Message not found.', 'الرسالة غير موجودة.');
      }
      if (msgRes.rows[0].deleted_for_everyone_at !== null) {
        throw Errors.conflict('MESSAGE_DELETED', 'Cannot react to a deleted message.', 'لا يمكن التفاعل مع رسالة محذوفة.');
      }

      // CHAT-DEC-04 Option A: 1 active emoji per user per message (UPSERT switches emoji)
      await tx.query(
        `INSERT INTO message_reactions (message_id, user_id, emoji, created_at, updated_at)
         VALUES ($1::bigint, $2::bigint, $3, NOW(), NOW())
         ON CONFLICT (message_id, user_id) DO UPDATE
         SET emoji = EXCLUDED.emoji, updated_at = NOW()`,
        [messageId, auth.userId, emoji],
      );

      const summary = await this.getReactionSummary(messageId, auth.userId, tx);
      await this.events.publishMessageReactionUpdatedAfterCommit(tx, {
        conversationId,
        messageId,
        actorUserId: auth.userId,
        peerUserId: access.peer.id,
        emoji,
        reactionsSummary: summary.map(({ emoji: e, count }) => ({ emoji: e, count })),
      });

      return { messageId, reactionsSummary: summary };
    });
  }

  async removeReaction(auth: AuthContext, conversationId: string, messageId: string) {
    this.policy.assertAccountCanWrite(auth);
    const access = await this.policy.resolveDirectConversationAccess(auth.userId, conversationId);

    return this.db.transaction(async (tx) => {
      await this.policy.resolveDirectPeer(auth.userId, access.peer.id, tx);
      await tx.query(
        `DELETE FROM message_reactions WHERE message_id = $1::bigint AND user_id = $2::bigint`,
        [messageId, auth.userId],
      );

      const summary = await this.getReactionSummary(messageId, auth.userId, tx);
      await this.events.publishMessageReactionUpdatedAfterCommit(tx, {
        conversationId,
        messageId,
        actorUserId: auth.userId,
        peerUserId: access.peer.id,
        emoji: null,
        reactionsSummary: summary.map(({ emoji: e, count }) => ({ emoji: e, count })),
      });

      return { messageId, reactionsSummary: summary };
    });
  }

  async forwardMessage(
    auth: AuthContext,
    sourceConversationId: string,
    sourceMessageId: string,
    params: {
      targetConversationIds: string[];
      targetPeerUserIds: string[];
      clientMessageIdBase?: string;
    },
  ) {
    this.policy.assertAccountCanWrite(auth);
    const totalTargets = params.targetConversationIds.length + params.targetPeerUserIds.length;
    if (totalTargets < 1 || totalTargets > MAX_FORWARD_TARGETS_PER_CALL) {
      throw Errors.validation([
        { path: 'targets', message: `Forwarding accepts 1..${MAX_FORWARD_TARGETS_PER_CALL} targets.` },
      ]);
    }

    // Verify viewer is authorized to read the source message (not blocked, not deleted for self/everyone)
    await this.policy.resolveDirectConversationAccess(auth.userId, sourceConversationId, undefined, {
      allowAnonymizedPeer: true,
    });

    const srcRes = await this.db.query<{
      id: string | number;
      body_text: string | null;
      message_type: MessageKind;
      deleted_for_everyone_at: string | Date | null;
      deleted_for_self: boolean;
      prev_depth: number | null;
    }>(
      `SELECT m.id, m.body_text, m.message_type, m.deleted_for_everyone_at,
              EXISTS (SELECT 1 FROM message_deletions md WHERE md.message_id = m.id AND md.user_id = $3::bigint) AS deleted_for_self,
              mf.forward_depth AS prev_depth
       FROM messages m
       LEFT JOIN message_forwards mf ON mf.message_id = m.id
       WHERE m.id = $1::bigint AND m.conversation_id = $2::bigint`,
      [sourceMessageId, sourceConversationId, auth.userId],
    );

    if (srcRes.rows.length === 0 || srcRes.rows[0].deleted_for_self) {
      throw Errors.notFound('Message not found.', 'الرسالة غير موجودة.');
    }
    const src = srcRes.rows[0];
    if (src.deleted_for_everyone_at !== null || !src.body_text) {
      throw Errors.conflict(
        'MESSAGE_DELETED',
        'Cannot forward a deleted or empty message.',
        'لا يمكن إعادة توجيه رسالة محذوفة.',
      );
    }

    const nextDepth = Math.min(32767, Number(src.prev_depth ?? 0) + 1);
    const results: Array<{
      targetType: 'conversation' | 'peer';
      targetId: string;
      status: 'sent' | 'failed';
      message?: unknown;
      errorCode?: string;
    }> = [];

    let idx = 0;
    for (const targetConvId of params.targetConversationIds) {
      idx += 1;
      const idemKey = params.clientMessageIdBase ? `${params.clientMessageIdBase}_c${idx}`.slice(0, 64) : null;
      try {
        const sent = await this.messages.sendMessageByConversation(auth, targetConvId, src.body_text, idemKey);
        await this.db.query(
          `INSERT INTO message_forwards (message_id, source_message_id, forward_depth)
           VALUES ($1::bigint, $2::bigint, $3)
           ON CONFLICT (message_id) DO NOTHING`,
          [sent.message.id, sourceMessageId, nextDepth],
        );
        results.push({
          targetType: 'conversation',
          targetId: targetConvId,
          status: 'sent',
          // Explicitly omit original sender ID & source conversation ID (zero identity leakage!)
          message: { ...sent.message, isForwarded: true, forwardDepth: nextDepth },
        });
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code ?? 'FORWARD_FAILED';
        results.push({ targetType: 'conversation', targetId: targetConvId, status: 'failed', errorCode: code });
      }
    }

    for (const targetPeerId of params.targetPeerUserIds) {
      idx += 1;
      const idemKey = params.clientMessageIdBase ? `${params.clientMessageIdBase}_p${idx}`.slice(0, 64) : null;
      try {
        const sent = await this.messages.sendMessageByPeer(auth, targetPeerId, src.body_text, idemKey);
        await this.db.query(
          `INSERT INTO message_forwards (message_id, source_message_id, forward_depth)
           VALUES ($1::bigint, $2::bigint, $3)
           ON CONFLICT (message_id) DO NOTHING`,
          [sent.message.id, sourceMessageId, nextDepth],
        );
        results.push({
          targetType: 'peer',
          targetId: targetPeerId,
          status: 'sent',
          message: { ...sent.message, isForwarded: true, forwardDepth: nextDepth },
        });
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code ?? 'FORWARD_FAILED';
        results.push({ targetType: 'peer', targetId: targetPeerId, status: 'failed', errorCode: code });
      }
    }

    return { results };
  }

  async pinMessage(auth: AuthContext, conversationId: string, messageId: string) {
    this.policy.assertAccountCanWrite(auth);
    const access = await this.policy.resolveDirectConversationAccess(auth.userId, conversationId);
    if (!access.relationship.isFriend && access.viewerRow.request_status !== 'accepted') {
      throw Errors.conflict(
        'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED',
        'Accept the message request before pinning messages.',
        'يجب قبول طلب المراسلة أولًا قبل تثبيت الرسائل.',
      );
    }

    return this.db.transaction(async (tx) => {
      // Canonical lock order: conversations(id) FOR UPDATE serializes concurrent pin cap checks!
      const conv = await this.repo.lockConversationById(conversationId, tx);
      if (!conv) throw conversationNotFoundError();
      await this.policy.resolveDirectPeer(auth.userId, access.peer.id, tx);

      const msgRes = await tx.query<{ id: string | number; deleted_for_everyone_at: string | Date | null }>(
        `SELECT id, deleted_for_everyone_at FROM messages
         WHERE id = $1::bigint AND conversation_id = $2::bigint`,
        [messageId, conversationId],
      );
      if (msgRes.rows.length === 0) {
        throw Errors.notFound('Message not found.', 'الرسالة غير موجودة.');
      }
      if (msgRes.rows[0].deleted_for_everyone_at !== null) {
        throw Errors.conflict('MESSAGE_DELETED', 'Cannot pin a deleted message.', 'لا يمكن تثبيت رسالة محذوفة.');
      }

      const alreadyRes = await tx.query<{ cnt: string | number; already_pinned: boolean }>(
        `SELECT
           COUNT(*) AS cnt,
           BOOL_OR(message_id = $2::bigint) AS already_pinned
         FROM conversation_pinned_messages
         WHERE conversation_id = $1::bigint`,
        [conversationId, messageId],
      );
      const count = Number(alreadyRes.rows[0].cnt);
      const alreadyPinned = Boolean(alreadyRes.rows[0].already_pinned);
      if (!alreadyPinned && count >= MAX_PINNED_MESSAGES_PER_CONVERSATION) {
        throw Errors.conflict(
          'PIN_LIMIT_EXCEEDED',
          `Maximum of ${MAX_PINNED_MESSAGES_PER_CONVERSATION} pinned messages reached.`,
          `تم بلوغ الحد الأقصى للرسائل المثبتة (${MAX_PINNED_MESSAGES_PER_CONVERSATION}).`,
        );
      }

      await tx.query(
        `INSERT INTO conversation_pinned_messages (conversation_id, message_id, pinned_by_user_id)
         VALUES ($1::bigint, $2::bigint, $3::bigint)
         ON CONFLICT (conversation_id, message_id) DO NOTHING`,
        [conversationId, messageId, auth.userId],
      );

      const pinnedMessages = await this.fetchPinnedMessages(conversationId, tx);
      await this.events.publishPinnedMessagesUpdatedAfterCommit(tx, {
        conversationId,
        actorUserId: auth.userId,
        peerUserId: access.peer.id,
        pinnedMessages: pinnedMessages.map(({ messageId: mid, pinnedByUserId, pinnedAt }) => ({
          messageId: mid,
          pinnedByUserId,
          pinnedAt,
        })),
      });

      return { conversationId, pinnedMessages };
    });
  }

  async unpinMessage(auth: AuthContext, conversationId: string, messageId: string) {
    this.policy.assertAccountCanWrite(auth);
    const access = await this.policy.resolveDirectConversationAccess(auth.userId, conversationId);

    return this.db.transaction(async (tx) => {
      const conv = await this.repo.lockConversationById(conversationId, tx);
      if (!conv) throw conversationNotFoundError();
      await this.policy.resolveDirectPeer(auth.userId, access.peer.id, tx);

      await tx.query(
        `DELETE FROM conversation_pinned_messages
         WHERE conversation_id = $1::bigint AND message_id = $2::bigint`,
        [conversationId, messageId],
      );

      const pinnedMessages = await this.fetchPinnedMessages(conversationId, tx);
      await this.events.publishPinnedMessagesUpdatedAfterCommit(tx, {
        conversationId,
        actorUserId: auth.userId,
        peerUserId: access.peer.id,
        pinnedMessages: pinnedMessages.map(({ messageId: mid, pinnedByUserId, pinnedAt }) => ({
          messageId: mid,
          pinnedByUserId,
          pinnedAt,
        })),
      });

      return { conversationId, pinnedMessages };
    });
  }

  async listPinnedMessages(auth: AuthContext, conversationId: string) {
    this.policy.assertAccountCanRead(auth);
    await this.policy.resolveDirectConversationAccess(auth.userId, conversationId, undefined, {
      allowAnonymizedPeer: true,
    });
    const pinnedMessages = await this.fetchPinnedMessages(conversationId, this.db);
    return { conversationId, pinnedMessages };
  }

  async searchMessages(
    auth: AuthContext,
    conversationId: string,
    params: { q: string; cursor?: string; limit: number },
  ) {
    this.policy.assertAccountCanRead(auth);
    const access = await this.policy.resolveDirectConversationAccess(auth.userId, conversationId, undefined, {
      allowAnonymizedPeer: true,
    });

    const needle = normalizeArabic(params.q);
    if (!needle) {
      return { messages: [], cursor: null, hasMore: false };
    }

    const pattern = `%${needle.replace(/[%_\\]/g, '\\$&')}%`;
    const sqlParams: unknown[] = [conversationId, auth.userId, pattern];
    let cursorSql = '';
    if (params.cursor) {
      sqlParams.push(params.cursor);
      cursorSql = `AND m.id < $${sqlParams.length}::bigint`;
    }
    sqlParams.push(params.limit + 1);
    const limitIdx = sqlParams.length;

    const res = await this.db.query<{
      id: string | number;
      conversation_id: string | number;
      sender_user_id: string | number;
      body_text: string | null;
      edited_at: string | Date | null;
      edit_version: number;
      created_at: string | Date;
    }>(
      `SELECT m.id, m.conversation_id, m.sender_user_id, m.body_text, m.edited_at, m.edit_version, m.created_at
       FROM messages m
       WHERE m.conversation_id = $1::bigint
         AND m.deleted_for_everyone_at IS NULL
         AND m.body_normalized_ar IS NOT NULL
         AND m.body_normalized_ar LIKE $3 ESCAPE '\\'
         AND NOT EXISTS (
           SELECT 1 FROM message_deletions md
           WHERE md.message_id = m.id AND md.user_id = $2::bigint
         )
         ${cursorSql}
       ORDER BY m.id DESC
       LIMIT $${limitIdx}`,
      sqlParams,
    );

    const hasMore = res.rows.length > params.limit;
    const sliced = hasMore ? res.rows.slice(0, params.limit) : res.rows;
    const messages = sliced.map((r) => ({
      id: String(r.id),
      conversationId: String(r.conversation_id),
      senderUserId: String(r.sender_user_id),
      recipientUserId: String(r.sender_user_id) === auth.userId ? access.peer.id : auth.userId,
      bodyText: r.body_text ?? '',
      editedAt: r.edited_at ? new Date(r.edited_at).toISOString() : null,
      editVersion: Number(r.edit_version ?? 0),
      createdAt: new Date(r.created_at).toISOString(),
    }));
    const nextCursor = hasMore && messages.length > 0 ? messages[messages.length - 1].id : null;
    return { messages, cursor: nextCursor, hasMore };
  }

  async updateConversationPreferences(
    auth: AuthContext,
    conversationId: string,
    patch: { archived?: boolean; mutedUntil?: string | null; pinned?: boolean },
  ) {
    this.policy.assertAccountCanRead(auth);
    await this.policy.resolveDirectConversationAccess(auth.userId, conversationId, undefined, {
      allowAnonymizedPeer: true,
    });

    return this.db.transaction(async (tx) => {
      const row = await this.repo.lockParticipantForUpdate(conversationId, auth.userId, tx);
      if (!row) throw conversationNotFoundError();

      const setClauses: string[] = [];
      const sqlParams: unknown[] = [conversationId, auth.userId];

      if (patch.archived !== undefined) {
        setClauses.push(patch.archived ? 'archived_at = COALESCE(archived_at, NOW())' : 'archived_at = NULL');
      }
      if (patch.pinned !== undefined) {
        setClauses.push(patch.pinned ? 'pinned_at = COALESCE(pinned_at, NOW())' : 'pinned_at = NULL');
      }
      if (patch.mutedUntil !== undefined) {
        sqlParams.push(patch.mutedUntil);
        setClauses.push(`muted_until = $${sqlParams.length}`);
      }

      const upd = await tx.query<{
        archived_at: string | Date | null;
        muted_until: string | Date | null;
        pinned_at: string | Date | null;
      }>(
        `UPDATE conversation_participants
         SET ${setClauses.join(', ')}
         WHERE conversation_id = $1::bigint AND user_id = $2::bigint
         RETURNING archived_at, muted_until, pinned_at`,
        sqlParams,
      );

      const archivedAt = upd.rows[0].archived_at ? new Date(upd.rows[0].archived_at).toISOString() : null;
      const mutedUntil = upd.rows[0].muted_until ? new Date(upd.rows[0].muted_until).toISOString() : null;
      const pinnedAt = upd.rows[0].pinned_at ? new Date(upd.rows[0].pinned_at).toISOString() : null;

      await this.events.publishConversationUpdatedAfterCommit(tx, {
        conversationId,
        userId: auth.userId,
        archivedAt,
        mutedUntil,
        pinnedAt,
      });

      return { conversationId, archivedAt, mutedUntil, pinnedAt };
    });
  }

  async reportMessage(
    auth: AuthContext,
    conversationId: string,
    messageId: string,
    payload: { reasonCode: string; details?: string },
  ) {
    this.policy.assertAccountCanSafety(auth);
    await this.policy.resolveDirectConversationAccess(auth.userId, conversationId, undefined, {
      allowAnonymizedPeer: true,
    });

    return this.db.transaction(async (tx) => {
      const conv = await this.repo.lockConversationById(conversationId, tx);
      if (!conv) throw conversationNotFoundError();

      const msgRes = await tx.query<{
        id: string | number;
        sender_user_id: string | number;
        message_type: MessageKind;
        body_text: string | null;
        structured_payload_json: Record<string, unknown> | null;
        edited_at: string | Date | null;
        edit_version: number;
        deleted_for_everyone_at: string | Date | null;
        created_at: string | Date;
        deleted_for_self: boolean;
      }>(
        `SELECT m.id, m.sender_user_id, m.message_type, m.body_text, m.structured_payload_json,
                m.edited_at, m.edit_version, m.deleted_for_everyone_at, m.created_at,
                EXISTS (SELECT 1 FROM message_deletions md WHERE md.message_id = m.id AND md.user_id = $3::bigint) AS deleted_for_self
         FROM messages m
         WHERE m.id = $1::bigint AND m.conversation_id = $2::bigint
         FOR UPDATE`,
        [messageId, conversationId, auth.userId],
      );
      if (msgRes.rows.length === 0 || msgRes.rows[0].deleted_for_self) {
        throw Errors.notFound('Message not found.', 'الرسالة غير موجودة.');
      }
      const msg = msgRes.rows[0];
      if (String(msg.sender_user_id) === auth.userId) {
        throw Errors.conflict(
          'CANNOT_REPORT_OWN_MESSAGE',
          'You cannot report your own message.',
          'لا يمكنك الإبلاغ عن رسالتك الخاصة.',
        );
      }

      const editsRes = await tx.query<{
        edit_version: number;
        previous_body_text: string;
        edited_at: string | Date;
      }>(
        `SELECT edit_version, previous_body_text, edited_at
         FROM message_edits
         WHERE message_id = $1::bigint
         ORDER BY edit_version ASC`,
        [messageId],
      );

      const snapshot = {
        messageId: String(msg.id),
        conversationId,
        senderUserId: String(msg.sender_user_id),
        messageType: msg.message_type,
        bodyText: msg.body_text,
        structuredPayload: msg.structured_payload_json ?? null,
        editVersion: Number(msg.edit_version ?? 0),
        editedAt: msg.edited_at ? new Date(msg.edited_at).toISOString() : null,
        deletedForEveryoneAt: msg.deleted_for_everyone_at
          ? new Date(msg.deleted_for_everyone_at).toISOString()
          : null,
        createdAt: new Date(msg.created_at).toISOString(),
        editHistory: editsRes.rows.map((e) => ({
          editVersion: Number(e.edit_version),
          previousBodyText: e.previous_body_text,
          editedAt: new Date(e.edited_at).toISOString(),
        })),
        capturedAt: new Date().toISOString(),
      };

      let reportRow: { id: string | number; status: string; created_at: string | Date };
      try {
        const ins = await tx.query<{ id: string | number; status: string; created_at: string | Date }>(
          `INSERT INTO message_reports (
             message_id, conversation_id, reporter_user_id, reported_user_id,
             reason_code, details, evidence_snapshot_json
           )
           VALUES ($1::bigint, $2::bigint, $3::bigint, $4::bigint, $5, $6, $7::jsonb)
           RETURNING id, status, created_at`,
          [
            messageId,
            conversationId,
            auth.userId,
            String(msg.sender_user_id),
            payload.reasonCode,
            payload.details ?? null,
            JSON.stringify(snapshot),
          ],
        );
        reportRow = ins.rows[0];
      } catch (err: unknown) {
        if ((err as { code?: string })?.code === '23505') {
          throw Errors.conflict(
            'REPORT_ALREADY_EXISTS',
            'You have already reported this message.',
            'لقد قمت بالإبلاغ عن هذه الرسالة مسبقًا.',
          );
        }
        throw err;
      }

      // BR-MSG-03: Stamp legal hold atomically so subsequent delete-for-everyone preserves evidence!
      await tx.query(`UPDATE messages SET has_legal_hold = TRUE WHERE id = $1::bigint`, [messageId]);

      return {
        reportId: String(reportRow.id),
        status: reportRow.status,
        legalHoldActive: true,
        createdAt: new Date(reportRow.created_at).toISOString(),
      };
    });
  }

  /**
   * RBAC-gated moderator access to frozen message reports & legal-hold evidence snapshots.
   * Strictly enforces existing platform RBAC (NO bypass!).
   */
  async listMessageReportsForModerator(auth: AuthContext, statusFilter?: string) {
    this.authz.assertAccountCanPerform(auth, 'read');
    const upperRoles = new Set(auth.roles.map((r) => r.toUpperCase()));
    const isMod =
      upperRoles.has('SUPER_ADMIN') ||
      upperRoles.has('ADMIN') ||
      upperRoles.has('MODERATOR') ||
      auth.permissions.includes('users:manage') ||
      auth.permissions.includes('moderation:reports:read') ||
      auth.permissions.includes('*');
    if (!isMod) {
      throw Errors.forbidden(
        'FORBIDDEN_MODERATOR_ONLY',
        'Moderator or admin privileges are required to view message reports.',
        'يلزم صلاحية مشرف أو مدير لعرض بلاغات الرسائل.',
      );
    }

    const params: unknown[] = [];
    let whereSql = '';
    if (statusFilter && ['open', 'in_review', 'resolved_action_taken', 'resolved_no_action'].includes(statusFilter)) {
      params.push(statusFilter);
      whereSql = `WHERE r.status = $1`;
    }

    const res = await this.db.query<{
      id: string | number;
      message_id: string | number;
      conversation_id: string | number;
      reporter_user_id: string | number;
      reported_user_id: string | number;
      reason_code: string;
      details: string | null;
      evidence_snapshot_json: Record<string, unknown>;
      status: string;
      has_legal_hold: boolean;
      deleted_for_everyone_at: string | Date | null;
      created_at: string | Date;
    }>(
      `SELECT r.id, r.message_id, r.conversation_id, r.reporter_user_id, r.reported_user_id,
              r.reason_code, r.details, r.evidence_snapshot_json, r.status,
              m.has_legal_hold, m.deleted_for_everyone_at, r.created_at
       FROM message_reports r
       JOIN messages m ON m.id = r.message_id
       ${whereSql}
       ORDER BY r.created_at DESC
       LIMIT 50`,
      params,
    );

    return res.rows.map((r) => ({
      reportId: String(r.id),
      messageId: String(r.message_id),
      conversationId: String(r.conversation_id),
      reporterUserId: String(r.reporter_user_id),
      reportedUserId: String(r.reported_user_id),
      reasonCode: r.reason_code,
      details: r.details,
      evidenceSnapshot: r.evidence_snapshot_json,
      status: r.status,
      hasLegalHold: Boolean(r.has_legal_hold),
      deletedForEveryone: r.deleted_for_everyone_at !== null,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  private async getReactionSummary(
    messageId: string,
    viewerUserId: string,
    exec: DbExecutor,
  ): Promise<MessageReactionSummaryDto[]> {
    const res = await exec.query<{
      emoji: string;
      cnt: string | number;
      reacted_by_self: boolean;
    }>(
      `SELECT emoji,
              COUNT(*) AS cnt,
              BOOL_OR(user_id = $2::bigint) AS reacted_by_self
       FROM message_reactions
       WHERE message_id = $1::bigint
       GROUP BY emoji
       ORDER BY COUNT(*) DESC, MIN(created_at) ASC`,
      [messageId, viewerUserId],
    );
    return res.rows.map((r) => ({
      emoji: r.emoji,
      count: Number(r.cnt),
      reactedBySelf: Boolean(r.reacted_by_self),
    }));
  }

  private async fetchPinnedMessages(
    conversationId: string,
    exec: DbExecutor,
  ): Promise<PinnedMessageItemDto[]> {
    const res = await exec.query<{
      message_id: string | number;
      pinned_by_user_id: string | number | null;
      pinned_at: string | Date;
      body_text: string | null;
      deleted_for_everyone_at: string | Date | null;
    }>(
      `SELECT p.message_id, p.pinned_by_user_id, p.pinned_at, m.body_text, m.deleted_for_everyone_at
       FROM conversation_pinned_messages p
       JOIN messages m ON m.id = p.message_id
       WHERE p.conversation_id = $1::bigint
       ORDER BY p.pinned_at DESC`,
      [conversationId],
    );
    return res.rows.map((r) => ({
      messageId: String(r.message_id),
      pinnedByUserId: r.pinned_by_user_id !== null ? String(r.pinned_by_user_id) : null,
      pinnedAt: new Date(r.pinned_at).toISOString(),
      snippet: r.deleted_for_everyone_at === null && r.body_text ? r.body_text.slice(0, 120) : null,
    }));
  }
}
