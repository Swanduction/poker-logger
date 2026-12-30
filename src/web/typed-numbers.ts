// Reading the numbers a player types, and writing them back for editing. Each reader gives
// null for nothing typed and NaN for what isn't a number; src/entries judges the rest.
import type { Cents } from '../sheet/index.ts';

/** Digits, perhaps with commas between thousands. A decimal comma ("4,5") is not taken for 45. */
const NUMBER = /^(-?)(\d+|\d{1,3}(?:,\d{3})+)?(?:\.(\d*))?$/;

/** The sign, digits and decimals of a typed number, or null when it isn't one. */
function parts(text: string): { sign: string; whole: string; decimals: string } | null {
  const [, sign = '', whole = '', decimals = ''] = NUMBER.exec(text) ?? [];
  return whole === '' && decimals === '' ? null : { sign, whole: whole.replaceAll(',', ''), decimals };
}

/** `4.5` */
export function readNumber(typed: string): number | null {
  const text = typed.trim();
  if (text === '') return null;
  const number = parts(text);
  return number === null ? NaN : Number(`${number.sign}${number.whole}.${number.decimals}0`);
}

/** `1,250.50` or `$1250.5` in dollars, as cents. Parts of a cent stay, as a fraction. */
export function readMoney(typed: string): Cents | null {
  const text = typed.trim().replace(/^(-?)\$\s*/, '$1');
  if (text === '') return null;
  const money = parts(text);
  if (money === null) return NaN;
  // The decimal point is moved in the text: 1.15 * 100 is not 115.
  const decimals = money.decimals.padEnd(2, '0');
  return Number(`${money.sign}${money.whole}${decimals.slice(0, 2)}.${decimals.slice(2)}0`);
}

/** Cents as they would be typed, without a sign: `150`, `150.50`. */
export const typeMoney = (cents: Cents): string => (Math.abs(cents) / 100).toFixed(cents % 100 === 0 ? 0 : 2);
