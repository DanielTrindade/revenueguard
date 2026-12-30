import { connection } from 'next/server';
import { ExceptionQueue } from '@/components/exception-queue';
import { PanelShell } from '@/components/panel-shell';
import { apiUrl, loadCases } from '@/lib/cases';

export default async function Home() {
  // Renderiza a cada requisição: o build não congela os dados nem depende da API.
  await connection();
  const result = await loadCases(apiUrl());
  return (
    <PanelShell view="pending">
      <ExceptionQueue result={result} now={new Date()} />
    </PanelShell>
  );
}
