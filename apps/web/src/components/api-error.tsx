import { Command } from '@/components/command';
import { PanelMessage } from '@/components/panel-message';

export function ApiError({ result }: { result: { error: string; answered: boolean } }) {
  return (
    <PanelMessage error title="Não foi possível consultar as exceções">
      {result.error} A fila é desconhecida: pode haver pedidos pagos sem baixa.{' '}
      {result.answered ? (
        <>
          Para ver o detalhe do erro, abra <Command>GET /cases</Command> na API
        </>
      ) : (
        <>
          Confira se a API está no ar (<Command>pnpm api</Command>)
        </>
      )}{' '}
      e recarregue a página.
    </PanelMessage>
  );
}
