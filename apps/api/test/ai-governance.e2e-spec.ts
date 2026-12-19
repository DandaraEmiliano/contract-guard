import { createTestApp, parseSse, TestContext, USERS } from './support/app';

interface Extraction {
  id: string;
  status: string;
  file_name: string;
  injection_suspected: boolean;
  attempts: number;
  error_message: string | null;
  proposals: { type: string; evidenceQuote: string; checks: { possibleDuplicateOf: string | null } }[];
}

describe('AI governance: extraction, human review, resilience and streaming (HTTP)', () => {
  let t: TestContext;
  const as = async (email: string) => ({ Authorization: `Bearer ${await t.token(email)}` });
  const openRules = async (code: string) =>
    (await t.db.query<{ rule_code: string }>(
      `SELECT f.rule_code FROM core.audit_findings f JOIN core.contracts c ON c.id = f.contract_id
        WHERE c.source_code = $1 AND f.superseded_at IS NULL ORDER BY f.rule_code`,
      [code],
    )).map((r) => r.rule_code);
  const extractions = async (contractId: string, email: string) =>
    (await t.http().get(`/contracts/${contractId}/extractions`).set(await as(email)).expect(200)).body as Extraction[];

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(() => t.reset());
  afterAll(() => t.app.close());

  it('AI proposals never change the contract until a human approves; approval re-audits deterministically', async () => {
    const id = await t.contractId('CT-1002');
    expect(await openRules('CT-1002')).toEqual([]);

    const run = await t.http().post(`/contracts/${id}/extractions`).set(await as(USERS.sulLegal)).expect(200);
    expect((run.body as { outcome: string }[]).map((r) => r.outcome)).toEqual(['PENDING_REVIEW', 'PENDING_REVIEW']);
    // Pending proposals are visible but not applied: only an informational finding appears.
    expect(await openRules('CT-1002')).toEqual(['LEGAL_REVIEW_PENDING']);
    const [events] = await t.db.query<{ n: string }>('SELECT count(*) AS n FROM core.legal_events WHERE contract_id = $1', [id]);
    expect(events?.n).toBe('0');

    const list = await extractions(id, USERS.sulLegal);
    const ged = list.find((x) => x.file_name === 'ct1002_suspensao.pdf')!;
    const approved = await t.http().post(`/extractions/${ged.id}/review`).set(await as(USERS.sulLegal))
      .send({ decision: 'APPROVE', approvedIndexes: [0], comment: 'Conferido com o termo assinado.' }).expect(200);
    expect((approved.body as { createdEventIds: string[] }).createdEventIds).toHaveLength(1);

    const [evt] = await t.db.query<{ event_type: string; effective_from: string; effective_to: string; origin: string; evidence_quote: string }>(
      'SELECT event_type, effective_from, effective_to, origin, evidence_quote FROM core.legal_events WHERE contract_id = $1', [id],
    );
    expect(evt).toMatchObject({ event_type: 'SUSPENSION', effective_from: '2025-06-01', effective_to: '2025-07-31', origin: 'APPROVED_EXTRACTION' });
    expect(evt?.evidence_quote).toContain('suspensa de 01/06/2025 a 31/07/2025');
    expect(await openRules('CT-1002')).toEqual(['EXECUTION_DURING_SUSPENSION', 'LEGAL_REVIEW_PENDING']);

    // The same suspension, extracted from the master notes, is flagged as a duplicate for the reviewer.
    const notes = (await extractions(id, USERS.sulLegal)).find((x) => x.file_name === 'tb_contratos_mestre.ds_obs_juridica')!;
    expect(notes.proposals[0]?.checks.possibleDuplicateOf).toBeTruthy();
    await t.http().post(`/extractions/${notes.id}/review`).set(await as(USERS.sulLegal))
      .send({ decision: 'REJECT', comment: 'Duplicado do termo de suspensão já aprovado.' }).expect(200);
    expect(await openRules('CT-1002')).toEqual(['EXECUTION_DURING_SUSPENSION']);

    await t.http().post(`/extractions/${ged.id}/review`).set(await as(USERS.sulLegal)).send({ decision: 'REJECT', comment: 'mudei de ideia' }).expect(409);
    const log = await t.db.query<{ action: string }>("SELECT action FROM core.audit_log WHERE entity_type = 'ai_extraction' AND action IN ('AI_EXTRACTION_APPROVED', 'AI_EXTRACTION_REJECTED') ORDER BY id");
    expect(log.map((l) => l.action)).toEqual(['AI_EXTRACTION_APPROVED', 'AI_EXTRACTION_REJECTED']);
  });

  it('rejects simultaneous approvals of equivalent clauses from distinct documents', async () => {
    const id = await t.contractId('CT-1002');
    const h = await as(USERS.sulLegal);
    await t.http().post(`/contracts/${id}/extractions`).set(h).expect(200);
    const list = await extractions(id, USERS.sulLegal);
    const results = await Promise.all(list.map((x) =>
      t.http().post(`/extractions/${x.id}/review`).set(h).send({ decision: 'APPROVE', approvedIndexes: [0] }),
    ));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const [row] = await t.db.query<{ n: string }>('SELECT count(*) AS n FROM core.legal_events WHERE contract_id = $1', [id]);
    expect(row?.n).toBe('1');
  });

  it('rolls back the human decision and legal facts when re-audit fails', async () => {
    const id = await t.contractId('CT-1002');
    const h = await as(USERS.sulLegal);
    await t.http().post(`/contracts/${id}/extractions`).set(h).expect(200);
    const ged = (await extractions(id, USERS.sulLegal)).find((x) => x.file_name === 'ct1002_suspensao.pdf')!;
    const { AuditService } = await import('../src/audit/audit.service');
    const spy = jest.spyOn(t.app.get(AuditService), 'runLocked').mockRejectedValueOnce(new Error('simulated audit failure'));
    try {
      await t.http().post(`/extractions/${ged.id}/review`).set(h).send({ decision: 'APPROVE', approvedIndexes: [0] }).expect(500);
      const [row] = await t.db.query<{ status: string; events: string; reviews: string }>(
        `SELECT x.status, (SELECT count(*) FROM core.legal_events WHERE extraction_id = x.id) AS events,
         (SELECT count(*) FROM core.extraction_reviews WHERE extraction_id = x.id) AS reviews FROM core.ai_extractions x WHERE x.id = $1`,
        [ged.id],
      );
      expect(row).toEqual({ status: 'PENDING_REVIEW', events: '0', reviews: '0' });
    } finally {
      spy.mockRestore();
    }
    await t.http().post(`/extractions/${ged.id}/review`).set(h).send({ decision: 'APPROVE', approvedIndexes: [0] }).expect(200);
  });

  it('reconstructs pending legal review counts before and after a decision', async () => {
    const id = await t.contractId('CT-1002');
    const h = await as(USERS.sulLegal);
    await t.http().post(`/contracts/${id}/extractions`).set(h).expect(200);
    const pendingAt = new Date();
    const list = await extractions(id, USERS.sulLegal);
    await new Promise((r) => setTimeout(r, 10));
    await t.http().post(`/extractions/${list[0]!.id}/review`).set(h).send({ decision: 'REJECT', comment: 'Cláusula não aplicável.' }).expect(200);
    const { ContractsRepository } = await import('../src/contracts/contracts.repository');
    const repo = t.app.get(ContractsRepository);
    expect((await repo.loadAuditInput(t.db.pool, id, pendingAt))?.pendingLegalReviews).toBe(2);
    expect((await repo.loadAuditInput(t.db.pool, id))?.pendingLegalReviews).toBe(1);
  });

  it('requires explicit master reconciliation and counts a dated amendment once across reingestion', async () => {
    const id = await t.contractId('CT-1001');
    const h = await as(USERS.sulLegal);
    await t.http().post(`/contracts/${id}/extractions`).set(h).expect(200);
    const ged = (await extractions(id, USERS.sulLegal)).find((x) => x.file_name === 'ct1001_aditivo01.pdf')!;
    const masterId = ged.proposals[0]?.checks.possibleDuplicateOf;
    expect(masterId).toBeTruthy();
    const before = new Date().toISOString();
    await new Promise((r) => setTimeout(r, 10));
    await t.http().post(`/extractions/${ged.id}/review`).set(h).send({ decision: 'APPROVE', approvedIndexes: [0] }).expect(400);
    await t.http().post(`/extractions/${ged.id}/review`).set(h).send({
      decision: 'APPROVE', approvedIndexes: [0], resolutions: [{ index: 0, masterEventId: masterId }],
      comment: 'Conferi que o aditivo 1 do GED corresponde ao valor do mestre.',
    }).expect(200);
    const earlier = await t.http().get(`/contracts/${id}/state?competence=2025-03-01&knownAt=${encodeURIComponent(before)}`).set(h).expect(200);
    expect(earlier.body.ceiling).toBe('550000.00');
    const beforeEffect = await t.http().get(`/contracts/${id}/state?competence=2025-03-01`).set(h).expect(200);
    expect(beforeEffect.body.ceiling).toBe('500000.00');
    const effect = await t.http().get(`/contracts/${id}/state?competence=2025-04-01`).set(h).expect(200);
    expect(effect.body.ceiling).toBe('550000.00');
    const { IngestionService } = await import('../src/ingestion/ingestion.service');
    expect((await t.app.get(IngestionService).run()).stats.contractsChanged).toBe(0);
    const reread = await t.http().get(`/contracts/${id}/state?competence=2025-04-01`).set(h).expect(200);
    expect(reread.body.ceiling).toBe('550000.00');
    const [row] = await t.db.query<{ n: string }>("SELECT count(*) AS n FROM core.legal_events WHERE contract_id = $1 AND event_type = 'FINANCIAL_AMENDMENT'", [id]);
    expect(row?.n).toBe('2'); // both primary facts retained; read model selects the reconciled instrument
  });

  it('early termination approved by a human turns post-cutoff work into an exception, keeping residual billing valid', async () => {
    const id = await t.contractId('CT-2001');
    await t.http().post(`/contracts/${id}/extractions`).set(await as(USERS.sudesteLegal)).expect(200);
    const ged = (await extractions(id, USERS.sudesteLegal)).find((x) => x.file_name === 'ct2001_encerramento.pdf')!;
    await t.http().post(`/extractions/${ged.id}/review`).set(await as(USERS.sudesteLegal)).send({ decision: 'APPROVE', approvedIndexes: [0] }).expect(200);
    const rows = await t.db.query<{ rule_code: string; competence_date: string; difference_amount: string }>(
      "SELECT rule_code, competence_date, difference_amount FROM core.audit_findings WHERE contract_id = $1 AND superseded_at IS NULL AND rule_code = 'EXECUTION_AFTER_TERMINATION'",
      [id],
    );
    expect(rows).toEqual([{ rule_code: 'EXECUTION_AFTER_TERMINATION', competence_date: '2025-10-05', difference_amount: '3500.00' }]);
  });

  it('documents with prompt-injection text are flagged and require a justification to approve', async () => {
    const id = await t.contractId('CT-1001');
    await t.http().post(`/contracts/${id}/extractions`).set(await as(USERS.sulLegal)).expect(200);
    const suspicious = (await extractions(id, USERS.sulLegal)).find((x) => x.file_name === 'ct1001_aditivo02_rascunho.pdf')!;
    expect(suspicious.injection_suspected).toBe(true);
    await t.http().post(`/extractions/${suspicious.id}/review`).set(await as(USERS.sulLegal)).send({ decision: 'APPROVE', approvedIndexes: [0] }).expect(400);
    await t.http().post(`/extractions/${suspicious.id}/review`).set(await as(USERS.sulLegal))
      .send({ decision: 'REJECT', comment: 'Minuta não assinada contendo instrução maliciosa.' }).expect(200);
    const [{ n }] = (await t.db.query<{ n: string }>("SELECT count(*) AS n FROM core.legal_events WHERE contract_id = $1 AND amount = 9999999", [id])) as [{ n: string }];
    expect(n).toBe('0');
  });

  it('deduplicates by content hash + prompt version, also under parallel calls', async () => {
    const id = await t.contractId('CT-1001');
    const h = await as(USERS.sulLegal);
    const [a, b] = await Promise.all([
      t.http().post(`/contracts/${id}/extractions`).set(h).expect(200),
      t.http().post(`/contracts/${id}/extractions`).set(h).expect(200),
    ]);
    const outcomes = [...(a.body as { outcome: string }[]), ...(b.body as { outcome: string }[])].map((r) => r.outcome);
    expect(outcomes.filter((o) => o === 'SKIPPED_DUPLICATE')).toHaveLength(4);
    expect(t.llm.calls).toBe(4);
    const again = await t.http().post(`/contracts/${id}/extractions`).set(h).expect(200);
    expect((again.body as { outcome: string }[]).every((r) => r.outcome === 'SKIPPED_DUPLICATE')).toBe(true);
    expect(t.llm.calls).toBe(4);
  });

  it('releases extractions stuck in PROCESSING so a crashed worker cannot block reprocessing', async () => {
    const id = await t.contractId('CT-1002');
    const [doc] = await t.db.query<{ id: string; content_hash: string }>('SELECT id, content_hash FROM core.documents WHERE contract_id = $1 LIMIT 1', [id]);
    await t.db.query(
      `INSERT INTO core.ai_extractions (document_id, contract_id, content_hash, prompt_version, provider, model, status, created_at)
       VALUES ($1, $2, $3, 'legal-extraction@v1', 'mock', 'x', 'PROCESSING', now() - interval '1 hour')`,
      [doc!.id, id, doc!.content_hash],
    );
    const { ExtractionService } = await import('../src/ai/extraction.service');
    await t.app.get(ExtractionService).extractAllPending();
    const statuses = (await t.db.query<{ status: string }>('SELECT status FROM core.ai_extractions WHERE document_id = $1 ORDER BY created_at', [doc!.id])).map((r) => r.status);
    expect(statuses).toEqual(['FAILED', 'PENDING_REVIEW']);
  });

  describe('Gemini failures', () => {
    it('retries transient errors with backoff and records attempts', async () => {
      const id = await t.contractId('CT-1002');
      t.llm.plan = ['unavailable', 'invalid-json', 'ok', 'ok'];
      await t.http().post(`/contracts/${id}/extractions`).set(await as(USERS.sulLegal)).expect(200);
      const list = await extractions(id, USERS.sulLegal);
      expect(list.map((x) => x.status).sort()).toEqual(['PENDING_REVIEW', 'PENDING_REVIEW']);
      expect(list.map((x) => x.attempts).sort()).toEqual([1, 3]);
    });

    it('marks the extraction FAILED after exhausting retries, keeps financial data available, and allows a later retry', async () => {
      const id = await t.contractId('CT-1002');
      t.llm.fallback = 'unavailable';
      const res = await t.http().post(`/contracts/${id}/extractions`).set(await as(USERS.sulLegal)).expect(200);
      expect((res.body as { outcome: string }[]).map((r) => r.outcome)).toEqual(['FAILED', 'FAILED']);
      const failed = await extractions(id, USERS.sulLegal);
      expect(failed.every((x) => x.attempts === 3 && x.error_message?.includes('503'))).toBe(true);

      const detail = await t.http().get(`/contracts/${id}`).set(await as(USERS.sulAuditor)).expect(200);
      expect(detail.body).toMatchObject({ consumed: '16575.00' });
      await t.http().get('/findings').set(await as(USERS.sulAuditor)).expect(200);

      t.llm.fallback = 'ok';
      const retry = await t.http().post(`/contracts/${id}/extractions`).set(await as(USERS.sulLegal)).expect(200);
      expect((retry.body as { outcome: string }[]).map((r) => r.outcome)).toEqual(['PENDING_REVIEW', 'PENDING_REVIEW']);
    });

    it('does not retry requests the provider rejects', async () => {
      const id = await t.contractId('CT-2002');
      t.llm.fallback = 'rejected';
      await t.http().post(`/contracts/${id}/extractions`).set(await as(USERS.sudesteLegal)).expect(200);
      expect((await extractions(id, USERS.sudesteLegal)).map((x) => x.attempts)).toEqual([1, 1]);
    });

    it('times out a hung model call instead of blocking', async () => {
      const id = await t.contractId('CT-2002');
      t.llm.fallback = 'hang';
      const started = Date.now();
      await t.http().post(`/contracts/${id}/extractions`).set(await as(USERS.sudesteLegal)).expect(200);
      expect(Date.now() - started).toBeLessThan(15_000);
      expect((await extractions(id, USERS.sudesteLegal)).every((x) => x.status === 'FAILED' && x.error_message?.includes('Timed out'))).toBe(true);
    }, 20_000);
  });

  describe('streaming assistant', () => {
    it('streams Q&A tokens over SSE and persists the interaction', async () => {
      const id = await t.contractId('CT-1001');
      const res = await t.http().post(`/contracts/${id}/ask`).set(await as(USERS.sulAuditor)).send({ question: 'Como funciona o deflator de SLA?' }).expect(200);
      expect(res.headers['content-type']).toContain('text/event-stream');
      const events = parseSse(res.text);
      expect(events[0]?.event).toBe('meta');
      expect(events.at(-1)?.event).toBe('done');
      const answer = events.filter((e) => e.event === 'token').map((e) => e.data.text).join('');
      expect(answer).toContain('R$ 44000.00');
      expect(answer).toContain('meta de SLA é de 98%');
      const [row] = await t.db.query<{ status: string; output_text: string }>('SELECT status, output_text FROM core.ai_interactions');
      expect(row).toEqual({ status: 'COMPLETED', output_text: answer });
    });

    it('returns an error event (not a broken API) when the model is down', async () => {
      const id = await t.contractId('CT-1001');
      t.llm.fallback = 'unavailable';
      const res = await t.http().post(`/contracts/${id}/ask`).set(await as(USERS.sulAuditor)).send({ question: 'Qual o saldo?' }).expect(200);
      const last = parseSse(res.text).at(-1);
      expect(last?.event).toBe('error');
      expect(last?.data.message).toContain('dados financeiros não foram afetados');
      const [row] = await t.db.query<{ status: string }>('SELECT status FROM core.ai_interactions');
      expect(row?.status).toBe('FAILED');
    });

    it('enforces the per-user hourly AI budget without affecting deterministic endpoints', async () => {
      const id = await t.contractId('CT-1001');
      const h = await as(USERS.sulAuditor);
      for (let i = 0; i < 5; i++) await t.http().post(`/contracts/${id}/ask`).set(h).send({ question: `Pergunta ${i} sobre o saldo` }).expect(200);
      await t.http().post(`/contracts/${id}/ask`).set(h).send({ question: 'Mais uma pergunta' }).expect(429);
      await t.http().get(`/contracts/${id}`).set(h).expect(200);
      // Budget is per user: another auditor of the same Regional is unaffected.
      await t.http().post(`/contracts/${id}/ask`).set(await as(USERS.sulLegal)).send({ question: 'Qual a vigência?' }).expect(200);
    });

    it('atomically reserves the hourly budget for parallel Q&A requests', async () => {
      const id = await t.contractId('CT-1001');
      const h = await as(USERS.sulAuditor);
      const results = await Promise.all(Array.from({ length: 12 }, (_, i) =>
        t.http().post(`/contracts/${id}/ask`).set(h).send({ question: `Pergunta concorrente ${i}` }),
      ));
      expect(results.filter((r) => r.status === 200)).toHaveLength(5);
      expect(results.filter((r) => r.status === 429)).toHaveLength(7);
      const [row] = await t.db.query<{ n: string }>('SELECT count(*) AS n FROM core.ai_interactions');
      expect(row?.n).toBe('5');
      expect(t.llm.calls).toBe(5);
    });

    it('serves deterministic data immediately while a slow AI stream is in flight', async () => {
      const id = await t.contractId('CT-1001');
      const [f] = await t.db.query<{ id: string }>('SELECT id FROM core.audit_findings WHERE contract_id = $1 LIMIT 1', [id]);
      t.llm.setLatency(1500);
      const h = await as(USERS.sulAuditor);
      const started = Date.now();
      const draft = t.http().post(`/findings/${f!.id}/notification-draft`).set(h).then((r) => ({ at: Date.now() - started, text: r.text }));
      const detail = t.http().get(`/findings/${f!.id}`).set(h).then((r) => ({ at: Date.now() - started, body: r.body as { calculation: unknown } }));
      const [d, w] = await Promise.all([detail, draft]);
      expect(d.body.calculation).toBeDefined();
      expect(d.at).toBeLessThan(w.at);
      expect(w.at).toBeGreaterThanOrEqual(1400);
      expect(parseSse(w.text).at(-1)?.event).toBe('done');
      t.llm.setLatency(0);
    });
  });

  describe('human decisions on findings', () => {
    it('confirms once, refuses double decisions and requires structured feedback to dismiss', async () => {
      const id = await t.contractId('CT-1001');
      const findings = await t.db.query<{ id: string }>('SELECT id FROM core.audit_findings WHERE contract_id = $1 ORDER BY rule_code', [id]);
      const h = await as(USERS.sulAuditor);
      await t.http().post(`/findings/${findings[0]!.id}/decision`).set(h).send({ decision: 'CONFIRM' }).expect(200);
      await t.http().post(`/findings/${findings[0]!.id}/decision`).set(h).send({ decision: 'CONFIRM' }).expect(409);
      await t.http().post(`/findings/${findings[1]!.id}/decision`).set(h)
        .send({ decision: 'DISMISS', reasonCode: 'SOURCE_DATA_ERROR', comment: 'Boletim corrigido no sistema de campo.' }).expect(200);
      const detail = await t.http().get(`/findings/${findings[1]!.id}`).set(h).expect(200);
      expect(detail.body).toMatchObject({ status: 'DISMISSED', decision: { decision: 'DISMISS', reasonCode: 'SOURCE_DATA_ERROR' } });
      await expect(t.db.query('UPDATE core.finding_decisions SET comment = $1', ['x'])).rejects.toThrow(/append-only/);
    });

    it('keeps decisions on the version decided; a changed result reopens as a new version', async () => {
      const id = await t.contractId('CT-2002');
      const [ceiling] = await t.db.query<{ id: string }>("SELECT id FROM core.audit_findings WHERE contract_id = $1 AND rule_code = 'CEILING_EXCEEDED'", [id]);
      await t.http().post(`/findings/${ceiling!.id}/decision`).set(await as(USERS.sudesteAuditor)).send({ decision: 'CONFIRM' }).expect(200);
      await t.db.query("INSERT INTO source.tb_faturas_sap VALUES ('5400000009', 'CT-2002', NULL, 'FATURA', '2025-12-20', 1, 95, 95.00)");
      await t.http().post(`/contracts/${id}/audit-runs`).set(await as(USERS.sudesteAuditor)).expect(201);
      // audit-runs does not ingest; run the pipeline step explicitly as the job would.
      const { IngestionService } = await import('../src/ingestion/ingestion.service');
      await t.app.get(IngestionService).run();
      await t.http().post(`/contracts/${id}/audit-runs`).set(await as(USERS.sudesteAuditor)).expect(201);
      const versions = await t.db.query<{ status: string; difference_amount: string; superseded: boolean }>(
        "SELECT status, difference_amount, superseded_at IS NOT NULL AS superseded FROM core.audit_findings WHERE contract_id = $1 AND rule_code = 'CEILING_EXCEEDED' ORDER BY created_at",
        [id],
      );
      expect(versions).toEqual([
        { status: 'CONFIRMED', difference_amount: '6500.00', superseded: true },
        { status: 'OPEN', difference_amount: '6595.00', superseded: false },
      ]);
      await t.http().post(`/findings/${ceiling!.id}/decision`).set(await as(USERS.sudesteAuditor)).send({ decision: 'CONFIRM' }).expect(409);
    });
  });

  it('reconstructs state as known before a human approval (bitemporal API)', async () => {
    const id = await t.contractId('CT-1002');
    const before = new Date().toISOString();
    await new Promise((r) => setTimeout(r, 20));
    await t.http().post(`/contracts/${id}/extractions`).set(await as(USERS.sulLegal)).expect(200);
    const ged = (await extractions(id, USERS.sulLegal)).find((x) => x.file_name === 'ct1002_suspensao.pdf')!;
    await t.http().post(`/extractions/${ged.id}/review`).set(await as(USERS.sulLegal)).send({ decision: 'APPROVE', approvedIndexes: [0] }).expect(200);
    const h = await as(USERS.sulAuditor);
    const now = await t.http().get(`/contracts/${id}/state?competence=2025-06-15`).set(h).expect(200);
    const then = await t.http().get(`/contracts/${id}/state?competence=2025-06-15&knownAt=${encodeURIComponent(before)}`).set(h).expect(200);
    expect((now.body as { status: string }).status).toBe('SUSPENDED');
    expect((then.body as { status: string }).status).toBe('IN_FORCE');
    const timeline = await t.http().get(`/contracts/${id}/timeline?competence=2025-06-15`).set(h).expect(200);
    const entries = (timeline.body as { entries: { kind: string; appliedAtCompetence: boolean }[] }).entries;
    expect(entries.map((e) => [e.kind, e.appliedAtCompetence])).toEqual([['ORIGINAL', true], ['SUSPENSION', true]]);
  });
});
