import { Trans } from "@lingui/react/macro";
import { FormError } from "./form.tsx";

export function LoadingOrError({ error }: { error: unknown }) {
  if (error) {
    return <FormError error={error} />;
  }
  return (
    <div role="status" className="flex flex-col gap-2">
      <span className="sr-only">
        <Trans>Loading…</Trans>
      </span>
      {["w-2/3", "w-1/2", "w-3/4"].map((width) => (
        <span
          key={width}
          aria-hidden="true"
          className={`block h-3 animate-pulse rounded-sm bg-muted motion-reduce:animate-none ${width}`}
        />
      ))}
    </div>
  );
}
