import { Badge } from '@/components/ui/badge';

/**
 * Selo de alerta. Sem o fundo claro da variante `destructive`, sobre o qual o texto vermelho fica
 * abaixo do contraste mínimo no tema claro. No escuro o fundo da variante se mantém.
 */
export function AlertBadge({ children }: { children: React.ReactNode }) {
  return (
    <Badge variant="destructive" className="border-destructive bg-transparent">
      {children}
    </Badge>
  );
}
