import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Badge } from "@marquekey/ui/badge.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { TabPanel, Tabs } from "@marquekey/ui/tabs.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { KeyRound } from "lucide-react";
import { useId, useState } from "react";
import { LicenseInstances } from "../activations/activations.instances.tsx";
import { LicenseLeases } from "../enterprise/floating/floating.leases.tsx";
import { useAllows } from "../infra/can.ts";
import { planQuery } from "../plans/plans.queries.ts";
import { LicenseActions } from "./licenses.actions.tsx";
import { LicenseCommercial } from "./licenses.commercial.tsx";
import { LicenseDocument } from "./licenses.document.tsx";
import { LicenseEvents } from "./licenses.events.tsx";
import { STATUS_TONE, useReasonLabels, useStatusLabels } from "./licenses.labels.ts";
import { CustomerName, useNames } from "./licenses.names.tsx";
import { LicensePeriods } from "./licenses.periods.tsx";
import { licenseQuery } from "./licenses.queries.ts";
import { LicenseTerms } from "./licenses.terms.tsx";
import { LicenseUsagePanel } from "./licenses.usage.tsx";

export const route = "/licenses/$id";

export const permission: Permission = "licenses:manage";

type Tab = "terms" | "commercial" | "instances" | "leases" | "usage" | "events" | "document";

export function Page() {
  const { t } = useLingui();
  const { id = "" } = useParams({ strict: false }) as { id?: string };
  const license = useQuery(licenseQuery(id));
  const plan = useQuery({ ...planQuery(license.data?.planId ?? ""), enabled: license.data !== undefined });
  const names = useNames();
  const statusLabels = useStatusLabels();
  const reasonLabels = useReasonLabels();
  const [tab, setTab] = useState<Tab>("terms");
  const tabsId = useId();
  const canSeeUsage = useAllows("usage.license", license.data?.productId ?? null);
  if (!license.data) {
    return <LoadingOrError error={license.error} />;
  }
  const item = license.data;
  const title = item.keyPrefix ? `${item.keyPrefix}…` : item.id;
  const isFloating = plan.data?.licensingModel === "floating";
  return (
    <div className="flex flex-col gap-6">
      <title>{title}</title>
      <PageHeader
        icon={KeyRound}
        title={title}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Link to={`/customers/${item.customerId}`} className="underline-offset-4 hover:underline">
              <CustomerName id={item.customerId} />
            </Link>
            <span aria-hidden="true">/</span>
            <span>{names.plan(item.planId)}</span>
            <Badge tone={STATUS_TONE[item.status]} hasGlyph>
              {statusLabels[item.status]}
            </Badge>
            {item.suspensionReason && item.status === "suspended" && (
              <span className="text-xs">{reasonLabels[item.suspensionReason]}</span>
            )}
            {item.overLimit && item.overLimit.length > 0 && (
              <Badge tone="warning" hasGlyph>
                <Trans>Over a limit</Trans>
              </Badge>
            )}
          </span>
        }
        actions={<LicenseActions license={item} />}
      />
      <Tabs
        label={t`License sections`}
        idBase={tabsId}
        value={tab}
        onChange={setTab}
        tabs={[
          { value: "terms", label: t`Terms` },
          { value: "commercial", label: t`Commercial` },
          { value: "instances", label: t`Instances` },
          ...(isFloating ? [{ value: "leases" as const, label: t`Leases` }] : []),
          ...(canSeeUsage ? [{ value: "usage" as const, label: t`Usage` }] : []),
          { value: "events", label: t`Events` },
          { value: "document", label: t`Document` },
        ]}
      />
      <TabPanel idBase={tabsId} value={tab} className="flex flex-col gap-6">
        {tab === "terms" && <LicenseTerms license={item} />}
        {tab === "commercial" && (
          <LicenseCommercial licenseId={item.id} productId={item.productId} resellerId={item.resellerId} />
        )}
        {tab === "instances" && (
          <LicenseInstances
            licenseId={item.id}
            planId={item.planId}
            productId={item.productId}
            resellerId={item.resellerId}
          />
        )}
        {tab === "leases" && isFloating && (
          <LicenseLeases
            licenseId={item.id}
            productId={item.productId}
            resellerId={item.resellerId}
            size={item.effective?.maxActivations ?? plan.data?.maxActivations ?? 0}
          />
        )}
        {tab === "usage" && canSeeUsage && (
          <>
            <LicenseUsagePanel licenseId={item.id} />
            <LicensePeriods licenseId={item.id} productId={item.productId} resellerId={item.resellerId} />
          </>
        )}
        {tab === "events" && <LicenseEvents licenseId={item.id} />}
        {tab === "document" && <LicenseDocument licenseId={item.id} />}
      </TabPanel>
    </div>
  );
}
