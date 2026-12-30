'use client';

import Link from 'next/link';
import { useFilterContext } from '@/components/filter-state';
import { buttonVariants } from '@/components/ui/button';
import { writeFilters } from '@/lib/filters';

const VIEWS = [
  { view: 'pending', href: '/', label: 'Pendentes' },
  { view: 'resolved', href: '/resolvidos', label: 'Resolvidos' },
] as const;

export type View = (typeof VIEWS)[number]['view'];

/**
 * Os filtros acompanham a troca de visão. Só o link "Pendentes", clicado já nos pendentes, limpa.
 */
export function PanelNav({ view }: { view?: View }) {
  const context = useFilterContext();
  const query = writeFilters(new URLSearchParams(), context?.filters ?? {});
  return (
    <nav aria-label="Visões" className="flex gap-2">
      {VIEWS.map((item) => {
        const clears = view === 'pending' && item.view === 'pending';
        return (
          <Link
            key={item.view}
            href={query && !clears ? `${item.href}?${query}` : item.href}
            aria-current={view === item.view ? 'page' : undefined}
            className={buttonVariants({ variant: view === item.view ? 'secondary' : 'ghost' })}
            onClick={(event) => {
              // Abrir em outra aba não mexe nesta.
              if (clears && !(event.ctrlKey || event.metaKey || event.shiftKey)) context?.apply({});
            }}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
