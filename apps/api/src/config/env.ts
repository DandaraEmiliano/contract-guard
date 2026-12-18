import { z } from 'zod';

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3001),
    DATABASE_URL: z.string().url(),
    DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must have at least 32 characters'),
    JWT_TTL_SECONDS: z.coerce.number().int().positive().default(3600),
    CORS_ORIGIN: z.string().default('http://localhost:3000'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

    AI_PROVIDER: z.enum(['mock', 'gemini']).default('mock'),
    AI_TIMEOUT_MS: z.coerce.number().int().positive().default(20000),
    AI_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(6).default(3),
    AI_BACKOFF_BASE_MS: z.coerce.number().int().min(0).default(500),
    AI_MAX_INPUT_TOKENS: z.coerce.number().int().positive().default(12000),
    AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(2048),
    AI_MAX_INTERACTIONS_PER_USER_HOUR: z.coerce.number().int().positive().default(60),
    MOCK_AI_LATENCY_MIN_MS: z.coerce.number().int().min(0).default(5000),
    MOCK_AI_LATENCY_MAX_MS: z.coerce.number().int().min(0).default(6000),

    GEMINI_MODEL: z.string().default('gemini-3.8-flash'),
    GEMINI_API_KEY: z.string().optional(),
    GOOGLE_CLOUD_PROJECT: z.string().optional(),
    GOOGLE_CLOUD_LOCATION: z.string().default('us-central1'),
  })
  .superRefine((env, ctx) => {
    if (env.AI_PROVIDER === 'gemini' && !env.GEMINI_API_KEY && !env.GOOGLE_CLOUD_PROJECT) {
      ctx.addIssue({
        code: 'custom',
        message: 'AI_PROVIDER=gemini requires GOOGLE_CLOUD_PROJECT (Vertex AI) or GEMINI_API_KEY',
      });
    }
    if (env.MOCK_AI_LATENCY_MAX_MS < env.MOCK_AI_LATENCY_MIN_MS) {
      ctx.addIssue({ code: 'custom', message: 'MOCK_AI_LATENCY_MAX_MS must be >= MOCK_AI_LATENCY_MIN_MS' });
    }
  });

export type AppEnv = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.') || 'env'}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}

export const APP_ENV = Symbol('APP_ENV');
