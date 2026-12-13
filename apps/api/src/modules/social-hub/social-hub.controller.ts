import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { YamnaRequest } from '../../kernel/request-context';
import { parseIdParam } from '../../kernel/validation';
import { AuthGuard } from '../authorization/auth.guard';
import {
  createEventSchema,
  createStorySchema,
  reactStorySchema,
  replyStorySchema,
  rsvpEventSchema,
} from './social-hub.schemas';
import { SocialHubService } from './social-hub.service';

@Controller()
@UseGuards(AuthGuard)
export class SocialHubController {
  constructor(@Inject(SocialHubService) private readonly hub: SocialHubService) {}

  // --- Stories ---

  @Post('stories')
  async createStory(@Req() req: YamnaRequest, @Body() body: unknown) {
    return this.hub.createStory(req.auth!, createStorySchema.parse(body));
  }

  @Get('stories')
  async listStories(@Req() req: YamnaRequest) {
    return this.hub.listActiveStories(req.auth!);
  }

  @Get('stories/archive')
  async listArchivedStories(@Req() req: YamnaRequest) {
    return this.hub.listArchivedStories(req.auth!);
  }

  @Post('stories/:storyId/view')
  @HttpCode(HttpStatus.OK)
  async viewStory(@Req() req: YamnaRequest, @Param('storyId') storyId: string) {
    return this.hub.markStoryViewed(req.auth!, parseIdParam(storyId, 'storyId'));
  }

  @Post('stories/:storyId/react')
  @HttpCode(HttpStatus.OK)
  async reactStory(@Req() req: YamnaRequest, @Param('storyId') storyId: string, @Body() body: unknown) {
    const parsed = reactStorySchema.parse(body);
    return this.hub.reactToStory(req.auth!, parseIdParam(storyId, 'storyId'), parsed.reactionType);
  }

  @Get('stories/:storyId/viewers')
  async listStoryViewers(@Req() req: YamnaRequest, @Param('storyId') storyId: string) {
    return this.hub.listStoryViewers(req.auth!, parseIdParam(storyId, 'storyId'));
  }

  @Post('stories/:storyId/reply')
  @HttpCode(HttpStatus.OK)
  async replyStory(@Req() req: YamnaRequest, @Param('storyId') storyId: string, @Body() body: unknown) {
    const parsed = replyStorySchema.parse(body);
    return this.hub.replyToStory(req.auth!, parseIdParam(storyId, 'storyId'), parsed.bodyText);
  }

  @Delete('stories/:storyId')
  async deleteStory(@Req() req: YamnaRequest, @Param('storyId') storyId: string) {
    return this.hub.deleteStory(req.auth!, parseIdParam(storyId, 'storyId'));
  }

  // --- Saved Posts (Bookmarks) ---

  @Post('posts/:postId/save')
  @HttpCode(HttpStatus.OK)
  async savePost(@Req() req: YamnaRequest, @Param('postId') postId: string) {
    return this.hub.savePost(req.auth!, parseIdParam(postId, 'postId'));
  }

  @Delete('posts/:postId/save')
  async unsavePost(@Req() req: YamnaRequest, @Param('postId') postId: string) {
    return this.hub.unsavePost(req.auth!, parseIdParam(postId, 'postId'));
  }

  @Get('saved-posts')
  async listSavedPosts(@Req() req: YamnaRequest) {
    return this.hub.listSavedPosts(req.auth!);
  }

  // --- Events & Occasions ---

  @Post('events')
  async createEvent(@Req() req: YamnaRequest, @Body() body: unknown) {
    return this.hub.createEvent(req.auth!, createEventSchema.parse(body));
  }

  @Get('events')
  async listEvents(@Req() req: YamnaRequest, @Query('category') category?: string) {
    return this.hub.listEvents(req.auth!, category);
  }

  @Post('events/:eventId/rsvp')
  @HttpCode(HttpStatus.OK)
  async rsvpEvent(@Req() req: YamnaRequest, @Param('eventId') eventId: string, @Body() body: unknown) {
    const parsed = rsvpEventSchema.parse(body);
    return this.hub.rsvpEvent(req.auth!, parseIdParam(eventId, 'eventId'), parsed.status);
  }
}
