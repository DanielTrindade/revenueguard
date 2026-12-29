import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { formatElapsed } from '@/lib/format';

export function StaleRunWarning({ finishedAt, now }: { finishedAt: string; now: Date }) {
  return (
    <Card size="sm" role="alert">
      <CardContent className="flex flex-wrap items-center gap-2">
        <Badge variant="destructive">Verificação atrasada</Badge>
        <span>
          A última verificação foi {formatElapsed(finishedAt, now)}. A fila pode estar
          desatualizada; confira se o worker está rodando (pnpm worker).
        </span>
      </CardContent>
    </Card>
  );
}
