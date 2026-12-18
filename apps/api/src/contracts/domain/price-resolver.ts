import { LocalDate, isWithin } from '../../shared/dates';
import { PriceEntry } from './types';

export interface PriceResolution {
  applied: PriceEntry;
  /** Entry that would apply if `applied` did not exist (used to classify retroactive adjustments). */
  superseded: PriceEntry | null;
  /** All entries whose validity window contains the competence date, in precedence order. */
  candidates: PriceEntry[];
  rule: string;
}

export const PRICE_RESOLUTION_RULE =
  'valid_from <= competence <= COALESCE(valid_to, +inf); precedence: latest valid_from, then highest amendment_number, then highest source id_seq';

function precedence(a: PriceEntry, b: PriceEntry): number {
  return (
    b.validFrom.localeCompare(a.validFrom) ||
    (b.amendmentNumber ?? -1) - (a.amendmentNumber ?? -1) ||
    b.sourceSeq - a.sourceSeq
  );
}

/**
 * Upstream keeps dt_fim_vigencia NULL on the old row when an adjustment is
 * added, so windows overlap. Resolution is by competence date with a total,
 * deterministic precedence order.
 */
export function resolveUnitPrice(
  entries: readonly PriceEntry[],
  serviceItemCode: string,
  competence: LocalDate,
): PriceResolution | null {
  const candidates = entries
    .filter((e) => e.serviceItemCode === serviceItemCode && isWithin(competence, e.validFrom, e.validTo))
    .sort(precedence);
  const applied = candidates[0];
  if (!applied) return null;
  return { applied, superseded: candidates[1] ?? null, candidates, rule: PRICE_RESOLUTION_RULE };
}
