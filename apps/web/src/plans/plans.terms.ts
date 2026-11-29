import { ApiError } from "@marquekey/ui/api-error.ts";
import { parseCount } from "../infra/amounts.ts";

const ANY_FEATURE = "*";

const SECONDS_PER_DAY = 86_400;

export interface Ceiling {
  features: string[];
  limits: Record<string, number>;
  mdl: number;
  mac: number;
  grace: number;
}

export interface CeilingViolation {
  kind: "feature" | "limit" | "activations";
  key: string | null;
  value: number | null;
  max: number | null;
}

export type ResellerTopology = "tenant" | "server";

export function resellerTopologyOf(plan: { metadata: Record<string, unknown> | null } | null): ResellerTopology {
  const reseller = plan?.metadata?.reseller as { topology?: string } | undefined;
  return reseller?.topology === "server" ? "server" : "tenant";
}

export interface EditableTerms {
  features: readonly string[];
  limits: Readonly<Record<string, number>>;
  maxActivations: number;
}

function decodeBase64Url(value: string): string {
  const padded = value
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function decodeJwtPart(token: string, part: 0 | 1): Record<string, unknown> | null {
  try {
    const segment = token.split(".")[part];
    if (!segment) {
      return null;
    }
    const parsed: unknown = JSON.parse(decodeBase64Url(segment));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function ceilingOfCertificate(certificate: string): Ceiling | null {
  const claims = decodeJwtPart(certificate, 1);
  if (!claims || !Array.isArray(claims.features) || typeof claims.limits !== "object" || claims.limits === null) {
    return null;
  }
  return {
    features: claims.features.filter((feature): feature is string => typeof feature === "string"),
    limits: claims.limits as Record<string, number>,
    mdl: Number(claims.mdl ?? 0),
    mac: Number(claims.mac ?? 0),
    grace: Number(claims.grace ?? 0),
  };
}

export function ceilingViolations(ceiling: Ceiling | null, terms: EditableTerms): CeilingViolation[] {
  if (!ceiling) {
    return [];
  }
  const violations: CeilingViolation[] = [];
  if (!ceiling.features.includes(ANY_FEATURE)) {
    for (const key of terms.features.filter((code) => !ceiling.features.includes(code))) {
      violations.push({ kind: "feature", key, value: null, max: null });
    }
  }
  for (const [key, max] of Object.entries(ceiling.limits)) {
    const value = terms.limits[key];
    if (value !== undefined && value > max) {
      violations.push({ kind: "limit", key, value, max });
    }
  }
  if (ceiling.mac > 0 && terms.maxActivations > ceiling.mac) {
    violations.push({ kind: "activations", key: null, value: terms.maxActivations, max: ceiling.mac });
  }
  return violations;
}

export function daysOf(seconds: number): number {
  return Math.round((seconds / SECONDS_PER_DAY) * 100) / 100;
}

export function secondsOfDays(days: number): number {
  return Math.round(days * SECONDS_PER_DAY);
}

export function unavailableLimitCodes(
  catalog: readonly { code: string; featureCode: string | null }[],
  enabledCodes: ReadonlySet<string>,
): ReadonlySet<string> {
  return new Set(
    catalog
      .filter((limit) => limit.featureCode !== null && !enabledCodes.has(limit.featureCode))
      .map((limit) => limit.code),
  );
}

export interface PlanForm {
  name: string;
  sellable: boolean;
  maxActivations: string;
  documentDays: string;
  offlineDays: string;
  graceDays: string;
  holdsPlace: boolean;
  termDefault: "fixed" | "perpetual";
  features: string[];
  wildcard: boolean;
  limits: Record<string, number>;
  metadata: string;
}

export function buildPlanBody(form: PlanForm, messages: { activations: string; metadata: string }) {
  const activations = parseCount(form.maxActivations);
  if (activations === null || activations < 1) {
    throw new Error(messages.activations);
  }
  let metadata: Record<string, unknown> | null = null;
  if (form.metadata.trim() !== "") {
    try {
      metadata = JSON.parse(form.metadata) as Record<string, unknown>;
    } catch {
      throw new Error(messages.metadata);
    }
  }
  return {
    name: form.name,
    sellable: form.sellable,
    maxActivations: activations,
    documentSeconds: secondsOfDays(Number(form.documentDays)),
    offlineDocumentSeconds: form.offlineDays.trim() === "" ? null : secondsOfDays(Number(form.offlineDays)),
    graceSeconds: secondsOfDays(Number(form.graceDays)),
    holdsPlaceUntilExpiry: form.holdsPlace,
    termDefault: form.termDefault,
    features: form.features,
    wildcard: form.wildcard,
    limits: form.limits,
    metadata,
  };
}

export function initialPlanForm(
  plan: {
    name: string;
    sellable: boolean;
    maxActivations: number;
    documentSeconds: number;
    offlineDocumentSeconds: number | null;
    graceSeconds: number;
    holdsPlaceUntilExpiry: boolean;
    termDefault: string;
    wildcard: boolean;
    features: string[];
    limits: Record<string, number>;
    metadata: Record<string, unknown> | null;
  } | null,
) {
  return {
    name: plan?.name ?? "",
    sellable: plan?.sellable ?? true,
    maxActivations: String(plan?.maxActivations ?? 1),
    documentDays: String(daysOf(plan?.documentSeconds ?? 30 * SECONDS_PER_DAY)),
    offlineDays: plan?.offlineDocumentSeconds ? String(daysOf(plan.offlineDocumentSeconds)) : "",
    graceDays: String(daysOf(plan?.graceSeconds ?? 7 * SECONDS_PER_DAY)),
    holdsPlace: plan?.holdsPlaceUntilExpiry ?? true,
    termDefault: plan?.termDefault === "perpetual" ? ("perpetual" as const) : ("fixed" as const),
    wildcard: plan?.wildcard ?? false,
    features: plan?.features ?? [],
    limitValues: Object.fromEntries(Object.entries(plan?.limits ?? {}).map(([code, value]) => [code, String(value)])),
    metadata: plan?.metadata ? JSON.stringify(plan.metadata, null, 2) : "",
  };
}

const SERVER_CEILING_CODES: readonly string[] = ["reseller_ceiling_exceeded", "exceeds_issuer_certificate"];

export interface ServerFieldErrors {
  activations: string | undefined;
  limits: Record<string, string>;
  features: Record<string, string>;
}

export function serverFieldErrors(
  error: unknown,
  describe: (violation: CeilingViolation) => string,
): ServerFieldErrors {
  const errors: ServerFieldErrors = { activations: undefined, limits: {}, features: {} };
  if (!(error instanceof ApiError) || !error.code || !SERVER_CEILING_CODES.includes(error.code)) {
    return errors;
  }
  const violations = Array.isArray(error.problem.violations) ? (error.problem.violations as CeilingViolation[]) : [];
  const messageOf = (violation: CeilingViolation) => `${error.message}. ${describe(violation)}`;
  for (const violation of violations) {
    if (violation.kind === "activations") {
      errors.activations = messageOf(violation);
    } else if (violation.kind === "limit" && violation.key) {
      errors.limits[violation.key] = messageOf(violation);
    } else if (violation.kind === "feature" && violation.key) {
      errors.features[violation.key] = messageOf(violation);
    }
  }
  return errors;
}

export interface SubmittedFields {
  maxActivations: string;
  limitValues: Readonly<Record<string, string>>;
  features: readonly string[];
}

export function unchangedFieldErrors(
  errors: ServerFieldErrors,
  submitted: SubmittedFields | undefined,
  current: SubmittedFields,
): ServerFieldErrors {
  if (!submitted) {
    return errors;
  }
  const keep = (map: Record<string, string>, isSame: (code: string) => boolean) =>
    Object.fromEntries(Object.entries(map).filter(([code]) => isSame(code)));
  return {
    activations: current.maxActivations === submitted.maxActivations ? errors.activations : undefined,
    limits: keep(errors.limits, (code) => current.limitValues[code] === submitted.limitValues[code]),
    features: keep(errors.features, (code) => current.features.includes(code) === submitted.features.includes(code)),
  };
}

export function firstViolationKey(errors: ServerFieldErrors): string | null {
  if (errors.activations !== undefined) {
    return "activations";
  }
  const limit = Object.keys(errors.limits)[0];
  if (limit !== undefined) {
    return `limit:${limit}`;
  }
  const feature = Object.keys(errors.features)[0];
  return feature === undefined ? null : `feature:${feature}`;
}
