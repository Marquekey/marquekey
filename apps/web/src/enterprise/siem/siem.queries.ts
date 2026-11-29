import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { pagedQuery } from "../../infra/paged.ts";

export const SIEM_PROVIDERS = ["http", "splunk", "datadog", "elasticsearch", "loki", "betterstack"] as const;
export type SiemProvider = (typeof SIEM_PROVIDERS)[number];

type SiemStatus = "active" | "paused" | "failing";

export interface SiemDestination {
  id: string;
  name: string;
  provider: SiemProvider;
  config: Record<string, string>;
  eventFilter: string[];
  productIds: string[] | null;
  status: SiemStatus;
  lastError: string | null;
  lastDeliveredAt: string | null;
  cursorAt: string | null;
  failingSince: string | null;
  nextAttemptAt: string | null;
  createdAt: string;
}

export interface SiemTestResult {
  ok: boolean;
  status: number | null;
  error: string | null;
  durationMs: number;
}

export interface SiemField {
  name: string;
  label: MessageDescriptor;
  isSecret: boolean;
  isRequired: boolean;
  placeholder?: string;
  options?: readonly string[];
}

const DATADOG_SITES = [
  "datadoghq.com",
  "us3.datadoghq.com",
  "us5.datadoghq.com",
  "datadoghq.eu",
  "ap1.datadoghq.com",
  "ddog-gov.com",
] as const;

export const SIEM_PROVIDER_NAMES: Record<SiemProvider, string> = {
  http: "HTTP",
  splunk: "Splunk",
  datadog: "Datadog",
  elasticsearch: "Elasticsearch/OpenSearch",
  loki: "Grafana Loki",
  betterstack: "Better Stack",
};

export const SIEM_FIELDS: Record<SiemProvider, readonly SiemField[]> = {
  http: [
    { name: "url", label: msg`URL`, isSecret: false, isRequired: true, placeholder: "https://logs.example.com/ingest" },
    {
      name: "headerName",
      label: msg`Authentication header`,
      isSecret: false,
      isRequired: false,
      placeholder: "Authorization",
    },
    { name: "headerValue", label: msg`Header value`, isSecret: true, isRequired: false },
    { name: "hmacSecret", label: msg`Signing secret`, isSecret: true, isRequired: false },
  ],
  splunk: [
    {
      name: "endpoint",
      label: msg`Endpoint`,
      isSecret: false,
      isRequired: true,
      placeholder: "https://http-inputs-example.splunkcloud.com",
    },
    { name: "index", label: msg`Index`, isSecret: false, isRequired: false },
    { name: "sourcetype", label: msg`Source type`, isSecret: false, isRequired: false },
    { name: "token", label: msg`HEC token`, isSecret: true, isRequired: true },
  ],
  datadog: [
    { name: "site", label: msg`Site`, isSecret: false, isRequired: true, options: DATADOG_SITES },
    { name: "apiKey", label: msg`API key`, isSecret: true, isRequired: true },
  ],
  elasticsearch: [
    {
      name: "endpoint",
      label: msg`Endpoint`,
      isSecret: false,
      isRequired: true,
      placeholder: "https://logs.example.com:9200",
    },
    { name: "index", label: msg`Index`, isSecret: false, isRequired: false, placeholder: "marquekey-%Y.%m.%d" },
    { name: "username", label: msg`User`, isSecret: false, isRequired: false },
    { name: "password", label: msg`Password`, isSecret: true, isRequired: false },
    { name: "apiKey", label: msg`API key`, isSecret: true, isRequired: false },
  ],
  loki: [
    {
      name: "endpoint",
      label: msg`Endpoint`,
      isSecret: false,
      isRequired: true,
      placeholder: "https://logs-prod.grafana.net",
    },
    { name: "tenantId", label: msg`Tenant ID`, isSecret: false, isRequired: false },
    { name: "username", label: msg`User`, isSecret: false, isRequired: false },
    { name: "password", label: msg`Password`, isSecret: true, isRequired: false },
    { name: "token", label: msg`Bearer token`, isSecret: true, isRequired: false },
  ],
  betterstack: [
    {
      name: "ingestingHost",
      label: msg`Ingesting host`,
      isSecret: false,
      isRequired: true,
      placeholder: "s1234567.eu-nbg-2.betterstackdata.com",
    },
    { name: "sourceToken", label: msg`Source token`, isSecret: true, isRequired: true },
  ],
};

export const SIEM_KEY = ["siem"] as const;

export const siemDestinationsQuery = (enabled: boolean) => ({
  ...pagedQuery<SiemDestination>([...SIEM_KEY, "list"], "/v1/siem/destinations"),
  enabled,
});
