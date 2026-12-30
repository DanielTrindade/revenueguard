'use client';

import { useSearchParams } from 'next/navigation';
import { useRef } from 'react';
import { PanelMessage } from '@/components/panel-message';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  type Filterable,
  type Filters,
  filterValues,
  matches,
  parseFilters,
  writeFilters,
} from '@/lib/filters';
import { PRIORITY_FILTER_LABEL, ruleLabel } from '@/lib/labels';

/** Valor da opção "sem filtro"; não coincide com prioridade, moeda ou regra. */
const ALL = 'todos';

type Option = { value: string; label: string };

function FilterSelect({
  id,
  label,
  all,
  options,
  value,
  onChange,
  ref,
}: {
  id: string;
  label: string;
  all: string;
  options: Option[];
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  ref?: React.Ref<HTMLButtonElement>;
}) {
  const items = [{ value: ALL, label: all }, ...options];
  return (
    <Field className="min-w-0">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Select
        items={items}
        value={value ?? ALL}
        onValueChange={(next) => onChange(next && next !== ALL ? next : undefined)}
      >
        <SelectTrigger ref={ref} id={id} className="w-full min-w-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

/**
 * A fila de pendentes com filtros guardados no endereço. O cartão filtrado fica escondido, não
 * desmontado, para o resultado de um envio não se perder.
 */
export function FilteredQueue({
  entries,
}: {
  entries: (Filterable & { id: number; card: React.ReactNode })[];
}) {
  const params = useSearchParams();
  const filters = parseFilters(params);
  const first = useRef<HTMLButtonElement>(null);
  const shown = entries.filter((entry) => matches(entry, filters)).length;
  const filtering = Object.keys(filters).length > 0;

  // Só o endereço muda: nada é pedido de novo ao servidor.
  function apply(next: Filters) {
    const query = writeFilters(params, next);
    window.history.replaceState(null, '', query ? `?${query}` : window.location.pathname);
  }

  function clear() {
    apply({});
    // O botão some junto com o filtro; o foco não pode se perder com ele.
    first.current?.focus();
  }

  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-medium text-lg">Casos pendentes ({entries.length})</h2>
      <p className="text-muted-foreground text-sm">
        Trate na ordem da lista: pedidos cancelados primeiro, depois por moeda e, em cada uma, os de
        maior valor.
      </p>
      <fieldset className="grid gap-3 sm:grid-cols-3">
        <legend className="sr-only">Filtrar casos pendentes</legend>
        <FilterSelect
          ref={first}
          id="filter-priority"
          label="Prioridade"
          all="Todas"
          options={(['critical', 'high'] as const).map((value) => ({
            value,
            label: PRIORITY_FILTER_LABEL[value],
          }))}
          value={filters.priority}
          onChange={(priority) => apply({ ...filters, priority: priority as Filters['priority'] })}
        />
        <FilterSelect
          id="filter-currency"
          label="Moeda"
          all="Todas"
          options={filterValues(entries, 'currency', filters.currency).map((value) => ({
            value,
            label: value,
          }))}
          value={filters.currency}
          onChange={(currency) => apply({ ...filters, currency })}
        />
        <FilterSelect
          id="filter-rule"
          label="Regra"
          all="Todas"
          options={filterValues(entries, 'rule', filters.rule).map((value) => ({
            value,
            label: ruleLabel(value),
          }))}
          value={filters.rule}
          onChange={(rule) => apply({ ...filters, rule })}
        />
      </fieldset>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {/* Sempre no documento, para a contagem ser anunciada quando o filtro muda. */}
        <p role="status" className="text-muted-foreground empty:hidden">
          {filtering &&
            `Mostrando ${shown} de ${entries.length}. A numeração é a da fila completa, e o valor sob investigação considera todos os casos.`}
        </p>
        {filtering && (
          <Button variant="outline" size="sm" onClick={clear}>
            Limpar filtros
          </Button>
        )}
      </div>
      {shown === 0 && (
        <PanelMessage title="Nenhum caso com esses filtros">
          Há {entries.length === 1 ? '1 caso pendente' : `${entries.length} casos pendentes`} fora
          do filtro.
        </PanelMessage>
      )}
      <ol className="flex flex-col gap-3">
        {entries.map((entry) => (
          <li key={entry.id} hidden={!matches(entry, filters)}>
            {entry.card}
          </li>
        ))}
      </ol>
    </section>
  );
}
