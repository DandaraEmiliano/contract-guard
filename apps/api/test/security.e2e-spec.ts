import { JwtService } from '@nestjs/jwt';
import { createTestApp, parseSse, TestContext, USERS } from './support/app';

describe('security: authentication, RBAC and strict Regional isolation (HTTP)', () => {
  let t: TestContext;
  let sudesteContract: string;
  let sudesteFinding: string;
  let sudesteDocument: string;
  let sulContract: string;

  beforeAll(async () => {
    t = await createTestApp();
    await t.reset();
    sudesteContract = await t.contractId('CT-2002');
    sulContract = await t.contractId('CT-1001');
    sudesteFinding = (await t.db.query<{ id: string }>('SELECT id FROM core.audit_findings WHERE contract_id = $1 LIMIT 1', [sudesteContract]))[0]!.id;
    sudesteDocument = (await t.db.query<{ id: string }>('SELECT id FROM core.documents WHERE contract_id = $1 LIMIT 1', [sudesteContract]))[0]!.id;
  });
  afterAll(() => t.app.close());

  const as = async (email: string) => ({ Authorization: `Bearer ${await t.token(email)}` });

  describe('authentication', () => {
    it('keeps /health public and everything else behind a JWT', async () => {
      await t.http().get('/health').expect(200);
      await t.http().get('/contracts').expect(401);
      await t.http().get('/contracts').set('Authorization', 'Bearer not-a-jwt').expect(401);
    });

    it('rejects wrong passwords and unknown users with the same answer, and logs the attempt', async () => {
      const wrong = await t.http().post('/auth/login').send({ email: USERS.sulAuditor, password: 'nope' }).expect(401);
      const unknown = await t.http().post('/auth/login').send({ email: 'ghost@sul.local', password: 'nope' }).expect(401);
      expect(wrong.body).toEqual(unknown.body);
      const [row] = await t.db.query<{ n: string }>("SELECT count(*) AS n FROM core.audit_log WHERE action = 'LOGIN_FAILED'");
      expect(Number(row?.n)).toBeGreaterThanOrEqual(2);
    });

    it('does not trust a token signed with another secret, even with a forged Regional claim', async () => {
      const forged = await new JwtService({ secret: 'another-secret-another-secret-0000' }).signAsync(
        { sub: 'x', email: 'x', name: 'x', role: 'AUDITOR', regional: 'SUDESTE' },
        { issuer: 'contract-guard' },
      );
      await t.http().get('/contracts').set('Authorization', `Bearer ${forged}`).expect(401);
    });

    it('sends baseline security headers and hides the framework', async () => {
      const res = await t.http().get('/health').expect(200);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('DENY');
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('propagates or creates a correlation id', async () => {
      const res = await t.http().get('/health').set('x-correlation-id', 'corr-12345678').expect(200);
      expect(res.headers['x-correlation-id']).toBe('corr-12345678');
      const generated = await t.http().get('/health').set('x-correlation-id', 'bad id!').expect(200);
      expect(generated.headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);
    });
  });

  describe('Regional isolation (no IDOR): SUL user against SUDESTE resources', () => {
    it('lists only own-Regional contracts and findings', async () => {
      const contracts = await t.http().get('/contracts').set(await as(USERS.sulAuditor)).expect(200);
      expect((contracts.body as { sourceCode: string }[]).map((c) => c.sourceCode)).toEqual(['CT-1001', 'CT-1002']);
      const findings = await t.http().get('/findings').set(await as(USERS.sulAuditor)).expect(200);
      const items = (findings.body as { items: { contractCode: string }[] }).items;
      expect(items.length).toBeGreaterThan(0);
      expect(new Set(items.map((i) => i.contractCode))).toEqual(new Set(['CT-1001']));
      const filtered = await t.http().get(`/findings?contractId=${sudesteContract}`).set(await as(USERS.sulAuditor)).expect(200);
      expect((filtered.body as { total: number }).total).toBe(0);
    });

    it.each([
      ['GET', () => `/contracts/${sudesteContract}`],
      ['GET', () => `/contracts/${sudesteContract}/state?competence=2025-08-01`],
      ['GET', () => `/contracts/${sudesteContract}/timeline`],
      ['GET', () => `/contracts/${sudesteContract}/ledger`],
      ['GET', () => `/contracts/${sudesteContract}/documents`],
      ['GET', () => `/contracts/${sudesteContract}/extractions`],
      ['GET', () => `/contracts/${sudesteContract}/ai-interactions`],
      ['GET', () => `/documents/${sudesteDocument}`],
      ['GET', () => `/findings/${sudesteFinding}`],
      ['POST', () => `/contracts/${sudesteContract}/audit-runs`],
      ['POST', () => `/contracts/${sudesteContract}/ask`],
      ['POST', () => `/findings/${sudesteFinding}/decision`],
      ['POST', () => `/findings/${sudesteFinding}/notification-draft`],
    ])('%s %s answers 404 (indistinguishable from non-existent)', async (method, path) => {
      const req = method === 'GET' ? t.http().get(path()) : t.http().post(path());
      const body = path().endsWith('/ask') ? { question: 'Qual o saldo?' } : path().endsWith('/decision') ? { decision: 'CONFIRM' } : {};
      const res = await req.set(await as(USERS.sulAuditor)).send(body);
      expect(res.status).toBe(404);
    });

    it('legal reviewers cannot run or review extractions of another Regional', async () => {
      await t.http().post(`/contracts/${sudesteContract}/extractions`).set(await as(USERS.sulLegal)).expect(404);
      await t.http().post(`/contracts/${sudesteContract}/extractions`).set(await as(USERS.sudesteLegal)).expect(200);
      const [x] = await t.db.query<{ id: string }>("SELECT id FROM core.ai_extractions WHERE contract_id = $1 AND status = 'PENDING_REVIEW' LIMIT 1", [sudesteContract]);
      await t.http().post(`/extractions/${x!.id}/review`).set(await as(USERS.sulLegal)).send({ decision: 'REJECT', comment: 'tentativa cruzada' }).expect(404);
      const [still] = await t.db.query<{ status: string }>('SELECT status FROM core.ai_extractions WHERE id = $1', [x!.id]);
      expect(still?.status).toBe('PENDING_REVIEW');
    });

    it('AI answers of one Regional are invisible to the other', async () => {
      const res = await t.http().post(`/contracts/${sudesteContract}/ask`).set(await as(USERS.sudesteAuditor)).send({ question: 'Qual a vigência atual?' }).expect(200);
      expect(parseSse(res.text).map((e) => e.event)).toContain('done');
      const own = await t.http().get(`/contracts/${sudesteContract}/ai-interactions`).set(await as(USERS.sudesteAuditor)).expect(200);
      expect(own.body).toHaveLength(1);
      await t.http().get(`/contracts/${sudesteContract}/ai-interactions`).set(await as(USERS.sulAuditor)).expect(404);
      const sulView = await t.http().get(`/contracts/${sulContract}/ai-interactions`).set(await as(USERS.sulAuditor)).expect(200);
      expect(sulView.body).toEqual([]);
    });
  });

  describe('RBAC', () => {
    it('viewer reads but cannot decide, ask or re-run audits', async () => {
      const [f] = await t.db.query<{ id: string }>('SELECT id FROM core.audit_findings WHERE contract_id = $1 LIMIT 1', [sulContract]);
      await t.http().get(`/findings/${f!.id}`).set(await as(USERS.sulViewer)).expect(200);
      await t.http().post(`/findings/${f!.id}/decision`).set(await as(USERS.sulViewer)).send({ decision: 'CONFIRM' }).expect(403);
      await t.http().post(`/contracts/${sulContract}/ask`).set(await as(USERS.sulViewer)).send({ question: 'Qual o saldo?' }).expect(403);
      await t.http().post(`/contracts/${sulContract}/audit-runs`).set(await as(USERS.sulViewer)).expect(403);
    });

    it('separates duties: auditors decide findings, legal reviewers approve legal changes', async () => {
      const [f] = await t.db.query<{ id: string }>('SELECT id FROM core.audit_findings WHERE contract_id = $1 LIMIT 1', [sulContract]);
      await t.http().post(`/findings/${f!.id}/decision`).set(await as(USERS.sulLegal)).send({ decision: 'CONFIRM' }).expect(403);
      await t.http().post(`/contracts/${sulContract}/extractions`).set(await as(USERS.sulAuditor)).expect(403);
      await t.http().post('/extractions/00000000-0000-4000-8000-000000000000/review').set(await as(USERS.sulAuditor)).send({ decision: 'REJECT', comment: 'xxxxx' }).expect(403);
    });
  });

  describe('input validation', () => {
    it('rejects malformed ids, dates and payloads with 400 before touching the database', async () => {
      const h = await as(USERS.sulAuditor);
      await t.http().get('/contracts/not-a-uuid').set(h).expect(400);
      await t.http().get(`/contracts/${sulContract}/state?competence=31/12/2025`).set(h).expect(400);
      await t.http().get('/findings?pageSize=1000').set(h).expect(400);
      await t.http().get("/findings?ruleCode=x' OR 1=1").set(h).expect(400);
      const [f] = await t.db.query<{ id: string }>('SELECT id FROM core.audit_findings WHERE contract_id = $1 LIMIT 1', [sulContract]);
      await t.http().post(`/findings/${f!.id}/decision`).set(h).send({ decision: 'DISMISS', comment: 'sem motivo estruturado' }).expect(400);
      await t.http().post(`/contracts/${sulContract}/ask`).set(h).send({ question: 'x'.repeat(1001) }).expect(400);
    });
  });
});
