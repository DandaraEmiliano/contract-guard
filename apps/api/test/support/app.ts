import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { LLM_PROVIDER, LlmError, LlmProvider, LlmRequest, LlmResult, LlmStreamChunk } from '../../src/ai/providers/llm-provider';
import { MockLlmProvider } from '../../src/ai/providers/mock.provider';
import { AppModule } from '../../src/app.module';
import { loadEnv } from '../../src/config/env';
import { DatabaseService } from '../../src/database/database.service';
import { seedUsers } from '../../src/database/seed-users';
import { runPipeline } from '../../src/jobs/pipeline';
import { configureApp } from '../../src/main';
import { loadSourceFixtures, resetDatabase } from './db';
import { TEST_ENV } from './test-env';

export const PASSWORD = 'test-password-123';

type Behaviour = 'ok' | 'unavailable' | 'rejected' | 'invalid-json' | 'hang';

/** Wraps the mock provider with a scripted failure plan, to exercise resilience paths. */
export class ScriptedProvider implements LlmProvider {
  readonly name = 'mock' as const;
  readonly model = 'scripted';
  plan: Behaviour[] = [];
  fallback: Behaviour = 'ok';
  calls = 0;
  constructor(private readonly inner = new MockLlmProvider({ latencyMinMs: 0, latencyMaxMs: 0 })) {}

  setLatency(ms: number) {
    Object.assign(this, { inner: new MockLlmProvider({ latencyMinMs: ms, latencyMaxMs: ms }) });
  }

  private next(): Behaviour {
    this.calls++;
    return this.plan.shift() ?? this.fallback;
  }

  private fail(b: Behaviour, signal?: AbortSignal): Promise<never> {
    if (b === 'unavailable') return Promise.reject(new LlmError('Gemini unavailable (503)', true, 'UNAVAILABLE'));
    if (b === 'rejected') return Promise.reject(new LlmError('Gemini rejected request (400)', false, 'REJECTED'));
    return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new LlmError('aborted', true, 'TIMEOUT'))));
  }

  async generate(req: LlmRequest): Promise<LlmResult> {
    const b = this.next();
    if (b === 'ok') return this.inner.generate(req);
    if (b === 'invalid-json') return { text: 'Claro! Aqui está: {events: [', inputTokens: 10, outputTokens: 5 };
    return this.fail(b, req.signal);
  }

  async *stream(req: LlmRequest): AsyncIterable<LlmStreamChunk> {
    const b = this.next();
    if (b !== 'ok') await this.fail(b, req.signal);
    yield* this.inner.stream(req);
  }
}

export interface TestContext {
  app: INestApplication;
  db: DatabaseService;
  llm: ScriptedProvider;
  http: () => ReturnType<typeof request>;
  token: (email: string) => Promise<string>;
  contractId: (code: string) => Promise<string>;
  reset: () => Promise<void>;
}

export async function createTestApp(): Promise<TestContext> {
  Object.assign(process.env, TEST_ENV);
  const llm = new ScriptedProvider();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(LLM_PROVIDER).useValue(llm).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app, loadEnv(process.env));
  await app.init();
  const db = app.get(DatabaseService);
  const tokens = new Map<string, string>();

  const ctx: TestContext = {
    app,
    db,
    llm,
    http: () => request(app.getHttpServer()),
    token: async (email) => {
      const cached = tokens.get(email);
      if (cached) return cached;
      const res = await request(app.getHttpServer()).post('/auth/login').send({ email, password: PASSWORD }).expect(200);
      const token = (res.body as { accessToken: string }).accessToken;
      tokens.set(email, token);
      return token;
    },
    contractId: async (code) => (await db.query<{ id: string }>('SELECT id FROM core.contracts WHERE source_code = $1', [code]))[0]!.id,
    reset: async () => {
      tokens.clear();
      llm.plan = [];
      llm.fallback = 'ok';
      await resetDatabase(db);
      await seedUsers(db.pool, PASSWORD);
      await loadSourceFixtures(db);
      llm.fallback = 'rejected'; // seed without AI: tests trigger extraction explicitly
      await runPipeline(app, { auditAll: true });
      llm.fallback = 'ok';
      llm.calls = 0;
      await db.query('TRUNCATE core.ai_extractions CASCADE');
      await db.query('TRUNCATE core.audit_log');
    },
  };
  return ctx;
}

export const USERS = {
  sulAuditor: 'ana.auditora@sul.local',
  sulLegal: 'carlos.juridico@sul.local',
  sulViewer: 'vera.leitura@sul.local',
  sudesteAuditor: 'bruno.auditor@sudeste.local',
  sudesteLegal: 'diana.juridico@sudeste.local',
};

export function parseSse(text: string): { event: string; data: Record<string, unknown> }[] {
  return text
    .split('\n\n')
    .filter((block) => block.trim())
    .map((block) => {
      const event = /^event: (.+)$/m.exec(block)?.[1] ?? '';
      const data = JSON.parse(/^data: (.+)$/m.exec(block)?.[1] ?? '{}') as Record<string, unknown>;
      return { event, data };
    });
}
