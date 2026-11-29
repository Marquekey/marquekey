import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Field, Input } from "@marquekey/ui/form.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { useDebouncedValue } from "@marquekey/ui/search-input.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ScrollText } from "lucide-react";
import { useId, useState } from "react";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useProductScope } from "../infra/product-scope.ts";
import { type EventFilters, eventsQuery, NO_EVENT_FILTERS, settledEventFilters } from "./events.queries.ts";
import { EventsTable } from "./events.table.tsx";

export const route = "/developers/events";

export const permission: Permission = "events:read";

export const nav: NavEntry = { section: "developers", label: msg`Events`, icon: ScrollText };

const FAMILIES = [
  "license.*",
  "activation.*",
  "usage.*",
  "plan.*",
  "customer.*",
  "product.*",
  "catalog.*",
  "webhook.*",
] as const;

export function Page() {
  const { t } = useLingui();
  const productId = useProductScope();
  const [filters, setFilters] = useState<EventFilters>(NO_EVENT_FILTERS);
  const ids = { from: useId(), to: useId(), license: useId() };
  const settledLicenseId = useDebouncedValue(filters.licenseId);
  const isRangeInvalid = filters.from !== "" && filters.to !== "" && filters.from > filters.to;
  const events = useInfiniteQuery({
    ...eventsQuery({ ...settledEventFilters(filters, settledLicenseId), productId }),
    enabled: !isRangeInvalid,
  });
  const items = itemsOf(events.data);
  const set = <K extends keyof EventFilters>(key: K, value: EventFilters[K]) =>
    setFilters((current) => ({ ...current, [key]: value }));
  return (
    <>
      <title>{t`Events`}</title>
      <PageHeader
        icon={ScrollText}
        title={t`Events`}
        description={t`Everything that happens to licenses, activations and your catalog, newest first. Webhooks send the same events.`}
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="w-44">
          <Select aria-label={t`Event family`} value={filters.action} onChange={(e) => set("action", e.target.value)}>
            <option value="">{t`All events`}</option>
            {FAMILIES.map((family) => (
              <option key={family} value={family}>
                {family}
              </option>
            ))}
          </Select>
        </div>
        <Field label={t`License id`} htmlFor={ids.license}>
          <Input
            id={ids.license}
            className="w-48"
            autoComplete="off"
            spellCheck={false}
            value={filters.licenseId}
            onChange={(e) => set("licenseId", e.target.value.trim())}
          />
        </Field>
        <Field label={t`From`} htmlFor={ids.from} error={isRangeInvalid ? t`From must be on or before To.` : undefined}>
          <Input id={ids.from} type="date" value={filters.from} onChange={(e) => set("from", e.target.value)} />
        </Field>
        <Field label={t`To`} htmlFor={ids.to}>
          <Input id={ids.to} type="date" value={filters.to} onChange={(e) => set("to", e.target.value)} />
        </Field>
      </div>
      {!isRangeInvalid && (
        <>
          <EventsTable
            items={items}
            isLoading={events.isPending}
            error={events.error}
            emptyTitle={t`No events`}
            emptyDescription={t`Events show up here as soon as something changes in this mode.`}
          />
          <LoadMore list={events} />
        </>
      )}
    </>
  );
}
