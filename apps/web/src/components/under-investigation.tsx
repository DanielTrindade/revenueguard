import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { Amount } from '@/lib/cases';
import { formatMoney } from '@/lib/format';
import { cn } from '@/lib/utils';

/** Um total por moeda: moedas diferentes nunca são somadas. */
export function UnderInvestigation({ amounts }: { amounts: Amount[] }) {
  if (amounts.length === 0) return null;
  return (
    <section
      aria-label="Valor sob investigação"
      className={cn('grid gap-3', amounts.length > 1 && 'sm:grid-cols-2')}
    >
      {amounts.map(({ currency, cents }) => (
        <Card key={currency} className="min-w-0 wrap-anywhere">
          <CardHeader>
            <CardDescription>Valor sob investigação ({currency})</CardDescription>
            <CardTitle className="text-3xl tabular-nums">{formatMoney(cents, currency)}</CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground">
            Casos abertos ou em investigação, contando cada cobrança uma vez.
          </CardContent>
        </Card>
      ))}
    </section>
  );
}
