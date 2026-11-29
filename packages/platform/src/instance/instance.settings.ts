import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { defineSetting, intRange, SECONDS } from "../entries.ts";

const GROUP = defineMessage("Instance");

export const SETTINGS = {
  "idempotency.ttlSeconds": defineSetting(
    "01",
    "instance",
    intRange(SECONDS.hour, 72 * SECONDS.hour),
    24 * SECONDS.hour,
    { label: defineMessage("Replay a request with the same Idempotency-Key for"), group: GROUP },
  ),
  "idempotency.purgeBatchSize": defineSetting("01", "instance", intRange(100, 10_000), 1_000, {
    label: defineMessage("Idempotency keys removed per batch by the retention job"),
    group: GROUP,
  }),
  "rateLimit.retentionHours": defineSetting("01", "instance", intRange(1, 168), 24, {
    label: defineMessage("Keep rate limit counters for"),
    group: GROUP,
  }),
  "rateLimit.purgeBatchSize": defineSetting("01", "instance", intRange(100, 10_000), 1_000, {
    label: defineMessage("Rate limit counters removed per batch by the retention job"),
    group: GROUP,
  }),
  "requestLogs.maxBodyBytes": defineSetting("01", "instance", intRange(1_024, 65_536), 16_384, {
    label: defineMessage("Largest body kept in a request log"),
    group: GROUP,
  }),
  "jobs.poolSize": defineSetting("01", "instance", intRange(1, 20), 3, {
    label: defineMessage("Database connections of the job runner"),
    group: GROUP,
  }),
  "jobs.stopTimeoutSeconds": defineSetting("01", "instance", intRange(1, 120), 10, {
    label: defineMessage("Time for running jobs to finish on shutdown"),
    group: GROUP,
  }),
  "secrets.dataKeyCacheSize": defineSetting("01", "instance", intRange(100, 1_000_000), 10_000, {
    label: defineMessage("Data keys kept in memory"),
    group: GROUP,
  }),
  "security.trustedProxyHops": defineSetting("01", "instance", intRange(0, 5), 0, {
    label: defineMessage("Proxies in front of the server (applies after a restart)"),
    group: GROUP,
  }),
  "installer.hosts": defineSetting("01", "instance", z.array(z.string().min(1).max(253)).max(32), [], {
    label: defineMessage("Hosts declared by the installer"),
    group: GROUP,
    readOnly: true,
  }),
  "instance.profile": defineSetting("01", "instance", z.enum(["selfhosted", "cloud"]), "selfhosted", {
    label: defineMessage("Profile of the instance"),
    group: GROUP,
    readOnly: true,
  }),
  "outbound.timeoutSeconds": defineSetting("01", "instance", intRange(1, 60), 5, {
    label: defineMessage("Wait for an outbound request"),
    group: GROUP,
  }),
  "outbound.maxResponseKb": defineSetting("01", "instance", intRange(64, 65_536), 1_024, {
    label: defineMessage("Largest answer of an outbound request (KB)"),
    group: GROUP,
  }),
  "outbound.maxRedirects": defineSetting("01", "instance", intRange(0, 10), 3, {
    label: defineMessage("Redirects followed by an outbound request"),
    group: GROUP,
  }),
  "pagination.defaultLimit": defineSetting("01", "instance", intRange(10, 200), 50, {
    label: defineMessage("Items of a page when the request does not say"),
    group: GROUP,
  }),
  "docs.public": defineSetting("01", "instance", z.boolean(), false, {
    label: defineMessage("Serve the API docs and the OpenAPI document without a dashboard session"),
    group: GROUP,
  }),
  "pagination.maxLimit": defineSetting("01", "instance", intRange(50, 1_000), 200, {
    label: defineMessage("Most items of a page"),
    group: GROUP,
  }),
} as const;
