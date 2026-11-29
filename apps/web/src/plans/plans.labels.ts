import { useLingui } from "@lingui/react/macro";
import type { Plan } from "./plans.queries.ts";

export function useTermLabels(): Record<Plan["termDefault"], string> {
  const { t } = useLingui();
  return {
    fixed: t`Fixed term`,
    subscription: t`Subscription`,
    perpetual: t`Perpetual`,
    trial: t`Trial`,
  };
}
