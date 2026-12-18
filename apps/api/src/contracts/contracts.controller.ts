import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { z } from 'zod';
import { AssistantService } from '../ai/assistant.service';
import { ExtractionService } from '../ai/extraction.service';
import { AuditService } from '../audit/audit.service';
import { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser, Roles } from '../auth/guards';
import { isIsoDate, todayUtc } from '../shared/dates';
import { ApiZodBody } from '../shared/openapi';
import { abortOnClose, pipeSse } from '../shared/sse';
import { ZodValidationPipe } from '../shared/zod-validation.pipe';
import { ContractsService } from './contracts.service';

const isoDate = z.string().refine(isIsoDate, 'expected YYYY-MM-DD');
const listQuery = z.object({ category: z.string().max(40).optional(), search: z.string().max(40).optional() });
const stateQuery = z.object({ competence: isoDate.optional(), knownAt: z.string().datetime({ offset: true }).optional() });
const timelineQuery = z.object({ competence: isoDate.optional() });
const askSchema = z.object({ question: z.string().trim().min(3).max(1000) });

@ApiTags('contracts')
@ApiBearerAuth()
@Controller('contracts')
export class ContractsController {
  constructor(
    private readonly contracts: ContractsService,
    private readonly audit: AuditService,
    private readonly extractions: ExtractionService,
    private readonly assistant: AssistantService,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Query(new ZodValidationPipe(listQuery)) q: z.infer<typeof listQuery>) {
    return this.contracts.list(user, q);
  }

  @Get(':id')
  detail(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.contracts.detail(user, id);
  }

  @Get(':id/state')
  @ApiOperation({ summary: 'Contract state for a competence date, optionally as known at a past instant (bitemporal)' })
  state(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Query(new ZodValidationPipe(stateQuery)) q: z.infer<typeof stateQuery>) {
    return this.contracts.state(user, id, q.competence ?? todayUtc(), q.knownAt ? new Date(q.knownAt) : undefined);
  }

  @Get(':id/timeline')
  timeline(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Query(new ZodValidationPipe(timelineQuery)) q: z.infer<typeof timelineQuery>) {
    return this.contracts.timeline(user, id, q.competence ?? todayUtc());
  }

  @Get(':id/ledger')
  ledger(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.contracts.ledgerEntries(user, id);
  }

  @Get(':id/documents')
  documents(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.contracts.documents(user, id);
  }

  @Post(':id/audit-runs')
  @Roles('AUDITOR')
  @ApiOperation({ summary: 'Re-run the deterministic audit (idempotent)' })
  async runAudit(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.contracts.assertAccess(user, id);
    return this.audit.runForContract(id, `user:${user.id}`);
  }

  @Get(':id/extractions')
  async listExtractions(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.contracts.assertAccess(user, id);
    return this.extractions.listForContract(id);
  }

  @Post(':id/extractions')
  @Roles('LEGAL_REVIEWER')
  @HttpCode(200)
  @ApiOperation({ summary: 'Run incremental AI extraction over the contract documents (deduplicated by content hash)' })
  async extract(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.contracts.assertAccess(user, id);
    return this.extractions.extractForContract(id, user.id);
  }

  @Post(':id/ask')
  @Roles('AUDITOR', 'LEGAL_REVIEWER')
  @ApiOperation({ summary: 'Contract Q&A assistant, streamed as Server-Sent Events' })
  @ApiZodBody(askSchema)
  async ask(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(askSchema)) body: z.infer<typeof askSchema>,
    @Res() res: Response,
  ) {
    const controller = abortOnClose(res);
    const events = await this.assistant.ask(user, id, body.question, controller.signal);
    await pipeSse(res, controller, events);
  }

  @Get(':id/ai-interactions')
  interactions(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.assistant.history(user, id);
  }
}
