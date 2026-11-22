import { Controller, Get, Inject, Query, Req, UseGuards } from '@nestjs/common';
import { YamnaRequest } from '../../kernel/request-context';
import { AuthGuard } from '../authorization/auth.guard';
import { DiscoveryService, SearchType } from './discovery.service';

@Controller()
@UseGuards(AuthGuard)
export class DiscoveryController {
  constructor(@Inject(DiscoveryService) private readonly discovery: DiscoveryService) {}

  @Get('search')
  async search(@Req() req: YamnaRequest, @Query('q') q = '', @Query('type') typeRaw = 'all') {
    const allowed: SearchType[] = ['all', 'users', 'posts', 'groups', 'pages'];
    const type: SearchType = allowed.includes(typeRaw as SearchType) ? (typeRaw as SearchType) : 'all';
    return this.discovery.search(req.auth!, q, type);
  }

  @Get('trending')
  async trending(@Req() req: YamnaRequest, @Query('limit') limitRaw?: string) {
    const limit = limitRaw ? Number(limitRaw) : 15;
    return this.discovery.getTrending(req.auth!, Number.isFinite(limit) ? limit : 15);
  }
}
