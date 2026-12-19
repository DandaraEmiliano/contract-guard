import Decimal from 'decimal.js';
import { ContractState, resolveContractState } from '../../../contracts/domain/contract-state';
import { InvoiceMovement } from '../../../contracts/domain/types';
import { ZERO, roundCurrency, toCurrencyString, toPlainString } from '../../../shared/money';
import { AuditContext, AuditRule, FindingDraft, LineAnalysis } from '../types';
import { diff, eventEvidence, lineCalculation, movementEvidence, movementRef, versionSnapshot } from './helpers';

const isInvoice = (l: LineAnalysis) => l.movement.movementType === 'INVOICE';
const inForce = (l: LineAnalysis) => l.state?.status === 'IN_FORCE';

export class UnreferencedMovementRule implements AuditRule {
  readonly code = 'UNREFERENCED_INVOICE';

  evaluate(ctx: AuditContext): FindingDraft[] {
    return ctx.lines
      .filter((l) => l.movement.bulletinRef === null)
      .map((l) => ({
        findingKey: `${this.code}:${l.movement.id}`,
        ruleCode: this.code,
        severity: 'WARNING' as const,
        subjectType: 'INVOICE_MOVEMENT' as const,
        subjectRef: movementRef(l.movement),
        competenceDate: null,
        expectedAmount: null,
        chargedAmount: l.movement.signedAmount,
        differenceAmount: null,
        reason:
          'Lançamento SAP sem boletim de medição de referência. Item, competência, preço e SLA não podem ser validados; ' +
          'o valor já consome saldo e será conciliado quando o boletim for recebido.',
        calculation: { note: 'Sem competência conhecida: nenhuma regra de preço aplicada.', signedAmount: toCurrencyString(l.movement.signedAmount) },
        evidence: { movement: movementEvidence(l.movement) },
        contractVersion: { resolved: false, reason: 'competência desconhecida' },
      }));
  }
}

export class BulletinNotFoundRule implements AuditRule {
  readonly code = 'BULLETIN_NOT_FOUND';

  evaluate(ctx: AuditContext): FindingDraft[] {
    return ctx.lines
      .filter((l) => l.movement.bulletinRef !== null && l.measurement === null)
      .map((l) => ({
        findingKey: `${this.code}:${l.movement.id}`,
        ruleCode: this.code,
        severity: 'WARNING' as const,
        subjectType: 'INVOICE_MOVEMENT' as const,
        subjectRef: movementRef(l.movement),
        competenceDate: null,
        expectedAmount: null,
        chargedAmount: l.movement.signedAmount,
        differenceAmount: null,
        reason: `Lançamento referencia o boletim ${l.movement.bulletinRef}, que não existe na base de medições deste contrato.`,
        calculation: { bulletinRef: l.movement.bulletinRef },
        evidence: { movement: movementEvidence(l.movement) },
        contractVersion: { resolved: false, reason: 'boletim inexistente' },
      }));
  }
}

export class TermValidityRule implements AuditRule {
  readonly code = 'TERM_VALIDITY';

  evaluate(ctx: AuditContext): FindingDraft[] {
    const findings: FindingDraft[] = [];
    for (const l of ctx.lines.filter(isInvoice)) {
      const state = l.state;
      if (!state || !l.measurement) continue;
      if (state.status === 'IN_FORCE') continue;

      const charged = l.movement.sourceTotalAmount;
      const base = {
        subjectType: 'INVOICE_MOVEMENT' as const,
        subjectRef: movementRef(l.movement),
        competenceDate: state.competence,
        expectedAmount: ZERO,
        chargedAmount: charged,
        differenceAmount: charged,
        calculation: {
          ...lineCalculation(l),
          expectedAmount: '0.00',
          note: 'Serviço executado fora de período contratual válido: valor devido é zero.',
        },
        contractVersion: versionSnapshot(state),
      };

      if (state.status === 'SUSPENDED' && state.activeSuspension) {
        const s = state.activeSuspension;
        findings.push({
          ...base,
          findingKey: `EXECUTION_DURING_SUSPENSION:${l.movement.id}`,
          ruleCode: 'EXECUTION_DURING_SUSPENSION',
          severity: 'CRITICAL',
          reason: `Serviço executado em ${state.competence}, dentro da suspensão contratual de ${s.effectiveFrom} a ${s.effectiveTo}.`,
          evidence: { movement: movementEvidence(l.movement), suspension: eventEvidence(s) },
        });
      } else if (state.status === 'TERMINATED') {
        const termination = ctx.input.events.find((e) => e.type === 'EARLY_TERMINATION' && e.effectiveFrom === state.terminationCutoff);
        findings.push({
          ...base,
          findingKey: `EXECUTION_AFTER_TERMINATION:${l.movement.id}`,
          ruleCode: 'EXECUTION_AFTER_TERMINATION',
          severity: 'CRITICAL',
          reason:
            `Serviço executado em ${state.competence}, após a data de corte do encerramento antecipado (${state.terminationCutoff}). ` +
            'Faturamento residual só é aceito para execuções até a data de corte.',
          evidence: { movement: movementEvidence(l.movement), termination: termination ? eventEvidence(termination) : null },
        });
      } else {
        findings.push({
          ...base,
          findingKey: `EXECUTION_OUTSIDE_TERM:${l.movement.id}`,
          ruleCode: 'EXECUTION_OUTSIDE_TERM',
          severity: 'CRITICAL',
          reason: `Serviço executado em ${state.competence}, fora da vigência do contrato (${state.startDate} a ${state.endDate}).`,
          evidence: { movement: movementEvidence(l.movement) },
        });
      }
    }
    return findings;
  }
}

export class UnitPriceRule implements AuditRule {
  readonly code = 'UNIT_PRICE';

  evaluate(ctx: AuditContext): FindingDraft[] {
    const findings: FindingDraft[] = [];
    for (const l of ctx.lines.filter((x) => isInvoice(x) && inForce(x) && x.measurement)) {
      const measurement = l.measurement!;
      if (!l.price) {
        findings.push({
          findingKey: `ITEM_PRICE_NOT_FOUND:${l.movement.id}`,
          ruleCode: 'ITEM_PRICE_NOT_FOUND',
          severity: 'CRITICAL',
          subjectType: 'INVOICE_MOVEMENT',
          subjectRef: movementRef(l.movement),
          competenceDate: measurement.executionDate,
          expectedAmount: null,
          chargedAmount: l.movement.sourceTotalAmount,
          differenceAmount: null,
          reason: `Não há preço vigente na LPU para o item ${measurement.serviceItemCode} em ${measurement.executionDate}.`,
          calculation: lineCalculation(l),
          evidence: { movement: movementEvidence(l.movement) },
          contractVersion: versionSnapshot(l.state),
        });
        continue;
      }
      const applied = l.price.applied;
      const charged = l.movement.chargedUnitPrice;
      if (charged.eq(applied.unitPrice)) continue;

      const expected = l.expectedAmount!;
      const difference = diff(l.movement.sourceTotalAmount, expected);
      const superseded = l.price.superseded;
      const retroactive = superseded !== null && applied.amendmentNumber !== null && charged.eq(superseded.unitPrice);
      const evidence = {
        movement: movementEvidence(l.movement),
        appliedPrice: { sourceSeq: applied.sourceSeq, unitPrice: toPlainString(applied.unitPrice), validFrom: applied.validFrom, amendmentNumber: applied.amendmentNumber },
        supersededPrice: superseded ? { sourceSeq: superseded.sourceSeq, unitPrice: toPlainString(superseded.unitPrice), validFrom: superseded.validFrom } : null,
      };

      if (retroactive) {
        findings.push({
          findingKey: `RETROACTIVE_ADJUSTMENT_PENDING:${l.movement.id}`,
          ruleCode: 'RETROACTIVE_ADJUSTMENT_PENDING',
          severity: 'WARNING',
          subjectType: 'INVOICE_MOVEMENT',
          subjectRef: movementRef(l.movement),
          competenceDate: measurement.executionDate,
          expectedAmount: expected,
          chargedAmount: l.movement.sourceTotalAmount,
          differenceAmount: difference,
          reason:
            `Cobrado o preço anterior ao reajuste (${toPlainString(superseded.unitPrice, 2)}). O aditivo ${applied.amendmentNumber} ` +
            `fixou ${toPlainString(applied.unitPrice, 2)} com efeitos desde ${applied.validFrom}, alcançando esta competência retroativamente.`,
          calculation: lineCalculation(l),
          evidence,
          contractVersion: versionSnapshot(l.state),
        });
      } else {
        findings.push({
          findingKey: `UNIT_PRICE_DIVERGENCE:${l.movement.id}`,
          ruleCode: 'UNIT_PRICE_DIVERGENCE',
          severity: charged.gt(applied.unitPrice) ? 'CRITICAL' : 'WARNING',
          subjectType: 'INVOICE_MOVEMENT',
          subjectRef: movementRef(l.movement),
          competenceDate: measurement.executionDate,
          expectedAmount: expected,
          chargedAmount: l.movement.sourceTotalAmount,
          differenceAmount: difference,
          reason: `Preço unitário cobrado (${toPlainString(charged, 2)}) diferente do preço vigente na competência (${toPlainString(applied.unitPrice, 2)}).`,
          calculation: lineCalculation(l),
          evidence,
          contractVersion: versionSnapshot(l.state),
        });
      }
    }
    return findings;
  }
}

export class InvoiceAmountRule implements AuditRule {
  readonly code = 'INVOICE_AMOUNT';

  evaluate(ctx: AuditContext): FindingDraft[] {
    const findings: FindingDraft[] = [];
    for (const l of ctx.lines.filter((x) => isInvoice(x) && inForce(x))) {
      if (!l.price || !l.expectedAmount || !l.sla) continue;
      if (!l.movement.chargedUnitPrice.eq(l.price.applied.unitPrice)) continue; // covered by UnitPriceRule
      const charged = l.movement.sourceTotalAmount;
      if (charged.eq(l.expectedAmount)) continue;

      const missingDeflator = l.sla.factor.lt(1) && l.undeflatedAmount !== null && charged.eq(l.undeflatedAmount);
      const code = missingDeflator ? 'SLA_DEFLATOR_NOT_APPLIED' : 'AMOUNT_DIVERGENCE';
      findings.push({
        findingKey: `${code}:${l.movement.id}`,
        ruleCode: code,
        severity: charged.gt(l.expectedAmount) ? 'CRITICAL' : 'WARNING',
        subjectType: 'INVOICE_MOVEMENT',
        subjectRef: movementRef(l.movement),
        competenceDate: l.measurement!.executionDate,
        expectedAmount: l.expectedAmount,
        chargedAmount: charged,
        differenceAmount: diff(charged, l.expectedAmount),
        reason: missingDeflator
          ? `SLA atingido de ${l.measurement!.slaPct!.toFixed(2)}% exige deflator (fator ${toPlainString(l.sla.factor, 6)}), mas o valor foi faturado integralmente.`
          : `Valor faturado (${toCurrencyString(charged)}) difere do valor esperado (${toCurrencyString(l.expectedAmount)}).`,
        calculation: lineCalculation(l),
        evidence: { movement: movementEvidence(l.movement) },
        contractVersion: versionSnapshot(l.state),
      });
    }
    return findings;
  }
}

interface BulletinTotals {
  invoicedQty: Decimal;
  reversedQty: Decimal;
  netAmount: Decimal;
  movements: InvoiceMovement[];
}

function totalsByBulletin(lines: LineAnalysis[]): Map<string, BulletinTotals> {
  const totals = new Map<string, BulletinTotals>();
  for (const { movement } of lines) {
    if (!movement.bulletinRef) continue;
    const t = totals.get(movement.bulletinRef) ?? { invoicedQty: ZERO, reversedQty: ZERO, netAmount: ZERO, movements: [] };
    if (movement.movementType === 'INVOICE') t.invoicedQty = t.invoicedQty.plus(movement.quantity);
    else t.reversedQty = t.reversedQty.plus(movement.quantity);
    t.netAmount = t.netAmount.plus(movement.signedAmount);
    t.movements.push(movement);
    totals.set(movement.bulletinRef, t);
  }
  return totals;
}

export class BilledQuantityRule implements AuditRule {
  readonly code = 'BILLED_QUANTITY_EXCEEDS_MEASURED';

  evaluate(ctx: AuditContext): FindingDraft[] {
    const findings: FindingDraft[] = [];
    for (const [bulletin, totals] of totalsByBulletin(ctx.lines)) {
      const measurement = ctx.measurementsByBulletin.get(bulletin);
      if (!measurement) continue;
      const netQty = totals.invoicedQty.minus(totals.reversedQty);
      if (netQty.lte(measurement.quantity)) continue;

      const line = ctx.lines.find((l) => l.movement.bulletinRef === bulletin && l.price && l.sla);
      const expected = line?.price && line.sla
        ? roundCurrency(measurement.quantity.times(line.price.applied.unitPrice).times(line.sla.factor))
        : null;
      findings.push({
        findingKey: `${this.code}:${bulletin}`,
        ruleCode: this.code,
        severity: 'CRITICAL',
        subjectType: 'BULLETIN',
        subjectRef: bulletin,
        competenceDate: measurement.executionDate,
        expectedAmount: expected,
        chargedAmount: totals.netAmount,
        differenceAmount: expected ? diff(totals.netAmount, expected) : null,
        reason:
          `Quantidade líquida faturada (${toPlainString(netQty, 2)}) excede a quantidade medida no boletim (${toPlainString(measurement.quantity, 2)}). ` +
          'Lançamentos idênticos sob o mesmo MIRO foram preservados como movimentos distintos.',
        calculation: {
          formula: 'qtd_liquida = soma(qtd FATURA) - soma(qtd ESTORNO)',
          invoicedQuantity: toPlainString(totals.invoicedQty),
          reversedQuantity: toPlainString(totals.reversedQty),
          netQuantity: toPlainString(netQty),
          measuredQuantity: toPlainString(measurement.quantity),
          expectedAmountForMeasured: expected ? toCurrencyString(expected) : null,
          netBilledAmount: toCurrencyString(totals.netAmount),
        },
        evidence: { movements: totals.movements.map(movementEvidence), bulletin },
        contractVersion: versionSnapshot(line?.state ?? null),
      });
    }
    return findings;
  }
}

export class ReversalConsistencyRule implements AuditRule {
  readonly code = 'REVERSAL_WITHOUT_MATCHING_INVOICE';

  evaluate(ctx: AuditContext): FindingDraft[] {
    const findings: FindingDraft[] = [];
    for (const [bulletin, totals] of totalsByBulletin(ctx.lines)) {
      if (totals.reversedQty.lte(totals.invoicedQty)) continue;
      findings.push({
        findingKey: `${this.code}:${bulletin}`,
        ruleCode: this.code,
        severity: 'WARNING',
        subjectType: 'BULLETIN',
        subjectRef: bulletin,
        competenceDate: ctx.measurementsByBulletin.get(bulletin)?.executionDate ?? null,
        expectedAmount: null,
        chargedAmount: totals.netAmount,
        differenceAmount: null,
        reason: `Estornos (${toPlainString(totals.reversedQty, 2)}) superam a quantidade faturada (${toPlainString(totals.invoicedQty, 2)}) para o boletim ${bulletin}.`,
        calculation: {
          invoicedQuantity: toPlainString(totals.invoicedQty),
          reversedQuantity: toPlainString(totals.reversedQty),
          note: 'Estornos chegam do SAP em valor absoluto e são convertidos para negativo no ledger.',
        },
        evidence: { movements: totals.movements.map(movementEvidence) },
        contractVersion: { resolved: false },
      });
    }
    return findings;
  }
}

/** Deterministic posting order for balance checks. */
export function ledgerOrder(a: InvoiceMovement, b: InvoiceMovement): number {
  return (
    a.issueDate.localeCompare(b.issueDate) ||
    a.miroDocument.localeCompare(b.miroDocument) ||
    a.lineFingerprint.localeCompare(b.lineFingerprint) ||
    a.occurrence - b.occurrence
  );
}

export class CeilingRule implements AuditRule {
  readonly code = 'CEILING_EXCEEDED';

  evaluate(ctx: AuditContext): FindingDraft[] {
    const { contract, events } = ctx.input;
    const ordered = [...ctx.input.movements].sort(ledgerOrder);
    let cumulative = ZERO;
    let maxExcess = ZERO;
    type Breach = { movement: InvoiceMovement; cumulative: Decimal; state: ContractState };
    let crossing: Breach | null = null;
    let peak: Breach | null = null;

    for (const movement of ordered) {
      cumulative = cumulative.plus(movement.signedAmount);
      const state = resolveContractState(contract, events, movement.issueDate);
      const excess = cumulative.minus(state.ceiling);
      if (excess.gt(maxExcess)) {
        maxExcess = excess;
        peak = { movement, cumulative, state };
        crossing ??= peak;
      }
    }
    if (!crossing || !peak || maxExcess.lte(0)) return [];

    return [
      {
        findingKey: `${this.code}:${contract.id}`,
        ruleCode: this.code,
        severity: 'CRITICAL',
        subjectType: 'CONTRACT',
        subjectRef: contract.sourceCode,
        competenceDate: peak.movement.issueDate,
        expectedAmount: peak.state.ceiling,
        chargedAmount: peak.cumulative,
        differenceAmount: maxExcess,
        reason:
          `Consumo acumulado ultrapassou o teto contratual em ${toCurrencyString(maxExcess)}. ` +
          'Prorrogações sem acréscimo de verba estendem o prazo, não o teto.',
        calculation: {
          formula: 'teto = teto_inicial + soma(aditivos financeiros vigentes na data de emissão); consumo = soma(movimentos assinados)',
          initialCeiling: toCurrencyString(contract.initialCeiling),
          amendments: events
            .filter((e) => e.type === 'FINANCIAL_AMENDMENT')
            .map((e) => ({ effectiveFrom: e.effectiveFrom, amount: e.amount ? toCurrencyString(e.amount) : null, origin: e.origin })),
          firstCrossing: {
            movementId: crossing.movement.id,
            issueDate: crossing.movement.issueDate,
            cumulativeAfter: toCurrencyString(crossing.cumulative),
            ceilingAtDate: toCurrencyString(crossing.state.ceiling),
          },
          peakExcess: {
            movementId: peak.movement.id,
            issueDate: peak.movement.issueDate,
            cumulativeAfter: toCurrencyString(peak.cumulative),
            ceilingAtDate: toCurrencyString(peak.state.ceiling),
          },
          finalConsumed: toCurrencyString(cumulative),
          maxExcess: toCurrencyString(maxExcess),
        },
        evidence: { crossingMovement: movementEvidence(crossing.movement), peakMovement: movementEvidence(peak.movement) },
        contractVersion: versionSnapshot(peak.state),
      },
    ];
  }
}

export class PendingLegalReviewRule implements AuditRule {
  readonly code = 'LEGAL_REVIEW_PENDING';

  evaluate(ctx: AuditContext): FindingDraft[] {
    const pending = ctx.input.pendingLegalReviews;
    if (pending === 0) return [];
    return [
      {
        findingKey: `${this.code}:${ctx.input.contract.id}`,
        ruleCode: this.code,
        severity: 'INFO',
        subjectType: 'CONTRACT',
        subjectRef: ctx.input.contract.sourceCode,
        competenceDate: null,
        expectedAmount: null,
        chargedAmount: null,
        differenceAmount: null,
        reason:
          `${pending} extração(ões) jurídica(s) aguardando revisão humana. Eventos propostos pela IA não entram ` +
          'nos cálculos até serem aprovados; o resultado desta auditoria pode mudar após a revisão.',
        calculation: { pendingExtractions: pending },
        evidence: {},
        contractVersion: { resolved: false },
      },
    ];
  }
}

export const GENERAL_RULES: readonly AuditRule[] = [
  new UnreferencedMovementRule(),
  new BulletinNotFoundRule(),
  new TermValidityRule(),
  new UnitPriceRule(),
  new InvoiceAmountRule(),
  new BilledQuantityRule(),
  new ReversalConsistencyRule(),
  new CeilingRule(),
  new PendingLegalReviewRule(),
];
