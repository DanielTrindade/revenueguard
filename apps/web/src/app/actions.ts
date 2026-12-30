'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { apiUrl } from '@/lib/cases';
import { type Outcome, parseInput, sendCorrection } from '@/lib/corrections';
import { isFromPanel } from '@/lib/local-request';

export async function submitCorrection(input: unknown): Promise<Outcome> {
  if (!isFromPanel(await headers())) {
    return { kind: 'rejected', message: 'A solicitação não partiu deste painel.' };
  }
  const request = parseInput(input);
  if (!request) return { kind: 'rejected', message: 'Dados da solicitação inválidos.' };

  const outcome = await sendCorrection(apiUrl(), request);
  // Sem resposta, a tela não é redesenhada: o card mantém a consulta com a mesma chave.
  if (outcome.kind !== 'no_response') revalidatePath('/', 'layout');
  return outcome;
}
