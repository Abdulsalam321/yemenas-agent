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
  UseGuards,
} from '@nestjs/common';
import { withMeta, YamnaRequest } from '../../kernel/request-context';
import { parseIdParam, parseOptionalCursor, parseOptionalSinceId } from '../../kernel/validation';
import { AuthGuard } from '../authorization/auth.guard';
import {
  createCommentSchema,
  createPostSchema,
  editCommentSchema,
  editPostSchema,
  reactSchema,
  updateUserInterestsSchema,
} from './content.schemas';
import { ContentService } from './content.service';
import type { FeedMode } from './feed.strategy';

@Controller()
@UseGuards(AuthGuard)
export class ContentController {
  constructor(@Inject(ContentService) private readonly content: ContentService) {}

  @Post('posts')
  async createPost(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = createPostSchema.parse(body);
    return this.content.createPost(req.auth!, parsed);
  }

  @Get('feed')
  async getHomeFeed(
    @Req() req: YamnaRequest,
    @Query('cursor') cursorRaw?: string,
    @Query('limit') limitRaw?: string,
    @Query('mode') modeRaw?: string,
    @Query('topic') topicRaw?: string,
  ) {
    const limit = limitRaw ? Number(limitRaw) : undefined;
    const mode: FeedMode = modeRaw === 'interest' ? 'interest' : 'chronological';
    const cursor =
      mode === 'interest'
        ? cursorRaw && /^off:\d{1,6}$/.test(cursorRaw.trim())
          ? cursorRaw.trim()
          : null
        : parseOptionalCursor(cursorRaw);

    const page = await this.content.getHomeFeed(
      req.auth!,
      cursor,
      limit && Number.isFinite(limit) ? limit : undefined,
      { mode, topic: topicRaw?.trim() || null },
    );
    return withMeta(page.items, {
      cursor: page.nextCursor,
      hasMore: page.hasMore,
      strategy: page.strategy,
      ...(page.activeTopic ? { activeTopic: page.activeTopic } : {}),
    });
  }

  @Get('feed/interests')
  async getFeedInterests(@Req() req: YamnaRequest) {
    return this.content.getUserInterests(req.auth!);
  }

  @Put('feed/interests')
  @HttpCode(HttpStatus.OK)
  async updateFeedInterests(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = updateUserInterestsSchema.parse(body);
    return this.content.updateUserInterests(req.auth!, parsed.topics);
  }

  @Get('profiles/:username/posts')
  async getUserTimeline(
    @Req() req: YamnaRequest,
    @Param('username') username: string,
    @Query('cursor') cursorRaw?: string,
    @Query('limit') limitRaw?: string,
  ) {
    const limit = limitRaw ? Number(limitRaw) : undefined;
    const page = await this.content.getUserTimeline(
      req.auth!,
      username,
      parseOptionalCursor(cursorRaw),
      limit && Number.isFinite(limit) ? limit : undefined,
    );
    return withMeta(page.items, { cursor: page.nextCursor, hasMore: page.hasMore });
  }

  @Get('posts/:postId')
  async getPost(@Req() req: YamnaRequest, @Param('postId') postId: string) {
    return this.content.getPostById(req.auth!, parseIdParam(postId, 'postId'));
  }

  @Patch('posts/:postId')
  async editPost(@Req() req: YamnaRequest, @Param('postId') postId: string, @Body() body: unknown) {
    const parsed = editPostSchema.parse(body);
    return this.content.editPost(req.auth!, parseIdParam(postId, 'postId'), parsed);
  }

  @Get('posts/:postId/revisions')
  async listRevisions(@Req() req: YamnaRequest, @Param('postId') postId: string) {
    return this.content.listPostRevisions(req.auth!, parseIdParam(postId, 'postId'));
  }

  @Delete('posts/:postId')
  async deletePost(@Req() req: YamnaRequest, @Param('postId') postId: string) {
    return this.content.deletePost(req.auth!, parseIdParam(postId, 'postId'));
  }

  @Post('posts/:postId/comments')
  async createComment(@Req() req: YamnaRequest, @Param('postId') postId: string, @Body() body: unknown) {
    const parsed = createCommentSchema.parse(body);
    return this.content.createComment(req.auth!, parseIdParam(postId, 'postId'), parsed);
  }

  @Get('posts/:postId/comments')
  async listComments(
    @Req() req: YamnaRequest,
    @Param('postId') postId: string,
    @Query('sinceId') sinceIdRaw?: string,
  ) {
    return this.content.listComments(
      req.auth!,
      parseIdParam(postId, 'postId'),
      parseOptionalSinceId(sinceIdRaw),
    );
  }

  @Patch('comments/:commentId')
  async editComment(@Req() req: YamnaRequest, @Param('commentId') commentId: string, @Body() body: unknown) {
    const parsed = editCommentSchema.parse(body);
    return this.content.editComment(req.auth!, parseIdParam(commentId, 'commentId'), parsed);
  }

  @Delete('comments/:commentId')
  async deleteComment(@Req() req: YamnaRequest, @Param('commentId') commentId: string) {
    return this.content.deleteComment(req.auth!, parseIdParam(commentId, 'commentId'));
  }

  @Put('reactions')
  @HttpCode(HttpStatus.OK)
  async react(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = reactSchema.parse(body);
    return this.content.toggleReaction(req.auth!, parsed);
  }
}
