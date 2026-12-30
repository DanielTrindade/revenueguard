'use client';

import { useSearchParams } from 'next/navigation';
import { createContext, useContext, useState } from 'react';
import { type Filters, parseFilters, writeFilters } from '@/lib/filters';

const FilterContext = createContext<{ filters: Filters; apply: (next: Filters) => void } | null>(
  null,
);

/**
 * Os filtros valem pelo estado local, e o endereço é o espelho. Durante um envio o Next só entrega
 * o endereço novo quando a resposta chega, e os seletores não podem esperar por ela.
 */
export function FilterProvider({ children }: { children: React.ReactNode }) {
  const params = useSearchParams();
  const address = params.toString();
  const [state, setState] = useState(() => ({ address, filters: parseFilters(params) }));
  // O endereço mudou por fora (link, voltar): vale o que ele diz.
  if (state.address !== address) setState({ address, filters: parseFilters(params) });

  function apply(filters: Filters) {
    setState({ address, filters });
    // Só o endereço muda: nada é pedido de novo ao servidor.
    const query = writeFilters(new URLSearchParams(window.location.search), filters);
    window.history.replaceState(null, '', query ? `?${query}` : window.location.pathname);
  }

  return <FilterContext value={{ filters: state.filters, apply }}>{children}</FilterContext>;
}

/** `null` fora do provedor, como no esqueleto pré-renderizado. */
export const useFilterContext = () => useContext(FilterContext);

export function useFilters() {
  const context = useFilterContext();
  if (!context) throw new Error('Falta o FilterProvider.');
  return context;
}
