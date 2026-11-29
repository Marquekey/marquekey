import { useLingui } from "@lingui/react/macro";
import { useInfiniteQuery } from "@tanstack/react-query";
import { eventsQuery, NO_EVENT_FILTERS } from "../events/events.queries.ts";
import { EventsTable } from "../events/events.table.tsx";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";

export function LicenseEvents({ licenseId }: { licenseId: string }) {
  const { t } = useLingui();
  const events = useInfiniteQuery(eventsQuery({ ...NO_EVENT_FILTERS, licenseId }));
  return (
    <>
      <EventsTable
        items={itemsOf(events.data)}
        isLoading={events.isPending}
        error={events.error}
        emptyTitle={t`No events for this license`}
        emptyDescription={t`Changes, activations and usage alerts show up here.`}
      />
      <LoadMore list={events} />
    </>
  );
}
