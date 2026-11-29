import { createHmac } from "node:crypto";
import { type ApiMessage, defineMessage } from "@marquekey/i18n";
import { z } from "zod";

export interface SiemDocument {
  id: string;
  type: string;
  at: string;
  vendorId: string;
  productId: string | null;
  mode: string | null;
  actorType: string;
  actorId: string | null;
  licenseId: string | null;
  customerId: string | null;
  resellerId: string | null;
  requestId: string | null;
  data: Record<string, unknown>;
}

export interface SiemProblem {
  field: string;
  message: ApiMessage;
  values?: Record<string, string>;
}

export interface SiemRequest {
  url: URL;
  headers: Record<string, string>;
  body: string;
}

type Config = Record<string, string | undefined>;
type Secrets = Record<string, string | undefined>;

export interface SiemProvider {
  configSchema: z.ZodType<Config>;
  secretsSchema: z.ZodType<Secrets>;
  validate: (config: Config, secrets: Secrets) => SiemProblem | null;
  target: (config: Config) => URL;
  build: (config: Config, secrets: Secrets, documents: SiemDocument[], now: Date) => SiemRequest;
  rejects?: (responseText: string) => boolean;
}

const endpoint = z
  .url({ protocol: /^https?$/ })
  .max(2048)
  .refine((value) => {
    const url = URL.parse(value);
    return url !== null && url.username === "" && url.password === "" && url.hash === "";
  });
const label = z.string().trim().min(1).max(256);
const secret = z.string().min(1).max(4096);
const RESERVED_HEADERS = new Set(["host", "content-length", "content-type", "transfer-encoding", "connection"]);
const headerName = z
  .string()
  .regex(/^[A-Za-z0-9-]{1,64}$/)
  .refine((value) => !RESERVED_HEADERS.has(value.toLowerCase()));

const DATADOG_SITES = [
  "datadoghq.com",
  "us3.datadoghq.com",
  "us5.datadoghq.com",
  "datadoghq.eu",
  "ap1.datadoghq.com",
  "ddog-gov.com",
] as const;

function joined(base: string, path: string): URL {
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}${path}`;
  return url;
}

function basicAuth(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
}

function pair(config: Config, secrets: Secrets, names: { config: string; secret: string }): SiemProblem | null {
  if (Boolean(config[names.config]) !== Boolean(secrets[names.secret])) {
    return {
      field: `config.${names.config}`,
      message: defineMessage("{field}: {first} and {second} go together"),
      values: { first: names.config, second: names.secret },
    };
  }
  return null;
}

const http: SiemProvider = {
  configSchema: z.strictObject({ url: endpoint, headerName: headerName.optional() }),
  secretsSchema: z.strictObject({ headerValue: secret.optional(), hmacSecret: secret.optional() }),
  validate: (config, secrets) => pair(config, secrets, { config: "headerName", secret: "headerValue" }),
  target: (config) => new URL(config.url ?? ""),
  build: (config, secrets, documents, now) => {
    const body = JSON.stringify(documents);
    const stamp = Math.floor(now.getTime() / 1000);
    return {
      url: new URL(config.url ?? ""),
      headers: {
        "content-type": "application/json",
        "marquekey-events": String(documents.length),
        ...(config.headerName && secrets.headerValue ? { [config.headerName]: secrets.headerValue } : {}),
        ...(secrets.hmacSecret
          ? {
              "marquekey-signature": `t=${stamp},v1=${createHmac("sha256", secrets.hmacSecret).update(`${stamp}.${body}`).digest("hex")}`,
            }
          : {}),
      },
      body,
    };
  },
};

const splunk: SiemProvider = {
  configSchema: z.strictObject({ endpoint, index: label.optional(), sourcetype: label.optional() }),
  secretsSchema: z.strictObject({ token: secret }),
  validate: () => null,
  target: (config) => joined(config.endpoint ?? "", "/services/collector/event"),
  build: (config, secrets, documents) => ({
    url: joined(config.endpoint ?? "", "/services/collector/event"),
    headers: { "content-type": "application/json", authorization: `Splunk ${secrets.token ?? ""}` },
    body: documents
      .map((document) =>
        JSON.stringify({
          time: Date.parse(document.at) / 1000,
          source: "marquekey",
          ...(config.index ? { index: config.index } : {}),
          ...(config.sourcetype ? { sourcetype: config.sourcetype } : {}),
          event: document,
        }),
      )
      .join("\n"),
  }),
};

const datadog: SiemProvider = {
  configSchema: z.strictObject({ site: z.enum(DATADOG_SITES).default("datadoghq.com") }),
  secretsSchema: z.strictObject({ apiKey: secret }),
  validate: () => null,
  target: (config) => new URL(`https://http-intake.logs.${config.site}/api/v2/logs`),
  build: (config, secrets, documents) => ({
    url: new URL(`https://http-intake.logs.${config.site}/api/v2/logs`),
    headers: { "content-type": "application/json", "dd-api-key": secrets.apiKey ?? "" },
    body: JSON.stringify(
      documents.map((document) => ({
        ddsource: "marquekey",
        service: "marquekey",
        ddtags: `vendor:${document.vendorId}${document.mode ? `,mode:${document.mode}` : ""}`,
        message: document.type,
        marquekey: document,
      })),
    ),
  }),
};

function indexName(pattern: string, at: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return pattern
    .replaceAll("%Y", String(at.getUTCFullYear()))
    .replaceAll("%m", two(at.getUTCMonth() + 1))
    .replaceAll("%d", two(at.getUTCDate()))
    .replaceAll("%H", two(at.getUTCHours()));
}

const elasticsearch: SiemProvider = {
  configSchema: z.strictObject({
    endpoint,
    index: z
      .string()
      .regex(/^(?:[a-z0-9._+-]|%[YmdH])+$/)
      .max(200)
      .default("marquekey-%Y.%m.%d"),
    username: label.optional(),
  }),
  secretsSchema: z.strictObject({ password: secret.optional(), apiKey: secret.optional() }),
  validate: (config, secrets) => {
    if (secrets.apiKey) {
      return config.username
        ? {
            field: "secrets.apiKey",
            message: defineMessage("{field}: use a user and password or an API key, not both"),
          }
        : null;
    }
    return pair(config, secrets, { config: "username", secret: "password" });
  },
  target: (config) => joined(config.endpoint ?? "", "/_bulk"),
  build: (config, secrets, documents) => ({
    url: joined(config.endpoint ?? "", "/_bulk"),
    headers: {
      "content-type": "application/x-ndjson",
      ...(config.username && secrets.password ? { authorization: basicAuth(config.username, secrets.password) } : {}),
      ...(secrets.apiKey ? { authorization: `ApiKey ${secrets.apiKey}` } : {}),
    },
    body: `${documents
      .flatMap((document) => [
        JSON.stringify({
          index: {
            _index: indexName(config.index ?? "marquekey-%Y.%m.%d", new Date(document.at)),
            _id: document.id,
          },
        }),
        JSON.stringify({ "@timestamp": document.at, ...document }),
      ])
      .join("\n")}\n`,
  }),
  rejects: (responseText) => /^\s*\{\s*"took"\s*:\s*\d+\s*,\s*"errors"\s*:\s*true/.test(responseText),
};

const loki: SiemProvider = {
  configSchema: z.strictObject({ endpoint, tenantId: label.optional(), username: label.optional() }),
  secretsSchema: z.strictObject({ password: secret.optional(), token: secret.optional() }),
  validate: (config, secrets) => {
    if (secrets.token && config.username) {
      return {
        field: "secrets.token",
        message: defineMessage("{field}: use a user and password or a bearer token, not both"),
      };
    }
    return secrets.token ? null : pair(config, secrets, { config: "username", secret: "password" });
  },
  target: (config) => joined(config.endpoint ?? "", "/loki/api/v1/push"),
  build: (config, secrets, documents) => ({
    url: joined(config.endpoint ?? "", "/loki/api/v1/push"),
    headers: {
      "content-type": "application/json",
      ...(config.tenantId ? { "x-scope-orgid": config.tenantId } : {}),
      ...(config.username && secrets.password ? { authorization: basicAuth(config.username, secrets.password) } : {}),
      ...(secrets.token ? { authorization: `Bearer ${secrets.token}` } : {}),
    },
    body: JSON.stringify({
      streams: [
        {
          stream: { service: "marquekey", vendor: documents[0]?.vendorId ?? "" },
          values: documents.map((document) => [
            String(BigInt(Date.parse(document.at)) * 1_000_000n),
            JSON.stringify(document),
          ]),
        },
      ],
    }),
  }),
};

const betterstack: SiemProvider = {
  configSchema: z.strictObject({
    ingestingHost: z.string().trim().toLowerCase().regex(z.regexes.domain).max(253),
  }),
  secretsSchema: z.strictObject({ sourceToken: secret }),
  validate: () => null,
  target: (config) => new URL(`https://${config.ingestingHost}`),
  build: (config, secrets, documents) => ({
    url: new URL(`https://${config.ingestingHost}`),
    headers: { "content-type": "application/json", authorization: `Bearer ${secrets.sourceToken ?? ""}` },
    body: JSON.stringify(documents.map((document) => ({ dt: document.at, message: document.type, ...document }))),
  }),
};

export const SIEM_PROVIDER_ADAPTERS = { http, splunk, datadog, elasticsearch, loki, betterstack } as const;
