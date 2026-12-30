import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { buttonVariants } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

const VIEWS = [
  { view: 'pending', href: '/', label: 'Pendentes' },
  { view: 'resolved', href: '/resolvidos', label: 'Resolvidos' },
] as const;

export function PanelShell({
  view,
  children,
}: {
  view?: (typeof VIEWS)[number]['view'];
  children: React.ReactNode;
}) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-5xl flex-col gap-6 p-4 sm:p-6">
      <header className="flex flex-col gap-3">
        <h1 className="font-semibold text-2xl tracking-tight">Exceções</h1>
        <nav aria-label="Visões" className="flex gap-2">
          {VIEWS.map((item) => (
            <Link
              key={item.view}
              href={item.href}
              aria-current={view === item.view ? 'page' : undefined}
              className={buttonVariants({ variant: view === item.view ? 'secondary' : 'ghost' })}
            >
              {item.label}
            </Link>
          ))}
        </nav>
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
}
