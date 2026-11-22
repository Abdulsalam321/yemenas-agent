import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { withMeta, YamnaRequest } from '../../kernel/request-context';
import { parseIdParam, parseOptionalCursor } from '../../kernel/validation';
import { AuthGuard } from '../authorization/auth.guard';
import { SocialGraphService } from './social-graph.service';
import {
  friendRequestDirectionSchema,
  sendFriendRequestSchema,
  updatePrivacySchema,
  updateProfileSchema,
} from './social.schemas';

@Controller()
@UseGuards(AuthGuard)
export class SocialController {
  constructor(@Inject(SocialGraphService) private readonly social: SocialGraphService) {}

  // --- Profiles & Privacy ---

  @Get('profiles')
  async discoverProfiles(@Req() req: YamnaRequest, @Query('q') q?: string, @Query('limit') limitRaw?: string) {
    const limit = limitRaw ? Number(limitRaw) : 20;
    return this.social.discoverProfiles(req.auth!, q, Number.isFinite(limit) ? limit : 20);
  }

  @Patch('profiles/me')
  async updateMyProfile(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = updateProfileSchema.parse(body);
    return this.social.updateMyProfile(req.auth!, parsed);
  }

  @Get('profiles/:username')
  async getProfile(@Req() req: YamnaRequest, @Param('username') username: string) {
    return this.social.getProfile(req.auth!, username);
  }

  @Get('profiles/:username/friends')
  async listFriends(@Req() req: YamnaRequest, @Param('username') username: string, @Query('cursor') cursorRaw?: string) {
    const page = await this.social.listFriends(req.auth!, username, parseOptionalCursor(cursorRaw));
    return withMeta(page.items, { cursor: page.nextCursor, hasMore: page.hasMore });
  }

  @Get('profiles/:username/followers')
  async listFollowers(@Req() req: YamnaRequest, @Param('username') username: string, @Query('cursor') cursorRaw?: string) {
    const page = await this.social.listConnections(req.auth!, username, 'followers', parseOptionalCursor(cursorRaw));
    return withMeta(page.items, { cursor: page.nextCursor, hasMore: page.hasMore });
  }

  @Get('profiles/:username/following')
  async listFollowing(@Req() req: YamnaRequest, @Param('username') username: string, @Query('cursor') cursorRaw?: string) {
    const page = await this.social.listConnections(req.auth!, username, 'following', parseOptionalCursor(cursorRaw));
    return withMeta(page.items, { cursor: page.nextCursor, hasMore: page.hasMore });
  }

  @Get('privacy')
  async getMyPrivacy(@Req() req: YamnaRequest) {
    return this.social.getMyPrivacy(req.auth!);
  }

  @Patch('privacy')
  async updateMyPrivacy(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = updatePrivacySchema.parse(body);
    return this.social.updateMyPrivacy(req.auth!, parsed);
  }

  // --- Friend Requests & Friendships ---

  @Get('friends/requests')
  async listFriendRequests(@Req() req: YamnaRequest, @Query('direction') dirRaw?: string) {
    const direction = friendRequestDirectionSchema.parse(dirRaw);
    return this.social.listFriendRequests(req.auth!, direction);
  }

  @Post('friends/requests')
  async sendFriendRequest(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = sendFriendRequestSchema.parse(body);
    return this.social.sendFriendRequest(req.auth!, parsed.targetUserId);
  }

  @Post('friends/requests/:requestId/accept')
  @HttpCode(HttpStatus.OK)
  async acceptFriendRequest(@Req() req: YamnaRequest, @Param('requestId') requestId: string) {
    return this.social.acceptFriendRequest(req.auth!, parseIdParam(requestId, 'requestId'));
  }

  @Post('friends/requests/:requestId/reject')
  @HttpCode(HttpStatus.OK)
  async rejectFriendRequest(@Req() req: YamnaRequest, @Param('requestId') requestId: string) {
    return this.social.rejectFriendRequest(req.auth!, parseIdParam(requestId, 'requestId'));
  }

  @Delete('friends/requests/:requestId')
  async cancelFriendRequest(@Req() req: YamnaRequest, @Param('requestId') requestId: string) {
    return this.social.cancelFriendRequest(req.auth!, parseIdParam(requestId, 'requestId'));
  }

  @Delete('friends/:userId')
  async unfriend(@Req() req: YamnaRequest, @Param('userId') userId: string) {
    return this.social.unfriend(req.auth!, parseIdParam(userId, 'userId'));
  }

  // --- Follows & Private-Account Follow Requests ---

  @Get('follows/requests')
  async listFollowRequests(@Req() req: YamnaRequest) {
    return this.social.listFollowRequests(req.auth!);
  }

  @Post('follows/requests/:userId/accept')
  @HttpCode(HttpStatus.OK)
  async acceptFollowRequest(@Req() req: YamnaRequest, @Param('userId') userId: string) {
    return this.social.respondFollowRequest(req.auth!, parseIdParam(userId, 'userId'), 'accept');
  }

  @Post('follows/requests/:userId/reject')
  @HttpCode(HttpStatus.OK)
  async rejectFollowRequest(@Req() req: YamnaRequest, @Param('userId') userId: string) {
    return this.social.respondFollowRequest(req.auth!, parseIdParam(userId, 'userId'), 'reject');
  }

  @Delete('follows/followers/:userId')
  async removeFollower(@Req() req: YamnaRequest, @Param('userId') userId: string) {
    return this.social.removeFollower(req.auth!, parseIdParam(userId, 'userId'));
  }

  @Post('follows/:userId')
  async follow(@Req() req: YamnaRequest, @Param('userId') userId: string) {
    return this.social.follow(req.auth!, parseIdParam(userId, 'userId'));
  }

  @Delete('follows/:userId')
  async unfollow(@Req() req: YamnaRequest, @Param('userId') userId: string) {
    return this.social.unfollow(req.auth!, parseIdParam(userId, 'userId'));
  }

  // --- Bilateral Blocks ---

  @Get('blocks')
  async listBlocks(@Req() req: YamnaRequest) {
    return this.social.listBlocks(req.auth!);
  }

  @Post('blocks/:userId')
  async block(@Req() req: YamnaRequest, @Param('userId') userId: string) {
    return this.social.block(req.auth!, parseIdParam(userId, 'userId'));
  }

  @Delete('blocks/:userId')
  async unblock(@Req() req: YamnaRequest, @Param('userId') userId: string) {
    return this.social.unblock(req.auth!, parseIdParam(userId, 'userId'));
  }
}
