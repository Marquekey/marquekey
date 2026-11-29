import { useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { TabPanel, Tabs } from "@marquekey/ui/tabs.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { Package } from "lucide-react";
import { useId, useState } from "react";
import { useCan } from "../infra/can.ts";
import { CatalogItems, CatalogTransfer, MetadataSchemaCard } from "./products.catalog.tsx";
import { Hosts, PublicKeys } from "./products.keys.tsx";
import { productQuery } from "./products.queries.ts";
import { GoLiveCard, ProductSettings } from "./products.settings.tsx";

export const route = "/products/$id";

export const permission: Permission = "products:manage";

type Tab = "details" | "catalog" | "keys";

export function Page() {
  const { t } = useLingui();
  const { id = "" } = useParams({ strict: false }) as { id?: string };
  const product = useQuery(productQuery(id));
  const canReadSchemas = useCan("metadata_schemas:manage", "read", "mode", id);
  const canReadHosts = useCan("product_hosts:manage", "read", "mode", id);
  const [tab, setTab] = useState<Tab>("details");
  const tabsId = useId();
  if (!product.data) {
    return <LoadingOrError error={product.error} />;
  }
  const item = product.data;
  return (
    <div className="flex flex-col gap-6">
      <title>{item.name}</title>
      <PageHeader
        icon={Package}
        title={item.name}
        description={
          <Link to="/products" className="underline-offset-4 hover:underline">
            {t`All products`}
          </Link>
        }
      />
      <Tabs
        label={t`Product sections`}
        idBase={tabsId}
        value={tab}
        onChange={setTab}
        tabs={[
          { value: "details", label: t`Details` },
          { value: "catalog", label: t`Catalog` },
          { value: "keys", label: t`Keys and hosts` },
        ]}
      />
      <TabPanel idBase={tabsId} value={tab} className="flex flex-col gap-6">
        {tab === "details" && (
          <>
            <ProductSettings key={item.id} product={item} />
            <GoLiveCard product={item} />
          </>
        )}
        {tab === "catalog" && (
          <>
            <CatalogItems productId={item.id} />
            {canReadSchemas && <MetadataSchemaCard productId={item.id} />}
            {canReadSchemas && <CatalogTransfer productId={item.id} slug={item.slug} />}
          </>
        )}
        {tab === "keys" && (
          <>
            <PublicKeys product={item} />
            {canReadHosts && <Hosts productId={item.id} />}
          </>
        )}
      </TabPanel>
    </div>
  );
}
