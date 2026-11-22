import { Controller, Get, Inject } from '@nestjs/common';
import { DatabaseService } from '../../kernel/database.service';

@Controller('health')
export class HealthController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get()
  async check() {
    const res = await this.db.query<{ now: string | Date }>('SELECT NOW() AS now');
    return {
      status: 'ok',
      db: 'connected',
      driver: this.db.getDriver(),
      dbTime: new Date(res.rows[0].now).toISOString(),
    };
  }
}
