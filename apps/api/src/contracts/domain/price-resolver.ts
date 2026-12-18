import { LocalDate, isWithin } from '../../shared/dates';
import { PriceEntry } from './types';

export interface PriceResolution {
  applied: PriceEntry;
  /**
   * Price version immediately before `applied` for this item (ignoring valid_to),
   * i.e. what was charged before the adjustment. Used to classify retroactive adjustments.
   */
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
  const history = entries
    .filter((e) => e.serviceItemCode === serviceItemCode && e.validFrom <= competence)
    .sort(precedence);
  const superseded = history[history.indexOf(applied) + 1] ?? null;
  return { applied, superseded, candidates, rule: PRICE_RESOLUTION_RULE };
}
