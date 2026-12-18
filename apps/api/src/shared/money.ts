import Decimal from 'decimal.js';

// Isolated clone: global Decimal settings of other libraries cannot change our rounding.
export const Money = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Money = Decimal;

export const ZERO = new Money(0);

export function money(value: string | number | Decimal): Decimal {
  if (typeof value === 'number' && !Number.isInteger(value)) {
    throw new TypeError(`Refusing floating point input for money: ${value}`);
  }
  return new Money(value);
}

export function moneyOrNull(value: string | null | undefined): Decimal | null {
  return value === null || value === undefined ? null : money(value);
}

/** Final monetary rounding: 2 decimals, half-up, applied once per movement total. */
export function roundCurrency(value: Decimal): Decimal {
  return value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

export function toCurrencyString(value: Decimal): string {
  return roundCurrency(value).toFixed(2);
}

export function toPlainString(value: Decimal, decimals = 6): string {
  return value.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toFixed(decimals);
}
