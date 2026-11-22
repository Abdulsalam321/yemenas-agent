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
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { YamnaRequest } from '../../kernel/request-context';
import { parseIdParam, parseOptionalSinceId } from '../../kernel/validation';
import { AuthGuard } from '../authorization/auth.guard';
import {
  assignPageAdminSchema,
  createCommunityPostSchema,
  createGroupSchema,
  createPageSchema,
  updateGroupMemberRoleSchema,
} from './communities.schemas';
import { CommunitiesService } from './communities.service';

@Controller()
@UseGuards(AuthGuard)
export class CommunitiesController {
  constructor(@Inject(CommunitiesService) private readonly communities: CommunitiesService) { }

  // --- Groups ---

  @Post('groups')
  async createGroup(@Req() req: YamnaRequest, @Body() body: unknown) {
    return this.communities.createGroup(req.auth!, createGroupSchema.parse(body));
  }

  @Get('groups')
  async listGroups(@Req() req: YamnaRequest, @Query('q') q?: string) {
    return this.communities.listGroups(req.auth!, q);
  }

  @Get('groups/:groupId')
  async getGroup(@Req() req: YamnaRequest, @Param('groupId') groupId: string) {
    return this.communities.getGroup(req.auth!, parseIdParam(groupId, 'groupId'));
  }

  @Post('groups/:groupId/join')
  @HttpCode(HttpStatus.OK)
  async joinGroup(@Req() req: YamnaRequest, @Param('groupId') groupId: string) {
    return this.communities.joinGroup(req.auth!, parseIdParam(groupId, 'groupId'));
  }

  @Post('groups/:groupId/leave')
  @HttpCode(HttpStatus.OK)
  async leaveGroup(@Req() req: YamnaRequest, @Param('groupId') groupId: string) {
    return this.communities.leaveGroup(req.auth!, parseIdParam(groupId, 'groupId'));
  }

  @Get('groups/:groupId/members')
  async listGroupMembers(
    @Req() req: YamnaRequest,
    @Param('groupId') groupId: string,
    @Query('status') statusRaw?: string,
  ) {
    const status = statusRaw === 'pending' ? 'pending' : 'active';
    return this.communities.listGroupMembers(req.auth!, parseIdParam(groupId, 'groupId'), status);
  }

  @Post('groups/:groupId/requests/:userId/approve')
  @HttpCode(HttpStatus.OK)
  async approveJoin(
    @Req() req: YamnaRequest,
    @Param('groupId') groupId: string,
    @Param('userId') userId: string,
  ) {
    return this.communities.decideJoinRequest(
      req.auth!,
      parseIdParam(groupId, 'groupId'),
      parseIdParam(userId, 'userId'),
      'approve',
    );
  }

  @Post('groups/:groupId/requests/:userId/reject')
  @HttpCode(HttpStatus.OK)
  async rejectJoin(
    @Req() req: YamnaRequest,
    @Param('groupId') groupId: string,
    @Param('userId') userId: string,
  ) {
    return this.communities.decideJoinRequest(
      req.auth!,
      parseIdParam(groupId, 'groupId'),
      parseIdParam(userId, 'userId'),
      'reject',
    );
  }

  @Patch('groups/:groupId/members/:userId/role')
  async updateMemberRole(
    @Req() req: YamnaRequest,
    @Param('groupId') groupId: string,
    @Param('userId') userId: string,
    @Body() body: unknown,
  ) {
    const parsed = updateGroupMemberRoleSchema.parse(body);
    return this.communities.updateGroupMemberRole(
      req.auth!,
      parseIdParam(groupId, 'groupId'),
      parseIdParam(userId, 'userId'),
      parsed.memberRole,
    );
  }

  @Post('groups/:groupId/posts')
  async createGroupPost(@Req() req: YamnaRequest, @Param('groupId') groupId: string, @Body() body: unknown) {
    return this.communities.createGroupPost(req.auth!, parseIdParam(groupId, 'groupId'), createCommunityPostSchema.parse(body));
  }

  @Get('groups/:groupId/posts')
  async listGroupPosts(
    @Req() req: YamnaRequest,
    @Param('groupId') groupId: string,
    @Query('sinceId') sinceIdRaw?: string,
  ) {
    return this.communities.listGroupPosts(
      req.auth!,
      parseIdParam(groupId, 'groupId'),
      parseOptionalSinceId(sinceIdRaw),
    );
  }

  @Post('groups/:groupId/posts/:postId/approve')
  @HttpCode(HttpStatus.OK)
  async approveGroupPost(
    @Req() req: YamnaRequest,
    @Param('groupId') groupId: string,
    @Param('postId') postId: string,
  ) {
    return this.communities.approveGroupPost(
      req.auth!,
      parseIdParam(groupId, 'groupId'),
      parseIdParam(postId, 'postId'),
    );
  }

  // --- Pages ---

  @Post('pages')
  async createPage(@Req() req: YamnaRequest, @Body() body: unknown) {
    return this.communities.createPage(req.auth!, createPageSchema.parse(body));
  }

  @Get('pages')
  async listPages(@Req() req: YamnaRequest, @Query('q') q?: string) {
    return this.communities.listPages(req.auth!, q);
  }

  @Get('pages/:slug')
  async getPage(@Req() req: YamnaRequest, @Param('slug') slug: string) {
    return this.communities.getPageBySlug(req.auth!, slug);
  }

  @Post('pages/:pageId/follow')
  @HttpCode(HttpStatus.OK)
  async followPage(@Req() req: YamnaRequest, @Param('pageId') pageId: string) {
    return this.communities.followPage(req.auth!, parseIdParam(pageId, 'pageId'));
  }

  @Delete('pages/:pageId/follow')
  async unfollowPage(@Req() req: YamnaRequest, @Param('pageId') pageId: string) {
    return this.communities.unfollowPage(req.auth!, parseIdParam(pageId, 'pageId'));
  }

  @Post('pages/:pageId/admins')
  async assignPageAdmin(@Req() req: YamnaRequest, @Param('pageId') pageId: string, @Body() body: unknown) {
    const parsed = assignPageAdminSchema.parse(body);
    return this.communities.assignPageAdmin(req.auth!, parseIdParam(pageId, 'pageId'), parsed.userId, parsed.adminRole);
  }

  @Delete('pages/:pageId/admins/:userId')
  async removePageAdmin(
    @Req() req: YamnaRequest,
    @Param('pageId') pageId: string,
    @Param('userId') userId: string,
  ) {
    return this.communities.removePageAdmin(
      req.auth!,
      parseIdParam(pageId, 'pageId'),
      parseIdParam(userId, 'userId'),
    );
  }

  @Post('pages/:pageId/posts')
  async createPagePost(@Req() req: YamnaRequest, @Param('pageId') pageId: string, @Body() body: unknown) {
    return this.communities.createPagePost(req.auth!, parseIdParam(pageId, 'pageId'), createCommunityPostSchema.parse(body));
  }

  @Get('pages/:pageId/posts')
  async listPagePosts(@Req() req: YamnaRequest, @Param('pageId') pageId: string) {
    return this.communities.listPagePosts(req.auth!, parseIdParam(pageId, 'pageId'));
  }
}
