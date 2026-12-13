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
    messagesPush: z.boolean().optional(),
    commentsPush: z.boolean().optional(),
    reactionsPush: z.boolean().optional(),
    groupsPush: z.boolean().optional(),
  })
  .strict();

const registerDeviceSchema = z
  .object({
    token: z.string().trim().min(16).max(1024),
    platform: z.enum(['android', 'ios', 'web']).default('android'),
    provider: z.enum(['firebase', 'apns', 'web_push']).optional(),
    deviceLabel: z.string().trim().max(100).optional(),
    webPushKeys: z
      .object({
        p256dh: z.string().trim().min(16).max(512),
        auth: z.string().trim().min(8).max(256),
      })
      .strict()
      .optional(),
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
    @Query('unreadOnly') unreadOnlyRaw?: string,
    @Query('category') categoryRaw?: string,
  ) {
    const limit = limitRaw ? Number(limitRaw) : undefined;
    const unreadOnly = unreadOnlyRaw === 'true' || unreadOnlyRaw === '1';
    const page = await this.notifications.listInbox(
      req.auth!,
      parseOptionalCursor(cursorRaw),
      limit && Number.isFinite(limit) ? limit : undefined,
      parseOptionalSinceId(sinceIdRaw),
      { unreadOnly, category: categoryRaw?.trim() || undefined },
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

  @Post('notifications/:notificationId/unread')
  @HttpCode(HttpStatus.OK)
  async markUnread(@Req() req: YamnaRequest, @Param('notificationId') idRaw: string) {
    return this.notifications.markUnread(req.auth!, parseIdParam(idRaw, 'notificationId'));
  }

  @Delete('notifications/:notificationId')
  async deleteNotification(@Req() req: YamnaRequest, @Param('notificationId') idRaw: string) {
    return this.notifications.deleteNotification(req.auth!, parseIdParam(idRaw, 'notificationId'));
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
    return this.notifications.registerDeviceToken(req.auth!, parsed.token, parsed.platform, {
      provider: parsed.provider,
      deviceLabel: parsed.deviceLabel,
      webPushKeys: parsed.webPushKeys,
    });
  }

  @Delete('devices/by-id/:deviceId')
  async unregisterDeviceById(@Req() req: YamnaRequest, @Param('deviceId') deviceId: string) {
    return this.notifications.unregisterDeviceById(req.auth!, parseIdParam(deviceId, 'deviceId'));
  }

  @Delete('devices/:token')
  async unregisterDevice(@Req() req: YamnaRequest, @Param('token') token: string) {
    return this.notifications.unregisterDeviceToken(req.auth!, token);
  }
}
