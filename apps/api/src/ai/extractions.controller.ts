import { Body, Controller, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser, Roles } from '../auth/guards';
import { ContractsService } from '../contracts/contracts.service';
import { ApiZodBody } from '../shared/openapi';
import { ZodValidationPipe } from '../shared/zod-validation.pipe';
import { ExtractionService } from './extraction.service';

const reviewSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('APPROVE'), approvedIndexes: z.array(z.number().int().min(0)).min(1).max(50), resolutions: z.array(z.object({ index: z.number().int().min(0), masterEventId: z.uuid().nullable() })).max(50).optional(), comment: z.string().trim().max(2000).optional() }),
  z.object({ decision: z.literal('REJECT'), comment: z.string().trim().min(5).max(2000) }),
]);

@ApiTags('ai-extractions')
@ApiBearerAuth()
@Controller('extractions')
export class ExtractionsController {
  constructor(
    private readonly extractions: ExtractionService,
    private readonly contracts: ContractsService,
  ) {}

  @Post(':id/review')
  @Roles('LEGAL_REVIEWER')
  @HttpCode(200)
  @ApiOperation({ summary: 'Approve selected proposals (become legal events) or reject the extraction' })
  @ApiZodBody(reviewSchema)
  async review(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reviewSchema)) body: z.infer<typeof reviewSchema>) {
    const extraction = await this.extractions.findById(id);
    if (!extraction) throw new NotFoundException('Extraction not found');
    await this.contracts.assertAccess(user, extraction.contract_id);
    return this.extractions.review(id, user, {
      decision: body.decision,
      approvedIndexes: body.decision === 'APPROVE' ? body.approvedIndexes : [],
      comment: body.comment,
      resolutions: body.decision === 'APPROVE' ? body.resolutions : undefined,
    });
  }
}
