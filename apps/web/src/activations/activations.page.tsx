import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Notice } from "@marquekey/ui/form.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Server } from "lucide-react";
import { useState } from "react";
import { eventsQuery, NO_EVENT_FILTERS } from "../events/events.queries.ts";
import { EventsTable } from "../events/events.table.tsx";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf, useAllItems } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useProductScope } from "../infra/product-scope.ts";
import { conflictEventsQuery, conflictsSince, pendingConflicts } from "./activations.model.ts";

export const route = "/activations";

export const permission: Permission = "licenses:operate";

export const nav: NavEntry = { section: "customers", label: msg`Activations`, icon: Server };

export function Page() {
  const { t } = useLingui();
  const productId = useProductScope();
  const events = useInfiniteQuery(eventsQuery({ ...NO_EVENT_FILTERS, productId, action: "activation.*" }));
  const items = itemsOf(events.data);
  const [since] = useState(conflictsSince);
  const raised = useAllItems(conflictEventsQuery(productId, "activation.epoch_conflict", since)).items;
  const takeovers = useAllItems(conflictEventsQuery(productId, "activation.takeover", since)).items;
  const conflicts = pendingConflicts([...raised, ...takeovers]);
  return (
    <>
      <title>{t`Activations`}</title>
      <PageHeader
        icon={Server}
        title={t`Activations`}
        description={t`Instances activating, refreshing and leaving, across all licenses. Open a license to manage its instances.`}
      />
      {conflicts.length > 0 && (
        <div className="mb-4 flex flex-col gap-2">
          <Notice tone="warning">
            <Trans>
              These instances saw a newer copy of themselves, for example after a restore. Review them in their license.
            </Trans>
          </Notice>
          <ul className="flex flex-col divide-y rounded-lg border bg-card text-sm">
            {conflicts.map((conflict) => (
              <li key={conflict.activationId} className="flex flex-wrap items-center gap-3 px-3 py-2">
                <code translate="no" className="font-mono text-xs">
                  {conflict.activationId}
                </code>
                <span className="text-muted-foreground">{formatDateTime(conflict.at)}</span>
                {conflict.licenseId && (
                  <Link to={`/licenses/${conflict.licenseId}`} className="ml-auto underline-offset-4 hover:underline">
                    <Trans>Open license</Trans>
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <EventsTable
        items={items}
        isLoading={events.isPending}
        error={events.error}
        emptyTitle={t`No activations yet`}
        emptyDescription={t`When an app activates a license, it shows up here.`}
      />
      <LoadMore list={events} />
    </>
  );
}
