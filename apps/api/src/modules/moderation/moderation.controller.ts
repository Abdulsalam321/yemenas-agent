import {
  Body,
  Controller,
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
import { parseIdParam } from '../../kernel/validation';
import { AuthGuard } from '../authorization/auth.guard';
import { RequirePermission } from '../authorization/permission.decorator';
import { PermissionGuard } from '../authorization/permission.guard';
import { createContentReportSchema, resolveContentReportSchema } from './moderation.schemas';
import { ModerationService } from './moderation.service';

@Controller()
@UseGuards(AuthGuard)
export class ModerationController {
  constructor(@Inject(ModerationService) private readonly moderation: ModerationService) {}

  @Post('reports')
  @HttpCode(HttpStatus.CREATED)
  async createReport(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = createContentReportSchema.parse(body);
    return this.moderation.createReport(req.auth!, parsed, req.ctx);
  }

  @Get('reports/mine')
  async listMyReports(@Req() req: YamnaRequest) {
    return this.moderation.listMyReports(req.auth!);
  }

  @Get('admin/reports')
  @UseGuards(PermissionGuard)
  @RequirePermission('moderation:reports:read')
  async listAdminReports(
    @Req() req: YamnaRequest,
    @Query('status') status?: string,
    @Query('targetType') targetType?: string,
    @Query('limit') limitRaw?: string,
  ) {
    const limit = limitRaw ? Number(limitRaw) : 50;
    return this.moderation.listAdminQueue(req.auth!, {
      status,
      targetType,
      limit: Number.isFinite(limit) ? limit : 50,
    });
  }

  @Patch('admin/reports/:reportId')
  @UseGuards(PermissionGuard)
  @RequirePermission('moderation:actions:create')
  async resolveReport(
    @Req() req: YamnaRequest,
    @Param('reportId') reportId: string,
    @Body() body: unknown,
  ) {
    const parsed = resolveContentReportSchema.parse(body);
    return this.moderation.resolveReport(req.auth!, parseIdParam(reportId, 'reportId'), parsed, req.ctx);
  }
}
