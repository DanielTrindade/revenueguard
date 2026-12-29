import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';

export default function Home() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-5xl flex-col gap-8 p-6">
      <h1 className="font-semibold text-2xl tracking-tight">Exceções</h1>
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>Nenhuma fonte conectada</EmptyTitle>
          <EmptyDescription>
            As divergências entre pedidos, pagamentos e anúncios aparecerão aqui.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    </main>
  );
}
