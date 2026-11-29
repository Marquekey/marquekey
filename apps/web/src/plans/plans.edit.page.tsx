import { useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { Layers } from "lucide-react";
import { PlanEditor } from "./plans.editor.tsx";
import { planQuery } from "./plans.queries.ts";

export const route = "/plans/$id";

export const permission: Permission = "plans:manage";

export function Page() {
  const { t } = useLingui();
  const { id = "" } = useParams({ strict: false }) as { id?: string };
  const plan = useQuery(planQuery(id));
  return (
    <div className="max-w-3xl">
      <title>{plan.data?.name ?? t`Plan`}</title>
      {plan.data ? (
        <>
          <PageHeader
            icon={Layers}
            title={plan.data.name}
            description={t`Changes reach existing licenses on their next refresh, without a new key.`}
          />
          <PlanEditor key={plan.data.updatedAt} plan={plan.data} />
        </>
      ) : (
        <LoadingOrError error={plan.error} />
      )}
    </div>
  );
}
