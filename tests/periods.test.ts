// The label of a chosen Period, which every message about loading it begins with.
import { expect, it } from 'vitest';
import { choiceLabel } from '../src/web/periods.ts';

it('labels a custom Period with its dates, and one that isn’t a real date as it was typed', () => {
  expect(choiceLabel({ kind: 'custom', from: '2025-01-01', to: '2025-12-31' })).toBe('Jan 1, 2025 – Dec 31, 2025');
  expect(choiceLabel({ kind: 'custom', from: '2025-01-01', to: '20260-12-31' })).toBe('Jan 1, 2025 – 20260-12-31');
  expect(choiceLabel({ kind: 'custom', from: '2025-02-31', to: '2025-12-31' })).toBe('2025-02-31 – Dec 31, 2025');
  expect(choiceLabel({ kind: 'custom', from: '', to: '2025-12-31' })).toBe(' – Dec 31, 2025');
});
