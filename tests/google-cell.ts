// How Google holds what is typed in a cell, for the stand-in and for the tests on the copy.

export interface Value {
  numberValue?: number;
  stringValue?: string;
  boolValue?: boolean;
  formulaValue?: string;
}
export interface TypedCell {
  userEnteredValue?: Value;
  userEnteredFormat?: object;
}

const SHEET_EPOCH = Date.parse('1899-12-30T00:00:00Z');

/** A real date as a serial number, `=…` as a formula; undefined for an empty cell. */
export function cell(value: string | number | boolean | null): TypedCell | undefined {
  if (value === null) return undefined;
  if (typeof value === 'number') return { userEnteredValue: { numberValue: value } };
  if (typeof value === 'boolean') return { userEnteredValue: { boolValue: value } };
  if (value.startsWith('=')) return { userEnteredValue: { formulaValue: value } };
  const time = /^\d{4}-\d\d-\d\d$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN;
  if (!Number.isNaN(time)) return { userEnteredValue: { numberValue: (time - SHEET_EPOCH) / 86_400_000 } };
  return { userEnteredValue: { stringValue: value } };
}
