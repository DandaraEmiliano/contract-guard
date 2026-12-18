import { Injectable } from '@nestjs/common';
import { AuditInput } from '../audit/engine/types';
import { Queryable } from '../database/database.service';
import {
  ContractRow, LegalEventRow, MeasurementRow, MovementRow, PriceRow,
  toContract, toLegalEvent, toMeasurement, toMovement, toPriceEntry,
} from './contracts.mappers';
import { ContractFacts, LegalEvent } from './domain/types';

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

  /** Legal events as known at `knownAt` (defaults to now): enables "as-of" reconstruction. */
  async findEvents(db: Queryable, contractId: string, knownAt: Date = new Date()): Promise<LegalEvent[]> {
    const { rows } = await db.query<LegalEventRow>(
      `SELECT * FROM core.legal_events e WHERE e.contract_id = $1 AND ${KNOWN_AT('e', '$2')} ORDER BY e.effective_from, e.recorded_at, e.id`,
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
    const contract = await this.findContract(db, contractId);
    if (!contract) return null;
    // Sequential on purpose: a pg client runs one query at a time.
    const events = await this.findEvents(db, contractId, knownAt);
    const prices = await db.query<PriceRow>(`SELECT * FROM core.price_entries p WHERE p.contract_id = $1 AND ${KNOWN_AT('p', '$2')}`, [contractId, knownAt]);
    const measurements = await db.query<MeasurementRow>(`SELECT * FROM core.measurements m WHERE m.contract_id = $1 AND ${KNOWN_AT('m', '$2')}`, [contractId, knownAt]);
    const movements = await db.query<MovementRow>('SELECT * FROM core.invoice_movements WHERE contract_id = $1 AND recorded_at <= $2', [contractId, knownAt]);
    const pending = await db.query<{ count: string }>(
      "SELECT count(*) FROM core.ai_extractions WHERE contract_id = $1 AND status = 'PENDING_REVIEW'",
      [contractId],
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
