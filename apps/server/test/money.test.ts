import { expect, test } from 'vitest';
import { toCents } from '../src/domain/money.ts';

test.each([
  ['29.35', 2935],
  [1.1, 110],
  [0.29, 29],
  [150, 15000],
  ['0', 0],
  ['10.500', 1050],
])('converte %s em %i centavos', (value, cents) => {
  expect(toCents(value)).toBe(cents);
});

test.each(['', '1,50', '-1.00', '1.005', 'abc', Number.NaN, '99999999999999999'])(
  'recusa %s em vez de arredondar',
  (value) => {
    expect(() => toCents(value)).toThrow();
  },
);
