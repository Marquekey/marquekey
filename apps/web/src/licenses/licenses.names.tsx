import { useQuery } from "@tanstack/react-query";
import { customerQuery } from "../customers/customers.queries.ts";
import { pagedQuery, useAllItems } from "../infra/paged.ts";
import type { Plan } from "../plans/plans.queries.ts";

export const planNamesQuery = {
  ...pagedQuery<Plan>(["plans", "names"], "/v1/plans?archived=include"),
  staleTime: 30_000,
};

export function useNames() {
  const plans = useAllItems(planNamesQuery).items;
  const planNames = new Map(plans.map((plan) => [plan.id, plan.name]));
  return {
    plan: (id: string) => planNames.get(id) ?? id,
    plans,
  };
}

export function CustomerName({ id }: { id: string }) {
  const customer = useQuery({ ...customerQuery(id), staleTime: 30_000 });
  return customer.data?.name ?? id;
}
