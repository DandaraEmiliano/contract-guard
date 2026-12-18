import Decimal from 'decimal.js';
import { money } from '../../../shared/money';

export interface SlaFactor {
  factor: Decimal;
  policy: string;
  explanation: string;
}

/**
 * The challenge defines the SLA target (98%) but not the deflator formula.
 * Policies are explicit, versioned and selected per category; the applied
 * policy id is written into every calculation memory.
 */
export interface SlaDeflatorPolicy {
  readonly id: string;
  factorFor(slaPct: Decimal | null): SlaFactor;
}

const ONE = money(1);

/** factor = min(1, sla / target), optionally floored. */
export class ProportionalSlaPolicy implements SlaDeflatorPolicy {
  readonly id: string;

  constructor(
    private readonly target: Decimal = money(98),
    private readonly floor: Decimal | null = null,
  ) {
    this.id = `PROPORTIONAL(target=${target.toFixed(2)}${floor ? `,floor=${floor.toFixed(4)}` : ''})@v1`;
  }

  factorFor(slaPct: Decimal | null): SlaFactor {
    if (slaPct === null) {
      return { factor: ONE, policy: this.id, explanation: 'Medição sem SLA informado: sem deflator.' };
    }
    if (slaPct.gte(this.target)) {
      return { factor: ONE, policy: this.id, explanation: `SLA ${slaPct.toFixed(2)}% >= meta ${this.target.toFixed(2)}%.` };
    }
    let factor = slaPct.div(this.target);
    let note = `fator = ${slaPct.toFixed(2)} / ${this.target.toFixed(2)}`;
    if (this.floor && factor.lt(this.floor)) {
      factor = this.floor;
      note += `, limitado ao piso ${this.floor.toFixed(4)}`;
    }
    return { factor, policy: this.id, explanation: `${note}.` };
  }
}

export interface SlaBand {
  /** Inclusive lower bound of SLA % for this band. */
  minPct: Decimal;
  factor: Decimal;
}

/** Discrete bands, evaluated from highest to lowest threshold. */
export class BandedSlaPolicy implements SlaDeflatorPolicy {
  readonly id: string;
  private readonly bands: SlaBand[];

  constructor(bands: SlaBand[], private readonly fallbackFactor: Decimal) {
    this.bands = [...bands].sort((a, b) => b.minPct.cmp(a.minPct));
    this.id = `BANDED(${this.bands.map((b) => `>=${b.minPct.toFixed(0)}:${b.factor.toFixed(2)}`).join(';')};else:${fallbackFactor.toFixed(2)})@v1`;
  }

  factorFor(slaPct: Decimal | null): SlaFactor {
    if (slaPct === null) {
      return { factor: ONE, policy: this.id, explanation: 'Medição sem SLA informado: sem deflator.' };
    }
    const band = this.bands.find((b) => slaPct.gte(b.minPct));
    const factor = band ? band.factor : this.fallbackFactor;
    const range = band ? `faixa >= ${band.minPct.toFixed(2)}%` : 'abaixo da menor faixa';
    return { factor, policy: this.id, explanation: `SLA ${slaPct.toFixed(2)}% na ${range}: fator ${factor.toFixed(2)}.` };
  }
}
