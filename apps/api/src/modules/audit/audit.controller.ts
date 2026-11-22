import { Controller, Get, Inject, Query, UseGuards } from '@nestjs/common';
import { withMeta } from '../../kernel/request-context';
import { AuthGuard } from '../authorization/auth.guard';
import { RequirePermission } from '../authorization/permission.decorator';
import { PermissionGuard } from '../authorization/permission.guard';
import { AuditService } from './audit.service';

@Controller('admin/audit-logs')
@UseGuards(AuthGuard, PermissionGuard)
export class AuditController {
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  @Get()
  @RequirePermission('audit:logs:read')
  async listAuditLogs(
    @Query('actionCode') actionCode?: string,
    @Query('actorUserId') actorUserId?: string,
    @Query('targetType') targetType?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limitRaw?: string,
  ) {
    const limit = limitRaw ? Number(limitRaw) : 20;
    const result = await this.audit.list({
      actionCode: actionCode || undefined,
      actorUserId: actorUserId || undefined,
      targetType: targetType || undefined,
      cursor: cursor || undefined,
      limit: Number.isFinite(limit) ? limit : 20,
    });
    return withMeta(result.items, {
      cursor: result.nextCursor,
      hasMore: result.hasMore,
    });
  }
}
