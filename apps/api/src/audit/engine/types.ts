import Decimal from 'decimal.js';
import { ContractState } from '../../contracts/domain/contract-state';
import { PriceResolution } from '../../contracts/domain/price-resolver';
import { ContractFacts, InvoiceMovement, LegalEvent, Measurement, PriceEntry } from '../../contracts/domain/types';
import { LocalDate } from '../../shared/dates';
import { SlaDeflatorPolicy, SlaFactor } from './categories/sla-policies';

export type Severity = 'INFO' | 'WARNING' | 'CRITICAL';
export type SubjectType = 'INVOICE_MOVEMENT' | 'BULLETIN' | 'CONTRACT';

export interface AuditInput {
  contract: ContractFacts;
  events: LegalEvent[];
  prices: PriceEntry[];
  measurements: Measurement[];
  movements: InvoiceMovement[];
  pendingLegalReviews: number;
}

export interface LineAnalysis {
  movement: InvoiceMovement;
  measurement: Measurement | null;
  state: ContractState | null;
  price: PriceResolution | null;
  sla: SlaFactor | null;
  /** round(qty x unit price x SLA factor), null when not computable. */
  expectedAmount: Decimal | null;
  /** round(qty x unit price), used to detect a missing deflator. */
  undeflatedAmount: Decimal | null;
}

export interface AuditContext {
  input: AuditInput;
  pack: CategoryRulePack;
  lines: LineAnalysis[];
  measurementsByBulletin: Map<string, Measurement>;
}

export interface FindingDraft {
  findingKey: string;
  ruleCode: string;
  severity: Severity;
  subjectType: SubjectType;
  subjectRef: string;
  competenceDate: LocalDate | null;
  expectedAmount: Decimal | null;
  chargedAmount: Decimal | null;
  differenceAmount: Decimal | null;
  reason: string;
  calculation: Record<string, unknown>;
  evidence: Record<string, unknown>;
  contractVersion: Record<string, unknown>;
}

export interface AuditRule {
  readonly code: string;
  evaluate(ctx: AuditContext): FindingDraft[];
}

/**
 * Everything that varies by contract category. The engine core never checks
 * category codes; a new category is a new pack registered in the registry.
 */
export interface CategoryRulePack {
  readonly categoryCode: string;
  readonly version: string;
  readonly sla: SlaDeflatorPolicy;
  readonly extraRules: readonly AuditRule[];
}
