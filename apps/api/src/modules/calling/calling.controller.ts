import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { YamnaRequest } from '../../kernel/request-context';
import { parseIdParam } from '../../kernel/validation';
import { AuthGuard } from '../authorization/auth.guard';
import { CallingService } from './calling.service';

const initiateCallSchema = z
  .object({
    callType: z.enum(['voice', 'video']),
  })
  .strict();

const uuidParamSchema = z.string().uuid();

@Controller()
@UseGuards(AuthGuard)
export class CallingController {
  constructor(@Inject(CallingService) private readonly calling: CallingService) {}

  @Post('calls/ice-servers')
  @HttpCode(HttpStatus.OK)
  issueIceServers(@Req() req: YamnaRequest) {
    return this.calling.issueIceServers(req.auth!);
  }

  /** SOLE canonical call initiation entrypoint (CONF-04). */
  @Post('conversations/:conversationId/calls')
  async initiateCall(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
    @Body() body: unknown,
  ) {
    const parsed = initiateCallSchema.parse(body);
    return this.calling.initiateCall(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
      parsed.callType,
    );
  }

  @Get('conversations/:conversationId/calls')
  async listConversationCalls(
    @Req() req: YamnaRequest,
    @Param('conversationId') conversationId: string,
  ) {
    return this.calling.listConversationCalls(
      req.auth!,
      parseIdParam(conversationId, 'conversationId'),
    );
  }

  @Get('calls/:callId/signals/:signalId')
  async fetchOversizedSignal(
    @Req() req: YamnaRequest,
    @Param('callId') callIdRaw: string,
    @Param('signalId') signalIdRaw: string,
  ) {
    const callId = uuidParamSchema.parse(callIdRaw);
    const signalId = uuidParamSchema.parse(signalIdRaw);
    return this.calling.fetchOversizedSignal(req.auth!, callId, signalId);
  }
}
