import { FilterProvider } from '@/components/filter-state';
import { PanelNav, type View } from '@/components/panel-nav';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';

export function PanelShell({
  view,
  filters = true,
  children,
}: {
  view?: View;
  /** `false` no esqueleto: ele é pré-renderizado, quando não há endereço para ler. */
  filters?: boolean;
  children: React.ReactNode;
}) {
  const content = (
    <main className="mx-auto flex min-h-dvh max-w-5xl flex-col gap-6 p-4 sm:p-6">
      <header className="flex flex-col gap-3">
        <h1 className="font-semibold text-2xl tracking-tight">Exceções</h1>
        <PanelNav view={view} />
        <Card size="sm" role="note">
          <CardContent className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">Dados simulados</Badge>
            <span>Pedidos, pagamentos e valores desta tela são fictícios.</span>
          </CardContent>
        </Card>
      </header>
      {children}
    </main>
  );
  return filters ? <FilterProvider>{content}</FilterProvider> : content;
}
