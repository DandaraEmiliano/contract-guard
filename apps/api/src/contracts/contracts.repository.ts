import { Injectable } from '@nestjs/common';
import { AuditInput } from '../audit/engine/types';
import { Queryable } from '../database/database.service';
import {
  ContractRow, LegalEventRow, MeasurementRow, MovementRow, PriceRow,
  toContract, toLegalEvent, toMeasurement, toMovement, toPriceEntry,
} from './contracts.mappers';
import { ContractFacts, LegalEvent } from './domain/types';
import { MasterRow } from '../ingestion/source-rows';
import { parseBrDate } from '../shared/dates';
import { money } from '../shared/money';

/** Bitemporal "current as known at T" predicate for tables with recorded_at/superseded_at. */
const KNOWN_AT = (alias: string, param: string) =>
  `${alias}.recorded_at <= ${param} AND (${alias}.superseded_at IS NULL OR ${alias}.superseded_at > ${param})`;

@Injectable()
export class ContractsRepository {
  async findContract(db: Queryable, contractId: string): Promise<(ContractFacts & { sourceReportedBalance: string | null }) | null> {
    const { rows } = await db.query<ContractRow>('SELECT * FROM core.contracts WHERE id = $1', [contractId]);
    const row = rows[0];
    return row ? { ...toContract(row), sourceReportedBalance: row.source_reported_balance } : null;
  }

  /** Original facts as observed by the ingestion pipeline, not today's mutable projection. */
  async findContractAt(db: Queryable, contractId: string, knownAt: Date): Promise<(ContractFacts & { sourceReportedBalance: string | null }) | null> {
    const { rows } = await db.query<{ payload: MasterRow }>(
      `SELECT payload FROM core.contract_snapshots WHERE contract_id = $1 AND recorded_at <= $2
       ORDER BY recorded_at DESC, observation_sequence DESC LIMIT 1`,
      [contractId, knownAt],
    );
    const master = rows[0]?.payload;
    if (!master) return null;
    return {
      id: contractId, sourceCode: master.cd_contrato, categoryCode: master.cd_categoria, regionalCode: master.cd_regional,
      startDate: parseBrDate(master.dt_inicio_orig), originalEndDate: parseBrDate(master.dt_fim_orig),
      initialCeiling: money(master.vl_teto_inicial), sourceReportedBalance: master.vl_saldo_calculado,
    };
  }

  /** Legal events as known at `knownAt` (defaults to now): enables "as-of" reconstruction. */
  async findEvents(db: Queryable, contractId: string, knownAt: Date = new Date()): Promise<LegalEvent[]> {
    const { rows } = await db.query<LegalEventRow>(
      `SELECT * FROM core.legal_events e WHERE e.contract_id = $1 AND ${KNOWN_AT('e', '$2')}
         AND NOT (e.origin = 'SOURCE_MASTER' AND EXISTS (
           SELECT 1 FROM core.legal_events approved
           WHERE approved.contract_id = e.contract_id AND approved.reconciles_master_slot = e.slot
             AND ${KNOWN_AT('approved', '$2')}
         )) ORDER BY e.effective_from, e.recorded_at, e.id`,
      [contractId, knownAt],
    );
    return rows.map(toLegalEvent);
  }

  async findEventHistory(db: Queryable, contractId: string): Promise<LegalEventRow[]> {
    const { rows } = await db.query<LegalEventRow>(
      'SELECT * FROM core.legal_events WHERE contract_id = $1 ORDER BY effective_from, recorded_at, id',
      [contractId],
    );
    return rows;
  }

  async loadAuditInput(db: Queryable, contractId: string, knownAt: Date = new Date()): Promise<AuditInput | null> {
    const contract = await this.findContractAt(db, contractId, knownAt);
    if (!contract) return null;
    // Sequential on purpose: a pg client runs one query at a time.
    const events = await this.findEvents(db, contractId, knownAt);
    const prices = await db.query<PriceRow>(`SELECT * FROM core.price_entries p WHERE p.contract_id = $1 AND ${KNOWN_AT('p', '$2')}`, [contractId, knownAt]);
    const measurements = await db.query<MeasurementRow>(`SELECT * FROM core.measurements m WHERE m.contract_id = $1 AND ${KNOWN_AT('m', '$2')}`, [contractId, knownAt]);
    const movements = await db.query<MovementRow>('SELECT * FROM core.invoice_movements WHERE contract_id = $1 AND recorded_at <= $2', [contractId, knownAt]);
    const pending = await db.query<{ count: string }>(
      `SELECT count(*) FROM core.ai_extractions x
       WHERE x.contract_id = $1 AND x.completed_at <= $2
         AND x.status IN ('PENDING_REVIEW', 'APPROVED', 'REJECTED')
         AND NOT EXISTS (SELECT 1 FROM core.extraction_reviews r WHERE r.extraction_id = x.id AND r.reviewed_at <= $2)`,
      [contractId, knownAt],
    );
    return {
      contract,
      events,
      prices: prices.rows.map(toPriceEntry),
      measurements: measurements.rows.map(toMeasurement),
      movements: movements.rows.map(toMovement),
      pendingLegalReviews: Number(pending.rows[0]?.count ?? 0),
    };
  }
}
