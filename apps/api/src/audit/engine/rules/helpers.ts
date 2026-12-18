import Decimal from 'decimal.js';
import { ContractState } from '../../../contracts/domain/contract-state';
import { InvoiceMovement, LegalEvent } from '../../../contracts/domain/types';
import { toCurrencyString, toPlainString } from '../../../shared/money';
import { LineAnalysis } from '../types';

export function movementRef(m: InvoiceMovement): string {
  return `MIRO ${m.miroDocument} #${m.occurrence} (${m.lineFingerprint.slice(0, 8)})`;
}

export function versionSnapshot(state: ContractState | null): Record<string, unknown> {
  if (!state) return { resolved: false };
  return {
    resolved: true,
    competence: state.competence,
    number: state.version.number,
    label: state.version.label,
    appliedEventIds: state.version.appliedEventIds,
    status: state.status,
    startDate: state.startDate,
    endDate: state.endDate,
    terminationCutoff: state.terminationCutoff,
    ceiling: toCurrencyString(state.ceiling),
  };
}

export function eventEvidence(event: LegalEvent): Record<string, unknown> {
  return {
    eventId: event.id,
    type: event.type,
    origin: event.origin,
    effectiveFrom: event.effectiveFrom,
    effectiveTo: event.effectiveTo,
    sourceRef: event.sourceRef,
    quote: event.evidenceQuote,
  };
}

export function movementEvidence(m: InvoiceMovement): Record<string, unknown> {
  return {
    movementId: m.id,
    miroDocument: m.miroDocument,
    occurrence: m.occurrence,
    movementType: m.movementType,
    bulletinRef: m.bulletinRef,
    issueDate: m.issueDate,
    quantity: toPlainString(m.quantity),
    chargedUnitPrice: toPlainString(m.chargedUnitPrice),
    sourceTotalAmount: toCurrencyString(m.sourceTotalAmount),
    signedAmount: toCurrencyString(m.signedAmount),
  };
}

/** Calculation memory for a priced invoice line; every operand is explicit. */
export function lineCalculation(line: LineAnalysis): Record<string, unknown> {
  const { movement, measurement, price, sla } = line;
  return {
    formula: 'valor_esperado = arred_2casas_half_up(qtd_faturada x preco_unitario_vigente x fator_sla)',
    competence: measurement?.executionDate ?? null,
    serviceItemCode: measurement?.serviceItemCode ?? null,
    billedQuantity: toPlainString(movement.quantity),
    chargedUnitPrice: toPlainString(movement.chargedUnitPrice),
    contractUnitPrice: price ? toPlainString(price.applied.unitPrice) : null,
    priceEntry: price
      ? {
          sourceSeq: price.applied.sourceSeq,
          validFrom: price.applied.validFrom,
          validTo: price.applied.validTo,
          amendmentNumber: price.applied.amendmentNumber,
          resolutionRule: price.rule,
          overlappingCandidates: price.candidates.map((c) => c.sourceSeq),
        }
      : null,
    slaPct: measurement?.slaPct ? measurement.slaPct.toFixed(2) : null,
    slaFactor: sla ? toPlainString(sla.factor, 10) : null,
    slaPolicy: sla?.policy ?? null,
    slaExplanation: sla?.explanation ?? null,
    undeflatedAmount: line.undeflatedAmount ? toCurrencyString(line.undeflatedAmount) : null,
    expectedAmount: line.expectedAmount ? toCurrencyString(line.expectedAmount) : null,
    chargedAmount: toCurrencyString(movement.sourceTotalAmount),
  };
}

export function diff(charged: Decimal, expected: Decimal): Decimal {
  return charged.minus(expected);
}
