import { Module } from '@nestjs/common';
import { ConversationsService } from './conversations.service';
import { InteractiveMessagingService } from './interactive-messaging.service';
import { MessageRequestsService } from './message-requests.service';
import { MessagesService } from './messages.service';
import { MessagingRateLimitCleanupService } from './messaging-cleanup.service';
import { MessagingEventsService } from './messaging-events.service';
import { MessagingPolicyService } from './messaging-policy.service';
import { MessagingController } from './messaging.controller';
import { MessagingRepository } from './messaging.repository';
import { RichMessagingService } from './rich-messaging.service';

export const MESSAGING_CONTROLLERS = [MessagingController];

export const MESSAGING_PROVIDERS = [
  MessagingRepository,
  MessagingPolicyService,
  MessagingEventsService,
  ConversationsService,
  MessagesService,
  MessageRequestsService,
  RichMessagingService,
  InteractiveMessagingService,
  MessagingRateLimitCleanupService,
];

@Module({
  controllers: MESSAGING_CONTROLLERS,
  providers: MESSAGING_PROVIDERS,
  exports: MESSAGING_PROVIDERS,
})
export class MessagingModule {}
