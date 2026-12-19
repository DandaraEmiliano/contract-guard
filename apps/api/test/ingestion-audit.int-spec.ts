import { AuditService } from '../src/audit/audit.service';
import { AuditEngine } from '../src/audit/engine/audit-engine';
import { ContractsRepository } from '../src/contracts/contracts.repository';
import { DatabaseService } from '../src/database/database.service';
import { IngestionService } from '../src/ingestion/ingestion.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { createTestDatabase, loadSourceFixtures, resetDatabase } from './support/db';

describe('ingestion + ledger + audit (PostgreSQL)', () => {
  let db: DatabaseService;
  let ingestion: IngestionService;
  let audit: AuditService;
  let ledger: LedgerService;
  const contracts = new ContractsRepository();

  const idOf = async (code: string) =>
    (await db.query<{ id: string }>('SELECT id FROM core.contracts WHERE source_code = $1', [code]))[0]!.id;
  const openFindings = async (code: string) =>
    db.query<{ rule_code: string; expected_amount: string | null; charged_amount: string | null; difference_amount: string | null }>(
      `SELECT f.rule_code, f.expected_amount, f.charged_amount, f.difference_amount
         FROM core.audit_findings f JOIN core.contracts c ON c.id = f.contract_id
        WHERE c.source_code = $1 AND f.superseded_at IS NULL ORDER BY f.rule_code`,
      [code],
    );
  const auditAll = async () => {
    for (const { id } of await db.query<{ id: string }>('SELECT id FROM core.contracts ORDER BY source_code')) {
      await audit.runForContract(id, 'test');
    }
  };

  beforeAll(() => {
    db = createTestDatabase();
    ledger = new LedgerService(db);
    ingestion = new IngestionService(db, ledger);
    audit = new AuditService(db, contracts, new AuditEngine());
  });
  afterAll(() => db.onModuleDestroy());
  beforeEach(async () => {
    await resetDatabase(db);
    await loadSourceFixtures(db);
  });

  it('consolidates the source tables without touching them', async () => {
    const before = await db.query('SELECT md5(string_agg(t::text, \'|\' ORDER BY t::text)) AS h FROM source.tb_faturas_sap t');
    const report = await ingestion.run();
    const after = await db.query('SELECT md5(string_agg(t::text, \'|\' ORDER BY t::text)) AS h FROM source.tb_faturas_sap t');
    expect(after).toEqual(before);
    expect(report.stats).toMatchObject({ contractsSeen: 4, contractsChanged: 4, movementsPosted: 16, pricesWritten: 6, measurementsWritten: 13 });
    expect(report.stats.contractsRejected).toEqual([]);
  });

  it('converts DD/MM/YYYY dates and turns the overwritten extension column into an event', async () => {
    await ingestion.run();
    const [c] = await db.query<{ start_date: string; original_end_date: string }>(
      "SELECT start_date, original_end_date FROM core.contracts WHERE source_code = 'CT-2002'",
    );
    expect(c).toEqual({ start_date: '2024-07-01', original_end_date: '2025-06-30' });
    const events = await contracts.findEvents(db.pool, await idOf('CT-2002'));
    expect(events.map((e) => [e.type, e.effectiveFrom, e.newEndDate])).toEqual([['TERM_EXTENSION', '2025-07-01', '2025-12-31']]);
  });

  it('keeps identical SAP lines under one MIRO as distinct movements and stores reversals as negative', async () => {
    await ingestion.run();
    const rows = await db.query<{ miro_document: string; occurrence: number; movement_type: string; signed_amount: string }>(
      "SELECT miro_document, occurrence, movement_type, signed_amount FROM core.invoice_movements WHERE miro_document IN ('5100000005', '5100000004') ORDER BY miro_document, occurrence",
    );
    expect(rows).toEqual([
      { miro_document: '5100000004', occurrence: 1, movement_type: 'REVERSAL', signed_amount: '-1000.00' },
      { miro_document: '5100000005', occurrence: 1, movement_type: 'INVOICE', signed_amount: '2250.00' },
      { miro_document: '5100000005', occurrence: 2, movement_type: 'INVOICE', signed_amount: '2250.00' },
    ]);
    expect(await ledger.consumed(await idOf('CT-1001'))).toEqual({ consumed: '44000.00', entryCount: 7 });
  });

  it('is idempotent: a second run writes nothing and posts nothing', async () => {
    await ingestion.run();
    const second = await ingestion.run();
    expect(second.stats).toMatchObject({ contractsChanged: 0, movementsPosted: 0, eventsWritten: 0, pricesWritten: 0 });
    const [count] = await db.query<{ n: string }>('SELECT count(*) AS n FROM core.ledger_entries');
    expect(count?.n).toBe('16');
  });

  it('never double-posts under concurrent ingestion runs', async () => {
    await Promise.all(Array.from({ length: 6 }, () => ingestion.run()));
    const [totals] = await db.query<{ entries: string; movements: string }>(
      'SELECT (SELECT count(*) FROM core.ledger_entries) AS entries, (SELECT count(*) FROM core.invoice_movements) AS movements',
    );
    expect(totals).toEqual({ entries: '16', movements: '16' });
    const balances = await db.query<{ source_code: string; consumed_amount: string; ledger_sum: string }>(
      `SELECT c.source_code, b.consumed_amount, (SELECT sum(amount) FROM core.ledger_entries l WHERE l.contract_id = c.id) AS ledger_sum
         FROM core.contracts c JOIN core.contract_balances b ON b.contract_id = c.id ORDER BY c.source_code`,
    );
    for (const b of balances) expect(b.consumed_amount).toBe(b.ledger_sum);
    expect(balances.map((b) => b.consumed_amount)).toEqual(['44000.00', '16575.00', '21000.00', '66500.00']);
  });

  it('protects the ledger against updates and deletes', async () => {
    await ingestion.run();
    await expect(db.query('UPDATE core.ledger_entries SET amount = 0')).rejects.toThrow(/append-only/);
    await expect(db.query('DELETE FROM core.ledger_entries')).rejects.toThrow(/append-only/);
  });

  it('audits every seeded scenario with the expected amounts', async () => {
    await ingestion.run();
    await auditAll();
    expect(await openFindings('CT-1001')).toEqual([
      { rule_code: 'BILLED_QUANTITY_EXCEEDS_MEASURED', expected_amount: '2250.00', charged_amount: '4500.00', difference_amount: '2250.00' },
      { rule_code: 'RETROACTIVE_ADJUSTMENT_PENDING', expected_amount: '9000.00', charged_amount: '8000.00', difference_amount: '-1000.00' },
      { rule_code: 'SLA_DEFLATOR_NOT_APPLIED', expected_amount: '13095.00', charged_amount: '13500.00', difference_amount: '405.00' },
    ]);
    expect(await openFindings('CT-1002')).toEqual([]);
    expect(await openFindings('CT-2001')).toEqual([
      { rule_code: 'INVOICED_BEFORE_FIELD_APPROVAL', expected_amount: null, charged_amount: '7000.00', difference_amount: null },
      { rule_code: 'SLA_DEFLATOR_NOT_APPLIED', expected_amount: '6428.57', charged_amount: '7000.00', difference_amount: '571.43' },
    ]);
    expect(await openFindings('CT-2002')).toEqual([
      { rule_code: 'CEILING_EXCEEDED', expected_amount: '60000.00', charged_amount: '66500.00', difference_amount: '6500.00' },
      { rule_code: 'UNREFERENCED_INVOICE', expected_amount: null, charged_amount: '1900.00', difference_amount: null },
    ]);
  });

  it('reprocesses deterministically without duplicating findings, even in parallel', async () => {
    await ingestion.run();
    const id = await idOf('CT-1001');
    const first = await audit.runForContract(id, 'test');
    const parallel = await Promise.all(Array.from({ length: 5 }, () => audit.runForContract(id, 'test')));
    expect(first).toMatchObject({ created: 3, unchanged: 0, resolved: 0 });
    for (const run of parallel) expect(run).toMatchObject({ created: 0, unchanged: 3, resolved: 0 });
    const [count] = await db.query<{ n: string }>('SELECT count(*) AS n FROM core.audit_findings WHERE contract_id = $1', [id]);
    expect(count?.n).toBe('3');
  });

  it('runs ingestion and audits of the same contract concurrently without deadlocks or torn reads', async () => {
    await ingestion.run();
    const id = await idOf('CT-2002');
    await db.query("INSERT INTO source.tb_faturas_sap VALUES ('5400000006', 'CT-2002', NULL, 'FATURA', '2025-12-15', 10, 95, 950.00)");
    await Promise.all([ingestion.run(), audit.runForContract(id, 't1'), audit.runForContract(id, 't2'), ingestion.run(), audit.runForContract(id, 't3')]);
    const final = await audit.runForContract(id, 'final');
    expect(final.created + final.unchanged).toBe(3);
    expect((await openFindings('CT-2002')).map((f) => [f.rule_code, f.difference_amount])).toEqual([
      ['CEILING_EXCEEDED', '7450.00'],
      ['UNREFERENCED_INVOICE', null],
      ['UNREFERENCED_INVOICE', null],
    ]);
    expect(await ledger.consumed(id)).toEqual({ consumed: '67450.00', entryCount: 5 });
  });

  it('resolves findings when late data arrives (invoice issued before its bulletin)', async () => {
    await ingestion.run();
    await auditAll();
    // The missing bulletin arrives and SAP references it in a new posting.
    await db.query("INSERT INTO source.tb_medicoes_campo VALUES ('BM-2002-04', 'CT-2002', 'MNT-HH', '2025-11-28', '2025-12-01', 20, 99.00)");
    await db.query("INSERT INTO source.tb_faturas_sap VALUES ('5400000005', 'CT-2002', 'BM-2002-04', 'FATURA', '2025-12-10', 20, 95, 1900.00)");
    const report = await ingestion.run();
    expect(report.changedContractIds).toEqual([await idOf('CT-2002')]);
    const summary = await audit.runForContract(await idOf('CT-2002'), 'test');
    expect(summary).toMatchObject({ created: 1, unchanged: 1 }); // ceiling finding superseded with a new excess
    const ceiling = (await openFindings('CT-2002')).find((f) => f.rule_code === 'CEILING_EXCEEDED');
    expect(ceiling?.difference_amount).toBe('8400.00');
    const [history] = await db.query<{ n: string }>(
      "SELECT count(*) AS n FROM core.audit_findings WHERE rule_code = 'CEILING_EXCEEDED' AND superseded_by IS NOT NULL",
    );
    expect(history?.n).toBe('1');
  });

  it('applies a retroactive adjustment published later and supersedes the old version of the price row', async () => {
    await ingestion.run();
    const id = await idOf('CT-2002');
    await audit.runForContract(id, 'test');
    // Upstream closes the old row and publishes an adjustment effective in the past.
    await db.query("UPDATE source.tb_itens_lpu_origem SET dt_fim_vigencia = '2025-07-31' WHERE id_seq = 30");
    await db.query("INSERT INTO source.tb_itens_lpu_origem VALUES (31, 'CT-2002', 'MNT-HH', 99.75, '2025-08-01', NULL, 1)");
    await ingestion.run();
    await audit.runForContract(id, 'test');
    const codes = (await openFindings('CT-2002')).map((f) => f.rule_code);
    expect(codes.filter((c) => c === 'RETROACTIVE_ADJUSTMENT_PENDING')).toHaveLength(2);
    const [superseded] = await db.query<{ n: string }>('SELECT count(*) AS n FROM core.price_entries WHERE source_seq = 30 AND superseded_at IS NOT NULL');
    expect(superseded?.n).toBe('1');
  });

  it('reconstructs the contract as known at a past instant (bitemporal)', async () => {
    await ingestion.run();
    const id = await idOf('CT-2002');
    const beforeChange = new Date();
    await new Promise((r) => setTimeout(r, 20));
    await db.query("UPDATE source.tb_contratos_mestre SET dt_prorrogacao_fim = '31/03/2026' WHERE cd_contrato = 'CT-2002'");
    await ingestion.run();
    const past = await contracts.findEvents(db.pool, id, beforeChange);
    const now = await contracts.findEvents(db.pool, id);
    expect(past.map((e) => e.newEndDate)).toEqual(['2025-12-31']);
    expect(now.map((e) => e.newEndDate)).toEqual(['2026-03-31']);
    const [snapshots] = await db.query<{ n: string }>('SELECT count(*) AS n FROM core.contract_snapshots WHERE contract_id = $1', [id]);
    expect(snapshots?.n).toBe('2');
  });

  it('reconstructs master, price and measurement across A → B → A instead of deduplicating history', async () => {
    const beforeFirst = new Date();
    await new Promise((r) => setTimeout(r, 10));
    await ingestion.run();
    const id = await idOf('CT-2002');
    const a = new Date();
    await new Promise((r) => setTimeout(r, 10));
    await db.query("UPDATE source.tb_contratos_mestre SET vl_teto_inicial = 70000, dt_fim_orig = '31/07/2025' WHERE cd_contrato = 'CT-2002'");
    await db.query("UPDATE source.tb_itens_lpu_origem SET vl_unitario = 99 WHERE id_seq = 30");
    await db.query("UPDATE source.tb_medicoes_campo SET qtd_medida = 301 WHERE id_boletim = 'BM-2002-01'");
    expect((await ingestion.run()).stats.contractsRejected).toEqual([]);
    const b = new Date();
    await new Promise((r) => setTimeout(r, 10));
    await db.query("UPDATE source.tb_contratos_mestre SET vl_teto_inicial = 60000, dt_fim_orig = '30/06/2025' WHERE cd_contrato = 'CT-2002'");
    await db.query("UPDATE source.tb_itens_lpu_origem SET vl_unitario = 95 WHERE id_seq = 30");
    await db.query("UPDATE source.tb_medicoes_campo SET qtd_medida = 300 WHERE id_boletim = 'BM-2002-01'");
    expect((await ingestion.run()).stats).toMatchObject({ contractsChanged: 1, contractsRejected: [], pricesWritten: 1, measurementsWritten: 1 });
    expect(await contracts.loadAuditInput(db.pool, id, beforeFirst)).toBeNull();
    for (const [at, ceiling, end, unit, quantity] of [
      [a, '60000', '2025-06-30', '95', '300'],
      [b, '70000', '2025-07-31', '99', '301'],
      [new Date(), '60000', '2025-06-30', '95', '300'],
    ] as const) {
      const input = await contracts.loadAuditInput(db.pool, id, at);
      expect(input?.contract.initialCeiling.toString()).toBe(ceiling);
      expect(input?.contract.originalEndDate).toBe(end);
      expect(input?.prices.find((p) => p.sourceSeq === 30)?.unitPrice.toString()).toBe(unit);
      expect(input?.measurements.find((m) => m.bulletinId === 'BM-2002-01')?.quantity.toString()).toBe(quantity);
    }
    const [counts] = await db.query<{ snapshots: string; prices: string; measurements: string }>(
      `SELECT (SELECT count(*) FROM core.contract_snapshots WHERE contract_id = $1) AS snapshots,
       (SELECT count(*) FROM core.price_entries WHERE source_seq = 30) AS prices,
       (SELECT count(*) FROM core.measurements WHERE source_bulletin_id = 'BM-2002-01') AS measurements`, [id],
    );
    expect(counts).toEqual({ snapshots: '3', prices: '3', measurements: '3' });
    expect((await ingestion.run()).stats.contractsChanged).toBe(0);
  });

  it('rejects malformed rows without aborting the run and reports orphans', async () => {
    await db.query("INSERT INTO source.tb_contratos_mestre VALUES ('CT-BAD', 'LIMPEZA', 'SUL', '31/02/2025', '31/12/2025', NULL, 1000, NULL, NULL, 1000, NULL)");
    await db.query("INSERT INTO source.tb_medicoes_campo VALUES ('BM-ORPHAN', 'CT-NOPE', 'X', '2025-01-01', NULL, 1, NULL)");
    const report = await ingestion.run();
    expect(report.stats.contractsRejected).toEqual([{ sourceCode: 'CT-BAD', error: "Invalid date '31/02/2025', expected DD/MM/YYYY" }]);
    expect(report.stats.orphanRows).toEqual([{ table: 'tb_medicoes_campo', count: 1 }]);
    expect(report.stats.contractsChanged).toBe(4);
  });
});
