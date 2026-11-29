export function JsonView({ value, label }: { value: unknown; label: string }) {
  const region = { role: "region", "aria-label": label, tabIndex: 0 };
  return (
    <pre
      {...region}
      translate="no"
      className="max-h-96 overflow-auto rounded-lg border bg-muted/50 p-3 font-mono text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}
