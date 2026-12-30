import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { Amount } from '@/lib/cases';
import { formatMoney } from '@/lib/format';
import { cn } from '@/lib/utils';

/** Um total por moeda: moedas diferentes nunca são somadas. */
export function Reconciled({ amounts }: { amounts: Amount[] }) {
  if (amounts.length === 0) return null;
  return (
    <section
      aria-label="Valor reconciliado"
      className={cn('grid gap-3', amounts.length > 1 && 'sm:grid-cols-2')}
    >
      {amounts.map(({ currency, cents }) => (
        <Card key={currency} className="min-w-0 wrap-anywhere">
          <CardHeader>
            <CardDescription>Valor reconciliado ({currency})</CardDescription>
            <CardTitle className="text-3xl tabular-nums">{formatMoney(cents, currency)}</CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground">
            Baixas feitas pela correção e confirmadas pela coleta, contando cada cobrança uma vez.
          </CardContent>
        </Card>
      ))}
    </section>
  );
}
