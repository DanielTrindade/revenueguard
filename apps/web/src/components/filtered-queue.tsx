'use client';

import { useRef } from 'react';
import { useFilters } from '@/components/filter-state';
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
import { type Filterable, type Filters, filterValues, matches } from '@/lib/filters';
import { PRIORITY_FILTER_LABEL, ruleLabel } from '@/lib/labels';
import { cn } from '@/lib/utils';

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
  className,
}: {
  className?: string;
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
    <Field className={cn('min-w-0', className)}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Select
        items={items}
        value={value ?? ALL}
        onValueChange={(next) => onChange(next && next !== ALL ? next : undefined)}
      >
        <SelectTrigger ref={ref} id={id} className="w-full min-w-0">
          <SelectValue>
            {/* Nome longo termina em reticências; inteiro, aparece na lista aberta. */}
            <span className="min-w-0 truncate">
              {items.find((item) => item.value === (value ?? ALL))?.label}
            </span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem
              key={item.value}
              value={item.value}
              // O item gerado não quebra linha; um nome longo sairia cortado.
              className="*:min-w-0 *:shrink *:whitespace-normal *:wrap-anywhere"
            >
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
  const { filters, apply } = useFilters();
  const first = useRef<HTMLButtonElement>(null);
  const shown = entries.filter((entry) => matches(entry, filters)).length;
  // Um seletor que voltou para "Todas" deixa a chave sem valor.
  const filtering = Object.values(filters).some(Boolean);

  function clear() {
    apply({});
    // O botão some junto com o filtro; o foco não pode se perder com ele.
    first.current?.focus();
  }

  return (
    <section className="flex flex-col gap-3">
      {/* A contagem e o limpar ficam no título: à vista no celular, sem empurrar os seletores. */}
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium text-lg">
          Casos pendentes ({filtering ? `${shown} de ${entries.length}` : entries.length})
        </h2>
        {filtering && (
          <Button variant="outline" size="sm" onClick={clear}>
            Limpar<span className="sr-only"> filtros</span>
          </Button>
        )}
      </div>
      {/* Sempre na árvore de acessibilidade, para o primeiro filtro também ser anunciado. */}
      <p role="status" className="sr-only">
        {filtering && `Mostrando ${shown} de ${entries.length} casos.`}
      </p>
      {/* Com filtro, a frase é trocada, e não somada, para o primeiro cartão não descer. */}
      <p className="text-muted-foreground text-sm">
        {filtering
          ? 'Trate na ordem da numeração, que é a da fila completa. O valor sob investigação considera todos os casos.'
          : 'Trate na ordem da lista: pedidos cancelados primeiro, depois por moeda e, em cada uma, os de maior valor.'}
      </p>
      <fieldset className="grid grid-cols-2 gap-3 sm:grid-cols-3">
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
          className="col-span-2 sm:col-span-1"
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
