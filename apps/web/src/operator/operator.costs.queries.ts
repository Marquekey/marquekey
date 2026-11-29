import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";

interface CostComponents {
  compute: number;
  postgres: number;
  egress: number;
  email: number;
  tls: number;
}

export interface PlanMarginRow {
  planKey: string;
  name: string;
  maxActiveLicenses: number;
  priceCents: number | null;
  infrastructureCents: number;
  stripeFeeCents: number;
  totalCostCents: number;
  multiple: number | null;
  meetsRule: boolean | null;
}

export interface CostConsole {
  report: {
    generatedAt: string;
    assumptionsAsOf: string;
    referenceLicenses: number;
    costPerThousandCents: CostComponents;
    totalPerThousandCents: number;
    scales: { licenses: number; isMeasured: boolean; estimatedFrom: number | null }[];
  };
  minMultiple: number;
  plans: PlanMarginRow[];
  real: {
    snapshots: { day: string; component: string; amountCents: number; source: string }[];
    centsPerThousandPerMonth: number | null;
    days: number;
  };
}

export const COST_CONSOLE_KEY = ["operator-costs"] as const;

export const costConsoleQuery = queryOptions({
  queryKey: COST_CONSOLE_KEY,
  queryFn: () => api<CostConsole>("GET", "/v1/cloud/operator/costs"),
});

export const COST_COMPONENT_NAMES = ["postgres", "compute", "egress", "email", "stripe_fees", "tls", "other"] as const;
