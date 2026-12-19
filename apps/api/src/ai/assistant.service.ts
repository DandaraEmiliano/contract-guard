import { HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AuditLogService } from '../audit-log/audit-log.service';
import { AuthenticatedUser } from '../auth/auth.types';
import { APP_ENV, AppEnv } from '../config/env';
import { ContractsRepository } from '../contracts/contracts.repository';
import { resolveContractState } from '../contracts/domain/contract-state';
import { ContractsService } from '../contracts/contracts.service';
import { DatabaseService } from '../database/database.service';
import { LedgerService } from '../ledger/ledger.service';
import { todayUtc } from '../shared/dates';
import { toCurrencyString } from '../shared/money';
import { estimateTokens } from './extraction.service';
import {
  CONTRACT_QA_SYSTEM, NOTIFICATION_DRAFT_SYSTEM, PROMPT_VERSIONS, contractQaPrompt, notificationDraftPrompt,
} from './prompts';
import { LLM_PROVIDER, LlmError, LlmProvider, LlmRequest } from './providers/llm-provider';

export type AssistantEvent =
  | { type: 'meta'; interactionId: string; promptVersion: string; provider: string }
  | { type: 'token'; text: string }
  | { type: 'done'; interactionId: string; outputTokens: number | null }
  | { type: 'error'; interactionId: string; message: string; retryable: boolean };

const MAX_DOCUMENT_CHARS = 24_000;

/**
 * Explains and drafts; never decides. Numbers in the prompt come from the
 * deterministic engine and ledger, and every interaction is persisted
 * (scoped to its contract, hence to its Regional).
 */
@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly contracts: ContractsService,
    private readonly repo: ContractsRepository,
    private readonly ledger: LedgerService,
    private readonly auditLog: AuditLogService,
    @Inject(LLM_PROVIDER) private readonly llm: LlmProvider,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async ask(user: AuthenticatedUser, contractId: string, question: string, signal?: AbortSignal): Promise<AsyncIterable<AssistantEvent>> {
    const contract = await this.contracts.assertAccess(user, contractId);
    const events = await this.repo.findEvents(this.db.pool, contractId);
    const today = todayUtc();
    const state = resolveContractState(contract, events, today);
    const balance = await this.ledger.consumed(contractId);
    const findings = await this.db.query<{ rule_code: string; reason: string; difference_amount: string | null }>(
      `SELECT rule_code, reason, difference_amount FROM core.audit_findings
        WHERE contract_id = $1 AND superseded_at IS NULL AND status = 'OPEN' ORDER BY severity, created_at LIMIT 15`,
      [contractId],
    );
    const docs = await this.db.query<{ file_name: string; content: string }>(
      'SELECT file_name, content FROM core.documents WHERE contract_id = $1 ORDER BY uploaded_at NULLS FIRST, id',
      [contractId],
    );
    const facts = {
      contractCode: contract.sourceCode, category: contract.categoryCode, referenceDate: today, status: state.status,
      startDate: state.startDate, endDate: state.endDate, terminationCutoff: state.terminationCutoff,
      ceiling: toCurrencyString(state.ceiling), consumed: balance.consumed,
      legalEvents: events.map((e) => ({ type: e.type, from: e.effectiveFrom, to: e.effectiveTo, newEndDate: e.newEndDate, amount: e.amount?.toFixed(2) ?? null })),
      openFindings: findings.map((f) => ({ ruleCode: f.rule_code, reason: f.reason, difference: f.difference_amount })),
    };
    let documents = docs.map((d) => `[${d.file_name}] ${d.content}`).join('\n\n');
    if (documents.length > MAX_DOCUMENT_CHARS) documents = `${documents.slice(0, MAX_DOCUMENT_CHARS)}\n[documentos truncados por limite de tokens]`;

    return this.run(user, {
      contractId, findingId: null, kind: 'QUESTION', promptVersion: PROMPT_VERSIONS.contractQa, input: question,
      request: { task: 'CONTRACT_QA', system: CONTRACT_QA_SYSTEM, prompt: contractQaPrompt({ facts: JSON.stringify(facts), documents, question }), maxOutputTokens: this.env.AI_MAX_OUTPUT_TOKENS, json: false },
    }, signal);
  }

  async notificationDraft(user: AuthenticatedUser, findingId: string, signal?: AbortSignal): Promise<AsyncIterable<AssistantEvent>> {
    const rows = await this.db.query<{
      contract_id: string; source_code: string; rule_code: string; reason: string; subject_ref: string; competence_date: string | null;
      expected_amount: string | null; charged_amount: string | null; difference_amount: string | null;
    }>(
      `SELECT f.contract_id, c.source_code, f.rule_code, f.reason, f.subject_ref, f.competence_date, f.expected_amount, f.charged_amount, f.difference_amount
         FROM core.audit_findings f JOIN core.contracts c ON c.id = f.contract_id WHERE f.id = $1 AND c.regional_code = $2`,
      [findingId, user.regionalCode],
    );
    const f = rows[0];
    if (!f) throw new NotFoundException('Finding not found');
    const facts = {
      contractCode: f.source_code, supplierReference: f.subject_ref, ruleCode: f.rule_code, reason: f.reason, competenceDate: f.competence_date,
      expectedAmount: f.expected_amount, chargedAmount: f.charged_amount, differenceAmount: f.difference_amount,
    };
    return this.run(user, {
      contractId: f.contract_id, findingId, kind: 'NOTIFICATION_DRAFT', promptVersion: PROMPT_VERSIONS.notificationDraft, input: JSON.stringify(facts),
      request: { task: 'NOTIFICATION_DRAFT', system: NOTIFICATION_DRAFT_SYSTEM, prompt: notificationDraftPrompt({ facts: JSON.stringify(facts) }), maxOutputTokens: this.env.AI_MAX_OUTPUT_TOKENS, json: false },
    }, signal);
  }

  async history(user: AuthenticatedUser, contractId: string) {
    await this.contracts.assertAccess(user, contractId);
    return this.db.query(
      `SELECT i.id, i.kind, i.finding_id AS "findingId", i.prompt_version AS "promptVersion", i.provider, i.input_text AS "input",
              i.output_text AS "output", i.status, i.created_at AS "createdAt", u.display_name AS "requestedBy"
         FROM core.ai_interactions i JOIN core.users u ON u.id = i.requested_by WHERE i.contract_id = $1 ORDER BY i.created_at DESC LIMIT 50`,
      [contractId],
    );
  }

  private async run(
    user: AuthenticatedUser,
    spec: { contractId: string; findingId: string | null; kind: 'QUESTION' | 'NOTIFICATION_DRAFT'; promptVersion: string; input: string; request: Omit<LlmRequest, 'signal'> },
    clientSignal?: AbortSignal,
  ): Promise<AsyncIterable<AssistantEvent>> {
    const inputTokens = estimateTokens(spec.request.system + spec.request.prompt);
    if (inputTokens > this.env.AI_MAX_INPUT_TOKENS) {
      throw new HttpException('Contexto excede o limite de entrada do assistente.', HttpStatus.PAYLOAD_TOO_LARGE);
    }
    // Reserve budget atomically across replicas. Never hold this lock while calling the model.
    const interactionId = await this.db.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 7310004))', [user.id]);
      const { rows: [usage] } = await client.query<{ n: string }>(
        "SELECT count(*) AS n FROM core.ai_interactions WHERE requested_by = $1 AND created_at > clock_timestamp() - interval '1 hour'",
        [user.id],
      );
      if (Number(usage?.n ?? 0) >= this.env.AI_MAX_INTERACTIONS_PER_USER_HOUR) {
        throw new HttpException('Limite horário de uso do assistente atingido. Os dados determinísticos seguem disponíveis.', HttpStatus.TOO_MANY_REQUESTS);
      }
      const { rows: [row] } = await client.query<{ id: string }>(
        `INSERT INTO core.ai_interactions (contract_id, finding_id, kind, prompt_version, provider, input_text, status, input_tokens, requested_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'STREAMING', $7, $8, clock_timestamp()) RETURNING id`,
        [spec.contractId, spec.findingId, spec.kind, spec.promptVersion, this.llm.name, spec.input, inputTokens, user.id],
      );
      return row!.id;
    });
    await this.auditLog.record({ actorId: user.id, action: `AI_${spec.kind}_REQUESTED`, entityType: 'ai_interaction', entityId: interactionId });

    const { db, llm, env, logger } = this;
    return (async function* (): AsyncGenerator<AssistantEvent> {
      yield { type: 'meta', interactionId, promptVersion: spec.promptVersion, provider: llm.name };
      const controller = new AbortController();
      const abort = () => controller.abort();
      if (clientSignal?.aborted) abort();
      else clientSignal?.addEventListener('abort', abort, { once: true });
      // Whole-stream budget: the deterministic data never waits on this.
      const timer = setTimeout(() => controller.abort(), env.AI_TIMEOUT_MS);
      let output = '';
      let actualInputTokens: number | null = null;
      let outputTokens: number | null = null;
      try {
        for await (const chunk of llm.stream({ ...spec.request, signal: controller.signal })) {
          if (controller.signal.aborted) throw new LlmError('AI response timed out', true, 'TIMEOUT');
          if (chunk.type === 'text') {
            output += chunk.text;
            yield { type: 'token', text: chunk.text };
          } else {
            actualInputTokens = chunk.usage.inputTokens;
            outputTokens = chunk.usage.outputTokens;
          }
        }
        await db.query(
          "UPDATE core.ai_interactions SET status = 'COMPLETED', output_text = $2, output_tokens = $3, input_tokens = COALESCE($4, input_tokens), completed_at = now() WHERE id = $1",
          [interactionId, output, outputTokens, actualInputTokens],
        );
        yield { type: 'done', interactionId, outputTokens };
      } catch (error) {
        const llmError = error instanceof LlmError ? error : new LlmError((error as Error).message, false, 'UNAVAILABLE');
        logger.warn(`AI interaction ${interactionId} failed: ${llmError.message}`);
        await db.query(
          "UPDATE core.ai_interactions SET status = 'FAILED', output_text = $2, completed_at = now() WHERE id = $1",
          [interactionId, output || null],
        );
        yield { type: 'error', interactionId, message: 'O assistente de IA está indisponível no momento. Os dados financeiros não foram afetados.', retryable: llmError.retryable };
      } finally {
        clearTimeout(timer);
        clientSignal?.removeEventListener('abort', abort);
      }
    })();
  }
}
