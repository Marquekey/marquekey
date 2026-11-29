import { Trans } from "@lingui/react/macro";
import { type CreatedActivationLink, CreatedLink } from "@marquekey/ui/activation-link.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { useState } from "react";
import { api } from "../infra/api.ts";
import { orderLicenseQuery } from "../infra/queries.ts";
import { readInstance, rememberInstance } from "../infra/return-to.ts";
import type { StoreOrder } from "../infra/types.ts";

type ActivationSource = { orderId: string } | { licenseId: string };

function createPathOf(source: ActivationSource): string {
  return "orderId" in source
    ? `/v1/store/orders/${encodeURIComponent(source.orderId)}/activation-links`
    : `/v1/portal/licenses/${encodeURIComponent(source.licenseId)}/activation-links`;
}

export function ActivateInstance({
  source,
  instance,
  onCreated,
}: {
  source: ActivationSource;
  instance: string | null;
  onCreated?: () => void;
}) {
  const create = useMutation({
    mutationFn: () => api<CreatedActivationLink>("POST", createPathOf(source)),
    onSuccess: () => onCreated?.(),
  });
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-5" aria-labelledby="activate-title">
      <h2 id="activate-title" className="flex items-center gap-2 font-semibold text-base">
        <KeyRound aria-hidden="true" className="size-4" />
        {instance ? <Trans>Activate this instance</Trans> : <Trans>Activate a machine</Trans>}
      </h2>
      <p className="text-muted-foreground text-sm">
        {instance ? (
          <Trans>
            This license is for the instance that sent you here. Create a single use link and open it on that machine,
            or paste the key from your email in it.
          </Trans>
        ) : (
          <Trans>Create a single use link to activate a machine without typing the license key.</Trans>
        )}
      </p>
      {instance && <p className="break-all font-mono text-muted-foreground text-xs">{instance}</p>}
      {create.data ? (
        <CreatedLink link={create.data} />
      ) : (
        <div>
          <Button isLoading={create.isPending} onClick={() => create.mutate()}>
            <Trans>Create activation link</Trans>
          </Button>
        </div>
      )}
      <FormError error={create.error} />
    </section>
  );
}

function activationSourceOf(order: StoreOrder, canCreateActivationLink: boolean): ActivationSource | null {
  if (order.licenseId === null) {
    return null;
  }
  if (order.instance !== null) {
    return { orderId: order.id };
  }
  return canCreateActivationLink ? { licenseId: order.licenseId } : null;
}

export function OrderActivation({ order, slug }: { order: StoreOrder; slug: string }) {
  const [remembered] = useState(() => readInstance(slug));
  const license = useQuery({
    ...orderLicenseQuery(order.licenseId ?? ""),
    enabled: order.licenseId !== null && order.instance === null,
  });
  const source = activationSourceOf(order, license.data?.canCreateActivationLink === true);
  if (source === null) {
    return null;
  }
  return (
    <ActivateInstance
      source={source}
      instance={order.instance ?? remembered}
      onCreated={() => rememberInstance(slug, null)}
    />
  );
}
