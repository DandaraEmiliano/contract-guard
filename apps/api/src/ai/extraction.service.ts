import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { AuthenticatedUser } from '../auth/auth.types';
import { APP_ENV, AppEnv } from '../config/env';
import { ContractsRepository } from '../contracts/contracts.repository';
import { DatabaseService } from '../database/database.service';
import { addDays } from '../shared/dates';
import { DiscardedProposal, InvalidAiResponseError, duplicateOf, LegalEventProposal, detectPromptInjection, validateExtraction, masterCandidates, sameLegalEffect } from './extraction-validator';
import { LEGAL_EXTRACTION_SYSTEM, PROMPT_VERSIONS, legalExtractionPrompt } from './prompts';
import { LLM_PROVIDER, LlmError, LlmProvider } from './providers/llm-provider';
import { RetryExhaustedError, withRetry } from './resilience';

export type ExtractionOutcome = 'PENDING_REVIEW' | 'NO_CHANGES' | 'FAILED' | 'SKIPPED_DUPLICATE' | 'SKIPPED_TOO_LARGE';

interface DocumentRow {
  id: string;
  contract_id: string;
  source_ref: string;
  doc_type: string;
  file_name: string;
  content: string;
  content_hash: string;
  source_code: string;
}

export interface ExtractionRow {
  id: string;
  document_id: string;
  contract_id: string;
  status: string;
  proposals: LegalEventProposal[];
  discarded_proposals: DiscardedProposal[];
  injection_suspected: boolean;
  prompt_version: string;
  provider: string;
  model: string;
  input_tokens: number | null;
  output_tokens: number | null;
  attempts: number;
  latency_ms: number | null;
  error_message: string | null;
  created_at: Date;
  completed_at: Date | null;
}

export interface ReviewCommand {
  decision: 'APPROVE' | 'REJECT';
  approvedIndexes: number[];
  comment?: string | undefined;
  resolutions?: { index: number; masterEventId: string | null }[] | undefined;
}

/** Rough token estimate (chars/4) used to refuse oversized inputs before paying for them. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

/**
 * AI pipeline for legal documents. Output is a *proposal* stored in
 * ai_extractions; nothing reaches core.legal_events without a human review.
 */
@Injectable()
export class ExtractionService {
  private readonly logger = new Logger(ExtractionService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly contracts: ContractsRepository,
    private readonly audit: AuditService,
    private readonly auditLog: AuditLogService,
    @Inject(LLM_PROVIDER) private readonly llm: LlmProvider,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async extractForContract(contractId: string, actorId: string | null): Promise<{ documentId: string; outcome: ExtractionOutcome }[]> {
    const docs = await this.db.query<DocumentRow>(
      `SELECT d.*, c.source_code FROM core.documents d JOIN core.contracts c ON c.id = d.contract_id
        WHERE d.contract_id = $1 ORDER BY d.recorded_at, d.id`,
      [contractId],
    );
    const results: { documentId: string; outcome: ExtractionOutcome }[] = [];
    for (const doc of docs) results.push({ documentId: doc.id, outcome: await this.extractDocument(doc, actorId) });
    return results;
  }

  async extractAllPending(): Promise<number> {
    await this.releaseStaleProcessing();
    const docs = await this.db.query<DocumentRow>(
      `SELECT d.*, c.source_code FROM core.documents d JOIN core.contracts c ON c.id = d.contract_id
        WHERE NOT EXISTS (SELECT 1 FROM core.ai_extractions x WHERE x.contract_id = d.contract_id AND x.content_hash = d.content_hash
                            AND x.prompt_version = $1 AND x.status <> 'FAILED')
        ORDER BY d.recorded_at, d.id`,
      [PROMPT_VERSIONS.legalExtraction],
    );
    for (const doc of docs) await this.extractDocument(doc, null);
    return docs.length;
  }

  /** A crash mid-call would leave PROCESSING forever and block dedup; such rows are released as FAILED. */
  async releaseStaleProcessing(maxAgeMinutes = 15): Promise<number> {
    const rows = await this.db.query<{ id: string }>(
      `UPDATE core.ai_extractions SET status = 'FAILED', error_message = 'STALE_PROCESSING: worker did not finish', completed_at = now()
        WHERE status = 'PROCESSING' AND created_at < now() - make_interval(mins => $1) RETURNING id`,
      [maxAgeMinutes],
    );
    return rows.length;
  }

  private async extractDocument(doc: DocumentRow, actorId: string | null): Promise<ExtractionOutcome> {
    const prompt = legalExtractionPrompt({ contractCode: doc.source_code, docType: doc.doc_type, fileName: doc.file_name, content: doc.content });
    const inputTokens = estimateTokens(LEGAL_EXTRACTION_SYSTEM + prompt);
    const injection = detectPromptInjection(doc.content);

    // Dedup + concurrency guard: the partial unique index lets only one non-failed
    // extraction exist per (contract, content hash, prompt version).
    const claimed = await this.db.query<{ id: string }>(
      `INSERT INTO core.ai_extractions (document_id, contract_id, content_hash, prompt_version, provider, model, status, injection_suspected, input_tokens)
       VALUES ($1, $2, $3, $4, $5, $6, 'PROCESSING', $7, $8) ON CONFLICT DO NOTHING RETURNING id`,
      [doc.id, doc.contract_id, doc.content_hash, PROMPT_VERSIONS.legalExtraction, this.llm.name, this.llm.model, injection.length > 0, inputTokens],
    );
    const extractionId = claimed[0]?.id;
    if (!extractionId) return 'SKIPPED_DUPLICATE';

    if (inputTokens > this.env.AI_MAX_INPUT_TOKENS) {
      await this.fail(extractionId, 0, null, `INPUT_TOO_LARGE: ~${inputTokens} tokens > limit ${this.env.AI_MAX_INPUT_TOKENS}`);
      return 'SKIPPED_TOO_LARGE';
    }

    const started = Date.now();
    try {
      const currentEvents = await this.contracts.findEvents(this.db.pool, doc.contract_id);
      const { value, attempts } = await withRetry(
        async (signal) => {
          const result = await this.llm.generate({
            task: 'LEGAL_EXTRACTION', system: LEGAL_EXTRACTION_SYSTEM, prompt, maxOutputTokens: this.env.AI_MAX_OUTPUT_TOKENS, json: true, signal,
          });
          try {
            return { result, validation: validateExtraction(result.text, doc.content, currentEvents) };
          } catch (error) {
            // Malformed output is worth one more attempt; the model is not deterministic.
            if (error instanceof InvalidAiResponseError) throw new LlmError(error.message, true, 'INVALID_RESPONSE');
            throw error;
          }
        },
        { maxAttempts: this.env.AI_MAX_ATTEMPTS, baseDelayMs: this.env.AI_BACKOFF_BASE_MS, timeoutMs: this.env.AI_TIMEOUT_MS },
      );
      const status = value.validation.proposals.length > 0 ? 'PENDING_REVIEW' : 'NO_CHANGES';
      await this.db.query(
        `UPDATE core.ai_extractions SET status = $2, proposals = $3, discarded_proposals = $4, input_tokens = COALESCE($5, input_tokens),
           output_tokens = $6, attempts = $7, latency_ms = $8, completed_at = $9 WHERE id = $1`,
        [extractionId, status, JSON.stringify(value.validation.proposals), JSON.stringify(value.validation.discarded),
          value.result.inputTokens, value.result.outputTokens, attempts, Date.now() - started, new Date()],
      );
      await this.auditLog.record({
        actorId, action: 'AI_EXTRACTION_COMPLETED', entityType: 'ai_extraction', entityId: extractionId,
        details: { documentId: doc.id, status, proposals: value.validation.proposals.length, discarded: value.validation.discarded.length, injectionSignals: injection },
      });
      if (status === 'PENDING_REVIEW') await this.audit.runForContract(doc.contract_id, `extraction:${extractionId}`);
      return status;
    } catch (error) {
      const attempts = error instanceof RetryExhaustedError ? error.attempts : 1;
      const message = error instanceof RetryExhaustedError ? error.lastError.message : (error as Error).message;
      this.logger.warn(`Extraction ${extractionId} failed after ${attempts} attempt(s): ${message}`);
      await this.fail(extractionId, attempts, Date.now() - started, message);
      return 'FAILED';
    }
  }

  private async fail(id: string, attempts: number, latency: number | null, message: string): Promise<void> {
    await this.db.query(
      "UPDATE core.ai_extractions SET status = 'FAILED', attempts = $2, latency_ms = $3, error_message = $4, completed_at = now() WHERE id = $1",
      [id, attempts, latency, message.slice(0, 1000)],
    );
  }

  async listForContract(contractId: string) {
    const rows = await this.db.query<ExtractionRow & { file_name: string; doc_type: string; source_ref: string; content: string }>(
      `SELECT x.*, d.file_name, d.doc_type, d.source_ref, d.content,
              CASE WHEN r.id IS NULL THEN NULL ELSE json_build_object('decision', r.decision, 'approvedIndexes', r.approved_indexes,
                'comment', r.comment, 'reviewedBy', u.display_name, 'reviewedAt', r.reviewed_at) END AS review
         FROM core.ai_extractions x JOIN core.documents d ON d.id = x.document_id
         LEFT JOIN core.extraction_reviews r ON r.extraction_id = x.id LEFT JOIN core.users u ON u.id = r.reviewed_by
        WHERE x.contract_id = $1 ORDER BY x.created_at DESC`,
      [contractId],
    );
    // Duplicate hints are recomputed against the events in force now (another proposal may have been approved since).
    const events = await this.contracts.findEvents(this.db.pool, contractId);
    const contract = await this.contracts.findContract(this.db.pool, contractId);
    return rows.map((row) => ({
      ...row,
      proposals: row.proposals.map((p) => {
        const normalized = {
          ...p, effectiveFrom: p.effectiveFrom ?? (p.type === 'TERM_EXTENSION' && contract
            ? addDays(contract.originalEndDate, 1) : contract?.startDate ?? null),
        };
        return { ...p, checks: {
          ...p.checks, possibleDuplicateOf: duplicateOf(normalized, events),
          alreadyApproved: events.some((e) => e.origin === 'APPROVED_EXTRACTION' && sameLegalEffect(normalized, e)),
          masterCandidates: masterCandidates(normalized, events).map((e) => ({ id: e.id, sourceRef: e.sourceRef })),
        } };
      }),
    }));
  }

  async findById(id: string): Promise<ExtractionRow | null> {
    const rows = await this.db.query<ExtractionRow>('SELECT * FROM core.ai_extractions WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  /**
   * Human decision. Approval turns the selected proposals into legal events
   * (origin APPROVED_EXTRACTION, with the literal quote as evidence) and
   * re-runs the deterministic audit for the contract.
   */
  async review(extractionId: string, reviewer: AuthenticatedUser, command: ReviewCommand) {
    const result = await this.db.transaction(async (client) => {
      const { rows } = await client.query<ExtractionRow & { source_ref: string; start_date: string; original_end_date: string }>(
        `SELECT x.*, d.source_ref, c.start_date, c.original_end_date
           FROM core.ai_extractions x JOIN core.documents d ON d.id = x.document_id JOIN core.contracts c ON c.id = x.contract_id
          WHERE x.id = $1 FOR UPDATE OF x`,
        [extractionId],
      );
      const extraction = rows[0];
      if (!extraction) throw new NotFoundException('Extraction not found');
      if (extraction.status !== 'PENDING_REVIEW') throw new ConflictException(`Extraction is ${extraction.status}, not pending review`);

      // Legal events change the contract: serialise with ingestion and audits of the same contract.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 7310002))', [extraction.contract_id]);
      await client.query('SELECT 1 FROM core.contract_balances WHERE contract_id = $1 FOR UPDATE', [extraction.contract_id]);
      const contract = await this.contracts.findContract(client, extraction.contract_id);
      if (!contract || contract.regionalCode !== reviewer.regionalCode) throw new NotFoundException('Extraction not found');
      const observedAt = new Date();
      const indexes = [...new Set(command.approvedIndexes)].sort((a, b) => a - b);
      if (command.decision === 'APPROVE') {
        if (indexes.length === 0) throw new BadRequestException('Approve requires at least one proposal index');
        if (indexes.some((i) => i < 0 || i >= extraction.proposals.length)) throw new BadRequestException('Invalid proposal index');
        if (extraction.injection_suspected && !command.comment?.trim()) {
          throw new BadRequestException('Document has prompt-injection signals: a justification comment is required to approve');
        }
      }

      const resolutions = new Map((command.resolutions ?? []).map((r) => [r.index, r.masterEventId]));
      if (resolutions.size !== (command.resolutions ?? []).length || [...resolutions.keys()].some((i) => !indexes.includes(i))) {
        throw new BadRequestException('Invalid or repeated reconciliation index');
      }
      await client.query(
        'INSERT INTO core.extraction_reviews (extraction_id, decision, approved_indexes, comment, reviewed_by, reviewed_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [extractionId, command.decision, command.decision === 'APPROVE' ? indexes : [], command.comment ?? null, reviewer.id, observedAt],
      );

      const createdEvents: string[] = [];
      if (command.decision === 'APPROVE') {
        for (const index of indexes) {
          const p = extraction.proposals[index]!;
          // Deterministic defaults for dates the document does not state (documented assumption).
          const effectiveFrom =
            p.effectiveFrom ?? (p.type === 'TERM_EXTENSION' ? addDays(contract.originalEndDate, 1) : contract.startDate);
          // Re-query under the shared contract lock, including earlier indexes in this review.
          const events = await this.contracts.findEvents(client, extraction.contract_id, observedAt);
          const normalized = { ...p, effectiveFrom };
          if (events.some((e) => e.origin === 'APPROVED_EXTRACTION' && sameLegalEffect(normalized, e))) {
            throw new ConflictException('Evento jurídico equivalente já aprovado; não será aplicado novamente.');
          }
          const candidates = masterCandidates(normalized, events);
          const resolution = resolutions.get(index);
          let masterSlot: string | null = null;
          if (candidates.length > 0) {
            if (!resolutions.has(index) || !command.comment?.trim()) {
              throw new BadRequestException('Possível duplicidade com o mestre: selecione conciliação ou instrumento distinto e justifique.');
            }
            if (resolution !== null) {
              if (!candidates.some((e) => e.id === resolution)) throw new ConflictException('Evento mestre mudou; atualize a revisão.');
              const { rows: [master] } = await client.query<{ slot: string }>('SELECT slot FROM core.legal_events WHERE id = $1', [resolution]);
              masterSlot = master!.slot;
            }
          } else if (resolutions.has(index)) {
            throw new ConflictException('Candidatos à conciliação mudaram; atualize a revisão.');
          }
          const { rows: inserted } = await client.query<{ id: string }>(
            `INSERT INTO core.legal_events (contract_id, event_type, effective_from, effective_to, new_end_date, amount, origin, slot,
               source_ref, evidence_quote, extraction_id, reconciles_master_slot, recorded_at)
             VALUES ($1, $2, $3, $4, $5, $6, 'APPROVED_EXTRACTION', $7, $8, $9, $10, $11, $12) RETURNING id`,
            [extraction.contract_id, p.type, effectiveFrom, p.effectiveTo, p.newEndDate, p.amount, `EXTRACTION:${extractionId}:${index}`,
              extraction.source_ref, p.evidenceQuote, extractionId, masterSlot, observedAt],
          );
          createdEvents.push(inserted[0]!.id);
        }
      }
      await client.query('UPDATE core.ai_extractions SET status = $2 WHERE id = $1', [extractionId, command.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED']);
      await this.auditLog.record(
        {
          actorId: reviewer.id, action: command.decision === 'APPROVE' ? 'AI_EXTRACTION_APPROVED' : 'AI_EXTRACTION_REJECTED', entityType: 'ai_extraction', entityId: extractionId,
          details: { approvedIndexes: indexes, createdEvents, resolutions: command.resolutions ?? [], comment: command.comment ?? null },
        },
        client,
      );
      // Approval, new legal facts, audit history and finding versions commit together.
      const auditRun = await this.audit.runLocked(client, extraction.contract_id, `review:${extractionId}`);
      return { createdEvents, auditRun };
    });
    return { extractionId, decision: command.decision, createdEventIds: result.createdEvents, auditRun: result.auditRun };
  }
}
