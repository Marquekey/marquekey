import { Trans, useLingui } from "@lingui/react/macro";
import { Button, buttonVariants } from "@marquekey/ui/button.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { useSingleFlight } from "@marquekey/ui/single-flight.ts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { api } from "../infra/api.ts";
import { leaveTo } from "../infra/mode.ts";
import { meQuery } from "../infra/queries.ts";
import { rememberReturn } from "../infra/return-to.ts";
import type { Billing, CatalogPlan, ProviderOption, StoreCatalog } from "../infra/types.ts";

export function providerOptionFor(plan: CatalogPlan, billing: Billing): ProviderOption | null {
  const options = plan.providerOptions;
  if (billing === "perpetual") {
    return options.find((option) => option.perpetual) ?? null;
  }
  return (
    options.find((option) => !option.perpetual && option.interval === billing) ??
    options.find((option) => !option.perpetual && option.interval === null) ??
    null
  );
}

function bindingOf() {
  const search = new URLSearchParams(window.location.search);
  return { license: search.get("license"), instance: search.get("instance") };
}

export function ProviderBuy({
  catalog,
  plan,
  option,
}: {
  catalog: StoreCatalog;
  plan: CatalogPlan;
  option: ProviderOption;
}) {
  const { t } = useLingui();
  const me = useQuery(meQuery);
  const binding = bindingOf();
  const isBound = binding.license !== null || binding.instance !== null;
  const buy = useMutation({
    mutationFn: () => {
      const { license, instance } = bindingOf();
      return api<{ url: string }>("POST", `/v1/store/${encodeURIComponent(catalog.product.slug)}/provider-checkout`, {
        mappingId: option.mappingId,
        ...(license ? { targetLicenseId: license } : {}),
        ...(instance ? { instance } : {}),
      });
    },
    onSuccess: (checkout) => leaveTo(checkout.url),
  });
  const once = useSingleFlight();
  if (isBound && me.isFetched && !me.data) {
    return (
      <Link
        to="/sign-in"
        onClick={() => rememberReturn(`${window.location.pathname}${window.location.search}`)}
        className={buttonVariants({ size: "lg" })}
      >
        <Trans>Sign in to continue</Trans>
      </Link>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <Button
        size="lg"
        isLoading={buy.isPending}
        aria-label={t`Buy ${plan.name}`}
        onClick={() => once(() => buy.mutateAsync())}
      >
        <Trans>Buy</Trans>
      </Button>
      <FormError error={buy.error} />
    </div>
  );
}
