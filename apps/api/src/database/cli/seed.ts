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
 */
async function main() {
  const password = process.env.SEED_USER_PASSWORD;
  if (!password || password.length < 8) throw new Error('SEED_USER_PASSWORD (>= 8 chars) is required to seed demo users');
  const app = await NestFactory.createApplicationContext(CliModule, { logger: ['error', 'warn', 'log'] });
  try {
    const db = app.get(DatabaseService);
    await migrate(db.pool);
    await seedUsers(db.pool, password);
    if (process.argv.includes('--reset-source')) await db.query(await readFile(join(SEEDS_DIR, 'source_fixtures.sql'), 'utf8'));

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
