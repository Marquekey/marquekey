import { NOTICE_GROUPS, NOTICE_SEVERITIES } from "@marquekey/platform/entries";
import { z } from "zod";
import type { InboxFilters } from "./notifications.queries.ts";

const InboxSearchSchema = z.object({
  unread: z
    .union([z.boolean(), z.enum(["true", "false"]).transform((value) => value === "true")])
    .transform((value) => value || undefined)
    .optional()
    .catch(undefined),
  severity: z.enum(NOTICE_SEVERITIES).optional().catch(undefined),
  group: z.enum(NOTICE_GROUPS).optional().catch(undefined),
});

export interface InboxSearch {
  unread?: true;
  severity?: InboxFilters["severity"];
  group?: InboxFilters["group"];
}

export function validateInboxSearch(raw: Record<string, unknown>): InboxSearch {
  const parsed = InboxSearchSchema.parse(raw);
  return {
    ...(parsed.unread ? { unread: true } : {}),
    ...(parsed.severity ? { severity: parsed.severity } : {}),
    ...(parsed.group ? { group: parsed.group } : {}),
  };
}

export function filtersOf(search: InboxSearch): InboxFilters {
  return { isUnreadOnly: search.unread ?? false, severity: search.severity ?? "", group: search.group ?? "" };
}

export function searchOf(filters: InboxFilters): InboxSearch {
  return validateInboxSearch({
    unread: filters.isUnreadOnly,
    severity: filters.severity || undefined,
    group: filters.group || undefined,
  });
}
