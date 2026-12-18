import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditLogService } from '../audit-log/audit-log.service';
import { AuthenticatedUser } from '../auth/auth.types';
import { DatabaseService } from '../database/database.service';

export const DISMISS_REASONS = ['FALSE_POSITIVE', 'SOURCE_DATA_ERROR', 'CONTRACTUALLY_ACCEPTED', 'DUPLICATE', 'OTHER'] as const;
export type DismissReason = (typeof DISMISS_REASONS)[number];

export interface FindingFilters {
  status?: string | undefined;
  severity?: string | undefined;
  ruleCode?: string | undefined;
  contractId?: string | undefined;
  category?: string | undefined;
  page: number;
  pageSize: number;
}

export interface DecisionCommand {
  decision: 'CONFIRM' | 'DISMISS';
  reasonCode?: DismissReason | undefined;
  comment?: string | undefined;
}

/** Which clauses are relevant for each rule (deterministic keyword lookup, no AI). */
const CLAUSE_KEYWORDS: Record<string, string[]> = {
  SLA_DEFLATOR_NOT_APPLIED: ['nível de serviço', 'sla', 'deflator'],
  AMOUNT_DIVERGENCE: ['preço', 'nível de serviço', 'deflator'],
  UNIT_PRICE_DIVERGENCE: ['preço', 'lpu'],
  RETROACTIVE_ADJUSTMENT_PENDING: ['preço', 'reajuste', 'efeitos a partir'],
  EXECUTION_DURING_SUSPENSION: ['suspens'],
  EXECUTION_AFTER_TERMINATION: ['encerramento', 'data de corte', 'residual'],
  EXECUTION_OUTSIDE_TERM: ['vigência', 'prorroga'],
  CEILING_EXCEEDED: ['valor global', 'acréscimo', 'prorroga'],
};

const FINDING_COLUMNS = `f.id, f.contract_id AS "contractId", c.source_code AS "contractCode", c.category_code AS "categoryCode",
  f.rule_code AS "ruleCode", f.severity, f.status, f.subject_type AS "subjectType", f.subject_ref AS "subjectRef",
  f.competence_date AS "competenceDate", f.expected_amount AS "expectedAmount", f.charged_amount AS "chargedAmount",
  f.difference_amount AS "differenceAmount", f.reason, f.created_at AS "createdAt"`;

@Injectable()
export class FindingsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly auditLog: AuditLogService,
  ) {}

  async list(user: AuthenticatedUser, f: FindingFilters) {
    const params = [user.regionalCode, f.status ?? null, f.severity ?? null, f.ruleCode ?? null, f.contractId ?? null, f.category ?? null];
    const where = `c.regional_code = $1 AND f.superseded_at IS NULL
      AND ($2::text IS NULL OR f.status = $2) AND ($3::text IS NULL OR f.severity = $3) AND ($4::text IS NULL OR f.rule_code = $4)
      AND ($5::uuid IS NULL OR f.contract_id = $5) AND ($6::text IS NULL OR c.category_code = $6)`;
    const [{ total }] = (await this.db.query<{ total: string }>(
      `SELECT count(*) AS total FROM core.audit_findings f JOIN core.contracts c ON c.id = f.contract_id WHERE ${where}`, params,
    )) as [{ total: string }];
    const items = await this.db.query(
      `SELECT ${FINDING_COLUMNS} FROM core.audit_findings f JOIN core.contracts c ON c.id = f.contract_id WHERE ${where}
        ORDER BY CASE f.severity WHEN 'CRITICAL' THEN 0 WHEN 'WARNING' THEN 1 ELSE 2 END, abs(coalesce(f.difference_amount, 0)) DESC, f.created_at, f.id
        LIMIT $7 OFFSET $8`,
      [...params, f.pageSize, (f.page - 1) * f.pageSize],
    );
    return { total: Number(total), page: f.page, pageSize: f.pageSize, items };
  }

  async get(user: AuthenticatedUser, findingId: string) {
    const rows = await this.db.query<Record<string, unknown> & { contractId: string; ruleCode: string; evidence: Record<string, unknown> }>(
      `SELECT ${FINDING_COLUMNS}, f.calculation, f.evidence, f.contract_version AS "contractVersion", f.result_hash AS "resultHash",
              f.audit_run_id AS "auditRunId", f.superseded_at AS "supersededAt", f.superseded_by AS "supersededBy", f.finding_key AS "findingKey"
         FROM core.audit_findings f JOIN core.contracts c ON c.id = f.contract_id
        WHERE f.id = $1 AND c.regional_code = $2`,
      [findingId, user.regionalCode],
    );
    const finding = rows[0];
    if (!finding) throw new NotFoundException('Finding not found');

    const decision = await this.db.query(
      `SELECT d.decision, d.reason_code AS "reasonCode", d.comment, d.decided_at AS "decidedAt", u.display_name AS "decidedBy"
         FROM core.finding_decisions d JOIN core.users u ON u.id = d.decided_by WHERE d.finding_id = $1`,
      [findingId],
    );
    const history = await this.db.query(
      `SELECT f.id, f.status, f.created_at AS "createdAt", f.superseded_at AS "supersededAt", f.difference_amount AS "differenceAmount"
         FROM core.audit_findings f WHERE f.contract_id = $1 AND f.finding_key = $2 ORDER BY f.created_at`,
      [finding.contractId, finding.findingKey],
    );
    return { ...finding, decision: decision[0] ?? null, history, clauses: await this.relatedClauses(finding.contractId, finding.ruleCode) };
  }

  private async relatedClauses(contractId: string, ruleCode: string) {
    const keywords = CLAUSE_KEYWORDS[ruleCode];
    if (!keywords) return [];
    const docs = await this.db.query<{ id: string; file_name: string; doc_type: string; source_ref: string; content: string }>(
      'SELECT id, file_name, doc_type, source_ref, content FROM core.documents WHERE contract_id = $1 ORDER BY uploaded_at NULLS FIRST, id',
      [contractId],
    );
    const clauses: { documentId: string; fileName: string; docType: string; sourceRef: string; text: string }[] = [];
    for (const d of docs) {
      for (const sentence of d.content.split(/(?<=\.)\s+(?=CLÁUSULA|[A-ZÁÉÍÓÚÂÊÔÃÕÇ])/)) {
        const lower = sentence.toLowerCase();
        if (keywords.some((k) => lower.includes(k))) {
          clauses.push({ documentId: d.id, fileName: d.file_name, docType: d.doc_type, sourceRef: d.source_ref, text: sentence.trim() });
        }
      }
    }
    return clauses.slice(0, 6);
  }

  async decide(user: AuthenticatedUser, findingId: string, command: DecisionCommand) {
    return this.db.transaction(async (client) => {
      const { rows } = await client.query<{ id: string; status: string; superseded_at: Date | null; contract_id: string }>(
        `SELECT f.id, f.status, f.superseded_at, f.contract_id FROM core.audit_findings f JOIN core.contracts c ON c.id = f.contract_id
          WHERE f.id = $1 AND c.regional_code = $2 FOR UPDATE OF f`,
        [findingId, user.regionalCode],
      );
      const finding = rows[0];
      if (!finding) throw new NotFoundException('Finding not found');
      if (finding.superseded_at) throw new ConflictException('Finding was superseded by a newer audit result; review the current version');
      if (finding.status !== 'OPEN') throw new ConflictException(`Finding already ${finding.status}`);

      await client.query(
        'INSERT INTO core.finding_decisions (finding_id, decision, reason_code, comment, decided_by) VALUES ($1, $2, $3, $4, $5)',
        [findingId, command.decision, command.reasonCode ?? null, command.comment ?? null, user.id],
      );
      const status = command.decision === 'CONFIRM' ? 'CONFIRMED' : 'DISMISSED';
      await client.query('UPDATE core.audit_findings SET status = $2 WHERE id = $1', [findingId, status]);
      await this.auditLog.record(
        { actorId: user.id, action: `FINDING_${status}`, entityType: 'audit_finding', entityId: findingId, details: { ...command } },
        client,
      );
      return { id: findingId, status };
    });
  }

  async dashboard(user: AuthenticatedUser) {
    const [totals] = await this.db.query<Record<string, string>>(
      `SELECT
         (SELECT count(*) FROM core.contracts WHERE regional_code = $1) AS contracts,
         (SELECT coalesce(sum(b.consumed_amount), 0) FROM core.contract_balances b JOIN core.contracts c ON c.id = b.contract_id WHERE c.regional_code = $1) AS consumed,
         count(*) FILTER (WHERE f.status = 'OPEN') AS open,
         count(*) FILTER (WHERE f.status = 'OPEN' AND f.severity = 'CRITICAL') AS critical,
         count(*) FILTER (WHERE f.status = 'CONFIRMED') AS confirmed,
         count(*) FILTER (WHERE f.status = 'DISMISSED') AS dismissed,
         coalesce(sum(f.difference_amount) FILTER (WHERE f.status IN ('OPEN', 'CONFIRMED') AND f.difference_amount > 0), 0) AS overbilled,
         coalesce(sum(-f.difference_amount) FILTER (WHERE f.status IN ('OPEN', 'CONFIRMED') AND f.difference_amount < 0), 0) AS underbilled
       FROM core.audit_findings f JOIN core.contracts c ON c.id = f.contract_id
      WHERE c.regional_code = $1 AND f.superseded_at IS NULL`,
      [user.regionalCode],
    );
    const byRule = await this.db.query(
      `SELECT f.rule_code AS "ruleCode", count(*)::int AS count, coalesce(sum(abs(f.difference_amount)), 0) AS exposure
         FROM core.audit_findings f JOIN core.contracts c ON c.id = f.contract_id
        WHERE c.regional_code = $1 AND f.superseded_at IS NULL AND f.status = 'OPEN' GROUP BY f.rule_code ORDER BY count DESC`,
      [user.regionalCode],
    );
    const pendingReviews = await this.db.query<{ n: string }>(
      `SELECT count(*) AS n FROM core.ai_extractions x JOIN core.contracts c ON c.id = x.contract_id
        WHERE c.regional_code = $1 AND x.status = 'PENDING_REVIEW'`,
      [user.regionalCode],
    );
    return {
      regionalCode: user.regionalCode,
      contracts: Number(totals?.contracts ?? 0),
      consumed: totals?.consumed ?? '0',
      findings: { open: Number(totals?.open ?? 0), critical: Number(totals?.critical ?? 0), confirmed: Number(totals?.confirmed ?? 0), dismissed: Number(totals?.dismissed ?? 0) },
      exposure: { overbilled: totals?.overbilled ?? '0', underbilled: totals?.underbilled ?? '0' },
      byRule,
      pendingLegalReviews: Number(pendingReviews[0]?.n ?? 0),
    };
  }
}
