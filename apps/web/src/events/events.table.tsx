import { Trans, useLingui } from "@lingui/react/macro";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { ScrollText } from "lucide-react";
import { JsonView } from "../infra/json-view.tsx";
import type { AppEvent } from "./events.queries.ts";

export function EventsTable({
  items,
  isLoading,
  error,
  emptyTitle,
  emptyDescription,
}: {
  items: AppEvent[];
  isLoading: boolean;
  error: unknown;
  emptyTitle: string;
  emptyDescription: string;
}) {
  const { t } = useLingui();
  return (
    <Table label={t`Events`}>
      <TableHead>
        <tr>
          <Th>
            <Trans>When</Trans>
          </Th>
          <Th>
            <Trans>Event</Trans>
          </Th>
          <Th>
            <Trans>Who</Trans>
          </Th>
          <Th>
            <Trans>Details</Trans>
          </Th>
        </tr>
      </TableHead>
      <tbody>
        <TableState
          columns={4}
          isLoading={isLoading}
          error={error}
          isEmpty={items.length === 0}
          emptyIcon={ScrollText}
          emptyTitle={emptyTitle}
          emptyDescription={emptyDescription}
        />
        {items.map((event) => (
          <TableRow key={event.id} className="align-top">
            <Td className="whitespace-nowrap">{formatDateTime(event.at)}</Td>
            <Td>
              <code translate="no" className="font-mono text-xs">
                {event.action}
              </code>
            </Td>
            <Td className="text-muted-foreground text-xs">
              {event.actorType}
              {event.actorId ? ` ${event.actorId}` : ""}
            </Td>
            <Td>
              {Object.keys(event.data).length > 0 ? (
                <details>
                  <summary className="cursor-pointer text-sm underline-offset-4 hover:underline">
                    <Trans>Show data</Trans>
                  </summary>
                  <div className="mt-2 min-w-64">
                    <JsonView value={event.data} label={t`Event data`} />
                  </div>
                </details>
              ) : (
                <span className="text-muted-foreground">-</span>
              )}
            </Td>
          </TableRow>
        ))}
      </tbody>
    </Table>
  );
}
