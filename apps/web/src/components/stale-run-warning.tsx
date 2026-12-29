import { AlertBadge } from '@/components/alert-badge';
import { Command } from '@/components/command';
import { Card, CardContent } from '@/components/ui/card';
import { formatElapsed } from '@/lib/format';

export function StaleRunWarning({ finishedAt, now }: { finishedAt: string; now: Date }) {
  return (
    <Card size="sm" role="alert">
      <CardContent className="flex flex-wrap items-center gap-2">
        <AlertBadge>Verificação atrasada</AlertBadge>
        <span>
          A última verificação foi {formatElapsed(finishedAt, now)}. A fila pode estar
          desatualizada; confira se o worker está rodando (<Command>pnpm worker</Command>).
        </span>
      </CardContent>
    </Card>
  );
}
