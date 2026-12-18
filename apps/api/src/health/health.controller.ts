import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { LLM_PROVIDER, LlmProvider } from '../ai/providers/llm-provider';
import { Public } from '../auth/guards';
import { DatabaseService } from '../database/database.service';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly db: DatabaseService,
    @Inject(LLM_PROVIDER) private readonly llm: LlmProvider,
  ) {}

  /** Readiness depends only on PostgreSQL: the AI provider being down must not take the API out of rotation. */
  @Public()
  @Get()
  async check() {
    try {
      await this.db.query('SELECT 1');
    } catch {
      throw new ServiceUnavailableException({ status: 'down', database: 'unreachable' });
    }
    return { status: 'ok', database: 'up', aiProvider: { name: this.llm.name, model: this.llm.model } };
  }
}
