import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadEnv } from '../../src/config/env';
import { DatabaseService } from '../../src/database/database.service';
import { TEST_ENV } from './test-env';

export const SEEDS_DIR = join(__dirname, '..', '..', '..', '..', 'db', 'seeds');

export function createTestDatabase(): DatabaseService {
  return new DatabaseService(loadEnv(TEST_ENV));
}

const CORE_TABLES = [
  'audit_log', 'ai_interactions', 'extraction_reviews', 'ai_extractions', 'documents', 'finding_decisions', 'audit_findings',
  'audit_runs', 'contract_balances', 'ledger_entries', 'invoice_movements', 'measurements', 'price_entries', 'legal_events',
  'contract_snapshots', 'contracts', 'ingestion_runs', 'users',
];

export async function resetDatabase(db: DatabaseService): Promise<void> {
  await db.query(
    `TRUNCATE ${CORE_TABLES.map((t) => `core.${t}`).join(', ')},
       source.tb_contratos_mestre, source.tb_itens_lpu_origem, source.tb_medicoes_campo, source.tb_faturas_sap, source.tb_anexos_ged
     RESTART IDENTITY CASCADE`,
  );
}

export async function loadSourceFixtures(db: DatabaseService): Promise<void> {
  await db.query(await readFile(join(SEEDS_DIR, 'source_fixtures.sql'), 'utf8'));
}
