export interface PoweredByLink {
  label: string;
  url: string;
}

export function PoweredBy({ link }: { link: PoweredByLink | null | undefined }) {
  if (!link) {
    return null;
  }
  return (
    <p className="mt-6 text-center text-muted-foreground text-xs">
      <a href={link.url} target="_blank" rel="noopener" className="underline-offset-4 hover:underline">
        {link.label}
      </a>
    </p>
  );
}
