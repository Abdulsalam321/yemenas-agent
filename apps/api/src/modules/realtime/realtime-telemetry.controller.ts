import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../authorization/auth.guard';
import { RequirePermission } from '../authorization/permission.decorator';
import { PermissionGuard } from '../authorization/permission.guard';
import { RealtimeTelemetryService, RealtimeTelemetrySnapshot } from './realtime-telemetry.service';

/**
 * Admin/SRE-only Real-Time Telemetry Endpoint (Phase P4).
 * Strictly protected by AuthGuard + PermissionGuard (`audit:logs:read`) so operational metrics
 * (active sockets, room sizes, p95 fan-out latency, reconnect rates, errors) never leak publicly.
 */
@Controller('admin/realtime')
@UseGuards(AuthGuard, PermissionGuard)
export class RealtimeTelemetryController {
  constructor(
    @Inject(RealtimeTelemetryService)
    private readonly telemetry: RealtimeTelemetryService,
  ) {}

  @Get('telemetry')
  @RequirePermission('audit:logs:read')
  getTelemetry(): RealtimeTelemetrySnapshot {
    return this.telemetry.getSnapshot();
  }
}
