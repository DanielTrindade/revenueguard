/** Comando de terminal citado no texto, que não pode quebrar entre as partes. */
export function Command({ children }: { children: string }) {
  return <code className="whitespace-nowrap">{children}</code>;
}
