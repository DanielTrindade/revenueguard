import { TriangleAlert } from 'lucide-react';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { cn } from '@/lib/utils';

export function PanelMessage({
  title,
  children,
  error = false,
}: {
  title: string;
  children: React.ReactNode;
  /** Falha, para não se confundir com um estado vazio. */
  error?: boolean;
}) {
  return (
    <Empty
      className={cn('flex-none border', error && 'border-destructive border-solid')}
      role={error ? 'alert' : undefined}
    >
      <EmptyHeader>
        {error && (
          <EmptyMedia variant="icon">
            <TriangleAlert aria-hidden className="text-destructive" />
          </EmptyMedia>
        )}
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
