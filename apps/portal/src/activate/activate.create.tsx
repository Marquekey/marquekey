import { Trans } from "@lingui/react/macro";
import type { CreatedActivationLink } from "@marquekey/ui/activation-link.tsx";
import { CreatedLink } from "@marquekey/ui/activation-link.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { useMutation } from "@tanstack/react-query";
import { MonitorSmartphone } from "lucide-react";
import { api } from "../infra/api.ts";
import type { PortalLicense } from "../infra/types.ts";

export function CreateActivationLink({ license }: { license: PortalLicense }) {
  const create = useMutation({
    mutationFn: () => api<CreatedActivationLink>("POST", `/v1/portal/licenses/${license.id}/activation-links`),
  });
  if (!license.canCreateActivationLink) {
    return null;
  }
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-5" aria-labelledby="activation-link-title">
      <h2 id="activation-link-title" className="flex items-center gap-2 font-semibold">
        <MonitorSmartphone aria-hidden="true" className="size-4 text-ring" />
        <Trans>Activate a machine</Trans>
      </h2>
      <p className="text-muted-foreground text-sm">
        <Trans>Create a single use link to activate a machine without typing the license key.</Trans>
      </p>
      {create.data ? (
        <CreatedLink link={create.data} />
      ) : (
        <div>
          <Button variant="outline" size="sm" isLoading={create.isPending} onClick={() => create.mutate()}>
            <Trans>Create activation link</Trans>
          </Button>
        </div>
      )}
      <FormError error={create.error} />
    </section>
  );
}
