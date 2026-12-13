import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { z } from 'zod';
import { YamnaRequest } from '../../kernel/request-context';
import { AuthGuard } from '../authorization/auth.guard';
import { ProductionOpsService } from './production-ops.service';

const requestExportSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
  })
  .strict();

const uuidSchema = z.string().uuid();

@Controller()
@UseGuards(AuthGuard)
export class ProductionOpsController {
  constructor(@Inject(ProductionOpsService) private readonly ops: ProductionOpsService) {}

  @Post('privacy/data-export')
  async requestDataExport(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = requestExportSchema.parse(body);
    return this.ops.requestDataExport(req.auth!, parsed.currentPassword);
  }

  @Get('privacy/data-export/:jobId')
  async getExportStatus(@Req() req: YamnaRequest, @Param('jobId') jobIdRaw: string) {
    return this.ops.getExportJobStatus(req.auth!, uuidSchema.parse(jobIdRaw));
  }

  @Get('privacy/data-export/:jobId/download')
  async downloadExport(
    @Req() req: YamnaRequest,
    @Param('jobId') jobIdRaw: string,
    @Query('token') token: string | undefined,
    @Res() res: Response,
  ) {
    const jobId = uuidSchema.parse(jobIdRaw);
    const buffer = await this.ops.downloadExportBundle(req.auth!, jobId, token ?? '');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="yamna-export-${jobId}.json"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(HttpStatus.OK).send(buffer);
  }

  @Get('admin/ops/messaging-health')
  async getMessagingHealth(@Req() req: YamnaRequest) {
    return this.ops.getMessagingOpsHealth(req.auth!);
  }

  @Post('admin/ops/retention-dry-run')
  @HttpCode(HttpStatus.OK)
  async runRetentionDryRun(@Req() req: YamnaRequest) {
    return this.ops.runRetentionDryRun(req.auth!);
  }
}
