import { Injectable, NotFoundException } from '@nestjs/common';
import { ContractsRepository } from '../contracts/contracts.repository';
import { DatabaseService, Queryable } from '../database/database.service';
import { hashObject } from '../shared/hashing';
import { toCurrencyString } from '../shared/money';
import { AuditEngine } from './engine/audit-engine';
import { FindingDraft } from './engine/types';

export interface AuditRunSummary {
  runId: string;
  contractId: string;
  rulesetVersion: string;
  created: number;
  unchanged: number;
  resolved: number;
}

const amount = (d: FindingDraft['expectedAmount']) => (d ? toCurrencyString(d) : null);

export function findingResultHash(f: FindingDraft): string {
  return hashObject({
    ruleCode: f.ruleCode,
    severity: f.severity,
    subjectType: f.subjectType,
    subjectRef: f.subjectRef,
    competenceDate: f.competenceDate,
    expected: amount(f.expectedAmount),
    charged: amount(f.chargedAmount),
    difference: amount(f.differenceAmount),
    reason: f.reason,
    calculation: f.calculation,
    evidence: f.evidence,
    contractVersion: f.contractVersion,
  });
}

/**
 * Persists engine output with deterministic reprocessing semantics:
 *  - same key, same result hash  -> untouched (keeps its human decision)
 *  - same key, different result  -> previous row superseded, new row OPEN
 *  - key no longer produced      -> previous row superseded (resolved)
 * Findings are never updated in place or deleted, so history stays auditable.
 */
@Injectable()
export class AuditService {
  constructor(
    private readonly db: DatabaseService,
    private readonly contracts: ContractsRepository,
    private readonly engine: AuditEngine,
  ) {}

  async runForContract(contractId: string, triggeredBy: string): Promise<AuditRunSummary> {
    return this.db.transaction(async (client) => {
      // Serialises audits of the same contract; different contracts run in parallel.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 7310002))', [contractId]);
      // Shares the ingestion lock: waits for an in-flight ingestion of this contract and blocks a new
      // one until the audit commits, so all reads below see one consistent version of the contract.
      await client.query('SELECT 1 FROM core.contract_balances WHERE contract_id = $1 FOR SHARE', [contractId]);
      return this.runLocked(client, contractId, triggeredBy);
    });
  }

  /** Caller holds the contract's advisory and balance locks, in that order. */
  async runLocked(client: Queryable, contractId: string, triggeredBy: string): Promise<AuditRunSummary> {
    const input = await this.contracts.loadAuditInput(client, contractId);
    if (!input) throw new NotFoundException('Contract not found');

    const outcome = this.engine.run(input);
    const { rows } = await client.query<{ id: string }>(
      'INSERT INTO core.audit_runs (contract_id, ruleset_version, triggered_by) VALUES ($1, $2, $3) RETURNING id',
      [contractId, outcome.rulesetVersion, triggeredBy],
    );
    const runId = rows[0]!.id;
    const counts = await this.persist(client, contractId, runId, outcome.findings);
    await client.query(
      'UPDATE core.audit_runs SET finished_at = now(), findings_created = $2, findings_unchanged = $3, findings_resolved = $4 WHERE id = $1',
      [runId, counts.created, counts.unchanged, counts.resolved],
    );
    return { runId, contractId, rulesetVersion: outcome.rulesetVersion, ...counts };
  }

  private async persist(client: Queryable, contractId: string, runId: string, drafts: FindingDraft[]) {
    const { rows: current } = await client.query<{ id: string; finding_key: string; result_hash: string }>(
      'SELECT id, finding_key, result_hash FROM core.audit_findings WHERE contract_id = $1 AND superseded_at IS NULL',
      [contractId],
    );
    const currentByKey = new Map(current.map((c) => [c.finding_key, c]));
    let created = 0;
    let unchanged = 0;

    for (const draft of drafts) {
      const hash = findingResultHash(draft);
      const existing = currentByKey.get(draft.findingKey);
      currentByKey.delete(draft.findingKey);
      if (existing?.result_hash === hash) {
        unchanged++;
        continue;
      }
      if (existing) await client.query('UPDATE core.audit_findings SET superseded_at = now() WHERE id = $1', [existing.id]);
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO core.audit_findings (contract_id, audit_run_id, finding_key, rule_code, severity, subject_type, subject_ref,
           competence_date, expected_amount, charged_amount, difference_amount, result_hash, reason, calculation, evidence, contract_version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
        [contractId, runId, draft.findingKey, draft.ruleCode, draft.severity, draft.subjectType, draft.subjectRef, draft.competenceDate,
          amount(draft.expectedAmount), amount(draft.chargedAmount), amount(draft.differenceAmount), hash, draft.reason,
          draft.calculation, draft.evidence, draft.contractVersion],
      );
      if (existing) await client.query('UPDATE core.audit_findings SET superseded_by = $2 WHERE id = $1', [existing.id, rows[0]!.id]);
      created++;
    }

    for (const stale of currentByKey.values()) {
      await client.query('UPDATE core.audit_findings SET superseded_at = now() WHERE id = $1', [stale.id]);
    }
    return { created, unchanged, resolved: currentByKey.size };
  }
}
