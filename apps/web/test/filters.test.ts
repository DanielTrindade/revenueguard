import { describe, expect, test } from 'vitest';
import {
  type Filterable,
  filterValues,
  matches,
  parseFilters,
  writeFilters,
} from '../src/lib/filters';

const brl: Filterable = { priority: 'high', currency: 'BRL', rule: 'paid_without_settlement' };
const usd: Filterable = { priority: 'critical', currency: 'USD', rule: 'outra' };
const query = (value: string) => new URLSearchParams(value);

describe('endereço', () => {
  test('lê os três filtros', () => {
    expect(parseFilters(query('prioridade=critical&moeda=BRL&regra=outra'))).toEqual({
      priority: 'critical',
      currency: 'BRL',
      rule: 'outra',
    });
  });

  test('ignora valor que não pode existir', () => {
    expect(parseFilters(query('prioridade=baixa&moeda=real&regra='))).toEqual({});
  });

  test('grava, apaga e preserva parâmetros alheios', () => {
    expect(writeFilters(query('x=1&moeda=BRL'), { priority: 'high' })).toBe('x=1&prioridade=high');
    expect(writeFilters(query('moeda=BRL'), {})).toBe('');
  });
});

test('os filtros se combinam', () => {
  expect(matches(brl, {})).toBe(true);
  expect(matches(brl, { currency: 'BRL', priority: 'high' })).toBe(true);
  expect(matches(brl, { currency: 'BRL', priority: 'critical' })).toBe(false);
  expect(matches(usd, { rule: 'paid_without_settlement' })).toBe(false);
});

test('as opções vêm da fila e mantêm a escolhida', () => {
  expect(filterValues([usd, brl, brl], 'currency')).toEqual(['BRL', 'USD']);
  expect(filterValues([brl], 'currency', 'USD')).toEqual(['BRL', 'USD']);
});
