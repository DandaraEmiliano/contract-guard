import { contract, event, measurement, movement, price } from '../../../test/support/domain-builders';
import { money } from '../../shared/money';
import { AuditEngine } from './audit-engine';
import { CategoryRuleRegistry } from './categories/category-registry';
import { ProportionalSlaPolicy } from './categories/sla-policies';
import { AuditInput, AuditRule, CategoryRulePack } from './types';

const engine = new AuditEngine();

function input(overrides: Partial<AuditInput>): AuditInput {
  return {
    contract: contract(),
    events: [],
    prices: [price({ sourceSeq: 1, unitPrice: money(100) })],
    measurements: [],
    movements: [],
    pendingLegalReviews: 0,
    ...overrides,
  };
}

const codes = (i: AuditInput) => engine.run(i).findings.map((f) => f.ruleCode);

describe('AuditEngine', () => {
  it('produces no findings for a correctly billed line', () => {
    const m = measurement({ bulletinId: 'BM-1', quantity: money(10), slaPct: money(99) });
    const mv = movement({ bulletinRef: 'BM-1', quantity: money(10), chargedUnitPrice: money(100), total: '1000.00' });
    expect(engine.run(input({ measurements: [m], movements: [mv] })).findings).toEqual([]);
  });

  describe('retroactive partial adjustment', () => {
    const prices = [
      price({ sourceSeq: 1, unitPrice: money(100), validFrom: '2025-01-01' }),
      price({ sourceSeq: 2, unitPrice: money('112.5'), validFrom: '2025-04-01', amendmentNumber: 1 }),
    ];

    it('flags billing at the pre-adjustment price with the amount owed', () => {
      const m = measurement({ bulletinId: 'BM-2', executionDate: '2025-05-10', quantity: money(80), slaPct: money('99.5') });
      const mv = movement({ bulletinRef: 'BM-2', quantity: money(80), chargedUnitPrice: money(100), total: '8000.00' });
      const [finding] = engine.run(input({ prices, measurements: [m], movements: [mv] })).findings;
      expect(finding?.ruleCode).toBe('RETROACTIVE_ADJUSTMENT_PENDING');
      expect(finding?.expectedAmount?.toFixed(2)).toBe('9000.00');
      expect(finding?.differenceAmount?.toFixed(2)).toBe('-1000.00');
      expect(finding?.calculation).toMatchObject({ contractUnitPrice: '112.500000', priceEntry: { sourceSeq: 2, overlappingCandidates: [2, 1] } });
    });

    it('does not touch services executed before the adjustment', () => {
      const m = measurement({ bulletinId: 'BM-1', executionDate: '2025-03-15', quantity: money(10) });
      const mv = movement({ bulletinRef: 'BM-1', quantity: money(10), chargedUnitPrice: money(100), total: '1000.00' });
      expect(codes(input({ prices, measurements: [m], movements: [mv] }))).toEqual([]);
    });

    it('treats an unrelated price as a divergence, overbilling as critical', () => {
      const m = measurement({ bulletinId: 'BM-3', executionDate: '2025-05-10', quantity: money(1) });
      const mv = movement({ bulletinRef: 'BM-3', quantity: money(1), chargedUnitPrice: money(130), total: '130.00' });
      const [finding] = engine.run(input({ prices, measurements: [m], movements: [mv] })).findings;
      expect(finding).toMatchObject({ ruleCode: 'UNIT_PRICE_DIVERGENCE', severity: 'CRITICAL' });
      expect(finding?.differenceAmount?.toFixed(2)).toBe('17.50');
    });
  });

  describe('SLA deflator', () => {
    it('detects a missing deflator (95.06% / 98% = 0.97)', () => {
      const m = measurement({ bulletinId: 'BM-4', quantity: money(120), slaPct: money('95.06') });
      const mv = movement({ bulletinRef: 'BM-4', quantity: money(120), chargedUnitPrice: money(100), total: '12000.00' });
      const [finding] = engine.run(input({ measurements: [m], movements: [mv] })).findings;
      expect(finding?.ruleCode).toBe('SLA_DEFLATOR_NOT_APPLIED');
      expect(finding?.expectedAmount?.toFixed(2)).toBe('11640.00');
      expect(finding?.calculation).toMatchObject({ slaFactor: '0.9700000000' });
    });

    it('accepts a correctly deflated amount', () => {
      const m = measurement({ bulletinId: 'BM-5', quantity: money(120), slaPct: money('95.06') });
      const mv = movement({ bulletinRef: 'BM-5', quantity: money(120), chargedUnitPrice: money(100), total: '11640.00' });
      expect(codes(input({ measurements: [m], movements: [mv] }))).toEqual([]);
    });

    it('uses the category pack policy (banded cleaning SLA)', () => {
      const m = measurement({ bulletinId: 'BM-6', quantity: money(1000), slaPct: money(97) });
      const mv = movement({ bulletinRef: 'BM-6', quantity: money(1000), chargedUnitPrice: money('8.5'), total: '8075.00' });
      const prices = [price({ sourceSeq: 1, unitPrice: money('8.5') })];
      const i = input({ contract: contract({ categoryCode: 'LIMPEZA' }), prices, measurements: [m], movements: [mv] });
      const outcome = engine.run(i);
      expect(outcome.categoryPackVersion).toBe('limpeza@v1');
      expect(outcome.findings).toEqual([]);
    });
  });

  it('flags execution during suspension and values the line at zero', () => {
    const susp = event('SUSPENSION', { effectiveFrom: '2025-06-01', effectiveTo: '2025-07-31', evidenceQuote: 'suspensa de 01/06/2025 a 31/07/2025' });
    const m = measurement({ bulletinId: 'BM-7', executionDate: '2025-06-15', quantity: money(10) });
    const mv = movement({ bulletinRef: 'BM-7', quantity: money(10), total: '1000.00' });
    const [finding] = engine.run(input({ events: [susp], measurements: [m], movements: [mv] })).findings;
    expect(finding).toMatchObject({ ruleCode: 'EXECUTION_DURING_SUSPENSION', severity: 'CRITICAL' });
    expect(finding?.expectedAmount?.toFixed(2)).toBe('0.00');
    expect(finding?.evidence).toMatchObject({ suspension: { quote: 'suspensa de 01/06/2025 a 31/07/2025' } });
  });

  it('accepts residual billing after the cutoff for work executed before it', () => {
    const term = event('EARLY_TERMINATION', { effectiveFrom: '2025-09-30' });
    const before = measurement({ bulletinId: 'BM-8', executionDate: '2025-09-20', quantity: money(1) });
    const after = measurement({ bulletinId: 'BM-9', executionDate: '2025-10-05', quantity: money(1) });
    const movements = [
      movement({ bulletinRef: 'BM-8', issueDate: '2025-10-15', quantity: money(1), total: '100.00' }),
      movement({ bulletinRef: 'BM-9', issueDate: '2025-10-15', quantity: money(1), total: '100.00' }),
    ];
    const findings = engine.run(input({ events: [term], measurements: [before, after], movements })).findings;
    expect(findings.map((f) => [f.ruleCode, f.competenceDate])).toEqual([['EXECUTION_AFTER_TERMINATION', '2025-10-05']]);
  });

  it('flags ceiling exhaustion under an extension without budget', () => {
    const c = contract({ originalEndDate: '2025-06-30', initialCeiling: money('1500.00') });
    const ext = event('TERM_EXTENSION', { effectiveFrom: '2025-07-01', newEndDate: '2025-12-31' });
    const ms = [
      measurement({ bulletinId: 'A', executionDate: '2025-05-01', quantity: money(10) }),
      measurement({ bulletinId: 'B', executionDate: '2025-08-01', quantity: money(10) }),
    ];
    const movements = [
      movement({ bulletinRef: 'A', issueDate: '2025-05-10', total: '1000.00' }),
      movement({ bulletinRef: 'B', issueDate: '2025-08-10', total: '1000.00' }),
    ];
    const findings = engine.run(input({ contract: c, events: [ext], measurements: ms, movements })).findings;
    expect(findings.map((f) => f.ruleCode)).toEqual(['CEILING_EXCEEDED']);
    expect(findings[0]?.differenceAmount?.toFixed(2)).toBe('500.00');
  });

  it('reports the real peak breach and matching version after a dated financial amendment and reversal', () => {
    const c = contract({ initialCeiling: money(1000) });
    const amendment = event('FINANCIAL_AMENDMENT', { effectiveFrom: '2025-04-01', amount: money(500) });
    const movements = [
      movement({ issueDate: '2025-03-10', total: '1200.00' }),
      movement({ issueDate: '2025-04-10', total: '700.00' }),
      movement({ issueDate: '2025-05-10', total: '900.00', movementType: 'REVERSAL' }),
    ];
    const finding = engine.run(input({ contract: c, events: [amendment], movements })).findings.find((f) => f.ruleCode === 'CEILING_EXCEEDED');
    expect(finding?.competenceDate).toBe('2025-04-10');
    expect(finding?.expectedAmount?.toFixed(2)).toBe('1500.00');
    expect(finding?.chargedAmount?.toFixed(2)).toBe('1900.00');
    expect(finding?.differenceAmount?.toFixed(2)).toBe('400.00');
    expect(finding?.contractVersion).toMatchObject({ number: 2, competence: '2025-04-10', ceiling: '1500.00' });
    expect(finding?.calculation).toMatchObject({
      firstCrossing: { issueDate: '2025-03-10', cumulativeAfter: '1200.00' },
      peakExcess: { issueDate: '2025-04-10', cumulativeAfter: '1900.00' },
      finalConsumed: '1000.00',
    });
  });

  it('nets reversals (stored as positive upstream) when comparing billed vs measured quantity', () => {
    const m = measurement({ bulletinId: 'BM-10', quantity: money(10) });
    const ok = [
      movement({ bulletinRef: 'BM-10', quantity: money(10), total: '1000.00' }),
      movement({ bulletinRef: 'BM-10', quantity: money(10), total: '1000.00', miroDocument: '2', movementType: 'REVERSAL' }),
      movement({ bulletinRef: 'BM-10', quantity: money(10), total: '1000.00', miroDocument: '3' }),
    ];
    expect(codes(input({ measurements: [m], movements: ok }))).toEqual([]);
  });

  it('keeps identical lines under the same MIRO as distinct movements and flags overbilling', () => {
    const m = measurement({ bulletinId: 'BM-11', quantity: money(50) });
    const fp = 'f'.repeat(64);
    const dup = [
      movement({ bulletinRef: 'BM-11', quantity: money(50), total: '5000.00', lineFingerprint: fp, occurrence: 1 }),
      movement({ bulletinRef: 'BM-11', quantity: money(50), total: '5000.00', lineFingerprint: fp, occurrence: 2 }),
    ];
    const findings = engine.run(input({ measurements: [m], movements: dup })).findings;
    expect(findings.map((f) => f.ruleCode)).toEqual(['BILLED_QUANTITY_EXCEEDS_MEASURED']);
    expect(findings[0]?.differenceAmount?.toFixed(2)).toBe('5000.00');
  });

  it('reports invoices without bulletin and reversals without invoice', () => {
    const movements = [
      movement({ bulletinRef: null, total: '1900.00' }),
      movement({ bulletinRef: 'BM-12', movementType: 'REVERSAL', total: '10.00' }),
    ];
    const ms = [measurement({ bulletinId: 'BM-12' })];
    expect(codes(input({ measurements: ms, movements })).sort()).toEqual(['REVERSAL_WITHOUT_MATCHING_INVOICE', 'UNREFERENCED_INVOICE']);
  });

  it('runs category-specific rules only for their category', () => {
    const m = measurement({ bulletinId: 'BM-13', approvalDate: '2025-03-25', quantity: money(10), slaPct: money(99) });
    const mv = movement({ bulletinRef: 'BM-13', issueDate: '2025-03-20', total: '1000.00' });
    expect(codes(input({ contract: contract({ categoryCode: 'SUPORTE_TI' }), measurements: [m], movements: [mv] }))).toEqual([
      'INVOICED_BEFORE_FIELD_APPROVAL',
    ]);
    expect(codes(input({ measurements: [m], movements: [mv] }))).toEqual([]);
  });

  it('accepts new categories without changing the engine', () => {
    const custom: AuditRule = {
      code: 'ALWAYS',
      evaluate: (ctx) => [
        {
          findingKey: `ALWAYS:${ctx.input.contract.id}`, ruleCode: 'ALWAYS', severity: 'INFO', subjectType: 'CONTRACT',
          subjectRef: 'x', competenceDate: null, expectedAmount: null, chargedAmount: null, differenceAmount: null,
          reason: 'r', calculation: {}, evidence: {}, contractVersion: {},
        },
      ],
    };
    const pack: CategoryRulePack = { categoryCode: 'NOVA', version: 'nova@v1', sla: new ProportionalSlaPolicy(), extraRules: [custom] };
    const registry = new CategoryRuleRegistry();
    registry.register(pack);
    const outcome = new AuditEngine(registry).run(input({ contract: contract({ categoryCode: 'NOVA' }) }));
    expect(outcome.findings.map((f) => f.ruleCode)).toEqual(['ALWAYS']);
    expect(() => registry.register(pack)).toThrow(/already registered/);
  });

  it('is deterministic: same input, identical output regardless of input order', () => {
    const ms = [measurement({ bulletinId: 'X1', quantity: money(1) }), measurement({ bulletinId: 'X2', quantity: money(1) })];
    const mvs = [
      movement({ bulletinRef: 'X1', quantity: money(2), total: '200.00' }),
      movement({ bulletinRef: 'X2', quantity: money(1), chargedUnitPrice: money(150), total: '150.00' }),
      movement({ bulletinRef: null, total: '5.00' }),
    ];
    const a = engine.run(input({ measurements: ms, movements: mvs }));
    const b = engine.run(input({ measurements: [...ms].reverse(), movements: [...mvs].reverse() }));
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('surfaces pending legal reviews as an informational finding', () => {
    expect(codes(input({ pendingLegalReviews: 2 }))).toEqual(['LEGAL_REVIEW_PENDING']);
  });
});
