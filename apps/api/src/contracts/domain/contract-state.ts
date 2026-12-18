import Decimal from 'decimal.js';
import { LocalDate, isWithin, minDate } from '../../shared/dates';
import { ZERO } from '../../shared/money';
import { ContractFacts, LegalEvent } from './types';

export type TermStatus = 'NOT_STARTED' | 'IN_FORCE' | 'SUSPENDED' | 'EXPIRED' | 'TERMINATED';

export interface ContractState {
  competence: LocalDate;
  status: TermStatus;
  startDate: LocalDate;
  endDate: LocalDate;
  terminationCutoff: LocalDate | null;
  activeSuspension: LegalEvent | null;
  ceiling: Decimal;
  version: ContractVersion;
}

export interface ContractVersion {
  /** 1 = original instrument; +1 for each legal event already effective at the competence date. */
  number: number;
  appliedEventIds: string[];
  label: string;
}

/** Deterministic order for events: business date first, then knowledge date, then id. */
export function sortEvents(events: readonly LegalEvent[]): LegalEvent[] {
  return [...events].sort(
    (a, b) =>
      a.effectiveFrom.localeCompare(b.effectiveFrom) ||
      a.recordedAt.localeCompare(b.recordedAt) ||
      a.id.localeCompare(b.id),
  );
}

/**
 * Resolves the contractual state applicable to a service executed on `competence`.
 * Pure function: same facts + same events => same state. Only events already
 * approved (master data or human-approved extractions) are ever passed in.
 */
export function resolveContractState(
  contract: ContractFacts,
  events: readonly LegalEvent[],
  competence: LocalDate,
): ContractState {
  const ordered = sortEvents(events);

  // Extensions overwrite each other (latest effective wins), mirroring how the
  // upstream column is overwritten — but here every version is kept as an event.
  let endDate = contract.originalEndDate;
  for (const event of ordered) {
    if (event.type === 'TERM_EXTENSION' && event.newEndDate) endDate = event.newEndDate;
  }

  const terminations = ordered.filter((e) => e.type === 'EARLY_TERMINATION');
  const terminationCutoff = terminations.reduce<LocalDate | null>(
    (acc, e) => (acc === null ? e.effectiveFrom : minDate(acc, e.effectiveFrom)),
    null,
  );
  if (terminationCutoff) endDate = minDate(endDate, terminationCutoff);

  const ceiling = ordered
    .filter((e) => e.type === 'FINANCIAL_AMENDMENT' && e.amount && e.effectiveFrom <= competence)
    .reduce((acc, e) => acc.plus(e.amount ?? ZERO), contract.initialCeiling);

  const activeSuspension =
    ordered.find((e) => e.type === 'SUSPENSION' && isWithin(competence, e.effectiveFrom, e.effectiveTo)) ?? null;

  let status: TermStatus;
  if (competence < contract.startDate) status = 'NOT_STARTED';
  else if (terminationCutoff && competence > terminationCutoff) status = 'TERMINATED';
  else if (competence > endDate) status = 'EXPIRED';
  else if (activeSuspension) status = 'SUSPENDED';
  else status = 'IN_FORCE';

  const applied = ordered.filter((e) => e.effectiveFrom <= competence);
  return {
    competence,
    status,
    startDate: contract.startDate,
    endDate,
    terminationCutoff,
    activeSuspension,
    ceiling,
    version: {
      number: applied.length + 1,
      appliedEventIds: applied.map((e) => e.id),
      label: applied.length === 0 ? 'Instrumento original' : `Original + ${applied.length} evento(s)`,
    },
  };
}
