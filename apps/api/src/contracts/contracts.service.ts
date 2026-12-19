import { Injectable, NotFoundException } from '@nestjs/common';
import { AuthenticatedUser } from '../auth/auth.types';
import { DatabaseService } from '../database/database.service';
import { LedgerService } from '../ledger/ledger.service';
import { LocalDate, todayUtc } from '../shared/dates';
import { toCurrencyString } from '../shared/money';
import { ContractsRepository } from './contracts.repository';
import { ContractState, resolveContractState, sortEvents } from './domain/contract-state';
import { ContractFacts } from './domain/types';

export interface ContractListFilters {
  category?: string | undefined;
  search?: string | undefined;
}

export function serializeState(state: ContractState) {
  return {
    competence: state.competence,
    status: state.status,
    startDate: state.startDate,
    endDate: state.endDate,
    terminationCutoff: state.terminationCutoff,
    ceiling: toCurrencyString(state.ceiling),
    suspension: state.activeSuspension
      ? { from: state.activeSuspension.effectiveFrom, to: state.activeSuspension.effectiveTo, eventId: state.activeSuspension.id }
      : null,
    version: state.version,
  };
}

/**
 * Read side for contracts. Every method is scoped by the caller's Regional;
 * a contract of another Regional is reported as not found (no IDOR, no enumeration).
 */
@Injectable()
export class ContractsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly repo: ContractsRepository,
    private readonly ledger: LedgerService,
  ) {}

  async assertAccess(user: AuthenticatedUser, contractId: string): Promise<ContractFacts & { sourceReportedBalance: string | null }> {
    const contract = await this.repo.findContract(this.db.pool, contractId);
    if (!contract || contract.regionalCode !== user.regionalCode) throw new NotFoundException('Contract not found');
    return contract;
  }

  async list(user: AuthenticatedUser, filters: ContractListFilters) {
    const rows = await this.db.query<{
      id: string; source_code: string; category_code: string; regional_code: string; start_date: string; original_end_date: string;
      initial_ceiling: string; consumed_amount: string | null; open_findings: string; critical_findings: string;
    }>(
      `SELECT c.id, c.source_code, c.category_code, c.regional_code, c.start_date, c.original_end_date, c.initial_ceiling,
              b.consumed_amount,
              (SELECT count(*) FROM core.audit_findings f WHERE f.contract_id = c.id AND f.superseded_at IS NULL AND f.status = 'OPEN') AS open_findings,
              (SELECT count(*) FROM core.audit_findings f WHERE f.contract_id = c.id AND f.superseded_at IS NULL AND f.status = 'OPEN' AND f.severity = 'CRITICAL') AS critical_findings
         FROM core.contracts c LEFT JOIN core.contract_balances b ON b.contract_id = c.id
        WHERE c.regional_code = $1
          AND ($2::text IS NULL OR c.category_code = $2)
          AND ($3::text IS NULL OR c.source_code ILIKE '%' || $3 || '%')
        ORDER BY c.source_code LIMIT 500`,
      [user.regionalCode, filters.category ?? null, filters.search ?? null],
    );
    return rows.map((r) => ({
      id: r.id, sourceCode: r.source_code, categoryCode: r.category_code, regionalCode: r.regional_code, startDate: r.start_date,
      originalEndDate: r.original_end_date, initialCeiling: r.initial_ceiling, consumed: r.consumed_amount ?? '0.00',
      openFindings: Number(r.open_findings), criticalFindings: Number(r.critical_findings),
    }));
  }

  async state(user: AuthenticatedUser, contractId: string, competence: LocalDate, knownAt?: Date) {
    // Check access against the current Regional, even for historical queries.
    return this.db.transaction(async (client) => {
      await client.query('SELECT 1 FROM core.contract_balances WHERE contract_id = $1 FOR SHARE', [contractId]);
      const current = await this.repo.findContract(client, contractId);
      if (!current || current.regionalCode !== user.regionalCode) throw new NotFoundException('Contract not found');
      const observedAt = knownAt ?? new Date();
      const contract = await this.repo.findContractAt(client, contractId, observedAt);
      if (!contract) throw new NotFoundException('Contract not known at requested instant');
      const events = await this.repo.findEvents(client, contractId, observedAt);
      return { knownAt: observedAt.toISOString(), ...serializeState(resolveContractState(contract, events, competence)) };
    });
  }

  async detail(user: AuthenticatedUser, contractId: string) {
    const contract = await this.assertAccess(user, contractId);
    const events = await this.repo.findEvents(this.db.pool, contractId);
    const today = todayUtc();
    const balance = await this.ledger.consumed(contractId);
    const state = resolveContractState(contract, events, today);
    return {
      id: contract.id,
      sourceCode: contract.sourceCode,
      categoryCode: contract.categoryCode,
      regionalCode: contract.regionalCode,
      startDate: contract.startDate,
      originalEndDate: contract.originalEndDate,
      initialCeiling: toCurrencyString(contract.initialCeiling),
      sourceReportedBalance: contract.sourceReportedBalance,
      consumed: balance.consumed,
      ledgerEntries: balance.entryCount,
      available: toCurrencyString(state.ceiling.minus(balance.consumed)),
      currentState: serializeState(state),
    };
  }

  /**
   * Consolidated legal timeline: original instrument + every event ever known
   * (superseded ones flagged), with the version applicable at `competence`.
   */
  async timeline(user: AuthenticatedUser, contractId: string, competence: LocalDate) {
    const contract = await this.assertAccess(user, contractId);
    const history = await this.repo.findEventHistory(this.db.pool, contractId);
    const current = sortEvents(await this.repo.findEvents(this.db.pool, contractId));
    const state = resolveContractState(contract, current, competence);
    const applied = new Set(state.version.appliedEventIds);
    const versionOf = new Map(current.map((e, i) => [e.id, i + 2]));
    return {
      competence,
      activeVersion: state.version,
      state: serializeState(state),
      entries: [
        { id: 'original', kind: 'ORIGINAL', version: 1, effectiveFrom: contract.startDate, effectiveTo: contract.originalEndDate,
          description: `Instrumento original: teto ${brl(toCurrencyString(contract.initialCeiling))}`, appliedAtCompetence: true,
          superseded: false, origin: 'SOURCE_MASTER', evidenceQuote: null, sourceRef: 'source.tb_contratos_mestre' },
        ...history.map((e) => ({
          id: e.id,
          kind: e.event_type,
          version: versionOf.get(e.id) ?? null,
          effectiveFrom: e.effective_from,
          effectiveTo: e.effective_to,
          newEndDate: e.new_end_date,
          amount: e.amount,
          description: describeEvent(e.event_type, e.effective_from, e.effective_to, e.new_end_date, e.amount),
          appliedAtCompetence: applied.has(e.id),
          superseded: e.superseded_at !== null,
          reconciled: e.superseded_at === null && !versionOf.has(e.id),
          reconcilesMasterSlot: e.reconciles_master_slot,
          supersededAt: e.superseded_at?.toISOString() ?? null,
          recordedAt: e.recorded_at.toISOString(),
          origin: e.origin,
          evidenceQuote: e.evidence_quote,
          sourceRef: e.source_ref,
          extractionId: e.extraction_id,
        })),
      ],
    };
  }

  async documents(user: AuthenticatedUser, contractId: string) {
    await this.assertAccess(user, contractId);
    return this.db.query(
      `SELECT id, source_kind AS "sourceKind", source_ref AS "sourceRef", doc_type AS "docType", file_name AS "fileName",
              content_hash AS "contentHash", uploaded_at AS "uploadedAt", length(content) AS "length"
         FROM core.documents WHERE contract_id = $1 ORDER BY uploaded_at NULLS FIRST, id`,
      [contractId],
    );
  }

  async document(user: AuthenticatedUser, documentId: string) {
    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT d.id, d.contract_id AS "contractId", d.source_kind AS "sourceKind", d.source_ref AS "sourceRef", d.doc_type AS "docType",
              d.file_name AS "fileName", d.content, d.content_hash AS "contentHash", d.uploaded_at AS "uploadedAt"
         FROM core.documents d JOIN core.contracts c ON c.id = d.contract_id
        WHERE d.id = $1 AND c.regional_code = $2`,
      [documentId, user.regionalCode],
    );
    if (!rows[0]) throw new NotFoundException('Document not found');
    return rows[0];
  }

  async ledgerEntries(user: AuthenticatedUser, contractId: string) {
    await this.assertAccess(user, contractId);
    return this.ledger.entries(contractId);
  }
}

const br = (iso: string | null) => (iso ? iso.split('-').reverse().join('/') : '—');
const brl = (amount: string | null) => {
  if (!amount) return '—';
  const [int = '0', dec = '00'] = amount.split('.');
  return `R$ ${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${dec.padEnd(2, '0').slice(0, 2)}`;
};

function describeEvent(type: string, from: string, to: string | null, newEnd: string | null, amount: string | null): string {
  switch (type) {
    case 'FINANCIAL_AMENDMENT':
      return `Aditivo financeiro de ${brl(amount)} a partir de ${br(from)}`;
    case 'TERM_EXTENSION':
      return `Prorrogação de prazo até ${br(newEnd)} (sem alteração de teto)`;
    case 'SUSPENSION':
      return `Suspensão de ${br(from)} a ${br(to)}`;
    case 'EARLY_TERMINATION':
      return `Encerramento antecipado com data de corte ${br(from)}`;
    default:
      return type;
  }
}
