import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AppConfig } from '../../kernel/config';
import { APP_CONFIG } from '../../kernel/crypto.service';
import { RateLimitService } from '../../kernel/rate-limit.service';

const CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // Hourly bounded purge of expired messaging_rate_limits

/**
 * Lifecycle hook managing periodic bounded cleanup of expired `messaging_rate_limits` rows
 * outside test environments (unref'd timer cleared cleanly on module destroy).
 */
@Injectable()
export class MessagingRateLimitCleanupService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(RateLimitService) private readonly rateLimiter: RateLimitService,
  ) {}

  onModuleInit(): void {
    if (this.config.nodeEnv === 'test') return;
    this.timer = setInterval(() => {
      void this.rateLimiter.purgeExpiredMessagingBuckets(1000, 60).catch(() => undefined);
    }, CLEANUP_INTERVAL_MS);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
