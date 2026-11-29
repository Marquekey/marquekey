import { Trans, useLingui } from "@lingui/react/macro";
import { CopyButton } from "./copy-button.tsx";
import { formatDateTime } from "./format.ts";

export interface CreatedActivationLink {
  id: string;
  licenseId: string;
  url: string;
  code: string;
  expiresAt: string;
}

export function CreatedLink({ link }: { link: CreatedActivationLink }) {
  const { t } = useLingui();
  const expiresAt = formatDateTime(link.expiresAt);
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-warning/40 bg-warning/8 p-4">
      <div className="flex items-center gap-2 rounded-md border bg-card py-1 pr-1 pl-3">
        <code translate="no" className="min-w-0 flex-1 break-all font-mono text-xs">
          {link.url}
        </code>
        <CopyButton value={link.url} label={t`Copy link`} />
      </div>
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <Trans>Code:</Trans>
        <span translate="no" className="font-mono font-semibold tracking-widest">
          {link.code}
        </span>
        <CopyButton value={link.code} label={t`Copy code`} />
      </p>
      <p className="text-muted-foreground text-xs">
        <Trans>
          Open the link on the machine, or type the code on the license screen of the product. It works once and until{" "}
          {expiresAt}, and it is shown only now.
        </Trans>
      </p>
    </div>
  );
}
