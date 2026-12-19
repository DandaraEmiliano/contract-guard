import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService, Queryable } from '../database/database.service';
import { LedgerService } from '../ledger/ledger.service';
import { addDays, parseBrDate } from '../shared/dates';
import { hashObject, sha256 } from '../shared/hashing';
import { money } from '../shared/money';
import { FieldMeasurementRow, GedRow, LpuRow, MasterRow, SapRow } from './source-rows';

export interface IngestionStats {
  contractsSeen: number;
  contractsChanged: number;
  contractsRejected: { sourceCode: string; error: string }[];
  eventsWritten: number;
  pricesWritten: number;
  measurementsWritten: number;
  movementsPosted: number;
  documentsWritten: number;
  rowsRejected: { table: string; key: string; reason: string }[];
  orphanRows: { table: string; count: number }[];
}

export interface IngestionReport {
  runId: string;
  stats: IngestionStats;
  changedContractIds: string[];
}

interface DesiredEvent {
  slot: string;
  type: 'FINANCIAL_AMENDMENT' | 'TERM_EXTENSION';
  effectiveFrom: string;
  newEndDate: string | null;
  amount: string | null;
  sourceRef: string;
}

const MASTER_BATCH = 200;

/**
 * Turns the upstream tables into the auditable core model.
 *
 * - Idempotent: re-running over unchanged sources writes nothing.
 * - Incremental: changed rows supersede previous versions instead of updating them.
 * - Per-contract transactions holding the contract balance lock, so concurrent
 *   runs (or a run racing with an audit) cannot double-post or interleave.
 */
@Injectable()
export class IngestionService {
  private readonly logger = new Logger(IngestionService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: LedgerService,
  ) {}

  async run(): Promise<IngestionReport> {
    const [run] = await this.db.query<{ id: string }>("INSERT INTO core.ingestion_runs (status) VALUES ('RUNNING') RETURNING id");
    const runId = run!.id;
    const stats: IngestionStats = {
      contractsSeen: 0, contractsChanged: 0, contractsRejected: [], eventsWritten: 0, pricesWritten: 0,
      measurementsWritten: 0, movementsPosted: 0, documentsWritten: 0, rowsRejected: [], orphanRows: [],
    };
    const changed: string[] = [];

    try {
      let cursor = '';
      for (;;) {
        const batch = await this.db.query<MasterRow>(
          'SELECT * FROM source.tb_contratos_mestre WHERE cd_contrato > $1 ORDER BY cd_contrato LIMIT $2',
          [cursor, MASTER_BATCH],
        );
        if (batch.length === 0) break;
        for (const master of batch) {
          stats.contractsSeen++;
          try {
            const result = await this.db.transaction((client) => this.ingestContract(client, runId, master, stats));
            if (result.changed) {
              stats.contractsChanged++;
              changed.push(result.contractId);
            }
          } catch (error) {
            const message = (error as Error).message;
            this.logger.warn(`Contract ${master.cd_contrato} rejected: ${message}`);
            stats.contractsRejected.push({ sourceCode: master.cd_contrato, error: message });
          }
        }
        cursor = batch[batch.length - 1]!.cd_contrato;
      }
      stats.orphanRows = await this.countOrphans();
      await this.db.query("UPDATE core.ingestion_runs SET status = 'SUCCEEDED', finished_at = now(), stats = $2 WHERE id = $1", [runId, stats]);
      return { runId, stats, changedContractIds: changed };
    } catch (error) {
      await this.db.query("UPDATE core.ingestion_runs SET status = 'FAILED', finished_at = now(), error = $2, stats = $3 WHERE id = $1", [
        runId, (error as Error).message, stats,
      ]);
      throw error;
    }
  }

  private async ingestContract(client: Queryable, runId: string, candidate: MasterRow, stats: IngestionStats) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 7310003))', [candidate.cd_contrato]);
    const { rows: known } = await client.query<{ id: string }>('SELECT id FROM core.contracts WHERE source_code = $1', [candidate.cd_contrato]);
    if (known[0]) await this.ledger.ensureAndLock(client, known[0].id);
    const { rows: masters } = await client.query<MasterRow>('SELECT * FROM source.tb_contratos_mestre WHERE cd_contrato = $1', [candidate.cd_contrato]);
    const master = masters[0];
    if (!master) throw new Error('Master row no longer present');
    const observedAt = new Date();
    const startDate = parseBrDate(master.dt_inicio_orig);
    const originalEnd = parseBrDate(master.dt_fim_orig);
    const extensionEnd = master.dt_prorrogacao_fim ? parseBrDate(master.dt_prorrogacao_fim) : null;
    if (originalEnd < startDate) throw new Error(`dt_fim_orig (${originalEnd}) before dt_inicio_orig (${startDate})`);

    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO core.contracts (source_code, category_code, regional_code, start_date, original_end_date, initial_ceiling, source_reported_balance)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (source_code) DO UPDATE SET
         category_code = EXCLUDED.category_code, regional_code = EXCLUDED.regional_code, start_date = EXCLUDED.start_date,
         original_end_date = EXCLUDED.original_end_date, initial_ceiling = EXCLUDED.initial_ceiling,
         source_reported_balance = EXCLUDED.source_reported_balance, updated_at = now()
       RETURNING id`,
      [master.cd_contrato, master.cd_categoria, master.cd_regional, startDate, originalEnd, master.vl_teto_inicial, master.vl_saldo_calculado],
    );
    const contractId = rows[0]!.id;
    if (!known[0]) await this.ledger.ensureAndLock(client, contractId);

    let changed = false;
    const snapshot = await client.query(
      `INSERT INTO core.contract_snapshots (contract_id, ingestion_run_id, payload, payload_hash, recorded_at)
       SELECT $1, $2, $3, $4, $5 WHERE $4 IS DISTINCT FROM (
         SELECT payload_hash FROM core.contract_snapshots WHERE contract_id = $1
         ORDER BY recorded_at DESC, observation_sequence DESC LIMIT 1
       )`,
      [contractId, runId, master, hashObject(master), observedAt],
    );
    changed ||= (snapshot.rowCount ?? 0) > 0;

    const desired: (DesiredEvent | null)[] = [
      this.amendmentFromColumn(master.vl_aditivo_1, 'MASTER:ADDITIVE_1', 'vl_aditivo_1', startDate),
      this.amendmentFromColumn(master.vl_aditivo_2, 'MASTER:ADDITIVE_2', 'vl_aditivo_2', startDate),
    ];
    if (extensionEnd && extensionEnd > originalEnd) {
      desired.push({
        slot: 'MASTER:EXTENSION', type: 'TERM_EXTENSION', effectiveFrom: addDays(originalEnd, 1),
        newEndDate: extensionEnd, amount: null, sourceRef: 'source.tb_contratos_mestre.dt_prorrogacao_fim',
      });
    } else {
      if (extensionEnd) stats.rowsRejected.push({ table: 'tb_contratos_mestre', key: master.cd_contrato, reason: 'dt_prorrogacao_fim <= dt_fim_orig ignored' });
      desired.push(null);
    }
    for (const [index, slot] of ['MASTER:ADDITIVE_1', 'MASTER:ADDITIVE_2', 'MASTER:EXTENSION'].entries()) {
      if (await this.reconcileSlot(client, contractId, slot, desired[index] ?? null, observedAt)) {
        stats.eventsWritten++;
        changed = true;
      }
    }

    changed = (await this.ingestDocuments(client, contractId, master, stats, observedAt)) || changed;
    changed = (await this.ingestPrices(client, contractId, master.cd_contrato, stats, observedAt)) || changed;
    changed = (await this.ingestMeasurements(client, contractId, master.cd_contrato, stats, observedAt)) || changed;
    changed = (await this.ingestMovements(client, contractId, master.cd_contrato, stats, observedAt)) || changed;
    return { contractId, changed };
  }

  private amendmentFromColumn(value: string | null, slot: string, column: string, startDate: string): DesiredEvent | null {
    if (value === null || money(value).isZero()) return null;
    // Upstream fixed columns carry no date; assumption (documented): effective from contract start.
    return { slot, type: 'FINANCIAL_AMENDMENT', effectiveFrom: startDate, newEndDate: null, amount: value, sourceRef: `source.tb_contratos_mestre.${column}` };
  }

  /** Keeps one current event per slot; a different value supersedes (never overwrites) the previous one. */
  private async reconcileSlot(client: Queryable, contractId: string, slot: string, desired: DesiredEvent | null, observedAt: Date): Promise<boolean> {
    const { rows } = await client.query<{ id: string; event_type: string; effective_from: string; new_end_date: string | null; amount: string | null }>(
      'SELECT id, event_type, effective_from, new_end_date, amount FROM core.legal_events WHERE contract_id = $1 AND slot = $2 AND superseded_at IS NULL',
      [contractId, slot],
    );
    const current = rows[0];
    const same =
      current && desired &&
      current.event_type === desired.type &&
      current.effective_from === desired.effectiveFrom &&
      current.new_end_date === desired.newEndDate &&
      (current.amount === null ? desired.amount === null : desired.amount !== null && money(current.amount).eq(money(desired.amount)));
    if (same || (!current && !desired)) return false;

    if (current) await client.query('UPDATE core.legal_events SET superseded_at = $2 WHERE id = $1', [current.id, observedAt]);
    if (desired) {
      await client.query(
        `INSERT INTO core.legal_events (contract_id, event_type, effective_from, new_end_date, amount, origin, slot, source_ref, recorded_at)
         VALUES ($1, $2, $3, $4, $5, 'SOURCE_MASTER', $6, $7, $8)`,
        [contractId, desired.type, desired.effectiveFrom, desired.newEndDate, desired.amount, slot, desired.sourceRef, observedAt],
      );
    }
    return true;
  }

  private async ingestDocuments(client: Queryable, contractId: string, master: MasterRow, stats: IngestionStats, observedAt: Date): Promise<boolean> {
    const docs: { kind: string; ref: string; type: string; name: string; content: string; uploadedAt: Date | null }[] = [];
    if (master.ds_obs_juridica?.trim()) {
      docs.push({ kind: 'MASTER_NOTES', ref: `MASTER_NOTES:${master.cd_contrato}`, type: 'OBS_JURIDICA', name: 'tb_contratos_mestre.ds_obs_juridica', content: master.ds_obs_juridica, uploadedAt: null });
    }
    const { rows: ged } = await client.query<GedRow>('SELECT * FROM source.tb_anexos_ged WHERE cd_contrato = $1 ORDER BY id_anexo', [master.cd_contrato]);
    for (const g of ged) {
      if (!g.conteudo_extraido_txt?.trim()) {
        stats.rowsRejected.push({ table: 'tb_anexos_ged', key: g.id_anexo, reason: 'empty conteudo_extraido_txt' });
        continue;
      }
      docs.push({ kind: 'GED', ref: `GED:${g.id_anexo}`, type: g.tp_documento, name: g.nm_arquivo, content: g.conteudo_extraido_txt, uploadedAt: g.dt_upload });
    }
    let changed = false;
    for (const d of docs) {
      const result = await client.query(
        `INSERT INTO core.documents (contract_id, source_kind, source_ref, doc_type, file_name, content, content_hash, uploaded_at, recorded_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (source_ref, content_hash) DO NOTHING`,
        [contractId, d.kind, d.ref, d.type, d.name, d.content, sha256(d.content), d.uploadedAt, observedAt],
      );
      if ((result.rowCount ?? 0) > 0) {
        stats.documentsWritten++;
        changed = true;
      }
    }
    return changed;
  }

  private async ingestPrices(client: Queryable, contractId: string, code: string, stats: IngestionStats, observedAt: Date): Promise<boolean> {
    const { rows: source } = await client.query<LpuRow>('SELECT * FROM source.tb_itens_lpu_origem WHERE cd_contrato = $1', [code]);
    const { rows: current } = await client.query<{ id: string; source_seq: string; row_hash: string }>(
      'SELECT id, source_seq, row_hash FROM core.price_entries WHERE contract_id = $1 AND superseded_at IS NULL',
      [contractId],
    );
    const currentBySeq = new Map(current.map((c) => [c.source_seq, c]));
    let changed = false;
    for (const row of source) {
      if (row.dt_fim_vigencia && row.dt_fim_vigencia < row.dt_inicio_vigencia) {
        stats.rowsRejected.push({ table: 'tb_itens_lpu_origem', key: row.id_seq, reason: 'dt_fim_vigencia before dt_inicio_vigencia' });
        continue;
      }
      const hash = hashObject({ ...row });
      const existing = currentBySeq.get(row.id_seq);
      currentBySeq.delete(row.id_seq);
      if (existing?.row_hash === hash) continue;
      if (existing) await client.query('UPDATE core.price_entries SET superseded_at = $2 WHERE id = $1', [existing.id, observedAt]);
      await client.query(
        `INSERT INTO core.price_entries (contract_id, source_seq, row_hash, service_item_code, unit_price, valid_from, valid_to, amendment_number, recorded_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [contractId, row.id_seq, hash, row.cd_item_servico, row.vl_unitario, row.dt_inicio_vigencia, row.dt_fim_vigencia, row.nr_aditivo_origem, observedAt],
      );
      stats.pricesWritten++;
      changed = true;
    }
    for (const removed of currentBySeq.values()) {
      await client.query('UPDATE core.price_entries SET superseded_at = $2 WHERE id = $1', [removed.id, observedAt]);
      changed = true;
    }
    return changed;
  }

  private async ingestMeasurements(client: Queryable, contractId: string, code: string, stats: IngestionStats, observedAt: Date): Promise<boolean> {
    const { rows: source } = await client.query<FieldMeasurementRow>('SELECT * FROM source.tb_medicoes_campo WHERE cd_contrato = $1', [code]);
    const { rows: current } = await client.query<{ id: string; source_bulletin_id: string; row_hash: string }>(
      'SELECT id, source_bulletin_id, row_hash FROM core.measurements WHERE contract_id = $1 AND superseded_at IS NULL',
      [contractId],
    );
    const currentById = new Map(current.map((c) => [c.source_bulletin_id, c]));
    let changed = false;
    for (const row of source) {
      if (money(row.qtd_medida).isNegative()) {
        stats.rowsRejected.push({ table: 'tb_medicoes_campo', key: row.id_boletim, reason: 'negative qtd_medida' });
        continue;
      }
      const hash = hashObject({ ...row });
      const existing = currentById.get(row.id_boletim);
      currentById.delete(row.id_boletim);
      if (existing?.row_hash === hash) continue;
      if (existing) await client.query('UPDATE core.measurements SET superseded_at = $2 WHERE id = $1', [existing.id, observedAt]);
      await client.query(
        `INSERT INTO core.measurements (contract_id, source_bulletin_id, row_hash, service_item_code, execution_date, approval_date, quantity, sla_pct, recorded_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [contractId, row.id_boletim, hash, row.cd_item_servico, row.dt_execucao_servico, row.dt_aprovacao_campo, row.qtd_medida, row.pct_sla_atingido, observedAt],
      );
      stats.measurementsWritten++;
      changed = true;
    }
    for (const removed of currentById.values()) {
      await client.query('UPDATE core.measurements SET superseded_at = $2 WHERE id = $1', [removed.id, observedAt]);
      changed = true;
    }
    return changed;
  }

  /**
   * SAP lines have no key. Identity = (MIRO, content fingerprint, occurrence among
   * identical lines). Upstream never deletes lines (corrections arrive as ESTORNO),
   * so movements are insert-only and each new one is posted to the ledger once.
   */
  private async ingestMovements(client: Queryable, contractId: string, code: string, stats: IngestionStats, observedAt: Date): Promise<boolean> {
    const { rows: source } = await client.query<SapRow>(
      'SELECT * FROM source.tb_faturas_sap WHERE cd_contrato = $1 ORDER BY nr_doc_miro, dt_emissao_nf',
      [code],
    );
    const occurrences = new Map<string, number>();
    let changed = false;
    for (const row of source) {
      const total = money(row.vl_total_movimento);
      if (total.isNegative()) {
        stats.rowsRejected.push({ table: 'tb_faturas_sap', key: row.nr_doc_miro, reason: 'negative vl_total_movimento (sign is defined by tp_movimento)' });
        continue;
      }
      const fingerprint = hashObject({ ...row });
      const occurrenceKey = `${row.nr_doc_miro}|${fingerprint}`;
      const occurrence = (occurrences.get(occurrenceKey) ?? 0) + 1;
      occurrences.set(occurrenceKey, occurrence);
      const type = row.tp_movimento === 'ESTORNO' ? 'REVERSAL' : 'INVOICE';
      const signed = type === 'REVERSAL' ? total.negated() : total;

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO core.invoice_movements (contract_id, miro_document, line_fingerprint, occurrence, movement_type, bulletin_ref,
           issue_date, quantity, charged_unit_price, source_total_amount, signed_amount, recorded_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (contract_id, miro_document, line_fingerprint, occurrence) DO NOTHING RETURNING id`,
        [contractId, row.nr_doc_miro, fingerprint, occurrence, type, row.id_boletim_ref, row.dt_emissao_nf,
          row.qtd_faturada, row.vl_unitario_cobrado, total.toFixed(2), signed.toFixed(2), observedAt],
      );
      const movementId = inserted.rows[0]?.id;
      if (!movementId) continue;
      await this.ledger.post(client, contractId, movementId, signed);
      stats.movementsPosted++;
      changed = true;
    }
    return changed;
  }

  private async countOrphans(): Promise<{ table: string; count: number }[]> {
    const tables = ['tb_itens_lpu_origem', 'tb_medicoes_campo', 'tb_faturas_sap', 'tb_anexos_ged'];
    const result: { table: string; count: number }[] = [];
    for (const table of tables) {
      const [row] = await this.db.query<{ count: string }>(
        `SELECT count(*) FROM source.${table} s WHERE NOT EXISTS (SELECT 1 FROM source.tb_contratos_mestre c WHERE c.cd_contrato = s.cd_contrato)`,
      );
      const count = Number(row?.count ?? 0);
      if (count > 0) result.push({ table, count });
    }
    return result;
  }
}
