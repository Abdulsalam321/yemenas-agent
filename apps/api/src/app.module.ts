import { DynamicModule, Module } from '@nestjs/common';
import { AppConfig, loadConfig } from './kernel/config';
import { APP_CONFIG, CryptoService } from './kernel/crypto.service';
import { DatabaseService } from './kernel/database.service';
import { NotificationChannelService } from './kernel/messaging.adapters';
import { RateLimitService } from './kernel/rate-limit.service';
import { AuditController } from './modules/audit/audit.controller';
import { AuditService } from './modules/audit/audit.service';
import { AuthGuard } from './modules/authorization/auth.guard';
import { AuthorizationService } from './modules/authorization/authorization.service';
import { PermissionGuard } from './modules/authorization/permission.guard';
import { RbacController } from './modules/authorization/rbac.controller';
import { RebacService } from './modules/authorization/rebac.service';
import { SessionAuthenticatorService } from './modules/authorization/session-authenticator.service';
import { HealthController } from './modules/health/health.controller';
import { IdentityController } from './modules/identity/identity.controller';
import { IdentityService } from './modules/identity/identity.service';
import { CallingController } from './modules/calling/calling.controller';
import { CallingService } from './modules/calling/calling.service';
import { CommunitiesController } from './modules/communities/communities.controller';
import { CommunitiesService } from './modules/communities/communities.service';
import { ContentController } from './modules/content/content.controller';
import { ContentService } from './modules/content/content.service';
import { ChronologicalFeedStrategy, InterestRankedFeedStrategy } from './modules/content/feed.strategy';
import { DiscoveryController } from './modules/discovery/discovery.controller';
import { DiscoveryService } from './modules/discovery/discovery.service';
import { ChatMediaUploadService } from './modules/media/chat-media-upload.service';
import { MalwareScannerService } from './modules/media/malware-scanner.service';
import { MediaController } from './modules/media/media.controller';
import { MediaService } from './modules/media/media.service';
import { LocalDiskStorageAdapter } from './modules/media/storage.adapter';
import { MESSAGING_CONTROLLERS, MESSAGING_PROVIDERS } from './modules/messaging/messaging.module';
import { ModerationController } from './modules/moderation/moderation.controller';
import { ModerationService } from './modules/moderation/moderation.service';
import { NotificationsController } from './modules/notifications/notifications.controller';
import { NotificationsService } from './modules/notifications/notifications.service';
import { ProductionOpsController } from './modules/ops/production-ops.controller';
import { ProductionOpsService } from './modules/ops/production-ops.service';
import { DomainEventBus } from './modules/realtime/domain-event-bus.service';
import { PgListenNotifyAdapter } from './modules/realtime/pg-listen-notify.adapter';
import { PresenceRegistryService } from './modules/realtime/presence-registry.service';
import {
  InProcessPubSubAdapter,
  REALTIME_PUBSUB_ADAPTER,
  RealtimePubSubAdapter,
} from './modules/realtime/realtime-pubsub.adapter';
import { RealtimeTelemetryController } from './modules/realtime/realtime-telemetry.controller';
import { RealtimeTelemetryService } from './modules/realtime/realtime-telemetry.service';
import { RealtimeGateway } from './modules/realtime/realtime.gateway';
import { ReelsController } from './modules/reels/reels.controller';
import { ReelsService } from './modules/reels/reels.service';
import { SocialHubController } from './modules/social-hub/social-hub.controller';
import { SocialHubService } from './modules/social-hub/social-hub.service';
import { SocialGraphService } from './modules/social/social-graph.service';
import { SocialController } from './modules/social/social.controller';

@Module({})
export class AppModule {
  static register(overrides: Partial<AppConfig> = {}): DynamicModule {
    const config = loadConfig(overrides);
    return {
      module: AppModule,
      controllers: [
        HealthController,
        IdentityController,
        RbacController,
        AuditController,
        SocialController,
        MediaController,
        ContentController,
        NotificationsController,
        CommunitiesController,
        DiscoveryController,
        SocialHubController,
        ...MESSAGING_CONTROLLERS,
        CallingController,
        ProductionOpsController,
        ReelsController,
        ModerationController,
        RealtimeTelemetryController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        DatabaseService,
        CryptoService,
        RateLimitService,
        NotificationChannelService,
        AuditService,
        AuthorizationService,
        RebacService,
        SessionAuthenticatorService,
        RealtimeTelemetryService,
        {
          provide: REALTIME_PUBSUB_ADAPTER,
          inject: [APP_CONFIG, DatabaseService, RealtimeTelemetryService],
          useFactory: (
            cfg: AppConfig,
            db: DatabaseService,
            telemetry: RealtimeTelemetryService,
          ): RealtimePubSubAdapter => {
            if (cfg.realtimePubSub === 'pg_notify') {
              return new PgListenNotifyAdapter({
                connectionString: cfg.databaseUrl!,
                channel: cfg.realtimePgChannel,
                db,
                telemetry,
              });
            }
            return new InProcessPubSubAdapter(telemetry);
          },
        },
        { provide: InProcessPubSubAdapter, useExisting: REALTIME_PUBSUB_ADAPTER },
        PresenceRegistryService,
        DomainEventBus,
        NotificationsService,
        RealtimeGateway,
        AuthGuard,
        PermissionGuard,
        SocialGraphService,
        LocalDiskStorageAdapter,
        MalwareScannerService,
        ChatMediaUploadService,
        MediaService,
        ChronologicalFeedStrategy,
        InterestRankedFeedStrategy,
        ContentService,
        CommunitiesService,
        DiscoveryService,
        SocialHubService,
        ...MESSAGING_PROVIDERS,
        CallingService,
        ProductionOpsService,
        ReelsService,
        ModerationService,
        IdentityService,
      ],
      exports: [
        APP_CONFIG,
        DatabaseService,
        CryptoService,
        RateLimitService,
        NotificationChannelService,
        AuditService,
        AuthorizationService,
        RebacService,
        SessionAuthenticatorService,
        RealtimeTelemetryService,
        REALTIME_PUBSUB_ADAPTER,
        InProcessPubSubAdapter,
        PresenceRegistryService,
        DomainEventBus,
        NotificationsService,
        SocialGraphService,
        MalwareScannerService,
        ChatMediaUploadService,
        MediaService,
        ContentService,
        CommunitiesService,
        DiscoveryService,
        SocialHubService,
        ...MESSAGING_PROVIDERS,
        CallingService,
        ProductionOpsService,
        ReelsService,
        ModerationService,
        IdentityService,
      ],
    };
  }
}
