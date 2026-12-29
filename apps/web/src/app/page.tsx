import { connection } from 'next/server';
import { ExceptionQueue } from '@/components/exception-queue';
import { PanelShell } from '@/components/panel-shell';
import { loadCases } from '@/lib/cases';

export default async function Home() {
  // Renderiza a cada requisição: o build não congela os dados nem depende da API.
  await connection();
  const result = await loadCases(`http://127.0.0.1:${process.env.API_PORT || 4000}`);
  return (
    <PanelShell>
      <ExceptionQueue result={result} now={new Date()} />
    </PanelShell>
  );
}
