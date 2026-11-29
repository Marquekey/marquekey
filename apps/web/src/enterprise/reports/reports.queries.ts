import { api } from "../../infra/api.ts";
import { downloadFrom, fetchFile } from "../../infra/download.ts";
import { pagedQuery } from "../../infra/paged.ts";
import { pollWhileAny } from "../../infra/poll.ts";

export const reportRunsPoll = pollWhileAny<ReportRun>(
  (run) => run.status === "pending" || run.status === "running",
  5000,
);

export const REPORTS_KEY = ["advanced-reports"] as const;

export const REPORT_KINDS = ["cohorts", "trial_funnel", "churn", "mrr_movements"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export type CohortGroup = "none" | "plan" | "channel" | "reseller";

export interface ReportRun {
  id: string;
  kind: ReportKind;
  months: number;
  productId: string | null;
  groupBy: CohortGroup | null;
  mode: string;
  scheduleId: string | null;
  schedule: string | null;
  recipients: string[];
  status: "pending" | "running" | "ready" | "failed";
  sha256: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface RunRequest {
  months: number;
  groupBy?: CohortGroup;
  schedule?: string;
  recipients?: string[];
}

export const runsQuery = (kind: ReportKind) =>
  pagedQuery<ReportRun>([...REPORTS_KEY, "runs", kind], `/v1/reports/runs?kind=${kind}&limit=20`);

export const schedulesQuery = (kind: ReportKind) =>
  pagedQuery<ReportRun>([...REPORTS_KEY, "schedules", kind], `/v1/reports/schedules?kind=${kind}&limit=20`);

export const requestRun = (kind: ReportKind, input: RunRequest) =>
  api<ReportRun>("POST", `/v1/reports/advanced/${kind}`, input);

export const deleteSchedule = (id: string) => api("DELETE", `/v1/reports/schedules/${id}`);

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  return rows;
}

export interface ReportTable {
  header: string[];
  rows: Record<string, string>[];
}

export async function fetchRunTable(id: string): Promise<ReportTable> {
  const response = await fetchFile(`/v1/reports/runs/${id}/download`);
  const [header = [], ...body] = parseCsv(await response.text());
  return {
    header,
    rows: body.map((cells) => Object.fromEntries(header.map((name, index) => [name, cells[index] ?? ""]))),
  };
}

export function downloadRun(run: ReportRun): Promise<void> {
  return downloadFrom(`/v1/reports/runs/${run.id}/download`, `marquekey-report-${run.kind}-${run.id}.csv`);
}
