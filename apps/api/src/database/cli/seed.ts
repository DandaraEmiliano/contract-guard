import 'reflect-metadata';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { runPipeline } from '../../jobs/pipeline';
import { CORE_MODULES } from '../../modules';
import { DatabaseService } from '../database.service';
import { migrate } from '../migrator';
import { seedUsers } from '../seed-users';

@Module({ imports: CORE_MODULES })
class CliModule {}

const SEEDS_DIR = join(__dirname, '..', '..', '..', '..', '..', 'db', 'seeds');

/**
 * Local demo bootstrap: migrations, users, source fixtures, then the same
 * pipeline production runs — ingestion, deterministic audit and (mock or real)
 * AI extraction, which ends in PENDING_REVIEW, never applied automatically.
 * --reset-source reloads the source fixtures; --reset-all also wipes the core schema (demo only).
 */
async function main() {
  const password = process.env.SEED_USER_PASSWORD;
  if (!password || password.length < 8) throw new Error('SEED_USER_PASSWORD (>= 8 chars) is required to seed demo users');
  const app = await NestFactory.createApplicationContext(CliModule, { logger: ['error', 'warn', 'log'] });
  try {
    const db = app.get(DatabaseService);
    await migrate(db.pool);
    await seedUsers(db.pool, password);
    if (process.argv.includes('--reset-all')) {
      // Demo reset only: wipes derived and decision data so scenarios can be replayed from scratch.
      await db.query(`TRUNCATE core.audit_log, core.ai_interactions, core.extraction_reviews, core.ai_extractions, core.documents,
        core.finding_decisions, core.audit_findings, core.audit_runs, core.contract_balances, core.ledger_entries, core.invoice_movements,
        core.measurements, core.price_entries, core.legal_events, core.contract_snapshots, core.contracts, core.ingestion_runs CASCADE`);
    }
    if (process.argv.includes('--reset-source') || process.argv.includes('--reset-all')) await db.query(await readFile(join(SEEDS_DIR, 'source_fixtures.sql'), 'utf8'));

    // Audit every contract so a re-seed reflects the current ruleset, not only changed contracts.
    await runPipeline(app, { auditAll: true });
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
