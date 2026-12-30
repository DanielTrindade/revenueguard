import { CardTitle } from '@/components/ui/card';

/**
 * Total de um cartão de resumo. A fonte encolhe conforme o tamanho do texto e a largura do
 * cabeçalho, para o valor não quebrar no meio dos dígitos.
 */
export function TotalTitle({ children }: { children: string }) {
  return (
    <CardTitle
      className="wrap-anywhere text-[length:min(1.875rem,calc(100cqi/var(--chars)/0.62))] leading-tight tabular-nums"
      style={{ '--chars': children.length } as React.CSSProperties}
    >
      {children}
    </CardTitle>
  );
}
