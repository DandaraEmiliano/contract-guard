import { resolveContractState } from '../../contracts/domain/contract-state';
import { resolveUnitPrice } from '../../contracts/domain/price-resolver';
import { Measurement } from '../../contracts/domain/types';
import { roundCurrency } from '../../shared/money';
import { CategoryRuleRegistry } from './categories/category-registry';
import { GENERAL_RULES } from './rules/general-rules';
import { AuditContext, AuditInput, AuditRule, FindingDraft, LineAnalysis } from './types';

export const RULESET_VERSION = '2026.12-r1';

export interface AuditOutcome {
  rulesetVersion: string;
  categoryPackVersion: string;
  findings: FindingDraft[];
}

/**
 * Pure, deterministic audit: no I/O, no clock, no AI. Same input => same
 * findings (byte-identical calculation memory), which is what makes
 * reprocessing idempotent and results defensible.
 */
export class AuditEngine {
  constructor(
    private readonly registry: CategoryRuleRegistry = new CategoryRuleRegistry(),
    private readonly generalRules: readonly AuditRule[] = GENERAL_RULES,
  ) {}

  run(input: AuditInput): AuditOutcome {
    const pack = this.registry.resolve(input.contract.categoryCode);
    const measurementsByBulletin = new Map<string, Measurement>(input.measurements.map((m) => [m.bulletinId, m]));
    const lines = input.movements.map((movement): LineAnalysis => {
      const measurement = movement.bulletinRef ? (measurementsByBulletin.get(movement.bulletinRef) ?? null) : null;
      if (!measurement) {
        return { movement, measurement: null, state: null, price: null, sla: null, expectedAmount: null, undeflatedAmount: null };
      }
      const competence = measurement.executionDate;
      const state = resolveContractState(input.contract, input.events, competence);
      const price = resolveUnitPrice(input.prices, measurement.serviceItemCode, competence);
      const sla = pack.sla.factorFor(measurement.slaPct);
      const gross = price ? movement.quantity.times(price.applied.unitPrice) : null;
      return {
        movement,
        measurement,
        state,
        price,
        sla,
        undeflatedAmount: gross ? roundCurrency(gross) : null,
        expectedAmount: gross ? roundCurrency(gross.times(sla.factor)) : null,
      };
    });

    const ctx: AuditContext = { input, pack, lines, measurementsByBulletin };
    const findings = [...this.generalRules, ...pack.extraRules].flatMap((rule) => rule.evaluate(ctx));

    const keys = new Set<string>();
    for (const f of findings) {
      if (keys.has(f.findingKey)) throw new Error(`Duplicate finding key produced: ${f.findingKey}`);
      keys.add(f.findingKey);
      f.calculation = { ...f.calculation, rulesetVersion: RULESET_VERSION, categoryPack: pack.version };
    }
    findings.sort((a, b) => a.findingKey.localeCompare(b.findingKey));
    return { rulesetVersion: RULESET_VERSION, categoryPackVersion: pack.version, findings };
  }
}
