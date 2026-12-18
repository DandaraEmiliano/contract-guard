import { loadEnv } from '../../config/env';
import { createPool } from '../database.service';
import { migrate } from '../migrator';

async function main() {
  const env = loadEnv();
  const pool = createPool(env.DATABASE_URL, 1);
  try {
    const applied = await migrate(pool);
    console.log(applied.length ? `Applied migrations: ${applied.join(', ')}` : 'Database is up to date');
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
