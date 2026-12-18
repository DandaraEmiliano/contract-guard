import { addDays, isWithin, parseBrDate, parseIsoDate } from './dates';
import { money, roundCurrency, toCurrencyString } from './money';
import { hashObject } from './hashing';

describe('money', () => {
  it('avoids binary floating point drift', () => {
    expect(money('0.1').plus(money('0.2')).toString()).toBe('0.3');
    expect(toCurrencyString(money('112.5').times(money('80')))).toBe('9000.00');
  });

  it('rounds half-up to 2 decimals only at the end', () => {
    expect(roundCurrency(money('0.005')).toFixed(2)).toBe('0.01');
    expect(roundCurrency(money('2.345')).toFixed(2)).toBe('2.35');
    // 7000 x (90/98) = 6428.5714...: rounding the factor first would drift.
    expect(toCurrencyString(money(7000).times(money(90).div(money(98))))).toBe('6428.57');
  });

  it('rejects non-integer JS numbers as monetary input', () => {
    expect(() => money(0.1)).toThrow(/floating point/);
    expect(money(10).toString()).toBe('10');
  });
});

describe('dates', () => {
  it('parses upstream DD/MM/YYYY into ISO local dates', () => {
    expect(parseBrDate('31/12/2025')).toBe('2025-12-31');
    expect(parseBrDate(' 01/02/2025 ')).toBe('2025-02-01');
  });

  it.each(['31/02/2025', '2025-12-31', '1/2/2025', '00/01/2025', ''])('rejects invalid master date %p', (value) => {
    expect(() => parseBrDate(value)).toThrow(/Invalid date/);
  });

  it('validates ISO dates including leap years', () => {
    expect(parseIsoDate('2024-02-29')).toBe('2024-02-29');
    expect(() => parseIsoDate('2025-02-29')).toThrow();
  });

  it('adds days across month and year boundaries', () => {
    expect(addDays('2025-06-30', 1)).toBe('2025-07-01');
    expect(addDays('2025-12-31', 1)).toBe('2026-01-01');
  });

  it('treats window bounds as inclusive and null end as open', () => {
    expect(isWithin('2025-06-01', '2025-06-01', '2025-07-31')).toBe(true);
    expect(isWithin('2025-07-31', '2025-06-01', '2025-07-31')).toBe(true);
    expect(isWithin('2025-08-01', '2025-06-01', '2025-07-31')).toBe(false);
    expect(isWithin('2099-01-01', '2025-06-01', null)).toBe(true);
  });
});

describe('hashObject', () => {
  it('is independent of key order', () => {
    expect(hashObject({ a: 1, b: { c: 2, d: 3 } })).toBe(hashObject({ b: { d: 3, c: 2 }, a: 1 }));
  });
});
