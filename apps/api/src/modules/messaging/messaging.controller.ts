import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { withMeta, YamnaRequest } from '../../kernel/request-context';
import { parseIdParam } from '../../kernel/validation';
import { AuthGuard } from '../authorization/auth.guard';
import { ConversationsService } from './conversations.service';
import { InteractiveMessagingService } from './interactive-messaging.service';
import { MessageRequestsService } from './message-requests.service';
import { MessagesService } from './messages.service';
import {
  acceptRequestSchema,
  createChatEventSchema,
  createPollSchema,
  deleteMessageScopeSchema,
  editMessageSchema,
  forwardMessageSchema,
  markReadByConversationSchema,
  markReadByPeerSchema,
  parseListConversationsQuery,
  parseListMessagesQuery,
  reportMessageSchema,
  resolveIdempotencyKey,
  rsvpChatEventSchema,
  searchMessagesQuerySchema,
  sendMessageSchema,
  setReactionSchema,
  updateChatEventSchema,
  updateConversationPrefsSchema,
  votePollSchema,
} from './messaging.schemas';
import { RichMessagingService } from './rich-messaging.service';

/**
 * Messaging REST Controller hosting strictly the approved endpoints from `04_API_AND_EVENT_CONTRACTS.md`:
 *  - Canonical `/conversations/*` endpoints
 *  - Peer-scoped compatibility bridge `/messages/*`
 *
 * Route ordering invariant: static `/messages/conversations` and `/messages/requests`
 * MUST remain registered before parameterized `/messages/:peerUserId`.
 */
@Controller()
@UseGuards(AuthGuard)
export class MessagingController {
  constructor(
    @Inject(ConversationsService) private readonly conversations: ConversationsService,
    @Inject(MessagesService) private readonly messages: MessagesService,
    @Inject(MessageRequestsService) private readonly requests: MessageRequestsService,
    @Inject(RichMessagingService) private readonly rich: RichMessagingService,
    @Inject(InteractiveMessagingService) private readonly interactive: InteractiveMessagingService,
  ) {}

  // ===========================================================================
  // 1. CONVERSATIONS & MESSAGE REQUESTS LISTING (04 §2.1 & §2.5)
  // ===========================================================================

  @Get('conversations')
  async listConversations(
    @Req() req: YamnaRequest,
    @Query() query: Record<string, unknown>,
  ) {
    const parsed = parseListConversationsQuery(query);
    const res = await this.conversations.listConversations(req.auth!, parsed);
    return withMeta(res.conversations, {
      cursor: res.cursor,
      hasMore: res.hasMore,
      unreadCount: res.unreadCount,
      pendingRequestsCount: res.pendingRequestsCount,
    });
  }

  @Get('messages/conversations')
  async listConversationsBridge(
    @Req() req: YamnaRequest,
    @Query() query: Record<string, unknown>,
  ) {
    const parsed = parseListConversationsQuery(query);
    const res = await this.conversations.listConversations(req.auth!, parsed);
    return withMeta(res.conversations, {
      cursor: res.cursor,
      hasMore: res.hasMore,
      unreadCount: res.unreadCount,
      pendingRequestsCount: res.pendingRequestsCount,
    });
  }

  @Get('messages/requests')
  async listMessageRequestsBridge(
    @Req() req: YamnaRequest,
    @Query() query: Record<string, unknown>,
  ) {
    const parsed = parseListConversationsQuery(query, 'requests');
    const res = await this.conversations.listConversations(req.auth!, parsed);
    return withMeta(res.conversations, {
      cursor: res.cursor,
      hasMore: res.hasMore,
      unreadCount: res.unreadCount,
      pendingRequestsCount: res.pendingRequestsCount,
    });
  }

  // ===========================================================================
  // 2. MESSAGE REQUEST ACTIONS (04 §2.5 — Explicit Acceptance Only)
  // ===========================================================================

  @Post('conversations/:conversationId/accept')
  @HttpCode(HttpStatus.OK)
  async acceptRequestByConversation(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Body() body: unknown,
  ) {
    const parsed = acceptRequestSchema.parse(body ?? {});
    return this.requests.acceptByConversation(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parsed.markAsRead,
    );
  }

  @Post('messages/requests/:peerUserId/accept')
  @HttpCode(HttpStatus.OK)
  async acceptRequestByPeer(
    @Req() req: YamnaRequest,
    @Param('peerUserId') peerUserId: string,
    @Body() body: unknown,
  ) {
    const parsed = acceptRequestSchema.parse(body ?? {});
    return this.requests.acceptByPeer(
      req.auth!,
      parseIdParam(peerUserId, 'peerUserId'),
      parsed.markAsRead,
    );
  }

  @Post('conversations/:conversationId/reject')
  @HttpCode(HttpStatus.OK)
  async rejectRequestByConversation(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
  ) {
    return this.requests.rejectByConversation(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
    );
  }

  @Post('messages/requests/:peerUserId/reject')
  @HttpCode(HttpStatus.OK)
  async rejectRequestByPeer(
    @Req() req: YamnaRequest,
    @Param('peerUserId') peerUserId: string,
  ) {
    return this.requests.rejectByPeer(req.auth!, parseIdParam(peerUserId, 'peerUserId'));
  }

  // ===========================================================================
  // 3. EXPLICIT INCOMING-ONLY READ RECEIPTS (04 §2.4)
  // ===========================================================================

  @Post('conversations/:conversationId/read')
  @HttpCode(HttpStatus.OK)
  async markReadByConversation(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Body() body: unknown,
  ) {
    const parsed = markReadByConversationSchema.parse(body ?? {});
    return this.conversations.markReadByConversation(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parsed.lastReadMessageId,
    );
  }

  @Post('messages/:peerUserId/read')
  @HttpCode(HttpStatus.OK)
  async markReadByPeer(
    @Req() req: YamnaRequest,
    @Param('peerUserId') peerUserId: string,
    @Body() body: unknown,
  ) {
    const parsed = markReadByPeerSchema.parse(body ?? {});
    return this.conversations.markReadByPeer(
      req.auth!,
      parseIdParam(peerUserId, 'peerUserId'),
      parsed.lastReadMessageId,
    );
  }

  // ===========================================================================
  // 4. MESSAGES RETRIEVAL (100% READ-ONLY — 04 §2.2) & SENDING (04 §2.3)
  // ===========================================================================

  @Get('conversations/:conversationId/messages')
  async listMessagesByConversation(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const parsed = parseListMessagesQuery(query);
    const res = await this.messages.getMessagesByConversation(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parsed,
    );
    return withMeta(res.messages, { ...res.meta });
  }

  @Post('conversations/:conversationId/messages')
  async sendMessageByConversation(
    @Req() req: YamnaRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('conversationId') conversationId: string,
    @Body() body: unknown,
  ) {
    const parsed = sendMessageSchema.parse(body);
    const idempotencyKey = resolveIdempotencyKey(
      parsed.clientMessageId,
      req.header('idempotency-key'),
    );
    const structuredPayload =
      parsed.messageType === 'contact'
        ? (parsed.contact as unknown as Record<string, unknown>)
        : parsed.messageType === 'location'
          ? (parsed.location as unknown as Record<string, unknown>)
          : null;
    const result = await this.messages.sendMessageByConversation(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parsed.bodyText ?? null,
      idempotencyKey,
      {
        replyToMessageId: parsed.replyToMessageId ?? null,
        messageType: parsed.messageType,
        structuredPayload,
        attachmentIds: parsed.attachmentIds,
        waveformPeaks: parsed.waveformPeaks,
      },
    );
    res.status(result.isIdempotentReplay ? HttpStatus.OK : HttpStatus.CREATED);
    return withMeta(result.message, { ...result.meta });
  }

  // ===========================================================================
  // 5. PHASE 2E RICH CORE MESSAGING, PREFERENCES & MODERATION (Static routes first!)
  // ===========================================================================

  @Get('conversations/:conversationId/messages/search')
  async searchConversationMessages(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const parsed = searchMessagesQuerySchema.parse(query);
    const res = await this.rich.searchMessages(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parsed,
    );
    return withMeta(res.messages, { cursor: res.cursor, hasMore: res.hasMore });
  }

  @Get('conversations/:conversationId/pins')
  async listPinnedMessages(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
  ) {
    return this.rich.listPinnedMessages(req.auth!, parseIdParam(conversationId, 'conversationId'));
  }

  @Patch('conversations/:conversationId/preferences')
  async updateConversationPreferences(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Body() body: unknown,
  ) {
    const parsed = updateConversationPrefsSchema.parse(body);
    return this.rich.updateConversationPreferences(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parsed,
    );
  }

  @Patch('conversations/:conversationId/messages/:messageId')
  async editMessage(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Param('messageId') messageId: string,
    @Body() body: unknown,
  ) {
    const parsed = editMessageSchema.parse(body);
    return this.rich.editMessage(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parseIdParam(messageId, 'messageId'),
      parsed.bodyText,
    );
  }

  @Delete('conversations/:conversationId/messages/:messageId')
  async deleteMessage(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Param('messageId') messageId: string,
    @Query('scope') scopeRaw?: string,
  ) {
    const scope = deleteMessageScopeSchema.parse(scopeRaw);
    return this.rich.deleteMessage(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parseIdParam(messageId, 'messageId'),
      scope,
    );
  }

  @Put('conversations/:conversationId/messages/:messageId/reaction')
  async setMessageReaction(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Param('messageId') messageId: string,
    @Body() body: unknown,
  ) {
    const parsed = setReactionSchema.parse(body);
    return this.rich.setReaction(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parseIdParam(messageId, 'messageId'),
      parsed.emoji,
    );
  }

  @Delete('conversations/:conversationId/messages/:messageId/reaction')
  async removeMessageReaction(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Param('messageId') messageId: string,
  ) {
    return this.rich.removeReaction(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parseIdParam(messageId, 'messageId'),
    );
  }

  @Post('conversations/:conversationId/messages/:messageId/forward')
  async forwardMessage(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Param('messageId') messageId: string,
    @Body() body: unknown,
  ) {
    const parsed = forwardMessageSchema.parse(body);
    return this.rich.forwardMessage(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parseIdParam(messageId, 'messageId'),
      parsed,
    );
  }

  @Post('conversations/:conversationId/messages/:messageId/pin')
  @HttpCode(HttpStatus.OK)
  async pinMessage(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Param('messageId') messageId: string,
  ) {
    return this.rich.pinMessage(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parseIdParam(messageId, 'messageId'),
    );
  }

  @Delete('conversations/:conversationId/messages/:messageId/pin')
  async unpinMessage(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Param('messageId') messageId: string,
  ) {
    return this.rich.unpinMessage(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parseIdParam(messageId, 'messageId'),
    );
  }

  @Post('conversations/:conversationId/messages/:messageId/report')
  async reportMessage(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Param('messageId') messageId: string,
    @Body() body: unknown,
  ) {
    const parsed = reportMessageSchema.parse(body);
    return this.rich.reportMessage(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parseIdParam(messageId, 'messageId'),
      parsed,
    );
  }

  @Get('moderation/message-reports')
  async listMessageReports(@Req() req: YamnaRequest, @Query('status') status?: string) {
    return this.rich.listMessageReportsForModerator(req.auth!, status);
  }

  // ===========================================================================
  // 6. PHASE 2G INTERACTIVE MESSAGING: POLLS & CHAT-ONLY EVENTS (CHAT-PD-04)
  // ===========================================================================

  @Post('conversations/:conversationId/polls')
  async createPoll(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Body() body: unknown,
  ) {
    const parsed = createPollSchema.parse(body);
    return this.interactive.createPoll(req.auth!, parseIdParam(conversationId, 'conversationId'), parsed);
  }

  @Get('conversations/:conversationId/polls/:pollId')
  async getPoll(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Param('pollId') pollId: string,
  ) {
    return this.interactive.getPoll(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parseIdParam(pollId, 'pollId'),
    );
  }

  @Put('conversations/:conversationId/polls/:pollId/vote')
  async votePoll(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Param('pollId') pollId: string,
    @Body() body: unknown,
  ) {
    const parsed = votePollSchema.parse(body);
    return this.interactive.votePoll(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parseIdParam(pollId, 'pollId'),
      parsed.optionIds,
    );
  }

  @Post('conversations/:conversationId/polls/:pollId/close')
  @HttpCode(HttpStatus.OK)
  async closePoll(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Param('pollId') pollId: string,
  ) {
    return this.interactive.closePoll(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parseIdParam(pollId, 'pollId'),
    );
  }

  @Get('conversations/:conversationId/polls/:pollId/voters')
  async getPollVoters(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Param('pollId') pollId: string,
  ) {
    return this.interactive.getPollVoters(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parseIdParam(pollId, 'pollId'),
    );
  }

  @Post('conversations/:conversationId/events')
  async createChatEvent(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Body() body: unknown,
  ) {
    const parsed = createChatEventSchema.parse(body);
    return this.interactive.createChatEvent(req.auth!, parseIdParam(conversationId, 'conversationId'), parsed);
  }

  @Get('conversations/:conversationId/events/:eventId')
  async getChatEvent(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Param('eventId') eventId: string,
  ) {
    return this.interactive.getChatEvent(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parseIdParam(eventId, 'eventId'),
    );
  }

  @Patch('conversations/:conversationId/events/:eventId')
  async updateChatEvent(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Param('eventId') eventId: string,
    @Body() body: unknown,
  ) {
    const parsed = updateChatEventSchema.parse(body);
    return this.interactive.updateChatEvent(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parseIdParam(eventId, 'eventId'),
      parsed,
    );
  }

  @Post('conversations/:conversationId/events/:eventId/cancel')
  @HttpCode(HttpStatus.OK)
  async cancelChatEvent(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Param('eventId') eventId: string,
  ) {
    return this.interactive.cancelChatEvent(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parseIdParam(eventId, 'eventId'),
    );
  }

  @Put('conversations/:conversationId/events/:eventId/rsvp')
  async rsvpChatEvent(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Param('eventId') eventId: string,
    @Body() body: unknown,
  ) {
    const parsed = rsvpChatEventSchema.parse(body);
    return this.interactive.rsvpChatEvent(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parseIdParam(eventId, 'eventId'),
      parsed.status,
    );
  }

  @Get('messages/:peerUserId')
  async listMessagesByPeer(
    @Req() req: YamnaRequest,
    @Param('peerUserId') peerUserId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const parsed = parseListMessagesQuery(query);
    const res = await this.messages.getMessagesByPeer(
      req.auth!,
      parseIdParam(peerUserId, 'peerUserId'),
      parsed,
    );
    return withMeta(res.messages, { ...res.meta });
  }

  @Post('messages/:peerUserId')
  async sendMessageByPeer(
    @Req() req: YamnaRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('peerUserId') peerUserId: string,
    @Body() body: unknown,
  ) {
    const parsed = sendMessageSchema.parse(body);
    const idempotencyKey = resolveIdempotencyKey(
      parsed.clientMessageId,
      req.header('idempotency-key'),
    );
    const structuredPayload =
      parsed.messageType === 'contact'
        ? (parsed.contact as unknown as Record<string, unknown>)
        : parsed.messageType === 'location'
          ? (parsed.location as unknown as Record<string, unknown>)
          : null;
    const result = await this.messages.sendMessageByPeer(
      req.auth!,
      parseIdParam(peerUserId, 'peerUserId'),
      parsed.bodyText ?? null,
      idempotencyKey,
      {
        replyToMessageId: parsed.replyToMessageId ?? null,
        messageType: parsed.messageType,
        structuredPayload,
        attachmentIds: parsed.attachmentIds,
        waveformPeaks: parsed.waveformPeaks,
      },
    );
    res.status(result.isIdempotentReplay ? HttpStatus.OK : HttpStatus.CREATED);
    return withMeta(result.message, { ...result.meta });
  }
}
