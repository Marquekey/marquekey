import { useQuery } from "@tanstack/react-query";
import { useIsCloud } from "../infra/session.ts";
import { billingQuery } from "./billing.queries.ts";

export function usePlanFull(limit: "products" | "users"): boolean {
  const isCloud = useIsCloud();
  const billing = useQuery({ ...billingQuery, enabled: isCloud }).data;
  if (!isCloud || !billing?.limits) {
    return false;
  }
  return billing.usage[limit] >= billing.limits[limit];
}
