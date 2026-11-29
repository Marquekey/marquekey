import { PoweredBy, type PoweredByLink } from "./powered-by.tsx";

export function SiteFooter({
  text,
  poweredBy,
}: {
  text: string | null | undefined;
  poweredBy: PoweredByLink | null | undefined;
}) {
  return (
    <>
      {text ? <p className="mt-12 whitespace-pre-line border-t pt-6 text-muted-foreground text-sm">{text}</p> : null}
      <PoweredBy link={poweredBy} />
    </>
  );
}
