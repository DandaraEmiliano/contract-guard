import { contract, event, price } from '../../../test/support/domain-builders';
import { money } from '../../shared/money';
import { resolveContractState } from './contract-state';
import { resolveUnitPrice } from './price-resolver';

describe('resolveUnitPrice', () => {
  const original = price({ sourceSeq: 1, unitPrice: money(100), validFrom: '2025-01-01', validTo: null });
  const adjustment = price({ sourceSeq: 2, unitPrice: money('112.5'), validFrom: '2025-04-01', validTo: null, amendmentNumber: 1 });

  it('resolves overlapping open-ended rows by competence date', () => {
    expect(resolveUnitPrice([original, adjustment], 'ITEM', '2025-03-31')?.applied.unitPrice.toString()).toBe('100');
    const april = resolveUnitPrice([original, adjustment], 'ITEM', '2025-04-01');
    expect(april?.applied.sourceSeq).toBe(2);
    expect(april?.superseded?.sourceSeq).toBe(1);
    expect(april?.candidates.map((c) => c.sourceSeq)).toEqual([2, 1]);
  });

  it('is independent of input order', () => {
    expect(resolveUnitPrice([adjustment, original], 'ITEM', '2025-05-10')?.applied.sourceSeq).toBe(2);
  });

  it('breaks ties on same start date by amendment number, then source sequence', () => {
    const a = price({ sourceSeq: 10, unitPrice: money(1), validFrom: '2025-04-01', amendmentNumber: 1 });
    const b = price({ sourceSeq: 11, unitPrice: money(2), validFrom: '2025-04-01', amendmentNumber: 2 });
    const c = price({ sourceSeq: 12, unitPrice: money(3), validFrom: '2025-04-01', amendmentNumber: 2 });
    expect(resolveUnitPrice([a, b, c], 'ITEM', '2025-04-02')?.applied.sourceSeq).toBe(12);
  });

  it('respects closed windows and other items', () => {
    const closed = price({ sourceSeq: 20, unitPrice: money(45), validFrom: '2025-01-01', validTo: '2025-06-30' });
    expect(resolveUnitPrice([closed], 'ITEM', '2025-07-01')).toBeNull();
    expect(resolveUnitPrice([closed], 'OTHER', '2025-03-01')).toBeNull();
  });
});

describe('resolveContractState', () => {
  const base = contract({ startDate: '2025-01-01', originalEndDate: '2025-06-30', initialCeiling: money('60000') });

  it('extends the term without changing the ceiling', () => {
    const ext = event('TERM_EXTENSION', { effectiveFrom: '2025-07-01', newEndDate: '2025-12-31' });
    const state = resolveContractState(base, [ext], '2025-08-15');
    expect(state.status).toBe('IN_FORCE');
    expect(state.endDate).toBe('2025-12-31');
    expect(state.ceiling.toFixed(2)).toBe('60000.00');
    expect(resolveContractState(base, [], '2025-08-15').status).toBe('EXPIRED');
  });

  it('does not apply future legal events to an earlier competence', () => {
    const ext = event('TERM_EXTENSION', { effectiveFrom: '2025-07-01', newEndDate: '2025-12-31' });
    const term = event('EARLY_TERMINATION', { effectiveFrom: '2025-09-30' });
    const before = resolveContractState(base, [ext, term], '2025-06-01');
    expect(before).toMatchObject({ endDate: '2025-06-30', terminationCutoff: null, version: { number: 1 } });
    expect(resolveContractState(base, [ext, term], '2025-08-01')).toMatchObject({
      endDate: '2025-12-31', terminationCutoff: null, version: { number: 2 },
    });
  });

  it('marks executions inside a suspension window, bounds inclusive', () => {
    const susp = event('SUSPENSION', { effectiveFrom: '2025-03-01', effectiveTo: '2025-03-31' });
    expect(resolveContractState(base, [susp], '2025-03-01').status).toBe('SUSPENDED');
    expect(resolveContractState(base, [susp], '2025-03-31').status).toBe('SUSPENDED');
    expect(resolveContractState(base, [susp], '2025-04-01').status).toBe('IN_FORCE');
  });

  it('accepts executions up to the termination cutoff and rejects after it', () => {
    const term = event('EARLY_TERMINATION', { effectiveFrom: '2025-04-30' });
    expect(resolveContractState(base, [term], '2025-04-30').status).toBe('IN_FORCE');
    const after = resolveContractState(base, [term], '2025-05-01');
    expect(after.status).toBe('TERMINATED');
    expect(after.endDate).toBe('2025-04-30');
  });

  it('termination wins over a later extension', () => {
    const ext = event('TERM_EXTENSION', { effectiveFrom: '2025-07-01', newEndDate: '2025-12-31' });
    const term = event('EARLY_TERMINATION', { effectiveFrom: '2025-09-30' });
    expect(resolveContractState(base, [ext, term], '2025-10-01').status).toBe('TERMINATED');
  });

  it('adds financial amendments only from their effective date', () => {
    const add = event('FINANCIAL_AMENDMENT', { effectiveFrom: '2025-04-01', amount: money('5000.00') });
    expect(resolveContractState(base, [add], '2025-03-31').ceiling.toFixed(2)).toBe('60000.00');
    expect(resolveContractState(base, [add], '2025-04-01').ceiling.toFixed(2)).toBe('65000.00');
  });

  it('numbers the contract version by events effective at the competence', () => {
    const add = event('FINANCIAL_AMENDMENT', { effectiveFrom: '2025-04-01', amount: money(1) });
    const susp = event('SUSPENSION', { effectiveFrom: '2025-05-01', effectiveTo: '2025-05-10' });
    expect(resolveContractState(base, [susp, add], '2025-03-01').version.number).toBe(1);
    expect(resolveContractState(base, [susp, add], '2025-04-15').version.appliedEventIds).toEqual([add.id]);
    expect(resolveContractState(base, [susp, add], '2025-06-01').version.number).toBe(3);
  });

  it('flags executions before the start date', () => {
    expect(resolveContractState(base, [], '2024-12-31').status).toBe('NOT_STARTED');
  });
});

describe('resolveUnitPrice previous version', () => {
  it('finds the pre-adjustment price even when upstream closed its window', () => {
    const closed = price({ sourceSeq: 30, unitPrice: money(95), validFrom: '2024-07-01', validTo: '2025-07-31' });
    const adjusted = price({ sourceSeq: 31, unitPrice: money('99.75'), validFrom: '2025-08-01', amendmentNumber: 1 });
    const result = resolveUnitPrice([closed, adjusted], 'ITEM', '2025-08-12');
    expect(result?.candidates.map((c) => c.sourceSeq)).toEqual([31]);
    expect(result?.superseded?.sourceSeq).toBe(30);
  });
});
