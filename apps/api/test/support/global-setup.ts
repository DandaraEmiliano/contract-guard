import { Pool } from 'pg';
import { migrate } from '../../src/database/migrator';
import { TEST_DATABASE_URL } from './test-env';

/** Recreates the test database schema from the real migrations before integration suites. */
export default async function globalSetup(): Promise<void> {
  const pool = new Pool({ connectionString: TEST_DATABASE_URL });
  try {
    await pool.query('DROP SCHEMA IF EXISTS core CASCADE; DROP SCHEMA IF EXISTS source CASCADE; DROP TABLE IF EXISTS public.schema_migrations');
    await migrate(pool);
  } finally {
    await pool.end();
  }
}
