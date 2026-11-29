import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { TabPanel, Tabs } from "@marquekey/ui/tabs.tsx";
import { useQuery } from "@tanstack/react-query";
import { Package, Tag } from "lucide-react";
import { useId, useState } from "react";
import { useSubject } from "../infra/can.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useProductScope } from "../infra/product-scope.ts";
import { storeSettingsQuery } from "../sales/sales.queries.ts";
import { AddonsTab } from "./pricing.addons.tsx";
import { BillingTab } from "./pricing.billing.tsx";
import { PresetsTab } from "./pricing.presets.tsx";
import { PricesTab } from "./pricing.prices.tsx";
import { SupportTab } from "./pricing.support.tsx";

export const route = "/sales/pricing";

export const permission: Permission = "store:manage";

export const nav: NavEntry = { section: "sales", label: msg`Pricing`, icon: Tag };

type PricingTab = "billing" | "prices" | "presets" | "addons" | "support";

export function PricingBody({ productId }: { productId: string }) {
  const { t } = useLingui();
  const [tab, setTab] = useState<PricingTab>("presets");
  const tabsId = useId();
  const { isReseller } = useSubject();
  const settings = useQuery(storeSettingsQuery(productId));
  if (!settings.data) {
    return <LoadingOrError error={settings.error} />;
  }
  const currency = settings.data.currency;
  return (
    <div className="flex flex-col gap-4">
      <Tabs
        label={t`Pricing sections`}
        idBase={tabsId}
        value={tab}
        onChange={setTab}
        tabs={
          isReseller
            ? [
                { value: "presets", label: t`Presets` },
                { value: "prices", label: t`Prices` },
              ]
            : [
                { value: "presets", label: t`Presets` },
                { value: "prices", label: t`Prices` },
                { value: "addons", label: t`Add-ons` },
                { value: "support", label: t`Support` },
                { value: "billing", label: t`Models and periods` },
              ]
        }
      />
      <TabPanel idBase={tabsId} value={tab} className="flex flex-col gap-4">
        {tab === "presets" && <PresetsTab productId={productId} />}
        {tab === "prices" && <PricesTab productId={productId} currency={currency} />}
        {tab === "addons" && <AddonsTab productId={productId} currency={currency} />}
        {tab === "support" && <SupportTab productId={productId} currency={currency} />}
        {tab === "billing" && <BillingTab key={settings.data.updatedAt} settings={settings.data} />}
      </TabPanel>
    </div>
  );
}

export function Page() {
  const { t } = useLingui();
  const productId = useProductScope();
  return (
    <>
      <title>{t`Pricing`}</title>
      <PageHeader
        icon={Tag}
        title={t`Pricing`}
        description={t`Prices, presets, add-ons and support levels the store and payment links use.`}
      />
      {productId === null ? (
        <EmptyState
          icon={Package}
          title={t`Choose a product`}
          description={t`Pricing is per product. Pick one in the product selector above.`}
        />
      ) : (
        <PricingBody productId={productId} />
      )}
    </>
  );
}
