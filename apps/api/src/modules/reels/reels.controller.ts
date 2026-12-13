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
import { withMeta, YamnaRequest } from '../../kernel/request-context';
import { parseIdParam } from '../../kernel/validation';
import { AuthGuard } from '../authorization/auth.guard';
import {
  createReelCommentSchema,
  createReelSchema,
  editReelCommentSchema,
  likeReelSchema,
  recordReelViewSchema,
  reportReelSchema,
  shareReelSchema,
  updateReelSchema,
} from './reels.schemas';
import { ReelsService } from './reels.service';

@Controller()
@UseGuards(AuthGuard)
export class ReelsController {
  constructor(@Inject(ReelsService) private readonly reels: ReelsService) { }

  @Post('reels')
  async createReel(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = createReelSchema.parse(body);
    return this.reels.createReel(req.auth!, parsed);
  }

  @Get('reels/feed')
  async getFeed(
    @Req() req: YamnaRequest,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
    @Query('tag') tag?: string,
    @Query('audio') audio?: string,
    @Query('savedOnly') savedOnlyRaw?: string,
    @Query('followingOnly') followingOnlyRaw?: string,
  ) {
    const limit = limitRaw ? Number(limitRaw) : 15;
    const offset = offsetRaw ? Number(offsetRaw) : 0;
    const res = await this.reels.getFeed(req.auth!, {
      limit: Number.isFinite(limit) ? limit : 15,
      offset: Number.isFinite(offset) ? offset : 0,
      tag,
      audio,
      savedOnly: savedOnlyRaw === 'true' || savedOnlyRaw === '1',
      followingOnly: followingOnlyRaw === 'true' || followingOnlyRaw === '1',
    });
    return withMeta(res.items, {
      cursor: res.nextOffset !== null ? String(res.nextOffset) : null,
      hasMore: res.hasMore,
    });
  }

  @Get('reels/drafts')
  async getMyDrafts(@Req() req: YamnaRequest) {
    const res = await this.reels.getFeed(req.auth!, { draftsOnly: true, limit: 30 });
    return res.items;
  }

  @Get('reels/moderation/reports')
  async listModerationReports(@Req() req: YamnaRequest) {
    return this.reels.listModerationReports(req.auth!);
  }

  @Get('profiles/:username/reels')
  async getCreatorReels(@Req() req: YamnaRequest, @Param('username') username: string) {
    const res = await this.reels.getFeed(req.auth!, { creatorUsername: username, limit: 30 });
    return res.items;
  }

  @Get('reels/:reelId')
  async getReel(@Req() req: YamnaRequest, @Param('reelId') reelId: string) {
    return this.reels.getReelById(req.auth!, parseIdParam(reelId, 'reelId'));
  }

  @Patch('reels/:reelId')
  async updateReel(@Req() req: YamnaRequest, @Param('reelId') reelId: string, @Body() body: unknown) {
    const parsed = updateReelSchema.parse(body);
    return this.reels.updateReel(req.auth!, parseIdParam(reelId, 'reelId'), parsed);
  }

  @Delete('reels/:reelId')
  async deleteReel(@Req() req: YamnaRequest, @Param('reelId') reelId: string) {
    return this.reels.deleteReel(req.auth!, parseIdParam(reelId, 'reelId'), req.ctx);
  }

  @Post('reels/:reelId/like')
  @HttpCode(HttpStatus.OK)
  async toggleLike(@Req() req: YamnaRequest, @Param('reelId') reelId: string, @Body() body: unknown) {
    const parsed = likeReelSchema.parse(body ?? {});
    return this.reels.toggleLike(req.auth!, parseIdParam(reelId, 'reelId'), parsed.reactionType);
  }

  @Post('reels/:reelId/save')
  @HttpCode(HttpStatus.OK)
  async toggleSave(@Req() req: YamnaRequest, @Param('reelId') reelId: string) {
    return this.reels.toggleSave(req.auth!, parseIdParam(reelId, 'reelId'));
  }

  @Post('reels/:reelId/share')
  @HttpCode(HttpStatus.OK)
  async shareReel(@Req() req: YamnaRequest, @Param('reelId') reelId: string, @Body() body: unknown) {
    const parsed = shareReelSchema.parse(body ?? {});
    return this.reels.recordShare(req.auth!, parseIdParam(reelId, 'reelId'), parsed);
  }

  @Post('reels/:reelId/view')
  @HttpCode(HttpStatus.OK)
  async recordView(@Req() req: YamnaRequest, @Param('reelId') reelId: string, @Body() body: unknown) {
    const parsed = recordReelViewSchema.parse(body ?? {});
    return this.reels.recordView(req.auth!, parseIdParam(reelId, 'reelId'), parsed);
  }

  @Get('reels/:reelId/comments')
  async listComments(@Req() req: YamnaRequest, @Param('reelId') reelId: string) {
    return this.reels.listComments(req.auth!, parseIdParam(reelId, 'reelId'));
  }

  @Post('reels/:reelId/comments')
  async addComment(@Req() req: YamnaRequest, @Param('reelId') reelId: string, @Body() body: unknown) {
    const parsed = createReelCommentSchema.parse(body);
    return this.reels.addComment(req.auth!, parseIdParam(reelId, 'reelId'), parsed);
  }

  @Patch('reels/comments/:commentId')
  async editComment(@Req() req: YamnaRequest, @Param('commentId') commentId: string, @Body() body: unknown) {
    const parsed = editReelCommentSchema.parse(body);
    return this.reels.editComment(req.auth!, parseIdParam(commentId, 'commentId'), parsed);
  }

  @Post('reels/comments/:commentId/like')
  @HttpCode(HttpStatus.OK)
  async toggleCommentLike(@Req() req: YamnaRequest, @Param('commentId') commentId: string, @Body() body: unknown) {
    const parsed = likeReelSchema.parse(body ?? {});
    return this.reels.toggleCommentLike(req.auth!, parseIdParam(commentId, 'commentId'), parsed.reactionType);
  }

  @Delete('reels/comments/:commentId')
  async deleteComment(@Req() req: YamnaRequest, @Param('commentId') commentId: string) {
    return this.reels.deleteComment(req.auth!, parseIdParam(commentId, 'commentId'));
  }

  @Post('reels/:reelId/report')
  @HttpCode(HttpStatus.CREATED)
  async reportReel(@Req() req: YamnaRequest, @Param('reelId') reelId: string, @Body() body: unknown) {
    const parsed = reportReelSchema.parse(body);
    return this.reels.reportReel(req.auth!, parseIdParam(reelId, 'reelId'), parsed, req.ctx);
  }
}
