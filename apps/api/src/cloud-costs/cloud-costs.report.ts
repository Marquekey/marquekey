import {
  COST_COMPONENTS,
  type CostAssumptions,
  type CostReport,
  monthlyCostPerThousand,
  type PerThousand,
  type PlanCostInput,
  planMargin,
  type ScaleMeasurement,
  totalCents,
} from "./cloud-costs.model.ts";

const METRICS: readonly (keyof PerThousand)[] = [
  "apiCpuSecondsPerDay",
  "workerCpuSecondsPerDay",
  "egressBytesPerDay",
  "ioBlocksPerDay",
  "walBytesPerDay",
  "dbBaseBytes",
  "dbGrowthBytesPerDay",
];

function referenceOf(measured: readonly ScaleMeasurement[]): PerThousand {
  const reference = Object.fromEntries(METRICS.map((metric) => [metric, 0])) as PerThousand;
  for (const scale of measured) {
    for (const metric of METRICS) {
      reference[metric] = Math.max(reference[metric], scale.perThousand[metric]);
    }
  }
  return reference;
}

export function buildReport(
  scales: readonly ScaleMeasurement[],
  estimateAt: readonly number[],
  now: Date,
  assumptions: CostAssumptions,
): CostReport {
  const measured = scales.filter((scale) => scale.isMeasured);
  if (measured.length === 0) {
    throw new Error("a cost report needs at least one measured scale");
  }
  const reference = referenceOf(measured);
  const largest = measured.reduce((a, b) => (b.licenses > a.licenses ? b : a));
  const estimates: ScaleMeasurement[] = estimateAt
    .filter((licenses) => !measured.some((scale) => scale.licenses === licenses))
    .map((licenses) => ({
      licenses,
      days: largest.days,
      isMeasured: false,
      estimatedFrom: largest.licenses,
      note: "not run: linear from the largest measured scale",
      seconds: 0,
      rssPeakMb: null,
      perThousand: reference,
      operations: { ...largest.operations },
    }));
  const costPerThousandCents = monthlyCostPerThousand(reference, assumptions);
  return {
    generatedAt: now.toISOString(),
    assumptionsAsOf: assumptions.asOf,
    scales: [...measured, ...estimates].sort((a, b) => a.licenses - b.licenses),
    referenceLicenses: largest.licenses,
    costPerThousandCents,
  };
}

const usd = (cents: number) => `${(cents / 100).toFixed(2)} USD`;

function row(cells: readonly string[]): string {
  return `| ${cells.join(" | ")} |`;
}

function ruleText(meets: boolean | null): string {
  if (meets === null) {
    return "-";
  }
  return meets ? "meets" : "UNDER THE RULE";
}

export function renderMarkdown(
  report: CostReport,
  plans: readonly PlanCostInput[],
  assumptions: CostAssumptions,
): string {
  const lines: string[] = [];
  lines.push("# Measured cost per 1,000 active licenses");
  lines.push("");
  lines.push(
    `Generated on ${report.generatedAt} with the price assumptions of ${report.assumptionsAsOf}. Reference scale: ${report.referenceLicenses} active licenses (the maximum of each metric across the measured scales).`,
  );
  lines.push("");
  lines.push("## Scales");
  lines.push("");
  lines.push(
    row([
      "Licenses",
      "State",
      "Days",
      "API CPU (s/day per 1,000)",
      "Worker CPU (s/day per 1,000)",
      "Egress (KB/day per 1,000)",
      "Base (MB per 1,000)",
      "Growth (MB/day per 1,000)",
      "Peak RSS (MB)",
      "Duration (s)",
    ]),
  );
  lines.push(row(Array(10).fill("---")));
  for (const scale of report.scales) {
    const m = scale.perThousand;
    lines.push(
      row([
        String(scale.licenses),
        scale.isMeasured ? "measured" : `estimated from ${scale.estimatedFrom}`,
        String(scale.days),
        m.apiCpuSecondsPerDay.toFixed(2),
        m.workerCpuSecondsPerDay.toFixed(3),
        (m.egressBytesPerDay / 1024).toFixed(0),
        (m.dbBaseBytes / 1048576).toFixed(2),
        (m.dbGrowthBytesPerDay / 1048576).toFixed(2),
        scale.rssPeakMb === null ? "-" : scale.rssPeakMb.toFixed(0),
        scale.seconds.toFixed(0),
      ]),
    );
  }
  for (const scale of report.scales.filter((entry) => entry.note !== null)) {
    lines.push("");
    lines.push(`Note on ${scale.licenses}: ${scale.note}.`);
  }
  lines.push("");
  lines.push("## Monthly cost per 1,000 active licenses");
  lines.push("");
  lines.push(row(["Component", "Monthly cost"]));
  lines.push(row(["---", "---"]));
  for (const name of COST_COMPONENTS) {
    lines.push(row([name, usd(report.costPerThousandCents[name])]));
  }
  lines.push(row(["**Total**", `**${usd(totalCents(report.costPerThousandCents))}**`]));
  lines.push("");
  lines.push(
    `## Margin by plan (rule: the price is at least ${assumptions.marginRule.minMultiple.value} times the cost)`,
  );
  lines.push("");
  lines.push(row(["Plan", "License cap", "Price", "Infrastructure", "Stripe fee", "Total cost", "Multiple", "Rule"]));
  lines.push(row(Array(8).fill("---")));
  for (const plan of plans) {
    const margin = planMargin(plan, report.costPerThousandCents, assumptions);
    lines.push(
      row([
        margin.name,
        String(margin.maxActiveLicenses),
        margin.priceCents === null ? "no price" : usd(margin.priceCents),
        usd(margin.infrastructureCents),
        usd(margin.stripeFeeCents),
        usd(margin.totalCostCents),
        margin.multiple === null ? "-" : `${margin.multiple.toFixed(1)}x`,
        ruleText(margin.meetsRule),
      ]),
    );
  }
  lines.push("");
  lines.push("## Assumptions");
  lines.push("");
  lines.push(row(["Assumption", "Value", "Source"]));
  lines.push(row(["---", "---", "---"]));
  const groups: [string, Record<string, { value: number; unit: string; source: string }>][] = [
    ["workload", assumptions.workload],
    ["sizing", assumptions.sizing],
    ["prices", assumptions.prices],
    ["unmeasured", { emailsPerActiveLicensePerMonth: assumptions.unmeasured.emailsPerActiveLicensePerMonth }],
    ["stripe", assumptions.stripe],
    ["marginRule", assumptions.marginRule],
  ];
  for (const [group, entries] of groups) {
    for (const [name, entry] of Object.entries(entries)) {
      lines.push(row([`${group}.${name}`, `${entry.value} ${entry.unit}`, entry.source]));
    }
  }
  lines.push("");
  return lines.join("\n");
}

export function planMargins(report: CostReport, plans: readonly PlanCostInput[], assumptions: CostAssumptions) {
  return plans.map((plan) => planMargin(plan, report.costPerThousandCents, assumptions));
}
