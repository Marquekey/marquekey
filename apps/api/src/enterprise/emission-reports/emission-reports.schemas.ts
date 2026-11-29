import { z } from "@hono/zod-openapi";
import { EMISSION_REPORT_SOURCES, EMISSION_REPORT_STATUSES } from "@marquekey/db/enterprise/emission-reports";
import { FORMAT_LIMITS } from "@marquekey/format/schemas";
import { PERIOD_PATTERN } from "../../reports/reports.period.ts";

const PERIOD_EXAMPLE = "2025-12";
const URL_MAX = 300;
const PULL_KEY_MAX = 128;

const Count = z.number().int();

const EmissionReportData = z
  .object({
    generatedAt: z.string(),
    licenses: z.object({ active: Count, suspended: Count, createdInPeriod: Count, endedInPeriod: Count }),
    activations: z.object({ active: Count, createdInPeriod: Count }),
    byPlan: z.array(z.object({ plan: z.string(), active: Count, createdInPeriod: Count })),
    maxUsageObserved: z.record(z.string(), Count),
    trials: z.object({ started: Count, converted: Count }),
  })
  .openapi("EmissionReportData");

export const EmissionReport = z
  .object({
    id: z.string(),
    resellerId: z.string(),
    period: z.string(),
    source: z.enum(EMISSION_REPORT_SOURCES),
    status: z.enum(EMISSION_REPORT_STATUSES),
    failureCode: z.string().nullable(),
    issuerKid: z.string(),
    verifiedAt: z.string().nullable(),
    createdAt: z.string(),
    data: EmissionReportData.nullable(),
  })
  .openapi("EmissionReportReceived", { description: "data is null for an invalid report: it is not trusted" });

export const EmissionReportUpload = z
  .strictObject({ bundle: z.string().min(1).max(FORMAT_LIMITS.bundleBytes) })
  .openapi("EmissionReportUpload", { example: { bundle: "<bundle from GET /v1/reports/emission/signed>" } });

export const EmissionReportPull = z
  .strictObject({ period: z.string().regex(PERIOD_PATTERN) })
  .openapi("EmissionReportPull", { example: { period: PERIOD_EXAMPLE } });

export const ReportPullInput = z
  .strictObject({ url: z.string().min(1).max(URL_MAX), apiKey: z.string().min(1).max(PULL_KEY_MAX) })
  .openapi("ReportPullInput", {
    description:
      "The address of the server of the reseller and an API key of that server with the scope resellers:read. The key is write-only, and a new address needs it again.",
    example: { url: "https://licenses.partner.example", apiKey: "mk_test_<key of the reseller server>" },
  });
