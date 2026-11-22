import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { withMeta, YamnaRequest } from '../../kernel/request-context';
import { parseIdParam, parseOptionalCursor, parseOptionalSinceId } from '../../kernel/validation';
import { AuthGuard } from '../authorization/auth.guard';
import { NotificationsService } from './notifications.service';

const updatePrefsSchema = z
  .object({
    pushEnabled: z.boolean().optional(),
    emailEnabled: z.boolean().optional(),
    friendRequestsPush: z.boolean().optional(),
    commentsPush: z.boolean().optional(),
    reactionsPush: z.boolean().optional(),
    groupsPush: z.boolean().optional(),
  })
  .strict();

const registerDeviceSchema = z
  .object({
    token: z.string().trim().min(16).max(512),
    platform: z.enum(['android', 'web']).default('android'),
  })
  .strict();

@Controller()
@UseGuards(AuthGuard)
export class NotificationsController {
  constructor(@Inject(NotificationsService) private readonly notifications: NotificationsService) { }

  @Get('notifications')
  async listInbox(
    @Req() req: YamnaRequest,
    @Query('cursor') cursorRaw?: string,
    @Query('sinceId') sinceIdRaw?: string,
    @Query('limit') limitRaw?: string,
  ) {
    const limit = limitRaw ? Number(limitRaw) : undefined;
    const page = await this.notifications.listInbox(
      req.auth!,
      parseOptionalCursor(cursorRaw),
      limit && Number.isFinite(limit) ? limit : undefined,
      parseOptionalSinceId(sinceIdRaw),
    );
    return withMeta(page.items, {
      cursor: page.nextCursor,
      hasMore: page.hasMore,
      unreadCount: page.unreadCount,
    });
  }

  @Post('notifications/read-all')
  @HttpCode(HttpStatus.OK)
  async markAllRead(@Req() req: YamnaRequest) {
    return this.notifications.markAllRead(req.auth!);
  }

  @Post('notifications/:notificationId/read')
  @HttpCode(HttpStatus.OK)
  async markRead(@Req() req: YamnaRequest, @Param('notificationId') idRaw: string) {
    return this.notifications.markRead(req.auth!, parseIdParam(idRaw, 'notificationId'));
  }

  @Get('notifications/preferences')
  async getPrefs(@Req() req: YamnaRequest) {
    return this.notifications.getPreferencesByUserId(req.auth!.userId);
  }

  @Patch('notifications/preferences')
  async updatePrefs(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = updatePrefsSchema.parse(body);
    return this.notifications.updatePreferences(req.auth!, parsed);
  }

  @Post('devices')
  async registerDevice(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = registerDeviceSchema.parse(body);
    return this.notifications.registerDeviceToken(req.auth!, parsed.token, parsed.platform);
  }

  @Delete('devices/:token')
  async unregisterDevice(@Req() req: YamnaRequest, @Param('token') token: string) {
    return this.notifications.unregisterDeviceToken(req.auth!, token);
  }
}
