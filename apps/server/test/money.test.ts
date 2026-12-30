import { expect, test } from 'vitest';
import { toCents, toCentsRounded } from '../src/domain/money.ts';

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

test.each([
  ['89.9', 8990],
  ['1.005', 101],
  ['1.0049999', 100],
  ['0.995', 100],
  ['7', 700],
])('estimativa %s vira %i centavos, arredondada', (value, cents) => {
  expect(toCentsRounded(value)).toBe(cents);
});

test('recusa a estimativa cujo arredondamento passa do limite seguro', () => {
  expect(toCentsRounded('90071992547409.91')).toBe(Number.MAX_SAFE_INTEGER);
  expect(() => toCentsRounded('90071992547409.915')).toThrow('fora do limite');
});
