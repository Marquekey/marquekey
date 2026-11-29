import { Trans } from "@lingui/react/macro";
import { CopyButton } from "@marquekey/ui/copy-button.tsx";
import { KeyRound } from "lucide-react";
import type { ReactNode } from "react";

export function SecretShownOnce({
  label,
  value,
  description,
}: {
  label: string;
  value: string;
  description?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-warning/40 bg-warning/8 p-4">
      <p className="flex items-center gap-2 font-medium text-sm">
        <KeyRound aria-hidden="true" className="size-4 text-warning" />
        {label}
      </p>
      <div className="flex items-center gap-2 rounded-lg border bg-card py-1 pr-1 pl-3">
        <code translate="no" className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-xs">
          {value}
        </code>
        <CopyButton value={value} />
      </div>
      <p className="text-muted-foreground text-xs">
        {description ?? <Trans>Copy it now. It is shown only once and Marquekey keeps only a hash of it.</Trans>}
      </p>
    </div>
  );
}
