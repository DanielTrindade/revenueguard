export type EvidenceField = { label: string; value: string };

/** Uma evidência como lista de campos: quebra linha em vez de rolar na horizontal. */
export function Evidence({ source, fields }: { source: string; fields: EvidenceField[] }) {
  return (
    <section className="rounded-lg border p-3">
      <h5 className="mb-2 font-medium">{source}</h5>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 md:grid-cols-4">
        {fields.map(({ label, value }) => (
          <div key={label} className="min-w-0">
            <dt className="text-muted-foreground text-xs">{label}</dt>
            <dd className="wrap-anywhere tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
