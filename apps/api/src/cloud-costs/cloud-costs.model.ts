import { z } from "zod";
import assumptionsJson from "./cloud-costs.assumptions.json" with { type: "json" };

const Assumption = z.strictObject({
  value: z.number().nonnegative(),
  unit: z.string().min(1),
  source: z.string().min(1),
});

const CustomDomains = z.record(z.string(), Assumption);

export const CostAssumptions = z.strictObject({
  asOf: z.string(),
  currency: z.string(),
  note: z.string(),
  daysPerMonth: z.number().int().positive(),
  workload: z.strictObject({
    refreshesPerActiveLicensePerDay: Assumption,
    heartbeatsPerActiveLicensePerDay: Assumption,
    newActivationsRatePerDay: Assumption,
  }),
  sizing: z.strictObject({
    targetCpuUtilization: Assumption,
    replicas: Assumption,
    postgresCpuToApiCpuRatio: Assumption,
    memoryGbPerVcpu: Assumption,
    walRetentionDays: Assumption,
    dataRetentionDays: Assumption,
  }),
  prices: z.strictObject({
    computeCentsPerVcpuMonth: Assumption,
    postgresStorageCentsPerGbMonth: Assumption,
    postgresIoCentsPerMillion: Assumption,
    backupStorageCentsPerGbMonth: Assumption,
    egressCentsPerGb: Assumption,
    emailCentsPerThousand: Assumption,
    tlsCentsPerCertificateMonth: Assumption,
  }),
  unmeasured: z.strictObject({
    emailsPerActiveLicensePerMonth: Assumption,
    customDomainsPerPlan: CustomDomains,
  }),
  stripe: z.strictObject({ percentFee: Assumption, fixedCents: Assumption }),
  marginRule: z.strictObject({ minMultiple: Assumption }),
});
export type CostAssumptions = z.infer<typeof CostAssumptions>;

export const ASSUMPTIONS: CostAssumptions = CostAssumptions.parse(assumptionsJson);

const SECONDS_PER_DAY = 86_400;
const BYTES_PER_GB = 1_000_000_000;

export const COST_COMPONENTS = ["compute", "postgres", "egress", "email", "tls"] as const;
type CostComponent = (typeof COST_COMPONENTS)[number];

export const PerThousand = z.strictObject({
  apiCpuSecondsPerDay: z.number().nonnegative(),
  workerCpuSecondsPerDay: z.number().nonnegative(),
  egressBytesPerDay: z.number().nonnegative(),
  ioBlocksPerDay: z.number().nonnegative(),
  walBytesPerDay: z.number().nonnegative(),
  dbBaseBytes: z.number().nonnegative(),
  dbGrowthBytesPerDay: z.number().nonnegative(),
});
export type PerThousand = z.infer<typeof PerThousand>;

export type ComponentCents = Record<CostComponent, number>;

function emptyComponents(): ComponentCents {
  return { compute: 0, postgres: 0, egress: 0, email: 0, tls: 0 };
}

export function totalCents(components: ComponentCents): number {
  return COST_COMPONENTS.reduce((sum, name) => sum + components[name], 0);
}

export function monthlyCostPerThousand(m: PerThousand, a: CostAssumptions = ASSUMPTIONS): ComponentCents {
  const days = a.daysPerMonth;
  const secondsPerMonth = SECONDS_PER_DAY * days;
  const replicas = a.sizing.replicas.value;
  const vcpuMonths =
    ((m.apiCpuSecondsPerDay * (1 + a.sizing.postgresCpuToApiCpuRatio.value) + m.workerCpuSecondsPerDay) * days) /
    (secondsPerMonth * a.sizing.targetCpuUtilization.value);
  const compute = vcpuMonths * replicas * a.prices.computeCentsPerVcpuMonth.value;
  const storedGb = (m.dbBaseBytes + m.dbGrowthBytesPerDay * a.sizing.dataRetentionDays.value) / BYTES_PER_GB;
  const walGb = (m.walBytesPerDay * a.sizing.walRetentionDays.value) / BYTES_PER_GB;
  const ioMillions = (m.ioBlocksPerDay * days) / 1_000_000;
  const postgres =
    storedGb * a.prices.postgresStorageCentsPerGbMonth.value * replicas +
    (storedGb + walGb) * a.prices.backupStorageCentsPerGbMonth.value +
    ioMillions * a.prices.postgresIoCentsPerMillion.value;
  const egress = ((m.egressBytesPerDay * days) / BYTES_PER_GB) * a.prices.egressCentsPerGb.value;
  const emailsPerThousandLicenses = a.unmeasured.emailsPerActiveLicensePerMonth.value * 1000;
  const email = (emailsPerThousandLicenses / 1000) * a.prices.emailCentsPerThousand.value;
  return { compute, postgres, egress, email, tls: 0 };
}

export interface PlanCostInput {
  key: string;
  name: string;
  maxActiveLicenses: number;
  monthlyCents: number | null;
}

export interface PlanMargin {
  key: string;
  name: string;
  maxActiveLicenses: number;
  priceCents: number | null;
  components: ComponentCents;
  stripeFeeCents: number;
  infrastructureCents: number;
  totalCostCents: number;
  multiple: number | null;
  minMultiple: number;
  meetsRule: boolean | null;
}

function multipleOf(price: number | null, cost: number): number | null {
  if (price === null) {
    return null;
  }
  return cost === 0 ? Number.POSITIVE_INFINITY : price / cost;
}

export function planMargin(
  plan: PlanCostInput,
  perThousand: ComponentCents,
  a: CostAssumptions = ASSUMPTIONS,
): PlanMargin {
  const scale = plan.maxActiveLicenses / 1000;
  const components = emptyComponents();
  for (const name of COST_COMPONENTS) {
    components[name] = perThousand[name] * scale;
  }
  const domains = a.unmeasured.customDomainsPerPlan[plan.key]?.value ?? 0;
  components.tls = domains * a.prices.tlsCentsPerCertificateMonth.value;
  const infrastructureCents = totalCents(components);
  const price = plan.monthlyCents;
  const stripeFeeCents = price === null ? 0 : price * a.stripe.percentFee.value + a.stripe.fixedCents.value;
  const totalCostCents = infrastructureCents + stripeFeeCents;
  const minMultiple = a.marginRule.minMultiple.value;
  const multiple = multipleOf(price, totalCostCents);
  return {
    key: plan.key,
    name: plan.name,
    maxActiveLicenses: plan.maxActiveLicenses,
    priceCents: price,
    components,
    stripeFeeCents,
    infrastructureCents,
    totalCostCents,
    multiple,
    minMultiple,
    meetsRule: multiple === null ? null : multiple >= minMultiple,
  };
}

export const ScaleMeasurement = z.strictObject({
  licenses: z.number().int().positive(),
  days: z.number().int().positive(),
  isMeasured: z.boolean(),
  estimatedFrom: z.number().int().positive().nullable(),
  note: z.string().nullable(),
  seconds: z.number().nonnegative(),
  rssPeakMb: z.number().nonnegative().nullable(),
  perThousand: PerThousand,
  operations: z.strictObject({
    refreshes: z.number().int().nonnegative(),
    heartbeats: z.number().int().nonnegative(),
    activations: z.number().int().nonnegative(),
    refreshResponseBytes: z.number().nonnegative(),
    heartbeatResponseBytes: z.number().nonnegative(),
    activationResponseBytes: z.number().nonnegative(),
  }),
});
export type ScaleMeasurement = z.infer<typeof ScaleMeasurement>;

export const CostReport = z.strictObject({
  generatedAt: z.string(),
  assumptionsAsOf: z.string(),
  scales: z.array(ScaleMeasurement),
  referenceLicenses: z.number().int().positive(),
  costPerThousandCents: z.strictObject({
    compute: z.number(),
    postgres: z.number(),
    egress: z.number(),
    email: z.number(),
    tls: z.number(),
  }),
});
export type CostReport = z.infer<typeof CostReport>;
