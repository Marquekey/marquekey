import {
  FIELD_LIMITS,
  INTERESTS,
  type Interest,
  isInterest,
  isPlan,
  isWorkEmail,
  PLAN_INTEREST,
  PLANS,
  type Plan,
  SCALE,
  SOURCE_ACTION_PATTERN,
  TEAM_SIZES,
} from "./contact-sales.fields.ts";

export const CONTACT_SALES_ENDPOINT = "/api/sales-leads";
export const CONTACT_SALES_HASH = "contact-sales";
export const HASH_SOURCE_ACTION = "link";
export const SUBMIT_TIMEOUT_MS = 15_000;

export const FORM_FIELDS = [
  "plan",
  "interest",
  "firstName",
  "lastName",
  "email",
  "company",
  "teamSize",
  "scale",
  "message",
] as const;

export type FormField = (typeof FORM_FIELDS)[number];
export type FormInput = Record<FormField, string>;
export type FieldError = "required" | "tooLong" | "email" | "workEmail" | "choose";
export type FieldErrors = Partial<Record<FormField, FieldError>>;

export type SubmitOutcome =
  | { kind: "ok" }
  | { kind: "invalid"; fields: FormField[] }
  | { kind: "turnstile" }
  | { kind: "rateLimited" }
  | { kind: "down" };

export const TEXT_LIMITS: Partial<Record<FormField, number>> = {
  firstName: FIELD_LIMITS.firstName,
  lastName: FIELD_LIMITS.lastName,
  email: FIELD_LIMITS.email,
  company: FIELD_LIMITS.company,
  message: FIELD_LIMITS.message,
};

const CHOICES: Partial<Record<FormField, readonly string[]>> = {
  plan: PLANS,
  interest: INTERESTS,
  teamSize: TEAM_SIZES,
  scale: SCALE.options,
};

const OPTIONAL: readonly FormField[] = ["scale", "plan"];

export function interestOfPlan(plan: string): Interest | null {
  return isPlan(plan) ? PLAN_INTEREST[plan] : null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function fieldError(field: FormField, raw: string): FieldError | null {
  const value = raw.trim();
  if (value === "") {
    return OPTIONAL.includes(field) ? null : "required";
  }
  const choices = CHOICES[field];
  if (choices && !choices.includes(value)) {
    return "choose";
  }
  const limit = TEXT_LIMITS[field];
  if (limit !== undefined && value.length > limit) {
    return "tooLong";
  }
  if (field !== "email") {
    return null;
  }
  if (!EMAIL.test(value)) {
    return "email";
  }
  return isWorkEmail(value) ? null : "workEmail";
}

export function validateForm(input: FormInput): FieldErrors {
  const errors: FieldErrors = {};
  for (const field of FORM_FIELDS) {
    const error = fieldError(field, input[field]);
    if (error) {
      errors[field] = error;
    }
  }
  return errors;
}

export type LeadContext = {
  sourcePath: string;
  sourceAction: string | null;
  turnstileToken: string | null;
  website: string;
};

export function buildLeadBody(input: FormInput, context: LeadContext): Record<string, string> {
  const body: Record<string, string> = {};
  for (const field of FORM_FIELDS) {
    const value = field === "message" ? input[field] : input[field].trim();
    if (value.trim() !== "") {
      body[field] = value;
    }
  }
  body.sourcePath = context.sourcePath.slice(0, FIELD_LIMITS.sourcePath);
  if (context.sourceAction) {
    body.sourceAction = context.sourceAction;
  }
  if (context.turnstileToken) {
    body.turnstileToken = context.turnstileToken;
  }
  body.website = context.website;
  return body;
}

async function errorFields(response: Response): Promise<string[]> {
  try {
    const json: unknown = await response.json();
    const errors: unknown = typeof json === "object" && json !== null ? Reflect.get(json, "errors") : null;
    return typeof errors === "object" && errors !== null ? Object.keys(errors) : [];
  } catch {
    return [];
  }
}

export async function submitLead(
  fetchImpl: typeof fetch,
  body: Record<string, string>,
  timeoutMs = SUBMIT_TIMEOUT_MS,
): Promise<SubmitOutcome> {
  let response: Response;
  try {
    response = await fetchImpl(CONTACT_SALES_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "omit",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { kind: "down" };
  }
  if (response.status === 202) {
    return { kind: "ok" };
  }
  if (response.status === 429) {
    return { kind: "rateLimited" };
  }
  if (response.status !== 422) {
    return { kind: "down" };
  }
  const names = await errorFields(response);
  if (names.includes("turnstileToken")) {
    return { kind: "turnstile" };
  }
  const fields = FORM_FIELDS.filter((field) => names.includes(field));
  return fields.length > 0 ? { kind: "invalid", fields } : { kind: "down" };
}

export function openingSelection(plan: string | null, interest: string | null): { plan: string; interest: string } {
  const chosenPlan = plan !== null && isPlan(plan) ? plan : "";
  const derived = chosenPlan === "" ? null : PLAN_INTEREST[chosenPlan as Plan];
  const chosenInterest = interest !== null && isInterest(interest) ? interest : null;
  return { plan: chosenPlan, interest: chosenInterest ?? derived ?? "" };
}

export type HashRequest = { interest: Interest | null; plan: Plan | null; sourceAction: string };

export function hashRequest(hash: string): HashRequest | null {
  const raw = hash.replace(/^#/, "");
  const split = raw.indexOf("&");
  const head = split === -1 ? raw : raw.slice(0, split);
  const query = split === -1 ? "" : raw.slice(split + 1);
  const [name, value] = head.split("=", 2);
  if (name !== CONTACT_SALES_HASH) {
    return null;
  }
  const params = new URLSearchParams(query);
  const from = params.get("from") ?? "";
  const plan = params.get("plan") ?? "";
  const isValidFrom = from.length <= FIELD_LIMITS.sourceAction && SOURCE_ACTION_PATTERN.test(from);
  return {
    interest: value !== undefined && isInterest(value) ? value : null,
    plan: isPlan(plan) ? plan : null,
    sourceAction: isValidFrom ? from : HASH_SOURCE_ACTION,
  };
}

export function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match));
}
