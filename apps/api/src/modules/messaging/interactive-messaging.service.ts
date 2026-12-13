import { Inject, Injectable } from '@nestjs/common';
import {
  REALTIME_EVENT_TYPES,
  RealtimeChatEventUpdatedPayload,
  RealtimePollUpdatedPayload,
} from '@yamna/shared';
import { DatabaseService, DbExecutor } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { AuthContext } from '../../kernel/request-context';
import { DomainEventBus } from '../realtime/domain-event-bus.service';
import { conversationNotFoundError, MessagingPolicyService } from './messaging-policy.service';
import { MessagingRepository } from './messaging.repository';

const MAX_POLL_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000; // 30 days (CHAT-DEC-02)

export function isValidIanaTimezone(tz: string): boolean {
  if (!tz || tz.length > 64 || !/^[A-Za-z0-9_/+.-]+$/.test(tz)) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

import { ChatEventDto, PollDto, PollOptionDto } from './messaging.types';
export type { ChatEventDto, PollDto, PollOptionDto };

/**
 * Phase 2G Interactive Messaging Service:
 *  - Chat Polls (CHAT-DEC-02, CHAT-PD-03 single/multi-choice, CONF-02 composite FK, strict anonymity)
 *  - Chat-Only Events (CHAT-PD-04: 100% isolated from global `005` `events`/`event_rsvps`!)
 */
@Injectable()
export class InteractiveMessagingService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(MessagingRepository) private readonly repo: MessagingRepository,
    @Inject(MessagingPolicyService) private readonly policy: MessagingPolicyService,
    @Inject(DomainEventBus) private readonly eventBus: DomainEventBus,
  ) {}

  // ===========================================================================
  // 1. POLLS (CHAT-DEC-02 + CHAT-PD-03 + CONF-02)
  // ===========================================================================

  async createPoll(
    auth: AuthContext,
    conversationId: string,
    input: {
      question: string;
      options: string[];
      allowsMultiple: boolean;
      isAnonymous: boolean;
      closesAt?: string | null;
    },
  ): Promise<PollDto> {
    this.policy.assertAccountCanWrite(auth);
    const access = await this.policy.resolveDirectConversationAccess(auth.userId, conversationId);
    if (!access.relationship.isFriend && access.viewerRow.request_status !== 'accepted') {
      throw Errors.conflict(
        'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED',
        'Polls are permitted only in accepted conversations.',
        'الاستطلاعات مسموحة في المحادثات المقبولة فقط.',
      );
    }
    if (!access.relationship.isFriend && access.peerRow.request_status !== 'accepted') {
      throw Errors.conflict(
        'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED',
        'Polls are permitted only in accepted conversations.',
        'الاستطلاعات مسموحة في المحادثات المقبولة فقط.',
      );
    }

    let closesAtIso: string | null = null;
    if (input.closesAt) {
      const ms = new Date(input.closesAt).getTime();
      const now = Date.now();
      if (!Number.isFinite(ms) || ms <= now + 60_000 || ms > now + MAX_POLL_EXPIRY_MS) {
        throw Errors.validation([
          { path: 'closesAt', message: 'Poll expiry must be between 1 minute and 30 days in the future.' },
        ]);
      }
      closesAtIso = new Date(ms).toISOString();
    }

    return this.db.transaction(async (tx) => {
      const conv = await this.repo.lockConversationById(conversationId, tx);
      if (!conv) throw conversationNotFoundError();
      await this.policy.resolveDirectPeer(auth.userId, access.peer.id, tx);
      await this.policy.consumeSendQuotas(tx, auth.userId, false);

      const msgRow = await this.repo.insertMessage(
        {
          conversationId,
          senderUserId: auth.userId,
          bodyText: input.question,
          clientMessageId: null,
          messageType: 'poll',
          structuredPayloadJson: {
            question: input.question,
            allowsMultiple: input.allowsMultiple,
            isAnonymous: input.isAnonymous,
          },
        },
        tx,
      );
      const messageId = String(msgRow.id);
      const createdAtIso = new Date(msgRow.created_at).toISOString();

      await this.repo.updateConversationAndParticipantsOnMessage(
        { conversationId, recipientUserId: access.peer.id, messageId, createdAtIso },
        tx,
      );

      const pollRes = await tx.query<{ id: string | number; created_at: string | Date }>(
        `INSERT INTO polls (message_id, conversation_id, creator_user_id, question, allows_multiple, is_anonymous, closes_at)
         VALUES ($1::bigint, $2::bigint, $3::bigint, $4, $5, $6, $7)
         RETURNING id, created_at`,
        [messageId, conversationId, auth.userId, input.question, input.allowsMultiple, input.isAnonymous, closesAtIso],
      );
      const pollId = String(pollRes.rows[0].id);

      const optionDtos: PollOptionDto[] = [];
      for (let i = 0; i < input.options.length; i++) {
        const optRes = await tx.query<{ id: string | number }>(
          `INSERT INTO poll_options (poll_id, position, option_text, vote_count)
           VALUES ($1::bigint, $2, $3, 0)
           RETURNING id`,
          [pollId, i, input.options[i]],
        );
        optionDtos.push({
          id: String(optRes.rows[0].id),
          position: i,
          optionText: input.options[i],
          voteCount: 0,
        });
      }

      const payload: RealtimePollUpdatedPayload = {
        conversationId,
        pollId,
        messageId,
        totalVotes: 0,
        isClosed: false,
        closedAt: null,
        options: optionDtos,
      };
      await this.eventBus.publishAfterCommit(
        tx,
        { rooms: [DomainEventBus.userRoom(auth.userId), DomainEventBus.userRoom(access.peer.id)] },
        {
          type: REALTIME_EVENT_TYPES.POLL_UPDATED,
          entityId: pollId,
          actorId: auth.userId,
          payload,
        },
      );

      return {
        id: pollId,
        messageId,
        conversationId,
        creatorUserId: auth.userId,
        question: input.question,
        allowsMultiple: input.allowsMultiple,
        isAnonymous: input.isAnonymous,
        closesAt: closesAtIso,
        closedAt: null,
        isClosed: false,
        totalVotes: 0,
        options: optionDtos,
        mySelectedOptionIds: [],
        createdAt: new Date(pollRes.rows[0].created_at).toISOString(),
      };
    });
  }

  async votePoll(
    auth: AuthContext,
    conversationId: string,
    pollId: string,
    optionIdsRaw: string[],
  ): Promise<PollDto> {
    this.policy.assertAccountCanWrite(auth);
    const access = await this.policy.resolveDirectConversationAccess(auth.userId, conversationId);
    const optionIds = Array.from(new Set(optionIdsRaw));

    return this.db.transaction(async (tx) => {
      // Canonical lock order: conversations(id) -> polls(id) FOR UPDATE serializes concurrent votes!
      const conv = await this.repo.lockConversationById(conversationId, tx);
      if (!conv) throw conversationNotFoundError();
      await this.policy.resolveDirectPeer(auth.userId, access.peer.id, tx);

      const pollRes = await tx.query<{
        id: string | number;
        message_id: string | number;
        creator_user_id: string | number;
        question: string;
        allows_multiple: boolean;
        is_anonymous: boolean;
        closes_at: string | Date | null;
        closed_at: string | Date | null;
        deleted_at: string | Date | null;
        created_at: string | Date;
      }>(
        `SELECT id, message_id, creator_user_id, question, allows_multiple, is_anonymous,
                closes_at, closed_at, deleted_at, created_at
         FROM polls
         WHERE id = $1::bigint AND conversation_id = $2::bigint
         FOR UPDATE`,
        [pollId, conversationId],
      );
      if (pollRes.rows.length === 0 || pollRes.rows[0].deleted_at !== null) {
        throw Errors.notFound('Poll not found.', 'الاستطلاع غير موجود.');
      }
      const poll = pollRes.rows[0];
      const expired = poll.closes_at !== null && new Date(poll.closes_at).getTime() <= Date.now();
      if (poll.closed_at !== null || expired) {
        throw Errors.conflict('POLL_CLOSED', 'This poll is closed for voting.', 'هذا الاستطلاع مغلق أمام التصويت.');
      }
      if (!poll.allows_multiple && optionIds.length > 1) {
        throw Errors.validation([
          { path: 'optionIds', message: 'Single-choice polls accept at most 1 option.' },
        ]);
      }

      // Validate every optionId belongs to this exact pollId (also enforced by DB composite FK fk_poll_votes_poll_option!)
      if (optionIds.length > 0) {
        const validOpts = await tx.query<{ id: string | number }>(
          `SELECT id FROM poll_options WHERE poll_id = $1::bigint AND id = ANY($2::bigint[])`,
          [pollId, optionIds],
        );
        if (validOpts.rows.length !== optionIds.length) {
          throw Errors.validation([
            { path: 'optionIds', message: 'One or more options do not belong to this poll.' },
          ]);
        }
      }

      // Replace caller's votes atomically (supports changing or retracting votes until close per CHAT-DEC-02)
      await tx.query(`DELETE FROM poll_votes WHERE poll_id = $1::bigint AND user_id = $2::bigint`, [
        pollId,
        auth.userId,
      ]);
      for (const optId of optionIds) {
        await tx.query(
          `INSERT INTO poll_votes (poll_id, option_id, user_id)
           VALUES ($1::bigint, $2::bigint, $3::bigint)`,
          [pollId, optId, auth.userId],
        );
      }

      // Deterministically recompute vote_count from poll_votes under row lock (100% concurrency-accurate!)
      await tx.query(
        `UPDATE poll_options po
         SET vote_count = (
           SELECT COUNT(*)::int FROM poll_votes pv
           WHERE pv.poll_id = po.poll_id AND pv.option_id = po.id
         )
         WHERE po.poll_id = $1::bigint`,
        [pollId],
      );

      const dto = await this.loadPollDto(poll, auth.userId, tx);

      // Anonymous polls NEVER reveal voter actorId in WS broadcast!
      await this.eventBus.publishAfterCommit(
        tx,
        { rooms: [DomainEventBus.userRoom(auth.userId), DomainEventBus.userRoom(access.peer.id)] },
        {
          type: REALTIME_EVENT_TYPES.POLL_UPDATED,
          entityId: pollId,
          actorId: poll.is_anonymous ? null : auth.userId,
          payload: {
            conversationId,
            pollId,
            messageId: String(poll.message_id),
            totalVotes: dto.totalVotes,
            isClosed: dto.isClosed,
            closedAt: dto.closedAt,
            options: dto.options,
          } satisfies RealtimePollUpdatedPayload,
        },
      );

      return dto;
    });
  }

  async closePoll(auth: AuthContext, conversationId: string, pollId: string): Promise<PollDto> {
    this.policy.assertAccountCanWrite(auth);
    const access = await this.policy.resolveDirectConversationAccess(auth.userId, conversationId);

    return this.db.transaction(async (tx) => {
      const conv = await this.repo.lockConversationById(conversationId, tx);
      if (!conv) throw conversationNotFoundError();
      const pollRes = await tx.query<{
        id: string | number;
        message_id: string | number;
        creator_user_id: string | number;
        question: string;
        allows_multiple: boolean;
        is_anonymous: boolean;
        closes_at: string | Date | null;
        closed_at: string | Date | null;
        deleted_at: string | Date | null;
        created_at: string | Date;
      }>(
        `SELECT id, message_id, creator_user_id, question, allows_multiple, is_anonymous,
                closes_at, closed_at, deleted_at, created_at
         FROM polls
         WHERE id = $1::bigint AND conversation_id = $2::bigint
         FOR UPDATE`,
        [pollId, conversationId],
      );
      if (pollRes.rows.length === 0 || pollRes.rows[0].deleted_at !== null) {
        throw Errors.notFound('Poll not found.', 'الاستطلاع غير موجود.');
      }
      const poll = pollRes.rows[0];
      if (String(poll.creator_user_id) !== auth.userId) {
        throw Errors.forbidden(
          'POLL_CLOSE_FORBIDDEN',
          'Only the poll creator can close this poll.',
          'يمكن لمنشئ الاستطلاع فقط إغلاقه.',
        );
      }

      const upd = await tx.query<{ closed_at: string | Date }>(
        `UPDATE polls
         SET closed_at = COALESCE(closed_at, NOW()),
             closed_by_user_id = COALESCE(closed_by_user_id, $2::bigint)
         WHERE id = $1::bigint
         RETURNING closed_at`,
        [pollId, auth.userId],
      );
      const updatedPoll = { ...poll, closed_at: upd.rows[0].closed_at };
      const dto = await this.loadPollDto(updatedPoll, auth.userId, tx);

      await this.eventBus.publishAfterCommit(
        tx,
        { rooms: [DomainEventBus.userRoom(auth.userId), DomainEventBus.userRoom(access.peer.id)] },
        {
          type: REALTIME_EVENT_TYPES.POLL_UPDATED,
          entityId: pollId,
          actorId: auth.userId,
          payload: {
            conversationId,
            pollId,
            messageId: String(poll.message_id),
            totalVotes: dto.totalVotes,
            isClosed: dto.isClosed,
            closedAt: dto.closedAt,
            options: dto.options,
          } satisfies RealtimePollUpdatedPayload,
        },
      );

      return dto;
    });
  }

  async getPoll(auth: AuthContext, conversationId: string, pollId: string): Promise<PollDto> {
    this.policy.assertAccountCanRead(auth);
    await this.policy.resolveDirectConversationAccess(auth.userId, conversationId, undefined, {
      allowAnonymizedPeer: true,
    });
    const res = await this.db.query<{
      id: string | number;
      message_id: string | number;
      creator_user_id: string | number;
      question: string;
      allows_multiple: boolean;
      is_anonymous: boolean;
      closes_at: string | Date | null;
      closed_at: string | Date | null;
      deleted_at: string | Date | null;
      created_at: string | Date;
    }>(
      `SELECT id, message_id, creator_user_id, question, allows_multiple, is_anonymous,
              closes_at, closed_at, deleted_at, created_at
       FROM polls
       WHERE id = $1::bigint AND conversation_id = $2::bigint`,
      [pollId, conversationId],
    );
    if (res.rows.length === 0 || res.rows[0].deleted_at !== null) {
      throw Errors.notFound('Poll not found.', 'الاستطلاع غير موجود.');
    }
    return this.loadPollDto(res.rows[0], auth.userId, this.db);
  }

  async getPollVoters(auth: AuthContext, conversationId: string, pollId: string) {
    this.policy.assertAccountCanRead(auth);
    await this.policy.resolveDirectConversationAccess(auth.userId, conversationId, undefined, {
      allowAnonymizedPeer: true,
    });

    const res = await this.db.query<{ is_anonymous: boolean; deleted_at: string | Date | null }>(
      `SELECT is_anonymous, deleted_at FROM polls WHERE id = $1::bigint AND conversation_id = $2::bigint`,
      [pollId, conversationId],
    );
    if (res.rows.length === 0 || res.rows[0].deleted_at !== null) {
      throw Errors.notFound('Poll not found.', 'الاستطلاع غير موجود.');
    }
    if (res.rows[0].is_anonymous) {
      throw Errors.forbidden(
        'POLL_ANONYMOUS',
        'Voter identities are hidden for anonymous polls.',
        'هويات المصوتين مخفية في الاستطلاعات المجهولة.',
      );
    }

    const votesRes = await this.db.query<{
      option_id: string | number;
      user_id: string | number;
      username: string;
      full_name: string;
      voted_at: string | Date;
    }>(
      `SELECT pv.option_id, pv.user_id, u.username, u.full_name, pv.created_at AS voted_at
       FROM poll_votes pv
       JOIN users u ON u.id = pv.user_id
       WHERE pv.poll_id = $1::bigint
       ORDER BY pv.created_at ASC`,
      [pollId],
    );

    return {
      pollId,
      voters: votesRes.rows.map((r) => ({
        optionId: String(r.option_id),
        userId: String(r.user_id),
        username: r.username,
        fullName: r.full_name,
        votedAt: new Date(r.voted_at).toISOString(),
      })),
    };
  }

  // ===========================================================================
  // 2. CHAT-ONLY EVENTS (CHAT-PD-04 — 100% ISOLATED FROM GLOBAL `005` EVENTS!)
  // ===========================================================================

  async createChatEvent(
    auth: AuthContext,
    conversationId: string,
    input: {
      title: string;
      description?: string | null;
      startsAt: string;
      endsAt?: string | null;
      timezone: string;
      locationLabel?: string | null;
      locationLat?: number | null;
      locationLng?: number | null;
    },
  ): Promise<ChatEventDto> {
    this.policy.assertAccountCanWrite(auth);
    if (!isValidIanaTimezone(input.timezone)) {
      throw Errors.validation([{ path: 'timezone', message: 'Must be a valid IANA timezone identifier (e.g. Asia/Aden).' }]);
    }
    const startsMs = new Date(input.startsAt).getTime();
    if (!Number.isFinite(startsMs)) {
      throw Errors.validation([{ path: 'startsAt', message: 'Invalid startsAt timestamp.' }]);
    }
    if (input.endsAt) {
      const endsMs = new Date(input.endsAt).getTime();
      if (!Number.isFinite(endsMs) || endsMs <= startsMs) {
        throw Errors.validation([{ path: 'endsAt', message: 'endsAt must be after startsAt.' }]);
      }
    }

    const access = await this.policy.resolveDirectConversationAccess(auth.userId, conversationId);
    if (
      !access.relationship.isFriend &&
      (access.viewerRow.request_status !== 'accepted' || access.peerRow.request_status !== 'accepted')
    ) {
      throw Errors.conflict(
        'MESSAGE_REQUEST_ACCEPTANCE_REQUIRED',
        'Chat events are permitted only in accepted conversations.',
        'مواعيد المحادثة مسموحة في المحادثات المقبولة فقط.',
      );
    }

    return this.db.transaction(async (tx) => {
      const conv = await this.repo.lockConversationById(conversationId, tx);
      if (!conv) throw conversationNotFoundError();
      await this.policy.resolveDirectPeer(auth.userId, access.peer.id, tx);
      await this.policy.consumeSendQuotas(tx, auth.userId, false);

      const msgRow = await this.repo.insertMessage(
        {
          conversationId,
          senderUserId: auth.userId,
          bodyText: input.title,
          clientMessageId: null,
          messageType: 'event',
          structuredPayloadJson: {
            title: input.title,
            startsAt: input.startsAt,
            timezone: input.timezone,
          },
        },
        tx,
      );
      const messageId = String(msgRow.id);
      const createdAtIso = new Date(msgRow.created_at).toISOString();

      await this.repo.updateConversationAndParticipantsOnMessage(
        { conversationId, recipientUserId: access.peer.id, messageId, createdAtIso },
        tx,
      );

      const evRes = await tx.query<{
        id: string | number;
        created_at: string | Date;
        updated_at: string | Date;
      }>(
        `INSERT INTO chat_events (
           message_id, conversation_id, creator_user_id, title, description,
           starts_at, ends_at, timezone, location_label, location_lat, location_lng
         )
         VALUES ($1::bigint, $2::bigint, $3::bigint, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id, created_at, updated_at`,
        [
          messageId,
          conversationId,
          auth.userId,
          input.title,
          input.description ?? null,
          input.startsAt,
          input.endsAt ?? null,
          input.timezone,
          input.locationLabel ?? null,
          input.locationLat ?? null,
          input.locationLng ?? null,
        ],
      );
      const eventId = String(evRes.rows[0].id);

      // Creator starts with RSVP = 'going'
      await tx.query(
        `INSERT INTO chat_event_attendees (event_id, user_id, rsvp_status)
         VALUES ($1::bigint, $2::bigint, 'going')`,
        [eventId, auth.userId],
      );

      const dto = await this.loadChatEventDto(eventId, conversationId, auth.userId, tx);
      await this.broadcastChatEvent(tx, dto, auth.userId, access.peer.id);
      return dto;
    });
  }

  async updateChatEvent(
    auth: AuthContext,
    conversationId: string,
    eventId: string,
    patch: {
      title?: string;
      description?: string | null;
      startsAt?: string;
      endsAt?: string | null;
      timezone?: string;
      locationLabel?: string | null;
    },
  ): Promise<ChatEventDto> {
    this.policy.assertAccountCanWrite(auth);
    if (patch.timezone !== undefined && !isValidIanaTimezone(patch.timezone)) {
      throw Errors.validation([{ path: 'timezone', message: 'Must be a valid IANA timezone identifier.' }]);
    }
    const access = await this.policy.resolveDirectConversationAccess(auth.userId, conversationId);

    return this.db.transaction(async (tx) => {
      const conv = await this.repo.lockConversationById(conversationId, tx);
      if (!conv) throw conversationNotFoundError();
      const evRes = await tx.query<{
        id: string | number;
        creator_user_id: string | number;
        starts_at: string | Date;
        ends_at: string | Date | null;
        status: string;
        deleted_at: string | Date | null;
      }>(
        `SELECT id, creator_user_id, starts_at, ends_at, status, deleted_at
         FROM chat_events
         WHERE id = $1::bigint AND conversation_id = $2::bigint
         FOR UPDATE`,
        [eventId, conversationId],
      );
      if (evRes.rows.length === 0 || evRes.rows[0].deleted_at !== null) {
        throw Errors.notFound('Chat event not found.', 'الموعد غير موجود.');
      }
      const ev = evRes.rows[0];
      if (String(ev.creator_user_id) !== auth.userId) {
        throw Errors.forbidden('CHAT_EVENT_FORBIDDEN', 'Only the event creator can edit this event.', 'يمكن لمنشئ الموعد فقط تعديله.');
      }
      if (ev.status === 'cancelled') {
        throw Errors.conflict('CHAT_EVENT_CANCELLED', 'Cannot edit a cancelled event.', 'لا يمكن تعديل موعد ملغى.');
      }

      const nextStart = patch.startsAt ?? new Date(ev.starts_at).toISOString();
      const nextEnd = patch.endsAt !== undefined ? patch.endsAt : ev.ends_at ? new Date(ev.ends_at).toISOString() : null;
      if (nextEnd && new Date(nextEnd).getTime() <= new Date(nextStart).getTime()) {
        throw Errors.validation([{ path: 'endsAt', message: 'endsAt must be after startsAt.' }]);
      }

      await tx.query(
        `UPDATE chat_events
         SET title = COALESCE($3, title),
             description = CASE WHEN $4::boolean THEN $5 ELSE description END,
             starts_at = $6,
             ends_at = $7,
             timezone = COALESCE($8, timezone),
             location_label = CASE WHEN $9::boolean THEN $10 ELSE location_label END,
             updated_at = NOW()
         WHERE id = $1::bigint AND conversation_id = $2::bigint`,
        [
          eventId,
          conversationId,
          patch.title ?? null,
          patch.description !== undefined,
          patch.description ?? null,
          nextStart,
          nextEnd,
          patch.timezone ?? null,
          patch.locationLabel !== undefined,
          patch.locationLabel ?? null,
        ],
      );

      const dto = await this.loadChatEventDto(eventId, conversationId, auth.userId, tx);
      await this.broadcastChatEvent(tx, dto, auth.userId, access.peer.id);
      return dto;
    });
  }

  async cancelChatEvent(auth: AuthContext, conversationId: string, eventId: string): Promise<ChatEventDto> {
    this.policy.assertAccountCanWrite(auth);
    const access = await this.policy.resolveDirectConversationAccess(auth.userId, conversationId);

    return this.db.transaction(async (tx) => {
      const conv = await this.repo.lockConversationById(conversationId, tx);
      if (!conv) throw conversationNotFoundError();
      const evRes = await tx.query<{ creator_user_id: string | number; deleted_at: string | Date | null }>(
        `SELECT creator_user_id, deleted_at FROM chat_events
         WHERE id = $1::bigint AND conversation_id = $2::bigint FOR UPDATE`,
        [eventId, conversationId],
      );
      if (evRes.rows.length === 0 || evRes.rows[0].deleted_at !== null) {
        throw Errors.notFound('Chat event not found.', 'الموعد غير موجود.');
      }
      if (String(evRes.rows[0].creator_user_id) !== auth.userId) {
        throw Errors.forbidden('CHAT_EVENT_FORBIDDEN', 'Only the event creator can cancel this event.', 'يمكن لمنشئ الموعد فقط إلغاؤه.');
      }

      await tx.query(
        `UPDATE chat_events
         SET status = 'cancelled', cancelled_at = COALESCE(cancelled_at, NOW()), updated_at = NOW()
         WHERE id = $1::bigint`,
        [eventId],
      );

      const dto = await this.loadChatEventDto(eventId, conversationId, auth.userId, tx);
      await this.broadcastChatEvent(tx, dto, auth.userId, access.peer.id);
      return dto;
    });
  }

  async rsvpChatEvent(
    auth: AuthContext,
    conversationId: string,
    eventId: string,
    status: 'going' | 'maybe' | 'declined',
  ): Promise<ChatEventDto> {
    this.policy.assertAccountCanWrite(auth);
    const access = await this.policy.resolveDirectConversationAccess(auth.userId, conversationId);

    return this.db.transaction(async (tx) => {
      const conv = await this.repo.lockConversationById(conversationId, tx);
      if (!conv) throw conversationNotFoundError();
      await this.policy.resolveDirectPeer(auth.userId, access.peer.id, tx);

      const evRes = await tx.query<{ status: string; deleted_at: string | Date | null }>(
        `SELECT status, deleted_at FROM chat_events
         WHERE id = $1::bigint AND conversation_id = $2::bigint FOR UPDATE`,
        [eventId, conversationId],
      );
      if (evRes.rows.length === 0 || evRes.rows[0].deleted_at !== null) {
        throw Errors.notFound('Chat event not found.', 'الموعد غير موجود.');
      }
      if (evRes.rows[0].status === 'cancelled') {
        throw Errors.conflict('CHAT_EVENT_CANCELLED', 'Cannot RSVP to a cancelled event.', 'لا يمكن تأكيد الحضور لموعد ملغى.');
      }

      await tx.query(
        `INSERT INTO chat_event_attendees (event_id, user_id, rsvp_status, updated_at)
         VALUES ($1::bigint, $2::bigint, $3, NOW())
         ON CONFLICT (event_id, user_id) DO UPDATE
         SET rsvp_status = EXCLUDED.rsvp_status, updated_at = NOW()`,
        [eventId, auth.userId, status],
      );

      const dto = await this.loadChatEventDto(eventId, conversationId, auth.userId, tx);
      await this.broadcastChatEvent(tx, dto, auth.userId, access.peer.id);
      return dto;
    });
  }

  async getChatEvent(auth: AuthContext, conversationId: string, eventId: string): Promise<ChatEventDto> {
    this.policy.assertAccountCanRead(auth);
    await this.policy.resolveDirectConversationAccess(auth.userId, conversationId, undefined, {
      allowAnonymizedPeer: true,
    });
    return this.loadChatEventDto(eventId, conversationId, auth.userId, this.db);
  }

  private async loadPollDto(
    poll: {
      id: string | number;
      message_id: string | number;
      creator_user_id: string | number;
      question: string;
      allows_multiple: boolean;
      is_anonymous: boolean;
      closes_at: string | Date | null;
      closed_at: string | Date | null;
      created_at: string | Date;
    },
    viewerUserId: string,
    exec: DbExecutor,
  ): Promise<PollDto> {
    const pollId = String(poll.id);
    const [optsRes, myRes, convRes] = await Promise.all([
      exec.query<{ id: string | number; position: number; option_text: string; vote_count: number }>(
        `SELECT id, position, option_text, vote_count FROM poll_options WHERE poll_id = $1::bigint ORDER BY position ASC`,
        [pollId],
      ),
      exec.query<{ option_id: string | number }>(
        `SELECT option_id FROM poll_votes WHERE poll_id = $1::bigint AND user_id = $2::bigint`,
        [pollId, viewerUserId],
      ),
      exec.query<{ conversation_id: string | number }>(`SELECT conversation_id FROM polls WHERE id = $1::bigint`, [
        pollId,
      ]),
    ]);
    const options: PollOptionDto[] = optsRes.rows.map((o) => ({
      id: String(o.id),
      position: Number(o.position),
      optionText: o.option_text,
      voteCount: Number(o.vote_count),
    }));
    const totalVotes = options.reduce((acc, o) => acc + o.voteCount, 0);
    const closedAt = poll.closed_at ? new Date(poll.closed_at).toISOString() : null;
    const closesAt = poll.closes_at ? new Date(poll.closes_at).toISOString() : null;
    const isClosed = closedAt !== null || (closesAt !== null && new Date(closesAt).getTime() <= Date.now());

    return {
      id: pollId,
      messageId: String(poll.message_id),
      conversationId: String(convRes.rows[0].conversation_id),
      creatorUserId: String(poll.creator_user_id),
      question: poll.question,
      allowsMultiple: Boolean(poll.allows_multiple),
      isAnonymous: Boolean(poll.is_anonymous),
      closesAt,
      closedAt,
      isClosed,
      totalVotes,
      options,
      mySelectedOptionIds: myRes.rows.map((r) => String(r.option_id)),
      createdAt: new Date(poll.created_at).toISOString(),
    };
  }

  private async loadChatEventDto(
    eventId: string,
    conversationId: string,
    viewerUserId: string,
    exec: DbExecutor,
  ): Promise<ChatEventDto> {
    const evRes = await exec.query<{
      id: string | number;
      message_id: string | number;
      conversation_id: string | number;
      creator_user_id: string | number;
      title: string;
      description: string | null;
      starts_at: string | Date;
      ends_at: string | Date | null;
      timezone: string;
      location_label: string | null;
      location_lat: number | null;
      location_lng: number | null;
      status: 'scheduled' | 'cancelled';
      cancelled_at: string | Date | null;
      deleted_at: string | Date | null;
      created_at: string | Date;
      updated_at: string | Date;
    }>(
      `SELECT id, message_id, conversation_id, creator_user_id, title, description,
              starts_at, ends_at, timezone, location_label, location_lat, location_lng,
              status, cancelled_at, deleted_at, created_at, updated_at
       FROM chat_events
       WHERE id = $1::bigint AND conversation_id = $2::bigint`,
      [eventId, conversationId],
    );
    if (evRes.rows.length === 0 || evRes.rows[0].deleted_at !== null) {
      throw Errors.notFound('Chat event not found.', 'الموعد غير موجود.');
    }
    const ev = evRes.rows[0];
    const attRes = await exec.query<{ user_id: string | number; rsvp_status: 'going' | 'maybe' | 'declined' }>(
      `SELECT user_id, rsvp_status FROM chat_event_attendees WHERE event_id = $1::bigint`,
      [eventId],
    );
    const counts = { going: 0, maybe: 0, declined: 0 };
    let myRsvp: 'going' | 'maybe' | 'declined' | null = null;
    for (const a of attRes.rows) {
      counts[a.rsvp_status] += 1;
      if (String(a.user_id) === viewerUserId) myRsvp = a.rsvp_status;
    }
    return {
      id: String(ev.id),
      messageId: String(ev.message_id),
      conversationId: String(ev.conversation_id),
      creatorUserId: String(ev.creator_user_id),
      title: ev.title,
      description: ev.description ?? null,
      startsAt: new Date(ev.starts_at).toISOString(),
      endsAt: ev.ends_at ? new Date(ev.ends_at).toISOString() : null,
      timezone: ev.timezone,
      locationLabel: ev.location_label ?? null,
      locationLat: ev.location_lat ?? null,
      locationLng: ev.location_lng ?? null,
      status: ev.status,
      cancelledAt: ev.cancelled_at ? new Date(ev.cancelled_at).toISOString() : null,
      counts,
      myRsvp,
      createdAt: new Date(ev.created_at).toISOString(),
      updatedAt: new Date(ev.updated_at).toISOString(),
    };
  }

  private async broadcastChatEvent(
    tx: DbExecutor,
    dto: ChatEventDto,
    actorUserId: string,
    peerUserId: string,
  ): Promise<void> {
    await this.eventBus.publishAfterCommit(
      tx,
      { rooms: [DomainEventBus.userRoom(actorUserId), DomainEventBus.userRoom(peerUserId)] },
      {
        type: REALTIME_EVENT_TYPES.CHAT_EVENT_UPDATED,
        entityId: dto.id,
        actorId: actorUserId,
        payload: {
          conversationId: dto.conversationId,
          eventId: dto.id,
          messageId: dto.messageId,
          title: dto.title,
          status: dto.status,
          startsAt: dto.startsAt,
          endsAt: dto.endsAt,
          timezone: dto.timezone,
          counts: dto.counts,
        } satisfies RealtimeChatEventUpdatedPayload,
      },
    );
  }
}
