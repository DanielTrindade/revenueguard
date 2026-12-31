// Filtros da fila de pendentes: só escondem cartões, sem mudar a ordem nem os totais.

import type { ExceptionCase } from './cases';

export type Filters = { priority?: ExceptionCase['priority']; currency?: string; rule?: string };

export type Filterable = Pick<ExceptionCase, 'priority' | 'currency' | 'rule'>;

const PARAMS = { priority: 'prioridade', currency: 'moeda', rule: 'regra' } as const;

/** Lê os filtros do endereço. Valor que não pode existir é ignorado. */
export function parseFilters(params: URLSearchParams): Filters {
  const priority = params.get(PARAMS.priority);
  const currency = params.get(PARAMS.currency);
  const rule = params.get(PARAMS.rule);
  return {
    ...(priority === 'critical' || priority === 'high' ? { priority } : {}),
    ...(currency && /^[A-Z]{3}$/.test(currency) ? { currency } : {}),
    ...(rule ? { rule } : {}),
  };
}

/** Os parâmetros do endereço com os filtros dados, preservando os que não são de filtro. */
export function writeFilters(params: URLSearchParams, filters: Filters): string {
  const next = new URLSearchParams(params);
  for (const key of Object.keys(PARAMS) as (keyof Filters)[]) {
    const value = filters[key];
    if (value) next.set(PARAMS[key], value);
    else next.delete(PARAMS[key]);
  }
  return next.toString();
}

export function matches(item: Filterable, { priority, currency, rule }: Filters): boolean {
  return (
    (!priority || item.priority === priority) &&
    (!currency || item.currency === currency) &&
    (!rule || item.rule === rule)
  );
}

/**
 * Valores presentes na fila. O valor já escolhido continua na lista mesmo sem caso, para o filtro
 * não ficar invisível quando o último caso dele sai da fila.
 */
export function filterValues(items: Filterable[], key: 'currency' | 'rule', selected?: string) {
  const values = new Set(items.map((item) => item[key]));
  if (selected) values.add(selected);
  return [...values].sort();
}
