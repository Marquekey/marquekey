import type { ApiMessage } from "@marquekey/i18n";
import type { Deps } from "../infra/context.ts";
import { memoizedDiscovery } from "../infra/discovery.ts";
import type { GoLiveCheck, GoLiveContext } from "../infra/go-live.ts";

export interface GoLiveItem {
  id: string;
  owner: string;
  label: string;
  required: boolean;
  done: boolean;
}

function isChecks(value: unknown): value is readonly GoLiveCheck[] {
  return Array.isArray(value) && value.every((item) => typeof item === "object" && item !== null && "id" in item);
}

const goLiveChecks = memoizedDiscovery(".go-live.ts", "goLiveChecks", isChecks, (check) => check.id);

export async function evaluateGoLiveChecks(
  deps: Deps,
  context: GoLiveContext,
  translate: (message: ApiMessage) => string,
): Promise<GoLiveItem[]> {
  const items: GoLiveItem[] = [];
  for (const check of await goLiveChecks()) {
    items.push({
      id: check.id,
      owner: check.owner,
      label: translate(check.label),
      required: await check.required(deps, context),
      done: await check.done(deps, context),
    });
  }
  return items;
}
