// What the player's typing means as hours and money.
import { describe, expect, it } from 'vitest';
import { readMoney, readNumber, typeMoney } from '../src/web/typed-numbers.ts';

describe('Typed numbers', () => {
  it.each([
    ['', null], ['  ', null], ['4.5', 4.5], ['.5', 0.5], ['4.', 4], ['-4', -4], ['1,250.25', 1250.25],
    ['4,5', NaN], ['12,34', NaN], ['.', NaN], ['-', NaN], ['4h', NaN], ['1e3', NaN], ['4.5.1', NaN],
  ])('%j as hours is %d', (typed, hours) => {
    expect(readNumber(typed)).toBe(hours);
  });

  it.each([
    ['', null], ['150', 15000], ['1.15', 115], ['4.35', 435], ['$1,250.5', 125050], ['0', 0], ['12.340', 1234],
    ['-$20', -2000], ['12.345', 1234.5], ['.5', 50], ['1,5', NaN], ['$', null], ['lots', NaN],
  ])('%j as money is %d cents', (typed, cents) => {
    expect(readMoney(typed)).toBe(cents);
  });

  it.each([[15000, '150'], [-15050, '150.50'], [0, '0'], [125005, '1250.05']])('%d cents is typed as %s', (cents, typed) => {
    expect(typeMoney(cents)).toBe(typed);
  });
});
