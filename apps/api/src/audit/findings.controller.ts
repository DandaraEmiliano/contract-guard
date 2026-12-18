import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { z } from 'zod';
import { AssistantService } from '../ai/assistant.service';
import { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser, Roles } from '../auth/guards';
import { ApiZodBody } from '../shared/openapi';
import { abortOnClose, pipeSse } from '../shared/sse';
import { ZodValidationPipe } from '../shared/zod-validation.pipe';
import { DISMISS_REASONS, FindingsService } from './findings.service';

const listQuery = z.object({
  status: z.enum(['OPEN', 'CONFIRMED', 'DISMISSED']).optional(),
  severity: z.enum(['INFO', 'WARNING', 'CRITICAL']).optional(),
  ruleCode: z.string().regex(/^[A-Z_]{3,60}$/).optional(),
  contractId: z.string().uuid().optional(),
  category: z.string().max(40).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const decisionSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('CONFIRM'), comment: z.string().trim().max(2000).optional() }),
  z.object({ decision: z.literal('DISMISS'), reasonCode: z.enum(DISMISS_REASONS), comment: z.string().trim().min(5).max(2000) }),
]);

@ApiTags('findings')
@ApiBearerAuth()
@Controller('findings')
export class FindingsController {
  constructor(
    private readonly findings: FindingsService,
    private readonly assistant: AssistantService,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Query(new ZodValidationPipe(listQuery)) q: z.infer<typeof listQuery>) {
    return this.findings.list(user, q);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Finding workspace: calculation memory, evidence, contract version, literal clauses, decision' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.findings.get(user, id);
  }

  @Post(':id/decision')
  @Roles('AUDITOR')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm or dismiss (structured feedback) — human authority' })
  @ApiZodBody(decisionSchema)
  decide(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(decisionSchema)) body: z.infer<typeof decisionSchema>) {
    return this.findings.decide(user, id, body);
  }

  @Post(':id/notification-draft')
  @Roles('AUDITOR')
  @ApiOperation({ summary: 'AI-written notification draft (SSE). Amounts come from the deterministic finding.' })
  async draft(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const controller = abortOnClose(res);
    const events = await this.assistant.notificationDraft(user, id, controller.signal);
    await pipeSse(res, controller, events);
  }
}
