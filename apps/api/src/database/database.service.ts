import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient, QueryResultRow, types } from 'pg';
import { APP_ENV, AppEnv } from '../config/env';

// DATE columns stay as 'YYYY-MM-DD' strings: no implicit time zone shifts.
types.setTypeParser(types.builtins.DATE, (value) => value);
// NUMERIC stays as string (pg default) and is converted to Decimal by callers.

const RETRYABLE_SQLSTATES = new Set(['40001', '40P01']); // serialization_failure, deadlock_detected

export type Queryable = Pick<PoolClient, 'query'>;

export function createPool(connectionString: string, max: number): Pool {
  return new Pool({ connectionString, max, application_name: 'contract-guard-api' });
}

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  readonly pool: Pool;

  constructor(@Inject(APP_ENV) env: AppEnv) {
    this.pool = createPool(env.DATABASE_URL, env.DATABASE_POOL_MAX);
  }

  async query<T extends QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
    const result = await this.pool.query<T>(sql, params);
    return result.rows;
  }

  /**
   * Runs fn inside READ COMMITTED transaction. Callers that mutate financial
   * state take explicit row/advisory locks; serialization failures and
   * deadlocks are retried a bounded number of times.
   */
  async transaction<T>(fn: (client: PoolClient) => Promise<T>, maxAttempts = 3): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        const code = (error as { code?: string }).code;
        if (code && RETRYABLE_SQLSTATES.has(code) && attempt < maxAttempts) {
          this.logger.warn(`Retrying transaction after ${code} (attempt ${attempt})`);
          continue;
        }
        throw error;
      } finally {
        client.release();
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
