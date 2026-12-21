import { loadEnv } from './env';

const base = {
  DATABASE_URL: 'postgresql://localhost/contract_guard',
  JWT_SECRET: 'test-secret-with-at-least-32-characters',
};

describe('AI environment configuration', () => {
  it('runs in mock mode without external credentials by default', () => {
    const env = loadEnv(base);
    expect(env.AI_PROVIDER).toBe('mock');
    expect(env.GEMINI_API_KEY).toBeUndefined();
    expect(env.GOOGLE_CLOUD_PROJECT).toBeUndefined();
  });

  it('accepts Gemini Developer API configuration without a Vertex project', () => {
    const env = loadEnv({ ...base, AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-only-not-a-real-key' });
    expect(env.GEMINI_API_KEY).toBe('test-only-not-a-real-key');
    expect(env.GOOGLE_CLOUD_PROJECT).toBeUndefined();
  });

  it('uses a supported US multi-region endpoint for the default Vertex model', () => {
    const env = loadEnv({ ...base, AI_PROVIDER: 'gemini', GOOGLE_CLOUD_PROJECT: 'test-project' });
    expect(env.GEMINI_MODEL).toBe('gemini-3.8-flash');
    expect(env.GOOGLE_CLOUD_LOCATION).toBe('us');
  });

  it('allows overriding the Vertex location for a different deployment policy', () => {
    const env = loadEnv({ ...base, AI_PROVIDER: 'gemini', GOOGLE_CLOUD_PROJECT: 'test-project', GOOGLE_CLOUD_LOCATION: 'eu' });
    expect(env.GOOGLE_CLOUD_LOCATION).toBe('eu');
  });

  it('rejects real provider mode when neither credential option is configured', () => {
    expect(() => loadEnv({ ...base, AI_PROVIDER: 'gemini', GEMINI_API_KEY: '', GOOGLE_CLOUD_PROJECT: '' }))
      .toThrow('AI_PROVIDER=gemini requires GOOGLE_CLOUD_PROJECT (Vertex AI) or GEMINI_API_KEY');
  });
});
