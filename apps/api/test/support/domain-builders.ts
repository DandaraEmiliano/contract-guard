import { ContractFacts, InvoiceMovement, LegalEvent, Measurement, PriceEntry } from '../../src/contracts/domain/types';
import { money } from '../../src/shared/money';
import { sha256 } from '../../src/shared/hashing';

let seq = 0;
const nextId = (prefix: string) => `${prefix}-${String(++seq).padStart(4, '0')}`;

export function contract(overrides: Partial<ContractFacts> = {}): ContractFacts {
  return {
    id: 'contract-1',
    sourceCode: 'CT-TEST',
    categoryCode: 'MANUTENCAO_PREDIAL',
    regionalCode: 'SUL',
    startDate: '2025-01-01',
    originalEndDate: '2025-12-31',
    initialCeiling: money('100000.00'),
    ...overrides,
  };
}

export function event(type: LegalEvent['type'], overrides: Partial<LegalEvent> = {}): LegalEvent {
  return {
    id: nextId('evt'),
    type,
    effectiveFrom: '2025-01-01',
    effectiveTo: null,
    newEndDate: null,
    amount: null,
    origin: 'SOURCE_MASTER',
    sourceRef: 'test',
    evidenceQuote: null,
    recordedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

export function price(overrides: Partial<PriceEntry> & Pick<PriceEntry, 'unitPrice'>): PriceEntry {
  const sourceSeq = overrides.sourceSeq ?? ++seq;
  return {
    id: `price-${sourceSeq}`,
    sourceSeq,
    serviceItemCode: 'ITEM',
    validFrom: '2025-01-01',
    validTo: null,
    amendmentNumber: null,
    ...overrides,
  };
}

export function measurement(overrides: Partial<Measurement> = {}): Measurement {
  const bulletinId = overrides.bulletinId ?? nextId('BM');
  return {
    id: `m-${bulletinId}`,
    bulletinId,
    serviceItemCode: 'ITEM',
    executionDate: '2025-03-10',
    approvalDate: '2025-03-12',
    quantity: money(10),
    slaPct: money(99),
    ...overrides,
  };
}

export function movement(overrides: Partial<InvoiceMovement> & { total: string }): InvoiceMovement {
  const { total, ...rest } = overrides;
  const type = rest.movementType ?? 'INVOICE';
  const amount = money(total);
  return {
    id: nextId('mov'),
    miroDocument: '5100000001',
    occurrence: 1,
    lineFingerprint: sha256(nextId('fp')),
    movementType: type,
    bulletinRef: null,
    issueDate: '2025-03-20',
    quantity: money(10),
    chargedUnitPrice: money(100),
    sourceTotalAmount: amount,
    signedAmount: type === 'REVERSAL' ? amount.negated() : amount,
    ...rest,
  };
}
