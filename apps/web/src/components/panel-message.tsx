import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';

export function PanelMessage({
  title,
  children,
  ...props
}: { title: string; children: React.ReactNode } & Pick<React.ComponentProps<'div'>, 'role'>) {
  return (
    <Empty className="flex-none border" {...props}>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
