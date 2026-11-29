import { Trans } from "@lingui/react/macro";

export function SkipLink({ target = "main" }: { target?: string }) {
  return (
    <a
      href={`#${target}`}
      className="sr-only z-50 rounded-md bg-card px-4 py-2 font-medium text-sm focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:ring-2 focus:ring-ring"
    >
      <Trans>Skip to content</Trans>
    </a>
  );
}
