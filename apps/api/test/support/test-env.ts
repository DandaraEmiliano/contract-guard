export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/contract_guard_test';

export const TEST_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  DATABASE_POOL_MAX: '20',
  JWT_SECRET: 'test-secret-with-at-least-32-characters!!',
  LOG_LEVEL: 'silent',
  AI_PROVIDER: 'mock',
  AI_TIMEOUT_MS: '2000',
  AI_MAX_ATTEMPTS: '3',
  AI_BACKOFF_BASE_MS: '1',
  AI_MAX_INTERACTIONS_PER_USER_HOUR: '5',
  MOCK_AI_LATENCY_MIN_MS: '0',
  MOCK_AI_LATENCY_MAX_MS: '0',
};
