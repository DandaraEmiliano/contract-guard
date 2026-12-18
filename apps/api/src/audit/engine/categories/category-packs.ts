import { money } from '../../../shared/money';
import { movementEvidence, movementRef, versionSnapshot } from '../rules/helpers';
import { AuditContext, AuditRule, CategoryRulePack, FindingDraft } from '../types';
import { BandedSlaPolicy, ProportionalSlaPolicy } from './sla-policies';

/**
 * Category-specific rule: IT support contracts require field approval before
 * invoicing. Lives in the category pack, not in the engine core.
 */
export class InvoicedBeforeApprovalRule implements AuditRule {
  readonly code = 'INVOICED_BEFORE_FIELD_APPROVAL';

  evaluate(ctx: AuditContext): FindingDraft[] {
    return ctx.lines
      .filter((l) => l.movement.movementType === 'INVOICE' && l.measurement)
      .filter((l) => l.measurement!.approvalDate === null || l.movement.issueDate < l.measurement!.approvalDate)
      .map((l) => ({
        findingKey: `${this.code}:${l.movement.id}`,
        ruleCode: this.code,
        severity: 'WARNING' as const,
        subjectType: 'INVOICE_MOVEMENT' as const,
        subjectRef: movementRef(l.movement),
        competenceDate: l.measurement!.executionDate,
        expectedAmount: null,
        chargedAmount: l.movement.sourceTotalAmount,
        differenceAmount: null,
        reason:
          `Nota emitida em ${l.movement.issueDate}, antes da aprovação do boletim em campo ` +
          `(${l.measurement!.approvalDate ?? 'não aprovado'}). Exigência da categoria ${ctx.pack.categoryCode}.`,
        calculation: { issueDate: l.movement.issueDate, approvalDate: l.measurement!.approvalDate },
        evidence: { movement: movementEvidence(l.movement) },
        contractVersion: versionSnapshot(l.state),
      }));
  }
}

/** Used for any category without a dedicated pack. */
export const DEFAULT_PACK: CategoryRulePack = {
  categoryCode: '*',
  version: 'default@v1',
  sla: new ProportionalSlaPolicy(money(98)),
  extraRules: [],
};

export const MAINTENANCE_PACK: CategoryRulePack = {
  categoryCode: 'MANUTENCAO_PREDIAL',
  version: 'manutencao-predial@v1',
  sla: new ProportionalSlaPolicy(money(98)),
  extraRules: [],
};

export const CLEANING_PACK: CategoryRulePack = {
  categoryCode: 'LIMPEZA',
  version: 'limpeza@v1',
  sla: new BandedSlaPolicy(
    [
      { minPct: money(98), factor: money(1) },
      { minPct: money(95), factor: money('0.95') },
      { minPct: money(90), factor: money('0.90') },
    ],
    money('0.80'),
  ),
  extraRules: [],
};

export const IT_SUPPORT_PACK: CategoryRulePack = {
  categoryCode: 'SUPORTE_TI',
  version: 'suporte-ti@v1',
  sla: new ProportionalSlaPolicy(money(98), money('0.90')),
  extraRules: [new InvoicedBeforeApprovalRule()],
};

export const BUILT_IN_PACKS: readonly CategoryRulePack[] = [MAINTENANCE_PACK, CLEANING_PACK, IT_SUPPORT_PACK];
