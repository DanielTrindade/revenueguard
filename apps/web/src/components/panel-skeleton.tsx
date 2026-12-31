import { PanelShell } from '@/components/panel-shell';
import { Skeleton } from '@/components/ui/skeleton';

export function PanelSkeleton({ view }: { view: 'pending' | 'resolved' }) {
  return (
    <PanelShell view={view} filters={false}>
      <div role="status" className="flex flex-col gap-3">
        <span className="sr-only">Carregando exceções…</span>
        <Skeleton className="h-28" />
        <Skeleton className="h-48" />
        <Skeleton className="h-48" />
      </div>
    </PanelShell>
  );
}
